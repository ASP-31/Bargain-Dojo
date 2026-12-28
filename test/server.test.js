// Full-loop tests against a local mock of the Sarvam API (no real key or credits needed).
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

const mock = { requests: [], failStt: 0 };

function classify(text) {
  if (text.includes('gibberish')) return 'not json at all';
  if (text.includes('nulloffer')) return { offer: null, intent: 'offer', polite: false };
  if (text.includes('enpathu')) return { offer: 80, intent: 'offer', polite: true };
  if (text.includes('thonnooru')) return { offer: 90, intent: 'offer', polite: false };
  if (text.includes('noothi arupathu')) return { offer: 160, intent: 'offer', polite: true };
  if (text.includes('nooru')) return { offer: 100, intent: 'offer', polite: false };
  if (text.includes('ok')) return { offer: null, intent: 'accept', polite: true };
  return { offer: null, intent: 'chat', polite: false };
}

function startMock() {
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const raw = Buffer.concat(chunks).toString('utf8');
    mock.requests.push({ path: req.url, raw });
    const send = (status, obj) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(obj));
    };
    if (req.url === '/speech-to-text') {
      if (mock.failStt > 0) {
        mock.failStt--;
        return send(500, { error: 'boom' });
      }
      return send(200, { transcript: 'enpathu roopaykku pokumo', language_code: 'ml-IN' });
    }
    if (req.url === '/text-to-speech') {
      const body = JSON.parse(raw);
      return send(200, { request_id: 'tts', audios: [Buffer.from(`mp3:${body.speaker}:${body.text}`).toString('base64')] });
    }
    if (req.url === '/v2/chat/completions') {
      const body = JSON.parse(raw);
      const sys = body.messages[0].content;
      let content;
      if (sys.includes('You classify what a customer says')) {
        const match = /Customer's last message: "([\s\S]*)"/.exec(body.messages[1].content);
        content = JSON.stringify(classify(match ? match[1] : ''));
      } else if (sys.includes('Malayalam tutor')) {
        content = JSON.stringify({
          phrases: [
            { malayalam: 'ദയവായി കുറച്ച് കുറയ്ക്കൂ.', roman: 'Dayavayi kurachu kuraykku.', english: 'Please reduce it a little.' },
            { malayalam: 'നൂറ് രൂപയ്ക്ക് പോരെ?', roman: 'Nooru roopaykku pore?', english: "Wouldn't a hundred rupees do?" },
          ],
        });
      } else {
        content = JSON.stringify({
          malayalam: 'ശരി, അതു തന്നെ തരൂ.',
          roman: 'Sheri, athu thanne tharu.',
          english: 'Okay, give that itself.',
        });
      }
      return send(200, { choices: [{ message: { role: 'assistant', content } }] });
    }
    send(404, { error: 'not found' });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

let mockServer;
let appServer;
let base;
let helpers;

before(async () => {
  mockServer = await startMock();
  process.env.SARVAM_BASE_URL = `http://127.0.0.1:${mockServer.address().port}`;
  process.env.SARVAM_API_KEY = 'test-key';
  process.env.SESSION_TTL_MS = '1000';
  process.env.MAX_TURNS_PER_SESSION = '3';
  process.env.RATE_LIMIT_PAID_PER_MIN = '8';
  const mod = await import('../server.js');
  helpers = { validReading: mod.validReading, validLine: mod.validLine, resetRateLimits: mod.resetRateLimits };
  const { extractJSON, resetDailyPaidCalls, dailyPaidCap } = await import('../src/sarvam.js');
  helpers.extractJSON = extractJSON;
  helpers.resetDailyPaidCalls = resetDailyPaidCalls;
  helpers.dailyPaidCap = dailyPaidCap;
  appServer = await new Promise((resolve) => {
    const s = mod.app.listen(0, '127.0.0.1', () => resolve(s));
  });
  base = `http://127.0.0.1:${appServer.address().port}`;
});

beforeEach(() => {
  helpers.resetRateLimits();
  helpers.resetDailyPaidCalls();
});

