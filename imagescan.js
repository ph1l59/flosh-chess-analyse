// Stellung aus einem Bild (Screenshot) erkennen – komplett im Browser, ohne Server und ohne KI-Modell.
// 1) Brett im Bild finden (8x8-Gitterlinien), 2) jedes Feld: leer / Figur, Farbe, Figurtyp per Formvergleich.
// Das Ergebnis ist eine gute Vorlage; Fehler korrigiert man danach im Brett-Editor.

const TYPES = ['p', 'n', 'b', 'r', 'q', 'k'];
const CELL = 64;          // Pixel pro Feld bei der Auswertung
const GRID = 24;          // Rastergröße für den Formvergleich
const FILES = 'abcdefgh';

let templatesP = null;

function loadImg(src) {
  return new Promise((res, rej) => {
    const i = new Image();
    i.onload = () => res(i);
    i.onerror = () => rej(new Error('Bild konnte nicht geladen werden: ' + src));
    i.src = src;
  });
}

/** Silhouetten der eigenen Figuren als Vergleichsvorlagen */
function loadTemplates() {
  if (templatesP) return templatesP;
  templatesP = (async () => {
    const out = [];
    const cv = document.createElement('canvas');
    cv.width = cv.height = CELL;
    const ctx = cv.getContext('2d', { willReadFrequently: true });
    for (const t of TYPES) {
      const img = await loadImg(`pieces/w${t.toUpperCase()}.svg`);
      ctx.clearRect(0, 0, CELL, CELL);
      ctx.drawImage(img, 0, 0, CELL, CELL);
      const d = ctx.getImageData(0, 0, CELL, CELL).data;
      const mask = new Uint8Array(CELL * CELL);
      for (let i = 0; i < mask.length; i++) mask[i] = d[i * 4 + 3] > 60 ? 1 : 0;
      clipLikeScan(mask);
      out.push({ type: t, ...shapeFeatures(mask) });
    }
    const ref = Math.max(...out.map(o => o.h));
    for (const o of out) { o.relH = o.h / ref; o.relW = o.w / ref; }
    return out;
  })();
  return templatesP;
}

/** Begrenzungsrahmen + normiertes Raster einer Maske (CELL x CELL) */
function shapeFeatures(mask) {
  let x0 = CELL, y0 = CELL, x1 = -1, y1 = -1, area = 0;
  for (let y = 0; y < CELL; y++) for (let x = 0; x < CELL; x++) {
    if (!mask[y * CELL + x]) continue;
    area++;
    if (x < x0) x0 = x; if (x > x1) x1 = x;
    if (y < y0) y0 = y; if (y > y1) y1 = y;
  }
  if (x1 < 0) return { w: 0, h: 0, area: 0, grid: new Float32Array(GRID * GRID) };
  const bw = x1 - x0 + 1, bh = y1 - y0 + 1;
  const grid = new Float32Array(GRID * GRID);
  for (let gy = 0; gy < GRID; gy++) for (let gx = 0; gx < GRID; gx++) {
    // kleiner Block statt eines Punkts -> robuster
    const sx0 = x0 + Math.floor(gx * bw / GRID), sx1 = x0 + Math.max(Math.floor((gx + 1) * bw / GRID), Math.floor(gx * bw / GRID) + 1);
    const sy0 = y0 + Math.floor(gy * bh / GRID), sy1 = y0 + Math.max(Math.floor((gy + 1) * bh / GRID), Math.floor(gy * bh / GRID) + 1);
    let s = 0, n = 0;
    for (let y = sy0; y < sy1; y++) for (let x = sx0; x < sx1; x++) { s += mask[y * CELL + x]; n++; }
    grid[gy * GRID + gx] = n ? s / n : 0;
  }
  return { w: bw / CELL, h: bh / CELL, area: area / (CELL * CELL), grid };
}

/** Äußeren Rand und die zwei Koordinaten-Ecken auf 0 setzen – gleich für Vorlagen und Bild */
function clipLikeScan(m) {
  const N = CELL, e = Math.round(N * 0.06), c = Math.round(N * 0.24);
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const edge = x < e || y < e || x >= N - e || y >= N - e;
    const corner = (x < c && y < c) || (x >= N - c && y >= N - c);
    if (edge || corner) m[y * N + x] = 0;
  }
}

function iou(a, b) {
  let inter = 0, uni = 0;
  for (let i = 0; i < a.length; i++) { inter += Math.min(a[i], b[i]); uni += Math.max(a[i], b[i]); }
  return uni ? inter / uni : 0;
}

