# Slotline

**Track 1 · The Voice AI Agent**

**Elevator pitch**
An appointment hotline for small businesses. Callers can interrupt a proposed change and keep their original booking until they confirm.

## Project description

What happens when a caller says “yes, but 5 PM” after hearing an offer for 4 PM? Slotline treats that as a request for 5 PM. It reads back the revised change and waits for a fresh confirmation. An early “yes” triggers another readback.

Staff manage bookings in a browser. On the business line, callers can move or cancel an appointment using the number on the booking and its code. Slotline suggests alternatives for full slots and rechecks availability and the booking version before saving. If staff have already moved the appointment, the caller’s earlier proposal expires.

## Built with

Node.js, JavaScript, WebSockets, TwiML and Twilio ConversationRelay. The integration is designed to receive transcripts, keypad input and interruptions over WebSockets and return text for Twilio to speak. A local multinomial naive Bayes model learns from 13 pairs of synthetic English requests. When Slotline offers 4 PM and 5 PM, “Give me the earliest opening” selects 4 PM for readback. “The last one won’t work for me” prompts clarification. The model never authorizes a write. A state machine handles identity, explicit times and confirmation. Codex and Claude Code assisted with development and testing.

## Interactive text test

[Open the browser test](https://crx13827551666-web.github.io/slotline-voice/). No sign-in required. Follow the purple buttons to test an interrupted “yes” against a complete confirmation. Reconnect or take the proposed slot from the desk to test other outcomes. The app uses a fictional appointment and runs locally in your browser. It exercises booking logic with text input and simulated timing. It cannot place calls.

## Try the judging line

The dedicated Twilio number is pending. Local tests used simulated calls. Live routing, keypad input, speech recognition, interruption and reconnection still need phone testing.

1. Once available, dial the judging number listed in the submission. Listen for “Slotline practice.” Use English and fictional details only. All times are UTC.
2. After the code prompt, press **7315**. If the keypad fails, say “K seven three one five.” Expect booking **K7315** for tomorrow at **2 PM**.
3. Say “Tomorrow at three PM.” The line should say that time is full and offer **4 PM** or **5 PM**.
4. Say “Give me the earliest opening, please.” Expect 4 PM. During the readback, interrupt with “Actually, make it five PM.”
5. Wait for the complete **2 PM to 5 PM** readback and “Shall I move it?” Only then say “Yes.” Listen for “Done” and the move from **2 PM to 5 PM**.
6. Hang up and redial. Enter **7315** again. A new call starts at **2 PM**. Reconnecting within the same call preserves confirmed changes and drops pending ones.

## What we tested

Run `node replay.cjs` for a signed local HTTP and WebSocket demonstration. It replays the synthetic conversation, including a rejection, an interruption and a premature “yes.” It then checks the confirmed booking on reconnect and verifies that a separate call starts fresh. An additional local test reconnected 20 synthetic calls from the same number with their individual booking and lockout states intact.

No live Twilio call has been placed. The local replay uses text events. A caller still needs to test the actual number, voice recognition, interruption timing and call quality before submission.