after(() => {
  appServer?.close();
  mockServer?.close();
});

async function call(method, url, body) {
  const res = await fetch(base + url, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, data: await res.json() };
}

async function newGame(seller = 'auto') {
  const r = await call('POST', '/api/session', { seller });
  assert.equal(r.status, 200);
  return r.data;
}

test('sellers list exposes no private fields', async () => {
  const r = await call('GET', '/api/sellers');
  assert.equal(r.status, 200);
  assert.equal(r.data.length, 2);
  const raw = JSON.stringify(r.data);
  for (const secret of ['minPrice', 'persona', 'voice', 'hints', 'repeatLine']) {
    assert.equal(raw.includes(secret), false, `${secret} leaked`);
  }
});

test('full auto haggle: offer 80 -> counter 100 -> offer 90 -> deal at 90 -> scorecard', async () => {
  const start = await newGame('auto');
  assert.match(start.sessionId, /^[0-9a-f-]{36}$/);
  assert.equal(start.state.currentPrice, 120);
  assert.equal(start.state.patience, 100);
  assert.match(start.audio, /^data:audio\/mpeg;base64,/);
  assert.equal(start.opening.malayalam.length > 0, true);
  assert.equal(JSON.stringify(start).includes('minPrice'), false);

  // Voice path: audio goes through STT, then the same turn pipeline.
  mock.requests.length = 0;
  const audio = `data:audio/webm;base64,${Buffer.from('pretend-webm-audio-bytes').toString('base64')}`;
  const t1 = await call('POST', '/api/turn', { sessionId: start.sessionId, audio });
  assert.equal(t1.status, 200);
  assert.equal(t1.data.transcript, 'enpathu roopaykku pokumo');
  assert.deepEqual(t1.data.reading, { offer: 80, intent: 'offer', polite: true });
  assert.equal(t1.data.action, 'counter');
  assert.equal(t1.data.state.currentPrice, 100);
  assert.equal(t1.data.state.patience, 95);
  assert.ok(t1.data.reply.malayalam && t1.data.reply.roman && t1.data.reply.english);
  const sttReq = mock.requests.find((r) => r.path === '/speech-to-text');
  assert.ok(sttReq, 'STT was not called');
  assert.match(sttReq.raw, /saaras:v4/);
  assert.match(sttReq.raw, /ml-IN/);
  const ttsReq = mock.requests.find((r) => r.path === '/text-to-speech');
  assert.match(ttsReq.raw, /bulbul:v4-flash/);
  assert.match(ttsReq.raw, /midhun_ml_companion/);

  const t2 = await call('POST', '/api/turn', { sessionId: start.sessionId, text: 'thonnooru roopaykku tharaam' });
  assert.equal(t2.status, 200);
  assert.equal(t2.data.action, 'accept');
  assert.equal(t2.data.state.status, 'won');
  assert.equal(t2.data.state.finalPrice, 90);
  assert.equal(t2.data.state.currentPrice, 100);

  const score = await call('GET', `/api/score/${start.sessionId}`);
  assert.equal(score.status, 200);
  assert.equal(score.data.outcome, 'won');
  assert.equal(score.data.finalPrice, 90);
  assert.equal(score.data.saved, 30);
  assert.equal(score.data.phrases.length, 2);
  assert.equal(JSON.stringify(score.data).includes('minPrice'), false);

  const afterEnd = await call('POST', '/api/action', { sessionId: start.sessionId, action: 'deal' });
  assert.equal(afterEnd.status, 409);
});

test('hints cycle through the seller phrases', async () => {
  const start = await newGame('auto');
  const h1 = await call('GET', `/api/hint/${start.sessionId}`);
  const h2 = await call('GET', `/api/hint/${start.sessionId}`);
  assert.equal(h1.status, 200);
  assert.ok(h1.data.malayalam && h1.data.roman && h1.data.english);
  assert.notEqual(h1.data.malayalam, h2.data.malayalam);
});

