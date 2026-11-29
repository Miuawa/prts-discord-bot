import { expect, test } from 'bun:test'
import { claimInstance, lockOf, reqOf, readMode, isInteractionCallback, STALE_MS, WAIT_MS, BEAT_MS, DECLINE_QUIET_MS, type LockApi, type Copy, type Deps, type Guard } from '../src/instance.ts'

// A pretend Discord: one channel of messages, a clock that only moves when someone sleeps.
function world() {
  let t = 1_000_000_000_000
  let next = 1000n
  const msgs = new Map<string, any>()
  const pinned = new Set<string>()
  let logins = { remaining: 1000, resetAfter: 86_400_000 }
  const hooks: (() => Promise<void> | void)[] = []
  const api: LockApi = {
    me: async () => ({ botId: 'bot', owners: ['owner'] }),
    openChannel: async () => 'dm',
    pins: async () => [...pinned].map(id => msgs.get(id)).filter(Boolean),
    recent: async (_c, limit) => [...msgs.values()].reverse().slice(0, limit),
    get: async (_c, id) => {
      const m = msgs.get(id)
      if (!m) throw new Error('Unknown Message')
      return m
    },
    create: async (_c, body: any) => {
      const id = String(next++)
      const m = { id, author: { id: 'bot' }, embeds: body.embeds, components: body.components }
      msgs.set(id, m)
      return m
    },
    edit: async (_c, id, body: any) => {
      const m = msgs.get(id)
      if (!m) throw new Error('Unknown Message')
      Object.assign(m, body)
      return m
    },
    pin: async (_c, id) => void pinned.add(id),
    remove: async (_c, id) => void (msgs.delete(id), pinned.delete(id)),
    logins: async () => ({ ...logins }),
  }
  const deps = (me: Copy, mode: Deps['mode'] = 'ask'): Deps => ({
    api,
    me,
    mode,
    log: () => {},
    now: () => t,
    sleep: async ms => {
      t += ms
      for (const h of hooks.splice(0)) await h()
    },
  })
  return {
    api,
    msgs,
    pinned,
    deps,
    hooks,
    advance: (ms: number) => (t += ms),
    setLogins: (r: number) => (logins = { ...logins, remaining: r }),
    locks: () => [...msgs.values()].filter(m => lockOf(m)),
    cards: () => [...msgs.values()].filter(m => reqOf(m)),
  }
}

const desktop: Copy = { id: 'd1', host: 'desktop-pc', path: '/home/user/prts-bot', ver: '0.2.4' }
const laptop: Copy = { id: 'l1', host: 'LAPTOP-PC', path: 'C:\\PRTS', ver: '0.2.4' }

async function runningDesktop(w: ReturnType<typeof world>): Promise<Guard> {
  const out = await claimInstance(w.deps(desktop))
  if (!out.ok || !out.guard) throw new Error('desktop should start')
  return out.guard
}

// A fake button press on a card, from `user`.
function press(card: any, action: 'switch' | 'keep', user = 'owner') {
  const r = reqOf(card)!
  const said: string[] = []
  return {
    said,
    i: {
      customId: `instance:${action}:${r.req}`,
      user: { id: user },
      message: card,
      reply: async (p: any) => void said.push(p.content),
      update: async (p: any) => void Object.assign(card, p),
    } as any,
  }
}

test('first copy creates and pins the registry', async () => {
  const w = world()
  const g = await runningDesktop(w)
  expect(w.locks()).toHaveLength(1)
  expect(w.pinned.has(g.lockId)).toBe(true)
  expect(lockOf(w.locks()[0])!.host).toBe('desktop-pc')
})

test('the same install restarting (crash, systemd) takes its own lock back at once', async () => {
  const w = world()
  await runningDesktop(w)
  const out = await claimInstance(w.deps({ ...desktop, id: 'd2' }))
  expect(out.ok).toBe(true)
  expect(lockOf(w.locks()[0])!.id).toBe('d2')
  expect(w.cards()).toHaveLength(0)
})

