#!/usr/bin/env node

import { Command, Option } from 'commander'
import Database from 'better-sqlite3'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { createInterface } from 'node:readline/promises'
import { AccountStore } from '../services/AccountStore'
import { collectActionPreview } from '../services/ActionPreview'
import {
  collectClassificationFeedback,
  formatClassificationFeedback
} from '../services/ClassificationFeedback'
import {
  formatActionExecutionResult,
  formatActionPreflight,
  formatActionPreview
} from '../services/ActionOutputFormatter'
import { ImapAnalyzer } from '../services/ImapAnalyzer'
import { ImapActionExecutor } from '../services/ImapActionExecutor'
import { ImapFolderManager } from '../services/ImapFolderManager'
import { FilingRuleRepository } from '../services/FilingRuleRepository'
import {
  FilingRuleRunner,
  type FilingRuleRunSummary
} from '../services/FilingRuleRunner'
import { SimpleTable } from '../lib/simple-table'
import { defaultImapHost, inferProvider } from '../services/ImapProviderDefaults'
import {
  buildEmailTriageRequest,
  type EmailTriageRequest,
  parseMessageUids
} from '../services/SkillRequestBuilder'
import {
  assertEmailTriageRequest,
  executeEmailTriage
} from '../services/EmailTriageExecution'
import { loadEmailTriageSkill } from '../services/EmailTriageSkill'
import { CopilotTriageProvider } from '../services/CopilotTriageProvider'
import { writeEmailTriageResult } from '../services/EmailTriageResultWriter'
import type { AccountConfig, AccountCredentials } from '../types/Account'

const program = new Command()
const store = new AccountStore(
  process.env.MAIL_STOP_PROJECTS_DIR
    ? requireAbsolute(process.env.MAIL_STOP_PROJECTS_DIR)
    : undefined
)

program
  .name('mail-stop')
  .description('Safely index and clean isolated email inboxes')
  .version('0.1.0')

const skill = program.command('skill').description('Inspect local AI skills and prepare requests')

skill
  .command('list')
  .description('List skills available under ai-skill/')
  .action(() => {
    const skills = discoverSkills()
    if (skills.length === 0) {
      console.log('No local skills found under ai-skill/.')
      return
    }
    for (const item of skills) {
      console.log(formatSkillDescription(item, process.stdout.columns ?? 80))
      console.log()
    }
  })

skill
  .command('prepare')
  .description('Print a schema-versioned request for selected indexed messages')
  .argument('<account>', 'account project name')
  .requiredOption('--messages <uids>', 'comma-separated message UIDs from one folder')
  .option('--folder <path>', 'indexed folder containing the messages', 'INBOX')
  .action((
    name: string,
    options: { messages: string; folder: string }
  ) => {
    store.get(name)
    const triageSkill = loadTriageSkill()

    const databasePath = store.projectPath(name, 'inbox.sqlite')
    if (!existsSync(databasePath)) {
      throw new Error(`No local email index for "${name}"; run analyze first`)
    }
    const db = new Database(databasePath, { readonly: true, fileMustExist: true })
    try {
      const request = buildEmailTriageRequest(db, {
        accountName: name,
        folder: options.folder,
        uids: parseMessageUids(options.messages),
        enabledTags: triageSkill.enabledTags
      })
      assertEmailTriageRequest(request, triageSkill.requestSchema)
      console.log(JSON.stringify(request, null, 2))
    } finally {
      db.close()
    }
  })

