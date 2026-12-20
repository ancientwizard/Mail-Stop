# Mail-Stop

## Project Summary

Mail-Stop is a local-first email cleanup application for reducing large, accumulated inboxes without unexpectedly deleting or marking important mail.

The primary goal is to find low-value senders and messages that are good candidates for bulk cleanup. The application should index and review email safely, group messages by sender and organizational affiliation, and build a reviewable disposition queue. Online inbox changes should happen only after the mail owner explicitly approves and executes the proposed actions.

The system will manage more than one inbox. Each inbox will have an isolated project folder containing its configuration, database, credentials, rules, and audit history.

## Goals

- Safely inspect years of inbox history.
- Preserve unread, deleted, and archived state during analysis.
- Group individual senders and organizations into useful sender records.
- Make it easy to keep, archive, trash, unsubscribe from, or block mail.
- Support Gmail and generic IMAP providers through a common workflow.
- Provide a fast browser-based review interface.
- Maintain an audit trail and support recovery when possible.
- Keep credentials and account data outside source control.

## Proposed Architecture

Mail-Stop will use a local backend and a thin browser UI:

```text
Mail-Stop/
  src/
    workers/
      sync.ts        # Read-only inbox ingestion
      classify.ts    # Sender grouping and classification
      execute.ts     # Approved live inbox actions
    server.ts        # Local API
    web/             # Browser review UI
  projects/
    account-name/
      config.json
      credentials.json
      inbox.sqlite
      audit.log
```

### Worker and CLI

The Node.js/TypeScript workers run outside the browser. Commands may include:

```text
mail-stop sync --project account-name
mail-stop review --project account-name
mail-stop execute --project account-name --dry-run
```

The sync worker reads metadata and stores it locally. The classify worker updates sender groups and suggested dispositions. The execute worker applies only approved actions to the live inbox.

### Local API Server

A local Express or Fastify server will provide the browser UI and a small REST API:

- `GET /api/projects` - list configured inbox projects.
- `GET /api/:project/senders` - list sender groups and summary statistics.
- `GET /api/:project/senders/:sender/messages` - inspect recent subjects and dates.
- `POST /api/:project/disposition` - save a mail owner's disposition decision.

The server should bind only to localhost and keep OAuth credentials and provider secrets out of browser code.

### Browser UI

The browser UI is a review and decision tool, not a worker process. A lightweight TypeScript application using HTML/CSS or Vite is sufficient.

Useful UI features include:

- Sender summary table.
- Organization and individual sender filters.
- Search and sort controls.
- Sender drill-down with recent subjects and dates.
- Bulk selection.
- Keyboard shortcuts for keep, archive, trash, unsubscribe, and block.
- Confidence and safety indicators.
- Sensitive-mail warnings.
- Two-step confirmation before live actions run.

## Inbox Isolation

Each inbox has its own project folder. The project folder should contain:

- Provider and account settings.
- OAuth tokens or IMAP app passwords.
- Sender and message indexes.
- Rules and protected-sender lists.
- Disposition queue.
- Live-action audit log.
- Optional backups or exported reports.

Each project's SQLite database should be independent so that messages, decisions, and audit history cannot accidentally cross between accounts.

## Sync and Indexing Requirements

| Requirement | Priority | Implementation notes |
|---|---:|---|
| Read-only metadata fetching | High | Use IMAP `BODY.PEEK[]` or provider metadata APIs so unread state is not changed. |
| Incremental synchronization | High | Store UID validity and the latest synced UID for IMAP, or the provider history checkpoint. Resume interrupted imports. |
| Metadata-first indexing | High | Fetch headers such as From, To, Subject, Date, Message-ID, List-Unsubscribe, and List-ID before message bodies or attachments. |
| Large inbox support | High | Stream and batch incoming records; avoid loading the entire mailbox into memory. |
| Retry and backoff | High | Respect IMAP throttling and provider rate limits, including HTTP 429 responses. |
| Sync checkpoint | High | Persist progress after each safe batch so a crash does not force a full restart. |
| Sent-mail analysis | High | Analyze the provider's Sent folder with `mail-stop analyze <account> --sent-mail`; resolve its IMAP path from special-use metadata rather than relying on a web UI label. Contact matching can be added as another evidence source. |

The initial sync should not alter mailbox state. Fetching an email must not mark it read, move it, delete it, or add labels.

## Sender Grouping

Sender grouping should support both exact addresses and organization-level identities.

### Tier 1: Exact sender

Index the exact normalized From address:

- `deals@promo.store.com`
- `receipts@orders.store.com`

Users must be able to keep or act on an exact address independently of the rest of an organization.

### Tier 2: Organization or root domain

Collapse related subdomains under the registered root domain where appropriate:

- `promo.store.com`
- `orders.store.com`
- `store.com`

Use an eTLD+1 library such as `tldts` or `psl` rather than splitting domains at the first dot.
Treat the domain as affiliation evidence, not proof that every sender is an organization or a known person. A known human who writes on an organization's behalf can have both Person and Organization-affiliation labels.

