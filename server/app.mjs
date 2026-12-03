import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';
import { WebSocketServer, WebSocket } from 'ws';
import { createRooms } from './rooms.mjs';
import { STEP } from '../game/match.mjs';

const game = new URL('../game/', import.meta.url);
const mime = { '.mjs':'text/javascript', '.html':'text/html', '.css':'text/css', '.webmanifest':'application/manifest+json',
  '.json':'application/json', '.png':'image/png', '.woff2':'font/woff2', '.mp3':'audio/mpeg' };

export function createGameServer() {
  const rooms = createRooms();
  const http = createServer(async (req, res) => {
    const path = req.url.split('?')[0];
    if (path === '/health') { res.writeHead(200).end('ok'); return; }
    const file = path === '/' ? 'index.html' : path.slice(1);
    if (!/^(assets\/)?[a-z\d][a-z\d._-]*$/i.test(file) || !mime[extname(file).toLowerCase()]) {
      res.writeHead(404).end(); return;
    }
    try {
      const bytes = await readFile(new URL(file, game));
      res.writeHead(200, { 'Content-Type': mime[extname(file).toLowerCase()], 'X-Content-Type-Options':'nosniff' }).end(bytes);
    } catch { res.writeHead(404).end(); }
  });

  const wss = new WebSocketServer({ noServer: true, maxPayload: 4096 });
  const origins = new Set((process.env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean));
  http.on('upgrade', (req, socket, head) => {
    let sameHost = false;
    try { sameHost = new URL(req.headers.origin).host === req.headers.host; } catch {}
    if (req.url !== '/play' || (!sameHost && !origins.has(req.headers.origin)) || wss.clients.size >= 300) {
      socket.destroy(); return;
    }
    wss.handleUpgrade(req, socket, head, ws => wss.emit('connection', ws));
  });

  wss.on('connection', ws => {
    const peer = { send(message) {
      if (ws.readyState !== WebSocket.OPEN) return;
      if (ws.bufferedAmount > 128 * 1024) { ws.terminate(); return; }
      ws.send(JSON.stringify(message));
    }};
    let lastPong = Date.now(), period = lastPong, messages = 0;
    ws.on('pong', () => { lastPong = Date.now(); });
    const heartbeat = setInterval(() => {
      if (Date.now() - lastPong > 12000) ws.terminate();
      else ws.ping();
    }, 5000);
    ws.on('error', () => ws.terminate());
    ws.on('close', () => { clearInterval(heartbeat); rooms.disconnect(peer); });
    ws.on('message', (data, binary) => {
      if (Date.now() - period >= 1000) { period = Date.now(); messages = 0; }
      if (binary || ++messages > 140) { ws.close(1008); return; }
      try { rooms.receive(peer, JSON.parse(data)); }
      catch { ws.close(1007); }
    });
  });

  let last = performance.now(), debt = 0;
  const timer = setInterval(() => {
    const now = performance.now();
    debt += Math.min(100, now - last);
    last = now;
    while (debt >= STEP * 1000) { rooms.tick(); debt -= STEP * 1000; }
  }, 8);
  http.once('close', () => { clearInterval(timer); for (const ws of wss.clients) ws.terminate(); });
  return http;
}
