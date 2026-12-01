// Small helpers for messages and attachments: splitting long replies, safe file
// names, GIF/video frame sheets and the messages before one. Moved out of bot.ts.
import { execFile } from 'child_process'
import type { Attachment, Message } from 'discord.js'

// Discord caps messages at 2000 chars (hard limit — larger sends reject).
// Split long replies, preferring paragraph boundaries when chunkMode is
// 'newline'.

export function chunk(text: string, limit: number, mode: 'length' | 'newline'): string[] {
  if (text.length <= limit) return [text]
  const out: string[] = []
  let rest = text
  while (rest.length > limit) {
    let cut = limit
    if (mode === 'newline') {
      // Prefer the last double-newline (paragraph), then single newline,
      // then space. Fall back to hard cut.
      const para = rest.lastIndexOf('\n\n', limit)
      const line = rest.lastIndexOf('\n', limit)
      const space = rest.lastIndexOf(' ', limit)
      cut = para > limit / 2 ? para : line > limit / 2 ? line : space > 0 ? space : limit
    }
    out.push(rest.slice(0, cut))
    rest = rest.slice(cut).replace(/^\n+/, '')
  }
  if (rest) out.push(rest)
  return out
}

// att.name is uploader-controlled. It lands inside a [...] annotation in the
// notification body and inside a newline-joined tool result — both are places
// where delimiter chars let the attacker break out of the untrusted frame.
export function safeAttName(att: Attachment): string {
  return (att.name ?? att.id).replace(/[\[\]\r\n;]/g, '_')
}

export const run = (cmd: string, args: string[]) => new Promise<string>((res, rej) => execFile(cmd, args, { timeout: 30_000, windowsHide: true }, (e, out) => (e ? rej(e) : res(String(out)))))

// A GIF or video becomes one PNG sheet of evenly spaced frames, so Claude can see the motion (no audio).
export async function makeFrameSheet(path: string, contentType: string | null): Promise<string | null> {
  if (!/^(image\/gif|video\/)/.test(contentType ?? '')) return null
  try {
    const dur = parseFloat((await run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', path])).trim())
    const fps = dur > 0 ? Math.min(12 / dur, 12).toFixed(4) : '1'
    const out = path.replace(/\.[^.\\/]+$/, '') + '-frames.png'
    await run('ffmpeg', ['-y', '-v', 'error', '-i', path, '-vf', `fps=${fps},scale=360:-2,tile=4x3`, '-frames:v', '1', out])
    return out
  } catch {
    return null
  }
}

// Up to n messages just before one message, as "user: text" lines, for context.
export async function contextBefore(ch: any, id: string, n = 4): Promise<string> {
  try {
    const got = await ch.messages.fetch({ before: id, limit: n })
    return [...got.values()]
      .reverse()
      .map((m: Message) => `${m.author.username}: ${(m.content || (m.attachments.size ? '(attachment)' : '')).replace(/[\r\n;]+/g, ' ').slice(0, 200)}`)
      .join(' | ')
  } catch {
    return ''
  }
}
