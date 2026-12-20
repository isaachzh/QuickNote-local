import test from 'node:test';
import assert from 'node:assert/strict';
import 'fake-indexeddb/auto';

// The test process uses only a synthetic, in-memory IndexedDB instance.
globalThis.BroadcastChannel = undefined;
const store = await import('../src/lib/localStore.js');
const crypt = await import('../src/lib/crypto.js');
const backup = await import('../src/lib/encryptedBackups.js');
const archiveFormat = await import('../src/lib/vaultArchive.js');

const passphrase = 'test-vault-passphrase-2026';
const noteId = 'test-note-a';
const empty = { type: 'doc', content: [{ type: 'paragraph' }] };
const textDoc = text => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] });
const richDoc = {
  type: 'doc',
  content: [
    { type: 'paragraph', content: [{ type: 'text', text: 'fictional private content marker' }] },
    { type: 'image', attrs: { src: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==' } },
  ],
};

function tamper(blob) {
  const ct = (blob.ct[0] === 'A' ? 'B' : 'A') + blob.ct.slice(1);
  return { ...blob, ct };
}

test('local vault authentication, serialized encrypted autosave and authenticated recovery', async t => {
  const salt = crypt.randomSaltB64();
  const key = await crypt.deriveKey(passphrase, salt);
  const wrong = await crypt.deriveKey('wrong-fictional-passphrase', salt);
  const verifier = await crypt.makeVerifier(key);
  const metadata = { id: '_e2ee_meta', isMeta: true, v: 1, salt, verifier };

  await t.test('AES-GCM authenticates data and its record context', async () => {
    const encrypted = await crypt.encryptJSON(richDoc, key, 'test-note-a|content');
    assert.deepEqual(await crypt.decryptJSON(encrypted, key, 'test-note-a|content'), richDoc);
    assert.equal(await crypt.checkPassphrase(verifier, wrong), false);
    await assert.rejects(crypt.decryptJSON(encrypted, wrong, 'test-note-a|content'));
    await assert.rejects(crypt.decryptJSON(encrypted, key, 'test-note-b|content'));
    await assert.rejects(crypt.decryptJSON(tamper(encrypted), key, 'test-note-a|content'));
  });

  await t.test('first vault setup is atomic and does not overwrite the key', async () => {
    assert.equal(await store.hasVaultRecords(), false);
    const results = await Promise.all([store.createVaultMeta(metadata), store.createVaultMeta({ ...metadata, salt: crypt.randomSaltB64() })]);
    assert.equal(results.filter(result => result.created).length, 1);
    assert.deepEqual((await store.getDoc(store.doc(store.db, 'notes', '_e2ee_meta'))).data(), metadata);
  });

  await t.test('concurrent saves retain full encrypted versions and the last submitted change', async () => {
    await store.setDoc(store.doc(store.db, 'notes', noteId), {
      id: noteId, enc: true, icon: 'hash', order: 1, updatedAt: new Date().toISOString(),
      encContent: await crypt.encryptJSON(richDoc, key, noteId + '|content'),
      encTitle: await crypt.encryptJSON('fictional private title marker', key, noteId + '|title'),
    }, { expectedMeta: metadata });
    const firstEdit = textDoc('first fictional edit');
    const secondEdit = textDoc('second fictional edit');
    await Promise.all([backup.saveNoteWithHistory(noteId, firstEdit, key), backup.saveNoteWithHistory(noteId, secondEdit, key)]);
    const actual = (await store.getDoc(store.doc(store.db, 'notes', noteId))).data();
    assert.deepEqual(await crypt.decryptJSON(actual.encContent, key, noteId + '|content'), secondEdit);
    const history = await backup.readBackups(noteId, key);
    assert.deepEqual(history.map(version => version.content), [firstEdit, richDoc]);
    const raw = JSON.stringify(await store.readVaultRecords());
    assert.doesNotMatch(raw, /fictional private title marker|fictional private content marker|first fictional edit|data:image|test-vault-passphrase/);
  });

  let savedArchive;
  await t.test('clearing a note saves an empty document, and history can restore it with images', async () => {
    await backup.saveNoteWithHistory(noteId, empty, key);
    let row = (await store.getDoc(store.doc(store.db, 'notes', noteId))).data();
    assert.deepEqual(await crypt.decryptJSON(row.encContent, key, noteId + '|content'), empty);
    const prior = (await backup.readBackups(noteId, key)).find(version => JSON.stringify(version.content) === JSON.stringify(richDoc));
    assert.ok(prior);
    await backup.saveNoteWithHistory(noteId, prior.content, key);
    row = (await store.getDoc(store.doc(store.db, 'notes', noteId))).data();
    assert.deepEqual(await crypt.decryptJSON(row.encContent, key, noteId + '|content'), richDoc);
    savedArchive = await backup.exportVault(key);
    assert.doesNotMatch(JSON.stringify(savedArchive), /fictional private|data:image|test-vault-passphrase/);
  });

  await t.test('wrong passphrase, tampering and remote image payloads cannot replace the vault', async () => {
    const before = await store.readVaultRecords();
    await assert.rejects(backup.restoreVault(savedArchive, 'incorrect-passphrase'));
    await assert.rejects(backup.restoreVault({ ...savedArchive, vault: tamper(savedArchive.vault) }, passphrase));
    const modified = structuredClone(before);
    modified.notes.find(note => note.id === noteId).encContent = await crypt.encryptJSON({
      type: 'doc', content: [{ type: 'image', attrs: { src: 'https://example.invalid/track.png' } }],
    }, key, noteId + '|content');
    const unsafe = { ...savedArchive, vault: await crypt.encryptJSON(modified, key, archiveFormat.ARCHIVE_AAD) };
    await assert.rejects(backup.restoreVault(unsafe, passphrase));
    assert.deepEqual(await store.readVaultRecords(), before);
  });

  await t.test('history is bounded and deleted notes cannot be recreated by a delayed save', async () => {
    for (let n = 0; n < 12; n++) await backup.saveNoteWithHistory(noteId, textDoc(`test version ${n}`), key);
    assert.equal((await backup.readBackups(noteId, key)).length, 10);
    await store.deleteDoc(store.doc(store.db, 'notes', noteId), metadata);
    await assert.rejects(backup.saveNoteWithHistory(noteId, textDoc('delayed edit'), key));
    await assert.rejects(store.updateDoc(store.doc(store.db, 'notes', noteId), { order: 4 }, metadata));
    assert.equal((await store.getDoc(store.doc(store.db, 'notes', noteId))).exists(), false);
    assert.equal((await store.readVaultRecords()).history.length, 0);
  });

  await t.test('valid backup restores the encrypted vault atomically', async () => {
    await backup.restoreVault(savedArchive, passphrase);
    const row = (await store.getDoc(store.doc(store.db, 'notes', noteId))).data();
    assert.deepEqual(await crypt.decryptJSON(row.encContent, key, noteId + '|content'), richDoc);
    assert.ok((await backup.readBackups(noteId, key)).length > 0);
  });
});
