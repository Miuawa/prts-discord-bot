// Who answers, in priority order, with fallback. A "route" is one way to get a
// reply: the Claude Code narrator, the local model, a hosted OpenAI-compatible
// API, or the Anthropic API. Each AI turn goes to the first route that is
// available; when a model call fails, the next one answers that same message
// and the failed route rests for PRTS_ROUTE_RETRY minutes (default 5).
//
// The order comes from, first to last that is set:
//   cache/models.json  written by PRTS Control's Model settings (PRTS_MODELS_FILE to move it).
//                      Applies to /prts and to every module without its own <P>_BACKEND(S).
//                      Re-read when it changes, so no restart is needed.
//   <P>_BACKENDS       comma list, e.g. claude-code,local,api,anthropic
//   <P>_BACKEND        the older single setting (auto = claude-code, then <P>_AUTO_FALLBACK)
//
// cache/models.json:
//   { "backends": [
//       { "id": "claude-code", "on": true },
//       { "id": "local", "on": true, "base_url": "http://127.0.0.1:8081/v1", "model": "local" },
//       { "id": "api", "on": false, "base_url": "https://openrouter.ai/api/v1", "model": "...", "key_env": "OPENROUTER_API_KEY" },
//       { "id": "anthropic", "on": false, "model": "claude-sonnet-5-5" } ] }
// The file never holds a key: "key_env" names the .env variable that does
// (default <P>_REMOTE_API_KEY for "api", ANTHROPIC_API_KEY for "anthropic").
// Unset fields fall back to the .env settings: local uses <P>_BASE_URL and
// <P>_MODEL, api uses <P>_REMOTE_BASE_URL and <P>_REMOTE_MODEL, anthropic
// uses <P>_ANTHROPIC_MODEL.
import { readFileSync, statSync } from 'fs'
import { join } from 'path'
import { CACHE_DIR } from '../paths.ts'
import type { AiConfig, ApiBackend } from './config.ts'

export const ROUTE_IDS = ['claude-code', 'local', 'api', 'anthropic'] as const
export type RouteId = (typeof ROUTE_IDS)[number]
export type Route = { id: RouteId; kind: 'claude-code' | ApiBackend; cfg: AiConfig; label: string; ready: boolean; why?: string }
type Entry = { id: RouteId; on?: boolean; base_url?: string; model?: string; key_env?: string; label?: string }

const ALIASES: Record<string, RouteId> = {
  'claude-code': 'claude-code',
  claude: 'claude-code',
  narrator: 'claude-code',
  local: 'local',
  'openai-compatible': 'local',
  openai: 'local',
  llama: 'local',
  api: 'api',
  remote: 'api',
  openrouter: 'api',
  anthropic: 'anthropic',
}
export const routeId = (s: string): RouteId | undefined => ALIASES[s.trim().toLowerCase()]

/** "a, b ,c" -> route ids, unknown names dropped (with a note), duplicates once. */
export function parseRouteList(v: string | undefined, name = 'BACKENDS'): RouteId[] | undefined {
  if (!v?.trim()) return undefined
  const out: RouteId[] = []
  for (const part of v.split(',')) {
    if (!part.trim()) continue
    const id = routeId(part)
    if (!id) process.stderr.write(`prts ai: ${name} has "${part.trim()}", not one of ${ROUTE_IDS.join(', ')}; skipping it\n`)
    else if (!out.includes(id)) out.push(id)
  }
  return out.length ? out : undefined
}

/** The older single setting as a list. */
export function legacyChain(c: Pick<AiConfig, 'backend' | 'fallback'>): RouteId[] {
  const api = (b: ApiBackend): RouteId => (b === 'anthropic' ? 'anthropic' : 'local')
  if (c.backend === 'claude-code') return ['claude-code']
  if (c.backend === 'auto') return ['claude-code', api(c.fallback)]
  return [api(c.backend)]
}

// ---------- cache/models.json, re-read when it changes ----------
export const MODELS_FILE = process.env.PRTS_MODELS_FILE ?? join(CACHE_DIR, 'models.json')
let cached: { file: string; mtime: number; entries: Entry[] | null } | null = null

export function parseModelsFile(text: string): Entry[] | null {
  let d: any
  try {
    d = JSON.parse(text)
  } catch {
    process.stderr.write(`prts ai: ${MODELS_FILE} is not valid JSON; using the .env settings\n`)
    return null
  }
  if (!Array.isArray(d?.backends)) return null
  const seen = new Set<RouteId>()
  const out: Entry[] = []
  for (const b of d.backends) {
    const id = typeof b?.id === 'string' ? routeId(b.id) : undefined
    if (!id || seen.has(id)) continue
    seen.add(id)
    const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined)
    const keyEnv = str(b.key_env)
    out.push({ id, on: b.on !== false, base_url: str(b.base_url), model: str(b.model), label: str(b.label), key_env: keyEnv && /^[A-Za-z_][A-Za-z0-9_]*$/.test(keyEnv) ? keyEnv : undefined })
  }
  return out
}

