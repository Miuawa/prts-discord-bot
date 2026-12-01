// Part of src/arkplus.ts (split 2026-12-01): announce.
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
import { type Plus, ensurePlus, plus } from './data.ts'
import { log } from './definitions.ts'
import { wikiApi } from './enemy.ts'
import { BANNER_KIND, POOL_BANNERS, bannerArt, bannerUpText, eventOperators, wikiBannerAt, wikiSearchTitle, wikiText } from './events.ts'

// ───────────────────────── announcements ─────────────────────────
// In the channels picked with /events announce (see announce.ts), posts when an event or headhunting banner starts and
// again about a day before it ends. Posted ids are remembered in cache/announced.json, and
// on the very first run everything already running counts as announced (no backlog spam).
// These posts are rare, so each one is a full card: dates, what the event or banner offers,
// its picture and a link to the wiki.
export const ANNOUNCED_FILE = join(CACHE_DIR, 'announced.json')
export type BulletinItem = { key: string; kind: 'event' | 'banner'; id: string; name: string; type: string; start: number; end: number }
export const EVENT_TYPE: Record<string, string> = {
  sidestory: 'Side Story',
  storycollection: 'Story Collection',
  'story collection': 'Story Collection',
  mini: 'Story Collection',
  rerun: 'Rerun',
  special: 'Special event',
  'contingency contract': 'Contingency Contract',
  cc: 'Contingency Contract',
  'integrated strategies': 'Integrated Strategies',
  is: 'Integrated Strategies',
  'reclamation algorithm': 'Reclamation Algorithm',
  login: 'Login event',
  crossover: 'Crossover event',
}

/** Running and upcoming events and limited banners from the EN game data, as plain lines for the AI's prompt. */
export function scheduleBrief(now = Math.floor(Date.now() / 1000)): string {
  ensurePlus()
  if (!plus) return ''
  const p = plus
  const day = (t: number) => `${new Date(t * 1000).toISOString().slice(0, 16).replace('T', ' ')} UTC`
  const items = bulletinItems(p)
    .filter(x => x.end > now)
    .sort((a, b) => a.start - b.start)
  const lines = items.map(x => {
    const b = x.kind === 'banner' ? p.banners.find(y => y.id === x.id) : undefined
    const up = (b?.up6 ?? []).map(id => p.chars[id]?.name).filter(Boolean)
    const what = x.kind === 'event' ? `Event: ${x.name}` : `Headhunting (${BANNER_KIND[x.type] ?? 'banner'}): ${x.name}${up.length ? `, 6★ rate-up ${up.join(', ')}` : ''}`
    return `- ${what} · ${x.start <= now ? 'running now' : `starts ${day(x.start)}`} · ends ${day(x.end)}`
  })
  if (!items.some(x => x.kind === 'event' && x.start > now))
    lines.push('- No upcoming event is in the EN game data yet (it is added shortly before each event starts), so the next event is not known from the records.')
  return lines.join('\n')
}

export function bulletinItems(p: Plus): BulletinItem[] {
  return [
    ...p.events.map(e => ({ key: `ev:${e.id}`, kind: 'event' as const, id: e.id, name: e.name, type: e.type, start: e.start, end: e.end })),
    ...p.banners
      .filter(b => BANNER_KIND[b.type] && b.type !== 'NORMAL' && b.end - b.open < 60 * 24 * 3600)
      .map(b => ({ key: `hh:${b.id}`, kind: 'banner' as const, id: b.id, name: b.name, type: b.type, start: b.open, end: b.end })),
  ]
}

