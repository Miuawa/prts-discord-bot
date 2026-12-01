// What PRTS calls people. /prts addresses each person by their codename instead of
// "Doctor": a name set with /preferences codename (by Discord user id, in cache/codenames.json),
// else the player table in the roleplay kit's CLAUDE.md ("| Discord username | Plays |",
// RP_KIT_DIR, the same table the old roleplay module used), else nothing (PRTS says Doctor).
import { mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'fs'
import { dirname, join } from 'path'
import { CACHE_DIR, ROOT } from './paths.ts'

export type Codename = { name: string; by: string; at: string }

export class Codenames {
  private cache: { sig: string; data: Record<string, Codename> } | null = null
  constructor(
    private file = process.env.PRTS_CODENAMES_FILE ?? join(CACHE_DIR, 'codenames.json'),
    private kitDir = process.env.RP_KIT_DIR ?? join(ROOT, 'roleplay-kit'),
  ) {}

  private sig(f: string): string {
    try {
      const st = statSync(f)
      return `${st.mtimeMs}:${st.size}`
    } catch {
      return ''
    }
  }

  all(): Record<string, Codename> {
    const sig = this.sig(this.file)
    if (this.cache?.sig === sig) return this.cache.data
    let data: Record<string, Codename> = {}
    try {
      if (sig) data = JSON.parse(readFileSync(this.file, 'utf8'))
    } catch {
      if (this.cache) return this.cache.data // a broken file keeps the last good names
    }
    this.cache = { sig, data }
    return data
  }

  private save(data: Record<string, Codename>): void {
    mkdirSync(dirname(this.file), { recursive: true })
    writeFileSync(`${this.file}.tmp`, JSON.stringify(data, null, 2) + '\n')
    renameSync(`${this.file}.tmp`, this.file)
    this.cache = null
  }

  set(id: string, name: string, by: string): void {
    const data = { ...this.all() }
    data[id] = { name, by, at: new Date().toISOString() }
    this.save(data)
  }

  clear(id: string): boolean {
    const data = { ...this.all() }
    if (!data[id]) return false
    delete data[id]
    this.save(data)
    return true
  }

  /** The kit's player table: [Discord username, character]. */
  roster(): [string, string][] {
    try {
      const md = readFileSync(join(this.kitDir, 'CLAUDE.md'), 'utf8').split(/\r?\n/)
      const start = md.findIndex(l => /^\|\s*Discord username\s*\|/.test(l))
      if (start < 0) return []
      const rows: [string, string][] = []
      for (const l of md.slice(start + 2)) {
        if (!l.startsWith('|')) break
        const [, user, plays] = l.split('|').map(x => x.trim())
        if (!user || !plays) continue
        // Only the character name: drop notes after the first comma, full stop or parenthesis.
        const name = plays.split(/[,.(]/)[0].replace(/\*+/g, '').trim()
        if (name) rows.push([user.replace(/\s*\(.*$/, ''), name])
      }
      return rows
    } catch {
      return []
    }
  }

  /** What to call someone: their /preferences codename, else their character in the kit's player table. */
  lookup(username: string | undefined, id: string | undefined): string | undefined {
    if (id) {
      const n = this.all()[id]?.name
      if (n) return n
    }
    if (!username) return undefined
    return this.roster().find(([u]) => u.toLowerCase() === username.toLowerCase())?.[1]
  }
}

export const codenames = new Codenames()
