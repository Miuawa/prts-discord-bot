import { WIKI, clip, ephFlag } from '../common.ts'
import { EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, StringSelectMenuBuilder, type ChatInputCommandInteraction } from 'discord.js'
import { FOOTER } from '../theme.ts'
import { ARK_COMMANDS } from './definitions.ts'
import { MYRTLE, TIMO, embed } from './helpers.ts'
import { RIIC_URL } from './sheets.ts'

import { existsSync } from 'fs'
import { join } from 'path'
import { firstTime } from '../visits.ts'

const SPLASH = join(import.meta.dir, '..', '..', 'assets', 'splash.png')

// ───────────────────────── /links /help ─────────────────────────

export function linksEmbed(): EmbedBuilder {
  return embed('Arknights resources').setDescription(
    [
      '**Lore and story**',
      `• [Arknights Wiki](${WIKI}): operators, characters, events, lore`,
      `• [Timo's Story Reader](${TIMO}): every story script, art, music, voice lines`,
      '',
      '**Account and planning**',
      `• [Myrtle](${MYRTLE}): roster tracker, community pull stats, DPS tool, squad builder · \`/myrtle\``,
      '• [Penguin Statistics](https://penguin-stats.io): community drop rates',
      '• [Arknights Toolbox](https://arkntools.app): material planner, recruit and base tools',
      '',
      '**Community sheets** (fan-made)',
      '• [AK Tier List](https://docs.google.com/spreadsheets/d/1E7HmgKWiV8pKpJpvpVzziYxnaQTP01Vtw_PXEdL7XPA/edit) · `/tier`',
      '• [DragonGJY module ratings](https://docs.google.com/spreadsheets/d/1A0_0XTAcDDtHkvyAwjTqEEzM8cf5h3E60u23ZVXw4eg/edit) · `/operator`',
      '• [PeterYR farming](https://docs.google.com/spreadsheets/d/1RRiTIYVUNUf-xW8ljAJdYEOuSo23lpjHkPa0-zuC_4k/htmlview) · `/farm`',
      `• [RIIC base skill guide](${RIIC_URL}) · \`/base\``,
      '• [TacticalBreakfast mastery guides](https://docs.google.com/spreadsheets/d/1iJF12O6QOba1dlUVmobwvc1eBZE7FRB6-tKxmZEcG1I/)',
    ].join('\n'),
  )
}

