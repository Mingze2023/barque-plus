// ============================================================
// Barque+ front-end script: layout, sections, and startup.
// Accounts live in js/account.js.
// ============================================================
import { loadFirebase } from './firebase.js';
import { setupAccounts, saveAvatar, saveTheme } from './account.js';
import { newsSection } from './news.js';
import { eventsSection } from './events.js';
import { artSection } from './art.js';
import { clubsSection } from './clubs.js';
import { miscSection } from './misc.js';
import { qaSection } from './qa.js';
import { seaSection } from './sea.js';
import { startLostItems } from './lost.js';
import { startPoll } from './poll.js';
import { profileTypesSection } from './profile-types.js';
import { showToast } from './toast.js';
import { THEMES, applyTheme, currentTheme, isTheme } from './theme.js';
import { openModal } from './modal.js';
import { closeModal } from './modal.js';

// ---------- Sections ----------
// Every section of the site is one entry here.
// To add a new section later, add one object to this list.
// Every section of the site is one entry here. Each section lives in its own
// file in js/ and has: id, label, icon, mount(el, param, ctx), and optionally reset().
// To add a new section later, import it above and add it to this list.
const SECTIONS = [
  newsSection,
  eventsSection,
  artSection,
  clubsSection,
  miscSection,
  qaSection,
  seaSection,            // the Barnaqule game
  profileTypesSection,   // editors only
];

const DEFAULT_SECTION = 'news';

// ---------- Small helper: remember things in this browser ----------
function save(key, value) {
  try { localStorage.setItem('barque.' + key, value); } catch (e) { /* storage unavailable */ }
}
function load(key, fallback) {
  try { return localStorage.getItem('barque.' + key) ?? fallback; } catch (e) { return fallback; }
}

// ---------- Build the left menu ----------
// Sections this user may see (editorsOnly ones are hidden from non-editors)
function visibleSections() {
  return SECTIONS.filter(s => !s.editorsOnly || (ctx && ctx.profile.isEditor));
}

function buildNav() {
  const nav = document.getElementById('nav');
  nav.innerHTML = visibleSections().map(s => `
    <a class="nav-link" href="#${s.id}" data-id="${s.id}" title="${s.label}">
      <svg viewBox="0 0 24 24">${s.icon}</svg>
      <span class="fade-label">${s.label}</span>
    </a>
  `).join('');
}

// ---------- Show the section named in the address bar ----------
// The address looks like #news, or #news/<article-id> for one article.
let lostItems = null;      // the Lost Items tab at the top of every page
let dailyPoll = null;      // the Daily Poll link under it
let ctx = null;            // { fb, profile, editorMode } while logged in
let leaveSection = null;   // cleanup for the section currently shown

function showSection() {
  const [id, ...rest] = (location.hash.slice(1) || DEFAULT_SECTION).split('/');
  const param = rest.length ? decodeURIComponent(rest.join('/')) : null;
  const section = visibleSections().find(s => s.id === id) || SECTIONS[0];

  if (leaveSection) { leaveSection(); leaveSection = null; }
  const page = document.getElementById('page');
  page.innerHTML = '';
  leaveSection = section.mount(page, param, ctx) || null;

  document.querySelectorAll('.nav-link').forEach(link => {
    link.classList.toggle('active', link.dataset.id === section.id);
  });
  document.title = section.label + ' · Barque+';
}

// ---------- Collapsible sidebars ----------
function setupSidebar(sidebarId, buttonId, storageKey, openLabel, closeLabel) {
  const sidebar = document.getElementById(sidebarId);
  const button = document.getElementById(buttonId);

  function apply(collapsed) {
    sidebar.classList.toggle('collapsed', collapsed);
    button.setAttribute('aria-expanded', String(!collapsed));
    button.setAttribute('aria-label', collapsed ? openLabel : closeLabel);
  }

  apply(load(storageKey, 'open') === 'closed');

  button.addEventListener('click', () => {
    const collapsed = !sidebar.classList.contains('collapsed');
    apply(collapsed);
    save(storageKey, collapsed ? 'closed' : 'open');
  });
}

