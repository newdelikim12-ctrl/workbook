const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const html=fs.readFileSync(path.join(__dirname,'../index.html'),'utf8');
const scripts=[...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)].map(m=>m[1]);
const app=scripts.find(s=>s.includes('const APP_VERSION='));
function setup(initial={},failure=''){
  const data=new Map(Object.entries(initial)), writes=[],alerts=[],timers=[];
  const context=vm.createContext({
    localStorage:{
      getItem(k){if(failure==='read')throw Error('denied');return data.get(k)??null;},
      setItem(k,v){if(failure==='write')throw Error('quota');data.set(k,v);writes.push(k);},
      removeItem(k){if(failure==='write')throw Error('quota');data.delete(k);}
    },
    alert:m=>alerts.push(m),setTimeout:fn=>{timers.push(fn);return timers.length;},clearTimeout(){},
    window:{addEventListener(){}},document:{addEventListener(){},getElementById(){return null;}},
    invalidateWordIndex(){},showToast(){},console
  });
  vm.runInContext(app.slice(app.indexOf('// Storage access'),app.indexOf('// ===== 앱 자체 확인창')),context);
  vm.runInContext(app.slice(app.indexOf('function normalizeHeadword('),app.indexOf('function duplicate(')),context);
  return {data,writes,alerts,timers,context,run:s=>vm.runInContext(s,context)};
}
test('all inline scripts and service worker have valid syntax',()=>{
  scripts.forEach(s=>new vm.Script(s));
  new vm.Script(fs.readFileSync(path.join(__dirname,'../sw.js'),'utf8'));
});
test('fresh installation creates a usable default deck',()=>{
  const s=setup();assert.equal(s.run('decks.length'),1);assert.equal(s.run('words.length'),0);
});
test('malformed JSON is backed up and does not prevent startup',()=>{
  const s=setup({decks:'{broken',words:'[broken',stats:'null',dupes:'{}',recentDeckIds:'42'});
  assert.equal(s.run('words.length'),0);assert.equal(s.data.get('decks.recovery'),'{broken');
  s.timers.forEach(fn=>fn());assert.equal(s.run('storageWarningShown'),true);assert.deepEqual(s.alerts,[]);
});
test('wrong shapes are normalized while valid fields are preserved',()=>{
  const raw=JSON.stringify([null,{id:'a',name:42,words:[null,{eng:'cat',kor:'고양이',note:4,example:9,custom:7}],stats:[],dupes:[{eng:'cat',sheets:null}]},{id:'a',words:'bad'}]);
  const s=setup({decks:raw,activeDeckId:'missing'});
  assert.equal(s.run('decks.length'),2);assert.equal(s.run('activeDeckId'),'a');
  assert.equal(s.run('words[0].custom'),7);assert.equal(s.run('words[0].example'),'');
  assert.equal(s.run('dupes[0].sheets.length'),0);assert.notEqual(s.run('decks[0].id'),s.run('decks[1].id'));
  assert.equal(s.data.get('decks.recovery'),raw);
});
test('unavailable storage does not crash initialization',()=>{
  const s=setup({},'read');assert.equal(s.run('decks.length'),1);
  s.timers.forEach(fn=>fn());assert.equal(s.run('storageWarningShown'),true);assert.deepEqual(s.alerts,[]);
});
test('failed migration retains legacy data and queues one nonmodal warning',()=>{
  const raw=JSON.stringify([{eng:'cat',kor:'고양이'}]);
  const s=setup({words:raw},'write');assert.equal(s.data.get('words'),raw);
  assert.equal(s.run('_writeDecks()'),false);assert.equal(s.timers.length,1);
  s.timers.forEach(fn=>fn());assert.equal(s.run('storageWarningShown'),true);assert.deepEqual(s.alerts,[]);
});
test('failed recovery backup blocks overwriting damaged original',()=>{
  const s=setup({decks:'broken'},'write');
  assert.equal(s.run('blockedStorageKeys.has("decks")'),true);assert.equal(s.data.get('decks'),'broken');
});
test('identical saves do not write again; changed data still saves',()=>{
  const s=setup();s.run('_writeDecks()');const n=s.writes.length;
  assert.equal(s.run('_writeDecks()'),true);assert.equal(s.writes.length,n);
  s.run('words.push({eng:"cat",kor:"고양이"});_writeDecks()');assert.equal(s.writes.length,n+1);
});
test('invalid deck switch leaves state untouched',()=>{
  const s=setup();const id=s.run('activeDeckId');
  vm.runInContext(app.slice(app.indexOf('function switchDeck('),app.indexOf('\n}',app.indexOf('function switchDeck('))+2),s.context);
  assert.equal(s.run('switchDeck("missing")'),false);assert.equal(s.run('activeDeckId'),id);
});
test('bulk add rejects existing and same-batch case-insensitive duplicates',()=>{
  const s=setup();s.run('words.push({eng:"cat",kor:"고양이"})');
  const rows=[['CAT','고양이'],['dog','개'],['Dog','강아지'],['bird','새'],['','빈칸']].map(([eng,kor])=>({querySelector:q=>({value:q==='.bulkEng'?eng:q==='.bulkKor'?kor:''})}));
  Object.assign(s.context,{saveOnly(){return true;},render(){},playSound(){},addBulkRow(){}});
  s.context.document.querySelectorAll=()=>rows;s.context.document.getElementById=()=>({innerHTML:''});
  vm.runInContext(app.slice(app.indexOf('function bulkAdd('),app.indexOf('function parseCsv(')),s.context);
  s.run('bulkAdd()');assert.equal(s.run('words.map(w=>w.eng).join(",")'),'cat,dog,bird');
});

test('multiple examples and structured notes survive save and reopen',()=>{
  const original=[{eng:'test',kor:'시험',example:['First.','Second.'],note:[{eng:'take a test',kor:'시험을 보다'}]}];
  const s=setup({decks:JSON.stringify([{id:'a',name:'A',words:original,stats:{},dupes:[]}]),activeDeckId:'a'});
  s.run('saveDecks()');
  const again=setup(Object.fromEntries(s.data));
  assert.deepEqual(JSON.parse(again.run('JSON.stringify(words[0].example)')),original[0].example);
  assert.deepEqual(JSON.parse(again.run('JSON.stringify(words[0].note)')),original[0].note);
});
test('refresh never recreates recovery decks or replays old snapshots',()=>{
  const original=JSON.stringify([{id:'a',name:'A',words:[{eng:'cat',kor:'옛 뜻',example:['old one','old two']}]}]);
  const current=JSON.stringify([{id:'a',name:'A',words:[{eng:'cat',kor:'수정한 뜻\n둘째 줄',example:['new one','new two'],note:[{eng:'kitten',kor:'새끼 고양이'}]},{eng:'dog',kor:'개'}]}]);
  let state={decks:current,'decks.recovery':original,'words.recovery':JSON.stringify([{eng:'old',kor:'옛 단어'}]),activeDeckId:'a'};
  for(let i=0;i<5;i++){
    const s=setup(state);
    assert.equal(s.run('decks.length'),1);
    assert.equal(s.run('words[0].kor'),'수정한 뜻\n둘째 줄');
    assert.equal(s.run('words[0].example.join("|")'),'new one|new two');
    assert.equal(s.run('words[0].note[0].eng'),'kitten');
    assert.equal(s.run('words.length'),2);
    s.run('flushDecks()');s.timers.forEach(fn=>fn());
    assert.equal(s.run('storageWarningShown'),false);assert.deepEqual(s.alerts,[]);
    assert.equal(s.data.get('decks.recovery'),original);
    state=Object.fromEntries(s.data);
  }
});
test('existing recovery deck data stays intact, and deleting it stays deleted',()=>{
  const raw=JSON.stringify([{id:'a',name:'A',words:[]},{id:'recovery_decks_123_0',name:'복구 사본 · A',words:[{eng:'cat',kor:'고양이',example:['one','two']}]}]);
  const s=setup({decks:raw,'decks.recovery':raw,activeDeckId:'a'});
  assert.equal(s.run('decks[1].words[0].example.length'),2);
  s.run('decks.splice(1,1);saveDecks()');
  const again=setup(Object.fromEntries(s.data));assert.equal(again.run('decks.length'),1);
});
test('stale unchanged window cannot erase newer words; conflicting edits are preserved separately',()=>{
  const s=setup();
  const latest=JSON.parse(s.data.get('decks'));latest[0].words.push({eng:'new',kor:'새 단어'});
  const raw=JSON.stringify(latest);s.data.set('decks',raw);
  s.run('flushDecks()');assert.equal(s.data.get('decks'),raw);
  assert.ok(![...s.data.keys()].some(k=>k.startsWith('workbook.unsaved.')));
  s.run('words.push({eng:"local",kor:"이 창의 단어"})');
  assert.equal(s.run('saveDecks()'),false);assert.equal(s.data.get('decks'),raw);
  const key=[...s.data.keys()].find(k=>k.startsWith('workbook.unsaved.'));
  assert.equal(JSON.parse(s.data.get(key))[0].words[0].eng,'local');
});
test('user edits persist immediately without running timers',()=>{
  const s=setup();s.run('words.push({eng:"now",kor:"지금"});saveDeckData()');
  assert.equal(JSON.parse(s.data.get('decks'))[0].words[0].eng,'now');
});
test('sheet reload retains all saved examples and does not remove manually added words',()=>{
  const s=setup();Object.assign(s.context,{saveOnly(){return true;},render(){}});
  vm.runInContext(app.slice(app.indexOf('function parseCsv('),app.indexOf('// ===== 중복 단어 기록')),s.context);
  vm.runInContext(app.slice(app.indexOf('function exList('),app.indexOf('function showExample(')),s.context);
  s.run('words.push({eng:"cat",kor:"고양이",example:["local one","local two"]},{eng:"manual",kor:"직접 추가"});addFromCsvText("cat,고양이,sheet example","Sheet")');
  assert.equal(s.run('words.length'),2);assert.equal(s.run('words[0].example.join("|")'),'local one|local two|sheet example');
  s.run('addFromCsvText("cat,고양이,sheet example","Sheet")');assert.equal(s.run('words[0].example.length'),3);
});

function cardDisplaySetup(wordRecords=[],initial){
  const s=setup(initial||{decks:JSON.stringify([{id:'a',name:'A',words:wordRecords,stats:{},dupes:[]}]),activeDeckId:'a'});
  const elements=new Map(),requests=[];
  const element=id=>{
    if(!elements.has(id)){
      const classes=new Set();
      elements.set(id,{innerHTML:'',innerText:'',style:{},scrollTop:0,
        classList:{contains:name=>classes.has(name),add:name=>classes.add(name),remove:name=>classes.delete(name),
          toggle(name,force){const show=force===undefined?!classes.has(name):force;if(show)classes.add(name);else classes.delete(name);return show;}}});
    }
    return elements.get(id);
  };
  const unexpectedFetch=url=>{requests.push(url);throw Error('Card display must not request generated information');};
  Object.assign(s.context,{currentIndex:-1,cardHistory:[],recentSeen:[],cardDir:'e2k',bothMode:false,lastMode:'all',
    autoPlay:false,autoSpeak:false,flipSpeak:false,autoPlaySpeed:3,fetch:unexpectedFetch,fetchT:unexpectedFetch,
    stopPronunciation(){},fitCardExample(){},updateSearchNotes(){},playSound(){},icon:()=>'',startCardTimer(){},updateBothModeBtn(){},updateCardDirBtn(){},
    updateAutoSpeakBtn(){},updateAutoPlayBtn(){},updateSpeakBtns(){},updateCardUndoBtn(){}});
  s.context.document.getElementById=element;
  for(const [start,end] of [
    ['function escapeHtml(','// 캐시 무효화 파라미터 추가'],
    ['function exList(','function openNaverExample('],
    ['function showWord(','function updateBothModeBtn('],
    ['function toggleCardDir(','function updateCardDirBtn('],
    ['function showCardActions(','// ===== 내 메모'],
    ['function renderCardNote(','function addNoteRow('],
    ['function cardClick(',"// ===== '오답노트' 단어장 자동 수집"]
  ]){
    const from=app.indexOf(start),to=app.indexOf(end,from);
    assert.ok(from>=0&&to>from,'Missing card display source boundary: '+start);
    vm.runInContext(app.slice(from,to),s.context);
  }
  return {...s,element,requests};
}
test('revealing cards without saved examples generates no roots, base forms, relations or requests',()=>{
  const s=cardDisplaySetup([{eng:'gregarious',kor:'사교적인'},{eng:'aggregating',kor:'모으는 중'},{eng:'go over',kor:'검토하다'}]);
  for(let i=0;i<3;i++){
    s.run('showWord(words['+i+'],'+i+');cardClick()');
    assert.equal(s.element('card').classList.contains('revealed'),true);
    assert.equal(s.element('cardExample').style.display,'none');
    assert.equal(s.element('cardExample').innerHTML,'');
    assert.equal(s.element('cardNote').style.display,'none');
  }
  assert.deepEqual(s.requests,[]);
});
test('cards show all saved legacy and multiple examples as escaped text without generated footer controls',()=>{
  const s=cardDisplaySetup([
    {eng:'gregarious',kor:'사교적인',example:'My own example.'},
    {eng:'aggregating',kor:'모으는 중',example:['Keep my first example.','<img src=x onerror="bad()"> & my second example.']}
  ]);
  s.run('showWord(words[0],0);cardClick()');
  assert.equal(s.element('cardExample').style.display,'block');
  assert.ok(s.element('cardExample').innerHTML.includes('My own example.'));
  s.run('showWord(words[1],1);cardClick()');
  const rendered=s.element('cardExample').innerHTML;
  assert.equal((rendered.match(/class="card-ex"/g)||[]).length,2);
  assert.ok(rendered.includes('Keep my first example.'));
  assert.ok(rendered.includes('&lt;img src=x onerror=&quot;bad()&quot;&gt; &amp; my second example.'));
  assert.doesNotMatch(rendered,/<(?:a|button|img)\b|어원|어근|원형 후보|유의·반의/);
  assert.deepEqual(s.requests,[]);
});
test('switching cards and concealing answers clears old examples without changing saved content',()=>{
  const s=cardDisplaySetup([{eng:'first',kor:'첫째',example:['First saved example.','Second saved example.']},{eng:'gregarious',kor:'사교적인'}]);
  const before=s.run('JSON.stringify(words)');
  s.run('showWord(words[0],0);cardClick()');
  assert.ok(s.element('cardExample').innerHTML.includes('First saved example.'));
  s.run('cardClick()');
  assert.equal(s.element('cardExample').style.display,'none');
  assert.equal(s.element('cardExample').innerHTML,'');
  s.run('showWord(words[1],1);cardClick()');
  assert.equal(s.element('cardExample').style.display,'none');
  assert.equal(s.element('cardExample').innerHTML,'');
  assert.equal(s.run('JSON.stringify(words)'),before);
});
test('display direction and answer toggles preserve every saved example and confusing-word note through reload',()=>{
  const original={eng:'gregarious',kor:'사교적인',example:['My first saved sentence.','My second saved sentence.'],
    note:[{eng:'egregious',kor:'지독한·터무니없는'},{eng:'aggregate',kor:'한데 모으다'}]};
  const s=cardDisplaySetup([original]),before=s.run('JSON.stringify(words)');
  s.run('showWord(words[0],0);toggleBothMode()');
  assert.equal(s.element('cardExample').style.display,'block');
  assert.ok(s.element('cardNote').innerHTML.includes('egregious'));
  assert.ok(s.element('cardNote').innerHTML.includes('한데 모으다'));
  s.run('cardClick()');
  assert.equal(s.element('cardNote').style.display,'none');
  s.run('cardClick();toggleCardDir()');
  assert.equal(s.element('front').innerText,'사교적인');
  assert.equal(s.element('back').innerText,'gregarious');
  assert.equal(s.element('cardNote').style.display,'inline-block');
  assert.ok(s.element('cardExample').innerHTML.includes('My second saved sentence.'));
  s.run('toggleBothMode()');
  assert.equal(s.element('cardExample').style.display,'none');
  assert.equal(s.element('cardNote').style.display,'none');
  s.run('flushDecks()');
  assert.equal(s.run('JSON.stringify(words)'),before);
  const reopened=cardDisplaySetup([],Object.fromEntries(s.data));
  reopened.run('showWord(words[0],0);cardClick()');
  assert.deepEqual(JSON.parse(reopened.run('JSON.stringify(words[0].example)')),original.example);
  assert.deepEqual(JSON.parse(reopened.run('JSON.stringify(words[0].note)')),original.note);
  assert.ok(reopened.element('cardExample').innerHTML.includes('My first saved sentence.'));
  assert.ok(reopened.element('cardExample').innerHTML.includes('My second saved sentence.'));
  assert.ok(reopened.element('cardNote').innerHTML.includes('egregious'));
  assert.ok(reopened.element('cardNote').innerHTML.includes('aggregate'));
  assert.deepEqual([...s.requests,...reopened.requests],[]);
});

function installEditHelpers(s){
  s.context.render=()=>{};
  vm.runInContext(app.slice(app.indexOf('function saveOnly('),app.indexOf('function duplicate(')),s.context);
  vm.runInContext(app.slice(app.indexOf('function exList('),app.indexOf('function showExample(')),s.context);
  vm.runInContext(app.slice(app.indexOf('function noteList('),app.indexOf('function addNoteRow(')),s.context);
}
test('failed word edits restore all fields including multiple examples and missing properties',()=>{
  const s=setup();installEditHelpers(s);
  s.run('words.push({eng:"cat",kor:"고양이",example:["one","two"],note:[{eng:"kitten",kor:"새끼"}]});saveOnly()');
  const disk=s.data.get('decks');
  s.context.localStorage.setItem=()=>{throw Error('quota');};
  assert.equal(s.run('persistWordEdit(words[0],"dog","개",["new"])'),false);
  assert.equal(s.run('words[0].eng'),'cat');assert.equal(s.run('words[0].kor'),'고양이');
  assert.equal(s.run('words[0].example.join("|")'),'one|two');assert.equal(s.data.get('decks'),disk);
  s.run('words.push({eng:"bird",kor:"새"})');
  assert.equal(s.run('persistWordEdit(words[1],"bird","새",["new"])'),false);
  assert.equal(s.run('Object.hasOwn(words[1],"example")'),false);
});
test('conflicting edits roll back memory without overwriting newer disk data',()=>{
  const s=setup();installEditHelpers(s);s.run('words.push({eng:"cat",kor:"고양이",example:"old"});saveOnly()');
  const latest=JSON.parse(s.data.get('decks'));latest[0].words[0].example='other tab';const raw=JSON.stringify(latest);s.data.set('decks',raw);
  assert.equal(s.run('persistWordEdit(words[0],"cat","고양이",["unsaved"])'),false);
  assert.equal(s.run('words[0].example'),'old');assert.equal(s.data.get('decks'),raw);
});
test('a failed conflict backup retains the edit draft in memory without opening a dialog',()=>{
  const s=setup();installEditHelpers(s);
  s.run('words.push({eng:"cat",kor:"고양이",example:"old"});saveOnly()');
  const latest=JSON.parse(s.data.get('decks'));latest[0].words[0].example='other tab';
  const raw=JSON.stringify(latest);s.data.set('decks',raw);
  const write=s.context.localStorage.setItem;
  s.context.localStorage.setItem=(key,value)=>{
    if(key.startsWith('workbook.unsaved.'))throw Error('quota');
    write(key,value);
  };
  assert.equal(s.run('persistWordEdit(words[0],"cat","고양이",["unsaved"])'),false);
  assert.equal(s.run('words[0].example'),'old');assert.equal(s.data.get('decks'),raw);
  assert.equal(JSON.parse(s.run('_conflictCandidate'))[0].words[0].example,'unsaved');
  assert.equal(s.run('_conflictBackedUp'),false);
  s.timers.forEach(fn=>fn());
  assert.equal(s.run('storageWarningShown'),false);assert.deepEqual(s.alerts,[]);
  s.context.localStorage.setItem=write;
  assert.equal(s.run('persistWordEdit(words[0],"cat","고양이",["unsaved"])'),false);
  assert.equal(s.data.get('decks'),raw);
  assert.equal(s.run('_conflictBackedUp'),true);
  assert.equal(s.data.get(s.run('_conflictKey')),s.run('_conflictCandidate'));
});
test('successful word edits persist and remain after reopening',()=>{
  const s=setup();installEditHelpers(s);s.run('words.push({eng:"cat",kor:"고양이"});saveOnly()');
  assert.equal(s.run('persistWordEdit(words[0],"cat","새 뜻",["first","second"])'),true);
  const again=setup(Object.fromEntries(s.data));assert.equal(again.run('words[0].example.join("|")'),'first|second');assert.equal(again.run('words[0].kor'),'새 뜻');
});

