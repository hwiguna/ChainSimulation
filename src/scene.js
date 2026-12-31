// Geometry, materials and lighting. The same scene feeds both the live view and the path tracer.
import * as THREE from 'three/webgpu';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { LINK, HOOK, EYE, WEIGHT, BALL, WALL, WALL_TOP, BEAM, GUSSET, LATCH, hookPoints } from './physics.js';

function random(seed) {
  return () => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

// Tileable surface wear: soft blotches plus scratches or pits, as a roughness map and a matching normal map.
function wear({ size = 512, seed = 1, scratches = 0, pits = 0, blotch = 0.5, relief = 1, base = 0.7 }) {
  const rnd = random(seed), h = new Float32Array(size * size), soft = new Float32Array(size * size);
  for (let octave = 4; octave <= 64; octave *= 2) {
    const g = Float32Array.from({ length: octave * octave }, rnd), amp = 2 / octave;
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      const u = x / size * octave, v = y / size * octave, i = u | 0, j = v | 0;
      const s = t => t * t * (3 - 2 * t), fu = s(u - i), fv = s(v - j), at = (a, b) => g[(b % octave) * octave + a % octave];
      soft[y * size + x] += amp * ((at(i, j) * (1 - fu) + at(i + 1, j) * fu) * (1 - fv) + (at(i, j + 1) * (1 - fu) + at(i + 1, j + 1) * fu) * fv - 0.5);
    }
  }
  const put = (x, y, d) => { const k = ((y | 0) + size) % size * size + ((x | 0) + size) % size; h[k] = Math.min(h[k], d); };
  for (let i = 0; i < scratches; i++) {
    let x = rnd() * size, y = rnd() * size; const a = rnd() * Math.PI * 2, n = 15 + rnd() * 110, d = -0.2 - rnd() * 0.8;
    for (let k = 0; k < n; k++) { put(x, y, d * Math.sin(Math.PI * k / n)); x += Math.cos(a); y += Math.sin(a); }
  }
  for (let i = 0; i < pits; i++) {
    const x = rnd() * size, y = rnd() * size, r = 1 + rnd() * 2.5, d = 0.3 + rnd() * 0.7;
    for (let b = -4; b <= 4; b++) for (let a = -4; a <= 4; a++) { const q = 1 - Math.hypot(a, b) / r; if (q > 0) put(x + a, y + b, -d * q); }
  }
  const rough = new Uint8Array(size * size * 4), normal = new Uint8Array(size * size * 4), n = new THREE.Vector3();
  const H = (x, y) => { const k = ((y + size) % size) * size + (x + size) % size; return h[k] + soft[k] * 0.6; };
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const k = y * size + x, v = Math.max(0, Math.min(1, base + soft[k] * blotch - h[k] * 0.35)) * 255;
    rough.set([v, v, v, 255], k * 4);
    n.set((H(x - 1, y) - H(x + 1, y)) * relief, (H(x, y - 1) - H(x, y + 1)) * relief, 1).normalize();
    normal.set([n.x * 127.5 + 127.5, n.y * 127.5 + 127.5, n.z * 127.5 + 127.5, 255], k * 4);
  }
  return (rx, ry) => Object.fromEntries([['roughnessMap', rough], ['normalMap', normal]].map(([key, data]) => {
    const t = new THREE.DataTexture(data, size, size);
    t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(rx, ry);
    t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter; t.generateMipmaps = true; t.anisotropy = 8; t.needsUpdate = true;
    return [key, t];
  }));
}

// Tileable fractal noise, about -0.5 to 0.5, with detail from `from` to `to` cells per tile.
function noise(size, seed, from, to) {
  const rnd = random(seed), out = new Float32Array(size * size); let total = 0;
  for (let cells = from, amp = 1; cells <= to; cells *= 2, amp *= 0.55) {
    const g = Float32Array.from({ length: cells * cells }, rnd); total += amp * 0.6;
    for (let y = 0; y < size; y++) {
      const v = y / size * cells, j = v | 0, t = v - j, fv = t * t * (3 - 2 * t), r0 = j * cells, r1 = (j + 1) % cells * cells;
      for (let x = 0; x < size; x++) {
        const u = x / size * cells, i = u | 0, s = u - i, fu = s * s * (3 - 2 * s), k = (i + 1) % cells;
        out[y * size + x] += amp * ((g[r0 + i] * (1 - fu) + g[r0 + k] * fu) * (1 - fv) + (g[r1 + i] * (1 - fu) + g[r1 + k] * fu) * fv - 0.5);
      }
    }
  }
  return out.map(v => v / total);
}
const step = (a, b, v) => { const t = Math.max(0, Math.min(1, (v - a) / (b - a))); return t * t * (3 - 2 * t); };
const blend = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);

