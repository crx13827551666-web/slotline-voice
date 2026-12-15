import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync, symlinkSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Ledger } from '../src/ledger.js';
import { FileStore } from '../src/store.js';
import { CALLER, CODE, OTHER_CALLER, SETTINGS, details, makeLedger, slot } from './fixture.js';

function folder(t) {
  const dir = mkdtempSync(join(tmpdir(), 'slotline-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('bookings, settings and the log survive a restart', (t) => {
  const dir = folder(t);
  const first = makeLedger({ store: new FileStore(dir) });
  const { version } = first.find(CODE);
  assert.ok(first.move({ code: CODE, toSlot: slot('wed-16'), expectedVersion: version }).ok);
  const saved = first.snapshot();
  first.close();

  const second = new Ledger({ store: new FileStore(dir), now: () => new Date('2026-12-14T09:00:00Z') });
  assert.deepEqual(second.snapshot(), saved);
  assert.equal(second.find(CODE).start, slot('wed-16'));
  assert.equal(second.settings.name, SETTINGS.name);
  second.close();

  const file = join(dir, 'slotline.json');
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.ok(!existsSync(`${file}.tmp`));
  assert.ok(!existsSync(join(dir, 'slotline.lock')));
});

test('a damaged or unknown file stops the start and is left untouched', (t) => {
  for (const content of ['{"schema":1,', '{"schema":99}', '{"schema":1,"revision":1,"bookings":[{}],"closed":[],"log":[]}']) {
    const dir = folder(t);
    const file = join(dir, 'slotline.json');
    writeFileSync(file, content);
    const store = new FileStore(dir);
    assert.throws(() => new Ledger({ store }), /left untouched/);
    assert.equal(readFileSync(file, 'utf8'), content);
    store.close();
  }
});

test('one data folder serves one process, and a stale lock is cleared', (t) => {
  const dir = folder(t);
  const store = new FileStore(dir);
  assert.throws(() => new FileStore(dir), /already in use/);
  store.close();
  writeFileSync(join(dir, 'slotline.lock'), '2147483646'); // a pid that cannot be running
  new FileStore(dir).close();
});

test('the data folder must be absolute and outside the application', (t) => {
  const app = folder(t);
  assert.throws(() => new FileStore('data'), /absolute/);
  assert.throws(() => new FileStore(join(app, 'data'), { outside: app }), /outside the application folder/);
  assert.throws(() => new FileStore(app, { outside: app }), /outside the application folder/);
  assert.ok(!existsSync(join(app, 'data')));
  new FileStore(folder(t), { outside: app }).close();
});

test('a failed save leaves memory and the old file unchanged', (t) => {
  const dir = folder(t);
  const store = new FileStore(dir);
  const ledger = makeLedger({ store });
  const before = ledger.snapshot();
  rmSync(dir, { recursive: true });
  assert.throws(() => ledger.create({ ...details, start: slot('wed-16') }), /ENOENT/);
  assert.deepEqual(ledger.snapshot(), before);
  assert.equal(ledger.ready(), false);
  store.close();
});

test('only open, future times on the grid can be booked, once each', () => {
  const clock = {};
  const ledger = makeLedger({ clock });
  const book = (start) => ledger.create({ ...details, start });
  for (const start of [slot('tue-14'), slot('wed-13'), '2026-12-18T14:00', '2026-12-16T16:15', '2026-12-16T18:00', '2027-01-12T14:00', 'soon']) {
    assert.throws(() => book(start), /not available/, start);
  }
  book(slot('wed-16'));
  assert.throws(() => book(slot('wed-16')), /not available/);
  clock.now = new Date('2026-12-16T17:00:00Z');
  assert.throws(() => book(slot('wed-17')), /not available/);
});

test('a longer existing booking keeps blocking every overlapping time', () => {
  const ledger = makeLedger();
  ledger.saveSettings({ ...SETTINGS, slotMinutes: 30 });
  assert.equal(ledger.isOpen('2026-12-15T14:30'), false);
  assert.equal(ledger.isOpen('2026-12-15T15:00'), true);
  assert.equal(ledger.isOpen('2026-12-15T14:30', { except: CODE }), true);
});

test('today follows the business time zone', () => {
  const clock = { now: new Date('2026-12-16T02:00:00Z') };
  const ledger = new Ledger({ now: () => clock.now });
  ledger.saveSettings({ ...SETTINGS, timeZone: 'America/New_York' });
  assert.equal(ledger.now(), '2026-12-15T21:00');
  ledger.saveSettings({ ...SETTINGS, timeZone: 'Asia/Shanghai' });
  assert.equal(ledger.now(), '2026-12-16T10:00');
});

test('only a number with an upcoming booking counts as a registered caller', () => {
  const clock = {};
  const ledger = makeLedger({ clock });
  assert.equal(ledger.hasCaller(CALLER), true);
  assert.equal(ledger.hasCaller(OTHER_CALLER), false);
  assert.equal(ledger.bookingFor(CODE, OTHER_CALLER), null);
  clock.now = new Date('2026-12-15T14:00:00Z');
  assert.equal(ledger.hasCaller(CALLER), false);
});

test('sample bookings only go into an empty book', () => {
  const ledger = new Ledger({ now: () => new Date('2026-12-14T09:00:00Z') });
  ledger.addSample();
  assert.equal(ledger.list().length, 4);
  assert.ok(ledger.list().every((entry) => /^\+1202555010\d$/.test(entry.phone)));
  assert.throws(() => ledger.addSample(), /empty book/);
});

test('falsy saved JSON must not silently reset the ledger', (t) => {
  for (const content of ['null', '0', 'false', '""']) {
    const dir = folder(t);
    const file = join(dir, 'slotline.json');
    writeFileSync(file, content);
    const store = new FileStore(dir);
    t.after(() => store.close());
    assert.throws(() => new Ledger({ store }), /left untouched/);
    assert.equal(readFileSync(file, 'utf8'), content);
  }
});

test('a parse failure does not include the contents of the saved file', (t) => {
  const dir = folder(t);
  writeFileSync(join(dir, 'slotline.json'), 'X' + CALLER);
  const store = new FileStore(dir);
  t.after(() => store.close());
  assert.throws(() => new Ledger({ store }), (error) =>
    error.message.includes('left untouched') && !error.message.includes(CALLER));
});

test('a save leaves unrelated files and any preexisting temporary path untouched', (t) => {
  const dir = folder(t);
  const original = join(dir, 'other.txt');
  writeFileSync(original, 'unchanged');
  symlinkSync(original, join(dir, 'slotline.json.tmp'));
  const ledger = makeLedger({ store: new FileStore(dir) });
  t.after(() => ledger.close());
  assert.equal(readFileSync(original, 'utf8') === 'unchanged', true);
  assert.equal(statSync(join(dir, 'slotline.json')).mode & 0o777, 0o600);
});

test('a failed serialization cleans up its own temporary file', (t) => {
  const dir = folder(t);
  const store = new FileStore(dir);
  t.after(() => store.close());
  assert.throws(() => store.save({ revision: 1n }), /BigInt/);
  assert.deepEqual(readdirSync(dir), ['slotline.lock']);
});