// ── 1) Brett im Bild finden ────────────────────────────────────────────────
function findBoard(px, W, H) {
  const lum = new Float32Array(W * H);
  for (let i = 0; i < W * H; i++) lum[i] = px[i * 4] * 0.3 + px[i * 4 + 1] * 0.59 + px[i * 4 + 2] * 0.11;
  const col = new Float32Array(W), row = new Float32Array(H);
  for (let y = 0; y < H; y++) for (let x = 1; x < W; x++) col[x] += Math.abs(lum[y * W + x] - lum[y * W + x - 1]);
  for (let y = 1; y < H; y++) for (let x = 0; x < W; x++) row[y] += Math.abs(lum[y * W + x] - lum[(y - 1) * W + x]);
  const smooth = p => p.map((v, i) => Math.max(v, p[i - 1] || 0, p[i + 1] || 0));
  const cs = smooth(col), rs = smooth(row);

  const best = (prof, len, s) => {
    const sp = s / 8;
    let bv = -1, bo = 0;
    for (let o = 0; o + s <= len; o++) {
      let v = 0;
      for (let k = 0; k <= 8; k++) v += prof[Math.min(len - 1, Math.round(o + k * sp))];
      if (v > bv) { bv = v; bo = o; }
    }
    return [bv, bo];
  };

  const minS = Math.max(64, Math.floor(Math.min(W, H) * 0.2));
  const maxS = Math.min(W, H);
  let top = null;
  for (let s = minS; s <= maxS; s++) {
    const [vx, ox] = best(cs, W, s);
    const [vy, oy] = best(rs, H, s);
    // Spalten- und Zeilensumme auf gleiche Länge bringen (die Profile summieren über H bzw. W)
    const score = vx / H + vy / W;
    if (!top || score > top.score) top = { score, x: ox, y: oy, s };
  }
  return top;
}

// ── 2) Felder auswerten ────────────────────────────────────────────────────
function median(arr) {
  if (!arr.length) return 0;
  const a = Float32Array.from(arr).sort();
  return a[a.length >> 1];
}

function analyzeSquare(d, stride, ox, oy) {
  const N = CELL, px = (x, y) => ((oy + y) * stride + ox + x) * 4;
  // Hintergrundfarbe aus einem Ring am Feldrand
  const rs = [], gs = [], bs = [];
  const a = Math.round(N * 0.04), b = Math.round(N * 0.11);
  for (let y = a; y < N - a; y++) for (let x = a; x < N - a; x++) {
    if (x >= b && x < N - b && y >= b && y < N - b) continue;
    const i = px(x, y);
    rs.push(d[i]); gs.push(d[i + 1]); bs.push(d[i + 2]);
  }
  const bg = [median(rs), median(gs), median(bs)];

  // Klassen: 0 = Hintergrund (durchlässig), 1 = Figurpixel, 2 = Farbiges (Pfeile, Markierungen – ignorieren)
  const cls = new Uint8Array(N * N);
  const lums = new Float32Array(N * N);
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const i = px(x, y), r = d[i], g = d[i + 1], bl = d[i + 2];
    const dist = Math.hypot(r - bg[0], g - bg[1], bl - bg[2]);
    const chroma = Math.max(r, g, bl) - Math.min(r, g, bl);
    lums[y * N + x] = r * 0.3 + g * 0.59 + bl * 0.11;
    if (dist <= 42) cls[y * N + x] = 0;
    else cls[y * N + x] = chroma > 70 ? 2 : 1;
  }
  // Rand und Koordinaten-Ecken ausblenden (Nachbarfeld-Kanten, Zahlen/Buchstaben)
  clipLikeScan(cls);

  // Flutfüllung von außen über Hintergrund -> alles Unerreichte ist Figur (inkl. heller Füllung)
  const seen = new Uint8Array(N * N);
  const stack = [];
  for (let k = 0; k < N; k++) for (const [x, y] of [[k, 0], [k, N - 1], [0, k], [N - 1, k]]) {
    const j = y * N + x;
    if (!seen[j] && cls[j] === 0) { seen[j] = 1; stack.push(j); }
  }
  while (stack.length) {
    const j = stack.pop(), x = j % N, y = (j / N) | 0;
    const nb = [x > 0 && j - 1, x < N - 1 && j + 1, y > 0 && j - N, y < N - 1 && j + N];
    for (const q of nb) if (q !== false && !seen[q] && cls[q] === 0) { seen[q] = 1; stack.push(q); }
  }
  const mask = new Uint8Array(N * N);
  const pl = [];
  let inCenter = 0, centerN = 0;
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const j = y * N + x;
    const on = !seen[j] && cls[j] !== 2 ? 1 : 0;
    mask[j] = on;
    if (on) pl.push(lums[j]);
    if (x > N * 0.3 && x < N * 0.7 && y > N * 0.25 && y < N * 0.85) { centerN++; inCenter += on; }
  }
  const f = shapeFeatures(mask);
  // Figur = genug Fläche in der Mitte und hoch genug (Pfeil-Nummern, Punkte usw. sind kleiner)
  const occupied = inCenter / centerN > 0.12 && f.h >= 0.38 && f.area >= 0.07;
  return { occupied, mask, lum: median(pl), bgLum: bg[0] * 0.3 + bg[1] * 0.59 + bg[2] * 0.11 };
}

