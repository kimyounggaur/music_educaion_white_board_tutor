import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import 'fake-indexeddb/auto';
import { Window } from 'happy-dom';

const sha256 = text => createHash('sha256').update(text).digest('base64');

// 1. Standalone HTML CSP hashes & line endings (Critical #1 & High #17)
{
  const distHtml = readFileSync(new URL('../dist/index.html', import.meta.url), 'utf8');
  const distCsp = /<meta http-equiv="Content-Security-Policy" content="([^"]+)">/.exec(distHtml)?.[1] ?? '';
  const distStyle = /<style>([\s\S]*?)<\/style>/.exec(distHtml)?.[1] ?? '';
  const distScript = /<script>([\s\S]*?)<\/script>/.exec(distHtml)?.[1] ?? '';
  assert.ok(!distStyle.includes('\r'), 'dist style must normalize CRLF to LF');
  assert.ok(!distScript.includes('\r'), 'dist script must normalize CRLF to LF');
  assert.ok(distCsp.includes(`style-src 'sha256-${sha256(distStyle)}'`), 'dist style CSP hash must match');
  assert.ok(distCsp.includes(`script-src 'sha256-${sha256(distScript)}'`), 'dist script CSP hash must match');

  const protoHtml = readFileSync(new URL('../prototypes/rhythm/index.html', import.meta.url), 'utf8');
  const protoCsp = /<meta http-equiv="Content-Security-Policy" content="([^"]+)">/.exec(protoHtml)?.[1] ?? '';
  const protoStyle = /<style>([\s\S]*?)<\/style>/.exec(protoHtml)?.[1] ?? '';
  const protoScript = /<script>([\s\S]*?)<\/script>/.exec(protoHtml)?.[1] ?? '';
  assert.ok(protoCsp.includes(`style-src 'sha256-${sha256(protoStyle)}'`), 'prototype style CSP hash must match');
  assert.ok(protoCsp.includes(`script-src 'sha256-${sha256(protoScript)}'`), 'prototype script CSP hash must match');
  assert.ok(!protoHtml.includes('onsubmit='), 'prototype must not use inline onsubmit handler');
  assert.ok(protoHtml.includes('The Gaegu Project Authors'), 'prototype must embed Gaegu OFL notice');
  assert.ok(Buffer.byteLength(protoScript) < 250000, `prototype script (${Buffer.byteLength(protoScript)} bytes) must not bundle glyph-data.json`);
}

// 2. CanvasRenderer.completeAll(), scene/plan draft safety, validateScene, reconcileSteps (High #6-#10)
const win = new Window({ url: 'https://localhost/' });
win.document.write(readFileSync(new URL('../src/index.html', import.meta.url), 'utf8').replace('<script>/*__SCRIPT__*/</script>', ''));
Object.assign(globalThis, {
  window: win, document: win.document, location: win.location, history: win.history, sessionStorage: win.sessionStorage,
  innerWidth: 1200, devicePixelRatio: 1, matchMedia: () => ({ matches: true }),
  requestAnimationFrame: () => 1, cancelAnimationFrame: () => {},
  confirm: () => { throw Error('앱 확인창을 사용해야 합니다.'); },
});
const ctx = new Proxy({
  createImageData: (width, height) => ({ data: new Uint8ClampedArray(width * height * 4), width, height }),
  measureText: value => ({ width: value.length * 12 }), createPattern: () => null,
  createLinearGradient: () => ({ addColorStop() {} }), createRadialGradient: () => ({ addColorStop() {} }),
}, { get: (target, key) => key in target ? target[key] : () => {}, set: (target, key, value) => (target[key] = value, true) });
win.HTMLCanvasElement.prototype.getContext = () => ctx;
Object.defineProperty(win.document.querySelector('#stage'), 'clientWidth', { value: 800 });

const { CanvasRenderer } = await import('../src/render-canvas.js');
const { createScene, createSceneV2, defaultSteps, reconcileSteps, validateScene } = await import('../src/scene-model.js');
const { buildDocumentScene } = await import('../src/scene.js');
const { buildStepPlans } = await import('../src/plan.js');

