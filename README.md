# QuickNote

**A floating notebook for thoughts you want to capture without leaving what you are doing.**

QuickNote is a local-first desktop notepad for students, developers and anyone who frequently switches between documents, research or meetings. Instead of hunting for a notebook window, use a keyboard shortcut of your choice to bring a compact editor to your cursor, write an idea and hide it again. Your notes stay saved on your device.

**Stack:** Electron · React · TipTap · IndexedDB · Web Crypto

![QuickNote's floating desktop notebook with a sample project checklist](docs/desktop.png)

[Get started](#getting-started) · [Desktop shortcuts](#desktop-shortcuts) · [Data protection](#architecture-and-data-protection)

## Why QuickNote?

### Capture an idea in seconds

Choose your own global shortcut the first time you launch the desktop app, either by pressing your preferred combination or typing it. QuickNote opens above your current window, and the same combination hides it again after pending edits are saved. Adjust the window opacity, resize the editor, or use the tray icon without a keyboard shortcut. If another application already owns your combination, QuickNote tells you and keeps your previous working shortcut.

![QuickNote first-launch shortcut chooser](docs/shortcut-setup.png)

*Desktop renderer preview of the shortcut chooser.*

Change your shortcut whenever you like in Settings, without reinstalling the app.

![QuickNote Preferences showing the saved global shortcut and Change shortcut button](docs/shortcut-settings.png)

*Desktop renderer preview of shortcut preferences.*

### Turn quick notes into a useful notebook

Create separate entries for a meeting, a project or an idea. Format text with headings, highlights, lists and checkboxes, add screenshots or inline images, and organise structured details in tables. Search across your notes or find text within the current document. Drag entries into the order that makes sense for your workflow and customise their icons.

![Rich-text editor showing headings, bullet lists and a two-column table](docs/editor.png)

### Recover work without thinking about saving

Notes save automatically after one second of inactivity, or at most five seconds during continuous typing. Switching notes, hiding or cleanly quitting the desktop app flushes pending edits. Version History keeps up to ten older versions per note; restore a previous version if you accidentally replace a paragraph or image.

### Keep your notes private

The notebook uses a passphrase-protected local vault and encrypted portable backups. No account, API key or cloud database is required. Lock the vault when you step away; hiding the editor alone does not lock it. The desktop also includes a separate compact task widget for recurring routines and to-dos.

## Engineering highlights

- **Desktop integration:** Electron registers a user-selected system-wide shortcut, preserves an existing working shortcut if registration fails, and offers tray-only operation.
- **Reliable edits:** Debounced saves and periodic checkpoints work with transactional IndexedDB note/version updates; normal note switches and desktop shutdown flush pending edits.
- **Local data protection:** AES-256-GCM encrypts note content and versions. A passphrase-derived key and authenticated archive format support backup verification and recovery.
- **Verification:** 12 automated tests passed, covering shortcut conflicts, persistence, encrypted storage and restored versions. Browser-renderer checks exercised first-launch setup, preference changes and encrypted autosave with a simulated desktop bridge. Native global-hotkey and existing-profile migration checks remain pending.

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

The notebook window will open. Keep the terminal running while you use QuickNote. On first launch, the shortcut field is empty. Press your preferred key combination (for example, Ctrl+Shift+N) in the field or type it, then select **Save shortcut**. Alternatively, choose **Use system tray only**. If the window is hidden, use your saved shortcut or the system tray (the small icons beside the clock on Windows).

### Create your first note

1. On the welcome screen, enter a new passphrase of at least ten characters, confirm it and select **Create & unlock**. Keep this passphrase safe because it cannot be reset.
2. Select **Create your first note**. Click the note title to rename it, for example, `Project ideas`.
3. Type a few lines, then select text to apply formatting. The note saves automatically as you work.
4. Press your chosen shortcut to hide and reopen the notebook, or use the tray menu. When you finish, use **Quit** from the tray menu so the app can save any remaining changes.

![First-launch vault setup](docs/lock.png)

### Desktop shortcuts

| Shortcut | Action |
| --- | --- |
| Your chosen shortcut | Toggle the floating note editor at the cursor |
| Alt+W | Toggle the task widget |
| Ctrl+P | Search notes |
| Ctrl+F | Find within the current note |
| Ctrl+Shift+C | Copy the current note |

The tray menu also opens the notebook and task widget and lets you quit the application. Lock the vault from Settings before leaving your computer unattended. Hiding the window keeps the vault unlocked for quick access. Change the notes shortcut at any time in **Settings → Change shortcut**, or from the locked screen. Use a modifier (Ctrl, Alt, Command/Win) with a letter, number, F1–F12 or Space; some common system/editor combinations and the separate Alt+W task shortcut are reserved. An unavailable combination leaves the last working setting in place. Choose **Use system tray only** to remove the global notes shortcut.

### Browser edition

The same editor can run locally in a browser. Complete the installation steps above, then run this command in the project folder for the browser edition.

```sh
npm start
```

Open [http://127.0.0.1:5189](http://127.0.0.1:5189). The floating window, global shortcuts and task widget are desktop-only features. Press **Ctrl+C** in the terminal to stop the browser edition. The browser and desktop maintain separate vaults. Keep the same browser profile and URL, and use encrypted export and restore to transfer notes between them.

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

The vault encrypts note titles, content and prior versions before writing them to disk. Local record IDs, ordering, icons and timestamps may be visible as metadata. Portable vault archives encrypt the full snapshot. The editor blocks remote connections and external image resources. QuickNote keeps the public edition's previous application-data directory, vault format and browser database identifiers for compatibility with existing IsaacNote Local notes and backups. It never opens a different installed notebook's data. Encryption protects data at rest, while an unlocked vault and a compromised operating system can expose its contents. All screenshots in this repository use fictional example notes.

## Development and verification

```sh
npm test
npm run build
npm audit
```

The automated tests cover shortcut validation, conflict handling and persistence, passphrase authentication, tampered ciphertext, concurrent saves, encrypted version recovery, blank note persistence, backup validation, atomic restore and encrypted task persistence. The desktop runtime loads only its bundled assets. The browser preview binds to the local loopback interface.

### Project layout

```text
src/                  React editor and note interface
src/lib/              Local storage, encryption and recovery
electron/             Desktop window, task widget and IPC
tests/                Automated storage and security tests
docs/                 Example application screenshots
```