/** `also`: other commands this entry documents (for example /log in the /archive entry). */
export type HelpEntry = { cmd: string; group: string; short: string; usage: string; detail: string; examples: string[]; also?: string[] }
export const HELP: HelpEntry[] = [
  {
    cmd: 'prts',
    group: 'Conversation (AI)',
    short: 'Talk to PRTS: lore, game help, research, or just chat',
    usage: '/prts message:<anything>',
    detail:
      'The only command answered by the AI. Ask about Arknights story and characters, game mechanics, or anything else. PRTS searches the wiki, the story scripts and the web when needed, and cites sources. Long questions may take a moment: a "Retrieving records..." reply comes first. Needs security clearance level 3 (see `/clearance`).',
    examples: ['/prts message: What is Originium?', '/prts message: Explain the Kazdel civil war briefly', '/prts message: Good morning, PRTS'],
  },
  {
    cmd: 'operator',
    group: 'Arknights records',
    short: 'Operator card: class, faction, tier, modules, art, links',
    usage: '/operator name:<operator>',
    detail:
      'Shows a compact card like the wiki infobox: rarity, class, branch, position, faction, trait, summons, tags, how to get them, tier (AK Tier List), alternate versions, their skills, with the class icon, rarity stars and the faction emblem, their modules with a rating, and E2 art. Buttons open the details privately: **Skills** (one skill per page with its icon: activation, SP recovery, SP cost and initial SP, duration and the effect, with buttons for Lv7 and Masteries 1 to 3), **Modules** (one module per page with buttons to switch: what it does in plain words, its stats and the DragonGJY verdict, plus a Community review tab with pros and cons), **Outfits** (like /skin) and **Base skills** (like /base), plus links to the wiki, Myrtle, story records and voice lines. Names autocomplete as you type. For non-operators (NPCs) it shows a wiki summary and their story appearances.',
    examples: ['/operator name: Texas', '/operator name: Wang'],
  },
  {
    cmd: 'tier',
    group: 'Arknights records',
    short: 'AK Tier List by tier, class or operator',
    usage: '/tier [tier:<EX…C->] [class:<class>] [operator:<name>]',
    detail:
      "With no options: every grade, one page per grade with names grouped by class (use the page buttons). Pick a tier, a class, or both to filter. With operator: a card with their grade, the sheet's written assessment and their rating history. Fan-made list for the global server, assuming full investment; refreshed from the Google Sheet every 6 hours.",
    examples: ['/tier', '/tier tier: S+', '/tier class: Medic', '/tier operator: Texas the Omertosa'],
  },

  {
    cmd: 'farm',
    group: 'Arknights records',
    short: 'Best stages to farm a material',
    usage: '/farm material:<material>',
    detail:
      'Lists the 10 most sanity-efficient stages for a material, with efficiency relative to the best stage and the main drop rate. Data from the PeterYR sheet (Penguin Statistics), refreshed every 6 hours; new material families appear under their proper names as soon as the sheet adds them. Materials autocomplete.',
    examples: ['/farm material: Device', '/farm material: Orirock', '/farm material: RMA70-12'],
  },
  {
    cmd: 'recruit',
    group: 'Arknights records',
    short: 'Recruitment tag calculator',
    usage: '/recruit tags:<tag, tag, ...>',
    detail:
      'Enter the tags shown in your recruitment slot, separated by commas (each one autocompletes as you type). PRTS lists every tag combination that guarantees a 4★ or better operator, assuming a 9:00:00 timer, plus 1★ Robot combos. If nothing is guaranteed, it says so.',
    examples: ['/recruit tags: Crowd-Control, Melee', '/recruit tags: Top Operator, Defender, Slow'],
  },
  {
    cmd: 'base',
    group: 'Arknights records',
    short: 'Base (RIIC) skills and team combos',
    usage: '/base [operator:<name>] [team:<team>] [facility:<facility>]',
    detail:
      "operator: the operator's official base skills (facility and unlock), which facilities they work best in, notes from the RIIC guide, and the team combos they appear in. team: the combo's facility and effect in plain words (no MD/CC shorthand), core members with a portrait, and how it works. facility: one card per combo with its effect and members. No option: an overview of all combos. Refreshed from the RIIC Google Sheet every 6 hours.",
    examples: ['/base operator: Proviso', '/base team: Vermeil Team (EXP)', '/base facility: Trading Post'],
  },
  {
    cmd: 'wiki',
    group: 'Arknights records',
    short: 'Search arknights.wiki.gg',
    usage: '/wiki query:<anything>',
    detail:
      'Finds the best matching wiki page and shows its picture, summary, key facts (race, affiliation, birthplace, status, appearances), links to its sections, and related pages. Page titles autocomplete as you type.',
    examples: ['/wiki query: Kazdel', '/wiki query: Originium'],
  },
  {
    cmd: 'story',
    group: 'Arknights records',
    short: "Find a story chapter and link it in Timo's reader",
    usage: '/story query:<stage code, title or event>',
    detail: "Searches every EN story by stage code, title or event name, with a short synopsis and a link to read it in Timo's Story Reader.",
    examples: ['/story query: 15-12', '/story query: Rewinding Breeze'],
  },
  {
    cmd: 'skin',
    group: 'Arknights records',
    short: 'Operator outfits: art, artist, how to get, animated/chibi',
    usage: '/skin operator:<operator> [outfit:<outfit>]',
    detail:
      'Without outfit: a menu to pick any outfit, and a list of every outfit (default E0/E2 and all skins) with its line, how to get it and the artist, and marks which have animated art and chibi animations. With outfit: shows that outfit’s full official art, artist, release date and links. Outfits autocomplete once the operator is filled in. Animated art and chibis are viewed on the operator’s Myrtle page, which plays them live.',
    examples: ['/skin operator: Reed the Flame Shadow', '/skin operator: Reed the Flame Shadow outfit: Summer Flowers FA075', '/skin operator: Necrass outfit: Default outfit (Elite 2)'],
  },
  {
    cmd: 'myrtle',
    group: 'Myrtle',
    short: 'Myrtle.moe player profiles, rosters and leaderboard',
    usage: '/myrtle profile|roster|pulls|inventory|lookback|showcase|plans [player:] [user:] · search name: · leaderboard [sort] [server] · link player: · unlink',
    detail: [
      'Reads public player data from [myrtle.moe](https://myrtle.moe) (players upload their own account there).',
      '**/myrtle profile [player:] [user:]** level, server, UID, account score and grade, rank, score breakdown, support units, roster stats, account info and a link to the profile',
      '**/myrtle roster [player:] [user:] [operator:] [sort:] [rarity:] [class:]** top builds (E2/level, potential, skill level, masteries, modules), or one operator’s build',
      '**/myrtle pulls [player:] [user:] [banner:]** public headhunting history by banner type (limited, collaboration, standard, kernel, beginner): pulls, 6★/5★ counts and rates, pity since last 6★, latest 6★ and 5★ (only if the player made pulls public)',
      '**/myrtle inventory [player:] [user:] [item:]** public item inventory, highest rarity first, or only items matching a name',
      '**/myrtle lookback [player:] [user:]** progress snapshots over time (operators, E2, masteries, modules, score) with changes between them',
      '**/myrtle showcase [player:] [user:]** favourite operators, enemies and outfits, plus tier lists, from their profile showcase',
      '**/myrtle plans [player:] [user:]** public operator plans: the build each operator is being raised to (promotion, level, skill level, masteries, modules) next to their current build, and which goals are reached',
      '**/myrtle search name:** find players by in-game name',
      '**/myrtle leaderboard [sort:] [server:]** top 15 by total or one category',
      '**/myrtle link player:** link your Discord account to your Myrtle profile, so profile/roster default to you and others can use `user:@you` · **/myrtle unlink** removes it',
      '`player:` takes a name (it autocompletes), Name#1234, a UID or a myrtle.moe/user link. Private profiles and hidden fields are not shown.',
    ].join('\n'),
    examples: [
      '/myrtle link player: Doctor#1234',
      '/myrtle profile',
      '/myrtle profile user: @Texas',
      '/myrtle roster sort: mastery',
      '/myrtle roster operator: Suzuran',
      '/myrtle leaderboard sort: base_score',
    ],
  },
  {
    cmd: 'links',
    group: 'Arknights records',
    short: 'Useful Arknights sites and the community sheets PRTS uses',
    usage: '/help command: links',
    detail: 'Wiki, story reader, Myrtle, Penguin Statistics, planners, and the community sheets PRTS uses.',
    examples: ['/help command: links'],
  },

  {
    cmd: 'roll',
    group: 'Utilities',
    short: 'Dice, coin toss, or let PRTS choose',
    usage: '/roll dice [dice:<expression>] [reason:<text>] | coin [count:<1-100>] [call:<heads|tails>] [heads:<1-99 %>] [reason:] | choose options:<a | b | c> [reason:]',
    detail:
      'dice: default 1d20. Supports several dice and modifiers (2d6+3, 1d20+1d4-1), keep highest/lowest (4d6kh3, 2d20kl1), and percentile (d%). Max 100 dice. Kept maximum rolls are bold, dropped dice are struck through, and the reply explains the notation the roll uses.\ncoin: one coin, or up to 100 with a heads/tails tally. Call it beforehand if you like, and set heads: to weight the coin (for example heads: 70 for a 70% chance of heads).\nchoose: separate options with | or commas; PRTS picks one at random, without hesitation.\nEvery /roll takes an optional reason, shown as the title.',
    examples: ['/roll dice', '/roll dice dice: 4d6kh3 reason: Strength', '/roll coin count: 10', '/roll choose options: tea | coffee | juice'],
  },

  {
    cmd: 'music',
    group: 'Audio',
    short: 'Music player in your voice channel',
    usage:
      '/music play song:<link, search or file> | search | radio | artist | queue | history | skip count:<n> | skipto position:<n> | move from:<n> to:<n> | replay | pause | resume | loop | shuffle | remove | clear | stop | lyrics | nowplaying | list',
    detail:
      "Join a voice channel first. play accepts YouTube/SoundCloud links and playlists, Spotify track links, search words, uploaded audio files, or songs from the bot's music folder. Each song gets a now-playing panel with buttons; actions like skip or pause are logged publicly with who did them, and when everything has played the panel becomes a summary of the session. play has options shuffle and next (play right after the current song); replay queues a past song again; queue and history are private views of what is next and what was played. search lets you pick from results; radio plays similar songs; artist shuffles an artist; lyrics posts the lyrics in the chat (current song, or name a song and artist). Clearance: queue, history, now playing, list and lyrics are open to everyone; playing and controls need level 2 (Operator); stop and clear need level 4 (Staff) or Manage Server.",
    examples: ['/music play song: arknights ost', '/music search query: lofi', '/music radio', '/music skip'],
  },
  {
    cmd: 'status',
    group: 'Utilities',
    short: 'Is the narrative core online?',
    usage: '/status',
    detail:
      'Shows whether the Claude Code narrator is connected, when the AI last replied, how many requests are waiting, the bot uptime and (from clearance level 3) which device PRTS is running on. Only you can see the answer. It also shows which AI answers /prts and each module, and whether it can be reached.',
    examples: ['/status'],
  },
  {
    cmd: 'help',
    group: 'Utilities',
    short: 'This guide',
    usage: '/help [command:<name>]',
    detail:
      "With no option: the list of all commands, with a menu to open any command's details. With a command: details and examples. The first time you open it, PRTS greets you with its welcome screen.",
    examples: ['/help', '/help command: recruit'],
  },
]
// /help command: suggests from the table above as you type (no 25-entry limit).
const fillHelpChoices = () => {}
/** command: suggestions for /help. */
export function helpSuggestions(q: string): { name: string; value: string }[] {
  const n = q.trim().toLowerCase().replace(/^\//, '')
  return HELP.filter(h => !n || h.cmd.includes(n) || h.short.toLowerCase().includes(n))
    .slice(0, 25)
    .map(h => ({ name: clip(h.cmd === 'links' ? 'Useful sites' : `/${h.cmd} · ${h.short}`, 100), value: h.cmd }))
}
/** Every /help entry (for the test that keeps /help in step with the commands). */
export const helpEntries = (): readonly HelpEntry[] => HELP
/** Other modules add their commands to /help here. */
export function registerHelp(entries: HelpEntry[]): void {
  const at = HELP.findIndex(h => h.cmd === 'status')
  HELP.splice(at < 0 ? HELP.length : at, 0, ...entries)
  fillHelpChoices()
}

export function helpDetail(h: HelpEntry): EmbedBuilder {
  const e = embed(h.cmd === 'links' ? 'Useful sites' : `/${h.cmd}`)
    .setDescription(h.detail)
    .addFields({ name: 'Usage', value: '`' + h.usage + '`' }, { name: 'Examples', value: h.examples.map(x => '`' + x + '`').join('\n') || '—' })
  if (!/\(AI\)/.test(h.group)) e.setFooter({ text: `${FOOTER} · Answered instantly by the bot (no AI)` })
  return e
}

// /help pages: page 0 is the overview, then one page per group (like the test sheet's areas),
// each with a details menu for its own commands. Buttons: ark:help:page:<n>.
const GROUP_ORDER = ['Conversation (AI)', 'Utilities', 'Arknights records', 'Myrtle', 'Audio', 'Security clearance']
export const helpGroups = (): string[] => {
  const all = [...new Set(HELP.map(h => h.group))]
  return [...GROUP_ORDER.filter(g => all.includes(g)), ...all.filter(g => !GROUP_ORDER.includes(g))]
}
const inGroup = (g: string) => [...HELP.filter(x => x.group === g && x.cmd !== 'links'), ...HELP.filter(x => x.group === g && x.cmd === 'links')]

/** The details menu: one group's commands (or every command, up to 25). */
export function helpMenu(group?: string): ActionRowBuilder<StringSelectMenuBuilder> {
  const list = group ? inGroup(group) : HELP
  return new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId('ark:help')
      .setPlaceholder(group ? `Details for a ${group.replace(/ \(AI\)/, '')} command…` : 'Details and examples for a command…')
      .addOptions(list.slice(0, 25).map(h => ({ label: h.cmd === 'links' ? 'Useful sites' : `/${h.cmd}`, value: h.cmd, description: clip(h.short, 100) }))),
  )
}

