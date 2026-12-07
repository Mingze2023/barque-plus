// ============================================================
// Barnaqule (Step 13): a sea everyone online sails together
//
// The tab shows the high scores and an "Enter the Sea" button. In the sea you
// are a ship seen from above; the camera follows you around a large ocean
// with islands, walled in by fog. Collect the Barnaqules floating on the
// water. Level 2 takes 5, and each level after needs more (LEVEL_COST):
// 7 levels, pictures in game/ships/. Each voyage starts
// again at level 1. Barnaqules you get pop up on your ship and fly to the
// counter in the corner; the pictures are in barnaqules.js.
//
// Other players: Firebase Realtime Database (free, and made for fast
// updates like ship positions). Firestore would use up its free daily
// writes in minutes. If the Realtime Database can't be reached you can
// still sail, alone.
//   sea/players/{uid}   { name, x, y, a, lvl, hp, cr, say, t } where each ship is now
//                        (cr: castaways aboard; say: what it's saying, words joined by |)
//   sea/taken/{slot}    { g, uid }                  who got each Barnaqule
//   sea/best/{uid}      { name, best, lvl }         high scores
//   sea/shots/{uid}     { n, x, y, a, lvl, t }      your latest cannon volley
//   sea/host            { uid, t }                  whose computer moves the pirates
//   sea/piratePos       { id: { x, y, a, lvl, st } } every pirate, rewritten by the host 5 times a second
//   sea/pirateHp/{id}   number                      a pirate's health (only ever goes down)
//   sea/pirateShots/{id} { n, x, y, a, lvl, cl, t } a pirate's latest volley
//   sea/rescued/{slot}  { g, uid }                  who picked up each group of castaways
//
// Castaways: now and then a few islands have stranded sailors on them (a "!"
// on the map). Sail up to them to take them aboard, then carry them to the
// island with the green flag for 5 to 10 Barnaqules. Like the Barnaqules,
// everyone works out where they are from the shared clock; sea/rescued
// says which groups have already been picked up.
//
// Pirates are computer-controlled ships. One player's computer, the "host",
// moves them for everyone. The host is chosen through sea/host: whoever
// holds it renews it every 2 seconds; if they stop (they left, or their tab
// is hidden), the next player takes it over and carries on with the same
// pirates. Whoever's cannonball sinks a pirate gets its Barnaqules.
//
// Cannons (level 3 and up): press Space. Each player's own computer works
// out whether a cannonball hit their ship and takes the damage.
// Its security rules are in database.rules.json.
//
// Everyone sees the same islands and the same Barnaqules: they come from the
// same seeded random numbers and the shared server clock.
// ============================================================
import { esc } from './util.js';
import { firebaseConfig, FIREBASE_VERSION } from './firebase-config.js';
import { makeSeaLife } from './sea-life.js';
import { BARNAQULE_KINDS, barnaquleSprites } from './barnaqules.js';
import { startFishing } from './fishing.js';
import { startMinesweeper } from './minesweeper.js';
import { makeKraken, KRAKEN_DAMAGE } from './kraken.js';

const ICON_SEA = '<path d="M3 17c2 0 2-1.5 4.5-1.5S10 17 12 17s2-1.5 4.5-1.5S19 17 21 17"/><path d="M6 13l6-9 6 9z"/><path d="M12 4v9"/>';

// ---------- The world ----------
const WORLD = 6000;              // the sea is WORLD x WORLD
const EDGE = 260;                // the border: a strict square this far inside the world's edge
const FOG = 420;                 // the fog starts this far inside the border and thickens to it
const ISLANDS = 16;
const SEED = 405;                // change to get a different map
const SLOTS = 110;               // Barnaqules floating at once (at most)
const LIFETIME = 60000;          // each one drifts off after a minute, and a new one appears
// Barnaqules to go from each level to the next (index = the level you're at).
// Spending at a market takes Barnaqules off your progress, so it's a trade-off.
const LEVEL_COST = [0, 5, 10, 20, 30, 45, 60];
const MAX_LEVEL = 7;
// Ship sizes by level. SHIP_SCALE: screen pixels per picture unit (sets the
// width). The pictures (game/ships/) are 460 units wide and VIEW_H tall; the
// hull is HULL long, so levels 4-7 are longer ships, not just bigger ones.
const SHIP_SCALE = [0, 0.193, 0.233, 0.28, 0.31, 0.33, 0.35, 0.37];
const VIEW_H = [0, 580, 580, 580, 580, 680, 800, 640];
const HULL = [0, 300, 300, 300, 400, 460, 480, 440];
const hullLength = (lvl) => HULL[lvl] * SHIP_SCALE[lvl];   // px
const beam = (lvl) => 180 * SHIP_SCALE[lvl];                // px, roughly the hull's width
const shipRadius = (lvl) => hullLength(lvl) * 0.32 + beam(lvl) * 0.18;   // for ships bumping into each other
const SEND_EVERY = 120;          // ms between position updates

// ---------- Speed: bigger ships are faster but turn more slowly ----------
const maxSpeedOf = (lvl) => 160 + (lvl - 1) * 24;       // px per second
const TURN_RATE = [0, 2.6, 2.15, 1.75, 1.4, 1.1, 0.88, 0.7];   // radians per second, by level
const turnRateOf = (lvl) => TURN_RATE[lvl];

// ---------- Cannons and health ----------
// Per side of the ship: how many low- and high-powered cannons, and the
// seconds between volleys. High-powered balls do twice the damage and fly
// twice as far.
const CANNONS = {
  3: { low: 1, high: 0, reload: 1.6 },
  4: { low: 2, high: 0, reload: 1.4 },
  5: { low: 2, high: 1, reload: 1.3 },
  6: { low: 3, high: 1, reload: 1.1 },
  7: { low: 3, high: 2, reload: 0.9 },
};
const BALL = {
  low: { damage: 1, range: 280, speed: 470, radius: 4.5 },
  high: { damage: 2, range: 560, speed: 560, radius: 7 },
};
// Health, counted in low-powered hits: level 1 sinks to 1 high-powered ball
// (2), level 7 takes 10 of them (20).
const MAX_HP = [0, 2, 5, 8, 11, 14, 17, 20];
const SAFE_SECONDS = 3;          // no damage just after setting sail

// ---------- Pirates ----------
// Three kinds: black-and-red versions of the level 3, 4 and 5 ships, with
// the same cannons as those levels. The smaller ones turn up more often.
const PIRATE_LEVELS = [3, 4, 5];
const PIRATE_CHANCE = [0.55, 0.3, 0.15];
const PIRATE_REWARD = { 3: 10, 4: 20, 5: 40 };      // Barnaqules for sinking one
const PIRATE_CANNONS = { 3: 3, 4: 4, 5: 5 };        // whose cannon pattern each uses
const MAX_PIRATES = 10;
const PIRATE_SEND_EVERY = 200;                       // ms between pirate position updates
const VIEW_DEFAULT = { vw: 600, vh: 420 };           // half a screen, if a player hasn't said
const STALE = 12000;             // a ship that hasn't updated in this long is gone

// ---------- Speaking ----------
// The only things you can say (press C, or the Speak button). Each button is
// one word; up to SAY_MAX of them chain in one bubble, which clears SAY_MS
// after the last one. database.rules.json only accepts these words.
const SAYINGS = ['Hello', 'Bye', 'Yes', 'No', '?', 'GG', 'Follow', 'Me', 'You', 'Attack', 'Level Up', 'Pirate'];
const SAY_MAX = 4;
const SAY_MS = 3000;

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
    if (!onIsland(x, y, 60)) return { x, y, spin: r() * Math.PI * 2, kind: Math.floor(r() * BARNAQULE_KINDS) };
  }
  return null;
}
function generationOf(slot, now) {
  return Math.floor((now + (slot * LIFETIME) / SLOTS) / LIFETIME);
}

// ---------- Objectives ----------
// Every objective (somewhere you have to get to: castaways to pick up, an
// island to take them to, a market, and anything added later) lasts this long. If
// nobody gets there in time, it's gone.
const OBJECTIVE_MS = 60000;      // 1 minute

// ---------- Castaways (the same for everyone) ----------
// CAMP_SLOTS groups can be stranded at once, each on its own share of the
// islands. Each slot gets a new group every CAMP_LIFE: it waits CAMP_SHOWN
// (one objective's time), then (if nobody came) it's gone until the next one.
// The kinds of quest. Each one is equally likely, and every kind adds a slot,
// so adding a new kind makes quests turn up more often overall.
const QUEST_KINDS = ['castaways', 'market', 'fishing', 'treasure'];
const CAMP_SLOTS = QUEST_KINDS.length + 1;
const CAMP_LIFE = 90000;         // a new group every 1.5 minutes
const CAMP_SHOWN = OBJECTIVE_MS; // stranded for 1 minute of that
const RESCUE_MIN = 5;            // Barnaqules for bringing them in
const RESCUE_MAX = 10;
// Fishing: a little boat near an island. Sail up to it to play the fishing
// game (js/fishing.js); win it for FISH_MIN to FISH_MAX. Either way it's gone.
const FISH_MIN = 15;
const FISH_MAX = 25;
// Buried treasure: an X on an island. Sail up to it to play Minesweeper
// (js/minesweeper.js); clear it for TREASURE_MIN to TREASURE_MAX.
const TREASURE_MIN = 30;
const TREASURE_MAX = 50;
// Markets: a pop-up stand on a beach. Buying anything packs it up for
// everyone (it's claimed in sea/rescued).
const MARKET_ITEMS = [
  { id: 'net', name: 'Fishing net', cost: 20, about: 'Pulls in Barnaqules that float near your ship, one at a time, without touching them. Lasts until you sink.' },
  { id: 'repair', name: 'Repairs', cost: 20, about: 'Fixes your ship back to full health.' },
];
// stand colours: [awning, second stripe, trim]
const MARKET_COLORS = [
  ['#e8473c', '#fff6e6', '#9b2a22'], ['#2f7fd6', '#ffd23f', '#1d4f8a'], ['#3dbb6b', '#fff6e6', '#21703e'],
  ['#9b5bd6', '#ff9f43', '#5e3290'], ['#19b5b0', '#ff7aa8', '#0f6e6b'],
];
const campShift = (slot) => (slot * CAMP_LIFE) / CAMP_SLOTS;
const campGenerationOf = (slot, t) => Math.floor((t + campShift(slot)) / CAMP_LIFE);
const campAge = (slot, t) => (((t + campShift(slot)) % CAMP_LIFE) + CAMP_LIFE) % CAMP_LIFE;
function campAt(slot, gen) {
  const r = rng(hash(SEED, 9001, slot, gen));
  const mine = ISLAND_LIST.map((_, i) => i).filter((i) => i % CAMP_SLOTS === slot);
  if (!mine.length) return null;
  const island = mine[Math.floor(r() * mine.length)];
  const isl = ISLAND_LIST[island];
  const ang = r() * Math.PI * 2;
  const R = islandRadiusAt(isl, ang);
  // which kind of quest (its own random numbers, so the places stay the same)
  const kind = QUEST_KINDS[Math.floor(rng(hash(SEED, 9002, slot, gen))() * QUEST_KINDS.length)];
  const people = 1 + Math.floor(r() * 3);       // 1 to 3 of them
  const kit = 1 + Math.floor(r() * 7);           // any mix of campfire, SOS and shelter (at least one)
  const quest = {
    kind,
    slot, gen, island, ang, R,
    x: isl.x + Math.cos(ang) * R * 0.86,         // on the beach
    y: isl.y + Math.sin(ang) * R * 0.86,
    people, fire: Boolean(kit & 1), sos: Boolean(kit & 2), shelter: Boolean(kit & 4),
    look: Math.floor(r() * 1000),
  };
  if (kind === 'fishing') {                      // the boat sits on the water, off the beach
    quest.x = isl.x + Math.cos(ang) * (R + 80);
    quest.y = isl.y + Math.sin(ang) * (R + 80);
  }
  return quest;
}

