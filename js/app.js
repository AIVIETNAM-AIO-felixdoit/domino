import {
  TWOFA, KINDS, SAMPLE, scenarios, takeoverScenario, simulate, assess, rankFixes, applyFix, planFixes,
  sanitize, repair, layout, isCritical,
} from './engine.js';

const STORE_KEY = 'domino.profile.v1';
const TILE_W = 176;
const TILE_H = 48;
const COL_W = 300;
const ROW_H = 60;
const MAX_ROWS = 9;
const PAD = 28;

const $ = (sel) => document.querySelector(sel);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const uid = (p) => `${p}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

const PRESETS = [
  { name: 'Gmail', kind: 'email', critical: true },
  { name: 'Outlook', kind: 'email', critical: true },
  { name: 'iCloud Mail', kind: 'email', critical: true },
  { name: 'Yahoo Mail', kind: 'email' },
  { name: 'School email', kind: 'work' },
  { name: 'Mobile carrier', kind: 'carrier', critical: true },
  { name: 'Bank', kind: 'money', critical: true },
  { name: 'PayPal', kind: 'money', critical: true },
  { name: 'Venmo', kind: 'money', critical: true },
  { name: 'Cash App', kind: 'money', critical: true },
  { name: 'Instagram', kind: 'social' },
  { name: 'Facebook', kind: 'social' },
  { name: 'TikTok', kind: 'social' },
  { name: 'Snapchat', kind: 'social' },
  { name: 'X / Twitter', kind: 'social' },
  { name: 'Discord', kind: 'gaming' },
  { name: 'Steam', kind: 'gaming' },
  { name: 'Amazon', kind: 'shopping', critical: true },
  { name: 'Google Photos / Drive', kind: 'cloud', critical: true },
  { name: 'Other account…', kind: 'other' },
];

const TWOFA_SHORT = { none: 'no 2FA', sms: 'text code', email: 'email code', app: 'app 2FA', key: 'passkey' };

// ---------- state ----------
let profile = null;
let history = []; // [{ fix, before }]
let current = null; // current scenario
let timers = [];
let storageOk = true;
let positions = new Map();
let slowMotion = false;

// ---------- storage ----------
function load() {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (!raw) return null;
    return sanitize(JSON.parse(raw));
  } catch (err) {
    if (err instanceof SyntaxError || err.message?.includes('Domino')) {
      banner('Your saved profile could not be read, so Domino started fresh. Nothing was sent anywhere.', true);
      return null;
    }
    storageOk = false;
    return null;
  }
}
let ephemeral = false; // ?sample links never touch the visitor's saved map
function save() {
  if (!profile || ephemeral) return;
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(profile));
  } catch {
    if (storageOk) banner('This browser blocks local storage, so your map lasts only until you close the tab.', false);
    storageOk = false;
  }
}
function banner(text, isError) {
  const b = $('#banner');
  b.textContent = text;
  b.classList.toggle('err', !!isError);
  b.hidden = false;
  clearTimeout(banner.t);
  banner.t = setTimeout(() => { b.hidden = true; }, 9000);
}

// ---------- helpers ----------
const emails = () => profile.accounts.filter((a) => a.kind === 'email');
const nameOf = (id) => {
  const p = profile.phones.find((x) => x.id === id);
  if (p) return p.label;
  return profile.accounts.find((x) => x.id === id)?.name || 'unknown';
};
const isPhone = (id) => profile.phones.some((p) => p.id === id);

function edgesOf(prof) {
  const out = [];
  for (const a of prof.accounts) {
    for (const r of a.recovery) out.push({ from: r, to: a.id, type: 'reset' });
    if ((a.twofa === 'sms' || a.twofa === 'email') && a.twofaVia && !a.recovery.includes(a.twofaVia)) {
      out.push({ from: a.twofaVia, to: a.id, type: 'code' });
    }
    if (a.kind === 'carrier' && a.controlsPhone) out.push({ from: a.id, to: a.controlsPhone, type: 'controls' });
  }
  return out;
}

// ---------- accounts panel ----------
function renderAccounts() {
  const list = $('#account-list');
  list.innerHTML = '';
  for (const p of profile.phones) {
    const li = document.createElement('li');
    li.innerHTML = `<button type="button"><span class="a-name">📱 ${esc(p.label)} ${p.portLock ? '<span class="tag ok">PIN lock</span>' : '<span class="tag warn">no PIN lock</span>'}</span><span class="a-meta">Phone number</span></button>`;
    li.querySelector('button').addEventListener('click', () => openPhone(p.id));
    list.append(li);
  }
  for (const a of profile.accounts) {
    const li = document.createElement('li');
    const tags = [];
    if (a.twofa === 'none') tags.push('<span class="tag warn">no 2FA</span>');
    else if (a.twofa === 'key' || a.twofa === 'app') tags.push(`<span class="tag ok">${TWOFA_SHORT[a.twofa]}</span>`);
    else tags.push(`<span class="tag">${TWOFA_SHORT[a.twofa]}</span>`);
    if (a.reused) tags.push('<span class="tag warn">reused pw</span>');
    const rec = a.recovery.length ? `resets via ${a.recovery.map(nameOf).join(', ')}` : 'no reset route entered';
    li.innerHTML = `<button type="button" aria-label="Edit ${esc(a.name)}"><span class="a-name">${esc(a.name)} ${tags.join(' ')}</span><span class="a-meta">${esc(KINDS[a.kind])} · ${esc(rec)}</span></button>`;
    li.querySelector('button').addEventListener('click', () => openEditor(a.id));
    list.append(li);
  }
  if (!profile.phones.length && !profile.accounts.length) {
    list.innerHTML = '<li class="hint">Nothing here yet. Add your main email first.</li>';
  }
}

// ---------- board ----------
function computePositions() {
  const cols = layout(profile);
  // Split tall columns so the board stays wide rather than tall.
  const split = [];
  for (const col of cols) {
    const chunks = Math.ceil(col.length / MAX_ROWS);
    const size = Math.ceil(col.length / chunks);
    for (let i = 0; i < col.length; i += size) split.push(col.slice(i, i + size));
  }
  const edges = edgesOf(profile);
  const pos = new Map();
  const maxRows = Math.max(1, ...split.map((c) => c.length));
  const hasBack = edges.some((e) => e.type === 'controls');
  const top = PAD + (hasBack ? 46 : 0);
  split.forEach((col, ci) => {
    // Order by the average row of whatever points into each tile (fewer crossings).
    const score = (id) => {
      const ys = edges.filter((e) => e.to === id && pos.has(e.from)).map((e) => pos.get(e.from).y);
      return ys.length ? ys.reduce((s, y) => s + y, 0) / ys.length : 0;
    };
    const ordered = ci === 0 ? col : [...col].sort((a, b) => score(a) - score(b));
    const offset = ((maxRows - ordered.length) * ROW_H) / 2;
    ordered.forEach((id, ri) => pos.set(id, { x: PAD + ci * COL_W, y: top + offset + ri * ROW_H, col: ci }));
  });
  const width = PAD * 2 + Math.max(1, split.length) * COL_W - (COL_W - TILE_W);
  const height = top + maxRows * ROW_H + PAD - (ROW_H - TILE_H);
  return { pos, width, height, top };
}

function pathFor(a, b, type) {
  if (a.x === b.x && type !== 'controls') {
    // Same column (one email account resets another): bow out to the left.
    const sx = a.x, sy = a.y + TILE_H / 2, tx = b.x - 4, ty = b.y + TILE_H / 2;
    const bow = 34 + Math.abs(ty - sy) * 0.12;
    return `M${sx},${sy} C${sx - bow},${sy} ${tx - bow},${ty} ${tx},${ty}`;
  }
  const forward = b.x > a.x;
  if (forward && type !== 'controls') {
    const sx = a.x + TILE_W, sy = a.y + TILE_H / 2, tx = b.x - 4, ty = b.y + TILE_H / 2;
    const c = Math.max(30, (tx - sx) / 2);
    return `M${sx},${sy} C${sx + c},${sy} ${tx - c},${ty} ${tx},${ty}`;
  }
  // Back edge (e.g. carrier -> phone): arc over the top.
  const sx = a.x + TILE_W / 2, sy = a.y, tx = b.x + TILE_W / 2, ty = b.y - 4;
  const lift = Math.min(a.y, b.y) - 40 - Math.abs(sx - tx) * 0.04;
  return `M${sx},${sy} C${sx},${lift} ${tx},${lift} ${tx},${ty}`;
}

function renderBoard() {
  const tiles = $('#tiles');
  const svg = $('#edges');
  tiles.innerHTML = '';
  if (!profile.accounts.length && !profile.phones.length) {
    tiles.innerHTML = '<div class="empty">Add an email account and a phone number to see your first chain.</div>';
    $('#board').style.width = '100%';
    $('#board').style.height = '260px';
    $('#board-wrap').style.height = '300px';
    svg.innerHTML = '';
    return;
  }
  const { pos, width, height } = computePositions();
  positions = pos;
  const board = $('#board');
  board.style.width = `${width}px`;
  board.style.height = `${height}px`;
  svg.setAttribute('width', width);
  svg.setAttribute('height', height);
  svg.setAttribute('viewBox', `0 0 ${width} ${height}`);

  const edges = edgesOf(profile);
  const reach = new Map();
  for (const e of edges) reach.set(e.from, (reach.get(e.from) || 0) + 1);

  svg.innerHTML = `<defs>
    <marker id="ah" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path class="arrowhead" d="M0,0 L10,5 L0,10 z"/></marker>
    <marker id="ah-hot" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path class="arrowhead hot" d="M0,0 L10,5 L0,10 z"/></marker>
  </defs>` + edges.map((e) => {
    const a = pos.get(e.from), b = pos.get(e.to);
    if (!a || !b) return '';
    return `<path class="edge ${e.type}" data-from="${esc(e.from)}" data-to="${esc(e.to)}" d="${pathFor(a, b, e.type)}" marker-end="url(#ah)"/>`;
  }).join('');

  for (const [id, p] of pos) {
    const phone = isPhone(id);
    const node = phone ? profile.phones.find((x) => x.id === id) : profile.accounts.find((x) => x.id === id);
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `tile${phone ? ' phone' : ''}${!phone && isCritical(profile, id) ? ' critical' : ''}`;
    btn.dataset.id = id;
    btn.style.left = `${p.x}px`;
    btn.style.top = `${p.y}px`;
    const n = reach.get(id) || 0;
    const pips = Array.from({ length: Math.min(n, 9) }, () => '<i></i>').join('') + (n > 9 ? `<i class="more">+${n - 9}</i>` : '');
    const sub = phone
      ? `phone number · ${node.portLock ? 'PIN lock' : 'no PIN lock'}`
      : `${KINDS[node.kind].toLowerCase()} · ${TWOFA_SHORT[node.twofa]}${node.reused ? ' · reused pw' : ''}`;
    const label = phone ? node.label : node.name;
    btn.setAttribute('aria-label', `${label}, ${sub}. Can reach ${n}. Press to see what falls if it is taken over.`);
    btn.title = `What if ${label} falls?`;
    btn.innerHTML = `<span class="face"><span class="pips" aria-hidden="true">${pips}</span><span class="txt"><span class="nm">${esc(label)}</span><span class="sb">${esc(sub)}</span></span></span><span class="badge" aria-hidden="true"></span>`;
    btn.addEventListener('click', () => play(takeoverScenario(profile, id)));
    tiles.append(btn);
  }
  fitBoard();
}

function fitBoard() {
  const board = $('#board');
  const wrap = $('#board-wrap');
  const w = parseFloat(board.style.width) || 1;
  const h = parseFloat(board.style.height) || 1;
  const avail = wrap.clientWidth;
  const maxH = Math.max(360, window.innerHeight - 420);
  const scale = Math.min(1.3, avail / w, maxH / h);
  const dx = Math.max(0, (avail - w * scale) / 2);
  board.style.transform = `translate(${dx}px, 0) scale(${scale})`;
  wrap.style.height = `${h * scale + 38}px`;
}

// ---------- scenarios ----------
function renderChips() {
  const box = $('#scenario-chips');
  box.innerHTML = '';
  const a = assess(profile);
  for (const row of a.rows) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'chip';
    b.dataset.sid = row.scenario.id;
    b.setAttribute('aria-pressed', String(current?.id === row.scenario.id));
    const n = row.result.seedBlocked ? 0 : row.loss.accounts;
    b.innerHTML = `${esc(row.scenario.title)}<span class="n${n ? '' : ' zero'}">${n}</span>`;
    b.setAttribute('aria-label', `${row.scenario.title}: ${n} accounts fall. Play.`);
    b.addEventListener('click', () => play(row.scenario));
    box.append(b);
  }
  if (!a.rows.length) box.innerHTML = '<span class="hint">Add an email or a phone number to get scenarios.</span>';
}

function clearTimers() {
  timers.forEach(clearTimeout);
  timers = [];
}
const later = (ms, fn) => timers.push(setTimeout(fn, ms));

function resetBoardState() {
  document.querySelectorAll('.tile').forEach((t) => {
    t.classList.remove('fallen', 'blocked', 'seed', 'dim');
    t.querySelector('.badge').textContent = '';
  });
  document.querySelectorAll('.edge').forEach((e) => {
    e.classList.remove('hot', 'drawing', 'faded');
    e.setAttribute('marker-end', 'url(#ah)');
    e.style.strokeDasharray = '';
    e.style.strokeDashoffset = '';
  });
}

function setCount(n, total) {
  $('#count-num').textContent = n;
  $('#count-of').textContent = total != null ? `/${total}` : '';
  $('.count').classList.toggle('zero', n === 0);
}

function play(scenario, opts = {}) {
  clearTimers();
  current = scenario;
  document.querySelectorAll('#scenario-chips .chip').forEach((c) => c.setAttribute('aria-pressed', String(c.dataset.sid === scenario.id)));
  resetBoardState();
  $('#why').hidden = true;

  const result = simulate(profile, scenario);
  const total = profile.accounts.length;
  const instant = opts.instant || reducedMotion();
  const text = $('#headline-text');
  text.classList.remove('good');

  if (result.seedBlocked) {
    setCount(0, total);
    text.classList.add('good');
    text.innerHTML = `<strong>The first domino holds.</strong> ${esc(result.seedReason)}`;
    const t = tileEl(scenario.target);
    if (t) { t.classList.add('blocked'); t.querySelector('.badge').textContent = 'held'; }
    renderWhy(result, scenario);
    return;
  }

  text.textContent = `${scenario.title}…`;
  setCount(0, total);
  const controlled = new Set();
  let fallenAccounts = 0;
  const pace = slowMotion ? 2.6 : 1;
  const waveGap = instant ? 0 : 1150 * pace;
  const stagger = instant ? 0 : 140 * pace;
  const edgeLead = instant ? 0 : 380 * pace;
  const lastWave = Math.max(0, ...result.events.map((e) => e.wave));

  // Group events per wave so edges light up from what was held at the start of that wave.
  const waves = [];
  for (const e of result.events) (waves[e.wave] ||= []).push(e);

  waves.forEach((group, w) => {
    if (!group) return;
    const start = 250 * (instant ? 0 : 1) + w * waveGap;
    const heldBefore = new Set(controlled);
    group.forEach((e) => controlled.add(e.id));
    group.forEach((e, i) => {
      const t0 = start + i * stagger;
      later(t0, () => {
        document.querySelectorAll(`.edge[data-to="${cssId(e.id)}"]`).forEach((edge) => {
          if (heldBefore.has(edge.dataset.from)) heat(edge, !instant);
        });
      });
      later(t0 + edgeLead, () => {
        const t = tileEl(e.id);
        if (t) {
          t.classList.add(w === 0 ? 'seed' : 'fallen');
          t.querySelector('.badge').textContent = w === 0 ? 'start' : `wave ${w}`;
        }
        if (!isPhone(e.id)) { fallenAccounts += 1; setCount(fallenAccounts, total); }
      });
    });
  });

  later(250 * (instant ? 0 : 1) + lastWave * waveGap + edgeLead + (instant ? 0 : 500), () => {
    for (const b of result.blocked) {
      const t = tileEl(b.id);
      if (t) { t.classList.add('blocked'); t.querySelector('.badge').textContent = 'held'; }
    }
    const lost = result.events.filter((e) => !isPhone(e.id));
    const money = lost.filter((e) => isCritical(profile, e.id) && profile.accounts.find((a) => a.id === e.id)?.kind === 'money');
    const n = lost.length;
    setCount(n, total);
    if (n <= 1) {
      text.classList.add('good');
      text.innerHTML = n === 0
        ? '<strong>Nothing falls.</strong> The chain has nowhere to go from here.'
        : '<strong>Only the starting account falls.</strong> Nothing else can be reset from it.';
    } else {
      const waveWord = lastWave === 1 ? '1 wave' : `${lastWave} waves`;
      const moneyText = money.length ? `, including <strong>${money.map((e) => esc(nameOf(e.id))).join(', ')}</strong>` : '';
      text.innerHTML = `<strong>${n} of ${total} accounts fall</strong> in ${waveWord}${moneyText}.`;
    }
    renderWhy(result, scenario);
  });
}

const cssId = (id) => (window.CSS && CSS.escape ? CSS.escape(id) : id);
const tileEl = (id) => document.querySelector(`.tile[data-id="${cssId(id)}"]`);

function heat(edge, animate) {
  edge.classList.add('hot');
  edge.setAttribute('marker-end', 'url(#ah-hot)');
  edge.parentNode.append(edge); // draw on top
  if (animate) {
    const len = edge.getTotalLength();
    edge.style.setProperty('--len', len);
    edge.style.strokeDasharray = `${len}`;
    edge.style.strokeDashoffset = `${len}`;
    edge.classList.add('drawing');
    later(600, () => { edge.style.strokeDasharray = ''; edge.style.strokeDashoffset = ''; edge.classList.remove('drawing'); });
  }
}

function renderWhy(result, scenario) {
  const list = $('#why-list');
  list.innerHTML = '';
  let wave = -1;
  for (const e of result.events) {
    if (e.wave !== wave) {
      wave = e.wave;
      const h = document.createElement('li');
      h.className = 'wave-h';
      h.textContent = wave === 0 ? 'Start' : `Wave ${wave}`;
      list.append(h);
    }
    const li = document.createElement('li');
    li.className = 'item';
    li.innerHTML = `<div><b>${esc(nameOf(e.id))}</b>${esc(e.reason)}</div><button type="button" class="fixit">This isn't right</button>`;
    li.querySelector('.fixit').addEventListener('click', () => (isPhone(e.id) ? openPhone(e.id) : openEditor(e.id)));
    li.querySelector('.fixit').setAttribute('aria-label', `Correct the settings for ${nameOf(e.id)}`);
    list.append(li);
  }
  if (!result.events.length) {
    const li = document.createElement('li');
    li.className = 'hint';
    li.textContent = result.seedBlocked ? 'Nothing fell in this scenario.' : 'Nothing could be reached.';
    list.append(li);
  }
  const blocked = [...result.blocked];
  if (result.seedBlocked && scenario.target) blocked.unshift({ id: scenario.target, reason: result.seedReason });
  $('#blocked-box').hidden = !blocked.length;
  $('#blocked-list').innerHTML = blocked.map((b) => `<li><b>${esc(nameOf(b.id))}:</b> ${esc(b.reason)}</li>`).join('');
  $('#why').hidden = false;
}

