'use strict';

// Run with Node 24+ in the Slotline project. The .test host is only used for
// signature inputs. HTTP and WebSocket traffic stays on the loopback listener.
const assert = require('node:assert/strict');
const { createHmac, randomBytes } = require('node:crypto');
const { once } = require('node:events');
const { request } = require('node:http');
const WebSocket = require('ws');
const { createApp } = require('./src/app.js');

const publicHost = 'line.example.test';
const authToken = randomBytes(32).toString('hex');
const signed = text => ({
  'x-twilio-signature': createHmac('sha1', authToken).update(text).digest('base64'),
});
const log = console.log;

async function invite(port, callSid, unsigned = false) {
  const From = '+12025550143', To = '+12025550100';
  const headers = unsigned ? {} : signed(`https://${publicHost}/twimlCallSid${callSid}From${From}To${To}`);
  const req = request({
    host: '127.0.0.1', port, path: '/twiml', method: 'POST', agent: false,
    headers: { ...headers, 'content-type': 'application/x-www-form-urlencoded' },
    signal: AbortSignal.timeout(5000),
  });
  req.end(new URLSearchParams({ To, From, CallSid: callSid }).toString());
  const [res] = await once(req, 'response');
  let xml = '';
  for await (const chunk of res) xml += chunk;
  assert.equal(res.statusCode, unsigned ? 403 : 200, 'Unexpected webhook response');
  if (unsigned) return;
  assert.ok(xml.includes(`<ConversationRelay url="wss://${publicHost}/relay"`), 'Missing relay URL');
  const ticket = xml.match(/name="ticket" value="([0-9a-f]+)"/)?.[1];
  assert.ok(ticket, 'Missing call ticket');
  return { callSid, customParameters: { ticket } };
}

async function connect(port, setup, reconnect = false) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/relay`, {
    agent: false, headers: signed(`wss://${publicHost}/relay`), handshakeTimeout: 5000,
  });
  await once(ws, 'open');
  const send = message => ws.send(JSON.stringify(message));
  async function reply(expected) {
    const [data] = await once(ws, 'message', { signal: AbortSignal.timeout(5000) });
    const message = JSON.parse(data);
    assert.equal(message.type, 'text');
    assert.equal(message.last, true);
    log('Slotline  ' + message.token);
    assert.match(message.token, expected);
  }
  send({ type: 'setup', sessionId: reconnect ? 'VX-rejoin' : 'VX-' + setup.callSid,
    ...setup, ...(reconnect && { connectionType: 'reconnect' }) });
  await reply(reconnect ? /back on the line/ : /Slotline practice/);
  return {
    async keypad(expected) {
      log('Keypad    7315');
      for (const digit of '7315') send({ type: 'dtmf', digit });
      await reply(expected);
    },
    async say(voicePrompt, expected, interrupt = false) {
      if (interrupt) send({ type: 'interrupt' });
      log('Caller    ' + (interrupt ? '[interrupt] ' : '') + voicePrompt);
      send({ type: 'prompt', voicePrompt, lang: 'en-US', last: true });
      await reply(expected);
    },
    async close() {
      ws.close();
      await once(ws, 'close', { signal: AbortSignal.timeout(5000) });
    },
  };
}

async function replay() {
  log('Slotline | Offline judging replay | Synthetic data | Times in UTC');
  log('Local HTTP and WebSocket only. No audio, speech recognition, phone call or Twilio connection.');
  log('Each reply shows the full text packet. [interrupt] marks a simulated interruption.\n');
  const app = createApp({ publicHost, authToken, judging: true });
  try {
    app.server.listen(0, '127.0.0.1');
    await once(app.server, 'listening');
    const { port } = app.server.address();
    await invite(port, 'CA1', true);
    const first = await invite(port, 'CA1');
    log('PASS      Unsigned webhook rejected (403). Signed webhook issued a call ticket (200).');

    log('\n1. Change a booking');
    const call = await connect(port, first);
    await call.keypad(/K7315 is booked for .* at 2 PM/);
    await call.say('Tomorrow at three PM.', /3 PM is full.*4 PM or 5 PM/);
    log('PASS      3 PM is closed. Both alternatives are available.');
    await call.say('The last one won’t work for me.', /4 PM or 5 PM.*Which would you like/);
    await call.say('Give me the earliest opening, please.', /move K7315 from .* at 2 PM to .* at 4 PM.*Shall I move it/);
    log('PASS      A rejected option did not create a proposal. Earliest selected 4 PM for readback.');
    await call.say('Actually, make it five PM.', /move K7315 from .* at 2 PM to .* at 5 PM.*Shall I move it/, true);
    await call.say('Yes.', /You cut in.*from .* at 2 PM to .* at 5 PM.*Shall I move it/, true);
    log('PASS      The early yes triggered another readback. The proposal now says 2 PM to 5 PM.');
    await call.say('Yes.', /Done. K7315 moved from .* at 2 PM to .* at 5 PM/);
    await call.close();

    log('\n2. Reconnect with the same ticket');
    const again = await connect(port, first, true);
    await again.keypad(/K7315 is booked for .* at 5 PM/);
    await again.close();
    log('PASS      The confirmed change survived reconnection.');

    log('\n3. Start a separate call with the same keypad code');
    const second = await connect(port, await invite(port, 'CA2'));
    await second.keypad(/K7315 is booked for .* at 2 PM/);
    await second.close();
    log('PASS      A separate call starts with its own 2 PM booking.');
  } finally {
    await app.close();
  }
  log('\nPASS      Offline replay complete. Local listener closed.');
}

replay().catch(error => {
  console.error('FAIL      ' + error.message);
  process.exitCode = 1;
});
