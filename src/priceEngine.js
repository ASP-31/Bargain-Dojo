// Pure price engine. No I/O, no time, no randomness.
// The hidden minimum lives in the private state only — never send it to the
// client or the LLM; use publicState() for anything leaving the server.

const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
const roundTo5 = (n) => Math.round(n / 5) * 5;

export function createState({ askingPrice, minPrice, patience = 100 }) {
  return {
    askingPrice,
    currentPrice: askingPrice,
    minPrice,
    patience,
    walkedOnce: false,
    status: 'active', // active | won | walked | lost
    finalPrice: null,
  };
}

export function publicState(state) {
  const { minPrice, ...safe } = state;
  return safe;
}

function deal(state) {
  return { state: { ...state, status: 'won', finalPrice: state.currentPrice }, action: 'accept' };
}

function walk(state) {
  const next = { ...state };
  if (!next.walkedOnce && next.patience > 40) {
    next.walkedOnce = true;
    next.currentPrice = Math.max(next.minPrice, next.currentPrice - 10);
    return { state: next, action: 'callback' };
  }
  next.status = 'walked';
  return { state: next, action: 'walked' };
}

// reading: { offer, intent: 'offer'|'accept'|'walk'|'chat'|'insult', polite }
// action:  'accept' | 'counter' | 'lowball' | 'insult' | 'chat' | 'callback' | 'walked' | 'gameover'
export function resolveTurn(state, reading = {}) {
  if (state.status !== 'active') return { state, action: 'over' };

  const { intent } = reading;
  const polite = reading.polite === true;

  if (intent === 'accept') return deal(state);
  if (intent === 'walk') return walk(state);

  const next = { ...state };
  const settlePatience = (delta) => {
    next.patience = clamp(next.patience + delta, 0, 100);
    if (next.patience === 0) {
      next.status = 'lost';
      return { state: next, action: 'gameover' };
    }
    return null;
  };

  if (intent === 'insult') return settlePatience(-30) ?? { state: next, action: 'insult' };

  const offer = intent === 'offer' ? Math.round(Number(reading.offer)) : NaN;
  if (!(offer > 0)) {
    if (polite) settlePatience(5);
    return { state: next, action: 'chat' };
  }

  if (offer >= next.currentPrice) {
    next.status = 'won';
    next.finalPrice = next.currentPrice;
    return { state: next, action: 'accept' };
  }
  if (offer >= next.minPrice && next.currentPrice - offer <= 10) {
    next.status = 'won';
    next.finalPrice = offer;
    return { state: next, action: 'accept' };
  }
  if (offer >= next.minPrice) {
    next.currentPrice = roundTo5((offer + next.currentPrice) / 2);
    return settlePatience(-10 + (polite ? 5 : 0)) ?? { state: next, action: 'counter' };
  }
  next.currentPrice = Math.max(next.minPrice, next.currentPrice - 5);
  return settlePatience(-20 + (polite ? 5 : 0)) ?? { state: next, action: 'lowball' };
}

// Player pressed Deal or Walk away (POST /api/action).
export function applyAction(state, action) {
  if (state.status !== 'active') return { state, action: 'over' };
  if (action === 'deal') return deal(state);
  if (action === 'walk') return walk(state);
  throw new Error(`Unknown action: ${action}`);
}
