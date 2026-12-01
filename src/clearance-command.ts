// /clearance: view and change security clearance levels from Discord.
// The rules (who may change whom) live in clearance.ts; this file is the command.
import { MessageFlags, type ChatInputCommandInteraction, type User } from 'discord.js'
import { registerHelp } from './ark.ts'
import { embed } from './ark/helpers.ts'
import { clip } from './common.ts'
import { CREATOR_FUNCTIONS, CREATOR_LEVEL, FEATURES, FEATURE_KEYS, FIXED, MAX_LEVEL, SOURCE_TEXT, TITLES, clearance, levelName, titleOf, type Feature, type Limit } from './clearance.ts'
import { SECTION, brand } from './theme.ts'

SECTION.clearance = 'Security Clearance'

/** Short names for the /clearance require menu (Discord allows 100 characters). */
const FEATURE_NAMES: Record<Feature, string> = {
  reference: 'Reference commands',
  'music.listen': 'Music views',
  'music.play': 'Music playback',
  'music.manage': 'Music stop and clear',
  'announce.set': 'Automatic update channel',
  ai: 'The AI (/prts, Ask PRTS, chat)',
  'module.play': 'Add-on module commands',
  'module.admin': 'Add-on module settings',
  'clearance.staff': 'Clearance: view others, list, block',
  'clearance.grant': 'Clearance: grant and revoke',
  'narrator.permissions': 'Narrator permission prompts',
  'clearance.require': 'Change required levels',
}

const levelChoices = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, k) => ({ name: `${from + k} · ${TITLES[from + k]}`, value: from + k }))
const USER = (description: string, required = true) => ({ type: 6, name: 'user', description, required })
const NOTE = { type: 3, name: 'note', description: 'Why (saved with the record)', required: false, max_length: 200 }

export const CLEARANCE_COMMAND = {
  name: 'clearance',
  description: 'Security clearance: who may use which PRTS function',
  type: 1,
  integration_types: [0, 1],
  contexts: [0, 1, 2],
  options: [
    { type: 1, name: 'view', description: 'Your clearance (staff: anyone’s) and what it unlocks', options: [USER('Whose clearance (staff only for others)', false)] },
    { type: 1, name: 'levels', description: 'Every clearance level and what it unlocks' },
    {
      type: 1,
      name: 'grant',
      description: 'Give someone a clearance level below your own',
      options: [USER('Who'), { type: 4, name: 'level', description: 'The new level', required: true, choices: levelChoices(1, MAX_LEVEL - 1) }, NOTE],
    },
    { type: 1, name: 'revoke', description: 'Set someone back to the default level (Guest)', options: [USER('Who'), NOTE] },
    {
      type: 1,
      name: 'block',
      description: 'Put someone on the block list (level 0: every command refused)',
      options: [USER('Who'), { ...NOTE, name: 'reason', description: 'Why (saved with the record)' }],
    },
    { type: 1, name: 'unblock', description: 'Take someone off the block list', options: [USER('Who')] },
    { type: 1, name: 'list', description: 'Staff: everyone with a clearance other than the default' },
    {
      type: 1,
      name: 'require',
      description: 'Bot owner only: change the level a function needs',
      options: [
        { type: 3, name: 'function', description: 'Which function', required: true, choices: FEATURE_KEYS.filter(f => !FIXED.has(f)).map(f => ({ name: FEATURE_NAMES[f], value: f })) },
        { type: 4, name: 'level', description: 'The level it needs (leave out to reset to the default)', required: false, choices: levelChoices(1, MAX_LEVEL) },
      ],
    },
  ],
}

registerHelp([
  {
    cmd: 'clearance',
    group: 'Security clearance',
    short: 'Security clearance: your level, and staff tools',
    usage: '/clearance view [user:] | levels | grant user: level: [note:] | revoke user: [note:] | block user: [reason:] | unblock user: | list | require function: [level:]',
    detail: [
      'Everyone has a security clearance from 0 to 9. Each function needs a level; below it PRTS answers "Insufficient permissions." Level 8 is the Doctor’s clearance in the game; the bot owner is 9 (Hierda), with PRTS’s special permissions. Level 10 belongs to Priestess, PRTS’s creator, and nobody holds it.',
      '**Default levels:** 1 Guest (everyone): reference commands and music views · 2 Operator: music playback · 3 Senior Operator: the AI (everyone paired in access.json starts here) · 4 Staff: stop or clear the music, the /events announce channel, block lower levels (Manage Server counts as staff in that server) · 5 Senior Staff: grant and revoke, other people’s codenames · 7 Elite Operator: grant up to 6 · 8 Doctor: everything except the special permissions, no cooldowns (for trusted friends) · 9 Hierda (bot owner): the special permissions, the narrator’s permission prompts (which let the AI act on the PC running PRTS), /clearance require · 10 Priestess (PRTS’s creator, held by nobody): ' +
        CREATOR_FUNCTIONS.join(', ') +
        '.',
      '**view** your personnel file: level, where it comes from, what it unlocks, your cooldowns. Staff can view others.',
      '**levels** every level and what it unlocks.',
      '**grant** / **revoke** (level 5+): set a level below your own for someone below you; revoke sets them back to Guest. They get a DM.',
      '**block** / **unblock** (level 4+): the block list (level 0). Blocked users are refused everywhere and ignored in chat.',
      '**list** (level 4+): everyone with a clearance other than the default.',
      '**require** (bot owner only): change the level a function needs, or reset it. The narrator’s permission prompts and require itself always stay at 9.',
      'Levels below 4 have cooldowns: reference commands 12 per 30 s, music 8 per 20 s, the AI once per 5 s and 40 per hour, roleplay 10 per minute and 120 per hour. Every change is logged with who made it. Replies are private.',
    ].join('\n'),
    examples: ['/clearance view', '/clearance levels', '/clearance grant user: @Texas level: 3 note: roleplay player', '/clearance block user: @spammer reason: spam'],
  },
])

