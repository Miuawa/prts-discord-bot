// The PRTS look shared by every bot reply: one colour set, one footer, and a
// "PRTS · <module>" header line on each embed, like the music panel's
// "PRTS · Audio Playback Module".
import { EmbedBuilder } from 'discord.js'

// PRTS red (the glowing diamond of its mainframe and enemy sprite) for every normal reply; amber only for
// warnings and errors, grey for empty states.
export const COLOR = { info: 0xe0383e, ok: 0xe0383e, warn: 0xf2a33a, dim: 0x5c6670 }
import { PRTS_LOGO } from './art.ts'
export const FOOTER = 'Primitive Rhodes Island Terminal Service'

/** The PRTS module each command and button answers as. */
export const SECTION: Record<string, string> = {
  operator: 'Operator Archives',
  skin: 'Outfit Archives',
  tier: 'Tier Assessment',
  farm: 'Farming Guide',
  recruit: 'Recruitment Analysis',
  base: 'RIIC Base Records',
  wiki: 'Terra Wiki Records',
  story: 'Story Records',
  myrtle: 'Myrtle Uplink',
  roll: 'Probability Module',
  remind: 'Reminder Service',
  help: 'Function List',
  events: 'Event Schedule',
  stage: 'Combat Records',
  enemy: 'Enemy Handbook',
  compare: 'Operator Comparison',
  materials: 'Materials Planning',
  status: 'System Status',
  rp: 'Roleplay Module',
}

/** Adds the "PRTS · <section>" header to embeds that have none yet. */
export function stampEmbeds(payload: unknown, section: string): unknown {
  if (!section || !payload || typeof payload !== 'object') return payload
  const embeds = (payload as { embeds?: unknown[] }).embeds
  if (!Array.isArray(embeds)) return payload
  // Only the first embed gets the header; later ones are captions or continuations of it.
  for (const e of embeds.slice(0, 1)) {
    if (e instanceof EmbedBuilder) {
      if (!e.data.author) e.setAuthor({ name: `PRTS · ${section}`, iconURL: PRTS_LOGO })
    } else if (e && typeof e === 'object' && !(e as any).author) (e as any).author = { name: `PRTS · ${section}`, icon_url: PRTS_LOGO }
  }
  return payload
}

// ---------- the terminal (after the ama-10 terminal, ama-10.arknights.global) ----------
// Palette there: background #050505, text #e8e8e8, dim #6a6a6a, error #c66, signal #bbff00.
// Plain code blocks only: Discord's ```ansi colours show up as raw codes in some apps
// (Hierda's, 2026-12-01), so the terminal look is monospace text, a `>` prompt, and
// "error:" in front of failures, like the ama-10 terminal's own error lines.
const ERROR_WORDS =
  /insufficient permissions|denied|failed|unavailable|unreachable|not found|refused|limit reached|cannot|could not|error|timed? ?out|timeout|revoked|verification failed|not (being )?recorded|nothing (is|was)|invalid|unable|apologi[sz]e/i

