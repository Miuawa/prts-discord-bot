// Real-time logging. "Log to PRTS" (right-click a message › Apps) commits one
// message to PRTS's archive (cache/archive.json); /log start … /log end records a
// channel's conversation as one record; /archive browses, names and deletes records.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'fs'
import { dirname, join } from 'path'
import {
  ActionRowBuilder,
  MessageFlags,
  StringSelectMenuBuilder,
  type AutocompleteInteraction,
  type ChatInputCommandInteraction,
  type Message,
  type MessageContextMenuCommandInteraction,
  type StringSelectMenuInteraction,
} from 'discord.js'
import { registerHelp } from './ark.ts'
import { embed } from './ark/helpers.ts'
import { clip } from './common.ts'
import { clearance } from './clearance.ts'
import { linePages, paged } from './pages.ts'
import { CACHE_DIR } from './paths.ts'
import { COLOR, FOOTER, SECTION, brand } from './theme.ts'
import { sysText, terminalFor } from './style.ts'
import { ansi, hhmm, safe, term, termEnd, termLine, termReply, ymd } from './archive-term.ts'

SECTION.archive = 'Real-time Logging'
SECTION.log = 'Real-time Logging'

/** One message in a record. */
export type LogLine = { author: string; authorId: string; sentAt: string; content: string; attachments: { name: string; url: string }[]; link: string }

export type ArchiveEntry = {
  id: number
  /** Optional name, usable instead of the number (unique, not only digits). */
  name?: string
  /** "message": one message (Log to PRTS); "conversation": /log start … /log end. */
  kind?: 'message' | 'conversation'
  /** When it was logged, and by whom. */
  at: string
  by: string
  byName: string
  /** The message (for a conversation: who started it, a summary, and the first message's link). */
  author: string
  authorId: string
  sentAt: string
  content: string
  attachments: { name: string; url: string }[]
  link: string
  /** Conversation records: every message, and where. */
  messages?: LogLine[]
  channel?: string
  endedAt?: string
  /** Sealed: only whoever logged it and staff see it; others see "> log found: ???". */
  sealed?: boolean
  /** Words blacked out (█████) wherever the record is shown. */
  redact?: string[]
}
type Store = { next: number; entries: ArchiveEntry[] }

/** Names: letters, digits, spaces, - and _, 1 to 40 characters, not only digits. */
export function cleanName(raw: string | null | undefined): string | null {
  const n = (raw ?? '').trim().replace(/\s+/g, ' ')
  if (!n) return null
  if (n.length > 40 || !/^[\p{L}\p{N} _-]+$/u.test(n) || /^\d+$/.test(n)) return ''
  return n
}

