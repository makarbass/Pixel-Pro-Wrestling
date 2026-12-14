import { ROOM_PROTOCOL } from './room-rules.mjs';
import { onlineEndpoint } from './online-config.mjs';

export const roomFromLink = () => new URLSearchParams(window.location.hash.slice(1)).get('room');
const storageKey = 'pixel-pro-wrestling.seat.v1';

function storeSeat(seat) {
  try {
    if (seat) window.sessionStorage.setItem(storageKey, JSON.stringify(seat));
    else window.sessionStorage.removeItem(storageKey);
  } catch { /* Reconnect in memory if storage is unavailable. */ }
}

export function savedSeat(id) {
  try {
    const seat = JSON.parse(window.sessionStorage.getItem(storageKey));
    return seat?.id === id && seat?.token ? seat : null;
  } catch { return null; }
}

export function roomLink(id) {
  const url = new URL(window.location.href);
  url.hash = id ? new URLSearchParams({ room: id }).toString() : '';
  return url.href;
}

export function connectRoom({ id, seat: initialSeat, assets, onStatus, onSeat, onRoom, onSnapshot, onClosed }) {
  let socket, retry, watchdog, keepAlive, stopped = false, attempts = 0;
  let deadline = Date.now() + (initialSeat ? 30_000 : 100_000);
  let seat = initialSeat, seq = 0, round = 0;

  function send(message) {
    if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
  }

  function stop() {
    stopped = true;
    clearTimeout(retry);
    clearTimeout(watchdog);
    clearInterval(keepAlive);
    if (socket) {
      socket.onclose = socket.onmessage = socket.onopen = null;
      socket.close();
    }
  }

  function closed(message) {
    stop();
    storeSeat(null);
    onClosed(message);
  }

  function connect() {
    if (stopped) return;
    if (seat && document.hidden) { retry = setTimeout(connect, 500); return; }
    if (Date.now() >= deadline) {
      closed(seat ? 'Connection lost. Your place has expired.' : 'Server unavailable. Try again.');
      return;
    }
    const url = new URL('/play', window.location.href);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    try { socket = new WebSocket(onlineEndpoint || url.href); }
    catch { closed('Could not connect to the game server.'); return; }
    watchdog = setTimeout(() => socket.close(), Math.min(20_000, deadline - Date.now()));
    socket.onopen = () => send({ type: seat ? 'resume' : id ? 'join' : 'create', version: ROOM_PROTOCOL,
      id: seat?.id || id, token: seat?.token, ...assets });
    socket.onmessage = ({ data }) => {
      const msg = JSON.parse(data);
      if (msg.type === 'seat') {
        clearTimeout(watchdog);
        attempts = 0;
        deadline = Infinity;
        seat = { id: msg.id, token: msg.token, index: msg.index };
        seq = msg.seq;
        storeSeat(seat);
        keepAlive = setInterval(() => send({ type: 'heartbeat' }), 15_000);
        onSeat(seat);
      } else if (msg.type === 'room') {
        round = msg.round;
        onRoom(msg, seat.index);
      } else if (msg.type === 'snapshot' && msg.round === round) onSnapshot(msg.match, seat.index);
      else if (msg.type === 'closed') closed(msg.message);
    };
    socket.onclose = () => {
      clearTimeout(watchdog);
      clearInterval(keepAlive);
      if (stopped) return;
      if (seat && deadline === Infinity) deadline = Date.now() + 30_000;
      onStatus(seat ? 'Connection lost. Reconnecting…' : 'Starting the game server…');
      retry = setTimeout(connect, Math.min(3000, 400 * 2 ** Math.min(attempts++, 4)));
    };
  }
  connect();
  return {
    command(type, fields = {}) { send({ type, round, ...fields }); },
    input(command) { send({ type: 'input', round, seq: ++seq, ...command }); },
    leave() { send({ type: 'leave' }); storeSeat(null); stop(); },
    suspend() { if (socket && !stopped) socket.close(); }
  };
}

// The existing HUD, hints and controls address the local wrestler as fighter zero.
export function localView(match, seat) {
  if (seat === 0) return match;
  const swap = (object, key) => object && { ...object, [key]: 1 - object[key] };
  return { ...match, fighters: [match.fighters[1], match.fighters[0]],
    pin: swap(match.pin, 'attacker'), hold: swap(match.hold, 'index'),
    referee: { ...match.referee, interaction: swap(match.referee.interaction, 'index') },
    end: match.end?.winner != null ? swap(match.end, 'winner') : match.end };
}

export function interpolate(previous, next, fraction) {
  if (!previous || fraction >= 1) return next;
  function actor(from, to) {
    if (from.surface !== to.surface) return to;
    const point = { ...to };
    for (const key of ['x', 'z', 'height']) point[key] = from[key] + (to[key] - from[key]) * fraction;
    return point;
  }
  return { ...next, fighters: next.fighters.map((f, index) => actor(previous.fighters[index], f)),
    referee: actor(previous.referee, next.referee) };
}
