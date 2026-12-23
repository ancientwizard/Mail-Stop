# Mail body distillation work

## Goal

When analyzing an email, the application currently fetches a bounded body (16 KB in the analysis path; the on-demand preview path has a separate 64 KB limit) and primarily uses it for keyword checks; most of that context is discarded. Introduce a reusable distillation step that turns the fetched email into structured, useful, inspectable content without retaining or presenting the raw body by default.

The feature should support:

- Email in, structured JSON out.
- JSON in, safely rendered HTML out for the UI.
- Initial use in the filter/message inspection experience, with a path to reuse it from sender groups (for example, a “Click to inspect” action).
- Reprocessing already indexed mail through `analyze --reprocess`, without deleting, resetting, or otherwise disturbing queued dispositions/actions that have not yet been applied.

## Distillation ideas

Represent the distilled email in separate, explicit sections:

1. **Visible reader content**: clean the message's readable text. Preserve it as-is up to 2 KB. For longer bodies, use a deterministic extractive compaction (not an invented or generative summary), retain representative and signal-bearing sentences, and bound the saved section to 8 KB. Mark compacted content clearly because it is not the full original.
2. **Useful links**: extract links into a distinct section, with enough context to identify their purpose. Avoid treating every tracking or decorative URL as equally useful.
3. **Image metadata**: do not retain/embed image bytes; summarize useful metadata such as alt text, title, source/URL, dimensions, and nearby caption where available.
4. **Non-visible reader content**: inspect text/metadata not normally rendered as readable body text, such as accessible labels/alt text, document metadata, hidden preheaders, and relevant structured metadata. Keep it separate from visible content and identify its origin.
5. **Quoted history**: trim the old/replied-to portion of email threads so the current message is not overwhelmed by historical content. Consider forwarded-message boundaries as well as reply/quote markers; do not silently discard useful current-message content.
6. **Presentation markup**: remove CSS and presentation-only clutter as a default, while recognizing that layout and styling can sometimes carry meaning. Retain the semantic information needed to explain important content rather than preserving raw styling.

The new representation should be versionable and safe to persist/render. Do not retain raw HTML or remote image payloads as a fallback. Escape/sanitize content at the HTML rendering boundary, and treat URLs and markup as untrusted input.

## Reprocessing and data safety

`analyze --reprocess` should recollect/recompute distilled content for mail that is already indexed, so users need not start over. This is a content refresh, not a destructive reset: existing queued dispositions and pending actions must remain intact. Inspect the current persistence and queue semantics before implementing; update only the message content/index fields required by this feature.

## Implementation direction

Put the core email-to-JSON and JSON-to-HTML behavior in a dedicated, typed body-distillation class/module rather than coupling parsing to a UI component. Keep the structured format explicit and testable. Integrate the distilled representation into the existing analysis/filter path and expose it for inspection in the UI. Add focused tests for parsing/distillation, safe HTML rendering, and reprocessing that preserves pending dispositions.

See [the body-snatcher agent brief](./agents/body-snatcher.agent.md) for the detailed working brief and implementation checklist.
