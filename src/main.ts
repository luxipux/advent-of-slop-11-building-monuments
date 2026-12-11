import * as THREE from 'three';
import * as audio from './audio';
import { box, clip, geometry, jitter, solidCenter, v, voronoi, type Solid, type V } from './geometry';
import { engravingTexture, marble, plaque } from './materials';
import './style.css';

const app = document.querySelector<HTMLElement>('#app');
if (app === null) throw new Error('Missing #app in index.html');

const isMac = /Mac|iPhone|iPad/.test(navigator.platform);
const shortcut = isMac ? '⌘Z' : 'Ctrl+Z';

app.innerHTML = `
  <canvas id="stage" aria-label="A block of marble. Click it to carve."></canvas>
  <header>
    <h1>Monument to Ctrl+Z</h1>
    <div class="progress"><i></i></div>
    <p class="percent">0% revealed</p>
  </header>
  <div class="cue" role="status"></div>
  <section class="finale" aria-live="polite">
    <p class="inscription">To the one who never asked:<br />“Are you sure?”</p>
    <p class="tally"></p>
  </section>
  <button class="demolish" type="button">Demolish monument</button>
  <p class="even">Even that.</p>
  <footer>
    <p class="count"></p>
    <button class="undo" type="button"><span class="arrow">↶</span> Undo <kbd>${shortcut}</kbd></button>
    <p class="hint"></p>
  </footer>
  <button class="mute" type="button" aria-pressed="false" aria-label="Mute sound">🔊</button>
`;
const $ = <T extends HTMLElement>(s: string) => app.querySelector<T>(s)!;
const canvas = $<HTMLCanvasElement>('#stage');
const ui = {
  bar: $('.progress i'),
  percent: $('.percent'),
  cue: $('.cue'),
  finale: $('.finale'),
  tally: $('.tally'),
  demolish: $<HTMLButtonElement>('.demolish'),
  even: $('.even'),
  count: $('.count'),
  undo: $<HTMLButtonElement>('.undo'),
  hint: $('.hint'),
  mute: $<HTMLButtonElement>('.mute'),
};

// ───────────────────────── Scene ─────────────────────────

const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;

const scene = new THREE.Scene();
const dayBg = new THREE.Color(0x2b2622);
const nightBg = new THREE.Color(0x0e0b09);
scene.background = dayBg.clone();
scene.fog = new THREE.Fog(dayBg.clone(), 22, 48);
const camera = new THREE.PerspectiveCamera(30, 1, 0.1, 100);

const hemi = new THREE.HemisphereLight(0xfff3e2, 0x3a2d22, 1.05);
const sun = new THREE.DirectionalLight(0xfff0da, 2.1);
sun.position.set(-4.5, 8, 6);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
Object.assign(sun.shadow.camera, { left: -7, right: 7, top: 7, bottom: -4, near: 1, far: 22 });
sun.shadow.bias = -0.0004;
sun.shadow.normalBias = 0.02;
sun.shadow.radius = 4;
const rim = new THREE.DirectionalLight(0x9fb8e0, 0.8);
rim.position.set(5, 4, -5);
const spot = new THREE.SpotLight(0xffd9a0, 0, 20, 0.42, 0.7, 1.2);
spot.position.set(0.6, 8.5, 4.2);
spot.target.position.set(0, 1.7, 0);
scene.add(hemi, sun, rim, spot, spot.target);

const floorMaterial = new THREE.MeshStandardMaterial({ color: 0x4a4038, roughness: 0.95 });
const floor = new THREE.Mesh(new THREE.CircleGeometry(40, 64), floorMaterial);
floor.rotation.x = -Math.PI / 2;
floor.receiveShadow = true;
scene.add(floor);

const shadowed = <T extends THREE.Mesh>(m: T): T => {
  m.castShadow = true;
  m.receiveShadow = true;
  scene.add(m);
  return m;
};

// ───────────────────────── Pedestal ─────────────────────────

const TOP = 1.25;
const stone = marble({ base: 0x8d857a, vein: 0x4c453e, veinStrength: 0.7, roughness: 0.75, scar: 0xb9b0a2 });

function still(solid: Solid, material: THREE.Material): THREE.Mesh {
  const c = solidCenter(solid);
  const m = shadowed(new THREE.Mesh(geometry(solid, c, { scar: 0.035 }), material));
  m.position.copy(c);
  return m;
}

still(box(v(-2.75, 0, -1.1), v(2.75, 0.17, 1.1)), stone);
still(box(v(-2.35, 0.17, -0.9), v(2.35, 1.07, 0.9)), stone);

const brass = plaque();
const plaqueMesh = shadowed(
  new THREE.Mesh(
    new THREE.BoxGeometry(2.96, 0.74, 0.05),
    [0, 1, 2, 3, 4, 5].map((i) =>
      i === 4
        ? new THREE.MeshStandardMaterial({ map: brass.texture, roughness: 0.42, metalness: 0.35, emissive: 0xffffff, emissiveMap: brass.texture, emissiveIntensity: 0.12 })
        : new THREE.MeshStandardMaterial({ color: 0x6e5428, roughness: 0.4, metalness: 0.6 }),
    ),
  ),
);
plaqueMesh.position.set(0, 0.62, 0.92);

// ───────────────────────── Pieces that can break off ─────────────────────────

type State = 'home' | 'falling' | 'rest' | 'returning';
type Kind = 'chunk' | 'shard' | 'fragment';

type Body = {
  kind: Kind;
  owner: string;
  mesh: THREE.Mesh;
  material: THREE.Material;
  glow: THREE.Material;
  home: V;
  radius: number;
  state: State;
  vel: V;
  spin: V;
  age: number;
  track: { t: number; p: V; q: THREE.Quaternion }[];
  flight?: { t: number; delay: number; length: number; done: () => void };
  /** Loosened by a blow next to it: it gives way to the next one nearby. */
  cracked: boolean;
};

const bodies: Body[] = [];

function glowOf(m: THREE.MeshStandardMaterial): THREE.MeshStandardMaterial {
  const g = m.clone();
  g.onBeforeCompile = m.onBeforeCompile;
  g.customProgramCacheKey = m.customProgramCacheKey;
  g.emissive.set(0xffb23c);
  g.emissiveIntensity = 0.32;
  return g;
}

