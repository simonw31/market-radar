import net from 'node:net'

/** Just enough of an IMAP server to receive a draft, and to tell what it was asked. */
export async function fakeMailbox(options: { drafts?: boolean; password?: string } = {}) {
  const commands: string[] = []
  const messages: Array<{ folder: string; flags: string; source: string }> = []
  const server = net.createServer((socket) => {
    let buffer = Buffer.alloc(0)
    let pending: { tag: string; folder: string; flags: string; size: number } | null = null
    const send = (line: string) => socket.write(`${line}\r\n`)
    socket.on('error', () => {})
    send('* OK [CAPABILITY IMAP4rev1 SPECIAL-USE UIDPLUS] prêt')
    const run = (line: string) => {
      const [tag = '', verb = '', ...rest] = line.split(' ')
      const command = `${verb} ${rest.join(' ')}`.trim()
      const name = (verb.toUpperCase() === 'UID' ? `UID ${rest[0]}` : verb).toUpperCase()
      commands.push(name === 'LOGIN' ? 'LOGIN' : command)
      if (name === 'LOGIN') {
        return send(line.includes(options.password ?? 'secret') ? `${tag} OK connecté` : `${tag} NO [AUTHENTICATIONFAILED] refusé`)
      }
      if (name === 'CAPABILITY') send('* CAPABILITY IMAP4rev1 SPECIAL-USE UIDPLUS')
      if (name === 'NAMESPACE') send('* NAMESPACE (("" "/")) NIL NIL')
      if (name === 'LIST' && rest.join(' ') === '"" ""') send('* LIST (\\Noselect) "/" ""')
      else if (name === 'LIST') {
        send('* LIST (\\HasNoChildren) "/" "INBOX"')
        if (options.drafts !== false) send('* LIST (\\HasNoChildren \\Drafts) "/" "[Gmail]/Brouillons"')
      }
      if (name === 'EXAMINE' || name === 'SELECT') {
        send('* FLAGS (\\Seen \\Draft)')
        send(`* ${messages.length} EXISTS`)
        send('* OK [UIDVALIDITY 1] ok')
        send(`* OK [UIDNEXT ${messages.length + 1}] ok`)
      }
      if (name === 'UID SEARCH') {
        const wanted = /<[^>]+>/.exec(line)?.[0] ?? '?'
        const found = messages.flatMap((message, index) => (message.source.includes(wanted) ? [index + 1] : []))
        send(`* SEARCH ${found.join(' ')}`.trim())
      }
      if (name === 'APPEND') {
        const match = /^APPEND "?(.+?)"? \(([^)]*)\).*\{(\d+)\+?\}$/i.exec(command)
        if (!match) return send(`${tag} BAD`)
        pending = { tag, folder: match[1] ?? '', flags: match[2] ?? '', size: Number(match[3]) }
        return send('+ continue')
      }
      if (name === 'LOGOUT') send('* BYE')
      send(`${tag} OK fait`)
      if (name === 'LOGOUT') socket.end()
    }
    socket.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk])
      for (;;) {
        if (pending) {
          if (buffer.length < pending.size) return
          messages.push({ folder: pending.folder, flags: pending.flags, source: buffer.subarray(0, pending.size).toString('latin1') })
          buffer = buffer.subarray(pending.size)
          send(`${pending.tag} OK [APPENDUID 1 ${messages.length}] fait`)
          pending = null
        }
        const end = buffer.indexOf('\r\n')
        if (end < 0) return
        const line = buffer.subarray(0, end).toString()
        buffer = buffer.subarray(end + 2)
        if (line) run(line)
      }
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as net.AddressInfo
  return { port, commands, messages, close: () => new Promise((resolve) => server.close(resolve)) }
}
