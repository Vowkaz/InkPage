# InkPage

A document editor that runs on your computer, for you and for Claude. Write by hand, or ask: Claude makes the change, and the text that changed turns yellow. If you don't like it, undo it.

It opens and exports `.docx`, and uses the Claude subscription you already have, through [Claude Code](https://claude.com/claude-code). There is no API key. It is the sibling of [InkCell](https://github.com/Vowkaz/InkCell), which does the same for spreadsheets.

[Project page](https://vowkaz.github.io/InkPage/)

## Install

You need git, Node 22 or later, and Claude Code installed. If it is signed out, InkPage shows a button to sign in with your Claude account. To export PDFs, you also need LibreOffice.

```sh
curl -fsSL https://raw.githubusercontent.com/Vowkaz/InkPage/main/install.sh | sh
```

Then open http://localhost:4690.

The code goes to `~/inkpage`. On Linux with systemd, InkPage also starts right away and every time you sign in. On other systems, the installer ends by showing the command that starts it.

**To update**, run the same command again. **To choose the folder or the port**, put them before `sh`: `| INKPAGE_DIR=~/apps/inkpage PORT=5000 sh`.

## What it does

- **Two ways to start:** open a `.docx`, or begin with a blank page and write it yourself or ask Claude for the first draft.
- **Changes by request:** write, shorten, correct, reorganise, format. You can also just ask a question about the document. Select a passage to have the request apply only to it.
- **Editing by hand:** headings, fonts, colours, lists, links, alignment, spacing and indents, images, header and footer, find and replace. It saves by itself.
- **Images:** pull a corner or type the width, keep it in the line, wrap text around it, or put it in a corner of the page.
- **Right button:** a menu for images, tables, links and selected text, also with Shift+F10. Hold Shift for the menu of the browser.
- **Contracts and letters:** clauses numbered 1., 1.1., 1.1.1., places to sign, "Page X of Y", and tables with merged cells, fills and borders.
- **See what changed:** new text is yellow, and `[-]` shows what was removed.
- **Undo:** every change goes into the history, yours or Claude's. It keeps the last 200 versions.
- **Write together:** share a document by link, and see each other's text and cursor live. See [below](#share-a-document).
- **Web search:** off until you turn on **Web** for a request. You see the questions and the sources.
- **PDF:** made by LibreOffice, with the exact pages.

The interface speaks English, Portuguese, Chinese, Russian and Japanese, has light and dark themes, and fits a phone.

## What happens to your .docx

The original file is kept, and a paragraph you did not touch goes back to it exactly as it was. What InkPage cannot edit, such as a table of contents, an equation, a comment or a tracked change, stays in the file; some of it shows as a box you can move or delete.

- The screen shows one long page. Where each page really ends is only known in the PDF or in Word.
- Tables of contents and page numbers are updated by Word, not here. A page number you add shows as `#` on the screen, and as the number in the PDF and in Word.
- Old `.doc` files, files with a password and the rare "strict" `.docx` do not open. Save them as a normal `.docx` first.

## How a request works

1. Claude reads your request and the document, and writes a script.
2. The app runs the script on a copy, in an isolated interpreter with no files, network or shell.
3. Claude checks the result: what changed, and which numbers, dates and names are gone. If something is wrong, it corrects the script and tries again, up to 4 times.
4. If it is right, your document changes. If not, it stays as it was.

The Claude that reads your document has no tools: it can only answer with text. Web searches go to a separate Claude that never sees the document.

## Share a document

Open the document on the computer that runs InkPage, click **Share**, and send the link or show the QR code. Each person picks a name, with no sign-up.

- **The link opens only that document,** to read and edit or only to read. Whoever comes by it does not see your other documents, and cannot rename, delete or share this one.
- **Everyone writes at the same time,** even in the same paragraph. Ctrl+Z undoes only what you typed yourself. The history says who changed what, and undoing other people's changes asks first.
- **To ask Claude,** each person signs in with their own Claude account, on the page itself, and has their own conversation. In the history, others see that a request was made, but not what it said. Their sign-in is kept by Claude Code on this computer, apart from yours, and is erased when they sign out or lose access. Whoever controls this computer could reach it, so they should trust you. During a request, the document is locked for everyone.
- **The link stays the same** until you click **Stop sharing**, even if InkPage restarts. While InkPage is closed, nobody can get in. If the address of your computer changes, copy the link again. **New link** cuts off everyone who used the old one.
- **If the link does not open,** allow the port it shows (4691, one above the port of the app) in the firewall of this computer.

The link works on your own network, and the connection is not encrypted. For someone elsewhere, install [Tailscale](https://tailscale.com/download) on both sides, which encrypts it, and [share this computer with them](https://tailscale.com/kb/1084/sharing).

## Use it with a team

With **Turn on team mode**, at the bottom of the page on the computer that runs InkPage, everyone comes in with a name and a password. Whoever creates a document chooses who reads, edits or manages it, and a log says who opened what. See [docs/team.md](docs/team.md).

## Your data

- Documents are stored on your computer, in `~/.local/share/inkpage`.
- The text of the document is sent to Anthropic, through your account, only when you make a request.
- With **Web** on, the search questions also leave your computer, and they can mention what is in your document.
- Claude Code keeps its own local record of the conversations.

**Without team mode there is no sign-in.** Unless you share a document, the app only answers your own computer, but any program running on it can read, change and delete your documents.

## Manage the service

On Linux with systemd: `systemctl --user status inkpage` (or `start`, `stop`, `restart`), and `journalctl --user -u inkpage -f` for its log. `systemctl --user disable --now inkpage` stops it from starting on its own.

## Use it with an AI agent

An agent that runs commands on the same computer can create and edit documents. Give it [docs/agent.md](docs/agent.md).

## Settings

| Variable | What it changes | Default |
| --- | --- | --- |
| `PORT` | Port of the app. Shared documents use the next one | `4690` |
| `INKPAGE_DATA` | Folder of the documents | `~/.local/share/inkpage` |
| `INKPAGE_CLAUDE_BIN` | The `claude` command to run | `claude` |
| `INKPAGE_SOFFICE_BIN` | The LibreOffice command to run | `soffice` |
| `INKPAGE_HOST` | Address the server listens on | `127.0.0.1` |
| `INKPAGE_ALLOWED_HOSTS` | Other names or addresses you open it by, separated by commas | none |
| `INKPAGE_PROXY` | `1` when a proxy on this computer brings the others, in [team mode](docs/team.md#https) | none |

To share a document, use **Share**, which needs none of this. Without [team mode](docs/team.md), opening the whole app to the network has no encryption and no sign-in: anyone who reaches the port can use your documents and your Claude plan. Blocking other people, with a firewall, a VPN or a proxy with a password, is up to you.

## Development

`npm install`, then `npm run dev`. Stop the service first, because both use the same port.

- `npm test` and `npm run typecheck`: run both before sending a change. They do not use your Claude plan.
- `npm run probe`: checks that your real `claude` can write a document. It uses a little of your plan.
- `npx tsx scripts/roundtrip.ts FOLDER`: opens every `.docx` of a folder, and checks that nothing is lost on the way back.
- `npx tsx scripts/tokens.ts`: updates the colours after a change in `design-system/project/tokens.json`.

The project page is `docs/index.html`, published by GitHub Pages. It is written in Portuguese there; the other four languages are in `docs/texts.js`, so a change to a text goes in both.

## License

[GPL-3.0](LICENSE).
