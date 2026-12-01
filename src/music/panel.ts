// Part of src/music.ts (split 2026-12-01): panel.
import { COLOR as THEME } from '../theme.ts'
import {
  joinVoiceChannel,
  getVoiceConnection,
  createAudioPlayer,
  createAudioResource,
  AudioPlayerStatus,
  NoSubscriberBehavior,
  VoiceConnectionStatus,
  StreamType,
  entersState,
  type AudioPlayer,
  type AudioResource,
} from '@discordjs/voice'
import {
  EmbedBuilder,
  MessageFlags,
  ButtonBuilder,
  ButtonStyle,
  ActionRowBuilder,
  StringSelectMenuBuilder,
  type StringSelectMenuInteraction,
  type Guild,
  type ChatInputCommandInteraction,
  type ButtonInteraction,
  type AutocompleteInteraction,
  type GuildMember,
  type Message,
} from 'discord.js'
import { linePages, paged } from '../pages.ts'
import { handleVoice, handleVoiceAutocomplete } from '../voice.ts'
import { spawn, type ChildProcess } from 'child_process'
import { findLyrics, type LyricsQuery } from '../lyrics.ts'
import { readdirSync, statSync, mkdirSync, readFileSync, writeFileSync } from 'fs'
import { join, relative, extname, basename, dirname } from 'path'
import { ROOT, CACHE_DIR } from '../paths.ts'
import { cleanup } from './playback.ts'
import { ytId } from './sources.ts'
import { AUTHOR, COLOR, FOOTER, type GuildState, PANEL_REFRESH_MS, bar, fmt, short, states } from './state.ts'

// ---------- panel ----------
export function statusOf(st: GuildState): 'playing' | 'paused' | 'idle' {
  if (!st.current) return 'idle'
  const s = st.player.state.status
  return s === AudioPlayerStatus.Paused || s === AudioPlayerStatus.AutoPaused ? 'paused' : 'playing'
}

export function panelEmbed(st: GuildState): EmbedBuilder {
  const status = statusOf(st)
  const e = new EmbedBuilder().setColor(COLOR[status]).setAuthor({ name: AUTHOR }).setFooter({ text: FOOTER })
  const t = st.current
  if (!t) {
    return e.setTitle('Idle').setDescription('Nothing is playing. Use `/music play` to queue a track.')
  }
  const pos = (st.resource?.playbackDuration ?? 0) / 1000
  const label = status === 'paused' ? '⏸  PAUSED' : t.live ? '🔴  LIVE STREAM' : '▶  NOW PLAYING'
  e.setTitle(short(t.title, 240))
  if (t.url) e.setURL(t.url)
  if (t.thumb) e.setThumbnail(t.thumb)
  e.setDescription(
    [`**${label}**${t.artist ? `  ·  ${short(t.artist, 60)}` : ''}`, '```', t.live ? `${bar(pos)}  ${fmt(pos)} · 🔴 LIVE` : `${bar(pos, t.duration)}  ${fmt(pos)} / ${fmt(t.duration)}`, '```'].join(
      '\n',
    ),
  )
  e.addFields({
    name: 'Details',
    value: `**Source:** ${t.source} · **Requested by:** ${t.requester ?? '—'}\n**Queue:** ${st.queue.length} waiting${st.loop === 'track' ? ' · 🔂 track loop' : st.loop === 'queue' ? ' · 🔁 playlist loop' : ''}`,
  })
  return e
}