test('invalid model output asks the player to repeat with no state change', async () => {
  const start = await newGame('auto');
  for (const text of ['gibberish', 'nulloffer']) {
    const r = await call('POST', '/api/turn', { sessionId: start.sessionId, text });
    assert.equal(r.status, 200);
    assert.equal(r.data.retry, true);
    assert.equal(r.data.state.currentPrice, 120);
    assert.equal(r.data.state.patience, 100);
    assert.equal(r.data.state.status, 'active');
    assert.ok(r.data.reply.malayalam.length > 0);
    assert.match(r.data.audio, /^data:audio\/mpeg;base64,/);
  }
});

test('walk away: first time calls back with ₹10 off, second time ends the game', async () => {
  const start = await newGame('auto');
  const w1 = await call('POST', '/api/action', { sessionId: start.sessionId, action: 'walk' });
  assert.equal(w1.status, 200);
  assert.equal(w1.data.action, 'callback');
  assert.equal(w1.data.state.currentPrice, 110);
  assert.equal(w1.data.state.status, 'active');

  const w2 = await call('POST', '/api/action', { sessionId: start.sessionId, action: 'walk' });
  assert.equal(w2.data.action, 'walked');
  assert.equal(w2.data.state.status, 'walked');

  const score = await call('GET', `/api/score/${start.sessionId}`);
  assert.equal(score.data.outcome, 'walked');
  assert.equal(score.data.finalPrice, null);
  assert.equal(score.data.saved, 0);
  assert.equal(score.data.phrases.length, 2);
});

test('fish seller works and the hidden minimum never reaches the LLM', async () => {
  const start = await newGame('fish');
  assert.equal(start.state.currentPrice, 200);
  mock.requests.length = 0;

  const t1 = await call('POST', '/api/turn', { sessionId: start.sessionId, text: 'noothi arupathu roopaykku tharumo' });
  assert.equal(t1.data.action, 'counter');
  assert.equal(t1.data.state.currentPrice, 180);
  assert.equal(t1.data.state.patience, 95); // counter -10, polite +5

  const deal = await call('POST', '/api/action', { sessionId: start.sessionId, action: 'deal' });
  assert.equal(deal.data.state.status, 'won');
  assert.equal(deal.data.state.finalPrice, 180);

  const score = await call('GET', `/api/score/${start.sessionId}`);
  assert.equal(score.data.saved, 20);
  assert.equal(score.data.outcome, 'won');

  for (const req of mock.requests) {
    // Compare against prompts only: max_tokens in the request envelope can contain "150" by accident.
    const promptText = req.path === '/v2/chat/completions' ? JSON.stringify(JSON.parse(req.raw).messages) : req.raw;
    assert.equal(promptText.includes('150'), false, `fish minimum leaked in ${req.path}: ${promptText.slice(0, 200)}`);
    assert.equal(promptText.includes('minPrice'), false, `minPrice leaked in ${req.path}`);
  }
  for (const body of [start, t1.data, deal.data, score.data]) {
    const raw = JSON.stringify(body);
    assert.equal(raw.includes('150'), false, 'fish minimum leaked to the client');
    assert.equal(raw.includes('minPrice'), false, 'minPrice leaked to the client');
  }
});

test('upstream failure retries once, returns 502, and leaves state untouched', async () => {
  const start = await newGame('auto');
  mock.requests.length = 0;
  mock.failStt = 2;
  const audio = `data:audio/webm;base64,${Buffer.from('pretend-webm-audio-bytes').toString('base64')}`;
  const r = await call('POST', '/api/turn', { sessionId: start.sessionId, audio });
  assert.equal(r.status, 502);
  assert.equal(mock.requests.filter((q) => q.path === '/speech-to-text').length, 2);

  const hint = await call('GET', `/api/hint/${start.sessionId}`);
  assert.equal(hint.status, 200);
  const t = await call('POST', '/api/turn', { sessionId: start.sessionId, text: 'enpathu' });
  assert.equal(t.status, 200);
  assert.equal(t.data.state.patience, 95);
  assert.equal(t.data.state.currentPrice, 100);
});