// ---------- fixes ----------
function renderFixes() {
  const a = assess(profile);
  const worst = $('#worst');
  const total = profile.accounts.length;
  if (!a.rows.length) {
    worst.innerHTML = '<p>Add an email account or a phone number and Domino will check the usual ways a chain starts.</p>';
  } else {
    const w = a.worst;
    const n = w.result.seedBlocked ? 0 : w.loss.accounts;
    worst.innerHTML = `<div class="big${n ? '' : ' zero'}">${n}<small> / ${total} accounts</small></div>
      <p>${n ? `fall in your worst realistic case: <b>${esc(lowerFirst(w.scenario.title))}</b>.` : 'No realistic scenario Domino checks can reach your accounts.'}</p>
      <div class="meter" role="img" aria-label="${n} of ${total} accounts at risk in the worst case"><span style="width:${total ? (n / total) * 100 : 0}%"></span></div>`;
  }

  const list = $('#fix-list');
  list.innerHTML = '';
  const ranked = rankFixes(profile, 3);
  for (const r of ranked) {
    const li = document.createElement('li');
    const impact = r.worstAfter < r.worstBefore
      ? `Worst case: <strong>${r.worstBefore} → ${r.worstAfter}</strong> accounts`
      : `Saves <strong>${r.best.saved}</strong> when ${esc(lowerFirst(r.best.scenario.title))}`;
    li.innerHTML = `<p class="ft">${esc(r.fix.title)}</p><p class="fw">${esc(r.fix.why)}</p><p class="fi">${impact}</p><p class="fh">${esc(r.fix.how)}</p><button type="button" class="btn small">Simulate this fix</button>`;
    li.querySelector('button').addEventListener('click', () => doFix(r.fix));
    list.append(li);
  }
  if (!ranked.length && a.rows.length) {
    list.innerHTML = '<li class="empty-fix">No single change Domino knows about lowers your fallout further. Nice work, and keep your recovery options up to date.</li>';
  }

  renderPlan();

  const applied = $('#applied');
  applied.hidden = !history.length;
  $('#applied-list').innerHTML = '';
  history.forEach((h, i) => {
    const li = document.createElement('li');
    li.innerHTML = `<span>✓ ${esc(h.fix.title)}</span>`;
    if (i === history.length - 1) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'btn ghost small';
      b.textContent = 'Undo';
      b.addEventListener('click', undoFix);
      li.append(b);
    }
    $('#applied-list').append(li);
  });
}
function renderPlan() {
  const box = $('#plan');
  const plan = planFixes(profile, 6);
  if (!plan.steps.length) { box.hidden = true; return; }
  box.hidden = false;
  const pts = [{ label: 'Now', ...plan.start }, ...plan.steps.map((s, i) => ({ label: String(i + 1), ...s }))];
  const W = 300, H = 150, top = 22, base = H - 22, gap = 6;
  const bw = (W - gap * (pts.length - 1)) / pts.length;
  const max = Math.max(1, plan.start.total);
  const mix = (r) => {
    // red at full fallout -> green at zero
    const a = [200, 64, 47], b = [46, 125, 91];
    return `rgb(${a.map((v, i) => Math.round(v + (b[i] - v) * (1 - r))).join(',')})`;
  };
  const svg = $('#plan-chart');
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.setAttribute('aria-label', `Fallout score drops from ${plan.start.total} to ${plan.steps.at(-1).total} over ${plan.steps.length} steps.`);
  svg.innerHTML = pts.map((p, i) => {
    const h = Math.max(3, ((base - top) * p.total) / max);
    const x = i * (bw + gap);
    return `<g class="pbar" style="animation-delay:${i * 0.09}s">
      <rect x="${x}" y="${base - h}" width="${bw}" height="${h}" rx="4" fill="${mix(p.total / max)}"/>
      <text x="${x + bw / 2}" y="${base - h - 6}" text-anchor="middle" class="pv">${p.total}</text>
      <text x="${x + bw / 2}" y="${H - 6}" text-anchor="middle" class="pl">${p.label}</text></g>`;
  }).join('') + `<line x1="0" x2="${W}" y1="${base}" y2="${base}" class="pbase"/>`;
  const list = $('#plan-list');
  list.innerHTML = plan.steps.map((s) => `<li><b>${esc(s.fix.title)}</b><span>worst case ${s.worst} · money accounts at risk ${s.money}</span></li>`).join('');
  list.setAttribute('aria-label', `Starting point: worst case ${plan.start.worst} accounts, ${plan.start.money} money accounts at risk.`);
}

