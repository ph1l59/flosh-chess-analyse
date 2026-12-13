// Schachbrett: Darstellung, Klick- und Drag-Züge, Pfeile, Bewertungs-Abzeichen.
const FILES = 'abcdefgh';
const PIECE_IMG = (color, type) => `pieces/${color}${type.toUpperCase()}.svg`;

export class Board {
  /**
   * @param {object} opt
   *  el, arrowsEl, promoEl
   *  onMove(from, to, promotion)  -> Zug ausführen
   *  getDests(square) -> Array der Zielfelder (legal) für die Figur auf square, oder []
   *  pieceAt(square) -> {color,type} | null
   *  turn() -> 'w' | 'b'
   */
  constructor(opt) {
    Object.assign(this, opt);
    this.flipped = false;
    this.selected = null;
    this.squares = {};
    this.drag = null;
    this._build();
    this._bind();
  }

  _build() {
    this.el.innerHTML = '';
    for (let i = 0; i < 64; i++) {
      const d = document.createElement('div');
      d.className = 'sq';
      this.el.appendChild(d);
    }
  }

  /** Feldname für Gitterposition (Zeile 0 = oben) */
  _sqAt(row, col) {
    const f = this.flipped ? 7 - col : col;
    const r = this.flipped ? row : 7 - row;
    return FILES[f] + (r + 1);
  }

  /** Mittelpunkt eines Feldes im 800er-Koordinatensystem der Pfeile */
  center(sq) {
    const f = FILES.indexOf(sq[0]);
    const r = +sq[1] - 1;
    const col = this.flipped ? 7 - f : f;
    const row = this.flipped ? r : 7 - r;
    return [col * 100 + 50, row * 100 + 50];
  }

  render(state) {
    // state: { position: Map(square -> {color,type}), last: [from,to] | null, check: square|null, badge: {square, color, text}|null }
    this.state = state;
    const cells = this.el.children;
    this.squares = {};
    let dests = this.selected ? this.getDests(this.selected) : [];
    for (let row = 0; row < 8; row++) {
      for (let col = 0; col < 8; col++) {
        const cell = cells[row * 8 + col];
        const sq = this._sqAt(row, col);
        this.squares[sq] = cell;
        const light = (FILES.indexOf(sq[0]) + +sq[1]) % 2 === 1;
        let cls = 'sq ' + (light ? 'l' : 'd');
        if (state.last && (state.last[0] === sq || state.last[1] === sq)) cls += ' last';
        if (this.selected === sq) cls += ' selected';
        if (state.check === sq) cls += ' check';
        cell.className = cls;
        cell.dataset.sq = sq;
        let html = '';
        if (col === 0) html += `<span class="coord r">${sq[1]}</span>`;
        if (row === 7) html += `<span class="coord f">${sq[0]}</span>`;
        const p = state.position.get(sq);
        if (p && !(this.drag && this.drag.from === sq && this.drag.moved)) {
          html += `<img class="pc" src="${PIECE_IMG(p.color, p.type)}" alt="" draggable="false">`;
        }
        if (dests.includes(sq)) html += p ? '<i class="ring"></i>' : '<i class="dot"></i>';
        if (state.badge && state.badge.square === sq) {
          html += `<span class="badge" style="background:${state.badge.color}">${state.badge.text}</span>`;
        }
        cell.innerHTML = html;
      }
    }
  }

  setFlipped(f) {
    this.flipped = f;
    if (this.state) this.render(this.state);
  }

  // ── Pfeile ───────────────────────────────────────────────────────────────
  drawArrows(list) {
    // list: [{from, to, color, width (0..1), opacity}]
    let out = '';
    for (const a of list) {
      const [x1, y1] = this.center(a.from);
      const [x2, y2] = this.center(a.to);
      const dx = x2 - x1, dy = y2 - y1;
      const len = Math.hypot(dx, dy);
      if (len < 1) continue;
      const ux = dx / len, uy = dy / len;
      const w = 10 + 14 * (a.width ?? 1);       // Schaftbreite
      const head = w * 2.3, headLen = w * 2.1;
      const sx = x1 + ux * 18, sy = y1 + uy * 18; // etwas vom Mittelpunkt weg starten
      const ex = x2 - ux * 8, ey = y2 - uy * 8;
      const bx = ex - ux * headLen, by = ey - uy * headLen;
      const px = -uy, py = ux;
      const pts = [
        [sx + px * w / 2, sy + py * w / 2],
        [bx + px * w / 2, by + py * w / 2],
        [bx + px * head / 2, by + py * head / 2],
        [ex, ey],
        [bx - px * head / 2, by - py * head / 2],
        [bx - px * w / 2, by - py * w / 2],
        [sx - px * w / 2, sy - py * w / 2],
      ].map(p => p.map(v => v.toFixed(1)).join(',')).join(' ');
      out += `<polygon points="${pts}" fill="${a.color}" opacity="${a.opacity ?? .8}"/>`;
    }
    this.arrowsEl.innerHTML = out;
  }

