// Part of src/music.ts (split 2026-12-01): command.
import { COLOR as THEME } from '../theme.ts'
import {
  joinVoiceChannel,
  getVoiceConnection,
  createAudioPlayer,
  createAudioResource,
  AudioPlayerStatus,
  NoSubscriberBehavior,
  VoiceConnectionStatus,
  StreamType,
  entersState,
  type AudioPlayer,
  type AudioResource,
} from '@discordjs/voice'
import {
  EmbedBuilder,
  MessageFlags,
  ButtonBuilder,
  ButtonStyle,
  ActionRowBuilder,
  StringSelectMenuBuilder,
  type StringSelectMenuInteraction,
  type Guild,
  type ChatInputCommandInteraction,
  type ButtonInteraction,
  type AutocompleteInteraction,
  type GuildMember,
  type Message,
} from 'discord.js'
import { linePages, paged } from '../pages.ts'
import { handleVoice, handleVoiceAutocomplete } from '../voice.ts'
import { spawn, type ChildProcess } from 'child_process'
import { findLyrics, type LyricsQuery } from '../lyrics.ts'
import { readdirSync, statSync, mkdirSync, readFileSync, writeFileSync } from 'fs'
import { join, relative, extname, basename, dirname } from 'path'
import { ROOT, CACHE_DIR } from '../paths.ts'
import { sendLyrics, trackQuery } from './lyrics-post.ts'
import { leave, refreshPanel, startTimer, statusOf } from './panel.ts'
import { cleanup, getState, playNext, queueReply, shuffle } from './playback.ts'
import { PICK_TTL, artistTracks, fileTitle, listSongs, newPick, radioTracks, resolveQuery, searchPlaylists, searchSongs, ytId } from './sources.ts'
import { AUTHOR, COLOR, FOOTER, MAX_PLAYLIST, MAX_QUEUE, MUSIC_DIR, type Track, histAll, len, link, norm, short, states } from './state.ts'

// ---------- slash command ----------
// Every action answers with ok + a one-line message. Successes are public log
// lines (who did what); failures stay private to the person who asked.
export type Result = { ok: boolean; msg: string }
export const fail = (msg: string): Result => ({ ok: false, msg })

// Deferred private reply: drop it when the public panel/log already says it all.
export async function settle(i: { editReply: (o: any) => Promise<unknown>; deleteReply: () => Promise<unknown> }, r: Result): Promise<void> {
  if (r.ok) await i.deleteReply().catch(() => {})
  else await i.editReply({ content: r.msg, components: [] }).catch(() => {})
}

