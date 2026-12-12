import { expect, test } from 'bun:test'
import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { BLOCKED_TEXT, Clearance, FEATURES, mergeLegacyFile, LIMITS, moduleFeature, musicFeature, refusal } from '../src/clearance.ts'
import { MUSIC_COMMAND } from '../src/music.ts'

// People in these tests: owner (bot owner, 9), deputy (PRTS_OWNER_ID, 8), rpowner (RP_OWNER_IDS, 5),
// paired (in access.json, 3), and guest / guest2 (nobody, 1).
function setup(over: { readOnly?: boolean } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'prts-clearance-'))
  let t = 1_000_000_000_000
  const allow = ['paired']
  const c = new Clearance({ file: join(dir, 'clearance.json'), log: join(dir, 'clearance.log'), allowFrom: () => allow, rpOwners: ['rpowner'], deputy: 'deputy', now: () => t, ...over })
  c.setOwners(['owner'])
  return { c, dir, allow, tick: (ms: number) => (t += ms) }
}

test('levels come from the owner, settings and access.json', () => {
  const { c, allow } = setup()
  expect(c.levelOf('owner')).toEqual({ level: 9, source: 'owner' })
  expect(c.levelOf('deputy').level).toBe(8)
  expect(c.levelOf('rpowner').level).toBe(5)
  expect(c.levelOf('paired')).toEqual({ level: 3, source: 'access.json' })
  expect(c.levelOf('guest')).toEqual({ level: 1, source: 'default' })
  // Pairing someone new (access.json changes on disk) gives them 3 straight away.
  allow.push('guest')
  expect(c.levelOf('guest').level).toBe(3)
})

test('guests get reference commands, not the AI; paired users keep the AI', () => {
  const { c } = setup()
  expect(c.check('guest', 'reference').ok).toBe(true)
  expect(c.check('guest', 'music.listen').ok).toBe(true)
  const ai = c.check('guest', 'ai')
  expect(ai).toMatchObject({ ok: false, reason: 'level', level: 1, need: 3 })
  expect(refusal(ai)).toContain('Insufficient permissions.')
  expect(refusal(ai)).toContain('level 3 (Senior Operator)')
  expect(refusal(ai)).toContain('Your clearance: level 1 (Guest)')
  expect(c.check('paired', 'ai').ok).toBe(true)
  expect(c.check('paired', 'module.play').ok).toBe(true)
  expect(c.check('paired', 'music.play').ok).toBe(true)
  expect(c.check('paired', 'module.admin').ok).toBe(false)
  expect(c.check('rpowner', 'module.admin').ok).toBe(true)
  expect(c.check('rpowner', 'narrator.permissions').ok).toBe(false)
  // The Doctor (8) has everything except the two special permissions (9).
  expect(c.check('deputy', 'narrator.permissions').ok).toBe(false)
  expect(c.check('deputy', 'clearance.require').ok).toBe(false)
  expect(c.check('owner', 'narrator.permissions').ok).toBe(true)
  for (const f of ['reference', 'music.listen', 'music.play', 'music.manage', 'announce.set', 'ai', 'module.play', 'module.admin', 'clearance.staff', 'clearance.grant'] as const)
    expect(c.check('deputy', f).ok).toBe(true)
  expect(c.check('owner', 'clearance.require').ok).toBe(true)
})

test('Manage Server counts as staff only for server functions', () => {
  const { c } = setup()
  expect(c.check('guest', 'announce.set').ok).toBe(false)
  const r = c.check('guest', 'announce.set')
  expect(refusal(r)).toContain('Manage Server')
  expect(c.check('guest', 'announce.set', { manageServer: true }).ok).toBe(true)
  expect(c.check('guest', 'music.manage', { manageServer: true }).ok).toBe(true)
  expect(c.check('guest', 'ai', { manageServer: true }).ok).toBe(false)
  expect(c.check('guest', 'clearance.staff', { manageServer: true }).ok).toBe(false)
})

