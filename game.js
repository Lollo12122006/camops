import { createGun } from './gun3d.js?v=4';
import { FilesetResolver, PoseLandmarker, ObjectDetector, ImageSegmenter } from './lib/vision_bundle.mjs';

// ---------- regole ----------
const DAMAGE = { head: 34, torso: 20, limb: 12 };
const ZONE_LABEL = { head: 'TESTA', torso: 'BUSTO', limb: 'ARTO' };
const MAG_SIZE = 12;
const RELOAD_MS = 1800;
const FIRE_COOLDOWN_MS = 260;
const PEER_PREFIX = 'camops-v1-';
const ZOOMS = [1, 2, 3];
// porzioni del fotogramma analizzate (lato del quadrato centrale / lato corto del video).
// Le più piccole "ingrandiscono" il centro: le persone lontane diventano grandi per i modelli.
const LOOP_SCALES = [0.3, 1.0, 0.55];
const CROP_PX = 512;
const AIM_ASSIST = 0.025;   // raggio di tolleranza attorno al puntino, in frazione dell'area analizzata

// ---------- dom ----------
const $ = (id) => document.getElementById(id);
const screens = ['home', 'lobby', 'game', 'end'];
const show = (name) => { for (const s of screens) $(s).classList.toggle('active', s === name); };
const isActive = (name) => $(name).classList.contains('active');
const video = $('cam');
const overlay = $('overlay');
const octx = overlay.getContext('2d');
const crop = document.createElement('canvas');
crop.width = crop.height = CROP_PX;
const cctx = crop.getContext('2d');

// ---------- stato ----------
let landmarker = null, detector = null, segmenter = null, personIdx = 15;
let stream = null;
let role = null;           // 'host' | 'guest' | 'training'
let myName = localStorage.getItem('camops-name') || '';
let enemyName = 'NEMICO';
let debug = false, zoomIdx = 0, loopOn = false, lastDebug = null;

const st = {
  round: 0, dealt: 0, enemyDealt: 0, enemyHpReported: 100, lastZone: null,
  maxHp: 100, myWins: 0, enemyWins: 0,
  ammo: MAG_SIZE, reloading: false, lastShot: 0, live: false, ended: false, starting: false,
  wantRematch: false, enemyWantsRematch: false,
  shots: 0, hits: 0, heads: 0,
};
const myHp = () => Math.max(0, st.maxHp - st.enemyDealt);
const enemyHp = () => Math.max(0, Math.min(st.maxHp - st.dealt, st.enemyHpReported));
// impostazioni della partita, scelte da chi la crea
const cfg = {
  rounds: Number(localStorage.getItem('camops-rounds')) || 3,
  hp: Number(localStorage.getItem('camops-hp')) || 100,
};
const winsNeeded = () => Math.floor(cfg.rounds / 2) + 1;

$('nameInput').value = myName;

// arma 3D (se il telefono non supporta il 3D resta quella disegnata)
let gun3d = null;
try {
  gun3d = createGun($('gun3d'));
  $('game').classList.add('has3d');
} catch (e) { console.warn('3D non disponibile', e); }
addEventListener('resize', () => gun3d && isActive('game') && gun3d.resize());

// ---------- fotocamera e modelli ----------
let camStarting = null, engineReady = false;
function startCamera() {
  if (stream) return Promise.resolve();
  if (!camStarting) camStarting = openCamera().finally(() => { camStarting = null; });
  return camStarting;   // se è già in avvio non ne apro un'altra (su iPhone richiederebbe di nuovo il permesso)
}
async function openCamera() {
  const s = await navigator.mediaDevices.getUserMedia({
    audio: false,
    video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } },
  });
  stream = s;
  const track = stream.getVideoTracks()[0];
  try { await track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] }); } catch {}
  video.srcObject = stream;
  await video.play().catch(() => {});
  await new Promise((res) => {
    if (video.readyState >= 2 && video.videoWidth) return res();
    video.onloadeddata = () => res();
  });
}
function stopCamera() {
  engineReady = false;
  if (stream) stream.getTracks().forEach((t) => t.stop());
  stream = null;
  video.srcObject = null;
}

async function make(fn, first) {
  const other = first === 'GPU' ? 'CPU' : 'GPU';
  try { return await fn(first); } catch (e) { console.warn(first + ' non disponibile', e); return fn(other); }
}

async function loadModels() {
  const fileset = await FilesetResolver.forVisionTasks('./wasm');
  if (!segmenter) {
    segmenter = await make((delegate) => ImageSegmenter.createFromOptions(fileset, {
      baseOptions: { modelAssetPath: './models/deeplab_v3.tflite', delegate },
      runningMode: 'IMAGE', outputCategoryMask: true, outputConfidenceMasks: false,
    }), 'GPU');
    const labels = segmenter.getLabels ? segmenter.getLabels() : [];
    const i = labels.findIndex((l) => String(l).toLowerCase() === 'person');
    if (i >= 0) personIdx = i;
  }
  if (!detector) {
    // il rilevatore gira su CPU: lascia la GPU agli altri due modelli
    detector = await make((delegate) => ObjectDetector.createFromOptions(fileset, {
      baseOptions: { modelAssetPath: './models/efficientdet_lite0.tflite', delegate },
      runningMode: 'IMAGE', scoreThreshold: 0.25, maxResults: 5, categoryAllowlist: ['person'],
    }), 'CPU');
  }
}
// il modello della posa serve solo alla vista 👁: lo carico quando la accendi
// (la prima esecuzione blocca il telefono per qualche secondo, quindi la faccio subito, non al primo sparo)
let posePromise = null;
function loadPose() {
  if (landmarker || posePromise) return posePromise;
  posePromise = (async () => {
    const fileset = await FilesetResolver.forVisionTasks('./wasm');
    const lm = await make((delegate) => PoseLandmarker.createFromOptions(fileset, {
      baseOptions: { modelAssetPath: './models/pose_landmarker_lite.task', delegate },
      runningMode: 'IMAGE', numPoses: 2,
      minPoseDetectionConfidence: 0.3, minPosePresenceConfidence: 0.3,
    }), 'GPU');
    try { lm.detect(crop); } catch {}
    landmarker = lm;
  })().catch((e) => { console.warn(e); posePromise = null; });
  return posePromise;
}

let enginePromise = null;
function initEngine() {
  if (!enginePromise) {
    enginePromise = (async () => {
      setLoading('Avvio fotocamera…');
      await startCamera();
      setLoading('Carico il riconoscimento persone… (solo la prima volta ci vuole un po\')');
      await loadModels();
      // primo giro a vuoto: la prima esecuzione è lenta, meglio adesso che al primo sparo
      try { grabCrop(1.0); segmenter.segment(crop, () => {}); detector.detect(crop); } catch {}
      engineReady = true;
    })().catch((e) => { enginePromise = null; throw e; });
  }
  return enginePromise;
}
function setLoading(txt) {
  if (txt) { $('loading').classList.remove('hidden'); $('loadingTxt').textContent = txt; }
  else $('loading').classList.add('hidden');
}

