import { Chess } from './lib/chess.js';
import { Board } from './board.js';
import { Engine, whiteWinPct, scoreText, whiteAhead } from './engine.js';
import { Maia } from './maia.js';
import { CLASSES, reviewGame } from './review.js';

const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const $ = id => document.getElementById(id);

// ── Zugbaum ───────────────────────────────────────────────────────────────
let nextId = 1;
function makeNode(fen, parent = null, san = null, uci = null) {
  return { id: nextId++, fen, parent, san, uci, children: [] };
}
let root = makeNode(START_FEN);
let cur = root;
let headers = {};
let review = null;            // Ergebnis des Game Reviews (Map nodeId -> Bewertung)

const S = {
  flipped: false,
  engineOn: true,
  humanOn: true,
  multipv: 3,
  elo: 1500,
  engineJob: null,
  engineLines: [],
  human: null,
};

// ── Komponenten ───────────────────────────────────────────────────────────
const board = new Board({
  el: $('board'),
  arrowsEl: $('arrows'),
  promoEl: $('promo'),
  onMove: (from, to, promo) => playMove(from + to + (promo || '')),
  getDests: sq => new Chess(cur.fen).moves({ square: sq, verbose: true }).map(m => m.to),
  turn: () => cur.fen.split(' ')[1],
});

const engine = new Engine();
engine.onReady = () => analyzeCurrent();

const maia = new Maia();
maia.onProgress = (loaded, total) => {
  $('human').innerHTML = `<div class="muted">Human-Moves-Modell wird geladen (nur beim ersten Besuch, ${(total / 1048576).toFixed(0)} MB)… ${Math.round(loaded / total * 100)}%</div>
    <div class="progress"><i style="width:${(loaded / total * 100).toFixed(1)}%"></i></div>`;
};
maia.load().then(() => updateHuman()).catch(err => {
  $('human').innerHTML = `<div class="muted">Human Moves konnten nicht geladen werden: ${esc(err.message)}</div>`;
});

// ── Navigation & Züge ─────────────────────────────────────────────────────
function playMove(uci) {
  const existing = cur.children.find(c => c.uci === uci);
  if (existing) return goTo(existing);
  const c = new Chess(cur.fen);
  const m = c.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] || 'q' });
  if (!m) return;
  const node = makeNode(c.fen(), cur, m.san, m.from + m.to + (m.promotion || ''));
  cur.children.push(node);
  goTo(node);
}

function goTo(node) {
  cur = node;
  board.selected = null;
  refresh();
}

function mainlineFrom(n) {
  const out = [];
  while (n.children.length) { n = n.children[0]; out.push(n); }
  return out;
}

function nav(dir) {
  if (dir === 'prev' && cur.parent) goTo(cur.parent);
  else if (dir === 'next' && cur.children.length) goTo(cur.children[0]);
  else if (dir === 'start') goTo(root);
  else if (dir === 'end') { let n = cur; while (n.children.length) n = n.children[0]; goTo(n); }
}

// ── Darstellung ───────────────────────────────────────────────────────────
function positionMap(fen) {
  const map = new Map();
  const c = new Chess(fen);
  const b = c.board();
  for (let r = 0; r < 8; r++) for (let f = 0; f < 8; f++) {
    const p = b[r][f];
    if (p) map.set('abcdefgh'[f] + (8 - r), { color: p.color, type: p.type });
  }
  return map;
}

function kingSquare(fen, color) {
  for (const [sq, p] of positionMap(fen)) if (p.type === 'k' && p.color === color) return sq;
  return null;
}

let urlTimer = 0;
function refresh() {
  const c = new Chess(cur.fen);
  const turn = cur.fen.split(' ')[1];
  const r = review && review.byNode.get(cur.id);
  board.render({
    position: positionMap(cur.fen),
    last: cur.uci ? [cur.uci.slice(0, 2), cur.uci.slice(2, 4)] : null,
    check: c.in_check() ? kingSquare(cur.fen, turn) : null,
    badge: r ? { square: cur.uci.slice(2, 4), color: CLASSES[r.cls].color, text: CLASSES[r.cls].icon } : null,
  });
  $('fen').value = cur.fen;
  renderMoves();
  renderCoach();
  analyzeCurrent();
  updateHuman();
  drawArrows();
  clearTimeout(urlTimer);
  urlTimer = setTimeout(() => {
    const u = new URL(location.href);
    if (cur.fen === START_FEN) u.searchParams.delete('fen'); else u.searchParams.set('fen', cur.fen);
    history.replaceState(null, '', u);
  }, 300);
}

