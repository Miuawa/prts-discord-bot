// Backend priority and fallback (src/ai/routes.ts): the order from .env and
// cache/models.json, which routes a turn tries, and the fallback inside one turn.
import { afterEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, writeFileSync, utimesSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'
import { readAiConfig, aiAvailable, describeBackend } from '../src/ai/config.ts'
import { chainFor, legacyChain, parseModelsFile, parseRouteList, planTurn, readModelsFile, RouteHealth, makeRoute } from '../src/ai/routes.ts'
import { handleApiTurn } from '../src/ai/turns.ts'

const withEnv = <T>(vars: Record<string, string | undefined>, fn: () => T): T => {
  const old: Record<string, string | undefined> = {}
  for (const [k, v] of Object.entries(vars)) {
    old[k] = process.env[k]
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
  try {
    return fn()
  } finally {
    for (const [k, v] of Object.entries(old)) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
  }
}
const realFetch = globalThis.fetch
afterEach(() => {
  globalThis.fetch = realFetch
})

describe('order', () => {
  test('the older single setting becomes a list', () => {
    expect(legacyChain({ backend: 'claude-code', fallback: 'openai-compatible' })).toEqual(['claude-code'])
    expect(legacyChain({ backend: 'auto', fallback: 'openai-compatible' })).toEqual(['claude-code', 'local'])
    expect(legacyChain({ backend: 'auto', fallback: 'anthropic' })).toEqual(['claude-code', 'anthropic'])
    expect(legacyChain({ backend: 'openai-compatible', fallback: 'anthropic' })).toEqual(['local'])
  })
  test('<P>_BACKENDS: aliases, unknown names dropped, duplicates once', () => {
    expect(parseRouteList('claude, local ,openrouter,nonsense,claude-code,anthropic')).toEqual(['claude-code', 'local', 'api', 'anthropic'])
    expect(parseRouteList('  ')).toBeUndefined()
  })
  test('<P>_BACKENDS wins over <P>_BACKEND; a module without its own inherits the core list', () => {
    const core = withEnv({ X_BACKEND: 'claude-code', X_BACKENDS: 'local,claude-code' }, () => readAiConfig('X'))
    expect(core.chain).toEqual(['local', 'claude-code'])
    const mod = withEnv({ Y_BACKEND: undefined, Y_BACKENDS: undefined }, () => readAiConfig('Y', core))
    expect(mod.chain).toEqual(['local', 'claude-code'])
    const own = withEnv({ Y_BACKEND: 'anthropic', Y_BACKENDS: undefined }, () => readAiConfig('Y', core))
    expect(own.chain).toEqual(['anthropic'])
  })
  test('models.json: order, switched-off entries, settings per entry, never a key in the file', () => {
    const entries = parseModelsFile(
      JSON.stringify({
        backends: [
          { id: 'api', on: true, base_url: 'https://remote.test/v1/', model: 'big', key_env: 'TEST_REMOTE_KEY' },
          { id: 'claude-code', on: false },
          { id: 'local', base_url: 'http://127.0.0.1:9/v1', model: 'small' },
          { id: 'local', on: true },
          { id: 'anthropic', key_env: 'not a name!' },
        ],
      }),
    )!
    expect(entries.map(e => e.id)).toEqual(['api', 'claude-code', 'local', 'anthropic'])
    expect(entries[3].key_env).toBeUndefined()
    const c = withEnv({ Z_BACKEND: 'claude-code', TEST_REMOTE_KEY: 'remote-secret' }, () => readAiConfig('Z'))
    const chain = withEnv({ TEST_REMOTE_KEY: 'remote-secret' }, () => chainFor(c, entries))
    expect(chain.map(r => r.id)).toEqual(['api', 'local', 'anthropic'])
    expect(chain[0].cfg.baseUrl).toBe('https://remote.test/v1')
    expect(chain[0].cfg.apiKey).toBe('remote-secret')
    expect(chain[0].cfg.model).toBe('big')
    expect(chain[1].cfg.baseUrl).toBe('http://127.0.0.1:9/v1')
    expect(chain[1].cfg.model).toBe('small')
  })
  test('models.json is re-read when it changes', () => {
    const dir = mkdtempSync(join(tmpdir(), 'prts-models-'))
    const f = join(dir, 'models.json')
    writeFileSync(f, JSON.stringify({ backends: [{ id: 'local' }] }))
    expect(readModelsFile(f)!.map(e => e.id)).toEqual(['local'])
    writeFileSync(f, JSON.stringify({ backends: [{ id: 'anthropic' }, { id: 'local' }] }))
    utimesSync(f, new Date(), new Date(Date.now() + 5000))
    expect(readModelsFile(f)!.map(e => e.id)).toEqual(['anthropic', 'local'])
    expect(readModelsFile(join(dir, 'missing.json'))).toBeNull()
  })
  test('api without a server URL and anthropic without a key are listed but not ready', () => {
    const c = withEnv({ Q_BACKEND: 'claude-code' }, () => readAiConfig('Q'))
    const api = withEnv({ Q_REMOTE_BASE_URL: undefined, PRTS_REMOTE_BASE_URL: undefined }, () => makeRoute('api', c))
    expect(api.ready).toBe(false)
    const anth = makeRoute('anthropic', { ...c, anthropicKey: undefined })
    expect(anth.ready).toBe(false)
    expect(describeBackend({ ...c, chain: ['claude-code', 'local'] })).toBe('Claude narrator → local model')
  })
})

describe('plan', () => {
  const c = withEnv({ P_BACKENDS: 'claude-code,local,anthropic', P_ANTHROPIC_API_KEY: 'k' }, () => readAiConfig('P'))
  const chain = chainFor(c)
  test('the narrator first while it answers, else the next one', () => {
    const h = new RouteHealth(60_000)
    expect(planTurn(chain, { connected: true, answering: true }, h).map(r => r.id)).toEqual(['claude-code', 'local', 'anthropic'])
    expect(planTurn(chain, { connected: true, answering: false }, h).map(r => r.id)).toEqual(['local', 'anthropic'])
    expect(planTurn(chain, { connected: false, answering: false }, h).map(r => r.id)).toEqual(['local', 'anthropic'])
    expect(aiAvailable(c, false)).toBe(true)
  })
  test('a failed route rests and goes last, then comes back', () => {
    let t = 0
    const h = new RouteHealth(60_000, () => t)
    h.failed(chain[1], 'ECONNREFUSED')
    expect(planTurn(chain, { connected: false, answering: false }, h).map(r => r.id)).toEqual(['anthropic', 'local'])
    t = 61_000
    expect(planTurn(chain, { connected: false, answering: false }, h).map(r => r.id)).toEqual(['local', 'anthropic'])
  })
  test('only the narrator, and it is offline: nothing can answer', () => {
    const only = withEnv({ O_BACKEND: 'claude-code' }, () => readAiConfig('O'))
    expect(aiAvailable(only, false)).toBe(false)
    expect(aiAvailable(only, true)).toBe(true)
  })
})

describe('fallback inside one turn', () => {
  test('the first server is down: the next answers the same message', async () => {
    const urls: string[] = []
    globalThis.fetch = (async (input: any, init?: any) => {
      const req = input instanceof Request ? input : new Request(input, init)
      urls.push(req.url)
      if (req.url.startsWith('http://down.test')) throw new Error('connect ECONNREFUSED')
      return new Response(JSON.stringify({ choices: [{ message: { content: 'Understood.' }, finish_reason: 'stop' }] }), { status: 200 })
    }) as typeof fetch
    const c = withEnv({ F_BACKENDS: 'local,api', F_BASE_URL: 'http://down.test/v1', F_REMOTE_BASE_URL: 'http://up.test/v1' }, () => readAiConfig('F'))
    const [first, ...next] = withEnv({ F_REMOTE_BASE_URL: 'http://up.test/v1' }, () => chainFor(c))
    const h = new RouteHealth(60_000)
    const sent: string[] = []
    await handleApiTurn(
      { content: 'status?', meta: { chat_id: 'route-test-1', channel_id: 'route-test-1', user: 'tester' } },
      'openai-compatible',
      first.cfg,
      { key: 'route-test', prompt: () => ({ system: 'S' }) },
      async (_id, text) => (sent.push(text), { content: [{ text: 'ok' }] }),
      undefined,
      false,
      { first, next, health: h },
    )
    expect(urls).toEqual(['http://down.test/v1/chat/completions', 'http://up.test/v1/chat/completions'])
    expect(sent).toEqual(['Understood.'])
    expect(h.isDown(first)).toBe(true)
    expect(h.isDown(next[0])).toBe(false)
  })
  test('every route fails: one error notice', async () => {
    globalThis.fetch = (async () => {
      throw new Error('connect ECONNREFUSED')
    }) as unknown as typeof fetch
    const c = withEnv({ G_BACKENDS: 'local', G_BASE_URL: 'http://down.test/v1' }, () => readAiConfig('G'))
    const [first] = chainFor(c)
    const sent: string[] = []
    await handleApiTurn(
      { content: 'hello', meta: { chat_id: 'route-test-2', channel_id: 'route-test-2', user: 'tester' } },
      'openai-compatible',
      first.cfg,
      { key: 'route-test', prompt: () => ({ system: 'S' }) },
      async (_id, text) => (sent.push(text), { content: [{ text: 'ok' }] }),
      undefined,
      false,
      { first, next: [], health: new RouteHealth(60_000) },
    )
    expect(sent.length).toBe(1)
    expect(sent[0]).toMatch(/unavailable|unreachable/i)
  })
  test('a narrator later in the list takes the turn', async () => {
    globalThis.fetch = (async () => {
      throw new Error('connect ECONNREFUSED')
    }) as unknown as typeof fetch
    const c = withEnv({ H_BACKENDS: 'local,claude-code', H_BASE_URL: 'http://down.test/v1' }, () => readAiConfig('H'))
    const [first, ...next] = chainFor(c)
    let handed = 0
    const sent: string[] = []
    await handleApiTurn(
      { content: 'hello', meta: { chat_id: 'route-test-3', channel_id: 'route-test-3', user: 'tester' } },
      'openai-compatible',
      first.cfg,
      { key: 'route-test', prompt: () => ({ system: 'S' }) },
      async (_id, text) => (sent.push(text), { content: [{ text: 'ok' }] }),
      undefined,
      false,
      { first, next, health: new RouteHealth(60_000), toNarrator: () => (handed++, true) },
    )
    expect(handed).toBe(1)
    expect(sent).toEqual([])
  })
})
