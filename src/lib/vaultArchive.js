// Shared renderer/main-process envelope validation. Only ciphertext, its non-secret
// salt and the authenticated verifier are accepted as disk backup payloads.
export const VAULT_FORMAT = 'isaacnote-local-vault';
export const VAULT_VERSION = 1;
export const MAX_ARCHIVE_BYTES = 128 * 1024 * 1024;
export const ARCHIVE_AAD = 'isaacnote-local-vault:archive:v1';

function exactKeys(value, keys) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).length === keys.length
    && keys.every(key => Object.hasOwn(value, key));
}

function isBase64(value) {
  if (typeof value !== 'string' || !value.length || value.length % 4 !== 0) return false;
  const end = value.endsWith('==') ? 2 : value.endsWith('=') ? 1 : 0;
  const body = value.slice(0, value.length - end);
  return /^[A-Za-z0-9+/]+$/.test(body);
}

function decodedLength(value) {
  return value.length / 4 * 3 - (value.endsWith('==') ? 2 : value.endsWith('=') ? 1 : 0);
}

export function assertCiphertext(value, max = MAX_ARCHIVE_BYTES) {
  if (!exactKeys(value, ['iv', 'ct'])
      || !isBase64(value.iv) || decodedLength(value.iv) !== 12
      || typeof value.ct !== 'string' || value.ct.length > max
      || !isBase64(value.ct) || decodedLength(value.ct) < 16) {
    throw new Error('Invalid encrypted backup payload.');
  }
}

export function assertVaultArchive(archive) {
  if (!exactKeys(archive, ['format', 'version', 'salt', 'verifier', 'vault'])
      || archive.format !== VAULT_FORMAT || archive.version !== VAULT_VERSION
      || !isBase64(archive.salt) || decodedLength(archive.salt) !== 16) {
    throw new Error('Invalid QuickNote encrypted vault archive.');
  }
  assertCiphertext(archive.verifier, 1024);
  assertCiphertext(archive.vault, MAX_ARCHIVE_BYTES - 2048);
  return archive;
}
