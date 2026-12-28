const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');

const html=fs.readFileSync(path.join(__dirname,'../index.html'),'utf8');
const app=[...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)].map(match=>match[1]).find(source=>source.includes('const APP_VERSION='));
const sourceBetween=(start,end)=>app.slice(app.indexOf(start),app.indexOf(end,app.indexOf(start)));
const tick=()=>new Promise(resolve=>setImmediate(resolve));
const plain=value=>JSON.parse(JSON.stringify(value));

function networkSetup(fetch){
  const timers=new Map();let nextId=0;
  const context=vm.createContext({AbortController,fetch,
    setTimeout(callback){const id=++nextId;timers.set(id,callback);return id;},
    clearTimeout(id){timers.delete(id);}
  });
  vm.runInContext(sourceBetween('async function tryFetch(','async function fetchFirstOk('),context);
  return {timers,request:(url,validate,timeout=10)=>context.tryFetch(url,validate,timeout)};
}

function exampleSetup(fetch){
  const timers=new Map();let nextId=0;
  const context=vm.createContext({AbortController,fetch,
    setTimeout(callback){const id=++nextId;timers.set(id,callback);return id;},
    clearTimeout(id){timers.delete(id);}
  });
  vm.runInContext(sourceBetween('async function fetchT(','async function loadExampleBook('),context);
  return {timers,request:(url,timeout=10,asText=false)=>context.fetchT(url,timeout,asText)};
}

test('The offline corpus reads the response only once and rejects unavailable responses',async()=>{
  const ok=new Response('1\tWriter\tOne short sentence.');
  ok.clone=()=>assert.fail('Do not duplicate the whole example corpus');
  const s=exampleSetup(async url=>url==='missing'?new Response('not available',{status:503}):ok);
  assert.equal(await s.request('corpus',10,true),'1\tWriter\tOne short sentence.');
  assert.equal(ok.bodyUsed,true);
  await assert.rejects(s.request('missing',10,true),/unavailable/);
  assert.equal(s.timers.size,0);
});

test('A cached local lookup continues past its first twelve saved matches',async()=>{
  const book=Array.from({length:15},(_,i)=>(i+1)+'\tWriter\tI have a book about the history of country '+i+'.').join('\n');
  let reads=0;
  const context=vm.createContext({exampleBook:async()=>{reads++;return book;}});
  vm.runInContext(sourceBetween('function exampleAt(','function exampleBook(')+
    sourceBetween('function exampleKey(','let pendingCardExample='),context);
  const first=await context.getExamples('book');
  assert.equal(first.length,12);
  assert.strictEqual(await context.getExamples(' BOOK '),first);
  assert.equal(reads,1);
  const saved=new Set(first.map(row=>row.en.toLowerCase()));
  const more=await context.getExamples('book',saved);
  assert.deepEqual(plain(more.map(row=>row.id)),['13','14','15']);
  assert.strictEqual(await context.getExamples('book'),first);
});

test('Local example ranking accepts whole phrases and regular forms, rejecting unrelated fragments',()=>{
  const context=vm.createContext({});
  vm.runInContext(sourceBetween('function exampleAt(','function exampleBook(')+
    sourceBetween('function exampleKey(','async function getExamples('),context);
  const select=(word,...sentences)=>plain(context.rankExamples(
    sentences.map((en,i)=>i+'\tWriter\t'+en).join('\n'),word
  )).map(item=>item.en);
  const richer='If you practice, you will become a better player.';
  const shorter='I need more practice.';
  assert.deepEqual(select('practice',shorter,richer),[richer,shorter]);
  assert.deepEqual(select('art','We start now.','They need a cart.','I study art.'),['I study art.']);
  assert.deepEqual(select('go','Thank God.'),[]);
  assert.deepEqual(select('writer','We are ready.'),[]);
  assert.deepEqual(select('look up','She looked up a word.','Look up this word.'),['Look up this word.','She looked up a word.']);
  assert.deepEqual(select('first-person','A first-person story.'),['A first-person story.']);
  assert.deepEqual(select('a.*','A new story.'),[]);
  assert.deepEqual(select('study','She studied law.'),['She studied law.']);
  assert.deepEqual(select('make','They are making tea.'),['They are making tea.']);
  assert.deepEqual(select('look up','Look at me.','Look up the address.','LOOK UP the address.'),['Look up the address.']);
});

