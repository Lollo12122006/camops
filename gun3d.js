// Fucile 3D in prima persona (three.js), costruito da zero con forme semplici.
// Due posizioni: "fianco" (arma in basso a destra, come nei giochi mobile) e "mira"
// (il mirino olografico sale al centro: il centro della finestra cade dove va il colpo).
// Misure in cm. Nel sistema dell'arma la canna punta verso -Z, Y in alto, X a destra.
import * as THREE from './lib/three.min.js';
import { RoomEnvironment } from './lib/addons/RoomEnvironment.js';
import { RoundedBoxGeometry } from './lib/addons/RoundedBoxGeometry.js';

const V = (x, y, z) => new THREE.Vector3(x, y, z);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const smooth = (x) => { x = clamp(x, 0, 1); return x * x * (3 - 2 * x); };
const seg = (p, a, b) => smooth((p - a) / (b - a));

// ---------- texture generate al volo (niente immagini da scaricare) ----------
function noiseCanvas(size, octaves, lo, hi, seed = 1) {
  let s = seed * 9301 + 49297;
  const rnd = () => ((s = (s * 9301 + 49297) % 233280) / 233280);
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d');
  const acc = new Float32Array(size * size);
  let amp = 1, tot = 0;
  for (let o = 0; o < octaves; o++) {
    const n = 4 << o, grid = [];
    for (let i = 0; i < n * n; i++) grid.push(rnd());
    const at = (x, y) => grid[((y % n) * n) + (x % n)];
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      const fx = (x / size) * n, fy = (y / size) * n, ix = Math.floor(fx), iy = Math.floor(fy);
      const tx = smooth(fx - ix), ty = smooth(fy - iy);
      const a = at(ix, iy) * (1 - tx) + at(ix + 1, iy) * tx, b = at(ix, iy + 1) * (1 - tx) + at(ix + 1, iy + 1) * tx;
      acc[y * size + x] += (a * (1 - ty) + b * ty) * amp;
    }
    tot += amp; amp *= 0.55;
  }
  const img = g.createImageData(size, size);
  for (let i = 0; i < size * size; i++) {
    const v = Math.round((lo + (hi - lo) * (acc[i] / tot)) * 255);
    img.data[i * 4] = img.data[i * 4 + 1] = img.data[i * 4 + 2] = v; img.data[i * 4 + 3] = 255;
  }
  g.putImageData(img, 0, 0);
  return c;
}
function tex(canvas, repeat, srgb) {
  const t = new THREE.CanvasTexture(canvas);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(repeat, repeat);
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
function fabricCanvas() {
  const c = noiseCanvas(128, 3, 0.55, 1.0, 7);
  const g = c.getContext('2d');
  g.globalAlpha = 0.18; g.fillStyle = '#000';
  for (let i = 0; i < 128; i += 4) { g.fillRect(0, i, 128, 1); g.fillRect(i, 0, 1, 128); }
  return c;
}
function flashTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d');
  g.translate(64, 64);
  for (let i = 0; i < 6; i++) {
    g.rotate(Math.PI / 3 + (i % 2) * 0.2);
    const gr = g.createLinearGradient(0, 0, 60, 0);
    gr.addColorStop(0, 'rgba(255,240,190,1)'); gr.addColorStop(1, 'rgba(255,140,30,0)');
    g.fillStyle = gr;
    g.beginPath(); g.moveTo(0, -7); g.lineTo(i % 2 ? 46 : 62, 0); g.lineTo(0, 7); g.fill();
  }
  const rg = g.createRadialGradient(0, 0, 0, 0, 0, 40);
  rg.addColorStop(0, 'rgba(255,255,235,1)'); rg.addColorStop(0.35, 'rgba(255,200,90,.85)'); rg.addColorStop(1, 'rgba(255,120,20,0)');
  g.fillStyle = rg; g.beginPath(); g.arc(0, 0, 40, 0, Math.PI * 2); g.fill();
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

// ---------- pezzi: tutte le forme con lo stesso materiale vengono fuse in una sola mesh ----------
class Part {
  constructor() { this.byMat = new Map(); }
  add(geo, mat, pos, rot, quat) {
    const m = new THREE.Matrix4();
    const q = quat || new THREE.Quaternion().setFromEuler(new THREE.Euler(...(rot || [0, 0, 0])));
    m.compose(pos || V(0, 0, 0), q, V(1, 1, 1));
    geo.applyMatrix4(m);
    if (!this.byMat.has(mat)) this.byMat.set(mat, []);
    this.byMat.get(mat).push(geo.index ? geo.toNonIndexed() : geo);
  }
  build() {
    const g = new THREE.Group();
    for (const [mat, list] of this.byMat) {
      let n = 0;
      for (const x of list) n += x.attributes.position.count;
      const pos = new Float32Array(n * 3), nor = new Float32Array(n * 3), uv = new Float32Array(n * 2);
      let o = 0;
      for (const x of list) {
        pos.set(x.attributes.position.array, o * 3);
        nor.set(x.attributes.normal.array, o * 3);
        if (x.attributes.uv) uv.set(x.attributes.uv.array, o * 2);
        o += x.attributes.position.count;
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      geo.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
      geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
      const mesh = new THREE.Mesh(geo, mat);
      mesh.frustumCulled = false;
      g.add(mesh);
    }
    return g;
  }
  box(w, h, d, mat, x, y, z, r = 0.15, rot) {
    this.add(new RoundedBoxGeometry(w, h, d, 2, Math.min(r, w / 2 - 0.01, h / 2 - 0.01, d / 2 - 0.01)), mat, V(x, y, z), rot);
  }
  // cilindro lungo Z (la canna e simili)
  tube(r, len, mat, x, y, z, segs = 18, r2) {
    this.add(new THREE.CylinderGeometry(r, r2 ?? r, len, segs), mat, V(x, y, z), [Math.PI / 2, 0, 0]);
  }
  // cilindro / capsula fra due punti
  between(geo, mat, a, b) {
    const d = b.clone().sub(a);
    const q = new THREE.Quaternion().setFromUnitVectors(V(0, 1, 0), d.clone().normalize());
    this.add(geo, mat, a.clone().add(b).multiplyScalar(0.5), null, q);
  }
  capsule(r, a, b, mat) {
    this.between(new THREE.CapsuleGeometry(r, Math.max(0.01, a.distanceTo(b)), 4, 10), mat, a, b);
  }
  // profilo laterale (u = avanti, y = alto) estruso in larghezza, centrato su x
  side(points, width, mat, x = 0, bevel = 0.18, holes = []) {
    const s = new THREE.Shape(points.map(([u, y]) => new THREE.Vector2(u, y)));
    for (const h of holes) s.holes.push(new THREE.Path(h.map(([u, y]) => new THREE.Vector2(u, y))));
    const depth = Math.max(0.05, width - 2 * bevel);
    const geo = new THREE.ExtrudeGeometry(s, {
      depth, bevelEnabled: bevel > 0, bevelThickness: bevel, bevelSize: bevel * 0.8, bevelSegments: 2, curveSegments: 6,
    });
    geo.rotateY(Math.PI / 2);          // u -> -z, profondità -> x
    geo.translate(x - depth / 2, 0, 0);
    this.add(geo, mat);
  }
}

export function createGun(canvas) {
  const renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.0;
  renderer.setClearColor(0x000000, 0);

  const scene = new THREE.Scene();
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  scene.environmentIntensity = 0.7;
  const hemi = new THREE.HemisphereLight(0xdfe8f0, 0x4a4438, 0.9);
  scene.add(hemi);
  const key = new THREE.DirectionalLight(0xfff4e6, 2.2);
  key.position.set(-30, 60, 25);
  scene.add(key);
  const rim = new THREE.DirectionalLight(0xbfd4ff, 0.8);
  rim.position.set(40, 10, -40);
  scene.add(rim);

  const camera = new THREE.PerspectiveCamera(50, 1, 1, 400);

  // ---------- materiali ----------
  const grain = tex(noiseCanvas(256, 5, 0.8, 1.0, 3), 1);
  const stipple = tex(noiseCanvas(128, 2, 0.0, 1.0, 11), 3);
  const fabric = tex(fabricCanvas(), 2);
  const metal = new THREE.MeshStandardMaterial({ color: 0x3a3d41, metalness: 0.6, roughness: 0.55, roughnessMap: grain, envMapIntensity: 1.0 });
  const metalDark = new THREE.MeshStandardMaterial({ color: 0x222427, metalness: 0.5, roughness: 0.65, roughnessMap: grain });
  const steel = new THREE.MeshStandardMaterial({ color: 0x34363a, metalness: 0.8, roughness: 0.42, roughnessMap: grain });
  const polymer = new THREE.MeshStandardMaterial({ color: 0x1d1e20, metalness: 0.05, roughness: 0.82, bumpMap: stipple, bumpScale: 0.6 });
  const tan = new THREE.MeshStandardMaterial({ color: 0x8c7556, metalness: 0.02, roughness: 0.85, bumpMap: stipple, bumpScale: 0.5 });
  const hole = new THREE.MeshStandardMaterial({ color: 0x050505, metalness: 0, roughness: 1 });
  const glove = new THREE.MeshStandardMaterial({ color: 0x34352f, metalness: 0, roughness: 0.95, map: fabric, bumpMap: fabric, bumpScale: 0.8 });
  const gloveDark = new THREE.MeshStandardMaterial({ color: 0x1f201d, metalness: 0, roughness: 0.9, bumpMap: stipple, bumpScale: 0.4 });
  const sleeve = new THREE.MeshStandardMaterial({ color: 0x77765c, metalness: 0, roughness: 1, map: fabric, bumpMap: fabric, bumpScale: 1 });
  const glassFront = new THREE.MeshStandardMaterial({
    color: 0x7fd0c0, metalness: 1, roughness: 0.03, transparent: true, opacity: 0.14, envMapIntensity: 2.2, depthWrite: false,
  });
  const glassRear = new THREE.MeshStandardMaterial({
    color: 0xb59aff, metalness: 1, roughness: 0.03, transparent: true, opacity: 0.06, envMapIntensity: 1.5, depthWrite: false,
  });

  // ---------- il fucile ----------
  const P = new Part();
  // castello superiore + slitta picatinny
  P.side([[-0.6, -1.2], [17.6, -1.2], [17.6, 2.0], [0.4, 2.0], [-0.6, 1.4]], 2.5, metal);
  P.box(1.7, 0.4, 18.4, metal, 0, 2.15, -8.6, 0.08);
  for (let u = 0.4; u < 17.6; u += 1.0) P.box(2.15, 0.32, 0.5, metal, 0, 2.48, -u, 0.06);
  // finestra di espulsione, assistente di chiusura, deflettore
  P.box(0.2, 1.3, 5.6, steel, 1.27, 0.45, -8.4, 0.08);
  P.box(0.12, 0.25, 5.0, hole, 1.36, 1.25, -8.4, 0.04);
  P.add(new THREE.CylinderGeometry(0.42, 0.42, 1.6, 14), steel, V(1.45, 0.9, -2.6), [0, 0, -0.9]);
  P.box(0.9, 1.6, 1.3, metal, 1.35, 0.2, -4.6, 0.25);
  // manetta di armamento
  P.box(1.0, 0.45, 2.2, metalDark, 0, 1.75, 0.6, 0.12);
  P.box(3.0, 0.4, 0.7, metalDark, 0, 1.75, 1.4, 0.15);
  // castello inferiore
  P.side([[-1.0, -1.2], [14.8, -1.2], [14.8, -2.4], [13.9, -3.4], [-0.2, -3.4], [-1.0, -2.6]], 2.3, metal);
  P.side([[6.4, -3.2], [13.7, -3.2], [13.9, -5.3], [6.2, -5.3]], 2.75, metal, 0, 0.22);   // pozzetto caricatore
  P.box(0.22, 0.6, 1.4, steel, 1.42, -2.3, -11.6, 0.08);                                   // sgancio caricatore
  P.box(0.25, 0.9, 1.6, steel, 1.3, -1.9, -1.8, 0.1);                                      // sicura
  P.side([[0.8, -3.3], [6.4, -3.3], [6.4, -5.5], [5.7, -5.5], [5.7, -3.9], [1.3, -3.9], [0.8, -4.2]], 1.0, metalDark, 0, 0.12);
  P.side([[0.9, -5.0], [6.3, -5.0], [6.3, -5.5], [0.9, -5.5]], 1.2, metalDark, 0, 0.12);   // ponticello
  P.side([[4.0, -3.4], [4.5, -3.4], [4.4, -4.2], [4.0, -4.8], [3.7, -4.7], [4.0, -4.1]], 0.45, steel, 0, 0.05); // grilletto
  // impugnatura
  P.side([[2.6, -3.3], [-0.6, -3.3], [-3.6, -12.0], [-3.4, -12.6], [-0.6, -12.6], [0.2, -11.4], [1.2, -7.6], [1.6, -5.8]], 2.9, polymer, 0, 0.6);
  // guardamano a 4 slitte
  P.tube(2.55, 0.9, metalDark, 0, 0.2, -18.0, 24);
  P.box(4.0, 4.0, 26, metal, 0, 0.2, -31.4, 0.7);
  for (const [ax, ay, rz] of [[0, 2.3, 0], [2.1, 0.2, Math.PI / 2], [-2.1, 0.2, Math.PI / 2], [0, -1.9, 0]]) {
    P.box(rz ? 0.35 : 1.6, rz ? 1.6 : 0.35, 26, metal, ax, ay, -31.4, 0.06);
    for (let u = 19; u < 44; u += 1.0) {
      P.box(rz ? 0.3 : 2.1, rz ? 2.1 : 0.3, 0.5, metal, ax + Math.sign(ax) * 0.22, ay + (rz ? 0 : Math.sign(ay) * 0.22), -u, 0.05);
    }
  }
  for (let u = 21; u < 43; u += 3.2) {
    for (const sx of [-1, 1]) P.box(0.1, 0.55, 1.6, hole, sx * 2.0, 1.4, -u, 0.05);
  }
  // canna, mirino anteriore, spegnifiamma
  P.tube(0.78, 20, steel, 0, 0, -54.4);
  P.box(2.0, 2.2, 2.6, metal, 0, 0.3, -48.2, 0.3);
  P.side([[46.9, 1.1], [49.6, 1.1], [49.0, 5.1], [47.7, 5.1]], 1.6, metal, 0, 0.15, [[[47.95, 2.6], [48.85, 2.6], [48.6, 4.5], [48.15, 4.5]]]);
  P.tube(0.14, 0.9, steel, 0, 5.4, -48.3, 8);
  P.add(new THREE.CylinderGeometry(0.14, 0.14, 1.0, 8), steel, V(0, 5.3, -48.3));
  P.tube(1.0, 4.6, steel, 0, 0, -66.3, 18);
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * Math.PI * 2 + 0.3;
    P.box(0.1, 0.4, 3.0, hole, Math.cos(a) * 0.98, Math.sin(a) * 0.98, -66.6, 0.04, [0, 0, a + Math.PI / 2]);
  }
  P.tube(0.55, 0.12, hole, 0, 0, -68.62, 14);
  // tubo del calcio e calcio telescopico
  P.tube(1.9, 0.9, metalDark, 0, 0.4, 1.4, 20);
  P.tube(1.5, 16, metal, 0, 0.4, 9.6, 20);
  P.side([[-9, 2.2], [-22, 2.5], [-23.2, -5.8], [-20.5, -6.1], [-14.5, -1.4], [-9, -1.4]], 3.6, polymer, 0, 0.7);
  P.side([[-21.6, 2.6], [-23.4, 2.7], [-24.4, -6.0], [-22.6, -6.2]], 4.0, metalDark, 0, 0.5);   // calciolo in gomma
  // mirino olografico sulla slitta: centro della finestra in (0, 6.0, -8)
  P.box(3.0, 0.9, 7.2, metalDark, 0, 3.05, -8.2, 0.2);
  P.box(3.7, 0.9, 8.4, metal, 0, 3.85, -8.2, 0.35);
  P.box(0.5, 0.35, 0.5, polymer, -0.7, 4.35, -4.2, 0.12);
  P.box(0.5, 0.35, 0.5, polymer, 0.7, 4.35, -4.2, 0.12);
  P.add(new THREE.CylinderGeometry(0.55, 0.55, 0.6, 16), metal, V(2.05, 3.8, -9.6), [0, 0, Math.PI / 2]);
  P.box(0.45, 0.8, 2.4, metalDark, -1.85, 3.0, -7.4, 0.15);
  {
    const rr = (w, h, r) => {
      const s = new THREE.Shape(), x = -w / 2, y = -h / 2;
      s.moveTo(x + r, y); s.lineTo(x + w - r, y); s.quadraticCurveTo(x + w, y, x + w, y + r);
      s.lineTo(x + w, y + h - r); s.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
      s.lineTo(x + r, y + h); s.quadraticCurveTo(x, y + h, x, y + h - r);
      s.lineTo(x, y + r); s.quadraticCurveTo(x, y, x + r, y);
      return s;
    };
    const hs = rr(4.3, 3.7, 0.55);
    hs.holes.push(rr(3.6, 3.0, 0.3));
    const hg = new THREE.ExtrudeGeometry(hs, { depth: 5.6, bevelEnabled: true, bevelThickness: 0.08, bevelSize: 0.06, bevelSegments: 2, curveSegments: 8 });
    P.add(hg, metal, V(0, 6.0, -10.8));
  }
  const rifleBody = P.build();
  const gf = new THREE.Mesh(new THREE.PlaneGeometry(3.62, 3.02), glassFront); gf.position.set(0, 6.0, -10.3);
  const gr = new THREE.Mesh(new THREE.PlaneGeometry(3.62, 3.02), glassRear); gr.position.set(0, 6.0, -5.8);
  rifleBody.add(gf, gr);

  // ---------- caricatore curvo (si muove nella ricarica) ----------
  const M = new Part();
  M.side([[6.75, -3.0], [13.25, -3.0], [13.25, -7], [13.9, -11], [15.3, -15], [17.2, -18.6], [11.4, -19.6], [9.5, -15.4], [7.6, -11.2], [6.75, -7]], 2.35, tan, 0, 0.3);
  M.side([[10.9, -19.2], [17.8, -18.0], [18.0, -18.9], [11.0, -20.3]], 2.8, polymer, 0, 0.25);
  for (const [u0, y0, u1, y1] of [[8.2, -12.5, 14.6, -12.5], [8.9, -14.2, 15.2, -14.2], [9.8, -15.9, 16.0, -15.9]]) {
    for (const sx of [-1, 1]) {
      M.between(new THREE.CylinderGeometry(0.12, 0.12, 1, 6), polymer, V(sx * 1.22, y0, -u0), V(sx * 1.22, y1, -u1));
    }
  }
  const magGeo = M.build();
  const mag = new THREE.Group();          // perno in cima al pozzetto
  magGeo.position.set(0, 3.0, 10);
  mag.add(magGeo);
  mag.position.set(0, -3.0, -10);

  // ---------- mani (guanto + manica) ----------
  // costruita nel sistema dell'impugnatura: y lungo l'impugnatura, -z in avanti, dorso sul lato destro
  function makeHand(withIndexOnTrigger) {
    const H = new Part();
    H.box(2.0, 8.4, 6.0, glove, 2.15, 0.6, 0.4, 0.95, [0, -0.25, 0]);   // dorso
    H.box(3.6, 7.4, 2.2, glove, 0.5, 0.9, 2.75, 1.0);                     // palmo dietro
    H.box(1.4, 3.6, 2.4, gloveDark, 2.9, 1.8, 0.6, 0.6, [0, -0.25, 0]);   // rinforzo nocche
    const fingers = [[1.9, 0.92], [-0.25, 0.9], [-2.4, 0.8]];
    for (const [y, r] of fingers) {
      const k = V(2.0, y, -2.3), m1 = V(1.0, y - 0.1, -3.1), m2 = V(-0.9, y - 0.15, -3.0), t = V(-1.9, y - 0.2, -2.0);
      H.capsule(r, k, m1, glove); H.capsule(r * 0.95, m1, m2, glove); H.capsule(r * 0.88, m2, t, glove);
    }
    if (withIndexOnTrigger) {
      const k = V(2.0, 4.2, -1.9), a = V(1.6, 5.2, -3.4), b = V(0.4, 5.1, -3.9);
      H.capsule(0.88, k, a, glove); H.capsule(0.8, a, b, glove);
    } else {
      const k = V(2.0, 4.0, -2.2), a = V(1.1, 4.0, -3.2), b = V(-0.8, 3.9, -3.1);
      H.capsule(0.9, k, a, glove); H.capsule(0.85, a, b, glove);
    }
    H.capsule(1.0, V(-1.7, 2.2, 1.9), V(-1.9, 4.6, -0.2), glove);         // pollice (lato sinistro)
    // polso e avambraccio verso l'operatore, in basso
    const w0 = V(1.4, -2.8, 2.6), dir = V(0.5, -0.8, 0.33).normalize();
    const w1 = w0.clone().addScaledVector(dir, 5), w2 = w0.clone().addScaledVector(dir, 40);
    H.between(new THREE.CylinderGeometry(2.7, 2.5, 5, 18), glove, w0, w1);
    H.between(new THREE.CylinderGeometry(3.9, 3.3, 35, 18), sleeve, w2, w1);
    H.between(new THREE.CylinderGeometry(3.4, 3.4, 1.6, 18), gloveDark, w1.clone().addScaledVector(dir, -0.6), w1.clone().addScaledVector(dir, 1.0));
    return H.build();
  }
  const rightHand = makeHand(true);
  rightHand.position.set(0, -7.8, 0.7);
  rightHand.rotation.x = -0.368;
  const leftHand = makeHand(false);
  leftHand.visible = false;

  // ---------- vampata ----------
  const flashMat = new THREE.SpriteMaterial({ map: flashTexture(), blending: THREE.AdditiveBlending, depthWrite: false, transparent: true });
  const flash = new THREE.Sprite(flashMat);
  flash.position.set(0, 0, -71);
  flash.visible = false;
  const flashLight = new THREE.PointLight(0xffb060, 0, 60, 1.2);
  flashLight.position.set(0, 1, -66);

  const rifle = new THREE.Group();
  rifle.add(rifleBody, mag, rightHand, flash, flashLight);
  rifle.position.set(0, -6.0, 8.0);      // il centro della finestra del mirino diventa l'origine
  const rig = new THREE.Group();
  rig.add(rifle);
  scene.add(rig);
  scene.add(leftHand);

  // la mano sinistra tiene il caricatore dal fondo (specchiata = sinistra)
  const lhLocal = new THREE.Object3D();
  lhLocal.position.set(0, -13.5, -12.2);
  lhLocal.rotation.set(0.38, 0, 0);
  lhLocal.scale.set(-1, 1, 1);
  mag.add(lhLocal);

  // ---------- posizioni ----------
  const HIP = { p: V(10, 0, -32), r: new THREE.Euler(0.22, 0.27, 0.5) };
  const ADS = { p: V(0, 0, -13.5), r: new THREE.Euler(0, 0, 0) };
  const qHip = new THREE.Quaternion(), qAds = new THREE.Quaternion();

  let aim = 0, aimTarget = 0;
  let kickT = -1, kickAds = false, kickSide = 0;
  let reloadT = -1, reloadDur = 1.8;
  let flashT = -1;
  let yawRate = 0, pitchRate = 0, swayX = 0, swayY = 0;
  let raf = 0, last = 0, running = false, time = 0, frameSkip = 0, hipLocked = false;

  function kickAmount() {
    if (kickT < 0) return 0;
    const UP = 0.04, BACK = 0.24;
    if (kickT < UP) { const u = kickT / UP; return u * (2 - u); }
    const u = (kickT - UP) / BACK;
    return u >= 1 ? 0 : 1 - smooth(u);
  }

  const tmpQ = new THREE.Quaternion(), tmpE = new THREE.Euler(), tmpM = new THREE.Matrix4();
  const magHome = mag.position.clone();

  function update(dt) {
    time += dt;
    aim += (aimTarget - aim) * (1 - Math.exp(-dt * 11));
    if (Math.abs(aimTarget - aim) < 0.001) aim = aimTarget;
    const a = smooth(aim);

    // posa base: fra fianco e mira, con un piccolo arco verso il basso durante il passaggio
    qHip.setFromEuler(HIP.r); qAds.setFromEuler(ADS.r);
    rig.position.lerpVectors(HIP.p, ADS.p, a);
    rig.position.y -= Math.sin(Math.PI * a) * 1.2;
    rig.quaternion.slerpQuaternions(qHip, qAds, a);

    // respiro + inerzia quando giri il telefono (l'arma resta un po' indietro)
    const br = 1 - 0.85 * a;
    swayX += (clamp(-yawRate * 0.012, -3, 3) - swayX) * (1 - Math.exp(-dt * 6));
    swayY += (clamp(pitchRate * 0.012, -3, 3) - swayY) * (1 - Math.exp(-dt * 6));
    rig.position.x += (Math.sin(time * 0.9) * 0.22 + swayX * 0.5) * br;
    rig.position.y += (Math.sin(time * 1.6) * 0.3 + swayY * 0.5) * br;
    let rx = Math.sin(time * 1.6 + 1) * 0.004 * br + swayY * 0.006 * br;
    let ry = swayX * 0.008 * br, rz = swayX * 0.01 * br;

    // rinculo
    const k = kickAmount();
    const kk = kickAds ? 0.35 : 1;
    rig.position.z += k * 2.4 * kk;
    rig.position.y += k * 0.5 * kk;
    rx += k * 0.075 * kk;
    ry += k * kickSide * 0.02 * kk;
    rz += k * kickSide * 0.03 * kk;
    if (kickT >= 0) { kickT += dt; if (kickT > 0.3) kickT = -1; }

    // ricarica
    let magDrop = 0, magHidden = false, lhVisible = false, lhAway = 0;
    if (reloadT >= 0) {
      const p = reloadT / reloadDur;
      const tilt = seg(p, 0, 0.16) * (1 - seg(p, 0.82, 1));
      // l'arma si gira verso sinistra e sale: il pozzetto del caricatore viene verso il centro
      rig.position.x -= tilt * 3;
      rig.position.y += tilt * 7;
      rig.position.z -= tilt * 4;
      rx -= tilt * 0.1; rz -= tilt * 0.75; ry += tilt * 0.35;
      if (p < 0.36) {
        // il caricatore vecchio cade
        const d = clamp((p - 0.14) / 0.22, 0, 1);
        magDrop = d * d * 30;
        if (p > 0.34) magHidden = true;
      } else if (p < 0.68) {
        // quello nuovo sale dal basso con la mano sinistra, poi lo spingo dentro
        const d = seg(p, 0.38, 0.6);
        magDrop = (1 - d) * 24 + 1.4 * (1 - seg(p, 0.6, 0.68));
        lhVisible = true;
      } else if (p < 0.86) {
        lhVisible = true;
        lhAway = seg(p, 0.7, 0.86);
      }
      // colpo di inserimento e poi lo sgancio dell'otturatore
      const bump = p >= 0.68 ? Math.exp(-(p - 0.68) * 40) : 0;
      const slap = p >= 0.8 ? Math.exp(-(p - 0.8) * 40) : 0;
      rig.position.y += bump * 0.9 - slap * 0.6;
      rz -= slap * 0.05;
      reloadT += dt;
      if (reloadT >= reloadDur) reloadT = -1;
    }
    mag.position.copy(magHome);
    mag.position.y -= magDrop;
    mag.position.z += magDrop * 0.12;
    mag.rotation.x = -magDrop * 0.006;
    mag.visible = !magHidden;

    tmpE.set(rx, ry, rz);
    tmpQ.setFromEuler(tmpE);
    rig.quaternion.multiply(tmpQ);

    // vampata
    if (flashT >= 0) {
      flashT += dt;
      if (flashT > 0.05) { flashT = -1; flash.visible = false; flashLight.intensity = 0; }
    }

    // mano sinistra: segue il caricatore, poi scende via
    rig.updateMatrixWorld(true);
    leftHand.visible = lhVisible;
    if (lhVisible) {
      leftHand.matrixAutoUpdate = false;
      leftHand.matrix.copy(lhLocal.matrixWorld);
      if (lhAway) leftHand.matrix.premultiply(tmpM.makeTranslation(-6 * lhAway, -30 * lhAway, 6 * lhAway));
      leftHand.matrixWorldNeedsUpdate = true;
    }
  }

  function animating() {
    return kickT >= 0 || reloadT >= 0 || flashT >= 0 || aim !== aimTarget
      || Math.abs(yawRate) + Math.abs(pitchRate) > 8 || Math.abs(swayX) + Math.abs(swayY) > 0.05;
  }
  function tick(now) {
    raf = running ? requestAnimationFrame(tick) : 0;
    // da fermo basta mezza frequenza (il respiro è lento): lascio più potenza al riconoscimento
    if (!animating() && (frameSkip++ & 1)) return;
    const dt = Math.min(0.05, Math.max(0, (now - last) / 1000));
    last = now;
    update(dt);
    renderer.render(scene, camera);
  }

  function resize() {
    const w = canvas.clientWidth || innerWidth, h = canvas.clientHeight || innerHeight;
    if (!w || !h) return;
    renderer.setSize(w, h, false);
    const aspect = w / h;
    // il lato corto dello schermo vede sempre 50°: l'arma ha la stessa grandezza in verticale e in orizzontale
    camera.fov = aspect < 1 ? (2 * Math.atan(Math.tan(THREE.MathUtils.degToRad(25)) / aspect) * 180) / Math.PI : 50;
    camera.aspect = aspect;
    camera.updateProjectionMatrix();
    // in basso a destra, canna verso il centro (in verticale un po' più stretta)
    if (!hipLocked) {
      if (aspect < 1) { HIP.p.set(5.5, -3, -31); HIP.r.set(0.2, 0.25, 0.5); }
      else { HIP.p.set(10, 0, -32); HIP.r.set(0.22, 0.27, 0.5); }
    }
    update(0);
    renderer.render(scene, camera);
  }

  return {
    resize,
    start() { if (running) return; running = true; last = performance.now(); raf = requestAnimationFrame(tick); },
    stop() { running = false; if (raf) cancelAnimationFrame(raf); raf = 0; },
    recoil() {
      kickT = 0; kickAds = aimTarget > 0.5; kickSide = Math.random() * 2 - 1;
      flashT = 0; flash.visible = true;
      flash.material.rotation = Math.random() * Math.PI;
      const s = (kickAds ? 12 : 20) + Math.random() * 6;
      flash.scale.set(s, s, 1);
      flashLight.intensity = 40;
    },
    reload(ms) { reloadDur = ms / 1000; reloadT = 0; },
    cancelReload() { reloadT = -1; },
    setAim(on) { aimTarget = on ? 1 : 0; },
    setMotion(yaw, pitch) { yawRate = yaw; pitchRate = pitch; },
    // luce della scena presa dalla fotocamera: l'arma si scurisce o schiarisce con l'ambiente
    setEnv(r, g, b) {
      const lum = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
      renderer.toneMappingExposure = clamp(0.55 + lum * 1.1, 0.55, 1.35);
      hemi.color.setRGB(0.55 + r / 510, 0.55 + g / 510, 0.55 + b / 510);
      scene.environmentIntensity = clamp(0.35 + lum * 0.8, 0.35, 1.0);
    },
    // per le prove: posa fissa
    _debug: { HIP, ADS, lock() { hipLocked = true; }, set(t) { aim = aimTarget = t; }, setReload(p) { reloadT = p * reloadDur; } },
  };
}