export class Archive {
  constructor(private file = process.env.PRTS_ARCHIVE_FILE ?? join(CACHE_DIR, 'archive.json')) {}
  load(): Store {
    try {
      const s = JSON.parse(readFileSync(this.file, 'utf8'))
      return { next: Number(s.next) || 1, entries: Array.isArray(s.entries) ? s.entries : [] }
    } catch {
      return { next: 1, entries: [] }
    }
  }
  private save(s: Store): void {
    mkdirSync(dirname(this.file), { recursive: true })
    writeFileSync(`${this.file}.tmp`, JSON.stringify(s, null, 1) + '\n')
    renameSync(`${this.file}.tmp`, this.file)
  }
  nameTaken(name: string, except?: number): boolean {
    const n = name.toLowerCase()
    return this.load().entries.some(x => x.name?.toLowerCase() === n && x.id !== except)
  }
  /** Adds an entry, or returns the existing one when that single message was logged before. */
  add(e: Omit<ArchiveEntry, 'id'>): { entry: ArchiveEntry; duplicate: boolean } {
    const s = this.load()
    const old = e.kind !== 'conversation' ? s.entries.find(x => x.kind !== 'conversation' && x.link === e.link) : undefined
    if (old) return { entry: old, duplicate: true }
    // Like /remind: the lowest free number, so numbers start again from 1 once records are deleted.
    const used = new Set(s.entries.map(x => x.id))
    let id = 1
    while (used.has(id)) id++
    const entry = { id, ...e }
    if (entry.name && this.nameTaken(entry.name)) delete entry.name
    s.entries.push(entry)
    s.entries.sort((a, b) => a.id - b.id)
    this.save(s)
    return { entry, duplicate: false }
  }
  /** A record by number ("3", "#3") or by name. */
  find(ref: string | number): ArchiveEntry | undefined {
    const r = String(ref).trim().replace(/^#/, '')
    const all = this.load().entries
    if (/^\d+$/.test(r)) return all.find(x => x.id === Number(r))
    return all.find(x => x.name?.toLowerCase() === r.toLowerCase())
  }
  get(id: number): ArchiveEntry | undefined {
    return this.find(id)
  }
  update(id: number, patch: Partial<Omit<ArchiveEntry, 'id'>>): boolean {
    const s = this.load()
    const e = s.entries.find(x => x.id === id)
    if (!e) return false
    Object.assign(e, patch)
    for (const k of Object.keys(patch) as (keyof ArchiveEntry)[]) if (patch[k] === undefined) delete e[k]
    this.save(s)
    return true
  }
  rename(id: number, name: string | null): boolean {
    const s = this.load()
    const e = s.entries.find(x => x.id === id)
    if (!e) return false
    if (name) e.name = name
    else delete e.name
    this.save(s)
    return true
  }
  remove(id: number): boolean {
    const s = this.load()
    const n = s.entries.length
    s.entries = s.entries.filter(x => x.id !== id)
    if (s.entries.length === n) return false
    this.save(s)
    return true
  }
  search(q?: { authorId?: string; text?: string }): ArchiveEntry[] {
    const t = q?.text?.toLowerCase()
    const hit = (x: ArchiveEntry) =>
      !t ||
      x.content.toLowerCase().includes(t) ||
      x.author.toLowerCase().includes(t) ||
      x.name?.toLowerCase().includes(t) ||
      x.messages?.some(m => m.content.toLowerCase().includes(t) || m.author.toLowerCase().includes(t))
    const by = (x: ArchiveEntry) => !q?.authorId || x.authorId === q.authorId || x.messages?.some(m => m.authorId === q.authorId)
    return this.load()
      .entries.filter(x => by(x) && hit(x))
      .sort((a, b) => Date.parse(b.at) - Date.parse(a.at) || b.id - a.id) // newest first
  }
}
export const archive = new Archive()

// ---------- conversation logging (/log start … /log end) ----------
const MAX_LINES = 2000
const MAX_HOURS = 6
type Session = { channelId: string; channel: string; name?: string; sealed?: boolean; by: string; byName: string; startedAt: string; lines: LogLine[] }

export class Sessions {
  private map = new Map<string, Session>()
  private timer: ReturnType<typeof setTimeout> | null = null
  constructor(private file = process.env.PRTS_LOG_SESSIONS_FILE ?? join(CACHE_DIR, 'log-sessions.json')) {
    try {
      for (const s of JSON.parse(readFileSync(this.file, 'utf8')) as Session[]) this.map.set(s.channelId, s)
    } catch {}
  }
  private persist(now = false): void {
    const write = () => {
      this.timer = null
      try {
        mkdirSync(dirname(this.file), { recursive: true })
        writeFileSync(`${this.file}.tmp`, JSON.stringify([...this.map.values()]))
        renameSync(`${this.file}.tmp`, this.file)
      } catch {}
    }
    if (now) return write()
    this.timer ??= setTimeout(write, 2000)
    this.timer.unref?.()
  }
  get(channelId: string): Session | undefined {
    return this.map.get(channelId)
  }
  start(s: Omit<Session, 'lines'>): Session {
    const session = { ...s, lines: [] }
    this.map.set(s.channelId, session)
    this.persist(true)
    return session
  }
  /** Adds a message to the channel's running log (or updates it, when that message was edited).
   * Returns the session when it just hit a limit and should end. */
  record(channelId: string, line: LogLine): Session | null {
    const s = this.map.get(channelId)
    if (!s) return null
    const old = line.link ? s.lines.findIndex(l => l.link === line.link) : -1
    if (old >= 0) {
      s.lines[old] = { ...line, sentAt: s.lines[old].sentAt }
      this.persist()
      return null
    }
    s.lines.push(line)
    this.persist()
    const tooLong = Date.now() - Date.parse(s.startedAt) > MAX_HOURS * 3600_000
    return s.lines.length >= MAX_LINES || tooLong ? s : null
  }
  end(channelId: string): Session | undefined {
    const s = this.map.get(channelId)
    if (!s) return undefined
    this.map.delete(channelId)
    this.persist(true)
    return s
  }
}
export const sessions = new Sessions()

const lineOf = (m: Message): LogLine => ({
  author: m.author?.username ?? 'unknown',
  authorId: m.author?.id ?? '',
  sentAt: m.createdAt.toISOString(),
  content: clip(m.content || m.embeds.map(e => [e.title, e.description].filter(Boolean).join(' · ')).join('\n'), 2000),
  attachments: [...m.attachments.values()].map(a => ({ name: a.name, url: a.url })),
  link: m.url,
})

/** Stores a running log as an archive record. */
function commit(s: Session): ArchiveEntry {
  const first = s.lines[0]
  const people = [...new Set(s.lines.map(l => l.author))]
  return archive.add({
    kind: 'conversation',
    name: s.name,
    ...(s.sealed ? { sealed: true } : {}),
    at: s.startedAt,
    by: s.by,
    byName: s.byName,
    author: s.byName,
    authorId: s.by,
    sentAt: first?.sentAt ?? s.startedAt,
    content: `${s.lines.length} message${s.lines.length === 1 ? '' : 's'} in #${s.channel} from ${people.slice(0, 8).join(', ')}${people.length > 8 ? ` and ${people.length - 8} more` : ''}`,
    attachments: [],
    link: first?.link ?? '',
    messages: s.lines,
    channel: s.channel,
    endedAt: new Date().toISOString(),
  }).entry
}

const label = (e: ArchiveEntry) => `#${e.id}${e.name ? ` "${e.name}"` : ''}`
const num = (id: number) => String(id).padStart(4, '0')
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))