function audioSetup(state='suspended',options={}){
  const instances=[],listeners={},played=[];
  const param=()=>({value:0,setValueAtTime(){},exponentialRampToValueAtTime(){},linearRampToValueAtTime(){}});
  class AudioContext{
    constructor(){this.state=state;this.currentTime=10;this.destination={};this.resumes=0;this.requests=[];instances.push(this);}
    createGain(){return {gain:param(),connect(){}};}
    createDynamicsCompressor(){return {threshold:param(),knee:param(),ratio:param(),attack:param(),release:param(),connect(){}};}
    createOscillator(){return {frequency:param(),connect(){},start:()=>played.push(this.state),stop(){}};}
    resume(){this.resumes++;return new Promise((resolve,reject)=>{
      const request={finish:()=>{this.state='running';resolve();},fail:()=>reject(Error('blocked'))};
      this.requests.push(request);this.finish=request.finish;this.fail=request.fail;
    });}
  }
  const document={hidden:!!options.hidden,addEventListener:(name,fn)=>listeners[name]=fn};
  const globals={window:{AudioContext,addEventListener:(name,fn)=>listeners[name]=fn},safeStorage:{getItem:()=>null},document};
  if(Object.hasOwn(options,'navigator'))globals.navigator=options.navigator;
  const context=vm.createContext(globals);
  vm.runInContext(app.slice(app.indexOf('// ===== 효과음'),app.indexOf('function applyTheme(')),context);
  return {instances,listeners,played,document,run:s=>vm.runInContext(s,context)};
}
test('effects wait for mobile audio resume before scheduling sound',async()=>{
  const s=audioSetup();const pending=s.run('playSound("tap")');
  assert.equal(s.played.length,0);s.instances[0].finish();await pending;
  assert.deepEqual(s.played,['running']);
});
test('delayed audio unlock drops stale cues and immediately accepts a fresh gesture',async()=>{
  const s=audioSetup();
  s.run('let now=0; Date.now=()=>now');
  const pending=s.run('playSound("next")');
  s.run('now=401');s.instances[0].finish();await pending;
  assert.equal(s.played.length,0);
  await s.run('playSound("next")');assert.ok(s.played.length>0);
});
test('tiny repeated controls are debounced without swallowing a different gesture or a later press',async()=>{
  const s=audioSetup('running');
  for(const name of ['format','select','clear','zoom']){
    const before=s.played.length;
    await s.run(`playSound("${name}")`);
    const expected=s.played.length;assert.ok(expected>before);
    await s.run(`playSound("${name}")`);assert.equal(s.played.length,expected);
    s.instances[0].currentTime+=0.05;
    await s.run(`playSound("${name}")`);assert.ok(s.played.length>expected);
    assert.ok(s.run('activeEffects.size')<=4);
  }
});
test('interrupted audio resumes and concurrent effects share the request',async()=>{
  const s=audioSetup('interrupted');const first=s.run('playSound("tap")'),second=s.run('playSound("tap")');
  assert.equal(s.instances[0].resumes,1);s.instances[0].finish();await Promise.all([first,second]);
  assert.deepEqual(s.played,['running','running']);
});
test('milestones and quick card gestures each schedule their own effects',async()=>{
  const s=audioSetup('running');await s.run('playSound("milestone")');
  const milestoneVoices=s.played.length;
  await s.run('playSound("tap")');assert.equal(s.played.length,milestoneVoices);
  s.instances[0].currentTime+=0.020;
  await s.run('playSound("flip")');assert.ok(s.played.length>milestoneVoices);
  const flipVoices=s.played.length;
  s.instances[0].currentTime+=0.020;
  await s.run('playSound("fold")');assert.ok(s.played.length>flipVoices);
});
test('a burst of deliberate effects plays each cue and keeps overlapping effects bounded',async()=>{
  const s=audioSetup('running');
  for(let i=0;i<10;i++){
    const before=s.played.length;
    await s.run('playSound("correct")');assert.ok(s.played.length>before);
  }
  assert.ok(s.run('activeEffects.size')<=4);
});
test('failed audio resume stays retryable without rejecting button handlers',async()=>{
  const s=audioSetup();const first=s.run('playSound("tap")');s.instances[0].fail();await first;
  assert.equal(s.played.length,0);const second=s.run('playSound("tap")');
  assert.equal(s.instances[0].resumes,2);s.instances[0].finish();await second;assert.equal(s.played.length,1);
});
test('muting during audio resume prevents delayed playback',async()=>{
  const s=audioSetup();const pending=s.run('playSound("tap")');s.run('soundOn=false');s.instances[0].finish();await pending;
  assert.equal(s.played.length,0);
});
test('closed audio context is replaced and effects work again',async()=>{
  const s=audioSetup('running');await s.run('playSound("tap")');s.instances[0].state='closed';await s.run('playSound("tap")');
  assert.equal(s.instances.length,2);assert.deepEqual(s.played,['running','running']);
});
test('only a foreground gesture unlocks audio; returning to the app stays silent',async()=>{
  const s=audioSetup();const first=s.listeners.pointerdown({type:'pointerdown'});s.instances[0].finish();await first;
  s.instances[0].state='interrupted';s.listeners.visibilitychange();assert.equal(s.instances[0].resumes,1);
  const second=s.listeners.touchend({type:'touchend'});assert.equal(s.instances[0].resumes,2);
  s.instances[0].finish();await second;assert.equal(s.played.length,0);
  s.run('soundOn=false');s.instances[0].state='suspended';s.listeners.touchend({type:'touchend'});assert.equal(s.instances[0].resumes,2);
});
test('an iOS release gesture retries a blocked resume on the same context',async()=>{
  const s=audioSetup();const blocked=s.run('resumeAudio(getCtx())');
  assert.equal(s.instances[0].resumes,1);
  const released=s.listeners.pointerup({type:'pointerup'});
  assert.equal(s.instances.length,1);assert.equal(s.instances[0].resumes,2);
  s.instances[0].requests[1].finish();await released;
  await s.run('playSound("tap")');assert.deepEqual(s.played,['running']);
  s.instances[0].requests[0].finish();await blocked;
});
test('hidden apps neither request audio resume nor schedule effects',async()=>{
  const s=audioSetup('suspended',{hidden:true});
  await s.run('playSound("tap")');s.listeners.pointerup({type:'pointerup'});
  assert.equal(s.instances.length,0);assert.equal(s.played.length,0);
  s.document.hidden=false;s.listeners.visibilitychange();assert.equal(s.instances.length,0);
});
test('effects awaiting resume are discarded after the app goes into the background',async()=>{
  const s=audioSetup();const pending=s.run('playSound("tap")');
  s.document.hidden=true;s.listeners.visibilitychange();
  s.document.hidden=false;s.listeners.visibilitychange();
  assert.equal(s.instances[0].resumes,1);
  const released=s.listeners.pointerup({type:'pointerup'});assert.equal(s.instances[0].resumes,2);
  s.instances[0].requests[1].finish();await released;
  s.instances[0].requests[0].finish();await pending;
  assert.equal(s.played.length,0);
  await s.run('playSound("tap")');assert.deepEqual(s.played,['running']);
});
test('effects awaiting resume stay silent while the document is hidden',async()=>{
  const s=audioSetup();const pending=s.run('playSound("tap")');
  s.document.hidden=true;s.instances[0].finish();await pending;
  assert.equal(s.played.length,0);
});
test('initial pageshow preserves a user sound but history restoration drops stale effects',async()=>{
  const s=audioSetup();const initial=s.run('playSound("tap")');
  s.listeners.pageshow({persisted:false});s.instances[0].finish();await initial;
  assert.deepEqual(s.played,['running']);
  s.instances[0].state='suspended';const restored=s.run('playSound("tap")');
  s.listeners.pageshow({persisted:true});s.instances[0].finish();await restored;
  assert.deepEqual(s.played,['running']);
});
test('audio recovery preserves the browser audio category and other media',async()=>{
  const categories=[];const audioSession={set type(value){categories.push(value);}};
  const s=audioSetup('suspended',{navigator:{audioSession}});
  const pending=s.listeners.click({type:'click'});s.instances[0].finish();await pending;
  await s.run('playSound("tap")');assert.deepEqual(s.played,['running']);assert.deepEqual(categories,[]);
});

function speechSetup({supported=true,paused=false}={}){
  const utterances=[],calls=[],timers=[];let inGesture=false;
  class SpeechSynthesisUtterance{
    constructor(text){this.text=text;utterances.push(this);}
  }
  const speechSynthesis={paused,cancel(){calls.push('cancel');},resume(){calls.push('resume');this.paused=false;},speak(utterance){
    assert.equal(inGesture,true,'speech must be queued before the user gesture ends');calls.push(utterance);
  }};
  const window=supported?{speechSynthesis}:{};
  const context=vm.createContext({window,speechSynthesis,SpeechSynthesisUtterance,console,
    setTimeout:fn=>{timers.push(fn);return timers.length;},clearTimeout(){},
    currentIndex:0,words:[{eng:'cat',kor:'고양이'}],cardDir:'e2k',speakMode:'eng',
    safeStorage:{setItem(){}},updateSpeakBtns(){},alert(){}});
  vm.runInContext(app.slice(app.indexOf('// ===== 음성 읽기'),app.indexOf('function updateSpeakBtns(')),context);
  const run=s=>vm.runInContext(s,context);
  return {utterances,calls,timers,speechSynthesis,run,gesture(s){
    inGesture=true;try{return run(s);}finally{inGesture=false;}
  }};
}
test('word and text speech are queued while the initiating gesture is active',()=>{
  const s=speechSetup();s.gesture('speakWord()');
  assert.equal(s.calls[0],'cancel');assert.equal(s.calls[1].text,'cat');assert.equal(s.calls[1].lang,'en-US');
  s.gesture('speakText("hello")');
  assert.equal(s.calls[2],'cancel');assert.equal(s.calls[3].text,'hello');assert.equal(s.calls[3].lang,'en-US');
  assert.equal(s.timers.length,0);
});
test('paused speech resumes and both languages are queued in card order',()=>{
  const s=speechSetup({paused:true});s.gesture('speakWord("both")');
  assert.equal(s.calls[0],'cancel');assert.equal(s.calls[1],'resume');
  assert.deepEqual(s.calls.slice(2).map(u=>[u.text,u.lang]),[['cat','en-US'],['고양이','ko-KR']]);
  s.run('cardDir="k2e"');s.gesture('speakWord("both")');
  assert.deepEqual(s.calls.slice(5).map(u=>[u.text,u.lang]),[['고양이','ko-KR'],['cat','en-US']]);
});
test('queued speech remains retained until end or error and canceled speech is released',()=>{
  const s=speechSetup();assert.equal(s.gesture('speakUtterances([{text:"cat",lang:"en-US"},{text:"고양이",lang:"ko-KR"}])'),true);
  assert.equal(s.run('activeUtterances.length'),2);
  s.utterances[0].onend();assert.equal(s.run('activeUtterances.length'),1);
  s.utterances[1].onerror();assert.equal(s.run('activeUtterances.length'),0);
  s.gesture('speakText("old")');const canceled=s.utterances.at(-1);
  s.gesture('speakText("new")');assert.equal(s.run('activeUtterances.length'),1);
  canceled.onend();assert.equal(s.run('activeUtterances.length'),1);
  s.utterances.at(-1).onend();assert.equal(s.run('activeUtterances.length'),0);
});
test('unsupported speech fails quietly without queuing delayed work',()=>{
  const s=speechSetup({supported:false});
  assert.equal(s.gesture('speakUtterances([{text:"cat",lang:"en-US"}])'),false);
  s.gesture('speakText("cat")');assert.equal(s.calls.length,0);assert.equal(s.timers.length,0);
});

function themeDocument(){
  const root={dataset:{},style:{}};
  const metas=Object.fromEntries(['theme-color','color-scheme'].map(name=>[name,{content:'',setAttribute(key,value){this[key]=value;}}]));
  const document={documentElement:root,querySelector:selector=>{
    const name=selector.match(/meta\[name=["']([^"']+)["']\]/)?.[1];
    return metas[name]??null;
  }};
  return {document,root,metas};
}
function assertTheme(s,isDark){
  const scheme=isDark?'dark':'light',color=isDark?'#0c0d0f':'#0b0f1b';
  assert.equal(s.root.dataset.theme,scheme);
  assert.equal(s.root.style.colorScheme,'dark');
  assert.equal(s.root.style.backgroundColor,color);
  assert.equal(s.metas['theme-color'].content,color);
  assert.equal(s.metas['color-scheme'].content,'dark');
}
function initialTheme({saved=null,systemDark=false,denied=false}={}){
  const s=themeDocument();
  const bootstrap=scripts.find(script=>script.includes('첫 화면 테마'));
  assert.ok(bootstrap,'the first-paint theme must initialize in the document head');
  assert.ok(html.indexOf('첫 화면 테마')<html.indexOf('<style'),'theme must be selected before styles render');
  const localStorage={getItem(key){assert.equal(key,'darkMode');if(denied)throw Error('denied');return saved;}};
  const window={localStorage,matchMedia:query=>{
    assert.equal(query,'(prefers-color-scheme: dark)');return {matches:systemDark};
  }};
  vm.runInContext(bootstrap,vm.createContext({localStorage,window,document:s.document}));
  return s;
}
test('saved app theme sets system UI colors before first paint and overrides the phone theme',()=>{
  assertTheme(initialTheme({saved:'1',systemDark:false}),true);
  assertTheme(initialTheme({saved:'0',systemDark:true}),false);
});
test('first launch follows the phone theme when no app preference has been saved',()=>{
  assertTheme(initialTheme({systemDark:true}),true);
  assertTheme(initialTheme({systemDark:false}),false);
});
test('unavailable storage still applies the phone theme before first paint',()=>{
  assertTheme(initialTheme({denied:true,systemDark:true}),true);
  assertTheme(initialTheme({denied:true,systemDark:false}),false);
});
test('changing app theme keeps document background and system UI metadata in sync',()=>{
  const s=themeDocument();
  const classes=new Set();
  s.document.body={classList:{
    add:name=>classes.add(name),remove:name=>classes.delete(name),contains:name=>classes.has(name),
    toggle(name,force){const active=force??!classes.has(name);if(active)classes.add(name);else classes.delete(name);return active;}
  }};
  const context=vm.createContext({document:s.document});
  vm.runInContext(app.slice(app.indexOf('function applyTheme('),app.indexOf('function toggleDark(')),context);
  vm.runInContext('applyTheme(true)',context);assertTheme(s,true);
  vm.runInContext('applyTheme(false)',context);assertTheme(s,false);
});

test('switching decks keeps restored study ranges visible and filters the same numbers',()=>{
  const deckWords=Array.from({length:30},(_,i)=>({eng:'word'+i,kor:'뜻'+i}));
  const s=setup({decks:JSON.stringify([{id:'a',name:'A',words:[]},{id:'b',name:'B',words:deckWords}]),activeDeckId:'a'});
  const elements=new Map();
  const element=id=>{
    if(!elements.has(id))elements.set(id,{value:'',style:{},classList:{remove(){}}});
    return elements.get(id);
  };
  Object.assign(s.context,{rangeMemo:{b:[11,20]},rangeFrom:null,rangeTo:null,RANGE_STEPS:[10],rangeStepIdx:0,
    lsPeeked:new Set(),lsSelected:new Set(),wlSelected:new Set(),
    stopPlayback(){},render(){},renderDeckPanel(){},renderRecentDecks(){},showCardActions(){},showTab(){},scrollStudySession(){}});
  s.context.document.getElementById=element;
  for(const [start,end] of [
    ['function clampRange(','function bulkDelete('],
    ['function restoreRangeMemo(','// ===== 음성 읽기'],
    ['function updateRangeCnt(','// ===== 학습취소'],
    ['function getDeck(','function randomMode('],
    ['function switchDeck(','function createDeck(']
  ])vm.runInContext(app.slice(app.indexOf(start),app.indexOf(end)),s.context);
  s.run('switchDeck("b")');
  assert.equal(element('rangeFrom').value,11);assert.equal(element('rangeTo').value,20);
  assert.equal(s.run('getDeck("all").map(x=>x.num).join(",")'),'11,12,13,14,15,16,17,18,19,20');
  s.run('switchDeck("a")');
  assert.equal(element('rangeFrom').value,'');assert.equal(element('rangeTo').value,'');
});

test('opening an editor during an autoplay countdown pauses completion until the dialog closes',()=>{
  const timers=new Map();let nextTimer=0,open=false,advances=0;
  const word={mastered:false};
  const context=vm.createContext({autoPlay:true,currentIndex:0,autoPlaySpeed:3,autoPlayTimer:null,
    document:{hidden:false},editIndex:-1,lsEditIndex:-1,
    clearTimeout:id=>timers.delete(id),setTimeout:(fn,ms)=>{const id=++nextTimer;timers.set(id,{fn,ms});return id;},
    anyDialogOpen:()=>open,nextCard:()=>{word.mastered=true;advances++;}});
  vm.runInContext(app.slice(app.indexOf('function scheduleAutoPlay('),app.indexOf('function toggleAutoPlay(')),context);
  const fireNext=()=>{const [id,timer]=timers.entries().next().value;timers.delete(id);timer.fn();};
  vm.runInContext('scheduleAutoPlay()',context);
  open=true;fireNext();
  assert.equal(word.mastered,false);assert.equal(advances,0);
  fireNext();assert.equal(advances,0);
  open=false;fireNext();assert.equal(advances,0);
  fireNext();assert.equal(word.mastered,true);assert.equal(advances,1);
});

function exampleFillSetup(){
  let input=Object.assign(new EventTarget(),{value:''}),complete;
  const toasts=[];
  const context=vm.createContext({_editTarget:null,Event,
    document:{getElementById:()=>input},showToast:message=>toasts.push(message),
    getExamples:()=>new Promise(resolve=>{complete=resolve;})});
  vm.runInContext(app.slice(app.indexOf('function exampleKey('),app.indexOf('function exampleVariants(')),context);
  vm.runInContext(app.slice(app.indexOf('let _exFillIdx='),app.indexOf('function cardClick(')),context);
  return {context,toasts,get input(){return input;},replace(next){input=next;},
    request:()=>vm.runInContext('exampleFill("lsEditEx","cat")',context),
    finish:()=>complete([{en:'A cat example.'}])};
}
test('pending examples do not fill another word after a list editor is reopened',async()=>{
  const s=exampleFillSetup(),old=s.input,pending=s.request();
  s.replace({value:'Dog draft.'});s.finish();await pending;
  assert.equal(old.value,'');assert.equal(s.input.value,'Dog draft.');
  assert.equal(s.toasts.some(message=>message.includes('예문을 채웠어요')),false);
});
test('pending examples preserve text entered by the user while lookup runs',async()=>{
  const s=exampleFillSetup(),pending=s.request();
  s.input.value='My own example.';s.finish();await pending;
  assert.equal(s.input.value,'My own example.');
});
test('successful examples still fill the original untouched editor',async()=>{
  const s=exampleFillSetup(),pending=s.request();
  let updates=0;
  s.input.addEventListener('input',()=>updates++);
  s.finish();await pending;
  assert.equal(updates,1);
  assert.equal(s.input.value,'A cat example.');
  assert.equal(s.toasts.some(message=>message.includes('예문을 채웠어요')),true);
});

function backupRestoreSetup(backup){
  const initialDecks=[{id:'a',name:'A',words:[{eng:'original',kor:'기존 단어',example:['Old.']}],stats:{old:1},dupes:[]},
    {id:'b',name:'B',words:[{eng:'other',kor:'다른 단어'}],stats:{},dupes:[]}];
  const s=setup({decks:JSON.stringify(initialDecks),activeDeckId:'a',recentDeckIds:'["a","b"]'});
  const toasts=[],calls={confirm:0,reset:0,render:0};
  s.context.document.getElementById=()=>({value:JSON.stringify(backup)});
  Object.assign(s.context,{currentIndex:0,showToast:message=>toasts.push(message),
    needConfirm2(){calls.confirm++;return true;},afterWordsRemoved(){calls.reset++;},resetCardView(){calls.reset++;},
    render(){calls.render++;},renderDeckPanel(){calls.render++;},renderRecentDecks(){calls.render++;}});
  s.run('editIndex=0;const beforeRestore={decks,words,stats,dupes,activeDeckId,recentDeckIds};');
  vm.runInContext(app.slice(app.indexOf('function prepareBackupRestore('),app.indexOf('function matchQ(')),s.context);
  return {...s,toasts,calls,originalDisk:s.data.get('decks'),
    assertOriginal(){
      assert.equal(s.run('decks===beforeRestore.decks&&words===beforeRestore.words&&stats===beforeRestore.stats&&dupes===beforeRestore.dupes&&activeDeckId===beforeRestore.activeDeckId&&recentDeckIds===beforeRestore.recentDeckIds'),true);
      assert.equal(s.run('currentIndex'),0);assert.equal(s.run('editIndex'),0);
      assert.equal(calls.reset,0);assert.equal(calls.render,0);
    }};
}
test('malformed full backups are rejected before confirmation or changes to memory and disk',()=>{
  const validDeck={id:'restore',name:'Restore',words:[{eng:'cat',kor:'고양이'}]};
  for(const badDeck of [null,{...validDeck,words:null},{...validDeck,words:[null]},
    {...validDeck,words:[{eng:7,kor:'고양이'}]},{...validDeck,words:[{eng:'cat',kor:42}]},
    {...validDeck,name:7},{...validDeck,stats:[]},{...validDeck,dupes:[null]}]){
    const s=backupRestoreSetup({version:2,decks:[validDeck,badDeck]});
    s.run('restoreBackup()');s.assertOriginal();
    assert.equal(s.data.get('decks'),s.originalDisk);assert.equal(s.calls.confirm,0);assert.equal(s.alerts.length,1);
  }
  const s=backupRestoreSetup({version:2,decks:[],words:[{eng:'cat',kor:'고양이'}]});
  s.run('restoreBackup()');s.assertOriginal();assert.equal(s.calls.confirm,0);
});
test('malformed legacy backups preserve all current data instead of partially restoring words',()=>{
  for(const words of [null,[null],[{eng:'cat',kor:42}],[{eng:7,kor:'고양이'}],[{eng:'cat',kor:'고양이'},null]]){
    const s=backupRestoreSetup({words});s.run('restoreBackup()');s.assertOriginal();
    assert.equal(s.data.get('decks'),s.originalDisk);assert.equal(s.calls.confirm,0);assert.equal(s.alerts.length,1);
  }
});
test('quota failures roll back both full and legacy restores without resetting the current study',()=>{
  for(const backup of [
    {version:2,decks:[{id:'restore',name:'Restore',words:[{eng:'new',kor:'새 단어'}]}]},
    {words:[{eng:'new',kor:'새 단어'}],stats:{new:1}}
  ]){
    const s=backupRestoreSetup(backup);s.context.localStorage.setItem=()=>{throw Error('quota');};
    assert.equal(s.run('restoreBackup()'),false);s.assertOriginal();
    assert.equal(s.data.get('decks'),s.originalDisk);
    assert.equal(s.toasts.some(message=>message.includes('복원했어요')),false);
  }
});
test('conflicting restores preserve newer disk data and roll back memory',()=>{
  const s=backupRestoreSetup({decks:[{id:'restore',words:[{eng:'new',kor:'새 단어'}]}]});
  const newer=JSON.parse(s.originalDisk);newer[0].words.push({eng:'other tab',kor:'다른 창'});
  const raw=JSON.stringify(newer);s.data.set('decks',raw);
  assert.equal(s.run('restoreBackup()'),false);s.assertOriginal();
  assert.equal(s.data.get('decks'),raw);assert.equal(s.toasts.some(message=>message.includes('복원했어요')),false);
});
test('valid backups retain multiple examples, structured notes and custom fields after reopening',()=>{
  const word={eng:'cat',kor:'고양이',example:['First.','Second.'],note:[{eng:'kitten',kor:'새끼 고양이'}],custom:{tag:'keep'}};
  for(const allDecks of [true,false]){
    const backup=allDecks?{decks:[{id:'restore',name:'Restore',words:[word],customDeck:{color:'blue'}}],activeDeckId:'restore'}:{words:[word],stats:{restored:2}};
    const s=backupRestoreSetup(backup);assert.equal(s.run('restoreBackup()'),true);
    const again=setup(Object.fromEntries(s.data));
    assert.deepEqual(JSON.parse(again.run('JSON.stringify(words[0].example)')),word.example);
    assert.deepEqual(JSON.parse(again.run('JSON.stringify(words[0].note)')),word.note);
    assert.deepEqual(JSON.parse(again.run('JSON.stringify(words[0].custom)')),word.custom);
    if(allDecks)assert.equal(again.run('decks[0].customDeck.color'),'blue');
    else{assert.equal(again.run('decks[1].words[0].eng'),'other');assert.equal(again.run('stats.restored'),2);}
    assert.equal(s.calls.reset,2);assert.equal(s.calls.render,3);
  }
});
test('restored deck IDs are safe and distinct and the selected deck follows its original ID',()=>{
  const s=backupRestoreSetup({decks:[
    {id:'a!',name:'First',words:[{eng:'first',kor:'첫째'}]},
    {id:'a?',name:'Second',words:[{eng:'second',kor:'둘째'}]},
    {id:'"',name:'Third',words:[]},{id:'"',name:'Fourth',words:[]}
  ],activeDeckId:'a?'});
  assert.equal(s.run('restoreBackup()'),true);
  const ids=JSON.parse(s.run('JSON.stringify(decks.map(d=>d.id))'));
  assert.equal(new Set(ids).size,4);assert.ok(ids.every(id=>/^[a-zA-Z0-9_-]+$/.test(id)));
  assert.equal(s.run('activeDeckId'),ids[1]);assert.equal(s.run('words[0].eng'),'second');
  const again=setup(Object.fromEntries(s.data));assert.equal(again.run('words[0].eng'),'second');
});

function backupExportSetup(failure=''){
  const s=setup(),box={value:''},toasts=[],timers=[],revoked=[];
  let blob,anchor,attached=false,clickedWhileAttached=false;
  s.run('words.push({eng:"cat",kor:"고양이",example:["First.","Second."]})');
  Object.assign(s.context,{Blob,showToast:message=>toasts.push(message),
    setTimeout:(fn,ms)=>{timers.push({fn,ms});return timers.length;},
    URL:{createObjectURL(value){if(failure==='create')throw Error('unsupported');blob=value;return 'blob:backup';},
      revokeObjectURL:url=>revoked.push(url)}});
  s.context.document.getElementById=()=>box;
  s.context.document.body={appendChild(value){assert.equal(value,anchor);attached=true;}};
  s.context.document.createElement=()=>{
    anchor={style:{},click(){clickedWhileAttached=attached;if(failure==='click')throw Error('blocked');},remove(){attached=false;}};
    return anchor;
  };
  vm.runInContext(app.slice(app.indexOf('function exportBackup('),app.indexOf('function prepareBackupRestore(')),s.context);
  return {...s,box,toasts,timers,revoked,get blob(){return blob;},get anchor(){return anchor;},
    get attached(){return attached;},get clickedWhileAttached(){return clickedWhileAttached;}};
}
test('backup export requests a download with an attached anchor and releases its URL afterward',async()=>{
  const s=backupExportSetup();s.run('exportBackup()');
  assert.equal(s.clickedWhileAttached,true);assert.equal(s.attached,false);
  assert.equal(s.anchor.href,'blob:backup');assert.equal(s.anchor.download,'wordbook-backup.json');
  const data=JSON.parse(s.box.value);assert.equal(data.version,2);assert.equal(data.decks[0].words[0].eng,'cat');
  assert.deepEqual(data.decks[0].words[0].example,['First.','Second.']);
  assert.equal(await s.blob.text(),s.box.value);
  assert.equal(s.toasts.length,1);assert.match(s.toasts[0],/다운로드를 요청/);assert.match(s.toasts[0],/확인/);
  assert.deepEqual(s.revoked,[]);assert.equal(s.timers.length,1);assert.equal(s.timers[0].ms,60000);
  s.timers[0].fn();assert.deepEqual(s.revoked,['blob:backup']);
});
test('backup export failures preserve copyable JSON and explain the fallback instead of claiming success',()=>{
  for(const failure of ['create','click']){
    const s=backupExportSetup(failure);s.run('exportBackup()');
    assert.equal(JSON.parse(s.box.value).decks[0].words[0].eng,'cat');
    assert.equal(s.toasts.length,1);assert.match(s.toasts[0],/실패/);assert.match(s.toasts[0],/복사/);
    assert.equal(s.attached,false);assert.deepEqual(s.revoked,[]);
    if(failure==='click'){
      assert.equal(s.clickedWhileAttached,true);assert.equal(s.timers.length,1);
      s.timers[0].fn();assert.deepEqual(s.revoked,['blob:backup']);
    }else assert.equal(s.timers.length,0);
  }
});

