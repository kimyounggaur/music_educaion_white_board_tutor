// '판서' 속도: 획마다의 박자, 손목·팔의 자세, 분필 소리가 나는 때를 확인한다.
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import { builtins } from '../src/builtins.js';
import { buildDocumentScene } from '../src/scene.js';
import { SPEEDS, buildStepPlans, penAt, segProgress } from '../src/plan.js';
import { hopSeconds, strokeSeconds, strokeWarp } from '../src/writing-plan.js';
import { armPose, armTrack } from '../src/arm-motion.js';
import { BoardAudio } from '../src/audio/engine.js';
import { CHALK } from '../src/audio/chalk.js';
import { createSceneV2, defaultSteps } from '../src/scene-model.js';
import { cumulative } from '../src/util.js';

const near = (actual, expected, tolerance, message) => assert.ok(Math.abs(actual - expected) <= tolerance, `${message}: ${actual} ≠ ${expected}`);
const plansOf = (doc, portrait, speed) => buildStepPlans(buildDocumentScene(doc, portrait), doc.steps, speed);
const seconds = (portrait, speed) => builtins.flatMap(doc => plansOf(doc, portrait, speed)).reduce((sum, plan) => sum + plan.total, 0);
const strokeOf = pts => { const cum = cumulative(pts); return { pts, cum, len:cum.at(-1) }; };

// ── 박자 ──────────────────────────────────────────────
// 판서를 더해도 원래 있던 세 속도의 시간표는 그대로다.
for (const [speed, landscape, portrait] of [['slow', 75.912126, 78.156178], ['normal', 47.376507, 48.77904], ['fast', 36.143222, 37.124995]]) {
  near(seconds(false, speed), landscape, 1e-5, `${speed} 가로판 시간`);
  near(seconds(true, speed), portrait, 1e-5, `${speed} 세로판 시간`);
}

const strokes = plan => plan.segs.flatMap(seg => (seg.parts ?? []).map(part => `${part.item.index}/${part.si}`));
for (const portrait of [false, true]) for (const doc of builtins) {
  const normal = plansOf(doc, portrait, 'normal');
  plansOf(doc, portrait, 'write').forEach((plan, step) => {
    assert.deepEqual(strokes(plan), strokes(normal[step]), '획을 쓰는 순서는 다른 속도와 같다');
    assert.equal(plan.segs[0].type, 'enter');
    assert.equal(plan.segs.at(-1).type, 'leave');
    let time = 0, at = plan.segs[0].from;
    for (const seg of plan.segs) {
      near(seg.t0, time, 1e-9, '구간이 이어진다');
      assert.ok(seg.dur > 0);
      const start = penAt(plan, seg, seg.t0), end = penAt(plan, seg, seg.t1);
      near(Math.hypot(start.x - at[0], start.y - at[1]), 0, 0.51, '분필 끝이 순간 이동하지 않는다');
      at = [end.x, end.y];
      time = seg.t1;
    }
    near(plan.total, time, 1e-9, '전체 시간');
    assert.deepEqual(plan.events.map(event => event.midis), normal[step].events.map(event => event.midis), '음표 소리는 같다');
    for (const event of plan.events) assert.ok(plan.segs.some(seg => seg.item?.role === 'head' && Math.abs(seg.t1 - event.at) < 1e-9), '음표를 다 그린 순간에 소리가 난다');
  });
}

assert.ok(strokeSeconds(200) > strokeSeconds(50), '긴 획이 더 오래 걸린다');
assert.ok(strokeSeconds(200) < 3 * strokeSeconds(50), '하지만 길이만큼 늘지는 않는다');
assert.ok(hopSeconds(30, 0.2) > hopSeconds(30), '낱말 사이에서는 더 쉰다');
const corner = strokeOf([...Array.from({length:21}, (_, i) => [i * 2, 0]), ...Array.from({length:20}, (_, i) => [40, (i + 1) * 2])]);
const warp = strokeWarp(corner);
assert.equal(warp[0], 0);
near(warp.at(-1), 1, 1e-12, '획의 끝');
for (let i = 1; i < warp.length; i++) assert.ok(warp[i] > warp[i - 1], '획 안에서 되돌아가지 않는다');
const pace = i => warp[i + 1] - warp[i];
assert.ok(pace(20) > 1.5 * pace(12), '꺾이는 곳에서 느려진다');
assert.ok(pace(0) > 1.5 * pace(12) && pace(39) > 1.5 * pace(28), '처음과 끝에서 느리다');
assert.equal(strokeWarp(strokeOf([[0, 0], [30, 0]])), null);

