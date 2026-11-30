// ============================================================
// Barnaqule (Step 13): a sea everyone online sails together
//
// The tab shows the high scores and an "Enter the Sea" button. In the sea you
// are a ship seen from above; the camera follows you around a large ocean
// with islands, walled in by fog. Collect the Barnaqules floating on the
// water: every 5 raises your ship one level (7 levels, pictures in
// game/ships/). Each voyage starts again at level 1.
//
// Other players: Firebase Realtime Database (free, and made for fast
// updates like ship positions). Firestore would use up its free daily
// writes in minutes. If the Realtime Database can't be reached you can
// still sail, alone.
//   sea/players/{uid}   { name, x, y, a, lvl, t }   where each ship is now
//   sea/taken/{slot}    { g, uid }                  who got each Barnaqule
//   sea/best/{uid}      { name, best, lvl }         high scores
// Its security rules are in database.rules.json.
//
// Everyone sees the same islands and the same Barnaqules: they come from the
// same seeded random numbers and the shared server clock.
// ============================================================
import { esc } from './util.js';
import { firebaseConfig, FIREBASE_VERSION } from './firebase-config.js';

const ICON_SEA = '<path d="M3 17c2 0 2-1.5 4.5-1.5S10 17 12 17s2-1.5 4.5-1.5S19 17 21 17"/><path d="M6 13l6-9 6 9z"/><path d="M12 4v9"/>';

// ---------- The world ----------
const WORLD = 6000;              // the sea is WORLD x WORLD
const EDGE = 260;                // the border: a strict square this far inside the world's edge
const FOG = 420;                 // the fog starts this far inside the border and thickens to it
const ISLANDS = 16;
const SEED = 405;                // change to get a different map
const SLOTS = 110;               // Barnaqules floating at once (at most)
const LIFETIME = 60000;          // each one drifts off after a minute, and a new one appears
const PER_LEVEL = 5;             // Barnaqules per level
const MAX_LEVEL = 7;
// Ship sizes by level. SHIP_SCALE: screen pixels per picture unit (sets the
// width). The pictures (game/ships/) are 460 units wide and VIEW_H tall; the
// hull is HULL long, so levels 4-7 are longer ships, not just bigger ones.
const SHIP_SCALE = [0, 0.193, 0.233, 0.28, 0.31, 0.33, 0.35, 0.37];
const VIEW_H = [0, 580, 580, 580, 580, 680, 800, 640];
const HULL = [0, 300, 300, 300, 400, 460, 480, 440];
const hullLength = (lvl) => HULL[lvl] * SHIP_SCALE[lvl];   // px
const beam = (lvl) => 180 * SHIP_SCALE[lvl];                // px, roughly the hull's width
const SEND_EVERY = 120;          // ms between position updates
const STALE = 12000;             // a ship that hasn't updated in this long is gone

// ---------- Seeded random numbers (the same for everyone) ----------
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const hash = (...n) => n.reduce((h, v) => Math.imul(h ^ (v | 0), 2654435761) >>> 0, 2166136261);

function makeIslands() {
  const r = rng(SEED);
  const list = [];
  let tries = 0;
  while (list.length < ISLANDS && tries++ < 500) {
    const radius = 90 + r() * 190;
    const x = EDGE + FOG + radius + r() * (WORLD - 2 * (EDGE + FOG + radius));
    const y = EDGE + FOG + radius + r() * (WORLD - 2 * (EDGE + FOG + radius));
    // keep apart, and keep the middle (where ships start) clear
    if (list.some((i) => Math.hypot(i.x - x, i.y - y) < i.radius + radius + 260)) continue;
    if (Math.hypot(x - WORLD / 2, y - WORLD / 2) < radius + 320) continue;
    // the outline: big lumps plus small bumps, and some islands stretched long
    const bumps = [];
    const lumpA = r() * 6.28, lumpB = r() * 6.28;
    const lumpSize = 0.12 + r() * 0.2;
    for (let k = 0; k < 28; k++) {
      const ang = (k / 28) * Math.PI * 2;
      bumps.push(Math.max(0.42, 0.86 + lumpSize * Math.sin(ang * 2 + lumpA) + 0.1 * Math.sin(ang * 3 + lumpB) + (r() - 0.5) * 0.22));
    }
    const stretch = r() * 0.45;            // 0 = round, 0.45 = long and thin
    const turn = r() * Math.PI;
    const palms = [];
    for (let k = 0; k < Math.round(radius / 45); k++) {
      const ang = r() * Math.PI * 2;
      const d = r() * radius * 0.35;
      palms.push({ x: Math.cos(ang) * d, y: Math.sin(ang) * d, s: 0.8 + r() * 0.5, rot: r() * Math.PI });
    }
    const rocks = [];
    for (let k = 0; k < 3; k++) {
      const ang = r() * Math.PI * 2;
      rocks.push({ ang, s: 6 + r() * 8 });
    }
    list.push({ x, y, radius, bumps, palms, rocks, stretch, turn });
  }
  return list;
}
const ISLAND_LIST = makeIslands();

function islandRadiusAt(island, angle) {
  // smooth outline from the bumps
  const n = island.bumps.length;
  const f = ((angle / (Math.PI * 2)) % 1 + 1) % 1 * n;
  const i = Math.floor(f);
  const t = f - i;
  const a = island.bumps[i % n];
  const b = island.bumps[(i + 1) % n];
  const along = Math.cos(2 * (angle - island.turn));   // 1 along the island's long way, -1 across
  return island.radius * (a + (b - a) * (0.5 - Math.cos(t * Math.PI) / 2)) * (1 + island.stretch * along * 0.6);
}
function onIsland(x, y, pad = 0) {
  return ISLAND_LIST.some((i) => {
    const d = Math.hypot(x - i.x, y - i.y);
    return d < islandRadiusAt(i, Math.atan2(y - i.y, x - i.x)) + pad;
  });
}

