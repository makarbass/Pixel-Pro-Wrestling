import { createRoomMenu } from './room-menu.mjs';
import { interpolate, localView } from './online.mjs';
import {
  availableInteraction, canControlDown, cancelRopePress, canPin, canPinReferee, canReachRopes,
  createMatch, defenseOptions, hasClinchMoves, canCrawlPin, canQueuePin, reversalWindow, STEP, stepMatch
} from './match.mjs';
import { ArtLoadError, loadArt } from './assets.mjs';
import { createRenderer } from './render.mjs';
import { drawPixelText } from './pixel-text.mjs';
import { createMatchMenu } from './menu.mjs';
import { createGameAudio } from './audio.mjs';
import { bindFullscreen } from './fullscreen.mjs';
import { contextAction, createGamepad, joystickJumpDirection } from './gamepad.mjs';
import { createFighterProgress, getFighterProgress } from './fighter-progress.mjs';
import { GRAPPLES, ROSTER, SIGNATURES } from './roster.mjs';
import { advanceReferee, canRefereeCount, refereeHasLeft, REFEREE_ATTACK_LIMIT } from './referee.mjs';

const get = (id) => document.getElementById(id);
const canvas = get('ring');
const stage = canvas.parentElement;
const menuRoot = get('match-menu');
const soundToggle = get('sound-toggle');
const soundState = get('sound-state');
const combatHintsToggle = get('combat-hints-toggle');
const combatHintsState = get('combat-hints-state');
const scoreboard = get('scoreboard');
const stageFooter = get('stage-footer');
const pause = get('pause');
const timer = get('timer');
const timerValue = get('timer-value');
const timerFace = get('timer-face');
const signatureName = get('signature-name');
const grappleName = get('grapple-name');
const signatureCooldown = get('signature-cooldown');
const gamepadSignature = get('gamepad-signature');
const gamepadCooldown = get('gamepad-cooldown');
const overlay = get('overlay');
const overlayCard = overlay.querySelector('.overlay-card');
const overlayHeading = get('overlay-heading');
const overlayText = get('overlay-text');
const overlayActions = get('overlay-actions');
const overlayPrimary = get('overlay-primary');
const overlayMenu = get('overlay-menu');
const gamepadRoot = get('gamepad');
const gamepadGuide = get('gamepad-guide');
const gamepadGuideHome = gamepadGuide.parentElement;
const gamepadPauseHint = get('gamepad-pause-hint');
const call = get('match-call');
const pinHint = get('pin-hint');
const fighterProgress = createFighterProgress(get('fighter-progress'), canvas, scoreboard);
const announcement = get('announcement');
const charges = [get('player-momentum'), get('bot-momentum')];
const reserveToggle = get('reserve-toggle');
const reserveKey = 'pixel-pro-wrestling.reserve-referee';
let reserve = false;
try { reserve = window.localStorage.getItem(reserveKey) === 'on'; } catch { /* Optional preference. */ }
function showReserve() {
  reserveToggle.setAttribute('aria-pressed', String(reserve));
  get('reserve-state').textContent = reserve ? 'On' : 'Off';
}
showReserve();
reserveToggle.addEventListener('click', () => {
  reserve = !reserve;
  showReserve();
  try { window.localStorage.setItem(reserveKey, reserve ? 'on' : 'off'); } catch { /* Keep in memory. */ }
});
const health = [get('player-meter'), get('bot-meter')];
const avatars = [get('player-avatar'), get('bot-avatar')];

const movement = {
  ArrowLeft: 'left', KeyA: 'left',
  ArrowRight: 'right', KeyD: 'right',
  ArrowUp: 'back', KeyW: 'back',
  ArrowDown: 'front', KeyS: 'front'
};
const actions = {
  KeyJ: 'strike', KeyK: 'throw', KeyI: 'jump', KeyE: 'interact', KeyL: 'ropeBreak',
  KeyT: 'taunt', Space: 'pin'
};
const directionKeys = { left: 'ArrowLeft', right: 'ArrowRight', back: 'ArrowUp', front: 'ArrowDown' };
const interactionNames = { climb: 'Climb the turnbuckle', exit: 'Leave the ring', enter: 'Enter the ring' };
const controlLabels = {
  keyboard: { strike: 'J', throw: 'K', jump: 'I', interact: 'E', ropeBreak: 'L', pin: 'Space' },
  gamepad: { strike: 'A', throw: 'B', jump: 'X', interact: 'B + X', ropeBreak: 'B + Y', pin: 'Y' }
};
const resultText = {
  pin: 'Three-count pinfall.',
  knockout: 'Won by knockout.',
  time: 'Time expired.',
  stamina: 'Won by remaining stamina at the time limit.',
  countout: 'Your opponent was counted out.',
  'double-countout': 'Both wrestlers were counted out.'
};
const PIN_RESULT_SECONDS = 0.65;
const held = new Set();
const buffered = new Map();
const gamepadBuffer = new Map();
const gamepadLayout = window.matchMedia('(max-width: 760px), (any-pointer: coarse)');
const landscape = window.matchMedia('(orientation: landscape)');
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
const audio = createGameAudio();
const COMBAT_HINTS_PREFERENCE = 'pixel-pro-wrestling.combat-hints';
let combatHints = readCombatHints();
let selection;
let match;
let art;
let draw;
let menu;
let rooms;
let onlineFight = false;
let latestSnapshot, previousSnapshot, receivedAt, lastHeld;
let mode = 'loading';
let frameId = 0;
let lastTime = null;
let accumulated = 0;
let resultDisplayTime = 0;
let paintedClock, lastThump = -1;
let controlScheme = gamepadLayout.matches ? 'gamepad' : 'keyboard';
let gamepadGuard = false;
let gamepadInteract = false;
let interactDirection;
let strikeDirection;
let interactCancelled = false;
let overlayChoice;