  // ── Eingabe ──────────────────────────────────────────────────────────────
  _squareFromPoint(x, y) {
    const r = this.el.getBoundingClientRect();
    if (x < r.left || y < r.top || x >= r.right || y >= r.bottom) return null;
    const col = Math.floor((x - r.left) / (r.width / 8));
    const row = Math.floor((y - r.top) / (r.height / 8));
    return this._sqAt(row, col);
  }

  _bind() {
    const wrap = this.el.parentElement;
    wrap.addEventListener('pointerdown', e => this._down(e));
    window.addEventListener('pointermove', e => this._move(e));
    window.addEventListener('pointerup', e => this._up(e));
    wrap.addEventListener('contextmenu', e => e.preventDefault());
  }

  _down(e) {
    if (e.button !== 0 || !this.state) return;
    if (!this.promoEl.hidden) return;
    const sq = this._squareFromPoint(e.clientX, e.clientY);
    if (!sq) return;
    const p = this.state.position.get(sq);

    // Zielfeld einer bereits gewählten Figur angeklickt -> Zug
    if (this.selected && this.selected !== sq && this.getDests(this.selected).includes(sq)) {
      this._tryMove(this.selected, sq);
      return;
    }
    if (p && p.color === this.turn()) {
      this.selected = sq;
      const rect = this.el.getBoundingClientRect();
      this.drag = { from: sq, startX: e.clientX, startY: e.clientY, moved: false, size: rect.width / 8, piece: p };
      this.render(this.state);
      e.preventDefault();
    } else {
      this.selected = null;
      this.render(this.state);
    }
  }

  _move(e) {
    const d = this.drag;
    if (!d) return;
    if (!d.moved && Math.hypot(e.clientX - d.startX, e.clientY - d.startY) < 4) return;
    if (!d.moved) {
      d.moved = true;
      d.img = document.createElement('img');
      d.img.src = PIECE_IMG(d.piece.color, d.piece.type);
      d.img.className = 'pc drag';
      d.img.style.width = d.img.style.height = d.size + 'px';
      document.body.appendChild(d.img);
      this.render(this.state);
    }
    d.img.style.left = e.clientX - d.size / 2 + 'px';
    d.img.style.top = e.clientY - d.size / 2 + 'px';
  }

  _up(e) {
    const d = this.drag;
    if (!d) return;
    this.drag = null;
    if (d.img) d.img.remove();
    if (!d.moved) { this.render(this.state); return; }   // nur Klick: Auswahl bleibt
    const to = this._squareFromPoint(e.clientX, e.clientY);
    if (to && to !== d.from && this.getDests(d.from).includes(to)) {
      this._tryMove(d.from, to);
    } else {
      this.render(this.state);
    }
  }

  _tryMove(from, to) {
    const p = this.state.position.get(from);
    this.selected = null;
    const lastRank = to[1] === '8' || to[1] === '1';
    if (p && p.type === 'p' && lastRank) {
      this._askPromotion(p.color, to).then(piece => {
        if (piece) this.onMove(from, to, piece);
        else this.render(this.state);
      });
    } else {
      this.onMove(from, to);
    }
  }

  _askPromotion(color, to) {
    return new Promise(resolve => {
      const el = this.promoEl;
      const [cx] = this.center(to);
      const col = Math.floor(cx / 100);
      const top = (this.flipped ? color === 'b' : color === 'w');
      el.style.left = col * 12.5 + '%';
      el.style.width = '12.5%';
      el.style.top = top ? '0' : 'auto';
      el.style.bottom = top ? 'auto' : '0';
      el.innerHTML = '';
      const cancel = ev => {
        if (el.contains(ev.target)) return;
        el.hidden = true;
        document.removeEventListener('pointerdown', cancel, true);
        resolve(null);
      };
      const order = top ? ['q', 'n', 'r', 'b'] : ['b', 'r', 'n', 'q'];
      for (const t of order) {
        const b = document.createElement('button');
        b.type = 'button';
        b.innerHTML = `<img src="${PIECE_IMG(color, t)}" alt="${t}">`;
        b.onclick = ev => {
          ev.stopPropagation();
          el.hidden = true;
          document.removeEventListener('pointerdown', cancel, true);
          resolve(t);
        };
        el.appendChild(b);
      }
      el.hidden = false;
      setTimeout(() => document.addEventListener('pointerdown', cancel, true), 0);
    });
  }
}
