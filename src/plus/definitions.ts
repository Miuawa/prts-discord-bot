// Part of src/arkplus.ts (split 2026-12-01): definitions.
import { GAMEDATA, WIKI, UA, avatarUrl, clip, ephFlag, enemyIconUrl, wikiUrl } from '../common.ts'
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
import { findOps, normName, operatorSummary, registerHelp } from '../ark.ts'

import { COLOR, FOOTER, SECTION, brand, stampEmbeds } from '../theme.ts'
import { type Enemy, parseEnemies, statLines } from '../enemy.ts'
import { CACHE_DIR } from '../paths.ts'
import { announce, announceChannelFor, setAnnounceChannel } from '../announce.ts'
import { clearance, refusal } from '../clearance.ts'

export const CACHE_FILE = join(CACHE_DIR, 'arkplus.json')
export const REMIND_FILE = join(CACHE_DIR, 'reminders.json')
export const DATA_VERSION = 7
export const MAX_AGE_MS = 24 * 3600 * 1000
export const log = (s: string) => process.stderr.write(`prts arkplus: ${s}\n`)

export const ANYWHERE = { type: 1, integration_types: [0, 1], contexts: [0, 1, 2] }
export const PRIVATE_OPT = { type: 5, name: 'private', description: 'Only you can see the reply', required: false }

export const ARKPLUS_COMMANDS = [
  {
    name: 'events',
    description: 'Events and headhunting banners, and where PRTS posts updates',
    options: [
      {
        type: 1,
        name: 'schedule',
        description: 'Current and upcoming events and headhunting banners',
        options: [
          {
            type: 3,
            name: 'show',
            description: 'What to show (default: both)',
            required: false,
            choices: [
              { name: 'Events and banners', value: 'all' },
              { name: 'Events only', value: 'events' },
              { name: 'Headhunting banners only', value: 'banners' },
            ],
          },
          PRIVATE_OPT,
        ],
      },
      {
        type: 1,
        name: 'announce',
        description: 'Automatic updates: new stories, events and banners (choosing the channel: Manage Server or staff)',
        options: [
          { type: 7, name: 'channel', description: 'Channel to post in (leave empty to see the current setting)', required: false, channel_types: [0, 5] },
          { type: 5, name: 'off', description: 'Stop automatic updates in this server', required: false },
          { type: 5, name: 'preview', description: 'Only show me what a bulletin looks like', required: false },
        ],
      },
    ],
  },
  {
    name: 'enemy',
    description: 'Enemy handbook: stats, abilities and description of an enemy',
    options: [{ type: 3, name: 'name', description: 'Enemy name, e.g. Patriot or Originium Slug', required: true, max_length: 100, autocomplete: true }, PRIVATE_OPT],
  },
  {
    name: 'stage',
    description: 'Look up a stage: cost, recommended level and drops',
    options: [{ type: 3, name: 'name', description: 'Stage code or name, e.g. 4-6, S3-3 or Lonely Moon', required: true, max_length: 100, autocomplete: true }, PRIVATE_OPT],
  },
  {
    name: 'compare',
    description: 'Compare two operators side by side',
    options: [
      { type: 3, name: 'operator1', description: 'First operator', required: true, max_length: 100, autocomplete: true },
      { type: 3, name: 'operator2', description: 'Second operator', required: true, max_length: 100, autocomplete: true },
      PRIVATE_OPT,
    ],
  },
  {
    name: 'materials',
    description: 'What an operator needs for elite, skills, masteries or modules',
    options: [
      { type: 3, name: 'operator', description: 'Operator name', required: true, max_length: 100, autocomplete: true },
      {
        type: 3,
        name: 'goal',
        description: 'What to raise (default: everything)',
        required: false,
        choices: [
          { name: 'Everything', value: 'everything' },
          { name: 'Elite 1', value: 'elite1' },
          { name: 'Elite 2', value: 'elite2' },
          { name: 'Skill levels 2 to 7', value: 'skills' },
          { name: 'All masteries (M3)', value: 'masteries' },
          { name: 'All modules (stages 1 to 3)', value: 'modules' },
        ],
      },
      PRIVATE_OPT,
    ],
  },
  {
    name: 'remind',
    description: 'Set a reminder for later',
    options: [
      {
        type: 1,
        name: 'add',
        description: 'Remind me later',
        options: [
          { type: 3, name: 'in', description: 'When, e.g. 30m, 2h, 1d12h, 90 minutes', required: true, max_length: 40 },
          { type: 3, name: 'message', description: 'What to remind you of', required: true, max_length: 400 },
        ],
      },
      { type: 1, name: 'list', description: 'Show your pending reminders' },
      { type: 1, name: 'cancel', description: 'Cancel a reminder', options: [{ type: 4, name: 'id', description: 'Reminder number from /remind list', required: true, min_value: 1 }] },
    ],
  },
].map(c => ({ ...c, ...ANYWHERE })) as any[]
export const ARKPLUS_NAMES = new Set(ARKPLUS_COMMANDS.map(c => c.name))

