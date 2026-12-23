import { maxMessageSourceBytes } from './MessageContentAnalyzer'

const verbatimCharacterLimit = 2_000
const maxVisibleCharacters = 8_000
const maxLinks = 100
const maxImages = 50
const maxNonVisibleItems = 50
const maxSerializedBodyCharacters = 512 * 1024
const salientSentencePattern = /\b(?:action required|order|invoice|receipt|payment|account|reservation|shipment|delivery|subscription|security|password|verification|meeting|appointment|deadline|due|expires?|confirm|status|amount|total|balance|tracking|claim|policy|flight|ticket|booking|cancel|renewal)\b|\b\d+(?:[.,]\d+)?%?\b/i

export interface DistilledVisibleContent {
  text: string
  mode: 'verbatim' | 'condensed'
  truncated: boolean
}

export interface DistilledLink {
  url: string
  label: string
  tracking: boolean
}

export interface DistilledImage {
  src: string | null
  alt: string | null
  title: string | null
  width: string | null
  height: string | null
}

export interface DistilledNonVisibleContent {
  source: string
  text: string
}

export interface DistilledEmailBody {
  schemaVersion: 1
  visibleContent: DistilledVisibleContent
  links: DistilledLink[]
  images: DistilledImage[]
  nonVisibleContent: DistilledNonVisibleContent[]
  quotedHistoryRemoved: boolean
}

export interface DistilledBodyAnalysis {
  body: DistilledEmailBody
  analysisText: string
}

interface ExtractedContent {
  text: string
  links: DistilledLink[]
  images: DistilledImage[]
  nonVisibleContent: DistilledNonVisibleContent[]
  quotedHistoryRemoved: boolean
}

export class EmailBodyDistiller {
  async distill(source: Buffer): Promise<DistilledEmailBody> {
    return (await this.distillForAnalysis(source)).body
  }

  async distillForAnalysis(source: Buffer): Promise<DistilledBodyAnalysis> {
    if (source.length > maxMessageSourceBytes) {
      throw new Error(`Email source exceeds the ${maxMessageSourceBytes}-byte analysis limit`)
    }
    const { simpleParser } = await import('mailparser')
    const parsed = await simpleParser(source, {
      ignoreEmbedded: true,
      skipImageLinks: true,
      maxHtmlLengthToParse: source.length,
      maxChildNodes: 100,
      checksumAlgo: false
    })
    const extracted = typeof parsed.html === 'string'
      ? extractHtmlContent(parsed.html)
      : {
          text: parsed.text ?? '',
          links: [],
          images: [],
          nonVisibleContent: [],
          quotedHistoryRemoved: false
        }
    const sourceText = typeof parsed.html === 'string' ? extracted.text : parsed.text ?? ''
    const { text, removed } = removeQuotedHistory(sourceText)
    const normalized = normalizeText(text)
    const condensed = normalized.length > verbatimCharacterLimit
    const compacted = condensed ? condenseVisibleText(normalized) : normalized
    const truncated = compacted.length > maxVisibleCharacters
      || (condensed && compacted.length < normalized.length)

    return {
      body: {
        schemaVersion: 1,
        visibleContent: {
          text: truncated ? compacted.slice(0, maxVisibleCharacters).trimEnd() : compacted,
          mode: condensed ? 'condensed' : 'verbatim',
          truncated
        },
        links: extracted.links.slice(0, maxLinks),
        images: extracted.images.slice(0, maxImages),
        nonVisibleContent: extracted.nonVisibleContent.slice(0, maxNonVisibleItems),
        quotedHistoryRemoved: removed || extracted.quotedHistoryRemoved
      },
      analysisText: normalized
    }
  }

  deserialize(serialized: string): DistilledEmailBody {
    if (serialized.length > maxSerializedBodyCharacters) {
      throw new Error('Stored email distillation exceeds the supported size limit')
    }
    const value: unknown = JSON.parse(serialized)
    if (!isDistilledEmailBody(value)) {
      throw new Error('Stored email distillation has an unsupported or invalid format')
    }
    return value
  }

