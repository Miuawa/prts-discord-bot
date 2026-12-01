// Part of src/music.ts (split 2026-12-01): ui.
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
import { control, enqueue, settle, startRadio } from './command.ts'
import { sendLyrics, trackQuery } from './lyrics-post.ts'
import { queueReply } from './playback.ts'
import { fileTitle, listSongs, picks, ytdlpTracks } from './sources.ts'
import { type Track, norm, short, states } from './state.ts'

// ---------- autocomplete ----------
// /music play song: suggests files from the music folder (links and search words still work).
export async function handleMusicAutocomplete(i: AutocompleteInteraction): Promise<void> {
  if (i.options.getSubcommand(false) === 'voice') return handleVoiceAutocomplete(i)
  const focused = i.options.getFocused(true)
  if (focused.name !== 'song') {
    await i.respond([])
    return
  }
  const key = norm(String(focused.value))
  const hits = listSongs()
    .map(f => fileTitle(f))
    .filter(t => !key || norm(t).includes(key))
    .slice(0, 25)
  await i.respond(hits.map(t => ({ name: short(t, 100), value: short(t, 100) }))).catch(() => {})
}

// ---------- panel buttons ----------
export async function handleMusicButton(i: ButtonInteraction): Promise<void> {
  const action = i.customId.slice('music:'.length)
  if (!i.guildId) return
  const member = i.member as GuildMember | null
  const st = states.get(i.guildId)
  if (action === 'queue') {
    await i.reply({ ...queueReply(st), flags: MessageFlags.Ephemeral })
    return
  }
  if (action === 'radio') {
    if (!member?.voice?.channel || !st?.current) {
      await i.reply({ content: '[PRTS] Insufficient permissions. Please join my voice channel to start the radio.', flags: MessageFlags.Ephemeral })
      return
    }
    await i.deferReply({ flags: MessageFlags.Ephemeral })
    await settle(i, await startRadio(i, member, st.current.url ?? st.current.title))
    return
  }
  if (action === 'lyrics') {
    const t = st?.current
    if (!t) {
      await i.reply({ content: '[PRTS] No playback in progress.', flags: MessageFlags.Ephemeral })
      return
    }
    await i.deferReply()
    await sendLyrics(i, trackQuery(t), member?.displayName)
    return
  }
  // Controls need the presser to be in the same voice channel as PRTS.
  const botChannel = getVoiceConnection(i.guildId)?.joinConfig.channelId
  if (botChannel && member?.voice?.channelId !== botChannel) {
    await i.reply({ content: '[PRTS] Insufficient permissions. Please join my voice channel to use the controls.', flags: MessageFlags.Ephemeral })
    return
  }
  await i.deferUpdate()
  const r = await control(i.guildId, action, member)
  if (r.ok) await ((st?.channel ?? i.channel) as any)?.send(r.msg).catch(() => {})
  else await i.followUp({ content: r.msg, flags: MessageFlags.Ephemeral }).catch(() => {})
}

// ---------- search result menus ----------
export async function handleMusicSelect(i: StringSelectMenuInteraction): Promise<void> {
  const token = i.customId.slice('music:pick:'.length)
  const p = picks.get(token)
  if (!p || p.expires < Date.now()) {
    await i.update({ content: '[PRTS] These search results have expired. Please search again.', components: [] }).catch(() => {})
    return
  }
  if (p.userId !== i.user.id) {
    await i.reply({ content: '[PRTS] Insufficient permissions. This menu belongs to another user.', flags: MessageFlags.Ephemeral })
    return
  }
  const member = i.member as GuildMember | null
  if (!member?.voice?.channel) {
    await i.reply({ content: '[PRTS] Please join a voice channel first, then pick again.', flags: MessageFlags.Ephemeral })
    return
  }
  await i.deferUpdate()
  let tracks: Track[] = []
  let label: string | undefined
  try {
    if (p.kind === 'songs') {
      tracks = i.values.map(v => ({ ...p.tracks[Number(v)] })).filter(t => t.ref)
    } else {
      const pl = p.lists[Number(i.values[0])]
      tracks = await ytdlpTracks(pl.url, 'YouTube playlist')
      for (const t of tracks) t.source = `Playlist · ${short(pl.title, 40)}`
      label = `playlist **${short(pl.title, 60)}** (${tracks.length} tracks)`
    }
  } catch (err) {
    await i.editReply({ content: `[PRTS] Retrieval failed. I apologize. (${short(String((err as Error).message ?? err), 180)})`, components: [] })
    return
  }
  if (!tracks.length) {
    await i.editReply({ content: '[PRTS] No tracks to queue.', components: [] })
    return
  }
  picks.delete(token)
  await settle(i, await enqueue(i, member, tracks, label))
}
