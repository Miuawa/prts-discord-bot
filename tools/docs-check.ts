// Docs sync check: compares the commands PRTS really registers with what the docs describe.
//
//   bun tools/docs-check.ts                     README.md (errors) and /help (bun test covers it)
//   bun tools/docs-check.ts --wiki <dir>        also the wiki's Commands.md (a clone of the .wiki repo)
//   bun tools/docs-check.ts --sheet <id>        also a link-shared Google Sheet test tracker
//                                               (tab "Command tests", column "Command"; or PRTS_TEST_SHEET)
//   bun tools/docs-check.ts --strict            wiki and sheet problems count as errors too
//
// The command list comes from `bun src/bot.ts --dry-run --json`, so modules count too. README
// problems always fail (the README ships in the same commit as the code). Wiki and sheet problems
// are warnings by default, because those are updated separately after a change; in GitHub Actions
// they show up as warning annotations. The check only reads; it never edits the wiki or the sheet.
import { existsSync, readFileSync } from 'fs'
import { join } from 'path'

const ROOT = join(import.meta.dir, '..')

export type Cmd = { name: string; type: number; subs: { name: string; options: string[]; subs: string[] }[]; options: string[] }

/** Commands with their subcommands (and groups' subcommands) and option names. */
export function shape(raw: any[]): Cmd[] {
  // `private:` is on every command (only you see the reply); /help says so once, so it is not checked per command.
  const opts = (o: any[] | undefined) => (o ?? []).filter(x => x.type !== 1 && x.type !== 2 && x.name !== 'private').map(x => x.name as string)
  return raw.map(c => ({
    name: c.name,
    type: c.type ?? 1,
    options: opts(c.options),
    subs: (c.options ?? [])
      .filter((o: any) => o.type === 1 || o.type === 2)
      .map((o: any) => ({ name: o.name, options: opts(o.options), subs: o.type === 2 ? (o.options ?? []).map((s: any) => s.name) : [] })),
  }))
}

const label = (c: Cmd) => (c.type === 3 ? `"${c.name}"` : `/${c.name}`)
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
/** "/name" as a whole command (not /name-something or /namesake). */
const mentions = (text: string, c: Cmd) => (c.type === 3 ? text.includes(c.name) : new RegExp(`/${esc(c.name)}(?![\\w-])`).test(text))
/** Every "/word" written as a command in the text. */
const slashWords = (text: string) => [...text.matchAll(/(?<![\w/.~-])\/([a-z][a-z0-9-]*)(?![\w/.-])/g)].map(m => m[1])

/** README: every command is in the Commands section, and the section names no command that is gone. */
export function checkReadme(readme: string, cmds: Cmd[]): string[] {
  const start = readme.search(/^## Commands\b/m)
  if (start < 0) return ['README.md has no "## Commands" section']
  const rest = readme.slice(start + 3)
  const end = rest.search(/^## /m)
  const section = end < 0 ? rest : rest.slice(0, end)
  const out: string[] = []
  for (const c of cmds) if (!mentions(section, c)) out.push(`README.md: ${label(c)} is missing from the Commands section`)
  const names = new Set(cmds.map(c => c.name))
  for (const w of new Set(
    slashWords(
      section
        .split('\n')
        .filter(l => l.startsWith('|'))
        .join('\n'),
    ),
  ))
    if (!names.has(w)) out.push(`README.md: the Commands section lists /${w}, which PRTS no longer has`)
  return out
}

/** Wiki Commands.md: each command has a section, its subcommands are named there, no stale commands. */
export function checkWiki(page: string, cmds: Cmd[]): string[] {
  const out: string[] = []
  const blocks = page.split(/^(?=###? )/m)
  const headings = blocks.map(b => b.split('\n')[0])
  for (const c of cmds) {
    const mine = blocks.filter((b, k) => mentions(headings[k], c))
    if (!mine.length) {
      out.push(`wiki Commands.md: no section for ${label(c)}`)
      continue
    }
    const text = mine.join('\n')
    for (const s of c.subs) if (!new RegExp(`\\b${esc(s.name)}\\b`).test(text)) out.push(`wiki Commands.md: ${label(c)} ${s.name} is not described`)
  }
  const names = new Set(cmds.map(c => c.name))
  for (const w of new Set(slashWords(headings.join('\n')))) if (!names.has(w)) out.push(`wiki Commands.md: a heading names /${w}, which PRTS no longer has`)
  return out
}

/** Minimal CSV parser (quoted fields, doubled quotes, newlines inside quotes). */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = []
  let row: string[] = [],
    field = '',
    q = false
  for (let k = 0; k < text.length; k++) {
    const ch = text[k]
    if (q) {
      if (ch === '"' && text[k + 1] === '"') {
        field += '"'
        k++
      } else if (ch === '"') q = false
      else field += ch
    } else if (ch === '"') q = true
    else if (ch === ',') {
      row.push(field)
      field = ''
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[k + 1] === '\n') k++
      row.push(field)
      rows.push(row)
      row = []
      field = ''
    } else field += ch
  }
  if (field || row.length) {
    row.push(field)
    rows.push(row)
  }
  return rows
}

/**
 * Test sheet: one row per command or subcommand ("/music play  [song? file?]", "/preferences codename
 * set|clear|list  [name? user?]"), options in the brackets. Reports missing rows, missing options and
 * rows for commands that are gone. New rows must be added by hand (copy the format of the row above).
 */
export function checkSheet(rows: string[][], cmds: Cmd[]): string[] {
  const head = rows[0] ?? []
  const col = head.findIndex(h => h.trim().toLowerCase() === 'command')
  if (col < 0) return ['sheet: no "Command" column in the first row']
  const cells = rows
    .slice(1)
    .map(r => (r[col] ?? '').trim())
    .filter(Boolean)
  const out: string[] = []
  const optionsIn = (cell: string) => new Set([...(cell.match(/\[([^\]]*)\]/)?.[1] ?? '').matchAll(/[\w-]+/g)].map(m => m[0]))
  // A bracket ending in "…" is a shortened list on purpose: its options are not checked.
  const listsOptions = (cell: string) => /\[[^\]]*\]/.test(cell) && !/\[[^\]]*(…|\.\.\.)\s*\]/.test(cell)
  for (const c of cmds) {
    const mine = cells.filter(x => mentions(x, c))
    if (!mine.length) {
      out.push(`sheet: no row for ${label(c)}`)
      continue
    }
    if (!c.subs.length) {
      const have = new Set(mine.flatMap(x => [...optionsIn(x)]))
      const lacking = c.options.filter(o => !have.has(o))
      if (lacking.length && mine.some(listsOptions)) out.push(`sheet: ${label(c)} row does not list option(s) ${lacking.join(', ')}`)
      continue
    }
    for (const s of c.subs) {
      const rowsFor = mine.filter(x => new RegExp(`/${esc(c.name)}\\s+(?:[\\w|-]+\\|)?${esc(s.name)}\\b`).test(x))
      if (!rowsFor.length) {
        out.push(`sheet: no row for /${c.name} ${s.name}`)
        continue
      }
      const words = new Set(rowsFor.flatMap(x => [...x.matchAll(/[\w-]+/g)].map(m => m[0])))
      for (const g of s.subs) if (!words.has(g)) out.push(`sheet: /${c.name} ${s.name} row does not list ${g}`)
      if (!rowsFor.some(listsOptions)) continue
      const have = new Set(rowsFor.flatMap(x => [...optionsIn(x)]))
      const lacking = s.options.filter(o => !have.has(o))
      if (lacking.length) out.push(`sheet: /${c.name} ${s.name} row does not list option(s) ${lacking.join(', ')}`)
    }
  }
  const names = new Set(cmds.map(c => c.name))
  for (const x of cells) {
    const m = /^\/([a-z][a-z0-9-]*)(?:\s+([a-z][\w-]*))?/.exec(x)
    if (!m) continue
    if (!names.has(m[1])) out.push(`sheet: row "${x.slice(0, 40)}" is for /${m[1]}, which PRTS no longer has`)
    else {
      const c = cmds.find(y => y.name === m[1])!
      if (m[2] && c.subs.length && !c.subs.some(s => s.name === m[2])) out.push(`sheet: row "${x.slice(0, 40)}": /${m[1]} has no subcommand ${m[2]}`)
    }
  }
  return out
}

