// Add-on modules. A module is a folder modules/<name>/ with an index.ts whose
// default export is a PrtsModule (or a function returning one). Enable modules
// with PRTS_MODULES=name1,name2 in .env; a module that is not listed is never
// loaded, and the bot then behaves exactly as without it.
//
// See docs/modules.md for a walkthrough. Everything a module may touch is in
// this file: the bot never calls into a module in any other way.
import type { EmbedBuilder, Client, ChatInputCommandInteraction, Message } from 'discord.js'
import { existsSync } from 'fs'
import { join } from 'path'
import { pathToFileURL } from 'url'
import type { HelpEntry } from './ark.ts'
import type { AiConfig } from './ai/config.ts'
import type { ChannelEvent, TurnHooks } from './ai/turns.ts'
import { ROOT } from './paths.ts'

export type { AiConfig, ChannelEvent, HelpEntry, TurnHooks }
export type { Prompt } from './ai/turns.ts'
export { readAiConfig } from './ai/config.ts'

/** What a module command hands to the AI: the text it sees, plus extra attributes. */
export type AiRequest = { text: string; meta?: Record<string, string> }

// Who counts as a module admin ('admin' subcommands). The bot sets it to the clearance check;
// a module falls back to its own owner list when it is unset (tests, older setups).
let adminCheck: ((userId: string) => boolean) | null = null
export function setModuleAdminCheck(fn: (userId: string) => boolean): void {
  adminCheck = fn
}
export function isModuleAdmin(userId: string, fallback: string[] = []): boolean {
  return adminCheck ? adminCheck(userId) : fallback.includes(userId)
}

export interface PrtsModule {
  /** Short id, the same as the folder name. Added to every AI event as meta.module. */
  name: string
  /** Slash commands to register (Discord application command JSON). */
  commands?: object[]
  /** Entries for /help. */
  help?: HelpEntry[]
  /** Who answers this module's AI turns. Default: the core's PRTS_BACKEND settings. */
  ai?: AiConfig
  /** Prompt hooks for API backends (Anthropic, OpenAI-compatible). Default: the core /prts chat prompt. */
  turns?: Omit<TurnHooks, 'key'>
  /** Runs once the bot is connected to Discord. */
  init?(client: Client): void | Promise<void>
  /**
   * Channels the module owns. 'active': plain messages from allowlisted users go to the AI without
   * an @mention. 'paused': they are ignored. undefined: not this module's channel. Threads count
   * as their parent channel.
   */
  channelState?(channelId: string): 'active' | 'paused' | undefined
  /**
   * Checked before a plain message in an active channel goes to the AI. Return a reply (an embed or text)
   * to answer it yourself instead, or 'drop' to ignore it quietly; return nothing to let it through.
   */
  intercept?(msg: Message, channelId: string): { embeds: EmbedBuilder[] } | string | 'drop' | void
  /** A plain message in an active channel of this module is about to go to the AI. Return extra meta. */
  onMessage?(msg: Message, channelId: string): Record<string, string> | void
  /**
   * One of this module's slash commands was used by an allowlisted user. Answer it yourself and
   * return nothing, or return an AiRequest to pass it to the AI (the bot shows "thinking...").
   */
  onCommand?(i: ChatInputCommandInteraction, client: Client): Promise<AiRequest | void>
  /**
   * Clearance per subcommand of this module's commands (see src/clearance.ts): 'reference' (level 1 by
   * default), 'play' (3, also for this module's channels) or 'admin' (5). Subcommands not listed are 'play'.
   */
  clearance?: Record<string, 'reference' | 'play' | 'admin'>
  /** The character a Discord username plays (for example from a roleplay roster), so PRTS can address them by it. */
  characterOf?(username: string): string | undefined
  /** Every reply the bot posts for the AI (any backend), with its channel id. */
  onReply?(channelId: string, text: string): void
}

type Factory = () => PrtsModule | Promise<PrtsModule>
const log = (s: string) => process.stderr.write(`prts modules: ${s}\n`)

export const MODULES_DIR = process.env.PRTS_MODULES_DIR ?? join(ROOT, 'modules')

/** Load the modules named in PRTS_MODULES. Broken or missing modules are logged and skipped. */
export async function loadModules(list = process.env.PRTS_MODULES ?? ''): Promise<PrtsModule[]> {
  const names = [
    ...new Set(
      list
        .split(',')
        .map(s => s.trim().toLowerCase())
        .filter(Boolean),
    ),
  ]
  const out: PrtsModule[] = []
  for (const name of names) {
    if (!/^[a-z0-9][a-z0-9-]*$/.test(name)) {
      log(`"${name}" is not a valid module name (letters, digits, dashes)`)
      continue
    }
    const file = join(MODULES_DIR, name, 'index.ts')
    if (!existsSync(file)) {
      log(
        name === 'roleplay'
          ? 'the roleplay module was removed in 0.3.0 (tag roleplay-module-v1 has the last version); remove "roleplay" from PRTS_MODULES'
          : existsSync(join(MODULES_DIR, name))
            ? `module "${name}" has no bot part (no index.ts; it may be a desktop tool), so there is nothing to load`
            : `module "${name}" is enabled but ${file} does not exist; skipping it`,
      )
      continue
    }
    try {
      const exp = (await import(pathToFileURL(file).href)).default as PrtsModule | Factory
      const mod = typeof exp === 'function' ? await exp() : exp
      if (!mod?.name) throw new Error('default export is not a PrtsModule')
      out.push(mod)
      log(`loaded "${mod.name}" (${mod.commands?.length ?? 0} command(s))`)
    } catch (e) {
      log(`module "${name}" failed to load: ${e}`)
    }
  }
  return out
}
