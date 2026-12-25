// 분필 소리: 판에 닿는 "탁"과 긋는 동안의 "사각". 녹음 파일 없이 잡음을 걸러 만든다.
// 음표 소리와 따로 다룬다. 음표의 자리(최대 16개)를 빼앗지 않고, 음이 울리는 동안에는 작아진다.
import { clamp } from '../util.js';

export const CHALK = Object.freeze({
  level: 0.9, // 분필 소리 전체의 크기
  under: 0.35, // 음이 울리는 동안에는 이 비율로 줄인다
  rub: 0.3, fullSpeed: 110, // 긋는 소리: 분필 끝이 이 빠르기(사람 속도, 단위/초)일 때 가장 크다
  tap: 0.32, knock: 0.09, // 닿는 소리: 딱딱한 부분과 판이 울리는 부분
});

export class ChalkVoice {
  /** output은 음표와 함께 쓰는 최종 출력 */
  constructor(context, output) {
    this.context = context;
    const size = Math.ceil(context.sampleRate * 2);
    this.noise = context.createBuffer(1, size, context.sampleRate);
    const data = this.noise.getChannelData(0);
    let seed = 20261223;
    for (let i = 0; i < size; i++) {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      data[i] = seed / 2147483648 - 1;
    }
    this.out = this.gain(CHALK.level, output);
    this.rubGain = this.gain(0, this.out);
    this.chatter = this.gain(0.75, this.rubGain);
    // 1.1~6.5kHz만 남긴다. 그 위는 분필보다 '쉭' 하는 잡음으로 들린다
    const high = this.filter('highpass', 1100, 0.7, this.filter('lowpass', 6500, 0.7, this.chatter));
    this.band = this.filter('bandpass', 3100, 0.8, high);
    this.loop = null;
    this.loudness = 0;
    this.fading = new Set();
    this.duckUntil = 0;
  }

  gain(value, target) {
    const node = this.context.createGain();
    node.gain.value = value;
    node.connect(target);
    return node;
  }

  filter(type, frequency, Q, target) {
    const node = this.context.createBiquadFilter();
    node.type = type;
    node.frequency.value = frequency;
    node.Q.value = Q;
    node.connect(target);
    return node;
  }

  /** 긋는 동안 프레임마다 부른다. speed는 사람 속도로 환산한 분필 끝의 빠르기(단위/초) */
  rub(speed) {
    const safeSpeed = Number.isFinite(speed) ? speed : 0;
    const loudness = CHALK.rub * Math.sqrt(clamp(safeSpeed / CHALK.fullSpeed, 0, 1));
    if (!this.loop) {
      if (!loudness) return;
      this.startLoop();
    }
    if (loudness === this.loudness || (loudness && Math.abs(loudness - this.loudness) < 0.008)) return;
    this.loudness = loudness;
    this.rubGain.gain.setTargetAtTime(loudness, this.context.currentTime, 0.018);
  }

  startLoop() {
    const now = this.context.currentTime;
    for (const old of [...this.fading]) {
      for (const source of old.sources) { try { source.stop(now); } catch {} }
      old.dispose();
    }
    const noise = this.context.createBufferSource();
    noise.buffer = this.noise;
    noise.loop = true;
    noise.connect(this.band);
    // 분필이 판에 걸렸다 미끄러지는 떨림
    const wobble = this.context.createOscillator();
    wobble.frequency.value = 86;
    const depth = this.gain(0.25, this.chatter.gain);
    wobble.connect(depth);
    this.loop = { sources: [noise, wobble], depth };
    for (const source of this.loop.sources) source.start(now);
  }

  /** 분필이 판에 닿는 순간. strength는 0~1 */
  tap(strength = 1) {
    const safeStrength = Number.isFinite(strength) ? clamp(strength, 0, 1) : 1;
    const ctx = this.context, now = ctx.currentTime;
    const hit = this.gain(0, this.out);
    hit.gain.setValueAtTime(CHALK.tap * safeStrength, now);
    hit.gain.setTargetAtTime(0.0001, now, 0.007);
    const band = this.filter('bandpass', 1700, 1.2, hit);
    const click = ctx.createBufferSource();
    click.buffer = this.noise;
    click.connect(band);
    const body = this.gain(0, this.out);
    body.gain.setValueAtTime(CHALK.knock * safeStrength, now);
    body.gain.setTargetAtTime(0.0001, now, 0.012);
    const knock = ctx.createOscillator();
    knock.frequency.setValueAtTime(210, now);
    knock.frequency.setTargetAtTime(110, now, 0.02);
    knock.connect(body);
    click.start(now, (now * 0.37) % 1.8); // 잡음의 다른 자리를 써서 탁 소리가 매번 조금씩 다르다
    click.stop(now + 0.05);
    knock.start(now);
    knock.stop(now + 0.08);
    knock.addEventListener('ended', () => { for (const node of [click, band, hit, knock, body]) node.disconnect(); }, { once: true });
  }

  /** 음표가 울리는 동안 뒤로 물러난다 */
  duck(start, duration) {
    if (!Number.isFinite(start) || !Number.isFinite(duration) || duration <= 0) return;
    const volume = this.out.gain;
    const restoreAt = Math.max(this.duckUntil, start + duration);
    this.duckUntil = restoreAt;
    if (typeof volume.cancelAndHoldAtTime === 'function') volume.cancelAndHoldAtTime(start);
    else volume.cancelScheduledValues?.(start);
    volume.setTargetAtTime(CHALK.level * CHALK.under, start, 0.03);
    volume.setTargetAtTime(CHALK.level, restoreAt, 0.2);
  }

  /** 손을 멈추면 바로 조용해지고, 잡음을 만드는 일도 그친다 */
  hush() {
    if (!this.loop) return;
    const loop = this.loop, { sources, depth } = loop, now = this.context.currentTime;
    this.loop = null;
    this.loudness = 0;
    this.rubGain.gain.cancelAndHoldAtTime?.(now);
    this.rubGain.gain.setTargetAtTime(0, now, 0.02);
    let disposed = false;
    const entry = {
      sources,
      dispose: () => {
        if (disposed) return;
        disposed = true;
        this.fading.delete(entry);
        for (const node of [...sources, depth]) node.disconnect();
      },
    };
    this.fading.add(entry);
    sources[0].addEventListener('ended', entry.dispose, { once: true });
    for (const source of sources) source.stop(now + 0.15);
  }
}
