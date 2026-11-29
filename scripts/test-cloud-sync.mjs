import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const tables={bible_notes:[{user_id:'u1',verse_ref:'Genesis 1:1',note_text:'Original',updated_at:new Date().toISOString()}],bible_bookmarks:[],bible_highlights:[]};
const writes=[];
let offline=false;
const client={
 from(table){
  return {
   select(){return {eq(field,value){return Promise.resolve(offline?{data:null,error:new Error('offline')}:{data:tables[table].filter(x=>x[field]===value).map(x=>({...x})),error:null})}}},
   upsert(rows){
    if(offline)return Promise.resolve({error:new Error('offline')});
    writes.push({type:'upsert',table,refs:Array.from(rows,r=>r.verse_ref)});
    for(const row of rows){const i=tables[table].findIndex(x=>x.user_id===row.user_id&&x.verse_ref===row.verse_ref);if(i>=0)tables[table][i]={...tables[table][i],...row};else tables[table].push({...row});}
    return Promise.resolve({error:null});
   },
   delete(){return {eq(key,value){return {eq(key2,value2){writes.push({type:'delete',table,ref:value2});tables[table]=tables[table].filter(x=>!(x[key]===value&&x[key2]===value2));return Promise.resolve({error:null})}}}}}
  };
 }
};
const storage=new Map();
const localStorage={getItem:k=>storage.get(k)??null,setItem:(k,v)=>storage.set(k,String(v)),removeItem:k=>storage.delete(k)};
const window={MyBibleAuth:{client,user:{id:'u1'}}};
vm.runInNewContext(fs.readFileSync('backend.js','utf8'),{window,localStorage,console});
const backend=new window.MyBibleBackend.SupabaseStudyBackend({});
await backend.init();
let state=await backend.loadStudyData();
assert.equal(state.notes['Genesis 1:1'].text,'Original');
state.notes['Genesis 1:2']={text:'New note'};
await backend.saveStudyData(state);
assert.deepEqual(writes.filter(w=>w.type==='upsert').map(w=>w.refs),[['Genesis 1:2']],'Only new note is upserted');
assert.equal(tables.bible_notes.length,2,'Existing note remains');
writes.length=0;
state.highlights['Genesis 1:1']={color:'blue'};
await backend.saveStudyData(state);
assert.deepEqual(writes.map(w=>w.table),['bible_highlights'],'Only changed highlights are written');
writes.length=0;
delete state.notes['Genesis 1:2'];
await backend.saveStudyData(state);
assert.deepEqual(writes,[{type:'delete',table:'bible_notes',ref:'Genesis 1:2'}],'Delete only requested verse');
assert.equal(tables.bible_notes[0].note_text,'Original');
writes.length=0;
const p1=backend.saveStudyData({...state,notes:{'Genesis 1:1':{text:'First'}}});
const p2=backend.saveStudyData({...state,notes:{'Genesis 1:1':{text:'Last'}}});
await Promise.all([p1,p2]);
assert.equal(tables.bible_notes[0].note_text,'Last','Rapid saves keep newest note');
assert.equal(writes.filter(w=>w.type==='delete'&&w.ref==='Genesis 1:1').length,0);
offline=true;
const offlineState={...state,notes:{'Genesis 1:1':{text:'Offline note'}}};
await assert.rejects(backend.saveStudyData(offlineState),/offline/);
assert.equal(JSON.parse(storage.get('mybible.cloudBackup.u1')).pending,true,'Failed sync stores recoverable pending changes');
const newSession=new window.MyBibleBackend.SupabaseStudyBackend({});
await newSession.init();
const recovered=await newSession.loadStudyData();
assert.equal(recovered.notes['Genesis 1:1'].text,'Offline note','Offline restart restores signed-in notes');
offline=false;
const restoredSession=new window.MyBibleBackend.SupabaseStudyBackend({});
await restoredSession.init();
const reconciled=await restoredSession.loadStudyData();
assert.equal(reconciled.notes['Genesis 1:1'].text,'Offline note','Reconnect sends pending changes to cloud');
assert.equal(tables.bible_notes[0].note_text,'Offline note','Cloud receives preserved offline note');
assert.equal(JSON.parse(storage.get('mybible.cloudBackup.u1')).pending,false,'Successful reconnect clears pending flag');
// Explicit import must never overwrite existing cloud notes.
storage.set('csb.notes',JSON.stringify({'Genesis 1:1':{text:'Guest conflict'},'Genesis 1:3':{text:'Guest new'}}));
const importer=new window.MyBibleBackend.SupabaseStudyBackend({});
await importer.init();
const outcome=await importer.importGuestData();
assert.equal(outcome.added,1);
assert.equal(outcome.conflicts,1);
assert.equal(tables.bible_notes.find(r=>r.verse_ref==='Genesis 1:1').note_text,'Offline note');
assert.equal(tables.bible_notes.find(r=>r.verse_ref==='Genesis 1:3').note_text,'Guest new');
assert.ok(storage.get('csb.notes').includes('Guest new'),'Guest backup is retained');
// Account switching: cloud reads, writes and offline backups are user-specific.
tables.bible_notes.push({user_id:'u2',verse_ref:'Genesis 1:1',note_text:'Other reader',updated_at:new Date().toISOString()});
window.MyBibleAuth.user={id:'u2'};
const second=new window.MyBibleBackend.SupabaseStudyBackend({});
await second.init();
const secondData=await second.loadStudyData();
assert.equal(secondData.notes['Genesis 1:1'].text,'Other reader','Another reader loads only their own notes');
assert.ok(!secondData.notes['Genesis 1:3'],'First reader guest import stays private');
secondData.highlights['John 3:16']={color:'green'};
await second.saveStudyData(secondData);
assert.ok(tables.bible_highlights.some(r=>r.user_id==='u2'&&r.verse_ref==='John 3:16'));
assert.ok(!tables.bible_highlights.some(r=>r.user_id==='u1'&&r.verse_ref==='John 3:16'));
assert.ok(storage.has('mybible.cloudBackup.u2'),'Second reader gets separate backup');
assert.notEqual(storage.get('mybible.cloudBackup.u1'),storage.get('mybible.cloudBackup.u2'));
window.MyBibleAuth.user={id:'u1'};
const firstAgain=new window.MyBibleBackend.SupabaseStudyBackend({});
await firstAgain.init();
const returned=await firstAgain.loadStudyData();
assert.equal(returned.notes['Genesis 1:1'].text,'Offline note','Original account restores original data');
assert.ok(!returned.highlights['John 3:16'],'Other reader highlight stays isolated');

