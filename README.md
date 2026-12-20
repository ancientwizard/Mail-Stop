# Mail-Stop

A local-first inbox cleanup application for Gmail and IMAP mailboxes.

## Development

```powershell
npm.cmd install
npm.cmd run dev
```

- Web UI: http://localhost:5173
- Local API: http://localhost:3001

## Commands

```powershell
npm.cmd test
npm.cmd run build
```

## CLI

The CLI works without starting the browser UI.

```powershell
npm.cmd run mail-stop -- menu
npm.cmd run mail-stop -- account add Lydia --email lmagoola62@gmail.com
npm.cmd run mail-stop -- credentials set lyida --username lyida@example.com --password-env MAIL_STOP_PASSWORD
npm.cmd run mail-stop -- analyze lyida --folder INBOX --limit 1000
npm.cmd run mail-stop -- status lyida
```

Gmail, AOL, and legacy Verizon addresses use inferred IMAP host defaults. For other providers, supply the provider and IMAP host explicitly:

```powershell
npm.cmd run mail-stop -- account add personal --email user@verizon.net --provider imap --host imap.aol.com --port 993 --secure
```

Account configuration and SQLite data are stored under `projects/<name>/`. Credential files are excluded from Git and restricted to the account owner on supported platforms.

Account-specific data belongs under `projects/<account-name>/` and must not be committed.
