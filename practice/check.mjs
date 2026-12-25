import assert from 'node:assert/strict';
import test from 'node:test';
import { bundle } from './build.mjs';

const source = await bundle('session.js', 'esm');
const { Practice } = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));

function offered() {
  const run = new Practice();
  run.keypad();
  run.say('Tomorrow at three PM.');
  assert.equal(run.view().offers.length, 2);
  return run;
}

test('a revised proposal survives a premature yes without changing the booking', () => {
  const run = offered();
  run.say('Give me the earliest opening.');
  assert.equal(run.view().proposal, '4 PM');
  run.say('Actually, make it five PM.', true);
  assert.equal(run.view().proposal, '5 PM');
  assert.equal(run.turns.at(-1).early, false);
  run.say('Yes.', true);
  assert.equal(run.view().saved, '2 PM');
  assert.equal(run.view().proposal, '5 PM');
  assert.equal(run.turns.at(-1).early, true);
  run.say('Yes.');
  assert.equal(run.view().saved, '5 PM');
  assert.equal(run.view().proposal, null);
  run.connect();
  assert.equal(run.view().state, 'identify');
  run.say('K seven three one five.');
  assert.equal(run.view().saved, '5 PM');
  assert.equal(new Practice().view().saved, '2 PM');
});

test('an ambiguous remark and a refused offer both leave the booking alone', () => {
  const run = offered();
  run.say('Wait a second.');
  assert.equal(run.view().proposal, null);
  run.say('Give me the latest opening.');
  assert.equal(run.view().proposal, '5 PM');
  run.say('No.');
  assert.equal(run.view().saved, '2 PM');
  assert.equal(run.view().proposal, null);
});

test('a reconnect drops an unfinished proposal', () => {
  const run = offered();
  run.say(run.view().offers[0]);
  assert.equal(run.view().proposal, '4 PM');
  run.connect();
  run.keypad();
  run.say('Yes.');
  assert.equal(run.view().proposal, null);
  assert.equal(run.view().saved, '2 PM');
});

test('a staff closure beats a pending request', () => {
  const run = offered();
  run.say('Give me the earliest opening.');
  run.closeSlot();
  assert.equal(run.view().closeable, false);
  run.say('Yes.');
  assert.equal(run.view().saved, '2 PM');
  assert.equal(run.view().proposal, null);
  assert.equal(run.view().offers.length, 1);
  assert.match(run.turns.at(-1).reply, /just taken/);
});

test('cancellation also requires confirmation after an uninterrupted readback', () => {
  const run = new Practice();
  run.say('K7315');
  run.say('Cancel my booking.');
  run.say('Yes.', true);
  assert.equal(run.view().cancelled, false);
  run.say('No.');
  assert.equal(run.view().saved, '2 PM');
  run.say('Cancel my booking.');
  run.say('Yes.');
  assert.equal(run.view().cancelled, true);
  assert.equal(run.view().saved, 'Cancelled');
});
