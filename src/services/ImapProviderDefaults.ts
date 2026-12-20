import type { AccountConfig } from '../types/Account'

export type MailProvider = AccountConfig['provider']

export function inferProvider(email: string): MailProvider {
  const domain = email.trim().toLowerCase().split('@').pop() ?? ''

  if (domain === 'gmail.com' || domain === 'googlemail.com') return 'gmail'
  if (['aol.com', 'verizon.net', 'aim.com'].includes(domain)) return 'aol'
  return 'imap'
}

export function defaultImapHost(provider: MailProvider): string | undefined {
  if (provider === 'gmail') return 'imap.gmail.com'
  if (provider === 'aol') return 'imap.aol.com'
  return undefined
}
