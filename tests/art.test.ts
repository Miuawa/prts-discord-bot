import { describe, expect, test } from 'bun:test'
import { classEmo, emblemFiles, emo, setEmojiForTest, starsOf } from '../src/art.ts'

describe('art', () => {
  test('emoji fall back to text until they are uploaded', () => {
    setEmojiForTest({})
    expect(starsOf(3)).toBe('★★★')
    expect(emo('lmd')).toBe('')
    setEmojiForTest({ star: '1', vanguard: '2', lmd: '3' })
    expect(starsOf(2)).toBe('<:prts_star:1><:prts_star:1>')
    expect(classEmo('Vanguard')).toBe('<:prts_vanguard:2> ')
    expect(emo('LMD')).toBe('<:prts_lmd:3> ')
    setEmojiForTest({})
  })

  test('faction emblems try the parent faction and Rhodes Island teams', () => {
    expect(emblemFiles('Yan-Sui')).toEqual(['Yan-Sui.png', 'Yan.png'])
    expect(emblemFiles('Reserve Op Team A4')).toContain('Rhodes Island.png')
    expect(emblemFiles('Blacksteel Worldwide')).toContain('Blacksteel.png')
    expect(emblemFiles('Chiave Gang')).toEqual(['Chiave Gang.png'])
  })
})
