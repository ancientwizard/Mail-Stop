# Mail-Stop

A local-first inbox cleanup application for Gmail and IMAP mailboxes.

## Development

```
npm install
npm run dev
```

- Web UI: http://localhost:5173
- Local API: http://localhost:3001

The UI lists configured inbox projects and displays sender groups from each project's SQLite index. Selecting a sender shows up to eight recent indexed subjects, dates, unread state, and sensitive-keyword warnings. Run `analyze` for an account before opening the dashboard. These previews use indexed headers only; review choices are stored locally and do not apply live mailbox actions.

## Commands

```
npm test
npm run build
```

## CLI

The CLI works without starting the browser UI.

```
npm run mail-stop -- menu
npm run mail-stop -- account add Example --email demo@gmail.com
npm run mail-stop -- credentials set Example --username demo@gmail.com --password-env MAIL_STOP_PASSWORD
npm run mail-stop -- analyze Example --folder INBOX --limit 1000
npm run mail-stop -- execute Example
npm run mail-stop -- execute Example --execute
npm run mail-stop -- classification-feedback --verbose
npm run mail-stop -- status Example
```

`execute` is preview-only by default: it reads the local index and does not connect to IMAP. Live execution requires both `--execute` and an interactive confirmation where you type `EXECUTE`. The first live release supports only queued `TRASH` and `BLOCK` (existing mail is moved to Trash); `ARCHIVE` remains preview-only, and provider blocking/unsubscribe remain manual. The command considers only indexed folder/UID records, verifies folder UIDVALIDITY and the live sender address, and re-fetches bounded message content to recheck protected terms immediately before moving. It fails closed if Trash cannot be identified; when needed, pass an exact server-listed path with `--trash-folder "<path>"`. Re-run `analyze <account>` before execution when you want mail received since the last index update included; execution never searches for unindexed mail.

Successful moves and skipped protected messages are written to the local audit log. The sender group's action status becomes **APPLIED** or **PARTIAL**; newly indexed messages from an applied sender are queued after a later analysis. No permanent deletion is performed.

`classification-feedback` compares manually saved sender tags with current suggestions and reports aggregate domain, subject, and stored content-signal clues. It reads local SQLite indexes only, does not connect to mail, and never prints full addresses, subjects, or message bodies. Add `--account Example` to inspect one account.

Sender tags are non-exclusive facets: identity/affiliation, sector, relationship, and behavior/risk. Existing single-choice tags are migrated into the corresponding facets. Manual selections override future suggestions independently for each facet; use **Use suggestions** to reset them.

Sector suggestions include government, healthcare, legal, education, financial, sales/marketing, travel, insurance, and dining clues from sender domains and bounded message-text signals. Message bodies are not retained. The sender-list filter can show a disposition such as **Pending** or only groups tagged **Review (look again)**.

The UI's **Manual block report** lists sender groups marked **BLOCK**, their exact addresses, and indexed message counts for manual entry in the mail provider's block list. The report remains available after existing messages have been moved; provider-side blocking is always manual.

The UI's **Preview queued actions** is a read-only dry run based on indexed local message records. It shows proposed archive/trash counts, sensitive-term exclusions, manual block/unsubscribe steps, applied/partial status, and the index freshness timestamp. It does not connect to a mail provider or change mailbox state.

Gmail, AOL, and legacy Verizon addresses use inferred IMAP host defaults. For other providers, supply the provider and IMAP host explicitly:

```
npm run mail-stop -- account add personal --email user@verizon.net --provider imap --host imap.aol.com --port 993 --secure
```

Account configuration and SQLite data are stored under `projects/<name>/`. Credential files are excluded from Git and restricted to the account owner on supported platforms.

Account-specific data belongs under `projects/<account-name>/` and must not be committed.
