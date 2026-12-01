// Narrator failover (PRTS_BACKEND=auto only). The narrator can stay connected
// and still never answer, for example when its usage limit is reached. When a
// message gets no narrator reply within `waitMs` (PRTS_NARRATOR_WAIT seconds,
// default 90, 0 turns this off), the fallback model answers it, and new
// messages go straight to the fallback for `retryMs` (PRTS_NARRATOR_RETRY
// minutes, default 15). Then the narrator is tried again; any narrator reply
// ends the failover at once. A narrator that answered anything since the
// message counts as working (it may have skipped that message on purpose), so
// only total silence switches.

export type FailoverOptions = {
  waitMs: number
  retryMs: number
  now?: () => number
  /** Timer, replaceable in tests. */
  schedule?: (fn: () => void, ms: number) => void
  log?: (line: string) => void
}

export class NarratorFailover {
  readonly waitMs: number
  readonly retryMs: number
  private downUntil = 0
  private lastReply = 0
  private now: () => number
  private schedule: (fn: () => void, ms: number) => void
  private log: (line: string) => void

  constructor(o: FailoverOptions) {
    this.waitMs = o.waitMs
    this.retryMs = o.retryMs
    this.now = o.now ?? Date.now
    this.schedule = o.schedule ?? ((fn, ms) => void setTimeout(fn, ms).unref?.())
    this.log = o.log ?? (() => {})
  }

  /** Read PRTS_NARRATOR_WAIT (seconds) and PRTS_NARRATOR_RETRY (minutes). */
  static fromEnv(env: Record<string, string | undefined> = process.env, o: Omit<FailoverOptions, 'waitMs' | 'retryMs'> = {}): NarratorFailover {
    const num = (k: string, d: number) => {
      const s = env[k]?.trim()
      const v = Number(s)
      return s && Number.isFinite(v) && v >= 0 ? v : d
    }
    return new NarratorFailover({ ...o, waitMs: num('PRTS_NARRATOR_WAIT', 90) * 1000, retryMs: num('PRTS_NARRATOR_RETRY', 15) * 60_000 })
  }

  get enabled(): boolean {
    return this.waitMs > 0
  }
  /** While true, AI events skip the narrator. */
  get active(): boolean {
    return this.now() < this.downUntil
  }
  /** When the narrator is tried again (ms), or 0. */
  get retryAt(): number {
    return this.active ? this.downUntil : 0
  }

  /** The narrator sent a reply. */
  narratorReplied(): void {
    this.lastReply = this.now()
    if (this.downUntil) {
      this.downUntil = 0
      this.log('narrator answered again; failover ended')
    }
  }

  /** A message went to the narrator: `fallback` runs if no narrator reply arrives in time. */
  watch(fallback: () => void, label = 'the fallback model'): void {
    if (!this.enabled) return
    const sentAt = this.now()
    this.schedule(() => {
      if (this.lastReply >= sentAt) return
      if (!this.active) {
        this.downUntil = this.now() + this.retryMs
        this.log(`narrator did not answer within ${this.waitMs / 1000} s (usage limit or stuck); ${label} answers for ${this.retryMs / 60_000} min`)
      }
      fallback()
    }, this.waitMs)
  }
}
