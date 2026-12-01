// Security clearance: who may use which PRTS function.
//
// Everyone has a level from 0 to 9. Level 8 is the Doctor's clearance in the
// game (Prologue: "Security clearance: 8"). Above it, PRTS keeps a "special
// permissions level" that not even the Doctor has (Vigilo, Pignus). Here that is
// 9, the bot owner, titled Hierda: Priestess called her "the second being from
// this civilization to interact with me" (15-12). Level 10 belongs to Priestess,
// PRTS's creator: shown in /clearance levels, held by nobody, never granted.
// Each function needs a level (FEATURES below); a lower level gets
// "Insufficient permissions.".
//
// Where a level comes from, first match wins:
//   the bot's owner (the Discord application owner)          9  (fixed)
//   a record in clearance.json (granted, revoked or blocked)  that level
//   PRTS_OWNER_ID                                             8
//   RP_OWNER_IDS                                              5
//   access.json allowFrom (paired users)                      pairedLevel (3)
//   everyone else                                             defaultLevel (1)
// So access.json keeps working as before: paired users keep everything they had,
// and pairing new users still works. The changes made with /clearance live in
// the same file, under its "clearance" key (they used to be in a separate
// clearance.json; mergeLegacyFile moves that in once, keeping backups).
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'fs'
import { dirname } from 'path'

export const MIN_LEVEL = 0
export const MAX_LEVEL = 9

/** The title shown for each level. */
export const TITLES: Record<number, string> = {
  0: 'Revoked',
  1: 'Guest',
  2: 'Operator',
  3: 'Senior Operator',
  4: 'Staff',
  5: 'Senior Staff',
  6: 'Officer',
  7: 'Elite Operator',
  8: 'Doctor',
  9: 'Hierda',
  10: 'Priestess',
}
/** Priestess's level: shown, never held or granted. */
export const CREATOR_LEVEL = 10
/** What level 10 would allow. Cosmetic: listed in /clearance, but nobody holds the level, so nothing checks it. */
export const CREATOR_FUNCTIONS = ['Root authority over PRTS: change its core directives', 'Override any clearance, including the special permissions level', 'Grant or revoke level 9']
export const titleOf = (level: number) => TITLES[level] ?? `Level ${level}`
export const levelName = (level: number) => `level ${level} (${titleOf(level)})`

export type Feature =
  | 'reference'
  | 'music.listen'
  | 'music.play'
  | 'music.manage'
  | 'announce.set'
  | 'ai'
  | 'module.play'
  | 'module.admin'
  | 'clearance.staff'
  | 'clearance.grant'
  | 'narrator.permissions'
  | 'clearance.require'

export type FeatureInfo = {
  level: number
  label: string
  /** Members with Manage Server count as staff (level 4) for this, inside their own server. */
  serverStaff?: boolean
  /** Which cooldown it counts against. */
  bucket?: Bucket
}

/** Every gated function and the level it needs by default. /clearance require changes a level. */
export const FEATURES: Record<Feature, FeatureInfo> = {
  reference: { level: 1, label: 'Reference commands (/operator, /tier, /events, /myrtle, /remind, /help, /status…)', bucket: 'reference' },
  'music.listen': { level: 1, label: 'Music views (queue, now playing, history, lyrics, music folder list)', bucket: 'reference' },
  'music.play': { level: 2, label: 'Music playback (play, search, radio, skip, pause, loop, voice lines…)', bucket: 'music' },
  'music.manage': { level: 4, label: 'Stop the music or clear the queue', serverStaff: true, bucket: 'music' },
  'announce.set': { level: 4, label: 'Choose the automatic update channel (/events announce)', serverStaff: true },
  ai: { level: 3, label: 'The AI: /prts, Ask PRTS, chatting with PRTS by message or DM', bucket: 'ai' },
  'module.play': { level: 3, label: 'Add-on module commands (none installed right now)', bucket: 'roleplay' },
  'module.admin': { level: 5, label: 'Add-on module settings (none installed right now)' },
  'clearance.staff': { level: 4, label: 'Clearance: view others, list, block and unblock lower levels' },
  'clearance.grant': { level: 5, label: 'Clearance: grant or revoke levels below your own' },
  // The special permissions, only for PRTS's creator (the bot owner, 9): they let someone approve
  // what the narrator does on the PC that runs PRTS, or change who may do what. The Doctor (8) has
  // everything else. Fixed (see FIXED).
  'narrator.permissions': { level: 9, label: "Answer the narrator's permission prompts (Allow / Deny): lets the AI act on the PC running PRTS" },
  'clearance.require': { level: 9, label: 'Change which level a function needs (/clearance require)' },
}
/** Functions that always stay at the special permissions level (9): /clearance require cannot move them. */
export const FIXED: ReadonlySet<Feature> = new Set<Feature>(['narrator.permissions', 'clearance.require'])
export const FEATURE_KEYS = Object.keys(FEATURES) as Feature[]