// ── 손목과 팔 ─────────────────────────────────────────
const degrees = radians => radians * 180 / Math.PI;
for (const portrait of [false, true]) for (const plan of plansOf(builtins[1], portrait, 'write')) {
  const track = armTrack(plan), poses = [];
  let cursor = 0;
  const poseAt = t => {
    const seg = plan.segs.find(item => item.t1 > t) ?? plan.segs.at(-1);
    return { seg, pose:armPose(track, penAt(plan, seg, t), t) };
  };
  for (let t = 0; t < plan.total; t += 1 / 60) {
    while (cursor < plan.segs.length - 1 && plan.segs[cursor].t1 <= t) cursor++;
    const pen = penAt(plan, plan.segs[cursor], t), pose = armPose(track, pen, t);
    assert.equal(pose.x, pen.x);
    assert.equal(pose.y, pen.y);
    near(Math.hypot(pose.wrist.x - pen.x, pose.wrist.y - pen.y), track.hand, 1e-6, '손의 길이는 변하지 않는다');
    assert.ok(Math.abs(degrees(pose.arm)) < 18, `팔이 너무 돌았다: ${degrees(pose.arm)}`);
    assert.ok(Math.abs(degrees(pose.hand - pose.arm)) < 24, `손목이 너무 꺾였다: ${degrees(pose.hand - pose.arm)}`);
    if (plan.segs[cursor].type === 'draw') assert.equal(pose.lift, 0, '긋는 동안에는 분필이 판에 닿아 있다');
    poses.push({ t, pose });
  }
  assert.ok(Math.max(...poses.map(({pose}) => Math.abs(degrees(pose.hand)))) > 3, '손목이 실제로 움직인다');
  // 같은 시각이면 언제 다시 물어도 같은 자세다(되감기·회전·느린 기기에서도)
  for (const index of [poses.length - 1, 7, Math.floor(poses.length / 2), 0]) assert.deepEqual(poseAt(poses[index].t).pose, poses[index].pose);
}

// ── 분필 소리 ─────────────────────────────────────────
const param = () => ({ value:0, events:[], setValueAtTime(...v) { this.events.push(['set', ...v]); }, linearRampToValueAtTime() {},
  setTargetAtTime(...v) { this.events.push(['target', ...v]); }, cancelAndHoldAtTime() {}, cancelScheduledValues(...v) { this.events.push(['cancel', ...v]); } });
const node = extra => ({ connect() {}, disconnect() {}, ...extra });
class Context {
  constructor() { Object.assign(this, { currentTime:2, state:'running', destination:node(), sampleRate:8000, sources:[] }); }
  resume() { return Promise.resolve(); }
  createGain() { return node({ gain:param() }); }
  createDynamicsCompressor() { return node({ threshold:param(), knee:param(), ratio:param(), attack:param(), release:param() }); }
  createBiquadFilter() { return node({ Q:param(), frequency:param() }); }
  source(kind) {
    const source = Object.assign(new EventTarget(), node(), { kind, frequency:param(), start(at) { this.startedAt = at; }, stop(at) { this.stoppedAt = at; } });
    this.sources.push(source);
    return source;
  }
  createOscillator() { return this.source('tone'); }
  createBufferSource() { return this.source('noise'); }
  createBuffer(_, size) { return { getChannelData:() => new Float32Array(size) }; }
}
const audio = new BoardAudio(Context);
audio.chalkRub(200);
audio.chalkTap();
audio.chalkHush();
assert.equal(audio.context, null, '분필 소리가 소리 장치를 먼저 열지 않는다');
await audio.unlockFromGesture();
audio.chalkRub(0);
assert.equal(audio.context.sources.length, 0, '멈춰 있을 때는 잡음을 만들지 않는다');
audio.chalkRub(CHALK.fullSpeed * 3);
audio.chalkRub(CHALK.fullSpeed / 4);
assert.equal(audio.context.sources.length, 2, '긋는 동안 같은 잡음을 이어 쓴다');
const rub = audio.chalk.rubGain.gain.events.map(event => event[1]);
assert.deepEqual(rub, [CHALK.rub, CHALK.rub / 2], '빠를수록 크고, 가장 큰 소리에 한계가 있다');
for (let i = 0; i < 40; i++) audio.chalkTap(1);
assert.equal(audio.voices.size, 0, '분필 소리는 음표의 자리를 쓰지 않는다');
assert.equal(audio.play([60, 64, 67]), true);
const under = audio.chalk.out.gain.events.filter(event => event[0] === 'target').map(event => event[1]);
assert.deepEqual(under, [CHALK.level * CHALK.under, CHALK.level], '음이 울리는 동안 작아졌다가 돌아온다');
audio.stop();
assert.equal(audio.chalk.loop, null);
assert.ok(audio.context.sources.slice(0, 2).every(source => source.stoppedAt <= 2.16), '멈추면 잡음도 그친다');

