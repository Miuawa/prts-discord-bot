import { expect, test } from 'bun:test'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, utimesSync, statSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'
import { cleanLogs, keepDays } from '../src/logs.ts'

const MAX_LOG_BYTES = 5 * 1024 * 1024
const KEEP_LOG_BYTES = 1024 * 1024

test('old saved chats go, recent ones stay', () => {
  const dir = mkdtempSync(join(tmpdir(), 'prts-logs-'))
  mkdirSync(join(dir, 'chat-logs'))
  const old = join(dir, 'chat-logs', 'chat-old.md')
  const fresh = join(dir, 'chat-logs', 'chat-new.md')
  writeFileSync(old, 'x')
  writeFileSync(fresh, 'x')
  const past = (Date.now() - 100 * 86_400_000) / 1000
  utimesSync(old, past, past)
  expect(cleanLogs(dir, { days: 90, maxMB: 5 }).chats).toBe(1)
  expect(existsSync(old)).toBe(false)
  expect(existsSync(fresh)).toBe(true)
  // 0 days keeps everything
  utimesSync(fresh, past, past)
  expect(cleanLogs(dir, { days: 0, maxMB: 5 }).chats).toBe(0)
})

test('a big log is cut to its last part, on a whole line', () => {
  const dir = mkdtempSync(join(tmpdir(), 'prts-logs-'))
  const line = 'line of log text\n'
  writeFileSync(join(dir, 'bot.log'), line.repeat(Math.ceil((MAX_LOG_BYTES + 10) / line.length)) + 'LAST\n')
  writeFileSync(join(dir, 'small.log'), 'hello\n')
  expect(cleanLogs(dir, { days: 90, maxMB: 5 }).trimmed).toEqual(['bot.log'])
  const s = readFileSync(join(dir, 'bot.log'), 'utf8')
  expect(statSync(join(dir, 'bot.log')).size).toBeLessThanOrEqual(KEEP_LOG_BYTES + 200)
  expect(s.split('\n')[1]).toBe('line of log text')
  expect(s.endsWith('LAST\n')).toBe(true)
  expect(readFileSync(join(dir, 'small.log'), 'utf8')).toBe('hello\n')
  // 0 MB = never trim
  writeFileSync(join(dir, 'big.log'), 'x'.repeat(MAX_LOG_BYTES + 10))
  expect(cleanLogs(dir, { days: 90, maxMB: 0 }).trimmed).toEqual([])
})

test('PRTS_CHAT_LOGS_KEEP_DAYS', () => {
  const none = join(tmpdir(), 'prts-no-such-cleanup.json')
  expect(keepDays({}, none)).toBe(90)
  expect(keepDays({ PRTS_CHAT_LOGS_KEEP_DAYS: '3' }, none)).toBe(3)
  expect(keepDays({ PRTS_CHAT_LOGS_KEEP_DAYS: 'x' }, none)).toBe(90)
})
