// One copy of PRTS at a time, even across computers.
//
// Two bots logged in with the same token both receive every command, so they
// answer twice, fight over buttons and leave cards that stop working. The
// bridge port (bot.ts) already stops a second copy on the same computer; this
// file covers copies on other computers (or in Docker), using Discord itself
// as the shared place:
//
// - The lock is one pinned PRTS message in the bot owner's DMs (or in
//   PRTS_INSTANCE_CHANNEL). It names the copy that runs now and when it last
//   checked in. The running copy edits it every minute (heartbeat).
// - Before logging in to the gateway, a new copy reads the lock over REST. No
//   lock, or a lock that has not been updated for 3 minutes: it takes over.
// - A live copy elsewhere: by default (PRTS_DUPLICATE=ask) the new copy posts a
//   card in the same place with "Switch to <new>" / "Keep <old>" buttons and
//   waits, without connecting to the gateway. The running copy (the only one
//   connected) answers the buttons: switch = it hands the lock over and stops,
//   keep = the new copy gives up. PRTS_DUPLICATE=takeover (or --takeover)
//   switches without asking; refuse just exits.
// - A copy that gives up or is switched off exits with EXIT_OTHER_COPY (4), so
//   systemd and start-bot.bat do not restart it.
// - Old copies without this file cannot be seen this way. They still show up
//   when two copies answer the same command ("Interaction has already been
//   acknowledged", Discord code 40060): noteDoubleAnswer() warns about it.
//
// Nothing here needs extra permissions or intents: the bot can always read and
// edit its own messages in a DM with its owner.

import { REST, Routes, ButtonStyle, ComponentType, MessageFlags, type ButtonInteraction, type APIEmbed } from 'discord.js'
import { hostname } from 'os'
import { randomBytes } from 'crypto'
import { ROOT } from './paths.ts'
import { COLOR, FOOTER } from './theme.ts'

/** Exit code for "another PRTS copy runs, so this one stopped": supervisors must not restart it. */
export const EXIT_OTHER_COPY = 4

export const BEAT_MS = 60_000
/** A lock not updated for this long belongs to a copy that is gone (crash, power cut, no network). */
export const STALE_MS = 3 * 60_000
/** How long a new copy waits for an answer on its switch card. */
export const WAIT_MS = 10 * 60_000
/** With takeover, how long to wait for the running copy to hand over before giving up. */
export const TAKEOVER_WAIT_MS = STALE_MS + BEAT_MS
export const POLL_MS = 5_000
/** After "Keep", the same install does not ask again for this long (stops restart loops from re-asking). */
export const DECLINE_QUIET_MS = 60 * 60_000

const LOCK_MARK = 'prts-lock '
const CARD_MARK = 'prts-switch '

export type Mode = 'ask' | 'takeover' | 'refuse'

/** One running (or starting) copy of the bot. `host` + `path` name the install, `id` this process. */
export type Copy = { id: string; host: string; path: string; ver: string }

export type Lock = Copy & {
  v: 1
  since: number
  /** Last check-in. 0 = released by a clean shutdown. */
  beat: number
  /** The switch request this lock was handed to. */
  handoff?: string
}

export type SwitchReq = Copy & {
  v: 1
  req: string
  at: number
  force: boolean
  state: 'pending' | 'switched' | 'kept' | 'expired'
  /** The copy that was running when the card was posted. */
  from: string
}

export function readMode(env: Record<string, string | undefined>, argv: string[]): Mode {
  if (argv.includes('--takeover')) return 'takeover'
  const m = (env.PRTS_DUPLICATE ?? 'ask').trim().toLowerCase()
  return m === 'takeover' || m === 'refuse' ? m : 'ask'
}

export function thisCopy(ver: string): Copy {
  return { id: randomBytes(6).toString('hex'), host: process.env.PRTS_INSTANCE_NAME?.trim() || hostname(), path: ROOT, ver }
}

export const sameInstall = (a: Copy, b: Copy) => a.host === b.host && a.path === b.path
export const isLive = (l: Lock, now: number) => l.beat > 0 && now - l.beat < STALE_MS
export const where = (c: Copy) => `**${c.host}**`

function parse<T>(text: string | undefined, mark: string): T | null {
  if (!text?.startsWith(mark)) return null
  try {
    const o = JSON.parse(text.slice(mark.length))
    return o && o.v === 1 ? (o as T) : null
  } catch {
    return null
  }
}
type Msg = { id: string; author?: { id: string }; embeds?: APIEmbed[]; timestamp?: string }
export const lockOf = (m: Msg) => parse<Lock>(m.embeds?.[0]?.footer?.text, LOCK_MARK)
export const reqOf = (m: Msg) => parse<SwitchReq>(m.embeds?.[0]?.footer?.text, CARD_MARK)

