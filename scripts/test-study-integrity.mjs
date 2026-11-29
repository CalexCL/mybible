import fs from 'node:fs';
import assert from 'node:assert/strict';
const read=p=>fs.readFileSync(new URL('../'+p,import.meta.url),'utf8');
const base=JSON.parse(read('data/study.json'));
const extra=JSON.parse(read('data/study_batch4.json'));
const books=JSON.parse(read('data/books.json'));
const bookNames=new Set([...books.map(b=>b.english),'Psalm']);
const refPattern=/^(.+?) (\d+):(\d+)(?:-(\d+)(?::(\d+))?)?$/;
function checkRef(ref){
  const m=String(ref).match(refPattern);
  assert.ok(m,'Malformed Scripture ref: '+ref);
  assert.ok(bookNames.has(m[1]),'Unknown book in '+ref);
  assert.ok(+m[2]>=1 && +m[3]>=1 && (!m[4]||+m[4]>=1),'Invalid reference '+ref);
}
let released=0, quarantined=0;
for(const [ref,words] of Object.entries(extra.originalWords)){
  checkRef(ref);assert.ok(Array.isArray(words));
  const seen=new Set();
  for(const w of words){
    assert.ok(['Greek','Hebrew','Aramaic'].includes(w.language),'Unrecognized language');
    assert.match(w.strong,/^[GH]\d+$/,'Strong identifier shape');
    assert.equal(w.strong[0],w.language==='Greek'?'G':'H','Strong prefix language');
    assert.ok(w.original && w.transliteration && w.glossEn && w.glossZh && w.source,'Unattributed lexical entry');
    const key=w.strong+'|'+w.original;
    assert.ok(!seen.has(key),'Duplicate lexical entry: '+ref+' '+key);seen.add(key);
    if(w.verification==='review-required')quarantined++;else released++;
  }
}
for(const [ref,refs] of Object.entries(extra.crossReferences)){
  checkRef(ref);assert.ok(Array.isArray(refs));
  assert.equal(refs.length,new Set(refs).size,'Duplicate crossreference '+ref);
  for(const target of refs){checkRef(target);assert.notEqual(ref,target,'Self link');}
}
assert.ok(read('app.js').includes("words.filter(w=>w.verification!=='review-required')"),'Quarantine guard required');
assert.ok(read('service-worker.js').includes("'./data/study_batch4.json'"),'Supplement must be offline cached');
assert.ok(read('app.js').includes('const seen=new Set(existing.map('),'Baseline index cannot be overwritten');
assert.ok(read('app.js').includes("voiceForWord(word)"),'Voice selection remains conditional');
console.log('PASS verified-data structure, refs, dedupe, lexical quarantine, licensing separation',{released,quarantined,baseRefs:Object.keys(base.crossReferences).length,addonRefs:Object.keys(extra.crossReferences).length});

