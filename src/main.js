import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { Net, serverUrl } from './net.js';
import { RULES, makeTrack } from '../shared/track.js';

// =====================================================================
// CONFIG – tweak the feel of the game here
// =====================================================================
const CONFIG = {
  // Drop a rigged/animated GLB (e.g. from Meshy or Tripo) at this path to replace
  // the built-in runner. Clips whose names contain "run"/"walk", "jump" and
  // "roll"/"slide" are picked up automatically. Set to '' to always use the built-in runner.
  playerModel: '', // e.g. 'assets/player.glb' once you add a model
  playerModelHeight: 1.8,        // model is auto-scaled to this height (metres)
  playerModelRotationY: Math.PI, // most generated models face +Z; the runner runs toward -Z

  laneWidth: 2.4,
  startSpeed: 15,      // units per second
  maxSpeed: 36,
  acceleration: 0.22,  // speed gained per second
  gravity: 42,
  jumpVelocity: 13.5,  // peak ≈ 2.2 m: clears barriers, NOT trains (use the ramps)
  rollDuration: 0.7,
  movingTrainSpeed: 9,
};

// =====================================================================
// Constants & helpers
// =====================================================================
const LANE_W = CONFIG.laneWidth;
const TRAIN_H = 3.0;
const TRAIN_W = 2.1;
const RAMP_LEN = 7;
const TILE_LEN = 40;
const NUM_TILES = 6;
const SPAWN_AHEAD = 170;
const DESPAWN_BEHIND = 20;
const PLAYER_HALF_W = 0.32;
const PLAYER_HALF_D = 0.3;
const STAND_H = 1.75;
const ROLL_H = 0.9;
const TOP_SNAP = 0.45; // how far below a train roof you can be and still land on it

