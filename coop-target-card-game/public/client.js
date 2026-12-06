// Browser side: only displays what the server sends and passes clicks back.

const socket = io();
const app = document.getElementById('app');

// Each browser keeps a random player ID so a refresh returns to the same seat.
let playerId = localStorage.getItem('playerId');
if (!playerId) {
  playerId = Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
  localStorage.setItem('playerId', playerId);
}

const match = location.pathname.match(/^\/room\/([A-Za-z0-9]+)/);
const roomCode = match ? match[1].toUpperCase() : null;

let state = null;
let screen = null; // which screen skeleton is on the page

// Local selections (not sent until a button is clicked)
let selectedCard = null;
let selectedSpecial = null;
let specialOpts = {};
let reinforceCard = null;
let roundKey = null;

const WINDOW_LABELS = { beforeRound: 'Before the round', choosing: 'During the round', afterReveal: 'After reveal' };

function esc(text) {
  return String(text).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

let toastTimer;
function showError(msg) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.add('hidden'), 3500);
}

function setScreen(name, html) {
  if (screen === name) return false;
  screen = name;
  app.innerHTML = html;
  return true;
}

// ---------- Socket ----------

socket.on('connect', () => {
  if (roomCode) socket.emit('hello', { code: roomCode, playerId });
});
socket.on('state', (s) => {
  state = s;
  render();
});
socket.on('notFound', () => {
  screen = 'notFound';
  app.innerHTML = `<div class="panel center"><h2>Room not found</h2><p><a href="/">Back to home</a></p></div>`;
});
socket.on('errorMsg', showError);

if (!roomCode) renderHome();

// ---------- Screens ----------

function render() {
  const s = state;
  const key = `${s.phase}-${s.round}`;
  if (key !== roundKey) {
    roundKey = key;
    selectedCard = null;
    selectedSpecial = null;
    specialOpts = {};
    reinforceCard = null;
  }
  if (s.phase === 'lobby' && !s.seated) {
    if (s.players.length >= 6) {
      return setScreen('full', `<div class="panel center"><h2>Room is full</h2><p><a href="/">Back to home</a></p></div>`);
    }
    return renderNickname();
  }
  if (s.phase === 'lobby') return renderLobby();
  if (s.phase === 'ended') return renderEnd();
  return renderGame();
}

function renderHome() {
  setScreen('home', `
    <div class="panel center">
      <h1>Co-op Target Card Game</h1>
      <p><button data-action="create">Create room</button></p>
      <p class="muted">or join with a room code</p>
      <div class="row" style="justify-content:center">
        <input id="join-code" maxlength="5" placeholder="Room code" autocapitalize="characters">
        <button data-action="joinCode">Join</button>
      </div>
    </div>`);
}

function renderNickname() {
  setScreen('nickname', `
    <div class="panel center">
      <h2>Join room ${esc(state.code)}</h2>
      <div class="row" style="justify-content:center">
        <input id="nickname" maxlength="20" placeholder="Your nickname">
        <button data-action="join">Join</button>
      </div>
    </div>`);
}

function renderLobby() {
  const s = state;
  const isHost = s.hostId === s.myId;
  const inviteLink = `${location.origin}/room/${s.code}`;
  const isNew = setScreen('lobby', `
    <div class="panel center">
      <div class="muted">Room code</div>
      <div class="code">${esc(s.code)}</div>
      <div class="row" style="justify-content:center">
        <input id="invite" readonly value="${esc(inviteLink)}" style="width:260px">
        <button data-action="copyLink">Copy invite link</button>
      </div>
    </div>
    <div class="panel"><h3>Players</h3><ul class="player-list" id="lobby-players"></ul></div>
    <div class="panel"><h3>Settings</h3><div id="lobby-settings"></div></div>
    <div class="panel center" id="lobby-start"></div>`);

  document.getElementById('lobby-players').innerHTML = s.players
    .map((p) => `<li>${esc(p.nickname)}${p.id === s.hostId ? ' ★ host' : ''}${p.id === s.myId ? ' (you)' : ''}${p.connected ? '' : ' — <span style="color:#b91c1c">Disconnected</span>'}</li>`)
    .join('');

  // Re-draw the settings only when they changed (keeps what the host is typing).
  const settingsBox = document.getElementById('lobby-settings');
  const settingsKey = JSON.stringify(s.settings) + isHost;
  const editing = settingsBox.contains(document.activeElement);
  if (isNew || (settingsBox.dataset.key !== settingsKey && !editing)) {
    settingsBox.dataset.key = settingsKey;
    settingsBox.innerHTML = settingsHtml(s.settings, isHost);
  }

  const startBox = document.getElementById('lobby-start');
  if (isHost) {
    const enough = s.players.length >= 3;
    startBox.innerHTML = `<button data-action="start" ${enough ? '' : 'disabled'}>Start</button>
      ${enough ? '' : '<div class="muted">Need at least 3 players to start.</div>'}`;
  } else {
    startBox.innerHTML = `<div class="muted">Waiting for the host to start the game.</div>`;
  }
}

