// 단어 연습장 서비스워커
const CACHE='wordbook-v122';
const RELEASE='2026-12-29.182';
const SHELL=["./", "./index.html", "./manifest.json", "./icon-192.png", "./icon-512.png", "./captures-presets.js?v=2026-12-28.179", "./captures-presets.css?v=2026-12-28.179", "./captures-store.js?v=2026-12-29.182", "./workbook-backup.js?v=2026-12-28.178", "./workbook-effects.js?v=2026-12-16.142", "./workbook-effects.css?v=2026-12-16.142", "./captures-media.js?v=2026-12-28.178", "./captures-table-editor.css?v=2026-12-29.182", "./captures-grid.js?v=2026-12-29.182", "./captures-table-move.js?v=2026-12-29.182", "./captures-table-editor.js?v=2026-12-29.182", "./captures-tables.js?v=2026-12-29.182", "./captures-touch.css?v=2026-12-29.181", "./captures-touch.js?v=2026-12-29.181", "./captures.js?v=2026-12-29.182", "./captures.css?v=2026-12-29.182", "./captures-image.js?v=2026-12-19.145", "./captures-editor.js?v=2026-12-28.178", "./captures-editor.css?v=2026-12-19.146", "./vendor/examples/short-en.txt?v=2026-12-20.151", "./vendor/pdfjs/font-assets-01.json", "./vendor/pdfjs/font-assets-02.json", "./vendor/pdfjs/font-assets-03.json", "./vendor/pdfjs/font-assets-04.json", "./vendor/pdfjs/font-assets-05.json", "./vendor/pdfjs/font-assets-06.json", "./vendor/pdfjs/font-assets-07.json", "./vendor/pdfjs/font-assets.json", "./vendor/pdfjs/jbig2_nowasm_fallback.js", "./vendor/pdfjs/openjpeg_nowasm_fallback.js", "./vendor/pdfjs/pdf.min.mjs", "./vendor/pdfjs/pdf.worker.min.mjs", "./word-audit.js?v=2026-12-28.178", "./word-audit.css?v=2026-12-16.142", "./word-examples.js?v=2026-12-28.178", "./vendor/examples/grade9-office.tsv?v=2026-12-27.171", "./vendor/examples/grade9-communication.tsv?v=2026-12-27.171", "./vendor/examples/grade9-reading.tsv?v=2026-12-27.171", "./vendor/examples/grade9-usage.tsv?v=2026-12-27.171", "./word-spelling.js?v=2026-11-29.114", "./vendor/word-check/nspell.mjs", "./vendor/word-check/en-US.aff", "./vendor/word-check/en-US.dic", "./vendor/word-check/en-GB.aff", "./vendor/word-check/en-GB.dic", "./vendor/word-check/en-extra.txt", "./wrong-archive.js?v=2026-12-28.178", "./wrong-archive.css?v=2026-12-16.142"];

