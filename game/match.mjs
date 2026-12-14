import { WALK, RUN_SPEED, stats, pace as speedFactor, inertia, load, ropeStretch, walk, impetus, vibrate,
  recoil, advanceRecoil, crawl } from './physics.mjs';
import { DIFFICULTIES, normalizeDifficulty } from './difficulty.mjs';
import {
  RING, FLOOR, EDGES, CORNERS, clamp, matPoint, floorPoint, surfacePoint, nearCorner,
  edgePressed, contactAlong, inward, gatesNear, walkDistance
} from './arena.mjs';
import { GRAPPLES, SIGNATURES, TACTICS } from './roster.mjs';
import { advanceReferee, canHitReferee, canRefereeCount, createReferee, hitReferee,
  knockRefereeDown, refereeHasLeft, walkRefereeAroundFighters } from './referee.mjs';

export { RING } from './arena.mjs';
export const STEP = 1 / 60;
export const MATCH_SECONDS = 120;
export const OUTSIDE_COUNT = 10;
export const escapePresses = (health) => escapeThreshold(health, 8, 6);
export const getUpPresses = (health) => Math.round(4 + 6 * (1 - health / 100));

const EPSILON = 1e-8;
const GRAVITY = 340;
const PERCH_DELAY = 1.25;
const ROPE_LOAD_TIME = 0.25;
const ROPE_TAP_TIME = 0.18;
const TAUNT_DURATION = 0.75;
const TAUNT_COOLDOWN = 3.5;
const SIGNATURE_COOLDOWN = 5;
const COMBO_WINDOW = 0.65;
const COMBO_BUFFER = 0.15;
const IMPACT_DURATION = 0.18;
const DAMAGE_SCALE = 0.6;
const BOT_APPROACH_TIME = 0.75;
const BOT_GUARD_TIME = 1.25;
const RINGSIDE_RETURN = 6.3;
const CLINCH_LIMIT = 1.8;
const CLINCH_WINDUP = 0.5;
const SIGNATURE_CLINCH = 0.7;
const BOT_CLINCH_FINISH = 0.94;
const REFEREE_PIN_TIME = 1.5;
const REFEREE_BOT_INTERVAL = 10;
const REFEREE_BOT_CHANCE = 0.2;
const PIN_RELEASE_TIME = 2.4;
const PIN_PRESSURE_PER_TAP = 0.18;
const BOT_PIN_TAP_INTERVAL = 0.45;
const FRESH_DEFENDER_HEALTH = 80;
const FRESH_BOT_KICK_OUT_TIME = 1.65;
const GET_UP_TIME = 4;
const CATCH_TIME = 0.28;
const CATCH_RECOVERY = 0.20;
const ROLL_TIME = 0.25;
const CARRY_TIME = 8;
const TOSS_TIME = 0.42;
const RISE_TIME = 0.36;
const WEAK_STRIKE_COOLDOWN = 1.2;
const GROUND_JUMP_TIME = 0.55;
const DIVE_CONTACT_TIME = 0.10;
const CORNER_CLIMB_TIME = 0.48;
const BOT_DIVE_DELAY = 0.18;
const BOT_HOME = {
  rush: { x: 116, z: 29 }, grapple: { x: 121, z: 26 },
  corner: { x: 124, z: 33 }, taunt: { x: 122, z: 23 }
};
const STRIKE = { duration: 0.38, impact: 0.14, reach: 23, depth: 9, damage: 10 };
const ATTACKS = {
  strike: STRIKE,
  bodyPress: { duration: 0.72, impact: 0.07, activeUntil: 0.25, reach: 21, depth: 8, damage: 15 },
  clothesline: { duration: 0.34, impact: 0.08, activeUntil: 0.23, reach: 18, depth: 7, damage: 12 },
  throw: { duration: 0.57, impact: 0.22, reach: 17, depth: 8, damage: 20 },
  shove: { duration: 0.48, impact: 0.24, reach: 24, depth: 12 }
};

function escapeThreshold(health, bonus, exponent) {
  const fatigue = 1 - health / 100;
  return Math.round(4 + 6 * fatigue + bonus * fatigue ** exponent);
}

function impactDamage(base, power = 1) {
  return Math.max(1, Math.round(base * power * DAMAGE_SCALE));
}

function wrestler(id, x, facing) {
  return {
    id, x, z: RING.depth / 2, facing, height: RING.height, surface: 'mat',
    health: 100, momentum: 0, vx: 0, vz: 0, braking: 0, recoil: null, hanging: 0,
    sitUpUsed: false, pose: 'idle', age: 0, attack: null, recover: 0, knockdown: null,
    motion: null, corner: null, lean: null, ropePress: null, leanTime: 0, rush: null, tauntCooldown: 0,
    signatureCooldown: 0, weakStrikeCooldown: 0, combo: null, strideDistance: 0, gait: 'walk'
  };
}

export function createMatch(player = 'booker', opponent = 'taker', { random = Math.random, twoPlayer = false, reserveReferee = false, difficulty = 'pro' } = {}) {
  return {
    fighters: [wrestler(player, 57, 1), wrestler(opponent, 143, -1)],
    twoPlayer,
    clock: MATCH_SECONDS,
    elapsed: 0,
    crowdTime: 0,
    pin: null,
    pinBreak: null,
    hold: null,
    impacts: [],
    outside: { elapsed: 0, paused: 0, count: 0 },
    ropes: Object.fromEntries(EDGES.map((edge) => [edge, { flex: 0, position: 0.5 }])),
    end: null,
    referee: createReferee(reserveReferee),
    bot: { difficulty: normalizeDifficulty(difficulty), attackWait: 0, cooldown: 0.30, style: TACTICS[opponent] || 'grapple', random, plan: null, counter: 0,
      nextRefereeAttempt: REFEREE_BOT_INTERVAL, refereePlan: null }
  };
}

function setPose(fighter, pose) {
  if (pose !== 'walk') fighter.vx = fighter.vz = fighter.braking = 0;
  if (pose !== 'lean') fighter.hanging = 0;
  if (pose !== 'rise') fighter.sittingUp = false;
  if (!['hit', 'down'].includes(pose)) fighter.recoil = null;
  if (fighter.pose !== pose) {
    fighter.pose = pose;
    fighter.age = 0;
    if (pose !== 'lean') cancelRopePress(fighter);
    if (pose === 'walk') fighter.strideDistance = 0;
  }
}

function knockDown(match, fighter) {
  const fatigue = 1 - fighter.health / 100;
  fighter.knockdown = { startedAt: match.elapsed, deadline: match.elapsed + GET_UP_TIME,
    taps: 0, needed: getUpPresses(fighter.health), followUp: null };
  if (!match.twoPlayer && fighter === match.fighters[1]) {
    fighter.knockdown.nextBotTap = 0.4;
    fighter.knockdown.botTapInterval = 0.25 + 0.1 * fatigue + 0.12 * match.bot.random();
  }
  fighter.recover = 0;
  setPose(fighter, 'down');
}

function startRise(fighter) {
  fighter.knockdown = null;
  if (fighter.motion?.kind === 'roll') fighter.motion = null;
  fighter.recover = RISE_TIME + inertia(fighter) * 0.14;
  setPose(fighter, 'rise');
}

function inRange(a, b, reach, depth) {
  return Math.abs(a.x - b.x) <= reach && Math.abs(a.z - b.z) <= depth;
}

function setFacing(fighter, opponent) {
  if (Math.abs(opponent.x - fighter.x) > 0.01) {
    fighter.facing = opponent.x > fighter.x ? 1 : -1;
  }
}

function grounded(fighter) {
  return !fighter.corner && (!fighter.motion || ['rebound', 'roll'].includes(fighter.motion.kind));
}

function canAct(fighter) {
  return !fighter.hanging && grounded(fighter) && !fighter.motion && !fighter.attack && !fighter.rush &&
    fighter.recover === 0 && fighter.pose !== 'taunt' && fighter.pose !== 'down' &&
    fighter.pose !== 'clinch' && fighter.pose !== 'held' &&
    fighter.pose !== 'grappling' && !fighter.pose.startsWith('caught');
}

function momentum(fighter, points) {
  fighter.momentum = clamp(fighter.momentum + points, 0, 100);
}
const powerFactor = (fighter) => 0.55 + 0.45 * fighter.health / 100;
export function attackTimeline(fighter) {
  if (!fighter.attack) return null;
  return fighter.attack.name === 'signature' ? SIGNATURES[fighter.id] : ATTACKS[fighter.attack.name];
}

function resetHeight(fighter) {
  fighter.height = fighter.surface === 'mat' ? RING.height : 0;
}

function canUseSignature(fighter) {
  return fighter.surface === 'mat' && fighter.health > 0 && !fighter.lean &&
    fighter.signatureCooldown <= EPSILON && canAct(fighter) && Boolean(SIGNATURES[fighter.id]);
}

function canTaunt(fighter) {
  return fighter.surface === 'mat' && !fighter.lean && fighter.health > 0 && fighter.tauntCooldown <= EPSILON;
}

function routeToGate(fighter, target = fighter) {
  const here = fighter.surface;
  const there = here === 'mat' ? 'floor' : 'mat';
  const gates = gatesNear(here === 'mat' ? target : fighter);
  return gates.reduce((best, gate) => {
    const cost = (item) => walkDistance(fighter, item[here]) + 0.75 * walkDistance(item[there], target);
    return cost(gate) < cost(best) ? gate : best;
  });
}

export function availableInteraction(fighter) {
  if (fighter.corner && !fighter.motion) return { name: 'descend' };
  if (!canAct(fighter)) return null;
  if (fighter.surface === 'mat' && fighter.health > 0) {
    const corner = nearCorner(fighter);
    if (corner) return { name: 'climb', corner };
  }
  const gates = gatesNear(fighter);
  if (fighter.surface === 'floor') {
    const gate = gates.find(item => inRange(fighter, item.floor, 6, 5));
    return gate ? { name: 'enter', gate } : null;
  }
  const edge = fighter.x <= 13 ? 'left' : fighter.x >= RING.width - 13 ? 'right' :
    fighter.z <= 8 ? 'back' : fighter.z >= RING.depth - 8 ? 'front' : null;
  if (!edge) return null;
  const gate = gates[['left', 'right', 'front'].indexOf(edge)];
  const exit = gate && inRange(fighter, gate.mat, 6, 5) ? gate : null;
  return fighter.health > 0 || exit ? { name: 'rope', edge, gate: exit } : null;
}

function beginMotion(fighter, kind, point, surface, height, duration) {
  fighter.lean = null;
  fighter.rush = null;
  fighter.combo = null;
  fighter.motion = {
    kind, duration, elapsed: 0,
    from: { x: fighter.x, z: fighter.z, height: fighter.height },
    to: { ...point, surface, height }
  };
  setPose(fighter, kind === 'rebound' ? 'walk' : kind);
  return fighter.motion;
}

function interact(fighter, action) {
  switch (action.name) {
    case 'climb': {
      const corner = action.corner;
      fighter.corner = corner;
      fighter.facing = inward(corner.side).x;
      beginMotion(fighter, 'climb', corner, 'mat', RING.height + RING.cornerHeight, CORNER_CLIMB_TIME);
      return;
    }
    case 'descend': {
      const { x, z } = fighter.corner;
      beginMotion(fighter, 'descend', matPoint(x, z), 'mat', RING.height, 0.32);
      return;
    }
    default: {
      const entering = action.name === 'enter';
      const destination = entering ? action.gate.mat : action.gate.floor;
      if (Math.abs(destination.x - fighter.x) > 7) fighter.facing = Math.sign(destination.x - fighter.x);
      beginMotion(fighter, action.name, destination, entering ? 'mat' : 'floor',
        entering ? RING.height : 0, entering ? 0.46 : 0.36);
    }
  }
}

function cornerLanding(corner, x, z, fighter) {
  const normal = inward(corner.side).x;
  if (!x && !z) {
    x = normal;
    z = corner.z === 0 ? 1 : -1;
  }
  const length = Math.max(1, Math.hypot(x, z));
  const reach = fighter?.id === 'savage' ? 1.28 : fighter?.id === 'yokozuna' ? 0.68 : 1;
  const landingX = corner.x + x * 61 * reach / length;
  const landingZ = corner.z + z * 30 * reach / length;
  if (x === -normal) {
    const side = normal === 1 ? -FLOOR.side : RING.width + FLOOR.side;
    return { target: floorPoint(landingX, landingZ, { x: side, z: FLOOR.back }), surface: 'floor', duration: 0.88 };
  }
  if (corner.z === RING.depth && z > 0) {
    const target = floorPoint(landingX, landingZ, { x: corner.x, z: FLOOR.threshold });
    return { target, surface: 'floor', duration: 0.88 };
  }
  return { target: matPoint(landingX, landingZ), surface: 'mat', duration: 0.76 };
}

function groundJumpTarget(fighter, x, z) {
  const length = Math.max(1, Math.hypot(x, z));
  const distance = GROUND_JUMP_TIME * speedFactor(fighter) * Math.sqrt(105 / stats(fighter).mass) / length;
  return surfacePoint(fighter, fighter.x + x * WALK.x * distance, fighter.z + z * WALK.z * distance);
}

function beginJump(fighter, command) {
  const x = command.x || 0;
  const z = command.z || 0;
  const corner = fighter.corner;
  const { target, surface, duration } = corner ? cornerLanding(corner, x, z, fighter) : {
    target: groundJumpTarget(fighter, x, z), surface: fighter.surface, duration: GROUND_JUMP_TIME
  };
  if (target.x !== fighter.x) fighter.facing = Math.sign(target.x - fighter.x);
  fighter.corner = null;
  const motion = beginMotion(fighter, 'jump', target, surface, surface === 'mat' ? RING.height : 0, duration);
  motion.fromCorner = Boolean(corner);
  motion.corner = corner;
  motion.strike = Boolean(command.strike);
  if (motion.strike) setPose(fighter, 'dive');
}