// ---------- analisi dell'immagine ----------
// fotogramma congelato al momento dello sparo: l'analisi lavora su questo, non sul video che va avanti
const snap = document.createElement('canvas');
const sctx = snap.getContext('2d');
let snapRegion = null; // { x, y, S } nel video
function takeSnapshot() {
  const vw = video.videoWidth, vh = video.videoHeight;
  if (!vw || !vh) { snapRegion = null; return; }
  const S = Math.max(160, Math.min(vw, vh) / curZoom());
  const x = (vw - S) / 2, y = (vh - S) / 2, px = Math.round(Math.min(S, 1080));
  if (snap.width !== px) { snap.width = px; snap.height = px; }
  sctx.drawImage(video, x, y, S, S, 0, 0, px, px);
  snapRegion = { x, y, S };
}
function grabCrop(scale, fromSnap = false) {
  const vw = video.videoWidth, vh = video.videoHeight;
  const S = Math.max(160, (Math.min(vw, vh) * scale) / curZoom());
  const sx = (vw - S) / 2, sy = (vh - S) / 2;
  if (fromSnap && snapRegion) {
    const k = snap.width / snapRegion.S;
    cctx.drawImage(snap, (sx - snapRegion.x) * k, (sy - snapRegion.y) * k, S * k, S * k, 0, 0, CROP_PX, CROP_PX);
  } else cctx.drawImage(video, sx, sy, S, S, 0, 0, CROP_PX, CROP_PX);
  return { sx, sy, S };
}

function analyze(scale, { det = true, pose = false, fromSnap = false } = {}) {
  if (!segmenter || video.readyState < 2 || !video.videoWidth) return null;
  const r = { region: grabCrop(scale, fromSnap), mask: null, mw: 0, mh: 0, boxes: [], poses: [] };
  try {
    segmenter.segment(crop, (res) => {
      const m = res.categoryMask;
      if (m) { r.mask = m.getAsUint8Array().slice(); r.mw = m.width; r.mh = m.height; }
    });
  } catch (e) { console.warn(e); }
  if (det && detector) {
    try {
      const d = detector.detect(crop);
      r.boxes = (d.detections || []).map((x) => ({ ...x.boundingBox, score: x.categories?.[0]?.score ?? 0 }));
    } catch (e) { console.warn(e); }
  }
  r.segHit = segCenter(r);
  const c = CROP_PX / 2;
  const boxNear = r.boxes.some((b) => c >= b.originX && c <= b.originX + b.width && c >= b.originY && c <= b.originY + b.height);
  if (pose && landmarker && (r.segHit || boxNear || scale >= 1)) {
    try { r.poses = landmarker.detect(crop).landmarks || []; } catch (e) { console.warn(e); }
  }
  return r;
}

// la sagoma (maschera pixel per pixel) passa sotto il puntino? con un po' di tolleranza
function segCenter(r) {
  if (!r.mask) return false;
  const { mask, mw, mh } = r;
  const cx = mw / 2, cy = mh / 2, rad = Math.max(2, mw * AIM_ASSIST);
  const step = Math.max(1, rad / 3);
  for (let dy = -rad; dy <= rad; dy += step) {
    for (let dx = -rad; dx <= rad; dx += step) {
      if (dx * dx + dy * dy > rad * rad) continue;
      const x = Math.round(cx + dx), y = Math.round(cy + dy);
      if (mask[y * mw + x] === personIdx) return true;
    }
  }
  return false;
}

// ---------- zone del corpo ----------
const L = { nose: 0, lEar: 7, rEar: 8, lSh: 11, rSh: 12, lEl: 13, rEl: 14, lWr: 15, rWr: 16, lHip: 23, rHip: 24, lKn: 25, rKn: 26, lAn: 27, rAn: 28 };
const ARMS = [[L.lSh, L.lEl], [L.lEl, L.lWr], [L.rSh, L.rEl], [L.rEl, L.rWr]];
const LEGS = [[L.lHip, L.lKn], [L.lKn, L.lAn], [L.rHip, L.rKn], [L.rKn, L.rAn]];
const VIS = 0.3;