const laneX = (l) => (l - 1) * LANE_W;
const rand = (a, b) => a + Math.random() * (b - a);
const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const damp = (k, dt) => 1 - Math.exp(-k * dt);
function shuffle(a) {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
function weighted(weights) {
  let total = 0;
  for (const k in weights) total += weights[k];
  let r = Math.random() * total;
  for (const k in weights) {
    r -= weights[k];
    if (r <= 0 && weights[k] > 0) return k;
  }
  return 'low';
}

// =====================================================================
// Renderer, scene, camera, lights
// =====================================================================
const canvas = document.getElementById('game');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;

const SKY = 0x9fd8ff;
const scene = new THREE.Scene();
scene.background = new THREE.Color(SKY);
scene.fog = new THREE.Fog(SKY, 55, 170);

const camera = new THREE.PerspectiveCamera(62, window.innerWidth / window.innerHeight, 0.1, 400);
camera.position.set(0, 4.3, 7.8);

const hemi = new THREE.HemisphereLight(0xffffff, 0x8a7a66, 1.7);
scene.add(hemi);
const sun = new THREE.DirectionalLight(0xfff4e0, 2.3);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
Object.assign(sun.shadow.camera, { left: -16, right: 16, top: 30, bottom: -30, near: 1, far: 90 });
sun.shadow.bias = -0.0005;
scene.add(sun, sun.target);

window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

// =====================================================================
// Procedural textures & materials
// =====================================================================
function canvasTexture(w, h, draw, rx = 1, ry = 1) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  draw(c.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(rx, ry);
  t.anisotropy = 4;
  return t;
}
function stripes(colA, colB) {
  return canvasTexture(256, 64, (g, w, h) => {
    g.fillStyle = colA;
    g.fillRect(0, 0, w, h);
    g.fillStyle = colB;
    for (let x = -h; x < w + h; x += 64) {
      g.beginPath();
      g.moveTo(x, h);
      g.lineTo(x + h, 0);
      g.lineTo(x + h + 32, 0);
      g.lineTo(x + 32, h);
      g.fill();
    }
  });
}
const gravelTex = canvasTexture(256, 256, (g, w, h) => {
  g.fillStyle = '#9a8f80';
  g.fillRect(0, 0, w, h);
  for (let i = 0; i < 2500; i++) {
    const v = 110 + Math.random() * 90;
    g.fillStyle = `rgb(${v},${v - 8},${v - 20})`;
    g.fillRect(Math.random() * w, Math.random() * h, 2 + Math.random() * 3, 2 + Math.random() * 3);
  }
}, 8, 6);
const windowsTex = canvasTexture(128, 256, (g, w, h) => {
  g.fillStyle = '#ffffff';
  g.fillRect(0, 0, w, h);
  for (let y = 12; y < h - 10; y += 28) {
    for (let x = 10; x < w - 10; x += 30) {
      g.fillStyle = Math.random() < 0.3 ? '#fff1b8' : '#5d7088';
      g.fillRect(x, y, 18, 16);
    }
  }
});

const std = (o) => new THREE.MeshStandardMaterial(o);
const MAT = {
  gravel: std({ map: gravelTex, roughness: 1 }),
  bed: std({ color: 0x6b5847, roughness: 1 }),
  rail: std({ color: 0xc9ced6, metalness: 0.8, roughness: 0.3 }),
  sleeper: std({ color: 0x5a4030, roughness: 0.9 }),
  wall: std({ color: 0xb9b3a8, roughness: 0.95 }),
  wallTop: std({ color: 0x8f8a80, roughness: 0.95 }),
  buildings: [0xf2c6a0, 0xd98e73, 0xa7c4d9, 0xe8dcc0, 0xc7a6d9, 0x9fd1b5, 0xf0a1a1].map(
    (c) => std({ color: c, map: windowsTex, roughness: 0.9 })
  ),
  trains: [0x2f7de1, 0xe24b3b, 0x2bb673, 0xf2a72e, 0x8e5bd6].map((c) =>
    std({ color: c, roughness: 0.45, metalness: 0.25 })
  ),
  trainDark: std({ color: 0x1d2533, roughness: 0.7 }),
  trainWindow: std({ color: 0x9fd0ff, emissive: 0x1a3550, roughness: 0.15, metalness: 0.3 }),
  headlight: new THREE.MeshBasicMaterial({ color: 0xfff3a0 }),
  headlightHot: new THREE.MeshBasicMaterial({ color: 0xff5533 }),
  ramp: std({ color: 0x8c929c, roughness: 0.8, metalness: 0.2 }),
  post: std({ color: 0x555c66, roughness: 0.6, metalness: 0.4 }),
  stripeRW: std({ map: stripes('#ffffff', '#e8262b'), roughness: 0.6 }),
  stripeYB: std({ map: stripes('#ffd21a', '#1b1b1b'), roughness: 0.6 }),
  coin: std({ color: 0xffc61a, emissive: 0xb07000, emissiveIntensity: 0.6, metalness: 0.35, roughness: 0.3 }),
  // built-in runner
  hoodie: std({ color: 0xff7a1a, roughness: 0.8 }),
  pants: std({ color: 0x2b4c8c, roughness: 0.85 }),
  skin: std({ color: 0xf1c27d, roughness: 0.7 }),
  cap: std({ color: 0xe8253b, roughness: 0.6 }),
  shoe: std({ color: 0xffffff, roughness: 0.6 }),
};

const UNIT_BOX = new THREE.BoxGeometry(1, 1, 1);
function box(mat, sx, sy, sz, x = 0, y = 0, z = 0, shadow = true) {
  const m = new THREE.Mesh(UNIT_BOX, mat);
  m.scale.set(sx, sy, sz);
  m.position.set(x, y, z);
  m.castShadow = shadow;
  m.receiveShadow = true;
  return m;
}

// =====================================================================
// World tiles (ground, rails, walls, buildings) – recycled endlessly
// =====================================================================
const SLEEPERS_PER_LANE = 20;
const sleeperGeo = new THREE.BoxGeometry(1.9, 0.1, 0.35);
const groundGeo = new THREE.PlaneGeometry(70, TILE_LEN).rotateX(-Math.PI / 2);
const tiles = [];

function makeTile() {
  const g = new THREE.Group();
  const ground = new THREE.Mesh(groundGeo, MAT.gravel);
  ground.receiveShadow = true;
  g.add(ground);
  g.add(box(MAT.bed, LANE_W * 3 + 0.6, 0.04, TILE_LEN, 0, 0.02, 0, false));

  const sleepers = new THREE.InstancedMesh(sleeperGeo, MAT.sleeper, 3 * SLEEPERS_PER_LANE);
  const m = new THREE.Matrix4();
  let i = 0;
  for (let l = 0; l < 3; l++) {
    g.add(box(MAT.rail, 0.1, 0.14, TILE_LEN, laneX(l) - 0.72, 0.1, 0, false));
    g.add(box(MAT.rail, 0.1, 0.14, TILE_LEN, laneX(l) + 0.72, 0.1, 0, false));
    for (let k = 0; k < SLEEPERS_PER_LANE; k++) {
      m.makeTranslation(laneX(l), 0.05, -TILE_LEN / 2 + (k + 0.5) * (TILE_LEN / SLEEPERS_PER_LANE));
      sleepers.setMatrixAt(i++, m);
    }
  }
  sleepers.receiveShadow = true;
  g.add(sleepers);

  const wallX = LANE_W * 1.5 + 0.9;
  for (const s of [-1, 1]) {
    g.add(box(MAT.wall, 0.5, 1.4, TILE_LEN, s * wallX, 0.7, 0));
    g.add(box(MAT.wallTop, 0.7, 0.15, TILE_LEN, s * wallX, 1.45, 0));
  }

  g.userData.buildings = [];
  for (const s of [-1, 1]) {
    for (let k = 0; k < 4; k++) {
      const b = box(MAT.buildings[0], 1, 1, 1, 0, 0, 0, false);
      b.userData = { side: s, slot: k };
      g.add(b);
      g.userData.buildings.push(b);
    }
  }
  randomizeBuildings(g);
  scene.add(g);
  return g;
}

function randomizeBuildings(tile) {
  for (const b of tile.userData.buildings) {
    const w = rand(...CITY.b.w);
    const h = rand(...CITY.b.h);
    const d = rand(7, 9.5);
    b.material = pick(MAT.buildings);
    b.scale.set(w, h, d);
    b.position.set(b.userData.side * (6.2 + w / 2 + rand(0, 2.5)), h / 2, -TILE_LEN / 2 + b.userData.slot * 10 + 5);
  }
}

// =====================================================================
// World Tour: cities, landmarks, decorations, sky and weather
// =====================================================================
const matCache = new Map();
const MC = (c, e = 0) => {
  const k = c + '-' + e;
  if (!matCache.has(k)) matCache.set(k, std({ color: c, emissive: e, roughness: 0.8 }));
  return matCache.get(k);
};
const cyl = (m, rt, rb, h, x, y, z, seg = 8) => {
  const o = new THREE.Mesh(new THREE.CylinderGeometry(rt, rb, h, seg), m);
  o.position.set(x, y, z);
  return o;
};
const lattice = (g, m1, m2, k) => {
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    const l = box(m1, 2.2, 40 * k, 2.2, sx * 9 * k, 19 * k, sz * 9 * k);
    l.rotation.z = 0.22 * sx;
    l.rotation.x = -0.22 * sz;
    g.add(l);
  }
  g.add(box(m1, 24 * k, 2.2, 24 * k, 0, 38 * k, 0));
  g.add(cyl(m2, 2.2 * k, 6.5 * k, 34 * k, 0, 56 * k, 0, 4));
  g.add(box(m1, 10 * k, 1.6, 10 * k, 0, 73 * k, 0));
  g.add(cyl(m1, 0.3 * k, 2 * k, 26 * k, 0, 87 * k, 0, 4));
};
const LM = {
  faisal(g) {
    const w = MC(0xf1efe6);
    g.add(cyl(w, 0, 16, 26, 0, 13, 0, 8));
    for (const [sx, sz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
      g.add(cyl(w, 0.9, 1.1, 50, sx * 22, 25, sz * 22));
      g.add(cyl(MC(0xd8c27a), 0, 1.5, 5, sx * 22, 52.5, sz * 22));
    }
    const hm = [MC(0x4c7a45), MC(0x5f8a52), MC(0x3f6a40)];
    for (let i = 0; i < 9; i++) { const h = 26 + ((i * 7) % 18); g.add(cyl(hm[i % 3], 0, 34 + (i % 3) * 6, h, -130 + i * 30, h / 2 - 1, -45 + (i % 3) * 14, 7)); }
  },
  london(g) {
    const s = MC(0xcdb98c), cf = MC(0xfff6d0, 0x998855), wh = MC(0xe8f0f5);
    g.add(box(s, 7, 44, 7, 0, 22, 0)); g.add(box(s, 8.5, 12, 8.5, 0, 50, 0)); g.add(cyl(MC(0x8a7a52), 0, 6.5, 16, 0, 64, 0, 4));
    for (const [sx, sz] of [[0, 1], [0, -1], [1, 0], [-1, 0]]) g.add(box(cf, sx ? 0.3 : 5, 5, sz ? 0.3 : 5, sx * 4.4, 50, sz * 4.4, false));
    g.add(box(s, 46, 14, 11, -34, 7, 0));
    const eye = new THREE.Mesh(new THREE.TorusGeometry(26, 0.7, 6, 40), wh);
    eye.position.set(55, 32, 0); g.add(eye);
    for (let i = 0; i < 10; i++) {
      const sp = box(wh, 0.2, 52, 0.2, 55, 32, 0); sp.rotation.z = (i * Math.PI) / 10; g.add(sp);
      const a = (i * Math.PI) / 5; g.add(box(MC(0xe8f0f5, 0x335577), 2, 2, 2, 55 + Math.cos(a) * 26, 32 + Math.sin(a) * 26, 0));
    }
    for (const sx of [-1, 1]) { const l = box(wh, 1.2, 36, 1.2, 55 + sx * 5, 16, 0); l.rotation.z = -sx * 0.25; g.add(l); }
    for (const x of [-70, -92]) { g.add(box(MC(0x7a8fa8), 8, 28, 8, x, 14, 0)); g.add(cyl(MC(0x3b5a80), 0, 6, 8, x, 32, 0, 4)); }
    g.add(box(MC(0x3b78b5), 22, 3, 6, -81, 22, 0)); g.add(box(MC(0x3b78b5), 22, 2, 6, -81, 8, 0));
  },
  ankara(g) {
    const sand = MC(0xd9c8a0);
    g.add(box(sand, 70, 4, 34, 0, 2, 0)); g.add(box(sand, 56, 14, 24, 0, 11, 0));
    for (let i = 0; i < 12; i++) g.add(cyl(sand, 1, 1, 14, -24 + i * 4.4, 11, 13.5, 6));
    g.add(box(sand, 8, 34, 8, -48, 17, 0)); g.add(box(sand, 8, 28, 8, 48, 14, 0));
    g.add(cyl(MC(0xc9ccd2), 1.6, 2.4, 58, 95, 29, 0, 10)); g.add(cyl(MC(0xaeb4bd), 7, 7, 5, 95, 60, 0, 16)); g.add(cyl(MC(0xaeb4bd), 0, 3, 8, 95, 66, 0, 10));
  },
  riyadh(g) {
    const gl = MC(0x7fb3c9, 0x1b3340);
    g.add(box(gl, 10, 76, 12, -9, 38, 0)); g.add(box(gl, 10, 76, 12, 9, 38, 0)); g.add(box(gl, 28, 6, 12, 0, 78, 0));
    g.add(box(MC(0xcfd8de), 16, 2, 12, 0, 60, 0)); g.add(cyl(gl, 0.2, 0.6, 14, 0, 88, 0, 6));
    for (let i = 0; i < 7; i++) g.add(cyl(MC(0xe0b878), 0, 50, 14, -130 + i * 45, 6, -30 + (i % 2) * 40, 10));
  },
  dubai(g) {
    const gl = MC(0xbcd6e8, 0x405566);
    let y = 0;
    for (let i = 0; i < 8; i++) { const rb = 12 - i * 1.3; g.add(cyl(gl, rb - 1.2, rb, 11, 0, y + 5.5, 0, 3)); y += 11; }
    g.add(cyl(gl, 0.2, 1, 24, 0, y + 12, 0, 6));
    g.add(box(gl, 12, 50, 12, -34, 25, 0)); g.add(box(gl, 10, 64, 10, 36, 32, 0)); g.add(box(MC(0xd6e4ee, 0x334455), 9, 40, 9, 58, 20, 0));
  },
  paris(g) { lattice(g, MC(0x6f5d4b, 0x1a1208), MC(0x6f5d4b, 0x1a1208), 1); },
  tokyo(g) {
    lattice(g, MC(0xe8452c, 0x330c05), MC(0xf4f4f4), 0.95);
    const cols = [0xff3da6, 0x20f0ff, 0xffe14a, 0x9d5cff];
    for (let i = 0; i < 6; i++) g.add(box(MC(cols[i % 4], cols[i % 4]), 9, 18 + (i % 3) * 8, 1.2, -45 - i * 14, 14 + (i % 3) * 4, -10 + (i % 2) * 14));
  },
};
const CITIES = [
  { id: 'isb', name: 'Islamabad', country: 'Pakistan', unlock: 0, lmName: 'Faisal Mosque and Margalla Hills', flag: 'linear-gradient(90deg,#fff 25%,#01411c 25%)',
    sky: ['#4aa3e6', '#dff1e4'], fog: 0xdff1e4, hemi: [0xffffff, 0x6b8f5a, 1.7], sun: [0xfff4e0, 2.3], ground: 0xa9d08a, bed: 0x6b5847, wall: 0xe8e6dc,
    bld: [0xf4efe3, 0xdfead0, 0xc7dcc5, 0xeadfc4], b: { w: [6, 10], h: [6, 15] }, trains: [0x0f5a2e, 0xe9e9e1, 0x2f7de1], stripe: 0xffffff,
    decor: ['tree', 'flag', 'lamp', 'palm'], leaf: 0x3e8e45, lamp: 0xffe2a0, flagC: [0x01411c, 0xffffff], lm: 'faisal', lmX: 10,
    music: { scale: [293.7, 311.1, 370, 392, 440, 466.2, 523.3], bpm: 104, wave: 'triangle' } },
  { id: 'lon', name: 'London', country: 'United Kingdom', unlock: 400, lmName: 'Big Ben, London Eye, Tower Bridge', flag: 'linear-gradient(#c8102e 0 0) center/100% 22% no-repeat,linear-gradient(90deg,#fff 40%,#c8102e 40% 60%,#fff 60%),#012169',
    sky: ['#7b8793', '#c9cfd4'], fog: 0xc4cad0, hemi: [0xdde4ec, 0x6a665c, 1.35], sun: [0xdfe6f0, 1.2], ground: 0x9a9da4, bed: 0x53555c, wall: 0x8a4b3a,
    bld: [0xb5704f, 0x9d5a42, 0xc88a64, 0x8a9097, 0xd4c7aa], b: { w: [6, 9], h: [10, 20] }, trains: [0xd7261e, 0x2b4c8c, 0xe8e8ee], stripe: 0x2b4c8c,
    decor: ['bus', 'lamp', 'tree', 'lamp'], leaf: 0x5a8a3a, lamp: 0xffe2a0, lm: 'london', lmX: -5, fx: { n: 450, vy: 38, vx: -2, size: 0.14, color: 0xaecbe6 },
    music: { scale: [261.6, 293.7, 329.6, 392, 440], bpm: 112, wave: 'square' } },
  { id: 'ank', name: 'Ankara', country: 'Turkey', unlock: 900, lmName: 'Anitkabir and Atakule', flag: 'linear-gradient(#e30a17,#e30a17)',
    sky: ['#6aa8de', '#f1e2c8'], fog: 0xf0e3cd, hemi: [0xfff0dc, 0x8a7a66, 1.7], sun: [0xfff0d0, 2.2], ground: 0xc9b88e, bed: 0x7a6650, wall: 0xd9c9a8,
    bld: [0xe8d3a8, 0xd8b88a, 0xc4a078, 0xe9e1d0, 0xa9b4c0], b: { w: [6, 10], h: [8, 22] }, trains: [0xe30a17, 0xf4f4f4, 0x2f7de1], stripe: 0xe30a17,
    decor: ['flag', 'lamp', 'tree', 'lamp'], leaf: 0x6d9a4a, lamp: 0xffe2a0, flagC: [0xe30a17, 0xffffff], lm: 'ankara', lmX: -20,
    music: { scale: [220, 233.1, 277.2, 293.7, 329.6, 349.2], bpm: 108, wave: 'sawtooth' } },
  { id: 'ryd', name: 'Riyadh', country: 'Saudi Arabia', unlock: 1500, lmName: 'Kingdom Centre and desert dunes', flag: 'linear-gradient(#006c35,#006c35)',
    sky: ['#d98e4a', '#f6d9a0'], fog: 0xf0cf98, hemi: [0xffe0b0, 0xa8844f, 1.8], sun: [0xffc27a, 2.6], ground: 0xf0d49a, bed: 0x8a6f4a, wall: 0xcaa070,
    bld: [0xe3c28d, 0xd1a56d, 0xefd9ae, 0x9ab4c2, 0xc8b08a], b: { w: [6, 10], h: [10, 30] }, trains: [0xc8a24a, 0xf2efe6, 0x1f6f4a], stripe: 0xc8a24a,
    decor: ['palm', 'lamp', 'palm', 'palm'], lamp: 0xffd08a, lm: 'riyadh', lmX: 5, fx: { n: 350, vy: 0, vx: -9, size: 0.2, color: 0xe8c48a },
    music: { scale: [329.6, 349.2, 415.3, 440, 493.9, 523.3], bpm: 100, wave: 'triangle' } },
  { id: 'dxb', name: 'Dubai', country: 'United Arab Emirates', unlock: 2300, lmName: 'Burj Khalifa and skyline', flag: 'linear-gradient(90deg,#ce1126 25%,transparent 25%),linear-gradient(#00732f 33%,#fff 33% 66%,#000 66%)',
    sky: ['#3f8fd8', '#f3e3c4'], fog: 0xe9e0cc, hemi: [0xffffff, 0xb09a70, 1.8], sun: [0xfff0cc, 2.5], ground: 0xe3cc9c, bed: 0x7a6a50, wall: 0xbfc9d0,
    bld: [0xaec9dd, 0xd6e4ee, 0x8fb0c8, 0xe8e2d0, 0x7fa2c0], b: { w: [5, 8], h: [22, 55] }, trains: [0xe8e8ee, 0xd7261e, 0x1d2533], stripe: 0xd7261e,
    decor: ['palm', 'lamp', 'neon', 'palm'], lamp: 0xfff0cc, neon: [0x4aa8ff, 0xffffff], lm: 'dubai', lmX: 0,
    music: { scale: [220, 261.6, 293.7, 329.6, 392], bpm: 118, wave: 'sawtooth' } },
  { id: 'par', name: 'Paris', country: 'France', unlock: 3300, lmName: 'Eiffel Tower', flag: 'linear-gradient(90deg,#0055a4 33%,#fff 33% 66%,#ef4135 66%)',
    sky: ['#9db8d8', '#f2d9c4'], fog: 0xecd6c4, hemi: [0xfff0e0, 0x7a6a60, 1.6], sun: [0xffd2a0, 2.0], ground: 0xaaa69e, bed: 0x6a655c, wall: 0xcfc6b4,
    bld: [0xe9dcc2, 0xd9c9a8, 0xf1e8d4, 0xc9bda4], b: { w: [8, 12], h: [10, 15] }, trains: [0x2b4c8c, 0xf4f4f0, 0x7f8794], stripe: 0xe8e8ee,
    decor: ['tree', 'lamp', 'lamp', 'tree'], leaf: 0x7aa05a, lamp: 0xffe2a0, lm: 'paris', lmX: 0,
    music: { scale: [349.2, 392, 415.3, 466.2, 523.3, 587.3], bpm: 96, wave: 'triangle' } },
  { id: 'tyo', name: 'Tokyo', country: 'Japan', unlock: 4500, lmName: 'Tokyo Tower and neon streets', flag: 'radial-gradient(circle,#bc002d 38%,#fff 40%)',
    sky: ['#0b0f2a', '#3a1d5c'], fog: 0x2a1a4a, hemi: [0x6a70ff, 0x1a1030, 0.9], sun: [0xa8b4ff, 0.8], ground: 0x6a6a86, bed: 0x2a2a3a, wall: 0x3a3a52, stars: true, glow: 0.22, glowC: 0xff9ad0,
    bld: [0x2a2f52, 0x3a2f5c, 0x1f3a5c, 0x4a2f52], b: { w: [5, 8], h: [14, 45] }, trains: [0xf4f4f8, 0x20c9d6, 0xe8452c], stripe: 0x20f0ff,
    decor: ['neon', 'lamp', 'neon', 'neon'], leaf: 0xf5a9c8, lamp: 0xff9fd0, neon: [0xff3da6, 0x20f0ff, 0xffe14a, 0x9d5cff], lm: 'tokyo', lmX: 0,
    fx: { n: 300, vy: 2.5, vx: -2, size: 0.3, color: 0xff9fc8 },
    music: { scale: [220, 246.9, 261.6, 329.6, 349.2], bpm: 124, wave: 'square' } },
];
let CITY = CITIES[0];
const skyCanvas = document.createElement('canvas');
skyCanvas.width = 512; skyCanvas.height = 256;
const skyTex = new THREE.CanvasTexture(skyCanvas);
skyTex.colorSpace = THREE.SRGBColorSpace;
const sky = new THREE.Mesh(new THREE.SphereGeometry(300, 16, 12), new THREE.MeshBasicMaterial({ map: skyTex, side: THREE.BackSide, fog: false, depthWrite: false }));
sky.renderOrder = -1;
scene.add(sky);
function drawSky(c) {
  const g = skyCanvas.getContext('2d');
  const gr = g.createLinearGradient(0, 0, 0, 256);
  gr.addColorStop(0, c.sky[0]); gr.addColorStop(0.5, c.sky[1]); gr.addColorStop(1, c.sky[1]);
  g.fillStyle = gr; g.fillRect(0, 0, 512, 256);
  if (c.stars) { g.fillStyle = '#fff'; for (let i = 0; i < 120; i++) g.fillRect(Math.random() * 512, Math.random() * 110, 1.5, 1.5); }
  skyTex.needsUpdate = true;
}
const freeGeo = (o) => o.traverse((n) => { if (n.geometry && n.geometry !== UNIT_BOX) n.geometry.dispose(); });
let landmark = null;
function buildLandmark() {
  if (landmark) { scene.remove(landmark); freeGeo(landmark); }
  landmark = new THREE.Group();
  LM[CITY.lm](landmark);
  landmark.scale.setScalar(1.4);
  landmark.traverse((o) => { o.castShadow = false; o.receiveShadow = false; });
  scene.add(landmark);
}
function decorItem(t, c) {
  const g = new THREE.Group();
  if (t === 'palm') {
    g.add(cyl(MC(0x7a5a3a), 0.18, 0.3, 5, 0, 2.5, 0, 6));
    for (let i = 0; i < 6; i++) {
      const a = i * 1.05, l = box(MC(0x2f8f4a), 0.35, 0.08, 2.6, Math.sin(a) * 1.2, 5.1, Math.cos(a) * 1.2, false);
      l.rotation.y = a; g.add(l);
    }
  } else if (t === 'tree') {
    g.add(cyl(MC(0x6b4a2f), 0.15, 0.22, 3, 0, 1.5, 0, 6));
    const l = new THREE.Mesh(new THREE.IcosahedronGeometry(1.5, 0), MC(c.leaf)); l.position.y = 4; g.add(l);
  } else if (t === 'flag') {
    g.add(cyl(MC(0xcccccc), 0.05, 0.05, 6, 0, 3, 0, 5));
    g.add(box(MC(c.flagC[0]), 1.1, 0.7, 0.05, 0.6, 5.5, 0, false));
    g.add(box(MC(c.flagC[1]), 0.3, 0.7, 0.06, 0.2, 5.5, 0, false));
  } else if (t === 'bus') {
    const red = MC(0xd7261e), win = MC(0x1d2533);
    g.add(box(red, 1.6, 1.5, 5, 0, 1.1, 0)); g.add(box(red, 1.6, 1.2, 4.8, 0, 2.45, 0));
    g.add(box(win, 1.62, 0.5, 4.4, 0, 1.4, 0, false)); g.add(box(win, 1.62, 0.5, 4.4, 0, 2.55, 0, false));
  } else if (t === 'neon') {
    const col = pick(c.neon || [0xff3da6]);
    g.add(cyl(MC(0x222233), 0.06, 0.06, 2, 0, 1, 0, 5)); g.add(box(MC(col, col), 0.3, 3.2, 1.2, 0, 3.4, 0, false));
  } else {
    g.add(cyl(MC(0x2b2f3a), 0.07, 0.09, 4.2, 0, 2.1, 0, 6)); g.add(box(MC(c.lamp, c.lamp), 0.5, 0.25, 0.5, 0, 4.3, 0, false));
  }
  return g;
}
function buildDecor(tile) {
  if (tile.userData.decor) { tile.remove(tile.userData.decor); freeGeo(tile.userData.decor); }
  const d = new THREE.Group();
  CITY.decor.forEach((t, i) => {
    for (const s of [-1, 1]) {
      const it = decorItem(t, CITY);
      it.position.set(s * (t === 'bus' ? 5.8 : 5.4), 0, -TILE_LEN / 2 + (i + 0.5) * 10 + (s > 0 ? 3 : 0));
      d.add(it);
    }
  });
  tile.add(d);
  tile.userData.decor = d;
}
let fx = null, fxCfg = null;
function setFx(cfg) {
  if (fx) { scene.remove(fx); fx.geometry.dispose(); fx.material.dispose(); fx = null; }
  fxCfg = cfg || null;
  if (!cfg) return;
  const pos = new Float32Array(cfg.n * 3);
  for (let i = 0; i < cfg.n; i++) { pos[i * 3] = rand(-30, 30); pos[i * 3 + 1] = rand(0, 35); pos[i * 3 + 2] = rand(-60, 10); }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  fx = new THREE.Points(geo, new THREE.PointsMaterial({ color: cfg.color, size: cfg.size, transparent: true, opacity: 0.8, depthWrite: false }));
  fx.frustumCulled = false;
  scene.add(fx);
}
function updateWorld(dt) {
  sky.position.copy(camera.position);
  if (landmark) landmark.position.set(CITY.lmX, 0, G.pz - 210);
  if (fx) {
    fx.position.set(G.px, 0, G.pz - 20);
    const p = fx.geometry.attributes.position, a = p.array;
    for (let i = 0; i < a.length; i += 3) {
      a[i] += fxCfg.vx * dt; a[i + 1] -= fxCfg.vy * dt;
      if (a[i + 1] < 0) a[i + 1] = 35;
      if (a[i] < -30) a[i] = 30;
    }
    p.needsUpdate = true;
  }
}
let CITY_LAYOUT_DIRTY = false;
function applyCity(id) {
  CITY = CITIES.find((c) => c.id === id) || CITIES[0];
  const c = CITY;
  scene.fog.color.setHex(c.fog); scene.fog.near = 70; scene.fog.far = 330;
  scene.background.setHex(c.fog);
  drawSky(c);
  hemi.color.setHex(c.hemi[0]); hemi.groundColor.setHex(c.hemi[1]); hemi.intensity = c.hemi[2];
  sun.color.setHex(c.sun[0]); sun.intensity = c.sun[1];
  MAT.gravel.color.setHex(c.ground); MAT.bed.color.setHex(c.bed); MAT.wall.color.setHex(c.wall);
  MAT.buildings.forEach((m, i) => {
    m.color.setHex(c.bld[i % c.bld.length]);
    m.emissive.setHex(c.glow ? c.glowC : 0); m.emissiveMap = c.glow ? windowsTex : null; m.emissiveIntensity = c.glow || 0; m.needsUpdate = true;
  });
  MAT.trains.forEach((m, i) => m.color.setHex(c.trains[i % c.trains.length]));
  tiles.forEach((t) => { buildDecor(t); randomizeBuildings(t); });
  buildLandmark();
  setFx(c.fx);
  startMusic();
}

for (let i = 0; i < NUM_TILES; i++) tiles.push(makeTile());

// =====================================================================
// Obstacles: trains, ramps, barriers
// =====================================================================
const rampShape = new THREE.Shape();
rampShape.moveTo(0, 0);
rampShape.lineTo(0, TRAIN_H);
rampShape.lineTo(RAMP_LEN, 0);
rampShape.closePath();
const rampGeo = new THREE.ExtrudeGeometry(rampShape, { depth: TRAIN_W - 0.1, bevelEnabled: false });
rampGeo.rotateY(-Math.PI / 2); // shape x -> +z (toward the player), extrude depth -> -x
rampGeo.translate((TRAIN_W - 0.1) / 2, 0, 0);

// Train group origin = centre of the FRONT face at ground level; the body extends toward -z.
function makeTrain(L, withRamp, moving) {
  const g = new THREE.Group();
  const body = pick(MAT.trains);
  const bodyH = TRAIN_H - 0.35;
  g.add(box(body, TRAIN_W, bodyH, L, 0, 0.35 + bodyH / 2, -L / 2));
  g.add(box(MAT.trainDark, TRAIN_W - 0.3, 0.35, L - 0.6, 0, 0.175, -L / 2));
  for (const s of [-1, 1]) {
    g.add(box(MAT.trainWindow, 0.04, 0.7, L - 1.6, s * (TRAIN_W / 2 + 0.01), 2.05, -L / 2, false));
    g.add(box(MAT.trainDark, 0.04, 0.12, L - 0.4, s * (TRAIN_W / 2 + 0.01), 1.1, -L / 2, false));
  }
  g.add(box(MAT.trainWindow, TRAIN_W - 0.5, 0.8, 0.04, 0, 2.1, 0.01, false));
  g.add(box(MAT.trainDark, TRAIN_W - 0.4, 0.05, L - 0.4, 0, TRAIN_H + 0.02, -L / 2, false));
  g.add(box(MC(CITY.stripe, CITY.glow ? CITY.stripe : 0), TRAIN_W + 0.02, 0.22, L - 0.2, 0, TRAIN_H * 0.55, -L / 2, false));
  const lightMat = moving ? MAT.headlightHot : MAT.headlight;
  for (const s of [-1, 1]) g.add(box(lightMat, 0.32, 0.22, 0.05, s * 0.65, 0.9, 0.02, false));
  if (withRamp) {
    const ramp = new THREE.Mesh(rampGeo, MAT.ramp);
    ramp.castShadow = true;
    ramp.receiveShadow = true;
    g.add(ramp);
  }
  return g;
}

function makeLowBarrier() {
  const g = new THREE.Group();
  for (const s of [-1, 1]) g.add(box(MAT.post, 0.12, 1.0, 0.12, s * 0.95, 0.5, 0));
  g.add(box(MAT.stripeRW, 2.0, 0.42, 0.12, 0, 0.78, 0));
  g.add(box(MAT.post, 2.0, 0.1, 0.1, 0, 0.25, 0));
  return g;
}

function makeHighBarrier() {
  const g = new THREE.Group();
  for (const s of [-1, 1]) g.add(box(MAT.post, 0.14, 2.9, 0.14, s * 1.05, 1.45, 0));
  g.add(box(MAT.stripeYB, 2.0, 1.35, 0.1, 0, 2.05, 0));
  return g;
}

const coinGeo = new THREE.CylinderGeometry(0.38, 0.38, 0.09, 24).rotateX(Math.PI / 2);

// =====================================================================
// Player (built-in blocky runner, optionally replaced by a GLB)
// =====================================================================
function makeRunner() {
  const root = new THREE.Group();
  const body = new THREE.Group();
  root.add(body);
  body.add(box(MAT.hoodie, 0.7, 0.72, 0.42, 0, 1.17, 0));
  body.add(box(MAT.skin, 0.44, 0.44, 0.42, 0, 1.78, 0));
  body.add(box(MAT.cap, 0.48, 0.14, 0.46, 0, 2.0, 0));
  body.add(box(MAT.cap, 0.4, 0.05, 0.25, 0, 1.95, 0.3)); // cap brim (faces camera = backwards cap)
  const limb = (mat, w, h, x, y) => {
    const pivot = new THREE.Group();
    pivot.position.set(x, y, 0);
    pivot.add(box(mat, w, h, w, 0, -h / 2, 0));
    body.add(pivot);
    return pivot;
  };
  const armL = limb(MAT.hoodie, 0.18, 0.66, -0.45, 1.5);
  const armR = limb(MAT.hoodie, 0.18, 0.66, 0.45, 1.5);
  const legL = limb(MAT.pants, 0.24, 0.8, -0.18, 0.82);
  const legR = limb(MAT.pants, 0.24, 0.8, 0.18, 0.82);
  legL.add(box(MAT.shoe, 0.28, 0.14, 0.38, 0, -0.78, -0.05));
  legR.add(box(MAT.shoe, 0.28, 0.14, 0.38, 0, -0.78, -0.05));
  scene.add(root);
  return { root, body, armL, armR, legL, legR };
}
const runner = makeRunner();

// Optional GLB character
let glb = null; // { pivot, mixer, actions: {run, jump, roll}, current }
if (CONFIG.playerModel) {
  new GLTFLoader().load(
    CONFIG.playerModel,
    (gltf) => {
      const model = gltf.scene;
      model.traverse((o) => {
        if (o.isMesh) {
          o.castShadow = true;
          o.receiveShadow = true;
        }
      });
      const inner = new THREE.Group();
      inner.add(model);
      let bb = new THREE.Box3().setFromObject(model);
      const size = bb.getSize(new THREE.Vector3());
      model.scale.setScalar(CONFIG.playerModelHeight / (size.y || 1));
      bb = new THREE.Box3().setFromObject(model);
      const c = bb.getCenter(new THREE.Vector3());
      model.position.set(-c.x, -bb.min.y, -c.z);
      const pivot = new THREE.Group();
      pivot.add(inner);
      inner.rotation.y = CONFIG.playerModelRotationY;
      runner.root.add(pivot);
      runner.body.visible = false;

      const mixer = new THREE.AnimationMixer(model);
      const clips = gltf.animations || [];
      const find = (...names) => clips.find((cl) => names.some((n) => cl.name.toLowerCase().includes(n)));
      const actions = {};
      const runClip = find('run', 'sprint', 'jog', 'walk') || clips[0];
      const jumpClip = find('jump');
      const rollClip = find('roll', 'slide', 'crouch');
      if (runClip) actions.run = mixer.clipAction(runClip);
      if (jumpClip) actions.jump = mixer.clipAction(jumpClip);
      if (rollClip) actions.roll = mixer.clipAction(rollClip);
      if (actions.run) actions.run.play();
      glb = { pivot, mixer, actions, current: actions.run || null };
      console.info(`[runner] Loaded ${CONFIG.playerModel} with clips:`, clips.map((cl) => cl.name));
    },
    undefined,
    () => console.info(`[runner] No model at ${CONFIG.playerModel} – using the built-in runner.`)
  );
}

function playGlbAction(name) {
  if (!glb) return;
  const next = glb.actions[name] || glb.actions.run;
  if (!next || next === glb.current) return;
  next.reset().fadeIn(0.12).play();
  if (glb.current) glb.current.fadeOut(0.12);
  glb.current = next;
}

// =====================================================================
// Audio (tiny synth blips, no files needed)
// =====================================================================
let actx = null;
function ensureAudio() {
  try {
    if (!actx) actx = new (window.AudioContext || window.webkitAudioContext)();
    if (actx.state === 'suspended') actx.resume();
  } catch {
    actx = null;
  }
}
function beep(freq, dur = 0.08, type = 'square', vol = 0.04, slide = 1, mus = false) {
  if (!actx || !(mus ? save.music : save.sound)) return;
  const t = actx.currentTime;
  const o = actx.createOscillator();
  const g = actx.createGain();
  o.type = type;
  o.frequency.setValueAtTime(freq, t);
  if (slide !== 1) o.frequency.exponentialRampToValueAtTime(freq * slide, t + dur);
  g.gain.setValueAtTime(vol * save.vol, t);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g).connect(actx.destination);
  o.start(t);
  o.stop(t + dur + 0.02);
}

