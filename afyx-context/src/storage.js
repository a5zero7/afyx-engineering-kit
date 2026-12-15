import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { StateCoordinator } from './coordination.js';
import { canPersistSegment } from './privacy.js';
import { AceError, assertNonEmpty } from './errors.js';

const CONTENT_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_LIFETIME_MS = 90 * 24 * 60 * 60 * 1000;
const GC_MIN_INTERVAL_MS = 60_000;
const STATE_FORMAT = 'ace.state/v1';
const SESSION_FORMAT = 'ace.session/v1';
const MAX_STATE_METADATA_BYTES = 65_536;
const MAX_SESSION_METADATA_BYTES = 16_777_216;
const MAX_SESSION_CONTENT = 100_000;
const MAX_OBSERVATIONS_PER_CONTENT = 256;
const MAX_IDENTITY_BYTES = 512;
const MAX_CONTENT_BLOB_BYTES = 1_048_576;
const TEMP_UUID = '[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}';
const STATE_TEMP = new RegExp(`^state\\.json\\.[0-9]+\\.${TEMP_UUID}\\.tmp$`, 'i');
const SESSION_TEMP = new RegExp(`^session\\.json\\.[0-9]+\\.${TEMP_UUID}\\.tmp$`, 'i');
const CONTENT_TEMP = new RegExp(`^([0-9a-f]{64})\\.txt\\.[0-9]+\\.${TEMP_UUID}\\.tmp$`, 'i');

export const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex');

function jsonText(value, maxBytes) {
  const text = `${JSON.stringify(value, null, 2)}\n`;
  if (Buffer.byteLength(text, 'utf8') > maxBytes) {
    throw new AceError('RESOURCE_LIMIT', `ACE metadata exceeds the ${maxBytes} byte limit`);
  }
  return text;
}

export function atomicText(file, content) {
  const temporary = `${file}.${process.pid}.${crypto.randomUUID()}.tmp`;
  let handle;
  try {
    handle = fs.openSync(temporary, 'wx', 0o600);
    fs.writeFileSync(handle, content, { encoding: 'utf8' });
    fs.fsyncSync(handle);
    fs.closeSync(handle);
    handle = undefined;
    fs.renameSync(temporary, file);
  } catch (error) {
    // A successful rename consumed the temporary; only a failed publication leaves one behind.
    if (handle !== undefined) fs.closeSync(handle);
    fs.rmSync(temporary, { force: true });
    throw error;
  }
}

function atomicJson(file, value, maxBytes) {
  atomicText(file, jsonText(value, maxBytes));
}

function assertNoAliases(target) {
  // Reject an aliased state root itself. Ancestors are intentionally not
  // rejected: macOS commonly exposes /var as a system alias to /private/var.
  if (fs.existsSync(target) && fs.lstatSync(target).isSymbolicLink()) {
    throw new AceError('UNSAFE_STATE_PATH', `state path is a symbolic link: ${target}`);
  }
}

function ensureDirectory(target) {
  if (fs.existsSync(target)) {
    const stat = fs.lstatSync(target);
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      throw new AceError('UNSAFE_STATE_PATH', `ACE directory is not an owned regular directory: ${target}`);
    }
    return;
  }
  fs.mkdirSync(target, { recursive: true });
}

function assertRegularFile(target) {
  const stat = fs.lstatSync(target);
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw new AceError('UNSAFE_STATE_PATH', `ACE file is not an owned regular file: ${target}`);
  }
}

function readContentFile(target) {
  assertRegularFile(target);
  if (fs.statSync(target).size > MAX_CONTENT_BLOB_BYTES) {
    throw new AceError('RESOURCE_LIMIT', `stored content exceeds the ${MAX_CONTENT_BLOB_BYTES} byte limit`);
  }
  return fs.readFileSync(target, 'utf8');
}

