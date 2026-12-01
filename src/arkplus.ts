// PRTS extra Arknights tools, answered by the bot itself (no AI):
//   /events     schedule of events and banners; announce picks the update channel
//   /stage      a stage: cost, recommended level, drops
//   /compare    two operators' maximum stats side by side
//   /materials  what an operator needs for elite, skills, masteries and modules
//   /remind     reminders delivered in the channel or by DM
// Game data comes from the same GitHub mirror as ark.ts. It is large (the stage
// and activity tables are 20 MB each), so it is trimmed once a day into
// cache/arkplus.json.
// The commands live in src/plus/<part>.ts; this file routes them and re-exports their API.
import { GAMEDATA, WIKI, UA, avatarUrl, clip, ephFlag, enemyIconUrl, wikiUrl } from './common.ts'
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  MessageFlags,
  PermissionFlagsBits,
  type AutocompleteInteraction,
  type ButtonInteraction,
  type ChatInputCommandInteraction,
  type Client,
} from 'discord.js'
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'fs'
import { join } from 'path'
import { findOps, normName, operatorSummary, registerHelp } from './ark.ts'

import { COLOR, FOOTER, SECTION, brand, stampEmbeds } from './theme.ts'
import { type Enemy, parseEnemies, statLines } from './enemy.ts'
import { CACHE_DIR } from './paths.ts'
import { announce, announceChannelFor, setAnnounceChannel } from './announce.ts'
import { clearance, refusal } from './clearance.ts'
import { cmdCompare } from './plus/compare.ts'
import { ensurePlus } from './plus/data.ts'
import { cmdEnemy, findEnemies } from './plus/enemy.ts'
import { cmdAnnounce, cmdEvents } from './plus/events.ts'
import { cmdMaterials } from './plus/materials.ts'
import { cmdRemind } from './plus/remind.ts'
import { STAGE_TYPE, cmdStage, findStages } from './plus/stage.ts'
export * from './plus/definitions.ts'
export * from './plus/data.ts'
export * from './plus/events.ts'
export * from './plus/stage.ts'
export * from './plus/enemy.ts'
export * from './plus/compare.ts'
export * from './plus/materials.ts'
export * from './plus/remind.ts'
export * from './plus/announce.ts'

// ───────────────────────── dispatch ─────────────────────────
export async function handleArkPlus(i: ChatInputCommandInteraction): Promise<void> {
  brand(i, SECTION[i.commandName])
  const eph = i.commandName === 'remind' ? true : (i.options.getBoolean('private') ?? false)
  switch (i.commandName) {
    case 'events':
      await (i.options.getSubcommand() === 'announce' ? cmdAnnounce(i) : cmdEvents(i, eph))
      break
    case 'stage':
      await cmdStage(i, eph)
      break
    case 'compare':
      await cmdCompare(i, eph)
      break
    case 'enemy':
      await cmdEnemy(i, eph)
      break
    case 'materials':
      await cmdMaterials(i, eph)
      break
    case 'remind':
      await cmdRemind(i)
      break
  }
}

export async function handleArkPlusAutocomplete(i: AutocompleteInteraction): Promise<void> {
  const f = i.options.getFocused(true)
  const q = String(f.value ?? '')
  ensurePlus()
  let choices: { name: string; value: string }[] = []
  if (i.commandName === 'stage' && f.name === 'name') {
    choices = findStages(q).map(s => ({ name: clip(`${s.code} · ${s.name}${s.diff === 'TOUGH' ? ' (challenge)' : ''} · ${STAGE_TYPE[s.type] ?? s.type}`, 100), value: s.id }))
  } else if (i.commandName === 'enemy' && f.name === 'name') {
    choices = findEnemies(q).map(e => ({ name: clip(`${e.name} · ${e.level}${e.index ? ` · ${e.index}` : ''}`, 100), value: e.id }))
  } else if (f.name.startsWith('operator')) {
    choices = findOps(q)
      .slice(0, 25)
      .map(o => ({ name: `${o.name} · ${o.rarity}★ ${o.cls}`, value: o.name }))
  }
  await i.respond(choices).catch(() => {})
}
