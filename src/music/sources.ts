// Part of src/music.ts (split 2026-12-01): sources.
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
import { shuffle } from './playback.ts'
import { AUDIO_EXT, FFPROBE, MAX_PLAYLIST, MEDIA_EXT, MUSIC_DIR, type Track, YTDLP, cleanTitle, na, norm, num } from './state.ts'

// ---------- local folder ----------
export function listSongs(): string[] {
  mkdirSync(MUSIC_DIR, { recursive: true })
  const out: string[] = []
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name)
      try {
        if (statSync(p).isDirectory()) walk(p)
        else if (AUDIO_EXT.has(extname(name).toLowerCase())) out.push(p)
      } catch {}
    }
  }
  walk(MUSIC_DIR)
  return out.sort((a, b) => a.localeCompare(b))
}
export const fileTitle = (p: string) => basename(p, extname(p))

export function findLocal(query: string): Track[] {
  const songs = listSongs()
  const q = norm(query)
  const toTrack = (p: string): Track => ({ title: fileTitle(p), kind: 'file', ref: p, source: 'Music archive' })
  if (q === 'all') return songs.map(toTrack)
  const exact = songs.filter(s => norm(fileTitle(s)) === q)
  if (exact.length) return [toTrack(exact[0])]
  const words = q.split(' ').filter(Boolean)
  return songs.filter(s => words.every(w => norm(relative(MUSIC_DIR, s)).includes(w))).map(toTrack)
}

// ---------- links ----------
export function run(cmd: string, args: string[], timeoutMs = 45_000): Promise<string> {
  return new Promise((resolve, reject) => {
    // yt-dlp prints in the Windows console codepage unless told otherwise.
    const full = cmd === YTDLP ? ['--encoding', 'utf-8', ...args] : args
    const p = spawn(cmd, full, { windowsHide: true, env: { ...process.env, PYTHONIOENCODING: 'utf-8' } })
    let out = '',
      err = ''
    const t = setTimeout(() => {
      p.kill()
      reject(new Error('timed out'))
    }, timeoutMs)
    p.stdout.on('data', d => (out += d))
    p.stderr.on('data', d => (err += d))
    p.on('error', e => {
      clearTimeout(t)
      reject(e)
    })
    p.on('close', code => {
      clearTimeout(t)
      code === 0 ? resolve(out) : reject(new Error(err.trim().split('\n').pop() || `exit ${code}`))
    })
  })
}

export async function probeDuration(path: string): Promise<number | undefined> {
  try {
    return num((await run(FFPROBE, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', path], 10_000)).trim())
  } catch {
    return undefined
  }
}

export async function ytdlpTracks(target: string, source = 'YouTube', limit = MAX_PLAYLIST): Promise<Track[]> {
  const out = await run(
    YTDLP,
    [
      '--flat-playlist',
      '--no-warnings',
      '--playlist-end',
      String(limit),
      '--print',
      '%(title)s\t%(webpage_url,url)s\t%(duration)s\t%(uploader,channel,artist)s\t%(id)s\t%(extractor_key,ie_key)s\t%(thumbnail)s\t%(live_status)s',
      target,
    ],
    120_000,
  ) // big playlists take a while to list
  return out
    .split('\n')
    .map(l => l.trim())
    .filter(Boolean)
    .map(l => {
      const [title, url, dur, who, id, ex, thumb, liveStatus] = l.split('\t')
      const yt = /youtube/i.test(ex ?? '') || /youtu/i.test(url ?? '')
      return {
        title: na(title) ?? url,
        kind: 'ytdlp' as const,
        ref: url || target,
        url: url || undefined,
        source: yt ? source : (na(ex) ?? 'Web'),
        duration: num(dur),
        live: liveStatus === 'is_live' || undefined,
        artist: na(who),
        thumb: na(thumb) ?? (yt && na(id) ? `https://i.ytimg.com/vi/${id}/hqdefault.jpg` : undefined),
      }
    })
}

export async function spotifyTracks(url: string): Promise<Track[]> {
  if (!/\/track\//.test(url)) throw new Error('only Spotify track links are supported, not albums or playlists')
  const res = await fetch(`https://open.spotify.com/oembed?url=${encodeURIComponent(url)}`)
  if (!res.ok) throw new Error(`Spotify lookup failed (${res.status})`)
  const data = (await res.json()) as { title?: string; thumbnail_url?: string }
  if (!data.title) throw new Error('Spotify gave no title')
  const found = await ytdlpTracks(`ytsearch1:${data.title} audio`, 'Spotify → YouTube')
  return found.map(t => ({ ...t, title: data.title!, url, thumb: data.thumbnail_url ?? t.thumb }))
}

/** Links must point at the public internet: the bot runs on a home PC, so links to it or the local network are refused. */
export function isPublicHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, '')
  if (!h || h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.lan') || h.endsWith('.internal') || h.endsWith('.home')) return false
  if (/^\d+$/.test(h)) return false // a bare number is an IPv4 address in disguise
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h)
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])]
    return !(a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || a >= 224)
  }
  if (h.includes(':')) return !(h === '::' || h === '::1' || /^f[cd]/.test(h) || /^fe[89ab]/.test(h) || h.startsWith('::ffff:'))
  return true
}

