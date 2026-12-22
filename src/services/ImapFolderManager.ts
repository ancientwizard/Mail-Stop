import {
  ImapFlow,
  type CopyResponseObject,
  type FetchMessageObject,
  type FetchQueryObject,
  type MailboxLockObject
} from 'imapflow'
import type { AccountConfig, AccountCredentials } from '../types/Account'
import { resolveTrashFolder, type ImapFolderInfo } from './ImapFolderResolver'

export interface FolderSenderCount {
  sender: string
  messageCount: number
}

export interface FolderStatus {
  found: boolean
  path: string
  selectable?: boolean
  messageCount?: number
  senders?: FolderSenderCount[]
}

export interface FolderRemovalConfirmation {
  path: string
  messageCount: number
  trashFolder: string | null
}

export interface FolderRemovalResult {
  path: string
  removed: boolean
  movedMessageCount: number
  cancelled: boolean
}

export interface FolderImapClient {
  mailbox: { exists: number; uidValidity?: bigint | number } | false
  connect(): Promise<void>
  list(): Promise<ImapFolderInfo[]>
  mailboxCreate(path: string): Promise<{ path: string; created: boolean }>
  mailboxDelete(path: string): Promise<{ path: string }>
  mailboxClose(): Promise<boolean>
  getMailboxLock(path: string, options?: { readOnly?: boolean }): Promise<MailboxLockObject>
  search(query: { all: true }, options?: { uid?: boolean }): Promise<number[] | false>
  fetch(
    range: string | number[],
    query: FetchQueryObject,
    options?: { uid?: boolean }
  ): AsyncIterableIterator<FetchMessageObject>
  messageMove(
    range: number[],
    destination: string,
    options?: { uid?: boolean }
  ): Promise<CopyResponseObject | false>
  logout(): Promise<void>
}

export type FolderImapClientFactory = (
  account: AccountConfig,
  credentials: AccountCredentials
) => FolderImapClient

export function createFolderImapClient(
  account: AccountConfig,
  credentials: AccountCredentials
): FolderImapClient {
  return new ImapFlow({
    host: account.host,
    port: account.port,
    secure: account.secure,
    logger: false,
    emitLogs: false,
    auth: { user: credentials.username, pass: credentials.password }
  })
}

const uidBatchSize = 100

export class ImapFolderManager {
  constructor(
    private readonly createClient: FolderImapClientFactory = createFolderImapClient
  ) {}

  async listFolders(
    account: AccountConfig,
    credentials: AccountCredentials
  ): Promise<ImapFolderInfo[]> {
    return this.withClient(account, credentials, (client) => client.list())
  }

  async status(
    account: AccountConfig,
    credentials: AccountCredentials,
    path: string,
    includeSenders = false
  ): Promise<FolderStatus> {
    return this.withClient(account, credentials, async (client) => {
      const folders = await client.list()
      const folder = folders.find((item) => item.path === path)
      if (!folder) return { found: false, path }
      if (isImapFolderNoSelect(folder)) return { found: true, path, selectable: false }

      const lock = await client.getMailboxLock(path, { readOnly: true })
      try {
        const mailbox = client.mailbox
        if (!mailbox) throw new Error(`IMAP folder "${path}" is no longer selected`)
        const result: FolderStatus = {
          found: true,
          path,
          selectable: true,
          messageCount: mailbox.exists
        }
        if (includeSenders) {
          result.senders = await countSenders(client)
          const countedMessages = result.senders.reduce((sum, sender) => sum + sender.messageCount, 0)
          if (countedMessages !== mailbox.exists) {
            throw new Error(
              `IMAP folder "${path}" changed while sender counts were collected; `
              + 'rerun status to get a consistent result'
            )
          }
        }
        return result
      } finally {
        lock.release()
      }
    })
  }

  async create(
    account: AccountConfig,
    credentials: AccountCredentials,
    path: string
  ): Promise<{ path: string; created: boolean }> {
    return this.withClient(account, credentials, (client) =>
      createImapFolderPath(client, account, path)
    )
  }

