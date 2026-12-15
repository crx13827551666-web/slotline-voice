// Where the ledger keeps its state: in memory, or in one JSON file that is replaced atomically.

import { randomUUID } from 'node:crypto';
import {
  accessSync, closeSync, constants, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, realpathSync,
  renameSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';

export class MemoryStore {
  persistent = false;
  load() { return undefined; }
  save() {}
  ready() { return true; }
  close() {}
}

// Folders locked by this process. A lock naming our own pid but missing here was left by a
// crashed predecessor, which is normal in containers where the server is always pid 1.
const held = new Set();

export class FileStore {
  persistent = true;
  #dir;
  #file;
  #lock;
  #healthy = true;

  /** `outside` is the application folder. Booking data must never live next to served files. */
  constructor(dir, { outside } = {}) {
    if (!isAbsolute(dir)) throw new Error('SLOTLINE_DATA_DIR must be an absolute path.');
    if (outside) refuseInside(resolve(dir), resolve(outside));
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    this.#dir = realpathSync(dir);
    if (outside) refuseInside(this.#dir, realpathSync(outside));
    this.#file = join(this.#dir, 'slotline.json');
    this.#lock = join(this.#dir, 'slotline.lock');
    this.#acquire();
  }

  load() {
    if (!existsSync(this.#file)) return undefined;
    try {
      return JSON.parse(readFileSync(this.#file, 'utf8'));
    } catch {
      throw new Error('The saved ledger could not be read. It was left untouched.');
    }
  }

  /** Returns only once the new state is on disk. If it throws, the previous file is intact. */
  save(state) {
    const temporary = `${this.#file}.${randomUUID()}.tmp`;
    let created = false;
    try {
      const fd = openSync(temporary, 'wx', 0o600);
      created = true;
      try {
        writeFileSync(fd, JSON.stringify(state, null, 2));
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      renameSync(temporary, this.#file);
      this.#healthy = true;
    } catch (error) {
      this.#healthy = false;
      if (created) {
        try { unlinkSync(temporary); } catch {}
      }
      throw error;
    }
    this.#syncFolder();
  }

  ready() {
    try {
      accessSync(this.#dir, constants.W_OK);
      return this.#healthy;
    } catch {
      return false;
    }
  }

  close() {
    if (!held.delete(this.#dir)) return;
    try {
      unlinkSync(this.#lock);
    } catch {
      // The folder may already be gone. A leftover lock is detected as stale on the next start.
    }
  }

  // The rename has already happened, so a file system that cannot sync folders is not a failed save.
  #syncFolder() {
    try {
      const fd = openSync(this.#dir, 'r');
      try {
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
    } catch {}
  }

  #acquire() {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        writeFileSync(this.#lock, String(process.pid), { flag: 'wx', mode: 0o600 });
        held.add(this.#dir);
        return;
      } catch (error) {
        if (error.code !== 'EEXIST') throw error;
      }
      const pid = Number(readFileSync(this.#lock, 'utf8'));
      const inUse = pid === process.pid ? held.has(this.#dir) : isRunning(pid);
      if (inUse) throw new Error(`${this.#dir} is already in use by process ${pid}.`);
      unlinkSync(this.#lock);
    }
    throw new Error(`Could not lock ${this.#dir}.`);
  }
}

function refuseInside(dir, outside) {
  const path = relative(outside, dir);
  const inside = path === '' || (!/^\.\.(?:[\\/]|$)/.test(path) && !isAbsolute(path));
  if (inside) throw new Error('SLOTLINE_DATA_DIR must be outside the application folder.');
}

function isRunning(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}
