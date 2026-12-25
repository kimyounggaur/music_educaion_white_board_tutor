// Round 2 code review regression tests covering High, Medium, and Low fixes.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import 'fake-indexeddb/auto';
import { Window } from 'happy-dom';

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const waitFor = async (predicate, label) => {
  for (let i = 0; i < 300; i++) {
    const val = await predicate();
    if (val) return val;
    await delay(10);
  }
  throw Error(`Timed out waiting for: ${label}`);
};

// ── 1-3. ChalkVoice loop lifecycle, NaN guards, ducking overlap ──
{
  const { ChalkVoice, CHALK } = await import('../src/audio/chalk.js');
  const makeParam = () => ({
    value: 0,
    events: [],
    setValueAtTime(...v) { this.events.push(['set', ...v]); },
    linearRampToValueAtTime(...v) { this.events.push(['ramp', ...v]); },
    setTargetAtTime(...v) { this.events.push(['target', ...v]); },
    cancelAndHoldAtTime(...v) { this.events.push(['hold', ...v]); },
    cancelScheduledValues(...v) { this.events.push(['cancel', ...v]); },
  });
  const makeNode = extra => ({
    disconnected: 0,
    connect() {},
    disconnect() { this.disconnected++; },
    ...extra,
  });
  class MockContext {
    constructor() {
      Object.assign(this, { currentTime: 1, state: 'running', sampleRate: 8000, sources: [] });
    }
    createGain() { return makeNode({ gain: makeParam() }); }
    createBiquadFilter() { return makeNode({ Q: makeParam(), frequency: makeParam() }); }
    makeSource(kind) {
      const source = Object.assign(new EventTarget(), makeNode(), {
        kind, frequency: makeParam(),
        start(at) { this.startedAt = at; },
        stop(at) { this.stoppedAt = at; },
      });
      this.sources.push(source);
      return source;
    }
    createOscillator() { return this.makeSource('osc'); }
    createBufferSource() { return this.makeSource('buf'); }
    createBuffer(_, size) { return { getChannelData: () => new Float32Array(size) }; }
  }

  const ctx = new MockContext();
  const voice = new ChalkVoice(ctx, makeNode());
  voice.rub(100);
  const firstSources = ctx.sources.slice(0, 2);
  ctx.currentTime = 1.02;
  voice.hush();
  assert.equal(voice.fading.size, 1);
  assert.equal(voice.rubGain.gain.events.at(-2)[0], 'hold');
  ctx.currentTime = 1.04;
  voice.rub(100);
  assert.equal(voice.fading.size, 0, 'starting a new loop must dispose the fading loop');
  assert.ok(firstSources.every(s => s.stoppedAt === 1.04 && s.disconnected >= 1), 'old fading sources must stop immediately and disconnect');
  assert.equal(ctx.sources.length, 4);

  // NaN / non-finite guards
  const beforeRubEvents = voice.rubGain.gain.events.length;
  voice.rub(NaN);
  assert.equal(voice.loudness, 0);
  assert.ok(Number.isFinite(voice.rubGain.gain.events.at(-1)[1]));
  assert.ok(voice.rubGain.gain.events.length >= beforeRubEvents);
  assert.doesNotThrow(() => voice.tap(NaN));
  assert.equal(ctx.sources.at(-1).kind, 'osc');

  // Overlapping duck keeps the later restore time and uses cancelAndHoldAtTime without cancelScheduledValues
  const ctx2 = new MockContext();
  const voice2 = new ChalkVoice(ctx2, makeNode());
  voice2.duck(1, 1.3);
  voice2.duck(1.2, 0.65);
  const targetEvents = voice2.out.gain.events.filter(e => e[0] === 'target');
  assert.equal(targetEvents.at(-1)[1], CHALK.level);
  assert.equal(targetEvents.at(-1)[2], 2.3, 'shorter overlapping note must not shorten chord ducking');
  assert.equal(voice2.out.gain.events.some(e => e[0] === 'cancel'), false, 'must not call cancelScheduledValues when cancelAndHoldAtTime exists');
  assert.ok(voice2.out.gain.events.some(e => e[0] === 'hold'));
}

