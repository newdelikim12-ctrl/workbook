/* Local photo editor. The image draft is written only by the explicit Save action. */
(function(){
'use strict';
let dialog=null,current=null,serial=0;
const clamp=(n,min,max)=>Math.max(min,Math.min(max,n));
const node=(tag,cls,text)=>{const el=document.createElement(tag);if(cls)el.className=cls;if(text!==undefined)el.textContent=text;return el;};
function button(text,action,cls='cne-button'){const b=node('button',cls,text);b.type='button';b.dataset.cneAction=action;return b;}
function hasOpenDialog(){return !!dialog?.open;}
function friendly(err){if(/quota/i.test(err?.name||'')||/quota/i.test(err?.message||''))return '저장 공간이 부족해요. 편집 내용은 그대로 있으니 자료를 백업·정리한 뒤 다시 저장해 주세요.';return /[가-힣]/.test(err?.message||'')?err.message:'처리하지 못했어요. 편집 내용은 유지되니 다시 시도해 주세요.';}
function error(s,text){
 if(current!==s)return;
 if(text&&s.ui.error.textContent!==text)window.playSound?.('error');
 s.ui.error.textContent=text||'';s.ui.error.hidden=!text;
}
function ready(s){return current===s&&!s.closed&&!!s.engine&&!s.loading&&!s.importing&&!s.saving;}
function changed(s){return !!s.engine?.canUndo;}
function mount(){
 if(dialog)return;const root=document.getElementById('captureView');if(!root)throw Error('사진 편집 화면을 열지 못했어요.');
 dialog=node('dialog','cne-dialog');dialog.id='cneDialog';dialog.setAttribute('aria-labelledby','cneTitle');root.append(dialog);
}
const brushes=['line','draw','highlight'];
const highlighterColors=[['노랑','#ffe32d'],['민트','#39e6a1'],['하늘','#44c5ff'],['분홍','#ff79ad']];
function toolButton(label,path){
 const b=node('button','cne-tool');b.type='button';
 const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
 svg.setAttribute('viewBox','0 0 24 24');svg.setAttribute('aria-hidden','true');
 const shape=document.createElementNS(svg.namespaceURI,'path');shape.setAttribute('d',path);svg.append(shape);
 b.append(svg,node('span','',label));return b;
}
function createUI(s){
 dialog.replaceChildren();const ui=s.ui={};
 const header=node('header','cne-header');const heading=node('div','cne-heading');const title=node('h3','cne-title',s.item.title||s.item.fileName||'사진 편집');title.id='cneTitle';heading.append(node('span','cne-eyebrow','사진 편집'),title);
 const mainActions=node('div','cne-main-actions');ui.cancel=button('취소','cancel','cne-button cne-quiet');ui.save=button('저장','save','cne-button cne-primary');mainActions.append(ui.cancel,ui.save);header.append(heading,mainActions);
 const controls=node('div','cne-controls');const tools=node('div','cne-tools');tools.setAttribute('role','group');tools.setAttribute('aria-label','사진 편집 도구');
 for(const [value,label,path] of [
  ['pan','이동','M12 3v18M3 12h18M9 6l3-3 3 3M9 18l3 3 3-3M6 9l-3 3 3 3M18 9l3 3-3 3'],
  ['select','선택','M4 3l6 17 3-7 7-3zM13 13l7 7'],
  ['crop','자르기','M6 3v13a2 2 0 0 0 2 2h13M3 6h13a2 2 0 0 1 2 2v13'],
  ['add-image','사진 넣기','M14 4H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h13a2 2 0 0 0 2-2v-7M3 17l5-5 3 3 3-3 6 6M8 8h.01M19 2v6M16 5h6'],
  ['line','밑줄','M6 3v7a6 6 0 0 0 12 0V3M4 21h16'],
  ['draw','펜','M4 16L16 4a2.8 2.8 0 0 1 4 4L8 20l-5 1zM14 6l4 4'],
  ['highlight','형광펜','M17 3l-9 9 5 5 9-9M8 12l-3 3 5 5 3-3M6 16l-4 4h4l2-2M13 21h8'],
  ['text','글자','M4 7V4h16v3M12 4v16M8 20h8'],
  ['mask','가리기','M4 5h16a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1zM3 12l7-7M4 19L18 5M12 19l9-9']
 ]){
  const b=toolButton(label,path);
  if(value==='add-image')b.dataset.cneAction=value;else b.dataset.cneTool=value;
  tools.append(b);
 }
 ui.imageInput=node('input');ui.imageInput.type='file';ui.imageInput.accept='image/*';ui.imageInput.id='cneImageInput';ui.imageInput.hidden=true;
 const history=node('div','cne-history');ui.undo=button('↶ 취소','undo','cne-button cne-compact');ui.undo.title='이전 편집 취소 (Ctrl/⌘+Z)';ui.redo=button('↷ 다시','redo','cne-button cne-compact');ui.redo.title='편집 다시 실행 (Ctrl/⌘+Y)';ui.rotate=button('↻ 회전','rotate','cne-button cne-compact');ui.reset=button('원본으로','reset','cne-button cne-compact');ui.reset.title='처음 등록한 원본으로 되돌리기 (실행 취소 가능)';history.append(ui.undo,ui.redo,ui.rotate,ui.reset);
 ui.options=node('div','cne-options');ui.colorWrap=node('label','cne-option');ui.colorWrap.append(node('span','','색상'));ui.color=node('input');ui.color.id='cneColor';ui.color.type='color';ui.color.value='#e53935';ui.color.setAttribute('aria-label','선과 글자 색상');ui.colorWrap.append(ui.color);
 ui.widthWrap=node('label','cne-option');ui.widthWrap.append(node('span','','굵기'));ui.width=node('select');ui.width.id='cneWidth';ui.width.setAttribute('aria-label','선 굵기');ui.widthWrap.append(ui.width);
 ui.lockWrap=node('label','cne-lock');ui.lineLock=node('input');ui.lineLock.type='checkbox';ui.lineLock.id='cneLineLock';ui.lineLock.checked=true;ui.lockWrap.append(ui.lineLock,node('span','','수평 밑줄'));
 ui.markerLockWrap=node('label','cne-lock');ui.markerLock=node('input');ui.markerLock.type='checkbox';ui.markerLock.id='cneHighlightLock';ui.markerLock.checked=true;
 ui.markerLockWrap.append(ui.markerLock,node('span','','수평'));
 ui.palette=node('div','cne-palette');ui.palette.setAttribute('role','group');ui.palette.setAttribute('aria-label','형광펜 색상');
 for(const [name,color] of highlighterColors){
  const b=button('','swatch','cne-swatch');b.dataset.color=color;b.style.setProperty('--swatch',color);
  b.setAttribute('aria-label',name+' 형광펜');ui.palette.append(b);
 }
 ui.textSizeWrap=node('label','cne-option');ui.textSizeWrap.append(node('span','','글자 크기'));ui.textSize=node('select');ui.textSize.id='cneTextSize';ui.textSize.setAttribute('aria-label','글자 크기');ui.textSizeWrap.append(ui.textSize);ui.maskHint=node('span','cne-mask-hint','100% 불투명');ui.options.append(ui.palette,ui.colorWrap,ui.widthWrap,ui.lockWrap,ui.markerLockWrap,ui.textSizeWrap,ui.maskHint);
 ui.cropPanel=node('div','cne-crop-panel');ui.cropHint=node('span','cne-panel-hint');ui.cropApply=button('자르기 적용','crop-apply','cne-button cne-primary cne-compact');ui.cropCancel=button('선택 취소','crop-cancel','cne-button cne-compact');ui.cropPanel.append(ui.cropHint,ui.cropApply,ui.cropCancel);
 ui.textPanel=node('div','cne-text-panel');ui.text=node('textarea');ui.text.id='cneText';ui.text.rows=2;ui.text.placeholder='사진에 넣을 글자 (Enter로 줄바꿈)';ui.text.setAttribute('aria-label','사진에 넣을 글자');ui.text.enterKeyHint='enter';const textActions=node('div','cne-text-actions');ui.textHint=node('span','cne-panel-hint','사진에서 글자를 넣을 위치를 눌러 주세요.');ui.textApply=button('글자 넣기','text-apply','cne-button cne-primary cne-compact');ui.textCancel=button('입력 취소','text-cancel','cne-button cne-compact');textActions.append(ui.textHint,ui.textApply,ui.textCancel);ui.textPanel.append(ui.text,textActions);
 ui.selectionPanel=node('div','cne-selection-panel');ui.objectSelect=node('select');ui.objectSelect.id='cneObjectSelect';ui.objectSelect.setAttribute('aria-label','편집 요소 선택');ui.deleteObject=button('요소 삭제','delete-object','cne-button cne-compact');ui.objectHint=node('span','cne-panel-hint','요소를 끌어 이동하고 모서리로 크기를 바꿔 보세요.');ui.selectionPanel.append(ui.objectSelect,ui.deleteObject,ui.objectHint);
 controls.append(tools,history,ui.options,ui.cropPanel,ui.textPanel,ui.selectionPanel,ui.imageInput);
 ui.viewport=node('div','cne-viewport');ui.viewport.id='cneViewport';ui.viewport.tabIndex=0;ui.viewport.setAttribute('aria-label','사진 편집 영역');ui.plane=node('div','cne-plane');ui.stage=node('div','cne-stage');ui.canvas=node('canvas','cne-canvas');ui.canvas.id='cneCanvas';ui.canvas.setAttribute('aria-label','편집 중인 사진');ui.overlay=node('canvas','cne-overlay');ui.overlay.id='cneOverlay';ui.overlay.setAttribute('aria-label','사진 편집 입력 영역');ui.pointer=node('div','cne-pointer');ui.pointer.id='cnePointer';ui.pointer.hidden=true;ui.pointer.setAttribute('aria-hidden','true');ui.guide=node('div','cne-guide');ui.guide.hidden=true;ui.guide.setAttribute('aria-hidden','true');
 ui.stage.append(ui.canvas,ui.guide,ui.overlay,ui.pointer);ui.plane.append(ui.stage);ui.viewport.append(ui.plane);
 ui.selection=node('div','cne-selection');ui.selection.id='cneSelection';ui.selection.hidden=true;const move=button('','move-object','cne-selection-body');move.setAttribute('aria-label','선택한 요소 이동');ui.selection.append(move);for(const [corner,label]of[['nw','왼쪽 위'],['ne','오른쪽 위'],['sw','왼쪽 아래'],['se','오른쪽 아래']]){const handle=node('button','cne-selection-handle');handle.type='button';handle.dataset.cneHandle=corner;handle.setAttribute('aria-label',label+' 모서리 크기 조절');ui.selection.append(handle);}ui.stage.append(ui.selection);
 ui.cropLayer=node('div','cne-crop-layer');ui.cropLayer.hidden=true;
 ui.cropFrame=node('div','cne-crop-frame');
 ui.cropFrame.setAttribute('role','group');ui.cropFrame.setAttribute('aria-label','자를 범위');
 for(const [direction,label] of [['n','위'],['e','오른쪽'],['s','아래'],['w','왼쪽'],['nw','왼쪽 위'],['ne','오른쪽 위'],['se','오른쪽 아래'],['sw','왼쪽 아래']]){
  const handle=node('button',direction.length===2?'cne-corner':'cne-edge');
  handle.type='button';handle.dataset.cropHandle=direction;
  handle.setAttribute('aria-label',label+(direction.length===2?' 모서리':' 가장자리')+' 조절');
  handle.title='방향키로 1픽셀씩 조절 · Shift를 누르면 10픽셀씩 조절';
  ui.cropFrame.append(handle);
 }
 ui.cropLayer.append(ui.cropFrame);ui.stage.append(ui.cropLayer);
 const footer=node('footer','cne-footer');ui.hint=node('span','cne-hint','사진을 준비하는 중…');ui.dimensions=node('span','cne-dimensions');
 ui.position=node('div','cne-position');
 ui.confirm=button('위치 확정','position-confirm','cne-button cne-primary cne-compact');
 ui.discard=button('위치 취소','position-cancel','cne-button cne-compact');
 ui.position.append(ui.discard,ui.confirm);
 s.zoom=window.CaptureMedia.zoom({
  dialog,viewport:ui.viewport,surface:ui.stage,ready:()=>ready(s),canPan:e=>s.tool==='pan'||(s.tool==='crop'&&!e.target.closest('.cne-crop-frame')),
  onPinch:()=>cancelGesture(s),
  focusPoint:()=>{
   if(!s.inkStart||ui.pointer.hidden)return;
   const r=ui.pointer.getBoundingClientRect();
   return {x:r.left+r.width/2,y:r.top+r.height/2};
  },
  resize:()=>{sizeStage(s);selection(s);if(s.textAnchor)schedulePreview(s);scheduleAim(s);}
 });
 ui.hint.setAttribute('role','status');
 footer.append(ui.hint,ui.dimensions,ui.position,s.zoom.controls);
 ui.error=node('p','cne-error');ui.error.id='cneError';ui.error.hidden=true;ui.error.setAttribute('role','alert');
 dialog.append(header,controls,ui.error,ui.viewport,footer);
}
function update(s){
 if(current!==s)return;const ui=s.ui,enabled=ready(s);dialog.dataset.state=s.saving?'saving':s.importing?'importing':s.loading?'loading':s.engine?'ready':'error';dialog.setAttribute('aria-busy',String(s.loading||s.importing||s.saving));
 for(const b of dialog.querySelectorAll('button,input,select,textarea'))b.disabled=!enabled;
 s.zoom.refresh();
 ui.cancel.disabled=s.saving;ui.save.disabled=!enabled||!changed(s)||!!s.gesture;ui.undo.disabled=!enabled||!s.engine.canUndo;ui.redo.disabled=!enabled||!s.engine.canRedo;ui.reset.disabled=!enabled||s.engine.isOriginal;
 for(const b of dialog.querySelectorAll('[data-cne-tool]'))b.setAttribute('aria-pressed',String(b.dataset.cneTool===s.tool));
 const marker=s.tool==='highlight',brush=brushes.includes(s.tool);
 ui.stage.classList.toggle('cne-inking',brush);
 ui.position.hidden=!brush;
 ui.confirm.textContent=s.inkStart?.confirmed?'다시 조정':'위치 확정';
 ui.confirm.disabled=ui.discard.disabled=!enabled||!s.inkStart||!!s.gesture;
 ui.pointer.classList.toggle('cne-fixed',!!s.inkStart?.confirmed);
 ui.options.hidden=!brush&&s.tool!=='text'&&s.tool!=='mask';
 ui.options.classList.toggle('cne-marker-options',marker);
 ui.palette.hidden=ui.markerLockWrap.hidden=!marker;
 if(marker)dialog.style.setProperty('--cne-marker',ui.color.value);
 if(marker)for(const b of ui.palette.children)b.setAttribute('aria-pressed',String(b.dataset.color===ui.color.value));
 ui.widthWrap.hidden=!brush;ui.lockWrap.hidden=s.tool!=='line';ui.textSizeWrap.hidden=s.tool!=='text';ui.maskHint.hidden=s.tool!=='mask';
 ui.color.setAttribute('aria-label',marker?'형광펜 직접 색상 선택':s.tool==='mask'?'가리기 색상 (완전 불투명)':'선과 글자 색상');
 ui.cropPanel.hidden=s.tool!=='crop';ui.cropLayer.hidden=s.tool!=='crop'||!enabled;
 ui.viewport.classList.toggle('cne-cropping',s.tool==='crop');
 if(!ui.cropLayer.hidden)renderCrop(s);
 ui.cropApply.disabled=!enabled||!s.crop||!!s.gesture;
 ui.textPanel.hidden=s.tool!=='text';ui.textApply.disabled=!enabled||!s.textAnchor||!ui.text.value.trim();
 ui.overlay.style.cursor=s.tool==='pan'||s.tool==='crop'?'grab':s.tool==='select'?'default':s.tool==='text'?'text':brush&&!s.inkStart?'none':'crosshair';ui.selectionPanel.hidden=s.tool!=='select';syncObjects(s);ui.deleteObject.disabled=!enabled||!s.selectedId;selection(s);
 if(enabled){
  const hints={pan:'두 손가락으로 확대·축소하고, 끌어서 이동하세요.',select:'사진·글자·선을 선택해 옮기거나 크기를 바꿀 수 있어요.',crop:s.crop?'안쪽을 끌어 위치를 옮길 수 있어요.':'모서리나 변을 끌어 범위를 조절하세요.',text:'사진에서 위치를 선택하고 글자를 입력하세요.',mask:'드래그한 사각형을 완전히 가립니다. 실행 취소할 수 있어요.'};
  ui.hint.textContent=!brush?hints[s.tool]:!s.inkStart?'사진을 눌러 시작점을 정하세요.':!s.inkStart.confirmed?'시작점을 끌어 조정한 뒤 확정하세요.':
   isHorizontal(s)?'끝점을 누르거나 가로로 그으세요.':s.tool==='line'?'밑줄의 끝점을 누르세요.':'확정한 위치에서부터 드래그하세요.';
  ui.dimensions.textContent=s.engine.width+' × '+s.engine.height+(s.engine.scaled?' · 편집 크기 조정됨':'');scheduleAim(s);}else{if(s.importing)ui.hint.textContent='사진을 추가하는 중…';hideAim(s,true);}
}
function selectOptions(select,values,selected){select.replaceChildren();for(const [value,label]of values){const opt=node('option','',label);opt.value=String(value);select.append(opt);}select.value=String(selected);}
function configureWidth(s){
 const marker=s.tool==='highlight',width=s.engine.width;
 const widths=marker?[48,27,18,12].map((divisor,i)=>Math.max([4,7,10,14][i],Math.round(width/divisor)))
  :[500,250,125,70].map((divisor,i)=>Math.max([1,2,3,5][i],Math.round(width/divisor)));
 selectOptions(s.ui.width,widths.map((v,i)=>[v,['얇게','보통','굵게','아주 굵게'][i]]),widths[marker?s.markerSize:s.inkSize]);
}
function configureSizes(s){
 const width=s.engine.width;configureWidth(s);
 const sizes=[Math.max(8,Math.round(width/35)),Math.max(12,Math.round(width/22)),Math.max(16,Math.round(width/14)),Math.max(20,Math.round(width/10))];selectOptions(s.ui.textSize,sizes.map((v,i)=>[v,['작게','보통','크게','아주 크게'][i]]),sizes[1]);}
function sizeStage(s){
 if(current!==s||!s.engine||!s.ui.viewport.clientWidth)return;const ui=s.ui,v=ui.viewport,style=getComputedStyle(v),padX=parseFloat(style.paddingLeft)+parseFloat(style.paddingRight),padY=parseFloat(style.paddingTop)+parseFloat(style.paddingBottom);const availableWidth=Math.max(1,v.clientWidth-padX-2),availableHeight=Math.max(1,v.clientHeight-padY-2);
 s.scale=Math.min(availableWidth/s.engine.width,availableHeight/s.engine.height)*s.zoom.value;
 const w=s.engine.width*s.scale,h=s.engine.height*s.scale;
 ui.stage.style.width=w+'px';ui.stage.style.height=h+'px';
 ui.plane.style.width=Math.max(w,availableWidth)+'px';ui.plane.style.height=Math.max(h,availableHeight)+'px';
}
function layout(s){
 sizeStage(s);preview(s);update(s);
}
function clearGesture(s){const gesture=s.gesture,id=gesture?.id;s.gesture=null;if(gesture?.type==='object'&&s.engine){try{s.engine.previewObject(gesture.objectId,null);s.engine.render(s.ui.canvas);}catch(e){}}try{if(id!==undefined&&s.ui.overlay.hasPointerCapture(id))s.ui.overlay.releasePointerCapture(id);}catch(e){}}
function cancelGesture(s){
 // A second finger, a system interruption or a lost pointer cancels only
 // the current drag. Restore the last settled start, even mid-adjustment.
 if(s.gesture?.type==='position')s.inkStart=s.gesture.previous;
 clearGesture(s);hideAim(s,true);preview(s);update(s);
}
function clearDraft(s){clearGesture(s);s.crop=null;s.textAnchor=null;s.inkStart=null;hideAim(s,true);}
function draw(s){if(current!==s||!s.engine)return;s.engine.render(s.ui.canvas);s.ui.overlay.width=s.engine.width;s.ui.overlay.height=s.engine.height;layout(s);}
function textDraft(s){const size=Number(s.ui.textSize.value)||24,lines=s.ui.text.value.replace(/\r\n?/g,'\n').split('\n'),ctx=s.ui.overlay.getContext('2d');ctx.font=size+'px sans-serif';const width=Math.max(0,...lines.map(line=>ctx.measureText(line).width)),height=lines.length*size*1.3;const anchor=s.textAnchor||{x:0,y:0};return {size,lines,text:lines.join('\n'),x:clamp(anchor.x,0,Math.max(0,s.engine.width-width)),y:clamp(anchor.y,0,Math.max(0,s.engine.height-height)),width,height};}
function preview(s){
 if(s.previewFrame){cancelAnimationFrame(s.previewFrame);s.previewFrame=0;}
 if(current!==s||!s.engine)return;const canvas=s.ui.overlay,ctx=canvas.getContext('2d');ctx.clearRect(0,0,canvas.width,canvas.height);const g=s.gesture,pixel=1/Math.max(.001,s.scale||1);
 if(g?.type==='object'){try{s.engine.previewObject(g.objectId,g.draft);s.engine.render(s.ui.canvas);selection(s);}catch(err){error(s,friendly(err));}return;}

 if(g&&brushes.includes(g.type)){
  const path=strokePath(g);
  ctx.save();ctx.strokeStyle=ctx.fillStyle=g.color;ctx.lineWidth=g.width;ctx.lineCap=ctx.lineJoin='round';
  ctx.beginPath();
  if(path.length===1){
   ctx.arc(g.start.x,g.start.y,g.width/2,0,Math.PI*2);ctx.fill();
  }else{
   ctx.moveTo(g.start.x,g.start.y);
   for(let i=1;i<path.length;i++)ctx.lineTo(path[i].x,path[i].y);
   ctx.stroke();
  }
  ctx.restore();
 }
 if(g?.type==='mask'){const rect=maskRect(s,g.start,g.last);ctx.fillStyle=g.color;ctx.fillRect(rect.x,rect.y,rect.width,rect.height);}
 if(s.tool==='text'&&s.textAnchor){const draft=textDraft(s);ctx.font=draft.size+'px sans-serif';ctx.textBaseline='top';ctx.fillStyle=s.ui.color.value;draft.lines.forEach((line,i)=>ctx.fillText(line,draft.x,draft.y+i*draft.size*1.3));ctx.strokeStyle='rgba(255,255,255,.9)';ctx.lineWidth=1.5*pixel;ctx.beginPath();ctx.moveTo(draft.x-5*pixel,draft.y);ctx.lineTo(draft.x+5*pixel,draft.y);ctx.moveTo(draft.x,draft.y-5*pixel);ctx.lineTo(draft.x,draft.y+5*pixel);ctx.stroke();s.ui.textHint.textContent='사진을 다시 누르면 글자 위치가 바뀝니다.';}
}
function schedulePreview(s){if(!s.previewFrame)s.previewFrame=requestAnimationFrame(()=>{s.previewFrame=0;preview(s);});}
function hideAim(s,clear=false){
 s.ui.pointer.hidden=s.ui.guide.hidden=true;
 s.ui.loupe?.remove();
 if(clear){s.pointer=null;if(s.aimFrame)cancelAnimationFrame(s.aimFrame);s.aimFrame=0;}
}
function trackPointer(s,e,contact=false){s.pointer={clientX:e.clientX,clientY:e.clientY,type:e.pointerType||'mouse',contact};}
function scheduleAim(s){
 if(s.aimFrame||(!s.pointer&&!s.inkStart))return;
 s.aimFrame=requestAnimationFrame(()=>{
  s.aimFrame=0;
  // A hover frame may already be queued when drawing starts.
  if(s.previewFrame)preview(s);
  aim(s);
 });
}

// 확대창은 사진과 임시 획만 읽는다. 가이드와 조준점은 저장되는 캔버스에 그리지 않는다.
function showLoupe(s,p,x,y){
 const ui=s.ui,view=ui.viewport;
 const w=Math.min(142,Math.floor(view.clientWidth*.45)),h=Math.min(80,Math.floor(view.clientHeight*.48));
 if(w<60||h<36){ui.loupe?.remove();return;}
 const lens=ui.loupe??=node('canvas','cne-loupe');
 if(!lens.isConnected){lens.id='cneLoupe';lens.setAttribute('aria-hidden','true');view.append(lens);}
 const dpr=Math.min(3,window.devicePixelRatio||1);
 if(lens.width!==Math.round(w*dpr)||lens.height!==Math.round(h*dpr)){
  lens.width=Math.round(w*dpr);lens.height=Math.round(h*dpr);
  lens.style.width=w+'px';lens.style.height=h+'px';
 }
 // 펜 끝 위를 우선하고 공간이 좁으면 아래나 옆으로 옮긴다.
 const gap=40,edge=8;
 let left=clamp(x-w/2,edge,view.clientWidth-w-edge),top=y-gap-h;
 if(top<edge){
  top=y+gap;
  if(top+h+edge>view.clientHeight){
   left=x<view.clientWidth/2?view.clientWidth-w-edge:edge;
   top=clamp(y-h/2,edge,view.clientHeight-h-edge);
  }
 }
 lens.style.left=(view.scrollLeft+left)+'px';lens.style.top=(view.scrollTop+top)+'px';
 const ctx=lens.getContext('2d'),zoom=Math.max(s.scale,Math.min(s.scale*2.4,h*.68/brushWidth(s))),sw=w/zoom,sh=h/zoom;
 ctx.setTransform(lens.width/w,0,0,lens.height/h,0,0);
 ctx.fillStyle='#fff';ctx.fillRect(0,0,w,h);
 for(const layer of [ui.canvas,ui.overlay]){
  ctx.drawImage(layer,p.x-sw/2,p.y-sh/2,sw,sh,0,0,w,h);
 }
 ctx.translate(w/2,h/2);
 const size=(s.gesture?.width||brushWidth(s))*zoom;
 if(!s.gesture&&!s.inkStart){
  ctx.fillStyle=ink(s);ctx.beginPath();ctx.arc(0,0,size/2,0,Math.PI*2);ctx.fill();
 }
 const radius=clamp(size/2,4,h/2-7);
 if(s.inkStart&&(!s.gesture||s.gesture.type==='position')){
  ctx.beginPath();ctx.arc(0,0,radius,0,Math.PI*2);
  ctx.strokeStyle='#fff';ctx.lineWidth=3;ctx.stroke();
  ctx.strokeStyle='#172134';ctx.lineWidth=1;ctx.stroke();
 }
 ctx.beginPath();
 for(const dir of [-1,1]){
  ctx.moveTo(dir*(radius+2),0);ctx.lineTo(dir*(radius+10),0);
  ctx.moveTo(0,dir*(radius+2));ctx.lineTo(0,dir*(radius+10));
 }
 ctx.strokeStyle='#ffffffeb';ctx.lineWidth=3;ctx.stroke();
 ctx.strokeStyle='#131826';ctx.lineWidth=1.4;ctx.stroke();
}
function aim(s){
 if(!ready(s)||s.tool==='pan'||s.tool==='crop'||(!s.pointer&&!s.inkStart)){hideAim(s);return;}
 const ui=s.ui,pointer=s.pointer,r=ui.overlay.getBoundingClientRect(),v=ui.viewport.getBoundingClientRect();
 const brush=brushes.includes(s.tool),g=s.gesture?.type==='position'?null:s.gesture;
 const horizontal=g?g.horizontal:isHorizontal(s);
 const p=brush&&g?g.last:s.inkStart?.point||point(s,pointer),x=p.x*s.scale,y=p.y*s.scale;
 const clientX=s.inkStart?r.left+x:pointer.clientX,clientY=s.inkStart?r.top+y:pointer.clientY;
 const outside=clientX<Math.max(r.left,v.left)-.1||clientX>Math.min(r.right,v.right)+.1
  ||clientY<Math.max(r.top,v.top)-.1||clientY>Math.min(r.bottom,v.bottom)+.1;
 if((outside&&!(brush&&g))||(!s.inkStart&&pointer.type==='touch'&&!pointer.contact)){hideAim(s);return;}
 const diameter=brush?Math.max(s.inkStart&&!g?14:1,(g?.width||brushWidth(s))*s.scale):14;
 const sample=brush&&!g&&!s.inkStart&&(horizontal||s.tool==='line');
 const width=sample?Math.max(diameter,Math.min(r.width*.18,46)):diameter;
 const tip=ui.pointer;
 tip.hidden=false;tip.dataset.tool=s.tool;
 tip.style.left=x+'px';tip.style.top=y+'px';tip.style.height=diameter+'px';tip.style.width=width+'px';
 tip.style.color=ui.color.value;
 if(brush&&!g&&!s.inkStart){
  tip.dataset.sample=sample?'line':'dot';
  tip.style.setProperty('--cne-ink',ink(s));
 }else delete tip.dataset.sample;
 ui.guide.hidden=!horizontal;
 if(horizontal){
  const anchor=g?g.start.x*s.scale:x,gap=width/2+4;
  ui.guide.style.top=y+'px';
  ui.guide.style.setProperty('--before',Math.max(0,Math.min(x,anchor)-gap)+'px');
  ui.guide.style.setProperty('--after',Math.max(0,r.width-Math.max(x,anchor)-gap)+'px');
 }
 if(brush&&(g||s.inkStart||pointer?.type==='pen')){
  showLoupe(s,p,r.left-v.left+x,r.top-v.top+y);
 }else ui.loupe?.remove();
}
function point(s,event){const r=s.ui.overlay.getBoundingClientRect();return {x:clamp((event.clientX-r.left)/Math.max(.001,r.width)*s.engine.width,0,s.engine.width),y:clamp((event.clientY-r.top)/Math.max(.001,r.height)*s.engine.height,0,s.engine.height)};}
function rectFrom(a,b){return {x:Math.min(a.x,b.x),y:Math.min(a.y,b.y),width:Math.abs(a.x-b.x),height:Math.abs(a.y-b.y)};}
function maskRect(s,a,b){const r=rectFrom(a,b),x=clamp(Math.floor(r.x),0,s.engine.width),y=clamp(Math.floor(r.y),0,s.engine.height),right=clamp(Math.ceil(r.x+r.width),0,s.engine.width),bottom=clamp(Math.ceil(r.y+r.height),0,s.engine.height);return {x,y,width:right-x,height:bottom-y};}
// Keep the proposed crop in image pixels. Only the frame and shade move until Apply.
function cropBounds(s){
 return s.crop||{x:0,y:0,width:s.engine.width,height:s.engine.height};
}
function renderCrop(s){
 const ui=s.ui,g=s.gesture,dragging=g?.type==='crop';
 const r=dragging?g.draft:cropBounds(s),{width,height}=s.engine;
 const style=ui.cropLayer.style;
 style.setProperty('--left',100*r.x/width+'%');
 style.setProperty('--top',100*r.y/height+'%');
 style.setProperty('--right',100*(r.x+r.width)/width+'%');
 style.setProperty('--bottom',100*(r.y+r.height)/height+'%');
 ui.cropFrame.classList.toggle('cne-adjusting',dragging);
 ui.cropFrame.classList.toggle('cne-movable',!!s.crop);
 ui.cropHint.textContent=r.width+' × '+r.height+' px';
}
function adjustCrop(s,b,handle,dx,dy,minSize=2){
 const {width,height}=s.engine;
 if(!handle)return {...b,x:clamp(b.x+dx,0,width-b.width),y:clamp(b.y+dy,0,height-b.height)};
 // Keep the opposite edge fixed, even when the finger crosses it.
 let {x,y}=b,right=x+b.width,bottom=y+b.height;
 // Keep a dragged frame easy to pick up again. Zoom or use arrow keys for finer crops.
 const minW=Math.min(b.width,minSize,Math.max(2,Math.floor(width/3)));
 const minH=Math.min(b.height,minSize,Math.max(2,Math.floor(height/3)));
 if(handle.includes('w'))x=clamp(x+dx,0,right-minW);
 if(handle.includes('e'))right=clamp(right+dx,x+minW,width);
 if(handle.includes('n'))y=clamp(y+dy,0,bottom-minH);
 if(handle.includes('s'))bottom=clamp(bottom+dy,y+minH,height);
 return {x,y,width:right-x,height:bottom-y};
}
function settleCrop(s,rect){
 s.crop=rect.width===s.engine.width&&rect.height===s.engine.height?null:rect;
 error(s,'');update(s);
}
function cropPointerDown(s,e){
 if(!ready(s)||s.tool!=='crop'||s.gesture||!e.isPrimary||e.button!==0)return;
 const handle=e.target.closest('[data-crop-handle]')?.dataset.cropHandle;
 if(!handle&&!s.crop)return;
 e.preventDefault();error(s,'');
 const bounds=cropBounds(s);
 s.gesture={id:e.pointerId,type:'crop',bounds,draft:bounds,handle,x:e.clientX,y:e.clientY,scale:s.scale};
 s.ui.overlay.setPointerCapture(e.pointerId);
 update(s);
}
function syncObjects(s){const objects=s.engine?.getObjects?.()||[];if(s.selectedId&&!objects.some(object=>object.id===s.selectedId))s.selectedId=null;const names={image:'사진',mask:'가리기',text:'글자',stroke:'펜',line:'밑줄',legacy:'이전 주석'};const options=[["",'요소 선택 ('+objects.length+')'],...objects.map((object,index)=>[object.id,(index+1)+'. '+(object.label||names[object.kind]||'편집 요소')])],key=JSON.stringify(options);if(s.objectOptions!==key){selectOptions(s.ui.objectSelect,options,s.selectedId||'');s.objectOptions=key;}s.ui.objectSelect.value=s.selectedId||'';if(!s.selectedId)s.ui.objectHint.textContent=s.engine?.legacyFlattened?'이전 편집은 사진에 합쳐져 있어요. 새 요소부터 개별 편집할 수 있어요.':'요소를 끌어 이동하고 모서리로 크기를 바꿔 보세요.';}
function selectedObject(s){return s.selectedId?s.engine?.getObject?.(s.selectedId):null;}
function selection(s){const object=selectedObject(s),bounds=s.gesture?.type==='object'?s.gesture.draft:object,visible=!!bounds&&s.tool==='select'&&ready(s);s.ui.selection.hidden=!visible;if(!visible)return;s.ui.selection.dataset.objectId=s.selectedId;s.ui.selection.style.left=bounds.x*s.scale+'px';s.ui.selection.style.top=bounds.y*s.scale+'px';s.ui.selection.style.width=bounds.width*s.scale+'px';s.ui.selection.style.height=bounds.height*s.scale+'px';s.ui.objectHint.textContent=object.kind==='mask'?'사각형을 끌어 이동 · 모서리로 자유롭게 크기 조절':'끌어 이동 · 모서리로 비율을 유지하며 크기 조절';}
function objectPointerDown(s,e,corner=null,body=false){if(!ready(s)||s.gesture||!e.isPrimary||e.button!==0)return;e.preventDefault();const p=point(s,e),id=body||corner?s.selectedId:s.engine.hitTest(p.x,p.y);s.selectedId=id||null;error(s,'');trackPointer(s,e,true);const object=selectedObject(s);if(!object){update(s);return;}const bounds={x:object.x,y:object.y,width:object.width,height:object.height};s.gesture={id:e.pointerId,type:'object',objectId:object.id,kind:object.kind,corner,start:p,bounds,draft:{...bounds}};s.ui.overlay.setPointerCapture(e.pointerId);update(s);preview(s);aim(s);}
function transformBounds(s,g,p){const b=g.bounds,dx=p.x-g.start.x,dy=p.y-g.start.y;if(Math.abs(dx)+Math.abs(dy)<1e-7)return {...b};if(!g.corner)return {...b,x:clamp(b.x+dx,Math.min(0,b.x),Math.max(b.x,s.engine.width-b.width)),y:clamp(b.y+dy,Math.min(0,b.y),Math.max(b.y,s.engine.height-b.height))};const west=g.corner.includes('w'),north=g.corner.includes('n'),ax=west?b.x+b.width:b.x,ay=north?b.y+b.height:b.y,maxW=west?ax:s.engine.width-ax,maxH=north?ay:s.engine.height-ay;let width=Math.max(2,b.width+(west?-dx:dx)),height=Math.max(2,b.height+(north?-dy:dy));if(g.kind==='mask'){width=clamp(width,2,Math.max(2,maxW));height=clamp(height,2,Math.max(2,maxH));}else{const dw=width/b.width-1,dh=height/b.height-1,factor=clamp(1+(Math.abs(dw)>=Math.abs(dh)?dw:dh),Math.max(2/b.width,2/b.height),Math.max(Math.max(2/b.width,2/b.height),Math.min(maxW/b.width,maxH/b.height)));width=b.width*factor;height=b.height*factor;}return {x:west?ax-width:ax,y:north?ay-height:ay,width,height};}
async function importImage(s,file){if(!ready(s)||!file)return;s.importing=true;const seq=++s.importSeq;clearGesture(s);hideAim(s,true);error(s,'');update(s);try{const id=await s.engine.addImage(file);if(current!==s||s.closed||seq!==s.importSeq)return;s.importing=false;s.selectedId=id;tool(s,'select');draw(s);error(s,'');window.playSound?.('add');}catch(err){if(current===s&&!s.closed&&seq===s.importSeq){s.importing=false;error(s,friendly(err));update(s);}}}
// One cue per successful command, whether issued by touch or keyboard.
// Drawing, masking and dragging stay silent even when repeated.
const editSounds={undo:'undo',redo:'redo',reset:'restore',deleteObject:'delete',rotate:'tap',crop:'format',text:'add'};
function mutate(s,method,arg){
 if(!ready(s))return false;
 try{
  const changed=s.engine[method](arg);
  if(!changed){update(s);return false;}
  clearDraft(s);
  if(['line','stroke','text','mask'].includes(method))s.selectedId=s.engine.lastObjectId||s.selectedId;
  error(s,'');draw(s);
  if(editSounds[method])window.playSound?.(editSounds[method]);
  return true;
 }catch(err){error(s,friendly(err));update(s);return false;}
}
function applyHistory(s,command){
 if(!ready(s))return;
 clearDraft(s);
 // A command with no history can still dismiss a pending crop or ink preview.
 if(!mutate(s,command))preview(s);
}
function tool(s,value){
 if(!ready(s))return;
 if(value==='crop'){
  if(s.tool==='crop')return;
  s.beforeCrop=s.tool;
  s.zoom.fit();
 }
 clearGesture(s);hideAim(s,true);s.crop=null;s.inkStart=null;if(value!=='text')s.textAnchor=null;
 const ui=s.ui;
 if(s.tool==='highlight'){s.markerColor=ui.color.value;s.markerSize=ui.width.selectedIndex;}
 else{
  if(s.tool==='mask')s.maskColor=ui.color.value;else s.inkColor=ui.color.value;
  s.inkSize=ui.width.selectedIndex;
 }
 const markerChanged=(s.tool==='highlight')!==(value==='highlight');
 s.tool=value;
 ui.color.value=value==='highlight'?s.markerColor:value==='mask'?s.maskColor:s.inkColor;
 if(markerChanged)configureWidth(s);
 error(s,'');update(s);layout(s);
}
function isHorizontal(s){
 return s.tool==='line'?s.ui.lineLock.checked:s.tool==='highlight'&&s.ui.markerLock.checked;
}
function ink(s){
 // Store transparency in the stroke color so older backups and the clean view still work.
 return s.ui.color.value+(s.tool==='highlight'?'66':'');
}
function brushWidth(s){
 return Math.min(Math.max(s.engine.width,s.engine.height)/2,Number(s.ui.width.value)||2);
}
function strokePath(g){
 return g.type==='line'||g.horizontal?[g.start,g.last]:g.points;
}
function moveTip(s,g,e){
 if(g.type==='crop'){
  // Measure displacement from the press, including the part of a grip outside the photo.
  g.draft=adjustCrop(s,g.bounds,g.handle,Math.round((e.clientX-g.x)/g.scale),Math.round((e.clientY-g.y)/g.scale),Math.max(2,Math.ceil(28/g.scale)));
  return;
 }
 const p=point(s,e);
 if(g.type==='position'){s.inkStart.point=p;return;}
 if(g.offset){
  p.x=clamp(p.x+g.offset.x,0,s.engine.width);
  p.y=clamp(p.y+g.offset.y,0,s.engine.height);
 }
 if(g.horizontal)p.y=g.start.y;
 g.last=p;
 if(g.type==='object')g.draft=transformBounds(s,g,p);
 if(g.type==='draw'||(g.type==='highlight'&&!g.horizontal)){
  const last=g.points[g.points.length-1];
  if(Math.hypot(p.x-last.x,p.y-last.y)>.1)g.points.push(p);
 }
}
function pointerDown(s,e){
 if(!ready(s)||s.gesture||!e.isPrimary||(e.button!==undefined&&e.button!==0))return;
 if(s.tool==='pan'||s.tool==='crop')return;
 if(s.tool==='select'){objectPointerDown(s,e);return;}
 e.preventDefault();const p=point(s,e);trackPointer(s,e,true);error(s,'');
 if(brushes.includes(s.tool)&&!s.inkStart?.confirmed){
  s.gesture={id:e.pointerId,type:'position',previous:s.inkStart};
  s.inkStart={point:p,confirmed:false};
 }else{
  const start=s.inkStart?.point||p;
  // A straight stroke targets the tapped end. Freehand strokes follow the
  // drag relative to the confirmed tip, without a jump on finger-down.
  const free=s.tool==='draw'||(s.tool==='highlight'&&!isHorizontal(s));
  s.gesture={id:e.pointerId,type:s.tool,start,last:start,points:[start],color:ink(s),width:brushWidth(s),horizontal:isHorizontal(s),
   offset:free?{x:start.x-p.x,y:start.y-p.y}:null};
  if(s.inkStart)moveTip(s,s.gesture,e);
 }
 s.ui.overlay.setPointerCapture(e.pointerId);update(s);preview(s);aim(s);
}
function pointerMove(s,e){
 if(!ready(s)||!e.isPrimary)return;
 const g=s.gesture;if(g&&g.id!==e.pointerId)return;
 if(s.tool==='crop'){
  if(g){e.preventDefault();moveTip(s,g,e);renderCrop(s);}
  return;
 }
 trackPointer(s,e,!!g||e.buttons>0);
 if(!g){scheduleAim(s);return;}
 e.preventDefault();
 moveTip(s,g,e);
 if(g.type!=='position')schedulePreview(s);
 scheduleAim(s);
}
function pointerUp(s,e){
 const g=s.gesture;
 if(g&&g.id!==e.pointerId)return;
 if(e.pointerType==='touch')hideAim(s,true);else{trackPointer(s,e,false);scheduleAim(s);}
 if(!g)return;
 if(!ready(s)){clearGesture(s);return;}
 e.preventDefault();moveTip(s,g,e);clearGesture(s);
 if(g.type==='position'){update(s);aim(s);return;}
 if(g.type==='text'){s.textAnchor=g.last;preview(s);update(s);s.ui.text.focus({preventScroll:true});return;}
 if(brushes.includes(g.type)){s.inkStart=null;hideAim(s,true);}
 if(g.type==='object'){try{if(s.engine.updateObject(g.objectId,g.draft)){error(s,'');draw(s);}else{preview(s);update(s);}}catch(err){error(s,friendly(err));draw(s);}return;}
 if(g.type==='crop'){settleCrop(s,g.draft);return;}
 if(g.type==='line'){mutate(s,'line',{x1:g.start.x,y1:g.start.y,x2:g.last.x,y2:g.last.y,color:g.color,width:g.width});}
 else if(g.type==='draw'||g.type==='highlight'){
  mutate(s,'stroke',{points:strokePath(g),color:g.color,width:g.width,highlight:g.type==='highlight'});
 }
 else if(g.type==='mask')mutate(s,'mask',{...maskRect(s,g.start,g.last),color:g.color});
 preview(s);update(s);
}
async function save(s){
 if(!ready(s)||!changed(s))return;if(s.gesture)return;
 if(s.crop){error(s,'자르기 적용 또는 선택 취소를 누른 뒤 저장해 주세요.');return;}
 if(s.textAnchor&&s.ui.text.value.trim()){error(s,'입력한 글자는 ‘글자 넣기’를 누른 뒤 저장해 주세요.');s.ui.text.focus({preventScroll:true});return;}
 s.saving=true;error(s,'');update(s);
 try{const original=s.engine.isOriginal,project=original?null:await s.engine.exportProject(),blob=original?null:await s.engine.toBlob(),cleanBlob=original?null:project?.cleanBlob instanceof Blob?project.cleanBlob:await s.engine.toBlob({annotations:false});if(current!==s||s.closed)return;const item=await s.onSave(blob,cleanBlob,project);if(item===false||item?.ok===false)throw Error(item?.error||'저장하지 못했어요. 다시 시도해 주세요.');finish(s,{saved:true,item},true);}
 catch(err){if(current!==s||s.closed)return;s.saving=false;error(s,friendly(err));update(s);}
}
function finish(s,result,restoreFocus){
 if(current!==s||s.closed)return false;if(s.saving&&!result.saved)return false;s.closed=true;current=null;s.importSeq++;if(s.previewFrame)cancelAnimationFrame(s.previewFrame);s.previewFrame=0;hideAim(s,true);clearGesture(s);s.abort.abort();s.zoom.destroy();s.resize?.disconnect();try{s.engine?.destroy();}catch(e){}s.engine=null;
 document.documentElement.style.overflow=s.previousOverflow;try{if(dialog.open)dialog.close();}catch(e){}dialog.replaceChildren();
 if(restoreFocus&&s.previousFocus?.isConnected){try{s.previousFocus.focus({preventScroll:true});}catch(e){}}
 if(restoreFocus&&!result.saved)window.playSound?.('esc');
 s.resolve(result);return true;
}
function close(){return current?finish(current,{saved:false},false):true;}
function listen(s,target,type,fn,extra={}){target.addEventListener(type,fn,{...extra,signal:s.abort.signal});}
function attach(s){
 const ui=s.ui;listen(s,dialog,'cancel',e=>{if(e.target!==dialog)return;e.preventDefault();finish(s,{saved:false},true);});listen(s,dialog,'close',()=>{if(current===s&&!dialog.open)finish(s,{saved:false},true);});
 listen(s,dialog,'click',e=>{const t=e.target.closest('[data-cne-tool]');if(t){
  const previous=s.tool;
  tool(s,t.dataset.cneTool);
  if(previous!==s.tool)window.playSound?.('select');
  return;
 }
 const b=e.target.closest('[data-cne-action]');if(!b||b.disabled)return;const a=b.dataset.cneAction;
 if(a==='cancel'){finish(s,{saved:false},true);return;}if(a==='save'){save(s);return;}if(!ready(s))return;
 if(a==='position-confirm'&&s.inkStart&&!s.gesture){
  s.inkStart.confirmed=!s.inkStart.confirmed;update(s);window.playSound?.(s.inkStart.confirmed?'toggle':'off');return;
 }
 if(a==='position-cancel'){clearDraft(s);preview(s);update(s);window.playSound?.('esc');return;}
 if(a==='swatch'){if(ui.color.value!==b.dataset.color)window.playSound?.('select');ui.color.value=b.dataset.color;update(s);return;}
 if(a==='add-image'){window.playSound?.('expand');ui.imageInput.click();return;}if(a==='delete-object'&&s.selectedId){clearDraft(s);mutate(s,'deleteObject',s.selectedId);return;}
 if(a==='rotate'){mutate(s,'rotate');return;}if(a==='undo'||a==='redo'){applyHistory(s,a);return;}if(a==='reset'){if(mutate(s,'reset')){ui.text.value='';configureSizes(s);update(s);}return;}
 if(a==='crop-apply'&&s.crop){
  if(mutate(s,'crop',s.crop)){s.zoom.fit();tool(s,s.beforeCrop);}
  return;
 }
 if(a==='crop-cancel'){tool(s,s.beforeCrop);window.playSound?.('esc');return;}
 if(a==='text-cancel'){s.textAnchor=null;ui.text.value='';preview(s);update(s);window.playSound?.('esc');return;}
 if(a==='text-apply'&&s.textAnchor&&ui.text.value.trim()){const draft=textDraft(s);if(draft.width>s.engine.width||draft.height>s.engine.height){error(s,'글자 크기를 줄이거나 줄바꿈해 이미지 안에 맞춰 주세요.');return;}if(mutate(s,'text',{x:draft.x,y:draft.y,text:draft.text,color:ui.color.value,size:draft.size})){ui.text.value='';s.textAnchor=null;preview(s);update(s);}return;}
 });
 function editorKey(e){
  e.stopPropagation();
  if(s.saving){if(e.key==='Escape')e.preventDefault();return;}
  if(e.isComposing||e.keyCode===229)return;
  if(s.tool==='crop'&&ready(s)){
   if(e.key==='Escape'){
    e.preventDefault();
    if(s.gesture)cancelGesture(s);else tool(s,s.beforeCrop);
    window.playSound?.('esc');return;
   }
   const handle=e.target.dataset?.cropHandle;
   if(handle&&!s.gesture&&['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(e.key)){
    e.preventDefault();
    const step=e.shiftKey?10:1;
    const dx=e.key==='ArrowLeft'?-step:e.key==='ArrowRight'?step:0;
    const dy=e.key==='ArrowUp'?-step:e.key==='ArrowDown'?step:0;
    settleCrop(s,adjustCrop(s,cropBounds(s),handle,dx,dy));return;
   }
  }
  if(e.key==='Escape'&&(s.gesture||s.inkStart)){
   e.preventDefault();clearDraft(s);hideAim(s,true);preview(s);update(s);window.playSound?.('esc');return;
  }
  const typing=e.target.matches?.('textarea,input:not([type=color],[type=checkbox])')||e.target.isContentEditable;
  if(!typing&&!e.target.matches?.('select,input')&&s.tool==='select'&&s.selectedId&&ready(s)&&(e.key==='Delete'||e.key==='Backspace')){
   e.preventDefault();clearDraft(s);mutate(s,'deleteObject',s.selectedId);return;
  }
  if(!(e.ctrlKey||e.metaKey))return;
  const key=e.key.toLowerCase();
  if(!typing&&!e.altKey){
   // Korean keyboards may report the physical key, its jamo, or both.
   const undo=e.code==='KeyZ'||key==='z'||key==='ㅋ';
   const redo=e.code==='KeyY'||key==='y'||key==='ㅛ';
   if(undo||redo){
    e.preventDefault();
    applyHistory(s,redo||e.shiftKey?'redo':'undo');return;
   }
  }
  if(key==='s'){e.preventDefault();save(s);}
 }
 listen(s,dialog,'keydown',editorKey);
 // Disabling the last-used toolbar action (e.g. the only Undo) can
 // return focus to the body. Keep shortcuts in the open editor.
 listen(s,document,'keydown',e=>{
  if(dialog.open&&e.target===document.body)editorKey(e);
 },{capture:true});
 listen(s,ui.cropFrame,'pointerdown',e=>cropPointerDown(s,e));
 listen(s,ui.selection,'pointerdown',e=>{const handle=e.target.closest('[data-cne-handle]'),body=e.target.closest('[data-cne-action="move-object"]');if(handle||body)objectPointerDown(s,e,handle?.dataset.cneHandle||null,!!body);});
 listen(s,ui.objectSelect,'change',()=>{if(!ready(s))return;clearDraft(s);s.selectedId=ui.objectSelect.value||null;window.playSound?.('select');error(s,'');preview(s);update(s);});listen(s,ui.imageInput,'change',()=>{const file=ui.imageInput.files?.[0];ui.imageInput.value='';importImage(s,file);});
 listen(s,ui.overlay,'pointerdown',e=>pointerDown(s,e));listen(s,ui.overlay,'pointerenter',e=>pointerMove(s,e));listen(s,ui.overlay,'pointermove',e=>pointerMove(s,e));listen(s,ui.overlay,'pointerup',e=>pointerUp(s,e));listen(s,ui.overlay,'pointerleave',()=>{if(!s.inkStart)hideAim(s,true);});
 listen(s,ui.overlay,'pointercancel',()=>cancelGesture(s));
 listen(s,ui.overlay,'lostpointercapture',e=>{if(s.gesture?.id===e.pointerId)cancelGesture(s);});
 for(const input of[ui.color,ui.width,ui.lineLock,ui.markerLock,ui.textSize,ui.text])listen(s,input,'input',()=>{preview(s);update(s);});
 for(const input of[ui.color,ui.width,ui.textSize])listen(s,input,'change',()=>window.playSound?.('format'));
 for(const input of[ui.lineLock,ui.markerLock])listen(s,input,'change',()=>window.playSound?.(input.checked?'toggle':'off'));
 listen(s,ui.viewport,'scroll',()=>scheduleAim(s),{passive:true});listen(s,window,'blur',()=>cancelGesture(s));
 listen(s,window,'resize',()=>layout(s));if(typeof ResizeObserver!=='undefined'){s.resize=new ResizeObserver(()=>layout(s));s.resize.observe(ui.viewport);}
}
function open(options={}){
 try{mount();}catch(err){return Promise.resolve({saved:false,error:friendly(err)});}
 if(current){dialog.focus();return Promise.resolve({saved:false});}
 return new Promise(resolve=>{
  const s=current={id:++serial,item:options.item||{},onSave:options.onSave,engine:null,loading:true,importing:false,importSeq:0,saving:false,closed:false,tool:'pan',scale:1,inkStart:null,crop:null,textAnchor:null,gesture:null,selectedId:null,objectOptions:null,previewFrame:0,aimFrame:0,pointer:null,inkColor:'#e53935',maskColor:'#111111',markerColor:highlighterColors[0][1],inkSize:0,markerSize:0,abort:new AbortController(),resize:null,resolve,previousFocus:document.activeElement,previousOverflow:document.documentElement.style.overflow};
  createUI(s);attach(s);update(s);document.documentElement.style.overflow='hidden';dialog.showModal();s.ui.cancel.focus();
  (async()=>{try{if(!(options.blob instanceof Blob)||!options.blob.size)throw Error('편집할 이미지를 읽지 못했어요.');if(typeof s.onSave!=='function')throw Error('저장 기능을 연결하지 못했어요. 새로고침한 뒤 다시 시도해 주세요.');if(!window.CaptureImage?.create)throw Error('사진 편집 도구를 불러오지 못했어요. 새로고침한 뒤 다시 시도해 주세요.');const config={rotation:s.item.rotation||0};if(s.item.editedFileId&&options.originalBlob instanceof Blob)config.originalBlob=options.originalBlob;if(options.cleanBlob instanceof Blob)config.cleanBlob=options.cleanBlob;if(options.project){config.project=options.project.document;config.baseBlob=options.project.baseBlob;config.assets=options.project.assets;}const engine=await window.CaptureImage.create(options.blob,config);if(current!==s||s.closed){engine.destroy();return;}s.engine=engine;s.ui.overlay.lang=engine.language||document.documentElement.lang||'ko';s.loading=false;configureSizes(s);draw(s);update(s);s.ui.viewport.focus({preventScroll:true});window.playSound?.('memo');}catch(err){if(current!==s||s.closed)return;s.loading=false;error(s,friendly(err));update(s);}})();
 });
}
window.CaptureEditor={open,close,hasOpenDialog};
})();
