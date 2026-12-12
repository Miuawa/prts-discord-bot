import { expect, test } from 'bun:test'
import { runShell } from '../src/ark/story.ts'

// The story refresh command runs through sh, or cmd.exe on Windows.
test('runShell returns output and exit code', async () => {
  const r = await runShell('echo prts-ok', 10_000)
  expect(r.out.trim()).toBe('prts-ok')
  expect(r.code).toBe(0)
  expect((await runShell('exit 3', 10_000)).code).toBe(3)
})

test('runShell keeps quoted program paths and arguments', async () => {
  const r = await runShell(`"${process.execPath}" -e "console.log('a b')"`, 20_000)
  expect(r.out.trim()).toBe('a b')
  expect(r.code).toBe(0)
})

test('runShell stops a command that takes too long', async () => {
  const t = Date.now()
  const r = await runShell(`"${process.execPath}" -e "setTimeout(() => {}, 30000)"`, 1500)
  expect(Date.now() - t).toBeLessThan(10_000)
  expect(r.code).not.toBe(0)
}, 20_000)
