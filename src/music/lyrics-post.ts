// Part of src/music.ts (split 2026-12-01): lyrics-post.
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
import { ytId } from './sources.ts'
import { AUTHOR, COLOR, type Track, cleanTitle, lyricsUrl, short } from './state.ts'

// ---------- lyrics ----------
// Lyrics are fetched by lyrics.ts (YouTube Music, LRCLib, Musixmatch, Genius) and
// posted in the channel, split over embeds when long.
export const mdEscape = (s: string) => s.replace(/([\\*_~|`])/g, '\\$1').replace(/^([>#-])/gm, '\\$1')
export function lyricChunks(text: string, max = 3800): string[] {
  const out: string[] = []
  let cur = ''
  for (const para of text.split(/\n{2,}/)) {
    const piece = para.length > max ? para.match(new RegExp(`[\\s\\S]{1,${max}}`, 'g'))! : [para]
    for (const part of piece) {
      if (cur && cur.length + part.length + 2 > max) {
        out.push(cur)
        cur = ''
      }
      cur += (cur ? '\n\n' : '') + part
    }
  }
  if (cur) out.push(cur)
  return out
}
export const trackQuery = (t: Track): LyricsQuery => ({ title: t.title, artist: t.artist, duration: t.duration, videoId: ytId(t.url) })

export async function sendLyrics(i: { editReply: (o: any) => Promise<unknown>; followUp: (o: any) => Promise<unknown> }, q: LyricsQuery, who?: string): Promise<void> {
  const name = cleanTitle(q.title)
  const links = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setURL(lyricsUrl(`${q.artist ?? ''} ${name}`.trim()))
      .setEmoji('🎼')
      .setLabel('Genius')
      .setStyle(ButtonStyle.Link),
    new ButtonBuilder()
      .setURL(`https://www.musixmatch.com/search?query=${encodeURIComponent(`${q.artist ?? ''} ${name}`.trim())}`)
      .setLabel('Musixmatch')
      .setStyle(ButtonStyle.Link),
    new ButtonBuilder()
      .setURL(`https://www.google.com/search?q=${encodeURIComponent(`${q.artist ?? ''} ${name} lyrics`.trim())}`)
      .setLabel('Web search')
      .setStyle(ButtonStyle.Link),
  )
  const r = await findLyrics(q).catch(() => null)
  if (!r) {
    await i
      .editReply({
        content: `[PRTS] No lyrics record found for **${short(name)}**${q.artist ? ` by ${short(q.artist, 40)}` : ''}. I apologize. Please specify the song and artist with \`/music lyrics\`, or use the search functions below.`,
        components: [links],
      })
      .catch(() => {})
    return
  }
  const chunks = lyricChunks(mdEscape(r.text)).slice(0, 4)
  const foot = `Lyrics via ${r.provider}${who ? ` · requested by ${who}` : ''}`
  const embeds = chunks.map((c, n) => {
    const e = new EmbedBuilder()
      .setColor(COLOR.playing)
      .setDescription(c)
      .setFooter({ text: chunks.length > 1 ? `${foot} · part ${n + 1}/${chunks.length}` : foot })
    if (n === 0) {
      e.setAuthor({ name: AUTHOR }).setTitle(short(`${r.title}${r.artist ? ` · ${r.artist}` : ''}`, 250))
      if (r.url) e.setURL(r.url)
    }
    return e
  })
  await i.editReply({ content: '', embeds: [embeds[0]], components: chunks.length === 1 ? [links] : [] }).catch(() => {})
  for (let n = 1; n < embeds.length; n++) {
    await i.followUp({ embeds: [embeds[n]], components: n === embeds.length - 1 ? [links] : [] }).catch(() => {})
  }
}
