import { Chess } from './lib/chess.js';
import { Board, PIECE_IMG } from './board.js';
import { Engine, whiteWinPct, scoreText, whiteAhead } from './engine.js';
import { Maia } from './maia.js';
import { CLASSES, reviewGame } from './review.js';
import { scanImage } from './imagescan.js';

const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const $ = id => document.getElementById(id);
const ARROW_GREEN = ['#5c9e16', '#79b23f', '#9cc67a', '#b4d39c', '#c6ddb5'];
const ARROW_BLUE = ['#2f95e0', '#5aaeea', '#86c4f0'];

// ── Einstellungen (bleiben im Browser gespeichert) ───────────────────────
const SETTINGS_KEY = 'flosh-settings';
const saved = (() => { try { return JSON.parse(localStorage.getItem(SETTINGS_KEY)) || {}; } catch { return {}; } })();

const S = {
  flipped: false,
  engineOn: saved.engineOn ?? true,
  humanOn: saved.humanOn ?? false,
  arrowsOn: saved.arrowsOn ?? true,
  coords: saved.coords ?? true,
  theme: saved.theme || 'blue',
  multipv: saved.multipv || 3,
  depth: saved.depth || 22,
  elo: saved.elo || 1500,
  engineLines: [],
  engineRunning: false,
  human: null,
  editing: false,
};
function saveSettings() {
  const { engineOn, humanOn, arrowsOn, coords, theme, multipv, depth, elo } = S;
  try { localStorage.setItem(SETTINGS_KEY, JSON.stringify({ engineOn, humanOn, arrowsOn, coords, theme, multipv, depth, elo })); } catch { /* privat */ }
}

// ── Zugbaum ───────────────────────────────────────────────────────────────
let nextId = 1;
function makeNode(fen, parent = null, san = null, uci = null) {
  return { id: nextId++, fen, parent, san, uci, children: [] };
}
let root = makeNode(START_FEN);
let cur = root;
let headers = {};
let review = null;            // Ergebnis des Game Reviews (Map nodeId -> Bewertung)

// ── Komponenten ───────────────────────────────────────────────────────────
const board = new Board({
  el: $('board'),
  arrowsEl: $('arrows'),
  promoEl: $('promo'),
  onMove: (from, to, promo) => playMove(from + to + (promo || '')),
  getDests: sq => new Chess(cur.fen).moves({ square: sq, verbose: true }).map(m => m.to),
  turn: () => cur.fen.split(' ')[1],
  onEdit: ev => editAction(ev),
  onPromoOpen: (from, to, mark) => advisePromotion(from, to, mark),
});

const engine = new Engine();
engine.onReady = () => analyzeCurrent();
let crashedFen = null;   // Stellung, an der Stockfish abgestürzt ist – nicht erneut versuchen
engine.onCrash = job => {
  if (job) crashedFen = job.fen;
  toast('Stockfish kann diese Stellung nicht analysieren');
};

/** Unmögliches Material (mehr umgewandelte Figuren als fehlende Bauern) – daran stürzt Stockfish ab */
function materialError(fen) {
  const pos = fen.split(' ')[0];
  const n = ch => pos.split(ch).length - 1;
  for (const [white, name] of [[true, 'Weiß'], [false, 'Schwarz']]) {
    const c = ch => n(white ? ch.toUpperCase() : ch);
    const pawns = c('p');
    const extra = Math.max(0, c('q') - 1) + Math.max(0, c('r') - 2) + Math.max(0, c('b') - 2) + Math.max(0, c('n') - 2);
    if (pawns > 8) return `${name} hat mehr als 8 Bauern.`;
    if (extra > 8 - pawns) return `${name} hat zu viele Figuren (mehr Umwandlungen als fehlende Bauern).`;
  }
  return '';
}

let maia = null;
function ensureMaia() {
  if (maia) return;
  maia = new Maia();
  maia.onProgress = (loaded, total) => {
    $('human').innerHTML = `<div class="muted">Human-Moves-Modell wird geladen (nur beim ersten Mal, ${(total / 1048576).toFixed(0)} MB)… ${Math.round(loaded / total * 100)}%</div>
      <div class="progress"><i style="width:${(loaded / total * 100).toFixed(1)}%"></i></div>`;
  };
  maia.load().then(() => updateHuman()).catch(err => {
    $('human').innerHTML = `<div class="muted">Human Moves konnten nicht geladen werden: ${esc(err.message)}</div>`;
  });
}

// ── Navigation & Züge ─────────────────────────────────────────────────────
function addMove(node, uci) {
  const existing = node.children.find(c => c.uci === uci);
  if (existing) return existing;
  const c = new Chess(node.fen);
  const m = c.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] || 'q' });
  if (!m) return null;
  const child = makeNode(c.fen(), node, m.san, m.from + m.to + (m.promotion || ''));
  node.children.push(child);
  return child;
}

