# Slotline

Slotline is an appointment desk and a rescheduling hotline for one business. Staff manage bookings in the browser. Customers call to move or cancel their own booking, and nothing is saved until they have heard the whole change read back and said a plain yes.

The phone side is built for Twilio ConversationRelay. **It has not yet been run against Twilio.** You can test the same protocol on your computer by typing the caller's words. When exactly two slots are offered, a small local classifier interprets preferences such as “the earliest opening.” A state machine controls the readback and the write. The classifier cannot confirm a change, cancel a booking or contact an external service.

[Watch the local demo, 1 min 07 s (MP4)](https://raw.githubusercontent.com/crx13827551666-web/slotline-voice/main/demo/Slotline-Protocol-Demo.mp4) · [English captions (SRT)](https://raw.githubusercontent.com/crx13827551666-web/slotline-voice/main/demo/Slotline-Protocol-Demo.en.srt)

Follow a signed local replay from the first interruption to a confirmed move and a reconnect. The messages are synthetic. No phone call was placed. The video includes AI-generated narration.

## Try the browser test

[Try a fictional appointment](https://crx13827551666-web.github.io/slotline-voice/). Follow the purple buttons, or type your own reply in English. Use **7315**, ask for 3 PM tomorrow, take the earliest opening, change your mind to 5 PM, then interrupt with “yes.” The booking stays at 2 PM. Choose **Wait, then say yes** to move it. Try **Close proposed slot** before confirming to exercise the final availability check.

The browser runs the same dialogue, preference classifier, in-memory ledger and fictional fixture used by the server. Buttons supply the timing of interruptions. It uses no account or microphone and does not place a call. Refresh to erase your inputs.

To rebuild this optional test page from the repository root, use Node.js 24 and run the commands below. Only this build step needs esbuild. The booking server has no new dependency.

```sh
npm ci --prefix practice --ignore-scripts --no-audit --no-fund
node practice/check.mjs
node practice/build.mjs Slotline-Test.html
```

Open the resulting HTML file directly. To use its optional video and caption links offline, copy the two files in `demo/` beside the HTML file. The replay already lives at the repository root.

## Run it

For a two-minute walkthrough, download this repository and open [Slotline-Replay.html](Slotline-Replay.html) locally. Choose **Play** or step through scenes 6 and 7. The first “yes” interrupts the proposal. Only the second “yes” moves the appointment. The walkthrough shows a recorded synthetic run with a fixed date.

For the running server and test suite, use Node.js 24 or later and run `npm ci` in this directory, then `npm test`.

### Try a synthetic call

```sh
node replay.cjs
```

The replay creates a temporary loopback listener, signs synthetic calls with a random in-memory key and exits after checking the replies. It uses no account, microphone or phone service. Look for the refusal of an early yes, the confirmed change to 5 PM, and a fresh call starting at 2 PM. The dates follow the day you run the replay.

### Run the desk

```sh
node server.js
```

Open <http://127.0.0.1:8650>. Run the tests with `node --test test/*.test.js`.

By default bookings live in memory and are lost when the server stops. To keep them, name a folder outside this project:

```sh
SLOTLINE_DATA_DIR="$HOME/slotline-data" node server.js
```

## Use the desk

- **Schedule**: choose an open time to book or close it, or a booking to edit, move or cancel it.
- **Bookings**: search and filter. Cancelled and past bookings can be deleted permanently.
- **Test a call**: choose a caller number and type what they say. There is no audio or speech recognition.
- **Settings**: name, time zone, open days, hours, appointment length and how far ahead people can book.

Each booking gets a code such as K4207. The customer needs that code and the phone number on the booking to change it by phone.

### A five-minute demo

1. In an empty book, choose **Add sample bookings**. The customers are invented and use reserved 555-01xx numbers.
2. Open **Test a call**, pick a sample caller and choose **Start call**.
3. Choose the suggestion that asks for a time another booking holds. Slotline offers the nearest free times.
4. Pick one. While the change is still being read back, choose **Actually, make it …**. The unsaid words are struck out and a new readback starts.
5. Let it finish, then choose **Yes, confirm**. The schedule updates.

| Also try | What happens |
| --- | --- |
| Say yes before the readback ends | The change is read again instead of saved |
| Say "Okay, I guess" | It asks for a clear yes or no |
| Close the proposed time in another tab, then say yes | The write is refused and another time is offered |
| Edit the booking in another tab, then say yes | The confirmation is refused as out of date |
| Hang up during a readback, then **Reconnect** | The proposal is gone; saved changes remain |
| Call from the unregistered number | The line explains and hangs up |

## How it works

| File | Role |
| --- | --- |
| `server.js` | Reads the configuration and starts the servers |
| `src/ledger.js` | All booking rules, with versioned writes |
| `src/store.js` | Memory or atomic file storage |
| `src/dialogue.js` | State machine for one call, and the limit on wrong codes |
| `src/language.js` | Fixed rules for codes, dates, times and yes/no answers |
| `src/preference.js` | Local multinomial naive Bayes model for choosing between two offered slots |
| `src/twilio.js` | Signatures, TwiML, call tickets and ConversationRelay messages |
| `src/app.js` | HTTP, WebSocket and event-feed routes |
| `index.html`, `web/` | The desk |

**Two-slot preferences.** The classifier trains at startup on 13 pairs of synthetic English utterances. It counts words and consecutive word pairs, using add-one smoothing. It abstains on an unknown word, conflicting features or a score below 3:1 odds. A phrase such as “one second” or “last time” prompts clarification. “The second one” and “the last time slot” still select the later option for readback. This is a narrow model with a small vocabulary. It may ask for clarification even when the choice is obvious to a person. Explicit dates and times go through the calendar logic. No caller data is used for training.

**Saving.** Each change is written to a temporary file, synced, then renamed over `slotline.json`. Only then does it become visible. If the write fails, the old state stays and the caller is told nothing changed. A damaged file stops the server from starting and is never overwritten. A lock file keeps two servers off the same folder.

**Confirming.** Each proposal records the booking's version. A yes works only if the readback was not interrupted, the version is still current and the time is still free.

## Settings from the environment

| Variable | Meaning |
| --- | --- |
| `SLOTLINE_DATA_DIR` | Absolute path for `slotline.json`, outside this project. Required on the business line. Forbidden on the judging line |
| `PUBLIC_HOST` | Public hostname, such as `line.example.com`. Turns on live mode together with the token |
| `TWILIO_AUTH_TOKEN` | Used only to check Twilio's signatures |
| `SLOTLINE_DESK_PORT` | Live mode only. Opens the desk on this extra port, on this computer only |

## Live mode

Port 8650 then answers only these routes; everything else is 404, including the desk and typed test calls.

| Route | Who can use it |
| --- | --- |
| `POST /twiml` | Requests with a valid Twilio signature |
| `/relay` (WebSocket) | A valid signature plus a ticket from a signed `/twiml` request for the same call |
| `GET /healthz` | Anyone. 200 while the process is running |
| `GET /readyz` | Anyone. 200 when bookings can be saved, otherwise 503 |

- The business line connects a caller only if the number from the signed webhook has an upcoming booking.
- Someone else's code gets the same answer as a code that does not exist.
- On the business line, five wrong codes in an hour block that number until the hour ends. The count resets if the server restarts.
- Calls end after 15 minutes, or after 5 minutes without activity. At most 20 run at once.

**Caller ID can be forged.** The number check and the code together suit moving an appointment. Do not use them to protect sensitive information.

### Run an isolated judging line

Use a separate test number with ConversationRelay enabled. Each signed call gets its own fictional appointment in memory. The service does not copy the caller's number into this appointment. A reconnect with the same call ticket keeps confirmed changes. A new call starts fresh.

1. Leave `SLOTLINE_DATA_DIR` and `SLOTLINE_DESK_PORT` unset. This process has no staff desk.
2. Supply `TWILIO_AUTH_TOKEN` through the service's secret manager. Set `PUBLIC_HOST` to the test hostname.
3. Start `node server.js --judging`. Route HTTPS and secure WebSockets to the loopback listener on port 8650. Keep the endpoint stable.
4. Set the incoming voice webhook on the test number to POST to `https://<test-host>/twiml`. Check that `/readyz` returns HTTP 200 and `/api/state` returns 404.
5. Run the [judge's call](SUBMISSION.md#try-the-judging-line) before sharing the number. A connected phone call may incur charges.

### Connect a test number

Use a separate Twilio test project, a number bought for testing, your own phone, and a new data folder. Do not enter real customer details: use invented names, and only the phone number of a tester who has agreed.

1. Start locally with the test folder, create a booking for the tester's number and note the code. Stop the server.

   ```sh
   SLOTLINE_DATA_DIR="$HOME/slotline-test" node server.js
   ```

2. Point an HTTPS proxy or tunnel that supports WebSockets at `http://127.0.0.1:8650`. Never point one at the desk port.
3. Provide `TWILIO_AUTH_TOKEN` from your secret manager or service configuration. Do not put it in this folder or in a command you type. Then start live mode:

   ```sh
   PUBLIC_HOST=line.example.com SLOTLINE_DATA_DIR="$HOME/slotline-test" SLOTLINE_DESK_PORT=8651 node server.js
   ```

4. Check that `https://line.example.com/readyz` returns `{"ready":true}` and that `https://line.example.com/` returns 404.
5. In the Twilio Console, confirm that the test project can use ConversationRelay. Set the number's incoming voice webhook to `https://line.example.com/twiml`, method POST.
6. Call from the tester's phone.

Check these on the first calls. They rely on Twilio's behaviour and have only been tested with locally made messages:

- Both signatures pass. They cover the exact public URL, so the hostname must match the one Twilio uses.
- Twilio accepts every attribute in the TwiML, in particular `dtmfDetection` and `applicationReconnect`. Look for warnings in the Twilio debugger.
- The ticket arrives in the setup message as `customParameters.ticket`.
- Talking over a readback sends `interrupt` before the final `prompt`. The rule that an early yes does not count depends on that order.
- Dropping the WebSocket sends a new setup message with `connectionType: "reconnect"`.
- Speech recognition hears the code correctly. The keypad is the fallback.
- A phone without a booking is turned away.

When you finish, remove the webhook, close the tunnel and delete the test folder.

### Before real customers use it

- Complete the checks above and keep a record of them.
- Run it under a service manager that restarts it and sends SIGTERM to stop it.
- Monitor `/readyz`, and back up the data folder. It holds names and phone numbers in plain text, readable only by the account that runs the server.
- Set limits at the proxy for request rate and connections.
- Decide how long to keep old bookings, and check what your local rules require for automated calls.

## Limits

- One business, one appointment at a time, and one set of hours for all open days. Close individual times for breaks and holidays.
- One server process per data folder.
- English only. Callers can move or cancel but not create a booking.
- No reminders or messages are sent.
- The desk has no login. Anyone who can use this computer can open it.

## License

MIT. See `LICENSE`.