skill
  .command('run')
  .description('Analyze selected indexed messages using an AI provider')
  .argument('<account>', 'account project name')
  .requiredOption('--messages <uids>', 'comma-separated message UIDs from one folder')
  .option('--folder <path>', 'indexed folder containing the messages', 'INBOX')
  .addOption(
    new Option('--provider <provider>', 'AI provider')
      .choices(['copilot'])
      .default('copilot')
  )
  .option('--model <model>', 'Copilot model ID')
  .option('--output <directory>', 'write a JSON result file to this directory')
  .action(async (
    name: string,
    options: {
      messages: string
      folder: string
      provider: 'copilot'
      model?: string
      output?: string
    }
  ) => {
    store.get(name)
    const triageSkill = loadTriageSkill()
    const databasePath = store.projectPath(name, 'inbox.sqlite')
    if (!existsSync(databasePath)) {
      throw new Error(`No local email index for "${name}"; run analyze first`)
    }

    const db = new Database(databasePath, { readonly: true, fileMustExist: true })
    let request: EmailTriageRequest
    try {
      request = buildEmailTriageRequest(db, {
        accountName: name,
        folder: options.folder,
        uids: parseMessageUids(options.messages),
        enabledTags: triageSkill.enabledTags
      })
      assertEmailTriageRequest(request, triageSkill.requestSchema)
    } finally {
      db.close()
    }

    if (!await confirmCopilotDataTransfer(request.messages.length)) return

    const result = await executeEmailTriage(
      new CopilotTriageProvider(),
      triageSkill,
      request,
      options.model
    )
    const outputPath = options.output
      ? writeEmailTriageResult(options.output, result)
      : null
    console.log(JSON.stringify(result, null, 2))
    if (outputPath) console.error(`Saved result to ${outputPath}`)
  })

const account = program.command('account').description('Manage inbox account projects')

account
  .command('add')
  .argument('<name>', 'unique project name')
  .requiredOption('--email <address>', 'account email address')
  .addOption(
    new Option('--provider <provider>', 'mail provider')
      .choices(['gmail', 'aol', 'imap'])
  )
  .option('--host <host>', 'IMAP hostname')
  .option('--port <port>', 'IMAP port', Number.parseInt)
  .option('--secure', 'use implicit TLS')
  .action((name: string, options: Record<string, unknown>) => {
    const email = options.email as string
    const provider = (options.provider as AccountConfig['provider'] | undefined) ?? inferProvider(email)
    const host = typeof options.host === 'string'
      ? options.host
      : defaultImapHost(provider) ?? ''
    const port = typeof options.port === 'number'
      ? options.port
      : 993
    const secure = options.secure !== false

    if (!host) throw new Error('--host is required for provider "imap"')

    const created = store.add({
      name,
      email,
      provider,
      host,
      port,
      secure,
      authType: 'password'
    })
    console.log(`Added account "${created.name}"`)
    store.initializeDatabase(created.name)
    console.log(store.projectPath(created.name))
  })

account.command('list').description('List configured accounts').action(() => {
  const configs = store.list()
  if (configs.length === 0) {
    console.log('No accounts configured.')
    return
  }
  for (const config of configs) {
    console.log(`${config.name}\t${config.email}\t${config.host}:${config.port}`)
  }
})

account
  .command('update')
  .argument('<name>', 'account project name')
  .option('--email <address>', 'account email address')
  .option('--provider <provider>', 'mail provider')
  .option('--host <host>', 'IMAP hostname')
  .option('--port <port>', 'IMAP port', Number.parseInt)
  .option('--secure <boolean>', 'use implicit TLS', parseBoolean)
  .action((name: string, options: Record<string, unknown>) => {
    const provider = options.provider as AccountConfig['provider'] | undefined
    if (provider && !['gmail', 'aol', 'imap'].includes(provider)) {
      throw new Error('--provider must be gmail, aol, or imap')
    }
    const updated = store.update(name, {
      ...(typeof options.email === 'string' ? { email: options.email } : {}),
      ...(provider ? { provider } : {}),
      ...(typeof options.host === 'string' ? { host: options.host } : {}),
      ...(typeof options.port === 'number' ? { port: options.port } : {}),
      ...(typeof options.secure === 'boolean' ? { secure: options.secure } : {})
    })
    console.log(`Updated account "${updated.name}"`)
  })

account
  .command('remove')
  .argument('<name>', 'account project name')
  .option('--force', 'confirm account folder deletion')
  .action((name: string, options: { force?: boolean }) => {
    if (!options.force) throw new Error('Refusing to remove an account; repeat with --force')
    store.remove(name)
    console.log(`Removed account "${name}"`)
  })