function playMove(uci) {
  const n = addMove(cur, uci);
  if (n) goTo(n);
}

/** Mehrere Züge (z.B. eine Engine-Linie) auf einmal spielen */
function playLine(ucis) {
  let n = cur;
  for (const u of ucis) { const next = addMove(n, u); if (!next) break; n = next; }
  if (n !== cur) goTo(n);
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
  if (S.editing) return;
  if (dir === 'prev' && cur.parent) goTo(cur.parent);
  else if (dir === 'next' && cur.children.length) goTo(cur.children[0]);
  else if (dir === 'start') goTo(root);
  else if (dir === 'end') { let n = cur; while (n.children.length) n = n.children[0]; goTo(n); }
}

// ── Darstellung ───────────────────────────────────────────────────────────
function positionMap(fen) {
  const map = new Map();
  const b = new Chess(fen).board();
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
  $('fenTurnIco').src = PIECE_IMG(turn, 'k');
  $('fenTurnIco').title = turn === 'w' ? 'Weiß am Zug' : 'Schwarz am Zug';
  $('navInfo').textContent = cur.parent ? `${moveNo(cur).num}${moveNo(cur).white ? '.' : '…'} ${cur.san}` : (root.fen === START_FEN ? 'Startstellung' : 'Eigene Stellung');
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
    let alts = '';
    if (!first && n.parent.children[0] === n && n.parent.children.length > 1) {
      for (const alt of n.parent.children.slice(1)) alts += `(${variationHtml(alt).trim()}) `;
    }
    html += alts;
    first = !!alts;
    n = n.children[0] || null;
  }
  return html;
}

function renderMoves() {
  const el = $('moves');
  const main = mainlineFrom(root);
  let html = '';
  for (const alt of root.children.slice(1)) html += `<span class="var">${variationHtml(alt)}</span>`;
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
      if (g.parent === root) continue;  // Abzweigungen am Anfang stehen schon oben
      for (const alt of g.parent.children.slice(1)) html += `<span class="var">${variationHtml(alt)}</span>`;
    }
    i += group.length;
  }
  if (!main.length && root.children.length <= 1) html = '<div class="muted">Zieh eine Figur, füge ein Bild/PGN ein oder bearbeite das Brett.</div>';
  el.innerHTML = html;
  const curEl = el.querySelector('.mv.cur');
  if (curEl) {
    const top = curEl.offsetTop - el.offsetTop;
    if (top < el.scrollTop || top > el.scrollTop + el.clientHeight - 30) el.scrollTop = top - el.clientHeight / 2;
  }
}

function findNode(id, n = root) {
  if (n.id === id) return n;
  for (const c of n.children) { const r = findNode(id, c); if (r) return r; }
  return null;
}

$('moves').addEventListener('click', e => {
  const t = e.target.closest('.mv');
  if (!t) return;
  const n = findNode(+t.dataset.id);
  if (n) goTo(n);
});

// ── Engine ────────────────────────────────────────────────────────────────
function gameOverLine(fen) {
  const c = new Chess(fen);
  if (c.in_checkmate()) return { mate: 0, mateWinner: fen.split(' ')[1] === 'w' ? 'b' : 'w', pv: [], depth: 0, text: 'Schachmatt' };
  if (c.in_stalemate()) return { cp: 0, pv: [], depth: 0, text: 'Patt' };
  if (c.insufficient_material()) return { cp: 0, pv: [], depth: 0, text: 'Remis' };
  return null;
}

function setRunning(on) {
  S.engineRunning = on;
  $('depthBubble').classList.toggle('run', on);
}

let analysisSeq = 0;
function analyzeCurrent() {
  if (S.editing) return;
  analysisSeq++;
  S.engineLines = [];
  const over = gameOverLine(cur.fen);
  if (!S.engineOn || over) {
    engine.stop();
    setRunning(false);
    $('lines').innerHTML = over ? '' : '<div class="line-msg">Engine ist aus (Einstellungen ⚙).</div>';
    renderBest(over ? { over: over.text, line: over } : { off: true });
    setEvalBar(over || bestKnownLine());
    return;
  }
  if (cur.fen === crashedFen) {
    engine.stop();
    setRunning(false);
    $('lines').innerHTML = '<div class="line-msg">Stockfish kann diese Stellung nicht analysieren.</div>';
    renderBest({ over: 'Keine Analyse' });
    return;
  }
  if (!engine.ready) return;
  const fen = cur.fen, seq = ++analysisSeq;
  let lastDraw = 0, timer = 0;
  setRunning(true);
  engine.analyze({
    fen,
    multipv: S.multipv,
    depth: S.depth,
    onInfo: job => {
      if (seq !== analysisSeq) return;
      S.engineLines = job.lines;
      const now = performance.now();
      clearTimeout(timer);
      if (now - lastDraw < 120) { timer = setTimeout(() => job.onInfo(job), 130); return; }
      lastDraw = now;
      renderLines(job);
    },
    onDone: job => {
      if (seq !== analysisSeq) return;
      clearTimeout(timer);
      if (job) { S.engineLines = job.lines; renderLines(job); }
      setRunning(false);
    },
  });
  $('lines').innerHTML = '<div class="line-msg">Rechne…</div>';
  renderBest(null);
}

