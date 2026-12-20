# IsaacNote Local

A lightweight desktop notebook for capturing ideas without interrupting your workflow. Press **Alt+Q** to open the floating editor at your cursor, write a quick note and return to your work. The app keeps notes, versions and encrypted backups on your device.

![IsaacNote floating desktop editor](docs/desktop.png)

## Features

- Floating Electron window with a global shortcut, adjustable opacity and a system tray.
- Rich-text editing with headings, highlights, checklists, inline images and resizable tables.
- Search across notes, find text within the current note, drag to reorder, and change note icons.
- Automatic saving after one second of inactivity, with a five-second upper interval while typing. Switching notes or closing the desktop app flushes pending edits.
- Up to ten previous versions per note, including formatting and embedded images.
- Passphrase-protected local vault and encrypted portable backups. No account, API key or cloud service is required.
- Separate compact task widget for routines and to-dos.

## Getting started

You need [Node.js](https://nodejs.org/) 22.12 or newer and an internet connection for the first setup. Node.js also installs npm, the tool used to download the app's dependencies.

1. Install Node.js from the official website.
2. On this GitHub page, select **Code → Download ZIP**. Extract the ZIP file and open the folder containing `package.json`.
3. Open a terminal in that folder. On Windows, click the File Explorer address bar, type `cmd` and press Enter. On macOS or Linux, open Terminal, type `cd` followed by a space, drag the folder into Terminal and press Enter.
4. Run the command below and wait for it to finish. You only need to do this after downloading the project or updating its dependencies.

   ```sh
   npm ci
   ```

5. Run the next command to build and launch the desktop notebook.

   ```sh
   npm run desktop
   ```

The notebook window will open. Keep the terminal running while you use IsaacNote. If the window is hidden, press **Alt+Q** or open it from the system tray (the small icons beside the clock on Windows).

### Create your first note

1. On the welcome screen, enter a new passphrase of at least ten characters, confirm it and select **Create & unlock**. Keep this passphrase safe because it cannot be reset.
2. Select **Create your first note**. Click the note title to rename it, for example, `Project ideas`.
3. Type a few lines, then select text to apply formatting. The note saves automatically as you work.
4. Press **Alt+Q** to hide the notebook and press it again to reopen it. When you finish, use **Quit** from the tray menu so the app can save any remaining changes.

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

The same editor can run locally in a browser. Complete the installation steps above, then run this command in the project folder for the browser edition.

```sh
npm start
```

Open [http://127.0.0.1:5189](http://127.0.0.1:5189). The floating window, global shortcuts and task widget are desktop-only features. Press **Ctrl+C** in the terminal to stop the browser edition. The browser and desktop maintain separate vaults. Keep the same browser profile and URL, and use encrypted export and restore to transfer notes between them.

![Original editor in the browser](docs/editor.png)

## Organise and manage notes

- Open the sidebar and select **New Entry** to add another note. Click the note icon to change its appearance, or drag notes in the sidebar to reorder them.
- Paste images directly into the editor. Images are embedded locally.
- Select **Version History** in the header to view earlier saved versions, then confirm the version you want to restore.
- Open **Settings** to change the editor appearance, lock the vault or manage backups.

## Back up and restore your notes

1. Open **Settings → Export encrypted backup** and save the JSON backup file. It contains all notes and their version history. Keep a copy on a separate trusted drive.
2. To recover your notes, choose **Restore encrypted backup** and select the saved file. Enter the passphrase you used to protect that backup. The app verifies the backup before replacing the current vault.
3. On desktop, **Open encrypted backup folder** in the sidebar shows the two rotating local backup snapshots. Use **Restore desktop backup** to load the latest available snapshot.

Keep your passphrase and encrypted backups safe. Clearing browser site data or deleting the desktop application data removes that vault. Autosave protects normal note switches and clean shutdowns. A sudden hardware failure or force-quit before the latest change is saved can still lose that edit.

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