function makeBody(kind: Kind, owner: string, solid: Solid, material: THREE.Material, glow: THREE.Material, rough = 0): Body {
  const c = solidCenter(solid);
  const mesh = shadowed(new THREE.Mesh(geometry(solid, c, { rough, scar: kind === 'chunk' ? 0 : 0.035 }), material));
  mesh.position.copy(c);
  const radius = mesh.geometry.boundingSphere!.radius;
  const b: Body = { kind, owner, mesh, material, glow, home: c, radius, state: 'home', vel: v(0, 0, 0), spin: v(0, 0, 0), age: 0, track: [], cracked: false };
  bodies.push(b);
  return b;
}

/** Cuts the given corners off a solid; what is left is the core. */
function withShards(solid: Solid, cuts: { n: V; at: V; depth: number }[]): { core: Solid; shards: Solid[] } {
  let core = solid;
  const shards: Solid[] = [];
  for (const { n, at, depth } of cuts) {
    const nn = n.clone().normalize();
    const d = nn.dot(at) - depth;
    const shard = clip(core, nn.clone().negate(), -d, 'cut');
    const rest = clip(core, nn, d, 'cut');
    if (!shard || !rest || shard === core) continue;
    shards.push(shard);
    core = rest;
  }
  return { core, shards };
}

type Part = { name: string; core: THREE.Mesh; fragments: Body[] };
const parts: Part[] = [];
/** Meshes that break something when the chisel hits them. */
const fragile = new Map<THREE.Object3D, string>();
const shards: Body[] = [];

function addPart(name: string, solid: Solid, cuts: Parameters<typeof withShards>[1], material: THREE.MeshStandardMaterial, fragmentSeeds: V[]): void {
  const glow = glowOf(material);
  const { core, shards: pieces } = withShards(solid, cuts);
  const coreMesh = still(core, material);
  fragile.set(coreMesh, name);
  for (const s of pieces) {
    const b = makeBody('shard', name, s, material, glow);
    fragile.set(b.mesh, name);
    shards.push(b);
  }
  const fragments: Body[] = [];
  if (fragmentSeeds.length) {
    for (const cell of voronoi(core, fragmentSeeds)) {
      if (!cell) continue;
      const b = makeBody('fragment', name, cell, material, glow);
      b.mesh.visible = false;
      fragments.push(b);
    }
  }
  parts.push({ name, core: coreMesh, fragments });
}

let seed = 11;
const random = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
const between = (a: number, b: number) => a + Math.random() * (b - a);

const KEY_H = 1.68;
const KEY_D = 0.84;

function keycap(label: string, cx: number, w: number, fragmentCount: [number, number]): void {
  const cy = TOP + KEY_H / 2;
  const front = KEY_D / 2;
  const t = 0.16;
  let s = box(v(cx - w / 2, TOP, -front), v(cx + w / 2, TOP + KEY_H, front));
  const plane = (n: V, through: V) => {
    const nn = n.normalize();
    s = clip(s, nn, nn.dot(through))!;
  };
  // Tapered sides, bevelled front edges and soft corners.
  for (const sx of [-1, 1]) plane(v(sx, 0, t), v(cx + (sx * w) / 2, cy, -front));
  plane(v(0, 1, t), v(cx, TOP + KEY_H, -front));
  const faceX = w / 2 - t * KEY_D;
  const faceTop = TOP + KEY_H - t * KEY_D;
  for (const sx of [-1, 1]) plane(v(sx, 0, 1), v(cx + sx * (faceX - 0.06), cy, front));
  plane(v(0, 1, 1), v(cx, faceTop - 0.06, front));
  plane(v(0, -1, 1), v(cx, TOP + 0.08, front));
  for (const sx of [-1, 1]) {
    plane(v(sx, 1, 0), v(cx + sx * (w / 2 - 0.2), TOP + KEY_H - 0.06, 0));
    plane(v(sx, 0, -1), v(cx + sx * (w / 2 - 0.1), cy, -front));
  }

  const texW = w - 0.3;
  const texH = KEY_H - 0.22;
  const map = engravingTexture(label, texW, texH);
  const material = marble({
    base: 0xf1ede4,
    vein: 0x7d8189,
    veinStrength: 0.85,
    roughness: 0.32,
    scar: 0xfffaf0,
    engraving: { map, rect: new THREE.Vector4(cx - texW / 2, TOP + 0.08, texW, texH), front },
  });

  const L = cx - w / 2;
  const R = cx + w / 2;
  const H = TOP + KEY_H;
  const cuts = [
    { n: v(1, 1, 0.25), at: v(R - 0.17, H - 0.12, 0.2), depth: 0.3 },
    { n: v(-1, 1, 0.55), at: v(L + 0.2, H - 0.16, front - 0.1), depth: 0.27 },
    { n: v(-1, -0.7, 0.8), at: v(L + 0.15, TOP + 0.1, front - 0.08), depth: 0.32 },
    { n: v(1, -0.15, 0.9), at: v(R - 0.2, TOP + 0.55, front - 0.05), depth: 0.19 },
  ];
  const seeds: V[] = [];
  const [cols, rows] = fragmentCount;
  for (let i = 0; i < cols; i++)
    for (let j = 0; j < rows; j++)
      seeds.push(v(L + ((i + 0.2 + random() * 0.6) / cols) * w, TOP + ((j + 0.2 + random() * 0.6) / rows) * KEY_H, (random() - 0.5) * 0.5));
  addPart(label, s, cuts, material, seeds);
}

keycap('Ctrl', -0.84, 2.36, [5, 3]);
keycap('Z', 1.27, 1.54, [3, 3]);

addPart(
  'pedestal',
  box(v(-2.55, 1.07, -1), v(2.55, TOP, 1)),
  [
    { n: v(-1, 0.5, 1), at: v(-2.55, TOP, 1), depth: 0.27 },
    { n: v(1, 0.7, 1), at: v(2.55, TOP, 1), depth: 0.3 },
  ],
  stone,
  [],
);

// ───────────────────────── The rough block ─────────────────────────

const rough = marble({ base: 0xc9c2b4, vein: 0x77706a, veinStrength: 0.75, roughness: 0.92, scar: 0xd9d2c4 });
const roughDark = marble({ base: 0xbab2a3, vein: 0x6c665f, veinStrength: 0.75, roughness: 0.95, scar: 0xcdc5b6 });
const roughGlow = glowOf(rough);

