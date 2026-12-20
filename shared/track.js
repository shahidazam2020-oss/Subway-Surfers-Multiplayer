// Shared by the browser client and the Node server. Pure functions, no dependencies.
// Distances are metres travelled along the track (the client maps distance d to world z = -d).
export const RULES = {
  laneW: 2.4, trainH: 3.0, gravity: 42, jumpV: 13.5, rollDur: 0.7,
  startSpeed: 15, maxSpeed: 36, accel: 0.22, length: 1000,
  stumbleTime: 3.5, stunTime: 1.5, graceTime: 2,
};
export const speedAt = (runTime) => Math.min(RULES.maxSpeed, RULES.startSpeed + RULES.accel * runTime);

function rng(seed) {
  let a = seed | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Obstacles: low (jump over), high (roll under), train (change lane). Always at least one clear lane.
export function makeTrack(seed, length = RULES.length) {
  const r = rng(seed);
  const obs = [], coins = [], laneEnd = [0, 0, 0];
  let d = 50, id = 0;
  while (d < length + 80) {
    const diff = Math.min(1, d / 1500);
    const free = [0, 1, 2].filter((l) => d >= laneEnd[l] + 8);
    for (let i = free.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [free[i], free[j]] = [free[j], free[i]]; }
    const x0 = r();
    const want = Math.min(free.length, x0 < 0.4 ? 1 : x0 < 0.8 ? 2 : 3);
    let trains = 3 - free.length;
    const used = [];
    for (const lane of free.slice(0, want)) {
      const x = r();
      let type;
      if (trains < 2 && x < 0.22 + 0.15 * diff) { type = 'train'; trains++; } else type = x < 0.62 ? 'low' : 'high';
      const o = { id: id++, type, lane, z0: d - 0.15, z1: d + 0.15 };
      if (type === 'train') { o.z0 = d; o.z1 = d + 14 + Math.floor(r() * 12); laneEnd[lane] = o.z1; }
      obs.push(o); used.push(lane);
    }
    if (r() < 0.8) {
      const cand = [0, 1, 2].filter((l) => !used.includes(l) && d >= laneEnd[l] + 8);
      if (cand.length) {
        const lane = cand[Math.floor(r() * cand.length)];
        for (let i = 0; i < 7; i++) coins.push({ id: coins.length, lane, z: d + i * 2.2, y: 1.0 });
      }
    }
    d += 20 + r() * 10 - 6 * diff;
  }
  return { seed, length, obs, coins };
}
