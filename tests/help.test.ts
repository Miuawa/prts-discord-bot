import { expect, test } from 'bun:test'
import { ARK_COMMANDS, helpEntries } from '../src/ark.ts'
import { ARKPLUS_COMMANDS } from '../src/arkplus.ts'
import { MUSIC_COMMAND } from '../src/music.ts'
import { CLEARANCE_COMMAND } from '../src/clearance-command.ts'
import { PREFERENCES_COMMAND } from '../src/codename-command.ts'
import { ARCHIVE_COMMAND, LOG_SESSION_COMMAND } from '../src/archive.ts'

// /help must describe every command and subcommand: adding, renaming or removing one without
// updating /help fails here.
test('/help covers every command and subcommand', () => {
  const help = helpEntries()
  const missing: string[] = []
  for (const c of [...ARK_COMMANDS, ...ARKPLUS_COMMANDS, MUSIC_COMMAND, CLEARANCE_COMMAND, PREFERENCES_COMMAND, ARCHIVE_COMMAND, LOG_SESSION_COMMAND] as any[]) {
    const entries = help.filter(h => h.cmd === c.name || h.cmd.startsWith(`${c.name} `) || h.also?.includes(c.name))
    if (!entries.length) {
      missing.push(`/${c.name}`)
      continue
    }
    const text = entries.map(h => `${h.usage} ${h.detail}`).join(' ')
    for (const o of c.options ?? []) {
      if (o.type !== 1 && o.type !== 2) continue
      if (!new RegExp(`\\b${o.name}\\b`).test(text)) missing.push(`/${c.name} ${o.name}`)
    }
  }
  expect(missing).toEqual([])
})

test('/help has an overview and one page per group; each group page has its own menu (no 25-command limit)', async () => {
  const { helpPage, helpGroups } = await import('../src/ark/help.ts')
  await import('../src/clearance-command.ts')
  const groups = helpGroups()
  expect(groups.slice(0, 3)).toEqual(['Conversation (AI)', 'Utilities', 'Arknights records'])
  expect(groups).toContain('Myrtle')
  expect(groups).toContain('Security clearance')
  expect(helpPage(0).components).toHaveLength(1) // just the page buttons
  const p = helpPage(groups.indexOf('Myrtle') + 1)
  expect((p.embeds[0] as any).data.title).toBe('Function list · Myrtle')
  expect((p.components[1] as any).components[0].options.map((o: any) => o.data.value)).toEqual(['myrtle'])
})