const BLOCK = { x: 2.32, y0: TOP + 0.005, y1: TOP + 2.02, z: 0.74 };
const seeds: V[] = [];
function layer(cols: number, rows: number, z: number): void {
  for (let i = 0; i < cols; i++)
    for (let j = 0; j < rows; j++)
      seeds.push(
        v(
          -BLOCK.x + ((i + 0.18 + random() * 0.64) / cols) * BLOCK.x * 2,
          BLOCK.y0 + ((j + 0.18 + random() * 0.64) / rows) * (BLOCK.y1 - BLOCK.y0),
          z + (random() - 0.5) * 0.22,
        ),
      );
}
// Small stones in front, so the hole has the shape of where you hit.
const FRONT_COUNT = 128;
layer(16, 8, 0.37);
layer(6, 3, -0.37);
const chunks = voronoi(box(v(-BLOCK.x, BLOCK.y0, -BLOCK.z), v(BLOCK.x, BLOCK.y1, BLOCK.z)), seeds).map((cell, i) =>
  makeBody('chunk', i < FRONT_COUNT ? 'front' : 'back', cell!, i % 3 === 0 ? roughDark : rough, roughGlow, 0.032),
);
const frontChunks = chunks.filter((c) => c.owner === 'front');
const crackedRough = marble({ base: 0xc9c2b4, vein: 0x77706a, veinStrength: 0.75, roughness: 0.92, scar: 0xd9d2c4, cracked: true });
/** The same stone, faintly lit: the chunk under the chisel. */
function aimedOf(m: THREE.MeshStandardMaterial): THREE.MeshStandardMaterial {
  const g = glowOf(m);
  g.emissive.set(0xffdfae);
  g.emissiveIntensity = 0.28;
  return g;
}
const aimed = new Map<THREE.Material, THREE.Material>([rough, roughDark, crackedRough].map((m) => [m, aimedOf(m)]));
const lookOf = (b: Body): THREE.Material => (b.cracked ? crackedRough : b.material);
const backChunks = chunks.filter((c) => c.owner === 'back');
/** A back chunk hides behind the monument, so it falls once the chunks in front of it are gone. */
const covers = new Map<Body, Body[]>(
  backChunks.map((back) => {
    const near = [...frontChunks].sort((a, b) => flat(a.home, back.home) - flat(b.home, back.home));
    return [back, near.slice(0, 8)];
  }),
);
function flat(a: V, b: V): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

// ───────────────────────── Dust and glints ─────────────────────────

function dotTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d')!;
  const r = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  r.addColorStop(0, 'rgba(255,255,255,1)');
  r.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = r;
  g.fillRect(0, 0, 64, 64);
  return new THREE.CanvasTexture(c);
}
const dot = dotTexture();

function points(n: number, size: number, color: number, opacity: number) {
  const array = new Float32Array(n * 3).fill(-50);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(array, 3));
  const material = new THREE.PointsMaterial({ map: dot, size, color, transparent: true, opacity, depthWrite: false });
  const p = new THREE.Points(g, material);
  p.frustumCulled = false;
  scene.add(p);
  return { array, g, material };
}

/** Two sizes of dust: fine grit and soft clouds that hang in the air. */
function dustCloud(count: number, size: number, opacity: number) {
  const cloud = points(count, size, 0xe9e2d4, opacity);
  const grains = Array.from({ length: count }, () => ({ v: v(0, 0, 0), life: 0 }));
  return { ...cloud, grains, opacity, next: 0 };
}
const grit = dustCloud(1100, 0.065, 0.75);
const haze = dustCloud(450, 0.24, 0.24);
const dustClouds = [grit, haze];

function puff(at: V, count: number, force: number, normal?: V): void {
  for (let i = 0; i < count; i++) {
    const cloud = i % 3 === 0 ? haze : grit;
    const k = (cloud.next = (cloud.next + 1) % cloud.grains.length);
    cloud.array.set([at.x + between(-0.07, 0.07), at.y + between(-0.07, 0.07), at.z + between(-0.04, 0.1)], k * 3);
    const d = cloud.grains[k]!;
    d.v.set(between(-1, 1), between(-0.5, 1), between(-0.4, 1)).multiplyScalar(force * (cloud === haze ? 0.6 : 1));
    if (normal) d.v.addScaledVector(normal, between(0.3, 1.3) * force);
    d.life = cloud === haze ? between(1.6, 3.4) : between(0.7, 2.2);
  }
}

// Tiny jagged chips that spray from the tip of the chisel.
const SPLINTERS = 110;
const chipShape = new THREE.TetrahedronGeometry(0.036);
const chipPoints = chipShape.getAttribute('position');
for (let i = 0; i < chipPoints.count; i++) {
  const p = jitter(v(chipPoints.getX(i), chipPoints.getY(i), chipPoints.getZ(i)), 0.014);
  chipPoints.setXYZ(i, p.x, p.y, p.z);
}
chipShape.computeVertexNormals();
const splinterMesh = new THREE.InstancedMesh(chipShape, new THREE.MeshStandardMaterial({ color: 0xece5d8, roughness: 0.7, flatShading: true }), SPLINTERS);
splinterMesh.frustumCulled = false;
splinterMesh.castShadow = true;
scene.add(splinterMesh);
const splinters = Array.from({ length: SPLINTERS }, () => ({ p: v(0, -50, 0), v: v(0, 0, 0), r: new THREE.Euler(), spin: v(0, 0, 0), size: 1, life: 0 }));
let splinterNext = 0;
const placing = new THREE.Object3D();
function place(i: number, size: number): void {
  const s = splinters[i]!;
  placing.position.copy(s.p);
  placing.rotation.copy(s.r);
  placing.scale.setScalar(size);
  placing.updateMatrix();
  splinterMesh.setMatrixAt(i, placing.matrix);
  splinterMesh.instanceMatrix.needsUpdate = true;
}
for (let i = 0; i < SPLINTERS; i++) place(i, 0);

function spray(at: V, normal: V): void {
  const count = Math.round(between(8, 14));
  for (let i = 0; i < count; i++) {
    const s = splinters[(splinterNext = (splinterNext + 1) % SPLINTERS)]!;
    s.p.copy(at).addScaledVector(normal, 0.04);
    s.v.set(between(-0.55, 0.55), between(-0.4, 0.75), between(-0.55, 0.55)).add(normal).normalize().multiplyScalar(between(1.6, 4.2));
    s.r.set(between(0, 6), between(0, 6), between(0, 6));
    s.spin.set(between(-18, 18), between(-18, 18), between(-18, 18));
    s.size = between(0.55, 1.5);
    s.life = between(1, 1.3);
  }
}

