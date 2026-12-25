// 손 층: 펜 끝 좌표를 따라 움직이는 그림. 그림자는 따로 둔다. 매 프레임 transform만 바꾼다.
// 느리게·보통·빠르게는 손 그림 하나가 통째로 움직이고(update), 판서는 손과 소매가 손목에서 이어져 따로 돈다(place).
import { ARM_REST, HAND_H, HAND_W, SLEEVE_BOX, TIP, handHeightFor, handSvg, sleeveSvg } from "./hand-art.js";

let nextMaskId = 0;

export class HandLayer {
  constructor(stage) {
    this.stage = stage;
    this.shadow = document.createElement("div");
    this.shadow.className = "hand-shadow";
    this.shadow.setAttribute("aria-hidden", "true");
    this.root = document.createElement("div");
    this.root.className = "hand";
    this.root.setAttribute("aria-hidden", "true");
    this.sleeve = document.createElement("div");
    this.sleeve.className = "hand hand-sleeve";
    this.sleeve.setAttribute("aria-hidden", "true");
    stage.append(this.shadow, this.root, this.sleeve);
    this.mode = "hand";
    this.jointed = false;
    this.penKind = "chalk";
    this.visible = false;
    this.scale = 0.3;
    this.inkColor = "#f3efe3";
    this.maskId = `hand-sleeve-${++nextMaskId}`;
    this.root.style.visibility = "hidden";
    this.sleeve.style.visibility = "hidden";
    this.shadow.style.visibility = "hidden";
  }

  /** 펜 종류(chalk|marker), 보기 방식(hand|pen), 손목 관절(jointed)을 바꾼다 */
  configure({ penKind, mode, jointed = false }) {
    const updateArt = !this.svg || this.penKind !== penKind || this.jointed !== jointed;
    this.penKind = penKind;
    this.mode = mode;
    this.jointed = jointed;
    if (updateArt) {
      // 관절이 있으면 소매를 따로 그리므로 손만, 없으면 소매 끝이 옅어지는 한 덩어리 그림
      const art = jointed ? handSvg(penKind, false) : handSvg(penKind).replace(
        '<g class="body">',
        `<defs><linearGradient id="${this.maskId}-gradient" x1="0%" y1="0%" x2="35%" y2="100%">
          <stop offset="68%" stop-color="white"/><stop offset="98%" stop-color="black"/>
        </linearGradient><mask id="${this.maskId}" maskUnits="userSpaceOnUse" x="0" y="0" width="650" height="880">
          <rect width="650" height="880" fill="url(#${this.maskId}-gradient)"/>
        </mask></defs><g class="body" mask="url(#${this.maskId})">`,
      );
      this.root.innerHTML = `<div class="hand-inner">${art}</div>`;
      this.sleeve.innerHTML = jointed ? `<div class="hand-inner">${sleeveSvg(this.maskId + "-arm")}</div>` : "";
      this.inner = this.root.firstChild;
      this.svg = this.inner.firstChild;
      this._applied = null;
      this.setInk(this.inkColor);
    }
    this.root.classList.toggle("pen-only", mode === "pen");
    this.shadow.classList.toggle("pen-only", mode === "pen");
    if (updateArt && this.cssW) this.applySize();
    if (this.visible) {
      this.sleeve.style.visibility = this.jointed && this.mode !== "pen" ? "visible" : "hidden";
      this.shadow.style.visibility = this.mode === "pen" ? "hidden" : "visible";
    }
  }

  setInk(color) {
    if (color === this._applied) return;
    this._applied = color;
    this.inkColor = color;
    if (this.svg) this.svg.style.setProperty("--pen-ink", color);
  }

  /** 화면에 보이는 크기에 맞춰 손 크기를 정한다 */
  resize(stageCssW, stageCssH) {
    this.scale = handHeightFor(stageCssW, stageCssH) / HAND_H;
    this.cssW = stageCssW;
    this.cssH = stageCssH;
    this.applySize();
  }

