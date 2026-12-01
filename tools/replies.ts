// Before/after reply check: runs a fixed set of commands through a fake Discord
// interaction and compares what PRTS answers with the saved answers in
// tests/replies/. Run it before a change to see the baseline, change things, run
// it again, and every reply that changed is listed with a short diff.
//
//   bun run replies            compare with the saved replies (exit 1 if any changed)
//   bun run replies --update   save the current replies as the new baseline
//   bun run replies operator   only the cases whose name contains "operator"
//   bun run replies --terminal the same with the terminal look on (baseline in tests/replies-terminal/)
//
// It uses the live game data, wiki and Myrtle (network), not the AI, and never
// touches Discord. Times and countdowns are normalised so they do not count as changes.
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'fs'
import { join } from 'path'
import { ROOT } from '../src/paths.ts'

process.env.PRTS_ARCHIVE_FILE ??= join(ROOT, 'tests', 'replies', '.archive.json')
process.env.PRTS_CODENAMES_FILE ??= join(ROOT, 'tests', 'replies', '.codenames.json')

const { handleArk } = await import('../src/ark.ts')
const { handleArkPlus, ensurePlus } = await import('../src/arkplus.ts')
const { handleClearance } = await import('../src/clearance-command.ts')
const { handlePreferences } = await import('../src/codename-command.ts')
const { handleArchive } = await import('../src/archive.ts')
const { terminalReplies } = await import('../src/theme.ts')

type Opts = Record<string, string | number | boolean>
type Case = { name: string; cmd: string; group?: string; sub?: string; opts?: Opts; run: (i: any) => Promise<unknown> }
const ark = (name: string, cmd: string, sub: string | undefined, opts: Opts = {}): Case => ({ name, cmd, sub, opts, run: handleArk })
const plus = (name: string, cmd: string, sub: string | undefined, opts: Opts = {}): Case => ({ name, cmd, sub, opts, run: handleArkPlus })

// Deterministic commands only (no /roll: it is random; no /prts: it is the AI).
const CASES: Case[] = [
  ark('help', 'help', undefined),
  ark('help-events', 'help', undefined, { command: 'events' }),
  ark('operator-kaltsit', 'operator', undefined, { name: "Kal'tsit" }),
  ark('operator-texas', 'operator', undefined, { name: 'Texas' }),
  ark('tier-S', 'tier', undefined, { tier: 'S' }),
  ark('tier-texas', 'tier', undefined, { operator: 'Texas' }),
  ark('farm-orirock-cube', 'farm', undefined, { material: 'Orirock Cube' }),
  ark('recruit-top', 'recruit', undefined, { tags: 'Top Operator, Healing' }),
  ark('wiki-originium', 'wiki', undefined, { query: 'Originium' }),
  ark('story-1-7', 'story', undefined, { query: '1-7' }),
  ark('base-kroos', 'base', undefined, { operator: 'Kroos' }),
  ark('skin-kaltsit', 'skin', undefined, { operator: "Kal'tsit" }),
  plus('events-schedule', 'events', 'schedule'),
  plus('stage-1-7', 'stage', undefined, { name: '1-7' }),
  plus('enemy-patriot', 'enemy', undefined, { name: 'Patriot' }),
  plus('compare-saria-hoshiguma', 'compare', undefined, { operator1: 'Saria', operator2: 'Hoshiguma' }),
  plus('materials-exusiai', 'materials', undefined, { operator: 'Exusiai' }),
  { name: 'clearance-levels', cmd: 'clearance', sub: 'levels', run: handleClearance },
  { name: 'codename-list', cmd: 'preferences', group: 'codename', sub: 'list', run: handlePreferences },
  { name: 'archive-list', cmd: 'archive', sub: 'list', run: handleArchive },
]

/** A fake interaction that records every reply. */
function fake(c: Case) {
  const sent: unknown[] = []
  const o = c.opts ?? {}
  const get = (k: string) => (k in o ? o[k] : null)
  const i: any = {
    commandName: c.cmd,
    user: { id: '100000000000000001', username: 'replytest', displayName: 'replytest', displayAvatarURL: () => '' },
    guildId: null,
    channelId: '200000000000000001',
    channel: null,
    memberPermissions: null,
    deferred: false,
    replied: false,
    options: {
      getSubcommand: () => c.sub ?? null,
      getSubcommandGroup: () => c.group ?? null,
      getString: get,
      getInteger: get,
      getNumber: get,
      getBoolean: get,
      getUser: () => null,
      getChannel: () => null,
      getAttachment: () => null,
      getFocused: () => ({ name: '', value: '' }),
    },
    deferReply: async () => {
      i.deferred = true
    },
    reply: async (p: unknown) => {
      i.replied = true
      sent.push(p)
    },
    editReply: async (p: unknown) => sent.push(p),
    followUp: async (p: unknown) => sent.push(p),
  }
  // Like bot.ts for people with the terminal look: system lines and the card header.
  if (TERMINAL)
    terminalReplies(
      i,
      `> /${c.cmd}${c.sub ? ` ${c.sub}` : ''} ${Object.entries(o)
        .map(([k, v]) => `${k}: ${v}`)
        .join(' ')}`.trim(),
    )
  return { i, sent }
}