/** A plain PRTS system line ("[PRTS] …") as terminal output, or null when it needs Discord formatting. */
export function terminalText(content: string): string | null {
  if (!content.startsWith('[PRTS] ')) return null
  // A /prts answer from the AI (it carries the card footer) is never boxed.
  if (content.includes(FOOTER)) return null
  // Keep messages Discord must render: mentions, channels, timestamps, links, emoji, headings.
  const [body, ...sub] = content.split(/\n(?=-# )/)
  if (/<[@#:t]|https?:\/\/|\]\(|```|^#|\n#/.test(body)) return null
  const text = body
    .slice(7)
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
  const failed = ERROR_WORDS.test(text)
  const lines = text
    .split('\n')
    .filter(l => l.trim())
    .map((l, k) => (k ? `  ${l}` : failed ? `error: ${l.charAt(0).toLowerCase()}${l.slice(1)}` : `> ${l}`))
  if (lines.join('\n').length > 1800) return null
  return ['```', ...lines, '```', ...sub].join('\n')
}

/** Turns "[PRTS] …" contents of a reply payload into terminal output. */
export function terminalPayload(p: unknown): unknown {
  if (typeof p === 'string') return terminalText(p) ?? p
  if (p && typeof p === 'object' && typeof (p as any).content === 'string') {
    const t = terminalText((p as any).content)
    if (t) return { ...(p as object), content: t }
  }
  return p
}

// ---------- full terminal output (/preferences terminal on: true) ----------
// Every card becomes plain terminal text, like the PRTS terminal: no pictures at all; the
// links it had are listed under the block, so they stay clickable.
export type Resolve = { user?: (id: string) => string | undefined; channel?: (id: string) => string | undefined }

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
function when(sec: number, style: string): string {
  const d = new Date(sec * 1000)
  const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  if (style === 'R') {
    const diff = Math.round((sec * 1000 - Date.now()) / 60_000)
    const a = Math.abs(diff)
    const span = a < 60 ? `${a} min` : a < 2880 ? `${Math.round(a / 60)} h` : `${Math.round(a / 1440)} d`
    return diff >= 0 ? `in ${span}` : `${span} ago`
  }
  const date = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  return style === 't' || style === 'T' ? hm : style === 'd' || style === 'D' ? `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}` : `${date} ${hm}`
}

/** Discord markdown and tokens as plain terminal text; links are collected into `links`. */
export function plainTerm(text: string, links: { label: string; url: string }[] = [], r: Resolve = {}): string {
  return text
    .replace(/```[a-z]*\n?([\s\S]*?)```/g, '$1')
    .replace(/\[([^\]]+)\]\(<?(https?:\/\/[^)>\s]+)>?\)/g, (_m, label: string, url: string) => {
      const l = label.replace(/[*_`~]/g, '')
      if (!links.some(x => x.url === url)) links.push({ label: l, url })
      return l
    })
    .replace(/<t:(\d+)(?::([tTdDfFR]))?>/g, (_m, t: string, st: string) => when(Number(t), st ?? 'f'))
    .replace(/<@!?(\d+)>/g, (_m, id: string) => `@${r.user?.(id) ?? 'user'}`)
    .replace(/<@&(\d+)>/g, '@role')
    .replace(/<#(\d+)>/g, (_m, id: string) => `#${r.channel?.(id) ?? 'channel'}`)
    .replace(/<:prts_star:\d+>/g, '★')
    .replace(/<a?:prts_\w+:\d+> ?/g, '')
    .replace(/<a?:(\w+):\d+>/g, ':$1:')
    .replace(/^-# /gm, '')
    .replace(/^#{1,3} /gm, '')
    .replace(/^> /gm, '│ ')
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/__(.+?)__/g, '$1')
    .replace(/~~(.+?)~~/g, '$1')
    .replace(/(^|[\s(])[*_]([^*_\n]+)[*_](?=[\s).,!?:;]|$)/gm, '$1$2')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/`/g, "'")
}

/** One card as terminal lines. */
function cardLines(d: any, links: { label: string; url: string }[], r: Resolve): string[] {
  const out: string[] = []
  if (d.title) out.push(`> ${plainTerm(d.title, links, r)}`)
  if (d.url && !links.some(x => x.url === d.url)) links.unshift({ label: d.title ? plainTerm(d.title, [], r).slice(0, 40) : 'link', url: d.url })
  if (d.description) out.push('', ...plainTerm(d.description, links, r).split('\n'))
  for (const f of d.fields ?? []) {
    const name = plainTerm(String(f.name ?? ''), links, r).trim()
    const value = plainTerm(String(f.value ?? ''), links, r).trim()
    if (!name || name === '\u200b') out.push('', ...value.split('\n'))
    else if (f.inline && !value.includes('\n') && value.length < 60) out.push(`${`${name.toLowerCase()}:`.padEnd(14)}${value}`)
    else out.push('', `-- ${name.toLowerCase()} --`, ...value.split('\n'))
  }
  if (d.footer?.text) out.push('', `// ${plainTerm(String(d.footer.text), [], r).toLowerCase()}`)
  return out
}

/** A reply payload as full terminal output: content system lines and every card. */
export function fullTerminal(p: unknown, opts: { echo?: string; resolve?: Resolve } = {}): unknown {
  // System lines with mentions, links or times become plain terminal text too; their links go under the block.
  const sys = (c: string) => {
    if (!c.startsWith('[PRTS] ') || c.includes(FOOTER)) return null
    const links: { label: string; url: string }[] = []
    const t = terminalText(plainTerm(c, links, opts.resolve ?? {}))
    return t ? `${t}${links.length ? `\n${links.map(x => `[${x.label.slice(0, 40) || 'link'}](${x.url})`).join(' · ')}` : ''}` : null
  }
  const base =
    typeof p === 'string' ? (sys(p) ?? p) : p && typeof p === 'object' && typeof (p as any).content === 'string' && sys((p as any).content) ? { ...(p as object), content: sys((p as any).content) } : p
  if (!base || typeof base !== 'object' || !Array.isArray((base as any).embeds) || !(base as any).embeds.length) return base
  const r = opts.resolve ?? {}
  const embeds = (base as any).embeds.map((e: any) => (e instanceof EmbedBuilder ? e.data : e))
  // Cards that already are terminal output (the archive, /status) stay as they are.
  if (embeds.every((d: any) => String(d.description ?? '').startsWith('```') && !d.fields?.length)) return base
  const links: { label: string; url: string }[] = []
  const lines: string[] = []
  const first = embeds[0]
  if (opts.echo) lines.push(opts.echo)
  const section = String(first.author?.name ?? '')
    .replace(/^PRTS · /, '')
    .toLowerCase()
  if (section) lines.push(`> accessing ${section}...`)
  embeds.forEach((d: any, k: number) => {
    if (k) lines.push('', '────────')
    lines.push(...(lines.length ? [''] : []), ...cardLines(d, links, r))
  })
  // Into terminal blocks of at most ~3900 characters (Discord allows 4096 per card, 10 cards).
  const blocks: string[] = []
  let cur = ''
  for (const l of lines) {
    const line = l.length > 1900 ? `${l.slice(0, 1899)}…` : l
    if (cur && cur.length + line.length + 1 > 3800) {
      blocks.push(cur)
      cur = ''
    }
    cur += `${line}\n`
  }
  if (cur) blocks.push(cur)
  // Link buttons (Wiki, Myrtle, voice lines…) become text links under the block too, like the PRTS
  // terminal; the other buttons and menus stay as they are.
  let components = (base as any).components
  if (Array.isArray(components)) {
    components = components
      .map((row: any) => {
        const json = typeof row?.toJSON === 'function' ? row.toJSON() : row
        const kept = (json?.components ?? []).filter((c: any) => {
          if (c?.type === 2 && c?.style === 5 && c?.url) {
            if (!links.some(x => x.url === c.url)) links.push({ label: String(c.label ?? 'link'), url: c.url })
            return false
          }
          return true
        })
        return kept.length ? { ...json, components: kept } : null
      })
      .filter(Boolean)
  }
  const linkLine = links
    .slice(0, 8)
    .map(x => `[${x.label.replace(/[[\]]/g, '').slice(0, 40) || 'link'}](${x.url})`)
    .join(' · ')
  const out = blocks.slice(0, 10).map((b, k, all) => {
    const e = new EmbedBuilder().setColor(first.color ?? COLOR.dim).setDescription(`\`\`\`\n${b.trimEnd()}\n\`\`\`${k === all.length - 1 && linkLine ? `\n${linkLine}` : ''}`)
    return e
  })
  return { ...(base as object), embeds: out, ...(components ? { components } : {}) }
}

type Replies = { reply: Function; editReply: Function; followUp: Function; update?: Function }
/** Wraps an interaction so every "[PRTS] …" system line it sends comes out as terminal output.
 * Not used for now: Hierda tried it bot-wide on 2026-12-01 and it looked out of place next to the
 * cards, so only the archive and /log use the terminal look. Kept for a later, smaller use. */
export function terminalReplies<T>(i: T, echo?: string, resolve?: Resolve): T {
  const r = i as unknown as Replies & { __term?: boolean }
  if (r.__term) return i
  r.__term = true
  let header = echo
  for (const k of ['reply', 'editReply', 'followUp', 'update'] as const) {
    const orig = r[k]
    if (typeof orig !== 'function') continue
    r[k] = (p: unknown, ...rest: unknown[]) => {
      const hasCards = !!(p && typeof p === 'object' && (p as any).embeds?.length)
      const out = fullTerminal(p, { echo: hasCards ? header : undefined, resolve })
      if (hasCards) header = undefined // the command is typed back once
      return orig.call(i, out, ...rest)
    }
  }
  return i
}
/** Wraps an interaction so every reply it sends carries the section header. */
export function brand<T>(i: T, section: string | undefined): T {
  if (!section) return i
  const r = i as unknown as Replies
  for (const k of ['reply', 'editReply', 'followUp', 'update'] as const) {
    const orig = r[k]
    if (typeof orig !== 'function') continue
    r[k] = (p: unknown, ...rest: unknown[]) => orig.call(i, stampEmbeds(p, section), ...rest)
  }
  return i
}

// Plain-text /prts answers get a light frame matching the command cards: the card
// footer underneath, as Discord subtext (-#) so it stays quiet next to the answer.
// (There used to be a "PRTS · Terminal Interface" header too; it repeated the footer.)
export const CHAT_FOOTER = `-# ${FOOTER}`
/** Room the frame takes in a message, for chunking. */
export const FRAME_CHARS = CHAT_FOOTER.length + 2

/** Strips header or footer lines the model wrote into its text itself. */
function unframe(text: string): string {
  return (
    text
      .replace(/^[ \t]*(?:-#[ \t]*)?PRTS · Terminal Interface[ \t]*(?:\n+|$)/gm, '')
      // The model sometimes starts with the bot's own "[PRTS]" tag; answers don't carry it.
      .replace(/^\s*\[PRTS\]\s*/, '')
      .replace(/\n+\s*(?:-#\s*)?Primitive Rhodes Island Terminal Service\s*$/, '')
      .trim()
  )
}
/** Adds the footer under each reply (`first` is kept for callers; there is no header any more). */
export function frameChunks(chunks: string[], _first: boolean): string[] {
  if (!chunks.length) return chunks
  const out = chunks.map(unframe)
  out[out.length - 1] = `${out[out.length - 1]}\n${CHAT_FOOTER}`
  return out
}
