// The typed test call. It speaks the ConversationRelay protocol to /relay and paces replies as if
// they were being read aloud, so that interruptions can be tested. No audio is involved.

import { addDays, dateOf, slotName } from './calendar.js';

const $ = (id) => document.getElementById(id);
const UNREGISTERED = '+12025550199';
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;

let snapshot = null;
let openSlots = [];    // a few free times, used for suggested phrases
let busySlot = null;   // a time held by another booking
let call = null;       // { socket, startedAt, awaiting }
let speech = null;     // the reply being "read": { words, spans, spoken, startedAt, done, timer, line }
let callerUntil = 0;   // when the caller's simulated speech ends
let lastCall = null;   // { sessionId, callSid, from }, kept so a dropped line can reconnect
let lastCode = null;   // the booking most recently opened on this call
let sound = { who: 'idle', level: 0 };

function add(parent, tag, className, text) {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = text;
  parent.append(node);
  return node;
}

/* Meter: a scrolling record of who was talking. It is driven by words, not by audio. */

const meter = $('meter');
const pen = meter.getContext('2d');
const COLORS = { idle: '#444a78', agent: '#9db2ff', caller: '#ff7a5c' };
const STEP = 8;
let columns = [];
let tick = 0;

function sizeMeter() {
  if (!meter.clientWidth) return;
  const scale = devicePixelRatio || 1;
  meter.width = meter.clientWidth * scale;
  meter.height = meter.clientHeight * scale;
  pen.setTransform(scale, 0, 0, scale, 0, 0);
  const count = Math.ceil(meter.clientWidth / STEP);
  columns = Array.from({ length: count }, (_, i) => columns.at(i - count) ?? { who: 'idle', level: 0 });
  drawMeter();
}

function drawMeter() {
  const { clientWidth: width, clientHeight: height } = meter;
  pen.clearRect(0, 0, width, height);
  columns.forEach(({ who, level }, i) => {
    const bar = Math.max(5, level * (height - 6));
    pen.fillStyle = COLORS[who];
    pen.beginPath();
    pen.roundRect(width - (columns.length - i) * STEP, (height - bar) / 2, 5, bar, 2.5);
    pen.fill();
  });
}

function stepMeter() {
  if (!meter.clientWidth) return;
  tick += 1;
  const texture = 0.45 + 0.55 * Math.abs(Math.sin(tick * 1.7) * Math.cos(tick * 0.43));
  const who = sound.level > 0.05 ? sound.who : 'idle';
  if (reducedMotion) columns = columns.map(() => ({ who, level: who === 'idle' ? 0 : 0.3 }));
  else columns = [...columns.slice(1), { who, level: sound.level * texture }];
  sound.level *= 0.84;
  drawMeter();
}

const voice = (who, word) => { sound = { who, level: Math.min(1, 0.5 + word.length * 0.07) }; };

/* Transcript and simulated playback */

const scrollTranscript = () => { $('transcript').scrollTop = $('transcript').scrollHeight; };

function addLine(who, text) {
  const line = add($('transcript'), 'li', who, text);
  scrollTranscript();
  return line;
}

function playReply(text) {
  const reply = { words: text.split(' '), spans: [], spoken: 0, startedAt: null, done: false, line: null };
  speech = reply;
  reply.timer = setTimeout(() => {
    showReply(reply);
    nextWord(reply);
  }, Math.max(0, callerUntil - performance.now()));
}

function showReply(reply) {
  reply.startedAt = performance.now();
  reply.line = addLine('agent', '');
  reply.spans = reply.words.map((word) => add(reply.line, 'span', 'ahead', `${word} `));
  scrollTranscript();
}

function nextWord(reply) {
  if (reply.spoken === reply.words.length) {
    reply.done = true;
    return showStatus();
  }
  const word = reply.words[reply.spoken];
  reply.spans[reply.spoken].className = '';
  reply.spoken += 1;
  voice('agent', word);
  showStatus();
  reply.timer = setTimeout(() => nextWord(reply), 165 + word.length * 22 + (/[.,?]$/.test(word) ? 190 : 0));
}

const strikeUnsaid = (reply) => {
  reply.spans.slice(reply.spoken).forEach((span) => { span.className = 'cut'; });
};

/** Sends the message ConversationRelay sends when a caller talks over playback. */
function interruptReply() {
  clearTimeout(speech.timer);
  speech.done = true;
  call.socket.send(JSON.stringify({
    type: 'interrupt',
    utteranceUntilInterrupt: speech.words.slice(0, speech.spoken).join(' '),
    durationUntilInterruptMs: speech.startedAt ? Math.round(performance.now() - speech.startedAt) : 0,
  }));
  if (!speech.line) return;
  strikeUnsaid(speech);
  add(speech.line, 'span', 'cut-note', 'Caller cut in here');
}

