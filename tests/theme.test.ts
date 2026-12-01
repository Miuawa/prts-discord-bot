import { describe, expect, test } from 'bun:test'
import { EmbedBuilder } from 'discord.js'
import { CHAT_FOOTER, brand, frameChunks, stampEmbeds } from '../src/theme.ts'

describe('PRTS theme', () => {
  test('adds the section header only where none is set', () => {
    const a = new EmbedBuilder().setTitle('a')
    const b = new EmbedBuilder().setAuthor({ name: 'Wiki record' })
    stampEmbeds({ embeds: [a, b] }, 'Operator Archives')
    expect(a.data.author?.name).toBe('PRTS · Operator Archives')
    expect(b.data.author?.name).toBe('Wiki record')
    expect(stampEmbeds('plain text', 'X')).toBe('plain text')
  })
  test('brand stamps every reply an interaction sends', async () => {
    const sent: any[] = []
    const i = brand({ reply: async (p: any) => sent.push(p), editReply: async (p: any) => sent.push(p), followUp: async (p: any) => sent.push(p) }, 'Combat Records')
    await i.reply({ embeds: [new EmbedBuilder()] })
    await i.editReply({ embeds: [{ title: 'raw' }] })
    expect(sent[0].embeds[0].data.author.name).toBe('PRTS · Combat Records')
    expect(sent[1].embeds[0].author.name).toBe('PRTS · Combat Records')
  })
  test('frames /prts replies: no header, the footer under the last part', () => {
    expect(frameChunks(['Understood.'], true)).toEqual([`Understood.\n${CHAT_FOOTER}`])
    const two = frameChunks(['part one', 'part two'], true)
    expect(two[0]).toBe('part one')
    expect(two[1]).toBe(`part two\n${CHAT_FOOTER}`)
    // A header or footer the model wrote itself is removed, wherever it is.
    expect(frameChunks(['-# PRTS · Terminal Interface\nHi\n-# Primitive Rhodes Island Terminal Service'], true)).toEqual([`Hi\n${CHAT_FOOTER}`])
    expect(frameChunks(['Hi.\n\nPRTS · Terminal Interface'], true)).toEqual([`Hi.\n${CHAT_FOOTER}`])
  })
})

import { span, visit } from '../src/visits.ts'
describe('PRTS visits', () => {
  test('first visit, same day, next day, long absence', () => {
    const id = `test-${Math.random()}`
    const t0 = new Date(2026, 10, 1, 9, 0).getTime()
    expect(visit(id, t0).first_visit).toBe('true')
    expect(visit(id, t0 + 3_600_000).first_visit_today).toBeUndefined()
    expect(visit(id, t0 + 86_400_000).first_visit_today).toBe('true')
    expect(visit(id, t0 + 13 * 86_400_000 + 4 * 3_600_000).away_for).toBe('12 days, 4 hours')
    expect(span(60_000)).toBe('1 minute')
  })
})

import { terminalPayload, terminalText } from '../src/theme.ts'
describe('terminal system lines', () => {
  test('a plain [PRTS] line becomes a terminal block; failures read "error:"; no colour codes', () => {
    const ok = terminalText('[PRTS] Personnel record updated. You will be addressed as **Texas**.')!
    expect(ok).toBe('```\n> Personnel record updated. You will be addressed as Texas.\n```')
    expect(terminalText('[PRTS] Insufficient permissions. This needs level 5.')).toBe('```\nerror: insufficient permissions. This needs level 5.\n```')
    expect(ok).not.toContain('\u001b')
  })
  test('AI answers (with the card footer) are never boxed, and lose a stray [PRTS] tag', () => {
    expect(terminalText('[PRTS] Hello, Doctor.\n-# Primitive Rhodes Island Terminal Service')).toBeNull()
    expect(frameChunks(['[PRTS] Test command received.'], true)).toEqual([`Test command received.\n${CHAT_FOOTER}`])
  })
  test('lines Discord must render stay as they are; subtext stays outside the block', () => {
    expect(terminalText('[PRTS] Confirmed for <@123>.')).toBeNull()
    expect(terminalText('[PRTS] See https://example.com')).toBeNull()
    expect(terminalText('Hello')).toBeNull()
    expect(terminalText('[PRTS] Done.\n-# small print')).toMatch(/```\n-# small print$/)
    expect(terminalPayload({ content: '[PRTS] Done.', flags: 64 })).toMatchObject({ flags: 64 })
  })
})

import { fullTerminal, plainTerm } from '../src/theme.ts'
describe('full terminal output', () => {
  test('markdown, links, times and mentions become plain text; links are kept', () => {
    const links: { label: string; url: string }[] = []
    expect(plainTerm('**Texas** · [wiki](https://x.test/t) · <@1> · <:orirock:2>', links, { user: () => 'hierda' })).toBe('Texas · wiki · @hierda · :orirock:')
    expect(links).toEqual([{ label: 'wiki', url: 'https://x.test/t' }])
  })
  test('a card becomes one terminal block with the command typed back; no pictures at all', () => {
    const card = new EmbedBuilder()
      .setAuthor({ name: 'PRTS · Combat Records' })
      .setTitle('1-7')
      .setURL('https://w.test/1-7')
      .setDescription('**Main story**')
      .addFields({ name: 'Drops', value: 'Orirock' })
      .setImage('https://img.test/a.png')
      .setFooter({ text: 'Primitive Rhodes Island Terminal Service' })
    const out: any = fullTerminal({ embeds: [card] }, { echo: '> /stage name: 1-7' })
    expect(out.embeds).toHaveLength(1)
    const d = out.embeds[0].data
    expect(d.description).toContain('```\n> /stage name: 1-7\n> accessing combat records...\n\n> 1-7\n\nMain story\n\n-- drops --\nOrirock')
    expect(d.description).toContain('[1-7](https://w.test/1-7)')
    expect(d.image).toBeUndefined()
    expect(d.thumbnail).toBeUndefined()
  })
})

test('terminal look: link buttons become links under the block, other buttons stay', async () => {
  const { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder: EB } = await import('discord.js')
  const { fullTerminal: ft } = await import('../src/theme.ts')
  const row = new ActionRowBuilder<any>().addComponents(
    new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel('Wiki').setURL('https://w.test/1-7'),
    new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel('Wiki search').setURL('https://w.test/search'),
    new ButtonBuilder().setStyle(ButtonStyle.Secondary).setLabel('Modules').setCustomId('x'),
  )
  const out: any = ft({ embeds: [new EB().setTitle('1-7').setURL('https://w.test/1-7').setDescription('x')], components: [row] })
  expect(out.embeds[0].data.description).toContain('[1-7](https://w.test/1-7) · [Wiki search](https://w.test/search)')
  expect(out.components).toHaveLength(1)
  expect(out.components[0].components.map((c: any) => c.label)).toEqual(['Modules'])
})
