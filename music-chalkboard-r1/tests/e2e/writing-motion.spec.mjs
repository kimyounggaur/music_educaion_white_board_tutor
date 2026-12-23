// '판서' 속도: 실제 화면에서 분필 끝이 획의 끝과 맞는지, 설정이 어떻게 기억되는지 확인한다.
import { test, expect } from '@playwright/test';

const TIP = { x:92, y:96 }; // 손 그림에서 분필 끝의 자리(hand-art.js)
const errors = new WeakMap();
test.beforeEach(({ page }) => {
  const pageErrors = [];
  errors.set(page, pageErrors);
  page.on('pageerror', error => pageErrors.push(error.message));
});
test.afterEach(({ page }) => { expect(errors.get(page)).toEqual([]); });

async function openBoard(page) {
  await page.goto('/');
  await expect(page.locator('#progress')).toHaveText(/^0\s*\/\s*\d+/);
}
async function choose(page, option, value) {
  const menu = page.locator('#viewMenu');
  if (!(await menu.evaluate(element => element.open))) await menu.locator('summary').click();
  await menu.locator(`[data-opt="${option}"] [data-v="${value}"]`).click();
}
const pressed = (page, option, value) => page.locator(`#viewMenu [data-opt="${option}"] [data-v="${value}"]`).getAttribute('aria-pressed');

for (const theme of ['chalk', 'white']) {
  test(`chalk tip stays on the end of the stroke being drawn (${theme})`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion:'no-preference' });
    await openBoard(page);
    await choose(page, 'theme', theme);
    await choose(page, 'speed', 'write');
    await page.keyboard.press('Escape');
    // 프레임마다 화면에 그려진 그대로 잰다: 손 그림 속 분필 끝에 찍은 점과, 드러나는 중인 획의 끝
    await page.evaluate(tip => {
      const rows = window.writingRows = [];
      const hand = document.querySelector('.hand'), sleeve = document.querySelector('.hand-sleeve');
      const probe = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
      for (const [name, value] of Object.entries({ cx:tip.x, cy:tip.y, r:1 })) probe.setAttribute(name, value);
      hand.querySelector('svg').append(probe);
      const number = (path, name) => parseFloat(path.getAttribute(name));
      const turn = element => { const m = new DOMMatrix(getComputedStyle(element).transform); return Math.atan2(m.b, m.a) * 180 / Math.PI; };
      const measure = () => {
        const board = document.querySelector('#ink > svg');
        const active = [...board.querySelectorAll('path[stroke-dasharray]')].filter(path => {
          const hidden = number(path, 'stroke-dashoffset');
          return hidden > 0.001 && hidden < number(path, 'stroke-dasharray') - 0.001;
        });
        if (getComputedStyle(hand).visibility === 'visible' && active.length === 1) {
          const end = active[0].getPointAtLength(number(active[0], 'stroke-dasharray') - number(active[0], 'stroke-dashoffset'));
          const area = board.getBoundingClientRect(), dot = probe.getBoundingClientRect(), k = area.width / board.viewBox.baseVal.width;
          rows.push({
            gap:Math.hypot(area.x + end.x * k - (dot.x + dot.width / 2), area.y + end.y * k - (dot.y + dot.height / 2)),
            hand:turn(hand), arm:turn(sleeve), sleeve:getComputedStyle(sleeve).visibility,
          });
        }
        requestAnimationFrame(measure);
      };
      requestAnimationFrame(measure);
    }, TIP);
    await page.locator('#togglePlay').click();
    await expect(page.locator('#progress')).toHaveText(/^1\s*\/\s*\d+/, { timeout:20000 });
    const rows = await page.evaluate(() => window.writingRows);
    expect(rows.length).toBeGreaterThan(10);
    expect(Math.max(...rows.map(row => row.gap))).toBeLessThanOrEqual(0.5);
    expect(rows.every(row => row.sleeve === 'visible')).toBe(true);
    const range = key => Math.max(...rows.map(row => row[key])) - Math.min(...rows.map(row => row[key]));
    expect(range('hand'), '손목이 움직인다').toBeGreaterThan(5);
    expect(Math.abs(range('hand') - range('arm')), '손과 소매가 따로 돈다').toBeGreaterThan(1);
  });
}

test('writing speed is remembered in this browser without entering the shared settings', async ({ page }) => {
  await openBoard(page);
  await expect(page.locator('#writingNote')).toBeHidden();
  expect(await pressed(page, 'speed', 'normal')).toBe('true');
  await choose(page, 'speed', 'write');
  await expect(page.locator('#writingNote')).toBeVisible();
  await choose(page, 'chalkSound', 'off');
  await choose(page, 'theme', 'white');
  await expect(page.locator('#chalkSoundRow')).toBeHidden();
  const stored = () => page.evaluate(async () => {
    const [{ name }] = await indexedDB.databases();
    return new Promise((resolve, reject) => {
      const open = indexedDB.open(name);
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const all = open.result.transaction('settings').objectStore('settings').getAll();
        all.onsuccess = () => { open.result.close(); resolve(Object.fromEntries(all.result.map(row => [row.key, row.value]))); };
      };
    });
  });
  await expect.poll(async () => (await stored()).viewOptions?.theme).toBe('white');
  const settings = await stored();
  expect(settings.writingOptions).toEqual({ speed:'write', chalkSound:'off' });
  // 이 값을 모르는 이전 판은 viewOptions에 낯선 값이 있으면 보기 설정 전체를 버린다
  expect(Object.keys(settings.viewOptions).sort()).toEqual(['dust', 'effects', 'hand', 'method', 'theme']);

  await page.reload();
  await expect(page.locator('#progress')).toHaveText(/^0\s*\/\s*\d+/);
  expect(await pressed(page, 'speed', 'write')).toBe('true');
  expect(await pressed(page, 'theme', 'white')).toBe('true');
  await choose(page, 'theme', 'chalk');
  await expect(page.locator('#chalkSoundRow')).toBeVisible();
  expect(await pressed(page, 'chalkSound', 'off')).toBe('true');
  await choose(page, 'speed', 'slow');
  await expect.poll(async () => (await stored()).viewOptions.speed).toBe('slow');
  await page.reload();
  await expect(page.locator('#progress')).toHaveText(/^0\s*\/\s*\d+/);
  expect(await pressed(page, 'speed', 'slow')).toBe('true');
});

test('a phone keeps the small pen without the sleeve', async ({ page }) => {
  await page.setViewportSize({ width:390, height:844 });
  await page.emulateMedia({ reducedMotion:'no-preference' });
  await openBoard(page);
  await page.locator('#toolMenu > summary').click();
  await page.locator('[data-menu-target="viewMenu"]').click();
  await page.locator('#viewMenu [data-opt="speed"] [data-v="write"]').click();
  await expect(page.locator('#writingNote')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.keyboard.press('Escape');
  await page.locator('#togglePlay').click();
  await expect(page.locator('.hand').first()).toHaveCSS('visibility', 'visible');
  await expect(page.locator('.hand-sleeve')).toHaveCSS('visibility', 'hidden');
  await expect(page.locator('.hand-shadow')).toHaveCSS('visibility', 'hidden');
});
