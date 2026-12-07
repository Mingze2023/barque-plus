// ============================================================
// The kraken: a rare event at sea.
//
// A dark shadow spreads on the water. A few seconds later tentacles rise out
// of it, sway, and sink back in. Any ship close by when they're up gets
// swatted: the nearest tentacle turns, stretches out and slams down on it.
//
// Everyone sees the same krakens, like the Barnaqules: the sea is split into
// CELL-sized squares, and each square has its own seeded chance of a kraken
// every PERIOD, worked out from the shared clock. Each player's computer
// decides its own damage (like cannonballs).
// ============================================================

export const KRAKEN_DAMAGE = 4;      // as much as two big cannonballs
const CELL = 1500;                   // the sea is split into squares this big
const PERIOD = 30000;                // each square gets a chance this often (ms)
const CHANCE = 0.04;                 // ...and this is the chance (rare)
const LIFE = 9000;                   // how long one lasts, start to finish (ms)
const RADIUS = 95;                   // the shadow's size
const TENTACLES = 6;
const RISE_AT = 3000, UP_AT = 3800, SINK_AT = 7600, GONE_AT = 8800;
const SWAT_AT = 4400, HIT_AT = 4900, BACK_AT = 5700;
const REACH = 300;                   // how far a tentacle can stretch to swat

