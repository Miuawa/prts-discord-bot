// Part of src/arkplus.ts (split 2026-12-01): stage.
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
import { type Plus, type Stage, arr, embed, itemName, need, plus } from './data.ts'

// ───────────────────────── /stage ─────────────────────────
export let stageIx: { of: Plus; keyed: [string, string, Stage][] } | null = null
export function stageIndex(p: Plus) {
  if (stageIx?.of !== p) {
    // The game data lists some stages twice (ids ending in #f# or #s are variants of the same stage); keep the plain one.
    const best = new Map<string, Stage>()
    for (const s of p.stages) {
      const key = `${s.code}|${s.name}|${s.type}|${s.diff}`
      const cur = best.get(key)
      if (!cur || (cur.id.includes('#') && !s.id.includes('#'))) best.set(key, s)
    }
    stageIx = { of: p, keyed: [...best.values()].map(s => [normName(s.code), normName(s.name ?? ''), s] as [string, string, Stage]) }
  }
  return stageIx.keyed
}
export const STAGE_TYPE: Record<string, string> = {
  MAIN: 'Main story',
  SUB: 'Side story',
  ACTIVITY: 'Event',
  DAILY: 'Supply stage',
  CAMPAIGN: 'Annihilation',
  CLIMB_TOWER: 'Stationary Security Service',
  GUIDE: 'Tutorial',
  TRAINING: 'Training',
}
export function findStages(q: string, limit = 25): Stage[] {
  if (!plus) return []
  const n = normName(q)
  if (!n)
    return plus.stages
      .filter(s => s.type === 'MAIN' && s.diff !== 'TOUGH')
      .slice(-limit)
      .reverse()
  const scored: [number, Stage][] = []
  for (const [code, name, s] of stageIndex(plus)) {
    const sc = code === n ? 0 : name === n ? 1 : code.startsWith(n) ? 2 : name.startsWith(n) ? 3 : name.includes(n) ? 4 : -1
    if (sc >= 0) scored.push([sc + (s.diff === 'TOUGH' ? 0.5 : 0), s])
  }
  return scored
    .sort((a, b) => a[0] - b[0] || a[1].code.localeCompare(b[1].code))
    .slice(0, limit)
    .map(x => x[1])
}
export const OCC: Record<string, number> = { ALWAYS: 0, ALMOST: 1, USUAL: 2, OFTEN: 3, SOMETIMES: 4 }
export const OCC_LABEL = ['Always', 'Almost always', 'Usually', 'Often', 'Sometimes']
export async function cmdStage(i: ChatInputCommandInteraction, eph: boolean) {
  const p = await need(i, eph)
  if (!p) return
  const q = i.options.getString('name', true)
  const s = p.stages.find(x => x.id === q) ?? findStages(q, 1)[0]
  if (!s) {
    await i.reply({
      embeds: [
        embed('Record not found')
          .setColor(COLOR.warn)
          .setDescription(`No stage matches "${clip(q, 60)}". Please try the stage code, for example 4-6 or S3-3. I apologize.`),
      ],
      flags: ephFlag(eph),
    })
    return
  }
  const groups: string[][] = [[], [], [], [], []]
  const extra: string[] = []
  const listed = new Set<string>()
  for (const [id, type, occ, drop] of [...s.drops].sort((x, y) => (OCC[x[2]] ?? 4) - (OCC[y[2]] ?? 4))) {
    const name = type === 'GOLD' ? 'LMD' : type === 'CHAR' ? `${p.chars[id]?.name ?? 'an operator'} (operator)` : itemName(p, id)
    if (listed.has(name + drop)) continue
    listed.add(name + drop)
    if (drop === 'ONCE' || drop === 'FIRST') {
      extra.push(name)
      continue
    }
    if (type === 'DIAMOND' || type === 'DIAMOND_SHD') continue
    groups[OCC[occ] ?? 4].push(name)
  }
  const e = embed(`${s.code} · ${s.name}`)
    .setURL(wikiUrl(s.code))
    .setDescription(
      [
        `**${STAGE_TYPE[s.type] ?? s.type}${s.diff === 'TOUGH' ? ' · challenge mode' : ''}** · ${s.ap ? `${s.ap} Sanity` : 'free (no Sanity)'}${s.danger ? ` · recommended ${s.danger.replace(/^LV\.?\s*/i, 'Lv. ')}` : ''}`,
        '',
        `*${clip((s.desc || 'No description on record.').replace(/\s*\n\s*/g, ' '), 600)}*`,
      ].join('\n'),
    )
  const lines = groups.map((g, k) => (g.length ? `**${OCC_LABEL[k]}:** ${[...new Set(g)].join(', ')}` : '')).filter(Boolean)
  e.addFields({ name: 'Drops', value: clip(lines.join('\n') || 'No drop list in the game data.', 1000) })
  const rewards = [
    s.exp || s.gold ? `**Every clear:** ${s.exp.toLocaleString('en-US')} operator EXP · ${s.gold.toLocaleString('en-US')} LMD` : '',
    extra.length ? `**First clear:** ${clip([...new Set(extra)].join(', '), 300)}` : '',
  ].filter(Boolean)
  if (rewards.length) e.addFields({ name: 'Rewards', value: rewards.join('\n') })
  const links = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel('Wiki').setURL(wikiUrl(s.code)),
    new ButtonBuilder()
      .setStyle(ButtonStyle.Link)
      .setLabel('Wiki search')
      .setURL(`${WIKI}/index.php?search=${encodeURIComponent(s.name)}`),
  )
  // Enemies come from the stage's level file, which can take a moment: acknowledge first.
  await i.deferReply({ flags: ephFlag(eph) })
  if (s.level) {
    const list = await stageEnemies(s.level).catch(() => null)
    if (list?.length) {
      const order: Record<string, number> = { Leader: 0, Elite: 1, Normal: 2 }
      const rows = list
        .map(x => ({ ...x, e: p.enemies?.[x.id] }))
        .filter(x => x.e)
        .sort((a, b) => (order[a.e!.level] ?? 3) - (order[b.e!.level] ?? 3) || b.count - a.count)
      const line = (x: (typeof rows)[number]) => `${x.e!.level === 'Leader' ? '**' : ''}${x.e!.name}${x.e!.level === 'Leader' ? '**' : ''}${x.count > 1 ? ` ×${x.count}` : ''}`
      if (rows.length)
        e.addFields({
          name: `Enemies (${rows.reduce((n, x) => n + Math.max(1, x.count), 0)})`,
          value: clip(rows.map(line).join(' · '), 1024) + '\nDetails: `/enemy name:<enemy>`',
        })
    }
  }
  await i.editReply({ embeds: [e], components: [links] })
}

