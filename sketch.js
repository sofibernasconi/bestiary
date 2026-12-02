// noprotect
// BESTIARY — prototype for the MoMA x Anthropic Creative Sprint
// Sofía Bernasconi & Elizabeth Kezia Widjaja
//
// 1. CAPTURE  Point your camera at another person and tap a part of their body.
// 2. SCULPT   Hold your finger on the screen and move the phone (tilt, turn, pan):
//             the pixels at the joint stretch following your movement.
// 3. JOIN     Tap "Join", then touch your phone with someone else's phone.
//             Their part is attached to yours. Each new touch adds a part.
//
// Runs in the p5.js web editor (open it with File > Share > Fullscreen on the phones).
// MediaPipe and MQTT are loaded by the sketch itself; nothing to add to index.html.

const ROOM = 'sofia-kezia/bestiary/moma-dec';         // change to make a private room
const BROKER = 'wss://broker.hivemq.com:8884/mqtt';
const MP = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14';
const MODEL = 'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task';

const PARTS = {
  head:        { lm: [0, 2, 5, 7, 8, 9, 10], joint: [11, 12], up: 1.1, pad: 0.35 },
  'left arm':  { lm: [11, 13, 15, 17, 19],   joint: [11],     up: 0,   pad: 0.25 },
  'right arm': { lm: [12, 14, 16, 18, 20],   joint: [12],     up: 0,   pad: 0.25 },
  torso:       { lm: [11, 12, 23, 24],       joint: [23, 24], up: 0,   pad: 0.15 },
  'left leg':  { lm: [23, 25, 27, 29, 31],   joint: [23],     up: 0,   pad: 0.25 },
  'right leg': { lm: [24, 26, 28, 30, 32],   joint: [24],     up: 0,   pad: 0.25 },
};
const CELL = 6, SCALE = 8, MW = 96;

let state = 'start';
let pose = null, video = null, landmarks = null, maskSmall = null, loadingMsg = '';
let part = null, path = [], holding = false, a0 = null;
let creature = [];            // [{part, path}]
let ori = { a: 0, b: 45, g: 0, ok: false }, rate = 0, accel = 0;
let client = null, myBump = 0, others = [];
const myId = Math.random().toString(36).slice(2, 6).toUpperCase();
let hud, btnA, btnB, btnC;

// ---------- setup ----------
function setup() {
  createCanvas(windowWidth, windowHeight, WEBGL);
  textureMode(NORMAL);
  hud = createDiv('').style('position', 'fixed').style('left', '0').style('right', '0').style('top', '0')
    .style('padding', '14px 16px').style('font', '16px/1.4 system-ui, sans-serif').style('color', '#fff')
    .style('background', 'rgba(0,0,0,.55)').style('white-space', 'pre-line').style('z-index', '2');
  btnA = mkBtn('Start', start, 0);
  btnB = mkBtn('', () => {}, 1).hide();
  btnC = mkBtn('', () => {}, 2).hide();
  say('BESTIARY\nNo creature can come from one body alone.\nTap Start, then allow camera and motion.');
  if (location.search.includes('demo')) { btnA.hide(); part = demoPart(); toSculpt(); }
  loadMqtt();
}

function mkBtn(label, fn, i) {
  return createButton(label).mousePressed(fn).style('position', 'fixed').style('bottom', (16 + i * 58) + 'px')
    .style('left', '16px').style('right', '16px').style('z-index', '2').style('height', '50px').style('font', '600 17px system-ui')
    .style('border', '0').style('border-radius', '10px').style('background', i === 0 ? '#fff' : '#333')
    .style('color', i === 0 ? '#111' : '#fff');
}
function say(t) { hud.html(t); }