test('cooldowns: reference commands, the AI, and staff are exempt', () => {
  const { c, tick } = setup()
  const [ref] = LIMITS.reference
  for (let k = 0; k < ref.count; k++) expect(c.check('guest', 'reference').ok).toBe(true)
  const no = c.check('guest', 'reference')
  expect(no).toMatchObject({ ok: false, reason: 'cooldown' })
  expect(refusal(no)).toMatch(/Request limit reached.*<t:\d+:R>/)
  // A check that does not count (consume: false) still says no, and does not add a use.
  expect(c.check('guest', 'reference', { consume: false }).ok).toBe(false)
  // Music has its own counter.
  expect(c.check('guest', 'music.listen').ok).toBe(false) // music views count as reference
  tick(ref.seconds * 1000 + 1)
  expect(c.check('guest', 'reference').ok).toBe(true)

  expect(c.check('paired', 'ai').ok).toBe(true)
  expect(c.check('paired', 'ai')).toMatchObject({ ok: false, reason: 'cooldown' })
  tick(5_001)
  expect(c.check('paired', 'ai').ok).toBe(true)
  // 40 per hour.
  for (let k = 0; k < 38; k++) {
    tick(5_001)
    expect(c.check('paired', 'ai').ok).toBe(true)
  }
  tick(5_001)
  expect(c.check('paired', 'ai').reason).toBe('cooldown')
  // Roleplay has its own, looser counter: several messages in a row are fine.
  for (let k = 0; k < 10; k++) expect(c.check('paired', 'module.play').ok).toBe(true)
  expect(c.check('paired', 'module.play').reason).toBe('cooldown')

  for (let k = 0; k < 100; k++) expect(c.check('rpowner', 'reference').ok).toBe(true)
  for (let k = 0; k < 100; k++) expect(c.check('owner', 'ai').ok).toBe(true)
})

test('the level check comes before the cooldown, and skipLevel only checks blocks and cooldowns', () => {
  const { c } = setup()
  expect(c.check('guest', 'ai').reason).toBe('level')
  expect(c.check('guest', 'ai', { skipLevel: true }).ok).toBe(true)
  expect(c.check('guest', 'ai', { skipLevel: true }).reason).toBe('cooldown')
})

test('grant: only below your own level, never yourself, peers or the owner', () => {
  const { c } = setup()
  expect(c.grant('paired', 'guest', 2).error).toContain('Insufficient permissions')
  expect(c.grant('rpowner', 'guest', 4)).toEqual({ ok: true, from: 1, to: 4 })
  expect(c.levelOf('guest')).toMatchObject({ level: 4, source: 'record', record: { by: 'rpowner' } })
  expect(c.grant('rpowner', 'guest2', 5).error).toContain('You can grant up to level 4')
  expect(c.grant('rpowner', 'rpowner', 4).error).toContain('your own')
  expect(c.grant('deputy', 'rpowner', 7).ok).toBe(true)
  expect(c.grant('deputy', 'rpowner', 8).error).toContain('You can grant up to level 7')
  expect(c.grant('deputy', 'rpowner', 3).error).toBeUndefined()
  expect(c.grant('deputy', 'deputy', 3).ok).toBe(false)
  expect(c.grant('owner', 'deputy', 6).ok).toBe(true)
  expect(c.grant('owner', 'guest3', 8)).toEqual({ ok: true, from: 1, to: 8 })
  expect(c.grant('owner', 'owner', 7).error).toContain('your own')
  expect(c.grant('guest3', 'owner', 6).error).toContain('fixed at level 9')
  expect(c.grant('owner', 'guest2', 9).error).toContain('Levels 1 to 8')
  expect(c.grant('owner', 'guest2', 0).error).toContain('block')
  // A level 4 granted by a level 5 cannot be changed by another level 4.
  expect(c.grant('owner', 'guest2', 4).ok).toBe(true)
  expect(c.grant('guest2', 'guest', 2).ok).toBe(false)
})

test('a grant equal to the natural level leaves no record', () => {
  const { c } = setup()
  expect(c.grant('owner', 'paired', 5).ok).toBe(true)
  expect(c.store().users.paired.level).toBe(5)
  expect(c.grant('owner', 'paired', 3).ok).toBe(true)
  expect(c.store().users.paired).toBeUndefined()
  expect(c.levelOf('paired').source).toBe('access.json')
})

test('revoke sets back to Guest, also for paired users', () => {
  const { c } = setup()
  expect(c.revoke('owner', 'paired')).toEqual({ ok: true, from: 3, to: 1 })
  expect(c.levelOf('paired')).toMatchObject({ level: 1, source: 'record' })
  expect(c.check('paired', 'ai').ok).toBe(false)
  c.grant('owner', 'guest', 4)
  expect(c.revoke('owner', 'guest')).toEqual({ ok: true, from: 4, to: 1 })
  expect(c.store().users.guest).toBeUndefined()
})