  toHtml(body: DistilledEmailBody): string {
    const sections: string[] = []
    const visibleText = escapeHtml(body.visibleContent.text).replace(/\r?\n/g, '<br>')

    if (visibleText) {
      sections.push(
        `<section><h3>Reader-visible content</h3><p>${visibleText}</p></section>`
      )
    }
    if (body.quotedHistoryRemoved) {
      sections.push('<p class="distillation-note">Quoted or forwarded history was omitted.</p>')
    }
    if (body.links.length) {
      const links = body.links.map((link) => {
        const label = escapeHtml(link.label || link.url)
        const safeUrl = safeLinkUrl(link.url)
        const tracking = link.tracking ? ' <small>(likely tracking link)</small>' : ''
        return `<li>${safeUrl
          ? `<a href="${escapeHtml(safeUrl)}" rel="noreferrer">${label}</a>`
          : `${label} <small>(unsafe link omitted)</small>`}${tracking}</li>`
      }).join('')
      sections.push(`<section><h3>Links</h3><ul>${links}</ul></section>`)
    }
    if (body.images.length) {
      const images = body.images.map((image) => {
        const details = [
          image.alt ? `Alt: ${image.alt}` : '',
          image.title ? `Title: ${image.title}` : '',
          image.width ? `Width: ${image.width}` : '',
          image.height ? `Height: ${image.height}` : '',
          image.src ? `Source: ${image.src}` : ''
        ].filter(Boolean).map(escapeHtml).join(' · ')
        return `<li>${details || 'Image without descriptive metadata'}</li>`
      }).join('')
      sections.push(`<section><h3>Image metadata</h3><ul>${images}</ul></section>`)
    }
    if (body.nonVisibleContent.length) {
      const content = body.nonVisibleContent.map((item) =>
        `<li><strong>${escapeHtml(item.source)}:</strong> ${escapeHtml(item.text)}</li>`
      ).join('')
      sections.push(`<section><h3>Other reader metadata</h3><ul>${content}</ul></section>`)
    }

    if (sections.length === 0) {
      sections.push('<p>No readable body content or metadata was found.</p>')
    }
    return `<div class="email-distillation">${sections.join('')}</div>`
  }
}

function extractHtmlContent(html: string): ExtractedContent {
  const links: DistilledLink[] = []
  const images: DistilledImage[] = []
  const nonVisibleContent: DistilledNonVisibleContent[] = []
  const { html: currentHtml, removed: quotedHistoryRemoved } = removeQuotedMarkup(html)
  const contentHtml = currentHtml.replace(
    /<(script|style|head|template|noscript|svg)\b[^>]*>[\s\S]*?<\/\1\s*>/gi,
    ''
  )

  for (const match of contentHtml.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a\s*>/gi)) {
    const attributes = parseAttributes(match[1])
    const url = cleanAttribute(attributes.href)
    if (!url || !isSupportedSourceUrl(url)) continue
    links.push({
      url,
      label: stripHtml(match[2]).slice(0, 500),
      tracking: looksLikeTrackingUrl(url)
    })
  }

  for (const match of contentHtml.matchAll(/<img\b([^>]*)\/?>/gi)) {
    const attributes = parseAttributes(match[1])
    const source = cleanAttribute(attributes.src)
    images.push({
      src: source && isSupportedSourceUrl(source) ? source.slice(0, 2_000) : null,
      alt: cleanAttribute(attributes.alt)?.slice(0, 500) ?? null,
      title: cleanAttribute(attributes.title)?.slice(0, 500) ?? null,
      width: cleanAttribute(attributes.width)?.slice(0, 20) ?? null,
      height: cleanAttribute(attributes.height)?.slice(0, 20) ?? null
    })
  }

  let visibleHtml = contentHtml.replace(/<!--[\s\S]*?-->/g, '')
  visibleHtml = visibleHtml.replace(
    /<([a-z][\w:-]*)\b([^>]*(?:\bhidden\b|display\s*:\s*none|visibility\s*:\s*hidden|mso-hide\s*:\s*all|font-size\s*:\s*0|opacity\s*:\s*0)[^>]*)>([\s\S]*?)<\/\1\s*>/gi,
    (_match, _tag: string, attributes: string, content: string) => {
      const text = stripHtml(content)
      if (text) nonVisibleContent.push({ source: hiddenSource(attributes), text: text.slice(0, 1_000) })
      return ''
    }
  )

  for (const match of html.matchAll(/<meta\b([^>]*)\/?>/gi)) {
    const attributes = parseAttributes(match[1])
    const name = cleanAttribute(attributes.name ?? attributes.property)
    const content = cleanAttribute(attributes.content)
    if (name && content && /^(description|og:description|og:title|twitter:description)$/i.test(name)) {
      nonVisibleContent.push({ source: `meta ${name}`, text: content.slice(0, 1_000) })
    }
  }
  const title = html.match(/<title\b[^>]*>([\s\S]*?)<\/title\s*>/i)?.[1]
  if (title) {
    const text = stripHtml(title)
    if (text) nonVisibleContent.push({ source: 'document title', text: text.slice(0, 1_000) })
  }
  for (const match of html.matchAll(/\baria-label\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi)) {
    const label = decodeHtml(match[1] ?? match[2] ?? match[3] ?? '').trim()
    if (label) nonVisibleContent.push({ source: 'accessible label', text: label.slice(0, 500) })
  }
  for (const image of images) {
    if (image.alt) nonVisibleContent.push({ source: 'image alt text', text: image.alt })
  }

  return {
    text: normalizeText(stripHtml(visibleHtml)),
    links,
    images,
    nonVisibleContent,
    quotedHistoryRemoved
  }
}

