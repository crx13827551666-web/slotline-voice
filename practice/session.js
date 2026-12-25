import { practiceAppointment } from 'practice-fixture';
import { Dialogue } from '../src/dialogue.js';
import { dayName, dateOf, timeName, timeOf } from '../src/calendar.js';

const booking = 'K7315';
const label = slot => timeName(timeOf(slot));
const day = slot => dayName(dateOf(slot));

export class Practice {
  constructor() {
    this.fixture = practiceAppointment();
    this.turns = [];
    this.connect(false);
  }

  connect(reconnected = true) {
    const { ledger, caller, guard } = this.fixture;
    this.line = new Dialogue(ledger, { caller, guard });
    this.record(reconnected ? 'Reconnect' : 'New session', this.line.open({reconnected}),
      { event: reconnected ? 'reconnect' : 'start' });
  }

  view() {
    const { ledger } = this.fixture;
    const current = ledger.find(booking);
    const { state, preview, offers = [] } = this.line.view();
    const target = preview?.toSlot;
    const cancelled = current.status === 'cancelled';
    let proposal = null;
    if (target) proposal = label(target);
    else if (preview) proposal = 'Cancel';
    return {
      state, cancelled,
      saved: cancelled ? 'Cancelled' : label(current.start),
      date: day(current.start),
      proposal,
      pendingDate: target ? day(target) : null,
      closeable: Boolean(target && ledger.isOpen(target)),
      offers: offers.map(slot => day(slot) + ' at ' + label(slot)),
    };
  }

  record(input, reply, { early = false, event = 'turn' } = {}) {
    this.turns.push({ input, reply, early, event, ...this.view() });
    if (this.turns.length > 40) this.turns.shift();
  }

  keypad() {
    if (this.view().state !== 'identify') return;
    let reply;
    for (const digit of '7315') reply = this.line.press(digit);
    this.record('Keypad · 7315', reply);
  }

  say(input, during = false) {
    const text = input.trim().slice(0, 180);
    if (!text) return;
    const early = during && Boolean(this.line.view().preview);
    const before = this.line.view().preview;
    if (early) this.line.interrupt();
    const reply = this.line.hear(text);
    const after = this.line.view().preview;
    const repeated = early && after && before.kind === after.kind && before.toSlot === after.toSlot;
    this.record((early ? 'Interrupt · ' : '') + text, reply, { early: Boolean(repeated) });
  }

  closeSlot() {
    if (!this.view().closeable) return;
    this.fixture.ledger.setClosed(this.line.view().preview.toSlot, true);
    this.record('Staff closed the proposed slot',
      'The offer is still pending. Confirm it to see the booking desk check availability again.');
  }
}