// ---------- start: permissions, camera, model ----------
async function start() {
  try {
    if (typeof DeviceOrientationEvent !== 'undefined' && DeviceOrientationEvent.requestPermission) await DeviceOrientationEvent.requestPermission();
    if (typeof DeviceMotionEvent !== 'undefined' && DeviceMotionEvent.requestPermission) await DeviceMotionEvent.requestPermission();
  } catch (e) { /* desktop or denied: mouse fallback */ }
  window.addEventListener('deviceorientation', e => { if (e.beta !== null) { ori = { a: e.alpha || 0, b: e.beta, g: e.gamma || 0, ok: true }; } });
  window.addEventListener('devicemotion', e => {
    const r = e.rotationRate; if (r) rate = Math.hypot(r.alpha || 0, r.beta || 0, r.gamma || 0);
    const a = e.acceleration; if (a && a.x !== null) accel = Math.hypot(a.x, a.y, a.z);
    if (state === 'join' && accel > 14 && Date.now() - myBump > 900) bump();
  });
  video = createCapture({ video: { facingMode: { ideal: 'environment' } }, audio: false });
  video.elt.setAttribute('playsinline', ''); video.elt.muted = true;
  video.style('position', 'fixed').style('left', '0').style('top', '0').style('width', '100vw').style('height', '100vh')
    .style('object-fit', 'cover').style('z-index', '0');
  video.hide();
  select('canvas').style('position', 'relative').style('z-index', '1');
  btnA.hide();
  state = 'loading'; say('Loading body detection…');
  try {
    const v = await import(MP);
    const fs = await v.FilesetResolver.forVisionTasks(MP + '/wasm');
    const opts = d => ({ baseOptions: { modelAssetPath: MODEL, delegate: d }, runningMode: 'VIDEO', numPoses: 1, outputSegmentationMasks: true });
    try { pose = await v.PoseLandmarker.createFromOptions(fs, opts('GPU')); }
    catch (e) { pose = await v.PoseLandmarker.createFromOptions(fs, opts('CPU')); }
    toCapture();
  } catch (e) {
    say('Could not load body detection:\n' + e + '\nYou can still try the flow with a demo body.');
    btnB.html('Use a demo body').show().mousePressed(() => { part = demoPart(); toSculpt(); });
  }
}

// ---------- states ----------
function toCapture() {
  state = 'capture'; part = null; path = [];
  if (video) video.show();
  say('1 · CAPTURE\nPoint the camera at another person.\nTap the part of their body you want: head, arm, torso or leg.');
  btnB.hide(); btnC.hide();
}
function toSculpt() {
  state = 'sculpt'; a0 = null;
  if (video) video.hide();
  say('2 · SCULPT · ' + part.name + '\nHold your finger on the screen and move the phone.\nTilt, turn, pan: the pixels stretch with you.');
  btnB.html('Done sculpting').show().mousePressed(toJoin);
  btnC.html('Capture again').show().mousePressed(toCapture);
}
function toJoin() {
  if (path.length < 3) { say('Stretch it a little first: hold your finger and move the phone.'); return; }
  creature = [{ part, path }];
  state = 'join';
  say('3 · JOIN\nTouch your phone with someone else\'s phone.\nTheir part will join your creature.');
  btnB.html('Test without a partner').show().mousePressed(() => addPart({ part: mirror(part), path: path.map(p => [-p[0], p[1], p[2]]) }, 'test'));
  btnC.html('Simulate touch (desktop)').show().mousePressed(bump);
}

// ---------- capture ----------
function cover() {
  const vw = video.width, vh = video.height, s = Math.max(width / vw, height / vh);
  return { dw: vw * s, dh: vh * s };
}
function toScreen(n) { const c = cover(); return [n.x * c.dw - c.dw / 2, n.y * c.dh - c.dh / 2]; }

function detect() {
  if (!pose || !video || video.elt.readyState < 2) return;
  const res = pose.detectForVideo(video.elt, performance.now());
  landmarks = res.landmarks && res.landmarks[0] ? res.landmarks[0] : null;
  const m = res.segmentationMasks && res.segmentationMasks[0];
  if (m) {
    const arr = m.getAsFloat32Array(), w = m.width, h = m.height, MH = Math.round(MW * h / w), d = new Float32Array(MW * MH);
    d.forEach((_, k) => { const x = k % MW, y = Math.floor(k / MW); d[k] = arr[Math.floor(y * h / MH) * w + Math.floor(x * w / MW)]; });
    maskSmall = { w: MW, h: MH, d };
    if (m.close) m.close();
  }
}
function maskAt(nx, ny) {
  if (!maskSmall) return 1;
  const x = constrain(Math.floor(nx * maskSmall.w), 0, maskSmall.w - 1), y = constrain(Math.floor(ny * maskSmall.h), 0, maskSmall.h - 1);
  return maskSmall.d[y * maskSmall.w + x];
}

