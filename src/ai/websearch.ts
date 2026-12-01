// Web search for OpenAI-compatible (local) models. The model gets one tool,
// web_search; when it calls it, the bot runs the search and sends the results
// back, then the model answers. Searches go to Exa's free hosted MCP server
// (no key needed; <P>_WEB_SEARCH_URL can point somewhere else that speaks the
// same MCP tools/call), so only the query leaves the PC.

export const WEB_SEARCH_TOOL = {
  type: 'function',
  function: {
    name: 'web_search',
    description:
      'Search the internet for current or factual information you do not know for sure: news, game events and banners, release dates, prices, wiki facts. Returns text from the top results. Use it only when it helps the answer.',
    parameters: {
      type: 'object',
      properties: { query: { type: 'string', description: 'What to look for, as a short natural-language description of the ideal page.' } },
      required: ['query'],
    },
  },
} as const

export const DEFAULT_WEB_SEARCH_URL = 'https://mcp.exa.ai/mcp'
const MAX_CHARS = 6000

/** Links worth reading in a message: web pages, not Discord attachments, GIFs or images. */
export function linksIn(text: string, max = 2): string[] {
  const out: string[] = []
  for (const m of text.matchAll(/https?:\/\/[^\s<>()"'\]]+/g)) {
    const u = m[0].replace(/[.,;:!?]+$/, '')
    if (/^https?:\/\/([a-z0-9-]+\.)*(discord(app)?\.(com|net)|tenor\.com|giphy\.com)\//i.test(u) || /\.(png|jpe?g|gif|webp|mp4|webm|mp3)(\?|$)/i.test(u)) continue
    if (!out.includes(u)) out.push(u)
    if (out.length >= max) break
  }
  return out
}

/** Read web pages (Exa's web_fetch_exa on the same server) and return their text for the model. */
export async function webFetch(urls: string[], url = DEFAULT_WEB_SEARCH_URL, chars = 4000): Promise<string> {
  if (!urls.length) return ''
  return mcpCall(url, 'web_fetch_exa', { urls, maxCharacters: chars }, 'Reading the page failed')
}

/** Run one search and return plain text for the model (errors come back as text too, so the model can carry on). */
export async function webSearch(query: string, url = DEFAULT_WEB_SEARCH_URL, results = 4): Promise<string> {
  query = query.trim()
  if (!query) return 'No query was given.'
  return mcpCall(url, 'web_search_exa', { query, objective: query, numResults: results }, 'Search failed')
}

async function mcpCall(url: string, name: string, args: Record<string, unknown>, failed: string): Promise<string> {
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      signal: AbortSignal.timeout(30_000),
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
    })
    if (!res.ok) return `${failed}: the service answered ${res.status}.`
    const raw = await res.text()
    // The answer is either plain JSON or a server-sent event ("data: {...}").
    const json = raw.trim().startsWith('{')
      ? raw
      : raw
          .split('\n')
          .find(l => l.startsWith('data:'))
          ?.slice(5)
    const d: any = json ? JSON.parse(json) : null
    if (d?.error) return `${failed}: ${d.error.message ?? 'unknown error'}.`
    const text: string = (d?.result?.content ?? [])
      .map((p: any) => p?.text ?? '')
      .join('\n')
      .trim()
    if (!text) return 'Nothing was found.'
    return text.length > MAX_CHARS ? `${text.slice(0, MAX_CHARS)}\n[cut]` : text
  } catch (e) {
    return `${failed}: ${String(e).slice(0, 200)}.`
  }
}
