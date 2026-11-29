// Keeps secrets out of the logs. Everything the bot logs goes to stdout or
// stderr (the journal, logs/bot.log, PRTS Control's log viewer), and a log is
// easy to paste into an issue or a chat. So before any line is written, the
// Discord token, the bridge key and every *_KEY / *_TOKEN / *_SECRET setting
// are replaced with [redacted], and so is anything shaped like a Discord bot
// token, even one the bot does not know (for example pasted in a message).

const SECRET_NAME = /(?:^|_)(?:TOKEN|KEY|SECRET|PASSWORD)$/i
// Discord bot tokens: base64 user id . 6+ chars . 27+ chars.
const TOKEN_SHAPE = /\b[MNO][A-Za-z\d_-]{23,27}\.[A-Za-z\d_-]{6,7}\.[A-Za-z\d_-]{27,40}\b/g

const secrets = new Set<string>()

/** Adds a value to hide from every log line (ignores short values, which would hide normal words). */
export function addSecret(value: string | undefined | null): void {
  const v = value?.trim()
  if (v && v.length >= 12) secrets.add(v)
}

/** Picks up every secret-looking setting from the environment. */
export function addSecretsFromEnv(env: Record<string, string | undefined> = process.env): void {
  for (const [k, v] of Object.entries(env)) if (SECRET_NAME.test(k)) addSecret(v)
}

export function redact(text: string): string {
  let out = text
  for (const s of secrets) if (out.includes(s)) out = out.split(s).join('[redacted]')
  return out.replace(TOKEN_SHAPE, '[redacted token]')
}

let installed = false
/** Wraps process.stdout/stderr.write so every line passes through redact(). */
export function installLogRedaction(): void {
  if (installed) return
  installed = true
  for (const stream of [process.stdout, process.stderr]) {
    const write = stream.write.bind(stream) as (chunk: unknown, ...rest: unknown[]) => boolean
    stream.write = ((chunk: unknown, ...rest: unknown[]) =>
      write(typeof chunk === 'string' ? redact(chunk) : chunk instanceof Uint8Array ? redact(Buffer.from(chunk).toString('utf8')) : chunk, ...rest)) as typeof stream.write
  }
}
