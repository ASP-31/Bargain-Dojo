const $ = (id) => document.getElementById(id);
const SILENT_WAV = 'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA=';

const app = {
  sessionId: null,
  seller: null,
  busy: false,
  micReady: false,
  stream: null,
  recorder: null,
  chunks: [],
  recording: false,
  recordStarted: 0,
  maxTimer: null,
  shownPrice: null,
  micToken: 0,
  gameToken: 0,
};

const audio = new Audio();
audio.preload = 'auto';
let audioFinish = null;

// ---------- small helpers ----------

function el(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}

async function api(url, { method = 'GET', body } = {}) {
  let res;
  try {
    res = await fetch(url, {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw Object.assign(new Error('No connection. Check your network and try again.'), { status: 0 });
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw Object.assign(new Error(data.message || data.error || 'Something went wrong. Try again.'), { status: res.status, code: data.code });
  }
  return data;
}

let toastTimer;
function showToast(msg) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.add('hidden'), 4500);
}

function showScreen(name) {
  for (const id of ['home', 'game', 'score']) $(id).classList.toggle('hidden', id !== name);
  window.scrollTo(0, 0);
}

// ---------- audio playback ----------

function unlockAudio() {
  // Play a silent clip inside the click handler so later replies can autoplay on mobile.
  try {
    audio.src = SILENT_WAV;
    audio.play().catch(() => {});
  } catch { /* ignore */ }
}

function playAndWait(src) {
  if (audioFinish) audioFinish();
  return new Promise((resolve) => {
    let timer;
    const finish = () => {
      if (audioFinish !== finish) return;
      audioFinish = null;
      clearTimeout(timer);
      audio.onended = null;
      audio.onerror = null;
      resolve();
    };
    audioFinish = finish;
    audio.onended = finish;
    audio.onerror = finish;
    audio.src = src;
    audio.play().catch(finish);
    timer = setTimeout(finish, 30000);
  });
}

function stopAudio() {
  try { audio.pause(); } catch { /* ignore */ }
  if (audioFinish) audioFinish();
}

// ---------- home ----------

function renderClosed() {
  const card = el('div', 'closed-card');
  card.append(
    el('div', 'closed-emoji', '🌙'),
    el('div', 'closed-title', 'The dojo is closed for today'),
    el('p', 'closed-text', 'The daily limit for paid Sarvam calls has been reached. Come back after midnight UTC (5:30 AM IST).')
  );
  $('sellers').replaceChildren(card);
}

async function loadSellers() {
  const wrap = $('sellers');
  wrap.replaceChildren();
  try {
    const [sellers, status] = await Promise.all([
      api('/api/sellers'),
      api('/api/status').catch(() => ({ closed: false })),
    ]);
    if (status.closed) return renderClosed();
    for (const s of sellers) wrap.append(sellerCard(s));
  } catch {
    wrap.append(el('p', 'footnote', 'Could not load sellers. Refresh to try again.'));
  }
}

function sellerCard(s) {
  const card = el('article', 'seller-card');

  const top = el('div', 'seller-top');
  top.append(el('div', 'seller-emoji', s.emoji));
  const info = el('div', 'seller-info');
  info.append(el('div', 'seller-name', s.name), el('div', 'seller-name-ml', s.nameMl), el('div', 'seller-role', s.role));
  const ask = el('div', 'seller-ask');
  ask.append(el('span', 'ask-label', 'Asks'), el('span', 'ask-price', `₹${s.askingPrice}`));
  top.append(info, ask);

  const btn = el('button', 'primary', `Haggle with ${s.name.split(' ')[0]}`);
  btn.type = 'button';
  btn.addEventListener('click', () => startGame(s.id));

  card.append(top, el('p', 'seller-blurb', s.blurb), btn);
  return card;
}

// ---------- game state / controls ----------

function updateControls() {
  const off = app.busy || app.recording;
  for (const id of ['hint-btn', 'deal-btn', 'walk-btn', 'text-send']) $(id).disabled = off;
  $('text-input').disabled = off;
  $('mic').disabled = app.busy || !app.micReady;
}

function setBusy(label) {
  app.busy = true;
  $('status').textContent = label;
  updateControls();
}