// ── cooldowns ──
export type Bucket = 'reference' | 'music' | 'ai' | 'roleplay'
export type Limit = { /** Uses allowed in the window. */ count: number /** Window length in seconds. */; seconds: number }
/** Default limits per user. Levels at or above `exemptLevel` have none. */
export const LIMITS: Record<Bucket, Limit[]> = {
  reference: [{ count: 12, seconds: 30 }],
  music: [{ count: 8, seconds: 20 }],
  ai: [
    { count: 1, seconds: 5 },
    { count: 40, seconds: 3600 },
  ],
  // Roleplay players often write several short messages in a row.
  roleplay: [
    { count: 10, seconds: 60 },
    { count: 120, seconds: 3600 },
  ],
}
export const EXEMPT_LEVEL = 4

export type UserRecord = { level: number; by: string; at: string; note?: string; name?: string }
export type Store = {
  /** Users whose level was set with /clearance (0 = blocked). */
  users: Record<string, UserRecord>
  /** Levels changed with /clearance require. */
  require: Partial<Record<Feature, number>>
  defaultLevel?: number
  /** The level everyone in access.json gets (default 3). Set by hand in access.json (clearance.pairedLevel). */
  pairedLevel?: number
  /** Cooldown overrides, per bucket. */
  limits?: Partial<Record<Bucket, Limit[]>>
  exemptLevel?: number
}

export type Source = 'owner' | 'record' | 'blocked' | 'deputy' | 'rp-owner' | 'access.json' | 'default'
export type Who = { level: number; source: Source; record?: UserRecord }

/** ok, or why not: blocked, level too low (need), or a cooldown (retryAt, ms). */
export type Check = { ok: boolean; level: number; reason?: 'blocked' | 'level' | 'cooldown'; need?: number; serverStaff?: boolean; retryAt?: number }
/** The result of a change made with /clearance. */
export type Change = { ok: boolean; error?: string; from?: number; to?: number }

export type Deps = {
  /** The file the records are kept in (access.json in the bot). */
  file: string
  /** Keep the records under this key and leave the file's other keys alone. Without it the whole file is the store. */
  key?: string
  /** logs/clearance.log (every change, with who made it). Optional. */
  log?: string
  /** access.json allowFrom, read fresh each time. */
  allowFrom: () => string[]
  rpOwners?: string[]
  deputy?: string
  /** No writes (DISCORD_ACCESS_MODE=static). */
  readOnly?: boolean
  now?: () => number
}

export class Clearance {
  private d: Deps
  private cache: { sig: string; store: Store } | null = null
  private owners = new Set<string>()
  private uses = new Map<string, number[]>() // `${user}:${bucket}` -> timestamps (ms)

  constructor(d: Deps) {
    this.d = d
  }
  private now() {
    return (this.d.now ?? Date.now)()
  }

  /** The bot's owners (application owner, or the team owner). They are always level 9 (special permissions). */
  setOwners(ids: string[]): void {
    this.owners = new Set(ids.filter(Boolean))
  }
  isOwner(id: string): boolean {
    return this.owners.has(id)
  }

