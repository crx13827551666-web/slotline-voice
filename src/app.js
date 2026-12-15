import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { WebSocketServer } from 'ws';
import { addDays, isDate, WEEKDAYS } from './calendar.js';
import { CodeGuard } from './dialogue.js';
import { Ledger } from './ledger.js';
import { CALL_LIMITS, NOT_REGISTERED, Tickets, connectTwiml, isSignedByTwilio, runCall, sayTwiml } from './twilio.js';

const BODY_LIMIT = 16 * 1024;
const MAX_CALLS = 20;
const ASSETS = {
  '/': ['../index.html', 'text/html; charset=utf-8'],
  '/web/desk.css': ['../web/desk.css', 'text/css; charset=utf-8'],
  '/web/desk.js': ['../web/desk.js', 'text/javascript; charset=utf-8'],
  '/web/call.js': ['../web/call.js', 'text/javascript; charset=utf-8'],
  '/web/calendar.js': ['./calendar.js', 'text/javascript; charset=utf-8'],
};
const PAGE_POLICY = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  'img-src data:',
  "connect-src 'self' ws://127.0.0.1:* ws://localhost:*",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ');

/**
 * Local mode (no `publicHost` and `authToken`): one server with the desk and typed test calls.
 *
 * Live mode (both set): `server` is the only part meant to face the internet. It answers signed
 * Twilio requests and health checks, and everything else is 404. The desk moves to the separate
 * `desk` server, which the caller may start on another loopback port or not at all.
 */
export function createApp({ publicHost, authToken, ledger = new Ledger(), limits = CALL_LIMITS, judging = false } = {}) {
  const live = Boolean(publicHost && authToken);
  if (judging && (!live || ledger.persistent)) throw new Error('Judging requires a signed line without persistent storage.');
  const sessions = new Map();
  const watchers = new Set();
  const tickets = new Tickets();
  const liveGuard = new CodeGuard();
  const ticketSockets = new Map();
  const relay = new WebSocketServer({ noServer: true, maxPayload: BODY_LIMIT });

  const snapshot = () => ({
    mode: live ? 'live' : 'local',
    storage: ledger.persistent ? 'disk' : 'memory',
    ...ledger.snapshot(),
    sessions: [...sessions.values()],
  });
  const broadcast = () => {
    if (!watchers.size) return;
    const event = `data: ${JSON.stringify(snapshot())}\n\n`;
    for (const watcher of watchers) watcher.write(event);
  };
  ledger.onChange = broadcast;

  const server = listenWith(lineRoute);
  const desk = live && !judging ? listenWith(deskRoute) : null;

  /* The line: everything Twilio or a health checker may reach. */

  async function lineRoute(req, res) {
    const target = `${req.method} ${pathOf(req)}`;
    if (target === 'GET /healthz') return replyJson(res, 200, { status: 'ok' });
    if (target === 'GET /readyz') {
      const ready = ledger.ready();
      return replyJson(res, ready ? 200 : 503, { ready });
    }
    if (target === 'POST /twiml') {
      if (!live) return reply(res, 503, 'Live mode is off. See "Connect a test number" in README.md.');
      return answerCall(req, res);
    }
    return live ? reply(res, 404, 'Not found') : deskRoute(req, res);
  }

  async function answerCall(req, res) {
    const params = new URLSearchParams(await readBody(req));
    const signed = isSignedByTwilio({
      authToken,
      url: `https://${publicHost}${req.url}`,
      params,
      signature: req.headers['x-twilio-signature'],
    });
    if (!signed) return reply(res, 403, 'Invalid Twilio signature');

    const [callSid, caller] = [params.get('CallSid'), params.get('From')];
    let answer;
    if (!callSid || (!judging && !ledger.hasCaller(caller))) answer = sayTwiml(NOT_REGISTERED);
    else if (relay.clients.size >= MAX_CALLS) answer = sayTwiml('All lines are busy. Please call again in a few minutes.');
    else {
      const context = judging ? practiceAppointment() : { caller, ledger, guard: liveGuard };
      answer = connectTwiml(publicHost, tickets.issue({ callSid, context }));
    }
    res.writeHead(200, { 'content-type': 'text/xml; charset=utf-8', 'cache-control': 'no-store' });
    res.end(answer);
  }

  server.on('upgrade', (req, socket, head) => {
    socket.on('error', () => socket.destroy());
    if (pathOf(req) !== '/relay') return refuse(socket, '404 Not Found');
    const allowed = live
      ? isSignedByTwilio({
          authToken,
          url: `wss://${publicHost}${req.url}`,
          signature: req.headers['x-twilio-signature'],
        })
      : isOwnPage(req);
    if (!allowed) return refuse(socket, '403 Forbidden');
    if (relay.clients.size >= MAX_CALLS) return refuse(socket, '503 Service Unavailable');

    relay.handleUpgrade(req, socket, head, (call) => {
      runCall(call, {
        limits,
        identify: live ? (setup) => identifyLive(call, setup) : (setup) => identifyTyped(setup, ledger),
        onUpdate: (view) => {
          sessions.set(call, view);
          broadcast();
        },
        onEnd: () => {
          for (const [ticket, owner] of ticketSockets) if (owner === call) ticketSockets.delete(ticket);
          if (sessions.delete(call)) broadcast();
        },
      });
    });
  });

  /** Only the signed webhook selects the caller and appointment book. */
  function identifyLive(call, setup) {
    const ticket = setup.customParameters?.ticket;
    const context = tickets.contextFor(ticket, setup.callSid);
    if (!context) return null;
    ticketSockets.get(ticket)?.terminate();
    ticketSockets.set(ticket, call);
    return context;
  }

  /* The desk: this computer only. */

  async function deskRoute(req, res) {
    if (!isLocal(req)) return reply(res, 403, 'The desk is only available on this computer');
    const path = pathOf(req);
    const query = new URLSearchParams(req.url.split('?')[1]);

    if (req.method === 'GET') {
      if (Object.hasOwn(ASSETS, path)) return sendAsset(res, ASSETS[path]);
      if (path === '/api/events') return watch(res);
      if (path === '/api/week') return replyJson(res, 200, ledger.week(dateFrom(query)));
      if (path === '/api/times') {
        return replyJson(res, 200, ledger.openOn(dateFrom(query), { except: query.get('except') ?? undefined }));
      }
      return reply(res, 404, 'Not found');
    }
    if (req.method !== 'POST') return reply(res, 405, 'Method not allowed');

    const change = changeFor(path);
    if (!change) return reply(res, 404, 'Not found');
    if (!isOwnPage(req)) return reply(res, 403, 'Use the desk page to make changes');
    return replyJson(res, 200, change(parseJson(await readBody(req))) ?? {});
  }

  function changeFor(path) {
    const [, code, action] = path.match(/^\/api\/bookings\/(K\d{4})\/(update|cancel|delete)$/) ?? [];
    if (action === 'update') return (input) => ledger.update(code, input);
    if (action === 'cancel') return (input) => ledger.cancelAtDesk(code, input);
    if (action === 'delete') return (input) => ledger.remove(code, input);
    if (path === '/api/bookings') return (input) => ledger.create(input);
    if (path === '/api/closed') return (input) => ledger.setClosed(input.start, input.closed);
    if (path === '/api/settings') return (input) => ledger.saveSettings(input);
    if (path === '/api/sample' && !live) return () => ledger.addSample();
    return null;
  }

  function watch(res) {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
    res.write(`data: ${JSON.stringify(snapshot())}\n\n`);
    watchers.add(res);
    res.on('close', () => watchers.delete(res));
  }

  return {
    server,
    desk,
    ledger,
    async close() {
      for (const call of relay.clients) call.terminate();
      await Promise.all([server, desk].filter((listener) => listener?.listening).map((listener) => {
        const closed = new Promise((resolve) => listener.close(resolve));
        listener.closeAllConnections();
        return closed;
      }));
      ledger.close();
    },
  };
}