// ── 재생 ──────────────────────────────────────────────
const win = new Window({ url:'http://localhost/' });
const frames = new Map();
let id = 0, timestamp = 0;
Object.assign(globalThis, {
  window:win, document:win.document, innerWidth:1200, innerHeight:800, devicePixelRatio:1, matchMedia:() => ({ matches:false }),
  requestAnimationFrame:fn => { frames.set(++id, fn); return id; }, cancelAnimationFrame:frame => frames.delete(frame),
});
Object.defineProperty(win.document, 'hidden', { value:false, configurable:true });
const paint = new Proxy({
  createImageData:(w, h) => ({ data:new Uint8ClampedArray(w * h * 4), width:w, height:h }), measureText:s => ({ width:s.length * 12 }),
  createPattern:() => null, createLinearGradient:() => ({ addColorStop() {} }), createRadialGradient:() => ({ addColorStop() {} }),
}, { get:(t, p) => p in t ? t[p] : () => {}, set:(t, p, v) => { t[p] = v; return true; } });
win.HTMLCanvasElement.prototype.getContext = () => paint;
const [stage, frame, ink] = ['div', 'div', 'div'].map(tag => document.createElement(tag));
const [board, dust] = ['canvas', 'canvas'].map(tag => document.createElement(tag));
Object.defineProperty(stage, 'clientWidth', { value:800 });
stage.append(board, ink, dust);
frame.append(stage);
document.body.append(frame);
const { ScenePlayer } = await import('../src/player.js');
const log = { tap:0, rub:[], hush:0, notes:[] };
const player = new ScenePlayer({ stage, frame, board, ink, dust, audio:{
  status:'ready', unlockFromGesture:() => Promise.resolve(true), play:notes => log.notes.push(notes), stop() {},
  chalkTap() { log.tap++; }, chalkRub(speed) { log.rub.push(speed); }, chalkHush() { log.hush++; },
} });
const clear = () => Object.assign(log, { tap:0, rub:[], hush:0, notes:[] });
const tick = (ms = 1000 / 60) => { timestamp += ms; const callbacks = [...frames.values()]; frames.clear(); for (const callback of callbacks) callback(timestamp); };
const play = () => { clear(); player.begin(); for (let i = 0; i < 6000 && player.state === 'playing'; i++) tick(); assert.notEqual(player.state, 'playing'); };
const doc = createSceneV2('chord-stack');
doc.renderSeed = 314;
doc.question = '세 음을 찾아요';
doc.steps = defaultSteps(doc);
player.setOption('dust', 'off');
player.setOption('speed', 'write');
player.resize({ width:1200, height:710 });
player.open(doc);

play();
const drawn = player.plans[0].segs.filter(seg => seg.type === 'draw').length;
assert.ok(log.tap > drawn * 0.7 && log.tap <= drawn, `획마다 한 번 닿는다: 획 ${drawn}개, 소리 ${log.tap}번`);
assert.ok(log.rub.some(speed => speed > 20) && log.rub.some(speed => speed === 0));
assert.ok(log.hush > 0, '단계가 끝나면 조용해진다');
assert.equal(player.hand.sleeve.style.visibility, 'hidden');

for (const [key, off, on] of [['chalkSound', 'off', 'on'], ['theme', 'white', 'chalk'], ['speed', 'slow', 'write'], ['effects', 'simple', 'full']]) {
  player.setOption(key, off);
  player.restart();
  play();
  assert.deepEqual([log.tap, log.rub.length], [0, 0], `${key}=${off}에서는 분필 소리가 없다`);
  player.setOption(key, on);
}
player.setAudioEnabled(false);
player.restart();
play();
assert.deepEqual([log.tap, log.rub.length], [0, 0], '소리를 끄면 분필 소리도 없다');
player.setAudioEnabled(true);

// 다시 그리기(뒤로 가기·회전·바로 완성)는 소리를 내지 않고, 멈추면 바로 조용해진다
clear();
player.previous();
player.resize({ width:700, height:850 });
player.finish();
player.restart();
assert.deepEqual([log.tap, log.rub.length], [0, 0]);
player.begin();
for (let i = 0; i < 60; i++) tick();
assert.equal(player.hand.sleeve.style.visibility, 'visible');
assert.match(player.hand.root.style.transform, /rotate\(.+rad\)/);
clear();
player.pause();
assert.ok(log.hush > 0);
assert.equal(player.hand.sleeve.style.visibility, 'hidden');
const spot = player.location();
player.resize({ width:1200, height:710 });
player.resize({ width:700, height:850 });
const { ratio, ...place } = player.location(), { ratio:before, ...placeBefore } = spot;
assert.deepEqual(place, placeBefore, '화면을 돌려도 쓰던 획에서 이어 쓴다');
near(ratio, before, 1e-9, '획 안에서도 쓰던 자리');
assert.deepEqual([log.tap, log.rub.length], [0, 0]);

// 펜만 보기에서는 소매가 나오지 않는다
player.setOption('hand', 'pen');
player.toggle();
for (let i = 0; i < 5; i++) tick();
assert.equal(player.hand.root.style.visibility, 'visible');
assert.equal(player.hand.sleeve.style.visibility, 'hidden');

// 다른 속도로 바꾸면 소매가 붙은 원래 손 그림으로 돌아간다
player.setOption('hand', 'hand');
player.setOption('speed', 'normal');
for (let i = 0; i < 5; i++) tick();
assert.equal(player.hand.sleeve.innerHTML, '');
assert.match(player.hand.root.style.transform, /rotate\(.+deg\)/);
player.stop();
assert.equal(SPEEDS.write.label, '판서');
assert.equal(segProgress({ t0:0, t1:1, dur:1, warp, penStroke:corner }, 0.5) > 0, true);
console.log('판서 박자·손목과 팔·분필 소리·다시 그리기 시험 통과');