// ── 4-6. Model, theory, cadence, writingSegments, CSS ──
{
  const { createSceneV2, defaultSteps, notationTemplateVersion, reconcileSteps, validateScene } = await import('../src/scene-model.js');
  const { accidentalEvents } = await import('../src/theory/scale.js');
  const { buildCadence } = await import('../src/cards/secondary.js');
  const { writingSegments } = await import('../src/writing-plan.js');
  const { SPEEDS } = await import('../src/plan.js');

  // scaleType: 'natural' is treated as v3 consistently
  const nat = createSceneV2('note-selection');
  nat.content.key = { tonic: 'A', mode: 'minor' };
  nat.content.scaleType = 'natural';
  nat.templateVersion = 3;
  nat.steps = defaultSteps(nat);
  assert.equal(notationTemplateVersion(nat), 3);
  assert.equal(validateScene(nat).valid, true);

  const badKey = createSceneV2('note-selection');
  badKey.content.key = { tonic: 'C', mode: 'major' };
  badKey.content.scaleType = 'natural';
  badKey.templateVersion = 3;
  badKey.steps = defaultSteps(badKey);
  const badKeyResult = validateScene(badKey);
  assert.equal(badKeyResult.valid, false);
  assert.match(badKeyResult.errors.find(e => e.field === 'content.key').message, /음계 종류/);

  // reconcileSteps preserves empty manually-unchecked listen cue, deletes when column is removed
  const emptyCue = createSceneV2('note-selection');
  emptyCue.steps = [
    ...defaultSteps(emptyCue),
    { id: 's-listen', label: '듣기', groupIds: [], advance: 'manual', holdMs: 0, cue: { type: 'listen', targets: [] } },
  ];
  assert.ok(reconcileSteps(emptyCue).some(s => s.id === 's-listen' && s.cue?.type === 'listen'));

  const deletedColCue = createSceneV2('note-selection');
  deletedColCue.steps = [
    ...defaultSteps(deletedColCue),
    { id: 's-listen', label: '듣기', groupIds: [], advance: 'manual', holdMs: 0, cue: { type: 'listen', targets: [{ columnId: 'missing' }] } },
  ];
  assert.equal(reconcileSteps(deletedColCue).some(s => s.id === 's-listen'), false);

  // accidentalEvents tracks cancelling natural dependency
  const cEvents = accidentalEvents([
    { id: 'c1', kind: 'note', notes: [{ id: 'n1', pitch: 'F#4' }] },
    { id: 'c2', kind: 'note', notes: [{ id: 'n2', pitch: 'F4' }] },
  ], { tonic: 'C', mode: 'major' });
  assert.equal(cEvents.get('n1').accidental, '♯');
  assert.equal(cEvents.get('n1').dependency, null);
  assert.equal(cEvents.get('n2').accidental, '♮');
  assert.equal(cEvents.get('n2').dependency, 'n1');

  const gEvents = accidentalEvents([
    { id: 'c1', kind: 'note', notes: [{ id: 'n1', pitch: 'F4' }] },
    { id: 'c2', kind: 'note', notes: [{ id: 'n2', pitch: 'F#4' }] },
  ], { tonic: 'G', mode: 'major' });
  assert.equal(gEvents.get('n1').accidental, '♮');
  assert.equal(gEvents.get('n1').dependency, null, 'key-signature cancellation without prior accidental has no dependency');
  assert.equal(gEvents.get('n2').accidental, '♯');
  assert.equal(gEvents.get('n2').dependency, 'n1');

  const cancelledOrder = createSceneV2('note-selection');
  cancelledOrder.content.key = { tonic: 'C', mode: 'major' };
  cancelledOrder.content.columns = [
    { id: 'c1', kind: 'note', notes: [{ id: 'n1', pitch: 'F#4' }], labelMode: 'none', highlightNoteIds: [] },
    { id: 'c2', kind: 'note', notes: [{ id: 'n2', pitch: 'F4' }], labelMode: 'none', highlightNoteIds: [] },
  ];
  cancelledOrder.steps = [
    { id: 's1', label: '오선', groupIds: ['staff', 'clef'], advance: 'manual', holdMs: 0 },
    { id: 's2', label: '제자리', groupIds: ['note/n2'], advance: 'manual', holdMs: 0 },
    { id: 's3', label: '올림', groupIds: ['note/n1'], advance: 'manual', holdMs: 0 },
  ];
  assert.equal(validateScene(cancelledOrder).valid, false);
  assert.ok(validateScene(cancelledOrder).errors.some(e => e.message.includes('note/n1')));

  // Deceptive cadence caption consistency between major and minor
  const majorDeceptive = buildCadence({ key: { tonic: 'C', mode: 'major' }, kind: 'deceptive', seventh: false });
  const minorDeceptive = buildCadence({ key: { tonic: 'A', mode: 'minor' }, kind: 'deceptive', seventh: false });
  assert.match(majorDeceptive.caption, /6도의 화음/);
  assert.match(minorDeceptive.caption, /6도의 화음/);

  // writingSegments skips empty-stroke non-text items and guards null pen
  assert.doesNotThrow(() => writingSegments({
    W: 1000, H: 620, items: [{ type: 'line', ink: 'main', strokes: [] }],
  }, SPEEDS.write, () => 0.3));

  // CSS places .hand / .hand-shadow above .board-brand (z-index: 3)
  const css = readFileSync(new URL('../src/style.css', import.meta.url), 'utf8');
  const brandZ = Number(/\.board-brand\s*\{[^}]*z-index:\s*(\d+)/.exec(css)?.[1]);
  const handZ = Number(/\.hand,\s*\.hand-shadow\s*\{[^}]*z-index:\s*(\d+)/.exec(css)?.[1]);
  assert.ok(handZ > brandZ, `.hand z-index (${handZ}) must exceed .board-brand z-index (${brandZ})`);
}