// ---------- Profile icon (2 states) ----------
const AVATARS = {
  male: `
    <svg viewBox="0 0 100 100">
      <circle cx="50" cy="38" r="17" style="fill: var(--brown-600)"/>
      <path d="M18 92c2-18 15-28 32-28s30 10 32 28z" style="fill: var(--brown-600)"/>
    </svg>`,
  female: `
    <svg viewBox="0 0 100 100">
      <path d="M28 44c0-17 9-27 22-27s22 10 22 27v16c0 4-3 6-6 6H34c-3 0-6-2-6-6z" style="fill: var(--brown-900)"/>
      <circle cx="50" cy="40" r="15" style="fill: var(--brown-600)"/>
      <path d="M18 92c2-18 15-28 32-28s30 10 32 28z" style="fill: var(--brown-600)"/>
    </svg>`,
};

let avatarChoice = 'male';

function drawAvatar() {
  document.getElementById('avatarBtn').innerHTML = AVATARS[avatarChoice] || AVATARS.male;
}

function setupAvatar() {
  document.getElementById('avatarBtn').addEventListener('click', () => {
    avatarChoice = avatarChoice === 'male' ? 'female' : 'male';
    drawAvatar();             // change right away
    saveAvatar(avatarChoice); // then save it to the account
  });
}

// ---------- Logged in / logged out ----------
let loggedIn = false;

let firebase = null;

function showLoggedIn(profile) {
  loggedIn = true;
  if (isTheme(profile.theme)) applyTheme(profile.theme);   // the account's saved season theme
  // editorMode: an Editor with the switch on.
  // clubEditMode: a Club Leader with the switch on (only edits their own club).
  ctx = { fb: firebase, profile, editorMode: false, clubEditMode: false };
  document.body.classList.remove('checking', 'logged-out', 'editor-mode');
  document.body.classList.add('logged-in');
  document.getElementById('profileName').textContent = profile.username;
  const typeLabel = document.getElementById('profileType');
  typeLabel.textContent = profile.isEditor ? 'Editor' : profile.profileType;
  typeLabel.title = '';
  typeLabel.classList.remove('two-lines');
  typeLabel.classList.toggle('is-editor', profile.isEditor);
  // Club Leaders: "Club Leader · Chess Club"
  if (!profile.isEditor && profile.profileType === 'Club Leader' && profile.clubId) {
    firebase.firestore.getDoc(firebase.firestore.doc(firebase.db, 'clubs', profile.clubId)).then((snap) => {
      if (ctx && ctx.profile === profile && snap.exists()) {
        profile.clubName = snap.data().name;
        typeLabel.textContent = `Club Leader · ${snap.data().name}`;
        typeLabel.title = typeLabel.textContent;   // the whole name, if it's cut off
        // rounder corners when it wraps onto 2 lines
        requestAnimationFrame(() => typeLabel.classList.toggle('two-lines', typeLabel.scrollHeight > 30 || typeLabel.offsetHeight > 30));
      }
    }).catch(() => {});
  }
  buildNav();
  drawEditorSwitch();
  avatarChoice = profile.avatar === 'female' ? 'female' : 'male';
  drawAvatar();
  if (lostItems) lostItems.stop();
  lostItems = startLostItems(document.getElementById('lostSlot'), () => ctx);
  if (dailyPoll) dailyPoll.stop();
  dailyPoll = startPoll(document.getElementById('pollSlot'), () => ctx);
  showSection();
}

