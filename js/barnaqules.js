// ============================================================
// Barnaqule pictures: barnacle shells, modelled on a real one: a squat cup
// of ridged plates, with beaded ribs fanning up each plate and a dark
// opening at the top. Seen a little from above, like the ships.
//
// Each kind is drawn once into its own small picture (a "sprite"), and the
// game copies that picture every frame, which is much faster than drawing
// every bead again 60 times a second.
//
//   BARNAQULE_KINDS        how many kinds there are (they appear at random)
//   barnaquleSprites()     [{ canvas, url, w, h, baseY }] one per kind
//   barnaquleCluster()     a heap of them (for getting lots at once)
// ============================================================

const SCALE = 3;                 // sprite pixels per game pixel (sharp on big screens)
const W = 64, H = 56;            // sprite size in game pixels
const CX = 32, CY = 30;          // where the shell's middle is in the sprite

// Colours: light / middle / dark shell, the beads, and the inside
const PALETTES = {
  sand: { light: '#f3d6b6', mid: '#d9a27a', dark: '#94603f', bead: '#fff4e4', in1: '#26323b', in2: '#8ea3ab' },
  rose: { light: '#f6cdbd', mid: '#d88c7a', dark: '#924c43', bead: '#fff0ea', in1: '#2b2f3c', in2: '#9b9fb0' },
  pale: { light: '#f1eee7', mid: '#cbc4b6', dark: '#837b6e', bead: '#ffffff', in1: '#2c3a44', in2: '#9fb2b8' },
  rust: { light: '#f2bd8f', mid: '#c97b46', dark: '#814322', bead: '#ffe6c9', in1: '#2a2a2e', in2: '#8d8f96' },
};

// The kinds: shell shapes and colours. "twin" is a big one with a little
// one grown onto its side, like real barnacles often are.
const KINDS = [
  { shells: [{ pal: 'sand', w: 19, r: 14, h: 26, plates: 6, x: 0, y: 0 }] },
  { shells: [{ pal: 'rose', w: 18, r: 12.5, h: 24, plates: 6, x: 0, y: 0, turn: 0.3 }] },
  { shells: [{ pal: 'pale', w: 16, r: 11, h: 30, plates: 6, x: 0, y: -1, turn: 0.5 }] },
  { shells: [{ pal: 'rust', w: 21, r: 16, h: 21, plates: 5, x: 0, y: 1, turn: 0.15 }] },
  { shells: [
    { pal: 'pale', w: 10, r: 7, h: 15, plates: 6, x: -17, y: 5, turn: 0.7 },
    { pal: 'sand', w: 18, r: 13, h: 25, plates: 6, x: 4, y: 0, turn: 0.1 },
  ] },
];
export const BARNAQULE_KINDS = KINDS.length;

// A point on the shell's surface: angle th around it (PI/2 = facing you),
// and t from 0 (the bottom) to 1 (the rim)
function surface(s, th, t) {
  const r = s.w * (1 - t) + s.r * t + 2.6 * Math.sin(Math.PI * t) * (s.w / 19);
  const y = s.y + s.h * 0.5 - s.h * t;
  return [s.x + Math.cos(th) * r, y + Math.sin(th) * r * 0.36];
}
const visible = (th) => Math.sin(th) > 0.04;
// how much light a part facing angle th gets (the light is up and to the left)
const light = (th) => 0.45 + 0.55 * Math.max(0, Math.cos(th - 2.1));

function mix(a, b, f) {
  const p = (c) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));
  const A = p(a), B = p(b);
  return `rgb(${A.map((v, i) => Math.round(v + (B[i] - v) * f)).join(',')})`;
}