function startupStorageFault(initial={},beforeRead=()=>{}){
  const data=new Map(Object.entries(initial)),reads=new Map(),writes=[],alerts=[],timers=[];
  const context=vm.createContext({
    localStorage:{
      getItem(key){
        const count=(reads.get(key)||0)+1;reads.set(key,count);
        beforeRead(key,count,data);
        return data.get(key)??null;
      },
      setItem(key,value){data.set(key,String(value));writes.push(key);},
      removeItem(key){data.delete(key);}
    },
    alert:message=>alerts.push(message),setTimeout:fn=>{timers.push(fn);},clearTimeout(){},
    window:{addEventListener(){}},document:{addEventListener(){},getElementById(){return null;}},
    invalidateWordIndex(){},showToast(){},console
  });
  vm.runInContext(app.slice(app.indexOf('// Storage access'),app.indexOf('// ===== 앱 자체 확인창')),context);
  return {data,reads,writes,alerts,timers,context,run:source=>vm.runInContext(source,context)};
}
test('one failed startup deck read cannot overwrite existing examples and notes after reads recover',()=>{
  const original=JSON.stringify([{id:'saved',name:'Saved',words:[{eng:'cat',kor:'고양이',
    example:['First saved example.','Second saved example.'],note:[{eng:'kitten',kor:'헷갈리는 단어'}]}],stats:{},dupes:[]}]);
  const initial={decks:original,activeDeckId:'saved'};
  const s=startupStorageFault(initial,(key,count)=>{if(key==='decks'&&count===1)throw Error('temporary read failure');});
  assert.deepEqual(Object.fromEntries(s.data),initial);
  assert.equal(s.run('safeStorage.getItem("decks")'),original);
  assert.equal(s.run('flushDecks()'),false);
  s.run('words.push({eng:"new",kor:"새 단어"})');
  assert.equal(s.run('saveDeckData()'),false);
  assert.equal(s.run('safeStorage.removeItem("decks")'),false);
  assert.deepEqual(Object.fromEntries(s.data),initial);
  s.timers.forEach(fn=>fn());assert.equal(s.run('storageWarningShown'),true);assert.deepEqual(s.alerts,[]);
  const reopened=setup(Object.fromEntries(s.data));
  assert.equal(reopened.run('words[0].example.length'),2);
  assert.equal(reopened.run('words[0].note[0].eng'),'kitten');
});
test('a failed legacy read never creates empty persistent decks or removes the legacy originals',()=>{
  const initial={
    words:JSON.stringify([{eng:'cat',kor:'고양이',example:['one','two'],note:[{eng:'kitten',kor:'새끼'}],wrong:false,mastered:false}]),
    stats:JSON.stringify({correct:3}),dupes:JSON.stringify([{eng:'cat',sheets:['Sheet'],n:1}]),activeDeckId:'legacy'
  };
  for(const failedKey of ['words','stats','dupes']){
    const s=startupStorageFault(initial,(key,count)=>{if(key===failedKey&&count===1)throw Error('temporary read failure');});
    assert.deepEqual(Object.fromEntries(s.data),initial);
    assert.equal(s.data.has('decks'),false);
    assert.equal(s.run('safeStorage.getItem('+JSON.stringify(failedKey)+')'),initial[failedKey]);
    assert.equal(s.run('flushDecks()'),false);
    assert.equal(s.run('saveDeckData()'),false);
    assert.deepEqual(Object.fromEntries(s.data),initial);
    assert.equal(s.writes.length,0);
    const reopened=setup(Object.fromEntries(s.data));
    assert.equal(reopened.run('words[0].example.join("|")'),'one|two');
    assert.equal(reopened.run('words[0].note[0].eng'),'kitten');
    assert.equal(reopened.run('stats.correct'),3);
  }
});
test('the startup comparison baseline is the loaded deck snapshot even when another window saves during initialization',()=>{
  const original=JSON.stringify([{id:'saved',name:'Saved',words:[{eng:'cat',kor:'고양이',example:['one','two']}],stats:{},dupes:[]}]);
  const updated=JSON.parse(original);updated[0].words.push({eng:'dog',kor:'다른 창에서 추가'});
  const latest=JSON.stringify(updated);
  const s=startupStorageFault({decks:original,activeDeckId:'saved'},(key,count,data)=>{
    if(key==='activeDeckId'&&count===1)data.set('decks',latest);
  });
  assert.equal(s.run('words.length'),1);
  assert.equal(s.run('_diskDecks'),original);
  s.run('flushDecks()');
  assert.equal(s.data.get('decks'),latest);
  assert.ok(![...s.data.keys()].some(k=>k.startsWith('workbook.unsaved.')));
  s.run('words[0].example.push("Local addition")');
  assert.equal(s.run('saveDeckData()'),false);
  assert.equal(s.data.get('decks'),latest);
  assert.equal(JSON.parse(s.data.get('decks'))[0].words.length,2);
  const conflict=[...s.data.keys()].find(key=>key.startsWith('workbook.unsaved.'));
  assert.ok(conflict);
  assert.equal(JSON.parse(s.data.get(conflict))[0].words[0].example.at(-1),'Local addition');
});
test('an interrupted fresh migration cannot replace a deck saved by another window',()=>{
  const latest=JSON.stringify([{id:'other',name:'Other window',words:[{eng:'cat',kor:'고양이',note:[{eng:'kitten',kor:'새끼'}]}],stats:{},dupes:[]}]);
  const s=startupStorageFault({},(key,count,data)=>{if(key==='decks'&&count===2)data.set('decks',latest);});
  assert.equal(s.data.get('decks'),latest);
  assert.equal(s.run('flushDecks()'),false);
  assert.equal(s.data.get('decks'),latest);
  assert.equal(JSON.parse(s.data.get('decks'))[0].words[0].note[0].eng,'kitten');
});
test('successful first migration records its written snapshot and saves later registration immediately',()=>{
  const s=startupStorageFault();
  assert.equal(s.run('_diskDecks'),s.data.get('decks'));
  assert.equal(s.run('flushDecks()'),true);
  s.run('words.push({eng:"cat",kor:"고양이",example:["one","two"],note:[{eng:"kitten",kor:"새끼"}]})');
  assert.equal(s.run('saveDeckData()'),true);
  const reopened=setup(Object.fromEntries(s.data));
  assert.equal(reopened.run('words[0].example.join("|")'),'one|two');
  assert.equal(reopened.run('words[0].note[0].eng'),'kitten');
});

function noteEditorSetup(note=[{eng:'old',kor:'기존 메모'}]){
  const word={eng:'cat',kor:'고양이',example:['First.','Second.']};
  if(note!==undefined) word.note=note;
  const s=setup({decks:JSON.stringify([{id:'a',name:'A',words:[word],stats:{},dupes:[]}]),activeDeckId:'a'});
  installEditHelpers(s);
  const rows=[],toasts=[],sounds=[],listeners={},classes=new Set();
  const modal={classList:{contains:x=>classes.has(x),add:x=>classes.add(x),remove:x=>classes.delete(x)}};
  const box={set innerHTML(value){rows.length=0;},querySelector(selector){assert.equal(selector,'textarea');return rows[0]?.inputs[0];}};
  const elements={noteBack:modal,noteRows:box,noteTitle:{},noteDelBtn:{style:{}}};
  s.context.document.getElementById=id=>elements[id];
  s.context.document.querySelectorAll=selector=>{assert.equal(selector,'#noteRows .note-row');return rows;};
  s.context.document.addEventListener=(name,fn)=>listeners[name]=fn;
  Object.assign(s.context,{currentIndex:0,_noteTarget:null,showToast:m=>toasts.push(m),playSound:m=>sounds.push(m),
    renderCardNote(){},fitCardExample(){},cardReveal(){},
    addNoteRow(eng='',kor=''){
      const inputs=[eng,kor].map(value=>({tagName:'TEXTAREA',value,focus(){}}));
      rows.push({inputs,querySelectorAll(selector){assert.equal(selector,'textarea');return inputs;}});
    }});
  vm.runInContext(app.slice(app.indexOf('function noteList('),app.indexOf('function addNoteRow(')),s.context);
  vm.runInContext(app.slice(app.indexOf('function noteEditorOpen('),app.indexOf('function getDeck(')),s.context);
  s.run('openNoteEditor()');sounds.length=0;
  return {...s,rows,toasts,sounds,listeners,modal,setRows(notes){
    rows.length=0;notes.forEach(n=>s.context.addNoteRow(n.eng,n.kor));
  }};
}
test('note save failures retain all input rows and the editor without claiming success',()=>{
  for(const failure of ['quota','conflict']){
    const s=noteEditorSetup(),original=s.run('words[0].note');
    s.setRows([{eng:'kitten',kor:'새끼 고양이'},{eng:'catnap',kor:'짧은 낮잠'}]);
    let expectedDisk=s.data.get('decks');
    if(failure==='quota') s.context.localStorage.setItem=()=>{throw Error('quota');};
    else {
      const latest=JSON.parse(expectedDisk);latest[0].words[0].note=[{eng:'other',kor:'다른 창 메모'}];
      expectedDisk=JSON.stringify(latest);s.data.set('decks',expectedDisk);
    }
    assert.equal(s.run('closeNoteEditor(true)'),false);
    assert.equal(s.run('noteEditorOpen()'),true);assert.equal(s.run('_noteTarget===words[0]'),true);
    assert.equal(s.run('words[0].note'),original);assert.equal(s.data.get('decks'),expectedDisk);
    assert.deepEqual(s.rows.map(r=>r.inputs.map(i=>i.value)),[['kitten','새끼 고양이'],['catnap','짧은 낮잠']]);
    assert.deepEqual(s.sounds,[]);assert.ok(s.toasts.some(m=>m.includes('저장하지 못했습니다')));
    assert.equal(s.toasts.some(m=>m.includes('저장했어요')),false);
  }
});
test('failed note additions and deletions restore the exact previous note property',()=>{
  for(const action of ['clearCardNote()','closeNoteEditor(true)']){
    const s=noteEditorSetup(),original=s.run('words[0].note'),disk=s.data.get('decks');
    s.setRows([]);s.context.localStorage.setItem=()=>{throw Error('quota');};
    assert.equal(s.run(action),false);assert.equal(s.run('words[0].note'),original);
    assert.equal(s.data.get('decks'),disk);assert.equal(s.run('noteEditorOpen()'),true);
    assert.deepEqual(s.sounds,[]);assert.equal(s.toasts.some(m=>m.includes('지웠어요')),false);
  }
  const s=noteEditorSetup(undefined);s.run('delete words[0].note');
  s.setRows([{eng:'kitten',kor:'새끼 고양이'}]);s.context.localStorage.setItem=()=>{throw Error('quota');};
  assert.equal(s.run('closeNoteEditor(true)'),false);
  assert.equal(s.run('Object.hasOwn(words[0],"note")'),false);assert.equal(s.run('noteEditorOpen()'),true);
});
test('saved multiple notes persist immediately and remain through repeated reloads',()=>{
  const notes=[{eng:'kitten',kor:'새끼 고양이'},{eng:'catnap',kor:'짧은 낮잠'}];
  const s=noteEditorSetup();s.setRows(notes);s.run('closeNoteEditor(true)');
  assert.equal(s.run('noteEditorOpen()'),false);assert.equal(s.run('_noteTarget'),null);
  assert.deepEqual(JSON.parse(s.data.get('decks'))[0].words[0].note,notes);
  assert.deepEqual(s.sounds,['memoSave']);assert.match(s.toasts[0],/메모 2개를 저장/);
  s.timers.forEach(fn=>fn());let state=Object.fromEntries(s.data);
  for(let i=0;i<3;i++){
    const again=setup(state);assert.deepEqual(JSON.parse(again.run('JSON.stringify(words[0].note)')),notes);
    assert.equal(again.run('words[0].example.join("|")'),'First.|Second.');
    again.run('flushDecks()');state=Object.fromEntries(again.data);
  }
});
test('explicit note deletion persists and cannot delete a different or absent editor target',()=>{
  const s=noteEditorSetup();s.run('clearCardNote()');
  assert.equal(s.run('noteEditorOpen()'),false);assert.equal(s.run('_noteTarget'),null);
  assert.equal(Object.hasOwn(JSON.parse(s.data.get('decks'))[0].words[0],'note'),false);
  assert.equal(setup(Object.fromEntries(s.data)).run('words[0].note'),undefined);
  const missing=noteEditorSetup(),disk=missing.data.get('decks');missing.run('_noteTarget=null');
  assert.equal(missing.run('clearCardNote()'),false);assert.equal(missing.data.get('decks'),disk);
  assert.equal(missing.run('words[0].note[0].eng'),'old');assert.equal(missing.run('noteEditorOpen()'),true);
});
test('saving or deleting notes for a removed or replaced word keeps the draft open',()=>{
  for(const action of ['closeNoteEditor(true)','clearCardNote()']){
    const s=noteEditorSetup();s.setRows([{eng:'kitten',kor:'초안'}]);
    s.run('words.splice(0,1,{eng:"cat",kor:"새 단어",note:[{eng:"new",kor:"새 메모"}]});saveOnly()');
    const disk=s.data.get('decks');
    assert.equal(s.run(action),false);assert.equal(s.run('noteEditorOpen()'),true);
    assert.equal(s.run('words[0].note[0].eng'),'new');assert.equal(s.data.get('decks'),disk);
    assert.equal(s.rows[0].inputs[1].value,'초안');assert.deepEqual(s.sounds,[]);
    assert.match(s.toasts[0],/단어가 변경/);
  }
});
test('note Enter allows newlines and saves only Ctrl or Command Enter outside Korean composition',()=>{
  for(const modifier of ['ctrlKey','metaKey']){
    const s=noteEditorSetup();s.setRows([{eng:'look up\nlook over',kor:'찾아보다\n검토하다'}]);
    const disk=s.data.get('decks');
    let prevented=0,stopped=0;
    const enter={key:'Enter',keyCode:13,isComposing:false,ctrlKey:false,metaKey:false,target:{},
      preventDefault(){prevented++;},stopPropagation(){stopped++;}};
    for(const target of s.rows[0].inputs)s.listeners.keydown({...enter,target});
    s.listeners.keydown({...enter,shiftKey:true});
    s.listeners.keydown({...enter,[modifier]:true,isComposing:true});
    s.listeners.keydown({...enter,[modifier]:true,keyCode:229});
    assert.equal(s.run('noteEditorOpen()'),true);assert.equal(s.run('words[0].note[0].eng'),'old');
    assert.equal(s.data.get('decks'),disk);
    assert.equal(prevented,0);assert.equal(stopped,0);assert.deepEqual(s.sounds,[]);
    s.listeners.keydown({...enter,[modifier]:true});
    assert.equal(s.run('noteEditorOpen()'),false);assert.equal(prevented,1);assert.equal(stopped,1);
    assert.deepEqual(JSON.parse(s.data.get('decks'))[0].words[0].note,[{eng:'look up\nlook over',kor:'찾아보다\n검토하다'}]);
  }
});
test('multiline confusing-word notes survive saving, editor reopening, card display and reload',()=>{
  const notes=[{eng:'look up\nlook over',kor:'찾아보다\n검토하다'},
    {eng:'<word> & phrase\nnext expression',kor:'헷갈리는 뜻 첫 줄\n\n빈 줄 뒤 설명'}];
  const s=noteEditorSetup();s.setRows(notes);s.run('closeNoteEditor(true)');
  assert.deepEqual(JSON.parse(s.data.get('decks'))[0].words[0].note,notes);
  s.run('openNoteEditor()');
  assert.deepEqual(s.rows.map(row=>row.inputs.map(input=>input.value)),notes.map(note=>[note.eng,note.kor]));
  s.run('closeNoteEditor(false)');
  const reopened=cardDisplaySetup([],Object.fromEntries(s.data));
  assert.deepEqual(JSON.parse(reopened.run('JSON.stringify(words[0].note)')),notes);
  reopened.run('showWord(words[0],0);cardClick()');
  const rendered=reopened.element('cardNote').innerHTML;
  assert.ok(rendered.includes('look up\nlook over'));
  assert.ok(rendered.includes('찾아보다\n검토하다'));
  assert.ok(rendered.includes('&lt;word&gt; &amp; phrase\nnext expression'));
  assert.ok(rendered.includes('헷갈리는 뜻 첫 줄\n\n빈 줄 뒤 설명'));
  assert.equal((rendered.match(/class="nt-item"/g)||[]).length,notes.length);
  assert.equal(reopened.run('words[0].example.join("|")'),'First.|Second.');
  assert.deepEqual(reopened.requests,[]);
});
test('legacy text notes remain visible in the editor and survive saving and reload',()=>{
  const text='  헷갈리는 단어와 표현을 적어 둔 메모  ',s=noteEditorSetup(text);
  assert.equal(s.rows.length,1);assert.equal(s.rows[0].inputs[0].value,'');
  assert.equal(s.rows[0].inputs[1].value,text.trim());
  s.run('closeNoteEditor(true)');
  const again=setup(Object.fromEntries(s.data));
  assert.equal(again.run('words[0].note[0].kor'),text.trim());
  assert.equal(s.run('noteList({note:["한글 메모",{eng:"word",kor:"뜻"},null]}).map(n=>n.kor).join("|")'),'한글 메모|뜻');
});

function registrationSetup(initial={}){
  const s=setup(initial),rows=[],toasts=[],sounds=[];
  let renders=0;
  installEditHelpers(s);
  const elements={eng:{value:''},kor:{value:''},exampleInput:{value:''},
    sheetUrl:{value:'https://docs.google.com/spreadsheets/d/saved-sheet/edit#gid=0'},
    bulkRows:{get innerHTML(){return '';},set innerHTML(value){rows.length=0;}}};
  Object.assign(s.context,{showToast:message=>toasts.push(message),playSound:name=>sounds.push(name),
    render:()=>renders++,
    addBulkRow(eng='',kor='',example=''){
      const inputs={'.bulkEng':{value:eng},'.bulkKor':{value:kor},'.bulkEx':{value:example}};
      rows.push({inputs,querySelector:selector=>inputs[selector]});
    }});
  s.context.document.getElementById=id=>elements[id];
  s.context.document.querySelectorAll=()=>rows;
  vm.runInContext(app.slice(app.indexOf('function duplicate('),app.indexOf('function addBulkRow(')),s.context);
  vm.runInContext(app.slice(app.indexOf('function bulkAdd('),app.indexOf('// ===== 중복 단어 기록')),s.context);
  return {...s,rows,toasts,sounds,elements,get renders(){return renders;}};
}
function failRegistrationStorage(s,failure){
  if(failure==='quota'){
    s.context.localStorage.setItem=()=>{throw Error('quota');};
    return s.data.get('decks');
  }
  const latest=JSON.parse(s.data.get('decks'));
  latest[0].words.push({eng:'other-window',kor:'다른 창에서 저장한 단어',example:['Saved elsewhere.']});
  const raw=JSON.stringify(latest);s.data.set('decks',raw);return raw;
}
test('failed bulk registration preserves every input and never claims that unsaved words were added',()=>{
  for(const failure of ['quota','conflict']){
    const s=registrationSetup();
    s.run('words.push({eng:"cat",kor:"고양이",example:["one","two"],note:[{eng:"kitten",kor:"새끼"}]});saveOnly()');
    s.context.addBulkRow(' dog ',' 개 ',' First example. ');
    s.context.addBulkRow('bird','새','Second example.');
    const inputs=s.rows.map(row=>Object.values(row.inputs).map(input=>input.value));
    const original=s.run('words[0]'),disk=failRegistrationStorage(s,failure);
    assert.equal(s.run('bulkAdd()'),false);
    assert.equal(s.run('words.length'),1);assert.equal(s.run('words[0]'),original);
    assert.equal(s.data.get('decks'),disk);
    assert.deepEqual(s.rows.map(row=>Object.values(row.inputs).map(input=>input.value)),inputs);
    assert.equal(s.renders,0);assert.deepEqual(s.sounds,[]);
    assert.ok(s.toasts.some(message=>message.includes('저장하지 못했습니다')));
    assert.equal(s.toasts.some(message=>message.includes('추가했어요')),false);
  }
});
test('bulk registration persists immediately and can be retried after a quota error',()=>{
  const s=registrationSetup();s.context.addBulkRow('cat','고양이','Saved example.');
  const write=s.context.localStorage.setItem;s.context.localStorage.setItem=()=>{throw Error('quota');};
  assert.equal(s.run('bulkAdd()'),false);
  s.context.localStorage.setItem=write;s.run('bulkAdd()');
  assert.equal(s.rows.length,3);assert.ok(s.rows.every(row=>Object.values(row.inputs).every(input=>input.value==='')));
  assert.deepEqual(JSON.parse(s.data.get('decks'))[0].words.map(word=>word.eng),['cat']);
  const again=setup(Object.fromEntries(s.data));
  assert.equal(again.run('words[0].example'),'Saved example.');assert.equal(again.run('words[0].kor'),'고양이');
  assert.deepEqual(s.sounds,['add']);
});
test('failed CSV imports restore exact existing fields and references, including absent source and examples',()=>{
  for(const failure of ['quota','conflict']){
    const s=registrationSetup();
    s.run('words.push({eng:"cat",kor:"고양이",example:["one","two"],note:[{eng:"kitten",kor:"새끼"}],wrong:true,mastered:true,custom:{value:3}},{eng:"dog",kor:"개"});saveOnly();var originalWords=words.slice(),originalExample=words[0].example,originalNote=words[0].note,originalCustom=words[0].custom');
    const original=s.run('JSON.stringify(words)'),disk=failRegistrationStorage(s,failure);
    const result=s.run('addFromCsvText("cat,수정된 뜻,new example\\ncat,수정된 뜻,new example\\ndog,강아지,dog example\\nbird,새,bird example","New sheet")');
    assert.deepEqual(JSON.parse(JSON.stringify(result)),{added:0,updated:0,dups:[],saved:false});
    assert.equal(s.run('JSON.stringify(words)'),original);assert.equal(s.data.get('decks'),disk);
    assert.equal(s.run('words.every((w,i)=>w===originalWords[i])'),true);
    assert.equal(s.run('words[0].example===originalExample&&words[0].note===originalNote&&words[0].custom===originalCustom'),true);
    assert.equal(s.run('Object.hasOwn(words[0],"src")||Object.hasOwn(words[1],"src")||Object.hasOwn(words[1],"example")'),false);
    assert.equal(s.renders,0);assert.deepEqual(s.sounds,[]);
    assert.ok(s.toasts.some(message=>message.includes('저장하지 못해')));
  }
});
test('CSV merges retain all local examples, notes, manual words and learning state through repeated reloads',()=>{
  const s=registrationSetup(),notes=[{eng:'kitten',kor:'새끼 고양이'},{eng:'catnap',kor:'짧은 낮잠'}];
  s.context.savedNotes=notes;
  s.run('words.push({eng:"cat",kor:"고양이",example:["First local.","Second local."],note:savedNotes,wrong:true,mastered:true,wrongResult:"local",src:"Old sheet"},{eng:"manual",kor:"직접 추가",note:"내 메모"});saveOnly()');
  const result=s.run('addFromCsvText("cat,새 뜻,Sheet example.\\nbird,새,Bird example.","New sheet")');
  assert.equal(result.saved,true);assert.equal(result.added,1);assert.equal(result.updated,2);
  assert.equal(s.renders,1);
  let state=Object.fromEntries(s.data);
  for(let i=0;i<3;i++){
    const again=setup(state);
    assert.equal(again.run('words.map(w=>w.eng).join(",")'),'cat,manual,bird');
    assert.equal(again.run('words[0].example.join("|")'),'First local.|Second local.|Sheet example.');
    assert.deepEqual(JSON.parse(again.run('JSON.stringify(words[0].note)')),notes);
    assert.equal(again.run('words[0].wrong&&words[0].mastered'),true);
    assert.equal(again.run('words[0].wrongResult'),'local');assert.equal(again.run('words[0].src'),'New sheet');
    assert.equal(again.run('words[1].note'),'내 메모');again.run('flushDecks()');state=Object.fromEntries(again.data);
  }
});
test('a removed word or a word from another deck cannot be silently edited',()=>{
  const s=registrationSetup();
  s.run('words.push({eng:"cat",kor:"고양이",example:["Saved."]});saveOnly();var removedTarget=words[0];words.splice(0,1,{eng:"dog",kor:"개"});saveOnly()');
  const disk=s.data.get('decks'),writes=s.writes.length;
  assert.equal(s.run('persistWordEdit(removedTarget,"cat","새 뜻",["Unsaved."])'),false);
  assert.equal(s.run('removedTarget.kor'),'고양이');assert.equal(s.run('removedTarget.example[0]'),'Saved.');
  assert.equal(s.run('words[0].eng'),'dog');assert.equal(s.data.get('decks'),disk);assert.equal(s.writes.length,writes);
  assert.ok(s.toasts.some(message=>message.includes('대상이 바뀌어')));
});
test('legacy arrays of text notes are normalized without losing their content on reload',()=>{
  const initial={decks:JSON.stringify([{id:'a',name:'A',words:[{eng:'cat',kor:'고양이',
    note:['한글 메모',{eng:'kitten',kor:'새끼 고양이'},null,42,'두 번째 메모']},
    {eng:'dog',kor:'개',note:'원래 문자열 메모'}],stats:{},dupes:[]}]),activeDeckId:'a'};
  const expected=[{eng:'',kor:'한글 메모'},{eng:'kitten',kor:'새끼 고양이'},{eng:'',kor:'두 번째 메모'}];
  const s=setup(initial);assert.deepEqual(JSON.parse(s.run('JSON.stringify(words[0].note)')),expected);
  assert.equal(s.run('saveDeckData()'),true);
  const again=setup(Object.fromEntries(s.data));
  assert.deepEqual(JSON.parse(again.run('JSON.stringify(words[0].note)')),expected);
  assert.equal(again.run('words[1].note'),'원래 문자열 메모');
});