// =====================================================================
// Game state
// =====================================================================
const $ = (id) => document.getElementById(id);
const ui = {
  score: $('score-hud'), coins: $('coins-hud'), best: $('best-hud'), flash: $('flash'), loading: $('loading'),
  finalScore: $('final-score'), finalCoins: $('final-coins'), finalBest: $('final-best'), newBest: $('new-best'),
  chips: { magnet: $('chip-magnet'), sneak: $('chip-sneak'), mult: $('chip-mult') },
};
const CHARS = [
  { id: 'rex', name: 'Rex', cost: 0, hoodie: 0xff7a1a, pants: 0x2b4c8c, cap: 0xe8253b },
  { id: 'mia', name: 'Mia', cost: 100, hoodie: 0x1fb5a6, pants: 0x33384d, cap: 0xffd23f },
  { id: 'kai', name: 'Kai', cost: 250, hoodie: 0x8e5bd6, pants: 0x1d2533, cap: 0x3ddc97 },
];
const SAVE_KEY = 'subwayRushSave';
const save = { best: 0, coins: 0, char: 'rex', owned: ['rex'], sound: true, music: true, gfx: 'High', name: '', server: '', vol: 0.8, city: 'isb', cityBest: {} };
try { Object.assign(save, JSON.parse(localStorage.getItem(SAVE_KEY)) || {}); } catch { /* storage unavailable */ }
function persist() { try { localStorage.setItem(SAVE_KEY, JSON.stringify(save)); } catch { /* ignore */ } }
const PU = {
  magnet: { geo: new THREE.TorusGeometry(0.3, 0.12, 12, 20), color: 0xe8253b, dur: 8 },
  sneak: { geo: new THREE.BoxGeometry(0.5, 0.5, 0.5), color: 0x3ddc97, dur: 10 },
  mult: { geo: new THREE.OctahedronGeometry(0.42), color: 0x4aa8ff, dur: 10 },
};
for (const k in PU) PU[k].mat = std({ color: PU[k].color, emissive: PU[k].color, emissiveIntensity: 0.7, roughness: 0.3 });

