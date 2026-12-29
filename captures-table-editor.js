/* A table edit is one change in the enclosing memo's history. Keep each
   cell's original offsets as rows and columns move, for rich text styles. */
(function(){
 'use strict';
 function open({root,rows,row=0,col=0,layout={},convert,editing,submitLabel,onApply,cue,mountMove,position=false}){
  if(document.getElementById('cnTableEditor')?.open)return;
  const limit=window.CaptureStore.tableLimits,model=window.CaptureGrid;
  const dialog=document.createElement('dialog');
  dialog.id='cnTableEditor';dialog.className='cn-dialog';
  dialog.setAttribute('aria-labelledby','cnTableHeading');
  dialog.innerHTML=`
   <form>
    <div class="cn-grid-heading">
     <h3 class="cn-dialog-title" id="cnTableHeading"></h3><output></output><div class="cn-grid-move"></div>
    </div>
    <label class="cn-grid-split" hidden>열 구분<select></select></label>
    <div class="cn-grid-tools">
     <div class="cn-grid-structure">
      <button type="button" class="cn-button cn-add-row" title="아래에 행 추가">행 추가</button>
      <button type="button" class="cn-button cn-add-col" title="오른쪽에 열 추가">열 추가</button>
      <button type="button" class="cn-button cn-quiet cn-del-row">행 삭제</button>
      <button type="button" class="cn-button cn-quiet cn-del-col">열 삭제</button>
     </div>
     <div class="cn-grid-format">
      <button type="button" class="cn-button cn-grid-style" aria-expanded="false" aria-controls="cnGridStyle">크기·정렬</button>
      <button type="button" class="cn-button cn-merge">셀 합치기</button>
      <button type="button" class="cn-button cn-split">셀 나누기</button>
     </div>
     <div id="cnGridStyle" hidden>
      <div class="cn-grid-line">
       <label for="cnRowHeight"></label>
       <input type="range" class="cn-row-height" id="cnRowHeight" min="32" max="320">
       <output for="cnRowHeight"></output>
       <button type="button" class="cn-text-button cn-reset-height" aria-label="행 높이 초기화">자동</button>
      </div>
      <div class="cn-grid-line">
       <label for="cnColWidth"></label>
       <input type="range" class="cn-col-width" id="cnColWidth" min="48" max="480">
       <output for="cnColWidth"></output>
       <button type="button" class="cn-text-button cn-reset-width" aria-label="열 너비 초기화">자동</button>
      </div>
      <div class="cn-grid-align" role="group" aria-label="표 전체 글자 정렬">
       <span>글자 정렬</span>
       <button type="button" class="cn-button" data-align="left">왼쪽</button>
       <button type="button" class="cn-button" data-align="center">가운데</button>
       <button type="button" class="cn-button" data-align="right">오른쪽</button>
      </div>
     </div>
    </div>
    <div class="cn-grid-confirm" hidden>
     <span role="alert"></span>
     <button type="button" class="cn-button cn-small cn-outline">취소</button>
     <button type="button" class="cn-button cn-small cn-danger-solid"></button>
    </div>
    <div class="cn-grid-merge" hidden>
     <span role="status"></span>
     <button type="button" class="cn-button cn-small cn-outline">취소</button>
     <button type="button" class="cn-button cn-small cn-primary cn-merge-apply">합치기</button>
    </div>
    <div class="cn-grid-divide" hidden>
     <button type="button" class="cn-button cn-split-col">좌우 2칸</button>
     <button type="button" class="cn-button cn-split-row">위아래 2칸</button>
     <button type="button" class="cn-button cn-outline">취소</button>
    </div>
    <p role="alert" class="cn-dialog-error"></p>
    <div class="cn-grid-scroll"><table aria-label="표 내용"></table></div>
    <p class="cn-grid-hint">Tab 다음 칸 · Enter 아래 칸 · Ctrl+Enter </p>
    <div class="cn-dialog-actions">
     <button type="button" class="cn-text-button cn-ungrid" hidden>글로 풀기</button>
     <button type="button" class="cn-button cn-outline">취소</button>
     <button type="submit" class="cn-button cn-primary"></button>
    </div>
   </form>`;
  const find=selector=>dialog.querySelector(selector);
  const form=find('form'),grid=find('table'),error=find('.cn-dialog-error');
  const tools=find('.cn-grid-tools'),confirm=find('.cn-grid-confirm');
  const merge=find('.cn-grid-merge'),divide=find('.cn-grid-divide');
  const panel=find('#cnGridStyle'),style=find('.cn-grid-style');
  const picker=find('select'),submit=find('[type=submit]');
  const alignments=panel.querySelectorAll('[data-align]');
  find('h3').textContent=editing?'표 수정':convert?'표로 바꾸기':'표 만들기';
  submit.textContent=submitLabel;
  find('.cn-grid-hint').append(submitLabel);
  find('.cn-ungrid').hidden=!editing;
  mountMove?.(find('.cn-grid-move'));

  // Coordinates always refer to the source grid, even when a span removes
  // physical TDs from rows in the editor.
  let spans,dirty=false,corner,selection;
  const span=(r,c)=>spans.get(r+','+c);
  function cellAt(r,c){
   const merged=span(r,c);
   const tr=grid.rows[merged?.row??r];
   return tr.querySelector('td[data-col="'+(merged?.col??c)+'"]');
  }
  function focusCell(){
   cellAt(row,col).firstChild.focus();
  }
  function fail(message){
   error.textContent=message;cue('error');
   if(dialog.open)error.scrollIntoView({block:'nearest'});
  }
  function changed(){
   error.textContent='';
   // Re-splitting the original selection would discard the user's edits.
   dirty=picker.disabled=true;
  }
  function mode(operation){
   error.textContent='';
   tools.hidden=!!operation;
   confirm.hidden=operation!==confirm;
   divide.hidden=operation!==divide;
   merge.hidden=operation!==merge;
   submit.disabled=find('.cn-ungrid').disabled=!!operation;
   picker.disabled=dirty||!!operation;
   if(operation||!panel.hidden){
    panel.hidden=true;style.setAttribute('aria-expanded','false');
   }
   if(operation===merge||selection){
    for(const field of grid.querySelectorAll('textarea'))field.readOnly=operation===merge;
    grid.classList.toggle('cn-choosing',operation===merge);
    if(operation!==merge){
     for(const td of grid.querySelectorAll('.cn-in-range'))td.classList.remove('cn-in-range');
     selection=null;
    }
   }
  }
  // Keep confirmation inside the app and leave the draft intact on cancel.
  function ask(message,label,accept){
   mode(confirm);
   confirm.querySelector('span').textContent=message;
   const action=confirm.querySelector('.cn-danger-solid');
   action.textContent=label;
   action.onclick=()=>{mode();accept();};
   confirm.querySelector('.cn-outline').focus();
   confirm.scrollIntoView({block:'nearest'});
  }
  function cancelOperation(){mode();focusCell();cue('esc');}
  for(const el of [merge,divide,confirm])el.querySelector('.cn-outline').onclick=cancelOperation;

  function size(){model.size(grid,layout,rows[0].length,true);}
  const adjustments=[];
  function bindAxis(axis,key,slider){
   const vertical=axis==='row';
   const line=slider.parentElement,label=line.querySelector('label'),out=line.querySelector('output');
   const reset=line.querySelector('button');
   function update(){
    const index=vertical?row:col;
    const value=layout[key]?.[index];
    label.textContent=(index+1)+(vertical?'행 높이':'열 너비');
    const dimension=value||(vertical?grid.rows[index].offsetHeight:grid.querySelectorAll('col')[index]?.offsetWidth);
    slider.value=dimension||Number(slider.min);
    out.value=value?value+'px':'자동';
    reset.disabled=!value;
   }
   function set(value){
    const index=vertical?row:col;
    const values=layout[key]||Array(vertical?rows.length:rows[0].length).fill(0);
    values[index]=value;
    if(values.some(Boolean))layout[key]=values;
    else delete layout[key];
    changed();size();update();
   }
   slider.oninput=()=>set(slider.valueAsNumber);
   slider.onchange=()=>cue('format');
   reset.onclick=()=>{set(0);cue('format');};
   adjustments.push(update);
  }
  bindAxis('row','heights',find('.cn-row-height'));
  bindAxis('col','widths',find('.cn-col-width'));
  function syncPanel(){
   if(panel.hidden)return;
   for(const update of adjustments)update();
   for(const b of alignments)b.setAttribute('aria-pressed',String((layout.align||'center')===b.dataset.align));
  }
  style.onclick=()=>{
   panel.hidden=!panel.hidden;
   style.setAttribute('aria-expanded',String(!panel.hidden));syncPanel();
   cue(panel.hidden?'collapse':'expand');
  };
  for(const b of alignments)b.onclick=()=>{
   if((layout.align||'center')===b.dataset.align)return;
   layout.align=b.dataset.align;
   changed();size();syncPanel();cue('format');
  };
  function select(td){
   row=+td.dataset.row;col=+td.dataset.col;
   grid.querySelector('.cn-current')?.classList.remove('cn-current');
   td.classList.add('cn-current');syncPanel();
  }
  function render(){
   const count=rows.length,width=rows[0]?.length;
   if(!count||!width||count>limit.rows||width>limit.cols){
    grid.replaceChildren();tools.hidden=true;submit.disabled=true;
    find('output').textContent='';
    fail('표는 최대 '+limit.rows+'행, '+limit.cols+'열까지 만들 수 있어요.');
    return;
   }
   spans=model.map(layout);
   const body=document.createElement('tbody');
   rows.forEach((line,r)=>{
    const tr=body.insertRow();
    line.forEach((cell,c)=>{
     const merged=span(r,c);
     if(merged&&(merged.row!==r||merged.col!==c))return;
     const field=document.createElement('textarea');
     field.className='cn-cell';field.rows=1;field.enterKeyHint='next';
     field.dataset.noClear='';field.value=cell.value;
     field.setAttribute('aria-label',(r+1)+'행 '+(c+1)+'열');
     const td=tr.insertCell();
     td.dataset.row=r;td.dataset.col=c;
     if(merged){td.rowSpan=merged.rows;td.colSpan=merged.cols;}
     td.append(field);
    });
   });
   grid.replaceChildren(body);
   size();mode();
   const td=cellAt(row,col);
   if(!dialog.open&&!position)td.firstChild.autofocus=true;
   select(td);
   find('output').textContent=count+'행 × '+width+'열';
   find('.cn-add-row').disabled=count>=limit.rows;
   find('.cn-add-col').disabled=width>=limit.cols;
   find('.cn-del-row').disabled=count===1;
   find('.cn-del-col').disabled=width===1;
   find('.cn-merge').disabled=grid.querySelectorAll('td').length<2;
   find('.cn-split-row').disabled=count>=limit.rows;
   find('.cn-split-col').disabled=width>=limit.cols;
  }
  function resize(axis,add){
   const vertical=axis==='row',at=vertical?row:col;
   const current=span(row,col);
   const index=add?at+(vertical?current?.rows??1:current?.cols??1):at;
   const line=vertical?rows[row]:rows.map(cells=>cells[col]);
   function apply(){
    try{model.resize(rows,layout,axis,index,add);}catch(err){fail(err.message);return;}
    if(vertical)row=Math.min(index,rows.length-1);
    else col=Math.min(index,rows[0].length-1);
    changed();render();focusCell();cue(add?'add':'delete');
   }
   if(!add&&line.some(cell=>cell.value)){
    ask((at+1)+(vertical?'행':'열')+'의 내용도 삭제할까요?','삭제',apply);
   }else apply();
  }
  for(const axis of ['row','col']){
   find('.cn-add-'+axis).onclick=()=>resize(axis,true);
   find('.cn-del-'+axis).onclick=()=>resize(axis,false);
   find('.cn-split-'+axis).onclick=()=>split(axis);
  }
  function split(axis){
   try{model.split(rows,layout,row,col,axis);}catch(err){fail(err.message);return;}
   changed();render();focusCell();cue('format');
  }
  find('.cn-split').onclick=()=>{
   if(span(row,col)){split();return;}
   if(rows.length>=limit.rows&&rows[0].length>=limit.cols){fail('표 크기를 줄인 뒤 나눠 주세요.');return;}
   mode(divide);divide.querySelector('button:enabled').focus();cue('expand');
  };
  function choose(td){
   corner=td;
   const start=cellAt(row,col),r=+td.dataset.row,c=+td.dataset.col;
   const r0=Math.min(row,r),c0=Math.min(col,c);
   const r1=Math.max(row+start.rowSpan,r+td.rowSpan)-1;
   const c1=Math.max(col+start.colSpan,c+td.colSpan)-1;
   selection=[r0,c0,r1,c1];
   for(const cell of grid.querySelectorAll('td')){
    const i=+cell.dataset.row,j=+cell.dataset.col;
    cell.classList.toggle('cn-in-range',i>=r0&&i<=r1&&j>=c0&&j<=c1);
   }
   const same=td===start;
   merge.querySelector('span').textContent=same?'합칠 끝 칸을 누르세요.':(r1-r0+1)+'행 × '+(c1-c0+1)+'열 선택';
   find('.cn-merge-apply').disabled=same;
   error.textContent='';
  }
  find('.cn-merge').onclick=()=>{
   mode(merge);choose(cellAt(row,col));focusCell();cue('expand');
  };
  function combine(){
   if(!selection||find('.cn-merge-apply').disabled)return;
   try{model.merge(rows,layout,...selection);}catch(err){fail(err.message);return;}
   [row,col]=selection;
   changed();render();focusCell();cue('format');
  }
  find('.cn-merge-apply').onclick=combine;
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
   if(!merge.hidden){choose(td);return;}
   if(tools.hidden)mode();
   select(td);
  });
  // A wrapped value can make neighbouring cells taller than their fields.
  grid.addEventListener('click',e=>{
   const td=e.target.closest('td');if(!td)return;
   if(!merge.hidden)choose(td);
   if(e.target===td)td.firstChild.focus();
  });
  function write(r,c,value){
   const cell=rows[r][c];
   if(cell.value===value)return;
   cell.value=value;
   delete cell.sources;
   const merged=span(r,c);
   if(merged)delete merged.parts;
  }
  grid.addEventListener('input',e=>{
   // A final composition event can arrive as focus moves to another cell.
   const field=e.target,td=field.closest('td');
   if(/[\t\r\n]/.test(field.value))field.value=field.value.replace(/[\t\r\n]/g,' ');
   write(+td.dataset.row,+td.dataset.col,field.value);changed();
  });
  // Spreadsheet pastes can expand the grid. Never clip rows or silently
  // replace neighbouring cells that already contain data.
  grid.addEventListener('paste',e=>{
   const text=e.clipboardData?.getData('text/plain')||'';
   if(!/[\t\r\n]/.test(text))return;
   e.preventDefault();
   if(!merge.hidden)return;
   const block=text.replace(/\r\n?/g,'\n').replace(/\n$/,'').split('\n',limit.rows+1)
    .map(line=>line.split('\t',limit.cols+1));
   const height=row+block.length,width=col+Math.max(...block.map(line=>line.length));
   if(height>limit.rows||width>limit.cols){
    fail('붙여넣을 내용이 '+limit.rows+'행, '+limit.cols+'열을 넘어요. 범위를 줄여 주세요.');
    return;
   }
   if(block.some((line,r)=>line.some((_,c)=>{
    const m=span(row+r,col+c);
    return m&&(m.row!==row+r||m.col!==col+c);
   }))){
    fail('합친 셀과 겹쳐요. 먼저 셀을 나눈 뒤 붙여 넣어 주세요.');return;
   }
   function paste(){
    while(rows.length<height)model.resize(rows,layout,'row',rows.length,true);
    while(rows[0].length<width)model.resize(rows,layout,'col',rows[0].length,true);
    block.forEach((line,r)=>line.forEach((value,c)=>write(row+r,col+c,value)));
    changed();render();focusCell();cue('add');
   }
   if(block.some((line,r)=>line.some((value,c)=>rows[row+r]?.[col+c]?.value&&rows[row+r][col+c].value!==value))){
    ask('기존 내용을 덮어쓸까요?','붙여넣기',paste);
   }else paste();
  });
  function nextRow(back){
   const target=back?row-1:row+(span(row,col)?.rows??1);
   if(target>=rows.length&&target<limit.rows){resize('row',true);return;}
   if(target>=0&&target<rows.length)cellAt(target,col).firstChild.focus();
  }
  grid.addEventListener('keydown',e=>{
   if(e.isComposing||e.keyCode===229||e.altKey)return;
   if(!merge.hidden){
    if(e.key==='Enter'){e.preventDefault();combine();return;}
    if(!['ArrowUp','ArrowDown','ArrowLeft','ArrowRight'].includes(e.key))return;
    e.preventDefault();
    let r=+corner.dataset.row,c=+corner.dataset.col;
    if(e.key==='ArrowUp')r--;
    if(e.key==='ArrowDown')r+=corner.rowSpan;
    if(e.key==='ArrowLeft')c--;
    if(e.key==='ArrowRight')c+=corner.colSpan;
    if(rows[r]?.[c])cellAt(r,c).firstChild.focus();
   }else if(e.key==='Enter'&&!e.ctrlKey&&!e.metaKey){
    e.preventDefault();nextRow(e.shiftKey);
   }
  });
  // The same shortcut applies from the size and position controls.
  form.addEventListener('keydown',e=>{
   if(e.key!=='Enter'||!(e.ctrlKey||e.metaKey)||e.defaultPrevented||e.isComposing||e.keyCode===229||e.altKey)return;
   e.preventDefault();
   if(!submit.disabled)form.requestSubmit();
  });
  // Some mobile keyboards send beforeinput without a usable Enter key.
  grid.addEventListener('beforeinput',e=>{
   if(e.cancelable&&!e.isComposing&&['insertLineBreak','insertParagraph'].includes(e.inputType)){
    e.preventDefault();if(merge.hidden)nextRow(false);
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
   onApply(rows,plain,layout);
  }
  form.onsubmit=e=>{e.preventDefault();apply(false);};
  find('.cn-ungrid').onclick=()=>apply(true);
  find('.cn-dialog-actions .cn-outline').onclick=()=>{dialog.close();cue('esc');};
  dialog.addEventListener('cancel',e=>{
   if(tools.hidden){e.preventDefault();cancelOperation();}
   else cue('esc');
  });
  dialog.addEventListener('close',()=>dialog.remove(),{once:true});
  render();root.append(dialog);dialog.showModal();cue('expand');
 }
 window.CaptureTableEditor=Object.freeze({open});
})();