const eph = MessageFlags.Ephemeral
const say = (i: ChatInputCommandInteraction, content: string) => i.reply({ content, flags: eph })

const limitText = (ls: Limit[]) => ls.map(l => `${l.count} per ${l.seconds >= 3600 ? `${l.seconds / 3600} h` : `${l.seconds} s`}`).join(', ')

function personnelFile(u: User) {
  const c = clearance()
  const who = c.levelOf(u.id)
  const lv = who.level
  // 9: PRTS keeps a "special permissions level" above the Doctor's (Vigilo); 8: the Doctor (Prologue).
  const greeting =
    lv === MAX_LEVEL
      ? 'Verification complete. Special permissions level confirmed.\nWelcome home, Hierda.'
      : lv === 8
        ? 'Verification complete. Security clearance: 8.\nWelcome home, Doctor.'
        : lv === 0
          ? 'Access to this terminal has been revoked.'
          : `Verification complete. Security clearance: ${lv}.`
  const src = who.record
    ? `${SOURCE_TEXT[who.source]} by <@${who.record.by}> <t:${Math.floor(Date.parse(who.record.at) / 1000)}:R>${who.record.note ? `\nNote: ${clip(who.record.note, 200)}` : ''}`
    : SOURCE_TEXT[who.source]
  const rows = FEATURE_KEYS.map(f => {
    const need = c.required(f)
    return `${lv >= need ? '✅' : '🔒'} ${FEATURE_NAMES[f]} · level ${need}${FEATURES[f].serverStaff && lv < need && lv > 0 ? ' (or Manage Server)' : ''}`
  })
  // Level 10 is held by nobody, so its functions are always locked.
  rows.push(...CREATOR_FUNCTIONS.map(f => `🔒 ${f} · level ${CREATOR_LEVEL}`))
  const limits =
    lv >= c.exemptLevel || lv === 0
      ? 'None'
      : `Reference ${limitText(c.limitsFor('reference'))} · Music ${limitText(c.limitsFor('music'))} · AI ${limitText(c.limitsFor('ai'))} · Roleplay ${limitText(c.limitsFor('roleplay'))}`
  return embed(`Personnel file: ${clip(u.displayName ?? u.username, 80)}`)
    .setThumbnail(u.displayAvatarURL())
    .setDescription(greeting)
    .addFields(
      { name: 'Clearance', value: `Level ${lv} · ${titleOf(lv)}`, inline: true },
      { name: 'Source', value: clip(src, 1024), inline: true },
      { name: 'Functions', value: clip(rows.join('\n'), 1024) },
      { name: 'Cooldowns', value: limits },
    )
}

function levelsCard() {
  const c = clearance()
  const lines = Array.from({ length: MAX_LEVEL + 1 }, (_, lv) => {
    const unlocks = FEATURE_KEYS.filter(f => c.required(f) === lv).map(f => FEATURE_NAMES[f])
    const extra =
      lv === MAX_LEVEL
        ? `Bot owner, special permissions: ${unlocks.join(', ')}`
        : lv === 0
          ? 'Block list: every command refused'
          : lv === 1
            ? `Everyone${unlocks.length ? ` · ${unlocks.join(', ')}` : ''}`
            : lv === MAX_LEVEL - 1 && !unlocks.length
              ? 'Everything except the special permissions, no cooldowns'
              : !unlocks.length && lv > 1 && lv < MAX_LEVEL
                ? `Grant and revoke up to level ${lv - 1}`
                : unlocks.join(', ')
    return `**${lv} · ${TITLES[lv]}**${extra ? ` · ${extra}` : ''}`
  })
  return embed('Security clearance levels').setDescription(
    [
      ...lines,
      `**${CREATOR_LEVEL} · ${TITLES[CREATOR_LEVEL]}** · PRTS's creator: ${CREATOR_FUNCTIONS.join(', ')}. No registered members possess this clearance.`,
      '',
      'Members with Manage Server count as staff (4) for music stop/clear and the update channel in their own server.',
      `Levels below ${c.exemptLevel} have cooldowns. Use \`/clearance view\` for yours.`,
    ].join('\n'),
  )
}

