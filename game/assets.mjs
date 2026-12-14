import { EDGES } from './arena.mjs';
import { ROSTER } from './roster.mjs';

const asset = (name) => new URL(`assets/${name}`, import.meta.url);
const fighterPoses = [
  'idle', 'walk', 'run', 'block', 'strike', 'throw', 'bodyPress', 'clothesline', 'clinch', 'held', 'hit', 'down',
  'rise', 'pin', 'lean', 'rebound', 'jump', 'dive', 'land', 'climb', 'perch', 'descend',
  'fall', 'exit', 'enter', 'taunt', 'signature', 'catch', 'roll', 'rollDown',
  'carry', 'carried', 'drag', 'dragged', 'toss', 'grappling', 'caughtVertical', 'caughtLow',
  'elbows', 'crawl', 'matCover', 'hook', 'hooked', 'caughtSide', 'caughtPress', 'caughtShoulder', 'caughtBody', 'caughtOverhead', 'caughtHip'
];
const refereePoses = ['idle', 'walk', 'ready', 'slap', 'count', 'finish'];

export class ArtLoadError extends Error {}

function loadImage(filename, version) {
  const url = asset(filename);
  if (version) url.searchParams.set('v', version);
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new ArtLoadError(`Could not open ${filename}. Try again.`));
    image.src = url;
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

async function loadArena(id, arena, image) {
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
    image(`${id}.png`), image(`${id}-apron.png`), image(`${id}-crowd.png`)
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

export async function loadArt({ fresh = false } = {}) {
  const response = await fetch(asset('frames.json'), { cache: fresh ? 'reload' : 'no-cache' })
    .catch(cause => { throw new ArtLoadError('Could not download frames.json. Try again.', { cause }); });
  if (!response.ok) throw new ArtLoadError(`Could not download frames.json (HTTP ${response.status}). Try again.`);
  const data = await response.json()
    .catch(cause => { throw new ArtLoadError('Could not read frames.json. Try again.', { cause }); });
  if (!data?.arenas || !data.clips) throw new ArtLoadError('The game data in frames.json is incomplete. Try again.');
  const { arenas, clips, strides, atlas: atlasInfo } = data;
  const version = fresh ? `${atlasInfo?.revision ?? ''}-${Date.now()}` : atlasInfo?.revision;
  const image = filename => loadImage(filename, version);
  const atlas = await image('wrestlers.png');
  if (atlasInfo && (!numbers(atlasInfo.size, 2) ||
      atlas.naturalWidth !== atlasInfo.size[0] || atlas.naturalHeight !== atlasInfo.size[1])) {
    throw new ArtLoadError('wrestlers.png and frames.json are from different builds. Try again.');
  }
  try {
    checkClips(clips, 'ref', refereePoses, atlas);
  } catch (cause) {
    throw new ArtLoadError('Could not open the referee sprites in wrestlers.png. Try again.', { cause });
  }
  const [availableArenas, avatars] = await Promise.all([
    loadAvailable(Object.keys(arenas), id => loadArena(id, arenas[id], image)),
    loadAvailable(Object.keys(ROSTER), async id => {
      checkClips(clips, id, fighterPoses, atlas);
      if (id === 'taker') checkClips(clips, id, ['sitUp'], atlas);
      if (id === 'yokozuna') checkClips(clips, id, ['cornerDrop'], atlas);
      const portrait = await image(`${id}-avatar.png`).catch(() => image(`${id}-profile.png`));
      return portrait.src;
    })
  ]);
  if (!Object.keys(availableArenas).length) throw new ArtLoadError('Could not open the arena images. Try again.');
  if (Object.keys(avatars).length < 2) throw new ArtLoadError('Could not open enough wrestler sprites. Try again.');
  return { arenas: availableArenas, atlas, avatars, clips, strides };
}