export function panelRows(st: GuildState): ActionRowBuilder<ButtonBuilder>[] {
  const status = statusOf(st)
  const off = status === 'idle'
  const ctl = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId('music:toggle')
      .setEmoji(status === 'paused' ? '▶️' : '⏸️')
      .setLabel(status === 'paused' ? 'Resume' : 'Pause')
      .setStyle(ButtonStyle.Primary)
      .setDisabled(off),
    new ButtonBuilder().setCustomId('music:skip').setEmoji('⏭️').setLabel('Skip').setStyle(ButtonStyle.Secondary).setDisabled(off),
    new ButtonBuilder()
      .setCustomId('music:shuffle')
      .setEmoji('🔀')
      .setLabel('Shuffle')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(off || st.queue.length < 2),
    new ButtonBuilder()
      .setCustomId('music:loop')
      .setEmoji('🔁')
      .setLabel(st.loop === 'track' ? 'Loop: track' : st.loop === 'queue' ? 'Loop: playlist' : 'Loop: off')
      .setStyle(st.loop !== 'off' ? ButtonStyle.Success : ButtonStyle.Secondary)
      .setDisabled(off),
    new ButtonBuilder().setCustomId('music:stop').setEmoji('⏹️').setLabel('Stop').setStyle(ButtonStyle.Danger).setDisabled(off),
  )
  const rows = [ctl]
  const extra = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setCustomId('music:queue').setEmoji('📜').setLabel('Queue').setStyle(ButtonStyle.Secondary).setDisabled(off),
    new ButtonBuilder()
      .setCustomId('music:radio')
      .setEmoji('📻')
      .setLabel('Radio')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(off || !ytId(st.current?.url)),
  )
  if (st.current) {
    extra.addComponents(new ButtonBuilder().setCustomId('music:lyrics').setEmoji('🎼').setLabel('Lyrics').setStyle(ButtonStyle.Secondary))
    if (st.current.url && /^https?:/.test(st.current.url)) extra.addComponents(new ButtonBuilder().setURL(st.current.url).setEmoji('🔗').setLabel('Open source').setStyle(ButtonStyle.Link))
  }
  rows.push(extra)
  return rows
}

export async function refreshPanel(guildId: string, repost = false): Promise<void> {
  const st = states.get(guildId)
  if (!st?.channel) return
  const payload = { embeds: [panelEmbed(st)], components: panelRows(st) }
  try {
    if (st.panel && !repost) {
      await st.panel.edit(payload)
    } else {
      st.panel = await st.channel.send(payload)
    }
  } catch (err) {
    process.stderr.write(`prts music: panel update failed: ${err}\n`)
  }
}

// Leaves the voice channel for a reason other than someone typing /music stop,
// and says why in the channel (the session summary, if any, is posted first).
export async function leave(guildId: string, reason: string, destroy = true): Promise<void> {
  const channel = states.get(guildId)?.channel
  await cleanup(guildId, reason)
  if (destroy) {
    try {
      getVoiceConnection(guildId)?.destroy()
    } catch {}
  }
  await channel?.send(`\`[PRTS]\` 👋 ${reason}`).catch(() => {})
}

export function startTimer(guildId: string) {
  const st = states.get(guildId)
  if (!st || st.timer) return
  st.timer = setInterval(() => {
    const s = states.get(guildId)
    if (!s) return
    // Leave after about a minute alone, instead of streaming to nobody
    // (radio and loop would otherwise keep yt-dlp running for hours).
    const conn = getVoiceConnection(guildId)
    const vc = conn ? s.guild?.channels.cache.get(conn.joinConfig.channelId ?? '') : undefined
    const listeners = vc?.isVoiceBased() ? vc.members.filter(m => !m.user.bot).size : 1
    s.alone = listeners ? 0 : (s.alone ?? 0) + 1
    if (s.alone >= 4) {
      void leave(guildId, 'No operators remain in the voice channel. Playback suspended and audio module disconnected. Use `/music play` and I will return without hesitation.')
      return
    }
    // Nothing playing for about 5 minutes: leave instead of sitting in the channel.
    s.idle = s.current ? 0 : (s.idle ?? 0) + 1
    if (s.idle >= 20) {
      void leave(guildId, 'No playback activity was detected for 5.00 minutes. Disconnecting from the voice channel. Use `/music play` and I will return without hesitation.')
      return
    }
    if (statusOf(s) === 'playing') void refreshPanel(guildId)
  }, PANEL_REFRESH_MS)
}
