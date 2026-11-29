// In-page fake of the supabase-js client used by MyBible's browser smoke tests.
// State lives in the page's localStorage under "fake.*" keys so it survives reloads.
//   fake.session      -> signed-in user id (absent = signed out)
//   fake.tables       -> JSON of table rows
//   fake.prefColumns  -> optional JSON list of allowed user_preferences columns
//                        (simulates a database where a migration has not been run)
export const FAKE_SUPABASE = `
(() => {
  const seed = {
    bible_notes: [], bible_bookmarks: [], bible_highlights: [], user_preferences: [],
    profiles: [], reading_progress: [], prayer_entries: [], saved_studies: []
  };
  const tables = JSON.parse(localStorage.getItem('fake.tables') || 'null') || seed;
  const persist = () => localStorage.setItem('fake.tables', JSON.stringify(tables));
  window.__fakeTables = tables;
  const KEYS = { user_preferences: ['user_id'], profiles: ['id'], reading_progress: ['user_id', 'book_osis', 'chapter'] };
  function query(table) {
    const filters = []; let op = 'select', payload = null, single = false;
    const run = () => {
      const rows = tables[table] || (tables[table] = []);
      const match = r => filters.every(([k, v]) => r[k] === v);
      if (op === 'upsert') {
        const allowed = table === 'user_preferences' && JSON.parse(localStorage.getItem('fake.prefColumns') || 'null');
        for (const row of [].concat(payload)) {
          if (allowed) {
            const bad = Object.keys(row).find(k => !allowed.includes(k));
            if (bad) return { data: null, error: { code: 'PGRST204', message: "Could not find the '" + bad + "' column of 'user_preferences' in the schema cache" } };
          }
        }
        const keys = KEYS[table] || ['user_id', 'verse_ref'];
        for (const row of [].concat(payload)) {
          const i = rows.findIndex(r => keys.every(k => r[k] === row[k]));
          if (i >= 0) rows[i] = { ...rows[i], ...row }; else rows.push({ ...row });
        }
        persist(); return { data: null, error: null };
      }
      if (op === 'delete') { tables[table] = rows.filter(r => !match(r)); window.__fakeTables = tables; persist(); return { error: null }; }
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
  const userFor = id => id ? { id, email: id + '@example.com', user_metadata: { display_name: 'Reader ' + id } } : null;
  window.supabase = { createClient() {
    const listeners = [];
    return {
      from: query,
      auth: {
        getSession: async () => ({ data: { session: localStorage.getItem('fake.session') ? { user: userFor(localStorage.getItem('fake.session')) } : null } }),
        onAuthStateChange: cb => { listeners.push(cb); return { data: { subscription: { unsubscribe() {} } } }; },
        signInWithPassword: async ({ email }) => { localStorage.setItem('fake.session', String(email).split('@')[0]); return { error: null }; },
        signOut: async () => { localStorage.removeItem('fake.session'); listeners.forEach(cb => cb('SIGNED_OUT', null)); return { error: null }; },
        updateUser: async () => ({ error: null })
      }
    };
  } };
})();`;

export async function routeOffline(page) {
  await page.route('**/@supabase/supabase-js@2', r => r.fulfill({ status: 200, contentType: 'application/javascript', body: FAKE_SUPABASE }));
  await page.route('**/maplibre-gl@*/**', r => r.fulfill({ status: 200, contentType: 'application/javascript', body: '' }));
  await page.route('**/raw.githubusercontent.com/**', r => r.fulfill({ status: 404, body: '' }));
}
