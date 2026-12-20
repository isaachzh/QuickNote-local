/* global require */
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('taskAPI', {
  get: () => ipcRenderer.invoke('tasks:get'),
  action: (action, payload) => ipcRenderer.invoke('tasks:action', action, payload),
  collapse: () => ipcRenderer.send('hud:collapse'),
  expand: () => ipcRenderer.send('hud:expand'),
  snooze: () => ipcRenderer.send('hud:snooze'),
  hide: () => ipcRenderer.send('hud:hide'),
  dragStart: (p) => ipcRenderer.send('hud:dragStart', p),
  dragMove: (p) => ipcRenderer.send('hud:dragMove', p),
  dragEnd: () => ipcRenderer.send('hud:dragEnd'),
  onAnim: (callback) => {
    const listener = (event, size) => callback(size);
    ipcRenderer.on('hud:anim', listener);
    return () => ipcRenderer.removeListener('hud:anim', listener);
  },
  onState: (callback) => {
    const listener = (event, state) => callback(state);
    ipcRenderer.on('hud:state', listener);
    return () => ipcRenderer.removeListener('hud:state', listener);
  },
});
