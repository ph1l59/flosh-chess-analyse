// Game Review: jede Stellung der Hauptvariante mit Stockfish bewerten und Züge einstufen.
import { Chess } from './lib/chess.js';
import { whiteWinPct } from './engine.js';

export const CLASSES = {
  brilliant:  { name: 'Brillant',       phrase: 'ein <b>brillanter Zug</b>',  icon: '!!', color: 'var(--brilliant)' },
  great:      { name: 'Großartig',      phrase: 'ein <b>großartiger Zug</b>', icon: '!',  color: 'var(--great)' },
  best:       { name: 'Bester Zug',     phrase: 'der <b>beste Zug</b>',       icon: '★',  color: 'var(--best)' },
  excellent:  { name: 'Exzellent',      phrase: '<b>exzellent</b>',           icon: '👍', color: 'var(--excellent)' },
  good:       { name: 'Gut',            phrase: '<b>gut</b>',                 icon: '✓',  color: 'var(--good)' },
  inaccuracy: { name: 'Ungenauigkeit',  phrase: 'eine <b>Ungenauigkeit</b>',  icon: '?!', color: 'var(--inaccuracy)' },
  mistake:    { name: 'Fehler',         phrase: 'ein <b>Fehler</b>',          icon: '?',  color: 'var(--mistake)' },
  miss:       { name: 'Verpasst',       phrase: 'eine <b>verpasste Chance</b>', icon: '✗', color: 'var(--miss)' },
  blunder:    { name: 'Patzer',         phrase: 'ein <b>Patzer</b>',          icon: '??', color: 'var(--blunder)' },
};

const VALUE = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };

function materialDiff(fen, color) {
  // Material von color minus Material des Gegners
  const c = new Chess(fen);
  let d = 0;
  for (const row of c.board()) for (const p of row) {
    if (!p) continue;
    d += (p.color === color ? 1 : -1) * VALUE[p.type];
  }
  return d;
}

function applyUci(fen, list) {
  const c = new Chess(fen);
  for (const u of list) {
    if (!u) break;
    if (!c.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] })) break;
  }
  return c.fen();
}

/** Gewinnchance (0..100) aus Sicht von color */
function winFor(line, color) {
  const w = whiteWinPct(line);
  return color === 'w' ? w : 100 - w;
}

/** Zug-Genauigkeit 0..100 aus dem Verlust an Gewinnchance (Lichess-Formel) */
function moveAccuracy(loss) {
  return Math.max(0, Math.min(100, 103.1668 * Math.exp(-0.04354 * loss) - 3.1669));
}

/**
 * @param nodes   [Startstellung, ...Hauptvariante]
 * @param engine  eigene Engine-Instanz
 * @param depth   Suchtiefe pro Stellung
 */
export async function reviewGame(nodes, engine, depth, onProgress, gameOverLine) {
  // 1) Alle Stellungen bewerten
  const evals = [];
  for (let i = 0; i < nodes.length; i++) {
    const over = gameOverLine(nodes[i].fen);
    if (over) {
      evals.push({ lines: [over] });
    } else {
      const job = await engine.evaluate(nodes[i].fen, depth, 2);
      if (!job) throw new Error('Analyse wurde abgebrochen');
      evals.push({ lines: job.lines.filter(Boolean) });
    }
    onProgress(i + 1, nodes.length);
  }

  // 2) Züge einstufen
  const byNode = new Map();
  const evalByNode = new Map();
  const counts = { w: {}, b: {} };
  for (const k of Object.keys(CLASSES)) { counts.w[k] = 0; counts.b[k] = 0; }
  const accs = { w: [], b: [] };

  nodes.forEach((n, i) => evalByNode.set(n.id, evals[i].lines[0]));

  let prevCls = null;
  for (let i = 1; i < nodes.length; i++) {
    const node = nodes[i];
    const before = evals[i - 1].lines;
    const after = evals[i].lines;
    const mover = nodes[i - 1].fen.split(' ')[1];
    const best = before[0];
    const second = before[1];

    const winBefore = winFor(best, mover);
    const winAfter = winFor(after[0], mover);
    const loss = Math.max(0, winBefore - winAfter);
    const isBest = best && best.pv && best.pv[0] === node.uci;

    let cls;
    if (isBest || loss < 0.5) cls = 'best';
    else if (loss < 2) cls = 'excellent';
    else if (loss < 5) cls = 'good';
    else if (loss < 10) cls = 'inaccuracy';
    else if (loss < 20) cls = 'mistake';
    else cls = 'blunder';

    // Großartig: einziger guter Zug (die zweitbeste Möglichkeit wäre deutlich schlechter)
    if (cls === 'best' && second && winBefore < 97 && winFor(second, mover) <= winBefore - 10 && winAfter >= 35) {
      cls = 'great';
    }

    // Brillant: (fast) bester Zug, der Material opfert, und die Stellung bleibt gut
    if ((cls === 'best' || cls === 'great' || cls === 'excellent') && winAfter >= 40 && winBefore < 98) {
      const pv = (after[0] && after[0].pv) || [];
      const matBefore = materialDiff(nodes[i - 1].fen, mover);
      const fenAfterPv = applyUci(node.fen, pv.slice(0, 2));
      const matAfter = materialDiff(fenAfterPv, mover);
      if (matAfter <= matBefore - 2) cls = 'brilliant';
    }

    // Verpasst: Gegner hat gerade einen Fehler gemacht und die Chance wird nicht genutzt
    if ((cls === 'mistake' || cls === 'blunder' || cls === 'inaccuracy') &&
        (prevCls === 'mistake' || prevCls === 'blunder') && winBefore >= 60 && loss >= 10) {
      cls = 'miss';
    }

    let bestSan = null;
    if (best && best.pv && best.pv[0]) {
      const c = new Chess(nodes[i - 1].fen);
      const m = c.move({ from: best.pv[0].slice(0, 2), to: best.pv[0].slice(2, 4), promotion: best.pv[0][4] });
      if (m) bestSan = m.san;
    }

    byNode.set(node.id, { cls, loss, winBefore, winAfter, bestUci: best && best.pv && best.pv[0], bestSan, bestLine: best });
    counts[mover][cls]++;
    accs[mover].push(moveAccuracy(loss));
    prevCls = cls;
  }

  const accuracy = { w: sideAccuracy(accs.w), b: sideAccuracy(accs.b) };
  return { nodes, byNode, evalByNode, counts, accuracy };
}

/** Mittelwert aus arithmetischem und harmonischem Mittel (bestraft einzelne grobe Fehler stärker) */
function sideAccuracy(list) {
  if (!list.length) return 100;
  const mean = list.reduce((a, b) => a + b, 0) / list.length;
  const harm = list.length / list.reduce((a, b) => a + 1 / Math.max(b, 1), 0);
  return (mean + harm) / 2;
}