export function readModelsFile(file = MODELS_FILE): Entry[] | null {
  let mtime: number
  try {
    mtime = statSync(file).mtimeMs
  } catch {
    cached = { file, mtime: 0, entries: null }
    return null
  }
  if (cached && cached.file === file && cached.mtime === mtime) return cached.entries
  let entries: Entry[] | null = null
  try {
    entries = parseModelsFile(readFileSync(file, 'utf8'))
  } catch {}
  cached = { file, mtime, entries }
  return entries
}

/** One route, with the settings it uses. */
export function makeRoute(id: RouteId, c: AiConfig, e: Partial<Entry> = {}, env: Record<string, string | undefined> = process.env): Route {
  const get = (k: string) => env[`${c.prefix}_${k}`]?.trim() || env[`PRTS_${k}`]?.trim() || undefined
  if (id === 'claude-code') return { id, kind: 'claude-code', cfg: c, label: e.label ?? 'Claude narrator', ready: true }
  if (id === 'anthropic') {
    const key = e.key_env ? env[e.key_env]?.trim() || undefined : c.anthropicKey
    const model = e.model ?? get('ANTHROPIC_MODEL') ?? (c.backend === 'anthropic' || (c.backend === 'auto' && c.fallback === 'anthropic') ? c.model : undefined)
    const cfg: AiConfig = { ...c, anthropicKey: key, model, label: e.label ?? (c.backend === 'anthropic' ? c.label : undefined) }
    return { id, kind: 'anthropic', cfg, label: e.label ?? `Anthropic API (${model ?? 'claude-sonnet-5-5'})`, ready: !!key, why: key ? undefined : `no API key (${e.key_env ?? 'ANTHROPIC_API_KEY'})` }
  }
  if (id === 'local') {
    const model = e.model ?? (c.backend === 'anthropic' || (c.backend === 'auto' && c.fallback === 'anthropic') ? undefined : c.model)
    const cfg: AiConfig = { ...c, baseUrl: (e.base_url ?? c.baseUrl).replace(/\/+$/, ''), model, label: e.label ?? c.label }
    return { id, kind: 'openai-compatible', cfg, label: e.label ?? c.label ?? 'local model', ready: true }
  }
  // api: a hosted OpenAI-compatible service (OpenRouter, OpenAI, ...), separate from the local model.
  const base = e.base_url ?? get('REMOTE_BASE_URL')
  const key = (e.key_env ? env[e.key_env] : get('REMOTE_API_KEY'))?.trim() || undefined
  const model = e.model ?? get('REMOTE_MODEL')
  const cfg: AiConfig = { ...c, baseUrl: (base ?? '').replace(/\/+$/, ''), apiKey: key, model, label: e.label ?? model, extraBody: {} }
  return { id, kind: 'openai-compatible', cfg, label: e.label ?? `API (${model ?? 'default model'})`, ready: !!base, why: base ? undefined : 'no server URL (REMOTE_BASE_URL)' }
}

/** Every route of this config, in priority order, including the ones that are not set up. */
export function chainFor(c: AiConfig, file: Entry[] | null = c.usesFile ? readModelsFile() : null): Route[] {
  if (file) return file.filter(e => e.on).map(e => makeRoute(e.id, c, e))
  return c.chain.map(id => makeRoute(id, c))
}

// ---------- route health ----------
const key = (r: Route) => `${r.id}|${r.cfg.baseUrl}|${r.cfg.model ?? ''}`
export class RouteHealth {
  private down = new Map<string, number>()
  constructor(
    readonly retryMs: number,
    private now: () => number = Date.now,
    private log: (s: string) => void = () => {},
  ) {}
  static fromEnv(env: Record<string, string | undefined> = process.env, log?: (s: string) => void): RouteHealth {
    const v = Number(env.PRTS_ROUTE_RETRY?.trim())
    return new RouteHealth((env.PRTS_ROUTE_RETRY?.trim() && Number.isFinite(v) && v >= 0 ? v : 5) * 60_000, Date.now, log)
  }
  isDown(r: Route): boolean {
    return (this.down.get(key(r)) ?? 0) > this.now()
  }
  downUntil(r: Route): number {
    return this.isDown(r) ? this.down.get(key(r))! : 0
  }
  failed(r: Route, why: string): void {
    if (!this.retryMs) return
    if (!this.isDown(r)) this.log(`${r.label} failed (${why.slice(0, 160)}); trying the next backend, and this one again in ${this.retryMs / 60_000} min`)
    this.down.set(key(r), this.now() + this.retryMs)
  }
  ok(r: Route): void {
    this.down.delete(key(r))
  }
}

/**
 * The routes to try for one turn, best first. The narrator counts only while it is
 * connected and answering; API routes that failed recently go last, as a last resort.
 */
export function planTurn(chain: Route[], narrator: { connected: boolean; answering: boolean }, health: RouteHealth): Route[] {
  const usable = chain.filter(r => (r.kind === 'claude-code' ? narrator.connected && narrator.answering : r.ready))
  return [...usable.filter(r => r.kind === 'claude-code' || !health.isDown(r)), ...usable.filter(r => r.kind !== 'claude-code' && health.isDown(r))]
}

/** Can anything answer at all right now? */
export const chainAvailable = (chain: Route[], connected: boolean) => chain.some(r => (r.kind === 'claude-code' ? connected : r.ready))