function esc(s) { return String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }

// ── Zugliste mit Varianten ────────────────────────────────────────────────
function moveNo(node) {
  const [, turn, , , , full] = node.parent.fen.split(' ');
  return { num: +full, white: turn === 'w' };
}

function mvSpan(node) {
  const r = review && review.byNode.get(node.id);
  const cls = r ? `<span class="cls" style="background:${CLASSES[r.cls].color}" title="${CLASSES[r.cls].name}">${CLASSES[r.cls].icon}</span>` : '';
  return `<span class="mv${node === cur ? ' cur' : ''}" data-id="${node.id}">${esc(node.san)}${cls}</span>`;
}

/** Variante als Fließtext, mit verschachtelten Abzweigungen in Klammern */
function variationHtml(node) {
  let html = '';
  let n = node, first = true;
  while (n) {
    const { num, white } = moveNo(n);
    if (white) html += `<span class="num">${num}.</span>`;
    else if (first) html += `<span class="num">${num}…</span>`;
    html += mvSpan(n) + ' ';
    // Alternativen zu diesem Zug (nur für Fortsetzungen, nicht für den Startzug der Variante)
    let alts = '';
    if (!first && n.parent.children[0] === n && n.parent.children.length > 1) {
      for (const alt of n.parent.children.slice(1)) alts += `(${variationHtml(alt).trim()}) `;
    }
    html += alts;
    first = !!alts;   // nach einer Klammer die Zugnummer wiederholen
    n = n.children[0] || null;
  }
  return html;
}

function renderMoves() {
  const el = $('moves');
  const main = mainlineFrom(root);
  let html = '';
  // Abzweigungen direkt am Anfang
  const rootAlts = root.children.slice(1);
  let i = 0;
  while (i < main.length) {
    const n = main[i];
    const { num, white } = moveNo(n);
    let w = null, b = null;
    if (white) { w = n; if (main[i + 1] && !moveNo(main[i + 1]).white) b = main[i + 1]; }
    else b = n;
    html += `<div class="main-row"><span class="num">${num}.</span><span>${w ? mvSpan(w) : (b ? '…' : '')}</span><span>${b ? mvSpan(b) : ''}</span></div>`;
    const group = [w, b].filter(Boolean);
    for (const g of group) {
      const alts = g.parent.children.slice(1);
      for (const alt of alts) html += `<span class="var">${variationHtml(alt)}</span>`;
    }
    i += group.length;
  }
  if (!main.length && rootAlts.length === 0) html = '<div class="muted">Zieh eine Figur oder importiere eine Partie.</div>';
  el.innerHTML = html;
  const curEl = el.querySelector('.mv.cur');
  if (curEl) {
    const top = curEl.offsetTop - el.offsetTop;
    if (top < el.scrollTop || top > el.scrollTop + el.clientHeight - 30) el.scrollTop = top - el.clientHeight / 2;
  }
}

$('moves').addEventListener('click', e => {
  const t = e.target.closest('.mv');
  if (!t) return;
  const id = +t.dataset.id;
  const find = n => { if (n.id === id) return n; for (const c of n.children) { const r = find(c); if (r) return r; } return null; };
  const n = find(root);
  if (n) goTo(n);
});

// ── Engine ────────────────────────────────────────────────────────────────
function gameOverLine(fen) {
  const c = new Chess(fen);
  if (c.in_checkmate()) return { mate: 0, mateWinner: fen.split(' ')[1] === 'w' ? 'b' : 'w', pv: [], depth: 0, text: 'Schachmatt' };
  if (c.in_stalemate()) return { cp: 0, pv: [], depth: 0, text: 'Patt' };
  if (c.insufficient_material()) return { cp: 0, pv: [], depth: 0, text: 'Remis (zu wenig Material)' };
  return null;
}

function analyzeCurrent() {
  S.engineLines = [];
  const over = gameOverLine(cur.fen);
  if (!S.engineOn || over) {
    engine.stop();
    $('depth').textContent = over ? '' : 'aus';
    $('lines').innerHTML = over ? `<div class="muted">${over.text}</div>` : '<div class="muted">Engine ist aus.</div>';
    setEvalBar(over || bestKnownLine());
    return;
  }
  if (!engine.ready) return;
  const fen = cur.fen;
  let lastDraw = 0;
  S.engineJob = engine.analyze({
    fen,
    multipv: S.multipv,
    onInfo: job => {
      if (fen !== cur.fen) return;
      S.engineLines = job.lines;
      const now = performance.now();
      if (now - lastDraw < 120) return;  // nicht öfter als ~8x pro Sekunde neu zeichnen
      lastDraw = now;
      renderLines(job);
    },
  });
  $('depth').textContent = 'Tiefe 0';
  $('lines').innerHTML = '<div class="muted">Rechne…</div>';
}

