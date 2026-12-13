import { expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { linkStream, type StreamOwner } from '../src/music/stream.ts'

// A stand-in for yt-dlp: fails `fails` times with `error`, then prints "audio".
function fake(fails: number, error: string): { cmd: string[]; runs: () => number } {
  const dir = mkdtempSync(join(tmpdir(), 'prts-ytdlp-'))
  const count = join(dir, 'count')
  const script = join(dir, 'fake.js')
  writeFileSync(count, '0')
  writeFileSync(
    script,
    `const fs = require('fs')
const n = Number(fs.readFileSync(${JSON.stringify(count)}, 'utf8')) + 1
fs.writeFileSync(${JSON.stringify(count)}, String(n))
if (n <= ${fails}) { process.stderr.write(${JSON.stringify(`ERROR: ${error}\n`)}); process.exitCode = 1 }
else process.stdout.write('audio')`,
  )
  return { cmd: [process.execPath, script], runs: () => Number(readFileSync(count, 'utf8')) }
}
const read = async (s: AsyncIterable<Buffer>) => {
  let out = ''
  for await (const d of s) out += d
  return out
}
const FORBIDDEN = 'unable to download video data: HTTP Error 403: Forbidden'

test('a song YouTube refuses once (403) is asked for again and plays', async () => {
  const f = fake(1, FORBIDDEN)
  const st: StreamOwner = {}
  expect(await read(linkStream(st, 'x', f.cmd, 0))).toBe('audio')
  expect(f.runs()).toBe(2)
  expect(st.failed).toBeUndefined()
})

test('after three refusals the song ends and the reason is kept', async () => {
  const f = fake(9, FORBIDDEN)
  const st: StreamOwner = {}
  expect(await read(linkStream(st, 'x', f.cmd, 0))).toBe('')
  expect(f.runs()).toBe(3)
  expect(st.failed).toContain('403')
})

test('other errors are not retried, only reported', async () => {
  const f = fake(9, '[youtube] x: Private video')
  const st: StreamOwner = {}
  expect(await read(linkStream(st, 'x', f.cmd, 0))).toBe('')
  expect(f.runs()).toBe(1)
  expect(st.failed).toContain('Private video')
})

test('a missing yt-dlp is reported instead of hanging', async () => {
  const st: StreamOwner = {}
  expect(await read(linkStream(st, 'x', ['prts-no-such-program'], 0))).toBe('')
  expect(st.failed).toBeTruthy()
})

test('a skipped song is not retried and reports nothing', async () => {
  const f = fake(9, FORBIDDEN)
  const st: StreamOwner = {}
  const s = linkStream(st, 'x', f.cmd, 0)
  const p = st.proc
  st.proc = undefined // what killProc does on skip and stop
  p?.kill()
  expect(await read(s)).toBe('')
  expect(f.runs()).toBeLessThanOrEqual(1)
  expect(st.failed).toBeUndefined()
})

test('a song that failed says so on its panel, also when it was the only one', async () => {
  const { getState, playNext, states } = await import('../src/music.ts')
  const edits: any[] = []
  const st = getState('test-guild')
  st.current = { title: 'Dandelion Girls', kind: 'ytdlp', ref: 'x', source: 'YouTube' }
  st.panel = { edit: async (o: any) => void edits.push(o) } as any
  st.failed = FORBIDDEN
  playNext('test-guild')
  states.delete('test-guild')
  expect(edits).toHaveLength(1)
  const text = edits[0].embeds[0].data.description
  expect(text).toContain('Dandelion Girls')
  expect(text).toContain('403')
})
