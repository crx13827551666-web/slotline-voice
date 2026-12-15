import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { on, once } from 'node:events';
import { request } from 'node:http';
import { test } from 'node:test';
import WebSocket from 'ws';
import { createApp } from '../src/app.js';
import { CALL_LIMITS } from '../src/twilio.js';
import { CALLER, CODE, OTHER_CALLER, OTHER_CODE, SETTINGS, details, makeLedger, slot } from './fixture.js';

const LIVE = { publicHost: 'line.example.test', authToken: 'synthetic-test-token' };
const sign = (text) => createHmac('sha1', LIVE.authToken).update(text).digest('base64');
const RELAY_HEADERS = { 'x-twilio-signature': sign(`wss://${LIVE.publicHost}/relay`) };

async function listen(listener) {
  listener.listen(0, '127.0.0.1');
  await once(listener, 'listening');
  const host = `127.0.0.1:${listener.address().port}`;
  return { host, origin: `http://${host}` };
}

async function start(t, options) {
  const app = createApp({ ledger: makeLedger(), ...options });
  t.after(() => app.close());
  return { ...app, ...(await listen(app.server)), start: () => app.ledger.find(CODE).start };
}

async function connect(app, { setup = {}, ...options } = { origin: app.origin }) {
  const socket = new WebSocket(`ws://${app.host}/relay`, options);
  const incoming = on(socket, 'message');
  const next = async () => JSON.parse((await incoming.next()).value[0]);
  const send = (message) => socket.send(JSON.stringify(message));
  await once(socket, 'open');
  const closed = once(socket, 'close').then(([code, reason]) => ({ code, reason: reason.toString() }));
  send({ type: 'setup', sessionId: 'VX-test', callSid: 'CA-test', from: CALLER, ...setup });
  return { socket, send, next, closed };
}

async function dial(app, options) {
  const line = await connect(app, options);
  const greeting = await line.next();
  const say = async (voicePrompt) => {
    line.send({ type: 'prompt', voicePrompt, lang: 'en-US', last: true });
    return (await line.next()).token;
  };
  return { ...line, say, greeting };
}

async function http(app, method, path, { headers = {}, body = '' } = {}) {
  const req = request(`${app.origin}${path}`, { method, headers });
  req.end(body);
  const [res] = await once(req, 'response');
  const chunks = [];
  for await (const chunk of res) chunks.push(chunk);
  return { status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString() };
}

async function change(app, path, body) {
  const response = await http(app, 'POST', path, { headers: { origin: app.origin }, body: JSON.stringify(body) });
  return { ...response, json: response.status === 200 ? JSON.parse(response.text) : null };
}

/** Posts an incoming-call webhook signed the way Twilio signs it. */
function ring(app, { callSid = 'CA123', from = CALLER } = {}) {
  const url = `https://${LIVE.publicHost}/twiml`;
  const signature = sign(`${url}CallSid${callSid}From${from}To+12025550100`);
  const body = new URLSearchParams({ To: '+12025550100', From: from, CallSid: callSid }).toString();
  return http(app, 'POST', '/twiml', { headers: { 'x-twilio-signature': signature }, body });
}
const ticketIn = (twiml) => twiml.match(/name="ticket" value="([0-9a-f]+)"/)?.[1];

test('a typed call moves the booking using only ConversationRelay messages', async (t) => {
  const app = await start(t);
  const call = await dial(app);
  assert.deepEqual(Object.keys(call.greeting).sort(), ['interruptible', 'last', 'token', 'type']);
  assert.equal(call.greeting.type, 'text');

  assert.match(await call.say('K4207, Wednesday at 3 PM'), /4 PM or 5 PM/);
  await call.say('4 PM');
  call.send({ type: 'interrupt', utteranceUntilInterrupt: "I'll move K4207", durationUntilInterruptMs: 460 });
  assert.match(await call.say('Yes'), /You cut in/);
  assert.equal(app.start(), slot('tue-14'));
  await call.say('Yes');
  assert.equal(app.start(), slot('wed-16'));
});

test('a partial or oversized transcript cannot confirm a change', async (t) => {
  const app = await start(t);
  const call = await dial(app);
  await call.say('K4207, Wednesday at 4 PM');
  call.send({ type: 'prompt', voicePrompt: 'Yes', lang: 'en-US', last: false });
  assert.match(await call.say('um'), /clear yes or no/);
  assert.match(await call.say(`${'yes '.repeat(200)}no`), /clear yes or no/);
  assert.equal(app.start(), slot('tue-14'));
});

test('keypad digits can give the code', async (t) => {
  const app = await start(t);
  const call = await dial(app);
  for (const digit of '4207') call.send({ type: 'dtmf', digit });
  assert.match((await call.next()).token, /booked for Tuesday/);
});