function callerSays(raw) {
  const text = raw.trim();
  // Waiting for the reply first means a yes can never overtake the readback it answers.
  if (!call?.startedAt || call.awaiting || !text) return false;
  if (speech && !speech.done) interruptReply();
  call.awaiting = true;
  call.socket.send(JSON.stringify({ type: 'prompt', voicePrompt: text, lang: 'en-US', last: true }));
  addLine('caller', text);

  const words = text.split(/\s+/);
  const pace = Math.min(190, 1700 / words.length);
  const speaker = call;
  callerUntil = performance.now() + words.length * pace + 180;
  words.forEach((word, i) => setTimeout(() => call === speaker && voice('caller', word), i * pace));
  showStatus();
  return true;
}

/* Call line */

function openLine({ reconnecting = false } = {}) {
  if (!reconnecting) {
    lastCall = { sessionId: `TEST-${crypto.randomUUID()}`, callSid: `TEST-${crypto.randomUUID()}`, from: $('caller').value };
    lastCode = null;
    $('transcript').replaceChildren();
  }
  const socket = new WebSocket(`ws://${location.host}/relay`);
  const opened = { socket, startedAt: null, awaiting: true };
  call = opened;

  socket.onopen = () => {
    if (call !== opened) return;
    opened.startedAt = Date.now();
    socket.send(JSON.stringify({
      type: 'setup',
      ...lastCall,
      to: 'typed-test',
      direction: 'inbound',
      callType: 'TEST',
      customParameters: {},
      ...(reconnecting ? { connectionType: 'reconnect', reconnectAttempt: 1 } : { connectionType: 'initial' }),
    }));
    showLine();
    $('words').focus();
  };
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data);
    if (call !== opened || message.type !== 'text') return;
    opened.awaiting = false;
    playReply(message.token);
    showLine();
  };
  socket.onclose = ({ reason }) => {
    if (call !== opened) return;
    const refused = reason === 'Caller not registered';
    closeLine(refused ? 'Slotline hung up: this number has no upcoming booking.' : `The line dropped${reason ? ` (${reason})` : ''}.`, { finish: refused });
  };
  showLine();
}

function closeLine(note, { finish = false } = {}) {
  const { socket } = call;
  if (speech) {
    clearTimeout(speech.timer);
    if (finish) {
      if (!speech.line) showReply(speech);
      speech.spans.forEach((span) => { span.className = ''; });
    } else {
      strikeUnsaid(speech);
    }
  }
  call = null;
  speech = null;
  callerUntil = 0;
  sound.level = 0;
  socket.close();
  addLine('system', note);
  showLine();
}

function showLine() {
  const line = $('line');
  line.textContent = call ? 'Hang up' : 'Start call';
  line.classList.toggle('open', Boolean(call));
  line.disabled = !snapshot;
  $('reconnect').hidden = Boolean(call) || !lastCall;
  $('caller').disabled = Boolean(call);
  const talking = Boolean(call?.startedAt);
  $('words').disabled = !talking;
  $('send').disabled = !talking;
  showStatus();
  showSession();
}

function showStatus() {
  let text = 'Listening';
  if (!call) text = 'Line closed';
  else if (call.startedAt === null) text = 'Connecting';
  else if (performance.now() < callerUntil) text = 'Caller speaking';
  else if (speech && !speech.done) text = 'Slotline speaking. Say something to cut in.';
  if ($('status').textContent !== text) $('status').textContent = text;
}

/* Server state */

const STEPS = {
  identify: 'Needs a booking code',
  choose: 'Needs a day and time',
  offer: 'Needs a choice of time',
  confirm: 'Needs a clear yes or no',
  done: 'Request finished',
};

const upcoming = () => snapshot.bookings.filter((entry) => entry.status === 'active' && entry.start > snapshot.now);
const currentSession = () => (call && snapshot?.sessions.find((session) => session.id === lastCall.sessionId)) || null;