function settingsHtml(settings, isHost) {
  const dis = isHost ? '' : 'disabled';
  const rows = ['3', '4', '5', '6']
    .map((n) => {
      const r = settings.playerCounts[n];
      return `<tr><td>${n}</td>
        <td><input type="number" id="rounds-${n}" value="${r.rounds}" ${dis}></td>
        <td><input type="number" id="tokens-${n}" value="${r.failureTokens}" ${dis}></td>
        <td><input type="number" id="pool-${n}" value="${r.specialPoolSize}" ${dis}></td></tr>`;
    })
    .join('');
  return `
    <p>Hand (every player): <input id="hand" value="${settings.baseHand.join(', ')}" ${dis} style="width:220px"></p>
    <p>3-player extra card: <input type="number" id="extra" value="${settings.threePlayerExtraCard}" ${dis} style="width:70px"></p>
    <table class="settings-table">
      <tr><th>Players</th><th>Rounds</th><th>Failure tokens</th><th>Special pool size</th></tr>
      ${rows}
    </table>
    ${isHost ? '<p><button class="secondary" data-action="saveSettings">Save settings</button></p>' : ''}`;
}

function eventCardHtml(ev, small) {
  if (!ev) {
    return `<div class="event-card small"><div>Next</div><div class="target">—</div><div>No more events</div></div>`;
  }
  return `<div class="event-card ${small ? 'small' : ''}">
      ${small ? '<div><b>Next</b></div>' : ''}
      <div><b>${esc(ev.name)}</b></div>
      <div class="target">${ev.target}</div>
      ${ev.exact ? '<span class="exact-tag">EXACT</span>' : `<div>${ev.target} ±${ev.tolerance} = ${ev.min} to ${ev.max}</div>`}
      ${ev.widened ? '<div>(Widened)</div>' : ''}
    </div>`;
}

function playerName(id) {
  const p = state.players.find((x) => x.id === id);
  return p ? p.nickname : '?';
}

function renderGame() {
  const s = state;
  screen = 'game';
  const me = s.players.find((p) => p.id === s.myId);

  // Top bar and events
  let html = `
    <div class="topbar">
      <b>Round ${s.round} of ${s.rounds}</b>
      <span>Failure tokens left: ${s.failureTokensLeft}</span>
      <span class="reminder">Don't say or hint the value of any card you are playing or holding.</span>
    </div>
    ${s.seated ? '' : '<p class="center muted">You are watching this game.</p>'}
    <div class="events">${eventCardHtml(s.currentEvent, false)}${eventCardHtml(s.nextEvent, true)}</div>`;

  const phaseText = {
    beforeRound: 'Before the round — click Ready when your team is set.',
    choosing: 'Choose a card and lock it in.',
    afterReveal: 'After reveal — click Ready to score the round.',
  }[s.phase];
  html += `<div class="phase">${phaseText}</div>`;

  // Players around the table
  html += `<div class="players">${s.players.map((p) => playerHtml(p)).join('')}</div>`;

  // Result after the reveal
  if (s.phase === 'afterReveal') {
    html += `<div class="panel result">
      <div>Total: ${esc(s.result.explanation)}</div>
      <div class="${s.result.success ? 'success' : 'miss'}">${s.result.success ? 'Success' : 'Miss'}</div>
    </div>`;
  }

  // Ready / Reinforce prompts
  html += actionHtml(me);

  // Special-card pool
  html += `<div class="panel"><h3>Special cards</h3>
    ${s.specialUsedThisRound ? '<p class="muted">A special card was already used this round.</p>' : ''}
    <div class="specials">${s.specialPool.map((c) => specialHtml(c)).join('') || '<span class="muted">The pool is empty.</span>'}</div>
    ${specialPanelHtml()}
  </div>`;

  // Your hand
  if (s.seated) html += handHtml();

  // Log
  html += `<div class="panel"><h3>Log</h3><div class="log" id="log">${s.log.map((l) => `<div>${esc(l)}</div>`).join('')}</div></div>`;

  app.innerHTML = html;
  const log = document.getElementById('log');
  log.scrollTop = log.scrollHeight;
}