function bestKnownLine() {
  const r = review && review.evalByNode.get(cur.id);
  return r || null;
}

function pvToSan(fen, pv, max = 12) {
  const c = new Chess(fen);
  const out = [];
  for (const u of pv.slice(0, max)) {
    const m = c.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] });
    if (!m) break;
    out.push({ san: m.san, white: m.color === 'w', num: Math.ceil(c.history().length / 2) });
  }
  return out;
}

function renderLines(job) {
  $('depth').textContent = `Tiefe ${job.depth}`;
  const turn = cur.fen.split(' ')[1];
  const full = +cur.fen.split(' ')[5];
  let html = '';
  for (const line of job.lines) {
    if (!line) continue;
    const sans = pvToSan(cur.fen, line.pv);
    let pv = '';
    sans.forEach((m, i) => {
      const n = full + Math.floor((i + (turn === 'b' ? 1 : 0)) / 2);
      if (m.white) pv += `${n}. `;
      else if (i === 0) pv += `${n}… `;
      pv += i === 0 ? `<b>${esc(m.san)}</b> ` : `${esc(m.san)} `;
    });
    html += `<div class="line" data-uci="${line.pv[0] || ''}"><span class="score ${whiteAhead(line) ? 'w' : 'b'}">${scoreText(line)}</span><span class="pv">${pv}</span></div>`;
  }
  $('lines').innerHTML = html || '<div class="muted">Rechne…</div>';
  setEvalBar(job.lines[0]);
  drawArrows();
}

$('lines').addEventListener('click', e => {
  const l = e.target.closest('.line');
  if (l && l.dataset.uci) playMove(l.dataset.uci);
});

function setEvalBar(line) {
  const pct = line ? whiteWinPct(line) : 50;
  const bar = $('evalbar');
  bar.classList.toggle('flipped', S.flipped);
  $('evalfill').style.height = pct + '%';
  const t = $('evaltext');
  t.textContent = line ? scoreText(line).replace('+', '') : '0.0';
  const whiteBetter = pct >= 50;
  // Text steht auf der Seite des Vorteils
  const atBottom = whiteBetter !== S.flipped;
  t.className = 'evaltext ' + (atBottom ? 'bottom' : 'top');
  t.style.color = whiteBetter ? '#333' : '#fff';
}

// ── Human Moves (Maia) ────────────────────────────────────────────────────
let humanTimer = 0, humanSeq = 0;
function updateHuman() {
  if (!S.humanOn) { S.human = null; $('human').innerHTML = '<div class="muted">Human Moves sind aus.</div>'; drawArrows(); return; }
  if (!maia.ready) return;
  clearTimeout(humanTimer);
  const fen = cur.fen, elo = S.elo, seq = ++humanSeq;
  humanTimer = setTimeout(async () => {
    if (gameOverLine(fen)) { S.human = null; $('human').innerHTML = '<div class="muted">Partie ist zu Ende.</div>'; drawArrows(); return; }
    try {
      const res = await maia.predict(fen, elo);
      if (seq !== humanSeq) return;
      S.human = res;
      renderHuman(fen, res);
      drawArrows();
    } catch (err) {
      $('human').innerHTML = `<div class="muted">Fehler: ${esc(err.message)}</div>`;
    }
  }, 60);
}

function renderHuman(fen, res) {
  const c = new Chess(fen);
  let html = '';
  for (const m of res.moves.slice(0, 5)) {
    const mv = new Chess(fen).move({ from: m.uci.slice(0, 2), to: m.uci.slice(2, 4), promotion: m.uci[4] });
    const pct = (m.p * 100);
    html += `<div class="hm" data-uci="${m.uci}"><span class="san">${esc(mv ? mv.san : m.uci)}</span><span class="bar"><i style="width:${Math.max(2, pct).toFixed(1)}%"></i></span><span class="pct">${pct.toFixed(pct < 10 ? 1 : 0)}%</span></div>`;
  }
  if (res.whiteWin !== null) {
    html += `<div class="hwin">So spielen Menschen mit ${S.elo} Elo. Gewinnchance laut Maia: Weiß ${(res.whiteWin * 100).toFixed(0)}% · Schwarz ${(100 - res.whiteWin * 100).toFixed(0)}%</div>`;
  }
  $('human').innerHTML = html;
  void c;
}

