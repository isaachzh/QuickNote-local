import {
  db, doc, getDoc, readNoteHistory, readVaultRecords, commitNoteHistory, replaceVaultRecords,
} from './localStore.js';
import { checkPassphrase, decryptJSON, deriveKey, encryptJSON } from './crypto.js';
import {
  ARCHIVE_AAD, VAULT_FORMAT, VAULT_VERSION, MAX_ARCHIVE_BYTES, assertCiphertext, assertVaultArchive,
} from './vaultArchive.js';

const META_ID = '_e2ee_meta';
const MAX_VERSIONS = 10;
const pendingSaves = new Map();
const historyAAD = (noteId, versionId) => JSON.stringify(['isaacnote-history', noteId, versionId]);

function checkContent(content) {
  if (!content || typeof content !== 'object' || content.type !== 'doc'
      || (content.content !== undefined && !Array.isArray(content.content))) {
    throw new Error('Invalid or damaged note content.');
  }
  const stack = [content];
  while (stack.length) {
    const node = stack.pop();
    if (!node || typeof node !== 'object' || typeof node.type !== 'string') throw new Error('Invalid note node.');
    if (node.type === 'image' && !/^data:image\/(?:png|jpeg|webp|gif);base64,/i.test(node.attrs?.src || '')) {
      throw new Error('Only embedded raster images are supported in local notes.');
    }
    if (node.content !== undefined) {
      if (!Array.isArray(node.content)) throw new Error('Invalid note content.');
      stack.push(...node.content);
    }
  }
}

function checkId(id) {
  if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,160}$/.test(id) || id === META_ID) {
    throw new Error('Invalid vault note ID.');
  }
}

function hasOnly(value, required, optional = []) {
  return value && typeof value === 'object' && !Array.isArray(value)
      && required.every(key => Object.hasOwn(value, key))
      && Object.keys(value).every(key => required.includes(key) || optional.includes(key));
}

function checkMetadata(meta) {
  if (!hasOnly(meta, ['id', 'isMeta', 'v', 'salt', 'verifier']) || meta.id !== META_ID
      || meta.isMeta !== true || meta.v !== 1
      || typeof meta.salt !== 'string' || !/^[A-Za-z0-9+/]{22}==$/.test(meta.salt)) {
    throw new Error('Vault metadata is missing or damaged.');
  }
  assertCiphertext(meta.verifier, 1024);
}

function checkHistoryVersion(version) {
  if (!hasOnly(version, ['id', 'timestamp', 'blob'])
      || typeof version.id !== 'string' || !/^[0-9a-f-]{36}$/i.test(version.id)
      || typeof version.timestamp !== 'string' || !Number.isFinite(Date.parse(version.timestamp))) {
    throw new Error('Invalid vault backup version.');
  }
  assertCiphertext(version.blob);
}

async function save(noteId, content, key) {
  checkId(noteId);
  checkContent(content);
  const metaSnap = await getDoc(doc(db, 'notes', META_ID));
  const meta = metaSnap.data();
  checkMetadata(meta);
  if (!(await checkPassphrase(meta.verifier, key))) throw new Error('Vault changed. Unlock it again.');

  // Re-read after a competing tab saves. The previous version and new content
  // must refer to the same actual stored note; compare-and-swap protects that.
  for (let attempt = 0; attempt < 5; attempt++) {
    const snap = await getDoc(doc(db, 'notes', noteId));
    const note = snap.data();
    if (!note || note.deleted) throw new Error('The note was deleted.');
    assertCiphertext(note.encContent);
    const previous = await decryptJSON(note.encContent, key, noteId + '|content');
    checkContent(previous);
    if (JSON.stringify(previous) === JSON.stringify(content)) return;
    const id = crypto.randomUUID();
    const version = {
      id,
      timestamp: new Date().toISOString(),
      blob: await encryptJSON(previous, key, historyAAD(noteId, id)),
    };
    const encrypted = await encryptJSON(content, key, noteId + '|content');
    if (await commitNoteHistory(noteId, note.encContent, meta, encrypted, version)) return;
    const currentMeta = (await getDoc(doc(db, 'notes', META_ID))).data();
    if (!currentMeta || currentMeta.salt !== meta.salt || currentMeta.verifier?.ct !== meta.verifier?.ct
        || currentMeta.verifier?.iv !== meta.verifier?.iv) {
      throw new Error('Vault changed. Unlock it again.');
    }
  }
  throw new Error('Concurrent note update. Please retry saving.');
}

// Keep same-note asynchronous encryption requests in submission order in this
// renderer; IndexedDB compare-and-swap handles other windows at commit time.
export function saveNoteWithHistory(noteId, content, key) {
  const snapshot = structuredClone(content);
  const earlier = pendingSaves.get(noteId) || Promise.resolve();
  const task = earlier.catch(() => {}).then(() => save(noteId, snapshot, key));
  pendingSaves.set(noteId, task);
  const clear = () => { if (pendingSaves.get(noteId) === task) pendingSaves.delete(noteId); };
  task.then(clear, clear);
  return task;
}

