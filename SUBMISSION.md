# Slotline · Track 1

A customer wants to move an appointment to Wednesday at three. The time is taken. Slotline offers four and five. The caller chooses four, interrupts the readback, and asks for five instead. The original booking stays in place until the caller hears the complete change and gives a clear yes.

Slotline is an appointment desk and phone line for one business. Staff create, move, cancel and delete bookings in the browser, set opening hours and close individual times. Callers can reach only the bookings made with their own phone number, and they also need the booking code. The desk and the phone line share one set of rules, so a time taken at the desk cannot also be confirmed on a call.

Bookings can be kept in a file outside the project. Each change is saved to disk before anyone is told it is done.

## What is real and what is not

- The desk persists appointments when configured with a private data directory. Schedule changes invalidate outstanding proposals.
- **Test a call** is typed. It sends ConversationRelay-style messages over a real WebSocket to the same code a phone call would use. There is no audio, speech recognition or phone call, and the moving meter is drawn from the text.
- The dialogue follows fixed rules. It does not use a language model.
- **No Twilio call has been placed.** A temporary public HTTPS endpoint accepted a signed synthetic request, rejected an unsigned one and returned 404 for the staff API. Over a real secure WebSocket, a synthetic caller requested a full slot, selected an alternative and confirmed the change. The tunnel was closed after testing. Twilio speech recognition, carrier routing and call quality remain unverified.
- Sample customers are invented and use reserved 555-01xx numbers.

## Still needed for the entry

- A call on an approved Twilio test project, using the checklist in `README.md`, including a real interruption and reconnect.
- A recording of that call.

## Try the judging line

These steps require the separate practice number. The signed protocol test used two concurrent calls and a reconnect. A live number has not been connected yet.

1. Listen for "Slotline practice." Enter **7315** on the keypad. Your fictional appointment is tomorrow at 2 PM UTC.
2. Say "Tomorrow at three PM." That time is closed. Listen for four and five.
3. Choose four. Interrupt the readback with "Actually, make it five PM."
4. Wait until the line finishes reading back the new time. Say "Yes." Listen for the move from two to five.
5. Start a new call. Enter the same code and check that the new appointment starts at two. No other caller can move your booking.

Codex and Claude Code assisted with implementation, testing, and documentation.