program
  .command('reset-email')
  .description('Clear a local email index for a fresh scan; does not change the mailbox')
  .argument('<name>', 'account project name')
  .option('--force', 'confirm intent to reset local email data')
  .action(async (name: string, options: { force?: boolean }) => {
    if (!options.force) {
      throw new Error('Refusing to reset local email data; repeat with --force')
    }
    const config = store.get(name)
    if (!process.stdin.isTTY || !process.stdout.isTTY) {
      throw new Error('Local email reset requires an interactive terminal for typed confirmation')
    }

    console.log(`This clears indexed messages, sender groups, sync checkpoints, and sent-contact evidence for "${name}".`)
    console.log('Manual tags and dispositions will be removed. Account settings, credentials, and audit history are preserved.')
    console.log('This command only clears local data; it does not connect to or change the mailbox.')
    console.log('Stop any running analyze or reprocess command for this account before continuing.')

    const readline = createInterface({ input: process.stdin, output: process.stdout })
    let answer: string
    try {
      answer = await readline.question(`Type "${config.name}" to continue: `)
    } finally {
      readline.close()
    }
    if (answer !== config.name) {
      console.log('Reset cancelled.')
      return
    }

    store.resetEmailIndex(config.name)
    console.log(`Cleared local email index for "${config.name}".`)
  })

const credentials = program.command('credentials').description('Manage account credentials')

credentials
  .command('set')
  .argument('<name>', 'account project name')
  .requiredOption('--username <username>', 'IMAP username')
  .option('--password <password>', 'IMAP app password')
  .option('--password-env <name>', 'name of an environment variable containing the password')
  .action((name: string, options: Record<string, unknown>) => {
    let password = typeof options.password === 'string' ? options.password : ''
    if (typeof options.passwordEnv === 'string') {
      password = process.env[options.passwordEnv] ?? ''
      if (!password) throw new Error(`Environment variable ${options.passwordEnv} is not set`)
    }
    if (!password) throw new Error('Provide --password or --password-env')

    const credentials: AccountCredentials = {
      username: options.username as string,
      password,
      authType: 'password'
    }
    store.setCredentials(name, credentials)
    console.log(`Updated credentials for "${name}"`)
  })

credentials.command('status').argument('<name>').action((name: string) => {
  const accountConfig = store.get(name)
  const credentials = store.getCredentials(name)

  console.log(`Account: ${accountConfig.name}`)
  console.log(`Email: ${accountConfig.email}`)
  console.log(`Provider: ${accountConfig.provider}`)
  console.log(`IMAP server: ${accountConfig.host}:${accountConfig.port}`)
  console.log(`TLS: ${accountConfig.secure ? 'enabled' : 'disabled'}`)
  console.log(`Username: ${credentials.username}`)
  console.log(`Authentication: ${credentials.authType}`)
  console.log(`Secret stored: ${credentials.password ? 'yes' : 'no'}`)
})

program
  .command('execute')
  .description('Preview queued actions, or explicitly move eligible indexed mail to Trash')
  .argument('<name>', 'account project name')
  .option('--execute', 'connect to IMAP and perform supported live actions')
  .option('--trash-folder <folder>', 'exact IMAP Trash path when autodetection is ambiguous or unavailable')
  .action(async (
    name: string,
    options: { execute?: boolean; trashFolder?: string }
  ) => {
    const config = store.get(name)
    store.initializeDatabase(name)
    const db = store.openDatabase(name)
    try {
      const preview = collectActionPreview(db)
      console.log(formatActionPreview(config.name, preview))
      if (!options.execute) {
        return
      }
      if (!process.stdin.isTTY || !process.stdout.isTTY) {
        throw new Error('Live execution requires an interactive terminal for typed confirmation')
      }

      const credentials = store.getCredentials(name)
      const result = await new ImapActionExecutor().execute(
        config,
        credentials,
        db,
        async (preflight) => {
          console.log(formatActionPreflight(preflight))
          const readline = createInterface({ input: process.stdin, output: process.stdout })
          try {
            const answer = await readline.question('> ')
            return answer === 'EXECUTE'
          } finally {
            readline.close()
          }
        },
        options.trashFolder
      )

      console.log(formatActionExecutionResult(result))
    } finally {
      db.close()
    }
  })

const folder = program.command('folder').description('Inspect and manage live IMAP folders')