export async function handleMusic(i: ChatInputCommandInteraction): Promise<void> {
  const sub = i.options.getSubcommand()
  if (sub === 'voice') return handleVoice(i)
  const guild = i.guild
  if (!guild) {
    await i.reply({ content: '[PRTS] Audio functions are only available inside a server. I apologize for the inconvenience.', flags: MessageFlags.Ephemeral })
    return
  }
  const st = states.get(guild.id)

  switch (sub) {
    case 'list': {
      const f = i.options.getString('filter')
      let songs = listSongs()
      if (f) songs = songs.filter(s => norm(relative(MUSIC_DIR, s)).includes(norm(f)))
      // The music folder is the bot owner's own collection of audio files on the PC that runs PRTS.
      const about =
        'These are audio files stored on the computer that runs PRTS, in its music folder (the owner adds them). Play one with `/music play song:<name>`; anyone can also play YouTube links or upload a file with `/music play file:`.'
      const lines = songs.map((s, n) => `\`${String(n + 1).padStart(3, '0')}\` ${fileTitle(s)}`)
      const make = (body: string, k: number, n: number) =>
        new EmbedBuilder()
          .setColor(COLOR.playing)
          .setAuthor({ name: AUTHOR })
          .setTitle(`Music archive · ${songs.length} file${songs.length === 1 ? '' : 's'}${f ? ` matching "${short(f, 30)}"` : ''}`)
          .setDescription(`${about}\n\n${body || '_No audio files found in the music folder._'}`)
          .setFooter({ text: `${FOOTER}${n > 1 ? ` · page ${k + 1} of ${n}` : ''}` })
      await i.reply({ ...paged(lines.length ? linePages(lines, make, 3000, 25) : [make('', 0, 1)]), flags: MessageFlags.Ephemeral })
      return
    }
    case 'lyrics': {
      const song = i.options.getString('song')
      const artist = i.options.getString('artist') ?? undefined
      const cur = st?.current
      if (!song && !cur) {
        await i.reply({ content: '[PRTS] No playback in progress. Please specify a song.', flags: MessageFlags.Ephemeral })
        return
      }
      await i.deferReply()
      const q: LyricsQuery = song ? { title: song, artist } : { ...trackQuery(cur!), ...(artist ? { artist } : {}) }
      await sendLyrics(i, q, (i.member as GuildMember | null)?.displayName)
      return
    }
    case 'play': {
      const member = i.member as GuildMember | null
      const vc = member?.voice?.channel
      if (!vc) {
        await i.reply({ content: '[PRTS] Please join a voice channel first. I will follow without hesitation.', flags: MessageFlags.Ephemeral })
        return
      }
      const query = i.options.getString('song')
      const file = i.options.getAttachment('file')
      if (!query && !file) {
        await i.reply({ content: '[PRTS] Please give a link, search words, a file name, or upload a file.', flags: MessageFlags.Ephemeral })
        return
      }
      await i.deferReply({ flags: MessageFlags.Ephemeral })
      const found: Track[] = []
      try {
        if (file) found.push({ title: fileTitle(file.name), kind: 'file', ref: file.url, url: file.url, source: 'Upload', duration: file.duration ?? undefined })
        if (query) found.push(...(await resolveQuery(query)))
      } catch (err) {
        await i.editReply(`[PRTS] Retrieval failed. I apologize. (${short(String((err as Error).message ?? err), 180)})`)
        return
      }
      if (!found.length) {
        await i.editReply('[PRTS] No matching audio record found. I apologize.')
        return
      }
      const mix = i.options.getBoolean('shuffle') && found.length > 1
      if (mix) shuffle(found)
      await settle(i, await enqueue(i, member!, found, mix ? `🔀 **${found.length} tracks** (shuffled)` : undefined, !!i.options.getBoolean('next')))
      return
    }
    case 'search': {
      const q = i.options.getString('query', true)
      const type = (i.options.getString('type') ?? 'songs') as 'songs' | 'playlists'
      await i.deferReply({ flags: MessageFlags.Ephemeral })
      try {
        if (type === 'songs') {
          const tracks = (await searchSongs(q, 10)).slice(0, 10)
          if (!tracks.length) {
            await i.editReply('[PRTS] No search results found. I apologize.')
            return
          }
          const token = newPick({ userId: i.user.id, expires: Date.now() + PICK_TTL, kind: 'songs', tracks })
          const menu = new StringSelectMenuBuilder()
            .setCustomId(`music:pick:${token}`)
            .setPlaceholder('Select one or more tracks to queue')
            .setMinValues(1)
            .setMaxValues(tracks.length)
            .addOptions(
              tracks.map((t, n) => ({
                label: short(t.title, 100),
                value: String(n),
                description: short(`${t.artist ?? t.source} · ${len(t)}`, 100),
              })),
            )
          await i.editReply({
            content: `**[PRTS] Search results** for “${short(q, 80)}” · ${tracks.length} track(s). Select to queue.`,
            components: [new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(menu)],
          })
        } else {
          const lists = await searchPlaylists(q, 10)
          if (!lists.length) {
            await i.editReply('[PRTS] No playlist records found. I apologize.')
            return
          }
          const token = newPick({ userId: i.user.id, expires: Date.now() + PICK_TTL, kind: 'playlists', lists })
          const menu = new StringSelectMenuBuilder()
            .setCustomId(`music:pick:${token}`)
            .setPlaceholder('Select a playlist to queue')
            .setMinValues(1)
            .setMaxValues(1)
            .addOptions(lists.map((p, n) => ({ label: short(p.title, 100), value: String(n), description: short(p.owner ? `by ${p.owner}` : 'YouTube playlist', 100) })))
          await i.editReply({
            content: `**[PRTS] Playlist results** for “${short(q, 80)}”. Up to ${MAX_PLAYLIST} tracks are queued from the one you pick.`,
            components: [new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(menu)],
          })
        }
      } catch (err) {
        await i.editReply(`[PRTS] Search failed. I apologize. (${short(String((err as Error).message ?? err), 180)})`)
      }
      return
    }
    case 'radio': {
      const member = i.member as GuildMember | null
      if (!member?.voice?.channel) {
        await i.reply({ content: '[PRTS] Please join a voice channel first.', flags: MessageFlags.Ephemeral })
        return
      }
      const seed = i.options.getString('seed') ?? st?.current?.url ?? st?.current?.title
      if (!seed) {
        await i.reply({ content: '[PRTS] No playback in progress. Please specify a song to begin the radio from.', flags: MessageFlags.Ephemeral })
        return
      }
      await i.deferReply({ flags: MessageFlags.Ephemeral })
      await settle(i, await startRadio(i, member, seed))
      return
    }
    case 'artist': {
      const member = i.member as GuildMember | null
      if (!member?.voice?.channel) {
        await i.reply({ content: '[PRTS] Please join a voice channel first.', flags: MessageFlags.Ephemeral })
        return
      }
      const name = i.options.getString('name', true)
      const count = i.options.getInteger('count') ?? 15
      await i.deferReply({ flags: MessageFlags.Ephemeral })
      try {
        const tracks = await artistTracks(name, count)
        if (!tracks.length) {
          await i.editReply(`[PRTS] No songs found for ${short(name, 60)}. I apologize.`)
          return
        }
        for (const t of tracks) t.source = `Artist shuffle · ${short(name, 40)}`
        await settle(i, await enqueue(i, member, tracks, `${tracks.length} shuffled songs by **${short(name, 60)}**`))
      } catch (err) {
        await i.editReply(`[PRTS] Artist lookup failed. I apologize. (${short(String((err as Error).message ?? err), 180)})`)
      }
      return
    }
    case 'nowplaying': {
      if (!st?.current) {
        await i.reply({ content: '[PRTS] No playback in progress.', flags: MessageFlags.Ephemeral })
        return
      }
      if (i.channel && 'send' in i.channel) st.channel = i.channel as any
      await i.reply({ content: '[PRTS] Playback panel refreshed.', flags: MessageFlags.Ephemeral })
      await refreshPanel(guild.id, true)
      return
    }
    case 'queue': {
      await i.reply({ ...queueReply(st), flags: MessageFlags.Ephemeral })
      return
    }
    case 'replay': {
      const member = i.member as GuildMember | null
      if (!member?.voice?.channel) {
        await i.reply({ content: '[PRTS] Please join a voice channel first.', flags: MessageFlags.Ephemeral })
        return
      }
      const n = i.options.getInteger('position') ?? 1
      const past = histAll()[guild.id] ?? []
      const h = past[past.length - n]
      if (!h?.url) {
        await i.reply({
          content: h ? '[PRTS] That record has no link on file, so it cannot be replayed. I apologize.' : '[PRTS] No record at that position in `/music history`.',
          flags: MessageFlags.Ephemeral,
        })
        return
      }
      await i.deferReply({ flags: MessageFlags.Ephemeral })
      try {
        const tracks = (await resolveQuery(h.url)).slice(0, 1)
        if (!tracks.length) {
          await i.editReply('[PRTS] Retrieval failed: the record could not be loaded again. I apologize.')
          return
        }
        await settle(i, await enqueue(i, member, tracks, `🔁 **${short(h.title)}** again`, true))
      } catch (err) {
        await i.editReply(`[PRTS] Replay failed. I apologize. (${short(String((err as Error).message ?? err), 180)})`)
      }
      return
    }
    case 'history': {
      const n = i.options.getInteger('count') ?? 15
      const all = histAll()[guild.id] ?? []
      const list = all.slice(-n).reverse()
      if (!list.length) {
        await i.reply({ content: '[PRTS] No playback records on file for this server.', flags: MessageFlags.Ephemeral })
        return
      }
      const e = new EmbedBuilder()
        .setColor(COLOR.idle)
        .setAuthor({ name: AUTHOR })
        .setTitle(`Music log · last ${list.length} song(s)`)
        .setDescription(
          list
            .map(h => `${h.skipped ? '⏭' : '✔'} ${link(h.title, h.url, 60)}${h.requester ? ` · ${short(h.requester, 20)}` : ''} · \`${len(h)}\` · <t:${Math.floor(h.at / 1000)}:R>`)
            .join('\n')
            .slice(0, 4000),
        )
        .setFooter({ text: `${all.length} song(s) on record · ${FOOTER}` })
      await i.reply({ embeds: [e], flags: MessageFlags.Ephemeral })
      return
    }
    default: {
      const r = await control(
        guild.id,
        sub,
        i.member as GuildMember | null,
        i.options.getInteger('position') ?? i.options.getInteger('count') ?? i.options.getInteger('from') ?? undefined,
        i.options.getInteger('to') ?? undefined,
      )
      await i.reply(r.ok ? { content: r.msg } : { content: r.msg, flags: MessageFlags.Ephemeral })
    }
  }
}

