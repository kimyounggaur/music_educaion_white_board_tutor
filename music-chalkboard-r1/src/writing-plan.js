// '판서' 속도의 시간표. 글자마다 같은 시간을 주지 않고 획마다 시간을 준다.
// 구간의 종류(enter·hop·draw·text·leave)와 쓰는 순서는 다른 속도와 같다. 그래서 음표 소리의 시각,
// 이어 쓰기, 화면을 돌린 뒤 쓰던 자리 찾기는 plan.js의 같은 코드가 그대로 맡는다.
// 길이는 칠판 논리 단위(가로판 1000×620), 시간은 초다.
import { clamp } from "./util.js";

/** 사람 속도의 박자(초기값). 실제 시간은 rate로 나눈다. 강사의 판서 영상으로 맞출 때 여기만 고친다. */
export const WRITING = Object.freeze({
  rate: 2.5, // 사람 속도의 몇 배로 쓰나
  strokeBase: 0.07, strokeGain: 0.016, strokePower: 0.55, // 획 하나: 길어져도 시간은 조금만 는다
  hopBase: 0.045, hopGain: 0.01, hopPower: 0.6, // 분필을 들고 다음 획으로 옮기는 시간
  gapGlyph: 0.05, gapWord: 0.2, gapLine: 0.32, // 글자·낱말·줄 사이에서 더 쉬는 시간
  farHop: 400, farRate: 0.3, // 이보다 멀리 옮길 때는 rate^farRate로만 나눈다(팔이 휙 날아가지 않게)
  edgeSpeed: 0.25, // 획의 처음과 끝에서의 속도(가운데 = 1)
  curveFloor: 1 / 40, // 이보다 완만한 굽이는 직선으로 본다
});

const first = (stroke) => stroke.pts[0];
const last = (stroke) => stroke.pts[stroke.pts.length - 1];
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const minJerk = (f) => f * f * f * (10 - 15 * f + 6 * f * f);

/** 글자 획 하나를 긋는 시간 */
export function strokeSeconds(length) {
  return (WRITING.strokeBase + WRITING.strokeGain * Math.pow(Math.max(length, 0), WRITING.strokePower)) / WRITING.rate;
}

/** 분필을 들고 옮기는 시간. rest는 글자·낱말·줄 사이의 숨 */
export function hopSeconds(distance, rest = 0) {
  const base = WRITING.hopBase + WRITING.hopGain * Math.pow(distance, WRITING.hopPower);
  const far = clamp(distance / WRITING.farHop, 0, 1);
  return base / Math.pow(WRITING.rate, 1 - (1 - WRITING.farRate) * far) + rest / WRITING.rate;
}

/**
 * 획 안에서의 속도 변화: 굽은 곳에서 느려지고(속도 ∝ 곡률^(-1/3)) 처음과 끝에서 느리다.
 * 점마다의 누적 시간(0~1)을 돌려준다. 점이 둘뿐이거나 아주 짧은 획은 null(고른 속도).
 */
export function strokeWarp(stroke) {
  const { pts, cum, len } = stroke;
  const n = pts.length;
  if (n < 3 || len < 1) return null;
  const curve = new Float64Array(n);
  let before = Math.atan2(pts[1][1] - pts[0][1], pts[1][0] - pts[0][0]);
  for (let i = 1; i < n - 1; i++) {
    const after = Math.atan2(pts[i + 1][1] - pts[i][1], pts[i + 1][0] - pts[i][0]);
    let turn = after - before;
    if (turn > Math.PI) turn -= 2 * Math.PI;
    if (turn < -Math.PI) turn += 2 * Math.PI;
    curve[i] = Math.abs(turn) / ((cum[i + 1] - cum[i - 1]) / 2 || 1);
    before = after;
  }
  // 점 간격의 잔떨림을 지우려고 앞뒤 세 점씩 평균한 곡률로 속도를 정한다
  const speed = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let sum = 0;
    let count = 0;
    for (let k = Math.max(0, i - 3); k <= Math.min(n - 1, i + 3); k++) {
      sum += curve[k];
      count++;
    }
    const envelope = WRITING.edgeSpeed + (1 - WRITING.edgeSpeed) * Math.pow(Math.sin(Math.PI * clamp(cum[i] / len, 0, 1)), 0.7);
    speed[i] = envelope * Math.cbrt(WRITING.curveFloor / (sum / count + WRITING.curveFloor));
  }
  const time = new Float64Array(n);
  for (let i = 1; i < n; i++) time[i] = time[i - 1] + (2 * (cum[i] - cum[i - 1])) / (speed[i - 1] + speed[i]);
  const total = time[n - 1];
  for (let i = 0; i < n; i++) time[i] /= total;
  return time;
}