registerHelp([
  {
    cmd: 'events',
    group: 'Arknights records',
    short: 'Current and upcoming events and banners',
    usage: '/events schedule [show:<all|events|banners>] | announce [channel:<#channel>] [off:true] [preview:true]',
    detail:
      'schedule lists the events and headhunting banners that are running now or start soon, with countdowns. Dates come from the game data and are shown in your own time zone.\nannounce picks the channel where PRTS posts automatic bulletins: new story records, events and headhunting banners when they start (one card each with type, dates, free and featured operators or the 6★ and 5★ rate-ups, the official intro and banner art), and a final notice about a day before they end. Choosing the channel needs Manage Server or clearance level 4 (Staff). Leave channel empty to see the current setting and what gets posted; off:true stops the updates; preview:true shows you what a bulletin looks like with what is running now (anyone can use it).',
    examples: ['/events schedule', '/events schedule show: banners', '/events announce channel: #news', '/events announce preview: true', '/events announce off: true'],
  },
  {
    cmd: 'stage',
    group: 'Arknights records',
    short: 'Stage cost, recommended level and drops',
    usage: '/stage name:<code or name>',
    detail: "Shows a stage's sanity cost, recommended level, what it drops and how often, what it gives on clear, and which enemies appear (Leaders first, with counts). Start typing for suggestions.",
    examples: ['/stage name: 4-6', '/stage name: S3-3', '/stage name: Years of Passion'],
  },
  {
    cmd: 'enemy',
    group: 'Arknights records',
    short: "An enemy's stats, abilities and handbook entry",
    usage: '/enemy name:<enemy>',
    detail:
      "Shows an enemy's handbook entry from the EN game data: class (Normal, Elite, Leader), type, attack and damage type, HP, ATK, DEF, RES, attack interval, move speed, range, weight, life points taken, immunities and abilities. If some stages use a stronger version, its changed stats are listed too. Story characters (Jesselton Williams, Yurodstvo, Patriot...) also show their portrait from the wiki, and enemies with several versions ('Emperor's Blade', Pursuer and Halberd Breaker) get buttons to switch between them. Start typing for suggestions.",
    examples: ['/enemy name: Patriot', '/enemy name: Originium Slug'],
  },
  {
    cmd: 'compare',
    group: 'Arknights records',
    short: 'Two operators side by side',
    usage: '/compare operator1:<name> operator2:<name>',
    detail:
      "Compares maximum stats (HP, ATK, DEF, RES, DP cost, block, redeploy time, attack interval) at the highest promotion and level, without potential, trust or module bonuses, then each operator's tier, modules with their community grade, and the tier sheet's verdict.",
    examples: ['/compare operator1: Saria operator2: Hoshiguma'],
  },
  {
    cmd: 'materials',
    group: 'Arknights records',
    short: 'What an operator needs to be raised',
    usage: '/materials operator:<name> [goal:<elite1|elite2|skills|masteries|modules|everything>]',
    detail:
      'Adds up the materials and LMD for the chosen goal, grouped by material tier. Buttons under the reply switch between goals (Elite 1, Elite 2, skills, masteries, modules, everything). Use /farm material:<name> to see where to farm what you are missing.',
    examples: ['/materials operator: Exusiai goal: masteries', '/materials operator: Amiya'],
  },
  {
    cmd: 'music voice',
    group: 'Audio',
    short: "Play an operator's voice line in voice chat",
    usage: '/music voice operator:<name> [line:<title>] [language:<jp|en|cn|kr>]',
    detail:
      "Join a voice channel first. PRTS plays the operator's official in-game voice line (a random one unless you pick), and shows its text. Lines queue up if several are requested. If the music player is using the voice channel, please stop it first.",
    examples: ['/music voice operator: Texas', '/music voice operator: Amiya line: Greeting language: en'],
  },
  {
    cmd: 'remind',
    group: 'Utilities',
    short: 'Reminders in the channel or by DM',
    usage: '/remind add in:<30m, 2h, 1d> message:<text> | list | cancel id:<n>',
    detail:
      'PRTS posts your reminder as a card in the same channel and mentions you when it is due. If that channel is not reachable, I send it by direct message instead. Up to 25 pending reminders each; reminder numbers start again from 1 once none are pending.',
    examples: ['/remind add in: 2h message: Collect base production', '/remind list', '/remind cancel id: 3'],
  },
])