function jumpHeight(motion, elapsed) {
  const { from, to, duration } = motion;
  return from.height + (to.height - from.height) * elapsed / duration +
    GRAVITY * elapsed * (duration - elapsed) / 2;
}

function isOverSurface(x, z, surface) {
  const outside = x <= -FLOOR.apron || x >= RING.width + FLOOR.apron || z >= FLOOR.threshold;
  return surface === 'floor' ? outside : !outside;
}

function incomingJump(fighter, opponent, catching = false) {
  const motion = opponent.motion;
  if (motion?.kind !== 'jump' || motion.hit || motion.to.surface !== fighter.surface) return false;
  if (catching && !motion.fromCorner) return false;
  if (!motion.fromCorner) return motion.strike && inRange(fighter, motion.to, 23, 10) &&
    motion.duration - motion.elapsed <= ROLL_TIME + STEP;
  const top = fighter.height + (fighter.knockdown ? 7 : 19);
  const end = Math.min(motion.duration, motion.elapsed + (catching ? CATCH_TIME : ROLL_TIME + STEP));
  for (let time = motion.elapsed; time <= end + EPSILON; time += STEP) {
    const height = jumpHeight(motion, time);
    if (height < fighter.height || height > top || height >= jumpHeight(motion, time - STEP)) continue;
    const progress = time / motion.duration;
    const x = motion.from.x + (motion.to.x - motion.from.x) * progress;
    const z = motion.from.z + (motion.to.z - motion.from.z) * progress;
    if (isOverSurface(x, z, fighter.surface) && inRange(fighter, { x, z }, 23, 10)) return true;
  }
  return false;
}

export function defenseOptions(fighter, opponent) {
  const catchJump = fighter.health > 0 && !fighter.lean && canAct(fighter) && incomingJump(fighter, opponent, true);
  const roll = (fighter.knockdown ? !fighter.knockdown.rolled && !fighter.motion :
    !fighter.corner && !fighter.attack && !fighter.motion && fighter.recover === 0 && fighter.pose !== 'taunt') &&
    (incomingJump(fighter, opponent) || Boolean(fighter.knockdown && fighter.surface === 'mat' &&
      opponent.pose === 'perch' && inRange(fighter, opponent, 82, 40)));
  return { catchJump, roll };
}

function beginRoll(fighter, x, z) {
  const magnitude = Math.hypot(x, z);
  if (x) fighter.facing = Math.sign(x);
  const point = surfacePoint(fighter, fighter.x + x / magnitude * 27, fighter.z + z / magnitude * 21);
  beginMotion(fighter, 'roll', point, fighter.surface, fighter.height, ROLL_TIME);
  if (fighter.knockdown) {
    fighter.knockdown.rolled = true;
    setPose(fighter, 'rollDown');
  }
}

function advanceMotion(match, fighter, command, dt) {
  const motion = fighter.motion;
  const { from, to, kind, duration } = motion;
  if (kind === 'jump' && command.strike && !motion.strike) {
    motion.strike = true;
    motion.lateStrike = motion.elapsed + dt >= duration / 2;
    setPose(fighter, 'dive');
  }
  const previousHeight = fighter.height;
  motion.elapsed = Math.min(duration, motion.elapsed + dt);
  const progress = motion.elapsed / duration;
  const x = from.x + (to.x - from.x) * progress;
  const z = from.z + (to.z - from.z) * progress;
  if ((kind === 'roll' || kind === 'jump' && !motion.fromCorner) && fighter.surface === 'floor') {
    Object.assign(fighter, floorPoint(x, z, fighter));
  } else {
    fighter.x = x;
    fighter.z = z;
  }
  const heightProgress = kind === 'fall' ? progress * progress : progress;
  fighter.height = kind === 'jump' ? jumpHeight(motion, motion.elapsed) :
    from.height + (to.height - from.height) * heightProgress;
  if (kind === 'fall' && to.surface === 'floor') fighter.height += 16 * Math.sin(Math.PI * progress);
  const landed = progress >= 1 - EPSILON;
  const jump = kind === 'jump' ? { motion, previousHeight, landed } : null;
  if (!landed) return jump;

  fighter.height = to.height;
  fighter.surface = to.surface;
  fighter.motion = null;
  if (kind === 'climb') {
    setPose(fighter, 'perch');
  } else {
    fighter.corner = null;
    if (kind === 'rebound' && fighter.rush) {
      if (fighter.rush.queued) beginRunningMove(fighter);
      else {
        fighter.gait = 'run';
        setPose(fighter, 'walk');
      }
    } else if (kind === 'jump') {
      fighter.recover = motion.fromCorner || motion.strike ? 0.28 : 0.11;
      if (motion.lateStrike) fighter.age = 0; // Hold the dive contact pose into landing recovery.
      else setPose(fighter, 'land');
    } else if (kind === 'roll') {
      setPose(fighter, fighter.knockdown ? 'down' : 'idle');
    } else if (kind === 'fall') {
      addImpact(match, fighter, { facing: fighter.facing, atMat: true });
      vibrate(match, fighter);
      fighter.health = Math.max(0, fighter.health - (motion.damage ?? impactDamage(10)));
      knockDown(match, fighter);
      recoil(fighter, { x: 4 * fighter.facing, z: 0 }, 1, true, 4);
    } else {
      setPose(fighter, 'idle');
    }
  }
  return jump;
}

function forwardOf(direction, x, z) {
  return direction.x * x + direction.z * z;
}

function runningMove(command) {
  if (command.throw) return 'clothesline';
  if (command.strike) return 'bodyPress';
  if (command.jump) return 'jump';
  return null;
}

export function cancelRopePress(fighter) {
  fighter.ropePress = null;
  fighter.leanTime = 0;
}

function leanOnRope(fighter, edge) {
  fighter.lean = edge;
  fighter.facing = inward(edge).x || fighter.facing;
  setPose(fighter, 'lean');
}

function updateRopePress(fighter, action, command, dt) {
  if (command.cancelInteract || command.block) {
    cancelRopePress(fighter);
    fighter.lean = null;
    return false;
  }
  const normal = inward(action.edge);
  if (command.interact) {
    const outward = forwardOf(normal, command.interactX ?? command.x ?? 0, command.interactZ ?? command.z ?? 0) < -0.2;
    fighter.ropePress = { edge: action.edge, exit: outward && Boolean(action.gate), elapsed: 0 };
  }
  const press = fighter.ropePress;
  if (!press) return false;
  if (press.edge !== action.edge || forwardOf(normal, command.x || 0, command.z || 0) > 0.2 && !command.interact) {
    cancelRopePress(fighter);
    return false;
  }
  if (!command.interactHeld) {
    cancelRopePress(fighter);
    if (press.exit && action.gate) interact(fighter, { name: 'exit', gate: action.gate });
    else if (fighter.health > 0) {
      fighter.leanTime = ROPE_TAP_TIME;
      leanOnRope(fighter, action.edge);
    }
    return true;
  }
  if (fighter.health > 0) {
    leanOnRope(fighter, action.edge);
    press.elapsed += dt;
    if (press.elapsed + EPSILON >= ROPE_LOAD_TIME) releaseRope(fighter, command);
  }
  return true;
}

function releaseRope(fighter, command) {
  const edge = fighter.lean;
  const direction = inward(edge);
  const compression = Math.min(1, 0.34 + fighter.age / ROPE_LOAD_TIME);
  const rebounds = (fighter.rush?.rebounds || 0) + 1;
  const boost = Math.min(0.20, (rebounds - 1) * (fighter.id === 'warrior' ? 0.12 : 0.08));
  const drift = (direction.x ? command.z : command.x) || 0;
  const force = compression * speedFactor(fighter);
  const target = matPoint(fighter.x + direction.x * 16 * force, fighter.z + direction.z * 10 * force);
  const queued = fighter.rush?.queued || runningMove(command);
  const flex = Math.min(1, fighter.age * 5.6) * ropeStretch(fighter);
  const rebound = beginMotion(fighter, 'rebound', target, 'mat', RING.height, 0.12);
  rebound.edge = edge;
  rebound.flex = flex;
  fighter.rush = { ...direction, compression, queued, rebounds, drift, boost, ramp: 0.12,
    speed: (direction.x ? RUN_SPEED.x : RUN_SPEED.z) * (.66 + .34 * compression) * speedFactor(fighter) * (1 + boost),
    axisInput: Math.sign(direction.x ? command.x || 0 : command.z || 0) };
}

function beginRunningMove(fighter) {
  const { x, z, speed, queued, boost = 0, parried } = fighter.rush;
  fighter.rush.queued = null;
  if (queued === 'jump') {
    const travel = speed * GROUND_JUMP_TIME;
    const target = matPoint(fighter.x + x * travel, fighter.z + z * travel);
    const jump = beginMotion(fighter, 'jump', target, 'mat', RING.height, GROUND_JUMP_TIME);
    jump.running = true;
    jump.boost = boost;
    jump.strike = true;
    setPose(fighter, 'dive');
    return;
  }
  fighter.attack = { name: queued, x, z, speed, boost, parried, time: 0, spent: false };
  if (queued === 'bodyPress') fighter.rush = null;
  setPose(fighter, queued === 'bodyPress' ? 'dive' : 'strike');
}

function advanceRun(fighter, dt) {
  const rush = fighter.rush;
  const acceleration = 0.15 + inertia(fighter) * 0.15;
  rush.ramp = Math.min(acceleration, (rush.ramp || 0) + dt);
  const travel = rush.speed * dt * (0.65 + 0.35 * rush.ramp / acceleration);
  const drift = (rush.drift || 0) * travel;
  const x = fighter.x + rush.x * travel + (rush.z ? drift * 0.4 : 0);
  const z = fighter.z + rush.z * travel + (rush.x ? drift * 0.12 : 0);
  const point = matPoint(x, z);
  Object.assign(fighter, point);
  const edge = edgePressed(x, z, point);
  if (edge) {
    fighter.lean = edge;
    Object.assign(rush, inward(edge));
    if (rush.x) fighter.facing = rush.x;
    setPose(fighter, 'lean');
  } else {
    fighter.gait = 'run';
    setPose(fighter, 'walk');
  }
}

function advanceRunningAttack(fighter, opponent, dt) {
  const attack = fighter.attack;
  const move = ATTACKS[attack.name];
  const body = attack.name === 'bodyPress';
  if (!attack.spent && (!body || attack.time < move.activeUntil)) {
    let travel = attack.speed * dt;
    const dx = opponent.x - fighter.x, dz = opponent.z - fighter.z;
    const ahead = forwardOf(attack, dx, dz);
    if (attack.time < move.activeUntil && grounded(opponent) && opponent.surface === fighter.surface &&
        opponent.pose !== 'down' && ahead >= 0 && Math.abs(attack.x ? dz : dx) <= (attack.x ? move.depth : move.reach)) {
      travel = Math.min(travel, Math.max(0, ahead - (attack.x ? 10 : 6)));
    }
    Object.assign(fighter, matPoint(fighter.x + attack.x * travel, fighter.z + attack.z * travel));
  }
  if (body) {
    const flight = clamp((attack.time + dt) / 0.31, 0, 1);
    fighter.height = RING.height + 8 * Math.sin(Math.PI * flight);
  }
}

function ageFighter(fighter, dt) {
  fighter.age += dt;
  fighter.parry = Math.max(0, (fighter.parry || 0) - dt);
  fighter.tauntCooldown = Math.max(0, fighter.tauntCooldown - dt);
  fighter.signatureCooldown = Math.max(0, fighter.signatureCooldown - dt);
  fighter.weakStrikeCooldown = Math.max(0, fighter.weakStrikeCooldown - dt);
  if (!fighter.combo) return;
  fighter.combo.remaining -= dt;
  if (fighter.combo.remaining < -EPSILON) fighter.combo = null;
}

function comboFollowUp(fighter, command) {
  if (!fighter.combo) return null;
  if (command.throw) return 'throw';
  if (command.strike && fighter.combo.hits === 1) return 'strike';
  return null;
}

function groundTarget(fighter, opponent, referee, move, preference) {
  if (preference === 'opponent' || !canHitReferee(referee) || fighter.surface !== referee.surface ||
      !inRange(fighter, referee, move.reach, move.depth)) return opponent;
  if (preference === 'referee') return referee;
  const splash = move === SIGNATURES[fighter.id] && ['warrior','savage','yokozuna'].includes(fighter.id);
  const opponentAvailable = grounded(opponent) && fighter.surface === opponent.surface && (splash || opponent.pose !== 'down') &&
    (opponent.recover <= EPSILON || fighter.combo && opponent.pose === 'hit' && opponent.recover < move.impact) &&
    inRange(fighter, opponent, move.reach, move.depth);
  return !opponentAvailable || walkDistance(fighter, referee) < walkDistance(fighter, opponent) ? referee : opponent;
}

function startGroundAttack(fighter, opponent, name) {
  const hits = comboFollowUp(fighter, { strike: name === 'strike', throw: name === 'throw' })
    ? fighter.combo.hits : 0;
  const canFollowHit = hits > 0 && opponent.pose === 'hit' && opponent.recover < ATTACKS[name].impact;
  if (!grounded(opponent) || fighter.surface !== opponent.surface || opponent.knockdown || opponent.pose === 'down' ||
      (opponent.recover > EPSILON && opponent.pose !== 'catch' && !canFollowHit)) return;
  setFacing(fighter, opponent);
  fighter.combo = null;
  fighter.attack = { name, time: 0, spent: false, hits };
  setPose(fighter, name);
}

