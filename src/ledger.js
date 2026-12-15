// The appointment book of one business. Every rule about what may be booked lives here,
// so the desk and the phone line cannot disagree.

import { randomInt } from 'node:crypto';
import {
  WEEKDAYS, addDays, dateOf, isSlot, isTime, isTimeZone, minutesOf, overlaps, slotName, timeFrom, wallClock, weekdayOf,
} from './calendar.js';
import { MemoryStore } from './store.js';

const SCHEMA = 1;
const LOG_LIMIT = 200;
const BOOKING_LIMIT = 5000;
const SLOT_LENGTHS = [15, 20, 30, 45, 60, 90, 120];
const CODE = /^K\d{4}$/;
const PHONE = /^\+[1-9]\d{7,14}$/;

const randomCode = () => `K${randomInt(1000, 10000)}`;

/** A request the ledger refuses. `status` is the HTTP status the desk should see. */
export class LedgerError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const refuse = (status, message) => { throw new LedgerError(status, message); };

function checkText(value, label) {
  const text = typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '';
  if (!text) refuse(400, `${label} is required.`);
  if (text.length > 80) refuse(400, `${label} must be 80 characters or fewer.`);
  if (/\p{Cc}/u.test(text)) refuse(400, `${label} contains characters that are not allowed.`);
  return text;
}

/** Accepts common punctuation and returns E.164, the format Twilio uses for caller numbers. */
function checkPhone(value) {
  const phone = typeof value === 'string' ? value.replace(/[\s().-]/g, '') : '';
  if (!PHONE.test(phone)) refuse(400, 'Phone must include the country code, such as +1 202 555 0142.');
  return phone;
}

function checkSettings(input) {
  const { timeZone, opens, closes, openDays } = input;
  const slotMinutes = Number(input.slotMinutes);
  const horizonDays = Number(input.horizonDays);
  const days = Array.isArray(openDays) ? WEEKDAYS.filter((day) => openDays.includes(day)) : [];

  if (!isTimeZone(timeZone)) refuse(400, 'Time zone must be a name such as America/New_York.');
  if (!days.length) refuse(400, 'Choose at least one open day.');
  if (!isTime(opens) || !isTime(closes)) refuse(400, 'Enter opening and closing times.');
  if (!SLOT_LENGTHS.includes(slotMinutes)) refuse(400, `Appointment length must be one of ${SLOT_LENGTHS.join(', ')} minutes.`);
  const open = minutesOf(closes) - minutesOf(opens);
  if (open < slotMinutes) refuse(400, 'Closing time must leave room for at least one appointment.');
  // Within 12 hours, a caller's "three o'clock" can only mean one time.
  if (open > 12 * 60) refuse(400, 'Opening hours can span at most 12 hours.');
  if (!Number.isInteger(horizonDays) || horizonDays < 1 || horizonDays > 180) {
    refuse(400, 'The booking window must be between 1 and 180 days.');
  }
  return { name: checkText(input.name, 'Business name'), timeZone, openDays: days, opens, closes, slotMinutes, horizonDays };
}

const freshState = () => ({
  schema: SCHEMA,
  revision: 0,
  settings: {
    name: 'My business',
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    openDays: WEEKDAYS.slice(0, 5),
    opens: '09:00',
    closes: '17:00',
    slotMinutes: 60,
    horizonDays: 28,
  },
  bookings: [],
  closed: [],
  log: [],
});

/** Stops the server from running on, and later overwriting, a file it does not understand. */
function checkState(state) {
  const fail = (problem) => { throw new Error(`The saved ledger is not valid (${problem}). It was left untouched.`); };
  if (state?.schema !== SCHEMA) fail('unknown schema');
  if (!Number.isInteger(state.revision) || ![state.bookings, state.closed, state.log].every(Array.isArray)) fail('missing fields');
  const isPeriod = (entry) => isSlot(entry?.start) && Number.isInteger(entry.minutes) && entry.minutes > 0;
  const codes = new Set();
  for (const booking of state.bookings) {
    const valid = isPeriod(booking) && CODE.test(booking.code) && !codes.has(booking.code) && PHONE.test(booking.phone)
      && ['active', 'cancelled'].includes(booking.status) && Number.isInteger(booking.version)
      && (booking.previousStart === null || isSlot(booking.previousStart))
      && typeof booking.name === 'string' && typeof booking.service === 'string';
    if (!valid) fail('bad booking');
    codes.add(booking.code);
  }
  if (!state.closed.every(isPeriod)) fail('bad closed time');
  try {
    state.settings = checkSettings(state.settings ?? {});
  } catch (error) {
    fail(error.message);
  }
  return state;
}

