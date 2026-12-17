// Stellung aus einem Bild (Screenshot) erkennen – komplett im Browser, ohne Server und ohne KI-Modell.
// 1) Brett im Bild finden (8x8-Gitterlinien), 2) jedes Feld: leer / Figur, Farbe, Figurtyp per Formvergleich.
// Das Ergebnis ist eine gute Vorlage; Fehler korrigiert man danach im Brett-Editor.

const TYPES = ['p', 'n', 'b', 'r', 'q', 'k'];
const CELL = 64;          // Pixel pro Feld bei der Auswertung
const GRID = 24;          // Zeilen für den Umriss-Vergleich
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
    for (const o of out) o.rel = o.h / ref;
    // Zusätzliche Umriss-Vorlagen aus anderen Figursätzen (siehe pieces/shapes.json)
    try {
      const extra = await fetch('pieces/shapes.json').then(r => r.json());
      for (const [name, list] of Object.entries(extra)) {
        if (name.startsWith('_')) continue;
        const refH = Math.max(...list.map(e => e[1]));
        for (const [type, h, l, r] of list) {
          const num = str => Float32Array.from(str.split(','), v => +v / 1000);
          out.push({ type, h: h / 1000, rel: h / refH, L: num(l), R: num(r) });
        }
      }
    } catch { /* ohne Zusatzvorlagen weiter */ }
    return out;
  })();
  return templatesP;
}

/** Begrenzungsrahmen + Umriss (linker/rechter Rand je Zeile, relativ zur Mitte, in Figurhöhen) */
function shapeFeatures(mask) {
  let x0 = CELL, y0 = CELL, x1 = -1, y1 = -1, area = 0;
  for (let y = 0; y < CELL; y++) for (let x = 0; x < CELL; x++) {
    if (!mask[y * CELL + x]) continue;
    area++;
    if (x < x0) x0 = x; if (x > x1) x1 = x;
    if (y < y0) y0 = y; if (y > y1) y1 = y;
  }
  const L = new Float32Array(GRID), R = new Float32Array(GRID);
  if (x1 < 0) return { w: 0, h: 0, area: 0, L, R, asym: 0 };
  const bw = x1 - x0 + 1, bh = y1 - y0 + 1, cx = (x0 + x1) / 2;
  for (let i = 0; i < GRID; i++) {
    const y = Math.min(y1, Math.round(y0 + (i + 0.5) * bh / GRID));
    let l = -1, r = -1;
    for (let x = x0; x <= x1; x++) if (mask[y * CELL + x]) { if (l < 0) l = x; r = x; }
    L[i] = l < 0 ? 0 : (cx - l) / bh;
    R[i] = r < 0 ? 0 : (r - cx) / bh;
  }
  // Unsymmetrie: wie weit die Zeilenmitte von der Achse abweicht. Nur der mittlere Bereich,
  // weil die ausgeblendeten Koordinaten-Ecken sonst selbst unsymmetrisch wirken.
  const mids = [];
  for (let y = Math.max(y0, Math.ceil(CELL * 0.24)); y <= Math.min(y1, Math.floor(CELL * 0.75)); y++) {
    let l = -1, r = -1;
    for (let x = x0; x <= x1; x++) if (mask[y * CELL + x]) { if (l < 0) l = x; r = x; }
    if (l >= 0) mids.push((l + r) / 2);
  }
  const axis = median(mids);
  const asym = mids.length ? mids.reduce((s, v) => s + Math.abs(v - axis), 0) / mids.length / bh : 0;
  return { w: bw / CELL, h: bh / CELL, area: area / (CELL * CELL), L, R, asym };
}

/** Umriss-Abstand; Springer dürfen in beide Richtungen schauen */
function contourDist(a, b) {
  let s = 0, m = 0;
  for (let i = 0; i < GRID; i++) {
    s += Math.abs(a.L[i] - b.L[i]) + Math.abs(a.R[i] - b.R[i]);
    m += Math.abs(a.L[i] - b.R[i]) + Math.abs(a.R[i] - b.L[i]);
  }
  return Math.min(s, m) / GRID;
}

