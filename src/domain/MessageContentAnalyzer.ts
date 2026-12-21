import { SensitiveKeywordGuard } from './SensitiveKeywordGuard'

export const maxMessageSourceBytes = 16 * 1024

export interface MessageContentSignals {
  sensitiveTerms: string[]
  bodySignals: string[]
}

const promotionalPatterns = [
  /\b(?:sale|deal|discount|coupon|promotion|newsletter|marketing|advertising|campaign|sponsor|special offer|limited time offer)\b/i,
  /\b(?:shop now|buy now|subscribe today|save \d{1,2}%|exclusive offer)\b/i
]

const transactionalPatterns = [
  /\b(?:receipt|invoice|statement|password|verification|warranty|flight|reservation|shipment|medical|legal|order|delivery|tracking number)\b/i,
  /\b(?:payment received|account activity|security alert|booking confirmation)\b/i
]

const suspiciousPatterns = [
  /\b(?:claim|collect)\s+(?:your\s+)?(?:prize|reward|gift(?:\s+card)?|cash)\b/i,
  /\b(?:verify|confirm)\s+(?:your\s+)?(?:account|identity|payment)\b/i,
  /\baccount\s+(?:is\s+)?(?:suspended|locked|restricted)\b/i,
  /\b(?:urgent|immediately)\b.{0,80}\b(?:click|verify|pay)\b/i,
  /\b(?:wire transfer|gift card)\b.{0,80}\b(?:urgent|immediately|payment)\b/i
]

const highConfidenceSuspiciousPatterns = [
  /\b(?:obtain|claim)\s+(?:your\s+)?(?:card|cash|gift\s+card|prize|reward|\$\s?\d{2,})\b/i,
  /\b(?:shipment|delivery)\s+of\s+free\s+stuff\b/i
]

const personalCorrespondencePatterns = [
  /\b(?:grab|have|go for|meet for|join me for)\s+(?:a\s+)?(?:lunch|coffee|dinner|drink)\b/i,
  /\b(?:let'?s|would you like to|are you free to)\b.{0,80}\b(?:meet|catch up|lunch|coffee|dinner)\b/i,
  /\b(?:catch up over|meet up for)\s+(?:a\s+)?(?:lunch|coffee|dinner)\b/i
]

const sectorPatterns: ReadonlyArray<readonly [string, RegExp]> = [
  ['travel', /\b(?:flight|airline|airport|hotel|itinerary|boarding pass|cruise|rental car|travel booking)\b/i],
  ['insurance', /\b(?:insurance|insurer|policy number|policy renewal|premium|coverage|deductible|claim number|file (?:an? )?claim|claim status)\b/i],
  ['dining', /\b(?:restaurant|dining|menu|takeout|food delivery|table for \d+|cafe)\b/i],
  ['healthcare', /\b(?:healthcare|medical|clinic|hospital|pharmacy|prescription|doctor)\b/i],
  ['legal', /\b(?:legal|attorney|lawyer|law office|law firm|court|litigation)\b/i],
  ['employment', /\b(?:jobs?|careers?|employment|hiring|recruit(?:er|ing|ment)?|vacanc(?:y|ies))\b/i]
]

export function analyzeMessageContent(
  subject: string,
  body: string,
  guard = new SensitiveKeywordGuard()
): MessageContentSignals {
  const content = `${subject}\n${body}`
  const bodySignals: string[] = []

  if (promotionalPatterns.some((pattern) => pattern.test(content))) {
    bodySignals.push('promotion')
  }
  if (transactionalPatterns.some((pattern) => pattern.test(content))) {
    bodySignals.push('transactional')
  }
  if (
    highConfidenceSuspiciousPatterns.some((pattern) => pattern.test(content))
    || suspiciousPatterns.filter((pattern) => pattern.test(content)).length >= 2
  ) {
    bodySignals.push('suspicious')
  }
  if (personalCorrespondencePatterns.some((pattern) => pattern.test(content))) {
    bodySignals.push('personal')
  }
  for (const [signal, pattern] of sectorPatterns) {
    if (pattern.test(content)) bodySignals.push(signal)
  }

  return {
    sensitiveTerms: guard.findMatches(content),
    bodySignals
  }
}

export async function analyzeMessageSource(
  source: Buffer,
  subject: string,
  guard = new SensitiveKeywordGuard()
): Promise<MessageContentSignals> {
  const { simpleParser } = await import('mailparser')
  const parsed = await simpleParser(source, {
    skipTextToHtml: true,
    skipImageLinks: true,
    ignoreEmbedded: true,
    maxHtmlLengthToParse: maxMessageSourceBytes,
    maxChildNodes: 100,
    checksumAlgo: false
  })

  return analyzeMessageContent(subject, parsed.text ?? '', guard)
}