function bestKnownLine() {
  const r = review && review.evalByNode.get(cur.id);
  return r || null;
}

function pvToSan(fen, pv, max = 14) {
  const c = new Chess(fen);
  const out = [];
  for (const u of pv.slice(0, max)) {
    const m = c.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] });
    if (!m) break;
    out.push({ san: m.san, white: m.color === 'w', piece: m.piece, color: m.color });
  }
  return out;
}

function renderBest(line) {
  const card = $('bestCard');
  card.classList.remove('over');
  const evalEl = $('bestEval');
  if (line && (line.over || line.off)) {
    card.classList.add('over');
    $('bestSan').textContent = line.off ? 'Engine aus' : line.over;
    $('bestPiece').hidden = true;
    evalEl.textContent = line.line ? scoreText(line.line).replace(/^\+/, '+') : '–';
    evalEl.className = 'chip big' + (line.line && !whiteAhead(line.line) ? ' b' : '');
    return;
  }
  if (!line || !line.pv || !line.pv[0]) {
    $('bestSan').textContent = '…';
    $('bestPiece').hidden = true;
    evalEl.textContent = '…';
    evalEl.className = 'chip big';
    return;
  }
  const [m] = pvToSan(cur.fen, line.pv, 1);
  $('bestSan').textContent = m ? m.san : line.pv[0];
  if (m) { $('bestPiece').src = PIECE_IMG(m.color, m.piece); $('bestPiece').hidden = false; }
  evalEl.textContent = scoreText(line);
  evalEl.className = 'chip big' + (whiteAhead(line) ? '' : ' b');
}

const openLines = new Set();
function renderLines(job) {
  const turn = cur.fen.split(' ')[1];
  const full = +cur.fen.split(' ')[5];
  let html = '';
  job.lines.forEach((line, k) => {
    if (!line) return;
    const sans = pvToSan(cur.fen, line.pv);
    let pv = '';
    sans.forEach((m, i) => {
      const n = full + Math.floor((i + (turn === 'b' ? 1 : 0)) / 2);
      if (m.white) pv += `<span class="mn">${n}.</span>`;
      else if (i === 0) pv += `<span class="mn">${n}…</span>`;
      pv += `<span class="m${i === 0 ? ' first' : ''}" data-i="${i}">${esc(m.san)}</span> `;
    });
    const color = ARROW_GREEN[k] || ARROW_GREEN[4];
    html += `<div class="line${openLines.has(k) ? ' open' : ''}" data-k="${k}">
      <span class="num" style="background:${color}">${k + 1}</span>
      <span class="chip ${whiteAhead(line) ? '' : 'b'}">${scoreText(line)}</span>
      <span class="pv">${pv}</span>
      <button class="exp" title="Ganze Linie zeigen"><svg><use href="#i-chev"/></svg></button></div>`;
  });
  $('lines').innerHTML = html || '<div class="line-msg">Rechne…</div>';
  $('depthBubble').textContent = job.depth || S.depth;
  renderBest(job.lines[0]);
  setEvalBar(job.lines[0]);
  drawArrows();
}

$('lines').addEventListener('click', e => {
  const l = e.target.closest('.line');
  if (!l) return;
  const k = +l.dataset.k;
  if (e.target.closest('.exp')) {
    if (openLines.has(k)) openLines.delete(k); else openLines.add(k);
    l.classList.toggle('open');
    return;
  }
  const line = S.engineLines[k];
  if (!line) return;
  const m = e.target.closest('.m');
  playLine(line.pv.slice(0, m ? +m.dataset.i + 1 : 1));
});

function setEvalBar(line) {
  const pct = line ? whiteWinPct(line) : 50;
  const bar = $('evalbar');
  bar.classList.toggle('flipped', S.flipped);
  $('evalfill').style.height = pct + '%';
  const t = $('evaltext');
  t.textContent = line ? scoreText(line).replace('+', '').replace('-', '') : '0.0';
  const whiteBetter = pct >= 50;
  const atBottom = whiteBetter !== S.flipped;
  t.className = 'evaltext ' + (atBottom ? 'bottom' : 'top');
  t.style.color = whiteBetter ? '#333' : '#fff';
}