  applySize() {
    if (!this.inner) return;
    const s = this.scale;
    this.inner.style.width = HAND_W * s + "px";
    this.inner.style.height = HAND_H * s + "px";
    this.inner.style.left = -TIP.x * s + "px";
    this.inner.style.top = -TIP.y * s + "px";
    this.svg.setAttribute("width", HAND_W * s);
    this.svg.setAttribute("height", HAND_H * s);
    if (this.jointed) {
      const arm = this.sleeve.firstChild;
      arm.style.left = SLEEVE_BOX.x * s + "px";
      arm.style.top = SLEEVE_BOX.y * s + "px";
      arm.firstChild.setAttribute("width", SLEEVE_BOX.w * s);
      arm.firstChild.setAttribute("height", SLEEVE_BOX.h * s);
    }
    // 그림자: 손 몸통 아래쪽에 부드럽게 퍼지는 얼룩(그림 좌표 60~580, 150~770 부근)
    const sh = this.shadow;
    sh.style.width = 520 * s + "px";
    sh.style.height = 620 * s + "px";
    sh.style.left = (60 - TIP.x) * s + "px";
    sh.style.top = (150 - TIP.y) * s + "px";
    sh.style.transformOrigin = `${(TIP.x - 60) * s}px ${(TIP.y - 150) * s}px`; // 손과 같은 점(분필 끝)을 두고 돈다
  }

  show(v) {
    if (this.visible === v) return;
    this.visible = v;
    const vis = v ? "visible" : "hidden";
    this.root.style.visibility = vis;
    this.sleeve.style.visibility = this.jointed && this.mode !== "pen" ? vis : "hidden";
    this.shadow.style.visibility = this.mode === "pen" ? "hidden" : vis;
  }

  /** 펜 끝을 (cssX, cssY)에 두고, 들림(0~1)과 기울기(도)를 반영한다 */
  update(cssX, cssY, lift, angleDeg) {
    const s = this.scale;
    const lx = -3 * lift * (s / 0.3);
    const ly = -5 * lift * (s / 0.3);
    this.root.style.transform = `translate3d(${(cssX + lx).toFixed(1)}px, ${(cssY + ly).toFixed(1)}px, 0) rotate(${angleDeg.toFixed(2)}deg)`;
    const sd = 2 + 6 * lift;
    this.shadow.style.transform = `translate3d(${(cssX + sd * 1.6).toFixed(1)}px, ${(cssY + sd * 2.2).toFixed(1)}px, 0)`;
    this.shadow.style.opacity = (0.5 - 0.22 * lift).toFixed(2);
  }

  /** 판서 자세(arm-motion.js의 armPose)대로 손과 소매를 놓는다. k는 화면 px / 칠판 단위 */
  place(pose, k) {
    // 들면 손이 눈 쪽으로 떠오르고 그림자가 벌어진다. 닿아 있는 동안(lift 0)에는 분필 끝이 좌표와 정확히 맞는다
    const unit = this.scale / 0.3;
    const grow = 1 + 0.05 * pose.lift;
    const x = pose.x * k - 5 * pose.lift * unit;
    const y = pose.y * k - 9 * pose.lift * unit;
    const wristX = x + (pose.wrist.x - pose.x) * k * grow;
    const wristY = y + (pose.wrist.y - pose.y) * k * grow;
    const at = (left, top, turn) => `translate3d(${left.toFixed(2)}px, ${top.toFixed(2)}px, 0) rotate(${turn.toFixed(4)}rad) scale(${grow.toFixed(4)})`;
    this.root.style.transform = at(x, y, pose.hand);
    this.sleeve.style.transform = at(wristX, wristY, ARM_REST - Math.PI / 2 + pose.arm);
    const spread = (3 + 15 * pose.lift) * unit;
    this.shadow.style.transform = `translate3d(${(pose.x * k + spread * 1.6).toFixed(1)}px, ${(pose.y * k + spread * 2.2).toFixed(1)}px, 0) rotate(${pose.hand.toFixed(4)}rad)`;
    this.shadow.style.opacity = (0.5 - 0.3 * pose.lift).toFixed(2);
  }
}