const ts = (ms: number) => `<t:${Math.floor(ms / 1000)}:R>`

export function lockEmbed(l: Lock): APIEmbed {
  const live = l.beat > 0
  return {
    color: live ? COLOR.info : COLOR.dim,
    author: { name: 'PRTS · Terminal Registry' },
    title: live ? 'Active terminal' : 'No terminal active',
    description: live
      ? `PRTS is running on ${where(l)}.\nOnline since ${ts(l.since)} · last check-in ${ts(l.beat)}\n\n` +
        'Only one copy of PRTS may run at a time. A copy started on another device asks here before taking over.'
      : `PRTS on ${where(l)} shut down ${ts(l.since)}. The next device to start PRTS takes over.`,
    fields: [{ name: 'Device', value: `${l.host} · \`${l.path.slice(-200)}\`${l.ver ? ` · v${l.ver}` : ''}` }],
    footer: { text: LOCK_MARK + JSON.stringify(l) },
  }
}

export function cardBody(r: SwitchReq, running: Copy) {
  const text: Record<SwitchReq['state'], string> = {
    pending: r.force
      ? `PRTS is running on ${where(running)}. ${where(r)} was started with takeover, so ${where(running)} hands over at its next check-in.`
      : `PRTS is running on ${where(running)}, and ${where(r)} is starting it too.\n` + 'Two copies would answer every command twice. Which device should run PRTS?',
    switched: `Switched. PRTS is running on ${where(r)}; ${where(running)} has stopped.`,
    kept: `Kept. PRTS is running on ${where(running)}; ${where(r)} did not start.`,
    expired: `No answer in time. PRTS is running on ${where(running)}; ${where(r)} did not start.`,
  }
  const embed: APIEmbed = {
    color: r.state === 'pending' ? COLOR.warn : COLOR.dim,
    author: { name: 'PRTS · Terminal Registry' },
    title: r.state === 'pending' ? 'Duplicate terminal detected' : 'Duplicate terminal resolved',
    description: text[r.state],
    fields: [{ name: 'Starting device', value: `${r.host} · \`${r.path.slice(-200)}\`${r.ver ? ` · v${r.ver}` : ''}` }],
    footer: { text: CARD_MARK + JSON.stringify(r) },
  }
  const components =
    r.state === 'pending' && !r.force
      ? [
          {
            type: ComponentType.ActionRow,
            components: [
              { type: ComponentType.Button, style: ButtonStyle.Danger, custom_id: `instance:switch:${r.req}`, label: `Run on ${r.host}`.slice(0, 80) },
              { type: ComponentType.Button, style: ButtonStyle.Secondary, custom_id: `instance:keep:${r.req}`, label: `Keep on ${running.host}`.slice(0, 80) },
            ],
          },
        ]
      : []
  return { embeds: [embed], components, allowed_mentions: { parse: [] } }
}

/** What instance.ts needs from Discord. restApi() is the real one; tests pass a fake. */
export interface LockApi {
  me(): Promise<{ botId: string; owners: string[] }>
  openChannel(ownerId: string): Promise<string>
  pins(ch: string): Promise<Msg[]>
  recent(ch: string, limit: number): Promise<Msg[]>
  get(ch: string, id: string): Promise<Msg>
  create(ch: string, body: object): Promise<Msg>
  edit(ch: string, id: string, body: object): Promise<Msg>
  pin(ch: string, id: string): Promise<void>
  remove(ch: string, id: string): Promise<void>
  /** GET /gateway/bot: logins (identifies) this token has left in the current window. */
  logins(): Promise<{ remaining: number; resetAfter: number }>
}

