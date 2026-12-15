// Fixed rules that turn a caller transcript into codes, dates, times and yes/no answers.
// There is no language model here. Anything the rules do not recognise stays "unclear".

import { addDays, dayName, isDate, minutesOf, timeFrom, weekdayOf } from './calendar.js';

const CODE_DIGITS = 4;

// "one" is left out on purpose: see normalize.
const UNITS = { two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9 };
const TENS = { twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
const NUMBER_WORDS = new Map(Object.entries({
  ...UNITS, ...TENS, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16,
  seventeen: 17, eighteen: 18, nineteen: 19,
}));
const COMPOUND = new RegExp(`\\b(${Object.keys(TENS).join('|')})[ -](one|${Object.keys(UNITS).join('|')}|[1-9])\\b`, 'g');

const WEEKDAY = '(?:mon|tues?|wed(?:nes)?|thu(?:rs?)?|fri|sat(?:ur)?|sun)(?:day)?';
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const MONTH = '(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
const ORDINAL = '(?:st|nd|rd|th)';
const SUFFIX = '(?: ?(?:am|pm|oclock))';

const DAY_WORDS = `(?:(?:next |this )?${WEEKDAY}|today|tomorrow|${MONTH} \\d{1,2}${ORDINAL}?|(?:the )?\\d{1,2}${ORDINAL})`;
const MENTION = new RegExp(
  '\\b(?:' + [
    `(?:(?<which>next|this) )?(?<weekday>${WEEKDAY})`,
    '(?<relative>today|tomorrow)',
    `(?<month>${MONTH}) (?<date>\\d{1,2})${ORDINAL}?(?!${SUFFIX})(?: (?<year>20\\d{2}))?`,
    `(?<ordinal>\\d{1,2})${ORDINAL}(?: of (?<ofMonth>${MONTH}))?`,
    '(?<hour>\\d{1,2})(?: ?(?<minute>\\d{2}))?(?: ?(?<suffix>am|pm|oclock))?',
  ].join('|') + ')\\b',
  'g',
);
const RULED_OUT = new RegExp(
  `\\b(?:instead of|rather than|not)(?: at| on)?(?: ${DAY_WORDS}){0,2}(?: at)?(?: \\d{1,2}(?: \\d{2})?${SUFFIX}?)?\\b`,
  'g',
);
const CORRECTION = /\b(?:no|actually|make|sorry|wait|instead|change|switch|rather)\b/;
const NEGATIVE = /\b(?:no|nope|nah|not|dont|never ?mind|keep|leave|stop)\b/;

const AFFIRMATIVE = new Set(['yes', 'yeah', 'yep', 'confirm', 'confirmed', 'correct']);
const POLITE = [
  'please', 'thanks', 'thank', 'you', 'i', 'it', 'that', 'thats', 'the', 'my', 'to', 'from', 'at',
  'on', 'for', 'and', 'go', 'ahead', 'do', 'booking', 'appointment',
];
const ALLOWED_WITH_YES = {
  move: new Set([...POLITE, 'move', 'change', 'reschedule', 'book']),
  cancel: new Set([...POLITE, 'cancel']),
};

export function normalize(raw) {
  return raw
    .toLowerCase()
    .replace(/[’']/g, '')
    .replace(/(?<![a-z])([ap])\.? ?m\b\.?/g, '$1m')
    // Joined before punctuation goes, so "4:30, 5" never turns into 4:35.
    .replace(COMPOUND, (_, tens, unit) => String(TENS[tens] + (unit === 'one' ? 1 : UNITS[unit] ?? Number(unit))))
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/\b[a-z]+\b/g, (word) => String(NUMBER_WORDS.get(word) ?? word))
    // "one" is only a time when it sounds like one: "the later one" is not 1 PM.
    .replace(/\bat one\b/g, 'at 1')
    .replace(/\bone (?=pm|oclock)/g, '1 ')
    .replace(/\b(?:12 )?noon\b/g, '12 pm')
    .replace(/\bhalf past (\d{1,2})\b/g, '$1 30')
    .replace(/\bquarter past (\d{1,2})\b/g, '$1 15')
    .replace(/\bquarter to (\d{1,2})\b/g, (_, hour) => `${hour - 1 || 12} 45`);
}

/**
 * Finds a booking code and returns the text without it, so its digits are never read as a time.
 * `partial` means a K was followed by too few digits. With `bare`, four digits alone also count.
 */
export function readCode(text, { bare = false } = {}) {
  const start = text.match(/\bk(?:ay)?(?= ?(?:\d|(?:one|zero|oh|o)\b))/);
  if (start) {
    let digits = '';
    let end = start.index + start[0].length;
    while (digits.length < CODE_DIGITS) {
      const token = text.slice(end).match(/^ ?(\d{1,4}|one|zero|oh|o)\b/);
      if (!token) break;
      const spoken = /^\d/.test(token[1]) ? token[1] : token[1] === 'one' ? '1' : '0';
      if (digits.length + spoken.length > CODE_DIGITS) break;
      digits += spoken;
      end += token[0].length;
    }
    if (digits.length < CODE_DIGITS) return { code: null, partial: true, rest: text };
    return { code: `K${digits}`, partial: false, rest: without(text, start.index, end) };
  }
  const alone = bare && text.match(/(?<!\bat )\b\d{4}\b(?! ?(?:am|pm)\b)/);
  if (!alone) return { code: null, partial: false, rest: text };
  return { code: `K${alone[0]}`, partial: false, rest: without(text, alone.index, alone.index + 4) };
}

const without = (text, start, end) => `${text.slice(0, start)} ${text.slice(end)}`.replace(/ +/g, ' ').trim();

export const isNegative = (text) => NEGATIVE.test(text);

/**
 * Times in the order spoken. `day` is `{ date, loose }` or null when not said; `loose` means only a
 * weekday was named. `corrects` is true when the caller replaced the time before it ("4, no, 5").
 * `conflict` is a sentence for the caller when a date cannot be right.
 */
export function findTimes(text, today) {
  const cleaned = text.replace(RULED_OUT, ' ');
  const mentions = scan(cleaned);
  const days = mentions.filter((mention) => !mention.hour)
    .map(({ start, end, ...said }) => ({ start, end, ...resolveDay(said, today) }));
  const conflict = days.find((day) => day.conflict)?.conflict ?? null;
  const spoken = mentions.filter((mention) => mention.hour);
  const plain = (day) => (day ? { date: day.date, loose: day.loose } : null);

  const times = spoken.map((time, index) => {
    const after = days.filter((day) => day.start >= time.end);
    const boundByOn = after.find((day) => cleaned.slice(time.end, day.start) === ' on ');
    const before = days.findLast((day) => day.end <= time.start);
    const gap = index > 0 ? cleaned.slice(spoken[index - 1].end, time.start) : '';
    return {
      day: plain(boundByOn ?? before ?? after[0]),
      hour: Number(time.hour),
      minute: Number(time.minute ?? 0),
      suffix: time.suffix,
      corrects: CORRECTION.test(gap),
    };
  });
  return { times, lastDay: plain(days.at(-1)), conflict };
}

/** Day and time mentions in order. "Wednesday the 16th" is one mention, not two. */
function scan(text) {
  const mentions = [];
  for (const match of text.matchAll(MENTION)) {
    const said = Object.fromEntries(Object.entries(match.groups).filter(([, value]) => value !== undefined));
    const mention = { ...said, start: match.index, end: match.index + match[0].length };
    const previous = mentions.at(-1);
    const sameDay = previous && !previous.hour && !mention.hour
      && Boolean(previous.weekday) !== Boolean(mention.weekday)
      && /^ (?:the )?$/.test(text.slice(previous.end, mention.start));
    if (sameDay) mentions[mentions.length - 1] = { ...previous, ...mention, start: previous.start };
    else mentions.push(mention);
  }
  return mentions;
}

function resolveDay({ which, weekday, relative, month, date, year, ordinal, ofMonth }, today) {
  const exact = relative ? addDays(today, relative === 'today' ? 0 : 1) : calendarDate(month ?? ofMonth, date ?? ordinal, year, today);
  if (exact === null) return { conflict: "I can't find that date on the calendar. Which day do you mean?" };
  if (exact) {
    const matches = !weekday || weekday.slice(0, 3) === weekdayOf(exact);
    return matches ? { date: exact, loose: false } : { conflict: `That date is ${dayName(exact)}. Which day do you mean?` };
  }

  const wanted = weekday.slice(0, 3);
  let found = today;
  if (which === 'next') {
    do found = addDays(found, 1); while (weekdayOf(found) !== 'mon');
  }
  while (weekdayOf(found) !== wanted) found = addDays(found, 1);
  return { date: found, loose: which === undefined };
}

/** The next date that fits, null if there is none, or undefined when no date was said. */
function calendarDate(month, day, year, today) {
  if (!day) return undefined;
  const [thisYear, thisMonth] = today.split('-').map(Number);
  const make = (y, m) => `${y}-${String(m).padStart(2, '0')}-${day.padStart(2, '0')}`;
  const number = month && MONTHS.indexOf(month.slice(0, 3)) + 1;
  let candidates;
  if (year) candidates = [make(year, number)];
  else if (month) candidates = [make(thisYear, number), make(thisYear + 1, number)].filter((date) => date >= today);
  else {
    candidates = [0, 1, 2]
      .map((ahead) => thisMonth - 1 + ahead)
      .map((index) => make(thisYear + Math.floor(index / 12), (index % 12) + 1))
      .filter((date) => date >= today);
  }
  return candidates.find(isDate) ?? null;
}

/** Reads "3" as 3 AM or 3 PM, whichever falls in opening hours. Null when neither does. */
export function clockTime({ hour, minute, suffix }, { opens, closes }) {
  if (hour > 23 || minute > 59 || (suffix === 'am' && hour > 12)) return null;
  let hours = [hour % 12, (hour % 12) + 12];
  if (suffix === 'am') hours = [hour % 12];
  else if (hour > 12 || hour === 0) hours = [hour];
  else if (suffix === 'pm') hours = [(hour % 12) + 12];
  const found = hours
    .map((candidate) => candidate * 60 + minute)
    .find((at) => at >= minutesOf(opens) && at < minutesOf(closes));
  return found === undefined ? null : timeFrom(found);
}

/**
 * "yes" only when every word belongs to a plain confirmation. Hedges, questions and
 * unknown words are "unclear"; any negative word wins over a yes in the same breath.
 */
export function readAnswer(raw, kind) {
  const text = normalize(raw);
  if (isNegative(text)) return 'no';
  if (raw.includes('?')) return 'unclear';
  const message = readCode(text).rest;
  const mentions = scan(message);
  const dayCount = mentions.filter((mention) => !mention.hour).length;
  if (dayCount > 1 || mentions.length - dayCount > 1 || /\bfrom\b/.test(message)) return 'unclear';
  const words = message.replace(MENTION, ' ').split(' ').filter(Boolean);
  const plain = words.every((word) => AFFIRMATIVE.has(word) || ALLOWED_WITH_YES[kind].has(word));
  return plain && words.some((word) => AFFIRMATIVE.has(word)) ? 'yes' : 'unclear';
}