{
  const scene = createSceneV2('text-explanation');
  scene.question = '질문';
  const built = buildDocumentScene(scene, false);
  const host = document.createElement('div');
  const renderer = new CanvasRenderer(host, built, { style: 'marker', ink: { main: '#1d2a24', accent: '#a85400', dim: '#56655d' } }, 800);
  renderer.completeAll();
  const glyphCount = built.items.filter(item => item.type === 'glyph').length;
  assert.ok(glyphCount > 0);
  assert.equal(renderer.completedGlyphs.size, glyphCount);
  assert.equal(renderer.glyphCanvas.style.display, 'none');
}

{
  const diagram = createSceneV2('diagram');
  diagram.content = { kind: 'line', items: [
    { id: 'b1', label: '느리게', ink: 'main', tempo: 96.5 },
    { id: 'b2', label: '빠르게', ink: 'accent', tempo: 120 },
  ] };
  diagram.steps = defaultSteps(diagram);
  assert.equal(validateScene(diagram).valid, false, 'fractional diagram tempo must fail schema validation');

  for (const mutate of [
    doc => { doc.content = null; doc.steps = [{ id: 's1', label: '듣기', groupIds: [], advance: 'manual', holdMs: 0, cue: { type: 'listen', items: ['b1'] } }]; },
    doc => { doc.content = { kind: 'sequence', items: [null, null], phrases: { A: 'tune-a' } }; },
  ]) {
    const broken = createSceneV2('diagram');
    mutate(broken);
    assert.equal(validateScene(broken).valid, false);
  }
  const brokenNotation = createSceneV2('note-selection');
  brokenNotation.templateVersion = 3;
  brokenNotation.content.columns = [null];
  brokenNotation.content.intervals = [{ id: 'i1', from: 'a', to: 'b' }];
  assert.equal(validateScene(brokenNotation).valid, false);
}

{
  const emptyLine = createSceneV2('diagram');
  emptyLine.content = { kind: 'line', items: [] };
  emptyLine.steps = defaultSteps(emptyLine);
  const lineBuilt = buildDocumentScene(emptyLine, false);
  assert.doesNotThrow(() => buildStepPlans(lineBuilt, emptyLine.steps, 'normal'));

  const partialDyad = createSceneV2('note-selection');
  partialDyad.templateVersion = 3;
  partialDyad.content.columns = [{ id: 'c1', kind: 'dyad', notes: [{ id: 'n1', pitch: 'C4' }, { id: 'n2', pitch: '' }], labelMode: 'none', highlightNoteIds: [], showName: true }];
  partialDyad.steps = [{ id: 's1', label: '단계', groupIds: ['staff', 'clef', 'note/n1'], advance: 'manual', holdMs: 0 }];
  assert.doesNotThrow(() => buildDocumentScene(partialDyad, false));

  const negOctave = createSceneV2('note-selection');
  negOctave.content.columns[0].notes[0].pitch = 'C-1';
  negOctave.steps = defaultSteps(negOctave);
  assert.doesNotThrow(() => buildDocumentScene(negOctave, false));
}

