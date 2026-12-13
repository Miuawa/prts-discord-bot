// Part of src/music.ts (split 2026-12-01): playback.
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
import { refreshPanel } from './panel.ts'
import { linkStream } from './stream.ts'
import { AUTHOR, COLOR, FOOTER, type GuildState, type Played, type Track, fmt, len, link, pushHistory, short, states } from './state.ts'

// ---------- playback ----------
export function makeResource(st: GuildState, t: Track): AudioResource {
  if (t.kind === 'file') return createAudioResource(t.ref)
  return createAudioResource(linkStream(st, t.ref), { inputType: StreamType.Arbitrary })
}

export function killProc(st: GuildState) {
  try {
    st.proc?.kill()
  } catch {}
  st.proc = undefined
}

// Logs the song that just stopped (finished, skipped or cut off). Songs that
// failed instantly (under 3 s) are not logged.
export function finishCurrent(guildId: string, st: GuildState): Played | undefined {
  const t = st.current
  if (!t) return undefined
  const secs = (st.resource?.playbackDuration ?? 0) / 1000
  const e: Played = { title: t.title, url: t.url, requester: t.requester, duration: t.live ? Math.round(secs) : t.duration, live: t.live, at: Date.now(), ...(st.skipped ? { skipped: true } : {}) }
  st.skipped = false
  if (secs < 3) return undefined
  st.history.push(e)
  pushHistory(guildId, e)
  return e
}

// The panel of a song that is over becomes a one-line log entry without buttons,
// so old panels never sit there frozen on "NOW PLAYING".
export function retirePanel(st: GuildState, e?: Played, failed?: string): void {
  const old = st.panel
  st.panel = undefined
  if (!old) return
  const emb = new EmbedBuilder().setColor(COLOR.idle)
  if (e) emb.setDescription(`${e.skipped ? '⏭ Skipped' : '✔ Played'} · ${link(e.title, e.url, 80)}${e.requester ? ` · ${e.requester}` : ''} · \`${len(e)}\``)
  else if (failed) emb.setDescription(`⚠ Playback failed. I apologize. (${short(failed, 260)})`)
  else emb.setDescription('Track ended.')
  void old.edit({ embeds: [emb], components: [] }).catch(() => {})
}

// Everything has been played: the last panel turns into a summary of the session.
export function summaryEmbed(history: Played[], title: string, note: string): EmbedBuilder {
  const e = new EmbedBuilder().setColor(COLOR.idle).setAuthor({ name: AUTHOR }).setFooter({ text: FOOTER }).setTitle(title)
  const shown = history.slice(-25)
  const first = history.length - shown.length
  const lines = shown.map(
    (h, n) => `\`${String(first + n + 1).padStart(2, '0')}\` ${h.skipped ? '⏭' : '✔'} ${link(h.title, h.url, 55)}${h.requester ? ` · ${short(h.requester, 20)}` : ''} · \`${len(h)}\``,
  )
  const total = history.reduce((s, h) => s + (h.duration ?? 0), 0)
  const skipped = history.filter(h => h.skipped).length
  e.setDescription([note, '', ...(first ? [`…${first} earlier song(s) not shown.`] : []), ...lines].join('\n'))
  e.addFields({ name: 'Session', value: `**${history.length}** songs · **${fmt(total)}** total${skipped ? ` · ${skipped} skipped` : ''}` })
  return e
}

export async function endSession(guildId: string, st: GuildState, note: string, title = 'Playback complete'): Promise<void> {
  const hist = st.history
  st.history = []
  const old = st.panel
  st.panel = undefined
  if (!hist.length) {
    if (old) await old.edit({ components: [] }).catch(() => {})
    return
  }
  const payload = { embeds: [summaryEmbed(hist, title, note)], components: [] }
  if (
    old &&
    (await old.edit(payload).then(
      () => true,
      () => false,
    ))
  )
    return
  await st.channel?.send(payload).catch(() => {})
}