const G = {
  state: 'menu', // menu | playing | crashed | over
  px: 0, py: 0, pz: 0, vy: 0,
  lane: 1, prevLane: 1,
  speed: CONFIG.startSpeed,
  grounded: true,
  rollTimer: 0,
  stumbleTimer: 0,
  crashTimer: 0,
  shake: 0,
  phase: 0,
  coins: 0,
  score: 0,
  best: save.best, dist: 0, paused: false, screen: 'menu', magnet: 0, sneak: 0, mult: 0, acc: 0,
  nextRowZ: -45,
  laneEnd: [Infinity, Infinity, Infinity],
  overAt: 0,
};
const obstacles = [];
const coins = [];
const pickups = [];

function resetGame() {
  for (const o of obstacles) scene.remove(o.mesh);
  obstacles.length = 0;
  for (const c of coins) scene.remove(c.mesh);
  coins.length = 0;
  for (const p of pickups) scene.remove(p.mesh);
  pickups.length = 0;
  Object.assign(G, {
    px: 0, py: 0, pz: 0, vy: 0, lane: 1, prevLane: 1,
    speed: CONFIG.startSpeed, grounded: true, rollTimer: 0, stumbleTimer: 0,
    crashTimer: 0, shake: 0, phase: 0, coins: 0, score: 0, nextRowZ: -45,
    paused: false, magnet: 0, sneak: 0, mult: 0, acc: 0, dist: 0,
    laneEnd: [Infinity, Infinity, Infinity],
  });
  tiles.forEach((t, i) => {
    t.position.z = TILE_LEN - i * TILE_LEN;
    randomizeBuildings(t);
  });
  runner.root.rotation.set(0, 0, 0);
  runner.root.position.set(0, 0, 0);
  runner.body.scale.set(1, 1, 1);
  if (glb) glb.pivot.scale.set(1, 1, 1);
  playGlbAction('run');
  spawnAhead();
}

function startGame() {
  ensureAudio();
  resetGame();
  G.state = 'playing';
  show(null);
  beep(520, 0.1, 'square', 0.04, 1.5);
}

