// Part of src/music.ts (split 2026-12-01): state.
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

export const MUSIC_DIR = process.env.PRTS_MUSIC_DIR ?? join(ROOT, 'music')
export const YTDLP = process.env.PRTS_YTDLP ?? 'yt-dlp'
export const FFPROBE = process.env.PRTS_FFPROBE ?? 'ffprobe'
export const AUDIO_EXT = new Set(['.mp3', '.ogg', '.opus', '.flac', '.wav', '.m4a', '.aac', '.webm'])
export const MEDIA_EXT = new Set([...AUDIO_EXT, '.mp4', '.mkv', '.mov', '.avi', '.wma', '.m4v'])
export const MAX_PLAYLIST = 1000
export const MAX_QUEUE = 1000
export const HISTORY_KEEP = 100
export const HISTORY_FILE = join(CACHE_DIR, 'music-history.json')
export const PANEL_REFRESH_MS = 15_000

// PRTS look: dark terminal panel, cyan accent, amber for paused, grey for idle.
export const COLOR = { playing: THEME.info, paused: THEME.warn, idle: THEME.dim }
export const AUTHOR = 'PRTS · Audio Playback Module'
export const FOOTER = 'Primitive Rhodes Island Terminal Service · Real-time logging activated'

export const MUSIC_COMMAND = {
  name: 'music',
  description: 'PRTS music player',
  type: 1,
  integration_types: [0],
  contexts: [0],
  options: [
    {
      type: 1,
      name: 'voice',
      description: "Play an operator's official voice line",
      options: [
        { type: 3, name: 'operator', description: 'Operator name', required: true, max_length: 100, autocomplete: true },
        { type: 3, name: 'line', description: 'Which line (default: a random one)', required: false, max_length: 100, autocomplete: true },
        {
          type: 3,
          name: 'language',
          description: 'Voice language (default: Japanese)',
          required: false,
          choices: [
            { name: 'Japanese', value: 'jp' },
            { name: 'English', value: 'en' },
            { name: 'Chinese', value: 'cn' },
            { name: 'Korean', value: 'kr' },
          ],
        },
      ],
    },
    {
      type: 1,
      name: 'play',
      description: 'Play a link, an uploaded file, or a song from the music folder',
      options: [
        { type: 3, name: 'song', description: 'YouTube/Spotify/SoundCloud link, search words, folder file name, or "all"', required: false, max_length: 500, autocomplete: true },
        { type: 11, name: 'file', description: 'Upload an audio or video file to play', required: false },
        { type: 5, name: 'shuffle', description: 'Shuffle the songs before queueing (for playlists and "all")', required: false },
        { type: 5, name: 'next', description: 'Play it right after the current song instead of at the end of the queue', required: false },
      ],
    },
    {
      type: 1,
      name: 'search',
      description: 'Search YouTube and pick songs or a playlist from a menu',
      options: [
        { type: 3, name: 'query', description: 'What to search for', required: true, max_length: 200 },
        {
          type: 3,
          name: 'type',
          description: 'Songs or playlists (default: songs)',
          required: false,
          choices: [
            { name: 'Songs', value: 'songs' },
            { name: 'Playlists', value: 'playlists' },
          ],
        },
      ],
    },
    {
      type: 1,
      name: 'radio',
      description: 'Start a YouTube radio (Mix) of similar songs',
      options: [{ type: 3, name: 'seed', description: 'Song name or YouTube link (default: what is playing)', required: false, max_length: 300 }],
    },
    {
      type: 1,
      name: 'artist',
      description: 'Shuffle songs by an artist',
      options: [
        { type: 3, name: 'name', description: 'Artist or band name', required: true, max_length: 100 },
        { type: 4, name: 'count', description: 'How many songs (default 15, max 30)', required: false, min_value: 1, max_value: 30 },
      ],
    },
    { type: 1, name: 'nowplaying', description: 'Show the PRTS playback panel' },
    { type: 1, name: 'queue', description: 'Show what is playing and what is next' },
    {
      type: 1,
      name: 'history',
      description: 'Show the songs played recently in this server',
      options: [{ type: 4, name: 'count', description: 'How many songs (default 15, max 40)', required: false, min_value: 1, max_value: 40 }],
    },
    { type: 1, name: 'remove', description: 'Remove a song from the queue', options: [{ type: 4, name: 'position', description: 'Position shown in /music queue', required: true, min_value: 1 }] },
    {
      type: 1,
      name: 'move',
      description: 'Move a song to another place in the queue',
      options: [
        { type: 4, name: 'from', description: 'Its current position in /music queue', required: true, min_value: 1 },
        { type: 4, name: 'to', description: 'The position to move it to (1 = plays next)', required: true, min_value: 1 },
      ],
    },
    {
      type: 1,
      name: 'replay',
      description: 'Queue a song that already played again, to play next',
      options: [{ type: 4, name: 'position', description: 'Which song in /music history (1 = the most recent)', required: false, min_value: 1, max_value: 100 }],
    },
    { type: 1, name: 'clear', description: 'Clear the queue (keeps the current song playing)' },
    { type: 1, name: 'list', description: 'List songs in the music folder', options: [{ type: 3, name: 'filter', description: 'Only show names containing this', required: false, max_length: 100 }] },
    {
      type: 1,
      name: 'lyrics',
      description: 'Post the lyrics of the current song (or another one) in the chat',
      options: [
        { type: 3, name: 'song', description: 'Song name (default: what is playing)', required: false, max_length: 200 },
        { type: 3, name: 'artist', description: 'Artist, for a more exact match', required: false, max_length: 100 },
      ],
    },
    {
      type: 1,
      name: 'skip',
      description: 'Skip the current song (or several at once)',
      options: [{ type: 4, name: 'count', description: 'How many songs to skip, counting the current one (default 1)', required: false, min_value: 1, max_value: 1000 }],
    },
    {
      type: 1,
      name: 'skipto',
      description: 'Jump to a song in the queue, skipping everything before it',
      options: [{ type: 4, name: 'position', description: 'Position shown in /music queue', required: true, min_value: 1 }],
    },
    { type: 1, name: 'pause', description: 'Pause playback' },
    { type: 1, name: 'resume', description: 'Resume playback' },
    { type: 1, name: 'shuffle', description: 'Shuffle the queue' },
    { type: 1, name: 'loop', description: 'Cycle loop: off, current track, whole playlist' },
    { type: 1, name: 'stop', description: 'Stop, clear the queue and leave the voice channel' },
  ],
}

