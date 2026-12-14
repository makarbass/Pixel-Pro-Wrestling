import { DIFFICULTIES, normalizeDifficulty } from './difficulty.mjs';
import { VERSUS_SECONDS } from './room-rules.mjs';
import { PRESETS, ROSTER } from './roster.mjs';
import { drawArenaBackdrop } from './render.mjs';
import { clamp } from './arena.mjs';

const DIFFICULTY_KEY = 'pixel-pro-wrestling.cpu-difficulty';

function readDifficulty() {
  try {
    return normalizeDifficulty(window.localStorage.getItem(DIFFICULTY_KEY));
  } catch {
    return 'pro';
  }
}

const VERSUS_ENTRANCE = 3000;
const VERSUS_DURATION = VERSUS_SECONDS * 1000;
const MENU_CHOICE = '[data-menu-columns] > button';
const arrowDirections = {
  ArrowLeft: [-1, 0], ArrowRight: [1, 0],
  ArrowUp: [0, -1], ArrowDown: [0, 1]
};

function wrestlerSprite(id, view) {
  const picture = document.createElement('picture');
  picture.className = 'wrestler-sprite';
  const hasWideEffects = id === 'honky' || id === 'yokozuna';
  const rosterVariant = hasWideEffects && view === 'roster';
  const wide = hasWideEffects && view === 'versus';
  picture.classList.toggle('wrestler-sprite-wide', wide);
  const animation = document.createElement('source');
  animation.media = '(prefers-reduced-motion: no-preference)';
  animation.srcset = `assets/${id}-${rosterVariant ? 'roster' : 'lineup'}.png`;
  const still = document.createElement('img');
  still.src = `assets/${id}-${rosterVariant ? 'roster-profile' : 'profile'}.png`;
  still.alt = '';
  still.width = wide ? 104 : 64;
  still.height = 64;
  picture.append(animation, still);
  return picture;
}

function tile(action, id, title, source, detail) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = action === 'fighter' ? 'roster-tile' : 'match-tile';
  button.dataset.action = action;
  button.dataset.id = id;

  const name = document.createElement('strong');
  name.textContent = title;
  if (action === 'fighter') {
    const art = document.createElement('span');
    art.className = 'roster-card-art';
    art.append(wrestlerSprite(id, 'roster'));
    button.append(art, name);
    return button;
  }

  const image = document.createElement('img');
  image.src = source;
  image.alt = '';
  button.append(image, name);
  if (detail) {
    const pairing = document.createElement('span');
    pairing.textContent = detail;
    button.append(pairing);
  }
  return button;
}