/** Nur die größte zusammenhängende Fläche behalten */
function keepLargest(m) {
  const N = CELL, lab = new Int32Array(N * N);
  let best = 0, bestSize = 0, id = 0;
  for (let i = 0; i < N * N; i++) {
    if (!m[i] || lab[i]) continue;
    id++;
    let size = 0;
    const st = [i];
    lab[i] = id;
    while (st.length) {
      const j = st.pop(), x = j % N;
      size++;
      for (const q of [x > 0 ? j - 1 : -1, x < N - 1 ? j + 1 : -1, j - N, j + N]) {
        if (q >= 0 && q < N * N && m[q] && !lab[q]) { lab[q] = id; st.push(q); }
      }
    }
    if (size > bestSize) { bestSize = size; best = id; }
  }
  for (let i = 0; i < N * N; i++) if (m[i] && lab[i] !== best) m[i] = 0;
}

/** Äußeren Rand und die zwei Koordinaten-Ecken auf 0 setzen – gleich für Vorlagen und Bild */
function clipLikeScan(m, corners = true) {
  const N = CELL, e = Math.round(N * 0.06), c = Math.round(N * 0.24);
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const edge = x < e || y < e || x >= N - e || y >= N - e;
    const corner = corners && ((x < c && y < c) || (x >= N - c && y >= N - c));
    if (edge || corner) m[y * N + x] = 0;
  }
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

function analyzeSquare(d, stride, ox, oy, erode = 2) {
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
  // schmalen Rand ausblenden (Kanten der Nachbarfelder)
  clipLikeScan(cls, false);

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
  }
  clipLikeScan(mask, true);   // Koordinaten-Ecken erst jetzt entfernen
  keepLargest(mask);          // Reste von Ziffern, Pfeil-Nummern usw. weg
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const j = y * N + x;
    // Farbe nur aus dem Inneren lesen: dunkle Umrisse gibt es bei beiden Farben
    if (mask[j] && x >= erode && y >= erode && x < N - erode && y < N - erode &&
        mask[j - erode] && mask[j + erode] && mask[j - erode * N] && mask[j + erode * N]) pl.push(lums[j]);
    if (x > N * 0.3 && x < N * 0.7 && y > N * 0.25 && y < N * 0.85) { centerN++; inCenter += mask[j]; }
  }
  const f = shapeFeatures(mask);
  // Figur = genug Fläche in der Mitte und hoch genug (Pfeil-Nummern, Punkte usw. sind kleiner)
  const occupied = inCenter / centerN > 0.12 && f.h >= 0.38 && f.area >= 0.07;
  let bright = 0, tinted = 0;
  const i0 = Math.ceil(N * 0.26), i1 = Math.floor(N * 0.74);   // nur die Feldmitte, ohne Koordinaten
  for (let y = i0; y < i1; y++) for (let x = i0; x < i1; x++) if (cls[y * N + x] === 2) tinted++;
  for (const v of pl) if (v > 165) bright++;
  return { occupied, mask, tint: tinted / (N * N), lum: median(pl), bright: pl.length ? bright / pl.length : 0, bgLum: bg[0] * 0.3 + bg[1] * 0.59 + bg[2] * 0.11 };
}

// ── 3) Ausrichtung aus den Koordinaten (1–8, a–h) lesen ────────────────────
const GW = 12, GH = 16;      // Raster für den Zeichenvergleich
let glyphs = null;

/** Zeichen in ein festes Raster bringen; Seitenverhältnis getrennt merken */
function glyphGrid(on, w, x0, y0, x1, y1) {
  const bw = x1 - x0 + 1, bh = y1 - y0 + 1, g = new Float32Array(GW * GH);
  for (let gy = 0; gy < GH; gy++) for (let gx = 0; gx < GW; gx++) {
    const ax = x0 + Math.floor(gx * bw / GW), bx = Math.max(ax + 1, x0 + Math.floor((gx + 1) * bw / GW));
    const ay = y0 + Math.floor(gy * bh / GH), by = Math.max(ay + 1, y0 + Math.floor((gy + 1) * bh / GH));
    let s = 0, n = 0;
    for (let y = ay; y < by; y++) for (let x = ax; x < bx; x++) { s += on[y * w + x]; n++; }
    g[gy * GW + gx] = s / n;
  }
  return { g, ratio: bw / bh };
}