/** The parts of a reply a person sees, with times and volatile numbers normalised. */
function normalise(p: any): unknown {
  if (typeof p === 'string') p = { content: p }
  const e = (x: any) => {
    const d = x?.data ?? x ?? {}
    return {
      author: d.author?.name,
      title: d.title,
      url: d.url,
      description: d.description,
      fields: d.fields?.map((f: any) => `${f.name}: ${f.value}`),
      image: d.image?.url ? 'image' : undefined,
      thumbnail: d.thumbnail?.url ? 'thumbnail' : undefined,
      footer: d.footer?.text,
    }
  }
  const comps = (p.components ?? []).map((r: any) => (r.components ?? r.data?.components ?? []).map((b: any) => (b.data ?? b).label ?? (b.data ?? b).placeholder ?? (b.data ?? b).type))
  const out = JSON.stringify({ content: p.content, embeds: (p.embeds ?? []).map(e), components: comps.length ? comps : undefined, files: p.files?.length })
  return JSON.parse(
    out
      .replace(/<t:\d+(:\w)?>/g, '<t:…>')
      .replace(/\b\d+ (seconds?|minutes?|hours?|days?) (ago|left)\b/g, '… $2')
      .replace(/\b(in|ends in) \d+ (d|h|min|days?|hours?)\b/g, '$1 …'),
  )
}

// --terminal checks the terminal look (/preferences terminal on: true) against its own baseline.
const TERMINAL = process.argv.includes('--terminal')
if (TERMINAL) process.env.PRTS_TERMINAL_STYLE = 'on'
const DIR = join(ROOT, 'tests', TERMINAL ? 'replies-terminal' : 'replies')
const update = process.argv.includes('--update')
const only = process.argv.slice(2).find(a => !a.startsWith('--'))
mkdirSync(DIR, { recursive: true })

// Wait for the trimmed game data the /events, /stage... commands use.
ensurePlus()
for (let k = 0; k < 60; k++) {
  const { plus } = await import('../src/plus/data.ts')
  if (plus) break
  await Bun.sleep(2000)
  ensurePlus()
}

const diffLines = (a: string, b: string) => {
  const x = a.split('\n'),
    y = b.split('\n')
  const out: string[] = []
  for (let k = 0; k < Math.max(x.length, y.length) && out.length < 12; k++) {
    if (x[k] !== y[k]) {
      if (x[k] !== undefined) out.push(`  - ${x[k].slice(0, 160)}`)
      if (y[k] !== undefined) out.push(`  + ${y[k].slice(0, 160)}`)
    }
  }
  return out.join('\n')
}

let changed = 0
let added = 0
for (const c of CASES) {
  if (only && !c.name.includes(only)) continue
  const { i, sent } = fake(c)
  let error: string | undefined
  await c.run(i).catch((e: unknown) => {
    error = String(e).slice(0, 300)
  })
  const now = JSON.stringify({ replies: sent.map(normalise), ...(error ? { error } : {}) }, null, 2) + '\n'
  const file = join(DIR, `${c.name}.json`)
  const before = existsSync(file) ? readFileSync(file, 'utf8') : null
  if (update || before === null) {
    writeFileSync(file, now)
    if (before === null) {
      added++
      console.log(`new      ${c.name}`)
    } else if (before !== now) console.log(`updated  ${c.name}`)
    continue
  }
  if (before === now) console.log(`same     ${c.name}`)
  else {
    changed++
    console.log(`CHANGED  ${c.name}\n${diffLines(before, now)}`)
  }
}
console.log(
  update ? 'Baseline saved.' : changed ? `${changed} repl${changed === 1 ? 'y' : 'ies'} changed (bun run replies --update to accept).` : `No reply changed${added ? ` (${added} new saved)` : ''}.`,
)
process.exit(!update && changed ? 1 : 0)