// ── 7. Storage atomic setSettings, importBundles writingOptions cleanup, draft trim parity ──
{
  const { openSceneStorage, makeScenePackage } = await import('../src/scene-storage.js');
  const { createSceneV2 } = await import('../src/scene-model.js');
  const storage = await openSceneStorage();
  await storage.setSettings({
    viewOptions: { theme: 'chalk', hand: 'auto', dust: 'on', method: 'svg', effects: 'full' },
    writingOptions: { speed: 'write', chalkSound: 'off' },
  });
  assert.deepEqual(await storage.getSetting('writingOptions'), { speed: 'write', chalkSound: 'off' });

  const pkg = makeScenePackage([createSceneV2()], {
    settings: { viewOptions: { theme: 'white', speed: 'slow' }, playMode: 'step' },
  });
  await storage.importBundle(pkg, { includeSettings: true });
  assert.equal((await storage.getSetting('viewOptions')).speed, 'slow');
  assert.deepEqual(await storage.getSetting('writingOptions'), { chalkSound: 'off' }, 'stale writingOptions.speed must be cleared atomically');

  // Draft save accepts 40-char title + trailing space and 360-char text blocks + trailing spaces
  const form = {
    title: '가'.repeat(40) + '  ',
    tags: ['태그'.repeat(6) + ' '],
    question: '나'.repeat(80) + ' ',
    caption: '다'.repeat(120) + '\n',
    templateId: 'text-explanation',
    templateVersion: 1,
    content: {
      blocks: Array.from({ length: 6 }, (_, i) => ({ id: `b${i}`, text: '라'.repeat(60) + ' ', ink: 'main' })),
    },
    steps: [{ id: 's1', label: '마'.repeat(24) + ' ', groupIds: ['body/b0'], advance: 'manual', holdMs: 0 }],
  };
  await assert.doesNotReject(storage.saveDraft({
    draftId: 'trim-parity-draft', sceneId: null, baseRevision: null, editorVersion: 2,
    updatedAt: new Date().toISOString(), formData: form,
  }));
  await storage.deleteDraft('trim-parity-draft');
  storage.close();
}

// ── DOM setup for renderer, HandLayer, ScenePlayer, editor, scene-list, and app.js tests ──
const win = new Window({ url: 'https://localhost/' });
win.document.write(readFileSync(new URL('../src/index.html', import.meta.url), 'utf8').replace('<script>/*__SCRIPT__*/</script>', ''));
let patternCalls = 0;
let lastCanvasCreated = null;
const paint = new Proxy({
  createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4), width: w, height: h }),
  measureText: s => ({ width: s.length * 12 }),
  createPattern: () => { patternCalls++; return { id: patternCalls }; },
  createLinearGradient: () => ({ addColorStop() {} }),
  createRadialGradient: () => ({ addColorStop() {} }),
}, { get: (t, p) => p in t ? t[p] : () => {}, set: (t, p, v) => { t[p] = v; return true; } });
win.HTMLCanvasElement.prototype.getContext = function () { lastCanvasCreated = this; return paint; };

const frames = new Map();
let rafId = 0, nowMs = 0;
Object.assign(globalThis, {
  window: win, document: win.document, location: win.location, history: win.history, sessionStorage: win.sessionStorage,
  innerWidth: 1200, innerHeight: 800, devicePixelRatio: 1.5, matchMedia: () => ({ matches: false }),
  requestAnimationFrame: fn => { frames.set(++rafId, fn); return rafId; },
  cancelAnimationFrame: id => frames.delete(id),
  confirm: () => { throw Error('앱 확인창을 사용해야 합니다.'); },
});
Object.defineProperty(win.document, 'hidden', { value: false, configurable: true });