const lowerFirst = (s) => s.charAt(0).toLowerCase() + s.slice(1);

function doFix(fix) {
  history.push({ fix, before: structuredClone(profile) });
  profile = applyFix(profile, fix);
  commit();
  replay();
}
function undoFix() {
  const h = history.pop();
  if (!h) return;
  profile = h.before;
  commit();
  replay();
}
function replay() {
  if (!current) return;
  // Re-resolve the scenario against the new profile (titles can change).
  const again = scenarios(profile).find((s) => s.id === current.id)
    || (current.type === 'takeover' && (profile.accounts.some((a) => a.id === current.target) || isPhone(current.target)) ? takeoverScenario(profile, current.target) : null);
  if (again) play(again);
  else { current = null; $('#why').hidden = true; setCount('–', null); $('#headline-text').textContent = 'Pick a scenario to watch the chain.'; }
}

// ---------- editor ----------
let editing = null; // { id, isNew, preset }

function fillSelect(sel, options, value) {
  sel.innerHTML = options.map(([v, l]) => `<option value="${esc(v)}">${esc(l)}</option>`).join('');
  if (value != null && options.some(([v]) => v === value)) sel.value = value;
}

function openEditor(id, preset) {
  const isNew = !id;
  const acc = isNew
    ? defaultsFor(preset)
    : structuredClone(profile.accounts.find((a) => a.id === id));
  if (!acc) return;
  editing = { id: acc.id, isNew };
  $('#ed-title').textContent = isNew ? 'Add account' : `Edit ${acc.name}`;
  $('#ed-name').value = acc.name;
  fillSelect($('#ed-kind'), Object.entries(KINDS), acc.kind);
  $('#ed-critical').checked = !!acc.critical;
  $('#ed-reused').checked = !!acc.reused;
  fillSelect($('#ed-twofa'), Object.entries(TWOFA), acc.twofa);
  $('#ed-delete').hidden = isNew;
  $('#ed-error').hidden = true;
  drawRecovery(acc);
  drawVia(acc.twofaVia);
  drawPhoneSel(acc.controlsPhone);
  $('#editor').showModal();
  $('#ed-name').focus();
  if (isNew) $('#ed-name').select();
}