function advanceSignature(fighter, opponent, move, dt) {
  const { time } = fighter.attack;
  const travel = (move.travel || 0) * speedFactor(fighter) * Math.min(dt, Math.max(0, move.impact - time)) / move.impact;
  const ahead = (opponent.x - fighter.x) * fighter.facing;
  const distance = ahead >= 0 && inRange(fighter, opponent, 70, 6) && grounded(opponent) && opponent.surface === 'mat'
    ? Math.min(travel, Math.max(0, ahead - 11)) : travel;
  fighter.x = matPoint(fighter.x + fighter.facing * distance, fighter.z).x;
  if (move.lift) {
    const flight = clamp((time + dt - 0.06) / (move.impact + 0.13 - 0.06), 0, 1);
    fighter.height = RING.height + Math.sin(flight * Math.PI) * move.lift;
  }
}

function advanceAttack(fighter, opponent, command, dt) {
  const attack = fighter.attack;
  const move = attackTimeline(fighter);
  if (move.activeUntil) advanceRunningAttack(fighter, opponent, dt);
  if (attack.name === 'signature') advanceSignature(fighter, opponent, move, dt);
  if (attack.name === 'throw' && command.throw) attack.grabQueued = true;
  if (fighter.combo && move.duration - attack.time <= COMBO_BUFFER + dt) {
    if (command.throw && (fighter.combo.queued === 'throw' || command.throw > 1)) fighter.combo.grabQueued = true;
    fighter.combo.queued ||= comboFollowUp(fighter, command);
  }
  attack.time += dt;
  if (attack.time + EPSILON < move.duration) return;
  fighter.attack = null;
  resetHeight(fighter);
  setPose(fighter, 'idle');
  if (!fighter.combo?.queued) return;
  const { queued: next, grabQueued } = fighter.combo;
  fighter.combo.queued = null;
  startGroundAttack(fighter, opponent, next);
  if (fighter.attack?.name === 'throw' && grabQueued) fighter.attack.grabQueued = true;
}

function advanceWrestler(match, fighter, opponent, command, dt, preference) {
  const { referee } = match;
  const x = command.x || 0;
  const z = command.z || 0;
  ageFighter(fighter, dt);
  advanceRecoil(fighter, dt);
  if (fighter.hanging) {
    fighter.hanging = Math.max(0, fighter.hanging - dt);
    if (!fighter.hanging) fighter.lean = null;
    return null;
  }
  if (fighter.rush?.whipped) {
    if (fighter.motion) {
      advanceMotion(match, fighter, {}, dt);
      if (!fighter.motion) {
        delete fighter.rush.whipped;
        fighter.rush.axisInput = Math.sign(fighter.rush.x ? x : z);
      }
    } else if (fighter.lean) {
      if (fighter.age + EPSILON >= ROPE_LOAD_TIME) {
        releaseRope(fighter, {});
        fighter.rush.whipped = true;
      }
    } else advanceRun(fighter, dt);
    return null;
  }
  if (fighter.motion?.kind === 'roll') return advanceMotion(match, fighter, command, dt);
  if (command.jump && (x || z) && defenseOptions(fighter, opponent).roll) {
    beginRoll(fighter, x, z);
    return null;
  }
  if (fighter.knockdown) {
    crawl(fighter, x, z, dt);
    return null;
  }
  if (command.throw && defenseOptions(fighter, opponent).catchJump) {
    setFacing(fighter, opponent);
    setPose(fighter, 'catch');
    fighter.recover = CATCH_TIME + CATCH_RECOVERY;
    return null;
  }
  if (fighter.rush) {
    const rush = fighter.rush;
    const axisInput = Math.sign(rush.x ? x : z);
    const braking = axisInput !== rush.axisInput && forwardOf(rush, x, z) < 0;
    rush.axisInput = axisInput;
    if (braking || command.block || command.interact || command.taunt || command.signature || command.pin || !fighter.health) {
      fighter.rush = fighter.lean = null;
      if (fighter.motion?.kind === 'rebound') fighter.motion = null;
      if (fighter.attack?.name === 'clothesline') fighter.attack = null;
      setPose(fighter, 'idle');
      if (braking) {
        fighter.vx = rush.x * rush.speed / WALK.x;
        fighter.vz = rush.z * rush.speed / WALK.z;
        fighter.braking = (0.12 + inertia(fighter) * 0.13) / 2.4;
        return null;
      }
    } else if (!fighter.attack) {
      rush.queued ||= runningMove(command);
    }
  }
  if (fighter.motion) return advanceMotion(match, fighter, command, dt);
  if (fighter.attack) {
    advanceAttack(fighter, fighter.attack.target === 'referee' ? referee : opponent, command, dt);
    return null;
  }
  if (fighter.pose === 'taunt') {
    if (fighter.age + EPSILON < TAUNT_DURATION) return null;
    momentum(fighter, 10);
    if (fighter.id === 'honky') fighter.health = Math.min(100, fighter.health + 6);
    setPose(fighter, 'idle');
  }
  if (fighter.recover > 0) {
    fighter.recover = Math.max(0, fighter.recover - dt);
    if (fighter.recover === 0) setPose(fighter, 'idle');
    else if (fighter.pose === 'dive' && fighter.age + EPSILON >= DIVE_CONTACT_TIME) setPose(fighter, 'land');
    return null;
  }

  const exhausted = fighter.health === 0;
  if (exhausted) {
    fighter.lean = null;
    fighter.rush = null;
  }
  if (command.interact || fighter.ropePress) {
    const action = availableInteraction(fighter);
    if (action?.name === 'rope') {
      if (updateRopePress(fighter, action, command, dt)) return null;
    } else {
      cancelRopePress(fighter);
      if (command.interact && !command.cancelInteract && action) {
        interact(fighter, action);
        return null;
      }
    }
  }
  if (fighter.lean && !exhausted) {
    if (command.block) {
      fighter.lean = null;
      setPose(fighter, 'block');
      return null;
    }
    if (fighter.rush) {
      if (fighter.age + EPSILON >= ROPE_LOAD_TIME) releaseRope(fighter, command);
      return null;
    }
    if (!x && !z && fighter.leanTime > 0) {
      fighter.leanTime = Math.max(0, fighter.leanTime - dt);
      if (fighter.leanTime > EPSILON) return null;
    }
    fighter.lean = null;
  }
  if (fighter.rush) {
    if (fighter.rush.queued) beginRunningMove(fighter);
    else advanceRun(fighter, dt);
    return null;
  }
  if (!exhausted && command.jump) {
    beginJump(fighter, command);
    return null;
  }
  if (fighter.corner) return null;

  if (command.signature && canUseSignature(fighter)) {
    const target = groundTarget(fighter, opponent, referee, SIGNATURES[fighter.id], preference);
    setFacing(fighter, target);
    fighter.combo = null;
    fighter.rush = null;
    fighter.signatureCooldown = SIGNATURE_COOLDOWN;
    fighter.attack = { name: 'signature', time: 0, spent: false, finisher: fighter.momentum === 100 };
    if (fighter.attack.finisher) fighter.momentum = 0;
    if (target === referee) fighter.attack.target = 'referee';
    setPose(fighter, 'signature');
    return null;
  }

  if (!exhausted && command.shove && opponent.pose === 'perch') {
    setFacing(fighter, opponent);
    fighter.attack = { name: 'shove', time: 0, spent: false };
    setPose(fighter, 'strike');
    return null;
  }
  const wantsThrow = !exhausted && command.throw;
  if (wantsThrow || command.strike && fighter.weakStrikeCooldown <= EPSILON) {
    const name = wantsThrow ? 'throw' : 'strike';
    const target = groundTarget(fighter, opponent, referee, ATTACKS[name], preference);
    if (target === referee) fighter.combo = null;
    startGroundAttack(fighter, target, name);
    if (fighter.attack) {
      if (exhausted) fighter.weakStrikeCooldown = WEAK_STRIKE_COOLDOWN;
      if (target === referee) fighter.attack.target = 'referee';
      if (name === 'throw' && command.throw > 1) fighter.attack.grabQueued = true;
      return null;
    }
  }
  if (!exhausted && command.block) {
    const run = opponent.rush || (opponent.attack?.speed && opponent.attack);
    if ((command.ropeBreak || command.botCounter) && run && !run.parried) {
      fighter.parry = 0.18;
      run.parried = true;
    }
    setPose(fighter, 'block');
    return null;
  }
  if (command.taunt && canTaunt(fighter)) {
    setFacing(fighter, opponent);
    fighter.tauntCooldown = TAUNT_COOLDOWN;
    fighter.combo = null;
    setPose(fighter, 'taunt');
    return null;
  }

  const { x: nextX, z: nextZ } = walk(fighter, x, z, dt);
  const point = surfacePoint(fighter, nextX, nextZ);
  const edge = !exhausted && fighter.surface === 'mat' && edgePressed(nextX, nextZ, point);
  const movementX = point.x - fighter.x;
  const movementZ = point.z - fighter.z;
  Object.assign(fighter, point);
  if (edge) {
    leanOnRope(fighter, edge);
  } else {
    if (movementX !== 0) fighter.facing = Math.sign(movementX);
    setPose(fighter, movementX || movementZ ? 'walk' : 'idle');
    fighter.gait = 'walk';
  }
  return null;
}

function jumpContactWith(fighter, opponent, jump) {
  const { motion, previousHeight, landed } = jump;
  const sameSurface = grounded(opponent) && opponent.surface === motion.to.surface;
  const overlap = sameSurface && opponent.motion?.kind !== 'roll' && inRange(fighter, opponent, 23, 10);
  if (motion.running) {
    if (landed && overlap && opponent.pose !== 'block') {
      return { damage: 10 * (1 + motion.boost), facing: fighter.facing, fall: true, aerial: true, atMat: true,
          running: true, diving: true };
    }
    return null;
  }
  if (motion.fromCorner) {
    const top = opponent.height + (opponent.pose === 'down' ? 7 : 19);
    const overTarget = isOverSurface(fighter.x, fighter.z, opponent.surface);
    if (overlap && overTarget && fighter.height < previousHeight &&
        fighter.height <= top && previousHeight >= opponent.height) {
      return { damage: fighter.id === 'yokozuna' ? 26 : 20,
          fall: true, facing: fighter.facing, atMat: true, aerial: true, diving: true, cornerDive: true };
    }
  } else if (landed && motion.strike && overlap && opponent.pose !== 'block') {
    return { damage: 10, fall: false, facing: fighter.facing, aerial: true };
  }
  return null;
}

function jumpContact(match, fighter, opponent, referee, jump) {
  const { motion, landed } = jump;
  if (motion.hit) return null;
  const opponentHit = jumpContactWith(fighter, opponent, jump);
  const refereeHit = !motion.running && !opponentHit && canHitReferee(referee) && jumpContactWith(fighter, referee, jump);
  if (opponentHit || refereeHit) {
    motion.hit = true;
    motion.hitOpponent = Boolean(opponentHit);
    if (opponentHit && motion.running && !opponent.knockdown) {
      fighter.proneUntil = match.elapsed + 0.36;
      fighter.recover = 0.52;
      setPose(fighter, 'land');
    }
    return opponentHit || { ...refereeHit, referee: true, heavy: motion.fromCorner };
  }
  if (landed && motion.fromCorner) {
    const cost = fighter.id === 'yokozuna' ? 10 : fighter.id === 'savage' ? 8 : 5;
    momentum(fighter, -10);
    receiveAttack(match, fighter, { damage: cost, fall: true, atMat: true, power: 1,
      facing: fighter.facing, push: { x: 6 * fighter.facing, z: 0 }, miss: true });
  }
  return null;
}

function groundContactWith(fighter, opponent, move, againstReferee = false) {
  const { attack } = fighter;
  if (attack.name === 'shove') {
    return opponent.pose === 'perch' && inRange(fighter, opponent, move.reach, move.depth)
      ? { corner: opponent.corner, damage: 10, facing: fighter.facing }
      : null;
  }
  const splash = !againstReferee && opponent.knockdown && opponent.motion?.kind !== 'roll' &&
    (attack.name === 'bodyPress' || attack.name === 'signature' && ['warrior','savage','yokozuna'].includes(fighter.id));
  if (!grounded(opponent) || fighter.surface !== opponent.surface || (!splash && (opponent.knockdown || opponent.pose === 'down')) || opponent.recover > EPSILON && opponent.pose !== 'catch' ||
      !inRange(fighter, opponent, move.reach, move.depth)) return null;
  if (move.activeUntil) {
    if (forwardOf(attack, opponent.x - fighter.x, opponent.z - fighter.z) < -3) return null;
    if (opponent.pose === 'block' && (!opponent.parry || opponent.health <= 0)) return { blocked: true };
    const kick = fighter.id === 'booker' && attack.name === 'clothesline';
    const distance = (kick ? 11 : 8) * (1 + (attack.boost || 0));
    return { damage: move.damage * (1 + (attack.boost || 0)), fall: true, facing: fighter.facing,
      push: { x: attack.x * distance, z: attack.z * distance }, running: true,
      diving: attack.name === 'bodyPress', aerial: Boolean(splash) };
  }
  if (attack.name === 'strike' && opponent.pose === 'block') return null;
  if ((opponent.x - fighter.x) * fighter.facing < -3) return null;
  if (attack.name === 'signature') {
    if (!againstReferee && attack.reversed && canAct(opponent) && opponent.health) return { reversed: true };
    if (opponent.pose === 'block' && !move.grab) return null;
    return { damage: move.damage * (attack.finisher ? 1.5 : 1), grab: move.grab, signature: true,
      finisher: attack.finisher, aerial: Boolean(splash), fall: move.fall, facing: fighter.facing,
      push: { x: fighter.facing * (move.fall ? 11 : 6), z: 0 } };
  }
  if (!againstReferee && opponent.rush && !opponent.lean && !opponent.motion && !fighter.rush &&
      forwardOf(opponent.rush, fighter.x - opponent.x, fighter.z - opponent.z) >= 0) {
    if (attack.name === 'strike') return { damage: 18 + 4 * (opponent.rush.boost || 0),
      fall: true, facing: fighter.facing, counter: true };
    if (attack.name === 'throw') return { damage: 22, facing: fighter.facing,
      grab: GRAPPLES[fighter.id].style, queued: true, counter: true };
  }
  const hits = attack.hits || 0;
  if (attack.name === 'strike' && !againstReferee && fighter.health > 0) {
    fighter.combo = { hits: hits + 1, remaining: COMBO_WINDOW, queued: null };
  }
  const bonus = attack.name === 'throw' ? hits * 3 : hits * 2;
  return { damage: move.damage + bonus, combo: hits > 0, facing: fighter.facing,
    grab: attack.name === 'throw' ? GRAPPLES[fighter.id].style : undefined, queued: attack.grabQueued };
}

