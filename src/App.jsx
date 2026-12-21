import React, { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { useEditor, EditorContent } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import Placeholder from '@tiptap/extension-placeholder';
import Image from '@tiptap/extension-image';
import Highlight from '@tiptap/extension-highlight';
import TaskList from '@tiptap/extension-task-list';
import TaskItem from '@tiptap/extension-task-item';
// StarterKit (v3) already bundles Strike, Underline, and Link — configured below, not re-imported.
import { TextStyle } from '@tiptap/extension-text-style';
import { Color } from '@tiptap/extension-color';
import { Table } from '@tiptap/extension-table';
import { TableRow } from '@tiptap/extension-table-row';
import { TableCell } from '@tiptap/extension-table-cell';
import { TableHeader } from '@tiptap/extension-table-header';
import { Extension } from '@tiptap/core';
import { Plugin, PluginKey, EditorState } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import { db, doc, getDoc, onSnapshot, setDoc, updateDoc, collection, query, deleteDoc, createVaultMeta, hasVaultRecords } from './lib/localStore.js';
import { deriveKey, makeVerifier, checkPassphrase, randomSaltB64, encryptJSON, decryptJSON, isEncrypted } from './lib/crypto';
import { saveNoteWithHistory, readBackups, exportVault, restoreVault } from './lib/encryptedBackups.js';
import { assertVaultArchive, MAX_ARCHIVE_BYTES } from './lib/vaultArchive.js';
import { 
  Plus, X, Edit2, Trash2, Settings as SettingsIcon, Maximize2, Minimize2, Type, Eye, CheckSquare, Zap, FileCode, Box, Hash, Activity, Archive, Terminal, GripVertical, Menu, Bold, Italic, Highlighter, Heading1, Heading2, CheckCircle2, Palette, List as ListIcon, ListOrdered, Table as TableIcon, Copy, ClipboardPaste, Search, ChevronUp, ChevronDown, ClipboardCheck, History, RotateCcw, FolderOpen, HardDrive, Underline as UnderlineIcon, Strikethrough, RemoveFormatting, Link as LinkIcon, MoreHorizontal, Minus, Rows3, Columns3
} from 'lucide-react';
import { DndContext, closestCenter } from '@dnd-kit/core';
import { SortableContext, verticalListSortingStrategy, useSortable, arrayMove } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { shortcutFromKeyEvent } from './lib/shortcutCapture.js';
import './App.css';

// Embedded raster images are kept in the encrypted note. Ignore remote images in pasted HTML.
const LocalImage = Image.extend({
  parseHTML() {
    return [{ tag: 'img[src]', getAttrs: element => /^data:image\/(?:png|jpeg|webp|gif);base64,/i.test(element.getAttribute('src') || '') ? null : false }];
  },
});

async function persistDesktopBackup(key) {
  if (!window.electronAPI?.saveEncryptedVault) return;
  const result = await window.electronAPI.saveEncryptedVault(await exportVault(key));
  if (!result?.success) throw new Error('Encrypted desktop backup could not be written.');
}

const ICON_MAP = {
  'terminal': <Terminal size={18} />,
  'check': <CheckSquare size={18} />,
  'zap': <Zap size={18} />,
  'code': <FileCode size={18} />,
  'box': <Box size={18} />,
  'hash': <Hash size={18} />,
  'activity': <Activity size={18} />,
  'archive': <Archive size={18} />,
};

const COLORS = ['#ffffff', '#ffcf33', '#4de6ff', '#ff4d4d', '#99ff4d', '#ff4de6'];
const HIGHLIGHTS = ['#ffcf33', '#4de6ff', '#ff4d4d', '#99ff4d', '#ff4de6'];

// Valid empty document for Tiptap (BUG #3 FIX)
const EMPTY_DOC = { type: 'doc', content: [{ type: 'paragraph' }] };

// Wipe the editor's undo/redo history. Recreating the state re-runs every plugin's
// init(), and ProseMirror's history plugin inits to an EMPTY stack — so Ctrl+Z can
// never walk back across a note switch into the PREVIOUS note's edits and then get
// autosaved over the current note (the cross-note data-corruption bug). Call this
// right after any programmatic setContent that loads a different note's content.
function clearEditorHistory(editor) {
  if (!editor || editor.isDestroyed) return;
  const { state, view } = editor;
  view.updateState(EditorState.create({
    doc: state.doc,
    selection: state.selection,
    storedMarks: state.storedMarks,
    plugins: state.plugins,
  }));
}

// True only inside the Electron desktop app (preload injects electronAPI). Used to hide
// window-chrome controls + desktop-only settings in the browser/PWA build.
const isElectron = typeof window !== 'undefined' && !!window.electronAPI;

function ShortcutPanel({ status, setStatus, onDone }) {
  const [value, setValue] = useState(status.requested || '');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const save = async key => {
    setBusy(true); setError('');
    try {
      const result = await window.electronAPI.setNoteShortcut(key);
      if (!result.success) { setError(result.error); return; }
      setStatus(result); onDone();
    } catch { setError('Could not update the shortcut. Try again or use the system tray.'); }
    finally { setBusy(false); }
  };
  return <div className="settings-panel" style={{ zIndex: 3000000, WebkitAppRegion: 'no-drag' }}>
    <div className="settings-card shortcut-card" role="dialog" aria-label="Choose your note shortcut">
      <h2>{status.configured ? 'Note shortcut' : 'Choose your shortcut'}</h2>
      <p>Which keys should open or hide QuickNote from any app? Press your preferred combination in the field below, or type it.</p>
      <label htmlFor="note-shortcut">Global note shortcut</label>
      <input id="note-shortcut" type="text" value={value} placeholder="e.g. Ctrl+Shift+N" autoFocus
        onChange={e => { setValue(e.target.value); setError(''); }}
        onKeyDown={e => {
          const captured = shortcutFromKeyEvent(e);
          if (!captured) return;
          e.preventDefault();
          e.stopPropagation();
          setValue(captured);
          setError('');
        }}
        maxLength={80} autoComplete="off" spellCheck={false} disabled={busy} />
      {status.requested && !status.active && <p className="shortcut-warning">Your saved shortcut is currently unavailable. Choose another or use the tray.</p>}
      {error && <p className="shortcut-warning" role="alert">{error}</p>}
      <button className="done-btn" disabled={busy || !value.trim()} onClick={() => save(value)}>Save shortcut</button>
      <button className="done-btn secondary-shortcut" disabled={busy} onClick={() => save(null)}>Use system tray only</button>
      {status.configured && <button className="done-btn secondary-shortcut" disabled={busy} onClick={onDone}>Cancel</button>}
    </div>
  </div>;
}


// Live mobile breakpoint — reacts to resize/rotate (replaces a frozen useMemo).
function useIsMobile(bp = 768) {
  const [m, setM] = useState(() => typeof window !== 'undefined' && window.innerWidth <= bp);
  useEffect(() => {
    const mq = window.matchMedia(`(max-width:${bp}px)`);
    const on = (e) => setM(e.matches);
    mq.addEventListener('change', on); setM(mq.matches);
    return () => mq.removeEventListener('change', on);
  }, [bp]);
  return m;
}

// ─── Find-in-note: a render-only ProseMirror decoration plugin ──────────────────
// CRITICAL INVARIANT: this only ever dispatches meta-only transactions (docChanged
// stays false), so the editor's onUpdate save-guard skips them — Find NEVER triggers
// an encrypted save. Decorations are view-only; they never mutate the document.
const findKey = new PluginKey('findHighlight');

function computeMatches(doc, query) {
  const matches = [];
  if (!query) return matches;
  const lower = query.toLowerCase();
  doc.descendants((node, pos) => {
    if (!node.isText || !node.text) return;
    const text = node.text.toLowerCase();
    let idx = text.indexOf(lower);
    while (idx !== -1) {
      matches.push({ from: pos + idx, to: pos + idx + query.length });
      idx = text.indexOf(lower, idx + query.length);
    }
  });
  return matches;
}

function buildFindDecoSet(doc, matches, active) {
  if (!matches.length) return DecorationSet.empty;
  return DecorationSet.create(doc, matches.map((m, i) =>
    Decoration.inline(m.from, m.to, { class: i === active ? 'search-highlight search-highlight-active' : 'search-highlight' })
  ));
}

const FindHighlight = Extension.create({
  name: 'findHighlight',
  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: findKey,
        state: {
          init() { return { query: '', active: 0, matches: [], deco: DecorationSet.empty }; },
          apply(tr, prev, _oldState, newState) {
            const meta = tr.getMeta(findKey);
            if (meta || tr.docChanged) {
              const query = meta && meta.query !== undefined ? meta.query : prev.query;
              let active = meta && meta.active !== undefined ? meta.active : prev.active;
              const matches = computeMatches(newState.doc, query);
              active = matches.length ? ((active % matches.length) + matches.length) % matches.length : 0;
              return { query, active, matches, deco: buildFindDecoSet(newState.doc, matches, active) };
            }
            return { ...prev, deco: prev.deco.map(tr.mapping, tr.doc) };
          },
        },
        props: {
          decorations(state) { return findKey.getState(state)?.deco; },
        },
      }),
    ];
  },
});