// ---------- live status line of a running log ----------
// The /log start message keeps one line up to date: "> recording · 42 statements · 00:31:05".
const live = new Map<string, { msg: Message; shown: number }>()
const elapsed = (since: string) => {
  const s = Math.max(0, Math.floor((Date.now() - Date.parse(since)) / 1000))
  return [Math.floor(s / 3600), Math.floor((s % 3600) / 60), s % 60].map(n => String(n).padStart(2, '0')).join(':')
}
const startLines = (s: Session) => [
  ansi.g(`> log start${s.name ? ` "${safe(s.name)}"` : ''}${s.sealed ? ' --sealed' : ''}`),
  ansi.g('> establishing link...'),
  `${ansi.g('>')} ${ansi.w('Real-time logging activated. Everything said in this channel is now being committed to the database until /log end.')}`,
]
const statusLine = (s: Session) => ansi.g(`> recording · ${s.lines.length} statement${s.lines.length === 1 ? '' : 's'} · ${elapsed(s.startedAt)}`)
setInterval(() => {
  for (const [ch, l] of live) {
    const s = sessions.get(ch)
    if (!s) {
      live.delete(ch)
      continue
    }
    l.shown = s.lines.length
    void l.msg.edit({ content: term([...startLines(s), statusLine(s)]), allowedMentions: { parse: [] } }).catch(() => live.delete(ch))
  }
}, 60_000).unref?.()
async function closeLive(ch: string, e: ArchiveEntry | null) {
  const l = live.get(ch)
  live.delete(ch)
  if (!l) return
  const last = e ? termEnd(e.id) : ansi.g('> record // nothing committed.')
  const lines = l.msg.content
    .replace(/^```\n|\n```$/g, '')
    .split('\n')
    .filter(x => !x.startsWith('> recording'))
  await l.msg.edit({ content: term([...lines, last]), allowedMentions: { parse: [] } }).catch(() => {})
}