export function restApi(token: string): LockApi {
  const rest = new REST({ version: '10' }).setToken(token)
  return {
    async me() {
      const [u, app] = (await Promise.all([rest.get(Routes.user()), rest.get(Routes.currentApplication())])) as [any, any]
      const owners = app.team ? (app.team.members ?? []).map((m: any) => m.user.id) : [app.owner?.id]
      if (app.team?.owner_user_id) owners.unshift(app.team.owner_user_id)
      return { botId: u.id, owners: [...new Set(owners.filter(Boolean) as string[])] }
    },
    async openChannel(ownerId) {
      return ((await rest.post(Routes.userChannels(), { body: { recipient_id: ownerId } })) as any).id
    },
    pins: async ch => (await rest.get(Routes.channelPins(ch))) as Msg[],
    recent: async (ch, limit) => (await rest.get(Routes.channelMessages(ch), { query: new URLSearchParams({ limit: String(limit) }) })) as Msg[],
    get: async (ch, id) => (await rest.get(Routes.channelMessage(ch, id))) as Msg,
    create: async (ch, body) => (await rest.post(Routes.channelMessages(ch), { body })) as Msg,
    edit: async (ch, id, body) => (await rest.patch(Routes.channelMessage(ch, id), { body })) as Msg,
    pin: async (ch, id) => void (await rest.put(Routes.channelPin(ch, id))),
    remove: async (ch, id) => void (await rest.delete(Routes.channelMessage(ch, id))),
    async logins() {
      const g = ((await rest.get(Routes.gatewayBot())) as any).session_start_limit
      return { remaining: Number(g.remaining), resetAfter: Number(g.reset_after) }
    },
  }
}

const older = (a: Msg, b: Msg) => (BigInt(a.id) < BigInt(b.id) ? a : b)

export type Deps = {
  api: LockApi
  me: Copy
  mode: Mode
  log: (s: string) => void
  now?: () => number
  sleep?: (ms: number) => Promise<void>
  /** PRTS_INSTANCE_CHANNEL: a channel id to use instead of the owner's DMs. */
  channel?: string
  /** PRTS_OWNER_ID: extra user allowed to press the switch buttons (and DM target when the app has no owner). */
  ownerId?: string
  /** Told while this copy waits for an answer in Discord (PRTS Control shows it). */
  onWaiting?: (running: Copy) => void
}

export type Outcome = { ok: true; guard: Guard | null } | { ok: false; reason: string; other: Copy }

/**
 * Runs before the gateway login. Resolves with ok: true when this copy may
 * start (it then holds the lock), or ok: false when another copy keeps running.
 * When Discord cannot be reached for the check, it lets the bot start (fail
 * open) and says so: refusing would also stop the only copy.
 */
export async function claimInstance(d: Deps): Promise<Outcome> {
  const now = d.now ?? Date.now
  const sleep = d.sleep ?? (ms => new Promise(r => setTimeout(r, ms)))
  let ch: string, botId: string, owners: string[]
  try {
    const who = await d.api.me()
    botId = who.botId
    owners = [...new Set([...(d.ownerId ? [d.ownerId] : []), ...who.owners])]
    const target = d.channel || owners[0]
    if (!target) throw new Error('the application has no owner to DM; set PRTS_OWNER_ID or PRTS_INSTANCE_CHANNEL')
    ch = d.channel || (await d.api.openChannel(target))
  } catch (e) {
    d.log(`could not check for other PRTS copies (${String(e).slice(0, 200)}); starting anyway`)
    return { ok: true, guard: null }
  }

  const findLock = async (): Promise<Msg | null> => {
    const mine = (m: Msg) => m.author?.id === botId && lockOf(m) !== null
    let found = (await d.api.pins(ch).catch(() => [] as Msg[])).filter(mine)
    if (!found.length) found = (await d.api.recent(ch, 50).catch(() => [] as Msg[])).filter(mine)
    if (!found.length) return null
    const keep = found.reduce(older)
    for (const m of found) if (m.id !== keep.id) await d.api.remove(ch, m.id).catch(() => {})
    return keep
  }

  const fresh = (): Lock => ({ v: 1, ...d.me, since: now(), beat: now() })
  const claim = async (msgId: string | null): Promise<{ msgId: string; lock: Lock } | null> => {
    const lock = fresh()
    if (msgId) await d.api.edit(ch, msgId, { embeds: [lockEmbed(lock)] })
    else {
      const m = await d.api.create(ch, { embeds: [lockEmbed(lock)], allowed_mentions: { parse: [] } })
      await d.api.pin(ch, m.id).catch(() => {})
      msgId = m.id
    }
    // Two copies starting at the same moment: the oldest lock message and the last write win, so re-read.
    await sleep(2_000)
    const back = await findLock()
    const holder = back && lockOf(back)
    if (back && holder?.id === d.me.id) return { msgId: back.id, lock: holder }
    if (back && back.id !== msgId) await d.api.remove(ch, msgId).catch(() => {})
    return null
  }

  for (let attempt = 0; attempt < 3; attempt++) {
    let msg: Msg | null
    try {
      msg = await findLock()
    } catch (e) {
      d.log(`could not read the PRTS terminal registry (${String(e).slice(0, 200)}); starting anyway`)
      return { ok: true, guard: null }
    }
    const lock = msg && lockOf(msg)
    // Free, gone, or our own install restarting (the bridge port already rules out two copies in one install).
    if (!msg || !lock || !isLive(lock, now()) || sameInstall(lock, d.me)) {
      const got = await claim(msg?.id ?? null).catch(e => {
        d.log(`could not write the PRTS terminal registry (${String(e).slice(0, 200)}); starting anyway`)
        return { msgId: '', lock: fresh() }
      })
      if (got) {
        if (lock && isLive(lock, now()) === false && !sameInstall(lock, d.me) && lock.beat > 0)
          d.log(`took over from ${lock.host}, which stopped checking in ${Math.round((now() - lock.beat) / 60000)} min ago`)
        return { ok: true, guard: got.msgId ? new Guard(d, ch, got.msgId, owners, got.lock) : null }
      }
      continue // lost a race: look again
    }
    return await askOrWait(d, ch, msg, lock, findLock, claim, owners, now, sleep)
  }
  const last = await findLock().catch(() => null)
  const other = (last && lockOf(last)) || { ...d.me, host: 'another device' }
  return { ok: false, reason: 'another copy kept claiming the registry', other }
}

