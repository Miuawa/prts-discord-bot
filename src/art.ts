// Game art for cards and custom emoji, loaded from the wiki and the asset CDN (never stored in
// the repository). Hierda OK'd game art on 2026-12-07 (fan project, art belongs to Hypergryph/Yostar).
//
// - wikiImage(file): the arknights.wiki.gg URL of a file, once checked to exist (cached on disk).
// - emo(key): an application emoji (`<:prts_lmd:123>`) uploaded by syncEmoji(), or '' until then.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs'
import { join } from 'path'
import { UA, WIKI } from './common.ts'
import { CACHE_DIR } from './paths.ts'

const ICONS = 'https://raw.githubusercontent.com/yuanyan3060/ArknightsGameResource/main'
export const itemIconUrl = (iconId: string) => `${ICONS}/item/${encodeURIComponent(iconId)}.png`

/** The PRTS logo on the wiki (180×180), used as the card header icon. */
export const PRTS_LOGO = `${WIKI}/images/PRTS.png`
/** Class icons: white glyph on transparent ("Vanguard.png", 52×50). */
export const classIconFile = (cls: string) => `${cls}.png`

const log = (s: string) => process.stderr.write(`prts art: ${s}\n`)

/** Every item's [name, tier, icon id], given by the game data once it is loaded (avoids an import cycle). */
let itemCatalog: [string, number, string?][] = []
export function setItemCatalog(items: Record<string, [string, number, string?]>): void {
  itemCatalog = Object.values(items)
}
export const itemCatalogList = () => itemCatalog

// ───────────────────────── wiki files ─────────────────────────

const WIKI_FILE = join(CACHE_DIR, 'wiki-images.json')
const WIKI_TTL_MS = 7 * 24 * 3600 * 1000
/** file name -> [url or '' when missing, checkedAt] */
let wikiFiles: Record<string, [string, number]> | null = null
const pending = new Set<string>()
let flushing: Promise<void> | null = null

function loadWikiFiles(): Record<string, [string, number]> {
  if (wikiFiles) return wikiFiles
  try {
    wikiFiles = existsSync(WIKI_FILE) ? JSON.parse(readFileSync(WIKI_FILE, 'utf8')) : {}
  } catch {
    wikiFiles = {}
  }
  return wikiFiles!
}

const norm = (f: string) => f.replace(/_/g, ' ').trim()

/** Checks up to 50 files per wiki request and remembers which exist. */
async function flush(): Promise<void> {
  const map = loadWikiFiles()
  while (pending.size) {
    const batch = [...pending].slice(0, 50)
    for (const f of batch) pending.delete(f)
    try {
      const u = new URL(`${WIKI}/api.php`)
      u.search = new URLSearchParams({ action: 'query', titles: batch.map(f => `File:${f}`).join('|'), prop: 'imageinfo', iiprop: 'url', format: 'json', formatversion: '2' }).toString()
      const r = await fetch(u, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(20_000) })
      if (!r.ok) throw new Error(`HTTP ${r.status}`)
      const j: any = await r.json()
      const back = new Map<string, string>()
      for (const n of j.query?.normalized ?? []) back.set(norm(n.to.replace(/^File:/, '')), norm(n.from.replace(/^File:/, '')))
      const now = Date.now()
      for (const p of j.query?.pages ?? []) {
        const name = norm(String(p.title ?? '').replace(/^File:/, ''))
        const url: string = p.imageinfo?.[0]?.url ?? ''
        // Drop the cache-busting "?abc123" so the link stays stable.
        map[back.get(name) ?? name] = [url.replace(/\?[^/]*$/, ''), now]
      }
    } catch (e) {
      log(`wiki file check failed: ${e}`)
      break
    }
  }
  try {
    mkdirSync(CACHE_DIR, { recursive: true })
    writeFileSync(WIKI_FILE, JSON.stringify(map))
  } catch {}
}

/**
 * The URL of a wiki file when it is known to exist, else undefined (and the file is checked in the
 * background, so the next card has it). Cards stay synchronous this way.
 */
export function wikiImage(file: string): string | undefined {
  const f = norm(file)
  const hit = loadWikiFiles()[f]
  if (!hit || Date.now() - hit[1] > WIKI_TTL_MS) {
    pending.add(f)
    flushing ??= flush().finally(() => (flushing = null))
  }
  return hit?.[0] || undefined
}

/** Waits until the given files are checked (for start-up and tests). */
export async function prefetchWikiImages(files: string[]): Promise<void> {
  for (const f of files) wikiImage(f)
  while (flushing) await flushing
}

/** Wiki files that may hold a faction's emblem, best first ("Yan-Sui" falls back to "Yan"). */
export function emblemFiles(faction: string): string[] {
  const f = faction.trim()
  return [...new Set([f, f.split('-')[0], /Op Team|Elite Operator/i.test(f) ? 'Rhodes Island' : '', f === 'Blacksteel Worldwide' ? 'Blacksteel' : ''].filter(Boolean).map(x => `${x}.png`))]
}
/** A faction's emblem, once the wiki has been checked. */
export function factionEmblem(faction: string): string | undefined {
  for (const f of emblemFiles(faction)) {
    const u = wikiImage(f)
    if (u) return u
  }
  return undefined
}