function moveSplinters(dt: number): void {
  for (let i = 0; i < SPLINTERS; i++) {
    const s = splinters[i]!;
    if (s.life <= 0) continue;
    s.life -= dt;
    s.v.y -= 9.5 * dt;
    s.p.addScaledVector(s.v, dt);
    s.r.x += s.spin.x * dt;
    s.r.y += s.spin.y * dt;
    s.r.z += s.spin.z * dt;
    const onPedestal = Math.abs(s.p.x) < 2.55 && Math.abs(s.p.z) < 1 && s.p.y > 1.07;
    const ground = onPedestal ? 1.27 : 0.02;
    if (s.p.y < ground && s.v.y < 0) {
      s.p.y = ground;
      s.v.y *= -0.38;
      s.v.x *= 0.6;
      s.v.z *= 0.6;
      s.spin.multiplyScalar(0.5);
    }
    place(i, s.life > 0 ? s.size * Math.min(1, s.life / 0.35) : 0);
  }
}

// A white-gold flash where steel meets stone.
const sparks = Array.from({ length: 4 }, () => {
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: dot, color: 0xfff0c2, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, depthTest: false }));
  s.visible = false;
  scene.add(s);
  return { s, life: 0, size: 0 };
});
let sparkNext = 0;
function spark(at: V, normal: V, size: number): void {
  const k = sparks[(sparkNext = (sparkNext + 1) % sparks.length)]!;
  k.s.position.copy(at).addScaledVector(normal, 0.05);
  k.life = 1;
  k.size = size;
}

// The chisel: its tip is at the origin and the shaft runs along +Z.
const chisel = new THREE.Group();
const steelLook = new THREE.MeshStandardMaterial({ color: 0xe3e9f0, roughness: 0.28, metalness: 0.6, emissive: 0x3a414a });
const brassLook = new THREE.MeshStandardMaterial({ color: 0xc49a55, roughness: 0.4, metalness: 0.6, emissive: 0x1f1608 });
function chiselPart(g: THREE.BufferGeometry, material: THREE.Material, z: number, flatten = 1): void {
  g.rotateX(Math.PI / 2);
  const m = new THREE.Mesh(g, material);
  m.position.z = z;
  m.scale.y = flatten;
  m.castShadow = true;
  chisel.add(m);
}
chiselPart(new THREE.CylinderGeometry(0.03, 0.05, 0.13, 8), steelLook, 0.065, 0.28); // blade
chiselPart(new THREE.CylinderGeometry(0.03, 0.03, 0.36, 6), steelLook, 0.31);
chiselPart(new THREE.CylinderGeometry(0.044, 0.044, 0.05, 12), brassLook, 0.515);
chiselPart(new THREE.CylinderGeometry(0.036, 0.04, 0.05, 12), steelLook, 0.565);
chisel.scale.setScalar(1.65);
chisel.visible = false;
scene.add(chisel);

const ring = new THREE.Mesh(
  new THREE.RingGeometry(0.07, 0.088, 40),
  new THREE.MeshBasicMaterial({ color: 0xffd98a, transparent: true, opacity: 0.7, depthTest: false, side: THREE.DoubleSide }),
);
ring.renderOrder = 5;
ring.visible = false;
scene.add(ring);

const MOTES = 260;
const motes = points(MOTES, 0.045, 0xffe9c4, 0.55);
for (let i = 0; i < MOTES; i++) motes.array.set([between(-6, 6), between(0.2, 7), between(-3, 4)], i * 3);

const glints: { s: THREE.Sprite; life: number }[] = [];
function glint(at: V, size: number): void {
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: dot, color: 0xffc258, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, depthTest: false }));
  s.position.copy(at);
  s.position.z += 0.5;
  s.scale.setScalar(size);
  scene.add(s);
  glints.push({ s, life: 1 });
}

// ───────────────────────── Game state ─────────────────────────

type Action = { type: 'carve' | 'break' | 'demolish'; bodies: Body[]; loosened?: Body[] };
const history: Action[] = [];
let saves = 0;
let strikes = 0;
let slipped = false;
let firstBreakShown = false;
let unveiled = false;
let demolished = false;
let busy = false;
let gallery = 0;
let shake = 0;
let unveilWait = 0;
let hitstop = 0;

const timers: { t: number; fn: () => void }[] = [];
const later = (t: number, fn: () => void) => timers.push({ t, fn });

const broken = () => history.filter((a) => a.type === 'break').length;
const gone = (b: Body) => b.state === 'falling' || b.state === 'rest';

let cueTimer = 0;
function cue(text: string, seconds = 3.5): void {
  ui.cue.textContent = text;
  ui.cue.classList.toggle('on', text !== '');
  cueTimer = seconds;
}

function refresh(): void {
  const done = chunks.filter(gone).length / chunks.length;
  ui.bar.style.width = `${done * 100}%`;
  ui.percent.textContent = `${Math.floor(done * 100)}% revealed`;
  const line = `Ctrl+Z saved you ${saves} ${saves === 1 ? 'time' : 'times'}.`;
  ui.count.textContent = line;
  ui.tally.textContent = line;
  ui.undo.classList.toggle('urgent', demolished || broken() > 0);
  ui.finale.classList.toggle('on', unveiled && !demolished && !busy);
  ui.demolish.classList.toggle('on', unveiled && !demolished && !busy);
  document.body.classList.toggle('unveiled', unveiled);
  ui.hint.textContent = demolished
    ? 'Oh no. If only there were a way…'
    : unveiled
      ? 'Drag to walk around it.'
      : history.length === 0
        ? 'Click or hold on the marble to carve.'
        : `Hold ${shortcut} to rewind everything.`;
}

function drawPlaque(): void {
  brass.draw(saves, unveiled);
}

function release(b: Body, push: V): void {
  b.state = 'falling';
  b.flight = undefined;
  b.cracked = false;
  b.mesh.material = b.material;
  b.age = 0;
  b.vel.copy(push);
  b.spin.set(between(-5, 5), between(-5, 5), between(-5, 5));
  b.track = [{ t: 0, p: b.mesh.position.clone(), q: b.mesh.quaternion.clone() }];
}

/** Chunks fly sideways so the plaque stays in view. */
function away(b: Body): V {
  const side = Math.sign(b.home.x + between(-0.4, 0.4)) || 1;
  return v(side * between(1, 2.9), between(0.6, 2.4), (b.owner === 'back' ? -1 : 1) * between(0.9, 2.2));
}

function flyBack(b: Body, delay: number, length: number, done: () => void = () => {}): void {
  b.state = 'returning';
  b.flight = { t: 0, delay, length, done };
}

type Impact = { point: V; normal: V };

/** The struck stones burst away from the tip of the chisel. */
function blast(b: Body, hit: Impact): V {
  const out = b.home.clone().sub(hit.point).setZ(0).normalize();
  const side = Math.sign(b.home.x + between(-0.4, 0.4)) || 1;
  const push = hit.normal.clone().multiplyScalar(between(1.3, 2));
  push.addScaledVector(out, between(1.2, 2));
  push.x += side * between(0.4, 1.2);
  push.y += between(0.8, 1.8);
  push.z = THREE.MathUtils.clamp(push.z + 0.8, 1.3, 3.2);
  return push;
}