const FeatureBar = ({ editor, contextMenuPos, setContextMenuPos }) => {
  const [position, setPosition] = useState({ top: 0, left: 0, visible: false });
  const [showColors, setShowColors] = useState(false);
  const [showHighlights, setShowHighlights] = useState(false);
  const [isBelow, setIsBelow] = useState(false);

  useEffect(() => {
    if (!editor) return;
    let dragging = false;
    let settle = null;
    // Position + show the bar (handles both the right-click context menu and a text selection).
    const compute = () => {
      let x, y;
      const sw = window.innerWidth;
      let fx, fy, below = false;

      if (contextMenuPos) {
        x = contextMenuPos.x; y = contextMenuPos.y;
        fx = x; fy = y - 15;
        if (fy < 100) { fy = y + 15; below = true; }
      } else {
        const { selection } = editor.state;
        if (selection.empty || !editor.isFocused) {
          setPosition(prev => ({ ...prev, visible: false }));
          setShowColors(false); setShowHighlights(false);
          return;
        }
        const coords = editor.view.coordsAtPos(selection.from);
        x = coords.left; y = coords.top;
        fx = x; fy = y - 10;
        if (fy < 100) { fy = y + 30; below = true; } // If too close to top, show below text
      }

      // Max width of new toolbar is ~560px (half is 280px)
      if (fx + 280 > sw - 20) fx = sw - 280 - 20;
      if (fx - 280 < 20) fx = 280 + 20;

      setPosition({ top: fy, left: fx, visible: true });
      setIsBelow(below);
    };
    // Only reveal AFTER the selection settles (mouse released / keyboard pause) — never mid-drag.
    const onSelection = () => {
      if (contextMenuPos) return;
      if (dragging) { setPosition(prev => ({ ...prev, visible: false })); return; }
      clearTimeout(settle);
      settle = setTimeout(compute, 120);
    };
    const onDown = () => { dragging = true; setPosition(prev => ({ ...prev, visible: false })); };
    const onUp = () => { dragging = false; clearTimeout(settle); settle = setTimeout(compute, 60); };
    editor.on('selectionUpdate', onSelection);
    const dom = editor.view?.dom;
    if (dom) dom.addEventListener('mousedown', onDown);
    window.addEventListener('mouseup', onUp);
    if (contextMenuPos) compute(); // right-click: show immediately at the cursor
    return () => {
      editor.off('selectionUpdate', onSelection);
      if (dom) dom.removeEventListener('mousedown', onDown);
      window.removeEventListener('mouseup', onUp);
      clearTimeout(settle);
    };
  }, [editor, contextMenuPos]);

  if (!position.visible) return null;
  const run = (cb) => { cb(); if (contextMenuPos) setTimeout(() => setContextMenuPos(null), 10); };
  const dropdownStyle = isBelow ? { top: 'calc(100% + 8px)' } : { bottom: 'calc(100% + 8px)' };

  const handleCopy = () => {
    const { from, to } = editor.state.selection;
    const text = editor.state.doc.textBetween(from, to, ' ');
    if (text) navigator.clipboard.writeText(text);
    if (contextMenuPos) setContextMenuPos(null);
  };

  const handlePaste = async () => {
    try {
      const text = await navigator.clipboard.readText();
      if (text) editor.chain().focus().insertContent({ type: 'text', text }).run();
      if (contextMenuPos) setContextMenuPos(null);
    } catch (error) {
      console.warn("Clipboard access denied or empty.", error);
    }
  };

  return (
    <div className="custom-bubble-menu" style={{ top: position.top, left: position.left, position: 'fixed', transform: isBelow ? 'translate(-50%, 0)' : 'translate(-50%, -100%)' }} onMouseDown={e => e.preventDefault()}>
      <button onClick={() => run(() => editor.chain().focus().toggleBold().run())} className={editor.isActive('bold') ? 'is-active' : ''} title="Bold"><Bold size={14} /></button>
      <button onClick={() => run(() => editor.chain().focus().toggleItalic().run())} className={editor.isActive('italic') ? 'is-active' : ''} title="Italic"><Italic size={14} /></button>
      <button onClick={() => run(() => editor.chain().focus().toggleUnderline().run())} className={editor.isActive('underline') ? 'is-active' : ''} title="Underline"><UnderlineIcon size={14} /></button>
      <button onClick={() => run(() => editor.chain().focus().toggleStrike().run())} className={editor.isActive('strike') ? 'is-active' : ''} title="Strikethrough"><Strikethrough size={14} /></button>
      <button onClick={handleCopy} title="Copy Selection"><Copy size={14} /></button>
      <button onClick={handlePaste} title="Paste Clipboard"><ClipboardPaste size={14} /></button>
      <div className="toolbar-divider" />
      <button onClick={() => run(() => editor.chain().focus().toggleHeading({ level: 1 }).run())} className={editor.isActive('heading', { level: 1 }) ? 'is-active' : ''} title="Heading 1"><Heading1 size={14} /></button>
      <button onClick={() => run(() => editor.chain().focus().toggleHeading({ level: 2 }).run())} className={editor.isActive('heading', { level: 2 }) ? 'is-active' : ''} title="Heading 2"><Heading2 size={14} /></button>
      <div className="toolbar-divider" />
      <button onClick={() => run(() => editor.chain().focus().toggleTaskList().run())} className={editor.isActive('taskList') ? 'is-active' : ''} title="Checklist"><CheckCircle2 size={14} /></button>
      <button onClick={() => run(() => editor.chain().focus().toggleBulletList().run())} className={editor.isActive('bulletList') ? 'is-active' : ''} title="Bullet List"><ListIcon size={14} /></button>
      <button onClick={() => run(() => editor.chain().focus().toggleOrderedList().run())} className={editor.isActive('orderedList') ? 'is-active' : ''} title="Numbered List"><ListOrdered size={14} /></button>
      <button onClick={() => run(() => editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run())} title="Insert Table"><TableIcon size={14} /></button>
      {editor.isActive('table') && (
        <>
          <button onClick={() => run(() => editor.chain().focus().addRowAfter().run())} title="Add row below"><Rows3 size={14} /></button>
          <button onClick={() => run(() => editor.chain().focus().deleteRow().run())} title="Delete row"><Minus size={14} /></button>
          <button onClick={() => run(() => editor.chain().focus().addColumnAfter().run())} title="Add column"><Columns3 size={14} /></button>
          <button onClick={() => run(() => editor.chain().focus().deleteColumn().run())} title="Delete column"><Minus size={14} style={{ transform: 'rotate(90deg)' }} /></button>
          <button onClick={() => run(() => editor.chain().focus().deleteTable().run())} title="Delete table" style={{ color: '#ff6b6b' }}><Trash2 size={14} /></button>
        </>
      )}
      <div className="toolbar-divider" />
      <button onClick={() => run(() => editor.chain().focus().clearNodes().unsetAllMarks().run())} title="Clear Formatting"><RemoveFormatting size={14} /></button>
      <div style={{ position: 'relative' }}>
        <button onClick={() => { setShowColors(!showColors); setShowHighlights(false); }} className={showColors ? 'is-active' : ''} title="Text Color"><Palette size={14} /></button>
        {showColors && <div className="color-dropdown" style={dropdownStyle}>{COLORS.map(c => <div key={c} className="color-dot" style={{ background: c }} onClick={() => { editor.chain().focus().setColor(c).run(); setShowColors(false); if (contextMenuPos) setContextMenuPos(null); }} />)}</div>}
      </div>
      <div style={{ position: 'relative' }}>
        <button onClick={() => { setShowHighlights(!showHighlights); setShowColors(false); }} className={editor.isActive('highlight') ? 'is-active' : ''} title="Highlight"><Highlighter size={14} /></button>
        {showHighlights && <div className="color-dropdown" style={dropdownStyle}>{HIGHLIGHTS.map(c => <div key={c} className="color-dot" style={{ background: c }} onClick={() => { editor.chain().focus().toggleHighlight({ color: c }).run(); setShowHighlights(false); if (contextMenuPos) setContextMenuPos(null); }} />)}<div className="color-dot-clear" onClick={() => { editor.chain().focus().unsetHighlight().run(); setShowHighlights(false); if (contextMenuPos) setContextMenuPos(null); }}>X</div></div>}
      </div>
    </div>
  );
};

function timeAgo(dateStr) {
  if (!dateStr) return '';
  const now = Date.now();
  const then = new Date(dateStr).getTime();
  const diff = Math.floor((now - then) / 1000);
  if (diff < 60) return 'just now';
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  if (diff < 604800) return `${Math.floor(diff / 86400)}d ago`;
  return new Date(dateStr).toLocaleDateString();
}

// ─── Pasted-image handling ──────────────────────────────────────────────────────
// A note's content is encrypted (~1.37x base64 overhead) and stored as ONE the local database
// document, and those are capped at 1 MiB. A raw screenshot is easily several MB, so
// pasting one unmodified would silently fail the save. Downscale + re-encode until it
// comfortably fits, and refuse outright rather than corrupt the note's save path.
// Quality first: try full-HD at near-lossless, and only step DOWN (resolution, then
// quality) when the budget demands it. Screenshots are mostly flat colour + text, which
// WebP handles very efficiently, so the top rung is usually the one that sticks.
// Never drops below q0.78 — below that, text in a screenshot turns to mush.
const IMAGE_DIM_LADDER = [2560, 1920, 1600, 1280];
const IMAGE_Q_LADDER = [0.92, 0.85, 0.78];
const IMAGE_MAX_BYTES = 500 * 1024;   // ceiling for a single image
const SAFE_NOTE_BYTES = 700 * 1024;   // Keep image compression and encrypted backups responsive.

async function compressImage(file, budgetBytes = IMAGE_MAX_BYTES) {
  const bitmap = await createImageBitmap(file);
  const longest = Math.max(bitmap.width, bitmap.height);
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high'; // much cleaner downscales than the default
  try {
    for (const dim of IMAGE_DIM_LADDER) {
      const scale = Math.min(1, dim / longest); // never upscale past the original
      const w = Math.max(1, Math.round(bitmap.width * scale));
      const h = Math.max(1, Math.round(bitmap.height * scale));
      canvas.width = w;
      canvas.height = h;
      ctx.imageSmoothingQuality = 'high'; // resetting size clears context state
      ctx.drawImage(bitmap, 0, 0, w, h);
      // LOSSLESS first — UI screenshots are flat colour + text, which PNG packs well.
      // If it fits, the pixels are identical to what you copied.
      const png = canvas.toDataURL('image/png');
      if (png.length <= budgetBytes) return { url: png, w, h, mode: 'lossless' };
      for (const q of IMAGE_Q_LADDER) {
        const url = canvas.toDataURL('image/webp', q);
        if (url.length <= budgetBytes) return { url, w, h, mode: `q${q}` };
      }
    }
    return null; // still too big — better to decline than to break saving
  } finally {
    bitmap.close?.();
  }
}

// Recursively collect text from a ProseMirror JSON node (for version-history previews).
function pmText(node) {
  if (!node) return '';
  if (typeof node.text === 'string') return node.text;
  if (Array.isArray(node.content)) return node.content.map(pmText).join(' ');
  return '';
}

const SortableItem = React.memo(({ id, note, activeNoteId, onSelect, deleteNote }) => {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: id });
  const style = { transform: CSS.Transform.toString(transform), transition, zIndex: isDragging ? 100 : 'auto', opacity: isDragging ? 0.6 : 1 };
  return (
    <div ref={setNodeRef} style={style} className={`section-item ${activeNoteId === note.id ? 'active' : ''}`} onClick={() => onSelect(note.id)}>
      <div className="drag-handle" {...attributes} {...listeners}><GripVertical size={14} /></div>
      <div className="section-icon">{ICON_MAP[note.icon] || <Hash size={18} />}</div>
      <div className="section-label-group">
        <span className="section-label">{note.title}</span>
        {note.updatedAt && <span className="section-timestamp">{timeAgo(note.updatedAt)}</span>}
      </div>
      <button className="delete-note-btn" onClick={(e) => deleteNote(note.id, e)}><Trash2 size={14} /></button>
    </div>
  );
});