function distToSeg(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay, len2 = dx * dx + dy * dy || 1;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}
function pointInPoly(px, py, pts) {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, yi] = pts[i], [xj, yj] = pts[j];
    if ((yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
function bodyGeom(lm, W, H) {
  const p = lm.map((k) => ({ x: k.x * W, y: k.y * H, v: k.visibility ?? 1 }));
  const shW = Math.hypot(p[L.lSh].x - p[L.rSh].x, p[L.lSh].y - p[L.rSh].y);
  const hipMid = { x: (p[L.lHip].x + p[L.rHip].x) / 2, y: (p[L.lHip].y + p[L.rHip].y) / 2 };
  const shMid = { x: (p[L.lSh].x + p[L.rSh].x) / 2, y: (p[L.lSh].y + p[L.rSh].y) / 2 };
  const torsoLen = Math.hypot(shMid.x - hipMid.x, shMid.y - hipMid.y);
  const scale = Math.max(shW, torsoLen * 0.6, 6);
  const earW = Math.hypot(p[L.lEar].x - p[L.rEar].x, p[L.lEar].y - p[L.rEar].y);
  const headR = Math.max(earW * 0.8, scale * 0.4);
  const earMid = { x: (p[L.lEar].x + p[L.rEar].x) / 2, y: (p[L.lEar].y + p[L.rEar].y) / 2 };
  const head = { x: (p[L.nose].x + earMid.x) / 2, y: (p[L.nose].y + earMid.y) / 2 - headR * 0.15 };
  const grow = scale * 0.15, cx = (shMid.x + hipMid.x) / 2, cy = (shMid.y + hipMid.y) / 2;
  const torso = [p[L.lSh], p[L.rSh], p[L.rHip], p[L.lHip]].map((q) => {
    const dx = q.x - cx, dy = q.y - cy, d = Math.hypot(dx, dy) || 1;
    return [q.x + (dx / d) * grow, q.y + (dy / d) * grow];
  });
  return { p, scale, head, headR, torso, shMid, hipMid, armR: scale * 0.16, legR: scale * 0.2 };
}

// colpo preciso sullo scheletro
function zoneFromPose(lm) {
  const c = CROP_PX / 2, g = bodyGeom(lm, CROP_PX, CROP_PX), { p } = g;
  if (Math.max(p[L.nose].v, p[L.lEar].v, p[L.rEar].v) > VIS && Math.hypot(c - g.head.x, c - g.head.y) <= g.headR) return 'head';
  if (Math.min(p[L.lSh].v, p[L.rSh].v) > VIS && pointInPoly(c, c, g.torso)) return 'torso';
  for (const [a, b] of ARMS) if (p[a].v > VIS && p[b].v > VIS && distToSeg(c, c, p[a].x, p[a].y, p[b].x, p[b].y) <= g.armR) return 'limb';
  for (const [a, b] of LEGS) if (p[a].v > VIS && p[b].v > VIS && distToSeg(c, c, p[a].x, p[a].y, p[b].x, p[b].y) <= g.legR) return 'limb';
  return null;
}
// la sagoma è stata colpita ma il puntino è fuori dalle zone precise: scelgo la zona dall'altezza
function zoneFromPoseHeight(lm) {
  const c = CROP_PX / 2, g = bodyGeom(lm, CROP_PX, CROP_PX);
  const headBottom = g.head.y + g.headR * 0.8;
  if (c < headBottom) return 'head';
  if (c < g.hipMid.y + g.scale * 0.1) return 'torso';
  return 'limb';
}
function zoneFromFraction(f) { return f < 0.15 ? 'head' : f < 0.52 ? 'torso' : 'limb'; }
function boxContains(b, shrink) {
  const c = CROP_PX / 2, mx = b.width * shrink;
  return c >= b.originX + mx && c <= b.originX + b.width - mx && c >= b.originY && c <= b.originY + b.height;
}
// altezza della sagoma nella colonna del mirino
function maskFraction(r) {
  const { mask, mw, mh } = r;
  const x = Math.round(mw / 2), cy = Math.round(mh / 2);
  let top = cy, bot = cy, gap = 0;
  for (let y = cy; y >= 0; y--) { if (mask[y * mw + x] === personIdx) { top = y; gap = 0; } else if (++gap > mh * 0.04) break; }
  gap = 0;
  for (let y = cy; y < mh; y++) { if (mask[y * mw + x] === personIdx) { bot = y; gap = 0; } else if (++gap > mh * 0.04) break; }
  if (bot - top < mh * 0.05) return null;
  return (cy - top) / (bot - top);
}

const MIN_PERSON_SCORE = 0.35;
// il torso dello scheletro cade dentro il riquadro della persona?
function poseInBox(lm, b) {
  const g = bodyGeom(lm, CROP_PX, CROP_PX);
  const x = (g.shMid.x + g.hipMid.x) / 2, y = (g.shMid.y + g.hipMid.y) / 2;
  const mx = b.width * 0.1, my = b.height * 0.1;
  return x >= b.originX - mx && x <= b.originX + b.width + mx && y >= b.originY - my && y <= b.originY + b.height + my;
}
// Un colpo vale solo se due modelli diversi sono d'accordo:
//  1) il rilevatore di persone (distingue persone da bottiglie, sedie...) vede una persona sotto il mirino
//  2) la sagoma pixel per pixel, o lo scheletro, confermano che il puntino è sul corpo
function zoneOf(r) {
  if (!r) return null;
  const persons = r.boxes.filter((b) => b.score >= MIN_PERSON_SCORE && boxContains(b, 0));
  if (!persons.length) return null;
  const poses = r.poses.filter((lm) => persons.some((b) => poseInBox(lm, b)));
  for (const lm of poses) { const z = zoneFromPose(lm); if (z) return z; }
  if (!r.segHit) return null;
  if (poses.length) return zoneFromPoseHeight(poses[0]);
  const b = persons[0];
  return zoneFromFraction((CROP_PX / 2 - b.originY) / b.height);
}

// ---------- loop: mirino giallo quando sei su una persona ----------
let lastLoop = 0, loopTick = 0, lockUntil = 0, quietUntil = 0, lastEnv = 0;
let lastHit = { zone: null, scale: 0.55, t: -1e9 };
const envCanvas = document.createElement('canvas');
envCanvas.width = envCanvas.height = 8;
const envCtx = envCanvas.getContext('2d', { willReadFrequently: true });
function sampleEnv() {
  try {
    envCtx.drawImage(video, 0, 0, 8, 8);
    const d = envCtx.getImageData(0, 0, 8, 8).data;
    let r = 0, g = 0, b = 0;
    for (let i = 0; i < d.length; i += 4) { r += d[i]; g += d[i + 1]; b += d[i + 2]; }
    gun3d.setEnv(r / 64, g / 64, b / 64);
  } catch {}
}
function loop(t) {
  if (!loopOn) return;
  requestAnimationFrame(loop);
  if (t - lastLoop < (debug ? 200 : 180)) return;
  // subito dopo uno sparo lascio il telefono libero, così il rinculo è fluido
  if (performance.now() < quietUntil) return;
  lastLoop = t;
  // con la vista 👁 analizzo sempre l'inquadratura intera, così la colorazione non salta
  const scale = debug ? 1.0 : LOOP_SCALES[loopTick++ % LOOP_SCALES.length];
  const r = analyze(scale, { det: true, pose: debug && !!landmarker });
  if (!r) return;
  const z = zoneOf(r);
  if (z) { lockUntil = t + 450; lastHit = { zone: z, scale, t: performance.now() }; }
  if (gun3d && t - lastEnv > 700) { lastEnv = t; sampleEnv(); }
  $('crosshair').classList.toggle('target', st.live && lockUntil > t);
  if (debug) { lastDebug = r; drawDebug(); }
}

function resizeOverlay() {
  const dpr = window.devicePixelRatio || 1;
  overlay.width = innerWidth * dpr; overlay.height = innerHeight * dpr;
  octx.setTransform(dpr, 0, 0, dpr, 0, 0);
}
addEventListener('resize', resizeOverlay);

// vista 👁: colora solo le persone confermate, per zona di danno
const maskCanvas = document.createElement('canvas');
const ZONE_RGB = { head: [255, 55, 55], torso: [255, 200, 0], limb: [70, 160, 255] };
function drawDebug() {
  octx.clearRect(0, 0, innerWidth, innerHeight);
  const r = lastDebug;
  if (!debug || !r || !r.mask) return;
  const persons = r.boxes.filter((b) => b.score >= MIN_PERSON_SCORE);
  if (!persons.length) return;
  const vw = video.videoWidth, vh = video.videoHeight, z = curZoom();
  const s0 = Math.max(innerWidth / vw, innerHeight / vh) * z;
  const k = r.region.S / CROP_PX;
  const X = (u) => innerWidth / 2 + (r.region.sx + u * k - vw / 2) * s0;
  const Y = (v) => innerHeight / 2 + (r.region.sy + v * k - vh / 2) * s0;
  const { mask, mw, mh } = r, f = CROP_PX / mw;
  // per ogni persona: limiti verticali delle zone (dallo scheletro se c'è, se no dalle proporzioni)
  const people = persons.map((b) => {
    const lm = r.poses.find((p) => poseInBox(p, b));
    if (lm) { const g = bodyGeom(lm, CROP_PX, CROP_PX); return { b, headEnd: g.head.y + g.headR * 0.8, torsoEnd: g.hipMid.y + g.scale * 0.1 }; }
    return { b, headEnd: b.originY + b.height * 0.15, torsoEnd: b.originY + b.height * 0.52 };
  });
  if (maskCanvas.width !== mw || maskCanvas.height !== mh) { maskCanvas.width = mw; maskCanvas.height = mh; }
  const mctx = maskCanvas.getContext('2d');
  const img = mctx.createImageData(mw, mh), d = img.data;
  for (let y = 0; y < mh; y++) {
    const cy = y * f;
    for (let x = 0; x < mw; x++) {
      const i = y * mw + x;
      if (mask[i] !== personIdx) continue;
      const cx = x * f;
      const p = people.find(({ b }) => cx >= b.originX && cx <= b.originX + b.width && cy >= b.originY && cy <= b.originY + b.height);
      if (!p) continue;
      const rgb = ZONE_RGB[cy < p.headEnd ? 'head' : cy < p.torsoEnd ? 'torso' : 'limb'];
      const o = i * 4; d[o] = rgb[0]; d[o + 1] = rgb[1]; d[o + 2] = rgb[2]; d[o + 3] = 95;
    }
  }
  mctx.putImageData(img, 0, 0);
  octx.imageSmoothingEnabled = true;
  octx.drawImage(maskCanvas, X(0), Y(0), X(CROP_PX) - X(0), Y(CROP_PX) - Y(0));
}

// ---------- audio ----------
let actx = null;
function audio() {
  if (!actx) actx = new (window.AudioContext || window.webkitAudioContext)();
  if (actx.state === 'suspended') actx.resume();
  return actx;
}
function sndShot() {
  const a = audio(), t = a.currentTime, len = 0.2;
  const buf = a.createBuffer(1, a.sampleRate * len, a.sampleRate), d = buf.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / d.length, 3);
  const src = a.createBufferSource(); src.buffer = buf;
  const f = a.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 2400;
  const g = a.createGain(); g.gain.setValueAtTime(0.9, t); g.gain.exponentialRampToValueAtTime(0.01, t + len);
  src.connect(f).connect(g).connect(a.destination); src.start(t);
  const o = a.createOscillator(), og = a.createGain();
  o.frequency.setValueAtTime(150, t); o.frequency.exponentialRampToValueAtTime(40, t + 0.12);
  og.gain.setValueAtTime(0.8, t); og.gain.exponentialRampToValueAtTime(0.01, t + 0.14);
  o.connect(og).connect(a.destination); o.start(t); o.stop(t + 0.15);
}
// clic metallico (rumore filtrato)
function sndClick(freq, len = 0.06) {
  const a = audio(), t = a.currentTime;
  const buf = a.createBuffer(1, Math.floor(a.sampleRate * len), a.sampleRate), d = buf.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / d.length, 6);
  const src = a.createBufferSource(); src.buffer = buf;
  const f = a.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = freq; f.Q.value = 3;
  const g = a.createGain(); g.gain.value = 1.2;
  src.connect(f).connect(g).connect(a.destination); src.start(t);
}
function beep(freq, dur = 0.08, vol = 0.25, type = 'square') {
  const a = audio(), t = a.currentTime, o = a.createOscillator(), g = a.createGain();
  o.type = type; o.frequency.value = freq;
  g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.001, t + dur);
  o.connect(g).connect(a.destination); o.start(t); o.stop(t + dur);
}
const vibrate = (p) => { try { navigator.vibrate && navigator.vibrate(p); } catch {} };

