export class SensitiveKeywordGuard {
  constructor(
    private readonly keywords: readonly string[] = [
      'receipt',
      'invoice',
      'tax',
      'statement',
      'password',
      'verification',
      'warranty',
      'flight',
      'reservation',
      'shipment',
      'medical',
      'legal'
    ]
  ) {}

  findMatches(subject: string): string[] {
    return this.keywords.filter((keyword) => {
      const escaped = keyword.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      const suffix = keyword.toLowerCase() === 'tax' ? '(?:es)?' : 's?'
      return new RegExp(`\\b${escaped}${suffix}\\b`, 'i').test(subject)
    })
  }

  requiresReview(subject: string): boolean {
    return this.findMatches(subject).length > 0
  }
}
