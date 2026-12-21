// The public local edition has a separate IndexedDB namespace from previous builds.
const databaseName = 'isaacnote-local-vault-v1';
const notesStore = 'notes';
const historyStore = 'history';
const metaId = '_e2ee_meta';
const deleted = Symbol('deleted field');
const listeners = new Set();
const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel(databaseName) : null;
let connection;

export const db = databaseName;
export const collection = (_db, name) => ({ name });
export const doc = (_db, name, id) => ({ name, id });
export const query = reference => reference;
export const deleteField = () => deleted;

function database() {
  if (!connection) {
    connection = new Promise((resolve, reject) => {
      const open = indexedDB.open(databaseName, 1);
      open.onupgradeneeded = () => {
        for (const name of [notesStore, historyStore]) {
          if (!open.result.objectStoreNames.contains(name)) {
            open.result.createObjectStore(name, { keyPath: 'id' });
          }
        }
      };
      open.onsuccess = () => {
        const storage = open.result;
        storage.onversionchange = () => { storage.close(); connection = undefined; };
        resolve(storage);
      };
      open.onerror = () => reject(open.error);
      open.onblocked = () => reject(new Error('Close other QuickNote windows and reopen the vault.'));
    });
    connection.catch(() => { connection = undefined; });
  }
  return connection;
}

function requiredStore(name) {
  if (name !== notesStore && name !== historyStore) throw new Error('Unknown local vault collection.');
  return name;
}

// Resolve only when the IndexedDB transaction has completed. Request success
// handlers can set the result without awaiting and letting IndexedDB auto-commit.
async function transaction(stores, mode, action) {
  const storage = await database();
  return new Promise((resolve, reject) => {
    const work = storage.transaction(stores, mode);
    let result;
    let failure;
    const fail = error => { failure = error; try { work.abort(); } catch { reject(error); } };
    work.oncomplete = () => resolve(result);
    work.onabort = () => reject(failure || work.error || new Error('Local storage transaction aborted.'));
    try {
      action(work, value => { result = value; }, fail);
    } catch (problem) {
      fail(problem);
    }
  });
}

function readRequest(request, done) {
  request.onsuccess = () => done(request.result);
}

function snapshot(id, value) {
  return { id, exists: () => value !== undefined, data: () => structuredClone(value) };
}

export async function getDoc(ref) {
  const name = requiredStore(ref.name);
  return snapshot(ref.id, await transaction(name, 'readonly', (work, done) => {
    readRequest(work.objectStore(name).get(ref.id), done);
  }));
}

async function readSnapshot(ref) {
  if (ref.id !== undefined) return getDoc(ref);
  const name = requiredStore(ref.name);
  const rows = await transaction(name, 'readonly', (work, done) => {
    readRequest(work.objectStore(name).getAll(), done);
  });
  return { docs: rows.map(row => snapshot(row.id, row)), metadata: { fromCache: false, hasPendingWrites: false } };
}

function notify() {
  for (const listener of listeners) listener();
}

if (channel) channel.onmessage = notify;

function publishChange() {
  notify();
  channel?.postMessage('changed');
}

export function onSnapshot(ref, options, callback) {
  const next = typeof options === 'function' ? options : callback;
  let active = true;
  let generation = 0;
  const refresh = async () => {
    const count = ++generation;
    try {
      const result = await readSnapshot(ref);
      if (active && generation === count) next(result);
    } catch (problem) {
      console.error('Could not read the local vault.', problem);
    }
  };
  listeners.add(refresh);
  refresh();
  return () => {
    active = false;
    listeners.delete(refresh);
  };
}

export async function setDoc(ref, fields, options = {}) {
  const name = requiredStore(ref.name);
  if (name === notesStore && ref.id === metaId) throw new Error('Use the atomic vault setup operation.');
  await transaction(name, 'readwrite', (work, done, fail) => {
    const store = work.objectStore(name);
    const write = () => readRequest(store.get(ref.id), current => {
      try {
        if (options.merge && !current) throw new Error('The note was deleted.');
        const next = options.merge ? { ...current } : {};
        for (const [key, value] of Object.entries(fields)) {
          if (value === deleted) delete next[key];
          else next[key] = value;
        }
        store.put({ ...next, id: ref.id });
        done(undefined);
      } catch (error) { fail(error); }
    });
    if (name === notesStore && options.expectedMeta) {
      readRequest(store.get(metaId), metadata => {
        if (!sameMetadata(metadata, options.expectedMeta)) {
          fail(new Error('Vault changed. Unlock it again.')); return;
        }
        write();
      });
    } else write();
  });
  publishChange();
}