/** Vergleichszeichen in mehreren Schriften */
function loadGlyphs() {
  if (glyphs) return glyphs;
  glyphs = {};
  const N = 72, cv = document.createElement('canvas');
  cv.width = cv.height = N;
  const ctx = cv.getContext('2d', { willReadFrequently: true });
  for (const f of ['400 48px Arial', '700 48px Arial', '600 48px "Segoe UI"', '700 48px Verdana', '400 48px sans-serif', '600 48px monospace']) {
    for (const ch of '12345678abcdefgh') {
      ctx.clearRect(0, 0, N, N);
      ctx.font = f;
      ctx.textBaseline = 'alphabetic';
      ctx.fillText(ch, 14, 54);
      const d = ctx.getImageData(0, 0, N, N).data, on = new Uint8Array(N * N);
      let x0 = N, y0 = N, x1 = -1, y1 = -1;
      for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) if (d[(y * N + x) * 4 + 3] > 110) {
        on[y * N + x] = 1;
        x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
      }
      if (x1 >= 0) (glyphs[ch] ||= []).push(glyphGrid(on, N, x0, y0, x1, y1));
    }
  }
  return glyphs;
}

function glyphSim(a, ch) {
  let best = 0;
  for (const t of loadGlyphs()[ch]) {
    let i = 0, u = 0;
    for (let k = 0; k < a.g.length; k++) { i += Math.min(a.g[k], t.g[k]); u += Math.max(a.g[k], t.g[k]); }
    best = Math.max(best, i / u - 0.6 * Math.abs(a.ratio - t.ratio));
  }
  return best;
}

/** Ein einzelnes kleines Zeichen in einer Feldecke suchen (null, wenn keins da ist) */
function cornerGlyph(d, N, right, bottom) {
  const B = Math.round(N * 0.3), m = Math.round(N * 0.02), px = [];
  for (let y = 0; y < B; y++) for (let x = 0; x < B; x++) {
    const i = ((bottom ? N - B + y : y) * N + (right ? N - B + x : x)) * 4;
    px.push([d[i], d[i + 1], d[i + 2]]);
  }
  const bg = [0, 1, 2].map(c => median(px.map(p => p[c])));
  const dist = px.map(p => Math.hypot(p[0] - bg[0], p[1] - bg[1], p[2] - bg[2]));
  const lab = new Int32Array(B * B), hits = [];
  for (let s = 0, id = 0; s < B * B; s++) {
    if (lab[s] || dist[s] < 22) continue;
    id++;
    let x0 = B, y0 = B, x1 = -1, y1 = -1, top = 0;
    const st = [s], list = [];
    lab[s] = id;
    while (st.length) {
      const j = st.pop(), x = j % B, y = (j / B) | 0;
      list.push(j);
      top = Math.max(top, dist[j]);
      x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
      for (const q of [x > 0 ? j - 1 : -1, x < B - 1 ? j + 1 : -1, j - B, j + B]) {
        if (q >= 0 && q < B * B && !lab[q] && dist[q] >= 22) { lab[q] = id; st.push(q); }
      }
    }
    const h = y1 - y0 + 1, w = x1 - x0 + 1;
    // Figuren, Feldkanten und runde Brettecken berühren den Rand des Ausschnitts, Zeichen nicht
    if (x0 <= m || y0 <= m || x1 >= B - 1 - m || y1 >= B - 1 - m) continue;
    if (h < N * 0.07 || h > N * 0.26 || w < N * 0.02 || w > N * 0.22) continue;
    const on = new Uint8Array(B * B);
    for (const j of list) if (dist[j] > top * 0.45) on[j] = 1;
    hits.push({ n: list.length, glyph: glyphGrid(on, B, x0, y0, x1, y1) });
  }
  return hits.length === 1 ? hits[0].glyph : null;
}