/** A stone next to the blow cracks and shifts, but holds for now. */
function loosen(b: Body, hit: Impact): void {
  b.cracked = true;
  b.mesh.position.copy(b.home).addScaledVector(hit.normal, 0.02).add(v(0, 0, 0.03));
  b.mesh.rotation.set(between(-0.045, 0.045), between(-0.045, 0.045), between(-0.03, 0.03));
  b.mesh.material = crackedRough;
}

function mend(b: Body): void {
  if (!b.cracked || b.state !== 'home') return;
  b.cracked = false;
  b.mesh.position.copy(b.home);
  b.mesh.quaternion.identity();
  b.mesh.material = b.material;
}

/** Cracks close again once everything has been rewound. */
function heal(): void {
  for (const c of chunks) mend(c);
}

/** How far a blow reaches: stones this close to the tip fly off, a wider ring cracks. */
const BITE = 0.31;
const SHOCK = 0.48;

/** Which stones a blow at `point` takes off and which it only cracks. */
function reach(point: V, struck: Body): { off: Body[]; cracks: Body[] } {
  const off = [struck];
  const cracks: Body[] = [];
  for (const c of frontChunks) {
    if (c === struck || c.state !== 'home') continue;
    const d = flat(c.home, point);
    if (d < BITE || (c.cracked && d < SHOCK)) off.push(c);
    else if (d < SHOCK) cracks.push(c);
  }
  return { off, cracks };
}

function carve(targets: Body[], hit?: Impact, cracks: Body[] = []): void {
  const taken = new Set(targets.filter((b) => b.state === 'home'));
  if (!taken.size) return;
  const stays = (b: Body) => b.state === 'home' && !taken.has(b);
  for (const back of backChunks) if (stays(back) && !covers.get(back)!.some(stays)) taken.add(back);
  // The last few crumbs fall by themselves.
  const left = chunks.filter(stays);
  if (left.length <= 7) for (const b of left) taken.add(b);
  for (const b of taken) {
    const struck = hit && b.owner === 'front' && targets.includes(b);
    release(b, struck ? blast(b, hit) : away(b));
    if (struck) b.spin.multiplyScalar(1.9);
    puff(b.mesh.position, 4, 0.8);
  }
  const loosened = cracks.filter((c) => c.state === 'home' && !c.cracked);
  if (hit) for (const c of loosened) loosen(c, hit);
  history.push({ type: 'carve', bodies: [...taken], loosened });
  audio.chip();
  shake = Math.max(shake, 0.042);
  hitstop = 0.032;
}

function breakOff(shard: Body): void {
  release(shard, v(Math.sign(shard.home.x || 1) * between(0.5, 1.3), between(1, 1.8), between(1.6, 2.4)));
  history.push({ type: 'break', bodies: [shard] });
  puff(shard.mesh.position, 40, 1.3);
  audio.crack();
  shake = 0.11;
  hitstop = 0.035;
  if (!firstBreakShown) {
    firstBreakShown = true;
    cue(`Oops — press ${shortcut}`, 8);
  } else cue('Crack.', 1.4);
}

/** The loose corner of the thing that was hit, never of its neighbour. The pedestal only gives way at a corner. */
function nearestShard(point: V, owner: string): Body | undefined {
  const own = shards.filter((s) => s.state === 'home' && s.owner === owner);
  const nearest = own.sort((a, b) => a.home.distanceTo(point) - b.home.distanceTo(point))[0];
  return owner === 'pedestal' && nearest && nearest.home.distanceTo(point) > 0.5 ? undefined : nearest;
}

/** The chisel goes too deep: it clears the way to a corner of the monument and takes it off. */
function slip(point: V): void {
  const keys = shards.filter((s) => s.state === 'home' && s.owner !== 'pedestal');
  const shard = keys.sort((a, b) => flat(a.home, point) - flat(b.home, point))[0];
  if (!shard) return;
  slipped = true;
  carve(frontChunks.filter((c) => flat(c.home, shard.home) < 0.55));
  breakOff(shard);
}

/** The face of the stone that was hit, pointing out towards the viewer. */
function normalOf(hit: THREE.Intersection): V {
  const n = hit.face ? hit.face.normal.clone().applyQuaternion(hit.object.quaternion) : v(0, 0, 1);
  const toEye = camera.position.clone().sub(hit.point).normalize();
  return n.dot(toEye) < 0 ? n.negate() : n;
}

/** Everything that happens at the tip of the chisel, whatever it hits. */
function impact(hit: Impact): void {
  tool.point.copy(hit.point);
  tool.normal.copy(hit.normal);
  tool.swing = 0;
  tool.linger = 0.45;
  spark(hit.point, hit.normal, 0.5);
  spray(hit.point, hit.normal);
  puff(hit.point, Math.round(between(30, 40)), 0.75, hit.normal);
}

function strike(hit: THREE.Intersection, dragging: boolean): void {
  if (demolished || busy) return;
  const at: Impact = { point: hit.point.clone(), normal: normalOf(hit) };
  const chunk = chunks.find((c) => c.mesh === hit.object);
  if (chunk) {
    impact(at);
    const { off, cracks } = reach(at.point, chunk);
    carve(off, at, cracks);
    strikes++;
    if (!slipped && !firstBreakShown && strikes >= 5) slip(hit.point);
  } else if (!dragging) {
    const owner = fragile.get(hit.object);
    if (!owner) return;
    if (!unveiled) impact(at);
    const shard = unveiled ? undefined : nearestShard(hit.point, owner);
    if (shard) breakOff(shard);
    else audio.chip();
  }
  refresh();
}

function rescued(): void {
  saves++;
  drawPlaque();
  ui.count.classList.remove('bump');
  void ui.count.offsetWidth;
  ui.count.classList.add('bump');
}

function leaveFinale(): void {
  if (!unveiled) return;
  unveiled = false;
  drawPlaque();
}

function revert(action: Action, fast: boolean): void {
  if (action.type === 'demolish') {
    restoreMonument(action);
    return;
  }
  for (const [i, b] of action.bodies.entries()) {
    const length = fast ? 0.34 : action.type === 'break' ? 0.85 : 0.55;
    flyBack(b, i * 0.015, length, () => {
      if (action.type === 'break') {
        glint(b.home, 1.5);
        rescued();
        cue('Saved.', 1.2);
      }
      refresh();
    });
  }
  // Taking a blow back also closes the cracks it made.
  action.loosened?.forEach(mend);
  if (action.type === 'carve') leaveFinale();
  if (fast) audio.unrewind();
  else audio.restore(action.type === 'break' ? 0.82 : 0.5);
}

