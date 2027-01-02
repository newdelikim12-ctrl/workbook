(function(){
  'use strict';
  const scriptURL=document.currentScript&&document.currentScript.src||document.baseURI;
  const assetsURL=new URL('vendor/pdfjs/',scriptURL);
  let pdfPromise=null,manifestPromise=null;
  const chunks=new Map();
  const angle=value=>((Math.round((Number(value)||0)/90)*90)%360+360)%360;
  function node(tag,className,text){
    const el=document.createElement(tag);
    if(className) el.className=className;
    if(text!==undefined) el.textContent=text;
    return el;
  }
  async function readJSON(name){
    const response=await fetch(new URL(name,assetsURL));
    if(!response.ok) throw Error('PDF 자료를 불러오지 못했습니다.');
    return response.json();
  }
  class PackedBinaryDataFactory{
    async fetch({kind,filename}){
      if(!manifestPromise) manifestPromise=readJSON('font-assets.json').catch(error=>{manifestPromise=null;throw error;});
      const manifest=await manifestPromise,key=kind+':'+filename,part=manifest.files[key];
      if(!part) throw Error('PDF 글꼴 자료가 없습니다: '+filename);
      if(!chunks.has(part)) chunks.set(part,readJSON(part).catch(error=>{chunks.delete(part);throw error;}));
      const data=(await chunks.get(part))[key];
      if(typeof data!=='string') throw Error('PDF 글꼴 자료를 읽지 못했습니다.');
      const raw=atob(data),bytes=new Uint8Array(raw.length);
      for(let i=0;i<raw.length;i++) bytes[i]=raw.charCodeAt(i);
      return bytes;
    }
  }
  async function pdfLibrary(){
    if(!pdfPromise){
      pdfPromise=import(new URL('pdf.min.mjs',assetsURL).href).then(pdf=>{
        pdf.GlobalWorkerOptions.workerSrc=new URL('pdf.worker.min.mjs',assetsURL).href;
        return pdf;
      }).catch(error=>{pdfPromise=null;throw error;});
    }
    return pdfPromise;
  }
  async function mount(container,item,blob,options={}){
    if(!container||typeof container.appendChild!=='function') throw Error('자료를 표시할 영역이 없습니다.');
    let destroyed=false,rotation=angle(item&&item.rotation);
    let image=null,imageWidth=0,imageHeight=0,pdf=null,loadingTask=null,observer=null,resizeObserver=null;
    let lastSize={width:0,height:0},activeJobs=0,pageCount=0,errorText=null;
    const urls=new Set(),records=[],queue=[];
    const root=node('div','cn-media-surface');
    root.dataset.mediaStatus='loading';
    Object.assign(root.style,{position:'relative',maxWidth:'none',boxSizing:'border-box',margin:'0 auto',width:'100%'});
    container.replaceChildren(root);
    if(options.thumbnail&&item?.kind==='image')root.style.height='100%';
    if(options.thumbnail&&item?.kind==='pdf') Object.assign(root.style,{maxHeight:'180px',overflow:'hidden'});
    const status=node('div','cn-media-status','자료를 여는 중…');
    Object.assign(status.style,{padding:'24px 12px',textAlign:'center',fontSize:'13px',color:'var(--muted,#626262)'});
    root.appendChild(status);
    function objectURL(){
      const url=URL.createObjectURL(blob);urls.add(url);return url;
    }
    function width(){
      return Math.max(1,container.clientWidth||container.parentElement?.clientWidth||window.innerWidth-48);
    }
    function mediaSize(){
      if(item?.kind!=='image')return {width:width(),height:0};
      // Grid columns can be fractional. Measure the actual available space.
      // Only list tiles constrain height. Feed and viewer heights follow the photo.
      const box=root.getBoundingClientRect();
      return {width:box.width||width(),height:options.thumbnail?box.height:0};
    }
    function fail(error){
      if(destroyed) return;
      errorText=error&&error.name==='PasswordException'
        ?'암호가 걸린 PDF예요. 암호를 해제한 파일을 다시 등록해 주세요.'
        :item&&item.kind==='pdf'?'이 PDF를 표시하지 못했어요. 원본 파일을 확인해 주세요.':'이 이미지를 표시하지 못했어요. 원본 파일을 확인해 주세요.';
      root.dataset.mediaStatus='error';
      const message=node('div','cn-media-error',errorText);
      Object.assign(message.style,{padding:'20px 12px',fontSize:'14px',lineHeight:'1.6',textAlign:'center',color:'var(--text-main,#23262b)'});
      if(blob instanceof Blob){
        const link=node('a','cn-media-download',item&&item.editedFileId?'편집본 내려받기':'원본 내려받기');
        link.href=objectURL();link.download=item&&item.editedFileId?(item.fileName||item.title||'자료').replace(/\.[^.]+$/,'')+'-편집.png':item&&item.fileName||item&&item.title||'자료';
        link.style.display='block';link.style.marginTop='10px';link.style.color='var(--link,#41638c)';
        link.addEventListener('click',event=>event.stopPropagation());
        message.appendChild(link);
      }
      root.replaceChildren(message);
    }
    function release(record){
      record.version++;
      record.renderedKey='';
      record.again=false;
      if(record.task){try{record.task.cancel();}catch(e){}}
      record.canvas.width=1;record.canvas.height=1;record.canvas.style.display='none';
      record.canvas.dataset.rendered='false';
      record.placeholder.style.display='flex';
      record.placeholder.textContent='화면에 오면 페이지를 표시해요';
      if(record.page&&!record.running){try{record.page.cleanup();}catch(e){}}
    }
    function layoutRecord(record,cssWidth=width()){
      const base=record.page?record.page.getViewport({scale:1,rotation:angle((record.page.rotate||0)+rotation)}):null;
      const ratio=base?base.height/base.width:(angle(rotation-record.baseRotation)%180===90?1/record.ratio:record.ratio);
      record.box.style.width='100%';record.box.style.height=(cssWidth*ratio)+'px';
      record.desiredKey=[Math.round(cssWidth),rotation,Math.min(window.devicePixelRatio||1,2)].join(':');
    }
    async function renderRecord(record){
      const version=record.version;
      if(destroyed||!record.visible||!root.isConnected) return;
      try{
        const page=record.page||await pdf.getPage(record.number);
        if(destroyed||!record.visible||version!==record.version) return;
        record.page=page;layoutRecord(record);
        const key=record.desiredKey;
        if(record.renderedKey===key) return;
        const base=page.getViewport({scale:1,rotation:angle((page.rotate||0)+rotation)});
        const cssWidth=width(),cssHeight=cssWidth*base.height/base.width;
        const density=Math.min(window.devicePixelRatio||1,2,Math.sqrt(6000000/Math.max(1,cssWidth*cssHeight)));
        const viewport=page.getViewport({scale:cssWidth/base.width*density,rotation:angle((page.rotate||0)+rotation)});
        record.canvas.width=Math.max(1,Math.floor(viewport.width));
        record.canvas.height=Math.max(1,Math.floor(viewport.height));
        Object.assign(record.canvas.style,{display:'block',width:'100%',height:'100%'});
        record.placeholder.textContent='페이지를 표시하는 중…';
        const task=page.render({canvasContext:record.canvas.getContext('2d',{alpha:false}),viewport,background:'#ffffff'});
        record.task=task;
        await task.promise;
        if(destroyed||!record.visible||version!==record.version) return;
        record.renderedKey=key;record.canvas.dataset.rendered='true';record.placeholder.style.display='none';
        root.dataset.mediaStatus='ready';
      }catch(error){
        if(destroyed||error&&error.name==='RenderingCancelledException'||version!==record.version) return;
        record.canvas.style.display='none';
        record.placeholder.textContent='이 페이지를 표시하지 못했어요. 원본 파일을 확인해 주세요.';
      }finally{
        record.task=null;
        // release() cannot clean a page while its render is still running.
        // Complete that cleanup once a scrolled-away render has settled.
        if(!record.visible&&record.page){try{record.page.cleanup();}catch(e){}}
      }
    }
    function pump(){
      if(destroyed) return;
      while(activeJobs<2&&queue.length){
        const record=queue.shift();record.queued=false;
        if(!record.visible) continue;
        activeJobs++;record.running=true;
        renderRecord(record).finally(()=>{
          activeJobs--;record.running=false;
          if(record.again&&record.visible){record.again=false;schedule(record);}
          pump();
        });
      }
    }
    function schedule(record){
      if(destroyed||!record.visible||record.renderedKey===record.desiredKey) return;
      if(record.running){record.again=true;return;}
      if(!record.queued){record.queued=true;queue.push(record);}
      pump();
    }
    function layout(){
      if(destroyed) return;
      lastSize=mediaSize();
      const {width:currentWidth,height:tileHeight}=lastSize;
      if(item?.kind!=='image')root.style.width=currentWidth+'px';
      if(image&&imageWidth&&imageHeight){
        const sideways=rotation===90||rotation===270;
        const w=sideways?imageHeight:imageWidth,h=sideways?imageWidth:imageHeight;
        const scale=Math.min(currentWidth/w,(tileHeight||Infinity)/h);
        if(!options.thumbnail)root.style.height=h*scale+'px';
        Object.assign(image.style,{position:'absolute',left:'50%',top:'50%',width:imageWidth*scale+'px',height:imageHeight*scale+'px',maxWidth:'none',maxHeight:'none',transform:'translate(-50%,-50%) rotate('+rotation+'deg)'});
      }
      for(const record of records){
        const oldKey=record.desiredKey;layoutRecord(record,currentWidth);
        if(oldKey!==record.desiredKey){record.version++;if(record.task){try{record.task.cancel();}catch(e){}}}
        schedule(record);
      }
    }
    const handle={
      destroy(){
        if(destroyed) return;destroyed=true;
        if(observer) observer.disconnect();if(resizeObserver) resizeObserver.disconnect();
        window.removeEventListener('resize',onResize);
        queue.length=0;
        for(const record of records){release(record);record.box.remove();}
        if(loadingTask) Promise.resolve(loadingTask.destroy()).catch(()=>{});
        for(const url of urls) URL.revokeObjectURL(url);urls.clear();
        root.remove();
      },
      resize:onResize,
      rotate(value){if(destroyed) return;rotation=angle(value);layout();},
      get pageCount(){return pageCount;},
      get error(){return errorText;}
    };
    function sizeChanged(){
      const size=mediaSize();
      return size.width!==lastSize.width||size.height!==lastSize.height;
    }
    function onResize(){if(sizeChanged())layout();}
    if(typeof ResizeObserver!=='undefined'){
      // Changing the image height inside the observer can re-trigger a parent
      // observer in the same frame when a phone unfolds or rotates.
      resizeObserver=new ResizeObserver(()=>{
        if(sizeChanged())requestAnimationFrame(onResize);
      });
      resizeObserver.observe(container);
    }else window.addEventListener('resize',onResize);
    try{
      if(!(blob instanceof Blob)||!blob.size) throw Error('빈 파일입니다.');
      if(item&&item.kind==='pdf'){
        const library=await pdfLibrary();
        if(destroyed||!root.isConnected){handle.destroy();return handle;}
        loadingTask=library.getDocument({data:new Uint8Array(await blob.arrayBuffer()),
          BinaryDataFactory:PackedBinaryDataFactory,cMapUrl:assetsURL.href,cMapPacked:true,
          standardFontDataUrl:assetsURL.href,wasmUrl:assetsURL.href,useWorkerFetch:false,useWasm:false,
          disableWorkerRendering:true,isOffscreenCanvasSupported:false,isImageDecoderSupported:false,
          enableXfa:false,verbosity:0});
        pdf=await loadingTask.promise;
        if(destroyed||!root.isConnected){handle.destroy();return handle;}
        pageCount=pdf.numPages;root.dataset.pageCount=String(pageCount);
        const first=await pdf.getPage(1),base=first.getViewport({scale:1,rotation:angle((first.rotate||0)+rotation)});
        status.remove();
        const fragment=document.createDocumentFragment(),count=options.thumbnail?1:pageCount;
        for(let number=1;number<=count;number++){
          const figure=node('figure','cn-pdf-page');
          Object.assign(figure.style,{margin:'0 0 12px',padding:'0',width:'100%'});
          const label=node('figcaption','cn-pdf-page-label',number+' / '+pageCount+'쪽');
          Object.assign(label.style,{fontSize:'11px',lineHeight:'1.5',padding:'4px 0',color:'var(--muted,#626262)',textAlign:'center'});
          const box=node('div','cn-pdf-page-box');
          Object.assign(box.style,{position:'relative',background:'#fff',overflow:'hidden',boxShadow:'0 1px 4px rgba(0,0,0,.1)'});
          const canvas=node('canvas','cn-pdf-canvas');canvas.width=1;canvas.height=1;canvas.style.display='none';
          canvas.setAttribute('role','img');canvas.setAttribute('aria-label',(item.title||item.fileName||'PDF')+' '+number+'쪽');
          const placeholder=node('div','cn-pdf-placeholder','화면에 오면 페이지를 표시해요');
          Object.assign(placeholder.style,{position:'absolute',inset:'0',display:'flex',alignItems:'center',justifyContent:'center',padding:'12px',fontSize:'12px',color:'#626262',textAlign:'center'});
          box.append(canvas,placeholder);figure.append(box,label);fragment.appendChild(figure);
          records.push({number,figure,box,canvas,placeholder,page:number===1?first:null,ratio:base.height/base.width,baseRotation:rotation,
            version:0,visible:!!options.thumbnail||typeof IntersectionObserver==='undefined',queued:false,running:false,again:false,renderedKey:'',desiredKey:'',task:null});
        }
        root.appendChild(fragment);layout();
        if(!options.thumbnail&&typeof IntersectionObserver!=='undefined'){
          const byNode=new Map(records.map(record=>[record.box,record]));
          observer=new IntersectionObserver(entries=>{
            for(const entry of entries){
              const record=byNode.get(entry.target);if(!record) continue;
              record.visible=entry.isIntersecting;
              if(record.visible) schedule(record);else release(record);
            }
          },{rootMargin:'1000px 0px'});
          for(const record of records) observer.observe(record.box);
        }
      }else{
        const url=objectURL();image=node('img','cn-capture-image');
        image.alt=item?.sentence&&!item.editedFileId?item.text:item?.title||item?.fileName||'학습 캡처';image.decoding='async';
        await new Promise((resolve,reject)=>{image.onload=resolve;image.onerror=()=>reject(Error('이미지를 읽지 못했습니다.'));image.src=url;});
        if(destroyed||!root.isConnected){handle.destroy();return handle;}
        imageWidth=image.naturalWidth;imageHeight=image.naturalHeight;pageCount=1;
        if(!imageWidth||!imageHeight) throw Error('이미지를 읽지 못했습니다.');
        root.replaceChildren(image);root.dataset.mediaStatus='ready';root.dataset.pageCount='1';layout();
      }
    }catch(error){fail(error);}
    return handle;
  }
  // Share the same local zoom controls across the viewer and the editor.
  // The media's native dimensions and the editor's undo history stay untouched.
  function zoom({dialog,viewport,surface,resize,ready,canPan=()=>true,onPinch,focusPoint}){
    const abort=new AbortController(),contacts=new Map(),steps=[.5,.75,1,1.25,1.5,2,2.5,3,4,5,6];
    const listen=(el,type,fn)=>el.addEventListener(type,fn,{capture:true,passive:false,signal:abort.signal});
    const controls=node('div','cn-zoom');
    controls.setAttribute('role','group');controls.setAttribute('aria-label','배율');
    let value=1,pinch=null,pan=null;
    function button(text,label,change){
      const b=node('button','',text);b.type='button';b.title=label;b.setAttribute('aria-label',label);
      listen(b,'click',()=>{if(ready())step(change);});
      controls.append(b);return b;
    }
    const minus=button('−','축소',-1),fit=button('100%','화면에 맞추기',0),plus=button('+','확대',1);
    function refresh(){
      const inactive=!ready();
      minus.disabled=inactive||value<=steps[0];plus.disabled=inactive||value>=steps.at(-1);fit.disabled=inactive;
      const ratio=Math.round(value*100)+'%';
      if(fit.textContent!==ratio)fit.textContent=ratio;
      fit.title=ratio+' · 화면에 맞추기';
    }
    function anchor(x,y){
      const r=surface.getBoundingClientRect();
      return {u:(x-r.left)/Math.max(r.width,1),v:(y-r.top)/Math.max(r.height,1)};
    }
    function apply(next,x,y,focus){
      const scale=Math.max(steps[0],Math.min(steps.at(-1),next));
      if(value!==scale){value=scale;resize(scale);refresh();}
      if(!focus){viewport.scrollTo(0,0);return;}
      // Keep the same image coordinate under the fingers or mouse wheel.
      const r=surface.getBoundingClientRect();
      viewport.scrollBy(r.left+focus.u*r.width-x,r.top+focus.v*r.height-y);
    }
    function step(direction){
      if(!direction){
        const moved=value!==1||viewport.scrollLeft||viewport.scrollTop;
        apply(1);
        if(moved)window.playSound?.('zoom');
        return;
      }
      const r=viewport.getBoundingClientRect(),target=focusPoint?.();
      const x=target?.x??r.left+r.width/2,y=target?.y??r.top+r.height/2;
      const next=direction>0?steps.find(n=>n>value+.005):steps.findLast(n=>n<value-.005);
      const previous=value;
      apply(next??(direction>0?steps.at(-1):steps[0]),x,y,anchor(x,y));
      if(value!==previous)window.playSound?.('zoom');
    }
    listen(dialog,'keydown',e=>{
      if(!ready()||e.altKey||!(e.ctrlKey||e.metaKey)||!['+','=','-','0'].includes(e.key))return;
      e.preventDefault();step(e.key==='0'?0:e.key==='-'?-1:1);
    });
    listen(viewport,'wheel',e=>{
      if(!ready()||!(e.ctrlKey||e.metaKey)||!e.deltaY)return;
      e.preventDefault();
      const delta=e.deltaY*(e.deltaMode===1?16:e.deltaMode===2?viewport.clientHeight:1);
      apply(value*Math.exp(-delta*.002),e.clientX,e.clientY,anchor(e.clientX,e.clientY));
    });
    function pair(){
      const [a,b]=contacts.values();
      return {x:(a.x+b.x)/2,y:(a.y+b.y)/2,distance:Math.max(1,Math.hypot(a.x-b.x,a.y-b.y))};
    }
    function startPinch(){
      const {x,y,distance}=pair();
      pinch={focus:anchor(x,y),distance,value};pan=null;
    }
    function take(e){e.stopPropagation();if(e.cancelable)e.preventDefault();}
    const position=e=>({x:e.clientX,y:e.clientY});
    listen(viewport,'pointerdown',e=>{
      if(!ready()||e.button!==0||e.target.closest('a'))return;
      const touch=e.pointerType==='touch';
      if(touch)contacts.set(e.pointerId,position(e));
      if(touch&&contacts.size>=2){
        take(e);
        if(contacts.size===2){onPinch?.();startPinch();}
        for(const id of contacts.keys())viewport.setPointerCapture(id);
      }else if(canPan(e)&&!pinch){
        take(e);viewport.setPointerCapture(e.pointerId);
        pan={id:e.pointerId,x:e.clientX+viewport.scrollLeft,y:e.clientY+viewport.scrollTop};
        viewport.classList.add('cn-panning');
      }
    });
    listen(viewport,'pointermove',e=>{
      if(contacts.has(e.pointerId))contacts.set(e.pointerId,position(e));
      if(pinch&&contacts.has(e.pointerId)){
        take(e);
        if(contacts.size===2&&ready()){
          const {x,y,distance}=pair();
          apply(pinch.value*distance/pinch.distance,x,y,pinch.focus);
        }
      }else if(pan?.id===e.pointerId){
        take(e);viewport.scrollTo(pan.x-e.clientX,pan.y-e.clientY);
      }
    });
    function end(e){
      const touch=contacts.delete(e.pointerId);
      if(touch&&pinch){
        take(e);
        if(contacts.size===2)startPinch();
        if(!contacts.size)pinch=null;
      }
      if(pan?.id===e.pointerId){take(e);pan=null;}
      if(!pan&&!pinch)viewport.classList.remove('cn-panning');
    }
    listen(viewport,'pointerup',end);listen(viewport,'pointercancel',end);
    window.addEventListener('blur',()=>{
      contacts.clear();pinch=pan=null;viewport.classList.remove('cn-panning');
    },{signal:abort.signal});
    refresh();
    return {controls,refresh,fit:()=>apply(1),get value(){return value;},destroy:()=>abort.abort()};
  }
  window.CaptureMedia=Object.freeze({mount,zoom});
})();