test('block list: refused everywhere, also in access.json; unblock restores the natural level', () => {
  const { c } = setup()
  c.grant('owner', 'guest2', 4) // staff
  expect(c.block('guest2', 'paired', 'spam')).toEqual({ ok: true, from: 3 })
  const b = c.check('paired', 'reference')
  expect(b).toMatchObject({ ok: false, reason: 'blocked' })
  expect(refusal(b)).toBe(BLOCKED_TEXT)
  expect(c.check('paired', 'announce.set', { manageServer: true }).ok).toBe(false)
  expect(c.levelOf('paired').source).toBe('blocked')
  expect(c.block('guest2', 'paired').error).toContain('already')
  expect(c.block('guest', 'guest2').ok).toBe(false) // a guest cannot block
  expect(c.block('guest2', 'rpowner').ok).toBe(false) // staff cannot block a higher level
  expect(c.block('owner', 'owner').ok).toBe(false)
  expect(c.unblock('guest2', 'paired')).toEqual({ ok: true, to: 3 })
  expect(c.unblock('guest2', 'paired').error).toContain('not on the block list')
})

test('require: the owner changes levels; it cannot hand away the require function', () => {
  const { c } = setup()
  expect(c.setRequired('deputy', 'ai', 1).ok).toBe(false)
  expect(c.setRequired('owner', 'ai', 1)).toEqual({ ok: true, from: 3, to: 1 })
  expect(c.check('guest', 'ai').ok).toBe(true)
  expect(c.setRequired('owner', 'ai', null)).toEqual({ ok: true, from: 1, to: FEATURES.ai.level })
  expect(c.store().require.ai).toBeUndefined()
  expect(c.setRequired('owner', 'clearance.require', 7).ok).toBe(false)
  expect(c.setRequired('owner', 'narrator.permissions', 7).ok).toBe(false)
  // A hand-edited clearance.json cannot move them either.
  writeFileSync(c['d'].file, JSON.stringify({ users: {}, require: { 'narrator.permissions': 1 } }))
  expect(c.required('narrator.permissions')).toBe(9)
  expect(c.setRequired('owner', 'ai', 10).ok).toBe(false)
  // Raising the grant level locks level-5 people out of granting.
  c.setRequired('owner', 'clearance.grant', 6)
  expect(c.grant('rpowner', 'guest', 2).ok).toBe(false)
})

test('records are saved privately, survive a restart, and every change is logged', () => {
  const { c, dir } = setup()
  c.grant('owner', 'guest', 2, 'music helper', 'guestname')
  c.block('owner', 'guest2', 'spam')
  const file = join(dir, 'clearance.json')
  if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600) // Windows has no Unix modes; the user folder's ACL protects it
  const again = new Clearance({ file, allowFrom: () => [] })
  expect(again.levelOf('guest')).toMatchObject({ level: 2, record: { note: 'music helper', name: 'guestname', by: 'owner' } })
  expect(again.levelOf('guest2').level).toBe(0)
  const log = readFileSync(join(dir, 'clearance.log'), 'utf8')
  expect(log).toContain('grant by owner for guest (guestname): 1 -> 2 "music helper"')
  expect(log).toContain('block by owner for guest2: 1 -> 0 "spam"')
})

test('a broken clearance.json keeps the last good records; hand edits are picked up', async () => {
  const { c, dir } = setup()
  c.grant('owner', 'guest', 2)
  expect(c.levelOf('guest').level).toBe(2)
  const file = join(dir, 'clearance.json')
  await Bun.sleep(5)
  writeFileSync(file, '{ not json')
  expect(c.levelOf('guest').level).toBe(2)
  await Bun.sleep(5)
  writeFileSync(file, JSON.stringify({ users: { guest: { level: 4, by: 'owner', at: '2026-01-01T00:00:00Z' } } }))
  expect(c.levelOf('guest').level).toBe(4)
  // Nobody can be put at 9 by hand.
  writeFileSync(file, JSON.stringify({ users: { guest: { level: 9, by: 'x', at: '' } } }))
  expect(c.levelOf('guest').level).toBe(8)
})

test('a paired level set in the store applies to everyone in access.json; records still win', () => {
  const { c, allow, dir } = setup()
  c.revoke('owner', 'paired')
  allow.push('friend')
  const file = join(dir, 'clearance.json')
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), pairedLevel: 8 }))
  expect(c.levelOf('friend')).toMatchObject({ level: 8, source: 'access.json' })
  expect(c.check('friend', 'narrator.permissions').ok).toBe(false)
  expect(c.levelOf('paired').level).toBe(1) // revoked before: the record wins
})

test('read-only copies refuse changes', () => {
  const { c } = setup({ readOnly: true })
  expect(c.grant('owner', 'guest', 2).error).toContain('read-only')
  expect(c.setRequired('owner', 'ai', 1).error).toContain('read-only')
})

test('atLeast and list: who is at a level, who has a clearance', () => {
  const { c } = setup()
  expect(c.atLeast(8).sort()).toEqual(['deputy', 'owner'])
  c.grant('owner', 'guest', 8)
  expect(c.atLeast(8).sort()).toEqual(['deputy', 'guest', 'owner'])
  expect(c.atLeast(9)).toEqual(['owner'])
  expect(c.list().map(x => x.id)).toEqual(['owner', 'guest', 'deputy', 'rpowner', 'paired'])
})

