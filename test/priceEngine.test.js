import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createState, publicState, resolveTurn, applyAction } from '../src/priceEngine.js';

const AUTO = { askingPrice: 120, minPrice: 80, patience: 100 };
const offer = (price, polite = false) => ({ intent: 'offer', offer: price, polite });

test('initial state and publicState hides the minimum', () => {
  const s = createState(AUTO);
  assert.equal(s.currentPrice, 120);
  assert.equal(s.patience, 100);
  assert.equal(s.status, 'active');
  assert.equal(s.finalPrice, null);
  assert.equal('minPrice' in publicState(s), false);
  assert.equal(publicState(s).currentPrice, 120);
});

test('offer at or above current price accepts at current price', () => {
  for (const p of [120, 150]) {
    const { state, action } = resolveTurn(createState(AUTO), offer(p));
    assert.equal(action, 'accept');
    assert.equal(state.status, 'won');
    assert.equal(state.finalPrice, 120);
  }
});

test('offer within ₹10 of current price accepts the offer', () => {
  for (const p of [115, 110]) {
    const { state, action } = resolveTurn(createState(AUTO), offer(p));
    assert.equal(action, 'accept');
    assert.equal(state.finalPrice, p);
  }
});

test('offer below within-₹10 range counters halfway rounded to ₹5 and costs 10 patience', () => {
  let { state, action } = resolveTurn(createState(AUTO), offer(109));
  assert.equal(action, 'counter');
  assert.equal(state.currentPrice, 115); // (109+120)/2 = 114.5 -> 115
  assert.equal(state.patience, 90);
  assert.equal(state.status, 'active');

  ({ state, action } = resolveTurn(createState(AUTO), offer(80)));
  assert.equal(action, 'counter');
  assert.equal(state.currentPrice, 100);
  assert.equal(state.patience, 90);
});

test('offer below minimum drops price by ₹5 and costs 20 patience', () => {
  const { state, action } = resolveTurn(createState(AUTO), offer(79));
  assert.equal(action, 'lowball');
  assert.equal(state.currentPrice, 115);
  assert.equal(state.patience, 80);
});

test('lowball price never drops below minimum', () => {
  const s = { ...createState(AUTO), currentPrice: 80 };
  const { state, action } = resolveTurn(s, offer(50));
  assert.equal(action, 'lowball');
  assert.equal(state.currentPrice, 80);
  assert.equal(state.patience, 80);
});

test('polite adds 5 patience, capped at 100', () => {
  const low = resolveTurn(createState(AUTO), offer(50, true)).state;
  assert.equal(low.patience, 85); // 100 - 20 + 5
  const capped = { ...createState(AUTO), patience: 98 };
  assert.equal(resolveTurn(capped, { intent: 'chat', polite: true }).state.patience, 100);
  assert.equal(resolveTurn(capped, { intent: 'chat', polite: false }).state.patience, 98);
});

test('polite counter: patience 10 survives at 5; patience 5 loses patience', () => {
  const alive = { ...createState(AUTO), patience: 10 };
  let r = resolveTurn(alive, offer(90, true));
  assert.equal(r.action, 'counter');
  assert.equal(r.state.patience, 5);
  assert.equal(r.state.status, 'active');

  const dead = { ...createState(AUTO), patience: 5 };
  r = resolveTurn(dead, offer(90, true));
  assert.equal(r.action, 'gameover');
  assert.equal(r.state.status, 'lost');
  assert.equal(r.state.patience, 0);
});

test('insult costs 30 patience; at zero the seller loses patience', () => {
  let r = resolveTurn({ ...createState(AUTO), patience: 50 }, { intent: 'insult', polite: true });
  assert.equal(r.action, 'insult');
  assert.equal(r.state.patience, 20);
  assert.equal(r.state.currentPrice, 120);

  r = resolveTurn({ ...createState(AUTO), patience: 30 }, { intent: 'insult', polite: false });
  assert.equal(r.action, 'gameover');
  assert.equal(r.state.status, 'lost');
});

test('patience 0 from a lowball is game over', () => {
  const s = { ...createState(AUTO), patience: 15 };
  const r = resolveTurn(s, offer(50, false));
  assert.equal(r.action, 'gameover');
  assert.equal(r.state.status, 'lost');
  assert.equal(r.state.patience, 0);
});

test('chat without an offer leaves price and patience alone', () => {
  const s = createState(AUTO);
  const r = resolveTurn(s, { intent: 'chat', polite: false });
  assert.equal(r.action, 'chat');
  assert.equal(r.state.currentPrice, 120);
  assert.equal(r.state.patience, 100);
  assert.equal(resolveTurn(s, { intent: 'offer', offer: null, polite: false }).action, 'chat');
});

test('accept intent closes the deal at current price', () => {
  const s = { ...createState(AUTO), currentPrice: 105, patience: 60 };
  const r = resolveTurn(s, { intent: 'accept', polite: true });
  assert.equal(r.action, 'accept');
  assert.equal(r.state.status, 'won');
  assert.equal(r.state.finalPrice, 105);
});

test('walk away first time with patience > 40 calls back with ₹10 off', () => {
  const s = { ...createState(AUTO), patience: 41 };
  const r = resolveTurn(s, { intent: 'walk' });
  assert.equal(r.action, 'callback');
  assert.equal(r.state.currentPrice, 110);
  assert.equal(r.state.walkedOnce, true);
  assert.equal(r.state.status, 'active');
});

test('walk away when patience <= 40 or second time is game over', () => {
  let r = resolveTurn({ ...createState(AUTO), patience: 40 }, { intent: 'walk' });
  assert.equal(r.action, 'walked');
  assert.equal(r.state.status, 'walked');

  r = applyAction({ ...createState(AUTO), walkedOnce: true, currentPrice: 110 }, 'walk');
  assert.equal(r.action, 'walked');
  assert.equal(r.state.status, 'walked');
});

test('callback price never drops below minimum', () => {
  for (const [from, to] of [[85, 80], [80, 80]]) {
    const r = applyAction({ ...createState(AUTO), currentPrice: from }, 'walk');
    assert.equal(r.action, 'callback');
    assert.equal(r.state.currentPrice, to);
  }
});

test('deal action closes at current price', () => {
  const r = applyAction({ ...createState(AUTO), currentPrice: 95 }, 'deal');
  assert.equal(r.action, 'accept');
  assert.equal(r.state.status, 'won');
  assert.equal(r.state.finalPrice, 95);
});

test('a finished game ignores further turns and actions', () => {
  const over = { ...createState(AUTO), status: 'lost', patience: 0 };
  assert.equal(resolveTurn(over, offer(120)).action, 'over');
  assert.equal(applyAction(over, 'deal').action, 'over');
  assert.equal(over.status, 'lost');
  assert.equal(over.finalPrice, null);
});

test('full haggle: 80 -> counters to 100 -> 90 accepted at 90', () => {
  let s = createState(AUTO);
  let r = resolveTurn(s, offer(80, true));
  assert.equal(r.action, 'counter');
  assert.equal(r.state.currentPrice, 100);
  assert.equal(r.state.patience, 95);
  s = r.state;

  r = resolveTurn(s, offer(90, false)); // within 10 of 100
  assert.equal(r.action, 'accept');
  assert.equal(r.state.finalPrice, 90);
  assert.equal(r.state.status, 'won');
});
