import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Dialogue } from '../src/dialogue.js';
import { CALLER, CODE, makeLedger, slot } from './fixture.js';

function alternatives() {
  const ledger = makeLedger();
  const line = new Dialogue(ledger, { caller: CALLER });
  assert.match(line.hear('K4207, can I move to Wednesday at three PM?'), /4 PM or 5 PM/);
  return { line, start: () => ledger.find(CODE).start };
}

test('the desk receives exactly the alternatives the line offered', () => {
  const { line } = alternatives();
  assert.deepEqual(line.view().offers, [slot('wed-16'), slot('wed-17')]);
});

for (const [utterance, time] of [
  ['Give me the earliest opening, please.', 'wed-16'],
  ['I can only make the latest one.', 'wed-17'],
  ['The soonest one would be good.', 'wed-16'],
  ['I will take the second one.', 'wed-17'],
  ['Give me the last one.', 'wed-17'],
  ['The last time slot, please.', 'wed-17'],
  ['As late as possible.', 'wed-17'],
  ['Can you give me the first one?', 'wed-16'],
]) {
  test('a preference needs a separate confirmation: ' + utterance, () => {
    const { line, start } = alternatives();
    assert.match(line.hear(utterance), /Shall I move it/);
    assert.equal(line.view().preview?.toSlot, slot(time));
    assert.equal(start(), slot('tue-14'));
    line.interrupt();
    assert.match(line.hear('Yes'), /cut in/);
    assert.equal(start(), slot('tue-14'));
    line.hear('Yes');
    assert.equal(start(), slot(time));
  });
}

for (const utterance of [
  'The last one won’t work for me.',
  'First or second?',
  'Maybe the later one.',
  'I have a meeting.',
  'One second, please.',
  'Give me one second.',
  'Last time.',
  'I will be late.',
  'Do you prefer the first one?',
]) {
  test('an unclear preference cannot create a proposal: ' + utterance, () => {
    const { line, start } = alternatives();
    line.hear(utterance);
    assert.equal(line.view().preview, null);
    line.hear('Yes');
    assert.equal(start(), slot('tue-14'));
  });
}