### Tier 3: Brand and service identifiers

Where the domain or display name varies, use additional stable signals:

- Normalized From display name.
- `List-ID` header.
- Common organizational sending providers.
- Existing reply or sent-mail relationships.
- Shared reply-to or unsubscribe domains.

Grouping must remain reversible and editable. The UI should allow a mail owner to split, merge, keep, or override a suggested organization.

## Classification

For each sender or sender group, calculate:

- Total message count.
- Unread count and unread percentage.
- First-seen and latest-received dates.
- Last read date.
- Number and frequency of replies.
- Whether the sender appears in Sent Mail or contacts.
- Whether bulk-mail headers are present.
- Whether a List-Unsubscribe option is available.
- Whether sensitive keywords appear in subjects.
- Whether the organization address uses common noreply, newsletter, deals, or receipt patterns.

### Non-exclusive classification labels

Labels describe separate facts and may coexist; do not force a sender into one mutually exclusive category:

| Dimension | Example labels | Meaning |
|---|---|---|
| Identity | Person, Organization, Unknown | Person means a known individual supported by relationship evidence. Organization describes the sender's affiliation or role; a known person may also be affiliated with an organization. |
| Sector | Government/state, Healthcare/medical, Legal, Education, Financial, Sales/marketing, Travel, Insurance, Dining | Domain and bounded message clues about the organization or service. These do not alone prove that a sender is known or safe. Dining is its own sector; promotional behavior can coexist with it. |
| Relationship | Known contact, Personal correspondence | Evidence from exact Sent matching or direct personal-conversation content. A name alone is not enough. |
| Mail behavior | Bulk, Newsletter/promotion, Transactional | Message-pattern labels that can apply together. |
| Review/risk | Sensitive review, Spam/suspicious | Caution signals; they do not themselves choose a mailbox action. |

Manual choices should override future guesses for the corresponding label, without erasing other labels. Disposition remains a separate, single action selected for review.

Never treat classification as a final action. Initial suggestions can be used to sort the review queue, but the mail owner must approve live changes.

## Safety and Sensitive Mail

The system must protect potentially important mail from aggressive bulk cleanup.

Protect or require manual review for subjects containing terms such as:

- Receipt
- Invoice
- Tax
- Statement
- Password
- Verification
- Warranty
- Flight
- Reservation
- Shipment
- Medical
- Legal

Additional safety rules:

- Never unsubscribe from suspected spoofed or malicious senders automatically.
- Do not follow unsubscribe links from spam or phishing mail.
- Prefer archiving or staging labels before deletion.
- Require a permanent-delete option that is explicitly enabled.
- Support undo where the provider permits it.
- Keep an append-only action ledger for every live mutation.
- Record the previous folder, label, or read state before changing a message.

## Disposition Model

Each sender may have a pending or applied disposition:

| Disposition | Meaning |
|---|---|
| KEEP | Preserve and exclude from cleanup actions. |
| ARCHIVE | Remove from the inbox view but retain the mail. |
| TRASH | Move messages to the provider trash folder. |
| UNSUBSCRIBE | Use the legal unsubscribe mechanism if available. |
| BLOCK | Queue a manual provider block-list action. When live execution is implemented, also move the sender's existing messages to Trash. |

### Disposition and action status

The disposition is the owner's editable choice (`PENDING`, `KEEP`, `ARCHIVE`, `TRASH`, `UNSUBSCRIBE`, or `BLOCK`). A separate action status records execution:

- `NONE`: no live action is queued (including `PENDING` and `KEEP`).
- `QUEUED`: the owner selected an action and it has not been applied.
- `PARTIAL`: eligible messages were handled, but protected or uncertain records remain.
- `APPLIED`: all currently indexed eligible messages were handled.

A saved disposition must remain editable until the execution worker begins processing it.

## Unsubscribe Handling

Parse the `List-Unsubscribe` header and identify:

- `mailto:` unsubscribe addresses.
- HTTPS unsubscribe URLs.
- RFC 8058 one-click HTTP POST support.
- Whether browser interaction is needed.

The system should distinguish manual unsubscribe links from silent one-click support. Automated unsubscribe requests should be limited to legitimate bulk senders.

## Live Execution

Before execution:

1. Default to dry-run: make no mailbox changes and display the exact proposed actions, affected counts, and exclusions.
2. Require an explicit `--execute` option and typed `EXECUTE` confirmation before any live mailbox mutation.
3. Use only locally indexed folder/UID records and verify folder UIDVALIDITY and the live sender address.
4. Re-fetch messages and recheck stored plus fresh protected terms immediately before moving.
5. Move only queued TRASH and BLOCK messages to a safely resolved Trash folder; ARCHIVE remains deferred.
6. Record successful and skipped outcomes in the local action audit log and retain APPLIED/PARTIAL queue status.

During execution:

- Batch operations where the provider supports batching.
- Throttle work below provider limits.
- Retry transient failures with exponential backoff.
- Stop or pause on repeated authentication or permission errors.
- Store an audit entry for every action.
- Treat `BLOCK` as moving the sender's existing messages to Trash; provider-side blocking remains a manual action in the vendor UI.