function attackContact(fighter, opponent, referee) {
  const { attack } = fighter;
  if (!attack || attack.spent) return null;
  const move = attackTimeline(fighter);
  if (attack.time + EPSILON < move.impact) return null;
  if (move.activeUntil && attack.time > move.activeUntil + EPSILON) return null;
  let contact = attack.target !== 'referee' && groundContactWith(fighter, opponent, move);
  if (!contact && canHitReferee(referee) && attack.name !== 'shove') {
    const hit = groundContactWith(fighter, referee, move, true);
    if (hit) contact = { ...hit, referee: true, heavy: attack.name !== 'strike' };
  }
  attack.spent = Boolean(contact) || !move.activeUntil;
  if (contact && move.activeUntil) fighter.rush = null;
  if (contact?.blocked) {
    fighter.attack = null;
    resetHeight(fighter);
    fighter.recover = 0.24;
    setPose(fighter, 'hit');
  }
  if (contact && !contact.blocked && !contact.referee) {
    attack.landed = true;
    attack.contactTime = attack.time;
  }
  return contact && !contact.blocked ? contact : null;
}

function scaleAttack(fighter, attack) {
  if (!attack) return null;
  const power = powerFactor(fighter);
  return { ...attack, damage: impactDamage(attack.damage, power), power };
}

function addImpact(match, fighter, attack) {
  const { x: victimX, z: victimZ, height } = fighter;
  const direction = attack.push || { x: attack.facing, z: 0 };
  match.impacts.push({
    x: victimX - Math.sign(direction.x) * 3,
    z: victimZ - Math.sign(direction.z) * 2,
    height: attack.atMat ? height + 3 : height + 17,
    xDirection: Math.sign(direction.x), zDirection: Math.sign(direction.z),
    heavy: Boolean(attack.heavy || attack.fall || attack.corner || attack.atMat),
    at: match.elapsed, until: match.elapsed + IMPACT_DURATION
  });
}

function receiveAttack(match, fighter, attack) {
  fighter.combo = null;
  addImpact(match, fighter, attack);
  if (!attack.miss) {
    const source = match.fighters[1 - match.fighters.indexOf(fighter)];
    momentum(source, attack.counter || attack.cornerDive ? 15 : attack.atMat && !attack.aerial ? 12 :
      attack.combo ? 8 : 3);
    if (attack.finisher) momentum(fighter, -25);
  }
  if (attack.fall || attack.atMat) vibrate(match, fighter, attack.finisher ? 0.55 : 0.32);
  if (attack.corner) {
    const { x, z, side } = attack.corner;
    const target = matPoint(x + inward(side).x * 22, z + (z === 0 ? 9 : -9));
    fighter.corner = null;
    const motion = beginMotion(fighter, 'fall', target, 'mat', RING.height, 0.33);
    motion.corner = attack.corner;
    motion.damage = attack.damage;
    return;
  }
  const exhaustedBeforeHit = fighter.health === 0;
  fighter.health = Math.max(0, fighter.health - attack.damage);
  if (fighter.knockdown) {
    if (attack.aerial) fighter.knockdown.taps = Math.max(0, fighter.knockdown.taps - 2);
    return;
  }
  fighter.attack = null;
  fighter.lean = null;
  fighter.motion = null;
  fighter.rush = null;
  resetHeight(fighter);
  const fall = attack.fall || exhaustedBeforeHit;
  const push = attack.push || { x: attack.facing * (fall ? 9 : 3), z: 0 };
  if (attack.running && !attack.aerial && fighter.surface === 'mat' && fighter.health <= 20) {
    const gate = outwardGate(fighter, Math.sign(push.x), Math.sign(push.z));
    if (gate) {
      beginMotion(fighter, 'fall', gate.floor, 'floor', 0, 0.44).damage = 0;
      return;
    }
  }
  if (fall) knockDown(match, fighter);
  else {
    fighter.recover = 0.23;
    setPose(fighter, 'hit');
  }
  recoil(fighter, push, attack.power, fall, !fall ? 0 : attack.finisher ? 8 :
    attack.atMat && !attack.miss ? 6 : attack.running ? 3 : 4);
}

function beginHold(match, index, contact) {
  if (match.clock === 0) return;
  const attacker = match.fighters[index];
  const defender = match.fighters[1 - index];
  match.hold = {
    index, contact, phase: 'clinch', elapsed: 0, duration: CLINCH_LIMIT,
    escape: 0, needed: escapePresses(defender.health), nextBotTap: 0.24, queued: !!contact.queued
  };
  defender.facing = -attacker.facing;
  for (const fighter of [attacker, defender]) {
    fighter.attack = null;
    fighter.rush = null;
    fighter.lean = null;
    fighter.motion = null;
    fighter.combo = null;
  }
  Object.assign(defender, surfacePoint(defender, attacker.x + attacker.facing * 11, attacker.z + 1));
  resetHeight(attacker);
  resetHeight(defender);
  setPose(attacker, 'clinch');
  setPose(defender, 'held');
}

function pulse(state, interval, elapsed = state.elapsed) {
  const taps = Math.max(0, Math.floor((elapsed - state.nextBotTap + EPSILON) / interval) + 1);
  state.nextBotTap += taps * interval;
  return taps;
}

function updateKnockdowns(match, previous, commands) {
  const knockedOut = [];
  for (const [index, fighter] of match.fighters.entries()) {
    const down = fighter.knockdown;
    if (!down || down !== previous[index]) continue;
    if (fighter.id === 'taker' && !fighter.sitUpUsed && fighter.health > 0 && !fighter.motion &&
        commands[index].taunt && match.elapsed - down.startedAt >= 0.3) {
      fighter.sitUpUsed = true;
      startRise(fighter);
      fighter.sittingUp = true;
      fighter.recover = 0.38;
      continue;
    }
    const now = Math.min(match.elapsed, down.deadline);
    if (!match.twoPlayer && index === 1) {
      down.taps += pulse(down, down.botTapInterval, now - down.startedAt);
    } else if (match.elapsed <= down.deadline + EPSILON) {
      down.taps += Number(commands[index].pin || 0);
    }
    if (down.taps >= down.needed || (down.mutual && match.elapsed + EPSILON >= down.deadline)) startRise(fighter);
    else if (match.elapsed + EPSILON >= down.deadline) knockedOut.push(index);
  }
  if (knockedOut.length) {
    match.end = { winner: knockedOut.length === 2 ? null : 1 - knockedOut[0], reason: 'knockout' };
  }
}

function releaseHold(match) {
  const { index, phase, elapsed } = match.hold;
  const attacker = match.fighters[index];
  const defender = match.fighters[1 - index];
  if (phase === 'toss') Object.assign(defender, surfacePoint(attacker, defender.x, defender.z));
  if (phase === 'drag' && defender.knockdown) {
    defender.knockdown.startedAt += elapsed;
    defender.knockdown.deadline += elapsed;
  }
  match.hold = null;
  for (const fighter of [attacker, defender]) {
    resetHeight(fighter);
    fighter.recover = fighter.knockdown ? 0 : 0.18;
    setPose(fighter, fighter.knockdown ? 'down' : 'idle');
  }
}

export function canControlDown(match, index) {
  const attacker = match.fighters[index];
  const defender = match.fighters[1 - index];
  return match.clock > 0 && !match.hold && !match.pin && !match.referee.interaction &&
    attacker.health > 0 && !attacker.lean && canAct(attacker) &&
    attacker.surface === defender.surface && defender.knockdown?.deadline > match.elapsed && !defender.motion &&
    inRange(attacker, defender, 20, 10);
}

function placeControlledFighter(attacker, defender, dragging, lift = 24) {
  const offset = dragging ? -14 : 5;
  const target = surfacePoint(attacker, attacker.x + attacker.facing * offset, attacker.z);
  if (dragging) {
    const gap = Math.hypot(target.x - defender.x, target.z - defender.z);
    const step = gap > EPSILON ? Math.min(1, 2 / gap) : 1;
    defender.x += (target.x - defender.x) * step;
    defender.z += (target.z - defender.z) * step;
  } else Object.assign(defender, target);
  resetHeight(defender);
  if (!dragging) defender.height += lift;
}

function beginCarry(match, index, escape = 0) {
  const attacker = match.fighters[index];
  const defender = match.fighters[1 - index];
  const startLift = clamp(defender.height - attacker.height, 0, 24);
  match.hold = {
    index, phase: 'carry', elapsed: 0, duration: CARRY_TIME,
    escape, needed: escapePresses(defender.health), nextBotTap: 0.24, startLift
  };
  for (const fighter of [attacker, defender]) {
    fighter.motion = fighter.attack = fighter.combo = fighter.lean = fighter.rush = null;
    fighter.recover = 0;
  }
  defender.surface = attacker.surface;
  defender.knockdown = null;
  defender.facing = attacker.facing;
  placeControlledFighter(attacker, defender, false, startLift);
  setPose(attacker, 'carry');
  setPose(defender, 'carried');
}

function beginGroundControl(match, index, command) {
  const attacker = match.fighters[index];
  if ((!command.interact && !(command.throw && attacker.surface === 'mat')) || !canControlDown(match, index)) return false;
  const defender = match.fighters[1 - index];
  setFacing(attacker, defender);
  if (command.interact) beginCarry(match, index);
  else {
    match.hold = { index, phase: 'drag', elapsed: 0,
      escape: 0, needed: escapePresses(defender.health), nextBotTap: 0.24 };
    attacker.combo = null;
    attacker.facing *= -1;
    defender.facing = attacker.facing;
    placeControlledFighter(attacker, defender, true);
    setPose(attacker, 'drag');
    setPose(defender, 'dragged');
  }
  return true;
}

function catchDive(match, index, jumper, jump) {
  const catcher = match.fighters[index];
  if (match.clock === 0 || !jump?.motion.fromCorner || jump.motion.hit || catcher.pose !== 'catch' ||
      catcher.age > CATCH_TIME + EPSILON || !jumpContactWith(jumper, catcher, jump)) return false;
  beginCarry(match, index);
  match.hold.caughtDive = true;
  momentum(catcher, 15);
  return true;
}

function outwardGate(attacker, x, z) {
  if (attacker.surface !== 'mat') return null;
  const [left, right, front] = gatesNear(attacker);
  if (attacker.x <= 14 && x < -0.5) return left;
  if (attacker.x >= RING.width - 14 && x > 0.5) return right;
  if (attacker.z >= RING.depth - 8 && z > 0.5) return front;
  return null;
}

function beginCarryToss(hold, attacker, defender, command, slam = false) {
  const x = command.x || 0, z = command.z || 0;
  const length = Math.hypot(x, z) || 1;
  const dx = x || z ? x / length : attacker.facing;
  const dz = z / length;
  if (dx) attacker.facing = Math.sign(dx);
  const gate = slam ? null : outwardGate(attacker, dx, dz);
  const landing = gate?.floor || surfacePoint(attacker, attacker.x + dx * (slam ? 12 : 30), attacker.z + dz * 20);
  Object.assign(hold, { phase: 'toss', slam, elapsed: 0, duration: slam ? 0.32 : TOSS_TIME,
    from: { x: defender.x, z: defender.z, height: defender.height },
    to: { ...landing, surface: gate ? 'floor' : attacker.surface, height: gate ? 0 : attacker.height } });
  defender.facing = attacker.facing;
  setPose(attacker, 'toss');
  setPose(defender, 'fall');
}

function updateControlHold(match, commands, dt, attacker, defender) {
  const hold = match.hold;
  if (hold.phase === 'toss') {
    const progress = clamp(hold.elapsed / hold.duration, 0, 1);
    const { from, to } = hold;
    defender.x = from.x + (to.x - from.x) * progress;
    defender.z = from.z + (to.z - from.z) * progress;
    defender.height = from.height + (to.height - from.height) * progress ** 2 + 8 * Math.sin(Math.PI * progress);
    if (progress + EPSILON >= 1) {
      match.hold = null;
      defender.surface = to.surface;
      receiveAttack(match, defender, scaleAttack(attacker, {
        damage: hold.slam ? 23 : 20, fall: true, atMat: true, facing: attacker.facing, push: { x: 0, z: 0 }
      }));
      attacker.recover = hold.slam ? 0.38 : 0.18;
      setPose(attacker, hold.slam ? 'land' : 'idle');
      if (hold.cover && defender.surface === 'mat' && match.clock > 0 && inRange(attacker, defender, 32, 21))
        startPin(match, hold.index, 'cover');
    }
    return;
  }
  const dragging = hold.phase === 'drag';
  const cpuAttacker = !match.twoPlayer && hold.index === 1;
  const cpuDefender = !match.twoPlayer && hold.index === 0;
  let command = commands[hold.index];
  if (cpuAttacker) {
    if (dragging) {
      command = canReachRopes(defender) ? steer(attacker, { x: RING.width / 2, z: RING.depth / 2 }) : { pin: true };
    } else command = carryBotCommand(attacker, hold);
  }
  const defense = commands[1 - hold.index];
  hold.escape += cpuDefender ? pulse(hold, 0.20) : Number(defense.pin || 0);
  const finished = dragging ? match.clock === 0 : hold.elapsed + EPSILON >= hold.duration;
  if (command.pin || hold.escape >= hold.needed || finished) {
    if (dragging && cpuAttacker && command.pin && hold.escape < hold.needed && !finished) {
      defender.knockdown.followUp = { kind: 'pin' };
    }
    releaseHold(match);
    return;
  }
  if (dragging && command.interact) {
    beginCarry(match, hold.index, hold.escape);
    return;
  }
  if (hold.caughtDive && command.strike) {
    beginCarryToss(hold, attacker, defender, {}, true);
    return;
  }
  if (!dragging && command.throw) {
    beginCarryToss(hold, attacker, defender, command);
    return;
  }
  const x = command.x || 0, z = command.z || 0;
  const distance = dt * speedFactor(attacker) * 0.5 * (1 - 0.35 * load(attacker, defender)) / Math.max(1, Math.hypot(x, z));
  if (x) attacker.facing = Math.sign(x);
  const point = surfacePoint(attacker, attacker.x + x * WALK.x * distance, attacker.z + z * WALK.z * distance);
  if (point.x === attacker.x && point.z === attacker.z) attacker.age = 0;
  Object.assign(attacker, point);
  defender.facing = attacker.facing;
  const lift = dragging ? 0 : hold.startLift + (24 - hold.startLift) * Math.min(1, hold.elapsed / (0.16 + 0.25 * load(attacker, defender)));
  placeControlledFighter(attacker, defender, dragging, lift);
}

