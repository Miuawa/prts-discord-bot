import { classEmo, emo, itemEmo, starsOf } from '../art.ts'
// Part of src/arkplus.ts (split 2026-12-01): materials.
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
import { charOf, compareView } from './compare.ts'
import { type Cost, type Plus, embed, ensurePlus, itemName, need, plus } from './data.ts'
import { enemyView } from './enemy.ts'

// ───────────────────────── /materials ─────────────────────────
export function sum(into: Map<string, number>, list: Cost[]) {
  for (const [id, n] of list) into.set(id, (into.get(id) ?? 0) + n)
}
export const GOALS: [string, string][] = [
  ['everything', 'Everything'],
  ['elite1', 'Elite 1'],
  ['elite2', 'Elite 2'],
  ['skills', 'Skills'],
  ['masteries', 'Masteries'],
  ['modules', 'Modules'],
]
// Promotion LMD by rarity (1★..6★), from gamedata_const.json evolveGoldCost; character_table's
// evolveCost lists only the materials. Skills and masteries cost no LMD.
export const PROMOTE_LMD: [number, number][] = [
  [0, 0],
  [0, 0],
  [10000, 0],
  [15000, 60000],
  [20000, 120000],
  [30000, 180000],
]
export const TIER_NAME = ['', 'Tier 1 (common)', 'Tier 2', 'Tier 3', 'Tier 4', 'Tier 5 (rarest)']

/** The /materials view for one goal, with buttons to switch goal (`arkp:mat:<operator id>:<goal>`). */
export function materialsView(p: Plus, id: string, goal: string): { embeds: EmbedBuilder[]; components: ActionRowBuilder<ButtonBuilder>[] } {
  const c = p.chars[id]
  const total = new Map<string, number>()
  const parts: string[] = []
  const want = (g: string) => goal === 'everything' || goal === g
  const promo = PROMOTE_LMD[c.rarity - 1] ?? [0, 0]
  if (want('elite1') && (c.elite[0].length || promo[0])) {
    sum(total, [...c.elite[0], ['4001', promo[0]]])
    parts.push('Elite 1')
  }
  if (want('elite2') && (c.elite[1].length || promo[1])) {
    sum(total, [...c.elite[1], ['4001', promo[1]]])
    parts.push('Elite 2')
  }
  if (want('skills') && c.skills.length) {
    for (const l of c.skills) sum(total, l)
    parts.push('skill levels 2 to 7')
  }
  if (want('masteries') && c.masteries.length) {
    for (const sk of c.masteries) for (const m of sk) sum(total, m)
    parts.push(`masteries (${c.masteries.length} skill${c.masteries.length > 1 ? 's' : ''} to M3)`)
  }
  if (want('modules') && c.modules.length) {
    for (const m of c.modules) for (const st of m.cost) sum(total, st)
    parts.push(`modules to stage 3 (${c.modules.map(m => m.name).join(', ')})`)
  }
  const label = GOALS.find(g => g[0] === goal)?.[1] ?? goal
  const e = embed(`${c.name} · ${label}`).setURL(wikiUrl(c.name)).setThumbnail(avatarUrl(id))
  const lmd = total.get('4001') ?? 0
  total.delete('4001')
  if (!total.size && !lmd) {
    e.setDescription(`${starsOf(c.rarity)} ${classEmo(c.cls)}${c.cls} · ${c.name} needs nothing for this goal in the game data.`).setColor(COLOR.dim)
  } else {
    e.setDescription([`${starsOf(c.rarity)} ${classEmo(c.cls)}${c.cls} · covers ${parts.join(', ')}.`, lmd ? `${emo('lmd')}**LMD:** ${lmd.toLocaleString('en-US')}` : ''].filter(Boolean).join('\n'))
    const byTier = new Map<number, [string, number][]>()
    for (const [mid, n] of total) {
      const t = p.items[mid]?.[1] ?? 0
      byTier.set(t, [...(byTier.get(t) ?? []), [mid, n]])
    }
    for (const t of [...byTier.keys()].sort((x, y) => y - x)) {
      const list = byTier.get(t)!.sort((x, y) => y[1] - x[1])
      // Whole entries only, so a custom emoji is never cut in half at the 1024-character limit.
      const parts: string[] = []
      for (const [mid, n] of list) {
        const x = `${itemEmo(mid)}${itemName(p, mid)} ×${n.toLocaleString('en-US')}`
        if ([...parts, x].join(' · ').length > 1000) {
          parts.push('…')
          break
        }
        parts.push(x)
      }
      e.addFields({ name: TIER_NAME[t] ?? 'Other', value: parts.join(' · ') })
    }
    // Farmable materials only: chips, skill summaries and module items come from other places.
    const top = [...total.entries()]
      .filter(([mid]) => (p.items[mid]?.[1] ?? 0) >= 3 && (p.items[mid]?.[1] ?? 0) <= 4 && !/Chip|Skill Summary|Data Supplement|Module|Battle Record/i.test(itemName(p, mid)))
      .sort((x, y) => (p.items[y[0]]?.[1] ?? 0) - (p.items[x[0]]?.[1] ?? 0) || y[1] - x[1])
      .map(([mid]) => mid)
      .slice(0, 3)
      .map(mid => `\`/farm material:${itemName(p, mid)}\``)
    if (top.length) e.addFields({ name: 'Where to farm', value: top.join(' · ') })
  }
  e.setFooter({ text: `${FOOTER} · Totals from the EN game data` })
  const has: Record<string, boolean> = {
    everything: true,
    elite1: c.elite[0].length > 0,
    elite2: c.elite[1].length > 0,
    skills: c.skills.length > 0,
    masteries: c.masteries.length > 0,
    modules: c.modules.length > 0,
  }
  const btns = GOALS.filter(([g]) => has[g]).map(([g, l]) =>
    new ButtonBuilder()
      .setCustomId(`arkp:mat:${id}:${g}`)
      .setLabel(l)
      .setStyle(g === goal ? ButtonStyle.Primary : ButtonStyle.Secondary)
      .setDisabled(g === goal),
  )
  const rows: ActionRowBuilder<ButtonBuilder>[] = []
  for (let k = 0; k < btns.length; k += 3) rows.push(new ActionRowBuilder<ButtonBuilder>().addComponents(btns.slice(k, k + 3)))
  return { embeds: [e], components: rows }
}

