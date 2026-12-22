export interface ImapFolderInfo {
  path: string
  delimiter?: string
  specialUse?: string
  flags?: Set<string>
}

export function resolveSentFolder(
  folders: ImapFolderInfo[],
  requestedPath?: string
): string {
  const requested = requestedPath
    ? folders.find((folder) => folder.path === requestedPath)
    : undefined
  if (requested) return requested.path

  const sentFolder = folders.find((folder) => folder.specialUse === '\\Sent')
  if (sentFolder) return sentFolder.path

  const sentNameMatches = folders.filter((folder) => {
    const components = folder.delimiter
      ? folder.path.split(folder.delimiter)
      : folder.path.split(/[/.]/)
    const name = components[components.length - 1]?.trim().toLowerCase()
    return name === 'sent' || name === 'sent items' || name === 'sent messages'
  })
  if (sentNameMatches.length === 1) return sentNameMatches[0].path
  if (sentNameMatches.length > 1) {
    const candidates = sentNameMatches.map((folder) => folder.path).join(', ')
    throw new Error(
      `Multiple likely Sent folders were reported: ${candidates}. `
      + 'Specify --folder with the intended exact IMAP folder path.'
    )
  }

  const available = folders.length > 0
    ? folders.map((folder) => folder.path).join(', ')
    : '(none reported)'
  const requestedMessage = requestedPath
    ? ` "${requestedPath}" was not listed, and no folder is marked or named as Sent.`
    : ' No folder is marked or named as Sent.'
  throw new Error(
    `Could not identify the Sent folder.${requestedMessage} `
    + `IMAP folders reported by the server: ${available}. `
    + 'Specify --folder with an exact IMAP folder path.'
  )
}

export function resolveTrashFolder(
  folders: ImapFolderInfo[],
  requestedPath?: string
): string {
  if (requestedPath) {
    const requested = folders.find((folder) => folder.path === requestedPath)
    if (requested) return requested.path
    throw new Error(
      `The requested Trash folder "${requestedPath}" was not listed by the IMAP server.`
    )
  }

  const specialUseMatches = folders.filter(
    (folder) => folder.specialUse?.toLowerCase() === '\\trash'
  )
  if (specialUseMatches.length === 1) return specialUseMatches[0].path
  if (specialUseMatches.length > 1) {
    throw new Error(
      `Multiple IMAP folders are marked as Trash: ${specialUseMatches.map((folder) => folder.path).join(', ')}. `
      + 'Specify --trash-folder with the exact path to use.'
    )
  }

  const nameMatches = folders.filter((folder) => {
    const components = folder.delimiter
      ? folder.path.split(folder.delimiter)
      : folder.path.split(/[/.]/)
    const name = components[components.length - 1]?.trim().toLowerCase()
    return name === 'trash'
      || name === 'deleted'
      || name === 'deleted items'
      || name === 'deleted messages'
      || name === 'bin'
  })
  if (nameMatches.length === 1) return nameMatches[0].path
  if (nameMatches.length > 1) {
    throw new Error(
      `Multiple likely Trash folders were reported: ${nameMatches.map((folder) => folder.path).join(', ')}. `
      + 'Specify --trash-folder with the exact path to use.'
    )
  }

  const available = folders.length > 0
    ? folders.map((folder) => folder.path).join(', ')
    : '(none reported)'
  throw new Error(
    `Could not identify the Trash folder. IMAP folders reported by the server: ${available}. `
    + 'Specify --trash-folder with an exact IMAP folder path.'
  )
}
