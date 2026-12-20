// Subway Rush: World Tour multiplayer server (authoritative). Node >= 18.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes, randomInt } from 'node:crypto';
import { WebSocketServer } from 'ws';
import { RULES, speedAt, makeTrack } from '../shared/track.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT) || 3000;
const ORIGINS = (process.env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean);
const SERVE_CLIENT = process.env.SERVE_CLIENT !== 'false';
const LENGTH = Number(process.env.RACE_LENGTH) || RULES.length;
const MAX_PLAYERS = 8, TICK = 30, SNAP_EVERY = 2, RECONNECT_MS = 30000;
const COLORS = ['#ff7a1a', '#1fb5a6', '#8e5bd6', '#e8253b', '#4aa8ff', '#ffd23f', '#3ddc97', '#ff3da6'];
const CITY_IDS = ['isb', 'lon', 'ank', 'ryd', 'dxb', 'par', 'tyo'];
const CHARS = ['rex', 'mia', 'kai'];
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.glb': 'model/gltf-binary', '.ico': 'image/x-icon' };

// ---------- static client (optional) ----------
const httpServer = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/health') { res.end('ok'); return; }
  if (!SERVE_CLIENT) { res.writeHead(404); res.end('Not found'); return; }
  let p;
  try { p = decodeURIComponent(url.pathname); } catch { res.writeHead(400); res.end(); return; }
  if (p.endsWith('/')) p += 'index.html';
  const file = path.join(ROOT, p);
  const rel = path.relative(ROOT, file).split(path.sep);
  if (rel[0] === '..' || rel[0] === 'server' || rel.some((s) => s.startsWith('.') || s === 'node_modules')) { res.writeHead(404); res.end('Not found'); return; }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); res.end('Not found'); return; }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(data);
  });
});