export function playNext(guildId: string): void {
  const st = states.get(guildId)
  if (!st) return
  killProc(st)
  // While looping, the same panel is edited in place: no history entry, no
  // retired "Played" line and no new panel. Only tracks that actually played
  // count, so a broken link can't spin in a fast fail-and-retry cycle.
  const silent = st.loop !== 'off' && !!st.current && (st.resource?.playbackDuration ?? 0) > 5000
  const wasSkipped = !!st.skipped
  const ended = st.current
  const done = silent ? undefined : finishCurrent(guildId, st)
  const failed = st.failed && ended ? `${short(ended.title, 80)}: ${st.failed}` : undefined
  st.failed = undefined
  if (silent) st.skipped = false
  let next: Track | undefined
  if (silent && st.loop === 'track' && !wasSkipped) next = st.current
  else {
    if (silent && st.loop === 'queue') st.queue.push(st.current!)
    next = st.queue.shift()
  }
  st.current = next
  st.resource = undefined
  if (!next) {
    if (failed && !done) retirePanel(st, undefined, failed)
    void endSession(guildId, st, 'Queue empty. All systems operational.')
    return
  }
  if (!silent) retirePanel(st, done, failed)
  try {
    st.resource = makeResource(st, next)
    st.player.play(st.resource)
    st.played++
    void refreshPanel(guildId, !silent || !st.panel)
  } catch (err) {
    process.stderr.write(`prts music: failed to play ${next.ref}: ${err}\n`)
    playNext(guildId)
  }
}

export function getState(guildId: string): GuildState {
  let st = states.get(guildId)
  if (!st) {
    const player = createAudioPlayer({ behaviors: { noSubscriber: NoSubscriberBehavior.Pause } })
    st = { player, queue: [], loop: 'off', played: 0, history: [] }
    states.set(guildId, st)
    player.on(AudioPlayerStatus.Idle, () => playNext(guildId))
    player.on('error', err => process.stderr.write(`prts music: player error: ${err.message}\n`))
  }
  return st
}

export async function cleanup(guildId: string, note: string) {
  const st = states.get(guildId)
  if (!st) return
  st.queue = []
  st.loop = 'off'
  if (st.timer) clearInterval(st.timer)
  killProc(st)
  finishCurrent(guildId, st)
  st.current = undefined
  st.player.removeAllListeners(AudioPlayerStatus.Idle)
  st.player.stop(true)
  await endSession(guildId, st, note, 'Playback terminated')
  states.delete(guildId)
}

export function shuffle<T>(a: T[]) {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[a[i], a[j]] = [a[j], a[i]]
  }
}

// Shown only on request (/music queue or the Queue button), never posted on its own.
export function queueReply(st?: GuildState): { content?: string; embeds?: EmbedBuilder[]; components?: any[] } {
  if (!st?.current) return { content: '[PRTS] No playback in progress. The queue is empty.' }
  const lines = st.queue.map((t, n) => `\`${String(n + 1).padStart(2, '0')}\` ${link(t.title, t.url, 60)}${t.requester ? ` · ${short(t.requester, 20)}` : ''} · \`${len(t)}\``)
  const total = st.queue.reduce((s, t) => s + (t.duration ?? 0), 0)
  const head = `▶ **${link(st.current.title, st.current.url, 70)}** · \`${len(st.current)}\`\n\n`
  const make = (body: string, k: number, n: number) =>
    new EmbedBuilder()
      .setColor(COLOR.playing)
      .setAuthor({ name: AUTHOR })
      .setTitle(`Playback queue${st.loop === 'track' ? '  ·  🔂 track loop' : st.loop === 'queue' ? '  ·  🔁 playlist loop' : ''}`)
      .setDescription(head + (body || '_Nothing queued after this._'))
      .setFooter({ text: st.queue.length ? `${st.queue.length} waiting · about ${fmt(total)} remaining${n > 1 ? ` · page ${k + 1} of ${n}` : ''}` : FOOTER })
  // Fifteen songs a page; the page buttons switch the same message.
  return paged(lines.length ? linePages(lines, make, 3500, 15) : [make('', 0, 1)])
}
