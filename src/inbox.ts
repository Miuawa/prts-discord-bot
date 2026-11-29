// Cleans up inbox/: the pictures and files people send PRTS, saved so Claude can open them.
// Once Claude has replied in a chat, that chat's files are deleted a little later
// (AFTER_REPLY_MS, so a reply split into several messages, or one that posts the picture
// back, can still use them). Anything older than the keep time (PRTS Control's Clean-up row,
// or PRTS_INBOX_KEEP_MINUTES) is deleted too: files Claude never answered, files
// from before a restart, and files the local model used.
import { readdirSync, readFileSync, rmSync, statSync } from 'fs'
import { join, sep } from 'path'
import { CACHE_DIR } from './paths.ts'

export const AFTER_REPLY_MS = 10 * 60_000
/** Clean-up choices from PRTS Control (its Clean-up row writes this file). */
export const CLEANUP_FILE = join(CACHE_DIR, 'cleanup.json')
export type CleanupSettings = { inboxMinutes: number; chatLogDays: number }
export const CLEANUP_DEFAULTS: CleanupSettings = { inboxMinutes: 60, chatLogDays: 90 }

/** The keep times: a setting in .env wins, then PRTS Control's choice, then the defaults. 0 = keep everything. */
export function readCleanup(env: Record<string, string | undefined> = process.env, file = CLEANUP_FILE): CleanupSettings {
  let f: Record<string, unknown> = {}
  try {
    f = JSON.parse(readFileSync(file, 'utf8'))
  } catch {}
  const pick = (vals: unknown[], def: number) => {
    for (const v of vals) {
      if (v === undefined || v === null || v === '') continue
      const n = Number(v)
      if (Number.isFinite(n) && n >= 0) return n
    }
    return def
  }
  return {
    inboxMinutes: pick([env.PRTS_INBOX_KEEP_MINUTES, f.inboxMinutes], CLEANUP_DEFAULTS.inboxMinutes),
    chatLogDays: pick([env.PRTS_CHAT_LOGS_KEEP_DAYS, f.chatLogDays], CLEANUP_DEFAULTS.chatLogDays),
  }
}

/** The longest any inbox file stays, in ms (read again at every sweep, so a change applies without a restart). */
export function keepMs(env: Record<string, string | undefined> = process.env, file = CLEANUP_FILE): number {
  return readCleanup(env, file).inboxMinutes * 60_000
}
export const SWEEP_MS = 10 * 60_000

type Timer = { cancel(): void }
export type InboxDeps = {
  now?: () => number
  later?: (ms: number, fn: () => void) => Timer
  log?: (s: string) => void
  maxAgeMs?: number
}

export class InboxCleaner {
  private files = new Map<string, Set<string>>()
  private timers = new Map<string, Timer>()
  private now: () => number
  private later: (ms: number, fn: () => void) => Timer
  private log: (s: string) => void
  private maxAge: () => number

  constructor(
    private dir: string,
    deps: InboxDeps = {},
  ) {
    this.now = deps.now ?? Date.now
    this.later =
      deps.later ??
      ((ms, fn) => {
        const t = setTimeout(fn, ms)
        t.unref?.()
        return { cancel: () => clearTimeout(t) }
      })
    this.log = deps.log ?? (() => {})
    const fixed = deps.maxAgeMs
    this.maxAge = fixed === undefined ? () => keepMs() : () => fixed
  }

  /** False when the keep time is 0 ("Keep all"): nothing is ever deleted. */
  get enabled(): boolean {
    return this.maxAge() > 0
  }

  /** Remembers which chat a saved file (and its GIF/video frame sheet) belongs to. */
  track(chatId: string, paths: (string | null | undefined)[]): void {
    const set = this.files.get(chatId) ?? new Set<string>()
    for (const p of paths) if (p && this.inside(p)) set.add(p)
    if (set.size) this.files.set(chatId, set)
  }

  /** Claude replied in this chat: delete its files after AFTER_REPLY_MS (each reply restarts the wait). */
  replied(chatId: string): void {
    if (!this.enabled || !this.files.has(chatId)) return
    this.timers.get(chatId)?.cancel()
    this.timers.set(
      chatId,
      this.later(AFTER_REPLY_MS, () => this.dropChat(chatId)),
    )
  }

  /** Deletes a chat's tracked files now. Returns how many were removed. */
  dropChat(chatId: string): number {
    this.timers.get(chatId)?.cancel()
    this.timers.delete(chatId)
    const set = this.files.get(chatId)
    this.files.delete(chatId)
    let n = 0
    for (const p of set ?? []) if (this.remove(p)) n++
    if (n) this.log(`inbox: removed ${n} file(s) after the reply`)
    return n
  }

  /** Deletes every inbox file older than the keep time. Returns how many were removed. */
  sweep(): number {
    const maxAge = this.maxAge()
    if (maxAge <= 0) return 0
    let names: string[]
    try {
      names = readdirSync(this.dir)
    } catch {
      return 0
    }
    let n = 0
    for (const name of names) {
      const p = join(this.dir, name)
      try {
        const st = statSync(p)
        if (st.isFile() && this.now() - st.mtimeMs > maxAge && this.remove(p)) n++
      } catch {}
    }
    for (const [chat, set] of this.files) {
      for (const p of set) {
        try {
          statSync(p)
        } catch {
          set.delete(p)
        }
      }
      if (!set.size) this.files.delete(chat)
    }
    if (n) this.log(`inbox: removed ${n} old file(s)`)
    return n
  }

  private inside(p: string): boolean {
    return p.startsWith(this.dir + sep)
  }

  private remove(p: string): boolean {
    if (!this.inside(p)) return false
    try {
      rmSync(p, { force: true })
      return true
    } catch {
      return false
    }
  }
}
