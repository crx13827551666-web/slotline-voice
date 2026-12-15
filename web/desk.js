// The management desk: schedule, bookings and settings. The typed test call lives in call.js.

import { WEEKDAYS, WEEKDAY_NAMES, addDays, dateOf, dayName, slotName, timeName, timeOf, weekdayOf } from './calendar.js';
import { showCall } from './call.js';

const $ = (id) => document.getElementById(id);

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

let snapshot = null;
let weekStart = null;    // a Monday
let weekRequest = 0;
let editing = null;      // the booking in the editor, or null for a new one
let editorStart = null;  // the slot the editor was opened on
let settingsDirty = false;

async function request(path, body) {
  const options = body && {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  };
  const response = await fetch(path, options).catch(() => null);
  if (!response) throw new Error('The server is not answering. Check that it is running, then try again.');
  if (!response.ok) throw new Error(await response.text());
  return response.json();
}

/* Sections */

function showView(name) {
  for (const button of document.querySelectorAll('[data-view]')) {
    const active = button.dataset.view === name;
    $(button.dataset.view).hidden = !active;
    if (active) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  }
  if (name === 'call') dispatchEvent(new Event('resize')); // the meter cannot measure itself while hidden
}

function showNotice() {
  const notice = $('notice');
  const live = snapshot.mode === 'live';
  const texts = [];
  if (live) texts.push(`Live: registered callers can change bookings by phone. Calls in progress: ${snapshot.sessions.length}.`);
  if (snapshot.storage === 'memory') texts.push('Bookings are kept in memory and will be lost when the server stops. Set SLOTLINE_DATA_DIR to keep them.');
  else texts.push('Bookings are saved to disk.');
  const text = texts.join(' ');
  if (notice.textContent !== text) notice.textContent = text;
  notice.className = snapshot.storage === 'disk' ? 'notice calm' : 'notice';
}

/* Schedule */

const mondayOf = (date) => addDays(date, -WEEKDAYS.indexOf(weekdayOf(date)));

/** This week, or next week once this one has no open days left. */
function currentWeek() {
  const today = dateOf(snapshot.now);
  const monday = mondayOf(today);
  const left = WEEKDAYS.slice(WEEKDAYS.indexOf(weekdayOf(today)));
  return left.some((day) => snapshot.settings.openDays.includes(day)) ? monday : addDays(monday, 7);
}

const shortDate = (date) => dayName(date).split(', ')[1];

async function showWeek() {
  const turn = (weekRequest += 1);
  const days = await request(`/api/week?date=${weekStart}`).catch(() => null);
  if (!days || turn !== weekRequest) return; // a newer request will draw the page
  const proposed = new Set(snapshot.sessions.map((session) => session.preview?.toSlot).filter(Boolean));
  const shown = days.filter(({ slots }) => slots.length);

  $('week-title').textContent = `${shortDate(weekStart)} to ${shortDate(addDays(weekStart, 6))}`;
  $('week').replaceChildren(...shown.map(({ date, slots }) => el(
    'div',
    { className: date === dateOf(snapshot.now) ? 'day today' : 'day' },
    el('h3', {}, WEEKDAY_NAMES[weekdayOf(date)], el('span', { textContent: shortDate(date) })),
    ...slots.map((slot) => slotButton(slot, proposed.has(slot.start))),
  )));
  if (!shown.length) $('week').append(el('p', { className: 'hint', textContent: 'Closed all week.' }));
}

function slotButton({ start, status, code }, proposed) {
  const booking = code && snapshot.bookings.find((entry) => entry.code === code);
  const label = proposed && status === 'open'
    ? 'Proposed on a call'
    : { booked: booking?.name ?? code, closed: 'Closed', past: 'Past', later: 'Not bookable yet', open: 'Open' }[status];
  const button = el(
    'button',
    { type: 'button', className: `slot ${status}${proposed && status === 'open' ? ' proposed' : ''}`, disabled: status === 'past' || status === 'later' },
    el('b', { textContent: timeName(timeOf(start)) }),
    el('span', { textContent: label }),
  );
  button.setAttribute('aria-label', `${slotName(start)}: ${label}`);
  button.onclick = () => {
    if (status === 'booked') openEditor(booking);
    else if (status === 'open') openEditor(null, start);
    else ask({
      title: `Reopen ${slotName(start)}?`,
      text: 'Callers and the desk will be able to book this time again.',
      yes: 'Reopen this time',
      act: () => request('/api/closed', { start, closed: false }),
    });
  };
  return button;
}

/* Bookings */

function describeChange(booking) {
  if (booking.status === 'cancelled') return 'Cancelled';
  return booking.previousStart ? `Moved from ${slotName(booking.previousStart)}` : booking.phone;
}

