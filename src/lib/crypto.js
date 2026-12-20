/* global crypto, btoa, atob, TextEncoder, TextDecoder */
// Local vault encryption for IsaacNote.
// AES-256-GCM with a key derived from the user's passphrase via PBKDF2-SHA256.
//
// Design guarantees:
//  - The passphrase and derived key remain in memory. Only encrypted blobs plus
//    non-secret metadata are written to local storage.
//  - The same passphrase and salt derive the same key for an encrypted restore.
//    The salt is non-secret and stored alongside a verifier.
//  - AES-GCM is authenticated: any tampering or wrong key fails to decrypt
//    (throws) rather than returning garbage — so we can never silently load
//    corrupt content into the editor.
//
// Runs in Chromium via Electron or the loopback browser development server.

const PBKDF2_ITERATIONS = 600000;
const te = new TextEncoder();
const td = new TextDecoder();

// Chunked base64 so large notes (100KB+) don't blow the call stack.
function bufToB64(buf) {
  const bytes = new Uint8Array(buf);
  let bin = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK));
  }
  return btoa(bin);
}
function b64ToBuf(b64) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

export function randomSaltB64() {
  return bufToB64(crypto.getRandomValues(new Uint8Array(16)));
}

export async function deriveKey(passphrase, saltB64) {
  const baseKey = await crypto.subtle.importKey(
    'raw', te.encode(passphrase), { name: 'PBKDF2' }, false, ['deriveKey']
  );
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt: b64ToBuf(saltB64), iterations: PBKDF2_ITERATIONS, hash: 'SHA-256' },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false, // prevent exporting the raw key via Web Crypto
    ['encrypt', 'decrypt']
  );
}

// `aad` (additional authenticated data) binds a ciphertext to a context — we pass
// the note id, so a blob encrypted for note A cannot be swapped into note B's doc
// (defense-in-depth against anyone who could write to the DB). Decrypt must pass
// the SAME aad or it fails.
export async function encryptJSON(value, key, aad) {
  const iv = crypto.getRandomValues(new Uint8Array(12)); // fresh IV per write
  const params = { name: 'AES-GCM', iv };
  if (aad != null) params.additionalData = te.encode(String(aad));
  const ct = await crypto.subtle.encrypt(params, key, te.encode(JSON.stringify(value)));
  return { iv: bufToB64(iv), ct: bufToB64(ct) };
}

export async function decryptJSON(blob, key, aad) {
  const params = { name: 'AES-GCM', iv: b64ToBuf(blob.iv) };
  if (aad != null) params.additionalData = te.encode(String(aad));
  const pt = await crypto.subtle.decrypt(params, key, b64ToBuf(blob.ct));
  return JSON.parse(td.decode(pt));
}

// Verifier: a known constant encrypted with the key to check the passphrase.
const VERIFIER_PLAINTEXT = 'isaacnote-e2ee-v1';
export async function makeVerifier(key) {
  return encryptJSON(VERIFIER_PLAINTEXT, key);
}
export async function checkPassphrase(verifierBlob, key) {
  try {
    return (await decryptJSON(verifierBlob, key)) === VERIFIER_PLAINTEXT;
  } catch {
    return false;
  }
}

// True when a local note document is in encrypted form.
export function isEncrypted(note) {
  return !!(note && note.enc === true && note.encContent && note.encContent.iv);
}
