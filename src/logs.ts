// Keeps logs/ from growing forever (both systems; Linux's bot log is in the journal, which
// trims itself). Runs in the bot at start and every 6 hours:
// - logs/chat-logs/: saved narrator chats (they hold Discord messages) older than
//   the chosen number of days (PRTS Control's Clean-up row or PRTS_CHAT_LOGS_KEEP_DAYS;
//   default 90, 0 keeps them all) are deleted.
// - any logs/*.log over 5 MB is cut down to its last 1 MB. A log another program holds
//   open (Windows: bot.log, llama.log while running) is skipped; its launcher rotates it.
import { readdirSync, statSync, rmSync, openSync, readSync, closeSync, writeFileSync } from 'fs'
import { join } from 'path'
import { CLEANUP_FILE, readCleanup } from './inbox.ts'

export const LOG_SWEEP_MS = 6 * 60 * 60_000
export const MAX_LOG_BYTES = 5 * 1024 * 1024
export const KEEP_LOG_BYTES = 1024 * 1024

/** Days to keep saved chats: PRTS_CHAT_LOGS_KEEP_DAYS, else PRTS Control's choice, else 90. 0 keeps them. */
export function keepDays(env: Record<string, string | undefined> = process.env, file = CLEANUP_FILE): number {
  return readCleanup(env, file).chatLogDays
}

/** Returns what it did, for the bot log. */
export function cleanLogs(dir: string, opts: { now?: number; days?: number } = {}): { chats: number; trimmed: string[] } {
  const now = opts.now ?? Date.now()
  const days = opts.days ?? keepDays()
  let chats = 0
  const trimmed: string[] = []
  if (days > 0) {
    const chatDir = join(dir, 'chat-logs')
    for (const name of safeList(chatDir)) {
      const p = join(chatDir, name)
      try {
        const st = statSync(p)
        if (st.isFile() && now - st.mtimeMs > days * 86_400_000) {
          rmSync(p, { force: true })
          chats++
        }
      } catch {}
    }
  }
  for (const name of safeList(dir)) {
    if (!name.endsWith('.log')) continue
    const p = join(dir, name)
    try {
      const st = statSync(p)
      if (!st.isFile() || st.size <= MAX_LOG_BYTES) continue
      const fd = openSync(p, 'r')
      const buf = Buffer.alloc(KEEP_LOG_BYTES)
      const got = readSync(fd, buf, 0, KEEP_LOG_BYTES, st.size - KEEP_LOG_BYTES)
      closeSync(fd)
      let tail = buf.subarray(0, got).toString('utf8')
      tail = tail.slice(tail.indexOf('\n') + 1) // start on a whole line
      writeFileSync(p, `[PRTS] Log trimmed to its last ${KEEP_LOG_BYTES / 1024 / 1024} MB on ${new Date(now).toISOString()}\n` + tail)
      trimmed.push(name)
    } catch {
      // Held open by another program (Windows) or unreadable: leave it.
    }
  }
  return { chats, trimmed }
}

function safeList(dir: string): string[] {
  try {
    return readdirSync(dir)
  } catch {
    return []
  }
}
