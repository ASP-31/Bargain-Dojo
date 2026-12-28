// Every Sarvam API call lives here. Docs checked Dec 2026:
//   STT  POST /speech-to-text        multipart, model saaras:v4
//   Chat POST /v2/chat/completions   model sarvam-105b-conversations
//   TTS  POST /text-to-speech        model bulbul:v4-flash, speaker per seller
// Auth: api-subscription-key header. Key comes from SARVAM_API_KEY, never from code.

const baseUrl = () => (process.env.SARVAM_BASE_URL || 'https://api.sarvam.ai').replace(/\/+$/, '');
const STT_MODEL = 'saaras:v4';
const CHAT_MODEL = 'sarvam-105b-conversations';
const TTS_MODEL = 'bulbul:v4-flash';

const EXT_BY_MIME = {
  'audio/webm': 'webm',
  'video/webm': 'webm',
  'audio/ogg': 'ogg',
  'audio/opus': 'ogg',
  'audio/mp4': 'm4a',
  'audio/x-m4a': 'm4a',
  'audio/m4a': 'm4a',
  'audio/mpeg': 'mp3',
  'audio/mp3': 'mp3',
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'audio/wave': 'wav',
  'audio/aac': 'aac',
  'audio/flac': 'flac',
  'audio/amr': 'amr',
};

// Global daily budget of Sarvam requests across all users (in-memory, resets at UTC midnight).
// Every HTTP attempt counts, including retries, so wasted calls cannot slip past the cap.
const DEFAULT_DAILY_PAID_CAP = 600;
let paidCallsToday = 0;
let paidDay = '';

const utcDay = () => new Date().toISOString().slice(0, 10);

export function dailyPaidCap() {
  const raw = process.env.DAILY_PAID_CAP;
  if (raw === undefined || raw === '') return DEFAULT_DAILY_PAID_CAP;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : DEFAULT_DAILY_PAID_CAP;
}

// Rolls the counter over at UTC midnight and reports the current budget.
export function paidBudget() {
  const day = utcDay();
  if (day !== paidDay) {
    paidDay = day;
    paidCallsToday = 0;
  }
  const cap = dailyPaidCap();
  return { day, paidCallsToday, dailyCap: cap, closed: paidCallsToday >= cap };
}

export function resetDailyPaidCalls() {
  paidCallsToday = 0;
  paidDay = utcDay();
}

export function closedForToday() {
  return Object.assign(new Error('The dojo is closed for today.'), { code: 'daily_cap' });
}

function takePaidCall() {
  if (paidBudget().closed) throw closedForToday();
  paidCallsToday++;
}

// One retry on timeout / network error / 429 / 5xx. Other 4xx fail fast.
async function callSarvam(path, { headers = {}, body, timeoutMs = 20000 }) {
  const key = process.env.SARVAM_API_KEY;
  if (!key) throw new Error('SARVAM_API_KEY is not set. Add it to .env and restart.');
  let lastErr;
  for (let attempt = 0; attempt < 2; attempt++) {
    takePaidCall(); // throws before any HTTP request when the daily cap is spent
    try {
      const res = await fetch(`${baseUrl()}${path}`, {
        method: 'POST',
        headers: { 'api-subscription-key': key, ...headers },
        body,
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (res.ok) return res;
      const detail = await res.text().catch(() => '');
      lastErr = new Error(`Sarvam ${path} responded ${res.status}: ${detail.slice(0, 300)}`);
      if (res.status !== 429 && res.status < 500) break;
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr;
}

// audio: Buffer of recorded speech (webm/mp4/ogg/wav…). Returns transcript text.
// codemix keeps Malayalam in Malayalam script and English words in English.
export async function transcribe(audio, mimeType = 'audio/webm') {
  const clean = String(mimeType).split(';')[0].trim().toLowerCase() || 'audio/webm';
  const form = new FormData();
  form.append('file', new Blob([audio], { type: clean }), `clip.${EXT_BY_MIME[clean] || 'webm'}`);
  form.append('model', STT_MODEL);
  form.append('mode', 'codemix');
  form.append('language_code', 'ml-IN');
  const res = await callSarvam('/speech-to-text', { body: form, timeoutMs: 20000 });
  const data = await res.json();
  return String(data?.transcript || '').trim();
}

// messages: [{role, content}]. Returns the parsed JSON object the model replied with.
export async function chatJSON(messages, { temperature = 0.3, maxTokens = 400 } = {}) {
  const res = await callSarvam('/v2/chat/completions', {
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: CHAT_MODEL,
      messages,
      temperature,
      max_tokens: maxTokens,
      response_format: { type: 'json_object' },
    }),
    timeoutMs: 25000,
  });
  const data = await res.json();
  return extractJSON(data?.choices?.[0]?.message?.content);
}

// Returns a data URL the browser can play directly.
export async function speak(text, { speaker, pace = 1.0 } = {}) {
  if (!speaker) throw new Error('speak() needs a speaker');
  const res = await callSarvam('/text-to-speech', {
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      text: String(text).slice(0, 1000),
      language_code: 'ml-IN',
      model: TTS_MODEL,
      speaker,
      pace,
      output_audio_codec: 'mp3',
    }),
    timeoutMs: 20000,
  });
  const data = await res.json();
  const audio = data?.audios?.[0];
  if (!audio) throw new Error('Sarvam TTS returned no audio');
  return `data:audio/mpeg;base64,${audio}`;
}

export function extractJSON(text) {
  if (typeof text !== 'string' || !text.trim()) throw new Error('Model reply was empty');
  const trimmed = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim();
  const candidates = [trimmed];
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start !== -1 && end > start) candidates.push(text.slice(start, end + 1));
  for (const c of candidates) {
    try {
      return JSON.parse(c);
    } catch {
      // try next candidate
    }
  }
  throw new Error('Model reply was not valid JSON');
}