// ---------- Settings (gear at the top right of the account sidebar) ----------
function openSettings() {
  const body = openModal({
    title: 'Settings',
    html: `
      <p class="settings-label">Season theme</p>
      <div class="theme-options">
        ${THEMES.map(t => `
          <button class="theme-option" data-theme-choice="${t.id}">
            <span class="theme-swatches">${t.swatches.map(c => `<span style="background:${c}"></span>`).join('')}</span>
            <span>${t.label}<small>${t.note}</small></span>
          </button>`).join('')}
      </div>`,
  });
  const mark = () => body.querySelectorAll('.theme-option').forEach(b => b.classList.toggle('selected', b.dataset.themeChoice === currentTheme()));
  mark();
  body.querySelectorAll('.theme-option').forEach(button => button.addEventListener('click', () => {
    const theme = button.dataset.themeChoice;
    applyTheme(theme);
    saveTheme(theme);   // follows you to other computers
    mark();
    showToast(`${THEMES.find(t => t.id === theme).label} theme on`, { seconds: 2 });
  }));
}

// ---------- Editor Mode switch (off by default) ----------
// Editors get "Editor Mode". Club Leaders get "Edit Mode", which only lets
// them edit their own club on the Club Information page.
function drawEditorSwitch() {
  const slot = document.getElementById('rightSlot');
  const leader = ctx && !ctx.profile.isEditor && ctx.profile.profileType === 'Club Leader' && ctx.profile.clubId;
  if (!ctx || (!ctx.profile.isEditor && !leader)) { slot.innerHTML = ''; return; }
  const name = leader ? 'Edit Mode' : 'Editor Mode';
  slot.innerHTML = `
    <label class="editor-switch">
      <input type="checkbox" id="editorModeToggle">
      <span class="switch-track"><span class="switch-thumb"></span></span>
      <span class="switch-label">${name}</span>
    </label>`;
  document.querySelector('.editor-banner').textContent = leader
    ? 'Edit Mode is on: on Club Information, click your club\'s text or picture to edit it.'
    : 'Editor Mode is on: editing tools are showing.';
  document.getElementById('editorModeToggle').addEventListener('change', (e) => {
    if (leader) ctx.clubEditMode = e.target.checked;
    else ctx.editorMode = e.target.checked;
    document.body.classList.toggle('editor-mode', e.target.checked);
    showToast(e.target.checked ? `${name} on` : `${name} off`, { seconds: 2 });
    showSection();   // redraw the page with (or without) editing tools
    if (lostItems) lostItems.refresh();
    if (dailyPoll) dailyPoll.refresh();
  });
}

function showLoggedOut() {
  loggedIn = false;
  document.body.classList.remove('editor-mode');
  if (leaveSection) { leaveSection(); leaveSection = null; }
  SECTIONS.forEach(s => s.reset && s.reset());
  closeModal();
  if (lostItems) { lostItems.stop(); lostItems = null; }
  if (dailyPoll) { dailyPoll.stop(); dailyPoll = null; }
  ctx = null;
  buildNav();
  drawEditorSwitch();
  document.body.classList.remove('checking', 'logged-in');
  document.body.classList.add('logged-out');
  document.getElementById('page').innerHTML = '';
  document.title = 'Barque+';
}

// ---------- Date in the masthead ----------
function showDate() {
  document.getElementById('todayDate').textContent = new Date().toLocaleDateString('en-US', {
    weekday: 'long', year: 'numeric', month: 'long', day: 'numeric',
  });
}

// ---------- Start ----------
async function start() {
  buildNav();
  showDate();
  setupAvatar();
  document.getElementById('settingsBtn').addEventListener('click', openSettings);
  setupSidebar('leftSidebar', 'leftToggle', 'leftSidebar', 'Expand menu', 'Collapse menu');
  setupSidebar('rightSidebar', 'rightToggle', 'rightSidebar', 'Expand profile', 'Collapse profile');
  window.addEventListener('hashchange', () => { if (loggedIn) showSection(); });

  try {
    firebase = await loadFirebase();
  } catch (e) {
    showLoggedOut();
    document.getElementById('authChooser').hidden = true;
    document.getElementById('startupError').textContent = e.stage === 'config'
      ? 'Firebase settings are missing in js/firebase-config.js.'
      : 'Could not reach Firebase. The network may be blocking www.gstatic.com.';
    return;
  }

  setupAccounts(firebase, { onLogin: showLoggedIn, onLogout: showLoggedOut });
}

start();
