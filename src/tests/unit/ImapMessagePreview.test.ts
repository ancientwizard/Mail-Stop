import { describe, expect, it, vi } from 'vitest'
import type { FetchMessageObject, FetchQueryObject } from 'imapflow'
import type { AccountConfig, AccountCredentials } from '../../types/Account'
import {
  ImapMessagePreview,
  type PreviewImapClient
} from '../../services/ImapMessagePreview'

const account: AccountConfig = {
  name: 'sample',
  email: 'account@example.test',
  provider: 'imap',
  host: 'imap.example.test',
  port: 993,
  secure: true,
  authType: 'password',
  createdAt: '2025-01-01T00:00:00.000Z',
  updatedAt: '2025-01-01T00:00:00.000Z'
}

const credentials: AccountCredentials = {
  username: 'account@example.test',
  password: 'secret',
  authType: 'password'
}

const target = {
  folder: 'INBOX',
  uid: 9,
  uidvalidity: 42,
  senderAddress: 'sender@example.test',
  messageId: '<one@example.test>'
}

describe('ImapMessagePreview', () => {
  it('fetches one verified message read-only and returns bounded headers and text', async () => {
    const source = Buffer.from(
      'From: Sender <sender@example.test>\r\n'
      + 'To: account@example.test\r\n'
      + 'Subject: A sample message\r\n'
      + 'X-Trace: first line\r\n'
      + ' second line\r\n'
      + 'Message-ID: <one@example.test>\r\n'
      + '\r\n'
      + 'This is the message body.\r\n'
    )
    const release = vi.fn()
    const client: PreviewImapClient = {
      mailbox: { uidValidity: 42n },
      connect: vi.fn(async () => undefined),
      logout: vi.fn(async () => undefined),
      getMailboxLock: vi.fn(async () => ({ release })),
      fetch: vi.fn(async function* (
        _range: number[],
        _query: FetchQueryObject,
        _options?: { uid?: boolean }
      ): AsyncGenerator<FetchMessageObject> {
        yield {
          seq: 1,
          uid: 9,
          size: source.length,
          source,
          envelope: {
            from: [{ address: 'sender@example.test' }],
            messageId: '<one@example.test>'
          }
        }
      })
    }

    const preview = await new ImapMessagePreview(() => client).fetch(account, credentials, target)

    expect(client.fetch).toHaveBeenCalledWith(
      [9],
      expect.objectContaining({
        uid: true,
        envelope: true,
        source: { maxLength: 64 * 1024 }
      }),
      { uid: true }
    )
    expect(preview.headers).toContainEqual({
      name: 'X-Trace',
      value: 'first line second line'
    })
    expect(preview.bodyText).toContain('This is the message body.')
    expect(preview.bodyTruncated).toBe(false)
    expect(release).toHaveBeenCalledOnce()
    expect(client.logout).toHaveBeenCalledOnce()
  })

  it('refuses to fetch when the folder UIDVALIDITY changed', async () => {
    const client: PreviewImapClient = {
      mailbox: { uidValidity: 43n },
      connect: vi.fn(async () => undefined),
      logout: vi.fn(async () => undefined),
      getMailboxLock: vi.fn(async () => ({ release: vi.fn() })),
      fetch: vi.fn(async function* (): AsyncGenerator<FetchMessageObject> {})
    }

    await expect(
      new ImapMessagePreview(() => client).fetch(account, credentials, target)
    ).rejects.toMatchObject({ statusCode: 409 })
    expect(client.fetch).not.toHaveBeenCalled()
    expect(client.logout).toHaveBeenCalledOnce()
  })
})