// Color, roughness, metalness and relief from one description per texel: { rgb, rough, metal, h }.
// Row 0 is the bottom of the tile.
function surface(size, relief, texel) {
  const color = new Uint8Array(size * size * 4), orm = new Uint8Array(size * size * 4), normal = new Uint8Array(size * size * 4), h = new Float32Array(size * size);
  for (let y = 0, k = 0; y < size; y++) for (let x = 0; x < size; x++, k++) {
    const t = texel(x, y, k); h[k] = t.h;
    color.set([...t.rgb.map(v => Math.max(0, Math.min(255, v))), 255], k * 4);
    orm.set([255, Math.max(0, Math.min(1, t.rough)) * 255, (t.metal ?? 0) * 255, 255], k * 4);
  }
  const n = new THREE.Vector3(), H = (x, y) => h[((y + size) % size) * size + (x + size) % size];
  for (let y = 0, k = 0; y < size; y++) for (let x = 0; x < size; x++, k++) {
    n.set((H(x - 1, y) - H(x + 1, y)) * relief, (H(x, y - 1) - H(x, y + 1)) * relief, 1).normalize();
    normal.set([n.x * 127.5 + 127.5, n.y * 127.5 + 127.5, n.z * 127.5 + 127.5, 255], k * 4);
  }
  const make = (data, srgb) => {
    const t = new THREE.DataTexture(data, size, size);
    t.wrapS = t.wrapT = THREE.RepeatWrapping; t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter;
    t.generateMipmaps = true; t.anisotropy = 8; if (srgb) t.colorSpace = THREE.SRGBColorSpace; t.needsUpdate = true; return t;
  };
  const rough = make(orm);
  return { map: make(color, true), roughnessMap: rough, metalnessMap: rough, normalMap: make(normal) };
}

// Paint (or bare steel) flaking to rust, with stains run down from each patch.
function corroded({ size = 1024, seed, coverage, base, baseRough, baseMetal = 0 }) {
  const big = noise(size, seed, 4, 128), fine = noise(size, seed + 1, 32, 256), m = big.map((v, i) => v + 0.4 * fine[i]);
  const cut = Float32Array.from(m).sort()[Math.floor(size * size * (1 - coverage))];
  const rust = m.map(v => step(cut - 0.012, cut + 0.012, v)), run = new Float32Array(size * size);
  for (let pass = 0; pass < 2; pass++) for (let y = size - 1; y >= 0; y--) for (let x = 0; x < size; x++) {
    const k = y * size + x, above = ((y + 1) % size) * size + x;
    run[k] = Math.max(rust[k], run[above] * (0.982 + 0.014 * fine[x]));
  }
  return surface(size, 2.6, (x, y, k) => {
    const r = rust[k], f = fine[k], edge = step(cut - 0.07, cut, m[k]) * (1 - r);
    const paint = blend(blend(base.map(v => v * (1 + big[k] * 0.5)), [92, 58, 36], run[k] * 0.5), base.map(v => v * 1.7 + 14), edge * 0.45);
    const oxide = blend([44, 25, 17], [112, 63, 36], step(-0.35, 0.4, f + big[k] * 0.5));
    return { rgb: blend(paint, oxide, r), rough: (baseRough + f * 0.15 + run[k] * 0.2) * (1 - r) + (0.86 + f * 0.2) * r, metal: baseMetal * (1 - r) * (1 - run[k] * 0.5), h: -r * 0.9 + r * f * 1.6 + f * 0.12 };
  });
}

