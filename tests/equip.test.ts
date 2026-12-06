import { describe, expect, test } from 'bun:test'
import { fillTemplate, gradeWord, parseModule, recLevel, statLine, parseSkill } from '../src/equip.ts'

const bb = (o: Record<string, number>) => Object.entries(o).map(([key, value]) => ({ key, value }))
const part = (target: string, extra: any) => ({ target, isToken: false, overrideTraitDataBundle: { candidates: null }, addOrOverrideTalentDataBundle: { candidates: null }, ...extra })

// Shaped like Ch'en's module Y in battle_equip_table.json (EN).
const chenY = {
  phases: [1, 2, 3].map((lv, i) => ({
    equipLevel: lv,
    attributeBlackboard: bb({ atk: [52, 68, 85][i], def: [28, 36, 42][i] }),
    parts: [
      part('TRAIT', {
        overrideTraitDataBundle: {
          candidates: [
            {
              additionalDescription: 'Attacks ignore <@ba.vup>{def_penetrate_fixed}</> DEF',
              unlockCondition: { phase: 'PHASE_2', level: 60 },
              requiredPotentialRank: 0,
              blackboard: bb({ def_penetrate_fixed: 70 }),
            },
          ],
        },
      }),
      ...(lv > 1
        ? [
            part('TALENT_DATA_ONLY', {
              addOrOverrideTalentDataBundle: {
                candidates: [
                  { name: 'Blade Art', upgradeDescription: lv === 3 ? 'ATK +15%, DEF +15%, Physical dodge +18%' : 'ATK +11%', requiredPotentialRank: 0, blackboard: [] },
                  { name: 'Blade Art', upgradeDescription: 'ATK +16% <@ba.talpu>(+1%)</>', requiredPotentialRank: 4, blackboard: [] },
                ],
              },
            }),
          ]
        : []),
    ],
  })),
}

describe('module effects', () => {
  test('fills templates and strips tags', () => {
    expect(fillTemplate('Deals <@ba.vup>{value:0%}</> more damage', bb({ value: 0.1 }))).toBe('Deals 10% more damage')
    expect(fillTemplate('Cost {cost:0}, {missing}', bb({ cost: -2 }))).toBe('Cost -2, {missing}')
  })
  test('parses trait, stats and the stage 3 talent at potential 1', () => {
    const m = parseModule(chenY)!
    expect(m.trait).toEqual({ kind: 'add', text: 'Attacks ignore 70 DEF' })
    expect(m.unlock).toBe('Elite 2, Lv. 60')
    expect(m.talents).toEqual([{ name: 'Blade Art', text: 'ATK +15%, DEF +15%, Physical dodge +18%' }])
    expect(statLine(m.stats)).toBe('ATK +52 → +85 · DEF +28 → +42')
  })
  test('no battle data', () => expect(parseModule(undefined)).toBeNull())
  test('ratings in words', () => {
    expect(gradeWord('A+')).toBe('strong (A+)')
    expect(gradeWord('')).toBe('')
    expect(recLevel('LEVEL 1+')).toBe('stage 1 is the key step, higher stages are a smaller extra')
    expect(recLevel('LEVEL 3')).toBe('worth taking to stage 3')
    expect(recLevel('LEVEL 0')).toBe('not a priority to unlock')
  })
})

describe('parseSkill', () => {
  const lvl = (n: number) => ({
    name: 'Ignition',
    description: 'Deals <@ba.vup>{fk:0%}</> of ATK; RES <@ba.vup>-{-magic_resistance:0%}</> for <@ba.vup>{duration}</> seconds\n<@ba.rem>Can store {ct} charge(s)</>',
    skillType: 'AUTO',
    durationType: 'NONE',
    spData: { spType: 'INCREASE_WITH_TIME', spCost: 10 - n, initSp: n },
    duration: n === 9 ? -1 : 6,
    blackboard: [
      { key: 'fk', value: 2 + n / 10 },
      { key: 'magic_resistance', value: -0.25 },
      { key: 'duration', value: 6 },
      { key: 'ct', value: 3 },
    ],
  })
  const raw = { skillId: 'skchr_amgoat_2', iconId: null, levels: Array.from({ length: 10 }, (_, n) => lvl(n)) }

  test('keeps Lv7 and the three masteries, with filled-in text', () => {
    const k = parseSkill(raw, { unlockCond: { phase: 'PHASE_1', level: 1 } })!
    expect(k.name).toBe('Ignition')
    expect(k.icon).toBe('skchr_amgoat_2')
    expect(k.unlock).toBe('Elite 1')
    expect(k.act).toBe('Auto Trigger')
    expect(k.sp).toBe('Auto Recovery')
    expect(k.levels.map(l => l.lv)).toEqual(['Lv7', 'M1', 'M2', 'M3'])
    const m3 = k.levels[3]
    expect(m3).toMatchObject({ sp: 1, init: 9, dur: 0 })
    expect(m3.text).toBe('Deals 290% of ATK; RES -25% for 6 seconds\n*Can store 3 charge(s)*')
    expect(k.levels[0].dur).toBe(6)
  })

  test('passive skills without masteries', () => {
    const p = { skillId: 'x', iconId: 'skcom_y[1]', levels: [{ ...lvl(0), skillType: 'PASSIVE', spData: { spType: 8 } }] }
    const k = parseSkill(p, null, 'Guard form')!
    expect(k).toMatchObject({ icon: 'skcom_y[1]', act: 'Passive', sp: '', unlock: 'Elite 0', form: 'Guard form' })
    expect(k.levels.map(l => l.lv)).toEqual(['Lv1'])
    expect(parseSkill(undefined, null)).toBeNull()
  })
})
