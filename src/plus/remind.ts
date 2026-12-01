// Part of src/arkplus.ts (split 2026-12-01): remind.
import { terminalFor } from '../style.ts'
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
import { embed } from './data.ts'
import { REMIND_FILE, log } from './definitions.ts'

// ───────────────────────── /remind ─────────────────────────
export type Reminder = { id: number; userId: string; channelId?: string; at: number; text: string }
export type RemindStore = { next: number; items: Reminder[] }
export function loadReminders(): RemindStore {
  try {
    return JSON.parse(readFileSync(REMIND_FILE, 'utf8'))
  } catch {
    return { next: 1, items: [] }
  }
}
export function saveReminders(s: RemindStore): void {
  try {
    mkdirSync(CACHE_DIR, { recursive: true })
    writeFileSync(REMIND_FILE, JSON.stringify(s))
  } catch {}
}
export const UNITS: Record<string, number> = {
  s: 1,
  sec: 1,
  secs: 1,
  second: 1,
  seconds: 1,
  m: 60,
  min: 60,
  mins: 60,
  minute: 60,
  minutes: 60,
  h: 3600,
  hr: 3600,
  hrs: 3600,
  hour: 3600,
  hours: 3600,
  d: 86400,
  day: 86400,
  days: 86400,
  w: 604800,
  week: 604800,
  weeks: 604800,
}
/** "1h30m", "2 days", "90 minutes" → seconds, or null. */
export function parseDuration(text: string): number | null {
  const t = text.toLowerCase().trim()
  const re = /(\d+(?:\.\d+)?)\s*([a-z]+)/g
  if (t.replace(re, '').replace(/[\s,]|and/g, '')) return null
  let total = 0,
    m: RegExpExecArray | null
  while ((m = re.exec(t))) {
    const u = UNITS[m[2]]
    if (!u) return null
    total += parseFloat(m[1]) * u
  }
  return total >= 10 ? Math.round(total) : null
}
export async function cmdRemind(i: ChatInputCommandInteraction) {
  const sub = i.options.getSubcommand()
  const store = loadReminders()
  const mine = store.items.filter(r => r.userId === i.user.id).sort((a, b) => a.at - b.at)
  if (sub === 'add') {
    const secs = parseDuration(i.options.getString('in', true))
    if (!secs) {
      await i.reply({
        embeds: [embed('Request declined').setColor(COLOR.warn).setDescription('Unable to read that time. Please use a form such as `30m`, `2h` or `1d12h` (10 seconds at least).')],
        flags: MessageFlags.Ephemeral,
      })
      return
    }
    if (secs > 60 * 86400) {
      await i.reply({
        embeds: [embed('Request declined').setColor(COLOR.warn).setDescription('Reminders can be scheduled up to 60 days ahead. I apologize for the limitation.')],
        flags: MessageFlags.Ephemeral,
      })
      return
    }
    if (mine.length >= 25) {
      await i.reply({
        embeds: [embed('Request declined').setColor(COLOR.warn).setDescription('Storage limit reached: 25 pending reminders. Please cancel one with `/remind cancel`.')],
        flags: MessageFlags.Ephemeral,
      })
      return
    }
    // Numbers are reused: the lowest one not taken by a pending reminder, so they start again from 1 when none are pending.
    const used = new Set(store.items.map(x => x.id))
    let id = 1
    while (used.has(id)) id++
    const r: Reminder = { id, userId: i.user.id, channelId: i.channelId ?? undefined, at: Date.now() + secs * 1000, text: i.options.getString('message', true) }
    store.items.push(r)
    saveReminders(store)
    await i.reply({
      embeds: [
        embed('Reminder registered')
          .setDescription(`Understood. I will remind you <t:${Math.floor(r.at / 1000)}:R>, at <t:${Math.floor(r.at / 1000)}:f>.\n> ${clip(r.text, 300)}`)
          .setFooter({ text: `${FOOTER} · Reminder #${r.id} · cancel with /remind cancel id:${r.id}` }),
      ],
      flags: MessageFlags.Ephemeral,
    })
    return
  }
  if (sub === 'list') {
    // A task queue, terminal-style: "> task 01  in 2 h 05 min  Collect base production".
    const left = (ms: number) => {
      const m = Math.max(0, Math.round(ms / 60_000))
      const d = Math.floor(m / 1440),
        h = Math.floor((m % 1440) / 60)
      return d ? `${d} d ${h} h` : h ? `${h} h ${String(m % 60).padStart(2, '0')} min` : `${m} min`
    }
    const lines = [...mine]
      .sort((a, b) => a.at - b.at)
      .map(r => `> task ${String(r.id).padStart(2, '0')}  in ${left(r.at - Date.now()).padEnd(12)} ${clip(r.text.replace(/`/g, "'").replace(/\s+/g, ' '), 70)}`)
    await i.reply({
      embeds: [
        embed('Pending reminders').setDescription(
          lines.length && !terminalFor(i.user.id)
            ? `${mine.length} reminder${mine.length > 1 ? 's' : ''} on file.\n\n${[...mine]
                .sort((a, b) => a.at - b.at)
                .map(r => `**#${r.id}** · <t:${Math.floor(r.at / 1000)}:R> · ${clip(r.text, 80)}`)
                .join('\n')}`
            : lines.length
              ? `\`\`\`\n> scheduled tasks: ${lines.length}\n${lines.join('\n')}\n\`\`\`\nNext due <t:${Math.floor(Math.min(...mine.map(r => r.at)) / 1000)}:R>. Cancel one with \`/remind cancel id:\`.`
              : 'No pending reminders on file. Use `/remind add` to schedule one.',
        ),
      ],
      flags: MessageFlags.Ephemeral,
    })
    return
  }
  const id = i.options.getInteger('id', true)
  const r = mine.find(x => x.id === id)
  if (!r) {
    await i.reply({
      embeds: [embed('Request declined').setColor(COLOR.warn).setDescription(`No pending reminder #${id} on file under your name. Please check \`/remind list\`.`)],
      flags: MessageFlags.Ephemeral,
    })
    return
  }
  store.items = store.items.filter(x => x !== r)
  saveReminders(store)
  await i.reply({ embeds: [embed('Reminder cancelled').setDescription(`Understood. Reminder #${id} has been deleted.\n> ${clip(r.text, 300)}`)], flags: MessageFlags.Ephemeral })
}

