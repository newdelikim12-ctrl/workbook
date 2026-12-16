/* Local photo editor. The image draft is written only by the explicit Save action. */
(function(){
'use strict';
let dialog=null,current=null,serial=0;
const clamp=(n,min,max)=>Math.max(min,Math.min(max,n));
const node=(tag,cls,text)=>{const el=document.createElement(tag);if(cls)el.className=cls;if(text!==undefined)el.textContent=text;return el;};
function button(text,action,cls='cne-button'){const b=node('button',cls,text);b.type='button';b.dataset.cneAction=action;return b;}
function hasOpenDialog(){return !!dialog?.open;}
function friendly(err){if(/quota/i.test(err?.name||'')||/quota/i.test(err?.message||''))return '저장 공간이 부족해요. 편집 내용은 그대로 있으니 자료를 백업·정리한 뒤 다시 저장해 주세요.';return /[가-힣]/.test(err?.message||'')?err.message:'처리하지 못했어요. 편집 내용은 유지되니 다시 시도해 주세요.';}
function error(s,text){if(current!==s)return;s.ui.error.textContent=text||'';s.ui.error.hidden=!text;}
function ready(s){return current===s&&!s.closed&&!!s.engine&&!s.loading&&!s.importing&&!s.saving;}
function changed(s){return !!s.engine?.canUndo;}
function mount(){
 if(dialog)return;const root=document.getElementById('captureView');if(!root)throw Error('사진 편집 화면을 열지 못했어요.');
 dialog=node('dialog','cne-dialog');dialog.id='cneDialog';dialog.setAttribute('aria-labelledby','cneTitle');root.append(dialog);
}
function createUI(s){
 dialog.replaceChildren();const ui=s.ui={};
 const header=node('header','cne-header');const heading=node('div','cne-heading');const title=node('h3','cne-title',s.item.title||s.item.fileName||'사진 편집');title.id='cneTitle';heading.append(node('span','cne-eyebrow','사진 편집'),title);
 const mainActions=node('div','cne-main-actions');ui.cancel=button('취소','cancel','cne-button cne-quiet');ui.save=button('저장','save','cne-button cne-primary');mainActions.append(ui.cancel,ui.save);header.append(heading,mainActions);
 const controls=node('div','cne-controls');const tools=node('div','cne-tools');tools.setAttribute('role','group');tools.setAttribute('aria-label','사진 편집 도구');
 for(const [value,label,symbol]of [['pan','이동','✥'],['select','선택','↖'],['crop','자르기','⌗'],['line','밑줄','—'],['draw','펜','〰'],['text','글자','T'],['mask','가리기','▰']]){const b=node('button','cne-tool');b.type='button';b.dataset.cneTool=value;b.setAttribute('aria-pressed',String(value==='pan'));b.append(node('span','cne-tool-icon',symbol),node('span','',label));tools.append(b);}
 const addImage=button('','add-image','cne-tool');addImage.append(node('span','cne-tool-icon','▧'),node('span','','사진 넣기'));tools.append(addImage);ui.imageInput=node('input');ui.imageInput.type='file';ui.imageInput.accept='image/*';ui.imageInput.id='cneImageInput';ui.imageInput.hidden=true;
 const history=node('div','cne-history');ui.undo=button('↶ 취소','undo','cne-button cne-compact');ui.undo.title='이전 편집 취소 (Ctrl/⌘+Z)';ui.redo=button('↷ 다시','redo','cne-button cne-compact');ui.redo.title='편집 다시 실행';ui.rotate=button('↻ 회전','rotate','cne-button cne-compact');ui.reset=button('원본으로','reset','cne-button cne-compact');ui.reset.title='처음 등록한 원본으로 되돌리기 (실행 취소 가능)';history.append(ui.undo,ui.redo,ui.rotate,ui.reset);
 ui.options=node('div','cne-options');ui.colorWrap=node('label','cne-option');ui.colorWrap.append(node('span','','색상'));ui.color=node('input');ui.color.id='cneColor';ui.color.type='color';ui.color.value='#e53935';ui.color.setAttribute('aria-label','선과 글자 색상');ui.colorWrap.append(ui.color);
 ui.widthWrap=node('label','cne-option');ui.widthWrap.append(node('span','','굵기'));ui.width=node('select');ui.width.id='cneWidth';ui.width.setAttribute('aria-label','선 굵기');ui.widthWrap.append(ui.width);
 ui.lockWrap=node('label','cne-lock');ui.lineLock=node('input');ui.lineLock.type='checkbox';ui.lineLock.id='cneLineLock';ui.lineLock.checked=true;ui.lockWrap.append(ui.lineLock,node('span','','수평 밑줄'));
 ui.textSizeWrap=node('label','cne-option');ui.textSizeWrap.append(node('span','','글자 크기'));ui.textSize=node('select');ui.textSize.id='cneTextSize';ui.textSize.setAttribute('aria-label','글자 크기');ui.textSizeWrap.append(ui.textSize);ui.maskHint=node('span','cne-mask-hint','100% 불투명');ui.options.append(ui.colorWrap,ui.widthWrap,ui.lockWrap,ui.textSizeWrap,ui.maskHint);
 ui.cropPanel=node('div','cne-crop-panel');ui.cropHint=node('span','cne-panel-hint','사진 위에서 남길 영역을 드래그하세요.');ui.cropApply=button('자르기 적용','crop-apply','cne-button cne-primary cne-compact');ui.cropCancel=button('선택 취소','crop-cancel','cne-button cne-compact');ui.cropPanel.append(ui.cropHint,ui.cropApply,ui.cropCancel);
 ui.textPanel=node('div','cne-text-panel');ui.text=node('textarea');ui.text.id='cneText';ui.text.rows=2;ui.text.placeholder='사진에 넣을 글자 (Enter로 줄바꿈)';ui.text.setAttribute('aria-label','사진에 넣을 글자');ui.text.enterKeyHint='enter';const textActions=node('div','cne-text-actions');ui.textHint=node('span','cne-panel-hint','사진에서 글자를 넣을 위치를 눌러 주세요.');ui.textApply=button('글자 넣기','text-apply','cne-button cne-primary cne-compact');ui.textCancel=button('입력 취소','text-cancel','cne-button cne-compact');textActions.append(ui.textHint,ui.textApply,ui.textCancel);ui.textPanel.append(ui.text,textActions);
 ui.selectionPanel=node('div','cne-selection-panel');ui.objectSelect=node('select');ui.objectSelect.id='cneObjectSelect';ui.objectSelect.setAttribute('aria-label','편집 요소 선택');ui.deleteObject=button('요소 삭제','delete-object','cne-button cne-compact');ui.objectHint=node('span','cne-panel-hint','요소를 끌어 이동하고 모서리로 크기를 바꿔 보세요.');ui.selectionPanel.append(ui.objectSelect,ui.deleteObject,ui.objectHint);
 controls.append(tools,history,ui.options,ui.cropPanel,ui.textPanel,ui.selectionPanel,ui.imageInput);
 ui.viewport=node('div','cne-viewport');ui.viewport.id='cneViewport';ui.viewport.tabIndex=0;ui.viewport.setAttribute('aria-label','사진 편집 영역');ui.plane=node('div','cne-plane');ui.stage=node('div','cne-stage');ui.canvas=node('canvas','cne-canvas');ui.canvas.id='cneCanvas';ui.canvas.setAttribute('aria-label','편집 중인 사진');ui.overlay=node('canvas','cne-overlay');ui.overlay.id='cneOverlay';ui.overlay.setAttribute('aria-label','사진 편집 입력 영역');ui.pointer=node('div','cne-pointer');ui.pointer.id='cnePointer';ui.pointer.hidden=true;ui.pointer.setAttribute('aria-hidden','true');ui.stage.append(ui.canvas,ui.overlay,ui.pointer);ui.plane.append(ui.stage);ui.viewport.append(ui.plane);
 ui.selection=node('div','cne-selection');ui.selection.id='cneSelection';ui.selection.hidden=true;const move=button('','move-object','cne-selection-body');move.setAttribute('aria-label','선택한 요소 이동');ui.selection.append(move);for(const [corner,label]of[['nw','왼쪽 위'],['ne','오른쪽 위'],['sw','왼쪽 아래'],['se','오른쪽 아래']]){const handle=node('button','cne-selection-handle');handle.type='button';handle.dataset.cneHandle=corner;handle.setAttribute('aria-label',label+' 모서리 크기 조절');ui.selection.append(handle);}ui.stage.append(ui.selection);
 const footer=node('footer','cne-footer');ui.hint=node('span','cne-hint','사진을 준비하는 중…');ui.dimensions=node('span','cne-dimensions');footer.append(ui.hint,ui.dimensions);ui.error=node('p','cne-error');ui.error.id='cneError';ui.error.hidden=true;ui.error.setAttribute('role','alert');
 dialog.append(header,controls,ui.error,ui.viewport,footer);
}
function update(s){
 if(current!==s)return;const ui=s.ui,enabled=ready(s);dialog.dataset.state=s.saving?'saving':s.importing?'importing':s.loading?'loading':s.engine?'ready':'error';dialog.setAttribute('aria-busy',String(s.loading||s.importing||s.saving));
 for(const b of dialog.querySelectorAll('button,input,select,textarea'))b.disabled=!enabled;
 ui.cancel.disabled=s.saving;ui.save.disabled=!enabled||!changed(s)||!!s.gesture;ui.undo.disabled=!enabled||!s.engine.canUndo;ui.redo.disabled=!enabled||!s.engine.canRedo;ui.reset.disabled=!enabled||s.engine.isOriginal;
 for(const b of dialog.querySelectorAll('[data-cne-tool]'))b.setAttribute('aria-pressed',String(b.dataset.cneTool===s.tool));
 ui.options.hidden=!['line','draw','text','mask'].includes(s.tool);ui.widthWrap.hidden=!['line','draw'].includes(s.tool);ui.lockWrap.hidden=s.tool!=='line';ui.textSizeWrap.hidden=s.tool!=='text';ui.maskHint.hidden=s.tool!=='mask';ui.color.setAttribute('aria-label',s.tool==='mask'?'가리기 색상 (완전 불투명)':'선과 글자 색상');ui.cropPanel.hidden=s.tool!=='crop';ui.textPanel.hidden=s.tool!=='text';ui.cropApply.disabled=!enabled||!s.crop;ui.cropCancel.disabled=!enabled||!s.crop;ui.textApply.disabled=!enabled||!s.textAnchor||!ui.text.value.trim();
 ui.overlay.style.touchAction=s.tool==='pan'?'pan-x pan-y':'none';ui.overlay.style.cursor=s.tool==='pan'?(s.gesture?'grabbing':'grab'):s.tool==='select'?'default':s.tool==='text'?'text':'crosshair';ui.selectionPanel.hidden=s.tool!=='select';syncObjects(s);ui.deleteObject.disabled=!enabled||!s.selectedId;selection(s);
 if(enabled){const hints={pan:'사진이 편집 영역에 맞춰 표시됩니다. 원본은 별도로 유지됩니다.',select:'사진·글자·선을 선택해 옮기거나 크기를 바꿀 수 있어요.',crop:'남길 영역을 선택한 뒤 자르기 적용을 누르세요.',line:ui.lineLock.checked?'수평으로 그어 밑줄을 넣으세요.':'시작점에서 끝점까지 곧은 선을 그으세요.',draw:'펜 위치를 확인하고 그리세요.',text:'사진에서 위치를 선택하고 글자를 입력하세요.',mask:'드래그한 사각형을 완전히 가립니다. 실행 취소할 수 있어요.'};ui.hint.textContent=hints[s.tool];ui.dimensions.textContent=s.engine.width+' × '+s.engine.height+(s.engine.scaled?' · 편집 크기 조정됨':'');scheduleAim(s);}else{if(s.importing)ui.hint.textContent='사진을 추가하는 중…';hideAim(s,true);}
}
function selectOptions(select,values,selected){select.replaceChildren();for(const [value,label]of values){const opt=node('option','',label);opt.value=String(value);select.append(opt);}select.value=String(selected);}
function configureSizes(s){const width=s.engine.width;const line=[Math.max(1,Math.round(width/500)),Math.max(2,Math.round(width/250)),Math.max(3,Math.round(width/125)),Math.max(5,Math.round(width/70))];selectOptions(s.ui.width,line.map((v,i)=>[v,['얇게','보통','굵게','아주 굵게'][i]]),line[1]);const sizes=[Math.max(8,Math.round(width/35)),Math.max(12,Math.round(width/22)),Math.max(16,Math.round(width/14)),Math.max(20,Math.round(width/10))];selectOptions(s.ui.textSize,sizes.map((v,i)=>[v,['작게','보통','크게','아주 크게'][i]]),sizes[1]);}
function layout(s){
 if(current!==s||!s.engine||!s.ui.viewport.clientWidth)return;const ui=s.ui,v=ui.viewport,style=getComputedStyle(v),padX=parseFloat(style.paddingLeft)+parseFloat(style.paddingRight),padY=parseFloat(style.paddingTop)+parseFloat(style.paddingBottom);const availableWidth=Math.max(1,v.clientWidth-padX-2),availableHeight=Math.max(1,v.clientHeight-padY-2);
 s.scale=Math.min(availableWidth/s.engine.width,availableHeight/s.engine.height);
 ui.stage.style.width=s.engine.width*s.scale+'px';ui.stage.style.height=s.engine.height*s.scale+'px';ui.plane.style.width=availableWidth+'px';ui.plane.style.height=availableHeight+'px';
 preview(s);update(s);
}
function clearGesture(s){const gesture=s.gesture,id=gesture?.id;s.gesture=null;if(gesture?.type==='object'&&s.engine){try{s.engine.previewObject(gesture.objectId,null);s.engine.render(s.ui.canvas);}catch(e){}}try{if(id!==undefined&&s.ui.overlay.hasPointerCapture(id))s.ui.overlay.releasePointerCapture(id);}catch(e){}}
function clearDraft(s){clearGesture(s);s.crop=null;s.textAnchor=null;}
function draw(s){if(current!==s||!s.engine)return;s.engine.render(s.ui.canvas);s.ui.overlay.width=s.engine.width;s.ui.overlay.height=s.engine.height;layout(s);}
function textDraft(s){const size=Number(s.ui.textSize.value)||24,lines=s.ui.text.value.replace(/\r\n?/g,'\n').split('\n'),ctx=s.ui.overlay.getContext('2d');ctx.font=size+'px sans-serif';const width=Math.max(0,...lines.map(line=>ctx.measureText(line).width)),height=lines.length*size*1.3;const anchor=s.textAnchor||{x:0,y:0};return {size,lines,text:lines.join('\n'),x:clamp(anchor.x,0,Math.max(0,s.engine.width-width)),y:clamp(anchor.y,0,Math.max(0,s.engine.height-height)),width,height};}
function preview(s){
 if(s.previewFrame){cancelAnimationFrame(s.previewFrame);s.previewFrame=0;}
 if(current!==s||!s.engine)return;const canvas=s.ui.overlay,ctx=canvas.getContext('2d');ctx.clearRect(0,0,canvas.width,canvas.height);const g=s.gesture,pixel=1/Math.max(.001,s.scale||1);
 if(g?.type==='object'){try{s.engine.previewObject(g.objectId,g.draft);s.engine.render(s.ui.canvas);selection(s);}catch(err){error(s,friendly(err));}return;}
 if(s.tool==='crop'&&(s.crop||g?.type==='crop')){const rect=g?.type==='crop'?rectFrom(g.start,g.last):s.crop;ctx.fillStyle='rgba(0,0,0,.45)';ctx.fillRect(0,0,canvas.width,canvas.height);ctx.clearRect(rect.x,rect.y,rect.width,rect.height);ctx.strokeStyle='#ffffff';ctx.lineWidth=2*pixel;ctx.setLineDash([7*pixel,4*pixel]);ctx.strokeRect(rect.x,rect.y,rect.width,rect.height);ctx.setLineDash([]);ctx.fillStyle='#ffffff';for(const [x,y]of[[rect.x,rect.y],[rect.x+rect.width,rect.y],[rect.x,rect.y+rect.height],[rect.x+rect.width,rect.y+rect.height]])ctx.fillRect(x-3*pixel,y-3*pixel,6*pixel,6*pixel);s.ui.cropHint.textContent=Math.round(rect.width)+' × '+Math.round(rect.height)+' · 영역을 다시 드래그해 바꿀 수 있어요.';}
 if(g?.type==='line'){ctx.strokeStyle=g.color;ctx.lineWidth=g.width;ctx.lineCap='round';ctx.beginPath();ctx.moveTo(g.start.x,g.start.y);ctx.lineTo(g.last.x,g.horizontal?g.start.y:g.last.y);ctx.stroke();}
 if(g?.type==='draw'){ctx.strokeStyle=g.color;ctx.lineWidth=g.width;ctx.lineCap='round';ctx.lineJoin='round';ctx.beginPath();g.points.forEach((point,i)=>i?ctx.lineTo(point.x,point.y):ctx.moveTo(point.x,point.y));ctx.stroke();}
 if(g?.type==='mask'){const rect=maskRect(s,g.start,g.last);ctx.fillStyle=g.color;ctx.fillRect(rect.x,rect.y,rect.width,rect.height);}
 if(s.tool==='text'&&s.textAnchor){const draft=textDraft(s);ctx.font=draft.size+'px sans-serif';ctx.textBaseline='top';ctx.fillStyle=s.ui.color.value;draft.lines.forEach((line,i)=>ctx.fillText(line,draft.x,draft.y+i*draft.size*1.3));ctx.strokeStyle='rgba(255,255,255,.9)';ctx.lineWidth=1.5*pixel;ctx.beginPath();ctx.moveTo(draft.x-5*pixel,draft.y);ctx.lineTo(draft.x+5*pixel,draft.y);ctx.moveTo(draft.x,draft.y-5*pixel);ctx.lineTo(draft.x,draft.y+5*pixel);ctx.stroke();s.ui.textHint.textContent='사진을 다시 누르면 글자 위치가 바뀝니다.';}
}
function schedulePreview(s){if(!s.previewFrame)s.previewFrame=requestAnimationFrame(()=>{s.previewFrame=0;preview(s);});}
function hideAim(s,clear=false){s.ui.pointer.hidden=true;if(clear){s.pointer=null;if(s.aimFrame)cancelAnimationFrame(s.aimFrame);s.aimFrame=0;}}
function trackPointer(s,e,contact=false){s.pointer={clientX:e.clientX,clientY:e.clientY,type:e.pointerType||'mouse',contact};}
function scheduleAim(s){if(!s.aimFrame&&s.pointer)s.aimFrame=requestAnimationFrame(()=>{s.aimFrame=0;aim(s);});}
function aim(s){
 if(!ready(s)||s.tool==='pan'||!s.pointer){hideAim(s);return;}
 const ui=s.ui,pointer=s.pointer,r=ui.overlay.getBoundingClientRect(),v=ui.viewport.getBoundingClientRect();
 if(pointer.clientX<Math.max(r.left,v.left)||pointer.clientX>Math.min(r.right,v.right)||pointer.clientY<Math.max(r.top,v.top)||pointer.clientY>Math.min(r.bottom,v.bottom)||(pointer.type==='touch'&&!pointer.contact)){hideAim(s);return;}
 const p=point(s,pointer),brush=['draw','line'].includes(s.tool),diameter=brush?Math.max(1,Number(ui.width.value)*s.scale):14;
 ui.pointer.hidden=false;ui.pointer.dataset.tool=s.tool;ui.pointer.style.left=p.x*s.scale+'px';ui.pointer.style.top=p.y*s.scale+'px';ui.pointer.style.width=diameter+'px';ui.pointer.style.height=diameter+'px';ui.pointer.style.color=ui.color.value;
}
function point(s,event){const r=s.ui.overlay.getBoundingClientRect();return {x:clamp((event.clientX-r.left)/Math.max(.001,r.width)*s.engine.width,0,s.engine.width),y:clamp((event.clientY-r.top)/Math.max(.001,r.height)*s.engine.height,0,s.engine.height)};}
function rectFrom(a,b){return {x:Math.min(a.x,b.x),y:Math.min(a.y,b.y),width:Math.abs(a.x-b.x),height:Math.abs(a.y-b.y)};}
function maskRect(s,a,b){const r=rectFrom(a,b),x=clamp(Math.floor(r.x),0,s.engine.width),y=clamp(Math.floor(r.y),0,s.engine.height),right=clamp(Math.ceil(r.x+r.width),0,s.engine.width),bottom=clamp(Math.ceil(r.y+r.height),0,s.engine.height);return {x,y,width:right-x,height:bottom-y};}
function syncObjects(s){const objects=s.engine?.getObjects?.()||[];if(s.selectedId&&!objects.some(object=>object.id===s.selectedId))s.selectedId=null;const names={image:'사진',mask:'가리기',text:'글자',stroke:'펜',line:'밑줄',legacy:'이전 주석'};const options=[["",'요소 선택 ('+objects.length+')'],...objects.map((object,index)=>[object.id,(index+1)+'. '+(object.label||names[object.kind]||'편집 요소')])],key=JSON.stringify(options);if(s.objectOptions!==key){selectOptions(s.ui.objectSelect,options,s.selectedId||'');s.objectOptions=key;}s.ui.objectSelect.value=s.selectedId||'';if(!s.selectedId)s.ui.objectHint.textContent=s.engine?.legacyFlattened?'이전 편집은 사진에 합쳐져 있어요. 새 요소부터 개별 편집할 수 있어요.':'요소를 끌어 이동하고 모서리로 크기를 바꿔 보세요.';}
function selectedObject(s){return s.selectedId?s.engine?.getObject?.(s.selectedId):null;}
function selection(s){const object=selectedObject(s),bounds=s.gesture?.type==='object'?s.gesture.draft:object,visible=!!bounds&&s.tool==='select'&&ready(s);s.ui.selection.hidden=!visible;if(!visible)return;s.ui.selection.dataset.objectId=s.selectedId;s.ui.selection.style.left=bounds.x*s.scale+'px';s.ui.selection.style.top=bounds.y*s.scale+'px';s.ui.selection.style.width=bounds.width*s.scale+'px';s.ui.selection.style.height=bounds.height*s.scale+'px';s.ui.objectHint.textContent=object.kind==='mask'?'사각형을 끌어 이동 · 모서리로 자유롭게 크기 조절':'끌어 이동 · 모서리로 비율을 유지하며 크기 조절';}
function objectPointerDown(s,e,corner=null,body=false){if(!ready(s)||s.gesture||!e.isPrimary||e.button!==0)return;e.preventDefault();const p=point(s,e),id=body||corner?s.selectedId:s.engine.hitTest(p.x,p.y);s.selectedId=id||null;error(s,'');trackPointer(s,e,true);const object=selectedObject(s);if(!object){update(s);return;}const bounds={x:object.x,y:object.y,width:object.width,height:object.height};s.gesture={id:e.pointerId,type:'object',objectId:object.id,kind:object.kind,corner,start:p,bounds,draft:{...bounds}};s.ui.overlay.setPointerCapture(e.pointerId);update(s);preview(s);aim(s);}
function transformBounds(s,g,p){const b=g.bounds,dx=p.x-g.start.x,dy=p.y-g.start.y;if(Math.abs(dx)+Math.abs(dy)<1e-7)return {...b};if(!g.corner)return {...b,x:clamp(b.x+dx,Math.min(0,b.x),Math.max(b.x,s.engine.width-b.width)),y:clamp(b.y+dy,Math.min(0,b.y),Math.max(b.y,s.engine.height-b.height))};const west=g.corner.includes('w'),north=g.corner.includes('n'),ax=west?b.x+b.width:b.x,ay=north?b.y+b.height:b.y,maxW=west?ax:s.engine.width-ax,maxH=north?ay:s.engine.height-ay;let width=Math.max(2,b.width+(west?-dx:dx)),height=Math.max(2,b.height+(north?-dy:dy));if(g.kind==='mask'){width=clamp(width,2,Math.max(2,maxW));height=clamp(height,2,Math.max(2,maxH));}else{const dw=width/b.width-1,dh=height/b.height-1,factor=clamp(1+(Math.abs(dw)>=Math.abs(dh)?dw:dh),Math.max(2/b.width,2/b.height),Math.max(Math.max(2/b.width,2/b.height),Math.min(maxW/b.width,maxH/b.height)));width=b.width*factor;height=b.height*factor;}return {x:west?ax-width:ax,y:north?ay-height:ay,width,height};}
async function importImage(s,file){if(!ready(s)||!file)return;s.importing=true;const seq=++s.importSeq;clearGesture(s);hideAim(s,true);error(s,'');update(s);try{const id=await s.engine.addImage(file);if(current!==s||s.closed||seq!==s.importSeq)return;s.importing=false;s.selectedId=id;tool(s,'select');draw(s);error(s,'');window.playSound?.('add');}catch(err){if(current===s&&!s.closed&&seq===s.importSeq){s.importing=false;error(s,friendly(err));update(s);}}}
// One cue per successful command, whether issued by touch or keyboard.
// Drawing, masking and dragging stay silent even when repeated.
const editSounds={undo:'undo',redo:'restore',reset:'restore',deleteObject:'delete',rotate:'tap',crop:'tap',text:'tap'};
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
function tool(s,value){if(!ready(s))return;clearGesture(s);hideAim(s,true);s.crop=null;if(value!=='text')s.textAnchor=null;if(s.tool==='mask')s.maskColor=s.ui.color.value;else s.inkColor=s.ui.color.value;s.tool=value;s.ui.color.value=value==='mask'?s.maskColor:s.inkColor;error(s,'');update(s);layout(s);}
function pointerDown(s,e){
 if(!ready(s)||s.gesture||!e.isPrimary||(e.button!==undefined&&e.button!==0))return;
 if(s.tool==='pan'&&e.pointerType==='touch')return;
 if(s.tool==='select'){objectPointerDown(s,e);return;}
 e.preventDefault();const p=point(s,e);trackPointer(s,e,true);error(s,'');
 if(s.tool==='text'){s.textAnchor=p;preview(s);update(s);aim(s);s.ui.text.focus({preventScroll:true});return;}
 s.gesture={id:e.pointerId,type:s.tool,start:p,last:p,points:[p],color:s.ui.color.value,width:Number(s.ui.width.value)||2,horizontal:s.ui.lineLock.checked,clientX:e.clientX,clientY:e.clientY,scrollX:s.ui.viewport.scrollLeft,scrollY:s.ui.viewport.scrollTop};s.ui.overlay.setPointerCapture(e.pointerId);update(s);preview(s);aim(s);
}
function pointerMove(s,e){if(!ready(s)||!e.isPrimary)return;const g=s.gesture;if(g&&g.id!==e.pointerId)return;trackPointer(s,e,!!g||e.buttons>0);if(!g){scheduleAim(s);return;}e.preventDefault();if(g.type==='pan'){s.ui.viewport.scrollLeft=g.scrollX-(e.clientX-g.clientX);s.ui.viewport.scrollTop=g.scrollY-(e.clientY-g.clientY);return;}g.last=point(s,e);if(g.type==='object')g.draft=transformBounds(s,g,g.last);if(g.type==='draw'){const last=g.points[g.points.length-1];if(Math.hypot(g.last.x-last.x,g.last.y-last.y)>.4)g.points.push(g.last);}schedulePreview(s);scheduleAim(s);}
function pointerUp(s,e){const g=s.gesture;if(s.pointer){if(e.pointerType==='touch')hideAim(s,true);else{trackPointer(s,e,false);scheduleAim(s);}}if(!g||g.id!==e.pointerId)return;if(!ready(s)){clearGesture(s);return;}e.preventDefault();g.last=point(s,e);clearGesture(s);
 if(g.type==='object'){g.draft=transformBounds(s,g,g.last);try{if(s.engine.updateObject(g.objectId,g.draft)){error(s,'');draw(s);}else{preview(s);update(s);}}catch(err){error(s,friendly(err));draw(s);}return;}
 if(g.type==='crop'){const rect=rectFrom(g.start,g.last);s.crop=rect.width>=2&&rect.height>=2?rect:null;preview(s);update(s);return;}
 if(g.type==='line'){mutate(s,'line',{x1:g.start.x,y1:g.start.y,x2:g.last.x,y2:g.horizontal?g.start.y:g.last.y,color:g.color,width:g.width});}
 else if(g.type==='draw'){if(g.points.length===1)g.points.push(g.last);else if(Math.hypot(g.last.x-g.points[g.points.length-1].x,g.last.y-g.points[g.points.length-1].y)>.1)g.points.push(g.last);mutate(s,'stroke',{points:g.points,color:g.color,width:g.width});}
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
 if(current!==s||s.closed)return false;if(s.saving&&!result.saved)return false;s.closed=true;current=null;s.importSeq++;if(s.previewFrame)cancelAnimationFrame(s.previewFrame);s.previewFrame=0;hideAim(s,true);clearGesture(s);s.abort.abort();s.resize?.disconnect();try{s.engine?.destroy();}catch(e){}s.engine=null;
 document.documentElement.style.overflow=s.previousOverflow;try{if(dialog.open)dialog.close();}catch(e){}dialog.replaceChildren();
 if(restoreFocus&&s.previousFocus?.isConnected){try{s.previousFocus.focus({preventScroll:true});}catch(e){}}
 s.resolve(result);return true;
}
function close(){return current?finish(current,{saved:false},false):true;}
function listen(s,target,type,fn,extra={}){target.addEventListener(type,fn,{...extra,signal:s.abort.signal});}
function attach(s){
 const ui=s.ui;listen(s,dialog,'cancel',e=>{if(e.target!==dialog)return;e.preventDefault();finish(s,{saved:false},true);});listen(s,dialog,'close',()=>{if(current===s&&!dialog.open)finish(s,{saved:false},true);});
 listen(s,dialog,'click',e=>{const t=e.target.closest('[data-cne-tool]');if(t){
  const previous=s.tool;
  tool(s,t.dataset.cneTool);
  if(previous!==s.tool)window.playSound?.('tap');
  return;
 }
 const b=e.target.closest('[data-cne-action]');if(!b||b.disabled)return;const a=b.dataset.cneAction;
 if(a==='cancel'){finish(s,{saved:false},true);return;}if(a==='save'){save(s);return;}if(!ready(s))return;
 if(a==='add-image'){ui.imageInput.click();return;}if(a==='delete-object'&&s.selectedId){clearDraft(s);mutate(s,'deleteObject',s.selectedId);return;}
 if(a==='rotate'){mutate(s,'rotate');return;}if(a==='undo'||a==='redo'){clearDraft(s);mutate(s,a);preview(s);return;}if(a==='reset'){if(mutate(s,'reset')){ui.text.value='';configureSizes(s);update(s);}return;}
 if(a==='crop-apply'&&s.crop){mutate(s,'crop',s.crop);return;}if(a==='crop-cancel'){s.crop=null;preview(s);update(s);return;}
 if(a==='text-cancel'){s.textAnchor=null;ui.text.value='';preview(s);update(s);return;}
 if(a==='text-apply'&&s.textAnchor&&ui.text.value.trim()){const draft=textDraft(s);if(draft.width>s.engine.width||draft.height>s.engine.height){error(s,'글자 크기를 줄이거나 줄바꿈해 이미지 안에 맞춰 주세요.');return;}if(mutate(s,'text',{x:draft.x,y:draft.y,text:draft.text,color:ui.color.value,size:draft.size})){ui.text.value='';s.textAnchor=null;preview(s);update(s);}return;}
 });
 listen(s,dialog,'keydown',e=>{e.stopPropagation();if(s.saving){if(e.key==='Escape')e.preventDefault();return;}if(e.key==='Escape'&&s.gesture){e.preventDefault();clearDraft(s);preview(s);update(s);return;}const typing=e.target.matches?.('input,textarea,select')||e.target.isContentEditable;if(!typing&&s.tool==='select'&&s.selectedId&&ready(s)&&(e.key==='Delete'||e.key==='Backspace')){e.preventDefault();clearDraft(s);mutate(s,'deleteObject',s.selectedId);return;}if(!typing&&(e.ctrlKey||e.metaKey)&&!e.altKey){const k=e.key.toLowerCase();if(k==='z'||k==='y'){e.preventDefault();if(ready(s)){clearDraft(s);mutate(s,k==='y'||e.shiftKey?'redo':'undo');}return;}}if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='s'){e.preventDefault();save(s);}});
 listen(s,ui.selection,'pointerdown',e=>{const handle=e.target.closest('[data-cne-handle]'),body=e.target.closest('[data-cne-action="move-object"]');if(handle||body)objectPointerDown(s,e,handle?.dataset.cneHandle||null,!!body);});
 listen(s,ui.objectSelect,'change',()=>{if(!ready(s))return;clearDraft(s);s.selectedId=ui.objectSelect.value||null;error(s,'');preview(s);update(s);});listen(s,ui.imageInput,'change',()=>{const file=ui.imageInput.files?.[0];ui.imageInput.value='';importImage(s,file);});
 listen(s,ui.overlay,'pointerdown',e=>pointerDown(s,e));listen(s,ui.overlay,'pointerenter',e=>pointerMove(s,e));listen(s,ui.overlay,'pointermove',e=>pointerMove(s,e));listen(s,ui.overlay,'pointerup',e=>pointerUp(s,e));listen(s,ui.overlay,'pointerleave',()=>hideAim(s,true));listen(s,ui.overlay,'pointercancel',()=>{clearGesture(s);hideAim(s,true);preview(s);update(s);});listen(s,ui.overlay,'lostpointercapture',()=>{if(s.gesture){clearGesture(s);hideAim(s,true);preview(s);update(s);}});
 for(const input of[ui.color,ui.width,ui.lineLock,ui.textSize,ui.text])listen(s,input,'input',()=>{if(input===ui.color){if(s.tool==='mask')s.maskColor=input.value;else s.inkColor=input.value;}preview(s);update(s);});
 listen(s,ui.viewport,'scroll',()=>scheduleAim(s),{passive:true});listen(s,window,'blur',()=>{clearGesture(s);hideAim(s,true);preview(s);update(s);});
 listen(s,window,'resize',()=>layout(s));if(typeof ResizeObserver!=='undefined'){s.resize=new ResizeObserver(()=>layout(s));s.resize.observe(ui.viewport);}
}
function open(options={}){
 try{mount();}catch(err){return Promise.resolve({saved:false,error:friendly(err)});}
 if(current){dialog.focus();return Promise.resolve({saved:false});}
 return new Promise(resolve=>{
  const s=current={id:++serial,item:options.item||{},onSave:options.onSave,engine:null,loading:true,importing:false,importSeq:0,saving:false,closed:false,tool:'pan',scale:1,crop:null,textAnchor:null,gesture:null,selectedId:null,objectOptions:null,previewFrame:0,aimFrame:0,pointer:null,inkColor:'#e53935',maskColor:'#111111',abort:new AbortController(),resize:null,resolve,previousFocus:document.activeElement,previousOverflow:document.documentElement.style.overflow};
  createUI(s);attach(s);update(s);document.documentElement.style.overflow='hidden';dialog.showModal();s.ui.cancel.focus();
  (async()=>{try{if(!(options.blob instanceof Blob)||!options.blob.size)throw Error('편집할 이미지를 읽지 못했어요.');if(typeof s.onSave!=='function')throw Error('저장 기능을 연결하지 못했어요. 새로고침한 뒤 다시 시도해 주세요.');if(!window.CaptureImage?.create)throw Error('사진 편집 도구를 불러오지 못했어요. 새로고침한 뒤 다시 시도해 주세요.');const config={rotation:s.item.rotation||0};if(s.item.editedFileId&&options.originalBlob instanceof Blob)config.originalBlob=options.originalBlob;if(options.cleanBlob instanceof Blob)config.cleanBlob=options.cleanBlob;if(options.project){config.project=options.project.document;config.baseBlob=options.project.baseBlob;config.assets=options.project.assets;}const engine=await window.CaptureImage.create(options.blob,config);if(current!==s||s.closed){engine.destroy();return;}s.engine=engine;s.ui.overlay.lang=engine.language||document.documentElement.lang||'ko';s.loading=false;configureSizes(s);draw(s);update(s);s.ui.viewport.focus({preventScroll:true});}catch(err){if(current!==s||s.closed)return;s.loading=false;error(s,friendly(err));update(s);}})();
 });
}
window.CaptureEditor={open,close,hasOpenDialog};
})();