/** The event's wiki page: picture (EN banner), type, crossover partner and official intro. */
export const evPageCache = new Map<string, { at: number; v: { title: string; image: string | null; type: string | null; intro: string | null } | null }>()
export async function eventPage(name: string) {
  const hit = evPageCache.get(name)
  if (hit && Date.now() - hit.at < 6 * 3600_000) return hit.v
  const base = name.replace(/\s*[-–:]?\s*Rerun$/i, '').trim()
  let title = base
  let w = await wikiText(base)
  if (!w) {
    const t = await wikiSearchTitle(base)
    if (t) {
      title = t
      w = await wikiText(t)
    }
  }
  let v: { title: string; image: string | null; type: string | null; intro: string | null } | null = null
  if (w) {
    const box = /\{\{Event infobox([\s\S]*?)\n\}\}|\{\{Event infobox([\s\S]*?)\}\}\n/.exec(w)?.[0] ?? ''
    const field = (k: string) => new RegExp(`\\|\\s*${k}\\s*=([\\s\\S]*?)(?=\\n\\||\\}\\}\\s*$)`).exec(box)?.[1]?.trim() ?? ''
    // image = "EN X banner.png:EN; CN X banner.png:CN" (or one plain file name)
    const imgs = field('image')
      .split(';')
      .map(x => x.trim())
      .filter(Boolean)
    const en = imgs.find(x => /:EN$/.test(x)) ?? imgs[0]
    const file = en?.replace(/:(EN|CN|JP|KR|TW)$/, '').trim() || null
    let image: string | null = null
    if (file) {
      const info = await wikiApi({ action: 'query', titles: `File:${file}`, prop: 'imageinfo', iiprop: 'url' }).catch(() => null)
      image = Object.values<any>(info?.query?.pages ?? {})[0]?.imageinfo?.[0]?.url ?? null
    }
    const t = field('type').toLowerCase()
    const cross = /true|yes/i.test(field('crossover'))
    const type = (EVENT_TYPE[t] ?? (t ? t[0].toUpperCase() + t.slice(1) : null)) + (cross && t !== 'crossover' ? ' · Crossover' : '')
    const introRaw = /\{\{Intro\|([\s\S]*?)(?:<ref|\}\}\n)/.exec(w)?.[1] ?? ''
    const intro = introRaw
      ? clip(
          introRaw
            .replace(/<br\s*\/?>/g, ' ')
            .replace(/&mdash;/g, '—')
            .replace(/\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/g, '$1')
            .replace(/\[https?:\/\/\S+ ([^\]]*)\]/g, '$1')
            .replace(/'''?|<[^>]+>/g, '')
            .replace(/\s+/g, ' ')
            .trim(),
          300,
        )
      : null
    v = { title, image, type: type === 'null' ? null : type, intro }
  }
  evPageCache.set(name, { at: Date.now(), v })
  return v
}

/** One bulletin card per event or banner. phase 'start': it has begun; 'end': it ends within a day. */
/** One bulletin card (a list, so a bulletin can carry more embeds later). */
export async function bulletinCard(p: Plus, x: BulletinItem, phase: 'start' | 'end'): Promise<EmbedBuilder[]> {
  const byName = new Map(Object.values(p.chars).map(c => [normName(c.name), c]))
  const idOf = new Map(Object.entries(p.chars).map(([id, c]) => [normName(c.name), id]))
  const period = `<t:${x.start}:f> → <t:${x.end}:f>`
  const remaining = phase === 'end' ? `Ends <t:${x.end}:R>. Final call.` : `Ends <t:${x.end}:R>.`
  const e = new EmbedBuilder().setColor(phase === 'end' ? COLOR.warn : COLOR.info)
  // Styled like the game's own notices: a header per kind and a terminal status line on top.
  const kind = x.kind === 'event' ? 'Operation' : 'Recruitment'
  e.setAuthor({ name: phase === 'end' ? `PRTS · RIIC Alert · ${kind}` : `PRTS · ${kind} Notice` })
  const status = (label: string, text: string) => `\`▌${label} │ ${text}\``
  let face: string | undefined
  if (x.kind === 'event') {
    const [page, ops] = await Promise.all([eventPage(x.name).catch(() => null), eventOperators(x.name).catch(() => [] as string[])])
    const free = ops.filter(n => byName.get(normName(n))?.obtain === 'Event Reward')
    const rest = ops.filter(n => !free.includes(n))
    e.setTitle(phase === 'start' ? `Event commenced: ${clip(x.name, 200)}` : `Event ending soon: ${clip(x.name, 200)}`)
      .setURL(wikiUrl(page?.title ?? x.name))
      .setDescription(
        [
          phase === 'start'
            ? `${status('NOTICE', 'OPERATION DEPLOYED')}\nA new operation is now available. Real-time logging activated.`
            : `${status('ALERT', 'OPERATION CLOSING')}\nThis operation closes within 24 hours. Doctor, please collect your rewards and spend your event currency before the deadline.`,
          page?.intro ? `\n> ${page.intro}` : '',
        ]
          .filter(Boolean)
          .join('\n'),
      )
      .addFields(
        { name: 'Type', value: page?.type ?? (/rerun/i.test(x.name) ? 'Rerun' : 'Event'), inline: true },
        { name: 'Period', value: period, inline: true },
        { name: 'Status', value: remaining, inline: true },
      )
    if (free.length) e.addFields({ name: free.length > 1 ? 'Free operators' : 'Free operator', value: clip(free.join(', '), 1024) })
    if (rest.length) e.addFields({ name: 'Featured operators', value: clip(rest.join(', '), 1024) })
    if (page?.image) e.setImage(page.image)
    // The picture in the corner: the highest-rarity operator the event features.
    face = [...ops].sort((a, b) => (byName.get(normName(b))?.rarity ?? 0) - (byName.get(normName(a))?.rarity ?? 0))[0]
  } else {
    const b = p.banners.find(y => y.id === x.id)!
    const wb = await wikiBannerAt(b.open).catch(() => null)
    const up = bannerUpText(p, b, wb ? wb.text.replace(/^[^\n]*\n(?=(Rate-up|Choose|Pool|Secondary))/, '') : null)
    e.setTitle(phase === 'start' ? `Headhunting commenced: ${clip(x.name, 200)}` : `Headhunting ending soon: ${clip(x.name, 200)}`)
      // The #id keeps each banner's URL its own, so Discord never merges two cards' pictures.
      .setURL(`${wikiUrl(`Headhunting/Banners/${new Date(b.open * 1000).getUTCFullYear()}`)}#${encodeURIComponent(b.id)}`)
      .setDescription(
        phase === 'start'
          ? `${status('NOTICE', 'HEADHUNTING OPEN')}\nNew recruitment opportunities are available.`
          : `${status('ALERT', 'HEADHUNTING CLOSING')}\nThis headhunting banner closes within 24 hours.`,
      )
      .addFields({ name: 'Banner', value: BANNER_KIND[b.type] ?? 'Headhunting', inline: true }, { name: 'Period', value: period, inline: true }, { name: 'Status', value: remaining, inline: true })
    // "Rate-up: A, B · 5★: C" → one field each.
    const six: string[] = []
    for (const part of (up ?? '').split(/\n| · (?=5★)/)) {
      const m = /^([^:]+):\s*(.+)$/.exec(part.trim())
      if (!m) continue
      e.addFields({ name: m[1].replace(/^Rate-up$/, '6★ rate-up').replace(/^5★$/, '5★ rate-up'), value: clip(m[2], 1024) })
      if (m[1] === 'Rate-up')
        six.push(
          ...m[2]
            .split(',')
            .map(n => n.trim())
            .filter(n => idOf.has(normName(n))),
        )
    }
    // The banner art below. A limited or collaboration banner with a single new 6★ also gets
    // that operator in the corner (like event cards); standard and kernel banners only get the art.
    const art = await bannerArt(wb).catch(() => null)
    if (art) e.setImage(art)
    if (!POOL_BANNERS.has(b.type) && six.length === 1) face = six[0]
  }
  const faceId = face ? idOf.get(normName(face)) : undefined
  if (faceId) e.setThumbnail(avatarUrl(faceId))
  e.setFooter({ text: `${FOOTER} · Dates from the game data (EN), details from the Arknights wiki · /events schedule for the full list` })
  return [e]
}

/** Bulletins packed into messages of at most 10 embeds, never splitting one bulletin. */
export function packBulletins(groups: EmbedBuilder[][]): EmbedBuilder[][] {
  const out: EmbedBuilder[][] = []
  for (const g of groups) {
    const last = out[out.length - 1]
    if (last && last.length + g.length <= 10) last.push(...g)
    else out.push([...g])
  }
  return out
}

export function startAnnouncements(client: Client): void {
  let seen: Record<string, number> | null = null
  try {
    seen = JSON.parse(readFileSync(ANNOUNCED_FILE, 'utf8'))
  } catch {}
  const tick = async () => {
    ensurePlus()
    if (!plus) return
    const p = plus
    const now = Math.floor(Date.now() / 1000)
    const first = seen === null
    seen ??= {}
    const due: [BulletinItem, 'start' | 'end'][] = []
    for (const x of bulletinItems(p)) {
      if (x.end <= now) continue
      if (x.start <= now && !seen[`${x.key}:start`]) {
        seen[`${x.key}:start`] = now
        if (!first) due.push([x, 'start'])
      }
      if (x.end - now < 26 * 3600 && x.start <= now && !seen[`${x.key}:end`]) {
        seen[`${x.key}:end`] = now
        // An item that starts and ends inside the same day gets one card, not two.
        if (!first && !due.some(([y]) => y.key === x.key)) due.push([x, 'end'])
      }
    }
    for (const k of Object.keys(seen)) if (now - seen[k] > 120 * 24 * 3600) delete seen[k]
    mkdirSync(CACHE_DIR, { recursive: true })
    writeFileSync(ANNOUNCED_FILE, JSON.stringify(seen))
    if (!due.length) return
    const cards = await Promise.all(due.map(([x, ph]) => bulletinCard(p, x, ph)))
    for (const msg of packBulletins(cards)) await announce(client, msg)
  }
  setTimeout(() => void tick().catch(e => log(`announcements: ${e}`)), 90_000).unref()
  setInterval(() => void tick().catch(e => log(`announcements: ${e}`)), 15 * 60_000).unref()
}

/** What the next bulletins look like: cards for everything running now (for /events announce preview). */
export async function bulletinPreview(): Promise<EmbedBuilder[][]> {
  ensurePlus()
  if (!plus) return []
  const p = plus
  const now = Math.floor(Date.now() / 1000)
  const running = bulletinItems(p)
    .filter(x => x.start <= now && x.end > now)
    .sort((a, b) => a.end - b.end)
    .slice(0, 4)
  return Promise.all(running.map(x => bulletinCard(p, x, x.end - now < 26 * 3600 ? 'end' : 'start')))
}
