import { clamp, contactAlong, edgePressed, matPoint, surfacePoint } from './arena.mjs';
import { RATINGS } from './roster.mjs';

export const WALK = { x: 68, z: 43 };
export const RUN_SPEED = { x: 162, z: 84 };
export const stats = fighter => RATINGS[fighter.id] ?? RATINGS.booker;
export const pace = fighter => fighter.health === 0 ? 0.30 :
  (0.62 + 0.38 * fighter.health / 100) * (1 + (stats(fighter).speed - 95) / 400);
export function inertia(fighter) {
  const { mass, agility } = stats(fighter);
  return clamp(0.7 * (100 - agility) / 60 + 0.3 * (mass - 90) / 90, 0, 1);
}
export const load = (a, b) => clamp((stats(b).mass - stats(a).strength * 1.6) / 100 +
  (100 - a.health) / 200, 0, 1);
export const ropeStretch = fighter => clamp(Math.sqrt(stats(fighter).mass / 105), 0.9, 1.3);

export function walk(fighter, x, z, dt) {
  const scale = pace(fighter) / Math.max(1, Math.hypot(x, z));
  const weight = inertia(fighter);
  const time = fighter.health === 0 ? dt : fighter.braking || (0.08 + weight * 0.07);
  const step = (v, target, max) => {
    const reversing = v * target < 0;
    const change = max * dt / (reversing ? 0.08 + weight * 0.045 : time);
    return v + clamp(target - v, -change, change);
  };
  const max = pace(fighter);
  fighter.vx = step(fighter.vx, x * scale, max);
  fighter.vz = step(fighter.vz, z * scale, max);
  if (fighter.braking && Math.hypot(fighter.vx, fighter.vz) <= max) fighter.braking = 0;
  return { x: fighter.x + fighter.vx * WALK.x * dt, z: fighter.z + fighter.vz * WALK.z * dt };
}

// Compare the runner's incoming momentum with the defender's stance.
export function impetus(fighter, run) {
  const { mass, strength } = stats(fighter);
  const velocity = run ? run.speed / (run.x ? RUN_SPEED.x : RUN_SPEED.z) : 0;
  return (mass * 0.68 + strength * 0.32) * (0.55 + fighter.health * 0.0045) *
    (run ? 0.65 + velocity * 0.65 + (run.boost || 0) * 1.5 : fighter.pose === 'idle' ? 1 : 0.78);
}

export function vibrate(match, fighter, amount = 0.2) {
  if (fighter.surface !== 'mat') return;
  for (const [edge, rope] of Object.entries(match.ropes)) {
    rope.wave = amount;
    rope.position = clamp(contactAlong(edge, fighter), 0.08, 0.92);
  }
}

// The bounce is visual. The slide moves the actual collision point every tick.
export function recoil(fighter, push, power, fall, bounce) {
  const ratio = clamp(105 / stats(fighter).mass, 0.65, 1.2);
  const distance = power * ratio;
  const dx = push.x * distance, dz = push.z * distance;
  const end = surfacePoint(fighter, fighter.x + dx, fighter.z + dz);
  const edge = fighter.surface === 'mat' && edgePressed(fighter.x + dx, fighter.z + dz, end);
  fighter.recoil = { applied: 0, dx: end.x - fighter.x, dz: end.z - fighter.z,
    time: 0, duration: fall ? 0.24 + 0.06 * inertia(fighter) : 0.12, bounce: bounce * ratio, edge };
}

export function advanceRecoil(fighter, dt) {
  const r = fighter.recoil;
  if (!r) return;
  if (fighter.pose !== 'hit' && !fighter.knockdown) {
    fighter.recoil = null;
    return;
  }
  r.time += dt;
  const t = clamp((r.time - (r.bounce ? 0.05 : 0)) / r.duration, 0, 1);
  const slide = 1 - (1 - t) ** 2;
  const delta = slide - r.applied;
  Object.assign(fighter, surfacePoint(fighter, fighter.x + r.dx * delta, fighter.z + r.dz * delta));
  r.applied = slide;
  if (t < 1) return;
  fighter.recoil = null;
  if (r.edge && fighter.health <= 30 && !fighter.knockdown && fighter.pose === 'hit') {
    fighter.hanging = 0.5;
    fighter.recover = 0;
    fighter.lean = r.edge;
    fighter.pose = 'lean';
    fighter.age = 0;
  }
}

export function crawl(fighter, x, z, dt) {
  const down = fighter.knockdown;
  const progress = down.taps / down.needed;
  down.crawling = false;
  if (progress < 0.3 || fighter.recoil || (!x && !z) || fighter.surface !== 'mat') return;
  const speed = (progress < 0.6 ? 13 : 22) * dt / Math.max(1, Math.hypot(x, z));
  if (x) fighter.facing = Math.sign(x);
  Object.assign(fighter, matPoint(fighter.x + x * speed, fighter.z + z * speed * 0.65));
  down.crawling = true;
}
