// Domino engine: pure functions, no DOM. Runs in the browser and in Node tests.
//
// Model (no passwords are ever stored):
//   profile.phones   = [{ id, label, portLock }]
//   profile.accounts = [{ id, name, kind, critical, recovery: [ids], twofa, twofaVia, reused, controlsPhone }]
//
// twofa: 'none' | 'sms' | 'email' | 'app' | 'key'
//   sms   -> code goes to phone `twofaVia`
//   email -> code goes to email account `twofaVia`
//   app   -> authenticator app on a device the attacker does not hold
//   key   -> passkey / security key (also resists fake login pages)

export const TWOFA = {
  none: 'No second step',
  sms: 'Text message code',
  email: 'Email code',
  app: 'Authenticator app',
  key: 'Passkey / security key',
};

export const KINDS = {
  email: 'Email',
  carrier: 'Phone carrier',
  money: 'Money / bank',
  social: 'Social',
  shopping: 'Shopping',
  gaming: 'Gaming',
  cloud: 'Cloud / photos',
  work: 'School / work',
  other: 'Other',
};

const byId = (profile) => {
  const map = new Map();
  for (const p of profile.phones) map.set(p.id, { ...p, isPhone: true });
  for (const a of profile.accounts) map.set(a.id, a);
  return map;
};

export const nodeName = (profile, id) => {
  const n = byId(profile).get(id);
  if (!n) return 'unknown';
  return n.isPhone ? n.label : n.name;
};

// Can the attacker get past this account's second step, given what they control?
function secondStep(acc, controlled, nodes) {
  switch (acc.twofa || 'none') {
    case 'none':
      return { ok: true, text: 'it has no second login step' };
    case 'sms':
      return controlled.has(acc.twofaVia)
        ? { ok: true, text: `its text-message code goes to ${label(nodes, acc.twofaVia)}, which the attacker now has` }
        : { ok: false, text: `the text-message code goes to ${label(nodes, acc.twofaVia)}, which the attacker does not have` };
    case 'email':
      return controlled.has(acc.twofaVia)
        ? { ok: true, text: `its login code is emailed to ${label(nodes, acc.twofaVia)}, which the attacker now has` }
        : { ok: false, text: `the login code is emailed to ${label(nodes, acc.twofaVia)}, which the attacker does not have` };
    case 'app':
      return { ok: false, text: 'an authenticator app on your own device is required' };
    case 'key':
      return { ok: false, text: 'a passkey or security key on your own device is required' };
    default:
      return { ok: true, text: 'its second step is unknown, so Domino assumes the worst' };
  }
}

function label(nodes, id) {
  const n = nodes.get(id);
  if (!n) return 'a missing account';
  return n.isPhone ? n.label : n.name;
}

// The realistic starting events Domino checks by default.
export function scenarios(profile) {
  const list = [];
  for (const a of profile.accounts) {
    if (a.kind === 'email') {
      list.push({ id: `phish:${a.id}`, type: 'phish', target: a.id, title: `A fake login page steals your ${a.name} sign-in` });
    }
  }
  for (const p of profile.phones) {
    list.push({ id: `sim:${p.id}`, type: 'sim', target: p.id, title: `Someone SIM-swaps ${p.label}` });
  }
  if (profile.accounts.some((a) => a.reused)) {
    list.push({ id: 'leak', type: 'leak', title: 'A site you once used leaks your reused password' });
  }
  return list;
}

// Worst case: the account is simply gone (stolen laptop, malware...). Used when a tile is clicked.
export const takeoverScenario = (profile, id) => ({
  id: `takeover:${id}`,
  type: 'takeover',
  target: id,
  title: `Assume ${nodeName(profile, id)} is taken over`,
});

/**
 * Run the cascade.
 * Returns { seedBlocked, seedReason, events: [{ id, wave, from: [ids], reason }], blocked: [{ id, reason }], fallen: Set }
 */
