// Personal display choices. The terminal look (after the canon ama-10 PRTS terminal:
// "> …" lines, "error: …" failures, typed-out logs) is off by default; anyone can turn
// it on for themselves with /preferences terminal on: true, and then every command answers
// them terminal-style. PRTS_TERMINAL_STYLE=on in .env makes it the default.
// Stored in cache/prefs.json by Discord user id.
import { mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'fs'
import { dirname, join } from 'path'
import { MessageFlags, type ChatInputCommandInteraction } from 'discord.js'
import { CACHE_DIR } from './paths.ts'
import { terminalText } from './theme.ts'

export type Pref = { terminal?: boolean }

export class Prefs {
  private cache: { sig: string; data: Record<string, Pref> } | null = null
  constructor(private file = process.env.PRTS_PREFS_FILE ?? join(CACHE_DIR, 'prefs.json')) {}
  all(): Record<string, Pref> {
    let sig = ''
    try {
      const st = statSync(this.file)
      sig = `${st.mtimeMs}:${st.size}`
    } catch {}
    if (this.cache?.sig === sig) return this.cache.data
    let data: Record<string, Pref> = {}
    try {
      if (sig) data = JSON.parse(readFileSync(this.file, 'utf8'))
    } catch {
      if (this.cache) return this.cache.data
    }
    this.cache = { sig, data }
    return data
  }
  get(id: string): Pref {
    return this.all()[id] ?? {}
  }
  set(id: string, patch: Pref): void {
    const data = { ...this.all(), [id]: { ...this.get(id), ...patch } }
    mkdirSync(dirname(this.file), { recursive: true })
    writeFileSync(`${this.file}.tmp`, JSON.stringify(data, null, 1) + '\n')
    renameSync(`${this.file}.tmp`, this.file)
    this.cache = null
  }
}
export const prefs = new Prefs()

/** The default for people who never chose. */
export const terminalDefault = () => /^(on|true|1|yes)$/i.test(process.env.PRTS_TERMINAL_STYLE?.trim() ?? '')
/** Does this person see the terminal look? (Unknown person: the default.) */
export const terminalFor = (id?: string | null) => (id ? (prefs.get(id).terminal ?? terminalDefault()) : terminalDefault())

/** A "[PRTS] …" system line for this person: a terminal line, or the classic text. */
export const sysText = (id: string | null | undefined, content: string) => (terminalFor(id) ? (terminalText(content) ?? content) : content)

/** A short failure for this person: `error: …` in a terminal block, or "[PRTS] …" classic text. */
export function errorText(id: string | null | undefined, terminal: string, classic: string, more = ''): string {
  if (terminalFor(id)) return `\`\`\`\nerror: ${terminal.replace(/`/g, "'")}\n\`\`\`${more ? `\n${more}` : ''}`
  return `[PRTS] ${classic}${more ? ` ${more}` : ''}`
}

/** /preferences terminal [on:]. */
export async function handleTerminalPref(i: ChatInputCommandInteraction): Promise<void> {
  const t = i.options.getBoolean('on')
  if (t !== null) prefs.set(i.user.id, { terminal: t })
  const on = terminalFor(i.user.id)
  const text =
    t === null
      ? `[PRTS] Terminal look: ${on ? 'on' : 'off'}. Change it with /preferences terminal on: ${on ? 'false' : 'true'}.`
      : on
        ? '[PRTS] Terminal look enabled (work in progress). Every command now answers you as terminal output.'
        : '[PRTS] Terminal look disabled. You now see the classic cards and text.'
  await i.reply({ content: on ? (terminalText(text) ?? text) : text, flags: MessageFlags.Ephemeral })
}