export function readCollectionStatus(stateDir) {
  if (typeof stateDir !== 'string' || !path.isAbsolute(stateDir)) throw new AceError('INVALID_INPUT', 'stateDir must be absolute');
  assertNoAliases(stateDir);
  const file = path.join(stateDir, 'state.json');
  if (!fs.existsSync(file)) return { status: 'NOT_RUN' };
  assertRegularFile(file);
  if (fs.statSync(file).size > MAX_STATE_METADATA_BYTES) throw new AceError('RESOURCE_LIMIT', 'ACE state receipt exceeds the metadata limit');
  const manifest = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (manifest?.format !== STATE_FORMAT || !/^[0-9a-f]{64}$/.test(manifest.ownerHash)) throw new AceError('INVALID_STATE', 'ACE state receipt is unverified');
  return manifest.gc ?? { status: 'NOT_RUN' };
}

export class ContextStore {
  constructor({ stateDir, ownerId, sessionId, lockTimeoutMs, lockRetryMs, contentTtlMs = CONTENT_TTL_MS,
    maxLifetimeMs = MAX_LIFETIME_MS, gcMinIntervalMs = GC_MIN_INTERVAL_MS, clock = Date.now,
    deferInitialization = false } = {}) {
    assertNonEmpty(stateDir, 'stateDir');
    assertNonEmpty(ownerId, 'ownerId');
    assertNonEmpty(sessionId, 'sessionId');
    if (stateDir.includes('\0')) throw new AceError('UNSAFE_STATE_PATH', 'stateDir contains a NUL character');
    if (Buffer.byteLength(stateDir, 'utf8') > 32_767) throw new AceError('RESOURCE_LIMIT', 'stateDir exceeds the 32767 byte limit');
    if (Buffer.byteLength(ownerId, 'utf8') > MAX_IDENTITY_BYTES || Buffer.byteLength(sessionId, 'utf8') > MAX_IDENTITY_BYTES) {
      throw new AceError('RESOURCE_LIMIT', `ownerId and sessionId are limited to ${MAX_IDENTITY_BYTES} bytes each`);
    }
    if (!path.isAbsolute(stateDir)) {
      throw new AceError('UNSAFE_STATE_PATH', 'stateDir must be absolute');
    }
    if (!Number.isSafeInteger(contentTtlMs) || contentTtlMs < 1 || contentTtlMs > 365 * 24 * 60 * 60 * 1000) {
      throw new AceError('INVALID_INPUT', 'contentTtlMs must be a positive duration of at most one year');
    }
    if (!Number.isSafeInteger(maxLifetimeMs) || maxLifetimeMs < 1 || maxLifetimeMs > 365 * 24 * 60 * 60 * 1000
        || !Number.isSafeInteger(gcMinIntervalMs) || gcMinIntervalMs < 1 || typeof clock !== "function") {
      throw new AceError('INVALID_INPUT', 'invalid lifetime, GC interval, or clock');
    }
    this.contentTtlMs = contentTtlMs;
    this.maxLifetimeMs = maxLifetimeMs;
    this.gcMinIntervalMs = gcMinIntervalMs;
    this.clock = clock;
    this.stateDir = path.resolve(stateDir);
    this.ownerHash = sha256(ownerId);
    this.sessionHash = sha256(sessionId);
    assertNoAliases(this.stateDir);
    this.coordinator = new StateCoordinator({
      stateDir: this.stateDir,
      ownerHash: this.ownerHash,
      lockTimeoutMs,
      lockRetryMs,
    });
    ensureDirectory(this.stateDir);
    // Deferred initialization runs the same checks inside the first exclusive operation, so a
    // construct-then-use caller takes one lock instead of two. Ownership errors then surface there.
    this.#initializationPending = true;
    if (!deferInitialization) this.withExclusiveAccess(() => {});
  }

  #initializationPending = false;

