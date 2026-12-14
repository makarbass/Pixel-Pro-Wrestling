import { ROSTER } from './roster.mjs';
import { connectRoom, roomFromLink, roomLink, savedSeat } from './online.mjs';

export function createRoomMenu({ art, menu, reserveReferee, showPanel, focus, home, fight, snapshot, presentingPin }) {
  const get = id => document.getElementById(id);
  const options = get('room-options'), status = get('room-status'), feedback = get('share-status'), link = get('room-link');
  const presence = get('room-presence');
  const screen = get('room-heading').closest('section');
  let session, seat, room, isPlaying = false, autoCopy = false, showActions = false;
  const assets = { fighters: Object.keys(art.avatars), arenas: Object.keys(art.arenas) };

  function panel(title, message, choices) {
    isPlaying = false;
    showPanel();
    get('room-heading').textContent = title;
    if (status.textContent !== message) status.textContent = message;
    const previous = document.activeElement;
    const old = [...options.children];
    choices.forEach(([id, label, action, disabled], position) => {
      let button = old.find(b => b.dataset.choice === id);
      if (!button) {
        button = document.createElement('button');
        button.type = 'button';
        button.className = 'menu-option';
        button.dataset.choice = id;
      }
      if (options.children[position] !== button) options.insertBefore(button, options.children[position] || null);
      if (button.textContent !== label) button.textContent = label;
      button.disabled = Boolean(disabled);
      button.onclick = action;
    });
    while (options.children.length > choices.length) options.lastElementChild.remove();
    if ((!options.contains(previous) || previous.disabled) && !(previous === link && !link.hidden)) {
      focus([...options.children].find(button => !button.disabled) || get('room-heading'));
    }
  }

  function command(type, fields = {}) {
    session?.command(type, { phase: room.phase, setup: room.setup, ...fields });
  }

  function reset() {
    seat = session = room = null;
    showActions = autoCopy = isPlaying = false;
    presence.hidden = link.hidden = true;
    feedback.textContent = '';
    screen.dataset.phase = '';
  }

  function exit() {
    session?.leave();
    reset();
    window.history.replaceState(null, '', roomLink(null));
    home();
  }

  function notice(message) {
    reset();
    panel('Private room', message, [['exit', 'Main menu', exit]]);
  }

  function connecting(message) {
    presence.hidden = link.hidden = true;
    feedback.textContent = '';
    panel('Private room', message, [['exit', 'Cancel', exit]]);
  }

  function start(id, resume = null) {
    autoCopy = !id && !resume;
    connecting(resume ? 'Reconnecting…' : 'Starting the game server…');
    session = connectRoom({ id, seat: resume, assets: { ...assets, reserveReferee: reserveReferee() }, onStatus: connecting,
      onSeat(value) { seat = value; window.history.replaceState(null, '', roomLink(seat.id)); },
      onClosed: notice, onRoom: update, onSnapshot(value, index) {
        if (isPlaying) snapshot(value, index);
      }
    });
  }

  async function share(native, automatic = false) {
    const id = room.id;
    const url = roomLink(id);
    try {
      if (native) await navigator.share({ title: 'Pixel Pro Wrestling', url });
      else {
        await navigator.clipboard.writeText(url);
        if (room?.id === id && room.phase === 'waiting') feedback.textContent = 'Link copied.';
      }
    } catch (error) {
      if (error.name === 'AbortError' || room?.id !== id || room.phase !== 'waiting') return;
      if (automatic) return;
      link.value = url;
      link.hidden = false;
      link.focus();
      link.select();
      feedback.textContent = 'Copy this invitation link.';
    }
  }

  function update(value, index) {
    if (room?.phase !== value.phase) {
      showActions = false;
      link.hidden = true;
      feedback.textContent = '';
    }
    room = value;
    const { phase, players } = room;
    const me = players[index], other = players[1-index];
    const selection = { player: me.fighter, opponent: other?.fighter, arena: room.arena };
    const leave = ['exit', index === 0 ? 'Close room' : 'Leave room', exit];
    screen.dataset.phase = phase;
    presence.hidden = false;
    const count = players.filter(p => p?.online).length;
    const countLabel = `Players ${count}/2`;
    const opponent = other && !other.online ? 'Reconnecting…' : other?.ready ? 'Opponent ready' :
      phase === 'fighters' ? (other.fighter ? ROSTER[other.fighter] : 'Opponent choosing') :
      phase === 'ready' || phase === 'result' ? 'Opponent not ready' : '';
    if (get('player-count').textContent !== countLabel) get('player-count').textContent = countLabel;
    if (get('opponent-status').textContent !== opponent) get('opponent-status').textContent = opponent;

    if (other && !other.online) {
      panel(phase === 'fight' ? 'Match paused' : 'Private room', 'Waiting for your friend to reconnect…', [leave]);
      return;
    }
    if (showActions) {
      panel('Private room', '', [['return', 'Continue', () => { showActions = false; update(room, index); }], leave]);
      return;
    }
    if (phase === 'fight') {
      if (!me.paused && !other.paused) {
        if (!isPlaying) {
          isPlaying = true;
          fight(selection);
        }
        return;
      }
      const buttons = me.paused ? [['resume', 'Resume match', () => command('pause', { paused: false })], leave] : [leave];
      panel('Match paused', other.paused ? 'Your friend paused the match.' : 'Match paused.', buttons);
      return;
    }
    if (isPlaying && phase === 'result' && room.result.reason === 'pin' && presentingPin()) return;
    if (isPlaying && ['fighters', 'arena', 'versus'].includes(phase)) {
      isPlaying = false;
      showPanel();
    }
    if (phase === 'waiting') {
      const buttons = [['copy', 'Copy invitation link', () => share(false)]];
      if (typeof navigator.share === 'function') buttons.push(['share', 'Share invitation', () => share(true)]);
      panel('Private room', 'Invite a friend to join.', [...buttons, leave]);
      if (autoCopy) { autoCopy = false; share(false, true); }
      return;
    }
    if (phase === 'joined') {
      panel(index === 0 ? 'Friend connected' : 'Joined room', 'Choosing wrestlers next…', []);
      return;
    }
    if (phase === 'fighters') {
      menu.roomRoster(selection, room.available.fighters);
      return;
    }
    if (phase === 'arena') {
      if (index === 0) menu.roomArenas(selection, room.available.arenas);
      else panel('Choose an arena', 'Host is choosing an arena.', [
        ['select', 'Change wrestler', () => command('edit', { target: 'fighters' })], leave]);
      return;
    }
    if (phase === 'versus') {
      menu.roomVersus(selection, room.remaining);
      return;
    }
    const ready = ['ready', me.ready ? 'Cancel ready' : phase === 'result' ? 'Rematch' : 'Ready',
      () => command('ready', { ready: !me.ready })];
    const change = ['select', 'Change wrestler', () => command('edit', { target: 'fighters' })];
    if (phase === 'result') {
      const { winner, reason } = room.result;
      const title = winner === null ? 'Draw' : winner === index ? 'You win' : 'You lose';
      panel(title, reason.toUpperCase(), [ready, change, leave]);
      return;
    }
    const buttons = [ready, change];
    if (index === 0) buttons.push(['venue', 'Change arena', () => command('edit', { target: 'arena' })]);
    panel('Ready to fight?', `${ROSTER[me.fighter]} vs ${ROSTER[other.fighter]} · ${art.arenas[room.arena].name}${room.reserveReferee ? ' · Reserve referee' : ''}`, [...buttons, leave]);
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
    select(action, id) { command('select', { [action]: id }); },
    finishPin() { if (isPlaying && room?.phase === 'result') update(room, seat.index); },
    back() {
      if (!room || !session) exit();
      else if (room.phase === 'fight' && room.players[seat.index].paused) command('pause', { paused: false });
      else if (['fighters', 'arena', 'versus'].includes(room.phase)) {
        showActions = !showActions;
        update(room, seat.index);
      } else focus(options.querySelector('[data-choice="exit"]'));
    },
    input(value) { if (isPlaying) session.input(value); },
    pause() { if (isPlaying) command('pause', { paused: true }); },
    suspend() { session?.suspend(); }
  };
}