/** null = keine (eindeutigen) Koordinaten gefunden */
function readOrientation(bmp, bx, by, bs) {
  const N = 160, cv = document.createElement('canvas');
  cv.width = cv.height = N;
  const ctx = cv.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingQuality = 'high';
  const cell = (r, c) => {
    ctx.drawImage(bmp, bx + c * bs / 8, by + r * bs / 8, bs / 8, bs / 8, 0, 0, N, N);
    return ctx.getImageData(0, 0, N, N).data;
  };
  let best = null;
  const tryLine = (cellAt, right, bottom, white, black) => {
    let diff = 0, n = 0, fit = 0;
    for (let i = 0; i < 8; i++) {
      const g = cornerGlyph(cellAt(i), N, right, bottom);
      if (!g) continue;
      const w = glyphSim(g, white[i]), b = glyphSim(g, black[i]);
      diff += w - b; fit += Math.max(w, b); n++;
    }
    if (n >= 3 && fit / n > 0.45 && Math.abs(diff) / n > 0.06 && (!best || Math.abs(diff) > Math.abs(best.diff))) best = { diff, n, fit: fit / n };
  };
  for (const c of [0, 7]) for (const right of [false, true]) for (const bottom of [false, true]) tryLine(i => cell(i, c), right, bottom, '87654321', '12345678');
  for (const r of [7, 0]) for (const right of [false, true]) for (const bottom of [false, true]) tryLine(i => cell(r, i), right, bottom, 'abcdefgh', 'hgfedcba');
  return best && { flipped: best.diff < 0, ...best };
}

/**
 * Stellung aus Bild-Blob lesen.
 * @returns {Promise<{position: Map<string,{color,type}>, flipped: boolean, pieces: number}>}
 */
export async function scanImage(blob) {
  const wa = 0.6, t1 = 0.01, tint = 0.015;   // Gewicht und Schwelle der Unsymmetrie, erlaubter Anteil Farbe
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

  // Farbe: Anteil heller Pixel; Schwelle in der größten Lücke zwischen den Werten (sonst 0.3)
  const br = cells.map(x => x.bright).sort((a, b) => a - b);
  let cut = 0.3, gap = 0;
  for (let i = 1; i < br.length; i++) {
    const mid = (br[i] + br[i - 1]) / 2;
    if (mid > 0.12 && mid < 0.55 && br[i] - br[i - 1] > gap) { gap = br[i] - br[i - 1]; cut = mid; }
  }
  if (gap < 0.04) cut = 0.3;
  for (const x of cells) x.color = x.bright >= cut ? 'w' : 'b';

  // Typ: Umriss-Vergleich, Höhe relativ zur größten Figur im Bild
  const ref = Math.max(...cells.map(x => x.h));
  for (const x of cells) {
    const rel = x.h / ref;
    const byType = {};
    for (const t of tpl) {
      const d = contourDist(x, t) + 0.5 * Math.abs(rel - t.rel);
      if (byType[t.type] === undefined || d < byType[t.type]) byType[t.type] = d;
    }
    // Der Springer ist die einzige unsymmetrische Figur
    // (liegt ein farbiger Pfeil darüber, wirkt jede Figur schief -> dann zählt nur "symmetrisch = kein Springer")
    const skew = Math.max(-1, Math.min(x.tint > tint ? 0 : 1, (x.asym - t1) / t1));
    for (const t of TYPES) byType[t] += wa * Math.max(0, t === 'n' ? -skew : skew);
    x.scores = Object.entries(byType).map(([type, d]) => ({ type, d })).sort((p, q) => p.d - q.d);
    x.type = x.scores[0].type;
  }
  for (const col of ['w', 'b']) assignByGroups(cells.filter(x => x.color === col));

  // Ausrichtung: zuerst die Koordinaten im Bild lesen. Nur ohne lesbare Koordinaten schätzen:
  // stehen die weißen Figuren im Schnitt oben, ist das Bild wohl aus Sicht von Schwarz.
  const coords = readOrientation(bmp, found.x / k, found.y / k, found.s / k);
  const avg = col => { const l = cells.filter(x => x.color === col); return l.length ? l.reduce((s, x) => s + x.r, 0) / l.length : 3.5; };
  const flipped = coords ? coords.flipped : avg('w') < avg('b');
  for (const x of cells) {
    x.sq = flipped ? FILES[7 - x.c] + (x.r + 1) : FILES[x.c] + (8 - x.r);
  }

  fixPlausibility(cells);

  const position = new Map();
  for (const x of cells) position.set(x.sq, { color: x.color, type: x.type });
  return { position, flipped, pieces: cells.length, sure: !!coords, coords };
}