// Tiefe
function renderDepth() {
  const r = $('depthRange');
  const v = Math.min(+r.max, Math.max(+r.min, S.depth));
  r.value = v;
  const p = (v - r.min) / (r.max - r.min) * 100;
  r.style.setProperty('--p', p + '%');
  const b = $('depthBubble');
  b.style.left = `calc(${p}% + ${((0.5 - p / 100) * 34).toFixed(1)}px)`;
  if (!S.engineRunning) b.textContent = S.depth;
}
$('depthRange').oninput = e => { S.depth = +e.target.value; $('depthBubble').textContent = S.depth; renderDepth(); };
$('depthRange').onchange = () => { saveSettings(); analyzeCurrent(); };
$('btnDeeper').onclick = () => {
  S.depth = Math.min(99, S.depth + 5);
  renderDepth();
  $('depthBubble').textContent = S.depth;
  saveSettings();
  analyzeCurrent();
};

// ── Human Moves (Maia) ────────────────────────────────────────────────────
let humanTimer = 0, humanSeq = 0;
function updateHuman() {
  if (!S.humanOn || S.editing) { S.human = null; drawArrows(); return; }
  ensureMaia();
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
  let html = '';
  res.moves.slice(0, 5).forEach((m, k) => {
    const mv = new Chess(fen).move({ from: m.uci.slice(0, 2), to: m.uci.slice(2, 4), promotion: m.uci[4] });
    const pct = m.p * 100;
    html += `<div class="hm" data-uci="${m.uci}"><span class="n"${k > 2 ? ' style="background:#555;color:#ddd;border-color:#555"' : ''}>${k + 1}</span><span class="san">${esc(mv ? mv.san : m.uci)}</span><span class="bar"><i style="width:${Math.max(2, pct).toFixed(1)}%"></i></span><span class="pct">${pct.toFixed(pct < 10 ? 1 : 0)}%</span></div>`;
  });
  if (res.whiteWin !== null) {
    html += `<div class="hwin">So spielen Menschen mit ${S.elo} Elo. Gewinnchance laut Maia: Weiß ${(res.whiteWin * 100).toFixed(0)}% · Schwarz ${(100 - res.whiteWin * 100).toFixed(0)}%</div>`;
  }
  $('human').innerHTML = html;
}

$('human').addEventListener('click', e => {
  const h = e.target.closest('.hm');
  if (h) playMove(h.dataset.uci);
});

function setHuman(on) {
  S.humanOn = on;
  $('humanOn').checked = on;
  $('humanBody').hidden = !on;
  saveSettings();
  updateHuman();
}

// ── Umwandlung: welche Figur empfiehlt Stockfish? ─────────────────────────
/** 'wq' für "e7e8q", sonst null */
function promoPiece(uci) { return uci[4] ? cur.fen.split(' ')[1] + uci[4] : null; }

let promoEngine = null, promoSeq = 0;
async function advisePromotion(from, to, mark) {
  if (!S.engineOn) return;
  const seq = ++promoSeq, fen = cur.fen, white = fen.split(' ')[1] === 'w';
  // Sofort: was die laufende Analyse für diesen Zug schon weiß
  const known = S.engineLines.find(l => l && l.pv[0] && l.pv[0].slice(0, 4) === from + to);
  let best = known ? known.pv[0][4] : null;
  if (best) mark({ best });
  // Dann jede der vier Figuren kurz durchrechnen
  promoEngine ||= new Engine();
  const scores = {}, value = {};
  for (const t of ['q', 'n', 'r', 'b']) {
    const c = new Chess(fen);
    if (!c.move({ from, to, promotion: t })) continue;
    const over = gameOverLine(c.fen());
    const job = over ? null : await promoEngine.evaluate(c.fen(), 14, 1);
    if (seq !== promoSeq) return;
    const line = over || (job && job.lines[0]);
    if (!line) continue;
    scores[t] = over && over.cp === 0 ? '½' : over ? '#' : scoreText(line);
    let v = line.cp ?? 0;
    if (line.mate != null) v = over ? (line.mateWinner === 'w' ? 1e6 : -1e6) : Math.sign(line.mate) * (1e5 - Math.abs(line.mate));
    value[t] = white ? v : -v;
    mark({ best, scores });
  }
  // Die tiefere Hauptanalyse hat Vorrang; bei Gleichstand gewinnt die Dame (steht zuerst)
  if (!best) best = Object.keys(value).reduce((a, t) => (a === null || value[t] > value[a] ? t : a), null);
  mark({ best, scores });
}