{
  // splitSignature places key-signature/1..n in step 0
  const sig = createSceneV2('note-selection');
  sig.templateVersion = 3;
  sig.content.key = { tonic: 'D', mode: 'major' };
  sig.steps = defaultSteps(sig);
  sig.content.splitSignature = true;
  sig.steps = reconcileSteps(sig);
  assert.ok(sig.steps[0].groupIds.includes('key-signature/1'));
  assert.ok(sig.steps[0].groupIds.includes('key-signature/2'));
  assert.equal(validateScene(sig).valid, true);

  // 12-step limit is preserved when question/caption are added
  const twelveDiag = createSceneV2('diagram');
  twelveDiag.content.items = Array.from({ length: 6 }, (_, i) => ({ id: `b${i}`, label: `L${i}`, sub: '', ink: 'main' }));
  twelveDiag.content.phrases = { L0: 'tune-a' };
  twelveDiag.steps = [
    ...twelveDiag.content.items.map((item, i) => ({ id: `d${i}`, label: `항목 ${i}`, groupIds: [`box/${item.id}`, `box-label/${item.id}`, ...(i > 0 ? [`arrow/${item.id}`] : [])], advance: 'manual', holdMs: 0 })),
    ...Array.from({ length: 6 }, (_, i) => ({ id: `l${i}`, label: `듣기 ${i}`, groupIds: [], advance: 'manual', holdMs: 0, cue: { type: 'listen', items: ['b0'] } })),
  ];
  twelveDiag.question = '질문';
  twelveDiag.caption = '정리';
  twelveDiag.steps = reconcileSteps(twelveDiag);
  assert.equal(twelveDiag.steps.length, 12);
  assert.equal(validateScene(twelveDiag).valid, true);

  // Adding a note to a column targeted by an earlier cue respects cue step upper bound
  const cued = createSceneV2('note-selection');
  cued.content.columns = [
    { id: 'c1', kind: 'chord', notes: ['C4', 'E4', 'G4'].map((pitch, i) => ({ id: `n${i}`, pitch })), labelMode: 'none', highlightNoteIds: [] },
    { id: 'c2', kind: 'note', notes: [{ id: 'm1', pitch: 'D4' }], labelMode: 'none', highlightNoteIds: [] },
  ];
  cued.steps = [
    { id: 's0', label: '오선', groupIds: ['staff', 'clef'], advance: 'manual', holdMs: 0 },
    { id: 's1', label: '화음', groupIds: ['note/n0', 'note/n1', 'note/n2'], advance: 'manual', holdMs: 0, cue: { type: 'listen', targets: [{ columnId: 'c1' }] } },
    { id: 's2', label: '다음 음', groupIds: ['note/m1'], advance: 'manual', holdMs: 0 },
  ];
  cued.content.columns[0].notes.push({ id: 'n3', pitch: 'B4' });
  cued.steps = reconcileSteps(cued);
  assert.equal(validateScene(cued).valid, true);
  assert.ok(cued.steps.findIndex(s => s.groupIds.includes('note/n3')) <= 1);
}

// 3. Rhythm engraving fixes (High #16)
const { buildRhythmPrototypeScene, rhythmSymbol } = await import('../src/rhythm/prototype-render.js');
{
  const content = {
    staff: 'line', meter: { beats: 4, unit: 4 }, tempo: 80,
    measures: [{ id: 'm1', events: [
      { id: 's1', kind: 'note', value: 's' },
      { id: 's2', kind: 'note', value: 's' },
      { id: 'e3', kind: 'note', value: 'e' },
      { id: 'q4', kind: 'note', value: 'q' },
      { id: 'q5', kind: 'note', value: 'q' },
      { id: 'q6', kind: 'note', value: 'q' },
    ] }],
    show: { counts: false, strength: false, names: false },
  };
  const scene = buildRhythmPrototypeScene(content, { portrait: false });
  const beams = scene.items.filter(item => item.role === 'beam');
  assert.equal(beams.length, 2, 'one primary beam and one secondary beam between the two 16th notes');
  const secondary = beams[1].strokes[0].pts;
  const e3x = scene.positions.e3.x;
  assert.ok(secondary.at(-1)[0] < e3x, 'secondary 16th beam must not extend across the adjacent 8th note');

  const downFlag = rhythmSymbol({ kind: 'note', value: 'e' }, 100, 100, 20, { stem: 'down' });
  const stem = downFlag.find(s => s.role === 'stem');
  const flag = downFlag.find(s => s.role === 'flag');
  const stemX = stem.points[0][0];
  assert.ok(flag.points.slice(1).every(([px]) => px > stemX), 'downward-stem flag must point right');
}