function playerHtml(p) {
  const s = state;
  let status;
  if (!p.connected) status = '<span class="status disconnected">Disconnected</span>';
  else if (s.phase === 'choosing') status = `<span class="status">${p.lockedIn ? 'Locked in' : 'Choosing'}</span>`;
  else status = `<span class="status">${p.ready ? 'Ready' : ''}</span>`;

  let cards = '';
  if (s.phase === 'afterReveal') {
    cards = s.played
      .map((c, i) => ({ c, i }))
      .filter(({ c }) => c.playerId === p.id)
      .map(({ c, i }) => `<span class="card mini ${specialOpts.picked && specialOpts.picked.includes(i) ? 'picked' : ''}">${c.value}</span>`)
      .join(' ');
  } else if (p.shownValue !== null) {
    cards = `<div class="muted">Shown:</div><span class="card mini">${p.shownValue}</span>`;
  }
  return `<div class="player ${p.id === s.myId ? 'me' : ''}">
      <div><b>${esc(p.nickname)}</b></div>
      <div class="muted">${p.cardsLeft} cards left</div>
      ${status}
      <div>${cards}</div>
    </div>`;
}

function actionHtml(me) {
  const s = state;
  if (!me) return '';
  if (s.pendingReinforce) {
    if (s.pendingReinforce === s.myId) {
      return `<div class="panel center"><b>Reinforce:</b> pick a card from your hand below to add to this round's total, or skip.
        <div class="row" style="justify-content:center;margin-top:8px">
          <button data-action="reinforceAdd" ${reinforceCard === null ? 'disabled' : ''}>Add card</button>
          <button class="secondary" data-action="reinforceSkip">Don't add</button>
        </div></div>`;
    }
    return `<div class="panel center muted">Waiting for ${esc(playerName(s.pendingReinforce))} to choose a Reinforce card.</div>`;
  }
  if (s.phase === 'beforeRound' || s.phase === 'afterReveal') {
    const readyCount = s.players.filter((p) => p.ready).length;
    return `<div class="panel center">
      <button data-action="ready" ${me.ready ? 'disabled' : ''}>${me.ready ? 'Ready ✓' : 'Ready'}</button>
      <div class="muted">${readyCount} of ${s.players.length} ready</div>
    </div>`;
  }
  return '';
}

function isUsable(card) {
  const s = state;
  if (!s.seated || s.specialUsedThisRound || s.pendingReinforce) return false;
  if (card.window !== s.phase) return false;
  if (card.id === 'announce' && s.myLockedIndex === null) return false;
  return true;
}

function specialHtml(card) {
  const usable = isUsable(card);
  return `<div class="special ${usable ? 'usable' : ''} ${selectedSpecial === card.uid ? 'selected' : ''}"
      ${usable ? `data-action="pickSpecial" data-uid="${card.uid}"` : ''}>
      <b>${esc(card.name)}</b><div><i>${WINDOW_LABELS[card.window]}</i></div><div>${esc(card.effect)}</div>
    </div>`;
}

