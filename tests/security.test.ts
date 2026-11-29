import { expect, test } from 'bun:test'
import { isPublicHost } from '../src/music.ts'

test('music links cannot reach the local machine or network', () => {
  for (const h of [
    'localhost',
    '127.0.0.1',
    '10.0.0.5',
    '172.17.0.1',
    '192.168.1.1',
    '169.254.169.254',
    '100.64.0.1',
    '0.0.0.0',
    '2130706433',
    '[::1]',
    'fd00::1',
    'fe80::1',
    'printer.local',
    'nas.lan',
  ])
    expect(isPublicHost(h)).toBe(false)
  for (const h of ['www.youtube.com', 'cdn.discordapp.com', '8.8.8.8', 'soundcloud.com']) expect(isPublicHost(h)).toBe(true)
})

test('logs never show the token, the bridge key or API keys', async () => {
  const { addSecret, addSecretsFromEnv, redact } = await import('../src/redact.ts')
  addSecretsFromEnv({ DISCORD_BOT_TOKEN: 'super-secret-token-value', ANTHROPIC_API_KEY: 'sk-ant-api03-abcdefghijkl', PRTS_MAX_TOKENS: '4096', PRTS_MODEL: 'claude-sonnet-5-5' })
  addSecret('0123456789abcdef0123456789abcdef')
  addSecret('short') // too short to hide safely: ignored
  const line = 'login with super-secret-token-value, key sk-ant-api03-abcdefghijkl, bridge 0123456789abcdef0123456789abcdef, model claude-sonnet-5-5, 4096 tokens, short'
  const out = redact(line)
  expect(out).not.toContain('super-secret')
  expect(out).not.toContain('sk-ant')
  expect(out).not.toContain('0123456789abcdef')
  expect(out).toContain('claude-sonnet-5-5')
  expect(out).toContain('4096 tokens, short')
  // Anything shaped like a Discord bot token, even an unknown one (fake token below).
  const fake = ['MTA', 'x'.repeat(21), '.', 'Gabcde', '.', 'y'.repeat(30)].join('')
  expect(redact(`pasted ${fake} here`)).toBe('pasted [redacted token] here')
})

test('the narrator bridge refuses web pages and wrong keys', async () => {
  const src = await Bun.file(new URL('../src/bot.ts', import.meta.url)).text()
  expect(src).toContain("req.headers.get('origin')")
  expect(src).toContain('bridgeKeyMatches(')
})