// ---------- rooms ----------
const rooms = new Map();
const send = (ws, o) => { if (ws && ws.readyState === 1) ws.send(JSON.stringify(o)); };
const cleanName = (n) => String(n ?? '').replace(/[^\p{L}\p{N} _.-]/gu, '').trim().slice(0, 16) || 'Runner';
const newCode = () => { for (;;) { let c = ''; for (let i = 0; i < 5; i++) c += 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'[randomInt(32)]; if (!rooms.has(c)) return c; } };
const connected = (room) => [...room.players.values()].filter((p) => p.connected);

function createRoom(isPublic) {
  const room = { code: newCode(), players: new Map(), host: null, state: 'lobby', city: 'isb', public: isPublic, seed: 0, track: null, t0: 0, tick: 0, timer: null, timers: [], finished: [], touched: Date.now(), autoAt: 0 };
  rooms.set(room.code, room);
  return room;
}
function addPlayer(room, ws, name, ch) {
  const used = new Set([...room.players.values()].map((p) => p.color));
  const p = {
    id: randomBytes(3).toString('hex'), token: randomBytes(16).toString('hex'), ws, connected: true, name: cleanName(name),
    char: CHARS.includes(ch) ? ch : 'rex', color: COLORS.find((c) => !used.has(c)) || COLORS[0], ready: false, dc: null,
    bucket: 40, inBucket: 15, lastRefill: Date.now(),
  };
  room.players.set(p.id, p);
  if (!room.host) room.host = p.id;
  ws.ctx = { room, id: p.id };
  return p;
}
function lobbyInfo(room) {
  return {
    code: room.code, state: room.state, city: room.city, host: room.host, auto: room.autoAt ? Math.max(0, Math.ceil((room.autoAt - Date.now()) / 1000)) : 0,
    players: [...room.players.values()].map((p) => ({ id: p.id, name: p.name, color: p.color, char: p.char, ready: p.ready, connected: p.connected })),
  };
}
const broadcast = (room, o) => { for (const p of room.players.values()) send(p.ws, o); };
const pushLobby = (room) => broadcast(room, { t: 'lobby', room: lobbyInfo(room) });

function removePlayer(room, id) {
  room.players.delete(id);
  if (room.host === id) room.host = [...room.players.values()].find((p) => p.connected)?.id || null;
  if (!room.players.size || !connected(room).length && room.state === 'lobby') return destroyRoom(room);
  if (room.state === 'lobby') pushLobby(room);
}
function destroyRoom(room) {
  clearInterval(room.timer); room.timers.forEach(clearTimeout); rooms.delete(room.code);
}
function resetSim(p) {
  Object.assign(p, { z: 0, lane: 1, y: 0, vy: 0, grounded: true, roll: 0, stumble: 0, stun: 0, imm: 0, run: 0, coins: 0, penalty: 0, fin: false, finT: 0, dnf: false, coinSet: new Set(), speed: RULES.startSpeed });
}

// ---------- match flow ----------
function startCountdown(room) {
  if (room.state !== 'lobby') return;
  clearTimeout(room.autoTimer); room.autoAt = 0;
  room.state = 'countdown';
  room.seed = randomInt(1, 2 ** 30);
  room.track = makeTrack(room.seed, LENGTH);
  room.finished = [];
  for (const p of room.players.values()) resetSim(p);
  const info = { seed: room.seed, length: LENGTH, city: room.city };
  broadcast(room, { t: 'count', n: 3, ...info });
  pushLobby(room);
  room.timers = [
    setTimeout(() => broadcast(room, { t: 'count', n: 2 }), 1000),
    setTimeout(() => broadcast(room, { t: 'count', n: 1 }), 2000),
    setTimeout(() => goRace(room), 3000),
  ];
}
function goRace(room) {
  room.state = 'running'; room.t0 = Date.now(); room.tick = 0;
  broadcast(room, { t: 'go' });
  pushLobby(room);
  room.timer = setInterval(() => step(room), 1000 / TICK);
}
function endMatch(room) {
  clearInterval(room.timer); room.state = 'results';
  const rows = ranking(room).map((p, i) => ({ id: p.id, name: p.name, color: p.color, rank: i + 1, finished: p.fin, time: p.fin ? +p.finT.toFixed(2) : null, dist: Math.floor(Math.min(p.z, LENGTH)), score: score(p), coins: p.coins }));
  broadcast(room, { t: 'results', rows });
  for (const p of room.players.values()) p.ready = false;
}
const score = (p) => Math.max(0, Math.floor(Math.min(p.z, LENGTH)) + p.coins * 10 - p.penalty);
function ranking(room) {
  return [...room.players.values()].sort((a, b) => (b.fin - a.fin) || (a.fin && b.fin ? a.finT - b.finT : b.z - a.z));
}

// ---------- authoritative simulation ----------
function step(room) {
  const dt = 1 / TICK, now = (Date.now() - room.t0) / 1000;
  room.tick++;
  for (const p of room.players.values()) {
    if (p.fin || p.dnf) continue;
    if (!p.connected && Date.now() - p.dc > RECONNECT_MS) { p.dnf = true; continue; }
    p.imm = Math.max(0, p.imm - dt); p.stumble = Math.max(0, p.stumble - dt); p.roll = Math.max(0, p.roll - dt);
    if (p.stun > 0) { p.stun -= dt; if (p.stun <= 0) { p.imm = RULES.graceTime; p.stumble = 0; } continue; }
    p.run += dt; p.speed = speedAt(p.run); p.z += p.speed * dt;
    if (!p.grounded) { p.vy -= RULES.gravity * dt; p.y += p.vy * dt; if (p.y <= 0) { p.y = 0; p.vy = 0; p.grounded = true; } }
    // coins
    for (const c of room.track.coins) {
      if (c.lane !== p.lane || p.coinSet.has(c.id) || Math.abs(c.z - p.z) > 1) continue;
      if (Math.abs(c.y - (p.y + 0.9)) < 1.4) { p.coinSet.add(c.id); p.coins++; send(p.ws, { t: 'ev', k: 'coin' }); }
    }
    // obstacles
    const h = p.roll > 0 ? 0.9 : 1.7;
    for (const o of room.track.obs) {
      if (o.lane !== p.lane || p.z + 0.4 < o.z0 || p.z - 0.4 > o.z1) continue;
      const hit = o.type === 'low' ? p.y < 1.0 : o.type === 'high' ? p.y + h > 1.35 : p.y < RULES.trainH - 0.2;
      if (!hit || p.imm > 0) continue;
      if (o.type === 'train' || p.stumble > 0) {
        p.stun = RULES.stunTime; p.stumble = 0; p.penalty += 25; p.roll = 0;
        if (o.type === 'train') p.z = Math.max(0, o.z0 - 6);
        p.run = Math.max(0, p.run * 0.6);
        send(p.ws, { t: 'ev', k: 'crash' });
      } else {
        p.stumble = RULES.stumbleTime; p.imm = 0.6; p.penalty += 10;
        send(p.ws, { t: 'ev', k: 'hit' });
      }
      break;
    }
    if (p.z >= room.track.length) { p.fin = true; p.finT = now; room.finished.push(p.id); send(p.ws, { t: 'ev', k: 'finish' }); }
  }
  const all = [...room.players.values()];
  const live = all.filter((p) => !p.fin && !p.dnf);
  const firstFin = room.finished.length ? room.players.get(room.finished[0]).finT : null;
  if (!live.length || (firstFin !== null && now - firstFin > 25) || now > 300) return endMatch(room);
  if (room.tick % SNAP_EVERY === 0) {
    const order = ranking(room).map((p) => p.id);
    const snap = { t: 'snap', n: room.tick, p: all.map((p) => ({ id: p.id, z: +p.z.toFixed(1), lane: p.lane, y: +p.y.toFixed(2), r: p.roll > 0 ? 1 : 0, st: p.stun > 0 ? 2 : p.stumble > 0 ? 1 : 0, sc: score(p), c: p.coins, f: p.fin ? 1 : 0, v: +p.speed.toFixed(1), k: order.indexOf(p.id) + 1, on: p.connected ? 1 : 0 })) };
    broadcast(room, snap);
  }
}
function applyInput(p, k) {
  if (p.stun > 0 || p.fin) return;
  if (k === 'L') p.lane = Math.max(0, p.lane - 1);
  else if (k === 'R') p.lane = Math.min(2, p.lane + 1);
  else if (k === 'J' && p.grounded) { p.vy = RULES.jumpV; p.grounded = false; p.roll = 0; }
  else if (k === 'D') { if (!p.grounded) p.vy = -28; p.roll = RULES.rollDur; }
}

// ---------- sockets ----------
const wss = new WebSocketServer({
  server: httpServer, maxPayload: 1024,
  verifyClient: (info) => !ORIGINS.length || !info.origin || ORIGINS.includes(info.origin) || /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(info.origin),
});
function attach(ws, room, p) { p.ws = ws; p.connected = true; p.dc = null; ws.ctx = { room, id: p.id }; }

wss.on('connection', (ws) => {
  ws.alive = true; ws.ctx = null; ws.strikes = 0;
  ws.on('pong', () => (ws.alive = true));
  send(ws, { t: 'hello', v: 1 });
  ws.on('message', (raw) => {
    let m;
    try { m = JSON.parse(raw.toString()); } catch { return; }
    if (!m || typeof m.t !== 'string') return;
    const ctx = ws.ctx, p = ctx && ctx.room.players.get(ctx.id);
    // rate limit: general bucket + tighter bucket for gameplay inputs
    const now = Date.now();
    if (p) { const dt = (now - p.lastRefill) / 1000; p.lastRefill = now; p.bucket = Math.min(40, p.bucket + dt * 40); p.inBucket = Math.min(15, p.inBucket + dt * 15); }
    else { ws.b = Math.min(10, (ws.b ?? 10) + ((now - (ws.lb || now)) / 1000) * 2); ws.lb = now; }
    const tokens = p ? 'bucket' : null;
    if (p ? p.bucket < 1 : ws.b < 1) { if (++ws.strikes > 200) ws.close(1008, 'rate limit'); return; }
    if (p) p.bucket--; else ws.b--;
    handle(ws, m, p);
  });
  ws.on('close', () => {
    const c = ws.ctx; if (!c) return;
    const p = c.room.players.get(c.id);
    if (!p || p.ws !== ws) return;
    p.connected = false; p.dc = Date.now(); p.ready = false;
    if (c.room.state === 'lobby') {
      p.timer = setTimeout(() => { if (!p.connected) removePlayer(c.room, p.id); }, RECONNECT_MS);
      if (c.room.host === p.id) c.room.host = connected(c.room).find((q) => q.id !== p.id)?.id || p.id;
      pushLobby(c.room);
    }
  });
});

function handle(ws, m, p) {
  const room = ws.ctx?.room;
  switch (m.t) {
    case 'ping': return send(ws, { t: 'pong', c: Number(m.c) || 0 });
    case 'create': case 'join': case 'quick': {
      if (p) return send(ws, { t: 'err', msg: 'Already in a room.' });
      let r;
      if (m.t === 'create') r = createRoom(false);
      else if (m.t === 'quick') r = [...rooms.values()].find((x) => x.public && x.state === 'lobby' && x.players.size < MAX_PLAYERS) || createRoom(true);
      else {
        r = rooms.get(String(m.code || '').toUpperCase().trim());
        if (!r) return send(ws, { t: 'err', msg: 'Room not found. Check the code.' });
        if (r.state !== 'lobby') return send(ws, { t: 'err', msg: 'That race has already started.' });
        if (r.players.size >= MAX_PLAYERS) return send(ws, { t: 'err', msg: 'Room is full (8 players).' });
      }
      const np = addPlayer(r, ws, m.name, m.char);
      r.touched = Date.now();
      send(ws, { t: 'joined', code: r.code, id: np.id, token: np.token });
      if (r.public && r.players.size >= 2 && !r.autoAt) { r.autoAt = Date.now() + 10000; r.autoTimer = setTimeout(() => startCountdown(r), 10000); }
      return pushLobby(r);
    }
    case 'resume': {
      const r = rooms.get(String(m.code || '').toUpperCase());
      const rp = r && [...r.players.values()].find((x) => x.token === m.token);
      if (!rp) return send(ws, { t: 'err', msg: 'Session expired.', fatal: true });
      clearTimeout(rp.timer);
      attach(ws, r, rp);
      send(ws, { t: 'joined', code: r.code, id: rp.id, token: rp.token, resumed: true });
      pushLobby(r);
      if (r.state === 'running' || r.state === 'countdown') { send(ws, { t: 'count', n: 0, seed: r.seed, length: LENGTH, city: r.city, resumed: true }); if (r.state === 'running') send(ws, { t: 'go', resumed: true }); }
      return;
    }
  }
  if (!p) return;
  room.touched = Date.now();
  switch (m.t) {
    case 'in':
      if (room.state !== 'running' || p.inBucket < 1) return;
      p.inBucket--;
      if (m.k === 'L' || m.k === 'R' || m.k === 'J' || m.k === 'D') applyInput(p, m.k);
      return;
    case 'ready': if (room.state === 'lobby') { p.ready = !!m.v; pushLobby(room); } return;
    case 'city': if (room.state === 'lobby' && room.host === p.id && CITY_IDS.includes(m.id)) { room.city = m.id; pushLobby(room); } return;
    case 'start': {
      if (room.state !== 'lobby' || room.host !== p.id) return send(ws, { t: 'err', msg: 'Only the host can start.' });
      const cs = connected(room);
      if (cs.length < 2) return send(ws, { t: 'err', msg: 'Need at least 2 players to start.' });
      if (cs.some((q) => q.id !== room.host && !q.ready)) return send(ws, { t: 'err', msg: 'Waiting for everyone to be ready.' });
      return startCountdown(room);
    }
    case 'rematch':
      if (room.state === 'results' && room.host === p.id) { room.state = 'lobby'; room.finished = []; pushLobby(room); }
      else if (room.state === 'results') send(ws, { t: 'err', msg: 'Waiting for the host to open the lobby.' });
      return;
    case 'leave': {
      ws.ctx = null; removePlayer(room, p.id);
      if (room.state !== 'lobby' && room.players.size) { p.dnf = true; room.players.set(p.id, p); p.connected = false; p.dc = 0; }
      return;
    }
  }
}

setInterval(() => {
  for (const ws of wss.clients) { if (!ws.alive) { ws.terminate(); continue; } ws.alive = false; ws.ping(); }
  for (const room of rooms.values()) {
    const idle = Date.now() - room.touched;
    if ((!connected(room).length && idle > 120000) || idle > 900000) destroyRoom(room);
  }
}, 20000);

httpServer.listen(PORT, () => {
  console.log(`Subway Rush server listening on :${PORT} (client ${SERVE_CLIENT ? 'served' : 'not served'})`);
});
export { rooms };
