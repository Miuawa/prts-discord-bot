#!/usr/bin/env bun
/**
 * PRTS Discord bot: the always-on half.
 *
 * Owns the Discord connection and answers every instant command (ark.ts,
 * arkplus.ts), music (music.ts) and voice lines (voice.ts) by itself, with no
 * AI needed. AI traffic (/prts, "Ask PRTS", and AI requests from add-on
 * modules) goes to the backend chosen in the settings (src/ai/config.ts):
 * - claude-code: the Claude Code narrator, through a local WebSocket bridge.
 *   server.ts, the MCP server Claude loads, connects to
 *   ws://127.0.0.1:<port>/?key=<bridge.key>.
 * - anthropic / openai-compatible: an API model, called by the bot itself
 *   (src/ai/turns.ts).
 * When nothing can answer, AI requests get a PRTS "offline" notice.
 *
 * Add-on modules (src/modules.ts, modules/<name>/) are loaded from PRTS_MODULES.
 *
 * Start with windows/start-bot.bat on Windows or prts-bot.service on Linux
 * (both restart it after a crash). Only one copy can run: a
 * second one on the same computer finds the bridge port taken and exits with
 * code 3; one on another device finds the terminal registry in Discord
 * taken (src/instance.ts) and asks, or exits with code 4.
 * Access control (pairing, allowlists) lives in
 * ~/.claude/channels/discord/access.json, managed by /discord:access.
 */

// Must stay the first import: it loads .env files before the other modules read process.env.
import { ENV_FILE, REPO_ENV_FILE } from './env.ts'
// Second: hide the token, the bridge key and API keys from every log line.
import { installLogRedaction, addSecretsFromEnv, addSecret } from './redact.ts'
installLogRedaction()
addSecretsFromEnv()
import {
  EmbedBuilder,
  Client,
  GatewayIntentBits,
  Partials,
  ChannelType,
  MessageFlags,
  ButtonBuilder,
  ButtonStyle,
  ActionRowBuilder,
  Routes,
  ActivityType,
  PermissionFlagsBits,
  type Message,
  type Attachment,
  type Interaction,
  type ChatInputCommandInteraction,
  type MessageContextMenuCommandInteraction,
} from 'discord.js'
import { randomBytes } from 'crypto'
import { MUSIC_COMMAND, handleMusic, handleMusicButton, handleMusicSelect, handleMusicAutocomplete } from './music.ts'
import { COLOR, FRAME_CHARS, SECTION, brand, frameChunks, terminalReplies } from './theme.ts'
import { ephFlag } from './common.ts'
import { visit } from './visits.ts'
import { handlePageButton } from './pages.ts'
import { ARK_COMMANDS, ARK_COMMAND_NAMES, handleArk, handleArkAutocomplete, handleArkButton, handleArkSelect, registerHelp, startStoryRefresh } from './ark.ts'
import { PRTS_LOGO, emblemFiles, prefetchWikiImages, syncEmoji, registerItemEmoji } from './art.ts'
import * as arkPlusData from './plus/data.ts'
import { ARKPLUS_COMMANDS, ARKPLUS_NAMES, handleArkPlus, handleArkPlusAutocomplete, handleArkPlusButton, scheduleBrief, startAnnouncements, startReminders } from './arkplus.ts'
import { readAiConfig, aiAvailable, describeBackend, type AiConfig, type ApiBackend } from './ai/config.ts'
import { handleApiTurn, recordUser, recordAssistant, type TurnHooks } from './ai/turns.ts'
import { probe } from './ai/providers.ts'
import { NarratorFailover } from './ai/failover.ts'
import { chainFor, planTurn, RouteHealth, type Route } from './ai/routes.ts'
import { CHAT_HOOKS, setCharacterLookup, setScheduleLookup } from './ai/chat.ts'
import { imageRefs, type ImageRef } from './ai/images.ts'
import { loadModules, setModuleAdminCheck, type PrtsModule, type AiRequest } from './modules.ts'
import { Clearance, mergeLegacyFile, setClearance, refusal, musicFeature, moduleFeature, type Feature } from './clearance.ts'
import { CLEARANCE_COMMAND, handleClearance } from './clearance-command.ts'
import { PREFERENCES_COMMAND, handlePreferences } from './codename-command.ts'
import { codenames } from './names.ts'
import { errorText, sysText, terminalFor } from './style.ts'
import {
  ARCHIVE_COMMAND,
  LOG_COMMAND,
  LOG_SESSION_COMMAND,
  handleArchive,
  handleArchiveAutocomplete,
  handleArchiveSelect,
  handleLog,
  handleLogSession,
  recordCommandForLog,
  recordEditForLog,
  recordForLog,
} from './archive.ts'
import { InboxCleaner, readCleanup } from './inbox.ts'
import { cleanLogs } from './logs.ts'
import { claimInstance, readMode, restApi, thisCopy, isInteractionCallback, ALREADY_ACKNOWLEDGED, EXIT_OTHER_COPY, type Guard } from './instance.ts'
import { readFileSync, writeFileSync, mkdirSync, readdirSync, rmSync, statSync, renameSync, realpathSync, existsSync } from 'fs'
import { homedir } from 'os'
import { execFile } from 'child_process'
import { join, sep } from 'path'

import { ACCESS_FILE, APPROVED_DIR, BOOT_ACCESS, STATE_DIR, STATIC, defaultAccess, loadAccess, pruneExpired, saveAccess, type Access, type GroupPolicy, type PendingEntry } from './access.ts'
import { chunk, contextBefore, makeFrameSheet, safeAttName } from './media.ts'
import { narratorStartedAt } from './narrator-process.ts'

const TOKEN = process.env.DISCORD_BOT_TOKEN

// --help prints the usage. --dry-run loads every module and builds the slash
// command list, then exits without a token, without the bridge and without
// logging in to Discord (useful for CI and for checking a new setup).
const DRY_RUN = process.argv.includes('--dry-run')
if (process.argv.includes('--help') || process.argv.includes('-h')) {
  process.stdout.write(
    'PRTS Discord bot\n\n' +
      'Usage: bun bot.ts [--takeover | --dry-run | --help]\n\n' +
      '  (no flag)   connect to Discord and open the Claude bridge on 127.0.0.1\n' +
      '  --takeover  if PRTS is running on another device, stop it there and run here\n' +
      '  --dry-run   load all modules, list the slash commands, exit (no token needed)\n' +
      '              (add --json for the full list with options, as JSON)\n' +
      '  --help      show this text\n\n' +
      `Settings: environment, then ${REPO_ENV_FILE}, then ${ENV_FILE}.\n` +
      'See .env.example and README.md for every setting.\n',
  )
  process.exit(0)
}

if (!TOKEN && !DRY_RUN) {
  process.stderr.write(`prts bot: DISCORD_BOT_TOKEN required\n` + `  set it in ${REPO_ENV_FILE} or ${ENV_FILE}\n` + `  format: DISCORD_BOT_TOKEN=MTIz...\n`)
  process.exit(1)
}
const INBOX_DIR = join(STATE_DIR, 'inbox')
// Clean-up (PRTS Control's Clean-up row, cache/cleanup.json, or .env; see src/inbox.ts):
// attachments go a while after the chat was answered (Claude or local model) and by age,
// old saved chats and oversized files in logs/ go too. Settings are read again every run.
const inbox = new InboxCleaner(INBOX_DIR, { log: s => process.stderr.write(`prts ${s}\n`) })
function cleanUp(): void {
  inbox.sweep()
  const r = cleanLogs(join(import.meta.dir, '..', 'logs'))
  if (r.chats || r.trimmed.length) process.stderr.write(`prts logs: removed ${r.chats} old chat log(s)${r.trimmed.length ? `, trimmed ${r.trimmed.join(', ')}` : ''}\n`)
  setTimeout(cleanUp, readCleanup().sweepMinutes * 60_000).unref()
}
cleanUp()

// Who answers /prts (PRTS_* settings), and the enabled add-on modules.
const CORE_AI = readAiConfig('PRTS')
const MODULES = await loadModules()
const moduleByName = new Map(MODULES.map(m => [m.name, m]))
const moduleByCommand = new Map<string, PrtsModule>()
for (const m of MODULES) for (const c of (m.commands ?? []) as { name: string }[]) moduleByCommand.set(c.name, m)
for (const m of MODULES) if (m.help?.length) registerHelp(m.help)
const aiFor = (m?: PrtsModule): AiConfig => m?.ai ?? CORE_AI
const hooksFor = (m?: PrtsModule): TurnHooks => (m?.turns ? { key: m.name, ...m.turns } : CHAT_HOOKS)
// /prts on an API model addresses players by their character, from the first module that knows them.
setScheduleLookup(() => scheduleBrief())
setCharacterLookup((u, id) => {
  // A /preferences codename first, then the bot owner (clearance 9, titled Hierda), then the roleplay kit's player table.
  const named = id ? codenames.lookup(undefined, id) : undefined
  if (named) return named
  if (id && clearanceStore.isOwner(id)) return 'Hierda'
  const listed = codenames.lookup(u, undefined)
  if (listed) return listed
  for (const m of MODULES) {
    const c = m.characterOf?.(u)
    if (c) return c
  }
})
/** The module that owns a channel (threads count as their parent), and its state. */
function channelOwner(channelId: string): { mod: PrtsModule; state: 'active' | 'paused' } | null {
  for (const mod of MODULES) {
    const state = mod.channelState?.(channelId)
    if (state) return { mod, state }
  }
  return null
}

// Last-resort safety net — without these the process dies silently on any
// unhandled promise rejection. With them it logs and keeps serving tools.
process.on('unhandledRejection', err => {
  process.stderr.write(`prts bot: unhandled rejection: ${err}\n`)
})
process.on('uncaughtException', err => {
  process.stderr.write(`prts bot: uncaught exception: ${err}\n`)
})

// Permission-reply spec from anthropics/claude-cli-internal
// src/services/mcp/channelPermissions.ts — inlined (no CC repo dep).
// 5 lowercase letters a-z minus 'l'. Case-insensitive for phone autocorrect.
// Strict: no bare yes/no (conversational), no prefix/suffix chatter.
const PERMISSION_REPLY_RE = /^\s*(y|yes|n|no)\s+([a-km-z]{5})\s*$/i

const client = new Client({
  intents: [GatewayIntentBits.DirectMessages, GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent, GatewayIntentBits.GuildVoiceStates],
  // DMs arrive as partial channels — messageCreate never fires without this.
  partials: [Partials.Channel],
  // Never let a reply ping @everyone, @here or a role, whatever text it echoes (AI answers, reminders, roll
  // reasons). Users can still be mentioned; a send that needs more must say so itself.
  allowedMentions: { parse: ['users'], repliedUser: false },
})

const MAX_CHUNK_LIMIT = 2000
const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024