// ---- Batch 6: Scripture-index additions (people, places, parables) ----
{
  const add=JSON.parse(read('data/study_batch6.json'));
  const cuvs=JSON.parse(read('data/cuvs_local.json'));
  const byBook=new Map(books.map(b=>[b.english,b]));
  const alias={Psalm:'Psalms'};
  const textOf=new Map(cuvs.map(b=>[b.english,new Map(b.chapters.filter(c=>c.verified&&c.verses?.length).map(c=>[c.chapter,c.verses]))]));
  // "Book C:V", "Book C:V-V", "Book C:V-C:V"
  const full=/^(.+?) (\d+):(\d+)(?:-(?:(\d+):)?(\d+))?$/;
  function passage(ref){
    const m=String(ref).match(full);assert.ok(m,'Batch 6 malformed ref: '+ref);
    const book=alias[m[1]]||m[1];const meta=byBook.get(book);assert.ok(meta,'Batch 6 unknown book: '+ref);
    const c1=+m[2],v1=+m[3],c2=m[4]?+m[4]:c1,v2=m[5]?+m[5]:v1;
    assert.ok(c1>=1&&c2>=c1&&c2<=meta.chapters,'Batch 6 chapter out of range: '+ref);
    assert.ok(c2>c1||v2>=v1,'Batch 6 reversed range: '+ref);
    const chapters=textOf.get(book);let text='',checkable=true;
    for(let c=c1;c<=c2;c++){
      const verses=chapters?.get(c);if(!verses){checkable=false;continue;}
      const max=Math.max(...verses.map(v=>v.verse));
      const from=c===c1?v1:1,to=c===c2?v2:max;
      assert.ok(to<=max,'Batch 6 verse beyond chapter end ('+max+'): '+ref);
      text+=verses.filter(v=>v.verse>=from&&v.verse<=to).map(v=>v.text).join('');
    }
    return {checkable,text:text.replace(/\s+/g,'')};
  }
  const baseNames=new Set([...base.people.map(p=>p.name),...base.places.map(p=>p.name),...base.parables.map(p=>p.titleEn)]);
  const seen=new Set();
  let nameChecks=0,manualChecks=0;
  for(const [kind,list] of [['person',add.people],['place',add.places]]){
    for(const item of list){
      assert.ok(item.name&&item.zh&&item.refs?.length&&item.source==='SCRIPTURE','Batch 6 incomplete '+kind+': '+item.name);
      assert.ok(kind==='person'?item.role:(item.type&&item.note),'Batch 6 missing description: '+item.name);
      assert.ok(!baseNames.has(item.name)&&!seen.has(kind+item.name),'Batch 6 duplicate '+kind+': '+item.name);seen.add(kind+item.name);
      const zh=item.zh.replace(/\s+/g,'');
      const found=item.refs.map(passage).filter(p=>p.checkable);
      if(found.length){
        assert.ok(found.some(p=>p.text.includes(zh)),'Batch 6 CUVS name not found in cited passages: '+item.name+' / '+item.zh);
      }else{
        // All cited chapters load from the Reader's online CUVS fallback; require a recorded manual check.
        assert.ok(item.zhCheck?.ref&&item.zhCheck?.source&&item.refs.some(r=>{const a=r.match(full),b=item.zhCheck.ref.match(full);return a&&b&&a[1]===b[1]&&a[2]===b[2];}),'Batch 6 '+kind+' needs a local CUVS passage or a recorded zhCheck: '+item.name);
        manualChecks++;
      }
      if(found.length)nameChecks++;
      if(item.geo){
        assert.ok(Array.isArray(item.geo)&&item.geo.length===2,'Batch 6 geo shape: '+item.name);
        const [lat,lon]=item.geo;assert.ok(lat>25&&lat<45&&lon>10&&lon<50,'Batch 6 geo outside the biblical world: '+item.name);
        assert.ok(/approximate/i.test(item.note),'Plotted place must say its point is approximate: '+item.name);
      }
    }
  }
  for(const p of add.parables){
    assert.ok(p.titleZh&&p.titleEn&&p.theme&&p.refs?.length&&p.source==='SCRIPTURE','Batch 6 incomplete parable: '+p.titleEn);
    assert.ok(!baseNames.has(p.titleEn)&&!seen.has('parable'+p.titleEn),'Batch 6 duplicate parable: '+p.titleEn);seen.add('parable'+p.titleEn);
    p.refs.forEach(passage);
  }
  assert.ok(read('service-worker.js').includes("'./data/study_batch6.json'"),'Batch 6 must be offline cached');
  assert.ok(read('app.js').includes("fetchJSON('data/study_batch6.json')"),'Batch 6 must be loaded by the app');
  console.log('PASS batch 6 Scripture index',{people:add.people.length,places:add.places.length,parables:add.parables.length,cuvsNameChecks:nameChecks,recordedChecks:manualChecks,plotted:add.places.filter(p=>p.geo).length});
}