/** One press: mend the latest break if there is one, otherwise take back the latest strike. */
function undo(): void {
  if (busy) return;
  const top = history.at(-1);
  let index = history.length - 1;
  if (top?.type !== 'demolish') {
    const i = history.map((a) => a.type).lastIndexOf('break');
    if (i >= 0) index = i;
  }
  const [action] = index >= 0 ? history.splice(index, 1) : [];
  if (!action) {
    heal();
    cue('Nothing to undo. The marble is untouched.', 2);
    return;
  }
  cue('', 0);
  revert(action, false);
  if (!history.length) heal();
  refresh();
}

/** Held down: walk back through history, strictly in reverse. */
function rewindStep(): void {
  if (busy) return;
  const action = history.pop();
  if (!action) return;
  revert(action, true);
  if (!history.length) heal();
  refresh();
}

let held = false;
let holdClock = 0;
let holdSteps = 0;
function press(): void {
  if (held) return;
  audio.unlock();
  held = true;
  ui.undo.classList.add('down');
  holdSteps = 0;
  // Undoing the demolition is its own moment; holding on must not rewind past it.
  holdClock = history.at(-1)?.type === 'demolish' || busy ? Infinity : 0.45;
  undo();
}
function lift(): void {
  held = false;
  ui.undo.classList.remove('down');
}

function unveil(): void {
  unveiled = true;
  drawPlaque();
  audio.unveil();
  cue('', 0);
  refresh();
}

function demolish(): void {
  if (!unveiled || demolished || busy) return;
  demolished = true;
  const taken: Body[] = [];
  for (const part of parts) {
    if (!part.fragments.length) continue;
    part.core.visible = false;
    for (const f of part.fragments) {
      f.mesh.visible = true;
      taken.push(f);
    }
  }
  taken.push(...shards.filter((s) => s.state === 'home'));
  for (const b of taken) {
    release(b, v(b.home.x * between(0.2, 0.9), between(-0.2, 2), between(-0.4, 1.2)));
    puff(b.home, 14, 1.4);
  }
  history.push({ type: 'demolish', bodies: taken });
  audio.collapse();
  shake = 0.28;
  cue('', 0);
  refresh();
}

function restoreMonument(action: Action): void {
  busy = true;
  audio.swell(1.9);
  let waiting = action.bodies.length;
  for (const b of action.bodies) {
    // Lowest pieces land first, like building it again.
    const delay = Math.max(0, b.home.y - TOP) * 0.35 + Math.random() * 0.15;
    flyBack(b, delay, 1.2, () => {
      if (--waiting) return;
      for (const part of parts) {
        part.core.visible = true;
        for (const f of part.fragments) f.mesh.visible = false;
      }
      for (const f of action.bodies) {
        if (f.kind !== 'fragment') continue;
        f.state = 'home';
      }
      demolished = false;
      busy = false;
      rescued();
      glint(v(0, 2.1, 0), 6);
      ui.even.classList.add('on');
      later(3.2, () => ui.even.classList.remove('on'));
      refresh();
    });
  }
  refresh();
}

// ───────────────────────── Input ─────────────────────────

const ray = new THREE.Raycaster();
const pointer = new THREE.Vector2();
let yaw = 0;
let pitch = 0;
let parallaxX = 0;
let parallaxY = 0;
let drag: { id: number; mode: 'carve' | 'orbit'; x: number; y: number; clientX: number; clientY: number; clock: number } | null = null;

/** Where the chisel is. `mouse` is the last mouse position over the stage. */
const tool = { point: v(0, 0, 0), normal: v(0, 0, 1), swing: 1, linger: 0 };
let mouse: { x: number; y: number } | null = null;
let aimedChunks: Body[] = [];

/** Lights up exactly the stones the next blow will knock off. */
function aim(next: Body[]): void {
  for (const b of aimedChunks) if (b.state === 'home' && !next.includes(b)) b.mesh.material = lookOf(b);
  aimedChunks = next;
  for (const b of next) b.mesh.material = aimed.get(lookOf(b))!;
}

const forward = v(0, 0, 1);
const lean = v(0.62, 0.42, 0.2);
const facing = new THREE.Quaternion();

function moveTool(dt: number): void {
  const usable = !unveiled && !demolished && !busy && !held && drag?.mode !== 'orbit';
  const at = drag?.mode === 'carve' ? { x: drag.clientX, y: drag.clientY } : mouse;
  const hit = usable && at ? cast(at.x, at.y) : undefined;
  const swinging = tool.swing < 0.12;
  tool.swing += dt;
  if (hit && !swinging) {
    tool.point.copy(hit.point);
    tool.normal.copy(normalOf(hit));
  }
  if (!hit) tool.linger -= dt;
  const shown = usable && (!!hit || tool.linger > 0);
  const under = hit && chunks.find((c) => c.mesh === hit.object);
  aim(under ? reach(hit.point, under).off : []);
  ring.visible = !!hit && !swinging;
  if (ring.visible) {
    ring.position.copy(tool.point).addScaledVector(tool.normal, 0.012);
    ring.lookAt(ring.position.clone().add(tool.normal));
  }
  const appearing = !chisel.visible;
  chisel.visible = shown;
  if (!shown) return;
  // Mostly along the normal, leaning aside so the shaft can be seen.
  const axis = tool.normal.clone().add(lean).normalize();
  facing.setFromUnitVectors(forward, axis);
  if (appearing) chisel.quaternion.copy(facing);
  else chisel.quaternion.slerp(facing, Math.min(1, dt * 18));
  // Snap into the stone in 28 ms, bounce back by 120 ms.
  const HOVER = 0.11;
  const s = tool.swing;
  const k = (s - 0.028) / 0.092;
  const gap = s < 0.028 ? HOVER * (1.6 - (s / 0.028) * 1.6) : s < 0.12 ? HOVER * k + Math.sin(k * Math.PI) * 0.11 : HOVER;
  chisel.position.copy(tool.point).addScaledVector(axis, gap);
}

function cast(clientX: number, clientY: number): THREE.Intersection | undefined {
  const r = canvas.getBoundingClientRect();
  pointer.set(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1);
  ray.setFromCamera(pointer, camera);
  const solid = [...bodies.filter((b) => b.state === 'home' && b.mesh.visible).map((b) => b.mesh), ...parts.filter((p) => p.core.visible).map((p) => p.core)];
  return ray.intersectObjects(solid, false)[0];
}