// 4. Interval card sweep across all 15 major keys (High #15)
const { generateCard, materializeCard, MAJOR_KEY_OPTIONS, getCardParamOptions } = await import('../src/cards/index.js');
{
  let checked = 0;
  for (const key of MAJOR_KEY_OPTIONS) {
    for (let degree = 2; degree <= 8; degree++) {
      for (const presentation of ['sequential', 'simultaneous']) {
        const defaultResult = materializeCard(generateCard('interval', { key: key.value, degree, presentation }), {
          idPrefix: 'iv', now: '2026-11-21T00:00:00.000Z', renderSeed: 1,
        });
        assert.equal(defaultResult.scenes.length, 1);
        const options = getCardParamOptions('interval', 'fromPitch', { key: key.value, degree, presentation });
        assert.ok(options.length > 0, `${key.value} ${degree} ${presentation} must have valid options`);
        for (const opt of options) {
          materializeCard(generateCard('interval', { key: key.value, fromPitch: opt.value, degree, presentation }), {
            idPrefix: 'iv', now: '2026-11-21T00:00:00.000Z', renderSeed: 1,
          });
          checked++;
        }
      }
    }
  }
  assert.ok(checked > 500);
}

// 5. Scene search fields (High #11)
const { searchScenes } = await import('../src/ui/scene-list.js');
{
  const v2 = createSceneV2('chord-stack');
  v2.content.columns[0].teacherMemo = '특별한 교사 메모';
  v2.content.columns[0].legacyName = '옛화음이름';
  v2.content.columns[0].legacyRoman = 'IV6';
  const v1 = createScene('note-selection');
  v1.content.notes[0].pitch = 'F#5';
  assert.equal(searchScenes([v2], '특별한 교사 메모').length, 1);
  assert.equal(searchScenes([v2], '옛화음이름').length, 1);
  assert.equal(searchScenes([v2], 'IV6').length, 1);
  assert.equal(searchScenes([v1], 'F#5').length, 1);
}

// 6. Editor fieldElement & editStep fixes (High #12 & #13)
const { openSceneEditor } = await import('../src/scene-editor.js');
{
  const scene = createSceneV2('note-selection');
  scene.templateVersion = 3;
  scene.caption = '정리';
  scene.content.columns = [
    { id: 'c1', kind: 'note', notes: [{ id: 'n1', pitch: 'C4' }], labelMode: 'none', highlightNoteIds: [] },
    { id: 'c2', kind: 'note', notes: [{ id: 'n2', pitch: 'E4' }], labelMode: 'none', highlightNoteIds: [] },
  ];
  scene.content.intervals = [
    { id: 'i1', from: 'n1', to: 'n2' },
    { id: 'i2', from: 'n2', to: 'n2' },
  ];
  scene.steps = defaultSteps(scene);
  const editor = openSceneEditor({
    scene,
    getLayoutFeedback: () => ({ errors: [{ field: 'content.columns', message: '열 배치 테스트' }] }),
  });
  const dialog = document.querySelector('.scene-editor');
  dialog.querySelector('[data-action="save"]').click();
  await new Promise(r => setTimeout(r, 0));
  const errorsText = dialog.querySelector('.ed-errors').textContent;
  assert.match(errorsText, /오선의 열 · 열 배치 테스트/);
  assert.doesNotMatch(errorsText, /조 · 열 배치 테스트/);
  assert.equal(dialog.querySelector('#ed-key').getAttribute('aria-invalid'), null);
  assert.equal(dialog.querySelector('[data-path="content.intervals.0.from"]').getAttribute('aria-invalid'), null);
  assert.equal(dialog.querySelector('[data-path="content.intervals.1.from"]').getAttribute('aria-invalid'), 'true');

  // Step reordering must work even when another step has an empty label
  const step0Input = dialog.querySelector('[data-step-label]');
  step0Input.value = '';
  step0Input.dispatchEvent(new win.Event('input', { bubbles: true }));
  const step2Id = editor.getSnapshot().steps[2].id;
  const step3Id = editor.getSnapshot().steps[3].id;
  dialog.querySelector(`[data-action="step-down"][data-id="${step2Id}"]`).click();
  assert.equal(editor.getSnapshot().steps[2].id, step3Id);
  dialog.querySelector('[data-action="close"]').click();
  dialog.querySelector('[data-action="discard"]').click();
  await new Promise(r => setTimeout(r, 0));
}