const ROOT_URL=new URL('./',self.registration.scope).href;
const ENTRY_URL=new URL('./index.html',self.registration.scope).href;
const SHELL_URLS=SHELL.map(path=>new URL(path,self.registration.scope).href);
const SHELL_ASSETS=SHELL_URLS.filter(url=>url!==ROOT_URL&&url!==ENTRY_URL);
let shellRepair=null;
const html=response=>response&&response.status===200&&/\btext\/html\b/i.test(response.headers.get('content-type')||'');
async function currentCache(){try{return await caches.open(CACHE);}catch(_error){return null;}}
async function match(cache,request){try{return cache?await cache.match(request):null;}catch(_error){return null;}}
async function storedPage(cache){
  for(const key of [ENTRY_URL,ROOT_URL]){const response=await match(cache,key);if(html(response))return response;}
  return null;
}
function releaseOf(text){return /\bAPP_VERSION\s*=\s*['"]([^'"]+)['"]/.exec(text)?.[1]||'';}
function cachePage(cache,response){
  return Promise.all([cache.put(ENTRY_URL,response.clone()),cache.put(ROOT_URL,response.clone())]);
}
async function stagePageDependencies(cache,text){
  if(!cache)return false;
  const urls=new Set();
  for(const tag of text.match(/<(?:script|link)\b[^>]*>/gi)||[]){
    const script=/^<script\b/i.test(tag);
    if(!script&&!/\brel\s*=\s*['"][^'"]*\bstylesheet\b/i.test(tag))continue;
    const attribute=script?/\bsrc\s*=\s*['"]([^'"]+)['"]/i:/\bhref\s*=\s*['"]([^'"]+)['"]/i;
    const path=attribute.exec(tag)?.[1];if(!path)continue;
    try{const url=new URL(path.replace(/&amp;/g,'&'),ROOT_URL);
      if(url.origin===self.location.origin&&url.href.startsWith(ROOT_URL))urls.add(url.href);
    }catch(_error){}
  }
  try{
    const present=new Set((await cache.keys()).map(request=>request.url));
    const missing=[...urls].filter(url=>!present.has(url));
    if(missing.length)await cache.addAll(missing.map(url=>new Request(url,{cache:'reload'})));
    return true;
  }catch(_error){return false;}
}
function repairShell(){
  if(shellRepair)return shellRepair;
  shellRepair=(async()=>{
    const cache=await currentCache();if(!cache)return;
    const present=new Set((await cache.keys()).map(request=>request.url));
    // Navigation commits HTML only after its boot dependencies are available.
    const missing=SHELL_ASSETS.filter(url=>!present.has(url));
    if(missing.length)await cache.addAll(missing.map(url=>new Request(url,{cache:'reload'})));
  })().finally(()=>{shellRepair=null;});
  return shellRepair;
}
self.addEventListener('install',event=>{
  // A partial update must leave the previous worker and its offline files usable.
  event.waitUntil((async()=>{
    const cache=await caches.open(CACHE);
    const entry=new URL(ENTRY_URL);
    entry.searchParams.set('_release',RELEASE);
    const page=await fetch(entry,{cache:'reload'});
    if(!html(page)||(RELEASE&&releaseOf(await page.clone().text())!==RELEASE)){
      throw new Error('The application page for this release is not available yet.');
    }
    await cache.addAll(SHELL_ASSETS.map(url=>new Request(url,{cache:'reload'})));
    await cachePage(cache,page);
    await self.skipWaiting();
  })());
});
self.addEventListener('activate',event=>{
  event.waitUntil(
    caches.keys().then(keys=>Promise.all(keys.filter(key=>key.startsWith('wordbook-')&&key!==CACHE).map(key=>caches.delete(key))))
      .then(()=>self.clients.claim())
  );
});
self.addEventListener('message',event=>{
  const port=event.ports[0];
  if(event.data!=='get-app-version'||!port)return;
  event.waitUntil((async()=>{
    try{
      const page=await storedPage(await currentCache());
      port.postMessage(page?releaseOf(await page.text()):'');
    }catch(_error){port.postMessage('');}
  })());
});
self.addEventListener('fetch',event=>{
  const request=event.request;
  if(request.method!=='GET'||request.cache==='no-store')return;
  const url=new URL(request.url);
  if(url.hostname==='api.dictionaryapi.dev'||url.hostname==='api.tatoeba.org')return;
  const shellAsset=SHELL_ASSETS.includes(url.href)||(url.href.startsWith(ROOT_URL)&&url.searchParams.has('v'));
  url.search='';
  const appPage=url.href===ROOT_URL||url.href===ENTRY_URL;
  if(request.mode==='navigate'||request.destination==='document'){
    if(!appPage)return;
    const response=(async()=>{
      const cache=await currentCache(),saved=await storedPage(cache);
      // A slow connection should not keep an already cached app from opening.
      const controller=saved?new AbortController():null;
      const timeout=controller?setTimeout(()=>controller.abort(),1500):null;
      try{
        const online=await fetch(request,controller?{signal:controller.signal}:undefined);
        if(html(online)){
          const text=await online.clone().text();
          clearTimeout(timeout);
          // A newer page may refer to scripts whose update is still installing.
          // Keep this worker's complete release until the new worker is ready.
          const incoming=releaseOf(text),retained=saved?releaseOf(await saved.clone().text()):'';
          if(saved&&incoming&&retained&&incoming!==retained)return saved;
          // After complete cache eviction, stage the page's actual versioned boot
          // assets before committing HTML; old SHELL URLs alone are insufficient.
          if(cache&&(saved||await stagePageDependencies(cache,text))){
            try{await cachePage(cache,online);}catch(_error){}
          }
          return online;
        }
        return saved||online;
      }catch(error){if(saved)return saved;throw error;}
      finally{clearTimeout(timeout);}
    })();
    event.respondWith(response);
    // CacheStorage can be evicted independently of the installed worker. Rebuild
    // missing lazy assets after an online visit; concurrent visits share one repair.
    event.waitUntil(response.then(page=>html(page)?repairShell():undefined).catch(()=>{}));
    return;
  }
  if(appPage)return;
  const prepared=(async()=>{
    const cache=await currentCache(),saved=await match(cache,request);
    // A newer deployment can return new bytes even for an old query version.
    if(saved&&shellAsset)return {saved,network:saved};
    const network=fetch(request).then(async response=>{
      if(cache&&response.status===200){try{await cache.put(request,response.clone());}catch(_error){}}
      return response;
    }).catch(error=>{if(saved)return saved;throw error;});
    return {saved,network};
  })();
  event.respondWith(prepared.then(({saved,network})=>saved||network));
  // Keep refresh writes alive even when a cached response can return immediately.
  event.waitUntil(prepared.then(({network})=>network).catch(()=>{}));
});