// Where Barnaqule "slot" is during generation g (the same for everyone)
function barnaquleAt(slot, g) {
  for (let tryN = 0; tryN < 8; tryN++) {
    const r = rng(hash(SEED, slot, g, tryN));
    const x = EDGE + 200 + r() * (WORLD - 2 * (EDGE + 200));
    const y = EDGE + 200 + r() * (WORLD - 2 * (EDGE + 200));
    if (!onIsland(x, y, 60)) return { x, y, spin: r() * Math.PI * 2, kind: Math.floor(r() * 3) };
  }
  return null;
}
function generationOf(slot, now) {
  return Math.floor((now + (slot * LIFETIME) / SLOTS) / LIFETIME);
}

// ---------- Ship pictures ----------
const shipImages = [];
function loadShipImages() {
  for (let lvl = 1; lvl <= MAX_LEVEL; lvl++) {
    if (shipImages[lvl]) continue;
    const img = new Image();
    img.src = `game/ships/ship${lvl}.svg`;
    shipImages[lvl] = img;
  }
}
const levelFor = (count) => Math.min(MAX_LEVEL, 1 + Math.floor(count / PER_LEVEL));

// ---------- Realtime Database ----------
let rtdbPromise = null;
function connectSea(ctx) {
  if (!rtdbPromise) {
    rtdbPromise = (async () => {
      const api = await import(`https://www.gstatic.com/firebasejs/${FIREBASE_VERSION}/firebase-database.js`);
      // The database address: from firebase-config.js if it's there, otherwise
      // the usual address Firebase gives a project's first Realtime Database.
      const url = firebaseConfig.databaseURL || `https://${firebaseConfig.projectId}-default-rtdb.firebaseio.com`;
      const db = api.getDatabase(ctx.fb.app, url);
      return { api, db };
    })().catch((e) => { rtdbPromise = null; throw e; });
  }
  return rtdbPromise;
}

// Watches the high scores; calls back with a sorted list (or null if unreachable)
function watchScores(ctx, callback) {
  let stop = () => {};
  let alive = true;
  connectSea(ctx).then(({ api, db }) => {
    if (!alive) return;
    stop = api.onValue(api.ref(db, 'sea/best'), (snap) => {
      const all = Object.entries(snap.val() || {}).map(([uid, v]) => ({ uid, name: v.name, best: v.best || 0, lvl: v.lvl || 1 }));
      callback(all.sort((a, b) => b.best - a.best));
    }, () => callback(null));
  }).catch(() => callback(null));
  return () => { alive = false; stop(); };
}

// ============================================================
// The tab: high scores + Enter the Sea
// ============================================================
function mountLobby(el, ctx, enter) {
  const localBest = Number(localStorage.getItem(`barque.seaBest.${ctx.profile.uid}`) || 0);
  el.innerHTML = `
    <div class="sea-banner">
      <div class="sea-banner-waves"></div>
      <h2 class="sea-title">Barnaqule</h2>
      <p>Sail the sea with everyone online. Collect Barnaqules to grow your ship.</p>
    </div>
    <div class="sea-lobby">
      <section class="sea-scores">
        <h3>High Scores</h3>
        <p class="sea-my-best" id="seaMyBest">Your best: <strong>${localBest}</strong> Barnaqules</p>
        <ol class="sea-board" id="seaBoard"><li class="sea-board-empty">Loading…</li></ol>
      </section>
      <section class="sea-enter">
        <img src="game/ships/ship1.svg" alt="" class="sea-enter-ship">
        <button class="sea-enter-btn" id="seaEnter">Enter the Sea</button>
        <p class="sea-online" id="seaOnline"></p>
        <div class="sea-help">
          <p><strong>W</strong> / <strong>↑</strong> sail · <strong>A D</strong> / <strong>← →</strong> turn · <strong>S</strong> / <strong>↓</strong> slow down</p>
          <p>or hold the mouse button to sail toward the pointer.</p>
          <p>Every ${PER_LEVEL} Barnaqules: a bigger ship (${MAX_LEVEL} levels).</p>
        </div>
      </section>
    </div>
    <div class="sea-levels">${[1, 2, 3, 4, 5, 6, 7].map((l) => `<figure><img src="game/ships/ship${l}.svg" alt="Level ${l} ship"><figcaption>Level ${l}</figcaption></figure>`).join('')}</div>`;

  el.querySelector('#seaEnter').addEventListener('click', enter);
  const board = el.querySelector('#seaBoard');
  const stopScores = watchScores(ctx, (list) => {
    if (!list) {
      board.innerHTML = '<li class="sea-board-empty">High scores need the Realtime Database (see SETUP.md, Part O). You can still sail alone.</li>';
      return;
    }
    const mine = list.find((s) => s.uid === ctx.profile.uid);
    const best = Math.max(localBest, mine ? mine.best : 0);
    el.querySelector('#seaMyBest').innerHTML = `Your best: <strong>${best}</strong> Barnaqule${best === 1 ? '' : 's'}${best ? ` (level ${levelFor(best)})` : ''}`;
    board.innerHTML = list.length
      ? list.slice(0, 10).map((s, i) => `<li class="${s.uid === ctx.profile.uid ? 'me' : ''}"><span class="sea-rank">${i + 1}</span><span class="sea-name">${esc(s.name)}</span><span class="sea-score">${s.best}</span></li>`).join('')
      : '<li class="sea-board-empty">No scores yet. Be the first!</li>';
  });

  // how many are sailing right now
  let stopOnline = () => {};
  connectSea(ctx).then(({ api, db }) => {
    stopOnline = api.onValue(api.ref(db, 'sea/players'), (snap) => {
      const n = Object.keys(snap.val() || {}).length;
      const online = el.querySelector('#seaOnline');
      if (online) online.textContent = n ? `${n} sailing now` : 'Nobody is sailing right now.';
    }, () => {});
  }).catch(() => {});

  return () => { stopScores(); stopOnline(); };
}