function sheetImportSetup(){
  const s=registrationSetup({decks:JSON.stringify([
    {id:'a',name:'A',words:[{eng:'cat',kor:'고양이',example:['First.','Second.'],note:[{eng:'kitten',kor:'새끼'}]}],stats:{},dupes:[]},
    {id:'b',name:'B',words:[{eng:'dog',kor:'개'}],stats:{},dupes:[]}
  ]),activeDeckId:'a'}),requests=[],dialogs={word:false,note:false,confirm:false,move:false};
  Object.assign(s.context,{lsEditIndex:-1,wordEditorOpen:()=>dialogs.word,noteEditorOpen:()=>dialogs.note,
    confirmOpen:()=>dialogs.confirm,moveWordsOpen:()=>dialogs.move,
    fetchFirstOk(urls,validate){
      return new Promise((resolve,reject)=>requests.push({urls,resolve(text){try{validate(text);resolve(text);}catch(error){reject(error);}},reject}));
    }});
  vm.runInContext(app.slice(app.indexOf('function saveDupes('),app.indexOf('function removeDupe(')),s.context);
  vm.runInContext(app.slice(app.indexOf('let _sheetImportSeq='),app.indexOf('let currentIndex=')),s.context);
  return {...s,requests,dialogs,get renders(){return s.renders;}};
}
test('pending sheet imports cannot modify another deck, a replaced array, or a changed source link',async()=>{
  for(const replacement of ['deck','array','source']){
    const s=sheetImportSetup(),pending=s.run('importGoogleSheet({sheet:"Sheet"})');
    assert.ok(pending&&typeof pending.then==='function');
    if(replacement==='deck')s.run('activeDeckId="b";words=decks[1].words;stats=decks[1].stats;dupes=decks[1].dupes');
    if(replacement==='array')s.run('words=words.slice();decks[0].words=words');
    if(replacement==='source')s.elements.sheetUrl.value='https://docs.google.com/spreadsheets/d/other-sheet/edit#gid=0';
    const memory=s.run('JSON.stringify(decks)'),disk=s.data.get('decks');
    s.requests[0].resolve('cat,새 뜻,Remote example.\nbird,새,Bird example.');
    const result=await pending;
    assert.equal(result.cancelled,true);assert.equal(result.saved,false);
    assert.equal(s.run('JSON.stringify(decks)'),memory);assert.equal(s.data.get('decks'),disk);
    assert.deepEqual(s.sounds,[]);assert.deepEqual(s.alerts,[]);assert.equal(s.renders,0);
    assert.equal(s.toasts.some(message=>message.includes('📥')),false);
  }
});
test('opening any editor or confirmation cancels a pending sheet import without touching drafts',async()=>{
  for(const editing of ['word','note','confirm','move','inline','list']){
    const s=sheetImportSetup(),pending=s.run('importGoogleSheet({sheet:"Sheet"})');
    if(editing==='inline')s.run('editIndex=0');
    else if(editing==='list')s.context.lsEditIndex=0;
    else s.dialogs[editing]=true;
    const memory=s.run('JSON.stringify(decks)'),disk=s.data.get('decks');
    s.requests[0].resolve('cat,새 뜻,Remote example.');const result=await pending;
    assert.equal(result.cancelled,true,editing);
    assert.equal(s.run('JSON.stringify(decks)'),memory,editing);assert.equal(s.data.get('decks'),disk,editing);
    assert.deepEqual(s.sounds,[],editing);assert.deepEqual(s.alerts,[],editing);
    if(editing==='inline')assert.equal(s.run('editIndex'),0);
    else if(editing==='list')assert.equal(s.context.lsEditIndex,0);
    else assert.equal(s.dialogs[editing],true);
  }
});
test('only the newest sheet import can apply, whichever network response arrives first',async()=>{
  for(const order of ['new-first','old-first']){
    const s=sheetImportSetup();
    const old=s.run('importGoogleSheet({sheet:"Old"})'),latest=s.run('importGoogleSheet({sheet:"Latest"})');
    if(order==='old-first'){
      s.requests[0].resolve('cat,오래된 응답,Old remote.');assert.equal((await old).cancelled,true);
      assert.equal(s.run('words[0].kor'),'고양이');
    }
    s.requests[1].resolve('cat,최신 응답,Latest remote.');await latest;
    if(order==='new-first'){
      s.requests[0].resolve('cat,오래된 응답,Old remote.');assert.equal((await old).cancelled,true);
    }
    assert.equal(s.run('words[0].kor'),'최신 응답');
    assert.equal(s.run('words[0].example.join("|")'),'First.|Second.|Latest remote.');
    assert.equal(JSON.parse(s.data.get('decks'))[0].words[0].src,'Latest');
    assert.equal(s.alerts.length,1);assert.match(s.alerts[0],/Latest/);assert.deepEqual(s.sounds,['add']);
  }
});
test('sheet import save failures preserve existing data and never trigger success alerts or audio',async()=>{
  for(const failure of ['quota','conflict']){
    const s=sheetImportSetup(),disk=failRegistrationStorage(s,failure),memory=s.run('JSON.stringify(words)');
    const pending=s.run('importGoogleSheet({sheet:"Sheet"})');
    s.requests[0].resolve('cat,새 뜻,Unsaved example.\ncat,새 뜻,Unsaved example.\nbird,새,Unsaved bird.');
    const result=await pending;
    assert.equal(result.saved,false);assert.equal(result.added,0);assert.equal(result.updated,0);
    assert.equal(s.run('JSON.stringify(words)'),memory);assert.equal(s.data.get('decks'),disk);
    assert.equal(s.run('dupes.length'),0);assert.deepEqual(s.sounds,[]);assert.deepEqual(s.alerts,[]);
    assert.equal(s.renders,0);assert.equal(s.toasts.some(message=>message.includes('📥')),false);
    assert.equal(s.elements.sheetUrl.value,'https://docs.google.com/spreadsheets/d/saved-sheet/edit#gid=0');
  }
});

function wordEditorSetup(){
  const s=registrationSetup({decks:JSON.stringify([{id:'a',name:'A',words:[{eng:'cat',kor:'고양이',
    example:['First.','Second.'],note:[{eng:'kitten',kor:'새끼'}]}],stats:{},dupes:[]}]),activeDeckId:'a'});
  const examples=[],classes=new Set(),modal={classList:{contains:name=>classes.has(name),
    add:name=>classes.add(name),remove:name=>classes.delete(name)}};
  Object.assign(s.elements,{wordEditBack:modal,wordEditEng:{value:'',focus(){},select(){}},wordEditKor:{value:''},
    wordEditExRows:{set innerHTML(value){examples.length=0;},querySelectorAll:()=>examples},
    front:{innerText:''},back:{innerText:''},card:{classList:{contains:()=>false}}});
  s.context.document.querySelectorAll=selector=>selector==='#wordEditExRows textarea'?examples:s.rows;
  Object.assign(s.context,{currentIndex:0,cardDir:'e2k',confirmOpen:()=>false,noteEditorOpen:()=>false,
    addExRow(value=''){const input={value,focus(){},scrollIntoView(){}};examples.push(input);return input;},
    showExample(){},fitCardExample(){}});
  vm.runInContext(app.slice(app.indexOf('function wordEditorOpen('),app.indexOf('function noteEditorOpen(')),s.context);
  s.run('openWordEditor(false)');s.sounds.length=0;
  return {...s,examples,modal,get renders(){return s.renders;}};
}
test('failed card example edits keep the modal and all typed examples available',()=>{
  for(const failure of ['quota','conflict']){
    const s=wordEditorSetup(),disk=failRegistrationStorage(s,failure);
    s.elements.wordEditKor.value='새 뜻';s.examples[0].value='Edited first.';s.context.addExRow('Third draft.');
    s.run('closeWordEditor(true)');
    assert.equal(s.run('wordEditorOpen()'),true);assert.equal(s.run('_editTarget===words[0]'),true);
    assert.equal(s.run('words[0].kor'),'고양이');assert.equal(s.run('words[0].example.join("|")'),'First.|Second.');
    assert.equal(s.elements.wordEditKor.value,'새 뜻');assert.deepEqual(s.examples.map(input=>input.value),['Edited first.','Second.','Third draft.']);
    assert.equal(s.data.get('decks'),disk);assert.deepEqual(s.sounds,[]);
    assert.equal(s.toasts.some(message=>message.includes('저장했어요')||message.includes('수정했어요')),false);
  }
});
test('card example saves and later CSV merges keep multiple examples and confusing-word notes after reload',()=>{
  const s=wordEditorSetup();s.examples[0].value='Edited first.';s.context.addExRow('Third example.');
  s.run('closeWordEditor(true)');assert.equal(s.run('wordEditorOpen()'),false);
  assert.equal(s.run('_editTarget'),null);assert.deepEqual(s.sounds,['memoSave']);
  let again=setup(Object.fromEntries(s.data));
  assert.equal(again.run('words[0].example.join("|")'),'Edited first.|Second.|Third example.');
  assert.equal(again.run('words[0].note[0].eng'),'kitten');
  s.run('addFromCsvText("cat,고양이,Sheet example.","Sheet")');
  again=setup(Object.fromEntries(s.data));
  assert.equal(again.run('words[0].example.join("|")'),'Edited first.|Second.|Third example.|Sheet example.');
  assert.equal(again.run('words[0].note[0].eng'),'kitten');
});
test('a card example draft for a replaced target stays open and cannot alter the replacement word',()=>{
  const s=wordEditorSetup();s.examples[0].value='Draft for previous word.';
  s.run('words.splice(0,1,{eng:"cat",kor:"교체한 단어",example:["Replacement."]});saveOnly()');
  const disk=s.data.get('decks');s.run('closeWordEditor(true)');
  assert.equal(s.run('wordEditorOpen()'),true);assert.equal(s.examples[0].value,'Draft for previous word.');
  assert.equal(s.run('words[0].kor'),'교체한 단어');assert.equal(s.run('words[0].example[0]'),'Replacement.');
  assert.equal(s.data.get('decks'),disk);assert.deepEqual(s.sounds,[]);
});
test('persistent storage requests are best effort and never turn successful local saves into failures',async()=>{
  for(const mode of ['already-persistent','granted','denied','async-error','sync-error','unavailable']){
    const s=setup(),calls=[];
    const storage=mode==='unavailable'?{}:{
      persisted(){calls.push('persisted');if(mode==='sync-error')throw Error('unsupported');return Promise.resolve(mode==='already-persistent');},
      persist(){calls.push('persist');return mode==='async-error'?Promise.reject(Error('denied')):Promise.resolve(mode==='granted');}
    };
    s.context.navigator={storage};
    s.run('words.push({eng:"cat",kor:"고양이",example:["Saved."],note:[{eng:"kitten",kor:"새끼"}]})');
    assert.equal(s.run('saveDeckData()'),true,mode);
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(JSON.parse(s.data.get('decks'))[0].words[0].example[0],'Saved.',mode);
    assert.equal(s.alerts.length,0,mode);assert.equal(s.run('saveDeckData()'),true,mode);
    await new Promise(resolve=>setImmediate(resolve));
    assert.deepEqual(calls,mode==='unavailable'?[]:mode==='already-persistent'||mode==='sync-error'?['persisted']:['persisted','persist'],mode);
  }
});

test('resaving unchanged notes detects another window deleting or replacing them and keeps the draft open',()=>{
  for(const externalChange of ['delete','replace']){
    const s=noteEditorSetup();assert.equal(s.run('saveOnly()'),true);
    const original=s.run('words[0].note'),inputs=s.rows.map(row=>row.inputs.map(input=>input.value));
    const latest=JSON.parse(s.data.get('decks'));
    if(externalChange==='delete')delete latest[0].words[0].note;
    else latest[0].words[0].note=[{eng:'other-window',kor:'다른 창에서 변경한 메모'}];
    const disk=JSON.stringify(latest);s.data.set('decks',disk);
    // An unchanged background page remains quiet, but pressing Save must verify current disk data.
    const timers=s.timers.length,writes=s.writes.length;
    assert.equal(s.run('flushDecks()'),true);
    assert.equal(s.data.get('decks'),disk);assert.equal(s.timers.length,timers);assert.equal(s.writes.length,writes);
    assert.equal(s.run('closeNoteEditor(true)'),false,externalChange);
    assert.equal(s.run('noteEditorOpen()'),true,externalChange);
    assert.equal(s.run('_noteTarget===words[0]'),true,externalChange);
    assert.equal(s.run('words[0].note'),original,externalChange);
    assert.deepEqual(s.rows.map(row=>row.inputs.map(input=>input.value)),inputs,externalChange);
    assert.equal(s.data.get('decks'),disk,externalChange);assert.deepEqual(s.sounds,[],externalChange);
    assert.equal(s.toasts.some(message=>message.includes('저장했어요')||message.includes('지웠어요')),false,externalChange);
    assert.ok(s.toasts.some(message=>message.includes('저장하지 못했습니다')),externalChange);
    const reopened=setup(Object.fromEntries(s.data));
    if(externalChange==='delete')assert.equal(reopened.run('words[0].note'),undefined);
    else assert.equal(reopened.run('words[0].note[0].eng'),'other-window');
  }
});

function moveSetup(){
  const s=setup({decks:JSON.stringify([
    {id:'week5',name:'5주차',words:[
      {eng:'cat',kor:'고양이'},
      {eng:'dog',kor:'개',example:['First example.','Second example.'],
        note:[{eng:'puppy',kor:'강아지'}],wrong:true,mastered:true,wrongResult:'오답 기록',
        src:'원래 시트',custom:{reviewCount:7,labels:['keep','all fields']}},
      {eng:'bird',kor:'새'}
    ],stats:{learned:3},dupes:[{eng:'cat',sheets:['기존 시트'],n:1}]},
    {id:'week7',name:'7주차',words:[{eng:'fish',kor:'물고기'}],stats:{learned:1},dupes:[]}
  ]),activeDeckId:'week5'});
  const start=app.indexOf('function moveWordsToDeck('),end=app.indexOf('// ===== 단어 이동 창 =====');
  assert.ok(start>=0&&end>start,'word movement helper must be available independently of its UI');
  vm.runInContext(app.slice(start,end),s.context);
  s.run('saveDecks();var moveSourceWords=words,moveTargetWords=decks[1].words;var moveSaveCalls=0,moveOriginalSave=saveDecks;saveDecks=function(){moveSaveCalls++;return moveOriginalSave();}');
  return s;
}
function assertMoveRejected(s,expression,label=''){
  const memory=s.run('JSON.stringify(decks)'),disk=s.data.get('decks'),writes=s.writes.length,
    source=s.run('decks[0].words'),target=s.run('decks[1].words'),active=s.run('words'),calls=s.run('moveSaveCalls');
  const result=s.run(expression);
  assert.equal(result.ok,false,label);assert.equal(typeof result.error,'string',label);assert.ok(result.error.length,label);
  assert.equal(s.run('JSON.stringify(decks)'),memory,label);assert.equal(s.data.get('decks'),disk,label);
  assert.equal(s.run('decks[0].words'),source,label);assert.equal(s.run('decks[1].words'),target,label);
  assert.equal(s.run('words'),active,label);assert.equal(s.writes.length,writes,label);
  assert.equal(s.run('moveSaveCalls'),calls,label);
}
test('moving one word preserves its entire record and persists both decks immediately',()=>{
  const s=moveSetup();
  s.run('var movedWord=words[1],movedExamples=movedWord.example,movedNotes=movedWord.note,movedCustom=movedWord.custom');
  const original=s.run('JSON.stringify(movedWord)'),sourceStats=s.run('decks[0].stats'),targetStats=s.run('decks[1].stats'),dupes=s.run('decks[0].dupes');
  const result=s.run('moveWordsToDeck("week5","week7",[words[1]],moveSourceWords)');
  assert.equal(result.ok,true);assert.equal(result.count,1);assert.equal(s.run('moveSaveCalls'),1);
  assert.equal(s.run('words.map(w=>w.eng).join(",")'),'cat,bird');
  assert.equal(s.run('decks[1].words.map(w=>w.eng).join(",")'),'fish,dog');
  assert.equal(s.run('decks[1].words[1]===movedWord'),true);
  assert.equal(s.run('JSON.stringify(movedWord)'),original);
  assert.equal(s.run('movedWord.example===movedExamples&&movedWord.note===movedNotes&&movedWord.custom===movedCustom'),true);
  assert.equal(s.run('words===decks[0].words&&words!==moveSourceWords&&decks[1].words!==moveTargetWords'),true);
  assert.equal(s.run('activeDeckId'),'week5');assert.equal(s.run('decks[0].stats'),sourceStats);
  assert.equal(s.run('decks[1].stats'),targetStats);assert.equal(s.run('decks[0].dupes'),dupes);
  const again=setup(Object.fromEntries(s.data));
  assert.equal(again.run('words.map(w=>w.eng).join(",")'),'cat,bird');
  assert.equal(again.run('JSON.stringify(decks[1].words[1])'),original);
  assert.deepEqual(JSON.parse(s.data.get('decks')).map(deck=>deck.words.map(word=>word.eng)),[['cat','bird'],['fish','dog']]);
});
test('moving multiple words follows their source order and counts duplicate selections once',()=>{
  const s=moveSetup();s.run('var firstMoveWord=words[0],lastMoveWord=words[2]');
  const result=s.run('moveWordsToDeck("week5","week7",[lastMoveWord,firstMoveWord,lastMoveWord],moveSourceWords)');
  assert.equal(result.ok,true);assert.equal(result.count,2);assert.equal(s.run('moveSaveCalls'),1);
  assert.equal(s.run('words.map(w=>w.eng).join(",")'),'dog');
  assert.equal(s.run('decks[1].words.map(w=>w.eng).join(",")'),'fish,cat,bird');
  assert.equal(s.run('decks[1].words[1]===firstMoveWord&&decks[1].words[2]===lastMoveWord'),true);
});
test('moving every word leaves a usable empty source deck and does not change the active deck',()=>{
  const s=moveSetup(),result=s.run('moveWordsToDeck("week5","week7",words.slice().reverse(),moveSourceWords)');
  assert.equal(result.ok,true);assert.equal(result.count,3);assert.equal(s.run('words.length'),0);
  assert.equal(s.run('words===decks[0].words'),true);assert.equal(s.run('activeDeckId'),'week5');
  assert.equal(s.run('decks[1].words.map(w=>w.eng).join(",")'),'fish,cat,dog,bird');
  const again=setup(Object.fromEntries(s.data));assert.equal(again.run('words.length'),0);
  assert.equal(again.run('activeDeckId'),'week5');
});
test('word movement rejects invalid decks, empty selections and nonmember word references without writing',()=>{
  const cases=[
    ['missing target','moveWordsToDeck("week5","missing",[words[0]],moveSourceWords)'],
    ['same deck','moveWordsToDeck("week5","week5",[words[0]],moveSourceWords)'],
    ['missing source','moveWordsToDeck("missing","week7",[words[0]],moveSourceWords)'],
    ['inactive source','moveWordsToDeck("week7","week5",[decks[1].words[0]],decks[1].words)'],
    ['empty selection','moveWordsToDeck("week5","week7",[],moveSourceWords)'],
    ['null selection','moveWordsToDeck("week5","week7",null,moveSourceWords)'],
    ['copied word','moveWordsToDeck("week5","week7",[{...words[0]}],moveSourceWords)'],
    ['foreign word','moveWordsToDeck("week5","week7",[decks[1].words[0]],moveSourceWords)'],
    ['invalid member','moveWordsToDeck("week5","week7",[words[0],null],moveSourceWords)']
  ];
  for(const [label,expression] of cases)assertMoveRejected(moveSetup(),expression,label);
});
test('a move opened before a word is removed, a deck switches or the source array changes is rejected',()=>{
  const cases=[
    ['removed word','var staleMoveWord=words[0];words.splice(0,1);saveDecks()',
      'moveWordsToDeck("week5","week7",[staleMoveWord],moveSourceWords)'],
    ['replaced active array','words=words.slice();decks[0].words=words;saveDecks()',
      'moveWordsToDeck("week5","week7",[words[0]],moveSourceWords)'],
    ['detached deck array','decks[0].words=words.slice()',
      'moveWordsToDeck("week5","week7",[words[0]],moveSourceWords)'],
    ['switched deck','activeDeckId="week7";words=decks[1].words',
      'moveWordsToDeck("week5","week7",[moveSourceWords[0]],moveSourceWords)']
  ];
  for(const [label,change,expression] of cases){const s=moveSetup();s.run(change);assertMoveRejected(s,expression,label);}
});
test('normalized duplicates in the target or the selection reject the whole move',()=>{
  for(const duplicate of ['target','selection']){
    const s=moveSetup();
    s.run(duplicate==='target'?'decks[1].words.push({eng:"  ＤＯＧ ",kor:"이미 있는 단어"});saveDecks()':'words.push({eng:"  ＤＯＧ ",kor:"중복 단어"});saveDecks()');
    assertMoveRejected(s,duplicate==='target'
      ?'moveWordsToDeck("week5","week7",[words[0],words[1]],moveSourceWords)'
      :'moveWordsToDeck("week5","week7",[words[1],words[3]],moveSourceWords)',duplicate);
  }
});
test('moving from the wrong notebook to an ordinary deck checks other ordinary decks',()=>{
  const s=moveSetup();
  s.run(String.raw`decks[0].kind='wrong';decks.push({id:'week8',name:'8주차',words:[{eng:'Take  Care',kor:'돌보다'}]});
    words.push({eng:'ＴＡＫＥ\nCARE',kor:'돌봐 주다'});saveDecks()`);
  assertMoveRejected(s,'moveWordsToDeck("week5","week7",[words[1],words[3]],moveSourceWords)');
  assert.equal(s.run('moveWordsToDeck("week5","week7",[words[1]],moveSourceWords).ok'),true);
});
test('moving to a wrong notebook only screens the destination and selected words',()=>{
  const s=moveSetup();
  s.run(`decks[1].kind='wrong';decks.push({id:'week8',name:'8주차',words:[{eng:'ＤＯＧ',kor:'개'}]});saveDecks()`);
  assert.equal(s.run('moveWordsToDeck("week5","week7",[words[1]],moveSourceWords).ok'),true);
  assert.equal(s.run('decks[1].words.at(-1).eng'), 'dog');
});
test('quota errors and conflicting external saves roll back both deck arrays and protect disk data',()=>{
  for(const failure of ['quota','conflict']){
    const s=moveSetup();
    const memory=s.run('JSON.stringify(decks)'),source=s.run('words'),target=s.run('decks[1].words'),moved=s.run('words[1]');
    let disk=s.data.get('decks');
    if(failure==='quota')s.context.localStorage.setItem=()=>{throw Error('quota');};
    else{
      const latest=JSON.parse(disk);latest[1].words.push({eng:'external',kor:'다른 창에서 저장'});
      disk=JSON.stringify(latest);s.data.set('decks',disk);
    }
    const result=s.run('moveWordsToDeck("week5","week7",[words[1]],moveSourceWords)');
    assert.equal(result.ok,false,failure);assert.equal(typeof result.error,'string',failure);
    assert.equal(s.run('moveSaveCalls'),1,failure);assert.equal(s.run('JSON.stringify(decks)'),memory,failure);
    assert.equal(s.run('words'),source,failure);assert.equal(s.run('decks[0].words'),source,failure);
    assert.equal(s.run('decks[1].words'),target,failure);assert.equal(s.run('words[1]'),moved,failure);
    assert.equal(s.data.get('decks'),disk,failure);
    const again=setup(Object.fromEntries(s.data));
    assert.equal(again.run('words.map(w=>w.eng).join(",")'),'cat,dog,bird',failure);
    assert.equal(again.run('decks[1].words.map(w=>w.eng).join(",")'),failure==='conflict'?'fish,external':'fish',failure);
  }
});
test('a failed move can be retried after storage becomes writable without losing any word',()=>{
  const s=moveSetup(),write=s.context.localStorage.setItem;
  s.context.localStorage.setItem=()=>{throw Error('quota');};
  assert.equal(s.run('moveWordsToDeck("week5","week7",[words[1]],moveSourceWords).ok'),false);
  s.context.localStorage.setItem=write;
  const result=s.run('moveWordsToDeck("week5","week7",[words[1]],moveSourceWords)');
  assert.equal(result.ok,true);assert.equal(result.count,1);assert.equal(s.run('moveSaveCalls'),2);
  const again=setup(Object.fromEntries(s.data));
  assert.equal(again.run('words.map(w=>w.eng).join(",")'),'cat,bird');
  assert.equal(again.run('decks[1].words.map(w=>w.eng).join(",")'),'fish,dog');
});

