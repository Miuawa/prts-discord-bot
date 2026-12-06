import { classEmo, starsOf } from '../art.ts'
// Part of src/arkplus.ts (split 2026-12-01): compare.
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
import { type CharPlus, type Plus, embed, need } from './data.ts'
import { sum } from './materials.ts'

// ───────────────────────── /compare ─────────────────────────
export function charOf(p: Plus, q: string): { id: string; c: CharPlus } | null {
  for (const o of findOps(q, 8)) if (p.chars[o.id]) return { id: o.id, c: p.chars[o.id] }
  return null
}
/** /compare as three tabs (`arkp:cmp:<id a>:<id b>:<a|cmp|b>`): operator 1, the side-by-side stats, operator 2. */
export function compareView(p: Plus, ia: string, ib: string, view: string): { embeds: EmbedBuilder[]; components: ActionRowBuilder<ButtonBuilder>[] } {
  const a = { id: ia, c: p.chars[ia] },
    b = { id: ib, c: p.chars[ib] }
  const footer = `${FOOTER} · Stats at maximum level, highest promotion, no potential, trust or module bonuses · Tier and module grades are fan-made`
  const who = (x: { c: CharPlus }) => `**${x.c.name}** · ${starsOf(x.c.rarity)} ${classEmo(x.c.cls)}${x.c.cls} (${findOps(x.c.name, 1)[0]?.branch ?? x.c.branch})`
  let e: EmbedBuilder
  if (view === 'a' || view === 'b') {
    const x = view === 'a' ? a : b
    const sum = operatorSummary(x.c.name)
    e = embed(x.c.name)
      .setThumbnail(avatarUrl(x.id))
      .setDescription(`${who(x)}\n**Tier:** ${sum.tier ?? 'not listed'} *(AK Tier List)*`)
      .addFields({
        name: 'Modules',
        value: clip(sum.modules.length ? sum.modules.map(m => `**${m.type}** ${m.name}${m.grade ? ` · rated ${m.grade}` : ''}`).join('\n') : 'None', 1024),
      })
    if (sum.verdict) e.addFields({ name: 'Tier sheet verdict', value: clip(sum.verdict, 1024) })
    e.addFields({ name: 'More', value: `\`/operator name:${x.c.name}\` for the full operator card.` })
  } else {
    const rows: [string, (c: CharPlus) => number, 'high' | 'low', (n: number) => string][] = [
      ['HP', c => c.hp, 'high', n => n.toLocaleString('en-US')],
      ['ATK', c => c.atk, 'high', n => n.toLocaleString('en-US')],
      ['DEF', c => c.def, 'high', n => n.toLocaleString('en-US')],
      ['RES', c => c.res, 'high', n => String(n)],
      ['DP cost', c => c.cost, 'low', n => String(n)],
      ['Block', c => c.block, 'high', n => String(n)],
      ['Redeploy', c => c.redeploy, 'low', n => `${n}s`],
      ['Interval', c => c.aspd, 'low', n => `${n}s`],
    ]
    const w = 9
    const lines = [`${''.padEnd(w)}${clip(a.c.name, 14).padEnd(15)}${clip(b.c.name, 14)}`]
    for (const [label, get, better, f] of rows) {
      const x = get(a.c),
        y = get(b.c)
      const mark = (me: number, other: number) => (me === other ? ' ' : (better === 'high' ? me > other : me < other) ? '▲' : ' ')
      lines.push(`${label.padEnd(w)}${(f(x) + mark(x, y)).padEnd(15)}${f(y)}${mark(y, x)}`)
    }
    const sa = operatorSummary(a.c.name),
      sb = operatorSummary(b.c.name)
    lines.push(`${'Tier'.padEnd(w)}${(sa.tier ?? '-').slice(0, 14).padEnd(15)}${(sb.tier ?? '-').slice(0, 14)}`)
    lines.push(`${'Modules'.padEnd(w)}${String(sa.modules.length).padEnd(15)}${sb.modules.length}`)
    e = embed(`${a.c.name} vs ${b.c.name}`).setDescription(
      [who(a), who(b), '```', ...lines, '```', "▲ marks the better value. The operator tabs show modules and the tier sheet's verdict."].join('\n'),
    )
  }
  e.setFooter({ text: footer })
  const tab = (v: string, label: string) =>
    new ButtonBuilder()
      .setCustomId(`arkp:cmp:${ia}:${ib}:${v}`)
      .setLabel(clip(label, 80))
      .setStyle(v === view ? ButtonStyle.Primary : ButtonStyle.Secondary)
      .setDisabled(v === view)
  return { embeds: [e], components: [new ActionRowBuilder<ButtonBuilder>().addComponents(tab('a', a.c.name), tab('cmp', 'Compare'), tab('b', b.c.name))] }
}

export async function cmdCompare(i: ChatInputCommandInteraction, eph: boolean) {
  const p = await need(i, eph)
  if (!p) return
  const a = charOf(p, i.options.getString('operator1', true)),
    b = charOf(p, i.options.getString('operator2', true))
  if (!a || !b) {
    await i.reply({
      embeds: [
        embed('Record not found')
          .setColor(COLOR.warn)
          .setDescription(`I could not find ${!a ? 'the first' : 'the second'} operator. Please pick a name from the suggestions. I apologize.`),
      ],
      flags: ephFlag(eph),
    })
    return
  }
  await i.reply({ ...compareView(p, a.id, b.id, 'cmp'), flags: ephFlag(eph) })
}