// ---------- HUD ----------
const bullets = $('ammoBullets');
for (let i = 0; i < MAG_SIZE; i++) bullets.appendChild(document.createElement('i'));
function renderHud() {
  updateAds();
  const me = myHp(), en = enemyHp();
  $('meHp').style.width = (me / st.maxHp) * 100 + '%';
  $('meHpTxt').textContent = me;
  $('enemyHp').style.width = (en / st.maxHp) * 100 + '%';
  $('enemyHpTxt').textContent = en;
  $('ammoNow').textContent = st.reloading ? '…' : st.ammo;
  $('ammoMax').textContent = MAG_SIZE;
  $('ammo').classList.toggle('empty', st.ammo === 0);
  [...bullets.children].forEach((b, i) => b.classList.toggle('used', st.reloading || i >= st.ammo));
  $('meName').textContent = (myName || 'TU').toUpperCase();
  $('enemyName').textContent = enemyName.toUpperCase();
  $('vignette').classList.toggle('low', me > 0 && me <= st.maxHp * 0.3 && role !== 'training');
  if (role === 'training') { $('score').innerHTML = '–'; $('roundTxt').textContent = 'ALLENAMENTO'; }
  else {
    $('score').innerHTML = `${st.myWins}<i>-</i>${st.enemyWins}`;
    const n = Math.min(cfg.rounds, st.myWins + st.enemyWins + (st.ended ? 0 : 1));
    $('roundTxt').textContent = `ROUND ${n}/${cfg.rounds}`;
  }
}
function flashClass(el, cls, ms) {
  el.classList.add(cls);
  clearTimeout(el['_t' + cls]);
  el['_t' + cls] = setTimeout(() => el.classList.remove(cls), ms);
}
function centerMsg(txt, ms) {
  $('centerMsg').textContent = txt;
  clearTimeout(centerMsg._t);
  if (ms) centerMsg._t = setTimeout(() => ($('centerMsg').textContent = ''), ms);
}
function netMsg(txt) { $('netMsg').textContent = txt || ''; }
function netDot(state, ping) {
  $('netDot').className = state || '';
}
function damageNumber(dmg, zone) {
  const el = document.createElement('div');
  el.className = 'dmg' + (zone === 'head' ? ' head' : '');
  el.style.setProperty('--dx', (Math.random() * 60 - 30 - 20) + 'px');
  el.innerHTML = `-${dmg}<small>${ZONE_LABEL[zone]}</small>`;
  $('dmgLayer').appendChild(el);
  setTimeout(() => el.remove(), 850);
}
const ADS_ZOOM = 1.3;
const curZoom = () => ZOOMS[zoomIdx] * (ads ? ADS_ZOOM : 1);
function applyZoom() {
  const z = curZoom();
  video.style.transform = z === 1 ? '' : `scale(${z})`;
  $('btnZoom').textContent = ZOOMS[zoomIdx] + 'x';
}