test('two calls share the ledger and the slower confirmation is rejected', async (t) => {
  const app = await start(t);
  const [first, second] = [await dial(app), await dial(app)];
  await first.say('K4207, Wednesday at 4 PM');
  await second.say('K4207, Wednesday at 5 PM');
  assert.match(await second.say('Yes'), /^Done/);
  assert.match(await first.say('Yes'), /changed while we were talking.*Wednesday, December 16 at 5 PM/);
  assert.equal(app.start(), slot('wed-17'));
});

test('hanging up drops the preview but keeps saved changes', async (t) => {
  const app = await start(t);
  const first = await dial(app);
  await first.say('K4207, Wednesday at 4 PM');
  first.socket.close();
  await first.closed;

  const options = { origin: app.origin, setup: { connectionType: 'reconnect', reconnectAttempt: 1 } };
  const second = await dial(app, options);
  assert.match(second.greeting.token, /back on the line/);
  assert.match(await second.say('Yes'), /booking code/);
  assert.equal(app.start(), slot('tue-14'));
  await second.say('K4207, Wednesday at 4 PM');
  await second.say('Yes');
  second.socket.close();
  await second.closed;

  const third = await dial(app, options);
  assert.match(await third.say('K4207'), /booked for Wednesday, December 16 at 4 PM/);
});

test('a typed call from an unregistered number is told so and ended', async (t) => {
  const app = await start(t);
  const call = await dial(app, { origin: app.origin, setup: { from: OTHER_CALLER } });
  assert.match(call.greeting.token, /only change upcoming appointments/);
  assert.equal((await call.closed).code, 1000);
});

test('calls are ended when they never set up, go quiet or flood the line', async (t) => {
  const quiet = await start(t, { limits: { ...CALL_LIMITS, idleMs: 40 } });
  assert.equal((await (await dial(quiet)).closed).reason, 'No activity');

  const mute = await start(t, { limits: { ...CALL_LIMITS, setupMs: 40 } });
  const socket = new WebSocket(`ws://${mute.host}/relay`, { origin: mute.origin });
  assert.equal((await once(socket, 'close'))[0], 1008);

  const flooded = await start(t, { limits: { ...CALL_LIMITS, messagesPerMinute: 3 } });
  const call = await dial(flooded);
  for (let i = 0; i < 3; i += 1) call.send({ type: 'interrupt' });
  assert.equal((await call.closed).reason, 'Too many messages');
});

test('the desk creates, edits, cancels and deletes bookings', async (t) => {
  const app = await start(t);
  const made = await change(app, '/api/bookings', { ...details, phone: '+1 (202) 555-0143', start: slot('wed-16') });
  assert.equal(made.status, 200);
  assert.equal(made.json.code, OTHER_CODE);
  assert.equal(made.json.phone, OTHER_CALLER);

  const edit = { ...details, name: 'New Name', start: slot('wed-17'), version: made.json.version };
  const edited = await change(app, `/api/bookings/${OTHER_CODE}/update`, edit);
  assert.equal(edited.json.name, 'New Name');
  assert.equal(edited.json.previousStart, slot('wed-16'));

  const again = await change(app, `/api/bookings/${OTHER_CODE}/update`, edit);
  assert.equal(again.status, 409);
  assert.match(again.text, /changed while you had it open/);

  const { version } = edited.json;
  assert.equal((await change(app, `/api/bookings/${OTHER_CODE}/delete`, { version })).status, 409);
  const cancelled = await change(app, `/api/bookings/${OTHER_CODE}/cancel`, { version });
  assert.equal(cancelled.json.status, 'cancelled');
  assert.equal((await change(app, `/api/bookings/${OTHER_CODE}/delete`, { version: cancelled.json.version })).status, 200);
  assert.equal(app.ledger.find(OTHER_CODE), null);
});

test('the desk refuses invalid input with a reason', async (t) => {
  const app = await start(t);
  const booking = { ...details, start: slot('wed-16') };
  const refused = async (path, body, status, reason) => {
    const response = await change(app, path, body);
    assert.equal(response.status, status);
    assert.match(response.text, reason);
  };
  await refused('/api/bookings', { ...booking, name: '  ' }, 400, /Customer name is required/);
  await refused('/api/bookings', { ...booking, phone: '555 0142' }, 400, /country code/);
  await refused('/api/bookings', { ...booking, start: slot('wed-15') }, 409, /not available/);
  await refused('/api/bookings', { ...booking, start: '2026-12-16T16:30' }, 409, /not available/);
  await refused('/api/bookings', [], 400, /JSON object/);
  await refused('/api/settings', { ...SETTINGS, closes: '12:00' }, 400, /Closing time/);
  await refused('/api/settings', { ...SETTINGS, timeZone: 'Mars/Base' }, 400, /Time zone/);
  assert.equal((await http(app, 'GET', '/api/week?date=2026-02-30')).status, 400);
  assert.equal(app.ledger.list().length, 1);
});

