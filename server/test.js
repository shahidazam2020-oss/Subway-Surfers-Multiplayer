// End-to-end test with real WebSocket clients against a real server process.
import { spawn } from 'node:child_process';
import WebSocket from 'ws';
import assert from 'node:assert/strict';

const PORT = 3999;
const srv = spawn('node', ['server.js'], { env: { ...process.env, PORT, RACE_LENGTH: '250' }, stdio: 'inherit' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
await sleep(700);

function client(name) {
  const c = { name, log: [], snaps: [], ws: new WebSocket(`ws://localhost:${PORT}`) };
  c.ws.on('message', (d) => { const m = JSON.parse(d); c.log.push(m); if (m.t === 'snap') c.snaps.push(m); if (m.t === 'joined') Object.assign(c, { id: m.id, token: m.token, code: m.code }); });
  c.send = (o) => c.ws.send(JSON.stringify(o));
  c.wait = async (t, ms = 5000) => { const s = Date.now(); for (;;) { const m = c.log.find((x) => x.t === t && !x._seen); if (m) { m._seen = true; return m; } if (Date.now() - s > ms) throw new Error(`${name}: timeout waiting for ${t}`); await sleep(20); } };
  return new Promise((res) => c.ws.on('open', () => res(c)));
}
const pass = (s) => console.log('PASS', s);
try {
  const A = await client('A'), B = await client('B');
  A.send({ t: 'create', name: 'Alice', char: 'rex' });
  await A.wait('joined');
  assert.match(A.code, /^[A-Z2-9]{5}$/); pass('create room -> code ' + A.code);
  B.send({ t: 'join', code: 'ZZZZZ', name: 'Bob' });
  assert.match((await B.wait('err')).msg, /not found/i); pass('bad code rejected');
  B.send({ t: 'join', code: A.code.toLowerCase(), name: 'Bob<script>', char: 'mia' });
  await B.wait('joined');
  let lobby; for (let i = 0; i < 20; i++) { lobby = A.log.filter((m) => m.t === 'lobby').pop(); if (lobby?.room.players.length === 2) break; await sleep(50); }
  assert.equal(lobby.room.players.length, 2);
  assert.equal(lobby.room.players.find((p) => p.id === B.id).name, 'Bobscript'); pass('join by code; name sanitised');
  B.send({ t: 'start' });
  assert.match((await B.wait('err')).msg, /host/i); pass('non-host cannot start');
  A.send({ t: 'start' });
  assert.match((await A.wait('err')).msg, /ready/i); pass('start blocked until ready');
  B.send({ t: 'ready', v: true }); await sleep(100);
  A.send({ t: 'start' });
  const c3 = await A.wait('count'); assert.equal(c3.n, 3); assert.ok(c3.seed);
  await A.wait('go', 5000); await B.wait('go', 5000); pass('synchronised countdown -> go');
  // cheating attempts must have no effect
  A.send({ t: 'in', k: 'X', score: 999999 }); A.send({ t: 'score', v: 999999 }); A.send({ t: 'in', k: 'L', z: 99999 });
  await sleep(700);
  const s1 = A.snaps.at(-1).p.find((p) => p.id === A.id);
  assert.ok(s1.z > 5 && s1.z < 60 && s1.sc < 200, `z=${s1.z} sc=${s1.sc}`); pass(`client-sent score/position ignored (server z=${s1.z}, score=${s1.sc})`);
  // input flood is rate limited, server stays alive
  for (let i = 0; i < 300; i++) B.send({ t: 'in', k: i % 2 ? 'L' : 'R' });
  await sleep(300); assert.ok(A.snaps.length > 5); pass('input flood survived');
  // jump is validated server-side (cannot double jump)
  A.send({ t: 'in', k: 'J' }); await sleep(80); A.send({ t: 'in', k: 'J' }); await sleep(60);
  const air = A.snaps.at(-1).p.find((p) => p.id === A.id); assert.ok(air.y < 3); pass('jump physics server-side');
  // disconnect + reconnect
  const tok = B.token, code = B.code; B.ws.terminate(); await sleep(400);
  const B2 = await client('B2'); B2.send({ t: 'resume', code, token: tok });
  const j = await B2.wait('joined'); assert.equal(j.id, B.id); assert.ok(j.resumed);
  await B2.wait('count'); await B2.wait('go'); await sleep(300); assert.ok(B2.snaps.length > 0);
  assert.ok(A.snaps.some((m) => m.p.find((p) => p.id === B.id && p.on === 0))); pass('disconnect flagged to others; token resume restores race');
  const bad = await client('bad'); bad.send({ t: 'resume', code, token: 'nope' }); assert.ok((await bad.wait('err')).fatal); pass('bad resume token rejected');
  // finish race
  const res = await A.wait('results', 120000);
  assert.equal(res.rows.length, 2); assert.deepEqual(res.rows.map((r) => r.rank), [1, 2]);
  assert.ok(res.rows.every((r) => r.score >= 0)); pass('results: ' + res.rows.map((r) => `${r.rank}.${r.name} ${r.score}pts ${r.finished ? r.time + 's' : 'DNF'}`).join(', '));
  A.send({ t: 'rematch' }); const l = await A.wait('lobby'); await sleep(100);
  assert.equal(A.log.filter((m) => m.t === 'lobby').pop().room.state, 'lobby'); pass('host rematch returns room to lobby');
  console.log('\nALL SERVER TESTS PASSED');
} catch (e) { console.error('FAIL', e); process.exitCode = 1; } finally { srv.kill(); process.exit(process.exitCode || 0); }
