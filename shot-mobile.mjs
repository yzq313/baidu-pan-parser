/**
 * 手机端截图：用户端解析页 + 后台（手机视口 + 底部标签栏）
 */
import { chromium } from 'playwright-core';

const browser = await chromium.launch({ channel: 'msedge', headless: true });

// iPhone 尺寸
const ctx = await browser.newContext({
  viewport: { width: 390, height: 844 },
  isMobile: true,
  hasTouch: true,
  deviceScaleFactor: 2,
});
const page = await ctx.newPage();

// 用户端
await page.goto('http://localhost:3000/', { waitUntil: 'networkidle' });
await page.waitForTimeout(800);
// 关闭可能自动弹出的卡密弹层
await page.keyboard.press('Escape');
await page.waitForTimeout(400);
await page.screenshot({ path: 'mobile-user-parser.png' });

// 用户端指南
await page.locator('.mobile-tab[data-view="guide"]').click({ force: true });
await page.waitForTimeout(500);
await page.keyboard.press('Escape');
await page.waitForTimeout(300);
await page.screenshot({ path: 'mobile-user-guide.png' });

// 后台登录
await page.goto('http://localhost:3000/admin/', { waitUntil: 'networkidle' });
await page.locator('#loginUser').fill('admin');
await page.locator('#loginPass').fill('admin123');
await page.locator('#loginBtn').click();
await page.waitForTimeout(1400);
await page.screenshot({ path: 'mobile-admin-overview.png' });

// 后台账号页（注入停用态演示）
await page.route('**/api/admin/accounts', async (route) => {
  const res = await route.fetch();
  const json = await res.json();
  if (json.data && json.data.length > 1) json.data[1].enabled = false;
  await route.fulfill({ contentType: 'application/json', body: JSON.stringify(json) });
});
await page.locator('.mobile-tab[data-view="accounts"]').click();
await page.waitForTimeout(900);
await page.screenshot({ path: 'mobile-admin-accounts.png' });

// 后台卡密页
await page.locator('.mobile-tab[data-view="cards"]').click();
await page.waitForTimeout(900);
await page.screenshot({ path: 'mobile-admin-cards.png' });

console.log('SAVED 5 screenshots');
await browser.close();