function idle(label) {
  app.busy = false;
  const fallback = app.micReady ? 'Hold the mic and make an offer' : 'Type your offer in Malayalam, Manglish or English';
  $('status').textContent = label || fallback;
  updateControls();
}

function applyMicMode() {
  $('mic').classList.toggle('hidden', !app.micReady);
  $('text-fallback').classList.toggle('hidden', app.micReady);
  updateControls();
}

function renderState(st) {
  const shown = st.status === 'won' && st.finalPrice != null ? st.finalPrice : st.currentPrice;
  if (app.shownPrice !== null && app.shownPrice !== shown) {
    const p = $('price');
    p.classList.remove('bump');
    void p.offsetWidth;
    p.classList.add('bump');
  }
  app.shownPrice = shown;
  $('price').textContent = String(shown);

  const pat = Math.max(0, Math.min(100, st.patience));
  const fill = $('patience-fill');
  fill.style.width = `${pat}%`;
  fill.dataset.level = pat > 60 ? 'high' : pat > 30 ? 'mid' : 'low';
  $('patience-meter').setAttribute('aria-valuenow', String(pat));
  $('patience-num').textContent = String(pat);
}

function pushLine(node) {
  const t = $('transcript');
  t.append(node);
  requestAnimationFrame(() => t.scrollTo({ top: t.scrollHeight, behavior: 'smooth' }));
}

function addSellerLine(line) {
  const node = el('div', 'line seller');
  node.append(
    el('div', 'speaker', `${app.seller.name} · ${app.seller.nameMl}`),
    el('div', 'ml', line.malayalam),
    el('div', 'roman', line.roman),
    el('div', 'en', line.english)
  );
  pushLine(node);
}

function addPlayerLine(text) {
  const node = el('div', 'line player');
  node.append(el('div', 'speaker', 'You'), el('div', 'ml', text));
  pushLine(node);
}

function hideHint() {
  $('hint-card').classList.add('hidden');
}

// ---------- mic ----------

function releaseMic() {
  app.micToken++;
  stopRecording();
  if (app.stream) app.stream.getTracks().forEach((t) => t.stop());
  app.stream = null;
  app.micReady = false;
}

// Runs in the background: the game is playable by typing while the mic
// permission prompt is still open, and switches to the mic once granted.
async function setupMic() {
  const token = app.micToken;
  try {
    if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) return;
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    if (token !== app.micToken) {
      stream.getTracks().forEach((t) => t.stop());
      return;
    }
    app.stream = stream;
    stream.getTracks().forEach((t) => t.addEventListener('ended', () => {
      if (app.stream !== stream) return;
      app.micReady = false;
      app.stream = null;
      applyMicMode();
      if (app.sessionId) idle('Mic stopped — type your offer instead');
    }));
    app.micReady = true;
  } catch {
    if (token !== app.micToken) return;
    app.stream = null;
    app.micReady = false;
  }
  if (token !== app.micToken) return;
  applyMicMode();
  if (app.sessionId && !app.busy) idle();
}

function pickMime() {
  if (!window.MediaRecorder?.isTypeSupported) return '';
  const types = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'];
  return types.find((t) => MediaRecorder.isTypeSupported(t)) || '';
}

function startRecording() {
  if (app.busy || app.recording || !app.micReady || !app.stream) return;
  let rec;
  try {
    const mime = pickMime();
    rec = new MediaRecorder(app.stream, mime ? { mimeType: mime } : undefined);
  } catch {
    showToast('Could not start the recorder.');
    return;
  }
  app.recorder = rec;
  app.chunks = [];
  app.recording = true;
  app.recordStarted = performance.now();
  rec.ondataavailable = (e) => {
    if (e.data && e.data.size) app.chunks.push(e.data);
  };
  rec.onstop = onRecordingStop;
  rec.start();
  app.maxTimer = setTimeout(stopRecording, 25000); // STT REST takes clips up to 30s
  $('mic').classList.add('recording');
  $('mic-label').textContent = 'Release to send';
  $('status').textContent = 'Listening… release to send';
  hideHint();
  updateControls();
}

function stopRecording() {
  if (!app.recording) return;
  app.recording = false;
  clearTimeout(app.maxTimer);
  $('mic').classList.remove('recording');
  $('mic-label').textContent = 'Hold to talk';
  updateControls();
  try {
    app.recorder?.stop();
  } catch { /* already stopped */ }
}

