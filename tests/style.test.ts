// /preferences: the terminal look per person.
import { expect, test } from 'bun:test'
import { mkdtempSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { Prefs, errorText, sysText, terminalDefault } from '../src/style.ts'

test('the terminal look is off by default and PRTS_TERMINAL_STYLE=on changes the default', () => {
  const old = process.env.PRTS_TERMINAL_STYLE
  delete process.env.PRTS_TERMINAL_STYLE
  expect(terminalDefault()).toBe(false)
  process.env.PRTS_TERMINAL_STYLE = 'on'
  expect(terminalDefault()).toBe(true)
  if (old === undefined) delete process.env.PRTS_TERMINAL_STYLE
  else process.env.PRTS_TERMINAL_STYLE = old
})

test('each person keeps their own choice', () => {
  const p = new Prefs(join(mkdtempSync(join(tmpdir(), 'prts-prefs-')), 'prefs.json'))
  expect(p.get('a').terminal).toBeUndefined()
  p.set('a', { terminal: false })
  expect(p.get('a').terminal).toBe(false)
  expect(p.get('b').terminal).toBeUndefined()
})

test('system lines and errors in both looks', () => {
  // Unknown person: the default (off).
  const old = process.env.PRTS_TERMINAL_STYLE
  delete process.env.PRTS_TERMINAL_STYLE
  expect(sysText(undefined, '[PRTS] Done.')).toBe('[PRTS] Done.')
  expect(errorText(undefined, 'x', 'The database is unavailable.', 'Try later.')).toBe('[PRTS] The database is unavailable. Try later.')
  process.env.PRTS_TERMINAL_STYLE = 'on'
  expect(sysText(undefined, '[PRTS] Done.')).toBe('```\n> Done.\n```')
  expect(errorText(undefined, 'database unavailable.', 'The database is unavailable.')).toBe('```\nerror: database unavailable.\n```')
  if (old === undefined) delete process.env.PRTS_TERMINAL_STYLE
  else process.env.PRTS_TERMINAL_STYLE = old
})