function globalRegistrationInitial(){
  return {decks:JSON.stringify([
    {id:'a',name:'기본 단어장',words:[{eng:'cat',kor:'고양이',example:['Local one.','Local two.'],
      note:[{eng:'kitten',kor:'새끼 고양이'}],mastered:true,wrong:true,wrongResult:'correct',custom:{keep:1}}],stats:{},dupes:[]},
    {id:'b',name:'다른 단어장',words:[{eng:'dog',kor:'개',example:['Foreign example.'],note:'다른 단어장 메모'},
      {eng:'Take  Care',kor:'돌보다',example:['Keep this example.']}],stats:{},dupes:[]},
    {id:'wrong',name:'오답노트',words:[{eng:'CAT',kor:'독립 복사본',note:'원본과 별도 메모'},
      {eng:'look after',kor:'보살피다',example:['Wrong deck example.']}],stats:{},dupes:[]}
  ]),activeDeckId:'a'};
}
test('headword screening normalizes NFKC case and whitespace and reads the active live word array',()=>{
  const s=setup(globalRegistrationInitial());
  assert.equal(s.run('normalizeHeadword("  ＴＡＫＥ\\u3000\\n  ＣＡＲＥ\\t ")'),'take care');
  assert.equal(s.run('findWordDuplicates("take\\n care")[0].deckId'),'b');
  assert.equal(s.run('findWordDuplicates("take care")[0].number'),2);
  assert.equal(s.run('findWordDuplicates(" LOOK  AFTER ").length'),0);
  assert.equal(s.run('getAllWordEntries().find(entry=>entry.key==="look after").isWrongDeck'),true);
  s.run('words=[{eng:" Cat\\nnap ",kor:"선택한 단어장의 최신 배열"}]');
  assert.equal(s.run('getAllWordEntries().find(entry=>entry.isActive).word===words[0]'),true);
  assert.equal(s.run('getAllWordEntries().some(entry=>entry.isActive&&entry.key==="cat")'),false);
  assert.equal(s.run('findWordDuplicates("catnap").length'),0);
  assert.equal(s.run('findWordDuplicates("cat nap",words[0]).length'),0);
  const entry=JSON.parse(s.run('JSON.stringify(findWordDuplicates("cat nap")[0],(key,value)=>key==="word"?undefined:value)'));
  assert.deepEqual(entry,{deckId:'a',deckName:'기본 단어장',index:0,number:1,eng:' Cat\nnap ',kor:'선택한 단어장의 최신 배열',key:'cat nap',isActive:true,isWrongDeck:false});
});
test('manual registration blocks ordinary-deck English but allows words found only in wrong notes',()=>{
  const s=registrationSetup(globalRegistrationInitial()),disk=s.data.get('decks'),before=s.run('JSON.stringify(decks)'),writes=s.writes.length;
  const register=(eng,kor)=>{
    s.elements.eng.value=eng;s.elements.kor.value=kor;s.elements.exampleInput.value='Keep draft.';
    s.run('addWord()');
  };
  register(' ＤＯＧ ','입력한 뜻');
  assert.equal(s.run('words.length'),1);assert.equal(s.run('JSON.stringify(decks)'),before);
  assert.equal(s.data.get('decks'),disk);assert.equal(s.writes.length,writes);
  assert.ok([...s.alerts,...s.toasts].some(message=>message.includes('다른 단어장 1번')));
  assert.equal(s.elements.eng.value,' ＤＯＧ ');assert.equal(s.elements.exampleInput.value,'Keep draft.');
  assert.deepEqual(s.sounds,['error']);assert.equal(s.renders,0);
  const wrong=s.run('JSON.stringify(decks[2])');
  register('LOOK\n  AFTER','새로 등록한 뜻');
  assert.equal(s.run('words.length'),2);assert.equal(s.run('normalizeHeadword(words[1].eng)'),'look after');
  assert.equal(s.run('words[1].kor'),'새로 등록한 뜻');assert.equal(s.run('JSON.stringify(decks[2])'),wrong);
  const again=setup(Object.fromEntries(s.data));assert.equal(again.run('words.length'),2);
  assert.equal(again.run('decks[2].words[1].kor'),'보살피다');
});
test('bulk registration screens ordinary decks and same-batch entries while allowing wrong-note copies',()=>{
  const s=registrationSetup(globalRegistrationInitial()),foreign=s.run('JSON.stringify(decks.slice(1))');
  const drafts=[
    ['bird','새','Saved bird.'],['ＢＩＲＤ','다른 뜻','Keep duplicate draft.'],
    [' take\n care ','돌보다','Keep cross-deck draft.'],['LOOK   AFTER','보살피다','Keep wrong-deck draft.'],
    ['fish','물고기','Saved fish.']
  ];
  drafts.forEach(values=>s.context.addBulkRow(...values));s.run('bulkAdd()');
  assert.equal(s.run('words.map(word=>word.eng).join(",")'),'cat,bird,LOOK   AFTER,fish');
  assert.equal(s.run('JSON.stringify(decks.slice(1))'),foreign);
  assert.equal(s.run('words[1].example'),'Saved bird.');assert.equal(s.run('words[2].example'),'Keep wrong-deck draft.');assert.equal(s.run('words[3].example'),'Saved fish.');
  assert.deepEqual(s.rows.map(row=>Object.values(row.inputs).map(input=>input.value)),drafts.slice(1,3));
  assert.ok(s.alerts.some(message=>message.includes('기본 단어장 2번')&&message.includes('다른 단어장 2번')));
  assert.equal(s.alerts.some(message=>message.includes('오답노트 2번')),false);
  assert.ok(s.toasts.some(message=>message.includes('중복 2행 제외')));
  const again=setup(Object.fromEntries(s.data));assert.equal(again.run('words.length'),4);
  assert.equal(again.run('words[0].note[0].eng'),'kitten');
});
test('CSV import skips ordinary-deck and same-batch English but allows wrong-note copies without changing them',()=>{
  const s=registrationSetup(globalRegistrationInitial()),foreign=s.run('JSON.stringify(decks.slice(1))'),note=s.run('words[0].note'),custom=s.run('words[0].custom');
  const csv='English,Meaning,Example\n\nＣＡＴ,새 뜻,New local example.\ndog,덮지 말아야 할 뜻,Foreign replacement.\nbird,새,First bird.\n ＢＩＲＤ ,둘째 행의 뜻,Second bird.\nLOOK   AFTER,복제 금지,Wrong replacement.';
  s.context.importCsv=csv;
  const result=JSON.parse(s.run('JSON.stringify(addFromCsvText(importCsv,"새 시트"))'));
  assert.equal(result.saved,true);assert.equal(result.added,2);assert.equal(result.updated,2);
  assert.deepEqual(result.skipped.map(entry=>[entry.row,entry.reason]),[[4,'existing'],[6,'batch']]);
  assert.deepEqual(result.skipped[0].locations.map(location=>[location.deckId,location.number]),[['b',1]]);
  assert.deepEqual(result.skipped[1].locations.map(location=>[location.deckId,location.number]),[['a',2]]);
  assert.equal(result.dups.some(entry=>entry.locations.some(location=>location.deckId==='wrong')),false);
  assert.equal(s.run('words.map(word=>word.eng).join(",")'),'cat,bird,LOOK   AFTER');
  assert.equal(s.run('words[0].kor'),'새 뜻');assert.equal(s.run('words[1].kor'),'새');
  assert.equal(s.run('words[0].example.join("|")'),'Local one.|Local two.|New local example.');
  assert.equal(s.run('words[1].example'),'First bird.');
  assert.equal(s.run('words[2].example'),'Wrong replacement.');
  assert.equal(s.run('words[0].note'),note);assert.equal(s.run('words[0].custom'),custom);
  assert.equal(s.run('words[0].mastered&&words[0].wrong&&words[0].wrongResult==="correct"'),true);
  assert.equal(s.run('JSON.stringify(decks.slice(1))'),foreign);
  const again=setup(Object.fromEntries(s.data));assert.equal(again.run('words[1].kor'),'새');
  assert.equal(again.run('words[0].note[0].eng'),'kitten');
  assert.equal(again.run('decks[2].words[0].kor'),'독립 복사본');
});
test('CSV import keeps vocabulary matching its tab name and ignores one-cell titles and headers',()=>{
  const s=registrationSetup();
  s.context.importCsv='Animals,,\nEnglish,Meaning,Example\nAnimals,동물,Animals need water.\nDog,개';
  const result=s.run('addFromCsvText(importCsv,"Animals")');
  assert.equal(result.saved,true);
  assert.equal(result.added,2);
  const storedWords=JSON.parse(s.data.get('decks'))[0].words;
  assert.deepEqual(storedWords.map(({eng,kor})=>[eng,kor]),[['Animals','동물'],['Dog','개']]);
  assert.equal(storedWords[0].example,'Animals need water.');
});
test('word edits block ordinary-deck English collisions while unchanged normalized names remain editable',()=>{
  const s=registrationSetup(globalRegistrationInitial()),before=s.run('JSON.stringify(decks)'),disk=s.data.get('decks'),writes=s.writes.length;
  assert.equal(s.run('persistWordEdit(words[0],"ＤＯＧ","충돌",["Unsaved."])'),false);
  assert.equal(s.run('persistWordEdit(words[0],"take\\n care","충돌",["Unsaved."])'),false);
  assert.equal(s.run('JSON.stringify(decks)'),before);assert.equal(s.data.get('decks'),disk);assert.equal(s.writes.length,writes);
  assert.ok(s.toasts.some(message=>message.includes('다른 단어장 1번')));assert.ok(s.toasts.some(message=>message.includes('다른 단어장 2번')));
  assert.equal(s.run('persistWordEdit(words[0],"ＣＡＴ","원본만 수정",["Saved one.","Saved two."])'),true);
  assert.equal(s.run('decks[2].words[0].kor'),'독립 복사본');
  assert.equal(s.run('words[0].note[0].eng'),'kitten');
  const again=setup(Object.fromEntries(s.data));assert.equal(again.run('words[0].eng'),'ＣＡＴ');assert.equal(again.run('words[0].kor'),'원본만 수정');
});
test('inline study and list editors keep their drafts and edit mode after global duplicate rejection',()=>{
  const s=registrationSetup(globalRegistrationInitial()),disk=s.data.get('decks');
  vm.runInContext(app.slice(app.indexOf('function startEdit('),app.indexOf('function exportBackup(')),s.context);
  vm.runInContext(app.slice(app.indexOf('function lsStartEdit('),app.indexOf('let lsAutoSpeak=')),s.context);
  Object.assign(s.elements,{editEng:{value:' ＤＯＧ '},editKor:{value:'입력한 뜻'},editEx:{value:'Saved draft.'},
    lsEditEng:{value:'TAKE\n CARE'},lsEditKor:{value:'목록 초안'},lsEditEx:{value:'List draft.'}});
  s.run('editIndex=0;lsEditIndex=0');
  s.run('saveEdit(0)');assert.equal(s.run('editIndex'),0);assert.equal(s.elements.editEng.value,' ＤＯＧ ');
  s.run('lsSaveEdit(0)');assert.equal(s.run('lsEditIndex'),0);assert.equal(s.elements.lsEditEng.value,'TAKE\n CARE');
  assert.equal(s.run('words[0].eng'),'cat');assert.equal(s.run('words[0].kor'),'고양이');assert.equal(s.data.get('decks'),disk);
});
test('Google Sheet duplicate reporting names the skipped foreign deck and word number without replacing it',async()=>{
  const s=sheetImportSetup(),foreign=s.run('JSON.stringify(decks[1])'),pending=s.run('importGoogleSheet({sheet:"Sheet"})');
  s.requests[0].resolve('ＤＯＧ,덮어쓰면 안 되는 뜻,Unsaved foreign example.');
  const result=await pending;
  assert.equal(result.saved,true);assert.equal(result.added,0);assert.equal(result.updated,0);assert.equal(result.skipped.length,1);
  assert.equal(result.skipped[0].locations[0].deckName,'B');assert.equal(result.skipped[0].locations[0].number,1);
  assert.equal(s.run('JSON.stringify(decks[1])'),foreign);assert.equal(s.run('words.length'),1);
  assert.ok(s.alerts.some(message=>message.includes('중복 입력 1행 제외')&&message.includes('등록 위치: B 1번')));
  assert.deepEqual(s.sounds,['boundary']);
});
test('intentional wrong-notebook copies remain separate from proactive registration screening',()=>{
  const initial={decks:JSON.stringify([
    {id:'a',name:'A',words:[{eng:'cat',kor:'고양이',example:['Saved example.'],note:[{eng:'kitten',kor:'새끼'}]}],stats:{},dupes:[]},
    {id:'wrong',name:'오답노트',words:[],stats:{},dupes:[]}
  ]),activeDeckId:'a'};
  const s=registrationSetup(initial);s.context.renderDeckPanel=()=>{};
  vm.runInContext(app.slice(app.indexOf('function findWrongDeck('),app.indexOf('function markCorrect(')),s.context);
  assert.equal(s.run('duplicate("ＣＡＴ")'),true);s.run('addToWrongDeck(words[0])');
  assert.equal(s.run('decks[1].words.length'),1);assert.equal(s.run('decks[1].words[0].eng'),'cat');
  assert.equal(s.run('decks[1].words[0].example[0]'),'Saved example.');assert.equal(s.run('decks[1].words[0].note[0].eng'),'kitten');
  assert.equal(s.run('findWordDuplicates("cat").length'),1);
  assert.equal(s.run('getAllWordEntries().filter(entry=>entry.key==="cat").length'),2);
});

test('wrong-notebook identification prefers its saved ID, supports renaming, and does not exclude ordinary wrong-marked words',()=>{
  const initial=globalRegistrationInitial(),decks=JSON.parse(initial.decks);
  decks[2].name='다시 볼 단어';decks[1].words[0].wrong=true;
  decks.push({id:'named-wrong',name:'오답 별도 단어장',words:[{eng:'turtle',kor:'거북이'}],stats:{},dupes:[]});
  initial.decks=JSON.stringify(decks);initial.wrongDeckId='wrong';
  const s=setup(initial),writes=s.writes.length;
  assert.equal(s.run('duplicateWrongDeckId()'),'wrong');
  assert.deepEqual(JSON.parse(s.run('JSON.stringify([...new Set(getAllWordEntries().filter(entry=>entry.isWrongDeck).map(entry=>entry.deckId))])')),['wrong','named-wrong']);
  assert.equal(s.run('findWordDuplicates("look after").length'),0);
  assert.equal(s.run('findWordDuplicates("turtle").length'),0);
  assert.equal(s.run('findWordDuplicates("cat")[0].deckId'),'a');
  assert.equal(s.run('findWordDuplicates("cat")[0].word.wrong'),true);
  assert.equal(s.run('findWordDuplicates("dog")[0].deckId'),'b');
  assert.equal(s.run('findWordDuplicates("dog")[0].word.wrong'),true);
  assert.equal(s.writes.length,writes);
  const fallback=globalRegistrationInitial();fallback.wrongDeckId='deleted-wrong-deck';
  const f=setup(fallback);assert.equal(f.run('duplicateWrongDeckId()'),'wrong');
  assert.equal(f.run('getAllWordEntries().find(entry=>entry.deckId==="wrong").isWrongDeck'),true);
  assert.equal(f.run('findWordDuplicates("look after").length'),0);
});
test('registration inside the wrong notebook accepts ordinary-deck words and prevents its own normalized duplicates',()=>{
  for(const source of ['manual','bulk','csv']){
    const initial=globalRegistrationInitial();initial.activeDeckId='wrong';
    const s=registrationSetup(initial),ordinary=s.run('JSON.stringify(decks.slice(0,2))');
    if(source==='manual'){
      s.elements.eng.value='dog';s.elements.kor.value='오답노트에 따로 등록';s.run('addWord()');
    }else if(source==='bulk'){
      s.context.addBulkRow('dog','오답노트에 따로 등록','원래 예문');
      s.context.addBulkRow('ＤＯＧ','반복 입력은 제외','보존할 초안');s.run('bulkAdd()');
      assert.equal(s.rows.length,1);assert.equal(s.rows[0].inputs['.bulkEng'].value,'ＤＯＧ');
    }else{
      const result=s.run('addFromCsvText("dog,오답노트에 따로 등록,원래 예문\\nＤＯＧ,반복 입력은 제외,반복 예문","Sheet")');
      assert.equal(result.added,1);assert.equal(result.skipped.length,1);assert.equal(result.skipped[0].reason,'batch');
    }
    assert.equal(s.run('words.length'),3,source);assert.equal(s.run('words[2].eng'),'dog',source);
    assert.equal(s.run('words[2].kor'),'오답노트에 따로 등록',source);
    assert.equal(s.run('JSON.stringify(decks.slice(0,2))'),ordinary,source);
    assert.equal(s.run('getDuplicateWordEntries().every(entry=>entry.deckId==="wrong"&&entry.isWrongDeck)'),true);
    assert.equal(s.run('findWordDuplicates("ＤＯＧ").length'),1);
    assert.equal(s.run('findWordDuplicates("dog")[0].number'),3);
    const disk=s.data.get('decks'),writes=s.writes.length;
    s.elements.eng.value=' ＤＯＧ ';s.elements.kor.value='같은 오답노트 안의 반복';s.run('addWord()');
    assert.equal(s.run('words.length'),3);assert.equal(s.data.get('decks'),disk);assert.equal(s.writes.length,writes);
    assert.ok(s.alerts.some(message=>message.includes('오답노트 3번')));
    assert.equal(s.run('words[0].note'),'원본과 별도 메모');
  }
});
test('edit collision scope follows the edited word owner rather than the currently active page',()=>{
  const s=registrationSetup(globalRegistrationInitial()),wrong=s.run('JSON.stringify(decks[2])');
  assert.equal(s.run('findWordDuplicates("dog",decks[2].words[0]).length'),0);
  assert.equal(s.run('findWordDuplicates("look after",decks[2].words[0])[0].deckId'),'wrong');
  assert.equal(s.run('findWordDuplicates("look after",words[0]).length'),0);
  assert.equal(s.run('persistWordEdit(words[0],"look after","일반 단어장에서 따로 수정",["Saved."])'),true);
  assert.equal(s.run('JSON.stringify(decks[2])'),wrong);
  assert.equal(s.run('words[0].note[0].eng'),'kitten');
  s.run('activeDeckId="wrong";words=decks[2].words;stats=decks[2].stats;dupes=decks[2].dupes');
  assert.equal(s.run('findWordDuplicates("dog",decks[0].words[0])[0].deckId'),'b');
  assert.equal(s.run('findWordDuplicates("take care",words[0]).length'),0);
  assert.equal(s.run('findWordDuplicates("look after",words[0])[0].deckId'),'wrong');
  assert.equal(s.run('getDuplicateWordEntries("a").some(entry=>entry.isWrongDeck)'),false);
});

