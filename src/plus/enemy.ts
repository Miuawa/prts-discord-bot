// Part of src/arkplus.ts (split 2026-12-01): enemy.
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
import { embed, need, plus } from './data.ts'

// ───────────────────────── /enemy ─────────────────────────
export function findEnemies(q: string): Enemy[] {
  const list = Object.values(plus?.enemies ?? {})
  const n = normName(q)
  if (!n) return list.filter(e => e.level === 'Leader').slice(-25)
  const exact = list.filter(e => normName(e.name) === n || e.id === q || normName(e.index) === n)
  const starts = list.filter(e => !exact.includes(e) && normName(e.name).startsWith(n))
  const has = list.filter(e => !exact.includes(e) && !starts.includes(e) && normName(e.name).includes(n))
  return [...exact, ...starts, ...has].slice(0, 25)
}

// Leaders and enemies named like an operator have their enemy page at "<Name>/Enemy" on the wiki;
// "go" opens that page when it exists and falls back to search results when it does not.
export const enemyWikiGuess = (e: Enemy) =>
  e.level === 'Leader' || findOps(e.name, 1)[0]?.name === e.name ? `${WIKI}/index.php?search=${encodeURIComponent(`${e.name}/Enemy`)}&go=Go` : wikiUrl(e.name)

export function enemyEmbed(e: Enemy): EmbedBuilder {
  const kind = [e.races.join(', '), e.attack, e.flying ? 'flying' : '', e.damage.length ? `deals ${e.damage.join(' and ')} damage` : ''].filter(Boolean).join(' · ')
  const em = embed(e.name)
    .setURL(enemyWikiGuess(e))
    .setThumbnail(enemyIconUrl(e.id))
    .setDescription([`**${e.level}**${e.index ? ` · \`${e.index}\`` : ''}${kind ? ` · ${kind}` : ''}`, e.desc ? `\n*${clip(e.desc, 600)}*` : ''].filter(Boolean).join('\n'))
  if (e.note && e.note !== e.desc) em.addFields({ name: 'In battle', value: clip(e.note, 500) })
  if (e.stats) {
    const lines = statLines(e.stats)
    if (e.stronger) {
      const n = (x: number) => x.toLocaleString('en-US')
      const names: Record<string, string> = {
        hp: 'HP',
        atk: 'ATK',
        def: 'DEF',
        res: 'RES',
        interval: 'Attack interval',
        speed: 'Move speed',
        weight: 'Weight',
        range: 'Range',
        lifePoints: 'Life points taken',
        elementalRes: 'Elemental RES',
      }
      e.stronger.forEach((lv, k) => {
        if (Object.keys(lv).length)
          lines.push(
            `*Level ${k + 1} (some stages):* ${Object.entries(lv)
              .map(([key, v]) => `${names[key] ?? key} ${n(v as number)}`)
              .join(' · ')}`,
          )
      })
    }
    em.addFields({ name: e.stronger ? 'Stats (level 0)' : 'Stats', value: clip(lines.join('\n'), 1024) })
  }
  if (e.abilities.length) em.addFields({ name: 'Abilities', value: clip(e.abilities.map(a => (a.title ? `**${a.text}**` : `• ${a.text}`)).join('\n'), 1024) })
  if (e.immune.length) em.addFields({ name: 'Immune to (base form)', value: e.immune.join(', ') })
  return em.setFooter({ text: `${FOOTER} · Enemy handbook, EN game data` })
}

/** Every image in a wiki infobox, with its tab label ("Talulah (Act I).png:NPC (Prologue to Act II)"). */
export function parseInfoboxImages(wikitext: string): { kind: 'character' | 'operator' | 'faction'; images: { file: string; label: string }[] } | null {
  const at = wikitext.search(/\{\{\s*(Character|Operator|Faction) infobox/i)
  if (at < 0) return null
  const head = wikitext.slice(at)
  const kind = /^\{\{\s*Operator/i.test(head) ? 'operator' : /^\{\{\s*Faction/i.test(head) ? 'faction' : 'character'
  const m = /\n\s*\|\s*image\s*=([\s\S]*?)(?=\n\s*\||\}\})/.exec(head)
  const images = (m?.[1] ?? '')
    .split(/[;\n]/)
    .map(x => x.trim())
    .filter(x => /\.(png|jpe?g|webp|gif)/i.test(x))
    .map(x => {
      const [file, label] = x.split(/:(?=[^:]*$)/)
      return { file: file.trim(), label: (label ?? '').trim() }
    })
  return { kind, images }
}

/** Which infobox image fits an enemy: one named after it or after the character link ("Lava the Purgatory"),
 * then a label matching the link's section ("Amiya/Story#Babel"), then an NPC tab, then the first image that
 * is not operator art. Later images are often other people (Yurodstvo's avatars), so earlier ones win. */
export function pickPortrait(images: { file: string; label: string }[], names: string | string[], hint = ''): { file: string; label: string } | undefined {
  const ns = (Array.isArray(names) ? names : [names]).map(normName).filter(Boolean)
  const h = normName(hint)
  const ok = (x: { label: string }) => !/operator/i.test(x.label)
  return (
    ns.map(n => images.find(x => ok(x) && normName(x.file.replace(/\.\w+$/, '')) === n)).find(Boolean) ??
    (h ? images.find(x => ok(x) && normName(x.label).includes(h)) : undefined) ??
    images.find(x => /^NPC\b/i.test(x.label)) ??
    images.find(ok) ??
    images[0]
  )
}

export async function wikiApi(params: Record<string, string>): Promise<any> {
  const u = new URL(`${WIKI}/api.php`)
  for (const [k, v] of Object.entries({ format: 'json', redirects: '1', ...params })) u.searchParams.set(k, v)
  const r = await fetch(u, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(8000) })
  if (!r.ok) throw new Error(`wiki ${r.status}`)
  return r.json()
}

/** "'Emperor's Blade', Pursuer" -> "Emperor's Blade"; "Originium Slug α" -> "Originium Slug". */
export const enemyBaseName = (name: string) =>
  name
    .split(/',\s|,\s/)[0]
    .replace(/^'|'$/g, '')
    .replace(/\s+[αβγδεΩ]$/, '')
    .trim()

/** Other handbook entries of the same enemy, current one included: same base name ('Emperor's Blade',
 * Pursuer) or same id with a level suffix (enemy_1025_reveng and _2: Avenger, Hateful Avenger), joined
 * transitively so 'Hateful Avenger' the Leader comes along too. */
export function enemyVariants(e: Enemy): Enemy[] {
  const all = Object.values(plus?.enemies ?? {})
  const stem = (x: Enemy) => x.id.replace(/_\d+$/, '')
  const base = (x: Enemy) => normName(enemyBaseName(x.name))
  const group = new Set<Enemy>([e])
  for (let grew = true; grew; ) {
    grew = false
    const stems = new Set([...group].map(stem)),
      bases = new Set([...group].map(base))
    for (const x of all)
      if (!group.has(x) && (stems.has(stem(x)) || bases.has(base(x)))) {
        group.add(x)
        grew = true
      }
  }
  return [...group].sort((a, b) => a.id.localeCompare(b.id))
}

export async function infoboxOf(page: string): Promise<{ title: string; box: ReturnType<typeof parseInfoboxImages> } | null> {
  const r = await wikiApi({ action: 'parse', page, prop: 'wikitext', section: '0' })
  if (!r?.parse) return null
  return { title: String(r.parse.title ?? page), box: parseInfoboxImages(String(r.parse.wikitext?.['*'] ?? '')) }
}

export type EnemyWiki = { enemyPage?: string; character?: string; portrait?: string; note?: string }
/** Enemies that should show no portrait (maintainer's review, 2026-11-27): the wiki art does not show them. */
export const NO_PORTRAIT = new Set(['enemy_2018_csdoll']) // Big Sad Lock
/** Portraits the wiki cannot tell apart (checked by hand): enemy id -> infobox image file. */
export const PORTRAIT_OVERRIDE: Record<string, string> = {
  enemy_2078_skzmst: 'Mon3tr original.png', // Mon2tr is Mon3tr's original form, not the humanoid operator art
}
/** Pictures chosen by hand where the wiki has no link (checked against the enemy icon): enemy id ->
 * wiki file, the page the button opens, and a note for the footer. They win over the automatic lookup. */
export const CHOSEN_PORTRAIT: Record<string, { file: string; page: string; note?: string }> = {
  enemy_1002_nsabr: { file: 'Reunion Soldier A.png', page: 'Reunion', note: 'Generic Reunion story art' }, // Soldier
  enemy_1011_wizard: { file: 'Reunion Caster.png', page: 'Reunion', note: 'Generic Reunion story art' }, // Caster
  enemy_1189_krgaxe: { file: 'Kjerag Warrior A.png', page: 'Kjerag', note: 'Generic Kjerag story art' }, // Icefield Warrior
  enemy_10124_uashld: { file: 'Ursus Shieldguard.png', page: 'Ursus', note: 'Generic Ursus story art' }, // Army Shieldguard
  enemy_1086_ltsodr: { file: 'Leithanian Rebel.png', page: 'Leithanien', note: 'Generic Leithanien story art' }, // Leithanian Rebel
  enemy_1241_ltmage: { file: 'Female Spire Caster.png', page: 'Leithanien', note: 'Generic Leithanien story art' }, // Spire Caster
  enemy_1055_ganman: { file: 'Mafioso.png', page: 'Siracusa', note: 'Generic Siracusa story art' }, // Sicilian
  enemy_1277_sgman: { file: 'Siracusan Mafioso A.png', page: 'Siracusa', note: 'Generic Siracusa story art' }, // Famiglia Soldier
  enemy_10043_sailor: { file: 'Male Iberian Pirate A.png', page: 'Iberia', note: 'Generic Iberia story art' }, // Risk-seeking Sailor
  // Approved in the maintainer's review sheet (2026-11-27).
  enemy_1099_nbkght: { file: 'Kazimierzian Knight A.png', page: 'Kazimierz', note: 'Generic Kazimierz story art' }, // Nameless Independent Knight
  enemy_1099_nbkght_2: { file: 'Kazimierzian Knight C.png', page: 'Kazimierz', note: 'Generic Kazimierz story art' }, // Nameless Elite Knight
  enemy_1057_gansho: { file: 'Mafioso unarmed.png', page: 'Siracusa', note: 'Generic Siracusa story art' }, // Marksman
  enemy_1189_krgaxe_2: { file: 'Kjerag Warrior B.png', page: 'Kjerag', note: 'Generic Kjerag story art' }, // Icefield Warrior Leader
  enemy_1193_krgbsk: { file: 'Kjerag Warrior C.png', page: 'Kjerag', note: 'Generic Kjerag story art' }, // Icefield Berserker
  enemy_10124_uashld_2: { file: 'Ursus Shieldguard.png', page: 'Ursus', note: 'Generic Ursus story art' }, // Army Veteran Shieldguard
  enemy_10043_sailor_2: { file: 'Male Iberian Pirate B.png', page: 'Iberia', note: 'Generic Iberia story art' }, // Risk-surviving Sailor
  enemy_1326_cbagen: { file: 'Columbian Soldier.png', page: 'Columbia', note: 'Generic Columbia story art' }, // Trimounts City Defender
  enemy_1564_mpprts: { file: '60 i16.png', page: 'PRTS', note: 'The PRTS mainframe' }, // PRTS, Source Code (not the logo)
  enemy_2016_csphtm: { file: 'Phantom IS2 Mask.png', page: 'Phantom', note: "Phantom as the 'Blood Diamond'" }, // Lucian
  enemy_1591_mutwin: { file: 'AMa-10.png', page: "Kal'tsit" }, // AMa-10 Isomer: the same boss as AMa-10
  // Sui and its claws: a story scene of Sui instead of its emblem (maintainer's pick).
  enemy_1582_suisho: { file: '70 i07.png', page: 'Sui' },
  enemy_1583_suizzh: { file: '70 i07.png', page: 'Sui' },
  enemy_1584_suiyzh: { file: '70 i07.png', page: 'Sui' },
  enemy_2119_dyshhj: { file: '70 i07.png', page: 'Sui' }, // 'Sui' (Sui's Garden of Grotesqueries)
  enemy_2039_syskad: { file: 'Skadi the Corrupting Heart.png', page: 'Skadi the Corrupting Heart', note: 'Shown as Skadi the Corrupting Heart' }, // Ishar'mla (wiki has only a sea scene)
  // The Deathless Black Snake fights in Talulah's body, so show what the player faces.
  enemy_1515_bsnake: { file: 'Talulah (Act I).png', page: 'Talulah', note: "Appears in Talulah's body" },
}
export const enemyWikiCache = new Map<string, { at: number; value: EnemyWiki }>()

/** The character an enemy page is about: "Talulah/Ally" -> Talulah, or the link in the bold lead
 * ("'''[[Lava the Purgatory|Lava]], Flame of Resistance'''"). Generic enemies (the "Catapult", Frost) have none. */
export function enemyCharacter(title: string, wikitext: string): { page: string; hint: string } | null {
  if (title.includes('/')) return { page: title.split('/')[0], hint: '' }
  const body = wikitext.slice(Math.max(0, wikitext.search(/\{\{\s*Enemy infobox/i)))
  const lead = /'''(.+?)'''/.exec(body.slice(body.indexOf('}}')))
  const link = lead && /\[\[([^\]|#]+)(?:#([^\]|]+))?(?:\|[^\]]*)?\]\]/.exec(lead[1])
  if (!link || /enemy$/i.test(link[1])) return null
  return { page: link[1].trim(), hint: (link[2] ?? '').trim() }
}

/** The enemy's own wiki page (found by its game id), the character it shows, and their portrait:
 * from the story tab first, then from the character the page links to. Operator pages keep the NPC art on "<page>/Story". */
export async function enemyWiki(e: Enemy): Promise<EnemyWiki> {
  const hit = enemyWikiCache.get(e.id)
  if (hit && Date.now() - hit.at < 12 * 3600_000) return hit.value
  const value: EnemyWiki = {}
  const fileUrl = async (file: string) => {
    const info = await wikiApi({ action: 'query', titles: `File:${file}`, prop: 'imageinfo', iiprop: 'url' })
    return Object.values<any>(info?.query?.pages ?? {})[0]?.imageinfo?.[0]?.url as string | undefined
  }
  const plain = e.name.replace(/^'|'$/g, '')
  const chosen = CHOSEN_PORTRAIT[e.id]
  try {
    const found = await wikiApi({ action: 'query', list: 'search', srsearch: `insource:"${e.id}"`, srlimit: '5', srnamespace: '0' })
    for (const r of found?.query?.search ?? []) {
      const pg = await wikiApi({ action: 'parse', page: r.title, prop: 'wikitext', section: '0' })
      const text = String(pg?.parse?.wikitext?.['*'] ?? '')
      if (!new RegExp(`filename\\s*=\\s*${e.id}\\s*[\\n|}]`).test(text)) continue
      value.enemyPage = String(pg.parse.title)
      const root = value.enemyPage.split('/')[0]
      // 1. The story tab of the enemy (or of the character an "X/Enemy" page belongs to): its infobox,
      //    or the first picture on the page ('Amiya', Furnace's Finale/Story).
      const story = await wikiApi({ action: 'parse', page: `${root}/Story`, prop: 'wikitext', section: '0' }).catch(() => null)
      const storyText = String(story?.parse?.wikitext?.['*'] ?? '')
      const box = storyText ? parseInfoboxImages(storyText) : null
      const forced = box?.images.find(x => x.file === PORTRAIT_OVERRIDE[e.id])
      let file = chosen?.file ?? forced?.file ?? (box?.images.length ? pickPortrait(box.images, [plain, root])?.file : /\[\[File:([^|\]]+)/i.exec(storyText)?.[1])
      if (file) value.character = chosen?.page ?? root
      if (chosen) value.note = chosen.note
      // 2. Otherwise the character the enemy page links to (Lava, Flame of Resistance -> Lava the Purgatory).
      const ch = file ? null : enemyCharacter(value.enemyPage, text)
      if (ch) {
        let cb = await infoboxOf(ch.page)
        if (cb?.box?.kind === 'operator') cb = (await infoboxOf(`${cb.title}/Story`).catch(() => null)) ?? cb
        const imgs = cb?.box?.images ?? []
        // A link to one section of a story ("Amiya/Story#Babel") that has no picture of its own: show none.
        const hinted = ch.hint ? imgs.find(x => !/operator/i.test(x.label) && normName(x.label).includes(normName(ch.hint))) : undefined
        const pick = imgs.find(x => x.file === PORTRAIT_OVERRIDE[e.id]) ?? (ch.hint ? hinted : pickPortrait(imgs, [plain, ch.page]))
        if (cb && pick) {
          file = pick.file
          value.character = cb.title.replace(/\/Story$/, '')
        }
      }
      if (file && !NO_PORTRAIT.has(e.id)) value.portrait = await fileUrl(file.trim())
      if (!value.portrait) value.character = undefined
      break
    }
    // A hand-chosen picture still shows when the wiki has no page for the enemy.
    if (chosen && !value.portrait) {
      value.portrait = await fileUrl(chosen.file)
      if (value.portrait) Object.assign(value, { character: chosen.page, note: chosen.note })
    }
    // A variant with no picture of its own (enemy_1277_sgman_2) falls back to its base enemy's (maintainer's review, 2026-11-27).
    const baseId = e.id.replace(/_\d+$/, '')
    const base = baseId !== e.id ? plus?.enemies?.[baseId] : undefined
    if (!value.portrait && base && !NO_PORTRAIT.has(e.id)) {
      const bw = await enemyWiki(base)
      if (bw.portrait) Object.assign(value, { portrait: bw.portrait, character: bw.character, note: bw.note ?? `Same picture as ${base.name.replace(/^'|'$/g, '')}` })
    }
  } catch {
    if (hit) return hit.value
    return value // not cached, so a wiki hiccup is retried next time
  }
  enemyWikiCache.set(e.id, { at: Date.now(), value })
  return value
}

/** The main picture of a wiki page for /operator's wiki fallback: operator art on an operator page
 * (operators not yet on EN, such as Talulah), otherwise the NPC portrait. */
export async function wikiPortrait(page: string): Promise<string | null> {
  try {
    const pg = await infoboxOf(page)
    const imgs = pg?.box?.images ?? []
    const pick = pg?.box?.kind === 'operator' ? imgs[0] : pickPortrait(imgs, page)
    if (!pick) return null
    const info = await wikiApi({ action: 'query', titles: `File:${pick.file}`, prop: 'imageinfo', iiprop: 'url' })
    return Object.values<any>(info?.query?.pages ?? {})[0]?.imageinfo?.[0]?.url ?? null
  } catch {
    return null
  }
}

/** The /enemy reply, with buttons for the enemy's other variants (`arkp:enemy:<enemy id>`). */
export async function enemyView(e: Enemy): Promise<{ embeds: EmbedBuilder[]; components: ActionRowBuilder<ButtonBuilder>[] }> {
  const em = enemyEmbed(e)
  const wk = await enemyWiki(e)
  const rows: ActionRowBuilder<ButtonBuilder>[] = []
  if (wk.enemyPage) em.setURL(wikiUrl(wk.enemyPage))
  if (wk.portrait) {
    em.setImage(wk.portrait)
    // Discord always draws the picture last, above only the footer, so a note about the picture
    // ("Appears in Talulah's body") goes on the footer's first line, directly under the art.
    em.setFooter({ text: `${wk.note ? `${wk.note}\n` : ''}${FOOTER} · Enemy handbook, EN game data · Portrait from the Arknights wiki` })
  }
  const vars = enemyVariants(e)
  if (vars.length > 1) {
    // Buttons hold up to five; list the rest so none is hidden.
    if (vars.length > 5) em.addFields({ name: `Variants (${vars.length})`, value: clip(vars.map(v => (v.id === e.id ? `**${v.name}** (shown)` : v.name)).join('\n'), 1024) })
    rows.push(
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        vars.slice(0, 5).map((v, _, shown) => {
          const label = (x: Enemy) => /',\s*(.+)$/.exec(x.name)?.[1] ?? x.name.replace(/^'|'$/g, '')
          // Two variants can share a name ('Hateful Avenger' the Elite and the Leader): add the class.
          const short = shown.filter(x => label(x) === label(v)).length > 1 ? `${label(v)} (${v.level})` : label(v)
          return new ButtonBuilder()
            .setCustomId(`arkp:enemy:${v.id}`)
            .setLabel(clip(short, 80))
            .setStyle(v.id === e.id ? ButtonStyle.Primary : ButtonStyle.Secondary)
            .setDisabled(v.id === e.id)
        }),
      ),
    )
  }
  const links = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setStyle(ButtonStyle.Link)
      .setLabel('Wiki')
      .setURL(wk.enemyPage ? wikiUrl(wk.enemyPage) : enemyWikiGuess(e)),
  )
  if (wk.character)
    links.addComponents(
      new ButtonBuilder()
        .setStyle(ButtonStyle.Link)
        .setLabel(wk.note ? `${wk.character} page` : 'Character page')
        .setURL(wikiUrl(wk.character)),
    )
  rows.push(links)
  return { embeds: [em], components: rows }
}

export async function cmdEnemy(i: ChatInputCommandInteraction, eph: boolean) {
  const p = await need(i, eph)
  if (!p) return
  const q = i.options.getString('name', true)
  const e = p.enemies?.[q] ?? findEnemies(q)[0]
  if (!e) {
    await i.reply({
      embeds: [
        embed('Record not found')
          .setColor(COLOR.warn)
          .setDescription(`No enemy in the handbook matches "${clip(q, 60)}". Please pick a name from the suggestions. I apologize.`),
      ],
      flags: ephFlag(eph),
    })
    return
  }
  // The portrait lookup asks the wiki, which can take longer than Discord's 3 second reply window.
  await i.deferReply({ flags: ephFlag(eph) })
  await i.editReply(await enemyView(e))
}
