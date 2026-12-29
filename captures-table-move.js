/* A destination is a gap between blocks, optionally inside a text line.
   Other tables are indivisible. Offsets refer to the original UTF-16 text. */
(function(global){
'use strict';
const element=(tag,cls,text)=>{
 const el=document.createElement(tag);el.className=cls;
 if(text)el.textContent=text;
 return el;
};
function blocksOf({text,style}){
 const blocks=[];
 let i=0,at=0;
 while(at<=text.length){
  const table=style.memoTables[i];
  if(table?.start===at){
   blocks.push({start:at,end:table.end,table});
   i++;at=table.end+1;
  }else{
   const nl=text.indexOf('\n',at),end=nl<0?text.length:nl;
   blocks.push({start:at,end});at=end+1;
  }
 }
 return blocks;
}
function move(entry,from,to,cut){
 if(to===from&&!cut)return entry;
 const blocks=blocksOf(entry),[target]=blocks.splice(from,1);
 if(cut){
  const block=blocks[to],at=block.start+cut;
  blocks.splice(to,1,{start:block.start,end:at},target,{start:at,end:block.end});
 }else blocks.splice(to,0,target);
 const memoRuns=[],memoTables=[],pieces=[];
 let pos=0,start,end;
 for(const block of blocks){
  if(pieces.length)pos++;
  const next=pos+block.end-block.start;
  if(block===target){start=pos;end=next;}
  if(block.table)memoTables.push({...block.table,start:pos,end:next});
  global.CaptureTables.copyRuns(memoRuns,entry.style.memoRuns,block.start,block.end,pos);
  pieces.push(entry.text.slice(block.start,block.end));pos=next;
 }
 return {text:pieces.join('\n'),style:{...entry.style,memoRuns,memoTables},start,end};
}
function pointAt(element,x,y){
 const pos=document.caretPositionFromPoint?.(x,y);
 const caret=pos?null:document.caretRangeFromPoint?.(x,y);
 const node=pos?.offsetNode||caret?.startContainer;
 if(!node||!element.contains(node))return null;
 const range=document.createRange();
 range.selectNodeContents(element);range.setEnd(node,pos?.offset??caret.startOffset);
 const offset=range.toString().length;
 range.collapse(false);
 return {offset,box:range.getBoundingClientRect()};
}
function create(before,target,cue){
 const blocks=blocksOf(before);
 const from=blocks.findIndex(b=>b.start===target.start);
 if(from<0||blocks.length===1)return;
 blocks.splice(from,1);
 let to=from,cut=0;
 function choose(index,offset=0){
  const block=blocks[index];
  to=index;cut=0;
  if(!block||!offset||block.table)return;
  if(offset>=block.end-block.start){to++;return;}
  const text=before.text.slice(block.start,block.end);
  if(typeof Intl.Segmenter==='function'){
   cut=new Intl.Segmenter('ko',{granularity:'grapheme'}).segment(text).containing(offset).index;
  }else cut=/[\uDC00-\uDFFF]/.test(text[offset])?offset-1:offset;
 }
 function drop({offset,step}){
  if(step)choose(Math.min(blocks.length,Math.max(0,from+step)));
  else if(offset<target.start||offset>target.end){
   const i=blocks.findIndex(b=>b.end>=offset);
   if(i<0)choose(blocks.length);
   else if(blocks[i].table)choose(i+Number(offset>blocks[i].start));
   else choose(i,Math.max(0,offset-blocks[i].start));
  }
  return move(before,from,to,cut);
 }
 function mount(host,expanded){
  const toggle=element('button','cn-button cn-small cn-outline cn-move-toggle','표 이동');
  toggle.type='button';
  const panel=element('div','cn-move-panel');
  panel.hidden=true;
  const preview=element('div','cn-move-preview');
  preview.tabIndex=0;preview.setAttribute('aria-label','표 위치 선택. 위아래 방향키로 이동');
  const buttons=element('div','cn-move-buttons');
  panel.append(element('p','cn-grid-hint','원하는 글자 사이를 누르거나 화살표로 표 위치를 정하세요.'),preview,buttons);
  host.append(toggle,panel);
  function paint(){
   const fragment=document.createDocumentFragment();
   const marker=element('div','cn-move-location','표 위치');
   marker.setAttribute('role','status');
   function line(text,index,start,table){
    const el=element('div','cn-move-line',text);
    if(table)el.classList.add('cn-move-other');
    el.onclick=e=>{
     if(table)choose(index+Number(e.clientY>el.getBoundingClientRect().top+el.offsetHeight/2));
     else choose(index,start+(pointAt(el,e.clientX,e.clientY)?.offset||0));
     paint();cue('select');
    };
    fragment.append(el);
   }
   blocks.forEach(({start,end,table},index)=>{
    const text=before.text.slice(start,end);
    if(index===to){
     if(cut)line(text.slice(0,cut),index,0);
     fragment.append(marker);
    }
    const skip=index===to?cut:0;
    line(table?'▦  '+text.replace(/\s+/g,' ').slice(0,32):text.slice(skip),index,skip,table);
   });
   if(to===blocks.length)fragment.append(marker);
   preview.replaceChildren(fragment);
   preview.scrollTop=marker.offsetTop-(preview.clientHeight-marker.offsetHeight)/2;
   toggle.textContent=to===from&&!cut?'표 이동':'위치 변경';
   for(const button of buttons.children){
    button.disabled=button.dataset.move==='reset'?to===from&&!cut:
     ['up','first'].includes(button.dataset.move)?!to&&!cut:to===blocks.length;
   }
  }
  function change(action){
   const offsets={first:0,up:cut?to:to-1,down:to+1,last:blocks.length,reset:from};
   const index=offsets[action];
   if(index<0||index>blocks.length)return;
   choose(index);paint();cue('select');
  }
  for(const [key,label] of [['first','처음'],['up','↑ 위'],['down','↓ 아래'],['last','끝'],['reset','원위치']]){
   const b=element('button','cn-button cn-small',label);b.type='button';b.dataset.move=key;
   b.onclick=()=>change(key);buttons.append(b);
  }
  preview.onkeydown=e=>{
   const key={Home:'first',End:'last',ArrowUp:'up',ArrowDown:'down'}[e.key];
   if(key){e.preventDefault();change(key);}
  };
  function show(visible){
   toggle.setAttribute('aria-expanded',String(visible));
   panel.hidden=!visible;
   if(visible)requestAnimationFrame(()=>{paint();preview.focus({preventScroll:true});});
  }
  toggle.onclick=()=>show(panel.hidden);
  show(expanded);
 }
 return {mount,drop,apply:entry=>move(entry,from,to,cut)};
}
function grip(){
 const handle=element('span','cn-table-grip');
 handle.setAttribute('role','button');handle.tabIndex=0;
 handle.setAttribute('aria-label','표 이동');handle.title='끌어서 이동 · Alt+↑ / ↓';
 handle.setAttribute('aria-keyshortcuts','Alt+ArrowUp Alt+ArrowDown');
 return handle;
}
function listen(container,apply,disabled){
 function getWrap(e){
  const wrap=e.target.closest('.cn-table-wrap');
  if(!wrap||disabled()||container!==wrap.parentElement&&!wrap.parentElement.dataset.id)return;
  return wrap;
 }
 container.addEventListener('keydown',e=>{
  if(!e.altKey||e.ctrlKey||e.metaKey||e.shiftKey||!['ArrowUp','ArrowDown'].includes(e.key))return;
  const wrap=getWrap(e);if(!wrap)return;
  e.preventDefault();e.stopPropagation();
  apply(wrap,{step:e.key==='ArrowUp'?-1:1});
 });
 container.addEventListener('pointerdown',e=>{
  if(!e.isPrimary||e.button!==0||!e.target.closest('.cn-table-grip'))return;
  const wrap=getWrap(e);if(!wrap)return;
  const parent=wrap.parentElement,handle=e.target;
  // WebKit suppresses the tap when pointerdown is cancelled. The grip
  // already has touch-action:none and mousedown suppresses focus.
  e.stopPropagation();
  handle.setPointerCapture(e.pointerId);
  const marker=element('span','cn-drop-point');
  let dest=null,moved=false;
  function drag(event){
   if(event.pointerId!==e.pointerId)return;
   const x=event.clientX,y=event.clientY;
   if(!moved&&Math.hypot(x-e.clientX,y-e.clientY)<6)return;
   moved=true;
   const area=parent.getBoundingClientRect();
   dest=null;marker.remove();
   if(y<area.top-28||y>area.bottom+28||x<area.left-24||x>area.right+24)return;
   let box;
   const other=[...parent.querySelectorAll('.cn-table-wrap')].find(t=>{
    const r=t.getBoundingClientRect();return r.top<=y&&y<=r.bottom;
   });
   if(other){
    if(other===wrap)return;
    const rect=other.getBoundingClientRect(),above=y<rect.top+rect.height/2;
    dest={offset:Number(above?other.dataset.start:other.dataset.end)};
    box={left:rect.left,top:above?rect.top:rect.bottom,width:rect.width,height:3};
   }else{
    const hit=pointAt(parent,x,y);
    if(hit?.box.height){
     dest={offset:hit.offset};box={left:hit.box.left,top:hit.box.top,height:hit.box.height,width:3};
    }else{
     const first=y<(area.top+area.bottom)/2;
     dest={offset:first?0:parent.textContent.length};
     box={left:area.left,top:first?area.top:area.bottom,width:area.width,height:3};
    }
   }
   for(const key of ['left','top','width','height'])marker.style[key]=box[key]+'px';
   (parent.closest('dialog')||document.getElementById('captureView')).append(marker);
  }
  function finish(event){
   if(event.pointerId!==e.pointerId)return;
   handle.removeEventListener('pointermove',drag);
   for(const type of ['lostpointercapture','pointercancel','pointerup'])handle.removeEventListener(type,finish);
   marker.remove();
   if(!moved)return;
   // Don't let a synthetic tap open the editor just after a drop.
   const suppress=click=>{click.preventDefault();click.stopImmediatePropagation();};
   handle.addEventListener('click',suppress,{once:true});
   setTimeout(()=>handle.removeEventListener('click',suppress),400);
   if(dest&&event.type==='pointerup')apply(wrap,dest);
  }
  handle.addEventListener('pointermove',drag);
  for(const type of ['lostpointercapture','pointercancel','pointerup'])handle.addEventListener(type,finish);
 });
}
global.CaptureTableMove=Object.freeze({create,grip,listen});
})(window);
