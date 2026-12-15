// A small, fixed business for the tests. Today is Monday, December 14, 2026, 9 AM UTC.
// Names such as "wed-16" stand for Wednesday, December 16 at 4 PM.

import { Ledger } from '../src/ledger.js';

export const CODE = 'K4207';
export const CALLER = '+12025550142';
export const OTHER_CODE = 'K5310';
export const OTHER_CALLER = '+12025550143';
export const SETTINGS = {
  name: 'Fern Street Bikes', timeZone: 'UTC', openDays: ['tue', 'wed', 'thu'],
  opens: '13:00', closes: '18:00', slotMinutes: 60, horizonDays: 28,
};

const DATES = { tue: '2026-12-15', wed: '2026-12-16', thu: '2026-12-17' };
const CLOSED = ['tue-13', 'tue-16', 'wed-13', 'wed-14', 'wed-15', 'thu-14', 'thu-17'];

export const slot = (name) => `${DATES[name.slice(0, 3)]}T${name.slice(4)}:00`;
export const details = { name: 'Test Customer', phone: CALLER, service: 'Bike tune-up' };

/** One booking, K4207, on Tuesday at 2 PM. `clock.now` can be changed to move time along. */
export function makeLedger({ store, clock = {} } = {}) {
  clock.now ??= new Date('2026-12-14T09:00:00Z');
  const codes = [CODE, OTHER_CODE, 'K6001', 'K6002', 'K6003', 'K6004'];
  const ledger = new Ledger({ store, now: () => clock.now, makeCode: () => codes.shift() });
  ledger.saveSettings(SETTINGS);
  ledger.create({ ...details, start: slot('tue-14') });
  for (const name of CLOSED) ledger.setClosed(slot(name), true);
  return ledger;
}
