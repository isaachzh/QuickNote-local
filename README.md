# IsaacNote Local

A lightweight desktop notebook for capturing ideas without interrupting your workflow. Open the floating editor at your cursor with a global keyboard shortcut, write a quick note, and return to your work. The app keeps notes, versions and backups on your device.

![IsaacNote floating desktop editor](docs/desktop.png)

## Features

- Floating Electron window with a global shortcut, adjustable opacity and a system tray.
- Rich-text editing with headings, highlights, checklists, inline images and resizable tables.
- Search across notes, find text within the current note, drag to reorder, and change note icons.
- Automatic saving after one second of inactivity, with a five-second upper interval while typing. Switching notes or closing the desktop app flushes pending edits.
- Up to ten previous versions per note, including formatting and embedded images.
- Passphrase-protected local vault and encrypted portable backups. No account, API key or cloud service is required.
- Separate compact task widget for routines and to-dos.

## Quick start

Install [Node.js](https://nodejs.org/) 22.12 or newer. Download or clone this repository and open a terminal in the project folder. The initial dependency installation requires an internet connection.

```sh
npm ci
npm run desktop
```

On first launch, create a passphrase of at least ten characters and confirm it. Choose a long, unique passphrase and keep it somewhere secure. Create your first note and start typing. IsaacNote starts with an empty vault.

![First-launch vault setup](docs/lock.png)

### Desktop shortcuts

| Shortcut | Action |
| --- | --- |
| Alt+Q | Toggle the floating note editor at the cursor |
| Alt+W | Toggle the task widget |
| Ctrl+P | Search notes |
| Ctrl+F | Find within the current note |
| Ctrl+Shift+C | Copy the current note |

The tray menu also opens the notebook and task widget and lets you quit the application. Lock the vault from Settings before leaving your computer unattended. Hiding the window keeps the vault unlocked for quick access. If another app already owns a global shortcut, close that app or use the tray menu.

### Browser edition

The same editor can run locally in a browser, with no native floating window, global shortcuts or task widget.

```sh
npm start
```

Open [http://127.0.0.1:5189](http://127.0.0.1:5189). The browser and desktop maintain separate vaults. Keep the same browser profile and URL, and use encrypted export and restore to transfer notes between them.

![Original editor in the browser](docs/editor.png)

## How to use the notebook

1. Open the sidebar and select **New Entry** to add a note. Click the title to rename it or the icon to change its appearance.
2. Type in the editor, select text to access formatting controls, and paste images directly into notes. Images are embedded locally.
3. Select **Version History** in the header to view earlier saved versions. Restore the version you want after confirming.
4. Open **Settings** to change the editor appearance, lock the vault, export a backup or restore an encrypted backup.

## Backups and recovery

- **Export encrypted backup** creates a portable JSON archive containing all notes and their version history. Copy it to a separate trusted drive for protection against device failure.
- The desktop app also keeps two rotating encrypted vault snapshots in its own application data directory. Use **Open encrypted backup folder** in the sidebar to find them.
- **Restore encrypted backup** accepts an exported file. **Restore desktop backup** loads the latest available desktop snapshot. Enter the passphrase used by that backup. The app validates its contents before replacing the current vault.
- Use the original vault passphrase to open saved data. There is no password reset service. Clearing browser site data or deleting the desktop application data removes that vault, so keep independent encrypted backups.
- Autosave protects normal note switches and clean shutdowns. Sudden hardware failure or force-quitting before data is written can still lose the most recent edit.

## Architecture and data protection

| Layer | Implementation |
| --- | --- |
| Editor | React, TipTap, Vite |
| Desktop shell | Electron, isolated renderer and restricted IPC |
| Document storage | IndexedDB, transactional note and version updates |
| Encryption | Web Crypto AES-256-GCM with random nonces and record authentication. Passphrase-derived keys use PBKDF2-SHA256 with 600,000 iterations. |
| Backups | Authenticated encrypted archives, atomically validated on import |
| Tasks | Separate local task data protected using the operating system's secure storage. Disabled where secure storage is unavailable. |

The vault encrypts note titles, content and prior versions before writing them to disk. Local record IDs, ordering, icons and timestamps may be visible as metadata. Portable vault archives encrypt the full snapshot. The editor blocks remote connections and external image resources. The desktop release uses its own application data directory and never opens a different installed notebook's data. Encryption protects data at rest, while an unlocked vault and a compromised operating system can expose its contents. All screenshots in this repository use fictional example notes.

## Development and verification

```sh
npm test
npm run build
npm audit
```

The automated tests cover passphrase authentication, tampered ciphertext, concurrent saves, encrypted version recovery, blank note persistence, backup validation, atomic restore and encrypted task persistence. The desktop runtime loads only its bundled assets. The browser preview binds to the local loopback interface.

### Project layout

```text
src/                  React editor and note interface
src/lib/              Local storage, encryption and recovery
electron/             Desktop window, task widget and IPC
tests/                Automated storage and security tests
docs/                 Example application screenshots
```
