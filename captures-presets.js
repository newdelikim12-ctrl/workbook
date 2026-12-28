/* Reusable line styles are preferences. Applied lines keep their own formatting. */
(function(){
 'use strict';
 const key='captureNotebook.presets';
 const numbered='1.';
 const markers=Object.freeze(['■','*','#','',numbered,'□','○','●','-','•','▷','▶','◆','◇','※','✓']);
 const keys=Object.freeze(['1','2','3','4','5']);
 const defaults=[
  {marker:'■',indent:0,delta:5,bold:true},
  {marker:'*',indent:4,delta:0,bold:false},
  {marker:'#',indent:1,delta:0,bold:false},
  {marker:'',indent:4,delta:0,bold:false},
  {marker:'',indent:0,delta:0,bold:false}
 ];
 const previousDefaults=[
  {marker:'■',indent:0,delta:10,bold:true},
  {marker:'○',indent:1,delta:5,bold:false},
  {marker:'-',indent:2,delta:0,bold:false}
 ];
 const indents=[0,1,2,3,4];
 const sizes=Array.from({length:13},(_,i)=>i*5-20);
 function validRows(value,count){
  return Array.isArray(value)&&value.length===count&&value.every(row=>{
   return !!row&&typeof row==='object'&&Object.keys(row).length===4&&markers.includes(row.marker)
     &&indents.includes(row.indent)&&sizes.includes(row.delta)&&typeof row.bold==='boolean';
  });
 }
 function valid(value){
  if(Array.isArray(value))return validRows(value,previousDefaults.length);
  if(!value||Object.keys(value).length!==2)return false;
  if(value.version===2)return validRows(value.rows,3);
  if(value.version===3||value.version===4)return validRows(value.rows,4);
  return value.version===5&&validRows(value.rows,defaults.length);
 }
 function read(){
  try{
   const saved=JSON.parse(localStorage.getItem(key));
   if(valid(saved)){
    // Upgrade only the previous defaults. Numbering saved in v4 or later
    // is an explicit choice. Never rewrite notes or the stored settings here.
    const legacy=Array.isArray(saved),rows=legacy?saved:saved.rows;
    return defaults.map((fallback,i)=>{
     const row=rows[i];
     if(!row||legacy&&Object.keys(row).every(k=>row[k]===previousDefaults[i][k]))return {...fallback};
     if(i===1&&saved.version<4&&row.marker===numbered&&row.indent===0&&row.delta===0&&!row.bold)return {...fallback};
     return row;
    });
   }
  }catch(_){}
  return defaults.map(row=>({...row}));
 }
 function plainIndent(marker){return !marker||marker==='*';}
 // A number is a marker only at a word boundary. Leave decimals, hashtags
 // and numbers in ordinary text alone when replacing or clearing a preset.
 function markerInfo(line){
  const match=/^([ \t]*)([1-9]\d{0,8}\.|\S)(?:[ \t]+|(?=\n|$))/u.exec(line);
  if(match){
   const number=match[2].endsWith('.')?parseInt(match[2],10):0;
   if(number||markers.includes(match[2]))return {prefix:match[0],indent:match[1],number,plainIndent:plainIndent(match[2])};
  }
  // Preserve four spaces (or a custom indent) even before typing. Other
  // padding in pasted titles must still be trimmed with its style offsets.
  const indent=/^ {1,4}(?![ \t])/.exec(line)?.[0];
  if(indent&&(indent.length===4||read().some(row=>!row.marker&&row.indent===indent.length))){
   return {prefix:indent,indent,number:0,plainIndent:true};
  }
 }
 function open(){
  const root=document.getElementById('captureView');
  if(!root||document.getElementById('cnPresetSettings')?.open)return;
  const dialog=document.createElement('dialog');
  dialog.id='cnPresetSettings';
  dialog.className='cn-dialog';
  dialog.setAttribute('aria-labelledby','cnPresetTitle');
  dialog.innerHTML=`
   <form>
    <div class="cn-preset-heading">
     <h3 id="cnPresetTitle" class="cn-dialog-title">말머리 서식</h3>
     <button type="button" id="cnPresetDefaults" class="cn-text-button">기본값 복원</button>
    </div>
    <p class="cn-preset-help">커서를 둔 줄이나 선택한 여러 줄에 적용하세요. 4번은 Alt + R로도 쓸 수 있어요.</p>
    <div class="cn-preset-preview"></div>
    <div class="cn-preset-grid">
     <div class="cn-preset-labels" aria-hidden="true">
      <span>서식</span><span>기호</span><span>들여쓰기</span><span>크기</span><span>굵게</span>
     </div>
    </div>
    <p class="cn-preset-help">문장 기본 크기 40%에서 +5는 45%예요.<span hidden> 번호는 Enter로 이어 쓰고, 빈 번호에서 Enter를 한 번 더 누르면 끝나요.</span></p>
    <p class="cn-dialog-error" role="alert"></p>
    <div class="cn-dialog-actions">
     <button type="button" class="cn-button cn-outline">취소</button>
     <button type="submit" class="cn-button cn-primary">저장</button>
    </div>
   </form>`;
  const form=dialog.querySelector('form');
  const error=form.querySelector('[role=alert]');
  const preview=form.querySelector('.cn-preset-preview');
  const grid=form.querySelector('.cn-preset-grid');
  const numberHelp=form.querySelector('.cn-preset-help span');
  let draft=read();
  const renderers=draft.map((_,i)=>{
   const number=i+1;
   const sample=document.createElement('div');
   const text=document.createElement('span');
   const shortcut=document.createElement('kbd');
   shortcut.textContent='Alt + '+keys[i];
   sample.append(text,shortcut);
   preview.append(sample);
   const row=document.createElement('div');
   row.dataset.preset=number;
   const label=document.createElement('span');
   label.textContent=number;
   row.append(label);
   function select(name,title,options,display=String){
    const field=document.createElement('select');
    field.name=name;
    field.setAttribute('aria-label',number+'번 서식 '+title);
    for(const value of options)field.add(new Option(display(value),String(value)));
    field.addEventListener('change',()=>{
     draft[i][name]=name==='marker'?field.value:Number(field.value);
     render();window.playSound?.('format');
    });
    row.append(field);
    return field;
   }
   const marker=select('marker','기호',markers,m=>m||'없음');
   const indent=select('indent','들여쓰기',indents,n=>n+'칸');
   const delta=select('delta','글자 크기 조절',sizes,n=>n===0?'기본':n>0?'+'+n:String(n));
   const bold=document.createElement('button');
   bold.type='button';
   bold.setAttribute('aria-label',number+'번 서식 굵게');
   bold.textContent='B';
   bold.addEventListener('click',()=>{draft[i].bold=!draft[i].bold;render();window.playSound?.('format');});
   row.append(bold);
   grid.append(row);
   function render(){
    const value=draft[i];
    numberHelp.hidden=!draft.some(row=>row.marker===numbered);
    marker.value=value.marker;
    marker.title=value.marker===numbered?'자동 번호 1. 2. 3.':value.marker||'기호 없음';
    indent.value=value.indent;
    delta.value=value.delta;
    bold.setAttribute('aria-pressed',String(value.bold));
    const label=['핵심 내용','세부 사항','보충 설명','세부 내용','일반 본문'][i];
    const plain=plainIndent(value.marker);
    text.textContent=(plain?' '.repeat(value.indent):'')+(value.marker?value.marker+' ':'')+label;
    text.style.whiteSpace='pre-wrap';
    text.style.paddingInlineStart=(plain?0:value.indent)+'em';
    const base=window.CaptureStore.sentenceSizes.initial;
    text.style.fontSize=Math.max(base,base+value.delta)/base+'em';
    text.style.fontWeight=value.bold?'750':'400';
    error.textContent='';
   }
   render();
   return render;
  });
  form.querySelector('#cnPresetDefaults').onclick=()=>{
   if(draft.every((row,i)=>Object.keys(row).every(key=>row[key]===defaults[i][key])))return;
   draft=defaults.map(value=>({...value}));
   window.playSound?.('restore');
   renderers.forEach(render=>render());
  };
  dialog.addEventListener('cancel',()=>window.playSound?.('esc'));
  form.querySelector('.cn-outline').onclick=()=>{dialog.close();window.playSound?.('esc');};
  form.onsubmit=event=>{
   event.preventDefault();
   const settings={version:5,rows:draft};
   if(!valid(settings)){error.textContent='말머리 서식을 확인해 주세요.';return;}
   try{localStorage.setItem(key,JSON.stringify(settings));}
   catch(_){window.playSound?.('error');error.textContent='서식을 저장하지 못했어요. 저장 공간을 확인해 주세요.';return;}
   dialog.close();
   window.dispatchEvent(new CustomEvent('capture-presets-changed'));
   window.playSound?.('memoSave');
   window.showToast?.('말머리 서식을 저장했어요.');
  };
  dialog.addEventListener('close',()=>dialog.remove(),{once:true});
  root.append(dialog);
  dialog.showModal();
  window.playSound?.('expand');
 }
 window.CapturePresets=Object.freeze({read,open,markers,numbered,markerInfo,valid,keys});
})();