async function main(): Promise<void> {
  const args = process.argv.slice(2)
  const arg = (k: string) => {
    const n = args.indexOf(k)
    return n >= 0 ? args[n + 1] : undefined
  }
  const strict = args.includes('--strict')
  const ci = !!process.env.GITHUB_ACTIONS

  const run = Bun.spawnSync(['bun', 'src/bot.ts', '--dry-run', '--json'], { cwd: ROOT, env: { ...process.env, PRTS_NO_SHEET_REFRESH: '1' } })
  const line = run.stdout
    .toString()
    .split('\n')
    .find(l => l.startsWith('['))
  if (!line) {
    process.stderr.write(`could not read the command list (bun src/bot.ts --dry-run --json):\n${run.stderr.toString().slice(-800)}\n`)
    process.exit(2)
  }
  const cmds = shape(JSON.parse(line))

  const errors = checkReadme(readFileSync(join(ROOT, 'README.md'), 'utf8'), cmds)
  const warnings: string[] = []

  const wiki = arg('--wiki')
  if (wiki) {
    const file = join(wiki, 'Commands.md')
    if (existsSync(file)) (strict ? errors : warnings).push(...checkWiki(readFileSync(file, 'utf8'), cmds))
    else warnings.push(`wiki: ${file} not found`)
  }

  const sheet = arg('--sheet') ?? process.env.PRTS_TEST_SHEET
  if (sheet) {
    const tab = arg('--tab') ?? 'Command tests'
    const url = `https://docs.google.com/spreadsheets/d/${encodeURIComponent(sheet)}/gviz/tq?tqx=out:csv&sheet=${encodeURIComponent(tab)}`
    try {
      const res = await fetch(url)
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      ;(strict ? errors : warnings).push(...checkSheet(parseCsv(await res.text()), cmds))
    } catch (e) {
      warnings.push(`sheet: could not read it (${String(e).slice(0, 120)}); is it shared with "anyone with the link"?`)
    }
  }

  const checked = ['README', wiki && 'wiki', sheet && 'sheet'].filter(Boolean).join(', ')
  for (const w of warnings) process.stdout.write(ci ? `::warning title=Docs out of sync::${w}\n` : `warning  ${w}\n`)
  for (const e of errors) process.stdout.write(ci ? `::error title=Docs out of sync::${e}\n` : `ERROR    ${e}\n`)
  process.stdout.write(
    `${cmds.length} commands checked against ${checked}: ${errors.length} error(s), ${warnings.length} warning(s).` +
      (errors.length || warnings.length ? ' When a command changes, update README, /help, the wiki Commands page and the test sheet together.' : '') +
      '\n',
  )
  process.exit(errors.length ? 1 : 0)
}

if (import.meta.main) await main()