// Enemies of a stage, read from its level file (cached): enemy id -> how many spawn.
export const stageEnemyCache = new Map<string, { at: number; list: { id: string; count: number }[] }>()
export async function stageEnemies(level: string): Promise<{ id: string; count: number }[]> {
  const hit = stageEnemyCache.get(level)
  if (hit && Date.now() - hit.at < 24 * 3600_000) return hit.list
  const r = await fetch(`${GAMEDATA.replace(/excel\/$/, '')}levels/${level.toLowerCase()}.json`, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(8000) })
  if (!r.ok) throw new Error(`level ${r.status}`)
  const lv: any = await r.json()
  const count = new Map<string, number>()
  for (const w of arr(lv.waves))
    for (const f of arr(w.fragments))
      for (const a of arr(f.actions)) if (a.actionType === 'SPAWN' && String(a.key).startsWith('enemy_')) count.set(a.key, (count.get(a.key) ?? 0) + (Number(a.count) || 1))
  // Enemies listed in the level but never spawned by a wave (bosses summoned by scripts) still count once.
  for (const ref of arr(lv.enemyDbRefs)) if (ref?.id && !count.has(ref.id)) count.set(ref.id, 0)
  const list = [...count].map(([id, n]) => ({ id, count: n }))
  stageEnemyCache.set(level, { at: Date.now(), list })
  if (stageEnemyCache.size > 300) stageEnemyCache.delete(stageEnemyCache.keys().next().value as string)
  return list
}
