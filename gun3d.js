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

  // ---------- materiali: alluminio anodizzato nero opaco, come i mirini veri ----------
  const anod = new THREE.MeshStandardMaterial({ color: 0x1b1d20, metalness: 0.55, roughness: 0.5 });
  const anodEdge = new THREE.MeshStandardMaterial({ color: 0x2a2d31, metalness: 0.65, roughness: 0.4 });
  const rubber = new THREE.MeshStandardMaterial({ color: 0x111214, metalness: 0.0, roughness: 0.9 });
  const steel = new THREE.MeshStandardMaterial({ color: 0x55595f, metalness: 0.9, roughness: 0.3 });
  const glassFront = new THREE.MeshStandardMaterial({
    color: 0x6fb8a8, metalness: 1.0, roughness: 0.02, transparent: true, opacity: 0.12, envMapIntensity: 2.0, depthWrite: false,
  });
  const glassRear = new THREE.MeshStandardMaterial({
    color: 0xb090ff, metalness: 1.0, roughness: 0.02, transparent: true, opacity: 0.05, envMapIntensity: 1.5, depthWrite: false,
  });

  const gun = new THREE.Group();
  scene.add(gun);
  const box = (w, h, d, mat, x, y, z, r = 0.12) => {
    const m = new THREE.Mesh(new RoundedBoxGeometry(w, h, d, 3, Math.min(r, w / 2, h / 2, d / 2)), mat);
    m.position.set(x, y, z);
    gun.add(m);
    return m;
  };
  const cyl = (rad, len, mat, x, y, z, axis = 'x', seg = 20) => {
    const m = new THREE.Mesh(new THREE.CylinderGeometry(rad, rad, len, seg), mat);
    if (axis === 'z') m.rotation.x = Math.PI / 2;
    if (axis === 'x') m.rotation.z = Math.PI / 2;
    m.position.set(x, y, z);
    gun.add(m);
    return m;
  };
  const rr = (w, h, r) => {
    const s = new THREE.Shape();
    const x = -w / 2, y = -h / 2;
    s.moveTo(x + r, y); s.lineTo(x + w - r, y); s.quadraticCurveTo(x + w, y, x + w, y + r);
    s.lineTo(x + w, y + h - r); s.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    s.lineTo(x + r, y + h); s.quadraticCurveTo(x, y + h, x, y + h - r);
    s.lineTo(x, y + r); s.quadraticCurveTo(x, y, x + r, y);
    return s;
  };

  // Misure in cm. Asse di mira: y = 0. Il mirino è a 22 cm dall'occhio: finestra grande, cornice sottile.
  const SZ = -22;
  const RAIL_Y = -2.9;

  // ---------- mirino olografico ----------
  // cappuccio: cornice sottile con foro grande (si vede attraverso quasi tutto)
  const hoodShape = rr(5.2, 4.3, 0.7);
  hoodShape.holes.push(rr(4.6, 3.75, 0.45));
  const hood = new THREE.Mesh(new THREE.ExtrudeGeometry(hoodShape, {
    depth: 4.2, bevelEnabled: true, bevelThickness: 0.08, bevelSize: 0.06, bevelSegments: 2, curveSegments: 12,
  }), anod);
  hood.position.set(0, 0.15, SZ - 2.1);
  gun.add(hood);
  // bordino anteriore leggermente più chiaro (cattura la luce)
  const lipShape = rr(5.3, 4.4, 0.72);
  lipShape.holes.push(rr(4.7, 3.82, 0.47));
  const lip = new THREE.Mesh(new THREE.ExtrudeGeometry(lipShape, { depth: 0.25, bevelEnabled: false, curveSegments: 12 }), anodEdge);
  lip.position.set(0, 0.15, SZ - 2.25);
  gun.add(lip);
  // vetri: anteriore con trattamento verde-azzurro, posteriore appena viola
  const pf = new THREE.Mesh(new THREE.PlaneGeometry(4.62, 3.77), glassFront);
  pf.position.set(0, 0.15, SZ - 1.6);
  gun.add(pf);
  const pr = new THREE.Mesh(new THREE.PlaneGeometry(4.62, 3.77), glassRear);
  pr.position.set(0, 0.15, SZ + 1.4);
  gun.add(pr);
  // corpo basso con elettronica e pulsanti (sotto il bordo della finestra)
  box(4.0, 1.05, 6.4, anod, 0, RAIL_Y + 0.85, SZ + 0.8, 0.3);
  box(3.0, 0.4, 1.8, anodEdge, 0, RAIL_Y + 1.2, SZ + 3.2, 0.15);
  box(0.7, 0.3, 0.7, rubber, -0.8, RAIL_Y + 1.35, SZ + 3.2, 0.12);
  box(0.7, 0.3, 0.7, rubber, 0.8, RAIL_Y + 1.35, SZ + 3.2, 0.12);
  // vano batteria sul lato e leva di aggancio rapido
  cyl(0.55, 0.7, anodEdge, -2.25, RAIL_Y + 0.9, SZ - 0.4);
  box(0.4, 0.9, 2.4, anodEdge, 2.2, RAIL_Y + 0.35, SZ + 1.2, 0.15);
  cyl(0.28, 0.5, steel, 2.45, RAIL_Y + 0.35, SZ + 1.2);
  // base di attacco
  box(2.6, 0.55, 6.8, anod, 0, RAIL_Y + 0.28, SZ + 0.8, 0.12);

  // ---------- un pezzo di slitta e la parte alta del castello, che spariscono in basso ----------
  box(2.1, 0.45, 30, anod, 0, RAIL_Y - 0.25, -22, 0.05);
  for (let z = -8; z > -36; z -= 1.0) box(2.0, 0.28, 0.55, anodEdge, 0, RAIL_Y + 0.05, z, 0.04);
  box(2.8, 3.0, 30, anod, 0, RAIL_Y - 2.0, -22, 0.4);

  // ---------- animazioni ----------
  // il rinculo segue il tempo, non i frame: se il telefono perde un frame (l'analisi dello sparo
  // blocca per qualche decina di ms) l'arma riparte da dove era, senza scatti
  let kickT = -1, reload = 0, reloadTarget = 0, raf = 0, last = 0;
  const rest = { y: 0, z: 0 };
  const KICK_UP = 0.045, KICK_BACK = 0.22;
  function kickAmount() {
    if (kickT < 0) return 0;
    if (kickT < KICK_UP) { const u = kickT / KICK_UP; return u * (2 - u); }
    const u = (kickT - KICK_UP) / KICK_BACK;
    if (u >= 1) return 0;
    return 1 - u * u * (3 - 2 * u);
  }
  function apply() {
    const k = kickAmount();
    gun.position.set(0, rest.y - reload * 5 - k * 0.12, rest.z + k * 1.1);
    gun.rotation.set(k * 0.03 - reload * 0.25, 0, reload * 0.55);
  }
  function tick(now) {
    raf = 0;
    const dt = Math.min(0.033, Math.max(0, (now - last) / 1000));
    last = now;
    if (kickT >= 0) { kickT += dt; if (kickT > KICK_UP + KICK_BACK) kickT = -1; }
    const f = 1 - Math.exp(-dt * 12);
    reload += (reloadTarget - reload) * f;
    if (Math.abs(reloadTarget - reload) < 0.002) reload = reloadTarget;
    apply();
    renderer.render(scene, camera);
    if (kickT >= 0 || reload !== reloadTarget) raf = requestAnimationFrame(tick);
  }
  const animate = () => { if (!raf) { last = performance.now(); raf = requestAnimationFrame(tick); } };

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
    recoil() { kickT = 0; animate(); },
    setReloading(on) { reloadTarget = on ? 1 : 0; animate(); },
  };
}
