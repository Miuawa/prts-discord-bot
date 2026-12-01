// The look of real-time logs, after the ama-10 terminal (ama-10.arknights.global):
// a dark screen, monospace lines, grey meta text, white speech, red alerts and a
// blinking underline prompt. In Discord that is a plain code block (Discord's colour
// codes show raw in some apps).

/** Kept as plain text on purpose: Discord's ```ansi colours show raw in some apps. g meta, r alert,
 * w text, b name, s signal; each is the text unchanged, so the log code reads like the terminal it copies. */
const same = (s: string) => s
export const ansi = { g: same, r: same, w: same, b: same, s: same }

/** Text that cannot break out of a code block. */
export const safe = (s: string) => s.replace(/```/g, 'ʼʼʼ').replace(/\u001b/g, '')

/** Local time (the PC running PRTS), 24 h. */
export const hhmm = (iso: string) => new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })
export const ymd = (iso: string) => {
  const d = new Date(iso)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/** One terminal block for Discord. */
export const term = (lines: string[]) => '```\n' + lines.join('\n') + '\n```'

/** A command echo and PRTS's answer, terminal-style: `> log start "x"` (dim), then the answer. */
export const termReply = (path: string, cmd: string, text: string, alert = false) => term([ansi.g(`> ${path} ${cmd}`), `${ansi.g('>')} ${alert ? ansi.r(text) : ansi.w(text)}`])
/** `> record 0003 // committed.` with the number as the signal accent. */
export const termEnd = (id: number, what = 'committed') => `${ansi.g('> record')} ${ansi.s(String(id).padStart(4, '0'))} ${ansi.g(`// ${what}.`)}`

export type TermLine = { author: string; sentAt: string; content: string; attachments: { name: string; url: string }[] }

/** One transcript line: `[16:20] texas › hi`. */
export const termLine = (m: TermLine, max = 600) => {
  const files = m.attachments.length ? ` ${ansi.g(m.attachments.map(a => `[file: ${a.name}]`).join(' '))}` : ''
  const text = safe(m.content || '').replace(/\n+/g, ' ⏎ ')
  return `${ansi.g(`[${hhmm(m.sentAt)}]`)} ${ansi.b(safe(m.author).slice(0, 32))} ${ansi.g('›')} ${ansi.w(text.length > max ? `${text.slice(0, max - 1)}…` : text)}${files}`
}