  get readOnly(): boolean {
    return !!this.d.readOnly
  }

  store(): Store {
    let sig = ''
    try {
      const st = statSync(this.d.file)
      sig = `${st.mtimeMs}:${st.size}`
    } catch {}
    if (this.cache && this.cache.sig === sig) return this.cache.store
    let store: Store = { users: {}, require: {} }
    if (sig) {
      try {
        const file = JSON.parse(readFileSync(this.d.file, 'utf8'))
        const raw = (this.d.key ? file?.[this.d.key] : file) ?? {}
        store = { ...raw, users: raw.users ?? {}, require: raw.require ?? {} }
      } catch (e) {
        // A broken file must not unlock or lock anybody: keep the last good copy.
        process.stderr.write(`prts clearance: ${this.d.file} could not be read (${e}); keeping the previous records\n`)
        if (this.cache) return this.cache.store
      }
    }
    this.cache = { sig, store }
    return store
  }

  private save(s: Store): void {
    if (this.d.readOnly) throw new Error('read-only')
    mkdirSync(dirname(this.d.file), { recursive: true, mode: 0o700 })
    let out: unknown = s
    if (this.d.key) {
      // Re-read the file right before writing, so a change someone else just made to its other keys stays.
      let file: Record<string, unknown> = {}
      if (existsSync(this.d.file)) file = JSON.parse(readFileSync(this.d.file, 'utf8')) // throws on a broken file: never overwrite it
      out = { ...file, [this.d.key]: s }
    }
    const tmp = `${this.d.file}.tmp`
    writeFileSync(tmp, JSON.stringify(out, null, 2) + '\n', { mode: 0o600 })
    renameSync(tmp, this.d.file)
    this.cache = null
  }

  private audit(line: string): void {
    if (!this.d.log) return
    try {
      mkdirSync(dirname(this.d.log), { recursive: true })
      appendFileSync(this.d.log, `${new Date(this.now()).toISOString()} ${line}\n`)
    } catch {}
  }

  get pairedLevel(): number {
    const v = this.store().pairedLevel
    return Number.isInteger(v) && v! >= 1 && v! <= MAX_LEVEL - 1 ? v! : 3
  }

  get defaultLevel(): number {
    const v = this.store().defaultLevel
    return Number.isInteger(v) && v! >= 1 && v! <= 3 ? v! : 1
  }

  /** The level someone has without a clearance.json record. */
  naturalLevel(id: string): Who {
    if (this.owners.has(id)) return { level: MAX_LEVEL, source: 'owner' }
    if (this.d.deputy && this.d.deputy === id) return { level: 8, source: 'deputy' }
    if (this.d.rpOwners?.includes(id)) return { level: 5, source: 'rp-owner' }
    if (this.d.allowFrom().includes(id)) return { level: Math.max(this.pairedLevel, this.defaultLevel), source: 'access.json' }
    return { level: this.defaultLevel, source: 'default' }
  }

  levelOf(id: string): Who {
    if (this.owners.has(id)) return { level: MAX_LEVEL, source: 'owner' }
    const rec = this.store().users[id]
    if (rec && Number.isInteger(rec.level)) {
      const level = Math.max(MIN_LEVEL, Math.min(MAX_LEVEL - 1, rec.level))
      return { level, source: level === 0 ? 'blocked' : 'record', record: rec }
    }
    return this.naturalLevel(id)
  }

  required(f: Feature): number {
    if (FIXED.has(f)) return FEATURES[f].level
    const v = this.store().require[f]
    return Number.isInteger(v) && v! >= 1 && v! <= MAX_LEVEL ? v! : FEATURES[f].level
  }

  limitsFor(b: Bucket): Limit[] {
    return this.store().limits?.[b] ?? LIMITS[b]
  }
  get exemptLevel(): number {
    return this.store().exemptLevel ?? EXEMPT_LEVEL
  }