function carryBotCommand(attacker, hold) {
  if (hold.caughtDive && attacker.id === 'yokozuna' && hold.elapsed >= 0.2) return { strike: true };
  const gate = gatesNear(attacker).find(({ mat }) => attacker.surface === 'mat' && inRange(attacker, mat, 20, 8));
  if (gate) {
    const x = Math.sign(gate.floor.x - gate.mat.x);
    const z = x ? 0 : 1;
    if (outwardGate(attacker, x, z)) return { x, z, throw: true };
    return { x, z };
  }
  return hold.elapsed >= 0.50 ? { throw: true } : {};
}

export function hasClinchMoves(match, index) {
  const hold = match.hold;
  return hold?.phase === 'clinch' && hold.index === index && !hold.contact?.signature && !hold.queued && !hold.move &&
    match.fighters?.[index]?.surface === 'mat';
}

function whipDirection(attacker, x = 0, z = 0) {
  if (Math.abs(z) > Math.abs(x)) return { x: 0, z: Math.sign(z) };
  return { x: Math.sign(x) || attacker.facing, z: 0 };
}

function botClinchCommand(match, hold, defender) {
  if (hold.elapsed + EPSILON < BOT_CLINCH_FINISH) return {};
  if (hasClinchMoves(match, hold.index)) {
    const roll = match.bot.random();
    if (defender.health <= 40 && !canReachRopes(defender) && !refereeHasLeft(match.referee) && roll < 0.45) {
      return { pin: true };
    }
    if (roll >= 0.45 && roll < 0.70) return { strike: true };
  }
  return { throw: true };
}

function finishClinchMove(match, hold, attacker, defender) {
  match.hold = null;
  if (hold.move === 'rollUp') {
    startPin(match, hold.index);
    return;
  }
  const { x, z } = hold.direction;
  const speed = (x ? RUN_SPEED.x : RUN_SPEED.z) * speedFactor(attacker);
  defender.rush = { x, z, speed, whipped: true, queued: null, axisInput: 0 };
  if (x) defender.facing = attacker.facing = x;
  defender.gait = 'run';
  setPose(defender, 'walk');
  setPose(attacker, 'idle');
  attacker.recover = 0.18;
  if (!match.twoPlayer && hold.index === 1 && match.bot.difficulty === 'legend') {
    match.bot.awaitingRebound = true;
  }
}

export function reversalWindow(match, index) {
  const hold = match.hold;
  const f = match.fighters[index];
  if (!hold) {
    const source = match.fighters[1 - index];
    const attack = source.attack;
    const move = SIGNATURES[source.id];
    return Boolean(attack?.name === 'signature' && !move.grab && attack.target !== 'referee' &&
      !attack.spent && !attack.tried && f.health && canAct(f) &&
      move.impact - attack.time <= (f.id === 'bret' ? 0.20 : 0.14));
  }
  if (hold.index === index || hold.tried || hold.reversed || !f.health ||
      !['clinch', 'throw'].includes(hold.phase)) return false;
  const bonus = f.id === 'bret' ? 0.06 : 0;
  const span = (hold.contact.signature ? 0.14 : hold.phase === 'clinch' ? 0.25 : 0.20) + bonus;
  const start = hold.phase === 'clinch' ? 0.12 : hold.duration * 0.18;
  return hold.elapsed >= start && hold.elapsed < start + span;
}

function reverseHold(match, hold, attacker, defender) {
  const index = 1 - hold.index;
  const behind = hold.phase === 'throw';
  resetHeight(defender);
  if (behind) {
    const next = surfacePoint(attacker, attacker.x - attacker.facing * 11, attacker.z);
    Object.assign(defender, next);
  }
  setFacing(defender, attacker);
  const special = defender.id === 'ddp' && behind;
  beginHold(match, index, scaleAttack(defender, { damage: special ? 26 : 20,
    facing: defender.facing, grab: GRAPPLES[defender.id].style, signature: special,
    queued: behind, counter: behind }));
  match.hold.reversed = true;
  if (behind) match.hold.elapsed = special ? SIGNATURE_CLINCH : CLINCH_WINDUP;
  if (!behind) momentum(defender, 15);
}

function updateHold(match, commands, dt) {
  const hold = match.hold;
  const attacker = match.fighters[hold.index];
  const defender = match.fighters[1 - hold.index];
  hold.elapsed += dt;
  ageFighter(attacker, dt);
  ageFighter(defender, dt);
  if (hold.phase === 'carry' || hold.phase === 'drag' || hold.phase === 'toss') {
    updateControlHold(match, commands, dt, attacker, defender);
    return;
  }
  const cpu = !match.twoPlayer && hold.index === 0;
  const available = reversalWindow(match, 1 - hold.index);
  if (cpu && available && hold.botReverse === undefined) {
    hold.botReverse = match.bot.random() < DIFFICULTIES[match.bot.difficulty].block * 0.45;
  }
  const attempt = cpu ? hold.botReverse && available : commands[1 - hold.index].guardTap;
  if (attempt && !hold.tried && !hold.reversed && match.clock > 0) {
    hold.tried = true;
    if (available) {
      reverseHold(match, hold, attacker, defender);
      return;
    }
  }
  const grapple = GRAPPLES[attacker.id];
  if (hold.phase === 'clinch') {
    const cpuAttacker = !match.twoPlayer && hold.index === 1;
    const cpuDefender = !match.twoPlayer && hold.index === 0;
    hold.escape += cpuDefender ? pulse(hold, 0.20) : Number(commands[1 - hold.index].pin || 0);
    if (hold.escape >= hold.needed || hold.elapsed + EPSILON >= CLINCH_LIMIT ||
        (cpuAttacker && attacker.surface === 'floor' && match.outside.elapsed >= RINGSIDE_RETURN)) {
      releaseHold(match);
      return;
    }
    const command = cpuAttacker ? botClinchCommand(match, hold, defender) : commands[hold.index];
    if (!hold.contact.signature && !hold.move && command.interact) {
      beginCarry(match, hold.index);
      return;
    }
    if (command.throw) hold.queued = true;
    if (hasClinchMoves(match, hold.index)) {
      if (command.pin) hold.move = 'rollUp';
      else if (command.strike) {
        hold.move = 'whip';
        hold.direction = whipDirection(attacker, command.strikeX ?? command.x, command.strikeZ ?? command.z);
      }
    }
    const finishAt = hold.contact.signature ? SIGNATURE_CLINCH :
      hold.queued || hold.move ? CLINCH_WINDUP : Infinity;
    if (hold.elapsed + EPSILON < finishAt) return;
    if (hold.move) {
      finishClinchMove(match, hold, attacker, defender);
      return;
    }
    hold.phase = 'throw';
    hold.elapsed = 0;
    const signature = SIGNATURES[attacker.id];
    hold.duration = (hold.contact.signature ? signature.duration - signature.impact : grapple.duration) *
      (1 + 0.4 * load(attacker, defender));
    const style = hold.contact.grab;
    setPose(attacker, 'grappling');
    setPose(defender, 'caught' + style[0].toUpperCase() + style.slice(1));
    return;
  }
  const progress = clamp(hold.elapsed / hold.duration, 0, 1);
  const base = defender.surface === 'mat' ? RING.height : 0;
  defender.height = base + Math.sin(progress * Math.PI) * grapple.lift;
  if (progress + EPSILON < 1) return;
  match.hold = null;
  resetHeight(defender);
  receiveAttack(match, defender, { ...hold.contact, fall: true, atMat: true });
  attacker.recover = 0.32;
  setPose(attacker, 'land');
  if (hold.reversed && attacker.id === 'ddp' && attacker.surface === 'mat' && !hold.cover) mutualFall(match);
  if (hold.cover && match.clock > 0 && defender.surface === 'mat' && attacker.health > 0) {
    const style = attacker.id === 'taker' ? 'kneel' : attacker.id === 'ddp' ? 'crawl' : 'cover';
    startPin(match, hold.index, style);
  }
}

function placeHeldReferee(referee, attacker, progress = 0) {
  Object.assign(referee, matPoint(attacker.x + attacker.facing * (11 + 10 * progress), attacker.z + 1));
  referee.height = RING.height + Math.sin(progress * Math.PI) * GRAPPLES[attacker.id].lift;
  referee.facing = -attacker.facing;
}

function beginRefereeHold(match, index, contact) {
  const { referee } = match;
  const attacker = match.fighters[index];
  referee.interaction = {
    index, phase: 'clinch', elapsed: 0, duration: CLINCH_LIMIT, previousPhase: referee.phase,
    signature: Boolean(contact.signature), queued: Boolean(contact.queued)
  };
  referee.phase = 'held';
  referee.moving = false;
  attacker.attack = null;
  attacker.rush = null;
  attacker.combo = null;
  resetHeight(attacker);
  setPose(attacker, 'clinch');
  placeHeldReferee(referee, attacker);
}

function releaseRefereeInteraction(match) {
  const { referee } = match;
  const { index, previousPhase } = referee.interaction;
  referee.interaction = null;
  referee.phase = previousPhase;
  referee.height = RING.height;
  advanceReferee(referee, match.elapsed);
  const attacker = match.fighters[index];
  attacker.recover = 0.18;
  setPose(attacker, 'idle');
}

function updateRefereeInteraction(match, command, dt) {
  const { referee } = match;
  const interaction = referee.interaction;
  const attacker = match.fighters[interaction.index];
  ageFighter(attacker, dt);
  interaction.elapsed += dt;
  if (interaction.phase === 'pin') {
    if (interaction.elapsed + EPSILON >= interaction.duration) releaseRefereeInteraction(match);
    return;
  }
  if (interaction.phase === 'clinch') {
    placeHeldReferee(referee, attacker);
    interaction.queued ||= Boolean(command.throw) || (!match.twoPlayer && interaction.index === 1);
    const windup = interaction.signature ? SIGNATURE_CLINCH : CLINCH_WINDUP;
    if ((interaction.signature || interaction.queued) && interaction.elapsed + EPSILON >= windup) {
      interaction.phase = 'throw';
      interaction.elapsed = 0;
      interaction.duration = interaction.signature
        ? SIGNATURES[attacker.id].duration - SIGNATURES[attacker.id].impact : GRAPPLES[attacker.id].duration;
      setPose(attacker, 'grappling');
    } else if (interaction.elapsed + EPSILON >= interaction.duration) {
      releaseRefereeInteraction(match);
    }
    return;
  }

  const progress = clamp(interaction.elapsed / interaction.duration, 0, 1);
  placeHeldReferee(referee, attacker, progress);
  if (progress < 1 - EPSILON) return;
  releaseRefereeInteraction(match);
  addImpact(match, referee, { fall: true, atMat: true, facing: attacker.facing });
  knockRefereeDown(referee, match.elapsed);
  attacker.recover = 0.32;
  setPose(attacker, 'land');
}

function contactReferee(match, index, contact, incoming) {
  const { referee } = match;
  if (!contact?.referee || !canHitReferee(referee)) return;
  if (contact.grab) {
    if (!incoming && !match.hold) beginRefereeHold(match, index, contact);
    return;
  }
  addImpact(match, referee, contact);
  hitReferee(referee, match.elapsed, contact.heavy);
}

function separate(fighters) {
  const [a, b] = fighters;
  if (fighters.some(f => f.rush || ATTACKS[f.attack?.name]?.activeUntil)) return;
  if (!grounded(a) || !grounded(b) || a.surface !== b.surface ||
      a.pose === 'down' || b.pose === 'down' || Math.abs(a.z - b.z) >= 5) return;
  const delta = b.x - a.x;
  const space = 10 - Math.abs(delta);
  if (space <= 0) return;
  const direction = delta === 0 ? a.facing : Math.sign(delta);
  a.x = surfacePoint(a, a.x - direction * space / 2, a.z).x;
  b.x = surfacePoint(b, a.x + direction * 10, b.z).x;
  a.x = surfacePoint(a, b.x - direction * 10, a.z).x;
}

function measureSteps(fighters, from, intended) {
  const depthScale = WALK.x / WALK.z;
  fighters.forEach((fighter, index) => {
    if (fighter.pose !== 'walk' || fighter.motion) return;
    const [x, z] = from[index];
    const dx = intended[index][0] - x;
    const dz = (intended[index][1] - z) * depthScale;
    const distance = Math.hypot(dx, dz);
    if (distance <= EPSILON) return;
    const advanced = (dx * (fighter.x - x) + dz * (fighter.z - z) * depthScale) / distance;
    fighter.strideDistance += clamp(advanced, 0, distance);
  });
}

