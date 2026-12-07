// ============================================================
// The fishing minigame (a Barnaqule quest)
//
// Lower a hook past layers of sea creatures moving back and forth at
// different speeds: squids, sharks, whales, rays and jellyfish, in a random
// order. If the hook touches one, the line snaps. Reach the half-buried
// chest at the bottom and the hook pulls it up.
//
//   startFishing(box, keys, done)   opens it inside box; keys is the game's
//                                   Set of held keys. done(won) is called
//                                   at the end, after it has closed.
//   returns { step(dt), stop() }     step it every frame; stop() closes it early
// ============================================================

const W = 400, H = 520;
const SURFACE = 78;        // where the water starts
const BED = 478;           // the sea floor
const HOOK_X = W / 2;
const HOOK_R = 5;
const LOWER_SPEED = 110;   // px per second
const RAISE_SPEED = 140;
const REEL_SPEED = 430;    // the chest coming up

// The creatures: length, height, speed range, how many fit in a lane
const TYPES = {
  jelly: { len: 30, h: 36, speed: [25, 45], gap: [70, 120] },
  squid: { len: 44, h: 22, speed: [55, 95], gap: [80, 140] },
  ray:   { len: 58, h: 30, speed: [45, 75], gap: [90, 150] },
  shark: { len: 82, h: 28, speed: [90, 140], gap: [110, 170] },
  whale: { len: 150, h: 54, speed: [30, 50], gap: [120, 170] },
};
const WRAP = W + 240;      // creatures leave one side and come back on the other

const rand = (a, b) => a + Math.random() * (b - a);