  /** Level, plus the staff level for server-scoped functions when the member has Manage Server there. */
  effectiveLevel(id: string, f: Feature, manageServer = false): number {
    const lv = this.levelOf(id).level
    if (lv > 0 && manageServer && FEATURES[f].serverStaff) return Math.max(lv, 4)
    return lv
  }

  /**
   * May this user use the function? `consume` counts the use against the cooldown
   * (set it when the function really runs, not for previews).
   */
  check(id: string, f: Feature, opts: { manageServer?: boolean; consume?: boolean /** Only the block list and the cooldown. */; skipLevel?: boolean } = {}): Check {
    const level = this.effectiveLevel(id, f, opts.manageServer)
    if (level <= 0) return { ok: false, reason: 'blocked', level: 0 }
    const need = this.required(f)
    if (level < need && !opts.skipLevel) return { ok: false, reason: 'level', level, need, serverStaff: !!FEATURES[f].serverStaff }
    const bucket = FEATURES[f].bucket
    if (bucket && level < this.exemptLevel) {
      const retryAt = this.cooldown(id, bucket, opts.consume !== false)
      if (retryAt) return { ok: false, reason: 'cooldown', level, retryAt }
    }
    return { ok: true, level }
  }

  /** 0 when allowed (and counted when `consume`), else when the next use is allowed (ms). */
  private cooldown(id: string, b: Bucket, consume: boolean): number {
    const now = this.now()
    const key = `${id}:${b}`
    const limits = this.limitsFor(b)
    const longest = Math.max(0, ...limits.map(l => l.seconds)) * 1000
    const list = (this.uses.get(key) ?? []).filter(t => now - t < longest)
    let retryAt = 0
    for (const l of limits) {
      const inWindow = list.filter(t => now - t < l.seconds * 1000)
      if (inWindow.length >= l.count) retryAt = Math.max(retryAt, inWindow[inWindow.length - l.count] + l.seconds * 1000)
    }
    if (!retryAt && consume) list.push(now)
    if (list.length) this.uses.set(key, list)
    else this.uses.delete(key)
    // Keep the map small: forget users with nothing recent.
    if (this.uses.size > 5000) for (const [k, ts] of this.uses) if (!ts.some(t => now - t < 3600_000)) this.uses.delete(k)
    return retryAt
  }

  /** Everyone with a level other than the default, highest first. */
  list(): { id: string; who: Who }[] {
    const ids = new Set([...this.owners, ...Object.keys(this.store().users), ...this.d.allowFrom(), ...(this.d.rpOwners ?? []), ...(this.d.deputy ? [this.d.deputy] : [])])
    return [...ids]
      .map(id => ({ id, who: this.levelOf(id) }))
      .filter(x => x.who.source !== 'default')
      .sort((a, b) => b.who.level - a.who.level)
  }

  /** Everyone at or above a level (for example, who gets the narrator's permission prompts). */
  atLeast(level: number): string[] {
    return this.list()
      .filter(x => x.who.level >= level)
      .map(x => x.id)
  }

  // ── changes ──
  // Rules for every change: the actor needs the function's level, the target's
  // current level must be below the actor's, and nobody can change themselves
  // or the owner. A new level must be below the actor's own.
  private guard(actor: string, target: string, f: Feature, newLevel?: number): string | null {
    if (this.d.readOnly) return 'Clearance records are read-only on this copy (DISCORD_ACCESS_MODE=static).'
    const a = this.levelOf(actor).level
    if (a < this.required(f)) return `Insufficient permissions. This needs security clearance ${levelName(this.required(f))}.`
    if (actor === target) return 'You cannot change your own clearance.'
    if (this.owners.has(target)) return "The bot owner's clearance is fixed at level 9 (special permissions) and cannot be changed."
    const t = this.levelOf(target).level
    if (t >= a) return `Insufficient permissions. Their clearance (${levelName(t)}) is not below yours (${levelName(a)}).`
    if (newLevel !== undefined && newLevel >= a) return `Insufficient permissions. You can grant up to ${levelName(a - 1)}.`
    return null
  }