function drawShell(g, s) {
  const pal = PALETTES[s.pal];
  const turn = s.turn || 0;
  const n = s.plates;
  // shadow on the water around the bottom
  g.fillStyle = 'rgba(8, 40, 60, 0.35)';
  g.beginPath();
  g.ellipse(s.x + 2, s.y + s.h * 0.5 + 2, s.w * 1.12, s.w * 0.46, 0, 0, Math.PI * 2);
  g.fill();

  // the plates, from the sides to the front (so nearer ones are drawn last)
  const plates = [];
  for (let k = 0; k < n; k++) {
    const a = turn + (k / n) * Math.PI * 2;
    const b = turn + ((k + 1) / n) * Math.PI * 2;
    plates.push({ a, b, c: (a + b) / 2 });
  }
  plates.sort((p, q) => Math.sin(p.c) - Math.sin(q.c));
  for (const p of plates) {
    // only the part of the plate that faces you
    const steps = 14;
    const ths = [];
    for (let i = 0; i <= steps; i++) {
      const th = p.a + ((p.b - p.a) * i) / steps;
      if (visible(th)) ths.push(th);
    }
    if (ths.length < 2) continue;
    g.beginPath();
    ths.forEach((th, i) => { const [x, y] = surface(s, th, 0); if (i) g.lineTo(x, y); else g.moveTo(x, y); });
    for (let i = 0; i <= 8; i++) { const [x, y] = surface(s, ths[ths.length - 1], i / 8); g.lineTo(x, y); }
    for (let i = ths.length - 1; i >= 0; i--) { const [x, y] = surface(s, ths[i], 1); g.lineTo(x, y); }
    for (let i = 8; i >= 0; i--) { const [x, y] = surface(s, ths[0], i / 8); g.lineTo(x, y); }
    g.closePath();
    const lit = light(p.c);
    const top = surface(s, p.c, 1)[1], bottom = surface(s, p.c, 0)[1];
    const grad = g.createLinearGradient(0, top, 0, bottom);
    grad.addColorStop(0, mix(pal.dark, pal.light, Math.min(1, lit * 1.05)));
    grad.addColorStop(0.55, mix(pal.dark, pal.mid, lit));
    grad.addColorStop(1, mix(pal.dark, pal.mid, lit * 0.55));
    g.fillStyle = grad;
    g.fill();

    // beaded ribs fanning up from the bottom of the plate
    const ribs = Math.max(6, Math.round(s.w * 0.75));
    const span = p.b - p.a;
    for (let j = 0; j < ribs; j++) {
      const u = (j + 0.5) / ribs - 0.5;
      const th0 = p.c + u * span * 0.12;
      const th1 = p.c + u * span * 0.92;
      const beads = Math.round(s.h / 1.25);
      for (let i = 1; i < beads; i++) {
        const t = i / beads;
        if (t > 0.93 - Math.abs(u) * 0.5) break;        // a smooth wedge near the rim, between plates
        const th = th0 + (th1 - th0) * Math.pow(t, 0.8);
        if (!visible(th)) continue;
        const [x, y] = surface(s, th, t);
        const shine = light(th);
        const size = (0.42 + 0.2 * shine) * Math.min(1, s.w / 16);
        g.fillStyle = `rgba(70, 40, 25, ${0.35 * shine})`;
        g.beginPath(); g.arc(x + 0.35, y + 0.35, size, 0, Math.PI * 2); g.fill();
        g.fillStyle = mix(pal.mid, pal.bead, Math.min(1, shine * 0.95));
        g.beginPath(); g.arc(x, y, size, 0, Math.PI * 2); g.fill();
      }
    }
  }
  // the seams between plates
  for (let k = 0; k < n; k++) {
    const th = turn + (k / n) * Math.PI * 2;
    if (!visible(th)) continue;
    g.beginPath();
    for (let i = 0; i <= 10; i++) { const [x, y] = surface(s, th, i / 10); if (i) g.lineTo(x, y); else g.moveTo(x, y); }
    g.strokeStyle = mix(pal.dark, '#3a2416', 0.4);
    g.lineWidth = 0.9;
    g.stroke();
    g.beginPath();
    for (let i = 0; i <= 10; i++) { const [x, y] = surface(s, th + 0.06, i / 10); if (i) g.lineTo(x, y); else g.moveTo(x, y); }
    g.strokeStyle = `rgba(255, 245, 230, ${0.5 * light(th)})`;
    g.lineWidth = 0.6;
    g.stroke();
  }

  // the opening: a jagged rim, and the dark inside
  const rimY = s.y + s.h * 0.5 - s.h;
  const rim = [];
  for (let i = 0; i < 48; i++) {
    const th = (i / 48) * Math.PI * 2;
    // little points where the plates meet
    const plateT = (((th - turn) / (Math.PI * 2)) * n % 1 + 1) % 1;
    const dip = 1 - 0.09 * Math.abs(Math.cos(plateT * Math.PI));
    rim.push([s.x + Math.cos(th) * s.r * dip, rimY + Math.sin(th) * s.r * 0.42 * dip - (1 - dip) * 6]);
  }
  const rimPath = (inset) => {
    g.beginPath();
    rim.forEach(([x, y], i) => {
      const ix = s.x + (x - s.x) * inset, iy = rimY + (y - rimY) * inset;
      if (i) g.lineTo(ix, iy); else g.moveTo(ix, iy);
    });
    g.closePath();
  };
  // the rim's thickness, then the inside
  rimPath(1);
  g.fillStyle = mix(pal.mid, pal.light, 0.8);
  g.fill();
  rimPath(0.8);
  const inside = g.createLinearGradient(0, rimY - s.r * 0.42, 0, rimY + s.r * 0.42);
  inside.addColorStop(0, pal.in2);
  inside.addColorStop(0.55, pal.in1);
  inside.addColorStop(1, mix(pal.in1, '#000000', 0.3));
  g.fillStyle = inside;
  g.fill();
  // a glint on the wet inner wall
  g.fillStyle = 'rgba(220, 240, 250, 0.35)';
  g.beginPath();
  g.ellipse(s.x - s.r * 0.25, rimY - s.r * 0.12, s.r * 0.32, s.r * 0.07, -0.15, 0, Math.PI * 2);
  g.fill();
  rimPath(1);
  g.strokeStyle = mix(pal.dark, '#2a1a10', 0.3);
  g.lineWidth = 0.7;
  g.stroke();
}