export function makeKraken({ SEED, WORLD, hash, rng, inWater }) {
  const cells = Math.ceil(WORLD / CELL);
  const state = new Map();           // event id -> { targets, hit }
  const forced = [];                 // (for testing) extra krakens

  function eventIn(i, j, k) {
    const shift = hash(SEED, 31, i, j) % PERIOD;
    const r = rng(hash(SEED, 7777, i, j, k));
    if (r() >= CHANCE) return null;
    for (let tries = 0; tries < 8; tries++) {
      const x = i * CELL + 150 + r() * (CELL - 300);
      const y = j * CELL + 150 + r() * (CELL - 300);
      if (!inWater(x, y, RADIUS + 90)) continue;
      const start = k * PERIOD - shift + r() * (PERIOD - LIFE);
      const turn = r() * Math.PI * 2;
      const legs = Array.from({ length: TENTACLES }, (_, n) => {
        const a = turn + (n / TENTACLES) * Math.PI * 2 + (r() - 0.5) * 0.5;
        return { a, len: 80 + r() * 30, phase: r() * 6 };
      });
      return { id: `${i}:${j}:${k}`, x, y, start, legs };
    }
    return null;
  }

  // The krakens happening now within range of a point
  function near(t, cx, cy, range) {
    const list = [];
    const i0 = Math.max(0, Math.floor((cx - range) / CELL)), i1 = Math.min(cells - 1, Math.floor((cx + range) / CELL));
    const j0 = Math.max(0, Math.floor((cy - range) / CELL)), j1 = Math.min(cells - 1, Math.floor((cy + range) / CELL));
    for (let i = i0; i <= i1; i++) {
      for (let j = j0; j <= j1; j++) {
        const shift = hash(SEED, 31, i, j) % PERIOD;
        const k = Math.floor((t + shift) / PERIOD);
        for (const kk of [k, k - 1]) {
          const ev = eventIn(i, j, kk);
          if (ev && t >= ev.start && t < ev.start + LIFE) list.push(ev);
        }
      }
    }
    for (const ev of forced) if (t >= ev.start && t < ev.start + LIFE) list.push(ev);
    for (const ev of list) ev.age = t - ev.start;
    // forget old ones
    if (state.size > 40) for (const id of state.keys()) if (!list.some((e) => e.id === id)) state.delete(id);
    return list;
  }

  const baseOf = (ev, leg) => ({ x: ev.x + Math.cos(leg.a) * RADIUS * 0.72, y: ev.y + Math.sin(leg.a) * RADIUS * 0.72 });

  // Once the tentacles are up, each ship close by gets the nearest free
  // tentacle aimed at it; when it lands, the ships it reaches are hit.
  // ships: [{ key, x, y, r }]. Returns the hits: [{ key, x, y }]
  function step(ev, ships) {
    let s = state.get(ev.id);
    if (!s) { s = { targets: new Map(), hit: false }; state.set(ev.id, s); }
    if (ev.age >= SWAT_AT && ev.age < HIT_AT && !s.targets.size && !s.locked) {
      s.locked = true;
      const free = new Set(ev.legs.map((_, n) => n));
      for (const ship of ships) {
        if (Math.hypot(ship.x - ev.x, ship.y - ev.y) > RADIUS + REACH) continue;
        let best = -1, bestD = Infinity;
        for (const n of free) {
          const b = baseOf(ev, ev.legs[n]);
          const d = Math.hypot(ship.x - b.x, ship.y - b.y);
          if (d < bestD) { bestD = d; best = n; }
        }
        if (best >= 0) { free.delete(best); s.targets.set(best, ship.key); }
      }
    }
    // keep each swatting tentacle pointed at where its ship is now
    for (const [n, key] of s.targets) {
      const ship = ships.find((x) => x.key === key);
      if (ship && ev.age < HIT_AT) s[`aim${n}`] = { x: ship.x, y: ship.y };
    }
    const hits = [];
    if (ev.age >= HIT_AT && !s.hit) {
      s.hit = true;
      for (const [n, key] of s.targets) {
        const ship = ships.find((x) => x.key === key);
        const aim = s[`aim${n}`];
        if (!ship || !aim) continue;
        const b = baseOf(ev, ev.legs[n]);
        const reach = Math.min(REACH, Math.hypot(aim.x - b.x, aim.y - b.y));
        const ang = Math.atan2(aim.y - b.y, aim.x - b.x);
        const tip = { x: b.x + Math.cos(ang) * reach, y: b.y + Math.sin(ang) * reach };
        s[`aim${n}`] = tip;
        if (Math.hypot(ship.x - tip.x, ship.y - tip.y) <= ship.r + 18) hits.push({ key, x: tip.x, y: tip.y });
        else hits.push({ key: null, x: tip.x, y: tip.y });   // a miss: still a splash
      }
    }
    return hits;
  }

  // 0 (under water) .. 1 (fully up)
  function height(age) {
    if (age < RISE_AT) return 0;
    if (age < UP_AT) return (age - RISE_AT) / (UP_AT - RISE_AT);
    if (age < SINK_AT) return 1;
    return Math.max(0, 1 - (age - SINK_AT) / (GONE_AT - SINK_AT));
  }

  // The dark shadow on the water (under the ships)
  function drawShadow(g, ev, sx, sy, time) {
    const age = ev.age;
    const a = Math.min(1, age / RISE_AT) * Math.min(1, (LIFE - age) / 1200);
    if (a <= 0) return;
    g.save();
    g.translate(sx, sy);
    const grow = 0.6 + 0.4 * Math.min(1, age / RISE_AT);
    const grad = g.createRadialGradient(0, 0, 0, 0, 0, RADIUS * 1.5 * grow);
    grad.addColorStop(0, `rgba(4, 12, 22, ${0.62 * a})`);
    grad.addColorStop(0.65, `rgba(6, 18, 32, ${0.42 * a})`);
    grad.addColorStop(1, 'rgba(6, 18, 32, 0)');
    g.fillStyle = grad;
    g.beginPath();
    for (let k = 0; k <= 40; k++) {
      const ang = (k / 40) * Math.PI * 2;
      const r = RADIUS * 1.5 * grow * (1 + 0.07 * Math.sin(ang * 5 + time / 600) + 0.05 * Math.sin(ang * 3 - time / 450));
      if (k) g.lineTo(Math.cos(ang) * r, Math.sin(ang) * r); else g.moveTo(Math.cos(ang) * r, Math.sin(ang) * r);
    }
    g.fill();
    // bubbles coming up before the tentacles
    if (age > 1200 && age < UP_AT) {
      for (let k = 0; k < 10; k++) {
        const p = ((time / 900) + k / 10) % 1;
        const ang = k * 2.4;
        const r = RADIUS * (0.2 + (k % 4) * 0.2);
        g.strokeStyle = `rgba(255, 255, 255, ${0.5 * (1 - p)})`;
        g.lineWidth = 1.2;
        g.beginPath(); g.arc(Math.cos(ang) * r, Math.sin(ang) * r, 2 + p * 5, 0, Math.PI * 2); g.stroke();
      }
    }
    g.restore();
  }

  // The tentacles (over the ships, so the swats land on top)
  function drawTentacles(g, ev, sx, sy, time) {
    const h = height(ev.age);
    if (h <= 0) return;
    const s = state.get(ev.id) || { targets: new Map() };
    ev.legs.forEach((leg, n) => {
      const b = baseOf(ev, leg);
      const bx = sx + (b.x - ev.x), by = sy + (b.y - ev.y);
      let ang = leg.a;
      let len = leg.len * h;
      // swatting: turn toward the ship and stretch out, slam, pull back
      const aim = s[`aim${n}`];
      if (s.targets.has(n) && aim && ev.age >= SWAT_AT && ev.age < BACK_AT) {
        const want = Math.atan2(aim.y - b.y, aim.x - b.x);
        const far = Math.min(REACH, Math.hypot(aim.x - b.x, aim.y - b.y));
        let k;
        if (ev.age < HIT_AT) { const p = (ev.age - SWAT_AT) / (HIT_AT - SWAT_AT); k = p * p; }
        else if (ev.age < HIT_AT + 250) k = 1;
        else k = 1 - (ev.age - HIT_AT - 250) / (BACK_AT - HIT_AT - 250);
        let d = want - leg.a;
        d = Math.atan2(Math.sin(d), Math.cos(d));
        ang = leg.a + d * Math.min(1, k * 1.6);
        len = len + (far - len) * k;
      }
      drawTentacle(g, bx, by, ang, len, h, time, leg.phase);
    });
  }

  function drawTentacle(g, bx, by, ang, len, h, time, phase) {
    if (len < 4) return;
    const pts = [];
    const N = 18;
    const cos = Math.cos(ang), sin = Math.sin(ang);
    for (let k = 0; k <= N; k++) {
      const s = k / N;
      // a wavy line out from the base that curls at the tip; lifted up
      // the screen a little to look like it's out of the water
      const sway = Math.sin(s * Math.PI * 1.3 + time / 380 + phase) * 14 * s + Math.pow(s, 3) * 16;
      const lift = Math.sin(s * Math.PI) * 18 * h;
      pts.push({ x: bx + cos * len * s - sin * sway, y: by + sin * len * s + cos * sway - lift, s });
    }
    const width = (s) => (13 - 10 * s) * (0.6 + 0.4 * h);
    const left = [], right = [];
    for (let k = 0; k <= N; k++) {
      const p = pts[k], q = pts[Math.min(N, k + 1)], o = pts[Math.max(0, k - 1)];
      const dx = q.x - o.x, dy = q.y - o.y;
      const d = Math.hypot(dx, dy) || 1;
      const w = width(p.s);
      left.push({ x: p.x - (dy / d) * w, y: p.y + (dx / d) * w });
      right.push({ x: p.x + (dy / d) * w, y: p.y - (dx / d) * w });
    }
    // shadow on the water
    g.fillStyle = 'rgba(4, 14, 24, 0.3)';
    g.beginPath();
    left.forEach((p, k) => (k ? g.lineTo(p.x + 6, p.y + 12) : g.moveTo(p.x + 6, p.y + 12)));
    for (let k = N; k >= 0; k--) g.lineTo(right[k].x + 6, right[k].y + 12);
    g.fill();
    // the tentacle
    const grad = g.createLinearGradient(bx, by, pts[N].x, pts[N].y);
    grad.addColorStop(0, '#5e1f3a');
    grad.addColorStop(0.6, '#93345a');
    grad.addColorStop(1, '#c2577c');
    g.fillStyle = grad;
    g.beginPath();
    left.forEach((p, k) => (k ? g.lineTo(p.x, p.y) : g.moveTo(p.x, p.y)));
    for (let k = N; k >= 0; k--) g.lineTo(right[k].x, right[k].y);
    g.closePath();
    g.fill();
    g.strokeStyle = 'rgba(40, 8, 22, 0.6)';
    g.lineWidth = 1;
    g.stroke();
    // suckers along one side
    g.fillStyle = 'rgba(255, 205, 215, 0.85)';
    for (let k = 3; k < N - 1; k += 2) {
      const p = left[k], c = pts[k];
      const r = width(c.s) * 0.28;
      g.beginPath(); g.arc((p.x * 2 + c.x) / 3, (p.y * 2 + c.y) / 3, r, 0, Math.PI * 2); g.fill();
    }
    // foam where it comes out of the water
    g.strokeStyle = 'rgba(255, 255, 255, 0.7)';
    g.lineWidth = 2;
    g.beginPath(); g.ellipse(bx, by, 16 + Math.sin(time / 200 + phase) * 2, 7, ang, 0, Math.PI * 2); g.stroke();
  }

  // (for testing) a kraken right here, starting now
  function force(x, y, t) {
    forced.push({ id: `forced${forced.length}`, x, y, start: t, legs: Array.from({ length: TENTACLES }, (_, n) => ({ a: (n / TENTACLES) * Math.PI * 2, len: 90, phase: n })) });
  }

  return { near, step, drawShadow, drawTentacles, force };
}