// Join the member's voice channel if needed, queue the tracks, start playback.
// Returns a short private confirmation for the person who asked.
export type AnyInteraction = { guild: Guild | null; channel: any; user: { username: string } }
export async function enqueue(i: AnyInteraction, member: GuildMember, found: Track[], label?: string, atFront = false): Promise<Result> {
  const guild = i.guild!
  const vc = member.voice?.channel
  if (!vc) return fail('[PRTS] Please join a voice channel first. I will follow without hesitation.')
  const who = member.displayName ?? i.user.username
  for (const t of found) t.requester = who

  const state = getState(guild.id)
  state.guild = guild
  if (i.channel && 'send' in i.channel) state.channel = i.channel
  let conn = getVoiceConnection(guild.id)
  if (!conn || conn.joinConfig.channelId !== vc.id) {
    conn = joinVoiceChannel({ channelId: vc.id, guildId: guild.id, adapterCreator: guild.voiceAdapterCreator, selfDeaf: true })
    try {
      await entersState(conn, VoiceConnectionStatus.Ready, 20_000)
    } catch (err) {
      conn.destroy()
      return fail(`[PRTS] Voice connection failed. I apologize. Please check that I may Connect and Speak in ${vc.name}. (${short(String(err), 150)})`)
    }
    const c = conn
    c.on(VoiceConnectionStatus.Disconnected, async () => {
      try {
        await Promise.race([entersState(c, VoiceConnectionStatus.Signalling, 5_000), entersState(c, VoiceConnectionStatus.Connecting, 5_000)])
      } catch {
        c.destroy()
        await leave(guild.id, 'Voice connection lost (disconnected or moved out of the channel). Playback has been terminated. I apologize for the inconvenience.', false)
      }
    })
  }
  if (state.queue.length + found.length > MAX_QUEUE) return fail(`[PRTS] Queue capacity is limited to ${MAX_QUEUE} tracks. I apologize for the inconvenience.`)
  conn.subscribe(state.player)
  startTimer(guild.id)
  if (atFront) state.queue.unshift(...found)
  else state.queue.push(...found)
  const idle = state.player.state.status === AudioPlayerStatus.Idle
  const what = label ?? (found.length === 1 ? `**${short(found[0].title)}**` : `**${found.length} tracks**`)
  if (idle) {
    playNext(guild.id)
    return { ok: true, msg: '' }
  }
  await refreshPanel(guild.id)
  await state.channel?.send(`\`[PRTS]\` ➕ **${who}** queued ${what} (${atFront ? 'plays next' : `position ${state.queue.length - found.length + 1}`}).`).catch(() => {})
  return { ok: true, msg: '' }
}