function showBookings() {
  const words = $('search').value.trim().toLowerCase();
  const digits = words.replace(/[\s().-]/g, '');
  const filter = $('filter').value;
  const { bookings, now } = snapshot;
  const kindOf = (entry) => (entry.status === 'cancelled' ? 'cancelled' : entry.start > now ? 'upcoming' : 'past');
  const found = bookings.filter((entry) => {
    const text = `${entry.name} ${entry.service} ${entry.code} ${entry.phone}`.toLowerCase();
    return (filter === 'all' || kindOf(entry) === filter) && (text.includes(words) || text.includes(digits));
  });

  $('booking-list').replaceChildren(...found.map((booking) => {
    const button = el(
      'button',
      { type: 'button', className: booking.status, onclick: () => openEditor(booking) },
      el('b', { textContent: slotName(booking.start) }),
      el('span', { textContent: booking.name }),
      el('span', { textContent: booking.service }),
      el('span', { textContent: describeChange(booking) }),
      el('span', { className: 'code', textContent: booking.code }),
    );
    return el('li', {}, button);
  }));
  if (!found.length) {
    const text = bookings.length ? 'No bookings match.' : 'No bookings yet. Add one from the schedule.';
    $('booking-list').append(el('li', { className: 'none', textContent: text }));
  }
}

