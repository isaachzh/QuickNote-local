const aliases = new Map([
  ['ctrl', 'Control'], ['control', 'Control'], ['alt', 'Alt'], ['option', 'Alt'],
  ['shift', 'Shift'], ['super', 'Super'], ['win', 'Super'], ['meta', 'Super'],
  ['command', 'Command'], ['cmd', 'Command'],
]);
const order = ['Control', 'Alt', 'Shift', 'Super', 'Command'];

export function normalizeShortcut(value) {
  if (typeof value !== 'string' || value.length > 80) return null;
  const parts = value.trim().split('+').map(part => part.trim().toLowerCase());
  const key = parts.pop();
  if (!/^(?:[a-z0-9]|f(?:[1-9]|1[0-2])|space)$/.test(key || '')) return null;
  const modifiers = parts.map(part => aliases.get(part));
  if (!modifiers.length || modifiers.some(mod => !mod) || new Set(modifiers).size !== modifiers.length) return null;
  if (!modifiers.some(mod => mod !== 'Shift') || (modifiers.includes('Super') && modifiers.includes('Command'))) return null;
  const normalized = [...order.filter(mod => modifiers.includes(mod)), key === 'space' ? 'Space' : key.toUpperCase()].join('+');
  // Preserve the task shortcut and avoid capturing common editing or quit keys.
  if (['Alt+W','Alt+F4','Control+C','Control+V','Control+X','Control+Z','Control+A','Control+P','Control+F','Control+Shift+C','Command+C','Command+V','Command+X','Command+Q','Command+A','Command+Z','Command+P','Command+F'].includes(normalized)) return null;
  return normalized;
}

export function createShortcutController({ initial, register, unregister, persist }) {
  let configured = initial !== '' && initial !== undefined;
  let requested = normalizeShortcut(initial);
  let active = null;
  const tryRegister = key => {
    try { return register(key) === true; } catch { return false; }
  };
  if (requested && tryRegister(requested)) active = requested;
  const status = () => ({ configured, requested, active });
  const change = value => {
    const key = value === null ? null : normalizeShortcut(value);
    const fail = error => ({...status(), success: false, error});
    if (value !== null && !key) return fail('Use a modifier and a letter, number, F1-F12 or Space. Some shortcuts are reserved.');
    if (key && key !== active && !tryRegister(key)) return fail('That shortcut is unavailable or already used by another app. Choose another.');
    if (!persist(key)) {
      if (key && key !== active) unregister(key);
      return fail('Could not save your shortcut. Your previous setting is unchanged.');
    }
    if (active && active !== key) unregister(active);
    active = requested = key;
    configured = true;
    return {...status(), success: true};
  };
  return {status, change};
}