function gameOver() {
  if (MP.active) { G.crashTimer = 1e9; return; }
  G.state = 'over';
  G.overAt = performance.now();
  const before = CITIES.filter((c) => c.unlock <= G.best).length;
  const isBest = G.score > G.best;
  if (isBest) {
    G.best = G.score;
    save.best = G.best;
  }
  save.coins += G.coins;
  save.cityBest[CITY.id] = Math.max(save.cityBest[CITY.id] || 0, G.score);
  const open = CITIES.filter((c) => c.unlock <= G.best);
  const fresh = open.length > before ? open[open.length - 1] : null;
  $('unlock-msg').textContent = fresh ? `New destination unlocked: ${fresh.name}!` : '';
  $('unlock-msg').classList.toggle('hidden', !fresh);
  $('final-dist').textContent = `${Math.floor(G.dist)} m`;
  persist();
  ui.finalScore.textContent = G.score;
  ui.finalCoins.textContent = G.coins;
  ui.finalBest.textContent = G.best;
  ui.best.textContent = `BEST ${G.best}`;
  ui.newBest.classList.toggle('hidden', !isBest);
  show('over');
}

function flash(opacity = 0.45) {
  ui.flash.style.transition = 'none';
  ui.flash.style.opacity = opacity;
  requestAnimationFrame(() => {
    ui.flash.style.transition = 'opacity .35s';
    ui.flash.style.opacity = 0;
  });
}

function crash() {
  if (G.state !== 'playing' || (MP.active && !MP.force)) return;
  G.state = 'crashed';
  G.crashTimer = 0.9;
  G.shake = 0.6;
  flash(0.55);
  beep(160, 0.45, 'sawtooth', 0.07, 0.35);
}

function stumble() {
  if (MP.active && !MP.force) return;
  if (G.stumbleTimer > 0) {
    crash();
    return;
  }
  G.stumbleTimer = 3.5;
  G.shake = 0.35;
  flash(0.3);
  beep(220, 0.2, 'triangle', 0.06, 0.6);
}

// =====================================================================
// Spawning
// =====================================================================
function addCoin(x, y, z) {
  const mesh = new THREE.Mesh(coinGeo, MAT.coin);
  mesh.position.set(x, y, z);
  scene.add(mesh);
  coins.push({ mesh, taken: false, lane: Math.round(x / LANE_W) + 1 });
}

function movingTrainAllowed(lane, z) {
  // A train driving toward the player must not sweep through anything already placed
  // in its lane, and nothing hard may be ahead in any lane (keeps every row escapable).
  return !obstacles.some((o) => (o.lane === lane && o.zMax > z - 1) || (o.hard && o.zMin > z));
}

function spawnObstacle(type, lane, z) {
  const x = laneX(lane);
  let o;
  if (type === 'low') {
    o = { type, lane, x, w: 2.0, y0: 0, y1: 1.0, zMin: z - 0.15, zMax: z + 0.15, hard: false, mesh: makeLowBarrier() };
    o.mesh.position.set(x, 0, z);
  } else if (type === 'high') {
    o = { type, lane, x, w: 2.0, y0: 1.35, y1: 2.75, zMin: z - 0.1, zMax: z + 0.1, hard: false, mesh: makeHighBarrier() };
    o.mesh.position.set(x, 0, z);
  } else {
    const L = Math.round(rand(14, 26));
    const ramp = type === 'ramp';
    const moving = type === 'moving';
    const front = ramp ? z - RAMP_LEN : z;
    o = {
      type, lane, x, w: TRAIN_W, y0: 0, y1: TRAIN_H - TOP_SNAP,
      zMin: front - L, zMax: front, walkTop: TRAIN_H, ramp, train: true,
      vz: moving ? CONFIG.movingTrainSpeed : 0, hard: !ramp,
      mesh: makeTrain(L, ramp, moving),
    };
    o.mesh.position.set(x, 0, front);
    if (moving) {
      // clear coins this train would drive through
      for (const c of coins) {
        if (c.lane === lane && c.mesh.position.z > z - 1) {
          c.taken = true;
          c.mesh.visible = false;
        }
      }
    }
  }
  o.prevZMax = o.zMax;
  scene.add(o.mesh);
  obstacles.push(o);
  G.laneEnd[lane] = Math.min(G.laneEnd[lane], o.zMin);
  return o;
}

function spawnRow(z) {
  const dist = -z;
  const diff = Math.min(1, dist / 1800);
  const free = [0, 1, 2].map((l) => z <= G.laneEnd[l] - 5);
  const lanes = shuffle([0, 1, 2].filter((l) => free[l]));
  if (!lanes.length) return;

  let hardCount = free.filter((f) => !f).length; // lanes still occupied by long trains
  const middleBusy = !free[1];
  const r = Math.random();
  const wanted = r < 0.38 - 0.12 * diff ? 1 : r < 0.85 ? 2 : 3;

  const placed = [];
  for (const lane of lanes.slice(0, wanted)) {
    const canHard = !middleBusy && hardCount < 2;
    const type = weighted({
      low: 0.26,
      high: 0.24,
      ramp: 0.2,
      train: canHard ? 0.2 + 0.1 * diff : 0,
      moving: canHard && dist > 250 && movingTrainAllowed(lane, z) ? 0.05 + 0.12 * diff : 0,
    });
    if (type === 'train' || type === 'moving') hardCount++;
    placed.push(spawnObstacle(type, lane, z));
  }
  placeCoins(z, placed, free);
  if (Math.random() < 0.16) placePickup(z, placed, free);
}

function placePickup(z, placed, free) {
  const lanes = [0, 1, 2].filter((l) => free[l] && !placed.some((p) => p.lane === l));
  if (!lanes.length) return;
  const type = pick(Object.keys(PU));
  const mesh = new THREE.Mesh(PU[type].geo, PU[type].mat);
  mesh.position.set(laneX(pick(lanes)), 1.1, z - 4);
  scene.add(mesh);
  pickups.push({ mesh, type, taken: false });
}

function placeCoins(z, placed, free) {
  if (Math.random() < 0.2) return;
  const options = [];
  for (let l = 0; l < 3; l++) {
    const o = placed.find((p) => p.lane === l);
    if (!o) {
      if (free[l]) options.push({ l, kind: 'line' });
    } else if (o.type === 'low') options.push({ l, kind: 'arc', o });
    else if (o.type === 'high') options.push({ l, kind: 'under', o });
    else if (o.type === 'ramp') options.push({ l, kind: 'ramp', o }, { l, kind: 'ramp', o });
  }
  if (!options.length) return;
  const { l, kind, o } = pick(options);
  const x = laneX(l);
  if (kind === 'line') {
    for (let i = 0; i < 7; i++) addCoin(x, 1.0, z + 3 - i * 2.2);
  } else if (kind === 'arc') {
    for (let i = 0; i < 7; i++) {
      const dz = (i - 3) * 1.6;
      addCoin(x, 1.0 + 1.3 * (1 - (dz / 4.8) ** 2), z + dz);
    }
  } else if (kind === 'under') {
    for (let i = 0; i < 5; i++) addCoin(x, 0.55, z + 4 - i * 2);
  } else if (kind === 'ramp') {
    for (const u of [5.6, 4, 2.4, 0.8]) addCoin(x, TRAIN_H * (1 - u / RAMP_LEN) + 1, o.zMax + u);
    for (let zz = o.zMax - 1.5; zz > o.zMin + 1; zz -= 2.4) addCoin(x, TRAIN_H + 1, zz);
  }
}

function spawnAhead() {
  if (MP.active) return mpSpawn();
  while (G.nextRowZ > G.pz - SPAWN_AHEAD) {
    spawnRow(G.nextRowZ);
    G.nextRowZ -= rand(17, 25) + G.speed * 0.35;
  }
}

// =====================================================================
// Physics helpers
// =====================================================================
function groundAt(px, pz, py) {
  let g = 0;
  for (const o of obstacles) {
    if (!o.train || Math.abs(px - o.x) > o.w / 2) continue;
    if (pz <= o.zMax + 0.2 && pz >= o.zMin - 0.2 && py >= o.walkTop - TOP_SNAP) g = Math.max(g, o.walkTop);
    if (o.ramp) {
      const u = pz - o.zMax;
      if (u >= 0 && u <= RAMP_LEN) {
        const h = o.walkTop * (1 - u / RAMP_LEN);
        if (py >= h - 0.7) g = Math.max(g, h);
      }
    }
  }
  return g;
}

function overlaps(o, px, py, pz, h) {
  return (
    px + PLAYER_HALF_W > o.x - o.w / 2 &&
    px - PLAYER_HALF_W < o.x + o.w / 2 &&
    py + h > o.y0 &&
    py < o.y1 &&
    pz + PLAYER_HALF_D > o.zMin &&
    pz - PLAYER_HALF_D < o.zMax
  );
}

// =====================================================================
// Input
// =====================================================================
function move(dir) {
  if (G.state !== 'playing') return;
  const nl = clamp(G.lane + dir, 0, 2);
  if (nl === G.lane) return;
  G.prevLane = G.lane;
  G.lane = nl;
  if (MP.active) net.send({ t: 'in', k: dir < 0 ? 'L' : 'R' });
  beep(380, 0.05, 'triangle', 0.03);
}
function jump() {
  if (G.state !== 'playing' || !G.grounded) return;
  G.vy = CONFIG.jumpVelocity * (G.sneak > 0 && !MP.active ? 1.28 : 1);
  if (MP.active) net.send({ t: 'in', k: 'J' });
  G.grounded = false;
  G.rollTimer = 0;
  beep(440, 0.12, 'square', 0.035, 1.8);
}
function roll() {
  if (G.state !== 'playing') return;
  if (!G.grounded) G.vy = -28; // fast drop, roll on landing
  G.rollTimer = CONFIG.rollDuration;
  if (MP.active) net.send({ t: 'in', k: 'D' });
  beep(300, 0.12, 'triangle', 0.04, 0.5);
}

window.addEventListener('keydown', (e) => {
  const k = e.code;
  if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Space'].includes(k)) e.preventDefault();
  if (k === 'Escape' || k === 'KeyP') return setPause(!G.paused);
  if (G.state !== 'playing' && G.state !== 'crashed') {
    if ((k === 'Enter' || k === 'Space') && (G.screen === 'menu' || G.screen === 'over') && performance.now() - G.overAt > 400) startGame();
    return;
  }
  if (G.paused) return;
  if (k === 'ArrowLeft' || k === 'KeyA') move(-1);
  else if (k === 'ArrowRight' || k === 'KeyD') move(1);
  else if (k === 'ArrowUp' || k === 'KeyW' || k === 'Space') jump();
  else if (k === 'ArrowDown' || k === 'KeyS') roll();
});

let gesture = null;
window.addEventListener('pointerdown', (e) => {
  ensureAudio();
  gesture = { x: e.clientX, y: e.clientY };
});
window.addEventListener('pointermove', (e) => {
  if (!gesture || G.state !== 'playing' || G.paused) return;
  const dx = e.clientX - gesture.x;
  const dy = e.clientY - gesture.y;
  if (Math.max(Math.abs(dx), Math.abs(dy)) < 30) return;
  gesture = null; // fire once per swipe, as soon as it is long enough
  if (Math.abs(dx) > Math.abs(dy)) move(Math.sign(dx));
  else if (dy < 0) jump();
  else roll();
});
window.addEventListener('pointerup', () => (gesture = null));
window.addEventListener('pointercancel', () => (gesture = null));

