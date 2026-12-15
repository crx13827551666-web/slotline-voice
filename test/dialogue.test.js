import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CodeGuard, Dialogue } from '../src/dialogue.js';
import { CALLER, CODE, OTHER_CALLER, OTHER_CODE, SETTINGS, details, makeLedger, slot } from './fixture.js';

function call(ledger = makeLedger(), options = {}) {
  const dialogue = new Dialogue(ledger, { caller: CALLER, ...options });
  const say = (...lines) => lines.map((line) => dialogue.hear(line)).at(-1);
  return { ledger, dialogue, say, start: () => ledger.find(CODE).start };
}

/** A call that has just heard the full readback for Wednesday at 4 PM. */
function atPreview(ledger) {
  const line = call(ledger);
  line.say("It's K4207. Can I move to Wednesday at 3 PM?", '4 PM works');
  assert.deepEqual(line.dialogue.view(), {
    state: 'confirm',
    code: CODE,
    preview: { kind: 'move', toSlot: slot('wed-16'), interrupted: false },
  });
  return line;
}

test('a full slot leads to 4 or 5 PM, and cutting in switches the preview to 5', () => {
  const { ledger, dialogue, say, start } = call();

  assert.match(say("It's K4207. Can I move to Wednesday at 3 PM?"), /3 PM is full.*4 PM or 5 PM/);
  assert.match(say('4 PM works'), /from Tuesday, December 15 at 2 PM to Wednesday, December 16 at 4 PM/);
  dialogue.interrupt();
  assert.match(say('Actually, make it 5 PM'), /from Tuesday, December 15 at 2 PM to Wednesday, December 16 at 5 PM/);
  assert.equal(start(), slot('tue-14'));

  assert.match(say('Yes, confirm'), /^Done\. K4207 moved from Tuesday, December 15 at 2 PM to Wednesday, December 16 at 5 PM/);
  assert.equal(start(), slot('wed-17'));
  assert.equal(ledger.find(CODE).previousStart, slot('tue-14'));
  assert.ok(ledger.isOpen(slot('tue-14')));
});

test('a yes after a cut-off readback only repeats the readback', () => {
  const { dialogue, say, start } = atPreview();
  dialogue.interrupt();

  assert.match(say('Yes'), /You cut in.*Wednesday, December 16 at 4 PM/);
  assert.equal(start(), slot('tue-14'));

  say('Yes');
  assert.equal(start(), slot('wed-16'));
});

for (const line of ['Okay, I guess', 'sure', 'maybe yes', 'uh huh', 'yes?', 'Is that correct?', 'yes but', '4 PM', 'hold on', '']) {
  test(`"${line}" does not count as confirmation`, () => {
    const { dialogue, say, start } = atPreview();
    assert.match(say(line), /I need a clear yes or no/);
    assert.equal(start(), slot('tue-14'));
    assert.equal(dialogue.view().state, 'confirm');
  });
}

for (const line of ['No', 'yeah, no', "Don't", 'No, keep the old time', 'No, keep Tuesday', 'Never mind']) {
  test(`"${line}" drops the preview, so a later yes does nothing`, () => {
    const { dialogue, say, start } = atPreview();
    assert.match(say(line), /nothing has changed/);
    assert.equal(dialogue.view().preview, null);
    say('Yes');
    assert.equal(start(), slot('tue-14'));
  });
}

for (const line of [
  'yes', 'Yep.', 'Yes please', 'Yes, go ahead and move it', 'Yes, Wednesday at 4 PM', 'Yes, K4207 to four p.m.',
  'Yes, Wednesday the 16th at 4 PM',
]) {
  test(`"${line}" confirms the previewed slot`, () => {
    const { say, start } = atPreview();
    say(line);
    assert.equal(start(), slot('wed-16'));
  });
}

for (const [line, name] of [['Yes, but 5 PM', 'wed-17'], ['No, 5 instead of 4', 'wed-17'], ['Yes, Thursday at 1', 'thu-13']]) {
  test(`"${line}" is a new request that needs its own confirmation`, () => {
    const { dialogue, say, start } = atPreview();
    say(line);
    assert.equal(start(), slot('tue-14'));
    assert.equal(dialogue.view().preview.toSlot, slot(name));
  });
}

test('a yes that names another day never confirms the previewed day', () => {
  const { say, start } = atPreview();
  assert.match(say('Yes, Thursday'), /Thursday, December 17 at 1 PM or 3 PM or 4 PM/);
  assert.equal(start(), slot('tue-14'));
});

