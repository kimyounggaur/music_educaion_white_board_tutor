export const HAND_FONT = 'WhiteboardHand';
export const SYSTEM_FONTS = '"Apple SD Gothic Neo", "Malgun Gothic", "Noto Sans KR", "Noto Sans CJK KR", sans-serif';
let handAvailable = true;
let fallbackAvailable = false;

export function isHandFontAvailable() {
  return handAvailable;
}

export function setFontAvailability(hand, fallback = false) {
  handAvailable = Boolean(hand);
  fallbackAvailable = Boolean(fallback);
}

export function fallbackFamily() {
  return fallbackAvailable ? `WhiteboardKorean, ${SYSTEM_FONTS}` : SYSTEM_FONTS;
}