// reply's files param takes any path. .env is ~60 bytes and ships as an
// upload. Claude can already Read+paste file contents, so this isn't a new
// exfil channel for arbitrary paths — but the server's own state is the one
// thing Claude has no reason to ever send.
function assertSendable(f: string): void {
  let real, stateReal: string
  try {
    real = realpathSync(f)
    stateReal = realpathSync(STATE_DIR)
  } catch {
    return
  } // statSync will fail properly; or STATE_DIR absent → nothing to leak
  const inbox = join(stateReal, 'inbox')
  if (real.startsWith(stateReal + sep) && !real.startsWith(inbox + sep)) {
    throw new Error(`refusing to send channel state: ${f}`)
  }
  // The repo's .env may hold the token too.
  try {
    if (real === realpathSync(REPO_ENV_FILE)) throw new Error(`refusing to send settings file: ${f}`)
  } catch (e) {
    if (e instanceof Error && e.message.startsWith('refusing')) throw e
  }
}

// Security clearance (src/clearance.ts): levels on top of access.json. Paired users
// (allowFrom) are level 3, everyone else level 1, the bot owner 8.
// The records live in access.json under "clearance". An old separate clearance.json is
// merged in once at start-up (with .bak copies of both). If that cannot be done (static
// mode, or a broken file), the old file keeps being used, so nobody's level changes.
const LEGACY_CLEARANCE = join(STATE_DIR, 'clearance.json')
// Never in a dry run: that must not change the live bot's files.
if (!STATIC && !DRY_RUN)
  try {
    const r = mergeLegacyFile(ACCESS_FILE, LEGACY_CLEARANCE)
    if (r !== 'nothing to merge') process.stderr.write(`prts clearance: ${r}\n`)
  } catch (e) {
    process.stderr.write(`prts clearance: could not merge clearance.json into access.json (${e}); still using clearance.json\n`)
  }
const useLegacyClearance = existsSync(LEGACY_CLEARANCE) && loadAccess().clearance === undefined
const clearanceStore = new Clearance({
  file: useLegacyClearance ? LEGACY_CLEARANCE : ACCESS_FILE,
  ...(useLegacyClearance ? {} : { key: 'clearance' }),
  log: join(import.meta.dir, '..', 'logs', 'clearance.log'),
  allowFrom: () => loadAccess().allowFrom,
  rpOwners: (process.env.RP_OWNER_IDS ?? '')
    .split(',')
    .map(s => s.trim())
    .filter(Boolean),
  deputy: process.env.PRTS_OWNER_ID?.trim() || undefined,
  readOnly: STATIC,
})
setClearance(clearanceStore)
setModuleAdminCheck(id => clearanceStore.check(id, 'module.admin', { consume: false }).ok)
/** Has this user at least the level a function needs (no cooldown counted)? */
const cleared = (id: string, f: Feature) => {
  const lv = clearanceStore.levelOf(id).level
  return lv > 0 && lv >= clearanceStore.required(f)
}

type GateResult =
  | { action: 'deliver'; access: Access; mod?: PrtsModule }
  | { action: 'drop' }
  | { action: 'pair'; code: string; isResend: boolean }
  /** Answer once with this refusal (insufficient clearance or a cooldown), then ignore. */
  | { action: 'refuse'; text: string; key: string }

// Track message IDs we recently sent, so reply-to-bot in guild channels
// counts as a mention without needing fetchReference().
const recentSentIds = new Set<string>()
const RECENT_SENT_CAP = 200

const dmChannelUsers = new Map<string, string>()

// Open slash-command conversations, keyed by the chat_id we hand Claude
// ("slash:<interaction id>"). Discord lets us post through an interaction
// for 15 minutes after it was created; after that the token is dead.
type SlashChat = {
  interaction: ChatInputCommandInteraction | MessageContextMenuCommandInteraction
  ephemeral: boolean
  answered: boolean // false until the "thinking…" placeholder is replaced
  noticed?: boolean // the slow-response notice has been shown
  expiresAt: number
  api?: boolean // answered by an API model rather than the Claude Code narrator
  framed?: boolean // a PRTS-persona chat (/prts, "Ask PRTS"): replies get the terminal header and footer
}

const SLASH_PREFIX = 'slash:'
const SLASH_TTL_MS = 15 * 60 * 1000
const slashChats = new Map<string, SlashChat>()

function getSlashChat(chatId: string): SlashChat {
  const s = slashChats.get(chatId)
  if (!s) throw new Error(`slash-command chat ${chatId} is unknown (the session may have restarted)`)
  if (Date.now() > s.expiresAt) {
    slashChats.delete(chatId)
    throw new Error(`slash-command chat ${chatId} expired: Discord only allows replies for 15 minutes after a command`)
  }
  return s
}

// A chat Claude never answered would show "thinking…" forever, so replace
// the placeholder with a notice while the token still works.
const unansweredText = (id: string) =>
  errorText(
    id,
    'response timeout. the narrative core did not answer within 15 minutes.',
    'Response timeout. The narrative core did not answer within the 15-minute window.',
    'Please send the request again.',
  )

// Early notice: if Claude is unreachable (session closed, usage limit hit),
// the user learns that after 2 minutes instead of waiting 15. The notice
// replaces the placeholder; a real answer still replaces the notice.
const SLOW_NOTICE_MS = 2 * 60 * 1000
const SLOW_TEXT =
  '[PRTS] Processing is taking longer than expected.\n' +
  'The narrative core may be busy or temporarily offline (for example, its usage limit has been reached). ' +
  'If an answer arrives, it will replace this notice. Otherwise, please try again later. I apologize for the inconvenience.'

// The same notice when an API model (for example a local one) is still working.
const SLOW_API_TEXT =
  '[PRTS] Processing is taking longer than expected.\n' +
  'The language model is still working on it (images and long scenes take longer on a local model). ' +
  'If an answer arrives, it will replace this notice. I apologize for the inconvenience.'

/** The placeholder shown while PRTS works on an answer: the logo and one canon-style status line. */
function loadingCard(): EmbedBuilder {
  return new EmbedBuilder().setColor(COLOR.info).setAuthor({ name: 'PRTS · Processing', iconURL: PRTS_LOGO }).setDescription('Request received. Accessing records......')
}

function pruneSlashChats(): void {
  const now = Date.now()
  for (const [id, s] of slashChats) {
    if (!s.answered && !s.noticed && now >= s.expiresAt - SLASH_TTL_MS + 30_000 + SLOW_NOTICE_MS) {
      s.noticed = true
      void s.interaction.editReply({ content: s.api ? SLOW_API_TEXT : SLOW_TEXT, embeds: [] }).catch(() => {})
    }
    if (now <= s.expiresAt) continue
    if (!s.answered) void s.interaction.editReply({ content: unansweredText(s.interaction.user.id), embeds: [] }).catch(() => {})
    slashChats.delete(id)
  }
  // Reply times are only needed for a day (one entry per chat would otherwise pile up).
  for (const [id, at] of lastReplyAt) if (now - at > 86_400_000) lastReplyAt.delete(id)
}
setInterval(pruneSlashChats, 60_000).unref()

function noteSent(id: string): void {
  recentSentIds.add(id)
  if (recentSentIds.size > RECENT_SENT_CAP) {
    // Sets iterate in insertion order — this drops the oldest.
    const first = recentSentIds.values().next().value
    if (first) recentSentIds.delete(first)
  }
}

// Channels that are not opted in but where a listed user just replied to PRTS: id -> allowed until.
const repliedChannels = new Map<string, number>()

async function gate(msg: Message): Promise<GateResult> {
  const access = loadAccess()
  const pruned = pruneExpired(access)
  if (pruned) saveAccess(access)

  if (access.dmPolicy === 'disabled') return { action: 'drop' }

  const senderId = msg.author.id
  const isDM = msg.channel.type === ChannelType.DM
  const who = clearanceStore.levelOf(senderId)
  // The block list: ignored everywhere, without an answer.
  if (who.level <= 0) return { action: 'drop' }
  // A chat message that reaches the AI counts against the AI cooldown.
  const deliver = (f: Feature, mod?: PrtsModule): GateResult => {
    const c = clearanceStore.check(senderId, f)
    if (c.ok) return { action: 'deliver', access, ...(mod ? { mod } : {}) }
    return { action: 'refuse', text: refusal(c), key: `${senderId}:${c.reason}` }
  }

  if (isDM) {
    if (cleared(senderId, 'ai')) return deliver('ai')
    // Someone whose clearance was set with /clearance (or who is below the AI level for another
    // reason than not being paired yet) gets the refusal, not a pairing code.
    if (who.source !== 'default' || access.dmPolicy === 'allowlist') {
      const c = clearanceStore.check(senderId, 'ai', { consume: false })
      return c.ok ? { action: 'drop' } : { action: 'refuse', text: refusal(c), key: `${senderId}:dm` }
    }

    // pairing mode — check for existing non-expired code for this sender
    for (const [code, p] of Object.entries(access.pending)) {
      if (p.senderId === senderId) {
        // Reply twice max (initial + one reminder), then go silent.
        if ((p.replies ?? 1) >= 2) return { action: 'drop' }
        p.replies = (p.replies ?? 1) + 1
        saveAccess(access)
        return { action: 'pair', code, isResend: true }
      }
    }
    // Cap pending at 3. Extra attempts are silently dropped.
    if (Object.keys(access.pending).length >= 3) return { action: 'drop' }

    const code = randomBytes(3).toString('hex') // 6 hex chars
    const now = Date.now()
    access.pending[code] = {
      senderId,
      chatId: msg.channelId, // DM channel ID — used later to confirm approval
      createdAt: now,
      expiresAt: now + 60 * 60 * 1000, // 1h
      replies: 1,
    }
    saveAccess(access)
    return { action: 'pair', code, isResend: false }
  }

  // We key on channel ID (not guild ID) — simpler, and lets the user
  // opt in per-channel rather than per-server. Threads inherit their
  // parent channel's opt-in; the reply still goes to msg.channelId
  // (the thread), this is only the gate lookup.
  const channelId = msg.channel.isThread() ? (msg.channel.parentId ?? msg.channelId) : msg.channelId
  // Channels owned by an add-on module: allowlisted users are heard without an
  // @mention; a paused channel is ignored.
  const owner = channelOwner(channelId)
  if (owner) {
    if (owner.state === 'paused' || !cleared(senderId, 'module.play')) return { action: 'drop' }
    return deliver('module.play', owner.mod)
  }
  const policy = access.groups[channelId]
  if (!policy) {
    // Replying to one of PRTS's own messages talks to PRTS, even in a channel that is not opted in.
    if (cleared(senderId, 'ai') && (await isReplyToBot(msg))) {
      repliedChannels.set(channelId, Date.now() + 60 * 60 * 1000) // so the reply tool may answer there
      return deliver('ai')
    }
    return { action: 'drop' }
  }
  const groupAllowFrom = policy.allowFrom ?? []
  const requireMention = policy.requireMention ?? true
  if (groupAllowFrom.length > 0 && !groupAllowFrom.includes(senderId)) {
    return { action: 'drop' }
  }
  if (requireMention && !(await isMentioned(msg, access.mentionPatterns))) {
    return { action: 'drop' }
  }
  // A channel opted in through access.json keeps its own rule for who may talk (its allowFrom,
  // or anyone); clearance only adds the block list and the AI cooldown here.
  const c = clearanceStore.check(senderId, 'ai', { skipLevel: true })
  if (c.ok) return { action: 'deliver', access }
  return { action: 'refuse', text: refusal(c), key: `${senderId}:${c.reason}` }
}

