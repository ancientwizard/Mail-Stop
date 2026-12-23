import { describe, expect, it } from 'vitest'
import {
  EmailBodyDistiller,
  type DistilledEmailBody
} from '../../domain/EmailBodyDistiller'
import { maxMessageSourceBytes } from '../../domain/MessageContentAnalyzer'

const distiller = new EmailBodyDistiller()

describe('EmailBodyDistiller', () => {
  it('separates useful markup metadata, drops presentation code, and omits quoted history', async () => {
    const source = Buffer.from(
      'From: sender@example.test\r\n'
      + 'To: reader@example.test\r\n'
      + 'Subject: Report\r\n'
      + 'MIME-Version: 1.0\r\n'
      + 'Content-Type: text/html; charset=utf-8\r\n\r\n'
      + '<html><head><title>Quarterly report</title>'
      + '<meta name="description" content="The latest report">'
      + '<style>body { display: none }</style></head><body>'
      + '<div style="display:none">A useful preheader</div>'
      + '<p>Hello &amp; welcome.</p>'
      + '<a href="https://example.test/report?utm_source=newsletter">Read report</a>'
      + '<img src="https://example.test/logo.png" alt="Company logo" width="120">'
      + '<blockquote><p>Old reply must not appear</p></blockquote>'
      + '<script>window.alert(1)</script></body></html>',
      'utf8'
    )

    const body = await distiller.distill(source)

    expect(body.visibleContent).toEqual({
      text: 'Hello & welcome.\nRead report',
      mode: 'verbatim',
      truncated: false
    })
    expect(body.links).toEqual([{
      url: 'https://example.test/report?utm_source=newsletter',
      label: 'Read report',
      tracking: true
    }])
    expect(body.images).toEqual([expect.objectContaining({
      src: 'https://example.test/logo.png',
      alt: 'Company logo',
      width: '120'
    })])
    expect(body.nonVisibleContent).toEqual(expect.arrayContaining([
      { source: 'display:none preheader', text: 'A useful preheader' },
      { source: 'document title', text: 'Quarterly report' },
      { source: 'meta description', text: 'The latest report' }
    ]))
    expect(body.quotedHistoryRemoved).toBe(true)
    expect(JSON.stringify(body)).not.toContain('window.alert')
    expect(JSON.stringify(body)).not.toContain('body { display: none }')
  })

  it('keeps content up to 2 KB verbatim and compacts longer content within a bound', async () => {
    const shortSource = Buffer.from(
      'From: sender@example.test\r\n'
      + 'Subject: Hello\r\n'
      + 'Content-Type: text/plain; charset=utf-8\r\n\r\n'
      + 'A short message.\r\n'
    )
    const boundarySource = Buffer.from(
      'From: sender@example.test\r\n'
      + 'Subject: Hello\r\n'
      + 'Content-Type: text/plain; charset=utf-8\r\n\r\n'
      + 'x'.repeat(2_000)
    )
    const overBoundarySource = Buffer.from(
      'From: sender@example.test\r\n'
      + 'Subject: Hello\r\n'
      + 'Content-Type: text/plain; charset=utf-8\r\n\r\n'
      + 'x'.repeat(2_001)
    )
    const longText = 'This is a sentence. '.repeat(600)
    const longSource = Buffer.from(
      'From: sender@example.test\r\n'
      + 'Subject: Hello\r\n'
      + 'Content-Type: text/plain; charset=utf-8\r\n\r\n'
      + longText
    )

    const shortBody = await distiller.distill(shortSource)
    const boundaryBody = await distiller.distill(boundarySource)
    const overBoundaryBody = await distiller.distill(overBoundarySource)
    const longBody = await distiller.distill(longSource)

    expect(shortBody.visibleContent).toEqual({
      text: 'A short message.',
      mode: 'verbatim',
      truncated: false
    })
    expect(boundaryBody.visibleContent).toEqual({
      text: 'x'.repeat(2_000),
      mode: 'verbatim',
      truncated: false
    })
    expect(overBoundaryBody.visibleContent.mode).toBe('condensed')
    expect(longBody.visibleContent.mode).toBe('condensed')
    expect(longBody.visibleContent.truncated).toBe(true)
    expect(longBody.visibleContent.text.length).toBeLessThanOrEqual(8_000)
  })

  it('rejects source larger than the analysis fetch bound', async () => {
    await expect(distiller.distill(Buffer.alloc(maxMessageSourceBytes + 1))).rejects.toThrow(
      `Email source exceeds the ${maxMessageSourceBytes}-byte analysis limit`
    )
  })

  it('renders only escaped text and supported links from JSON', () => {
    const body: DistilledEmailBody = {
      schemaVersion: 1,
      visibleContent: { text: '<img src=x onerror=alert(1)>', mode: 'verbatim', truncated: false },
      links: [
        { url: 'javascript:alert(1)', label: 'Open <script>', tracking: false },
        { url: 'https://safe.example.test/path?a=1&b=2', label: 'Safe & sound', tracking: false }
      ],
      images: [],
      nonVisibleContent: [],
      quotedHistoryRemoved: false
    }

    const html = distiller.toHtml(body)

    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;')
    expect(html).toContain('Open &lt;script&gt;')
    expect(html).toContain('<small>(unsafe link omitted)</small>')
    expect(html).toContain('href="https://safe.example.test/path?a=1&amp;b=2"')
    expect(html).not.toContain('<script>')
  })

  it('rejects invalid serialized representations', () => {
    expect(() => distiller.deserialize('{"schemaVersion":2}')).toThrow(
      'Stored email distillation has an unsupported or invalid format'
    )
  })
})
