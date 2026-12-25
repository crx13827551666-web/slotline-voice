// One Dialogue per call. It is an explicit state machine:
//
//   identify -> choose -> offer -> confirm -> done
//
// The ledger is written in exactly one place, #commit, which is reached only from `confirm`
// after a full, uninterrupted readback and a plain yes.

import { WEEKDAY_NAMES, dateOf, dayName, slotName, timeName, timeOf, weekdayOf } from './calendar.js';
import { clockTime, findTimes, isNegative, normalize, readAnswer, readCode } from './language.js';
import { preferredOffer } from './preference.js';

const CANCEL = /\bcancel\b/;
const CANCEL_BOOKING = /\bcancel\b.*\b(?:booking|appointment)\b/;
const GOODBYE = /\b(?:bye|goodbye|thanks|thank you|thats all)\b/;
const MAX_SPOKEN_OFFERS = 4;
const LOCKED = "I can't look up any more codes for this phone number right now. Please contact the business directly.";

function listSlots(slots) {
  const oneDay = slots.every((slot) => dateOf(slot) === dateOf(slots[0]));
  if (!oneDay) return slots.map(slotName).join(' or ');
  return `${dayName(dateOf(slots[0]))} at ${slots.map((slot) => timeName(timeOf(slot))).join(' or ')}`;
}