// ============================================================
// The game
// ============================================================
function mountGame(el, ctx, leave) {
  loadShipImages();
  document.body.classList.add('sea-mode');
  el.innerHTML = `
    <div class="sea-game" id="seaGame">
      <canvas id="seaCanvas"></canvas>
      <button class="sea-leave" id="seaLeave">← Leave the Sea</button>
      <div class="sea-hud" id="seaHud">
        <div class="sea-hud-row"><span class="sea-hud-icon barnaqule-icon"></span><span class="sea-hud-label">Barnaqules</span><strong id="hudCount">0</strong></div>
        <div class="sea-hud-row"><span class="sea-hud-label">Ship Level</span><strong id="hudLevel">1</strong><span class="sea-hud-max">/ ${MAX_LEVEL}</span></div>
        <div class="sea-hud-bar"><span id="hudBar"></span></div>
      </div>
      <div class="sea-status" id="seaStatus">Connecting…</div>
      <canvas class="sea-minimap" id="seaMini" width="150" height="150"></canvas>
      <div class="sea-levelup" id="seaLevelUp"></div>
    </div>`;

  const canvas = el.querySelector('#seaCanvas');
  const g = canvas.getContext('2d');
  const mini = el.querySelector('#seaMini');
  const mg = mini.getContext('2d');
  const status = el.querySelector('#seaStatus');
  const box = el.querySelector('#seaGame');

  // ----- state -----
  const me = { x: WORLD / 2, y: WORLD / 2, a: -Math.PI / 2, speed: 0, count: 0, lvl: 1 };
  {
    // start somewhere open near the middle
    const r = rng(Date.now());
    for (let k = 0; k < 40; k++) {
      const x = WORLD / 2 + (r() - 0.5) * 900;
      const y = WORLD / 2 + (r() - 0.5) * 900;
      if (!onIsland(x, y, 120)) { me.x = x; me.y = y; break; }
    }
  }
  const others = new Map();   // uid -> { name, x, y, a, lvl, tx, ty, ta, seen }
  let taken = {};              // slot -> { g, uid }
  const claiming = new Set();  // "slot:g" we're trying to collect
  const popped = [];           // little "+1" animations
  let serverOffset = 0;
  let net = null;              // { api, db, myRef } once connected
  let solo = false;
  let connected = false;
  let lastSent = 0;
  let best = Number(localStorage.getItem(`barque.seaBest.${ctx.profile.uid}`) || 0);
  let running = true;
  const keys = new Set();
  let pointer = null;          // { x, y } on screen while the mouse is held
  const stops = [];
  const now = () => Date.now() + serverOffset;

  // ----- size -----
  function fit() {
    const ratio = window.devicePixelRatio || 1;
    const w = box.clientWidth;
    const h = box.clientHeight;
    canvas.width = Math.round(w * ratio);
    canvas.height = Math.round(h * ratio);
    canvas.style.width = `${w}px`;
    canvas.style.height = `${h}px`;
    g.setTransform(ratio, 0, 0, ratio, 0, 0);
  }
  fit();
  const resize = new ResizeObserver(fit);
  resize.observe(box);

  // ----- controls -----
  const GAME_KEYS = ['w', 'a', 's', 'd', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright'];
  const keyDown = (e) => {
    const k = e.key.toLowerCase();
    if (e.target.closest && e.target.closest('input, textarea')) return;
    if (GAME_KEYS.includes(k)) { keys.add(k); e.preventDefault(); }
  };
  const keyUp = (e) => keys.delete(e.key.toLowerCase());
  const blur = () => { keys.clear(); pointer = null; };
  window.addEventListener('keydown', keyDown);
  window.addEventListener('keyup', keyUp);
  window.addEventListener('blur', blur);
  const pointAt = (e) => { const r = canvas.getBoundingClientRect(); pointer = { x: e.clientX - r.left, y: e.clientY - r.top }; };
  canvas.addEventListener('pointerdown', (e) => { pointAt(e); canvas.setPointerCapture(e.pointerId); });
  canvas.addEventListener('pointermove', (e) => { if (pointer) pointAt(e); });
  canvas.addEventListener('pointerup', () => { pointer = null; });
  canvas.addEventListener('pointercancel', () => { pointer = null; });
  el.querySelector('#seaLeave').addEventListener('click', leave);

  // ----- connecting to the others -----
  connectSea(ctx).then(({ api, db }) => {
    if (!running) return;
    const myRef = api.ref(db, `sea/players/${ctx.profile.uid}`);
    net = { api, db, myRef };
    stops.push(api.onValue(api.ref(db, '.info/serverTimeOffset'), (s) => { serverOffset = s.val() || 0; }));
    // Are we really connected? (If the database doesn't exist, or the Wi-Fi
    // blocks it, this stays false and the game says you're sailing alone.)
    stops.push(api.onValue(api.ref(db, '.info/connected'), (s) => {
      const was = connected;
      connected = Boolean(s.val());
      if (connected && !was) { sendPosition(true); sendBest(); }
      showStatus();
    }));
    setTimeout(() => { if (!connected) showStatus(); }, 6000);
    // When this tab closes or loses its connection, take the ship off the sea
    api.onDisconnect(myRef).remove();
    sendPosition(true);
    stops.push(api.onValue(api.ref(db, 'sea/players'), (snap) => {
      const all = snap.val() || {};
      const t = now();
      for (const [uid, p] of Object.entries(all)) {
        if (uid === ctx.profile.uid || !p || typeof p.x !== 'number') continue;
        if (p.t && t - p.t > STALE) continue;
        const o = others.get(uid);
        if (o) {
          if (o.tx !== p.x || o.ty !== p.y) o.movedAt = performance.now();
          Object.assign(o, { name: p.name, tx: p.x, ty: p.y, ta: p.a, lvl: p.lvl || 1, seen: performance.now() });
        }
        else others.set(uid, { name: p.name, x: p.x, y: p.y, a: p.a, tx: p.x, ty: p.y, ta: p.a, lvl: p.lvl || 1, seen: performance.now() });
      }
      for (const uid of [...others.keys()]) if (!all[uid]) others.delete(uid);
      showStatus();
    }, () => goSolo()));
    stops.push(api.onValue(api.ref(db, 'sea/taken'), (snap) => { taken = snap.val() || {}; }, () => {}));
    showStatus();
  }).catch(goSolo);

  function goSolo() {
    if (solo) return;
    solo = true;
    net = null;
    status.textContent = "Sailing alone: other players can't be reached right now.";
    status.classList.add('solo');
  }
  function showStatus() {
    if (solo) return;
    if (!connected) {
      status.textContent = "Sailing alone: can't reach the other ships right now.";
      status.classList.add('solo');
      return;
    }
    status.classList.remove('solo');
    const n = others.size;
    status.textContent = n ? `${n} other ship${n === 1 ? '' : 's'} at sea` : 'No other ships at sea right now';
  }

  function sendPosition(force) {
    if (!net) return;
    const t = performance.now();
    if (!force && t - lastSent < SEND_EVERY) return;
    lastSent = t;
    net.api.set(net.myRef, {
      name: ctx.profile.username,
      x: Math.round(me.x),
      y: Math.round(me.y),
      a: Math.round(me.a * 100) / 100,
      lvl: me.lvl,
      t: net.api.serverTimestamp(),
    }).catch(() => {});
  }

  // ----- collecting -----
  function collect(slot, gen) {
    const key = `${slot}:${gen}`;
    if (claiming.has(key)) return;
    claiming.add(key);
    const award = () => {
      me.count += 1;
      const lvl = levelFor(me.count);
      popped.push({ x: me.x, y: me.y - 20, born: performance.now() });
      if (lvl !== me.lvl) {
        me.lvl = lvl;
        const banner = el.querySelector('#seaLevelUp');
        banner.textContent = `Level ${lvl}!`;
        banner.classList.remove('show');
        void banner.offsetWidth;
        banner.classList.add('show');
        sendPosition(true);
      }
      updateHud();
      saveBest();
    };
    // Count it straight away, then tell everyone else it's gone. (Waiting for
    // the database to answer first meant nothing counted when it was slow.)
    taken[slot] = { g: gen, uid: ctx.profile.uid };
    award();
    if (net) {
      net.api.set(net.api.ref(net.db, `sea/taken/${slot}`), { g: gen, uid: ctx.profile.uid }).catch(() => {});
    }
  }

  let savedBest = 0;   // the best already sent to the database this voyage
  function saveBest() {
    if (me.count <= best) return;
    best = me.count;
    try { localStorage.setItem(`barque.seaBest.${ctx.profile.uid}`, String(best)); } catch (e) { /* ignore */ }
    sendBest();
  }
  function sendBest() {
    if (!net || best <= savedBest) return;
    const value = best;
    // the rules only accept a score that isn't lower than the one saved
    net.api.set(net.api.ref(net.db, `sea/best/${ctx.profile.uid}`), { name: ctx.profile.username, best: value, lvl: levelFor(value) })
      .then(() => { savedBest = Math.max(savedBest, value); })
      .catch(() => {});
  }

  function updateHud() {
    el.querySelector('#hudCount').textContent = me.count;
    el.querySelector('#hudLevel').textContent = me.lvl;
    const into = me.lvl >= MAX_LEVEL ? PER_LEVEL : me.count % PER_LEVEL;
    el.querySelector('#hudBar').style.width = `${(into / PER_LEVEL) * 100}%`;
    el.querySelector('#hudBar').parentElement.title = me.lvl >= MAX_LEVEL ? 'Top level!' : `${PER_LEVEL - into} more to level ${me.lvl + 1}`;
  }
  updateHud();

  // ----- moving -----
  function step(dt) {
    const length = hullLength(me.lvl);
    const maxSpeed = 170 + me.lvl * 14;
    const turnRate = 2.3 - me.lvl * 0.1;
    let turn = 0;
    let throttle = 0;
    if (keys.has('a') || keys.has('arrowleft')) turn -= 1;
    if (keys.has('d') || keys.has('arrowright')) turn += 1;
    if (keys.has('w') || keys.has('arrowup')) throttle = 1;
    if (keys.has('s') || keys.has('arrowdown')) throttle = -1;
    if (pointer) {
      // steer toward the pointer (the ship is in the middle of the screen)
      const w = box.clientWidth;
      const h = box.clientHeight;
      const want = Math.atan2(pointer.y - h / 2, pointer.x - w / 2);
      let diff = want - me.a;
      diff = Math.atan2(Math.sin(diff), Math.cos(diff));
      turn = Math.max(-1, Math.min(1, diff * 2.5));
      const far = Math.hypot(pointer.x - w / 2, pointer.y - h / 2);
      throttle = far > length * 0.6 ? 1 : 0;
    }
    me.a += turn * turnRate * dt * (0.45 + 0.55 * Math.min(1, me.speed / maxSpeed + 0.3));
    if (throttle > 0) me.speed = Math.min(maxSpeed, me.speed + 220 * dt);
    else if (throttle < 0) me.speed = Math.max(0, me.speed - 320 * dt);
    else me.speed = Math.max(0, me.speed - 90 * dt);

    let nx = me.x + Math.cos(me.a) * me.speed * dt;
    let ny = me.y + Math.sin(me.a) * me.speed * dt;
    // islands: slide around them
    const r = beam(me.lvl) * 0.55 + length * 0.12;
    for (const isl of ISLAND_LIST) {
      const ang = Math.atan2(ny - isl.y, nx - isl.x);
      const limit = islandRadiusAt(isl, ang) + r;
      const d = Math.hypot(nx - isl.x, ny - isl.y);
      if (d < limit) {
        nx = isl.x + Math.cos(ang) * limit;
        ny = isl.y + Math.sin(ang) * limit;
        me.speed *= 0.92;
      }
    }
    // the fog: you can't sail out
    nx = Math.max(EDGE, Math.min(WORLD - EDGE, nx));
    ny = Math.max(EDGE, Math.min(WORLD - EDGE, ny));
    if (nx === EDGE || ny === EDGE || nx === WORLD - EDGE || ny === WORLD - EDGE) me.speed *= 0.95;
    me.x = nx;
    me.y = ny;

    // Barnaqules within reach
    const t = now();
    const reach = length * 0.4 + 16;
    for (let slot = 0; slot < SLOTS; slot++) {
      const gen = generationOf(slot, t);
      if (taken[slot] && taken[slot].g >= gen) continue;
      const b = barnaquleAt(slot, gen);
      if (b && Math.abs(b.x - me.x) < reach && Math.abs(b.y - me.y) < reach && Math.hypot(b.x - me.x, b.y - me.y) < reach) collect(slot, gen);
    }

    // other ships glide smoothly to their latest positions
    const k = Math.min(1, dt * 8);
    for (const [uid, o] of others) {
      o.x += (o.tx - o.x) * k;
      o.y += (o.ty - o.y) * k;
      let da = o.ta - o.a;
      da = Math.atan2(Math.sin(da), Math.cos(da));
      o.a += da * k;
      if (performance.now() - o.seen > STALE) others.delete(uid);
    }

    sendPosition(false);
  }

  // ----- drawing -----
  function drawWater(cam, w, h, time) {
    const grad = g.createLinearGradient(0, 0, 0, h);
    grad.addColorStop(0, '#1f6f99');
    grad.addColorStop(1, '#17597f');
    g.fillStyle = grad;
    g.fillRect(0, 0, w, h);
    // little wave marks on a grid (the same places for everyone)
    const cell = 110;
    const x0 = Math.floor((cam.x - w / 2) / cell) - 1;
    const y0 = Math.floor((cam.y - h / 2) / cell) - 1;
    g.strokeStyle = 'rgba(255,255,255,0.16)';
    g.lineWidth = 2;
    g.lineCap = 'round';
    for (let i = x0; i < x0 + w / cell + 3; i++) {
      for (let j = y0; j < y0 + h / cell + 3; j++) {
        const r = rng(hash(i, j, 7));
        const wx = i * cell + r() * cell;
        const wy = j * cell + r() * cell + Math.sin(time / 900 + r() * 6) * 4;
        const sx = wx - cam.x + w / 2;
        const sy = wy - cam.y + h / 2;
        const s = 8 + r() * 9;
        g.beginPath();
        g.moveTo(sx - s, sy);
        g.quadraticCurveTo(sx - s / 2, sy - s / 2.4, sx, sy);
        g.quadraticCurveTo(sx + s / 2, sy + s / 2.4, sx + s, sy);
        g.stroke();
      }
    }
  }

  function islandPath(isl, cx, cy, grow, factor = 1) {
    g.beginPath();
    for (let k = 0; k <= 64; k++) {
      const ang = (k / 64) * Math.PI * 2;
      const rr = islandRadiusAt(isl, ang) * factor + grow;
      const px = cx + Math.cos(ang) * rr;
      const py = cy + Math.sin(ang) * rr;
      if (k === 0) g.moveTo(px, py); else g.lineTo(px, py);
    }
    g.closePath();
  }

  function drawIslands(cam, w, h, time) {
    for (const isl of ISLAND_LIST) {
      const cx = isl.x - cam.x + w / 2;
      const cy = isl.y - cam.y + h / 2;
      if (cx < -isl.radius * 1.6 || cy < -isl.radius * 1.6 || cx > w + isl.radius * 1.6 || cy > h + isl.radius * 1.6) continue;
      // shallow water, surf, sand, grass
      islandPath(isl, cx, cy, 46 + Math.sin(time / 1100) * 3);
      g.fillStyle = 'rgba(120, 214, 220, 0.35)';
      g.fill();
      islandPath(isl, cx, cy, 10);
      g.fillStyle = 'rgba(255,255,255,0.55)';
      g.fill();
      islandPath(isl, cx, cy, 0);
      g.fillStyle = '#e6cf94';
      g.fill();
      islandPath(isl, cx, cy, 0, 0.76);
      g.fillStyle = '#6fa24a';
      g.fill();
      islandPath(isl, cx, cy, 0, 0.5);
      g.fillStyle = '#5a8c3a';
      g.fill();
      for (const rock of isl.rocks) {
        g.fillStyle = '#8b8378';
        g.beginPath();
        const rd = islandRadiusAt(isl, rock.ang) * 0.72;
        g.arc(cx + Math.cos(rock.ang) * rd, cy + Math.sin(rock.ang) * rd, rock.s, 0, Math.PI * 2);
        g.fill();
      }
      for (const p of isl.palms) {
        // pull each palm in so it stays on land, whatever the island's shape
        const ang = Math.atan2(p.y, p.x);
        const keep = Math.min(1, (islandRadiusAt(isl, ang) * 0.6) / Math.max(1, Math.hypot(p.x, p.y)));
        drawPalm(cx + p.x * keep, cy + p.y * keep, p.s, p.rot);
      }
    }
  }

  function drawPalm(x, y, s, rot) {
    g.save();
    g.translate(x, y);
    g.rotate(rot);
    g.fillStyle = 'rgba(0,0,0,0.18)';
    g.beginPath();
    g.ellipse(6 * s, 6 * s, 20 * s, 20 * s, 0, 0, Math.PI * 2);
    g.fill();
    for (let k = 0; k < 6; k++) {
      g.rotate(Math.PI / 3);
      g.fillStyle = k % 2 ? '#2f7a32' : '#3d8f3a';
      g.beginPath();
      g.ellipse(11 * s, 0, 13 * s, 4.5 * s, 0, 0, Math.PI * 2);
      g.fill();
    }
    g.fillStyle = '#7a5230';
    g.beginPath();
    g.arc(0, 0, 4 * s, 0, Math.PI * 2);
    g.fill();
    g.restore();
  }

  function drawBarnaqule(x, y, spin, kind, time) {
    const bob = Math.sin(time / 500 + spin * 3) * 2;
    g.save();
    g.translate(x, y + bob);
    g.rotate(spin + Math.sin(time / 1300 + spin) * 0.15);
    // ripple
    g.strokeStyle = 'rgba(255,255,255,0.35)';
    g.lineWidth = 2;
    g.beginPath();
    g.ellipse(0, 0, 26 + Math.sin(time / 400 + spin) * 2, 15, 0, 0, Math.PI * 2);
    g.stroke();
    // driftwood
    g.fillStyle = '#7b5634';
    g.strokeStyle = '#4c321b';
    g.lineWidth = 2;
    g.beginPath();
    g.ellipse(0, 0, 21, 8, 0, 0, Math.PI * 2);
    g.fill();
    g.stroke();
    // barnacles: little cones with a dark opening
    const spots = kind === 0 ? [[-9, -1, 6], [2, 1, 7], [12, -2, 5]] : kind === 1 ? [[-11, 0, 5], [-2, -2, 6], [8, 1, 7], [16, -1, 4]] : [[-6, 0, 7], [7, -1, 7]];
    for (const [bx, by, r] of spots) {
      const grad = g.createRadialGradient(bx - r * 0.3, by - r * 0.3, 1, bx, by, r);
      grad.addColorStop(0, '#f3efe6');
      grad.addColorStop(1, '#a49d90');
      g.fillStyle = grad;
      g.strokeStyle = '#6c665c';
      g.lineWidth = 1.5;
      g.beginPath();
      g.arc(bx, by, r, 0, Math.PI * 2);
      g.fill();
      g.stroke();
      g.fillStyle = '#3a3530';
      g.beginPath();
      g.ellipse(bx, by, r * 0.38, r * 0.24, 0.6, 0, Math.PI * 2);
      g.fill();
    }
    g.restore();
  }

  function drawShip(x, y, a, lvl, name, mine, time, moving = 1) {
    const img = shipImages[lvl];
    const length = hullLength(lvl);
    const scale = SHIP_SCALE[lvl];
    g.save();
    g.translate(x, y);
    // wake: two foamy lines spreading out behind, while moving
    if (moving > 0.05) {
      g.save();
      g.rotate(a);
      g.lineCap = 'round';
      for (const side of [-1, 1]) {
        const grad = g.createLinearGradient(-length * 0.3, 0, -length * 1.5, 0);
        grad.addColorStop(0, `rgba(255,255,255,${0.55 * moving})`);
        grad.addColorStop(1, 'rgba(255,255,255,0)');
        g.strokeStyle = grad;
        g.lineWidth = 3 + length / 40;
        g.beginPath();
        g.moveTo(-length * 0.3, side * length * 0.12);
        g.quadraticCurveTo(-length * 0.9, side * (length * 0.24 + Math.sin(time / 260) * 2), -length * 1.5, side * length * 0.42);
        g.stroke();
      }
      g.restore();
    }
    g.save();
    g.rotate(a + Math.PI / 2);                // pictures point up; a = 0 means east
    g.rotate(Math.sin(time / 700 + x) * 0.02);
    if (img && img.complete && img.naturalWidth) g.drawImage(img, -230 * scale, -VIEW_H[lvl] / 2 * scale, 460 * scale, VIEW_H[lvl] * scale);
    else { g.fillStyle = '#8b5a2e'; g.fillRect(-length * 0.2, -length / 2, length * 0.4, length); }
    g.restore();
    // name under the ship
    g.font = `700 ${mine ? 13 : 12}px Inter, system-ui, sans-serif`;
    g.textAlign = 'center';
    g.lineWidth = 4;
    g.strokeStyle = 'rgba(10,30,45,0.75)';
    g.fillStyle = mine ? '#ffe08a' : '#ffffff';
    // below the ship, whichever way it's pointing (and below any wings)
    const ny = Math.abs(Math.sin(a)) * length * 0.5 + Math.abs(Math.cos(a)) * 190 * scale + 14;
    g.strokeText(name, 0, ny);
    g.fillText(name, 0, ny);
    g.restore();
  }

  // The fog: the border is a strict square (EDGE inside the world's edge).
  // Toward it the sea fades to white, more and more opaque, and past it is
  // solid fog. Four soft strips (one per side) plus the corners.
  const FOG_RGB = '232, 238, 241';
  function fogStrip(x0, y0, x1, y1, rx, ry, rw, rh) {
    const grad = g.createLinearGradient(x0, y0, x1, y1);   // from clear to solid
    grad.addColorStop(0, `rgba(${FOG_RGB}, 0)`);
    grad.addColorStop(0.45, `rgba(${FOG_RGB}, 0.35)`);
    grad.addColorStop(0.8, `rgba(${FOG_RGB}, 0.8)`);
    grad.addColorStop(1, `rgba(${FOG_RGB}, 0.97)`);
    g.fillStyle = grad;
    g.fillRect(rx, ry, rw, rh);
  }
  function drawFog(cam, w, h) {
    // world -> screen
    const X = (wx) => wx - cam.x + w / 2;
    const Y = (wy) => wy - cam.y + h / 2;
    const inL = X(EDGE + FOG), inR = X(WORLD - EDGE - FOG);   // where the fog starts
    const inT = Y(EDGE + FOG), inB = Y(WORLD - EDGE - FOG);
    // The fog keeps thickening a little past the border, so you can still
    // just see your ship at the border, and the border itself has no line.
    const OUT = EDGE - 140;
    const bL = X(OUT), bR = X(WORLD - OUT), bT = Y(OUT), bB = Y(WORLD - OUT);   // solid fog from here
    if (inL <= 0 && inT <= 0 && inR >= w && inB >= h) return;   // no fog on screen
    g.save();
    // solid fog beyond the border
    g.fillStyle = `rgba(${FOG_RGB}, 0.97)`;
    g.beginPath();
    g.rect(0, 0, w, h);
    g.rect(bL, bT, bR - bL, bB - bT);
    g.fill('evenodd');
    // the four sides (each strip stops where the corners start)
    const top = Math.max(bT, inT), bottom = Math.min(bB, inB);
    const left = Math.max(bL, inL), right = Math.min(bR, inR);
    fogStrip(inL, 0, bL, 0, bL, top, inL - bL, bottom - top);
    fogStrip(inR, 0, bR, 0, inR, top, bR - inR, bottom - top);
    fogStrip(0, inT, 0, bT, left, bT, right - left, inT - bT);
    fogStrip(0, inB, 0, bB, left, inB, right - left, bB - inB);
    // the corners: round, so the sides meet without a seam
    for (const [cx, cy, x, y] of [[inL, inT, bL, bT], [inR, inT, inR, bT], [inL, inB, bL, inB], [inR, inB, inR, inB]]) {
      const grad = g.createRadialGradient(cx, cy, 0, cx, cy, FOG + 140);
      grad.addColorStop(0, `rgba(${FOG_RGB}, 0)`);
      grad.addColorStop(0.45, `rgba(${FOG_RGB}, 0.35)`);
      grad.addColorStop(0.8, `rgba(${FOG_RGB}, 0.8)`);
      grad.addColorStop(1, `rgba(${FOG_RGB}, 0.97)`);
      g.fillStyle = grad;
      g.fillRect(x, y, FOG + 140, FOG + 140);
    }
    g.restore();
  }

  // Your arrow on the minimap: a random bright colour, never sand-coloured
  // (it would blend into the islands) or sea-blue.
  const arrowColor = (() => {
    const hues = [[0, 25], [95, 170], [270, 340]];
    const [lo, hi] = hues[Math.floor(Math.random() * hues.length)];
    return `hsl(${Math.round(lo + Math.random() * (hi - lo))}, 90%, 58%)`;
  })();
  // The islands are drawn once (they never change), then copied each frame
  const islandMap = document.createElement('canvas');
  islandMap.width = mini.width;
  islandMap.height = mini.height;
  {
    const im = islandMap.getContext('2d');
    const s = mini.width / WORLD;
    im.fillStyle = 'rgba(23, 89, 127, 0.9)';
    im.fillRect(0, 0, mini.width, mini.height);
    // the fog and the border
    im.fillStyle = 'rgba(232, 238, 241, 0.35)';
    im.fillRect(0, 0, mini.width, mini.height);
    im.fillStyle = 'rgba(23, 89, 127, 1)';
    im.fillRect((EDGE + FOG * 0.5) * s, (EDGE + FOG * 0.5) * s, (WORLD - 2 * EDGE - FOG) * s, (WORLD - 2 * EDGE - FOG) * s);
    im.strokeStyle = 'rgba(255, 255, 255, 0.85)';
    im.lineWidth = 1.5;
    im.strokeRect(EDGE * s, EDGE * s, (WORLD - 2 * EDGE) * s, (WORLD - 2 * EDGE) * s);
    im.fillStyle = '#e6cf94';
    for (const isl of ISLAND_LIST) {
      im.beginPath();
      for (let k = 0; k <= 40; k++) {
        const ang = (k / 40) * Math.PI * 2;
        const rr = islandRadiusAt(isl, ang);
        const px = (isl.x + Math.cos(ang) * rr) * s;
        const py = (isl.y + Math.sin(ang) * rr) * s;
        if (k === 0) im.moveTo(px, py); else im.lineTo(px, py);
      }
      im.closePath();
      im.fill();
    }
  }
  function drawMinimap() {
    const s = mini.width / WORLD;
    mg.clearRect(0, 0, mini.width, mini.height);
    mg.drawImage(islandMap, 0, 0);
    mg.fillStyle = '#ffffff';
    for (const o of others.values()) {
      mg.beginPath();
      mg.arc(o.x * s, o.y * s, 2.5, 0, Math.PI * 2);
      mg.fill();
    }
    // you: an arrow pointing the way you're sailing
    mg.save();
    mg.translate(me.x * s, me.y * s);
    mg.rotate(me.a);
    mg.beginPath();
    mg.moveTo(7, 0);
    mg.lineTo(-5, -5);
    mg.lineTo(-2.5, 0);
    mg.lineTo(-5, 5);
    mg.closePath();
    mg.fillStyle = arrowColor;
    mg.strokeStyle = 'rgba(0, 0, 0, 0.6)';
    mg.lineWidth = 1.2;
    mg.fill();
    mg.stroke();
    mg.restore();
  }

  function draw(time) {
    const w = box.clientWidth;
    const h = box.clientHeight;
    const cam = { x: me.x, y: me.y };
    drawWater(cam, w, h, time);
    drawIslands(cam, w, h, time);
    // Barnaqules on screen
    const t = now();
    for (let slot = 0; slot < SLOTS; slot++) {
      const gen = generationOf(slot, t);
      if (taken[slot] && taken[slot].g >= gen) continue;
      const b = barnaquleAt(slot, gen);
      if (!b) continue;
      const sx = b.x - cam.x + w / 2;
      const sy = b.y - cam.y + h / 2;
      if (sx < -40 || sy < -40 || sx > w + 40 || sy > h + 40) continue;
      // fade in when new, fade out before drifting off
      const age = ((t + (slot * LIFETIME) / SLOTS) % LIFETIME) / LIFETIME;
      g.globalAlpha = Math.min(1, age * 12, (1 - age) * 12);
      drawBarnaqule(sx, sy, b.spin, b.kind, time);
      g.globalAlpha = 1;
    }
    for (const o of others.values()) {
      const moving = Math.min(1, Math.hypot(o.tx - o.x, o.ty - o.y) / 6 + (o.movedAt && performance.now() - o.movedAt < 400 ? 1 : 0));
      drawShip(o.x - cam.x + w / 2, o.y - cam.y + h / 2, o.a, o.lvl, o.name, false, time, moving);
    }
    drawShip(w / 2, h / 2, me.a, me.lvl, ctx.profile.username, true, time, Math.min(1, me.speed / 120));
    // "+1"
    for (let i = popped.length - 1; i >= 0; i--) {
      const p = popped[i];
      const age = (performance.now() - p.born) / 900;
      if (age >= 1) { popped.splice(i, 1); continue; }
      g.globalAlpha = 1 - age;
      g.font = '800 20px Inter, system-ui, sans-serif';
      g.textAlign = 'center';
      g.lineWidth = 4;
      g.strokeStyle = 'rgba(10,30,45,0.7)';
      g.fillStyle = '#ffe08a';
      g.strokeText('+1', p.x - cam.x + w / 2, p.y - cam.y + h / 2 - age * 40);
      g.fillText('+1', p.x - cam.x + w / 2, p.y - cam.y + h / 2 - age * 40);
      g.globalAlpha = 1;
    }
    drawFog(cam, w, h);
    drawMinimap();
  }

  let last = performance.now();
  let frame = 0;
  function loop(time) {
    if (!running) return;
    const dt = Math.min(0.05, (time - last) / 1000);
    last = time;
    step(dt);
    draw(time);
    frame = requestAnimationFrame(loop);
  }
  frame = requestAnimationFrame(loop);

  // for testing
  box.__sea = { me, others, get taken() { return taken; }, get solo() { return solo; }, ISLAND_LIST, barnaquleAt, generationOf, now, SLOTS };

  return () => {
    running = false;
    cancelAnimationFrame(frame);
    resize.disconnect();
    window.removeEventListener('keydown', keyDown);
    window.removeEventListener('keyup', keyUp);
    window.removeEventListener('blur', blur);
    document.body.classList.remove('sea-mode');
    stops.forEach((stop) => { try { stop(); } catch (e) { /* ignore */ } });
    if (net) {
      net.api.remove(net.myRef).catch(() => {});
      net.api.onDisconnect(net.myRef).cancel().catch(() => {});
    }
  };
}

// ============================================================
// The section
// ============================================================
export const seaSection = {
  id: 'sea',
  label: 'Barnaqule',
  icon: ICON_SEA,
  mount(el, param, ctx) {
    let stop = () => {};
    const showLobby = () => { stop(); stop = mountLobby(el, ctx, showGame); };
    const showGame = () => { stop(); stop = mountGame(el, ctx, showLobby); };
    showLobby();
    return () => stop();
  },
};