function defaultsFor(preset) {
  const p = preset || PRESETS[0];
  const firstEmail = emails()[0]?.id;
  const firstPhone = profile.phones[0]?.id;
  const recovery = p.kind === 'email' ? [firstPhone].filter(Boolean) : [firstEmail, p.kind === 'money' ? firstPhone : null].filter(Boolean);
  return {
    id: uid('a'), name: p.name === 'Other account…' ? '' : p.name, kind: p.kind, critical: !!p.critical || p.kind === 'money',
    recovery, twofa: 'none', twofaVia: null, reused: false, controlsPhone: p.kind === 'carrier' ? firstPhone || null : null,
  };
}

function drawRecovery(acc) {
  const box = $('#ed-recovery');
  const opts = [
    ...profile.phones.map((p) => [p.id, `📱 ${p.label}`]),
    ...emails().filter((e) => e.id !== acc.id).map((e) => [e.id, `✉ ${e.name}`]),
  ];
  box.innerHTML = opts.map(([v, l]) => `<label><input type="checkbox" value="${esc(v)}" ${acc.recovery.includes(v) ? 'checked' : ''}> ${esc(l)}</label>`).join('');
  $('#ed-recovery-empty').hidden = opts.length > 0;
}

function drawVia(value) {
  const mode = $('#ed-twofa').value;
  const wrap = $('#ed-via-wrap');
  if (mode === 'sms') {
    fillSelect($('#ed-via'), profile.phones.map((p) => [p.id, p.label]), value);
  } else if (mode === 'email') {
    fillSelect($('#ed-via'), emails().filter((e) => e.id !== editing?.id).map((e) => [e.id, e.name]), value);
  }
  wrap.style.visibility = mode === 'sms' || mode === 'email' ? 'visible' : 'hidden';
}

