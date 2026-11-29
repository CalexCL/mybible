(() => {
  'use strict';

  const cfg = window.MYBIBLE_CONFIG?.backend || { provider: 'local' };
  const KEYS = {
    notes: 'csb.notes',
    bookmarks: 'csb.bookmarks',
    highlights: 'csb.highlights'
  };

  function safeParse(raw, fallback) {
    try { return raw ? JSON.parse(raw) : fallback; } catch { return fallback; }
  }
  const GUEST_CATEGORIES = ['notes','bookmarks','highlights'];
  function sameEntry(category, a, b) {
    if (category === 'notes') return String(a?.text || '').trim() === String(b?.text || '').trim();
    if (category === 'highlights') return (a?.color || 'gold') === (b?.color || 'gold');
    return true; // a bookmark either exists or not
  }
  function fingerprintOf(data) {
    // Stable, content-only fingerprint (ignores timestamps) used to remember the reader's decision.
    const parts = [];
    for (const category of GUEST_CATEGORIES) {
      for (const ref of Object.keys(data[category] || {}).sort()) {
        const v = data[category][ref] || {};
        parts.push(category + '|' + ref + '|' + (category === 'notes' ? v.text || '' : category === 'highlights' ? v.color || 'gold' : ''));
      }
    }
    let h = 2166136261;
    const s = parts.join('\n');
    for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
    return parts.length + ':' + (h >>> 0).toString(36);
  }

  class LocalStudyBackend {
    constructor() { this.name = 'local'; }
    async init() { return { provider: this.name, authenticated: false }; }
    async loadStudyData() {
      return {
        notes: safeParse(localStorage.getItem(KEYS.notes), {}),
        bookmarks: safeParse(localStorage.getItem(KEYS.bookmarks), {}),
        highlights: safeParse(localStorage.getItem(KEYS.highlights), {})
      };
    }
    async saveStudyData(data) {
      localStorage.setItem(KEYS.notes, JSON.stringify(data.notes || {}));
      localStorage.setItem(KEYS.bookmarks, JSON.stringify(data.bookmarks || {}));
      localStorage.setItem(KEYS.highlights, JSON.stringify(data.highlights || {}));
    }
    async status() {
      return { provider: this.name, authenticated: false, sync: 'device-only' };
    }
  }

  class SupabaseStudyBackend {
    constructor(options) {
      this.name = 'supabase';
      this.options = options || {};
      this.client = null;
      this.user = null;
    }

    async init() {
      this.client = window.MyBibleAuth?.client || null;
      this.user = window.MyBibleAuth?.user || null;
      if (!this.client || !this.user) throw new Error('No authenticated Supabase session.');
      return { provider: this.name, authenticated: true, userId: this.user.id };
    }

    backupKey(){return 'mybible.cloudBackup.'+this.user.id;}
    saveBackup(data,pending){
      const clone=x=>JSON.parse(JSON.stringify(x));
      localStorage.setItem(this.backupKey(),JSON.stringify({data:clone(data),base:clone(this.lastSynced||{notes:{},bookmarks:{},highlights:{}}),pending:!!pending}));
    }

    async loadStudyData() {
      if (!this.client || !this.user) throw new Error('Supabase backend is not initialized.');
      const uid = this.user.id;
      const backup=safeParse(localStorage.getItem(this.backupKey()),null);
      let notes,bookmarks,highlights;
      try{
        [notes,bookmarks,highlights]=await Promise.all([
          this.client.from('bible_notes').select('verse_ref,note_text,updated_at').eq('user_id', uid),
          this.client.from('bible_bookmarks').select('verse_ref,created_at').eq('user_id', uid),
          this.client.from('bible_highlights').select('verse_ref,color,created_at').eq('user_id', uid)
        ]);
        for(const result of [notes,bookmarks,highlights])if(result.error)throw result.error;
      }catch(error){
        if(backup?.data){
          console.warn('[MyBible] Cloud temporarily unavailable; using this reader’s saved device copy.');
          this.lastSynced=backup.base||{notes:{},bookmarks:{},highlights:{}};
          return backup.data;
        }
        throw error;
      }
      this.snapshot={bible_notes:new Set((notes.data||[]).map(r=>r.verse_ref)),bible_bookmarks:new Set((bookmarks.data||[]).map(r=>r.verse_ref)),bible_highlights:new Set((highlights.data||[]).map(r=>r.verse_ref))};
      const cloud = {
        notes: Object.fromEntries((notes.data || []).map(r => [r.verse_ref, { text: r.note_text, updated: Date.parse(r.updated_at) || Date.now() }])),
        bookmarks: Object.fromEntries((bookmarks.data || []).map(r => [r.verse_ref, { created: Date.parse(r.created_at) || Date.now() }])),
        highlights: Object.fromEntries((highlights.data || []).map(r => [r.verse_ref, { color: r.color || 'gold', created: Date.parse(r.created_at) || Date.now() }]))
      };

      this.lastSynced=JSON.parse(JSON.stringify(cloud));
      if(backup?.pending&&backup.data){
        const merged=JSON.parse(JSON.stringify(cloud));
        for(const category of ['notes','bookmarks','highlights']){
          const base=backup.base?.[category]||{},desired=backup.data[category]||{};
          for(const key of new Set([...Object.keys(base),...Object.keys(desired)])){
            if(JSON.stringify(base[key])===JSON.stringify(desired[key]))continue;
            if(Object.hasOwn(desired,key))merged[category][key]=desired[key];
            else delete merged[category][key];
          }
        }
        try{await this.saveStudyData(merged);return merged;}
        catch(error){console.warn('[MyBible] Pending study changes remain on this device:',error);return backup.data;}
      }
      this.saveBackup(cloud,false);
      const migrationKey = 'mybible.cloudMigrated.' + uid;
      const local = {
        notes: safeParse(localStorage.getItem(KEYS.notes), {}),
        bookmarks: safeParse(localStorage.getItem(KEYS.bookmarks), {}),
        highlights: safeParse(localStorage.getItem(KEYS.highlights), {})
      };
      const cloudHasData = Object.values(cloud).some(group => Object.keys(group || {}).length);
      const localHasData = Object.values(local).some(group => Object.keys(group || {}).length);

      if (cloudHasData === false && localHasData) {
        // Guest data on this device may belong to someone else (shared device), so it is
        // never uploaded automatically. The reader reviews it via previewGuestImport().
        console.info('[MyBible] Device guest study data found; waiting for the reader to review an import.');
      }
      localStorage.setItem(migrationKey, '1');
      return cloud;
    }

    guestData(){
      return {
        notes:safeParse(localStorage.getItem(KEYS.notes),{}),
        bookmarks:safeParse(localStorage.getItem(KEYS.bookmarks),{}),
        highlights:safeParse(localStorage.getItem(KEYS.highlights),{})
      };
    }
    guestDecisionKey(){return 'mybible.guestImportDecision.'+this.user.id;}

    // Read-only comparison of device guest data against this account. Writes nothing.
    async previewGuestImport(current){
      if(!this.user||!this.client)throw new Error('Sign in before importing guest study data.');
      const guest=this.guestData();
      const cloud=current||await this.loadStudyData();
      const items=[];
      for(const category of GUEST_CATEGORIES){
        for(const [ref,value] of Object.entries(guest[category]||{})){
          const existing=cloud[category]?.[ref];
          let status='new';
          if(existing!==undefined)status=sameEntry(category,existing,value)?'same':'conflict';
          items.push({category,ref,status,device:value,cloud:existing});
        }
      }
      const fingerprint=fingerprintOf(guest);
      const decided=localStorage.getItem(this.guestDecisionKey())===fingerprint;
      const counts={new:0,conflict:0,same:0};
      for(const item of items)counts[item.status]++;
      return {items,counts,fingerprint,decided,actionable:counts.new+counts.conflict};
    }

    // Applies only the choices the reader made. choices: { "<category>|<ref>": "device"|"cloud"|"both"|"skip" }.
    // Default for new items is "device"; default for conflicts is "cloud" (existing account data wins).
    async applyGuestImport(choices={},options={}){
      const preview=await this.previewGuestImport();
      const cloud=await this.loadStudyData();
      const merged=JSON.parse(JSON.stringify(cloud));
      const counts={added:0,replaced:0,combined:0,kept:0,skipped:0};
      for(const item of preview.items){
        if(item.status==='same'){counts.kept++;continue;}
        const key=item.category+'|'+item.ref;
        const fallback=item.status==='new'?'device':'cloud';
        let choice=choices[key]||fallback;
        if(choice==='both'&&item.category!=='notes')choice='device';
        if(item.status==='new'){
          if(choice==='skip'||choice==='cloud'){counts.skipped++;continue;}
          merged[item.category][item.ref]=JSON.parse(JSON.stringify(item.device));counts.added++;
        }else if(choice==='device'){
          merged[item.category][item.ref]=JSON.parse(JSON.stringify(item.device));counts.replaced++;
        }else if(choice==='both'){
          const cloudText=String(item.cloud?.text||'').trim();
          const deviceText=String(item.device?.text||'').trim();
          merged.notes[item.ref]={text:cloudText+'\n\n— 本机导入 · Imported from device —\n'+deviceText,updated:Date.now()};
          counts.combined++;
        }else{counts.kept++;}
      }
      if(counts.added||counts.replaced||counts.combined)await this.saveStudyData(merged);
      localStorage.setItem(this.guestDecisionKey(),preview.fingerprint);
      if(options.clearDeviceCopy){
        for(const key of Object.values(KEYS))localStorage.removeItem(key);
      }
      return {data:merged,...counts};
    }

    // Reader chose "not now": remember this exact guest dataset so the prompt does not repeat.
    dismissGuestImport(fingerprint){
      if(this.user&&fingerprint)localStorage.setItem(this.guestDecisionKey(),fingerprint);
    }

    // Backwards-compatible: import new items only, never overwrite existing account entries.
    async importGuestData(){
      const outcome=await this.applyGuestImport({});
      return {...outcome,conflicts:outcome.kept};
    }

    async saveStudyData(data) {
      // Serialize rapid taps so older saves cannot overwrite newer selections.
      const captured=JSON.parse(JSON.stringify(data));
      const pending=(this.saveQueue||Promise.resolve()).catch(()=>{}).then(()=>this.persistStudyData(captured)).then(()=>{this.saveBackup(captured,false);}).catch(error=>{this.saveBackup(captured,true);throw error;});
      this.saveQueue=pending;
      return pending;
    }

    async persistStudyData(data) {
      if (!this.client || !this.user) throw new Error('Supabase backend is not initialized.');
      const uid = this.user.id;
      const noteRows = Object.entries(data.notes || {}).map(([verse_ref, v]) => ({ user_id: uid, verse_ref, note_text: v.text || '' }));
      const bookmarkRows = Object.entries(data.bookmarks || {}).map(([verse_ref]) => ({ user_id: uid, verse_ref }));
      const highlightRows = Object.entries(data.highlights || {}).map(([verse_ref, v]) => ({ user_id: uid, verse_ref, color: v.color || 'gold' }));

      // Incremental synchronization: do not clear complete tables before writes.
      // Preserve cloud data on other devices and only remove refs previously loaded here.
      const tables = [
        ['bible_notes',noteRows,'notes'],
        ['bible_bookmarks',bookmarkRows,'bookmarks'],
        ['bible_highlights',highlightRows,'highlights']
      ];
      if(!this.lastSynced)this.lastSynced={notes:{},bookmarks:{},highlights:{}};
      for(const [table,rows,field] of tables){
        const previous=this.lastSynced[field]||{};
        const current=data[field]||{};
        // Write only changed verse records. Other devices' unrelated records remain untouched.
        const changed=rows.filter(row=>{
          const old=previous[row.verse_ref];
          if(!old)return true;
          if(field==='notes')return old.text!==row.note_text;
          if(field==='highlights')return (old.color||'gold')!==row.color;
          return false;
        });
        if(changed.length){
          const {error}=await this.client.from(table).upsert(changed,{onConflict:'user_id,verse_ref'});
          if(error)throw error;
        }
        for(const verseRef of Object.keys(previous)){
          if(!Object.hasOwn(current,verseRef)){
            const {error}=await this.client.from(table).delete().eq('user_id',uid).eq('verse_ref',verseRef);
            if(error)throw error;
          }
        }
        this.lastSynced[field]=JSON.parse(JSON.stringify(current));
      }
    }

    async status() {
      return { provider: this.name, authenticated: !!this.user, userId: this.user?.id || null, sync: 'cloud' };
    }
  }

  async function createBackend() {
    try {
      if (window.MyBibleAuth?.user) {
        const b = new SupabaseStudyBackend(cfg.supabase || {});
        await b.init();
        return b;
      }
    } catch (error) {
      console.warn('[MyBible] Supabase unavailable; falling back to local storage:', error.message);
    }
    const local = new LocalStudyBackend();
    await local.init();
    return local;
  }

  window.MyBibleBackend = {
    createBackend,
    LocalStudyBackend,
    SupabaseStudyBackend
  };
})();
