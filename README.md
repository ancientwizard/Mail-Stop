# Mail-Stop

A local-first inbox cleanup application for Gmail and IMAP mailboxes.

## Development

```
npm install
npm run dev
```

- Web UI: http://localhost:5151
- Local API: http://localhost:3001

The UI lists configured inbox projects and displays sender groups from each project's SQLite index. Selecting a sender shows up to 50 recent messages with indexed headers and signals. Click a message to fetch a bounded, read-only preview from IMAP in a floating left-side panel; the fetched content is not stored locally. Run `analyze` for an account before opening the dashboard. Review choices are stored locally and do not apply live mailbox actions.

The **Filing rules** page stores named, per-inbox rules in the local SQLite database. Its preview matches indexed sender addresses, subjects, and received dates, and displays each message UID alongside its sender and subject for selection with `skill prepare`. Repeated positive “contains” conditions on the same field match if any value is present; other conditions, including exclusions and criteria on separate fields, must all match. Received dates can use calendar cutoffs or relative ages in weeks. Destination templates can include `{YYYY}` or `{YYYY-MM}` to resolve date-based folder names. The UI is preview-only; use the CLI to apply a saved rule. Overlap detection—identifying messages that match multiple saved rules—is a future safeguard before applying multiple rules.

While `npm run dev` is running, press `h` for the controls, `o` to open the UI in your default browser, `r` to restart both development servers, or `q` to stop them and quit.

## Commands

```
npm test
npm run build
```

## CLI

The CLI works without starting the browser UI.

`skill list` discovers skills with a `SKILL.md` under `ai-skill/`. `skill prepare <account> --messages <uids> [--folder <path>]` selects already indexed messages by IMAP UID and prints one JSON request matching the local email-triage request schema. UIDs are scoped to the selected folder (default `INBOX`), are kept in the order supplied, and must all exist in the local index. This preparation step is provider-independent, does not contact an AI service or mailbox, and lets you inspect the exact request that `skill run` would submit.

Before the first run, sign in with `npm run copilot:login`. This starts the official Copilot CLI's OAuth login flow and saves authentication locally; the Copilot CLI must be installed and available on `PATH`. Signing in is separate from an AI conversation session.

`skill run <account> --messages <uids> [--folder <path>] [--provider copilot] [--model <id>] [--output <directory>]` sends the selected request to GitHub Copilot using the locally signed-in Copilot account. Before sending, it shows a short disclosure and asks for `y`/`yes` (default `no`) in an interactive terminal. Sender, subject, distilled body text, links, and selected headers are sent; raw HTML, image bytes, credentials, and mailbox actions are not sent or enabled. Each run creates a separate temporary session (not this VS Code chat) and deletes its session history after the run, while reusing the local sign-in. The validated result is printed as JSON; `--output ./tmp` also writes `email-triage-<request-id>.json` in that directory without overwriting an existing file.

```
npm run mail-stop -- menu
npm run mail-stop -- account add Example --email demo@gmail.com
npm run mail-stop -- credentials set Example --username demo@gmail.com --password-env MAIL_STOP_PASSWORD
npm run mail-stop -- analyze Example --folder INBOX --limit 1000
npm run mail-stop -- folder status Example "INBOX" --senders
npm run mail-stop -- folder create Example "Taxes/2025"
npm run mail-stop -- folder remove Example "Taxes/2025"
npm run mail-stop -- folder remove Example "Taxes/2025" --move-contents-to-trash
npm run mail-stop -- filing-rule list Example
npm run mail-stop -- filing-rule run Example 1
npm run mail-stop -- filing-rule run Example 1 --execute
npm run mail-stop -- reset-email Example --force
npm run mail-stop -- execute Example
npm run mail-stop -- execute Example --execute
npm run mail-stop -- classification-feedback --verbose
npm run mail-stop -- status Example

npm run mail-stop -- skill list
npm run mail-stop -- skill prepare Example --messages 120,118 --folder INBOX
npm run copilot:login
npm run mail-stop -- skill run Example --messages 120,118 --folder INBOX --output ./tmp
```

`analyze` connects to the configured IMAP server and scans all remaining messages in the selected folder by default, saving results to the local index. Each run reports the oldest and newest valid received dates among messages it processed, in UTC. If a message's IMAP envelope date is unavailable, invalid, or implausibly far in the future, analysis uses the IMAP server's `INTERNALDATE` when valid and emits a warning; if neither date is usable, the message is indexed without a date. Use `--limit <count>` to cap one run to that many messages; the scan checkpoints by UID and accounts for gaps in UID values. Rerun the command to continue from its saved checkpoint. Use `--reprocess` to fetch the entire folder from IMAP again and refresh its analysis; this is not a local-only operation. Analysis does not move or delete mailbox messages. Use `--folder "<IMAP path>"` to analyze another server-listed folder (each folder has its own checkpoint). For example:

```
npm run mail-stop -- analyze Example --folder "Purchases" --limit 1000
npm run mail-stop -- analyze Example --folder "[Gmail]/Spam" --limit 1000
npm run mail-stop -- analyze Example --folder "[Gmail]/Trash" --limit 1000
```

Folder paths vary by provider and mailbox; use the exact IMAP path the server exposes.

