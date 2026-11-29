import { expect, test } from 'bun:test'
import { mkdtempSync, writeFileSync, existsSync, utimesSync, readdirSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'
import { InboxCleaner, keepMs, readCleanup, CLEANUP_DEFAULTS } from '../src/inbox.ts'

function setup(settings: Record<string, number> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'prts-inbox-'))
  const pending: { ms: number; fn: () => void; off: boolean }[] = []
  const waits: number[] = []
  let t = Date.now()
  const c = new InboxCleaner(dir, {
    settings: { inboxMinutes: 60, afterReplyMinutes: 10, ...settings },
    now: () => t,
    later: (ms, fn) => {
      const j = { ms, fn, off: false }
      waits.push(ms)
      pending.push(j)
      return { cancel: () => (j.off = true) }
    },
  })
  const file = (name: string) => {
    const p = join(dir, name)
    writeFileSync(p, 'x')
    return p
  }
  const fire = () => {
    for (const j of pending.splice(0)) if (!j.off) j.fn()
  }
  return { dir, c, file, fire, waits, advance: (ms: number) => (t += ms) }
}

test('files are deleted after the reply in their chat, not before', () => {
  const s = setup()
  const a = s.file('1-a.png')
  const sheet = s.file('1-b-frames.png')
  const other = s.file('2-c.png')
  s.c.track('chan1', [a, sheet])
  s.c.track('chan2', [other])
  s.c.replied('chan1')
  expect(existsSync(a)).toBe(true) // still there while the reply may be split up
  s.fire()
  expect(existsSync(a)).toBe(false)
  expect(existsSync(sheet)).toBe(false)
  expect(existsSync(other)).toBe(true)
})

test('each reply restarts the wait', () => {
  const s = setup()
  const a = s.file('a.png')
  s.c.track('c', [a])
  s.c.replied('c')
  s.c.replied('c')
  expect(s.waits).toEqual([600_000, 600_000])
  s.fire()
  expect(existsSync(a)).toBe(false)
  expect(s.c.dropChat('c')).toBe(0)
})

test('the sweep removes old files, keeps new ones', () => {
  const s = setup()
  const old = s.file('old.png')
  const fresh = s.file('new.png')
  const past = (Date.now() - 2 * 60 * 60_000) / 1000
  utimesSync(old, past, past)
  expect(s.c.sweep()).toBe(1)
  expect(readdirSync(s.dir)).toEqual(['new.png'])
  expect(existsSync(fresh)).toBe(true)
})

test('keep time 0 keeps everything', () => {
  const s = setup({ inboxMinutes: 0 })
  const a = s.file('a.png')
  utimesSync(a, 0, 0)
  s.c.track('c', [a])
  s.c.replied('c')
  s.fire()
  expect(s.c.sweep()).toBe(0)
  expect(existsSync(a)).toBe(true)
})

test('never deletes outside the inbox', () => {
  const s = setup()
  const outside = join(mkdtempSync(join(tmpdir(), 'prts-other-')), 'keep.txt')
  writeFileSync(outside, 'x')
  s.c.track('c', [outside])
  s.c.replied('c')
  s.fire()
  expect(existsSync(outside)).toBe(true)
})

const NONE = join(tmpdir(), 'prts-no-such-cleanup.json')

test('PRTS_INBOX_KEEP_MINUTES', () => {
  expect(keepMs({}, NONE)).toBe(3_600_000)
  expect(keepMs({ PRTS_INBOX_KEEP_MINUTES: '15' }, NONE)).toBe(900_000)
  expect(keepMs({ PRTS_INBOX_KEEP_MINUTES: '0' }, NONE)).toBe(0)
  expect(keepMs({ PRTS_INBOX_KEEP_MINUTES: 'soon' }, NONE)).toBe(3_600_000)
})

test('custom after-reply wait, and 0 = only by age', () => {
  const s = setup({ afterReplyMinutes: 3 })
  const a = s.file('a.png')
  s.c.track('c', [a])
  s.c.replied('c')
  expect(s.waits).toEqual([180_000])
  const s2 = setup({ afterReplyMinutes: 0 })
  s2.c.track('c', [s2.file('b.png')])
  s2.c.replied('c')
  expect(s2.waits).toEqual([])
})

test('PRTS Control choices apply unless .env sets them', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'prts-cleanup-')), 'cleanup.json')
  writeFileSync(file, JSON.stringify({ inboxMinutes: 1440, chatLogDays: 0, sweepMinutes: 0, logMaxMB: 20, afterReplyMinutes: 2 }))
  expect(readCleanup({}, file)).toEqual({ inboxMinutes: 1440, chatLogDays: 0, sweepMinutes: 1, logMaxMB: 20, afterReplyMinutes: 2 })
  expect(readCleanup({ PRTS_CHAT_LOGS_KEEP_DAYS: '30', PRTS_CLEANUP_EVERY_MINUTES: '5' }, file)).toMatchObject({ chatLogDays: 30, sweepMinutes: 5 })
  writeFileSync(file, '{broken')
  expect(readCleanup({}, file)).toEqual(CLEANUP_DEFAULTS)
})
