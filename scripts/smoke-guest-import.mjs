// Browser smoke test for the reviewed guest → account import.
// Uses an in-page fake Supabase client, so no live database or network is needed.
import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { routeOffline } from './fake-supabase.mjs';



const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1080, height: 860 } });
const errors = [];
page.on('pageerror', e => errors.push(e.message));
await routeOffline(page);
await page.addInitScript(() => {
  if (sessionStorage.getItem('seeded')) return;
  sessionStorage.setItem('seeded', '1');
  localStorage.clear();
  localStorage.setItem('fake.session', 'u1');
  localStorage.setItem('fake.tables', JSON.stringify({ bible_notes: [{ user_id: 'u1', verse_ref: 'Genesis 1:1', note_text: 'Account note', updated_at: new Date().toISOString() }], bible_bookmarks: [], bible_highlights: [], user_preferences: [] }));
  localStorage.setItem('csb.notes', JSON.stringify({ 'Genesis 1:1': { text: 'Device note' }, 'Genesis 1:2': { text: 'Only on device' } }));
  localStorage.setItem('csb.bookmarks', JSON.stringify({ 'Psalm 23:1': { created: 1 } }));
});
try {
  await page.goto('http://127.0.0.1:8765/', { waitUntil: 'domcontentloaded' });
  const offer = page.locator('#guestImportOffer');
  await offer.waitFor({ timeout: 25000 });
  assert.match(await offer.innerText(), /3/, 'Offer counts 2 new + 1 differing item');
  const before = await page.evaluate(() => window.__fakeTables.bible_notes.length);
  assert.equal(before, 1, 'Nothing imported before the reader acts');
  await offer.getByRole('button', { name: /Review/ }).click();
  await page.locator('.import-item').first().waitFor();
  assert.equal(await page.locator('.import-item').count(), 3);
  assert.equal(await page.locator('.import-item.conflict select').count(), 1);
  assert.equal(await page.locator('.import-item.conflict select').inputValue(), 'cloud', 'Conflicts default to the account version');
  await page.locator('.import-item.conflict select').selectOption('both');
  await page.locator('input[data-key="bookmarks|Psalm 23:1"]').uncheck();
  await page.locator('#importApply').click();
  await page.locator('#authMessage.success').waitFor();
  const notes = await page.evaluate(() => window.__fakeTables.bible_notes);
  const g11 = notes.find(n => n.verse_ref === 'Genesis 1:1').note_text;
  assert.ok(g11.startsWith('Account note') && g11.endsWith('Device note'), 'Keep both combined the note');
  assert.ok(notes.some(n => n.verse_ref === 'Genesis 1:2'), 'New note imported');
  assert.equal(await page.evaluate(() => window.__fakeTables.bible_bookmarks.length), 0, 'Unchecked bookmark skipped');
  // After reload the same dataset must not prompt again.
  await page.waitForLoadState('domcontentloaded');
  await page.waitForTimeout(2500);
  await page.locator('#bookSelect').waitFor({ state: 'visible', timeout: 25000 });
  await page.waitForTimeout(1500);
  assert.equal(await page.locator('#guestImportOffer').count(), 0, 'Decided dataset is not offered again');
  assert.deepEqual(errors, [], 'Browser runtime errors');
  console.log('PASS guest import review UI: offer, item choices, combine, skip, no repeat prompt');
} finally { await browser.close(); }
