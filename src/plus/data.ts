// Part of src/arkplus.ts (split 2026-12-01): data.
import { GAMEDATA, WIKI, UA, avatarUrl, clip, ephFlag, enemyIconUrl, wikiUrl } from '../common.ts'
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  MessageFlags,
  PermissionFlagsBits,
  type AutocompleteInteraction,
  type ButtonInteraction,
  type ChatInputCommandInteraction,
  type Client,
} from 'discord.js'
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'fs'
import { join } from 'path'
import { findOps, normName, operatorSummary, registerHelp } from '../ark.ts'

import { COLOR, FOOTER, SECTION, brand, stampEmbeds } from '../theme.ts'
import { type Enemy, parseEnemies, statLines } from '../enemy.ts'
import { CACHE_DIR } from '../paths.ts'
import { announce, announceChannelFor, setAnnounceChannel } from '../announce.ts'
import { clearance, refusal } from '../clearance.ts'
import { CACHE_FILE, DATA_VERSION, MAX_AGE_MS, log } from './definitions.ts'
import { setItemCatalog } from '../art.ts'

// ───────────────────────── data ─────────────────────────
export type Stage = {
  id: string
  code: string
  name: string
  type: string
  diff: string
  ap: number
  danger: string
  desc: string
  exp: number
  gold: number
  drops: [string, string, string, string][]
  level?: string
}
export type CharPlus = {
  name: string
  rarity: number
  cls: string
  branch: string
  obtain: string
  hp: number
  atk: number
  def: number
  res: number
  cost: number
  block: number
  redeploy: number
  aspd: number
  elite: [Cost[], Cost[]]
  skills: Cost[][]
  masteries: Cost[][][]
  modules: { name: string; cost: Cost[][] }[]
}
export type Cost = [string, number] // item id, count
export type Plus = {
  version: number
  builtAt: number
  items: Record<string, [string, number, string?]> // id -> [name, tier, icon id]
  stages: Stage[]
  events: { id: string; type: string; name: string; start: number; end: number }[]
  banners: { id: string; name: string; type: string; open: number; end: number; up6?: string[]; up5?: string[] }[]
  chars: Record<string, CharPlus>
  enemies: Record<string, Enemy>
}
export let plus: Plus | null = null
export let building: Promise<void> | null = null

export async function getJson(file: string): Promise<any> {
  const r = await fetch(GAMEDATA + file, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(240_000) })
  if (!r.ok) throw new Error(`${r.status} ${file}`)
  return r.json()
}
export const stripRich = (s: string) =>
  (s ?? '')
    .replace(/<[@$/][^>]*>|<\/>/g, '')
    .replace(/\\n/g, '\n')
    .replace(/<[^>]+>/g, '')
    .trim()
export const tierOf = (r: string | number) => (typeof r === 'number' ? r + 1 : parseInt(String(r).replace(/\D/g, ''), 10) || 0)
export const arr = (x: any): any[] => (Array.isArray(x) ? x : [])
export const costs = (list: any): Cost[] => arr(list).map(c => [String(c.id), Number(c.count)] as Cost)
export const CLS: Record<string, string> = { PIONEER: 'Vanguard', WARRIOR: 'Guard', TANK: 'Defender', SNIPER: 'Sniper', CASTER: 'Caster', MEDIC: 'Medic', SUPPORT: 'Supporter', SPECIAL: 'Specialist' }

