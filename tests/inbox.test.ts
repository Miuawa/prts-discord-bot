import { expect, test } from 'bun:test'
import { mkdtempSync, writeFileSync, existsSync, utimesSync, readdirSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'
import { InboxCleaner, keepMs, AFTER_REPLY_MS } from '../src/inbox.ts'

function setup(maxAgeMs = 60 * 60_000) {
  const dir = mkdtempSync(join(tmpdir(), 'prts-inbox-'))
  const pending: { ms: number; fn: () => void; off: boolean }[] = []
  let t = Date.now()
  const c = new InboxCleaner(dir, {
    maxAgeMs,
    now: () => t,
    later: (ms, fn) => {
      const j = { ms, fn, off: false }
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
  return { dir, c, file, fire, advance: (ms: number) => (t += ms) }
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
  expect(AFTER_REPLY_MS).toBe(600_000)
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
  const s = setup(0)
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

test('PRTS_INBOX_KEEP_MINUTES', () => {
  expect(keepMs({})).toBe(3_600_000)
  expect(keepMs({ PRTS_INBOX_KEEP_MINUTES: '15' })).toBe(900_000)
  expect(keepMs({ PRTS_INBOX_KEEP_MINUTES: '0' })).toBe(0)
  expect(keepMs({ PRTS_INBOX_KEEP_MINUTES: 'soon' })).toBe(3_600_000)
})