  withExclusiveAccess(action) {
    if (typeof action !== 'function') throw new AceError('INVALID_INPUT', 'exclusive action must be a function');
    return this.coordinator.withLock(({ recovered }) => {
      if (this.#initializationPending) {
        this.#recoverStateManifestTemporary();
        this.#initialize();
        this.#initializationPending = false;
      }
      if (recovered) this.#recoverOwnedTemporaries();
      return action();
    });
  }

  #recoverStateManifestTemporary() {
    const manifestPath = path.join(this.stateDir, 'state.json');
    const temporaries = fs.readdirSync(this.stateDir).filter((entry) => STATE_TEMP.test(entry)).sort();
    if (temporaries.length > 1) {
      throw new AceError('INVALID_STATE', 'multiple interrupted state manifests require manual inspection');
    }
    if (temporaries.length === 0) return;
    const temporary = path.join(this.stateDir, temporaries[0]);
    const manifest = this.#readJson(temporary, 'INVALID_STATE', MAX_STATE_METADATA_BYTES);
    if (manifest.format !== STATE_FORMAT || manifest.ownerHash !== this.ownerHash) {
      throw new AceError('INVALID_STATE', 'interrupted state manifest is foreign or invalid');
    }
    if (fs.existsSync(manifestPath)) {
      const committed = this.#readJson(manifestPath, 'INVALID_STATE', MAX_STATE_METADATA_BYTES);
      if (committed.format !== STATE_FORMAT || committed.ownerHash !== this.ownerHash) {
        throw new AceError('FOREIGN_STATE', 'state belongs to a different owner or format');
      }
      fs.unlinkSync(temporary);
    } else {
      fs.renameSync(temporary, manifestPath);
    }
  }

  #initialize() {
    const manifestPath = path.join(this.stateDir, 'state.json');
    if (fs.existsSync(manifestPath)) {
      const manifest = this.#readJson(manifestPath, 'INVALID_STATE', MAX_STATE_METADATA_BYTES);
      if (manifest.format !== STATE_FORMAT || manifest.ownerHash !== this.ownerHash) {
        throw new AceError('FOREIGN_STATE', 'state belongs to a different owner or format');
      }
    } else {
      const entries = fs.readdirSync(this.stateDir)
        .filter((entry) => !this.coordinator.isCoordinationEntry(entry));
      if (entries.length !== 0) {
        throw new AceError('AMBIGUOUS_STATE', 'state directory is non-empty and has no ACE ownership manifest');
      }
      atomicJson(manifestPath, { format: STATE_FORMAT, ownerHash: this.ownerHash }, MAX_STATE_METADATA_BYTES);
    }

    this.contentDir = path.join(this.stateDir, 'content');
    this.sessionDir = path.join(this.stateDir, 'sessions', this.sessionHash);
    ensureDirectory(this.contentDir);
    ensureDirectory(path.dirname(this.sessionDir));
    ensureDirectory(this.sessionDir);
    this.sessionPath = path.join(this.sessionDir, 'session.json');
    if (fs.existsSync(this.sessionPath)) {
      this.#readSession();
    } else {
      atomicJson(this.sessionPath, {
        format: SESSION_FORMAT,
        ownerHash: this.ownerHash,
        sessionHash: this.sessionHash,
        content: [],
        records: {},
      }, MAX_SESSION_METADATA_BYTES);
    }
  }

  #readJson(file, code, maxBytes) {
    try {
      assertRegularFile(file);
      if (fs.statSync(file).size > maxBytes) {
        throw new AceError('RESOURCE_LIMIT', `${path.basename(file)} exceeds the ${maxBytes} byte limit`);
      }
      return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (error) {
      if (error instanceof AceError) throw error;
      throw new AceError(code, `ACE metadata is unreadable: ${path.basename(file)}`);
    }
  }

  #readSession() {
    const session = this.#readJson(this.sessionPath, 'INVALID_SESSION', MAX_SESSION_METADATA_BYTES);
    return this.#validateSession(session);
  }

  #validateSession(session, expectedSessionHash = this.sessionHash) {
    if (session.format !== SESSION_FORMAT || session.ownerHash !== this.ownerHash || session.sessionHash !== expectedSessionHash
      || !Array.isArray(session.content) || !session.records || typeof session.records !== 'object' || Array.isArray(session.records)) {
      throw new AceError('INVALID_SESSION', 'session metadata is invalid or does not match this owner/session');
    }
    if (session.content.length > MAX_SESSION_CONTENT) {
      throw new AceError('RESOURCE_LIMIT', `session exceeds the ${MAX_SESSION_CONTENT} content limit`);
    }
    const known = new Set();
    for (const digest of session.content) {
      if (typeof digest !== 'string' || !/^[0-9a-f]{64}$/.test(digest) || known.has(digest)) {
        throw new AceError('INVALID_SESSION', 'session content identities are malformed or duplicated');
      }
      known.add(digest);
    }
    if (session.expiresAt !== undefined &&
        (!session.expiresAt || typeof session.expiresAt !== 'object' || Array.isArray(session.expiresAt) ||
        Object.entries(session.expiresAt).some(([digest, expiry]) => !known.has(digest) ||
          !Number.isSafeInteger(expiry) || expiry < 1))) {
      throw new AceError('INVALID_SESSION', 'session content expiration metadata is malformed');
    }
    if (session.firstSeenAt !== undefined &&
        (!session.firstSeenAt || typeof session.firstSeenAt !== "object" || Array.isArray(session.firstSeenAt) ||
        Object.entries(session.firstSeenAt).some(([digest, timestamp]) => !known.has(digest) ||
          !Number.isSafeInteger(timestamp) || timestamp < 0))) {
      throw new AceError('INVALID_SESSION', 'session first-seen metadata is malformed');
    }
    for (const [digest, observations] of Object.entries(session.records)) {
      if (!known.has(digest) || !Array.isArray(observations) || observations.length > MAX_OBSERVATIONS_PER_CONTENT) {
        throw new AceError('INVALID_SESSION', 'session provenance records are malformed');
      }
      for (const observation of observations) {
        if (!observation || typeof observation !== 'object' || typeof observation.id !== 'string'
          || typeof observation.classification !== 'string' || !observation.provenance
          || typeof observation.provenance !== 'object' || Array.isArray(observation.provenance)) {
          throw new AceError('INVALID_SESSION', 'session provenance observation is malformed');
        }
      }
    }
    return session;
  }

  #recoverOwnedTemporaries() {
    for (const entry of fs.readdirSync(this.contentDir).sort()) {
      const match = CONTENT_TEMP.exec(entry);
      if (!match) continue;
      const temporary = path.join(this.contentDir, entry);
      const content = readContentFile(temporary);
      const digest = match[1].toLowerCase();
      if (sha256(content) !== digest) {
        throw new AceError('CONTENT_INTEGRITY', `interrupted content artifact failed integrity validation: ${entry}`);
      }
      const target = path.join(this.contentDir, `${digest}.txt`);
      if (fs.existsSync(target)) {
        const committed = readContentFile(target);
        if (committed !== content || sha256(committed) !== digest) {
          throw new AceError('CONTENT_INTEGRITY', 'committed content conflicts with an interrupted artifact');
        }
        fs.unlinkSync(temporary);
      } else {
        fs.renameSync(temporary, target);
      }
    }

    for (const entry of fs.readdirSync(this.sessionDir).sort()) {
      if (!SESSION_TEMP.test(entry)) continue;
      const temporary = path.join(this.sessionDir, entry);
      const session = this.#readJson(temporary, 'INVALID_SESSION', MAX_SESSION_METADATA_BYTES);
      this.#validateSession(session);
      fs.unlinkSync(temporary);
    }
  }

  knownDigests() {
    return this.withExclusiveAccess(() => new Set(this.#readSession().content));
  }

  knownActiveDigests() {
    return this.withExclusiveAccess(() => {
      const session = this.#readSession();
      const now = this.clock();
      return new Set(session.content.filter((digest) => (session.expiresAt?.[digest] ?? Infinity) > now));
    });
  }

  /**
   * Digests whose absolute lifetime (firstSeenAt + maxLifetimeMs) has ended. `#persist`
   * no longer stores them, so the engine must emit their original text instead of a
   * reference that could never be retrieved.
   */
  retiredDigests() {
    return this.withExclusiveAccess(() => {
      const session = this.#readSession();
      const now = this.clock();
      const retired = new Set();
      for (const [digest, firstSeen] of Object.entries(session.firstSeenAt ?? {})) {
        if (firstSeen + this.maxLifetimeMs <= now) retired.add(digest);
      }
      return retired;
    });
  }

  #collecting = false;
  lastCollection = null;

  snapshotAndPersist(segments) {
    const knownBefore = this.withExclusiveAccess(() => {
      const session = this.#readSession();
      const now = this.clock();
      const known = new Set(session.content.filter((digest) => (session.expiresAt?.[digest] ?? Infinity) > now));
      this.#persist(segments);
      return known;
    });
    this.#runBoundedCollection();
    return knownBefore;
  }

  persist(segments) {
    const result = this.withExclusiveAccess(() => this.#persist(segments));
    this.#runBoundedCollection();
    return result;
  }

  /**
   * One exclusive transaction for a reduction: `snapshot()` reads known-active and retired
   * digests once, `persist(segments)` stores reference-eligible originals, and bounded
   * collection runs in the same lock after a persist. Replaces three to four separate lock
   * cycles per reduce with one.
   */
  reductionTransaction(action) {
    if (typeof action !== 'function') throw new AceError('INVALID_INPUT', 'reduction action must be a function');
    return this.withExclusiveAccess(() => {
      let view = null;
      let session = null;
      let persisted = false;
      const snapshot = () => {
        if (view) return view;
        session = this.#readSession();
        const now = this.clock();
        const known = new Set(session.content.filter((digest) => (session.expiresAt?.[digest] ?? Infinity) > now));
        const retired = new Set();
        for (const [digest, firstSeen] of Object.entries(session.firstSeenAt ?? {})) {
          if (firstSeen + this.maxLifetimeMs <= now) retired.add(digest);
        }
        view = { known, retired };
        return view;
      };
      // The session read for the snapshot is still current: this lock is exclusive.
      const persist = (segments) => {
        persisted = true;
        const current = session ?? this.#readSession();
        session = null;
        return this.#persist(segments, current);
      };
      const result = action({ snapshot, persist });
      if (persisted && !this.#collecting) {
        this.#collecting = true;
        try {
          this.#collectWithinLock();
        } catch (error) {
          this.lastCollection = { error: error instanceof AceError ? error.code : 'GC_METADATA_IO_ERROR', removed: 0 };
        } finally {
          this.#collecting = false;
        }
      }
      return result;
    });
  }

  #runBoundedCollection() {
    if (this.#collecting) return;
    this.#collecting = true;
    try {
      this.withExclusiveAccess(() => this.#collectWithinLock());
    } catch (error) {
      this.lastCollection = { error: error instanceof AceError ? error.code : 'GC_METADATA_IO_ERROR', removed: 0 };
    } finally {
      this.#collecting = false;
    }
  }

  // Must run while holding the coordinator lock.
  #collectWithinLock() {
    const file = path.join(this.stateDir, 'state.json');
    const manifest = this.#readJson(file, 'INVALID_STATE', MAX_STATE_METADATA_BYTES);
    if (manifest.format !== STATE_FORMAT || manifest.ownerHash !== this.ownerHash) throw new AceError('FOREIGN_STATE', 'ACE state receipt is unverified');
    const now = this.clock();
    // A recorded time in the future (clock moved backwards, or a skewed writer) must
    // not suppress collection until real time catches up.
    const last = manifest.gc?.timestampMs;
    if (Number.isSafeInteger(last) && last <= now && now - last < this.gcMinIntervalMs) return;
    const started = { status: 'RUNNING', timestampMs: now };
    atomicJson(file, { ...manifest, gc: started }, MAX_STATE_METADATA_BYTES);
    try {
      this.lastCollection = this.#collectExpired(16);
      manifest.gc = { ...started, status: 'PASS', ...this.lastCollection };
    } catch (error) {
      const code = error instanceof AceError ? error.code : 'GC_IO_ERROR';
      this.lastCollection = { error: code, removed: 0 };
      manifest.gc = { ...started, status: 'FAIL', code };
    }
    atomicJson(file, manifest, MAX_STATE_METADATA_BYTES);
  }

  #persist(segments, session = this.#readSession()) {
    const known = new Set(session.content);
    const records = { ...session.records };
    const expiresAt = { ...session.expiresAt };
    const firstSeenAt = { ...session.firstSeenAt };
    let changed = false;
    const now = this.clock();
    const expires = now + this.contentTtlMs;
    const pending = [];
    const persisted = [];
    const skippedExpiredDigests = new Set();
    for (const segment of segments) {
      if (!canPersistSegment(segment)) continue;
      const { content } = segment;
      const digest = sha256(content);
      known.add(digest);
      const initial = firstSeenAt[digest] ?? Math.max(0, Math.min(now, (expiresAt[digest] ?? expires) - this.contentTtlMs));
      const expiry = Math.min(Math.max(expiresAt[digest] ?? 0, expires), initial + this.maxLifetimeMs);
      if (firstSeenAt[digest] !== initial || expiresAt[digest] !== expiry) changed = true;
      firstSeenAt[digest] = initial;
      expiresAt[digest] = expiry;
      if (expiry <= now) {
        skippedExpiredDigests.add(digest);
        continue;
      }
      persisted.push(digest);
      const observation = {
        id: segment.id,
        classification: segment.classification,
        provenance: segment.provenance,
      };
      const observations = Array.isArray(records[digest]) ? records[digest] : [];
      const encoded = JSON.stringify(observation);
      if (!observations.some((item) => JSON.stringify(item) === encoded)) {
        if (observations.length >= MAX_OBSERVATIONS_PER_CONTENT) {
          throw new AceError('RESOURCE_LIMIT', `content provenance exceeds the ${MAX_OBSERVATIONS_PER_CONTENT} observation limit`);
        }
        observations.push(observation);
        changed = true;
      }
      records[digest] = observations;
      pending.push({ content, digest, target: path.join(this.contentDir, `${digest}.txt`) });
    }
    if (!changed && pending.length === 0) return { persisted, skippedExpiredDigests: [...skippedExpiredDigests] };
    if (known.size > MAX_SESSION_CONTENT) {
      throw new AceError('RESOURCE_LIMIT', `session exceeds the ${MAX_SESSION_CONTENT} content limit`);
    }
    const nextSession = { ...session, content: [...known].sort(), records, expiresAt, firstSeenAt };
    jsonText(nextSession, MAX_SESSION_METADATA_BYTES);
    const missing = [];
    for (const { content, digest, target } of pending) {
      if (fs.existsSync(target)) {
        const existing = readContentFile(target);
        if (sha256(existing) !== digest || existing !== content) {
          throw new AceError('CONTENT_INTEGRITY', 'stored original content failed integrity validation');
        }
      } else {
        missing.push({ content, target });
      }
    }
    for (const { content, target } of missing) atomicText(target, content);
    if (changed) atomicJson(this.sessionPath, nextSession, MAX_SESSION_METADATA_BYTES);
    return { persisted, skippedExpiredDigests: [...skippedExpiredDigests] };
  }

  collectExpired({ maxDeletes = 64 } = {}) {
    if (!Number.isSafeInteger(maxDeletes) || maxDeletes < 1 || maxDeletes > 256) {
      throw new AceError('INVALID_INPUT', 'maxDeletes must be between 1 and 256');
    }
    return this.withExclusiveAccess(() => this.#collectExpired(maxDeletes));
  }

  #collectExpired(maxDeletes) {
    const sessionsRoot = path.dirname(this.sessionDir);
    const hashes = fs.readdirSync(sessionsRoot).sort();
    if (hashes.length > 4096 || hashes.some((hash) => !/^[0-9a-f]{64}$/.test(hash))) {
      throw new AceError('RESOURCE_LIMIT', 'cannot verify all ACE sessions within collection bounds');
    }
    const live = new Set();
    const expired = new Set();
    const now = this.clock();
    for (const hash of hashes) {
      const directory = path.join(sessionsRoot, hash);
      const stat = fs.lstatSync(directory);
      if (!stat.isDirectory() || stat.isSymbolicLink()) throw new AceError('UNSAFE_STATE_PATH', 'unsafe ACE session directory');
      const file = path.join(directory, 'session.json');
      const session = this.#validateSession(this.#readJson(file, 'INVALID_SESSION', MAX_SESSION_METADATA_BYTES), hash);
      for (const digest of session.content) {
        ((session.expiresAt?.[digest] ?? Infinity) > now ? live : expired).add(digest);
      }
    }

    let removed = 0;
    for (const digest of expired) {
      if (live.has(digest)) continue;
      const file = path.join(this.contentDir, digest + '.txt');
      if (!fs.existsSync(file)) continue;
      assertRegularFile(file);
      fs.unlinkSync(file);
      if (++removed >= maxDeletes) break;
    }
    return { removed, sessionsScanned: hashes.length };
  }

  reference(content) {
    return this.referenceForDigest(sha256(content));
  }

  referenceForDigest(digest) {
    return `ace:v1:${this.ownerHash.slice(0, 16)}:${this.sessionHash.slice(0, 16)}:${digest}`;
  }

  retrieve(reference) {
    return this.withExclusiveAccess(() => this.#retrieve(reference));
  }

  #retrieve(reference) {
    const match = /^ace:v1:([0-9a-f]{16}):([0-9a-f]{16}):([0-9a-f]{64})$/.exec(reference);
    if (!match) throw new AceError('INVALID_REFERENCE', 'reference is not an ACE v1 reference');
    if (match[1] !== this.ownerHash.slice(0, 16) || match[2] !== this.sessionHash.slice(0, 16)) {
      throw new AceError('REFERENCE_BOUNDARY', 'reference belongs to a different owner or session');
    }
    const session = this.#readSession();
    if (!session.content.includes(match[3])) throw new AceError('REFERENCE_BOUNDARY', 'reference is not owned by this session');
    if ((session.expiresAt?.[match[3]] ?? Infinity) <= this.clock()) {
      throw new AceError('REFERENCE_EXPIRED', 'ACE original expired under the content retention policy');
    }
    const target = path.join(this.contentDir, `${match[3]}.txt`);
    let content;
    try {
      content = readContentFile(target);
    } catch (error) {
      if (error instanceof AceError) throw error;
      throw new AceError('MISSING_ORIGINAL', 'referenced original content is unavailable');
    }
    if (sha256(content) !== match[3]) {
      throw new AceError('CONTENT_INTEGRITY', 'referenced original content failed integrity validation');
    }
    return content;
  }

  retrieveRecord(reference) {
    return this.withExclusiveAccess(() => {
      const content = this.#retrieve(reference);
      const digest = sha256(content);
      const session = this.#readSession();
      return {
        reference,
        digest,
        content,
        observations: session.records[digest] ?? [],
      };
    });
  }
}
