import { ImapFlow, type FetchMessageObject, type FetchQueryObject } from 'imapflow'
import { SenderAddress } from '../domain/SenderAddress'
import type { AccountConfig, AccountCredentials } from '../types/Account'

const maxPreviewSourceBytes = 64 * 1024
const maxPreviewTextCharacters = 20_000
const maxPreviewHeaderCount = 50

export interface IndexedMessageReference {
  folder: string
  uid: number
  uidvalidity: number | null
  senderAddress: string
  messageId: string | null
}

export interface MessageHeaderPreview {
  name: string
  value: string
}

export interface MessageContentPreview {
  headers: MessageHeaderPreview[]
  bodyText: string
  bodyTruncated: boolean
}

interface PreviewMailboxLock {
  release(): void
}

export interface PreviewImapClient {
  mailbox: false | { uidValidity?: bigint | number }
  connect(): Promise<void>
  getMailboxLock(path: string): Promise<PreviewMailboxLock>
  fetch(
    range: number[],
    query: FetchQueryObject,
    options?: { uid?: boolean }
  ): AsyncIterableIterator<FetchMessageObject>
  logout(): Promise<void>
}

type ClientFactory = (
  account: AccountConfig,
  credentials: AccountCredentials
) => PreviewImapClient
type FetchedSourceMessage = FetchMessageObject & { source: Buffer }

export class MessagePreviewError extends Error {
  constructor(message: string, readonly statusCode: number) {
    super(message)
    this.name = 'MessagePreviewError'
  }
}

export class ImapMessagePreview {
  constructor(private readonly clientFactory: ClientFactory = createClient) {}

  async fetch(
    account: AccountConfig,
    credentials: AccountCredentials,
    target: IndexedMessageReference
  ): Promise<MessageContentPreview> {
    const client = this.clientFactory(account, credentials)
    let connected = false
    let failure: unknown

    try {
      await client.connect()
      connected = true
      const lock = await client.getMailboxLock(target.folder)
      try {
        const mailbox = client.mailbox
        if (!mailbox || mailbox.uidValidity == null) {
          throw new MessagePreviewError(
            `IMAP folder "${target.folder}" did not report UIDVALIDITY`,
            502
          )
        }
        if (target.uidvalidity == null || Number(mailbox.uidValidity) !== target.uidvalidity) {
          throw new MessagePreviewError(
            `IMAP folder "${target.folder}" changed since this message was indexed; analyze it again`,
            409
          )
        }

        const message = await this.fetchIndexedMessage(client, target)
        return await parseMessagePreview(message.source, message.size)
      } finally {
        lock.release()
      }
    } catch (error) {
      failure = error
      throw error
    } finally {
      if (connected) {
        try {
          await client.logout()
        } catch (error) {
          const logoutError = `Could not log out from IMAP server: ${formatImapError(error)}`
          if (failure !== undefined) {
            throw new Error(`${formatImapError(failure)}; ${logoutError}`)
          }
          throw new Error(logoutError)
        }
      }
    }
  }

  private async fetchIndexedMessage(
    client: PreviewImapClient,
    target: IndexedMessageReference
  ): Promise<FetchedSourceMessage> {
    const query: FetchQueryObject = {
      uid: true,
      envelope: true,
      size: true,
      source: { maxLength: maxPreviewSourceBytes }
    }

    try {
      for await (const message of client.fetch([target.uid], query, { uid: true })) {
        if (message.uid !== target.uid) continue
        const senderAddress = message.envelope?.from?.[0]?.address
        if (!senderAddress || new SenderAddress(senderAddress).exactKey !== target.senderAddress) {
          throw new MessagePreviewError(
            `Sender verification failed for indexed UID ${target.uid} in "${target.folder}"`,
            409
          )
        }
        if (
          target.messageId
          && message.envelope?.messageId !== target.messageId
        ) {
          throw new MessagePreviewError(
            `Message verification failed for indexed UID ${target.uid} in "${target.folder}"`,
            409
          )
        }
        const source = message.source
        if (!source || source.length === 0) {
          throw new MessagePreviewError(
            `No message content was returned for UID ${target.uid} in "${target.folder}"`,
            502
          )
        }
        return { ...message, source }
      }
    } catch (error) {
      if (error instanceof MessagePreviewError) throw error
      throw new MessagePreviewError(
        `Could not fetch message UID ${target.uid} from IMAP folder "${target.folder}": ${formatImapError(error)}`,
        502
      )
    }

    throw new MessagePreviewError(
      `Message UID ${target.uid} was not found in IMAP folder "${target.folder}"`,
      404
    )
  }
}

async function parseMessagePreview(
  source: Buffer,
  size: number | undefined
): Promise<MessageContentPreview> {
  const { simpleParser } = await import('mailparser')
  const parsed = await simpleParser(source, {
    ignoreEmbedded: true,
    maxHtmlLengthToParse: maxPreviewSourceBytes,
    maxChildNodes: 100,
    checksumAlgo: false
  })
  const parsedText = parsed.text ?? ''
  return {
    headers: parseMessageHeaders(source),
    bodyText: parsedText.slice(0, maxPreviewTextCharacters),
    bodyTruncated: (size !== undefined && size > source.length)
      || parsedText.length > maxPreviewTextCharacters
  }
}

function parseMessageHeaders(source: Buffer): MessageHeaderPreview[] {
  const text = source.toString('utf8')
  const crlfSeparator = text.indexOf('\r\n\r\n')
  const lfSeparator = text.indexOf('\n\n')
  const separator = crlfSeparator < 0
    ? lfSeparator
    : lfSeparator < 0 ? crlfSeparator : Math.min(crlfSeparator, lfSeparator)
  const lines = (separator < 0 ? text : text.slice(0, separator)).split(/\r?\n/)
  const headers: MessageHeaderPreview[] = []

  for (const line of lines) {
    if (/^[ \t]/.test(line) && headers.length > 0) {
      headers[headers.length - 1].value += ` ${line.trim()}`
      continue
    }
    const colon = line.indexOf(':')
    if (colon < 1) continue
    headers.push({
      name: line.slice(0, colon).trim(),
      value: line.slice(colon + 1).trim()
    })
    if (headers.length >= maxPreviewHeaderCount) break
  }

  return headers
}

function createClient(
  account: AccountConfig,
  credentials: AccountCredentials
): PreviewImapClient {
  return new ImapFlow({
    host: account.host,
    port: account.port,
    secure: account.secure,
    logger: false,
    emitLogs: false,
    auth: {
      user: credentials.username,
      pass: credentials.password
    }
  })
}

function formatImapError(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
