// ============================================================
// Barnaqule: life on the sea (just for looks; each player sees their own)
//   - seagulls flying in circles or straight across
//   - crabs scurrying across the islands, stopping now and then
//   - whales, shark fins and dolphins coming up for a while
// makeSeaLife(world) returns { update(dt, cam, w, h), drawWater(g, cam, w, h, time),
// drawLand(g, cam, w, h, time), drawSky(g, cam, w, h, time) }.
// ============================================================

const rand = (a, b) => a + Math.random() * (b - a);
const pick = (list) => list[Math.floor(Math.random() * list.length)];

export function makeSeaLife({ islands, islandRadiusAt, inWater }) {
  const gulls = [];
  const animals = [];          // whales, sharks, dolphins
  const crabs = new Map();     // island index -> [crab, crab]
  let nextAnimal = rand(1.5, 4);

  // ---------- seagulls ----------
  function newGull(cam, w, h) {
    if (Math.random() < 0.5) {
      // circling over a spot near the screen
      return {
        kind: 'circle',
        cx: cam.x + rand(-w / 2, w / 2), cy: cam.y + rand(-h / 2, h / 2),
        r: rand(50, 130), spin: pick([-1, 1]) * rand(0.5, 0.9), ang: rand(0, 6.28),
        life: rand(18, 35), age: 0, flap: rand(0, 6.28), size: rand(0.8, 1.15),
      };
    }
    // flying straight across, from just off one side of the screen
    const ang = rand(0, Math.PI * 2);
    const dist = Math.max(w, h) * 0.75;
    const speed = rand(70, 120);
    const x = cam.x - Math.cos(ang) * dist + rand(-150, 150);
    const y = cam.y - Math.sin(ang) * dist + rand(-150, 150);
    return {
      kind: 'across', x, y, vx: Math.cos(ang) * speed, vy: Math.sin(ang) * speed,
      life: (dist * 2.2) / speed, age: 0, flap: rand(0, 6.28), size: rand(0.8, 1.15),
    };
  }

  function gullPos(gl) {
    if (gl.kind === 'circle') {
      return { x: gl.cx + Math.cos(gl.ang) * gl.r, y: gl.cy + Math.sin(gl.ang) * gl.r, dir: gl.ang + Math.sign(gl.spin) * Math.PI / 2 };
    }
    return { x: gl.x, y: gl.y, dir: Math.atan2(gl.vy, gl.vx) };
  }

  // A gull seen from above, pointing along +x: the wings come out just behind
  // the head (well forward on the body), reach out and sweep back to black
  // tips. Flapping shortens the span as the wings go up and down.
  function drawGull(g, x, y, dir, flap, size, shadow) {
    g.save();
    g.translate(x, y);
    g.rotate(dir);
    g.scale(size, size);
    const beat = Math.sin(flap);
    const span = 21 * (0.62 + 0.38 * Math.abs(Math.cos(flap * 0.5 + 0.8)));   // shorter when raised or lowered
    const sweep = 4 + beat * 2.5;                                            // tips swing back a little on the downstroke
    const body = shadow ? 'rgba(0, 25, 40, 0.18)' : '#fbfcfd';
    const wingTop = shadow ? 'rgba(0, 25, 40, 0.18)' : '#c3ccd4';
    const edge = 'rgba(70, 80, 90, 0.75)';

    for (const side of [-1, 1]) {
      // the wing: root at x 1..5 (front of the body), tip out and back
      g.beginPath();
      g.moveTo(5, side * 1.6);                                     // leading edge, at the shoulder
      g.bezierCurveTo(5, side * span * 0.35, 2, side * span * 0.75, -sweep, side * span);   // out to the tip
      g.bezierCurveTo(-sweep + 1, side * span * 0.8, -2, side * span * 0.45, -1, side * 1.8); // trailing edge back in
      g.closePath();
      g.fillStyle = wingTop;
      g.fill();
      if (!shadow) {
        g.strokeStyle = edge;
        g.lineWidth = 0.8;
        g.stroke();
        // black wing tip
        g.save();
        g.clip();
        g.fillStyle = '#2b2f33';
        g.beginPath();
        g.arc(-sweep, side * span, span * 0.28, 0, Math.PI * 2);
        g.fill();
        g.restore();
      }
    }
    // tail
    g.fillStyle = body;
    g.beginPath();
    g.moveTo(-7, -2.2);
    g.lineTo(-12.5, -3.2);
    g.quadraticCurveTo(-13.5, 0, -12.5, 3.2);
    g.lineTo(-7, 2.2);
    g.closePath();
    g.fill();
    if (!shadow) { g.strokeStyle = edge; g.lineWidth = 0.7; g.stroke(); }
    // body
    g.beginPath();
    g.ellipse(-1, 0, 8, 2.9, 0, 0, Math.PI * 2);
    g.fill();
    if (!shadow) g.stroke();
    // head and beak
    g.beginPath();
    g.arc(7, 0, 2.5, 0, Math.PI * 2);
    g.fill();
    if (!shadow) {
      g.stroke();
      g.fillStyle = '#f2b705';
      g.beginPath();
      g.moveTo(9.2, -0.8);
      g.lineTo(12.2, 0);
      g.lineTo(9.2, 0.8);
      g.closePath();
      g.fill();
      g.fillStyle = '#1b1b1b';
      g.beginPath();
      g.arc(7.6, -1.2, 0.45, 0, Math.PI * 2);
      g.arc(7.6, 1.2, 0.45, 0, Math.PI * 2);
      g.fill();
    }
    g.restore();
  }


  // ---------- crabs ----------
  function beachPoint(isl, ang) {
    const r = islandRadiusAt(isl, ang) * rand(0.8, 0.92);
    return { x: isl.x + Math.cos(ang) * r, y: isl.y + Math.sin(ang) * r };
  }
  function newCrab(isl) {
    const a = rand(0, 6.28);
    const from = beachPoint(isl, a);
    return { x: from.x, y: from.y, to: beachPoint(isl, a + Math.PI + rand(-0.7, 0.7)), pause: rand(0, 2), walk: rand(1, 3), step: 0, color: pick(['#d9542b', '#e2702f', '#c9452a']) };
  }
  function updateCrab(isl, c, dt) {
    if (c.pause > 0) { c.pause -= dt; return; }
    const dx = c.to.x - c.x;
    const dy = c.to.y - c.y;
    const d = Math.hypot(dx, dy);
    if (d < 3) {
      // reached the other side: rest, then head across again
      c.pause = rand(1, 3);
      c.to = beachPoint(isl, Math.atan2(c.y - isl.y, c.x - isl.x) + Math.PI + rand(-0.7, 0.7));
      return;
    }
    const speed = 46;
    c.x += (dx / d) * Math.min(d, speed * dt);
    c.y += (dy / d) * Math.min(d, speed * dt);
    c.step += dt * 22;
    c.walk -= dt;
    if (c.walk <= 0) { c.pause = rand(0.4, 1.8); c.walk = rand(0.8, 2.6); }   // stop now and then
  }
  function drawCrab(g, x, y, c, dir) {
    g.save();
    g.translate(x, y);
    g.rotate(dir + Math.PI / 2);   // crabs walk sideways
    const wiggle = c.pause > 0 ? 0 : Math.sin(c.step) * 1.6;
    g.strokeStyle = c.color;
    g.lineWidth = 1.4;
    g.lineCap = 'round';
    for (const side of [-1, 1]) {
      for (let k = 0; k < 3; k++) {
        const ly = -2.5 + k * 2.5;
        g.beginPath();
        g.moveTo(side * 3, ly);
        g.lineTo(side * 7, ly + (k % 2 ? wiggle : -wiggle));
        g.stroke();
      }
      // claws
      g.fillStyle = c.color;
      g.beginPath();
      g.arc(side * 4.5, -6.5, 2.1, 0, Math.PI * 2);
      g.fill();
    }
    g.fillStyle = 'rgba(0,0,0,0.15)';
    g.beginPath();
    g.ellipse(1, 1.5, 5, 4, 0, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = c.color;
    g.beginPath();
    g.ellipse(0, 0, 5, 4, 0, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = '#1b1b1b';
    g.beginPath();
    g.arc(-1.6, -3.4, 0.9, 0, Math.PI * 2);
    g.arc(1.6, -3.4, 0.9, 0, Math.PI * 2);
    g.fill();
    g.restore();
  }

  // ---------- whales, sharks, dolphins ----------
  function newAnimal(cam, w, h) {
    for (let tries = 0; tries < 12; tries++) {
      const x = cam.x + rand(-w * 0.5, w * 0.5);
      const y = cam.y + rand(-h * 0.5, h * 0.5);
      if (Math.hypot(x - cam.x, y - cam.y) < 140) continue;     // not right under the ship
      if (!inWater(x, y, 110)) continue;
      const kind = pick(['whale', 'shark', 'shark', 'dolphins', 'dolphins']);
      const dir = rand(0, Math.PI * 2);
      if (kind === 'whale') return { kind, x, y, dir, age: 0, life: 8, size: rand(0.85, 1.2) };
      if (kind === 'shark') return { kind, x, y, dir, age: 0, life: rand(7, 11), speed: rand(55, 85), turn: rand(-0.25, 0.25) };
      const pod = [];
      const n = pick([2, 3, 3, 4]);
      for (let k = 0; k < n; k++) pod.push({ dx: rand(-26, 26), dy: k * 34 + rand(-8, 8), phase: rand(0, 1) });
      return { kind, x, y, dir, age: 0, life: 7.5, speed: rand(110, 150), pod };
    }
    return null;
  }

  function fadeOf(a, edge = 1) {
    return Math.max(0, Math.min(1, a.age / edge, (a.life - a.age) / edge));
  }

  function ripple(g, x, y, r, alpha) {
    g.strokeStyle = `rgba(255,255,255,${alpha})`;
    g.lineWidth = 2;
    g.beginPath();
    g.ellipse(x, y, r, r * 0.55, 0, 0, Math.PI * 2);
    g.stroke();
  }

  function drawWhale(g, x, y, a, time) {
    const f = fadeOf(a, 1.6);
    g.save();
    g.translate(x, y);
    g.rotate(a.dir);
    g.scale(a.size, a.size);
    // water rings around it
    ripple(g, 0, 0, 90 + Math.sin(time / 500) * 4, 0.25 * f);
    g.globalAlpha = 0.85 * f;
    // body
    const grad = g.createLinearGradient(0, -24, 0, 24);
    grad.addColorStop(0, '#2c3d4c');
    grad.addColorStop(0.5, '#4a6275');
    grad.addColorStop(1, '#2c3d4c');
    g.fillStyle = grad;
    g.beginPath();
    g.moveTo(68, 0);
    g.bezierCurveTo(64, -26, 10, -28, -40, -14);
    g.quadraticCurveTo(-62, -8, -70, 0);
    g.quadraticCurveTo(-62, 8, -40, 14);
    g.bezierCurveTo(10, 28, 64, 26, 68, 0);
    g.fill();
    // tail flukes, waving
    const wave = Math.sin(time / 600) * 0.25;
    g.save();
    g.translate(-68, 0);
    g.rotate(wave);
    g.beginPath();
    g.moveTo(0, 0);
    g.quadraticCurveTo(-14, -6, -26, -24);
    g.quadraticCurveTo(-18, -4, -22, 0);
    g.quadraticCurveTo(-18, 4, -26, 24);
    g.quadraticCurveTo(-14, 6, 0, 0);
    g.fill();
    g.restore();
    // flippers and blowhole
    g.beginPath();
    g.ellipse(22, -24, 16, 5, -0.5, 0, Math.PI * 2);
    g.ellipse(22, 24, 16, 5, 0.5, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = '#1a252e';
    g.beginPath();
    g.ellipse(38, 0, 3, 1.6, 0, 0, Math.PI * 2);
    g.fill();
    g.globalAlpha = 1;
    // the spout: a spray of water while it's up
    if (a.age > 2.2 && a.age < 4.4) {
      const t = (a.age - 2.2) / 2.2;
      for (let k = 0; k < 18; k++) {
        const ang = (k / 18) * Math.PI * 2 + k;
        const d = t * (14 + (k % 5) * 7);
        g.fillStyle = `rgba(255,255,255,${0.75 * (1 - t)})`;
        g.beginPath();
        g.arc(38 + Math.cos(ang) * d, Math.sin(ang) * d, 2.5 + (k % 3), 0, Math.PI * 2);
        g.fill();
      }
    }
    g.restore();
  }

  // A shark's fin throws up little splashes on both sides as it cuts
  // through the water; they drift apart and fade (like the ships' wakes,
  // only smaller)
  function sharkSplashes(a, dt) {
    a.foam = a.foam || [];
    a.splashWait = (a.splashWait || 0) - dt;
    const cos = Math.cos(a.dir), sin = Math.sin(a.dir);
    while (a.splashWait <= 0 && fadeOf(a, 1.2) > 0.2) {
      a.splashWait += 0.045;
      const side = Math.random() < 0.5 ? -1 : 1;
      const back = -2 - Math.random() * 8;
      const out = side * (2 + Math.random() * 3);
      const push = side * (8 + Math.random() * 14);
      a.foam.push({
        x: a.x + cos * back - sin * out, y: a.y + sin * back + cos * out,
        vx: -sin * push - cos * 6, vy: cos * push - sin * 6,
        age: 0, life: 0.7 + Math.random() * 0.7, size: 0.8 + Math.random() * 1.4,
      });
    }
    for (const p of a.foam) {
      p.age += dt;
      p.x += p.vx * dt; p.y += p.vy * dt;
      p.vx *= Math.exp(-2.5 * dt); p.vy *= Math.exp(-2.5 * dt);
    }
    a.foam = a.foam.filter((p) => p.age < p.life);
  }

  function drawShark(g, x, y, a, time) {
    const f = fadeOf(a, 1.2);
    // its splashes (stored where they are on the sea)
    for (const p of a.foam || []) {
      const k = p.age / p.life;
      g.fillStyle = `rgba(255, 255, 255, ${(k < 0.25 ? 0.8 : 0.55 * (1 - k)) * f})`;
      g.beginPath();
      g.arc(x + (p.x - a.x), y + (p.y - a.y), p.size * (1 + k * 1.8), 0, Math.PI * 2);
      g.fill();
    }
    g.save();
    g.translate(x, y);
    g.rotate(a.dir);
    // a little white crest where the fin cuts the water
    g.fillStyle = `rgba(255, 255, 255, ${0.6 * f})`;
    g.beginPath();
    g.ellipse(9, 0, 3.5, 4.5 + Math.sin(time / 90) * 0.6, 0, 0, Math.PI * 2);
    g.fill();
    // the fin seen from above, with its shadow under the water
    g.fillStyle = `rgba(20, 40, 55, ${0.35 * f})`;
    g.beginPath();
    g.ellipse(-14, 0, 26, 8, 0, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = `rgba(70, 82, 92, ${f})`;
    g.beginPath();
    g.moveTo(10, 0);
    g.quadraticCurveTo(-2, -5, -12, -3.5);
    g.lineTo(-10, 0);
    g.lineTo(-12, 3.5);
    g.quadraticCurveTo(-2, 5, 10, 0);
    g.fill();
    g.restore();
  }

  function drawDolphins(g, x, y, a, time) {
    const f = fadeOf(a, 0.8);
    const period = 1.5;
    for (const d of a.pod) {
      const px = x + Math.cos(a.dir) * -d.dy + Math.cos(a.dir + Math.PI / 2) * d.dx;
      const py = y + Math.sin(a.dir) * -d.dy + Math.sin(a.dir + Math.PI / 2) * d.dx;
      const cycle = ((a.age / period + d.phase) % 1);
      const up = cycle < 0.42;          // in the air for part of each jump
      g.save();
      g.translate(px, py);
      g.rotate(a.dir);
      if (up) {
        const t = cycle / 0.42;
        const lift = Math.sin(t * Math.PI);  // higher = bigger and casts a shadow further away
        g.fillStyle = `rgba(0, 30, 45, ${0.25 * f})`;
        g.beginPath();
        g.ellipse(6 + lift * 10, 8 + lift * 12, 22, 6, 0, 0, Math.PI * 2);
        g.fill();
        g.scale(1 + lift * 0.25, 1 + lift * 0.25);
        g.rotate((t - 0.5) * 0.25);
        g.fillStyle = `rgba(108, 140, 164, ${f})`;
        g.beginPath();
        g.moveTo(24, 0);
        g.quadraticCurveTo(18, -7, 0, -6);
        g.quadraticCurveTo(-14, -5, -20, -1);
        g.lineTo(-27, -6);
        g.lineTo(-24, 0);
        g.lineTo(-27, 6);
        g.lineTo(-20, 1);
        g.quadraticCurveTo(-14, 5, 0, 6);
        g.quadraticCurveTo(18, 7, 24, 0);
        g.fill();
        g.fillStyle = `rgba(80, 110, 132, ${f})`;
        g.beginPath();
        g.ellipse(-2, 0, 5, 2, 0, 0, Math.PI * 2);
        g.fill();
        g.fillStyle = `rgba(220, 232, 240, ${0.8 * f})`;
        g.beginPath();
        g.ellipse(10, 0, 9, 2.2, 0, 0, Math.PI * 2);
        g.fill();
      } else {
        // splash where it went in, then a ripple
        const t = (cycle - 0.42) / 0.58;
        ripple(g, -10, 0, 6 + t * 22, 0.5 * (1 - t) * f);
        if (t < 0.25) {
          for (let k = 0; k < 6; k++) {
            g.fillStyle = `rgba(255,255,255,${0.7 * (1 - t * 4) * f})`;
            g.beginPath();
            g.arc(-10 + Math.cos(k) * t * 40, Math.sin(k * 2) * t * 30, 2, 0, Math.PI * 2);
            g.fill();
          }
        }
      }
      g.restore();
    }
  }

  return {
    animals,   // (for testing)
    update(dt, cam, w, h) {
      // seagulls: keep a few around
      while (gulls.length < 5) gulls.push(newGull(cam, w, h));
      for (let i = gulls.length - 1; i >= 0; i--) {
        const gl = gulls[i];
        gl.age += dt;
        gl.flap += dt * (gl.kind === 'circle' ? 6 : 9);
        if (gl.kind === 'circle') gl.ang += gl.spin * dt;
        else { gl.x += gl.vx * dt; gl.y += gl.vy * dt; }
        const p = gullPos(gl);
        const far = Math.abs(p.x - cam.x) > w * 1.5 + 300 || Math.abs(p.y - cam.y) > h * 1.5 + 300;
        if (gl.age > gl.life || far) gulls.splice(i, 1);
      }
      // sea animals: one every few seconds, up to 3 at a time
      nextAnimal -= dt;
      if (nextAnimal <= 0) {
        nextAnimal = rand(4, 9);
        if (animals.length < 3) { const a = newAnimal(cam, w, h); if (a) animals.push(a); }
      }
      for (let i = animals.length - 1; i >= 0; i--) {
        const a = animals[i];
        a.age += dt;
        if (a.speed) {
          if (a.turn) a.dir += a.turn * dt;
          const nx = a.x + Math.cos(a.dir) * a.speed * dt;
          const ny = a.y + Math.sin(a.dir) * a.speed * dt;
          if (inWater(nx, ny, 60)) { a.x = nx; a.y = ny; } else { a.dir += Math.PI * 0.6; }
        }
        if (a.kind === 'shark') sharkSplashes(a, dt);
        if (a.age > a.life) animals.splice(i, 1);
      }
      // crabs on the islands near the screen
      islands.forEach((isl, i) => {
        const near = Math.abs(isl.x - cam.x) < w / 2 + isl.radius * 1.5 && Math.abs(isl.y - cam.y) < h / 2 + isl.radius * 1.5;
        if (!near) return;
        if (!crabs.has(i)) crabs.set(i, [newCrab(isl), newCrab(isl), ...(isl.radius > 180 ? [newCrab(isl)] : [])]);
        for (const c of crabs.get(i)) updateCrab(isl, c, dt);
      });
    },

    // under the ships
    drawWater(g, cam, w, h, time) {
      for (const a of animals) {
        const x = a.x - cam.x + w / 2;
        const y = a.y - cam.y + h / 2;
        if (x < -200 || y < -200 || x > w + 200 || y > h + 200) continue;
        if (a.kind === 'whale') drawWhale(g, x, y, a, time);
        else if (a.kind === 'shark') drawShark(g, x, y, a, time);
        else drawDolphins(g, x, y, a, time);
      }
    },

    // on the islands
    drawLand(g, cam, w, h) {
      crabs.forEach((list) => {
        for (const c of list) {
          const x = c.x - cam.x + w / 2;
          const y = c.y - cam.y + h / 2;
          if (x < -20 || y < -20 || x > w + 20 || y > h + 20) continue;
          drawCrab(g, x, y, c, Math.atan2(c.to.y - c.y, c.to.x - c.x));
        }
      });
    },

    // above everything (but under the fog)
    drawSky(g, cam, w, h) {
      for (const gl of gulls) {
        const p = gullPos(gl);
        const x = p.x - cam.x + w / 2;
        const y = p.y - cam.y + h / 2;
        if (x < -60 || y < -60 || x > w + 60 || y > h + 60) continue;
        const fade = Math.min(1, gl.age / 1.5, (gl.life - gl.age) / 1.5);
        g.globalAlpha = Math.max(0, fade);
        drawGull(g, x + 16, y + 24, p.dir, gl.flap, gl.size, true);   // shadow on the water
        drawGull(g, x, y, p.dir, gl.flap, gl.size, false);
        g.globalAlpha = 1;
      }
    },
  };
}