// ── Pfeile ────────────────────────────────────────────────────────────────
function drawArrows() {
  const list = [];
  if (S.arrowsOn && !S.editing) {
    if (S.humanOn && S.human && S.human.moves) {
      S.human.moves.slice(0, 3).forEach((m, k) => {
        if (k > 0 && m.p < 0.04) return;
        list.push({ from: m.uci.slice(0, 2), to: m.uci.slice(2, 4), color: ARROW_BLUE[k], opacity: 0.9 - k * 0.12, label: k + 1, ink: '#06213a', promo: promoPiece(m.uci) });
      });
    } else if (S.engineOn) {
      const seen = new Set();
      S.engineLines.slice(0, 3).forEach((l, k) => {
        const u = l && l.pv[0];
        if (!u || seen.has(u.slice(0, 4))) return;
        seen.add(u.slice(0, 4));
        list.push({ from: u.slice(0, 2), to: u.slice(2, 4), color: ARROW_GREEN[k], opacity: 0.92 - k * 0.1, label: k + 1, promo: promoPiece(u) });
      });
    }
  }
  board.drawArrows(list);
}

// ── Import / Export ───────────────────────────────────────────────────────
function looksLikeFen(t) { return /^[rnbqkpRNBQKP1-8]+(\/[rnbqkpRNBQKP1-8]+){7}(\s|$)/.test(t.trim()); }

