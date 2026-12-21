import type { FetchQueryObject } from 'imapflow'
import { maxMessageSourceBytes } from '../domain/MessageContentAnalyzer'

export function getMessageFetchOptions(sentMail: boolean): FetchQueryObject {
  const common: FetchQueryObject = {
    uid: true,
    envelope: true,
    flags: true,
    internalDate: true
  }

  if (sentMail) return common

  return {
    ...common,
    headers: ['list-id', 'list-unsubscribe', 'precedence'],
    source: { maxLength: maxMessageSourceBytes }
  }
}