test('example fetch timeout aborts a real streaming response that stalls after headers',async()=>{
  let response,bodyStarted=false;
  const s=exampleSetup(async(_url,{signal})=>{
    response=new Response(new ReadableStream({start(controller){
      bodyStarted=true;controller.enqueue(new TextEncoder().encode('{"partial":'));
      signal.addEventListener('abort',()=>controller.error(signal.reason),{once:true});
    }}),{headers:{'Content-Type':'application/json'}});
    return response;
  });
  const request=s.request('synthetic-streaming-example');
  const rejected=assert.rejects(request,{name:'AbortError'});
  await tick();assert.equal(bodyStarted,true);assert.equal(response.bodyUsed,false);assert.equal(s.timers.size,1);
  [...s.timers.values()][0]();await rejected;assert.equal(s.timers.size,0);
});

test('example fetch preserves the original Response and normal JSON/text readers',async()=>{
  for(const json of [false,true]){
    const original=new Response(json?'[{"example":"Saved example."}]':'Saved example.',{
      status:201,statusText:'Created',headers:{'Content-Type':json?'application/json':'text/plain','X-Example':'preserved'}
    });
    Object.defineProperty(original,'url',{value:'https://synthetic.example/api'});
    const s=exampleSetup(async()=>original),response=await s.request('synthetic-example');
    assert.strictEqual(response,original);assert.equal(response.url,'https://synthetic.example/api');
    assert.equal(response.status,201);assert.equal(response.statusText,'Created');assert.equal(response.headers.get('X-Example'),'preserved');
    assert.equal(response.bodyUsed,false);assert.equal(s.timers.size,0);
    if(json)assert.deepEqual(await response.json(),[{example:'Saved example.'}]);
    else assert.equal(await response.text(),'Saved example.');
  }
});

test('example fetch clears timeout on network and streaming-body failures',async()=>{
  for(const fetch of [async()=>{throw Error('network unavailable');},async()=>new Response(new ReadableStream({start(controller){controller.error(Error('body unavailable'));}}))]){
    const s=exampleSetup(fetch);await assert.rejects(s.request('synthetic-example'),/unavailable/);assert.equal(s.timers.size,0);
  }
});

test('sheet timeout remains active while a response body stalls after its headers',async()=>{
  let bodyStarted=false;
  const s=networkSetup(async(_url,{signal})=>({ok:true,text:()=>new Promise((_resolve,reject)=>{
    bodyStarted=true;signal.addEventListener('abort',()=>reject(signal.reason),{once:true});
  })}));
  const request=s.request('synthetic-slow-csv');
  await tick();assert.equal(bodyStarted,true);assert.equal(s.timers.size,1);
  [...s.timers.values()][0]();
  await assert.rejects(request,{name:'AbortError'});assert.equal(s.timers.size,0);
});

test('successful sheet reads clear their timeout only after body parsing and validation',async()=>{
  let resolveBody,validated=false;
  const s=networkSetup(async()=>({ok:true,text:()=>new Promise(resolve=>{resolveBody=resolve;})}));
  const request=s.request('synthetic-csv',text=>{assert.equal(text,'cat,고양이');validated=true;});
  await tick();assert.equal(validated,false);assert.equal(s.timers.size,1);
  resolveBody('cat,고양이');assert.equal(await request,'cat,고양이');
  assert.equal(validated,true);assert.equal(s.timers.size,0);
});

test('HTTP, body, validation and network failures all release the sheet timeout',async()=>{
  const cases=[
    {fetch:async()=>({ok:false,status:503,text:()=>{throw Error('must not read an error page');}}),pattern:/status 503/},
    {fetch:async()=>({ok:true,text:async()=>{throw Error('body failed');}}),pattern:/body failed/},
    {fetch:async()=>({ok:true,text:async()=>'not CSV'}),validate:()=>{throw Error('invalid CSV');},pattern:/invalid CSV/},
    {fetch:async()=>{throw Error('offline');},pattern:/offline/}
  ];
  for(const scenario of cases){
    const s=networkSetup(scenario.fetch);
    await assert.rejects(s.request('synthetic-error',scenario.validate),scenario.pattern);
    assert.equal(s.timers.size,0);
  }
});

const sheetUrl=(id,gid='0')=>'https://docs.google.com/spreadsheets/d/'+id+'/edit#gid='+gid;
function fallbackSetup({checked=false}={}){
  const input={value:sheetUrl('BOOK_A')},option={checked},requests=[];
  const context=vm.createContext({AbortController,setTimeout,clearTimeout,
    document:{getElementById:id=>id==='sheetUrl'?input:option},
    fetch(url){return new Promise((resolve,reject)=>requests.push({url:new URL(url),resolve,reject}));}
  });
  vm.runInContext(sourceBetween('function bustUrl(','// 시트 안에 들어있는 탭'),context);
  const endpoints=['https://docs.google.com/spreadsheets/d/BOOK_A/gviz/tq?sheet=Animals',
    'https://docs.google.com/spreadsheets/d/BOOK_A/export?format=csv'];
  return {input,option,requests,
    request:isCurrent=>context.fetchFirstOk(endpoints,text=>{assert.match(text,/,/);},isCurrent||(()=>true))};
}
const validCsv={ok:true,text:async()=>'Animals,동물'};

