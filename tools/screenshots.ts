// README screenshots: runs a few commands through a fake interaction (no Discord, no AI) and
// draws their real replies as PNG cards in docs/screenshots/.
//
//   bun run screenshots                 all cards
//   bun run screenshots recruit         only the cards whose name contains "recruit"
//   bun run screenshots --html          write the HTML only (open it in any browser)
//
// The PNGs are taken with a headless Firefox-family browser (PRTS_SCREENSHOT_BROWSER, else
// firefox, zen-browser or librewolf on PATH). Pictures are never drawn: thumbnails and images
// Pictures are drawn as Discord shows them (thumbnails, images, header and footer icons and
// PRTS's custom emoji), loaded from the wiki and the asset CDN. Hierda OK'd game art in the
// README on 2026-12-07 (fan project; art © Hypergryph/Yostar).
//   bun run screenshots --no-art        leave every picture out, like before
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { pathToFileURL } from 'url'
import { type Case, fakeInteraction } from './fake-interaction.ts'

const ROOT = join(import.meta.dir, '..')
const OUT = join(ROOT, 'docs', 'screenshots')
const WIN = process.platform === 'win32'

const { handleArk } = await import('../src/ark.ts')
const { handleArkPlus, ensurePlus } = await import('../src/arkplus.ts')
const { handleClearance } = await import('../src/clearance-command.ts')
// These register their /help entries on import, like in bot.ts.
await import('../src/codename-command.ts')
await import('../src/archive.ts')

const art = await import('../src/art.ts')
const { materialIcons } = await import('../src/plus/data.ts')

const CASES: (Case & { caption: string })[] = [
  { name: 'operator', cmd: 'operator', opts: { name: 'Hoshiguma' }, run: handleArk, caption: '/operator name: Hoshiguma' },
  { name: 'enemy', cmd: 'enemy', opts: { name: 'Patriot' }, run: handleArkPlus, caption: '/enemy name: Patriot' },
  { name: 'materials', cmd: 'materials', opts: { operator: 'Exusiai' }, run: handleArkPlus, caption: '/materials operator: Exusiai' },
  { name: 'help', cmd: 'help', run: handleArk, caption: '/help' },
  { name: 'recruit', cmd: 'recruit', opts: { tags: 'Top Operator, Healing' }, run: handleArk, caption: '/recruit tags: Top Operator, Healing' },
  { name: 'events', cmd: 'events', sub: 'schedule', run: handleArkPlus, caption: '/events schedule' },
  { name: 'clearance', cmd: 'clearance', sub: 'levels', run: handleClearance, caption: '/clearance levels' },
]

const html = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

/** Discord timestamps as plain text, the way a reader in UTC would see them. */
function times(s: string): string {
  const now = Date.now()
  return s.replace(/<t:(\d+)(?::([a-zA-Z]))?>/g, (_, n, style) => {
    const t = Number(n) * 1000
    if (style === 'R') {
      const d = Math.round((t - now) / 3_600_000)
      const abs = Math.abs(d)
      const v = abs >= 48 ? `${Math.round(abs / 24)} days` : `${abs} hours`
      return d >= 0 ? `in ${v}` : `${v} ago`
    }
    return new Date(t).toLocaleString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'UTC' })
  })
}