export const updateDoc = (ref, fields, expectedMeta) => setDoc(ref, fields, { merge: true, expectedMeta });

export async function deleteDoc(ref, expectedMeta) {
  if (ref.name !== notesStore || ref.id === metaId) throw new Error('Cannot delete vault metadata.');
  await transaction([notesStore, historyStore], 'readwrite', (work, done, fail) => {
    const notes = work.objectStore(notesStore);
    const remove = () => {
      notes.delete(ref.id);
      work.objectStore(historyStore).delete(ref.id);
    };
    if (expectedMeta) {
      readRequest(notes.get(metaId), metadata => {
        if (!sameMetadata(metadata, expectedMeta)) { fail(new Error('Vault changed. Unlock it again.')); return; }
        remove();
      });
    } else remove();
  });
  publishChange();
}

export async function hasVaultRecords() {
  const records = await readVaultRecords();
  return records.notes.length > 0 || records.history.length > 0;
}

// Missing metadata with existing content is a recovery condition, never an
// invitation to overwrite the encryption salt.
export async function createVaultMeta(fields) {
  const result = await transaction([notesStore, historyStore], 'readwrite', (work, done, fail) => {
    const notes = work.objectStore(notesStore);
    const history = work.objectStore(historyStore);
    readRequest(notes.get(metaId), current => {
      if (current) { done({ created: false, metadata: current }); return; }
      readRequest(notes.count(), noteCount => {
        readRequest(history.count(), historyCount => {
          if (noteCount || historyCount) { fail(new Error('Vault metadata is missing. Restore an encrypted backup before creating a vault.')); return; }
          const metadata = { ...fields, id: metaId };
          notes.add(metadata);
          done({ created: true, metadata });
        });
      });
    });
  });
  if (result.created) publishChange();
  return result;
}

export async function readVaultRecords() {
  return transaction([notesStore, historyStore], 'readonly', (work, done) => {
    let notes;
    let history;
    const finish = () => { if (notes && history) done({ notes, history }); };
    readRequest(work.objectStore(notesStore).getAll(), value => { notes = value; finish(); });
    readRequest(work.objectStore(historyStore).getAll(), value => { history = value; finish(); });
  });
}

export async function readNoteHistory(noteId) {
  const record = await getDoc(doc(db, historyStore, noteId));
  return record.exists() ? record.data().versions : [];
}

function sameMetadata(actual, expected) {
  return actual && actual.salt === expected.salt && actual.verifier?.iv === expected.verifier?.iv
    && actual.verifier?.ct === expected.verifier?.ct;
}

// Commit encrypted new content and its encrypted previous version together.
// An intervening edit or vault restore prevents a stale commit. Metadata edits
// made in another window are kept by merging into the current note.
export async function commitNoteHistory(noteId, expected, expectedMeta, encContent, previousVersion) {
  const committed = await transaction([notesStore, historyStore], 'readwrite', (work, done, fail) => {
    const notes = work.objectStore(notesStore);
    const history = work.objectStore(historyStore);
    readRequest(notes.get(metaId), metadata => {
      if (!sameMetadata(metadata, expectedMeta)) {
        done(false); return;
      }
      readRequest(notes.get(noteId), current => {
        if (!current || current.deleted) { fail(new Error('The note was deleted.')); return; }
        if (current.encContent?.iv !== expected.iv || current.encContent?.ct !== expected.ct) { done(false); return; }
        readRequest(history.get(noteId), record => {
          try {
            const versions = record?.versions ?? [];
            if (!Array.isArray(versions)) throw new Error('Note backup history is damaged.');
            if (previousVersion) history.put({ id: noteId, versions: [previousVersion, ...versions].slice(0, 10) });
            const next = { ...current, encContent, enc: true, updatedAt: new Date().toISOString() };
            delete next.content;
            notes.put(next);
            done(true);
          } catch (error) { fail(error); }
        });
      });
    });
  });
  if (committed) publishChange();
  return committed;
}

export async function replaceVaultRecords({ notes, history }) {
  await transaction([notesStore, historyStore], 'readwrite', work => {
    for (const [name, records] of [[notesStore, notes], [historyStore, history]]) {
      const store = work.objectStore(name);
      store.clear();
      for (const record of records) store.add(record);
    }
  });
  publishChange();
}