test('a successful direct sheet request avoids proxies even while another endpoint is pending',async()=>{
  const s=fallbackSetup({checked:true}),pending=s.request();
  s.requests[0].reject(Error('direct 1 unavailable'));
  await tick();
  assert.deepEqual(s.requests.map(({url})=>url.hostname),['docs.google.com','docs.google.com']);
  s.requests[1].resolve(validCsv);
  assert.equal(await pending,'Animals,동물');
  assert.equal(s.requests.length,2);
});

test('sheet failures with no consent, revoked consent, a changed link, or a stale request never use proxies',async()=>{
  for(const reason of ['default','late consent','revoked','link changed','stale']){
    const s=fallbackSetup({checked:!['default','late consent'].includes(reason)});
    const pending=s.request(()=>reason!=='stale');
    const rejected=assert.rejects(pending,{name:'AggregateError'});
    if(reason==='late consent') s.option.checked=true;
    if(reason==='revoked') s.option.checked=false;
    if(reason==='link changed') s.input.value=sheetUrl('BOOK_B');
    for(const request of s.requests) request.reject(Error('direct unavailable'));
    await rejected;
    assert.equal(s.requests.length,2,reason);
  }
});

test('consenting to sheet fallback sends the original Google URLs only after all direct attempts fail',async()=>{
  const s=fallbackSetup({checked:true}),pending=s.request();
  for(const request of s.requests) request.reject(Error('direct unavailable'));
  await tick();
  const fallback=s.requests.slice(2);
  assert.deepEqual(fallback.map(({url})=>url.hostname),['corsproxy.io','api.allorigins.win','corsproxy.io','api.allorigins.win']);
  assert.deepEqual(fallback.map(({url})=>url.searchParams.get('url')),s.requests.slice(0,2).flatMap(({url})=>[url.href,url.href]));
  for(const request of fallback) request.resolve(validCsv);
  assert.equal(await pending,'Animals,동물');
});

function tabsSetup(){
  const url={value:sheetUrl('BOOK_A')},box={innerHTML:''},pending=[],renders=[],imports=[],messages=[],alerts=[];
  const context=vm.createContext({document:{getElementById:id=>id==='sheetUrl'?url:box},
    alert:message=>alerts.push(message),showToast:message=>messages.push(message),
    fetchFirstOk:()=>new Promise((resolve,reject)=>pending.push({resolve,reject})),
    parseSheetTabs:text=>JSON.parse(text),captureRender:tabs=>renders.push(plain(tabs)),
    importGoogleSheet:options=>{imports.push(plain(options));return {saved:true};}
  });
  vm.runInContext(sourceBetween('function parseSheetId(','function parseSheetGid('),context);
  vm.runInContext(sourceBetween('function feedbackAlert(','// ===== 앱 자체 확인창'),context);
  vm.runInContext(sourceBetween('let detectedTabs=','// HTML에서 시트 탭'),context);
  vm.runInContext('function renderSheetTabs(tabs){detectedTabs=tabs||[];captureRender(detectedTabs);}',context);
  vm.runInContext(sourceBetween('function importSheetTab(','function importManualSheet('),context);
  return {url,box,pending,renders,imports,messages,alerts,
    load:()=>context.loadSheetTabs(),importTab:index=>context.importSheetTab(index),
    source:()=>vm.runInContext('detectedTabsSourceId',context),
    tabs:()=>plain(vm.runInContext('detectedTabs',context))};
}
const tabs=(gid,name)=>JSON.stringify([{gid,name}]);

test('a slower old workbook response cannot replace newer workbook tabs',async()=>{
  const s=tabsSetup(),first=s.load();s.url.value=sheetUrl('BOOK_B');const second=s.load();
  s.pending[1].resolve(tabs('22','B lesson'));await second;
  s.pending[0].resolve(tabs('11','A lesson'));await first;
  assert.deepEqual(s.renders,[[{gid:'22',name:'B lesson'}]]);assert.equal(s.source(),'BOOK_B');
  assert.equal(s.importTab(0).saved,true);assert.deepEqual(s.imports,[{gid:'22',sheet:'B lesson'}]);
});

test('changing a workbook link cannot import a previously displayed workbook tab',async()=>{
  const s=tabsSetup(),request=s.load();s.pending[0].resolve(tabs('11','A lesson'));await request;
  s.url.value=sheetUrl('BOOK_B');assert.equal(s.importTab(0),false);
  assert.deepEqual(s.imports,[]);assert.match(s.messages.at(-1),/시트 목록을 다시/);
  s.url.value=sheetUrl('BOOK_A','37');assert.equal(s.importTab(0).saved,true);
  assert.deepEqual(s.imports,[{gid:'11',sheet:'A lesson'}]);
});

