// PRTS music: plays local files, uploaded attachments, direct media links and
// pages yt-dlp understands (YouTube, SoundCloud, Bandcamp...) in a voice channel.
// Spotify track links are looked up by title and played from YouTube, because
// Spotify audio itself is DRM-protected.
// Handled directly by the bot (no Claude round trip), so it answers instantly.
// UI: a PRTS-styled "now playing" panel with control buttons, refreshed live.
// The parts live in src/music/<part>.ts; this file re-exports their API.
import { COLOR as THEME } from './theme.ts'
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
import { linePages, paged } from './pages.ts'
import { handleVoice, handleVoiceAutocomplete } from './voice.ts'
import { spawn, type ChildProcess } from 'child_process'
import { findLyrics, type LyricsQuery } from './lyrics.ts'
import { readdirSync, statSync, mkdirSync, readFileSync, writeFileSync } from 'fs'
import { join, relative, extname, basename, dirname } from 'path'
import { ROOT, CACHE_DIR } from './paths.ts'

export * from './music/state.ts'
export * from './music/sources.ts'
export * from './music/panel.ts'
export * from './music/playback.ts'
export * from './music/lyrics-post.ts'
export * from './music/command.ts'
export * from './music/ui.ts'