/** The bit of Discord markdown PRTS uses: code blocks, -# small lines, bold, italics, code, links. */
function md(src: string): string {
  const blocks: string[] = []
  let s = times(src).replace(/```(?:\w+)?\n?([\s\S]*?)```/g, (_, code) => {
    blocks.push(`<pre>${html(code.replace(/\n$/, ''))}</pre>`)
    return `\u0000${blocks.length - 1}\u0000`
  })
  s = html(s)
    .replace(/&lt;(https?:[^&]+)&gt;/g, '$1')
    .replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '<a>$1</a>')
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
    .replace(/(^|[^\w*])_([^_\n]+)_(?!\w)/g, '$1<i>$2</i>')
    .replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, '$1<i>$2</i>')
    .replace(/&lt;[@#]&?\d+&gt;/g, '<span class="mention">@someone</span>')
    .replace(/&lt;a?:prts_(\w+):\w+&gt; ?/g, (_, k) => {
      const u = noArt ? undefined : art.emojiSourceUrl(k)
      return u ? `<img class="emoji" src="${u}">` : ''
    })
    .replace(/&lt;a?:(\w+):\d+&gt;/g, ':$1:')
  s = s
    .split('\n')
    .map(l => (l.startsWith('-# ') ? `<span class="small">${l.slice(3)}</span>` : l))
    .join('<br>')
  return s.replace(/\u0000(\d+)\u0000/g, (_, k) => blocks[Number(k)])
}

function card(p: any): string {
  if (typeof p === 'string') p = { content: p }
  const parts: string[] = []
  if (p.content) parts.push(`<div class="content">${md(p.content)}</div>`)
  for (const e of p.embeds ?? []) {
    const d = e?.data ?? e ?? {}
    const color = `#${(d.color ?? 0xe0383e).toString(16).padStart(6, '0')}`
    const inline: string[] = []
    const fields = (d.fields ?? []).map((f: any) => `<div class="field${f.inline ? ' inline' : ''}"><div class="fname">${md(f.name)}</div><div class="fvalue">${md(f.value)}</div></div>`).join('')
    inline.push(fields)
    parts.push(
      `<div class="embed" style="border-color:${color}">` +
        (d.thumbnail?.url ? `<img class="thumb" src="${d.thumbnail.url}">` : '') +
        (d.author?.name ? `<div class="author">${d.author.icon_url ? `<img class="aicon" src="${d.author.icon_url}">` : ''}${html(d.author.name)}</div>` : '') +
        (d.title ? `<div class="title">${md(d.title)}</div>` : '') +
        (d.description ? `<div class="desc">${md(d.description)}</div>` : '') +
        (fields ? `<div class="fields">${fields}</div>` : '') +
        (d.image?.url && !d.image.url.startsWith('attachment:') ? `<img class="image" src="${d.image.url}">` : '') +
        (d.footer?.text ? `<div class="footer">${d.footer.icon_url ? `<img class="ficon" src="${d.footer.icon_url}">` : ''}${html(times(d.footer.text))}</div>` : '') +
        '</div>',
    )
  }
  const rows = (p.components ?? []).map((r: any) => (r.components ?? r.data?.components ?? []).map((b: any) => b.data ?? b))
  for (const r of rows) {
    const items = r
      .map((b: any) => {
        if (b.type === 2) return `<span class="button${b.style === 1 ? ' primary' : ''}${b.disabled ? ' disabled' : ''}">${html(b.label ?? b.emoji?.name ?? '')}${b.style === 5 ? ' ↗' : ''}</span>`
        return `<span class="select">${html(b.placeholder ?? 'Choose…')}<span class="chev">⌄</span></span>`
      })
      .join('')
    parts.push(`<div class="row">${items}</div>`)
  }
  return parts.join('')
}

function page(caption: string, replies: any[]): string {
  return `<!doctype html><html><head><meta charset="utf-8"><style>
  html{zoom:2}
  html,body{margin:0;background:#313338}
  body{font:15px/1.4 "Noto Sans","DejaVu Sans",sans-serif;color:#dbdee1;padding:20px 24px 24px}
  .msg{display:flex;gap:14px}
  .avatar{flex:none;width:40px;height:40px;border-radius:50%;background:#e0383e;color:#fff;font-weight:700;display:flex;align-items:center;justify-content:center;letter-spacing:.5px;font-size:13px}
  .who{font-weight:600;color:#f2f3f5}
  .cmd{color:#949ba4;font-size:13px;margin-bottom:4px}
  .cmd b{color:#c9cdfb;font-weight:500}
  .embed{background:#2b2d31;border-left:4px solid;border-radius:4px;padding:10px 16px 14px 12px;margin-top:4px;max-width:520px;overflow:hidden}
  .thumb{float:right;width:80px;height:80px;object-fit:contain;border-radius:4px;margin:2px 0 8px 16px}
  .image{display:block;max-width:100%;max-height:300px;border-radius:4px;margin-top:12px}
  .aicon{width:24px;height:24px;border-radius:50%;vertical-align:middle;margin-right:8px}
  .ficon{width:20px;height:20px;border-radius:50%;vertical-align:middle;margin-right:8px}
  .emoji{width:1.25em;height:1.25em;vertical-align:-.3em;object-fit:contain}
  .author{font-size:13px;font-weight:600;color:#f2f3f5;margin-bottom:6px}
  .title{font-weight:700;color:#f2f3f5;margin-bottom:6px}
  .desc{font-size:14px}
  .fields{display:flex;flex-wrap:wrap;gap:8px 16px;margin-top:8px}
  .field{flex:1 1 100%;font-size:14px}.field.inline{flex:1 1 30%}
  .fname{font-weight:600;color:#f2f3f5;margin-bottom:2px}
  .footer{font-size:12px;color:#b5bac1;margin-top:10px}
  code{background:#1e1f22;border-radius:3px;padding:0 3px;font:13px "DejaVu Sans Mono",monospace}
  pre{background:#1e1f22;border:1px solid #1a1b1e;border-radius:4px;padding:8px;font:13px/1.35 "DejaVu Sans Mono",monospace;white-space:pre-wrap;margin:4px 0}
  a{color:#00a8fc}.small{font-size:12px;color:#949ba4}.mention{color:#c9cdfb;background:#5865f24d;border-radius:3px;padding:0 2px}
  .row{display:flex;flex-wrap:wrap;gap:8px;margin-top:8px}
  .button{background:#4e5058;color:#fff;border-radius:4px;padding:5px 14px;font-size:14px;font-weight:500}
  .button.primary{background:#e0383e}.button.disabled{opacity:.5}
  .select{background:#1e1f22;border:1px solid #1a1b1e;border-radius:4px;padding:7px 10px;width:480px;color:#949ba4;font-size:14px;display:flex;justify-content:space-between}
  </style></head><body><div class="msg"><div class="avatar">PRTS</div><div>
  <div class="cmd">used <b>${html(caption)}</b></div><div class="who">PRTS</div>
  ${replies.map(card).join('')}
  </div></div></body></html>`
}

function browser(): string | undefined {
  const pick = [process.env.PRTS_SCREENSHOT_BROWSER, 'firefox', 'zen-browser', 'librewolf'].filter(Boolean) as string[]
  if (WIN) {
    // Windows installers don't put browsers on PATH.
    const dirs = [process.env.ProgramFiles, process.env.LOCALAPPDATA].filter(Boolean) as string[]
    for (const exe of ['Mozilla Firefox\\firefox.exe', 'Zen Browser\\zen.exe', 'LibreWolf\\librewolf.exe']) pick.push(...dirs.map(d => join(d, exe)))
  }
  return pick.find(b => existsSync(b) || Bun.which(b))
}

const args = process.argv.slice(2)
const only = args.find(a => !a.startsWith('--'))
const htmlOnly = args.includes('--html')
const noArt = args.includes('--no-art')
mkdirSync(OUT, { recursive: true })

if (CASES.some(c => c.run === handleArkPlus && (!only || c.name.includes(only)))) {
  ensurePlus()
  for (let k = 0; k < 60; k++) {
    const { plus } = await import('../src/plus/data.ts')
    if (plus) break
    await Bun.sleep(2000)
    ensurePlus()
  }
}

// Draw PRTS's custom emoji as if they were uploaded, and know the wiki pictures before drawing.
{
  const { plus } = await import('../src/plus/data.ts')
  if (plus) art.registerItemEmoji(materialIcons(plus))
  art.setEmojiForTest(Object.fromEntries(art.emojiKeys().map(k => [k, 'x'])))
  const { ensureData, data } = await import('../src/ark/data.ts')
  ensureData()
  for (let k = 0; k < 60 && !(await import('../src/ark/data.ts')).data; k++) await Bun.sleep(2000)
  const d = (await import('../src/ark/data.ts')).data
  await art.prefetchWikiImages([...new Set((d?.ops ?? []).map(o => o.faction).filter(Boolean))].flatMap(f => art.emblemFiles(f)))
  void data
}

const exe = htmlOnly ? undefined : browser()
if (!htmlOnly && !exe) {
  process.stderr.write('No Firefox-family browser found (set PRTS_SCREENSHOT_BROWSER); writing HTML only.\n')
}
const profile = join(tmpdir(), `prts-screenshots-${process.pid}`)
if (exe) mkdirSync(profile, { recursive: true })

// The browser pads short pages to its window height; cut the empty background off the bottom
// (needs Python with Pillow; without it the PNG keeps the padding).
const TRIM = `
import sys
from PIL import Image
p = sys.argv[1]
im = Image.open(p).convert('RGB')
w, h = im.size
bg = im.getpixel((w - 1, h - 1))
px = im.load()
last = h - 1
while last > 0 and all(px[x, last] == bg for x in range(0, w, 4)):
    last -= 1
im.crop((0, 0, w, min(h, last + 40))).save(p, optimize=True)
`

for (const c of CASES) {
  if (only && !c.name.includes(only)) continue
  const { i, sent } = fakeInteraction(c)
  await c.run(i)
  const strip = (p: any) => {
    if (typeof p === 'string' || !noArt) return p
    const embeds = (p.embeds ?? []).map((e: any) => {
      const d = { ...(e?.data ?? e) }
      delete d.image
      delete d.thumbnail
      return d
    })
    return { ...p, embeds, files: undefined }
  }
  const file = join(OUT, `${c.name}.html`)
  writeFileSync(file, page(c.caption, sent.map(strip)))
  if (!exe) {
    console.log(`html     ${file}`)
    continue
  }
  const png = join(OUT, `${c.name}.png`)
  const r = Bun.spawnSync([exe, '--headless', '--no-remote', '--profile', profile, '--window-size=1280', '--screenshot', png, pathToFileURL(file).href], { stderr: 'pipe', stdout: 'pipe' })
  rmSync(file)
  if (r.exitCode === 0) Bun.spawnSync([...(WIN ? ['py', '-3'] : ['python3']), '-I', '-c', TRIM, png])
  console.log(r.exitCode === 0 ? `png      ${png}` : `FAILED   ${c.name}: ${r.stderr.toString().slice(-300)}`)
}
if (exe) rmSync(profile, { recursive: true, force: true })
process.exit(0)