// Old cast concrete: formwork panels with recessed joints and tie holes, pores, water stains, hairline cracks.
function concrete({ size = 1024, seed, panels }) {
  const big = noise(size, seed, 2, 16), mid = noise(size, seed + 1, 16, 128), fine = noise(size, seed + 2, 128, 512), warp = noise(size, seed + 3, 4, 64), rnd = random(seed);
  const pore = new Float32Array(size * size), streak = Float32Array.from({ length: size }, (_, x) => Math.max(0, mid[x] + big[x * 3 % size] * 0.6));
  for (let i = 0; i < 650; i++) {
    const cx = rnd() * size, cy = rnd() * size, r = 0.8 + rnd() ** 4 * 5;
    for (let b = -6; b <= 6; b++) for (let a = -6; a <= 6; a++) { const q = 1 - Math.hypot(a, b) / r; if (q > 0) { const k = (((cy + b) | 0) + size) % size * size + (((cx + a) | 0) + size) % size; pore[k] = Math.max(pore[k], Math.min(1, q * 2)); } }
  }
  const P = size / 2;
  return surface(size, 2.2, (x, y, k) => {
    const px = x % P, py = y % P, gap = Math.min(px, P - px, py, P - py) + mid[k] * 3;
    const joint = panels ? 1 - step(1.5, 4.5, gap) : 0;
    const tx = Math.abs(px - P / 2) - P / 4, ty = Math.abs(py - P / 2) - P / 4, hole = panels ? 1 - step(5, 7, Math.hypot(tx, ty)) : 0;
    const crack = (1 - step(0, 0.004, Math.abs(warp[k] + 0.04))) * step(0.14, 0.24, big[k]) * 0.8;
    const tone = panels ? [0.94, 1.07, 1.03, 0.9][(x >= P ? 1 : 0) + (y >= P ? 2 : 0)] : 1;
    const wet = panels ? streak[x] * 1.3 * step(0, P, py) : 0, dark = Math.min(1, joint * 0.6 + hole * 0.75 + pore[k] * 0.5 + crack * 0.6);
    const light = tone * (1 + big[k] * 0.75 + mid[k] * 0.45 + fine[k] * 0.2) * (1 - wet * 0.7) * (1 - dark);
    return { rgb: [76 * light, 73 * light, 68 * light], rough: 0.86 + mid[k] * 0.25 - wet * 0.3, h: big[k] * 1.5 + mid[k] * 1.1 + fine[k] * 0.35 - joint * 2.2 - hole * 4 - pore[k] * 1.3 - crack * 1.4 };
  });
}

// Lay a texture over any solid at one real-world scale, projected along each face's main axis.
function boxUV(source, tile, shift = 0) {
  const g = source.index ? source.toNonIndexed() : source, p = g.attributes.position, uv = new Float32Array(p.count * 2);
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  for (let i = 0; i < p.count; i += 3) {
    a.fromBufferAttribute(p, i); b.fromBufferAttribute(p, i + 1).sub(a); c.fromBufferAttribute(p, i + 2).sub(a);
    const n = b.cross(c), ax = Math.abs(n.x), ay = Math.abs(n.y), az = Math.abs(n.z);
    for (let k = i; k < i + 3; k++) {
      const x = p.getX(k), y = p.getY(k), z = p.getZ(k);
      uv.set((ax >= ay && ax >= az ? [z, y] : ay >= az ? [x, z] : [x, y]).map(v => v / tile + shift), k * 2);
    }
  }
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  return g;
}

// Direction to the sun, shared by the sky and the sunlight that casts the shadows.
const SUN = new THREE.Vector3(-9, 10, 11).normalize();