function pickPart(sx, sy) {
  if (!landmarks) return;
  let best = -1, bd = 60;
  landmarks.forEach((l, i) => { const [x, y] = toScreen(l); const d = dist(sx, sy, x, y); if (d < bd) { bd = d; best = i; } });
  if (best < 0) return;
  const name = Object.keys(PARTS).find(k => PARTS[k].lm.includes(best)) || 'torso';
  part = buildPart(name);
  if (part) toSculpt();
}

function buildPart(name) {
  const P = PARTS[name], L = landmarks;
  const sw = Math.abs(L[11].x - L[12].x) + 0.02;
  let xs = P.lm.map(i => L[i].x), ys = P.lm.map(i => L[i].y);
  let x0 = Math.min(...xs) - P.pad * sw, x1 = Math.max(...xs) + P.pad * sw;
  let y0 = Math.min(...ys) - (P.pad + P.up) * sw, y1 = Math.max(...ys) + P.pad * sw;
  x0 = constrain(x0, 0, 1); x1 = constrain(x1, 0, 1); y0 = constrain(y0, 0, 1); y1 = constrain(y1, 0, 1);
  if (x1 - x0 < 0.02 || y1 - y0 < 0.02) return null;
  const cols = 22, rows = constrain(Math.round(cols * ((y1 - y0) * video.height) / ((x1 - x0) * video.width)), 6, 60);
  const g = createGraphics(cols, rows); g.pixelDensity(1);
  g.image(video, 0, 0, cols, rows, x0 * video.width, y0 * video.height, (x1 - x0) * video.width, (y1 - y0) * video.height);
  g.loadPixels();
  const cells = [];
  range(rows * cols).forEach(i => {
    const r = Math.floor(i / cols), c = i % cols;
    const k = 4 * (r * cols + c), on = maskAt(x0 + (c + 0.5) / cols * (x1 - x0), y0 + (r + 0.5) / rows * (y1 - y0)) > 0.5;
    cells.push(on ? hex(g.pixels[k], 2) + hex(g.pixels[k + 1], 2) + hex(g.pixels[k + 2], 2) : '-');
  });
  g.remove();
  const jx = P.joint.reduce((s, i) => s + L[i].x, 0) / P.joint.length, jy = P.joint.reduce((s, i) => s + L[i].y, 0) / P.joint.length;
  return makePart({ name, cols, rows, cells,
    jx: constrain(Math.floor((jx - x0) / (x1 - x0) * cols), 0, cols - 1),
    jy: constrain(Math.floor((jy - y0) / (y1 - y0) * rows), 0, rows - 1) });
}

// part = {name, cols, rows, cells[], jx, jy} + textures
function makePart(p) {
  p.tex = createGraphics(p.cols * SCALE, p.rows * SCALE); p.tex.pixelDensity(1); p.tex.noStroke(); p.tex.clear();
  p.cells.forEach((c, i) => { if (c !== '-') { p.tex.fill('#' + c); p.tex.rect((i % p.cols) * SCALE, Math.floor(i / p.cols) * SCALE, SCALE, SCALE); } });
  const band = [];
  range(13).forEach(j => {
    const rr = constrain(p.jy - 6 + j, 0, p.rows - 1);
    const offs = range(p.cols).flatMap(dx => [p.jx + dx, p.jx - dx]);
    const x = offs.find(x => x >= 0 && x < p.cols && p.cells[rr * p.cols + x] !== '-');
    band.push(x === undefined ? '888888' : p.cells[rr * p.cols + x]);
  });
  p.strip = createGraphics(2, band.length * SCALE); p.strip.pixelDensity(1); p.strip.noStroke();
  band.forEach((c, i) => { p.strip.fill('#' + c); p.strip.rect(0, i * SCALE, 2, SCALE); });
  return p;
}
// a simple pixel figure, for testing without camera (add ?demo to the URL to start with it)
function demoPart() {
  const cols = 16, rows = 30, cells = [];
  range(rows * cols).forEach(i => {
    const r = Math.floor(i / cols), c = i % cols;
    const dx = c - 7.5, head = r < 7 && dx * dx + (r - 3.5) * (r - 3.5) < 12, body = r >= 7 && r < 18 && Math.abs(dx) < 4.5,
      arm = r >= 8 && r < 17 && Math.abs(dx) >= 4.5 && Math.abs(dx) < 6.5, leg = r >= 18 && Math.abs(dx) > 0.8 && Math.abs(dx) < 4;
    cells.push(head ? (r < 3 ? '2a1f1a' : 'c98f6f') : body ? '7d9cc4' : arm ? 'c98f6f' : leg ? '3f4a5c' : '-');
  });
  return makePart({ name: 'head', cols, rows, cells, jx: 8, jy: 4 });
}
function mirror(p) {
  const cells = [];
  range(p.rows * p.cols).forEach(i => { const r = Math.floor(i / p.cols), c = i % p.cols; cells.push(p.cells[r * p.cols + (p.cols - 1 - c)]); });
  return makePart({ name: p.name, cols: p.cols, rows: p.rows, cells, jx: p.cols - 1 - p.jx, jy: p.jy });
}

