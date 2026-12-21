/* global require */
const { contextBridge, ipcRenderer } = require('electron');

const flushCallbacks = new Map();
for (const kind of ['hide', 'quit']) {
  ipcRenderer.on('before-' + kind, async (_event, id) => {
    let success = false;
    try { success = (await flushCallbacks.get(kind)?.()) !== false; }
    catch { /* keep the window open */ }
    ipcRenderer.send('flush-ack', id, success);
  });
}
function onFlush(kind, callback) {
  if (typeof callback !== 'function') return () => {};
  flushCallbacks.set(kind, callback);
  return () => { if (flushCallbacks.get(kind) === callback) flushCallbacks.delete(kind); };
}
contextBridge.exposeInMainWorld('electronAPI', {
  onBeforeHide: callback => onFlush('hide', callback),
  onBeforeQuit: callback => onFlush('quit', callback),
  getNoteShortcut: () => ipcRenderer.invoke('shortcut:get'),
  setNoteShortcut: key => ipcRenderer.invoke('shortcut:set', key),
  closeWindow: () => ipcRenderer.send('close-window'),
  toggleMaximize: () => ipcRenderer.send('toggle-maximize'),
  setOpacity: (value) => ipcRenderer.send('set-opacity', value),
  isMaximized: () => ipcRenderer.invoke('is-maximized'),
  lightboxFullscreen: (on) => ipcRenderer.send('lightbox-fullscreen', on),
  onWindowState: (callback) => {
    const listener = (event, state) => callback(state);
    ipcRenderer.on('window-state', listener);
    return () => ipcRenderer.removeListener('window-state', listener);
  },
  // This bridge accepts encrypted vault envelopes only; no note IDs, paths or plaintext.
  saveEncryptedVault: archive => ipcRenderer.invoke('save-encrypted-vault', archive),
  loadEncryptedVault: () => ipcRenderer.invoke('load-encrypted-vault'),
  reloadVault: () => ipcRenderer.send('reload-vault'),
  exportEncryptedVault: archive => ipcRenderer.invoke('export-encrypted-vault', archive),
  openBackupFolder: () => ipcRenderer.invoke('open-backup-folder'),
});