export function simulate(profile, scenario) {
  const nodes = byId(profile);
  const controlled = new Set();
  const events = [];
  let knowsReusedPassword = false;
  let reusedFrom = 'the password that leaked';

  const seed = scenario.target ? nodes.get(scenario.target) : null;
  if (scenario.target && !seed) {
    return { seedBlocked: true, seedReason: 'That account no longer exists.', events, blocked: [], fallen: controlled };
  }

  if (scenario.type === 'phish') {
    if (seed.twofa === 'key') {
      return {
        seedBlocked: true,
        seedReason: `${seed.name} uses a passkey or security key. A fake login page gets nothing it can reuse, so the first domino stays up.`,
        events, blocked: [], fallen: controlled,
      };
    }
    controlled.add(seed.id);
    if (seed.reused) { knowsReusedPassword = true; reusedFrom = `the ${seed.name} password the fake page caught`; }
    const extra = seed.twofa === 'none' ? '' : ' Fake pages often ask for the one-time code too, and relay it in real time.';
    events.push({ id: seed.id, wave: 0, from: [], reason: `You typed your ${seed.name} password into a convincing fake page.${extra}` });
  } else if (scenario.type === 'sim') {
    if (seed.portLock) {
      return {
        seedBlocked: true,
        seedReason: `${seed.label} has a number-transfer PIN / port-out lock, so the carrier refuses to move it to a new SIM.`,
        events, blocked: [], fallen: controlled,
      };
    }
    controlled.add(seed.id);
    events.push({ id: seed.id, wave: 0, from: [], reason: `Someone convinces the carrier to move ${seed.label} to their SIM card. Your texts and calls now go to them.` });
  } else if (scenario.type === 'leak') {
    knowsReusedPassword = true;
  } else if (scenario.type === 'takeover') {
    controlled.add(seed.id);
    if (!seed.isPhone && seed.reused) { knowsReusedPassword = true; reusedFrom = `the password from ${seed.name}`; }
    events.push({ id: seed.id, wave: 0, from: [], reason: `Starting point: ${label(nodes, seed.id)} is in someone else's hands.` });
  }

  const blockedReasons = new Map();
  let wave = 0;
  // Each wave uses only what the attacker held at the start of that wave, so the order is meaningful.
  for (;;) {
    wave += 1;
    const snapshot = new Set(controlled);
    const newly = [];

    for (const acc of profile.accounts) {
      if (snapshot.has(acc.id)) continue;
      const step = secondStep(acc, snapshot, nodes);
      const resetVia = (acc.recovery || []).filter((r) => snapshot.has(r));

      if (resetVia.length) {
        if (step.ok) {
          newly.push({
            id: acc.id, wave, from: resetVia,
            reason: `The password-reset link for ${acc.name} goes to ${resetVia.map((r) => label(nodes, r)).join(' and ')}, and ${step.text}.`,
          });
          continue;
        }
        blockedReasons.set(acc.id, `A reset through ${resetVia.map((r) => label(nodes, r)).join(' and ')} was possible, but ${step.text}.`);
      }

      if (knowsReusedPassword && acc.reused) {
        if (step.ok) {
          newly.push({ id: acc.id, wave, from: [], reason: `${acc.name} uses the same password, so ${reusedFrom} opens it, and ${step.text}.` });
          continue;
        }
        blockedReasons.set(acc.id, `${reusedFrom.charAt(0).toUpperCase() + reusedFrom.slice(1)} works on ${acc.name}, but ${step.text}.`);
      }
    }

    for (const phone of profile.phones) {
      if (snapshot.has(phone.id)) continue;
      const carriers = profile.accounts.filter((a) => a.controlsPhone === phone.id && snapshot.has(a.id));
      if (!carriers.length) continue;
      if (phone.portLock) {
        blockedReasons.set(phone.id, `The attacker is inside ${carriers[0].name}, but the port-out lock stops them moving ${phone.label}.`);
        continue;
      }
      newly.push({
        id: phone.id, wave, from: carriers.map((c) => c.id),
        reason: `From inside ${carriers[0].name}, the attacker moves ${phone.label} to their own SIM. Every text code now goes to them.`,
      });
    }

    if (!newly.length) break;
    for (const e of newly) {
      controlled.add(e.id);
      blockedReasons.delete(e.id);
      events.push(e);
    }
  }

  const blocked = [...blockedReasons].map(([id, reason]) => ({ id, reason }));
  return { seedBlocked: false, events, blocked, fallen: controlled };
}

