import { randomBytes } from 'node:crypto';
import { cancelRopePress, createMatch, stepMatch, STEP } from '../game/match.mjs';
import { ROOM_PROTOCOL, VERSUS_SECONDS } from '../game/room-rules.mjs';
import { PRESETS, ROSTER } from '../game/roster.mjs';

const token = () => randomBytes(18).toString('base64url');
const actions = ['pin', 'throw', 'jump', 'interact', 'strike', 'taunt', 'signature', 'ropeBreak'];
const arenas = Object.values(PRESETS).map(p => p.arena);
const GRACE = 30_000;
const axis = value => Number.isFinite(value) ? Math.min(1, Math.max(-1, value)) : 0;

function member(peer, supported) {
  return { peer, token: token(), supported, fighter: null, ready: false,
    deadline: 0, seq: 0, held: {}, pending: {}, paused: false };
}

function supportedBy(msg) {
  const fighters = Object.keys(ROSTER).filter(id => msg.fighters?.includes(id));
  const available = arenas.filter(id => msg.arenas?.includes(id));
  if (fighters.length < 2 || !available.length) return null;
  return { fighters, arenas: available };
}

function clearInput(p) {
  p.held = {};
  p.pending = {};
}

function resetRoomInput(room) {
  for (const player of room.players) if (player) clearInput(player);
  room.match?.fighters.forEach(cancelRopePress);
  room.resetMovement = true;
}

function active(room) {
  return room.phase === 'fight' && room.players.every(p => p?.peer && !p.paused);
}

function consume(p) {
  const command = { ...p.held, ...p.pending };
  p.pending = {};
  return command;
}

