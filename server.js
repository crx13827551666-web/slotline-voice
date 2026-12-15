import { fileURLToPath } from 'node:url';
import { createApp } from './src/app.js';
import { Ledger } from './src/ledger.js';
import { FileStore, MemoryStore } from './src/store.js';

const HOST = '127.0.0.1';
const PORT = 8650;

const publicHost = process.env.PUBLIC_HOST;
const authToken = process.env.TWILIO_AUTH_TOKEN;
const dataDir = process.env.SLOTLINE_DATA_DIR;
const deskPort = process.env.SLOTLINE_DESK_PORT;
const live = Boolean(publicHost);
const judging = process.argv.includes('--judging');

function stop(message) {
  console.error(message);
  process.exit(1);
}

if (Boolean(publicHost) !== Boolean(authToken)) {
  stop('Live mode needs both PUBLIC_HOST and TWILIO_AUTH_TOKEN. Unset both to run locally.');
}
if (live && !/^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(publicHost)) {
  stop('PUBLIC_HOST must be a bare hostname such as line.example.com, without https:// or a path.');
}
if (judging && (!live || dataDir || deskPort)) {
  stop('The judging line requires signed phone access with no SLOTLINE_DATA_DIR or SLOTLINE_DESK_PORT.');
}
if (live && !judging && !dataDir) stop('Live mode needs SLOTLINE_DATA_DIR, so confirmed changes survive a restart.');
if (deskPort && !live) stop('SLOTLINE_DESK_PORT is for live mode. Locally the desk is already on the main port.');
if (deskPort && !(/^\d+$/.test(deskPort) && deskPort >= 1024 && deskPort <= 65535 && Number(deskPort) !== PORT)) {
  stop(`SLOTLINE_DESK_PORT must be a port from 1024 to 65535 other than ${PORT}.`);
}

let app;
try {
  const store = dataDir
    ? new FileStore(dataDir, { outside: fileURLToPath(new URL('.', import.meta.url)) })
    : new MemoryStore();
  try {
    app = createApp({ publicHost, authToken, ledger: new Ledger({ store }), judging });
  } catch (error) {
    store.close();
    throw error;
  }
} catch (error) {
  stop(error.message);
}

function listen(listener, port, message) {
  listener.on('error', (error) => {
    app.ledger.close();
    stop(error.code === 'EADDRINUSE' ? `Port ${port} is in use. Stop the other process and try again.` : error);
  });
  listener.listen(port, HOST, () => console.log(message));
}

if (live) {
  listen(app.server, PORT, `Slotline phone line: http://${HOST}:${PORT} (signed Twilio requests and health checks only)`);
  if (deskPort) listen(app.desk, Number(deskPort), `Private desk: http://${HOST}:${deskPort} (never put a tunnel in front of this port)`);
} else {
  listen(app.server, PORT, `Slotline desk: http://${HOST}:${PORT} (typed test calls only, no phone calls are made)`);
}
if (judging) console.log('Judging line only. Each signed call uses a separate fictional appointment.');
else console.log(dataDir ? 'Bookings are saved to SLOTLINE_DATA_DIR.' : 'Bookings are kept in memory and lost on exit. Set SLOTLINE_DATA_DIR to keep them.');

let closing = false;
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, async () => {
    if (closing) return;
    closing = true;
    await app.close();
    process.exit(0);
  });
}
