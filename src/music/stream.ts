// Streams a link's audio from yt-dlp. YouTube sometimes refuses a download it
// allows a moment later (HTTP 403), so a refused song is asked for again before
// it is given up, and the reason of a failure is logged and kept for the panel.
import { spawn, type ChildProcess } from 'child_process'
import { PassThrough } from 'stream'
import { YTDLP } from './state.ts'

export type StreamOwner = { proc?: ChildProcess; failed?: string }

const TRIES = 3
const RETRY_MS = 1_000
// Some connections to YouTube hang. yt-dlp waits 20 s before it connects again; 5 s is plenty.
const CONNECT = ['--socket-timeout', '5']

// With a JavaScript runtime yt-dlp uses another YouTube player. It was never refused in
// our tests, but songs start about 6 s later (10 s instead of 4), so only the last try
// uses it. The Bun that runs PRTS is the runtime.
const JS_RUNTIME = ['--js-runtimes', `bun:${process.execPath}`]

export function linkStream(st: StreamOwner, ref: string, cmd: string[] = [YTDLP], waitMs = RETRY_MS): PassThrough {
  const out = new PassThrough()
  out.on('error', () => {}) // the player closes it on skip and stop
  st.failed = undefined

  const attempt = (n: number) => {
    const proc = spawn(cmd[0], [...cmd.slice(1), ...(n === TRIES ? JS_RUNTIME : []), ...CONNECT, '-f', 'bestaudio/best', '--no-playlist', '--no-warnings', '-q', '-o', '-', ref], { windowsHide: true })
    st.proc = proc
    let sent = false
    let err = ''
    let ended = false
    proc.stdout.once('data', () => (sent = true))
    proc.stdout.pipe(out, { end: false })
    proc.stderr.on('data', d => (err = (err + d).slice(-2000)))

    const finish = (failure?: string) => {
      if (ended) return
      ended = true
      // Skipped or stopped: killProc cleared st.proc, or another song owns it now.
      if (!failure || st.proc !== proc) return void out.end()
      process.stderr.write(`prts music: yt-dlp failed (try ${n} of ${TRIES}) for ${ref}: ${failure}\n`)
      if (!sent && n < TRIES && /HTTP Error 403/i.test(failure)) {
        setTimeout(() => (st.proc === proc ? attempt(n + 1) : out.end()), waitMs)
        return
      }
      st.failed = failure
      out.end()
    }
    proc.on('error', e => finish(e.message))
    proc.on('close', code => {
      const last = err.trim().split('\n').pop() ?? ''
      finish(code === 0 ? undefined : last.replace(/^ERROR:\s*/, '') || `exit ${code}`)
    })
  }
  attempt(1)
  return out
}