folder
  .command('status')
  .argument('<name>', 'account project name')
  .argument('<folder-path>', 'exact folder path reported by the IMAP server')
  .option('--senders', 'scan messages and report counts by sender')
  .action(async (
    name: string,
    folderPath: string,
    options: { senders?: boolean }
  ) => {
    const config = store.get(name)
    const credentials = store.getCredentials(name)
    const status = await new ImapFolderManager().status(
      config,
      credentials,
      folderPath,
      options.senders
    )
    if (!status.found) {
      console.log(`Folder "${folderPath}": not found`)
      return
    }
    if (status.selectable === false) {
      console.log(`Folder "${folderPath}": found, but it is a non-selectable hierarchy node`)
      return
    }

    console.log(`Folder "${status.path}": found`)
    console.log(`Messages: ${status.messageCount}`)
    if (status.senders) {
      console.log('Sender counts (live message headers):')
      if (status.senders.length === 0) {
        console.log('  No messages found.')
      } else {
        for (const sender of status.senders) {
          console.log(`  ${sender.sender}\t${sender.messageCount}`)
        }
      }
    }
  })

folder
  .command('create')
  .argument('<name>', 'account project name')
  .argument('<folder-path>', 'exact folder path to create')
  .action(async (name: string, folderPath: string) => {
    const config = store.get(name)
    const credentials = store.getCredentials(name)
    const result = await new ImapFolderManager().create(config, credentials, folderPath)
    console.log(result.created
      ? `Created IMAP folder "${result.path}".`
      : `IMAP folder "${result.path}" already exists.`)
  })

folder
  .command('remove')
  .argument('<name>', 'account project name')
  .argument('<folder-path>', 'exact folder path to remove')
  .option(
    '--move-contents-to-trash',
    'move every message to the server-detected Trash folder before removal'
  )
  .option('--trash-folder <folder>', 'exact IMAP Trash path if autodetection is ambiguous')
  .action(async (
    name: string,
    folderPath: string,
    options: { moveContentsToTrash?: boolean; trashFolder?: string }
  ) => {
    const config = store.get(name)
    const credentials = store.getCredentials(name)
    const result = await new ImapFolderManager().remove(
      config,
      credentials,
      folderPath,
      {
        moveContentsToTrash: options.moveContentsToTrash,
        trashFolder: options.trashFolder,
        confirm: async ({ path, messageCount, trashFolder }) => {
          if (!process.stdin.isTTY || !process.stdout.isTTY) {
            throw new Error('Folder removal requires an interactive terminal for typed confirmation')
          }
          if (messageCount > 0) {
            console.log(`This will move ${messageCount} message(s) from "${path}" to "${trashFolder}".`)
          } else {
            console.log(`This will remove the empty folder "${path}".`)
          }
          const readline = createInterface({ input: process.stdin, output: process.stdout })
          try {
            const answer = await readline.question(`Type "${path}" to confirm: `)
            return answer === path
          } finally {
            readline.close()
          }
        }
      }
    )
    if (result.cancelled) {
      console.log('Folder removal cancelled.')
      return
    }
    console.log(result.movedMessageCount > 0
      ? `Removed IMAP folder "${result.path}" after moving ${result.movedMessageCount} message(s) to Trash.`
      : `Removed empty IMAP folder "${result.path}".`)
  })

const filingRule = program.command('filing-rule').description('List and run saved filing rules')

filingRule
  .command('list')
  .argument('<name>', 'account project name')
  .action((name: string) => {
    store.initializeDatabase(name)
    const db = store.openDatabase(name)
    try {
      const rules = new FilingRuleRepository(db).list()
      if (rules.length === 0) {
        console.log(`No filing rules are saved for "${name}".`)
        return
      }
      const table = new SimpleTable({
        fields: ['ID', 'NAME', 'DESTINATION', 'CONDITIONS'],
        align: { ID: 'RIGHT', CONDITIONS: 'RIGHT' },
        rows: rules.map((rule) => ({
          ID: rule.id,
          NAME: rule.name,
          DESTINATION: rule.destinationTemplate,
          CONDITIONS: rule.filters.length
        }))
      })
      console.log(table.toString())
    } finally {
      db.close()
    }
  })