test('input validation: unknown session, bad action, unknown seller, score before end', async () => {
  const unknown = await call('POST', '/api/turn', { sessionId: 'nope', text: 'hi' });
  assert.equal(unknown.status, 404);

  const start = await newGame('auto');
  assert.equal((await call('POST', '/api/action', { sessionId: start.sessionId, action: 'fly' })).status, 400);
  assert.equal((await call('POST', '/api/session', { seller: 'constructor' })).status, 400);
  assert.equal((await call('POST', '/api/turn', { sessionId: start.sessionId })).status, 400);
  assert.equal((await call('GET', `/api/score/${start.sessionId}`)).status, 409);
});

test('per-IP rate limit rejects paid calls with 429 once the budget is spent', async () => {
  // RATE_LIMIT_PAID_PER_MIN is 8 in tests; invalid actions still count against the paid bucket.
  for (let i = 0; i < 8; i++) {
    const r = await call('POST', '/api/action', { sessionId: 'nope', action: 'fly' });
    assert.equal(r.status, 404);
  }
  mock.requests.length = 0;
  const blocked = await call('POST', '/api/session', { seller: 'auto' });
  assert.equal(blocked.status, 429);
  assert.match(blocked.data.error, /Too many requests/);
  assert.equal(mock.requests.length, 0, 'rate-limited request must not reach Sarvam');
  // Cheap read endpoints still work inside the wider API budget.
  assert.equal((await call('GET', '/api/sellers')).status, 200);
});

test('turn limit ends the haggle and blocks further paid turns', async () => {
  const start = await newGame('auto'); // MAX_TURNS_PER_SESSION is 3 in tests
  for (let i = 0; i < 3; i++) {
    const r = await call('POST', '/api/turn', { sessionId: start.sessionId, text: 'vanakkam' });
    assert.equal(r.status, 200);
    assert.equal(r.data.state.status, 'active');
  }
  mock.requests.length = 0;
  const over = await call('POST', '/api/turn', { sessionId: start.sessionId, text: 'vanakkam' });
  assert.equal(over.status, 409);
  assert.equal(over.data.code, 'turn_limit');
  assert.equal(mock.requests.length, 0, 'turn-limited request must not reach Sarvam');
  const acted = await call('POST', '/api/action', { sessionId: start.sessionId, action: 'walk' });
  assert.equal(acted.status, 409);

  const score = await call('GET', `/api/score/${start.sessionId}`);
  assert.equal(score.status, 200);
  assert.equal(score.data.outcome, 'walked');
  assert.equal(score.data.turns, 3);
});

test('oversized audio is rejected before any Sarvam call and the turn is not charged', async () => {
  const start = await newGame('auto');
  mock.requests.length = 0;
  const big = `data:audio/webm;base64,${Buffer.alloc(2_000_001).toString('base64')}`;
  const r = await call('POST', '/api/turn', { sessionId: start.sessionId, audio: big });
  assert.equal(r.status, 413);
  assert.equal(mock.requests.length, 0);
  const huge = await call('POST', '/api/turn', { sessionId: start.sessionId, text: 'x'.repeat(3_200_000) });
  assert.equal(huge.status, 413);
  assert.match(huge.data.error, /too large/i);
  assert.equal(mock.requests.length, 0);

  // Game state untouched: a normal (tiny) recording still works.
  const ok = await call('POST', '/api/turn', { sessionId: start.sessionId, audio: `data:audio/webm;base64,${Buffer.from('tiny-clip').toString('base64')}` });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.state.currentPrice, 100);
});

test('sessions expire after inactivity', async () => {
  const start = await newGame('auto');
  await new Promise((r) => setTimeout(r, 1150)); // SESSION_TTL_MS is 1000 in tests
  const hint = await call('GET', `/api/hint/${start.sessionId}`);
  assert.equal(hint.status, 404);
  assert.match(hint.data.error, /expired/);
  const turn = await call('POST', '/api/turn', { sessionId: start.sessionId, text: 'hi' });
  assert.equal(turn.status, 404);
});