function showLogs() {
  const { log, settings } = snapshot;
  const when = new Intl.DateTimeFormat('en-US', { timeZone: settings.timeZone, month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  for (const list of document.querySelectorAll('[data-log]')) {
    list.replaceChildren(...log.slice(0, Number(list.dataset.log)).map((entry) => el(
      'li',
      {},
      el('time', { dateTime: entry.at, textContent: when.format(new Date(entry.at)) }),
      el('i', { textContent: entry.by === 'caller' ? 'Caller' : 'Desk' }),
      el('span', { className: entry.kind, textContent: entry.text }),
    )));
    if (!log.length) list.append(el('li', { textContent: 'Nothing has changed yet.' }));
  }
}

/* Booking editor */

const editor = $('editor');
const form = $('editor-form').elements;

function openEditor(booking, start = null, { fresh = false } = {}) {
  editing = booking;
  editorStart = booking?.start ?? start;
  const cancelled = booking?.status === 'cancelled';
  const over = booking && (cancelled || booking.start <= snapshot.now);

  $('editor-title').textContent = booking ? `Booking ${booking.code}` : 'New booking';
  $('editor-error').textContent = '';
  const note = $('code-note');
  note.hidden = !booking;
  note.className = fresh ? 'wide code-note fresh' : 'wide code-note';
  if (cancelled) note.textContent = 'This booking is cancelled and can no longer be edited.';
  else if (fresh) note.textContent = `Booked. Give the customer their code: ${booking.code}.`;
  else if (booking) note.textContent = `Code for the customer: ${booking.code}. Currently ${slotName(booking.start)}.`;

  for (const name of ['name', 'phone', 'service']) {
    form[name].value = booking?.[name] ?? '';
    form[name].disabled = cancelled;
  }
  form.date.min = dateOf(snapshot.now);
  if (over) form.date.removeAttribute('min'); // an old booking keeps its own past date
  form.date.max = snapshot.lastDate;
  if (booking && dateOf(booking.start) > snapshot.lastDate) form.date.max = dateOf(booking.start);
  form.date.value = editorStart ? dateOf(editorStart) : nextOpenDay();
  form.date.disabled = form.time.disabled = cancelled;
  $('editor-save').hidden = cancelled;
  $('editor-save').textContent = booking ? 'Save changes' : 'Save booking';

  const other = $('editor-other');
  other.hidden = !booking && !start;
  other.textContent = !booking ? 'Close this time instead' : over ? 'Delete permanently' : 'Cancel booking';
  loadTimes();
  if (!editor.open) editor.showModal();
  if (!booking) form.name.focus();
}

function nextOpenDay() {
  let date = dateOf(snapshot.now);
  while (!snapshot.settings.openDays.includes(weekdayOf(date))) date = addDays(date, 1);
  return date;
}

async function loadTimes() {
  form.time.replaceChildren(el('option', { value: '', textContent: 'Checking availability…' }));
  const date = form.date.value;
  const opened = editing;
  const keep = editorStart && dateOf(editorStart) === date ? editorStart : null;
  const except = editing ? `&except=${editing.code}` : '';
  const open = date ? await request(`/api/times?date=${date}${except}`).catch(() => []) : [];
  if (form.date.value !== date || editing !== opened) return;
  const starts = [...new Set(editing && keep ? [keep, ...open] : open)].sort();
  form.time.replaceChildren(...starts.map((start) => {
    const now = editing?.start === start ? ' (current)' : '';
    return el('option', { value: start, textContent: `${timeName(timeOf(start))}${now}`, selected: start === keep });
  }));
  if (!starts.length) form.time.append(el('option', { value: '', textContent: 'No open times' }));
}

async function saveEditor() {
  const details = { name: form.name.value, phone: form.phone.value, service: form.service.value, start: form.time.value };
  $('editor-error').textContent = '';
  $('editor-save').disabled = true;
  try {
    if (!details.start || dateOf(details.start) !== form.date.value) throw new Error('Choose a date with an open time.');
    if (editing) {
      await request(`/api/bookings/${editing.code}/update`, { ...details, version: editing.version });
      editor.close();
    } else {
      openEditor(await request('/api/bookings', details), null, { fresh: true });
    }
  } catch (error) {
    $('editor-error').textContent = error.message;
  } finally {
    $('editor-save').disabled = false;
  }
}

function otherAction() {
  const booking = editing;
  const start = editorStart;
  if (!booking) {
    return ask({
      title: `Close ${slotName(start)}?`,
      text: 'Nobody will be able to book this time until you reopen it.',
      yes: 'Close this time',
      act: () => request('/api/closed', { start, closed: true }),
    });
  }
  const { code, version, name } = booking;
  if (booking.status === 'cancelled' || booking.start <= snapshot.now) {
    return ask({
      title: `Delete ${code}?`,
      text: `This removes the booking and ${name}'s details for good. The change log keeps only the code.`,
      yes: 'Delete permanently',
      act: () => request(`/api/bookings/${code}/delete`, { version }),
    });
  }
  return ask({
    title: `Cancel ${code}?`,
    text: `${name}, ${slotName(booking.start)}. The time becomes free and the booking cannot be reinstated. No message is sent to the customer.`,
    yes: 'Cancel this booking',
    act: () => request(`/api/bookings/${code}/cancel`, { version }),
  });
}

/* Confirmation dialog */

function ask({ title, text, yes, act }) {
  $('ask-title').textContent = title;
  $('ask-text').textContent = text;
  $('ask-error').textContent = '';
  $('ask-yes').textContent = yes;
  $('ask-yes').disabled = false;
  $('ask-yes').onclick = async () => {
    $('ask-yes').disabled = true;
    try {
      await act();
      $('ask').close();
      editor.close();
    } catch (error) {
      $('ask-error').textContent = error.message;
      $('ask-yes').disabled = false;
    }
  };
  $('ask').showModal();
  $('ask-no').focus();
}

/* Settings */

const settingsForm = $('settings-form');

function showSettings() {
  if (settingsDirty) return;
  const { settings } = snapshot;
  for (const name of ['name', 'timeZone', 'opens', 'closes', 'slotMinutes', 'horizonDays']) {
    settingsForm.elements[name].value = settings[name];
  }
  for (const box of $('open-days').querySelectorAll('input')) box.checked = settings.openDays.includes(box.value);
}

async function saveSettings() {
  const fields = settingsForm.elements;
  const input = Object.fromEntries(
    ['name', 'timeZone', 'opens', 'closes', 'slotMinutes', 'horizonDays'].map((name) => [name, fields[name].value]),
  );
  input.openDays = [...$('open-days').querySelectorAll('input:checked')].map((box) => box.value);
  const button = settingsForm.querySelector('[type=submit]');
  $('settings-error').textContent = '';
  try {
    const saved = await request('/api/settings', input);
    settingsDirty = false;
    snapshot.settings = saved;
    showSettings();
    button.textContent = 'Saved';
    setTimeout(() => { button.textContent = 'Save settings'; }, 1600);
  } catch (error) {
    $('settings-error').textContent = error.message;
  }
}

/* Wiring */

const turnWeek = (days) => () => {
  if (!snapshot) return;
  weekStart = days ? addDays(weekStart, days) : currentWeek();
  showWeek();
};
$('earlier').onclick = turnWeek(-7);
$('later').onclick = turnWeek(7);
$('this-week').onclick = turnWeek(0);
$('new-booking').onclick = () => snapshot && openEditor(null);
$('sample').onclick = () => request('/api/sample', {}).catch((error) => { $('notice').textContent = error.message; });
$('search').oninput = () => snapshot && showBookings();
$('filter').onchange = () => snapshot && showBookings();
for (const button of document.querySelectorAll('[data-view]')) button.onclick = () => showView(button.dataset.view);

$('editor-form').onsubmit = (event) => {
  event.preventDefault();
  saveEditor();
};
$('editor-close').onclick = () => editor.close();
$('editor-other').onclick = otherAction;
form.date.onchange = loadTimes;
$('ask-no').onclick = () => $('ask').close();

$('open-days').append(...WEEKDAYS.map((day) => el('label', {}, el('input', { type: 'checkbox', value: day }), WEEKDAY_NAMES[day])));
$('zones').append(...Intl.supportedValuesOf('timeZone').map((zone) => el('option', { value: zone })));
settingsForm.oninput = () => { settingsDirty = true; };
settingsForm.onsubmit = (event) => {
  event.preventDefault();
  saveSettings();
};

const events = new EventSource('/api/events');
events.onmessage = ({ data }) => {
  snapshot = JSON.parse(data);
  weekStart ??= currentWeek();
  const live = snapshot.mode === 'live';
  $('business').textContent = snapshot.settings.name;
  document.querySelector('[data-view=call]').hidden = live;
  $('empty').hidden = snapshot.bookings.length > 0;
  $('sample').hidden = live;
  showNotice();
  showWeek();
  showBookings();
  showLogs();
  showSettings();
  if (!live) showCall(snapshot);
};
events.onerror = () => {
  $('notice').className = 'notice';
  $('notice').textContent = 'Lost the connection to the server. This page will catch up when it is running again.';
};
