// "Log to PRTS" archive store.
import { expect, test } from 'bun:test'
import { mkdtempSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { Archive } from '../src/archive.ts'

const entry = (link: string, content: string, authorId = 'a1') => ({
  at: '2026-12-01T00:00:00Z',
  by: 'logger',
  byName: 'logger',
  author: 'texas',
  authorId,
  sentAt: '2026-11-30T00:00:00Z',
  content,
  attachments: [],
  link,
})

test('records get numbers, duplicates are not logged twice, search and delete work', () => {
  const a = new Archive(join(mkdtempSync(join(tmpdir(), 'prts-archive-')), 'archive.json'))
  expect(a.add(entry('https://discord.com/1', 'Originium is dangerous')).entry.id).toBe(1)
  expect(a.add(entry('https://discord.com/2', 'Hello', 'a2')).entry.id).toBe(2)
  expect(a.add(entry('https://discord.com/1', 'again'))).toMatchObject({ duplicate: true, entry: { id: 1 } })
  expect(a.search().map(e => e.id)).toEqual([2, 1])
  expect(a.search({ text: 'originium' }).map(e => e.id)).toEqual([1])
  expect(a.search({ authorId: 'a2' }).map(e => e.id)).toEqual([2])
  expect(a.remove(1)).toBe(true)
  expect(a.remove(1)).toBe(false)
  expect(a.add(entry('https://discord.com/3', 'new')).entry.id).toBe(1) // the lowest free number, like /remind
  expect(a.add(entry('https://discord.com/4', 'next')).entry.id).toBe(3)
})

test('names: clean, unique, usable instead of the number', async () => {
  const { cleanName } = await import('../src/archive.ts')
  expect(cleanName('  raid  night ')).toBe('raid night')
  expect(cleanName('123')).toBe('')
  expect(cleanName('bad/name')).toBe('')
  expect(cleanName('')).toBeNull()
  const a = new Archive(join(mkdtempSync(join(tmpdir(), 'prts-archive-')), 'archive.json'))
  a.add(entry('https://discord.com/1', 'one'))
  expect(a.rename(1, 'Kaltsit quote')).toBe(true)
  expect(a.find('kaltsit QUOTE')?.id).toBe(1)
  expect(a.find('#1')?.name).toBe('Kaltsit quote')
  expect(a.nameTaken('kaltsit quote')).toBe(true)
  expect(a.nameTaken('kaltsit quote', 1)).toBe(false)
  // A conversation record that asks for a taken name keeps only its number.
  const { entry: c } = a.add({ ...entry('https://discord.com/2', 'conv'), kind: 'conversation', name: 'Kaltsit quote' })
  expect(c.name).toBeUndefined()
})

test('conversation logs record lines, survive a restart, and end', async () => {
  const { Sessions } = await import('../src/archive.ts')
  const file = join(mkdtempSync(join(tmpdir(), 'prts-sessions-')), 's.json')
  const s = new Sessions(file)
  s.start({ channelId: 'c1', channel: 'general', name: 'raid', by: 'u1', byName: 'hierda', startedAt: new Date().toISOString() })
  const line = { author: 'texas', authorId: 'u2', sentAt: new Date().toISOString(), content: 'hi', attachments: [], link: 'l' }
  expect(s.record('c1', line)).toBeNull()
  expect(s.record('other', line)).toBeNull()
  await Bun.sleep(2200) // the line is saved in the background
  const again = new Sessions(file)
  expect(again.get('c1')?.lines).toHaveLength(1)
  expect(again.end('c1')?.name).toBe('raid')
  expect(again.get('c1')).toBeUndefined()
})

test('terminal look: lines cannot break out of the code block', async () => {
  const { termLine } = await import('../src/archive-term.ts')
  const l = termLine({ author: 'texas', sentAt: '2026-12-01T09:00:00Z', content: 'a ```break``` b\nnext', attachments: [{ name: 'x.png', url: 'u' }] })
  expect(l).not.toContain('```')
  expect(l).toContain('[file: x.png]')
})

test('redaction blacks out words, case-insensitively, and update() can seal and unseal', async () => {
  const { redacted } = await import('../src/archive.ts')
  expect(redacted("Kal'tsit met Amiya. KAL'TSIT left.", ["kal'tsit"])).toBe('████████ met Amiya. ████████ left.')
  expect(redacted('a.b', ['.'])).toBe('a███b')
  const a = new Archive(join(mkdtempSync(join(tmpdir(), 'prts-archive-')), 'archive.json'))
  a.add(entry('https://discord.com/1', 'x'))
  a.update(1, { sealed: true })
  expect(a.find(1)?.sealed).toBe(true)
  a.update(1, { sealed: undefined })
  expect('sealed' in a.find(1)!).toBe(false)
})

test('an edited message replaces its line instead of adding one (PRTS answers arrive as edits)', async () => {
  const { Sessions } = await import('../src/archive.ts')
  const s = new Sessions(join(mkdtempSync(join(tmpdir(), 'prts-sessions-')), 's.json'))
  s.start({ channelId: 'c', channel: 'g', by: 'u', byName: 'h', startedAt: new Date().toISOString() })
  const base = { author: 'PRTS', authorId: 'b', sentAt: new Date().toISOString(), attachments: [], link: 'm1' }
  s.record('c', { ...base, content: '' })
  s.record('c', { ...base, content: 'Systems nominal.' })
  s.record('c', { author: 'hierda', authorId: 'u', sentAt: base.sentAt, content: '/prts message: hi', attachments: [], link: '' })
  expect(s.get('c')?.lines.map(l => l.content)).toEqual(['Systems nominal.', '/prts message: hi'])
})
