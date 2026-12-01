// Part of src/arkplus.ts (split 2026-12-01): events.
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
import { bulletinPreview, packBulletins } from './announce.ts'
import { type Plus, embed, need } from './data.ts'
import { wikiApi } from './enemy.ts'

// ───────────────────────── /events ─────────────────────────
/** Standard and kernel pools: their bulletins show the banner art only, no operator picture. */
export const POOL_BANNERS = new Set(['NORMAL', 'DOUBLE', 'CLASSIC', 'CLASSIC_ATTAIN', 'CLASSIC_DOUBLE', 'CLASSIC_SINGLE', 'FESCLASSIC'])
export const BANNER_KIND: Record<string, string> = {
  NORMAL: 'Standard',
  LIMITED: 'Limited',
  LINKAGE: 'Collaboration',
  ATTAIN: 'Guaranteed 6★',
  CLASSIC: 'Kernel',
  CLASSIC_ATTAIN: 'Kernel',
  SINGLE: 'Rate-up',
  DOUBLE: 'Dual rate-up',
  CLASSIC_DOUBLE: 'Kernel dual rate-up',
  FESCLASSIC: 'Festival kernel',
  SPECIAL: 'Special',
  CLASSIC_SINGLE: 'Kernel rate-up',
}
// ----- wiki lookups: the game data has no rate-up or event operator lists, the wiki does -----
export const wikiCache = new Map<string, { at: number; value: string | null }>()
export async function wikiText(page: string): Promise<string | null> {
  const hit = wikiCache.get(page)
  if (hit && Date.now() - hit.at < (hit.value ? 6 * 3600_000 : 30 * 60_000)) return hit.value
  let value: string | null = null
  try {
    const r = await fetch(`${WIKI}/api.php?${new URLSearchParams({ action: 'parse', page, prop: 'wikitext', format: 'json', formatversion: '2', redirects: '1' })}`, {
      headers: { 'User-Agent': UA },
      signal: AbortSignal.timeout(6000),
    })
    const j: any = await r.json()
    value = typeof j?.parse?.wikitext === 'string' ? j.parse.wikitext : null
  } catch {}
  wikiCache.set(page, { at: Date.now(), value })
  return value
}
export async function wikiSearchTitle(q: string): Promise<string | null> {
  try {
    const r = await fetch(`${WIKI}/api.php?${new URLSearchParams({ action: 'opensearch', search: q, limit: '3', format: 'json' })}`, {
      headers: { 'User-Agent': UA },
      signal: AbortSignal.timeout(5000),
    })
    const j: any = await r.json()
    const want = normName(q)
    return (j?.[1] ?? []).find((t: string) => normName(t) === want) ?? null
  } catch {
    return null
  }
}
export const splitNames = (t: string) =>
  t
    .split(',')
    .map(x => x.replace(/\[\[|\]\]|\{\{[^}]*\}\}/g, '').trim())
    .filter(Boolean)