export async function resolveQuery(query: string): Promise<Track[]> {
  const q = query.trim()
  if (/^https?:\/\//i.test(q)) {
    const u = new URL(q)
    if (!isPublicHost(u.hostname)) throw new Error('links to local or private network addresses are not allowed')
    if (/(^|\.)spotify\.com$/i.test(u.hostname)) return spotifyTracks(q)
    if (MEDIA_EXT.has(extname(u.pathname).toLowerCase()) && !/youtu/i.test(u.hostname)) return [{ title: decodeURIComponent(basename(u.pathname)), kind: 'file', ref: q, url: q, source: 'Link' }]
    return ytdlpTracks(q)
  }
  const local = findLocal(q)
  if (local.length) {
    await Promise.all(
      local.slice(0, 10).map(async t => {
        t.duration = await probeDuration(t.ref)
      }),
    )
    return local
  }
  return ytdlpTracks(`ytsearch1:${q}`)
}

// ---------- discovery: search, radio, artist ----------
export const ytId = (url?: string) => url?.match(/(?:v=|youtu\.be\/|\/shorts\/)([\w-]{11})/)?.[1]

export async function searchSongs(q: string, n = 10): Promise<Track[]> {
  return ytdlpTracks(`ytsearch${n}:${q}`)
}

export type PlaylistHit = { title: string; url: string; owner?: string }
export async function searchPlaylists(q: string, n = 10): Promise<PlaylistHit[]> {
  const out = await run(YTDLP, [
    '--flat-playlist',
    '--no-warnings',
    '--playlist-end',
    String(n),
    '--print',
    '%(title)s\t%(url)s\t%(uploader,channel)s',
    `https://www.youtube.com/results?search_query=${encodeURIComponent(q)}&sp=EgIQAw%3D%3D`,
  ])
  return out
    .split('\n')
    .map(l => l.trim())
    .filter(Boolean)
    .map(l => {
      const [title, url, owner] = l.split('\t')
      return { title: na(title) ?? url, url, owner: na(owner) }
    })
    .filter(p => /list=/.test(p.url))
}

// YouTube "Mix" (radio): list=RD<videoId> gives an endless-style playlist of similar songs.
export async function radioTracks(seed: string, count = 25): Promise<{ seedTitle: string; tracks: Track[] }> {
  let id = ytId(seed)
  let seedTitle = seed
  if (!id) {
    const [hit] = await searchSongs(seed, 1)
    if (!hit) throw new Error('no song found to start the radio from')
    id = ytId(hit.url)
    seedTitle = hit.title
    if (!id) throw new Error('the seed is not a YouTube video')
  }
  const tracks = await ytdlpTracks(`https://www.youtube.com/watch?v=${id}&list=RD${id}`, 'YouTube radio', Math.max(count, 25))
  if (tracks[0] && ytId(tracks[0].url) === id) seedTitle = tracks[0].title
  return { seedTitle, tracks: tracks.slice(0, count) }
}

// Name of a YouTube channel without the "- Topic" / VEVO / "Official" decorations.
export const channelName = (n: string) =>
  norm(
    n
      .replace(/\s*-\s*Topic$/i, '')
      .replace(/VEVO$/i, '')
      .replace(/\s+Official( Channel)?$/i, ''),
  )

// The artist's own YouTube channel: the first channel whose name is the artist's name.
export async function findArtistChannel(name: string): Promise<string | undefined> {
  const out = await run(YTDLP, [
    '--flat-playlist',
    '--no-warnings',
    '--playlist-end',
    '8',
    '--print',
    '%(title)s\t%(url)s',
    `https://www.youtube.com/results?search_query=${encodeURIComponent(name)}&sp=EgIQAg%3D%3D`,
  ])
  const key = norm(name)
  for (const l of out.split('\n')) {
    const [title, url] = l.trim().split('\t')
    if (!url || /\s*-\s*Topic$/i.test(title ?? '')) continue // Topic channels have no uploads page
    if (channelName(title ?? '') === key) return url
  }
  return undefined
}

export async function artistTracks(name: string, count: number): Promise<Track[]> {
  const key = norm(name)
  const seen = new Set<string>()
  const usable = (t: Track) => {
    const d = t.duration ?? 0
    if (d && (d < 60 || d > 900)) return false // skip shorts and long compilations
    if (/\b(merch|teaser|trailer|reaction|interview|behind the scenes|announcement|livestream)\b/i.test(t.title)) return false
    const k = norm(cleanTitle(t.title))
    if (seen.has(k)) return false
    seen.add(k)
    return true
  }
  // 1. The artist's own channel (what the artist really uploaded).
  let pool: Track[] = []
  try {
    const channel = await findArtistChannel(name)
    if (channel) pool = (await ytdlpTracks(`${channel.replace(/\/$/, '')}/videos`, 'YouTube', 100)).filter(usable)
  } catch (err) {
    process.stderr.write(`prts music: artist channel lookup failed: ${err}\n`)
  }
  // 2. Fallback: a search, keeping only results uploaded by the artist (or titled "Artist - Song").
  if (pool.length < Math.min(5, count)) {
    seen.clear()
    const word = new RegExp(`(^| )${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}( |$)`)
    const raw = await searchSongs(`${name} official audio`, Math.min(50, count * 3))
    const strict = raw.filter(t => (channelName(t.artist ?? '') === key || (norm(t.title).startsWith(key + ' ') && word.test(norm(t.title)))) && usable(t))
    pool = [...pool, ...strict]
  }
  shuffle(pool)
  return pool.slice(0, count)
}

// Results waiting for the user to pick from a select menu.
export type Pick = { userId: string; expires: number } & ({ kind: 'songs'; tracks: Track[] } | { kind: 'playlists'; lists: PlaylistHit[] })
export const picks = new Map<string, Pick>()
export const PICK_TTL = 10 * 60_000
export function newPick(p: Pick): string {
  const now = Date.now()
  for (const [k, v] of picks) if (v.expires < now) picks.delete(k)
  const token = Math.random().toString(36).slice(2, 10)
  picks.set(token, p)
  return token
}