// ---- Reviewed guest import (Batch B) ----
const countRows=uid=>Object.values(tables).reduce((n,rows)=>n+rows.filter(r=>r.user_id===uid).length,0);
// A brand-new account on a device that holds guest data must NOT receive it automatically.
storage.set('csb.notes',JSON.stringify({'Genesis 1:1':{text:'Guest conflict'},'Genesis 1:3':{text:'Guest new'},'Exodus 3:14':{text:'I AM'}}));
storage.set('csb.bookmarks',JSON.stringify({'Psalm 23:1':{created:1}}));
storage.set('csb.highlights',JSON.stringify({'John 1:1':{color:'gold'}}));
window.MyBibleAuth.user={id:'u3'};
const fresh=new window.MyBibleBackend.SupabaseStudyBackend({});
await fresh.init();
const freshData=await fresh.loadStudyData();
assert.equal(countRows('u3'),0,'Guest data is never auto-uploaded into a new account');
assert.equal(Object.keys(freshData.notes).length,0,'New account starts with its own (empty) cloud data');
let preview=await fresh.previewGuestImport(freshData);
assert.equal(preview.counts.new,5,'Preview lists every guest item as new for an empty account');
assert.equal(preview.decided,false);
assert.equal(countRows('u3'),0,'Preview writes nothing');
// "Not now" remembers this exact dataset; a changed dataset prompts again.
fresh.dismissGuestImport(preview.fingerprint);
assert.equal((await fresh.previewGuestImport(freshData)).decided,true,'Dismissed dataset does not prompt again');
storage.set('csb.highlights',JSON.stringify({'John 1:1':{color:'gold'},'John 3:16':{color:'gold'}}));
assert.equal((await fresh.previewGuestImport(freshData)).decided,false,'New guest data prompts again');
// Selective apply: skip one new item.
let result=await fresh.applyGuestImport({'notes|Exodus 3:14':'skip'});
assert.equal(result.added,5);assert.equal(result.skipped,1);
assert.ok(!tables.bible_notes.some(r=>r.user_id==='u3'&&r.verse_ref==='Exodus 3:14'),'Skipped item is not imported');
assert.ok(tables.bible_bookmarks.some(r=>r.user_id==='u3'&&r.verse_ref==='Psalm 23:1'),'Selected bookmark imported');
assert.ok(storage.get('csb.notes').includes('I AM'),'Guest copy kept unless the reader asks to remove it');
// Conflicts: default keeps account; "device" replaces; "both" combines notes.
window.MyBibleAuth.user={id:'u1'};
const reviewer=new window.MyBibleBackend.SupabaseStudyBackend({});
await reviewer.init();
storage.set('csb.notes',JSON.stringify({'Genesis 1:1':{text:'Device A'},'Genesis 1:3':{text:'Guest new'},'Genesis 2:1':{text:'Device B'}}));
tables.bible_notes.push({user_id:'u1',verse_ref:'Genesis 2:1',note_text:'Cloud B',updated_at:new Date().toISOString()});
preview=await reviewer.previewGuestImport();
assert.equal(preview.items.find(i=>i.ref==='Genesis 1:3').status,'same','Identical entries are recognised');
assert.equal(preview.items.filter(i=>i.status==='conflict').length,2);
const before=tables.bible_notes.find(r=>r.user_id==='u1'&&r.verse_ref==='Genesis 1:1').note_text;
result=await reviewer.applyGuestImport({});
assert.equal(tables.bible_notes.find(r=>r.user_id==='u1'&&r.verse_ref==='Genesis 1:1').note_text,before,'Default never overwrites account data');
assert.equal(result.replaced+result.combined,0);
result=await reviewer.applyGuestImport({'notes|Genesis 1:1':'device','notes|Genesis 2:1':'both'},{clearDeviceCopy:true});
assert.equal(result.replaced,1);assert.equal(result.combined,1);
assert.equal(tables.bible_notes.find(r=>r.user_id==='u1'&&r.verse_ref==='Genesis 1:1').note_text,'Device A','Explicit choice replaces');
const combined=tables.bible_notes.find(r=>r.user_id==='u1'&&r.verse_ref==='Genesis 2:1').note_text;
assert.ok(combined.startsWith('Cloud B')&&combined.endsWith('Device B'),'Keep both combines account text then device text');
assert.equal(storage.get('csb.notes'),undefined,'Remove-device-copy option clears guest notes');
assert.ok(!tables.bible_notes.some(r=>r.user_id==='u3'&&r.note_text==='Device A'),'Import into one account never touches another');
console.log('PASS cloud sync: non-destructive per-verse saves, targeted delete and queued updates');
console.log('PASS guest import: no auto-upload, read-only preview, selective apply, conflict choices, dismiss memory');