async function askOrWait(
  d: Deps,
  ch: string,
  lockMsg: Msg,
  running: Lock,
  findLock: () => Promise<Msg | null>,
  claim: (id: string | null) => Promise<{ msgId: string; lock: Lock } | null>,
  owners: string[],
  now: () => number,
  sleep: (ms: number) => Promise<void>,
): Promise<Outcome> {
  const since = Math.round((now() - running.since) / 60000)
  d.log(`PRTS is already running on ${running.host} (${running.path}, online ${since} min)`)
  if (d.mode === 'refuse') return { ok: false, reason: 'PRTS_DUPLICATE=refuse', other: running }

  // A "Keep" from the last hour for this same install: do not ask again (supervisors that restart it anyway).
  const recent = await d.api.recent(ch, 30).catch(() => [] as Msg[])
  const quiet = recent.map(reqOf).find(r => r && sameInstall(r, d.me) && r.state === 'kept' && now() - r.at < DECLINE_QUIET_MS)
  if (quiet && d.mode === 'ask') return { ok: false, reason: 'you chose to keep the other copy less than an hour ago', other: running }

  const req: SwitchReq = { v: 1, ...d.me, req: randomBytes(6).toString('hex'), at: now(), force: d.mode === 'takeover', state: 'pending', from: running.id }
  const card = await d.api.create(ch, cardBody(req, running)).catch(e => {
    d.log(`could not post the switch request (${String(e).slice(0, 200)})`)
    return null
  })
  if (!card) return { ok: false, reason: 'could not ask which copy should run', other: running }
  d.onWaiting?.(running)
  d.log(
    req.force
      ? `takeover requested; waiting for ${running.host} to hand over`
      : `asked in Discord whether to switch to ${d.me.host}; waiting up to ${WAIT_MS / 60000} min (start with --takeover to switch without asking)`,
  )
  const setCard = (state: SwitchReq['state']) => d.api.edit(ch, card.id, cardBody({ ...req, state }, running)).catch(() => {})

  const limit = now() + (req.force ? TAKEOVER_WAIT_MS : WAIT_MS)
  while (now() < limit) {
    await sleep(POLL_MS)
    const cur = await d.api.get(ch, lockMsg.id).catch(() => null)
    const l = cur && lockOf(cur)
    if (!cur || !l || l.handoff === req.req || !isLive(l, now())) {
      const got = await claim(cur ? lockMsg.id : null).catch(() => null)
      if (!got) continue
      if (cur && l && l.handoff !== req.req)
        await setCard('switched') // the old copy just went quiet
      else if (req.force) await setCard('switched')
      d.log(`switched: PRTS is running on ${d.me.host}; ${running.host} has stopped`)
      return { ok: true, guard: new Guard(d, ch, got.msgId, owners, got.lock) }
    }
    if (l.id !== running.id) {
      // A third copy took over meanwhile: start over against that one.
      await setCard('expired')
      return { ok: false, reason: `${l.host} took over while this copy was waiting`, other: l }
    }
    const c = await d.api.get(ch, card.id).catch(() => null)
    const r = c && reqOf(c)
    if (r?.state === 'kept') return { ok: false, reason: `you chose to keep ${running.host}`, other: running }
    if (!c) return { ok: false, reason: 'the switch request was deleted', other: running }
  }
  await setCard('expired')
  return { ok: false, reason: req.force ? `${running.host} did not hand over` : 'nobody answered the switch request', other: running }
}