export async function handleClearance(raw: ChatInputCommandInteraction): Promise<void> {
  const i = brand(raw, SECTION.clearance)
  const c = clearance()
  const sub = i.options.getSubcommand()
  const me = i.user.id
  const myLevel = c.levelOf(me).level
  const target = i.options.getUser('user')
  const staffCheck = () =>
    myLevel >= c.required('clearance.staff')
      ? null
      : `[PRTS] Insufficient permissions.\nThis needs security clearance ${levelName(c.required('clearance.staff'))}. Your clearance: ${levelName(myLevel)}.`

  if (sub === 'view') {
    if (target && target.id !== me) {
      const no = staffCheck()
      if (no) return void (await say(i, no))
    }
    if (target?.bot) return void (await say(i, '[PRTS] Clearance applies to personnel, not to applications.'))
    return void (await i.reply({ embeds: [personnelFile(target ?? i.user)], flags: eph }))
  }
  if (sub === 'levels') return void (await i.reply({ embeds: [levelsCard()], flags: eph }))
  if (sub === 'list') {
    const no = staffCheck()
    if (no) return void (await say(i, no))
    const rows = c.list().map(({ id, who }) => `**${who.level} · ${titleOf(who.level)}** <@${id}> · ${SOURCE_TEXT[who.source]}${who.record?.note ? ` · ${clip(who.record.note, 60)}` : ''}`)
    return void (await i.reply({
      embeds: [
        embed('Personnel with clearance')
          .setDescription(clip(rows.join('\n') || 'Everyone has the default clearance.', 4000))
          .addFields({ name: 'Everyone else', value: levelName(c.defaultLevel) }),
      ],
      flags: eph,
    }))
  }
  if (sub === 'require') {
    const f = i.options.getString('function', true) as Feature
    const lv = i.options.getInteger('level')
    const r = c.setRequired(me, f, lv)
    if (!r.ok) return void (await say(i, `[PRTS] ${r.error}`))
    return void (await say(i, `[PRTS] Confirmed. **${FEATURE_NAMES[f]}** now needs ${levelName(r.to)} (was ${r.from}${r.to === FEATURES[f].level ? '; this is the default' : ''}).`))
  }

  if (!target) return void (await say(i, '[PRTS] Please name a user.'))
  if (target.bot) return void (await say(i, '[PRTS] Clearance applies to personnel, not to applications.'))
  const note = i.options.getString(sub === 'block' ? 'reason' : 'note') ?? undefined
  const notify = async (text: string) => {
    await target.send({ content: text }).catch(() => {})
  }

  if (sub === 'grant') {
    const r = c.grant(me, target.id, i.options.getInteger('level', true), note, target.username)
    if (!r.ok) return void (await say(i, `[PRTS] ${r.error}`))
    await say(i, `[PRTS] Clearance updated. <@${target.id}>: ${levelName(r.from)} → **${levelName(r.to)}**.`)
    if (r.to !== r.from) await notify(`[PRTS] Your security clearance has been updated: ${levelName(r.to)}.\nUse \`/clearance view\` to see what it unlocks.`)
    return
  }
  if (sub === 'revoke') {
    const r = c.revoke(me, target.id, note, target.username)
    if (!r.ok) return void (await say(i, `[PRTS] ${r.error}`))
    await say(i, `[PRTS] Clearance revoked. <@${target.id}>: ${levelName(r.from)} → **${levelName(r.to)}**.`)
    if (r.to !== r.from) await notify(`[PRTS] Your security clearance has been changed to ${levelName(r.to)}.`)
    return
  }
  if (sub === 'block') {
    const r = c.block(me, target.id, note, target.username)
    if (!r.ok) return void (await say(i, `[PRTS] ${r.error}`))
    return void (await say(i, `[PRTS] Confirmed. <@${target.id}> is on the block list (was ${levelName(r.from)}). Every command is refused, and their messages are ignored.`))
  }
  if (sub === 'unblock') {
    const r = c.unblock(me, target.id)
    if (!r.ok) return void (await say(i, `[PRTS] ${r.error}`))
    return void (await say(i, `[PRTS] Confirmed. <@${target.id}> is off the block list: ${levelName(r.to)}.`))
  }
  await say(i, '[PRTS] This function has been decommissioned. Please consult `/help`.')
}
