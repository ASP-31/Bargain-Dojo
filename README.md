# Bargain Dojo 🤝

Learn spoken Malayalam by haggling with an AI seller. You hold the mic and make an offer out loud (Malayalam, Manglish or English), the seller answers in voice, and a deterministic price engine decides where the price goes. At the end you get a scorecard with how much you saved and two phrases to practise next time.

Two sellers:

| Seller | Item | Starts at | Voice |
| --- | --- | --- | --- |
| Ramesh Chettan, auto driver | Auto ride to the station | ₹120 | `midhun_ml_companion` |
| Mary Chechi, fish seller | 1 kg karimeen | ₹200 | `anagha_ml_companion` |

## Quick start

Requirements: Node.js 20.12+ (developed on Node 24) and a [Sarvam AI](https://dashboard.sarvam.ai) API key with speech + chat credits.

```bash
npm install
# create .env with one line:
# SARVAM_API_KEY=your_key_here
npm start
```

Open <http://localhost:3000>.

- `npm test` runs the engine and full-loop tests offline (a local mock stands in for Sarvam; no key or credits needed).
- `.env` is git-ignored. The key is only read on the server and never reaches the browser.

### Trying it on a phone

Browsers only allow microphone access on `https://` or `http://localhost`. Opening `http://<your-LAN-IP>:3000` on a phone will work, but the app will fall back to the typed-text box. To use the mic on a phone, put the server behind HTTPS (any reverse proxy or tunnel that terminates TLS and forwards to port 3000 works).

If mic permission is denied, the text input appears automatically. If the Sarvam API is unreachable, the request is retried once and then the app asks you to try again — your game state is untouched.

### Deploying (Render)

Deploy as a single always-on Node web service, not serverless: sessions and rate-limit counters live in the process memory, so run exactly one instance and don't scale it horizontally.

1. Push this repo to GitHub (public is fine — `.env` is git-ignored and must never be committed; double-check with `git ls-files | grep -i env` before pushing, which should list nothing).
2. On [Render](https://render.com): **New → Blueprint**, pick the repo, and enter `SARVAM_API_KEY` when prompted (the included `render.yaml` sets the runtime, build and start commands). Or create a **Web Service** manually: runtime Node, build `npm ci --omit=dev`, start `npm start`, health check path `/api/sellers`, env var `SARVAM_API_KEY`.
3. Render serves the app over HTTPS at `https://<name>.onrender.com`, which is enough for the phone microphone to work. Free instances sleep after idle; the first visit takes ~30–60 s to wake.
4. Never put the key in the repo or in a client-side file. If it ever lands in a commit, rotate it in the Sarvam dashboard.

## Architecture

```
server.js              Express app + all API routes + prompts
src/
  priceEngine.js       pure price/patience rules (no I/O, no dependencies)
  sellers.js           seller personas, voices, hints, secret minimum prices
  sarvam.js            Sarvam STT / chat / TTS calls with timeout + retry
public/
  index.html           one page, three screens (home, game, scorecard)
  app.js               mic recording, audio playback, UI state
  style.css            mobile-first dark theme
test/
  priceEngine.test.js  rule-by-rule engine tests
  server.test.js       full-loop HTTP tests against a mock Sarvam server
```

**The core rule: the code decides the price, the model only talks.**

For each turn:

1. The browser records a clip with `MediaRecorder` and posts it as a data URL (or posts typed text).
2. `src/sarvam.js` sends the clip to Sarvam STT (`saaras:v4`, mode `codemix`) and gets a transcript.
3. The transcript goes to Sarvam chat (`sarvam-105b-conversations`) with a strict classification prompt. The model returns only `{ offer, intent, polite }` — an offer in rupees, an intent (`offer | accept | walk | chat | insult`), and whether the player was polite.
4. The server validates that JSON. If it is unparseable or invalid, the seller asks the player to repeat and **nothing changes** — no patience lost.
5. `priceEngine.resolveTurn()` (or `applyAction()` for the Deal / Walk buttons) computes the new price, patience and action using the rules below. The hidden minimum never goes into the prompt and never goes to the browser.
6. The chat model then writes one line of dialogue as `{ malayalam, roman, english }`, following the exact action and price the engine chose (with a Malayalam script check and one retry).
7. Sarvam TTS (`bulbul:v4-flash`, guest speaker voice per seller) turns the Malayalam line into an MP3 data URL, which is returned with the new state and played in the browser.

State is committed only after all steps succeed, so a failed turn leaves the game exactly where it was. Sessions live in memory in a `Map` (no login, no database); restarting the server clears them. A per-session busy flag rejects overlapping requests from the same game.

## How the price engine works

Sellers have three numbers: an asking price (public), a secret minimum price, and patience (0–100). The current price starts at the asking price.

For a spoken turn, `resolveTurn(state, reading)` returns one of these actions:

| Situation | Action | Current price | Patience |
| --- | --- | --- | --- |
| Player offers ≥ current price | `accept` (at current price) | unchanged | unchanged |
| Player offers ≥ minimum and within ₹10 of current price | `accept` (at the offer) | unchanged (final = offer) | unchanged |
| Player offers ≥ minimum otherwise | `counter` at halfway between offer and current, rounded to nearest ₹5 | new counter | −10 |
| Player offers below minimum | `lowball` | current −₹5 (never below minimum) | −20 |
| Player agrees to the current price (`intent: accept`) | `accept` | unchanged | unchanged |
| Player chats / asks something | `chat` | unchanged | unchanged |
| Player insults the seller | `insult` | unchanged | −30 |
| Player walks away, first time with patience > 40 | `callback`: seller calls them back with ₹10 off (never below minimum) | current −₹10 | unchanged |
| Player walks away otherwise | `walked` | unchanged | unchanged |
| Patience hits 0 | `gameover` | unchanged | 0 |

- **Polite bonus:** a polite player (`polite: true`) gets +5 patience on offers and chat, capped at 100. Insults never get the bonus, so a polite lowball costs −20 + 5 = −15.
- **Deal button:** agrees at the current price.
- **Walk button:** same as spoken walk-away.
- **Statuses:** `active`, `won` (deal accepted; `finalPrice` set), `walked`, `lost` (patience ran out).
- `publicState()` strips `minPrice` before any state goes to the browser or into a prompt.

Example, Ramesh the auto driver (asks ₹120, minimum ₹80):

- You: "എൺപത് രൂപയ്ക്ക് പോകുമോ?" (eighty rupees?) → offer 80, polite. Within ₹10 of nothing yet, so counter at (80+120)/2 = ₹100, patience 100 − 10 + 5 = 95.
- You: "തൊണ്ണൂറ് രൂപയ്ക്ക് തരാം" (ninety rupees) → within ₹10 of ₹100, so accepted at ₹90. Scorecard: paid ₹90, saved ₹30.

## API

All request and response bodies are JSON. Turn audio is sent as a base64 data URL (`{ "sessionId", "audio": "data:audio/webm;base64,..." }`) or as typed text (`{ "sessionId", "text" }`).

| Method | Path | Body | Returns |
| --- | --- | --- | --- |
| `GET` | `/api/sellers` | — | Public seller info for the home screen |
| `POST` | `/api/session` | `{ seller: "auto" \| "fish" }` | Session id, seller, opening line, audio, public state |
| `POST` | `/api/turn` | `{ sessionId, audio? , text? }` | Transcript, parsed reading, action, seller reply, audio, public state; or `{ retry: true }` with the seller's "say that again" line |
| `POST` | `/api/action` | `{ sessionId, action: "deal" \| "walk" }` | Action, seller reply, audio, public state |
| `GET` | `/api/hint/:sessionId` | — | Next suggested phrase `{ malayalam, roman, english }` (cycles through the seller's list) |
| `GET` | `/api/score/:sessionId` | — | Scorecard `{ outcome, askingPrice, finalPrice, lastPrice, saved, patience, turns, phrases[2] }`; 409 while the game is active |

Errors: `400` bad input, `404` unknown or expired session, `409` game already over, seller still replying, or turn limit reached (`code: "turn_limit"`), `413` recording or request too large, `429` rate limited, `500` missing `SARVAM_API_KEY`, `502` Sarvam unreachable or returned bad output after retry.

## Limits and abuse protection

Sarvam credits are protected on four fronts, all enforced server-side before any paid call is made:

- **Per-IP rate limits** — 60 API requests per minute on all `/api` routes, and 15 per minute on the paid routes (`POST /api/session`, `POST /api/turn`, `POST /api/action`, `GET /api/score`). Over the limit returns `429` with `Retry-After`. `trust proxy` is set to 1 hop so `req.ip` is the real client behind Render/nginx.
- **Turn limit** — at most 24 player turns or button actions per session. The next attempt ends the haggle as walked (so the scorecard still loads) and returns `409` with `code: "turn_limit"`; the browser goes straight to the scorecard.
- **Session expiry** — sessions expire after 60 minutes of inactivity, checked on every request and swept every minute.
- **Upload size limits** — JSON bodies are capped at 3 MB, decoded audio at 2 MB (roughly a minute of Opus, far more than the 25 s client cap), and typed text at 300 characters. Oversized input is rejected with `413` before STT is called.

Tunable via environment variables: `SESSION_TTL_MS` (default 3600000), `MAX_TURNS_PER_SESSION` (default 24), `RATE_LIMIT_API_PER_MIN` (default 60), `RATE_LIMIT_PAID_PER_MIN` (default 15). The limiter is in-memory per process, which matches a single always-on Node server; use Redis if you ever run multiple instances.

## Scorecard

When the game ends, the server builds the result from the final state (final price, rupees saved versus asking price, outcome) and asks the chat model for two short spoken Malayalam phrases tailored to what the learner actually said. If that call fails or returns malformed JSON, the seller's first two hints are used instead, so the scorecard always loads.

## Sarvam integration notes

- Auth: `api-subscription-key` header from `SARVAM_API_KEY`.
- STT: `POST /speech-to-text`, multipart, `model=saaras:v4`, `mode=codemix`, `language_code=ml-IN`. Clips are capped at 25 seconds on the client (the REST endpoint accepts up to 30).
- Chat: `POST /v2/chat/completions`, `model=sarvam-105b-conversations`, JSON response format. Prompts tell the model to write numbers as Malayalam words (e.g. എൺപത് for 80, നൂറ്റി ഇരുപത് for 120) so TTS reads them naturally in Malayalam script.
- TTS: `POST /text-to-speech`, `model=bulbul:v4-flash`, `output_audio_codec=mp3`, Malayalam speaker voice per seller.
- Every call times out (20–25 s) and retries once on network errors, timeouts, 429 and 5xx. Other 4xx errors fail immediately.
- Optional env overrides: `PORT` (default 3000), `SARVAM_BASE_URL` (default `https://api.sarvam.ai`, used by the tests to point at the mock).

## Known limits

- Sessions and rate-limit counters live in memory of one process; they reset on restart and are not shared across instances. Run a single always-on Node server (Render web service, Fly, a VPS), not serverless.
- Turn audio travels as base64 JSON (see the size limits above).
- The scorecard phrases are generated once per session and cached on the session.