function steer(fighter, target, reachX = 2, reachZ = 2) {
  const dx = target.x - fighter.x;
  const dz = target.z - fighter.z;
  return { x: Math.abs(dx) > reachX ? Math.sign(dx) : 0, z: Math.abs(dz) > reachZ ? Math.sign(dz) : 0 };
}

function routeOnFloor(fighter, target) {
  if (target.z >= FLOOR.threshold) return target;
  const otherSide = (fighter.x < 0) !== (target.x < 0);
  if (fighter.z < FLOOR.threshold && otherSide) return { x: fighter.x, z: FLOOR.threshold + 4 };
  if (fighter.z >= FLOOR.threshold && otherSide) return { x: target.x, z: fighter.z };
  return target;
}

function ringsideEntry(fighter, player, gate) {
  if (inRange(fighter, gate.floor, 5, 4)) return { interact: true };
  const target = routeOnFloor(fighter, gate.floor);
  const towardGate = Math.sign(target.x - fighter.x);
  if (gate.floor.z < FLOOR.threshold && player.surface === 'floor' &&
      Math.abs(player.z - fighter.z) < 7 && (player.x - fighter.x) * towardGate > 0 &&
      Math.abs(player.x - gate.floor.x) < 11) {
    const behind = player.z - 9;
    const ahead = player.z + 9;
    const canGoBehind = behind >= 14;
    const z = canGoBehind && (ahead > RING.depth - 14 || fighter.z <= player.z) ? behind : ahead;
    return steer(fighter, { x: fighter.x, z });
  }
  return steer(fighter, target);
}

function retreatTarget(fighter, player) {
  const away = Math.sign(fighter.x - player.x) || fighter.facing;
  const x = clamp(fighter.x + away * 23, 16, RING.width - 16);
  if ((x - fighter.x) * away >= 10) return matPoint(x, fighter.z);
  const awayDepth = Math.sign(fighter.z - player.z) || (player.z < RING.depth / 2 ? 1 : -1);
  const z = clamp(fighter.z + awayDepth * 16, 8, RING.depth - 8);
  return matPoint(fighter.x, z);
}

function cornerAttack(corner, player, fighter) {
  if (!grounded(player) || player.surface !== 'mat') return null;
  const x = inward(corner.side).x;
  const z = corner.z === 0 ? 1 : -1;
  const progress = player.pose === 'down' ? 0.96 : 0.85;
  return [{ x, z }, { x, z: 0 }, { x: 0, z }].find((direction) => {
    const { target } = cornerLanding(corner, direction.x, direction.z, fighter);
    return inRange(player, {
      x: corner.x + (target.x - corner.x) * progress,
      z: corner.z + (target.z - corner.z) * progress
    }, 19, 8);
  });
}

function startGuard(match) {
  const fighter = match.fighters[1];
  const target = fighter.surface === 'mat' ? BOT_HOME[match.bot.style] : { x: fighter.x, z: fighter.z };
  match.bot.plan = { name: 'guard', target, until: match.elapsed + BOT_GUARD_TIME };
}

function pickBotPlan(match) {
  const [player, fighter] = match.fighters;
  const bot = match.bot;
  const options = [{ name: 'approach', weight: 5 }];
  if (fighter.surface === 'floor') options[0].target = { x: player.x, z: player.z };
  if (fighter.surface === 'mat' && !fighter.lean && bot.cooldown < 1) {
    const side = fighter.x < RING.width / 2 ? 'left' : 'right';
    const ropeX = side === 'left' ? 6 : RING.width - 6;
    const normal = inward(side).x;
    const gap = (player.x - ropeX) * normal;
    if (Math.abs(ropeX - fighter.x) <= 36 && gap >= 22 && gap <= 69 &&
        Math.abs(player.z - fighter.z) <= 10 && fighter.z >= 12 && fighter.z <= RING.depth - 12) {
      options.push({ name: 'rush', weight: 2, side, ropeX, z: fighter.z });
    }
    const corner = CORNERS.find((point) => walkDistance(fighter, point) <= 37 && cornerAttack(point, player, fighter));
    if (corner) options.push({ name: 'corner', weight: 2, corner });
    if (inRange(fighter, player, 23, 11)) {
      options.push({ name: 'retreat', weight: 2, target: retreatTarget(fighter, player) });
    }
    if (canTaunt(fighter) && bot.attackWait + TAUNT_DURATION <= DIFFICULTIES[bot.difficulty].maxAttackWait &&
        walkDistance(fighter, player) >= 34) {
      options.push({ name: 'taunt', weight: 2 });
    }
  }
  const weight = (option) => option.weight + (option.name === bot.style ? 7 : 0);
  let roll = bot.random() * options.reduce((sum, option) => sum + weight(option), 0);
  let choice = options[0];
  for (const option of options) {
    roll -= weight(option);
    if (roll < 0) {
      choice = option;
      break;
    }
  }
  const duration = choice.name === 'rush' ? 1.45 : BOT_APPROACH_TIME;
  bot.plan = { ...choice, until: match.elapsed + duration };
}

function ropePlanCommand(match, plan) {
  const fighter = match.fighters[1];
  const normal = inward(plan.side).x;
  if (availableInteraction(fighter)?.edge === plan.side) {
    plan.released = true;
    return { interact: !fighter.ropePress, interactHeld: true };
  }
  if (plan.released) {
    startGuard(match);
    return null;
  }
  return Math.abs(fighter.z - plan.z) > 2
    ? steer(fighter, { x: plan.ropeX, z: plan.z })
    : { x: -normal };
}

function botDefense(match) {
  const [player, fighter] = match.fighters;
  const bot = match.bot;
  const attack = player.attack;
  const blockable = attack && (attack.name === 'strike' || ATTACKS[attack.name]?.activeUntil ||
    (attack.name === 'signature' && !SIGNATURES[player.id].grab));
  if (!blockable ||
      attack.spent || attack.time + EPSILON < DIFFICULTIES[bot.difficulty].reaction || !inRange(fighter, player, 29, 9)) return null;
  if (bot.observedAttack !== attack) {
    bot.observedAttack = attack;
    bot.defending = bot.random() < (DIFFICULTIES[bot.difficulty].block + (bot.style === 'grapple' ? 0.15 : 0));
  }
  if (!bot.defending) return null;
  bot.counter = match.elapsed + 0.36;
  return { block: true };
}

function botAttack(match) {
  const [player, fighter] = match.fighters;
  const bot = match.bot;
  if (!inRange(fighter, player, 22, 7) || player.recover > EPSILON || !grounded(player) ||
      (bot.cooldown > EPSILON && bot.counter <= match.elapsed)) return null;
  const signature = SIGNATURES[fighter.id];
  if (canUseSignature(fighter) && inRange(fighter, player, signature.reach, signature.depth) &&
      (player.pose !== 'block' || signature.grab) &&
      bot.random() >= (bot.style === 'grapple' ? 0.78 : 0.67)) {
    bot.counter = 0;
    bot.cooldown = signature.duration + 0.4;
    startGuard(match);
    return { signature: true };
  }
  const shouldThrow = player.pose === 'block' || bot.random() < (bot.style === 'grapple' ? 0.66 : 0.25);
  if (shouldThrow && !inRange(fighter, player, ATTACKS.throw.reach, ATTACKS.throw.depth)) {
    if (player.pose === 'block') return null;
    bot.cooldown = 0.83;
    startGuard(match);
    return { strike: true };
  }
  bot.counter = 0;
  bot.cooldown = shouldThrow ? 1.10 : 0.83;
  startGuard(match);
  return shouldThrow ? { throw: true } : { strike: true };
}

function botComboCommand(match, fighter) {
  if (!fighter.combo || fighter.attack.checkedFollowUp ||
      attackTimeline(fighter).duration - fighter.attack.time > COMBO_BUFFER) return {};
  fighter.attack.checkedFollowUp = true;
  if (match.bot.random() > DIFFICULTIES[match.bot.difficulty].combo) return {};
  const player = match.fighters[0];
  if (inRange(fighter, player, 16, 7) &&
      (fighter.combo.hits === 2 || match.bot.style === 'grapple')) return { throw: true };
  return fighter.combo.hits === 1 && inRange(fighter, player, 21, 8) ? { strike: true } : {};
}

function refereeBotInput(match, pursuing) {
  const { referee, bot } = match;
  const [player, fighter] = match.fighters;
  const bothOnMat = fighter.surface === 'mat' && player.surface === 'mat';
  if (referee.interaction?.index === 0 && bothOnMat) {
    bot.refereePlan = null;
    return botAttack(match) || steer(fighter, player, 15, 5);
  }

  if (pursuing) {
    bot.refereePlan = null;
    return null;
  }
  const playerInReach = inRange(fighter, player, STRIKE.reach, STRIKE.depth);
  if (match.elapsed + EPSILON >= bot.nextRefereeAttempt) {
    bot.nextRefereeAttempt = (Math.floor((match.elapsed + EPSILON) / REFEREE_BOT_INTERVAL) + 1) * REFEREE_BOT_INTERVAL;
    if (bothOnMat && !playerInReach && referee.phase === 'standing' && bot.random() < REFEREE_BOT_CHANCE) {
      bot.refereePlan = { move: bot.random() < 0.5 ? 'throw' : 'strike', until: match.elapsed + 3 };
      bot.plan = null;
    }
  }
  const plan = bot.refereePlan;
  if (!plan) return null;
  if (!bothOnMat || playerInReach || !canHitReferee(referee) || match.elapsed >= plan.until) {
    bot.refereePlan = null;
    return null;
  }
  const { reach, depth } = ATTACKS[plan.move];
  if (!inRange(fighter, referee, reach, depth)) return steer(fighter, referee, reach - 4, depth - 3);
  if (bot.cooldown > EPSILON) return {};
  bot.cooldown = plan.move === 'throw' ? 1.1 : 0.6;
  return { [plan.move]: true, target: 'referee' };
}

function chooseFollowUp(match, fighter, player) {
  const remaining = player.knockdown.deadline - match.elapsed;
  const options = [];
  if (match.bot.difficulty === 'legend' && player.health <= 30 && fighter.surface === 'mat' &&
      !fighter.corner && !refereeHasLeft(match.referee)) {
    return { kind: canReachRopes(player) ? 'drag' : 'pin' };
  }
  const vulnerable = player.health === 0 || (player.health <= 30 && !canReachRopes(player));
  if (vulnerable && !refereeHasLeft(match.referee) && canPin(match, 1)) options.push({ kind: 'pin' });

  if (!fighter.corner && !fighter.lean && remaining >= GROUND_JUMP_TIME) {
    const travel = GROUND_JUMP_TIME * speedFactor(fighter);
    const x = (player.x - fighter.x) / (WALK.x * travel);
    const z = (player.z - fighter.z) / (WALK.z * travel);
    if (inRange(groundJumpTarget(fighter, x, z), player, 23, 10)) options.push({ kind: 'jump', x, z });
  }

  if (fighter.surface === 'mat') {
    let closest;
    let fastest = remaining;
    for (const corner of fighter.corner ? [fighter.corner] : CORNERS) {
      const direction = cornerAttack(corner, player, fighter);
      if (!direction) continue;
      const landing = cornerLanding(corner, direction.x, direction.z, fighter);
      const approach = fighter.corner ? 0 : CORNER_CLIMB_TIME +
        walkDistance(fighter, matPoint(corner.x, corner.z)) / (WALK.x * speedFactor(fighter));
      const time = approach + BOT_DIVE_DELAY + landing.duration;
      if (time > fastest) continue;
      closest = corner;
      fastest = time;
    }
    if (closest) options.push({ kind: 'corner', corner: closest });
  }
  if (!options.length) return { kind: 'wait' };
  return options[Math.floor(match.bot.random() * options.length)];
}

function botFollowUp(match, fighter, player) {
  const { knockdown } = player;
  if (match.elapsed - knockdown.startedAt + EPSILON < DIFFICULTIES[match.bot.difficulty].followUp || match.bot.cooldown > EPSILON) return {};
  knockdown.followUp ??= chooseFollowUp(match, fighter, player);
  const plan = knockdown.followUp;
  switch (plan.kind) {
    case 'drag':
      if (canControlDown(match, 1)) {
        knockdown.followUp = { kind: 'wait' };
        return { throw: true };
      }
      return steer(fighter, player, 16, 7);
    case 'pin':
      if (!canPin(match, 1)) return steer(fighter, player, 16, 7);
      knockdown.followUp = { kind: 'wait' };
      return { pin: true };
    case 'jump':
      knockdown.followUp = { kind: 'wait' };
      return { x: plan.x, z: plan.z, jump: true, strike: true };
    case 'corner': {
      if (!fighter.corner) {
        if (nearCorner(fighter) === plan.corner) return { interact: true };
        return steer(fighter, matPoint(plan.corner.x, plan.corner.z));
      }
      if (fighter.age + EPSILON < BOT_DIVE_DELAY) return {};
      knockdown.followUp = { kind: 'wait' };
      const direction = cornerAttack(fighter.corner, player, fighter);
      if (direction && match.elapsed + cornerLanding(fighter.corner, direction.x, direction.z).duration <= knockdown.deadline) {
        return { ...direction, jump: true, strike: true };
      }
      return { interact: true };
    }
    default:
      return fighter.corner ? { interact: true } : {};
  }
}

function updateBotAttackWait(match, dt) {
  const { bot, fighters } = match;
  const attack = fighters[1].attack;
  const interrupted = match.hold || match.pin || fighters.some(f =>
    f.surface !== 'mat' || f.corner || f.knockdown || f.recover > EPSILON || f.motion?.fromCorner);
  if (interrupted || (attack?.time === 0 && attack.target !== 'referee')) bot.attackWait = 0;
  else bot.attackWait += dt;
}

