import { ImapFlow, type CopyResponseObject, type FetchMessageObject, type FetchQueryObject } from 'imapflow'
import type Database from 'better-sqlite3'
import { analyzeMessageSource, maxMessageSourceBytes } from '../domain/MessageContentAnalyzer'
import { SenderAddress } from '../domain/SenderAddress'
import { isPastTrashRetention } from '../domain/TrashRetention'
import type { AccountConfig, AccountCredentials } from '../types/Account'
import { resolveTrashFolder, type ImapFolderInfo } from './ImapFolderResolver'

type MailboxLock = { release(): void }

export interface ActionImapClient {
  mailbox: { uidValidity?: bigint | number } | false
  connect(): Promise<void>
  list(): Promise<ImapFolderInfo[]>
  getMailboxLock(path: string): Promise<MailboxLock>
  fetch(
    range: number[],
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

export interface ActionPreflightGroup {
  rootDomain: string
  exactAddresses: string[]
  disposition: 'TRASH' | 'BLOCK'
  indexedMessageCount: number
  readyMessageCount: number
  protectedMessageCount: number
  unreadableMessageCount: number
  missingMessageCount: number
  alreadyInTrashCount: number
}

export interface ActionPreflight {
  trashFolder: string
  indexedMessageCount: number
  readyMessageCount: number
  protectedMessageCount: number
  unreadableMessageCount: number
  missingMessageCount: number
  alreadyInTrashCount: number
  groups: ActionPreflightGroup[]
}

export interface ActionExecutionResult {
  cancelled: boolean
  movedMessageCount: number
  protectedMessageCount: number
  unreadableMessageCount: number
  missingMessageCount: number
  alreadyInTrashCount: number
  trashFolder: string | null
}

interface IndexedTarget {
  rootDomain: string
  disposition: 'TRASH' | 'BLOCK'
  folder: string
  uid: number
  messageId: string | null
  senderAddress: string
  unread: boolean
  storedSensitiveTerms: string[]
}

type InspectionState =
  | 'READY'
  | 'PROTECTED'
  | 'UNREADABLE'
  | 'MISSING'
  | 'ALREADY_IN_TRASH'
  | 'MOVE_UNCONFIRMED'

interface InspectedTarget {
  target: IndexedTarget
  state: InspectionState
}

interface GroupOutcome {
  disposition: 'TRASH' | 'BLOCK'
  protectedMessageCount: number
  unreadableMessageCount: number
}

type ClientFactory = (
  account: AccountConfig,
  credentials: AccountCredentials
) => ActionImapClient

const fetchQuery: FetchQueryObject = {
  uid: true,
  envelope: true,
  source: { maxLength: maxMessageSourceBytes }
}

const uidOnlyQuery: FetchQueryObject = { uid: true }
const uidBatchSize = 200

export class ImapActionExecutor {
  constructor(
    private readonly clientFactory: ClientFactory = createClient
  ) {}

  async execute(
    account: AccountConfig,
    credentials: AccountCredentials,
    db: Database.Database,
    confirm: (preflight: ActionPreflight) => Promise<boolean>,
    requestedTrashFolder?: string
  ): Promise<ActionExecutionResult> {
    recoverCompletedGroups(db)
    const targets = loadTargets(db)
    if (targets.length === 0) {
      return emptyResult()
    }

    const client = this.clientFactory(account, credentials)
    let connected = false
    let failure: unknown
    let movedMessageCount = 0
    let missingMessageCount = 0
    let executionStarted = false
    let outcomes: Map<string, GroupOutcome> | undefined
    let preflight: ActionPreflight | undefined
    try {
      await client.connect()
      connected = true
      const trashFolder = resolveTrashFolder(await client.list(), requestedTrashFolder)
      const inspected = await inspectTargets(client, db, targets, trashFolder)
      preflight = summarizePreflight(inspected, trashFolder)
      missingMessageCount = preflight.missingMessageCount

      if (!await confirm(preflight)) {
        return {
          cancelled: true,
          movedMessageCount: 0,
          protectedMessageCount: preflight.protectedMessageCount,
          unreadableMessageCount: preflight.unreadableMessageCount,
          missingMessageCount: preflight.missingMessageCount,
          alreadyInTrashCount: preflight.alreadyInTrashCount,
          trashFolder
        }
      }

      executionStarted = true
      outcomes = createGroupOutcomes(inspected)
      const folderGroups = groupByFolder(inspected)
      for (const [folder, folderItems] of folderGroups) {
        const alreadyInTrash = folderItems.filter((item) => item.state === 'ALREADY_IN_TRASH')
        persistResults(db, folder, [], alreadyInTrash, [], trashFolder)
        const initiallyObserved = folderItems.filter((item) =>
          item.state === 'MISSING' || item.state === 'PROTECTED' || item.state === 'UNREADABLE'
        )
        persistResults(db, folder, [], initiallyObserved, [], trashFolder)
        const readyItems = folderItems.filter((item) => item.state === 'READY')
        if (readyItems.length === 0) continue

        const lock = await client.getMailboxLock(folder)
        try {
          assertUidValidity(db, client, folder)
          const rechecked = await inspectInOpenFolder(client, readyItems.map((item) => item.target))
          const newlyObserved = rechecked.filter((item) =>
            item.state === 'MISSING' || item.state === 'PROTECTED' || item.state === 'UNREADABLE'
          )
          missingMessageCount += newlyObserved.filter((item) => item.state === 'MISSING').length
          persistResults(db, folder, [], newlyObserved, [], trashFolder)
          for (const item of newlyObserved) {
            if (item.state === 'PROTECTED') {
              const outcome = outcomes.get(item.target.rootDomain)
              if (outcome) outcome.protectedMessageCount += 1
            } else if (item.state === 'UNREADABLE' || item.state === 'MOVE_UNCONFIRMED') {
              const outcome = outcomes.get(item.target.rootDomain)
              if (outcome) outcome.unreadableMessageCount += 1
            }
          }

          const safeToMove = rechecked.filter((item) =>
            item.state === 'READY' && isTargetStillQueued(db, item.target)
          )
          if (safeToMove.length === 0) continue
          for (let offset = 0; offset < safeToMove.length; offset += uidBatchSize) {
            const batch = safeToMove.slice(offset, offset + uidBatchSize)
            const uids = batch.map((item) => item.target.uid)
            const moveResponse = await client.messageMove(uids, trashFolder, { uid: true })
            if (!moveResponse) {
              throw new Error(`IMAP server refused to move messages from "${folder}" to Trash`)
            }

            const stillPresent = await fetchByUid(client, uids, uidOnlyQuery)
            const moved = batch.filter((item) => !stillPresent.has(item.target.uid))
            const unconfirmed = batch
              .filter((item) => stillPresent.has(item.target.uid))
              .map((item) => ({ target: item.target, state: 'MOVE_UNCONFIRMED' as const }))
            movedMessageCount += moved.length
            persistResults(db, folder, moved, [], unconfirmed, trashFolder)
            for (const item of unconfirmed) {
              const outcome = outcomes.get(item.target.rootDomain)
              if (outcome) outcome.unreadableMessageCount += 1
            }
          }
        } finally {
          lock.release()
        }
      }

      for (const [rootDomain, outcome] of outcomes) {
        updateGroupStatus(db, rootDomain,
          outcome.protectedMessageCount > 0 || outcome.unreadableMessageCount > 0
            ? 'PARTIAL'
            : 'APPLIED')
      }

      return {
        cancelled: false,
        movedMessageCount,
        protectedMessageCount: [...outcomes.values()]
          .reduce((count, outcome) => count + outcome.protectedMessageCount, 0),
        unreadableMessageCount: [...outcomes.values()]
          .reduce((count, outcome) => count + outcome.unreadableMessageCount, 0),
        missingMessageCount,
        alreadyInTrashCount: preflight.alreadyInTrashCount,
        trashFolder
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      let statusUpdateFailure: unknown
      if (executionStarted && outcomes) {
        try {
          for (const rootDomain of outcomes.keys()) updateGroupStatus(db, rootDomain, 'PARTIAL')
        } catch (statusError) {
          statusUpdateFailure = statusError
        }
      }
      if (movedMessageCount > 0) {
        const partialError = new Error(
          `Execution stopped after moving ${movedMessageCount} message(s) to Trash. `
          + `Local index/audit updates may be incomplete; verify Trash and the action log before retrying. ${message}`
          + (statusUpdateFailure
            ? ` Could not update partial action status: ${formatError(statusUpdateFailure)}`
            : '')
        )
        failure = partialError
        throw partialError
      }
      if (statusUpdateFailure) {
        const combinedError = new Error(
          `${message}; could not update action status: ${formatError(statusUpdateFailure)}`
        )
        failure = combinedError
        throw combinedError
      }
      failure = error
      throw error
    } finally {
      if (connected) {
        try {
          await client.logout()
        } catch (error) {
          const logoutMessage = error instanceof Error ? error.message : String(error)
          if (failure !== undefined) {
            throw new Error(
              `${failure instanceof Error ? failure.message : String(failure)}; `
              + `could not log out from IMAP server: ${logoutMessage}`
            )
          }
          throw new Error(
            `Mailbox action finished with ${movedMessageCount} message(s) moved to Trash, `
            + `but could not log out from IMAP server: ${logoutMessage}. Verify the action log.`
          )
        }
      }
    }
  }
}

function recoverCompletedGroups(db: Database.Database): void {
  db.prepare(`
    UPDATE sender_groups
    SET disposition_status = 'APPLIED', updated_at = ?
    WHERE disposition IN ('TRASH', 'BLOCK')
      AND disposition_status IN ('QUEUED', 'PARTIAL')
      AND NOT EXISTS (
        SELECT 1 FROM messages AS m
        WHERE m.sender_address IN (
          SELECT value FROM json_each(sender_groups.exact_addresses)
        )
      )
      AND EXISTS (
        SELECT 1 FROM audit_log AS a
        WHERE a.sender_address IN (
          SELECT value FROM json_each(sender_groups.exact_addresses)
        )
          AND a.action IN ('TRASH', 'BLOCK_TO_TRASH')
          AND (
            a.result LIKE 'Moved to %'
            OR a.result = 'Already in Trash'
            OR a.result LIKE 'Not present in the indexed folder%'
          )
      )
  `).run(new Date().toISOString())
}

function createClient(account: AccountConfig, credentials: AccountCredentials): ActionImapClient {
  return new ImapFlow({
    host: account.host,
    port: account.port,
    secure: account.secure,
    logger: false,
    emitLogs: false,
    auth: { user: credentials.username, pass: credentials.password }
  })
}

function loadTargets(db: Database.Database): IndexedTarget[] {
  const rows = db.prepare(`
    SELECT sg.root_domain, sg.disposition, sg.trash_retention_weeks,
      m.folder, m.uid, m.message_id, m.sender_address, m.unread,
      m.sensitive_terms, m.received_at
    FROM sender_groups AS sg
    JOIN json_each(sg.exact_addresses) AS address
    JOIN messages AS m ON m.sender_address = address.value
    WHERE sg.disposition IN ('TRASH', 'BLOCK')
      AND sg.disposition_status IN ('QUEUED', 'PARTIAL')
    ORDER BY sg.root_domain COLLATE NOCASE, m.folder, m.uid
  `).all() as Array<{
    root_domain: string
    disposition: 'TRASH' | 'BLOCK'
    trash_retention_weeks: number
    folder: string
    uid: number
    message_id: string | null
    sender_address: string
    unread: number
    sensitive_terms: string
    received_at: string | null
  }>
  const now = Date.now()
  return rows
    .filter((row) => row.disposition !== 'TRASH'
      || isPastTrashRetention(row.received_at, row.trash_retention_weeks, now))
    .map((row) => ({
      rootDomain: row.root_domain,
      disposition: row.disposition,
      folder: row.folder,
      uid: row.uid,
      messageId: row.message_id,
      senderAddress: row.sender_address,
      unread: row.unread === 1,
      storedSensitiveTerms: splitTerms(row.sensitive_terms)
    }))
}

async function inspectTargets(
  client: ActionImapClient,
  db: Database.Database,
  targets: IndexedTarget[],
  trashFolder: string
): Promise<InspectedTarget[]> {
  const results: InspectedTarget[] = []
  for (const [folder, group] of groupByTarget(targets)) {
    if (folder === trashFolder) {
      results.push(...group.map((target) => ({ target, state: 'ALREADY_IN_TRASH' as const })))
      continue
    }
    const lock = await client.getMailboxLock(folder)
    try {
      assertUidValidity(db, client, folder)
      results.push(...await inspectInOpenFolder(client, group))
    } finally {
      lock.release()
    }
  }
  return results
}

async function inspectInOpenFolder(
  client: ActionImapClient,
  targets: IndexedTarget[]
): Promise<InspectedTarget[]> {
  const fetched = await fetchByUid(client, targets.map((target) => target.uid), fetchQuery)
  const results: InspectedTarget[] = []
  for (const target of targets) {
    const message = fetched.get(target.uid)
    if (!message) {
      results.push({ target, state: 'MISSING' })
      continue
    }
    const from = message.envelope?.from?.[0]?.address
    if (!from || new SenderAddress(from).exactKey !== target.senderAddress) {
      throw new Error(
        `Sender verification failed for indexed UID ${target.uid} in "${target.folder}". No message was moved from this folder.`
      )
    }
    if (!message.source || message.source.length === 0) {
      results.push({ target, state: 'UNREADABLE' })
      continue
    }

    const content = await analyzeMessageSource(message.source, message.envelope?.subject ?? '')
    const protectedTerms = [...new Set([...target.storedSensitiveTerms, ...content.sensitiveTerms])]
    results.push({
      target,
      state: protectedTerms.length > 0 ? 'PROTECTED' : 'READY'
    })
  }
  return results
}

async function fetchByUid(
  client: ActionImapClient,
  uids: number[],
  query: FetchQueryObject
): Promise<Map<number, FetchMessageObject>> {
  const fetched = new Map<number, FetchMessageObject>()
  const uniqueUids = [...new Set(uids)]
  for (let offset = 0; offset < uniqueUids.length; offset += uidBatchSize) {
    const batch = uniqueUids.slice(offset, offset + uidBatchSize)
    for await (const message of client.fetch(batch, query, { uid: true })) {
      fetched.set(message.uid, message)
    }
  }
  return fetched
}

function assertUidValidity(db: Database.Database, client: ActionImapClient, folder: string): void {
  const liveUidValidity = client.mailbox && client.mailbox.uidValidity != null
    ? Number(client.mailbox.uidValidity)
    : null
  const state = db.prepare(
    'SELECT uidvalidity FROM sync_state WHERE folder = ?'
  ).get(folder) as { uidvalidity: number | null } | undefined
  if (state?.uidvalidity == null || liveUidValidity == null) {
    throw new Error(
      `Cannot safely act on "${folder}" because its UIDVALIDITY is unavailable locally or from IMAP. Analyze this folder again before retrying.`
    )
  }
  if (state.uidvalidity !== liveUidValidity) {
    throw new Error(
      `UIDVALIDITY changed for "${folder}" (indexed ${state.uidvalidity}, live ${liveUidValidity}). `
      + `No messages in this folder were moved; re-analyze it with --folder "${folder}" --reprocess.`
    )
  }
}

function summarizePreflight(
  inspected: InspectedTarget[],
  trashFolder: string
): ActionPreflight {
  const groupMap = new Map<string, ActionPreflightGroup>()
  for (const { target, state } of inspected) {
    let group = groupMap.get(target.rootDomain)
    if (!group) {
      group = {
        rootDomain: target.rootDomain,
        exactAddresses: [],
        disposition: target.disposition,
        indexedMessageCount: 0,
        readyMessageCount: 0,
        protectedMessageCount: 0,
        unreadableMessageCount: 0,
        missingMessageCount: 0,
        alreadyInTrashCount: 0
      }
      if (!group.exactAddresses.includes(target.senderAddress)) {
        group.exactAddresses.push(target.senderAddress)
      }
      groupMap.set(target.rootDomain, group)
    }
    group.indexedMessageCount += 1
    if (state === 'READY') group.readyMessageCount += 1
    if (state === 'PROTECTED') group.protectedMessageCount += 1
    if (state === 'UNREADABLE') group.unreadableMessageCount += 1
    if (state === 'MISSING') group.missingMessageCount += 1
    if (state === 'ALREADY_IN_TRASH') group.alreadyInTrashCount += 1
  }
  const groups = [...groupMap.values()]
  return {
    trashFolder,
    indexedMessageCount: inspected.length,
    readyMessageCount: sum(groups, 'readyMessageCount'),
    protectedMessageCount: sum(groups, 'protectedMessageCount'),
    unreadableMessageCount: sum(groups, 'unreadableMessageCount'),
    missingMessageCount: sum(groups, 'missingMessageCount'),
    alreadyInTrashCount: sum(groups, 'alreadyInTrashCount'),
    groups
  }
}

function createGroupOutcomes(inspected: InspectedTarget[]): Map<string, GroupOutcome> {
  const outcomes = new Map<string, GroupOutcome>()
  for (const { target, state } of inspected) {
    let outcome = outcomes.get(target.rootDomain)
    if (!outcome) {
      outcome = {
        disposition: target.disposition,
        protectedMessageCount: 0,
        unreadableMessageCount: 0
      }
      outcomes.set(target.rootDomain, outcome)
    }
    if (state === 'PROTECTED') outcome.protectedMessageCount += 1
    if (state === 'UNREADABLE') outcome.unreadableMessageCount += 1
  }
  return outcomes
}

function groupByTarget(targets: IndexedTarget[]): Map<string, IndexedTarget[]> {
  const groups = new Map<string, IndexedTarget[]>()
  for (const target of targets) {
    const group = groups.get(target.folder) ?? []
    group.push(target)
    groups.set(target.folder, group)
  }
  return groups
}

function groupByFolder(items: InspectedTarget[]): Map<string, InspectedTarget[]> {
  const groups = new Map<string, InspectedTarget[]>()
  for (const item of items) {
    const group = groups.get(item.target.folder) ?? []
    group.push(item)
    groups.set(item.target.folder, group)
  }
  return groups
}

function persistResults(
  db: Database.Database,
  folder: string,
  moved: InspectedTarget[],
  observed: InspectedTarget[],
  unconfirmed: InspectedTarget[],
  trashFolder: string
): void {
  const records = [...moved, ...observed, ...unconfirmed]
  if (records.length === 0) return
  const write = db.transaction(() => {
    const audit = db.prepare(`
      INSERT INTO audit_log (action, message_id, sender_address, previous_state, result, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `)
    const removeMessage = db.prepare('DELETE FROM messages WHERE folder = ? AND uid = ?')
    const timestamp = new Date().toISOString()
    for (const { target, state } of records) {
      const action = target.disposition === 'BLOCK' ? 'BLOCK_TO_TRASH' : 'TRASH'
      const result = state === 'MISSING'
        ? 'Not present in the indexed folder; removed from local index'
        : state === 'PROTECTED'
          ? 'Skipped because protected content was detected'
          : state === 'UNREADABLE'
            ? 'Skipped because message content could not be rechecked'
            : state === 'MOVE_UNCONFIRMED'
              ? 'Move could not be verified; message remains indexed'
              : state === 'ALREADY_IN_TRASH'
                ? 'Already in Trash'
                : `Moved to ${trashFolder}`
      audit.run(
        action,
        target.messageId,
        target.senderAddress,
        JSON.stringify({ folder, uid: target.uid, unread: target.unread }),
        result,
        timestamp
      )
      if (
        state === 'MISSING'
        || moved.some((item) => item.target.folder === folder && item.target.uid === target.uid)
      ) {
        removeMessage.run(folder, target.uid)
      }
    }
    refreshSenderSummaries(db, [...new Set(records.map((item) => item.target.rootDomain))])
  })
  write()
}

function refreshSenderSummaries(db: Database.Database, rootDomains: string[]): void {
  const update = db.prepare(`
    UPDATE sender_groups
    SET total_messages = (
        SELECT COUNT(*) FROM messages AS m
        WHERE m.sender_address IN (SELECT value FROM json_each(sender_groups.exact_addresses))
      ),
      unread_messages = (
        SELECT COALESCE(SUM(m.unread), 0) FROM messages AS m
        WHERE m.sender_address IN (SELECT value FROM json_each(sender_groups.exact_addresses))
      ),
      first_seen = (
        SELECT MIN(m.received_at) FROM messages AS m
        WHERE m.sender_address IN (SELECT value FROM json_each(sender_groups.exact_addresses))
      ),
      last_seen = (
        SELECT MAX(m.received_at) FROM messages AS m
        WHERE m.sender_address IN (SELECT value FROM json_each(sender_groups.exact_addresses))
      ),
      updated_at = ?
    WHERE root_domain = ?
  `)
  const timestamp = new Date().toISOString()
  for (const rootDomain of rootDomains) update.run(timestamp, rootDomain)
}

function updateGroupStatus(
  db: Database.Database,
  rootDomain: string,
  status: 'PARTIAL' | 'APPLIED'
): void {
  const nextStatus = status === 'APPLIED' && hasTrashRetentionMessages(db, rootDomain)
    ? 'QUEUED'
    : status
  db.prepare(`
    UPDATE sender_groups
    SET disposition_status = ?, updated_at = ?
    WHERE root_domain = ? AND disposition IN ('TRASH', 'BLOCK')
  `).run(nextStatus, new Date().toISOString(), rootDomain)
}

function hasTrashRetentionMessages(db: Database.Database, rootDomain: string): boolean {
  const rows = db.prepare(`
    SELECT messages.received_at, sender_groups.trash_retention_weeks
    FROM sender_groups
    JOIN json_each(sender_groups.exact_addresses) AS address
    JOIN messages ON messages.sender_address = address.value
    WHERE sender_groups.root_domain = ?
      AND sender_groups.disposition = 'TRASH'
      AND COALESCE(messages.sensitive_terms, '') = ''
  `).all(rootDomain) as Array<{
    received_at: string | null
    trash_retention_weeks: number
  }>
  const now = Date.now()
  return rows.some((row) =>
    !isPastTrashRetention(row.received_at, row.trash_retention_weeks, now)
  )
}

function isTargetStillQueued(db: Database.Database, target: IndexedTarget): boolean {
  const row = db.prepare(`
    SELECT 1 AS queued
    FROM sender_groups
    WHERE root_domain = ?
      AND disposition = ?
      AND disposition_status IN ('QUEUED', 'PARTIAL')
  `).get(target.rootDomain, target.disposition) as { queued: number } | undefined
  return row !== undefined
}

function splitTerms(value: string): string[] {
  return [...new Set(value.split(',').map((term) => term.trim()).filter(Boolean))]
}

function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function sum(
  groups: ActionPreflightGroup[],
  key: keyof Pick<
    ActionPreflightGroup,
    | 'readyMessageCount'
    | 'protectedMessageCount'
    | 'unreadableMessageCount'
    | 'missingMessageCount'
    | 'alreadyInTrashCount'
  >
): number {
  return groups.reduce((count, group) => count + group[key], 0)
}

function emptyResult(): ActionExecutionResult {
  return {
    cancelled: false,
    movedMessageCount: 0,
    protectedMessageCount: 0,
    unreadableMessageCount: 0,
    missingMessageCount: 0,
    alreadyInTrashCount: 0,
    trashFolder: null
  }
}

