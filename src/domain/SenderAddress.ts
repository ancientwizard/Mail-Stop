import { getDomain } from 'tldts'

export class SenderAddress {
  readonly address: string
  readonly displayName: string

  constructor(address: string, displayName = '') {
    this.address = this.normalize(address)
    this.displayName = displayName.trim()
  }

  private normalize(address: string): string {
    const angleMatch = address.match(/<([^<>]+)>/)
    const candidate = (angleMatch?.[1] ?? address).trim()
    const at = candidate.lastIndexOf('@')
    return at >= 0 ? candidate.slice(0, at).toLowerCase() + candidate.slice(at).toLowerCase() : candidate.toLowerCase()
  }

  getRootDomain(): string {
    return getDomain(this.address, { allowPrivateDomains: true }) ?? this.domain()
  }

  domain(): string {
    return this.address.includes('@') ? this.address.slice(this.address.lastIndexOf('@') + 1) : ''
  }

  get exactKey(): string {
    return this.address
  }
}