// ---- screens, pause, characters, settings ----
function show(id) {
  for (const el of document.querySelectorAll('.screen')) el.classList.toggle('hidden', el.id !== id);
  G.screen = id || '';
  document.body.dataset.screen = id || 'play';
  if (id === 'menu' || id === 'chars') refreshTotals();
}
function refreshTotals() {
  $('city-label').textContent = `${CITY.name}, ${CITY.country}`;
  $('city-count').textContent = CITIES.filter((c) => c.unlock <= save.best).length;
  $('total-coins').textContent = $('total-coins-2').textContent = save.coins;
  ui.best.textContent = `BEST ${G.best}`;
}
function setPause(p) {
  if (MP.active) return;
  if (G.state !== 'playing') return;
  G.paused = p;
  show(p ? 'pause' : null);
}
function toMenu() {
  resetGame();
  G.state = 'menu';
  show('menu');
}
function applyChar() {
  const c = CHARS.find((x) => x.id === save.char) || CHARS[0];
  MAT.hoodie.color.setHex(c.hoodie);
  MAT.pants.color.setHex(c.pants);
  MAT.cap.color.setHex(c.cap);
}
function renderChars() {
  const box = $('char-list');
  box.replaceChildren();
  for (const c of CHARS) {
    const owned = save.owned.includes(c.id);
    const b = document.createElement('button');
    b.className = 'char' + (save.char === c.id ? ' sel' : '');
    b.style.setProperty('--c', '#' + c.hoodie.toString(16).padStart(6, '0'));
    b.disabled = !owned && save.coins < c.cost;
    b.innerHTML = `<i></i><b>${c.name}</b><span>${save.char === c.id ? 'Selected' : owned ? 'Select' : c.cost + ' coins'}</span>`;
    b.onclick = () => {
      if (!owned) { save.coins -= c.cost; save.owned.push(c.id); }
      save.char = c.id;
      persist(); applyChar(); renderChars(); refreshTotals();
    };
    box.append(b);
  }
}
const goto = {
  mp: () => { $('mp-name').value = save.name || ''; $('mp-server').value = save.server || ''; mpMsg('mp-msg', ''); show('mp'); },
  play: startGame, restart: startGame, menu: toMenu, resume: () => setPause(false),
  chars: () => { renderChars(); show('chars'); }, settings: () => show('settings'),
  world: () => { renderWorld(); show('world'); }, dev: () => show('dev'),
};
document.querySelectorAll('[data-go]').forEach((b) => b.addEventListener('click', () => { ensureAudio(); goto[b.dataset.go](); }));
$('pause-btn').addEventListener('click', () => setPause(true));
const soundBtn = $('sound-btn');
const syncSound = () => (soundBtn.textContent = `Sound: ${save.sound ? 'On' : 'Off'}`);
soundBtn.addEventListener('click', () => { save.sound = !save.sound; persist(); syncSound(); beep(600, 0.08); });
const fsBtn = $('fs-btn');
if (!document.documentElement.requestFullscreen) fsBtn.classList.add('hidden');
fsBtn.addEventListener('click', () => {
  if (document.fullscreenElement) document.exitFullscreen();
  else document.documentElement.requestFullscreen().catch(() => {});
});
const resetBtn = $('reset-btn');
let resetArmed = 0;
resetBtn.addEventListener('click', () => {
  if (!resetArmed) {
    resetArmed = setTimeout(() => { resetArmed = 0; resetBtn.textContent = 'Reset progress'; }, 3000);
    resetBtn.textContent = 'Tap again to erase all progress';
    return;
  }
  clearTimeout(resetArmed); resetArmed = 0;
  Object.assign(save, { best: 0, coins: 0, char: 'rex', owned: ['rex'], city: 'isb', cityBest: {} });
  applyCity('isb');
  G.best = 0; persist(); applyChar(); refreshTotals();
  resetBtn.textContent = 'Progress erased';
  setTimeout(() => (resetBtn.textContent = 'Reset progress'), 1500);
});
document.addEventListener('visibilitychange', () => document.hidden && setPause(true));
function renderWorld() {
  const box = $('city-list');
  box.replaceChildren();
  CITIES.forEach((c) => {
    const open = save.best >= c.unlock;
    const b = document.createElement('button');
    b.className = 'city' + (c.id === CITY.id ? ' sel' : '');
    b.disabled = !open;
    b.style.setProperty('--sky', `linear-gradient(${c.sky[0]},${c.sky[1]})`);
    b.style.setProperty('--flag', c.flag);
    const status = !open ? `Locked: best score ${c.unlock}+ (yours ${save.best})` : c.id === CITY.id ? 'Selected' : `Best ${save.cityBest[c.id] || 0}`;
    b.innerHTML = `<div class="pv"><i class="flag"></i>${open ? '' : '<u>LOCKED</u>'}</div><b>${c.name}</b><span>${c.country}</span><small>${c.lmName}</small><em>${status}</em>`;
    b.onclick = () => { save.city = c.id; persist(); applyCity(c.id); renderWorld(); refreshTotals(); beep(700, 0.1, 'triangle', 0.05, 1.5); };
    box.append(b);
  });
  $('world-prog').textContent = `${CITIES.filter((c) => c.unlock <= save.best).length} / ${CITIES.length} destinations unlocked`;
}
const vol = $('vol');
vol.value = Math.round(save.vol * 100);
vol.addEventListener('input', () => { save.vol = vol.value / 100; persist(); });
const musicBtn = $('music-btn');
const syncMusic = () => (musicBtn.textContent = `Music: ${save.music ? 'On' : 'Off'}`);
musicBtn.addEventListener('click', () => { save.music = !save.music; persist(); syncMusic(); });
let mStep = 0, mTimer = 0;
function startMusic() {
  clearInterval(mTimer);
  mTimer = setInterval(() => {
    if (!actx || document.hidden || G.paused) return;
    const m = CITY.music, n = m.scale.length, st = mStep++;
    if (st % 2 === 0) beep(m.scale[0] / 2, 0.28, 'triangle', 0.05, 1, true);
    if (st % 4 !== 3) beep(m.scale[(st * 3 + (st >> 3)) % n] * (st % 16 < 8 ? 1 : 2), 0.16, m.wave, 0.025, 1, true);
    if (G.state === 'playing' && st % 2 === 1) beep(95, 0.04, 'square', 0.018, 0.5);
  }, 60000 / CITY.music.bpm / 2);
}
syncMusic();
syncSound();

// =====================================================================
// Update
// =====================================================================
const tmpLook = new THREE.Vector3();

function updatePlaying(dt) {
  G.speed = Math.min(CONFIG.maxSpeed, G.speed + CONFIG.acceleration * dt);
  const prevPz = G.pz;
  G.pz -= G.speed * dt;
  G.px += (laneX(G.lane) - G.px) * damp(16, dt);
  G.rollTimer = Math.max(0, G.rollTimer - dt);
  G.stumbleTimer = Math.max(0, G.stumbleTimer - dt);
  for (const k in PU) G[k] = Math.max(0, G[k] - dt);

  // moving trains
  for (const o of obstacles) {
    o.prevZMax = o.zMax;
    if (o.vz) {
      const d = o.vz * dt;
      o.zMax += d;
      o.zMin += d;
      o.mesh.position.z += d;
    }
  }

  // vertical physics
  const g = groundAt(G.px, G.pz, G.py);
  if (G.vy > 0 || G.py > g + 0.02) {
    G.vy -= CONFIG.gravity * dt;
    G.py += G.vy * dt;
    if (G.py <= g) {
      G.py = g;
      G.vy = 0;
      G.grounded = true;
    } else G.grounded = false;
  } else {
    G.py = g;
    G.vy = 0;
    G.grounded = true;
  }

  // collisions
  const h = G.rollTimer > 0 ? ROLL_H : STAND_H;
  for (const o of obstacles) {
    if (!overlaps(o, G.px, G.py, G.pz, h)) continue;
    const wasInFront = prevPz - PLAYER_HALF_D >= o.prevZMax - 0.25;
    if (o.train && !wasInFront) {
      // side bump while changing lanes: bounce back
      const side = Math.sign(G.px - o.x) || 1;
      G.px = o.x + side * (o.w / 2 + PLAYER_HALF_W + 0.02);
      G.lane = G.prevLane;
      stumble();
    } else {
      crash();
    }
    if (G.state !== 'playing') return;
  }

  // magnet pulls nearby coins
  if (G.magnet > 0) {
    const k = damp(10, dt);
    for (const c of coins) {
      if (c.taken) continue;
      const p = c.mesh.position;
      const dz = G.pz - p.z;
      if (Math.abs(dz) < 9 && Math.abs(p.x - G.px) < 6) {
        p.x += (G.px - p.x) * k;
        p.y += (G.py + 1 - p.y) * k;
        p.z += dz * k;
      }
    }
  }
  for (const u of pickups) {
    if (u.taken) continue;
    const m = u.mesh.position;
    if (Math.abs(m.x - G.px) < 0.9 && Math.abs(m.z - G.pz) < 1 && Math.abs(m.y - (G.py + h / 2)) < 1.2) {
      u.taken = true;
      u.mesh.visible = false;
      G[u.type] = PU[u.type].dur;
      beep(660, 0.25, 'triangle', 0.05, 2);
    }
  }

  // coins
  for (const c of coins) {
    if (c.taken) continue;
    const p = c.mesh.position;
    if (Math.abs(p.x - G.px) < 0.85 && Math.abs(p.z - G.pz) < 0.9 && Math.abs(p.y - (G.py + h / 2)) < 1.15) {
      c.taken = true;
      c.mesh.visible = false;
      G.coins++;
      beep(1320, 0.07, 'square', 0.025, 1.3);
    }
  }

  G.acc += G.speed * dt * (G.mult > 0 ? 2 : 1);
  G.dist += G.speed * dt;
  if (!MP.active) G.score = Math.floor(G.acc);
  spawnAhead();
  recycle();
}

function recycle() {
  const camZ = G.pz + 8;
  for (const t of tiles) {
    if (t.position.z - TILE_LEN / 2 > camZ) {
      t.position.z -= NUM_TILES * TILE_LEN;
      randomizeBuildings(t);
    }
  }
  for (let i = obstacles.length - 1; i >= 0; i--) {
    if (obstacles[i].zMin > G.pz + DESPAWN_BEHIND) {
      scene.remove(obstacles[i].mesh);
      obstacles.splice(i, 1);
    }
  }
  for (let i = pickups.length - 1; i >= 0; i--) {
    if (pickups[i].mesh.position.z > G.pz + DESPAWN_BEHIND) {
      scene.remove(pickups[i].mesh);
      pickups.splice(i, 1);
    }
  }
  for (let i = coins.length - 1; i >= 0; i--) {
    if (coins[i].mesh.position.z > G.pz + DESPAWN_BEHIND) {
      scene.remove(coins[i].mesh);
      coins.splice(i, 1);
    }
  }
}