  async remove(
    account: AccountConfig,
    credentials: AccountCredentials,
    path: string,
    options: {
      moveContentsToTrash?: boolean
      trashFolder?: string
      confirm: (confirmation: FolderRemovalConfirmation) => Promise<boolean>
    }
  ): Promise<FolderRemovalResult> {
    if (options.trashFolder && !options.moveContentsToTrash) {
      throw new Error('--trash-folder requires --move-contents-to-trash')
    }

    return this.withClient(account, credentials, async (client) => {
      const folders = await client.list()
      const folder = folders.find((item) => item.path === path)
      if (!folder) throw new Error(`IMAP folder "${path}" was not found`)
      if (path.toUpperCase() === 'INBOX' || folder.specialUse?.toLowerCase() === '\\inbox') {
        throw new Error('Refusing to remove the INBOX folder')
      }
      const delimiter = folder.delimiter
      if (delimiter && folders.some((item) => item.path.startsWith(`${path}${delimiter}`))) {
        throw new Error(`IMAP folder "${path}" has child folders; remove them first`)
      }

      let movedMessageCount = 0
      let trashFolder: string | null = null
      const preflight = await withMailbox(
        client,
        path,
        false,
        async (mailbox) => {
          const messageCount = mailbox.exists
          if (messageCount > 0 && !options.moveContentsToTrash) {
            throw new Error(
              `IMAP folder "${path}" contains ${messageCount} message(s); `
              + 'use --move-contents-to-trash to move them before removal'
            )
          }

          if (options.moveContentsToTrash && messageCount > 0) {
            trashFolder = resolveTrashFolder(folders, options.trashFolder)
            if (trashFolder === path) {
              throw new Error('The source folder is also the Trash folder; refusing to move it to itself')
            }
          }

          const confirmed = await options.confirm({ path, messageCount, trashFolder })
          if (!confirmed) {
            return { cancelled: true }
          }

          if (messageCount > 0 && trashFolder) {
            movedMessageCount = await moveContentsToTrash(
              client,
              path,
              trashFolder,
              messageCount
            )
            const remaining = await client.search({ all: true }, { uid: true })
            if (remaining === false) {
              throw new Error(`Could not verify whether IMAP folder "${path}" is empty after moving messages`)
            }
            if (remaining.length > 0) {
              throw new Error(
                `Moved ${movedMessageCount} message(s) to Trash, but ${remaining.length} remain in "${path}"; `
                + 'the folder was not removed'
              )
            }
          }
          return { cancelled: false }
        }
      )
      if (preflight.cancelled) {
        return { path, removed: false, movedMessageCount: 0, cancelled: true }
      }

      const remainingFolders = await client.list()
      const currentFolder = remainingFolders.find((item) => item.path === path)
      if (!currentFolder) throw new Error(`IMAP folder "${path}" disappeared before it could be removed`)
      await withMailbox(client, path, true, async (mailbox) => {
        if (mailbox.exists > 0) {
          throw new Error(`IMAP folder "${path}" is no longer empty; refusing to remove it`)
        }
      })
      await client.mailboxDelete(path)
      return { path, removed: true, movedMessageCount, cancelled: false }
    })
  }

  private async withClient<T>(
    account: AccountConfig,
    credentials: AccountCredentials,
    operation: (client: FolderImapClient) => Promise<T>
  ): Promise<T> {
    const client = this.createClient(account, credentials)
    let connected = false
    let operationFailure: unknown
    try {
      try {
        await client.connect()
        connected = true
      } catch (error) {
        throw new Error(`Could not connect to IMAP server "${account.host}:${account.port}": ${formatError(error)}`)
      }
      return await operation(client)
    } catch (error) {
      operationFailure = error
      throw error
    } finally {
      if (connected) {
        try {
          await client.logout()
        } catch (error) {
          const logoutError = `Could not log out from IMAP server: ${formatError(error)}`
          if (operationFailure !== undefined) {
            throw new Error(`${formatError(operationFailure)}; ${logoutError}`)
          }
          throw new Error(logoutError)
        }
      }
    }
  }
}

async function countSenders(client: FolderImapClient): Promise<FolderSenderCount[]> {
  const counts = new Map<string, number>()
  for await (const message of client.fetch('1:*', { envelope: true }, { uid: true })) {
    const sender = message.envelope?.from?.[0]?.address?.trim().toLowerCase() || '(unknown sender)'
    counts.set(sender, (counts.get(sender) ?? 0) + 1)
  }
  return [...counts]
    .map(([sender, messageCount]) => ({ sender, messageCount }))
    .sort((left, right) => left.sender.localeCompare(right.sender))
}

