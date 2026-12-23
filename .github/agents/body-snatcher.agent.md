# Body Snatcher: email body distillation

## Objective

Implement a typed, reusable pipeline that accepts email content and returns a structured JSON distillation, then accepts that JSON and produces safe HTML for inspection in Mail-Stop. The initial integration is the filter/message inspection experience; keep the format and renderer reusable for a future sender-group “Click to inspect” affordance.

## Product intent

Mail analysis fetches only a bounded portion of a message body (currently 16 KB; the separate on-demand preview fetch is capped at 64 KB). Today, that body is largely searched for keywords and then discarded. Extract its useful signal into compact, separated sections so people can inspect and filter mail without dumping an unprocessed body into the UI.

## Proposed sections

Design a versioned domain type with sections along these lines; adapt names and fields to repository conventions:

- **Visible content**: cleaned text that a reader would see. Keep text up to 2 KB verbatim. Above that, use deterministic extractive compaction (not generated paraphrase), favoring paragraph introductions and signal-bearing sentences, and cap the saved section at 8 KB. Mark compacted text as an extract rather than the full original.
- **Links**: useful destinations and descriptive/context text. Filter or label tracking/boilerplate links rather than presenting them as ordinary content.
- **Images**: metadata only (for example alt/title, source URL, dimensions, and captions/context); never save image bytes.
- **Non-visible content**: potentially useful text not ordinarily visible in the rendered body, including preheaders, alt/accessibility text, relevant document metadata, and appropriate structured metadata. Separate it from reader-visible text and indicate where it came from. Exclude scripts, styles, and irrelevant implementation data.
- **Quoted/replied/forwarded history**: recognize common reply/quote and forwarded-message boundaries and prevent old thread content from dominating the current message. Preserve clearly current content and make any retained history distinguishable.

Remove CSS and other presentation clutter from the distilled representation. Styling can sometimes convey subtle meaning, so preserve semantic content and meaningful labels rather than blindly retaining styles or raw markup.

## Data flow and integration

1. Inspect the existing IMAP body fetch/parsing, content analyzer, persistence/index model, filtering UI, and CLI command structure.
2. Implement the parser/distiller and JSON-to-HTML rendering in a dedicated typed class/module, following existing dependencies and project conventions.
3. Connect it to the existing analysis path and persist the structured result where indexed message data belongs.
4. Add an inspection view/control to the relevant filter UI. Do not expose untrusted body HTML directly.
5. Keep the serializer/version format suitable for later reuse in sender groups.
6. Extend `analyze --reprocess` (or its existing equivalent) to recollect/recompute content for already indexed messages.

## Safety and correctness

- Treat email HTML, metadata, links, and serialized JSON as untrusted.
- Never render original email markup or fetched image data. Escape/sanitize all output and validate link schemes before creating clickable links.
- Distillation must not silently turn parse failures into success-shaped empty content; follow project error-reporting conventions.
- Keep analysis bounded and avoid unbounded recursion or huge retained fields.
- Preserve existing classification, keyword analysis, and user-facing behavior except where the new structured content is intentionally added.

## Critical preservation invariant

Reprocessing updates/rebuilds indexed email content only. It must not delete, clear, regenerate, apply, or otherwise alter queued dispositions/actions that are still pending. Read the queue and repository lifecycle before changing persistence. Add a regression test that seeds a pending disposition, reprocesses content, and verifies the disposition is unchanged.

## Focused validation checklist

- Short visible body remains readable/verbatim; long bodies are bounded and distilled.
- CSS/scripts are excluded; links, image metadata, and selected non-visible text are represented in their own sections.
- Reply and forwarded history boundaries do not swallow current content.
- JSON round-trip/renderer produces safe HTML, and unsafe URL schemes or markup cannot execute.
- Existing messages can be reprocessed without restarting indexing.
- Pending dispositions/actions survive reprocessing unchanged.
- Existing targeted unit tests and the project's type/build checks pass.
