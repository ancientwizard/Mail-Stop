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
    const normalized = subject.toLowerCase()
    return this.keywords.filter((keyword) => normalized.includes(keyword.toLowerCase()))
  }

  requiresReview(subject: string): boolean {
    return this.findMatches(subject).length > 0
  }
}