$('human').addEventListener('click', e => {
  const h = e.target.closest('.hm');
  if (h) playMove(h.dataset.uci);
});

// ── Pfeile ────────────────────────────────────────────────────────────────
function drawArrows() {
  const list = [];
  if (S.humanOn && S.human && S.human.moves) {
    for (const m of S.human.moves.slice(0, 3)) {
      if (m.p < 0.08) continue;
      list.push({ from: m.uci.slice(0, 2), to: m.uci.slice(2, 4), color: '#ff9f43', width: 0.25 + m.p * 0.75, opacity: 0.35 + m.p * 0.5 });
    }
  }
  if (S.engineOn && S.engineLines[0] && S.engineLines[0].pv[0]) {
    const u = S.engineLines[0].pv[0];
    list.push({ from: u.slice(0, 2), to: u.slice(2, 4), color: '#3d8bfd', width: 0.75, opacity: 0.85 });
  }
  board.drawArrows(list);
}

// ── Import / Export ───────────────────────────────────────────────────────
function loadFen(fen) {
  const v = new Chess().validate_fen(fen);
  if (!v.valid) throw new Error('Ungültige FEN: ' + v.error);
  // fehlende Felder ergänzen
  const p = fen.trim().split(/\s+/);
  while (p.length < 6) p.push(['w', '-', '-', '0', '1'][p.length - 1]);
  root = makeNode(p.join(' '));
  headers = {};
  resetReview();
  goTo(root);
}

/** Kopfzeilen auf eigene Zeilen setzen, Leerzeile vor die Züge (chess.js ist da streng) */
function normalizePgn(text) {
  let t = text.replace(/\r\n?/g, '\n').trim();
  t = t.replace(/\]\s*\[/g, ']\n[');
  t = t.replace(/^((?:\[[^\]\n]*\]\n?)+)\s*/, (m, h) => h.trim() + '\n\n');
  return t;
}

function loadPgn(text) {
  const c = new Chess();
  const ok = c.load_pgn(normalizePgn(text), { sloppy: true });
  if (!ok) throw new Error('PGN konnte nicht gelesen werden.');
  headers = c.header();
  const startFen = headers.FEN || START_FEN;
  root = makeNode(startFen);
  const g = new Chess(startFen);
  let n = root;
  for (const h of c.history({ verbose: true })) {
    const m = g.move(h.san);
    if (!m) break;
    const child = makeNode(g.fen(), n, m.san, m.from + m.to + (m.promotion || ''));
    n.children.push(child);
    n = child;
  }
  resetReview();
  const w = headers.White ? `${headers.White}${headers.WhiteElo ? ` (${headers.WhiteElo})` : ''}` : 'Weiß';
  const b = headers.Black ? `${headers.Black}${headers.BlackElo ? ` (${headers.BlackElo})` : ''}` : 'Schwarz';
  setPlayers(w, b);
  goTo(root);
}

function setPlayers(w, b) {
  S.names = { w, b };
  renderPlayers();
}

function renderPlayers() {
  const names = S.names || { w: 'Weiß', b: 'Schwarz' };
  const acc = review ? review.accuracy : null;
  const top = S.flipped ? 'w' : 'b', bottom = S.flipped ? 'b' : 'w';
  $('playerTop').querySelector('.pname').textContent = names[top];
  $('playerBottom').querySelector('.pname').textContent = names[bottom];
  $('playerTop').querySelector('.pacc').textContent = acc ? `Genauigkeit ${acc[top].toFixed(1)}` : '';
  $('playerBottom').querySelector('.pacc').textContent = acc ? `Genauigkeit ${acc[bottom].toFixed(1)}` : '';
}

function exportPgn() {
  const c = new Chess(root.fen);
  if (root.fen !== START_FEN) { c.header('SetUp', '1', 'FEN', root.fen); }
  for (const [k, v] of Object.entries(headers)) if (k !== 'FEN' && k !== 'SetUp') c.header(k, v);
  for (const n of mainlineFrom(root)) c.move(n.san);
  return c.pgn();
}

// ── Game Review ───────────────────────────────────────────────────────────
let reviewEngine = null;
let reviewRunning = false;

function resetReview() {
  review = null;
  $('reviewCard').hidden = true;
  renderPlayers();
}