// ── 8. SvgRenderer, CanvasRenderer, HandLayer ──
{
  const { SvgRenderer } = await import('../src/render-svg.js');
  const { CanvasRenderer } = await import('../src/render-canvas.js');
  const { HandLayer } = await import('../src/hand.js');

  const textScene = {
    W: 1000, H: 620,
    items: [{ type: 'text', index: 0, ink: 'main', text: '♪', x: 10, baseY: 40, size: 24, width: 20 }],
  };
  const svgHost = document.createElement('div');
  const svgRenderer = new SvgRenderer(svgHost, textScene, { style: 'marker', ink: { main: '#1d2a24', accent: '#a85400', dim: '#56655d' } });
  assert.ok(svgHost.querySelector('clipPath'));
  assert.ok(svgHost.querySelector('text').getAttribute('clip-path'));
  svgRenderer.completeItem(textScene.items[0]);
  assert.equal(svgHost.querySelector('text').getAttribute('clip-path'), null);
  assert.equal(svgHost.querySelector('clipPath'), null);

  patternCalls = 0;
  const glyphScene = {
    W: 1000, H: 620,
    items: [0, 1, 2].map(i => ({
      id: `g${i}`, type: 'glyph', index: i, ink: 'main', ch: '도', size: 24, fontTransform: [1, 0, 0, 1, i * 20, 40],
      bbox: { x0: 0, y0: 0, x1: 30, y1: 30 }, strokes: [{ pts: [[0, 0], [10, 10]], cum: new Float64Array([0, 14]), len: 14 }],
      revealW: 4,
    })),
  };
  const canvasHost = document.createElement('div');
  const canvasRenderer = new CanvasRenderer(canvasHost, glyphScene, { style: 'chalk', ink: { main: '#f3efe3', accent: '#ffd45e', dim: '#b9c7bc' } }, 333);
  canvasRenderer.completeAll();
  assert.equal(canvasRenderer.canvas.height, Math.round(((333 * 620) / 1000) * 1.5));
  assert.equal(patternCalls, 1, 'CanvasRenderer must cache createPattern per context and ink');

  const stage = document.createElement('div');
  const hand = new HandLayer(stage);
  assert.equal('angle' in hand, false);
  assert.equal('last' in hand, false);
  hand.configure({ penKind: 'chalk', mode: 'hand', jointed: true });
  hand.resize(800, 500);
  hand.show(true);
  assert.equal(hand.sleeve.style.visibility, 'visible');
  assert.equal(hand.shadow.style.visibility, 'visible');
  hand.configure({ penKind: 'chalk', mode: 'pen', jointed: true });
  assert.equal(hand.sleeve.style.visibility, 'hidden');
  assert.equal(hand.shadow.style.visibility, 'hidden');
  hand.configure({ penKind: 'chalk', mode: 'hand', jointed: false });
  assert.equal(hand.sleeve.style.visibility, 'hidden');
  assert.equal(hand.shadow.style.visibility, 'visible');
}

// ── 9. ScenePlayer zero-width NaN guard and key-signature seekLocation fallback ──
{
  const { ScenePlayer } = await import('../src/player.js');
  const { createSceneV2, defaultSteps } = await import('../src/scene-model.js');
  const [stage, frame, ink] = ['div', 'div', 'div'].map(tag => document.createElement(tag));
  const [board, dust] = ['canvas', 'canvas'].map(tag => document.createElement(tag));
  let width = 0;
  Object.defineProperty(stage, 'clientWidth', { get: () => width, configurable: true });
  stage.append(board, ink, dust);
  frame.append(stage);
  document.body.append(frame);
  const rubValues = [];
  const player = new ScenePlayer({
    stage, frame, board, ink, dust,
    audio: { status: 'ready', unlockFromGesture: () => Promise.resolve(true), play() {}, stop() {}, chalkTap() {}, chalkHush() {}, chalkRub: s => rubValues.push(s) },
  });
  const doc = createSceneV2('note-selection');
  doc.content.key = { tonic: 'D', mode: 'major' };
  doc.steps = defaultSteps(doc);
  player.setOption('dust', 'off');
  player.setOption('speed', 'write');
  player.open(doc);
  player.begin();
  for (let i = 0; i < 40; i++) {
    nowMs += 1000 / 60;
    const cbs = [...frames.values()];
    frames.clear();
    cbs.forEach(cb => cb(nowMs));
  }
  assert.ok(rubValues.length > 0 && rubValues.every(Number.isFinite), 'zero clientWidth must never emit NaN to chalkRub');
  player.stop();

  // Switching write -> normal on 2nd stroke of 2nd sharp seeks to that 2nd sharp
  width = 800;
  player.resize({ width: 800, height: 600 });
  player.restart();
  const writePlan = player.plans[0];
  const secondSharpSeg = writePlan.segs.find(s => s.item?.id?.includes('/key/1') && s.parts?.[0]?.si === 1);
  assert.ok(secondSharpSeg, 'write plan should draw 2nd sharp stroke separately');
  player.phase = 'drawing';
  player.elapsed = (secondSharpSeg.t0 + secondSharpSeg.t1) / 2;
  const loc = player.location();
  assert.equal(loc.id, 'key-signature/key/1');
  assert.equal(loc.part, 1);
  player.setOption('speed', 'normal');
  const normalLoc = player.location();
  assert.equal(normalLoc.id, 'key-signature/key/1', 'must resume at 2nd sharp rather than falling back to group start');
  frame.remove();
}