// Banners: parsed from "Headhunting/Banners/<year>". A banner of the game data is matched by its start time.
export type WikiBanner = { start: number; text: string; name?: string; type?: string; no?: string }
export const bannerCache = new Map<number, { at: number; list: WikiBanner[] }>()
export async function wikiBanners(year: number): Promise<WikiBanner[]> {
  const hit = bannerCache.get(year)
  if (hit && Date.now() - hit.at < 3 * 3600_000) return hit.list
  const w = await wikiText(`Headhunting/Banners/${year}`)
  const list: WikiBanner[] = []
  for (const chunk of (w ?? '').split('{{Banners cell').slice(1)) {
    const body = chunk.split('}}')[0]
    const f: Record<string, string> = {}
    for (const line of body.split('\n')) {
      const m = /^\|\s*([a-z0-9]+)\s*=\s*(.*)$/i.exec(line.trim())
      if (m) f[m[1].toLowerCase()] = m[2].trim()
    }
    const startStr = f.globalstart ?? f.start
    const t = startStr ? Date.parse(startStr.replace(/\//g, '-').replace(' ', 'T') + (startStr.includes(':') ? 'Z' : 'T00:00:00Z')) : NaN
    if (!Number.isFinite(t)) continue
    let text = ''
    if (f.operators) {
      const ops = splitNames(f.operators)
      const codes = (f.limited ?? '').split(',').map(x => x.trim())
      if (codes.length === ops.length && codes.some(c => c === '2' || c === '1')) {
        const main = ops.filter((_, k) => codes[k] === '2'),
          second = ops.filter((_, k) => codes[k] === '1')
        text = `Rate-up: ${main.join(', ') || '—'}${second.length ? `\nSecondary: ${second.join(', ')}` : ''}`
      } else if (ops.length > 12) {
        text = `Pool: ${ops.slice(0, 10).join(', ')} and ${ops.length - 10} more`
      } else text = `Rate-up: ${ops.join(', ')}`
    } else if (f.operators1) {
      text = `Choose from: ${splitNames(f.operators1).join(', ')}${f.operators2 ? `\n5★ choices: ${splitNames(f.operators2).slice(0, 8).join(', ')}…` : ''}`
    }
    if (text) list.push({ start: t / 1000, text: f.name ? `${f.name}\n${text}` : text, name: f.name, type: f.type?.toLowerCase(), no: f.no })
  }
  bannerCache.set(year, { at: Date.now(), list })
  return list
}
/** The wiki's entry for the banner that opened at `openSec` (within 36 hours). */
export async function wikiBannerAt(openSec: number): Promise<WikiBanner | null> {
  const list = await wikiBanners(new Date(openSec * 1000).getUTCFullYear())
  let best: WikiBanner | null = null
  for (const b of list) if (Math.abs(b.start - openSec) < 36 * 3600 && (!best || Math.abs(b.start - openSec) < Math.abs(best.start - openSec))) best = b
  return best
}
export async function rateUpFor(openSec: number): Promise<string | null> {
  const best = await wikiBannerAt(openSec)
  return best ? best.text.replace(/^[^\n]*\n(?=(Rate-up|Choose|Pool|Secondary))/, '') : null
}

/** The banner's art on the wiki ("EN <name>[ Rerun] banner.png", "EN Kernel 66 banner.png"...), or null. */
export const POOL_ART: Record<string, string> = { standard: 'Standard Pool', kernel: 'Kernel', 'kernel locating': 'Kernel Locating', jo: 'Joint Operation', orient: 'Orienteering' }
export const bannerArtCache = new Map<string, { at: number; url: string | null }>()
export async function bannerArt(b: WikiBanner | null): Promise<string | null> {
  const title = b?.name ? `${b.name}${/rerun/.test(b.type ?? '') ? ' Rerun' : ''}` : b?.no && POOL_ART[b.type ?? ''] ? `${POOL_ART[b.type!]} ${b.no}` : null
  if (!title) return null
  const file = `EN ${title} banner.png`
  const hit = bannerArtCache.get(file)
  if (hit && Date.now() - hit.at < 12 * 3600_000) return hit.url
  const info = await wikiApi({ action: 'query', titles: `File:${file}`, prop: 'imageinfo', iiprop: 'url' }).catch(() => null)
  const url: string | null = Object.values<any>(info?.query?.pages ?? {})[0]?.imageinfo?.[0]?.url ?? null
  bannerArtCache.set(file, { at: Date.now(), url })
  return url
}

// Events: the "Operators" section of the event's wiki page lists the operators the event features.
export const evOpsCache = new Map<string, { at: number; list: string[] }>()
export async function eventOperators(name: string): Promise<string[]> {
  const hit = evOpsCache.get(name)
  if (hit && Date.now() - hit.at < 6 * 3600_000) return hit.list
  const base = name.replace(/\s*[-–:]?\s*Rerun$/i, '').trim()
  let w = await wikiText(base)
  if (!w) {
    const t = await wikiSearchTitle(base)
    if (t) w = await wikiText(t)
  }
  const list: string[] = []
  if (w) {
    const i = w.indexOf('\n==Operators==')
    if (i >= 0) {
      const j = w.indexOf('\n==', i + 5)
      const sec = w.slice(i, j < 0 ? undefined : j)
      for (const m of sec.matchAll(/\{\{Operator list\|([^}]*)\}\}/g)) for (const n of splitNames(m[1].replace(/^\s*(?:6star|5star|4star)\s*=/i, ''))) if (!list.includes(n)) list.push(n)
    }
  }
  evOpsCache.set(name, { at: Date.now(), list: list.slice(0, 14) })
  return list.slice(0, 14)
}

export const ANNOUNCE_WHAT = [
  '• **New story records**: new events, chapters and operator records in the story index',
  '• **Events**: when one starts, with its type, dates, free and featured operators, intro and banner art',
  '• **Headhunting**: limited, collaboration and rate-up banners when they open, with the 6★ and 5★ rate-ups and the banner art',
  '• **Final notices**: about a day before an event or banner ends',
].join('\n')

export async function cmdAnnounce(i: ChatInputCommandInteraction) {
  if (i.options.getBoolean('preview')) {
    await i.deferReply({ flags: MessageFlags.Ephemeral })
    const cards = await bulletinPreview()
    if (!cards.length) return i.editReply({ content: '[PRTS] Nothing is running right now, so there is nothing to preview. New story records are announced as a list.' })
    const [first, ...rest] = packBulletins(cards)
    await i.editReply({ content: '[PRTS] Preview: bulletins look like this. Only you can see it.', embeds: first })
    for (const embeds of rest) await i.followUp({ embeds, flags: MessageFlags.Ephemeral })
    return
  }
  if (!i.guildId) return i.reply({ content: '[PRTS] Automatic updates can only be set up inside a server.', flags: MessageFlags.Ephemeral })
  const ch = i.options.getChannel('channel')
  const off = i.options.getBoolean('off') ?? false
  const current = announceChannelFor(i.guildId)
  if (!ch && !off) {
    const may = clearance().check(i.user.id, 'announce.set', { manageServer: !!i.memberPermissions?.has(PermissionFlagsBits.ManageGuild), consume: false })
    const e = new EmbedBuilder()
      .setColor(current ? COLOR.info : COLOR.dim)
      .setAuthor({ name: `PRTS · ${SECTION.events}` })
      .setTitle('Automatic updates')
      .setDescription(`${current ? `This server's bulletins go to <#${current}>.` : 'Automatic updates are **off** in this server.'}\n\nWhat PRTS posts:\n${ANNOUNCE_WHAT}`)
      .addFields({
        name: 'Change it',
        value: may.ok
          ? '`/events announce channel:` to pick a channel · `off:True` to stop · `preview:True` to see a bulletin'
          : '`preview:True` shows what a bulletin looks like. Choosing the channel needs Manage Server or clearance level 4 (Staff).',
      })
      .setFooter({ text: FOOTER })
    return i.reply({ embeds: [e], flags: MessageFlags.Ephemeral })
  }
  const may = clearance().check(i.user.id, 'announce.set', { manageServer: !!i.memberPermissions?.has(PermissionFlagsBits.ManageGuild) })
  if (!may.ok) return i.reply({ content: refusal(may), flags: MessageFlags.Ephemeral })
  if (off) {
    setAnnounceChannel(i.guildId, null)
    return i.reply({ content: '[PRTS] Confirmed. Automatic updates are off for this server.', flags: MessageFlags.Ephemeral })
  }
  const target = await i.client.channels.fetch(ch!.id).catch(() => null)
  const me = i.guild?.members.me
  if (!target || !('send' in target) || (me && 'permissionsFor' in target && !target.permissionsFor(me)?.has([PermissionFlagsBits.SendMessages, PermissionFlagsBits.EmbedLinks])))
    return i.reply({ content: `[PRTS] I cannot post in <#${ch!.id}>. Please give me Send Messages and Embed Links there, or pick another channel.`, flags: MessageFlags.Ephemeral })
  setAnnounceChannel(i.guildId, ch!.id)
  const e = new EmbedBuilder()
    .setColor(COLOR.ok)
    .setAuthor({ name: `PRTS · ${SECTION.events}` })
    .setTitle('Automatic updates confirmed')
    .setDescription(`Bulletins will be posted in <#${ch!.id}>. Real-time logging activated.\n\n${ANNOUNCE_WHAT}`)
    .addFields({ name: 'Set by', value: `<@${i.user.id}>`, inline: true }, { name: 'Checked', value: 'Every 15 minutes', inline: true })
    .setFooter({ text: `${FOOTER} · /events announce preview:True shows a bulletin` })
  return i.reply({ embeds: [e] })
}

export async function cmdEvents(i: ChatInputCommandInteraction, eph: boolean) {
  const p = await need(i, eph)
  if (!p) return
  await i.deferReply({ flags: ephFlag(eph) })
  const show = i.options.getString('show') ?? 'all'
  const now = Math.floor(Date.now() / 1000)
  const SOON = now + 60 * 24 * 3600
  const split = <T extends { start: number; end: number }>(xs: T[]) => ({
    now: xs.filter(x => x.start <= now && x.end > now).sort((a, b) => a.end - b.end),
    soon: xs.filter(x => x.start > now && x.start < SOON).sort((a, b) => a.start - b.start),
  })
  const line = (name: string, extra: string, start: number, end: number, running: boolean) =>
    running ? `**${clip(name, 60)}**${extra} · ends <t:${end}:R> (<t:${end}:d>)` : `**${clip(name, 60)}**${extra} · starts <t:${start}:R> (<t:${start}:d>)`
  const field = (name: string, rows: string[], empty: string) => {
    let text = '',
      used = 0
    for (const r of rows) {
      if ((text + '\n' + r).length > 1000) break
      text += (text ? '\n' : '') + r
      used++
    }
    if (used < rows.length) text += `\n…and ${rows.length - used} more.`
    return { name, value: text || empty }
  }
  const e = embed('Events and headhunting').setDescription('Schedule synchronised with the game data. Times are shown in your own time zone.')
  if (show !== 'banners') {
    const evs = split(p.events)
    const shown = [...evs.now, ...evs.soon.slice(0, 6)]
    const ops = new Map(await Promise.all(shown.map(async x => [x.id, await eventOperators(x.name).catch(() => [] as string[])] as const)))
    const byName = new Map(Object.values(p.chars).map(c => [normName(c.name), c]))
    const row = (x: (typeof shown)[number], running: boolean) => {
      const names = ops.get(x.id) ?? []
      // Operators whose in-game obtain method is "Event Reward" are the free (welfare) ones.
      const free = names.filter(n => byName.get(normName(n))?.obtain === 'Event Reward')
      const rest = names.filter(n => !free.includes(n))
      const detail = [free.length ? `Free reward: ${free.join(', ')}` : '', rest.length ? `Featured: ${clip(rest.join(', '), 200)}` : ''].filter(Boolean).join(' · ')
      return line(x.name, '', x.start, x.end, running) + (detail ? `\n↳ ${detail}` : '')
    }
    e.addFields(
      field(
        'Events running now',
        evs.now.map(x => row(x, true)),
        'No records on file.',
      ),
      field(
        'Events coming up',
        evs.soon.slice(0, 6).map(x => row(x, false)),
        'No announcements on file yet.',
      ),
    )
  }
  if (show !== 'events') {
    const bs = split(p.banners.filter(b => !/^(NEWBEE|BEGINNER)/i.test(b.id) && b.end - b.open < 400 * 86400).map(b => ({ ...b, start: b.open })))
    const picked = [...bs.now, ...bs.soon.slice(0, 5)]
    const ups = new Map(await Promise.all(picked.map(async b => [b.id, await rateUpFor(b.open).catch(() => null)] as const)))
    const bl = (b: (typeof picked)[number], running: boolean) => {
      const text = bannerUpText(p, b, ups.get(b.id) ?? null)
      return line(b.name, ` _(${BANNER_KIND[b.type] ?? String(b.type).toLowerCase()})_`, b.open, b.end, running) + (text ? `\n↳ ${clip(text.replace(/\n/g, ' · '), 300)}` : '')
    }
    e.addFields(
      field(
        'Headhunting now',
        bs.now.map(b => bl(b, true)),
        'No records on file.',
      ),
      field(
        'Headhunting coming up',
        bs.soon.slice(0, 5).map(b => bl(b, false)),
        'No announcements on file yet.',
      ),
    )
  }
  e.setFooter({ text: `${FOOTER} · Dates from the game data (EN); operators from the Arknights wiki` })
  await i.editReply({ embeds: [e] })
}

/** The rate-up line of a banner: 6★ and 5★ apart, from the wiki's banner list (`wikiUp`) or the game data. */
export function bannerUpText(p: Plus, b: Plus['banners'][number], wikiUp: string | null): string | null {
  const names = (ids?: string[]) =>
    (ids ?? [])
      .map(id => p.chars[id]?.name)
      .filter(Boolean)
      .join(', ')
  const game = b.up6?.length || b.up5?.length ? `Rate-up: ${names(b.up6)}${b.up5?.length ? ` · 5★: ${names(b.up5)}` : ''}` : null
  let text = /^(CLASSIC|CLASSIC_DOUBLE)$/.test(b.type) && game ? game : (wikiUp ?? game)
  // The wiki lists 6★ and 5★ rate-ups together; split them by rarity, and add the game data's 5★ when missing.
  if (text) {
    const rarityOf = new Map(Object.values(p.chars).map(c => [normName(c.name), c.rarity]))
    text = text.replace(/(Rate-up|Secondary): ([^\n·]+)/g, (all, label: string, list: string) => {
      const ns = list
        .split(',')
        .map(x => x.trim())
        .filter(Boolean)
      const six = ns.filter(n => rarityOf.get(normName(n)) !== 5)
      const five = ns.filter(n => rarityOf.get(normName(n)) === 5)
      return five.length && six.length ? `${label}: ${six.join(', ')} · 5★: ${five.join(', ')}` : five.length ? `${label} 5★: ${five.join(', ')}` : all
    })
    if (!/5★/.test(text) && b.up5?.length) text += ` · 5★: ${names(b.up5)}`
  }
  return text
}