function orList(words) {
  return words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} or ${words.at(-1)}`;
}

/** Counts wrong codes per phone number, so a borrowed or forged number cannot be used to guess. */
export class CodeGuard {
  #misses = new Map();
  #limit;
  #windowMs;
  #now;

  constructor({ limit = 5, windowMs = 60 * 60 * 1000, now = Date.now } = {}) {
    this.#limit = limit;
    this.#windowMs = windowMs;
    this.#now = now;
  }

  miss(phone) {
    for (const [key, entry] of this.#misses) if (this.#expired(entry)) this.#misses.delete(key);
    const entry = this.#misses.get(phone) ?? { count: 0, since: this.#now() };
    this.#misses.set(phone, { ...entry, count: entry.count + 1 });
  }

  blocked(phone) {
    const entry = this.#misses.get(phone);
    return Boolean(entry) && !this.#expired(entry) && entry.count >= this.#limit;
  }

  #expired(entry) {
    return this.#now() - entry.since >= this.#windowMs;
  }
}

export class Dialogue {
  #ledger;
  #caller;
  #guard;
  #state = 'identify';
  #code = null;
  #preview = null;
  #offers = [];
  #day = null;
  #time = null;
  #earlyRequest = '';
  #keys = '';

  /** `caller` is the phone number the server trusts for this call. Only its bookings can be reached. */
  constructor(ledger, { caller, guard = new CodeGuard() }) {
    this.#ledger = ledger;
    this.#caller = caller;
    this.#guard = guard;
  }

  view() {
    const preview = this.#preview;
    return {
      state: this.#state,
      code: this.#code,
      ...(this.#state === 'offer' && { offers: this.#offers.slice(0, MAX_SPOKEN_OFFERS) }),
      preview: preview && {
        kind: preview.kind,
        toSlot: preview.toSlot,
        interrupted: preview.interrupted,
      },
    };
  }

  open({ reconnected = false } = {}) {
    const ask = "What's your booking code? You can say it, or key in its four digits.";
    return reconnected
      ? `You're back on the line. Anything you had not confirmed was dropped. ${ask}`
      : `${this.#ledger.settings.name}, automated rescheduling line. ${ask}`;
  }

  /** The caller talked over us, so they may not have heard the whole readback. */
  interrupt() {
    if (this.#preview) this.#preview.interrupted = true;
  }

  /** A keypad digit. Keys only enter the code; they never confirm anything. */
  press(digit) {
    if (this.#code || !/^\d$/.test(digit)) return null;
    this.#keys += digit;
    return this.#keys.length === 4 ? this.hear(`K${this.#keys}`) : null;
  }

  hear(raw) {
    this.#keys = '';
    const said = normalize(raw);
    const { code: named, partial, rest } = readCode(said, { bare: !this.#code });
    let request = rest;

    if (named && named !== this.#code) {
      this.#drop('identify');
      this.#code = null;
      if (this.#guard.blocked(this.#caller)) return LOCKED;
      if (!this.#ledger.bookingFor(named, this.#caller)) {
        this.#guard.miss(this.#caller);
        return `I can't find booking ${named} for this phone number. Please say the code again.`;
      }
      this.#code = named;
      this.#state = 'choose';
      request = `${this.#earlyRequest} ${rest}`.trim();
      this.#earlyRequest = '';
    } else if (!this.#code) {
      const { times, lastDay } = findTimes(said, this.#ledger.today());
      if (!partial && (times.length || lastDay || CANCEL.test(said))) this.#earlyRequest = said;
      return partial
        ? 'I only caught part of that. The booking code is K and four digits.'
        : 'I can help with that once I have your booking code. It is K and four digits.';
    }

    const booking = this.#booking();
    if (!booking) {
      this.#drop('identify');
      this.#code = null;
      return 'That booking is no longer available on this line. If you have another, please say its booking code.';
    }
    if (booking.status === 'cancelled') {
      this.#drop('done');
      return `Booking ${booking.code} is cancelled. This line can't reinstate it.`;
    }
    if (booking.start <= this.#ledger.now()) {
      this.#drop('done');
      return `Booking ${booking.code} was for ${slotName(booking.start)}, so this line can't change it.`;
    }
    return this.#preview ? this.#answerPreview(request, raw) : this.#request(request);
  }

  #booking() {
    return this.#ledger.bookingFor(this.#code, this.#caller);
  }

  #answerPreview(text, raw) {
    const preview = this.#preview;
    const current = this.#booking();
    const pick = this.#pick(text);
    const answer = readAnswer(raw, preview.kind);

    if (preview.kind === 'move' && CANCEL_BOOKING.test(text) && answer !== 'no') {
      return this.#proposeCancel();
    }
    const target = preview.kind === 'move' ? preview.toSlot : current.start;
    const matches = !pick || this.#refersTo(pick, target);
    if (answer === 'no' && (matches || this.#refersTo(pick, current.start))) return this.#keep();
    if (!matches) return this.#choose(pick);

    if (preview.kind === 'move' && CANCEL.test(text)) {
      this.#drop('choose');
      return `Nothing has changed. Should I keep ${current.code} on ${slotName(current.start)}, or cancel the whole booking?`;
    }
    if (answer === 'yes' && !preview.interrupted) return this.#commit();

    const reason =
      answer === 'yes'
        ? 'You cut in before I finished, so let me read it again.'
        : 'I need a clear yes or no.';
    return preview.kind === 'move'
      ? this.#proposeMove(preview.toSlot, reason)
      : this.#proposeCancel(reason);
  }

  #request(text) {
    const { code, start } = this.#booking();
    const pick = this.#pick(text);

    if (CANCEL.test(text) && !isNegative(text)) return this.#proposeCancel();
    if (isNegative(text) && (!pick || this.#refersTo(pick, start))) return this.#keep();
    if (pick) return this.#choose(pick);
    if (GOODBYE.test(text)) {
      return `Thanks for calling. ${code} is booked for ${slotName(start)}. You can hang up now.`;
    }
    if (this.#state === 'offer') return this.#offerLine();
    return `${code} is booked for ${slotName(start)}. What day and time would you like instead?`;
  }

  /** Reduces an utterance to one thing the caller asked for, or null if no time was said. */
  #pick(text) {
    const { times, lastDay, conflict } = findTimes(text, this.#ledger.today());
    if (conflict) return { kind: 'conflict', conflict };
    if (!times.length) return lastDay ? { kind: 'day', ...lastDay } : this.#pickByPosition(text);

    const { settings } = this.#ledger;
    const resolved = times.map((time) => {
      const clock = clockTime(time, settings);
      return { clock, day: time.day ?? this.#dayFor(clock), corrects: time.corrects };
    });
    const asPick = ({ clock, day }) => ({ kind: 'slot', ...day, clock });
    // "Move my Tuesday 2 PM to Wednesday 3 PM" names the old time too; only the new one matters.
    const current = this.#booking().start;
    const others = resolved.filter((time) => !time.day || !this.#refersTo(asPick(time), current));
    const wanted = others.length ? others : resolved;
    const last = wanted.at(-1);
    const distinct = new Set(wanted.map(({ clock, day }) => `${day?.date} ${clock}`));

    if (distinct.size > 1 && !last.corrects) return { kind: 'several' };
    if (last.day && !this.#ledger.isBookable(last.day.date)) return { kind: 'day', ...last.day };
    if (!last.clock) return { kind: 'closed' };
    if (!this.#ledger.startTimes().includes(last.clock)) return { kind: 'between' };
    return last.day ? asPick(last) : { kind: 'time', clock: last.clock };
  }

  #pickByPosition(text) {
    if (this.#state !== 'offer') return null;
    const pick = (slot) => ({ kind: 'slot', date: dateOf(slot), loose: false, clock: timeOf(slot) });
    if (this.#offers.length === 1) {
      // A yes here only picks the slot. It still has to be read back and confirmed.
      return readAnswer(text, 'move') === 'yes' ? pick(this.#offers[0]) : null;
    }
    if (this.#offers.length !== 2) return null;
    const index = preferredOffer(text);
    return index === null ? null : pick(this.#offers[index]);
  }

  #dayFor(clock) {
    const offered = this.#offers.filter((slot) => timeOf(slot) === clock);
    const date = offered.length === 1 ? dateOf(offered[0]) : this.#day;
    return date && { date, loose: false };
  }

  /** A bare weekday matches any date on that weekday, so "keep Tuesday" works weeks ahead. */
  #refersTo(pick, slot) {
    if (pick.kind !== 'slot' && pick.kind !== 'day') return false;
    const date = dateOf(slot);
    const sameDay = pick.date === date || (pick.loose && weekdayOf(pick.date) === weekdayOf(date));
    return sameDay && (pick.kind === 'day' || pick.clock === timeOf(slot));
  }

  #choose(pick) {
    const pendingTime = this.#time;
    this.#drop('choose');

    switch (pick.kind) {
      case 'several':
        return 'I heard more than one time. Please give me just one.';
      case 'conflict':
        return pick.conflict;
      case 'closed':
        return `Appointments start between ${this.#firstAndLast(' and ')}. What time would you like?`;
      case 'between': {
        const { slotMinutes, opens } = this.#ledger.settings;
        const rhythm = slotMinutes === 60 && opens.endsWith('00') ? 'on the hour' : `every ${slotMinutes} minutes`;
        return `Appointments start ${rhythm}, from ${this.#firstAndLast(' to ')}. Which time would you like?`;
      }
      case 'time':
        this.#time = pick.clock;
        return `${timeName(pick.clock)} on which day: ${this.#openDays()}?`;
      case 'day': {
        if (!this.#ledger.isBookable(pick.date)) return this.#explainDay(pick.date);
        this.#day = pick.date;
        if (pendingTime) return this.#choose({ kind: 'slot', date: pick.date, loose: false, clock: pendingTime });
        const open = this.#openOn(pick.date);
        if (!open.length) return `${dayName(pick.date)} is full. Which other day would you like?`;
        this.#offers = open;
        this.#state = 'offer';
        return this.#offerLine();
      }
      default:
        return this.#proposeMove(`${pick.date}T${pick.clock}`);
    }
  }

  #proposeMove(toSlot, reason = '') {
    const { code, start, version } = this.#booking();
    this.#drop('choose');
    this.#day = dateOf(toSlot);
    if (toSlot === start) return `${code} is already on ${slotName(start)}. What time would you like instead?`;
    if (!this.#ledger.isOpen(toSlot, { except: code })) {
      return this.#offerInstead(toSlot, toSlot <= this.#ledger.now() ? 'has already passed' : 'is full');
    }

    this.#state = 'confirm';
    this.#preview = { kind: 'move', toSlot, version, interrupted: false };
    return `${reason} I'll move ${code} from ${slotName(start)} to ${slotName(toSlot)}. Nothing changes until you say yes. Shall I move it?`.trim();
  }

  #proposeCancel(reason = '') {
    const { code, start, version } = this.#booking();
    this.#drop('confirm');
    this.#preview = { kind: 'cancel', toSlot: null, version, interrupted: false };
    return `${reason} I'll cancel ${code} on ${slotName(start)}. This line can't undo that. Do you want me to cancel it, yes or no?`.trim();
  }

  #offerInstead(slot, problem) {
    const offers = this.#ledger.alternatives(slot, { except: this.#code });
    if (!offers.length) return `${slotName(slot)} ${problem}, and nothing else is open. Your booking has not changed.`;
    this.#offers = offers;
    this.#state = 'offer';
    return `${slotName(slot)} ${problem}. ${this.#offerLine()}`;
  }

  #offerLine() {
    const spoken = this.#offers.slice(0, MAX_SPOKEN_OFFERS);
    const more = this.#offers.length > spoken.length ? ', and later times too' : '';
    return `I have ${listSlots(spoken)}${more}. ${spoken.length === 1 ? 'Would you like that one?' : 'Which would you like?'}`;
  }

  #openOn(date) {
    const { code, start } = this.#booking();
    return this.#ledger.openOn(date, { except: code }).filter((slot) => slot !== start);
  }

  #openDays() {
    return orList(this.#ledger.settings.openDays.map((day) => WEEKDAY_NAMES[day]));
  }

  #firstAndLast(joiner) {
    const times = this.#ledger.startTimes();
    return [times[0], times.at(-1)].map(timeName).join(joiner);
  }

  #explainDay(date) {
    if (date < this.#ledger.today()) return `${dayName(date)} has already passed. Which day would you like?`;
    if (date > this.#ledger.lastDate()) return `I can only book up to ${dayName(this.#ledger.lastDate())}. Which day would you like?`;
    return `I can book ${this.#openDays()}. Which day would you like?`;
  }

  #keep() {
    const { code, start } = this.#booking();
    this.#drop('choose');
    return `Okay, nothing has changed. ${code} stays on ${slotName(start)}. Would another time suit you?`;
  }

  #commit() {
    const { kind, toSlot, version } = this.#preview;
    const code = this.#code;
    this.#drop('done');

    let result;
    try {
      result =
        kind === 'move'
          ? this.#ledger.move({ code, toSlot, expectedVersion: version })
          : this.#ledger.cancel({ code, expectedVersion: version });
    } catch (error) {
      console.error('A confirmed change could not be saved:', error.message);
      this.#state = 'choose';
      return "I'm sorry, I couldn't save that, so nothing has changed. Please try again later or contact the business.";
    }

    if (result.ok) {
      return kind === 'move'
        ? `Done. ${code} moved from ${slotName(result.from)} to ${slotName(toSlot)}.`
        : `Done. ${code} on ${slotName(result.from)} is cancelled.`;
    }
    this.#state = 'choose';
    if (result.reason === 'slot_taken') return this.#offerInstead(toSlot, 'was just taken, so I changed nothing');
    const booking = this.#booking();
    if (booking?.status !== 'active') return `${code} changed while we were talking, so I did not apply your request. Please contact the business.`;
    return `${code} changed while we were talking, so I did not apply your request. It is now on ${slotName(booking.start)}. What time would you like?`;
  }

  /** Forgets the pending preview and offers, then moves to the given state. */
  #drop(state) {
    this.#preview = null;
    this.#offers = [];
    this.#time = null;
    this.#state = state;
  }
}