test('a preview is rejected when another desk takes the slot first', () => {
  const { ledger, say, start } = atPreview();
  ledger.setClosed(slot('wed-16'), true);

  assert.match(say('Yes'), /was just taken.*Wednesday, December 16 at 5 PM\. Would you like that one/);
  assert.equal(start(), slot('tue-14'));

  assert.match(say('Yes'), /Shall I move it/);
  assert.equal(start(), slot('tue-14'));
  say('Yes');
  assert.equal(start(), slot('wed-17'));
});

test('a preview from before a desk edit is stale', () => {
  const { ledger, say, start } = atPreview();
  const { version } = ledger.find(CODE);
  ledger.update(CODE, { ...details, service: 'Full service', start: slot('tue-14'), version });
  assert.match(say('Yes'), /changed while we were talking/);
  assert.equal(start(), slot('tue-14'));
});

test('cancelling needs its own confirmation and frees the slot', () => {
  const { ledger, say } = call();
  assert.match(say('K4207', 'Cancel my booking'), /can't undo/);
  say('Maybe');
  assert.equal(ledger.find(CODE).status, 'active');

  say('Yes, cancel it');
  assert.equal(ledger.find(CODE).status, 'cancelled');
  assert.ok(ledger.isOpen(slot('tue-14')));
  assert.match(say('Wednesday at 4 PM'), /can't reinstate/);
});

test('a bare "cancel" during a move asks what to cancel', () => {
  const { ledger, dialogue, say, start } = atPreview();
  assert.match(say('Cancel'), /cancel the whole booking\?/);
  assert.equal(dialogue.view().preview, null);
  say('Yes');
  assert.equal(ledger.find(CODE).status, 'active');
  assert.equal(start(), slot('tue-14'));
});

test('the code can come after the request, in words or on the keypad', () => {
  const spoken = call();
  assert.match(spoken.say('Can I move to Wednesday at three?'), /booking code/);
  assert.match(spoken.say('kay forty-two oh seven'), /Wednesday, December 16 at 3 PM is full/);

  assert.match(call().say('4207'), /booked for Tuesday/);
  assert.match(call().say('K42'), /K and four digits/);

  const { dialogue } = call();
  assert.deepEqual([...'420'].map((digit) => dialogue.press(digit)), [null, null, null]);
  assert.match(dialogue.press('7'), /booked for Tuesday/);
});

test('an unknown code gives no access to the booking', () => {
  const { say } = call();
  assert.match(say('K4243, Wednesday at 4 PM'), /can't find booking K4243/);
  assert.match(say('Yes'), /booking code/);
});

test("another customer's code sounds exactly like a code that does not exist", () => {
  const ledger = makeLedger();
  ledger.create({ ...details, phone: OTHER_CALLER, start: slot('thu-15') });
  const { say } = call(ledger);
  const other = say(OTHER_CODE);
  const missing = say('K9999');
  assert.equal(other.replace(OTHER_CODE, ''), missing.replace('K9999', ''));
  assert.doesNotMatch(other, /Thursday/);
});

test('five wrong codes lock the number, even on a new call with the right code', () => {
  const clock = { at: 0 };
  const guard = new CodeGuard({ now: () => clock.at });
  const ledger = makeLedger();
  call(ledger, { guard }).say('K1001', 'K1002', 'K1003', 'K1004', 'K1005');
  assert.match(call(ledger, { guard }).say(CODE), /can't look up any more codes/);
  clock.at += 60 * 60 * 1000;
  assert.match(call(ledger, { guard }).say(CODE), /booked for Tuesday/);
});

test('one caller can work on several bookings, and naming another drops the preview', () => {
  const ledger = makeLedger();
  ledger.create({ ...details, start: slot('thu-15') });
  const { dialogue, say, start } = atPreview(ledger);
  assert.match(say(`Actually ${OTHER_CODE}`), /K5310 is booked for Thursday, December 17 at 3 PM/);
  assert.equal(dialogue.view().preview, null);
  say('Thursday at 4 PM', 'Yes');
  assert.equal(ledger.find(OTHER_CODE).start, slot('thu-16'));
  assert.equal(start(), slot('tue-14'));
});

test('a booking whose time has come cannot be changed by phone', () => {
  const clock = {};
  const ledger = makeLedger({ clock });
  const { say, start } = atPreview(ledger);
  clock.now = new Date('2026-12-15T14:00:00Z');
  assert.match(say('Yes'), /can't change it/);
  assert.equal(start(), slot('tue-14'));
});

test('a failed save is reported and changes nothing', (t) => {
  t.mock.method(console, 'error', () => {});
  let broken = false;
  const store = {
    persistent: true, load: () => undefined, ready: () => true, close() {},
    save() { if (broken) throw new Error('disk full'); },
  };
  const { say, start } = atPreview(makeLedger({ store }));
  broken = true;
  assert.match(say('Yes'), /couldn't save that, so nothing has changed/);
  assert.equal(start(), slot('tue-14'));
});

function asked(ledger, ...lines) {
  const line = call(ledger);
  const reply = line.say('K4207', ...lines);
  return line.dialogue.view().preview?.toSlot ?? reply;
}

test('times are read in context', () => {
  const ask = (...lines) => asked(makeLedger(), ...lines);
  assert.equal(ask('Move my Tuesday 2 PM to Wednesday at 4 PM'), slot('wed-16'));
  assert.equal(ask('4 PM on Thursday'), slot('thu-16'));
  assert.equal(ask('Wednesday at 4, no, 5'), slot('wed-17'));
  assert.equal(ask('Wednesday', 'the later one'), slot('wed-17'));
  assert.equal(ask('3 PM', 'Thursday'), slot('thu-15'));
  assert.match(ask('Wednesday at 4 or 5'), /just one/);
  assert.match(ask('Wednesday at 4:30'), /on the hour/);
  assert.match(ask('Wednesday at 9 AM'), /between 1 PM and 5 PM/);
  assert.match(ask('Friday at 3 PM'), /Tuesday, Wednesday or Thursday/);
});

test('calendar dates are understood and checked', () => {
  const ask = (...lines) => asked(makeLedger(), ...lines);
  assert.equal(ask('Wednesday, December 16th at 4 PM'), slot('wed-16'));
  assert.equal(ask('the 17th at 3'), slot('thu-15'));
  assert.equal(ask('next Wednesday at 3 PM'), '2026-12-23T15:00');
  assert.equal(ask('January 5 at 2 PM'), '2027-01-05T14:00');
  assert.equal(ask('tomorrow at 3 PM'), slot('tue-15'));
  assert.match(ask('Tuesday, December 16 at 4 PM'), /That date is Wednesday, December 16/);
  assert.match(ask('February 30 at 2 PM'), /can't find that date/);
  assert.match(ask('January 20 at 2 PM'), /only book up to Monday, January 11/);
});

test('other opening hours and lengths change what an hour means', () => {
  const ledger = makeLedger();
  ledger.saveSettings({ ...SETTINGS, opens: '08:00', closes: '18:00', slotMinutes: 30 });
  assert.equal(asked(ledger, 'Wednesday at 9:30'), '2026-12-16T09:30');
  assert.equal(asked(ledger, 'Wednesday at four thirty'), '2026-12-16T16:30');
  assert.equal(asked(ledger, 'Wednesday at noon'), '2026-12-16T12:00');
  assert.match(asked(ledger, 'Wednesday at 9:15'), /every 30 minutes, from 8 AM to 5:30 PM/);
  assert.match(asked(ledger, 'Wednesday'), /8 AM or 8:30 AM or 9 AM or 9:30 AM, and later times too/);
});

test('a reversed or conflicting time range cannot authorize the pending change', () => {
  for (const text of ['Yes, move it from Wednesday at 4 PM to Tuesday at 2 PM',
                       'yes, Wednesday or Tuesday at four', 'yes move it from Wednesday 4 PM']) {
    const { say, start } = atPreview();
    say(text);
    assert.equal(start(), slot('tue-14'), text);
  }
});

test('an explicit this Wednesday corrects next Wednesday and needs another confirmation', () => {
  const { say, start } = call();
  assert.match(say('K4207 move to next Wednesday at 4 PM'), /December 23/);
  const correction = say('yes this Wednesday at 4 PM');
  assert.equal(start(), slot('tue-14'));
  assert.match(correction, /December 16 at 4 PM/);
  say('yes');
  assert.equal(start(), slot('wed-16'));
});

test('a change of schedule invalidates a pending move or cancellation', () => {
  for (const change of [{ slotMinutes: 30 }, { timeZone: 'America/New_York' }]) {
    const { say, start, ledger } = atPreview();
    const { version } = ledger.find(CODE);
    ledger.saveSettings({ ...SETTINGS, ...change });
    say('yes');
    assert.equal(start(), slot('tue-14'));
    assert.deepEqual(ledger.cancel({code: CODE, expectedVersion: version}), {ok: false, reason: 'stale'});
    assert.equal(ledger.find(CODE).status, 'active');
  }
});
