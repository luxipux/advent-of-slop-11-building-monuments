// Convex solids that can be cut by planes: the rough block, the keycaps and every shard are made of these.
import * as THREE from 'three';

export type V = THREE.Vector3;
export type FaceKind = 'skin' | 'cut';
export type Face = { pts: V[]; kind: FaceKind };
export type Solid = Face[];

export const v = (x: number, y: number, z: number): V => new THREE.Vector3(x, y, z);

export function box(min: V, max: V): Solid {
  const p = (x: number, y: number, z: number) => v(x ? max.x : min.x, y ? max.y : min.y, z ? max.z : min.z);
  const f = (...pts: V[]): Face => ({ pts, kind: 'skin' });
  return [
    f(p(0, 0, 1), p(1, 0, 1), p(1, 1, 1), p(0, 1, 1)),
    f(p(1, 0, 0), p(0, 0, 0), p(0, 1, 0), p(1, 1, 0)),
    f(p(1, 0, 1), p(1, 0, 0), p(1, 1, 0), p(1, 1, 1)),
    f(p(0, 0, 0), p(0, 0, 1), p(0, 1, 1), p(0, 1, 0)),
    f(p(0, 1, 1), p(1, 1, 1), p(1, 1, 0), p(0, 1, 0)),
    f(p(0, 0, 0), p(1, 0, 0), p(1, 0, 1), p(0, 0, 1)),
  ];
}

/** Keeps the part where n·p <= d. The new face closing the hole gets `kind`. */
export function clip(solid: Solid, n: V, d: number, kind: FaceKind = 'skin'): Solid | null {
  const out: Solid = [];
  const rim: V[] = [];
  let removed = false;
  for (const face of solid) {
    const pts: V[] = [];
    for (let i = 0; i < face.pts.length; i++) {
      const a = face.pts[i]!;
      const b = face.pts[(i + 1) % face.pts.length]!;
      const da = n.dot(a) - d;
      const db = n.dot(b) - d;
      if (da <= 1e-6) pts.push(a);
      else removed = true;
      if (Math.abs(da) <= 1e-6) rim.push(a);
      if ((da < -1e-6 && db > 1e-6) || (da > 1e-6 && db < -1e-6)) {
        const hit = a.clone().lerp(b, da / (da - db));
        pts.push(hit);
        rim.push(hit);
      }
    }
    if (pts.length >= 3) out.push({ pts, kind: face.kind });
  }
  if (!removed) return solid;
  const unique: V[] = [];
  for (const p of rim) if (!unique.some((q) => q.distanceToSquared(p) < 1e-8)) unique.push(p);
  if (unique.length >= 3) {
    const c = centroid(unique);
    const nn = n.clone().normalize();
    const u = unique[0]!.clone().sub(c).normalize();
    const w = nn.clone().cross(u);
    const angle = (p: V) => Math.atan2(p.clone().sub(c).dot(w), p.clone().sub(c).dot(u));
    unique.sort((a, b) => angle(a) - angle(b));
    out.push({ pts: unique, kind });
  }
  return out.length >= 4 ? out : null;
}

export function centroid(pts: V[]): V {
  const c = v(0, 0, 0);
  for (const p of pts) c.add(p);
  return c.divideScalar(pts.length);
}

export function solidCenter(s: Solid): V {
  return centroid(s.flatMap((f) => f.pts));
}

/** Voronoi cells of `seeds` inside `solid`. */
export function voronoi(solid: Solid, seeds: V[]): (Solid | null)[] {
  return seeds.map((a, i) => {
    let cell: Solid | null = solid;
    for (let j = 0; j < seeds.length && cell; j++) {
      if (i === j) continue;
      const b = seeds[j]!;
      const n = b.clone().sub(a).normalize();
      const mid = a.clone().add(b).multiplyScalar(0.5);
      cell = clip(cell, n, n.dot(mid), 'cut');
    }
    return cell;
  });
}

const hash = (x: number, y: number, z: number, k: number): number => {
  const s = Math.sin(x * 127.1 + y * 311.7 + z * 74.7 + k * 19.19) * 43758.5453;
  return (s - Math.floor(s)) * 2 - 1;
};

/** The same offset for the same point, so neighbouring pieces still fit together. */
export function jitter(p: V, amount: number): V {
  const r = (n: number) => Math.round(n * 200) / 200;
  const x = r(p.x), y = r(p.y), z = r(p.z);
  return v(p.x + hash(x, y, z, 1) * amount, p.y + hash(x, y, z, 2) * amount, p.z + hash(x, y, z, 3) * amount);
}

export type MeshOptions = { rough?: number; scar?: number };

/** Flat-shaded geometry centred on `center`; `marblePos` keeps the veins continuous across pieces. */
export function geometry(solid: Solid, center: V, { rough = 0, scar = 0 }: MeshOptions = {}): THREE.BufferGeometry {
  const pos: number[] = [];
  const marble: number[] = [];
  const cut: number[] = [];
  const tri = (a: V, b: V, c: V, isCut: boolean) => {
    for (const p of [a, b, c]) {
      pos.push(p.x - center.x, p.y - center.y, p.z - center.z);
      marble.push(p.x, p.y, p.z);
      cut.push(isCut ? 1 : 0);
    }
  };
  for (const face of solid) {
    const isCut = face.kind === 'cut';
    const pts = rough ? face.pts.map((p) => jitter(p, rough)) : face.pts;
    const mid = centroid(pts);
    if (rough) {
      // A chiselled face: the middle sits a little off the plane.
      const m = isCut ? mid : jitter(mid, rough * 1.6);
      for (let i = 0; i < pts.length; i++) tri(pts[i]!, pts[(i + 1) % pts.length]!, m, isCut);
    } else if (isCut && scar) {
      const ring = pts.map((p) => jitter(p.clone().lerp(mid, 0.42), scar));
      const m = jitter(mid, scar);
      for (let i = 0; i < pts.length; i++) {
        const j = (i + 1) % pts.length;
        tri(pts[i]!, pts[j]!, ring[j]!, true);
        tri(pts[i]!, ring[j]!, ring[i]!, true);
        tri(ring[i]!, ring[j]!, m, true);
      }
    } else {
      for (let i = 1; i + 1 < pts.length; i++) tri(pts[0]!, pts[i]!, pts[i + 1]!, isCut);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('marblePos', new THREE.Float32BufferAttribute(marble, 3));
  g.setAttribute('isCut', new THREE.Float32BufferAttribute(cut, 1));
  g.computeVertexNormals();
  g.computeBoundingSphere();
  return g;
}