export const isCritical = (profile, id) => {
  const a = profile.accounts.find((x) => x.id === id);
  return !!(a && (a.critical || a.kind === 'money'));
};

// Score of one result: accounts lost, money/identity accounts weigh triple.
export function lossOf(profile, result) {
  let accounts = 0;
  let critical = 0;
  for (const id of result.fallen) {
    if (profile.accounts.some((a) => a.id === id)) {
      accounts += 1;
      if (isCritical(profile, id)) critical += 1;
    }
  }
  return { accounts, critical, weight: accounts + 2 * critical };
}

export function assess(profile) {
  const rows = scenarios(profile).map((s) => {
    const result = simulate(profile, s);
    return { scenario: s, result, loss: lossOf(profile, result) };
  });
  const worst = rows.reduce((w, r) => (!w || r.loss.weight > w.loss.weight ? r : w), null);
  const total = rows.reduce((t, r) => t + r.loss.weight, 0);
  return { rows, worst, total, accountCount: profile.accounts.length };
}

// ---------- Fixes ----------

export function candidateFixes(profile) {
  const fixes = [];
  for (const a of profile.accounts) {
    if (a.kind === 'email' && a.twofa !== 'key') {
      fixes.push({
        id: `key:${a.id}`, type: 'key', target: a.id,
        title: `Add a passkey to ${a.name}`,
        why: 'A fake login page cannot steal a passkey, and a reset link alone stops working.',
        how: `Open ${a.name}'s security settings and look for "Passkeys" or "Security key".`,
        effort: 2,
      });
    } else if (a.kind !== 'email' && (a.twofa === 'none' || a.twofa === 'sms' || a.twofa === 'email')) {
      fixes.push({
        id: `app:${a.id}`, type: 'app', target: a.id,
        title: `Turn on an authenticator app for ${a.name}`,
        why: a.twofa === 'none'
          ? 'Right now a reset link or a leaked password is enough to get in.'
          : 'The current code goes somewhere that can fall earlier in the chain.',
        how: `Open ${a.name}'s security settings and look for "Two-step verification" or "Authenticator app".`,
        effort: 2,
      });
    }
    if (a.reused) {
      fixes.push({
        id: `unique:${a.id}`, type: 'unique', target: a.id,
        title: `Give ${a.name} its own password`,
        why: 'A leak from any other site will no longer open this one.',
        how: 'Change the password to a new one you use nowhere else. A password manager makes this easy.',
        effort: 1,
      });
    }
  }
  for (const p of profile.phones) {
    if (!p.portLock) {
      fixes.push({
        id: `pin:${p.id}`, type: 'pin', target: p.id,
        title: `Lock ${p.label} at your carrier`,
        why: 'Stops your number being moved to someone else\'s SIM, which cuts every text-code domino.',
        how: 'Ask your carrier (app, site or store) for a "number transfer PIN" or "port-out lock".',
        effort: 1,
      });
    }
  }
  return fixes;
}

export function applyFix(profile, fix) {
  const next = structuredClone(profile);
  if (fix.type === 'pin') {
    const p = next.phones.find((x) => x.id === fix.target);
    if (p) p.portLock = true;
  } else {
    const a = next.accounts.find((x) => x.id === fix.target);
    if (!a) return next;
    if (fix.type === 'key') { a.twofa = 'key'; a.twofaVia = null; }
    if (fix.type === 'app') { a.twofa = 'app'; a.twofaVia = null; }
    if (fix.type === 'unique') a.reused = false;
  }
  return next;
}