// ── 10. Scene editor fixes ──
{
  const { openSceneEditor } = await import('../src/scene-editor.js');
  const { createSceneV2, defaultSteps } = await import('../src/scene-model.js');
  const closeEditor = async dialog => {
    dialog.querySelector('[data-action="close"]').click();
    dialog.querySelector('[data-action="discard"]')?.click();
    await delay(0);
  };

  // Diagram label preserves DOM/focus, avoids phrases[""], carries tune across empty label
  const diag = createSceneV2('diagram');
  diag.steps = defaultSteps(diag);
  let ed = openSceneEditor({ scene: diag, getLayoutFeedback: () => ({}) });
  let dlg = document.querySelector('.scene-editor');
  const firstLabel = dlg.querySelector('[data-diagram-text="label"]');
  const secondLabel = dlg.querySelectorAll('[data-diagram-text="label"]')[1];
  firstLabel.value = '';
  firstLabel.dispatchEvent(new win.Event('input', { bubbles: true }));
  firstLabel.dispatchEvent(new win.Event('change', { bubbles: true }));
  assert.equal(ed.getSnapshot().content.phrases?.[''], undefined, 'empty diagram label must not create phrases[""]');
  assert.equal(dlg.querySelector('[data-diagram-text="label"]'), firstLabel, 'diagram label DOM node must be preserved');
  firstLabel.value = 'X';
  firstLabel.dispatchEvent(new win.Event('input', { bubbles: true }));
  secondLabel.focus();
  firstLabel.dispatchEvent(new win.Event('change', { bubbles: true }));
  assert.equal(ed.getSnapshot().content.phrases.X, 'tune-a', 'phrase tune should carry across Backspace -> retype');
  assert.equal(document.activeElement, secondLabel, 'tabbing out of diagram label must retain focus on next control');
  await closeEditor(dlg);

  // step-add-listen / step-add-practice on 0-column key signature scene leaves no empty step
  const sigOnly = createSceneV2('note-selection');
  sigOnly.content = { key: { tonic: 'F', mode: 'major' }, columns: [] };
  sigOnly.steps = defaultSteps(sigOnly);
  ed = openSceneEditor({ scene: sigOnly, getLayoutFeedback: () => ({}) });
  dlg = document.querySelector('.scene-editor');
  const stepCountBefore = ed.getSnapshot().steps.length;
  dlg.querySelector('[data-action="step-add-listen"]').click();
  dlg.querySelector('[data-action="step-add-practice"]').click();
  assert.equal(ed.getSnapshot().steps.length, stepCountBefore, 'rejected cue additions must not leave empty steps');
  await closeEditor(dlg);

  // scaleType = 'natural' stays v3 and keeps select value
  const aMinor = createSceneV2('note-selection');
  aMinor.content.key = { tonic: 'A', mode: 'minor' };
  aMinor.steps = defaultSteps(aMinor);
  ed = openSceneEditor({ scene: aMinor, getLayoutFeedback: () => ({}) });
  dlg = document.querySelector('.scene-editor');
  const scaleSelect = dlg.querySelector('[data-field="scaleType"]');
  scaleSelect.value = 'natural';
  scaleSelect.dispatchEvent(new win.Event('change', { bubbles: true }));
  assert.equal(ed.getSnapshot().templateVersion, 3);
  assert.equal(ed.getSnapshot().content.scaleType, 'natural');
  assert.equal(dlg.querySelector('[data-field="scaleType"]').value, 'natural');
  await closeEditor(dlg);

  // Unchecking last target of notation listen step keeps step & cue intact
  const singleNote = createSceneV2('note-selection');
  singleNote.content.columns = [{ id: 'c1', kind: 'note', notes: [{ id: 'n1', pitch: 'C4' }], labelMode: 'none', highlightNoteIds: [] }];
  singleNote.steps = defaultSteps(singleNote);
  ed = openSceneEditor({ scene: singleNote, getLayoutFeedback: () => ({}) });
  dlg = document.querySelector('.scene-editor');
  dlg.querySelector('[data-action="step-add-listen"]').click();
  const listenStep = ed.getSnapshot().steps.at(-1);
  const checkbox = dlg.querySelector(`[data-cue-target="${listenStep.id}"][value="c1"]`);
  checkbox.checked = false;
  checkbox.dispatchEvent(new win.Event('change', { bubbles: true }));
  assert.deepEqual(ed.getSnapshot().steps.at(-1).cue, { type: 'listen', targets: [] });
  await closeEditor(dlg);
}