Live cleanup should move mail to the provider's **Trash** by default. Permanent deletion must require a separate explicit option and confirmation.

## Reporting

The application should produce:

- Sender summaries sorted by volume or unread percentage.
- Total and unread message counts.
- First-seen and most recent dates.
- Sender classification and confidence.
- Exact-address subgroups within organization groups.
- Sensitive keyword matches.
- Proposed and approved dispositions.
- Execution success, failure, and retry status.

Reports may be displayed in the browser and exported as CSV or HTML.

The browser UI should include a dedicated manual-block report listing each sender queued as `BLOCK`, its exact addresses, and its indexed message count. This report guides the owner through adding addresses to the provider's block list; Mail-Stop must not imply it performed that provider-side action.

## Security and Credentials

Use provider OAuth where available. Gmail may use the Gmail API with OAuth. AOL/Verizon and other providers may use IMAP with app passwords.

Credential storage requirements:

- Never commit credentials or refresh tokens.
- Store credentials outside source control.
- Restrict credential files to the account owner.
- Prefer OS keychain integration where practical.
- Use separate credentials and projects for different accounts.
- Log account operations without exposing secrets.

## Technology Stack

The initial implementation can use:

- Node.js
- TypeScript
- Local HTML/CSS or Vite
- Express or Fastify
- SQLite with `better-sqlite3`
- Gmail API SDK for Gmail
- ImapFlow for generic IMAP inboxes
- `tldts` or `psl` for root-domain grouping

Using IMAP as the primary protocol provides a single workflow for Gmail, AOL/Verizon, and other providers that support it.

## Recommended Delivery Phases

### Phase 1: Read-only Inbox Index

- Create project folders.
- Configure Gmail or IMAP credentials.
- Fetch metadata without changing read state.
- Store messages and sender summaries in SQLite.
- Preserve sync checkpoints.

### Phase 2: Sender Review

- Build organization and individual sender grouping.
- Generate sender statistics and classifications.
- Add the sender drill-down dashboard.
- Support keep, archive, trash, unsubscribe, and block decisions.

### Phase 3: Controlled Execution

- Build the approval queue.
- Make dry-run previews the default; require an explicit live-execution option.
- Apply a staging label or archive before destructive actions.
- Prefer Trash for live bulk cleanup; gate permanent deletion separately.
- Add retries, audit logs, and rollback records.

### Phase 4: Rules and Automation

- Add per-sender protected rules.
- Add organization-level exceptions.
- Add keyword safeguards.
- Allow cautiously approved future-rules after users understand their behavior.

## Prioritized Implementation Backlog

| Order | Work item | Priority | Status | Notes |
|---:|---|---|---|---|
| 1 | Multi-label identity and affiliation | High | Complete | Added independent identity, sector, relationship, and behavior facets; migrated legacy tags; and preserve each manually selected facet across re-analysis. Known people can also carry organization affiliation. |
| 2 | Classifier calibration from owner data | High | In progress | Use the read-only `classification-feedback --verbose` report to compare owner tags with suggestions. Continue tuning domain, subject, personal-conversation, legal, government/state, healthcare, education, financial, sales/marketing, travel, insurance, and dining signals. |
| 3 | Low-hanging-fruit cleanup candidates | High | Planned | Prioritize high-volume bulk/promotional or clearly unwanted senders, low engagement, and other reviewable evidence while protecting known contacts and sensitive mail. |
| 4 | Dry-run bulk cleanup review | High | Complete | The UI's queued-action preview uses local indexed records, lists per-sender operations and counts, excludes sensitive-term messages from archive/trash moves, and makes no mailbox or provider changes. |
| 5 | Explicit live cleanup | High | Complete | `execute <account>` is preview-only by default. Live TRASH and BLOCK-to-TRASH require `--execute` plus typed confirmation; execution is limited to indexed folder/UID records, validates UIDVALIDITY and sender identity, rechecks protected terms, and records an audit result. ARCHIVE and permanent deletion remain deferred. |
| 6 | Reliable read-only synchronization | High | Planned | Complete incremental checkpoints, large-inbox batching, read-only body fetching, and provider-aware retry/backoff. |
| 7 | Manual block report and Trash behavior | Medium | Complete | The UI report keeps `BLOCK` sender addresses visible for manual vendor block-list entry. Explicit CLI execution moves eligible existing messages to Trash; provider blocking is not automated. |
| 8 | Unsubscribe handling | Medium | Planned | Parse supported unsubscribe mechanisms and distinguish safe one-click handling from manual browser interaction. |
| 9 | Sender reports | Medium | Planned | Add sortable/exportable sender statistics, classification confidence, sensitive matches, and action status. |

## Open Design Decisions

- Whether Gmail should use the Gmail API or IMAP exclusively.
- Which provider-specific instructions to show alongside addresses in the manual block report.
- Whether the staging folder or label should be provider-specific.
- Whether sender merger and split controls are part of the initial UI.
- Whether rule automation should be opt-in per sender or enabled only after review.