/** Every message the bot sees goes through here: it is added to the channel's running log, if any. */
export async function recordForLog(m: Message): Promise<void> {
  if (!sessions.get(m.channelId)) return
  if (live.get(m.channelId)?.msg.id === m.id) return // PRTS's own status line
  // PRTS's answers to /log and /archive themselves are not part of the conversation.
  const cmd = (m as any).interactionMetadata?.name ?? (m as any).interaction?.commandName
  if (m.author?.bot && (cmd === 'log' || cmd === 'archive' || /^```\n> log (start|end)/.test(m.content))) return
  if (!m.content && !m.attachments.size && !m.embeds.length) return // e.g. "PRTS is thinking…": the answer comes as an edit
  await afterRecord(m, sessions.record(m.channelId, lineOf(m)))
}

/** An edited message: PRTS's slash answers arrive this way (the "thinking…" reply is edited into the answer). */
export async function recordEditForLog(m: Message): Promise<void> {
  const s = sessions.get(m.channelId)
  if (!s) return
  // Edits to messages from before the log started are not part of it.
  if (m.createdTimestamp && m.createdTimestamp < Date.parse(s.startedAt) - 5000) return
  if (m.partial) m = await m.fetch().catch(() => m)
  return recordForLog(m)
}

/** A slash command or "Ask PRTS" used in a channel being logged: the command and what was typed. */
export function recordCommandForLog(i: ChatInputCommandInteraction | MessageContextMenuCommandInteraction): void {
  if (!i.channelId || !sessions.get(i.channelId)) return
  if (i.commandName === 'log' || i.commandName === 'archive') return
  if (i.isChatInputCommand() && i.options.getBoolean('private')) return // private replies stay out of the log
  let text: string
  if (i.isMessageContextMenuCommand()) text = `${i.commandName} on a message by ${i.targetMessage.author?.username ?? 'someone'}: ${i.targetMessage.content || '(attachment)'}`
  else {
    const flat = (opts: readonly any[]): string[] =>
      opts.flatMap(o => (o.options ? [o.name, ...flat(o.options)] : o.value === undefined ? [o.name] : [`${o.name}: ${o.user?.username ?? o.channel?.name ?? o.value}`]))
    text = `/${i.commandName} ${flat(i.options.data).join(' ')}`.trim()
  }
  const full = sessions.record(i.channelId, { author: i.user.username, authorId: i.user.id, sentAt: new Date().toISOString(), content: clip(text, 2000), attachments: [], link: '' })
  if (full) void afterRecordChannel(i.channelId, i.channel)
}

async function afterRecord(m: Message, full: Session | null): Promise<void> {
  if (full) await afterRecordChannel(m.channelId, m.channel)
}
async function afterRecordChannel(channelId: string, channel: any): Promise<void> {
  const s = sessions.end(channelId)
  if (!s) return
  const e = commit(s)
  await closeLive(channelId, e)
  if (channel && 'send' in channel)
    await channel
      .send({
        content: sysText(s.by, `[PRTS] Logging limit reached (${MAX_LINES} messages or ${MAX_HOURS} hours). The conversation has been committed to the database as record ${label(e)}.`),
        allowedMentions: { parse: [] },
      })
      .catch(() => {})
}

// ---------- commands ----------
const RECORD = { type: 3, name: 'record', description: 'Record number or name', required: true, autocomplete: true, max_length: 40 }

export const LOG_COMMAND = { name: 'Log to PRTS', type: 3, integration_types: [0, 1], contexts: [0, 1, 2] }
export const LOG_SESSION_COMMAND = {
  name: 'log',
  description: 'Record this channel’s conversation into PRTS’s archive',
  type: 1,
  integration_types: [0, 1],
  contexts: [0, 1, 2],
  options: [
    {
      type: 1,
      name: 'start',
      description: 'Start recording everything said in this channel',
      options: [
        { type: 3, name: 'name', description: 'A name for the record (optional, e.g. raid-night)', required: false, max_length: 40 },
        { type: 5, name: 'sealed', description: 'Seal the record: only you and staff can open it', required: false },
      ],
    },
    { type: 1, name: 'end', description: 'Stop recording and save the conversation as one record' },
    { type: 1, name: 'status', description: 'Is this channel being recorded?' },
  ],
}
export const ARCHIVE_COMMAND = {
  name: 'archive',
  description: 'Browse what was logged to PRTS (Log to PRTS, /log)',
  type: 1,
  integration_types: [0, 1],
  contexts: [0, 1, 2],
  options: [
    {
      type: 1,
      name: 'list',
      description: 'The records, newest first; open one from the menu',
      options: [
        { type: 6, name: 'user', description: 'Only records with messages by this person', required: false },
        { type: 3, name: 'search', description: 'Only records containing this text', required: false, max_length: 100 },
      ],
    },
    { type: 1, name: 'view', description: 'One record in full', options: [RECORD] },
    {
      type: 1,
      name: 'rename',
      description: 'Give a record a name (or remove it)',
      options: [RECORD, { type: 3, name: 'name', description: 'The new name (leave out to remove it)', required: false, max_length: 40 }],
    },
    {
      type: 1,
      name: 'seal',
      description: 'Seal or unseal a record (sealed: only whoever logged it and staff can open it)',
      options: [RECORD, { type: 5, name: 'sealed', description: 'True to seal, false to unseal', required: true }],
    },
    {
      type: 1,
      name: 'redact',
      description: 'Black out a word everywhere in a record (█████), or undo it',
      options: [
        RECORD,
        { type: 3, name: 'word', description: 'The word or phrase to black out', required: true, max_length: 60 },
        { type: 5, name: 'undo', description: 'Show that word again', required: false },
      ],
    },
    { type: 1, name: 'delete', description: 'Remove a record (whoever logged it, its author, or staff)', options: [RECORD] },
  ],
}

registerHelp([
  {
    cmd: 'archive',
    also: ['log'],
    group: 'Utilities',
    short: 'Real-time logging: save messages and conversations, browse them',
    usage:
      'Right-click a message › Apps › Log to PRTS · /log start [name:] [sealed:] | end | status · /archive list [user:] [search:] | view record: | rename record: [name:] | seal record: sealed: | redact record: word: [undo:] | delete record:',
    detail: [
      '**Log to PRTS** (right-click a message › Apps) commits that message to PRTS’s archive: its text, author, time, attachments and a link back. PRTS confirms with "Real-time logging activated. The previous statement has been committed to the database."',
      `**/log start** records everything said in the channel from now on (give it a \`name:\`, or \`sealed: true\` so only you and staff can open it) until **/log end**, which saves the whole conversation as one record. While it runs, the start message shows a live \`> recording\` line. **/log status** says whether the channel is being recorded. Starting and ending need clearance level 4 (Staff); PRTS announces both in the channel. A log ends by itself after ${MAX_LINES} messages or ${MAX_HOURS} hours.`,
      '**/archive list** shows the records as `> log found:` lines, newest first, in pages (filter by `user:` or `search:`); pick one from the menu to open it there. **view** shows one record as a terminal transcript. Use a record’s name or number with `record:`. **rename** sets a name, **seal** hides a record from everyone but whoever logged it and staff (others see `> log found: ???`), **redact** blacks out a word everywhere in it (`undo:` shows it again), **delete** removes it. Changing a record: whoever logged it, its author, or staff (clearance 4).',
    ].join('\n'),
    examples: [
      '/log start name: raid-night',
      '/log end',
      '/archive list',
      '/archive view record: raid-night',
      '/archive seal record: raid-night sealed: true',
      '/archive redact record: 3 word: Kal’tsit',
      '/archive delete record: 3',
    ],
  },
])

