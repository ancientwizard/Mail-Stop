import { describe, expect, it } from 'vitest'
import { resolveSentFolder, resolveTrashFolder } from '../../services/ImapFolderResolver'

describe('resolveSentFolder', () => {
  const folders = [
    { path: 'INBOX', specialUse: '\\Inbox' },
    { path: 'INBOX.Sent Messages', specialUse: '\\Sent' },
    { path: 'Sent' }
  ]

  it('uses the exact requested IMAP path when available', () => {
    expect(resolveSentFolder(folders, 'Sent')).toBe('Sent')
  })

  describe('resolveTrashFolder', () => {
    it('prefers the Trash special-use folder and accepts an exact explicit path', () => {
      const folders = [
        { path: 'INBOX' },
        { path: '[Gmail]/Trash', specialUse: '\\Trash' },
        { path: 'Deleted Items' }
      ]
      expect(resolveTrashFolder(folders)).toBe('[Gmail]/Trash')
      expect(resolveTrashFolder(folders, 'Deleted Items')).toBe('Deleted Items')
    })

    it('recognizes common Trash folder names only when the match is unambiguous', () => {
      expect(resolveTrashFolder([{ path: 'Deleted Items' }])).toBe('Deleted Items')
      expect(() => resolveTrashFolder([
        { path: 'Trash' },
        { path: 'Deleted Items' }
      ])).toThrow('Multiple likely Trash folders')
    })

    it('fails closed when the requested or inferred folder is missing or ambiguous', () => {
      expect(() => resolveTrashFolder([{ path: 'INBOX' }])).toThrow('Could not identify the Trash folder')
      expect(() => resolveTrashFolder([{ path: 'INBOX' }], 'Trash')).toThrow('was not listed')
      expect(() => resolveTrashFolder([
        { path: 'Trash A', specialUse: '\\Trash' },
        { path: 'Trash B', specialUse: '\\Trash' }
      ])).toThrow('Multiple IMAP folders are marked as Trash')
    })
  })

  it('falls back from a web-facing label to the IMAP special-use path', () => {
    expect(resolveSentFolder(folders, 'Sent Items')).toBe('INBOX.Sent Messages')
    expect(resolveSentFolder(folders)).toBe('INBOX.Sent Messages')
  })

  it('recognizes common AOL Sent folder names without special-use flags', () => {
    expect(resolveSentFolder([
      { path: 'INBOX', delimiter: '.' },
      { path: 'Sent Items', delimiter: '.' }
    ])).toBe('Sent Items')

    expect(resolveSentFolder([
      { path: 'Sent Messages', delimiter: '/' }
    ])).toBe('Sent Messages')
  })

  it('reports available paths when the server does not identify a Sent folder', () => {
    expect(() => resolveSentFolder([{ path: 'INBOX' }], 'Sent'))
      .toThrow('IMAP folders reported by the server: INBOX')
  })
})