function blobToDataURL(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error('Could not read the recording.'));
    reader.readAsDataURL(blob);
  });
}

async function onRecordingStop() {
  const blob = new Blob(app.chunks, { type: app.recorder?.mimeType || 'audio/webm' });
  app.chunks = [];
  if (performance.now() - app.recordStarted < 400 || blob.size < 600) {
    idle('Hold the mic while you speak, then let go to send');
    return;
  }
  try {
    const dataUrl = await blobToDataURL(blob);
    await sendTurn({ audio: dataUrl });
  } catch (err) {
    handleError(err);
  }
}

// ---------- game flow ----------

async function startGame(sellerId) {
  unlockAudio();
  $('transcript').replaceChildren();
  hideHint();
  $('toast').classList.add('hidden');
  app.shownPrice = null;
  app.sessionId = null;
  showScreen('game');
  setBusy('Walking up to the seller…');
  const gameToken = ++app.gameToken;
  // Start the mic request inside the click so mobile browsers allow the permission prompt.
  app.micToken++;
  setupMic();
  applyMicMode();

  try {
    const r = await api('/api/session', { method: 'POST', body: { seller: sellerId } });
    if (gameToken !== app.gameToken) return; // left the screen while loading
    app.sessionId = r.sessionId;
    app.seller = r.seller;
    $('seller-emoji').textContent = r.seller.emoji;
    $('seller-name').textContent = r.seller.name;
    $('seller-role').textContent = r.seller.role;
    renderState(r.state);
    addSellerLine(r.opening);
    setBusy(`${r.seller.name} is speaking…`);
    await playAndWait(r.audio);
    if (gameToken !== app.gameToken) return;
    applyMicMode();
    idle();
  } catch (err) {
    if (gameToken !== app.gameToken) return;
    releaseMic();
    showScreen('home');
    if (err?.code === 'daily_cap') return renderClosed();
    showToast(err.message || 'Could not start the game.');
  }
}

async function sendTurn(payload) {
  if (app.busy || !app.sessionId) return;
  const sid = app.sessionId;
  hideHint();
  setBusy(payload.audio ? 'Listening to you…' : 'Reading your message…');
  try {
    const r = await api('/api/turn', { method: 'POST', body: { sessionId: sid, ...payload } });
    if (sid !== app.sessionId) return; // player left while waiting
    if (r.transcript) addPlayerLine(r.transcript);
    renderState(r.state);
    addSellerLine(r.reply);
    setBusy(r.retry ? 'Asking you to repeat…' : `${app.seller.name} is replying…`);
    await playAndWait(r.audio);
    if (r.retry) return idle('Didn’t quite catch that — try again');
    if (r.state.status !== 'active') return finishGame();
    idle();
  } catch (err) {
    if (sid === app.sessionId) handleError(err);
  }
}

async function doAction(action) {
  if (app.busy || app.recording || !app.sessionId) return;
  const sid = app.sessionId;
  hideHint();
  setBusy(action === 'deal' ? 'Shaking hands…' : 'Walking away…');
  try {
    const r = await api('/api/action', { method: 'POST', body: { sessionId: sid, action } });
    if (sid !== app.sessionId) return;
    renderState(r.state);
    addSellerLine(r.reply);
    setBusy(`${app.seller.name} is replying…`);
    await playAndWait(r.audio);
    if (sid !== app.sessionId) return;
    if (r.state.status !== 'active') return finishGame();
    idle();
  } catch (err) {
    if (sid === app.sessionId) handleError(err);
  }
}

async function showHint() {
  if (app.busy || app.recording || !app.sessionId) return;
  try {
    const h = await api(`/api/hint/${encodeURIComponent(app.sessionId)}`);
    const card = $('hint-card');
    card.replaceChildren(
      el('div', 'hint-tag', '💡 Try saying'),
      el('div', 'hint-ml', h.malayalam),
      el('div', 'hint-roman', h.roman),
      el('div', 'hint-en', h.english)
    );
    card.classList.remove('hidden');
  } catch (err) {
    if (err.status === 404) return handleError(err);
    showToast(err.message || 'Could not get a hint.');
  }
}