/**
 * Held by the copy that runs: keeps the lock fresh, answers switch buttons,
 * honours takeover requests, and notices when another copy took the lock.
 */
export class Guard {
  private timer: ReturnType<typeof setInterval> | null = null
  private stopped = false
  private warnedAt = 0
  onStop: (why: string) => void = () => {}

  constructor(
    private d: Deps,
    readonly channel: string,
    readonly lockId: string,
    readonly owners: string[],
    private lock: Lock,
  ) {}

  get holder(): Lock {
    return this.lock
  }

  start(): void {
    this.timer = setInterval(() => void this.beat().catch(e => this.d.log(`registry check-in failed: ${String(e).slice(0, 200)}`)), BEAT_MS)
    this.timer.unref?.()
  }

  private stop(why: string): void {
    if (this.stopped) return
    this.stopped = true
    if (this.timer) clearInterval(this.timer)
    if (this.loginTimer) clearInterval(this.loginTimer)
    this.d.log(why)
    this.onStop(why)
  }

  private write(l: Lock) {
    this.lock = l
    return this.d.api.edit(this.channel, this.lockId, { embeds: [lockEmbed(l)] })
  }

  /** One heartbeat. Exported for tests; start() runs it every minute. */
  async beat(): Promise<void> {
    if (this.stopped) return
    const now = (this.d.now ?? Date.now)()
    const cur = await this.d.api.get(this.channel, this.lockId).catch(e => {
      // Lock message deleted by hand: make a new one rather than run unregistered.
      if (String(e).includes('Unknown Message')) return null
      throw e
    })
    const l = cur && lockOf(cur)
    if (cur && l && l.id !== this.d.me.id) return this.stop(`${l.host} took over the PRTS terminal registry; stopping this copy`)
    if (!cur) {
      const m = await this.d.api.create(this.channel, { embeds: [lockEmbed({ ...this.lock, beat: now })], allowed_mentions: { parse: [] } })
      await this.d.api.pin(this.channel, m.id).catch(() => {})
      ;(this as { lockId: string }).lockId = m.id
      this.lock = { ...this.lock, beat: now }
    } else await this.write({ ...this.lock, beat: now })
    // Takeover requests (cards with force) are answered here, at the next check-in.
    const recent = await this.d.api.recent(this.channel, 15).catch(() => [] as Msg[])
    for (const m of recent) {
      const r = reqOf(m)
      if (r?.force && r.state === 'pending' && r.from === this.d.me.id && now - r.at < TAKEOVER_WAIT_MS) return this.handOver(r)
    }
  }

  private async handOver(r: SwitchReq): Promise<void> {
    await this.write({ ...this.lock, handoff: r.req, beat: 0 })
    this.stop(`handing PRTS over to ${r.host} (${r.force ? 'takeover' : 'switch pressed in Discord'}); stopping this copy`)
  }

  /** Buttons on switch cards (custom id instance:switch|keep:<req>). */
  async handleButton(i: ButtonInteraction): Promise<void> {
    const [, action, reqId] = i.customId.split(':')
    if (!this.owners.includes(i.user.id)) {
      await i.reply({ content: '[PRTS] Insufficient permissions. Only the bot owner can choose which terminal runs.', flags: MessageFlags.Ephemeral })
      return
    }
    const r = reqOf(i.message as unknown as Msg)
    if (!r || r.req !== reqId || r.state !== 'pending' || r.from !== this.d.me.id) {
      await i.reply({ content: '[PRTS] This request is no longer current.', flags: MessageFlags.Ephemeral })
      return
    }
    const state = action === 'switch' ? 'switched' : 'kept'
    await i.update(cardBody({ ...r, state }, this.lock) as never)
    if (state === 'switched') await this.handOver(r)
    else this.d.log(`kept this copy; the copy on ${r.host} will not start`)
  }

