import { describe, expect, it } from 'vitest'
import { maxMessageSourceBytes } from '../../domain/MessageContentAnalyzer'
import { getMessageFetchOptions } from '../../services/ImapFetchOptions'

describe('getMessageFetchOptions', () => {
  it('omits empty header and body requests for Sent-Mail scans', () => {
    expect(getMessageFetchOptions(true)).toEqual({
      uid: true,
      envelope: true,
      flags: true,
      internalDate: true
    })
  })

  it('fetches headers and a bounded source sample for inbox analysis', () => {
    expect(getMessageFetchOptions(false)).toEqual({
      uid: true,
      envelope: true,
      flags: true,
      internalDate: true,
      headers: ['list-id', 'list-unsubscribe', 'precedence'],
      source: { maxLength: maxMessageSourceBytes }
    })
  })
})
