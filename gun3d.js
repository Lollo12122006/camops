// Pistola 3D in prima persona (three.js) con un modello vero e texture fotografiche:
// "Service Pistol" di Mateusz Sadek, Poly Haven, licenza CC0 (vedi models/pistol/CREDITS.txt).
// Due posizioni: al fianco (in basso a destra) e in mira (tacca e mirino allineati al centro
// dello schermo, dove va il colpo). Misure in cm; la canna punta verso -Z.
import * as THREE from './lib/three.min.js';
import { RoomEnvironment } from './lib/addons/RoomEnvironment.js';
import { GLTFLoader } from './lib/addons/loaders/GLTFLoader.js';

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const smooth = (x) => { x = clamp(x, 0, 1); return x * x * (3 - 2 * x); };
const seg = (p, a, b) => smooth((p - a) / (b - a));

function flashTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d');
  g.translate(64, 64);
  for (let i = 0; i < 5; i++) {
    g.rotate((Math.PI * 2) / 5 + (i % 2) * 0.15);
    const gr = g.createLinearGradient(0, 0, 60, 0);
    gr.addColorStop(0, 'rgba(255,240,200,1)'); gr.addColorStop(1, 'rgba(255,140,30,0)');
    g.fillStyle = gr;
    g.beginPath(); g.moveTo(0, -6); g.lineTo(i % 2 ? 44 : 60, 0); g.lineTo(0, 6); g.fill();
  }
  const rg = g.createRadialGradient(0, 0, 0, 0, 0, 36);
  rg.addColorStop(0, 'rgba(255,255,240,1)'); rg.addColorStop(0.35, 'rgba(255,200,100,.85)'); rg.addColorStop(1, 'rgba(255,120,20,0)');
  g.fillStyle = rg; g.beginPath(); g.arc(0, 0, 36, 0, Math.PI * 2); g.fill();
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