const when = (iso: string) => `<t:${Math.floor(Date.parse(iso) / 1000)}:f>`
// Log and archive answers all use the terminal look: "> …", or "error: …" for failures.
const say = (i: ChatInputCommandInteraction, content: string) => i.reply({ content: sysText(i.user.id, content), flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } })
const isStaff = (id: string) => {
  const c = clearance()
  return c.levelOf(id).level >= c.required('clearance.staff')
}
const canSee = (e: ArchiveEntry, id: string) => !e.sealed || e.by === id || isStaff(id)
const mayChange = (e: ArchiveEntry, id: string) => e.by === id || e.authorId === id || isStaff(id)

/** Blacks out the record's redacted words. */
export function redacted(text: string, words: string[] = []): string {
  let t = text
  for (const w of words) if (w) t = t.replace(new RegExp(w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), m => '█'.repeat(Math.max(3, m.length)))
  return t
}

/** "Log to PRTS" on a message. */
export async function handleLog(i: MessageContextMenuCommandInteraction): Promise<void> {
  const m: Message = i.targetMessage
  if (!m.content && !m.attachments.size && !m.embeds.length)
    return void (await i.reply({ content: sysText(i.user.id, '[PRTS] There is nothing in that message to log.'), flags: MessageFlags.Ephemeral }))
  const line = lineOf(m)
  const { entry, duplicate } = archive.add({ kind: 'message', at: new Date().toISOString(), by: i.user.id, byName: i.user.username, ...line, content: clip(line.content, 4000) })
  if (duplicate) return void (await i.reply({ content: sysText(i.user.id, `[PRTS] That statement is already in the database as record ${label(entry)}.`), flags: MessageFlags.Ephemeral }))
  await i.reply({
    content: `${terminalFor(i.user.id) ? termReply('log', `commit ${num(entry.id)}`, 'Real-time logging activated. The previous statement has been committed to the database.') : '[PRTS] Real-time logging activated. The previous statement has been committed to the database.'}\n-# Record #${entry.id} · ${entry.author} · ${m.url} · name it with \`/archive rename record: ${entry.id} name:\``,
    allowedMentions: { parse: [] },
  })
}