test('a copy that stopped checking in is taken over without asking', async () => {
  const w = world()
  await runningDesktop(w)
  w.advance(STALE_MS + 1)
  const out = await claimInstance(w.deps(laptop))
  expect(out.ok).toBe(true)
  expect(lockOf(w.locks()[0])!.host).toBe('LAPTOP-PC')
})

test('a clean shutdown frees the registry for the next copy', async () => {
  const w = world()
  const g = await runningDesktop(w)
  await g.release()
  expect(lockOf(w.locks()[0])!.beat).toBe(0)
  const out = await claimInstance(w.deps(laptop))
  expect(out.ok).toBe(true)
  expect(w.cards()).toHaveLength(0)
})

test('refuse mode exits when another computer runs PRTS', async () => {
  const w = world()
  await runningDesktop(w)
  const out = await claimInstance(w.deps(laptop, 'refuse'))
  expect(out.ok).toBe(false)
  if (!out.ok) expect(out.other.host).toBe('desktop-pc')
})

test('ask: pressing Switch stops the running copy and starts the new one', async () => {
  const w = world()
  const g = await runningDesktop(w)
  let stopped = ''
  g.onStop = why => (stopped = why)
  w.hooks.push(async () => {
    const card = w.cards()[0]
    expect(card.components[0].components).toHaveLength(2)
    await g.handleButton(press(card, 'switch').i)
  })
  const out = await claimInstance(w.deps(laptop))
  expect(out.ok).toBe(true)
  expect(stopped).toContain('handing PRTS over')
  expect(lockOf(w.locks()[0])!.id).toBe('l1')
  expect(reqOf(w.cards()[0])!.state).toBe('switched')
  // The old copy's next check-in must not take the lock back.
  await g.beat()
  expect(lockOf(w.locks()[0])!.id).toBe('l1')
})

test('ask: pressing Keep leaves the running copy alone, and the same install does not ask again for an hour', async () => {
  const w = world()
  const g = await runningDesktop(w)
  w.hooks.push(() => g.handleButton(press(w.cards()[0], 'keep').i))
  const out = await claimInstance(w.deps(laptop))
  expect(out.ok).toBe(false)
  expect(lockOf(w.locks()[0])!.id).toBe('d1')
  // Restarted by a supervisor: no second card.
  await g.beat()
  const again = await claimInstance(w.deps({ ...laptop, id: 'l2' }))
  expect(again.ok).toBe(false)
  expect(w.cards()).toHaveLength(1)
  // An hour later it may ask again.
  w.advance(DECLINE_QUIET_MS)
  await g.beat()
  w.hooks.push(() => g.handleButton(press(w.cards().at(-1), 'keep').i))
  await claimInstance(w.deps({ ...laptop, id: 'l3' }))
  expect(w.cards()).toHaveLength(2)
})

test('only the bot owner can press the switch buttons', async () => {
  const w = world()
  const g = await runningDesktop(w)
  let said: string[] = []
  w.hooks.push(async () => {
    const p = press(w.cards()[0], 'switch', 'someone-else')
    await g.handleButton(p.i)
    said = p.said
    // Then the owner keeps the desktop, so the test ends.
    await g.handleButton(press(w.cards()[0], 'keep').i)
  })
  const out = await claimInstance(w.deps(laptop))
  expect(said[0]).toContain('Insufficient permissions')
  expect(out.ok).toBe(false)
  expect(lockOf(w.locks()[0])!.id).toBe('d1')
})

test('ask: no answer in 10 minutes means the new copy does not start', async () => {
  const w = world()
  const g = await runningDesktop(w)
  // The desktop keeps checking in while the laptop waits.
  const keepAlive = async () => {
    await g.beat()
    w.hooks.push(keepAlive)
  }
  w.hooks.push(keepAlive)
  const out = await claimInstance(w.deps(laptop))
  expect(out.ok).toBe(false)
  expect(reqOf(w.cards()[0])!.state).toBe('expired')
  expect(w.cards()[0].components).toHaveLength(0)
  expect(WAIT_MS).toBe(600_000)
})