// ---------- sculpt ----------
function grow() {
  if (!holding) return;
  let d, step;
  if (ori.ok) {
    if (a0 === null) a0 = ori.a;
    let da = ((ori.a - a0 + 540) % 360) - 180;
    d = createVector(Math.sin(radians(ori.g)), -Math.sin(radians(ori.b - 45)), Math.sin(radians(da)));
    step = 1.2 + Math.min(rate * 0.04, 7);
  } else {
    d = createVector(movedX, movedY, (movedX - movedY) * 0.3);
    step = Math.min(d.mag(), 10);
    if (step < 0.5) return;
  }
  if (d.mag() < 0.05) d = createVector(0, 0, 1);
  d.normalize().mult(step);
  const last = path.length ? path[path.length - 1] : [0, 0, 0];
  if (path.length < 600) path.push([last[0] + d.x, last[1] + d.y, last[2] + d.z]);
}

// ---------- join (MQTT) ----------
function loadMqtt() {
  const s = document.createElement('script');
  s.src = 'https://cdn.jsdelivr.net/npm/mqtt@5/dist/mqtt.min.js';
  s.onload = () => {
    client = mqtt.connect(BROKER);
    client.on('connect', () => client.subscribe(ROOM));
    client.on('message', (t, payload) => { try { received(JSON.parse(payload.toString())); } catch (e) {} });
  };
  document.head.appendChild(s);
}
function pack(p) { return { name: p.name, cols: p.cols, rows: p.rows, cells: p.cells.join(','), jx: p.jx, jy: p.jy }; }
function bump() {
  if (state !== 'join' && state !== 'done') return;
  myBump = Date.now();
  const mine = creature[0];
  if (client && client.connected) client.publish(ROOM, JSON.stringify({ id: myId, part: pack(mine.part), path: mine.path.map(p => p.map(v => Math.round(v * 10) / 10)) }));
  others = others.filter(o => myBump - o.t < 900);
  if (others.length) { others.forEach(o => addPart(o.msg, o.msg.id)); others = []; }
  else say('Touch sent… waiting for the other phone.');
}
function received(msg) {
  if (msg.id === myId) return;
  const now = Date.now();
  if (now - myBump < 900) addPart(msg, msg.id);
  else others.push({ t: now, msg });
}
function addPart(msg, who) {
  const p = msg.part.tex ? msg.part : makePart({ ...msg.part, cells: msg.part.cells.split(',') });
  creature.push({ part: p, path: msg.path, who });
  state = 'done';
  say(entry());
  btnB.html('New creature').show().mousePressed(toCapture);
  btnC.html('Simulate touch (desktop)').show().mousePressed(bump);
}

// ---------- bestiary entry (in the work, Claude writes this) ----------
function entry() {
  const pre = { head: 'Cephalo', 'left arm': 'Brachio', 'right arm': 'Brachio', torso: 'Thoraco', 'left leg': 'Podo', 'right leg': 'Podo' };
  const suf = { head: 'cephalus', 'left arm': 'brachius', 'right arm': 'brachius', torso: 'thorax', 'left leg': 'pus', 'right leg': 'pus' };
  const len = creature.reduce((s, e) => s + pathLen(e.path), 0);
  const epi = len < 300 ? 'contractus' : len < 900 ? 'tensus' : 'elongatissimus';
  const a = creature[0].part.name, b = creature[creature.length - 1].part.name;
  const parts = creature.map(e => e.part.name).join(', ');
  return `${pre[a]}${suf[b]} ${epi}\nBorn of ${creature.length} bodies: ${parts}.\nStretched ${Math.round(len)} pixels before it held together.\nIt exists only while its parts belong to different people.\n(In the work, Claude writes this entry.)`;
}
function pathLen(pts) { return pts.reduce((s, q, i) => i ? s + dist(...pts[i - 1], ...q) : s, 0); }
// helper: loops written as array methods, because the p5 editor's loop protection breaks plain for-loops here
function range(n) { return Array.from({ length: Math.max(0, n) }, (_, i) => i); }

