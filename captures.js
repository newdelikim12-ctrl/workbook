/* Capture notebook: UI only; files and notes stay in CaptureStore. */
(function(){
'use strict';
const root=document.getElementById('captureView');
if(!root) return;
const state={mounted:false,visible:false,loadFailed:false,groups:[],items:[],groupId:null,mode:'feed',query:'',loadSeq:0,renderSeq:0,handles:new Set(),mediaHandles:new Map(),revealed:new Set(),revealTokens:new Map(),observer:null,busy:0,uploadTarget:null,replaceTarget:null,viewerHandle:null,viewerZoom:null,viewerSeq:0,viewerItem:null,viewerHost:null,viewerScroll:null,viewerAngle:0,editorBusy:false,imageEditorOpening:false,imageEditorSeq:0};
const ui={};
const tables=window.CaptureTables;
// Keep unsaved text across filtering, layout changes and temporary storage errors.
const sentenceDrafts=new Map();
// A page reload can interrupt IndexedDB before the last focusout write commits.
// Recover only the draft in this tab, never overwrite a newer saved sentence.
const draftKey='captureNotebook.sentenceDrafts';
try{
 const drafts=JSON.parse(sessionStorage.getItem(draftKey)||'[]');
 sessionStorage.removeItem(draftKey);
 for(const {expected,text,style} of drafts){
  if(expected?.sentence&&typeof text==='string')sentenceDrafts.set(expected.id,{expected,text,style,recovered:true});
 }
}catch(_){}
window.addEventListener('pagehide',()=>{
 try{
  const drafts=Array.from(sentenceDrafts.values(),({expected,text,style})=>({expected,text,style}));
  if(drafts.length)sessionStorage.setItem(draftKey,JSON.stringify(drafts));
  else sessionStorage.removeItem(draftKey);
 }catch(_){}
});
function isTextSentence(item){return !!item.sentence&&!item.editedFileId;}
function isMemo(item){return item.kind==='note'&&!item.sentence;}
const node=(tag,cls,text)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(text!==undefined)n.textContent=text;return n;};
const action=(label,name,cls='cn-button',id)=>{const b=node('button',cls,label);b.type='button';b.dataset.action=name;if(id)b.dataset.id=id;return b;};
const pref={get(key,fallback){try{return localStorage.getItem('captureNotebook.'+key)||fallback;}catch(e){return fallback;}},set(key,value){try{localStorage.setItem('captureNotebook.'+key,value);}catch(e){}}};
state.mode=pref.get('mode','feed')==='list'?'list':'feed';state.groupId=pref.get('group','');
function errorText(err){if(err&&(/quota/i.test(err.name||'')||/quota/i.test(err.message||'')))return '저장 공간이 부족해요. 캡처를 백업한 뒤 필요 없는 자료를 정리해 주세요.';return err&&/[가-힣]/.test(err.message||'')?err.message:'처리하지 못했어요. 잠시 후 다시 시도해 주세요.';}
function status(text,isError=false){ui.status.textContent=text||'';ui.status.classList.toggle('cn-status-error',isError);}
function cue(name,level=1){
 if(state.visible&&name)window.playSound?.(name,level);
}
function saved(text,sound='memoSave',anchor=ui.status){
 status(text);
 if(!state.visible)return;
 cue(sound);
 window.WorkbookEffects?.play('save',anchor);
}
function hasOpenDialog(){return !!(document.getElementById('cnTableEditor')?.open||document.getElementById('cnPresetSettings')?.open||ui.editor?.open||ui.viewer?.open||state.imageEditorOpening||window.CaptureEditor?.hasOpenDialog?.());}
function disposeMedia(){editAnchor?.abort();state.renderSeq++;state.observer?.disconnect();state.observer=null;for(const h of state.handles){try{h.destroy();}catch(e){}}state.handles.clear();state.mediaHandles.clear();}
function lock(){root.classList.toggle('cn-busy',state.busy>0);root.setAttribute('aria-busy',String(state.busy>0));root.querySelectorAll('[data-cn-lock]').forEach(b=>{b.disabled=state.busy>0||!state.groups.length;});if(ui.deleteGroup)ui.reorderGroups.disabled=ui.deleteGroup.disabled=state.busy>0||state.groups.length<=1;}
async function busy(fn,success,sound){state.busy++;lock();try{const out=await fn();if(success&&out!==false)saved(success,sound);return out;}catch(err){status(errorText(err),true);cue('error');throw err;}finally{state.busy--;lock();}}
function emptyMessage(title,detail){const box=node('div','cn-empty');box.append(node('div','cn-empty-symbol','▧'),node('strong','',title),node('p','',detail));return box;}
function mount(){
 if(state.mounted)return;state.mounted=true;
 root.classList.add('cn-root');
 const head=node('header','cn-header'),intro=node('div','cn-heading');intro.append(node('h2','','캡처노트'));
 const backup=node('div','cn-backup-actions');const exp=action('백업','export','cn-button cn-quiet');exp.dataset.cnLock='';const imp=action('복원','restore','cn-button cn-quiet');imp.dataset.cnLock='';backup.append(action('서식','preset-settings','cn-button cn-outline'),exp,imp);head.append(intro,backup);
 const groups=node('div','cn-groups-area');const groupRow=node('div','cn-groups-row');ui.groups=node('div','cn-group-chips');ui.groups.id='cnGroupChips';ui.groups.setAttribute('aria-label','캡처 목록');const newGroup=action('＋ 목록','new-group','cn-button cn-outline');newGroup.dataset.cnLock='';groupRow.append(ui.groups,newGroup);groups.append(groupRow);
 const groupInfo=node('div','cn-group-info');ui.groupTitle=node('span','cn-group-title');ui.count=node('span','cn-count');const groupTools=node('div','cn-group-tools');const ren=action('이름 변경','rename-group','cn-text-button');ren.dataset.cnLock='';ui.deleteGroup=action('목록 삭제','delete-group','cn-text-button');ui.deleteGroup.dataset.cnLock='';ui.reorderGroups=action('순서 변경','reorder-groups','cn-text-button');
 groupTools.append(ui.reorderGroups,ren,ui.deleteGroup);groupInfo.append(ui.groupTitle,ui.count,groupTools);groups.append(groupInfo);
 const tools=node('div','cn-toolbar');const searchBox=node('div','cn-search');ui.search=node('input');ui.search.id='cnSearch';ui.search.type='search';ui.search.placeholder='제목·문장·메모 검색';ui.search.setAttribute('aria-label','캡처 제목과 문장, 메모 검색');searchBox.append(node('span','cn-search-symbol','⌕'),ui.search);
 const modes=node('div','cn-view-modes');modes.setAttribute('role','group');modes.setAttribute('aria-label','캡처 보기 방식');ui.feed=action('이어 보기','mode-feed','cn-button');ui.list=action('목록','mode-list','cn-button');modes.append(ui.feed,ui.list);
 ui.touchFormat=action('터치 서식','touch-format','cn-button cn-outline cn-small cn-touch-format');
 ui.touchFormat.setAttribute('aria-pressed','false');
 ui.touchFormat.title='키패드를 열지 않고 글자를 눌러 선택';
 tools.append(searchBox,ui.touchFormat,modes);
 ui.status=node('p','cn-status');ui.status.id='cnStatus';ui.status.setAttribute('role','status');ui.status.setAttribute('aria-live','polite');ui.items=node('div','cn-items');ui.items.id='cnItems';
 ui.bottomActions=node('div','cn-bottom-actions');
 const addBottom=action('＋','upload-bottom','cn-button cn-outline cn-add-bottom');
 addBottom.dataset.cnLock='';addBottom.setAttribute('aria-label','목록 끝에 이미지·PDF 추가');addBottom.title='이미지·PDF 추가';const sentenceBottom=action('문장 입력','sentence-bottom','cn-button cn-outline');
 sentenceBottom.dataset.cnLock='';sentenceBottom.setAttribute('aria-label','목록 끝에 문장 입력');
 const titleBottom=action('제목 입력','new-note','cn-button cn-outline');
 titleBottom.dataset.cnLock='';
 ui.bottomActions.append(addBottom,sentenceBottom,titleBottom);
 const local=node('p','cn-local-note','자료는 이 브라우저에 저장돼요. 비공개 창을 닫거나 기기를 바꾸기 전에 백업해 주세요.');
 ui.file=node('input');ui.file.id='cnFileInput';ui.file.type='file';ui.file.multiple=true;ui.file.accept='image/*,application/pdf,.pdf';ui.file.hidden=true;
 ui.replaceFile=node('input');ui.replaceFile.id='cnReplaceFileInput';ui.replaceFile.type='file';ui.replaceFile.accept='image/*';ui.replaceFile.hidden=true;
 ui.restore=node('input');ui.restore.id='cnRestoreInput';ui.restore.type='file';ui.restore.accept='application/json,.json';ui.restore.hidden=true;
 ui.editor=node('dialog','cn-dialog');ui.editor.id='cnEditor';ui.editor.setAttribute('aria-labelledby','cnEditorTitle');ui.editor.addEventListener('cancel',e=>{if(state.editorBusy)e.preventDefault();else cue('esc');});ui.editor.addEventListener('close',()=>{if(!ui.editor.open&&!state.editorBusy)ui.editor.replaceChildren();});
 ui.viewer=node('dialog','cn-viewer');ui.viewer.id='cnViewer';ui.viewer.setAttribute('aria-labelledby','cnViewerTitle');
 ui.viewer.addEventListener('cancel',()=>window.playSound?.('esc'));
 ui.viewer.addEventListener('close',()=>{if(!ui.viewer.open)disposeViewer();});
 root.append(head,groups,tools,ui.status,ui.items,ui.bottomActions,local,ui.file,ui.replaceFile,ui.restore,ui.editor,ui.viewer);
 ui.hideMemoBar=mountMemoToolbar();
 mountEditGestures();
 mountWritingViewport();
 // A tap outside an open menu also closes it when it is the first tap
 // of a possible edit gesture.
 root.addEventListener('click',event=>{
  for(const menu of root.querySelectorAll('.cn-item-menu[open]'))if(!menu.contains(event.target))menu.open=false;
 },true);
 root.addEventListener('click',onClick);
 root.addEventListener('keydown',e=>{const typing=e.target.matches?.('input,textarea,select')||e.target.isContentEditable;if(e.shiftKey&&!e.altKey&&!e.ctrlKey&&!e.metaKey&&(e.key==='ArrowLeft'||e.key==='ArrowRight')&&!typing&&!hasOpenDialog())return;if(e.key==='Escape'){const menu=e.target.closest('.cn-item-menu[open]');if(menu){e.preventDefault();closeItemMenu(menu);cue('collapse');}}e.stopPropagation();});
 document.addEventListener('visibilitychange',()=>{
  if(document.hidden)ui.items.querySelector('.cn-sentence-text:focus')?.blur();
 });
 ui.search.addEventListener('input',()=>{
  const query=ui.search.value.trim().toLowerCase();
  if(query===state.query)return;
  state.query=query;renderItems();
 });
 ui.file.addEventListener('change',()=>{
  const files=[...ui.file.files],target=state.uploadTarget||{groupId:state.groupId,afterId:null};
  ui.file.value='';state.uploadTarget=null;
  if(files.length)uploadFiles(files,target).catch(err=>{
   if(state.visible&&state.groupId===target.groupId)window.showToast?.(errorText(err));
  });
 });
 ui.file.addEventListener('cancel',()=>{state.uploadTarget=null;});
 ui.replaceFile.addEventListener('change',()=>{
  const file=ui.replaceFile.files[0],target=state.replaceTarget;
  ui.replaceFile.value='';state.replaceTarget=null;
  if(file&&target)replaceImage(file,target);
 });
 ui.replaceFile.addEventListener('cancel',()=>{state.replaceTarget=null;});
 ui.restore.addEventListener('change',()=>{const file=ui.restore.files[0];ui.restore.value='';if(file)restoreArchive(file);});
 // File drops work anywhere in the notebook without a separate upload area.
 const isFileDrag=e=>!hasOpenDialog()&&e.dataTransfer?.types.includes('Files');
 root.addEventListener('dragover',e=>{
  if(!isFileDrag(e))return;
  e.preventDefault();e.dataTransfer.dropEffect='copy';root.classList.add('cn-dragging');
 });
 root.addEventListener('dragleave',e=>{if(!root.contains(e.relatedTarget))root.classList.remove('cn-dragging');});
 root.addEventListener('drop',e=>{
  root.classList.remove('cn-dragging');
  if(!e.dataTransfer?.files.length)return;
  e.preventDefault();
  if(!hasOpenDialog())uploadFiles([...e.dataTransfer.files],{groupId:state.groupId,afterId:null}).catch(()=>{});
 });
 document.addEventListener('paste',e=>{if(!state.visible||hasOpenDialog()||e.target.matches?.('input,textarea,select')||e.target.isContentEditable)return;const files=[...(e.clipboardData?.files||[])];if(files.length){e.preventDefault();uploadFiles(files,{groupId:state.groupId,afterId:null}).catch(()=>{});}});
}
function caretBox(range){
 const box=range.getBoundingClientRect();
 if(box.height)return box;
 // An empty line after Enter may only contain a newline. Measure that
 // character on a copy so the selection and the next key stay untouched.
 const {startContainer:text,startOffset:offset}=range;
 if(text.nodeType!==Node.TEXT_NODE||!text.length)return box;
 const probe=range.cloneRange();
 if(offset<text.length)probe.setEnd(text,offset+1);
 else probe.setStart(text,offset-1);
 return probe.getBoundingClientRect();
}
// Auto-growing textareas don't expose a DOM range. Measure the wrapped line
// in a separate, non-interactive box without disturbing Korean IME composition.
function textareaLine(field,box){
 const css=getComputedStyle(field),mirror=document.createElement('div');
 mirror.style.cssText='position:fixed;top:0;left:0;height:0;overflow:hidden;visibility:hidden;pointer-events:none;white-space:pre-wrap;overflow-wrap:break-word';
 for(const key of ['fontFamily','fontSize','fontWeight','fontStyle','lineHeight','letterSpacing','wordSpacing','wordBreak','tabSize','textIndent','direction']){
  mirror.style[key]=css[key];
 }
 mirror.style.width=(field.clientWidth-parseFloat(css.paddingLeft)-parseFloat(css.paddingRight))+'px';
 // A trailing empty line must have a line box, too.
 mirror.textContent=field.value+'\u200b';
 document.body.append(mirror);
 try{
  const range=document.createRange();
  range.setStart(mirror.firstChild,field.selectionDirection==='backward'?field.selectionStart:field.selectionEnd);
  range.collapse(true);
  const line=caretBox(range);
  if(!line.height)return box;
  const top=box.top+field.clientTop+parseFloat(css.paddingTop)-field.scrollTop+line.top;
  return {top,bottom:top+line.height,height:line.height};
 }finally{mirror.remove();}
}
function writingLine(field,space){
 const box=field.getBoundingClientRect();
 if(box.height<=space)return box;
 if(field.tagName==='TEXTAREA')return textareaLine(field,box);
 const selection=window.getSelection();
 if(field.isContentEditable&&selection?.rangeCount&&field.contains(selection.focusNode)){
  const line=caretBox(selection.getRangeAt(0));
  if(line.height)return line;
 }
 return null;
}
function mountWritingViewport(){
 const view=window.visualViewport;
 let frame=0;
 function activeField(){
  const el=document.activeElement;
  if(state.visible&&root.contains(el)&&el.matches('.cn-inline-input,.cn-sentence-text[contenteditable=plaintext-only],.cn-field input,.cn-field textarea,.cn-cell,#cneText'))return el;
 }
 function reveal(){
  frame=0;
  const field=activeField();
  if(!field||document.hidden||view?.scale>1.05)return;
  // Let selection handles and the floating formatting bar stay under the finger.
  if(field.isContentEditable&&!window.getSelection()?.isCollapsed)return;
  const panel=field.closest('.cn-dialog,.cne-controls');
  let top=view?.offsetTop||0,bottom=Math.min(innerHeight,top+(view?.height||innerHeight));
  if(panel){
   const box=panel.getBoundingClientRect();
   top=Math.max(top,box.top);
   bottom=Math.min(bottom,box.bottom);
  }else{
   const nav=document.getElementById('tabBar')?.getBoundingClientRect();
   if(nav?.height)bottom=Math.min(bottom,nav.top);
  }
  const height=bottom-top;
  if(height<40)return;
  const gap=Math.min(24,height*0.1);
  const line=writingLine(field,height-2*gap);
  if(!line?.height||line.top>=top+gap&&line.bottom<=bottom-gap)return;
  // Leave room for the next few lines instead of nudging on each Enter.
  const target=top+Math.max(gap,(height-line.height)*0.42);
  const scroller=panel||document.scrollingElement;
  scroller.scrollTop+=Math.round(line.top-target);
 }
 function schedule(){
  if(!frame&&activeField())frame=requestAnimationFrame(reveal);
 }
 // Do not follow document/panel scrolling. The user must be able to drag
 // down to the Save button while the field still has keyboard focus.
 // Touching the font-size slider can leave the text field focused.
 function onEdit(event){
  if(event.target===document.activeElement)schedule();
 }
 for(const type of ['focusin','input','compositionend','keyup'])root.addEventListener(type,onEdit);
 document.addEventListener('selectionchange',schedule);
 window.addEventListener('resize',schedule);
 view?.addEventListener('resize',schedule);
 view?.addEventListener('scroll',schedule);
}
async function open(){mount();state.visible=true;await refresh();}
function close(){ui.touch?.disable();document.getElementById('cnTableEditor')?.close();document.getElementById('cnPresetSettings')?.close();ui.hideMemoBar();ui.items.querySelector('.cn-sentence-text:focus')?.blur();state.revealed.clear();state.revealTokens.clear();state.replaceTarget=null;state.visible=false;state.loadSeq++;state.imageEditorSeq++;state.imageEditorOpening=false;disposeMedia();if(ui.editor?.open&&!state.editorBusy)ui.editor.close();if(ui.viewer?.open)ui.viewer.close();window.CaptureEditor?.close?.();}
async function refresh(){
 const seq=++state.loadSeq;status('자료를 불러오는 중…');
 try{
  await window.CaptureStore.ready();const groups=await window.CaptureStore.listGroups();if(seq!==state.loadSeq)return;
  state.groups=groups;if(!groups.some(g=>g.id===state.groupId))state.groupId=groups[0]?.id||null;
  const items=state.groupId?await window.CaptureStore.listItems(state.groupId):[];if(seq!==state.loadSeq)return;
  state.loadFailed=false;state.items=items;pref.set('group',state.groupId||'');renderGroups();renderItems();status('');return true;
 }catch(err){if(seq!==state.loadSeq)return;state.loadFailed=true;state.items=[];status(errorText(err),true);cue('error');disposeMedia();ui.items.replaceChildren(emptyMessage('자료를 열지 못했어요','저장 공간 사용이 가능한 브라우저에서 다시 시도해 주세요.'));}
}
function renderGroups(){
 ui.groups.replaceChildren();for(const group of state.groups){const b=action(group.name,'group','cn-group-chip',group.id);b.setAttribute('aria-pressed',String(group.id===state.groupId));ui.groups.append(b);}
 const group=state.groups.find(g=>g.id===state.groupId);ui.groupTitle.textContent=group?.name||'내 캡처';ui.count.textContent=state.items.length+'개';lock();
 const selected=ui.groups.querySelector('[aria-pressed=true]');
 if(selected){
  const chip=selected.getBoundingClientRect(),box=ui.groups.getBoundingClientRect();
  if(chip.left<box.left||chip.right>box.right)ui.groups.scrollLeft+=(chip.left+chip.right-box.left-box.right)/2;
 }
}
function itemMatches(item){if(!state.query)return true;return [window.CaptureStore.itemTitle(item),item.caption,item.text,item.fileName].some(v=>String(v||'').toLowerCase().includes(state.query));}
function offsetAt(element,x,y){
 const point=document.caretPositionFromPoint?.(x,y);
 const caret=point?null:document.caretRangeFromPoint?.(x,y);
 const text=point?.offsetNode||caret?.startContainer;
 if(!text||!element.contains(text))return null;
 const range=document.createRange();
 range.selectNodeContents(element);range.setEnd(text,point?.offset??caret.startOffset);
 return range.toString().length;
}
// Mobile clicks do not consistently carry a double-click count. Pair only
// consecutive taps on the same saved field (or the same logical table cell).
function mountEditGestures(){
 let first=null;
 function targetOf(event){
  const el=event.target;
  const field=el.closest('.cn-selectable,.cn-sentence-text');
  if(!field||ui.touch.active||el.closest('.cn-table-grip'))return null;
  const cell=el.closest('td,.cn-table-wrap');
  return cell||(field.isContentEditable?null:field);
 }
 function matches(event,target){
  return first&&first.target===target&&event.timeStamp-first.time<=450
    &&Math.hypot(event.clientX-first.x,event.clientY-first.y)<=28;
 }
 document.addEventListener('pointerdown',event=>{
  if(first&&(!event.isPrimary||event.button!==0||targetOf(event)!==first.target))first=null;
 },true);
 ui.items.addEventListener('pointercancel',()=>{first=null;},true);
 // Suppress native word selection on the second mouse press only. Long
 // presses, ordinary selection drags, and the touch format mode stay intact.
 ui.items.addEventListener('mousedown',event=>{
  if(matches(event,targetOf(event)))event.preventDefault();
 },true);
 ui.items.addEventListener('click',event=>{
  const target=targetOf(event);
  if(!target){first=null;return;}
  const explicit=event.detail===0&&!event.pointerType;
  const activate=explicit||matches(event,target);
  first=null;
  if(!activate){
   if(!selectedMemo())first={target,time:event.timeStamp,x:event.clientX,y:event.clientY};
   event.stopPropagation();
   return;
  }
  // Title, caption, and table actions already have their own click handlers.
  const editor=sentenceEditors.get(target);
  if(editor){
   event.preventDefault();
   editor.edit(explicit?null:offsetAt(target,event.clientX,event.clientY));
  }
 },true);
}
function selectableText(item,value,cls,actionName,label){
 const isTitle=actionName==='edit-title';
 const element=node(isTitle?'span':'div',cls+' cn-selectable');
 element.dataset.action=actionName;element.dataset.id=item.id;
 element.tabIndex=0;element.setAttribute('role','button');element.title=label+' · 두 번 눌러 수정';
 element.setAttribute('aria-description','두 번 누르거나 Enter 또는 F2로 편집합니다.');
 element.addEventListener('keydown',e=>{
  if(e.target===element&&['Enter',' ','F2'].includes(e.key)&&!e.ctrlKey&&!e.metaKey){e.preventDefault();element.click();}
 });
 renderMemo(element,value,window.CaptureStore.memoStyle(isTitle?item.titleStyle:item));
 return element;
}
function renderItem(item){
  const note=isMemo(item),sentence=isTextSentence(item),hasMedia=!note&&!sentence;
  const card=node('article','cn-item');card.dataset.itemId=item.id;
  card.dataset.kind=sentence?'sentence':item.kind;
  if(note)card.classList.add('cn-note-card');
  if(sentence)card.classList.add('cn-sentence-card');
  const head=node('div','cn-item-head');const info=node('div','cn-item-info');
  const titleText=window.CaptureStore.itemTitle(item);
  if(titleText){
   const title=node('h3','cn-item-title'),titleButton=selectableText(item,titleText,'cn-title-button','edit-title','자료 제목 편집');
   titleButton.setAttribute('aria-label',titleText+' 제목 편집');title.append(titleButton);info.append(title);
  }
  const value=note?item.text:item.caption;
  if(value?.trim()||item.memoTables?.length){
   const memo=selectableText(item,value,note?'cn-memo-button cn-note-text':'cn-memo-button cn-caption',
    'edit-memo',note?'제목 편집':'메모 편집');
   const area=node('div','cn-item-memo');area.append(memo);
   if(note)card.append(area);else info.append(area);
  }
  card.classList.toggle('cn-plain',!info.childElementCount);
  const menu=node('details','cn-item-menu');const summary=node('summary','cn-menu-trigger','⋯');summary.setAttribute('aria-label',(note?item.text.slice(0,40):item.title||'자료')+' 관리');const menuPanel=node('div','cn-menu-panel');
  // The native toggle event can arrive after the first paint. Position the
  // panel in the same activation, including keyboard and touch clicks.
  summary.addEventListener('click',event=>{
   event.preventDefault();
   menu.open=!menu.open;
   if(menu.open)fitItemMenu(menu,menuPanel);
   cue(menu.open?'expand':'collapse');
  });
  if(sentence||value||titleText)menuPanel.append(action('터치 서식','touch-format','cn-menu-button',item.id));
  if(item.sentence)menuPanel.append(action(sentence?'문장·글자 크기 수정':'텍스트로 복사','edit-sentence','cn-menu-button',item.id));
  menuPanel.append(action(note?'제목 편집':'제목·메모','edit-item','cn-menu-button',item.id));
  if(item.kind==='image'&&!item.sentence){
   const replace=action('사진 교체','replace-image','cn-menu-button',item.id);replace.dataset.cnLock='';
   menuPanel.append(action('사진 편집','edit-image','cn-menu-button',item.id),replace);
  }
  if(revealable(item))menuPanel.append(revealButton(item,'cn-menu-button'));
  if(hasMedia)menuPanel.append(action('보기','view','cn-menu-button',item.id));
  for(const [label,name] of [['아래에 파일 삽입','insert-files'],['아래에 문장 삽입','insert-sentence'],['아래에 제목 삽입','insert-note'],['위로 이동','up'],['아래로 이동','down'],['다른 목록으로 이동','move']]){const b=action(label,name,'cn-menu-button',item.id);if(name==='up')b.disabled=state.items[0]?.id===item.id;if(name==='down')b.disabled=state.items[state.items.length-1]?.id===item.id;if(name==='move')b.disabled=state.groups.length<2;menuPanel.append(b);}
  if(hasMedia)menuPanel.append(action('원본 저장','download','cn-menu-button',item.id));
  menuPanel.append(action('삭제','delete-item','cn-menu-button cn-danger',item.id));
  menu.append(summary,menuPanel);head.append(info);card.prepend(head,menu);
  if(sentence)card.append(sentenceBody(item));
  if(!hasMedia)return {card,media:null};
  const media=node('div','cn-media-host');media.dataset.mediaId=item.id;media.setAttribute('role','button');media.tabIndex=0;media.setAttribute('aria-label',(item.title||'자료')+' 보기');media.addEventListener('click',e=>{if(e.target.closest('a,button'))return;openViewer(item);});media.addEventListener('keydown',e=>{if(e.target===media&&(e.key==='Enter'||e.key===' ')){e.preventDefault();openViewer(item);}});media.append(node('div','cn-media-loading',item.kind==='pdf'?'PDF를 준비하는 중…':'이미지를 준비하는 중…'));card.append(media);
  return {card,media};
}
function renderItems(){
 ui.touch?.clear();ui.hideMemoBar();
 disposeMedia();const seq=state.renderSeq;ui.items.replaceChildren();ui.items.dataset.mode=state.mode;ui.feed.setAttribute('aria-pressed',String(state.mode==='feed'));ui.list.setAttribute('aria-pressed',String(state.mode==='list'));pref.set('mode',state.mode);
 const items=state.items.filter(itemMatches);if(!items.length){ui.items.append(emptyMessage(state.query?'검색 결과가 없어요':'첫 캡처를 모아 보세요',state.query?'제목, 문장 또는 메모의 다른 단어로 검색해 보세요.':'아래 ＋로 사진이나 PDF를 추가하거나 문장과 제목을 입력해 보세요.'));return;}
 const cards=document.createDocumentFragment(),pending=new Map();
 for(const item of items){
  const {card,media}=renderItem(item);
  cards.append(card);if(media)pending.set(media,item);
 }
 ui.items.append(cards);lock();
 if(!pending.size)return;
 if('IntersectionObserver' in window){
  state.observer=new IntersectionObserver((entries,observer)=>{
   if(seq!==state.renderSeq)return;
   for(const entry of entries){
    if(!entry.isIntersecting)continue;
    observer.unobserve(entry.target);
    const item=pending.get(entry.target);
    if(item){pending.delete(entry.target);mountMedia(entry.target,item,seq);}
   }
  }, {rootMargin:'700px 0px'});
  for(const host of pending.keys())state.observer.observe(host);
 }else pending.forEach((item,host)=>mountMedia(host,item,seq));
}
function editItemInline(item,trigger,key){
 const position=editPosition(item);
 const isTitle=key==='title';
 const style=window.CaptureStore.memoStyle(isTitle?item.titleStyle:item);
 const expected=isTitle?expectedTitle(item):{[key]:item[key],...style};
 const display=isTitle?trigger.parentElement:trigger;
 const form=node('form',isTitle?'cn-title-form':'cn-memo-form');
 const controls=node('fieldset','cn-inline-controls');
 const field=node('div',isTitle?'cn-title-field input-clear input-clear-auto':'cn-memo-field');
 const input=node(isTitle?'input':'textarea','cn-inline-input');
 const label=node('label','cn-field-label',isTitle?'자료 제목':key==='text'?'제목':'자료 메모');
 input.id='cnInline-'+key+'-'+item.id;label.htmlFor=input.id;
 input.required=key==='text';
 if(isTitle){
  input.type='text';input.maxLength=200;input.enterKeyHint='done';
 }else{
  input.rows=3;input.enterKeyHint='enter';
 }
 input.value=isTitle?trigger.textContent:item[key]||'';
 field.append(input);
 const buttons=node('div','cn-inline-actions');
 const save=node('button','cn-button cn-small cn-primary','저장');save.type='submit';
 const cancel=node('button','cn-button cn-small cn-outline','취소');cancel.type='button';
 buttons.append(save,cancel);controls.append(field,buttons);
 const error=node('p','cn-inline-error');error.setAttribute('role','alert');
 memoControls(input,style,error,key);
 form.append(label,controls,error);display.replaceWith(form);

 const finish=(remove=false,submitted=false)=>{
  const restoreFocus=form.contains(document.activeElement)||document.activeElement===document.body;
  const card=form.closest('.cn-item');
  form.replaceWith(display);
  if(remove){
   (isTitle?display:trigger.closest('.cn-item-memo')).remove();
   card.classList.toggle('cn-plain',!card.querySelector('.cn-item-info').childElementCount);
  }
  if(restoreFocus){
   (remove?card.querySelector('summary'):trigger).focus({preventScroll:true});
   if(submitted&&position?.card===card)keepEditPosition(card,position.top);
  }
 };
 function cancelEdit(){finish();cue('esc');}
 cancel.addEventListener('click',cancelEdit);
 form.addEventListener('keydown',e=>{
  if(e.isComposing||e.keyCode===229||controls.disabled)return;
  if(e.key==='Escape'){e.preventDefault();cancelEdit();}
  if(!isTitle&&e.key==='Enter'&&(e.ctrlKey||e.metaKey)){e.preventDefault();form.requestSubmit();}
 });
 input.addEventListener('input',()=>{error.textContent='';});
 form.addEventListener('submit',async e=>{
  e.preventDefault();
  if(controls.disabled)return;
  controls.disabled=true;form.setAttribute('aria-busy','true');error.textContent='';
  try{
   const patch=isTitle?{title:input.value,titleStyle:style}:{[key]:input.value,...style};
   const updated=await window.CaptureStore.updateItem(item.id,patch,{expected});
   if(!state.visible||state.groupId!==item.groupId)return;
   if(!form.isConnected){await refresh();return;}
   item[key]=updated[key];
   directHistories.delete(trigger);
   syncMemoFields(item,updated,isTitle);
   if(itemMatches(item)){
    if(isTitle){
     renderMemo(trigger,item.title,window.CaptureStore.memoStyle(item.titleStyle));
     trigger.setAttribute('aria-label',item.title+' 제목 편집');
     const card=form.closest('.cn-item');
     card.querySelector('.cn-menu-trigger').setAttribute('aria-label',item.title+' 관리');
     card.querySelector('.cn-media-host')?.setAttribute('aria-label',item.title+' 보기');
     updateRevealButtons(item);
    }else{
     renderMemo(trigger,item[key],window.CaptureStore.memoStyle(item));
     if(key==='text')form.closest('.cn-item').querySelector('.cn-menu-trigger').setAttribute('aria-label',item.text.slice(0,40)+' 관리');
    }
    finish(isTitle?!window.CaptureStore.itemTitle(item):!item[key].trim()&&!item.memoTables?.length,true);
   }else{
    ui.search.value=state.query='';renderItems();
    if(position)keepEditPosition(itemCard(item.id),position.top);
   }
   saved(key==='caption'?'메모를 저장했어요.':'제목을 저장했어요.','memoSave',trigger);
  }catch(err){error.textContent=errorText(err);cue('error');}
  finally{controls.disabled=false;form.removeAttribute('aria-busy');}
 });
 input.focus();
 if(isTitle)input.select();
 window.playSound?.('memo');
}
function revealable(item){return item?.kind==='image'&&!!item.editedFileId;}
function isRevealed(item){return revealable(item)&&state.revealed.has(item.id);}
function displayFileId(item){return isRevealed(item)?item.cleanFileId||item.fileId:item.editedFileId||item.fileId;}
function displayItem(item){return isRevealed(item)&&!item.cleanFileId?{...item,editedFileId:null}:item;}
function updateRevealButton(button,item){
 const shown=isRevealed(item);button.textContent=shown?'다시 가리기':'정답 보기';button.setAttribute('aria-pressed',String(shown));
 button.setAttribute('aria-label',(item.title||'사진')+' '+(shown?'가림과 주석 다시 표시':'가림과 주석을 잠깐 숨겨 정답 보기'));
 button.title=shown?'저장한 가림과 주석을 다시 표시해요.':item.cleanFileId?'가림과 주석만 잠깐 숨겨 내용을 확인해요.':'처음 등록한 원본 사진을 잠깐 봐요. 자르기·회전 모양은 다를 수 있어요.';
}
function revealButton(item,cls='cn-button cn-small cn-outline cn-reveal-button'){const button=action('','reveal-image',cls,item.id);updateRevealButton(button,item);return button;}
function updateRevealButtons(item){
 for(const button of root.querySelectorAll('[data-action="reveal-image"]'))if(button.dataset.id===item.id)updateRevealButton(button,item);
 for(const card of ui.items.querySelectorAll('.cn-item'))if(card.dataset.itemId===item.id)card.dataset.revealed=String(isRevealed(item));
}
function disposeMediaHost(host){
 const handle=state.mediaHandles.get(host);
 if(handle){handle.destroy();state.handles.delete(handle);state.mediaHandles.delete(host);}
}
async function mountMedia(host,item,seq){
 const token=host.cnMountToken=Symbol('capture preview');
 const current=()=>seq===state.renderSeq&&host.isConnected&&host.cnMountToken===token;
 const height=host.getBoundingClientRect().height;
 try{
  const blob=await window.CaptureStore.getFile(displayFileId(item));if(!current())return;
  disposeMediaHost(host);
  if(height>0)host.style.minHeight=height+'px';host.setAttribute('aria-busy','true');host.dataset.revealed=String(isRevealed(item));
  const handle=await window.CaptureMedia.mount(host,displayItem(item),blob,{thumbnail:state.mode==='list'});
  if(!current()){handle?.destroy();return;}
  if(handle){state.handles.add(handle);state.mediaHandles.set(host,handle);}return !handle?.error;
 }catch(err){if(!current())return;status(errorText(err),true);if(!state.mediaHandles.has(host))host.replaceChildren(node('div','cn-media-error','미리보기를 열지 못했어요. 메뉴에서 원본을 저장할 수 있어요.'));return false;}
 finally{if(current()){host.style.minHeight='';host.removeAttribute('aria-busy');}}
}
async function toggleReveal(item){
 if(!revealable(item)||!state.visible)return;
 const token=Symbol('reveal intent'),loadSeq=state.loadSeq;state.revealTokens.set(item.id,token);
 const before=isRevealed(item),shown=!before;if(shown)state.revealed.add(item.id);else state.revealed.delete(item.id);updateRevealButtons(item);
 const card=[...ui.items.querySelectorAll('.cn-item')].find(card=>card.dataset.itemId===item.id),host=card?.querySelector('.cn-media-host'),tasks=[];
 if(host){state.observer?.unobserve(host);tasks.push(mountMedia(host,item,state.renderSeq));}
 if(ui.viewer.open&&state.viewerItem?.id===item.id)tasks.push(mountViewerMedia(item));
 const results=await Promise.all(tasks);
 if(!state.visible||loadSeq!==state.loadSeq||state.revealTokens.get(item.id)!==token||isRevealed(item)!==shown)return;
 if(results.includes(false)){
  if(before)state.revealed.add(item.id);else state.revealed.delete(item.id);updateRevealButtons(item);
  if(host?.isConnected)mountMedia(host,item,state.renderSeq);
  if(ui.viewer.open&&state.viewerItem?.id===item.id)mountViewerMedia(item);
  status('사진을 전환하지 못했어요. 저장한 사진은 그대로 유지돼요.',true);cue('error');
 }else if(results.includes(true))window.playSound?.(shown?'flip':'fold');
}

function getItem(id){return state.items.find(i=>i.id===id);}
function fitItemMenu(menu,panel){
 const {top,bottom,right}=menu.getBoundingClientRect();
 // Expanded editors can move a card into a different grid column.
 menu.classList.toggle('cn-menu-right',right<panel.offsetWidth+8);
 const navTop=document.getElementById('tabBar')?.getBoundingClientRect().top||window.innerHeight;
 const above=top-12,below=Math.min(navTop,window.innerHeight)-bottom-12;
 const opensAbove=panel.scrollHeight>below&&above>below;
 menu.classList.toggle('cn-menu-above',opensAbove);
 panel.style.setProperty('--cn-menu-room',Math.max(120,opensAbove?above:below)+'px');
}
function closeItemMenu(menu){menu.open=false;menu.querySelector('summary').focus({preventScroll:true});}
function selectFiles(afterId=null){state.uploadTarget={groupId:state.groupId,afterId};cue('expand');ui.file.click();}
async function uploadFiles(files,target){
 if(state.busy)return;
 await busy(async()=>{
  status(files.length+'개 파일을 저장하는 중…');
  await window.CaptureStore.addFiles(target.groupId,files,target.afterId);
  return !!await refresh();
 },files.length+'개 자료를 추가했어요.','add');
}
function itemCard(id){return [...ui.items.children].find(card=>card.dataset.itemId===id);}
function editPosition(item){
 const card=itemCard(item.id);
 return card&&{card,top:card.getBoundingClientRect().top};
}
// Preserve the edited card's screen position, not a document scroll offset.
// Late image decoding and changes to the status line can still move the card.
// The next user interaction always takes precedence over layout corrections.
let editAnchor;
function keepEditPosition(card,top){
 editAnchor?.abort();
 if(!card?.isConnected||!state.visible)return;
 const controller=editAnchor=new AbortController();
 const stop=()=>controller.abort();
 function align(){
  if(controller.signal.aborted)return;
  if(!card.isConnected||!state.visible){stop();return;}
  const box=card.getBoundingClientRect(),view=window.visualViewport;
  const start=view?.offsetTop||0,nav=document.getElementById('tabBar')?.getBoundingClientRect();
  const end=Math.min(start+(view?.height||innerHeight),nav?.height?nav.top:innerHeight);
  if(end-start<60)return;
  // A tall photo can become a short strip after cropping or rotating.
  const visible=Math.min(64,box.height/2,(end-start)/2);
  const target=top+box.height<start+visible||top>end-visible?start+12:top;
  const delta=Math.round(box.top-target);
  if(delta)window.scrollBy({top:delta,behavior:'instant'});
 }
 align();
 if(typeof ResizeObserver==='undefined')return;
 const observer=new ResizeObserver(align);
 for(const el of [ui.items,card,ui.status])observer.observe(el);
 for(const type of ['pointerdown','touchstart','wheel','keydown']){
  window.addEventListener(type,stop,{capture:true,passive:true,signal:controller.signal});
 }
 controller.signal.addEventListener('abort',()=>observer.disconnect(),{once:true});
}
// The store touches the parent with the same timestamp. Keep its snapshot
// current for the existing optimistic check when deleting a notebook.
function syncGroupTime(updated){
 const group=state.groups.find(group=>group.id===updated.groupId);
 if(group&&group.updatedAt<updated.updatedAt)group.updatedAt=updated.updatedAt;
}
async function refreshEditedItem(updated,position){
 const index=state.items.findIndex(item=>item.id===updated.id);
 if(index<0)return;
 const previous=state.items[index],card=itemCard(updated.id);
 const returning=position&&card===position.card;
 if(updated.groupId!==previous.groupId||updated.order!==previous.order){
  if(await refresh()&&returning)keepEditPosition(itemCard(updated.id),position.top);
  return;
 }
 state.items[index]=updated;syncGroupTime(updated);
 const matches=itemMatches(updated);
 if(!card||!matches){
  // Keep a matching filter. Clear it only if the edit removed its own result.
  if(returning&&!matches)ui.search.value=state.query='';
  if(Boolean(card)!==matches)renderItems();
  if(returning)keepEditPosition(itemCard(updated.id),position.top);
  return;
 }
 // Rebuilding the whole feed discards the measured heights of every photo above us.
 const host=card.querySelector('.cn-media-host');
 const restoreFocus=card.contains(document.activeElement);
 const {card:replacement,media}=renderItem(updated);
 if(host){
  if(media)media.style.minHeight=host.getBoundingClientRect().height+'px';
  state.observer?.unobserve(host);
 }
 card.replaceWith(replacement);
 if(host)disposeMediaHost(host);
 lock();
 if(restoreFocus)replacement.querySelector('summary').focus({preventScroll:true});
 if(returning)keepEditPosition(replacement,position.top);
 if(media)await mountMedia(media,updated,state.renderSeq);
}
async function replaceImage(file,{itemId,expectedFileId,position}){
 if(state.busy||!state.visible)return;
 try{
  await busy(async()=>{
   status('새 사진을 저장하는 중…');
   let updated;
   try{updated=await window.CaptureStore.replaceImage(itemId,file,{expectedFileId});}
   catch(err){if(err?.name==='CaptureImageConflict'&&state.visible)await refresh();throw err;}
   state.revealed.delete(itemId);state.revealTokens.delete(itemId);
   if(state.visible)await refreshEditedItem(updated,position);
  },'사진을 교체했어요.');
  if(state.visible)window.showToast?.('사진을 교체했어요.');
 }catch(err){if(state.visible)window.showToast?.(errorText(err));}
}
async function onClick(e){
 const b=e.target.closest('button[data-action],.cn-selectable');if(!b||b.disabled)return;const name=b.dataset.action,id=b.dataset.id,item=id?(getItem(id)||(state.viewerItem?.id===id?state.viewerItem:null)):null;
 const menu=b.closest('.cn-item-menu');if(menu)closeItemMenu(menu);
 try{
  // Leaving a field can start an asynchronous save just before the next click.
  if(b.classList.contains('cn-selectable')&&selectedMemo()?.element===b)return;
  const pending=[sentenceDrafts.get(id)?.pending,memoWrites.get(item)?.pending,titleWrites.get(item)?.pending].filter(Boolean);
  if(pending.length)await Promise.all(pending);
  if(name==='touch-format'){
   if(ui.touch.active&&!id)ui.touch.disable();
   else ui.touch.enable();
   return;
  }
  if(name==='group'){
   if(state.groupId!==id||state.loadFailed){
    state.groupId=id;
    if(await refresh()&&state.visible&&state.groupId===id)window.playSound?.('tap');
   }
   return;
  }
  if(name==='mode-feed'||name==='mode-list'){
   const mode=name==='mode-feed'?'feed':'list';
   if(mode===state.mode)return;
   state.mode=mode;renderItems();cue('toggle');
   return;
  }
  if(name==='preset-settings'){window.CapturePresets.open();return;}
  if(name==='upload-bottom'){selectFiles();return;}
  if(name==='insert-files'){selectFiles(id);return;}
  if(name==='reorder-groups'){groupOrderDialog();return;}
  if(name==='new-group'){groupDialog();return;}if(name==='rename-group'){groupDialog(state.groups.find(g=>g.id===state.groupId));return;}if(name==='delete-group'){deleteGroupDialog();return;}
  if(name==='sentence-bottom'||name==='insert-sentence'){sentenceDialog(null,name==='insert-sentence'?id:null);return;}
  if(name==='edit-sentence'&&item?.sentence){
   if(sentenceDrafts.has(id)){sentenceEditors.get(b.closest('.cn-item').querySelector('.cn-sentence-text'))?.edit();return;}
   sentenceDialog(item);return;
  }
  if(name==='new-note'||name==='insert-note'){noteDialog(null,name==='insert-note'?id:null);return;}
  if(name==='edit-title'&&item){editItemInline(item,b,'title');return;}
  if(name==='edit-memo'&&item){editItemInline(item,b,isMemo(item)?'text':'caption');return;}
  if(name==='edit-item'&&item){if(isMemo(item))noteDialog(item);else fileDialog(item);return;}
  if(name==='reveal-image'&&item){await toggleReveal(item);return;}
  if(name==='edit-image'&&item){await editImage(item);return;}
  if(name==='replace-image'&&item?.kind==='image'&&!item.sentence&&!state.busy){
   state.replaceTarget={itemId:item.id,expectedFileId:item.editedFileId||item.fileId,position:editPosition(item)};
   cue('expand');ui.replaceFile.click();return;
  }
  if(name==='view'&&item){openViewer(item);return;}
  if((name==='up'||name==='down')&&item){
   await busy(async()=>{
    await window.CaptureStore.reorderItem(item.id,name==='up'?-1:1);
    if(!await refresh()||!state.visible)return;
    const moved=getItem(item.id);
    if(moved&&moved.order!==item.order)window.playSound?.(name==='up'?'navUp':'navDown');
   });
   return;
  }
  if(name==='move'&&item){moveDialog(item);return;}if(name==='delete-item'&&item){deleteItemDialog(item);return;}if(name==='download'&&item){await downloadItem(item);return;}
  if(name==='export'){await busy(async()=>{status('캡처 백업을 만드는 중…');const blob=await window.CaptureStore.exportArchive();downloadBlob(blob,'캡처노트-백업-'+new Date().toISOString().slice(0,10)+'.json');},'캡처 백업 파일을 저장했어요.');return;}
  if(name==='restore'){cue('expand');ui.restore.click();return;}
 }catch(err){/* busy() has already shown the recoverable failure. */}
}
function makeField(spec){const wrap=node('div','cn-field');const label=node('label','cn-field-label',spec.label);const input=node(spec.type==='textarea'?'textarea':spec.type==='select'?'select':'input');input.name=spec.name;input.id='cnField-'+spec.name;label.htmlFor=input.id;if(spec.type==='textarea'){input.rows=spec.rows||5;input.enterKeyHint='enter';}else if(spec.type!=='select')input.type='text';if(spec.required)input.required=true;if(spec.maxLength)input.maxLength=spec.maxLength;if(spec.options)for(const option of spec.options){const o=node('option','',option.label);o.value=option.value;input.append(o);}input.value=spec.value||'';if(spec.placeholder)input.placeholder=spec.placeholder;wrap.append(label,input);return wrap;}
function showDialog(config){
 if(ui.editor.open)return;
 const position=config.editing&&editPosition(config.editing);
 ui.editor.replaceChildren();const form=node('form','cn-editor-form');form.method='dialog';const title=node('h3','cn-dialog-title',config.title);title.id='cnEditorTitle';form.append(title);if(config.description)form.append(node('p','cn-dialog-description',config.description));for(const field of config.fields||[])form.append(makeField(field));const error=node('p','cn-dialog-error');error.setAttribute('role','alert');const actions=node('div','cn-dialog-actions');const cancel=node('button','cn-button cn-outline','취소');cancel.type='button';const submit=node('button','cn-button '+(config.danger?'cn-danger-solid':'cn-primary'),config.submitLabel||'저장');submit.type='submit';actions.append(cancel,submit);form.append(error,actions);ui.editor.append(form);
 config.controls?.(form,error);
 cancel.addEventListener('click',()=>{ui.editor.close();cue('esc');});form.addEventListener('submit',async e=>{e.preventDefault();if(state.editorBusy||!form.reportValidity())return;const values=Object.fromEntries(new FormData(form)),controls=[...form.querySelectorAll('input:enabled,textarea:enabled,select:enabled,button:enabled')];error.textContent='';state.editorBusy=true;form.setAttribute('aria-busy','true');controls.forEach(control=>control.disabled=true);try{
  const result=await config.onSubmit(values);ui.editor.close();
  if(config.editing){
   if(!state.visible||state.groupId!==config.editing.groupId)return;
   await refreshEditedItem(result,position);
   if(!state.visible||state.groupId!==config.editing.groupId)return;
  }else{
   if(!await refresh())return;
   if(state.visible)config.afterRefresh?.(result);
  }
  if(config.success&&config.danger){status(config.success);if(state.visible)window.playSound?.('delete');}
  else if(config.success)saved(config.success,config.sound);
 }catch(err){if(err?.name==='CaptureDeleteConflict'||err?.name==='CaptureImageConflict')await refresh();error.textContent=errorText(err);cue('error');}finally{state.editorBusy=false;form.setAttribute('aria-busy','false');controls.forEach(control=>control.disabled=false);if(!ui.editor.open)ui.editor.replaceChildren();}});
 form.addEventListener('keydown',e=>{if(e.key==='Enter'&&(e.ctrlKey||e.metaKey)&&!e.isComposing&&e.keyCode!==229){e.preventDefault();form.requestSubmit();}});
 // showModal focuses the first field synchronously. Never refocus over a later selection.
 ui.editor.showModal();
 cue(config.fields?.some(field=>field.type!=='select')?'memo':'expand');
}
function groupOrderDialog(){
 const original=state.groups.map(g=>g.id);
 const ordered=state.groups.slice();
 showDialog({
  title:'목록 순서 변경',success:'목록 순서를 저장했어요.',
  controls(form,error){
   const list=node('ol','cn-group-order');
   error.before(list);
   function update(){
    [...list.children].forEach((row,index)=>{
     row.querySelector('.cn-order-position').textContent=index+1;
     row.querySelector('.cn-order-up').disabled=index===0;
     row.querySelector('.cn-order-down').disabled=index===ordered.length-1;
    });
   }
   for(const group of ordered){
    const row=node('li','cn-order-row');
    if(group.id===state.groupId)row.setAttribute('aria-current','true');
    row.append(node('span','cn-order-position'),node('span','cn-order-name',group.name));
    for(const [direction,step,arrow,label] of [['up',-1,'↑','위로'],['down',1,'↓','아래로']]){
     const button=node('button','cn-button cn-icon cn-order-'+direction,arrow);
     button.type='button';button.setAttribute('aria-label',group.name+' '+label+' 이동');
     button.addEventListener('click',()=>{
      const index=ordered.indexOf(group),target=index+step;
      if(!ordered[target])return;
      const other=list.children[target];
      ordered.splice(index,1);ordered.splice(target,0,group);
      if(step<0)other.before(row);else other.after(row);
      update();
      const focus=button.disabled?row.querySelector('button:enabled'):button;
      focus.focus({preventScroll:true});
      row.scrollIntoView({block:'nearest',behavior:'instant'});
      cue(step<0?'navUp':'navDown',.75);
     });
     row.append(button);
    }
    list.append(row);
   }
   update();
  },
  onSubmit:async()=>{
   try{await window.CaptureStore.reorderGroups(ordered.map(g=>g.id),original);}
   catch(err){await refresh();throw err;}
  }
 });
}
function groupDialog(group){showDialog({title:group?'목록 이름 변경':'새 목록 만들기',fields:[{name:'name',label:'목록 이름',required:true,maxLength:100,value:group?.name||'',placeholder:'예: 영어 독해, 시험 오답 모음'}],submitLabel:group?'변경':'만들기',sound:group?'memoSave':'add',success:group?'목록 이름을 변경했어요.':'새 목록을 만들었어요.',onSubmit:async v=>{if(group)await window.CaptureStore.renameGroup(group.id,v.name);else{const added=await window.CaptureStore.createGroup(v.name);state.groupId=added.id;}}});}
function setSentenceSize(element,size){
 const normal=window.CaptureStore.sentenceSizes.normal;
 element.style.setProperty('--cn-size',(size??normal)/normal);
}
// The sentence body and the optional memo beneath it have independent styles.
const sentenceEditors=new WeakMap();
function sentenceStyle(item){
 return {memoSize:item?.sentenceSize??(item?100:40),memoBold:item?.sentenceBold??false,memoRuns:item?.sentenceRuns??[],memoTables:item?.sentenceTables??[]};
}
function sentencePatch(text,style){
 return {text,sentenceSize:style.memoSize,sentenceBold:style.memoBold,sentenceRuns:style.memoRuns,sentenceTables:style.memoTables};
}
function sameSentence(draft,item){
 return draft.text===item.text&&JSON.stringify(draft.style??sentenceStyle(draft.expected))===JSON.stringify(sentenceStyle(item));
}
function paintSentence(element,text,style){
 setSentenceSize(element,style.memoSize);
 renderMemo(element,text,style);
}
// Pasting multi-line text can create a DIV for each line even in plaintext-only
// hosts. A single BR in such a block is the browser's empty-line placeholder.
function readSentenceBlocks(parent,grids,base=0){
 let value='',previousBlock=false;
 for(const child of parent.childNodes){
  if(child.nodeType===Node.TEXT_NODE){
   if(previousBlock&&child.data)value+='\n';
   value+=child.data;previousBlock=false;continue;
  }
  if(child.nodeName==='BR'){
   if(child.nextSibling)value+='\n';
   continue;
  }
  const block=child.nodeName==='DIV'||child.nodeName==='P';
  if(child.previousSibling&&(block||previousBlock))value+='\n';
  if(child.classList?.contains('cn-table-wrap')){
   const start=base+value.length;
   value+=child.textContent;
   grids.push({wrap:child,start,end:base+value.length});
  }else value+=readSentenceBlocks(child,grids,base+value.length);
  previousBlock=block;
 }
 return value;
}
// Keyboard layouts can report Hangul characters for the same physical keys.
function historyKey(e){
 if(!(e.ctrlKey||e.metaKey)||e.altKey||e.isComposing||e.keyCode===229)return;
 const key=e.key.toLowerCase();
 if(e.code==='KeyZ'||key==='z'||key==='ㅋ')return e.shiftKey?'redo':'undo';
 if(e.code==='KeyY'||key==='y'||key==='ㅛ')return 'redo';
}
function snapshot(text,style,start,end=start){
 // Formatting operations replace memoRuns, so snapshots can share old arrays.
 return {text,style:{...style},start,end};
}
function editHistory(){
 const past=[],future=[];
 let group=null,time=0;
 function push(before,after,kind){
  if(before.text===after.text&&JSON.stringify(before.style)===JSON.stringify(after.style))return;
  const last=past.at(-1),now=performance.now();
  // A drag or an IME composition is one edit. Combine uninterrupted typing
  // but keep each shortcut, paste and selection replacement independent.
  if(kind&&last&&kind===group&&(typeof kind==='object'||
     (now-time<850&&before.start===before.end&&last.after.end===before.start))){
   last.after=after;
  }else{
   past.push({before,after});
   if(past.length>80)past.shift();
  }
  future.length=0;group=kind;time=now;return true;
 }
 function step(direction){
  const undo=direction==='undo',entry=(undo?past:future).pop();
  group=null;
  if(!entry)return;
  cue(direction,.8);
  (undo?future:past).push(entry);
  return undo?entry.before:entry.after;
 }
 return {push,step,clear(){past.length=future.length=0;group=null;}};
}
function fieldHistory(input,controls,restore,current){
 const history=editHistory();
 let composition=null;
 input.addEventListener('compositionstart',()=>{composition={};});
 input.addEventListener('compositionend',()=>{composition=null;});
 function move(direction){
  const state=history.step(direction);
  if(state)return restore(state);
 }
 function keydown(e){
  const direction=historyKey(e);
  if(!direction||composition)return;
  e.preventDefault();e.stopPropagation();move(direction);
 }
 input.addEventListener('keydown',keydown);
 controls.addEventListener('keydown',keydown);
 input.addEventListener('beforeinput',e=>{
  if(!e.cancelable||e.defaultPrevented||composition||e.isComposing)return;
  if(e.inputType==='historyUndo'||e.inputType==='historyRedo'){
   e.preventDefault();move(e.inputType==='historyUndo'?'undo':'redo');
  }else if(e.inputType==='insertLineBreak'||e.inputType==='insertParagraph'){
   const before=current();
   const next=before&&numberedBreak(before);
   if(!next)return;
   e.preventDefault();
   history.push(before,next);
   restore(next,false);
  }
 });
 function typed(before,after,e){
  const kind=/^(insertText|deleteContentBackward|deleteContentForward)$/.test(e.inputType)?e.inputType:null;
  history.push(before,after,composition||kind);
 }
 return {...history,typed,move};
}
function sentenceRange(input,length){
 const sel=window.getSelection();
 if(!sel?.rangeCount||!input.contains(sel.anchorNode)||!input.contains(sel.focusNode))return;
 const range=sel.getRangeAt(0),prefix=document.createRange();
 prefix.selectNodeContents(input);prefix.setEnd(range.startContainer,range.startOffset);
 const start=Math.min(length,prefix.toString().length);
 return {start,end:Math.min(length,start+range.toString().length)};
}
// A plaintext-only editor renders the selected ranges in place, without
// accepting pasted markup. Never replace its DOM during native composition.
function sentenceBody(item){
 const recovered=sentenceDrafts.get(item.id);
 if(recovered?.recovered&&sameSentence(recovered,item))sentenceDrafts.delete(item.id);
 const body=node('div','cn-sentence-body'),field=node('div','cn-writing');
 const input=node('div','cn-sentence-text');
 input.tabIndex=0;
 input.setAttribute('role','textbox');input.setAttribute('aria-multiline','true');
 input.dataset.id=item.id;
 const prior=sentenceDrafts.get(item.id);
 let text=prior?.text??item.text,style={...(prior?.style||sentenceStyle(item))};
 const error=node('p','cn-inline-error'),actions=node('div','cn-inline-actions');
 const clear=node('button','cn-text-button cn-sentence-clear','비우기');
 const cancel=node('button','cn-button cn-small cn-quiet','취소');
 const save=node('button','cn-button cn-small cn-primary','저장');
 input.enterKeyHint='enter';input.setAttribute('aria-placeholder','문장을 입력하세요.');
 input.setAttribute('aria-label','문장 바로 편집');
 input.setAttribute('aria-description','두 번 누르거나 Enter 또는 F2로 편집합니다. 다른 곳을 누르면 저장되고 Esc로 취소합니다.');
 input.setAttribute('data-no-clear','');
 error.setAttribute('role','alert');
 save.type=cancel.type=clear.type='button';
 clear.tabIndex=-1;
 field.append(input);actions.append(clear,cancel,save);body.append(field,error,actions);
 function paint(){
  // Plaintext-only hosts use one extra trailing newline as the empty final line.
  paintSentence(input,text.endsWith('\n')?text+'\n':text,style);
 }
 function change(){
  let draft=sentenceDrafts.get(item.id);
  if(!draft){draft={expected:{...item}};sentenceDrafts.set(item.id,draft);}
  Object.assign(draft,{text,style:{...style},error:'',recovered:false});
  if(!draft.pending&&sameSentence(draft,item))sentenceDrafts.delete(item.id);
  sync();
 }
 const history=fieldHistory(input,actions,(entry,autoSave=true)=>{
  const saved=autoSave&&!sentenceDrafts.has(item.id);
  beforeEdit=null;
  text=entry.text;style={...entry.style};
  if(!ui.touch.active)input.focus({preventScroll:true});
  paint();reselectMemo(input,entry.start,entry.end);change();
  if(saved)return commit(false);
 },()=>{
  const range=sentenceRange(input,text.length);
  if(range)return snapshot(text,style,range.start,range.end);
 });
 sentenceEditors.set(input,{
  edit,move:history.move,
  get text(){return text;},
  get style(){return style;},
  table(before,next){
   if(!history.push(before,next))return;
   text=next.text;style={...next.style};beforeEdit=null;
   paint();change();
   return commit();
  },
  get length(){return text.length;},
  format(start,end,command){
   const onlyFormatting=text===item.text&&start!==end;
   const before=snapshot(text,style,start,end);
   const next=formatDraft(text,style,start,end,command,-1,window.CaptureStore.sentenceSizes.initial);
   text=next.text;
   if(history.push(before,snapshot(text,style,next.start,next.end)))cue('format');
   paint();reselectMemo(input,next.start,next.end);change();
   return onlyFormatting?commit(false):null;
  }
 });
 function applyLine(command){
  const range=sentenceRange(input,text.length);
  if(range)sentenceEditors.get(input).format(range.start,range.end,command);
 }
 function setEditing(active){
  input.contentEditable=active?'plaintext-only':'false';
  input.setAttribute('aria-readonly',String(!active));
  input.title=active?'':'두 번 눌러 문장 수정';
  body.classList.toggle('cn-editing',active);
 }
 setEditing(false);
 function edit(offset){
  if(ui.touch.active)return;
  if(input.isContentEditable){input.focus();return;}
  // Re-focus inside the tap so WebKit can open its keyboard even when
  // the read-only element already held focus from the first tap.
  if(document.activeElement===input)input.blur();
  setEditing(true);
  if(!actions.querySelector('.cn-prefix-tools')){
   const tool=tableButton(()=>{
    const range=sentenceRange(input,text.length)||{start:text.length,end:text.length};
    ui.cardTable({element:input,item,...range});
   });
   actions.prepend(outlineButtons(applyLine),tool);
  }
  input.focus({preventScroll:true});
  const pos=Math.min(offset??text.length,text.length);
  reselectMemo(input,pos,pos);
 }
 function sync(){
  const draft=sentenceDrafts.get(item.id);
  error.textContent=draft?.error||(draft?.recovered?'저장 전 문장을 불러왔어요. 확인 후 저장해 주세요.':'');
  error.classList.toggle('cn-draft-notice',!!draft?.recovered&&!draft.error);
  actions.classList.toggle('cn-dirty',!!draft);
  clear.disabled=!text;
  input.classList.toggle('cn-blank',!text);
  input.setAttribute('aria-invalid',String(!!draft?.error));
 }
 paint();sync();
 let beforeEdit=null;
 input.addEventListener('beforeinput',e=>{
  if(!e.defaultPrevented)beforeEdit=sentenceRange(input,text.length);
 });
 input.addEventListener('input',event=>{
  const blocks=input.querySelector('div,p,br');
  const grids=[];
  const raw=blocks||style.memoTables?.length?readSentenceBlocks(input,grids):input.textContent;
  const value=blocks?raw:raw.replace(/\n$/,'');
  const next=tables.readLines(value,grids);
  const caret=next.length-text.length+(beforeEdit?.end??text.length);
  const prior=snapshot(text,style,beforeEdit?.start??text.length,beforeEdit?.end);
  // The rendered grids provide exact offsets, even across several lines.
  // Only the font runs need the ordinary text-edit adjustment here.
  style.memoTables=[];
  rebaseMemo(style,text,next,beforeEdit);
  style.memoTables=grids.map(({wrap,start,end})=>({...tables.rangeOf(wrap),start,end}));
  beforeEdit=null;text=next;change();
  if(blocks&&!event.isComposing){
   paint();
   const pos=Math.max(0,Math.min(caret,text.length));
   reselectMemo(input,pos,pos);
  }
  const range=sentenceRange(input,text.length);
  history.typed(prior,snapshot(text,style,range?.start??text.length,range?.end),event);
 });
 input.addEventListener('blur',e=>{
  if(input.isContentEditable&&!input.contains(e.relatedTarget)&&selectedMemo()?.element!==input)paint();
 });
 function revert(){
  dismissFormatSelection(input);
  const draft=sentenceDrafts.get(item.id);
  if(draft?.pending)return;
  cue('esc');
  sentenceDrafts.delete(item.id);
  history.clear();beforeEdit=null;
  text=item.text;style=sentenceStyle(item);paint();sync();
  if(body.contains(document.activeElement))document.activeElement.blur();
  if(draft?.conflict)refresh();
 }
 // Format and history commands have already played their own feedback.
 function commit(sound='memoSave'){
  const draft=sentenceDrafts.get(item.id);
  if(!draft)return true;
  if(draft.pending)return draft.pending;
  // Edits made during a write must be based on the result of that write.
  draft.pending=(async()=>{
   while(!sameSentence(draft,draft.expected)){
    const updated=await window.CaptureStore.updateSentence(item.id,sentencePatch(draft.text,draft.style||sentenceStyle(draft.expected)),{expected:draft.expected});
    draft.expected=updated;syncGroupTime(updated);
    const live=getItem(item.id);
    if(live&&isTextSentence(live)){
     Object.assign(live,updated);
     if(!updated.sentenceBold)delete live.sentenceBold;
     if(!updated.sentenceRuns)delete live.sentenceRuns;
     if(!updated.sentenceTables)delete live.sentenceTables;
    }
   }
   sentenceDrafts.delete(item.id);
   if(state.visible&&state.groupId===item.groupId){
    if(state.query&&!itemMatches(draft.expected)&&body.isConnected)renderItems();
    saved('문장을 저장했어요.',sound,input);
   }
   return true;
  })().catch(err=>{
   cue('error');draft.error=errorText(err);draft.conflict=err?.name==='CaptureSentenceConflict';
   if(!body.isConnected)status(draft.error,true);
   return false;
  }).finally(()=>{
   draft.pending=null;
   if(body.isConnected)sync();
   else if(state.visible&&state.groupId===item.groupId){
    // Switching view while saving should not take focus from the next card.
    const card=[...ui.items.children].find(c=>c.dataset.itemId===item.id);
    const displayed=card?.querySelector('.cn-sentence-body');
    if(displayed&&!displayed.contains(document.activeElement))displayed.replaceWith(sentenceBody(getItem(item.id)));
   }
  });
  return draft.pending;
 }
 // Cancel must run before focus leaves the field. Preventing pointerdown
 // would also suppress the click generated by a tap in mobile WebKit.
 actions.addEventListener('mousedown',event=>event.preventDefault());
 clear.addEventListener('click',()=>{
  edit();
  const range=sentenceRange(input,text.length);
  const prior=snapshot(text,style,range?.start??text.length,range?.end);
  text='';style.memoRuns=[];style.memoTables=[];paint();change();
  if(history.push(prior,snapshot(text,style,0)))cue('delete',.7);
 });
 cancel.addEventListener('click',revert);
 async function finishEditing(){
  // A format-only change may already have completed its automatic write.
  const selection=selectedMemo();
  setEditing(false);
  if(await commit()&&!input.isContentEditable)dismissFormatSelection(input,selection);
 }
 function saveAndBlur(){
  // Only explicit saves should keep the card in view. Focusout can mean
  // the learner has already moved to another sentence.
  const position=editPosition(item);
  if(input.isContentEditable&&body.contains(document.activeElement))document.activeElement.blur();
  else finishEditing();
  if(position)keepEditPosition(position.card,position.top);
 }
 save.addEventListener('click',saveAndBlur);
 body.addEventListener('focusout',e=>{
  if(input.isContentEditable&&!body.contains(e.relatedTarget))finishEditing();
 });
 input.addEventListener('keydown',e=>{
  if(e.target!==input||e.isComposing||e.keyCode===229)return;
  if(!input.isContentEditable){
   if(!e.ctrlKey&&!e.metaKey&&!e.altKey&&(e.key==='Enter'||e.key==='F2')){
    e.preventDefault();edit();
   }else if(sentenceDrafts.has(item.id)){
    if(e.key==='Escape'){e.preventDefault();revert();}
    if(e.key==='Enter'&&(e.ctrlKey||e.metaKey)){e.preventDefault();finishEditing();}
   }
   return;
  }
  const command=outlineShortcut(e);
  if(command){e.preventDefault();applyLine(command);return;}
  if(e.key==='Escape'){e.preventDefault();revert();}
  if(e.key==='Enter'&&(e.ctrlKey||e.metaKey)){e.preventDefault();saveAndBlur();}
 });
 return body;
}
function sizeControls({limits,initial,name,id,onChange}){
 const {min,max,step,initial:defaultSize}=limits;
 const slider=node('input'),amount=node('output','cn-size-value');
 slider.type='range';slider.id=id;slider.name=name;
 slider.min=min;slider.max=max;slider.step=step;slider.value=initial;
 const label=node('label','cn-field-label','글자 크기');
 label.htmlFor=slider.id;amount.setAttribute('for',slider.id);
 const row=node('div','cn-size-row'),header=node('div','cn-size-header');
 function button(symbol,description,getSize){
  const b=node('button','cn-size-button',symbol);
  b.type='button';b.setAttribute('aria-label',description);b.title=description;
  b.addEventListener('click',()=>{slider.value=getSize();update();});
  return b;
 }
 const smaller=button('−','글자 작게',()=>slider.valueAsNumber-step);
 const larger=button('＋','글자 크게',()=>slider.valueAsNumber+step);
 const reset=button('기본값','기본 크기 '+defaultSize+'%로 되돌리기',()=>defaultSize);
 header.append(label,amount,reset);
 row.append(smaller,slider,larger);
 function sync(){
  const value=slider.valueAsNumber;
  amount.value=value+'%';slider.setAttribute('aria-valuetext',amount.value);
  smaller.disabled=value===min;larger.disabled=value===max;
 }
 function update(event){sync();onChange(slider.valueAsNumber,event);}
 slider.addEventListener('input',update);
 return {header,row,slider,update,sync};
}
// A memo stores only the ranges that differ from its base style.
function memoSegments(style,length){
 const segments=[];
 let at=0;
 function gap(end){
  if(at<end)segments.push({start:at,end,size:style.memoSize,bold:style.memoBold});
 }
 for(const run of style.memoRuns){gap(run.start);segments.push(run);at=run.end;}
 gap(length);
 return segments;
}
function compactRuns(style,segments){
 const runs=[];
 for(const {start,end,size,bold} of segments){
  if(end<=start||size===style.memoSize&&bold===style.memoBold)continue;
  const prev=runs[runs.length-1];
  if(prev&&prev.end===start&&prev.size===size&&prev.bold===bold)prev.end=end;
  else runs.push({start,end,size,bold});
 }
 style.memoRuns=runs;
}
function selectionStyle(style,text,start,end){
 // Line breaks between equally formatted items have no visible weight.
 const selected=start===end?[]:memoSegments(style,text.length).filter(run=>
  run.start<end&&run.end>start&&/[^\n]/.test(text.slice(Math.max(run.start,start),Math.min(run.end,end))));
 if(!selected.length)return {size:style.memoSize,bold:style.memoBold};
 return {size:selected[0].size,bold:selected.every(run=>run.bold)};
}
function formatMemo(style,text,start,end,command){
 const {min,max,step}=window.CaptureStore.memoSizes;
 const bold=command==='bold'&&!selectionStyle(style,text,start,end).bold;
 function adjusted(size){
  if(typeof command==='number')return command;
  return Math.min(max,Math.max(min,size+(command==='larger'?step:-step)));
 }
 const change=run=>command==='bold'?{...run,bold}:{...run,size:adjusted(run.size)};
 if(start===end){
  if(command==='bold')style.memoBold=bold;
  else style.memoSize=adjusted(style.memoSize);
  compactRuns(style,style.memoRuns.map(change));
  return;
 }
 const result=[];
 for(const run of memoSegments(style,text.length)){
  if(run.end<=start||run.start>=end){result.push(run);continue;}
  if(run.start<start)result.push({...run,end:start});
  result.push(change({...run,start:Math.max(start,run.start),end:Math.min(end,run.end)}));
  if(run.end>end)result.push({...run,start:end});
 }
 compactRuns(style,result);
}
// Preserve formatting on both sides of a typed, pasted, or deleted range.
function rebaseMemo(style,before,after,selection){
 if(before===after||!style.memoRuns.length&&!style.memoTables?.length)return;
 let start=0,oldEnd=before.length,newEnd=after.length;
 const limit=selection?.start??Math.min(oldEnd,newEnd);
 while(start<limit&&start<newEnd&&before[start]===after[start])start++;
 while(oldEnd>start&&newEnd>start&&before[oldEnd-1]===after[newEnd-1]){oldEnd--;newEnd--;}
 const lowSurrogate=c=>/[\uDC00-\uDFFF]/.test(c);
 if(start&&(lowSurrogate(before[start])||lowSurrogate(after[start])))start--;
 if(lowSurrogate(before[oldEnd])||lowSurrogate(after[newEnd])){oldEnd++;newEnd++;}
 const delta=after.length-before.length,rebased=[];
 tables.rebase(style,after,start,oldEnd,delta);
 for(const run of style.memoRuns){
  if(run.start<start)rebased.push({...run,end:Math.min(start,run.end)});
  if(run.start<=start&&run.end>=oldEnd&&(start>run.start||oldEnd>start)&&start<run.end)
   rebased.push({...run,start,end:newEnd});
  // Text typed just after a list marker (or at the end of its line)
  // inherits the preset. Enter starts a fresh, unformatted line.
  if(start===oldEnd&&run.end===start&&(start===before.length||before[start]==='\n')){
   const line=before.slice(before.lastIndexOf('\n',start-1)+1,start);
   const addition=after.slice(start,newEnd).split('\n',1)[0];
   if(addition&&lineMarker(line))rebased.push({...run,start,end:start+addition.length});
  }
  if(run.end>oldEnd)rebased.push({...run,start:Math.max(run.start,oldEnd)+delta,end:run.end+delta});
 }
 compactRuns(style,rebased);
}
function renderMemo(element,text,style){
 element.style.setProperty('--cn-memo-scale',style.memoSize/window.CaptureStore.memoSizes.normal);
 const title=element.matches('.cn-title-button,.cn-title-preview');
 const weight=bold=>title?(bold?'900':'600'):(bold?'750':'400');
 element.style.setProperty('--cn-memo-weight',weight(style.memoBold));
 const fragment=document.createDocumentFragment();
 // Keep the literal space width for asterisks and unmarked indents.
 function appendText(parent,start,end){
  const part=text.slice(start,end);
  let at=0;
  for(const m of part.matchAll(/^ {1,4}(?=\S)/gm)){
   const pos=start+m.index;
   if(pos&&text[pos-1]!=='\n')continue;
   const marker=window.CapturePresets.markerInfo(text.slice(pos));
   if(!marker||marker.plainIndent)continue;
   if(at<m.index)parent.append(part.slice(at,m.index));
   parent.append(node('span','cn-outline-indent',m[0]));
   at=m.index+m[0].length;
  }
  parent.append(part.slice(at));
 }
 let index=0;
 function paint(parent,from,to){
  let at=from;
  while(index<style.memoRuns.length){
   const {start,end,size,bold}=style.memoRuns[index];
   if(start>=to)break;
   if(end<=from){index++;continue;}
   if(start>at)appendText(parent,at,start);
   const span=node('span','cn-memo-run');
   appendText(span,Math.max(start,at),Math.min(to,end));
   span.style.fontSize=size/style.memoSize+'em';
   span.style.fontWeight=weight(bold);
   parent.append(span);at=end;
   if(end>to)break;
   index++;
  }
  if(at<to)appendText(parent,at,to);
 }
 if(style.memoTables?.length)tables.render(fragment,text,style.memoTables,paint);
 else paint(fragment,0,text.length);
 element.replaceChildren(fragment);
}
// Presets change complete lines. The marker is editable text, and the size
// and weight are normal saved runs, independent of future preset changes.
function outlineShortcut(e){
 if(!e.altKey||e.ctrlKey||e.metaKey||e.shiftKey||e.isComposing||e.keyCode===229)return;
 if(e.code==='KeyR'||e.key==='ㄱ'||e.key.toLowerCase()==='r')return {slot:4};
 const digit=/^(?:Digit|Numpad)(\d)$/.exec(e.code)?.[1]||e.key;
 const slot=window.CapturePresets.keys.indexOf(digit)+1;
 if(slot)return {slot};
}
function lineMarker(line){
 return window.CapturePresets.markerInfo(line)?.prefix||'';
}
// Enter at the end of a numbered item continues the list. Enter on an
// empty item removes its prefix. Keep both edits atomic for Ctrl+Z.
function numberedBreak({text,style,start,end}){
 if(start!==end||!start||end<text.length&&text[end]!=='\n'||tables.at(style,start))return;
 const first=text.lastIndexOf('\n',start-1)+1;
 const line=text.slice(first,start);
 const marker=window.CapturePresets.markerInfo(line);
 if(!marker?.number)return;
 const empty=line.length===marker.prefix.length;
 const from=empty?first:start;
 const addition=empty?'':'\n'+marker.indent+(marker.number+1)+'. ';
 const caret=from+addition.length;
 const runs=[];
 for(const run of style.memoRuns){
  if(run.start<from)runs.push({...run,end:Math.min(run.end,from)});
 }
 if(!empty){
  const format=selectionStyle(style,text,first,first+1);
  runs.push({start:from+1,end:caret,...format});
 }
 const shift=caret-end;
 for(const run of style.memoRuns){
  if(run.end>end)runs.push({...run,start:Math.max(run.start,end)+shift,end:run.end+shift});
 }
 const next=snapshot(text.slice(0,from)+addition+text.slice(end),style,caret);
 tables.rebase(next.style,next.text,from,end,shift);
 compactRuns(next.style,runs);
 return next;
}
function plainPreset(preset){
 return preset&&!preset.marker&&!preset.indent&&!preset.delta&&!preset.bold;
}
function outlineLines(text,style,start,end,slot,maxLength,initialSize){
 const preset=slot&&window.CapturePresets.read()[slot-1];
 const reset=plainPreset(preset);
 const {min,max}=window.CaptureStore.memoSizes;
 const size=reset?initialSize:Math.min(max,Math.max(min,style.memoSize+(preset?.delta||0)));
 const first=start?text.lastIndexOf('\n',start-1)+1:0;
 const numbered=preset?.marker===window.CapturePresets.numbered;
 const shifts=[];
 const indent=preset?' '.repeat(preset.indent):'';
 let number=1;
 if(numbered&&first){
  const previous=text.slice(text.lastIndexOf('\n',first-2)+1,first-1);
  const marker=window.CapturePresets.markerInfo(previous);
  if(marker?.number&&marker.indent===indent)number=marker.number+1;
 }
 // A selection ending exactly at the next line's start excludes that line.
 const stop=end>start&&text[end-1]==='\n'?end-1:end;
 let at=first,offset=0,runIndex=0,from=0;
 const parts=[],runs=[],positions=[start,end];
 // Copy unaffected runs, splitting at line boundaries and shifting UTF-16
 // offsets by the cumulative change in prefix lengths.
 function copy(until){
  parts.push(text.slice(from,until));
  while(runIndex<style.memoRuns.length){
   const run=style.memoRuns[runIndex];
   if(run.start>=until)break;
   if(run.end>from)runs.push({...run,start:Math.max(from,run.start)+offset,end:Math.min(until,run.end)+offset});
   if(run.end>until)break;
   runIndex++;
  }
 }
 while(at<=stop){
  const newline=text.indexOf('\n',at),to=newline<0?text.length:newline;
  const line=text.slice(at,to),old=lineMarker(line);
  if(!tables.at(style,at)&&(preset?(reset||start===end||line.trim()):old)){
   const marker=numbered?number+'.':preset?.marker;
   const prefix=indent+(marker?marker+' ':'');
   if(numbered)number++;
   const cut=old.length||line.length-line.trimStart().length;
   const next=prefix+line.slice(cut),delta=next.length-line.length;
   copy(at);
   parts.push(next);
   if(preset)runs.push({start:at+offset,end:at+offset+next.length,size,bold:preset.bold});
   for(let i=0;i<2;i++){
    const pos=i?end:start;
    if(pos>to)positions[i]+=delta;
    else if(pos>=at)positions[i]=at+offset+prefix.length+Math.max(0,pos-at-cut);
   }
   if(delta)shifts.push({at,delta});
   from=to;offset+=delta;
  }
  at=to+1;
 }
 copy(text.length);
 const value=parts.join('');
 if(maxLength>=0&&value.length>maxLength){
  window.showToast?.('말머리를 포함해 '+maxLength+'자까지 입력할 수 있어요.');
  return null;
 }
 // Reset the base for a whole field (including an empty one) so subsequent
 // typing stays plain. A partial reset must leave the other lines intact.
 if(style.memoTables?.length){
  let shift=0,index=0;
  style.memoTables=style.memoTables.map(table=>{
   const {start,end}=table;
   while(index<shifts.length&&shifts[index].at<start)shift+=shifts[index++].delta;
   return {...table,start:start+shift,end:end+shift};
  });
 }
 if(reset&&first===0&&from===text.length&&!style.memoTables?.length){
  style.memoSize=initialSize;style.memoBold=false;
 }
 compactRuns(style,runs);
 return {text:value,start:positions[0],end:positions[1]};
}
function formatDraft(text,style,start,end,command,maxLength,initialSize=window.CaptureStore.memoSizes.initial){
 if(command?.slot!==undefined)return outlineLines(text,style,start,end,command.slot,maxLength,initialSize);
 formatMemo(style,text,start,end,command);
 return {text,start,end};
}
function updateOutlineButtons(group){
 const presets=window.CapturePresets.read();
 for(const b of group.querySelectorAll('button[data-outline]')){
  const slot=Number(b.dataset.outline);
  if(!slot)continue;
  const preset=presets[slot-1];
  const {marker,indent,delta,bold}=preset;
  const numbered=marker===window.CapturePresets.numbered;
  b.textContent=numbered?'1. 2. 3.':(plainPreset(preset)?'기본':marker||'→')+' '+slot;
  const shortcut=b.getAttribute('aria-keyshortcuts').replace(' ',' / ');
  b.title=slot+'번 서식 · '+(numbered?'자동 번호':marker||'기호 없음')+' · '+indent+'칸 · '+(delta?(delta>0?'+':'')+delta+'%p':'기본 크기')+(bold?' · 굵게':'')+' ('+shortcut+')';
  b.setAttribute('aria-label',b.title);
 }
}
function outlineButtons(apply){
 const group=node('div','cn-prefix-tools');
 group.setAttribute('role','group');group.setAttribute('aria-label','말머리 서식');
 group.append(node('span','','말머리'));
 const keys=window.CapturePresets.keys;
 for(const slot of [...keys.map((_,i)=>i+1),0]){
  const b=node('button','',slot?'':'해제');
  b.type='button';b.dataset.outline=slot;
  if(slot)b.setAttribute('aria-keyshortcuts','Alt+'+keys[slot-1]+(slot===4?' Alt+R':''));
  else b.setAttribute('aria-label','말머리 서식 해제');
  b.addEventListener('mousedown',e=>e.preventDefault());
  b.addEventListener('click',()=>apply({slot}));
  group.append(b);
 }
 updateOutlineButtons(group);
 return group;
}
window.addEventListener('capture-presets-changed',()=>{
 root.querySelectorAll('.cn-prefix-tools').forEach(updateOutlineButtons);
});
function memoShortcut(event){
 if(!(event.ctrlKey||event.metaKey)||event.altKey||event.shiftKey||event.isComposing)return;
 if(event.code==='KeyB'||event.key.toLowerCase()==='b')return 'bold';
 if(event.code==='BracketLeft'||event.key==='[')return 'smaller';
 if(event.code==='BracketRight'||event.key===']')return 'larger';
}
function tableButton(open){
 const button=node('button','cn-button cn-small cn-outline cn-table-tool','표 삽입');
 button.type='button';
 button.title='빈 표를 만들거나 선택한 글을 표로 바꾸기';
 button.addEventListener('mousedown',e=>e.preventDefault());
 button.addEventListener('click',open);
 return button;
}
function focusTableGrip(element,start){
 const grip=element.querySelector('.cn-table-wrap[data-start="'+start+'"] .cn-table-grip');
 grip?.focus({preventScroll:true});
 grip?.scrollIntoView({block:'nearest',inline:'nearest'});
}
function listenForTable(container,open){
 window.CaptureTableMove.listen(container,(wrap,drop)=>{
  open({element:wrap.parentElement,start:Number(wrap.dataset.start),end:Number(wrap.dataset.end),drop});
 },()=>ui.touch.active&&container===ui.items);
 function activate(e){
  if(ui.touch.active&&container===ui.items)return;
  const wrap=e.target.closest('.cn-table-wrap');
  if(!wrap||container!==wrap.parentElement&&!wrap.parentElement.dataset.id)return;
  const cell=e.target.closest('td');
  e.preventDefault();e.stopPropagation();
  open({element:wrap.parentElement,start:Number(wrap.dataset.start),end:Number(wrap.dataset.end),
    row:Number(cell?.dataset.row||0),col:Number(cell?.dataset.col||0),position:!!e.target.closest('.cn-table-grip')});
 }
 container.addEventListener('mousedown',e=>{if(e.target.closest('.cn-table-wrap'))e.preventDefault();});
 container.addEventListener('click',activate);
 container.addEventListener('keydown',e=>{if(['Enter',' '].includes(e.key))activate(e);},true);
}
// Each form gets its own draft. Cancel simply discards it, without changing the card.
function memoControls(input,style,error,kind='text'){
 const title=kind==='title',sentence=kind==='sentence';
 const group=node('div','cn-memo-style');
 const tool=title?null:tableButton(()=>editTable(current()));
 const preview=node('div',title?'cn-title-preview':sentence?'cn-sentence-preview':'cn-memo-preview'+(kind==='caption'?'':' cn-note-preview'));
 if(sentence){
  preview.id='cnSentencePreview';
  input.form.classList.add('cn-sentence-form');
 }
 const bold=node('button',title?'cn-title-bold':'cn-memo-bold','굵게');
 bold.type='button';bold.title='굵게 (Ctrl+B)';
 const limits=sentence?window.CaptureStore.sentenceSizes:window.CaptureStore.memoSizes;
 const {header,row,slider,sync}=sizeControls({
  limits,
  initial:style.memoSize,name:title?'titleSize':sentence?'sentenceSize':'memoSize',id:sentence?'cnSentenceSize':input.id+'-size',
  onChange:apply
 });
 slider.classList.add(title?'cn-title-size':'cn-memo-size');
 let previous=input.value,beforeEdit=null;
 const label=header.querySelector('label');
 // When a preset was applied before typing, show and edit its actual line
 // style without selecting the text or changing the base of the whole note.
 function styleRange(){
  const {selectionStart:start,selectionEnd:end}=input;
  if(start===end){
   const text=input.value;
   const first=start?text.lastIndexOf('\n',start-1)+1:0;
   const newline=text.indexOf('\n',start),last=newline<0?text.length:newline;
   if(lineMarker(text.slice(first))||last>first&&style.memoRuns.some(run=>run.start<=first&&run.end>=last)){
    return {start:first,end:last,line:true};
   }
  }
  return {start,end};
 }
 function refreshStyle(){
  const {start,end,line}=styleRange();
  if(tool){
   const a=input.selectionStart,b=input.selectionEnd;
   tool.textContent=tables.at(style,a,b)?'표 편집':a===b?'표 삽입':'표로 변환';
  }
  const current=selectionStyle(style,input.value,start,end);
  label.textContent=line?'현재 줄 크기':start!==end?'선택 크기':title?'제목 크기':kind==='caption'?'메모 크기':'글자 크기';
  slider.value=current.size;sync();
  bold.setAttribute('aria-pressed',String(current.bold));
 }
 function paint(){
  const empty=!input.value.trim()&&!style.memoTables?.length;
  preview.classList.toggle('cn-preview-empty',empty);
  const render=sentence?paintSentence:renderMemo;
  render(preview,empty?'이 크기와 굵기로 표시돼요.':input.value,empty?{...style,memoRuns:[]}:style);
  refreshStyle();
 }
 function apply(command,sliderEvent){
  const before=current();
  const range=command?.slot!==undefined?before:styleRange();
  const next=formatDraft(input.value,style,range.start,range.end,command,input.maxLength,limits.initial);
  if(!next)return;
  const after=range.line?current():snapshot(next.text,style,next.start,next.end);
  if(history.push(before,after,drag)&&!sliderEvent)cue('format');
  if(command?.slot!==undefined){restore(after);return;}
  error.textContent='';paint();
 }
 function current(){return snapshot(input.value,style,input.selectionStart,input.selectionEnd);}
 function restore(entry){
  Object.assign(style,entry.style);
  previous=input.value=entry.text;
  beforeEdit=null;
  input.focus({preventScroll:true});
  input.setSelectionRange(entry.start,entry.end);
  input.dispatchEvent(new Event('input',{bubbles:true}));
 }
 const history=fieldHistory(input,group,restore,current);
 let drag=null;
 // One tick on release, never one per input during a drag.
 slider.addEventListener('change',()=>cue('format'));
 slider.addEventListener('pointerdown',()=>{drag={};});
 for(const type of ['pointerup','pointercancel','change','blur'])slider.addEventListener(type,()=>{drag=null;});
 input.addEventListener('beforeinput',e=>{
  if(!e.defaultPrevented)beforeEdit={start:input.selectionStart,end:input.selectionEnd};
 });
 input.addEventListener('input',event=>{
  if(previous!==input.value){
   const prior=snapshot(previous,style,beforeEdit?.start??previous.length,beforeEdit?.end);
   rebaseMemo(style,previous,input.value,beforeEdit);
   history.typed(prior,current(),event);
  }
  previous=input.value;beforeEdit=null;error.textContent='';paint();
 });
 for(const event of ['select','selectionchange','keyup','pointerup','focus'])input.addEventListener(event,refreshStyle);
 input.addEventListener('keydown',e=>{
  const command=outlineShortcut(e)||memoShortcut(e);
  if(!command||command.slot===undefined&&input.selectionStart===input.selectionEnd)return;
  e.preventDefault();apply(command);
 });
 bold.addEventListener('click',()=>apply('bold'));
 if(tool){
  header.append(tool);
  listenForTable(preview,({start,end,...options})=>editTable(snapshot(input.value,style,start,end),options));
 }
 function editTable(before,options){
  tables.open({root,cue,before,...options,submitLabel:'적용',report:message=>{error.textContent=message;cue('error');},
   onApply:next=>{
    if(history.push(before,next))cue('format');
    restore({...next,start:next.end});
    if(options?.drop?.step)focusTableGrip(preview,next.start);
   }
  });
 }
 header.append(bold);
 group.append(outlineButtons(apply),header,row,node('div','cn-field-label','미리보기'),preview,
  node('p','cn-format-hint','글자를 선택하면 그 부분만 바뀝니다. Ctrl+B 굵게 · Ctrl+[ 축소 · Ctrl+] 확대 · Ctrl+Z 되돌리기 · Ctrl+Y 다시 실행'));
 group.addEventListener('mousedown',e=>{if(e.target.closest('button'))e.preventDefault();});
 input.closest('.cn-field,.cn-memo-field,.cn-title-field').after(group);
 paint();
 return group;
}
// Keep both fields in place while switching the controls to the focused field.
function pairedControls(form,error,body,style,titleStyle){
 const controls=memoControls(body,style,error,body.name);
 const title=form.elements.title;
 if(!title)return;
 const heading=memoControls(title,titleStyle,error,'title');
 error.before(heading,controls);
 function activate(field){
  heading.hidden=field!==title;controls.hidden=field===title;
 }
 for(const field of [title,body])field.addEventListener('focus',()=>activate(field));
 activate(form.querySelector('input[type=text],textarea'));
}
// Selection on a saved card works without opening a textarea or a dialog.
const memoWrites=new WeakMap(),titleWrites=new WeakMap(),directHistories=new WeakMap();
function expectedTitle(item){return {title:item.title,titleStyle:item.titleStyle||{}};}
function writesFor(element){return element.dataset.action==='edit-title'?titleWrites:memoWrites;}
function selectedMemo(){
 if(!state.visible||hasOpenDialog())return;
 if(ui.touch?.active){
  const selection=ui.touch.read(),item=selection&&getItem(selection.element.dataset.id);
  if(item)return {...selection,item};
  return;
 }
 const sel=window.getSelection();
 if(!sel?.rangeCount||sel.isCollapsed)return;
 const range=sel.getRangeAt(0);
 const parent=range.commonAncestorContainer;
 const element=(parent.nodeType===1?parent:parent.parentElement)?.closest('.cn-selectable,.cn-sentence-text');
 if(!element||!ui.items.contains(element))return;
 const item=getItem(element.dataset.id);
 if(!item)return;
 const prefix=document.createRange();
 prefix.selectNodeContents(element);prefix.setEnd(range.startContainer,range.startOffset);
 const start=prefix.toString().length;
 const end=Math.min(start+range.toString().length,sentenceEditors.get(element)?.length??element.textContent.length);
 if(start>=end)return;
 return {element,item,start,end,range};
}
function dismissFormatSelection(element,original){
 if(ui.touch.active)return;
 const current=selectedMemo();
 if(!current){ui.hideMemoBar();return;}
 // A slow save must never clear a newer selection or move another caret.
 if(current.element!==element||original!==undefined&&(!original||original.element!==element
   ||current.start!==original.start||current.end!==original.end||current.range!==original.range))return;
 ui.hideMemoBar();
 window.getSelection().removeAllRanges();
 // Finish the saved selection before the next tap. Otherwise the sentence
 // actions collapse on pointer-down and move the button under the finger.
 if(original&&document.activeElement===element&&sentenceEditors.has(element))element.blur();
}
function reselectMemo(element,start,end){
 if(ui.touch.active)return ui.touch.select(element,start,end);
 if(!element.textContent){window.getSelection().collapse(element,0);return;}
 const walker=document.createTreeWalker(element,NodeFilter.SHOW_TEXT);
 const range=document.createRange();
 let at=0,found=false;
 for(let text=walker.nextNode();text;text=walker.nextNode()){
  const next=at+text.length;
  if(!found&&start<=next){range.setStart(text,start-at);found=true;}
  if(end<=next){
   range.setEnd(text,end-at);
   const sel=window.getSelection();sel.removeAllRanges();sel.addRange(range);
   return;
  }
  at=next;
 }
}
function syncMemoFields(item,updated,title=false){
 for(const key of title?['titleStyle','titleSet']:['memoSize','memoBold','memoRuns','memoTables']){
  if(key in updated)item[key]=updated[key];else delete item[key];
 }
 item.updatedAt=updated.updatedAt;syncGroupTime(updated);
}
async function saveMemoFormats(item,element,entry){
 const title=element.dataset.action==='edit-title';
 const key=title?'title':isMemo(item)?'text':'caption';
 try{
  // Serialize rapid key repeats and coalesce changes while a write is pending.
  let style;
  do{
   style=entry.style;
   const expected=title?expectedTitle(item):{[key]:item[key],...window.CaptureStore.memoStyle(item)};
   const patch=title?{title:entry.text,titleStyle:style}:{[key]:entry.text,...style};
   const updated=await window.CaptureStore.updateItem(item.id,patch,{expected});
   item[key]=updated[key];
   syncMemoFields(item,updated,title);
   if(title){
    element.setAttribute('aria-label',item.title+' 제목 편집');
    element.closest('.cn-item')?.querySelector('.cn-media-host')?.setAttribute('aria-label',item.title+' 보기');
   }
   if(title||isMemo(item)){
    const label=title?item.title:item.text.slice(0,40);
    element.closest('.cn-item')?.querySelector('.cn-menu-trigger')?.setAttribute('aria-label',label+' 관리');
   }
  }while(style!==entry.style);
  return true;
 }catch(err){
  cue('error');directHistories.delete(element);
  if(element.isConnected)renderMemo(element,item[key],window.CaptureStore.memoStyle(title?item.titleStyle:item));
  status(errorText(err),true);window.showToast?.(errorText(err));
  return false;
 }finally{writesFor(element).delete(item);}
}
// Some mobile browsers send a normal click after a long press. Leave native
// selection and scrolling alone, but select the touched word if neither started.
function enableMemoHold(items){
 let press=null;
 items.addEventListener('touchstart',event=>{
  const element=event.target.closest('.cn-selectable,.cn-sentence-text');
  press=null;
  if(!element||ui.touch.active||event.touches.length!==1||event.target.closest('.cn-table-wrap'))return;
  const {clientX:x,clientY:y}=event.touches[0];
  press={element,x,y,time:event.timeStamp};
 },{passive:true});
 items.addEventListener('touchcancel',()=>{press=null;});
 items.addEventListener('touchmove',event=>{
  if(!press)return;
  const {clientX,clientY}=event.touches[0];
  if(Math.hypot(clientX-press.x,clientY-press.y)>12)press=null;
 },{passive:true});
 items.addEventListener('touchend',event=>{
  const held=press;press=null;
  if(!held||event.timeStamp-held.time<440||!held.element.isConnected)return;
  const {element,x,y}=held;
  event.preventDefault();
  if(selectedMemo()?.element===element)return;
  const offset=offsetAt(element,x,y),value=element.textContent;
  if(offset===null||!value.length)return;
  const index=offset>0&&(!value[offset]||/\s/u.test(value[offset]))?offset-1:offset;
  const word=typeof Intl.Segmenter==='function'
   ?new Intl.Segmenter('ko',{granularity:'word'}).segment(value).containing(index):null;
  if(word?.isWordLike)reselectMemo(element,word.index,word.index+word.segment.length);
  else{
   const start=value.slice(0,index).search(/\S*$/u);
   const end=index+value.slice(index).match(/^\S*/u)[0].length;
   if(end>start)reselectMemo(element,start,end);
  }
 },{passive:false});
}
function mountMemoToolbar(){
 enableMemoHold(ui.items);
 const bar=node('div','cn-format-bar');
 bar.hidden=true;bar.setAttribute('role','group');bar.setAttribute('aria-label','선택한 글자 서식');
 const amount=node('output','cn-format-size');
 const styleOf=(item,element)=>writesFor(element).get(item)?.style||window.CaptureStore.memoStyle(element.dataset.action==='edit-title'?item.titleStyle:item);
 // Reserve only the space needed between a short sentence and its actions.
 // Keep the text itself unchanged so touch selection and its offsets survive.
 let spacedField=null;
 // Fold and keyboard transitions can reflow the text after the resize event.
 const layoutObserver=window.ResizeObserver&&new ResizeObserver(()=>requestAnimationFrame(reposition));
 function reserve(field,pixels=0){
  if(spacedField&&spacedField!==field)spacedField.style.removeProperty('padding-bottom');
  spacedField=field;
  if(field)field.style.paddingBottom=pixels+'px';
 }
 function hide(){
  bar.hidden=true;
  layoutObserver?.disconnect();
  reserve(null);
 }
 function update(){
  const selected=selectedMemo();
  if(!selected){hide();return;}
  const {element,item,start,end,range}=selected;
  table.hidden=element.dataset.action==='edit-title';
  touch.hidden=ui.touch.active;
  const field=ui.touch.active?null:element.closest('.cn-writing');
  if(field!==spacedField)reserve(null);
  const rect=range.getBoundingClientRect();
  const view=window.visualViewport;
  const minY=view?.offsetTop||0;
  const bottom=Math.min(minY+(view?.height||innerHeight),document.getElementById('tabBar')?.getBoundingClientRect().top||innerHeight);
  if(rect.bottom<minY||rect.top>bottom){hide();return;}
  const current=selectionStyle(sentenceEditors.get(element)?.style||styleOf(item,element),element.textContent,start,end);
  bold.setAttribute('aria-pressed',String(current.bold));amount.value=current.size+'%';
  if(bar.hidden)layoutObserver?.observe(root);
  bar.hidden=false;
  const width=bar.offsetWidth,height=bar.offsetHeight;
  if(ui.touch.active){
   const hint=root.querySelector('.cn-touch-hint')?.getBoundingClientRect();
   bar.style.left=Math.max(4,(innerWidth-width)/2)+'px';
   bar.style.top=Math.max(minY+4,Math.min(bottom,hint?.top||bottom)-height-6)+'px';
   return;
  }
  const left=Math.max(6,Math.min(innerWidth-width-6,(rect.left+rect.right-width)/2));
  // Anchor to the selected lines, not the card edge. Flip above only when
  // the keyboard or the tab bar leaves too little room underneath.
  const below=rect.bottom+10,above=rect.top-height-10;
  const top=below+height<=bottom-4?below:above>=minY+4?above:Math.max(minY+4,bottom-height-4);
  if(field)reserve(field,Math.max(0,Math.ceil(top+height+12-element.getBoundingClientRect().bottom)));
  bar.style.left=left+'px';bar.style.top=top+'px';
 }
 let lastFormatted=null;
 function applyToCard(selected,command){
  const {element,item,start,end}=selected;
  const editor=sentenceEditors.get(element);
  lastFormatted=element;
  if(editor){
   if(command.table)return editor.table(command.before,command.table);
   return command.direction?editor.move(command.direction):editor.format(start,end,command);
  }
  let history=directHistories.get(element);
  if(!history){history=editHistory();directHistories.set(element,history);}
  let next;
  if(command.table){
   next=command.table;
   if(!history.push(command.before,next))return;
  }else if(command.direction){
   next=history.step(command.direction);
   if(!next)return;
  }else{
   const text=element.textContent,style={...styleOf(item,element)};
   const before=snapshot(text,style,start,end);
   const change=formatDraft(text,style,start,end,command,element.dataset.action==='edit-title'?200:-1);
   if(!change)return;
   next=snapshot(change.text,style,change.start,change.end);
   if(!history.push(before,next))return;
   cue('format');
  }
  const style={...next.style};
  renderMemo(element,next.text,style);
  if(!command.table)reselectMemo(element,next.start,next.end);
  const writes=writesFor(element);
  let entry=writes.get(item);
  if(entry)Object.assign(entry,{style,text:next.text});
  else{
   entry={style,text:next.text};writes.set(item,entry);
   entry.pending=saveMemoFormats(item,element,entry);
  }
  return entry.pending;
 }
 // Keep the range for consecutive taps or shortcut repeats. Only dismiss
 // after the last write succeeds and the user has paused formatting.
 let closeTimer,revision=0;
 async function apply(selected,command){
  clearTimeout(closeTimer);
  const current=++revision;
  const pending=applyToCard(selected,command);
  const range=selectedMemo();
  update();
  if(!range||!await pending||current!==revision||ui.touch.active)return;
  closeTimer=setTimeout(()=>dismissFormatSelection(selected.element,range),1200);
 }
 ui.cardTable=selected=>{
  const {element,item,start,end,row,col,position,drop}=selected;
  const editor=sentenceEditors.get(element);
  const before=snapshot(editor?.text??element.textContent,editor?.style||styleOf(item,element),start,end);
  clearTimeout(closeTimer);
  tables.open({root,cue,before,row,col,position,drop,submitLabel:'저장',
   report:message=>{window.showToast?.(message);cue('error');},
   onApply:async table=>{
    if(!element.isConnected)return;
    const pending=applyToCard(selected,{before,table});
    if(drop?.step)focusTableGrip(element,table.start);
    if(await pending&&!editor)saved('표를 저장했어요.','memoSave',element);
   }
  });
  if(document.getElementById('cnTableEditor')?.open){
   if(ui.touch.active)ui.touch.clear();
   else window.getSelection()?.removeAllRanges();
   hide();
  }
 };
 listenForTable(ui.items,selected=>{
  const item=getItem(selected.element.dataset.id);
  if(item)ui.cardTable({...selected,item});
 });
 function button(text,command,label){
  const b=node('button','cn-format-'+command,text);
  b.type='button';b.title=label;b.setAttribute('aria-label',label);
  // WebKit clears the selection before dispatching a synthetic mouse click.
  // Cancel the native touch gesture and handle taps and keyboard clicks separately.
  b.addEventListener('mousedown',e=>e.preventDefault());
  b.addEventListener('touchstart',e=>e.preventDefault(),{passive:false});
  function activate(event){
   event.preventDefault();
   const selected=selectedMemo();
   if(selected){
    if(command==='touch'){
     ui.touch.enable();
     ui.touch.select(selected.element,selected.start,selected.end);
    }else if(command==='table')ui.cardTable(selected);
    else apply(selected,command);
   }
  }
  b.addEventListener('touchend',activate,{passive:false});
  b.addEventListener('click',activate);
  return b;
 }
 const bold=button('굵게','bold','선택한 글자 굵게 (Ctrl+B)');
 const table=button('표','table','선택한 글을 표로 변환하거나 기존 표 편집');
 const touch=button('터치','touch','선택한 범위를 유지하고 터치 서식으로 전환');
 bar.append(button('가−','smaller','선택한 글자 작게 (Ctrl+[)'),amount,
  button('가＋','larger','선택한 글자 크게 (Ctrl+])'),bold,table,touch);
 root.append(bar);
 ui.touch=window.CaptureTouch.mount({root,items:ui.items,cue,onChange:update,onToggle:active=>{
  ui.touchFormat.setAttribute('aria-pressed',String(active));
  clearTimeout(closeTimer);
  hide();
 }});
 document.addEventListener('selectionchange',update);
 const reposition=()=>{if(!bar.hidden)update();};
 window.addEventListener('resize',reposition);
 document.addEventListener('scroll',reposition,true);
 window.visualViewport?.addEventListener('resize',reposition);
 window.visualViewport?.addEventListener('scroll',reposition);
 window.addEventListener('keydown',event=>{
  if(!state.visible||hasOpenDialog()||event.target.matches?.('textarea,input,select,[contenteditable]:not(.cn-sentence-text)'))return;
  const direction=historyKey(event);
  // Focused text fields have their own editing history.
  if(direction&&event.target.closest?.('.cn-sentence-body,.cn-inline-controls'))return;
  const command=direction?{direction}:outlineShortcut(event)||memoShortcut(event);
  if(!command)return;
  let selected=selectedMemo();
  if(!selected&&direction){
   const element=event.target.closest?.('.cn-selectable')||(event.target===document.body?lastFormatted:null);
   if(!element||!ui.items.contains(element))return;
   const item=getItem(element.dataset.id);
   if(item)selected={element,item};
  }
  if(!selected)return;
  event.preventDefault();event.stopPropagation();apply(selected,command);
 },true);
 return hide;
}
function sentenceDialog(item,afterId=null){
 const groupId=state.groupId,copy=!!item?.editedFileId;
 const style=sentenceStyle(item);
 showDialog({
  editing:copy?null:item,
  title:copy?'텍스트로 복사':item?'문장 수정':'문장 입력',
  description:copy?'필기한 원본은 그대로 두고, 편집할 수 있는 문장을 바로 아래에 추가해요.':'',
  controls:(form,error)=>memoControls(form.elements.text,style,error,'sentence'),
  fields:[{name:'text',label:'문장',type:'textarea',required:true,rows:4,value:item?.text||'',
    placeholder:'기억하고 싶은 문장을 입력하거나 붙여 넣으세요. Enter로 줄을 바꿀 수 있어요.'}],
  submitLabel:copy?'사본 저장':'저장',sound:item&&!copy?'memoSave':'add',
  success:copy?'필기를 보존하고 수정한 문장을 아래에 추가했어요.':item?'문장을 수정했어요.':'문장을 추가했어요.',
  onSubmit:async({text})=>{
   const fields=sentencePatch(text,style);
   if(item&&!copy)return window.CaptureStore.updateSentence(item.id,fields,{expected:item});
   if(copy)Object.assign(fields,{title:window.CaptureStore.itemTitle(item),caption:item.caption,titleStyle:item.titleStyle},window.CaptureStore.memoStyle(item));
   return window.CaptureStore.addSentence(groupId,fields,copy?item.id:afterId);
  },
  afterRefresh:revealTextItem(groupId)
 });
}
function revealTextItem(groupId){
 return result=>{
   if(state.groupId!==groupId)return;
   if(!itemMatches(result)){ui.search.value=state.query='';renderItems();}
   const card=[...ui.items.children].find(card=>card.dataset.itemId===result.id);
   card?.scrollIntoView({block:'nearest',behavior:'instant'});
 };
}
function titleField(item){
 return {name:'title',label:'자료 제목',maxLength:200,value:window.CaptureStore.itemTitle(item),placeholder:'제목을 입력하세요 (선택)'};
}
function noteDialog(item,afterId=null){
 const groupId=state.groupId,style=window.CaptureStore.memoStyle(item);
 const expected=item?{text:item.text,...style}:null;
 const titleStyle=window.CaptureStore.memoStyle(item?.titleStyle);
 const fields=[{name:'text',label:'제목',type:'textarea',required:true,rows:3,value:item?.text||'',placeholder:'제목을 입력하세요. Enter로 줄을 바꿀 수 있어요.'}];
 if(item&&window.CaptureStore.itemTitle(item)){fields.push(titleField(item));Object.assign(expected,expectedTitle(item));}
 showDialog({editing:item,title:item?'제목 편집':'제목 입력',fields,success:item?'제목을 수정했어요.':'제목을 추가했어요.',sound:item?'memoSave':'add',
  controls:(form,error)=>pairedControls(form,error,form.elements.text,style,titleStyle),
  onSubmit:v=>item?window.CaptureStore.updateItem(item.id,{text:v.text,...('title' in v?{title:v.title,titleStyle}:{}),...style},{expected}):window.CaptureStore.addNote(groupId,v.text,afterId,style),
  afterRefresh:revealTextItem(groupId)});
}
function fileDialog(item){
 const style=window.CaptureStore.memoStyle(item);
 const titleStyle=window.CaptureStore.memoStyle(item.titleStyle);
 const expected={...expectedTitle(item),caption:item.caption,...style};
 showDialog({editing:item,title:'자료 제목·메모',fields:[titleField(item),
  {name:'caption',label:'자료 메모',type:'textarea',rows:5,value:item.caption||'',placeholder:'메모를 입력하세요 (선택)'}],
  controls:(form,error)=>pairedControls(form,error,form.elements.caption,style,titleStyle),
  success:'제목과 메모를 저장했어요.',onSubmit:v=>window.CaptureStore.updateItem(item.id,{title:v.title,titleStyle,caption:v.caption,...style},{expected})});
}
function deleteItemDialog(item){
 showDialog({title:'이 자료를 삭제할까요?',description:'“'+(isMemo(item)?item.text.slice(0,40):item.title||'자료')+'” 자료가 삭제됩니다.',danger:true,submitLabel:'삭제',success:'자료를 삭제했어요.',onSubmit:()=>window.CaptureStore.removeItem(item.id,{expected:item})});
}
function deleteGroupDialog(){
 const group=state.groups.find(g=>g.id===state.groupId);if(!group)return;
 const items=state.items.slice();
 showDialog({title:'이 목록을 삭제할까요?',description:'“'+group.name+'” 목록의 자료와 메모 '+items.length+'개가 함께 삭제됩니다. 필요하면 먼저 캡처 백업을 저장해 주세요.',danger:true,submitLabel:'목록과 자료 삭제',success:'목록을 삭제했어요.',onSubmit:()=>window.CaptureStore.deleteGroup(group.id,{expected:{group,items}})});
}
function moveDialog(item){showDialog({title:'다른 목록으로 이동',fields:[{name:'groupId',label:'이동할 목록',type:'select',required:true,options:state.groups.filter(g=>g.id!==item.groupId).map(g=>({value:g.id,label:g.name}))}],submitLabel:'이동',success:'다른 목록으로 옮겼어요.',onSubmit:v=>window.CaptureStore.moveItem(item.id,v.groupId)});}
function restoreArchive(file){const known=new Set(state.groups.map(g=>g.id));showDialog({title:'캡처 백업을 복원할까요?',description:'현재 자료는 그대로 유지하고 백업의 목록과 자료를 추가합니다.',submitLabel:'추가해서 복원',success:'백업의 자료를 추가했어요.',sound:'restore',onSubmit:async()=>{const result=await window.CaptureStore.importArchive(file);const restored=result.groups.find(g=>!known.has(g.id));if(restored)state.groupId=restored.id;}});}
function downloadBlob(blob,name){const url=URL.createObjectURL(blob),a=node('a');a.href=url;a.download=name;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),60000);}
async function downloadItem(item){try{downloadBlob(await window.CaptureStore.getFile(item.fileId),item.fileName||item.title||'학습자료');cue('memoSave');}catch(err){status(errorText(err),true);cue('error');}}
async function editImage(item,position=editPosition(item)){
 if(item.kind!=='image'||item.sentence||hasOpenDialog())return;
 state.imageEditorOpening=true;const seq=++state.imageEditorSeq,loadSeq=state.loadSeq;
 try{
  if(!window.CaptureEditor)throw Error('사진 편집기를 불러오지 못했어요. 새로고침 후 다시 열어 주세요.');
  const fileId=item.editedFileId||item.fileId;
  const ids=[fileId,item.fileId,item.cleanFileId||fileId],files=new Map([...new Set(ids)].map(id=>[id,window.CaptureStore.getFile(id)]));
  const projectRequest=item.editProject?window.CaptureStore.getImageProject(item.id,{expectedFileId:fileId}):Promise.resolve(null);
  const [[blob,originalBlob,cleanBlob],project]=await Promise.all([Promise.all(ids.map(id=>files.get(id))),projectRequest]);
  if(project&&item.editProject.baseFileId===item.cleanFileId)project.baseBlob=cleanBlob;
  if(seq!==state.imageEditorSeq||loadSeq!==state.loadSeq||!state.visible)return;
  const canSaveClean=!item.editedFileId||!!item.cleanFileId;
  const result=await window.CaptureEditor.open({item,blob,originalBlob,cleanBlob,project,onSave:(value,cleanValue,projectValue)=>window.CaptureStore.saveImage(item.id,value,{expectedFileId:fileId,...(value!==null&&canSaveClean&&cleanValue instanceof Blob?{cleanBlob:cleanValue}:{}),...(value!==null&&projectValue?{project:{document:projectValue.document,baseBlob:projectValue.baseBlob,assets:projectValue.assets}}:{})})});
  if(result?.saved&&seq===state.imageEditorSeq&&state.visible){
   state.revealed.delete(item.id);state.revealTokens.delete(item.id);
   await refreshEditedItem(result.item,position);
   if(seq===state.imageEditorSeq&&state.visible&&state.groupId===item.groupId)saved('사진 편집을 저장했어요. 원본은 그대로 보관돼요.');
  }
 }catch(err){status(errorText(err),true);cue('error');}
 finally{if(seq===state.imageEditorSeq)state.imageEditorOpening=false;}
}
function disposeViewer(){state.viewerSeq++;state.viewerZoom?.destroy();state.viewerZoom=null;try{state.viewerHandle?.destroy();}catch(e){}state.viewerHandle=null;state.viewerItem=null;state.viewerHost=null;state.viewerScroll=null;}
async function mountViewerMedia(item){
 const host=state.viewerHost,scroll=state.viewerScroll,seq=++state.viewerSeq;
 const current=()=>seq===state.viewerSeq&&ui.viewer.open&&state.viewerItem?.id===item.id&&state.viewerHost===host;
 if(!host||!scroll)return;
 try{
  const blob=await window.CaptureStore.getFile(displayFileId(item));if(!current())return;
  const height=host.getBoundingClientRect().height,left=scroll.scrollLeft,top=scroll.scrollTop;
  if(height>0)host.style.minHeight=height+'px';host.setAttribute('aria-busy','true');state.viewerZoom.refresh();host.dataset.revealed=String(isRevealed(item));
  try{state.viewerHandle?.destroy();}catch(e){}state.viewerHandle=null;
  const angle=state.viewerAngle,handle=await window.CaptureMedia.mount(host,{...displayItem(item),rotation:angle},blob);
  if(!current()){handle?.destroy();return;}
  state.viewerHandle=handle;if(state.viewerAngle!==angle)handle?.rotate(state.viewerAngle);
  host.style.minHeight='';scroll.scrollTo({left,top});return !handle?.error;
 }catch(err){if(!current())return;status(errorText(err),true);if(!state.viewerHandle)host.replaceChildren(node('div','cn-media-error','자료를 열지 못했어요. 닫은 뒤 메뉴에서 원본을 저장해 주세요.'));return false;}
 finally{if(current()){host.style.minHeight='';host.removeAttribute('aria-busy');state.viewerZoom.refresh();}}
}
async function openViewer(item){
 if(ui.viewer.open)return;disposeViewer();state.viewerItem=item;state.viewerAngle=item.rotation||0;
 ui.viewer.replaceChildren();const bar=node('div','cn-viewer-bar'),title=node('strong','cn-viewer-title',item.title||item.fileName||'자료 보기');title.id='cnViewerTitle';
 const controls=node('div','cn-viewer-controls');
 const rotation=node('button','cn-button cn-icon','↻');rotation.type='button';rotation.setAttribute('aria-label','오른쪽으로 회전');
 const closeButton=node('button','cn-button cn-icon','✕');closeButton.type='button';closeButton.setAttribute('aria-label','자료 보기 닫기');
 controls.append(rotation);
 if(item.kind==='image'){
  if(revealable(item))controls.append(revealButton(item));
  if(!item.sentence){const position=editPosition(item);const edit=action('✎','viewer-edit-image','cn-button cn-icon',item.id);edit.setAttribute('aria-label','사진 편집');edit.addEventListener('click',()=>{ui.viewer.close();editImage(item,position);});controls.append(edit);}
 }
 controls.append(closeButton);bar.append(title,controls);
 const scroll=node('div','cn-viewer-scroll'),host=node('div','cn-viewer-host');scroll.append(host);ui.viewer.append(bar,scroll);state.viewerHost=host;state.viewerScroll=scroll;host.append(node('div','cn-media-loading','자료를 여는 중…'));
 state.viewerZoom=window.CaptureMedia.zoom({
  dialog:ui.viewer,viewport:scroll,surface:host,
  ready:()=>!!state.viewerHandle&&!state.viewerHandle.error&&!host.hasAttribute('aria-busy'),
  resize:scale=>{host.style.setProperty('--cn-zoom',scale);state.viewerHandle.resize();}
 });
 bar.insertBefore(state.viewerZoom.controls,controls);
 rotation.addEventListener('click',()=>{
  state.viewerAngle=(state.viewerAngle+90)%360;state.viewerHandle?.rotate(state.viewerAngle);
  if(state.viewerHandle&&!state.viewerHandle.error)window.playSound?.('tap');
 });
 closeButton.addEventListener('click',()=>{ui.viewer.close();window.playSound?.('esc');});
 ui.viewer.showModal();closeButton.focus();
 const loaded=await mountViewerMedia(item);
 if(loaded!==undefined)cue(loaded?'expand':'error');
}

window.CaptureNotebook={open,close,hasOpenDialog};
mount();lock();if(root.style.display!=='none')open();
})();
