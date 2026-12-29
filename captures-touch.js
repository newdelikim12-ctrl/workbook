/* Finger formatting uses a painted DOM Range, never the browser's selection.
   This keeps the Android copy/translate menu and software keyboard out of the way. */
(function(){
 'use strict';
 const fields='.cn-selectable,.cn-sentence-text';
 const name='cn-touch-range';
 const highlight=!!(window.CSS?.highlights&&window.Highlight);
 const segment=granularity=>typeof Intl.Segmenter==='function'?new Intl.Segmenter('ko',{granularity}):null;
 const words=segment('word'),letters=segment('grapheme');
 function valueOf(element){
  const text=element.textContent;
  // Plaintext-only sentence editors paint one extra newline as a placeholder.
  return element.classList.contains('cn-sentence-text')?text.replace(/\n$/,''):text;
 }
 function offsetAt(element,x,y){
  const point=document.caretPositionFromPoint?.(x,y);
  const caret=point?null:document.caretRangeFromPoint?.(x,y);
  const node=point?.offsetNode||caret?.startContainer;
  if(!node||!element.contains(node))return null;
  const prefix=document.createRange();
  prefix.selectNodeContents(element);
  prefix.setEnd(node,point?.offset??caret.startOffset);
  return prefix.toString().length;
 }
 function bounds(text,offset,word=false){
  const index=Math.max(0,Math.min(text.length-1,offset));
  const match=(word?words:letters)?.segment(text).containing(index);
  if(match)return [match.index,match.index+match.segment.length];
  if(word){
   const start=text.slice(0,index).search(/\S*$/u);
   return [start,index+text.slice(index).match(/^\S*/u)[0].length];
  }
  const start=index>0&&/[\uDC00-\uDFFF]/.test(text[index])?index-1:index;
  return [start,start+(text.codePointAt(start)>0xffff?2:1)];
 }
 // Offsets are UTF-16 indices, including invisible separators in table cells.
 function textRange(element,start,end){
  const walker=document.createTreeWalker(element,NodeFilter.SHOW_TEXT);
  const range=document.createRange();
  let at=0;
  for(let text=walker.nextNode();text;text=walker.nextNode()){
   const next=at+text.length;
   if(at<=start&&start<next)range.setStart(text,start-at);
   if(end<=next){range.setEnd(text,end-at);return range;}
   at=next;
  }
 }
 function mount({root,items,onToggle,onChange,cue}){
  let active=false,current=null,anchor=null,drag=null,frame=0;
  const hint=document.createElement('div');
  hint.className='cn-touch-hint';
  hint.innerHTML=`<span role="status"></span>
   <button type="button" class="cn-touch-clear">해제</button>
   <button type="button" class="cn-touch-done">끝내기</button>`;
  const message=hint.firstElementChild,reset=hint.querySelector('.cn-touch-clear');
  reset.onclick=()=>{clear();cue('clear');};
  hint.lastElementChild.onclick=disable;
  // Older WebViews have no Custom Highlight API. A transparent layer of
  // rectangles works there without inserting spans into the memo itself.
  const marks=document.createElement('div');
  marks.className='cn-touch-marks';
  marks.setAttribute('aria-hidden','true');
  const handles=['start','end'].map(edge=>{
   const handle=document.createElement('span');
   handle.className='cn-touch-handle cn-touch-'+edge;
   handle.hidden=true;
   handle.setAttribute('role','slider');
   handle.setAttribute('aria-label',edge==='start'?'선택 시작':'선택 끝');
   handle.tabIndex=0;
   handle.addEventListener('pointerdown',event=>{
    if(!current||drag||event.button!==0)return;
    event.preventDefault();
    handle.setPointerCapture(event.pointerId);
    const box=handle.getBoundingClientRect();
    drag={id:event.pointerId,x:event.clientX,y:event.clientY,
     dx:box.left+box.width/2-event.clientX,dy:box.top+box.height/2-event.clientY};
    // The handle must not hide the character underneath it from caret hit
    // testing, especially when moving just one character at a time.
    root.classList.add('cn-touch-dragging');
   });
   handle.addEventListener('pointermove',event=>{
    if(!current||drag?.id!==event.pointerId)return;
    if(!drag.moved&&Math.hypot(event.clientX-drag.x,event.clientY-drag.y)<3)return;
    drag.moved=true;
    const at=offsetAt(current.element,event.clientX+drag.dx,event.clientY+drag.dy);
    if(at!==null)moveEdge(edge,at);
   });
   handle.addEventListener('pointerup',event=>{
    // A short adjacent word may sit inside a handle's touch target.
    if(current&&anchor&&drag?.id===event.pointerId&&!drag.moved){
     const {element,start,end}=current;
     const at=offsetAt(element,event.clientX,event.clientY);
     if(at!==null&&(at<start||at>end))tap(element,event.clientX,event.clientY);
    }
   });
   handle.addEventListener('lostpointercapture',()=>{
    drag=null;
    root.classList.remove('cn-touch-dragging');
   });
   handle.addEventListener('keydown',event=>{
    if(!current||!['ArrowLeft','ArrowRight'].includes(event.key))return;
    event.preventDefault();event.stopPropagation();
    const back=event.key==='ArrowLeft',i=current[edge];
    const text=valueOf(current.element);
    if(back?i>0:i<text.length)moveEdge(edge,bounds(text,back?i-1:i)[back?0:1]);
   });
   return handle;
  });
  root.append(hint,marks,...handles);
  function moveEdge(edge,at){
   const {start,end,element}=current,text=valueOf(element);
   at=Math.min(text.length,at);
   const [lo,hi]=bounds(text,at);
   const offset=at===text.length?at:at-lo<=hi-at?lo:hi;
   if(offset===current[edge]||offset<0||offset>text.length)return;
   if(edge==='start'&&offset<end)select(element,offset,end);
   if(edge==='end'&&offset>start)select(element,start,offset);
  }
  function read(){
   if(current&&!current.range.collapsed&&items.contains(current.element)
    &&current.element.contains(current.range.commonAncestorContainer))return current;
   return null;
  }
  function clear(){
   current=anchor=drag=null;
   root.classList.remove('cn-touch-dragging');
   if(highlight)CSS.highlights.delete(name);
   marks.replaceChildren();
   for(const h of handles)h.hidden=true;
   reset.hidden=true;
   message.textContent='시작 단어와 끝 단어를 차례로 누르세요.';
   onChange();
  }
  function select(element,start,end){
   if(!active)return;
   if(!items.contains(element)||start<0||start>=end||end>valueOf(element).length)return clear();
   const range=textRange(element,start,end);
   if(!range)return clear();
   if(current?.element!==element||start!==current.start||end!==current.end)anchor=null;
   current={element,start,end,range};
   if(highlight)CSS.highlights.set(name,new Highlight(range));
   if(reset.hidden){
    reset.hidden=false;
    message.textContent='양끝을 끌어 조절하세요.';
   }
   layout();
   // The tools appear below the text on the first tap. Uncover a line that
   // landed behind them, but never scroll while moving a handle or panning.
   const bar=root.querySelector('.cn-format-bar:not([hidden])');
   if(!drag&&bar){
    const rect=range.getBoundingClientRect(),floor=bar.getBoundingClientRect().top-18;
    if(rect.bottom>floor&&rect.height<floor-(window.visualViewport?.offsetTop||0)-18){
     document.scrollingElement.scrollTop+=Math.ceil(rect.bottom-floor);
    }
   }
  }
  function tap(element,x,y){
   const text=valueOf(element),raw=offsetAt(element,x,y);
   if(raw===null||!text.trim())return clear();
   const offset=Math.min(raw,text.length);
   const i=offset>0&&(!text[offset]||/\s/u.test(text[offset]))?offset-1:offset;
   const [start,end]=bounds(text,i,true);
   if(!text.slice(start,end).trim())return clear();
   if(anchor&&current?.element===element){
    select(element,Math.min(anchor.start,start),Math.max(anchor.end,end));
    anchor=null;
   }else{
    select(element,start,end);
    anchor={start,end};
   }
   cue('select',.7);
  }
  function layout(){
   if(!active)return;
   const view=window.visualViewport;
   const top=view?.offsetTop||0,left=view?.offsetLeft||0,width=view?.width||innerWidth;
   const nav=document.getElementById('tabBar')?.getBoundingClientRect();
   const bottom=Math.min(top+(view?.height||innerHeight),nav?.height?nav.top:innerHeight);
   hint.style.left=left+width/2+'px';
   hint.style.maxWidth=width-16+'px';
   hint.style.top=bottom-8+'px';
   if(!current)return;
   if(!read())return clear();
   const {range,element,start,end}=current;
   const rects=Array.from(range.getClientRects()).filter(r=>r.width&&r.height);
   const box=element.getBoundingClientRect();
   const floor=Math.min(box.bottom,hint.getBoundingClientRect().top);
   if(!highlight){
    const fragment=document.createDocumentFragment();
    for(const r of rects){
     if(r.bottom<top||r.top>floor)continue;
     const mark=document.createElement('i');
     mark.style.cssText='left:'+r.left+'px;top:'+r.top+'px;width:'+r.width+'px;height:'+r.height+'px';
     fragment.append(mark);
    }
    marks.replaceChildren(fragment);
   }
   handles.forEach((h,i)=>{
    const r=i?rects.at(-1):rects[0];
    h.hidden=!r||r.top<Math.max(top,box.top)-1||r.bottom>floor+1||r.right<box.left||r.left>box.right;
    if(h.hidden)return;
    h.style.left=(i?r.right:r.left)+'px';
    h.style.top=r.top+r.height/2+'px';
    h.style.setProperty('--line-height',r.height+'px');
    h.setAttribute('aria-valuemin',i?start+1:0);
    h.setAttribute('aria-valuemax',i?valueOf(element).length:end-1);
    h.setAttribute('aria-valuenow',i?end:start);
   });
   onChange();
  }
  function schedule(){
   if(active&&!frame)frame=requestAnimationFrame(()=>{frame=0;layout();});
  }
  function protect(node){
   if(node.nodeType!==1)return;
   const selector='.cn-sentence-text[contenteditable=plaintext-only]';
   function mute(field){field.dataset.cnMuted='';field.contentEditable='false';}
   if(node.matches(selector))mute(node);
   node.querySelectorAll(selector).forEach(mute);
  }
  const changes=new MutationObserver(records=>{
   for(const record of records)record.addedNodes.forEach(protect);
   schedule();
  });
  const sizes=new ResizeObserver(schedule);
  function enable(){
   if(active)return;
   if(root.contains(document.activeElement))document.activeElement.blur();
   const native=window.getSelection();
   if(items.contains(native?.anchorNode))native.removeAllRanges();
   active=true;
   root.classList.add('cn-touch-active');
   protect(items);
   changes.observe(items,{subtree:true,childList:true});
   sizes.observe(items);
   const nav=document.getElementById('tabBar');
   if(nav)sizes.observe(nav);
   clear();layout();onToggle(true);cue('toggle');
  }
  function disable(){
   if(!active)return;
   active=false;
   changes.disconnect();sizes.disconnect();
   root.classList.remove('cn-touch-active');
   items.querySelectorAll('[data-cn-muted]').forEach(field=>{
    delete field.dataset.cnMuted;
    field.contentEditable='plaintext-only';
   });
   clear();onToggle(false);cue('toggle');
  }
  // Leave scrolling and pinch zoom to the browser. Only the handles consume
  // pointer drags, and only a click on a saved field starts a selection.
  for(const type of ['contextmenu','selectstart','dragstart','mousedown']){
   items.addEventListener(type,event=>{
    if(active&&event.target.closest(fields))event.preventDefault();
   },true);
  }
  items.addEventListener('click',event=>{
   if(!active)return;
   const element=event.target.closest(fields);
   if(!element)return;
   event.preventDefault();event.stopImmediatePropagation();
   tap(element,event.clientX,event.clientY);
  },true);
  document.addEventListener('pointerdown',event=>{
   if(!active||!current||event.target.closest('.cn-touch-hint,.cn-format-bar,.cn-touch-handle'))return;
   if(!event.target.closest(fields))clear();
  },true);
  window.addEventListener('keydown',event=>{
   if(!active||event.key!=='Escape'||event.isComposing||root.querySelector('dialog[open]'))return;
   event.preventDefault();event.stopPropagation();disable();
  },true);
  window.addEventListener('resize',schedule);
  window.visualViewport?.addEventListener('resize',schedule);
  window.visualViewport?.addEventListener('scroll',schedule);
  document.addEventListener('scroll',schedule,true);
  return {enable,disable,read,select,clear,get active(){return active;}};
 }
 window.CaptureTouch=Object.freeze({mount});
})();
