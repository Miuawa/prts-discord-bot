import { expect, test } from 'bun:test'
import { checkReadme, checkSheet, checkWiki, parseCsv, shape } from '../tools/docs-check.ts'
import { headline, kofiPost, sections } from '../tools/release-notes.ts'

const cmds = shape([
  {
    name: 'roll',
    options: [
      {
        type: 1,
        name: 'dice',
        options: [
          { type: 3, name: 'dice' },
          { type: 5, name: 'private' },
        ],
      },
      { type: 1, name: 'coin' },
    ],
  },
  {
    name: 'tier',
    options: [
      { type: 3, name: 'tier' },
      { type: 3, name: 'class' },
    ],
  },
  { name: 'Ask PRTS', type: 3 },
])

test('docs check: README needs every command and no removed ones', () => {
  const ok = '## Commands\n| `/roll dice` · `coin` | x |\n| `/tier` | x |\n| Ask PRTS | x |\n## Next\n'
  expect(checkReadme(ok, cmds)).toEqual([])
  const bad = '## Commands\n| `/roll` | x |\n| `/codename` | x |\n## Next\n| `/tier` |\n'
  expect(checkReadme(bad, cmds)).toEqual([
    'README.md: /tier is missing from the Commands section',
    'README.md: "Ask PRTS" is missing from the Commands section',
    'README.md: the Commands section lists /codename, which PRTS no longer has',
  ])
})

test('docs check: wiki sections cover subcommands', () => {
  const page = '# Commands\n### `/roll dice`\ntext\n### `/tier`\n### Ask PRTS (message command)\n### `/rp`\n'
  expect(checkWiki(page, cmds)).toEqual(['wiki Commands.md: /roll coin is not described', 'wiki Commands.md: a heading names /rp, which PRTS no longer has'])
})

test('docs check: sheet rows, options and stale rows', () => {
  const csv = '#,Area,Command\n1,U,/roll dice  [dice? reason?]\n2,A,/tier  [tier?]\n3,A,"""Ask PRTS"" (right-click)"\n4,U,/roll flip\n5,R,/rp act\n'
  expect(checkSheet(parseCsv(csv), cmds)).toEqual([
    'sheet: no row for /roll coin',
    'sheet: /tier row does not list option(s) class',
    'sheet: row "/roll flip": /roll has no subcommand flip',
    'sheet: row "/rp act" is for /rp, which PRTS no longer has',
  ])
  // A shortened option list ("…") is not checked.
  expect(checkSheet(parseCsv('Command\n/roll dice  [x? …]\n/roll coin\n/tier  [tier? …]\n"Ask PRTS"\n'), cmds)).toEqual([])
})

test('release notes: changelog sections and the Ko-fi post', () => {
  const log = '# Changelog\n\n## 1.2.0 (2026-12-24)\n\n### New\n- `/roll dice` (with modifiers): rolls dice. More text\n  on a second line.\n\n## 1.1.0\n\n### Fixed\n- x\n'
  const s = sections(log)
  expect(s.map(x => x.version)).toEqual(['1.2.0', '1.1.0'])
  expect(headline('`/preferences terminal on: true` (work in progress): long')).toBe('/preferences terminal on: true')
  const post = kofiPost(s[0])
  expect(post).toContain('PRTS 1.2.0 is out!')
  expect(post).toContain('• /roll dice')
  expect(post).toContain('tips')
  expect(post).not.toMatch(/donat|perk|exclusive|patreon/i)
})