function drawPhoneSel(value) {
  const isCarrier = $('#ed-kind').value === 'carrier';
  $('#ed-phone-wrap').hidden = !isCarrier;
  fillSelect($('#ed-phone'), profile.phones.map((p) => [p.id, p.label]), value);
}

function saveEditor(ev) {
  ev.preventDefault();
  const err = $('#ed-error');
  const name = $('#ed-name').value.trim();
  const twofa = $('#ed-twofa').value;
  const via = $('#ed-via').value || null;
  const kind = $('#ed-kind').value;
  const fail = (m) => { err.textContent = m; err.hidden = false; };
  if (!name) return fail('Give the account a name, for example "Gmail".');
  if (twofa === 'sms' && !profile.phones.length) return fail('Text-message codes need a phone number. Add one first, or pick another second step.');
  if (twofa === 'email' && !via) return fail('Email codes need another email account in your list. Add it first, or pick another second step.');
  if (kind === 'carrier' && !profile.phones.length) return fail('A carrier account needs a phone number to control. Add one first.');

  const acc = {
    id: editing.id, name, kind,
    critical: $('#ed-critical').checked,
    recovery: [...document.querySelectorAll('#ed-recovery input:checked')].map((i) => i.value),
    twofa, twofaVia: twofa === 'sms' || twofa === 'email' ? via : null,
    reused: $('#ed-reused').checked,
    controlsPhone: kind === 'carrier' ? $('#ed-phone').value || null : null,
  };
  if (editing.isNew) profile.accounts.push(acc);
  else profile.accounts = profile.accounts.map((a) => (a.id === acc.id ? acc : a));
  history = []; // manual edits make old undo snapshots misleading
  repair(profile);
  $('#editor').close();
  commit();
  if (current) replay();
}