export function startFishing(box, keys, done) {
  const wrap = document.createElement('div');
  wrap.className = 'sea-fishing';
  wrap.innerHTML = `
    <h3>Fishing</h3>
    <p>Hold <kbd>S</kbd> / <kbd>↓</kbd> or the mouse to lower the hook (<kbd>W</kbd> / <kbd>↑</kbd> pulls it up). Don't touch anything until you reach the chest!</p>
    <canvas width="${W}" height="${H}"></canvas>`;
  box.appendChild(wrap);
  const canvas = wrap.querySelector('canvas');
  const g = canvas.getContext('2d');
  let held = false;
  canvas.addEventListener('pointerdown', (e) => { held = true; canvas.setPointerCapture(e.pointerId); });
  canvas.addEventListener('pointerup', () => { held = false; });
  canvas.addEventListener('pointercancel', () => { held = false; });

  // ----- the lanes, in a random order, spread evenly between top and bottom -----
  const order = Object.keys(TYPES).sort(() => Math.random() - 0.5);
  const top = SURFACE + 40, bottom = BED - 46;
  const total = order.reduce((s, t) => s + TYPES[t].h, 0);
  const space = (bottom - top - total) / (order.length - 1);
  let y = top;
  const lanes = order.map((type) => {
    const T = TYPES[type];
    const lane = { type, y: y + T.h / 2, dir: Math.random() < 0.5 ? -1 : 1, speed: rand(...T.speed), list: [] };
    y += T.h + space;
    // creatures with random gaps between them (always room for the hook)
    let x = rand(0, 80);
    while (x < WRAP - T.len) {
      lane.list.push({ x, phase: Math.random() * Math.PI * 2 });
      x += T.len + rand(...T.gap);
    }
    return lane;
  });

  let hookY = SURFACE + 6;
  let state = 'play';        // play, reel (won), snap (lost), gone
  let stateAt = 0;
  let chestY = BED - 6;
  let time = 0;
  let hit = null;            // the creature that snapped the line
  const bubbles = Array.from({ length: 18 }, () => ({ x: rand(0, W), y: rand(SURFACE, BED), r: rand(1, 3), s: rand(10, 30) }));

  // where a creature is now
  function posOf(lane, c) {
    const T = TYPES[lane.type];
    let x = c.x;
    if (lane.type === 'squid') x += Math.sin(time * 3 + c.phase) * 10;   // squids dart in spurts
    const px = ((x % WRAP) + WRAP) % WRAP - 120;
    const sx = lane.dir > 0 ? px : W - px;
    let cy = lane.y;
    if (lane.type === 'jelly') cy += Math.sin(time * 1.6 + c.phase) * 7;
    if (lane.type === 'ray') cy += Math.sin(time * 2.2 + c.phase) * 4;
    return { x: sx, y: cy, T };
  }

  function step(dt) {
    if (state === 'gone') return;
    time += dt;
    for (const lane of lanes) for (const c of lane.list) c.x += lane.speed * dt;
    for (const b of bubbles) { b.y -= b.s * dt; if (b.y < SURFACE) { b.y = BED; b.x = rand(0, W); } }

    if (state === 'play') {
      const down = held || keys.has('s') || keys.has('arrowdown');
      const up = keys.has('w') || keys.has('arrowup');
      if (down && !up) hookY = Math.min(BED - 14, hookY + LOWER_SPEED * dt);
      else if (up) hookY = Math.max(SURFACE + 6, hookY - RAISE_SPEED * dt);
      // touching a creature snaps the line
      for (const lane of lanes) {
        if (Math.abs(lane.y - hookY) > 60) continue;
        for (const c of lane.list) {
          const p = posOf(lane, c);
          const rx = p.T.len * 0.45 + HOOK_R, ry = p.T.h * 0.38 + HOOK_R;
          const dx = (HOOK_X - p.x) / rx, dy = (hookY - p.y) / ry;
          if (dx * dx + dy * dy < 1) { hit = { lane, c }; state = 'snap'; stateAt = time; }
        }
      }
      // reaching the chest
      if (state === 'play' && hookY >= BED - 16) { state = 'reel'; stateAt = time; }
    } else if (state === 'reel') {
      hookY -= REEL_SPEED * dt;
      chestY = Math.max(-40, hookY + 22);
      if (hookY < -60 && time - stateAt > 1.6) finish(true);
    } else if (state === 'snap') {
      if (time - stateAt > 1.4) finish(false);
    }
    draw();
  }

  function finish(won) {
    if (state === 'gone') return;
    state = 'gone';
    wrap.remove();
    done(won);
  }

  // ----- drawing -----
  function draw() {
    // sky and sea
    const sky = g.createLinearGradient(0, 0, 0, SURFACE);
    sky.addColorStop(0, '#bfe6ff'); sky.addColorStop(1, '#e8f6ff');
    g.fillStyle = sky; g.fillRect(0, 0, W, SURFACE);
    const sea = g.createLinearGradient(0, SURFACE, 0, H);
    sea.addColorStop(0, '#2f8fc4'); sea.addColorStop(0.5, '#1c5f8f'); sea.addColorStop(1, '#0d3350');
    g.fillStyle = sea; g.fillRect(0, SURFACE, W, H - SURFACE);
    // sun rays
    g.fillStyle = 'rgba(255, 255, 255, 0.05)';
    for (let k = 0; k < 4; k++) {
      const x = 40 + k * 110 + Math.sin(time * 0.4 + k) * 15;
      g.beginPath(); g.moveTo(x, SURFACE); g.lineTo(x + 40, SURFACE); g.lineTo(x + 100, BED); g.lineTo(x + 30, BED); g.closePath(); g.fill();
    }
    for (const b of bubbles) { g.strokeStyle = 'rgba(255,255,255,0.35)'; g.lineWidth = 1; g.beginPath(); g.arc(b.x, b.y, b.r, 0, Math.PI * 2); g.stroke(); }
    // the sea floor, with seaweed and rocks
    g.fillStyle = '#c9b27a';
    g.beginPath(); g.moveTo(0, BED);
    for (let x = 0; x <= W; x += 20) g.lineTo(x, BED + Math.sin(x / 37) * 4);
    g.lineTo(W, H); g.lineTo(0, H); g.closePath(); g.fill();
    g.fillStyle = '#8f8a80';
    for (const [x, r] of [[40, 9], [70, 6], [330, 11], [360, 7]]) { g.beginPath(); g.ellipse(x, BED + 4, r * 1.4, r, 0, Math.PI, 0); g.fill(); }
    g.strokeStyle = '#3f8f4f'; g.lineWidth = 3; g.lineCap = 'round';
    for (const x of [22, 95, 120, 285, 310, 385]) {
      g.beginPath(); g.moveTo(x, BED + 2);
      g.quadraticCurveTo(x + Math.sin(time * 1.5 + x) * 8, BED - 22, x + Math.sin(time * 1.2 + x) * 5, BED - 40);
      g.stroke();
    }
    // the chest, half buried (until it's pulled up)
    drawChest(HOOK_X, state === 'reel' ? chestY : BED - 6, state === 'reel');
    // the surface, and the boat
    g.fillStyle = 'rgba(255,255,255,0.6)';
    for (let x = 0; x < W; x += 24) { g.beginPath(); g.ellipse(x + ((time * 20) % 24), SURFACE, 9, 2, 0, 0, Math.PI * 2); g.fill(); }
    drawBoat();
    // the creatures
    for (const lane of lanes) for (const c of lane.list) {
      const p = posOf(lane, c);
      if (p.x < -170 || p.x > W + 170) continue;
      const flash = hit && hit.c === c && state === 'snap' && Math.floor(time * 10) % 2 === 0;
      drawCreature(lane.type, p.x, p.y, lane.dir, c.phase, flash);
    }
    // the line and hook
    const tipX = HOOK_X, tipY = SURFACE - 30;
    if (state === 'snap') {
      // the line snapped: what's left whips back up, and the hook sinks away
      const k = Math.min(1, (time - stateAt) * 2);
      const endY = hookY - (hookY - SURFACE) * k;
      g.strokeStyle = 'rgba(240,240,240,0.9)'; g.lineWidth = 1.2;
      g.beginPath(); g.moveTo(tipX, tipY); g.quadraticCurveTo(tipX + 20 * k, (tipY + endY) / 2, tipX + 8 * k, endY); g.stroke();
      drawHook(HOOK_X + (time - stateAt) * 10, hookY + (time - stateAt) * 60, 1 - Math.min(1, (time - stateAt)));
      banner('The line snapped!', '#ffb4a8');
    } else {
      g.strokeStyle = 'rgba(240,240,240,0.9)'; g.lineWidth = 1.2;
      g.beginPath(); g.moveTo(tipX, tipY); g.lineTo(HOOK_X, hookY - HOOK_R); g.stroke();
      drawHook(HOOK_X, hookY, 1);
      if (state === 'reel') banner('Treasure!', '#ffe08a');
    }
  }

  function banner(text, color) {
    g.save();
    g.font = '900 30px Inter, system-ui, sans-serif';
    g.textAlign = 'center';
    g.lineWidth = 5; g.strokeStyle = 'rgba(5, 25, 40, 0.8)';
    g.strokeText(text, W / 2, H / 2);
    g.fillStyle = color;
    g.fillText(text, W / 2, H / 2);
    g.restore();
  }

  function drawHook(x, y, alpha) {
    g.save();
    g.globalAlpha = Math.max(0, alpha);
    g.strokeStyle = '#d8dde2'; g.lineWidth = 2.2; g.lineCap = 'round';
    g.beginPath(); g.moveTo(x, y - HOOK_R); g.lineTo(x, y + 3); g.arc(x - 4, y + 3, 4, 0, Math.PI * 0.95); g.stroke();
    g.fillStyle = '#e8473c';   // a little float above it
    g.beginPath(); g.arc(x, y - 14, 3.2, 0, Math.PI * 2); g.fill();
    g.restore();
  }

  function drawChest(x, y, open) {
    g.save();
    g.translate(x, y);
    g.fillStyle = '#7a4a22'; g.fillRect(-20, -14, 40, 22);
    g.fillStyle = '#9c6332'; g.beginPath(); g.moveTo(-20, -14); g.quadraticCurveTo(0, -30, 20, -14); g.closePath(); g.fill();
    g.strokeStyle = '#d9a640'; g.lineWidth = 2.5;
    g.strokeRect(-20, -14, 40, 22);
    g.beginPath(); g.moveTo(-8, -24); g.lineTo(-8, 8); g.moveTo(8, -24); g.lineTo(8, 8); g.stroke();
    g.fillStyle = '#f2c94c'; g.fillRect(-3, -9, 6, 6);
    if (open) {   // glints
      g.fillStyle = 'rgba(255, 240, 160, 0.9)';
      for (let k = 0; k < 3; k++) { g.beginPath(); g.arc(-12 + k * 12, -28 - Math.sin(time * 8 + k) * 3, 2, 0, Math.PI * 2); g.fill(); }
    }
    g.restore();
    if (!open) {   // half buried: sand over the bottom
      g.fillStyle = '#c9b27a';
      g.beginPath(); g.ellipse(x, y + 4, 30, 9, 0, 0, Math.PI * 2); g.fill();
    }
  }

  function drawBoat() {
    const bob = Math.sin(time * 2) * 2;
    g.save();
    g.translate(W / 2 - 30, SURFACE - 4 + bob);
    g.fillStyle = '#8b5a2e';
    g.beginPath(); g.moveTo(-36, -10); g.lineTo(40, -10); g.quadraticCurveTo(34, 8, 22, 8); g.lineTo(-26, 8); g.quadraticCurveTo(-34, 4, -36, -10); g.fill();
    g.fillStyle = '#a8713c'; g.fillRect(-36, -12, 76, 4);
    // the fisherman and the rod
    g.fillStyle = '#4a90d9'; g.fillRect(-4, -28, 10, 16);
    g.fillStyle = '#f1c9a5'; g.beginPath(); g.arc(1, -33, 5, 0, Math.PI * 2); g.fill();
    g.fillStyle = '#e8c04a'; g.beginPath(); g.ellipse(1, -37, 8, 2.5, 0, 0, Math.PI * 2); g.fill();
    g.strokeStyle = '#5a3a22'; g.lineWidth = 2;
    g.beginPath(); g.moveTo(4, -22); g.lineTo(30, -26); g.stroke();
    g.restore();
  }

  function drawCreature(type, x, y, dir, phase, flash) {
    g.save();
    g.translate(x, y);
    g.scale(dir, 1);   // face the way it's going
    if (flash) g.globalAlpha = 0.5;
    const t = time;
    if (type === 'jelly') {
      g.fillStyle = 'rgba(255, 140, 200, 0.7)';
      const pulse = 1 + Math.sin(t * 3 + phase) * 0.08;
      g.beginPath(); g.ellipse(0, -4, 15 * pulse, 12 / pulse, 0, Math.PI, 0); g.closePath(); g.fill();
      g.strokeStyle = 'rgba(255, 170, 220, 0.8)'; g.lineWidth = 1.5;
      for (let k = -2; k <= 2; k++) {
        g.beginPath(); g.moveTo(k * 5, -4);
        g.quadraticCurveTo(k * 5 + Math.sin(t * 4 + k + phase) * 4, 6, k * 5, 16);
        g.stroke();
      }
    } else if (type === 'squid') {
      // head first; tentacles trailing behind
      g.fillStyle = '#d65a7a';
      g.beginPath(); g.ellipse(6, 0, 15, 8, 0, 0, Math.PI * 2); g.fill();
      g.beginPath(); g.moveTo(20, 0); g.lineTo(12, -8); g.lineTo(12, 8); g.closePath(); g.fill();
      g.strokeStyle = '#c24868'; g.lineWidth = 2;
      for (let k = -2; k <= 2; k++) {
        g.beginPath(); g.moveTo(-8, k * 2.5);
        g.quadraticCurveTo(-16, k * 4 + Math.sin(t * 6 + k) * 3, -24, k * 4.5);
        g.stroke();
      }
      g.fillStyle = '#fff'; g.beginPath(); g.arc(0, -3, 2.5, 0, Math.PI * 2); g.fill();
      g.fillStyle = '#222'; g.beginPath(); g.arc(0.6, -3, 1.2, 0, Math.PI * 2); g.fill();
    } else if (type === 'ray') {
      const flap = 1 + Math.sin(t * 4 + phase) * 0.25;
      g.fillStyle = '#6f8fa8';
      g.beginPath(); g.moveTo(22, 0); g.quadraticCurveTo(0, -16 * flap, -14, 0); g.quadraticCurveTo(0, 16 * flap, 22, 0); g.fill();
      g.strokeStyle = '#4f6f88'; g.lineWidth = 2;
      g.beginPath(); g.moveTo(-14, 0); g.quadraticCurveTo(-26, Math.sin(t * 3) * 4, -36, 2); g.stroke();
      g.fillStyle = 'rgba(255,255,255,0.25)';
      g.beginPath(); g.ellipse(6, 0, 7, 4, 0, 0, Math.PI * 2); g.fill();
    } else if (type === 'shark') {
      g.fillStyle = '#8a99a6';
      g.beginPath(); g.ellipse(4, 0, 34, 11, 0, 0, Math.PI * 2); g.fill();
      g.beginPath(); g.moveTo(2, -9); g.lineTo(-8, -24); g.lineTo(-14, -8); g.closePath(); g.fill();   // fin
      const sw = Math.sin(t * 7 + phase) * 4;
      g.beginPath(); g.moveTo(-26, 0); g.lineTo(-42, -12 + sw); g.lineTo(-36, 0); g.lineTo(-42, 12 + sw); g.closePath(); g.fill();   // tail
      g.fillStyle = '#e8eef2';
      g.beginPath(); g.ellipse(8, 4, 24, 5, 0, 0, Math.PI); g.fill();
      g.fillStyle = '#1d2a33'; g.beginPath(); g.arc(26, -3, 1.8, 0, Math.PI * 2); g.fill();
      g.strokeStyle = 'rgba(30,40,50,0.4)'; g.lineWidth = 1;
      for (let k = 0; k < 3; k++) { g.beginPath(); g.moveTo(16 - k * 3, -4); g.lineTo(14 - k * 3, 3); g.stroke(); }
    } else if (type === 'whale') {
      g.fillStyle = '#3d5a80';
      g.beginPath(); g.ellipse(10, 0, 62, 24, 0, 0, Math.PI * 2); g.fill();
      const sw = Math.sin(t * 2 + phase) * 6;
      g.beginPath(); g.moveTo(-48, 0); g.quadraticCurveTo(-66, -4, -76, -16 + sw); g.lineTo(-68, 0); g.lineTo(-76, 16 + sw); g.quadraticCurveTo(-66, 4, -48, 0); g.fill();
      g.fillStyle = '#9fb6cf';
      g.beginPath(); g.ellipse(18, 10, 46, 10, 0, 0, Math.PI); g.fill();
      g.strokeStyle = 'rgba(40, 60, 90, 0.5)'; g.lineWidth = 1.2;
      for (let k = 0; k < 5; k++) { g.beginPath(); g.moveTo(-10 + k * 12, 12); g.lineTo(-6 + k * 12, 20); g.stroke(); }
      g.fillStyle = '#2b4362'; g.beginPath(); g.ellipse(14, 12, 12, 4, 0.5, 0, Math.PI * 2); g.fill();   // flipper
      g.fillStyle = '#111'; g.beginPath(); g.arc(50, 2, 2.4, 0, Math.PI * 2); g.fill();
    }
    g.restore();
  }

  draw();
  // (lanes and posOf are for testing)
  return { step, stop: () => finish(false), get state() { return state; }, get hookY() { return hookY; }, lanes, posOf };
}