function auditedDeletionInitial(){
  const initial=globalRegistrationInitial(),decks=JSON.parse(initial.decks);
  decks[0].words.push({eng:'cat',kor:'같은 단어장의 다른 기록',example:['Keep the second cat.'],note:'남겨 둘 메모',custom:{keep:2}},
    {eng:'bird',kor:'새',example:['Keep the bird.'],note:[{eng:'wing',kor:'날개'}]});
  decks[0].stats={correct:7,custom:3};decks[0].dupes=[{eng:'cat',sheets:['Saved sheet'],n:2}];
  decks[1].words[0].eng='cat';decks[1].words[0].kor='다른 단어장 고양이';decks[1].stats={correct:4};
  initial.decks=JSON.stringify(decks);return initial;
}
test('audit deletion removes only the selected inactive record and persists the latest active word array',()=>{
  const s=setup(auditedDeletionInitial());
  s.run('words=words.concat({eng:"latest",kor:"활성 배열의 최신 단어",example:["Newest."]});var deletionEntry=getAllWordEntries().find(entry=>entry.deckId==="b"&&entry.index===0);var deletionBefore={words,target:decks[1].words,remaining:decks[1].words[1],wrong:decks[2].words,stats,dupes,targetStats:decks[1].stats};');
  const word=s.run('deletionEntry.word'),wrong=s.run('JSON.stringify(decks[2])');
  const result=s.run('removeAuditedWord(deletionEntry)');
  assert.equal(result.ok,true);assert.equal(result.deckId,'b');assert.equal(result.isActive,false);assert.equal(result.index,0);assert.equal(result.remainingCount,1);assert.equal(result.word,word);
  assert.equal(s.run('words===deletionBefore.words&&decks[0].words===words'),true);
  assert.equal(s.run('decks[1].words!==deletionBefore.target&&deletionBefore.target.length===2'),true);
  assert.equal(s.run('decks[1].words[0]===deletionBefore.remaining'),true);
  assert.equal(s.run('stats===deletionBefore.stats&&dupes===deletionBefore.dupes&&decks[1].stats===deletionBefore.targetStats'),true);
  assert.equal(s.run('JSON.stringify(decks[2])'),wrong);assert.equal(s.run('activeDeckId'),'a');
  const again=setup(Object.fromEntries(s.data));
  assert.equal(again.run('words.length'),4);assert.equal(again.run('words[3].eng'),'latest');
  assert.equal(again.run('decks[1].words.map(word=>word.eng).join(",")'),'Take  Care');
  assert.equal(again.run('words[0].eng'),'cat');assert.equal(again.run('words[1].eng'),'cat');
  assert.equal(again.run('decks[2].words[0].eng'),'CAT');
});
test('audit deletion of an active duplicate synchronizes arrays without changing remaining fields or UI indices',()=>{
  const s=setup(auditedDeletionInitial());
  Object.assign(s.context,{currentIndex:2,cardHistory:[0,2],recentSeen:[1,2]});
  s.run('var deletionEntry=getAllWordEntries().find(entry=>entry.deckId==="a"&&entry.index===0);var deletionBefore={words,remaining:words.slice(1),stats,dupes,foreign:decks[1].words,wrong:decks[2].words};');
  const remaining=s.run('JSON.stringify(words.slice(1))'),otherDecks=s.run('JSON.stringify(decks.slice(1))');
  const result=s.run('removeAuditedWord(deletionEntry)');
  assert.equal(result.ok,true);assert.equal(result.isActive,true);assert.equal(result.index,0);assert.equal(result.remainingCount,2);
  assert.equal(s.run('decks[0].words===words&&words!==deletionBefore.words'),true);
  assert.equal(s.run('deletionBefore.words.length'),3);
  assert.equal(s.run('words.every((word,index)=>word===deletionBefore.remaining[index])'),true);
  assert.equal(s.run('JSON.stringify(words)'),remaining);assert.equal(s.run('JSON.stringify(decks.slice(1))'),otherDecks);
  assert.equal(s.run('stats===deletionBefore.stats&&dupes===deletionBefore.dupes'),true);
  assert.equal(s.run('currentIndex'),2);assert.equal(s.run('cardHistory.join(",")'),'0,2');assert.equal(s.run('recentSeen.join(",")'),'1,2');
  const again=setup(Object.fromEntries(s.data));
  assert.equal(again.run('words.length'),2);assert.equal(again.run('words[0].note'),'남겨 둘 메모');
  assert.equal(again.run('words[0].custom.keep'),2);assert.equal(again.run('stats.correct'),7);assert.equal(again.run('dupes[0].n'),2);
});
test('audit deletion leaves a usable empty deck when its final active or inactive word is removed',()=>{
  for(const deckId of ['a','b']){
    const initial=globalRegistrationInitial(),decks=JSON.parse(initial.decks);
    decks[1].words=decks[1].words.slice(0,1);initial.decks=JSON.stringify(decks);
    const s=setup(initial),wrong=s.run('JSON.stringify(decks[2])');
    s.context.targetDeletionDeck=deckId;
    const result=s.run('removeAuditedWord(getAllWordEntries().find(entry=>entry.deckId===targetDeletionDeck))');
    assert.equal(result.ok,true);assert.equal(result.remainingCount,0);assert.equal(result.isActive,deckId==='a');
    assert.equal(s.run('decks.length'),3);assert.equal(s.run('decks.find(deck=>deck.id===targetDeletionDeck).words.length'),0);
    assert.equal(s.run('JSON.stringify(decks[2])'),wrong);
    if(deckId==='a')assert.equal(s.run('words===decks[0].words&&words.length===0'),true);
    const again=setup(Object.fromEntries(s.data));again.context.targetDeletionDeck=deckId;
    assert.equal(again.run('decks.find(deck=>deck.id===targetDeletionDeck).words.length'),0);
    assert.equal(again.run('decks[2].words[0].note'),'원본과 별도 메모');
  }
});
test('audit deletion rejects invalid or stale entry identity and English or meaning snapshots without writes',()=>{
  for(const scenario of ['null','missing-snapshot','missing-deck','wrong-deck','removed-word','replaced-array','changed-English','changed-meaning']){
    const s=setup(auditedDeletionInitial());
    s.run('var deletionEntry=getAllWordEntries().find(entry=>entry.deckId==="a"&&entry.index===0);');
    if(scenario==='null')s.run('deletionEntry=null');
    else if(scenario==='missing-snapshot')s.run('delete deletionEntry.eng');
    else if(scenario==='missing-deck')s.run('deletionEntry.deckId="absent"');
    else if(scenario==='wrong-deck')s.run('deletionEntry.deckId="b"');
    else if(scenario==='removed-word')s.run('words=decks[0].words=words.slice(1)');
    else if(scenario==='replaced-array')s.run('words=decks[0].words=words.map(word=>({...word}))');
    else if(scenario==='changed-English')s.run('deletionEntry.word.eng="changed"');
    else s.run('deletionEntry.word.kor="바뀐 뜻"');
    s.run('var deletionBefore={decks,words,activeWords:decks[0].words,foreign:decks[1].words,wrong:decks[2].words};');
    const memory=s.run('JSON.stringify(decks)'),disk=s.data.get('decks'),writes=s.writes.length;
    const result=s.run('removeAuditedWord(deletionEntry)');
    assert.equal(result.ok,false,scenario);assert.equal(typeof result.error,'string',scenario);
    assert.equal(s.run('JSON.stringify(decks)'),memory,scenario);assert.equal(s.data.get('decks'),disk,scenario);assert.equal(s.writes.length,writes,scenario);
    assert.equal(s.run('decks===deletionBefore.decks&&words===deletionBefore.words&&decks[0].words===deletionBefore.activeWords&&decks[1].words===deletionBefore.foreign&&decks[2].words===deletionBefore.wrong'),true,scenario);
  }
});
test('audit deletion rolls back exact live and deck arrays on quota errors, disk conflicts or thrown writers',()=>{
  for(const deckId of ['a','b']){
    for(const failure of ['quota','conflict','throw']){
      const s=setup(auditedDeletionInitial());s.context.targetDeletionDeck=deckId;
      s.run('words=words.slice();var deletionEntry=getAllWordEntries().find(entry=>entry.deckId===targetDeletionDeck&&entry.index===0);var deletionBefore={decks,words,activeWords:decks[0].words,targetWords:decks.find(deck=>deck.id===targetDeletionDeck).words,wrong:decks[2].words,stats,dupes,activeDeckId};');
      const memory=s.run('JSON.stringify(decks)'),target=s.run('deletionEntry.word');
      let disk=s.data.get('decks');
      if(failure==='quota')s.context.localStorage.setItem=()=>{throw Error('quota');};
      else if(failure==='conflict'){
        const latest=JSON.parse(disk);latest[1].words.push({eng:'external',kor:'다른 창에서 추가한 단어'});
        disk=JSON.stringify(latest);s.data.set('decks',disk);
      }else s.context.saveDecks=()=>{throw Error('writer failed');};
      const result=s.run('removeAuditedWord(deletionEntry)');
      assert.equal(result.ok,false,deckId+' '+failure);assert.match(result.error,/삭제하지 않았습니다/);
      assert.equal(s.run('decks===deletionBefore.decks&&words===deletionBefore.words&&decks[0].words===deletionBefore.activeWords&&decks.find(deck=>deck.id===targetDeletionDeck).words===deletionBefore.targetWords&&decks[2].words===deletionBefore.wrong'),true,deckId+' '+failure);
      assert.equal(s.run('stats===deletionBefore.stats&&dupes===deletionBefore.dupes&&activeDeckId===deletionBefore.activeDeckId'),true);
      assert.equal(s.run('JSON.stringify(decks)'),memory);assert.equal(s.data.get('decks'),disk);
      assert.equal(s.run('decks.find(deck=>deck.id===targetDeletionDeck).words.includes(deletionEntry.word)'),true);
      assert.equal(s.run('deletionEntry.word'),target);assert.equal(target.eng,'cat');
      const again=setup(Object.fromEntries(s.data));again.context.targetDeletionDeck=deckId;
      assert.equal(again.run('decks.find(deck=>deck.id===targetDeletionDeck).words[0].eng'),'cat');
      assert.equal(again.run('decks[2].words[0].note'),'원본과 별도 메모');
    }
  }
});


test('all wrong notebook identities are excluded while ordinary wrong-marked originals remain eligible',()=>{
  const initial=globalRegistrationInitial(),model=JSON.parse(initial.decks);
  model.push({id:'spaced',name:'📕 오\u3000답 노트 ２',words:[{eng:'cat',kor:'띄어 쓴 오답 복사본'}]},
    {id:'deck_wrong_123',name:'다시 볼 단어',words:[{eng:'cat',kor:'이름 바꾼 복사본'}]},
    {id:'marked',name:'개인 복습',kind:'wrong',words:[{eng:'cat',kor:'표시한 복사본'}]});
  model[1].words.push({eng:'CAT',kor:'실제 일반 중복'});initial.decks=JSON.stringify(model);initial.wrongDeckId='wrong';
  const s=setup(initial),before=s.run('JSON.stringify(decks)'),writes=s.writes.length;
  assert.deepEqual(JSON.parse(s.run('JSON.stringify(getAllWordEntries().filter(e=>e.isWrongDeck).map(e=>e.deckId))')),['wrong','wrong','spaced','deck_wrong_123','marked']);
  assert.equal(s.run('getOrdinaryDuplicateGroups().length'),1);
  assert.deepEqual(JSON.parse(s.run('JSON.stringify(getOrdinaryDuplicateGroups()[0].map(e=>e.deckId))')),['a','b']);
  assert.equal(s.run('getOrdinaryDuplicateGroups()[0][0].word.wrong'),true);
  for(const id of ['spaced','deck_wrong_123','marked']){
    s.context.checkedWrongId=id;
    assert.equal(s.run('getDuplicateWordEntries(checkedWrongId).every(e=>e.deckId===checkedWrongId)'),true);
  }
  assert.equal(s.run('JSON.stringify(decks)'),before);assert.equal(s.writes.length,writes);
});
test('legacy duplicate list derives ordinary locations and never replays wrong-only or obsolete import history',()=>{
  const initial=globalRegistrationInitial(),model=JSON.parse(initial.decks);
  model[0].dupes=[{eng:'ghost',sheets:['오답노트'],n:3},{eng:'look after',sheets:['오답노트'],n:1}];
  model[1].words.push({eng:'CAT',kor:'남겨 둔 일반 중복'});initial.decks=JSON.stringify(model);
  const s=setup(initial),box={innerHTML:''},query={value:''},before=s.run('JSON.stringify(decks)'),writes=s.writes.length;
  s.context.document.getElementById=id=>id==='dupesList'?box:query;
  Object.assign(s.context,{sectionOpen:()=>true,escapeHtml:value=>String(value)});
  vm.runInContext(app.slice(app.indexOf('function renderDupes('),app.indexOf('// ===== 시트(탭) 선택해서 불러오기')),s.context);
  s.run('renderDupes()');assert.match(box.innerHTML,/기본 단어장 1번/);assert.match(box.innerHTML,/다른 단어장 3번/);
  assert.equal(/ghost|오답노트|look after/.test(box.innerHTML),false);
  s.run('var restoreDuplicate=decks[1].words.pop();renderDupes()');assert.equal(s.run('getOrdinaryDuplicateGroups().length'),0);
  assert.match(box.innerHTML,/겹치는 단어가 없습니다/);assert.equal(box.innerHTML.includes('ghost'),false);
  s.run('decks[1].words.push(restoreDuplicate)');
  assert.equal(s.run('JSON.stringify(decks)'),before);assert.equal(s.writes.length,writes);
});
test('backup exports portable wrong notebook identity without changing stored deck fields',()=>{
  const s=backupExportSetup();
  s.run('decks.push({id:"manual",name:"이름을 바꾼 복습장",words:[{eng:"cat",kor:"별도 복사본",note:"보존할 메모"}],stats:{},dupes:[]});safeStorage.setItem("wrongDeckId","manual");saveDecks();');
  const before=s.run('JSON.stringify(decks)'),disk=s.data.get('decks');s.run('exportBackup()');
  const exported=JSON.parse(s.box.value);assert.equal(exported.decks[1].kind,'wrong');assert.equal(exported.decks[1].words[0].note,'보존할 메모');
  assert.equal(s.run('JSON.stringify(decks)'),before);assert.equal(s.data.get('decks'),disk);
  const fresh=setup({decks:JSON.stringify(exported.decks),activeDeckId:exported.activeDeckId});
  assert.equal(fresh.run('getAllWordEntries().find(e=>e.deckId==="manual").isWrongDeck'),true);
  assert.equal(fresh.run('getOrdinaryDuplicateGroups().length'),0);
});
test('renaming a wrong notebook preserves its role and a failed save rolls back its exact fields',()=>{
  for(const failure of [false,true]){
    const s=setup(globalRegistrationInitial());
    Object.assign(s.context,{renderDeckPanel(){},renderRecentDecks(){},showToast(){}});
    vm.runInContext(app.slice(app.indexOf('function renameDeck('),app.indexOf('function deleteDeck(')),s.context);
    const before=s.run('JSON.stringify(decks)');if(failure)s.context.localStorage.setItem=()=>{throw Error('quota');};
    assert.equal(s.run('renameDeck("wrong","개인 복습")'),!failure);
    if(failure){assert.equal(s.run('JSON.stringify(decks)'),before);assert.equal(s.run('Object.hasOwn(decks[2],"kind")'),false);}
    else{assert.equal(s.run('decks[2].kind'),'wrong');assert.equal(s.run('decks[2].name'),'개인 복습');
      const fresh=setup({decks:s.data.get('decks'),activeDeckId:'a'});assert.equal(fresh.run('getAllWordEntries().find(e=>e.deckId==="wrong").isWrongDeck'),true);}
  }
});

function wrongStudyDeletionInitial(deckFields={}){
  const review={id:'review',name:'오답노트',...deckFields,words:[
    {eng:'cat',kor:'복습장 고양이',mastered:true,example:['Review cat.'],note:'삭제할 복사본 메모'},
    {eng:'dog',kor:'복습장 개',example:['Keep the dog.'],note:[{eng:'puppy',kor:'강아지'}],custom:{keep:7}},
    {eng:'bird',kor:'복습장 새',mastered:true,wrong:true,wrongResult:'correct'}
  ],stats:{correct:9},dupes:[{eng:'cat',sheets:['복습 시트'],n:2}]};
  return {decks:JSON.stringify([
    {id:'ordinary',name:'일반 단어장',words:[{eng:'cat',kor:'원본 고양이',wrong:true,mastered:true,
      example:['Original one.','Original two.'],note:[{eng:'kitten',kor:'원본 메모'}],custom:{original:true}}],stats:{correct:4},dupes:[]},
    review,
    {id:'deck_wrong_other',name:'별도 복습장',words:[{eng:'cat',kor:'다른 복사본',note:'보존할 메모'}],stats:{},dupes:[]}
  ]),activeDeckId:review.id};
}
function wrongStudyDeletionSetup(initial=wrongStudyDeletionInitial()){
  const s=setup(initial),toasts=[],shown=[],sounds=[],calls={render:0,reset:0,range:0,actions:0};
  let pending=null,armed=false;
  Object.assign(s.context,{currentIndex:0,cardHistory:[1,0],recentSeen:[0,1],lsPeeked:new Set([1]),
    lsEditIndex:-1,lsSelMode:true,lsSelected:new Set([0]),wlSelMode:true,wlSelected:new Set([1]),
    rangeFrom:null,rangeTo:null,lastMode:'all',autoPlay:false,autoPlayTimer:null,_sheetImportSeq:7,anyDialogOpen:()=>false,
    showToast:message=>toasts.push(message),playSound:name=>sounds.push(name),
    needConfirm2(callback,message){
      if(armed){armed=false;return true;}
      pending={callback,message};return false;
    },
    render(){calls.render++;},renderDeckPanel(){},renderRecentDecks(){},
    saveRangeMemo(){calls.range++;},showCardActions(){calls.actions++;},
    showWord(word,index){shown.push({word,index});s.context.currentIndex=index;},
    scrollStudySession(){},
    resetCardView(){calls.reset++;s.context.currentIndex=-1;},
    updateRangeCnt(){},updateCardUndoBtn(){},fitCardExample(){},renderCardNote(){}
  });
  s.context.document.getElementById=()=>null;
  vm.runInContext(app.slice(app.indexOf('function getDeck('),app.indexOf('function randomMode(')),s.context);
  vm.runInContext(app.slice(app.indexOf('function afterWordsRemoved('),app.indexOf('function bulkDelete(')),s.context);
  const start=app.indexOf('function deleteWrongStudyWord('),end=app.indexOf('function markCorrect(',start);
  assert.ok(start>=0&&end>start,'wrong-notebook deletion helper must be independently testable');
  vm.runInContext(app.slice(start,end),s.context);
  return {...s,toasts,shown,sounds,calls,get pending(){return pending;},
    confirm(){assert.ok(pending,'deletion should ask for confirmation');const callback=pending.callback;pending=null;armed=true;try{return callback();}finally{armed=false;}},
    cancel(){pending=null;}
  };
}
test('study deletion is limited to wrong notebooks and rejects invalid word indices without writes',()=>{
  for(const wrongFlag of [false,true]){
    const initial=wrongStudyDeletionInitial();initial.activeDeckId='ordinary';
    const model=JSON.parse(initial.decks);model[0].words[0].wrong=wrongFlag;initial.decks=JSON.stringify(model);
    const s=wrongStudyDeletionSetup(initial),memory=s.run('JSON.stringify(decks)'),disk=s.data.get('decks'),writes=s.writes.length;
    s.run('deleteWrongStudyWord()');
    assert.equal(s.pending,null);assert.equal(s.run('JSON.stringify(decks)'),memory);assert.equal(s.data.get('decks'),disk);
    assert.equal(s.writes.length,writes);assert.equal(s.run('currentIndex'),0);assert.equal(s.shown.length,0);assert.equal(s.calls.reset,0);
  }
  for(const draft of ['editIndex=0','lsEditIndex=0','anyDialogOpen=()=>true']){
    const s=wrongStudyDeletionSetup(),memory=s.run('JSON.stringify(decks)'),disk=s.data.get('decks'),writes=s.writes.length;
    s.run(draft);s.run('deleteWrongStudyWord()');
    assert.equal(s.pending,null,draft);assert.equal(s.run('JSON.stringify(decks)'),memory,draft);
    assert.equal(s.data.get('decks'),disk,draft);assert.equal(s.writes.length,writes,draft);
  }
  for(const index of [-1,99,0.5,NaN]){
    const s=wrongStudyDeletionSetup(),memory=s.run('JSON.stringify(decks)'),disk=s.data.get('decks'),writes=s.writes.length;
    s.context.invalidStudyIndex=index;s.run('deleteWrongStudyWord(invalidStudyIndex)');
    assert.equal(s.pending,null,String(index));assert.equal(s.run('JSON.stringify(decks)'),memory);assert.equal(s.data.get('decks'),disk);assert.equal(s.writes.length,writes);
  }
});
test('study deletion supports every wrong-notebook identity and preserves ordinary originals and other copies',()=>{
  const cases=[{}, {id:'deck_wrong_123',name:'이름 바꾼 복습장'}, {name:'📕 오\u3000답 노트 ２'},
    {name:'개인 복습장',kind:'wrong'}, {id:'saved-review',name:'저장된 복습장'}];
  for(const fields of cases){
    const initial=wrongStudyDeletionInitial(fields);if(fields.id==='saved-review')initial.wrongDeckId=fields.id;
    const s=wrongStudyDeletionSetup(initial),original=s.run('JSON.stringify(decks[0])'),other=s.run('JSON.stringify(decks[2])'),disk=s.data.get('decks');
    const target=s.run('words[0]'),remaining=s.run('words[1]'),statistics=s.run('stats'),history=s.run('dupes');
    s.context.selectedRemovedWord=target;
    assert.equal(s.run('deleteWrongStudyWord()'),true);assert.equal(s.pending,null);assert.notEqual(s.data.get('decks'),disk);
    assert.equal(s.run('words.length'),2);assert.equal(s.run('words.includes(decks[0].words[0])'),false);
    assert.equal(s.run('words[0]'),remaining);assert.equal(s.run('words.includes(selectedRemovedWord)'),false);assert.equal(s.run('words[0].custom.keep'),7);
    assert.equal(s.run('JSON.stringify(decks[0])'),original);assert.equal(s.run('JSON.stringify(decks[2])'),other);
    assert.equal(s.run('stats'),statistics);assert.equal(s.run('dupes'),history);assert.equal(s.run('words===decks[1].words'),true);
    assert.equal(s.run('decks[1].wrongArchive.length'),1);assert.equal(s.run('decks[1].wrongArchive[0].word'),target);
    assert.equal(s.run('decks[1].wrongArchive[0].originalIndex'),0);
    assert.equal(s.shown.at(-1)?.word,remaining);assert.equal(s.run('currentIndex'),0);assert.equal(target.eng,'cat');
    assert.equal(s.run('cardHistory.length===0&&recentSeen.length===0&&lsPeeked.size===0&&lsSelected.size===0&&wlSelected.size===0'),true);
    const again=setup(Object.fromEntries(s.data));assert.equal(again.run('words.map(word=>word.eng).join(",")'),'dog,bird');
    assert.equal(again.run('getWrongArchiveEntries().length'),1);assert.equal(again.run('getWrongArchiveEntries()[0].word.note'),'삭제할 복사본 메모');
    assert.equal(again.run('decks[0].words[0].note[0].kor'),'원본 메모');assert.equal(again.run('decks[2].words[0].note'),'보존할 메모');
  }
});
test('deleting a wrong-notebook list row keeps the displayed surviving card by identity',()=>{
  const s=wrongStudyDeletionSetup(),viewed=s.run('words[1]');
  s.run('currentIndex=1;deleteWrongStudyWord(0)');assert.equal(s.pending,null);
  assert.equal(s.run('currentIndex'),0);assert.equal(s.run('words[currentIndex]'),viewed);
  assert.equal(s.run('words[0].note[0].eng'),'puppy');assert.equal(s.calls.reset,0);
  assert.equal(s.shown.every(item=>item.word===viewed),true);
});
test('wrong-notebook snapshot request binds to the selected record rather than a later card or reordered index',()=>{
  const s=wrongStudyDeletionSetup(),target=s.run('words[0]'),viewed=s.run('words[1]');
  s.run('var exactRequest={deckId:activeDeckId,word:words[0],eng:words[0].eng,kor:words[0].kor};words.reverse();currentIndex=words.findIndex(word=>word.eng==="dog");deleteWrongStudyWord(0,exactRequest)');
  assert.equal(s.pending,null);
  assert.equal(s.run('words.length'),2);assert.equal(s.run('words[currentIndex]'),viewed);
  assert.equal(s.run('words.some(word=>word.eng==="cat")'),false);assert.equal(target.eng,'cat');
  assert.equal(s.run('decks[0].words[0].eng'),'cat');
});
test('stale wrong-notebook requests reject changed snapshots, removed records and deck switches',()=>{
  const changes={
    english:'words[0].eng="changed"',meaning:'words[0].kor="바뀐 뜻"',
    nonmember:'words=decks[1].words=words.map(word=>({...word}))',removed:'words.splice(0,1)',
    switched:'activeDeckId="ordinary";words=decks[0].words;stats=decks[0].stats;dupes=decks[0].dupes',
    role:'decks[1].name="일반 복습 자료"'
  };
  for(const [label,change] of Object.entries(changes)){
    const s=wrongStudyDeletionSetup();s.run('var staleRequest={deckId:activeDeckId,word:words[0],eng:words[0].eng,kor:words[0].kor}');s.run(change);
    const memory=s.run('JSON.stringify(decks)'),array=s.run('words'),disk=s.data.get('decks'),writes=s.writes.length,index=s.run('currentIndex');
    assert.equal(s.run('deleteWrongStudyWord(0,staleRequest)'),false);assert.equal(s.pending,null);assert.equal(s.run('JSON.stringify(decks)'),memory,label);assert.equal(s.run('words'),array,label);
    assert.equal(s.data.get('decks'),disk,label);assert.equal(s.writes.length,writes,label);assert.equal(s.run('currentIndex'),index,label);
    assert.equal(s.shown.length,0,label);assert.equal(s.calls.reset,0,label);assert.equal(s.calls.render,0,label);
  }
});
test('failed wrong-notebook study deletion keeps exact data arrays and current card on quota or cross-window conflicts',()=>{
  for(const failure of ['quota','conflict']){
    const s=wrongStudyDeletionSetup();s.run('var studyDeleteBefore={words,deckWords:decks[1].words,original:decks[0].words,other:decks[2].words,stats,dupes};');
    const memory=s.run('JSON.stringify(decks)'),target=s.run('words[0]');let disk=s.data.get('decks');
    if(failure==='quota')s.context.localStorage.setItem=()=>{throw Error('quota');};
    else{const latest=JSON.parse(disk);latest[0].words.push({eng:'external',kor:'다른 창의 단어'});disk=JSON.stringify(latest);s.data.set('decks',disk);}
    assert.equal(s.run('deleteWrongStudyWord(0)'),false);assert.equal(s.pending,null);
    assert.equal(s.run('words===studyDeleteBefore.words&&decks[1].words===studyDeleteBefore.deckWords&&decks[0].words===studyDeleteBefore.original&&decks[2].words===studyDeleteBefore.other&&stats===studyDeleteBefore.stats&&dupes===studyDeleteBefore.dupes'),true,failure);
    assert.equal(s.run('JSON.stringify(decks)'),memory);assert.equal(s.data.get('decks'),disk);assert.equal(s.run('words[currentIndex]'),target);
    assert.equal(s.shown.length,0);assert.equal(s.calls.reset,0);assert.equal(s.calls.render,0);
    assert.ok(s.toasts.some(message=>/저장|삭제하지/.test(message)));
  }
});
test('deleting the final wrong-notebook word empties only that deck and resets the study card',()=>{
  const initial=wrongStudyDeletionInitial(),model=JSON.parse(initial.decks);model[1].words=model[1].words.slice(0,1);initial.decks=JSON.stringify(model);
  const s=wrongStudyDeletionSetup(initial),original=s.run('JSON.stringify(decks[0])'),other=s.run('JSON.stringify(decks[2])');
  s.run('deleteWrongStudyWord()');assert.equal(s.pending,null);
  assert.equal(s.run('words.length'),0);assert.equal(s.run('decks.length'),3);assert.equal(s.run('currentIndex'),-1);
  assert.equal(s.calls.reset,1);assert.equal(s.shown.length,0);assert.equal(s.run('JSON.stringify(decks[0])'),original);assert.equal(s.run('JSON.stringify(decks[2])'),other);
  const again=setup(Object.fromEntries(s.data));assert.equal(again.run('words.length'),0);assert.equal(again.run('activeDeckId'),'review');
  assert.equal(again.run('getWrongArchiveEntries().length'),1);assert.equal(again.run('getWrongArchiveEntries()[0].word.eng'),'cat');
});
test('wrong-notebook deletion advances to the next eligible card, wraps when needed and clears an exhausted session',()=>{
  for(const scenario of ['next','wrap','exhausted']){
    const initial=wrongStudyDeletionInitial(),model=JSON.parse(initial.decks);
    model[1].words=[{eng:'cat',kor:'완료한 단어',mastered:true},{eng:'dog',kor:'남은 앞 단어',mastered:scenario==='exhausted'},
      {eng:'bird',kor:'가운데 완료 단어',mastered:true},{eng:'fish',kor:'남은 뒤 단어',mastered:scenario==='exhausted'},
      {eng:'horse',kor:'마지막 완료 단어',mastered:true}];
    initial.decks=JSON.stringify(model);const s=wrongStudyDeletionSetup(initial),index=scenario==='wrap'?4:2;
    s.context.viewedDeletionIndex=index;s.run('currentIndex=viewedDeletionIndex;deleteWrongStudyWord()');assert.equal(s.pending,null);
    if(scenario==='exhausted'){
      assert.equal(s.run('currentIndex'),-1);assert.equal(s.calls.reset,1);assert.equal(s.shown.length,0);assert.equal(s.run('words.length'),4);
    }else{
      const expected=scenario==='next'?'fish':'dog';
      assert.equal(s.run('words[currentIndex].eng'),expected);assert.equal(s.shown.at(-1).word.eng,expected);assert.equal(s.calls.reset,0);
      assert.equal(s.run('words.find(word=>word.eng==="dog").mastered'),false);
      assert.equal(s.run('words.find(word=>word.eng==="fish").mastered'),false);
    }
  }
});