test('the event feed, week and times show ledger changes', async (t) => {
  const app = await start(t);
  const req = request(`${app.origin}/api/events`);
  req.on('error', () => {});
  req.end();
  const [res] = await once(req, 'response');
  res.on('error', () => {});
  const events = on(res, 'data');
  const next = async () => JSON.parse((await events.next()).value[0].toString().replace('data: ', ''));

  const first = await next();
  assert.equal(first.mode, 'local');
  assert.equal(first.storage, 'memory');
  assert.equal(first.bookings[0].start, slot('tue-14'));

  assert.equal((await change(app, '/api/closed', { start: slot('wed-16'), closed: true })).status, 200);
  assert.match((await next()).log[0].text, /Wednesday, December 16 at 4 PM closed/);

  const week = JSON.parse((await http(app, 'GET', '/api/week?date=2026-12-14')).text);
  const statusOf = (start) => week.flatMap((day) => day.slots).find((entry) => entry.start === start).status;
  assert.deepEqual(['tue-14', 'wed-16', 'wed-17'].map((name) => statusOf(slot(name))), ['booked', 'closed', 'open']);
  assert.deepEqual(JSON.parse((await http(app, 'GET', '/api/times?date=2026-12-16')).text), [slot('wed-17')]);
  req.destroy();
});

test('the desk refuses other sites, other hosts and forwarded requests', async (t) => {
  const app = await start(t);
  for (const path of ['/', '/web/desk.css', '/web/desk.js', '/web/call.js', '/web/calendar.js', '/healthz', '/readyz']) {
    assert.equal((await http(app, 'GET', path)).status, 200, path);
  }
  assert.equal((await http(app, 'GET', '/web/../server.js')).status, 404);
  assert.equal((await http(app, 'GET', '/', { headers: { host: 'evil.example' } })).status, 403);
  assert.equal((await http(app, 'GET', '/', { headers: { 'x-forwarded-for': '192.0.2.1' } })).status, 403);
  assert.equal((await http(app, 'POST', '/api/sample', { headers: { origin: 'https://evil.example' } })).status, 403);
  await assert.rejects(dial(app, { origin: 'https://evil.example' }), /403/);
  await assert.rejects(dial(app, {}), /403/);
  assert.equal((await http(app, 'POST', '/twiml')).status, 503);
});

test('live mode accepts signed Twilio requests only', async (t) => {
  const app = await start(t, LIVE);
  const accepted = await ring(app);
  assert.equal(accepted.status, 200);
  assert.match(accepted.text, /<ConversationRelay url="wss:\/\/line\.example\.test\/relay"/);

  const forged = (signature, body) => http(app, 'POST', '/twiml', { headers: { 'x-twilio-signature': signature }, body });
  const valid = sign(`https://${LIVE.publicHost}/twiml` + `CallSidCA123From${CALLER}`);
  assert.equal((await forged(valid, `CallSid=CA123&From=${encodeURIComponent(CALLER)}`)).status, 200);
  assert.equal((await forged(valid, `CallSid=CA123&From=${encodeURIComponent(OTHER_CALLER)}`)).status, 403);
  assert.equal((await forged('', '')).status, 403);
  await assert.rejects(dial(app), /403/);

  const setup = { callSid: 'CA123', customParameters: { ticket: ticketIn(accepted.text) } };
  const call = await dial(app, { headers: RELAY_HEADERS, setup });
  assert.match(await call.say('K4207'), /Tuesday, December 15 at 2 PM/);
});