export function drainPendingSaves() {
  return Promise.all([...pendingSaves.values()]);
}

export async function readBackups(noteId, key) {
  checkId(noteId);
  const records = await readNoteHistory(noteId);
  if (!Array.isArray(records) || records.length > MAX_VERSIONS) {
    throw new Error('Note backup history is damaged.');
  }
  return Promise.all(records.map(async record => {
    checkHistoryVersion(record);
    const content = await decryptJSON(record.blob, key, historyAAD(noteId, record.id));
    checkContent(content);
    return { id: record.id, timestamp: record.timestamp, content };
  }));
}

// Validate every individually authenticated note and version in a vault before
// encrypting an export or replacing a database after import. Unknown fields
// (including any accidental plaintext content/title) are deliberately refused.
async function validateRecords(records, key) {
  if (!hasOnly(records, ['notes', 'history']) || !Array.isArray(records.notes)
      || !Array.isArray(records.history) || records.notes.length === 0) {
    throw new Error('Invalid vault record list.');
  }
  const ids = new Set();
  const noteIds = new Set();
  let metadata;
  for (const note of records.notes) {
    if (note?.id === META_ID) {
      checkMetadata(note);
      if (metadata) throw new Error('Duplicate vault metadata.');
      metadata = note;
      continue;
    }
    checkId(note?.id);
    if (ids.has(note.id)) throw new Error('Duplicate note in backup.');
    ids.add(note.id);
    noteIds.add(note.id);
    if (!hasOnly(note, ['id', 'enc', 'encContent', 'encTitle'], ['icon', 'order', 'updatedAt', 'deleted'])
        || note.enc !== true
        || (note.icon !== undefined && (typeof note.icon !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(note.icon)))
        || (note.order !== undefined && !Number.isFinite(note.order))
        || (note.updatedAt !== undefined && (typeof note.updatedAt !== 'string' || !Number.isFinite(Date.parse(note.updatedAt))))
        || (note.deleted !== undefined && typeof note.deleted !== 'boolean')) {
      throw new Error('A note has invalid or unencrypted fields.');
    }
    assertCiphertext(note.encContent);
    assertCiphertext(note.encTitle);
    const [content, title] = await Promise.all([
      decryptJSON(note.encContent, key, note.id + '|content'),
      decryptJSON(note.encTitle, key, note.id + '|title'),
    ]);
    checkContent(content);
    if (typeof title !== 'string') throw new Error('Invalid encrypted note title.');
  }
  if (!metadata || !(await checkPassphrase(metadata.verifier, key))) {
    throw new Error('Vault metadata cannot be unlocked.');
  }
  const historyIds = new Set();
  for (const record of records.history) {
    if (!hasOnly(record, ['id', 'versions']) || !noteIds.has(record.id)
        || historyIds.has(record.id) || !Array.isArray(record.versions)
        || record.versions.length > MAX_VERSIONS) {
      throw new Error('Invalid note backup history.');
    }
    historyIds.add(record.id);
    const versionIds = new Set();
    for (const version of record.versions) {
      checkHistoryVersion(version);
      if (versionIds.has(version.id)) throw new Error('Duplicate backup version.');
      versionIds.add(version.id);
      const content = await decryptJSON(version.blob, key, historyAAD(record.id, version.id));
      checkContent(content);
    }
  }
  return metadata;
}

export async function exportVault(key) {
  await drainPendingSaves();
  const records = await readVaultRecords();
  const metadata = await validateRecords(records, key);
  // The outer GCM seal protects record ordering, membership and clear metadata
  // (e.g. icon/time) against modification, while every note also has its own seal.
  const vault = await encryptJSON(records, key, ARCHIVE_AAD);
  return assertVaultArchive({
    format: VAULT_FORMAT,
    version: VAULT_VERSION,
    salt: metadata.salt,
    verifier: metadata.verifier,
    vault,
  });
}

export async function restoreVault(archive, passphrase) {
  if (typeof archive === 'string') {
    if (archive.length > MAX_ARCHIVE_BYTES) throw new Error('The encrypted backup exceeds the supported size.');
    try { archive = JSON.parse(archive); }
    catch { throw new Error('The encrypted backup is not valid JSON.'); }
  }
  assertVaultArchive(archive);
  const key = await deriveKey(passphrase, archive.salt);
  if (!(await checkPassphrase(archive.verifier, key))) throw new Error('Wrong backup passphrase.');
  const records = await decryptJSON(archive.vault, key, ARCHIVE_AAD);
  const metadata = await validateRecords(records, key);
  if (metadata.salt !== archive.salt || metadata.verifier.iv !== archive.verifier.iv
      || metadata.verifier.ct !== archive.verifier.ct) {
    throw new Error('Backup metadata does not match the encrypted vault.');
  }

  // No database modification takes place before every record is authenticated.
  await drainPendingSaves();
  await replaceVaultRecords(records);
  return { noteCount: records.notes.length - 1, historyCount: records.history.length };
}