canvas.addEventListener('pointerdown', (e) => {
  if (e.button !== 0 || drag) return;
  audio.unlock();
  canvas.setPointerCapture(e.pointerId);
  const hit = cast(e.clientX, e.clientY);
  const mode = hit && !unveiled ? 'carve' : 'orbit';
  drag = { id: e.pointerId, mode, x: e.clientX, y: e.clientY, clientX: e.clientX, clientY: e.clientY, clock: 0.16 };
  mouse = e.pointerType === 'mouse' ? { x: e.clientX, y: e.clientY } : null;
  if (mode === 'carve') strike(hit!, false);
});
canvas.addEventListener('pointermove', (e) => {
  if (e.pointerType === 'mouse') {
    mouse = { x: e.clientX, y: e.clientY };
    parallaxX = (e.clientX / innerWidth - 0.5) * 2;
    parallaxY = (e.clientY / innerHeight - 0.5) * 2;
    if (!drag) canvas.style.cursor = cast(e.clientX, e.clientY) && !unveiled ? 'crosshair' : 'grab';
  }
  if (!drag || drag.id !== e.pointerId) return;
  if (drag.mode === 'orbit') {
    yaw = THREE.MathUtils.clamp(yaw - (e.clientX - drag.x) * 0.006, -0.9, 0.9);
    pitch = THREE.MathUtils.clamp(pitch + (e.clientY - drag.y) * 0.003, -0.12, 0.35);
    drag.x = e.clientX;
    drag.y = e.clientY;
  }
  drag.clientX = e.clientX;
  drag.clientY = e.clientY;
});
canvas.addEventListener('pointerleave', () => (mouse = null));
for (const type of ['pointerup', 'pointercancel'] as const)
  canvas.addEventListener(type, (e) => {
    if (drag?.id === e.pointerId) drag = null;
  });

const isZ = (e: KeyboardEvent) => e.code === 'KeyZ' || e.key.toLowerCase() === 'z';
addEventListener('keydown', (e) => {
  if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || !isZ(e)) return;
  e.preventDefault();
  if (!e.repeat) press();
});
addEventListener('keyup', (e) => {
  if (isZ(e) || e.key === 'Control' || e.key === 'Meta') lift();
});
addEventListener('blur', lift);

ui.undo.addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return;
  ui.undo.setPointerCapture(e.pointerId);
  press();
});
for (const type of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) ui.undo.addEventListener(type, lift);
// Enter or Space on the focused button.
ui.undo.addEventListener('click', (e) => {
  if (e.detail === 0) {
    audio.unlock();
    undo();
  }
});
ui.undo.addEventListener('contextmenu', (e) => e.preventDefault());
ui.demolish.addEventListener('click', () => {
  audio.unlock();
  demolish();
});
let muted = false;
ui.mute.addEventListener('click', () => {
  muted = !muted;
  audio.unlock();
  audio.setMuted(muted);
  ui.mute.textContent = muted ? '🔇' : '🔊';
  ui.mute.setAttribute('aria-pressed', String(muted));
});

// ───────────────────────── Frame ─────────────────────────

const GRAVITY = 9.5;
/** Rough marble crumbles smaller as it falls, so the rubble does not bury the monument. */
const sizeAt = (b: Body, age: number) => (b.kind === 'chunk' ? Math.max(0.55, 1 - age * 0.9) : 1);
const turn = new THREE.Quaternion();

function fall(b: Body, dt: number): void {
  b.age += dt;
  const p = b.mesh.position;
  b.vel.y -= GRAVITY * dt;
  p.addScaledVector(b.vel, dt);
  const speed = b.spin.length();
  if (speed > 1e-3) b.mesh.quaternion.premultiply(turn.setFromAxisAngle(b.spin.clone().divideScalar(speed), speed * dt));
  b.mesh.scale.setScalar(sizeAt(b, b.age));
  const r = b.radius * 0.55 * sizeAt(b, b.age);
  // Keep clear of the pedestal: slide off its top, bounce off its sides.
  const overX = 2.75 + r - Math.abs(p.x);
  const overZ = 1.1 + r - Math.abs(p.z);
  if (overX > 0 && overZ > 0 && p.y - r < TOP) {
    if (p.y > TOP - 0.08) {
      if (b.vel.y < -1) audio.clatter(-b.vel.y);
      p.y = TOP + r;
      b.vel.y = Math.abs(b.vel.y) * 0.3;
      b.vel.z += (p.z >= 0 ? 1 : -1) * 9 * dt;
    } else if (overZ < overX) {
      p.z += (p.z >= 0 ? 1 : -1) * overZ;
      b.vel.z = (p.z >= 0 ? 1 : -1) * Math.max(0.4, Math.abs(b.vel.z) * 0.4);
    } else {
      p.x += (p.x >= 0 ? 1 : -1) * overX;
      b.vel.x = (p.x >= 0 ? 1 : -1) * Math.max(0.4, Math.abs(b.vel.x) * 0.4);
    }
  }
  if (p.y < r) {
    p.y = r;
    if (b.vel.y < 0) audio.clatter(-b.vel.y);
    b.vel.y = Math.abs(b.vel.y) * 0.28;
    b.vel.x *= 0.68;
    b.vel.z *= 0.68;
    b.spin.multiplyScalar(0.6);
    if (b.vel.length() < 0.35) b.state = 'rest';
  }
  if (b.age > 5) b.state = 'rest';
  b.track.push({ t: b.age, p: p.clone(), q: b.mesh.quaternion.clone() });
}

function fly(b: Body, dt: number): void {
  const f = b.flight!;
  if (f.delay > 0) {
    f.delay -= dt;
    return;
  }
  b.mesh.material = b.glow;
  f.t += dt;
  const k = Math.min(1, f.t / f.length);
  const eased = k < 0.5 ? 2 * k * k : 1 - (-2 * k + 2) ** 2 / 2;
  // Play the recorded fall backwards.
  const total = b.track.at(-1)!.t;
  const at = total * (1 - eased);
  let i = b.track.length - 1;
  while (i > 0 && b.track[i - 1]!.t >= at) i--;
  const after = b.track[i]!;
  const before = b.track[Math.max(0, i - 1)]!;
  const mix = after.t > before.t ? THREE.MathUtils.clamp((at - before.t) / (after.t - before.t), 0, 1) : 0;
  b.mesh.position.lerpVectors(before.p, after.p, mix);
  b.mesh.quaternion.slerpQuaternions(before.q, after.q, mix);
  b.mesh.position.y += Math.sin(k * Math.PI) * 0.18;
  b.mesh.scale.setScalar(sizeAt(b, at));
  if (k >= 1) {
    b.state = 'home';
    b.flight = undefined;
    b.mesh.position.copy(b.home);
    b.mesh.quaternion.identity();
    b.mesh.scale.setScalar(1);
    b.mesh.material = b.material;
    f.done();
  }
}

