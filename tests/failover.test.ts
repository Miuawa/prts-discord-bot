// Narrator failover with a fake clock and timers.
import { expect, test } from 'bun:test'
import { NarratorFailover } from '../src/ai/failover.ts'

function setup(env: Record<string, string> = {}) {
  let t = 1_000_000
  const timers: { at: number; fn: () => void }[] = []
  const logs: string[] = []
  const f = NarratorFailover.fromEnv(env, { now: () => t, schedule: (fn, ms) => timers.push({ at: t + ms, fn }), log: l => logs.push(l) })
  const advance = (ms: number) => {
    t += ms
    for (const x of timers.splice(0).sort((a, b) => a.at - b.at)) (x.at <= t ? x.fn : () => timers.push(x))()
  }
  return { f, advance, logs }
}

test('defaults: 90 s wait, 15 min retry', () => {
  const { f } = setup()
  expect(f.waitMs).toBe(90_000)
  expect(f.retryMs).toBe(15 * 60_000)
  expect(f.enabled).toBe(true)
})

test('silence: the fallback answers and stays on until the retry time', () => {
  const { f, advance, logs } = setup()
  let answered = 0
  f.watch(() => answered++)
  advance(89_000)
  expect(answered).toBe(0)
  advance(1_000)
  expect(answered).toBe(1)
  expect(f.active).toBe(true)
  expect(logs[0]).toContain('did not answer within 90 s')
  advance(15 * 60_000)
  expect(f.active).toBe(false)
})

test('a narrator reply anywhere cancels the fallback and ends a failover', () => {
  const { f, advance, logs } = setup()
  let answered = 0
  f.watch(() => answered++)
  advance(30_000)
  f.narratorReplied()
  advance(120_000)
  expect(answered).toBe(0)
  f.watch(() => answered++)
  advance(90_000)
  expect(f.active).toBe(true)
  f.narratorReplied()
  expect(f.active).toBe(false)
  expect(logs.at(-1)).toContain('failover ended')
})

test('settings: PRTS_NARRATOR_WAIT=0 turns it off; bad values fall back to defaults', () => {
  const off = setup({ PRTS_NARRATOR_WAIT: '0' })
  let answered = 0
  off.f.watch(() => answered++)
  off.advance(10 * 60_000)
  expect(answered).toBe(0)
  expect(off.f.enabled).toBe(false)
  const odd = setup({ PRTS_NARRATOR_WAIT: 'soon', PRTS_NARRATOR_RETRY: '5' })
  expect(odd.f.waitMs).toBe(90_000)
  expect(odd.f.retryMs).toBe(5 * 60_000)
})
