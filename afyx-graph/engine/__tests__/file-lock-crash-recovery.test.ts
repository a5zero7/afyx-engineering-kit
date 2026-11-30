/**
 * FileLock recovery from the states a real crash leaves: an empty lock or
 * recovery claim (the file is created before its owner text is written).
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { FileLock } from '../src/utils';

function age(file: string, seconds: number): void {
  const when = new Date(Date.now() - seconds * 1000);
  fs.utimesSync(file, when, when);
}

describe('FileLock crash-state recovery', () => {
  let dir: string;
  let lockPath: string;
  let claimPath: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'afyx-filelock-'));
    lockPath = path.join(dir, 'afyx-graph.lock');
    claimPath = `${lockPath}.recovery`;
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('recovers an old empty recovery claim left by a crash', () => {
    fs.writeFileSync(lockPath, '99999999 deadbeefdeadbeefdeadbeefdeadbeef');
    fs.writeFileSync(claimPath, '');
    age(claimPath, 120);
    const lock = new FileLock(lockPath);
    lock.acquire();
    lock.release();
    expect(fs.existsSync(lockPath)).toBe(false);
    expect(fs.existsSync(claimPath)).toBe(false);
  });

  it('recovers an old empty lock file left by a crash', () => {
    fs.writeFileSync(lockPath, '');
    age(lockPath, 120);
    const lock = new FileLock(lockPath);
    lock.acquire();
    lock.release();
    expect(fs.existsSync(lockPath)).toBe(false);
  });

  it('never treats a young empty claim or lock as stale', () => {
    fs.writeFileSync(lockPath, '99999999 deadbeefdeadbeefdeadbeefdeadbeef');
    fs.writeFileSync(claimPath, '');
    expect(() => new FileLock(lockPath).acquire()).toThrow(/locked by another process/i);
    expect(fs.existsSync(claimPath)).toBe(true);

    fs.rmSync(claimPath);
    fs.writeFileSync(lockPath, '');
    expect(() => new FileLock(lockPath).acquire()).toThrow(/locked by another process/i);
    expect(fs.existsSync(lockPath)).toBe(true);
  });

  it('never removes a recovery claim held by a live process', () => {
    fs.writeFileSync(lockPath, '99999999 deadbeefdeadbeefdeadbeefdeadbeef');
    fs.writeFileSync(claimPath, `${process.pid} 0123456789abcdef0123456789abcdef`);
    expect(() => new FileLock(lockPath).acquire()).toThrow(/locked by another process/i);
    expect(fs.readFileSync(claimPath, 'utf8')).toBe(`${process.pid} 0123456789abcdef0123456789abcdef`);
  });
});