filingRule
  .command('run')
  .argument('<name>', 'account project name')
  .argument('<rule-id>', 'numeric ID shown by filing-rule list')
  .option('--execute', 'create destination folders and move matching messages')
  .action(async (
    name: string,
    ruleIdArgument: string,
    options: { execute?: boolean }
  ) => {
    const ruleId = Number(ruleIdArgument)
    if (!/^\d+$/.test(ruleIdArgument) || !Number.isSafeInteger(ruleId) || ruleId < 1) {
      throw new Error('<rule-id> must be a positive numeric ID')
    }
    if (
      options.execute
      && (!process.stdin.isTTY || !process.stdout.isTTY)
    ) {
      throw new Error('Rule execution requires an interactive terminal for typed confirmation')
    }

    const config = store.get(name)
    const credentials = store.getCredentials(name)
    store.initializeDatabase(name)
    const db = store.openDatabase(name)
    try {
      const rule = new FilingRuleRepository(db).getById(ruleId)
      if (!rule) throw new Error(`Filing rule ${ruleId} was not found for "${name}"`)

      let preflightDisplayed = false
      const result = await new FilingRuleRunner().run(
        config,
        credentials,
        db,
        rule,
        {
          execute: options.execute,
          confirm: options.execute
            ? async (summary) => {
                printFilingRuleRunSummary(summary, 'Execution preflight')
                preflightDisplayed = true
                const readline = createInterface({ input: process.stdin, output: process.stdout })
                try {
                  const confirmation = `EXECUTE ${rule.id}`
                  const answer = await readline.question(`Type "${confirmation}" to continue: `)
                  return answer === confirmation
                } finally {
                  readline.close()
                }
              }
            : undefined
        }
      )

      if (!options.execute || !preflightDisplayed) {
        printFilingRuleRunSummary(
          result,
          options.execute ? 'Execution result' : 'Read-only preview'
        )
      }
      if (result.cancelled) {
        console.log('Execution cancelled; no folders were created and no messages were moved.')
      } else if (options.execute) {
        console.log(`Moved: ${result.movedMessageCount} message(s)`)
        if (result.skippedAfterConfirmationCount > 0) {
          console.log(`Skipped after confirmation: ${result.skippedAfterConfirmationCount} message(s) changed`)
        }
      } else {
        console.log('No mailbox changes were made. Add --execute to apply this rule.')
      }
    } finally {
      db.close()
    }
  })

program
  .command('analyze')
  .argument('<name>', 'account project name')
  .option('--folder <folder>', 'IMAP folder path to scan (default: INBOX; --sent-mail auto-detects)')
  .option(
    '--limit <count>',
    'maximum number of messages to scan (default: all remaining)',
    Number.parseInt
  )
  .option('--sent-mail', 'treat this folder as Sent Mail for safe-correspondent evidence')
  .option(
    '--reprocess',
    'refetch the entire IMAP folder and refresh analysis of already indexed messages'
  )
  .action(async (
    name: string,
    options: { folder?: string; limit?: number; sentMail?: boolean; reprocess?: boolean }
  ) => {
    if (options.sentMail && options.folder?.toLowerCase() === 'inbox') {
      throw new Error('--sent-mail cannot use INBOX; omit --folder to auto-detect Sent or specify its IMAP path')
    }
    if (options.reprocess && options.limit) {
      throw new Error('--reprocess cannot be combined with --limit')
    }

    const config = store.get(name)
    const credentials = store.getCredentials(name)
    store.initializeDatabase(name)
    const db = store.openDatabase(name)

    try {
      const target = options.sentMail
        ? (options.folder ? `Sent folder "${options.folder}"` : 'auto-detected Sent folder')
        : (options.folder ?? 'INBOX')
      console.log(`Analyzing ${config.email} (${target}) read-only...`)
      const result = await new ImapAnalyzer().analyze(config, credentials, db, {
        folder: options.folder,
        limit: options.limit,
        sentMail: options.sentMail,
        reprocess: options.reprocess,
        onProgress: options.reprocess
          ? ({ scanned, total }) => {
              const percentage = total === 0 ? 100 : Math.floor((scanned / total) * 100)
              console.log(
                `Reprocess progress: ${scanned.toLocaleString()} / ${total.toLocaleString()} `
                + `(${percentage}%)`
              )
            }
          : undefined
      })
      if (options.sentMail) console.log(`Sent folder: ${result.folder}`)
      console.log(`Processed: ${result.processed}`)
      if (result.processed > 0) {
        console.log(`Oldest processed email (UTC): ${result.oldestReceivedAt ?? 'unavailable'}`)
        console.log(`Newest processed email (UTC): ${result.newestReceivedAt ?? 'unavailable'}`)
      }
      console.log(`Sender groups: ${result.senderGroups}`)
      console.log(`Checkpoint UID: ${result.lastUid}`)
    } finally {
      db.close()
    }
  })