const gamepad = createGamepad(gamepadRoot, {
  onUse() { controlScheme = 'gamepad'; },
  onButton: handleGamepadButton,
  onDirection: handleGamepadDirection,
  onPress: pressGamepadAction,
  onRelease(action, cancelled) {
    if (action === 'context' || action === 'guard') gamepadGuard = false;
    if (action === 'interact') {
      gamepadInteract = false;
      if (cancelled) cancelInteractInput();
    }
  }
});

function bufferAction(buffer, action) {
  if (action === 'interact') interactDirection = movementInput();
  if (action === 'strike') strikeDirection = movementInput();
  buffer.set(action, (buffer.get(action) || 0) + 1);
  if (onlineFight && mode === 'fight') sendOnlineInput();
}

function pressGamepadAction(action) {
  if (mode !== 'fight' || match.end) return;
  if (action === 'pause') {
    pauseFight();
    return;
  }
  const contextual = action === 'context';
  if (action === 'interact') gamepadInteract = true;
  if (contextual) action = contextAction(match, canPin(match, 0) || canPinReferee(match, 0));
  if (action === 'guard') {
    gamepadGuard = true;
    bufferAction(gamepadBuffer, 'block');
    if (!contextual) bufferAction(gamepadBuffer, 'ropeBreak');
  } else {
    bufferAction(gamepadBuffer, action);
  }
}

function updateGamepadGuide() {
  const inPauseOverlay = gamepadLayout.matches && landscape.matches;
  const parent = inPauseOverlay ? overlayCard : gamepadGuideHome;
  if (gamepadGuide.parentElement !== parent) parent.append(gamepadGuide);
  gamepadGuide.hidden = mode !== (inPauseOverlay ? 'paused' : 'fight');
  gamepadPauseHint.hidden = !inPauseOverlay || mode !== 'fight';
}

function updateGamepad(screen) {
  updateGamepadGuide();
  switch (mode) {
    case 'fight':
      gamepad.setScreen({ fight: true, labels: { A: 'Strike', B: 'Grapple', X: 'Jump', Y: 'Block' } });
      break;
    case 'menu':
      gamepad.setScreen(screen === 'versus'
        ? { labels: { B: 'Back' } }
        : { move: true, labels: { A: 'Select', B: screen === 'home' ? '' : 'Back' } });
      break;
    case 'paused':
      gamepad.setScreen({ move: true, labels: { A: 'Select', B: 'Resume' } });
      break;
    case 'result':
      gamepad.setScreen({ move: true, labels: { A: 'Select', B: 'Menu' } });
      break;
    case 'error':
      gamepad.setScreen({ labels: { A: 'Retry' } });
      break;
    default:
      gamepad.setScreen();
  }
}

function handleGamepadButton(button) {
  if (mode === 'menu') {
    if (button === 'A') menu.confirm();
    else if (button === 'B') menu.back();
  } else if (button === 'A' && (mode === 'paused' || mode === 'result' || mode === 'error')) {
    overlayChoice.click();
  } else if (button === 'B') {
    if (mode === 'paused') resumeFight();
    else if (mode === 'result') showMenu();
  }
}

function handleGamepadDirection(direction) {
  if (mode === 'menu') menu.move(directionKeys[direction]);
  else if (mode === 'paused' || mode === 'result') {
    const button = direction === 'left' || direction === 'back' ? overlayPrimary : overlayMenu;
    setOverlayChoice(button);
    button.focus({ preventScroll: true });
  }
}

function describe(text) {
  if (announcement.textContent !== text) announcement.textContent = text;
}

function setOverlayChoice(button) {
  if (overlayChoice === button) return;
  overlayChoice?.removeAttribute('data-current');
  overlayChoice = button;
  button.setAttribute('data-current', '');
}

function showOverlay(heading, body = '', primary = '', menu = true) {
  overlayHeading.textContent = heading;
  overlayText.textContent = body;
  overlayText.hidden = !body;
  overlayPrimary.textContent = primary;
  overlayActions.hidden = !primary;
  overlayMenu.hidden = !menu;
  overlay.hidden = false;
  overlay.scrollTop = 0;
  setOverlayChoice(overlayPrimary);
}