/**
 * Stellung aus Bild-Blob lesen.
 * @returns {Promise<{position: Map<string,{color,type}>, flipped: boolean, pieces: number}>}
 */
export async function scanImage(blob) {
  const tpl = await loadTemplates();
  const bmp = await createImageBitmap(blob);

  // Verkleinert nach dem Brett suchen
  const k = Math.min(1, 900 / Math.max(bmp.width, bmp.height));
  const W = Math.max(1, Math.round(bmp.width * k)), H = Math.max(1, Math.round(bmp.height * k));
  const cv = document.createElement('canvas');
  cv.width = W; cv.height = H;
  const ctx = cv.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(bmp, 0, 0, W, H);
  const found = findBoard(ctx.getImageData(0, 0, W, H).data, W, H);
  if (!found) throw new Error('Kein Brett im Bild gefunden.');

  // Brett in voller Auflösung auf 8*CELL Pixel bringen
  const S = CELL * 8;
  const bc = document.createElement('canvas');
  bc.width = bc.height = S;
  const bx = bc.getContext('2d', { willReadFrequently: true });
  bx.imageSmoothingQuality = 'high';
  bx.drawImage(bmp, found.x / k, found.y / k, found.s / k, found.s / k, 0, 0, S, S);
  const d = bx.getImageData(0, 0, S, S).data;

  const cells = [];
  for (let r = 0; r < 8; r++) for (let c = 0; c < 8; c++) {
    const a = analyzeSquare(d, S, c * CELL, r * CELL);
    if (!a.occupied) continue;
    cells.push({ r, c, ...a, ...shapeFeatures(a.mask) });
  }
  if (cells.length < 2) throw new Error('Auf dem Bild wurden keine Figuren erkannt.');
  if (cells.length > 32) throw new Error('Das sieht nicht wie ein Schachbrett aus.');

  // Farbe: helle oder dunkle Füllung
  for (const x of cells) x.color = x.lum >= 135 ? 'w' : 'b';

  // Typ: Formvergleich, Größen relativ zur größten Figur im Bild
  const ref = Math.max(...cells.map(x => x.h));
  for (const x of cells) {
    const relH = x.h / ref, relW = x.w / ref;
    x.scores = tpl.map(t => ({
      type: t.type,
      d: (1 - iou(x.grid, t.grid)) + 2.0 * Math.abs(relH - t.relH) + 1.0 * Math.abs(relW - t.relW),
    })).sort((p, q) => p.d - q.d);
    x.type = x.scores[0].type;
  }

  // Ausrichtung: stehen die weißen Figuren oben, ist das Bild aus Sicht von Schwarz
  const avg = col => { const l = cells.filter(x => x.color === col); return l.length ? l.reduce((s, x) => s + x.r, 0) / l.length : 3.5; };
  const flipped = avg('w') < avg('b');
  for (const x of cells) {
    x.sq = flipped ? FILES[7 - x.c] + (x.r + 1) : FILES[x.c] + (8 - x.r);
  }

  fixPlausibility(cells);

  const position = new Map();
  for (const x of cells) position.set(x.sq, { color: x.color, type: x.type });
  return { position, flipped, pieces: cells.length };
}

/** Genau ein König pro Farbe, keine Bauern auf der 1./8. Reihe */
function fixPlausibility(cells) {
  const next = (x, not) => (x.scores.find(s => !not.includes(s.type)) || x.scores[0]).type;
  for (const x of cells) {
    if (x.type === 'p' && (x.sq[1] === '1' || x.sq[1] === '8')) x.type = next(x, ['p']);
  }
  for (const col of ['w', 'b']) {
    const mine = cells.filter(x => x.color === col);
    if (!mine.length) continue;
    const kd = x => x.scores.find(s => s.type === 'k').d;
    const kings = mine.filter(x => x.type === 'k').sort((a, b) => kd(a) - kd(b));
    if (kings.length > 1) for (const x of kings.slice(1)) x.type = next(x, ['k']);
    if (kings.length === 0) {
      const cand = mine.filter(x => x.type !== 'p').sort((a, b) => kd(a) - kd(b))[0] || mine.sort((a, b) => kd(a) - kd(b))[0];
      cand.type = 'k';
    }
  }
}
