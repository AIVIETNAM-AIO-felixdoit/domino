import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  SAMPLE, scenarios, simulate, assess, rankFixes, applyFix, planFixes, sanitize, repair, layout, takeoverScenario,
} from '../js/engine.js';

const sample = () => structuredClone(SAMPLE);
const scenario = (p, id) => scenarios(p).find((s) => s.id === id);
const fallenAccounts = (p, r) => [...r.fallen].filter((id) => p.accounts.some((a) => a.id === id));

// --- normal case ---------------------------------------------------------

test('phished Gmail spreads through the carrier to the bank in three waves', () => {
  const p = sample();
  const r = simulate(p, scenario(p, 'phish:gmail'));
  assert.equal(r.seedBlocked, false);
  assert.equal(fallenAccounts(p, r).length, 13);
  const wave = (id) => r.events.find((e) => e.id === id)?.wave;
  assert.equal(wave('gmail'), 0);
  assert.equal(wave('carrier'), 1);
  assert.equal(wave('phone'), 2, 'the number is moved from inside the carrier account');
  assert.equal(wave('bank'), 3, 'the bank falls only once the text codes are redirected');
  assert.ok(r.blocked.some((b) => b.id === 'uni'), 'authenticator app holds');
});

test('every fallen account comes with a reason', () => {
  const p = sample();
  for (const s of scenarios(p)) {
    for (const e of simulate(p, s).events) assert.ok(e.reason.length > 20, `${s.id}/${e.id}`);
  }
});

// --- fixes ---------------------------------------------------------------

test('a passkey on Gmail stops the phishing chain at the first tile', () => {
  const p = applyFix(sample(), { type: 'key', target: 'gmail' });
  const r = simulate(p, scenario(p, 'phish:gmail'));
  assert.equal(r.seedBlocked, true);
  assert.equal(r.fallen.size, 0);
});

test('a port-out lock stops the SIM swap and the carrier route', () => {
  const p = applyFix(sample(), { type: 'pin', target: 'phone' });
  assert.equal(simulate(p, scenario(p, 'sim:phone')).seedBlocked, true);
  const r = simulate(p, scenario(p, 'phish:gmail'));
  assert.ok(!r.fallen.has('phone'));
  assert.ok(!r.fallen.has('bank'));
  assert.ok(r.blocked.some((b) => b.id === 'phone'));
});

test('top fixes are ranked and each one really lowers the total', () => {
  const p = sample();
  const before = assess(p).total;
  const ranked = rankFixes(p, 3);
  assert.equal(ranked.length, 3);
  assert.equal(ranked[0].fix.id, 'key:gmail');
  for (const r of ranked) assert.ok(assess(applyFix(p, r.fix)).total < before);
  assert.ok(ranked[0].gain >= ranked[1].gain && ranked[1].gain >= ranked[2].gain);
});

test('applying a fix does not mutate the original profile', () => {
  const p = sample();
  applyFix(p, { type: 'key', target: 'gmail' });
  assert.equal(p.accounts.find((a) => a.id === 'gmail').twofa, 'sms');
});

test('the fix plan only goes down and clears money accounts by step two', () => {
  const plan = planFixes(sample(), 6);
  assert.equal(plan.start.total, 67);
  assert.equal(plan.start.worst, 13);
  assert.equal(plan.start.money, 3);
  let prev = plan.start.total;
  for (const s of plan.steps) { assert.ok(s.total < prev); prev = s.total; }
  assert.equal(plan.steps[0].fix.id, 'key:gmail');
  assert.equal(plan.steps[1].fix.id, 'pin:phone');
  assert.equal(plan.steps[1].money, 0);
});

// --- confusing cases -----------------------------------------------------

test('a reused password alone does not open an account with an authenticator app', () => {
  const p = sample();
  p.accounts.find((a) => a.id === 'instagram').twofa = 'app';
  const r = simulate(p, scenario(p, 'leak'));
  assert.ok(!r.fallen.has('instagram'));
  assert.ok(r.blocked.some((b) => b.id === 'instagram'));
});

test('a password leak does not touch accounts with unique passwords', () => {
  const p = sample();
  const r = simulate(p, scenario(p, 'leak'));
  for (const id of r.fallen) assert.equal(p.accounts.find((a) => a.id === id).reused, true, id);
});

test('two email accounts that recover each other do not loop forever', () => {
  const p = {
    phones: [],
    accounts: [
      { id: 'a', name: 'A', kind: 'email', recovery: ['b'], twofa: 'none', reused: false },
      { id: 'b', name: 'B', kind: 'email', recovery: ['a'], twofa: 'none', reused: false },
    ],
  };
  const r = simulate(repair(p), takeoverScenario(p, 'a'));
  assert.deepEqual([...r.fallen].sort(), ['a', 'b']);
  assert.ok(layout(p).flat().length === 2);
});

test('SMS codes only help an attacker who holds the phone', () => {
  const p = sample();
  p.accounts.find((a) => a.id === 'carrier').twofa = 'app'; // carrier route closed
  const r = simulate(p, scenario(p, 'phish:gmail'));
  assert.ok(!r.fallen.has('paypal'), 'PayPal resets via Gmail but still needs the text code');
  assert.ok(r.blocked.some((b) => b.id === 'paypal'));
});

// --- failure cases -------------------------------------------------------

test('import rejects things that are not a profile', () => {
  assert.throws(() => sanitize(null), /not a Domino profile/);
  assert.throws(() => sanitize({ phones: [] }), /no "accounts"/);
  assert.throws(() => sanitize({ accounts: Array.from({ length: 201 }, (_, i) => ({ id: `a${i}` })) }), /more than 200/);
});

test('import cleans bad links, unknown values and duplicate ids', () => {
  const p = sanitize({
    phones: [{ id: 'ph', label: 'Mine' }],
    accounts: [
      { id: 'e', name: 'Mail', kind: 'email', recovery: ['ghost', 'ph', 'e'], twofa: 'sms', twofaVia: 'nope' },
      { id: 'e', name: 'Duplicate', kind: 'email' },
      { id: 'x<script>', name: 'Shop', kind: 'weird', twofa: 'magic', recovery: ['e'] },
    ],
  });
  assert.equal(p.accounts.length, 2);
  assert.deepEqual(p.accounts[0].recovery, ['ph']);
  assert.equal(p.accounts[0].twofaVia, 'ph', 'falls back to the only phone');
  assert.equal(p.accounts[1].id, 'xscript');
  assert.equal(p.accounts[1].kind, 'other');
  assert.equal(p.accounts[1].twofa, 'none');
});

test('a scenario whose account was deleted reports instead of crashing', () => {
  const p = sample();
  const r = simulate(p, { id: 'takeover:gone', type: 'takeover', target: 'gone' });
  assert.equal(r.seedBlocked, true);
  assert.match(r.seedReason, /no longer exists/);
});

test('an empty profile has no scenarios and no fixes', () => {
  const p = { phones: [], accounts: [] };
  assert.equal(scenarios(p).length, 0);
  assert.equal(rankFixes(p).length, 0);
  assert.equal(assess(p).worst, null);
});

test('the sample holds no real-looking secrets', () => {
  const text = JSON.stringify(SAMPLE);
  assert.doesNotMatch(text, /password"\s*:/i);
  assert.doesNotMatch(text, /\d{3}[- ]?\d{3}[- ]?\d{4}/, 'no phone numbers');
  assert.doesNotMatch(text, /@/, 'no email addresses');
});