/** Delivers due reminders: in the channel where they were set, or by DM when that fails. */
export function startReminders(client: Client): void {
  const tick = async () => {
    const store = loadReminders()
    const due = store.items.filter(r => r.at <= Date.now())
    if (!due.length) return
    store.items = store.items.filter(r => r.at > Date.now())
    saveReminders(store)
    for (const r of due) {
      const late = Date.now() - r.at > 120_000
      const card = stampEmbeds(
        {
          embeds: [
            embed('Scheduled reminder')
              .setDescription(`> ${clip(r.text, 1500)}${late ? '\n\nDelivered late: the system was offline at the scheduled time. I apologize.' : ''}`)
              .setFooter({ text: `${FOOTER} · Reminder #${r.id}` }),
          ],
        },
        SECTION.remind,
      ) as { embeds: EmbedBuilder[] }
      let sent = false
      if (r.channelId) {
        try {
          const ch = await client.channels.fetch(r.channelId)
          if (ch && 'send' in ch) {
            await ch.send({ content: `<@${r.userId}>`, ...card, allowedMentions: { users: [r.userId] } })
            sent = true
          }
        } catch {}
      }
      if (!sent) {
        try {
          const u = await client.users.fetch(r.userId)
          await u.send(card)
        } catch (err) {
          log(`reminder #${r.id} could not be delivered: ${err}`)
        }
      }
    }
  }
  setInterval(() => void tick().catch(() => {}), 15_000).unref()
  void tick().catch(() => {})
}