/** /log start | end | status. */
export async function handleLogSession(raw: ChatInputCommandInteraction): Promise<void> {
  const i = brand(raw, SECTION.log)
  const sub = i.options.getSubcommand()
  const ch = i.channelId
  const running = sessions.get(ch)
  if (sub === 'status') {
    return void (await say(
      i,
      running
        ? `[PRTS] This channel is being recorded${running.name ? ` as "${running.name}"` : ''} since ${ymd(running.startedAt)} ${hhmm(running.startedAt)} by ${running.byName}: ${running.lines.length} statement${running.lines.length === 1 ? '' : 's'} so far (${elapsed(running.startedAt)}).`
        : '[PRTS] This channel is not being recorded.',
    ))
  }
  if (sub === 'start') {
    if (!isStaff(i.user.id)) return void (await say(i, `[PRTS] Insufficient permissions. Recording a conversation needs security clearance level ${clearance().required('clearance.staff')}.`))
    if (running) return void (await say(i, `[PRTS] This channel is already being recorded since ${hhmm(running.startedAt)}. Use /log end first.`))
    const name = cleanName(i.options.getString('name'))
    if (name === '') return void (await say(i, '[PRTS] Names may use letters, digits, spaces, - and _ (up to 40), and cannot be only digits.'))
    if (name && archive.nameTaken(name)) return void (await say(i, `[PRTS] A record is already named "${name}". Please choose another name.`))
    const chName = (i.channel as any)?.name ?? (i.channel?.isDMBased() ? 'DM' : ch)
    const s = sessions.start({
      channelId: ch,
      channel: String(chName),
      name: name ?? undefined,
      ...(i.options.getBoolean('sealed') ? { sealed: true } : {}),
      by: i.user.id,
      byName: i.user.username,
      startedAt: new Date().toISOString(),
    })
    if (!terminalFor(i.user.id))
      return void (await i.reply({
        content: `[PRTS] Real-time logging activated${name ? ` (record "${name}")` : ''}. Everything said in this channel is now being committed to the database until \`/log end\`.`,
        allowedMentions: { parse: [] },
      }))
    // Typed out line by line, then the live status line.
    const [echo, link, ready] = startLines(s)
    await i.reply({ content: term([echo, link]), allowedMentions: { parse: [] } })
    await sleep(900)
    await i.editReply({ content: term([echo, link, ready, statusLine(s)]), allowedMentions: { parse: [] } }).catch(() => {})
    const msg = await i.fetchReply().catch(() => null)
    if (msg) live.set(ch, { msg: msg as Message, shown: 0 })
    return
  }
  // end
  if (!running) return void (await say(i, '[PRTS] This channel is not being recorded.'))
  if (running.by !== i.user.id && !isStaff(i.user.id)) return void (await say(i, '[PRTS] Insufficient permissions. Only whoever started the log, or staff, may end it.'))
  const s = sessions.end(ch)!
  if (!terminalFor(i.user.id)) {
    const e = s.lines.length ? commit(s) : null
    await closeLive(ch, e)
    return void (await i.reply({
      content: e
        ? `[PRTS] Real-time logging terminated. ${s.lines.length} statement${s.lines.length === 1 ? ' has' : 's have'} been committed to the database as record ${label(e)}.\n-# \`/archive view record: ${e.name ?? e.id}\``
        : '[PRTS] Real-time logging terminated. Nothing was said, so nothing was committed.',
      allowedMentions: { parse: [] },
    }))
  }
  const echo = ansi.g('> log end')
  await i.reply({ content: term([echo, ansi.g('> closing link...')]), allowedMentions: { parse: [] } })
  await sleep(900)
  if (!s.lines.length) {
    await closeLive(ch, null)
    return void (await i
      .editReply({ content: term([echo, ansi.g('> closing link...'), `${ansi.g('>')} ${ansi.w('Real-time logging terminated. Nothing was said, so nothing was committed.')}`]) })
      .catch(() => {}))
  }
  const e = commit(s)
  await closeLive(ch, e)
  await i
    .editReply({
      content: `${term([echo, ansi.g('> closing link...'), `${ansi.g('>')} ${ansi.w(`Real-time logging terminated. ${s.lines.length} statement${s.lines.length === 1 ? ' has' : 's have'} been committed to the database as record ${label(e)}.`)}`, termEnd(e.id)])}\n-# \`/archive view record: ${e.name ?? e.id}\``,
      allowedMentions: { parse: [] },
    })
    .catch(() => {})
}

/** The classic look of a record (/preferences terminal on: false): a card, or bold names and times. */
function classicPages(e: ArchiveEntry) {
  const head = embed(`Archive record ${label(e)}`).setURL(e.link || null)
  if (e.kind === 'conversation') {
    const lines = (e.messages ?? []).map(
      m =>
        `**${clip(m.author, 40)}** <t:${Math.floor(Date.parse(m.sentAt) / 1000)}:t>: ${clip(redacted(m.content || '', e.redact), 600)}${m.attachments.length ? ` ${m.attachments.map(a => `[${clip(a.name, 30)}](${a.url})`).join(' ')}` : ''}`,
    )
    return linePages(
      lines.length ? lines : ['(no messages)'],
      (body, k, n) =>
        embed(`Archive record ${label(e)}`)
          .setURL(e.link || null)
          .setDescription(`Conversation in #${clip(e.channel ?? '?', 60)} · ${when(e.sentAt)} → ${when(e.endedAt ?? e.at)} · logged by <@${e.by}>\n\n${body}`)
          .setFooter({ text: `${FOOTER} · Real-time logging · page ${k + 1} of ${n}` }),
      3600,
      25,
    )
  }
  head
    .setDescription(clip(redacted(e.content || '(no text)', e.redact), 4000))
    .addFields(
      { name: 'Author', value: `<@${e.authorId}> (${clip(e.author, 60)})`, inline: true },
      { name: 'Sent', value: when(e.sentAt), inline: true },
      { name: 'Logged', value: `${when(e.at)} by <@${e.by}>`, inline: true },
    )
  if (e.attachments.length) head.addFields({ name: 'Attachments', value: clip(e.attachments.map(a => `[${clip(a.name, 60)}](${a.url})`).join('\n'), 1024) })
  const img = !e.redact?.length ? e.attachments.find(a => /\.(png|jpe?g|gif|webp)(\?|$)/i.test(a.url)) : undefined
  if (img) head.setImage(img.url)
  return [head.setFooter({ text: `${FOOTER} · Real-time logging` })]
}