// An HDR afternoon sky with clouds. It is the background, the fill light and what the metal reflects.
// The sun's disc is left out, since the sunlight itself is a separate lamp.
function sky(width = 2048, height = 1024) {
  const N = 1024, big = noise(N, 301, 4, 128), wisps = noise(N, 302, 8, 256), data = new Float32Array(width * height * 4);
  const at = (g, u, v) => {
    u = (u - Math.floor(u)) * N; v = (v - Math.floor(v)) * N;
    const i = u | 0, j = v | 0, fu = u - i, fv = v - j, k = (i + 1) % N, l = (j + 1) % N, a = (j % N) * N, b = l * N;
    return (g[a + i % N] * (1 - fu) + g[a + k] * fu) * (1 - fv) + (g[b + i % N] * (1 - fu) + g[b + k] * fu) * fv;
  };
  const cloud = (u, v) => at(big, u, v) + 0.35 * at(wisps, u * 1.7, v * 1.7);
  const ground = [0.30, 0.28, 0.26], side = Math.hypot(SUN.x, SUN.z);
  for (let j = 0, o = 0; j < height; j++) {
    const el = ((j + 0.5) / height - 0.5) * Math.PI, y = Math.sin(el), c = Math.cos(el), up = Math.max(0, y);
    for (let i = 0; i < width; i++, o += 4) {
      const phi = ((i + 0.5) / width - 0.5) * 2 * Math.PI, x = c * Math.cos(phi), z = c * Math.sin(phi), toSun = Math.max(0, x * SUN.x + y * SUN.y + z * SUN.z);
      const haze = Math.exp(-up * 5.5), glow = 0.35 * toSun ** 6 + 1.6 * toSun ** 60 + 9 * toSun ** 900;
      let px = blend([0.09, 0.22, 0.58], [0.66, 0.76, 0.88], haze).map((v, k) => v + glow * [1, 0.88, 0.7][k]);
      if (y > 0) {
        const f = 0.085 / (y + 0.1), u = x * f + 0.31, v = z * f + 0.17, d = cloud(u, v), cover = step(0.0, 0.2, d);
        if (cover > 0) {
          // Thinner toward the sun means this side is lit.
          const lit = step(-0.12, 0.14, d - cloud(u + SUN.x / side * 0.012, v + SUN.z / side * 0.012)), thick = step(0.08, 0.42, d);
          const shade = blend([0.46, 0.51, 0.6], [1.5, 1.42, 1.3], Math.min(1, lit * 0.75 + (1 - thick) * 0.45)).map(q => q * (1 + 1.2 * toSun ** 8));
          px = blend(px, blend(shade, [0.72, 0.78, 0.86], haze * 0.8), cover * 0.94 * step(0, 0.07, y));
        }
      }
      if (y < 0.004) px = blend(px, ground, step(0.004, -0.02, y));
      data[o] = px[0]; data[o + 1] = px[1]; data[o + 2] = px[2]; data[o + 3] = 1;
    }
  }
  const t = new THREE.DataTexture(data, width, height, THREE.RGBAFormat, THREE.FloatType);
  t.mapping = THREE.EquirectangularReflectionMapping; t.colorSpace = THREE.LinearSRGBColorSpace;
  t.minFilter = t.magFilter = THREE.LinearFilter; t.wrapS = THREE.RepeatWrapping; t.needsUpdate = true;
  return t;
}

class Stadium extends THREE.Curve {
  getPoint(t, out = new THREE.Vector3()) {
    const { a, R } = LINK, arc = Math.PI * R, total = 4 * a + 2 * arc;
    let s = (t % 1) * total;
    if (s < arc) return out.set(R * Math.cos(s / R), a + R * Math.sin(s / R), 0);
    if ((s -= arc) < 2 * a) return out.set(-R, a - s, 0);
    if ((s -= 2 * a) < arc) return out.set(-R * Math.cos(s / R), -a - R * Math.sin(s / R), 0);
    return out.set(R, -a + s - arc, 0);
  }
}

const V = p => new THREE.Vector3(...p);
function rod(from, to, r, material, sides = 24) {
  const a = V(from), b = V(to), m = new THREE.Mesh(new THREE.CylinderGeometry(r, r, a.distanceTo(b), sides), material);
  m.position.copy(a).add(b).multiplyScalar(0.5);
  m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), b.sub(a).normalize());
  return m;
}
// A solid turned from [radius, height] corners, each corner rounded so its edge catches light.
function turned(corners, round) {
  const pts = [new THREE.Vector2(corners[0][0], corners[0][1])];
  for (let i = 1; i < corners.length - 1; i++) {
    const [p, c, n] = [corners[i - 1], corners[i], corners[i + 1]].map(q => new THREE.Vector2(...q));
    const u = p.sub(c), v = n.sub(c), r = Math.min(round, u.length() / 2.01, v.length() / 2.01);
    const a = c.clone().addScaledVector(u.normalize(), r), b = c.clone().addScaledVector(v.normalize(), r);
    for (let k = 0; k <= 8; k++) { const t = k / 8; pts.push(a.clone().multiplyScalar((1 - t) ** 2).addScaledVector(c, 2 * t * (1 - t)).addScaledVector(b, t * t)); }
  }
  pts.push(new THREE.Vector2(...corners.at(-1)));
  return new THREE.LatheGeometry(pts, 96);
}

