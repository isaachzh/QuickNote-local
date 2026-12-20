import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomBytes, createCipheriv, createDecipheriv } from 'node:crypto';
import * as tasks from '../electron/tasks-store.js';

test('task widget starts empty, persists encrypted user data and refuses corrupted files', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'isaacnote-local-test-'));
  const file = path.join(dir, 'test-tasks.enc');
  const key = randomBytes(32);
  // Exercise the storage contract with a disposable authenticated encryption codec.
  // The real Electron application uses operating-system-backed safeStorage instead.
  const codec = {
    encode(value) {
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, iv);
      return Buffer.concat([iv, cipher.update(JSON.stringify(value)), cipher.final(), cipher.getAuthTag()]);
    },
    decode(bytes) {
      const decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12));
      decipher.setAuthTag(bytes.subarray(-16));
      return JSON.parse(Buffer.concat([decipher.update(bytes.subarray(12, -16)), decipher.final()]).toString());
    },
  };
  try {
    const state = tasks.load(file, new Date(), codec);
    assert.deepEqual(state.routines, []);
    assert.deepEqual(state.rules, []);
    assert.deepEqual(state.backlog, []);
    tasks.addRoutine(state, 'Synthetic task marker');
    tasks.addRule(state, 'Fictional test rule');
    assert.equal(tasks.save(file, state, codec), true);
    const encrypted = fs.readFileSync(file);
    assert.doesNotMatch(encrypted.toString(), /Synthetic task marker|Fictional test rule/);
    const recovered = tasks.load(file, new Date(), codec);
    assert.equal(recovered.routines[0].title, 'Synthetic task marker');
    assert.equal(recovered.rules[0].title, 'Fictional test rule');
    encrypted[encrypted.length - 1] ^= 1;
    fs.writeFileSync(file, encrypted);
    assert.throws(() => tasks.load(file, new Date(), codec), /could not be decrypted/);
    assert.deepEqual(fs.readFileSync(file), encrypted);
  } finally {
    // Delete only the single temporary file and the empty, uniquely created directory.
    if (fs.existsSync(file)) fs.unlinkSync(file);
    fs.rmdirSync(dir);
  }
});
