// When the Claude Code narrator process started (for /status), read from the OS:
// /proc on Linux, PowerShell on Windows. Moved out of bot.ts.
import { execFile } from 'child_process'
import { readdirSync, readFileSync } from 'fs'

// When the narrator (the Claude Code session) itself started, read from its process.
// The bridge time above only says when it last connected to the bot, which resets on every bot restart.
export const narratorStartedAt = (): Promise<number | null> => (process.platform === 'win32' ? narratorStartedAtWindows() : narratorStartedAtLinux())

// Linux: find the claude process started with --dangerously-load-development-channels in /proc;
// its start time is field 22 of /proc/<pid>/stat, in clock ticks since boot.
export function narratorStartedAtLinux(): Promise<number | null> {
  try {
    const bootSec = Number(/^btime (\d+)$/m.exec(readFileSync('/proc/stat', 'utf8'))?.[1])
    const HZ = 100 // USER_HZ is 100 on every mainstream Linux build
    let best: number | null = null
    for (const pid of readdirSync('/proc')) {
      if (!/^\d+$/.test(pid)) continue
      let cmd: string
      try {
        cmd = readFileSync(`/proc/${pid}/cmdline`, 'utf8')
      } catch {
        continue
      }
      const args = cmd.split('\0')
      if (!args.includes('--dangerously-load-development-channels')) continue
      if (!args.slice(0, 2).some(a => /(^|\/)claude(\.exe|\.js)?$|claude-code/.test(a))) continue
      const stat = readFileSync(`/proc/${pid}/stat`, 'utf8')
      const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ')
      const ticks = Number(fields[19]) // field 22 overall; fields[0] is field 3
      const t = (bootSec + ticks / HZ) * 1000
      if (Number.isFinite(t) && (best === null || t < best)) best = t
    }
    return Promise.resolve(best)
  } catch {
    return Promise.resolve(null)
  }
}

export const narratorStartedAtWindows = (): Promise<number | null> =>
  new Promise(resolve => {
    const ps =
      "Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'claude.exe' -and $_.CommandLine -like '*--dangerously-load-development-channels*' } | Sort-Object CreationDate | Select-Object -First 1 | ForEach-Object { [DateTimeOffset]::new($_.CreationDate).ToUnixTimeMilliseconds() }"
    execFile('powershell.exe', ['-NoProfile', '-Command', ps], { timeout: 8000, windowsHide: true }, (err, out) => {
      const t = Number(String(out).trim())
      resolve(err || !Number.isFinite(t) || t <= 0 ? null : t)
    })
  })
