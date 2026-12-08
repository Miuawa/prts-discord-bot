// Makes sure Claude Code may start the narrator's `discord` MCP server (.mcp.json).
// Run by the narrator launchers (windows/start-narrator.bat, linux/narrator.sh) before Claude
// Code starts. Without it the narrator runs but never connects to the bot: a Claude Code
// session opened in this folder may answer "new MCP server found" with "don't use it", which
// lists `discord` under disabledMcpjsonServers in .claude/settings.local.json.
// Removes it from that list and adds it to enabledMcpjsonServers; other settings stay as they are.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

const NAME = 'discord'
const file = join(import.meta.dir, '..', '.claude', 'settings.local.json')

let settings: Record<string, unknown> = {}
if (existsSync(file)) {
  try {
    settings = JSON.parse(readFileSync(file, 'utf8').replace(/^﻿/, ''))
  } catch (e) {
    console.error(`ensure-mcp: ${file} is not valid JSON (${e}); leaving it alone`)
    process.exit(0)
  }
}
const list = (k: string) => (Array.isArray(settings[k]) ? (settings[k] as unknown[]).map(String) : [])
const disabled = list('disabledMcpjsonServers')
const enabled = list('enabledMcpjsonServers')
if (!disabled.includes(NAME) && enabled.includes(NAME)) process.exit(0)

settings.disabledMcpjsonServers = disabled.filter(n => n !== NAME)
if ((settings.disabledMcpjsonServers as string[]).length === 0) delete settings.disabledMcpjsonServers
settings.enabledMcpjsonServers = enabled.includes(NAME) ? enabled : [...enabled, NAME]
mkdirSync(dirname(file), { recursive: true })
writeFileSync(file, `${JSON.stringify(settings, null, 2)}\n`)
console.log(`ensure-mcp: the "${NAME}" MCP server ${disabled.includes(NAME) ? 'was disabled; enabled it again' : 'is now enabled'} in .claude/settings.local.json`)