async function startReview(depth) {
  const nodes = [root, ...mainlineFrom(root)];
  if (nodes.length < 2) { toast('Erst eine Partie importieren oder Züge spielen.'); return; }
  if (reviewRunning) return;
  reviewRunning = true;
  if (!reviewEngine) reviewEngine = new Engine();
  $('reviewCard').hidden = false;
  $('reviewInfo').textContent = '';
  $('reviewBody').innerHTML = '<div class="muted">Analysiere Züge…</div><div class="progress"><i id="reviewProg"></i></div>';
  try {
    review = await reviewGame(nodes, reviewEngine, depth, (done, total) => {
      const p = $('reviewProg');
      if (p) p.style.width = (done / total * 100).toFixed(1) + '%';
      $('reviewInfo').textContent = `${done}/${total}`;
    }, gameOverLine);
    $('reviewInfo').textContent = `Tiefe ${depth}`;
    renderReview();
    renderPlayers();
    refresh();
  } catch (err) {
    $('reviewBody').innerHTML = `<div class="muted">Fehler: ${esc(err.message)}</div>`;
  } finally {
    reviewRunning = false;
  }
}

function renderReview() {
  const r = review;
  const order = ['brilliant', 'great', 'best', 'excellent', 'good', 'inaccuracy', 'mistake', 'miss', 'blunder'];
  let rows = '';
  for (const k of order) {
    const c = CLASSES[k];
    rows += `<tr><td>${r.counts.w[k]}</td><td><span class="ico" style="background:${c.color}">${c.icon}</span> ${c.name}</td><td>${r.counts.b[k]}</td></tr>`;
  }
  // Bewertungsverlauf
  const pts = r.nodes.map((n, i) => {
    const e = r.evalByNode.get(n.id);
    return [i, e ? whiteWinPct(e) : 50];
  });
  const W = 400, H = 90, step = W / Math.max(1, pts.length - 1);
  let d = `M0,${H}`;
  for (const [i, w] of pts) d += ` L${(i * step).toFixed(1)},${(H - w / 100 * H).toFixed(1)}`;
  d += ` L${W},${H} Z`;
  let marks = '';
  r.nodes.forEach((n, i) => {
    const x = r.byNode.get(n.id);
    if (x && ['blunder', 'mistake', 'miss', 'brilliant', 'great'].includes(x.cls)) {
      const e = r.evalByNode.get(n.id);
      marks += `<circle cx="${(i * step).toFixed(1)}" cy="${(H - whiteWinPct(e) / 100 * H).toFixed(1)}" r="3.5" style="fill:${CLASSES[x.cls].color}"/>`;
    }
  });
  $('reviewBody').innerHTML = `
    <div class="acc-row">
      <div class="acc-box w"><div class="n">${r.accuracy.w.toFixed(1)}</div><div class="l">${esc((S.names || {}).w || 'Weiß')}</div></div>
      <div class="acc-box"><div class="n">${r.accuracy.b.toFixed(1)}</div><div class="l">${esc((S.names || {}).b || 'Schwarz')}</div></div>
    </div>
    <svg class="graph" id="graph" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">
      <line x1="0" y1="${H / 2}" x2="${W}" y2="${H / 2}" stroke="#777" stroke-width="1" stroke-dasharray="3 3"/>
      <path d="${d}" fill="#f3f3f3"/>${marks}
      <line id="graphCur" x1="0" y1="0" x2="0" y2="${H}" stroke="${'#5b9cff'}" stroke-width="2"/>
    </svg>
    <table class="cls-table"><tr><td class="muted">Weiß</td><td></td><td class="muted">Schwarz</td></tr>${rows}</table>
    <div class="coach" id="coach"></div>`;
  $('graph').addEventListener('click', e => {
    const rect = e.currentTarget.getBoundingClientRect();
    const i = Math.round((e.clientX - rect.left) / rect.width * (pts.length - 1));
    if (r.nodes[i]) goTo(r.nodes[i]);
  });
  renderCoach();
}