export function createGun(canvas) {
  const renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true, powerPreference: 'high-performance' });
  // 1.5 basta e lascia potenza al riconoscimento delle persone
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.0;
  renderer.setClearColor(0x000000, 0);

  const scene = new THREE.Scene();
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  scene.environmentIntensity = 0.8;
  const hemi = new THREE.HemisphereLight(0xe6eef5, 0x4a4438, 0.7);
  scene.add(hemi);
  const key = new THREE.DirectionalLight(0xfff4e6, 2.0);
  key.position.set(-30, 60, 25);
  scene.add(key);
  const rim = new THREE.DirectionalLight(0xbfd4ff, 0.7);
  rim.position.set(40, 10, -40);
  scene.add(rim);

  const camera = new THREE.PerspectiveCamera(50, 1, 1, 400);

  // ---------- montaggio: l'origine del "rig" è la punta del mirino anteriore ----------
  const rig = new THREE.Group();
  scene.add(rig);
  const model = new THREE.Group();      // in cm, canna verso -Z
  model.rotation.y = Math.PI / 2;        // nel file la canna punta verso +X
  model.scale.setScalar(100);            // il file è in metri
  // punta del mirino anteriore nel file: x 10.3 cm, y 7.1 cm
  model.position.set(0, -7.1, 10.3);
  rig.add(model);

  const flash = new THREE.Sprite(new THREE.SpriteMaterial({ map: flashTexture(), blending: THREE.AdditiveBlending, depthWrite: false, transparent: true }));
  flash.visible = false;
  rig.add(flash);
  const flashLight = new THREE.PointLight(0xffb060, 0, 50, 1.2);
  rig.add(flashLight);

  let parts = null, ready = false;
  const loader = new GLTFLoader();
  loader.load('./models/pistol/service_pistol_1k.gltf', (gltf) => {
    const byName = {};
    gltf.scene.traverse((o) => { if (o.name) byName[o.name.replace('service_pistol_', '')] = o; });
    for (const k of ['pistol_b', 'slide_b', 'hammer_b', 'trigger_b', 'magazine_empty', 'bullet']) if (byName[k]) byName[k].visible = false;
    const mag = byName.magazine_loaded;
    mag.position.set(0, 0, 0);            // nel file è messo di fianco: lo rimetto nell'impugnatura
    model.add(gltf.scene);
    parts = {
      slide: byName.slide_a, slideX: byName.slide_a.position.x,
      hammer: byName.hammer_a, trigger: byName.trigger_a,
      mag, magY: 0,
    };
    // la canna finisce a x ≈ 17.4 cm nel file
    const muzzle = new THREE.Vector3(0.178, 0.045, 0);
    model.localToWorld(muzzle); rig.worldToLocal(muzzle);
    flash.position.copy(muzzle); flashLight.position.copy(muzzle);
    renderer.compile(scene, camera);
    ready = true;
    dirty = true;
    if (running) kick();
  }, undefined, (e) => console.warn('modello arma non caricato', e));

  // ---------- posizioni ----------
  const HIP = { p: new THREE.Vector3(8, -5, -34), r: new THREE.Euler(0.08, 0.3, 0.15) };
  const ADS = { p: new THREE.Vector3(0, 0, -27), r: new THREE.Euler(0.018, 0, 0) };
  const qHip = new THREE.Quaternion(), qAds = new THREE.Quaternion();

  let aim = 0, aimTarget = 0;
  let kickT = -1, kickAds = false, kickSide = 0;
  let reloadT = -1, reloadDur = 1.8;
  let flashT = -1;
  let yawRate = 0, pitchRate = 0, swayX = 0, swayY = 0;
  let raf = 0, last = 0, running = false, dirty = true, hipLocked = false;
  const tmpQ = new THREE.Quaternion(), tmpE = new THREE.Euler();

  function kickAmount() {
    if (kickT < 0) return 0;
    const UP = 0.035, BACK = 0.2;
    if (kickT < UP) { const u = kickT / UP; return u * (2 - u); }
    const u = (kickT - UP) / BACK;
    return u >= 1 ? 0 : 1 - smooth(u);
  }

  function update(dt) {
    aim += (aimTarget - aim) * (1 - Math.exp(-dt * 12));
    if (Math.abs(aimTarget - aim) < 0.001) aim = aimTarget;
    const a = smooth(aim);
    qHip.setFromEuler(HIP.r); qAds.setFromEuler(ADS.r);
    rig.position.lerpVectors(HIP.p, ADS.p, a);
    rig.position.y -= Math.sin(Math.PI * a) * 1.5;
    rig.quaternion.slerpQuaternions(qHip, qAds, a);

    // l'arma resta un po' indietro quando giri il telefono
    const br = 1 - 0.8 * a;
    swayX += (clamp(-yawRate * 0.012, -3, 3) - swayX) * (1 - Math.exp(-dt * 7));
    swayY += (clamp(pitchRate * 0.012, -3, 3) - swayY) * (1 - Math.exp(-dt * 7));
    rig.position.x += swayX * 0.5 * br;
    rig.position.y += swayY * 0.5 * br;
    let rx = swayY * 0.006 * br, ry = swayX * 0.008 * br, rz = swayX * 0.01 * br;

    // rinculo: la pistola sale e torna, il carrello scorre indietro
    const k = kickAmount();
    const kk = kickAds ? 0.6 : 1;
    rig.position.z += k * 1.8 * kk;
    rig.position.y += k * 0.6 * kk;
    rx += k * 0.12 * kk;
    ry += k * kickSide * 0.015;
    rz += k * kickSide * 0.03;
    if (kickT >= 0) { kickT += dt; if (kickT > 0.25) kickT = -1; }

    // ricarica: la pistola si gira, il caricatore scende ed esce, quello nuovo entra, carrello avanti
    let magDrop = 0, magHidden = false, slideBack = 0;
    if (reloadT >= 0) {
      const p = reloadT / reloadDur;
      const tilt = seg(p, 0, 0.15) * (1 - seg(p, 0.82, 1));
      // la pistola sale verso il centro con la canna in alto: si vede il fondo dell'impugnatura
      rig.position.x -= tilt * 5;
      rig.position.y += tilt * 9;
      rig.position.z -= tilt * 2;
      rx += tilt * 0.75; rz -= tilt * 0.35; ry += tilt * 0.3;
      if (p < 0.38) {
        const d = clamp((p - 0.14) / 0.24, 0, 1);
        magDrop = d * d * 0.3;
        if (p > 0.35) magHidden = true;
      } else if (p < 0.7) {
        magDrop = (1 - seg(p, 0.4, 0.66)) * 0.22;
      }
      // il carrello resta aperto (caricatore vuoto) e scatta avanti alla fine
      slideBack = p < 0.74 ? 1 : 1 - seg(p, 0.74, 0.79);
      const bump = p >= 0.66 ? Math.exp(-(p - 0.66) * 45) : 0;
      const snap = p >= 0.76 ? Math.exp(-(p - 0.76) * 45) : 0;
      rig.position.y += bump * 0.8;
      rx += snap * 0.06;
      reloadT += dt;
      if (reloadT >= reloadDur) reloadT = -1;
    }
    tmpE.set(rx, ry, rz);
    tmpQ.setFromEuler(tmpE);
    rig.quaternion.multiply(tmpQ);

    if (parts) {
      const slideKick = kickT >= 0 && kickT < 0.09 ? Math.sin((kickT / 0.09) * Math.PI) : 0;
      parts.slide.position.x = parts.slideX - 0.022 * Math.max(slideKick, slideBack);
      parts.hammer.rotation.z = -0.5 * Math.max(slideKick, slideBack);
      parts.trigger.rotation.z = kickT >= 0 && kickT < 0.12 ? -0.15 : 0;
      parts.mag.position.y = -magDrop;
      parts.mag.visible = !magHidden;
    }

    if (flashT >= 0) {
      flashT += dt;
      if (flashT > 0.05) { flashT = -1; flash.visible = false; flashLight.intensity = 0; }
    }
  }

  function animating() {
    return kickT >= 0 || reloadT >= 0 || flashT >= 0 || aim !== aimTarget
      || Math.abs(yawRate) + Math.abs(pitchRate) > 6 || Math.abs(swayX) + Math.abs(swayY) > 0.03;
  }
  // disegno solo quando qualcosa si muove: da ferma l'arma non costa niente
  function tick(now) {
    raf = 0;
    if (!running) return;
    const dt = Math.min(0.05, Math.max(0, (now - last) / 1000));
    last = now;
    if (ready) {
      update(dt);
      renderer.render(scene, camera);
    }
    dirty = false;
    if (animating()) raf = requestAnimationFrame(tick);
  }
  function kick() {
    if (!raf && running) { last = performance.now(); raf = requestAnimationFrame(tick); }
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
    if (!hipLocked) {
      if (aspect < 1) HIP.p.set(4.5, -11, -36);
      else HIP.p.set(8, -5, -34);
    }
    if (ready) { update(0); renderer.render(scene, camera); }
  }

  return {
    resize,
    start() { running = true; kick(); },
    stop() { running = false; if (raf) cancelAnimationFrame(raf); raf = 0; },
    recoil() {
      kickT = 0; kickAds = aimTarget > 0.5; kickSide = Math.random() * 2 - 1;
      flashT = 0; flash.visible = true;
      flash.material.rotation = Math.random() * Math.PI;
      const s = (kickAds ? 9 : 11) + Math.random() * 4;
      flash.scale.set(s, s, 1);
      flashLight.intensity = 30;
      kick();
    },
    reload(ms) { reloadDur = ms / 1000; reloadT = 0; kick(); },
    cancelReload() { reloadT = -1; kick(); },
    setAim(on) { aimTarget = on ? 1 : 0; kick(); },
    setMotion(yaw, pitch) { yawRate = yaw; pitchRate = pitch; if (Math.abs(yaw) + Math.abs(pitch) > 6) kick(); },
    // luce della scena presa dalla fotocamera: l'arma si scurisce o schiarisce con l'ambiente
    setEnv(r, g, b) {
      const lum = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
      renderer.toneMappingExposure = clamp(0.6 + lum * 1.0, 0.6, 1.4);
      hemi.color.setRGB(0.55 + r / 510, 0.55 + g / 510, 0.55 + b / 510);
      scene.environmentIntensity = clamp(0.4 + lum * 0.8, 0.4, 1.1);
      if (ready && !raf) { update(0); renderer.render(scene, camera); }
    },
    isReady: () => ready,
    // per le prove: posa fissa
    _debug: {
      HIP, ADS, lock() { hipLocked = true; }, set(t) { aim = aimTarget = t; },
      setReload(p) { reloadT = p * reloadDur; },
      render() { update(0); renderer.render(scene, camera); },
    },
  };
}