export function buildScene(linkCount) {
  const scene = new THREE.Scene();
  scene.environment = scene.background = sky();

  const worn = wear({ seed: 3, scratches: 420, blotch: 0.55, relief: 0.35, base: 0.72 });
  const cast = wear({ seed: 9, scratches: 40, pits: 2600, blotch: 0.4, relief: 0.8, base: 0.75 });
  const metal = (color, roughness, maps, bump = 0.6) => new THREE.MeshPhysicalMaterial({ color, metalness: 1, roughness, ...maps, normalScale: new THREE.Vector2(bump, bump) });

  const steel = metal(0x9a9ea4, 0.2, worn(8, 1), 0.45);
  const hookSteel = metal(0x8d9096, 0.42, worn(8, 1));
  const polished = metal(0xd8dadd, 0.12, worn(3, 2), 0.15);
  const paint = new THREE.MeshPhysicalMaterial({ color: 0x7a0a04, roughness: 0.5, ...cast(5, 2), normalScale: new THREE.Vector2(0.55, 0.55), clearcoat: 0.7, clearcoatRoughness: 0.18 });
  const wornMetal = (maps, bump) => new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 1, metalness: 1, ...maps, normalScale: new THREE.Vector2(bump, bump) });
  const girder = wornMetal(corroded({ seed: 40, coverage: 0.24, base: [52, 62, 66], baseRough: 0.5 }), 0.9);
  const fittings = wornMetal(corroded({ size: 512, seed: 57, coverage: 0.42, base: [128, 126, 122], baseRough: 0.5, baseMetal: 1 }), 0.8);
  const wallSkin = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 1, metalness: 0, ...concrete({ seed: 71, panels: true }), normalScale: new THREE.Vector2(0.5, 0.5) });
  const floorSkin = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 1, metalness: 0, ...concrete({ seed: 88, panels: false }), normalScale: new THREE.Vector2(0.4, 0.4) });

  const add = (o, parent = scene) => { o.traverse(m => { if (m.isMesh) m.castShadow = m.receiveShadow = true; }); parent.add(o); return o; };

  const slab = (w, h, material, tile, place) => {
    const g = new THREE.PlaneGeometry(w, h), uv = g.attributes.uv;
    for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * w / tile + 0.2, uv.getY(i) * h / tile);
    const m = new THREE.Mesh(g, material); place(m); add(m).castShadow = false;
  };
  slab(400, 400, floorSkin, 9, m => { m.rotation.x = -Math.PI / 2; });
  const block = (w, h, d, y, z) => { const g = new RoundedBoxGeometry(w, h, d, 3, 0.03); g.translate(0, y + h / 2, 0); const m = new THREE.Mesh(boxUV(g, 11, 0.2), wallSkin); m.position.z = z; return add(m); };
  block(64, WALL_TOP, 0.8, 0, WALL - 0.4);
  block(64.3, 0.24, 1.16, WALL_TOP, WALL - 0.4); // coping

  // Wall bracket: I-beam on a bolted plate, held up by a triangular gusset.
  const solid = (g, material, tile = 2.2, shift = 0) => new THREE.Mesh(boxUV(g, tile, shift), material);
  const s = new THREE.Shape();
  [[-0.3, 0], [0.3, 0], [0.3, 0.07], [0.04, 0.07], [0.04, 0.53], [0.3, 0.53], [0.3, 0.6], [-0.3, 0.6], [-0.3, 0.53], [-0.04, 0.53], [-0.04, 0.07], [-0.3, 0.07]].forEach(([x, y], i) => i ? s.lineTo(x, y) : s.moveTo(x, y));
  const beam = solid(new THREE.ExtrudeGeometry(s, { depth: 0.6 - WALL, bevelSize: 0.012, bevelThickness: 0.012, bevelSegments: 3 }), girder);
  beam.position.set(0, BEAM, WALL); add(beam);
  const { out, down, thick, flange } = GUSSET, plateTop = 0.95, plateLow = -down - 0.35;
  const plate = solid(new RoundedBoxGeometry(1.3, plateTop - plateLow, 0.12, 3, 0.02), girder, 2.2, 0.37);
  plate.position.set(0, BEAM + (plateTop + plateLow) / 2, WALL + 0.06); add(plate);

  // Gusset drawn as (distance from wall, height), with a lightening hole, then turned to face sideways.
  const tri = new THREE.Shape([[0.1, 0], [out, 0], [out, -0.1], [0.24, -down], [0.1, -down]].map(p => new THREE.Vector2(...p)));
  const eye = new THREE.Path(); eye.absarc(out * 0.31, -down * 0.33, 0.36, 0, Math.PI * 2, true); tri.holes.push(eye);
  const web = solid(new THREE.ExtrudeGeometry(tri, { depth: thick - 0.02, bevelSize: 0.01, bevelThickness: 0.01, bevelSegments: 2, curveSegments: 40 }), girder, 2.2, 0.61);
  web.rotation.y = -Math.PI / 2; web.position.set(thick / 2 - 0.01, BEAM, WALL); add(web);
  // Flange along the sloping edge, so the bracket reads as a solid triangle from the front too.
  const low = new THREE.Vector3(0, BEAM - down, WALL + 0.17), high = new THREE.Vector3(0, BEAM - 0.05, WALL + out), slope = high.clone().sub(low);
  const strip = solid(new RoundedBoxGeometry(flange, 0.07, slope.length(), 3, 0.015), girder, 2.2, 0.13);
  strip.position.copy(low).add(high).multiplyScalar(0.5); strip.rotation.x = -Math.atan2(slope.y, slope.z); add(strip);

  for (const x of [-0.48, 0.48]) for (const y of [0.7, -0.95, plateLow + 0.25]) {
    const washer = solid(new THREE.CylinderGeometry(0.15, 0.15, 0.03, 32), fittings, 1.1, x + y); washer.rotation.x = Math.PI / 2; washer.position.set(x, BEAM + y, WALL + 0.135); add(washer);
    const bolt = solid(new THREE.CylinderGeometry(0.095, 0.1, 0.1, 6), fittings, 1.1, x - y); bolt.rotation.set(Math.PI / 2, x * 3 + y * 5, 0); bolt.position.set(x, BEAM + y, WALL + 0.19); add(bolt);
  }

  // Hook, latch and the nut under the beam.
  const path = new THREE.CatmullRomCurve3(hookPoints(20).map(V), false, 'centripetal');
  add(solid(new THREE.TubeGeometry(path, 120, HOOK.r, 24), fittings, 1.1));
  const tip = solid(new THREE.SphereGeometry(HOOK.r, 24, 16), fittings, 1.1); tip.position.copy(V(hookPoints(20).at(-1))); add(tip);
  add(rod(LATCH.from, LATCH.to, LATCH.r, hookSteel));
  const nut = solid(new THREE.CylinderGeometry(0.15, 0.15, 0.14, 6), fittings, 1.1, 0.4); nut.position.set(0, BEAM - 0.08, 0); add(nut);

  // Moving parts, in the same order as sim.bodies.
  const movers = [], linkGeometry = new THREE.TubeGeometry(new Stadium(), 128, LINK.r, 24, true);
  for (let i = 0; i < linkCount; i++) movers.push(add(new THREE.Mesh(linkGeometry, steel)));

  const weight = new THREE.Group(), { rTop, rBottom, top, bottom } = WEIGHT;
  weight.add(new THREE.Mesh(new THREE.TorusGeometry(EYE.R, EYE.r, 24, 72), hookSteel));
  weight.add(new THREE.Mesh(turned([[0, bottom], [rBottom, bottom], [rTop, top], [0.2, top], [0.17, top + 0.03], [0, top + 0.03]], 0.07), paint));
  const label = document.createElement('canvas'); label.width = 1024; label.height = 512;
  const g = label.getContext('2d'); g.fillStyle = '#f1e9da'; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.font = '700 270px "Arial Narrow", Arial, sans-serif'; g.fillText('15 KG', 512, 270);
  const map = new THREE.CanvasTexture(label); map.colorSpace = THREE.SRGBColorSpace; map.anisotropy = 8;
  const stencil = new THREE.MeshPhysicalMaterial({ map, transparent: true, alphaTest: 0.4, roughness: 0.5 });
  // The weight's eye sits crosswise, so its front faces the camera at -90 degrees in its own axes.
  const arc = 1.5, mid = (rTop + rBottom) / 2, tall = arc * mid / 2, lean = (rBottom - rTop) / (top - bottom) * tall / 2;
  const decal = new THREE.Mesh(new THREE.CylinderGeometry(mid - lean + 0.003, mid + lean + 0.003, tall, 48, 1, true, -Math.PI / 2 - arc / 2, arc), stencil);
  decal.position.y = (top + bottom) / 2; weight.add(decal);
  add(weight); decal.castShadow = false; movers.push(weight);

  const ball = add(new THREE.Mesh(new THREE.SphereGeometry(BALL.radius, 96, 64), polished));
  ball.removeFromParent(); movers.push(ball);

  const sun = new THREE.DirectionalLight(0xffe9cf, 7);
  sun.target.position.set(0, 4.5, -1); sun.position.copy(sun.target.position).addScaledVector(SUN, 30);
  sun.castShadow = true; sun.shadow.mapSize.set(4096, 4096); sun.shadow.radius = 2.5; sun.shadow.bias = -0.0006; sun.shadow.normalBias = 0.04;
  Object.assign(sun.shadow.camera, { left: -13, right: 13, top: 11, bottom: -11, near: 5, far: 60 });
  scene.add(sun, sun.target);

  return { scene, movers, ball, shiny: [steel, hookSteel, polished, paint] };
}
