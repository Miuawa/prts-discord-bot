// The two API backends. Both take a system prompt plus a user/assistant
// history and return plain text, so the bot can post it as it is.
import Anthropic from '@anthropic-ai/sdk'
import type { AiConfig, ApiBackend } from './config.ts'
import { modelFor } from './config.ts'
import type { LoadedImage } from './images.ts'
import { WEB_SEARCH_TOOL, linksIn, webFetch, webSearch } from './websearch.ts'

export type Msg = { role: 'user' | 'assistant'; content: string }
export type Completion = { text: string; truncated: boolean; refused: boolean; info?: string /** Pages the web search results came from. */; sources?: string[] }

// How long to wait for a reply (<P>_TIMEOUT in seconds, default 300).
const timeoutMs = (c: AiConfig) => (c.timeout ?? 300) * 1000
const DEFAULT_MAX_TOKENS = { anthropic: 16_000, 'openai-compatible': 1400 }

/** Anthropic Messages API through the official SDK. */
// The prompt's length hint (maxTokens) is only used for OpenAI-compatible
// models: on Claude, thinking also counts toward max_tokens, so it keeps a
// roomy default unless <P>_MAX_TOKENS is set.
async function anthropic(c: AiConfig, system: string, msgs: Msg[], images: LoadedImage[]): Promise<Completion> {
  if (!c.anthropicKey) throw new Error(`no Anthropic API key: set ANTHROPIC_API_KEY (or ${c.prefix}_ANTHROPIC_API_KEY)`)
  const client = new Anthropic({ apiKey: c.anthropicKey, timeout: timeoutMs(c) })
  const res = await client.beta.messages.create({
    model: modelFor(c, 'anthropic'),
    max_tokens: c.maxTokens ?? DEFAULT_MAX_TOKENS.anthropic,
    system,
    messages: withImages(msgs, images, (text, imgs) => [...imgs.map(i => ({ type: 'image', source: { type: 'base64', media_type: i.mediaType, data: i.data } })), { type: 'text', text }]),
    output_config: { effort: c.effort as any },
    // Optional: re-run a declined turn on a fallback model chosen by the API.
    ...(c.refusalFallback ? { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' } : {}),
    // Cache the long, mostly stable system prompt between turns.
    cache_control: { type: 'ephemeral' },
  } as any)
  const text = (res.content as any[])
    .filter(b => b.type === 'text')
    .map(b => b.text)
    .join('')
    .trim()
  return {
    text,
    truncated: res.stop_reason === 'max_tokens',
    refused: res.stop_reason === 'refusal',
    info: `${res.model}: ${res.usage.input_tokens} in, ${res.usage.output_tokens} out${res.usage.cache_read_input_tokens ? `, ${res.usage.cache_read_input_tokens} cached` : ''}`,
  }
}

/** Any OpenAI-style /chat/completions server: llama.cpp, Ollama, LM Studio, vLLM, OpenRouter, OpenAI... */
async function chat(c: AiConfig, body: Record<string, unknown>): Promise<any> {
  const res = await fetch(`${c.baseUrl}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(c.apiKey ? { Authorization: `Bearer ${c.apiKey}` } : {}) },
    signal: AbortSignal.timeout(timeoutMs(c)),
    body: JSON.stringify({ model: modelFor(c, 'openai-compatible'), ...body, ...c.extraBody }),
  })
  if (!res.ok) throw new Error(`${c.baseUrl} answered ${res.status}: ${(await res.text()).slice(0, 300)}`)
  return res.json()
}

// With <P>_WEB_SEARCH=on, a short neutral "router" call first decides whether the
// message needs the web (small models in a strong persona almost never call a tool
// on their own, they answer "I cannot access real-time information" instead). The
// bot runs the searches it asks for and hands the results to the real answer.
const MAX_SEARCHES = 2
const routerPrompt = () =>
  `Today is ${new Date().toISOString().slice(0, 10)}. You work for PRTS, an Arknights Discord bot: questions about the game, events, banners, operators or the story mean Arknights (Global/EN server) unless the user names another game, so put "Arknights" in those queries. Your only job: decide whether answering the user's last message needs current or factual information from the internet (game events, banners, patch notes, news, release dates, prices, wiki facts, anything after your training or that you are unsure of). If it does, call web_search with a good query (at most ${MAX_SEARCHES} calls). Always search when the message asks about events, banners, operators, news, releases or dates, even if earlier messages talked about them. When in doubt, search. If it does not need the web (greetings, chat, opinions, roleplay, maths, writing), reply with the single word NONE.`

async function searchFirst(c: AiConfig, msgs: Msg[]): Promise<{ results: string; queries: string[]; sources: string[] }> {
  const empty = { results: '', queries: [] as string[], sources: [] as string[] }
  // The router sees only the last message: with the history it tends to think an earlier answer already covers it.
  const last = [...msgs].reverse().find(m => m.role === 'user')
  const recent = last ? [{ role: 'user' as const, content: last.content.slice(-1500) }] : []
  // Links in the message (Ask PRTS on a message with a link, for example) are read directly.
  const links = linksIn(last?.content ?? '')
  const pages = links.length ? webFetch(links, c.webSearchUrl) : Promise.resolve('')
  let d: any
  try {
    d = await chat(c, { messages: [{ role: 'system', content: routerPrompt() }, ...recent], tools: [WEB_SEARCH_TOOL], [c.maxTokensField]: 200, temperature: 0 })
  } catch {
    d = null // the answer itself still runs, with any linked pages
  }
  const calls: any[] = (d?.choices?.[0]?.message?.tool_calls ?? []).filter((x: any) => x?.function?.name === 'web_search').slice(0, MAX_SEARCHES)
  const queries = calls
    .map(x => {
      try {
        return String(JSON.parse(x.function.arguments || '{}').query ?? '').trim()
      } catch {
        return ''
      }
    })
    .filter(Boolean)
  const [read, ...found] = await Promise.all([pages, ...queries.map(q => webSearch(q, c.webSearchUrl))])
  if (!read && !found.length) return empty
  const sources: string[] = []
  for (const r of found) for (const m of r.matchAll(/^URL: (https?:\/\/\S+)/gm)) if (!sources.includes(m[1])) sources.push(m[1])
  const parts = [...(read ? [`### Pages linked in the message (opened just now)\n${read}`] : []), ...found.map((r, k) => `### Search: ${queries[k]}\n${r}`)]
  return { results: parts.join('\n\n'), queries: [...links.map(l => `read ${l}`), ...queries], sources }
}

async function openaiCompatible(c: AiConfig, system: string, msgs: Msg[], images: LoadedImage[], maxTokens?: number): Promise<Completion> {
  const web = c.webSearch ? await searchFirst(c, msgs) : null
  const sys = web?.results
    ? `${system}\n\n# Web search results\nFresh results from the internet for the user's last message, found just now (today is ${new Date().toISOString().slice(0, 10)}): linked pages were opened for you and searches were run. Answer from them. Never say you cannot open links, browse or access current information. If they do not answer the question, say so briefly.\n\n${web.results}`
    : system
  const d = await chat(c, {
    messages: [
      { role: 'system', content: sys },
      ...withImages(msgs, images, (text, imgs) => [{ type: 'text', text }, ...imgs.map(i => ({ type: 'image_url', image_url: { url: `data:${i.mediaType};base64,${i.data}` } }))]),
    ],
    [c.maxTokensField]: c.maxTokens ?? maxTokens ?? DEFAULT_MAX_TOKENS['openai-compatible'],
    ...(c.temperature === null ? {} : { temperature: c.temperature }),
  })
  let text: string = d?.choices?.[0]?.message?.content ?? ''
  // Reasoning models may put their thinking inline.
  text = text.replace(/<think>[\s\S]*?<\/think>/g, '').trim()
  const t = d?.timings // llama.cpp extra
  const u = d?.usage
  const usage = t ? `${t.prompt_n} tok in, ${t.predicted_n} tok at ${Number(t.predicted_per_second).toFixed(1)} tok/s` : u ? `${u.prompt_tokens} in, ${u.completion_tokens} out` : undefined
  const searched = web?.queries.length ? `searched: ${web.queries.map(q => JSON.stringify(q.slice(0, 80))).join(', ')}` : undefined
  return {
    text,
    truncated: d?.choices?.[0]?.finish_reason === 'length',
    refused: false,
    info: [usage, searched].filter(Boolean).join('; ') || undefined,
    ...(web?.sources.length ? { sources: web.sources } : {}),
  }
}

/** The messages, with the images put into the last user message in the backend's format. */
function withImages(msgs: Msg[], images: LoadedImage[], parts: (text: string, imgs: LoadedImage[]) => unknown[]): unknown[] {
  if (!images.length) return msgs
  const last = msgs.length - 1
  return msgs.map((m, i) => (i === last && m.role === 'user' ? { role: 'user', content: parts(m.content, images) } : m))
}

/** One model call. `images` go with the last user message. */
export function complete(b: ApiBackend, c: AiConfig, system: string, msgs: Msg[], maxTokens?: number, images: LoadedImage[] = []): Promise<Completion> {
  return b === 'anthropic' ? anthropic(c, system, msgs, images) : openaiCompatible(c, system, msgs, images, maxTokens)
}

/** Quick reachability check for /status. */
export async function probe(b: ApiBackend, c: AiConfig): Promise<string> {
  if (b === 'anthropic') return c.anthropicKey ? 'API key set' : '**no API key** (ANTHROPIC_API_KEY)'
  try {
    const r = await fetch(`${c.baseUrl}/models`, {
      headers: c.apiKey ? { Authorization: `Bearer ${c.apiKey}` } : {},
      signal: AbortSignal.timeout(3000),
    })
    return r.ok ? `reachable (${c.baseUrl})` : `**answered ${r.status}** (${c.baseUrl})`
  } catch {
    return `**not reachable** (${c.baseUrl})`
  }
}
