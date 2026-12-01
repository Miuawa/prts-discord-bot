// /codename store and the roleplay kit's player table.
import { expect, test } from 'bun:test'
import { mkdtempSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { Codenames } from '../src/names.ts'

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'prts-names-'))
  writeFileSync(
    join(dir, 'CLAUDE.md'),
    '# Kit\n\n| Discord username | Plays |\n|---|---|\n| alice (the owner) | Amiya |\n| bob | Texas |\n| carol | Jessica, after a long story (canon). |\n\nMore text.\n',
  )
  return new Codenames(join(dir, 'codenames.json'), dir)
}

test('the kit player table gives names by Discord username', () => {
  const n = setup()
  expect(n.roster()).toEqual([
    ['alice', 'Amiya'],
    ['bob', 'Texas'],
    ['carol', 'Jessica'],
  ])
  expect(n.lookup('Bob', undefined)).toBe('Texas')
  expect(n.lookup('dave', '9')).toBeUndefined()
})

test('a /codename by user id wins over the table, and clearing it falls back', () => {
  const n = setup()
  n.set('42', "Ch'en", 'owner')
  expect(n.lookup('bob', '42')).toBe("Ch'en")
  expect(n.clear('42')).toBe(true)
  expect(n.clear('42')).toBe(false)
  expect(n.lookup('bob', '42')).toBe('Texas')
})
