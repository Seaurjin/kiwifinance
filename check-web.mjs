import { chromium } from 'playwright';
import { spawn } from 'node:child_process';

const api = spawn('node', ['--experimental-transform-types', '--no-warnings', 'apps/api/src/main.ts'], {
  env: { ...process.env, KIWI_DB: ':memory:', PORT: '8787', KIWI_SEED_DEMO: '1' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
api.stderr.on('data', (d) => process.stderr.write(`[api] ${d}`));
await new Promise((r) => setTimeout(r, 2500));

const web = spawn('npx', ['vite', 'preview', '--port', '4173', '--strictPort'], {
  cwd: 'apps/web',
  env: { ...process.env, VITE_API_URL: 'http://localhost:8787' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
await new Promise((r) => setTimeout(r, 3000));

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1100, height: 900 }, deviceScaleFactor: 1 });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));

await page.goto('http://localhost:4173/', { waitUntil: 'networkidle' });
await page.waitForTimeout(1500);

const heading = await page.locator('h2:text("Your account")').count();
const button = page.locator('button:text("Delete my account")');
const hasButton = await button.count();
if (hasButton) await button.click();
await page.waitForTimeout(400);
const hasInput = await page.locator('.danger input').count();
const deleteDisabled = await page.locator('.danger-actions button').first().isDisabled();
await page.locator('.danger input').fill('delete');
await page.waitForTimeout(200);
const enabledAfter = !(await page.locator('.danger-actions button').first().isDisabled());

await page.locator('section:has(h2:text("Your account"))').screenshot({
  path: '/tmp/claude-0/s/071034929340/scratchpad/web-account.png',
});

console.log(JSON.stringify({ heading, hasButton, hasInput, deleteDisabled, enabledAfter, errors }, null, 2));

await browser.close();
web.kill();
api.kill();