  private put(target: string, rec: UserRecord | null, what: string, actor: string): void {
    const s = this.store()
    const users = { ...s.users }
    const before = this.levelOf(target).level
    if (rec) users[target] = rec
    else delete users[target]
    this.save({ ...s, users })
    const after = this.levelOf(target).level
    this.audit(`${what} by ${actor} for ${target}${rec?.name ? ` (${rec.name})` : ''}: ${before} -> ${after}${rec?.note ? ` "${rec.note.replace(/\s+/g, ' ')}"` : ''}`)
  }

  grant(actor: string, target: string, level: number, note?: string, name?: string): Change {
    if (!Number.isInteger(level) || level < 1 || level > MAX_LEVEL - 1) return { ok: false, error: 'Levels 1 to 8 can be granted. Use block for level 0.' }
    const err = this.guard(actor, target, 'clearance.grant', level)
    if (err) return { ok: false, error: err }
    const from = this.levelOf(target).level
    // A grant that equals the natural level needs no record.
    const rec = level === this.naturalLevel(target).level ? null : { level, by: actor, at: new Date(this.now()).toISOString(), ...(note ? { note } : {}), ...(name ? { name } : {}) }
    this.put(target, rec, 'grant', actor)
    return { ok: true, from, to: this.levelOf(target).level }
  }

  /** Back to the default level, even for someone in access.json. */
  revoke(actor: string, target: string, note?: string, name?: string): Change {
    const err = this.guard(actor, target, 'clearance.grant')
    if (err) return { ok: false, error: err }
    const from = this.levelOf(target).level
    const def = this.defaultLevel
    const rec = this.naturalLevel(target).level === def ? null : { level: def, by: actor, at: new Date(this.now()).toISOString(), ...(note ? { note } : {}), ...(name ? { name } : {}) }
    this.put(target, rec, 'revoke', actor)
    return { ok: true, from, to: this.levelOf(target).level }
  }

  block(actor: string, target: string, reason?: string, name?: string): Change {
    const err = this.guard(actor, target, 'clearance.staff')
    if (err) return { ok: false, error: err }
    const from = this.levelOf(target).level
    if (from === 0) return { ok: false, error: 'That user is already on the block list.' }
    this.put(target, { level: 0, by: actor, at: new Date(this.now()).toISOString(), ...(reason ? { note: reason } : {}), ...(name ? { name } : {}) }, 'block', actor)
    return { ok: true, from }
  }

  unblock(actor: string, target: string): Change {
    const err = this.guard(actor, target, 'clearance.staff')
    if (err) return { ok: false, error: err }
    if (this.levelOf(target).level !== 0) return { ok: false, error: 'That user is not on the block list.' }
    this.put(target, null, 'unblock', actor)
    return { ok: true, to: this.levelOf(target).level }
  }

  /** Change the level a function needs (owner only). The FIXED functions stay at 9. */
  setRequired(actor: string, f: Feature, level: number | null): Change {
    if (this.d.readOnly) return { ok: false, error: 'Clearance records are read-only on this copy (DISCORD_ACCESS_MODE=static).' }
    if (this.levelOf(actor).level < this.required('clearance.require')) return { ok: false, error: `Insufficient permissions. This needs security clearance ${levelName(MAX_LEVEL)}.` }
    if (!(f in FEATURES)) return { ok: false, error: 'Unknown function.' }
    if (FIXED.has(f)) return { ok: false, error: 'This one stays at the special permissions level (9).' }
    if (level !== null && (!Number.isInteger(level) || level < 1 || level > MAX_LEVEL)) return { ok: false, error: 'Pick a level from 1 to 9.' }
    const s = this.store()
    const from = this.required(f)
    const require = { ...s.require }
    if (level === null || level === FEATURES[f].level) delete require[f]
    else require[f] = level
    this.save({ ...s, require })
    this.audit(`require by ${actor}: ${f} ${from} -> ${this.required(f)}`)
    return { ok: true, from, to: this.required(f) }
  }
}

