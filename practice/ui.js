import { Practice } from './session.js';

const el = id => document.getElementById(id);
const text = (id, value) => { el(id).textContent = value; };
const labels = { identify: 'Booking code', choose: 'Request', offer: 'Alternatives', confirm: 'Readback', done: 'Result' };
let run;

function action(label, step) {
  const button = document.createElement('button');
  button.textContent = label;
  if (!el('actions').children.length) button.className = 'primary';
  button.addEventListener('click', () => { step(); paint(true); });
  el('actions').append(button);
}

function choices(v, last) {
  el('actions').replaceChildren();
  const say = (label, words, early = false) => action(label, () => run.say(words, early));
  if (v.cancelled) {
    action('Start over', reset);
  } else if (v.state === 'identify') {
    action('Key in 7315', () => run.keypad());
    say('Say the code', 'K seven three one five.');
  } else if (v.state === 'offer') {
    if (v.offers.length === 2) {
      say('Earliest opening', 'Give me the earliest opening.');
      say('Latest opening', 'Give me the latest opening.');
    }
    for (const when of v.offers) say(when, when);
    say('Keep my booking', 'No.');
  } else if (v.state === 'confirm') {
    const changeMind = v.proposal === '4 PM' && v.closeable;
    const early = last.early;
    if (changeMind && !early) say('Interrupt · Make it five', 'Actually, make it five PM.', true);
    if (!early && v.closeable) say('Interrupt · Yes', 'Yes.', true);
    say('Wait, then say yes', 'Yes.');
    if (!v.closeable || early) say('Interrupt · Yes', 'Yes.', true);
    say('No, keep it', 'No.');
  } else if (v.state === 'done') {
    action('Reconnect', () => run.connect());
    action('Start over', reset);
  } else {
    say('Ask for 3 PM tomorrow', 'Tomorrow at three PM.');
    say('Ask for 5 PM tomorrow', 'Tomorrow at five PM.');
    say('Cancel booking', 'Cancel my booking.');
  }
}

function explain(v, last) {
  if (v.cancelled) return 'Cancellation confirmed. Start over to restore the fictional booking.';
  if (v.proposal) {
    if (v.proposal !== 'Cancel' && !v.closeable) return 'Staff took the slot. Try confirming to test the last availability check.';
    if (last.early) return 'The interrupted offer was not saved. Wait for the full readback, then confirm or decline.';
    if (v.proposal === 'Cancel') return 'A cancellation is pending. Say no to keep the appointment or confirm after the readback.';
    return 'This offer is pending. Interrupt with “yes” or wait until the full proposal has been read back.';
  }
  if (last.event === 'reconnect') return 'Reconnected. The saved appointment survived. Any unfinished proposal was dropped.';
  if (v.state === 'done') return 'The saved booking is shown above. Reconnect to check it or start over to reset.';
  if (v.state === 'offer') return 'Choose one of the available times. Your saved appointment stays in place until you confirm.';
  if (v.state === 'identify' && last.event !== 'start') return 'Enter 7315 or say the code. Start over if the desk has locked after repeated attempts.';
  if (v.state === 'identify') return 'Try code 7315. Tomorrow at 3 PM is full. See what happens when you ask for it.';
  return 'Request another time or a cancellation. You can still change your mind before confirming.';
}

function history() {
  text('count', '· ' + run.turns.length);
  const list = el('history');
  list.replaceChildren();
  for (const turn of run.turns) {
    const row = document.createElement('li');
    for (const [tag, value] of [['strong', turn.input], ['p', turn.reply],
      ['small', 'Saved ' + turn.saved + (turn.proposal ? ' · Proposed ' + turn.proposal : '')]]) {
      const item = document.createElement(tag);
      item.textContent = value;
      row.append(item);
    }
    list.append(row);
  }
}

function paint(focus = false) {
  const v = run.view();
  const last = run.turns.at(-1);
  text('stage', labels[v.state]);
  text('last', last.input);
  text('reply', last.reply);
  text('saved', v.saved);
  el('saved').classList.toggle('long', v.cancelled);
  text('day', v.cancelled ? 'No appointment' : v.date);
  text('proposed', v.proposal || '—');
  text('pending', v.pendingDate || (v.proposal ? 'Awaiting approval' : 'No change pending'));
  text('note', explain(v, last));
  el('close').hidden = !v.closeable;
  text('effect', v.closeable
    ? 'Close the slot before saying yes to simulate someone else taking it.'
    : 'Reconnect to drop a pending offer. Start over for a fresh 2 PM booking.');
  el('timing').hidden = !v.proposal;
  el('interrupt').checked = false;
  el('words').placeholder = v.state === 'identify' ? 'Try “K7315”' : 'Use fictional details only';
  choices(v, last);
  history();
  // Focus the response rather than the new confirmation button. Holding
  // Enter must never step through a sequence of guided actions.
  if (focus) {
    el('reply').tabIndex = -1;
    el('reply').focus({preventScroll: true});
  }
}

function send() {
  const input = el('words');
  if (!input.value.trim()) return;
  run.say(input.value, el('interrupt').checked);
  input.value = '';
  paint();
  input.focus();
}

function reset() {
  run = new Practice();
  el('words').value = '';
}

el('send').addEventListener('click', send);
el('words').addEventListener('keydown', event => {
  if (event.key === 'Enter' && !event.isComposing && !event.repeat) send();
});
el('reconnect').addEventListener('click', () => {
  run.connect();
  el('words').value = '';
  paint(true);
});
el('reset').addEventListener('click', () => { reset(); paint(true); });
el('close').addEventListener('click', () => { run.closeSlot(); paint(true); });
reset();
paint();