function loadFen(fen) {
  const p = fen.trim().split(/\s+/);
  while (p.length < 6) p.push(['w', '-', '-', '0', '1'][p.length - 1]);
  const v = new Chess().validate_fen(p.join(' '));
  if (!v.valid) throw new Error('Ungültige FEN: ' + v.error);
  const me = materialError(p[0]);
  if (me) throw new Error(me);
  root = makeNode(p.join(' '));
  headers = {};
  setPlayers('Weiß', 'Schwarz');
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

function loadText(text) {
  if (looksLikeFen(text)) loadFen(text.trim());
  else loadPgn(text);
}

function setPlayers(w, b) {
  S.names = { w, b };
  renderPlayers();
}

function renderPlayers() {
  const names = S.names || { w: 'Weiß', b: 'Schwarz' };
  const acc = review ? review.accuracy : null;
  const top = S.flipped ? 'w' : 'b', bottom = S.flipped ? 'b' : 'w';
  for (const [id, side] of [['playerTop', top], ['playerBottom', bottom]]) {
    const el = $(id);
    el.querySelector('.pname').textContent = names[side];
    el.querySelector('.pdot').className = 'pdot' + (side === 'w' ? ' w' : '');
    el.querySelector('.pacc').textContent = acc ? `Genauigkeit ${acc[side].toFixed(1)}` : '';
  }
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
    <div class="review-body">
    <div class="acc-row">
      <div class="acc-box"><div class="n">${r.accuracy.w.toFixed(1)}</div><div class="l">${esc((S.names || {}).w || 'Weiß')}</div></div>
      <div class="acc-box"><div class="n">${r.accuracy.b.toFixed(1)}</div><div class="l">${esc((S.names || {}).b || 'Schwarz')}</div></div>
    </div>
    <svg class="graph" id="graph" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">
      <line x1="0" y1="${H / 2}" x2="${W}" y2="${H / 2}" stroke="#777" stroke-width="1" stroke-dasharray="3 3"/>
      <path d="${d}" fill="#f3f3f3"/>${marks}
      <line id="graphCur" x1="0" y1="0" x2="0" y2="${H}" stroke="#fcc62e" stroke-width="2"/>
    </svg>
    <table class="cls-table"><tr><td class="muted">Weiß</td><td></td><td class="muted">Schwarz</td></tr>${rows}</table>
    <div class="coach" id="coach"></div>
    </div>`;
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
  let txt = `<span class="ico" style="background:${c.color};display:inline-grid;place-items:center;width:22px;height:22px;border-radius:50%;color:#fff;font-weight:800;font-size:11px;flex:none">${c.icon}</span>
    <span><b>${esc(cur.san)}</b> ist ${c.phrase}.`;
  if (r.bestSan && r.bestUci !== cur.uci && !['best', 'brilliant', 'great'].includes(r.cls)) {
    txt += ` Besser war <b>${esc(r.bestSan)}</b> (${scoreText(r.bestLine)}).`;
  }
  txt += '</span>';
  el.innerHTML = txt;
}

// ── Brett bearbeiten ──────────────────────────────────────────────────────
const ED = { pos: new Map(), turn: 'w', castle: new Set(), tool: 'move' };
const PALETTE = ['wk', 'wq', 'wr', 'wb', 'wn', 'wp', 'bk', 'bq', 'br', 'bb', 'bn', 'bp'];

$('palette').innerHTML = PALETTE.map(p => `<button data-tool="${p}" title="${p}"><img src="${PIECE_IMG(p[0], p[1])}" alt=""></button>`).join('');

function castlePossible(c) {
  const at = (sq, color, type) => { const p = ED.pos.get(sq); return p && p.color === color && p.type === type; };
  return {
    K: at('e1', 'w', 'k') && at('h1', 'w', 'r'),
    Q: at('e1', 'w', 'k') && at('a1', 'w', 'r'),
    k: at('e8', 'b', 'k') && at('h8', 'b', 'r'),
    q: at('e8', 'b', 'k') && at('a8', 'b', 'r'),
  }[c];
}

function editorFen() {
  let rows = [];
  for (let r = 8; r >= 1; r--) {
    let row = '', empty = 0;
    for (const f of 'abcdefgh') {
      const p = ED.pos.get(f + r);
      if (!p) { empty++; continue; }
      if (empty) { row += empty; empty = 0; }
      row += p.color === 'w' ? p.type.toUpperCase() : p.type;
    }
    if (empty) row += empty;
    rows.push(row);
  }
  const castle = ['K', 'Q', 'k', 'q'].filter(c => ED.castle.has(c) && castlePossible(c)).join('') || '-';
  return `${rows.join('/')} ${ED.turn} ${castle} - 0 1`;
}

function validateEditor(fen) {
  const pieces = [...ED.pos.values()];
  const kings = c => pieces.filter(p => p.type === 'k' && p.color === c).length;
  if (kings('w') !== 1) return 'Weiß braucht genau einen König.';
  if (kings('b') !== 1) return 'Schwarz braucht genau einen König.';
  for (const [sq, p] of ED.pos) if (p.type === 'p' && (sq[1] === '1' || sq[1] === '8')) return `Bauer auf ${sq} ist nicht erlaubt.`;
  const me = materialError(fen);
  if (me) return me;
  const v = new Chess().validate_fen(fen);
  if (!v.valid) return v.error;
  const other = fen.replace(/ [wb] /, ED.turn === 'w' ? ' b ' : ' w ');
  const c = new Chess();
  if (c.load(other) && c.in_check()) return `${ED.turn === 'w' ? 'Schwarz' : 'Weiß'} steht im Schach, obwohl ${ED.turn === 'w' ? 'Weiß' : 'Schwarz'} am Zug ist.`;
  return '';
}

function renderEditor() {
  board.render({ position: ED.pos, last: null, check: null, badge: null });
  board.drawArrows([]);
  document.querySelectorAll('#palette button, .edit-tools .tool').forEach(b => b.classList.toggle('on', b.dataset.tool === ED.tool));
  document.querySelectorAll('#turnSeg button').forEach(b => b.classList.toggle('on', b.dataset.v === ED.turn));
  document.querySelectorAll('.castle input').forEach(i => {
    const ok = castlePossible(i.dataset.c);
    i.disabled = !ok;
    i.checked = ok && ED.castle.has(i.dataset.c);
  });
  const fen = editorFen();
  if (document.activeElement !== $('editFen')) $('editFen').value = fen;
  const err = validateEditor(fen);
  $('editErr').textContent = err;
  $('edDone').disabled = !!err;
  $('edDone').style.opacity = err ? .5 : 1;
}

function openEditor(position, { turn, note = '', flipped } = {}) {
  S.editing = true;
  analysisSeq++;
  document.body.classList.add('editing');
  engine.stop();
  setRunning(false);
  board.editMode = true;
  board.selected = null;
  ED.pos = position ? new Map(position) : positionMap(cur.fen);
  ED.turn = turn || cur.fen.split(' ')[1];
  const c = position ? 'KQkq' : cur.fen.split(' ')[2];
  ED.castle = new Set(c === '-' ? [] : c.split(''));
  if (flipped !== undefined && flipped !== S.flipped) flip();
  $('editNote').textContent = note;
  $('analysisPanel').hidden = true;
  $('editPanel').hidden = false;
  renderEditor();
}

function closeEditor(apply) {
  if (apply) {
    const fen = editorFen();
    if (validateEditor(fen)) return;
  }
  S.editing = false;
  document.body.classList.remove('editing');
  board.editMode = false;
  $('analysisPanel').hidden = false;
  $('editPanel').hidden = true;
  if (apply) loadFen(editorFen());
  else refresh();
}

function editAction(ev) {
  if (!S.editing) return;
  if (ev.type === 'remove') ED.pos.delete(ev.sq);
  else if (ev.type === 'move') { const p = ED.pos.get(ev.from); ED.pos.delete(ev.from); ED.pos.set(ev.to, p); }
  else if (ev.type === 'place') {
    if (ED.tool === 'erase') ED.pos.delete(ev.sq);
    else if (ED.tool !== 'move') {
      const want = { color: ED.tool[0], type: ED.tool[1] };
      const have = ED.pos.get(ev.sq);
      if (have && have.color === want.color && have.type === want.type) ED.pos.delete(ev.sq);
      else ED.pos.set(ev.sq, want);
    }
  }
  renderEditor();
}

$('editPanel').addEventListener('click', e => {
  const t = e.target.closest('[data-tool]');
  if (t) { ED.tool = t.dataset.tool; renderEditor(); return; }
  const tv = e.target.closest('#turnSeg button');
  if (tv) { ED.turn = tv.dataset.v; renderEditor(); }
});
document.querySelectorAll('.castle input').forEach(i => i.onchange = () => {
  if (i.checked) ED.castle.add(i.dataset.c); else ED.castle.delete(i.dataset.c);
  renderEditor();
});
$('edStart').onclick = () => { ED.pos = positionMap(START_FEN); ED.turn = 'w'; ED.castle = new Set('KQkq'); renderEditor(); };
$('edClear').onclick = () => { ED.pos = new Map(); ED.castle = new Set(); renderEditor(); };
$('edFlip').onclick = () => {
  const rot = new Map();
  for (const [sq, p] of ED.pos) rot.set('abcdefgh'[7 - 'abcdefgh'.indexOf(sq[0])] + (9 - +sq[1]), p);
  ED.pos = rot;
  ED.castle = new Set('KQkq');
  renderEditor();
};
$('editFen').addEventListener('change', e => {
  const fen = e.target.value.trim();
  const p = fen.split(/\s+/);
  while (p.length < 6) p.push(['w', '-', '-', '0', '1'][p.length - 1]);
  const v = new Chess().validate_fen(p.join(' '));
  if (!v.valid) { $('editErr').textContent = 'Ungültige FEN: ' + v.error; return; }
  ED.pos = positionMap(p.join(' '));
  ED.turn = p[1];
  ED.castle = new Set(p[2] === '-' ? [] : p[2].split(''));
  renderEditor();
});
$('btnEdit').onclick = () => openEditor();
$('edCancel').onclick = () => closeEditor(false);
$('edDone').onclick = () => closeEditor(true);

// ── Bild-Import ───────────────────────────────────────────────────────────
async function handleImage(blob) {
  $('scanOverlay').hidden = false;
  try {
    const res = await scanImage(blob);
    if (S.editing) closeEditor(false);
    openEditor(res.position, {
      turn: res.flipped ? 'b' : 'w',
      flipped: res.flipped,
      note: res.sure ? `${res.pieces} Figuren erkannt – bitte prüfen`
        : `${res.pieces} Figuren erkannt. Keine Koordinaten im Bild: Ausrichtung geschätzt, sonst „Spiegeln“`,
    });
    // Wäre die Stellung so unmöglich (falsche Seite im Schach), die andere Seite ziehen lassen
    if (validateEditor(editorFen())) {
      const t = ED.turn;
      ED.turn = t === 'w' ? 'b' : 'w';
      if (validateEditor(editorFen())) ED.turn = t;
      renderEditor();
    }
    toast('Bild erkannt – prüf die Stellung und klick auf „Analysieren“');
  } catch (err) {
    toast(err.message || 'Bild konnte nicht gelesen werden');
  } finally {
    $('scanOverlay').hidden = true;
  }
}

$('btnPicture').onclick = () => $('fileInput').click();
$('fileInput').onchange = e => {
  const f = e.target.files[0];
  if (f) handleImage(f);
  e.target.value = '';
};

// Drag & Drop: Bilder und .pgn-Dateien
let dragDepth = 0;
const hasFiles = e => e.dataTransfer && [...e.dataTransfer.types].includes('Files');
window.addEventListener('dragenter', e => { if (!hasFiles(e)) return; dragDepth++; document.body.classList.add('dragging-file'); });
window.addEventListener('dragleave', e => { if (!hasFiles(e)) return; if (--dragDepth <= 0) { dragDepth = 0; document.body.classList.remove('dragging-file'); } });
window.addEventListener('dragover', e => { if (hasFiles(e)) e.preventDefault(); });
window.addEventListener('drop', async e => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  dragDepth = 0;
  document.body.classList.remove('dragging-file');
  const f = e.dataTransfer.files[0];
  if (!f) return;
  if (f.type.startsWith('image/')) return handleImage(f);
  try { const text = await f.text(); if (S.editing) closeEditor(false); loadText(text); toast('Partie geladen'); }
  catch { toast('Datei konnte nicht gelesen werden'); }
});

// Strg+V: Bild, PGN oder FEN
document.addEventListener('paste', e => {
  const cd = e.clipboardData || window.clipboardData;
  if (!cd) return;
  const img = [...(cd.items || [])].find(i => i.type.startsWith('image/'));
  if (img) { e.preventDefault(); handleImage(img.getAsFile()); return; }
  if (e.target.matches('input, textarea')) return;
  const text = cd.getData('text');
  if (!text) return;
  try {
    if (S.editing) closeEditor(false);
    loadText(text);
    toast('Eingefügt');
  } catch { /* kein Schach-Text */ }
});

// ── Bedienung ─────────────────────────────────────────────────────────────
document.querySelectorAll('[data-nav]').forEach(b => b.addEventListener('click', () => nav(b.dataset.nav)));
document.addEventListener('keydown', e => {
  if (e.target.matches('input, textarea, select')) return;
  if (e.key === 'Escape' && S.editing) { closeEditor(false); return; }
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
  if (!S.editing) setEvalBar(S.engineLines[0] || bestKnownLine());
}
$('btnFlip').onclick = flip;

$('btnNew').onclick = () => {
  if (S.editing) closeEditor(false);
  root = makeNode(START_FEN);
  headers = {};
  setPlayers('Weiß', 'Schwarz');
  resetReview();
  goTo(root);
};

// Einstellungen
const pop = $('settingsPop');
$('btnSettings').onclick = e => {
  e.stopPropagation();
  pop.hidden = !pop.hidden;
  $('btnSettings').classList.toggle('on', !pop.hidden);
};
document.addEventListener('pointerdown', e => {
  if (!pop.hidden && !pop.contains(e.target) && !e.target.closest('#btnSettings')) {
    pop.hidden = true;
    $('btnSettings').classList.remove('on');
  }
});

function applyView() {
  document.body.dataset.theme = S.theme;
  document.body.classList.toggle('no-coords', !S.coords);
  document.querySelectorAll('#multipvSeg button').forEach(b => b.classList.toggle('on', +b.dataset.v === S.multipv));
  document.querySelectorAll('#themeSel button').forEach(b => b.classList.toggle('on', b.dataset.t === S.theme));
  $('engineOn').checked = S.engineOn;
  $('arrowsOn').checked = S.arrowsOn;
  $('coordsOn').checked = S.coords;
}
$('engineOn').onchange = e => { S.engineOn = e.target.checked; saveSettings(); analyzeCurrent(); drawArrows(); };
$('arrowsOn').onchange = e => { S.arrowsOn = e.target.checked; saveSettings(); drawArrows(); };
$('coordsOn').onchange = e => { S.coords = e.target.checked; saveSettings(); applyView(); };
$('multipvSeg').onclick = e => {
  const b = e.target.closest('button');
  if (!b) return;
  S.multipv = +b.dataset.v; saveSettings(); applyView(); analyzeCurrent();
};
$('themeSel').onclick = e => {
  const b = e.target.closest('button');
  if (!b) return;
  S.theme = b.dataset.t; saveSettings(); applyView();
};

$('humanOn').onchange = e => setHuman(e.target.checked);
$('elo').oninput = e => { S.elo = +e.target.value; $('eloVal').textContent = S.elo; saveSettings(); updateHuman(); };

$('fen').addEventListener('change', e => {
  try { loadFen(e.target.value); } catch (err) { toast(err.message); $('fen').value = cur.fen; }
});
$('fen').addEventListener('keydown', e => { if (e.key === 'Enter') e.target.blur(); });

$('btnImport').onclick = () => { $('importErr').textContent = ''; $('importDlg').showModal(); $('importText').focus(); };
$('importOk').onclick = e => {
  e.preventDefault();
  const text = $('importText').value.trim();
  if (!text) return;
  try {
    if (S.editing) closeEditor(false);
    loadText(text);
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

async function copy(text, msg) {
  try { await navigator.clipboard.writeText(text); toast(msg); } catch { toast('Kopieren nicht möglich'); }
}
$('btnPgn').onclick = () => copy(exportPgn(), 'PGN kopiert');
$('btnFenCopy').onclick = () => copy(cur.fen, 'FEN kopiert');
$('btnCopyFen').onclick = () => copy(location.href, 'Link zur Stellung kopiert');

let toastTimer = 0;
function toast(msg) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 2600);
}

// ── Start ─────────────────────────────────────────────────────────────────
applyView();
renderDepth();
$('elo').value = S.elo;
$('eloVal').textContent = S.elo;
$('humanOn').checked = S.humanOn;
$('humanBody').hidden = !S.humanOn;
setPlayers('Weiß', 'Schwarz');
const startParam = new URL(location.href).searchParams.get('fen');
if (startParam) {
  try { loadFen(startParam); } catch { goTo(root); }
} else {
  goTo(root);
}
