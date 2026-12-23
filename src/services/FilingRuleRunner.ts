import { ImapFlow, type FetchMessageObject, type FetchQueryObject } from 'imapflow'
import type Database from 'better-sqlite3'
import { matchesFilingRuleFilters } from '../domain/FilingRuleMatcher'
import type { FilingRule } from '../domain/FilingRule'
import { EmailBodyDistiller } from '../domain/EmailBodyDistiller'
import { maxMessageSourceBytes } from '../domain/MessageContentAnalyzer'
import { serializeReceivedAt } from './ImapAnalyzer'
import {
  collectFilingRuleMatches,
  resolveFilingDestinationFolder,
  type FilingRuleMatch
} from './FilingRulePreview'
import {
  createImapFolderPath,
  getImapFolderPathsToCreate,
  isImapFolderNoSelect,
  type FolderImapClient,
  type FolderImapClientFactory
} from './ImapFolderManager'
import type { ImapFolderInfo } from './ImapFolderResolver'
import type { AccountConfig, AccountCredentials } from '../types/Account'

interface FilingRuleRunDestination {
  folder: string
  messageCount: number
  exists: boolean
  foldersToCreate: string[]
}

export interface FilingRuleRunSummary {
  ruleId: number
  ruleName: string
  indexedMatchCount: number
  matchedCount: number
  destinations: FilingRuleRunDestination[]
  foldersToCreate: string[]
  undatedCount: number
  missingMessageCount: number
  unverifiedMessageCount: number
  noLongerMatchingCount: number
  alreadyAtDestinationCount: number
  readyToMoveCount: number
}

export interface FilingRuleRunResult extends FilingRuleRunSummary {
  mode: 'preview' | 'executed'
  cancelled: boolean
  movedMessageCount: number
  skippedAfterConfirmationCount: number
}

interface RunOptions {
  execute?: boolean
  confirm?: (summary: FilingRuleRunSummary) => Promise<boolean>
}

interface InspectionResult {
  matches: FilingRuleMatch[]
  missingMessageCount: number
  unverifiedMessageCount: number
  noLongerMatchingCount: number
}

interface IndexedUidValidity {
  uidvalidity: number | null
}

const ruleFetchQuery: FetchQueryObject = {
  uid: true,
  envelope: true,
  internalDate: true
}
const uidOnlyQuery: FetchQueryObject = { uid: true }
const uidBatchSize = 200

export class FilingRuleRunner {
  constructor(
    private readonly clientFactory: FolderImapClientFactory = createClient,
    private readonly now: () => number = Date.now
  ) {}

