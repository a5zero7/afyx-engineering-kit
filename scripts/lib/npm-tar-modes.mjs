import { gunzipSync, gzipSync } from 'node:zlib';

/**
 * NTFS keeps no executable bit, so `npm pack` on Windows writes 0644 for every script.
 * Rewrite the modes from what Git recorded; the result matches a Linux build byte for byte.
 * @param {Buffer} tgz npm tarball
 * @param {Iterable<string>} executables package-relative paths Git records as 100755
 */
export function restoreExecutableModes(tgz, executables) {
  const wanted = new Set([...executables].map((path) => `package/${path}`));
  const tar = gunzipSync(tgz);
  const text = (at, length) => tar.toString('utf8', at, at + length).replace(/\0.*$/s, '');
  let restored = 0;
  for (let at = 0; at + 512 <= tar.length && tar[at] !== 0;) {
    const size = Number.parseInt(text(at + 124, 12).trim() || '0', 8);
    if (!Number.isSafeInteger(size)) throw new Error('Unreadable tar entry size');
    const prefix = text(at + 345, 155);
    const name = prefix ? `${prefix}/${text(at, 100)}` : text(at, 100);
    if (wanted.has(name) && !text(at + 100, 8).startsWith('000755')) {
      tar.write('000755', at + 100, 'latin1');
      tar.fill(0x20, at + 148, at + 156);
      let sum = 0;
      for (let i = at; i < at + 512; i++) sum += tar[i];
      tar.write(`${sum.toString(8).padStart(6, '0')} \0`, at + 148, 'latin1');
      restored++;
    }
    at += 512 + Math.ceil(size / 512) * 512;
  }
  if (restored === 0) return tgz;
  const out = gzipSync(tar, { level: 9 });
  out[9] = 0xff; // gzip OS byte: "unknown", as npm writes on every platform
  return out;
}