function botInput(match, dt) {
  const [player, fighter] = match.fighters;
  const bot = match.bot;
  bot.cooldown = Math.max(0, bot.cooldown - dt);
  if (match.outside.elapsed === 0) bot.ringsideGate = undefined;

  const mustApproach = bot.attackWait + EPSILON >= DIFFICULTIES[bot.difficulty].maxAttackWait;
  if (bot.awaitingRebound && !player.rush) bot.awaitingRebound = false;
  if (fighter.attack) return botComboCommand(match, fighter);
  if (fighter.rush?.whipped) return {};
  if (fighter.knockdown && player.pose === 'perch' && player.age > DIFFICULTIES[bot.difficulty].reaction &&
      !fighter.knockdown.readCorner && defenseOptions(fighter, player).roll) {
    fighter.knockdown.readCorner = true;
    if (bot.random() < DIFFICULTIES[bot.difficulty].avoidDive * 0.4)
      return { x: player.x < RING.width / 2 ? 1 : -1, jump: true };
  }
  if (player.motion?.kind === 'jump' && bot.reactedToJump !== player.motion) {
    const { catchJump, roll } = defenseOptions(fighter, player);
    if (catchJump || roll) {
      bot.reactedToJump = player.motion;
      const reaction = bot.random();
      if (catchJump && reaction < DIFFICULTIES[bot.difficulty].catchDive) return { throw: true };
      if (roll && reaction < DIFFICULTIES[bot.difficulty].avoidDive) {
        const target = player.motion.to;
        const z = Math.abs(fighter.z - target.z) > 2 ? Math.sign(fighter.z - target.z) : fighter.z < RING.depth / 2 ? 1 : -1;
        return { z, jump: true };
      }
    }
  }
  if (fighter.knockdown) {
    if (canCrawlPin(match, 1) && player.health <= 35) return { throw: true };
    if (fighter.id === 'taker' && !fighter.sitUpUsed && fighter.health > 0 && fighter.health < 45) return { taunt: true };
    if (player.knockdown && fighter.knockdown.mutual) return steer(fighter, player, 15, 7);
    return {};
  }
  if (fighter.recover > EPSILON || fighter.motion || fighter.pose === 'taunt') return {};
  if (player.rush && !player.rush.whipped && !player.lean && !fighter.rush &&
      !bot.awaitingRebound && !bot.cooldown && !player.rush.checked &&
      fighter.health > 0 && fighter.surface === 'mat' && inRange(fighter, player, 33, 14) &&
      forwardOf(player.rush, fighter.x - player.x, fighter.z - player.z) > 0) {
    player.rush.checked = true;
    if (bot.random() < DIFFICULTIES[bot.difficulty].block)
      return bot.style === 'grapple' ? { throw: true } : { block: true, botCounter: true };
  }
  if (fighter.rush) {
    const rush = fighter.rush;
    const dx = player.x - fighter.x, dz = player.z - fighter.z;
    const ahead = forwardOf(rush, dx, dz);
    const across = Math.abs(rush.x ? dz : dx);
    if (across > (rush.x ? 8 : 13) || player.surface !== 'mat') return { block: true };
    if (!fighter.lean && grounded(player) && ahead >= 3) {
      if (player.knockdown) {
        if (Math.abs(ahead - rush.speed * GROUND_JUMP_TIME) < 7) return { jump: true };
      } else if (ahead <= rush.speed * 0.08 + 14) {
        startGuard(match);
        bot.cooldown = 0.83;
        return bot.random() < 0.5 ? { throw: true } : { strike: true };
      }
    }
    return mustApproach ? { block: true } : {};
  }
  if (!mustApproach && bot.awaitingRebound && player.rush && canAct(fighter)) {
    const run = player.rush;
    const ahead = forwardOf(run, fighter.x - player.x, fighter.z - player.z);
    const reach = run.x ? STRIKE.reach : STRIKE.depth;
    if (!run.whipped && ahead >= 0 && ahead <= reach + run.speed * STRIKE.impact) {
      bot.awaitingRebound = false;
      return { strike: true };
    }
    return {};
  }
  const returning = fighter.surface === 'floor' && match.outside.elapsed >= RINGSIDE_RETURN;
  if (player.knockdown && fighter.health > 0 && fighter.surface === player.surface && !returning) {
    return botFollowUp(match, fighter, player);
  }
  if (fighter.corner) {
    if (fighter.health === 0) return { interact: true };
    const direction = cornerAttack(fighter.corner, player, fighter);
    if (!direction) return { interact: true };
    if (fighter.age < BOT_DIVE_DELAY) return {};
    startGuard(match);
    bot.cooldown = 0.83;
    return { ...direction, jump: true, strike: true };
  }
  // Commit to an approach on the mat until an attack starts or a special situation intervenes.
  const pursuing = mustApproach || (fighter.surface === 'mat' && player.surface === 'mat' && bot.plan?.name === 'approach');
  if (fighter.health > 0) {
    const refereeCommand = refereeBotInput(match, pursuing);
    if (refereeCommand) return refereeCommand;
  }
  if (fighter.surface === 'floor' && player.surface === 'floor') bot.ringsideGate = null;
  if (fighter.surface !== player.surface || returning) {
    bot.plan = null;
    if (fighter.surface === 'mat') {
      if (bot.ringsideGate === undefined) {
        if (match.outside.elapsed < 0.35) return {};
        const gate = routeToGate(fighter, player);
        const exitTime = walkDistance(fighter, gate.mat) / (WALK.x * speedFactor(fighter)) + 0.36;
        bot.ringsideGate = match.outside.elapsed + exitTime < RINGSIDE_RETURN - 0.65 ? gate : null;
      }
      const gate = bot.ringsideGate;
      if (gate && match.outside.elapsed < RINGSIDE_RETURN - 0.65) {
        const action = availableInteraction(fighter);
        if (inRange(fighter, gate.mat, 5, 4) && action?.gate && action.edge &&
            inRange(action.gate.floor, gate.floor, 5, 4)) {
          const direction = inward(action.edge);
          return { x: -direction.x, z: -direction.z, interact: true };
        }
        return steer(fighter, gate.mat);
      }
      return steer(fighter, BOT_HOME[bot.style]);
    }
    bot.ringsideGate = null;
    const gate = routeToGate(fighter, fighter);
    return ringsideEntry(fighter, player, gate);
  }
  if (fighter.health === 0) {
    if (player.pose !== 'down' && grounded(player) && player.recover <= EPSILON &&
        bot.cooldown <= EPSILON && fighter.weakStrikeCooldown <= EPSILON &&
        inRange(fighter, player, STRIKE.reach, STRIKE.depth)) {
      return { strike: true };
    }
    if (mustApproach && grounded(player) && !player.knockdown) return steer(fighter, player, 18, 6);
    return steer(fighter, retreatTarget(fighter, player));
  }
  if (player.pose === 'perch' && player.corner) {
    bot.plan = null;
    if (player.age < PERCH_DELAY) return {};
    if (inRange(fighter, player, ATTACKS.shove.reach, ATTACKS.shove.depth)) {
      if (bot.cooldown > 0) return {};
      bot.cooldown = 0.8;
      return { shove: true };
    }
    const { x, z, side } = player.corner;
    return steer(fighter, matPoint(x + inward(side).x * 13, z + (z === 0 ? 7 : -7)));
  }
  if (player.pose === 'down') return {};
  const defense = botDefense(match);
  if (defense) return defense;
  if (bot.counter > match.elapsed) return botAttack(match) || {};
  if (pursuing) return botAttack(match) || steer(fighter, player, 14, 4);
  if (!bot.plan || match.elapsed >= bot.plan.until) {
    if (bot.plan && bot.plan.name !== 'guard') startGuard(match);
    else pickBotPlan(match);
  }
  const plan = bot.plan;
  switch (plan.name) {
    case 'taunt':
      startGuard(match);
      return { taunt: true };
    case 'retreat':
      if (!inRange(fighter, plan.target, 3, 3)) return steer(fighter, plan.target);
      startGuard(match);
      return {};
    case 'rush': {
      const command = ropePlanCommand(match, plan);
      if (command) return command;
      return {};
    }
    case 'corner': {
      const { corner } = plan;
      if (cornerAttack(corner, player, fighter)) {
        if (nearCorner(fighter) === corner) return { interact: true };
        return steer(fighter, matPoint(corner.x, corner.z));
      }
      startGuard(match);
      return {};
    }
    case 'approach': {
      const attack = botAttack(match);
      if (attack) return attack;
      if (fighter.surface === 'mat') return steer(fighter, player, 14, 4);
      const target = routeOnFloor(fighter, plan.target ?? player);
      const command = steer(fighter, target, 14, 4);
      if (command.x || command.z) return command;
      startGuard(match);
      return {};
    }
    default: {
      const attack = botAttack(match);
      if (attack) return attack;
      if (inRange(fighter, player, 25, 9)) return {};
      return steer(fighter, plan.target, 3, 3);
    }
  }
}

function moveReferee(match, target, dt) {
  const ref = match.referee;
  if (!canRefereeCount(ref) || dt <= EPSILON) return;
  if (!target) {
    walkRefereeAroundFighters(ref, match.fighters, dt);
    return;
  }
  const offset = match.pin ? (target.x > RING.width / 2 ? -37 : 37) : 0;
  const x = clamp(target.x + offset, 14, RING.width - 14);
  const z = clamp(target.z - 11, 3, RING.depth - 7);
  const speed = (match.pin ? 130 : 82) * dt;
  ref.moving = Math.abs(x - ref.x) + Math.abs(z - ref.z) > 0.7;
  if (Math.abs(target.x - ref.x) > 0.7) ref.facing = target.x > ref.x ? 1 : -1;
  ref.x += clamp(x - ref.x, -speed, speed);
  ref.z += clamp(z - ref.z, -speed, speed);
}

function updateRopes(match, dt) {
  for (const [edge, rope] of Object.entries(match.ropes)) {
    const contact = match.fighters.find((fighter) => fighter.lean === edge);
    if (contact) {
      rope.position = clamp(contactAlong(edge, contact), 0.08, 0.92);
      rope.flex = Math.min(ropeStretch(contact), rope.flex + 5.6 * dt);
      rope.wave = 0;
    } else {
      if (rope.flex > 0) rope.wave = Math.max(rope.wave || 0, rope.flex * 0.34);
      rope.flex = Math.max(0, rope.flex - 4.8 * dt);
      if (!rope.flex) rope.wave = (rope.wave || 0) * Math.exp(-5 * dt);
    }
    rope.oscillation = rope.flex ? 0 : (rope.wave || 0) * Math.sin(match.elapsed * 42);
  }
}

export function canPin(match, index) {
  const attacker = match.fighters[index];
  const defender = match.fighters[1 - index];
  return attacker.health > 0 && !match.hold && match.referee.interaction?.index !== index &&
    attacker.surface === 'mat' && defender.surface === 'mat' && canAct(attacker) &&
    defender.pose === 'down' && inRange(attacker, defender, 22, 12);
}

export function canPinReferee(match, index) {
  const { referee } = match;
  const attacker = match.fighters[index];
  return referee.phase === 'down' && !referee.interaction && !match.hold && !match.pin &&
    attacker.health > 0 && attacker.surface === 'mat' && canAct(attacker) && inRange(attacker, referee, 22, 12);
}

function beginRefereePin(match, index) {
  if (!canPinReferee(match, index)) return;
  const { referee } = match;
  const attacker = match.fighters[index];
  setFacing(attacker, referee);
  Object.assign(attacker, matPoint(referee.x - attacker.facing * 8, referee.z));
  attacker.lean = null;
  attacker.rush = null;
  attacker.combo = null;
  setPose(attacker, 'pin');
  referee.interaction = { index, phase: 'pin', previousPhase: 'down', elapsed: 0, duration: REFEREE_PIN_TIME };
}

export function canReachRopes(fighter) {
  return fighter.surface === 'mat' &&
    (fighter.x <= 18 || fighter.x >= RING.width - 18 || fighter.z <= 7 || fighter.z >= RING.depth - 7);
}

function beginPin(match, index) {
  if (canPin(match, index)) startPin(match, index);
}

function startPin(match, index, style = 'standard') {
  const attacker = match.fighters[index];
  const defender = match.fighters[1 - index];
  setFacing(attacker, defender);
  attacker.x = clamp(defender.x - attacker.facing * 8, 5, RING.width - 5);
  attacker.z = defender.z;
  attacker.recover = 0;
  attacker.knockdown = null;
  defender.recoil = null;
  attacker.lean = null;
  attacker.rush = null;
  attacker.combo = null;
  defender.combo = null;
  defender.knockdown = null;
  setPose(attacker, 'pin');
  setPose(defender, 'down');
  match.pinBreak = null;
  const resistance = clamp((defender.health - 20) / 80, 0, 1);
  const botTapInterval = BOT_PIN_TAP_INTERVAL - (index === 0 ? 0.28 * resistance : 0);
  match.pin = {
    attacker: index, style, elapsed: 0, paused: 0, count: 0, pressure: 1,
    needed: escapeThreshold(defender.health, 32, 8),
    pressurePerTap: PIN_PRESSURE_PER_TAP * (1 - 0.60 * resistance),
    botTapInterval, nextBotTap: botTapInterval
  };
}