`folder status` and `folder create` connect to the configured IMAP server. Status reports whether the exact folder exists and its live message count; `--senders` additionally scans message headers to count messages by sender. Nested `folder create` explicitly creates intermediate parent folders first (except Gmail's `[Gmail]` namespace root), so an empty parent remains after its last child is removed. If a server still reports a parent as non-selectable, creation stops with an error. `folder remove` requires an interactive confirmation, refuses non-empty folders by default, and will not remove a folder with child folders. To empty a folder first, pass `--move-contents-to-trash`; Mail-Stop resolves the server's Trash folder, reports the message count, requires you to type the exact folder path, then moves messages in batches. It removes the folder only after confirming it is empty. If the folder changes after confirmation or any move cannot be verified, removal stops. `--trash-folder` can specify an exact Trash path if autodetection is ambiguous. These commands operate on the live mailbox and do not depend on or update the local index.

`status <account>` shows the local index summary and lists folders currently reported by the live IMAP server. It therefore requires working IMAP credentials and a server connection; it does not change the mailbox.

`filing-rule list <account>` lists saved per-account rules and their numeric IDs. `filing-rule run <account> <id>` defaults to a read-only preview based on indexed messages and checks live IMAP folders to report which destination folders would need creation. It considers indexed messages from all folders, not only INBOX; analyze the relevant source folders first to include new mail. Add `--execute` to recheck indexed UIDs and UIDVALIDITY against IMAP, re-evaluate the saved sender/subject/date criteria, ask for typed confirmation (`EXECUTE <id>`), create required destination folders, then move verified matches. Messages that are missing, no longer match, or cannot resolve a date-based destination are skipped and reported. Successfully moved source UIDs are recorded locally so later rule previews do not propose them again; the source index rows are retained, and analyze the destination folder to index moved messages there. If a move partially succeeds, the command reports the moved count and asks you to verify the mailbox before retrying. The CLI and UI share the saved-rule matching and preview logic; the UI has no execute action yet.

`reset-email <name> --force` clears only the local indexed messages, sender groups (including manual tags and dispositions), sync checkpoints, sent-contact evidence, and filing-rule move records. It requires typing the exact account name; stop any running analysis for that account first. It does not connect to or change the mailbox; account settings, credentials, saved rules, and audit history are preserved. This resets SQLite records, not a secure forensic disk wipe; message bodies are not stored. Run `analyze` afterward for a first-time scan.

`execute` is preview-only by default: it reads the local index and does not connect to IMAP. Live execution requires both `--execute` and an interactive confirmation where you type `EXECUTE`. The first live release supports only queued `TRASH` and `BLOCK` (existing mail is moved to Trash); `ARCHIVE` remains preview-only, and provider blocking/unsubscribe remain manual. The command considers only indexed folder/UID records, verifies folder UIDVALIDITY and the live sender address, and re-fetches bounded message content to recheck protected terms immediately before moving. It fails closed if Trash cannot be identified; when needed, pass an exact server-listed path with `--trash-folder "<path>"`. Re-run `analyze <account>` before execution when you want mail received since the last index update included; execution never searches for unindexed mail.

TRASH sender groups can keep recent mail for 0, 2, 4, 6, or 8 weeks before it becomes eligible to move. The default is 0 weeks (immediate). Messages with unknown dates are kept; retained messages stay queued and can be moved by a later `execute` after they age past the selected threshold. This applies only to TRASH; BLOCK behavior is unchanged.

Successful moves and skipped protected messages are written to the local audit log. The sender group's action status becomes **APPLIED** or **PARTIAL**, or remains queued while TRASH messages are waiting to age past the selected threshold. Newly indexed messages from an applied sender are queued after a later analysis. No permanent deletion is performed.

`classification-feedback` compares manually saved sender tags with current suggestions and reports aggregate domain, subject, and stored content-signal clues. It reads local SQLite indexes only, does not connect to mail, and never prints full addresses, subjects, or message bodies. Add `--account Example` to inspect one account.

Sender tags are non-exclusive facets: identity/affiliation, sector, relationship, and behavior/risk. Existing single-choice tags are migrated into the corresponding facets. Manual selections override future suggestions independently for each facet; use **Use suggestions** to reset them.

Sector suggestions include government, healthcare, legal, education, financial, sales/marketing, travel, insurance, dining, and employment clues from sender domains and bounded message-text signals. Message bodies are not retained. The sender-list filter can show a disposition such as **Pending** or only groups tagged **Review (look again)**.

The UI's **Manual block report** lists sender groups marked **BLOCK**, their exact addresses, and indexed message counts for manual entry in the mail provider's block list. The report remains available after existing messages have been moved; provider-side blocking is always manual.

The UI's **Preview queued actions** is a read-only dry run based on indexed local message records. It shows proposed archive/trash counts, sensitive-term exclusions, manual block/unsubscribe steps, applied/partial status, and the index freshness timestamp. It does not connect to a mail provider or change mailbox state.

Gmail, AOL, and legacy Verizon addresses use inferred IMAP host defaults. For other providers, supply the provider and IMAP host explicitly:

```
npm run mail-stop -- account add personal --email user@verizon.net --provider imap --host imap.aol.com --port 993 --secure
```

Account configuration and SQLite data are stored under `projects/<name>/`. Credential files are excluded from Git and restricted to the account owner on supported platforms.

Account-specific data belongs under `projects/<account-name>/` and must not be committed.
