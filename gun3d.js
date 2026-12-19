// Arma 3D in prima persona (three.js), costruita con forme semplici e materiali metallici.
// La camera è nell'origine e guarda verso -Z: il centro della finestra del mirino olografico
// sta sull'asse della visuale, quindi cade esattamente al centro dello schermo (dove va il colpo).
import * as THREE from './lib/three.min.js';
import { RoomEnvironment } from './lib/addons/RoomEnvironment.js';
import { RoundedBoxGeometry } from './lib/addons/RoundedBoxGeometry.js';

export function createGun(canvas) {
  const renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true, powerPreference: 'low-power' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
  renderer.setClearColor(0x000000, 0);

  const scene = new THREE.Scene();
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  const key = new THREE.DirectionalLight(0xffffff, 1.6);
  key.position.set(-6, 10, 6);
  scene.add(key);
  scene.add(new THREE.AmbientLight(0xffffff, 0.25));

  const camera = new THREE.PerspectiveCamera(50, 1, 0.5, 200);

  // ---------- materiali ----------
  const metal = new THREE.MeshStandardMaterial({ color: 0x3d424a, metalness: 0.75, roughness: 0.38 });
  const metalDark = new THREE.MeshStandardMaterial({ color: 0x24272c, metalness: 0.7, roughness: 0.45 });
  const polymer = new THREE.MeshStandardMaterial({ color: 0x2b2e33, metalness: 0.2, roughness: 0.7 });
  const black = new THREE.MeshStandardMaterial({ color: 0x0b0c0e, metalness: 0.3, roughness: 0.8 });
  const accent = new THREE.MeshStandardMaterial({ color: 0xc8502c, metalness: 0.4, roughness: 0.45 });
  const glass = new THREE.MeshStandardMaterial({
    color: 0x9fd0ff, metalness: 0.9, roughness: 0.04, transparent: true, opacity: 0.1, envMapIntensity: 1.6, depthWrite: false,
  });

  const gun = new THREE.Group();
  scene.add(gun);
  const box = (w, h, d, mat, x, y, z, r = 0.15) => {
    const m = new THREE.Mesh(new RoundedBoxGeometry(w, h, d, 3, Math.min(r, w / 2, h / 2, d / 2)), mat);
    m.position.set(x, y, z);
    gun.add(m);
    return m;
  };
  const cyl = (rt, rb, len, mat, x, y, z, axis = 'z', seg = 24) => {
    const m = new THREE.Mesh(new THREE.CylinderGeometry(rt, rb, len, seg), mat);
    if (axis === 'z') m.rotation.x = Math.PI / 2;
    if (axis === 'x') m.rotation.z = Math.PI / 2;
    m.position.set(x, y, z);
    gun.add(m);
    return m;
  };

  // misure in cm. Asse del mirino: y = 0. Superficie della slitta: y = -2.6
  const RAIL_Y = -2.6;

  // castello superiore (parte da z=-9: più vicino all'occhio c'è solo il tubo del calcio, più in basso)
  box(2.7, 3.6, 33, metal, 0, RAIL_Y - 0.5 - 1.8, -25.5, 0.35);
  box(2.9, 1.0, 31, metalDark, 0, RAIL_Y - 4.4, -26, 0.35);
  // tubo del calcio, sotto la linea di mira
  cyl(1.15, 1.15, 10, metalDark, 0, RAIL_Y - 3.6, -4.5);
  box(2.2, 2.2, 1.0, metalDark, 0, RAIL_Y - 3.0, -9.2, 0.3);
  // finestra di espulsione (lato destro) e assistenza di chiusura
  box(0.08, 1.4, 5.5, black, 1.53, RAIL_Y - 2.4, -17, 0.03);
  box(0.25, 1.6, 0.8, metalDark, 1.62, RAIL_Y - 1.4, -13.6, 0.08);
  cyl(0.55, 0.55, 1.4, metalDark, 1.9, RAIL_Y - 3.0, -10.5, 'x');
  cyl(0.42, 0.42, 1.5, metal, 2.0, RAIL_Y - 3.0, -10.5, 'x');
  // leva di armamento in fondo, vicino all'occhio
  box(1.4, 0.7, 2.2, metalDark, 0, RAIL_Y - 0.9, -10.6, 0.12);
  box(4.2, 0.7, 1.0, metalDark, 0, RAIL_Y - 0.9, -9.9, 0.2);
  box(0.9, 0.5, 0.8, accent, 1.8, RAIL_Y - 0.7, -9.9, 0.12);

  // paramano più largo, con slitta e feritoie
  box(3.7, 3.9, 38, polymer, 0, RAIL_Y - 0.5 - 2.0, -61, 0.5);
  for (let i = 0; i < 5; i++) {
    const z = -48 - i * 6;
    box(0.1, 0.8, 3.0, black, 1.86, RAIL_Y - 2.6, z, 0.05);
    box(0.1, 0.8, 3.0, black, -1.86, RAIL_Y - 2.6, z, 0.05);
  }
  // canna e spegnifiamma
  cyl(0.75, 0.75, 6, metalDark, 0, RAIL_Y - 2.4, -82);
  cyl(0.95, 0.95, 4.5, metal, 0, RAIL_Y - 2.4, -86, 'z', 8);

  // slitta picatinny: base + denti lungo tutto il castello e il paramano
  box(2.2, 0.5, 70, metalDark, 0, RAIL_Y - 0.25, -44, 0.06);
  for (let z = -10.5; z > -79; z -= 1.0) box(2.1, 0.3, 0.55, metal, 0, RAIL_Y + 0.05, z, 0.05);

  // ---------- mirino olografico (finestra aperta) ----------
  const SZ = -26;           // posizione del mirino lungo la canna
  // base di attacco alla slitta con leva rapida
  // (tutto sotto il bordo inferiore della finestra, così non copre la visuale)
  box(2.9, 0.9, 7.0, metalDark, 0, RAIL_Y + 0.45, SZ + 0.6, 0.2);
  box(0.5, 1.0, 2.6, metal, 1.7, RAIL_Y + 0.45, SZ + 1.6, 0.15);
  // corpo con l'elettronica dietro la finestra, basso
  box(3.2, 1.0, 3.0, metal, 0, RAIL_Y + 0.5, SZ + 3.6, 0.3);
  box(0.4, 0.45, 0.5, metalDark, 1.75, RAIL_Y + 0.6, SZ + 3.0, 0.1);
  box(0.4, 0.45, 0.5, metalDark, 1.75, RAIL_Y + 0.6, SZ + 4.0, 0.1);
  // cornice: rettangolo arrotondato con il foro, estruso in profondità
  const rr = (w, h, r) => {
    const s = new THREE.Shape();
    const x = -w / 2, y = -h / 2;
    s.moveTo(x + r, y); s.lineTo(x + w - r, y); s.quadraticCurveTo(x + w, y, x + w, y + r);
    s.lineTo(x + w, y + h - r); s.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    s.lineTo(x + r, y + h); s.quadraticCurveTo(x, y + h, x, y + h - r);
    s.lineTo(x, y + r); s.quadraticCurveTo(x, y, x + r, y);
    return s;
  };
  const outer = rr(4.6, 3.9, 0.9);
  outer.holes.push(rr(3.8, 3.1, 0.6));
  const hood = new THREE.Mesh(new THREE.ExtrudeGeometry(outer, { depth: 3.4, bevelEnabled: true, bevelThickness: 0.12, bevelSize: 0.1, bevelSegments: 3, curveSegments: 10 }), metal);
  hood.position.set(0, 0.1, SZ - 1.7);
  gun.add(hood);
  // vetro (davanti) con riflessi
  const pane = new THREE.Mesh(new THREE.PlaneGeometry(3.85, 3.15), glass);
  pane.position.set(0, 0.1, SZ - 1.55);
  gun.add(pane);

  // ---------- animazioni ----------
  let kick = 0, reload = 0, reloadTarget = 0, raf = 0;
  const rest = { y: 0, z: 0 };
  function apply() {
    gun.position.set(0, rest.y - reload * 5, rest.z + kick * 1.6);
    gun.rotation.set(kick * 0.045 - reload * 0.25, 0, reload * 0.55);
  }
  function tick() {
    raf = 0;
    kick *= 0.78;
    if (kick < 0.002) kick = 0;
    reload += (reloadTarget - reload) * 0.2;
    if (Math.abs(reloadTarget - reload) < 0.002) reload = reloadTarget;
    apply();
    renderer.render(scene, camera);
    if (kick || reload !== reloadTarget) raf = requestAnimationFrame(tick);
  }
  const animate = () => { if (!raf) raf = requestAnimationFrame(tick); };

  function resize() {
    const w = canvas.clientWidth || innerWidth, h = canvas.clientHeight || innerHeight;
    if (!w || !h) return;
    renderer.setSize(w, h, false);
    const aspect = w / h;
    // il lato corto dello schermo vede sempre 50°: l'arma ha la stessa grandezza in verticale e in orizzontale
    camera.fov = aspect < 1 ? (2 * Math.atan(Math.tan(THREE.MathUtils.degToRad(25)) / aspect) * 180) / Math.PI : 50;
    camera.aspect = aspect;
    camera.updateProjectionMatrix();
    apply();
    renderer.render(scene, camera);
  }

  return {
    resize,
    recoil() { kick = 1; animate(); },
    setReloading(on) { reloadTarget = on ? 1 : 0; animate(); },
  };
}