// 7. makeButton focus preservation & detached error propagation (High #14)
const { openDialog, makeButton } = await import('../src/ui/dialog.js');
{
  const view = openDialog('테스트 창');
  const syncBtn = makeButton('동기 버튼', () => {});
  let asyncFail = true;
  const asyncBtn = makeButton('비동기 버튼', async () => {
    if (asyncFail) throw Error('실패 안내');
  });
  view.content.append(syncBtn, asyncBtn);
  syncBtn.focus();
  syncBtn.click();
  await new Promise(r => setTimeout(r, 0));
  assert.equal(document.activeElement, syncBtn, 'synchronous button click must retain focus');
  asyncBtn.click();
  await new Promise(r => setTimeout(r, 0));
  assert.equal(view.error.textContent, '실패 안내');
  asyncFail = false;
  asyncBtn.click();
  await new Promise(r => setTimeout(r, 0));
  assert.equal(view.error.textContent, '', 'previous dialog error must clear on retry');
  view.close();

  const detached = openDialog('닫힌 뒤 오류 테스트');
  let surfaced = null;
  const onWinError = event => { event.preventDefault?.(); surfaced = event.error?.message || event.message; };
  const onUnhandled = err => { surfaced = err?.message || String(err); };
  win.addEventListener('error', onWinError);
  process.on('unhandledRejection', onUnhandled);
  try {
    const closeAndFail = makeButton('닫고 실패', async () => {
      detached.close();
      throw Error('닫힌 뒤 예외');
    });
    detached.content.append(closeAndFail);
    closeAndFail.click();
    await new Promise(r => setTimeout(r, 20));
    assert.equal(detached.error.textContent, '', 'detached dialog error element must not absorb post-close errors');
    assert.equal(surfaced, '닫힌 뒤 예외', 'post-close error must surface rather than be swallowed');
  } finally {
    win.removeEventListener('error', onWinError);
    process.off('unhandledRejection', onUnhandled);
  }
}

// 8. share-link null scene guard & topic-picker without crypto.randomUUID (High #2 & #3)
const { makeShareLink } = await import('../src/share-link.js');
const { createLesson } = await import('../src/lesson-model.js');
{
  const lesson = createLesson({ title: '수업', sceneIds: ['s1'] });
  assert.throws(() => makeShareLink({ baseUrl: 'https://example.test/', lesson, scenes: [null] }), /확인해 주세요/);
}

const { openTopicPicker } = await import('../src/ui/topic-picker.js');
{
  const originalDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
  Object.defineProperty(globalThis, 'crypto', { value: {}, configurable: true });
  try {
    let generated = null;
    const view = openTopicPicker({
      onScene: doc => { generated = doc; },
      getLayoutFeedback: () => ({ errors: [], warnings: [] }),
    });
    const makeBtn = [...view.actions.querySelectorAll('button')].find(b => b.textContent.trim() === '장면 만들기');
    makeBtn.click();
    await new Promise(r => setTimeout(r, 20));
    assert.ok(generated?.id?.startsWith('local-'), 'topic picker must succeed even without crypto.randomUUID');
    if (view.dialog.isConnected) view.close();
  } finally {
    if (originalDescriptor) Object.defineProperty(globalThis, 'crypto', originalDescriptor);
  }
}

// 9. App integration: draft discard does not duplicate, shareCurrent does not duplicate UI,
//    fullscreen preview blocks hashchange, closing share clears hash (High #3, #4, #5)
await import('../src/app.js');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const waitFor = async (predicate, label) => {
  for (let i = 0; i < 300; i++) {
    const val = await predicate();
    if (val) return val;
    await delay(10);
  }
  throw Error(label);
};

await waitFor(() => document.querySelector('#sceneTitle').textContent === '화음이란 무엇일까요?', '초기 장면 열기');
const { openSceneStorage } = await import('../src/scene-storage.js');
const store = await openSceneStorage();