// Choices needed before "Use special card" can be clicked.
function specialPanelHtml() {
  const s = state;
  const card = s.specialPool.find((c) => c.uid === selectedSpecial);
  if (!card || !isUsable(card)) return '';
  let choices = '';
  let complete = false;

  if (card.id === 'redraw' || card.id === 'widen' || card.id === 'announce') {
    complete = true;
  } else if (card.id === 'callout' || card.id === 'reinforce') {
    const candidates = s.players.filter((p) => (card.id === 'callout' ? p.lockedIn : p.cardsLeft > 0));
    choices = `<div>Choose a player:</div><div class="row">${candidates
      .map((p) => `<button class="small ${specialOpts.targetId === p.id ? '' : 'secondary'}" data-action="optTarget" data-id="${p.id}">${esc(p.nickname)}</button>`)
      .join('') || '<span class="muted">No player can be chosen.</span>'}</div>`;
    complete = !!specialOpts.targetId;
  } else if (card.id === 'multiply' || card.id === 'shift') {
    const need = card.id === 'multiply' ? 2 : 1;
    const picked = specialOpts.picked || [];
    choices = `<div>Choose ${need === 2 ? 'two revealed cards' : 'one revealed card'}:</div><div class="row">${s.played
      .map((c, i) => `<button class="small ${picked.includes(i) ? '' : 'secondary'}" data-action="optCard" data-index="${i}" data-need="${need}">${esc(c.nickname)}: ${c.value}</button>`)
      .join('')}</div>`;
    if (card.id === 'shift') {
      choices += `<div class="row" style="margin-top:6px">
        <button class="small ${specialOpts.delta === 2 ? '' : 'secondary'}" data-action="optDelta" data-delta="2">+2</button>
        <button class="small ${specialOpts.delta === -2 ? '' : 'secondary'}" data-action="optDelta" data-delta="-2">−2</button></div>`;
      complete = picked.length === 1 && !!specialOpts.delta;
    } else {
      complete = picked.length === 2;
    }
  }

  return `<div class="panel" style="background:#f5f3ff">
      <div><b>${esc(card.name)}</b>: ${esc(card.effect)}</div>
      ${choices}
      <div class="row" style="margin-top:8px">
        <button data-action="useSpecial" ${complete ? '' : 'disabled'}>Use special card</button>
        <button class="secondary" data-action="cancelSpecial">Cancel</button>
      </div>
    </div>`;
}

function handHtml() {
  const s = state;
  const choosing = s.phase === 'choosing';
  const reinforcing = s.pendingReinforce === s.myId;
  const canPick = (choosing && !s.myFrozen) || reinforcing;
  const cards = s.myHand
    .map((v, i) => {
      const cls = ['card'];
      if (canPick) cls.push('clickable');
      if (choosing && i === s.myLockedIndex) cls.push('locked');
      if ((choosing && i === selectedCard) || (reinforcing && i === reinforceCard)) cls.push('selected');
      return `<span class="${cls.join(' ')}" ${canPick ? `data-action="pickCard" data-index="${i}"` : ''}>${v}</span>`;
    })
    .join('');

  let note = '';
  let button = '';
  if (choosing) {
    if (s.myFrozen) note = 'Your card was shown to everyone, so it can no longer be changed.';
    else if (s.myLockedIndex !== null) note = 'Locked in (green). You can change your pick until everyone has locked in.';
    else note = 'Click a card, then click Lock in.';
    const canLock = !s.myFrozen && selectedCard !== null && selectedCard !== s.myLockedIndex;
    button = `<button data-action="lockIn" ${canLock ? '' : 'disabled'}>Lock in</button>`;
  }
  return `<div class="panel center"><h3>Your hand</h3>
      <div class="hand">${cards || '<span class="muted">No cards left.</span>'}</div>
      ${note ? `<div class="muted">${note}</div>` : ''}
      ${button}
    </div>`;
}

function renderEnd() {
  const s = state;
  screen = 'end';
  const isHost = s.hostId === s.myId;
  const rows = s.roundHistory
    .map((h) => {
      const target = h.event.exact ? `${h.event.target} EXACT` : `${h.event.target} ±${h.event.tolerance}`;
      return `<li>Round ${h.round} — ${esc(h.event.name)} (${target}): ${esc(h.explanation)} — <b style="color:${h.success ? '#047857' : '#b91c1c'}">${h.success ? 'Hit' : 'Missed'}</b></li>`;
    })
    .join('');
  const hits = s.roundHistory.filter((h) => h.success).length;
  const misses = s.roundHistory.length - hits;
  app.innerHTML = `
    <div class="panel">
      <div class="end-title ${s.outcome}">${s.outcome === 'win' ? 'Win!' : 'Loss'}</div>
      <p class="center">Rounds hit: ${hits} · Rounds missed: ${misses}</p>
      <ul>${rows}</ul>
      <div class="center">${isHost ? '<button data-action="rematch">Play again</button>' : '<span class="muted">Waiting for the host to start a new game.</span>'}</div>
    </div>`;
}

