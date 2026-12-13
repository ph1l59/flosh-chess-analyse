// Stockfish-Anbindung (UCI über Web Worker).
// Eine Instanz kann immer nur eine Suche gleichzeitig. Eine neue Anfrage stoppt die laufende.

export class Engine {
  constructor(url = 'engine/stockfish.js') {
    this.url = url;
    this.onReady = null;
    this.onCrash = null;  // (job) -> Engine ist abgestürzt und wurde neu gestartet
    this._start();
  }

  _start() {
    this.worker = new Worker(this.url);
    this.worker.onmessage = e => this._line(String(e.data));
    this.worker.onerror = e => { console.error('Stockfish-Fehler', e); this._crash(); };
    this.ready = false;
    this.cur = null;      // laufender Auftrag
    this.pending = null;  // wartender Auftrag
    this._send('uci');
  }

  /** Worker ist abgestürzt: neu starten, laufende Aufträge beenden */
  _crash() {
    const job = this.cur, pend = this.pending;
    this.worker.terminate();
    this._start();
    if (job && job.onDone) job.onDone(null);
    if (pend && pend.onDone) pend.onDone(null);
    if (this.onCrash) this.onCrash(job);
  }

  _send(cmd) { this.worker.postMessage(cmd); }

  _line(line) {
    if (line === 'uciok') {
      this._send('setoption name Hash value 64');
      this._send('isready');
    } else if (line === 'readyok') {
      if (!this.ready) {
        this.ready = true;
        if (this.onReady) this.onReady();
      }
      this._kick();
    } else if (line.startsWith('info ') && this.cur && !this.cur.stopped) {
      const info = parseInfo(line, this.cur.turn);
      if (info) {
        this.cur.lines[info.multipv - 1] = info;
        this.cur.depth = Math.max(this.cur.depth, info.depth);
        if (this.cur.onInfo) this.cur.onInfo(this.cur);
      }
    } else if (line.startsWith('bestmove')) {
      const job = this.cur;
      this.cur = null;
      if (job) {
        job.bestmove = line.split(' ')[1];
        if (job.onDone) job.onDone(job.stopped ? null : job);
      }
      this._kick();
    }
  }

  _kick() {
    if (!this.ready || this.cur || !this.pending) return;
    const j = this.pending;
    this.pending = null;
    this.cur = j;
    this._send(`setoption name MultiPV value ${j.multipv}`);
    this._send(`position fen ${j.fen}`);
    this._send(j.target ? `go depth ${j.target}` : 'go infinite');
  }

  /**
   * Analyse starten. depth = null -> unbegrenzt (bis stop()).
   * onInfo(job) bei jeder neuen Info, onDone(job | null) am Ende.
   */
  analyze({ fen, multipv = 1, depth = null, onInfo, onDone }) {
    const job = {
      fen, multipv, onInfo, onDone,
      target: depth,          // Zieltiefe (null = unbegrenzt)
      depth: 0,               // erreichte Tiefe
      turn: fen.split(' ')[1],
      lines: [],
      stopped: false,
    };
    if (this.pending && this.pending.onDone) this.pending.onDone(null);
    this.pending = job;
    if (this.cur) {
      if (!this.cur.stopped) { this.cur.stopped = true; this._send('stop'); }
    } else {
      this._kick();
    }
    return job;
  }

  stop() {
    if (this.pending && this.pending.onDone) this.pending.onDone(null);
    this.pending = null;
    if (this.cur && !this.cur.stopped) { this.cur.stopped = true; this._send('stop'); }
  }

  /** Promise-Variante für Game Review: feste Tiefe */
  evaluate(fen, depth, multipv = 2) {
    return new Promise(resolve => {
      this.analyze({ fen, multipv, depth, onDone: job => resolve(job) });
    });
  }

  terminate() { this.worker.terminate(); }
}

/** UCI-"info"-Zeile auslesen. Bewertung immer aus Sicht von Weiß. */
function parseInfo(line, turn) {
  if (!line.includes(' pv ') || line.includes(' bound ') || line.includes('lowerbound') || line.includes('upperbound')) return null;
  const t = line.split(' ');
  const out = { depth: 0, multipv: 1, cp: null, mate: null, pv: [] };
  for (let i = 1; i < t.length; i++) {
    switch (t[i]) {
      case 'depth': out.depth = +t[++i]; break;
      case 'multipv': out.multipv = +t[++i]; break;
      case 'nodes': out.nodes = +t[++i]; break;
      case 'score':
        if (t[i + 1] === 'cp') out.cp = +t[i + 2];
        else if (t[i + 1] === 'mate') out.mate = +t[i + 2];
        i += 2;
        break;
      case 'pv':
        out.pv = t.slice(i + 1);
        i = t.length;
        break;
    }
  }
  if (turn === 'b') {
    if (out.cp !== null) out.cp = -out.cp;
    if (out.mate !== null) out.mate = -out.mate;
  }
  return out;
}

// ── Bewertungshilfen ──────────────────────────────────────────────────────

/** Gewinnchance (0..100) für Weiß aus einer Engine-Zeile (Lichess-Formel) */
export function whiteWinPct(line) {
  if (!line) return 50;
  if (line.mate !== null && line.mate !== undefined) {
    if (line.mate === 0) return line.mateWinner === 'b' ? 0 : 100;
    return line.mate > 0 ? 100 : 0;
  }
  const cp = Math.max(-1000, Math.min(1000, line.cp ?? 0));
  return 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * cp)) - 1);
}

/** Bewertung als Text aus Sicht von Weiß, z.B. "+1.3", "-0.4", "M3", "-M2" */
export function scoreText(line) {
  if (!line) return '0.0';
  if (line.mate !== null && line.mate !== undefined) {
    if (line.mate === 0) return line.mateWinner === 'b' ? '0-1' : '1-0';
    return (line.mate > 0 ? 'M' : '-M') + Math.abs(line.mate);
  }
  const v = (line.cp ?? 0) / 100;
  return (v > 0 ? '+' : '') + v.toFixed(Math.abs(v) >= 10 ? 0 : 1);
}

/** Weiß vorne? (für die Farbe des Bewertungskastens) */
export function whiteAhead(line) {
  if (!line) return true;
  if (line.mate !== null && line.mate !== undefined) return line.mate === 0 ? line.mateWinner !== 'b' : line.mate > 0;
  return (line.cp ?? 0) >= 0;
}