  /** Clean shutdown: mark the lock free so the next copy starts at once. */
  async release(): Promise<void> {
    if (this.loginTimer) clearInterval(this.loginTimer)
    if (this.stopped) return
    this.stopped = true
    if (this.timer) clearInterval(this.timer)
    const cur = await this.d.api.get(this.channel, this.lockId).catch(() => null)
    const l = cur && lockOf(cur)
    if (l && l.id !== this.d.me.id) return // someone else holds it now
    await this.write({ ...this.lock, since: (this.d.now ?? Date.now)(), beat: 0 }).catch(() => {})
  }

  // ── Login watch: a hint that the token is used somewhere else ──────────
  // Discord counts every gateway login (identify) of a token per day and
  // reports how many are left. PRTS counts its own logins (shardReady), so a
  // count that falls faster means another program logged in with this token:
  // an old copy, or someone who has the token. Programs that only use the REST
  // API do not log in and cannot be seen this way.
  private base: { remaining: number; resetAt: number } | null = null
  private ours = 0
  private loginTimer: ReturnType<typeof setInterval> | null = null

  /** Call right before client.login(); then countLogin() on every shardReady. */
  async watchLogins(everyMs = 3600_000): Promise<void> {
    await this.rebase().catch(e => this.d.log(`login watch unavailable: ${String(e).slice(0, 200)}`))
    this.loginTimer = setInterval(() => void this.checkLogins().catch(() => {}), everyMs)
    this.loginTimer.unref?.()
  }

  countLogin(): void {
    this.ours++
  }

  private async rebase(): Promise<void> {
    const g = await this.d.api.logins()
    this.base = { remaining: g.remaining, resetAt: (this.d.now ?? Date.now)() + g.resetAfter }
    this.ours = 0
  }

  /** Checks the count once; returns how many logins were not ours (0 when all is well). */
  async checkLogins(): Promise<number> {
    const now = (this.d.now ?? Date.now)()
    const g = await this.d.api.logins()
    const b = this.base
    // No baseline yet, or a new window (the count was refilled): start counting again.
    if (!b || now >= b.resetAt || g.remaining > b.remaining) {
      this.base = { remaining: g.remaining, resetAt: now + g.resetAfter }
      this.ours = 0
      return 0
    }
    const extra = b.remaining - g.remaining - this.ours
    if (extra <= 0) return 0
    this.base = { remaining: g.remaining, resetAt: b.resetAt }
    this.ours = 0
    this.d.log(`${extra} gateway login${extra === 1 ? '' : 's'} with this bot's token did not come from this copy`)
    await this.d.api
      .create(this.channel, {
        embeds: [
          {
            color: COLOR.warn,
            author: { name: 'PRTS · Security Alert' },
            title: 'Unknown connection with this bot token',
            description:
              `Discord counted ${extra} login${extra === 1 ? '' : 's'} with this bot's token that did not come from ${where(this.d.me)}.\n\n` +
              'If you did not start another copy of PRTS (or another program with this token) yourself, someone else may have the token. ' +
              'Reset it in the Discord Developer Portal (Bot → Reset Token), then put the new token in your settings.',
            footer: { text: FOOTER },
          },
        ],
        allowed_mentions: { parse: [] },
      })
      .catch(() => {})
    return extra
  }

  /**
   * Two copies answered the same command (Discord 40060). Only an old copy
   * without this file can cause that once the registry runs, so tell the owner,
   * at most every 6 hours.
   */
  async noteDoubleAnswer(): Promise<void> {
    const now = (this.d.now ?? Date.now)()
    if (now - this.warnedAt < 6 * 3600_000) return
    this.warnedAt = now
    this.d.log('another PRTS copy answered the same command: an old copy (without the duplicate check) is still running somewhere')
    await this.d.api
      .create(this.channel, {
        embeds: [
          {
            color: COLOR.warn,
            author: { name: 'PRTS · Terminal Registry' },
            title: 'Unregistered terminal detected',
            description:
              `PRTS is running on ${where(this.d.me)}, but Discord says another program answered a command first. ` +
              'This usually means an older copy of PRTS (one that does not check in here) is still running on another device, so it cannot be stopped from Discord.\n\n' +
              'Stop it on the device it runs on (for example `windows\\stop-bot.bat`, or `systemctl --user stop prts-bot`), or update it to this version.',
            footer: { text: FOOTER },
          },
        ],
        allowed_mentions: { parse: [] },
      })
      .catch(() => {})
  }
}

/** Discord's "Interaction has already been acknowledged". */
export const ALREADY_ACKNOWLEDGED = 40060
export const isInteractionCallback = (path: string) => /^\/interactions\/\d+\/[^/]+\/callback/.test(path)