function updatePin(match, commands, dt, refereeDt) {
  const pin = match.pin;
  const attacker = match.fighters[pin.attacker];
  const defender = match.fighters[1 - pin.attacker];
  pin.elapsed += dt;
  ageFighter(attacker, dt);
  ageFighter(defender, dt);
  if (defender.health > 0) {
    const taps = [Number(commands[0].pin || 0), match.twoPlayer ? Number(commands[1].pin || 0) : pulse(pin, pin.botTapInterval)];
    pin.pressure = clamp(pin.pressure - dt / PIN_RELEASE_TIME +
      taps[pin.attacker] * pin.pressurePerTap - taps[1 - pin.attacker] / pin.needed, 0, 1);
  }
  const defending = commands[1 - pin.attacker];
  moveReferee(match, defender, refereeDt);

  const ropeBreak = canReachRopes(defender) &&
    (!match.twoPlayer && pin.attacker === 0 ? pin.elapsed >= 0.37 : defending.ropeBreak || defending.block);
  if (!ropeBreak && pin.style !== 'reverse' && defender.health > 0 && defending.guardTap && !pin.tried) {
    pin.tried = true;
    if (pin.elapsed >= 0.12 && pin.elapsed < 0.32 && match.clock > 0) {
      momentum(defender, 15);
      startPin(match, 1 - pin.attacker, 'reverse');
      return;
    }
  }
  const freshBotEscaped = !match.twoPlayer && pin.attacker === 0 && defender.health >= FRESH_DEFENDER_HEALTH &&
    pin.elapsed + EPSILON >= FRESH_BOT_KICK_OUT_TIME;
  if (ropeBreak || freshBotEscaped || pin.pressure <= EPSILON) {
    releasePin(match, ropeBreak ? 'rope' : 'escape');
    return;
  }

  const counting = canRefereeCount(match.referee) && inRange(match.referee, defender, 42, 25);
  pin.waiting = !counting;
  pin.paused += counting ? dt - refereeDt : dt;
  if (!counting) {
    if (refereeHasLeft(match.referee)) {
      pin.count = 0;
      pin.paused = pin.elapsed;
    }
    return;
  }
  pin.count = Math.min(3, Math.floor(pin.elapsed - pin.paused + EPSILON));
  if (pin.count === 3) match.end = { winner: pin.attacker, reason: 'pin' };
}

function releasePin(match, reason) {
  const { attacker } = match.pin;
  setPose(match.fighters[attacker], 'idle');
  const defender = match.fighters[1 - attacker];
  if (match.pin.count === 2) {
    momentum(defender, 20);
    match.referee.nearFallUntil = match.elapsed + 0.65;
  }
  startRise(defender);
  match.pin = null;
  match.pinBreak = reason;
  match.bot.cooldown = 0.65;
}

function updateOutside(match, dt, refereeDt) {
  const outside = match.fighters.filter((fighter) => fighter.surface === 'floor');
  if (!outside.length) {
    match.outside.elapsed = 0;
    match.outside.paused = 0;
    match.outside.count = 0;
    return null;
  }
  match.outside.elapsed += dt;
  const counting = canRefereeCount(match.referee);
  match.outside.paused += counting ? dt - refereeDt : dt;
  if (!counting) {
    if (refereeHasLeft(match.referee)) {
      match.outside.count = 0;
      match.outside.paused = match.outside.elapsed;
    }
    return outside[0];
  }
  match.outside.count = Math.min(OUTSIDE_COUNT, Math.floor(match.outside.elapsed - match.outside.paused + EPSILON));
  if (match.outside.count === OUTSIDE_COUNT) {
    const draw = outside.length === match.fighters.length;
    match.end = {
      winner: draw ? null : match.fighters.findIndex((fighter) => fighter.surface === 'mat'),
      reason: draw ? 'double-countout' : 'countout'
    };
  }
  return outside[0];
}

function mutualFall(match) {
  for (const f of match.fighters) {
    if (!f.knockdown) knockDown(match, f);
    f.knockdown.mutual = true;
    f.knockdown.deadline = match.elapsed + 6;
  }
}

// Resolve both inputs together so a double clothesline has no seat advantage.
function resolveCollision(match, contacts) {
  const runs = match.fighters.map((f, index) => {
    if (f.attack?.speed) return !f.attack.spent || contacts[index]?.running ? f.attack : null;
    return f.rush;
  });
  const closing = runs.map((r, i) => {
    const a = match.fighters[i], b = match.fighters[1 - i];
    return r && !a.lean && !a.motion && !a.knockdown && a.surface === b.surface &&
      forwardOf(r, b.x - a.x, b.z - a.z) >= -2;
  });
  const [a, b] = match.fighters;
  if (closing.every(Boolean) && inRange(a, b, 13, 7) && forwardOf(runs[0], runs[1].x, runs[1].z) < 0) {
    const ratio = impetus(a, runs[0]) / impetus(b, runs[1]);
    contacts[0] = ratio >= 0.8 ? { damage: 15, fall: true, facing: a.facing } : null;
    contacts[1] = ratio <= 1.25 ? { damage: 15, fall: true, facing: b.facing } : null;
    return;
  }
  for (let i = 0; i < 2; i++) {
    const runner = match.fighters[i], other = match.fighters[1 - i];
    const hit = contacts[i];
    if (hit?.reversed) {
      contacts[i] = null;
      contacts[1 - i] = { damage: 18, fall: true, facing: -runner.facing, counter: true };
      other.recover = 0.3;
      setFacing(other, runner);
      setPose(other, 'strike');
      return;
    }
    if (other.knockdown || other.motion || other.corner || other.recover || other.attack || other.hanging ||
        other.health <= 0 || contacts[1 - i] || hit?.referee || runner.surface !== other.surface) continue;
    const run = runs[i];
    const counter = closing[i] && other.parry > 0 && inRange(runner, other, 21, 9);
    const heavy = run && hit?.running && !hit.aerial && impetus(other) > impetus(runner, run) * 1.08;
    if (counter || heavy) {
      contacts[i] = null;
      contacts[1 - i] = { damage: counter ? 19 : 14, counter: true, fall: true,
        facing: -runner.facing, push: { x: -run.x * 11, z: -run.z * 11 } };
      other.parry = 0;
      other.recover = 0.26;
      setFacing(other, runner);
      setPose(other, 'strike');
      return;
    }
  }
}

function resolveContacts(match, contacts) {
  const [player, bot] = match.fighters;
  resolveCollision(match, contacts);
  const fighterAttacks = contacts.map((contact, index) =>
    contact?.referee ? null : scaleAttack(match.fighters[index], contact));
  const [playerAttack, botAttack] = fighterAttacks;
  const interaction = match.referee.interaction;
  if (interaction && fighterAttacks[1 - interaction.index]) releaseRefereeInteraction(match);

  if (playerAttack?.grab && !botAttack) beginHold(match, 0, playerAttack);
  else if (botAttack?.grab && !playerAttack) beginHold(match, 1, botAttack);
  else {
    if (playerAttack && !playerAttack.grab) receiveAttack(match, bot, playerAttack);
    if (botAttack && !botAttack.grab) receiveAttack(match, player, botAttack);
    if (player.knockdown && bot.knockdown && playerAttack?.fall && botAttack?.fall) mutualFall(match);
  }
  contacts.forEach((contact, index) => contactReferee(match, index, contact, fighterAttacks[1 - index]));
}

export function canCrawlPin(match, index) {
  const a = match.fighters[index], b = match.fighters[1 - index];
  const down = a.knockdown;
  return Boolean(down && !a.motion && down.taps >= down.needed * 0.6 && a.health > 0 &&
    b.knockdown && !b.motion && a.surface === 'mat' && b.surface === 'mat' &&
    inRange(a, b, 22, 12) && !match.hold && !match.pin && match.clock > 0);
}

function coverMove(match, index) {
  const f = match.fighters[index];
  if (match.hold) return match.hold.index === index && ['throw', 'toss'].includes(match.hold.phase) ? match.hold : null;
  if (f.motion?.kind === 'jump' && (f.motion.running || f.motion.strike || f.motion.fromCorner)) return f.motion;
  if (f.attack?.name === 'bodyPress' || (f.attack?.name === 'signature' && SIGNATURES[f.id].fall)) return f.attack;
  return null;
}

export function canQueuePin(match, index) {
  const move = coverMove(match, index);
  if (!move || match.fighters[index].surface !== 'mat' || move.to?.surface === 'floor') return false;
  const duration = move.duration ?? attackTimeline(match.fighters[index]).duration;
  return duration - (move.elapsed ?? move.time) <= 0.30 + EPSILON;
}

function exchange(match, commands, dt) {
  const { referee, fighters: [player, bot] } = match;
  const interaction = referee.interaction;
  const [command, secondCommand] = commands;
  const previousKnockdowns = [player.knockdown, bot.knockdown];
  for (const [i, f] of match.fighters.entries()) {
    const source = match.fighters[1 - i];
    const attack = source.attack;
    if (commands[i].ropeBreak && f.health && canAct(f) && attack?.name === 'signature' &&
        !attack.spent && !attack.tried && !SIGNATURES[source.id].grab && attack.target !== 'referee') {
      attack.reversed = reversalWindow(match, i);
      attack.tried = true;
    }
  }
  const covers = commands.map((cmd, index) => {
    const move = coverMove(match, index);
    if (move && canQueuePin(match, index) && (cmd.pin ||
        (index === 1 && !match.twoPlayer && player.health <= 35))) move.cover = true;
    return move;
  });
  const crawlPins = commands.map((cmd, i) => Boolean(cmd.throw && canCrawlPin(match, i)));
  if (crawlPins[0] !== crawlPins[1]) {
    startPin(match, crawlPins[0] ? 0 : 1, 'crawl');
    return;
  }
  if (beginGroundControl(match, 0, command) || beginGroundControl(match, 1, secondCommand)) return;
  const start = match.fighters.map(({ x, z }) => [x, z]);
  const playerJump = interaction?.index === 0 ? null : advanceWrestler(match, player, bot, command, dt, 'nearest');
  const botJump = interaction?.index === 1 ? null :
    advanceWrestler(match, bot, player, secondCommand, dt, match.twoPlayer ? 'nearest' : secondCommand.target || 'opponent');
  if (!interaction && (catchDive(match, 0, bot, botJump) || catchDive(match, 1, player, playerJump))) return;
  const playerAirHit = playerJump && jumpContact(match, player, bot, referee, playerJump);
  const botAirHit = botJump && jumpContact(match, bot, player, referee, botJump);
  const intended = match.fighters.map(({ x, z }) => [x, z]);
  separate(match.fighters);
  measureSteps(match.fighters, start, intended);
  resolveContacts(match, [
    playerAirHit || attackContact(player, bot, referee), botAirHit || attackContact(bot, player, referee)
  ]);
  if (interaction && referee.interaction === interaction) updateRefereeInteraction(match, commands[interaction.index], dt);
  updateKnockdowns(match, previousKnockdowns, commands);
  if (!match.end && match.clock > 0) {
    for (let i = 0; i < 2; i++) {
      const move = covers[i], f = match.fighters[i], target = match.fighters[1 - i];
      if (!match.hold && move?.cover && (move.hitOpponent || move.landed) && coverMove(match, i) !== move &&
          !f.knockdown && f.health && !f.motion && !f.attack && f.surface === 'mat' &&
          target.surface === 'mat' && target.knockdown && !target.motion && inRange(f, target, 32, 14)) {
        startPin(match, i, f.id === 'savage' ? 'hook' : 'splash');
        return;
      }
    }
    const wantsPin = command.pin && !previousKnockdowns[0];
    if (wantsPin) beginPin(match, 0);
    const secondPin = secondCommand.pin && !previousKnockdowns[1];
    if (!match.pin && secondPin) beginPin(match, 1);
    if (!match.pin && wantsPin) beginRefereePin(match, 0);
    if (!match.pin && match.twoPlayer && secondPin) beginRefereePin(match, 1);
  }
}

export function stepMatch(match, command = {}, dt = STEP, opponentCommand = {}) {
  if (match.end) return;
  const { referee } = match;
  if (refereeHasLeft(referee) || (!match.pin && !match.hold)) dt = Math.min(match.clock, dt);
  match.elapsed += dt;
  match.clock = Math.max(0, match.clock - dt);
  if (match.clock < EPSILON) match.clock = 0;
  let refereeDt = canRefereeCount(referee) ? dt : 0;
  if (!referee.interaction && (referee.phase === 'staggered' || referee.phase === 'down')) {
    refereeDt = clamp(match.elapsed - referee.until, 0, dt);
  }
  advanceReferee(referee, match.elapsed);
  if (match.impacts.length) {
    match.impacts = match.impacts.filter((impact) => impact.until > match.elapsed + EPSILON);
  }

  if (!match.twoPlayer) updateBotAttackWait(match, dt);
  const inputs = [command, opponentCommand].map((input, i) => {
    const f = match.fighters[i];
    const guardTap = Boolean(input.ropeBreak || (input.block && !f.blockHeld));
    f.blockHeld = Boolean(input.block);
    return { ...input, block: Boolean(input.block || input.ropeBreak), guardTap };
  });
  if (match.pin) {
    updatePin(match, inputs, dt, refereeDt);
  } else if (match.hold) {
    const index = match.hold.index;
    if (canQueuePin(match, index) && (inputs[index].pin || (!match.twoPlayer && index === 1 && match.fighters[0].health <= 35))) {
      match.hold.cover = true;
    }
    updateHold(match, inputs, dt);
  } else {
    const secondCommand = match.twoPlayer ? inputs[1] :
      referee.interaction?.index === 1 ? {} : botInput(match, dt);
    exchange(match, [inputs[0], secondCommand], dt);
  }
  if (!match.pin && !match.end) {
    const outside = updateOutside(match, dt, refereeDt);
    moveReferee(match, outside, refereeDt);
    if (match.end && match.hold) releaseHold(match);
  }
  updateRopes(match, dt);
  const excited = match.fighters.some(f => f.pose === 'taunt' || f.momentum === 100) ||
    match.impacts.some(hit => hit.heavy) || match.pin?.count === 2;
  match.crowdTime += dt * (excited ? 1.65 : 1);

  if (match.end || match.clock !== 0) return;
  if (refereeHasLeft(referee)) {
    const [player, bot] = match.fighters;
    const winner = player.health === bot.health ? null : player.health > bot.health ? 0 : 1;
    match.end = { winner, reason: 'stamina' };
    if (match.pin) releasePin(match, 'time');
    if (match.hold) releaseHold(match);
  } else if (!match.pin && !match.hold) {
    if (referee.interaction) releaseRefereeInteraction(match);
    match.end = { winner: null, reason: 'time' };
  }
}