program
  .command('status')
  .argument('<name>', 'account project name')
  .action(async (name: string) => {
    const config = store.get(name)
    const folders = await new ImapFolderManager().listFolders(
      config,
      store.getCredentials(name)
    )
    store.initializeDatabase(name)
    const db = store.openDatabase(name)
    try {
      const messages = db.prepare('SELECT COUNT(*) AS count FROM messages').get() as { count: number }
      const groups = db.prepare('SELECT COUNT(*) AS count FROM sender_groups').get() as { count: number }
      console.log(`${config.name}\t${config.email}\t${messages.count} messages\t${groups.count} sender groups`)
      console.log('Live IMAP folders:')
      if (folders.length === 0) {
        console.log('  (none reported)')
      } else {
        for (const folder of folders) {
          const isNoSelect = [...(folder.flags ?? [])]
            .some((flag) => flag.toLowerCase() === '\\noselect')
          const attributes = [
            ...(folder.specialUse ? [folder.specialUse] : []),
            ...(isNoSelect && folder.specialUse?.toLowerCase() !== '\\noselect'
              ? ['\\Noselect']
              : [])
          ]
          const suffix = attributes.length > 0 ? ` [${attributes.join(', ')}]` : ''
          console.log(`  ${JSON.stringify(folder.path)}${suffix}`)
        }
      }
    } finally {
      db.close()
    }
  })

program
  .command('classification-feedback')
  .description('Review local sender labels and classification clues without connecting to mail')
  .option('--account <name>', 'inspect one configured account instead of all accounts')
  .option('--verbose', 'list each manually tagged domain and its aggregate clues')
  .action((options: { account?: string; verbose?: boolean }) => {
    const accounts = options.account
      ? [store.get(options.account)]
      : store.list()
    if (accounts.length === 0) {
      console.log('No accounts configured.')
      return
    }

    for (const account of accounts) {
      const databasePath = store.projectPath(account.name, 'inbox.sqlite')
      if (!existsSync(databasePath)) {
        console.log(`${account.name}: no local indexed database.`)
        continue
      }
      const db = new Database(databasePath, { readonly: true, fileMustExist: true })
      try {
        console.log(formatClassificationFeedback(
          collectClassificationFeedback(db, account.name),
          options.verbose
        ))
      } finally {
        db.close()
      }
    }
  })

program
  .command('menu')
  .description('Print the available command menu')
  .action(() => {
    console.log(`
Mail-Stop commands
  mail-stop account add <name> --email <address> [--provider gmail|aol|imap]
  mail-stop account list
  mail-stop account update <name>
  mail-stop account remove <name> --force
  mail-stop reset-email <name> --force
  mail-stop credentials set <name> --username <address> --password-env <variable>
  mail-stop credentials status <name>
  mail-stop analyze <name> [--folder <path>] [--limit <count>] [--sent-mail] [--reprocess]
  mail-stop execute <name> [--execute] [--trash-folder <exact-path>]
  mail-stop folder status <name> <exact-path> [--senders]
  mail-stop folder create <name> <exact-path>
  mail-stop folder remove <name> <exact-path> [--move-contents-to-trash] [--trash-folder <exact-path>]
  mail-stop filing-rule list <name>
  mail-stop filing-rule run <name> <rule-id> [--execute]
  mail-stop classification-feedback [--account <name>] [--verbose]
  mail-stop status <name>

  mail-stop skill list
  mail-stop skill prepare <account> --messages <uids> [--folder <path>]
  mail-stop skill run <account> --messages <uids> [--provider copilot] [--model <id>] [--output <directory>]
  `)
  })

program.parseAsync().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error)
  console.error(`Error: ${message}`)
  process.exitCode = 1
})

function parseBoolean(value: string): boolean {
  if (!/^(true|false)$/i.test(value)) throw new Error('Expected true or false')
  return value.toLowerCase() === 'true'
}