test('wrong archives stay absent on untouched decks and retain complete original records through reopening',()=>{
  const s=setup(wrongStudyDeletionInitial()),writes=s.writes.length,before=s.run('JSON.stringify(decks)');
  assert.equal(s.run('getWrongArchiveEntries().length'),0);assert.equal(s.run('decks.every(deck=>!Object.hasOwn(deck,"wrongArchive"))'),true);
  assert.equal(s.writes.length,writes);assert.equal(s.run('JSON.stringify(decks)'),before);
  s.run('words[0].note=[{eng:"kitten",kor:"메모",custom:{keep:[1,2]}}];words[0].custom={nested:{keep:true}};var archivedRecord=words[0];');
  const original=s.run('JSON.stringify(archivedRecord)'),ordinary=s.run('JSON.stringify(decks[0])'),other=s.run('JSON.stringify(decks[2])');
  const result=s.run('archiveWrongWord({deckId:activeDeckId,word:words[0],eng:words[0].eng,kor:words[0].kor})');
  assert.equal(result.ok,true);assert.equal(result.isActive,true);assert.equal(result.index,0);assert.equal(result.remainingCount,2);
  assert.equal(result.entries[0].word,s.run('archivedRecord'));assert.equal(s.run('decks[1].wrongArchive[0].word'),s.run('archivedRecord'));
  assert.equal(s.run('decks[1].kind'),'wrong');assert.equal(s.run('Object.hasOwn(decks[0],"wrongArchive")'),false);
  assert.equal(s.run('JSON.stringify(decks[0])'),ordinary);assert.equal(s.run('JSON.stringify(decks[2])'),other);
  assert.equal(s.run('getAllWordEntries().filter(entry=>entry.deckId==="review").length'),2);
  const again=setup(Object.fromEntries(s.data));assert.equal(again.run('JSON.stringify(getWrongArchiveEntries()[0].word)'),original);
  assert.equal(again.run('getWrongArchiveEntries()[0].word.mastered'),true);assert.equal(again.run('getWrongArchiveEntries()[0].deckId'),'review');
});
test('batch archival is atomic in original source order and persists the latest inactive active-word array',()=>{
  const s=setup(wrongStudyDeletionInitial());
  s.run('activeDeckId="ordinary";words=decks[0].words.concat({eng:"latest",kor:"활성 배열 최신 기록"});stats=decks[0].stats;dupes=decks[0].dupes;var batchSource=decks[1].words,batchFirst=batchSource[0],batchLast=batchSource[2];');
  const writes=s.writes.filter(key=>key==='decks').length;
  const result=s.run('archiveWrongWords("review",[batchLast,batchFirst])');
  assert.equal(result.ok,true);assert.equal(result.isActive,false);assert.equal(result.remainingCount,1);
  assert.deepEqual([...result.entries].map(entry=>entry.originalIndex),[0,2]);assert.equal(result.entries[0].word,s.run('batchFirst'));assert.equal(result.entries[1].word,s.run('batchLast'));
  assert.equal(s.run('decks[1].words[0].eng'),'dog');assert.equal(s.run('batchSource.length'),3);assert.equal(s.run('words===decks[0].words'),true);
  assert.equal(s.writes.filter(key=>key==='decks').length,writes+1);
  const again=setup(Object.fromEntries(s.data));assert.equal(again.run('words[1].eng'),'latest');assert.equal(again.run('getWrongArchiveEntries().length'),2);
});
test('archival rejects ordinary decks, invalid selections and stale snapshots without creating properties or writing',()=>{
  const expressions=['archiveWrongWords("ordinary",[decks[0].words[0]])','archiveWrongWords("review",[])',
    'archiveWrongWords("review",[words[0],words[0]])','archiveWrongWords("review",[{...words[0]}])',
    'archiveWrongWords("review",[decks[2].words[0]])','archiveWrongWord({deckId:"review",word:words[0],eng:"stale",kor:words[0].kor})',
    'archiveWrongWord({deckId:"review",word:words[0],eng:words[0].eng,kor:"stale"})','archiveWrongWord({deckId:"review",word:words[0]})'];
  for(const expression of expressions){
    const s=setup(wrongStudyDeletionInitial()),before=s.run('JSON.stringify(decks)'),disk=s.data.get('decks'),writes=s.writes.length;
    assert.equal(s.run(expression).ok,false,expression);assert.equal(s.run('JSON.stringify(decks)'),before,expression);
    assert.equal(s.data.get('decks'),disk);assert.equal(s.writes.length,writes);assert.equal(s.run('decks.every(deck=>!Object.hasOwn(deck,"wrongArchive"))'),true);
  }
});
test('individual restoration keeps same-English live records and all archived fields without overwriting either record',()=>{
  const s=setup(wrongStudyDeletionInitial());s.run('archiveWrongWords("review",[words[0]]);var archivedId=getWrongArchiveEntries()[0].id,originalArchived=getWrongArchiveEntries()[0].word;words.push({eng:"cat",kor:"다시 등록한 별도 뜻",note:"별도 기록"});saveDecks();');
  const original=s.run('JSON.stringify(originalArchived)'),result=s.run('restoreWrongArchive([archivedId])');
  assert.equal(result.ok,true);assert.equal(result.restoredCount,1);assert.equal(result.activeChanged,true);assert.deepEqual([...result.deckIds],['review']);
  assert.equal(s.run('words.filter(word=>word.eng==="cat").length'),2);assert.equal(s.run('words[0]'),s.run('originalArchived'));
  assert.equal(s.run('JSON.stringify(words[0])'),original);assert.equal(s.run('words.at(-1).note'),'별도 기록');assert.equal(s.run('getWrongArchiveEntries().length'),0);
  const again=setup(Object.fromEntries(s.data));assert.equal(again.run('words.filter(word=>word.eng==="cat").length'),2);
});
test('all-book restoration is atomic and reverses removal batches while supporting partial batch restoration',()=>{
  for(const partial of [false,true]){
    const initial=wrongStudyDeletionInitial(),model=JSON.parse(initial.decks);model[1].words=['a','b','c','d','e'].map(eng=>({eng,kor:eng}));initial.decks=JSON.stringify(model);
    const s=setup(initial);s.run('archiveWrongWords("review",[words[1],words[3]])');
    if(partial){s.run('restoreWrongArchive([getWrongArchiveEntries().find(entry=>entry.word.eng==="d").id])');assert.equal(s.run('words.map(word=>word.eng).join("")'),'acde');}
    s.run('archiveWrongWords("review",[words.find(word=>word.eng==="c")]);archiveWrongWords("deck_wrong_other",[decks[2].words[0]])');
    const before=s.writes.filter(key=>key==='decks').length,result=s.run('restoreWrongArchive()');
    assert.equal(result.ok,true);assert.equal(result.activeChanged,true);assert.equal(result.restoredCount,partial?3:4);
    assert.equal(s.writes.filter(key=>key==='decks').length,before+1);assert.equal(s.run('words.map(word=>word.eng).join("")'),'abcde');
    assert.equal(s.run('decks[2].words[0].note'),'보존할 메모');assert.equal(s.run('getWrongArchiveEntries().length'),0);
  }
});
test('purge removes only captured archive IDs and never touches remaining live words or late archive entries',()=>{
  const s=setup(wrongStudyDeletionInitial());s.run('archiveWrongWords("review",[words[0]]);var capturedArchiveIds=getWrongArchiveEntries().map(entry=>entry.id);archiveWrongWords("deck_wrong_other",[decks[2].words[0]]);');
  const live=s.run('JSON.stringify(decks.map(deck=>deck.words))'),result=s.run('purgeWrongArchive(capturedArchiveIds)');
  assert.equal(result.ok,true);assert.equal(result.purgedCount,1);assert.equal(s.run('getWrongArchiveEntries().length'),1);
  assert.equal(s.run('getWrongArchiveEntries()[0].deckId'),'deck_wrong_other');assert.equal(s.run('JSON.stringify(decks.map(deck=>deck.words))'),live);
  const all=s.run('purgeWrongArchive()');assert.equal(all.ok,true);assert.equal(all.purgedCount,1);assert.equal(s.run('getWrongArchiveEntries().length'),0);
  const again=setup(Object.fromEntries(s.data));assert.equal(again.run('getWrongArchiveEntries().length'),0);assert.equal(again.run('decks[0].words[0].note[0].kor'),'원본 메모');
});
test('restore and purge reject stale or duplicate IDs as an entire operation and empty selections never write',()=>{
  for(const operation of ['restoreWrongArchive','purgeWrongArchive']){
    const s=setup(wrongStudyDeletionInitial());s.run('archiveWrongWords("review",[words[0],words[1]]);var archiveIds=getWrongArchiveEntries().map(entry=>entry.id);');
    const before=s.run('JSON.stringify(decks)'),disk=s.data.get('decks'),writes=s.writes.length;
    for(const argument of ['[archiveIds[0],"missing"]','[archiveIds[0],archiveIds[0]]','"id"','[null]']){
      assert.equal(s.run(operation+'('+argument+')').ok,false,operation+' '+argument);assert.equal(s.run('JSON.stringify(decks)'),before);assert.equal(s.data.get('decks'),disk);assert.equal(s.writes.length,writes);
    }
    assert.equal(s.run(operation+'([])').ok,true);assert.equal(s.writes.length,writes);
  }
});
test('archive, restore and purge roll back exact arrays and property absence on quota errors or disk conflicts',()=>{
  for(const operation of ['archive','restore','purge'])for(const active of [true,false])for(const failure of ['quota','conflict']){
    const s=setup(wrongStudyDeletionInitial());
    if(operation!=='archive')s.run('archiveWrongWords("review",[words[0]]);archiveWrongWords("deck_wrong_other",[decks[2].words[0]])');
    if(!active)s.run('activeDeckId="ordinary";words=decks[0].words;stats=decks[0].stats;dupes=decks[0].dupes');
    s.run('words=words.slice();var archiveBefore={words,deckArrays:decks.map(deck=>deck.words),archives:decks.map(deck=>deck.wrongArchive),hasArchive:decks.map(deck=>Object.hasOwn(deck,"wrongArchive")),kinds:decks.map(deck=>deck.kind),hasKind:decks.map(deck=>Object.hasOwn(deck,"kind")),stats,dupes};');
    const memory=s.run('JSON.stringify(decks)');let disk=s.data.get('decks');
    if(failure==='quota')s.context.localStorage.setItem=()=>{throw Error('quota');};
    else{const latest=JSON.parse(disk);latest[0].words.push({eng:'external',kor:'다른 창의 기록'});disk=JSON.stringify(latest);s.data.set('decks',disk);}
    const expression=operation==='archive'?'archiveWrongWords("review",[decks[1].words[0]])':operation==='restore'?'restoreWrongArchive()':'purgeWrongArchive()';
    assert.equal(s.run(expression).ok,false,operation+' '+active+' '+failure);assert.equal(s.run('JSON.stringify(decks)'),memory);assert.equal(s.data.get('decks'),disk);
    assert.equal(s.run('words===archiveBefore.words&&decks.every((deck,index)=>deck.words===archiveBefore.deckArrays[index]&&deck.wrongArchive===archiveBefore.archives[index]&&Object.hasOwn(deck,"wrongArchive")===archiveBefore.hasArchive[index]&&deck.kind===archiveBefore.kinds[index]&&Object.hasOwn(deck,"kind")===archiveBefore.hasKind[index])&&stats===archiveBefore.stats&&dupes===archiveBefore.dupes'),true);
  }
});
test('empty wrong archives retain notebook identity after restore or purge without overwriting unfamiliar deck kinds',()=>{
  for(const operation of ['restoreWrongArchive','purgeWrongArchive']){
    const initial=wrongStudyDeletionInitial(),model=JSON.parse(initial.decks);
    model[1].name='개인 기록';model[1].kind='custom';model[1].wrongArchive=[{id:'identity',word:{eng:'archived',kor:'보관 단어'},originalIndex:0,removedAt:'2026-11-14T10:00:00.000Z'}];
    initial.decks=JSON.stringify(model);const s=setup(initial);assert.equal(s.run('isWrongNotebookDeck(decks[1])'),true);
    assert.equal(s.run(operation+'()').ok,true);assert.equal(s.run('decks[1].wrongArchive.length'),0);
    assert.equal(s.run('decks[1].kind'),'custom');assert.equal(s.run('isWrongNotebookDeck(decks[1])'),true);
    const again=setup(Object.fromEntries(s.data));assert.equal(again.run('isWrongNotebookDeck(decks[1])'),true);assert.equal(again.run('decks[1].kind'),'custom');
  }
});
function archiveBackupRestoreSetup(){
  const s=setup(wrongStudyDeletionInitial()),box={value:''},calls={confirm:0,render:0,reset:0};
  Object.assign(s.context,{currentIndex:0,needConfirm2(){calls.confirm++;return true;},afterWordsRemoved(){calls.reset++;},resetCardView(){calls.reset++;},
    render(){calls.render++;},renderDeckPanel(){calls.render++;},renderRecentDecks(){calls.render++;}});
  s.context.document.getElementById=()=>box;
  vm.runInContext(app.slice(app.indexOf('function prepareBackupRestore('),app.indexOf('function matchQ(')),s.context);
  s.run('archiveWrongWords("review",[words[0]])');
  return {...s,box,calls};
}
test('full and legacy backup restore preserve archives and archive overwritten wrong words while leaving identical incoming records alone',()=>{
  for(const full of [true,false]){
    const s=archiveBackupRestoreSetup(),dog=JSON.parse(s.run('JSON.stringify(words[0])'));
    const reorderedDog=Object.fromEntries(Object.entries(dog).reverse());
    const backup=full?{decks:[{id:'ordinary',name:'새 일반 단어장',words:[{eng:'new',kor:'일반 교체'}]},
      {id:'review',name:'복원한 복습장',words:[reorderedDog]}],activeDeckId:'review'}:{words:[reorderedDog]};
    s.box.value=JSON.stringify(backup);s.context.backupCandidateInput=backup;
    const memory=s.run('JSON.stringify(decks)'),disk=s.data.get('decks');
    const candidate=s.run('prepareBackupRestore(backupCandidateInput)');
    assert.ok(candidate);assert.equal(s.run('JSON.stringify(decks)'),memory);assert.equal(s.data.get('decks'),disk);
    s.run('restoreBackup()');assert.equal(s.calls.confirm,1);assert.equal(s.run('words.length'),1);assert.equal(s.run('words[0].eng'),'dog');
    assert.equal(s.run('getWrongArchiveEntries().filter(entry=>entry.deckId==="review").map(entry=>entry.word.eng).sort().join(",")'),'bird,cat');
    assert.equal(s.run('getWrongArchiveEntries().some(entry=>entry.word.eng==="dog")'),false);
    if(full){
      assert.equal(s.run('decks.find(deck=>deck.id==="deck_wrong_other").words.length'),0);
      assert.equal(s.run('getWrongArchiveEntries().find(entry=>entry.deckId==="deck_wrong_other").word.note'),'보존할 메모');
      assert.equal(s.run('decks[0].words[0].eng'),'new');assert.equal(s.run('Object.hasOwn(decks[0],"wrongArchive")'),false);
    }else{assert.equal(s.run('decks[2].words[0].eng'),'cat');assert.equal(s.run('Object.hasOwn(decks[2],"wrongArchive")'),false);}
    const again=setup(Object.fromEntries(s.data));assert.equal(again.run('getWrongArchiveEntries().length'),full?3:2);assert.equal(again.run('words[0].custom.keep'),7);
  }
});
test('archive backup merge keeps current records on ID collisions and cancellation never changes live data',()=>{
  const s=archiveBackupRestoreSetup(),currentId=s.run('getWrongArchiveEntries()[0].id'),current=s.run('JSON.stringify(getWrongArchiveEntries()[0].word)');
  const backup={decks:[{id:'review',name:'복원 대상',words:JSON.parse(s.run('JSON.stringify(words)')),
    wrongArchive:[{id:currentId,word:{eng:'forged',kor:'바꾸면 안 되는 기록'},originalIndex:0,removedAt:'2026-11-14T00:00:00.000Z'}]}],activeDeckId:'review'};
  s.box.value=JSON.stringify(backup);s.context.collisionBackup=backup;
  const before=s.run('JSON.stringify(decks)'),disk=s.data.get('decks');
  const candidate=s.run('prepareBackupRestore(collisionBackup)');
  assert.equal(JSON.stringify(candidate.decks[0].wrongArchive.find(entry=>entry.id===currentId).word),current);
  s.context.needConfirm2=()=>false;s.run('restoreBackup()');
  assert.equal(s.run('JSON.stringify(decks)'),before);assert.equal(s.data.get('decks'),disk);assert.equal(s.calls.render,0);assert.equal(s.calls.reset,0);
});
test('archive-aware backup restore rolls back exact live arrays and archives after quota failures or conflicting external writes',()=>{
  for(const full of [true,false])for(const failure of ['quota','conflict']){
    const s=archiveBackupRestoreSetup();
    s.box.value=JSON.stringify(full?{decks:[{id:'replacement',name:'교체',words:[]}]}:{words:[]});
    s.run('var archiveRestoreBefore={decks,words,stats,dupes,activeDeckId,archives:decks.map(deck=>deck.wrongArchive),deckWords:decks.map(deck=>deck.words)};');
    const memory=s.run('JSON.stringify(decks)');let disk=s.data.get('decks');
    if(failure==='quota')s.context.localStorage.setItem=()=>{throw Error('quota');};
    else{const latest=JSON.parse(disk);latest[0].words.push({eng:'external',kor:'다른 창의 기록'});disk=JSON.stringify(latest);s.data.set('decks',disk);}
    assert.equal(s.run('restoreBackup()'),false);assert.equal(s.run('JSON.stringify(decks)'),memory);assert.equal(s.data.get('decks'),disk);
    assert.equal(s.run('decks===archiveRestoreBefore.decks&&words===archiveRestoreBefore.words&&stats===archiveRestoreBefore.stats&&dupes===archiveRestoreBefore.dupes&&activeDeckId===archiveRestoreBefore.activeDeckId&&decks.every((deck,index)=>deck.words===archiveRestoreBefore.deckWords[index]&&deck.wrongArchive===archiveRestoreBefore.archives[index])'),true);
    assert.equal(s.calls.render,0);assert.equal(s.calls.reset,0);
  }
});
test('malformed archive backups are rejected before confirmation and globally repeated archive IDs are invalid',()=>{
  const valid={id:'valid-id',word:{eng:'cat',kor:'고양이',note:{eng:'kitten',kor:'메모',extra:7}},originalIndex:0,removedAt:'2026-11-14T10:00:00.000Z'};
  const malformed=[null,{},[{...valid,id:' '}],[{...valid,word:null}],[{...valid,word:{eng:'cat'}}],
    [{...valid,originalIndex:-1}],[{...valid,originalIndex:0.5}],[{...valid,removedAt:'yesterday'}],[{...valid,batchId:4}],[valid,{...valid}]];
  for(const archive of malformed){
    const s=backupRestoreSetup({decks:[{id:'wrong',name:'오답노트',words:[],wrongArchive:archive}]});s.run('restoreBackup()');
    s.assertOriginal();assert.equal(s.calls.confirm,0);assert.equal(s.data.get('decks'),s.originalDisk);
  }
  const repeated=backupRestoreSetup({decks:[{id:'a',words:[],wrongArchive:[valid]},{id:'b',words:[],wrongArchive:[valid]}]});
  repeated.run('restoreBackup()');repeated.assertOriginal();assert.equal(repeated.calls.confirm,0);
});
test('archive backups retain exact word fields and recognize an archive-only renamed notebook without inventing old deletions',()=>{
  const archived={id:'portable',word:{eng:'cat',kor:'보관한 단어',note:{eng:'kitten',kor:'메모',custom:{keep:true}},custom:{keep:[1,2]}},originalIndex:2,removedAt:'2026-11-14T10:00:00.000Z'};
  const s=backupRestoreSetup({decks:[{id:'portable-book',name:'이름 바꾼 기록',words:[],wrongArchive:[archived]}],activeDeckId:'portable-book'});
  s.run('restoreBackup()');assert.equal(s.run('isWrongNotebookDeck(decks[0])'),true);assert.equal(s.run('decks[0].kind'),'wrong');
  assert.equal(s.run('JSON.stringify(getWrongArchiveEntries()[0].word)'),JSON.stringify(archived.word));
  const again=setup(Object.fromEntries(s.data));assert.equal(again.run('getWrongArchiveEntries()[0].word.note.custom.keep'),true);
  const old=setup({decks:JSON.stringify([{id:'deck_wrong_old',name:'예전 복습장',words:[]}]),activeDeckId:'deck_wrong_old'});
  assert.equal(old.run('getWrongArchiveEntries().length'),0);assert.equal(old.run('Object.hasOwn(decks[0],"wrongArchive")'),false);
  const exported=backupExportSetup();exported.run('decks.push({id:"portable-book",name:"보관함",kind:"wrong",words:[],stats:{},dupes:[],wrongArchive:'+JSON.stringify([archived])+'});exportBackup()');
  assert.deepEqual(JSON.parse(exported.box.value).decks[1].wrongArchive,[archived]);
});
test('new archive IDs remain globally unique even when timestamps and randomness collide',()=>{
  const s=setup(wrongStudyDeletionInitial());s.run('Date.now=()=>123;Math.random=()=>0;archiveWrongWords("review",[words[0],words[1]]);archiveWrongWords("deck_wrong_other",[decks[2].words[0]]);');
  assert.equal(s.run('getWrongArchiveEntries().length'),3);assert.equal(s.run('new Set(getWrongArchiveEntries().map(entry=>entry.id)).size'),3);
  assert.equal(s.run('restoreWrongArchive().ok'),true);assert.equal(s.run('words.length'),3);
});