function helpNav(page: number): ActionRowBuilder<ButtonBuilder> {
  const groups = helpGroups()
  const total = groups.length + 1
  const label = page === 0 ? 'Overview' : groups[page - 1]
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(`ark:help:page:${page - 1}`)
      .setLabel('◀')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(page === 0),
    new ButtonBuilder()
      .setCustomId('ark:help:page:info')
      .setLabel(clip(`${label} · ${page + 1}/${total}`, 80))
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(true),
    new ButtonBuilder()
      .setCustomId(`ark:help:page:${page + 1}`)
      .setLabel('▶')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(page >= total - 1),
  )
}

/** One /help page: 0 = overview, 1.. = a group. */
export function helpPage(page: number): { embeds: EmbedBuilder[]; components: ActionRowBuilder<any>[] } {
  const groups = helpGroups()
  const p = Math.max(0, Math.min(page, groups.length))
  if (p === 0) {
    const e = embed('Function list').setDescription(
      'All systems operational. Welcome home.\nUse ▶ for one page per group of commands, or pick a command from the menu for its options and examples. Every command also has `private:`, so that only you see the reply.',
    )
    for (const g of groups)
      e.addFields({
        name: g,
        value: clip(
          inGroup(g)
            .map(h => (h.cmd === 'links' ? 'Useful sites' : `/${h.cmd}`))
            .join(' · '),
          1024,
        ),
      })
    e.setFooter({ text: `${FOOTER} · Commands marked (AI) use the AI; everything else is answered instantly by the bot` })
    return { embeds: [e], components: [helpNav(0)] }
  }
  const g = groups[p - 1]
  const e = embed(`Function list · ${g}`).setDescription(
    clip(
      inGroup(g)
        .map(h => (h.cmd === 'links' ? `**Useful sites** · \`/help command: links\`` : `**/${h.cmd}** · ${h.short}\n\`${clip(h.usage, 180)}\``))
        .join('\n\n'),
      4000,
    ),
  )
  e.setFooter({ text: `${FOOTER} · ${g} · pick a command below for its details and examples` })
  return { embeds: [e], components: [helpNav(p), helpMenu(g)] }
}

export async function cmdHelp(i: ChatInputCommandInteraction, eph: boolean) {
  const which = i.options.getString('command')
  if (which) {
    if (which === 'links') return i.reply({ embeds: [linksEmbed()], flags: ephFlag(eph) })
    const h = HELP.find(x => x.cmd === which)
    if (h) return i.reply({ embeds: [helpDetail(h)], flags: ephFlag(eph) })
  }
  const view = helpPage(0)
  // The first /help a person opens starts with the PRTS welcome splash.
  if (firstTime('help', i.user.id) && existsSync(SPLASH)) {
    view.embeds[0]
      .setDescription(`Identity verification complete. Welcome to the Primitive Rhodes Island Terminal Service.\n\n${view.embeds[0].data.description ?? ''}`)
      .setImage('attachment://prts-welcome.png')
    return i.reply({ ...view, files: [{ attachment: SPLASH, name: 'prts-welcome.png' }], flags: ephFlag(eph) })
  }
  return i.reply({ ...view, flags: ephFlag(eph) })
}