function handleError(err) {
  if (err?.status === 404) {
    showToast(err.message);
    return goHome();
  }
  if (err?.code === 'turn_limit') {
    showToast(err.message);
    return finishGame();
  }
  showToast(err?.message || 'Something went wrong. Try again.');
  if (app.sessionId) idle();
}

async function finishGame() {
  const sid = app.sessionId;
  setBusy('Counting your savings…');
  let score = null;
  try {
    score = await api(`/api/score/${encodeURIComponent(sid)}`);
  } catch (err) {
    console.warn('score failed', err);
  }
  if (sid !== app.sessionId) return;
  renderScore(score);
  releaseMic();
  showScreen('score');
}

function renderScore(score) {
  const outcome = score?.outcome || 'walked';
  const sellerFirst = app.seller ? app.seller.name.split(' ')[0] : 'The seller';
  const views = {
    won: {
      emoji: '🤝',
      title: 'Deal!',
      sub: `You got it for ₹${score?.finalPrice}. ${sellerFirst} started at ₹${score?.askingPrice}.`,
    },
    walked: {
      emoji: '🚶',
      title: 'You walked away',
      sub: `No deal this time. ${sellerFirst} was still at ₹${score?.lastPrice}. Sometimes walking away is the right move.`,
    },
    lost: {
      emoji: '😤',
      title: 'The seller lost patience',
      sub: 'Push a little gentler next time: stay polite and keep your offers realistic.',
    },
  };
  const view = views[outcome] || views.walked;
  $('score-emoji').textContent = view.emoji;
  $('score-title').textContent = view.title;
  $('score-sub').textContent = view.sub;

  const won = outcome === 'won';
  $('score-price').textContent = won ? `₹${score.finalPrice}` : 'No deal';
  $('score-saved').textContent = `₹${won ? score.saved : 0}`;

  const phrases = score?.phrases || [];
  const list = $('score-phrases');
  list.replaceChildren();
  for (const ph of phrases) {
    const li = el('li', 'phrase');
    li.append(el('div', 'phrase-ml', ph.malayalam), el('div', 'phrase-roman', ph.roman), el('div', 'phrase-en', ph.english));
    list.append(li);
  }
  $('score-phrases-block').classList.toggle('hidden', phrases.length === 0);
}

function goHome() {
  app.gameToken++;
  stopAudio();
  releaseMic();
  hideHint();
  app.sessionId = null;
  app.seller = null;
  app.busy = false;
  app.recording = false;
  $('mic').classList.remove('recording');
  $('mic-label').textContent = 'Hold to talk';
  showScreen('home');
}

// ---------- input wiring ----------

const micBtn = $('mic');
micBtn.addEventListener('pointerdown', (e) => {
  if (e.button !== undefined && e.button !== 0) return;
  e.preventDefault();
  try { micBtn.setPointerCapture(e.pointerId); } catch { /* ignore */ }
  startRecording();
});
micBtn.addEventListener('pointerup', (e) => {
  e.preventDefault();
  stopRecording();
});
micBtn.addEventListener('pointercancel', stopRecording);
micBtn.addEventListener('contextmenu', (e) => e.preventDefault());
micBtn.addEventListener('keydown', (e) => {
  if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) {
    e.preventDefault();
    startRecording();
  }
});
micBtn.addEventListener('keyup', (e) => {
  if (e.key === ' ' || e.key === 'Enter') {
    e.preventDefault();
    stopRecording();
  }
});
window.addEventListener('blur', stopRecording);

$('hint-btn').addEventListener('click', showHint);
$('deal-btn').addEventListener('click', () => doAction('deal'));
$('walk-btn').addEventListener('click', () => doAction('walk'));
$('quit').addEventListener('click', goHome);
$('again-btn').addEventListener('click', () => {
  const sellerId = app.seller?.id;
  goHome();
  if (sellerId) startGame(sellerId);
});

function sendText() {
  const input = $('text-input');
  const text = input.value.trim();
  if (!text || app.busy || app.recording) return;
  input.value = '';
  sendTurn({ text });
}
$('text-send').addEventListener('click', sendText);
$('text-input').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    sendText();
  }
});

loadSellers();