test('live mode takes the caller number from the signed webhook, never from the socket', async (t) => {
  const app = await start(t, LIVE);
  app.ledger.create({ ...details, phone: OTHER_CALLER, start: slot('thu-15') });
  const ticket = ticketIn((await ring(app, { from: OTHER_CALLER })).text);
  const open = (setup) => connect(app, { headers: RELAY_HEADERS, setup: { callSid: 'CA123', from: CALLER, ...setup } });

  for (const setup of [{}, { customParameters: { ticket: 'guess' } }, { callSid: 'CA999', customParameters: { ticket } }]) {
    assert.equal((await (await open(setup)).closed).code, 1008);
  }

  const call = await dial(app, { headers: RELAY_HEADERS, setup: { callSid: 'CA123', from: CALLER, customParameters: { ticket } } });
  assert.match(await call.say(CODE), /can't find booking K4207/);
  assert.match(await call.say(OTHER_CODE), /booked for Thursday/);

  const reconnected = await dial(app, {
    headers: RELAY_HEADERS,
    setup: { callSid: 'CA123', connectionType: 'reconnect', customParameters: { ticket } },
  });
  assert.match(reconnected.greeting.token, /back on the line/);
  await call.closed;
});

test('an unregistered phone number is turned away before a relay is opened', async (t) => {
  const app = await start(t, LIVE);
  for (const from of [OTHER_CALLER, 'anonymous']) {
    const answer = await ring(app, { from });
    assert.equal(answer.status, 200);
    assert.match(answer.text, /<Say[^>]*>.*<\/Say>\s*<Hangup\/>/);
    assert.doesNotMatch(answer.text, /ConversationRelay/);
  }
});

test('judging line isolates bookings per signed call and retains confirmed moves on reconnect', async (t) => {
  const app = await start(t, { ...LIVE, judging: true, ledger: undefined });
  assert.equal((await http(app, 'GET', '/api/state')).status, 404);
  assert.equal((await http(app, 'POST', '/twiml', { body: 'CallSid=CA1' })).status, 403);
  const invite = async (callSid) => {
    const reply = await ring(app, { callSid, from: OTHER_CALLER });
    assert.match(reply.text, /ConversationRelay/);
    return { callSid, customParameters: { ticket: ticketIn(reply.text) } };
  };
  const first = await invite('CA1');
  assert.equal(app.desk, null);
  const second = await invite('CA2');
  const invalid = await connect(app, { headers: RELAY_HEADERS, setup: { ...first, callSid: 'CA2' } });
  assert.equal((await invalid.closed).code, 1008);
  const open = (setup) => dial(app, { headers: RELAY_HEADERS, setup });
  const a = await open(first);
  const b = await open(second);
  assert.match(a.greeting.token, /practice/i);
  for (const digit of '7315') a.send({ type: 'dtmf', digit });
  assert.match((await a.next()).token, /booked for .* at 2 PM/);
  assert.match(await a.say('Tomorrow at 3 PM'), /4 PM or 5 PM/);
  await a.say('4 PM');
  a.send({ type: 'interrupt' });
  assert.match(await a.say('Yes'), /You cut in/);
  assert.match(await a.say('Actually, make it 5 PM'), /5 PM/);
  assert.match(await a.say('Yes'), /moved from .* at 2 PM to .* at 5 PM/);
  assert.match(await b.say('K7315, tomorrow at 4 PM'), /4 PM/);
  const interrupted = await open({ ...second, connectionType: 'reconnect' });
  assert.match(await interrupted.say('Yes'), /booking code/);
  assert.match(await interrupted.say('K7315'), /booked for .* at 2 PM/);
  for (let attempt = 0; attempt < 5; attempt++) await interrupted.say('K1000');
  const blocked = await open({ ...second, connectionType: 'reconnect' });
  assert.match(await blocked.say('K7315'), /can't look up any more codes/);
  const again = await open({ ...first, connectionType: 'reconnect' });
  assert.match(await again.say('K7315'), /booked for .* at 5 PM/);
  assert.deepEqual(app.ledger.snapshot().bookings, []);
});

test('the live line exposes no desk, test or data route', async (t) => {
  const app = await start(t, LIVE);
  const before = app.ledger.snapshot();
  for (const path of ['/', '/index.html', '/web/desk.js', '/api/events', '/api/week?date=2026-12-14', '/api/times?date=2026-12-16']) {
    assert.equal((await http(app, 'GET', path)).status, 404, path);
  }
  for (const path of ['/api/bookings', `/api/bookings/${CODE}/cancel`, '/api/closed', '/api/settings', '/api/sample']) {
    assert.equal((await change(app, path, { start: slot('wed-16'), closed: true })).status, 404, path);
  }
  assert.deepEqual(app.ledger.snapshot(), before);
  assert.deepEqual(JSON.parse((await http(app, 'GET', '/healthz')).text), { status: 'ok' });
  assert.deepEqual(JSON.parse((await http(app, 'GET', '/readyz')).text), { ready: true });
});

test('the separate live desk manages bookings but has no test calls', async (t) => {
  const app = await start(t, LIVE);
  const desk = await listen(app.desk);
  assert.equal((await http(desk, 'GET', '/')).status, 200);
  assert.equal((await http(desk, 'GET', '/', { headers: { 'x-forwarded-for': '192.0.2.1' } })).status, 403);
  assert.equal((await change(desk, '/api/bookings', { ...details, start: slot('wed-16') })).status, 200);
  assert.equal((await change(desk, '/api/sample', {})).status, 404);
  await assert.rejects(connect(desk, { origin: desk.origin }));
});

test('a relay error ends the call before a following yes can commit a change', async (t) => {
  const app = await start(t);
  const call = await dial(app);
  assert.match(await call.say('K4207 Wednesday at 4 PM'), /Nothing changes/);
  call.send({ type: 'error', description: 'Synthetic test failure' });
  call.send({ type: 'prompt', last: true, voicePrompt: 'yes' });
  call.socket.close();
  await call.closed;
  assert.equal(app.start(), slot('tue-14'));
});