function learningMutationSetup(){
  const s=setup({decks:JSON.stringify([
    {id:'a',name:'A',words:[{eng:'cat',kor:'고양이',example:['Keep.'],note:[{eng:'kitten',kor:'메모'}],custom:7},{eng:'dog',kor:'개'},{eng:'bird',kor:'새'}],stats:{correct:9},dupes:[]},
    {id:'b',name:'B',words:[{eng:'fish',kor:'물고기'}],stats:{},dupes:[]}
  ]),activeDeckId:'a'}),toasts=[],calls={render:0,reset:0,cleanup:0,autoplay:0};let pending=null,armed=false;
  Object.assign(s.context,{currentIndex:0,autoPlay:false,autoPlayTimer:null,cardHistory:[],recentSeen:[],
    render(){calls.render++;},renderDeckPanel(){},renderRecentDecks(){},playSound(){},showToast:m=>toasts.push(m),
    afterWordsRemoved(){calls.cleanup++;},resetCardView(){calls.reset++;s.context.currentIndex=-1;},updateAutoPlayBtn(){calls.autoplay++;},
    restoreRangeMemo(){},pushRecentDeck(){},showCardActions(){},showTab(){},
    needConfirm2(callback){if(armed){armed=false;return true;}pending=callback;return false;}
  });
  vm.runInContext('function saveOnly(){return saveDeckData();}',s.context);
  for(const name of ['markCorrect','markWrong','toggleWrongFlag','removeWrongFlag','removeMasteredFlag','wrongNoteCorrect','wrongNoteAgain','toggleMaster','lsWrongCorrect','clearAll','bulkDelete','del','createDeck','deleteDeck']){
    const start=app.indexOf('function '+name+'('),end=app.indexOf('\nfunction ',start+10);assert.ok(start>=0&&end>start,name);vm.runInContext(app.slice(start,end),s.context);
  }
  return {...s,toasts,calls,confirm(){assert.ok(pending);const cb=pending;pending=null;armed=true;try{return cb();}finally{armed=false;}}};
}
test('a missing default in another deck never requires space for a second copy of all words',()=>{
  const words=Array.from({length:420},(_,i)=>({eng:'habitat '+i,kor:'서식지 '+i,example:['A habitat.'],
    note:[{eng:'environment',kor:'환경'}],wrong:i<267,mastered:i<3}));
  const raw=JSON.stringify([{id:'a',name:'A',words,stats:{},dupes:[]},{id:'b',name:'B',words:[],stats:{}}]);
  const s=setup({decks:raw,activeDeckId:'a'},'write');
  assert.equal(s.run('storageWarningShown'),false);
  assert.equal(s.run('blockedStorageKeys.has("decks")'),false);
  assert.equal(s.data.get('decks'),raw);
  s.context.saveOnly=()=>s.run('saveDeckData()');
  s.context.localStorage.setItem=(key,value)=>{
    assert.notEqual(key,'decks.recovery');
    s.data.set(key,value);
  };
  assert.equal(s.run('commitLearningChange(words.slice(3,5),{mastered:true})'),true);
  const again=setup(Object.fromEntries(s.data));
  assert.equal(again.run('words.filter(w=>w.mastered).length'),5);
  assert.equal(again.run('words.filter(w=>w.wrong).length'),267);
  assert.equal(again.data.has('decks.recovery'),false);
  assert.equal(again.run('words[4].note[0].kor'),'환경');
  assert.equal(again.run('words[4].example[0]'),'A habitat.');
});
test('normalization that drops a field or a word still requires the original recovery copy',()=>{
  for(const word of [{eng:'a',kor:'가',note:[{eng:'x',kor:'y',extra:'keep'}]},{eng:'missing'}]){
    const raw=JSON.stringify([{id:'a',name:'A',words:[word]}]);
    const s=setup({decks:raw},'write');
    assert.equal(s.run('blockedStorageKeys.has("decks")'),true);
    assert.equal(s.run('saveDeckData()'),false);
    assert.equal(s.data.get('decks'),raw);
  }
});
test('quota retry stores lossless defaults, preserves unrelated drafts, and reloads without a recovery copy',()=>{
  const s=learningMutationSetup();
  s.run('saveDeckData()');
  s.data.set('workbook.unsaved.earlier','draft');
  const limit=s.data.get('decks').length-1;
  const write=s.context.localStorage.setItem;
  let failed=0;
  s.context.localStorage.setItem=(key,value)=>{
    if(key==='decks'&&value.length>limit){
      failed++;throw Object.assign(Error('full'),{name:'QuotaExceededError'});
    }
    write(key,value);
  };
  assert.equal(s.run('commitLearningChange([words[0]],{mastered:true,lastResult:"correct"})'),true);
  assert.equal(failed,1);
  assert.equal(s.run('storageWarningShown'),false);
  assert.equal(s.data.get('workbook.unsaved.earlier'),'draft');
  assert.equal(s.run('_diskDecks'),s.data.get('decks'));
  assert.equal(s.run('_savedModel===JSON.stringify(decks)'),true);
  const again=setup(Object.fromEntries(s.data));
  assert.deepEqual(JSON.parse(again.run('JSON.stringify(decks)')),JSON.parse(s.run('_savedModel')));
  assert.equal(again.data.has('decks.recovery'),false);
  assert.equal(again.run('flushDecks()'),true);
  assert.equal(again.writes.length,0);
});
test('a retry cannot overwrite an intervening update from another window',()=>{
  const s=learningMutationSetup();
  const newer=JSON.parse(s.data.get('decks'));
  newer[0].words[0].kor='새 뜻';
  const latest=JSON.stringify(newer);
  const write=s.context.localStorage.setItem;
  let attempts=0;
  s.context.localStorage.setItem=(key,value)=>{
    if(key==='decks'&&!attempts++){
      s.data.set(key,latest);
      throw Error('transient failure');
    }
    write(key,value);
  };
  assert.equal(s.run('commitLearningChange([words[0]],{mastered:true})'),false);
  assert.equal(attempts,1);
  assert.equal(s.data.get('decks'),latest);
  assert.equal(s.run('storageDeckConflict'),true);
  assert.equal(s.run('words[0].mastered'),false);
});
test('learning actions roll back exact fields and references on quota and conflicting-window failures',()=>{
  for(const action of ['markCorrect(0)','markWrong(0)','toggleWrongFlag(0)','removeWrongFlag(0)','removeMasteredFlag(0)','wrongNoteCorrect(0)','wrongNoteAgain(0)','toggleMaster(0)','lsWrongCorrect(0)'])for(const failure of ['quota','conflict']){
    const s=learningMutationSetup();s.run('var originalWords=words,originalWord=words[0],originalDecks=decks;var originalModel=JSON.stringify(decks)');
    const before=s.run('JSON.stringify(decks)');let disk=s.data.get('decks');
    if(failure==='quota')s.context.localStorage.setItem=()=>{throw Error('full');};
    else{const newer=JSON.parse(disk);newer[1].name='Newer external';disk=JSON.stringify(newer);s.data.set('decks',disk);}
    s.run(action);
    assert.equal(s.run('JSON.stringify(decks)'),before,action+' '+failure);
    assert.equal(s.run('words===originalWords&&words[0]===originalWord&&decks===originalDecks'),true);
    assert.equal(s.data.get('decks'),disk);assert.equal(s.calls.render,0);assert.equal(s.data.get('wrongDeckId'),undefined);
  }
});
test('wrong marking commits original flags and a complete review copy with exactly one data write',()=>{
  const s=learningMutationSetup(),before=s.writes.filter(k=>k==='decks').length;
  s.run('markWrong(0)');assert.equal(s.writes.filter(k=>k==='decks').length-before,1);
  const saved=JSON.parse(s.data.get('decks')),copy=saved.find(d=>d.kind==='wrong');assert.ok(copy);assert.equal(saved[0].words[0].wrong,true);
  assert.deepEqual(copy.words[0].example,['Keep.']);assert.equal(copy.words[0].note[0].kor,'메모');assert.equal(copy.words[0].custom,7);
  assert.equal(copy.words[0].mastered,false);assert.equal(copy.words[0].wrong,false);assert.equal(s.data.get('wrongDeckId'),copy.id);
  s.run('words[0].eng="  ＣＡＴ  ";markWrong(0)');assert.equal(s.run('decks.find(d=>d.kind==="wrong").words.length'),1);
});
test('toggling a search note rolls back the card and its review copy on quota or conflict',()=>{
  for(const failure of ['quota','conflict']) for(const removing of [false,true]){
    const s=learningMutationSetup();installEditHelpers(s);
    s.run('markWrong(0)');
    const before=s.run('JSON.stringify(decks)');
    const saved=JSON.parse(s.data.get('decks'));
    if(failure==='quota')s.context.localStorage.setItem=()=>{throw Error('full');};
    else{saved[1].name='Newer deck';s.data.set('decks',JSON.stringify(saved));}
    const disk=s.data.get('decks');
    Object.assign(s.context,{noteEditorOpen:()=>false,cardDir:'e2k',renderCardNote(){assert.fail('Unexpected success');}});
    vm.runInContext(app.slice(app.indexOf('function searchNoteDestination('),app.indexOf('function gsResultRow(')),s.context);
    const pair=removing?{eng:'kitten',kor:'메모'}:{eng:'fish',kor:'물고기'};
    s.run(`addSearchNote({dataset:${JSON.stringify(pair)}})`);
    assert.equal(s.run('JSON.stringify(decks)'),before);
    assert.equal(s.data.get('decks'),disk);
    assert.match(s.toasts.at(-1),removing?/메모를 삭제하지 못했어요/:/메모를 추가하지 못했어요/);
  }
});
test('removing the last search note clears only the current card, preserving the review copy',()=>{
  const s=learningMutationSetup();installEditHelpers(s);
  s.run('markWrong(0)');
  const before=JSON.parse(s.data.get('decks'));
  Object.assign(s.context,{noteEditorOpen:()=>false,cardDir:'e2k',renderCardNote(){},fitCardExample(){}});
  vm.runInContext(app.slice(app.indexOf('function searchNoteDestination('),app.indexOf('function gsResultRow(')),s.context);
  s.run('addSearchNote({dataset:{eng:"kitten",kor:"메모"}})');
  delete before[0].words[0].note;
  assert.deepEqual(JSON.parse(s.data.get('decks')),before);
  assert.equal(s.run('words[0].note'),undefined);
});
test('weekly word edits follow the original into the wrong notebook and preserve review progress',()=>{
  const s=learningMutationSetup();installEditHelpers(s);
  s.run('markWrong(0); var review=decks.find(d=>d.kind==="wrong"); Object.assign(review.words[0],{kor:"개인 복습 뜻",mastered:true,lastResult:"correct",wrongResult:"correct"}); saveDecks()');
  const before=s.writes.filter(k=>k==='decks').length;
  assert.equal(s.run('persistWordEdit(words[0],"house cat","집고양이",["Keep.","Added example."])'),true);
  assert.equal(s.writes.filter(k=>k==='decks').length-before,1);
  assert.equal(s.run('persistNoteEdit(words[0],[{eng:"feline",kor:"고양잇과 동물"}])'),true);
  const reopened=setup(Object.fromEntries(s.data));
  const snapshot=JSON.parse(reopened.run('JSON.stringify(decks)'));
  const original=snapshot[0].words[0],copy=snapshot.find(d=>d.kind==='wrong').words[0];
  assert.equal(copy.eng,'house cat');assert.equal(copy.kor,'집고양이');
  assert.deepEqual(copy.example,['Keep.','Added example.']);
  assert.deepEqual(copy.note,[{eng:'feline',kor:'고양잇과 동물'}]);
  assert.equal(copy.mastered,true);assert.equal(copy.wrong,false);
  assert.equal(copy.lastResult,'correct');assert.equal(copy.wrongResult,'correct');
  assert.equal(original.lastResult,'wrong');assert.equal(original.mastered,false);
  assert.equal(s.run('persistWordEdit(words[0],"house cat","집고양이",["Keep."])'),true);
  assert.equal(s.run('persistNoteEdit(words[0],[])'),true);
  assert.deepEqual(JSON.parse(s.run('JSON.stringify(review.words[0].example)')),copy.example);
  assert.deepEqual(JSON.parse(s.run('JSON.stringify(review.words[0].note)')),copy.note);
  s.run('markWrong(0)');assert.equal(s.run('review.words.length'),1);
});
test('original example and note edits merge without deleting locally added review content',()=>{
  const s=learningMutationSetup();installEditHelpers(s);
  s.run(`markWrong(0);var originalDeck=decks[0],review=decks.find(d=>d.kind==='wrong');
    function selectTestDeck(deck){activeDeckId=deck.id;words=deck.words;stats=deck.stats;dupes=deck.dupes;}
    selectTestDeck(review);`);
  assert.equal(s.run(`persistWordEdit(words[0],'cat','고양이',['Keep.','Review example.','Shared example.'])`),true);
  assert.equal(s.run(`persistNoteEdit(words[0],[{eng:'kitten',kor:'메모'},{eng:'',kor:'오답노트 메모'},{eng:'feline',kor:'공유 메모'}])`),true);
  s.run('selectTestDeck(originalDeck)');
  assert.equal(s.run(`persistWordEdit(words[0],'cat','고양이',['Shared example.','New example.'])`),true);
  assert.equal(s.run(`persistNoteEdit(words[0],[{eng:'feline',kor:'공유 메모'},{eng:'',kor:'새 원본 메모'}])`),true);
  const stored=JSON.parse(s.data.get('decks')).find(deck=>deck.kind==='wrong').words[0];
  assert.deepEqual(stored.example,['Review example.','Shared example.','New example.']);
  assert.deepEqual(stored.note,[{eng:'',kor:'오답노트 메모'},{eng:'feline',kor:'공유 메모'},{eng:'',kor:'새 원본 메모'}]);
});
test('example attribution follows the matching sentence through reordering, editing and removal',()=>{
  const s=setup();installEditHelpers(s);
  const first={en:'My cat is asleep.',id:'101',author:'test1',license:'CC BY 2.0 FR'};
  const second={en:'Where is the cat?',id:'102',author:'test2',license:'CC0 1.0'};
  Object.assign(s.context,{first,second});
  s.run('var word={};setExList(word,[first.en,second.en],[first,second])');
  s.run('setExList(word,["  "+second.en,first.en],[undefined,first])');
  assert.deepEqual(JSON.parse(s.run('JSON.stringify(word.exampleSources)')).sort((a,b)=>a.id-b.id),[first,second]);
  s.run('setExList(word,[second.en,"My cat is sleeping."],[second,first])');
  assert.deepEqual(JSON.parse(s.run('JSON.stringify(word.exampleSources)')),[second]);
  s.run('setExList(word,[])');
  assert.equal(s.run('Object.hasOwn(word,"exampleSources")||Object.hasOwn(word,"example")'),false);
});
test('online examples and credits save and roll back together in both linked decks',()=>{
  const s=learningMutationSetup();installEditHelpers(s);
  const source={en:'My cat is asleep.',id:'101',author:'test1',license:'CC BY 2.0 FR'};
  s.context.source=source;
  s.run('markWrong(0)');
  assert.equal(s.run('persistWordEdit(words[0],"cat","고양이",["Keep.",source.en],[source])'),true);
  const disk=s.data.get('decks'),before=s.run('JSON.stringify(decks)');
  const reopened=setup(Object.fromEntries(s.data));
  const stored=JSON.parse(reopened.run('JSON.stringify(decks)'));
  for(const word of [stored[0].words[0],stored.find(d=>d.kind==='wrong').words[0]]){
    assert.deepEqual(word.example,['Keep.',source.en]);
    assert.deepEqual(word.exampleSources,[source]);
  }
  const write=s.context.localStorage.setItem;
  s.context.localStorage.setItem=()=>{throw Error('quota');};
  const replace='persistWordEdit(words[0],"cat","고양이",["Keep.","My cat is sleeping."])';
  assert.equal(s.run(replace),false);
  assert.equal(s.run('JSON.stringify(decks)'),before);
  assert.equal(s.data.get('decks'),disk);
  s.context.localStorage.setItem=write;
  assert.equal(s.run(replace),true);
  const saved=JSON.parse(s.data.get('decks'));
  for(const word of [saved[0].words[0],saved.find(d=>d.kind==='wrong').words[0]]){
    assert.deepEqual(word.example,['Keep.','My cat is sleeping.']);
    assert.equal(Object.hasOwn(word,'exampleSources'),false);
  }
});
test('existing wrong copies follow their weekly word edits and survive deletion of the source',()=>{
  const s=learningMutationSetup();installEditHelpers(s);
  s.run(`decks.push({id:'review',name:'오답노트',kind:'wrong',stats:{},dupes:[],words:[
    {eng:'ＣＡＴ',kor:'고양이',example:['Old.'],lastResult:'correct'}, {eng:'dog',kor:'별도 복습 단어'}
  ],wrongArchive:[{id:'old-copy',word:{eng:'cat',kor:'고양이',example:['Archived.']},originalIndex:0,removedAt:'2026-11-14T10:00:00.000Z'}]}); saveDecks()`);
  assert.equal(s.run('persistWordEdit(words[0],"kitty","새끼 고양이",["New example."])'),true);
  const saved=JSON.parse(s.data.get('decks')),review=saved.find(d=>d.id==='review');
  assert.equal(review.words[0].eng,'kitty');assert.equal(review.words[0].kor,'새끼 고양이');
  assert.deepEqual(review.words[0].example,['Old.','New example.']);assert.equal(review.words[0].lastResult,'correct');
  assert.equal(review.words[1].kor,'별도 복습 단어');
  assert.deepEqual(review.wrongArchive[0].word,{eng:'cat',kor:'고양이',example:['Archived.']});
  s.run('del(0)');assert.equal(s.confirm(),true);
  const after=JSON.parse(s.data.get('decks'));
  assert.equal(after[0].words.some(w=>w.eng==='kitty'),false);
  assert.deepEqual(after.find(d=>d.id==='review'),review);
});
test('a failed weekly word edit rolls back both the original and the wrong notebook copy',()=>{
  const s=learningMutationSetup();installEditHelpers(s);s.run('markWrong(0)');
  const before=s.run('JSON.stringify(decks)'),disk=s.data.get('decks');
  s.context.localStorage.setItem=()=>{throw Error('quota');};
  assert.equal(s.run('persistWordEdit(words[0],"kitty","새끼 고양이",["New example."])'),false);
  assert.equal(s.run('JSON.stringify(decks)'),before);assert.equal(s.data.get('decks'),disk);
});
test('sheet updates refresh the related wrong copy and leave independently entered review words alone',()=>{
  const original=learningMutationSetup();original.run('markWrong(0); decks.find(d=>d.kind==="wrong").words.push({eng:"dog",kor:"별도 복습 뜻",example:["Separate example."]}); saveDecks()');
  const s=registrationSetup(Object.fromEntries(original.data));
  assert.equal(s.run('addFromCsvText("cat,새 뜻,Sheet example.\\ndog,강아지,Other example.","Weekly sheet").saved'),true);
  const copy=JSON.parse(s.data.get('decks')).find(d=>d.kind==='wrong').words;
  assert.equal(copy[0].kor,'새 뜻');assert.deepEqual(copy[0].example,['Keep.','Sheet example.']);
  assert.equal(copy[1].kor,'별도 복습 뜻');assert.deepEqual(copy[1].example,['Separate example.']);
});
test('learning write failure stops autoplay without advancing the card',()=>{
  const s=learningMutationSetup();s.run('autoPlay=true');s.context.localStorage.setItem=()=>{throw Error('full');};s.run('markCorrect(0)');
  assert.equal(s.run('autoPlay'),false);assert.equal(s.run('currentIndex'),0);assert.equal(s.calls.autoplay,1);
});
test('ordinary single, bulk and full deletion preserve disk, references and UI selection on failed writes',()=>{
  for(const action of ['del(0)','bulkDelete([{w:words[0]},{w:words[1]}])','clearAll()']){
    const s=learningMutationSetup();s.run('var oldWords=words,oldStats=stats,oldDupes=dupes;');const before=s.run('JSON.stringify(decks)');
    s.run(action);s.context.localStorage.setItem=()=>{throw Error('full');};assert.equal(s.confirm(),false);
    assert.equal(s.run('JSON.stringify(decks)'),before);assert.equal(s.run('words===oldWords&&stats===oldStats&&dupes===oldDupes'),true);
    assert.equal(s.run('currentIndex'),0);assert.equal(s.calls.cleanup,0);assert.equal(s.calls.render,0);
  }
});
test('ordinary delete confirmation stays bound to the chosen record after reordering and rejects deck or text changes',()=>{
  const s=learningMutationSetup();s.run('del(0);words.reverse()');assert.equal(s.confirm(),true);
  assert.equal(s.run('words.map(w=>w.eng).join(",")'),'bird,dog');assert.equal(s.run('words[currentIndex].eng'),'bird');
  for(const mutation of ['words[0].eng="edited"','activeDeckId="b";words=decks[1].words']){
    const t=learningMutationSetup();t.run('del(0)');t.run(mutation);const before=t.run('JSON.stringify(decks)');assert.equal(t.confirm(),false);assert.equal(t.run('JSON.stringify(decks)'),before);
  }
});
test('clear-all confirmation rejects late additions and full deletion persists empty stats and words',()=>{
  const s=learningMutationSetup();s.run('clearAll();words.push({eng:"late",kor:"늦게 추가"})');assert.equal(s.confirm(),false);assert.equal(s.run('words.length'),4);
  const t=learningMutationSetup();t.run('clearAll()');assert.equal(t.confirm(),true);const saved=JSON.parse(t.data.get('decks'));assert.deepEqual(saved[0].words,[]);assert.deepEqual(saved[0].stats,{});assert.equal(saved[1].words.length,1);
});
test('deck creation and deletion do not leave phantom changes after a failed write',()=>{
  const s=learningMutationSetup();s.run('var originalDecks=decks');const before=s.run('JSON.stringify(decks)');
  s.context.localStorage.setItem=()=>{throw Error('full');};assert.equal(s.run('createDeck("New")'),false);assert.equal(s.run('decks===originalDecks'),true);
  for(const id of ['a','b']){
    const t=learningMutationSetup();t.run('var originalDecks=decks,originalWords=words;deleteDeck("'+id+'")');t.context.localStorage.setItem=()=>{throw Error('full');};assert.equal(t.confirm(),false);
    assert.equal(t.run('JSON.stringify(decks)'),before);assert.equal(t.run('decks===originalDecks&&words===originalWords&&activeDeckId==="a"'),true);
  }
});
test('deck deletion confirmation rejects records changed after it opened',()=>{
  const s=learningMutationSetup();s.run('deleteDeck("b");decks[1].words.push({eng:"late",kor:"보존"})');assert.equal(s.confirm(),false);assert.equal(s.run('decks.length'),2);assert.equal(s.run('decks[1].words.length'),2);
});


test('clearing legacy import history preserves source properties and history references when persistence fails',()=>{
  const s=learningMutationSetup();s.run('words[0].src="Original sheet";dupes.push({eng:"cat",sheets:["Original sheet"],n:2});saveOnly();var previousHistory=dupes;');
  const start=app.indexOf('function clearDupes('),end=app.indexOf('function renderDupes(',start);vm.runInContext(app.slice(start,end),s.context);
  const before=s.run('JSON.stringify(decks)');s.run('clearDupes()');s.context.localStorage.setItem=()=>{throw Error('full');};assert.equal(s.confirm(),false);
  assert.equal(s.run('JSON.stringify(decks)'),before);assert.equal(s.run('dupes===previousHistory'),true);assert.equal(s.run('Object.hasOwn(words[1],"src")'),false);
});
