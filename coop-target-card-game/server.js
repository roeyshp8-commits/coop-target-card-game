// Server: serves the browser files and runs every game in memory.

const express = require('express');
const http = require('http');
const path = require('path');
const { Server } = require('socket.io');
const game = require('./game');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

const PUBLIC_DIR = path.join(__dirname, 'public');
app.use(express.static(PUBLIC_DIR));
app.get('/room/:code', (req, res) => res.sendFile(path.join(PUBLIC_DIR, 'index.html')));

// code -> room. Each room also tracks which sockets are watching it.
const rooms = new Map();
const EMPTY_ROOM_TTL_MS = 30 * 60 * 1000;

function makeCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code;
  do {
    code = Array.from({ length: 5 }, () => chars[Math.floor(Math.random() * chars.length)]).join('');
  } while (rooms.has(code));
  return code;
}

// Send each browser its own view of the room (only its own hand).
function broadcast(room) {
  for (const [socketId, playerId] of room.viewers) {
    io.to(socketId).emit('state', game.viewFor(room, playerId));
  }
}

function isConnected(room, playerId) {
  for (const id of room.viewers.values()) if (id === playerId) return true;
  return false;
}

// If the host is gone, the next player to have joined becomes host.
function ensureHost(room) {
  const host = room.players.find((p) => p.id === room.hostId);
  if (host && host.connected) return;
  const next = room.players.find((p) => p.connected);
  if (next) room.hostId = next.id;
}

function requireHost(room, playerId) {
  if (room.hostId !== playerId) throw new Error('Only the host can do that.');
}

io.on('connection', (socket) => {
  // Which room and player this socket belongs to.
  let room = null;
  let playerId = null;

  // Runs an action, reports errors to this browser, then updates everyone.
  const act = (fn) => (data = {}) => {
    if (!room || !rooms.has(room.code)) return socket.emit('errorMsg', 'Room not found.');
    try {
      fn(data);
    } catch (err) {
      socket.emit('errorMsg', err.message);
    }
    broadcast(room);
  };

  socket.on('createRoom', (data, reply) => {
    const code = makeCode();
    const r = game.createRoom(code, String(data && data.playerId));
    r.viewers = new Map();
    r.emptySince = Date.now();
    rooms.set(code, r);
    if (typeof reply === 'function') reply({ code });
  });

  // A browser opened /room/CODE. Seated players get their seat back.
  socket.on('hello', (data = {}) => {
    const r = rooms.get(String(data.code || '').toUpperCase());
    if (!r) return socket.emit('notFound');
    room = r;
    playerId = String(data.playerId || '');
    room.viewers.set(socket.id, playerId);
    room.emptySince = null;
    const p = room.players.find((x) => x.id === playerId);
    if (p) {
      p.connected = true;
      ensureHost(room);
    }
    broadcast(room);
  });

  socket.on('join', act((data) => {
    game.addPlayer(room, playerId, data.nickname);
    if (!room.players.some((p) => p.id === room.hostId)) room.hostId = playerId;
  }));

  socket.on('updateSettings', act((data) => {
    requireHost(room, playerId);
    game.updateSettings(room, data.settings);
  }));

  socket.on('start', act(() => {
    requireHost(room, playerId);
    if (room.phase !== 'lobby') throw new Error('The game has already started.');
    game.startGame(room);
  }));

  socket.on('rematch', act(() => {
    requireHost(room, playerId);
    if (room.phase !== 'ended') throw new Error('The game has not ended yet.');
    game.startGame(room);
  }));

  socket.on('ready', act(() => game.setReady(room, playerId)));
  socket.on('lockIn', act((data) => game.lockIn(room, playerId, data.cardIndex)));
  socket.on('useSpecial', act((data) => game.useSpecial(room, playerId, data.uid, data.options || {})));
  socket.on('reinforcePick', act((data) => game.reinforcePick(room, playerId, data.cardIndex === null ? null : data.cardIndex)));

  socket.on('disconnect', () => {
    if (!room) return;
    room.viewers.delete(socket.id);
    const p = room.players.find((x) => x.id === playerId);
    if (p && !isConnected(room, playerId)) {
      p.connected = false;
      ensureHost(room);
    }
    if (room.viewers.size === 0) room.emptySince = Date.now();
    broadcast(room);
  });
});

// Empty rooms are deleted after 30 minutes.
setInterval(() => {
  const now = Date.now();
  for (const [code, r] of rooms) {
    if (r.viewers.size === 0 && r.emptySince && now - r.emptySince > EMPTY_ROOM_TTL_MS) rooms.delete(code);
  }
}, 60 * 1000);

game.checkExactTargets();

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`Server running at http://localhost:${PORT}`));
