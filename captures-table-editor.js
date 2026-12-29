/* A table edit is one change in the enclosing memo's history. Keep each
   cell's original offsets as rows and columns move, for rich text styles. */
(function(){
 'use strict';
 function open({root,rows,row=0,col=0,convert,editing,submitLabel,onApply,cue}){
  if(document.getElementById('cnTableEditor')?.open)return;
  const limit=window.CaptureStore.tableLimits;
  const dialog=document.createElement('dialog');
  dialog.id='cnTableEditor';dialog.className='cn-dialog';
  dialog.setAttribute('aria-labelledby','cnTableHeading');
  dialog.innerHTML=
   '<form>'+
    '<div class="cn-grid-heading"><h3 class="cn-dialog-title" id="cnTableHeading"></h3><output></output></div>'+
    '<label class="cn-grid-split" hidden>열 구분<select></select></label>'+
    '<div class="cn-grid-tools">'+
     '<button type="button" class="cn-button cn-add-row" title="아래에 행 추가">행 추가</button>'+
     '<button type="button" class="cn-button cn-add-col" title="오른쪽에 열 추가">열 추가</button>'+
     '<button type="button" class="cn-button cn-quiet cn-del-row">행 삭제</button>'+
     '<button type="button" class="cn-button cn-quiet cn-del-col">열 삭제</button>'+
    '</div>'+
    '<div class="cn-grid-confirm" hidden><span role="alert"></span>'+
     '<button type="button" class="cn-button cn-small cn-outline">취소</button>'+
     '<button type="button" class="cn-button cn-small cn-danger-solid"></button></div>'+
    '<p role="alert" class="cn-dialog-error"></p>'+
    '<div class="cn-grid-scroll"><table aria-label="표 내용"></table></div>'+
    '<p class="cn-grid-hint">Tab 다음 칸 · Enter 아래 칸 · Ctrl+Enter </p>'+
    '<div class="cn-dialog-actions">'+
     '<button type="button" class="cn-text-button cn-ungrid" hidden>글로 풀기</button>'+
     '<button type="button" class="cn-button cn-outline">취소</button>'+
     '<button type="submit" class="cn-button cn-primary"></button>'+
    '</div>'+
   '</form>';
  const find=selector=>dialog.querySelector(selector);
  const form=find('form'),grid=find('table'),error=find('.cn-dialog-error');
  const tools=find('.cn-grid-tools'),confirm=find('.cn-grid-confirm');
  const picker=find('select'),submit=find('[type=submit]');
  find('h3').textContent=editing?'표 수정':convert?'표로 바꾸기':'표 만들기';
  submit.textContent=submitLabel;
  find('.cn-grid-hint').append(submitLabel);
  find('.cn-ungrid').hidden=!editing;
  function fail(message){
   error.textContent=message;cue('error');
   if(dialog.open)error.scrollIntoView({block:'nearest'});
  }
  function dismiss(){
   tools.hidden=false;confirm.hidden=true;
   submit.disabled=!grid.rows.length;
  }
  // Keep confirmation inside the app and leave the draft intact on cancel.
  function ask(message,label,accept){
   tools.hidden=true;
   confirm.querySelector('span').textContent=message;
   const action=confirm.querySelector('.cn-danger-solid');
   action.textContent=label;
   action.onclick=()=>{dismiss();accept();};
   confirm.hidden=false;submit.disabled=true;
   confirm.querySelector('.cn-outline').focus();
   confirm.scrollIntoView({block:'nearest'});
  }
  function changed(){
   error.textContent='';
   // Re-splitting the original selection would discard the user's edits.
   picker.disabled=true;
  }
  function focusCell(){
   grid.rows[row].cells[col].firstChild.focus();
  }
  function render(){
   const count=rows.length,width=rows[0]?.length;
   if(!count||!width||count>limit.rows||width>limit.cols){
    grid.replaceChildren();tools.hidden=true;submit.disabled=true;
    find('output').textContent='';
    fail('표는 최대 '+limit.rows+'행, '+limit.cols+'열까지 만들 수 있어요.');
    return;
   }
   error.textContent='';
   const body=document.createElement('tbody');
   rows.forEach((line,r)=>{
    const tr=body.insertRow();
    line.forEach((cell,c)=>{
     const field=document.createElement('textarea');
     field.className='cn-cell';field.rows=1;field.enterKeyHint='next';
     field.dataset.noClear='';field.value=cell.value;
     field.setAttribute('aria-label',(r+1)+'행 '+(c+1)+'열');
     field.autofocus=!dialog.open&&row===r&&col===c;
     tr.insertCell().append(field);
    });
   });
   grid.style.minWidth=width*(width===3?88:108)+'px';
   grid.replaceChildren(body);
   find('output').textContent=count+'행 × '+width+'열';
   find('.cn-add-row').disabled=count>=limit.rows;
   find('.cn-add-col').disabled=width>=limit.cols;
   find('.cn-del-row').disabled=count===1;
   find('.cn-del-col').disabled=width===1;
   dismiss();
  }
  function resize(axis,add){
   const vertical=axis==='row',at=vertical?row:col;
   const line=vertical?rows[row]:rows.map(cells=>cells[col]);
   function apply(){
    if(vertical){
     if(add)rows.splice(++row,0,rows[0].map(()=>({value:''})));
     else{rows.splice(row,1);row=Math.min(row,rows.length-1);}
    }else{
     if(add)col++;
     for(const cells of rows){
      if(add)cells.splice(col,0,{value:''});
      else cells.splice(col,1);
     }
     col=Math.min(col,rows[0].length-1);
    }
    changed();render();focusCell();cue(add?'add':'delete');
   }
   if(!add&&line.some(cell=>cell.value)){
    ask((at+1)+(vertical?'행':'열')+'의 내용도 삭제할까요?','삭제',apply);
   }else apply();
  }
  for(const axis of ['row','col']){
   find('.cn-add-'+axis).onclick=()=>resize(axis,true);
   find('.cn-del-'+axis).onclick=()=>resize(axis,false);
  }
  confirm.querySelector('.cn-outline').onclick=()=>{dismiss();focusCell();};
  if(convert){
   for(const {label,value} of convert.options)picker.add(new Option(label,value));
   picker.value=convert.selected;
   picker.parentElement.hidden=false;
   let delimiter=picker.value;
   picker.onchange=()=>{
    try{rows=convert.split(picker.value);}
    catch(err){picker.value=delimiter;fail(err.message);return;}
    delimiter=picker.value;row=col=0;render();cue('select');
   };
  }
  grid.addEventListener('focusin',e=>{
   const td=e.target.closest('td');
   row=td.parentNode.rowIndex;col=td.cellIndex;
   if(!confirm.hidden)dismiss();
  });
  // A wrapped value can make neighbouring cells taller than their fields.
  grid.addEventListener('click',e=>{
   if(e.target.tagName==='TD')e.target.firstChild.focus();
  });
  grid.addEventListener('input',e=>{
   const field=e.target;
   if(/[\t\r\n]/.test(field.value))field.value=field.value.replace(/[\t\r\n]/g,' ');
   rows[row][col].value=field.value;changed();
  });
  // Spreadsheet pastes can expand the grid. Never clip rows or silently
  // replace neighbouring cells that already contain data.
  grid.addEventListener('paste',e=>{
   const text=e.clipboardData?.getData('text/plain')||'';
   if(!/[\t\r\n]/.test(text))return;
   e.preventDefault();
   const block=text.replace(/\r\n?/g,'\n').replace(/\n$/,'').split('\n',limit.rows+1)
    .map(line=>line.split('\t',limit.cols+1));
   const height=row+block.length,width=col+Math.max(...block.map(line=>line.length));
   if(height>limit.rows||width>limit.cols){
    fail('붙여넣을 내용이 '+limit.rows+'행, '+limit.cols+'열을 넘어요. 범위를 줄여 주세요.');
    return;
   }
   function paste(){
    while(rows.length<height)rows.push(rows[0].map(()=>({value:''})));
    for(const cells of rows)while(cells.length<width)cells.push({value:''});
    block.forEach((line,r)=>line.forEach((value,c)=>{rows[row+r][col+c].value=value;}));
    changed();render();focusCell();cue('add');
   }
   if(block.some((line,r)=>line.some((value,c)=>rows[row+r]?.[col+c]?.value&&rows[row+r][col+c].value!==value))){
    ask('기존 내용을 덮어쓸까요?','붙여넣기',paste);
   }else paste();
  });
  function nextRow(back){
   if(back)row=Math.max(0,row-1);
   else if(row<rows.length-1)row++;
   else if(row+1<limit.rows){resize('row',true);return;}
   focusCell();
  }
  grid.addEventListener('keydown',e=>{
   if(e.isComposing||e.keyCode===229||e.altKey)return;
   if(e.key==='Enter'){
    e.preventDefault();
    if(e.ctrlKey||e.metaKey)form.requestSubmit();
    else nextRow(e.shiftKey);
   }
  });
  // Some mobile keyboards send beforeinput without a usable Enter key.
  grid.addEventListener('beforeinput',e=>{
   if(e.cancelable&&!e.isComposing&&['insertLineBreak','insertParagraph'].includes(e.inputType)){
    e.preventDefault();nextRow(false);
   }
  });
  function apply(plain){
   if(submit.disabled)return;
   if(plain&&!rows.some(line=>line.some(cell=>cell.value.trim()))){
    fail('글로 풀려면 표에 내용을 입력해 주세요.');return;
   }
   if(rows.length===1&&rows[0].length===1&&!rows[0][0].value){
    fail('빈칸 하나만 있어요. 내용을 입력하거나 행 또는 열을 추가해 주세요.');return;
   }
   dialog.close();
   onApply(rows,plain);
  }
  form.onsubmit=e=>{e.preventDefault();apply(false);};
  find('.cn-ungrid').onclick=()=>apply(true);
  find('.cn-dialog-actions .cn-outline').onclick=()=>{dialog.close();cue('esc');};
  dialog.addEventListener('cancel',e=>{
   if(!confirm.hidden){e.preventDefault();dismiss();focusCell();}
   cue('esc');
  });
  dialog.addEventListener('close',()=>dialog.remove(),{once:true});
  render();root.append(dialog);dialog.showModal();cue('expand');
 }
 window.CaptureTableEditor=Object.freeze({open});
})();