// ---------- mira col mirino ----------
// si entra in mira quando il telefono resta fermo (giroscopio) oppure col pulsante 🎯
let ads = false, adsLock = false, steady = false, motionOk = false;
let autoAim = localStorage.getItem('camops-autoaim') !== '0';
let rotSmooth = 0, steadySince = 0, shakySince = 0, lastMotion = 0;
function setAds(on) {
  if (on === ads) return;
  ads = on;
  $('game').classList.toggle('ads', on);
  $('btnAim').classList.toggle('on', on);
  gun3d && gun3d.setAim(on);
  applyZoom();
}
function updateAds() {
  const want = st.live && !st.reloading && (adsLock || (autoAim && motionOk && steady));
  setAds(want);
}
function onMotion(e) {
  const r = e.rotationRate;
  if (!r || r.alpha == null) return;
  const now = performance.now();
  motionOk = true; lastMotion = now;
  const a = r.alpha || 0, b = r.beta || 0, g = r.gamma || 0;   // gradi al secondo
  const mag = Math.sqrt(a * a + b * b + g * g);
  rotSmooth += (mag - rotSmooth) * 0.25;
  // giro orizzontale / verticale rispetto allo schermo, per far "seguire" l'arma con un po' di ritardo
  const ang = (screen.orientation && screen.orientation.angle) || window.orientation || 0;
  let yaw = g, pitch = b;
  if (ang === 90) { yaw = b; pitch = -g; } else if (ang === -90 || ang === 270) { yaw = -b; pitch = g; }
  gun3d && gun3d.setMotion(yaw, pitch);
  // i tocchi per sparare fanno tremare il telefono: subito dopo uno sparo non cambio stato
  if (now - st.lastShot < 300) return;
  if (rotSmooth < 14) { shakySince = 0; if (!steadySince) steadySince = now; if (now - steadySince > 350) steady = true; }
  else if (rotSmooth > 38) { steadySince = 0; if (!shakySince) shakySince = now; if (now - shakySince > 120) steady = false; }
  updateAds();
}
addEventListener('devicemotion', onMotion);
// su iPhone il giroscopio va chiesto con un tocco
function askMotion() {
  try {
    if (window.DeviceMotionEvent && typeof DeviceMotionEvent.requestPermission === 'function') {
      DeviceMotionEvent.requestPermission().catch(() => {});
    }
  } catch {}
}
function paintAimSetting() { $('mAim').querySelector('b').textContent = autoAim ? 'SÌ' : 'NO'; }

// ---------- sparo ----------
function resolveShot(shotRound, shotRole, shotAt) {
  if (!st.live || st.round !== shotRound || role !== shotRole) return;
  // scala: quella dove il riconoscimento continuo ha visto la persona per ultimo
  const sc = shotAt - lastHit.t < 1200 ? lastHit.scale : 0.55;
  const used = analyze(sc, { det: true, pose: false, fromSnap: true });
  let zone = zoneOf(used);
  // se il fotogramma dello sparo non basta, vale una conferma del riconoscimento continuo appena prima
  if (!zone && shotAt - lastHit.t < 260) zone = lastHit.zone;
  if (debug && used) { lastDebug = used; drawDebug(); }

  if (zone) {
    const dmg = DAMAGE[zone];
    st.hits++; if (zone === 'head') st.heads++;
    const hm = $('hitmarker');
    hm.classList.toggle('head', zone === 'head');
    flashClass(hm, 'on', 160);
    damageNumber(dmg, zone);
    setTimeout(() => beep(zone === 'head' ? 1400 : 1000, 0.06, 0.2, 'sine'), 40);
    vibrate(30);
    if (role === 'training') {
      st.dealt += dmg;
      if (enemyHp() === 0) {
        st.live = false;
        centerMsg('ELIMINATO', 0);
        setTimeout(() => { st.dealt = 0; st.ammo = MAG_SIZE; st.live = true; centerMsg(''); renderHud(); }, 1600);
      }
    } else {
      st.dealt += dmg;
      st.lastZone = zone;
      sendState();
      if (enemyHp() === 0) roundOver(true);
    }
  }
  renderHud();
}


function fire() {
  if (!st.live || st.reloading) return;
  const now = performance.now();
  if (now - st.lastShot < FIRE_COOLDOWN_MS) return;
  if (st.ammo <= 0) { beep(180, 0.05, 0.15); reload(); return; }
  st.lastShot = now;
  st.ammo--; st.shots++;
  $('tapHint').classList.add('gone');
  sndShot();
  flashClass($('muzzle'), 'on', 60);
  flashClass($('gun'), 'recoil', 70);
  gun3d && gun3d.recoil();
  quietUntil = now + 450;

  // congelo il fotogramma adesso (la mira è questa), poi analizzo dopo che il rinculo
  // è comparso a schermo: così lo sparo non fa scattare l'animazione
  takeSnapshot();
  const shotRound = st.round, shotRole = role;
  requestAnimationFrame(() => setTimeout(() => resolveShot(shotRound, shotRole, now), 0));
  if (st.ammo === 0) setTimeout(reload, 250);
  renderHud();
}

function reload() {
  if (st.reloading || st.ammo === MAG_SIZE) return;
  st.reloading = true;
  const r = st.round;
  $('gun').classList.add('reloading');
  updateAds();
  gun3d && gun3d.reload(RELOAD_MS);
  // caricatore fuori, caricatore dentro, otturatore
  setTimeout(() => sndClick(900, 0.05), RELOAD_MS * 0.16);
  setTimeout(() => sndClick(500, 0.07), RELOAD_MS * 0.66);
  setTimeout(() => sndClick(1400, 0.06), RELOAD_MS * 0.8);
  renderHud();
  setTimeout(() => {
    if (st.round !== r) return;
    st.reloading = false; st.ammo = MAG_SIZE;
    $('gun').classList.remove('reloading');
    updateAds();
    renderHud();
  }, RELOAD_MS);
}

// l'avversario mi ha fatto altro danno (arriva come totale, così niente si perde)
function onEnemyDealt(total, zone) {
  if (st.ended || total <= st.enemyDealt) return;
  st.enemyDealt = Math.min(st.maxHp, total);
  flashClass($('hitFlash'), 'on', 120);
  vibrate(zone === 'head' ? [80, 40, 160] : 150);
  beep(160, 0.15, 0.3, 'sawtooth');
  renderHud();
  sendState();
  if (myHp() === 0) roundOver(false);
}

// ---------- partita ----------
let wakeLock = null;
async function keepAwake() {
  try { if ('wakeLock' in navigator) wakeLock = await navigator.wakeLock.request('screen'); } catch {}
}

async function enterGame() {
  show('game');
  resizeOverlay();
  gun3d && gun3d.resize();
  gun3d && gun3d.start();
  applyZoom();
  try {
    await initEngine();
  } catch (e) {
    console.error(e);
    setLoading('Errore: ' + (e && e.name === 'NotAllowedError'
      ? 'permesso fotocamera negato. Abilitalo nelle impostazioni del browser e ricarica.'
      : (e.message || e)));
    return false;
  }
  setLoading(null);
  keepAwake();
  if (!loopOn) { loopOn = true; requestAnimationFrame(loop); }
  return true;
}

// messaggio di inizio round (lo manda chi ha creato la partita): impostazioni + punteggio
function startMsg(r, sh, sg, t = 'start') {
  return { t, r, hp: cfg.hp, rounds: cfg.rounds, sh, sg };
}
function applyStartMsg(m) {
  if (!m) return;
  cfg.rounds = Number(m.rounds) || cfg.rounds;
  st.maxHp = Number(m.hp) || st.maxHp;
  const host = role === 'host';
  st.myWins = Number(host ? m.sh : m.sg) || 0;
  st.enemyWins = Number(host ? m.sg : m.sh) || 0;
}