async function isReplyToBot(msg: Message): Promise<boolean> {
  const refId = msg.reference?.messageId
  if (!refId) return false
  if (recentSentIds.has(refId)) return true
  // Fallback: fetch the referenced message and check authorship.
  // Can fail if the message was deleted or we lack history perms.
  try {
    const ref = await msg.fetchReference()
    return ref.author.id === client.user?.id
  } catch {
    return false
  }
}

async function isMentioned(msg: Message, extraPatterns?: string[]): Promise<boolean> {
  if (client.user && msg.mentions.has(client.user)) return true

  // Reply to one of our messages counts as an implicit mention.
  if (await isReplyToBot(msg)) return true

  const text = msg.content
  for (const pat of extraPatterns ?? []) {
    try {
      if (new RegExp(pat, 'i').test(text)) return true
    } catch {}
  }
  return false
}

// The /discord:access skill drops a file at approved/<senderId> when it pairs
// someone. Poll for it, send confirmation, clean up. Discord DMs have a
// distinct channel ID ≠ user ID, so we need the chatId stashed in the
// pending entry — but by the time we see the approval file, pending has
// already been cleared. Instead: the approval file's *contents* carry
// the DM channel ID. (The skill writes it.)

function checkApprovals(): void {
  let files: string[]
  try {
    files = readdirSync(APPROVED_DIR)
  } catch {
    return
  }
  if (files.length === 0) return

  for (const senderId of files) {
    const file = join(APPROVED_DIR, senderId)
    let dmChannelId: string
    try {
      dmChannelId = readFileSync(file, 'utf8').trim()
    } catch {
      rmSync(file, { force: true })
      continue
    }
    if (!dmChannelId) {
      // No channel ID — can't send. Drop the marker.
      rmSync(file, { force: true })
      continue
    }

    void (async () => {
      try {
        const ch = await fetchTextChannel(dmChannelId)
        if ('send' in ch) {
          await ch.send('[PRTS] Identity verification complete. Access granted.\nWelcome home. Use `/help` to view available functions.')
        }
        rmSync(file, { force: true })
      } catch (err) {
        process.stderr.write(`prts bot: failed to send approval confirm: ${err}\n`)
        // Remove anyway — don't loop on a broken send.
        rmSync(file, { force: true })
      }
    })()
  }
}

if (!STATIC) setInterval(checkApprovals, 15_000).unref()

async function fetchTextChannel(id: string) {
  const ch = await client.channels.fetch(id)
  if (!ch || !ch.isTextBased()) {
    throw new Error(`channel ${id} not found or not text-based`)
  }
  return ch
}

// Outbound gate — tools can only target chats the inbound gate would deliver
// from. DM channel ID ≠ user ID, so we inspect the fetched channel's type.
// Thread → parent lookup mirrors the inbound gate.
async function fetchAllowedChannel(id: string) {
  if (id.startsWith(SLASH_PREFIX)) {
    throw new Error('not available for slash-command chats: only reply and edit_message work there')
  }
  const ch = await fetchTextChannel(id)
  const access = loadAccess()
  if (ch.type === ChannelType.DM) {
    const userId = ch.recipientId ?? dmChannelUsers.get(id)
    if (userId && cleared(userId, 'ai')) return ch
  } else {
    const key = ch.isThread() ? (ch.parentId ?? ch.id) : ch.id
    if (key in access.groups) return ch
    if ((repliedChannels.get(key) ?? 0) > Date.now()) return ch
  }
  throw new Error(`channel ${id} is not allowlisted — add via /discord:access`)
}

async function downloadAttachment(att: Attachment): Promise<string> {
  if (att.size > MAX_ATTACHMENT_BYTES) {
    throw new Error(`attachment too large: ${(att.size / 1024 / 1024).toFixed(1)}MB, max ${MAX_ATTACHMENT_BYTES / 1024 / 1024}MB`)
  }
  const res = await fetch(att.url)
  const buf = Buffer.from(await res.arrayBuffer())
  const name = att.name ?? `${att.id}`
  const rawExt = name.includes('.') ? name.slice(name.lastIndexOf('.') + 1) : 'bin'
  const ext = rawExt.replace(/[^a-zA-Z0-9]/g, '') || 'bin'
  const path = join(INBOX_DIR, `${Date.now()}-${att.id}.${ext}`)
  mkdirSync(INBOX_DIR, { recursive: true })
  writeFileSync(path, buf)
  return path
}

// Stores full permission details for "See more" expansion keyed by request_id.
const pendingPermissions = new Map<string, { tool_name: string; description: string; input_preview: string }>()

// Receive permission_request from CC → format → send to all allowlisted DMs.
// Groups are intentionally excluded — the security thread resolution was
// "single-user mode for official plugins." Anyone in access.allowFrom
// already passed explicit pairing; group members haven't.
function onPermissionRequest(params: { request_id: string; tool_name: string; description: string; input_preview: string }): void {
  {
    const { request_id, tool_name, description, input_preview } = params
    pendingPermissions.set(request_id, { tool_name, description, input_preview })
    // Unanswered requests would pile up forever; keep the newest 50.
    if (pendingPermissions.size > 50) pendingPermissions.delete(pendingPermissions.keys().next().value!)
    // A system authorization, terminal-style; the Allow / Deny buttons stay below.
    const promptFor = (id: string) =>
      terminalFor(id)
        ? `\`\`\`\n> authorization request\n> tool: ${tool_name.replace(/`/g, "'")}\n> the narrative core requests permission to proceed. please confirm.\n\`\`\``
        : `[PRTS] Authorization request: \`${tool_name}\`\nThe narrative core requests permission to proceed. Please confirm.`
    const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder().setCustomId(`perm:more:${request_id}`).setLabel('See more').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId(`perm:allow:${request_id}`).setLabel('Allow').setEmoji('✅').setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId(`perm:deny:${request_id}`).setLabel('Deny').setEmoji('❌').setStyle(ButtonStyle.Danger),
    )
    // Only people cleared for the narrator's permission prompts (the bot owner, level 9) get them.
    const to = clearanceStore.atLeast(clearanceStore.required('narrator.permissions'))
    if (!to.length) process.stderr.write(`prts bot: permission request ${request_id}: nobody is cleared to answer it\n`)
    for (const userId of to) {
      void (async () => {
        try {
          const user = await client.users.fetch(userId)
          await user.send({ content: promptFor(userId), components: [row] })
        } catch (e) {
          process.stderr.write(`permission_request send to ${userId} failed: ${e}\n`)
        }
      })()
    }
  }
}

// ───────────────────────── bridge to Claude Code ─────────────────────────
// server.ts (inside Claude Code) connects here. Messages are JSON:
//   bot → claude  {type:'event', method, params}        channel notifications
//   claude → bot  {type:'call', id, name, args}          tool call → {type:'result', id, result}
//   claude → bot  {type:'notify', method, params}        permission requests
// Only 127.0.0.1, and only with the key from bridge.key (a credential like
// .env: assertSendable refuses to upload it). PRTS_BRIDGE_HOST changes the
// address for Docker, where the container listens on its own interface and
// compose publishes the port on the host's 127.0.0.1 only.
import { randomBytes as bridgeRandom, timingSafeEqual } from 'crypto'
import type { ServerWebSocket } from 'bun'

const BRIDGE_PORT = Number(process.env.PRTS_BRIDGE_PORT ?? 47823)
const BRIDGE_HOST = process.env.PRTS_BRIDGE_HOST?.trim() || '127.0.0.1'
const BRIDGE_KEY_FILE = join(STATE_DIR, 'bridge.key')
function bridgeKey(): string {
  try {
    const k = readFileSync(BRIDGE_KEY_FILE, 'utf8').trim()
    if (k.length >= 32) return k
  } catch {}
  const k = bridgeRandom(32).toString('hex')
  mkdirSync(STATE_DIR, { recursive: true, mode: 0o700 })
  writeFileSync(BRIDGE_KEY_FILE, k + '\n', { mode: 0o600 })
  return k
}
const BRIDGE_KEY = DRY_RUN ? '' : bridgeKey()
addSecret(BRIDGE_KEY)
// Wrong keys are logged (at most once a minute), so a local program probing the bridge shows up in the log.
let bridgeRejectedAt = 0
function noteBridgeRejected(why: string): void {
  if (Date.now() - bridgeRejectedAt < 60_000) return
  bridgeRejectedAt = Date.now()
  process.stderr.write(`prts bot: bridge refused a connection (${why})\n`)
}
// Constant-time compare, so the key can't be guessed from response timing.
function bridgeKeyMatches(given: string | null): boolean {
  if (!given || !BRIDGE_KEY) return false
  const a = Buffer.from(given)
  const b = Buffer.from(BRIDGE_KEY)
  return a.length === b.length && timingSafeEqual(a, b)
}
let bridge: ServerWebSocket<unknown> | null = null
export const aiOnline = () => bridge !== null

// Narrator failover: see src/ai/failover.ts.
const failover = NarratorFailover.fromEnv(process.env, { log: line => process.stderr.write(`prts bot: ${line}\n`) })
/** Connected and not in failover: AI events go to the narrator. */
export const narratorAnswering = () => bridge !== null && !failover.active
// Backend priority and fallback: see src/ai/routes.ts. A route whose call failed rests for PRTS_ROUTE_RETRY minutes.
const routeHealth = RouteHealth.fromEnv(process.env, line => process.stderr.write(`prts bot: ${line}\n`))
/** The routes to try for a turn of this config, best first. */
const planFor = (cfg: AiConfig): Route[] => planTurn(chainFor(cfg), { connected: aiOnline(), answering: narratorAnswering() }, routeHealth)
/** Does the first route right now go to an API model (not the narrator)? */
const firstIsApi = (cfg: AiConfig) => {
  const first = planFor(cfg)[0]
  return !!first && first.kind !== 'claude-code'
}

// Deliver an AI event. The backend settings of the core (or of the module
// named in meta.module) decide whether it goes to the Claude Code narrator or
// to an API model. Rejects when it should go to Claude and no session is
// connected. Permission events always go to Claude.
// PRTS_LOG_CHATS=1 writes each message sent to the AI and each AI reply to the bot's log
// (journalctl / PRTS Control "Logs"), so the conversation can be followed without opening
// the narrator session. Off by default: it puts Discord messages in the log.
const LOG_CHATS = /^(1|true|on|yes)$/i.test(process.env.PRTS_LOG_CHATS ?? '')
const oneLine = (s: string, n = 400) => {
  const t = s.replace(/\s+/g, ' ').trim()
  return t.length > n ? t.slice(0, n - 1) + '…' : t
}
function logChat(line: string): void {
  if (LOG_CHATS) process.stderr.write(`prts chat: ${line}\n`)
}