export async function cmdMaterials(i: ChatInputCommandInteraction, eph: boolean) {
  const p = await need(i, eph)
  if (!p) return
  const hit = charOf(p, i.options.getString('operator', true))
  if (!hit) {
    await i.reply({
      embeds: [embed('Record not found').setColor(COLOR.warn).setDescription('I could not find that operator. Please pick a name from the suggestions. I apologize.')],
      flags: ephFlag(eph),
    })
    return
  }
  await i.reply({ ...materialsView(p, hit.id, i.options.getString('goal') ?? 'everything'), flags: ephFlag(eph) })
}

/** Buttons from /materials and the /operator card. A private reply is switched in place; a public one answers privately. */
export async function handleArkPlusButton(i: ButtonInteraction): Promise<void> {
  ensurePlus()
  const cmp = /^arkp:cmp:([^:]+):([^:]+):(a|cmp|b)$/.exec(i.customId)
  if (cmp) {
    if (!plus?.chars[cmp[1]] || !plus.chars[cmp[2]]) {
      await i.reply({ content: '[PRTS] That record is not available right now. Please try again shortly. I apologize.', flags: MessageFlags.Ephemeral })
      return
    }
    // Tabs switch the same message, like page buttons.
    await i.update(stampEmbeds(compareView(plus, cmp[1], cmp[2], cmp[3]), SECTION.compare) as ReturnType<typeof compareView>)
    return
  }
  const pic = /^arkp:(?:enemy|enpic):([^:]+)/.exec(i.customId)
  if (pic) {
    const e = plus?.enemies?.[pic[1]]
    if (!e) {
      await i.reply({ content: '[PRTS] That record is not available right now. Please try again shortly. I apologize.', flags: MessageFlags.Ephemeral })
      return
    }
    // The wiki lookup can take longer than Discord's 3 second window, so acknowledge first.
    const inPlace = i.message?.flags?.has(MessageFlags.Ephemeral)
    await (inPlace ? i.deferUpdate() : i.deferReply({ flags: MessageFlags.Ephemeral }))
    await i.editReply(stampEmbeds(await enemyView(e), SECTION.enemy) as Awaited<ReturnType<typeof enemyView>>)
    return
  }
  const m = /^arkp:mat:([^:]+):(\w+)$/.exec(i.customId)
  if (!m || !plus?.chars[m[1]]) {
    await i.reply({ content: '[PRTS] That record is not available right now. Please try again shortly. I apologize.', flags: MessageFlags.Ephemeral })
    return
  }
  const view = materialsView(plus, m[1], m[2])
  stampEmbeds(view, SECTION.materials)
  if (i.message?.flags?.has(MessageFlags.Ephemeral)) await i.update(view)
  else await i.reply({ ...view, flags: MessageFlags.Ephemeral })
}
