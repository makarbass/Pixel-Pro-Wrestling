import { EDGES } from './arena.mjs';
import { ROSTER } from './roster.mjs';

const asset = (name) => new URL(`assets/${name}`, import.meta.url);
const fighterPoses = [
  'idle', 'walk', 'run', 'block', 'strike', 'throw', 'bodyPress', 'clothesline', 'clinch', 'held', 'hit', 'down',
  'rise', 'pin', 'lean', 'rebound', 'jump', 'dive', 'land', 'climb', 'perch', 'descend',
  'fall', 'exit', 'enter', 'taunt', 'signature', 'catch', 'roll', 'rollDown',
  'carry', 'carried', 'drag', 'dragged', 'toss', 'grappling', 'caughtVertical', 'caughtLow',
  'caughtSide', 'caughtPress', 'caughtShoulder', 'caughtBody', 'caughtOverhead', 'caughtHip'
];
const refereePoses = ['idle', 'walk', 'ready', 'slap', 'count', 'finish'];

function loadImage(filename) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error(`Unable to load ${filename}`));
    image.src = asset(filename);
  });
}

function numbers(value, length) {
  return Array.isArray(value) && value.length === length && value.every(Number.isFinite);
}

function checkClips(clips, id, poses, atlas) {
  for (const pose of poses) {
    const name = `${id}.${pose}`;
    const frames = clips?.[name];
    if (!Array.isArray(frames) || !frames.length) throw new Error(`Missing animation: ${name}`);
    for (const frame of frames) {
      if (!numbers(frame?.rect, 4) || !numbers(frame.pivot, 2) ||
          (frame.contact != null && !numbers(frame.contact, 2)) ||
          !Number.isFinite(frame.duration) || frame.duration <= 0) {
        throw new Error(`Invalid animation frame: ${name}`);
      }
      const [x, y, w, h] = frame.rect;
      if (x < 0 || y < 0 || w <= 0 || h <= 0 || x + w > atlas.naturalWidth || y + h > atlas.naturalHeight) {
        throw new Error(`Frame outside sprite atlas: ${name}`);
      }
    }
  }
}

async function loadArena(id, arena) {
  const { name, size, mat, ropes, ringside, crowd } = arena;
  if (!name || !numbers(size, 2) || !Array.isArray(mat) || mat.length !== 4 || !mat.every(p => numbers(p, 2)) ||
      !numbers(ringside?.inner, 2) || !numbers(ringside.outer, 2) || !numbers(ringside.apron, 2) ||
      !(ringside.height > 0) || !numbers(crowd?.rect, 4) || !(crowd.duration > 0) ||
      !Number.isInteger(crowd.columns) || crowd.columns <= 0 || !Number.isInteger(crowd.frames) || crowd.frames <= 0) {
    throw new Error(`Invalid arena: ${id}`);
  }
  for (const edge of EDGES) {
    const lines = ropes?.[edge];
    if (!Array.isArray(lines) || !lines.length || !lines.every(line => line?.points?.length === 2 &&
        line.points.every(p => numbers(p, 2)) && Array.isArray(line.colors) && line.colors.length)) {
      throw new Error(`Invalid ${edge} ropes: ${id}`);
    }
  }
  const [base, apron, audience] = await Promise.all([
    loadImage(`${id}.png`), loadImage(`${id}-apron.png`), loadImage(`${id}-crowd.png`)
  ]);
  const [, , w, h] = crowd.rect;
  if (base.naturalWidth !== size[0] || base.naturalHeight !== size[1] || w <= 0 || h <= 0 ||
      audience.naturalWidth < w * Math.min(crowd.frames, crowd.columns) ||
      audience.naturalHeight < h * Math.ceil(crowd.frames / crowd.columns)) {
    throw new Error(`Image size mismatch: ${id}`);
  }
  return { ...arena, images: { base, apron, crowd: audience } };
}

async function loadAvailable(ids, load) {
  const results = await Promise.allSettled(ids.map(async id => [id, await load(id)]));
  const entries = [];
  for (const result of results) {
    if (result.status === 'fulfilled') entries.push(result.value);
    else console.warn(result.reason);
  }
  return Object.fromEntries(entries);
}

export async function loadArt() {
  const response = await fetch(asset('frames.json'));
  if (!response.ok) throw new Error('Unable to load sprite data');
  const { arenas, clips, strides } = await response.json();
  const atlas = await loadImage('wrestlers.png');
  checkClips(clips, 'ref', refereePoses, atlas);
  const [availableArenas, avatars] = await Promise.all([
    loadAvailable(Object.keys(arenas), id => loadArena(id, arenas[id])),
    loadAvailable(Object.keys(ROSTER), async id => {
      checkClips(clips, id, fighterPoses, atlas);
      const portrait = await loadImage(`${id}-avatar.png`).catch(() => loadImage(`${id}-profile.png`));
      return portrait.src;
    })
  ]);
  if (!Object.keys(availableArenas).length || Object.keys(avatars).length < 2) {
    throw new Error('A match requires a working arena and two wrestlers');
  }
  return { arenas: availableArenas, atlas, avatars, clips, strides };
}