type AiEvent = { content: string; meta: Record<string, string>; images?: ImageRef[] }
/** An API turn on `routes[0]`; when its call fails, the next routes answer in order. */
function apiTurn(p: AiEvent, routes: Route[], mod: PrtsModule | undefined, recorded = false): void {
  const [first, ...next] = routes
  const api = first.kind as ApiBackend
  const cfg = first.cfg
  void handleApiTurn(
    p,
    api,
    cfg,
    hooksFor(mod),
    (chat_id, text) => {
      logChat(`${first.label} (or its fallback) replied in ${chat_id}: ${oneLine(text)}`)
      return runTool('reply', { chat_id, text })
    },
    () => {
      if (p.meta.chat_id.startsWith(SLASH_PREFIX)) return
      void fetchTextChannel(p.meta.chat_id)
        .then(ch => ('sendTyping' in ch ? ch.sendTyping() : undefined))
        .catch(() => {})
    },
    recorded,
    {
      first,
      next,
      health: routeHealth,
      // A narrator further down the list: send it the turn as it is (already recorded in the history).
      toNarrator: () => {
        if (!bridge) return false
        const s = slashChats.get(p.meta.chat_id)
        if (s) s.api = false
        const { images: _images, ...forClaude } = p
        bridge.send(JSON.stringify({ type: 'event', method: 'notifications/claude/channel', params: forClaude }))
        return true
      },
    },
  )
}

// A message went to the narrator: if no narrator reply comes in time, the next routes answer it.
function watchNarrator(p: AiEvent, after: Route[], mod: PrtsModule | undefined): void {
  const api = after.filter(r => r.kind !== 'claude-code')
  if (!api.length) return
  failover.watch(() => {
    const s = slashChats.get(p.meta.chat_id)
    if (s) s.api = true
    apiTurn(p, api, mod, true)
  }, api[0].label)
}

function emit(n: { method: string; params: unknown }): Promise<void> {
  if (n.method === 'notifications/claude/channel') {
    const { images, ...forClaude } = n.params as { content: string; meta: Record<string, string>; images?: ImageRef[] }
    const p = { ...forClaude, images }
    n = { ...n, params: forClaude } // images are for API backends only; Claude Code uses download_attachment
    const mod = p.meta.module ? moduleByName.get(p.meta.module) : undefined
    const cfg = aiFor(mod)
    const plan = planFor(cfg)
    const first = plan[0]
    const where = p.meta.command ? `/${p.meta.command}${p.meta.subcommand ? ' ' + p.meta.subcommand : ''}` : `#${p.meta.chat_id}`
    logChat(`${p.meta.user ?? '?'} in ${where} → ${first ? first.label : bridge ? 'narrator' : 'nobody (offline)'}: ${oneLine(p.content)}`)
    if (first && first.kind !== 'claude-code') {
      apiTurn(p, plan, mod)
      return Promise.resolve()
    }
    if (bridge) {
      recordUser(p, hooksFor(mod))
      watchNarrator(p, plan.slice(1), mod)
    }
  }
  if (!bridge) return Promise.reject(new Error('no Claude session connected'))
  bridge.send(JSON.stringify({ type: 'event', ...n }))
  return Promise.resolve()
}

if (!DRY_RUN)
  try {
    Bun.serve({
      hostname: BRIDGE_HOST,
      port: BRIDGE_PORT,
      fetch(req, srv) {
        const u = new URL(req.url)
        // Web browsers always send Origin; the narrator (server.ts) never does. Refusing it stops any web
        // page from talking to the bridge, even one that somehow learned the key.
        if (req.headers.get('origin')) {
          noteBridgeRejected('from a web page')
          return new Response('Insufficient permissions.', { status: 403 })
        }
        if (!bridgeKeyMatches(u.searchParams.get('key'))) {
          noteBridgeRejected('wrong key')
          return new Response('Insufficient permissions.', { status: 403 })
        }
        // Clean stop for Windows (stop-bot.ps1, PRTS Control), which cannot send SIGTERM: frees the terminal
        // registry so another device can start PRTS at once.
        if (u.pathname === '/shutdown' && req.method === 'POST') {
          setTimeout(() => shutdown(), 50)
          return new Response('[PRTS] Shutting down.')
        }
        if (srv.upgrade(req)) return undefined
        return new Response('PRTS bridge. All systems operational.')
      },
      websocket: {
        open(ws) {
          if (bridge && bridge !== ws) bridge.close(4000, 'replaced by a newer session')
          bridge = ws
          bridgeSince = Date.now()
          process.stderr.write('prts bot: Claude session connected\n')
        },
        async message(ws, raw) {
          let m: any
          try {
            m = JSON.parse(String(raw))
          } catch {
            return
          }
          if (m.type === 'call') {
            const result = await runTool(String(m.name), (m.args ?? {}) as Record<string, unknown>)
            if (m.name === 'reply' && !result.isError) {
              recordAssistant(String(m.args?.chat_id ?? ''), String(m.args?.text ?? ''))
              failover.narratorReplied()
            }
            logChat(
              m.name === 'reply'
                ? `narrator replied in ${m.args?.chat_id ?? '?'}${result.isError ? ' (failed)' : ''}: ${oneLine(String(m.args?.text ?? ''))}`
                : `narrator used ${m.name}${result.isError ? ' (failed)' : ''}`,
            )
            try {
              ws.send(JSON.stringify({ type: 'result', id: m.id, result }))
            } catch {}
          } else if (m.type === 'notify' && m.method === 'notifications/claude/channel/permission_request') {
            onPermissionRequest(m.params)
          }
        },
        close(ws) {
          if (bridge === ws) {
            bridge = null
            process.stderr.write('prts bot: Claude session disconnected\n')
          }
        },
      },
    })
    process.stderr.write(`prts bot: bridge listening on ${BRIDGE_HOST}:${BRIDGE_PORT}\n`)
  } catch (e) {
    process.stderr.write(`prts bot: bridge port ${BRIDGE_PORT} is in use, so another PRTS bot is already running. Exiting.\n`)
    process.exit(3)
  }

// PRTS voice for access refusals (sender not on the allowlist).
const DENIED = '[PRTS] Identity verification failed. Insufficient permissions.\n' + 'This terminal only accepts registered Rhodes Island personnel. Please ask the administrator to grant you access.'

// PRTS voice for the AI half being away (Claude Code not running).
export const offlineText = (id?: string) =>
  errorText(
    id,
    'narrative core unreachable.',
    'Conversation module unavailable. The connection to the narrative core has been interrupted.',
    'Instant functions remain operational: `/help` lists them. Please try again later.',
  )

// When Claude last answered in each chat, and when the bot/bridge came up.
// Used by the slow-reply notice for plain messages and by /status.
const lastReplyAt = new Map<string, number>()
let lastAnyReplyAt = 0
const botStartedAt = Date.now()
let bridgeSince = 0

// Tool calls from Claude, relayed by the bridge. Same behaviour as the old
// single-process server.
async function runTool(name: string, args: Record<string, unknown>): Promise<{ content: { type: 'text'; text: string }[]; isError?: boolean }> {
  try {
    switch (name) {
      case 'reply': {
        const chat_id = args.chat_id as string
        lastReplyAt.set(chat_id, Date.now())
        lastAnyReplyAt = Date.now()
        inbox.replied(chat_id)
        const text = args.text as string
        const replyChannel = chat_id.startsWith(SLASH_PREFIX) ? (slashChats.get(chat_id)?.interaction.channelId ?? '') : chat_id
        for (const m of MODULES) m.onReply?.(replyChannel, text ?? '')
        const reply_to = args.reply_to as string | undefined
        const files = (args.files as string[] | undefined) ?? []

        for (const f of files) {
          assertSendable(f)
          const st = statSync(f)
          if (st.size > MAX_ATTACHMENT_BYTES) {
            throw new Error(`file too large: ${f} (${(st.size / 1024 / 1024).toFixed(1)}MB, max 25MB)`)
          }
        }
        if (files.length > 10) throw new Error('Discord allows max 10 attachments per message')

        const access = loadAccess()
        const limit = Math.max(1, Math.min(access.textChunkLimit ?? MAX_CHUNK_LIMIT, MAX_CHUNK_LIMIT))
        const mode = access.chunkMode ?? 'length'
        const replyMode = access.replyToMode ?? 'first'
        const chunks = chunk(text, limit, mode)
        const sentIds: string[] = []

        if (chat_id.startsWith(SLASH_PREFIX)) {
          const s = getSlashChat(chat_id)
          const parts = s.framed ? frameChunks(chunk(text, limit - FRAME_CHARS, mode), !s.answered) : chunks
          try {
            for (let i = 0; i < parts.length; i++) {
              const payload = {
                content: parts[i],
                ...(i === 0 && files.length > 0 ? { files } : {}),
              }
              let sent
              if (!s.answered) {
                sent = await s.interaction.editReply({ ...payload, embeds: [] })
                s.answered = true
              } else {
                sent = await s.interaction.followUp({ ...payload, flags: ephFlag(s.ephemeral) })
              }
              sentIds.push(sent.id)
            }
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err)
            throw new Error(`reply failed after ${sentIds.length} of ${parts.length} chunk(s) sent: ${msg}`)
          }
          const result = sentIds.length === 1 ? `sent (id: ${sentIds[0]})` : `sent ${sentIds.length} parts (ids: ${sentIds.join(', ')})`
          return { content: [{ type: 'text', text: result }] }
        }

        const ch = await fetchAllowedChannel(chat_id)
        if (!('send' in ch)) throw new Error('channel is not sendable')

        try {
          for (let i = 0; i < chunks.length; i++) {
            const shouldReplyTo = reply_to != null && replyMode !== 'off' && (replyMode === 'all' || i === 0)
            const sent = await ch.send({
              content: chunks[i],
              ...(i === 0 && files.length > 0 ? { files } : {}),
              ...(shouldReplyTo ? { reply: { messageReference: reply_to, failIfNotExists: false } } : {}),
            })
            noteSent(sent.id)
            sentIds.push(sent.id)
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err)
          throw new Error(`reply failed after ${sentIds.length} of ${chunks.length} chunk(s) sent: ${msg}`)
        }

        const result = sentIds.length === 1 ? `sent (id: ${sentIds[0]})` : `sent ${sentIds.length} parts (ids: ${sentIds.join(', ')})`
        return { content: [{ type: 'text', text: result }] }
      }
      case 'fetch_messages': {
        const ch = await fetchAllowedChannel(args.channel as string)
        const limit = Math.min((args.limit as number) ?? 20, 100)
        const msgs = await ch.messages.fetch({ limit })
        const me = client.user?.id
        const arr = [...msgs.values()].reverse()
        const out =
          arr.length === 0
            ? '(no messages)'
            : arr
                .map(m => {
                  const who = m.author.id === me ? 'me' : m.author.username
                  const atts = m.attachments.size > 0 ? ` +${m.attachments.size}att` : ''
                  // Tool result is newline-joined; multi-line content forges
                  // adjacent rows. History includes ungated senders (no-@mention
                  // messages in an opted-in channel never hit the gate but
                  // still live in channel history).
                  const text = m.content.replace(/[\r\n]+/g, ' ⏎ ')
                  return `[${m.createdAt.toISOString()}] ${who}: ${text}  (id: ${m.id}${atts})`
                })
                .join('\n')
        return { content: [{ type: 'text', text: out }] }
      }
      case 'react': {
        const ch = await fetchAllowedChannel(args.chat_id as string)
        const msg = await ch.messages.fetch(args.message_id as string)
        await msg.react(args.emoji as string)
        return { content: [{ type: 'text', text: 'reacted' }] }
      }
      case 'edit_message': {
        if ((args.chat_id as string).startsWith(SLASH_PREFIX)) {
          const s = getSlashChat(args.chat_id as string)
          const edited = await s.interaction.webhook.editMessage(args.message_id as string, {
            content: args.text as string,
          })
          return { content: [{ type: 'text', text: `edited (id: ${edited.id})` }] }
        }
        const ch = await fetchAllowedChannel(args.chat_id as string)
        const msg = await ch.messages.fetch(args.message_id as string)
        const edited = await msg.edit(args.text as string)
        return { content: [{ type: 'text', text: `edited (id: ${edited.id})` }] }
      }
      case 'download_attachment': {
        const ch = await fetchAllowedChannel(args.chat_id as string)
        const msg = await ch.messages.fetch(args.message_id as string)
        if (msg.attachments.size === 0) {
          return { content: [{ type: 'text', text: 'message has no attachments' }] }
        }
        const lines: string[] = []
        for (const att of msg.attachments.values()) {
          const path = await downloadAttachment(att)
          const kb = (att.size / 1024).toFixed(0)
          const sheet = await makeFrameSheet(path, att.contentType)
          inbox.track(args.chat_id as string, [path, sheet])
          lines.push(`  ${path}  (${safeAttName(att)}, ${att.contentType ?? 'unknown'}, ${kb}KB)${sheet ? `  frame sheet: ${sheet}` : ''}`)
        }
        return {
          content: [{ type: 'text', text: `downloaded ${lines.length} attachment(s):\n${lines.join('\n')}` }],
        }
      }
      default:
        return {
          content: [{ type: 'text', text: `unknown tool: ${name}` }],
          isError: true,
        }
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    return {
      content: [{ type: 'text', text: `${name} failed: ${msg}` }],
      isError: true,
    }
  }
}