let sprites = null;
export function barnaquleSprites() {
  if (sprites) return sprites;
  sprites = KINDS.map((kind) => {
    const canvas = document.createElement('canvas');
    canvas.width = W * SCALE;
    canvas.height = H * SCALE;
    const g = canvas.getContext('2d');
    g.scale(SCALE, SCALE);
    g.translate(CX, CY);
    // the twin's big shell goes in front of its little one
    for (const s of kind.shells) drawShell(g, s);
    return { canvas, url: canvas.toDataURL(), w: W, h: H, cx: CX, cy: CY };
  });
  return sprites;
}

// A heap of Barnaqules, for getting more than 3 at once
let cluster = null;
export function barnaquleCluster() {
  if (cluster) return cluster;
  const list = barnaquleSprites();
  const CW = 96, CH = 76;
  const canvas = document.createElement('canvas');
  canvas.width = CW * SCALE;
  canvas.height = CH * SCALE;
  const g = canvas.getContext('2d');
  g.scale(SCALE, SCALE);
  // back row first, then the front ones overlapping them
  const heap = [[0, 22, 20, 0.62], [3, 50, 16, 0.66], [2, 74, 21, 0.6], [1, 34, 38, 0.72], [4, 64, 37, 0.7], [0, 49, 52, 0.8]];
  for (const [kind, x, y, s] of heap) {
    const sp = list[kind % list.length];
    g.drawImage(sp.canvas, x - sp.cx * s, y - sp.cy * s, sp.w * s, sp.h * s);
  }
  cluster = { canvas, url: canvas.toDataURL(), w: CW, h: CH };
  return cluster;
}
