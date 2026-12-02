// A fake slash-command interaction that records every reply, for the tools that run commands
// without Discord (tools/replies.ts, tools/screenshots.ts). It never logs in or sends anything.
export type Opts = Record<string, string | number | boolean>
export type Case = { name: string; cmd: string; group?: string; sub?: string; opts?: Opts; run: (i: any) => Promise<unknown> }

export function fakeInteraction(c: Case): { i: any; sent: any[] } {
  const sent: any[] = []
  const o = c.opts ?? {}
  const get = (k: string) => (k in o ? o[k] : null)
  const i: any = {
    commandName: c.cmd,
    user: { id: '100000000000000001', username: 'replytest', displayName: 'replytest', displayAvatarURL: () => '' },
    guildId: null,
    channelId: '200000000000000001',
    channel: null,
    memberPermissions: null,
    deferred: false,
    replied: false,
    options: {
      getSubcommand: () => c.sub ?? null,
      getSubcommandGroup: () => c.group ?? null,
      getString: get,
      getInteger: get,
      getNumber: get,
      getBoolean: get,
      getUser: () => null,
      getChannel: () => null,
      getAttachment: () => null,
      getFocused: () => ({ name: '', value: '' }),
    },
    deferReply: async () => {
      i.deferred = true
    },
    reply: async (p: unknown) => {
      i.replied = true
      sent.push(p)
    },
    editReply: async (p: unknown) => sent.push(p),
    followUp: async (p: unknown) => sent.push(p),
  }
  return { i, sent }
}