function removeQuotedHistory(text: string): { text: string; removed: boolean } {
  const lines = text.split(/\r?\n/)
  let contentLines = 0
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index].trim()
    if (!line) continue
    if (
      contentLines > 0
      && (
        /^On .{1,200}wrote:$/i.test(line)
        || /^-{2,}\s*(?:original message|forwarded message)\s*-{2,}$/i.test(line)
        || /^begin forwarded message:$/i.test(line)
        || /^>{1,}\s?/.test(line)
      )
    ) {
      return { text: lines.slice(0, index).join('\n'), removed: true }
    }
    if (contentLines > 0 && /^From:\s+\S/i.test(line) && lines.slice(index + 1, index + 5)
      .some((nextLine) => /^(?:Sent|Date|To|Subject):\s+/i.test(nextLine.trim()))) {
      return { text: lines.slice(0, index).join('\n'), removed: true }
    }
    contentLines += 1
  }
  return { text, removed: false }
}

function removeQuotedMarkup(html: string): { html: string; removed: boolean } {
  let removed = false
  const currentHtml = html
    .replace(/<blockquote\b[^>]*>[\s\S]*?<\/blockquote\s*>/gi, () => {
      removed = true
      return ''
    })
    .replace(
      /<(div|section)\b(?=[^>]*(?:class|id)\s*=\s*["'][^"']*(?:gmail_quote|yahoo_quoted|divRplyFwdMsg|mailcontentreply)[^"']*["'])[^>]*>[\s\S]*?<\/\1\s*>/gi,
      () => {
        removed = true
        return ''
      }
    )
  return { html: currentHtml, removed }
}

function normalizeText(text: string): string {
  return text
    .replace(/\u00a0/g, ' ')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n[ \t]+/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

function condenseVisibleText(text: string): string {
  const paragraphs = text.split(/\n{2,}/).filter(Boolean)
  const selected: string[] = []
  for (const paragraph of paragraphs) {
    if (/^(?:unsubscribe|manage (?:your )?preferences|view (?:this )?in (?:your )?browser|privacy policy|all rights reserved)\b/i
      .test(paragraph.trim())) {
      continue
    }
    const sentences = paragraph.split(/(?<=[.!?])\s+(?=[A-Z0-9])/)
    if (sentences.length === 1) {
      selected.push(sentences[0])
      continue
    }
    selected.push(sentences[0])
    selected.push(...sentences.slice(1).filter((sentence) => salientSentencePattern.test(sentence)))
  }
  return normalizeText(selected.join('\n\n'))
}

function stripHtml(html: string): string {
  return decodeHtml(html
    .replace(/<(?:br|hr)\b[^>]*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|li|tr|h[1-6]|blockquote|section|article)\s*>/gi, '\n')
    .replace(/<[^>]*>/g, ' ')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/[ \t]{2,}/g, ' '))
    .trim()
}

function parseAttributes(source: string): Record<string, string> {
  const attributes: Record<string, string> = {}
  for (const match of source.matchAll(/([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g)) {
    attributes[match[1].toLowerCase()] = decodeHtml(match[2] ?? match[3] ?? match[4] ?? '')
  }
  return attributes
}

function cleanAttribute(value: string | undefined): string | null {
  if (value === undefined) return null
  const cleaned = decodeHtml(value).replace(/[\u0000-\u001f\u007f]/g, '').trim()
  return cleaned || null
}

function hiddenSource(attributes: string): string {
  if (/\bhidden\b/i.test(attributes)) return 'hidden element'
  if (/display\s*:\s*none/i.test(attributes)) return 'display:none preheader'
  return 'visually hidden text'
}

function decodeHtml(value: string): string {
  return value
    .replace(/&#(\d+);?/g, (_match, decimal: string) => decodeCodePoint(Number(decimal)))
    .replace(/&#x([\da-f]+);?/gi, (_match, hexadecimal: string) =>
      decodeCodePoint(Number.parseInt(hexadecimal, 16)))
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
}

function decodeCodePoint(codePoint: number): string {
  return Number.isInteger(codePoint) && codePoint >= 0 && codePoint <= 0x10ffff
    ? String.fromCodePoint(codePoint)
    : ''
}

function isSupportedSourceUrl(value: string): boolean {
  return /^(?:https?:|mailto:)/i.test(value)
}

function safeLinkUrl(value: string): string | null {
  if (!isSupportedSourceUrl(value)) return null
  try {
    const url = new URL(value)
    return ['http:', 'https:', 'mailto:'].includes(url.protocol) ? value : null
  } catch {
    return null
  }
}

function looksLikeTrackingUrl(value: string): boolean {
  try {
    const url = new URL(value)
    return [...url.searchParams.keys()].some((key) =>
      /^(?:utm_.+|gclid|fbclid|mc_cid|mc_eid|_hsenc|_hsmi)$/i.test(key)
    ) || /^(?:click|links|track)\./i.test(url.hostname)
  } catch {
    return false
  }
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function isDistilledEmailBody(value: unknown): value is DistilledEmailBody {
  if (typeof value !== 'object' || value === null) return false
  const body = value as Partial<DistilledEmailBody>
  return body.schemaVersion === 1
    && typeof body.visibleContent?.text === 'string'
    && body.visibleContent.text.length <= maxVisibleCharacters
    && (body.visibleContent.mode === 'verbatim' || body.visibleContent.mode === 'condensed')
    && typeof body.visibleContent.truncated === 'boolean'
    && Array.isArray(body.links)
    && body.links.length <= maxLinks
    && body.links.every((link) =>
      typeof link.url === 'string'
      && link.url.length <= 2_000
      && typeof link.label === 'string'
      && link.label.length <= 500
      && typeof link.tracking === 'boolean')
    && Array.isArray(body.images)
    && body.images.length <= maxImages
    && body.images.every((image) =>
      isNullableString(image.src, 2_000)
      && isNullableString(image.alt, 500)
      && isNullableString(image.title, 500)
      && isNullableString(image.width, 20)
      && isNullableString(image.height, 20))
    && Array.isArray(body.nonVisibleContent)
    && body.nonVisibleContent.length <= maxNonVisibleItems
    && body.nonVisibleContent.every((item) =>
      typeof item.source === 'string'
      && item.source.length <= 100
      && typeof item.text === 'string'
      && item.text.length <= 1_000)
    && typeof body.quotedHistoryRemoved === 'boolean'
}

function isNullableString(value: unknown, maxLength: number): value is string | null {
  return value === null || (typeof value === 'string' && value.length <= maxLength)
}