function deleteAccount() {
  const acc = profile.accounts.find((a) => a.id === editing.id);
  if (!acc || !confirm(`Remove ${acc.name} from your map? Links to it are removed too.`)) return;
  profile.accounts = profile.accounts.filter((a) => a.id !== acc.id);
  history = [];
  repair(profile);
  $('#editor').close();
  if (current?.target === acc.id) current = null;
  commit();
  replay();
}

// phones
let editingPhone = null;
function openPhone(id) {
  const p = id ? profile.phones.find((x) => x.id === id) : { id: uid('p'), label: profile.phones.length ? 'Second number' : 'My number', portLock: false };
  editingPhone = { id: p.id, isNew: !id };
  $('#ph-title').textContent = id ? 'Phone number' : 'Add a phone number';
  $('#ph-label').value = p.label;
  $('#ph-lock').checked = !!p.portLock;
  $('#ph-delete').hidden = !id;
  $('#phone-editor').showModal();
  $('#ph-label').focus();
}
function savePhone(ev) {
  ev.preventDefault();
  const label = $('#ph-label').value.trim() || 'My number';
  const p = { id: editingPhone.id, label, portLock: $('#ph-lock').checked };
  if (editingPhone.isNew) profile.phones.push(p);
  else profile.phones = profile.phones.map((x) => (x.id === p.id ? p : x));
  history = [];
  repair(profile);
  $('#phone-editor').close();
  commit();
  if (current) replay();
}
function deletePhone() {
  const p = profile.phones.find((x) => x.id === editingPhone.id);
  if (!p || !confirm(`Remove ${p.label}? Accounts that reset or get codes through it lose that link.`)) return;
  profile.phones = profile.phones.filter((x) => x.id !== p.id);
  history = [];
  repair(profile);
  $('#phone-editor').close();
  if (current?.target === p.id) current = null;
  commit();
  replay();
}

