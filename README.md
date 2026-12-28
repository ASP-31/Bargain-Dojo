# Bargain Dojo

**Learn spoken Malayalam by haggling with AI sellers.**

**Live demo:** [bargain-dojo.onrender.com](https://bargain-dojo.onrender.com) — free Render instance; the first visit after idle takes ~30–60 seconds to wake.

![Node.js >= 20.12](https://img.shields.io/badge/Node.js-%E2%89%A520.12-3c873a?logo=node.js&logoColor=white)
![Express 5](https://img.shields.io/badge/Express-5-000000?logo=express&logoColor=white)
![Sarvam AI](https://img.shields.io/badge/Sarvam%20AI-STT%20%2B%20chat%20%2B%20TTS-ff8a3d)

Bargain Dojo is a mobile-first voice game for practising conversational Malayalam. You hold the mic and haggle out loud in Malayalam, Manglish or English; an AI seller answers in voice, and the price moves according to a deterministic set of rules. At the end you get a scorecard showing what you paid, what you saved, and two phrases to practise next time.

| Home | Haggle | Scorecard |
| --- | --- | --- |
| <img src="docs/screenshots/home.png" width="250" alt="Home screen with seller cards"> | <img src="docs/screenshots/game.png" width="250" alt="Haggling screen with transcript, price and patience meter"> | <img src="docs/screenshots/scorecard.png" width="250" alt="Scorecard with final price, savings and phrases"> |

## Contents

- [Features](#features)
- [Sellers](#sellers)
- [Quick start](#quick-start)
- [How it works](#how-it-works)
- [Price engine](#price-engine)
- [API reference](#api-reference)
- [Scorecard](#scorecard)
- [Limits and abuse protection](#limits-and-abuse-protection)
- [Configuration](#configuration)
- [Sarvam AI integration](#sarvam-ai-integration)
- [Testing](#testing)
- [Deploying](#deploying)
- [Design notes and limitations](#design-notes-and-limitations)

## Features

- **Voice-first haggling.** Hold to talk (or press and hold Space); clips are transcribed by Sarvam STT and sellers reply with synthesized speech.
- **Malayalam, Manglish or English.** Mixed-language speech is understood, including spoken Malayalam numbers (എൺപത്, നൂറ്റി ഇരുപത്).
- **Fair, transparent pricing.** A pure rules engine decides every price change and patience change. The language model only interprets what you said and phrases the seller's reply; it never sets a price and never sees the seller's minimum.
- **A real haggle.** Sellers counter, lose patience, get offended by insults, and call you back if you walk away the first time.
- **Text fallback.** If microphone access is denied or unavailable, the game switches to a typed input automatically.
- **Hints while you play.** Each seller offers cycling Malayalam phrases with Manglish romanization and English meaning.
- **Personal scorecard.** Final price, rupees saved, outcome, and two tailored phrases to practise.
- **Safe failure.** Invalid model output makes the seller ask you to repeat with no penalty; a failed Sarvam call leaves the game state untouched.
- **Credit guardrails.** Per-IP rate limits, a per-session turn cap, session expiry, upload caps and a global daily cap on paid Sarvam calls keep credits from being drained.
- **Bilingual transcript.** Every seller line is shown in Malayalam script, Manglish and English.

## Sellers

| Seller | Role | Item | Asking price | Hidden minimum | Malayalam voice |
| --- | --- | --- | --- | --- | --- |
| Ramesh Chettan | Auto driver, Ernakulam | Auto ride to the railway station | ₹120 | ₹80 | `midhun_ml_companion` |
| Mary Chechi | Fish seller, Fort Kochi | 1 kg karimeen | ₹200 | ₹150 | `anagha_ml_companion` |

## Quick start

**Requirements:** Node.js 20.12 or newer (developed on Node 24) and a [Sarvam AI](https://dashboard.sarvam.ai) API key with speech-to-text, chat and text-to-speech credits. `express` is the only runtime dependency.

```bash
npm install
```

Create a `.env` file in the project root:

```env
SARVAM_API_KEY=your_key_here
# optional: global daily cap across all users on paid Sarvam calls (default 600)
DAILY_PAID_CAP=600
```

Start the server and open <http://localhost:3000>:

```bash
npm start
```

Run the test suite (offline, no key or credits needed):

```bash
npm test
```

`.env` is git-ignored. The key is read only on the server and is never sent to the browser.

If the Sarvam API is unreachable, the request is retried once and the app then asks you to try again; your game state is untouched.

### Using the microphone on a phone

Browsers only allow microphone access in a secure context: `https://` or `http://localhost`. Opening `http://<your-LAN-IP>:3000` on a phone works, but falls back to typed input. To use the mic on a phone, serve the app over HTTPS (the [Render deployment](#deploying) provides it automatically, or use any TLS-terminating tunnel or reverse proxy in front of port 3000).

## How it works

```
Browser (public/)
  │  recorded clip as a base64 data URL, or typed text
  ▼
POST /api/turn ──► Sarvam STT (saaras:v4, codemix) ──► transcript
                                                            │
                                                            ▼
                                    Sarvam chat (classifier) ──► { offer, intent, polite }
                                                            │
                                                            ▼
                                    validate ── invalid ──► seller asks you to repeat (no state change)
                                                            │ valid
                                                            ▼
                                    priceEngine.resolveTurn() ──► { action, state }
                                                            │
                                                            ▼
                                    Sarvam chat (dialogue) ──► { malayalam, roman, english }
                                                            │
                                                            ▼
                                    Sarvam TTS (bulbul:v4-flash) ──► audio
                                                            │
                                                            ▼
                                    commit session state, return reply + audio + public state
```

**The core rule: the code decides the price; the model only talks.**

1. The browser records a clip with `MediaRecorder` (or takes typed text) and posts it to `/api/turn`.
2. Sarvam STT (`saaras:v4`, `codemix` mode) transcribes it.
3. A classification prompt returns only `{ offer, intent, polite }`: an amount in rupees, one of `offer | accept | walk | chat | insult`, and whether the player was polite.
4. The server validates that JSON strictly. If it is invalid or unparseable, the seller uses a canned "say that again" line and nothing changes.
5. `resolveTurn()` (or `applyAction()` for the **Deal** and **Walk away** buttons) computes the next state using the rules below. `minPrice` is never placed in a prompt and never leaves the server.
6. The chat model writes one in-character line as `{ malayalam, roman, english }`, following the exact action and price chosen by the engine. The line is checked for valid Malayalam script, with one retry if malformed.
7. Sarvam TTS turns the Malayalam line into an MP3 data URL, returned together with the new public state and played in the browser.

State is committed only after dialogue and audio succeed, so a failed turn leaves the game exactly where it was. A per-session busy flag rejects overlapping requests from the same game.

### Project structure

```
server.js               Express app, API routes, prompts, limits
src/
  priceEngine.js        Pure price and patience rules (no I/O, no dependencies)
  sellers.js            Seller personas, voices, hints and secret minimum prices
  sarvam.js             Sarvam STT, chat and TTS client with timeout and retry
public/
  index.html            Single page: home, game and scorecard screens
  app.js                Recording, audio playback and UI state
  style.css             Mobile-first dark theme
test/
  priceEngine.test.js   Rule-by-rule tests for the price engine
  server.test.js        Full-loop HTTP tests against a local Sarvam mock
docs/screenshots/       README screenshots
render.yaml             Render blueprint (single Node web service)
```

## Price engine

Sellers have three numbers: an asking price (public), a hidden minimum price, and patience from 0 to 100. The current price starts at the asking price. The engine is pure and lives in [`src/priceEngine.js`](src/priceEngine.js).

### Spoken turns (`resolveTurn`)

| Situation | Action | Price | Patience |
| --- | --- | --- | --- |
| Player offers ≥ current price | `accept` at the current price | unchanged | unchanged |
| Player offers ≥ minimum and within ₹10 of current price | `accept` at the player's offer | unchanged (`finalPrice` = offer) | unchanged |
| Player offers ≥ minimum otherwise | `counter` at halfway between offer and current price, rounded to the nearest ₹5 | new counter | −10 |
| Player offers below minimum | `lowball` | current − ₹5 (never below minimum) | −20 |
| Player agrees to the current price (`intent: accept`) | `accept` | unchanged | unchanged |
| Player chats or asks a question | `chat` | unchanged | unchanged |
| Player insults the seller | `insult` | unchanged | −30 |
| Player walks away, first time, with patience > 40 | `callback`: seller offers ₹10 off (never below minimum) | current − ₹10 | unchanged |
| Player walks away otherwise | `walked` (game over) | unchanged | unchanged |
| Patience reaches 0 | `gameover` (game over) | unchanged | 0 |

- **Politeness bonus:** `polite: true` adds +5 patience on offers and chat, capped at 100. Insults never receive the bonus, so a polite lowball costs −20 + 5 = −15.
- **Buttons:** **Deal** agrees at the current price; **Walk away** behaves like a spoken walk-away.
- **Statuses:** `active`, `won` (deal accepted, `finalPrice` set), `walked`, `lost` (patience ran out).
- **Visibility:** `publicState()` removes `minPrice` before any state is sent to the browser or included in a model prompt. Offers and prices are rounded to whole rupees.

### Worked example: Ramesh, the auto driver

Ramesh asks ₹120 and will not go below ₹80.

1. You say **"എൺപത് രൂപയ്ക്ക് പോകുമോ?"** (Will you go for eighty rupees?) → offer 80, polite. This is not within ₹10 of ₹120, so Ramesh counters at (80 + 120) / 2 = **₹100**, patience 100 − 10 + 5 = **95**.
2. You say **"തൊണ്ണൂറ് രൂപയ്ക്ക് തരാം"** (I'll give ninety rupees) → ₹90 is within ₹10 of ₹100 and at least ₹80, so the deal is accepted at **₹90**. Scorecard: paid ₹90, saved **₹30**.

## API reference

All request and response bodies are JSON. Audio is sent as a base64 data URL. Every `/api` route is rate limited per IP (see [Limits and abuse protection](#limits-and-abuse-protection)).

| Method | Path | Request body | Response |
| --- | --- | --- | --- |
| `GET` | `/api/sellers` | — | Public seller list: id, names, role, emoji, blurb, asking price, opening line |
| `GET` | `/api/status` | — | `{ closed, paidCallsToday, dailyCap }`: whether the global daily paid-call cap is spent; used by the home screen |
| `POST` | `/api/session` | `{ "seller": "auto" \| "fish" }` | `{ sessionId, seller, opening, audio, state }` |
| `POST` | `/api/turn` | `{ "sessionId", "audio" }` or `{ "sessionId", "text" }` | `{ transcript, reading, action, reply, audio, state }`, or `{ retry: true, transcript, reply, audio, state }` when the speech could not be understood as a valid move |
| `POST` | `/api/action` | `{ "sessionId", "action": "deal" \| "walk" }` | `{ action, reply, audio, state }` |
| `GET` | `/api/hint/:sessionId` | — | Next suggested phrase `{ malayalam, roman, english }` (cycles through the seller's hints) |
| `GET` | `/api/score/:sessionId` | — | `{ outcome, askingPrice, finalPrice, lastPrice, saved, patience, turns, phrases }`; `409` while the game is active |

Shapes:

```jsonc
// state (public)
{
  "askingPrice": 120,
  "currentPrice": 100,
  "patience": 95,
  "walkedOnce": false,
  "status": "active",      // "active" | "won" | "walked" | "lost"
  "finalPrice": null
}

// reading (from the classifier, after validation)
{ "offer": 80, "intent": "offer", "polite": true }

// reply line
{
  "malayalam": "അത് പറ്റില്ല ചേട്ടാ. നൂറ് രൂപയാണ്.",
  "roman": "Athu pattilla chetta. Nooru roopayaanu.",
  "english": "That won't do, brother. It's a hundred rupees."
}
```

### Error responses

| Status | Meaning |
| --- | --- |
| `400` | Invalid input: unknown seller, bad action, missing audio and text, malformed JSON |
| `404` | Unknown or expired session |
| `409` | Game already over, seller still replying, or turn limit reached (`"code": "turn_limit"`) |
| `413` | Request body or recording too large |
| `429` | Rate limit exceeded; the response includes `Retry-After` |
| `500` | Server is missing `SARVAM_API_KEY` |
| `502` | Sarvam unreachable or returned unusable output after retry |
| `503` | Global daily paid-call cap reached: `{ "error": "The dojo is closed for today.", "code": "daily_cap" }`, with `Retry-After` seconds until UTC midnight |

## Scorecard

When a game ends, the server derives the result from the final state: outcome, asking price, final price (if won), last price, rupees saved, patience and number of turns. It then asks the chat model for two short spoken Malayalam phrases tailored to what the learner actually said and how the haggle went. If that call fails or returns malformed JSON, the seller's first two hints are used instead, so the scorecard always loads. The scorecard is generated once per session and cached on it.

## Limits and abuse protection

Sarvam credits are protected server-side, before any paid API call is made:

| Control | Default | Notes |
| --- | --- | --- |
| Per-IP rate limit, all `/api` routes | 60 requests/min | Fixed window, in memory |
| Per-IP rate limit, paid routes | 15 requests/min | `POST /api/session`, `POST /api/turn`, `POST /api/action`, `GET /api/score` |
| Global daily paid-call cap | 600 Sarvam requests per UTC day | Set by `DAILY_PAID_CAP`. Every STT, chat or TTS HTTP attempt counts, including retries, across all users and IPs. Resets at UTC midnight (5:30 AM IST) |
| Turns per session | 24 | Player messages plus button actions. The next attempt ends the haggle as `walked` (so the scorecard still loads) and returns `409` with `code: "turn_limit"` |
| Session idle expiry | 60 minutes | Checked on every request and swept every minute |
| JSON request body | 3 MB | Oversized requests return `413` as JSON |
| Decoded audio per turn | 2 MB | Checked before STT is called |
| Typed text per turn | 300 characters | Truncated |
| Recording length (client) | 25 seconds | Auto-stops; Sarvam STT accepts up to 30 seconds |

When the daily cap is spent, no further Sarvam request leaves the server. Session creation and turns answer `503` with `{ "error": "The dojo is closed for today.", "code": "daily_cap" }` and a `Retry-After` header. The home screen replaces the seller cards with "The dojo is closed for today" (read from `GET /api/status`), and a mid-game attempt shows the same message as a toast. Hints still work, and if the cap is reached while generating scorecard phrases the scorecard falls back to the seller's hints.

Spoofed client addresses are limited because `trust proxy` is set to one hop, matching a single reverse proxy such as Render. Rate-limit counters, sessions and the daily cap counter live in the server process; see [Design notes and limitations](#design-notes-and-limitations).

## Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `SARVAM_API_KEY` | — (required) | Sarvam API key, read from the environment or `.env` on the server only |
| `PORT` | `3000` | HTTP port |
| `SARVAM_BASE_URL` | `https://api.sarvam.ai` | Sarvam API base URL; tests point this at a local mock |
| `SESSION_TTL_MS` | `3600000` | Session idle expiry in milliseconds |
| `MAX_TURNS_PER_SESSION` | `24` | Maximum player turns and actions per session |
| `RATE_LIMIT_API_PER_MIN` | `60` | Per-IP request budget for all `/api` routes |
| `RATE_LIMIT_PAID_PER_MIN` | `15` | Per-IP request budget for Sarvam-backed routes |
| `DAILY_PAID_CAP` | `600` | Global maximum Sarvam API request attempts per UTC day across all users (`0` closes the app immediately, non-numeric values fall back to 600) |

## Sarvam AI integration

All Sarvam calls live in [`src/sarvam.js`](src/sarvam.js), use the `api-subscription-key` header, and share one retry policy: up to two attempts, retrying only on network errors, timeouts, `429` and `5xx`. Other `4xx` responses fail immediately. Per-call timeouts are 20–25 seconds.

| Capability | Endpoint | Model | Settings |
| --- | --- | --- | --- |
| Speech to text | `POST /speech-to-text` | `saaras:v4` | multipart upload, `mode=codemix`, `language_code=ml-IN`, explicit `model` |
| Chat | `POST /v2/chat/completions` | `sarvam-105b-conversations` | JSON response format, explicit `max_tokens`, temperature 0.1 for classification, 0.8 for dialogue, 0.5 for the scorecard |
| Text to speech | `POST /text-to-speech` | `bulbul:v4-flash` | `language_code=ml-IN`, seller-specific `speaker`, MP3 output, pace per seller |

Notes:

- STT commonly returns spoken numbers as digits (`എൺപത്` → `80`); the classifier prompt handles both digit and word forms.
- Dialogue prompts require numbers to be written as Malayalam words in Malayalam script so TTS reads them naturally, and the reply is checked for Malayalam script before use.
- Every STT, chat and TTS HTTP attempt, retries included, is checked against and counted toward `DAILY_PAID_CAP` before it is sent.
- In live testing, a full voice turn (STT, classification, dialogue, TTS) took roughly 0.9–1.8 seconds server-side, and speech with added noise down to 5 dB SNR was still transcribed correctly.

## Testing

```bash
npm test
```

The suite has 32 tests and runs fully offline using Node's built-in test runner. No key, network or credits are required: `test/server.test.js` starts a local HTTP mock of the Sarvam API and points the server at it through `SARVAM_BASE_URL`.

- **Price engine (18 tests):** every rule and boundary in the table above, including counter rounding, the politeness bonus, lowball floors, callback rules, finished-game behaviour and the full 80 → 100 → 90 worked example.
- **HTTP integration (14 tests):** full auto and fish haggles through the real routes, hints cycling, invalid model output producing a retry with no state change, walk-away callback then game over, hidden minimum never reaching the LLM or the client, upstream failures retried once and leaving state untouched, input validation, rate limiting, turn cap, oversized uploads, session expiry, and the global daily cap (default 600, blocked calls returning `503` "The dojo is closed for today." with no upstream request leaving the server).

The live Sarvam pipeline was also verified end to end against the real API: session opening audio, text turns, voice turns with Malayalam and mixed-English phrases, a noisy-room simulation, and scorecard generation.

## Deploying

Deploy as a **single always-on Node web service** such as [Render](https://render.com), not as serverless functions. Sessions and rate-limit counters live in process memory, so run exactly one instance and do not scale it horizontally.

### Render (Blueprint)

The repository includes [`render.yaml`](render.yaml), which sets the runtime, build command (`npm ci --omit=dev`), start command (`npm start`), a `SARVAM_API_KEY` environment variable prompt and the `DAILY_PAID_CAP` default (`600`; change it in the Render dashboard or in `render.yaml` to raise or lower the global daily cap).

1. On Render, choose **New → Blueprint** and select this repository.
2. Enter `SARVAM_API_KEY` when prompted.
3. After the first build, open the service URL. The current deployment is live at <https://bargain-dojo.onrender.com>.

**Manual setup instead:** create a **Web Service** with runtime Node, branch `main`, build command `npm ci --omit=dev`, start command `node server.js` (`npm start`), health check path `/api/sellers`, and the `SARVAM_API_KEY` environment variable (optionally `DAILY_PAID_CAP`, default `600`).

When the daily cap is hit, the app shows **"The dojo is closed for today"** for every user until the counter resets at UTC midnight.

- Render serves the app over HTTPS, so the microphone works on phones.
- Free instances sleep after a period of inactivity; the first request after idling takes roughly 30–60 seconds to wake.

### Security checklist

- Never commit `.env`. Before publishing, confirm it is absent:

  ```bash
  git ls-files | grep -i env
  ```

  This should print nothing.
- Set `SARVAM_API_KEY` only in the hosting provider's environment settings.
- If a key is ever committed or shared, rotate it in the Sarvam dashboard.
- If you add a custom reverse proxy, keep `trust proxy` aligned with the number of hops in front of the app so rate limiting sees real client addresses.

## Design notes and limitations

- **In-memory state is deliberate.** Sessions, scorecards, rate-limit counters and the global daily paid-call counter live in one Node process: no database, no login, no external services beyond Sarvam. Restarting the server clears active games and resets the daily counter, which also rolls over at UTC midnight. To run multiple instances, move sessions and counters to a shared store such as Redis or Postgres.
- **The model is kept on a short leash.** The classifier returns a small, validated object; the dialogue model receives the engine's decision and writes one line; the engine alone changes money and patience. Hidden minimums never enter a prompt.
- **Audio travels as base64 JSON.** This removes multipart parsing from the server and keeps `express` the only dependency. Request and audio size caps keep the cost bounded; 25 seconds of Opus is around 200 KB.
- **Turn audio is untrusted input.** Type and size are checked before STT, empty transcripts and invalid model JSON become a polite "say that again", and any upstream failure leaves the session unchanged.
- **Minor LLM romanization slips are possible.** The `roman` line is a learner aid; speech and scoring use the Malayalam script and engine state, so they are unaffected.
- **No presence in the browser beyond the app itself.** The frontend is vanilla HTML, CSS and JavaScript with no build step and no third-party scripts.