async function startMatch(r, m) {
  if (st.starting && st.round === r) return;
  applyStartMsg(m);
  st.round = r; st.starting = true;
  if (st.myWins + st.enemyWins === 0) Object.assign(st, { shots: 0, hits: 0, heads: 0 });
  Object.assign(st, {
    dealt: 0, enemyDealt: 0, enemyHpReported: st.maxHp, lastZone: null,
    ammo: MAG_SIZE, reloading: false, live: false, ended: false,
    wantRematch: false, enemyWantsRematch: false,
  });
  $('roundOverlay').hidden = true;
  $('gun').classList.remove('reloading');
  gun3d && gun3d.cancelReload();
  adsLock = false; setAds(false);
  $('tapHint').textContent = 'Tocca lo schermo per sparare · tocca le munizioni per ricaricare';
  $('tapHint').classList.remove('gone');
  setTimeout(() => { if (!canFullscreen || !fsWorked || isFullscreen()) $('tapHint').classList.add('gone'); }, 6000);
  renderHud();
  const ok = await enterGame();
  if (!ok || st.round !== r) return;
  if (role === 'training') { st.live = true; st.starting = false; centerMsg('VIA!', 700); return; }
  const roundNo = st.myWins + st.enemyWins + 1;
  if (cfg.rounds > 1) { centerMsg(`ROUND ${roundNo}`); await sleep(1000); }
  for (const n of [3, 2, 1]) {
    if (st.round !== r) return;
    centerMsg(String(n)); beep(600, 0.1, 0.2, 'sine');
    await sleep(800);
  }
  if (st.round !== r || st.ended) return;
  centerMsg('VIA!', 700); beep(1100, 0.2, 0.25, 'sine');
  st.live = true; st.starting = false;
}


// fine di un round: aggiorno il punteggio; chi ha creato la partita fa partire il round successivo
function roundOver(win) {
  if (st.ended) return;
  st.ended = true; st.live = false; st.starting = false;
  sendState();
  $('crosshair').classList.remove('target');
  if (win) st.myWins++; else st.enemyWins++;
  renderHud();
  const final = st.myWins >= winsNeeded() || st.enemyWins >= winsNeeded();
  if (win) { beep(880, 0.15, 0.2, 'sine'); setTimeout(() => beep(1320, 0.25, 0.2, 'sine'), 150); }
  else beep(220, 0.4, 0.25, 'sawtooth');
  if (cfg.rounds > 1) {
    $('roTitle').textContent = win ? 'ROUND VINTO' : 'ROUND PERSO';
    $('roTitle').className = win ? 'win' : 'lose';
    $('roScore').textContent = `${st.myWins} - ${st.enemyWins}`;
    $('roSub').textContent = final ? 'Partita finita' : 'Prossimo round tra pochi secondi…';
    $('roundOverlay').hidden = false;
  }
  const thisRound = st.round;
  if (final) setTimeout(() => { if (st.round === thisRound) showFinal(); }, cfg.rounds > 1 ? 2600 : 700);
  else if (role === 'host') {
    setTimeout(() => {
      if (finalized || st.round !== thisRound) return;
      const m = startMsg(thisRound + 1, st.myWins, st.enemyWins);
      send(m);
      startMatch(thisRound + 1, m);
    }, 3800);
  }
}

function fillStats() {
  $('stShots').textContent = st.shots;
  $('stHits').textContent = st.hits;
  $('stAcc').textContent = st.shots ? Math.round((st.hits / st.shots) * 100) + '%' : '0%';
  $('stHead').textContent = st.heads;
}

