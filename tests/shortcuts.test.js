import test from 'node:test';
import assert from 'node:assert/strict';
import { shortcutFromKeyEvent } from '../src/lib/shortcutCapture.js';
import { normalizeShortcut, createShortcutController } from '../electron/shortcuts.js';
test('normalizes valid accelerators and reserves common commands', () => {
  assert.equal(normalizeShortcut('shift+ctrl+n'), 'Control+Shift+N');
  for (const invalid of ['Q', 'Shift+Q', 'Ctrl+Ctrl+Q', 'Alt+W', 'Ctrl+C', 'Alt+F4', 'Ctrl+Invalid', {}, 'Ctrl+']) assert.equal(normalizeShortcut(invalid), null);
});
test('first launch, conflicting registration, persistence, tray-only mode and restart', () => {
  const keys = new Set(['Alt+Z']);
  let saved = '';
  let failWrite = false;
  const options = initial => ({initial, register: key => keys.has(key) ? false : (keys.add(key), true), unregister: key => keys.delete(key), persist: key => failWrite ? false : (saved = key, true)});
  const ctl = createShortcutController(options(''));
  assert.equal(ctl.status().configured, false);
  assert.equal(ctl.change('Alt+Q').active, 'Alt+Q');
  assert.equal(ctl.change('Alt+Z').success, false);
  assert.equal(ctl.status().active, 'Alt+Q');
  failWrite = true;
  assert.equal(ctl.change('Ctrl+Shift+N').success, false);
  assert.equal(keys.has('Control+Shift+N'), false);
  failWrite = false;
  assert.equal(ctl.change('Ctrl+Shift+N').active, 'Control+Shift+N');
  assert.equal(keys.has('Alt+Q'), false);
  keys.delete(saved);
  const restarted = createShortcutController(options(saved));
  assert.equal(restarted.status().active, 'Control+Shift+N');
  assert.equal(restarted.change(null).active, null);
  assert.equal(saved, null);
  assert.equal(createShortcutController(options(saved)).status().configured, true);
});

test('captures pressed shortcut combinations without blocking normal typing or paste', () => {
  assert.equal(shortcutFromKeyEvent({ctrlKey:true,shiftKey:true,code:'KeyN'}), 'Ctrl+Shift+N');
  assert.equal(shortcutFromKeyEvent({altKey:true,code:'KeyQ'}), 'Alt+Q');
  assert.equal(shortcutFromKeyEvent({ctrlKey:true,altKey:true,shiftKey:true,code:'Digit3'}), 'Ctrl+Alt+Shift+3');
  assert.equal(shortcutFromKeyEvent({metaKey:true,shiftKey:true,code:'Space'}), 'Shift+Super+Space');
  for (const event of [{code:'KeyA'},{shiftKey:true,code:'KeyQ'},{ctrlKey:true,metaKey:false,code:'KeyV'},{ctrlKey:true,altKey:false,metaKey:false,code:'KeyA'},{ctrlKey:true,code:'ControlLeft'},{ctrlKey:true,code:'KeyN',repeat:true}]) assert.equal(shortcutFromKeyEvent(event), null);
});