// Create one user scene
document.querySelector('#newScene').click();
await waitFor(() => document.querySelector('dialog.scene-editor[open]'), '새 장면 편집기');
const ed = document.querySelector('dialog.scene-editor');
ed.querySelector('#ed-title').value = '회귀 테스트 장면';
ed.querySelector('#ed-title').dispatchEvent(new win.Event('input', { bubbles: true }));
ed.querySelector('[data-action="save"]').click();
await waitFor(() => !document.querySelector('dialog.scene-editor') && document.querySelector('#sceneTitle').textContent === '회귀 테스트 장면', '장면 저장');

const [stored] = await store.listScenes();
const formFields = ['title', 'tags', 'question', 'caption', 'templateId', 'templateVersion', 'content', 'steps'];
await store.saveDraft({
  draftId: 'external-tab-draft',
  sceneId: stored.id,
  baseRevision: stored.revision,
  editorVersion: 2,
  updatedAt: new Date().toISOString(),
  formData: Object.fromEntries(formFields.map(k => [k, structuredClone(stored[k])])),
});

document.querySelector('#recoverDraft').click();
const recoverDlg = await waitFor(() => document.querySelector('dialog[aria-label="저장되지 않은 초안"] .draft-row'), '초안 복구 목록');
[...recoverDlg.querySelectorAll('button')].find(b => b.textContent.trim() === '이어서 편집').click();
const recEd = await waitFor(() => document.querySelector('dialog.scene-editor[open]'), '복구 초안 편집기');
recEd.querySelector('#ed-title').value = '잠시 수정 후 버리기';
recEd.querySelector('#ed-title').dispatchEvent(new win.Event('input', { bubbles: true }));
await waitFor(async () => (await store.listDrafts()).length === 2, '새 탭 초안 자동 저장');
recEd.querySelector('[data-action="close"]').click();
recEd.querySelector('[data-action="discard"]').click();
await waitFor(() => !document.querySelector('dialog.scene-editor'), '변경 버리고 닫기');
const remainingDrafts = await store.listDrafts();
assert.equal(remainingDrafts.length, 1, 'discarding a recovered draft must not duplicate it in IndexedDB');
assert.equal(remainingDrafts[0].draftId, 'external-tab-draft');

// Fullscreen preview must reject hashchange instead of opening shared overlay over editor session
document.querySelector('#editScene').click();
const draftPrompt = await waitFor(() => document.querySelector('dialog.wb-confirm[open]'), '남은 초안 안내창');
draftPrompt.querySelector('[data-confirm="cancel"]').click();
const editOpen = await waitFor(() => document.querySelector('dialog.scene-editor[open]'), '미리보기 시험 편집기');
editOpen.querySelector('[data-action="preview"]').click();
await waitFor(() => document.querySelector('#sceneTitle').textContent.startsWith('미리보기 ·'), '전체 화면 미리보기 진입');
const shareHash = new URL(makeShareLink({ baseUrl: 'https://classroom.example/', scene: stored })).hash;
const fireHash = hash => new Promise(resolve => {
  window.addEventListener('hashchange', resolve, { once: true });
  window.location.hash = hash;
});
await fireHash(shareHash);
await delay(20);
assert.ok(!document.querySelector('dialog[aria-label="공유 자료"]'), 'previewing in editor must block shared link takeover');
assert.match(document.querySelector('#errorText').textContent, /편집을 마친 뒤/);
document.querySelector('#dismissError').click();
document.querySelector('#returnPreview').click();
const returnedEd = await waitFor(() => document.querySelector('dialog.scene-editor[open]'), '편집기 복귀');
returnedEd.querySelector('[data-action="close"]').click();
await waitFor(() => !document.querySelector('dialog.scene-editor'), '편집기 닫기');