export class Ledger {
  #state;
  #store;
  #now;
  #makeCode;

  /** Called after every saved change or rejected write. */
  onChange = () => {};

  constructor({ store = new MemoryStore(), now = () => new Date(), makeCode = randomCode } = {}) {
    this.#store = store;
    this.#now = now;
    this.#makeCode = makeCode;
    const saved = store.load();
    this.#state = saved === undefined ? freshState() : checkState(saved);
  }

  get persistent() { return this.#store.persistent; }
  get settings() { return structuredClone(this.#state.settings); }
  ready() { return this.#store.ready(); }
  close() { this.#store.close(); }

  now() { return wallClock(this.#now(), this.#state.settings.timeZone); }
  today() { return dateOf(this.now()); }
  lastDate() { return addDays(this.today(), this.#state.settings.horizonDays); }

  /* Reading */

  list() {
    return structuredClone(this.#state.bookings).sort((a, b) => a.start.localeCompare(b.start));
  }

  find(code) {
    const booking = this.#state.bookings.find((entry) => entry.code === code);
    return booking ? { ...booking } : null;
  }

  /** The only lookup the phone line uses. A wrong number and a wrong code look the same. */
  bookingFor(code, phone) {
    const booking = this.find(code);
    return booking && booking.phone === phone ? booking : null;
  }

  /** Whether this number has an upcoming appointment, which is what lets it use the line. */
  hasCaller(phone) {
    const now = this.now();
    return this.#state.bookings.some((entry) => entry.phone === phone && entry.status === 'active' && entry.start > now);
  }

  snapshot() {
    return { settings: this.settings, now: this.now(), lastDate: this.lastDate(), bookings: this.list(), log: structuredClone(this.#state.log) };
  }

  /** Every start time on a normal open day. */
  startTimes() {
    const { opens, closes, slotMinutes } = this.#state.settings;
    const times = [];
    for (let at = minutesOf(opens); at + slotMinutes <= minutesOf(closes); at += slotMinutes) times.push(timeFrom(at));
    return times;
  }

  isBookable(date) {
    return this.#isOpenDay(date) && date >= this.today() && date <= this.lastDate();
  }

  /** `except` is the code of a booking being moved, which must not block itself. */
  isOpen(start, { except } = {}) {
    if (!isSlot(start) || !this.isBookable(dateOf(start)) || start <= this.now()) return false;
    return this.#startsOn(dateOf(start)).includes(start) && !this.#taken(start, except);
  }

  openOn(date, { except } = {}) {
    return this.#startsOn(date).filter((start) => this.isOpen(start, { except }));
  }

  /** Up to two open slots: nearest on the same day first, otherwise the first ones that are free. */
  alternatives(slot, { except } = {}) {
    const current = this.find(except)?.start;
    const openOn = (date) => this.openOn(date, { except }).filter((start) => start !== current);
    const distance = (other) => Math.abs(minutesOf(other.slice(11)) - minutesOf(slot.slice(11)));
    const sameDay = openOn(dateOf(slot))
      .sort((a, b) => distance(a) - distance(b) || b.localeCompare(a))
      .slice(0, 2)
      .sort();
    if (sameDay.length) return sameDay;

    const found = [];
    for (let date = this.today(); date <= this.lastDate() && found.length < 2; date = addDays(date, 1)) {
      found.push(...openOn(date));
    }
    return found.slice(0, 2);
  }

  /** What the desk shows for seven days. Off-grid entries stay visible after a change of hours. */
  week(from) {
    const { bookings, closed } = this.#state;
    const [now, last] = [this.now(), this.lastDate()];
    return Array.from({ length: 7 }, (_, index) => {
      const date = addDays(from, index);
      const on = (entry) => dateOf(entry.start) === date;
      const entries = [
        ...bookings.filter((entry) => entry.status === 'active' && on(entry))
          .map(({ start, minutes, code }) => ({ start, minutes, code, status: 'booked' })),
        ...closed.filter(on).map(({ start, minutes }) => ({ start, minutes, status: 'closed' })),
        ...this.#startsOn(date).filter((start) => !this.#taken(start))
          .map((start) => ({
            start,
            minutes: this.#state.settings.slotMinutes,
            status: start <= now ? 'past' : date > last ? 'later' : 'open',
          })),
      ];
      return { date, slots: entries.sort((a, b) => a.start.localeCompare(b.start)) };
    });
  }

  /* Desk changes. These throw LedgerError when refused. */

  create(input) {
    if (this.#state.bookings.length >= BOOKING_LIMIT) refuse(409, 'The book is full. Delete old bookings first.');
    const details = this.#checkDetails(input);
    if (!this.isOpen(input.start)) refuse(409, 'That time is not available. Choose another.');
    let code = this.#makeCode();
    while (this.find(code)) code = this.#makeCode();

    this.#commit('desk', 'saved', `${code} booked for ${slotName(input.start)}`, (state) => {
      state.bookings.push({
        code, ...details, start: input.start, minutes: state.settings.slotMinutes, previousStart: null,
        status: 'active', version: state.revision,
      });
    });
    return this.find(code);
  }

  update(code, input) {
    const booking = this.#checkVersion(code, input.version);
    if (booking.status !== 'active') refuse(409, 'A cancelled booking cannot be edited. Create a new one instead.');
    const details = this.#checkDetails(input);
    const moved = input.start !== booking.start;
    if (moved && !this.isOpen(input.start, { except: code })) refuse(409, 'That time is not available. Choose another.');

    const text = moved ? `${code} moved from ${slotName(booking.start)} to ${slotName(input.start)}` : `${code} details updated`;
    this.#commit('desk', 'saved', text, (state) => {
      Object.assign(entryFor(state, code), details, { version: state.revision });
      if (moved) moveTo(state, code, input.start);
    });
    return this.find(code);
  }

  cancelAtDesk(code, { version }) {
    const booking = this.#checkVersion(code, version);
    if (booking.status !== 'active') refuse(409, 'This booking is already cancelled.');
    this.#markCancelled('desk', booking);
    return this.find(code);
  }

  /** Removes a finished booking and the customer details in it. */
  remove(code, { version }) {
    const booking = this.#checkVersion(code, version);
    if (booking.status === 'active' && booking.start > this.now()) refuse(409, 'Cancel this booking before deleting it.');
    this.#commit('desk', 'saved', `${code} deleted`, (state) => {
      state.bookings = state.bookings.filter((entry) => entry.code !== code);
    });
  }

  setClosed(start, closed) {
    if (!isSlot(start) || typeof closed !== 'boolean') refuse(400, 'Choose a time to close or reopen.');
    if (closed && !this.isOpen(start)) refuse(409, 'Only an open time can be closed.');
    if (!closed && !this.#state.closed.some((entry) => entry.start === start)) refuse(409, 'That time is not closed.');
    const today = this.today();
    this.#commit('desk', 'saved', `${slotName(start)} ${closed ? 'closed' : 'reopened'}`, (state) => {
      state.closed = state.closed.filter((entry) => entry.start !== start && dateOf(entry.start) >= today);
      if (closed) state.closed.push({ start, minutes: state.settings.slotMinutes });
    });
  }

  saveSettings(input) {
    const settings = checkSettings(input);
    this.#commit('desk', 'saved', 'Business settings updated', (state) => {
      const previous = state.settings;
      state.settings = settings;
      const changed = settings.timeZone !== previous.timeZone || settings.slotMinutes !== previous.slotMinutes
        || settings.opens !== previous.opens || settings.closes !== previous.closes
        || settings.horizonDays !== previous.horizonDays || settings.openDays.join() !== previous.openDays.join();
      if (changed) {
        for (const booking of state.bookings) {
          if (booking.status === 'active') booking.version = state.revision;
        }
      }
    });
    return this.settings;
  }

  /** Fills an empty book with invented customers. 555-01xx numbers are reserved for fiction. */
  addSample() {
    if (this.#state.bookings.length) refuse(409, 'Sample bookings can only be added to an empty book.');
    const open = [];
    for (let date = this.today(); date <= this.lastDate() && open.length < 12; date = addDays(date, 1)) open.push(...this.openOn(date));
    const samples = [[1, 'Sample Ada', 'Tune-up'], [3, 'Sample Ben', 'Brake check'], [6, 'Sample Cleo', 'Wheel repair'], [9, 'Sample Dev', 'Tune-up']];
    samples.forEach(([index, name, service], number) => {
      if (open[index]) this.create({ name, service, phone: `+1202555010${number + 1}`, start: open[index] });
    });
    if (open[4]) this.setClosed(open[4], true);
  }

  /* Phone-line changes. These return a reason, because the caller has to hear it. */

  move({ code, toSlot, expectedVersion }) {
    const problem = this.#callerProblem(code, expectedVersion);
    if (problem) return this.#reject(problem, `${code} move rejected: the booking had changed`);
    if (!this.isOpen(toSlot, { except: code })) {
      return this.#reject('slot_taken', `${code} move rejected: ${slotName(toSlot)} was taken`);
    }
    const from = this.find(code).start;
    this.#commit('caller', 'saved', `${code} moved from ${slotName(from)} to ${slotName(toSlot)}`, (state) => {
      moveTo(state, code, toSlot);
    });
    return { ok: true, from };
  }

  cancel({ code, expectedVersion }) {
    const problem = this.#callerProblem(code, expectedVersion);
    if (problem) return this.#reject(problem, `${code} cancellation rejected: the booking had changed`);
    const booking = this.find(code);
    this.#markCancelled('caller', booking);
    return { ok: true, from: booking.start };
  }

  /* Internals */

  #isOpenDay(date) {
    return this.#state.settings.openDays.includes(weekdayOf(date));
  }

  #startsOn(date) {
    return this.#isOpenDay(date) ? this.startTimes().map((time) => `${date}T${time}`) : [];
  }

  #taken(start, except) {
    const wanted = { start, minutes: this.#state.settings.slotMinutes };
    return this.#state.closed.some((entry) => overlaps(entry, wanted))
      || this.#state.bookings.some((entry) => entry.status === 'active' && entry.code !== except && overlaps(entry, wanted));
  }

  #checkDetails(input) {
    return {
      name: checkText(input.name, 'Customer name'),
      phone: checkPhone(input.phone),
      service: checkText(input.service, 'Service'),
    };
  }

