// Cleans up inbox/: the pictures and files people send PRTS, saved so Claude can open them.
// Once Claude has replied in a chat, that chat's files are deleted a little later
// (AFTER_REPLY_MS, so a reply split into several messages, or one that posts the picture
// back, can still use them). Anything older than PRTS_INBOX_KEEP_MINUTES is deleted too: files Claude never answered, files
// from before a restart, and files the local model used.
import { readdirSync, rmSync, statSync } from 'fs'
import { join, sep } from 'path'

export const AFTER_REPLY_MS = 10 * 60_000
/** PRTS_INBOX_KEEP_MINUTES: the longest any file stays (default 60). 0 keeps everything, as before. */
export function keepMs(env: Record<string, string | undefined> = process.env): number {
  const n = Number(env.PRTS_INBOX_KEEP_MINUTES ?? 60)
  return Number.isFinite(n) && n >= 0 ? n * 60_000 : 60 * 60_000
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
  private maxAge: number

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
    this.maxAge = deps.maxAgeMs ?? keepMs()
  }

  /** False when PRTS_INBOX_KEEP_MINUTES=0: nothing is ever deleted. */
  get enabled(): boolean {
    return this.maxAge > 0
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
    if (!this.enabled) return 0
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
        if (st.isFile() && this.now() - st.mtimeMs > this.maxAge && this.remove(p)) n++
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