  async run(
    account: AccountConfig,
    credentials: AccountCredentials,
    db: Database.Database,
    rule: FilingRule,
    options: RunOptions = {}
  ): Promise<FilingRuleRunResult> {
    if (options.execute && !options.confirm) {
      throw new Error('Executing a filing rule requires a confirmation callback')
    }

    const now = this.now()
    const indexedMatches = collectFilingRuleMatches(
      db,
      rule.filters,
      rule.destinationTemplate,
      now
    )
    if (indexedMatches.length === 0) {
      return {
        ...makeSummary(rule, 0, [], [], 0, 0, 0),
        mode: options.execute ? 'executed' : 'preview',
        cancelled: false,
        movedMessageCount: 0,
        skippedAfterConfirmationCount: 0
      }
    }

    const client = this.clientFactory(account, credentials)
    let connected = false
    let operationFailure: unknown
    let movedMessageCount = 0
    const createdFolderPaths: string[] = []
    try {
      try {
        await client.connect()
        connected = true
      } catch (error) {
        throw new Error(
          `Could not connect to IMAP server "${account.host}:${account.port}": ${formatError(error)}`
        )
      }
      let folders = await client.list()

      if (!options.execute) {
        const summary = makeSummary(
          rule,
          indexedMatches.length,
          indexedMatches,
          folders,
          0,
          0,
          0,
          account
        )
        return {
          ...summary,
          mode: 'preview',
          cancelled: false,
          movedMessageCount: 0,
          skippedAfterConfirmationCount: 0
        }
      }

      const preflight = await inspectMatches(
        client,
        db,
        folders,
        indexedMatches,
        rule,
        now
      )
      const summary = makeSummary(
        rule,
        indexedMatches.length,
        preflight.matches,
        folders,
        preflight.missingMessageCount,
        preflight.unverifiedMessageCount,
        preflight.noLongerMatchingCount,
        account
      )

      if (summary.readyToMoveCount === 0) {
        return {
          ...summary,
          mode: 'executed',
          cancelled: false,
          movedMessageCount: 0,
          skippedAfterConfirmationCount: 0
        }
      }
      if (!await options.confirm?.(summary)) {
        return {
          ...summary,
          mode: 'executed',
          cancelled: true,
          movedMessageCount: 0,
          skippedAfterConfirmationCount: 0
        }
      }

      const readyTargets = preflight.matches.filter(
        (match) => match.destinationFolder !== null && match.folder !== match.destinationFolder
      )
      const rechecked = await inspectMatches(
        client,
        db,
        folders,
        readyTargets,
        rule,
        now
      )
      const initialDestinations = new Map(
        readyTargets.map((match) => [getMatchKey(match), match.destinationFolder])
      )
      const safeTargets = rechecked.matches.filter((match) =>
        match.destinationFolder !== null
        && match.folder !== match.destinationFolder
        && initialDestinations.get(getMatchKey(match)) === match.destinationFolder
      )
      const safeKeys = new Set(safeTargets.map(getMatchKey))
      const skippedAfterConfirmationCount = readyTargets.length - safeKeys.size
      if (safeTargets.length === 0) {
        return {
          ...summary,
          mode: 'executed',
          cancelled: false,
          movedMessageCount: 0,
          skippedAfterConfirmationCount
        }
      }

      const targetFolders = [...new Set(safeTargets.map((match) => match.destinationFolder!))]
      for (const target of targetFolders) {
        const before = await client.list()
        const initiallyExisting = new Set(before.map((folder) => folder.path))
        const expectedNewFolders = getImapFolderPathsToCreate(account, target, before)
        try {
          await createImapFolderPath(client, account, target)
        } catch (error) {
          try {
            const afterFailure = await client.list()
            createdFolderPaths.push(...expectedNewFolders.filter(
              (path) => !initiallyExisting.has(path)
                && afterFailure.some((folder) => folder.path === path)
            ))
          } catch (verificationError) {
            throw new Error(
              `${formatError(error)}; could not verify partial destination-folder creation: `
              + formatError(verificationError)
            )
          }
          throw error
        }
        const after = await client.list()
        const newlyCreated = expectedNewFolders.filter((path) => !initiallyExisting.has(path))
        createdFolderPaths.push(...newlyCreated)
        if (!after.some((folder) => folder.path === target && !isImapFolderNoSelect(folder))) {
          throw new Error(`Could not verify destination folder "${target}" before moving messages`)
        }
        folders = after
      }

      const destinations = groupByDestination(safeTargets)

      for (const [sourceFolder, targetGroups] of groupBySource(destinations)) {
        const lock = await client.getMailboxLock(sourceFolder)
        try {
          const sourceUidValidity = assertUidValidity(db, client, sourceFolder)
          const allTargets = [...targetGroups.values()].flat()
          const currentMessages = await fetchByUid(
            client,
            allTargets.map((match) => match.uid),
            getRuleFetchQuery(rule)
          )
          for (const [destination, targets] of targetGroups) {
            const bodyDistiller = new EmailBodyDistiller()
            const currentBatch: FilingRuleMatch[] = []
            for (const target of targets) {
              const message = currentMessages.get(target.uid)
              if (!message) continue
              const sender = message.envelope?.from?.[0]?.address?.trim()
              if (!sender) continue
              const receivedAt = serializeReceivedAt(
                message.envelope?.date,
                message.uid,
                message.internalDate
              )
              const bodyText = await getDistilledBodyText(message, rule, bodyDistiller)
              if (matchesFilingRuleFilters(
                rule.filters,
                {
                  senderAddress: sender,
                  subject: message.envelope?.subject ?? '',
                  receivedAt,
                  bodyText
                },
                now
              ) && resolveFilingDestinationFolder(rule.destinationTemplate, receivedAt) === destination) {
                currentBatch.push(target)
              }
            }
            if (currentBatch.length !== targets.length) {
              throw new Error(
                `Messages in "${sourceFolder}" changed after revalidation; `
                + 'no messages in this batch were moved'
              )
            }

            for (let offset = 0; offset < currentBatch.length; offset += uidBatchSize) {
              const batch = currentBatch.slice(offset, offset + uidBatchSize)
              const response = await client.messageMove(
                batch.map((match) => match.uid),
                destination,
                { uid: true }
              )
              if (!response) {
                throw new Error(`IMAP server refused to move messages from "${sourceFolder}" to "${destination}"`)
              }
              const stillPresent = await fetchByUid(
                client,
                batch.map((match) => match.uid),
                uidOnlyQuery
              )
              const movedInBatch = batch.filter((match) => !stillPresent.has(match.uid))
              movedMessageCount += movedInBatch.length
              const recordMoved = db.prepare(`
                INSERT OR REPLACE INTO filing_rule_moves (
                  source_folder, source_uid, source_uidvalidity,
                  destination_folder, rule_id, moved_at
                ) VALUES (?, ?, ?, ?, ?, ?)
              `)
              const persistMoves = db.transaction(() => {
                for (const match of movedInBatch) {
                  recordMoved.run(
                    sourceFolder,
                    match.uid,
                    sourceUidValidity,
                    destination,
                    rule.id,
                    new Date(now).toISOString()
                  )
                }
              })
              persistMoves()
              if (movedInBatch.length !== batch.length) {
                throw new Error(
                  `IMAP move to "${destination}" could not be verified for every message`
                )
              }
            }
          }
        } finally {
          lock.release()
        }
      }

      return {
        ...summary,
        mode: 'executed',
        cancelled: false,
        movedMessageCount,
        skippedAfterConfirmationCount
      }
    } catch (error) {
      const message = formatError(error)
      const executionError = movedMessageCount > 0
        ? new Error(
            `Rule execution stopped after moving ${movedMessageCount} message(s). `
            + `Verify the destination folders and mailbox before retrying. ${message}`
          )
        : createdFolderPaths.length > 0
          ? new Error(
              `Rule execution stopped after creating destination folder(s): `
              + `${[...new Set(createdFolderPaths)].map((path) => JSON.stringify(path)).join(', ')}. `
              + `No message moves were verified. ${message}`
            )
          : error
      operationFailure = executionError
      throw executionError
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

async function inspectMatches(
  client: FolderImapClient,
  db: Database.Database,
  folders: ImapFolderInfo[],
  candidates: FilingRuleMatch[],
  rule: FilingRule,
  now: number
): Promise<InspectionResult> {
  const result: InspectionResult = {
    matches: [],
    missingMessageCount: 0,
    unverifiedMessageCount: 0,
    noLongerMatchingCount: 0
  }
  const bodyDistiller = new EmailBodyDistiller()
  for (const [sourceFolder, targets] of groupBySourceCandidates(candidates)) {
    const listedFolder = folders.find((folder) => folder.path === sourceFolder)
    if (!listedFolder) {
      result.missingMessageCount += targets.length
      continue
    }
    if (isImapFolderNoSelect(listedFolder)) {
      throw new Error(`Cannot execute the rule because source "${sourceFolder}" is not selectable`)
    }

    const lock = await client.getMailboxLock(sourceFolder)
    try {
      assertUidValidity(db, client, sourceFolder)
      const messages = await fetchByUid(
        client,
        targets.map((target) => target.uid),
        getRuleFetchQuery(rule)
      )
      for (const target of targets) {
        const message = messages.get(target.uid)
        if (!message) {
          result.missingMessageCount += 1
          continue
        }
        const senderAddress = message.envelope?.from?.[0]?.address?.trim()
        if (!senderAddress) {
          result.unverifiedMessageCount += 1
          continue
        }
        const receivedAt = serializeReceivedAt(
          message.envelope?.date,
          message.uid,
          message.internalDate
        )
        const subject = message.envelope?.subject ?? ''
        const bodyText = await getDistilledBodyText(message, rule, bodyDistiller)
        if (!matchesFilingRuleFilters(
          rule.filters,
          { senderAddress, subject, receivedAt, bodyText },
          now
        )) {
          result.noLongerMatchingCount += 1
          continue
        }
        result.matches.push({
          ...target,
          senderAddress,
          subject,
          receivedAt,
          destinationFolder: resolveFilingDestinationFolder(
            rule.destinationTemplate,
            receivedAt
          )
        })
      }
    } finally {
      lock.release()
    }
  }
  return result
}

function getRuleFetchQuery(rule: FilingRule): FetchQueryObject {
  return rule.filters.some((filter) => filter.field === 'body')
    ? { ...ruleFetchQuery, source: { maxLength: maxMessageSourceBytes } }
    : ruleFetchQuery
}

async function getDistilledBodyText(
  message: FetchMessageObject,
  rule: FilingRule,
  distiller: EmailBodyDistiller
): Promise<string | undefined> {
  if (!rule.filters.some((filter) => filter.field === 'body') || !message.source) {
    return undefined
  }
  return (await distiller.distill(message.source)).visibleContent.text
}

function makeSummary(
  rule: FilingRule,
  indexedMatchCount: number,
  matches: FilingRuleMatch[],
  folders: ImapFolderInfo[],
  missingMessageCount: number,
  unverifiedMessageCount: number,
  noLongerMatchingCount: number,
  account?: AccountConfig
): FilingRuleRunSummary {
  const destinationCounts = new Map<string, number>()
  let undatedCount = 0
  let alreadyAtDestinationCount = 0
  let readyToMoveCount = 0
  for (const match of matches) {
    if (!match.destinationFolder) {
      undatedCount += 1
      continue
    }
    destinationCounts.set(
      match.destinationFolder,
      (destinationCounts.get(match.destinationFolder) ?? 0) + 1
    )
    if (match.folder === match.destinationFolder) alreadyAtDestinationCount += 1
    else readyToMoveCount += 1
  }

  const destinations = [...destinationCounts].map(([folder, messageCount]) => {
    const foldersToCreate = account
      ? getImapFolderPathsToCreate(account, folder, folders)
      : []
    return {
      folder,
      messageCount,
      exists: folders.some((item) => item.path === folder && !isImapFolderNoSelect(item)),
      foldersToCreate
    }
  })
  return {
    ruleId: rule.id,
    ruleName: rule.name,
    indexedMatchCount,
    matchedCount: matches.length,
    destinations,
    foldersToCreate: [...new Set(destinations.flatMap((item) => item.foldersToCreate))],
    undatedCount,
    missingMessageCount,
    unverifiedMessageCount,
    noLongerMatchingCount,
    alreadyAtDestinationCount,
    readyToMoveCount
  }
}

function groupBySourceCandidates(
  candidates: FilingRuleMatch[]
): Map<string, FilingRuleMatch[]> {
  const groups = new Map<string, FilingRuleMatch[]>()
  for (const candidate of candidates) {
    const group = groups.get(candidate.folder) ?? []
    group.push(candidate)
    groups.set(candidate.folder, group)
  }
  return groups
}

function groupBySource(
  destinations: Map<string, FilingRuleMatch[]>
): Map<string, Map<string, FilingRuleMatch[]>> {
  const groups = new Map<string, Map<string, FilingRuleMatch[]>>()
  for (const [destination, matches] of destinations) {
    for (const match of matches) {
      const destinationsForSource = groups.get(match.folder) ?? new Map()
      const group = destinationsForSource.get(destination) ?? []
      group.push(match)
      destinationsForSource.set(destination, group)
      groups.set(match.folder, destinationsForSource)
    }
  }
  return groups
}

function groupByDestination(matches: FilingRuleMatch[]): Map<string, FilingRuleMatch[]> {
  const groups = new Map<string, FilingRuleMatch[]>()
  for (const match of matches) {
    if (!match.destinationFolder) continue
    const group = groups.get(match.destinationFolder) ?? []
    group.push(match)
    groups.set(match.destinationFolder, group)
  }
  return groups
}

function getMatchKey(match: Pick<FilingRuleMatch, 'folder' | 'uid'>): string {
  return `${match.folder}\u0000${match.uid}`
}

async function fetchByUid(
  client: FolderImapClient,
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

function assertUidValidity(
  db: Database.Database,
  client: FolderImapClient,
  folder: string
): number {
  const mailbox = client.mailbox
  const liveUidValidity = !mailbox || mailbox.uidValidity == null
    ? null
    : Number(mailbox.uidValidity)
  const state = db.prepare(
    'SELECT uidvalidity FROM sync_state WHERE folder = ?'
  ).get(folder) as IndexedUidValidity | undefined
  if (state?.uidvalidity == null || liveUidValidity === null) {
    throw new Error(
      `Cannot safely execute on "${folder}" because UIDVALIDITY is unavailable locally or from IMAP. `
      + `Analyze this folder again before retrying.`
    )
  }
  if (state.uidvalidity !== liveUidValidity) {
    throw new Error(
      `UIDVALIDITY changed for "${folder}" (indexed ${state.uidvalidity}, live ${liveUidValidity}). `
      + `No messages in this folder were moved; re-analyze it with --folder "${folder}" --reprocess.`
    )
  }
  return liveUidValidity
}

function createClient(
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

function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