function showFinal() {
  const win = st.myWins > st.enemyWins;
  $('roundOverlay').hidden = true;
  const title = $('endTitle');
  title.textContent = win ? 'VITTORIA' : 'SCONFITTA';
  title.className = 'end-title ' + (win ? 'win' : 'lose');
  $('endScore').textContent = `${st.myWins} - ${st.enemyWins}`;
  $('endSub').textContent = win ? `Hai battuto ${enemyName}` : `${enemyName} ha vinto la partita`;
  $('endMsg').textContent = '';
  $('btnRematch').disabled = false;
  $('btnRematch').style.display = '';
  $('stats').style.display = '';
  fillStats();
  show('end');
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- rete (PeerJS, collegamento diretto tra i telefoni) ----------
// Robustezza:
//  - ogni secondo ogni telefono manda il proprio stato (danno totale fatto + vita): se un messaggio
//    si perde, il successivo lo sostituisce, quindi i colpi non vanno persi;
//  - se il collegamento cade, chi è entrato con il codice si ricollega da solo e la partita continua.
let peer = null, conn = null, connected = false, finalized = false;
let hostId = null, downSince = 0, lastSeen = 0, hbTimer = null, reconnTimer = null, session = false;

function send(msg) {
  try { if (conn && conn.open) conn.send(msg); } catch (e) { console.warn(e); }
}
function sendState() {
  if (role === 'training' || !st.round) return;
  send({ t: 's', r: st.round, d: st.dealt, hp: myHp(), z: st.lastZone, ts: Date.now() });
}

function startHeartbeat() {
  if (hbTimer) return;
  hbTimer = setInterval(() => {
    if (finalized) return;
    if (connected) {
      sendState();
      send({ t: 'ping', ts: Date.now(), n: myName || 'Giocatore' });
      const silent = Date.now() - lastSeen;
      if (silent > 6000) linkDown();
      else if (silent > 2500) { netDot('bad'); netMsg('Connessione lenta…'); }
    } else if (downSince && Date.now() - downSince > 90000) {
      finalize('Non è stato possibile ricollegarsi con l\'avversario per 90 secondi.');
    }
  }, 1000);
}

function randomCode() {
  const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let s = '';
  for (let i = 0; i < 4; i++) s += A[Math.floor(Math.random() * A.length)];
  return s;
}

function setupConn(c) {
  c.on('open', () => {
    if (finalized || c._dead) { try { c.close(); } catch {} return; }
    if (conn && conn !== c) { conn._dead = true; try { conn.close(); } catch {} }
    conn = c; connected = true; downSince = 0; lastSeen = Date.now();
    clearTimeout(reconnTimer); reconnTimer = null;
    netDot('ok'); netMsg('');
    send({ t: 'hello', name: myName || 'Giocatore' });
    startHeartbeat();
  });
  c.on('data', (m) => { if (c === conn) onData(m); });
  c.on('close', () => { if (c === conn && !c._dead) linkDown(); });
  c.on('error', (e) => console.warn('conn error', e));
}

function linkDown() {
  if (finalized) return;
  if (conn) { conn._dead = true; try { conn.close(); } catch {} }
  conn = null; connected = false;
  if (!downSince) downSince = Date.now();
  netDot('off');
  netMsg(role === 'guest' ? 'Connessione persa, mi ricollego…' : 'Connessione persa, aspetto che l\'avversario si ricolleghi…');
  if (role === 'guest') scheduleReconnect(800);
}

function onData(m) {
  lastSeen = Date.now();
  if (!m || typeof m !== 'object') return;
  if ($('netDot').className !== 'ok') { netDot('ok'); netMsg(''); }
  switch (m.t) {
    case 'hello':
      enemyName = String(m.name || 'Nemico').slice(0, 12);
      renderHud();
      if (role === 'host') {
        if (!session) { session = true; const m = startMsg(1, 0, 0); send(m); startMatch(1, m); }
        else { send(startMsg(st.round, st.myWins, st.enemyWins, 'resume')); sendState(); }
      }
      break;
    case 'start':
      session = true;
      startMatch(Number(m.r) || 1, m);
      break;
    case 'resume':
      session = true;
      if (Number(m.r) !== st.round) startMatch(Number(m.r) || 1, m);
      sendState();
      break;
    case 's':
      if (Number(m.r) !== st.round) return;
      st.enemyHpReported = Math.max(0, Math.min(st.maxHp, Number(m.hp)));
      onEnemyDealt(Number(m.d) || 0, m.z);
      renderHud();
      if (st.enemyHpReported === 0 && !st.ended) roundOver(true);
      break;
    case 'ping':
      if (m.n && m.n !== enemyName) { enemyName = String(m.n).slice(0, 12); renderHud(); }
      send({ t: 'pong', ts: m.ts });
      break;
    case 'pong':
      netDot('ok', Math.max(0, Date.now() - Number(m.ts)));
      break;
    case 'rematch':
      st.enemyWantsRematch = true;
      if (!st.wantRematch) $('endMsg').textContent = `${enemyName} vuole la rivincita!`;
      maybeRematch();
      break;
    case 'away':
      netMsg(`${enemyName} è uscito dall'app…`);
      break;
    case 'back':
      netMsg('');
      break;
    case 'bye':
      finalize(`${enemyName} ha abbandonato la partita.`);
      break;
  }
}

function maybeRematch() {
  if (role === 'host' && st.wantRematch && st.enemyWantsRematch) {
    const m = startMsg(st.round + 1, 0, 0);
    send(m);
    startMatch(m.r, m);
  }
}

function hostGame(attempt = 0) {
  role = 'host'; finalized = false; session = false; st.round = 0;
  const code = randomCode();
  $('lobbyCode').textContent = code;
  $('lobbyMsg').textContent = 'Connessione al server…';
  $('lobbyCfg').textContent = `${cfg.rounds} ${cfg.rounds === 1 ? 'round' : 'round (vince chi ne fa di più)'} · ${cfg.hp} di vita`;
  show('lobby');
  peer = new Peer(PEER_PREFIX + code, { debug: 1 });
  const myPeer = peer;
  peer.on('open', () => { if (!session) $('lobbyMsg').textContent = 'Fallo inserire al tuo amico'; });
  peer.on('connection', (c) => setupConn(c));   // una nuova connessione sostituisce quella vecchia (riconnessione)
  peer.on('error', (e) => {
    console.warn('peer error', e.type, e);
    if (myPeer !== peer || session) return;
    if (e.type === 'unavailable-id' && attempt < 5) { try { peer.destroy(); } catch {} peer = null; hostGame(attempt + 1); return; }
    $('lobbyMsg').textContent = 'Errore di rete: ' + e.type + '. Riprovo…';
  });
  // resto registrato sul server anche a partita iniziata, così l'avversario può ricollegarsi
  peer.on('disconnected', () => { if (myPeer === peer && !finalized) setTimeout(() => { try { if (!peer.destroyed) peer.reconnect(); } catch {} }, 1000); });
  startHeartbeat();
  initEngine().catch(() => {});
}

function joinGame(code) {
  role = 'guest'; finalized = false; session = false; st.round = 0;
  hostId = PEER_PREFIX + code;
  $('homeMsg').textContent = 'Mi collego…';
  guestConnect(false);
  startHeartbeat();
  initEngine().catch(() => {});
}

function scheduleReconnect(delay) {
  if (reconnTimer || finalized || connected) return;
  reconnTimer = setTimeout(() => { reconnTimer = null; if (!connected && !finalized) guestConnect(true); }, delay);
}

function guestConnect(isRetry) {
  if (peer) { try { peer.destroy(); } catch {} }
  peer = new Peer({ debug: 1 });
  const myPeer = peer;
  const fail = (txt) => {
    if (myPeer !== peer || connected) return;
    clearTimeout(timer);
    if (isRetry || session) { scheduleReconnect(2500); return; }
    $('homeMsg').textContent = txt;
    try { peer.destroy(); } catch {}
    peer = null; role = null;
  };
  const timer = setTimeout(() => fail('Nessuna risposta. Controlla il codice e che siate sulla stessa rete.'), 10000);
  peer.on('open', () => {
    if (myPeer !== peer) return;
    const c = peer.connect(hostId, { reliable: true, serialization: 'json' });
    setupConn(c);
    c.on('open', () => { clearTimeout(timer); $('homeMsg').textContent = ''; });
  });
  peer.on('error', (e) => {
    console.warn('peer error', e.type, e);
    fail(e.type === 'peer-unavailable' ? 'Partita non trovata. Controlla il codice.' : 'Errore di rete: ' + e.type);
  });
}

function stopNet() {
  clearInterval(hbTimer); hbTimer = null;
  clearTimeout(reconnTimer); reconnTimer = null;
  const c = conn, p = peer;
  conn = null; peer = null; connected = false;
  if (c) c._dead = true;
  setTimeout(() => { try { c && c.close(); } catch {} try { p && p.destroy(); } catch {} }, 200);
}

function finalize(reason) {
  if (finalized) return;
  finalized = true;
  stopNet();
  st.live = false; st.ended = true;
  netMsg(''); netDot('');
  const title = $('endTitle');
  title.textContent = 'DISCONNESSO';
  $('endScore').textContent = st.myWins + st.enemyWins ? `${st.myWins} - ${st.enemyWins}` : '';
  $('roundOverlay').hidden = true;
  title.className = 'end-title lose';
  $('endSub').textContent = reason;
  $('endMsg').textContent = '';
  $('btnRematch').style.display = 'none';
  $('stats').style.display = 'none';
  show('end');
}

// quando si torna nell'app o si ruota il telefono: la fotocamera a volte si ferma, la riavvio
async function ensureCamera() {
  // solo a gioco già avviato e con la fotocamera non in fase di avvio
  if (!isActive('game') || !engineReady || camStarting || !stream) return;
  const track = stream.getVideoTracks()[0];
  if (!track || track.readyState === 'ended') {
    stream = null;
    try { await startCamera(); } catch (e) { console.warn(e); }
  } else if (video.paused) {
    video.play().catch(() => {});
  }
  resizeOverlay();
}
addEventListener('orientationchange', () => setTimeout(ensureCamera, 400));
addEventListener('resize', () => setTimeout(() => { if (isActive('game') && video.paused) video.play().catch(() => {}); }, 300));
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') { ensureCamera(); if (canFullscreen && isActive('game') && !isFullscreen()) onFullscreenChange(); }
  if (role === 'training' || !role) return;
  if (document.visibilityState === 'hidden') { send({ t: 'away' }); return; }
  send({ t: 'back' });
  keepAwake();
  if (role === 'guest' && !connected && session) scheduleReconnect(100);
  if (role === 'host' && peer && peer.disconnected && !peer.destroyed) { try { peer.reconnect(); } catch {} }
});

