import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { duplexPair } from 'node:stream';
import WebSocket from 'ws';
import { createGameServer } from '../app.mjs';

// Exercise HTTP Upgrade and WebSocket framing without reserving a TCP port.
test('two WebSocket clients join, start, move, reconnect and close the room', {timeout: 16000}, async t => {
  const app = createGameServer();
  const sockets = [];
  t.after(() => {
    for (const ws of sockets) ws.terminate();
    app.close();
  });
  async function connect() {
    const ws = new WebSocket('ws://ring.test/play', {
      origin: 'http://ring.test',
      createConnection() {
        const [client, server] = duplexPair();
        app.emit('connection', server);
        return client;
      }
    });
    sockets.push(ws);
    await once(ws,'open');
    return ws;
  }
  function message(ws, accept) {
    return new Promise(resolve => {
      function receive(bytes) {
        const msg = JSON.parse(bytes);
        if (!accept(msg)) return;
        ws.off('message',receive);
        resolve(msg);
      }
      ws.on('message',receive);
    });
  }
  const send = (ws, type, fields) => ws.send(JSON.stringify({ type,...fields }));
  const assets = { version:2, fighters:['booker','taker'], arenas:['night'] };
  const host = await connect(), guest = await connect();
  const seated = message(host, m => m.type === 'seat');
  send(host,'create',assets);
  const {id} = await seated;
  const joined = message(guest, m => m.type === 'seat');
  send(guest,'join',{...assets,id});
  const seat = await joined;
  const started = message(guest, m => m.type === 'snapshot');
  const { setup } = await message(host, m => m.phase === 'fighters');
  const arena = message(host, m => m.phase === 'arena');
  send(host,'select',{round:0,setup,phase:'fighters',fighter:'booker'});
  send(guest,'select',{round:0,setup,phase:'fighters',fighter:'taker'});
  await arena;
  const ready = message(guest, m => m.phase === 'ready');
  send(host,'select',{round:0,setup,phase:'arena',arena:'night'});
  await ready;
  send(host,'ready',{round:0,setup,phase:'ready',ready:true});
  send(guest,'ready',{round:0,setup,phase:'ready',ready:true});
  await started;
  const moved = message(host,m => m.type === 'snapshot' && m.match.fighters[1].x < 143);
  send(guest,'input',{round:1,seq:1,x:-1});
  send(guest,'input',{round:1,seq:1,x:1});
  await moved;
  const offline = message(host,m => m.type === 'room' && !m.players[1].online);
  guest.close();
  await offline;
  const second = await connect();
  const restored = message(second,m => m.type === 'snapshot');
  send(second,'resume',{...assets,id,token:seat.token});
  assert.ok((await restored).match.fighters[1].x < 143);
  const closed = message(second,m => m.type === 'closed');
  send(host,'leave');
  assert.equal((await closed).message,'Room closed.');
});