function setMode(next) {
  clearGamepadInput();
  if (next === 'fight') interactCancelled = false;
  mode = next;
  if (mode !== 'fight') fighterProgress.hide();
  const onRing = mode === 'fight' || mode === 'paused' || mode === 'result';
  audio.setTrack(mode === 'fight' || mode === 'menu' ? 'crowd' : null);
  stage.classList.toggle('setup-stage', !onRing);
  canvas.hidden = !onRing;
  scoreboard.hidden = !onRing;
  stageFooter.hidden = !onRing;
  menuRoot.hidden = mode !== 'menu';
  pause.hidden = mode !== 'fight';
  canvas.setAttribute('aria-describedby', gamepadLayout.matches ? 'gamepad-guide' : 'controls-keys');
  if (mode !== 'menu') updateGamepad();
}

function updateScore() {
  const seconds = Math.ceil(match.clock);
  const minutes = Math.floor(seconds / 60);
  const clockText = `${String(minutes).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
  if (paintedClock !== clockText) {
    paintedClock = clockText;
    timerValue.textContent = clockText;
    timer.dateTime = `PT${seconds}S`;
    const ctx = timerFace.getContext('2d');
    const ink = window.getComputedStyle(timerFace).getPropertyValue('--gold').trim() || '#ffcd56';
    ctx.clearRect(0, 0, timerFace.width, timerFace.height);
    drawPixelText(ctx, clockText, timerFace.width / 2, timerFace.height - 2, 3, ink);
  }
  const secondsToReady = Math.ceil(Math.max(0, match.fighters[0].signatureCooldown - 1e-8));
  const cooldownText = secondsToReady > 0 ? `${secondsToReady}s` : match.fighters[0].momentum === 100 ? 'FINISH!' : '';
  if (signatureCooldown.textContent !== cooldownText) {
    signatureCooldown.textContent = cooldownText;
    gamepadCooldown.textContent = cooldownText;
  }

  match.fighters.forEach((fighter, index) => {
    const charge = charges[index];
    if (charge.getAttribute('aria-valuenow') !== String(fighter.momentum)) {
      charge.setAttribute('aria-valuenow', fighter.momentum);
      charge.style.setProperty('--charge', fighter.momentum + '%');
    }
    const meter = health[index];
    const value = String(fighter.health);
    if (meter.getAttribute('aria-valuenow') === value) return;
    meter.setAttribute('aria-valuenow', value);
    meter.style.setProperty('--health', `${value}%`);
  });
}

function refereeCall() {
  const { referee, elapsed } = match;
  const sinceChange = elapsed - referee.changedAt;
  if (referee.phase === 'arriving') return 'Reserve referee';
  if (referee.phase === 'gone' && referee.replacementAt) return 'New referee in ' + Math.ceil(referee.replacementAt - elapsed);
  if (referee.nearFallUntil > elapsed && referee.phase === 'standing' && !match.pin) return 'Only two!';
  if (referee.phase === 'fleeing') return 'Referee fleeing';
  if (referee.phase === 'gone' && sinceChange < 3.3) return 'Referee left';
  if (referee.phase === 'down' && sinceChange < 1.4 && !referee.interaction) {
    return `Referee down · ${referee.attacks}/${REFEREE_ATTACK_LIMIT}`;
  }
  return '';
}

function updateCall(refereeMessage) {
  const { pin, hold, outside, referee } = match;
  const keys = controlLabels[controlScheme];
  const counting = canRefereeCount(referee);
  const callText = refereeMessage || (outside.elapsed > 0 && counting ? 'Outside' : '');
  if (call.textContent !== callText) call.textContent = callText;
  call.hidden = mode !== 'fight' || !callText;
  if (mode !== 'fight' || match.end) {
    setFooterHint('');
    return;
  }

  const [player, opponent] = match.fighters;
  const { knockdown } = player;
  const pinAvailable = canPin(match, 0);
  const refereePinAvailable = canPinReferee(match, 0);
  const refereeAction = referee.interaction;
  const refereePinning = refereeAction?.index === 0 && refereeAction.phase === 'pin';
  const { catchJump, roll } = hold || pin || refereeAction?.index === 0 ? {} : defenseOptions(player, opponent);
  const clinchMoves = hasClinchMoves(match, 0);
  const canLift = canControlDown(match, 0);
  const queue = canQueuePin(match, 0);
  const crawlPin = canCrawlPin(match, 0);
  const reverse = reversalWindow(match, 0);
  const canDrag = canLift && player.surface === 'mat';
  const controlHold = hold?.phase === 'carry' || hold?.phase === 'drag';
  const controlling = controlHold && hold.index === 0;
  if (gamepadLayout.matches) {
    const context = contextAction(match, pinAvailable || refereePinAvailable);
    const escaping = pin?.attacker === 1 || hold?.index === 1;
    let yLabel = player.health > 0 ? 'Block' : '';
    if (context === 'pin') yLabel = escaping ? 'Escape' : knockdown ? 'Get up' : 'Pin';
    if (knockdown && !pin && !controlHold) yLabel = 'Get up';
    if (controlling) yLabel = 'Release';
    if (pin && match.fighters[1 - pin.attacker].health === 0) yLabel = '';
    gamepad.setLabel('Y', clinchMoves ? 'Roll-up' : yLabel);
    gamepad.setLabel('A', clinchMoves ? 'Irish whip' : 'Strike');
    const clinch = hold || refereeAction;
    let bLabel = 'Grapple';
    if (crawlPin) bLabel = 'Pin';
    else if (player.rush) bLabel = player.id === 'booker' ? 'Kick' : 'Clothesline';
    else if (catchJump) bLabel = 'Catch';
    else if (canDrag) bLabel = 'Drag';
    else if (hold?.index === 0 && hold.phase === 'carry' || clinch?.index === 0 && clinch.phase === 'clinch') bLabel = 'Throw';
    else if (controlling || hold?.phase === 'toss') bLabel = '';
    gamepad.setLabel('B', bLabel);
    gamepad.setLabel('X', roll ? 'Roll' : 'Jump');
  }
  if (!combatHints || pin) {
    const canReversePin = combatHints && pin?.attacker === 1 && player.health > 0 &&
      pin.style !== 'reverse' && !pin.tried && pin.elapsed < 0.32 && !canReachRopes(player);
    setFooterHint(canReversePin ? `${keys.ropeBreak} — Reverse pin` : '');
    return;
  }

  let hint = '';
  const action = availableInteraction(player);
  const interaction = action?.name;
  if (reverse) {
    hint = `${keys.ropeBreak} — Reverse!`;
  } else if (queue) {
    hint = `${keys.pin} — Cover on impact`;
  } else if (crawlPin) {
    hint = `${keys.throw} — Pin from the mat`;
  } else if (knockdown && !roll) {
    if (player.id === 'taker' && !player.sitUpUsed && player.health > 0 && match.elapsed - knockdown.startedAt >= 0.3)
      hint = `${controlScheme === 'gamepad' ? 'X + Y' : 'T'} — Sit up`;
    else if (player.surface === 'mat' && knockdown.taps >= knockdown.needed * 0.3) hint = 'Move — Crawl';
  } else if (player.rush?.whipped) {
    hint = 'Irish whip · Block or attack after the rebound';
  } else if (roll || catchJump) {
    hint = [roll && `Direction + ${keys.jump} — Roll`, catchJump && `${keys.throw} — Catch`].filter(Boolean).join(' · ');
  } else if (player.rush) {
    hint = `${keys.strike} — Body press · ${keys.throw} — ${player.id === 'booker' ? 'Kick' : 'Clothesline'} · ${keys.jump} — Jump`;
  } else if (hold) {
    if (hold.phase === 'carry' && controlling) {
      hint = (hold.caughtDive ? `${keys.strike} — Slam · ` : '') + `${keys.throw} — Throw · ${keys.pin} — Release`;
    } else if (hold.phase === 'drag' && controlling) {
      hint = `Move — Drag · ${keys.interact} — Lift · ${keys.pin} — Release`;
    } else if (hold.phase === 'clinch') {
      if (hold.index === 1) hint = `${keys.pin} — Escape ${hold.escape}/${hold.needed}`;
      else if (clinchMoves) hint = `${keys.strike} — Irish whip · ${keys.pin} — Roll-up · ${keys.throw} — Throw · ${keys.interact} — Lift`;
      else if (!hold.contact.signature) hint = `${keys.throw} — Throw · ${keys.interact} — Lift`;
    }
  } else if (refereeAction) {
    if (refereeAction.index === 1) hint = `${keys.strike} — Interrupt`;
    else if (refereePinning) hint = 'Pinning the referee · No count';
    else if (refereeAction.phase === 'clinch' && !refereeAction.signature && !refereeAction.queued) {
      hint = `${keys.throw} — Throw the referee`;
    }
  } else if (canLift) {
    hint = [canDrag && `${keys.throw} — Drag`, `${keys.interact} — Lift`,
      pinAvailable && `${keys.pin} — Pin`].filter(Boolean).join(' · ');
  } else if (pinAvailable) {
    hint = `Press ${keys.pin} to pin`;
    if (opponent.knockdown) hint += ` · ${Math.ceil(opponent.knockdown.deadline - match.elapsed - 1e-8)}s to get up`;
  } else if (refereePinAvailable) {
    hint = `${keys.pin} — Pin the referee`;
  } else if (opponent.attack?.name === 'shove' && player.pose === 'perch') {
    hint = `Shove incoming · ${keys.jump} — Dive`;
  } else if (player.motion?.kind === 'jump' && !player.motion.strike) {
    hint = `${keys.strike} — Air strike`;
  } else if (interaction === 'descend') {
    hint = `${keys.jump} — Dive · ${keys.interact} — Climb down`;
  } else if (interaction === 'rope') {
    const run = player.health > 0 ? `Hold ${keys.interact} — Run the ropes` : '';
    const exit = action.gate ? `Out + tap ${keys.interact} — Leave the ring` : '';
    hint = [run, exit].filter(Boolean).join(' · ');
  } else if (interaction) {
    hint = `${keys.interact} — ${interactionNames[interaction]}`;
  } else if (player.combo) {
    hint = player.combo.hits === 2 ? `${keys.throw} — Finish combo` : `${keys.strike} or ${keys.throw} — Continue combo`;
  }
  if (!hint && opponent.rush && !knockdown) hint = `${keys.strike} — Counter · ${keys.ropeBreak} — Reverse`;
  if (!hint && player.momentum === 100 && !player.signatureCooldown)
    hint = `${controlScheme === 'gamepad' ? 'A + X' : 'Shift + J'} — Finisher ready`;
  if (!hint && refereeHasLeft(referee) && !referee.replacementAt) hint = 'Stamina decides at the time limit';
  setFooterHint(hint);
}

function setFooterHint(hint) {
  if (pinHint.textContent !== hint) pinHint.textContent = hint;
  pinHint.hidden = !hint;
}

function render() {
  let message = '';
  const refereeMessage = refereeCall();
  const progress = mode === 'fight' ? getFighterProgress(match, controlLabels[controlScheme]) : null;
  if (mode === 'fight' && !refereeMessage) {
    if (match.pin && match.pin.count === 0 && (canRefereeCount(match.referee) || match.pin.elapsed < 0.65)) message = 'PIN';
    else if (match.elapsed < 0.65 && !match.outside.elapsed && !match.pin) message = 'FIGHT!';
  }
  const hit = match.impacts.findLast(item => item.heavy);
  if (match.elapsed < lastThump) lastThump = -1;
  if (mode === 'fight' && hit && hit.at > lastThump) {
    lastThump = hit.at;
    audio.thump();
  }
  const anchor = draw(selection.arena, match, !reducedMotion.matches, {
    reducedMotion: reducedMotion.matches,
    presentation: resultDisplayTime,
    call: message,
    progressFighter: progress?.fighter
  });
  updateScore();
  updateCall(refereeMessage);
  fighterProgress.show(progress, anchor, combatHints);
}

function cancelInteractInput() {
  buffered.delete('interact');
  gamepadBuffer.delete('interact');
  interactDirection = undefined;
  interactCancelled = true;
}

function clearKeyboardInput() {
  if (held.has('KeyE') || buffered.has('interact')) cancelInteractInput();
  held.clear();
  buffered.clear();
}

function clearGamepadInput() {
  gamepad.reset();
  gamepadBuffer.clear();
  gamepadGuard = false;
}

function stopClock() {
  cancelAnimationFrame(frameId);
  clearKeyboardInput();
  lastTime = null;
  accumulated = 0;
}

function movementInput() {
  const directions = new Set();
  for (const key of held) {
    if (movement[key]) directions.add(movement[key]);
  }
  if (directions.size) {
    return {
      x: Number(directions.has('right')) - Number(directions.has('left')),
      z: Number(directions.has('front')) - Number(directions.has('back'))
    };
  }
  return gamepad.movement;
}

function input() {
  const count = (action) => (buffered.get(action) || 0) + (gamepadBuffer.get(action) || 0);
  const jump = Boolean(count('jump'));
  const movement = movementInput();
  const direction = jump && movement === gamepad.movement ? joystickJumpDirection(movement) : movement;
  const command = {
    x: direction.x,
    z: direction.z,
    block: held.has('KeyL') || (!match.pin && (gamepadGuard || gamepadBuffer.has('block'))),
    ropeBreak: Boolean(count('ropeBreak')),
    strike: Boolean(count('strike')),
    strikeX: strikeDirection?.x,
    strikeZ: strikeDirection?.z,
    signature: Boolean(count('signature')),
    throw: count('throw'),
    jump,
    interact: Boolean(count('interact')),
    interactHeld: held.has('KeyE') || gamepadInteract,
    cancelInteract: interactCancelled,
    interactX: interactDirection?.x,
    interactZ: interactDirection?.z,
    taunt: Boolean(count('taunt')),
    pin: count('pin')
  };
  buffered.clear();
  gamepadBuffer.clear();
  interactCancelled = false;
  strikeDirection = undefined;
  interactDirection = undefined;
  return command;
}

function sendOnlineInput() {
  if (latestSnapshot?.end) return;
  const cmd = input();
  const changed = !lastHeld || cmd.x !== lastHeld.x || cmd.z !== lastHeld.z ||
    cmd.block !== lastHeld.block || cmd.interactHeld !== lastHeld.interactHeld;
  if (changed || cmd.pin || cmd.throw || cmd.jump || cmd.strike || cmd.interact ||
      cmd.cancelInteract || cmd.signature || cmd.taunt || cmd.ropeBreak) {
    rooms.input(cmd);
    lastHeld = cmd;
  }
}

function onlineFrame(now) {
  if (!onlineFight || !latestSnapshot) return;
  sendOnlineInput();
  const sinceSnapshot = Math.max(0, now - receivedAt);
  const fraction = Math.min(1, sinceSnapshot / 50);
  match = interpolate(previousSnapshot, latestSnapshot, fraction);
  if (match.end) resultDisplayTime = sinceSnapshot / 1000;
  render();
  if (match.end?.reason === 'pin' && resultDisplayTime >= PIN_RESULT_SECONDS) rooms.finishPin();
  if (onlineFight) frameId = requestAnimationFrame(onlineFrame);
}

function showRoomPanel() {
  onlineFight = false;
  if (mode !== 'menu') {
    stopClock();
    setMode('menu');
  }
  overlay.hidden = true;
  call.hidden = true;
  menu.openOnline();
}

function prepareOnlineFight(chosen) {
  stopClock();
  menu.hide();
  selection = chosen;
  onlineFight = true;
  previousSnapshot = latestSnapshot = lastHeld = null;
  resultDisplayTime = 0;
  setMatchPresentation();
}

function receiveSnapshot(value, index) {
  if (document.hidden) {
    rooms.suspend();
    return;
  }
  const first = !latestSnapshot;
  previousSnapshot = latestSnapshot;
  latestSnapshot = localView(value, index);
  receivedAt = performance.now();
  if (first) {
    match = latestSnapshot;
    setMode('fight');
    overlay.hidden = true;
    render();
    focusRing();
    frameId = requestAnimationFrame(onlineFrame);
  }
}

function tick(now) {
  if (mode !== 'fight') return;
  const delta = lastTime === null ? 0 : Math.min(0.1, Math.max(0, (now - lastTime) / 1000));
  lastTime = now;
  if (match.end) resultDisplayTime += delta;
  accumulated += delta;
  while (accumulated + 1e-10 >= STEP && !match.end) {
    const previousPin = match.pin;
    const previousPinCount = previousPin?.count;
    const previousHold = match.hold;
    const previousHoldPhase = previousHold?.phase;
    const previousMotion = match.fighters[0].motion;
    const previousOutside = match.outside.elapsed;
    const previousCount = match.outside.count;
    const previousPoses = match.fighters.map((fighter) => fighter.pose);
    const previousKnockdown = match.fighters[0].knockdown;
    const previousRefereePhase = match.referee.phase;
    const previousRefereeAttacks = match.referee.attacks;
    stepMatch(match, input());
    if (match.end) {
      clearGamepadInput();
      audio.setTrack(null);
    }
    const keys = controlLabels[controlScheme];
    if (match.referee.attacks !== previousRefereeAttacks) {
      describe(refereeHasLeft(match.referee) ? (match.referee.replacementAt ? 'A reserve referee is on the way.' : 'The referee is leaving. Stamina decides at the time limit.') :
        `Referee down. ${match.referee.attacks} of ${REFEREE_ATTACK_LIMIT} attacks.`);
    } else if (previousRefereePhase === 'down' && match.referee.phase === 'standing') {
      describe('The referee is back on his feet.');
    } else if (match.pin !== previousPin) {
      if (!match.pin) describe(match.pinBreak === 'rope' ? 'Rope break. The pin ended.' : 'The pin was broken.');
      else if (match.fighters[1 - match.pin.attacker].health === 0) {
        const progress = getFighterProgress(match, keys);
        describe(['Pin.', progress?.instruction, combatHints && progress?.detail].filter(Boolean).join(' '));
      } else if (match.pin.attacker === 0) describe(combatHints ? `Pin. Tap ${keys.pin} to keep the pin.` : 'Pin.');
      else if (combatHints) {
        const rope = canReachRopes(match.fighters[0]) ? ` Press ${keys.ropeBreak} to grab the rope.` : '';
        describe(`Your opponent is pinning you. Tap ${keys.pin} to kick out.${rope}`);
      } else {
        describe('Your opponent is pinning you.');
      }
    } else if (match.pin && match.pin.count > previousPinCount) {
      describe(`Pin count ${match.pin.count}.`);
    } else if (match.fighters[0].knockdown && match.fighters[0].knockdown !== previousKnockdown) {
      describe(combatHints ?
        `Knockdown. Tap ${keys.pin} ${match.fighters[0].knockdown.needed} times to get up. ${match.fighters[0].knockdown.mutual ? 'Both down. Automatic rise after six seconds.' : 'You have four seconds.'}` :
        'Knockdown.');
    } else if (previousKnockdown && match.fighters[0].pose === 'rise') {
      describe('Getting up.');
    } else if (match.fighters[0].motion?.kind === 'fall' && match.fighters[0].motion !== previousMotion) {
      describe(match.fighters[0].motion.to.surface === 'floor' ?
        'You were knocked over the ropes.' : 'Your opponent shoved you off the turnbuckle.');
    } else if (!previousOutside && match.outside.elapsed && canRefereeCount(match.referee)) {
      describe('The referee started the countout.');
    } else if (previousOutside && !match.outside.elapsed) {
      describe('Both wrestlers returned to the ring.');
    } else if (match.outside.count > previousCount) {
      describe(`Countout ${match.outside.count}.`);
    } else if (match.hold !== previousHold && match.hold) {
      if (match.hold.phase === 'carry') describe(match.hold.index === 0 ? 'Carrying your opponent.' :
        combatHints ? `Lifted. Tap ${keys.pin} to escape.` : 'Lifted.');
      else if (match.hold.phase === 'drag') describe(match.hold.index === 0 ? 'Dragging your opponent.' :
        combatHints ? `Being dragged. Tap ${keys.pin} to escape.` : 'Being dragged.');
      else if (match.hold.contact.signature && (match.hold.index === 0 || !combatHints)) describe('Signature grapple.');
      else if (!combatHints) describe('Grapple.');
      else if (match.hold.index === 1) describe(`Grapple. Tap ${keys.pin} ${match.hold.needed} times to escape.`);
      else if (hasClinchMoves(match, 0)) describe(`Grapple. ${keys.strike} for Irish whip, ${keys.pin} for roll-up, ${keys.throw} to throw or ${keys.interact} to lift.`);
      else describe(`Grapple. Press ${keys.throw} to throw.`);
    } else if (match.hold?.phase === 'throw' && previousHoldPhase === 'clinch') {
      describe('Throw.');
    } else if (previousHoldPhase === 'clinch' && !match.hold) {
      describe(match.fighters.some(f => f.rush?.whipped) ? 'Irish whip.' : 'Grapple released.');
    } else {
      const taunt = match.fighters.find((fighter, index) => fighter.pose === 'taunt' && previousPoses[index] !== 'taunt');
      if (taunt) describe(`${ROSTER[taunt.id]} taunts.`);
    }
    accumulated -= STEP;
  }
  if (match.end && match.referee.phase === 'fleeing') {
    advanceReferee(match.referee, match.elapsed + resultDisplayTime);
  }
  render();
  const resultDelay = match.end?.reason === 'pin' ? PIN_RESULT_SECONDS : 0.4;
  const timedResult = match.end?.reason === 'time' || match.end?.reason === 'stamina';
  if (match.end && match.referee.phase !== 'fleeing' && (timedResult || resultDisplayTime >= resultDelay)) {
    finish();
  } else {
    frameId = requestAnimationFrame(tick);
  }
}

function focusRing() {
  canvas.focus({ preventScroll: true });
}

function startFight(chosen = selection) {
  stopClock();
  selection = chosen;
  setMatchPresentation();
  match = createMatch(selection.player, selection.opponent, { difficulty: selection.difficulty, reserveReferee: reserve });
  resultDisplayTime = 0;
  setMode('fight');
  describe('Match started.');
  overlay.hidden = true;
  render();
  focusRing();
  frameId = requestAnimationFrame(tick);
}

function pauseFight() {
  if (mode !== 'fight' || match.end) return;
  if (onlineFight) { rooms.pause(); return; }
  match.fighters.forEach(cancelRopePress);
  stopClock();
  setMode('paused');
  showOverlay('Paused', '', 'Resume Match');
  render();
  overlayPrimary.focus({ preventScroll: true });
}

function resumeFight() {
  setMode('fight');
  overlay.hidden = true;
  render();
  focusRing();
  frameId = requestAnimationFrame(tick);
}

function finish() {
  stopClock();
  setMode('result');
  const { winner, reason } = match.end;
  const title = winner === 0 ? 'You win' : winner === 1 ? `${ROSTER[match.fighters[1].id]} wins` : 'Draw';
  let text = resultText[reason];
  if (reason === 'countout' && winner === 1) text = 'You were counted out.';
  if (reason === 'stamina' && winner === null) text = 'Time expired with equal stamina.';
  if (reason === 'knockout' && winner === null) text = 'Double knockout.';
  showOverlay(title, text, 'Rematch');
  describe(`${title}. ${text}`);
  render();
  overlayPrimary.focus({ preventScroll: true });
}

function showMenu() {
  stopClock();
  setMode('menu');
  overlay.hidden = true;
  call.hidden = true;
  grappleName.textContent = 'Throw';
  signatureName.textContent = 'Signature move';
  signatureCooldown.textContent = '';
  gamepadCooldown.textContent = '';
  describe('');
  menu.openHome();
}

function setMatchPresentation() {
  const { player, opponent, arena } = selection;
  const view = art.arenas[arena];
  signatureName.textContent = SIGNATURES[player].label;
  gamepadSignature.textContent = SIGNATURES[player].label;
  grappleName.textContent = GRAPPLES[player].label;
  get('venue-name').textContent = view.name;
  stage.style.setProperty('--arena-ratio', view.size.join(' / '));

  [player, opponent].forEach((id, index) => {
    avatars[index].src = art.avatars[id];
    charges[index].setAttribute('aria-label', `${ROSTER[id]} momentum`);
    health[index].setAttribute('aria-label', `${ROSTER[id]} stamina`);
  });
}

async function boot(fresh = false) {
  setMode('loading');
  showOverlay('Loading arena');
  audio.prepare();
  try {
    art = await loadArt({ fresh });
    draw = createRenderer(canvas, art);
    menu = createMatchMenu(menuRoot, art.arenas, startFight, reducedMotion, (screen, versusOffset) => {
      clearGamepadInput();
      updateGamepad(screen);
      if (screen === 'versus') audio.setTrack('versus', versusOffset);
      else audio.setTrack('crowd');
    }, Object.keys(art.avatars), { open: () => rooms.open(), back: () => rooms.back(), select: (action, id) => rooms.select(action, id) });
    rooms = createRoomMenu({ art, menu, reserveReferee: () => reserve, showPanel: showRoomPanel, home: showMenu,
      focus: button => menu.focusOnline(button), fight: prepareOnlineFight, snapshot: receiveSnapshot,
      presentingPin: () => latestSnapshot?.end?.reason === 'pin' && resultDisplayTime < PIN_RESULT_SECONDS });
    showMenu();
    rooms.invitation();
  } catch (error) {
    menu?.dispose();
    menu = undefined;
    console.error(error);
    setMode('error');
    showOverlay('Could not start the game', error instanceof ArtLoadError ? error.message : 'Try again.', 'Retry', false);
    overlayPrimary.focus({ preventScroll: true });
  }
}

function showSoundSetting() {
  soundToggle.setAttribute('aria-pressed', String(audio.enabled));
  soundState.textContent = audio.enabled ? 'On' : 'Off';
}

function readCombatHints() {
  try {
    return window.localStorage.getItem(COMBAT_HINTS_PREFERENCE) !== 'off';
  } catch {
    return true;
  }
}

function showCombatHintsSetting() {
  combatHintsToggle.setAttribute('aria-pressed', String(combatHints));
  combatHintsState.textContent = combatHints ? 'On' : 'Off';
}

showSoundSetting();
soundToggle.addEventListener('click', () => {
  audio.setEnabled(!audio.enabled);
  showSoundSetting();
  if (audio.enabled) audio.activate();
});

showCombatHintsSetting();
combatHintsToggle.addEventListener('click', () => {
  combatHints = !combatHints;
  showCombatHintsSetting();
  try {
    window.localStorage.setItem(COMBAT_HINTS_PREFERENCE, combatHints ? 'on' : 'off');
  } catch {
    // Keep the setting for the current session when storage is unavailable.
  }
});

bindFullscreen(get('fullscreen-toggle'), get('fullscreen-state'), get('fullscreen-install'),
  get('fullscreen-status'), gamepadLayout, clearGamepadInput);

pause.addEventListener('click', pauseFight);
overlayActions.addEventListener('focusin', (event) => {
  if (event.target === overlayPrimary || event.target === overlayMenu) setOverlayChoice(event.target);
});
overlayMenu.addEventListener('click', showMenu);
overlayPrimary.addEventListener('click', () => {
  if (mode === 'paused') resumeFight();
  else if (mode === 'result') startFight();
  else if (mode === 'error') boot(true);
});

window.addEventListener('click', (event) => {
  if (event.isTrusted && !soundToggle.contains(event.target)) audio.activate();
}, { capture: true });
gamepadRoot.addEventListener('pointerup', (event) => {
  if (event.isTrusted) audio.activate();
}, { capture: true });

window.addEventListener('keydown', (event) => {
  const key = event.key || event.code;
  const confirms = key === 'Enter' || key === ' ' || key === 'Space';
  const soundConfirmation = confirms && document.activeElement === soundToggle;
  const gameKey = confirms || key === 'Tab' || key === 'Escape' || key.startsWith('Arrow') ||
    movement[event.code] || actions[event.code];
  if (event.isTrusted && !event.repeat && !event.ctrlKey && !event.metaKey && !event.altKey &&
      gameKey && !soundConfirmation) audio.activate();
  if (mode === 'menu') {
    menu.handleKeydown(event);
    return;
  }
  if (key === 'Escape' && (mode === 'fight' || mode === 'paused')) {
    event.preventDefault();
    if (event.repeat) return;
    if (mode === 'fight') pauseFight();
    else resumeFight();
    return;
  }

  if ((mode === 'paused' || mode === 'result') && !event.ctrlKey && !event.metaKey && !event.altKey) {
    if (key === 'ArrowLeft' || key === 'ArrowUp') {
      event.preventDefault();
      overlayPrimary.focus();
    } else if (key === 'ArrowRight' || key === 'ArrowDown') {
      event.preventDefault();
      overlayMenu.focus();
    }
    return;
  }

  const code = event.code;
  if (mode !== 'fight' || document.activeElement !== canvas || event.ctrlKey ||
      event.metaKey || event.altKey || (!movement[code] && !actions[code])) return;
  event.preventDefault();
  if (event.repeat || held.has(code)) return;
  controlScheme = 'keyboard';
  held.add(code);
  const action = code === 'KeyJ' && event.shiftKey ? 'signature' : actions[code];
  if (action) bufferAction(buffered, action);
});

window.addEventListener('keyup', (event) => held.delete(event.code));
window.addEventListener('blur', () => {
  clearGamepadInput();
  if (onlineFight && mode === 'fight') { clearKeyboardInput(); sendOnlineInput(); }
  else pauseFight();
});
window.addEventListener('resize', clearGamepadInput);
gamepadLayout.addEventListener('change', () => {
  controlScheme = gamepadLayout.matches ? 'gamepad' : 'keyboard';
  clearGamepadInput();
  canvas.setAttribute('aria-describedby', gamepadLayout.matches ? 'gamepad-guide' : 'controls-keys');
  updateGamepadGuide();
});
landscape.addEventListener('change', updateGamepadGuide);
canvas.addEventListener('blur', clearKeyboardInput);
canvas.addEventListener('click', () => {
  if (mode === 'fight') focusRing();
});
document.addEventListener('visibilitychange', () => {
  if (document.hidden) clearGamepadInput();
  if (mode === 'menu') menu.updatePresentation();
  else if (document.hidden && onlineFight) rooms.suspend();
  else if (document.hidden) pauseFight();
  audio.visibilityChanged();
});
reducedMotion.addEventListener('change', () => {
  if (mode === 'menu') menu.updatePresentation();
  else if (mode === 'fight' || mode === 'paused' || mode === 'result') render();
});

window.addEventListener('pagehide', () => rooms?.suspend());
boot();