// ── which function a command or button is ──
const MUSIC_LISTEN = new Set(['nowplaying', 'queue', 'history', 'list', 'lyrics'])
const MUSIC_MANAGE = new Set(['clear', 'stop'])
/** A /music subcommand or a panel button (music:<action>; 'toggle' is pause/resume). */
export const musicFeature = (action: string): Feature => (MUSIC_LISTEN.has(action) ? 'music.listen' : MUSIC_MANAGE.has(action) ? 'music.manage' : 'music.play')
/** A module subcommand: what the module declares for it (PrtsModule.clearance), else 'play'. */
export function moduleFeature(map: Record<string, 'reference' | 'play' | 'admin'> | undefined, sub: string | null): Feature {
  const kind = (sub && map?.[sub]) || 'play'
  return kind === 'reference' ? 'reference' : kind === 'admin' ? 'module.admin' : 'module.play'
}

// ── refusal texts, in PRTS's voice ──
export const BLOCKED_TEXT = '[PRTS] Identity verification failed. Your access to this terminal has been revoked.\nIf you believe this is an error, please contact Rhodes Island staff.'

export function refusal(c: Check): string {
  if (c.reason === 'blocked') return BLOCKED_TEXT
  if (c.reason === 'cooldown') return `[PRTS] Request limit reached. Please wait: this function is available again <t:${Math.ceil((c.retryAt ?? 0) / 1000)}:R>.`
  return (
    `[PRTS] Insufficient permissions.\nThis function requires security clearance ${levelName(c.need ?? 0)}. Your clearance: ${levelName(c.level)}.` +
    (c.serverStaff ? '\nMembers with the Manage Server permission count as staff in their own server.' : '') +
    '\nTo request a higher clearance, please contact Rhodes Island staff.'
  )
}

export const SOURCE_TEXT: Record<Source, string> = {
  owner: 'Bot owner (special permissions)',
  record: 'Set with /clearance',
  blocked: 'Block list',
  deputy: 'PRTS_OWNER_ID setting',
  'rp-owner': 'RP_OWNER_IDS setting',
  'access.json': 'Paired user (access.json)',
  default: 'Default for everyone',
}

/**
 * One-time move of an old clearance.json into `file` under `key`. Both files
 * are copied to <name>.bak-<date> first, and the old file is renamed to
 * clearance.json.migrated-<date>, so nothing is lost. Returns what happened.
 */
export function mergeLegacyFile(file: string, legacy: string, key = 'clearance', date = new Date().toISOString().slice(0, 10).replace(/-/g, '')): string {
  if (!existsSync(legacy)) return 'nothing to merge'
  const old = JSON.parse(readFileSync(legacy, 'utf8')) // a broken old file stops the merge; both files stay as they are
  const cur: Record<string, any> = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {}
  if (cur[key]) return `${file} already has "${key}"; ${legacy} left alone (delete it when you have checked)`
  copyFileSync(legacy, `${legacy}.bak-${date}`)
  if (existsSync(file)) copyFileSync(file, `${file}.bak-${date}`)
  const tmp = `${file}.tmp`
  writeFileSync(tmp, JSON.stringify({ ...cur, [key]: old }, null, 2) + '\n', { mode: 0o600 })
  renameSync(tmp, file)
  renameSync(legacy, `${legacy}.migrated-${date}`)
  return `merged ${Object.keys(old.users ?? {}).length} record(s) from ${legacy} into ${file} (backups: .bak-${date})`
}

// ── the shared instance ──
// bot.ts sets it up at start; until then (and in tests) everyone gets the default.
let current: Clearance | null = null
export function setClearance(c: Clearance): void {
  current = c
}
export function clearance(): Clearance {
  current ??= new Clearance({ file: '/nonexistent/clearance.json', allowFrom: () => [], readOnly: true })
  return current
}
