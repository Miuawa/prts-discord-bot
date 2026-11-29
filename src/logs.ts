// Keeps logs/ from growing forever (both systems; Linux's bot log is in the journal, which
// trims itself). Runs in the bot with the inbox clean-up (every 10 minutes by default):
// - logs/chat-logs/: saved narrator chats (they hold Discord messages) older than
//   the chosen number of days (PRTS Control's Clean-up row or PRTS_CHAT_LOGS_KEEP_DAYS;
//   default 90, 0 keeps them all) are deleted.
// - any logs/*.log over the size limit (default 5 MB) is cut down to its last part (1 MB at most). A log another program holds
//   open (Windows: bot.log, llama.log while running) is skipped; its launcher rotates it.
import { readdirSync, statSync, rmSync, openSync, readSync, closeSync, writeFileSync } from 'fs'
import { join } from 'path'
import { CLEANUP_FILE, readCleanup } from './inbox.ts'

const MB = 1024 * 1024

/** Days to keep saved chats: PRTS_CHAT_LOGS_KEEP_DAYS, else PRTS Control's choice, else 90. 0 keeps them. */
export function keepDays(env: Record<string, string | undefined> = process.env, file = CLEANUP_FILE): number {
  return readCleanup(env, file).chatLogDays
}

/** Returns what it did, for the bot log. */
export function cleanLogs(dir: string, opts: { now?: number; days?: number; maxMB?: number } = {}): { chats: number; trimmed: string[] } {
  const now = opts.now ?? Date.now()
  const c = opts.days === undefined || opts.maxMB === undefined ? readCleanup() : null
  const days = opts.days ?? c!.chatLogDays
  const maxBytes = (opts.maxMB ?? c!.logMaxMB) * MB
  const keepBytes = Math.min(MB, Math.floor(maxBytes / 2))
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
  for (const name of maxBytes > 0 ? safeList(dir) : []) {
    if (!name.endsWith('.log')) continue
    const p = join(dir, name)
    try {
      const st = statSync(p)
      if (!st.isFile() || st.size <= maxBytes) continue
      const fd = openSync(p, 'r')
      const buf = Buffer.alloc(keepBytes)
      const got = readSync(fd, buf, 0, keepBytes, st.size - keepBytes)
      closeSync(fd)
      let tail = buf.subarray(0, got).toString('utf8')
      tail = tail.slice(tail.indexOf('\n') + 1) // start on a whole line
      writeFileSync(p, `[PRTS] Log trimmed to its last ${Math.round(keepBytes / 1024)} KB on ${new Date(now).toISOString()}\n` + tail)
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
