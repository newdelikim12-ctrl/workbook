/* Logical cells stay rectangular in the note. A span owns the text in its
   top-left cell. Covered slots remain empty, even after structural edits. */
(function(global){
'use strict';
const empty=()=>({value:''});
function each(span,visit){
 for(let r=span.row;r<span.row+span.rows;r++){
  for(let c=span.col;c<span.col+span.cols;c++)visit(r,c);
 }
}
function map(layout){
 const lookup=new Map();
 for(const span of layout.merges||[])each(span,(r,c)=>lookup.set(r+','+c,span));
 return lookup;
}
function checkCell(rows,r,c){
 if(!Number.isInteger(r)||!Number.isInteger(c)||!rows[r]?.[c])throw Error('표 안의 셀을 선택해 주세요.');
}

// Save lengths only. Separating the same text again after a reload does not
// require a second copy of the original note in the archive.
function unmerge(rows,span){
 const anchor=rows[span.row][span.col];
 if(!span.parts)return;
 const original=anchor.sources,values=[];
 let at=0;
 for(const length of span.parts){
  if(!length)continue;
  if(at&&anchor.value[at++]!==' ')return;
  const value=anchor.value.slice(at,at+length);
  if(value.length!==length)return;
  const source=original?.[values.length];
  const part={value};
  if(source?.value===value)values.push(source);
  else{
   if(anchor.end-anchor.start===anchor.value.length){
    part.start=anchor.start+at;part.end=part.start+length;
   }
   values.push(part);
  }
  at+=length;
 }
 // A changed anchor takes precedence over stale split points.
 if(at!==anchor.value.length)return;
 let i=0,j=0;
 each(span,(r,c)=>{rows[r][c]=span.parts[i++]?values[j++]:empty();});
}
function merge(rows,layout,r0,c0,r1,c1){
 checkCell(rows,r0,c0);checkCell(rows,r1,c1);
 if(r0===r1&&c0===c1)throw Error('합칠 셀을 두 칸 이상 선택해 주세요.');
 const rect={row:Math.min(r0,r1),col:Math.min(c0,c1),rows:Math.abs(r1-r0)+1,cols:Math.abs(c1-c0)+1};
 const lookup=map(layout),inside=new Set();
 each(rect,(r,c)=>{
  const s=lookup.get(r+','+c);
  if(!s)return;
  if(s.row<rect.row||s.col<rect.col||s.row+s.rows>rect.row+rect.rows||s.col+s.cols>rect.col+rect.cols){
   throw Error('이미 합친 셀은 전체를 선택해 주세요.');
  }
  inside.add(s);
 });
 for(const s of inside)unmerge(rows,s);
 const sources=[],parts=[];
 each(rect,(r,c)=>{
  const {value,start,end}=rows[r][c];
  parts.push(value.length);
  if(value)sources.push({value,start,end});
  rows[r][c]=empty();
 });
 // Keep source offsets only on the draft for copying individual font runs.
 const anchor=rows[rect.row][rect.col];
 anchor.value=sources.map(s=>s.value).join(' ');
 if(sources.length)anchor.sources=sources;
 if(parts.slice(1).some(Boolean))rect.parts=parts;
 layout.merges=(layout.merges||[]).filter(s=>!inside.has(s));
 layout.merges.push(rect);
}

// Inserting through a span adds empty slots. Removing through it keeps the
// joined text intact even when the deleted line held its original anchor.
function reshape(span,axis,index,add){
 if(span.parts){
  const parts=span.parts;
  const count=axis==='row'?span.cols:1;
  // Walk columns from the last row up so splices retain their indices.
  for(let i=axis==='row'?0:span.rows-1;i>=0;i--){
   const at=i*span.cols+(index-span[axis])*count;
   if(add)parts.splice(at,0,...Array(count).fill(0));
   else if(parts.splice(at,count).some(Boolean)){delete span.parts;break;}
  }
 }
 span[axis+'s']+=add?1:-1;
}
function resize(rows,layout,axis,index,add){
 const vertical=axis==='row',count=vertical?rows.length:rows[0].length;
 const limit=global.CaptureStore.tableLimits[axis+'s'];
 if(!limit||!Number.isInteger(index)||index<0||index>=count+Number(add))throw Error('행이나 열을 다시 선택해 주세요.');
 if(add&&count>=limit)throw Error('표는 최대 '+limit+(vertical?'행':'열')+'까지 만들 수 있어요.');
 if(!add&&count<=1)throw Error('행과 열을 한 개 이상 남겨 주세요.');
 const keep=[];
 for(const s of layout.merges||[]){
  const start=s[axis],length=s[axis+'s'];
  if(index<start||add&&index===start)s[axis]+=add?1:-1;
  else if(index<start+length){
   if(!add&&length===1)continue;
   if(!add&&index===start)rows[s.row+Number(vertical)][s.col+Number(!vertical)]=rows[s.row][s.col];
   reshape(s,axis,index,add);
   if(s.rows*s.cols===1)continue;
  }
  keep.push(s);
 }
 if(keep.length)layout.merges=keep;else delete layout.merges;
 const sizes=vertical?layout.heights:layout.widths;
 if(sizes)sizes.splice(index,add?0:1,...(add?[0]:[]));
 if(vertical){
  if(add)rows.splice(index,0,rows[0].map(empty));else rows.splice(index,1);
 }else for(const line of rows){
  if(add)line.splice(index,0,empty());else line.splice(index,1);
 }
}
function split(rows,layout,r,c,axis){
 checkCell(rows,r,c);
 const span=map(layout).get(r+','+c);
 if(span){
  unmerge(rows,span);
  layout.merges.splice(layout.merges.indexOf(span),1);
  if(!layout.merges.length)delete layout.merges;
  return;
 }
 // Introduce one grid line just after the cell. Carry every other cell
 // across that new line so the division affects only the chosen cell.
 const vertical=axis==='row',index=(vertical?r:c)+1;
 resize(rows,layout,axis,index,true);
 const sizes=vertical?layout.heights:layout.widths;
 if(sizes?.[index-1]){
  const px=sizes[index-1],min=vertical?32:48;
  sizes[index-1]=Math.max(min,Math.floor(px/2));
  sizes[index]=Math.max(min,Math.ceil(px/2));
 }
 const lookup=map(layout),count=vertical?rows[0].length:rows.length;
 for(let i=0;i<count;i++){
  if(i===(vertical?c:r))continue;
  const row=vertical?r:i,col=vertical?i:c;
  let s=lookup.get(row+','+col);
  if(!s){
   s={row,col,rows:1,cols:1};
   (layout.merges??=[]).push(s);
  }
  if(s[axis]+s[axis+'s']===index)reshape(s,axis,index,true);
 }
}

function size(table,layout,width,editor=false){
 const group=document.createElement('colgroup');
 let fixed=0,auto=0;
 for(let c=0;c<width;c++){
  const column=document.createElement('col'),px=layout.widths?.[c];
  if(px){column.style.width=px+'px';fixed+=px;}else auto++;
  group.append(column);
 }
 table.querySelector('colgroup')?.remove();
 table.prepend(group);
 const base=editor?(width===3?88:108):78;
 table.style.minWidth=fixed+auto*base+'px';
 table.style.width=auto?'100%':fixed+'px';
 table.style.marginInline='auto';
 for(const tr of table.rows){
  const height=layout.heights?.[tr.rowIndex]||(editor?46:0);
  tr.style.height=height?height+'px':'';
  for(const cell of tr.cells){
   cell.style.textAlign=layout.align||'center';
   cell.style.verticalAlign='middle';
   if(editor){
    const field=cell.querySelector('.cn-cell');
    if(field)field.style.textAlign='inherit';
   }
  }
 }
}

global.CaptureGrid=Object.freeze({map,merge,split,resize,size});
})(window);