// Closing shared preview clears #mwb hash
const shareHash2 = new URL(makeShareLink({ baseUrl: 'https://classroom.example/', scene: { ...stored, title: '공유 해시 정리 시험' } })).hash;
await fireHash(shareHash2);
await waitFor(() => document.querySelector('dialog[aria-label="공유 자료"]'), '공유 자료 창 열림');
document.querySelector('#returnPreview').click();
await waitFor(() => !document.querySelector('dialog[aria-label="공유 자료"]'), '공유 미리보기 종료');
assert.equal(window.location.hash, '', 'closing shared preview must clear the #mwb hash');

// shareCurrent must replace previous UI/errors cleanly in lesson mode
document.querySelector('#openLessons').click();
const lessonDlg = await waitFor(() => document.querySelector('dialog[aria-label="수업 열기·관리"] .lesson-grid li'), '수업 관리 열기');
[...lessonDlg.querySelectorAll('button')].find(b => b.textContent.trim() === '수업 열기').click();
await waitFor(() => document.querySelector('#sceneTitle').textContent.includes(' · 1단계'), '기본 수업 열기');
document.querySelector('#shareScene').click();
const shareDlg = await waitFor(() => document.querySelector('dialog[aria-label="장면·수업 링크 공유"]'), '수업 링크 공유 창');
[...shareDlg.querySelectorAll('button')].find(b => b.textContent.trim() === '현재 장면 링크').click();
await waitFor(() => shareDlg.querySelectorAll('textarea.copy-data').length === 1, '첫 링크 표시');
[...shareDlg.querySelectorAll('button')].find(b => b.textContent.trim() === '수업 링크').click();
await waitFor(() => shareDlg.querySelector('.dialog-error').textContent.includes('초과'), '긴 수업 크기 안내 표시');
assert.equal(shareDlg.querySelectorAll('textarea.copy-data').length, 0, '이전 링크 textarea는 비워져야 합니다.');
[...shareDlg.querySelectorAll('button')].find(b => b.textContent.trim() === '현재 장면 링크').click();
await waitFor(() => shareDlg.querySelectorAll('textarea.copy-data').length === 1, '장면 링크 재선택');
assert.equal(shareDlg.querySelector('.dialog-error').textContent, '', '재선택 시 이전 오류 문구는 비워져야 합니다.');
shareDlg.close();

// Short 2-scene user lesson: switching from scene link to lesson link keeps exactly 1 textarea
const { builtins } = await import('../src/builtins.js');
const shortLesson = await store.saveLesson({
  schemaVersion: 1, id: 'short-lesson', revision: 1, origin: 'user', title: '짧은 두 장면 수업',
  grade: '공통', sceneIds: [stored.id, builtins[0].id],
  createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
}, { builtinSceneIds: builtins.map(b => b.id) });
document.querySelector('#openLessons').click();
const lessonDlg2 = await waitFor(() => [...document.querySelectorAll('dialog[aria-label="수업 열기·관리"] .lesson-grid li')].find(li => li.textContent.includes(shortLesson.title)), '새 수업 목록');
[...lessonDlg2.querySelectorAll('button')].find(b => b.textContent.trim() === '수업 열기').click();
await waitFor(() => document.querySelector('#sceneTitle').textContent === stored.title, '짧은 수업 첫 장면 열기');
document.querySelector('#shareScene').click();
const shareDlg2 = await waitFor(() => document.querySelector('dialog[aria-label="장면·수업 링크 공유"]'), '짧은 수업 공유 창');
[...shareDlg2.querySelectorAll('button')].find(b => b.textContent.trim() === '현재 장면 링크').click();
await waitFor(() => shareDlg2.querySelector('.share-result p')?.textContent === stored.title, '장면 링크 표시');
[...shareDlg2.querySelectorAll('button')].find(b => b.textContent.trim() === '수업 링크').click();
await waitFor(() => shareDlg2.querySelector('.share-result p')?.textContent === shortLesson.title, '수업 링크 전환');
assert.equal(shareDlg2.querySelectorAll('textarea.copy-data').length, 1, 'shareCurrent must replace previous textarea instead of appending');
shareDlg2.close();

store.close();
console.log('리뷰 Critical/High 수정 회귀 시험 통과');
