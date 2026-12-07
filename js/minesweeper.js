// ============================================================
// The buried-treasure minigame: classic 8x8 Minesweeper, where the 10
// "mines" are black barnacles.
//
// Left-click (or tap) to dig a square, right-click to plant a flag (or turn
// on "Flag mode"). Your first dig is always safe. Dig every square without a
// black barnacle to win; dig one up and you lose.
//
//   startMinesweeper(box, done)   opens it inside box; done(won) is called
//                                 at the end, after it has closed
//   returns { stop() }            stop() closes it early (a loss)
// ============================================================

const SIZE = 8;
const MINES = 10;
const NUMBER_COLORS = ['', '#1f5fd1', '#2e8b3e', '#d3322b', '#1b2f8a', '#8a1b1b', '#128a8a', '#222', '#777'];
const FLAG = '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M6 3v15" stroke="#3b2a18" stroke-width="2"/><path d="M7 3l9 4-9 4z" fill="#e8473c"/><rect x="3" y="17" width="8" height="2" rx="1" fill="#3b2a18"/></svg>';
// a black barnacle: a squat dark shell of ridged plates with an opening on top
const MINE = '<svg viewBox="0 0 20 20" aria-hidden="true"><ellipse cx="10" cy="16.2" rx="8" ry="2.3" fill="rgba(0,0,0,.3)"/><path d="M2.8 15.5Q2 10 5.2 6.2h9.6Q18 10 17.2 15.5Q10 18.5 2.8 15.5z" fill="#1c1c22"/><path d="M5.2 6.2Q4.5 11 6 16.4M8.4 6.2Q8.2 11 8.8 17M11.6 6.2Q11.8 11 11.2 17M14.8 6.2Q15.5 11 14 16.4" stroke="#4a4a56" stroke-width="1.1" fill="none"/><ellipse cx="10" cy="6.2" rx="4.8" ry="1.9" fill="#3a3a46"/><ellipse cx="10" cy="6.4" rx="3.4" ry="1.2" fill="#050507"/><path d="M4 12Q4.6 9 6 7.4" stroke="#7a7a88" stroke-width=".9" fill="none" stroke-linecap="round"/></svg>';

export function startMinesweeper(box, done) {
  const wrap = document.createElement('div');
  wrap.className = 'sea-mines';
  wrap.innerHTML = `
    <h3>Buried treasure</h3>
    <p>Dig up every square without a black barnacle. Numbers tell you how many black barnacles touch that square.<br>
       <strong>Left-click</strong> to dig, <strong>right-click</strong> to plant a flag.</p>
    <div class="sea-mines-bar">
      <span class="sea-mines-left"></span>
      <button type="button" class="sea-mines-mode">Flag mode: off</button>
    </div>
    <div class="sea-mines-grid"></div>
    <p class="sea-mines-msg"></p>`;
  box.appendChild(wrap);
  const grid = wrap.querySelector('.sea-mines-grid');
  const left = wrap.querySelector('.sea-mines-left');
  const modeBtn = wrap.querySelector('.sea-mines-mode');
  const msg = wrap.querySelector('.sea-mines-msg');

  // cells: { mine, open, flag, n, el }
  const cells = [];
  for (let r = 0; r < SIZE; r++) {
    for (let c = 0; c < SIZE; c++) {
      const el = document.createElement('button');
      el.type = 'button';
      el.className = 'sea-mines-cell';
      grid.appendChild(el);
      cells.push({ r, c, mine: false, open: false, flag: false, n: 0, el });
    }
  }
  const at = (r, c) => (r >= 0 && c >= 0 && r < SIZE && c < SIZE ? cells[r * SIZE + c] : null);
  const around = (cell) => {
    const list = [];
    for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) {
      if (dr || dc) { const n = at(cell.r + dr, cell.c + dc); if (n) list.push(n); }
    }
    return list;
  };

  let laid = false;
  let over = false;
  let flagMode = false;

  // Mines go in after the first dig, never on or next to that square
  function layMines(first) {
    const keepClear = new Set([first, ...around(first)]);
    const spots = cells.filter((x) => !keepClear.has(x));
    for (let k = 0; k < MINES; k++) {
      const i = k + Math.floor(Math.random() * (spots.length - k));
      [spots[k], spots[i]] = [spots[i], spots[k]];
      spots[k].mine = true;
    }
    for (const x of cells) x.n = around(x).filter((y) => y.mine).length;
    laid = true;
  }

  function dig(cell) {
    if (over || cell.open || cell.flag) return;
    if (!laid) layMines(cell);
    if (cell.mine) { lose(cell); return; }
    // open it, and spread out from squares with no mines around them
    const todo = [cell];
    while (todo.length) {
      const x = todo.pop();
      if (x.open || x.flag) continue;
      x.open = true;
      if (x.n === 0) for (const y of around(x)) if (!y.open && !y.mine) todo.push(y);
    }
    draw();
    if (cells.every((x) => x.mine || x.open)) win();
  }

  function toggleFlag(cell) {
    if (over || cell.open) return;
    cell.flag = !cell.flag;
    draw();
  }

  function draw() {
    const flags = cells.filter((x) => x.flag).length;
    left.textContent = `Black barnacles left: ${MINES - flags}`;
    for (const x of cells) {
      x.el.classList.toggle('open', x.open);
      x.el.classList.toggle('boom', Boolean(x.boom));
      if (x.open && x.mine) x.el.innerHTML = MINE;
      else if (x.flag) x.el.innerHTML = FLAG;
      else if (x.open && x.n) { x.el.textContent = x.n; x.el.style.color = NUMBER_COLORS[x.n]; }
      else x.el.textContent = '';
      if (over && x.flag && !x.mine) x.el.classList.add('wrong');
    }
  }

  function lose(cell) {
    over = true;
    cell.boom = true;
    for (const x of cells) if (x.mine) x.open = true;
    draw();
    msg.textContent = 'You dug up a black barnacle!';
    msg.className = 'sea-mines-msg bad';
    setTimeout(() => finish(false), 1800);
  }
  function win() {
    over = true;
    for (const x of cells) if (x.mine) x.flag = true;
    draw();
    msg.textContent = 'You found the treasure!';
    msg.className = 'sea-mines-msg good';
    setTimeout(() => finish(true), 1500);
  }

  let gone = false;
  function finish(won) {
    if (gone) return;
    gone = true;
    over = true;
    wrap.remove();
    done(won);
  }

  grid.addEventListener('click', (e) => {
    const el = e.target.closest('.sea-mines-cell');
    if (!el) return;
    el.blur();
    const cell = cells.find((x) => x.el === el);
    if (flagMode) toggleFlag(cell); else dig(cell);
  });
  grid.addEventListener('contextmenu', (e) => {
    const el = e.target.closest('.sea-mines-cell');
    e.preventDefault();
    if (el) toggleFlag(cells.find((x) => x.el === el));
  });
  modeBtn.addEventListener('click', () => {
    flagMode = !flagMode;
    modeBtn.textContent = `Flag mode: ${flagMode ? 'on' : 'off'}`;
    modeBtn.classList.toggle('on', flagMode);
    modeBtn.blur();
  });

  draw();
  // (cells, dig and toggleFlag are for testing)
  return { stop: () => finish(false), step() {}, cells, dig, toggleFlag };
}
