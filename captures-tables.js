/* The note remains plain, searchable text. Only entire lines marked by an
   explicit table command are tables. Tabs and line breaks belong to the text. */
(function(global){
'use strict';

const choices=[
 ['tab','탭',/\t/g],['pipe','세로선 |',/ *\| */g],['comma','쉼표 ,',/ *, */g],
 ['colon','콜론 :',/ *: */g],['wide','두 칸 이상',/ {2,}/g],
 ['first','첫 공백',/ +/g],['space','모든 공백',/ +/g],['line','한 줄씩',null]
];
function conversion(text,start){
 const lines=text.split('\n');
 const {rows,cols}=global.CaptureStore.tableLimits;
 if(lines.length>rows)throw Error('표는 한 번에 '+rows+'행까지 만들 수 있어요. 범위를 줄여 주세요.');
 function split(value){
  const re=choices.find(([key])=>key===value)[2];
  let offset=start,width=1;
  const result=lines.map(line=>{
   const row=[];
   let from=0;
   function push(end){
    row.push({value:line.slice(from,end),start:offset+from,end:offset+end});
   }
   // Tabs always separate cells, including empty ones from a spreadsheet.
   if(re)for(const match of line.matchAll(re)){
    if(row.length>=cols-1)throw Error('열이 '+cols+'개를 넘어요. 다른 구분을 선택해 주세요.');
    push(match.index);from=match.index+match[0].length;
    if(value==='first')break;
   }
   push(line.length);offset+=line.length+1;
   width=Math.max(width,row.length);
   return row;
  });
  for(const row of result)while(row.length<width)row.push({value:''});
  return result;
 }
 const options=choices.filter(([key])=>!text.includes('\t')||key==='tab')
   .map(([value,label])=>({value,label}));
 let selected='line';
 for(const [key,,re] of choices){
  if(key==='tab'&&text.includes('\t')){selected=key;break;}
  if(key==='line'||key==='space')continue;
  if(key==='first'&&(lines.length<2||lines.some(line=>line.trim().split(/ +/).length!==2)))continue;
  if(lines.every(line=>line.match(re))){selected=key;break;}
 }
 return {options,selected,split};
}
function at(style,start,end=start){
 return style.memoTables?.find(t=>t.start<=start&&t.end>=end);
}
function open({root,cue,before,row=0,col=0,submitLabel,onApply,report,position=false,drop}){
 let {start,end,text,style}=before;
 const existing=at(style,start,end);
 if(!existing&&end>start&&text[end-1]==='\n')end--;
 const target=existing||at(style,start,end);
 if(target)({start,end}=target);
 if(!target&&style.memoTables?.some(t=>t.start<end&&start<t.end)){
  report('기존 표는 셀을 눌러 편집하거나, 글로 푼 뒤 다시 선택해 주세요.');return;
 }
 let rows,convert=null;
 try{
  if(start===end)rows=[[{value:''},{value:''}],[{value:''},{value:''}]];
  else{
   const source=conversion(text.slice(start,end),start);
   if(!target&&source.options.length>1)convert=source;
   rows=source.split(target?'tab':source.selected);
  }
 }catch(error){
  if(!convert){report(error.message);return;}
  convert.selected='line';rows=convert.split('line');
 }
 const layout=target?structuredClone(target):{};
 delete layout.start;delete layout.end;
 const move=target&&global.CaptureTableMove.create(before,target,cue);
 if(drop){
  if(move)onApply(move.drop(drop));
  return;
 }
 global.CaptureTableEditor.open({
  root,rows,row,col,convert,editing:!!target,submitLabel,cue,layout,position,
  mountMove:move?host=>move.mount(host,position):undefined,
  onApply:(cells,plain)=>{
   const next=replace(before,start,end,cells,layout);
   const result=move?move.apply(next):next;
   if(plain)result.style.memoTables=result.style.memoTables.filter(t=>t.start!==result.start);
   onApply(result);
  }
 });
}
// Merging down a column and moving a table can both reorder source slices.
// Each slice must be located independently in the sorted list of runs.
function copyRuns(out,runs,from,to,pos,changedLength){
 if(to<=from)return;
 let lo=0,hi=runs.length;
 while(lo<hi){
  const mid=(lo+hi)>>>1;
  if(runs[mid].end<=from)lo=mid+1;else hi=mid;
 }
 for(let i=lo;i<runs.length&&runs[i].start<to;i++){
  const run=runs[i];
  if(changedLength===undefined)out.push({...run,start:pos+Math.max(0,run.start-from),end:pos+Math.min(to,run.end)-from});
  else if(run.start<=from&&run.end>=to&&changedLength)out.push({...run,start:pos,end:pos+changedLength});
 }
}
function replace(before,start,end,rows,layout){
 const {text,style}=before;
 const runs=[],pieces=[];
 let pos=0;
 function append(value){pieces.push(value);pos+=value.length;}
 function copy(from,to,value){
  copyRuns(runs,style.memoRuns,from,to,pos,value===text.slice(from,to)?undefined:value.length);
  append(value);
 }
 function copyCell(cell){
  if(cell.sources&&cell.sources.map(part=>part.value).join(' ')===cell.value){
   cell.sources.forEach((part,i)=>{if(i)append(' ');copyCell(part);});
  }else if(cell.start<cell.end)copy(cell.start,cell.end,cell.value);
  else append(cell.value);
 }
 copy(0,start,text.slice(0,start));
 if(start&&text[start-1]!=='\n')append('\n');
 const first=pos;
 rows.forEach((row,i)=>{
  if(i)append('\n');
  row.forEach((cell,j)=>{
   if(j)append('\t');
   copyCell(cell);
  });
 });
 const last=pos;
 if(end<text.length&&text[end]!=='\n')append('\n');
 const delta=pos-end;
 copy(end,text.length,text.slice(end));
 const tables=style.memoTables||[];
 const memoTables=[
  ...tables.filter(t=>t.end<=start),
  {start:first,end:last,...layout},
  ...tables.filter(t=>t.start>=end).map(t=>({...t,start:t.start+delta,end:t.end+delta}))
 ];
 return {text:pieces.join(''),style:{...style,memoRuns:runs,memoTables},start:first,end:last};
}
// The sentence editor keeps tables noneditable. When typing right beside
// a table, insert a line boundary without touching the active IME text node.
function readLines(value,grids){
 let pos=0,result='';
 for(const grid of grids){
  const {wrap,start,end}=grid;
  result+=value.slice(pos,start);
  if(result&&!result.endsWith('\n')){
   wrap.before('\n');result+='\n';
  }
  grid.start=result.length;
  result+=value.slice(start,end);
  grid.end=result.length;
  wrap.dataset.start=grid.start;wrap.dataset.end=grid.end;
  if(end<value.length&&value[end]!=='\n'){
   wrap.after('\n');result+='\n';
  }
  pos=end;
 }
 return result+value.slice(pos);
}
// Reposition tables after a normal textarea edit. If a user explicitly removes
// the tabs or a row boundary, retain their text even if no grid still fits.
function rebase(style,after,start,oldEnd,delta){
 if(!style.memoTables?.length)return;
 const tables=[];
 for(const t of style.memoTables){
  let a=t.start,b=t.end;
  if(oldEnd<a||oldEnd===a&&(start!==a||after[a+delta-1]==='\n')){
   a+=delta;b+=delta;
  }else if(start<b||start===b&&after[b]!=='\n'){
   if(start<=a&&oldEnd>=b)continue;
   if(start<a)a=start;
   b=oldEnd>b?oldEnd+delta:b+delta;
  }
  if(tables.length&&tables.at(-1).end>=a)continue;
  const range={...t,start:a,end:b};
  if(global.CaptureStore.validTables([range],after))tables.push(range);
  else{
   // Raw edits can add a column or write into a covered slot. Expose
   // all of the text instead of hiding a newly entered value in a span.
   const simple={start:a,end:b};
   if(global.CaptureStore.validTables([simple],after))tables.push(simple);
  }
 }
 style.memoTables=tables;
}
// The range object is immutable. Look it up by the surviving DOM node
// rather than by table number, which changes when deleting a preceding grid.
const rendered=new WeakMap();
function rangeOf(wrap){
 return rendered.get(wrap);
}
function render(fragment,text,tables,paint){
 let cursor=0;
 for(const range of tables){
  const {start,end}=range;
  paint(fragment,cursor,start);
  const wrap=document.createElement('span'),table=document.createElement('table');
  wrap.className='cn-table-wrap';wrap.contentEditable='false';
  wrap.dataset.start=start;wrap.dataset.end=end;
  rendered.set(wrap,range);
  wrap.tabIndex=0;wrap.title='표 편집';
  table.setAttribute('aria-label','표 편집');
  const rows=text.slice(start,end).split('\n');
  const spans=global.CaptureGrid.map(range);
  let offset=start,cell;
  for(const row of rows){
   const tr=table.insertRow();
   row.split('\t').forEach((value,col)=>{
    const r=tr.rowIndex,span=spans.get(r+','+col);
    if(!span||span.row===r&&span.col===col){
     cell=tr.insertCell();
     cell.dataset.row=r;cell.dataset.col=col;
     if(span){cell.rowSpan=span.rows;cell.colSpan=span.cols;}
     paint(cell,offset,offset+value.length);
    }
    offset+=value.length;
    // Covered slots are empty but their separators still count towards
    // range offsets. Preserve the exact order even across an empty row.
    if(offset<end){
     let sep=cell.lastElementChild;
     if(!sep?.hidden){sep=document.createElement('span');sep.hidden=true;cell.append(sep);}
     sep.append(text[offset++]);
    }
   });
  }
  global.CaptureGrid.size(table,range,rows[0].split('\t').length);
  if(start||end<text.length)wrap.append(global.CaptureTableMove.grip());
  const scroll=document.createElement('span');
  scroll.className='cn-table-scroll';scroll.append(table);wrap.append(scroll);fragment.append(wrap);
  cursor=end;
 }
 paint(fragment,cursor,text.length);
}
global.CaptureTables=Object.freeze({at,open,readLines,rebase,render,rangeOf,copyRuns});
})(window);