let time = 0;
let fit = 12;

function update(dt: number): void {
  moveTool(dt);
  for (const k of sparks) {
    k.life -= dt * 8;
    k.s.visible = k.life > 0;
    k.s.material.opacity = Math.max(0, k.life);
    k.s.scale.setScalar(k.size * (1.35 - Math.max(0, k.life) * 0.55));
  }
  // A few frozen milliseconds after a heavy blow.
  if (hitstop > 0) {
    hitstop -= dt;
    return;
  }
  time += dt;
  for (let i = timers.length - 1; i >= 0; i--) {
    const t = timers[i]!;
    if ((t.t -= dt) <= 0) {
      timers.splice(i, 1);
      t.fn();
    }
  }
  for (const b of bodies) {
    if (b.state === 'falling') fall(b, dt);
    else if (b.state === 'returning') fly(b, dt);
  }

  if (drag?.mode === 'carve' && (drag.clock -= dt) <= 0) {
    drag.clock = 0.16;
    const hit = cast(drag.clientX, drag.clientY);
    if (hit && !unveiled) strike(hit, true);
  }
  if (held && (holdClock -= dt) <= 0) {
    holdClock = Math.max(0.045, 0.14 - holdSteps++ * 0.006);
    rewindStep();
  }

  if (!unveiled && !held && chunks.every(gone)) {
    if (broken() === 0) {
      if ((unveilWait += dt) > 1.1) unveil();
    } else if (cueTimer <= 0) cue(`Almost there — press ${shortcut} to mend the monument.`, 4);
  } else unveilWait = 0;
  if (cueTimer > 0 && (cueTimer -= dt) <= 0) ui.cue.classList.remove('on');

  for (const cloud of dustClouds) {
    for (const [i, d] of cloud.grains.entries()) {
      if (d.life <= 0) continue;
      d.life -= dt;
      // Quick burst, then a slow drift down.
      d.v.multiplyScalar(Math.max(0, 1 - 3 * dt));
      d.v.y -= 0.22 * dt;
      cloud.array[i * 3]! += d.v.x * dt;
      cloud.array[i * 3 + 1] = d.life <= 0 ? -50 : Math.max(0.03, cloud.array[i * 3 + 1]! + d.v.y * dt);
      cloud.array[i * 3 + 2]! += d.v.z * dt;
    }
    cloud.g.attributes.position!.needsUpdate = true;
  }
  moveSplinters(dt);
  for (let i = 0; i < MOTES; i++) {
    motes.array[i * 3]! += Math.sin(time * 0.3 + i) * 0.04 * dt;
    motes.array[i * 3 + 1]! -= (0.05 + (i % 5) * 0.012) * dt;
    if (motes.array[i * 3 + 1]! < 0) motes.array[i * 3 + 1] = 7;
  }
  motes.g.attributes.position!.needsUpdate = true;

  for (let i = glints.length - 1; i >= 0; i--) {
    const g = glints[i]!;
    g.life -= dt * 1.7;
    g.s.material.opacity = Math.max(0, g.life) * 0.7;
    if (g.life <= 0) {
      scene.remove(g.s);
      g.s.material.dispose();
      glints.splice(i, 1);
    }
  }

  // Into the gallery: the room goes dark and one warm light stays on.
  gallery += ((unveiled ? 1 : 0) - gallery) * Math.min(1, dt * 1.6);
  hemi.intensity = 1.05 - gallery * 0.7;
  sun.intensity = 2.1 - gallery * 1.2;
  spot.intensity = gallery * 75;
  (scene.background as THREE.Color).lerpColors(dayBg, nightBg, gallery);
  scene.fog!.color.copy(scene.background as THREE.Color);
  for (const cloud of dustClouds) cloud.material.opacity = cloud.opacity * (1 - gallery * 0.4);

  shake *= Math.exp(-6 * dt);
  const a = yaw + parallaxX * 0.07 + (unveiled && !drag ? Math.sin(time * 0.25) * 0.09 : 0);
  const e = 0.17 + pitch - parallaxY * 0.03;
  const dist = fit * (1 - gallery * 0.04);
  camera.position.set(Math.sin(a) * Math.cos(e) * dist, 1.75 + Math.sin(e) * dist, Math.cos(a) * Math.cos(e) * dist);
  camera.position.x += between(-shake, shake);
  camera.position.y += between(-shake, shake);
  camera.lookAt(0, 1.42, 0);
}

function resize(): void {
  renderer.setSize(innerWidth, innerHeight, false);
  camera.aspect = innerWidth / innerHeight;
  const tan = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
  const portrait = camera.aspect < 0.8;
  fit = Math.max(2.7 / tan, (portrait ? 2.75 : 3.3) / (tan * camera.aspect)) + 0.8;
  scene.fog = new THREE.Fog((scene.background as THREE.Color).clone(), fit + 8, fit + 32);
  camera.far = fit + 60;
  camera.updateProjectionMatrix();
}
addEventListener('resize', resize);
resize();
drawPlaque();
refresh();

let last = performance.now();
function frame(now: number): void {
  const dt = Math.min(0.05, (now - last) / 1000);
  last = now;
  update(dt);
  renderer.render(scene, camera);
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

// Only in `pnpm dev`: lets a test drive the page without waiting in real time. Not part of the build.
if (import.meta.env.DEV) {
  Object.assign(window, {
    monument: {
      step(seconds: number) {
        for (let t = 0; t < seconds; t += 1 / 60) update(1 / 60);
        renderer.render(scene, camera);
      },
      state: () => ({ saves, strikes, unveiled, demolished, busy, broken: broken(), history: history.length, chunksLeft: chunks.filter((c) => !gone(c)).length, cracked: chunks.filter((c) => c.cracked).length }),
      /** Screen position of a chunk that can be clicked right now. */
      target() {
        const r = canvas.getBoundingClientRect();
        for (const c of chunks.filter((c) => c.state === 'home')) {
          for (const dz of [0.3, 0.15, 0]) {
            const p = c.home.clone().add(v(0, 0, dz)).project(camera);
            const x = r.left + ((p.x + 1) / 2) * r.width;
            const y = r.top + ((1 - p.y) / 2) * r.height;
            if (cast(x, y)?.object === c.mesh) return { x, y };
          }
        }
        return null;
      },
    },
  });
}
