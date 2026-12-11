/**
 * 桌面端回归截图：确保响应式改造不破坏桌面布局
 */
import { chromium } from 'playwright-core';

const browser = await chromium.launch({ channel: 'msedge', headless: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });

// 用户端
await page.goto('http://localhost:3000/', { waitUntil: 'networkidle' });
await page.waitForTimeout(700);
await page.keyboard.press('Escape');
await page.waitForTimeout(300);
await page.screenshot({ path: 'desktop-user.png' });

// 后台
await page.goto('http://localhost:3000/admin/', { waitUntil: 'networkidle' });
await page.locator('#loginUser').fill('admin');
await page.locator('#loginPass').fill('admin123');
await page.locator('#loginBtn').click();
await page.waitForTimeout(1400);
await page.screenshot({ path: 'desktop-admin.png' });

console.log('SAVED desktop screenshots');
await browser.close();