export async function buildPlus(): Promise<void> {
  log('building data cache (large download)...')
  const out: Plus = { version: DATA_VERSION, builtAt: Date.now(), items: {}, stages: [], events: [], banners: [], chars: {}, enemies: {} }

  const it = await getJson('item_table.json')
  for (const [id, v] of Object.entries<any>(it.items ?? {})) out.items[id] = [v.name, tierOf(v.rarity), v.iconId || undefined]

  const gacha = await getJson('gacha_table.json')
  for (const p of arr(gacha.gachaPoolClient)) {
    const dm = p.dynMeta && typeof p.dynMeta === 'object' ? p.dynMeta : {}
    const up6 = [dm.main6RarityCharId, dm.sub6RarityCharId, p.limitParam?.limitedCharId].filter((x: any) => typeof x === 'string')
    const up5 = arr(dm.rare5CharList).filter((x: any) => typeof x === 'string')
    out.banners.push({ id: p.gachaPoolId, name: p.gachaPoolName, type: String(p.gachaRuleType), open: p.openTime, end: p.endTime, ...(up6.length ? { up6 } : {}), ...(up5.length ? { up5 } : {}) })
  }

  const act = await getJson('activity_table.json')
  for (const a of Object.values<any>(act.basicInfo ?? {})) {
    if (!a.displayOnHome) continue
    out.events.push({ id: a.id, type: a.type, name: a.name, start: a.startTime, end: a.endTime })
  }

  // Enemy handbook text plus battle stats (the stats file lives in levels/, next to excel/).
  try {
    const [hb, db] = await Promise.all([getJson('enemy_handbook_table.json'), getJson('../levels/enemydata/enemy_database.json')])
    out.enemies = parseEnemies(hb, db)
  } catch (e) {
    log(`enemy data: ${e}`)
  }

  const st = await getJson('stage_table.json')
  for (const s of Object.values<any>(st.stages ?? {})) {
    if (!s.code || s.isStoryOnly || s.apCost === undefined) continue
    const d = s.stageDropInfo ?? {}
    const drops: Stage['drops'] = []
    for (const r of arr(d.displayDetailRewards)) drops.push([String(r.id), String(r.type), String(r.occPercent), String(r.dropType)])
    if (!drops.length) for (const r of arr(d.displayRewards)) drops.push([String(r.id), String(r.type), 'ALWAYS', String(r.dropType)])
    out.stages.push({
      id: s.stageId,
      code: String(s.code),
      name: String(s.name ?? ''),
      type: s.stageType,
      diff: s.diffGroup ?? s.difficulty ?? '',
      ap: s.apCost,
      danger: s.dangerLevel && s.dangerLevel !== '-' ? s.dangerLevel : '',
      desc: stripRich(s.description).slice(0, 700),
      exp: s.expGain ?? 0,
      gold: s.goldGain ?? 0,
      drops,
      level: s.levelId ? String(s.levelId) : undefined,
    })
  }

  const equip = await getJson('uniequip_table.json')
  const modsByChar: Record<string, { name: string; cost: Cost[][] }[]> = {}
  for (const e of Object.values<any>(equip.equipDict ?? {})) {
    if (!e.charId || e.typeName1 === 'ORIGINAL' || !e.itemCost) continue
    ;(modsByChar[e.charId] ??= []).push({ name: e.uniEquipName, cost: [1, 2, 3].map(n => costs(e.itemCost[String(n)])) })
  }

  const chars = await getJson('character_table.json')
  for (const [id, c] of Object.entries<any>(chars)) {
    if (!id.startsWith('char_') || c.isNotObtainable || !CLS[c.profession]) continue
    const ph = arr(c.phases)
    const last = ph[ph.length - 1]?.attributesKeyFrames?.slice(-1)[0]?.data
    if (!last) continue
    out.chars[id] = {
      name: c.name,
      rarity: tierOf(c.rarity),
      cls: CLS[c.profession],
      branch: c.subProfessionId,
      obtain: String(c.itemObtainApproach ?? ''),
      hp: last.maxHp,
      atk: last.atk,
      def: last.def,
      res: last.magicResistance,
      cost: last.cost,
      block: last.blockCnt,
      redeploy: last.respawnTime,
      aspd: last.baseAttackTime,
      elite: [costs(ph[1]?.evolveCost), costs(ph[2]?.evolveCost)],
      skills: arr(c.allSkillLvlup).map((l: any) => costs(l.lvlUpCost)),
      masteries: arr(c.skills).map((sk: any) => arr(sk.levelUpCostCond).map((m: any) => costs(m.levelUpCost))),
      modules: modsByChar[id] ?? [],
    }
  }
  plus = out
  setItemCatalog(out.items)
  mkdirSync(CACHE_DIR, { recursive: true })
  writeFileSync(CACHE_FILE, JSON.stringify(out))
  log(`cached: ${out.stages.length} stages, ${Object.keys(out.chars).length} operators, ${out.events.length} events, ${out.banners.length} banners`)
}

export function ensurePlus(): void {
  if (!plus && existsSync(CACHE_FILE)) {
    try {
      plus = JSON.parse(readFileSync(CACHE_FILE, 'utf8'))
    } catch {
      plus = null
    }
  }
  if (plus) setItemCatalog(plus.items)
  if ((!plus || plus.version !== DATA_VERSION || Date.now() - plus.builtAt > MAX_AGE_MS) && !building) {
    building = buildPlus()
      .catch(e => {
        log(`build failed: ${e}`)
      })
      .finally(() => {
        building = null
      })
  }
}
setTimeout(ensurePlus, 20_000).unref()
setInterval(ensurePlus, 6 * 3600 * 1000).unref()

// ───────────────────────── helpers ─────────────────────────
export const embed = (title?: string) => {
  const e = new EmbedBuilder().setColor(COLOR.info).setFooter({ text: FOOTER })
  if (title) e.setTitle(title)
  return e
}
/** Icon ids of every material an operator can need (promotion, skills, masteries, modules), plus LMD. */
export function materialIcons(p: Plus): Record<string, string> {
  const out: Record<string, string> = {}
  const add = (list: Cost[]) => {
    for (const [id] of list) {
      const icon = p.items[id]?.[2]
      if (icon && id !== '4001') out[id] = icon
    }
  }
  for (const c of Object.values(p.chars)) {
    for (const l of c.elite ?? []) add(l)
    for (const l of c.skills ?? []) add(l)
    for (const sk of c.masteries ?? []) for (const l of sk) add(l)
    for (const m of c.modules ?? []) for (const l of m.cost) add(l)
  }
  return out
}
export const itemName = (p: Plus, id: string) => p.items[id]?.[0] ?? (id === '4001' ? 'LMD' : id)

/** Returns the data, or replies "records loading" and returns null. */
export async function need(i: ChatInputCommandInteraction, eph: boolean): Promise<Plus | null> {
  ensurePlus()
  if (plus) return plus
  await i.reply({
    embeds: [
      embed('Records loading')
        .setColor(COLOR.warn)
        .setDescription('Event, stage and material records are being downloaded from the game data archive. Estimated time: under 2 minutes. Please try again shortly. I apologize for the delay.'),
    ],
    flags: ephFlag(eph),
  })
  return null
}