// ───────────────────────── application emoji ─────────────────────────

/** Emoji PRTS uploads to its own application (key -> picture URL). Names become `prts_<key>`. */
export const EMOJI_SOURCES: Record<string, () => string> = {
  star: () => join(import.meta.dir, '..', 'assets', 'emoji', 'star.png'),
  lmd: () => itemIconUrl('GOLD'),
  orundum: () => itemIconUrl('DIAMOND_SHD'),
  originite: () => itemIconUrl('DIAMOND'),
  sanity: () => `${WIKI}/images/Sanity_icon.png`,
  ...Object.fromEntries(['Vanguard', 'Guard', 'Defender', 'Sniper', 'Caster', 'Medic', 'Supporter', 'Specialist'].map(c => [c.toLowerCase(), () => `${WIKI}/images/${c}.png`])),
}
/** Item emoji (materials), added by the materials data: `i<item id>` -> icon id. */
const itemEmoji = new Map<string, string>()
export function registerItemEmoji(items: Record<string, string>): void {
  for (const [id, icon] of Object.entries(items)) if (/^\w+$/.test(id) && icon) itemEmoji.set(`i${id}`, icon)
}

/** Where an emoji's picture comes from (for the README screenshots), or undefined. */
export function emojiSourceUrl(key: string): string | undefined {
  const k = key.toLowerCase()
  if (EMOJI_SOURCES[k]) {
    const u = EMOJI_SOURCES[k]()
    return u.startsWith('/') ? `file://${u}` : u
  }
  const icon = itemEmoji.get(k)
  return icon ? itemIconUrl(icon) : undefined
}
/** Every emoji key PRTS knows (classes, currencies, star and registered materials). */
export const emojiKeys = () => [...Object.keys(EMOJI_SOURCES), ...itemEmoji.keys()]

const emojiIds = new Map<string, string>()
const emojiName = (key: string) => `prts_${key.toLowerCase()}`.slice(0, 32)

/** `<:prts_lmd:id>` (plus a space) when the emoji exists, else ''. */
export function emo(key: string): string {
  const id = emojiIds.get(key.toLowerCase())
  return id ? `<:${emojiName(key)}:${id}> ` : ''
}
/** Rarity as star emoji (★ until the emoji is uploaded). */
export function starsOf(n: number): string {
  const s = emo('star').trim()
  return s ? s.repeat(Math.max(0, n)) : '★'.repeat(Math.max(0, n))
}
/** The class icon emoji for a class name ("Vanguard"), or ''. */
export const classEmo = (cls: string) => emo(cls.toLowerCase())
/** A material's icon emoji, or ''. */
export const itemEmo = (id: string) => emo(`i${id}`)

/** Test hook: pretend these emoji exist. */
export function setEmojiForTest(map: Record<string, string>): void {
  emojiIds.clear()
  for (const [k, v] of Object.entries(map)) emojiIds.set(k, v)
}

type EmojiManager = {
  fetch(): Promise<Map<string, { id: string; name: string | null }> | { values(): Iterable<{ id: string; name: string | null }> }>
  create(o: { attachment: string | Buffer; name: string }): Promise<{ id: string; name: string | null }>
}

/**
 * Makes sure PRTS's application has every emoji above (uploading the missing ones slowly, so the
 * emoji rate limit is never hit), and learns their ids. Runs at start-up and once a day.
 */
let syncing = false
export async function syncEmoji(app: { emojis: EmojiManager } | null | undefined): Promise<void> {
  if (!app?.emojis || process.env.PRTS_EMOJI === 'off' || syncing) return
  syncing = true
  try {
    await syncNow(app)
  } finally {
    syncing = false
  }
}

async function syncNow(app: { emojis: EmojiManager }): Promise<void> {
  let have: { id: string; name: string | null }[]
  try {
    have = [...(await app.emojis.fetch()).values()]
  } catch (e) {
    log(`could not list the application's emoji: ${e}`)
    return
  }
  const byName = new Map(have.map(x => [x.name ?? '', x.id]))
  const wanted: [string, string][] = [...Object.entries(EMOJI_SOURCES).map(([k, f]) => [k, f()] as [string, string]), ...[...itemEmoji].map(([k, icon]) => [k, itemIconUrl(icon)] as [string, string])]
  for (const [k] of wanted) {
    const id = byName.get(emojiName(k))
    if (id) emojiIds.set(k, id)
  }
  let added = 0
  for (const [k, url] of wanted) {
    if (emojiIds.has(k)) continue
    if (have.length + added >= 1900) break // the limit is 2000 per application
    try {
      let buf: Buffer
      if (url.startsWith('/')) buf = readFileSync(url)
      else {
        const r = await fetch(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(20_000) })
        if (!r.ok) continue
        buf = Buffer.from(await r.arrayBuffer())
      }
      if (buf.length > 250_000) continue
      const made = await app.emojis.create({ attachment: buf, name: emojiName(k) })
      emojiIds.set(k, made.id)
      added++
      await new Promise(res => setTimeout(res, 3_000))
    } catch (e) {
      log(`emoji ${k}: ${e}`)
      await new Promise(res => setTimeout(res, 30_000))
    }
  }
  if (added) log(`uploaded ${added} emoji (${emojiIds.size} ready)`)
}
