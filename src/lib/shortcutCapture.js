// Translate a physical key combination to the same text accepted by the shortcut settings.
export function shortcutFromKeyEvent(event) {
  if (event.isComposing || event.repeat) return null;
  const { ctrlKey, altKey, metaKey, shiftKey, code } = event;
  if (!ctrlKey && !altKey && !metaKey) return null;
  const key = /^Key[A-Z]$/.test(code) ? code.slice(-1)
    : /^Digit[0-9]$/.test(code) ? code.slice(-1)
      : /^F(?:[1-9]|1[0-2])$/.test(code) ? code
        : code === 'Space' ? 'Space' : null;
  if (!key) return null;
  // Leave standard editing commands available when users type the combination manually.
  if (!altKey && !shiftKey && (Boolean(ctrlKey) !== Boolean(metaKey)) && ['A', 'C', 'V', 'X', 'Z'].includes(key)) return null;
  return [ctrlKey && 'Ctrl', altKey && 'Alt', shiftKey && 'Shift', metaKey && 'Super', key].filter(Boolean).join('+');
}
