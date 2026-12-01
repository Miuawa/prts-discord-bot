// /preferences (codename set|clear|list, terminal): what PRTS calls someone in /prts answers ("Welcome home, Texas.").
// Anyone may set or clear their own; changing someone else's needs the clearance to
// grant levels (5, Senior Staff). The store and lookup live in names.ts.
import { MessageFlags, type ChatInputCommandInteraction } from 'discord.js'
import { registerHelp } from './ark.ts'
import { embed } from './ark/helpers.ts'
import { clip } from './common.ts'
import { clearance } from './clearance.ts'
import { codenames } from './names.ts'
import { SECTION, brand } from './theme.ts'
import { handleTerminalPref } from './style.ts'

SECTION.codename = 'Personnel Codenames'
SECTION.preferences = 'Personnel Codenames'

const USER = { type: 6, name: 'user', description: 'Whose codename (default: yours; others need clearance 5)', required: false }

const CODENAME_GROUP = {
  type: 2,
  name: 'codename',
  description: 'What PRTS calls you (or a friend) in its answers',
  options: [
    {
      type: 1,
      name: 'set',
      description: 'Set the name PRTS calls someone, for example their character',
      options: [{ type: 3, name: 'name', description: 'The codename, e.g. Texas', required: true, max_length: 40 }, USER],
    },
    { type: 1, name: 'clear', description: 'Remove a codename (PRTS goes back to the roster name, or "Doctor")', options: [USER] },
    { type: 1, name: 'list', description: 'Everyone PRTS knows by a codename' },
  ],
}

export const PREFERENCES_COMMAND = {
  name: 'preferences',
  description: 'Your PRTS settings: your codename and how PRTS looks to you',
  type: 1,
  integration_types: [0, 1],
  contexts: [0, 1, 2],
  options: [
    CODENAME_GROUP,
    {
      type: 1,
      name: 'terminal',
      description: '(WIP) The PRTS terminal look for you: every answer as terminal text (leave out to see yours)',
      options: [{ type: 5, name: 'on', description: 'true: terminal look · false: classic cards and text', required: false }],
    },
  ],
}

registerHelp([
  {
    cmd: 'preferences',
    group: 'Utilities',
    short: 'Your codename, and how PRTS looks to you',
    usage: '/preferences codename set name: [user:] | codename clear [user:] | codename list · /preferences terminal [on:]',
    detail: [
      '**codename** sets what PRTS calls people in /prts and Ask PRTS answers ("Welcome home, Texas.") instead of "Doctor". The bot owner is Hierda. **set** gives someone a codename (yours by default), **clear** removes it, **list** shows everyone PRTS knows by name (codenames set here, and players from the roleplay kit’s player table). Changing someone else’s needs clearance level 5 (Senior Staff).',
      '**terminal** (work in progress) switches the PRTS terminal look for you alone (off by default): with `on: true` every answer is terminal text like the PRTS terminal (the command typed back, `> …` lines, `error: …`, no pictures, links under the block; /music and /events announce stay classic); `on: false` brings back the classic cards. Without `on:` it says which one you have.',
    ].join('\n'),
    examples: [
      '/preferences codename set name: Texas',
      '/preferences codename set name: Jessica user: @friend',
      '/preferences codename list',
      '/preferences terminal on: true',
      '/preferences terminal',
    ],
  },
])

const say = (i: ChatInputCommandInteraction, content: string) => i.reply({ content, flags: MessageFlags.Ephemeral })

export async function handleCodename(raw: ChatInputCommandInteraction): Promise<void> {
  const i = brand(raw, SECTION.codename)
  const sub = i.options.getSubcommand()
  const target = i.options.getUser('user') ?? i.user
  const other = target.id !== i.user.id
  if ((sub === 'set' || sub === 'clear') && other) {
    const c = clearance()
    if (c.levelOf(i.user.id).level < c.required('clearance.grant'))
      return void (await say(i, `[PRTS] Insufficient permissions. Changing someone else's codename needs security clearance level ${c.required('clearance.grant')}.`))
  }
  if (sub === 'set') {
    const name = i.options
      .getString('name', true)
      .replace(/[\r\n`*_~|<>@#]/g, '')
      .trim()
      .slice(0, 40)
    if (!name) return void (await say(i, '[PRTS] That codename is empty after removing formatting characters. Please try another.'))
    codenames.set(target.id, name, i.user.id)
    return void (await say(i, `[PRTS] Personnel record updated. ${other ? `<@${target.id}>` : 'You'} will be addressed as **${name}**.`))
  }
  if (sub === 'clear') {
    const had = codenames.clear(target.id)
    const fallback = codenames.lookup(target.username, undefined)
    return void (await say(
      i,
      had
        ? `[PRTS] Codename removed. ${other ? `<@${target.id}> is` : 'You are'} now addressed as **${fallback ?? 'Doctor'}**.`
        : `[PRTS] ${other ? `<@${target.id}> has` : 'You have'} no codename set here.${fallback ? ` The roleplay roster calls ${other ? 'them' : 'you'} **${fallback}**.` : ''}`,
    ))
  }
  // list
  const set = Object.entries(codenames.all()).map(([id, c]) => `**${clip(c.name, 40)}** · <@${id}>`)
  const roster = codenames.roster().map(([u, n]) => `**${clip(n, 40)}** · ${clip(u, 40)} (roster)`)
  const e = embed('Personnel codenames').setDescription(
    [
      set.length ? set.join('\n') : 'No codenames set with /preferences codename yet.',
      roster.length ? `\n__Roleplay kit player table__\n${roster.join('\n')}` : '',
      '\nEveryone else is addressed as Doctor. The bot owner is Hierda.',
    ]
      .filter(Boolean)
      .join('\n'),
  )
  await i.reply({ embeds: [e], flags: MessageFlags.Ephemeral })
}

/** /preferences: codename set|clear|list, or terminal [on:]. */
export async function handlePreferences(i: ChatInputCommandInteraction): Promise<void> {
  if (i.options.getSubcommandGroup(false) === 'codename') return handleCodename(i)
  return handleTerminalPref(i)
}