/**
 * Gleiche Formen gemeinsam zuordnen: In einem Bild sehen alle Läufer gleich aus, alle Bauern auch.
 * Erst gleiche Figuren gruppieren, dann die Typen so verteilen, dass es insgesamt am besten passt
 * (verschiedene Gruppen = verschiedene Typen, Bauern am kleinsten, ein König, kein Bauer auf der Randreihe).
 */
function assignByGroups(mine, same = 0.08, dup = 0.12, tall = 1.5) {
  if (mine.length < 2) return;
  const dist = (a, b) => contourDist(a, b) + Math.abs(a.h - b.h);
  const groups = [];
  for (const x of mine) {
    let best = null, bd = same;
    for (const g of groups) { const d = dist(x, g[0]); if (d < bd) { bd = d; best = g; } }
    if (best) best.push(x); else groups.push([x]);
  }
  while (groups.length > 6) {          // mehr als 6 Formen: die ähnlichsten zusammenlegen
    let m = [0, 1, Infinity];
    for (let i = 0; i < groups.length; i++) for (let j = i + 1; j < groups.length; j++) {
      const d = dist(groups[i][0], groups[j][0]);
      if (d < m[2]) m = [i, j, d];
    }
    const [g] = groups.splice(m[1], 1);
    groups[m[0]] = groups[m[0]].concat(g).sort((a, b) => a.scores[0].d - b.scores[0].d);
  }
  const G = groups.map(g => {
    const cost = {};
    for (const t of TYPES) {
      cost[t] = g.reduce((s, x) => s + x.scores.find(q => q.type === t).d, 0) / g.length * Math.sqrt(g.length);
      if (t === 'k') cost[t] += (g.length - 1);
      else if (t === 'q') cost[t] += Math.max(0, g.length - 1) * 0.1;
      else if (t !== 'p') cost[t] += Math.max(0, g.length - 2) * 0.1;
      else cost[t] += Math.max(0, g.length - 8) + (g.some(x => x.r === 0 || x.r === 7) ? 2 : 0);
    }
    return { cost, h: median(g.map(x => x.h)) };
  });
  let best = null;
  const pick = [];
  const walk = (i, sum) => {
    if (best && sum >= best.sum) return;
    if (i === G.length) {
      let total = sum;
      if (!pick.includes('k')) total += 0.5;
      // Bauern dürfen nicht höher sein als andere Figuren
      for (let a = 0; a < G.length; a++) if (pick[a] === 'p') {
        for (let b = 0; b < G.length; b++) if (pick[b] !== 'p') total += Math.max(0, G[a].h - G[b].h) * tall;
      }
      if (!best || total < best.sum) best = { sum: total, pick: [...pick] };
      return;
    }
    for (const t of TYPES) {
      const again = pick.includes(t) ? dup : 0;
      pick.push(t);
      walk(i + 1, sum + G[i].cost[t] + again);
      pick.pop();
    }
  };
  walk(0, 0);
  groups.forEach((g, i) => { for (const x of g) x.type = best.pick[i]; });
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
