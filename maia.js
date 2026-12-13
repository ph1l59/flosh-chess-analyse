// Human Moves: Maia 3 sagt voraus, welche Züge Menschen einer bestimmten Elo spielen.
import { Chess } from './lib/chess.js';

const PIECES = ['P', 'N', 'B', 'R', 'Q', 'K', 'p', 'n', 'b', 'r', 'q', 'k'];

export class Maia {
  constructor(base = 'maia/') {
    this.base = base;
    this.worker = new Worker(base + 'maia-worker.js');
    this.ready = false;
    this.nextId = 1;
    this.waiting = new Map();
    this.onProgress = null;
    this._readyPromise = new Promise((res, rej) => { this._resolveReady = res; this._rejectReady = rej; });
    this.worker.onmessage = e => this._msg(e.data);
    this.worker.onerror = e => this._rejectReady(new Error(e.message || 'Maia-Worker-Fehler'));
  }

  async load() {
    const [fwd, rev] = await Promise.all([
      fetch(this.base + 'all_moves_maia3.json').then(r => r.json()),
      fetch(this.base + 'all_moves_maia3_reversed.json').then(r => r.json()),
    ]);
    this.moveIndex = fwd;      // "e2e4" -> Index
    this.moveByIndex = rev;    // Index -> "e2e4"
    this.worker.postMessage({ type: 'load', url: new URL(this.base + 'maia3.onnx', location.href).href });
    return this._readyPromise;
  }

  _msg(m) {
    if (m.type === 'progress') { if (this.onProgress) this.onProgress(m.loaded, m.total); }
    else if (m.type === 'ready') { this.ready = true; this._resolveReady(); }
    else if (m.type === 'result') {
      const w = this.waiting.get(m.id);
      if (w) { this.waiting.delete(m.id); w.resolve(m); }
    } else if (m.type === 'error') {
      if (m.id && this.waiting.has(m.id)) { this.waiting.get(m.id).reject(new Error(m.message)); this.waiting.delete(m.id); }
      else this._rejectReady(new Error(m.message));
    }
  }

  /**
   * Vorhersage für eine Stellung.
   * @returns {Promise<{moves: {uci:string, p:number}[], whiteWin:number}>}
   */
  async predict(fen, elo) {
    if (!this.ready) await this._readyPromise;
    const black = fen.split(' ')[1] === 'b';
    const f = black ? mirrorFen(fen) : fen;

    const tokens = boardTokens(f);
    const chess = new Chess(f);
    const legal = [];
    for (const mv of chess.moves({ verbose: true })) {
      const uci = mv.from + mv.to + (mv.promotion || '');
      const idx = this.moveIndex[uci];
      if (idx !== undefined) legal.push([idx, uci]);
    }
    if (!legal.length) return { moves: [], whiteWin: null };

    const id = this.nextId++;
    const res = await new Promise((resolve, reject) => {
      this.waiting.set(id, { resolve, reject });
      this.worker.postMessage({ type: 'run', id, tokens, elo }, [tokens.buffer]);
    });

    // Wahrscheinlichkeiten nur über legale Züge (Softmax)
    const logits = res.logitsMove;
    let max = -Infinity;
    for (const [idx] of legal) max = Math.max(max, logits[idx]);
    let sum = 0;
    const ex = legal.map(([idx]) => { const v = Math.exp(logits[idx] - max); sum += v; return v; });
    const moves = legal.map(([, uci], i) => ({ uci: black ? mirrorUci(uci) : uci, p: ex[i] / sum }));
    moves.sort((a, b) => b.p - a.p);

    // Wert: [Verlust, Remis, Gewinn] für die Seite am Zug
    const v = res.logitsValue;
    const m = Math.max(v[0], v[1], v[2]);
    const eL = Math.exp(v[0] - m), eD = Math.exp(v[1] - m), eW = Math.exp(v[2] - m);
    let win = (eW + 0.5 * eD) / (eL + eD + eW);
    if (black) win = 1 - win;
    return { moves, whiteWin: win };
  }
}

/** (64, 12)-Kodierung der Figuren, Feld = Reihe*8 + Linie (a1 = 0) */
function boardTokens(fen) {
  const t = new Float32Array(64 * 12);
  const rows = fen.split(' ')[0].split('/');
  for (let rank = 0; rank < 8; rank++) {
    const row = 7 - rank;
    let file = 0;
    for (const ch of rows[rank]) {
      if (ch >= '1' && ch <= '8') { file += +ch; continue; }
      const k = PIECES.indexOf(ch);
      if (k >= 0) t[(row * 8 + file) * 12 + k] = 1;
      file++;
    }
  }
  return t;
}

function mirrorSquare(sq) { return sq[0] + (9 - +sq[1]); }
function mirrorUci(u) { return mirrorSquare(u.slice(0, 2)) + mirrorSquare(u.slice(2, 4)) + u.slice(4); }

/** Brett spiegeln und Farben tauschen, damit immer "Weiß" am Zug ist */
function mirrorFen(fen) {
  const [pos, turn, castle, ep, half = '0', full = '1'] = fen.split(' ');
  const swap = s => s.replace(/[a-zA-Z]/g, c => (c === c.toUpperCase() ? c.toLowerCase() : c.toUpperCase()));
  const p = pos.split('/').reverse().map(swap).join('/');
  let c = '';
  if (castle !== '-') {
    if (castle.includes('k')) c += 'K';
    if (castle.includes('q')) c += 'Q';
    if (castle.includes('K')) c += 'k';
    if (castle.includes('Q')) c += 'q';
  }
  return `${p} ${turn === 'w' ? 'b' : 'w'} ${c || '-'} ${ep === '-' ? '-' : mirrorSquare(ep)} ${half} ${full}`;
}
