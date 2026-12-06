// All game rules live in this file. The server (server.js) calls these
// functions; each one throws an Error with a readable message if the action
// is not allowed, so the player sees why.

const fs = require('fs');
const path = require('path');

const DATA_DIR = path.join(__dirname, 'data');
const MIN_PLAYERS = 3;
const MAX_PLAYERS = 6;

// Data files are read fresh each time, so editing them changes the next game
// without touching code.
function loadJson(name) {
  return JSON.parse(fs.readFileSync(path.join(DATA_DIR, name), 'utf8'));
}

function shuffle(list) {
  const a = list.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// ---------- Player-count settings ----------

function handFor(settings, playerCount) {
  const hand = settings.baseHand.slice();
  if (playerCount === 3) hand.push(settings.threePlayerExtraCard);
  return hand.sort((a, b) => a - b);
}

function settingsFor(settings, playerCount) {
  const row = settings.playerCounts[String(playerCount)];
  return {
    hand: handFor(settings, playerCount),
    rounds: row.rounds,
    failureTokens: row.failureTokens,
    specialPoolSize: row.specialPoolSize,
  };
}

// Ranged cards get +1 tolerance at 5-6 players. Exact cards stay exact.
function toleranceBonus(playerCount) {
  return playerCount >= 5 ? 1 : 0;
}

function describeEvent(event, playerCount, widened) {
  if (!event) return null;
  const target = event.targets[String(playerCount)];
  let tol = event.type === 'exact' ? 0 : event.tolerance + toleranceBonus(playerCount);
  if (widened) tol += 1;
  return {
    name: event.name,
    type: event.type,
    target,
    tolerance: tol,
    min: target - tol,
    max: target + tol,
    exact: tol === 0,
    widened: !!widened,
  };
}

// ---------- Startup check of exact targets ----------

// Every total that `count` players can make when each plays one card.
function reachableTotals(values, count) {
  let sums = new Set([0]);
  for (let i = 0; i < count; i++) {
    const next = new Set();
    for (const s of sums) for (const v of values) next.add(s + v);
    sums = next;
  }
  return sums;
}

function checkExactTargets() {
  const settings = loadJson('config.json');
  const events = loadJson('events.json');
  for (let n = MIN_PLAYERS; n <= MAX_PLAYERS; n++) {
    const values = [...new Set(handFor(settings, n))];
    const reachable = reachableTotals(values, n);
    for (const ev of events) {
      if (ev.type !== 'exact') continue;
      const t = ev.targets[String(n)];
      if (!reachable.has(t)) {
        console.warn(`WARNING: event "${ev.name}" has exact target ${t} at ${n} players, which is impossible to make.`);
      }
    }
  }
}

// ---------- Room setup ----------

function createRoom(code, creatorId) {
  return {
    code,
    hostId: creatorId,
    phase: 'lobby', // lobby | beforeRound | choosing | afterReveal | ended
    settings: loadJson('config.json'),
    players: [], // { id, nickname, connected, hand[], lockedIndex, frozen }
    eventDeck: [],
    currentEvent: null,
    nextEvent: null,
    specialPool: [],
    usedSpecials: [],
    round: 0,
    rounds: 0,
    failureTokensLeft: 0,
    roundHistory: [],
    log: [],
    outcome: null, // 'win' | 'loss'
    // per-round state
    ready: new Set(),
    widened: false,
    specialUsedThisRound: false,
    shown: {}, // playerId -> value shown by Announce / Call Out
    played: [], // { playerId, nickname, value, source }
    effect: null, // { type: 'multiply', a, b } or { type: 'shift', index, delta }
    pendingReinforce: null, // playerId who must pick a Reinforce card
  };
}

function addPlayer(room, id, nickname) {
  if (room.phase !== 'lobby') throw new Error('The game has already started.');
  if (room.players.some((p) => p.id === id)) return;
  if (room.players.length >= MAX_PLAYERS) throw new Error('Room is full');
  const name = String(nickname || '').trim().slice(0, 20);
  if (!name) throw new Error('Please enter a nickname.');
  room.players.push({ id, nickname: name, connected: true, hand: [], lockedIndex: null, frozen: false });
}

function validateSettings(s) {
  const isInt = (v, min, max) => Number.isInteger(v) && v >= min && v <= max;
  if (!Array.isArray(s.baseHand) || s.baseHand.length < 1 || s.baseHand.length > 30 || !s.baseHand.every((v) => isInt(v, 1, 99))) {
    throw new Error('Hand must be a list of whole numbers from 1 to 99.');
  }
  if (!isInt(s.threePlayerExtraCard, 1, 99)) throw new Error('3-player extra card must be a whole number from 1 to 99.');
  const counts = {};
  for (let n = MIN_PLAYERS; n <= MAX_PLAYERS; n++) {
    const row = s.playerCounts && s.playerCounts[String(n)];
    if (!row) throw new Error(`Missing settings for ${n} players.`);
    if (!isInt(row.rounds, 1, 20)) throw new Error('Rounds must be from 1 to 20.');
    if (!isInt(row.failureTokens, 0, 20)) throw new Error('Failure tokens must be from 0 to 20.');
    if (!isInt(row.specialPoolSize, 0, 13)) throw new Error('Special pool size must be from 0 to 13.');
    counts[String(n)] = { rounds: row.rounds, failureTokens: row.failureTokens, specialPoolSize: row.specialPoolSize };
  }
  return { baseHand: s.baseHand.slice(), threePlayerExtraCard: s.threePlayerExtraCard, playerCounts: counts };
}

function updateSettings(room, newSettings) {
  if (room.phase !== 'lobby') throw new Error('Settings can only be changed in the lobby.');
  room.settings = validateSettings(newSettings);
}

function startGame(room) {
  const n = room.players.length;
  if (n < MIN_PLAYERS) throw new Error('At least 3 players are needed.');
  if (n > MAX_PLAYERS) throw new Error('At most 6 players can play.');
  const s = settingsFor(room.settings, n);
  const events = loadJson('events.json');
  if (s.hand.length < s.rounds) throw new Error('Each hand needs at least as many cards as there are rounds.');
  if (events.length < s.rounds) throw new Error('The event deck needs at least as many cards as there are rounds.');

  const specialDeck = shuffle(
    loadJson('specials.json').flatMap((sp) =>
      Array.from({ length: sp.copies }, (_, i) => ({ uid: `${sp.id}-${i}`, id: sp.id, name: sp.name, window: sp.window, effect: sp.effect }))
    )
  );

  room.eventDeck = shuffle(events);
  room.currentEvent = room.eventDeck.pop();
  room.nextEvent = s.rounds > 1 ? room.eventDeck.pop() : null;
  room.specialPool = specialDeck.slice(0, s.specialPoolSize);
  room.usedSpecials = [];
  room.rounds = s.rounds;
  room.round = 1;
  room.failureTokensLeft = s.failureTokens;
  room.roundHistory = [];
  room.log = ['Game started.'];
  room.outcome = null;
  for (const p of room.players) p.hand = s.hand.slice();
  startRound(room);
}

function startRound(room) {
  room.phase = 'beforeRound';
  room.ready = new Set();
  room.widened = false;
  room.specialUsedThisRound = false;
  room.shown = {};
  room.played = [];
  room.effect = null;
  room.pendingReinforce = null;
  for (const p of room.players) {
    p.lockedIndex = null;
    p.frozen = false;
  }
  room.log.push(`--- Round ${room.round} of ${room.rounds}: ${room.currentEvent.name} ---`);
}

// ---------- Round actions ----------

function getPlayer(room, id) {
  const p = room.players.find((x) => x.id === id);
  if (!p) throw new Error('You are not a player in this game.');
  return p;
}

function setReady(room, playerId) {
  getPlayer(room, playerId);
  if (room.phase !== 'beforeRound' && room.phase !== 'afterReveal') throw new Error('Nothing to be ready for right now.');
  room.ready.add(playerId);
  checkAllReady(room);
}

function checkAllReady(room) {
  if (!room.players.every((p) => room.ready.has(p.id))) return;
  if (room.phase === 'beforeRound') {
    room.phase = 'choosing';
    room.ready = new Set();
  } else if (room.phase === 'afterReveal' && !room.pendingReinforce) {
    scoreRound(room);
  }
}

function lockIn(room, playerId, cardIndex) {
  const p = getPlayer(room, playerId);
  if (room.phase !== 'choosing') throw new Error('You can only lock in a card while choosing.');
  if (p.frozen) throw new Error('Your card was shown to everyone, so it can no longer be changed.');
  if (!Number.isInteger(cardIndex) || cardIndex < 0 || cardIndex >= p.hand.length) throw new Error('That card is not in your hand.');
  p.lockedIndex = cardIndex;
  if (room.players.every((x) => x.lockedIndex !== null)) reveal(room);
}

function reveal(room) {
  room.played = room.players.map((p) => ({ playerId: p.id, nickname: p.nickname, value: p.hand[p.lockedIndex], source: 'locked' }));
  // Played cards are removed from the game for good.
  for (const p of room.players) {
    p.hand.splice(p.lockedIndex, 1);
    p.lockedIndex = null;
  }
  room.phase = 'afterReveal';
  room.ready = new Set();
  room.log.push('Cards revealed: ' + room.played.map((c) => `${c.nickname} ${c.value}`).join(', '));
}

// Adds up the played cards, including any special-card effect.
function computeTotal(room) {
  let terms = room.played.map((c) => ({ text: String(c.value), value: c.value }));
  const eff = room.effect;
  if (eff && eff.type === 'shift') {
    const t = terms[eff.index];
    t.value += eff.delta;
    t.text = `(${t.text}${eff.delta > 0 ? '+' : '−'}${Math.abs(eff.delta)})`;
  }
  if (eff && eff.type === 'multiply') {
    const A = terms[eff.a];
    const B = terms[eff.b];
    const product = { text: `(${A.text} × ${B.text})`, value: A.value * B.value };
    const first = Math.min(eff.a, eff.b);
    terms = terms.flatMap((t, i) => {
      if (i === first) return [product];
      if (i === eff.a || i === eff.b) return [];
      return [t];
    });
  }
  const total = terms.reduce((sum, t) => sum + t.value, 0);
  const ev = describeEvent(room.currentEvent, room.players.length, room.widened);
  return {
    total,
    explanation: `${terms.map((t) => t.text).join(' + ')} = ${total}`,
    success: total >= ev.min && total <= ev.max,
  };
}

function scoreRound(room) {
  const result = computeTotal(room);
  const ev = describeEvent(room.currentEvent, room.players.length, room.widened);
  room.roundHistory.push({
    round: room.round,
    event: ev,
    cardsPlayed: room.played.map((c) => ({ nickname: c.nickname, value: c.value, source: c.source })),
    effects: room.effect ? [room.effect] : [],
    explanation: result.explanation,
    total: result.total,
    success: result.success,
  });
  room.log.push(`Round ${room.round}: ${result.explanation} → ${result.success ? 'Success' : 'Miss'}`);

  if (!result.success) {
    if (room.failureTokensLeft > 0) {
      room.failureTokensLeft -= 1;
    } else {
      room.phase = 'ended';
      room.outcome = 'loss';
      room.log.push('A miss with no failure tokens left. The team loses.');
      return;
    }
  }

  if (room.round >= room.rounds) {
    room.phase = 'ended';
    room.outcome = 'win';
    room.log.push('All rounds finished. The team wins!');
    return;
  }

  // Clean up: the preview event becomes current, a new preview is revealed.
  room.round += 1;
  room.currentEvent = room.nextEvent;
  room.nextEvent = room.round < room.rounds ? room.eventDeck.pop() || null : null;
  startRound(room);
}

// ---------- Special cards ----------

// `options` depends on the card:
//   callout / reinforce: { targetId }
//   multiply:            { indexes: [a, b] }   (positions in the revealed cards)
//   shift:               { index, delta: 2 | -2 }
function useSpecial(room, playerId, uid, options = {}) {
  const user = getPlayer(room, playerId);
  const card = room.specialPool.find((c) => c.uid === uid);
  if (!card) throw new Error('That special card is not in the pool.');
  if (room.phase !== card.window) throw new Error(`${card.name} cannot be used right now.`);
  if (room.specialUsedThisRound) throw new Error('A special card was already used this round.');

  let logText;
  switch (card.id) {
    case 'redraw': {
      const next = room.eventDeck.pop();
      if (!next) throw new Error('The event deck is empty.');
      const old = room.currentEvent;
      room.currentEvent = next;
      logText = `${user.nickname} used Redraw: ${old.name} was replaced by ${next.name}`;
      break;
    }
    case 'widen': {
      room.widened = true;
      logText = `${user.nickname} used Widen: this round's range grows by 1 each way`;
      break;
    }
    case 'announce': {
      if (user.lockedIndex === null) throw new Error('Lock in a card before using Announce.');
      const value = user.hand[user.lockedIndex];
      room.shown[user.id] = value;
      user.frozen = true;
      logText = `${user.nickname} used Announce: ${value}`;
      break;
    }
    case 'callout': {
      const target = room.players.find((p) => p.id === options.targetId);
      if (!target) throw new Error('Choose a player.');
      if (target.lockedIndex === null) throw new Error(`${target.nickname} has not locked in yet.`);
      const value = target.hand[target.lockedIndex];
      room.shown[target.id] = value;
      target.frozen = true;
      logText = `${user.nickname} used Call Out on ${target.nickname}: ${value}`;
      break;
    }
    case 'multiply': {
      const idx = options.indexes || [];
      const [a, b] = idx;
      const ok = (i) => Number.isInteger(i) && i >= 0 && i < room.played.length;
      if (idx.length !== 2 || !ok(a) || !ok(b) || a === b) throw new Error('Choose two different revealed cards.');
      room.effect = { type: 'multiply', a, b };
      const A = room.played[a];
      const B = room.played[b];
      logText = `${user.nickname} used Multiply on ${A.nickname}'s ${A.value} and ${B.nickname}'s ${B.value}`;
      break;
    }
    case 'shift': {
      const i = options.index;
      if (!Number.isInteger(i) || i < 0 || i >= room.played.length) throw new Error('Choose a revealed card.');
      if (options.delta !== 2 && options.delta !== -2) throw new Error('Choose +2 or −2.');
      room.effect = { type: 'shift', index: i, delta: options.delta };
      const c = room.played[i];
      logText = `${user.nickname} used Shift 2 on ${c.nickname}'s ${c.value}: ${options.delta > 0 ? '+2' : '−2'}`;
      break;
    }
    case 'reinforce': {
      const target = room.players.find((p) => p.id === options.targetId);
      if (!target) throw new Error('Choose a player.');
      if (target.hand.length === 0) throw new Error(`${target.nickname} has no cards left.`);
      room.pendingReinforce = target.id;
      logText = `${user.nickname} used Reinforce on ${target.nickname}`;
      break;
    }
    default:
      throw new Error('Unknown special card.');
  }

  room.specialPool = room.specialPool.filter((c) => c.uid !== uid);
  room.usedSpecials.push(card);
  room.specialUsedThisRound = true;
  room.log.push(logText);
}

// The player chosen by Reinforce adds a card (cardIndex) or declines (null).
function reinforcePick(room, playerId, cardIndex) {
  const p = getPlayer(room, playerId);
  if (room.phase !== 'afterReveal' || room.pendingReinforce !== p.id) throw new Error('You are not choosing a Reinforce card.');
  if (cardIndex === null) {
    room.log.push(`${p.nickname} chose not to add a card`);
  } else {
    if (!Number.isInteger(cardIndex) || cardIndex < 0 || cardIndex >= p.hand.length) throw new Error('That card is not in your hand.');
    const value = p.hand.splice(cardIndex, 1)[0];
    room.played.push({ playerId: p.id, nickname: p.nickname, value, source: 'reinforce' });
    room.log.push(`${p.nickname} added ${value} with Reinforce`);
  }
  room.pendingReinforce = null;
  checkAllReady(room);
}

// ---------- What each browser is allowed to see ----------

// Each client receives only its own hand. Other players' values are sent
// only after the reveal, or when shown by Announce / Call Out.
function viewFor(room, viewerId) {
  const me = room.players.find((p) => p.id === viewerId);
  const n = room.players.length;
  const inGame = room.phase !== 'lobby';
  const view = {
    code: room.code,
    phase: room.phase,
    hostId: room.hostId,
    myId: viewerId,
    seated: !!me,
    settings: room.settings,
    players: room.players.map((p) => ({
      id: p.id,
      nickname: p.nickname,
      connected: p.connected,
      cardsLeft: p.hand.length,
      lockedIn: p.lockedIndex !== null,
      ready: room.ready.has(p.id),
      shownValue: room.shown[p.id] === undefined ? null : room.shown[p.id],
    })),
    log: room.log,
  };
  if (!inGame) return view;

  Object.assign(view, {
    round: room.round,
    rounds: room.rounds,
    failureTokensLeft: room.failureTokensLeft,
    currentEvent: describeEvent(room.currentEvent, n, room.widened),
    nextEvent: describeEvent(room.nextEvent, n, false),
    specialPool: room.specialPool,
    specialUsedThisRound: room.specialUsedThisRound,
    myHand: me ? me.hand : [],
    myLockedIndex: me ? me.lockedIndex : null,
    myFrozen: me ? me.frozen : false,
    pendingReinforce: room.pendingReinforce,
    roundHistory: room.roundHistory,
    outcome: room.outcome,
  });
  if (room.phase === 'afterReveal') {
    view.played = room.played;
    view.effect = room.effect;
    view.result = computeTotal(room);
  }
  return view;
}

module.exports = {
  MAX_PLAYERS,
  checkExactTargets,
  createRoom,
  addPlayer,
  updateSettings,
  startGame,
  setReady,
  lockIn,
  useSpecial,
  reinforcePick,
  viewFor,
};
