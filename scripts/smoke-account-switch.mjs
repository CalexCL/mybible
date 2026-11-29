// Browser smoke test: guest settings are restored on sign-out, shared-device cleanup,
// and preference sync with / without the optional user_preferences migration.
import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { routeOffline } from './fake-supabase.mjs';

const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1180, height: 860 } });
const errors = [];
page.on('pageerror', e => errors.push(e.message));
await routeOffline(page);
await page.addInitScript(() => {
  if (sessionStorage.getItem('seeded')) return;
  sessionStorage.setItem('seeded', '1');
  localStorage.clear();
  // Guest (signed-out) settings on this device.
  localStorage.setItem('csb.theme', 'sepia');
  localStorage.setItem('csb.readerBackground', 'gray');
  localStorage.setItem('csb.position', JSON.stringify({ bookIndex: 18, chapter: 23, mode: 'zh' }));
  // Account u1 has its own cloud preferences. The database does NOT yet have the optional columns.
  localStorage.setItem('fake.tables', JSON.stringify({
    bible_notes: [], bible_bookmarks: [], bible_highlights: [],
    user_preferences: [{ user_id: 'u1', theme: 'dark', font_scale: 1, ui_scale: 1, audio_rate: 1, last_book: 'John', last_chapter: 3, last_mode: 'parallel' }]
  }));
  localStorage.setItem('fake.prefColumns', JSON.stringify(['user_id', 'theme', 'font_scale', 'ui_scale', 'audio_rate', 'last_book', 'last_chapter', 'last_mode', 'updated_at']));
});
const ls = k => page.evaluate(key => localStorage.getItem(key), k);
const ready = async () => {
  await page.locator('#bookSelect').waitFor({ state: 'visible', timeout: 25000 });
  await page.waitForFunction(() => document.querySelectorAll('#bookSelect option').length >= 66, { timeout: 25000 });
  await page.locator('#accountBtn').waitFor({ timeout: 25000 });
};
async function signIn(email) {
  await page.locator('#accountBtn').click();
  await page.locator('#authForm input[name="email"]').fill(email);
  await page.locator('#authForm input[name="password"]').fill('secret123');
  await Promise.all([page.waitForEvent('load'), page.locator('#authForm button[type="submit"]').click()]);
  await ready();
}
async function signOut(forget) {
  await page.locator('#accountBtn').click();
  await page.locator('#authLogout').waitFor();
  if (forget) await page.locator('#authForgetDevice').check();
  await Promise.all([page.waitForEvent('load'), page.locator('#authLogout').click()]);
  await ready();
}
try {
  await page.goto('http://127.0.0.1:8765/', { waitUntil: 'domcontentloaded' });
  await ready();
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'sepia', 'Guest theme applied');

  // Sign in as u1: cloud preferences replace guest ones while signed in.
  await signIn('u1@example.com');
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'dark', 'Account theme applied after sign-in');
  assert.equal(await page.locator('#bookSelect').inputValue(), String(42), 'Account reading position (John) applied');
  assert.ok(await ls('mybible.guestPrefs'), 'Guest settings kept aside while signed in');
  // Reader background without the migration: core prefs still save, extra stays on device.
  await page.selectOption('#readerBackground', 'white');
  await page.waitForTimeout(400);
  const row1 = await page.evaluate(() => JSON.parse(localStorage.getItem('fake.tables')).user_preferences.find(r => r.user_id === 'u1'));
  assert.equal(row1.reader_background, undefined, 'Missing column is not written');
  assert.equal(row1.theme, 'dark', 'Core preferences still saved after fallback');
  assert.equal(await ls('csb.readerBackground'), 'white');
  assert.ok(await ls('mybible.cloudBackup.u1'), 'Signed-in device copy exists');

  // Shared-device sign-out: guest settings come back and u1's device copy is removed.
  await signOut(true);
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'sepia', 'Guest theme restored after sign-out');
  assert.equal(await ls('csb.readerBackground'), 'gray', 'Guest reader background restored');
  assert.equal(JSON.parse(await ls('csb.position')).bookIndex, 18, 'Guest reading position restored');
  assert.equal(await page.locator('#bookSelect').inputValue(), '18');
  assert.equal(await ls('mybible.cloudBackup.u1'), null, 'Account device copy removed on request');
  assert.equal(await ls('mybible.guestPrefs'), null);

  // After the migration: volume and reader background sync for account u2.
  await page.evaluate(() => localStorage.removeItem('fake.prefColumns'));
  await signIn('u2@example.com');
  await page.selectOption('#globalAudioVolume', '1.5');
  await page.selectOption('#readerBackground', 'dark');
  await page.waitForTimeout(500);
  const row2 = await page.evaluate(() => JSON.parse(localStorage.getItem('fake.tables')).user_preferences.find(r => r.user_id === 'u2'));
  assert.equal(Number(row2.audio_volume), 1.5, 'Volume synced when the column exists');
  assert.equal(row2.reader_background, 'dark', 'Reader background synced when the column exists');
  // Another device: wipe local settings and sign in again; cloud values come back.
  await signOut(false);
  assert.ok(await ls('mybible.cloudBackup.u2'), 'Normal sign-out keeps the offline device copy');
  await page.evaluate(() => { localStorage.removeItem('csb.originalAudioVolume'); localStorage.setItem('csb.readerBackground', 'current'); });
  await signIn('u2@example.com');
  assert.equal(await ls('csb.originalAudioVolume'), '1.5', 'Volume restored from cloud');
  assert.equal(await page.locator('#readerBackground').inputValue(), 'dark', 'Reader background restored from cloud');
  assert.deepEqual(errors, [], 'Browser runtime errors');
  console.log('PASS account switch: guest settings restored, shared-device cleanup, preference sync with and without migration');
} finally { await browser.close(); }
