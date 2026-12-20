export type ImapAuthType = 'password' | 'oauth2'

export interface AccountConfig {
  name: string
  email: string
  provider: 'gmail' | 'aol' | 'imap'
  host: string
  port: number
  secure: boolean
  authType: ImapAuthType
  createdAt: string
  updatedAt: string
}

export interface AccountCredentials {
  username: string
  password: string
  authType: ImapAuthType
}