  #checkVersion(code, version) {
    const booking = this.find(code);
    if (!booking) refuse(404, 'That booking no longer exists.');
    if (booking.version !== version) refuse(409, 'This booking changed while you had it open. Close it and open it again.');
    return booking;
  }

  #callerProblem(code, expectedVersion) {
    const booking = this.find(code);
    const current = booking?.status === 'active' && booking.version === expectedVersion && booking.start > this.now();
    return current ? null : 'stale';
  }

  #markCancelled(by, { code, start }) {
    this.#commit(by, 'saved', `${code} cancelled, ${slotName(start)} is free`, (state) => {
      Object.assign(entryFor(state, code), { status: 'cancelled', version: state.revision });
    });
  }

  #reject(reason, text) {
    try {
      this.#commit('caller', 'rejected', text, () => {});
    } catch (error) {
      console.error('A rejected change could not be logged:', error.message);
    }
    return { ok: false, reason };
  }

  /**
   * Saves before anything becomes visible. If the disk refuses, memory keeps the old state.
   * Versions come from one rising counter, so a preview can never match a later booking.
   */
  #commit(by, kind, text, change) {
    const next = structuredClone(this.#state);
    next.revision += 1;
    change(next);
    next.log = [{ id: next.revision, at: this.#now().toISOString(), by, kind, text }, ...next.log].slice(0, LOG_LIMIT);
    this.#store.save(next);
    this.#state = next;
    this.onChange();
  }
}

const entryFor = (state, code) => state.bookings.find((entry) => entry.code === code);

function moveTo(state, code, start) {
  const booking = entryFor(state, code);
  Object.assign(booking, {
    previousStart: booking.start, start, minutes: state.settings.slotMinutes, version: state.revision,
  });
}
