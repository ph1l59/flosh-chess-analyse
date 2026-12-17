// Schachbrett: Darstellung, Klick- und Drag-Züge, Pfeile, Bewertungs-Abzeichen, Editor-Modus.
const FILES = 'abcdefgh';
export const PIECE_IMG = (color, type) => `pieces/${color}${type.toUpperCase()}.svg`;

export class Board {
  /**
   * @param {object} opt
   *  el, arrowsEl, promoEl
   *  onMove(from, to, promotion)  -> Zug ausführen
   *  getDests(square) -> Array der Zielfelder (legal) für die Figur auf square, oder []
   *  turn() -> 'w' | 'b'
   *  onPromoOpen(from, to, mark) -> Auswahl offen; mark({best, scores}) hebt die empfohlene Figur hervor
   *  onEdit({type: 'place'|'remove'|'move', sq, from, to}) -> nur im Editor-Modus
   */
  constructor(opt) {
    Object.assign(this, opt);
    this.flipped = false;
    this.selected = null;
    this.editMode = false;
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
    const dests = this.selected && !this.editMode ? this.getDests(this.selected) : [];
    for (let row = 0; row < 8; row++) {
      for (let col = 0; col < 8; col++) {
        const cell = cells[row * 8 + col];
        const sq = this._sqAt(row, col);
        this.squares[sq] = cell;
        const light = (FILES.indexOf(sq[0]) + +sq[1]) % 2 === 0;   // a1 ist dunkel, d1 hell
        let cls = 'sq ' + (light ? 'l' : 'd');
        if (state.last && (state.last[0] === sq || state.last[1] === sq)) cls += ' last';
        if (this.selected === sq && !this.editMode) cls += ' selected';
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
  /**
   * list: [{from, to, color, width (Schaftbreite, Feld = 100), opacity, label, ink}]
   * Springerzüge werden als "L" gezeichnet, die Nummer sitzt in der Mitte bzw. am Knick.
   */
  drawArrows(list) {
    let body = '', labels = '';
    // dünnere/schwächere Pfeile zuerst, damit der beste oben liegt
    const sorted = [...list].reverse();
    for (const a of sorted) {
      const [x1, y1] = this.center(a.from);
      const [x2, y2] = this.center(a.to);
      const df = Math.abs(x2 - x1), dr = Math.abs(y2 - y1);
      const knight = (df === 100 && dr === 200) || (df === 200 && dr === 100);
      const w = a.width ?? 17;
      const headW = w * 2.75, headLen = w * 2.3;

      // Wegpunkte: Springer zuerst das lange Stück, dann das kurze
      const pts = [[x1, y1]];
      if (knight) pts.push(dr > df ? [x1, y2] : [x2, y1]);
      pts.push([x2, y2]);

      const [px, py] = pts[pts.length - 2];
      const dx = x2 - px, dy = y2 - py, len = Math.hypot(dx, dy);
      if (len < 1) continue;
      const ux = dx / len, uy = dy / len, nx = -uy, ny = ux;
      const tipX = x2 - ux * 6, tipY = y2 - uy * 6;
      const bx = tipX - ux * headLen, by = tipY - uy * headLen;
      const shaft = [...pts.slice(0, -1), [bx + ux * 1, by + uy * 1]];
      const d = shaft.map((p, i) => (i ? 'L' : 'M') + p[0].toFixed(1) + ' ' + p[1].toFixed(1)).join(' ');
      const head = [[tipX, tipY], [bx + nx * headW / 2, by + ny * headW / 2], [bx - nx * headW / 2, by - ny * headW / 2]]
        .map(p => p.map(v => v.toFixed(1)).join(',')).join(' ');
      body += `<g opacity="${a.opacity ?? .85}"><path d="${d}" stroke="${a.color}" stroke-width="${w}" fill="none" stroke-linejoin="miter"/><polygon points="${head}" fill="${a.color}"/></g>`;

      if (a.promo) {   // Umwandlung: empfohlene Figur am Zielfeld
        const cx = x2 + 24, cy = y2 - 24;
        labels += `<g class="promo-tip"><circle cx="${cx}" cy="${cy}" r="25" fill="#fff" stroke="#fcc62e" stroke-width="5"/>` +
          `<image href="${PIECE_IMG(a.promo[0], a.promo[1])}" x="${cx - 20}" y="${cy - 20}" width="40" height="40"/></g>`;
      }
      if (a.label != null) {
        const [lx, ly] = knight ? pts[1] : [(x1 + bx) / 2, (y1 + by) / 2];
        const ink = a.ink || '#10200a';
        labels += `<g><circle cx="${lx}" cy="${ly}" r="15" fill="${a.color}" stroke="${ink}" stroke-width="3"/>` +
          `<text x="${lx}" y="${ly + 1}" text-anchor="middle" dominant-baseline="central" fill="${ink}">${a.label}</text></g>`;
      }
    }
    this.arrowsEl.innerHTML = body + labels;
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
    if (!this.state) return;
    if (!this.promoEl.hidden) return;
    const sq = this._squareFromPoint(e.clientX, e.clientY);
    if (!sq) return;
    const p = this.state.position.get(sq);

    if (this.editMode) {
      e.preventDefault();
      if (e.button === 2) { this.onEdit({ type: 'remove', sq }); return; }
      if (e.button !== 0) return;
      if (p) this._startDrag(e, sq, p);
      else this.onEdit({ type: 'place', sq });
      return;
    }

    if (e.button !== 0) return;
    // Zielfeld einer bereits gewählten Figur angeklickt -> Zug
    if (this.selected && this.selected !== sq && this.getDests(this.selected).includes(sq)) {
      this._tryMove(this.selected, sq);
      return;
    }
    if (p && p.color === this.turn()) {
      this.selected = sq;
      this._startDrag(e, sq, p);
      this.render(this.state);
      e.preventDefault();
    } else {
      this.selected = null;
      this.render(this.state);
    }
  }

  _startDrag(e, sq, p) {
    const rect = this.el.getBoundingClientRect();
    this.drag = { from: sq, startX: e.clientX, startY: e.clientY, moved: false, size: rect.width / 8, piece: p };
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
    const to = this._squareFromPoint(e.clientX, e.clientY);

    if (this.editMode) {
      if (!d.moved) this.onEdit({ type: 'place', sq: d.from });            // Klick: Werkzeug anwenden
      else if (!to) this.onEdit({ type: 'remove', sq: d.from });           // vom Brett gezogen
      else if (to !== d.from) this.onEdit({ type: 'move', from: d.from, to });
      else this.render(this.state);
      return;
    }

    if (!d.moved) { this.render(this.state); return; }   // nur Klick: Auswahl bleibt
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
      this._askPromotion(p.color, to, from).then(piece => {
        if (piece) this.onMove(from, to, piece);
        else this.render(this.state);
      });
    } else {
      this.onMove(from, to);
    }
  }

  _askPromotion(color, to, from) {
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
        b.dataset.t = t;
        b.innerHTML = `<img src="${PIECE_IMG(color, t)}" alt="${t}"><span class="pev"></span>`;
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
      const token = this._promoToken = {};
      if (this.onPromoOpen) this.onPromoOpen(from, to, ({ best, scores = {} }) => {
        if (this._promoToken !== token || el.hidden) return;
        for (const b of el.children) {
          b.classList.toggle('best', b.dataset.t === best);
          b.title = b.dataset.t === best ? 'Empfehlung von Stockfish' : '';
          b.querySelector('.pev').textContent = scores[b.dataset.t] || '';
        }
      });
    });
  }
}