function animateRunner(dt, t) {
  const r = runner;
  r.root.position.set(G.px, G.py, G.pz);
  const rolling = G.rollTimer > 0;
  const k = damp(18, dt);

  if (G.state === 'crashed' || G.state === 'over') {
    r.root.rotation.x += (1.25 - r.root.rotation.x) * damp(6, dt);
    if (glb) glb.mixer.update(0);
    return;
  }

  r.root.rotation.z = clamp((G.px - laneX(G.lane)) * 0.12, -0.35, 0.35);
  if (G.state === 'menu') {
    // idle bounce on the menu screen
    G.phase += dt * 3;
  } else {
    G.phase += dt * (6 + G.speed * 0.6);
  }
  const s = Math.sin(G.phase);

  // built-in runner pose
  if (rolling) {
    r.body.scale.y += (0.5 - r.body.scale.y) * k;
    r.legL.rotation.x = r.legR.rotation.x = -1.4;
    r.armL.rotation.x = r.armR.rotation.x = -2.2;
  } else if (!G.grounded) {
    r.body.scale.y += (1 - r.body.scale.y) * k;
    r.legL.rotation.x = -1.0;
    r.legR.rotation.x = 0.5;
    r.armL.rotation.x = r.armR.rotation.x = -2.6;
  } else {
    r.body.scale.y += (1 - r.body.scale.y) * k;
    const amp = G.state === 'menu' ? 0.15 : 0.95;
    r.legL.rotation.x = s * amp;
    r.legR.rotation.x = -s * amp;
    r.armL.rotation.x = -s * amp * 0.9;
    r.armR.rotation.x = s * amp * 0.9;
  }
  r.body.position.y = G.grounded && !rolling ? Math.abs(s) * 0.07 : 0;

  // GLB character
  if (glb) {
    const want = rolling ? 'roll' : !G.grounded ? 'jump' : 'run';
    playGlbAction(want);
    if (glb.actions.run) glb.actions.run.timeScale = G.state === 'menu' ? 0.4 : G.speed / CONFIG.startSpeed;
    const sy = rolling && !glb.actions.roll ? 0.55 : 1;
    glb.pivot.scale.y += (sy - glb.pivot.scale.y) * k;
    glb.mixer.update(dt);
  }
}

function updateCamera(dt, t) {
  const tx = G.px * 0.8;
  const ty = 4.3 + G.py * 0.6;
  camera.position.x += (tx - camera.position.x) * damp(8, dt);
  camera.position.y += (ty - camera.position.y) * damp(6, dt);
  camera.position.z = G.pz + 7.8;
  if (G.shake > 0) {
    G.shake = Math.max(0, G.shake - dt);
    camera.position.x += (Math.random() - 0.5) * G.shake;
    camera.position.y += (Math.random() - 0.5) * G.shake;
  }
  tmpLook.set(G.px * 0.85, 1.4 + G.py * 0.5, G.pz - 8);
  camera.lookAt(tmpLook);
  const portraitBoost = camera.aspect < 1 ? (1 - camera.aspect) * 30 : 0; // wider view on phones
  const fov = 62 + portraitBoost + (G.speed - CONFIG.startSpeed) * 0.35;
  if (Math.abs(camera.fov - fov) > 0.05) {
    camera.fov = fov;
    camera.updateProjectionMatrix();
  }
  sun.position.set(G.px + 8, 22, G.pz + 6);
  sun.target.position.set(G.px, 0, G.pz - 12);
  updateWorld(dt);
}

let lastScore = -1;
let lastDist = -1;
let lastCoins = -1;
function updateHud() {
  if (G.score !== lastScore) ui.score.textContent = (lastScore = G.score);
  if (G.coins !== lastCoins) ui.coins.textContent = (lastCoins = G.coins);
  const dm = Math.floor(G.dist);
  if (dm !== lastDist) $('dist-hud').textContent = `${(lastDist = dm)} m`;
  for (const k in PU) {
    ui.chips[k].classList.toggle('on', G[k] > 0);
    if (G[k] > 0) ui.chips[k].style.setProperty('--t', G[k] / PU[k].dur);
  }
}

const timer = new THREE.Timer();
function frame(timestamp) {
  timer.update(timestamp);
  const dt = Math.min(timer.getDelta(), 0.05);
  const t = timer.getElapsed();

  if (G.state === 'playing' && !G.paused) updatePlaying(dt);
  else if (G.state === 'crashed') {
    G.crashTimer -= dt;
    if (G.crashTimer <= 0) gameOver();
  }

  const spin = G.paused ? 0 : dt;
  for (const c of coins) if (!c.taken) c.mesh.rotation.y += spin * 3;
  for (const u of pickups) u.mesh.rotation.y += spin * 2.5;
  animateRunner(spin, t);
  if (MP.active) updateGhosts(dt);
  updateCamera(dt, t);
  updateHud();
  renderer.render(scene, camera);
  requestAnimationFrame(frame);
}

// =====================================================================
// Multiplayer (client). The server is authoritative: it simulates every player
// against the shared seeded track and decides crashes, coins, scores and results.
// This client predicts its own movement for instant response, reconciles to server
// snapshots, and renders opponents by interpolating snapshots ~110 ms in the past.
// =====================================================================
const MP = { active: false, force: false, racing: false, net: new Net(), room: null, me: null, track: null, oi: 0, ci: 0, finish: null,
  ghosts: new Map(), snap: null, mine: null, mismatch: 0, boardAt: 0, length: 1000 };
const net = MP.net;
const mpMsg = (id, text, cls = '') => { const el = $(id); el.textContent = text || ''; el.className = 'hint ' + cls; };

function netIndicator() {
  const el = $('net-ind'), s = net.status;
  el.classList.toggle('hidden', s === 'offline' && !MP.room);
  el.textContent = s === 'online' ? `● ${net.rtt} ms` : s === 'connecting' ? 'Connecting…' : s === 'reconnecting' ? 'Reconnecting…' : 'Offline';
  el.style.color = s === 'online' ? (net.rtt < 120 ? '#3ddc97' : net.rtt < 250 ? '#ffcf3a' : '#ff6b6b') : '#ffcf3a';
}
net.onstatus = netIndicator;
setInterval(netIndicator, 1000);

async function mpConnect() {
  const name = $('mp-name').value.trim();
  save.name = name; save.server = $('mp-server').value.trim(); persist();
  if (net.status === 'online') return true;
  mpMsg('mp-msg', 'Connecting…');
  try { await net.open(serverUrl(save.server)); mpMsg('mp-msg', ''); return true; } catch (e) { mpMsg('mp-msg', e.message, 'bad'); return false; }
}
const mpJoinCmd = async (cmd) => { if (await mpConnect()) net.send({ ...cmd, name: $('mp-name').value.trim() || 'Runner', char: save.char }); };
$('mp-create').addEventListener('click', () => { ensureAudio(); mpJoinCmd({ t: 'create' }); });
$('mp-quick').addEventListener('click', () => { ensureAudio(); mpJoinCmd({ t: 'quick' }); });
$('mp-join').addEventListener('click', () => {
  ensureAudio();
  const code = $('mp-code').value.trim().toUpperCase();
  if (code.length !== 5) return mpMsg('mp-msg', 'Enter the 5-character room code.', 'bad');
  mpJoinCmd({ t: 'join', code });
});
$('lobby-ready').addEventListener('click', () => { const me = MP.room?.players.find((p) => p.id === MP.me); net.send({ t: 'ready', v: !me?.ready }); });
$('lobby-start').addEventListener('click', () => net.send({ t: 'start' }));
$('lobby-leave').addEventListener('click', mpLeave);
$('res-leave').addEventListener('click', mpLeave);
$('res-lobby').addEventListener('click', () => net.send({ t: 'rematch' }));
$('lobby-city').addEventListener('change', (e) => net.send({ t: 'city', id: e.target.value }));
for (const c of CITIES) $('lobby-city').add(new Option(`${c.name}, ${c.country}`, c.id));
$('copy-code').addEventListener('click', async () => {
  const url = `${location.origin}${location.pathname}?room=${MP.room.code}` + (save.server ? `&server=${encodeURIComponent(save.server)}` : '');
  try { await navigator.clipboard.writeText(url); $('copy-code').textContent = 'Copied!'; } catch { window.prompt('Copy this link:', url); }
  setTimeout(() => ($('copy-code').textContent = 'Copy link'), 1500);
});

function mpLeave() { net.send({ t: 'leave' }); net.close(); MP.room = null; mpCleanup(); toMenu(); }
function mpCleanup() {
  MP.active = MP.racing = false; MP.track = null; MP.snap = MP.mine = null;
  for (const g of MP.ghosts.values()) { scene.remove(g.rig.root); }
  MP.ghosts.clear();
  if (MP.finish) { scene.remove(MP.finish); MP.finish = null; }
  $('mp-hud').classList.add('hidden'); $('countdown').classList.add('hidden');
  applyCity(save.city);
  resetGame();
  G.state = 'menu';
}

function renderLobby() {
  const r = MP.room; if (!r) return;
  const isHost = r.host === MP.me;
  $('lobby-code').textContent = r.code;
  const box = $('lobby-players'); box.replaceChildren();
  for (const p of r.players) {
    const d = document.createElement('div');
    d.className = 'prow' + (p.connected ? '' : ' off') + (p.id === MP.me ? ' me' : '');
    d.style.setProperty('--c', p.color);
    const dot = document.createElement('i'), n = document.createElement('b'), st = document.createElement('span');
    n.textContent = p.name + (p.id === MP.me ? ' (you)' : '');
    st.textContent = !p.connected ? 'reconnecting…' : p.id === r.host ? 'host' : p.ready ? 'ready' : 'not ready';
    st.className = p.connected && (p.ready || p.id === r.host) ? 'ok' : '';
    d.append(dot, n, st); box.append(d);
  }
  $('lobby-start').classList.toggle('hidden', !isHost);
  $('lobby-ready').classList.toggle('hidden', isHost);
  const me = r.players.find((p) => p.id === MP.me);
  $('lobby-ready').textContent = me?.ready ? 'Not ready' : 'Ready';
  $('lobby-city').value = r.city; $('lobby-city').disabled = !isHost;
  mpMsg('lobby-msg', r.auto ? `Quick match starts in about ${r.auto}s…` : isHost ? 'Need 2+ players. Everyone else must press Ready.' : 'Waiting for the host to start.');
  if (MP.active && r.state === 'lobby') { mpCleanup(); show('lobby'); }
}

function mpError(m) {
  if (m.fatal) { MP.room = null; net.close(); mpCleanup(); show('mp'); mpMsg('mp-msg', m.msg, 'bad'); return; }
  const id = G.screen === 'lobby' ? 'lobby-msg' : G.screen === 'mpres' ? 'res-msg' : 'mp-msg';
  mpMsg(id, m.msg, 'bad');
}

net.onmsg = (m) => {
  switch (m.t) {
    case 'joined': MP.me = m.id; net.session = { code: m.code, token: m.token }; if (!m.resumed) show('lobby'); break;
    case 'lobby': MP.room = m.room; if (G.screen === 'lobby' || G.screen === 'mp' || m.room.state === 'lobby') { if (G.screen === 'mp') show('lobby'); renderLobby(); } break;
    case 'count': mpCount(m); break;
    case 'go': mpGo(m); break;
    case 'snap': mpSnap(m); break;
    case 'ev': if (m.k === 'finish') [523, 659, 784].forEach((f, i) => setTimeout(() => beep(f, 0.2, 'triangle', 0.06), i * 120)); break;
    case 'results': mpResults(m); break;
    case 'err': mpError(m); break;
  }
};

