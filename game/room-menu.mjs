import { ROSTER } from './roster.mjs';
import { connectRoom, roomFromLink, roomLink, savedSeat } from './online.mjs';

export function createRoomMenu({ art, showPanel, focus, home, fight, snapshot }) {
  const get = id => document.getElementById(id);
  const options = get('room-options'), status = get('room-status'), feedback = get('share-status'), link = get('room-link');
  let session, seat, room, phase = '', isPlaying = false;
  const assets = { fighters: Object.keys(art.avatars), arenas: Object.keys(art.arenas) };

  function panel(title, message, choices) {
    const previous = options.contains(document.activeElement) ? document.activeElement.dataset.choice : null;
    isPlaying = false;
    showPanel();
    get('room-heading').textContent = title;
    if (status.textContent !== message) status.textContent = message;
    link.hidden = true;
    feedback.textContent = '';
    const buttons = choices.map(([id, label, action, disabled]) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'menu-option';
      button.dataset.choice = id;
      button.textContent = label;
      button.disabled = Boolean(disabled);
      button.addEventListener('click', action);
      return button;
    });
    options.replaceChildren(...buttons);
    focus(buttons.find(b => b.dataset.choice === previous && !b.disabled) || buttons.find(b => !b.disabled));
  }

  function exit() {
    session?.leave();
    session = seat = room = null;
    phase = '';
    window.history.replaceState(null, '', roomLink(null));
    home();
  }

  function notice(message) {
    room = seat = session = null;
    panel('Private room', message, [['exit', 'Main menu', exit]]);
  }

  function connecting(message) {
    phase = 'connecting';
    panel('Private room', message, [['exit', 'Cancel', exit]]);
  }

  function start(id, resume = null) {
    connecting(resume ? 'Reconnecting…' : 'Starting the game server…');
    session = connectRoom({ id, seat: resume, assets, onStatus: connecting,
      onSeat(value) { seat = value; window.history.replaceState(null, '', roomLink(seat.id)); },
      onClosed: notice, onRoom: update, onSnapshot(value, index) {
        if (isPlaying) snapshot(value, index);
      }
    });
  }

  async function share(native) {
    const url = roomLink(room.id);
    try {
      if (native) await navigator.share({ title: 'Pixel Pro Wrestling', url });
      else { await navigator.clipboard.writeText(url); feedback.textContent = 'Link copied.'; }
    } catch (error) {
      if (error.name === 'AbortError') return;
      link.value = url;
      link.hidden = false;
      link.focus();
      link.select();
      feedback.textContent = 'Copy this invitation link.';
    }
  }

  function update(value, index) {
    room = value;
    phase = room.phase;
    const me = room.players[index], other = room.players[1-index];
    const command = (name, fields) => session.command(name, fields);
    const leave = ['exit', index === 0 ? 'Close room' : 'Leave room', exit];
    if (room.phase === 'fight') {
      if (room.players.every(p => p.online && !p.paused)) {
        if (!isPlaying) {
          isPlaying = true;
          fight({ player: me.fighter, opponent: other.fighter, arena: room.arena });
        }
        return;
      }
      const message = !other.online ? 'Waiting for your friend to reconnect…' :
        other.paused ? 'Your friend paused the match.' : 'Match paused.';
      const buttons = me.paused ? [['resume', 'Resume match', () => command('pause', { paused: false })], leave] : [leave];
      panel('Match paused', message, buttons);
      return;
    }
    const ready = ['ready', me.ready ? 'Cancel ready' : room.phase === 'result' ? 'Rematch' : 'Ready',
      () => command('ready'), !other?.online];
    if (room.phase === 'result') {
      const { winner, reason } = room.result;
      const title = winner === null ? 'Draw' : winner === index ? 'You win' : 'You lose';
      panel(title, reason.toUpperCase() + (me.ready ? ' · Waiting for your friend' : other.ready ? ' · Friend wants a rematch' : ''),
        [ready, ['select', 'Change wrestler', () => command('select')], leave]);
      return;
    }
    const next = (list, current) => list[(list.indexOf(current) + 1) % list.length];
    const fighters = room.available.fighters.filter(id => id !== other?.fighter);
    const buttons = [['fighter', 'Change wrestler · ' + ROSTER[me.fighter],
      () => command('select', { fighter: next(fighters, me.fighter) }), fighters.length < 2]];
    if (index === 0) buttons.push(['arena', 'Change arena · ' + art.arenas[room.arena].name,
      () => command('select', { arena: next(room.available.arenas, room.arena) }), room.available.arenas.length < 2]);
    buttons.push(ready);
    if (index === 0) {
      if (typeof navigator.share === 'function') buttons.push(['share', 'Share invitation', () => share(true)]);
      buttons.push(['copy', 'Copy invitation link', () => share(false)]);
    }
    buttons.push(leave);
    const message = other ? (other.online ? ROSTER[other.fighter] + (other.ready ? ' · Ready' : ' · Choosing') : 'Waiting for reconnection…')
      : 'Invite a friend to join.';
    panel('Private room', index === 1 ? art.arenas[room.arena].name + ' · ' + message : message, buttons);
  }

  return {
    open() { panel('Play with a friend', '', [['create', 'Create room', () => start(null)], ['exit', 'Main menu', exit]]); },
    invitation() {
      const id = roomFromLink();
      if (!id) return;
      const saved = savedSeat(id);
      if (saved) start(id, saved);
      else panel('Match invitation', '', [['join', 'Join room', () => start(id)], ['exit', 'Main menu', exit]]);
    },
    back() {
      if (!room || !session) exit();
      else if (phase === 'fight' && room.players[seat.index].paused) session.command('pause', { paused: false });
      else focus(options.querySelector('[data-choice="exit"]'));
    },
    input(value) { if (isPlaying) session.input(value); },
    pause() { if (isPlaying && phase === 'fight') session.command('pause', { paused: true }); },
    suspend() { session?.suspend(); }
  };
}