let shuttingDown = false
/** Code EXIT_OTHER_COPY (4) = another copy runs now; the launchers do not restart the bot then. */
function shutdown(code = 0): void {
  if (shuttingDown) return
  shuttingDown = true
  process.stderr.write('prts bot: shutting down\n')
  if (code === 0) instanceStatus('stopped')
  setTimeout(() => process.exit(code), 4000)
  // Mark the terminal registry free first (skipped when this copy was switched off), so the next copy starts at once.
  void Promise.resolve(code === 0 ? guard?.release() : undefined)
    .catch(() => {})
    .then(() => client.destroy())
    .finally(() => process.exit(code))
}
process.on('SIGTERM', () => shutdown())
process.on('SIGINT', () => shutdown())

// The copy that holds the terminal registry (src/instance.ts); null when Discord could not be checked.
let guard: Guard | null = null
// Two copies answering one command: the other one acknowledged it first. Only a copy that does not
// check in to the registry (an old version) can still cause that.
client.rest.on('response', (req, res) => {
  if (res.status !== 400 || !isInteractionCallback(req.path) || !guard) return
  void Promise.resolve((res as unknown as Response).json?.())
    .then((b: any) => {
      if (b?.code === ALREADY_ACKNOWLEDGED) void guard?.noteDoubleAnswer()
    })
    .catch(() => {})
})

client.on('error', err => {
  process.stderr.write(`prts bot: client error: ${err}\n`)
})

// Button-click handler for permission requests. customId is
// `perm:allow:<id>`, `perm:deny:<id>`, or `perm:more:<id>`.
// Security mirrors the text-reply path: allowFrom must contain the sender.
// Slash commands. integration_types 0 = installed to a server, 1 = installed
// to a user account; contexts 0 = server channel, 1 = DM with the bot,
// 2 = group DM / DMs between users. Registered as raw JSON through REST so
// these newer fields pass through untouched.
const SLASH_COMMANDS = [
  {
    name: 'prts',
    description: 'Ask PRTS anything: Arknights lore and game help, research, or just talk',
    options: [
      { type: 3, name: 'message', description: 'What you want to say or ask', required: true, max_length: 4000 },
      { type: 11, name: 'file', description: 'An image, GIF or file for PRTS to look at', required: false },
      { type: 5, name: 'private', description: 'Only you can see the reply', required: false },
      {
        type: 3,
        name: 'style',
        description: 'How PRTS answers (default: PRTS persona)',
        required: false,
        choices: [
          { name: 'PRTS (default)', value: 'prts' },
          { name: 'Claude', value: 'normal' },
        ],
      },
    ],
  },
].map(c => ({ ...c, type: 1, integration_types: [0, 1], contexts: [0, 1, 2] }) as any)
// Instant commands answered by the bot itself (ark.ts): dice, coin, operator
// cards, tier list, modules, farming, recruitment, wiki, story links, help.
SLASH_COMMANDS.push(...(ARK_COMMANDS as any[]))
SLASH_COMMANDS.push(...ARKPLUS_COMMANDS)
SLASH_COMMANDS.push(MUSIC_COMMAND as any)
SLASH_COMMANDS.push(CLEARANCE_COMMAND as any)
SLASH_COMMANDS.push(PREFERENCES_COMMAND as any)
SLASH_COMMANDS.push(ARCHIVE_COMMAND as any, LOG_SESSION_COMMAND as any, LOG_COMMAND as any)
for (const m of MODULES) SLASH_COMMANDS.push(...((m.commands ?? []) as any[]))
SLASH_COMMANDS.push({
  name: 'Ask PRTS',
  type: 3,
  integration_types: [0, 1],
  contexts: [0, 1, 2],
} as any)
SLASH_COMMANDS.push({
  name: 'status',
  description: 'Is the PRTS narrative core online? Shows connection, last reply and uptime',
  type: 1,
  integration_types: [0, 1],
  contexts: [0, 1, 2],
} as any)

async function registerSlashCommands(appId: string): Promise<void> {
  try {
    await client.rest.put(Routes.applicationCommands(appId), { body: SLASH_COMMANDS })
    process.stderr.write(`prts bot: registered ${SLASH_COMMANDS.length} slash commands\n`)
  } catch (err) {
    process.stderr.write(`prts bot: slash command registration failed: ${err}\n`)
  }
}

// Gate on the person who used the command or button, never on the channel:
// user installs work in servers we don't control. Every command, button and menu
// needs the clearance level of its function (src/clearance.ts). Sends the refusal itself.
async function denied(interaction: Interaction, f: Feature): Promise<boolean> {
  // dmPolicy "disabled" in access.json still shuts PRTS for everyone but the owner.
  if (loadAccess().dmPolicy === 'disabled' && !clearanceStore.isOwner(interaction.user.id)) {
    if (interaction.isRepliable()) await interaction.reply({ content: DENIED, flags: MessageFlags.Ephemeral }).catch(() => {})
    return true
  }
  const manageServer = !!interaction.inGuild() && !!interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)
  const c = clearanceStore.check(interaction.user.id, f, { manageServer })
  if (c.ok) return false
  if (interaction.isRepliable()) await interaction.reply({ content: refusal(c), flags: MessageFlags.Ephemeral }).catch(() => {})
  return true
}

// Saves attachments from a user into the inbox so Claude can open them with Read.
async function saveAttachments(atts: Attachment[], chatId: string): Promise<Record<string, string>> {
  if (!atts.length) return {}
  const names: string[] = [],
    paths: string[] = []
  for (const att of atts.slice(0, 5)) {
    names.push(`${safeAttName(att)} (${att.contentType ?? 'unknown'}, ${(att.size / 1024).toFixed(0)}KB)`)
    try {
      const path = await downloadAttachment(att)
      const sheet = await makeFrameSheet(path, att.contentType)
      inbox.track(chatId, [path, sheet])
      paths.push(sheet ? `${path} (frame sheet: ${sheet})` : path)
    } catch (e) {
      paths.push(`(download failed: ${String(e).replace(/[\r\n;]/g, ' ')})`)
    }
  }
  return { attachment_count: String(names.length), attachments: names.join('; '), attachment_paths: paths.join('; ') }
}

/** Hands a slash command to the AI. `mod` and `req` are set for a module command that asked for the AI. */
async function handleSlash(interaction: ChatInputCommandInteraction | MessageContextMenuCommandInteraction, mod?: PrtsModule, req?: AiRequest): Promise<void> {
  if (!mod && (await denied(interaction, 'ai'))) return

  const command = interaction.commandName
  let text: string
  let subcommand: string | undefined
  let extraMeta: Record<string, string> = {}
  let images: ImageRef[] = []
  if (mod && req) {
    text = req.text
    if (interaction.isChatInputCommand()) subcommand = interaction.options.getSubcommand(false) ?? undefined
    extraMeta = { ...(req.meta ?? {}), module: mod.name }
  } else if (interaction.isMessageContextMenuCommand()) {
    // "Ask PRTS" on a message: PRTS gets that message, its author and its attachments.
    const m = interaction.targetMessage
    const author = m.author?.username ?? 'unknown'
    text = `Ask PRTS on a message by ${author}: ${m.content ? m.content.slice(0, 3500) : '(no text)'}`
    const around = interaction.channel ? await contextBefore(interaction.channel, m.id) : ''
    images = imageRefs([...m.attachments.values()])
    extraMeta = {
      ...(await saveAttachments([...m.attachments.values()], SLASH_PREFIX + interaction.id)),
      target_message_id: m.id,
      target_author: author,
      ...(around ? { context_before: around } : {}),
    }
  } else if (command === 'prts') {
    text = interaction.options.getString('message', true)
    const file = interaction.options.getAttachment('file')
    if (file) {
      images = imageRefs([file])
      extraMeta = await saveAttachments([file], SLASH_PREFIX + interaction.id)
    }
  } else {
    await interaction
      .reply({ content: '[PRTS] This function has been decommissioned. Please consult `/help` for current functions. I apologize for the inconvenience.', flags: MessageFlags.Ephemeral })
      .catch(() => {})
    return
  }
  const ephemeral = interaction.isChatInputCommand() && command === 'prts' ? (interaction.options.getBoolean('private') ?? false) : false
  if (!aiAvailable(aiFor(mod), aiOnline())) {
    await interaction.reply({ content: offlineText(interaction.user.id), flags: MessageFlags.Ephemeral }).catch(() => {})
    return
  }

  // Must acknowledge within 3 seconds; this shows "<bot> is thinking…".
  try {
    await interaction.deferReply({ flags: ephFlag(ephemeral) })
  } catch (err) {
    process.stderr.write(`prts bot: deferReply failed: ${err}\n`)
    return
  }
  // A PRTS-style loading line with the logo while the answer is written (the answer replaces it).
  await interaction.editReply({ embeds: [loadingCard()] }).catch(() => {})

  const chat_id = SLASH_PREFIX + interaction.id
  slashChats.set(chat_id, {
    interaction,
    ephemeral,
    answered: false,
    expiresAt: Date.now() + SLASH_TTL_MS - 30_000, // small safety margin
    api: firstIsApi(aiFor(mod)),
    framed: !mod && (interaction.isMessageContextMenuCommand() || (interaction.isChatInputCommand() && command === 'prts' && interaction.options.getString('style') !== 'normal')),
  })

  // Same shape as messageCreate deliveries, so the model treats it alike.
  const content = text
  emit({
    method: 'notifications/claude/channel',
    params: {
      content,
      meta: {
        chat_id,
        message_id: interaction.id,
        user: interaction.user.username,
        user_id: interaction.user.id,
        ts: interaction.createdAt.toISOString(),
        command,
        ...(subcommand ? { subcommand } : {}),
        ...(interaction.isChatInputCommand() && command === 'prts' && interaction.options.getString('style') === 'normal' ? { style: 'normal' } : {}),
        ...(slashChats.get(chat_id)?.framed ? visit(interaction.user.id) : {}),
        ...extraMeta,
        ...(ephemeral ? { private: 'true' } : {}),
        ...(interaction.guildId ? { guild_id: interaction.guildId } : {}),
        ...(interaction.channelId ? { channel_id: interaction.channelId } : {}),
      },
      images,
    },
  }).catch(err => {
    process.stderr.write(`prts bot: failed to deliver slash command to Claude: ${err}\n`)
  })
}