// kind: file = local path or direct URL ffmpeg can open; ytdlp = page URL
export type Track = {
  title: string
  kind: 'file' | 'ytdlp'
  ref: string
  url?: string // public link to show (YouTube page, Spotify page, attachment...)
  source: string // "YouTube", "Spotify → YouTube", "Music archive", "Upload", "Link"
  duration?: number // seconds
  live?: boolean // live stream / 24/7 station (no end)
  artist?: string
  thumb?: string
  requester?: string
}
// One finished (or skipped) song, kept for the session summary and /music history.
export type Played = { live?: boolean; title: string; url?: string; requester?: string; duration?: number; at: number; skipped?: boolean }
export type GuildState = {
  player: AudioPlayer
  queue: Track[]
  current?: Track
  resource?: AudioResource
  loop: 'off' | 'track' | 'queue'
  proc?: ChildProcess
  failed?: string // why the current song's download failed
  channel?: { send: (o: any) => Promise<Message> }
  panel?: Message
  timer?: ReturnType<typeof setInterval>
  played: number
  history: Played[] // this session; shown as a summary when everything has finished
  skipped?: boolean // current song was skipped by someone
  guild?: Guild
  idle?: number // panel ticks in a row with nothing playing
  alone?: number // panel ticks in a row with no listeners in the voice channel
}
export const states = new Map<string, GuildState>()

// ---------- helpers ----------
export const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
export const short = (s: string, n = 90) => (s.length > n ? s.slice(0, n - 1) + '…' : s)
export const clip = (s: string, n = 1900) => (s.length > n ? s.slice(0, n - 20) + '\n…(list truncated)' : s)
export const num = (v: string | undefined) => {
  const n = Number(v)
  return Number.isFinite(n) && n > 0 ? n : undefined
}
export const na = (v: string | undefined) => (v && v !== 'NA' ? v : undefined)

export function fmt(sec?: number): string {
  if (sec === undefined) return '--:--'
  const s = Math.floor(sec),
    h = Math.floor(s / 3600),
    m = Math.floor((s % 3600) / 60),
    r = s % 60
  return (h ? `${h}:${String(m).padStart(2, '0')}` : `${m}`) + `:${String(r).padStart(2, '0')}`
}

export const len = (x: { duration?: number; live?: boolean }) => (x.live ? '🔴 LIVE' : fmt(x.duration))

export function bar(pos: number, total?: number, width = 18): string {
  if (!total) return '▰'.repeat(3) + '▱'.repeat(width - 3)
  const filled = Math.min(width, Math.round((pos / total) * width))
  return '▰'.repeat(filled) + '▱'.repeat(width - filled)
}

// Past songs per server survive restarts (cache/music-history.json, last HISTORY_KEEP each).
export let histStore: Record<string, Played[]> | null = null
export function histAll(): Record<string, Played[]> {
  if (!histStore) {
    try {
      histStore = JSON.parse(readFileSync(HISTORY_FILE, 'utf8'))
    } catch {
      histStore = {}
    }
  }
  return histStore!
}
export function pushHistory(guildId: string, e: Played): void {
  const all = histAll()
  const list = (all[guildId] ??= [])
  list.push(e)
  if (list.length > HISTORY_KEEP) list.splice(0, list.length - HISTORY_KEEP)
  try {
    mkdirSync(dirname(HISTORY_FILE), { recursive: true })
    writeFileSync(HISTORY_FILE, JSON.stringify(all))
  } catch {}
}
export const link = (title: string, url?: string, n = 60) => (url && /^https?:/.test(url) ? `[${short(title, n).replace(/[\[\]]/g, '')}](${url})` : short(title, n))

// Strip video noise so lyric searches find the song.
export function cleanTitle(t: string): string {
  return t
    .replace(/\s*[\(\[][^\)\]]*(official|video|audio|lyric|lyrics|mv|m\/v|hd|4k|visualizer|ost|full)[^\)\]]*[\)\]]/gi, '')
    .replace(/\(via YouTube:.*\)$/i, '')
    .replace(/\s*[|｜].*$/, '')
    .trim()
}
export const lyricsUrl = (q: string) => `https://genius.com/search?q=${encodeURIComponent(cleanTitle(q))}`