function App() {
  const [notes, setNotes] = useState([]);
  const [activeNoteId, setActiveNoteId] = useState(null);
  const [isSaving, setIsSaving] = useState(false);
  const [isEditingTitle, setIsEditingTitle] = useState(false);
  const [tempTitle, setTempTitle] = useState('');
  const [showSettings, setShowSettings] = useState(false);
  const [shortcutStatus, setShortcutStatus] = useState(null);
  const [showShortcut, setShowShortcut] = useState(false);
  useEffect(() => {
    if (!isElectron) return;
    let current = true;
    window.electronAPI.getNoteShortcut().then(status => {
      if (!current) return;
      setShortcutStatus(status);
      if (!status.configured || (status.requested && !status.active)) setShowShortcut(true);
    }).catch(() => {});
    return () => { current = false; };
  }, []);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState(localStorage.getItem('sidebar-collapsed') !== 'false');
  const [contextMenuPos, setContextMenuPos] = useState(null);
  const [fontSize, setFontSize] = useState(parseInt(localStorage.getItem('note-font-size')) || 15);
  const [windowOpacity, setWindowOpacity] = useState(parseFloat(localStorage.getItem('window-opacity')) || 0.95);
  const [showSearch, setShowSearch] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchHighlight, setSearchHighlight] = useState(0);
  const [showFindBar, setShowFindBar] = useState(false);
  const [findQuery, setFindQuery] = useState('');
  const [copyToast, setCopyToast] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const [backupList, setBackupList] = useState([]);

  // E2EE lock state
  const [unlocked, setUnlocked] = useState(false);
  const [e2eeStage, setE2eeStage] = useState('loading'); // loading | create | enter | error
  const [passInput, setPassInput] = useState('');
  const [passConfirm, setPassConfirm] = useState('');
  const [unlockError, setUnlockError] = useState('');
  const [unlocking, setUnlocking] = useState(false);
  const unlockingRef = useRef(false);
  const [saveError, setSaveError] = useState('');
  const [backupError, setBackupError] = useState('');
  const [restoreArchive, setRestoreArchive] = useState(null);
  const [restorePassword, setRestorePassword] = useState('');
  const [restoreError, setRestoreError] = useState('');
  const [restoring, setRestoring] = useState(false);
  const restoreFileRef = useRef(null);
  const [decryptError, setDecryptError] = useState(false); // shows a banner when the open note can't be decrypted
  const [showOverflow, setShowOverflow] = useState(false); // header overflow menu (mobile)
  const [findCount, setFindCount] = useState(0);
  const [findActive, setFindActive] = useState(0);
  const [mobilePopover, setMobilePopover] = useState(null); // 'color' | 'highlight' on the mobile toolbar
  const [showIconPicker, setShowIconPicker] = useState(false);
  const [lightbox, setLightbox] = useState(null);      // src of the image being viewed full-screen
  const [zoom, setZoom] = useState(1);                 // 1 = fit to screen, up to 8x
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const lbDragRef = useRef(null);   // drag origin while panning
  const lbMovedRef = useRef(false); // distinguishes a pan from a click
  const bdDownRef = useRef(false);  // true only when a mousedown started on the lightbox backdrop
  const iconRef = useRef(null);
  const [iconPickerPos, setIconPickerPos] = useState(null); // fixed-position coords so the picker escapes the header's overflow:hidden

  const activeNoteIdRef = useRef(null);
  const isSwitchingRef = useRef(false);
  const titleInputRef = useRef(null);
  const searchInputRef = useRef(null);
  const findInputRef = useRef(null);
  const keyRef = useRef(null);        // in-memory AES-GCM key — never persisted
  const e2eeMetaRef = useRef(null);   // { salt, verifier } loaded from this device
  const decryptFailedRef = useRef(false); // true when the OPEN note failed to decrypt — blocks overwrite

  const isMobile = useIsMobile();

  useEffect(() => { activeNoteIdRef.current = activeNoteId; }, [activeNoteId]);

  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        heading: { levels: [1, 2] },
        link: { openOnClick: false },
      }),
      Placeholder.configure({ placeholder: "Start writing..." }),
      Highlight.configure({ multicolor: true }),
      TaskList, TaskItem.configure({ nested: true }),
      TextStyle, Color,
      Table.configure({ resizable: true }), TableRow, TableCell, TableHeader,
      LocalImage.configure({ inline: false, allowBase64: true }),
      FindHighlight,
    ],
    editorProps: {
      attributes: { spellcheck: 'false' },
      handleClick: (_view, _pos, event) => { if (event.target?.closest?.('a')) { event.preventDefault(); return true; } return false; },
      // Double-click an image to open it full-screen. Using ProseMirror's own node
      // handler rather than a DOM click listener — PM intercepts mousedown on image
      // nodes for selection, which can swallow a plain click before it bubbles.
      handleDoubleClickOn: (view, pos, node) => {
        if (node?.type?.name === 'image' && node.attrs?.src) {
          setZoom(1);
          setPan({ x: 0, y: 0 });
          setLightbox(node.attrs.src);
          return true;
        }
        return false;
      },
      // Ctrl+V an image straight into a note.
      handlePaste: (view, event) => {
        const file = Array.from(event.clipboardData?.files || [])
          .find((f) => /^image\/(?:png|jpeg|webp|gif)$/i.test(f.type));
        if (!file) return false; // not an image — let ProseMirror handle it normally
        event.preventDefault();
        // Budget against what this note already holds, so a second or third image
        // can't quietly push the document past the local database's limit.
        const used = JSON.stringify(view.state.doc.toJSON()).length;
        const budget = Math.min(IMAGE_MAX_BYTES, SAFE_NOTE_BYTES - used - 2048);
        if (budget < 60 * 1024) {
          showToast('This note is nearly full — start a new note for more images.');
          return true;
        }
        compressImage(file, budget)
          .then((out) => {
            if (!out) {
              showToast('That image is too large even compressed — try a smaller crop.');
              return;
            }
            const { schema } = view.state;
            if (!schema.nodes.image) return;
            view.dispatch(view.state.tr.replaceSelectionWith(schema.nodes.image.create({ src: out.url })));
            showToast(`Image added · ${out.w}×${out.h} · ${Math.round(out.url.length / 1024)} KB · ${out.mode}`);
          })
          .catch((err) => {
            console.error('Image paste failed:', err);
            showToast('Could not paste that image.');
          });
        return true;
      },
    },
    onUpdate: ({ editor, transaction }) => { 
      if (isSwitchingRef.current || !transaction.docChanged) return;
      handleSave(editor.getJSON()); 
    },
  });

  useEffect(() => {
    localStorage.setItem('note-font-size', fontSize);
    document.documentElement.style.setProperty('--editor-font-size', `${fontSize}px`);
    localStorage.setItem('sidebar-collapsed', isSidebarCollapsed);
  }, [fontSize, isSidebarCollapsed]);

  useEffect(() => {
    localStorage.setItem('window-opacity', windowOpacity);
    window.electronAPI?.setOpacity?.(windowOpacity);
  }, [windowOpacity]);

  // The viewer should own the whole SCREEN, not just the sticky-note window.
  // Closing it (Esc / ✕ / backdrop) puts the window back exactly as it was.
  useEffect(() => {
    if (window.electronAPI?.lightboxFullscreen) {
      window.electronAPI.lightboxFullscreen(!!lightbox);
      return;
    }
    // browser / PWA fallback — best-effort, blocked without a user gesture
    if (lightbox) document.documentElement.requestFullscreen?.().catch(() => {});
    else if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
  }, [lightbox]);

  // E2EE bootstrap: decide whether a passphrase is already set (meta doc exists).
  // We use getDoc (not an assumption) so an offline launch that CAN'T confirm does
  // NOT fall through to "create" and clobber an existing setup.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const snap = await getDoc(doc(db, 'notes', '_e2ee_meta'));
        if (cancelled) return;
        if (snap.exists()) {
          const m = snap.data();
          if (m && m.salt && m.verifier) { e2eeMetaRef.current = m; setE2eeStage('enter'); }
          else {
            // Meta exists but is incomplete/corrupt. NEVER offer 'create' here — minting a new
            // salt over existing notes would orphan every ciphertext permanently.
            setUnlockError('Encryption key record is incomplete — do NOT reset. Restore _e2ee_meta before continuing.');
            setE2eeStage('error');
          }
        } else if (await hasVaultRecords()) {
          if (cancelled) return;
          setUnlockError('Vault metadata is missing. Restore an encrypted backup to recover your notes.');
          setE2eeStage('error');
        } else {
          if (!cancelled) setE2eeStage('create');
        }
      } catch {
        if (!cancelled) {
          setUnlockError('Could not open local storage. Retry or restore an encrypted backup.');
          setE2eeStage('error');
        }
      }
    })();
    return () => { cancelled = true; };
  }, []);

  const handleUnlock = useCallback(async (e) => {
    e?.preventDefault?.();
    if (unlockingRef.current) return;
    setUnlockError('');
    try {
      if (e2eeStage === 'create') {
        if (passInput.length < 10) { setUnlockError('Use at least 10 characters.'); return; }
        if (passInput !== passConfirm) { setUnlockError('Passphrases do not match.'); return; }
        unlockingRef.current = true; setUnlocking(true);
        const salt = randomSaltB64();
        const key = await deriveKey(passInput, salt);
        const verifier = await makeVerifier(key);
        const result = await createVaultMeta({ isMeta: true, v: 1, salt, verifier });
        if (!result.created) {
          if (result.metadata?.salt && result.metadata?.verifier) {
            e2eeMetaRef.current = result.metadata; setE2eeStage('enter');
            setUnlockError('A vault already exists. Enter its passphrase.');
          } else { setE2eeStage('error'); setUnlockError('Vault metadata is incomplete. Restore an encrypted backup.'); }
          return;
        }
        keyRef.current = key;
        e2eeMetaRef.current = { salt, verifier };
        setPassInput(''); setPassConfirm('');
        setUnlocked(true);
        try { await persistDesktopBackup(key); } catch { setSaveError('Vault created. The desktop backup could not be written.'); }
      } else if (e2eeStage === 'enter') {
        unlockingRef.current = true; setUnlocking(true);
        const meta = e2eeMetaRef.current;
        const key = await deriveKey(passInput, meta.salt);
        if (!(await checkPassphrase(meta.verifier, key))) { setUnlockError('Wrong passphrase.'); return; }
        keyRef.current = key;
        setPassInput('');
        setUnlocked(true);
      }
    } catch (err) {
      setUnlockError(err?.message || 'Could not unlock the local vault.');
    } finally {
      unlockingRef.current = false; setUnlocking(false);
    }
  }, [e2eeStage, passInput, passConfirm]);

  // ---- E2EE helpers (Phase C) ----
  // Encrypt content/title for a note, each bound to the note id via AAD.
  const encryptNote = useCallback(async ({ id, content, title }) => {
    const key = keyRef.current;
    const out = { enc: true };
    if (content !== undefined) out.encContent = await encryptJSON(content, key, id + '|content');
    if (title !== undefined) out.encTitle = await encryptJSON(title, key, id + '|title');
    return out;
  }, []);

  // An unreadable or unencrypted note must never be overwritten.
  const decryptContent = useCallback(async (note) => {
    if (!note) return null;
    if (isEncrypted(note)) {
      try { return await decryptJSON(note.encContent, keyRef.current, note.id + '|content'); }
      catch { return null; }
    }
    return null;
  }, []);

  // Decrypt the title only in the unlocked session.
  const decryptTitle = useCallback(async (note) => {
    if (note.enc && note.encTitle) {
      try { const value = await decryptJSON(note.encTitle, keyRef.current, note.id + '|title'); return typeof value === 'string' ? value : null; }
      catch { return null; }
    }
    return null;
  }, []);

  // Notes collection listener (runs only after unlock, so the key is available to decrypt titles)
  useEffect(() => {
    if (!unlocked) return;
    let active = true;
    let generation = 0;
    const unsub = onSnapshot(query(collection(db, 'notes')), { includeMetadataChanges: true }, (snapshot) => {
      const currentGeneration = ++generation;
      const sessionKey = keyRef.current;
      (async () => {
        const data = snapshot.docs.map(d => ({ id: d.id, ...d.data() })).filter(n => n.id !== '_e2ee_meta' && !n.deleted);
        if (data.length === 0) {
          if (active && keyRef.current === sessionKey) { setNotes([]); setActiveNoteId(null); }
          return;
        }
        const sorted = data.sort((a, b) => (a.order || 0) - (b.order || 0));
        const withTitles = await Promise.all(sorted.map(async (n) => ({ ...n, title: (await decryptTitle(n)) ?? '🔒 Locked note' })));
        if (!active || currentGeneration !== generation || keyRef.current !== sessionKey) return;
        setNotes(withTitles);
        if (!withTitles.some(n => n.id === activeNoteIdRef.current)) setActiveNoteId(withTitles[0].id);
      })();
    });
    return () => { active = false; unsub(); };
  }, [unlocked]);

  // Keyboard shortcuts
  useEffect(() => {
    const handleKeys = (e) => {
      // Don't let app shortcuts hijack typing in the title / search / find inputs (Escape still passes).
      const tag = e.target?.tagName;
      if ((tag === 'INPUT' || tag === 'TEXTAREA') && e.key !== 'Escape') return;
      // Ctrl+F = Find in note (NOT fullscreen anymore)
      if (e.ctrlKey && (e.key === 'f' || e.key === 'F') && !e.shiftKey) { 
        e.preventDefault(); 
        setShowFindBar(prev => !prev);
        return;
      }
      // Ctrl+P = Global Search
      if (e.ctrlKey && (e.key === 'p' || e.key === 'P')) {
        e.preventDefault();
        setShowSearch(true);
        setSearchQuery('');
        setSearchHighlight(0);
        return;
      }
      // Ctrl+Shift+C = Select All & Copy
      if (e.ctrlKey && e.shiftKey && (e.key === 'c' || e.key === 'C')) {
        e.preventDefault();
        handleSelectAllCopy();
        return;
      }
      // Escape closes overlays
      if (e.key === 'Escape') {
        if (lightbox) { setLightbox(null); return; }
        if (showSearch) { setShowSearch(false); return; }
        if (showFindBar) { setShowFindBar(false); setFindQuery(''); return; }
        if (!isSidebarCollapsed) { setIsSidebarCollapsed(true); return; }
      }
      // Ctrl+0 = Reset zoom, Ctrl+-/+ = Prevent browser zoom (use Settings font size instead)
      if (e.ctrlKey && (e.key === '0' || e.key === '-' || e.key === '=' || e.key === '+')) {
        e.preventDefault();
        if (e.key === '0') {
          // Reset to default font size
          setFontSize(15);
        } else if (e.key === '-') {
          setFontSize(prev => Math.max(12, prev - 1));
        } else if (e.key === '=' || e.key === '+') {
          setFontSize(prev => Math.min(32, prev + 1));
        }
        return;
      }
      if (notes.length === 0) return;
      if (e.altKey && e.key === '1') {
        e.preventDefault();
        const idx = notes.findIndex(n => n.id === activeNoteId);
        if (idx === -1) return;
        setActiveNoteId(notes[(idx + 1) % notes.length].id);
        setIsSidebarCollapsed(true);
      }
      if (e.altKey && e.key === '2') {
        e.preventDefault();
        const idx = notes.findIndex(n => n.id === activeNoteId);
        if (idx === -1) return;
        setActiveNoteId(notes[(idx - 1 + notes.length) % notes.length].id);
        setIsSidebarCollapsed(true);
      }
    };
    window.addEventListener('keydown', handleKeys);
    return () => window.removeEventListener('keydown', handleKeys);
  }, [notes, activeNoteId, isSidebarCollapsed, showSearch, showFindBar, lightbox]);

  // Live word count — recomputed on every editor update (typing + note switch).
  const [wordCount, setWordCount] = useState(0);
  useEffect(() => {
    if (!editor) return;
    const recompute = () => {
      const text = editor.state.doc.textContent;
      setWordCount(text && text.trim() ? text.trim().split(/\s+/).length : 0);
    };
    recompute();
    editor.on('update', recompute);
    return () => { editor.off('update', recompute); };
  }, [editor]);

  // Find-in-note: push the query/active into the decoration plugin (meta-only — never saves).
  useEffect(() => {
    if (!editor) return;
    const { view } = editor;
    const q = showFindBar ? findQuery : '';
    view.dispatch(view.state.tr.setMeta(findKey, { query: q, active: 0 }));
    // Count directly from the (meta-only, doc-unchanged) doc so the readout never lags dispatch timing.
    setFindCount(computeMatches(view.state.doc, q).length);
    setFindActive(0);
  }, [editor, findQuery, showFindBar]);

  const findStep = useCallback((dir) => {
    if (!editor) return;
    const { view } = editor;
    const st = findKey.getState(view.state);
    if (!st || !st.matches.length) return;
    const next = (st.active + dir + st.matches.length) % st.matches.length;
    view.dispatch(view.state.tr.setMeta(findKey, { active: next }));
    setFindActive(next);
    requestAnimationFrame(() => {
      view.dom.querySelector('.search-highlight-active')?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    });
  }, [editor]);

  // ── In-app confirm modal + toast (replace native confirm()/alert() for a pro feel) ──
  const [confirmDialog, setConfirmDialog] = useState(null);
  const confirmResolveRef = useRef(null);
  const askConfirm = useCallback((message, opts = {}) => new Promise((resolve) => {
    confirmResolveRef.current = resolve;
    setConfirmDialog({ message, confirmLabel: opts.confirmLabel || 'Confirm', danger: !!opts.danger });
  }), []);
  const resolveConfirm = useCallback((result) => {
    const r = confirmResolveRef.current;
    confirmResolveRef.current = null;
    setConfirmDialog(null);
    if (r) r(result); // default path (backdrop / Cancel) resolves false → no destructive action
  }, []);
  const [toast, setToast] = useState(null);
  const toastTimerRef = useRef(null);
  const showToast = useCallback((msg) => {
    setToast(msg);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToast(null), 2800);
  }, []);

  // Select All & Copy
  const handleSelectAllCopy = useCallback(async () => {
    if (!editor) return;
    const text = editor.state.doc.textContent;
    if (text) {
      try {
        await navigator.clipboard.writeText(text);
        setCopyToast(true);
        setTimeout(() => setCopyToast(false), 1500);
      } catch {
        showToast('Clipboard access is unavailable.');
      }
    }
  }, [editor, showToast]);

  // Global Search: filter notes by title
  const searchResults = useMemo(() => {
    if (!searchQuery.trim()) return notes;
    const q = searchQuery.toLowerCase();
    return notes.filter(n => n.title.toLowerCase().includes(q));
  }, [notes, searchQuery]);

  // BUG #7 FIX: Guard the entire window-state listener for PWA safety
  useEffect(() => {
    if (!window.electronAPI?.onWindowState) return;
    const removeListener = window.electronAPI.onWindowState((state) => {
      setIsFullscreen(state);
    });
    window.electronAPI.isMaximized?.().then?.(setIsFullscreen);
    return () => removeListener?.();
  }, []);

  // A serialized write queue, independently keyed drafts, and authenticated history keep
  // a note switch, restore, or window hide from losing or misrouting pending edits.
  const saveTimeoutRef = useRef(null);
  const pendingSaveRef = useRef(null);
  const firstDirtyRef = useRef(0);
  const draftsRef = useRef(new Map());
  const deletedIdsRef = useRef(new Set());
  const writeQueueRef = useRef(Promise.resolve());
  const writesInFlightRef = useRef(0);
  const mirrorTimerRef = useRef(null);
  const mirrorQueueRef = useRef(Promise.resolve());
  const flushSaveRef = useRef(null);
  const sessionClosingRef = useRef(false);

  const runMirror = useCallback((key) => {
    if (!window.electronAPI?.saveEncryptedVault || !key) return Promise.resolve();
    const task = mirrorQueueRef.current.then(() => persistDesktopBackup(key)).then(() => setBackupError(''));
    mirrorQueueRef.current = task.catch(() => {
      setBackupError('Desktop backup could not be written. Your saved notes remain in the encrypted local vault.');
      showToast('Note saved. Encrypted desktop backup could not be written.');
    });
    return mirrorQueueRef.current;
  }, [showToast]);

  const scheduleMirror = useCallback((key) => {
    if (!window.electronAPI?.saveEncryptedVault) return;
    clearTimeout(mirrorTimerRef.current);
    mirrorTimerRef.current = setTimeout(() => {
      mirrorTimerRef.current = null;
      runMirror(key);
    }, 1200);
  }, [runMirror]);

  const enqueueWrite = useCallback((work) => {
    const key = keyRef.current;
    if (!key) return Promise.reject(new Error('Unlock the vault first.'));
    writesInFlightRef.current++;
    setIsSaving(true);
    const job = writeQueueRef.current.then(() => work(key));
    const done = job.then(result => {
      scheduleMirror(key);
      if (!draftsRef.current.size) setSaveError('');
      return result;
    }, error => {
      setSaveError(error?.message || 'The change could not be saved.');
      showToast('Save failed. Your pending edits are still in memory.');
      throw error;
    }).finally(() => {
      writesInFlightRef.current--;
      setIsSaving(writesInFlightRef.current > 0 || pendingSaveRef.current !== null);
    });
    writeQueueRef.current = done.catch(() => {});
    return done;
  }, [scheduleMirror, showToast]);

  const flushSave = useCallback(async (noteId, json) => {
    if (!noteId || !json || deletedIdsRef.current.has(noteId)) return true;
    try {
      await enqueueWrite(async key => {
        if (deletedIdsRef.current.has(noteId)) return;
        await saveNoteWithHistory(noteId, json, key);
        if (draftsRef.current.get(noteId) === json) draftsRef.current.delete(noteId);
      });
      return true;
    } catch { return false; }
  }, [enqueueWrite]);
  useEffect(() => { flushSaveRef.current = flushSave; }, [flushSave]);

  const flushPending = useCallback(() => {
    clearTimeout(saveTimeoutRef.current);
    saveTimeoutRef.current = null;
    firstDirtyRef.current = 0;
    const pending = pendingSaveRef.current;
    pendingSaveRef.current = null;
    return pending ? flushSaveRef.current?.(pending.noteId, pending.json) : Promise.resolve(true);
  }, []);

  const drainSaves = useCallback(async () => {
    await flushPending();
    await writeQueueRef.current;
    // Retry any draft that could not be saved. Never discard it when locking or hiding.
    for (const [id, draft] of [...draftsRef.current]) {
      if (!(await flushSaveRef.current?.(id, draft))) return false;
    }
    await writeQueueRef.current;
    if (draftsRef.current.size) return false;
    if (mirrorTimerRef.current) {
      clearTimeout(mirrorTimerRef.current);
      mirrorTimerRef.current = null;
      await runMirror(keyRef.current);
    }
    await mirrorQueueRef.current;
    return true;
  }, [flushPending, runMirror]);

  useEffect(() => {
    const onVisibility = () => { if (document.hidden) flushPending(); };
    const beforeUnload = event => {
      if (!isElectron && (draftsRef.current.size || writesInFlightRef.current)) {
        flushPending();
        event.preventDefault();
        event.returnValue = '';
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('beforeunload', beforeUnload);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('beforeunload', beforeUnload);
    };
  }, [flushPending]);

  const handleSave = useCallback((json) => {
    const noteId = activeNoteIdRef.current;
    if (!keyRef.current || !noteId || isSwitchingRef.current || decryptFailedRef.current || sessionClosingRef.current || deletedIdsRef.current.has(noteId)) return;
    // A blank document can be a deliberate deletion of content. Programmatic note switches
    // are suppressed by isSwitchingRef, so legitimate clearing is saved and recoverable.
    const draft = structuredClone(json);
    draftsRef.current.set(noteId, draft);
    pendingSaveRef.current = { noteId, json: draft };
    setIsSaving(true);
    if (!firstDirtyRef.current) firstDirtyRef.current = Date.now();
    clearTimeout(saveTimeoutRef.current);
    const elapsed = Date.now() - firstDirtyRef.current;
    saveTimeoutRef.current = setTimeout(flushPending, Math.max(0, Math.min(1000, 5000 - elapsed)));
  }, [flushPending]);

  // Note changes flush the outgoing draft, then load the exact selected note. Ignore
  // a decrypted snapshot if a later async read or a different selected note supersedes it.
  useEffect(() => {
    if (!editor || !unlocked) return;
    flushPending();
    const currentTargetId = activeNoteId;
    const sessionKey = keyRef.current;
    let active = true;
    let generation = 0;
    let firstLoad = true;
    isSwitchingRef.current = true;
    decryptFailedRef.current = false; setDecryptError(false);
    editor.setEditable(false);
    editor.commands.setContent(EMPTY_DOC);
    clearEditorHistory(editor);
    if (!currentTargetId) { isSwitchingRef.current = false; return; }

    const unsubscribe = onSnapshot(doc(db, 'notes', currentTargetId), snap => {
      const received = ++generation;
      (async () => {
        if (!active || !snap.exists() || activeNoteIdRef.current !== currentTargetId) return;
        const data = { ...snap.data(), id: snap.id };
        const [content, title] = await Promise.all([decryptContent(data), decryptTitle(data)]);
        if (!active || received !== generation || keyRef.current !== sessionKey || activeNoteIdRef.current !== currentTargetId) return;
        if (content === null || title === null) {
          decryptFailedRef.current = true; setDecryptError(true);
          editor.setEditable(false); isSwitchingRef.current = false;
          return;
        }
        decryptFailedRef.current = false; setDecryptError(false);
        const draft = draftsRef.current.get(currentTargetId);
        if (firstLoad || (!editor.isFocused && !draft)) {
          const nextContent = draft || content;
          if (JSON.stringify(editor.getJSON()) !== JSON.stringify(nextContent)) {
            isSwitchingRef.current = true;
            editor.commands.setContent(nextContent);
            clearEditorHistory(editor);
          }
          firstLoad = false;
        }
        editor.setEditable(!sessionClosingRef.current);
        isSwitchingRef.current = false;
      })();
    });
    return () => { active = false; unsubscribe(); };
  }, [activeNoteId, editor, unlocked, decryptContent, decryptTitle, flushPending]);

  const openHistory = useCallback(async () => {
    const id = activeNoteIdRef.current;
    const key = keyRef.current;
    if (!id || !key) return;
    try {
      await flushPending(); await writeQueueRef.current;
      const items = await readBackups(id, key);
      if (activeNoteIdRef.current !== id || keyRef.current !== key) return;
      setBackupList(items); setShowHistory(true);
    } catch { showToast('Could not unlock version history. No note was changed.'); }
  }, [flushPending, showToast]);

  const restoreBackup = useCallback(async (backup) => {
    const id = activeNoteIdRef.current;
    if (!editor || !id || decryptFailedRef.current) return;
    if (!(await askConfirm('Restore this version? Your current version will be kept in encrypted history.', { confirmLabel: 'Restore' }))) return;
    if (activeNoteIdRef.current !== id || !await drainSaves()) return;
    const restored = structuredClone(backup.content);
    draftsRef.current.set(id, restored);
    if (!(await flushSave(id, restored))) return;
    if (activeNoteIdRef.current === id) {
      isSwitchingRef.current = true;
      editor.commands.setContent(restored); clearEditorHistory(editor);
      isSwitchingRef.current = false;
    }
    setShowHistory(false); showToast('Version restored.');
  }, [editor, askConfirm, drainSaves, flushSave, showToast]);

  const addNewNote = async () => {
    const id = 'note-' + crypto.randomUUID();
    const order = notes.length > 0 ? Math.max(...notes.map(n => n.order || 0)) + 1 : 1;
    try {
      await flushPending();
      await enqueueWrite(async () => {
        const encd = await encryptNote({ id, content: EMPTY_DOC, title: 'New Entry' });
        await setDoc(doc(db, 'notes', id), { id, icon: 'hash', order, updatedAt: new Date().toISOString(), ...encd }, { expectedMeta: e2eeMetaRef.current });
      });
      setActiveNoteId(id); setIsSidebarCollapsed(true);
    } catch { /* the save error remains visible */ }
  };

  const deleteNote = async (id, e) => {
    e.stopPropagation();
    if (!(await askConfirm('Delete this note and its local version history?', { danger: true, confirmLabel: 'Delete' }))) return;
    deletedIdsRef.current.add(id);
    if (pendingSaveRef.current?.noteId === id) {
      clearTimeout(saveTimeoutRef.current); saveTimeoutRef.current = null;
      pendingSaveRef.current = null; firstDirtyRef.current = 0;
    }
    try {
      await enqueueWrite(() => deleteDoc(doc(db, 'notes', id), e2eeMetaRef.current));
      draftsRef.current.delete(id);
      const remaining = notes.filter(n => n.id !== id);
      if (id === activeNoteIdRef.current) setActiveNoteId(remaining[0]?.id || null);
    } catch { deletedIdsRef.current.delete(id); }
  };

  const updateNoteMeta = async (id, fields) => {
    if (deletedIdsRef.current.has(id)) return;
    try { await enqueueWrite(() => updateDoc(doc(db, 'notes', id), fields, e2eeMetaRef.current)); } catch { /* reported by the queue */ }
  };

  const handleDragEnd = async ({ active, over }) => {
    if (!over || active.id === over.id) return;
    const oldIndex = notes.findIndex(item => item.id === active.id);
    const newIndex = notes.findIndex(item => item.id === over.id);
    if (oldIndex < 0 || newIndex < 0) return;
    const newOrder = arrayMove(notes, oldIndex, newIndex);
    setNotes(newOrder);
    try {
      await enqueueWrite(async () => {
        for (const [index, note] of newOrder.entries()) {
          if (!deletedIdsRef.current.has(note.id)) await updateDoc(doc(db, 'notes', note.id), { order: index }, e2eeMetaRef.current);
        }
      });
    } catch { /* reported by the queue */ }
  };

  const handleTitleBlur = async () => {
    const id = activeNoteIdRef.current;
    const title = tempTitle.trim();
    setIsEditingTitle(false);
    if (!id || !title || decryptFailedRef.current || deletedIdsRef.current.has(id) || title === notes.find(n => n.id === id)?.title) return true;
    try {
      await enqueueWrite(async () => {
        if (deletedIdsRef.current.has(id)) return;
        const encd = await encryptNote({ id, title });
        await updateDoc(doc(db, 'notes', id), { ...encd, updatedAt: new Date().toISOString() }, e2eeMetaRef.current);
      });
      return true;
    } catch { if (activeNoteIdRef.current === id) setIsEditingTitle(true); return false; }
  };

  const prepareHide = useCallback(async () => {
    if (isEditingTitle && !await handleTitleBlur()) return false;
    return drainSaves();
  }, [isEditingTitle, tempTitle, activeNoteId, drainSaves]);

  useEffect(() => {
    const offHide = window.electronAPI?.onBeforeHide?.(prepareHide);
    const offQuit = window.electronAPI?.onBeforeQuit?.(prepareHide);
    return () => { offHide?.(); offQuit?.(); };
  }, [prepareHide]);

  const lockVault = async () => {
    if (sessionClosingRef.current) return;
    sessionClosingRef.current = true;
    editor?.setEditable(false);
    try {
      if (!await prepareHide()) { showToast('Please resolve the unsaved note before locking.'); return; }
      isSwitchingRef.current = true;
      if (editor && !editor.isDestroyed) { editor.commands.setContent(EMPTY_DOC); clearEditorHistory(editor); }
      setNotes([]); setActiveNoteId(null); setBackupList([]); setLightbox(null);
      setShowSettings(false); setShowHistory(false); setShowSearch(false); setShowFindBar(false);
      setSearchQuery(''); setFindQuery(''); setTempTitle(''); setIsEditingTitle(false);
      setRestoreArchive(null); setRestorePassword(''); setPassInput(''); setPassConfirm('');
      keyRef.current = null; setUnlocked(false); setE2eeStage('enter');
    } finally {
      sessionClosingRef.current = false;
      if (keyRef.current && !decryptFailedRef.current) editor?.setEditable(true);
    }
  };

  const exportEncrypted = async () => {
    if (!await drainSaves() || !keyRef.current) { showToast('Save pending changes before exporting.'); return; }
    try {
      const archive = await exportVault(keyRef.current);
      if (window.electronAPI?.exportEncryptedVault) {
        const result = await window.electronAPI.exportEncryptedVault(archive);
        if (result?.canceled) return;
        if (!result?.success) throw new Error('Export failed.');
      } else {
        const url = URL.createObjectURL(new Blob([JSON.stringify(archive)], { type: 'application/json' }));
        const anchor = document.createElement('a'); anchor.href = url;
        anchor.download = `quicknote-vault-${new Date().toISOString().slice(0,10)}.json`;
        document.body.append(anchor); anchor.click(); anchor.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
      showToast('Encrypted vault backup exported.');
    } catch { showToast('Could not export the encrypted vault.'); }
  };

  const chooseRestoreArchive = async event => {
    const file = event.target.files?.[0]; event.target.value = '';
    if (!file) return;
    try {
      if (file.size > MAX_ARCHIVE_BYTES) throw new Error('Backup exceeds the size limit.');
      const archive = assertVaultArchive(JSON.parse(await file.text()));
      setRestoreArchive(archive); setRestorePassword(''); setRestoreError('');
    } catch (error) { if (unlocked) showToast('Could not read backup file.'); else setUnlockError('Could not read backup file.'); }
  };

  const loadDesktopBackup = async () => {
    try {
      const archive = await window.electronAPI?.loadEncryptedVault?.();
      if (!archive) { if (unlocked) showToast('No encrypted desktop backup available.'); else setUnlockError('No encrypted desktop backup available.'); return; }
      setRestoreArchive(archive); setRestorePassword(''); setRestoreError('');
    } catch { if (unlocked) showToast('Could not open encrypted desktop backup.'); else setUnlockError('Could not open encrypted desktop backup.'); }
  };

  const performRestore = async event => {
    event.preventDefault(); if (restoring || !restoreArchive || !restorePassword) return;
    setRestoring(true); setRestoreError('');
    sessionClosingRef.current = true; editor?.setEditable(false);
    try {
      if (unlocked && !await drainSaves()) throw new Error('Save pending changes before restoring.');
      await restoreVault(restoreArchive, restorePassword);
      if (window.electronAPI?.saveEncryptedVault) {
        try { await window.electronAPI.saveEncryptedVault(restoreArchive); } catch { /* the browser vault is already restored */ }
      }
      keyRef.current = null; draftsRef.current.clear(); setRestorePassword('');
      if (window.electronAPI?.reloadVault) window.electronAPI.reloadVault();
      else window.location.reload();
    } catch (error) { setRestoreError(error?.message || 'Could not authenticate the encrypted backup.'); }
    finally { setRestoring(false); sessionClosingRef.current = false; if (keyRef.current && !decryptFailedRef.current) editor?.setEditable(true); }
  };

  const activeNote = notes.find(n => n.id === activeNoteId);
  const restoreInput = <input ref={restoreFileRef} type="file" accept="application/json,.json" hidden onChange={chooseRestoreArchive} />;
  const restoreDialog = restoreArchive && (
    <div className="settings-panel" style={{ zIndex: 4000000, WebkitAppRegion: 'no-drag' }} onClick={event => event.stopPropagation()}>
      <form className="settings-card" onSubmit={performRestore}>
        <h2>Restore encrypted vault</h2>
        <p style={{ fontSize: 13, marginBottom: 12, color: '#bbb' }}>This replaces the current vault only after the backup and its passphrase have been verified. Use the passphrase that protected the backup.</p>
        <input type="password" placeholder="Backup passphrase" autoComplete="off" value={restorePassword} onChange={event => setRestorePassword(event.target.value)} style={{ width: '100%', padding: 10, color: 'white', background: '#111', border: '1px solid #555', borderRadius: 8 }} required />
        {restoreError && <p role="alert" style={{ color: '#ff9d9d', fontSize: 13, marginTop: 10 }}>{restoreError}</p>}
        <button className="done-btn" type="submit" disabled={restoring}>{restoring ? 'Verifying…' : 'Restore vault'}</button>
        <button className="done-btn" type="button" style={{ background: 'rgba(255,255,255,0.06)' }} disabled={restoring} onClick={() => { setRestoreArchive(null); setRestorePassword(''); setRestoreError(''); }}>Cancel</button>
      </form>
    </div>
  );

  const shortcutDialog = isElectron && showShortcut && shortcutStatus && (
    <ShortcutPanel status={shortcutStatus} setStatus={setShortcutStatus} onDone={() => setShowShortcut(false)} />
  );

  // E2EE lock gate — render the passphrase screen until the in-memory key is set.
  // (Placed after ALL hooks so React's rules-of-hooks hold.)
  if (!unlocked) {
    const wrap = { position: 'fixed', inset: 0, background: '#0a0a0a', color: '#eee', display: 'flex', alignItems: 'center', justifyContent: 'center', WebkitAppRegion: 'drag' };
    const card = { width: 320, maxWidth: '85vw', maxHeight: '95vh', overflowY: 'auto', background: '#141414', border: '1px solid rgba(255,255,255,0.08)', borderRadius: 14, padding: 24, display: 'flex', flexDirection: 'column', gap: 12, WebkitAppRegion: 'no-drag' };
    const inp = { background: '#0e0e0e', border: '1px solid rgba(255,255,255,0.12)', borderRadius: 8, color: '#fff', padding: '10px 12px', fontSize: 14, outline: 'none' };
    const btn = { background: '#2a6cff', border: 'none', borderRadius: 8, color: '#fff', padding: '10px 12px', fontSize: 14, cursor: 'pointer', opacity: unlocking ? 0.6 : 1 };
    return (
      <div style={wrap}>
        <form style={card} onSubmit={handleUnlock}>
          <div style={{ fontSize: 18, fontWeight: 600 }}>🔒 QuickNote</div>
          {e2eeStage === 'loading' && <div style={{ fontSize: 13, opacity: 0.7 }}>Loading…</div>}
          {e2eeStage === 'create' && (
            <>
              <div style={{ fontSize: 12.5, opacity: 0.7, lineHeight: 1.5 }}>Create a passphrase for your local notes and encrypted backups. Keep it somewhere safe because it cannot be reset.</div>
              <input style={inp} type="password" autoFocus autoComplete="new-password" placeholder="New passphrase (min 10 chars)" value={passInput} onChange={(e) => setPassInput(e.target.value)} />
              <input style={inp} type="password" autoComplete="new-password" placeholder="Confirm passphrase" value={passConfirm} onChange={(e) => setPassConfirm(e.target.value)} />
            </>
          )}
          {e2eeStage === 'enter' && (
            <>
              <div style={{ fontSize: 12.5, opacity: 0.7 }}>Enter your passphrase to unlock your notes.</div>
              <input style={inp} type="password" autoFocus autoComplete="off" placeholder="Passphrase" value={passInput} onChange={(e) => setPassInput(e.target.value)} />
            </>
          )}
          {unlockError && <div style={{ fontSize: 12.5, color: '#ff6b6b' }}>{unlockError}</div>}
          {(e2eeStage === 'create' || e2eeStage === 'enter') && (
            <button style={btn} type="submit" disabled={unlocking}>{unlocking ? 'Working…' : e2eeStage === 'create' ? 'Create & unlock' : 'Unlock'}</button>
          )}
          {e2eeStage === 'error' && <button style={btn} type="button" onClick={() => window.location.reload()}>Retry</button>}
          {e2eeStage !== 'loading' && <button style={{ ...btn, background: '#242424' }} type="button" onClick={() => restoreFileRef.current?.click()} disabled={unlocking}>Restore encrypted backup</button>}
          {isElectron && e2eeStage !== 'loading' && <button style={{ ...btn, background: '#242424' }} type="button" onClick={loadDesktopBackup} disabled={unlocking}>Restore desktop backup</button>}
          {isElectron && shortcutStatus && <button style={{ ...btn, background: '#242424' }} type="button" onClick={() => setShowShortcut(true)}>Note shortcut: {shortcutStatus.active || 'System tray'}</button>}
          {isElectron && <button style={{ ...btn, background: '#242424' }} type="button" onClick={() => window.electronAPI?.closeWindow()}>Hide window</button>}
        </form>
        {restoreInput}{restoreDialog}{shortcutDialog}
      </div>
    );
  }

  return (
    <div className={`app-container ${isElectron ? 'is-electron' : ''} ${isFullscreen ? 'is-maximized' : ''} ${isSidebarCollapsed ? 'sidebar-collapsed' : 'sidebar-expanded'}`} onClick={() => { if (contextMenuPos) setContextMenuPos(null); if (showOverflow) setShowOverflow(false); if (showIconPicker) setShowIconPicker(false); if (mobilePopover) setMobilePopover(null); }}>
      {restoreInput}{restoreDialog}{shortcutDialog}
      {/* Global Search Overlay (Ctrl+P) */}
      {showSearch && (
        <div className="search-overlay" onClick={(e) => { if (e.target === e.currentTarget) setShowSearch(false); }}>
          <div className="search-card">
            <div className="search-input-wrapper">
              <Search size={18} />
              <input
                ref={searchInputRef}
                autoFocus
                placeholder="Search notes..."
                value={searchQuery}
                onChange={(e) => { setSearchQuery(e.target.value); setSearchHighlight(0); }}
                onKeyDown={(e) => {
                  if (e.key === 'ArrowDown') { e.preventDefault(); setSearchHighlight(prev => Math.min(prev + 1, searchResults.length - 1)); }
                  if (e.key === 'ArrowUp') { e.preventDefault(); setSearchHighlight(prev => Math.max(prev - 1, 0)); }
                  if (e.key === 'Enter' && searchResults.length > 0) {
                    setActiveNoteId(searchResults[searchHighlight].id);
                    setShowSearch(false);
                    setIsSidebarCollapsed(true);
                  }
                }}
              />
              <button onClick={() => setShowSearch(false)} style={{ background: 'none', border: 'none', color: '#888', cursor: 'pointer' }}><X size={16} /></button>
            </div>
            <div className="search-results">
              {searchResults.length > 0 ? searchResults.map((n, i) => (
                <div
                  key={n.id}
                  className={`search-result-item ${i === searchHighlight ? 'highlighted' : ''}`}
                  onClick={() => { setActiveNoteId(n.id); setShowSearch(false); setIsSidebarCollapsed(true); }}
                >
                  <div className="section-icon">{ICON_MAP[n.icon] || <Hash size={16} />}</div>
                  <div>
                    <div className="search-result-title">{n.title}</div>
                    {n.updatedAt && <div className="search-result-preview">{timeAgo(n.updatedAt)}</div>}
                  </div>
                </div>
              )) : <div className="search-empty">No notes found</div>}
            </div>
          </div>
        </div>
      )}
      {/* Settings */}
      {showSettings && (
        <div className="settings-panel" onClick={(e) => { if (e.target === e.currentTarget) setShowSettings(false); }}>
          <div className="settings-card">
            <h2>Preferences</h2>
            {isElectron && shortcutStatus && <div className="setting-group"><div className="setting-label-row"><label>Global note shortcut</label><span className="setting-value">{shortcutStatus.active || 'System tray'}</span></div><button className="done-btn secondary-shortcut" onClick={() => setShowShortcut(true)}>Change shortcut</button></div>}
            <div className="setting-group"><div className="setting-label-row"><label><Type size={18} /> Font Size</label><span className="setting-value">{fontSize}px</span></div><input type="range" min="12" max="32" step="1" value={fontSize} onChange={(e) => setFontSize(parseInt(e.target.value))} /></div>
            {isElectron && (<div className="setting-group"><div className="setting-label-row"><label><Eye size={18} /> Window Opacity</label><span className="setting-value">{Math.round(windowOpacity * 100)}%</span></div><input type="range" min="0.50" max="1.0" step="0.01" value={windowOpacity} onChange={(e) => setWindowOpacity(parseFloat(e.target.value))} /></div>)}
            <div className="setting-group">
              <div className="setting-label-row"><label>🔒 Local encrypted vault</label></div>
              <button className="done-btn secondary-shortcut" onClick={lockVault}>Lock vault</button>
              <button className="done-btn secondary-shortcut" onClick={exportEncrypted}>Export encrypted backup</button>
              <button className="done-btn secondary-shortcut" onClick={() => restoreFileRef.current?.click()}>Restore encrypted backup</button>
              {isElectron && <button className="done-btn secondary-shortcut" onClick={loadDesktopBackup}>Restore desktop backup</button>}
            </div>
            <button className="done-btn" onClick={() => setShowSettings(false)}>Done</button>
          </div>
        </div>
      )}
      {/* Full-screen image viewer — scroll to zoom, drag to pan */}
      {lightbox && (
        <div
          className="lightbox"
          // Close only on a genuine backdrop click — one whose mousedown STARTED on the
          // backdrop. A pan that starts on the image and releases on the backdrop no longer
          // eats the next click (the old lbMovedRef flag stayed set for one extra click).
          onMouseDown={(e) => { if (e.target === e.currentTarget) bdDownRef.current = true; }}
          onClick={() => { if (bdDownRef.current) setLightbox(null); bdDownRef.current = false; }}
          onWheel={(e) => {
            setZoom((z) => {
              const next = Math.min(8, Math.max(1, z * (e.deltaY < 0 ? 1.2 : 1 / 1.2)));
              if (next === 1) setPan({ x: 0, y: 0 });
              return next;
            });
          }}
          onMouseMove={(e) => {
            const d = lbDragRef.current;
            if (!d) return;
            const dx = e.clientX - d.x;
            const dy = e.clientY - d.y;
            if (Math.abs(dx) > 3 || Math.abs(dy) > 3) lbMovedRef.current = true;
            setPan({ x: d.px + dx, y: d.py + dy });
          }}
          onMouseUp={() => { lbDragRef.current = null; }}
          onMouseLeave={() => { lbDragRef.current = null; }}
        >
          <img
            src={lightbox}
            alt=""
            draggable={false}
            className={zoom > 1 ? 'zoomed' : ''}
            style={{ transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})` }}
            onMouseDown={(e) => {
              e.stopPropagation();
              e.preventDefault();
              lbMovedRef.current = false;
              lbDragRef.current = { x: e.clientX, y: e.clientY, px: pan.x, py: pan.y };
            }}
            onClick={(e) => {
              e.stopPropagation();
              if (lbMovedRef.current) return;      // that was a pan, not a click
              const next = zoom > 1 ? 1 : 2.5;     // click toggles a quick 2.5x
              setZoom(next);
              if (next === 1) setPan({ x: 0, y: 0 });
            }}
          />
          <button className="lightbox-close" onClick={(e) => { e.stopPropagation(); setLightbox(null); }} title="Close (Esc)">✕</button>
          <div className="lightbox-bar" onClick={(e) => e.stopPropagation()}>
            <button onClick={() => setZoom((z) => Math.max(1, z / 1.4))} title="Zoom out">−</button>
            <span>{Math.round(zoom * 100)}%</span>
            <button onClick={() => setZoom((z) => Math.min(8, z * 1.4))} title="Zoom in">+</button>
            <button onClick={() => { setZoom(1); setPan({ x: 0, y: 0 }); }} title="Reset">Fit</button>
          </div>
          <div className="lightbox-hint">scroll to zoom · drag to move · Esc to go back</div>
        </div>
      )}
      {/* In-app confirm dialog (replaces native confirm() for delete / encrypt / restore) */}
      {confirmDialog && (
        <div className="modal-overlay" onClick={() => resolveConfirm(false)}>
          <div className="confirm-dialog" onClick={(e) => e.stopPropagation()}>
            <p className="confirm-message">{confirmDialog.message}</p>
            <div className="confirm-actions">
              <button className="confirm-btn-cancel" onClick={() => resolveConfirm(false)}>Cancel</button>
              <button className={`confirm-btn-ok ${confirmDialog.danger ? 'danger' : ''}`} onClick={() => resolveConfirm(true)}>{confirmDialog.confirmLabel}</button>
            </div>
          </div>
        </div>
      )}
      {/* Toast (replaces native alert() for info / success / error) */}
      {toast && <div className="app-toast">{toast}</div>}
      {/* Desktop FeatureBar (hidden on mobile via CSS) */}
      <FeatureBar editor={editor} contextMenuPos={contextMenuPos} setContextMenuPos={setContextMenuPos} />
      {/* Mobile Bottom Toolbar (hidden on desktop via CSS) */}
      {editor && !isElectron && (
        <>
          {mobilePopover && (
            <div className="mobile-color-popover">
              {(mobilePopover === 'color' ? COLORS : HIGHLIGHTS).map(c => (
                <div key={c} className="color-dot" style={{ background: c }} onClick={() => {
                  if (mobilePopover === 'color') editor.chain().focus().setColor(c).run();
                  else editor.chain().focus().toggleHighlight({ color: c }).run();
                  setMobilePopover(null);
                }} />
              ))}
              {mobilePopover === 'highlight' && (
                <div className="color-dot-clear" onClick={() => { editor.chain().focus().unsetHighlight().run(); setMobilePopover(null); }}>✕</div>
              )}
            </div>
          )}
          <div className="mobile-toolbar">
            <button onClick={() => editor.chain().focus().toggleBold().run()} className={editor.isActive('bold') ? 'is-active' : ''}><Bold size={16} /></button>
            <button onClick={() => editor.chain().focus().toggleItalic().run()} className={editor.isActive('italic') ? 'is-active' : ''}><Italic size={16} /></button>
            <button onClick={() => editor.chain().focus().toggleUnderline().run()} className={editor.isActive('underline') ? 'is-active' : ''}><UnderlineIcon size={16} /></button>
            <button onClick={() => editor.chain().focus().toggleStrike().run()} className={editor.isActive('strike') ? 'is-active' : ''}><Strikethrough size={16} /></button>
            <button onClick={() => setMobilePopover(p => p === 'color' ? null : 'color')} className={mobilePopover === 'color' ? 'is-active' : ''} title="Text color"><Palette size={16} /></button>
            <button onClick={() => setMobilePopover(p => p === 'highlight' ? null : 'highlight')} className={mobilePopover === 'highlight' || editor.isActive('highlight') ? 'is-active' : ''} title="Highlight"><Highlighter size={16} /></button>
            <button onClick={() => editor.chain().focus().toggleHeading({level:1}).run()} className={editor.isActive('heading',{level:1}) ? 'is-active' : ''}><Heading1 size={16} /></button>
            <button onClick={() => editor.chain().focus().toggleHeading({level:2}).run()} className={editor.isActive('heading',{level:2}) ? 'is-active' : ''}><Heading2 size={16} /></button>
            <button onClick={() => editor.chain().focus().toggleTaskList().run()} className={editor.isActive('taskList') ? 'is-active' : ''}><CheckCircle2 size={16} /></button>
            <button onClick={() => editor.chain().focus().toggleBulletList().run()} className={editor.isActive('bulletList') ? 'is-active' : ''}><ListIcon size={16} /></button>
            <button onClick={() => editor.chain().focus().toggleOrderedList().run()} className={editor.isActive('orderedList') ? 'is-active' : ''}><ListOrdered size={16} /></button>
            <button onClick={() => editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()} title="Insert table"><TableIcon size={16} /></button>
            <button onClick={() => { const {from,to}=editor.state.selection; const t=editor.state.doc.textBetween(from,to,' '); if(t) navigator.clipboard.writeText(t); }} title="Copy"><Copy size={16} /></button>
            <button onClick={async () => { try { const t = await navigator.clipboard.readText(); if (t) editor.chain().focus().insertContent({ type: 'text', text: t }).run(); } catch (err) { console.warn('paste failed', err); } }} title="Paste"><ClipboardPaste size={16} /></button>
            <button onClick={() => editor.chain().focus().clearNodes().unsetAllMarks().run()} title="Clear"><RemoveFormatting size={16} /></button>
            {editor.isActive('table') && (
              <>
                <button onClick={() => editor.chain().focus().addRowAfter().run()} title="Add row"><Rows3 size={16} /></button>
                <button onClick={() => editor.chain().focus().addColumnAfter().run()} title="Add column"><Columns3 size={16} /></button>
                <button onClick={() => editor.chain().focus().deleteTable().run()} title="Delete table" style={{ color: '#ff6b6b' }}><Trash2 size={16} /></button>
              </>
            )}
          </div>
        </>
      )}
      {/* Mobile drawer scrim — tap outside to close */}
      {isMobile && !isSidebarCollapsed && (
        <div className="sidebar-scrim" onClick={() => setIsSidebarCollapsed(true)} />
      )}
      {/* Sidebar */}
      <aside className="sidebar">
        <div className="sidebar-header">
           <button className="hamburger-btn" onClick={(e) => { e.stopPropagation(); setIsSidebarCollapsed(!isSidebarCollapsed); }}><Menu size={24} /></button>
           <span className="sidebar-title">QUICKNOTE</span>
        </div>
        <div className="sidebar-scroll">
          <DndContext collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
            <SortableContext items={notes.map(n => n.id)} strategy={verticalListSortingStrategy}>
              {notes.map(n => <SortableItem key={n.id} id={n.id} note={n} activeNoteId={activeNoteId} onSelect={(id) => { setActiveNoteId(id); setIsSidebarCollapsed(true); }} deleteNote={deleteNote} />)}
            </SortableContext>
          </DndContext>
        </div>
        <div className="sidebar-footer">
          <button className="sidebar-btn" onClick={addNewNote} title="New Entry"><Plus size={22} /></button>
          {isElectron && <button className="sidebar-btn" onClick={loadDesktopBackup} title="Restore encrypted desktop backup"><HardDrive size={18} /></button>}
          {isElectron && <button className="sidebar-btn" onClick={() => window.electronAPI?.openBackupFolder?.()} title="Open encrypted backup folder"><FolderOpen size={18} /></button>}
          <button className="sidebar-btn" onClick={() => setShowSettings(true)} title="Settings"><SettingsIcon size={20} /></button>
        </div>
      </aside>
      {/* Main Content */}
      <main className="main-content">
        <header className="header" onDoubleClick={() => window.electronAPI?.toggleMaximize()}>
          <div className="header-left">
            <button className="hamburger-btn" onClick={(e) => { e.stopPropagation(); setIsSidebarCollapsed(false); }}><Menu size={24} /></button>
            <div className="header-title-area">
              <div className="title-row">
                <div className="icon-wrapper">
                  <div ref={iconRef} className="current-icon" title="Change icon" style={{ cursor: activeNote ? 'pointer' : 'default' }} onClick={(e) => { e.stopPropagation(); if (!activeNote) return; if (!showIconPicker && iconRef.current) { const r = iconRef.current.getBoundingClientRect(); setIconPickerPos({ top: r.bottom + 8, left: r.left }); } setShowIconPicker(v => !v); }}>{ICON_MAP[activeNote?.icon] || <Hash size={18} />}</div>
                  {showIconPicker && activeNote && iconPickerPos && (
                    <div className="icon-picker" style={{ position: 'fixed', top: iconPickerPos.top, left: iconPickerPos.left }} onClick={(e) => e.stopPropagation()}>
                      {Object.keys(ICON_MAP).map(k => (
                        <div key={k} className={`icon-option ${activeNote.icon === k ? 'active' : ''}`} title={k} onClick={() => { updateNoteMeta(activeNote.id, { icon: k }); setShowIconPicker(false); }}>{ICON_MAP[k]}</div>
                      ))}
                    </div>
                  )}
                </div>
                {isEditingTitle ? (
                  <div className="title-edit">
                    <input ref={titleInputRef} autoFocus value={tempTitle} onChange={(e) => setTempTitle(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && handleTitleBlur()} onBlur={handleTitleBlur} />
                  </div>
                ) : (
                  <div className="title-display" onClick={() => { setTempTitle(activeNote?.title || ''); setIsEditingTitle(true); }} onDoubleClick={(e) => e.stopPropagation()}>
                    {activeNote?.title} <Edit2 size={12} className="edit-icon" />
                  </div>
                )}
                {isSaving && <div className="saving-dot" />}
                <span className="word-count">{wordCount} words</span>
              </div>
            </div>
          </div>
          <div className="header-actions">
            <button className="header-btn" onClick={() => { setShowSearch(true); setSearchQuery(''); }} title="Search Notes (Ctrl+P)"><Search size={18} /></button>
            {!isMobile ? (
              <>
                <button className="header-btn" onClick={openHistory} title="Version History"><History size={18} /></button>
                <button className="header-btn" onClick={handleSelectAllCopy} title="Copy All (Ctrl+Shift+C)"><ClipboardCheck size={18} /></button>
                <button className="header-btn" onClick={() => setShowFindBar(prev => !prev)} title="Find in note (Ctrl+F)"><Search size={16} /></button>
              </>
            ) : (
              <div className="overflow-wrap">
                <button className="header-btn" onClick={(e) => { e.stopPropagation(); setShowOverflow(o => !o); }} title="More"><MoreHorizontal size={20} /></button>
                {showOverflow && (
                  <div className="overflow-menu" onClick={(e) => e.stopPropagation()}>
                    <button onClick={() => { openHistory(); setShowOverflow(false); }}><History size={16} /> Version history</button>
                    <button onClick={() => { handleSelectAllCopy(); setShowOverflow(false); }}><ClipboardCheck size={16} /> Copy all</button>
                    <button onClick={() => { setShowFindBar(p => !p); setShowOverflow(false); }}><Search size={16} /> Find in note</button>
                  </div>
                )}
              </div>
            )}
            {isElectron && (
              <>
                <button className="header-btn" onClick={() => window.electronAPI?.toggleMaximize()}>{isFullscreen ? <Minimize2 size={20} /> : <Maximize2 size={20} />}</button>
                <button className="header-btn close" onClick={() => window.electronAPI?.closeWindow()}><X size={20} /></button>
              </>
            )}
          </div>
        </header>
        {/* Find Bar */}
        {showFindBar && (
          <div className="find-bar">
            <Search size={14} />
            <input ref={findInputRef} autoFocus placeholder="Find in note..." value={findQuery} onChange={(e) => setFindQuery(e.target.value)} onKeyDown={(e) => { if (e.key === 'Escape') { setShowFindBar(false); setFindQuery(''); } else if (e.key === 'Enter') { e.preventDefault(); findStep(e.shiftKey ? -1 : 1); } }} />
            <span className="find-count">{findQuery ? `${findCount ? findActive + 1 : 0}/${findCount}` : ''}</span>
            <button onClick={() => findStep(-1)} disabled={!findCount} title="Previous (Shift+Enter)"><ChevronUp size={14} /></button>
            <button onClick={() => findStep(1)} disabled={!findCount} title="Next (Enter)"><ChevronDown size={14} /></button>
            <button onClick={() => { setShowFindBar(false); setFindQuery(''); }}><X size={14} /></button>
          </div>
        )}
        <div className="content-wrapper" onContextMenu={(e) => { e.preventDefault(); setContextMenuPos({ x: e.clientX, y: e.clientY }); }}>
          {saveError && <div role="alert" style={{ margin: '12px 16px', padding: 12, borderRadius: 8, background: '#3a2020', color: '#ffb3b3', fontSize: 13 }}>{saveError} <button type="button" onClick={drainSaves}>Retry save</button></div>}
          {backupError && <div role="alert" style={{ margin: '12px 16px', padding: 12, borderRadius: 8, background: '#392e17', color: '#f5d693', fontSize: 13 }}>{backupError}</div>}
          {decryptError && (
            <div style={{ margin: '12px 16px', padding: '12px 14px', borderRadius: 10, background: 'rgba(255,77,77,0.12)', border: '1px solid rgba(255,77,77,0.4)', color: '#ffb3b3', fontSize: 13, lineHeight: 1.5 }}>
              🔒 This note couldn&apos;t be decrypted with the current passphrase. <strong>Your note is safe</strong> — it&apos;s still encrypted in this device, untouched. Don&apos;t type here (saving is disabled for this note); reopen the app with the correct passphrase to read it.
            </div>
          )}
          <div className="editor-centered prose prose-invert"><EditorContent editor={editor} /></div>
          {notes.length === 0 && (
            <div className="empty-state">
              <div className="empty-state-icon"><FileCode size={40} /></div>
              <h2>Your notebook is empty</h2>
              <p>Create your first encrypted note to get started.</p>
              <button className="empty-state-btn" onClick={addNewNote}><Plus size={18} /> Create your first note</button>
            </div>
          )}
        </div>
      </main>

      {/* Version History Panel */}
      {showHistory && (
        <div className="settings-panel" onClick={(e) => { if (e.target === e.currentTarget) setShowHistory(false); }}>
          <div className="settings-card" style={{ maxHeight: '70vh', overflow: 'hidden', display: 'flex', flexDirection: 'column' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
              <h2 style={{ margin: 0 }}>Version History</h2>
              <button onClick={() => setShowHistory(false)} style={{ background: 'none', border: 'none', color: '#888', cursor: 'pointer' }}><X size={20} /></button>
            </div>
            <div style={{ flex: 1, overflowY: 'auto' }}>
              {backupList.length === 0 ? (
                <div style={{ textAlign: 'center', padding: 32, color: 'rgba(255,255,255,0.3)', fontSize: 13 }}>Previous encrypted versions appear here after you edit and autosave a note.</div>
              ) : backupList.map((b, i) => {
                const text = (pmText(b.content) || '').replace(/\s+/g, ' ').trim().slice(0, 80) || 'Empty';
                return (
                  <div key={i} style={{ padding: '12px 0', borderBottom: '1px solid rgba(255,255,255,0.05)', display: 'flex', alignItems: 'center', gap: 12 }}>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontSize: 12, color: 'rgba(255,255,255,0.4)', marginBottom: 4 }}>{timeAgo(b.timestamp)} — {new Date(b.timestamp).toLocaleString()}</div>
                      <div style={{ fontSize: 13, color: 'rgba(255,255,255,0.7)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{text}</div>
                    </div>
                    <button onClick={() => restoreBackup(b)} style={{ background: 'rgba(255,255,255,0.05)', border: '1px solid rgba(255,255,255,0.1)', borderRadius: 8, color: 'white', padding: '6px 12px', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, flexShrink: 0 }}><RotateCcw size={12} /> Restore</button>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}
      {/* Copy Toast */}
      {copyToast && <div className="copy-toast">✓ Copied to clipboard</div>}
    </div>
  );
}

export default App;