// ---- ghosts (opponents) ----
function makeGhost(p) {
  const rig = makeRunner();
  const ch = CHARS.find((c) => c.id === p.char) || CHARS[0];
  const cache = new Map(), map = new Map([[MAT.hoodie, p.color], [MAT.pants, ch.pants], [MAT.cap, ch.cap]]);
  rig.root.traverse((o) => {
    if (!o.isMesh || !map.has(o.material)) return;
    const k = o.material;
    if (!cache.has(k)) { const c = k.clone(); c.color.set(map.get(k)); cache.set(k, c); }
    o.material = cache.get(k);
  });
  const cv = document.createElement('canvas'); cv.width = 256; cv.height = 64;
  const g = cv.getContext('2d'); g.font = '700 34px system-ui,sans-serif'; g.textAlign = 'center';
  g.lineWidth = 6; g.strokeStyle = 'rgba(0,0,0,.7)'; g.strokeText(p.name, 128, 44); g.fillStyle = p.color; g.fillText(p.name, 128, 44);
  const label = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(cv), transparent: true, depthWrite: false }));
  label.scale.set(2.4, 0.6, 1); label.position.y = 2.7; rig.root.add(label);
  return { rig, label, buf: [], px: 0, phase: Math.random() * 6 };
}
function updateGhosts(dt) {
  const now = performance.now() - 110;
  for (const g of MP.ghosts.values()) {
    const b = g.buf, r = g.rig;
    r.root.visible = b.length > 0; if (!b.length) continue;
    while (b.length > 2 && b[1].t <= now) b.shift();
    const a = b[0], c = b[1] || a, f = c.t > a.t ? clamp((now - a.t) / (c.t - a.t), 0, 1) : 1;
    const y = a.y + (c.y - a.y) * f;
    g.px += (laneX(c.lane) - g.px) * damp(14, dt);
    r.root.position.set(g.px, y, -(a.z + (c.z - a.z) * f));
    const down = c.st === 2;
    r.root.rotation.x += ((down ? 1.25 : 0) - r.root.rotation.x) * damp(8, dt);
    g.phase += down ? 0 : dt * 13; const s = Math.sin(g.phase);
    if (c.r) { r.body.scale.y = 0.5; r.legL.rotation.x = r.legR.rotation.x = -1.4; r.armL.rotation.x = r.armR.rotation.x = -2.2; }
    else if (y > 0.05) { r.body.scale.y = 1; r.legL.rotation.x = -1; r.legR.rotation.x = 0.5; r.armL.rotation.x = r.armR.rotation.x = -2.6; }
    else { r.body.scale.y = 1; r.legL.rotation.x = s * 0.95; r.legR.rotation.x = -s * 0.95; r.armL.rotation.x = -s * 0.85; r.armR.rotation.x = s * 0.85; }
    r.body.position.y = y <= 0.05 && !c.r ? Math.abs(s) * 0.07 : 0;
    g.label.material.opacity = g.off ? 0.35 : 1;
  }
}

// ---- track building from the shared seeded track ----
function mpBuildObs(o) {
  const x = laneX(o.lane), L = o.z1 - o.z0;
  let ob;
  if (o.type === 'low') { ob = { type: 'low', lane: o.lane, x, w: 2.0, y0: 0, y1: 1.0, hard: false, mesh: makeLowBarrier() }; ob.mesh.position.set(x, 0, -(o.z0 + 0.15)); }
  else if (o.type === 'high') { ob = { type: 'high', lane: o.lane, x, w: 2.0, y0: 1.35, y1: 2.75, hard: false, mesh: makeHighBarrier() }; ob.mesh.position.set(x, 0, -(o.z0 + 0.15)); }
  else { ob = { type: 'train', lane: o.lane, x, w: TRAIN_W, y0: 0, y1: TRAIN_H - TOP_SNAP, walkTop: TRAIN_H, ramp: false, train: true, vz: 0, hard: true, mesh: makeTrain(L, false, false) }; ob.mesh.position.set(x, 0, -o.z0); }
  ob.zMin = -o.z1; ob.zMax = -o.z0; ob.prevZMax = ob.zMax;
  scene.add(ob.mesh); obstacles.push(ob);
}
function mpSpawn() {
  const T = MP.track; if (!T) return;
  const lim = SPAWN_AHEAD - G.pz;
  while (MP.oi < T.obs.length && T.obs[MP.oi].z0 < lim) mpBuildObs(T.obs[MP.oi++]);
  while (MP.ci < T.coins.length && T.coins[MP.ci].z < lim) { const c = T.coins[MP.ci++]; addCoin(laneX(c.lane), c.y, -c.z); }
  if (!MP.finish && lim >= MP.length) {
    const g = new THREE.Group(), m = MC(0xffffff, 0xcccccc);
    for (const s of [-1, 1]) g.add(box(m, 0.4, 6.4, 0.4, s * 4.6, 3.2, 0, false));
    g.add(box(m, 9.6, 1.2, 0.4, 0, 6.2, 0, false)); g.add(box(MC(0x111111), 9.4, 0.04, 1.4, 0, 0.03, 0, false)); g.add(box(MC(0xffcf3a, 0xffcf3a), 9.6, 0.5, 0.45, 0, 6.2, 0, false));
    g.position.z = -MP.length; scene.add(g); MP.finish = g;
  }
}

// ---- match flow ----
function mpCount(m) {
  const el = $('countdown');
  if (m.n === 3 || m.resumed || !MP.active) {
    MP.active = true; MP.length = m.length; MP.track = makeTrack(m.seed, m.length); MP.oi = MP.ci = 0;
    applyCity(m.city); resetGame(); G.state = 'menu'; show(null);
    for (const g of MP.ghosts.values()) scene.remove(g.rig.root);
    MP.ghosts.clear();
    for (const p of MP.room?.players || []) if (p.id !== MP.me) MP.ghosts.set(p.id, makeGhost(p));
    $('mp-hud').classList.remove('hidden');
  }
  if (m.n > 0) { el.textContent = m.n; el.classList.remove('hidden'); el.style.animation = 'none'; void el.offsetWidth; el.style.animation = ''; beep(440, 0.12, 'square', 0.05); }
}
function mpGo(m) {
  $('countdown').classList.add('hidden');
  G.state = 'playing'; MP.racing = true; beep(880, 0.3, 'square', 0.06, 1.5);
}
function mpSnap(m) {
  const now = performance.now();
  MP.snap = m.p;
  let mine = null;
  for (const p of m.p) {
    if (p.id === MP.me) { mine = p; continue; }
    const g = MP.ghosts.get(p.id); if (!g) continue;
    g.buf.push({ t: now, z: p.z, y: p.y, lane: p.lane, r: p.r, st: p.st }); if (g.buf.length > 20) g.buf.shift();
    g.off = !p.on;
  }
  if (!mine || !MP.racing) return;
  MP.mine = mine; G.score = mine.sc; G.coins = mine.c;
  if (mine.st === 2 && G.state === 'playing') { MP.force = true; crash(); MP.force = false; G.crashTimer = 1e9; }
  else if (mine.st !== 2 && G.state === 'crashed') {
    Object.assign(G, { state: 'playing', crashTimer: 0, vy: 0, py: 0, grounded: true, rollTimer: 0, lane: mine.lane, pz: -mine.z, speed: mine.v });
    runner.root.rotation.set(0, 0, 0);
  }
  if (mine.st === 1 && G.stumbleTimer <= 0 && G.state === 'playing') { MP.force = true; stumble(); MP.force = false; }
  if (mine.st === 0) G.stumbleTimer = 0;
  if (G.state === 'playing') {
    const diff = mine.z + G.speed * (net.rtt / 2000) - -G.pz;
    if (Math.abs(diff) > 5) G.pz = -(mine.z + G.speed * (net.rtt / 2000)); else G.pz -= diff * 0.08;
    if (mine.lane !== G.lane) { if (++MP.mismatch > 4) { G.lane = mine.lane; MP.mismatch = 0; } } else MP.mismatch = 0;
  }
  if (now - MP.boardAt > 250) { MP.boardAt = now; mpBoard(m.p, mine); }
}
function mpBoard(list, mine) {
  $('mp-rank').textContent = `${mine.k}/${list.length}`;
  $('mp-prog').style.width = Math.min(100, (mine.z / MP.length) * 100) + '%';
  const board = $('mp-board'); board.replaceChildren();
  for (const p of [...list].sort((a, b) => a.k - b.k)) {
    const info = MP.room?.players.find((q) => q.id === p.id); if (!info) continue;
    const d = document.createElement('div'); if (p.id === MP.me) d.className = 'me';
    const dot = document.createElement('i'); dot.style.background = info.color;
    const n = document.createElement('span'); n.textContent = `${p.k}. ${info.name}`;
    const e = document.createElement('em'); e.textContent = p.f ? 'FIN' : Math.floor(p.z) + 'm';
    d.append(dot, n, e); board.append(d);
  }
}
function mpResults(m) {
  MP.racing = false; G.state = 'over';
  const mine = MP.mine; if (mine) { save.coins += mine.c; persist(); }
  const box = $('res-list'); box.replaceChildren();
  for (const r of m.rows) {
    const d = document.createElement('div'); d.className = 'prow' + (r.id === MP.me ? ' me' : ''); d.style.setProperty('--c', r.color);
    const dot = document.createElement('i'), n = document.createElement('b'), s = document.createElement('span');
    n.textContent = `${r.rank}. ${r.name}`;
    s.textContent = `${r.finished ? r.time + ' s' : r.dist + ' m (DNF)'} · ${r.score} pts · ${r.coins} coins`;
    d.append(dot, n, s); box.append(d);
  }
  const host = MP.room?.host === MP.me;
  $('res-lobby').disabled = !host;
  $('res-lobby').textContent = host ? 'Rematch (back to lobby)' : 'Waiting for host…';
  mpMsg('res-msg', '');
  $('mp-hud').classList.add('hidden');
  show('mpres');
}

// ---- graphics presets ----
const GFX = ['Low', 'Medium', 'High', 'Ultra'];
function applyGfx() {
  const q = Math.max(0, GFX.indexOf(save.gfx)), dpr = window.devicePixelRatio || 1;
  renderer.setPixelRatio([0.7, 1, Math.min(dpr, 1.5), Math.min(dpr, 2)][q]);
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.shadowMap.enabled = q > 0;
  sun.castShadow = q > 0;
  const size = [512, 1024, 2048, 4096][q];
  if (sun.shadow.mapSize.x !== size) { sun.shadow.map?.dispose(); sun.shadow.map = null; sun.shadow.mapSize.set(size, size); }
  scene.traverse((o) => { if (o.material) (Array.isArray(o.material) ? o.material : [o.material]).forEach((m) => (m.needsUpdate = true)); });
  $('gfx-btn').textContent = `Graphics: ${GFX[q]}`;
}
$('gfx-btn').addEventListener('click', () => { save.gfx = GFX[(GFX.indexOf(save.gfx) + 1) % 4]; persist(); applyGfx(); });

applyChar();
applyCity(save.city);
applyGfx();
resetGame();
show('menu');
const qs = new URLSearchParams(location.search);
if (qs.get('room')) { goto.mp(); $('mp-code').value = qs.get('room').toUpperCase().slice(0, 5); if (qs.get('server')) $('mp-server').value = qs.get('server'); }
setTimeout(() => {
  ui.loading.classList.add('done');
  setTimeout(() => ui.loading.remove(), 600);
}, 1600);
requestAnimationFrame(frame);

// Small debug handle (handy for testing in the console)
window.__game = { G, obstacles, coins, start: startGame, MP, net, applyCity, CITIES, save, move, jump, roll, CONFIG };
