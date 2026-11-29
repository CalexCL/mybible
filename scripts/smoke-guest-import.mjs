// Browser smoke test for the reviewed guest → account import.
// Uses an in-page fake Supabase client, so no live database or network is needed.
import { chromium } from 'playwright';
import assert from 'node:assert/strict';

const FAKE_SUPABASE = `
(() => {
  const tables = JSON.parse(localStorage.getItem('fake.tables') || 'null') || {
    bible_notes: [{ user_id: 'u1', verse_ref: 'Genesis 1:1', note_text: 'Account note', updated_at: new Date().toISOString() }],
    bible_bookmarks: [], bible_highlights: [], user_preferences: [], profiles: [], reading_progress: [], prayer_entries: [], saved_studies: []
  };
  const persist = () => localStorage.setItem('fake.tables', JSON.stringify(tables));
  window.__fakeTables = tables;
  function query(table) {
    const filters = []; let op = 'select', payload = null, single = false;
    const run = () => {
      const rows = tables[table] || (tables[table] = []);
      const match = r => filters.every(([k, v]) => r[k] === v);
      if (op === 'upsert') {
        const keys = table === 'user_preferences' ? ['user_id'] : ['user_id', 'verse_ref'];
        for (const row of [].concat(payload)) {
          const i = rows.findIndex(r => keys.every(k => r[k] === row[k]));
          if (i >= 0) rows[i] = { ...rows[i], ...row }; else rows.push({ ...row });
        }
        persist(); return { data: null, error: null };
      }
      if (op === 'delete') { tables[table] = rows.filter(r => !match(r)); persist(); return { error: null }; }
      const data = rows.filter(match).map(r => ({ ...r }));
      return { data: single ? (data[0] || null) : data, error: null };
    };
    const q = {
      select() { return q; }, eq(k, v) { filters.push([k, v]); return q; }, order() { return q; },
      maybeSingle() { single = true; return q; }, single() { single = true; return q; },
      upsert(rows) { op = 'upsert'; payload = rows; return q; }, delete() { op = 'delete'; return q; },
      insert(rows) { op = 'upsert'; payload = rows; return q; }, update(row) { op = 'upsert'; payload = row; return q; },
      then(res, rej) { return Promise.resolve(run()).then(res, rej); }
    };
    return q;
  }
  window.supabase = { createClient() {
    const user = { id: 'u1', email: 'reader@example.com', user_metadata: { display_name: 'Reader' } };
    return {
      from: query,
      auth: {
        getSession: async () => ({ data: { session: { user } } }),
        onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
        signOut: async () => ({ error: null }), updateUser: async () => ({ error: null })
      }
    };
  } };
})();`;

const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1080, height: 860 } });
const errors = [];
page.on('pageerror', e => errors.push(e.message));
await page.route('**/@supabase/supabase-js@2', r => r.fulfill({ status: 200, contentType: 'application/javascript', body: FAKE_SUPABASE }));
await page.route('**/maplibre-gl@*/**', r => r.fulfill({ status: 200, contentType: 'application/javascript', body: '' }));
await page.route('**/raw.githubusercontent.com/**', r => r.fulfill({ status: 404, body: '' }));
await page.addInitScript(() => {
  if (sessionStorage.getItem('seeded')) return;
  sessionStorage.setItem('seeded', '1');
  localStorage.clear();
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
