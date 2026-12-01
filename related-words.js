(function(){
  'use strict';

  const RESULT_LIMIT=30;
  let ui, session;

  function element(tag, className, text){
    const node=document.createElement(tag);
    node.className=className;
    if(text!==undefined) node.textContent=text;
    return node;
  }

  function isOpen(){ return !!ui?.dialog.open; }

  function mount(){
    if(ui) return;
    const dialog=document.createElement('dialog');
    dialog.id='relatedWordsDialog';
    dialog.className='app-dialog';
    dialog.setAttribute('aria-labelledby','relatedWordsTitle');
    dialog.innerHTML=`
      <header class="rw-header">
        <h2 id="relatedWordsTitle">관련 단어</h2>
        <button type="button" id="relatedWordsClose" class="rw-button">닫기</button>
      </header>
      <div class="rw-body">
        <ul id="relatedWordsMembers" class="rw-list" aria-label="묶음에 속한 단어"></ul>
        <div id="relatedWordsEditor" hidden>
          <label for="relatedWordsSearch">묶을 단어 검색</label>
          <input type="search" id="relatedWordsSearch" placeholder="영어 또는 뜻" autocomplete="off">
          <ul id="relatedWordsResults" class="rw-list" aria-label="검색 결과"></ul>
          <p id="relatedWordsResultStatus" class="rw-status" role="status"></p>
          <h3 id="relatedWordsSelectionTitle" class="rw-selection-title">선택한 단어</h3>
          <p id="relatedWordsNeedMore" class="rw-status">함께 볼 단어를 하나 이상 추가하세요.</p>
          <ul id="relatedWordsSelected" class="rw-list" aria-labelledby="relatedWordsSelectionTitle"></ul>
        </div>
      </div>
      <footer class="rw-footer">
        <p id="relatedWordsError" class="rw-error" role="alert"></p>
        <div id="relatedWordsViewActions" class="rw-actions">
          <button type="button" id="relatedWordsEdit" class="rw-button rw-primary">묶음 편집</button>
        </div>
        <div id="relatedWordsEditActions" class="rw-actions" hidden>
          <button type="button" id="relatedWordsUngroup" class="rw-button rw-ungroup">묶음 해제</button>
          <button type="button" id="relatedWordsCancel" class="rw-button">취소</button>
          <button type="button" id="relatedWordsSave" class="rw-button rw-primary">저장</button>
        </div>
      </footer>`;
    document.body.append(dialog);
    const get=suffix=>dialog.querySelector('#relatedWords'+suffix);
    ui={
      dialog, close:get('Close'), members:get('Members'), editor:get('Editor'), search:get('Search'),
      results:get('Results'), resultStatus:get('ResultStatus'), selected:get('Selected'),
      selectionTitle:get('SelectionTitle'), needMore:get('NeedMore'), error:get('Error'), viewActions:get('ViewActions'),
      editActions:get('EditActions'), edit:get('Edit'), ungroup:get('Ungroup'),
      cancel:get('Cancel'), save:get('Save')
    };
    ui.close.addEventListener('click',close);
    ui.edit.addEventListener('click',()=>{ renderEditor(); ui.search.focus(); });
    ui.save.addEventListener('click',save);
    ui.ungroup.addEventListener('click',ungroup);
    ui.cancel.addEventListener('click',()=>{
      if(session.members.length<2){ close(); return; }
      renderView();
      ui.edit.focus();
    });
    ui.search.addEventListener('input',renderSearch);
    dialog.addEventListener('keydown',event=>event.stopPropagation());
    dialog.addEventListener('cancel',event=>{ event.preventDefault(); close(); });
  }

  function open(){
    if(isOpen()||anyDialogOpen()) return;
    const anchor=words[currentIndex];
    if(!anchor) return;
    const members=window.RelatedWordGroups.members(anchor);
    const anchorEntry=members.find(entry=>entry.word===anchor);
    if(!anchorEntry) return;
    mount();
    session={anchor, anchorEntry, members, opener:document.getElementById('cardRelatedBtn')};
    if(members.length>1) renderView();
    else renderEditor();
    ui.dialog.showModal();
    ui.close.focus({preventScroll:true});
  }

  function close(){
    const opener=session?.opener;
    session=null;
    ui.dialog.close();
    if(opener?.isConnected) opener.focus({preventScroll:true});
  }

  function row(entry, tag, detail){
    const item=element('li','rw-item');
    const content=element(tag,'rw-entry');
    if(tag==='button') content.type='button';
    const text=element('span','rw-entry-text');
    const english=element('strong','rw-english',entry.eng);
    english.lang='en';
    text.append(english,element('span','rw-meaning',entry.kor),element('span','rw-deck',entry.deckName));
    content.append(text,element('span','rw-detail',detail));
    item.append(content);
    return {item, content};
  }

  function anchorFirst(entries){
    return [session.anchorEntry,...entries.filter(entry=>entry.word!==session.anchor)];
  }

  function showEditor(show){
    ui.members.hidden=ui.viewActions.hidden=show;
    ui.editor.hidden=ui.editActions.hidden=!show;
    ui.error.textContent='';
    ui.members.parentElement.scrollTop=0;
  }

  function renderView(){
    showEditor(false);
    ui.members.replaceChildren(...anchorFirst(session.members).map(entry=>{
      if(entry.word===session.anchor){
        const {item, content}=row(entry,'div','현재 카드');
        content.setAttribute('aria-current','true');
        return item;
      }
      const {item, content}=row(entry,'button','›');
      content.lastElementChild.setAttribute('aria-hidden','true');
      content.addEventListener('click',()=>{
        close();
        openRelatedWord(entry.deckId,entry.word);
      });
      return item;
    }));
  }

  function renderEditor(){
    showEditor(true);
    session.selected=new Map(anchorFirst(session.members).map(entry=>[entry.word,entry]));
    ui.search.value='';
    ui.ungroup.hidden=session.members.length<2;
    renderSelected();
    renderSearch();
  }

  function changeSelection(entry){
    const selected=session.selected;
    if(selected.has(entry.word)) selected.delete(entry.word);
    else selected.set(entry.word,entry);
    ui.error.textContent='';
    renderSelected();
    const resultButton=session.resultButtons.get(entry.word);
    if(resultButton) updateResult(resultButton,selected.has(entry.word));
  }

  function renderSelected(){
    ui.selectionTitle.textContent=`선택한 단어 ${session.selected.size}개`;
    ui.save.disabled=session.selected.size<2;
    ui.needMore.hidden=!ui.save.disabled;
    ui.selected.replaceChildren(...Array.from(session.selected.values(),entry=>{
      if(entry.word===session.anchor) return row(entry,'div','현재 카드').item;
      const {item, content}=row(entry,'div','');
      const remove=element('button','rw-button rw-remove','빼기');
      remove.type='button';
      remove.setAttribute('aria-label',entry.eng+' 빼기 ('+entry.deckName+')');
      remove.addEventListener('click',()=>{
        changeSelection(entry);
        const next=ui.selected.querySelector('button')||ui.search;
        next.focus({preventScroll:true});
      });
      content.lastElementChild.replaceWith(remove);
      return item;
    }));
  }

  function updateResult(button,selected){
    button.setAttribute('aria-pressed',String(selected));
    button.lastElementChild.textContent=selected?'선택됨':'추가';
  }

  function renderSearch(){
    const query=searchVal('relatedWordsSearch');
    const matches=[];
    if(query){
      for(const entry of window.RelatedWordGroups.entries()){
        if(entry.word===session.anchor||!matchQ(entry.word,query)) continue;
        matches.push(entry);
        if(matches.length>RESULT_LIMIT) break;
      }
    }
    session.resultButtons=new Map();
    ui.results.replaceChildren(...matches.slice(0,RESULT_LIMIT).map(entry=>{
      const {item, content}=row(entry,'button','');
      if(entry.groupId&&entry.groupId!==session.anchorEntry.groupId){
        content.disabled=true;
        content.lastElementChild.textContent='다른 묶음';
      }else{
        session.resultButtons.set(entry.word,content);
        content.lastElementChild.setAttribute('aria-hidden','true');
        updateResult(content,session.selected.has(entry.word));
        content.addEventListener('click',()=>changeSelection(entry));
      }
      return item;
    }));
    let status='';
    if(query&&!matches.length) status='함께 묶을 단어를 찾지 못했어요.';
    else if(matches.length>RESULT_LIMIT) status=`검색 결과를 ${RESULT_LIMIT}개까지 표시해요.`;
    ui.resultStatus.textContent=status;
  }

  function save(){
    const result=window.RelatedWordGroups.save(session.anchor,[...session.selected.keys()]);
    if(!result.ok){ ui.error.textContent=result.error; return; }
    session.members=window.RelatedWordGroups.members(session.anchor);
    session.anchorEntry=session.members.find(entry=>entry.word===session.anchor);
    renderView();
    ui.edit.focus();
  }

  function ungroup(){
    const result=window.RelatedWordGroups.clear(session.anchor);
    if(!result.ok){ ui.error.textContent=result.error; return; }
    close();
    showToast('관련 단어 묶음을 해제했어요.');
  }

  window.RelatedWords={open,isOpen};
})();