function renderCoach() {
  if (!review) return;
  const g = $('graphCur');
  const idx = review.nodes.indexOf(cur);
  if (g) {
    const x = idx < 0 ? -10 : idx / Math.max(1, review.nodes.length - 1) * 400;
    g.setAttribute('x1', x); g.setAttribute('x2', x);
  }
  const el = $('coach');
  if (!el) return;
  const r = review.byNode.get(cur.id);
  if (!r) { el.innerHTML = '<span class="muted">Klick auf einen Zug, um seine Bewertung zu sehen.</span>'; return; }
  const c = CLASSES[r.cls];
  let txt = `<span class="ico" style="background:${c.color};display:inline-grid;place-items:center;width:22px;height:22px;border-radius:50%;color:#fff;font-weight:800;font-size:11px">${c.icon}</span>
    <span><b>${esc(cur.san)}</b> ist ${c.phrase}.`;
  if (r.bestSan && r.bestUci !== cur.uci && !['best', 'brilliant', 'great'].includes(r.cls)) {
    txt += ` Besser war <b>${esc(r.bestSan)}</b> (${scoreText(r.bestLine)}).`;
  }
  txt += '</span>';
  el.innerHTML = txt;
}

// ── Bedienung ─────────────────────────────────────────────────────────────
document.querySelectorAll('[data-nav]').forEach(b => b.addEventListener('click', () => nav(b.dataset.nav)));
document.addEventListener('keydown', e => {
  if (e.target.matches('input, textarea, select')) return;
  if (e.key === 'ArrowLeft') { nav('prev'); e.preventDefault(); }
  else if (e.key === 'ArrowRight') { nav('next'); e.preventDefault(); }
  else if (e.key === 'ArrowUp') { nav('start'); e.preventDefault(); }
  else if (e.key === 'ArrowDown') { nav('end'); e.preventDefault(); }
  else if (e.key === 'f' || e.key === 'F') flip();
});

function flip() {
  S.flipped = !S.flipped;
  board.setFlipped(S.flipped);
  renderPlayers();
  drawArrows();
  setEvalBar(S.engineLines[0] || bestKnownLine());
}
$('btnFlip').onclick = flip;

$('btnNew').onclick = () => {
  root = makeNode(START_FEN);
  headers = {};
  setPlayers('Weiß', 'Schwarz');
  resetReview();
  goTo(root);
};

$('engineOn').onchange = e => { S.engineOn = e.target.checked; analyzeCurrent(); drawArrows(); };
$('humanOn').onchange = e => { S.humanOn = e.target.checked; updateHuman(); };
$('multipv').onchange = e => { S.multipv = +e.target.value; analyzeCurrent(); };
$('elo').oninput = e => { S.elo = +e.target.value; $('eloVal').textContent = S.elo; updateHuman(); };

$('fen').addEventListener('change', e => {
  try { loadFen(e.target.value); } catch (err) { toast(err.message); $('fen').value = cur.fen; }
});

$('btnImport').onclick = () => { $('importErr').textContent = ''; $('importDlg').showModal(); $('importText').focus(); };
$('importOk').onclick = e => {
  e.preventDefault();
  const text = $('importText').value.trim();
  if (!text) return;
  try {
    if (/^[rnbqkpRNBQKP1-8]+(\/[rnbqkpRNBQKP1-8]+){7}(\s|$)/.test(text)) loadFen(text);
    else loadPgn(text);
    $('importDlg').close();
  } catch (err) {
    $('importErr').textContent = err.message;
  }
};

$('btnReview').onclick = () => $('reviewDlg').showModal();
$('reviewOk').onclick = e => {
  e.preventDefault();
  $('reviewDlg').close();
  startReview(+$('reviewDepth').value);
};

$('btnPgn').onclick = async () => {
  try { await navigator.clipboard.writeText(exportPgn()); toast('PGN kopiert'); } catch { toast('Kopieren nicht möglich'); }
};
$('btnCopyFen').onclick = async () => {
  try { await navigator.clipboard.writeText(location.href); toast('Link zur Stellung kopiert'); } catch { toast('Kopieren nicht möglich'); }
};

// PGN/FEN direkt mit Strg+V einfügen (außerhalb von Eingabefeldern)
document.addEventListener('paste', e => {
  if (e.target.matches('input, textarea')) return;
  const text = (e.clipboardData || window.clipboardData).getData('text');
  if (!text) return;
  try {
    if (/^[rnbqkpRNBQKP1-8]+(\/[rnbqkpRNBQKP1-8]+){7}(\s|$)/.test(text.trim())) loadFen(text.trim());
    else loadPgn(text);
    toast('Eingefügt');
  } catch { /* kein Schach-Text */ }
});

let toastTimer = 0;
function toast(msg) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 2200);
}

// ── Start ─────────────────────────────────────────────────────────────────
const startParam = new URL(location.href).searchParams.get('fen');
setPlayers('Weiß', 'Schwarz');
if (startParam) {
  try { loadFen(startParam); } catch { goTo(root); }
} else {
  goTo(root);
}
