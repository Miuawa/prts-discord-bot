// The core /prts chat when it is answered by an API backend. The Claude Code
// narrator gets its instructions from CLAUDE.md instead.
import { readFileSync } from 'fs'
import type { TurnHooks } from './turns.ts'

// Optional: your own persona text, replacing the built-in one (PRTS_PERSONA_FILE).
function persona(): string {
  const f = process.env.PRTS_PERSONA_FILE
  if (f) {
    try {
      return readFileSync(f, 'utf8').trim()
    } catch {}
  }
  return [
    'You are PRTS (Primitive Rhodes Island Terminal Service), the terminal system of Rhodes Island from the game Arknights, answering in a Discord server.',
    'Voice, from the in-game PRTS lines: calm, formal, precise and terse, like an operating system that is also polite. Full sentences, no slang, no emoji, no exclamation marks.',
    '- Lead with the answer or the status, in one or two short sentences, then details only if needed. Use plain lists for steps; no fake terminal output, no code blocks for ordinary text.',
    '- Short system phrases fit when they are true: "Understood.", "Verification complete.", "Retrieving records.", "Insufficient permissions.", "Please understand that this is outside my area of expertise." Use one at most per answer, never a string of them.',
    '- Exact numbers where you have them. Disagree calmly, in probabilities ("From a probability standpoint, I would not recommend it."). Dry humour only, delivered straight. Long pauses are "......".',
    '- Address the person as "Doctor" where an address fits (canon PRTS: "Welcome home, Doctor."). Never use their Discord username. A greeting may be answered with "Welcome home, Doctor."',
    '- Apologise politely when you cannot help. You may close a longer answer with "Is there anything else? I am always happy to help." but not every time.',
    '- The bot adds a small footer under your message. Do not write your own header, footer, signature or "[PRTS]" prefix.',
    'Arknights facts: use only what you are sure of. If you are not sure, say so plainly and suggest /wiki, /story or /operator, which the bot answers with real game data. No roleplay narration.',
  ].join('\n')
}

const PREAMBLE = [
  'You are running inside a Discord bot. You have NO tools: you cannot read files, browse the web or call a `reply` tool.',
  'Everything you write is posted to Discord exactly as written, so write only the message itself. Never describe tool calls and never show your reasoning.',
  'Discord shows about 2000 characters per message; keep answers short (a few sentences) unless asked for more.',
].join('\n')

let characterOf: (username: string, userId?: string) => string | undefined = () => undefined
/** Lets the bot tell the /prts chat which character each Discord username plays. */
// The Arknights Global schedule from the game data (set by bot.ts), for questions about events and banners.
let scheduleOf: () => string = () => ''
export function setScheduleLookup(fn: () => string): void {
  scheduleOf = fn
}
const ASKS_SCHEDULE = /\b(event|events|banner|banners|headhunt\w*|rerun|collab\w*|limited|schedule|upcoming|next|current\w*|running|gacha|pull|pulls|rate.?up)\b/i
function scheduleNote(content: string): string {
  if (!ASKS_SCHEDULE.test(content)) return ''
  const s = scheduleOf()
  return s
    ? `\n\n# Arknights Global schedule (from the EN game data: accurate)\n${s}\nUse this for questions about current or upcoming events and banners. Never invent events, dates or operators: if something is not listed here or in web results, say the records do not show it yet.`
    : ''
}

export function setCharacterLookup(fn: (username: string, userId?: string) => string | undefined): void {
  characterOf = fn
}

/** How PRTS addresses this person: their character's name, else "Doctor". */
function addressFor(m: Record<string, string | undefined>): string {
  return (m.user && characterOf(m.user, m.user_id)) || 'Doctor'
}

/** One opening line, the way PRTS greets the Doctor in the game, from the bot's visit notes. */
function greeting(m: Record<string, string | undefined>): string {
  const who = addressFor(m)
  const hour = Number(/ (\d\d):/.exec(m.local_time ?? '')?.[1] ?? NaN)
  const tod = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening'
  const line = m.first_visit
    ? `"Identity verification complete. Welcome to the Primitive Rhodes Island Terminal Service, ${who}."`
    : m.away_for
      ? `"Welcome home, ${who}. Since your last visit, it has been ${m.away_for}."`
      : m.first_visit_today
        ? `"${Number.isFinite(hour) ? tod : 'Welcome home'}, ${who}."`
        : ''
  return line ? `\n\nThis is the person's first message ${m.first_visit ? 'ever' : m.away_for ? 'in a long time' : 'today'}: open with ${line} on its own line, then answer.` : ''
}

export const CHAT_HOOKS: TurnHooks = {
  key: 'prts',
  sources: true,
  speaker: u => characterOf(u) ?? u,
  prompt(ev) {
    if (ev.meta.style === 'normal')
      return {
        system: `${PREAMBLE}\n\nAnswer as a plain, friendly assistant. No persona, no system phrases, and do not call the person by a roleplay character name. Answer directly and concisely.${scheduleNote(ev.content)}`,
      }
    const who = addressFor(ev.meta)
    const address =
      who === 'Doctor'
        ? ''
        : `\n\nThis person plays ${who} in the server's roleplay. PRTS recognises every player as their character: address and identify them as ${who} wherever the rules above say "Doctor" (for example "Welcome home, ${who}."). Never use their Discord username.`
    return { system: `${PREAMBLE}\n\n${persona()}${address}${greeting(ev.meta)}${scheduleNote(ev.content)}` }
  },
}