export function getImapFolderPathsToCreate(
  account: AccountConfig,
  path: string,
  folders: ImapFolderInfo[]
): string[] {
  const existingFolder = folders.find((folder) => folder.path === path)
  const delimiter = existingFolder?.delimiter ?? folders.find((folder) => folder.delimiter)?.delimiter
  if (!delimiter && /[/.]/.test(path)) {
    throw new Error(
      `Could not determine the IMAP folder hierarchy delimiter for "${path}"; `
      + 'refusing to create it without ensuring its parent folders'
    )
  }

  const required = getParentFolderPaths(path, delimiter).filter((parent) => {
    if (account.provider === 'gmail' && parent === '[Gmail]') return false
    const existing = folders.find((folder) => folder.path === parent)
    if (existing?.specialUse?.toLowerCase() === '\\inbox') return false
    return !existing || isImapFolderNoSelect(existing)
  })
  if (!existingFolder || isImapFolderNoSelect(existingFolder)) required.push(path)
  return [...new Set(required)]
}

export async function createImapFolderPath(
  client: FolderImapClient,
  account: AccountConfig,
  path: string
): Promise<{ path: string; created: boolean }> {
  const folders = await client.list()
  const foldersToCreate = getImapFolderPathsToCreate(account, path, folders)
  let created = false
  for (const folderPath of foldersToCreate) {
    const result = await client.mailboxCreate(folderPath)
    if (folderPath === path) created = result.created
    const refreshedFolders = await client.list()
    const createdFolder = refreshedFolders.find((folder) => folder.path === folderPath)
    if (!createdFolder) {
      throw new Error(`Could not verify IMAP folder "${folderPath}" after creating it`)
    }
    if (isImapFolderNoSelect(createdFolder)) {
      throw new Error(
        `IMAP server still reports "${folderPath}" as a non-selectable hierarchy node; `
        + `could not ensure it will remain after creating "${path}"`
      )
    }
  }
  return { path, created }
}

function getParentFolderPaths(path: string, delimiter?: string): string[] {
  if (!delimiter || !path.includes(delimiter)) return []
  const parts = path.split(delimiter)
  return parts.slice(1).map((_, index) =>
    parts.slice(0, index + 1).join(delimiter)
  )
}

export function isImapFolderNoSelect(folder: ImapFolderInfo): boolean {
  return [...(folder.flags ?? [])].some((flag) => flag.toLowerCase() === '\\noselect')
}

async function moveContentsToTrash(
  client: FolderImapClient,
  path: string,
  trashFolder: string,
  expectedMessageCount: number
): Promise<number> {
  const uids = await client.search({ all: true }, { uid: true })
  if (uids === false) {
    throw new Error(`Could not list messages in IMAP folder "${path}"`)
  }
  if (uids.length !== expectedMessageCount) {
    throw new Error(
      `IMAP folder "${path}" changed after confirmation: expected ${expectedMessageCount} `
      + `message(s), but found ${uids.length}. No messages were moved; retry to review the new count.`
    )
  }

  let movedMessageCount = 0
  for (let offset = 0; offset < uids.length; offset += uidBatchSize) {
    const batch = uids.slice(offset, offset + uidBatchSize)
    const response = await client.messageMove(batch, trashFolder, { uid: true })
    if (!response) {
      throw new Error(
        `IMAP server refused to move messages from "${path}" to Trash after `
        + `${movedMessageCount} message(s) had already been moved`
      )
    }
    movedMessageCount += batch.length
  }
  return movedMessageCount
}

function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

async function withMailbox<T>(
  client: FolderImapClient,
  path: string,
  readOnly: boolean,
  operation: (mailbox: { exists: number }) => Promise<T>
): Promise<T> {
  const lock = await client.getMailboxLock(path, { readOnly })
  let operationFailure: unknown
  try {
    const mailbox = client.mailbox
    if (!mailbox) throw new Error(`IMAP folder "${path}" is no longer selected`)
    return await operation(mailbox)
  } catch (error) {
    operationFailure = error
    throw error
  } finally {
    try {
      lock.release()
      if (!await client.mailboxClose()) {
        throw new Error(`IMAP server did not close folder "${path}"`)
      }
    } catch (error) {
      const cleanupError = `Could not close IMAP folder "${path}": ${formatError(error)}`
      if (operationFailure !== undefined) {
        throw new Error(`${formatError(operationFailure)}; ${cleanupError}`)
      }
      throw new Error(cleanupError)
    }
  }
}