function goHome() {
  if (connected) send({ t: 'bye' });
  finalized = true;
  stopNet();
  st.live = false; st.round = 0; st.starting = false;
  loopOn = false;
  gun3d && gun3d.stop();
  adsLock = false; setAds(false);
  stopCamera();
  enginePromise = null;
  try { wakeLock && wakeLock.release(); } catch {}
  octx.clearRect(0, 0, overlay.width, overlay.height);
  netMsg(''); netDot('');
  $('homeMsg').textContent = '';
  role = null; session = false;
  show('home');
}

// ---------- comandi ----------
function saveName() {
  myName = $('nameInput').value.trim().slice(0, 12);
  localStorage.setItem('camops-name', myName);
}
// schermo intero (Android/PC). Su iPhone il browser non lo permette: serve l'icona sulla schermata Home
function goFullscreen() {
  const el = document.documentElement;
  try {
    if (!document.fullscreenElement && el.requestFullscreen) el.requestFullscreen({ navigationUI: 'hide' }).catch(() => {});
    else if (el.webkitRequestFullscreen) el.webkitRequestFullscreen();
  } catch {}
}
const canFullscreen = !!(document.documentElement.requestFullscreen || document.documentElement.webkitRequestFullscreen) && !/iPhone|iPod/.test(navigator.userAgent);
const isFullscreen = () => !!(document.fullscreenElement || document.webkitFullscreenElement);
let fsWorked = false;   // lo schermo intero ha funzionato almeno una volta su questo telefono
// se lo schermo intero salta (es. dopo il permesso della fotocamera), lo avviso e lo ripristino al primo tocco
function onFullscreenChange() {
  if (isFullscreen()) fsWorked = true;
  if (!canFullscreen || !fsWorked || !isActive('game')) return;
  if (!isFullscreen()) {
    $('tapHint').textContent = 'Tocca lo schermo per tornare a schermo intero';
    $('tapHint').classList.remove('gone');
  } else {
    $('tapHint').classList.add('gone');
  }
}
document.addEventListener('fullscreenchange', onFullscreenChange);
document.addEventListener('webkitfullscreenchange', onFullscreenChange);
const isIOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const standalone = navigator.standalone || matchMedia('(display-mode: standalone)').matches || matchMedia('(display-mode: fullscreen)').matches;
if (isIOS && !standalone) $('iosHint').hidden = false;

function setupSeg(id, key, field) {
  const seg = $(id);
  const paint = () => [...seg.children].forEach((b) => b.classList.toggle('on', Number(b.dataset.v) === cfg[field]));
  seg.addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    cfg[field] = Number(b.dataset.v); localStorage.setItem(key, cfg[field]); paint();
  });
  paint();
}
setupSeg('segRounds', 'camops-rounds', 'rounds');
setupSeg('segHp', 'camops-hp', 'hp');

$('btnCreate').onclick = () => {
  saveName(); audio(); askMotion(); goFullscreen();
  cfg.rounds = Number(localStorage.getItem('camops-rounds')) || cfg.rounds;
  cfg.hp = Number(localStorage.getItem('camops-hp')) || cfg.hp;
  st.myWins = st.enemyWins = 0; st.maxHp = cfg.hp;
  hostGame();
};
$('btnJoin').onclick = () => {
  saveName(); audio(); askMotion();
  const code = $('codeInput').value.trim().toUpperCase();
  if (code.length !== 4) { $('homeMsg').textContent = 'Il codice è di 4 caratteri.'; return; }
  goFullscreen();
  st.myWins = st.enemyWins = 0;
  joinGame(code);
};
$('codeInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('btnJoin').click(); });
$('btnTraining').onclick = () => {
  saveName(); audio(); askMotion(); goFullscreen();
  role = 'training'; enemyName = 'Bersaglio'; finalized = true;
  startMatch(st.round + 1, { hp: 100, rounds: 1, sh: 0, sg: 0 });
};
$('btnLobbyBack').onclick = goHome;

const menuOpen = () => !$('menu').hidden;
$('btnFire').addEventListener('pointerdown', (e) => { e.preventDefault(); fire(); });
// si spara anche toccando qualsiasi punto libero dello schermo
$('game').addEventListener('pointerdown', (e) => {
  if (menuOpen() || e.target.closest('button, #menu')) return;
  e.preventDefault();
  // questo tocco serve solo a rientrare nello schermo intero, non spara
  if (canFullscreen && fsWorked && !isFullscreen()) { goFullscreen(); return; }
  fire();
});
$('ammo').onclick = reload;
$('btnZoom').onclick = () => { zoomIdx = (zoomIdx + 1) % ZOOMS.length; applyZoom(); };
$('btnAim').addEventListener('pointerdown', (e) => {
  e.preventDefault();
  // se ero in mira (anche automatica) esco e blocco; altrimenti entro e resto in mira
  adsLock = !ads;
  if (!adsLock) { steady = false; steadySince = performance.now() + 1500; }
  updateAds();
});
$('mAim').onclick = () => {
  autoAim = !autoAim; localStorage.setItem('camops-autoaim', autoAim ? '1' : '0');
  paintAimSetting(); updateAds();
};
paintAimSetting();
$('btnMenu').onclick = () => { $('menu').hidden = false; };
$('mResume').onclick = () => { $('menu').hidden = true; };
$('mDebug').onclick = () => {
  debug = !debug; lastDebug = null;
  if (debug) loadPose();
  octx.clearRect(0, 0, innerWidth, innerHeight);
  $('legend').classList.toggle('on', debug);
  $('mDebug').querySelector('b').textContent = debug ? 'SÌ' : 'NO';
};
$('mQuit').onclick = () => { $('menu').hidden = true; goHome(); };
$('btnRematch').onclick = () => {
  if (role === 'training') { startMatch(st.round + 1, { hp: 100, rounds: 1, sh: 0, sg: 0 }); return; }
  st.wantRematch = true;
  $('btnRematch').disabled = true;
  send({ t: 'rematch' });
  if (!st.enemyWantsRematch) $('endMsg').textContent = 'In attesa dell\'avversario…';
  maybeRematch();
};
$('btnHome').onclick = goHome;

document.addEventListener('contextmenu', (e) => e.preventDefault());
document.addEventListener('dblclick', (e) => e.preventDefault());

// per i test
window.__camops = { zoneFromPose, zoneOf, st, cfg, onData: (m) => onData(m) };
