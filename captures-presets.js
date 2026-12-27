/* Reusable line styles are preferences. Applied lines keep their own formatting. */
(function(){
 'use strict';
 const key='captureNotebook.presets';
 const markers=Object.freeze(['■','□','○','●','-','•','▷','▶','◆','◇','※','✓']);
 const defaults=[
  {marker:'■',indent:0,delta:10,bold:true},
  {marker:'○',indent:1,delta:5,bold:false},
  {marker:'-',indent:2,delta:0,bold:false}
 ];
 const indents=[0,1,2,3,4];
 const sizes=Array.from({length:13},(_,i)=>i*5-20);
 function valid(value){
  return Array.isArray(value)&&value.length===defaults.length&&defaults.every((_,index)=>{
   const row=value[index];
   return !!row&&typeof row==='object'&&Object.keys(row).length===4&&markers.includes(row.marker)
     &&indents.includes(row.indent)&&sizes.includes(row.delta)&&typeof row.bold==='boolean';
  });
 }
 function read(){
  try{
   const saved=JSON.parse(localStorage.getItem(key));
   if(valid(saved))return saved;
  }catch(_){}
  return defaults.map(row=>({...row}));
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
    <p class="cn-preset-help">커서를 둔 줄이나 선택한 여러 줄에 단축키로 적용하세요.</p>
    <div class="cn-preset-preview"></div>
    <div class="cn-preset-grid">
     <div class="cn-preset-labels" aria-hidden="true">
      <span>서식</span><span>기호</span><span>들여쓰기</span><span>크기</span><span>굵게</span>
     </div>
    </div>
    <p class="cn-preset-help">기본 글자 크기가 40%라면 +10은 50%예요.</p>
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
  let draft=read();
  const renderers=draft.map((_,i)=>{
   const number=i+1;
   const sample=document.createElement('div');
   const text=document.createElement('span');
   const shortcut=document.createElement('kbd');
   shortcut.textContent='Shift + '+number;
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
     render();
    });
    row.append(field);
    return field;
   }
   const marker=select('marker','기호',markers);
   const indent=select('indent','들여쓰기',indents,n=>n+'칸');
   const delta=select('delta','글자 크기 조절',sizes,n=>n===0?'기본':n>0?'+'+n:String(n));
   const bold=document.createElement('button');
   bold.type='button';
   bold.setAttribute('aria-label',number+'번 서식 굵게');
   bold.textContent='B';
   bold.addEventListener('click',()=>{draft[i].bold=!draft[i].bold;render();});
   row.append(bold);
   grid.append(row);
   function render(){
    const value=draft[i];
    marker.value=value.marker;
    indent.value=value.indent;
    delta.value=value.delta;
    bold.setAttribute('aria-pressed',String(value.bold));
    text.textContent=value.marker+' '+['핵심 내용','세부 사항','보충 설명'][i];
    text.style.paddingInlineStart=value.indent+'em';
    text.style.fontSize=(100+value.delta)+'%';
    text.style.fontWeight=value.bold?'750':'400';
    error.textContent='';
   }
   render();
   return render;
  });
  form.querySelector('#cnPresetDefaults').onclick=()=>{
   draft=defaults.map(value=>({...value}));
   renderers.forEach(render=>render());
  };
  form.querySelector('.cn-outline').onclick=()=>dialog.close();
  form.onsubmit=event=>{
   event.preventDefault();
   if(!valid(draft)){error.textContent='말머리 서식을 확인해 주세요.';return;}
   try{localStorage.setItem(key,JSON.stringify(draft));}
   catch(_){error.textContent='서식을 저장하지 못했어요. 저장 공간을 확인해 주세요.';return;}
   dialog.close();
   window.dispatchEvent(new CustomEvent('capture-presets-changed'));
   window.playSound?.('memoSave');
   window.showToast?.('말머리 서식을 저장했어요.');
  };
  dialog.addEventListener('close',()=>dialog.remove(),{once:true});
  root.append(dialog);
  dialog.showModal();
 }
 window.CapturePresets=Object.freeze({read,open,markers,valid});
})();