test('global daily cap stops all paid Sarvam calls with a clear message', async () => {
  const saved = process.env.DAILY_PAID_CAP;
  try {
    delete process.env.DAILY_PAID_CAP;
    assert.equal(helpers.dailyPaidCap(), 600, 'default cap is 600 paid calls per day');

    process.env.DAILY_PAID_CAP = '2';
    helpers.resetDailyPaidCalls();
    const start = await newGame('auto'); // paid call 1: opening TTS
    const statusOpen = await call('GET', '/api/status');
    assert.deepEqual(statusOpen.data, { closed: false, paidCallsToday: 1, dailyCap: 2 });

    // A text turn costs up to three paid calls (classifier, dialogue, TTS). Only the
    // classifier (paid call 2) fits in the budget; the turn must then fail cleanly.
    mock.requests.length = 0;
    const blockedTurn = await call('POST', '/api/turn', { sessionId: start.sessionId, text: 'enpathu roopaykku pokumo' });
    assert.equal(blockedTurn.status, 503);
    assert.equal(blockedTurn.data.error, 'The dojo is closed for today.');
    assert.equal(blockedTurn.data.code, 'daily_cap');
    assert.equal(mock.requests.length, 1, 'dialogue and TTS must not be called once the cap is hit');

    const statusClosed = await call('GET', '/api/status');
    assert.deepEqual(statusClosed.data, { closed: true, paidCallsToday: 2, dailyCap: 2 });

    // Every user is now blocked before any upstream request leaves the server.
    mock.requests.length = 0;
    const blockedSession = await call('POST', '/api/session', { seller: 'fish' });
    assert.equal(blockedSession.status, 503);
    assert.equal(blockedSession.data.error, 'The dojo is closed for today.');
    assert.equal(blockedSession.data.code, 'daily_cap');
    const blockedAgain = await call('POST', '/api/turn', { sessionId: start.sessionId, text: 'hi' });
    assert.equal(blockedAgain.status, 503);
    assert.equal(mock.requests.length, 0, 'no Sarvam request may leave after the cap is spent');

    // The failed turn left game state untouched, and free local routes still work.
    assert.equal((await call('GET', `/api/hint/${start.sessionId}`)).status, 200);
    assert.equal((await call('GET', `/api/score/${start.sessionId}`)).status, 409);
  } finally {
    if (saved === undefined) delete process.env.DAILY_PAID_CAP;
    else process.env.DAILY_PAID_CAP = saved;
    helpers.resetDailyPaidCalls();
  }
});

test('validators reject malformed model output', () => {
  const { validReading, validLine, extractJSON } = helpers;
  assert.deepEqual(validReading({ offer: 80, intent: 'offer', polite: true }), { offer: 80, intent: 'offer', polite: true });
  assert.deepEqual(validReading({ offer: null, intent: 'chat', polite: false }), { offer: null, intent: 'chat', polite: false });
  assert.equal(validReading({ offer: null, intent: 'offer', polite: true }), null);
  assert.equal(validReading({ offer: '80', intent: 'offer', polite: true }), null);
  assert.equal(validReading({ offer: 80, intent: 'offer', polite: 'yes' }), null);
  assert.equal(validReading({ offer: 80, intent: 'shout', polite: true }), null);
  assert.equal(validReading(null), null);
  assert.equal(validReading([1]), null);

  const good = { malayalam: 'ശരി.', roman: 'Sheri.', english: 'Okay.' };
  assert.deepEqual(validLine(good), good);
  assert.equal(validLine({ ...good, english: '  ' }), null);
  assert.equal(validLine({ ...good, malayalam: 'Sheri' }), null, 'Malayalam must be in Malayalam script');

  assert.deepEqual(extractJSON('```json\n{"a":1}\n```'), { a: 1 });
  assert.deepEqual(extractJSON('Here you go: {"a":2} done'), { a: 2 });
  assert.throws(() => extractJSON('no json here'));
});