function phrasesFor(session) {
  if (!session) return [];
  const code = upcoming().find((entry) => entry.phone === lastCall.from)?.code;
  const own = snapshot.bookings.find((entry) => entry.code === session.code)?.start;
  const free = openSlots.filter((slot) => slot !== own && slot !== session.preview?.toSlot).map(slotName);
  const choices = session.offers?.map(slotName) ?? free;
  const move = choices.slice(0, 2).map((name) => `Move it to ${name}`);
  if (session.state === 'confirm') {
    if (session.preview.kind === 'cancel') return ['Yes, cancel it', 'No, keep it', 'Maybe'];
    return ['Yes, confirm', free[0] && `Actually, make it ${free[0]}`, 'No, keep the old time', 'Okay, I guess'];
  }
  return {
    identify: [code && `My code is ${code}`, code && busySlot && `It's ${code}. Can I move to ${slotName(busySlot)}?`],
    choose: [...move, 'Cancel my booking'],
    offer: [...move, 'Never mind, keep it'],
    done: [...move, 'Cancel my booking', 'Thanks, goodbye'],
  }[session.state];
}

function showSession() {
  const session = currentSession();
  $('step').textContent = session ? STEPS[session.state] : '';

  const phrases = phrasesFor(session).filter(Boolean);
  const key = phrases.join('|');
  if ($('phrases').dataset.key !== key) {
    $('phrases').dataset.key = key;
    $('phrases').replaceChildren();
    for (const phrase of phrases) {
      const button = add($('phrases'), 'button', '', phrase);
      button.type = 'button';
      button.onclick = () => callerSays(phrase);
    }
  }

  if (!snapshot) return;
  if (session?.code) lastCode = session.code;
  const booking = lastCode && snapshot.bookings.find((entry) => entry.code === lastCode);
  $('result-title').textContent = booking ? `${booking.code}, ${booking.name}` : 'Booking on this call';
  $('before').textContent = booking?.previousStart ? slotName(booking.previousStart) : 'No change yet';
  const now = !booking ? 'Waiting for a code' : booking.status === 'cancelled' ? 'Cancelled' : slotName(booking.start);
  const previous = $('now').textContent;
  if (previous !== now) {
    $('now').textContent = now;
    $('now').classList.remove('changed');
    void $('now').offsetWidth; // restarts the animation
    $('now').classList.add('changed');
  }
  showProposal(session?.preview);
}

function showProposal(preview) {
  $('proposal').classList.toggle('pending', Boolean(preview));
  if (!preview) {
    $('proposal').textContent = 'No change is waiting for confirmation.';
    return;
  }
  const change = preview.kind === 'move' ? `move to ${slotName(preview.toSlot)}` : `cancel ${lastCode}`;
  $('proposal').textContent = preview.interrupted
    ? `Proposed: ${change}. The readback was cut off, so a yes will not count yet.`
    : `Proposed: ${change}. Not saved until the caller says yes.`;
}

function showCallers() {
  const select = $('caller');
  const chosen = select.value;
  const phones = new Map();
  for (const { phone, name, code } of upcoming()) phones.set(phone, [...(phones.get(phone) ?? []), `${name} ${code}`]);
  const options = [...phones].map(([phone, names]) => [phone, `${phone}, ${names.join(', ')}`]);
  if (!phones.has(UNREGISTERED)) options.push([UNREGISTERED, `${UNREGISTERED}, not registered`]);
  select.replaceChildren();
  for (const [phone, label] of options) add(select, 'option', '', label).value = phone;
  if (options.some(([phone]) => phone === chosen)) select.value = chosen;
}

async function loadSuggestions() {
  const loaded = [];
  // Two weeks are enough to find a free time in almost any book.
  const today = dateOf(snapshot.now);
  for (const date of [today, addDays(today, 7)]) {
    const response = await fetch(`/api/week?date=${date}`).catch(() => null);
    if (response?.ok) loaded.push(...(await response.json()).flatMap((day) => day.slots));
  }
  openSlots = loaded.filter((slot) => slot.status === 'open').slice(0, 6).map((slot) => slot.start);
  const from = lastCall?.from ?? $('caller').value;
  const others = upcoming().filter((entry) => entry.phone !== from).map((entry) => entry.start);
  busySlot = loaded.find((slot) => slot.status === 'booked' && others.includes(slot.start))?.start ?? null;
  showSession();
}

export function showCall(next) {
  snapshot = next;
  if (!call) showCallers();
  showLine();
  loadSuggestions();
}

$('line').onclick = () => (call ? closeLine('You hung up. Saved changes stay in the book.') : openLine());
$('reconnect').onclick = () => openLine({ reconnecting: true });
$('say').onsubmit = (event) => {
  event.preventDefault();
  if (callerSays($('words').value)) $('words').value = '';
};

addEventListener('resize', sizeMeter);
setInterval(stepMeter, 50);
setInterval(() => {
  showStatus();
  if (!call?.startedAt) return;
  const seconds = Math.floor((Date.now() - call.startedAt) / 1000);
  $('timer').textContent = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}, 250);
