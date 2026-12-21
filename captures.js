/* Capture notebook: UI only; files and notes stay in CaptureStore. */
(function(){
'use strict';
const root=document.getElementById('captureView');
if(!root) return;
const state={mounted:false,visible:false,groups:[],items:[],groupId:null,mode:'feed',query:'',loadSeq:0,renderSeq:0,handles:new Set(),mediaHandles:new Map(),revealed:new Set(),revealTokens:new Map(),observer:null,busy:0,uploadTarget:null,replaceTarget:null,viewerHandle:null,viewerZoom:null,viewerSeq:0,viewerItem:null,viewerHost:null,viewerScroll:null,viewerAngle:0,editorBusy:false,imageEditorOpening:false,imageEditorSeq:0};
let ui={},jumpTarget=null;
const node=(tag,cls,text)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(text!==undefined)n.textContent=text;return n;};
const action=(label,name,cls='cn-button',id)=>{const b=node('button',cls,label);b.type='button';b.dataset.action=name;if(id)b.dataset.id=id;return b;};
const pref={get(key,fallback){try{return localStorage.getItem('captureNotebook.'+key)||fallback;}catch(e){return fallback;}},set(key,value){try{localStorage.setItem('captureNotebook.'+key,value);}catch(e){}}};
state.mode=pref.get('mode','feed')==='list'?'list':'feed';state.groupId=pref.get('group','');
function errorText(err){if(err&&(/quota/i.test(err.name||'')||/quota/i.test(err.message||'')))return '저장 공간이 부족해요. 캡처를 백업한 뒤 필요 없는 자료를 정리해 주세요.';return err&&/[가-힣]/.test(err.message||'')?err.message:'처리하지 못했어요. 잠시 후 다시 시도해 주세요.';}
function status(text,isError=false){ui.status.textContent=text||'';ui.status.classList.toggle('cn-status-error',isError);}
function saved(text,sound='memoSave',anchor=ui.status){
 status(text);
 if(!state.visible)return;
 window.playSound?.(sound);
 window.WorkbookEffects?.play('save',anchor);
}
function hasOpenDialog(){return !!(ui.editor?.open||ui.viewer?.open||state.imageEditorOpening||window.CaptureEditor?.hasOpenDialog?.());}
function disposeMedia(){state.renderSeq++;state.observer?.disconnect();state.observer=null;for(const h of state.handles){try{h.destroy();}catch(e){}}state.handles.clear();state.mediaHandles.clear();}
function lock(){root.classList.toggle('cn-busy',state.busy>0);root.setAttribute('aria-busy',String(state.busy>0));root.querySelectorAll('[data-cn-lock]').forEach(b=>{b.disabled=state.busy>0||!state.groups.length;});if(ui.deleteGroup)ui.deleteGroup.disabled=state.busy>0||state.groups.length<=1;}
async function busy(fn,success,sound){state.busy++;lock();try{const out=await fn();if(success)saved(success,sound);return out;}catch(err){status(errorText(err),true);throw err;}finally{state.busy--;lock();}}
function emptyMessage(title,detail){const box=node('div','cn-empty');box.append(node('div','cn-empty-symbol','▧'),node('strong','',title),node('p','',detail));return box;}
function alignJumpTarget(){
 if(!jumpTarget?.isConnected)return;
 if(jumpTarget===ui.bottomActions){
  const page=document.scrollingElement;
  page.scrollTo({top:page.scrollHeight,behavior:'instant'});
 }else jumpTarget.scrollIntoView({block:'start',behavior:'instant'});
}
function updateScrollNav(){
 const page=document.scrollingElement;
 ui.scrollNav.hidden=!state.visible||!ui.items.firstElementChild?.matches('.cn-item')||page.scrollHeight-page.clientHeight<=1;
 // Keep the destination in place as nearby previews load and change the page height.
 if(state.visible)alignJumpTarget();
}
function jumpCapture(position){
 if(position==='start'){
  jumpTarget=null;
  window.scrollTo({top:0,behavior:'instant'});
 }else{
  const cards=ui.items.children;
  jumpTarget=position==='end'?ui.bottomActions:cards[Math.floor((cards.length-1)/2)];
  alignJumpTarget();
 }
}
function mount(){
 if(state.mounted)return;state.mounted=true;
 root.classList.add('cn-root');
 const head=node('header','cn-header'),intro=node('div','cn-heading');intro.append(node('h2','','캡처노트'));
 const backup=node('div','cn-backup-actions');const exp=action('백업','export','cn-button cn-quiet');exp.dataset.cnLock='';const imp=action('복원','restore','cn-button cn-quiet');imp.dataset.cnLock='';backup.append(exp,imp);head.append(intro,backup);
 const groups=node('div','cn-groups-area');const groupRow=node('div','cn-groups-row');ui.groups=node('div','cn-group-chips');ui.groups.id='cnGroupChips';ui.groups.setAttribute('aria-label','캡처 목록');const newGroup=action('＋ 목록','new-group','cn-button cn-outline');newGroup.dataset.cnLock='';groupRow.append(ui.groups,newGroup);groups.append(groupRow);
 const groupInfo=node('div','cn-group-info');ui.groupTitle=node('span','cn-group-title');ui.count=node('span','cn-count');const groupTools=node('div','cn-group-tools');const ren=action('이름 변경','rename-group','cn-text-button');ren.dataset.cnLock='';ui.deleteGroup=action('목록 삭제','delete-group','cn-text-button');ui.deleteGroup.dataset.cnLock='';groupTools.append(ren,ui.deleteGroup);groupInfo.append(ui.groupTitle,ui.count,groupTools);groups.append(groupInfo);
 ui.drop=node('div','cn-dropzone');ui.drop.id='cnDropzone';const upload=action('＋ 이미지·PDF 추가','upload','cn-button cn-primary');upload.dataset.cnLock='';const addSentence=action('문장 입력','new-sentence','cn-button cn-outline');addSentence.dataset.cnLock='';
 const addNote=action('✎ 메모 추가','new-note','cn-button cn-outline');addNote.dataset.cnLock='';const uploadButtons=node('div','cn-upload-buttons');uploadButtons.append(upload,addSentence,addNote);ui.drop.append(uploadButtons,node('p','','사진을 붙여 넣거나 여러 파일을 끌어오세요. 문장을 입력하면 이미지처럼 필기할 수 있어요.'));
 const tools=node('div','cn-toolbar');const searchBox=node('div','cn-search');ui.search=node('input');ui.search.id='cnSearch';ui.search.type='search';ui.search.placeholder='제목·문장·메모 검색';ui.search.setAttribute('aria-label','캡처 제목과 문장, 메모 검색');searchBox.append(node('span','cn-search-symbol','⌕'),ui.search);
 const modes=node('div','cn-view-modes');modes.setAttribute('role','group');modes.setAttribute('aria-label','캡처 보기 방식');ui.feed=action('이어 보기','mode-feed','cn-button');ui.list=action('목록','mode-list','cn-button');modes.append(ui.feed,ui.list);tools.append(searchBox,modes);
 ui.status=node('p','cn-status');ui.status.id='cnStatus';ui.status.setAttribute('role','status');ui.status.setAttribute('aria-live','polite');ui.items=node('div','cn-items');ui.items.id='cnItems';
 ui.bottomActions=node('div','cn-bottom-actions');
 const addBottom=action('＋','upload-bottom','cn-button cn-outline cn-add-bottom');
 addBottom.dataset.cnLock='';addBottom.setAttribute('aria-label','목록 끝에 이미지·PDF 추가');addBottom.title='이미지·PDF 추가';const sentenceBottom=action('문장 입력','sentence-bottom','cn-button cn-outline');
 sentenceBottom.dataset.cnLock='';sentenceBottom.setAttribute('aria-label','목록 끝에 문장 입력');
 ui.bottomActions.append(addBottom,sentenceBottom);
 ui.scrollNav=node('nav','cn-scroll-nav');ui.scrollNav.hidden=true;ui.scrollNav.setAttribute('aria-label','캡처노트 빠른 이동');
 for(const [position,icon,label] of [['start','▲','맨 위로'],['middle','중간','중간으로'],['end','▼','맨 아래로']]){
  const button=action(icon,'jump','cn-scroll-button');
  button.dataset.position=position;button.setAttribute('aria-label',label);button.title=label;ui.scrollNav.append(button);
 }
 const local=node('p','cn-local-note','자료는 이 브라우저에 저장돼요. 비공개 창을 닫거나 기기를 바꾸기 전에 백업해 주세요.');
 ui.file=node('input');ui.file.id='cnFileInput';ui.file.type='file';ui.file.multiple=true;ui.file.accept='image/*,application/pdf,.pdf';ui.file.hidden=true;
 ui.replaceFile=node('input');ui.replaceFile.id='cnReplaceFileInput';ui.replaceFile.type='file';ui.replaceFile.accept='image/*';ui.replaceFile.hidden=true;
 ui.restore=node('input');ui.restore.id='cnRestoreInput';ui.restore.type='file';ui.restore.accept='application/json,.json';ui.restore.hidden=true;
 ui.editor=node('dialog','cn-dialog');ui.editor.id='cnEditor';ui.editor.setAttribute('aria-labelledby','cnEditorTitle');ui.editor.addEventListener('cancel',e=>{if(state.editorBusy)e.preventDefault();});ui.editor.addEventListener('close',()=>{if(!ui.editor.open&&!state.editorBusy)ui.editor.replaceChildren();});
 ui.viewer=node('dialog','cn-viewer');ui.viewer.id='cnViewer';ui.viewer.setAttribute('aria-labelledby','cnViewerTitle');
 ui.viewer.addEventListener('cancel',()=>window.playSound?.('esc'));
 ui.viewer.addEventListener('close',()=>{if(!ui.viewer.open)disposeViewer();});
 root.append(head,groups,ui.drop,tools,ui.status,ui.items,ui.bottomActions,local,ui.scrollNav,ui.file,ui.replaceFile,ui.restore,ui.editor,ui.viewer);
 root.addEventListener('click',onClick);
 const tabBar=document.getElementById('tabBar');
 const resize=()=>{
  if(state.visible&&tabBar)ui.scrollNav.style.setProperty('--cn-tab-height',tabBar.offsetHeight+'px');
  updateScrollNav();
 };
 if('ResizeObserver' in window){
  const observer=new ResizeObserver(resize);
  observer.observe(root);if(tabBar)observer.observe(tabBar);
 }
 window.addEventListener('resize',resize);
 for(const event of ['pointerdown','wheel','keydown']){
  window.addEventListener(event,()=>{jumpTarget=null;},{capture:true,passive:true});
 }
 root.addEventListener('keydown',e=>{const typing=e.target.matches?.('input,textarea,select')||e.target.isContentEditable;if(e.shiftKey&&!e.altKey&&!e.ctrlKey&&!e.metaKey&&(e.key==='ArrowLeft'||e.key==='ArrowRight')&&!typing&&!hasOpenDialog())return;if(e.key==='Escape'){const menu=e.target.closest('.cn-item-menu[open]');if(menu){e.preventDefault();closeItemMenu(menu);}}e.stopPropagation();});
 ui.search.addEventListener('input',()=>{state.query=ui.search.value.trim().toLowerCase();renderItems();});
 ui.file.addEventListener('change',()=>{
  const files=[...ui.file.files],target=state.uploadTarget||{groupId:state.groupId,afterId:null};
  ui.file.value='';state.uploadTarget=null;
  if(files.length)uploadFiles(files,target).catch(err=>{
   if(target.followEnd&&state.visible&&state.groupId===target.groupId)window.showToast?.(errorText(err));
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
 let dragDepth=0;ui.drop.addEventListener('dragenter',e=>{e.preventDefault();dragDepth++;ui.drop.classList.add('cn-dragging');});ui.drop.addEventListener('dragover',e=>{e.preventDefault();if(e.dataTransfer)e.dataTransfer.dropEffect='copy';});ui.drop.addEventListener('dragleave',()=>{if(--dragDepth<=0){dragDepth=0;ui.drop.classList.remove('cn-dragging');}});ui.drop.addEventListener('drop',e=>{e.preventDefault();dragDepth=0;ui.drop.classList.remove('cn-dragging');if(e.dataTransfer?.files.length)uploadFiles([...e.dataTransfer.files],{groupId:state.groupId,afterId:null}).catch(()=>{});});
 document.addEventListener('paste',e=>{if(!state.visible||hasOpenDialog()||e.target.matches?.('input,textarea,select')||e.target.isContentEditable)return;const files=[...(e.clipboardData?.files||[])];if(files.length){e.preventDefault();uploadFiles(files,{groupId:state.groupId,afterId:null}).catch(()=>{});}});
}
async function open(){mount();state.visible=true;await refresh();}
function close(){state.revealed.clear();state.revealTokens.clear();state.replaceTarget=null;state.visible=false;jumpTarget=null;ui.scrollNav.hidden=true;state.loadSeq++;state.imageEditorSeq++;state.imageEditorOpening=false;disposeMedia();if(ui.editor?.open&&!state.editorBusy)ui.editor.close();if(ui.viewer?.open)ui.viewer.close();window.CaptureEditor?.close?.();}
async function refresh(){
 const seq=++state.loadSeq;status('자료를 불러오는 중…');
 try{
  await window.CaptureStore.ready();const groups=await window.CaptureStore.listGroups();if(seq!==state.loadSeq)return;
  state.groups=groups;if(!groups.some(g=>g.id===state.groupId))state.groupId=groups[0]?.id||null;
  const items=state.groupId?await window.CaptureStore.listItems(state.groupId):[];if(seq!==state.loadSeq)return;
  state.items=items;pref.set('group',state.groupId||'');renderGroups();renderItems();status('');return true;
 }catch(err){if(seq!==state.loadSeq)return;status(errorText(err),true);disposeMedia();ui.items.replaceChildren(emptyMessage('자료를 열지 못했어요','저장 공간 사용이 가능한 브라우저에서 다시 시도해 주세요.'));updateScrollNav();}
}
function renderGroups(){
 ui.groups.replaceChildren();for(const group of state.groups){const b=action(group.name,'group','cn-group-chip',group.id);b.setAttribute('aria-pressed',String(group.id===state.groupId));ui.groups.append(b);}
 const group=state.groups.find(g=>g.id===state.groupId);ui.groupTitle.textContent=group?.name||'내 캡처';ui.count.textContent=state.items.length+'개';lock();
}
function itemMatches(item){if(!state.query)return true;return [window.CaptureStore.itemTitle(item),item.caption,item.text,item.fileName].some(v=>String(v||'').toLowerCase().includes(state.query));}
function renderItem(item){
  const card=node('article','cn-item'+(item.kind==='note'?' cn-note-card':''));card.dataset.itemId=item.id;
  card.dataset.kind=item.kind;
  const head=node('div','cn-item-head');const info=node('div','cn-item-info');
  const titleText=window.CaptureStore.itemTitle(item);
  if(titleText){
   const title=node('h3','cn-item-title'),titleButton=action(titleText,'edit-title','cn-title-button',item.id);
   titleButton.setAttribute('aria-label',titleText+' 제목 편집');title.append(titleButton);info.append(title);
  }
  const note=item.kind==='note',value=note?item.text:item.caption;
  if(value?.trim()){
   const memo=action(value,'edit-memo',note?'cn-memo-button cn-note-text':'cn-memo-button cn-caption',item.id);
   memo.title='메모 편집';
   const area=node('div','cn-item-memo');area.append(memo);
   if(note)card.append(area);else info.append(area);
  }
  card.classList.toggle('cn-plain',!info.childElementCount);
  // Edited images may be rotated or have ink in the original sentence margins.
  if(item.sentence&&!item.editedFileId)card.classList.add('cn-sentence-card');
  const menu=node('details','cn-item-menu');const summary=node('summary','cn-menu-trigger','⋯');summary.setAttribute('aria-label',(item.title||'자료')+' 관리');const menuPanel=node('div','cn-menu-panel');
  menu.addEventListener('toggle',()=>{if(menu.open&&menu.isConnected)fitItemMenu(menu,menuPanel);});
  menuPanel.append(action(item.kind==='note'?'메모 편집':'제목·메모','edit-item','cn-menu-button',item.id));
  if(item.kind==='image'){
   if(item.sentence)menuPanel.append(action('문장·글자 크기 수정','edit-sentence','cn-menu-button',item.id));
   const replace=action('사진 교체','replace-image','cn-menu-button',item.id);replace.dataset.cnLock='';
   menuPanel.append(action('사진 편집','edit-image','cn-menu-button',item.id),replace);
   if(revealable(item))menuPanel.append(revealButton(item,'cn-menu-button'));
  }
  if(item.kind!=='note')menuPanel.append(action('보기','view','cn-menu-button',item.id));
  for(const [label,name] of [['아래에 파일 삽입','insert-files'],['아래에 문장 삽입','insert-sentence'],['아래에 메모 삽입','insert-note'],['위로 이동','up'],['아래로 이동','down'],['다른 목록으로 이동','move']]){const b=action(label,name,'cn-menu-button',item.id);if(name==='up')b.disabled=state.items[0]?.id===item.id;if(name==='down')b.disabled=state.items[state.items.length-1]?.id===item.id;if(name==='move')b.disabled=state.groups.length<2;menuPanel.append(b);}
  if(item.kind!=='note')menuPanel.append(action('원본 저장','download','cn-menu-button',item.id));menuPanel.append(action('삭제','delete-item','cn-menu-button cn-danger',item.id));menu.append(summary,menuPanel);head.append(info,menu);card.prepend(head);
  if(note)return {card,media:null};
  const media=node('div','cn-media-host');media.dataset.mediaId=item.id;media.setAttribute('role','button');media.tabIndex=0;media.setAttribute('aria-label',(item.title||'자료')+' 보기');media.addEventListener('click',e=>{if(e.target.closest('a,button'))return;openViewer(item);});media.addEventListener('keydown',e=>{if(e.target===media&&(e.key==='Enter'||e.key===' ')){e.preventDefault();openViewer(item);}});media.append(node('div','cn-media-loading',item.kind==='pdf'?'PDF를 준비하는 중…':'이미지를 준비하는 중…'));card.append(media);
  return {card,media};
}
function renderItems(){
 jumpTarget=null;
 disposeMedia();const seq=state.renderSeq;ui.items.replaceChildren();ui.items.dataset.mode=state.mode;ui.feed.setAttribute('aria-pressed',String(state.mode==='feed'));ui.list.setAttribute('aria-pressed',String(state.mode==='list'));pref.set('mode',state.mode);
 const items=state.items.filter(itemMatches);if(!items.length){ui.items.append(emptyMessage(state.query?'검색 결과가 없어요':'첫 캡처를 모아 보세요',state.query?'제목, 문장 또는 메모의 다른 단어로 검색해 보세요.':'이미지와 PDF를 추가하거나 문장을 직접 입력해 보세요.'));updateScrollNav();return;}
 const pending=[];
 for(const item of items){
  const {card,media}=renderItem(item);
  ui.items.append(card);if(media)pending.push([media,item]);
 }
 lock();
 updateScrollNav();
 if('IntersectionObserver' in window){state.observer=new IntersectionObserver(entries=>{for(const entry of entries){if(!entry.isIntersecting)continue;state.observer?.unobserve(entry.target);const item=state.items.find(i=>i.id===entry.target.dataset.mediaId);if(item)mountMedia(entry.target,item,seq);}}, {rootMargin:'700px 0px'});pending.forEach(([host])=>state.observer.observe(host));}
 else pending.forEach(([host,item])=>mountMedia(host,item,seq));
}
function editItemInline(item,trigger,key){
 const isTitle=key==='title',original=item[key];
 const display=isTitle?trigger.parentElement:trigger;
 const form=node('form',isTitle?'cn-title-form':'cn-memo-form');
 const controls=node('fieldset','cn-inline-controls');
 const field=node('div',isTitle?'cn-title-field input-clear input-clear-auto':'cn-memo-field');
 const input=node(isTitle?'input':'textarea','cn-inline-input');
 const label=node('label','cn-field-label',isTitle?'자료 제목':key==='text'?'메모':'자료 메모');
 input.id='cnInline-'+key+'-'+item.id;label.htmlFor=input.id;
 input.required=key==='text';
 if(isTitle){
  input.type='text';input.maxLength=200;input.enterKeyHint='done';
 }else{
  input.rows=3;input.enterKeyHint='enter';
 }
 input.value=isTitle?trigger.textContent:original||'';
 field.append(input);
 const buttons=node('div','cn-inline-actions');
 const save=node('button','cn-button cn-small cn-primary','저장');save.type='submit';
 const cancel=node('button','cn-button cn-small cn-outline','취소');cancel.type='button';
 buttons.append(save,cancel);controls.append(field,buttons);
 const error=node('p','cn-inline-error');error.setAttribute('role','alert');
 form.append(label,controls,error);display.replaceWith(form);

 const finish=(remove=false)=>{
  const restoreFocus=form.contains(document.activeElement)||document.activeElement===document.body;
  const card=form.closest('.cn-item');
  form.replaceWith(display);
  if(remove){
   (isTitle?display:trigger.closest('.cn-item-memo')).remove();
   card.classList.toggle('cn-plain',!card.querySelector('.cn-item-info').childElementCount);
  }
  if(restoreFocus)(remove?card.querySelector('summary'):trigger).focus({preventScroll:true});
 };
 cancel.addEventListener('click',()=>finish());
 form.addEventListener('keydown',e=>{
  if(e.isComposing||e.keyCode===229||controls.disabled)return;
  if(e.key==='Escape'){e.preventDefault();finish();}
  if(!isTitle&&e.key==='Enter'&&(e.ctrlKey||e.metaKey)){e.preventDefault();form.requestSubmit();}
 });
 input.addEventListener('input',()=>{error.textContent='';});
 form.addEventListener('submit',async e=>{
  e.preventDefault();
  if(controls.disabled)return;
  controls.disabled=true;form.setAttribute('aria-busy','true');error.textContent='';
  try{
   const updated=await window.CaptureStore.updateItem(item.id,{[key]:input.value},{expected:{[key]:original}});
   if(!state.visible||state.groupId!==item.groupId)return;
   if(!form.isConnected){await refresh();return;}
   item[key]=updated[key];item.updatedAt=updated.updatedAt;
   if(isTitle){
    if(updated.titleSet)item.titleSet=true;else delete item.titleSet;
   }
   if(itemMatches(item)){
    if(isTitle){
     trigger.textContent=item.title;trigger.setAttribute('aria-label',item.title+' 제목 편집');
     const card=form.closest('.cn-item');
     card.querySelector('.cn-menu-trigger').setAttribute('aria-label',item.title+' 관리');
     card.querySelector('.cn-media-host')?.setAttribute('aria-label',item.title+' 보기');
     updateRevealButtons(item);
    }else trigger.textContent=item[key];
    finish(isTitle?!window.CaptureStore.itemTitle(item):!item[key].trim());
   }else{
    renderItems();ui.search.focus({preventScroll:true});
   }
   saved(isTitle?'제목을 저장했어요.':'메모를 저장했어요.','memoSave',trigger);
  }catch(err){error.textContent=errorText(err);}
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
  status('사진을 전환하지 못했어요. 저장한 사진은 그대로 유지돼요.',true);
 }else if(results.includes(true))window.playSound?.(shown?'flip':'fold');
}

function getItem(id){return state.items.find(i=>i.id===id);}
function fitItemMenu(menu,panel){
 const {top,bottom}=menu.getBoundingClientRect();
 const navTop=document.getElementById('tabBar')?.getBoundingClientRect().top||window.innerHeight;
 const above=top-12,below=Math.min(navTop,window.innerHeight)-bottom-12;
 const opensAbove=panel.scrollHeight>below&&above>below;
 menu.classList.toggle('cn-menu-above',opensAbove);
 panel.style.setProperty('--cn-menu-room',Math.max(120,opensAbove?above:below)+'px');
}
function closeItemMenu(menu){menu.open=false;menu.querySelector('summary').focus({preventScroll:true});}
function selectFiles(afterId=null,followEnd=false){state.uploadTarget={groupId:state.groupId,afterId,followEnd};ui.file.click();}
async function uploadFiles(files,target){
 if(state.busy)return;
 await busy(async()=>{
  status(files.length+'개 파일을 저장하는 중…');
  await window.CaptureStore.addFiles(target.groupId,files,target.afterId);
  await refresh();
  if(target.followEnd&&state.visible&&state.groupId===target.groupId)jumpCapture('end');
 },files.length+'개 자료를 추가했어요.','add');
}
async function refreshReplacedImage(updated){
 const index=state.items.findIndex(item=>item.id===updated.id);
 if(index<0)return;
 const previous=state.items[index];
 if(updated.groupId!==previous.groupId||updated.order!==previous.order){await refresh();return;}
 state.items[index]=updated;
 const card=[...ui.items.children].find(card=>card.dataset.itemId===updated.id);
 const matches=itemMatches(updated);
 if(!card||!matches){
  if(Boolean(card)!==matches)renderItems();
  return;
 }
 const host=card.querySelector('.cn-media-host'),height=host.getBoundingClientRect().height;
 const restoreFocus=card.contains(document.activeElement);
 const {card:replacement,media}=renderItem(updated);
 media.style.minHeight=height+'px';
 state.observer?.unobserve(host);
 card.replaceWith(replacement);disposeMediaHost(host);lock();
 if(restoreFocus)replacement.querySelector('summary').focus({preventScroll:true});
 await mountMedia(media,updated,state.renderSeq);
}
async function replaceImage(file,{itemId,expectedFileId}){
 if(state.busy||!state.visible)return;
 try{
  await busy(async()=>{
   status('새 사진을 저장하는 중…');
   let updated;
   try{updated=await window.CaptureStore.replaceImage(itemId,file,{expectedFileId});}
   catch(err){if(err?.name==='CaptureImageConflict'&&state.visible)await refresh();throw err;}
   state.revealed.delete(itemId);state.revealTokens.delete(itemId);
   if(state.visible)await refreshReplacedImage(updated);
  },'사진을 교체했어요.');
  if(state.visible)window.showToast?.('사진을 교체했어요.');
 }catch(err){if(state.visible)window.showToast?.(errorText(err));}
}
async function onClick(e){
 for(const menu of root.querySelectorAll('.cn-item-menu[open]'))if(!menu.contains(e.target))menu.open=false;
 const b=e.target.closest('button[data-action]');if(!b||b.disabled)return;const name=b.dataset.action,id=b.dataset.id,item=id?(getItem(id)||(state.viewerItem?.id===id?state.viewerItem:null)):null;
 const menu=b.closest('.cn-item-menu');if(menu)closeItemMenu(menu);
 try{
  if(name==='group'){
   if(state.groupId!==id){
    state.groupId=id;
    if(await refresh()&&state.visible&&state.groupId===id)window.playSound?.('tap');
   }
   return;
  }
  if(name==='mode-feed'||name==='mode-list'){
   const previous=state.mode;
   state.mode=name==='mode-feed'?'feed':'list';renderItems();
   if(previous!==state.mode)window.playSound?.('toggle');
   return;
  }
  if(name==='upload'||name==='upload-bottom'){selectFiles(null,name==='upload-bottom');return;}
  if(name==='insert-files'){selectFiles(id);return;}
  if(name==='jump'){
   const top=window.scrollY;
   jumpCapture(b.dataset.position);
   if(window.scrollY!==top)window.playSound?.(window.scrollY>top?'navDown':'navUp');
   return;
  }
  if(name==='new-group'){groupDialog();return;}if(name==='rename-group'){groupDialog(state.groups.find(g=>g.id===state.groupId));return;}if(name==='delete-group'){deleteGroupDialog();return;}
  if(name==='new-sentence'||name==='sentence-bottom'||name==='insert-sentence'){sentenceDialog(null,name==='insert-sentence'?id:null);return;}
  if(name==='edit-sentence'&&item?.sentence){sentenceDialog(item);return;}
  if(name==='new-note'||name==='insert-note'){noteDialog(null,name==='insert-note'?id:null);return;}
  if(name==='edit-title'&&item){editItemInline(item,b,'title');return;}
  if(name==='edit-memo'&&item){editItemInline(item,b,item.kind==='note'?'text':'caption');return;}
  if(name==='edit-item'&&item){if(item.kind==='note')noteDialog(item);else fileDialog(item);return;}
  if(name==='reveal-image'&&item){await toggleReveal(item);return;}
  if(name==='edit-image'&&item){await editImage(item);return;}
  if(name==='replace-image'&&item?.kind==='image'&&!state.busy){
   state.replaceTarget={itemId:item.id,expectedFileId:item.editedFileId||item.fileId};
   ui.replaceFile.click();return;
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
  if(name==='restore'){ui.restore.click();return;}
 }catch(err){/* busy() has already shown the recoverable failure. */}
}
function makeField(spec){const wrap=node('div','cn-field');const label=node('label','cn-field-label',spec.label);const input=node(spec.type==='textarea'?'textarea':spec.type==='select'?'select':'input');input.name=spec.name;input.id='cnField-'+spec.name;label.htmlFor=input.id;if(spec.type==='textarea'){input.rows=spec.rows||5;input.enterKeyHint='enter';}else if(spec.type!=='select')input.type='text';if(spec.required)input.required=true;if(spec.maxLength)input.maxLength=spec.maxLength;if(spec.options)for(const option of spec.options){const o=node('option','',option.label);o.value=option.value;input.append(o);}input.value=spec.value||'';if(spec.placeholder)input.placeholder=spec.placeholder;wrap.append(label,input);return wrap;}
function showDialog(config){
 if(ui.editor.open)return;ui.editor.replaceChildren();const form=node('form','cn-editor-form');form.method='dialog';const title=node('h3','cn-dialog-title',config.title);title.id='cnEditorTitle';form.append(title);if(config.description)form.append(node('p','cn-dialog-description',config.description));for(const field of config.fields||[])form.append(makeField(field));const error=node('p','cn-dialog-error');error.setAttribute('role','alert');const actions=node('div','cn-dialog-actions');const cancel=node('button','cn-button cn-outline','취소');cancel.type='button';const submit=node('button','cn-button '+(config.danger?'cn-danger-solid':'cn-primary'),config.submitLabel||'저장');submit.type='submit';actions.append(cancel,submit);form.append(error,actions);ui.editor.append(form);
 config.controls?.(form,error);
 cancel.addEventListener('click',()=>ui.editor.close());form.addEventListener('submit',async e=>{e.preventDefault();if(state.editorBusy||!form.reportValidity())return;const values=Object.fromEntries(new FormData(form)),controls=[...form.querySelectorAll('input:enabled,textarea:enabled,select:enabled,button:enabled')];error.textContent='';state.editorBusy=true;form.setAttribute('aria-busy','true');controls.forEach(control=>control.disabled=true);try{
  const result=await config.onSubmit(values);ui.editor.close();
  if(await refresh()&&state.visible)config.afterRefresh?.(result);
  if(config.success&&config.danger){status(config.success);if(state.visible)window.playSound?.('delete');}
  else if(config.success)saved(config.success,config.sound);
 }catch(err){if(err?.name==='CaptureDeleteConflict'||err?.name==='CaptureImageConflict')await refresh();error.textContent=errorText(err);}finally{state.editorBusy=false;form.setAttribute('aria-busy','false');controls.forEach(control=>control.disabled=false);if(!ui.editor.open)ui.editor.replaceChildren();}});
 form.addEventListener('keydown',e=>{if(e.key==='Enter'&&(e.ctrlKey||e.metaKey)&&!e.isComposing&&e.keyCode!==229){e.preventDefault();form.requestSubmit();}});ui.editor.showModal();
 if(config.fields?.some(field=>field.type==='textarea'))window.playSound?.('memo');
 setTimeout(()=>{
  if(form.isConnected&&ui.editor.open)(form.querySelector('[autofocus]')||form.querySelector('input,textarea,select,button'))?.focus();
 },0);
}
function groupDialog(group){showDialog({title:group?'목록 이름 변경':'새 목록 만들기',fields:[{name:'name',label:'목록 이름',required:true,maxLength:100,value:group?.name||'',placeholder:'예: 영어 독해, 시험 오답 모음'}],submitLabel:group?'변경':'만들기',sound:group?'memoSave':'add',success:group?'목록 이름을 변경했어요.':'새 목록을 만들었어요.',onSubmit:async v=>{if(group)await window.CaptureStore.renameGroup(group.id,v.name);else{const added=await window.CaptureStore.createGroup(v.name);state.groupId=added.id;}}});}
// Keep the original line breaks and wrap words before drawing at a fixed resolution.
// Only break inside a word when a single token is wider than the whole card.
const sentenceTooLong='문장이 너무 길어요. 글자를 줄이거나 여러 장으로 나눠 주세요.';
function sentenceLines(ctx,source,width){
 const lines=[];
 const append=line=>{
  if(lines.length>=64)throw Error(sentenceTooLong);
  lines.push(line);
 };
 const segmenter=typeof Intl.Segmenter==='function'?new Intl.Segmenter('ko',{granularity:'grapheme'}):null;
 const fits=value=>ctx.measureText(value).width<=width;
 for(const paragraph of source.replace(/\r\n?/g,'\n').split('\n')){
  let line='',space='';
  for(const token of paragraph.match(/\s+|\S+/gu)||[]){
   if(!token.trim()){space=token.replace(/\t/g,'    ');continue;}
   if(fits(line+space+token)){line+=space+token;space='';continue;}
   if(line)append(line);
   line='';space='';
   if(fits(token)){line=token;continue;}
   for(const part of segmenter?segmenter.segment(token):token){
    const next=segmenter?part.segment:part;
    if(line&&!fits(line+next)){append(line);line='';}
    line+=next;
   }
  }
  append(line);
 }
 return lines;
}
// Preview and saved PNG share the same measured line breaks. Zooming the
// viewer still affects the whole image independently of this font size.
function drawSentence(canvas,source,size,preview=false){
 if(source.length>8192)throw Error(sentenceTooLong);
 if(!source.trim())throw Error('문장을 입력해 주세요.');
 const ctx=canvas.getContext('2d');
 if(!ctx)throw Error('이미지를 만들 수 없어요. 잠시 후 다시 시도해 주세요.');
 const ratio=size/window.CaptureStore.sentenceSizes.normal;
 const width=1440,pad=90,step=Math.round(108*ratio),style=getComputedStyle(root);
 const font='500 '+Math.round(66*ratio)+'px '+style.fontFamily;
 ctx.font=font;
 const lines=sentenceLines(ctx,source,width-pad*2);
 const height=step*lines.length+128,scale=Math.min(preview ? .75 : 1,4096/height);
 canvas.width=Math.ceil(width*scale);canvas.height=Math.ceil(height*scale);
 ctx.fillStyle=style.getPropertyValue('--surface-raised').trim()||'#1c1e21';
 ctx.fillRect(0,0,canvas.width,canvas.height);
 ctx.scale(scale,scale);ctx.font=font;ctx.textBaseline='middle';
 ctx.fillStyle=style.getPropertyValue('--text-title').trim()||'#cbd0e1';
 lines.forEach((line,i)=>ctx.fillText(line,pad,64+step*(i+.5)));
}
async function sentenceImage(source,size){
 const canvas=node('canvas');
 try{
  drawSentence(canvas,source,size);
  const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
  if(!blob)throw Error('문장을 이미지로 만들지 못했어요. 다시 시도해 주세요.');
  return {blob,fileName:'문장.png',sentence:source,sentenceSize:size};
 }finally{canvas.width=canvas.height=0;}
}
function sentenceControls(form,error,initial){
 const {min,max,step,initial:defaultSize}=window.CaptureStore.sentenceSizes;
 const text=form.elements.text,slider=node('input'),amount=node('output','cn-size-value');
 slider.type='range';slider.id='cnSentenceSize';slider.name='sentenceSize';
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
 const box=node('div','cn-sentence-preview'),canvas=node('canvas');
 canvas.id='cnSentencePreview';canvas.setAttribute('aria-hidden','true');
 box.append(canvas);
 form.classList.add('cn-sentence-form');
 error.before(header,row,node('div','cn-field-label','미리보기'),box);
 let frame=0;
 function paint(){
  frame=0;
  if(!form.isConnected)return;
  const empty=!text.value.trim();
  canvas.classList.toggle('cn-preview-empty',empty);
  try{
   drawSentence(canvas,empty?'이 크기로 문장이 표시돼요.':text.value,slider.valueAsNumber,true);
   canvas.hidden=false;
  }catch(err){
   canvas.hidden=true;
   error.textContent=errorText(err);
  }
 }
 function update(){
  const value=slider.valueAsNumber;
  amount.value=value+'%';slider.setAttribute('aria-valuetext',amount.value);
  smaller.disabled=value===min;larger.disabled=value===max;
  error.textContent='';
  if(!frame)frame=requestAnimationFrame(paint);
 }
 slider.addEventListener('input',update);
 text.addEventListener('input',update);
 update();
}
function sentenceDialog(item,afterId=null){
 const groupId=state.groupId,copy=!!item?.editedFileId;
 // Cards saved before size controls existed were rendered at 100%.
 const sizes=window.CaptureStore.sentenceSizes;
 const initial=item?(item.sentenceSize??sizes.normal):sizes.initial;
 showDialog({
  title:item?'문장 수정':'문장 입력',
  description:copy?'필기한 원본은 그대로 두고, 수정한 문장을 바로 아래에 새로 저장해요.':'',
  controls:(form,error)=>sentenceControls(form,error,initial),
  fields:[{name:'text',label:'문장',type:'textarea',required:true,rows:4,value:item?.text||'',
    placeholder:'기억하고 싶은 문장을 입력하거나 붙여 넣으세요. Enter로 줄을 바꿀 수 있어요.'}],
  submitLabel:copy?'사본 저장':'저장',sound:item&&!copy?'memoSave':'add',
  success:copy?'필기를 보존하고 수정한 문장을 아래에 추가했어요.':item?'문장을 수정했어요.':'문장을 추가했어요.',
  onSubmit:async({text,sentenceSize})=>{
   const size=Number(sentenceSize);
   if(item&&!copy&&text===item.text&&size===initial)return item;
   const file=await sentenceImage(text,size);
   if(item&&!copy)return window.CaptureStore.replaceImage(item.id,file,{expectedFileId:item.fileId});
   if(copy){file.title=window.CaptureStore.itemTitle(item);file.caption=item.caption;}
   const [created]=await window.CaptureStore.addFiles(groupId,[file],copy?item.id:afterId);
   return created;
  },
  afterRefresh:result=>{
   if(state.groupId!==groupId)return;
   if(!itemMatches(result)){ui.search.value=state.query='';renderItems();}
   if(!item&&!afterId){jumpCapture('end');return;}
   const card=[...ui.items.children].find(card=>card.dataset.itemId===result.id);
   card?.scrollIntoView({block:'nearest',behavior:'instant'});
  }
 });
}
function titleField(item){
 return {name:'title',label:'자료 제목',maxLength:200,value:window.CaptureStore.itemTitle(item),placeholder:'제목을 입력하세요 (선택)'};
}
function noteDialog(item,afterId=null){
 const groupId=state.groupId,expected=item?{text:item.text,title:item.title}:null;
 const fields=[{name:'text',label:'메모',type:'textarea',required:true,rows:7,value:item?.text||'',placeholder:'공부하며 떠오른 생각이나 헷갈리는 내용을 적어 두세요. Enter로 줄바꿈할 수 있어요.'}];
 if(item)fields.push(titleField(item));
 showDialog({title:item?'메모 편집':'메모 삽입',fields,success:item?'메모를 수정했어요.':'메모를 추가했어요.',sound:item?'memoSave':'add',
  onSubmit:v=>item?window.CaptureStore.updateItem(item.id,{text:v.text,title:v.title},{expected}):window.CaptureStore.addNote(groupId,v.text,afterId)});
}
function fileDialog(item){
 const expected={title:item.title,caption:item.caption};
 showDialog({title:'자료 제목·메모',fields:[titleField(item),
  {name:'caption',label:'자료 메모',type:'textarea',rows:5,value:item.caption||'',placeholder:'메모를 입력하세요 (선택)'}],
  success:'제목과 메모를 저장했어요.',onSubmit:v=>window.CaptureStore.updateItem(item.id,{title:v.title,caption:v.caption},{expected})});
}
function deleteItemDialog(item){
 showDialog({title:'이 자료를 삭제할까요?',description:'“'+(item.title||'내 메모')+'” 자료가 삭제됩니다.',danger:true,submitLabel:'삭제',success:'자료를 삭제했어요.',onSubmit:()=>window.CaptureStore.removeItem(item.id,{expected:item})});
}
function deleteGroupDialog(){
 const group=state.groups.find(g=>g.id===state.groupId);if(!group)return;
 const items=state.items.slice();
 showDialog({title:'이 목록을 삭제할까요?',description:'“'+group.name+'” 목록의 자료와 메모 '+items.length+'개가 함께 삭제됩니다. 필요하면 먼저 캡처 백업을 저장해 주세요.',danger:true,submitLabel:'목록과 자료 삭제',success:'목록을 삭제했어요.',onSubmit:()=>window.CaptureStore.deleteGroup(group.id,{expected:{group,items}})});
}
function moveDialog(item){showDialog({title:'다른 목록으로 이동',fields:[{name:'groupId',label:'이동할 목록',type:'select',required:true,options:state.groups.filter(g=>g.id!==item.groupId).map(g=>({value:g.id,label:g.name}))}],submitLabel:'이동',success:'다른 목록으로 옮겼어요.',onSubmit:v=>window.CaptureStore.moveItem(item.id,v.groupId)});}
function restoreArchive(file){const known=new Set(state.groups.map(g=>g.id));showDialog({title:'캡처 백업을 복원할까요?',description:'현재 자료는 그대로 유지하고 백업의 목록과 자료를 추가합니다.',submitLabel:'추가해서 복원',success:'백업의 자료를 추가했어요.',sound:'restore',onSubmit:async()=>{const result=await window.CaptureStore.importArchive(file);const restored=result.groups.find(g=>!known.has(g.id));if(restored)state.groupId=restored.id;}});}
function downloadBlob(blob,name){const url=URL.createObjectURL(blob),a=node('a');a.href=url;a.download=name;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),60000);}
async function downloadItem(item){try{downloadBlob(await window.CaptureStore.getFile(item.fileId),item.fileName||item.title||'학습자료');}catch(err){status(errorText(err),true);}}
async function editImage(item){
 if(item.kind!=='image'||hasOpenDialog())return;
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
  if(result?.saved&&seq===state.imageEditorSeq&&state.visible){state.revealed.delete(item.id);await refresh();saved('사진 편집을 저장했어요. 원본은 그대로 보관돼요.');}
 }catch(err){status(errorText(err),true);}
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
  const edit=action('✎','viewer-edit-image','cn-button cn-icon',item.id);edit.setAttribute('aria-label','사진 편집');edit.addEventListener('click',()=>{ui.viewer.close();editImage(item);});controls.append(edit);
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
 if(await mountViewerMedia(item))window.playSound?.('tap');
}

window.CaptureNotebook={open,close,hasOpenDialog};
mount();lock();if(root.style.display!=='none')open();
})();
