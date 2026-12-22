import type { ActionPreview } from './ActionPreview'
import type { ActionPreflight, ActionExecutionResult } from './ImapActionExecutor'

export function formatActionPreview(accountName: string, preview: ActionPreview): string {
  const lines = [
    sectionHeading('MAIL-STOP / ACTION PREVIEW'),
    `Account: ${accountName}`,
    'Mode: PREVIEW ONLY - no IMAP connection or mailbox changes',
    '',
    'SUMMARY',
    `  Indexed messages: ${preview.totalIndexedMessageCount}`,
    `  Queued groups: ${preview.queuedSenderGroupCount}`,
    `  Proposed Archive: ${preview.archiveMessageCount}`,
    `  Proposed Trash: ${preview.trashMessageCount}`,
    `  Protected messages: ${preview.protectedMessageCount}`,
    `  Partially applied groups: ${preview.partiallyAppliedSenderGroupCount}`,
    `  Previously applied groups: ${preview.appliedSenderGroupCount}`,
    `  Manual block entries: ${preview.manualBlockSenderGroupCount}`,
    `  Manual unsubscribe: ${preview.manualUnsubscribeSenderGroupCount}`,
    `  Last index update: ${preview.lastIndexedAt ?? 'not recorded'}`,
    '',
    'QUEUED SENDERS'
  ]

  if (preview.groups.length === 0) {
    lines.push('  No actionable dispositions are queued.')
  } else {
    for (const group of preview.groups) {
      lines.push(
        `  ${group.displayName} (${group.rootDomain})`,
        `    ${group.disposition} / ${group.dispositionStatus}`,
        `    ${group.indexedMessageCount} indexed`
          + ` | ${group.messagesToArchive} to Archive`
          + ` | ${group.messagesToTrash} to Trash`
          + ` | ${group.protectedMessageCount} protected`
          + (group.disposition === 'TRASH'
            ? ` | ${group.retainedMessageCount} waiting/undated`
              + ` (${group.trashRetentionWeeks}-week threshold)`
            : ''),
        ...formatAddresses(group.exactAddresses)
      )
    }
  }

  lines.push(
    '',
    'NOTES',
    '  Live execution supports TRASH and BLOCK-to-TRASH only; ARCHIVE is preview-only.',
    '  Provider blocking and UNSUBSCRIBE remain manual.',
    '  Only indexed folder/UID records are considered. Re-run analyze to include newer mail.'
  )
  return lines.join('\n')
}

export function formatActionPreflight(preflight: ActionPreflight): string {
  const lines = [
    sectionHeading('LIVE EXECUTION CHECK'),
    'Nothing has moved yet.',
    'Sender addresses and protected content were re-fetched and checked.',
    `Trash destination: ${preflight.trashFolder}`,
    '',
    'READY TO MOVE',
    `  ${preflight.readyMessageCount} eligible`
      + ` | ${preflight.protectedMessageCount} protected`
      + ` | ${preflight.unreadableMessageCount} unreadable`
      + ` | ${preflight.missingMessageCount} missing`
      + ` | ${preflight.alreadyInTrashCount} already in Trash`,
    '',
    'BY SENDER'
  ]

  for (const group of preflight.groups) {
    lines.push(
      `  ${group.rootDomain} [${group.disposition}]`,
      `    ${group.readyMessageCount} ready`
        + ` | ${group.protectedMessageCount} protected`
        + ` | ${group.unreadableMessageCount} unreadable`
        + ` | ${group.missingMessageCount} missing`
        + ` | ${group.alreadyInTrashCount} already in Trash`,
      ...formatAddresses(group.exactAddresses)
    )
  }
  if (preflight.readyMessageCount === 0) {
    lines.push('', 'No mailbox messages will be moved.')
  }
  lines.push(
    '',
    'CONFIRMATION REQUIRED',
    'Type EXECUTE to move only the eligible messages above. Anything else cancels.'
  )
  return lines.join('\n')
}

export function formatActionExecutionResult(result: ActionExecutionResult): string {
  if (result.cancelled) {
    return [
      sectionHeading('EXECUTION CANCELLED'),
      'No mailbox messages were moved. The local action queue was unchanged.'
    ].join('\n')
  }
  if (!result.trashFolder) {
    return [
      sectionHeading('NOTHING TO EXECUTE'),
      'No indexed TRASH or BLOCK messages are queued for live execution.'
    ].join('\n')
  }

  return [
    sectionHeading('EXECUTION COMPLETE'),
    `Trash destination: ${result.trashFolder}`,
    `  Moved to Trash: ${result.movedMessageCount}`,
    `  Protected and left in place: ${result.protectedMessageCount}`,
    `  Could not safely read or verify: ${result.unreadableMessageCount}`,
    `  No longer in indexed folder: ${result.missingMessageCount}`,
    `  Already in Trash: ${result.alreadyInTrashCount}`,
    '',
    'BLOCK provider-list entries and UNSUBSCRIBE remain manual.'
  ].join('\n')
}

function sectionHeading(title: string): string {
  return `${title}\n${'='.repeat(title.length)}`
}

function formatAddresses(addresses: string[]): string[] {
  if (addresses.length === 0) return []
  const prefix = '    Addresses: '
  const continuation = '               '
  const lines: string[] = []
  let line = prefix
  for (const address of addresses) {
    const addition = `${line === prefix ? '' : ', '}${address}`
    if (line !== prefix && line.length + addition.length > 96) {
      lines.push(line)
      line = continuation + address
    } else {
      line += addition
    }
  }
  lines.push(line)
  return lines
}