/** Rank fixes by how much total fallout they remove across the realistic scenarios. */
export function rankFixes(profile, limit = 3) {
  const base = assess(profile);
  const ranked = candidateFixes(profile).map((fix) => {
    const after = assess(applyFix(profile, fix));
    const gain = base.total - after.total;
    const worstBefore = base.worst ? base.worst.loss.accounts : 0;
    const worstAfter = after.worst ? after.worst.loss.accounts : 0;
    // Biggest single-scenario saving, for a concrete sentence.
    let best = null;
    base.rows.forEach((row, i) => {
      const saved = row.loss.accounts - after.rows[i].loss.accounts;
      if (saved > 0 && (!best || saved > best.saved)) best = { saved, scenario: row.scenario };
    });
    return { fix, gain, worstBefore, worstAfter, best };
  });
  return ranked
    .filter((r) => r.gain > 0)
    .sort((a, b) => b.gain - a.gain || a.fix.effort - b.fix.effort)
    .slice(0, limit);
}

/**
 * A step-by-step plan: keep taking the single best fix until nothing helps.
 * Returns { start, steps: [{ fix, total, worst, money }] } where totals are fallout scores.
 */
export function planFixes(profile, maxSteps = 6) {
  const snapshot = (p) => {
    const a = assess(p);
    // Money accounts that fall in at least one realistic scenario.
    const atRisk = new Set();
    for (const row of a.rows) for (const id of row.result.fallen) {
      const acc = p.accounts.find((x) => x.id === id);
      if (acc && acc.kind === 'money') atRisk.add(id);
    }
    return { total: a.total, worst: a.worst ? (a.worst.result.seedBlocked ? 0 : a.worst.loss.accounts) : 0, money: atRisk.size };
  };
  let p = profile;
  const start = snapshot(p);
  const steps = [];
  for (let i = 0; i < maxSteps; i++) {
    const best = rankFixes(p, 1)[0];
    if (!best) break;
    p = applyFix(p, best.fix);
    steps.push({ fix: best.fix, ...snapshot(p) });
  }
  return { start, steps };
}

// ---------- Validation (used for import and for edits) ----------

export function sanitize(input) {
  if (!input || typeof input !== 'object') throw new Error('The file is not a Domino profile.');
  const phones = Array.isArray(input.phones) ? input.phones : [];
  const accounts = Array.isArray(input.accounts) ? input.accounts : null;
  if (!accounts) throw new Error('The file has no "accounts" list.');
  if (accounts.length > 200) throw new Error('That is more than 200 accounts. Domino keeps profiles small on purpose.');

  const clean = { version: 1, name: String(input.name || 'My accounts').slice(0, 60), phones: [], accounts: [] };
  const seen = new Set();
  const safeId = (v) => String(v || '').replace(/[^a-z0-9_-]/gi, '').slice(0, 40);

  for (const p of phones) {
    const id = safeId(p.id);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    clean.phones.push({ id, label: String(p.label || 'Phone number').slice(0, 60), portLock: !!p.portLock });
  }
  for (const a of accounts) {
    const id = safeId(a.id);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    clean.accounts.push({
      id,
      name: String(a.name || 'Account').slice(0, 60),
      kind: KINDS[a.kind] ? a.kind : 'other',
      critical: !!a.critical,
      recovery: Array.isArray(a.recovery) ? a.recovery.map(safeId) : [],
      twofa: TWOFA[a.twofa] ? a.twofa : 'none',
      twofaVia: a.twofaVia ? safeId(a.twofaVia) : null,
      reused: !!a.reused,
      controlsPhone: a.controlsPhone ? safeId(a.controlsPhone) : null,
    });
  }
  return repair(clean);
}