export async function startRadio(i: AnyInteraction, member: GuildMember, seed: string): Promise<Result> {
  try {
    const st = states.get(i.guild!.id)
    const { seedTitle, tracks } = await radioTracks(seed)
    // If the seed is already playing, don't queue it twice.
    const playingId = ytId(st?.current?.url)
    const list = tracks.filter(t => !playingId || ytId(t.url) !== playingId)
    if (!list.length) return fail('[PRTS] The radio retrieval returned no tracks. I apologize.')
    for (const t of list) t.source = `YouTube radio · ${short(seedTitle, 40)}`
    return await enqueue(i, member, list, `📻 radio from **${short(seedTitle, 60)}** (${list.length} tracks)`)
  } catch (err) {
    return fail(`[PRTS] Radio could not start. I apologize. (${short(String((err as Error).message ?? err), 180)})`)
  }
}

// Shared by slash subcommands and panel buttons. Successful actions return a
// public log line naming who did it.
export async function control(guildId: string, action: string, member: GuildMember | null, n?: number, m?: number): Promise<Result> {
  const st = states.get(guildId)
  const who = member?.displayName ?? 'Operator'
  const log = (icon: string, text: string): Result => ({ ok: true, msg: `\`[PRTS]\` ${icon} **${short(who, 40)}** ${text}` })
  if (!st?.current && action !== 'stop') return fail('[PRTS] No playback in progress.')
  switch (action) {
    case 'skip': {
      const was = st!.current!.title
      const more = Math.min(Math.max((n ?? 1) - 1, 0), st!.queue.length)
      if (more) st!.queue.splice(0, more)
      st!.skipped = true
      st!.player.stop()
      return log('⏭', more ? `skipped **${short(was)}** and ${more} more track(s).` : `skipped **${short(was)}**.`)
    }
    case 'skipto': {
      const target = n ? st!.queue[n - 1] : undefined
      if (!target) return fail(`[PRTS] No record at position ${n}. Please consult \`/music queue\`.`)
      st!.queue.splice(0, n! - 1)
      st!.skipped = true
      st!.player.stop()
      return log('⏭', `jumped to **${short(target.title)}** (skipped ${n! - 1} queued track(s) and the current one).`)
    }
    case 'pause':
      if (!st!.player.pause()) return fail('[PRTS] Playback is already paused.')
      await refreshPanel(guildId)
      return log('⏸', 'paused playback. Standing by.')
    case 'resume':
      if (!st!.player.unpause()) return fail('[PRTS] Playback is not paused.')
      await refreshPanel(guildId)
      return log('▶', 'resumed playback.')
    case 'toggle':
      return control(guildId, statusOf(st!) === 'paused' ? 'resume' : 'pause', member)
    case 'shuffle':
      shuffle(st!.queue)
      await refreshPanel(guildId)
      return log('🔀', `shuffled the queue (${st!.queue.length} track(s)).`)
    case 'loop': {
      st!.loop = st!.loop === 'off' ? 'track' : st!.loop === 'track' ? 'queue' : 'off'
      await refreshPanel(guildId)
      return log('🔁', st!.loop === 'off' ? 'turned loop off.' : st!.loop === 'track' ? 'is looping the current track.' : 'is looping the entire playlist.')
    }
    case 'clear': {
      if (!st!.queue.length) return fail('[PRTS] The queue is already empty.')
      const c = st!.queue.length
      st!.queue = []
      await refreshPanel(guildId)
      return log('🧹', `cleared the queue (${c} track(s)).`)
    }
    case 'remove': {
      const t = n ? st!.queue[n - 1] : undefined
      if (!t) return fail(`[PRTS] No record at position ${n}. Please consult \`/music queue\`.`)
      st!.queue.splice(n! - 1, 1)
      await refreshPanel(guildId)
      return log('➖', `removed **${short(t.title)}** from the queue.`)
    }
    case 'move': {
      const t = n ? st!.queue[n - 1] : undefined
      if (!t || !m) return fail(`[PRTS] No record at position ${n}. Please consult \`/music queue\`.`)
      const to = Math.min(m, st!.queue.length)
      st!.queue.splice(n! - 1, 1)
      st!.queue.splice(to - 1, 0, t)
      await refreshPanel(guildId)
      return log('↕', `moved **${short(t.title)}** to position ${to}${to === 1 ? ' (plays next)' : ''}.`)
    }
    case 'stop': {
      if (!st) return fail('[PRTS] No playback in progress.')
      await cleanup(guildId, `Playback terminated by ${who}. Leaving the voice channel. Thank you for listening.`)
      getVoiceConnection(guildId)?.destroy()
      return log('⏹', 'terminated playback and cleared the queue.')
    }
  }
  return fail('[PRTS] Unrecognized function. I apologize for the inconvenience.')
}