export function createMatchMenu(root, arenas, onStart, reducedMotion, onScreenChange, fighterIds = Object.keys(ROSTER), online = {}) {
  const screens = Object.fromEntries([...root.querySelectorAll('[data-screen]')]
    .map((section) => [section.dataset.screen, section]));
  const get = (id) => root.querySelector(`#${id}`);
  const presetTiles = get('preset-tiles');
  const rosterTiles = get('roster-tiles');
  const arenaTiles = get('arena-tiles');
  const count = get('versus-count');
  const backgroundArena = arenas.night ?? Object.values(arenas)[0];
  const presence = get('room-presence');
  const backdrop = get('menu-backdrop');
  const backdropContext = backdrop.getContext('2d');
  if (!backdropContext) throw new Error('Menu canvas is unavailable');
  [backdrop.width, backdrop.height] = backgroundArena.size;

  const presets = [];
  for (const [id, { arena, player, opponent }] of Object.entries(PRESETS)) {
    if (!arenas[arena] || !fighterIds.includes(player) || !fighterIds.includes(opponent)) continue;
    const pairing = `${ROSTER[player]} — ${ROSTER[opponent]}`;
    presets.push(tile('preset', id, arenas[arena].name, `assets/${arena}-preview.png`, pairing));
  }
  const fighters = fighterIds.map(id => tile('fighter', id, ROSTER[id]));
  const venues = Object.entries(arenas).map(([id, { name }]) => tile('arena', id, name, `assets/${id}-preview.png`));
  presetTiles.replaceChildren(...presets);
  rosterTiles.replaceChildren(...fighters);
  arenaTiles.replaceChildren(...venues);
  screens.home.querySelector('[data-action="presets"]').disabled = !presets.length;
  get('asset-notice').hidden = presets.length === Object.keys(PRESETS).length;

  let difficulty = readDifficulty();
  const difficultyState = get('difficulty-state');
  difficultyState.textContent = DIFFICULTIES[difficulty].label;
  let networkScreen = false;
  let current;
  let highlighted;
  let role;
  let draft;
  let presetId;
  let matchup;
  let elapsed = 0;
  let visibleSince = null;
  let countdownFrame = null;
  let crowdFrame = 0;
  let crowdTimer = null;

  function updateBackdrop() {
    const visible = Boolean(current) && current !== 'versus';
    backdrop.hidden = !visible;
    const animate = visible && !document.hidden && !reducedMotion.matches;
    if (visible) drawArenaBackdrop(backdropContext, backgroundArena, reducedMotion.matches ? 0 : crowdFrame);
    if (animate && crowdTimer === null) {
      const { frames, duration } = backgroundArena.crowd;
      crowdTimer = window.setInterval(() => {
        crowdFrame = (crowdFrame + 1) % frames;
        drawArenaBackdrop(backdropContext, backgroundArena, crowdFrame);
      }, duration * 1000);
    } else if (!animate && crowdTimer !== null) {
      window.clearInterval(crowdTimer);
      crowdTimer = null;
    }
  }

  function highlight(button) {
    if (button === highlighted) return;
    highlighted?.removeAttribute('data-current');
    highlighted = button;
    if (highlighted) highlighted.setAttribute('data-current', '');
  }

  function focusChoice(button, scrollPage = false) {
    if (!button) return;
    const scrollMenu = root.scrollHeight > root.clientHeight;
    button.focus({ preventScroll: scrollMenu || !scrollPage });
    if (!scrollMenu) return;
    const bounds = root.getBoundingClientRect();
    const choice = button.getBoundingClientRect();
    const visibleTop = presence.hidden ? bounds.top : presence.getBoundingClientRect().bottom;
    if (choice.top < visibleTop) root.scrollTop += choice.top - visibleTop - 4;
    else if (choice.bottom > bounds.bottom) root.scrollTop += choice.bottom - bounds.bottom + 4;
  }

  function versusTime(now = window.performance.now()) {
    return elapsed + (visibleSince === null ? 0 : Math.max(0, now - visibleSince));
  }

  function stopCountdown() {
    if (countdownFrame !== null) cancelAnimationFrame(countdownFrame);
    countdownFrame = null;
    elapsed = versusTime();
    visibleSince = null;
  }

  function paintVersus(time) {
    const upper = clamp(time / VERSUS_ENTRANCE, 0, 1);
    const lower = clamp((time - VERSUS_ENTRANCE) / VERSUS_ENTRANCE, 0, 1);
    const style = screens.versus.style;
    style.setProperty('--versus-player-slide', `${-100 * (1 - upper) ** 2}%`);
    style.setProperty('--versus-opponent-slide', `${100 * (1 - lower) ** 2}%`);
    const label = `Fight in ${Math.ceil((VERSUS_DURATION - time) / 1000)}`;
    if (count.textContent !== label) count.textContent = label;
  }

  function show(screen, focusSelector, introTime = 0) {
    stopCountdown();
    if (current) screens[current].hidden = true;
    current = screen;
    const section = screens[screen];
    if (screen === 'versus') {
      elapsed = introTime;
      paintVersus(elapsed);
    }
    section.hidden = false;
    const target = section.querySelector(focusSelector);
    highlight(target?.matches(MENU_CHOICE) ? target : null);
    root.scrollTop = 0;
    focusChoice(target);
    updatePresentation();
    onScreenChange(screen, () => versusTime() / 1000);
  }

  function openHome() {
    networkScreen = false;
    show('home', presets.length ? '[data-action="presets"]' : '[data-action="custom"]');
  }

  function showPresets() {
    show('presets', presetId ? `[data-id="${presetId}"]` : '[data-action="preset"]');
  }

  function showRoster(nextRole, available = fighterIds) {
    role = nextRole;
    rosterTiles.dataset.role = role;
    get('roster-heading').textContent = role === 'player' ? 'Choose your wrestler' : 'Choose your opponent';
    get('picked-player').textContent = ROSTER[draft.player] || '—';
    get('picked-opponent').textContent = ROSTER[draft.opponent] || '—';
    for (const button of rosterTiles.children) {
      const id = button.dataset.id;
      button.hidden = !available.includes(id);
      button.disabled = button.hidden || (role === 'opponent' && id === draft.player);
      button.setAttribute('aria-disabled', String(button.disabled || (networkScreen && id === draft.opponent)));
      button.dataset.picked = id === draft.player ? 'player' : id === draft.opponent ? 'opponent' : '';
      button.setAttribute('aria-pressed', String(id === draft[role]));
    }
    if (networkScreen && current === 'roster') return;
    show('roster', draft[role] ? `[data-id="${draft[role]}"]` : '[data-action="fighter"][aria-disabled="false"]');
  }

  function showArenas(available = Object.keys(arenas)) {
    for (const button of arenaTiles.children) {
      button.disabled = button.hidden = !available.includes(button.dataset.id);
      button.setAttribute('aria-pressed', String(button.dataset.id === draft.arena));
    }
    if (networkScreen && current === 'arenas') return;
    show('arenas', draft.arena ? `[data-id="${draft.arena}"]` : '[data-action="arena"]:not([disabled])');
  }

  function start() {
    if (current !== 'versus') return;
    stopCountdown();
    screens.versus.hidden = true;
    current = null;
    onStart(matchup);
  }

  function queueCountdown() {
    if (current === 'versus' && !document.hidden && countdownFrame === null) {
      visibleSince ??= window.performance.now();
      countdownFrame = requestAnimationFrame(tick);
    }
  }

  function tick(now) {
    countdownFrame = null;
    if (current !== 'versus' || document.hidden) return;
    const time = versusTime(now);
    if (time >= VERSUS_DURATION) {
      if (networkScreen) paintVersus(VERSUS_DURATION);
      else start();
      return;
    }
    paintVersus(time);
    queueCountdown();
  }

  function updatePresentation() {
    updateBackdrop();
    if (document.hidden) stopCountdown();
    else queueCountdown();
  }

  function showVersus(selection, introTime = 0) {
    matchup = networkScreen ? { ...selection } : { ...selection, difficulty };
    const cpu = get('versus-difficulty');
    cpu.hidden = networkScreen;
    cpu.textContent = networkScreen ? '' : `CPU: ${DIFFICULTIES[difficulty].label} · `;
    get('versus-arena').textContent = arenas[matchup.arena].name;
    for (const side of ['player', 'opponent']) {
      const id = matchup[side];
      get(`versus-${side}-art`).replaceChildren(wrestlerSprite(id, 'versus'));
      get(`versus-${side}-name`).textContent = ROSTER[id];
    }
    show('versus', '#versus-arena', introTime);
  }

  function onFocus(event) {
    const button = event.target;
    if (screens[current]?.contains(button) && button.matches(MENU_CHOICE) && !button.disabled) highlight(button);
  }

  function back() {
    if (networkScreen) { online.back(); return true; }
    switch (current) {
      case 'online':
        online.back?.();
        break;
      case 'settings':
        show('home', '[data-action="settings"]');
        break;
      case 'presets':
        openHome();
        break;
      case 'roster':
        if (role === 'opponent') showRoster('player');
        else show('home', '[data-action="custom"]');
        break;
      case 'arenas':
        showRoster('opponent');
        break;
      case 'versus':
        if (presetId) showPresets();
        else showArenas();
        break;
      default:
        return false;
    }
    return true;
  }

  function onClick(event) {
    const button = event.target.closest('button[data-action]');
    if (!button || !current || !screens[current].contains(button) || button.disabled) return;
    if (button.getAttribute('aria-disabled') === 'true') return;
    const { id, action } = button.dataset;
    if (networkScreen && (action === 'fighter' || action === 'arena')) {
      online.select(action, id);
      return;
    }
    switch (action) {
      case 'online':
        online.open?.();
        break;
      case 'difficulty': {
        const levels = Object.keys(DIFFICULTIES);
        difficulty = levels[(levels.indexOf(difficulty) + 1) % levels.length];
        difficultyState.textContent = DIFFICULTIES[difficulty].label;
        try {
          window.localStorage.setItem(DIFFICULTY_KEY, difficulty);
        } catch {
          // The selection still applies for this session.
        }
        break;
      }
      case 'settings':
        show('settings', '[data-action="sound"]');
        break;
      case 'presets':
        presetId = null;
        showPresets();
        break;
      case 'custom':
        presetId = null;
        draft = { player: null, opponent: null, arena: null };
        showRoster('player');
        break;
      case 'preset':
        presetId = id;
        showVersus(PRESETS[id]);
        break;
      case 'fighter':
        draft[role] = id;
        if (role === 'player') {
          if (draft.opponent === id) draft.opponent = null;
          showRoster('opponent');
        } else {
          showArenas();
        }
        break;
      case 'arena':
        draft.arena = id;
        showVersus(draft);
        break;
      case 'back':
        back();
        break;
    }
  }

  function handleKeydown(event) {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const key = event.key || event.code;
    if (key === 'Escape') {
      if (!event.repeat && back()) event.preventDefault();
      return;
    }

    const screen = screens[current];
    if (!screen) return;
    const focused = document.activeElement;
    const inScreen = screen.contains(focused);
    const noFocusedControl = focused === document.body || focused === document.documentElement;
    const entry = inScreen ? focused : noFocusedControl ? highlighted : null;
    if (!entry) return;

    if (['Enter', 'NumpadEnter', ' ', 'Space'].includes(key)) {
      if (entry.matches('button') && (event.repeat || !inScreen)) {
        event.preventDefault();
        if (!event.repeat) entry.click();
      }
      return;
    }

    if (moveChoice(entry, key, true)) event.preventDefault();
  }

  function moveChoice(entry, key, keyboard = false) {
    if (keyboard && entry.dataset.action === 'back' && key === 'ArrowDown' && highlighted) {
      focusChoice(highlighted, true);
      return true;
    }
    const direction = arrowDirections[key];
    if (!direction || !entry.matches(MENU_CHOICE)) return false;
    const grid = entry.parentElement;
    const columns = Number(grid.dataset.menuColumns);
    const [dx, dy] = direction;
    if (dx && columns === 1) return false;

    const buttons = Array.from(grid.children).filter(button => !button.hidden);
    const from = buttons.indexOf(entry);
    if (keyboard && key === 'ArrowUp' && from < columns) {
      const backButton = screens[current].querySelector('[data-action="back"]');
      if (backButton) {
        focusChoice(backButton, true);
        return true;
      }
    }

    const step = dx + dy * columns;
    for (let next = from + step; next >= 0 && next < buttons.length; next += step) {
      if (dx && Math.floor(next / columns) !== Math.floor(from / columns)) break;
      if (!buttons[next].disabled && buttons[next].getAttribute('aria-disabled') !== 'true') {
        focusChoice(buttons[next], keyboard);
        break;
      }
    }
    return true;
  }

  root.addEventListener('focusin', onFocus);
  root.addEventListener('click', onClick);
  return {
    openHome, handleKeydown, updatePresentation, back,
    roomRoster(selection, available) {
      networkScreen = true;
      draft = selection;
      showRoster('player', available);
    },
    roomArenas(selection, available) {
      networkScreen = true;
      draft = selection;
      showArenas(available);
    },
    roomVersus(selection, remaining) {
      networkScreen = true;
      const time = VERSUS_DURATION - remaining * 1000;
      if (current !== 'versus') {
        showVersus(selection, time);
        return;
      }
      elapsed = time;
      visibleSince = document.hidden ? null : window.performance.now();
      paintVersus(elapsed);
      queueCountdown();
    },
    openOnline() {
      networkScreen = false;
      if (current !== 'online') show('online', '#room-heading');
    },
    focusOnline(button) {
      highlight(button);
      focusChoice(button);
    },
    hide() {
      stopCountdown();
      if (current) screens[current].hidden = true;
      current = null;
      updateBackdrop();
    },
    dispose() {
      stopCountdown();
      window.clearInterval(crowdTimer);
      root.removeEventListener('focusin', onFocus);
      root.removeEventListener('click', onClick);
    },
    move(key) { if (highlighted) moveChoice(highlighted, key); },
    confirm() { highlighted?.click(); }
  };
}