client.on('interactionCreate', async (interaction: Interaction) => {
  // People who chose the terminal look (/preferences terminal on: true) get every answer terminal-style:
  // system lines as "> …" / "error: …", and command cards opening with the command typed back.
  // Buttons and menus keep the look their message already has (a shared panel must not switch
  // style because someone with the terminal look pressed a button); commands follow the person.
  const onCard = interaction.isMessageComponent() ? String(interaction.message.embeds[0]?.description ?? interaction.message.content ?? '').startsWith('```') : null
  // Things that are not terminal output by nature stay classic for everyone: the music player and
  // the update channel (/events announce) live in the channel for all to see.
  const sub = interaction.isChatInputCommand() ? interaction.options.getSubcommand(false) : null
  const channelThing = interaction.isChatInputCommand() && (interaction.commandName === 'music' || (interaction.commandName === 'events' && sub === 'announce'))
  if (interaction.isRepliable() && !channelThing && (onCard ?? terminalFor(interaction.user.id))) {
    const flat = (opts: readonly any[]): string[] =>
      opts.flatMap(o => (o.options ? [o.name, ...flat(o.options)] : o.value === undefined ? [o.name] : [`${o.name}: ${o.user?.username ?? o.channel?.name ?? o.value}`]))
    const echo = interaction.isChatInputCommand()
      ? `> /${interaction.commandName} ${flat(interaction.options.data).join(' ')}`.trim()
      : interaction.isMessageContextMenuCommand()
        ? `> ${interaction.commandName.toLowerCase()}`
        : undefined
    terminalReplies(interaction, echo, {
      user: id => client.users.cache.get(id)?.username,
      channel: id => (client.channels.cache.get(id) as any)?.name,
    })
  }
  // A running /log records the commands used in its channel too (what was typed, not private ones).
  if (interaction.isChatInputCommand() || interaction.isMessageContextMenuCommand()) recordCommandForLog(interaction)
  if (interaction.isAutocomplete()) {
    if (clearanceStore.levelOf(interaction.user.id).level <= 0) {
      await interaction.respond([]).catch(() => {})
      return
    }
    if (interaction.commandName === 'archive') {
      await handleArchiveAutocomplete(interaction).catch(() => {})
      return
    }
    if (interaction.commandName === 'music') {
      await handleMusicAutocomplete(interaction).catch(() => {})
      return
    }
    if (ARKPLUS_NAMES.has(interaction.commandName)) {
      await handleArkPlusAutocomplete(interaction).catch(() => {})
      return
    }
    if (ARK_COMMAND_NAMES.has(interaction.commandName))
      await handleArkAutocomplete(interaction).catch(e =>
        process.stderr.write(`discord: ark autocomplete failed: ${e}
`),
      )
    return
  }
  if (
    (interaction.isChatInputCommand() && (interaction.commandName === 'archive' || interaction.commandName === 'log')) ||
    (interaction.isMessageContextMenuCommand() && interaction.commandName === 'Log to PRTS')
  ) {
    if (await denied(interaction, 'reference')) return
    const run = interaction.isMessageContextMenuCommand()
      ? handleLog(interaction)
      : interaction.commandName === 'log'
        ? handleLogSession(interaction as ChatInputCommandInteraction)
        : handleArchive(interaction as ChatInputCommandInteraction)
    await run.catch(async e => {
      process.stderr.write(`discord: archive failed: ${e}\n`)
      const msg = { content: errorText(interaction.user.id, 'database unavailable.', 'The database is unavailable. I apologize.'), flags: MessageFlags.Ephemeral } as const
      await (interaction.deferred || interaction.replied ? interaction.followUp(msg) : interaction.reply(msg)).catch(() => {})
    })
    return
  }
  if (interaction.isChatInputCommand() && interaction.commandName === 'preferences') {
    if (await denied(interaction, 'reference')) return
    await handlePreferences(interaction).catch(async e => {
      process.stderr.write(`discord: preferences failed: ${e}\n`)
      const msg = { content: errorText(interaction.user.id, 'personnel records unavailable.', 'Personnel records unavailable. I apologize.'), flags: MessageFlags.Ephemeral } as const
      await (interaction.deferred || interaction.replied ? interaction.followUp(msg) : interaction.reply(msg)).catch(() => {})
    })
    return
  }
  if (interaction.isChatInputCommand() && interaction.commandName === 'clearance') {
    if (await denied(interaction, 'reference')) return
    await handleClearance(interaction).catch(async e => {
      process.stderr.write(`discord: clearance failed: ${e}\n`)
      const msg = { content: errorText(interaction.user.id, 'clearance records unavailable.', 'Clearance records unavailable. I apologize.'), flags: MessageFlags.Ephemeral } as const
      await (interaction.deferred || interaction.replied ? interaction.followUp(msg) : interaction.reply(msg)).catch(() => {})
    })
    return
  }
  if (interaction.isChatInputCommand() && ARKPLUS_NAMES.has(interaction.commandName)) {
    if (await denied(interaction, 'reference')) return
    await handleArkPlus(interaction).catch(async e => {
      process.stderr.write(`discord: command ${interaction.commandName} failed: ${e}\n`)
      const msg = { content: errorText(interaction.user.id, 'record retrieval failed.', 'Record retrieval error. I apologize.'), flags: MessageFlags.Ephemeral } as const
      await (interaction.deferred || interaction.replied ? interaction.followUp(msg) : interaction.reply(msg)).catch(() => {})
    })
    return
  }
  if (interaction.isChatInputCommand() && ARK_COMMAND_NAMES.has(interaction.commandName)) {
    if (await denied(interaction, 'reference')) return
    await handleArk(interaction).catch(async e => {
      process.stderr.write(`discord: ark command ${interaction.commandName} failed: ${e}
`)
      const msg = { content: errorText(interaction.user.id, 'record retrieval failed.', 'Record retrieval error. I apologize.'), flags: MessageFlags.Ephemeral } as const
      await (interaction.deferred || interaction.replied ? interaction.followUp(msg) : interaction.reply(msg)).catch(() => {})
    })
    return
  }
  if (interaction.isChatInputCommand() && interaction.commandName === 'status') {
    if (await denied(interaction, 'reference')) return
    await handleStatus(brand(interaction, SECTION.status)).catch(e => process.stderr.write(`discord: status failed: ${e}\n`))
    return
  }
  if (interaction.isChatInputCommand() && interaction.commandName === 'music') {
    if (await denied(interaction, musicFeature(interaction.options.getSubcommand(false) ?? ''))) return
    await handleMusic(interaction).catch(async e => {
      process.stderr.write(`discord: handleMusic failed: ${e}
`)
      const msg = { content: '[PRTS] Music system error. I apologize.', flags: MessageFlags.Ephemeral } as const
      await (interaction.deferred || interaction.replied ? interaction.followUp(msg) : interaction.reply(msg)).catch(() => {})
    })
    return
  }
  const mod = interaction.isChatInputCommand() ? moduleByCommand.get(interaction.commandName) : undefined
  if (mod && interaction.isChatInputCommand()) {
    if (await denied(interaction, moduleFeature(mod.clearance, interaction.options.getSubcommand(false)))) return
    let req: AiRequest | void
    try {
      req = await mod.onCommand?.(interaction, client)
    } catch (e) {
      process.stderr.write(`prts bot: module ${mod.name} command /${interaction.commandName} failed: ${e}\n`)
      const msg = { content: errorText(interaction.user.id, `module ${mod.name} failed.`, `Module error (${mod.name}). I apologize.`), flags: MessageFlags.Ephemeral } as const
      await (interaction.deferred || interaction.replied ? interaction.followUp(msg) : interaction.reply(msg)).catch(() => {})
      return
    }
    if (req) await handleSlash(interaction, mod, req).catch(e => process.stderr.write(`prts bot: handleSlash (${mod.name}) failed: ${e}\n`))
    return
  }
  if (interaction.isChatInputCommand() || (interaction.isMessageContextMenuCommand() && interaction.commandName === 'Ask PRTS')) {
    await handleSlash(interaction).catch(e => process.stderr.write(`discord: handleSlash failed: ${e}\n`))
    return
  }
  if (interaction.isStringSelectMenu() && (interaction.customId.startsWith('ark:outfit:') || interaction.customId === 'ark:help')) {
    if (await denied(interaction, 'reference')) return
    await handleArkSelect(interaction).catch(e => process.stderr.write(`discord: ark select failed: ${e}\n`))
    return
  }
  if (interaction.isStringSelectMenu() && interaction.customId === 'archive:open') {
    if (await denied(interaction, 'reference')) return
    await handleArchiveSelect(interaction).catch(e => process.stderr.write(`discord: archive menu failed: ${e}\n`))
    return
  }
  if (interaction.isStringSelectMenu() && interaction.customId.startsWith('music:pick:')) {
    if (await denied(interaction, 'music.play')) return
    await handleMusicSelect(interaction).catch(e =>
      process.stderr.write(`discord: music select failed: ${e}
`),
    )
    return
  }
  if (!interaction.isButton()) return
  if (interaction.customId.startsWith('instance:')) {
    // Switch cards from the terminal registry; the guard checks that the bot owner pressed it.
    if (guard) await guard.handleButton(interaction).catch(e => process.stderr.write(`discord: terminal switch failed: ${e}\n`))
    else await interaction.reply({ content: '[PRTS] Terminal registry unavailable on this copy.', flags: MessageFlags.Ephemeral }).catch(() => {})
    return
  }
  if (interaction.customId.startsWith('page:')) {
    if (await denied(interaction, 'reference')) return
    await handlePageButton(interaction).catch(e => process.stderr.write(`discord: page button failed: ${e}\n`))
    return
  }
  if (interaction.customId.startsWith('arkp:')) {
    if (await denied(interaction, 'reference')) return
    await handleArkPlusButton(interaction).catch(e => process.stderr.write(`discord: arkplus button failed: ${e}\n`))
    return
  }
  if (interaction.customId.startsWith('ark:')) {
    if (await denied(interaction, 'reference')) return
    await handleArkButton(interaction).catch(e => process.stderr.write(`discord: ark button failed: ${e}\n`))
    return
  }
  if (interaction.customId.startsWith('music:')) {
    if (await denied(interaction, musicFeature(interaction.customId.slice('music:'.length)))) return
    await handleMusicButton(interaction).catch(e =>
      process.stderr.write(`discord: music button failed: ${e}
`),
    )
    return
  }
  const m = /^perm:(allow|deny|more):([a-km-z]{5})$/.exec(interaction.customId)
  if (!m) return
  if (await denied(interaction, 'narrator.permissions')) return
  const [, behavior, request_id] = m

  if (behavior === 'more') {
    const details = pendingPermissions.get(request_id)
    if (!details) {
      await interaction.reply({ content: '[PRTS] Record expired. The details of this request are no longer available.', flags: MessageFlags.Ephemeral }).catch(() => {})
      return
    }
    const { tool_name, description, input_preview } = details
    let prettyInput: string
    try {
      prettyInput = JSON.stringify(JSON.parse(input_preview), null, 2)
    } catch {
      prettyInput = input_preview
    }
    const tick = (t: string) => t.replace(/```/g, "'''")
    const expanded = terminalFor(interaction.user.id)
      ? '```\n' + `> authorization request\n> tool: ${tick(tool_name)}\n> description: ${tick(description).slice(0, 400)}\n> input:\n${tick(prettyInput).slice(0, 1300)}` + '\n```'
      : `[PRTS] Authorization request: ${tool_name}\n\n` + `tool_name: ${tool_name}\n` + `description: ${description}\n` + `input_preview:\n${prettyInput}`
    const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder().setCustomId(`perm:allow:${request_id}`).setLabel('Allow').setEmoji('✅').setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId(`perm:deny:${request_id}`).setLabel('Deny').setEmoji('❌').setStyle(ButtonStyle.Danger),
    )
    await interaction.update({ content: expanded, components: [row] }).catch(() => {})
    return
  }

  void emit({
    method: 'notifications/claude/channel/permission',
    params: { request_id, behavior },
  })
  pendingPermissions.delete(request_id)
  const label = behavior === 'allow' ? '✅ Authorization granted. Proceeding without hesitation.' : '❌ Authorization denied. The request has been cancelled.'
  // Replace buttons with the outcome so the same request can't be answered
  // twice and the chat history shows what was chosen.
  await interaction.update({ content: `${interaction.message.content}\n\n${label}`, components: [] }).catch(() => {})
})

// A running /log also takes edits: PRTS's slash answers replace its "thinking…" message.
client.on('messageUpdate', (_old, msg) => {
  recordEditForLog(msg as Message).catch(e => process.stderr.write(`prts log: ${e}\n`))
})

client.on('messageCreate', msg => {
  // A running /log records every message in its channel, PRTS's own replies included.
  recordForLog(msg).catch(e => process.stderr.write(`prts log: ${e}\n`))
  if (msg.author.bot) return
  handleInbound(msg).catch(e => process.stderr.write(`discord: handleInbound failed: ${e}\n`))
})

const offlineNoticeAt = new Map<string, number>()

// A plain message Claude never answers (session stuck, usage limit reached)
// gets one notice after 2 minutes, sharing the once-per-10-minutes limit above.
const PLAIN_SLOW_MS = 2 * 60_000
const PLAIN_SLOW_TEXT =
  '[PRTS] Processing is taking longer than expected.\n' +
  'The narrative core may be busy or temporarily offline (for example, its usage limit has been reached). ' +
  'If an answer arrives, it will follow. Otherwise, please try again later. I apologize for the inconvenience.'

function watchPlainReply(msg: Message, chat_id: string, cfg: AiConfig): void {
  const sentAt = Date.now()
  setTimeout(() => {
    if ((lastReplyAt.get(chat_id) ?? 0) >= sentAt) return
    if (Date.now() - (offlineNoticeAt.get(chat_id) ?? 0) <= 10 * 60_000) return
    offlineNoticeAt.set(chat_id, Date.now())
    const text = !aiAvailable(cfg, aiOnline()) ? offlineText(msg.author.id) : firstIsApi(cfg) ? SLOW_API_TEXT.replace('replace this notice', 'follow') : PLAIN_SLOW_TEXT
    void msg.reply({ content: text, allowedMentions: { repliedUser: false } }).catch(() => {})
  }, PLAIN_SLOW_MS).unref()
}

const fmtSpan = (ms: number) => {
  const m = Math.floor(ms / 60_000)
  const d = Math.floor(m / 1440),
    h = Math.floor((m % 1440) / 60)
  return d > 0 ? `${d} d ${h} h` : h > 0 ? `${h} h ${m % 60} min` : `${m} min`
}
const rel = (t: number) => `<t:${Math.floor(t / 1000)}:R>`

async function handleStatus(interaction: ChatInputCommandInteraction): Promise<void> {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral })
  const waiting = [...slashChats.values()].filter(s => !s.answered).length
  const online = aiOnline()
  const started = online ? await narratorStartedAt() : null
  // One line per distinct backend list: /prts and modules usually share one, so it is listed once.
  // Each backend in priority order with its state; the one answering now is marked "answering".
  const routes = new Map<string, string[]>()
  for (const { who, cfg } of [{ who: '/prts', cfg: CORE_AI }, ...MODULES.filter(m => m.ai).map(m => ({ who: m.name, cfg: m.ai! }))]) {
    const chain = chainFor(cfg)
    const first = planFor(cfg)[0]
    const parts: string[] = []
    for (const r of chain) {
      let state: string
      if (r.kind === 'claude-code') state = !online ? 'offline' : failover.active ? `not answering, retry in ${fmtSpan(Math.max(0, failover.retryAt - Date.now()))}` : 'online'
      else if (!r.ready) state = r.why ?? 'not set up'
      else if (routeHealth.isDown(r)) state = `failed, retry in ${fmtSpan(Math.max(0, routeHealth.downUntil(r) - Date.now()))}`
      else {
        const check = await probe(r.kind, r.cfg)
        state = /not reachable|no API key|answered \d/.test(check) ? 'not reachable' : r.kind === 'anthropic' ? 'key set' : 'reachable'
      }
      parts.push(`${r.label}${r.kind === 'openai-compatible' && r.cfg.webSearch ? ' + web search' : ''} (${first?.id === r.id ? `answering, ${state}` : state})`)
    }
    const line = parts.join(' → ') || 'no backend switched on'
    routes.set(line, [...(routes.get(line) ?? []), who])
  }
  const ok = aiAvailable(CORE_AI, online)
  // A system readout, like the PRTS terminal: one "> key  value" line each, nothing clickable needed.
  const pad = (k: string) => `> ${k}`.padEnd(18)
  const host = guard && cleared(interaction.user.id, 'ai') ? ` · host ${guard.holder.host}` : ''
  const readout = [
    '> self-verification...',
    `${pad('terminal')}operational · uptime ${fmtSpan(Date.now() - botStartedAt)}${host}`,
    `${pad('narrative core')}${online ? `online${started ? ` · uptime ${fmtSpan(Date.now() - started)}` : ''}` : 'offline'}`,
    ...[...routes].map(([line, who]) => `${pad(who.join(', '))}${line}`),
    `${pad('last reply')}${lastAnyReplyAt ? `${fmtSpan(Date.now() - lastAnyReplyAt)} ago` : 'none since start-up'}`,
    `${pad('requests')}${waiting} waiting`,
    '',
    ok ? '> all systems operational.' : 'error: narrative core not responding. instant functions remain operational.',
  ]
  const e = new EmbedBuilder()
    .setColor(ok ? COLOR.info : COLOR.warn)
    .setTitle('System status report')
    .setFooter({ text: 'Primitive Rhodes Island Terminal Service · Is there anything else? I am always happy to help.' })
  if (terminalFor(interaction.user.id)) e.setDescription('```\n' + readout.join('\n').replace(/```/g, '') + '\n```')
  // The classic card (/preferences terminal on: false).
  else
    e.setDescription(
      ok
        ? 'Self-verification complete. System logic is functioning correctly. All systems operational.'
        : 'Self-verification complete. The narrative core is not responding; instant functions remain operational.',
    ).addFields(
      { name: 'Terminal (instant commands)', value: `Operational · uptime ${fmtSpan(Date.now() - botStartedAt)}${host ? ` · running on **${guard!.holder.host}**` : ''}` },
      { name: 'Narrative core', value: online ? `Online${started ? ` · uptime ${fmtSpan(Date.now() - started)}` : ''}` : 'Offline' },
      { name: 'AI answers', value: [...routes].map(([line, who]) => `${who.join(' and ')}: ${line}`).join('\n') },
      { name: 'Activity', value: `Last reply ${lastAnyReplyAt ? rel(lastAnyReplyAt) : 'none since start-up'} · ${waiting} request${waiting === 1 ? '' : 's'} awaiting an answer` },
    )
  await interaction.editReply({ embeds: [e] })
}

const refusedAt = new Map<string, number>()

async function handleInbound(msg: Message): Promise<void> {
  const result = await gate(msg)

  if (result.action === 'drop') return

  if (result.action === 'refuse') {
    // Once per 10 minutes per person and reason, so a refusal never turns into spam.
    if (Date.now() - (refusedAt.get(result.key) ?? 0) < 10 * 60_000) return
    refusedAt.set(result.key, Date.now())
    if (refusedAt.size > 2000) for (const [k, t] of refusedAt) if (Date.now() - t > 10 * 60_000) refusedAt.delete(k)
    await msg.reply({ content: result.text, allowedMentions: { repliedUser: false } }).catch(() => {})
    return
  }

  if (result.action === 'pair') {
    const lead = result.isResend ? '[PRTS] Identity verification still pending.' : '[PRTS] Identity verification required. This terminal does not recognize you yet.'
    try {
      await msg.reply(`${lead}\nPlease give this code to the Rhodes Island administrator, who will run:\n\n/discord:access pair ${result.code}`)
    } catch (err) {
      process.stderr.write(`prts bot: failed to send pairing code: ${err}\n`)
    }
    return
  }

  const chat_id = msg.channelId

  if (msg.channel.type === ChannelType.DM) {
    dmChannelUsers.set(chat_id, msg.author.id)
  }

  // Permission-reply intercept: if this looks like "yes xxxxx" for a
  // pending permission request, emit the structured event instead of
  // relaying as chat. The sender is already gate()-approved at this point
  // (non-allowlisted senders were dropped above), so we trust the reply.
  const permMatch = cleared(msg.author.id, 'narrator.permissions') ? PERMISSION_REPLY_RE.exec(msg.content) : null
  if (permMatch) {
    void emit({
      method: 'notifications/claude/channel/permission',
      params: {
        request_id: permMatch[2]!.toLowerCase(),
        behavior: permMatch[1]!.toLowerCase().startsWith('y') ? 'allow' : 'deny',
      },
    })
    const emoji = permMatch[1]!.toLowerCase().startsWith('y') ? '✅' : '❌'
    void msg.react(emoji).catch(() => {})
    return
  }

  // A module may answer a message itself (for example a roleplay message from someone with no character).
  if (result.mod?.intercept) {
    const owner = msg.channel.isThread() ? (msg.channel.parentId ?? msg.channelId) : msg.channelId
    const own = result.mod.intercept(msg, owner)
    if (own === 'drop') return
    if (own) {
      await msg.reply({ ...(typeof own === 'string' ? { content: own } : own), allowedMentions: { repliedUser: false } }).catch(() => {})
      return
    }
  }

  // Nobody can answer: say so once per channel per 10 minutes, then stay quiet.
  if (!aiAvailable(aiFor(result.mod), aiOnline())) {
    const last = offlineNoticeAt.get(chat_id) ?? 0
    if (Date.now() - last > 10 * 60_000) {
      offlineNoticeAt.set(chat_id, Date.now())
      await msg.reply({ content: offlineText(msg.author.id), allowedMentions: { repliedUser: false } }).catch(() => {})
    }
    return
  }

  // Typing indicator — signals "processing" until we reply (or ~10s elapses).
  if ('sendTyping' in msg.channel) {
    void msg.channel.sendTyping().catch(() => {})
  }

  // Ack reaction — lets the user know we're processing. Fire-and-forget.
  // Default is a satellite dish ("signal received"), in keeping with a terminal service; ackReaction '' turns it off.
  const access = result.access
  if (access.ackReaction !== '') {
    void msg.react(access.ackReaction ?? '\u{1F4E1}').catch(() => {})
  }

  // A message in a module's channel: the module may add attributes for the AI.
  const ownerChannel = msg.channel.isThread() ? (msg.channel.parentId ?? msg.channelId) : msg.channelId
  const modMeta = result.mod ? { ...(result.mod.onMessage?.(msg, ownerChannel) ?? {}), module: result.mod.name } : {}

  // Attachments are listed (name/type/size) but not downloaded — the model
  // calls download_attachment when it wants them. Keeps the notification
  // fast and avoids filling inbox/ with images nobody looked at.
  const atts: string[] = []
  for (const att of msg.attachments.values()) {
    const kb = (att.size / 1024).toFixed(0)
    atts.push(`${safeAttName(att)} (${att.contentType ?? 'unknown'}, ${kb}KB)`)
  }

  // When the message is a reply, tell Claude what it answers (author, text, attachments).
  let replyMeta: Record<string, string> = {}
  // Images for API backends: this message's, then the replied-to message's ("what is this?").
  let images = imageRefs([...msg.attachments.values()])
  if (msg.reference?.messageId) {
    try {
      const ref = await msg.fetchReference()
      images = [...images, ...imageRefs([...ref.attachments.values()])]
      const clean = (v: string) => v.replace(/[\r\n;]+/g, ' ').slice(0, 600)
      const around = await contextBefore(msg.channel, ref.id)
      replyMeta = {
        ...(around ? { reply_context_before: around } : {}),
        reply_to_message_id: ref.id,
        reply_to_user: ref.author.username,
        ...(ref.content ? { reply_to_text: clean(ref.content) } : {}),
        ...(ref.attachments.size ? { reply_to_attachments: [...ref.attachments.values()].map(a => `${safeAttName(a)} (${a.contentType ?? 'unknown'})`).join('; ') } : {}),
      }
    } catch {}
  }

  // Attachment listing goes in meta only — an in-content annotation is
  // forgeable by any allowlisted sender typing that string.
  const content = msg.content || (atts.length > 0 ? '(attachment)' : '')

  emit({
    method: 'notifications/claude/channel',
    params: {
      content,
      meta: {
        chat_id,
        message_id: msg.id,
        user: msg.author.username,
        user_id: msg.author.id,
        ts: msg.createdAt.toISOString(),
        ...modMeta,
        ...(atts.length > 0 ? { attachment_count: String(atts.length), attachments: atts.join('; ') } : {}),
        ...replyMeta,
      },
      images,
    },
  }).catch(err => {
    process.stderr.write(`prts bot: failed to deliver inbound to Claude: ${err}\n`)
  })
  watchPlainReply(msg, chat_id, aiFor(result.mod))
}

// Every gateway login of this copy, for the login watch (resumes after a short drop are not logins).
client.on('shardReady', () => guard?.countLogin())

// The bot's owner is clearance 8: the application owner, or the owner of the team that owns it
// (other team members get their level like anyone else).
// Retried every 5 minutes until Discord answers.
async function loadOwners(): Promise<void> {
  try {
    const app = await client.application!.fetch()
    const o: any = app.owner
    const ids: string[] = o && 'ownerId' in o ? [o.ownerId] : o?.id ? [o.id] : []
    clearanceStore.setOwners(ids.filter(Boolean))
    process.stderr.write(`prts bot: clearance: ${ids.length} owner(s) at level 9 (special permissions)\n`)
  } catch (e) {
    process.stderr.write(`prts bot: could not read the application owner (${e}); retrying in 5 minutes\n`)
    setTimeout(() => void loadOwners(), 5 * 60_000).unref()
  }
}

client.once('clientReady', c => {
  process.stderr.write(`prts bot: gateway connected as ${c.user.tag}\n`)
  guard?.start()
  void registerSlashCommands(c.application?.id ?? c.user.id)
  void loadOwners()
  for (const m of MODULES) void Promise.resolve(m.init?.(client)).catch(e => process.stderr.write(`prts bot: module ${m.name} init failed: ${e}\n`))
  startReminders(client)
  startStoryRefresh(client)
  startAnnouncements(client)
  // Custom emoji (class icons, LMD, materials...) on PRTS's own application: learn their ids,
  // upload missing ones slowly. Materials join once the game data is loaded.
  const emojiSync = () => {
    if (arkPlusData.plus) registerItemEmoji(arkPlusData.materialIcons(arkPlusData.plus))
    void syncEmoji(c.application as any).catch(e => process.stderr.write(`prts bot: emoji sync failed: ${e}\n`))
    // Faction emblems for /operator footers, checked on the wiki ahead of time.
    void import('./ark/data.ts').then(d => prefetchWikiImages([...new Set((d.data?.ops ?? []).map(o => o.faction).filter(Boolean))].flatMap(f => emblemFiles(f))))
  }
  setTimeout(emojiSync, 5_000).unref?.()
  setTimeout(emojiSync, 3 * 60_000).unref?.()
  setInterval(emojiSync, 24 * 3600_000).unref?.()
  // The member list shows PRTS's state like a system tray: all systems, or instant functions only.
  let shown = ''
  const presence = () => {
    const state = aiAvailable(CORE_AI, aiOnline()) ? 'All systems operational.' : 'Narrative core offline. Instant functions operational.'
    if (state === shown) return
    shown = state
    c.user.setPresence({ activities: [{ name: 'PRTS', type: ActivityType.Custom, state }], status: state.startsWith('All') ? 'online' : 'idle' })
  }
  presence()
  setInterval(presence, 30_000).unref?.()
})

if (DRY_RUN) {
  // --dry-run --json: the full command list as JSON (tools/docs-check.ts compares it with the docs).
  if (process.argv.includes('--json')) {
    process.stdout.write(`${JSON.stringify(SLASH_COMMANDS.map((c: any) => (typeof c.toJSON === 'function' ? c.toJSON() : c)))}\n`)
    process.exit(0)
  }
  const names = SLASH_COMMANDS.map((c: any) => (c.type === 3 ? `"${c.name}"` : `/${c.name}`))
  process.stdout.write(
    `prts bot (dry run): ${SLASH_COMMANDS.length} commands: ${names.join(' ')}\n` +
      `  /prts: ${describeBackend(CORE_AI)} · modules: ${MODULES.map(m => m.name).join(', ') || 'none'} · token: ${TOKEN ? 'set' : 'not set'}\n` +
      MODULES.filter(m => m.ai)
        .map(m => `  ${m.name}: ${describeBackend(m.ai!)}\n`)
        .join(''),
  )
  process.exit(0)
}

// logs/instance.json: where PRTS runs, for PRTS Control (state: running | waiting | elsewhere | stopped).
function instanceStatus(state: string, extra: Record<string, unknown> = {}): void {
  try {
    const dir = join(import.meta.dir, '..', 'logs')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'instance.json'), JSON.stringify({ state, at: Date.now(), ...extra }) + '\n')
  } catch {}
}

// windows/takeover-bot.bat and linux/takeover.sh leave logs/takeover.once: take over this one time.
function takeoverOnce(): boolean {
  const f = join(import.meta.dir, '..', 'logs', 'takeover.once')
  try {
    statSync(f)
    rmSync(f, { force: true })
    return true
  } catch {
    return false
  }
}

// One copy at a time, across computers: check the terminal registry before connecting (src/instance.ts).
{
  const ver = (() => {
    try {
      return String(JSON.parse(readFileSync(join(import.meta.dir, '..', 'package.json'), 'utf8')).version ?? '')
    } catch {
      return ''
    }
  })()
  const log = (s: string) => process.stderr.write(`prts bot: ${s}\n`)
  const out = await claimInstance({
    api: restApi(TOKEN!),
    me: thisCopy(ver),
    mode: takeoverOnce() ? 'takeover' : readMode(process.env, process.argv),
    log,
    channel: process.env.PRTS_INSTANCE_CHANNEL?.trim() || undefined,
    ownerId: process.env.PRTS_OWNER_ID?.trim() || undefined,
    onWaiting: other => instanceStatus('waiting', { host: other.host }),
  })
  if (out.ok === false) {
    log(`not starting: PRTS is running on ${out.other.host} (${out.reason}).`)
    log('To run it here instead, stop PRTS on that device first, or start this one with --takeover (PRTS_DUPLICATE=takeover).')
    instanceStatus('elsewhere', { host: out.other.host, why: out.reason })
    process.exit(EXIT_OTHER_COPY)
  }
  guard = out.guard
  instanceStatus('running', { host: guard?.holder.host ?? '', registry: !!guard })
  if (guard) {
    guard.onStop = why => {
      instanceStatus('elsewhere', { why })
      shutdown(EXIT_OTHER_COPY)
    }
    await guard.watchLogins()
  }
}

client.login(TOKEN).catch(err => {
  process.stderr.write(`prts bot: login failed: ${err}
`)
  process.exit(1)
})