const path = (e: ArchiveEntry) => `Archive record ${num(e.id)}${e.name ? ` · ${e.name}` : ''}`

/** A record as terminal output, in pages. `echo` is the command typed back on top. */
function recordPages(e: ArchiveEntry, echo = `> archive view ${e.name ?? e.id}`, terminal = true) {
  if (!terminal) return classicPages(e)
  const lines = (e.kind === 'conversation' ? (e.messages ?? []) : [e]).map(m => ({ ...m, content: redacted(m.content, e.redact) }))
  const meta =
    e.kind === 'conversation'
      ? `#${e.channel ?? '?'} · ${ymd(e.sentAt)} ${hhmm(e.sentAt)} → ${hhmm(e.endedAt ?? e.at)} · ${lines.length} statement${lines.length === 1 ? '' : 's'} · logged by ${e.byName}`
      : `committed ${ymd(e.at)} ${hhmm(e.at)} by ${e.byName}`
  const body = lines.map(m => termLine(m))
  return linePages(
    body.length ? body : [ansi.g('(no statements)')],
    (text, k, n) => {
      const card = embed(path(e))
        .setColor(COLOR.dim)
        .setURL(e.link || null)
        .setDescription(
          term([
            ansi.g(safe(echo)),
            ansi.g('> accessing prts archive...'),
            `${ansi.g('> log found:')} ${ansi.s(num(e.id))}${e.name ? ` ${ansi.b(safe(e.name))}` : ''}${e.sealed ? ' [sealed]' : ''}   ${ansi.g(safe(meta))}`,
            '',
            ...text.split('\n'),
            '',
            k === n - 1 ? termEnd(e.id) : ansi.g(`> … page ${k + 1} of ${n}`),
          ]),
        )
        .setFooter({ text: `${FOOTER} · Real-time logging · page ${k + 1} of ${n}` })
      const img = k === 0 && e.kind !== 'conversation' && !e.redact?.length ? e.attachments.find(a => /\.(png|jpe?g|gif|webp)(\?|$)/i.test(a.url)) : undefined
      if (img) card.setImage(img.url)
      return card
    },
    3200,
    30,
  )
}