// Drop links to things that no longer exist and fix impossible settings.
export function repair(profile) {
  const emails = new Set(profile.accounts.filter((a) => a.kind === 'email').map((a) => a.id));
  const phones = new Set(profile.phones.map((p) => p.id));
  for (const a of profile.accounts) {
    a.recovery = [...new Set(a.recovery)].filter((r) => r !== a.id && (emails.has(r) || phones.has(r)));
    if (a.twofa === 'sms' && !phones.has(a.twofaVia)) a.twofaVia = profile.phones[0]?.id || null;
    if (a.twofa === 'email' && (!emails.has(a.twofaVia) || a.twofaVia === a.id)) {
      a.twofaVia = [...emails].find((e) => e !== a.id) || null;
    }
    if ((a.twofa === 'sms' || a.twofa === 'email') && !a.twofaVia) a.twofa = 'none';
    if (a.twofa !== 'sms' && a.twofa !== 'email') a.twofaVia = null;
    if (a.kind !== 'carrier' || !phones.has(a.controlsPhone)) a.controlsPhone = a.kind === 'carrier' ? (profile.phones[0]?.id || null) : null;
  }
  return profile;
}

// ---------- Layout ----------

/**
 * Three columns: phone numbers, then email accounts and anything reset only by phone,
 * then everything an email account can reset. Recovery only ever points at phones or
 * email accounts, so this is always at most three deep and never loops.
 */
export function layout(profile) {
  const emails = new Set(profile.accounts.filter((a) => a.kind === 'email').map((a) => a.id));
  const cols = [[], [], []];
  for (const p of profile.phones) cols[0].push(p.id);
  for (const a of profile.accounts) if (emails.has(a.id)) cols[1].push(a.id);
  for (const a of profile.accounts) {
    if (emails.has(a.id)) continue;
    const viaEmail = (a.recovery || []).some((r) => emails.has(r)) || (a.twofa === 'email' && emails.has(a.twofaVia));
    cols[viaEmail ? 2 : 1].push(a.id);
  }
  return cols.filter((c) => c.length);
}

export const SAMPLE = {
  version: 1,
  name: 'Maya (sample student)',
  phones: [{ id: 'phone', label: "Maya's number", portLock: false }],
  accounts: [
    { id: 'gmail', name: 'Gmail', kind: 'email', critical: true, recovery: ['phone', 'yahoo'], twofa: 'sms', twofaVia: 'phone', reused: true },
    { id: 'yahoo', name: 'Old Yahoo Mail', kind: 'email', critical: false, recovery: [], twofa: 'none', reused: true },
    { id: 'uni', name: 'University email', kind: 'work', critical: false, recovery: ['gmail'], twofa: 'app', reused: false },
    { id: 'carrier', name: 'Mobile carrier', kind: 'carrier', critical: true, recovery: ['gmail'], twofa: 'none', reused: false, controlsPhone: 'phone' },
    { id: 'instagram', name: 'Instagram', kind: 'social', critical: false, recovery: ['gmail', 'phone'], twofa: 'none', reused: true },
    { id: 'facebook', name: 'Facebook', kind: 'social', critical: false, recovery: ['gmail'], twofa: 'none', reused: true },
    { id: 'tiktok', name: 'TikTok', kind: 'social', critical: false, recovery: ['phone'], twofa: 'none', reused: false },
    { id: 'discord', name: 'Discord', kind: 'gaming', critical: false, recovery: ['gmail'], twofa: 'none', reused: true },
    { id: 'steam', name: 'Steam', kind: 'gaming', critical: false, recovery: ['gmail'], twofa: 'email', twofaVia: 'gmail', reused: false },
    { id: 'amazon', name: 'Amazon (card saved)', kind: 'shopping', critical: true, recovery: ['gmail'], twofa: 'none', reused: true },
    { id: 'icloud', name: 'iCloud photos', kind: 'cloud', critical: true, recovery: ['gmail'], twofa: 'sms', twofaVia: 'phone', reused: false },
    { id: 'paypal', name: 'PayPal', kind: 'money', critical: true, recovery: ['gmail', 'phone'], twofa: 'sms', twofaVia: 'phone', reused: false },
    { id: 'venmo', name: 'Venmo', kind: 'money', critical: true, recovery: ['phone'], twofa: 'sms', twofaVia: 'phone', reused: false },
    { id: 'bank', name: 'Campus Credit Union', kind: 'money', critical: true, recovery: ['phone'], twofa: 'sms', twofaVia: 'phone', reused: false },
  ],
};
