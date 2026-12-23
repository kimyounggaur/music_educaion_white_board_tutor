// 판서할 때 손목과 팔의 자세. 분필 끝의 길을 셋으로 나눠 맡긴다.
//   획(빠른 움직임)은 손목이 꺾여 받고, 줄을 따라가는 흐름은 팔이 받고, 멀어지면 몸이 한 걸음 따라간다.
// 시간표만 보고 계산하므로 같은 시각이면 언제나 같은 자세다. 이전 프레임을 기억하지 않아서
// 화면을 돌리거나 멈췄다 이어 쓰거나 기기가 느려도 자세가 달라지지 않는다.
// 길이는 칠판 논리 단위, 각도는 라디안(화면에서 시계 방향이 +), 시간은 초다.
import { clamp, lerp } from "./util.js";
import { penAt } from "./plan.js";
import { ARM_REST, HAND_H, HAND_REST, TIP, WRIST, handHeightFor } from "./hand-art.js";

const HAND_LENGTH = Math.hypot(WRIST.x - TIP.x, WRIST.y - TIP.y); // 분필 끝 → 손목(그림 단위)

export const ARM = Object.freeze({
  step: 1 / 60, // 팔의 길을 미리 재어 두는 간격
  flow: 0.17, // 이보다 빠른 움직임은 손목이, 느린 움직임은 팔이 맡는다
  body: 0.22, // 몸이 한 걸음 옮기는 빠르기
  reach: 0.5, // 팔이 몸에서 이만큼(손 길이의 배수) 벗어나면 몸이 따라간다
  ahead: 0.45, // 몸은 이만큼 뒤에 손이 있을 자리로 간다(미리 움직인다)
  elbow: 2.5, // 손목에서 팔꿈치 쪽 받침점까지(손 길이의 배수)
  swing: 0.75, // 받침점에서 벗어날 수 있는 거리의 한계(손 길이의 배수). 팔은 약 17°까지 돈다
  flex: 0.3, // 손목이 꺾여 받는 거리의 한계(손 길이의 배수). 손목은 약 17°까지 꺾인다
  follow: 0.6, // 팔이 돌 때 손이 따라 도는 비율
});

/** 종 모양 가중치로 앞뒤를 고르게 섞는다. 앞뒤를 같이 보므로 늦게 따라오지 않는다. */
function smooth(values, sigma) {
  const radius = Math.max(1, Math.ceil(sigma * 3));
  const weights = Array.from({ length: radius + 1 }, (_, k) => Math.exp(-(k * k) / (2 * sigma * sigma)));
  const sum = weights.reduce((total, w, k) => total + (k ? 2 * w : w), 0);
  const n = values.length;
  const out = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let v = values[i] * weights[0];
    for (let k = 1; k <= radius; k++) v += weights[k] * (values[Math.max(0, i - k)] + values[Math.min(n - 1, i + k)]);
    out[i] = v / sum;
  }
  return out;
}

/** 한 단계의 시간표에서 팔(flow)과 몸(body)이 지나갈 길을 미리 구한다 */
export function armTrack(plan) {
  const { W, H } = plan.board;
  const hand = (handHeightFor(W, H) * HAND_LENGTH) / HAND_H;
  const n = Math.max(2, Math.ceil(plan.total / ARM.step) + 1);
  const x = new Float64Array(n);
  const y = new Float64Array(n);
  let cursor = 0;
  for (let i = 0; i < n; i++) {
    const t = Math.min(i * ARM.step, plan.total);
    while (cursor < plan.segs.length - 1 && plan.segs[cursor].t1 <= t) cursor++;
    const pen = penAt(plan, plan.segs[cursor], t);
    x[i] = pen.x;
    y[i] = pen.y;
  }
  const flowX = smooth(x, ARM.flow / ARM.step);
  const flowY = smooth(y, ARM.flow / ARM.step);
  // 몸이 서는 자리: 팔이 닿는 동안 머물다가 벗어나면 손이 갈 쪽으로 옮긴다
  const ahead = Math.round(ARM.ahead / ARM.step);
  const standX = new Float64Array(n);
  const standY = new Float64Array(n);
  let stand = [flowX[Math.min(ahead, n - 1)], flowY[Math.min(ahead, n - 1)]];
  for (let i = 0; i < n; i++) {
    if (Math.hypot(flowX[i] - stand[0], flowY[i] - stand[1]) > ARM.reach * hand) {
      const next = Math.min(i + ahead, n - 1);
      stand = [flowX[next], flowY[next]];
    }
    standX[i] = stand[0];
    standY[i] = stand[1];
  }
  return {
    n, hand, flowX, flowY,
    bodyX: smooth(standX, ARM.body / ARM.step),
    bodyY: smooth(standY, ARM.body / ARM.step),
  };
}

/** 한계에 가까울수록 천천히 다가간다(뚝 멈추지 않게) */
const soft = (x, y, limit) => limit / Math.hypot(limit, x, y);

/** 분필 끝(pen)이 있는 시각 t의 자세: hand·arm은 쉬는 자세에서 돈 각, wrist는 손목 자리 */
export function armPose(track, pen, t) {
  const at = clamp(t / ARM.step, 0, track.n - 1);
  const i = Math.min(Math.floor(at), track.n - 2);
  const f = at - i;
  const flowX = lerp(track.flowX[i], track.flowX[i + 1], f);
  const flowY = lerp(track.flowY[i], track.flowY[i + 1], f);
  const size = track.hand;

  // 팔: 몸에서 벗어난 만큼 받침점을 두고 돈다
  let awayX = flowX - lerp(track.bodyX[i], track.bodyX[i + 1], f);
  let awayY = flowY - lerp(track.bodyY[i], track.bodyY[i + 1], f);
  const swing = soft(awayX, awayY, ARM.swing * size);
  awayX *= swing;
  awayY *= swing;
  const elbow = ARM.elbow * size;
  const arm = Math.atan2(elbow * Math.sin(ARM_REST) - awayY, elbow * Math.cos(ARM_REST) - awayX) - ARM_REST;

  // 손목: 팔이 지나는 자리와 분필 끝의 차이를 꺾여서 받는다. 한계를 넘는 만큼은 손목이 움직인다
  let fastX = pen.x - flowX;
  let fastY = pen.y - flowY;
  const flex = soft(fastX, fastY, ARM.flex * size);
  fastX *= flex;
  fastY *= flex;
  const base = HAND_REST + ARM.follow * arm;
  const angle = Math.atan2(size * Math.sin(base) - fastY, size * Math.cos(base) - fastX);
  return {
    x: pen.x, y: pen.y, lift: pen.lift,
    hand: angle - HAND_REST, arm,
    wrist: { x: pen.x + size * Math.cos(angle), y: pen.y + size * Math.sin(angle) },
  };
}