test('changing the link during a pending tab load prevents stale tabs from appearing',async()=>{
  const s=tabsSetup(),request=s.load();s.url.value=sheetUrl('BOOK_B');
  s.pending[0].resolve(tabs('11','A lesson'));await request;
  assert.deepEqual(s.renders,[]);assert.deepEqual(s.tabs(),[]);assert.equal(s.source(),'');
  assert.equal(s.importTab(0),false);assert.deepEqual(s.imports,[]);
});

test('an old failed tab request cannot wipe a newer successful request',async()=>{
  const s=tabsSetup(),first=s.load();s.url.value=sheetUrl('BOOK_B');const second=s.load();
  s.pending[1].resolve(tabs('22','B lesson'));await second;s.pending[0].reject(Error('old offline response'));await first;
  assert.deepEqual(s.renders,[[{gid:'22',name:'B lesson'}]]);assert.equal(s.source(),'BOOK_B');
});

test('reloading tabs immediately invalidates old buttons and only the newest same-book request wins',async()=>{
  const s=tabsSetup(),initial=s.load();s.pending[0].resolve(tabs('11','Old lesson'));await initial;
  const first=s.load();assert.deepEqual(s.tabs(),[]);assert.equal(s.importTab(0),false);
  const second=s.load();s.pending[2].resolve(tabs('33','Newest lesson'));await second;
  s.pending[1].resolve(tabs('22','Older lesson'));await first;
  assert.deepEqual(s.tabs(),[{gid:'33',name:'Newest lesson'}]);assert.equal(s.importTab(0).saved,true);
  assert.deepEqual(s.imports,[{gid:'33',sheet:'Newest lesson'}]);
});

test('an explicit invalid-link load cancels an older request even if the original link is restored',async()=>{
  const s=tabsSetup(),first=s.load();s.url.value='invalid';await s.load();s.url.value=sheetUrl('BOOK_A');
  s.pending[0].resolve(tabs('11','Old lesson'));await first;
  assert.deepEqual(s.renders,[]);assert.deepEqual(s.tabs(),[]);assert.equal(s.alerts.length,1);
});

test('Grade 9 examples have matching terms, unique sentences, translations and study cues',()=>{
  const context=vm.createContext({});
  vm.runInContext(sourceBetween('function exampleKey(','function contextScore('),context);
  const files=fs.readdirSync(path.join(__dirname,'../vendor/examples')).filter(f=>f.startsWith('grade9-'));
  const seen=new Set(),topics=new Set(),terms=new Set();
  for(const file of files){
    const text=fs.readFileSync(path.join(__dirname,'../vendor/examples',file),'utf8');
    for(const line of text.trim().split(/\r?\n/)){
      const fields=line.split('\t');
      assert.equal(fields.length,5,line);
      const [targets,topic,en,ko,tip]=fields;
      assert.ok(!seen.has(en),en);
      seen.add(en);
      topics.add(topic);
      assert.match(en,/[.!?]$/);
      assert.ok(en.length<=165&&en.split(' ').length>=9,en);
      assert.match(ko,/[가-힣]/);
      assert.match(tip,/[가-힣]/);
      for(const tag of targets.split('|')){
        const [word,senses]=tag.split('~');
        if(senses)assert.ok(senses.split(',').every(s=>s.trim()),tag);
        const variants=context.exampleVariants(word);
        assert.ok(variants.length&&context.examplePattern([variants[0]]).test(en),word+' in '+en);
        terms.add(word);
      }
    }
  }
  assert.deepEqual([...topics].sort(),['대화','독해','안내문','업무 메일'].sort());
  assert.ok(seen.size>=330&&terms.size>=1000);
});

test('Examples prefer practical context and match inflected verbs and complete phrases',()=>{
  const context=vm.createContext({});
  vm.runInContext(sourceBetween('function exampleAt(','function exampleBook(')+
    sourceBetween('function exampleKey(','async function getExamples('),context);
  const ranked=context.rankExamples('1\tA\tI saw a notice on the wall yesterday.\n'+
    '2\tB\tPlease read the notice before submitting your application to the department.', 'notice');
  assert.equal(ranked[0].id,'2');
  for(const [word,en,expected] of [
    ['submit','The committee submitted a report.','submitted'],
    ['take into account','They took into account the cost.','took into account'],
    ['be eligible for','You are eligible for a discount.','are eligible for'],
    ['apply for','Residents applied for assistance.','applied for'],
    ['art','The partners reviewed the article.',undefined],
    ['apply for','The policy applies to all staff.',undefined]
  ])assert.equal(context.examplePattern(context.exampleVariants(word)).exec(en)?.[2],expected);
});