/** 획에 쓴 시간의 비율(0~1) → 그어진 길이의 비율(0~1) */
export function warpProgress(seg, ratio) {
  const { warp, penStroke } = seg;
  let lo = 0;
  let hi = warp.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (warp[mid] <= ratio) lo = mid;
    else hi = mid;
  }
  const inside = clamp((ratio - warp[lo]) / (warp[hi] - warp[lo] || 1), 0, 1);
  return (penStroke.cum[lo] + (penStroke.cum[hi] - penStroke.cum[lo]) * inside) / penStroke.len;
}

/** 분필을 들고 옮기는 구간에서 분필 끝의 자리와 들린 높이(0~1) */
export function reachAt(seg, ratio) {
  const [fx, fy] = seg.from;
  const [tx, ty] = seg.to;
  const distance = Math.hypot(tx - fx, ty - fy);
  let moved;
  let lift;
  if (seg.type === "enter") {
    moved = 1 - Math.pow(1 - ratio, 3); // 팔이 뻗어 들어와 닿기 직전에 느려진다
    lift = 1 - Math.pow(ratio, 3);
  } else if (seg.type === "leave") {
    moved = ratio * ratio * ratio;
    lift = 1 - Math.pow(1 - ratio, 3);
  } else {
    moved = minJerk(ratio);
    lift = clamp(0.2 + distance / 130, 0.2, 1) * Math.pow(Math.sin(Math.PI * ratio), 0.85);
  }
  const m = distance || 1;
  return { x: fx + (tx - fx) * moved, y: fy + (ty - fy) * moved, dx: (tx - fx) / m, dy: (ty - fy) / m, down: false, lift };
}

/** 항목 순서대로 획을 하나씩 긋는 시간표. durationOf는 오선·음표처럼 역할마다 시간이 정해진 항목의 시간 */
export function writingSegments(scene, sp, durationOf) {
  const segs = [];
  // 팔은 쓸 자리 아래쪽 판 밖에서 올라오고, 다 쓰면 다시 내려간다
  const below = ([x, y]) => [x + 0.45 * (scene.H + 60 - y), scene.H + 60];
  let t = 0;
  let pen = null;
  let penInk = null;
  let previous = null; // 바로 앞에 쓴 항목

  const add = (seg) => {
    seg.t0 = t;
    t += seg.dur;
    seg.t1 = t;
    segs.push(seg);
  };
  const move = (type, from, to, ink, dur) => {
    add({ type, from: from.slice(), to: to.slice(), dur, ink });
    pen = to.slice();
  };
  const restBefore = (item) => {
    if (!previous || previous === item) return 0;
    const sameLine = previous.type === "glyph" && item.type === "glyph"
      && previous.groupId === item.groupId && previous.textRunId === item.textRunId;
    if (!sameLine) return WRITING.gapLine;
    return previous.spaceAfter ? WRITING.gapWord : WRITING.gapGlyph;
  };
  const draw = (item, indexes, penIndex, dur) => {
    const stroke = item.strokes[indexes[penIndex]];
    const start = first(stroke);
    if (!pen) move("enter", below(start), start, item.ink, sp.enter);
    else if (dist(pen, start) > 0.5) move("hop", pen, start, item.ink, hopSeconds(dist(pen, start), restBefore(item)));
    add({
      type: "draw", item, parts: indexes.map((si) => ({ item, si })), pen: penIndex, dur,
      ink: item.ink, penStroke: stroke, warp: strokeWarp(stroke),
    });
    pen = last(stroke).slice();
    penInk = item.ink;
    previous = item;
  };

  for (const item of scene.items) {
    if (item.type === "text") {
      // 획 자료가 없는 글자는 손 없이 글자 자체를 드러낸다(다른 속도와 같다)
      add({ type: "text", item, parts: [{ item, si: 0 }], dur: item.textDuration ?? 0.3, ink: item.ink, noHand: true, at: pen?.slice() ?? below([item.x, item.baseY]) });
      previous = null;
    } else if (!item.strokes?.length) {
      continue;
    } else if (item.type === "glyph") {
      item.strokes.forEach((stroke, si) => draw(item, [si], 0, strokeSeconds(stroke.len)));
    } else if (item.parallel || item.strokes.length === 1) {
      draw(item, item.strokes.map((_, si) => si), item.pen ?? 0, durationOf(item));
    } else {
      // 올림표처럼 획이 여럿인 기호: 다른 속도는 한꺼번에 드러내지만 여기서는 차례로 긋는다
      item.strokes.forEach((stroke, si) => draw(item, [si], 0, strokeSeconds(stroke.len)));
    }
  }
  if (pen && scene.items[scene.items.length - 1].type !== "text") move("leave", pen, below(pen), penInk, sp.leave);
  return { segs, total: t };
}
