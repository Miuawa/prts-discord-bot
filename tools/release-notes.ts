// Release notes from CHANGELOG.md, so a release never needs them typed twice.
//
//   bun tools/release-notes.ts [version]          the version's CHANGELOG section (GitHub release text)
//   bun tools/release-notes.ts [version] --kofi   a short plain-text post for Ko-fi
//   bun tools/release-notes.ts --draft            commits since the last tag, to start the next section
//   bun tools/release-notes.ts --check            exit 1 if CHANGELOG.md has no section for package.json's version
//
// The version defaults to the one in package.json. .github/workflows/release.yml runs this when
// a v* tag is pushed: it creates the GitHub release from the section and attaches the Ko-fi text
// to the run (job summary and a kofi-post artifact). The Ko-fi text is plain text with no images.
import { readFileSync } from 'fs'
import { join } from 'path'

const ROOT = join(import.meta.dir, '..')
const REPO_URL = 'https://github.com/Miuawa/prts-discord-bot'

export type Section = { version: string; date?: string; body: string }

/** Every "## x.y.z (date)" section of the changelog, newest first. */
export function sections(changelog: string): Section[] {
  const out: Section[] = []
  const parts = changelog.split(/^## /m).slice(1)
  for (const p of parts) {
    const nl = p.indexOf('\n')
    const head = (nl < 0 ? p : p.slice(0, nl)).trim()
    const m = /^v?(\d+\.\d+\.\d+[\w.-]*)\s*(?:\(([^)]*)\))?/.exec(head)
    if (!m) continue
    out.push({ version: m[1], date: m[2], body: (nl < 0 ? '' : p.slice(nl + 1)).trim() })
  }
  return out
}

/** Markdown to plain text: no backticks, bold, links or line-wrap breaks. */
export function plain(s: string): string {
  return s
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\s*\n\s*/g, ' ')
    .trim()
}

/** One short line per change: the part before the first explanation, at most `max` characters. */
export function headline(item: string, max = 100): string {
  // Look for the cut outside `code`, so "`/preferences terminal on: true`" is not cut at its colon.
  let raw = item.replace(/\s*\n\s*/g, ' ')
  const mask = (s: string) => s.replace(/`[^`]*`/g, m => 'x'.repeat(m.length))
  // Drop "(explanations)" outside code first.
  for (let m = /\s\([^()]*\)/.exec(mask(raw)); m; m = /\s\([^()]*\)/.exec(mask(raw))) raw = raw.slice(0, m.index) + raw.slice(m.index + m[0].length)
  const cut = mask(raw).search(/: |\. |; |, so /)
  if (cut > 4) raw = raw.slice(0, cut)
  let t = plain(raw)
  if (t.length > max) t = `${t.slice(0, max - 1).replace(/\s+\S*$/, '')}…`
  return t.replace(/[.,;:]$/, '')
}

/** "### Heading" blocks of a section, each with its top-level "- " items. */
export function groups(body: string): { heading: string; items: string[] }[] {
  const out: { heading: string; items: string[] }[] = []
  let cur: { heading: string; items: string[] } | undefined
  for (const line of body.split('\n')) {
    const h = /^###\s+(.*)/.exec(line)
    if (h) {
      cur = { heading: h[1].trim(), items: [] }
      out.push(cur)
      continue
    }
    if (!cur) {
      cur = { heading: '', items: [] }
      out.push(cur)
    }
    if (/^- /.test(line)) cur.items.push(line.slice(2))
    else if (/^\s+\S/.test(line) && cur.items.length) cur.items[cur.items.length - 1] += `\n${line}`
  }
  return out
}

/**
 * A Ko-fi post: plain text, short, no pictures. Support is always called "tips", and tips never
 * unlock anything (there are no paid perks).
 */
export function kofiPost(s: Section, opts: { perGroup?: number } = {}): string {
  const per = opts.perGroup ?? 6
  const lines = [`PRTS ${s.version} is out!`, '']
  for (const g of groups(s.body)) {
    if (!g.items.length) continue
    const label = g.heading.replace(/\s*\(.*\)\s*$/, '') || 'Changes'
    lines.push(`${label}:`)
    for (const it of g.items.slice(0, per)) lines.push(`• ${headline(it)}`)
    if (g.items.length > per) lines.push(`• …and ${g.items.length - per} more`)
    lines.push('')
  }
  lines.push(`Full notes: ${REPO_URL}/releases/tag/v${s.version}`)
  lines.push('')
  lines.push('PRTS is free and open source, and everything in it stays free. If you would like to support it, tips are very welcome, but they never unlock anything. Thank you!')
  return `${lines.join('\n')}\n`
}

async function main(): Promise<void> {
  const args = process.argv.slice(2)
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as { version: string }
  const version = (args.find(a => !a.startsWith('--')) ?? pkg.version).replace(/^v/, '')
  const all = sections(readFileSync(join(ROOT, 'CHANGELOG.md'), 'utf8'))

  if (args.includes('--draft')) {
    const last = Bun.spawnSync(['git', 'describe', '--tags', '--abbrev=0', '--match', 'v*'], { cwd: ROOT }).stdout.toString().trim()
    const range = last ? `${last}..HEAD` : 'HEAD'
    const log = Bun.spawnSync(['git', 'log', '--no-merges', '--format=%s', range], { cwd: ROOT }).stdout.toString().trim()
    const items = log ? log.split('\n').filter(l => !/^(deps|ci)(\(.*\))?:/i.test(l)) : []
    process.stdout.write(`## ${pkg.version} (${new Date().toISOString().slice(0, 10)})\n\n### New\n${items.map(l => `- ${l}`).join('\n') || '- (no commits since ' + (last || 'the start') + ')'}\n`)
    process.stdout.write(
      `\n<!-- ${items.length} commit(s) since ${last || 'the start'}; sort them into New / Changed / Fixed / Removed / Security and reword for people, then paste into CHANGELOG.md -->\n`,
    )
    return
  }

  const s = all.find(x => x.version === version)
  if (args.includes('--check')) {
    if (!s) {
      process.stderr.write(`CHANGELOG.md has no "## ${version}" section (package.json version). Add one before tagging v${version}.\n`)
      process.exit(1)
    }
    process.stdout.write(`CHANGELOG.md has a section for ${version}.\n`)
    return
  }
  if (!s) {
    process.stderr.write(`CHANGELOG.md has no "## ${version}" section.\n`)
    process.exit(1)
  }
  process.stdout.write(args.includes('--kofi') ? kofiPost(s) : `${s.body}\n`)
}

if (import.meta.main) await main()
