// Dates and times as the business sees them on its own wall clock.
// A date is "2026-12-16", a time is "14:30", and a slot is "2026-12-16T14:30".

export const WEEKDAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
export const WEEKDAY_NAMES = {
  mon: 'Monday', tue: 'Tuesday', wed: 'Wednesday', thu: 'Thursday', fri: 'Friday', sat: 'Saturday', sun: 'Sunday',
};

const DAY_NAME = new Intl.DateTimeFormat('en-US', { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' });
const midnight = (date) => new Date(`${date}T00:00:00Z`);
const pad = (number) => String(number).padStart(2, '0');

export function isDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = midnight(value);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(value);
}
export const isTime = (value) => typeof value === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value);
export const isSlot = (value) =>
  typeof value === 'string' && value[10] === 'T' && isDate(value.slice(0, 10)) && isTime(value.slice(11));

export const dateOf = (slot) => slot.slice(0, 10);
export const timeOf = (slot) => slot.slice(11);

export function addDays(date, days) {
  const moved = midnight(date);
  moved.setUTCDate(moved.getUTCDate() + days);
  return moved.toISOString().slice(0, 10);
}
export const weekdayOf = (date) => WEEKDAYS[(midnight(date).getUTCDay() + 6) % 7];

export const minutesOf = (time) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
export const timeFrom = (minutes) => `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;

/** Both take `{ start, minutes }`. Appointments never cross midnight. */
export function overlaps(a, b) {
  if (dateOf(a.start) !== dateOf(b.start)) return false;
  const [from, other] = [minutesOf(timeOf(a.start)), minutesOf(timeOf(b.start))];
  return from < other + b.minutes && other < from + a.minutes;
}

/** "Wednesday, December 16" */
export const dayName = (date) => DAY_NAME.format(midnight(date));

/** "2 PM" or "2:30 PM" */
export function timeName(time) {
  const [hour, minute] = [Number(time.slice(0, 2)), time.slice(3)];
  return `${hour % 12 || 12}${minute === '00' ? '' : `:${minute}`} ${hour < 12 ? 'AM' : 'PM'}`;
}
export const slotName = (slot) => `${dayName(dateOf(slot))} at ${timeName(timeOf(slot))}`;

export function isTimeZone(value) {
  if (typeof value !== 'string' || !value) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

/** The slot-shaped wall-clock time in `timeZone` at the given instant. */
export function wallClock(instant, timeZone) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  }).formatToParts(instant);
  const part = (type) => parts.find((entry) => entry.type === type).value;
  return `${part('year')}-${part('month')}-${part('day')}T${part('hour')}:${part('minute')}`;
}