test('every /music subcommand and panel button maps to a function', () => {
  const subs = (MUSIC_COMMAND as any).options.map((o: any) => o.name)
  const got = Object.fromEntries(subs.map((n: string) => [n, musicFeature(n)]))
  expect(got).toEqual({
    voice: 'music.play',
    play: 'music.play',
    search: 'music.play',
    radio: 'music.play',
    artist: 'music.play',
    nowplaying: 'music.listen',
    queue: 'music.listen',
    history: 'music.listen',
    remove: 'music.play',
    move: 'music.play',
    replay: 'music.play',
    clear: 'music.manage',
    list: 'music.listen',
    lyrics: 'music.listen',
    skip: 'music.play',
    skipto: 'music.play',
    pause: 'music.play',
    resume: 'music.play',
    shuffle: 'music.play',
    loop: 'music.play',
    stop: 'music.manage',
  })
  // Panel buttons
  expect(['toggle', 'skip', 'shuffle', 'loop', 'radio'].map(musicFeature)).toEqual(Array(5).fill('music.play'))
  expect(['queue', 'lyrics'].map(musicFeature)).toEqual(['music.listen', 'music.listen'])
  expect(musicFeature('stop')).toBe('music.manage')
})

test('a module command without its own clearance map counts as module play', () => {
  expect(moduleFeature(undefined, 'anything')).toBe('module.play')
})

test('records kept under a key in access.json leave its other keys alone', () => {
  const dir = mkdtempSync(join(tmpdir(), 'prts-clearance-'))
  const file = join(dir, 'access.json')
  writeFileSync(file, JSON.stringify({ dmPolicy: 'pairing', allowFrom: ['paired'], groups: {}, pending: {} }))
  const c = new Clearance({ file, key: 'clearance', allowFrom: () => JSON.parse(readFileSync(file, 'utf8')).allowFrom })
  c.setOwners(['owner'])
  expect(c.grant('owner', 'guest', 4).ok).toBe(true)
  const disk = JSON.parse(readFileSync(file, 'utf8'))
  expect(disk.allowFrom).toEqual(['paired'])
  expect(disk.dmPolicy).toBe('pairing')
  expect(disk.clearance.users.guest.level).toBe(4)
  if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600) // Windows has no Unix modes; the user folder's ACL protects it
  expect(c.levelOf('paired').level).toBe(3)
})

test('an old clearance.json is merged into access.json once, with backups', () => {
  const dir = mkdtempSync(join(tmpdir(), 'prts-clearance-'))
  const file = join(dir, 'access.json')
  const legacy = join(dir, 'clearance.json')
  writeFileSync(file, JSON.stringify({ dmPolicy: 'pairing', allowFrom: ['paired'] }))
  writeFileSync(legacy, JSON.stringify({ users: { guest: { level: 6, by: 'owner', at: '2026-01-01T00:00:00Z' } }, require: {}, pairedLevel: 5 }))
  expect(mergeLegacyFile(file, legacy, 'clearance', '20990101')).toContain('merged 1 record(s)')
  expect(existsSync(legacy)).toBe(false)
  expect(existsSync(`${legacy}.migrated-20990101`)).toBe(true)
  expect(existsSync(`${legacy}.bak-20990101`)).toBe(true)
  expect(JSON.parse(readFileSync(`${file}.bak-20990101`, 'utf8')).clearance).toBeUndefined()
  const c = new Clearance({ file, key: 'clearance', allowFrom: () => ['paired'] })
  expect(c.levelOf('guest').level).toBe(6)
  expect(c.levelOf('paired').level).toBe(5)
  expect(mergeLegacyFile(file, legacy)).toBe('nothing to merge')
  // A second old file never overwrites records already in access.json.
  writeFileSync(legacy, JSON.stringify({ users: {} }))
  expect(mergeLegacyFile(file, legacy)).toContain('left alone')
  expect(c.levelOf('guest').level).toBe(6)
})

test('a broken old clearance.json is not merged and nothing is touched', () => {
  const dir = mkdtempSync(join(tmpdir(), 'prts-clearance-'))
  const file = join(dir, 'access.json')
  const legacy = join(dir, 'clearance.json')
  writeFileSync(file, '{"allowFrom":[]}')
  writeFileSync(legacy, '{ broken')
  expect(() => mergeLegacyFile(file, legacy)).toThrow()
  expect(readFileSync(file, 'utf8')).toBe('{"allowFrom":[]}')
  expect(existsSync(legacy)).toBe(true)
})
