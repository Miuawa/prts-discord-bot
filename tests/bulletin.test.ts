// /events announce bulletins: a card and its gallery pictures always travel in one message.
import { expect, test } from 'bun:test'
import { EmbedBuilder } from 'discord.js'
import { packBulletins } from '../src/arkplus.ts'

const group = (n: number) => Array.from({ length: n }, () => new EmbedBuilder())

test('bulletins are packed into messages of at most 10 embeds, never split', () => {
  const msgs = packBulletins([group(4), group(4), group(3), group(1)])
  expect(msgs.map(m => m.length)).toEqual([8, 4])
  expect(packBulletins([group(1), group(1)]).map(m => m.length)).toEqual([2])
  expect(packBulletins([])).toEqual([])
})