// ---------- drawing ----------
function drawPart(p, at) {
  const w = p.cols * CELL, h = p.rows * CELL;
  push(); translate(at[0], at[1], at[2]);
  translate(w / 2 - (p.jx + 0.5) * CELL, h / 2 - (p.jy + 0.5) * CELL, 0);
  noStroke(); texture(p.tex); plane(w, h); pop();
}
function drawRibbon(pts, strip, at) {
  if (pts.length < 2) return;
  const W0 = 13 * CELL;
  noStroke(); texture(strip);
  beginShape(TRIANGLE_STRIP);
  pts.forEach((p, i) => {
    const q = pts[Math.min(i + 1, pts.length - 1)], o = pts[Math.max(i - 1, 0)];
    const t = createVector(q[0] - o[0], q[1] - o[1], q[2] - o[2]);
    let s = t.cross(createVector(0, 0, 1)); if (s.mag() < 0.001) s = createVector(1, 0, 0);
    s.normalize();
    const u = i / (pts.length - 1), w = W0 * (1 - 0.65 * Math.sin(Math.PI * u)) / 2;
    vertex(at[0] + p[0] + s.x * w, at[1] + p[1] + s.y * w, at[2] + p[2] + s.z * w, u, 0);
    vertex(at[0] + p[0] - s.x * w, at[1] + p[1] - s.y * w, at[2] + p[2] - s.z * w, u, 1);
  });
  endShape();
}
function drawCreature(list) {
  let cur = [0, 0, 0];
  const placed = list.map(e => { const at = cur.slice(); const end = e.path.length ? e.path[e.path.length - 1] : [0, 0, 0]; cur = [at[0] + end[0], at[1] + end[1], at[2] + end[2]]; return { e, at }; });
  const cx = cur[0] / 2, cy = cur[1] / 2, cz = cur[2] / 2;
  push(); translate(-cx, -cy, -cz);
  placed.forEach(({ e, at }) => { drawRibbon(e.path, e.part.strip, at); drawPart(e.part, at); });
  pop();
}

function draw() {
  if (state === 'capture') clear(); else if (state === 'loading' || state === 'start') background(0); else background(236, 234, 228);
  if (state === 'capture') {
    detect();
    clear();
    if (frameCount % 15 === 0) say('1 · CAPTURE\nPoint the camera at another person.\nTap the part of their body you want: head, arm, torso or leg.\n\n' + (video && video.width ? 'camera ' + video.width + '×' + video.height : 'waiting for camera…') + ' · ' + (landmarks ? 'body found' : 'no body yet'));
    if (landmarks) {
      noStroke();
      Object.keys(PARTS).forEach(k => PARTS[k].lm.forEach(i => { const [x, y] = toScreen(landmarks[i]); fill(255); circle(x, y, 14); }));
    }
  } else if (state === 'sculpt') {
    grow();
    push(); rotateY(frameCount * 0.004);
    const end = path.length ? path[path.length - 1] : [0, 0, 0];
    translate(-end[0] / 2, -end[1] / 2, -end[2] / 2);
    drawRibbon(path, part.strip, [0, 0, 0]); drawPart(part, [0, 0, 0]);
    pop();
  } else if (state === 'join' || state === 'done') {
    orbitControl(1, 1, 0.1);
    push(); rotateY(frameCount * 0.003); drawCreature(creature); pop();
  }
}

// ---------- input ----------
function touchStarted(e) {
  if (e && e.target && e.target.tagName === 'BUTTON') return true;
  if (state === 'capture') { pickPart(mouseX - width / 2, mouseY - height / 2); return false; }
  if (state === 'sculpt') { holding = true; return false; }
}
function touchEnded(e) { holding = false; if (e && e.target && e.target.tagName === 'BUTTON') return true; return false; }
function mousePressed(e) { return touchStarted(e); }
function mouseReleased(e) { return touchEnded(e); }
function windowResized() { resizeCanvas(windowWidth, windowHeight); }