/** /archive list | view | rename | seal | redact | delete. */
export async function handleArchive(raw: ChatInputCommandInteraction): Promise<void> {
  const i = brand(raw, SECTION.archive)
  const sub = i.options.getSubcommand()
  const me = i.user.id
  if (sub !== 'list') {
    const e = archive.find(i.options.getString('record', true))
    if (!e) return void (await say(i, '[PRTS] No record with that number or name.'))
    if (!canSee(e, me)) return void (await say(i, `[PRTS] Record ${num(e.id)} is sealed. Access denied.`))
    if (sub === 'view') return void (await i.reply({ ...paged(recordPages(e, undefined, terminalFor(me))), allowedMentions: { parse: [] } }))
    if (!mayChange(e, me)) return void (await say(i, `[PRTS] Insufficient permissions. Only whoever logged it, its author or staff may ${sub} a record.`))
    if (sub === 'rename') {
      const name = cleanName(i.options.getString('name'))
      if (name === '') return void (await say(i, '[PRTS] Names may use letters, digits, spaces, - and _ (up to 40), and cannot be only digits.'))
      if (name && archive.nameTaken(name, e.id)) return void (await say(i, `[PRTS] A record is already named "${name}".`))
      archive.rename(e.id, name)
      return void (await say(i, name ? `[PRTS] Record #${e.id} is now named "${name}".` : `[PRTS] Record #${e.id} no longer has a name.`))
    }
    if (sub === 'seal') {
      const sealed = i.options.getBoolean('sealed', true)
      archive.update(e.id, { sealed: sealed || undefined })
      return void (await say(i, sealed ? `[PRTS] Record ${label(e)} is sealed. Others now see it as "log found: ???".` : `[PRTS] Record ${label(e)} is no longer sealed.`))
    }
    if (sub === 'redact') {
      const word = i.options.getString('word', true).trim()
      const undo = i.options.getBoolean('undo') ?? false
      const now = (e.redact ?? []).filter(w => w.toLowerCase() !== word.toLowerCase())
      archive.update(e.id, { redact: undo ? (now.length ? now : undefined) : [...now, word] })
      return void (await say(i, undo ? `[PRTS] "${word}" is shown again in record ${label(e)}.` : `[PRTS] "${word}" is now blacked out everywhere in record ${label(e)}.`))
    }
    archive.remove(e.id)
    return void (await say(i, `[PRTS] Record ${label(e)} has been purged from the database.`))
  }
  const user = i.options.getUser('user')
  const q = i.options.getString('search') ?? undefined
  const rows = archive.search({ authorId: user?.id, text: q }).filter(e => !e.sealed || canSee(e, me) || (!user && !q))
  if (!rows.length) return void (await say(i, `[PRTS] No records${user || q ? ' match that' : ' yet. Right-click a message › Apps › Log to PRTS, or use /log start'}.`))
  const terminal = terminalFor(me)
  const lines = rows.map(e => {
    if (!terminal) {
      if (!canSee(e, me)) return '**???** · sealed record'
      const who = e.kind === 'conversation' ? `conversation by ${clip(e.byName, 40)}` : clip(e.author, 40)
      return `**${label(e)}** · ${who} · <t:${Math.floor(Date.parse(e.sentAt) / 1000)}:d>\n${clip(redacted(e.content.replace(/\s+/g, ' '), e.redact) || '(attachments only)', 150)}${e.link ? ` [›](${e.link})` : ''}`
    }
    if (!canSee(e, me)) return `${ansi.g('> log found:')} ${ansi.s('???  ')}  ${ansi.g('TT ----')}`
    const who = e.kind === 'conversation' ? `log by ${e.byName}` : e.author
    const what = redacted(e.content.replace(/\s+/g, ' '), e.redact) || '(attachments only)'
    return `${ansi.g('> log found:')} ${ansi.s(num(e.id).padEnd(5))}  ${ansi.g(`${ymd(e.sentAt)} ${hhmm(e.sentAt)}`)}  ${e.name ? `${ansi.b(safe(e.name).slice(0, 40))} ` : ''}${ansi.g(`${safe(who).slice(0, 32)} ›`)} ${ansi.w(safe(what).slice(0, 110))}`
  })
  const echo = `> archive list${user ? ` --user ${user.username}` : ''}${q ? ` --search "${q}"` : ''}`
  const pages = linePages(
    lines,
    (text, k, n) =>
      embed(terminal ? 'PRTS Archive' : 'Real-time logging archive')
        .setColor(terminal ? COLOR.dim : COLOR.info)
        .setDescription(terminal ? term([ansi.g(safe(echo)), ansi.g(`> accessing prts archive... ${rows.length} record${rows.length === 1 ? '' : 's'}`), '', ...text.split('\n')]) : text)
        .setFooter({ text: `${FOOTER} · Real-time logging · page ${k + 1} of ${n} · open one from the menu` }),
    3200,
    15,
  )
  const openable = rows.filter(e => canSee(e, me)).slice(0, 25)
  const menu = openable.length
    ? [
        new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
          new StringSelectMenuBuilder()
            .setCustomId('archive:open')
            .setPlaceholder('> open a record…')
            .addOptions(
              openable.map(e => ({
                label: clip(`${num(e.id)}${e.name ? ` · ${e.name}` : ''}`, 100),
                value: String(e.id),
                description: clip(redacted(e.content.replace(/\s+/g, ' '), e.redact) || '(attachments only)', 100),
              })),
            ),
        ),
      ]
    : []
  await i.reply({ ...paged(pages, menu), allowedMentions: { parse: [] } })
}

/** The /archive list menu: opens the record in place. */
export async function handleArchiveSelect(i: StringSelectMenuInteraction): Promise<void> {
  const e = archive.find(i.values[0] ?? '')
  if (!e) return void (await i.reply({ content: sysText(i.user.id, '[PRTS] That record no longer exists.'), flags: MessageFlags.Ephemeral }))
  if (!canSee(e, i.user.id)) return void (await i.reply({ content: sysText(i.user.id, `[PRTS] Record ${num(e.id)} is sealed. Access denied.`), flags: MessageFlags.Ephemeral }))
  await i.update({ ...paged(recordPages(e, `> open ${num(e.id)}`, terminalFor(i.user.id))), allowedMentions: { parse: [] } })
}

/** record: suggestions (names and numbers, newest first; sealed records only for those who may open them). */
export async function handleArchiveAutocomplete(i: AutocompleteInteraction): Promise<void> {
  const q = String(i.options.getFocused() ?? '').toLowerCase()
  const choices = archive
    .search()
    .filter(e => canSee(e, i.user.id))
    .filter(e => !q || String(e.id).startsWith(q.replace(/^#/, '')) || e.name?.toLowerCase().includes(q) || e.content.toLowerCase().includes(q))
    .slice(0, 25)
    .map(e => ({ name: clip(`${label(e)} · ${redacted(e.content.replace(/\s+/g, ' '), e.redact)}`, 100), value: e.name ?? String(e.id) }))
  await i.respond(choices).catch(() => {})
}
