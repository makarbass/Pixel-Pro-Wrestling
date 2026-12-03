import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRooms } from '../rooms.mjs';
import { ROSTER, PRESETS } from '../../game/roster.mjs';

const assets = { version: 1, fighters: Object.keys(ROSTER), arenas: Object.keys(PRESETS) };
function peer() {
  const events = {};
  return { events, send(msg) { events[msg.type] = structuredClone(msg); } };
}
function lobby() {
  let now = 0;
  const rooms = createRooms(() => now);
  const a = peer(), b = peer();
  const send = (peer, type, fields) => rooms.receive(peer, { type, round: peer.events.room?.round, ...fields });
  send(a, 'create', assets);
  const id = a.events.seat.id;
  send(b, 'join', { ...assets, id });
  return { rooms, send, a, b, id, advance(n) { for (let i=0; i<n; i++) rooms.tick(); },
    wait(ms) { now += ms; rooms.tick(); } };
}

test('two seats, common assets, independent controls, matching results and new rounds', () => {
  const { a,b,id,send,advance } = lobby();
  const outsider = peer();
  send(outsider, 'join', { ...assets,id });
  assert.equal(outsider.events.closed.message, 'Room is full.');
  send(b, 'select', { fighter: 'bret', arena: 'night' });
  assert.equal(a.events.room.players[1].fighter, 'bret');
  assert.equal(a.events.room.arena, assets.arenas[0]);
  send(a, 'select', { arena:'night' });
  send(a, 'ready'); send(b,'ready');
  assert.equal(a.events.room.round, 1);
  send(b, 'input', { seq: 1, x:-1 });
  send(b, 'input', { seq: 1, x:1 });
  advance(6);
  assert.ok(a.events.snapshot.match.fighters[1].x < 143);
  assert.equal(a.events.snapshot.match.fighters[0].x, 57);
  send(b, 'input', { seq: 2, x:0 });
  advance(7200);
  assert.deepEqual(a.events.room.result, { reason:'time', winner:null });
  assert.deepEqual(a.events.room, b.events.room);
  send(a,'ready'); send(b,'ready');
  assert.equal(a.events.room.round, 2);
  assert.equal(a.events.snapshot.match.clock, 120);
  send(b,'input',{ seq:3, x:1, round:1 });
  advance(3);
  assert.equal(a.events.snapshot.match.fighters[1].x, 143);
  advance(7200);
  send(b,'select', {fighter:'booker'});
  assert.equal(a.events.room.phase,'lobby');
  assert.equal(a.events.room.id,id);
});

test('disconnect freezes, requires a seat secret, and drops held keys on resume', () => {
  const { a,b,id,send,rooms,advance,wait } = lobby();
  send(a,'ready'); send(b,'ready'); send(a,'input',{ seq:1,x:1 }); advance(3);
  const before = b.events.snapshot.match;
  rooms.disconnect(a); wait(20000); advance(180);
  assert.equal(b.events.room.players[0].online,false);
  const impostor = peer();
  send(impostor,'resume',{...assets,id,token:id});
  assert.ok(impostor.events.closed);
  const restored = peer();
  send(restored,'resume',{...assets,id,token:a.events.seat.token});
  assert.deepEqual(restored.events.snapshot.match, before);
  advance(3);
  assert.equal(restored.events.snapshot.match.fighters[0].x,before.fighters[0].x);
  assert.ok(restored.events.snapshot.match.clock < before.clock);
  send(b,'pause',{paused:true}); const paused = b.events.snapshot.match.clock; advance(90);
  send(a,'pause',{paused:false}); assert.equal(b.events.snapshot.match.clock,paused);
  send(b,'pause',{paused:false}); advance(3); assert.ok(b.events.snapshot.match.clock < paused);
  rooms.disconnect(restored); wait(30000);
  assert.equal(b.events.closed.message,'Room closed.');
  send(impostor,'join',{...assets,id}); assert.equal(impostor.events.closed.message,'Room closed.');
});

test('guest timeout frees only guest seat, host leave immediately invalidates invite', () => {
  const { a,b,id,send,rooms,wait } = lobby();
  rooms.disconnect(b); wait(30000);
  assert.deepEqual(a.events.room.players[1],null);
  const replacement = peer();
  send(replacement,'join',{ ...assets,id,fighters:['booker','taker'], arenas:['night'] });
  assert.deepEqual(a.events.room.available,{fighters:['booker','taker'],arenas:['night']});
  send(a,'leave');
  assert.equal(replacement.events.closed.message,'Room closed.');
  send(a,'create',assets); assert.notEqual(a.events.seat.id,id);
});

test('distinct escape taps in one tick count once each and repeated packets are ignored', () => {
  const { a, b, send, advance } = lobby();
  send(a, 'ready'); send(b, 'ready');
  send(a, 'input', { seq: 1, x: 1 });
  send(b, 'input', { seq: 1, x: -1 });
  advance(60);
  send(a, 'input', { seq: 2, throw: 1 });
  send(b, 'input', { seq: 2 });
  advance(21);
  assert.equal(a.events.snapshot.match.hold.index, 0);
  for (const seq of [3, 3, 4]) send(b, 'input', { seq, pin: 1 });
  advance(3);
  assert.equal(a.events.snapshot.match.hold.escape, 2);
  send(b, 'input', { seq: 5, pin: 999, health: 0 });
  advance(3);
  assert.equal(a.events.snapshot.match.hold.escape, 2);
});