function listenWith(route) {
  const listener = createServer(async (req, res) => {
    res.setHeader('x-content-type-options', 'nosniff');
    try {
      await route(req, res);
    } catch (error) {
      const status = error.status ?? 500;
      if (status === 500) console.error(error);
      if (!res.headersSent) reply(res, status, status === 500 ? 'The server could not save or load that. Nothing was changed.' : error.message);
    }
  });
  listener.requestTimeout = 15 * 1000;
  listener.headersTimeout = 10 * 1000;
  return listener;
}

// Checking Host blocks DNS rebinding; rejecting forwarded requests keeps tunnel traffic off the desk.
function isLocal({ headers, socket }) {
  const forwarded = headers.forwarded || headers['x-forwarded-for'] || headers['x-forwarded-host'];
  return !forwarded && [`127.0.0.1:${socket.localPort}`, `localhost:${socket.localPort}`].includes(headers.host);
}
const isOwnPage = (req) => isLocal(req) && req.headers.origin === `http://${req.headers.host}`;

/** Typed tests come from the desk on this computer, which may say who is calling. */
function identifyTyped(setup, ledger) {
  if (typeof setup.from !== 'string' || !setup.from) return null;
  return { caller: setup.from, ledger, guard: new CodeGuard() };
}

function practiceAppointment() {
  const caller = '+12025550142';
  // Keep "tomorrow" fixed across a reconnect at midnight.
  const now = new Date();
  const ledger = new Ledger({ now: () => now, makeCode: () => 'K7315' });
  ledger.saveSettings({
    name: 'Slotline practice', timeZone: 'UTC', openDays: WEEKDAYS,
    opens: '14:00', closes: '18:00', slotMinutes: 60, horizonDays: 7,
  });
  const tomorrow = addDays(ledger.today(), 1);
  ledger.create({ name: 'Sample rider', service: 'Tune-up', phone: caller, start: `${tomorrow}T14:00` });
  ledger.setClosed(`${tomorrow}T15:00`, true);
  return { caller, ledger, guard: new CodeGuard() };
}

const pathOf = (req) => req.url.split('?')[0];

function dateFrom(query) {
  const date = query.get('date');
  if (!isDate(date)) throw Object.assign(new Error('Expected a date such as 2026-12-16'), { status: 400 });
  return date;
}

async function sendAsset(res, [file, type]) {
  const content = await readFile(new URL(file, import.meta.url));
  res.writeHead(200, {
    'content-type': type,
    'cache-control': 'no-store',
    'content-security-policy': PAGE_POLICY,
    'referrer-policy': 'no-referrer',
  });
  res.end(content);
}

function reply(res, status, text = '') {
  res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
  res.end(text);
}

function replyJson(res, status, value) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(value));
}

function refuse(socket, status) {
  socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
}

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > BODY_LIMIT) throw Object.assign(new Error('Request body is too large'), { status: 413 });
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function parseJson(body) {
  try {
    const value = JSON.parse(body);
    if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  } catch {}
  throw Object.assign(new Error('Expected a JSON object'), { status: 400 });
}