// ---------- top actions ----------
function useProfile(p, { keepHistory = false } = {}) {
  ephemeral = false;
  profile = repair(p);
  if (!keepHistory) history = [];
  current = null;
  $('#why').hidden = true;
  setCount('–', null);
  $('#headline-text').textContent = 'Pick a scenario to watch the chain.';
  commit();
}

function commit() {
  save();
  renderAccounts();
  renderBoard();
  renderChips();
  renderFixes();
}

function exportProfile() {
  const blob = new Blob([JSON.stringify(profile, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'domino-map.json';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  banner('Saved as domino-map.json. It holds names and settings only, no passwords.', false);
}

async function importProfile(ev) {
  const file = ev.target.files?.[0];
  ev.target.value = '';
  if (!file) return;
  if (file.size > 200_000) return banner('That file is too large to be a Domino map.', true);
  try {
    const p = sanitize(JSON.parse(await file.text()));
    useProfile(p);
    banner(`Loaded ${p.accounts.length} accounts from ${file.name}.`, false);
  } catch (err) {
    banner(`Could not load that file: ${err instanceof SyntaxError ? 'it is not valid JSON' : err.message}`, true);
  }
}

function wipe() {
  if (!confirm('Delete everything Domino stored in this browser? This cannot be undone.')) return;
  try { localStorage.removeItem(STORE_KEY); } catch { /* nothing stored */ }
  profile = { version: 1, name: 'My accounts', phones: [], accounts: [] };
  history = [];
  current = null;
  $('#why').hidden = true;
  setCount('–', null);
  $('#headline-text').textContent = 'Pick a scenario to watch the chain.';
  renderAccounts(); renderBoard(); renderChips(); renderFixes();
  $('#welcome').showModal();
}

function startOwn() {
  $('#welcome').close();
  useProfile({ version: 1, name: 'My accounts', phones: [{ id: 'phone', label: 'My number', portLock: false }], accounts: [] });
  openEditor(null, { name: 'My main email', kind: 'email', critical: true });
}

// ---------- boot ----------
function init() {
  $('#preset').innerHTML = PRESETS.map((p, i) => `<option value="${i}">${esc(p.name)}</option>`).join('');
  $('#btn-add').addEventListener('click', () => openEditor(null, PRESETS[+$('#preset').value]));
  $('#btn-add-phone').addEventListener('click', () => openPhone(null));
  $('#btn-sample').addEventListener('click', () => {
    if (profile.accounts.length && !confirm('Replace your current map with the sample? Export first if you want to keep it.')) return;
    useProfile(structuredClone(SAMPLE));
  });
  $('#btn-export').addEventListener('click', exportProfile);
  $('#btn-print').addEventListener('click', () => window.print());
  $('#btn-slow').addEventListener('click', () => {
    slowMotion = !slowMotion;
    $('#btn-slow').setAttribute('aria-pressed', String(slowMotion));
    if (current) play(current);
  });
  $('#file-import').addEventListener('change', importProfile);
  $('#btn-wipe').addEventListener('click', wipe);

  $('#ed-form').addEventListener('submit', saveEditor);
  $('#ed-cancel').addEventListener('click', () => $('#editor').close());
  $('#ed-delete').addEventListener('click', deleteAccount);
  $('#ed-twofa').addEventListener('change', () => drawVia(null));
  $('#ed-kind').addEventListener('change', () => {
    drawPhoneSel(null);
    if ($('#ed-kind').value === 'money') $('#ed-critical').checked = true;
  });
  $('#ph-form').addEventListener('submit', savePhone);
  $('#ph-cancel').addEventListener('click', () => $('#phone-editor').close());
  $('#ph-delete').addEventListener('click', deletePhone);

  $('#w-sample').addEventListener('click', () => { $('#welcome').close(); useProfile(structuredClone(SAMPLE)); });
  $('#w-own').addEventListener('click', startOwn);

  new ResizeObserver(() => fitBoard()).observe($('#board-wrap'));
  window.addEventListener("resize", fitBoard);

  const params = new URLSearchParams(location.search);
  const saved = load();
  if (params.has('sample')) {
    ephemeral = true;
    profile = repair(structuredClone(SAMPLE));
    commit();
    banner('Sample mode: this is Maya, a made-up student. Nothing you change here is saved.', false);
  } else if (saved) {
    profile = saved;
    commit();
  } else {
    profile = { version: 1, name: 'My accounts', phones: [], accounts: [] };
    renderAccounts(); renderBoard(); renderChips(); renderFixes();
    $('#welcome').showModal();
  }

  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
    navigator.serviceWorker.register('sw.js').catch(() => { /* offline mode is a bonus, not required */ });
  }
}

init();