// ── 11. Scene list trash Enter & async button busy guard ──
{
  const { openSceneList } = await import('../src/ui/scene-list.js');
  let restoredCount = 0;
  let releaseRestore;
  const trashScene = {
    id: 't1', title: '버린 장면', origin: 'user', templateId: 'text-explanation',
    steps: [], tags: [], deletedAt: '2026-12-01T00:00:00.000Z', content: { blocks: [] },
  };
  const list = openSceneList({
    initialTab: 'trash',
    data: async () => ({ builtins: [], scenes: [trashScene], order: [] }),
    onRestore: () => {
      restoredCount++;
      return new Promise(resolve => { releaseRestore = resolve; });
    },
  });
  await waitFor(() => list.element.querySelector('li strong'), 'trash row rendered');
  const search = list.element.querySelector('input[type=search]');
  search.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  assert.equal(restoredCount, 0, 'Enter in trash search must not click Restore');

  const restoreBtn = [...list.element.querySelectorAll('li button')].find(b => b.textContent === '복원');
  restoreBtn.click();
  restoreBtn.click();
  assert.equal(restoredCount, 1, 'async row button must block double clicks while pending');
  assert.equal(restoreBtn.disabled, true);
  releaseRestore();
  await delay(10);
  list.close();
}

// ── 12. app.js integration: header rollback, lesson edit/delete, restore/reorder nav,
//        shared link boundary buttons, regenerate focus, wakeLock superseding ──
{
  const stage = win.document.querySelector('#stage');
  Object.defineProperty(stage, 'clientWidth', { value: 800, configurable: true });
  const sentinels = [];
  const resolvers = [];
  Object.defineProperty(navigator, 'wakeLock', {
    configurable: true,
    value: {
      request: () => new Promise(resolve => {
        const sentinel = Object.assign(new EventTarget(), {
          released: false,
          release() { this.released = true; this.dispatchEvent(new Event('release')); return Promise.resolve(); },
        });
        sentinels.push(sentinel);
        resolvers.push(() => resolve(sentinel));
      }),
    },
  });

  await import('../src/app.js');
  await waitFor(() => document.querySelector('#sceneTitle').textContent === '화음이란 무엇일까요?', 'app initial builtin');
  const { openSceneStorage } = await import('../src/scene-storage.js');
  const { createSceneV2 } = await import('../src/scene-model.js');
  const { builtins } = await import('../src/builtins.js');
  const { makeShareLink } = await import('../src/share-link.js');
  const store = await openSceneStorage();

  // WakeLock superseding releases stale sentinel
  const wakeBox = document.querySelector('#wakeLock');
  wakeBox.checked = true;
  wakeBox.dispatchEvent(new win.Event('change'));
  document.dispatchEvent(new win.Event('visibilitychange'));
  assert.equal(resolvers.length, 2);
  resolvers[1]();
  await delay(10);
  resolvers[0]();
  await delay(10);
  assert.equal(sentinels[0].released, true, 'superseded wake lock sentinel must be released');
  assert.equal(sentinels[1].released, false);
  wakeBox.checked = false;
  wakeBox.dispatchEvent(new win.Event('change'));
  await delay(10);
  assert.equal(sentinels[1].released, true);

  // Create two user scenes so we can edit/delete an active lesson and test restore/reorder nav
  const s1 = await store.saveScene({ ...createSceneV2(), title: '장면 하나' });
  const s2 = await store.saveScene({ ...createSceneV2(), title: '장면 둘' });
  const s3 = await store.saveScene({ ...createSceneV2(), title: '장면 셋' });
  const lesson = await store.saveLesson({
    schemaVersion: 1, id: 'edit-active-lesson', revision: 1, origin: 'user', title: '활성 수업',
    grade: '공통', sceneIds: [s1.id, s2.id], createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
  });

  // Closing shared preview from builtin scene restores #editScene label
  assert.equal(document.querySelector('#editScene').textContent, '복제해서 편집');
  const sharedHash = new URL(makeShareLink({ baseUrl: 'https://classroom.example/', lesson, scenes: [s1, s2] })).hash;
  const fireHash = hash => new Promise(resolve => {
    window.addEventListener('hashchange', resolve, { once: true });
    window.location.hash = hash;
  });
  await fireHash(sharedHash);
  const sharedDlg = await waitFor(() => document.querySelector('dialog[aria-label="공유 자료"]'), 'multi-scene shared dialog');
  const prevShared = [...sharedDlg.querySelectorAll('button')].find(b => b.textContent === '앞 장면 보기');
  const nextShared = [...sharedDlg.querySelectorAll('button')].find(b => b.textContent === '다음 장면 보기');
  assert.equal(prevShared.disabled, true);
  assert.equal(nextShared.disabled, false);
  nextShared.click();
  await waitFor(() => prevShared.disabled === false && nextShared.disabled === true, 'shared dialog moved to last scene');
  document.querySelector('#returnPreview').click();
  await waitFor(() => !document.querySelector('dialog[aria-label="공유 자료"]'), 'shared preview closed');
  assert.equal(document.querySelector('#editScene').textContent, '복제해서 편집', 'closing shared link from builtin must restore edit button label');

  // Open lesson, then edit lesson to remove current scene -> activeLesson clears and progress drops prefix
  document.querySelector('#openLessons').click();
  const lessonDlg = await waitFor(() => [...document.querySelectorAll('dialog[aria-label="수업 열기·관리"] .lesson-grid li')].find(li => li.textContent.includes('활성 수업')), 'lesson list');
  [...lessonDlg.querySelectorAll('button')].find(b => b.textContent === '수업 열기').click();
  await waitFor(() => document.querySelector('#sceneTitle').textContent === '장면 하나' && /^1\/2 · /.test(document.querySelector('#progress').textContent), 'active lesson opened');

  // Edit lesson: add s3 and save -> activeLesson updates to 3 scenes
  document.querySelector('#openLessons').click();
  const rowForEdit = await waitFor(() => [...document.querySelectorAll('dialog[aria-label="수업 열기·관리"] .lesson-grid li')].find(li => li.textContent.includes('활성 수업')), 'lesson list for edit');
  [...rowForEdit.querySelectorAll('button')].find(b => b.textContent === '편집').click();
  const editDlg = await waitFor(() => document.querySelector('dialog[aria-label="수업 구성"]'), 'lesson edit dialog');
  const chooser = editDlg.querySelector('[aria-label="추가할 장면"]');
  chooser.value = s3.id;
  chooser.dispatchEvent(new win.Event('change', { bubbles: true }));
  [...editDlg.querySelectorAll('button')].find(b => b.textContent === '장면 추가').click();
  [...editDlg.querySelectorAll('button')].find(b => b.textContent === '수업 저장').click();
  await waitFor(() => /^1\/3 · /.test(document.querySelector('#progress').textContent), 'editing active lesson must update progress to 1/3');

  // Delete active lesson -> clears activeLessonId, progress prefix, and title tooltip
  const rowForDelete = await waitFor(() => [...document.querySelectorAll('dialog[aria-label="수업 열기·관리"] .lesson-grid li')].find(li => li.textContent.includes('활성 수업')), 'lesson list for delete');
  [...rowForDelete.querySelectorAll('button')].find(b => b.textContent === '수업 삭제').click();
  const confirmDel = await waitFor(() => document.querySelector('dialog.wb-confirm[open]'), 'confirm delete lesson');
  confirmDel.querySelector('[data-confirm="accept"]').click();
  await waitFor(() => !/^1\/\d+ · /.test(document.querySelector('#progress').textContent), 'deleting active lesson must remove lesson counter');
  assert.equal(document.querySelector('#sceneTitle').title, '장면 하나');
  await waitFor(async () => (await store.getSetting('activeLessonId')) === null, 'activeLessonId cleared in storage');
  document.querySelector('dialog[aria-label="수업 열기·관리"]').close();

  // Reorder scenes from scene list updates header #nextScene / #previousScene
  document.querySelector('#openScenes').click();
  const listDlg = await waitFor(() => document.querySelector('dialog.wb-scenes[open]'), 'scene list open');
  [...listDlg.querySelectorAll('[role=tab]')].find(t => t.textContent === '내 장면').click();
  await waitFor(() => listDlg.querySelectorAll('li strong').length === 4 && listDlg.querySelector('li button[aria-label="장면 하나 아래로 이동"]'), 'user scenes listed');
  // In fallback order builtins precede users, so moving s1 to last disables #nextScene and moving it back enables #nextScene
  assert.equal(document.querySelector('#nextScene').disabled, false);
  listDlg.querySelector('li button[aria-label="장면 하나 아래로 이동"]').click();
  await waitFor(() => [...listDlg.querySelectorAll('li strong')].at(2)?.textContent === '장면 하나', 's1 moved to index 2');
  listDlg.querySelector('li button[aria-label="장면 하나 아래로 이동"]').click();
  await waitFor(() => document.querySelector('#nextScene').disabled, 'reordering s1 to last must disable #nextScene');
  listDlg.querySelector('li button[aria-label="장면 하나 위로 이동"]').click();
  await waitFor(() => !document.querySelector('#nextScene').disabled, 'reordering s1 up must enable #nextScene');
  listDlg.close();

  // Restoring a trashed scene updates navigation buttons
  document.querySelector('#openScenes').click();
  const restoreDlg = await waitFor(() => document.querySelector('dialog.wb-scenes[open]'), 'scene list for restore');
  [...restoreDlg.querySelectorAll('[role=tab]')].find(t => t.textContent === '내 장면').click();
  await waitFor(() => restoreDlg.querySelectorAll('li strong').length === 4, '4 active scenes listed');
  const s3ActiveRow = [...restoreDlg.querySelectorAll('li')].find(li => li.textContent.includes('장면 셋'));
  [...s3ActiveRow.querySelectorAll('button')].find(b => b.textContent === '휴지통으로').click();
  const confirmTrash = await waitFor(() => document.querySelector('dialog.wb-confirm[open]'), 'confirm trash s3');
  confirmTrash.querySelector('[data-confirm="accept"]').click();
  await waitFor(() => document.querySelector('#nextScene').disabled, 'trashing s3 leaves s1 as last active scene');
  [...restoreDlg.querySelectorAll('[role=tab]')].find(t => t.textContent === '휴지통').click();
  await waitFor(() => [...restoreDlg.querySelectorAll('li')].some(li => li.textContent.includes('장면 셋')), 'trashed scene listed');
  const s3Row = [...restoreDlg.querySelectorAll('li')].find(li => li.textContent.includes('장면 셋'));
  [...s3Row.querySelectorAll('button')].find(b => b.textContent === '복원').click();
  await waitFor(() => !document.querySelector('#nextScene').disabled, 'restoring a scene must refresh navigation buttons');
  restoreDlg.close();

  // Regenerating a lesson from editor keeps focus inside topic picker dialog
  document.querySelector('#createFromTopic').click();
  const picker1 = await waitFor(() => document.querySelector('dialog.topic-picker[open]'), 'topic picker 1');
  picker1.querySelector('[data-card-id="key-signature"]').click();
  const keySel = picker1.querySelector('[name="key"]');
  keySel.value = 'G:major';
  keySel.dispatchEvent(new win.Event('change', { bubbles: true }));
  await waitFor(() => ![...picker1.querySelectorAll('button')].find(b => b.textContent === '장면 만들기').disabled, 'make scene enabled');
  [...picker1.querySelectorAll('button')].find(b => b.textContent === '장면 만들기').click();
  const edFromCard = await waitFor(() => document.querySelector('dialog.scene-editor[open]'), 'card editor');
  edFromCard.querySelector('[data-action="regenerate"]').click();
  const confirmRegen = await waitFor(() => document.querySelector('dialog.wb-confirm[open]'), 'confirm regen');
  confirmRegen.querySelector('[data-confirm="accept"]').click();
  const picker2 = await waitFor(() => document.querySelector('dialog.topic-picker[open]'), 'topic picker 2');
  const unitSel = picker2.querySelector('[name="unit"]');
  unitSel.value = 'lesson';
  unitSel.dispatchEvent(new win.Event('change', { bubbles: true }));
  const makeLessonBtn = [...picker2.querySelectorAll('button')].find(b => b.textContent === '수업 만들기');
  await waitFor(() => !makeLessonBtn.disabled, 'make lesson enabled');
  makeLessonBtn.click();
  await waitFor(() => [...picker2.querySelectorAll('button')].some(b => b.textContent === '수업 열기'), 'lesson created button');
  await delay(20);
  assert.equal(document.activeElement.textContent, '수업 열기', 'editor onClose must not steal focus from topic picker');
  picker2.close();

  store.close();
  void builtins;
}

console.log('리뷰 2차(High/Medium/Low 전체) 회귀 시험 통과');