export function createRooms(now = Date.now) {
  const rooms = new Map();
  const seats = new Map();

  function state(room) {
    return { type: 'room', id: room.id, reserveReferee: room.reserveReferee, round: room.round, setup: room.setup, phase: room.phase, arena: room.arena,
      remaining: room.stageTicks * STEP, available: room.available, result: room.match?.end ?? null,
      players: room.players.map(p => p && ({ fighter: p.fighter, ready: p.ready, online: !!p.peer, paused: p.paused })) };
  }

  function publish(room) {
    const message = state(room);
    for (const p of room.players) p?.peer?.send(message);
  }

  function snapshot(room) {
    if (!room.match) return;
    const { bot, ...match } = room.match;
    const message = { type: 'snapshot', round: room.round, match };
    for (const p of room.players) p?.peer?.send(message);
  }

  function attach(room, index, peer) {
    const p = room.players[index];
    seats.set(peer, { room, index });
    p.peer = peer;
    p.deadline = 0;
    peer.send({ type: 'seat', id: room.id, index, token: p.token, seq: p.seq });
    publish(room);
    snapshot(room);
  }

  function remove(room, index) {
    if (index === 0) {
      rooms.delete(room.id);
      for (const p of room.players) {
        if (p?.peer) {
          seats.delete(p.peer);
          p.peer.send({ type: 'closed', message: 'Room closed.' });
        }
      }
      return;
    }
    const guest = room.players[1];
    if (guest?.peer) seats.delete(guest.peer);
    room.players[1] = null;
    room.phase = 'waiting';
    room.stageTicks = 0;
    room.arena = null;
    room.match = null;
    const host = room.players[0];
    host.fighter = null;
    host.ready = host.paused = false;
    room.available = host.supported;
    clearInput(host);
    publish(room);
  }

  function enter(peer, msg) {
    const reject = message => peer.send({ type: 'closed', message });
    if (msg.version !== ROOM_PROTOCOL) return reject('Please reload the game to connect.');
    const supported = supportedBy(msg);
    if (!supported) return reject('Game assets unavailable. Reload the game.');
    if (msg.type === 'create') {
      if (rooms.size >= 128) return reject('All rooms are busy. Try again later.');
      const room = { id: token(), reserveReferee: msg.reserveReferee === true, round: 0, setup: 0, players: [member(peer, supported), null], phase: 'waiting', stageTicks: 0,
        arena: null, available: supported, match: null, ticks: 0 };
      rooms.set(room.id, room);
      return attach(room, 0, peer);
    }
    const room = rooms.get(msg.id);
    if (room) {
      const expired = room.players.findIndex(p => p && !p.peer && now() >= p.deadline);
      if (expired >= 0) remove(room, expired);
    }
    if (!rooms.has(msg.id)) return reject('Room closed.');
    if (msg.type === 'resume') {
      const index = room.players.findIndex(p => p && p.token === msg.token);
      if (index < 0) return reject('Your place in this room has expired.');
      const p = room.players[index];
      if (!room.available.fighters.every(id => supported.fighters.includes(id)) ||
          !room.available.arenas.every(id => supported.arenas.includes(id))) return reject('Reload to restore the missing game assets.');
      if (p.peer && p.peer !== peer) {
        seats.delete(p.peer);
        p.peer.send({ type: 'closed', message: 'Room opened in another connection.' });
      }
      clearInput(p);
      if (room.match) cancelRopePress(room.match.fighters[index]);
      return attach(room, index, peer);
    }
    if (msg.type !== 'join') return;
    if (room.players[1]) return reject('Room is full.');
    const host = room.players[0];
    const fighters = host.supported.fighters.filter(id => supported.fighters.includes(id));
    const commonArenas = host.supported.arenas.filter(id => supported.arenas.includes(id));
    if (fighters.length < 2 || !commonArenas.length) return reject('No compatible matchup. Reload the game assets.');
    room.available = { fighters, arenas: commonArenas };
    room.setup++;
    room.phase = 'joined';
    room.stageTicks = Math.round(2 / STEP);
    room.players[1] = member(peer, supported);
    attach(room, 1, peer);
  }

  function receive(peer, msg) {
    if (!msg || typeof msg !== 'object') return;
    const seat = seats.get(peer);
    if (!seat) {
      if (['create','join','resume'].includes(msg.type) && Array.isArray(msg.fighters) && Array.isArray(msg.arenas)) enter(peer, msg);
      return;
    }
    const { room, index } = seat;
    const p = room.players[index];
    const rival = room.players[1-index];
    if (msg.type === 'leave') return remove(room, index);
    if (msg.round !== room.round) return;
    if (msg.type === 'input' && active(room)) {
      if (!Number.isSafeInteger(msg.seq) || msg.seq <= p.seq) return;
      p.seq = msg.seq;
      p.held = { x: axis(msg.x), z: axis(msg.z), block: msg.block === true, interactHeld: msg.interactHeld === true };
      for (const key of actions) {
        if (msg[key] === true || msg[key] === 1) {
          p.pending[key] = Math.min(4, (p.pending[key] || 0) + 1);
        }
      }
      if (msg.strike === true || msg.strike === 1) {
        p.pending.strikeX = axis(msg.strikeX ?? msg.x);
        p.pending.strikeZ = axis(msg.strikeZ ?? msg.z);
      }
      if (msg.interact === true) {
        p.pending.interactX = axis(msg.interactX ?? msg.x);
        p.pending.interactZ = axis(msg.interactZ ?? msg.z);
      }
      if (msg.cancelInteract === true) {
        delete p.pending.interact;
        p.pending.cancelInteract = true;
      }
      return;
    }
    if (msg.type === 'pause' && room.phase === 'fight') {
      p.paused = msg.paused === true;
      resetRoomInput(room);
    } else if (!rival?.peer || msg.phase !== room.phase || msg.setup !== room.setup) {
      return;
    } else if (msg.type === 'select' && room.phase === 'fighters') {
      if (!room.available.fighters.includes(msg.fighter) || msg.fighter === rival.fighter) return;
      p.fighter = msg.fighter;
      if (rival.fighter) room.phase = 'arena';
    } else if (msg.type === 'select' && room.phase === 'arena') {
      if (index !== 0 || !room.available.arenas.includes(msg.arena)) return;
      room.arena = msg.arena;
      room.phase = 'ready';
    } else if (msg.type === 'edit' && ['arena', 'ready', 'result'].includes(room.phase)) {
      if (msg.target === 'arena' && room.phase === 'ready' && index === 0) {
        room.phase = 'arena';
      } else if (msg.target === 'fighters') {
        if (room.phase === 'result') rival.fighter = null;
        p.fighter = null;
        room.phase = 'fighters';
      } else return;
      room.arena = null;
      room.match = null;
      room.setup++;
      p.ready = rival.ready = false;
    } else if (msg.type === 'ready' && ['ready', 'result'].includes(room.phase)) {
      if (typeof msg.ready !== 'boolean') return;
      p.ready = msg.ready;
      if (rival.ready && p.ready) {
        room.round++;
        room.ticks = 0;
        room.phase = 'versus';
        room.match = null;
        room.stageTicks = Math.round(VERSUS_SECONDS / STEP);
        p.ready = rival.ready = false;
      }
    } else return;
    publish(room);
    if (room.phase === 'fight') snapshot(room);
  }

  function disconnect(peer) {
    const seat = seats.get(peer);
    if (!seat) return;
    seats.delete(peer);
    const {room, index} = seat;
    const p = room.players[index];
    p.peer = null;
    p.deadline = now() + GRACE;
    p.ready = false;
    resetRoomInput(room);
    publish(room);
  }

  function tick() {
    for (const room of rooms.values()) {
      const expired = room.players.findIndex(p => p && !p.peer && now() >= p.deadline);
      if (expired >= 0) { remove(room, expired); continue; }
      if (room.phase === 'joined' || room.phase === 'versus') {
        if (!room.players.every(p => p?.peer)) continue;
        room.stageTicks--;
        if (room.stageTicks === 0) {
          if (room.phase === 'joined') room.phase = 'fighters';
          else {
            const [a, b] = room.players;
            room.match = createMatch(a.fighter, b.fighter, { twoPlayer: true, reserveReferee: room.reserveReferee });
            room.phase = 'fight';
            room.players.forEach(clearInput);
          }
          publish(room);
          snapshot(room);
        } else if (room.phase === 'versus' && room.stageTicks % 60 === 0) publish(room);
        continue;
      }
      if (!active(room)) continue;
      const [a,b] = room.players.map(consume);
      if (room.resetMovement) {
        for (const f of room.match.fighters) {
          f.vx = f.vz = f.braking = f.parry = 0;
          f.blockHeld = false;
        }
        room.resetMovement = false;
      }
      stepMatch(room.match, a, STEP, b);
      room.ticks++;
      if (room.match.end) {
        room.phase = 'result';
        snapshot(room);
        publish(room);
      } else if (room.ticks % 3 === 0) snapshot(room);
    }
  }
  return { receive, disconnect, tick };
}