test('takeover: the running copy hands over at its next check-in', async () => {
  const w = world()
  const g = await runningDesktop(w)
  let stopped = false
  g.onStop = () => (stopped = true)
  let waited = 0
  const tick = async () => {
    waited += 5_000
    if (waited >= BEAT_MS) await g.beat()
    else w.hooks.push(tick)
  }
  w.hooks.push(tick)
  const out = await claimInstance(w.deps(laptop, 'takeover'))
  expect(out.ok).toBe(true)
  expect(stopped).toBe(true)
  expect(lockOf(w.locks()[0])!.id).toBe('l1')
  expect(w.cards()[0].components).toHaveLength(0) // no buttons on a takeover card
})

test('a copy that lost the registry to another one stops itself', async () => {
  const w = world()
  const g = await runningDesktop(w)
  let why = ''
  g.onStop = s => (why = s)
  // Someone forces the lock to the laptop by hand (e.g. it was stale for a moment).
  const lockMsg = w.locks()[0]
  lockMsg.embeds[0].footer.text = 'prts-lock ' + JSON.stringify({ ...lockOf(lockMsg)!, id: 'l9', host: 'LAPTOP-PC' })
  await g.beat()
  expect(why).toContain('took over')
})

test('a deleted registry message is recreated at the next check-in', async () => {
  const w = world()
  const g = await runningDesktop(w)
  w.msgs.clear()
  w.pinned.clear()
  await g.beat()
  expect(w.locks()).toHaveLength(1)
  expect(lockOf(w.locks()[0])!.id).toBe('d1')
})

test('Discord unreachable: the bot starts anyway (fail open) without a guard', async () => {
  const w = world()
  w.api.me = async () => {
    throw new Error('network down')
  }
  const out = await claimInstance(w.deps(laptop))
  expect(out).toEqual({ ok: true, guard: null })
})

test('login watch: logins that were not ours raise a security alert', async () => {
  const w = world()
  const g = await runningDesktop(w)
  await g.watchLogins(1e9)
  // Our own login and a reconnect: no alert.
  w.setLogins(998)
  g.countLogin()
  g.countLogin()
  expect(await g.checkLogins()).toBe(0)
  // Someone else logs in with the token.
  w.setLogins(997)
  expect(await g.checkLogins()).toBe(1)
  const alert = [...w.msgs.values()].at(-1)
  expect(alert.embeds[0].title).toContain('Unknown connection')
  // Counted once, not again on the next check.
  expect(await g.checkLogins()).toBe(0)
  // A new day refills the count: no false alarm.
  w.setLogins(1000)
  expect(await g.checkLogins()).toBe(0)
  await g.release()
})

test('double answers warn the owner at most every 6 hours', async () => {
  const w = world()
  const g = await runningDesktop(w)
  const before = w.msgs.size
  await g.noteDoubleAnswer()
  await g.noteDoubleAnswer()
  expect(w.msgs.size).toBe(before + 1)
})

test('settings and helpers', () => {
  expect(readMode({}, [])).toBe('ask')
  expect(readMode({ PRTS_DUPLICATE: 'Refuse' }, [])).toBe('refuse')
  expect(readMode({ PRTS_DUPLICATE: 'nonsense' }, [])).toBe('ask')
  expect(readMode({}, ['bun', 'bot.ts', '--takeover'])).toBe('takeover')
  expect(isInteractionCallback('/interactions/123/abc-token/callback')).toBe(true)
  expect(isInteractionCallback('/channels/1/messages')).toBe(false)
  // Messages that only look like a lock are ignored.
  expect(lockOf({ id: '1', embeds: [{ footer: { text: 'prts-lock {broken' } }] })).toBeNull()
  expect(lockOf({ id: '1', embeds: [{ footer: { text: 'prts-lock {"v":2}' } }] })).toBeNull()
})
