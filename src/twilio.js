// Everything specific to Twilio: request signatures, TwiML, call tickets and ConversationRelay messages.

import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { Dialogue } from './dialogue.js';

const MINUTE = 60 * 1000;
export const CALL_LIMITS = { setupMs: 10 * 1000, idleMs: 5 * MINUTE, callMs: 15 * MINUTE, messagesPerMinute: 120 };
const MAX_SPOKEN = 500;

export const NOT_REGISTERED =
  'This line can only change upcoming appointments for the phone number they were booked with. Please contact the business directly. Goodbye.';

/** X-Twilio-Signature: base64 HMAC-SHA1 of the URL followed by the sorted form fields. */
export function isSignedByTwilio({ authToken, url, params = [], signature }) {
  if (typeof signature !== 'string') return false;
  const fields = [...params].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).flat().join('');
  const expected = createHmac('sha1', authToken).update(url + fields).digest();
  const received = Buffer.from(signature, 'base64');
  return received.length === expected.length && timingSafeEqual(received, expected);
}

const twiml = (...lines) => ['<?xml version="1.0" encoding="UTF-8"?>', '<Response>', ...lines, '</Response>'].join('\n');

/** Neither value needs XML escaping: the host is checked at startup and the ticket is hexadecimal. */
export const connectTwiml = (publicHost, ticket) => twiml(
  '  <Connect>',
  `    <ConversationRelay url="wss://${publicHost}/relay" language="en-US" interruptible="speech" dtmfDetection="true" applicationReconnect="true">`,
  `      <Parameter name="ticket" value="${ticket}" />`,
  '    </ConversationRelay>',
  '  </Connect>',
);

/** `sentence` must be plain text without XML characters. */
export const sayTwiml = (sentence) => twiml(`  <Say language="en-US">${sentence}</Say>`, '  <Hangup/>');

/**
 * The relay's signature covers only its URL, which is the same for every call. A ticket ties each
 * WebSocket to one signed /twiml request, including its choice of appointment book.
 */
export class Tickets {
  #issued = new Map();
  #now;

  constructor(now = Date.now) {
    this.#now = now;
  }

  issue({ callSid, context }) {
    for (const [ticket, entry] of this.#issued) if (entry.expires <= this.#now()) this.#issued.delete(ticket);
    const ticket = randomBytes(24).toString('hex');
    this.#issued.set(ticket, { callSid, context, expires: this.#now() + CALL_LIMITS.callMs });
    return ticket;
  }

  /** Stays valid for the same call until it expires, because a dropped WebSocket may reconnect. */
  contextFor(ticket, callSid) {
    const entry = this.#issued.get(ticket);
    return entry && entry.callSid === callSid && entry.expires > this.#now() ? entry.context : null;
  }
}

/**
 * Runs one ConversationRelay session. Typed tests and real calls both come through here.
 * `identify` resolves the caller, ledger and code guard, or returns null to refuse.
 * Only documented message types are sent, because Twilio rejects unknown ones.
 */
export function runCall(socket, { identify, onUpdate, onEnd, limits = CALL_LIMITS }) {
  let dialogue = null;
  let sessionId = '';
  let received = 0;

  const hangUp = (code, reason) => () => socket.close(code, reason);
  const callTimer = setTimeout(hangUp(1000, 'Call time limit'), limits.callMs);
  const rateTimer = setInterval(() => { received = 0; }, MINUTE);
  let idleTimer = setTimeout(hangUp(1008, 'No setup message'), limits.setupMs);

  const update = () => onUpdate({ id: sessionId, ...dialogue.view() });
  const say = (token) => {
    if (socket.readyState === socket.OPEN) {
      socket.send(JSON.stringify({ type: 'text', token, last: true, interruptible: true }));
    }
  };

  function handle(message) {
    if (!dialogue) {
      if (message.type !== 'setup') return socket.close(1008, 'Expected a setup message first');
      const context = identify(message);
      if (!context) return socket.close(1008, 'Unknown call');
      const { caller, ledger, guard } = context;
      if (!ledger.hasCaller(caller)) {
        say(NOT_REGISTERED);
        return socket.close(1000, 'Caller not registered');
      }
      dialogue = new Dialogue(ledger, { caller, guard });
      sessionId = String(message.sessionId ?? '').slice(0, 80);
      say(dialogue.open({ reconnected: message.connectionType === 'reconnect' }));
      return update();
    }

    if (message.type === 'interrupt') {
      dialogue.interrupt();
      return update();
    }
    // Partial transcripts arrive with last=false and must never drive a decision.
    if (message.type === 'prompt' && message.last === true && typeof message.voicePrompt === 'string') {
      // Heard as silence rather than shortened: cutting "yes ... no" in half would turn it into a yes.
      say(dialogue.hear(message.voicePrompt.length > MAX_SPOKEN ? '' : message.voicePrompt));
      return update();
    }
    if (message.type === 'dtmf') {
      const reply = dialogue.press(String(message.digit));
      if (reply) say(reply);
      return update();
    }
    if (message.type === 'error') return socket.close(1011, 'Relay error');
  }

  socket.on('error', () => socket.terminate());
  socket.on('close', () => {
    clearTimeout(callTimer);
    clearTimeout(idleTimer);
    clearInterval(rateTimer);
    onEnd();
  });
  socket.on('message', (data) => {
    if (socket.readyState !== socket.OPEN) return;
    received += 1;
    if (received > limits.messagesPerMinute) return socket.close(1008, 'Too many messages');
    const message = parse(data);
    if (!message) return socket.close(1007, 'Expected a JSON message');
    clearTimeout(idleTimer);
    idleTimer = setTimeout(hangUp(1000, 'No activity'), limits.idleMs);
    try {
      handle(message);
    } catch (error) {
      console.error('Call failed:', error);
      socket.close(1011, 'Server error');
    }
  });
}

function parse(data) {
  try {
    const message = JSON.parse(data.toString());
    return message && typeof message === 'object' ? message : null;
  } catch {
    return null;
  }
}
