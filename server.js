import express from 'express';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { SELLERS, DEFAULT_SELLER, publicSeller } from './src/sellers.js';
import { createState, publicState, resolveTurn, applyAction } from './src/priceEngine.js';
import { transcribe, chatJSON, speak, paidBudget } from './src/sarvam.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
try {
  process.loadEnvFile(path.join(ROOT, '.env'));
} catch {
  // no .env file: rely on the real environment
}

const app = express();
app.disable('x-powered-by');
// One reverse proxy hop (Render/nginx) in front, so req.ip is the real client for rate limiting.
app.set('trust proxy', 1);
// 25 s of audio is ~200 KB as webm/opus, and the client sends it base64 in JSON.
app.use(express.json({ limit: '3mb' }));
app.use(express.static(path.join(ROOT, 'public')));

function envNumber(name, fallback) {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

const SESSION_TTL_MS = envNumber('SESSION_TTL_MS', 60 * 60 * 1000);
const MAX_TURNS = envNumber('MAX_TURNS_PER_SESSION', 24);
const MAX_AUDIO_BYTES = 2_000_000;
const RATE_API_PER_MIN = envNumber('RATE_LIMIT_API_PER_MIN', 60);
const RATE_PAID_PER_MIN = envNumber('RATE_LIMIT_PAID_PER_MIN', 15);

// Sessions live in memory (single always-on process); expired ones are swept lazily and by timer.
const sessions = new Map();

// ---------- rate limiting (in-memory, per IP) ----------
// ponytail: per-process fixed windows; move to Redis if we ever run more than one instance.
const apiHits = new Map();
const paidHits = new Map();

function hit(map, key, limit, windowMs = 60_000) {
  const now = Date.now();
  let b = map.get(key);
  if (!b || now >= b.resetAt) {
    b = { count: 0, resetAt: now + windowMs };
    map.set(key, b);
  }
  b.count++;
  return { allowed: b.count <= limit, retryAfter: Math.max(1, Math.ceil((b.resetAt - now) / 1000)) };
}

function rateLimit(map, limit) {
  return (req, res, next) => {
    const { allowed, retryAfter } = hit(map, req.ip || 'unknown', limit);
    if (!allowed) {
      res.set('Retry-After', String(retryAfter));
      return res.status(429).json({ error: 'Too many requests. Please wait a minute and try again.' });
    }
    next();
  };
}

export function resetRateLimits() {
  apiHits.clear();
  paidHits.clear();
}

const apiLimiter = rateLimit(apiHits, RATE_API_PER_MIN);
const paidLimiter = rateLimit(paidHits, RATE_PAID_PER_MIN);

setInterval(() => {
  const now = Date.now();
  for (const [id, s] of sessions) if (now - s.lastActive > SESSION_TTL_MS) sessions.delete(id);
  for (const map of [apiHits, paidHits]) for (const [k, b] of map) if (now >= b.resetAt) map.delete(k);
}, 60_000).unref();

const INTENTS = new Set(['offer', 'accept', 'walk', 'chat', 'insult']);
const MALAYALAM = /[\u0D00-\u0D7F]/;

// ---------- validation of model output ----------

export function validReading(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const { intent, offer, polite } = raw;
  if (!INTENTS.has(intent) || typeof polite !== 'boolean') return null;
  if (intent === 'offer') {
    if (typeof offer !== 'number' || !Number.isFinite(offer) || offer <= 0) return null;
    return { offer: Math.min(Math.round(offer), 1_000_000), intent, polite };
  }
  if (offer !== null && offer !== undefined && (typeof offer !== 'number' || !Number.isFinite(offer) || offer < 0)) {
    return null;
  }
  return { offer: null, intent, polite };
}

export function validLine(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const pick = (k) => (typeof raw[k] === 'string' ? raw[k].trim().slice(0, 300) : '');
  const malayalam = pick('malayalam');
  const roman = pick('roman');
  const english = pick('english');
  if (!malayalam || !roman || !english || !MALAYALAM.test(malayalam)) return null;
  return { malayalam, roman, english };
}

// ---------- prompts (never include seller.minPrice) ----------

function recentLines(session) {
  const lines = session.history.slice(-10).map((h) =>
    h.who === 'player' ? `Customer: ${h.text}` : `${session.seller.name}: ${h.malayalam}`
  );
  return lines.join('\n') || '(start of conversation)';
}

function parseMessages(session, transcript) {
  const price = session.state.currentPrice;
  const system = `You classify what a customer says while haggling over ${session.seller.item} in Kerala, India. The customer speaks Malayalam, Manglish (Malayalam written in Latin letters), English, or a mix of them. The seller's current price is ₹${price}.

Classify ONLY the customer's last message. Return ONLY one JSON object:
{"offer": <integer rupees or null>, "intent": "offer" | "accept" | "walk" | "chat" | "insult", "polite": <true | false>}

- "offer": the customer proposes a price. Set "offer" to that amount in rupees as an integer. Understand Malayalam number words: എൺപത് / enpathu = 80, തൊണ്ണൂറ് / thonnooru = 90, നൂറ് / nooru = 100, നൂറ്റി ഇരുപത് = 120, അമ്പത് / ambathu = 50, അറുപത് = 60, എഴുപത് = 70, ഇരുനൂറ് = 200, മുന്നൂറ് = 300. A bare number or amount ("enpathu", "80", "എൺപത്") is an offer. If the customer only asks the price ("എത്ര?", "how much?") that is "chat", not an offer.
- "accept": the customer agrees to pay the seller's current price ("ശരി", "sheri", "ok", "deal", "തരാം", "എടുക്കൂ", "വേണം" right after hearing the price). "offer" must be null.
- "walk": the customer refuses to buy, says they are leaving, or threatens to go elsewhere ("വേണ്ട", "പോകുന്നു", "പോട്ടെ", "no deal", "vere auto nokkaam"). "offer" must be null.
- "insult": the customer abuses, mocks or threatens the seller. "offer" must be null.
- "chat": greetings, questions, small talk, jokes, anything else. "offer" must be null.
- "polite": true when the customer is respectful or softens the request — uses words like ദയവായി, please, ചേട്ടാ, ചേച്ചി, സാറേ, നന്ദി, thanks, അല്ലേ — or a gentle tone. Insults and rude demands are false.

Rules:
- If the customer names any amount of money (even with "okay", "please" or "fine", e.g. "ninety rupees okay?"), it is "offer" with that amount. Use "accept" only when they agree without naming their own amount.
- Use the earlier lines only as context to understand the last message.
- Never treat the seller's price as the customer's offer.
- If the customer offers more than the current price, still use "offer" with their number.
- Output nothing except the JSON object.

Examples:
ചേട്ടാ, എൺപത് രൂപയ്ക്ക് പോകുമോ? → {"offer": 80, "intent": "offer", "polite": true}
nooru roopa, adhukkal kooduthalilla → {"offer": 100, "intent": "offer", "polite": false}
എത്ര രൂപയാ? → {"offer": null, "intent": "chat", "polite": false}
ശരി ശരി, വരൂ (seller's price is ₹100) → {"offer": null, "intent": "accept", "polite": true}
വേണ്ട, ഞാൻ വേറെ ഓട്ടോ നോക്കാം → {"offer": null, "intent": "walk", "polite": false}
നീ ഒരു കള്ളനാണ് → {"offer": null, "intent": "insult", "polite": false}
എന്തുണ്ട് വിശേഷം? → {"offer": null, "intent": "chat", "polite": true}`;
  return [
    { role: 'system', content: system },
    {
      role: 'user',
      content: `Recent conversation:\n${recentLines(session)}\n\nCustomer's last message: "${transcript}"\n\nReturn the JSON object.`,
    },
  ];
}

function directive(action, state) {
  const price = state.currentPrice;
  const angry = state.patience <= 40 ? ' You are visibly irritated now — let it show.' : '';
  switch (action) {
    case 'accept':
      return `You ACCEPT the deal. The final price is ₹${state.finalPrice} (the customer pays ₹${state.finalPrice}). Confirm the deal happily, say the amount in Malayalam words, and send them off warmly.`;
    case 'counter':
      return `You REJECT the customer's offer and COUNTER with ₹${price}. State ₹${price} firmly as your new price.${angry}`;
    case 'lowball':
      return `The customer's offer was far too low. Scoff at it and stand firm at ₹${price}.${angry}`;
    case 'insult':
      return `The customer insulted you. React angrily, demand respect, and do not lower your price (it is still ₹${price}).`;
    case 'chat':
      return `Answer the customer naturally in character. Your price is still ₹${price}.`;
    case 'callback':
      return `The customer is walking away. Call them back and offer a lower price of ₹${price}. Sound reluctant, as if you are doing them a big favour.`;
    case 'walked':
      return `The customer has walked away and the haggle is over. Shrug and mutter one short line in character.`;
    case 'gameover':
      return `You have lost all patience. Throw the customer out — angry and dramatic, but not vulgar.`;
    default:
      return `Respond in character. Your price is ₹${price}.`;
  }
}

function dialogueMessages(session, result, situation) {
  const s = session.seller;
  const system = `${s.persona}

You are haggling with a customer who is learning Malayalam. The price is NOT yours to decide: it has already been decided for you. Speak ONLY the line you are told to say, and use exactly the price you are given.

Reply with ONLY one JSON object, no other text:
{"malayalam": "...", "roman": "...", "english": "..."}

- malayalam: your spoken line in Malayalam script, colloquial and natural, 1-2 short sentences (under 20 words). Write every number as Malayalam words in Malayalam script (e.g. എൺപത് = 80, നൂറ്റി ഇരുപത് = 120), never digits.
- roman: the same line in Latin letters (Manglish), easy for a learner to read aloud.
- english: natural English translation of your line.`;
  const user = `Recent conversation:\n${recentLines(session)}\n\nNow: ${situation}\n\nYour orders: ${directive(result.action, result.state)}\nYour patience right now: ${result.state.patience}/100 (below 40 you are visibly irritated, near 0 you are about to explode).\n\nSay your line as the JSON object.`;
  return [
    { role: 'system', content: system },
    { role: 'user', content: user },
  ];
}

function coachMessages(session, base) {
  const said = session.history
    .filter((h) => h.who === 'player')
    .map((h, i) => `${i + 1}. ${h.text}`)
    .join('\n') || '(nothing — the learner finished without saying a word)';
  const outcome =
    base.outcome === 'won'
      ? `The learner agreed to pay ₹${base.finalPrice}; the seller had asked ₹${base.askingPrice}, so the learner saved ₹${base.saved}.`
      : base.outcome === 'walked'
        ? `The learner walked away without buying; the seller was at ₹${session.state.currentPrice}.`
        : `The seller lost patience and threw the learner out; the price was ₹${session.state.currentPrice}.`;
  const system = `You are a warm, practical Malayalam tutor for newcomers in Kerala. A learner just practised haggling in a role-play game. Give them exactly TWO short spoken Malayalam phrases to practise for next time, based on what they actually said and how the haggle went (for example: a polite way to make a lower offer, a firm but respectful way to refuse, or a friendlier opening line).

Reply with ONLY one JSON object:
{"phrases": [{"malayalam": "...", "roman": "...", "english": "..."}, {"malayalam": "...", "roman": "...", "english": "..."}]}

- malayalam: colloquial spoken Malayalam in Malayalam script, at most 10 words.
- roman: the same phrase in Latin letters (Manglish), easy to read aloud.
- english: what the phrase means in English.
- The two phrases must be different from each other.`;
  const user = `Seller: ${session.seller.name} (${session.seller.role}). Selling: ${session.seller.item}, starting at ₹${session.seller.askingPrice}.
Outcome: ${outcome}
What the learner said:
${said}

Give the two phrases as JSON.`;
  return [
    { role: 'system', content: system },
    { role: 'user', content: user },
  ];
}

// ---------- helpers ----------

function upstreamFail(res, err) {
  if (err?.code === 'daily_cap') {
    // Seconds until the UTC day (and the budget) rolls over.
    const retryAfter = Math.max(1, 86400 - Math.floor((Date.now() % 86_400_000) / 1000));
    res.set('Retry-After', String(retryAfter));
    return res.status(503).json({ error: 'The dojo is closed for today.', code: 'daily_cap' });
  }
  console.error('[upstream]', err?.message || err);
  if (String(err?.message).includes('SARVAM_API_KEY')) {
    return res.status(500).json({ error: 'Server is not configured: SARVAM_API_KEY is missing.' });
  }
  res.status(502).json({ error: 'The seller could not be reached. Please try again.' });
}

function findSession(req, res) {
  const id = req.body?.sessionId ?? req.params.sessionId;
  const s = typeof id === 'string' ? sessions.get(id) : undefined;
  if (!s || Date.now() - s.lastActive > SESSION_TTL_MS) {
    if (s) sessions.delete(id);
    res.status(404).json({ error: 'Session not found or expired. Start a new game.' });
    return null;
  }
  s.lastActive = Date.now();
  return s;
}

function remember(session, playerText, line) {
  session.history.push({ who: 'player', text: playerText }, { who: 'seller', ...line });
  if (session.history.length > 24) session.history.splice(0, session.history.length - 24);
}

async function say(session, line) {
  return speak(line.malayalam, { speaker: session.seller.voice, pace: session.seller.pace });
}

async function sellerLine(session, result, situation) {
  const messages = dialogueMessages(session, result, situation);
  for (let attempt = 0; attempt < 2; attempt++) {
    const raw = await chatJSON(messages, { temperature: 0.8, maxTokens: 300 });
    const line = validLine(raw);
    if (line) return line;
    messages.push(
      { role: 'assistant', content: JSON.stringify(raw) },
      {
        role: 'user',
        content: 'That was not valid. Reply with ONLY the JSON object {"malayalam": "...", "roman": "...", "english": "..."} — three non-empty strings, with Malayalam written in Malayalam script.',
      }
    );
  }
  throw new Error('Seller dialogue was not valid JSON');
}

async function replyRepeat(session, res, base) {
  const audio = await say(session, session.seller.repeatLine);
  res.json({
    ...base,
    retry: true,
    reply: session.seller.repeatLine,
    audio,
    state: publicState(session.state),
  });
}

function scoreBase(session) {
  const st = session.state;
  const won = st.status === 'won';
  return {
    outcome: st.status,
    askingPrice: st.askingPrice,
    finalPrice: won ? st.finalPrice : null,
    lastPrice: st.currentPrice,
    saved: won ? st.askingPrice - st.finalPrice : 0,
    patience: st.patience,
    turns: session.turns,
  };
}

function turnLimitReached(session, res) {
  if (session.turns < MAX_TURNS) return false;
  session.state = { ...session.state, status: 'walked' };
  res.status(409).json({ error: 'This haggle hit the turn limit. Start a new game.', code: 'turn_limit' });
  return true;
}

// ---------- routes ----------

app.use('/api', apiLimiter);

app.get('/api/sellers', (_req, res) => {
  res.json(Object.values(SELLERS).map(publicSeller));
});

app.get('/api/status', (_req, res) => {
  const { closed, paidCallsToday, dailyCap } = paidBudget();
  res.json({ closed, paidCallsToday, dailyCap });
});

app.post('/api/session', paidLimiter, async (req, res) => {
  const id = req.body?.seller ?? DEFAULT_SELLER;
  const seller = typeof id === 'string' && Object.hasOwn(SELLERS, id) ? SELLERS[id] : null;
  if (!seller) return res.status(400).json({ error: 'Unknown seller.' });
  try {
    const audio = await say({ seller }, seller.opening);
    const state = createState(seller);
    const sessionId = crypto.randomUUID();
    sessions.set(sessionId, {
      id: sessionId,
      seller,
      state,
      history: [{ who: 'seller', ...seller.opening }],
      hintIndex: 0,
      score: null,
      busy: false,
      turns: 0,
      lastActive: Date.now(),
    });
    res.json({ sessionId, seller: publicSeller(seller), opening: seller.opening, audio, state: publicState(state) });
  } catch (err) {
    upstreamFail(res, err);
  }
});

app.post('/api/turn', paidLimiter, async (req, res) => {
  const { audio, text } = req.body ?? {};
  const session = findSession(req, res);
  if (!session) return;
  if (session.state.status !== 'active') return res.status(409).json({ error: 'This haggle is over. Start a new game.' });
  if (session.busy) return res.status(409).json({ error: 'The seller is still replying.' });
  if (turnLimitReached(session, res)) return;

  const typed = typeof text === 'string' ? text.trim().slice(0, 300) : '';
  let audioBuf = null;
  let mime = '';
  if (typeof audio === 'string' && audio.startsWith('data:')) {
    const comma = audio.indexOf(',');
    const meta = comma > 0 ? audio.slice(5, comma) : '';
    if (meta.endsWith(';base64')) {
      audioBuf = Buffer.from(audio.slice(comma + 1), 'base64');
      mime = meta.slice(0, -';base64'.length).split(';')[0] || 'audio/webm';
    }
  }
  if (audioBuf && audioBuf.length > MAX_AUDIO_BYTES) {
    return res.status(413).json({ error: 'Recording is too large. Keep it under 25 seconds.' });
  }
  if (!typed && !(audioBuf && audioBuf.length > 0)) {
    return res.status(400).json({ error: 'No audio or text received.' });
  }

  session.busy = true;
  try {
    const transcript = typed || (await transcribe(audioBuf, mime));
    if (!transcript) return await replyRepeat(session, res, { transcript: '' });

    const reading = validReading(await chatJSON(parseMessages(session, transcript), { temperature: 0.1, maxTokens: 150 }));
    if (!reading) return await replyRepeat(session, res, { transcript });

    // Work on a candidate state; only commit once the reply is ready, so a failed
    // turn leaves the game exactly where it was.
    const result = resolveTurn(session.state, reading);
    const line = await sellerLine(session, result, `The customer just said: "${transcript}"`);
    const audioUrl = await say(session, line);

    session.state = result.state;
    session.turns++;
    remember(session, transcript, line);
    res.json({
      transcript,
      reading,
      action: result.action,
      reply: line,
      audio: audioUrl,
      state: publicState(result.state),
    });
  } catch (err) {
    upstreamFail(res, err);
  } finally {
    session.busy = false;
  }
});

app.post('/api/action', paidLimiter, async (req, res) => {
  const { action } = req.body ?? {};
  const session = findSession(req, res);
  if (!session) return;
  if (action !== 'deal' && action !== 'walk') return res.status(400).json({ error: 'Action must be "deal" or "walk".' });
  if (session.state.status !== 'active') return res.status(409).json({ error: 'This haggle is over. Start a new game.' });
  if (session.busy) return res.status(409).json({ error: 'The seller is still replying.' });
  if (turnLimitReached(session, res)) return;

  session.busy = true;
  try {
    const result = applyAction(session.state, action);
    const situation =
      action === 'deal'
        ? 'The customer has just pressed the DEAL button, accepting your current price.'
        : 'The customer has just pressed the WALK AWAY button and started to leave.';
    const line = await sellerLine(session, result, situation);
    const audioUrl = await say(session, line);

    session.state = result.state;
    session.turns++;
    remember(session, action === 'deal' ? 'Deal.' : 'Walked away.', line);
    res.json({ action: result.action, reply: line, audio: audioUrl, state: publicState(result.state) });
  } catch (err) {
    upstreamFail(res, err);
  } finally {
    session.busy = false;
  }
});

app.get('/api/hint/:sessionId', (req, res) => {
  const session = findSession(req, res);
  if (!session) return;
  const hints = session.seller.hints;
  res.json(hints[session.hintIndex++ % hints.length]);
});

app.get('/api/score/:sessionId', paidLimiter, async (req, res) => {
  const session = findSession(req, res);
  if (!session) return;
  if (session.state.status === 'active') return res.status(409).json({ error: 'Finish the haggle to see your scorecard.' });
  if (session.score) return res.json(session.score);

  const base = scoreBase(session);
  let phrases = null;
  try {
    const raw = await chatJSON(coachMessages(session, base), { temperature: 0.5, maxTokens: 400 });
    const list = Array.isArray(raw?.phrases) ? raw.phrases.map(validLine).filter(Boolean) : [];
    if (list.length === 2) phrases = list;
  } catch (err) {
    console.error('[coach]', err?.message || err);
  }
  session.score = { ...base, phrases: phrases || session.seller.hints.slice(0, 2) };
  res.json(session.score);
});

app.use('/api', (_req, res) => res.status(404).json({ error: 'Not found' }));

// Body-parser failures should come back as JSON, not an HTML error page.
app.use((err, _req, res, next) => {
  if (err?.type === 'entity.too.large') {
    return res.status(413).json({ error: 'Request is too large. Keep recordings under 25 seconds.' });
  }
  if (err?.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid JSON body.' });
  next(err);
});

const PORT = process.env.PORT || 3000;
const isMain =
  process.argv[1] &&
  pathToFileURL(path.resolve(process.argv[1])).href.toLowerCase() === import.meta.url.toLowerCase();

if (isMain) {
  const server = app.listen(PORT, () => console.log(`Bargain Dojo → http://localhost:${PORT}`));
  server.on('error', (err) => {
    if (err.code === 'EADDRINUSE') {
      console.error(`Port ${PORT} is already in use. Is another Bargain Dojo server still running?`);
    } else {
      console.error(err.message);
    }
    process.exit(1);
  });

  let stopping = false;
  const shutdown = (signal) => {
    if (stopping) return;
    stopping = true;
    console.log(`\n${signal} received, closing server...`);
    server.close(() => process.exit(0));
    // Don't hang forever if a browser keeps a connection open.
    setTimeout(() => process.exit(0), 2000).unref();
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

export { app };