// ---------- Clicks ----------

const actions = {
  create() {
    socket.emit('createRoom', { playerId }, ({ code }) => {
      location.href = `/room/${code}`;
    });
  },
  joinCode() {
    const code = document.getElementById('join-code').value.trim().toUpperCase();
    if (code) location.href = `/room/${code}`;
  },
  join() {
    socket.emit('join', { nickname: document.getElementById('nickname').value });
  },
  copyLink() {
    const input = document.getElementById('invite');
    if (navigator.clipboard && window.isSecureContext) {
      navigator.clipboard.writeText(input.value);
    } else {
      input.select();
      document.execCommand('copy');
    }
    showError('Invite link copied.');
  },
  saveSettings() {
    const num = (id) => Number(document.getElementById(id).value);
    const playerCounts = {};
    for (const n of ['3', '4', '5', '6']) {
      playerCounts[n] = { rounds: num(`rounds-${n}`), failureTokens: num(`tokens-${n}`), specialPoolSize: num(`pool-${n}`) };
    }
    const baseHand = document.getElementById('hand').value.split(',').filter((v) => v.trim() !== '').map((v) => Number(v.trim()));
    socket.emit('updateSettings', { settings: { baseHand, threePlayerExtraCard: num('extra'), playerCounts } });
    document.activeElement.blur();
  },
  start() {
    socket.emit('start');
  },
  rematch() {
    socket.emit('rematch');
  },
  ready() {
    socket.emit('ready');
  },
  pickCard(d) {
    const i = Number(d.index);
    if (state.pendingReinforce === state.myId) reinforceCard = i;
    else selectedCard = i;
    render();
  },
  lockIn() {
    socket.emit('lockIn', { cardIndex: selectedCard });
    selectedCard = null;
  },
  pickSpecial(d) {
    selectedSpecial = selectedSpecial === d.uid ? null : d.uid;
    specialOpts = {};
    render();
  },
  optTarget(d) {
    specialOpts.targetId = d.id;
    render();
  },
  optCard(d) {
    const i = Number(d.index);
    const need = Number(d.need);
    let picked = specialOpts.picked || [];
    if (picked.includes(i)) picked = picked.filter((x) => x !== i);
    else picked = need === 1 ? [i] : [...picked, i].slice(-need);
    specialOpts.picked = picked;
    render();
  },
  optDelta(d) {
    specialOpts.delta = Number(d.delta);
    render();
  },
  cancelSpecial() {
    selectedSpecial = null;
    specialOpts = {};
    render();
  },
  useSpecial() {
    const card = state.specialPool.find((c) => c.uid === selectedSpecial);
    if (!card) return;
    const options = {};
    if (specialOpts.targetId) options.targetId = specialOpts.targetId;
    if (card.id === 'multiply') options.indexes = specialOpts.picked;
    if (card.id === 'shift') {
      options.index = specialOpts.picked[0];
      options.delta = specialOpts.delta;
    }
    socket.emit('useSpecial', { uid: card.uid, options });
    selectedSpecial = null;
    specialOpts = {};
  },
  reinforceAdd() {
    socket.emit('reinforcePick', { cardIndex: reinforceCard });
    reinforceCard = null;
  },
  reinforceSkip() {
    socket.emit('reinforcePick', { cardIndex: null });
    reinforceCard = null;
  },
};

app.addEventListener('click', (e) => {
  const el = e.target.closest('[data-action]');
  if (el && !el.disabled && actions[el.dataset.action]) actions[el.dataset.action](el.dataset);
});

// Enter key submits the home code / nickname fields.
app.addEventListener('keydown', (e) => {
  if (e.key !== 'Enter') return;
  if (e.target.id === 'join-code') actions.joinCode();
  if (e.target.id === 'nickname') actions.join();
});