function printFilingRuleRunSummary(
  summary: FilingRuleRunSummary,
  title: string
): void {
  console.log(`${title}: ${summary.ruleName} (ID ${summary.ruleId})`)
  console.log(`Indexed matches: ${summary.indexedMatchCount}`)
  if (summary.matchedCount !== summary.indexedMatchCount) {
    console.log(`Live rule matches: ${summary.matchedCount}`)
  } else {
    console.log(`Messages matching: ${summary.matchedCount}`)
  }
  console.log(`Ready to move: ${summary.readyToMoveCount}`)
  if (summary.alreadyAtDestinationCount > 0) {
    console.log(`Already at destination: ${summary.alreadyAtDestinationCount}`)
  }
  if (summary.undatedCount > 0) {
    console.log(`Cannot resolve date-based destination: ${summary.undatedCount}`)
  }
  if (summary.missingMessageCount > 0) {
    console.log(`No longer present in indexed source folder: ${summary.missingMessageCount}`)
  }
  if (summary.unverifiedMessageCount > 0) {
    console.log(`Could not verify sender in IMAP: ${summary.unverifiedMessageCount}`)
  }
  if (summary.noLongerMatchingCount > 0) {
    console.log(`No longer match current rule: ${summary.noLongerMatchingCount}`)
  }

  if (summary.destinations.length === 0) {
    console.log('Destination folders: none')
  } else {
    console.log('Destination folders:')
    for (const destination of summary.destinations) {
      console.log(
        `  ${JSON.stringify(destination.folder)}: ${destination.messageCount} message(s) `
        + `(${destination.exists ? 'exists' : 'would be created'})`
      )
      for (const folder of destination.foldersToCreate) {
        console.log(`    Would create: ${JSON.stringify(folder)}`)
      }
    }
  }
}

function requireAbsolute(value: string): string {
  if (!value.trim()) throw new Error('MAIL_STOP_PROJECTS_DIR cannot be empty')
  return value
}

interface LocalSkill {
  name: string
  description: string
  directory: string
}

function discoverSkills(): LocalSkill[] {
  const root = resolve(process.cwd(), 'ai-skill')
  if (!existsSync(root)) return []
  return readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .flatMap((entry) => {
      const directory = resolve(root, entry.name)
      const manifestPath = resolve(directory, 'SKILL.md')
      if (!existsSync(manifestPath)) return []
      const manifest = readFileSync(manifestPath, 'utf8')
      const name = manifest.match(/^name:\s*(.+)$/m)?.[1]?.trim()
      if (!name) return []
      const description = manifest.match(/^description:\s*(.+)$/m)?.[1]?.trim() ?? ''
      return [{ name, description, directory }]
    })
    .sort((left, right) => left.name.localeCompare(right.name))
}

function loadTriageSkill(): ReturnType<typeof loadEmailTriageSkill> {
  const triageSkill = discoverSkills().find((item) => item.name === 'email-triage')
  if (!triageSkill) {
    throw new Error('The email-triage skill was not found under ai-skill/')
  }
  return loadEmailTriageSkill(triageSkill.directory)
}

function formatSkillDescription(skill: LocalSkill, width: number): string {
  const continuationIndent = '     '
  const firstLinePrefix = `${skill.name}  -  `
  const description = skill.description.trim().replace(/\s+/g, ' ')
  const words = description ? description.split(' ') : []
  const lines: string[] = []
  let line = firstLinePrefix
  let hasWord = false
  const availableWidth = Math.max(40, Math.min(80, width))

  for (const word of words) {
    const separator = hasWord ? ' ' : ''
    if (line.length + separator.length + word.length > availableWidth && hasWord) {
      lines.push(line)
      line = `${continuationIndent}${word}`
      hasWord = true
    } else if (line.length + separator.length + word.length > availableWidth) {
      lines.push(line.trimEnd())
      line = `${continuationIndent}${word}`
      hasWord = true
    } else {
      line += `${separator}${word}`
      hasWord = true
    }
  }

  lines.push(line.trimEnd())
  return lines.join('\n')
}

async function confirmCopilotDataTransfer(messageCount: number): Promise<boolean> {
  if (!process.stdin.isTTY || !process.stderr.isTTY) {
    throw new Error(
      'Running the Copilot skill sends selected email data to GitHub Copilot and requires an interactive confirmation'
    )
  }
  const readline = createInterface({ input: process.stdin, output: process.stderr })
  try {
    console.error(`Send ${messageCount} selected email(s) to GitHub Copilot?`)
    console.error('Includes sender, subject, distilled text, links and headers; no mailbox changes.')
    const answer = await readline.question('Continue? [y/N]: ')
    if (!['y', 'yes'].includes(answer.trim().toLowerCase())) {
      console.error('Skill run cancelled; no email data was sent.')
      return false
    }
    return true
  } finally {
    readline.close()
  }
}