// ---------- Ship pictures ----------
const shipImages = [];
const pirateImages = {};
function loadShipImages() {
  for (const lvl of PIRATE_LEVELS) {
    if (pirateImages[lvl]) continue;
    const img = new Image();
    img.src = `game/ships/pirate${lvl}.svg`;
    pirateImages[lvl] = img;
  }
  for (let lvl = 1; lvl <= MAX_LEVEL; lvl++) {
    if (shipImages[lvl]) continue;
    const img = new Image();
    img.src = `game/ships/ship${lvl}.svg`;
    shipImages[lvl] = img;
  }
}
// Barnaqules needed in all to reach a level
const needFor = (lvl) => LEVEL_COST.slice(1, lvl).reduce((a, b) => a + b, 0);   // 0, 5, 15, 35, 65, 110, 170
function levelFor(count) {
  let lvl = 1;
  while (lvl < MAX_LEVEL && count >= needFor(lvl + 1)) lvl += 1;
  return lvl;
}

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
          <p><strong>Space</strong> fire the cannons (level 3 and up) · hold to keep firing</p>
          <p><strong>C</strong> or the Speak button: say something to the other ships</p>
          <p>Watch out for <strong class="pirate-word">pirates</strong>! Sink one for 10, 20 or 40 Barnaqules.</p>
          <p>A <strong class="market-word">market</strong> on the map: sail up to it to buy a fishing net or repairs (spending Barnaqules slows your next level). Once someone buys, it packs up.</p>
          <p>A <strong class="fishing-word">!</strong> on the map is a fishing boat: sail up to it and lower a hook past the sea creatures to a treasure chest for ${FISH_MIN}–${FISH_MAX} Barnaqules.</p>
          <p>A <strong class="treasure-word">!</strong> on the map is buried treasure: sail up to the X and clear the Minesweeper board (without digging up a black barnacle) for ${TREASURE_MIN}–${TREASURE_MAX} Barnaqules.</p>
          <p>If a dark shadow spreads on the water, sail away fast: it's the <strong>kraken</strong>.</p>
          <p>A <strong class="castaway-word">!</strong> on the map means sailors stranded on an island. Pick them up and take them to the island with the green flag for ${RESCUE_MIN}–${RESCUE_MAX} Barnaqules.</p>
          <p>Collect Barnaqules for a bigger, faster ship: ${LEVEL_COST.slice(1).join(', ')} for each level in turn (${MAX_LEVEL} levels, each with more health and more cannons). Sink, and you start again at level 1.</p>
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
      ${ctx.profile.isEditor ? '<button type="button" class="sea-dev" id="seaDev" title="Developer testing (editors only): +10 Barnaqules, not counted in high scores">+10 (dev)</button>' : ''}
      <div class="sea-hud" id="seaHud">
        <div class="sea-hud-row"><span class="sea-hud-icon barnaqule-icon" id="hudIcon"></span><span class="sea-hud-label">Barnaqules</span><strong id="hudCount">0</strong></div>
        <div class="sea-hud-row"><span class="sea-hud-label">Ship Level</span><strong id="hudLevel">1</strong><span class="sea-hud-max">/ ${MAX_LEVEL}</span></div>
        <div class="sea-hud-bar"><span id="hudBar"></span></div>
        <div class="sea-hud-row sea-hud-hp"><span class="sea-hud-label">Health</span><span class="sea-hp-text" id="hudHp"></span></div>
        <div class="sea-hud-bar hp"><span id="hudHpBar"></span></div>
        <div class="sea-hud-cannons" id="hudCannons"></div>
        <div class="sea-hud-gear" id="hudGear" hidden></div>
        <div class="sea-hud-mission" id="hudMission" hidden></div>
      </div>
      <div class="sea-sunk" id="seaSunk" hidden>
        <div class="sea-sunk-card">
          <h3>Your ship sank!</h3>
          <p id="sunkText"></p>
          <div class="sea-sunk-buttons">
            <button class="sea-enter-btn" id="sunkAgain">Sail Again</button>
            <button class="sea-leave sea-sunk-leave" id="sunkLeave">Back to the Harbor</button>
          </div>
        </div>
      </div>
      <div class="sea-status" id="seaStatus">Connecting…</div>
      <canvas class="sea-minimap" id="seaMini" width="150" height="150"></canvas>
      <div class="sea-levelup" id="seaLevelUp"></div>
      <div class="sea-flyers" id="seaFlyers"></div>
      <div class="sea-market" id="seaMarket" hidden>
        <button type="button" class="sea-market-close" id="seaMarketClose" title="Close (Esc)">×</button>
        <h3>Market</h3>
        <p class="sea-market-note">Buying anything packs up the stand for everyone. What you spend comes off your progress to the next level.</p>
        <div class="sea-market-items">
          ${MARKET_ITEMS.map((it) => `
            <div class="sea-market-item">
              <span class="sea-market-pic sea-market-pic-${it.id}"></span>
              <div><strong>${it.name}</strong><small>${it.about}</small></div>
              <button type="button" data-buy="${it.id}"><span class="sea-price-icon"></span>${it.cost}</button>
            </div>`).join('')}
        </div>
        <p class="sea-market-msg" id="seaMarketMsg"></p>
      </div>
      <div class="sea-speak" id="seaSpeak" hidden>
        ${SAYINGS.map((w) => `<button type="button" data-say="${w}">${w}</button>`).join('')}
      </div>
      <button type="button" class="sea-speak-btn" id="seaSpeakBtn" title="Speak (C)">
        <svg viewBox="0 0 24 24"><path d="M4 5h16v11H9l-5 4z"/></svg>Speak <kbd>C</kbd>
      </button>
    </div>`;

  const canvas = el.querySelector('#seaCanvas');
  const g = canvas.getContext('2d');
  const mini = el.querySelector('#seaMini');
  const mg = mini.getContext('2d');
  const status = el.querySelector('#seaStatus');
  const box = el.querySelector('#seaGame');
  el.querySelector('#hudIcon').style.backgroundImage = `url(${barnaquleSprites()[0].url})`;
  el.querySelectorAll('.sea-price-icon').forEach((i) => { i.style.backgroundImage = `url(${barnaquleSprites()[0].url})`; });

  // ----- state -----
  let mission = null;          // castaways aboard: { people, island, ang, R, x, y } where to take them
  // Your own objectives, each { expires, fail() }. Add any new kind with
  // startObjective() and it runs out after OBJECTIVE_MS like the rest.
  const objectives = new Set();
  let words = [];              // what you're saying (the speech bubble)
  let saidAt = 0;
  let bubbleBorn = 0;
  const hauls = new Map();     // "slot:g" -> Barnaqules your fishing net is pulling in
  let shop = null;             // the market whose window is open
  let shopClosedFor = null;    // the market you closed the window for (until you sail away)
  let fishing = null;          // the minigame you're playing (fishing or treasure); your ship can't move
  let fishClaiming = false;
  // count: Barnaqules this voyage; shown: how many have reached the counter so far
  const me = { x: WORLD / 2, y: WORLD / 2, a: -Math.PI / 2, speed: 0, kx: 0, ky: 0, hasNet: false, free: 0, count: 0, shown: 0, voyage: 0, riders: 0, lvl: 1, hp: MAX_HP[1], dead: false, safeUntil: 0, reload: 0, shots: 0 };
  function setSail() {
    // start somewhere open, anywhere on the sea
    const r = rng(Date.now());
    for (let k = 0; k < 60; k++) {
      const x = EDGE + FOG + r() * (WORLD - 2 * (EDGE + FOG));
      const y = EDGE + FOG + r() * (WORLD - 2 * (EDGE + FOG));
      if (!onIsland(x, y, 160)) { me.x = x; me.y = y; break; }
    }
    me.voyage += 1;   // Barnaqules still flying from the last voyage don't count
    mission = null;
    objectives.clear();
    words = [];
    hauls.clear();
    if (shop) closeShop();
    stopFishing();
    Object.assign(me, { a: r() * Math.PI * 2, speed: 0, kx: 0, ky: 0, hasNet: false, free: 0, count: 0, shown: 0, riders: 0, lvl: 1, hp: MAX_HP[1], dead: false, reload: 0, safeUntil: performance.now() + SAFE_SECONDS * 1000 });
  }
  setSail();
  const balls = [];            // cannonballs in the air (everyone's)
  const effects = [];          // splashes, hits, smoke
  let lastWakeTime = 0;
  const foam = [];             // wake splashes behind the ships (world positions)
  const wakeTimers = new Map();  // ship -> time until its next splash
  const bumpedAt = new Map();    // ship -> when we last bumped it
  const lastVolley = {};       // uid -> the last volley number we've seen
  const inOpenWater = (x, y, pad) => !onIsland(x, y, pad) && x > EDGE + pad && y > EDGE + pad && x < WORLD - EDGE - pad && y < WORLD - EDGE - pad;
  const life = makeSeaLife({ islands: ISLAND_LIST, islandRadiusAt, inWater: inOpenWater });
  const kraken = makeKraken({ SEED, WORLD, hash, rng, inWater: inOpenWater });   // the rare kraken (js/kraken.js)
  const others = new Map();   // uid -> { name, x, y, a, lvl, tx, ty, ta, seen }
  let taken = {};              // slot -> { g, uid }
  let rescued = {};            // castaway slot -> { g, uid }
  const boarding = new Set();  // "slot:g" castaways we're asking to pick up
  const claiming = new Set();  // "slot:g" we're trying to collect
  const popped = [];           // little "-1" numbers when you're hit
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
  const GAME_KEYS = ['w', 'a', 's', 'd', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright', ' '];
  // nothing on the page keeps the keyboard (so Space fires, not "clicks" a button)
  if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
  const keyDown = (e) => {
    const k = e.key.toLowerCase();
    if (k === ' ' && document.activeElement && document.activeElement.tagName === 'BUTTON') document.activeElement.blur();
    if (e.target.closest && e.target.closest('input, textarea')) return;
    if (k === 'c' && !e.repeat && !e.ctrlKey && !e.metaKey && !e.altKey) { toggleSpeak(); return; }
    if (k === 'escape' && shop) { closeShop(); return; }
    if (GAME_KEYS.includes(k)) {
      keys.add(k);
      e.preventDefault();
      if (k === ' ' && !e.repeat) fire();   // a quick tap still fires
    }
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
  // TEMPORARY, for developer testing (editors only): +10 Barnaqules.
  // Delete this and the #seaDev button above when you're done testing.
  const devBtn = el.querySelector('#seaDev');
  if (devBtn) devBtn.addEventListener('click', () => {
    devBtn.blur();
    if (me.dead) return;
    me.free += 10;
    gain(10);
  });

  // ----- speaking -----
  const speakPanel = el.querySelector('#seaSpeak');
  const speakBtn = el.querySelector('#seaSpeakBtn');
  function toggleSpeak() {
    speakPanel.hidden = !speakPanel.hidden;
    speakBtn.classList.toggle('on', !speakPanel.hidden);
  }
  speakBtn.addEventListener('click', () => { toggleSpeak(); speakBtn.blur(); });
  speakPanel.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-say]');
    if (!b) return;
    say(b.dataset.say);
    b.blur();   // so Space still fires the cannons
  });
  // Adds a word to your bubble; a full bubble (or an old one) starts again
  function say(word) {
    if (me.dead || !SAYINGS.includes(word)) return;
    const t = performance.now();
    if (words.length >= SAY_MAX || t - saidAt >= SAY_MS) { words = []; bubbleBorn = t; }
    words.push(word);
    saidAt = t;
    sendPosition(true);
  }
  el.querySelector('#sunkLeave').addEventListener('click', leave);
  el.querySelector('#sunkAgain').addEventListener('click', () => {
    setSail();
    el.querySelector('#seaSunk').hidden = true;
    updateHud();
    sendPosition(true);
  });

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
      if (connected && !was) { sendPosition(true); sendBest(); claimHost(); }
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
        const said = typeof p.say === 'string' ? p.say : '';
        // a new bubble (not just another word on the same one) pops up
        const newBubble = said && (!o || !o.said || !said.startsWith(o.said));
        if (o) {
          if (o.tx !== p.x || o.ty !== p.y) o.movedAt = performance.now();
          o.said = said;
          if (newBubble) o.bubbleBorn = performance.now();
          Object.assign(o, { name: p.name, tx: p.x, ty: p.y, ta: p.a, lvl: p.lvl || 1, hp: p.hp, cr: p.cr || 0, vw: p.vw, vh: p.vh, seen: performance.now() });
        }
        else others.set(uid, { said, bubbleBorn: performance.now(), name: p.name, x: p.x, y: p.y, a: p.a, tx: p.x, ty: p.y, ta: p.a, lvl: p.lvl || 1, hp: p.hp, cr: p.cr || 0, vw: p.vw, vh: p.vh, seen: performance.now() });
      }
      for (const uid of [...others.keys()]) if (!all[uid]) others.delete(uid);
      showStatus();
    }, () => goSolo()));
    stops.push(api.onValue(api.ref(db, 'sea/taken'), (snap) => { taken = snap.val() || {}; }, () => {}));
    stops.push(api.onValue(api.ref(db, 'sea/rescued'), (snap) => { rescued = snap.val() || {}; }, () => {}));
    // pirates (moved by the host) and their volleys
    stops.push(api.onValue(api.ref(db, 'sea/host'), (snap) => { hostLease = snap.val(); }, () => {}));
    stops.push(api.onValue(api.ref(db, 'sea/pirateHp'), (snap) => readPirateHp(snap.val() || {}), () => {}));
    stops.push(api.onValue(api.ref(db, 'sea/piratePos'), (snap) => { lastPiratePos = snap.val() || {}; readPiratePos(lastPiratePos); }, () => {}));
    let firstPirateShots = true;
    stops.push(api.onValue(api.ref(db, 'sea/pirateShots'), (snap) => {
      for (const [id, v] of Object.entries(snap.val() || {})) {
        if (!v || typeof v.n !== 'number') continue;
        const key = `pirate:${id}`;
        const isNew = lastVolley[key] === undefined ? !firstPirateShots : v.n > lastVolley[key];
        lastVolley[key] = v.n;
        if (isNew && !iAmHost() && now() - (v.t || 0) < 2500) addVolley(key, v);
      }
      firstPirateShots = false;
    }, () => {}));
    // everyone's cannon volleys
    let firstShots = true;
    stops.push(api.onValue(api.ref(db, 'sea/shots'), (snap) => {
      const all = snap.val() || {};
      for (const [uid, v] of Object.entries(all)) {
        if (uid === ctx.profile.uid || !v || typeof v.n !== 'number') continue;
        const isNew = lastVolley[uid] === undefined ? !firstShots : v.n > lastVolley[uid];
        lastVolley[uid] = v.n;
        // only volleys from the last couple of seconds (not old ones when you arrive)
        if (isNew && now() - (v.t || 0) < 2500) addVolley(uid, v);
      }
      firstShots = false;
    }, () => {}));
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
    if (pirateTrouble) { status.textContent = pirateTrouble; status.classList.add('solo'); return; }
    const n = others.size;
    status.textContent = n ? `${n} other ship${n === 1 ? '' : 's'} at sea` : 'No other ships at sea right now';
  }

  function sendPosition(force) {
    if (!net || me.dead) return;
    const t = performance.now();
    if (!force && t - lastSent < SEND_EVERY) return;
    lastSent = t;
    net.api.set(net.myRef, {
      name: ctx.profile.username,
      x: Math.round(me.x),
      y: Math.round(me.y),
      a: Math.round(me.a * 100) / 100,
      lvl: me.lvl,
      hp: me.hp,
      cr: me.riders,
      say: words.length ? words.join('|') : null,
      vw: Math.round(box.clientWidth / 2),   // half the view, so pirates know when you can see them
      vh: Math.round(box.clientHeight / 2),
      t: net.api.serverTimestamp(),
    }).catch(() => {});
  }

  // ---------- Cannons ----------
  // Where each cannonball of a volley starts and which way it flies. Everyone
  // works this out the same way from { x, y, a, lvl, n }.
  function volleyBalls(owner, v) {
    const spec = CANNONS[v.cl || v.lvl];   // cl: which level's cannons (pirates)
    if (!spec) return [];
    const length = hullLength(v.lvl);
    const half = beam(v.lvl) / 2;
    const list = [];
    for (const side of [-1, 1]) {
      // high-powered guns in the middle, low-powered ones around them
      const guns = [];
      const lows = spec.low;
      for (let k = 0; k < lows; k++) guns.push('low');
      guns.splice(Math.floor(lows / 2), 0, ...Array(spec.high).fill('high'));
      guns.forEach((kind, i) => {
        const along = (i - (guns.length - 1) / 2) * (length * 0.55 / Math.max(1, guns.length - 1 || 1));
        const r = rng(hash(v.n, i, side + 2));
        const dir = v.a + side * Math.PI / 2 + (r() - 0.5) * 0.08;
        list.push({
          owner, kind, ...BALL[kind], dir,
          x0: v.x + Math.cos(v.a) * along + Math.cos(v.a + side * Math.PI / 2) * half,
          y0: v.y + Math.sin(v.a) * along + Math.sin(v.a + side * Math.PI / 2) * half,
          t0: v.t, done: false, progress: 0,
        });
        // (start where it's fired, so it can be drawn before its first move)
        list[list.length - 1].x = list[list.length - 1].x0;
        list[list.length - 1].y = list[list.length - 1].y0;
      });
    }
    return list;
  }
  function addVolley(owner, v) {
    for (const b of volleyBalls(owner, v)) {
      balls.push(b);
      effects.push({ kind: 'smoke', x: b.x0, y: b.y0, dir: b.dir, born: performance.now(), big: b.kind === 'high' });
    }
  }
  function fire() {
    const spec = CANNONS[me.lvl];
    if (!spec || me.dead || me.reload > 0) return;
    me.reload = spec.reload;
    me.shots += 1;
    const v = { n: me.shots, x: Math.round(me.x), y: Math.round(me.y), a: Math.round(me.a * 1000) / 1000, lvl: me.lvl, t: now() };
    addVolley(ctx.profile.uid, v);
    if (net) {
      net.api.set(net.api.ref(net.db, `sea/shots/${ctx.profile.uid}`), { ...v, t: net.api.serverTimestamp() }).catch(() => {});
    }
  }
  // Is (x, y) on this ship? (the ship as a long oval)
  function hits(x, y, sx, sy, a, lvl, pad) {
    const dx = x - sx;
    const dy = y - sy;
    const along = dx * Math.cos(a) + dy * Math.sin(a);
    const across = -dx * Math.sin(a) + dy * Math.cos(a);
    const L = hullLength(lvl) / 2 + pad;
    const B = beam(lvl) / 2 + pad;
    return (along * along) / (L * L) + (across * across) / (B * B) <= 1;
  }
  function updateBalls() {
    const t = now();
    for (let i = balls.length - 1; i >= 0; i--) {
      const b = balls[i];
      if (b.done) { balls.splice(i, 1); continue; }
      const e = Math.max(0, (t - b.t0) / 1000);
      const dist = Math.min(b.range, b.speed * e);
      b.x = b.x0 + Math.cos(b.dir) * dist;
      b.y = b.y0 + Math.sin(b.dir) * dist;
      b.progress = dist / b.range;
      // hit my ship? (my computer decides my damage)
      if (b.owner !== ctx.profile.uid && !me.dead && hits(b.x, b.y, me.x, me.y, me.a, me.lvl, b.radius)) {
        b.done = true;
        effects.push({ kind: 'hit', x: b.x, y: b.y, born: performance.now(), big: b.kind === 'high' });
        if (performance.now() > me.safeUntil) takeDamage(b.damage);
        continue;
      }
      // hit a pirate? (my cannonballs: I take the damage off it)
      if (!b.owner.startsWith('pirate:')) {
        let hitPirate = null;
        for (const pr of pirates.values()) {
          if (!pr.sunk && hits(b.x, b.y, pr.x, pr.y, pr.a, pr.lvl, b.radius)) { hitPirate = pr; break; }
        }
        if (hitPirate) {
          b.done = true;
          effects.push({ kind: 'hit', x: b.x, y: b.y, born: performance.now(), big: b.kind === 'high' });
          if (b.owner === ctx.profile.uid) damagePirate(hitPirate, b.damage);
          continue;
        }
      }
      // hit another ship? (just the explosion; their computer takes the damage)
      let hitOther = false;
      for (const [uid, o] of others) {
        if (uid !== b.owner && hits(b.x, b.y, o.x, o.y, o.a, o.lvl, b.radius)) { hitOther = true; break; }
      }
      if (hitOther) { b.done = true; effects.push({ kind: 'hit', x: b.x, y: b.y, born: performance.now(), big: b.kind === 'high' }); continue; }
      // Cannonballs fly over islands. Only where one comes down matters:
      // on land, a grey impact; on water, a splash.
      if (dist >= b.range) {
        b.done = true;
        const onLand = onIsland(b.x, b.y, 0);
        effects.push({ kind: onLand ? 'impact' : 'splash', x: b.x, y: b.y, born: performance.now(), big: b.kind === 'high' });
      }
    }
  }
  // The kraken: its tentacles swat ships close by when they come up
  function stepKraken() {
    const ships = [];
    if (!me.dead) ships.push({ key: 'me', x: me.x, y: me.y, r: shipRadius(me.lvl) });
    for (const [uid, o] of others) ships.push({ key: uid, x: o.x, y: o.y, r: shipRadius(o.lvl || 1) });
    for (const ev of kraken.near(now(), me.x, me.y, 1600)) {
      for (const hit of kraken.step(ev, ships)) {
        splashBurst(hit.x, hit.y, hit.key ? 22 : 12);
        // only your own ship takes damage here; other players' computers do theirs
        if (hit.key === 'me' && !me.dead && performance.now() > me.safeUntil) {
          showBanner('Kraken!');
          takeDamage(KRAKEN_DAMAGE);
        }
      }
    }
  }

  function takeDamage(damage) {
    me.hp = Math.max(0, me.hp - damage);
    popped.push({ x: me.x, y: me.y - 26, born: performance.now(), text: `-${damage}`, color: '#ff8a7a' });
    box.classList.remove('sea-hurt');
    void box.offsetWidth;
    box.classList.add('sea-hurt');
    updateHud();
    if (me.hp <= 0) sink();
    else sendPosition(true);
  }
  function sink() {
    me.dead = true;
    me.speed = 0;
    me.riders = 0;           // the castaways are lost with the ship
    mission = null;
    objectives.clear();
    words = [];
    hauls.clear();
    closeShop();
    stopFishing();
    effects.push({ kind: 'sinking', x: me.x, y: me.y, a: me.a, lvl: me.lvl, born: performance.now() });
    if (net) net.api.remove(net.myRef).catch(() => {});
    updateHud();
    el.querySelector('#sunkText').textContent = `You collected ${me.count} Barnaqule${me.count === 1 ? '' : 's'} and reached level ${me.lvl}.`;
    setTimeout(() => { if (running) el.querySelector('#seaSunk').hidden = false; }, 1400);
  }

  // ============================================================
  // Pirates
  // ============================================================
  // pirates: id -> { id, lvl, x, y, a, tx, ty, ta, hp, mhp, st: 'w' wander / 'c' chase,
  //                  target, born, reload, wander, sunk }
  const pirates = new Map();
  let pirateClock = 0;          // seconds until the next pirate may appear
  let lastPirateSend = 0;
  let pirateVolleys = 0;
  let wasHost = false;

  // ----- Who is the host? -----
  let hostLease = null;           // { uid, t } from sea/host
  const LEASE_MS = 6000;          // a host that hasn't renewed for this long has gone
  function iAmHost() {
    if (!net) return true;        // alone (no database): your computer runs them
    if (!connected) return false;
    return Boolean(hostLease && hostLease.uid === ctx.profile.uid && now() - hostLease.t < LEASE_MS);
  }
  // Every 2 seconds: renew the lease if it's mine, or take it if nobody holds it
  function claimHost() {
    if (!net || !connected || me.dead || document.hidden) return;
    net.api.runTransaction(net.api.ref(net.db, 'sea/host'), (cur) => {
      const t = now();
      if (cur && cur.uid !== ctx.profile.uid && typeof cur.t === 'number' && t - cur.t < LEASE_MS) return undefined;   // someone else has it
      return { uid: ctx.profile.uid, t };
    }).then((r) => { if (r.committed) hostLease = r.snapshot.val(); }).catch(() => {});
  }
  const leaseTimer = setInterval(claimHost, 2000);
  // A hidden tab can't move pirates smoothly, so it hands them over
  const onHidden = () => {
    if (document.hidden && net && iAmHost()) {
      net.api.remove(net.api.ref(net.db, 'sea/host')).catch(() => {});
      hostLease = null;
    }
  };
  document.addEventListener('visibilitychange', onHidden);

  // Shown in the status bar if the database refuses pirate updates
  let pirateTrouble = '';
  const pirateFail = (e) => {
    if (!pirateTrouble) {
      pirateTrouble = 'Some sea updates are refused: publish the new database.rules.json';
      console.warn('Barnaqule: the database refused an update.', e && e.message);
      showStatus();
    }
  };

  // Players the pirates can see (and who can see them)
  function sailors() {
    const list = [];
    if (!me.dead) list.push({ uid: ctx.profile.uid, x: me.x, y: me.y, vw: box.clientWidth / 2, vh: box.clientHeight / 2 });
    for (const [uid, o] of others) list.push({ uid, x: o.x, y: o.y, vw: o.vw || VIEW_DEFAULT.vw, vh: o.vh || VIEW_DEFAULT.vh });
    return list;
  }
  // Is this pirate on that player's screen?
  const inView = (pr, s) => Math.abs(pr.x - s.x) < s.vw + 30 && Math.abs(pr.y - s.y) < s.vh + 30;

  // ----- From the database -----
  let pirateHp = {};   // id -> health, from sea/pirateHp
  // Where the pirates are (everyone but the host follows these)
  function readPiratePos(all) {
    const host = iAmHost();
    for (const [id, d] of Object.entries(all)) {
      if (!d || typeof d.x !== 'number' || !PIRATE_LEVELS.includes(d.lvl)) continue;
      let pr = pirates.get(id);
      if (!pr) {
        if (host) continue;   // the host only keeps pirates it's moving (it might have just removed this one)
        pr = { id, lvl: d.lvl, x: d.x, y: d.y, a: d.a, tx: d.x, ty: d.y, ta: d.a, hp: MAX_HP[d.lvl], mhp: MAX_HP[d.lvl], st: d.st || 'w', born: performance.now(), reload: 1, wander: d.a, speed: 0 };
        pirates.set(id, pr);
      }
      if (!host) Object.assign(pr, { tx: d.x, ty: d.y, ta: d.a, st: d.st || 'w', lvl: d.lvl });
      if (typeof pirateHp[id] === 'number') pr.hp = Math.min(pr.hp, pirateHp[id]);
      if (pr.hp <= 0 && !pr.sunk) sinkPirate(pr);
    }
    // not in the list any more: gone (unless it's sinking)
    if (!host) for (const [id, pr] of pirates) if (!all[id] && !pr.sunk) pirates.delete(id);
  }
  // A newly chosen host takes over the pirates where they are
  function adoptPirates(all) {
    for (const [id, d] of Object.entries(all || {})) {
      if (!d || typeof d.x !== 'number' || !PIRATE_LEVELS.includes(d.lvl) || pirates.has(id)) continue;
      pirates.set(id, { id, lvl: d.lvl, x: d.x, y: d.y, a: d.a, tx: d.x, ty: d.y, ta: d.a, hp: typeof pirateHp[id] === 'number' ? pirateHp[id] : MAX_HP[d.lvl], mhp: MAX_HP[d.lvl], st: 'w', born: performance.now() - 20000, reload: 1, wander: d.a, speed: 0 });
    }
  }
  let lastPiratePos = {};
  // Health: whenever anyone's cannonball hits one
  function readPirateHp(all) {
    pirateHp = all;
    for (const pr of pirates.values()) {
      if (typeof all[pr.id] === 'number') pr.hp = Math.min(pr.hp, all[pr.id]);
      if (pr.hp <= 0 && !pr.sunk) sinkPirate(pr);
    }
  }

  function sinkPirate(pr) {
    pr.sunk = performance.now();
    effects.push({ kind: 'sinking', x: pr.x, y: pr.y, a: pr.a, lvl: pr.lvl, pirate: true, born: performance.now() });
    setTimeout(() => {
      pirates.delete(pr.id);
      if (iAmHost() && net) {
        net.api.remove(net.api.ref(net.db, `sea/pirateHp/${pr.id}`)).catch(() => {});
        net.api.remove(net.api.ref(net.db, `sea/pirateShots/${pr.id}`)).catch(() => {});
      }
    }, 1500);
  }

  // My cannonball hit a pirate: take the damage off (a transaction, so two
  // players hitting at once both count), and whoever sinks it gets the reward
  function damagePirate(pr, damage) {
    if (pr.sunk) return;
    if (!net) {
      pr.hp -= damage;
      if (pr.hp <= 0) { sinkPirate(pr); rewardFor(pr); }
      return;
    }
    pr.hp -= damage;   // shown right away; the database has the final say
    net.api.runTransaction(net.api.ref(net.db, `sea/pirateHp/${pr.id}`), (cur) => {
      // (the database may not have it yet: start from its full health)
      const hp = typeof cur === 'number' ? cur : (pirateHp[pr.id] ?? pr.mhp);
      if (hp <= 0) return undefined;   // already sunk
      return hp - damage;
    }).then((result) => {
      if (result.committed && result.snapshot.val() <= 0) {
        rewardFor(pr);
        if (!pr.sunk) sinkPirate(pr);
      }
    }).catch((e) => {
      pirateFail(e);
      if (pr.hp <= 0 && !pr.sunk) { sinkPirate(pr); rewardFor(pr); }   // can't share it: sink it here at least
    });
  }
  function rewardFor(pr) {
    const n = PIRATE_REWARD[pr.lvl] || 10;
    gain(n);
    showBanner(`Pirate sunk! +${n}`);
  }
  // The big message in the middle of the screen
  function showBanner(text) {
    const banner = el.querySelector('#seaLevelUp');
    banner.textContent = text;
    banner.classList.remove('show');
    void banner.offsetWidth;
    banner.classList.add('show');
  }

  // ----- the host moves every pirate -----
  function spawnPirate() {
    const r = Math.random();
    const lvl = r < PIRATE_CHANCE[0] ? PIRATE_LEVELS[0] : r < PIRATE_CHANCE[0] + PIRATE_CHANCE[1] ? PIRATE_LEVELS[1] : PIRATE_LEVELS[2];
    // somewhere along the fog, pointing in toward the middle-ish
    const side = Math.floor(Math.random() * 4);
    const along = EDGE + FOG + Math.random() * (WORLD - 2 * (EDGE + FOG));
    const inset = EDGE + 30;
    const x = side === 0 ? inset : side === 1 ? WORLD - inset : along;
    const y = side === 2 ? inset : side === 3 ? WORLD - inset : along;
    if (onIsland(x, y, 100)) return;
    const goal = { x: WORLD * (0.25 + Math.random() * 0.5), y: WORLD * (0.25 + Math.random() * 0.5) };
    const a = Math.atan2(goal.y - y, goal.x - x);
    const id = `p${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`;
    const pr = { id, lvl, x, y, a, tx: x, ty: y, ta: a, hp: MAX_HP[lvl], mhp: MAX_HP[lvl], st: 'w', born: performance.now(), reload: 1.5, wander: a, speed: 0 };
    pirates.set(id, pr);
    if (net) net.api.set(net.api.ref(net.db, `sea/pirateHp/${id}`), pr.hp).catch(pirateFail);
  }

  // Which way to steer to miss the islands: look ahead, and if there's land,
  // try turning a bit more each way until the way is clear
  function clearHeading(pr, want) {
    const look = 120 + hullLength(pr.lvl);
    const pad = beam(pr.lvl) + 20;
    // other pirates are obstacles too
    const near = [...pirates.values()].filter((o) => o !== pr && !o.sunk && Math.abs(o.x - pr.x) < 600 && Math.abs(o.y - pr.y) < 600);
    const clear = (ang) => {
      for (const d of [look * 0.5, look]) {
        const px = pr.x + Math.cos(ang) * d;
        const py = pr.y + Math.sin(ang) * d;
        if (onIsland(px, py, pad)) return false;
        for (const o of near) {
          if (Math.hypot(o.x - px, o.y - py) < (hullLength(o.lvl) + hullLength(pr.lvl)) * 0.45 + 30) return false;
        }
      }
      return true;
    };
    if (clear(want)) return want;
    for (let k = 1; k <= 8; k++) {
      for (const sgn of [1, -1]) {
        const ang = want + sgn * k * 0.3;
        if (clear(ang)) return ang;
      }
    }
    return want + Math.PI;   // boxed in: turn around
  }

  function hostPirates(dt) {
    // a newly elected host carries on with the pirates already at sea
    if (!wasHost) {
      wasHost = true;
      adoptPirates(lastPiratePos);
      for (const pr of pirates.values()) { pr.x = pr.tx; pr.y = pr.ty; pr.a = pr.ta; pr.speed = pr.speed || 0; pr.wander = pr.a; }
    }
    // new pirates now and then
    pirateClock -= dt;
    const live = [...pirates.values()].filter((p) => !p.sunk).length;
    if (pirateClock <= 0) {
      pirateClock = 5 + Math.random() * 7;
      if (live < MAX_PIRATES) spawnPirate();
    }
    const people = sailors();
    // Only one pirate chases each player. A pirate already chasing someone
    // who can still see it keeps them; anyone left over gets the nearest
    // free pirate on their screen. Every other pirate keeps wandering, even
    // if a player can see it.
    const chaserOf = new Map();   // player uid -> pirate
    const live2 = [...pirates.values()].filter((p) => !p.sunk);
    for (const pr of live2) {
      const sp = people.find((x) => x.uid === pr.target);
      if (pr.st === 'c' && sp && inView(pr, sp) && !chaserOf.has(sp.uid)) chaserOf.set(sp.uid, pr);
    }
    for (const sp of people) {
      if (chaserOf.has(sp.uid)) continue;
      let pick = null;
      let bestD = Infinity;
      for (const pr of live2) {
        if ([...chaserOf.values()].includes(pr) || !inView(pr, sp)) continue;
        const d = Math.hypot(sp.x - pr.x, sp.y - pr.y);
        if (d < bestD) { bestD = d; pick = pr; }
      }
      if (pick) chaserOf.set(sp.uid, pick);
    }
    const targetOf = new Map([...chaserOf].map(([uid, pr]) => [pr, people.find((x) => x.uid === uid)]));
    for (const pr of pirates.values()) {
      if (pr.sunk) continue;
      const maxSpeed = maxSpeedOf(pr.lvl) * 0.8;
      const turnRate = turnRateOf(pr.lvl) * 0.9;
      // its player to chase, if it's been given one
      const target = targetOf.get(pr) || null;
      const best = target ? Math.hypot(target.x - pr.x, target.y - pr.y) : Infinity;
      let want = pr.a;
      let speed = maxSpeed * 0.6;
      const cannon = CANNONS[PIRATE_CANNONS[pr.lvl]];
      const reach = (cannon.high ? BALL.high.range : BALL.low.range) * 0.85;
      if (target) {
        pr.st = 'c';
        pr.target = target.uid;
        const toward = Math.atan2(target.y - pr.y, target.x - pr.x);
        if (best > reach) {
          want = toward;                     // close in
          speed = maxSpeed;
        } else {
          // side-on to the player, whichever side is quicker to turn to
          const left = toward - Math.PI / 2;
          const right = toward + Math.PI / 2;
          const diff = (x) => Math.abs(Math.atan2(Math.sin(x - pr.a), Math.cos(x - pr.a)));
          want = diff(left) < diff(right) ? left : right;
          speed = maxSpeed * 0.45;
          // fire when the player is off one side and within range
          const side = Math.abs(Math.sin(toward - pr.a));
          const range = cannon.high ? BALL.high.range : BALL.low.range;
          if (pr.reload <= 0 && side > 0.85 && best < range * 0.95) {
            pr.reload = cannon.reload;
            pirateFire(pr);
          }
        }
      } else {
        // wandering: drift around, then leave through the fog
        if (pr.st === 'c') { pr.st = 'w'; pr.wander = pr.a; }
        pr.target = null;
        pr.wander += (Math.random() - 0.5) * 0.6 * dt;
        want = pr.wander;
        const age = (performance.now() - pr.born) / 1000;
        const d = Math.min(pr.x, pr.y, WORLD - pr.x, WORLD - pr.y);
        if (age > 12 && d < EDGE + 60) { removePirate(pr); continue; }
      }
      if (pr.reload > 0) pr.reload -= dt;   // the cannons reload all the time
      want = clearHeading(pr, want);
      if (!target) pr.wander = want;
      let diff = Math.atan2(Math.sin(want - pr.a), Math.cos(want - pr.a));
      pr.a += Math.max(-1, Math.min(1, diff * 3)) * turnRate * dt;
      pr.speed = (pr.speed || 0) + Math.max(-200 * dt, Math.min(160 * dt, speed - (pr.speed || 0)));
      let nx = pr.x + Math.cos(pr.a) * pr.speed * dt;
      let ny = pr.y + Math.sin(pr.a) * pr.speed * dt;
      for (const isl of ISLAND_LIST) {
        const ang = Math.atan2(ny - isl.y, nx - isl.x);
        const limit = islandRadiusAt(isl, ang) + beam(pr.lvl) * 0.55;
        if (Math.hypot(nx - isl.x, ny - isl.y) < limit) { nx = isl.x + Math.cos(ang) * limit; ny = isl.y + Math.sin(ang) * limit; }
      }
      // and never sail through each other
      for (const o of live2) {
        if (o === pr) continue;
        const gap = (beam(o.lvl) + beam(pr.lvl)) * 0.6 + 10;
        const d = Math.hypot(nx - o.x, ny - o.y);
        if (d < gap && d > 0.01) { nx = o.x + ((nx - o.x) / d) * gap; ny = o.y + ((ny - o.y) / d) * gap; }
      }
      pr.x = Math.max(EDGE, Math.min(WORLD - EDGE, nx));
      pr.y = Math.max(EDGE, Math.min(WORLD - EDGE, ny));
      pr.tx = pr.x; pr.ty = pr.y; pr.ta = pr.a;
    }
    // tell everyone where they are (one update for all of them)
    const t = performance.now();
    // The whole list in one go: a pirate that's gone is simply not in it
    if (net && t - lastPirateSend > PIRATE_SEND_EVERY) {
      lastPirateSend = t;
      const list = {};
      for (const pr of pirates.values()) {
        if (pr.sunk) continue;
        list[pr.id] = { x: Math.round(pr.x), y: Math.round(pr.y), a: Math.round(pr.a * 100) / 100, lvl: pr.lvl, st: pr.st };
      }
      net.api.set(net.api.ref(net.db, 'sea/piratePos'), list).catch(pirateFail);
    }
  }

  function removePirate(pr) {
    pirates.delete(pr.id);
    if (net) {
      net.api.remove(net.api.ref(net.db, `sea/pirateHp/${pr.id}`)).catch(() => {});
      net.api.remove(net.api.ref(net.db, `sea/pirateShots/${pr.id}`)).catch(() => {});
    }
  }

  function pirateFire(pr) {
    pirateVolleys += 1;
    const v = { n: Date.now() % 1e9 + pirateVolleys, x: Math.round(pr.x), y: Math.round(pr.y), a: Math.round(pr.a * 1000) / 1000, lvl: pr.lvl, cl: PIRATE_CANNONS[pr.lvl], t: now() };
    addVolley(`pirate:${pr.id}`, v);
    if (net) net.api.set(net.api.ref(net.db, `sea/pirateShots/${pr.id}`), { ...v, t: net.api.serverTimestamp() }).catch(() => {});
  }

  // ----- everyone: glide pirates moved by someone else's computer -----
  function glidePirates(dt) {
    const k = Math.min(1, dt * 6);
    for (const pr of pirates.values()) {
      if (pr.sunk) continue;
      pr.x += (pr.tx - pr.x) * k;
      pr.y += (pr.ty - pr.y) * k;
      pr.a += Math.atan2(Math.sin(pr.ta - pr.a), Math.cos(pr.ta - pr.a)) * k;
    }
  }

  function stepPirates(dt) {
    if (iAmHost()) hostPirates(dt);
    else { wasHost = false; glidePirates(dt); }
  }

  // ============================================================
  // Castaways
  // ============================================================
  // The groups stranded right now (and not picked up yet)
  function activeCamps() {
    const t = now();
    const list = [];
    for (let slot = 0; slot < CAMP_SLOTS; slot++) {
      const age = campAge(slot, t);
      if (age > CAMP_SHOWN) continue;
      const gen = campGenerationOf(slot, t);
      if (rescued[slot] && rescued[slot].g >= gen) continue;
      if (boarding.has(`${slot}:${gen}`)) continue;
      const c = campAt(slot, gen);
      if (!c) continue;
      c.left = CAMP_SHOWN - age;
      c.fade = Math.max(0, Math.min(1, age / 1500, c.left / 1500));
      list.push(c);
    }
    return list;
  }
  // How close your ship must come (it can't sail onto the beach)
  const shoreReach = (R) => R * 0.14 + beam(me.lvl) * 0.55 + hullLength(me.lvl) * 0.12 + 70;

  function checkRescue() {
    if (me.dead) return;
    const here = activeCamps().filter((c) => c.fade > 0.5 && Math.hypot(c.x - me.x, c.y - me.y) < shoreReach(c.R));
    // markets: the window opens when you get there, and closes when you leave
    const stall = here.find((c) => c.kind === 'market');
    const stallKey = stall ? `${stall.slot}:${stall.gen}` : null;
    if (shopClosedFor && shopClosedFor !== stallKey) shopClosedFor = null;
    if (shop && shop.key !== stallKey && !shop.buying) closeShop();
    if (stall && !shop && shopClosedFor !== stallKey) openShop(stall);
    // a fishing boat: the game starts when you get there
    const boat = activeCamps().find((c) => c.kind === 'fishing' && c.fade > 0.5 && Math.hypot(c.x - me.x, c.y - me.y) < shipRadius(me.lvl) + 60);
    if (boat && !fishing && !fishClaiming) startFishingQuest(boat);
    const dig = here.find((c) => c.kind === 'treasure');
    if (dig && !fishing && !fishClaiming) startFishingQuest(dig);
    if (mission) {
      if (Math.hypot(mission.x - me.x, mission.y - me.y) < shoreReach(mission.R)) deliver();
      return;
    }
    if (boarding.size) return;   // still waiting to hear if we got the last group
    const group = here.find((c) => c.kind === 'castaways');
    if (group) board(group);
  }

  // ============================================================
  // Fishing
  // ============================================================
  // Fishing boats and buried treasure: claim it first (so only one ship
  // plays it), then play the minigame. Win or lose, it's gone for everyone.
  function startFishingQuest(c) {
    fishClaiming = true;
    const begin = () => {
      fishClaiming = false;
      rescued[c.slot] = { g: c.gen, uid: ctx.profile.uid };
      if (me.dead || !running || fishing) return;
      if (shop) closeShop();
      keys.clear();
      pointer = null;
      const treasure = c.kind === 'treasure';
      const [lo, hi] = treasure ? [TREASURE_MIN, TREASURE_MAX] : [FISH_MIN, FISH_MAX];
      const ended = (won) => {
        if (fishing !== game) return;   // stopped (you sank or left)
        fishing = null;
        if (won) {
          const n = lo + Math.floor(Math.random() * (hi - lo + 1));
          showBanner(`Treasure! +${n}`);
          gain(n);
        } else {
          showBanner(treasure ? 'A black barnacle! No treasure' : 'No luck this time');
        }
      };
      const game = treasure ? startMinesweeper(box, ended) : startFishing(box, keys, ended);
      fishing = game;
    };
    if (net && connected) {
      net.api.runTransaction(net.api.ref(net.db, `sea/rescued/${c.slot}`), (cur) => {
        if (cur && typeof cur.g === 'number' && cur.g >= c.gen) return undefined;   // someone else is fishing there
        return { g: c.gen, uid: ctx.profile.uid };
      }).then((res) => { if (res.committed) begin(); else fishClaiming = false; })
        .catch((e) => { pirateFail(e); begin(); });
    } else {
      begin();
      if (net) net.api.set(net.api.ref(net.db, `sea/rescued/${c.slot}`), { g: c.gen, uid: ctx.profile.uid }).catch(() => {});
    }
  }
  function stopFishing() {
    if (!fishing) return;
    const game = fishing;
    fishing = null;
    game.stop();
  }

  // ============================================================
  // Markets
  // ============================================================
  const shopBox = el.querySelector('#seaMarket');
  function openShop(c) {
    shop = { key: `${c.slot}:${c.gen}`, camp: c, buying: false };
    const [awning, , trim] = MARKET_COLORS[c.look % MARKET_COLORS.length];
    shopBox.style.setProperty('--stand', awning);
    shopBox.style.setProperty('--stand-dark', trim);
    el.querySelector('#seaMarketMsg').textContent = '';
    shopBox.hidden = false;
    refreshShop();
  }
  function closeShop() {
    if (!shop) return;
    shopClosedFor = shop.key;
    shop = null;
    shopBox.hidden = true;
  }
  el.querySelector('#seaMarketClose').addEventListener('click', (e) => { closeShop(); e.currentTarget.blur(); });
  shopBox.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-buy]');
    if (!b) return;
    b.blur();   // so Space still fires
    buy(b.dataset.buy);
  });
  // which buttons can be pressed, and why not
  function refreshShop() {
    if (!shop) return;
    for (const it of MARKET_ITEMS) {
      const b = shopBox.querySelector(`button[data-buy="${it.id}"]`);
      const why = whyNot(it);
      b.disabled = Boolean(why) || shop.buying;
      b.title = why || `Buy for ${it.cost} Barnaqules`;
    }
  }
  function whyNot(it) {
    if (it.id === 'net' && me.hasNet) return 'You already have one';
    if (it.id === 'repair' && me.hp >= MAX_HP[me.lvl]) return 'Your ship is already at full health';
    if (me.shown < it.cost) return `You need ${it.cost - me.shown} more Barnaqules`;
    return '';
  }
  function buy(id) {
    const it = MARKET_ITEMS.find((x) => x.id === id);
    if (!shop || !it || whyNot(it) || shop.buying) return;
    const c = shop.camp;
    shop.buying = true;
    refreshShop();
    const done = () => {
      rescued[c.slot] = { g: c.gen, uid: ctx.profile.uid };   // the stand packs up
      if (me.dead || me.shown < it.cost) { closeShop(); return; }
      me.count -= it.cost;
      me.shown -= it.cost;
      if (it.id === 'net') me.hasNet = true;
      if (it.id === 'repair') me.hp = MAX_HP[me.lvl];
      showBanner(`${it.name}!`);
      closeShop();
      shopClosedFor = null;
      updateHud();
      sendPosition(true);
    };
    if (net && connected) {
      net.api.runTransaction(net.api.ref(net.db, `sea/rescued/${c.slot}`), (cur) => {
        if (cur && typeof cur.g === 'number' && cur.g >= c.gen) return undefined;   // someone bought first
        return { g: c.gen, uid: ctx.profile.uid };
      }).then((res) => {
        if (res.committed) done();
        else { el.querySelector('#seaMarketMsg').textContent = 'Too late: someone else bought something and the stand packed up.'; setTimeout(closeShop, 1500); }
      }).catch((e) => { pirateFail(e); done(); });
    } else {
      done();
      if (net) net.api.set(net.api.ref(net.db, `sea/rescued/${c.slot}`), { g: c.gen, uid: ctx.profile.uid }).catch(() => {});
    }
  }

  // ----- the fishing net -----
  // Barnaqules near (not touching) your ship get netted: the net flies out,
  // wraps round one, and pulls it in.
  const HAUL_MS = 750;
  const netReach = () => hullLength(me.lvl) * 0.4 + 16 + 120;
  function checkNet() {
    if (!me.hasNet || me.dead) return;
    const t = now();
    const reach = netReach();
    for (let slot = 0; slot < SLOTS && hauls.size < 1; slot++) {   // one at a time
      const gen = generationOf(slot, t);
      const key = `${slot}:${gen}`;
      if (hauls.has(key) || claiming.has(key) || (taken[slot] && taken[slot].g >= gen)) continue;
      const b = barnaquleAt(slot, gen);
      if (b && Math.abs(b.x - me.x) < reach && Math.abs(b.y - me.y) < reach && Math.hypot(b.x - me.x, b.y - me.y) < reach) {
        hauls.set(key, { slot, gen, start: performance.now(), x: b.x, y: b.y, kind: b.kind, spin: b.spin });
      }
    }
    for (const [key, h] of hauls) {
      if (taken[h.slot] && taken[h.slot].g >= h.gen && !claiming.has(key)) { hauls.delete(key); continue; }   // someone else got it
      if (performance.now() - h.start >= HAUL_MS) { hauls.delete(key); collect(h.slot, h.gen); }
    }
  }
  function drawHauls(cam, w, h, time) {
    for (const hl of hauls.values()) {
      const p = Math.min(1, (performance.now() - hl.start) / HAUL_MS);
      const shipX = w / 2, shipY = h / 2;
      const bx = hl.x - cam.x + w / 2, by = hl.y - cam.y + h / 2;
      // first the net flies out (0-35%), then it's pulled in with the Barnaqule
      const out = Math.min(1, p / 0.35);
      const back = p < 0.35 ? 0 : (p - 0.35) / 0.65;
      const ease = back * back * (3 - 2 * back);
      const nx = p < 0.35 ? shipX + (bx - shipX) * out : bx + (shipX - bx) * ease;
      const ny = p < 0.35 ? shipY + (by - shipY) * out - Math.sin(out * Math.PI) * 30 : by + (shipY - by) * ease;
      // the rope
      g.strokeStyle = 'rgba(120, 85, 45, 0.9)';
      g.lineWidth = 1.5;
      g.beginPath();
      g.moveTo(shipX, shipY);
      g.quadraticCurveTo((shipX + nx) / 2, (shipY + ny) / 2 + 12, nx, ny);
      g.stroke();
      // fades out as it comes aboard
      g.globalAlpha = 1 - Math.max(0, (ease - 0.85) / 0.15);
      // the Barnaqule: floating until the net reaches it, then caught
      if (p >= 0.35) drawBarnaqule(nx, ny, hl.spin, hl.kind, time);
      else drawBarnaqule(bx, by, hl.spin, hl.kind, time);
      // the net: a round mesh with floats around the edge
      const rad = 8 + 10 * Math.min(1, out * 1.3);
      g.save();
      g.beginPath();
      g.arc(nx, ny, rad, 0, Math.PI * 2);
      g.clip();
      g.strokeStyle = 'rgba(245, 235, 210, 0.85)';
      g.lineWidth = 1;
      for (let k = -rad; k <= rad; k += 5) {
        g.beginPath(); g.moveTo(nx + k - rad, ny - rad); g.lineTo(nx + k + rad, ny + rad); g.stroke();
        g.beginPath(); g.moveTo(nx + k + rad, ny - rad); g.lineTo(nx + k - rad, ny + rad); g.stroke();
      }
      g.restore();
      g.strokeStyle = '#8b6a3e';
      g.lineWidth = 1.6;
      g.beginPath(); g.arc(nx, ny, rad, 0, Math.PI * 2); g.stroke();
      g.fillStyle = '#ff9f43';
      for (let k = 0; k < 6; k++) {
        const a = (k / 6) * Math.PI * 2 + time / 900;
        g.beginPath(); g.arc(nx + Math.cos(a) * rad, ny + Math.sin(a) * rad, 1.8, 0, Math.PI * 2); g.fill();
      }
      g.globalAlpha = 1;
    }
  }

  // Pick them up. A transaction, so if two ships arrive at once only one gets them.
  function board(c) {
    const key = `${c.slot}:${c.gen}`;
    boarding.add(key);
    const done = () => {
      boarding.delete(key);
      rescued[c.slot] = { g: c.gen, uid: ctx.profile.uid };
      takeAboard(c);
    };
    if (net && connected) {
      net.api.runTransaction(net.api.ref(net.db, `sea/rescued/${c.slot}`), (cur) => {
        if (cur && typeof cur.g === 'number' && cur.g >= c.gen) return undefined;   // someone got there first
        return { g: c.gen, uid: ctx.profile.uid };
      }).then((res) => { if (res.committed) done(); else boarding.delete(key); })
        .catch((e) => { pirateFail(e); done(); });   // can't share it: pick them up here at least
    } else {
      done();
      if (net) net.api.set(net.api.ref(net.db, `sea/rescued/${c.slot}`), { g: c.gen, uid: ctx.profile.uid }).catch(() => {});
    }
  }

  function startObjective(o) {
    o.expires = performance.now() + OBJECTIVE_MS;
    objectives.add(o);
    return o;
  }
  const secondsLeft = (o) => Math.max(0, Math.ceil((o.expires - performance.now()) / 1000));
  let shownSeconds = -1;
  function checkObjectives() {
    const t = performance.now();
    for (const o of [...objectives]) {
      if (t >= o.expires) { objectives.delete(o); o.fail(); }
    }
    // the countdown in the HUD
    if (mission && secondsLeft(mission) !== shownSeconds) { shownSeconds = secondsLeft(mission); updateHud(); }
  }

  function takeAboard(c) {
    if (me.dead || me.riders || !running) return;
    me.riders = c.people;
    const m = { people: c.people, ...pickDropOff(c.island) };
    // too slow: they jump off and swim for it, and the flag is gone
    m.fail = () => {
      if (mission !== m) return;
      me.riders = 0;
      mission = null;
      showBanner('Too late! They swam off');
      updateHud();
      sendPosition(true);
    };
    mission = startObjective(m);
    showBanner(c.people === 1 ? 'Castaway aboard!' : `${c.people} castaways aboard!`);
    updateHud();
    sendPosition(true);
  }

  // Somewhere else to take them: a random island, not one right next door,
  // landing on the side that faces you
  function pickDropOff(from) {
    const src = ISLAND_LIST[from];
    const all = ISLAND_LIST.map((_, i) => i).filter((i) => i !== from);
    const far = all.filter((i) => Math.hypot(ISLAND_LIST[i].x - src.x, ISLAND_LIST[i].y - src.y) > 1400);
    const options = far.length ? far : all;
    const island = options[Math.floor(Math.random() * options.length)];
    const isl = ISLAND_LIST[island];
    const ang = Math.atan2(me.y - isl.y, me.x - isl.x);
    const R = islandRadiusAt(isl, ang);
    return { island, ang, R, x: isl.x + Math.cos(ang) * R * 0.86, y: isl.y + Math.sin(ang) * R * 0.86 };
  }

  function deliver() {
    const n = RESCUE_MIN + Math.floor(Math.random() * (RESCUE_MAX - RESCUE_MIN + 1));
    effects.push({ kind: 'ashore', x: mission.x, y: mission.y, ang: mission.ang, people: mission.people, born: performance.now() });
    objectives.delete(mission);
    me.riders = 0;
    mission = null;
    showBanner(`Rescued! +${n}`);
    gain(n);
    updateHud();
    sendPosition(true);
  }

  // ----- collecting -----
  function collect(slot, gen) {
    const key = `${slot}:${gen}`;
    if (claiming.has(key)) return;
    claiming.add(key);
    const award = () => gain(1, (barnaquleAt(slot, gen) || {}).kind);
    // Count it straight away, then tell everyone else it's gone. (Waiting for
    // the database to answer first meant nothing counted when it was slow.)
    taken[slot] = { g: gen, uid: ctx.profile.uid };
    award();
    if (net) {
      net.api.set(net.api.ref(net.db, `sea/taken/${slot}`), { g: gen, uid: ctx.profile.uid }).catch(() => {});
    }
  }

  // Adds Barnaqules (1 for picking one up, more for sinking a pirate). They
  // count for your score straight away; they pop up on your ship, fly to the
  // counter, and only then show on it (and grow your ship, if it's time).
  function gain(n, kind) {
    me.count += n;
    flyToCounter(n, kind, me.voyage);
    saveBest();
  }
  function landed(n, voyage) {
    if (!running || voyage !== me.voyage) return;
    me.shown = Math.min(me.count, me.shown + n);
    const lvl = levelFor(me.shown);
    if (lvl > me.lvl && !me.dead) {
      me.hp = MAX_HP[lvl];   // a new ship: full health
      me.lvl = lvl;
      showBanner(`Level ${lvl}!`);
      sendPosition(true);
    }
    updateHud();
    const counter = el.querySelector('#hudCount');
    counter.classList.remove('bump');
    void counter.offsetWidth;
    counter.classList.add('bump');
  }

  // The pop-up: 1 to 3 Barnaqules show one by one. More pop up so quickly,
  // piled on each other, that you can't count them (at most 18 pictures;
  // together they're worth the whole amount).
  const flyers = el.querySelector('#seaFlyers');
  const FLY_MS = 1150;
  function flyToCounter(n, kind, voyage) {
    const sprites = barnaquleSprites();
    const boxRect = box.getBoundingClientRect();
    const iconRect = el.querySelector('#hudIcon').getBoundingClientRect();
    const tx = iconRect.left + iconRect.width / 2 - boxRect.left;
    const ty = iconRect.top + iconRect.height / 2 - boxRect.top;
    const sx = box.clientWidth / 2;          // your ship is always in the middle
    const sy = box.clientHeight / 2 - 6;
    const few = n <= 3;
    const count = few ? n : Math.min(n, 18);
    const pick = () => sprites[(few && kind !== undefined ? kind : Math.floor(Math.random() * sprites.length)) % sprites.length].url;
    const pieces = Array.from({ length: count }, (_, i) => ({
      i,
      worth: Math.floor(n / count) + (i < n % count ? 1 : 0),
      url: pick(),
      dx: few ? (i - (count - 1) / 2) * 34 : (Math.random() - 0.5) * 70,
      dy: few ? 0 : (Math.random() - 0.5) * 34,
      delay: few ? i * 110 : i * 38,
    }));
    const at = (x, y, sc) => `translate(${x}px, ${y}px) translate(-50%, -50%) scale(${sc})`;
    for (const p of pieces) {
      const node = document.createElement('div');
      node.className = 'sea-flyer';
      node.innerHTML = `<img src="${p.url}" alt="" width="52" height="46">`;
      flyers.appendChild(node);
      const { dx, dy, delay } = p;
      node.animate([
        { transform: at(sx, sy, 0.3), opacity: 0, offset: 0, easing: 'cubic-bezier(.2, 1.5, .4, 1)' },
        { transform: at(sx + dx, sy - 58 + dy, 1.1), opacity: 1, offset: 0.3 },
        { transform: at(sx + dx, sy - 64 + dy, 1), opacity: 1, offset: 0.45, easing: 'cubic-bezier(.55, 0, .35, 1)' },
        { transform: at(tx, ty, 0.4), opacity: 0.9, offset: 1 },
      ], { duration: FLY_MS, delay, fill: 'both' });
      // (a timer, not the animation's end, so it still counts in a hidden tab)
      setTimeout(() => { node.remove(); landed(p.worth, voyage); }, FLY_MS + delay);
    }
  }

  let savedBest = 0;   // the best already sent to the database this voyage
  function saveBest() {
    const score = me.count - me.free;   // free (dev button) Barnaqules don't count
    if (score <= best) return;
    best = score;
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
    el.querySelector('#hudCount').textContent = me.shown;
    el.querySelector('#hudLevel').textContent = me.lvl;
    // progress toward the next level, from the Barnaqules that have arrived
    const top = me.lvl >= MAX_LEVEL;
    const into = top ? 1 : (me.shown - needFor(me.lvl)) / (needFor(me.lvl + 1) - needFor(me.lvl));
    el.querySelector('#hudBar').style.width = `${Math.max(0, Math.min(1, into)) * 100}%`;
    el.querySelector('#hudBar').parentElement.title = top ? 'Top level!' : `${needFor(me.lvl + 1) - me.shown} more to level ${me.lvl + 1}`;
    el.querySelector('#hudHp').textContent = `${me.hp} / ${MAX_HP[me.lvl]}`;
    el.querySelector('#hudHpBar').style.width = `${(me.hp / MAX_HP[me.lvl]) * 100}%`;
    const gear = el.querySelector('#hudGear');
    gear.hidden = !me.hasNet;
    gear.textContent = 'Fishing net';
    const quest = el.querySelector('#hudMission');
    quest.hidden = !mission;
    if (mission) {
      const left = secondsLeft(mission);
      quest.innerHTML = `<span class="sea-flag-dot"></span>${mission.people === 1 ? '1 castaway' : `${mission.people} castaways`} aboard: sail to the green flag <span class="sea-timer${left <= 10 ? ' low' : ''}">${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}</span>`;
    }
    drawCannonMeter();
  }
  let meterState = '';
  function drawCannonMeter() {
    const spec = CANNONS[me.lvl];
    const box2 = el.querySelector('#hudCannons');
    if (!spec) {
      if (meterState !== 'none') { box2.innerHTML = '<span class="sea-cannon-locked">Cannons at level 3</span>'; meterState = 'none'; }
      return;
    }
    const ready = me.reload <= 0;
    const key = `${me.lvl}`;
    if (meterState !== key) {
      box2.innerHTML = `<div class="sea-hud-row"><span class="sea-hud-label">Cannons <kbd>Space</kbd></span><span class="sea-cannon-count">${spec.low ? `${spec.low * 2} small` : ''}${spec.low && spec.high ? ' + ' : ''}${spec.high ? `${spec.high * 2} big` : ''}</span></div>
        <div class="sea-hud-bar cannons"><span id="hudReload"></span></div>`;
      meterState = key;
    }
    const bar = box2.querySelector('#hudReload');
    bar.style.width = `${ready ? 100 : (1 - me.reload / spec.reload) * 100}%`;
    bar.classList.toggle('ready', ready);
  }
  updateHud();

  // ----- moving -----
  function step(dt) {
    life.update(dt, me, box.clientWidth, box.clientHeight);
    stepPirates(dt);
    updateBalls();
    if (me.reload > 0) { me.reload = Math.max(0, me.reload - dt); drawCannonMeter(); }
    if (words.length && performance.now() - saidAt >= SAY_MS) { words = []; sendPosition(true); }
    stepKraken();
    if (me.dead) { glideOthers(dt); return; }
    if (fishing) {
      // fishing: the ship stays put until the game ends
      me.speed = 0; me.kx = 0; me.ky = 0;
      fishing.step(dt);
      checkObjectives();
      glideOthers(dt);
      sendPosition(false);
      return;
    }
    if (keys.has(' ')) fire();   // hold Space to keep firing as the cannons reload
    const length = hullLength(me.lvl);
    const maxSpeed = maxSpeedOf(me.lvl);
    const turnRate = turnRateOf(me.lvl);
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

    let nx = me.x + Math.cos(me.a) * me.speed * dt + me.kx * dt;
    let ny = me.y + Math.sin(me.a) * me.speed * dt + me.ky * dt;
    // the push from bumping another ship dies away
    const fadeKick = Math.exp(-4 * dt);
    me.kx *= fadeKick;
    me.ky *= fadeKick;
    // other ships (and pirates): if you touch, you both bounce back a little.
    // Ships are treated as circles; each player's computer bounces its own ship.
    const myR = shipRadius(me.lvl);
    const bump = (ox, oy, olvl, key) => {
      const dx = nx - ox, dy = ny - oy;
      const d = Math.hypot(dx, dy) || 0.01;
      const min = myR + shipRadius(olvl);
      if (d >= min) return;
      const ux = dx / d, uy = dy / d;
      nx = ox + ux * min;            // out of the overlap
      ny = oy + uy * min;
      const t = performance.now();
      if (t - (bumpedAt.get(key) || 0) > 300) {
        bumpedAt.set(key, t);
        const kick = 110 + me.speed * 0.5;
        me.kx += ux * kick;
        me.ky += uy * kick;
        me.speed *= 0.35;
        splashBurst(ox + ux * shipRadius(olvl), oy + uy * shipRadius(olvl), 14);
      }
    };
    for (const [uid, o] of others) bump(o.x, o.y, o.lvl, uid);
    for (const [id, pr] of pirates) if (!pr.sunk) bump(pr.x, pr.y, pr.lvl, `p${id}`);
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
      if (b && Math.abs(b.x - me.x) < reach && Math.abs(b.y - me.y) < reach && Math.hypot(b.x - me.x, b.y - me.y) < reach) { hauls.delete(`${slot}:${gen}`); collect(slot, gen); }
    }
    checkRescue();
    checkNet();
    checkObjectives();
    if (shop) refreshShop();

    glideOthers(dt);
    sendPosition(false);
  }

  // other ships glide smoothly to their latest positions
  function glideOthers(dt) {
    const k = Math.min(1, dt * 8);
    for (const [uid, o] of others) {
      o.x += (o.tx - o.x) * k;
      o.y += (o.ty - o.y) * k;
      let da = o.ta - o.a;
      da = Math.atan2(Math.sin(da), Math.cos(da));
      o.a += da * k;
      if (performance.now() - o.seen > STALE) others.delete(uid);
    }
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
    // slow swells: wide, faint bands rolling across the sea
    g.lineCap = 'round';
    g.lineWidth = 34;
    g.strokeStyle = 'rgba(255,255,255,0.016)';
    const band = 240;
    const roll = (time / 40) % band;
    const b0 = Math.floor((cam.y - h / 2 - cam.x * 0.35) / band) - 2;
    for (let k = b0; k < b0 + (h + w * 0.35) / band + 5; k++) {
      g.beginPath();
      for (let sx = -40; sx <= w + 40; sx += 40) {
        const wx = cam.x - w / 2 + sx;
        const wy = k * band + roll + wx * 0.35 + Math.sin(wx / 160 + time / 1800) * 10;
        const sy = wy - cam.y + h / 2;
        if (sx === -40) g.moveTo(sx, sy); else g.lineTo(sx, sy);
      }
      g.stroke();
    }
    g.lineWidth = 2;
    for (let i = x0; i < x0 + w / cell + 3; i++) {
      for (let j = y0; j < y0 + h / cell + 3; j++) {
        const r = rng(hash(i, j, 7));
        const phase = r() * 6.28;
        // each little wave drifts, rises and fades on its own rhythm
        const glow = 0.5 + 0.5 * Math.sin(time / 1500 + phase);
        g.strokeStyle = `rgba(255,255,255,${(0.05 + glow * 0.15).toFixed(3)})`;
        const wx = i * cell + r() * cell + Math.sin(time / 2300 + phase) * 8;
        const wy = j * cell + r() * cell + Math.sin(time / 900 + phase) * 4;
        const sx = wx - cam.x + w / 2;
        const sy = wy - cam.y + h / 2;
        const s = (8 + r() * 9) * (0.8 + glow * 0.3);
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

  // A Barnaqule bobbing on the water (the pictures come from barnaqules.js)
  const BARNAQULE_SIZE = 0.72;   // how big they are on the water
  function drawBarnaqule(x, y, spin, kind, time) {
    const sp = barnaquleSprites()[kind % BARNAQULE_KINDS];
    const bob = Math.sin(time / 500 + spin * 3) * 2;
    const flip = spin > Math.PI ? -1 : 1;           // half of them face the other way
    // ripples around it
    g.strokeStyle = 'rgba(255,255,255,0.35)';
    g.lineWidth = 2;
    g.beginPath();
    g.ellipse(x, y + 9, 21 + Math.sin(time / 400 + spin) * 2, 8, 0, 0, Math.PI * 2);
    g.stroke();
    g.save();
    g.translate(x, y + bob);
    g.rotate(Math.sin(time / 1300 + spin) * 0.08);
    g.scale(flip * BARNAQULE_SIZE, BARNAQULE_SIZE);
    g.drawImage(sp.canvas, -sp.cx, -sp.cy, sp.w, sp.h);
    g.restore();
  }

  // ----- castaways -----
  const SHIRTS = ['#e8574a', '#f2c94c', '#4a90d9', '#7bc86c', '#c77dd8', '#f08c3a', '#ffffff'];
  const SKINS = ['#f3cfae', '#d9a273', '#a86b43', '#6e4428'];
  const HAIR = ['#2b1d14', '#5a3a22', '#c9a15a', '#1a1a1a', '#8a4a26'];
  // A little person seen from above, waving both arms
  function drawPerson(x, y, k, time, wave = true, size = 1) {
    const skin = SKINS[(k * 7) % SKINS.length];
    g.save();
    g.translate(x, y);
    g.scale(size, size);
    g.fillStyle = 'rgba(10, 30, 20, 0.25)';
    g.beginPath();
    g.ellipse(1.5, 2.5, 5, 3.5, 0, 0, Math.PI * 2);
    g.fill();
    const arm = wave ? Math.sin(time / 170 + k * 2.1) : -0.6;
    g.strokeStyle = skin;
    g.lineWidth = 1.9;
    g.lineCap = 'round';
    g.beginPath();
    g.moveTo(-3, -1); g.lineTo(-7.5, -5 - arm * 3.5);
    g.moveTo(3, -1); g.lineTo(7.5, -5 + arm * 3.5);
    g.stroke();
    g.fillStyle = SHIRTS[(k * 5 + 1) % SHIRTS.length];
    g.beginPath();
    g.ellipse(0, 0.5, 4, 4.6, 0, 0, Math.PI * 2);
    g.fill();
    g.strokeStyle = 'rgba(0,0,0,0.25)';
    g.lineWidth = 0.8;
    g.stroke();
    g.fillStyle = skin;
    g.beginPath();
    g.arc(0, -5.2, 3, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = HAIR[(k * 3) % HAIR.length];
    g.beginPath();
    g.arc(0, -5.6, 3, Math.PI * 1.05, Math.PI * 1.95);
    g.fill();
    g.restore();
  }
  // SOS dug into the ground: dark trenches with a shadowed edge and a
  // lighter lip, and little heaps of the dirt that was dug out
  function drawSOS(x, y, s, seed) {
    const r = rng(seed);
    g.save();
    g.font = `900 ${Math.round(26 * s)}px Inter, system-ui, sans-serif`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    // heaps of dug-out dirt around the letters
    const tw = g.measureText('SOS').width;
    for (let k = 0; k < 9; k++) {
      const px = x + (r() - 0.5) * (tw + 16 * s);
      const py = y + (r() < 0.5 ? -1 : 1) * (12 + r() * 6) * s;
      const pr = (1.6 + r() * 2) * s;
      // a lumpy little heap: a few clods together
      const clods = [[0, 0, 1], [pr * 0.9, pr * 0.2, 0.7], [-pr * 0.8, pr * 0.3, 0.6], [pr * 0.2, -pr * 0.5, 0.55]];
      g.fillStyle = 'rgba(70, 50, 25, 0.22)';
      for (const [cx, cy, cs] of clods) { g.beginPath(); g.arc(px + cx + 1, py + cy + 1.2, pr * cs, 0, Math.PI * 2); g.fill(); }
      g.fillStyle = '#9c7a4c';
      for (const [cx, cy, cs] of clods) { g.beginPath(); g.arc(px + cx, py + cy, pr * cs, 0, Math.PI * 2); g.fill(); }
      g.fillStyle = 'rgba(255, 238, 200, 0.3)';
      g.beginPath(); g.arc(px - pr * 0.25, py - pr * 0.35, pr * 0.45, 0, Math.PI * 2); g.fill();
    }
    g.fillStyle = 'rgba(255, 238, 200, 0.75)';   // the sunlit lip on the far side
    g.fillText('SOS', x + 1.6, y + 1.6);
    g.fillStyle = '#4f3a20';                     // the shadowed wall
    g.fillText('SOS', x, y);
    g.fillStyle = '#7d5f38';                     // the floor of the trench
    g.fillText('SOS', x + 1.1, y + 1.1);
    g.restore();
  }
  // A lean-to: a roof of leaves on sticks
  function drawShelter(x, y, ang) {
    g.save();
    g.translate(x, y);
    g.rotate(ang);
    g.fillStyle = 'rgba(10, 30, 20, 0.25)';
    g.fillRect(-7, -11, 18, 24);
    const roof = g.createLinearGradient(-9, 0, 9, 0);
    roof.addColorStop(0, '#7f9a3c');
    roof.addColorStop(1, '#b9a35a');
    g.fillStyle = roof;
    g.beginPath();
    g.moveTo(-9, -12); g.lineTo(9, -10); g.lineTo(9, 10); g.lineTo(-9, 12);
    g.closePath();
    g.fill();
    g.strokeStyle = 'rgba(70, 60, 25, 0.55)';
    g.lineWidth = 1;
    for (let k = -8; k <= 8; k += 4) { g.beginPath(); g.moveTo(-9, k); g.lineTo(9, k * 0.85); g.stroke(); }
    g.strokeStyle = '#6b4a2b';
    g.lineWidth = 2;
    g.beginPath(); g.moveTo(-9, -13); g.lineTo(-9, 13); g.stroke();   // the ridge pole
    g.restore();
  }
  // A campfire: a ring of stones, crossed logs and a flickering flame
  function drawFire(x, y, time) {
    const glow = g.createRadialGradient(x, y, 0, x, y, 26);
    glow.addColorStop(0, `rgba(255, 170, 60, ${0.35 + Math.sin(time / 90) * 0.06})`);
    glow.addColorStop(1, 'rgba(255, 140, 40, 0)');
    g.fillStyle = glow;
    g.beginPath(); g.arc(x, y, 26, 0, Math.PI * 2); g.fill();
    g.fillStyle = '#8c857b';
    for (let k = 0; k < 8; k++) {
      const a = (k / 8) * Math.PI * 2;
      g.beginPath(); g.arc(x + Math.cos(a) * 8, y + Math.sin(a) * 8, 2.4, 0, Math.PI * 2); g.fill();
    }
    g.strokeStyle = '#5e3c1f';
    g.lineWidth = 2.6;
    g.lineCap = 'round';
    g.beginPath(); g.moveTo(x - 6, y - 4); g.lineTo(x + 6, y + 4); g.moveTo(x - 6, y + 4); g.lineTo(x + 6, y - 4); g.stroke();
    const f = 1 + Math.sin(time / 70) * 0.15 + Math.sin(time / 43) * 0.1;
    g.fillStyle = '#ff7a2e';
    g.beginPath(); g.arc(x, y, 5 * f, 0, Math.PI * 2); g.fill();
    g.fillStyle = '#ffd35c';
    g.beginPath(); g.arc(x + Math.sin(time / 60), y, 2.8 * f, 0, Math.PI * 2); g.fill();
    // a wisp of smoke
    for (let k = 0; k < 3; k++) {
      const p = ((time / 1400) + k / 3) % 1;
      g.fillStyle = `rgba(220, 220, 220, ${0.35 * (1 - p)})`;
      g.beginPath(); g.arc(x + p * 14 + Math.sin(time / 500 + k) * 3, y - p * 26, 3 + p * 7, 0, Math.PI * 2); g.fill();
    }
  }
  // A camp on a beach: (u, v) are along the shore and out to sea
  function campPoint(c, sx, sy, u, v) {
    const ox = Math.cos(c.ang), oy = Math.sin(c.ang);
    return [sx - oy * u + ox * v, sy + ox * u + oy * v];
  }
  // A "!" bubble over a quest
  function drawQuestMark(x, y, fill, edge, text) {
    g.fillStyle = fill;
    g.strokeStyle = edge;
    g.lineWidth = 2;
    g.beginPath(); g.arc(x, y, 9, 0, Math.PI * 2); g.fill(); g.stroke();
    g.fillStyle = text;
    g.font = '900 13px Inter, system-ui, sans-serif';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText('!', x, y + 0.5);
    g.textBaseline = 'alphabetic';
  }
  // Buried treasure: an X dug into the ground, with any mix of a shovel
  // stuck in the ground, a skull, and a few gold coins around it
  function drawTreasure(c, sx, sy, time) {
    const inland = -Math.min(14, c.R * 0.06);    // on the sand, clear of the trees
    const [x, y] = campPoint(c, sx, sy, 0, inland);
    const r = rng(c.look + 77);
    // the X: a dug trench (lip, shadowed wall, floor) like the SOS
    const s = 1.3 * Math.max(0.8, Math.min(1, c.R / 160));
    const cross = (dx, dy, color, width) => {
      g.strokeStyle = color;
      g.lineWidth = width;
      g.lineCap = 'round';
      g.beginPath();
      g.moveTo(x - 11 * s + dx, y - 11 * s + dy); g.lineTo(x + 11 * s + dx, y + 11 * s + dy);
      g.moveTo(x + 11 * s + dx, y - 11 * s + dy); g.lineTo(x - 11 * s + dx, y + 11 * s + dy);
      g.stroke();
    };
    cross(1.4, 1.4, 'rgba(255, 238, 200, 0.75)', 6 * s);
    cross(0, 0, '#5a2a18', 6 * s);
    cross(0.9, 0.9, '#8a4a2a', 3.6 * s);
    // a heap of dug-up dirt
    g.fillStyle = '#9c7a4c';
    for (const [dx, dy, rr] of [[20, 6, 4], [23, 3, 3], [18, 9, 3]]) { g.beginPath(); g.arc(x + dx * s, y + dy * s, rr * s, 0, Math.PI * 2); g.fill(); }
    if (c.fire) {   // a shovel stuck in the ground, leaning
      const bx = x - 26 * s, by = y + 2 * s;
      g.fillStyle = 'rgba(10, 30, 20, 0.25)';
      g.beginPath(); g.ellipse(bx + 8, by + 2, 12, 3, 0.3, 0, Math.PI * 2); g.fill();
      g.strokeStyle = '#8b5a2e'; g.lineWidth = 2.6; g.lineCap = 'round';
      g.beginPath(); g.moveTo(bx, by - 3); g.lineTo(bx + 8, by - 22); g.stroke();
      g.beginPath(); g.moveTo(bx + 4.5, by - 23.5); g.lineTo(bx + 11.5, by - 20.5); g.stroke();   // the grip
      g.fillStyle = '#9aa5ad';
      g.beginPath(); g.moveTo(bx - 4, by - 4); g.lineTo(bx + 4, by - 1); g.lineTo(bx + 2, by + 4); g.lineTo(bx - 4, by + 2); g.closePath(); g.fill();
    }
    if (c.sos) {   // a skull
      const kx = x + 22 * s, ky = y - 12 * s;
      g.fillStyle = '#f1ece0';
      g.beginPath(); g.arc(kx, ky, 5, 0, Math.PI * 2); g.fill();
      g.fillRect(kx - 3, ky + 2, 6, 4.5);
      g.fillStyle = '#2b2620';
      g.beginPath(); g.arc(kx - 2, ky - 0.5, 1.5, 0, Math.PI * 2); g.arc(kx + 2, ky - 0.5, 1.5, 0, Math.PI * 2); g.fill();
      g.fillRect(kx - 0.5, ky + 1.6, 1, 1.4);
      g.strokeStyle = '#2b2620'; g.lineWidth = 0.7;
      g.beginPath(); g.moveTo(kx - 1.5, ky + 4); g.lineTo(kx - 1.5, ky + 6.5); g.moveTo(kx + 1.5, ky + 4); g.lineTo(kx + 1.5, ky + 6.5); g.stroke();
    }
    if (c.shelter) {   // gold coins scattered about
      for (let k = 0; k < 6; k++) {
        const ang = Math.PI * 0.2 + r() * Math.PI * 0.9, d = (17 + r() * 9) * s;   // mostly below the X
        const cx = x + Math.cos(ang) * d, cy = y + Math.sin(ang) * d * 0.8;
        g.fillStyle = '#b8860b';
        g.beginPath(); g.ellipse(cx + 0.6, cy + 0.6, 3, 2.4, 0, 0, Math.PI * 2); g.fill();
        g.fillStyle = '#f2c94c';
        g.beginPath(); g.ellipse(cx, cy, 3, 2.4, 0, 0, Math.PI * 2); g.fill();
        if ((Math.floor(time / 400) + k) % 6 === 0) {   // a glint now and then
          g.fillStyle = '#fffbe0';
          g.beginPath(); g.arc(cx - 1, cy - 0.8, 1.1, 0, Math.PI * 2); g.fill();
        }
      }
    }
    return [x, y];
  }

  // A little fishing boat bobbing off the beach, with someone fishing from it
  function drawFishingBoat(c, sx, sy, time) {
    const ang = c.ang + Math.PI / 2 + Math.sin(time / 900 + c.look) * 0.06;   // side-on to the shore
    // ripples
    g.strokeStyle = 'rgba(255,255,255,0.35)';
    g.lineWidth = 2;
    g.beginPath(); g.ellipse(sx, sy + 2, 34 + Math.sin(time / 400) * 2, 14, ang, 0, Math.PI * 2); g.stroke();
    // the fishing line out to a float
    const fx = sx + Math.cos(c.ang) * 46, fy = sy + Math.sin(c.ang) * 46 + Math.sin(time / 350) * 2;
    g.strokeStyle = 'rgba(240,240,240,0.8)';
    g.lineWidth = 1;
    const tipX = sx + Math.cos(c.ang) * 22, tipY = sy + Math.sin(c.ang) * 22 - 6;
    g.beginPath(); g.moveTo(tipX, tipY); g.quadraticCurveTo((tipX + fx) / 2, (tipY + fy) / 2 + 6, fx, fy); g.stroke();
    g.fillStyle = '#e8473c';
    g.beginPath(); g.arc(fx, fy, 2.6, 0, Math.PI * 2); g.fill();
    g.save();
    g.translate(sx, sy);
    g.rotate(ang);
    g.fillStyle = 'rgba(8, 40, 60, 0.3)';
    g.beginPath(); g.ellipse(2, 3, 25, 10, 0, 0, Math.PI * 2); g.fill();
    // the hull
    g.fillStyle = '#7a4a24';
    g.beginPath(); g.moveTo(-24, 0); g.quadraticCurveTo(-20, -10, 0, -10); g.quadraticCurveTo(18, -10, 26, 0); g.quadraticCurveTo(18, 10, 0, 10); g.quadraticCurveTo(-20, 10, -24, 0); g.fill();
    g.fillStyle = '#b07a43';
    g.beginPath(); g.moveTo(-20, 0); g.quadraticCurveTo(-17, -7, 0, -7); g.quadraticCurveTo(15, -7, 21, 0); g.quadraticCurveTo(15, 7, 0, 7); g.quadraticCurveTo(-17, 7, -20, 0); g.fill();
    g.strokeStyle = '#7a4a24'; g.lineWidth = 1.5;
    g.beginPath(); g.moveTo(-6, -7); g.lineTo(-6, 7); g.moveTo(8, -7); g.lineTo(8, 7); g.stroke();
    // a bucket
    g.fillStyle = '#4a90d9'; g.beginPath(); g.arc(14, 0, 3, 0, Math.PI * 2); g.fill();
    g.restore();
    // the fisherman (upright), with a rod over the side
    drawPerson(sx, sy, c.look + 4, time, false, 0.9);
    g.strokeStyle = '#5a3a22'; g.lineWidth = 1.6;
    g.beginPath(); g.moveTo(sx, sy - 2); g.lineTo(tipX, tipY); g.stroke();
  }

  // A pop-up market stand: a striped awning over a counter of goods, a
  // shopkeeper behind it, and a pennant on top. Colours vary (MARKET_COLORS).
  function drawMarket(c, sx, sy, time) {
    const [awning, stripe, trim] = MARKET_COLORS[c.look % MARKET_COLORS.length];
    const inland = -Math.min(30, c.R * 0.12);
    const [x, y] = campPoint(c, sx, sy, 0, inland);
    const W2 = 26, D = 20;
    g.save();
    g.translate(x, y);
    g.scale(1.35, 1.35);
    g.fillStyle = 'rgba(10, 30, 20, 0.28)';
    g.fillRect(-W2 + 4, -D + 6, W2 * 2, D * 2);
    // the counter, with goods on it
    g.fillStyle = '#b07a43';
    g.fillRect(-W2 + 2, 6, W2 * 2 - 4, 12);
    g.strokeStyle = '#6b4424';
    g.lineWidth = 1.2;
    g.strokeRect(-W2 + 2, 6, W2 * 2 - 4, 12);
    const goods = ['#ff6b5e', '#ffd23f', '#7bc86c', '#ff9f43', '#c77dd8', '#4a90d9'];
    for (let k = 0; k < 6; k++) {
      g.fillStyle = goods[(k + c.look) % goods.length];
      g.beginPath(); g.arc(-W2 + 8 + k * 8, 11 + (k % 2) * 3, 2.6, 0, Math.PI * 2); g.fill();
    }
    // the striped awning, with a scalloped front edge
    for (let k = 0; k < 6; k++) {
      g.fillStyle = k % 2 ? stripe : awning;
      g.fillRect(-W2 + (k * W2 * 2) / 6, -D, (W2 * 2) / 6 + 0.5, D);
      g.beginPath();
      g.arc(-W2 + ((k + 0.5) * W2 * 2) / 6, 0, W2 / 6, 0, Math.PI);
      g.fill();
    }
    g.strokeStyle = trim;
    g.lineWidth = 1.5;
    g.strokeRect(-W2, -D, W2 * 2, D);
    // the shopkeeper beside the counter, waving you over
    drawPerson(W2 + 7, 10, c.look + 2, time);
    // a pennant on top
    g.strokeStyle = '#5a3a22';
    g.lineWidth = 1.6;
    g.beginPath(); g.moveTo(0, -D); g.lineTo(0, -D - 16); g.stroke();
    const wave = Math.sin(time / 220) * 2;
    g.fillStyle = stripe === '#fff6e6' ? trim : stripe;
    g.beginPath(); g.moveTo(0, -D - 16); g.quadraticCurveTo(7, -D - 15 + wave, 13, -D - 12); g.lineTo(0, -D - 9); g.closePath(); g.fill();
    g.restore();
  }
  // a market on the minimap: a little storefront (a scalloped awning over a
  // shop with a door and a window), in white with the stand's colour
  function drawMarketIcon(c2, x, y, colors) {
    c2.save();
    c2.translate(x, y);
    c2.lineJoin = 'round';
    const shop = () => {
      c2.beginPath();
      // awning: wider at the bottom, with a scalloped edge
      c2.moveTo(-3.6, -5.5); c2.lineTo(3.6, -5.5); c2.lineTo(5.5, -1.2);
      for (let k = 0; k < 4; k++) { const cx = 4.125 - k * 2.75; c2.arc(cx, -1.2, 1.375, 0, Math.PI); }
      c2.closePath();
      c2.rect(-4.3, 0.4, 8.6, 5.1);   // the shop
    };
    shop();
    c2.strokeStyle = 'rgba(5, 25, 40, 0.85)';
    c2.lineWidth = 2;
    c2.stroke();
    c2.fillStyle = '#ffffff';
    c2.fill();
    // awning stripes in the stand's colour
    c2.fillStyle = colors[0];
    for (const sx of [-2.8, 0.7, 4.1]) {
      c2.beginPath(); c2.moveTo(sx - 1.6, -5.5); c2.lineTo(sx - 0.3, -5.5); c2.lineTo(sx + 0.4, -1.2); c2.lineTo(sx - 1.4, -1.2); c2.closePath(); c2.fill();
    }
    // door and window
    c2.fillStyle = 'rgba(5, 25, 40, 0.9)';
    c2.fillRect(-3, 2.2, 2.2, 3.3);
    c2.fillRect(0.9, 2.2, 2.2, 1.9);
    c2.restore();
  }

  function drawCamps(cam, w, h, time) {
    for (const c of activeCamps()) {
      const sx = c.x - cam.x + w / 2;
      const sy = c.y - cam.y + h / 2;
      if (sx < -150 || sy < -150 || sx > w + 150 || sy > h + 150) continue;
      g.globalAlpha = c.fade;
      if (c.kind === 'fishing') {
        if (c.left < 10000) g.globalAlpha = c.fade * (0.35 + 0.65 * Math.abs(Math.sin(time / 160)));
        drawFishingBoat(c, sx, sy, time);
        drawQuestMark(sx, sy - 34 + Math.sin(time / 300) * 3, '#7fd8ff', '#14506e', '#0b3a52');
        g.globalAlpha = 1;
        continue;
      }
      if (c.kind === 'treasure') {
        if (c.left < 10000) g.globalAlpha = c.fade * (0.35 + 0.65 * Math.abs(Math.sin(time / 160)));
        const [tx, ty] = drawTreasure(c, sx, sy, time);
        drawQuestMark(tx, ty - 38 + Math.sin(time / 300) * 3, '#ff5a4a', '#7a1a12', '#ffffff');   // above the X
        g.globalAlpha = 1;
        continue;
      }
      if (c.kind === 'market') {
        if (c.left < 10000) g.globalAlpha = c.fade * (0.35 + 0.65 * Math.abs(Math.sin(time / 160)));
        drawMarket(c, sx, sy, time);
        // a bubble with a Barnaqule in it, beside the stand
        const [bx, byBase] = campPoint(c, sx, sy, 0, 26);
        const by = byBase - 8 + Math.sin(time / 300) * 3;
        g.fillStyle = '#ffffff';
        g.strokeStyle = MARKET_COLORS[c.look % MARKET_COLORS.length][2];
        g.lineWidth = 2;
        g.beginPath(); g.arc(bx, by, 11, 0, Math.PI * 2); g.fill(); g.stroke();
        const sp = barnaquleSprites()[0];
        g.drawImage(sp.canvas, bx - 11, by - 11, 22, 22 * sp.h / sp.w);
        g.globalAlpha = 1;
        continue;
      }
      const inland = -Math.min(38, c.R * 0.16);
      if (c.sos) { const [x, y] = campPoint(c, sx, sy, 0, inland * 1.7); drawSOS(x, y, Math.max(0.6, Math.min(1, c.R / 170)), c.look + 11); }
      if (c.shelter) { const [x, y] = campPoint(c, sx, sy, 30, inland); drawShelter(x, y, c.ang); }
      if (c.fire) { const [x, y] = campPoint(c, sx, sy, -28, inland * 0.8); drawFire(x, y, time); }
      for (let k = 0; k < c.people; k++) {
        const [x, y] = campPoint(c, sx, sy, (k - (c.people - 1) / 2) * 12, 3);
        drawPerson(x, y, k + c.look, time);
      }
      // a "!" bubble beside them, on the sea side (clear of the camp)
      const [bx, byBase] = campPoint(c, sx, sy, 0, 24);
      const by = byBase - 8 + Math.sin(time / 300) * 3;
      if (c.left < 10000) g.globalAlpha = c.fade * (0.35 + 0.65 * Math.abs(Math.sin(time / 160)));
      g.fillStyle = '#ffd23f';
      g.strokeStyle = '#7a4b10';
      g.lineWidth = 2;
      g.beginPath(); g.arc(bx, by, 9, 0, Math.PI * 2); g.fill(); g.stroke();
      g.fillStyle = '#5a2e08';
      g.font = '900 13px Inter, system-ui, sans-serif';
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillText('!', bx, by + 0.5);
      g.textBaseline = 'alphabetic';
      g.globalAlpha = 1;
    }
  }
  // Where to take the castaways: a green flag on the beach, and a ring in the water
  function drawDropOff(cam, w, h, time) {
    if (!mission) return;
    const sx = mission.x - cam.x + w / 2;
    const sy = mission.y - cam.y + h / 2;
    if (sx > -120 && sy > -120 && sx < w + 120 && sy < h + 120) {
      const [rx, ry] = campPoint(mission, sx, sy, 0, mission.R * 0.14 + 34);
      const pulse = (time / 1200) % 1;
      g.strokeStyle = `rgba(120, 255, 150, ${0.8 * (1 - pulse)})`;
      g.lineWidth = 3;
      g.beginPath(); g.ellipse(rx, ry, 18 + pulse * 30, 11 + pulse * 18, 0, 0, Math.PI * 2); g.stroke();
      g.strokeStyle = '#5a3a22';
      g.lineWidth = 2.5;
      g.beginPath(); g.moveTo(sx, sy); g.lineTo(sx, sy - 34); g.stroke();
      const wave = Math.sin(time / 200) * 3;
      g.fillStyle = '#3fd46a';
      g.strokeStyle = '#1e7a3a';
      g.lineWidth = 1.5;
      g.beginPath(); g.moveTo(sx, sy - 34); g.quadraticCurveTo(sx + 12, sy - 32 + wave, sx + 24, sy - 28); g.lineTo(sx, sy - 21); g.closePath(); g.fill(); g.stroke();
      return;
    }
    // off the screen: a green arrow circling your ship, pointing the way
    // (around the ship, not at the screen's edge, where the HUD and map are)
    const ang = Math.atan2(sy - h / 2, sx - w / 2);
    const k = hullLength(me.lvl) * 0.6 + 70 + Math.sin(time / 250) * 4;
    const px = w / 2 + Math.cos(ang) * k;
    const py = h / 2 + Math.sin(ang) * k;
    g.save();
    g.translate(px, py);
    g.rotate(ang);
    g.fillStyle = '#3fd46a';
    g.strokeStyle = 'rgba(10, 40, 20, 0.7)';
    g.lineWidth = 2;
    g.beginPath(); g.moveTo(16, 0); g.lineTo(-8, -11); g.lineTo(-3, 0); g.lineTo(-8, 11); g.closePath(); g.fill(); g.stroke();
    g.restore();
  }

  // A speech bubble above a ship
  function drawBubble(x, y, lvl, list, born) {
    if (!list.length) return;
    const text = list.join(' ');
    const top = y - (Math.max(460, VIEW_H[lvl]) / 2) * SHIP_SCALE[lvl] - 6;   // just above the ship, whichever way it points
    g.save();
    g.font = '800 14px Inter, system-ui, sans-serif';
    const bw = g.measureText(text).width + 20;
    const bh = 26;
    const p = Math.min(1, (performance.now() - born) / 220);
    const sc = p < 1 ? 0.5 + 0.5 * (1 + 2.2 * Math.pow(p - 1, 3) + 1.2 * Math.pow(p - 1, 2)) : 1;   // pops in
    g.translate(x, top);
    g.scale(sc, sc);
    const r = 10, x0 = -bw / 2, y0 = -bh - 8;
    g.beginPath();
    g.moveTo(x0 + r, y0);
    g.arcTo(x0 + bw, y0, x0 + bw, y0 + bh, r);
    g.arcTo(x0 + bw, y0 + bh, x0, y0 + bh, r);
    g.lineTo(6, y0 + bh); g.lineTo(0, 0); g.lineTo(-6, y0 + bh);   // the tail
    g.arcTo(x0, y0 + bh, x0, y0, r);
    g.arcTo(x0, y0, x0 + bw, y0, r);
    g.closePath();
    g.fillStyle = 'rgba(255, 255, 255, 0.95)';
    g.shadowColor = 'rgba(0, 20, 35, 0.35)';
    g.shadowBlur = 8;
    g.shadowOffsetY = 2;
    g.fill();
    g.shadowColor = 'transparent';
    g.fillStyle = '#17364a';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText(text, 0, y0 + bh / 2 + 1);
    g.restore();
  }

  // ----- wakes -----
  // Moving ships throw up splashes at the back and along the sides. Each one
  // drifts out, spreads and fades away, so a fast ship leaves a long trail.
  function spawnWake(key, x, y, a, lvl, moving, dt) {
    if (moving < 0.05) return;
    let wait = (wakeTimers.get(key) || 0) - dt;
    const length = hullLength(lvl);
    const every = 0.024 / Math.max(0.3, moving);
    const cos = Math.cos(a), sin = Math.sin(a);
    while (wait <= 0) {
      wait += every;
      const grow = 0.7 + length / 220;
      for (const side of [-1, 1]) {
        // at the back corners: a few drops, pushed outward and left behind
        const drops = 1 + Math.floor(Math.random() * 2);
        for (let k = 0; k < drops; k++) {
          const back = -length * (0.3 + Math.random() * 0.14);
          const out = side * beam(lvl) * (0.12 + Math.random() * 0.26);
          const spread = side * (10 + Math.random() * 34) * moving;
          foam.push({
            x: x + cos * back - sin * out,
            y: y + sin * back + cos * out,
            vx: -sin * spread - cos * (6 + Math.random() * 14),
            vy: cos * spread - sin * (6 + Math.random() * 14),
            born: performance.now(),
            life: 700 + Math.random() * 1100 + length * 4,
            size: (0.9 + Math.random() * 2.4) * grow,
          });
        }
      }
      // churned white water right behind the stern
      const back = -length * (0.42 + Math.random() * 0.1);
      const out = (Math.random() - 0.5) * beam(lvl) * 0.3;
      foam.push({
        x: x + cos * back - sin * out, y: y + sin * back + cos * out,
        vx: (Math.random() - 0.5) * 16, vy: (Math.random() - 0.5) * 16,
        born: performance.now(), life: 500 + Math.random() * 600, size: (2.2 + Math.random() * 2.5) * grow, churn: true,
      });
      // spray thrown off the bow now and then, when going fast
      if (moving > 0.6 && Math.random() < 0.35) {
        const side = Math.random() < 0.5 ? -1 : 1;
        const fwd = length * 0.3;
        const out = side * beam(lvl) * 0.3;
        foam.push({
          x: x + cos * fwd - sin * out, y: y + sin * fwd + cos * out,
          vx: -sin * side * 40, vy: cos * side * 40,
          born: performance.now(), life: 500 + Math.random() * 400, size: 1.2 + Math.random() * 1.5,
        });
      }
    }
    wakeTimers.set(key, wait);
    if (foam.length > 900) foam.splice(0, foam.length - 900);
  }
  // A ring of spray (ships bumping into each other)
  function splashBurst(x, y, n) {
    for (let k = 0; k < n; k++) {
      const ang = Math.random() * Math.PI * 2;
      const sp = 30 + Math.random() * 60;
      foam.push({ x, y, vx: Math.cos(ang) * sp, vy: Math.sin(ang) * sp, born: performance.now(), life: 600 + Math.random() * 500, size: 1.5 + Math.random() * 2.5 });
    }
  }
  function drawFoam(cam, w, h, dt) {
    const t = performance.now();
    let keep = 0;
    for (const f of foam) {
      const p = (t - f.born) / f.life;
      if (p >= 1) continue;
      foam[keep++] = f;
      const slow = Math.exp(-2.5 * dt);
      f.x += f.vx * dt; f.y += f.vy * dt;
      f.vx *= slow; f.vy *= slow;
      const sx = f.x - cam.x + w / 2, sy = f.y - cam.y + h / 2;
      if (sx < -20 || sy < -20 || sx > w + 20 || sy > h + 20) continue;
      // a bright splash that spreads into a soft patch of foam and fades
      const r = f.size * (1 + p * (f.churn ? 1.4 : 2.4));
      const a = p < 0.25 ? 0.85 - p * 1.2 : 0.55 * (1 - p) * (1 - p) + 0.02;
      g.fillStyle = `rgba(255, 255, 255, ${a * (f.churn ? 0.7 : 1)})`;
      g.beginPath(); g.arc(sx, sy, r, 0, Math.PI * 2); g.fill();
      if (p > 0.25 && !f.churn) {
        g.strokeStyle = `rgba(235, 248, 255, ${0.25 * (1 - p)})`;
        g.lineWidth = 0.8;
        g.stroke();
      }
    }
    foam.length = keep;
  }

  function drawShip(x, y, a, lvl, name, mine, time, moving = 1, hp = null, blink = false, pirate = false, maxHp = null, riders = 0) {
    const img = pirate ? pirateImages[lvl] : shipImages[lvl];
    const length = hullLength(lvl);
    const scale = SHIP_SCALE[lvl];
    g.save();
    g.translate(x, y);
    g.save();
    g.rotate(a + Math.PI / 2);                // pictures point up; a = 0 means east
    g.rotate(Math.sin(time / 700 + x) * 0.02);
    if (img && img.complete && img.naturalWidth) g.drawImage(img, -230 * scale, -VIEW_H[lvl] / 2 * scale, 460 * scale, VIEW_H[lvl] * scale);
    else { g.fillStyle = '#8b5a2e'; g.fillRect(-length * 0.2, -length / 2, length * 0.4, length); }
    // castaways aboard, toward the back of the ship
    for (let k = 0; k < riders; k++) drawPerson((k - (riders - 1) / 2) * 7, length * 0.2, k, time, true, 0.7);
    g.restore();
    // name under the ship
    g.font = `700 ${mine ? 13 : 12}px Inter, system-ui, sans-serif`;
    g.textAlign = 'center';
    g.lineWidth = 4;
    g.strokeStyle = 'rgba(10,30,45,0.75)';
    g.fillStyle = pirate ? '#ff6b5e' : mine ? '#ffe08a' : '#ffffff';
    // below the ship, whichever way it's pointing (and below any wings)
    const ny = Math.abs(Math.sin(a)) * length * 0.5 + Math.abs(Math.cos(a)) * 190 * scale + 14;
    g.strokeText(name, 0, ny);
    g.fillText(name, 0, ny);
    // health bar under the name
    if (hp !== null && hp !== undefined) {
      const max = maxHp || MAX_HP[lvl];
      const bw = 34 + lvl * 7;
      const frac = Math.max(0, Math.min(1, hp / max));
      g.fillStyle = 'rgba(10,30,45,0.7)';
      g.fillRect(-bw / 2 - 1.5, ny + 5, bw + 3, 7);
      g.fillStyle = frac > 0.5 ? '#5fd36a' : frac > 0.25 ? '#f2c94c' : '#ef5a4a';
      g.fillRect(-bw / 2, ny + 6.5, bw * frac, 4);
      // little marks for each high-powered hit it can take
      g.fillStyle = 'rgba(10,30,45,0.55)';
      for (let k = 2; k < max; k += 2) g.fillRect(-bw / 2 + (bw * k) / max - 0.5, ny + 6.5, 1, 4);
    }
    g.restore();
  }

  function drawBall(b, cam, w, h) {
    const x = b.x - cam.x + w / 2;
    const y = b.y - cam.y + h / 2;
    if (x < -30 || y < -30 || x > w + 30 || y > h + 30 || (now() - b.t0) < 0) return;
    const lift = Math.sin(Math.PI * Math.min(1, b.progress || 0));   // up in an arc, down at the end
    g.fillStyle = 'rgba(0, 20, 35, 0.3)';
    g.beginPath();
    g.ellipse(x + 3, y + 4, b.radius * 0.9, b.radius * 0.6, 0, 0, Math.PI * 2);
    g.fill();
    const r = b.radius * (1 + lift * 0.45);
    const grad = g.createRadialGradient(x - r * 0.35, y - r * 0.35 - lift * 6, 0.5, x, y - lift * 6, r);
    grad.addColorStop(0, b.kind === 'high' ? '#8c8c92' : '#77777d');
    grad.addColorStop(1, '#1d1d21');
    g.fillStyle = grad;
    g.beginPath();
    g.arc(x, y - lift * 6, r, 0, Math.PI * 2);
    g.fill();
  }

  function drawEffects(cam, w, h, time) {
    const t = performance.now();
    for (let i = effects.length - 1; i >= 0; i--) {
      const e = effects[i];
      const age = (t - e.born) / 1000;
      const x = e.x - cam.x + w / 2;
      const y = e.y - cam.y + h / 2;
      const life2 = e.kind === 'sinking' ? 2.2 : e.kind === 'smoke' ? 1.1 : e.kind === 'impact' || e.kind === 'ashore' ? 6 : 1;
      if (age > life2) { effects.splice(i, 1); continue; }
      if (x < -150 || y < -150 || x > w + 150 || y > h + 150) continue;
      const p = age / life2;
      const big = e.big ? 1.5 : 1;
      if (e.kind === 'ashore') {
        // the castaways you brought in, waving goodbye on the beach
        g.globalAlpha = Math.min(1, (1 - p) * 5);
        for (let k = 0; k < e.people; k++) {
          const [px, py] = campPoint(e, x, y, (k - (e.people - 1) / 2) * 12, -4);
          drawPerson(px, py, k + 3, time);
        }
        g.globalAlpha = 1;
      } else if (e.kind === 'splash') {
        // a column of white water, then rings spreading out
        for (let k = 0; k < 2; k++) {
          const rp = Math.max(0, p - k * 0.18);
          g.strokeStyle = `rgba(255,255,255,${0.7 * (1 - rp)})`;
          g.lineWidth = 2.5 - k;
          g.beginPath();
          g.ellipse(x, y, (6 + rp * 34) * big, (4 + rp * 22) * big, 0, 0, Math.PI * 2);
          g.stroke();
        }
        if (p < 0.6) {
          for (let k = 0; k < 10; k++) {
            const ang = (k / 10) * Math.PI * 2 + e.x;
            const d = (p * 34 + (k % 3) * 3) * big;
            const up = Math.sin(Math.min(1, p / 0.6) * Math.PI) * 10 * big;
            g.fillStyle = `rgba(235,247,255,${0.9 * (1 - p / 0.6)})`;
            g.beginPath();
            g.arc(x + Math.cos(ang) * d, y + Math.sin(ang) * d * 0.6 - up, 2.2 * big, 0, Math.PI * 2);
            g.fill();
          }
          g.fillStyle = `rgba(255,255,255,${0.8 * (1 - p / 0.6)})`;
          g.beginPath();
          g.arc(x, y, (7 - p * 6) * big, 0, Math.PI * 2);
          g.fill();
        }
      } else if (e.kind === 'hit') {
        // a flash, flying splinters, then smoke
        if (p < 0.25) {
          const fr = (1 - p / 0.25);
          const grad = g.createRadialGradient(x, y, 0, x, y, 26 * big);
          grad.addColorStop(0, `rgba(255,240,180,${fr})`);
          grad.addColorStop(0.5, `rgba(255,140,40,${0.8 * fr})`);
          grad.addColorStop(1, 'rgba(255,80,20,0)');
          g.fillStyle = grad;
          g.beginPath();
          g.arc(x, y, 26 * big, 0, Math.PI * 2);
          g.fill();
        }
        for (let k = 0; k < 8; k++) {
          const ang = k * 0.8 + e.y;
          const d = p * (30 + (k % 3) * 12) * big;
          g.save();
          g.translate(x + Math.cos(ang) * d, y + Math.sin(ang) * d);
          g.rotate(ang + p * 8);
          g.fillStyle = `rgba(122, 80, 42, ${1 - p})`;
          g.fillRect(-3, -1, 6, 2);
          g.restore();
        }
        g.fillStyle = `rgba(70, 70, 75, ${0.45 * (1 - p)})`;
        g.beginPath();
        g.arc(x + p * 10, y - p * 14, (8 + p * 18) * big, 0, Math.PI * 2);
        g.fill();
      } else if (e.kind === 'impact') {
        // landing on an island: a dark scorch mark that slowly fades, grey
        // dust billowing out, and bits of rock thrown up
        const fade = Math.max(0, 1 - p);
        g.fillStyle = `rgba(60, 58, 55, ${0.45 * fade})`;
        g.beginPath();
        g.ellipse(x, y, 9 * big, 7 * big, e.x % 3, 0, Math.PI * 2);
        g.fill();
        g.fillStyle = `rgba(40, 38, 36, ${0.6 * fade})`;
        g.beginPath();
        g.arc(x, y, 3.5 * big, 0, Math.PI * 2);
        g.fill();
        const dust = Math.min(1, age / 1.2);       // the dust only lasts the first second or so
        if (dust < 1) {
          for (let k = 0; k < 7; k++) {
            const ang = (k / 7) * Math.PI * 2 + e.y;
            const d = (6 + dust * 26) * big;
            g.fillStyle = `rgba(150, 148, 144, ${0.55 * (1 - dust)})`;
            g.beginPath();
            g.arc(x + Math.cos(ang) * d, y + Math.sin(ang) * d * 0.8 - dust * 6, (5 + dust * 9) * big, 0, Math.PI * 2);
            g.fill();
          }
          for (let k = 0; k < 6; k++) {
            const ang = k * 1.1 + e.x;
            const d = dust * (18 + (k % 3) * 9) * big;
            const up = Math.sin(dust * Math.PI) * 9;
            g.fillStyle = `rgba(95, 92, 88, ${1 - dust})`;
            g.fillRect(x + Math.cos(ang) * d - 1.5, y + Math.sin(ang) * d - up - 1.5, 3, 3);
          }
        }
      } else if (e.kind === 'smoke') {
        // cannon smoke drifting off the side of the ship
        for (let k = 0; k < 3; k++) {
          const d = 6 + p * (18 + k * 8);
          g.fillStyle = `rgba(235, 235, 235, ${0.55 * (1 - p)})`;
          g.beginPath();
          g.arc(x + Math.cos(e.dir) * d + k * 3, y + Math.sin(e.dir) * d - k * 2, (5 + p * 12) * (e.big ? 1.3 : 1), 0, Math.PI * 2);
          g.fill();
        }
      } else if (e.kind === 'sinking') {
        // the ship goes down: shrinking, fading, in a ring of foam
        g.globalAlpha = Math.max(0, 1 - p);
        g.save();
        g.translate(x, y);
        g.scale(1 - p * 0.4, 1 - p * 0.4);
        drawShip(0, 0, e.a + p * 0.6, e.lvl, '', false, time, 0, null, false, Boolean(e.pirate));
        g.restore();
        g.globalAlpha = 1;
        g.strokeStyle = `rgba(255,255,255,${0.6 * (1 - p)})`;
        g.lineWidth = 3;
        g.beginPath();
        g.ellipse(x, y, 30 + p * 80, 18 + p * 50, 0, 0, Math.PI * 2);
        g.stroke();
      }
    }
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
  // Other players get one too, picked from their account so it stays the same.
  function brightColor(random) {
    const hues = [[0, 25], [95, 170], [270, 340]];
    const [lo, hi] = hues[Math.floor(random() * hues.length)];
    return `hsl(${Math.round(lo + random() * (hi - lo))}, 90%, 58%)`;
  }
  const arrowColor = brightColor(Math.random);
  const colorOf = new Map();
  function colorFor(uid) {
    if (!colorOf.has(uid)) colorOf.set(uid, brightColor(rng(hash(...[...uid].map((c) => c.charCodeAt(0))))));
    return colorOf.get(uid);
  }
  function drawArrow(x, y, a, color, size) {
    mg.save();
    mg.translate(x, y);
    mg.rotate(a);
    mg.scale(size, size);
    mg.beginPath();
    mg.moveTo(7, 0);
    mg.lineTo(-5, -5);
    mg.lineTo(-2.5, 0);
    mg.lineTo(-5, 5);
    mg.closePath();
    mg.fillStyle = color;
    mg.strokeStyle = 'rgba(0, 0, 0, 0.6)';
    mg.lineWidth = 1.2 / size;
    mg.fill();
    mg.stroke();
    mg.restore();
  }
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
    // pirates: red dots
    mg.fillStyle = '#ff4a3d';
    for (const pr of pirates.values()) {
      if (pr.sunk) continue;
      mg.beginPath();
      mg.arc(pr.x * s, pr.y * s, 2.6, 0, Math.PI * 2);
      mg.fill();
    }
    // stranded castaways: a "!"
    const pulse = 1 + Math.sin(performance.now() / 250) * 0.15;
    for (const c of activeCamps()) {
      const x = ISLAND_LIST[c.island].x * s, y = ISLAND_LIST[c.island].y * s;
      // blinks in its last 10 seconds
      mg.globalAlpha = c.fade * (c.left < 10000 ? 0.35 + 0.65 * Math.abs(Math.sin(performance.now() / 160)) : 1);
      if (c.kind === 'market') {
        drawMarketIcon(mg, x, y, MARKET_COLORS[c.look % MARKET_COLORS.length]);
        mg.globalAlpha = 1;
        continue;
      }
      const fish = c.kind === 'fishing';
      const gold = c.kind === 'treasure';
      mg.fillStyle = fish ? '#7fd8ff' : gold ? '#ff5a4a' : '#ffd23f';
      mg.strokeStyle = fish ? '#14506e' : gold ? '#7a1a12' : '#7a4b10';
      mg.lineWidth = 1.2;
      mg.beginPath(); mg.arc(x, y, 5.5 * pulse, 0, Math.PI * 2); mg.fill(); mg.stroke();
      mg.fillStyle = fish ? '#0b3a52' : gold ? '#ffffff' : '#5a2e08';
      mg.font = '900 9px Inter, system-ui, sans-serif';
      mg.textAlign = 'center';
      mg.textBaseline = 'middle';
      mg.fillText('!', x, y + 0.5);
      mg.globalAlpha = 1;
    }
    // where to take them: a green flag
    if (mission) {
      const x = mission.x * s, y = mission.y * s;
      const ring = (performance.now() / 1200) % 1;
      mg.strokeStyle = `rgba(120, 255, 150, ${1 - ring})`;
      mg.lineWidth = 1.5;
      mg.beginPath(); mg.arc(x, y, 4 + ring * 8, 0, Math.PI * 2); mg.stroke();
      mg.strokeStyle = '#2b1d14';
      mg.beginPath(); mg.moveTo(x, y + 4); mg.lineTo(x, y - 7); mg.stroke();
      mg.fillStyle = '#3fd46a';
      mg.beginPath(); mg.moveTo(x, y - 7); mg.lineTo(x + 7, y - 4.5); mg.lineTo(x, y - 2); mg.closePath(); mg.fill();
    }
    // other players: arrows pointing the way they're sailing
    for (const [uid, o] of others) drawArrow(o.x * s, o.y * s, o.a, colorFor(uid), 0.85);
    // you (drawn last, so you're always on top)
    drawArrow(me.x * s, me.y * s, me.a, arrowColor, 1);
  }

  function draw(time) {
    const w = box.clientWidth;
    const h = box.clientHeight;
    const cam = { x: me.x, y: me.y };
    drawWater(cam, w, h, time);
    life.drawWater(g, cam, w, h, time);
    drawIslands(cam, w, h, time);
    life.drawLand(g, cam, w, h, time);
    drawCamps(cam, w, h, time);
    // wakes: new splashes behind each moving ship, then all of them
    const frameDt = Math.min(0.05, (time - (lastWakeTime || time)) / 1000);
    lastWakeTime = time;
    for (const [id, pr] of pirates) if (!pr.sunk) spawnWake(`p${id}`, pr.x, pr.y, pr.a, pr.lvl, 0.8, frameDt);
    for (const [uid, o] of others) {
      const moving = Math.min(1, Math.hypot(o.tx - o.x, o.ty - o.y) / 6 + (o.movedAt && performance.now() - o.movedAt < 400 ? 1 : 0));
      spawnWake(uid, o.x, o.y, o.a, o.lvl, moving, frameDt);
    }
    if (!me.dead) spawnWake('me', me.x, me.y, me.a, me.lvl, Math.min(1, me.speed / maxSpeedOf(me.lvl)), frameDt);
    drawFoam(cam, w, h, frameDt);
    const krakens = kraken.near(now(), cam.x, cam.y, Math.max(w, h));
    for (const ev of krakens) kraken.drawShadow(g, ev, ev.x - cam.x + w / 2, ev.y - cam.y + h / 2, time);
    if (mission) { const sx = mission.x - cam.x + w / 2, sy = mission.y - cam.y + h / 2; if (!(sx < -120 || sy < -120 || sx > w + 120 || sy > h + 120)) drawDropOff(cam, w, h, time); }
    // Barnaqules on screen
    const t = now();
    for (let slot = 0; slot < SLOTS; slot++) {
      const gen = generationOf(slot, t);
      if (taken[slot] && taken[slot].g >= gen) continue;
      const b = barnaquleAt(slot, gen);
      if (!b || hauls.has(`${slot}:${gen}`)) continue;
      const sx = b.x - cam.x + w / 2;
      const sy = b.y - cam.y + h / 2;
      if (sx < -40 || sy < -40 || sx > w + 40 || sy > h + 40) continue;
      // fade in when new, fade out before drifting off
      const age = ((t + (slot * LIFETIME) / SLOTS) % LIFETIME) / LIFETIME;
      g.globalAlpha = Math.min(1, age * 12, (1 - age) * 12);
      drawBarnaqule(sx, sy, b.spin, b.kind, time);
      g.globalAlpha = 1;
    }
    drawHauls(cam, w, h, time);
    for (const pr of pirates.values()) {
      if (pr.sunk) continue;
      const sx = pr.x - cam.x + w / 2;
      const sy = pr.y - cam.y + h / 2;
      if (sx < -250 || sy < -250 || sx > w + 250 || sy > h + 250) continue;
      drawShip(sx, sy, pr.a, pr.lvl, pr.st === 'c' ? 'Pirate!' : 'Pirate', false, time, 1, Math.max(0, pr.hp), false, true, pr.mhp);
    }
    for (const o of others.values()) {
      const moving = Math.min(1, Math.hypot(o.tx - o.x, o.ty - o.y) / 6 + (o.movedAt && performance.now() - o.movedAt < 400 ? 1 : 0));
      drawShip(o.x - cam.x + w / 2, o.y - cam.y + h / 2, o.a, o.lvl, o.name, false, time, moving, typeof o.hp === 'number' ? o.hp : MAX_HP[o.lvl], false, false, null, Math.min(3, o.cr || 0));
    }
    if (!me.dead) {
      // blinks for the first few seconds, while it can't be hurt
      const safe = performance.now() < me.safeUntil;
      if (safe) g.globalAlpha = 0.55 + 0.45 * Math.abs(Math.sin(time / 140));
      drawShip(w / 2, h / 2, me.a, me.lvl, ctx.profile.username, true, time, Math.min(1, me.speed / 120), me.hp, false, false, null, me.riders);
      g.globalAlpha = 1;
    }
    for (const ev of krakens) kraken.drawTentacles(g, ev, ev.x - cam.x + w / 2, ev.y - cam.y + h / 2, time);
    for (const b of balls) drawBall(b, cam, w, h);
    drawEffects(cam, w, h, time);
    life.drawSky(g, cam, w, h, time);
    // speech bubbles, above everything at sea
    for (const o of others.values()) if (o.said) drawBubble(o.x - cam.x + w / 2, o.y - cam.y + h / 2, o.lvl, o.said.split('|'), o.bubbleBorn || 0);
    if (!me.dead) drawBubble(w / 2, h / 2, me.lvl, words, bubbleBorn);
    // "-1" when you're hit
    for (let i = popped.length - 1; i >= 0; i--) {
      const p = popped[i];
      const age = (performance.now() - p.born) / 900;
      if (age >= 1) { popped.splice(i, 1); continue; }
      g.globalAlpha = 1 - age;
      g.font = `800 ${p.big ? 30 : 20}px Inter, system-ui, sans-serif`;
      g.textAlign = 'center';
      g.lineWidth = 4;
      g.strokeStyle = 'rgba(10,30,45,0.7)';
      g.fillStyle = p.color || '#ffe08a';
      g.strokeText(p.text || '+1', p.x - cam.x + w / 2, p.y - cam.y + h / 2 - age * 40);
      g.fillText(p.text || '+1', p.x - cam.x + w / 2, p.y - cam.y + h / 2 - age * 40);
      g.globalAlpha = 1;
    }
    drawFog(cam, w, h);
    if (mission) { const sx = mission.x - cam.x + w / 2, sy = mission.y - cam.y + h / 2; if (sx < -120 || sy < -120 || sx > w + 120 || sy > h + 120) drawDropOff(cam, w, h, time); }
    drawMinimap();
  }

  let last = performance.now();
  let frame = 0;
  function loop(time) {
    if (!running) return;
    const dt = Math.min(0.05, (time - last) / 1000);
    last = time;
    // Always ask for the next frame first, so one bad frame can never stop the game
    frame = requestAnimationFrame(loop);
    try {
      step(dt);
      draw(time);
    } catch (e) {
      console.error('Barnaqule frame error:', e);
    }
  }
  frame = requestAnimationFrame(loop);

  // for testing
  box.__sea = { kraken, life, me, others, balls, effects, pirates, iAmHost, spawnPirate, sailors, removePirate, get taken() { return taken; }, get solo() { return solo; }, ISLAND_LIST, barnaquleAt, generationOf, now, SLOTS, fire, gain, levelFor, needFor, activeCamps, campAt, say, get words() { return words; }, objectives, get mission() { return mission; }, get shop() { return shop; }, get fishing() { return fishing; }, buy, hauls, MARKET_ITEMS, get rescued() { return rescued; } };

  return () => {
    running = false;
    cancelAnimationFrame(frame);
    clearInterval(leaseTimer);
    document.removeEventListener('visibilitychange', onHidden);
    resize.disconnect();
    window.removeEventListener('keydown', keyDown);
    window.removeEventListener('keyup', keyUp);
    window.removeEventListener('blur', blur);
    document.body.classList.remove('sea-mode');
    stops.forEach((stop) => { try { stop(); } catch (e) { /* ignore */ } });
    if (net) {
      // the last one out takes the pirates away (nobody is left to move them)
      if (iAmHost() && others.size === 0) {
        for (const path of ['sea/piratePos', 'sea/pirateHp', 'sea/pirateShots']) net.api.remove(net.api.ref(net.db, path)).catch(() => {});
      }
      if (iAmHost()) net.api.remove(net.api.ref(net.db, 'sea/host')).catch(() => {});
      net.api.remove(net.myRef).catch(() => {});
      net.api.remove(net.api.ref(net.db, `sea/shots/${ctx.profile.uid}`)).catch(() => {});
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
