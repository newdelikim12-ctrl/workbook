(function(global){
  'use strict';

  const DB_NAME='workbook-captures', DB_VERSION=2;
  const STORE_NAMES=['groups','items','files'];
  const KINDS=new Set(['image','pdf','note']);
  const ROTATIONS=new Set([0,90,180,270]);
  const sentenceSizes=Object.freeze({min:40,max:200,step:5,normal:100,initial:40});
  const memoSizes=Object.freeze({...sentenceSizes,initial:100});
  const tableLimits=Object.freeze({rows:100,cols:12});
  function validTextSize(size){
    const {min,max,step}=sentenceSizes;
    return Number.isInteger(size)&&size>=min&&size<=max&&(size-min)%step===0;
  }
  // Memo styling belongs to the caption, or to the text of a standalone
  // memo. Old entries should keep their original size and normal weight.
  function memoStyle(item){
    const {memoSize=memoSizes.initial,memoBold=false,memoRuns=[],memoTables=[]}=item||{};
    return {memoSize,memoBold,memoRuns,memoTables};
  }
  // Use the same UTF-16 offsets as textarea.selectionStart and DOM ranges.
  // Keep formatting separate from the plain text used by search and backups.
  function memoText(item){
    return item.kind==='note'&&!item.sentence?item.text:item.caption;
  }
  // Even a completely empty grid has structure. A caption's table does
  // not make an otherwise empty sentence valid.
  function hasBody(item){
    return item.text.trim()||(item.sentence?item.sentenceTables:item.memoTables)?.length;
  }
  function validRuns(runs,content){
    if(!Array.isArray(runs))return false;
    let previous=0;
    for(const run of runs){
      if(!run||typeof run!=='object'||Object.keys(run).length!==4)return false;
      const {start,end,size,bold}=run;
      if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<previous||end<=start
        ||!validTextSize(size)||typeof bold!=='boolean')return false;
      if(content!==undefined&&(end>content.length||splitsPair(content,start)||splitsPair(content,end)))return false;
      previous=end;
    }
    return true;
  }
  function splitsPair(value,index){
    return /[\uD800-\uDBFF]/.test(value.charAt(index-1))&&/[\uDC00-\uDFFF]/.test(value.charAt(index));
  }
  // Keep the original rectangular TSV. Merged cells occupy an empty set
  // of covered slots, with all visible text at the top-left anchor.
  const tableKeys=new Set(['start','end','widths','heights','align','merges']);
  const mergeKeys=new Set(['row','col','rows','cols','parts']);
  function validLayout(range,lines){
    const height=lines?.length??tableLimits.rows,width=lines?.[0].length??tableLimits.cols;
    function dimensions(values,count,min,max){
      return values===undefined||(Array.isArray(values)&&(lines?values.length===count:values.length<=count)
        &&values.every(v=>Number.isInteger(v)&&(v===0||v>=min&&v<=max)));
    }
    if(!dimensions(range.widths,width,48,480)||!dimensions(range.heights,height,32,320))return false;
    if(range.align!==undefined&&!['left','center','right'].includes(range.align))return false;
    if(range.merges===undefined)return true;
    if(!Array.isArray(range.merges)||range.merges.length>height*width/2)return false;
    const occupied=new Set();
    for(const merge of range.merges){
      if(!merge||typeof merge!=='object'||Object.keys(merge).some(k=>!mergeKeys.has(k)))return false;
      const {row,col,rows,cols,parts}=merge;
      if(![row,col,rows,cols].every(Number.isSafeInteger)||row<0||col<0||rows<1||cols<1
         ||rows*cols<2||row+rows>height||col+cols>width)return false;
      if(parts!==undefined&&(!Array.isArray(parts)||parts.length!==rows*cols
        ||!parts.every(n=>Number.isSafeInteger(n)&&n>=0)))return false;
      for(let r=row;r<row+rows;r++)for(let c=col;c<col+cols;c++){
        const index=r*width+c;
        if(occupied.has(index)||lines&&(r!==row||c!==col)&&lines[r][c])return false;
        occupied.add(index);
      }
    }
    return true;
  }
  function validTables(tables,content){
    if(!Array.isArray(tables)||(content!==undefined&&typeof content!=='string'))return false;
    let previous=-1;
    for(const range of tables){
      if(!range||typeof range!=='object'||Array.isArray(range)||Object.keys(range).some(k=>!tableKeys.has(k)))return false;
      const {start,end}=range;
      if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<=previous||end<=start)return false;
      let lines;
      if(content!==undefined){
        if(end>content.length||(start&&content[start-1]!=='\n')||(end<content.length&&content[end]!=='\n'))return false;
        const block=content.slice(start,end);
        if(block.includes('\r'))return false;
        const rows=block.split('\n',tableLimits.rows+1);
        if(rows.length>tableLimits.rows)return false;
        lines=rows.map(row=>row.split('\t',tableLimits.cols+1));
        if(lines[0].length>tableLimits.cols||lines.some(line=>line.length!==lines[0].length))return false;
      }
      if(!validLayout(range,lines))return false;
      previous=end;
    }
    return true;
  }
  function memoFields(value,content){
    if(!value||typeof value!=='object'||Array.isArray(value))throw error('메모 서식을 확인해 주세요.');
    const {memoSize,memoBold,memoRuns,memoTables}=memoStyle(value);
    if(!validRuns(memoRuns,content))throw error('선택한 글자 범위를 확인해 주세요.');
    if(!validTables(memoTables,content))throw error('메모의 표 범위와 행·열을 확인해 주세요.');
    if(!validTextSize(memoSize)||typeof memoBold!=='boolean')throw error('메모 글자 크기와 굵기를 확인해 주세요.');
    return {...(memoSize!==memoSizes.initial?{memoSize}:{}),...(memoBold?{memoBold}:{}),
      ...(memoRuns.length?{memoRuns}:{}),...(memoTables.length?{memoTables}:{})};
  }
  // Titles have their own formatting, independent of the caption on the same card.
  // Keep the indentation of a list item while trimming ordinary title whitespace.
  function cleanTitle(raw){
    const marker=global.CapturePresets?.markerInfo(raw);
    return marker&&/^ {1,4}$/.test(marker.indent)?raw.trimEnd():raw.trim();
  }
  function titleFields(style,rawTitle){
    if(style===undefined)return {};
    const fields=memoFields(style,rawTitle);
    if(fields.memoTables||Object.keys(style).some(key=>!['memoSize','memoBold','memoRuns','memoTables'].includes(key)))
      throw error('제목 서식을 확인해 주세요.');
    const title=cleanTitle(rawTitle);
    if(!title)return {};
    if(fields.memoRuns&&title!==rawTitle){
      // The title is stored trimmed. Move selection offsets by the same amount.
      const offset=rawTitle.startsWith(title)?0:rawTitle.length-rawTitle.trimStart().length;
      fields.memoRuns=fields.memoRuns.map(run=>({...run,start:Math.max(0,run.start-offset),
        end:Math.min(title.length,run.end-offset)})).filter(run=>run.start<run.end);
      if(!fields.memoRuns.length)delete fields.memoRuns;
    }
    return Object.keys(fields).length?{titleStyle:fields}:{};
  }
  let opening=null;

  function id(prefix){
    return prefix+'_'+(global.crypto&&typeof global.crypto.randomUUID==='function'
      ?global.crypto.randomUUID():Date.now().toString(36)+'_'+Math.random().toString(36).slice(2));
  }
  function error(message){ return new Error(message); }
  function name(value){
    if(typeof value!=='string'||!value.trim()) throw error('이름을 입력해 주세요.');
    return value.trim();
  }
  function text(value,label){
    if(typeof value!=='string') throw error((label||'내용')+' 형식이 올바르지 않아요.');
    return value;
  }
  function projectDocument(value,assetIds){
    const bad=()=>{throw error('사진 편집 프로젝트가 올바르지 않아요. 기존 자료는 유지됩니다.');};
    const record=v=>v&&typeof v==='object'&&!Array.isArray(v);
    const keys=(v,allowed)=>record(v)&&Object.keys(v).every(key=>allowed.includes(key));
    const dense=(v,check)=>Array.from({length:v.length},(_value,index)=>index).every(index=>Object.prototype.hasOwnProperty.call(v,index)&&check(v[index]));
    const finite=(v,limit=10000000)=>typeof v==='number'&&Number.isFinite(v)&&Math.abs(v)<=limit;
    const positive=(v,limit=10000000)=>finite(v,limit)&&v>0;
    const identifier=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,80}$/.test(v);
    const dimensions=(width,height,limit)=>Number.isInteger(width)&&Number.isInteger(height)&&width>=1&&height>=1&&width<=8192&&height<=8192&&width*height<=limit;
    const color=v=>typeof v==='string'&&v.length>0&&v.length<=128&&!/\b(?:var|url)\s*\(/iu.test(v)&&global.CSS&&global.CSS.supports('color',v);
    const rect=v=>keys(v,['x','y','width','height'])&&finite(v.x)&&finite(v.y)&&positive(v.width)&&positive(v.height);
    if(!keys(value,['version','width','height','objects'])||value.version!==1||!dimensions(value.width,value.height,16000000)||!Array.isArray(value.objects)||value.objects.length>500||!dense(value.objects,record))bad();
    const used=new Set(),objectIds=new Set(),assetDimensions=new Map();let images=0,pixels=0;
    const objects=value.objects.map((object,index)=>{
      if(!keys(object,['id','kind','matrix','clip','data','label'])||!identifier(object.id)||objectIds.has(object.id)
        ||!['image','mask','line','stroke','text'].includes(object.kind)||!Array.isArray(object.matrix)||object.matrix.length!==6
        ||!dense(object.matrix,v=>finite(v))||Math.abs(object.matrix[0]*object.matrix[3]-object.matrix[1]*object.matrix[2])<1e-12
        ||!rect(object.clip)||(object.label!==undefined&&(typeof object.label!=='string'||object.label.length>80)))bad();
      objectIds.add(object.id);const data=object.data;let normalized;
      if(object.kind==='image'){
        const legacy=data&&data.legacy===true;
        if(!keys(data,['assetId','width','height','eraseAssetId','legacy'])||!identifier(data.assetId)
          ||(data.legacy!==undefined&&data.legacy!==true)||!dimensions(data.width,data.height,legacy?16000000:2000000)
          ||(++images)>20||(legacy&&(index!==0||object.label!=='이전 주석'))
          ||(data.eraseAssetId!==undefined&&(!legacy||!identifier(data.eraseAssetId)||data.eraseAssetId===data.assetId)))bad();
        if(!legacy){pixels+=data.width*data.height;if(pixels>8000000)bad();}
        for(const assetId of [data.assetId,data.eraseAssetId].filter(v=>v!==undefined)){
          if(!assetIds.has(assetId))bad();
          const previous=assetDimensions.get(assetId);
          if(previous&&(previous[0]!==data.width||previous[1]!==data.height))bad();
          assetDimensions.set(assetId,[data.width,data.height]);used.add(assetId);
        }
        normalized={assetId:data.assetId,width:data.width,height:data.height,...(data.eraseAssetId!==undefined?{eraseAssetId:data.eraseAssetId}:{}),...(legacy?{legacy:true}:{})};
      }else if(object.kind==='mask'){
        if(!keys(data,['x','y','width','height','color'])||!rect({x:data.x,y:data.y,width:data.width,height:data.height})||typeof data.color!=='string'||!/^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(data.color))bad();
        normalized={x:data.x,y:data.y,width:data.width,height:data.height,color:data.color};
      }else if(object.kind==='text'){
        if(!keys(data,['x','y','text','color','size'])||!finite(data.x)||!finite(data.y)||typeof data.text!=='string'||data.text.length<1||data.text.length>2000||!color(data.color)||!positive(data.size,16384)||data.size<1)bad();
        normalized={x:data.x,y:data.y,text:data.text,color:data.color,size:data.size};
      }else{
        if(!keys(data,['points','color','width'])||!Array.isArray(data.points)||data.points.length<2||data.points.length>8192||data.points.length%2||!dense(data.points,v=>finite(v))||!color(data.color)||!positive(data.width,8192)||data.width<.5)bad();
        normalized={points:data.points.slice(),color:data.color,width:data.width};
      }
      return {id:object.id,kind:object.kind,matrix:object.matrix.slice(),clip:{x:object.clip.x,y:object.clip.y,width:object.clip.width,height:object.clip.height},data:normalized,...(object.label!==undefined?{label:object.label}:{})};
    });
    if(used.size!==assetIds.size)bad();
    return {version:1,width:value.width,height:value.height,objects};
  }
  function projectAssets(value,fileKey){
    if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(key=>!['document',fileKey==='blob'?'baseBlob':'baseFileId','assets'].includes(key))||!Array.isArray(value.assets)||value.assets.length>21)throw error('사진 편집 프로젝트가 올바르지 않아요.');
    const ids=new Set();
    const assets=Array.from(value.assets).map(asset=>{
      if(!asset||typeof asset!=='object'||Array.isArray(asset)||Object.keys(asset).some(key=>!['id',fileKey].includes(key))||typeof asset.id!=='string'||!/^[A-Za-z0-9_-]{1,80}$/.test(asset.id)||ids.has(asset.id))throw error('사진 편집 이미지 목록이 올바르지 않아요.');
      ids.add(asset.id);return {id:asset.id,[fileKey]:asset[fileKey]};
    });
    return {document:projectDocument(value.document,ids),assets};
  }
  function editFileIds(item){
    return new Set([item.editedFileId,item.cleanFileId,item.editProject&&item.editProject.baseFileId,
      ...(item.editProject&&Array.isArray(item.editProject.assets)?item.editProject.assets.map(asset=>asset.fileId):[])].filter(fileId=>fileId&&fileId!==item.fileId));
  }
  function request(req){
    return new Promise((resolve,reject)=>{
      req.onsuccess=()=>resolve(req.result);
      req.onerror=()=>reject(req.error||error('자료를 읽거나 저장하지 못했어요.'));
    });
  }
  function defaultGroup(){
    const now=Date.now();
    return {id:'inbox',name:'내 캡처',createdAt:now,updatedAt:now};
  }
  function openDB(){
    if(opening) return opening;
    if(!global.indexedDB) return Promise.reject(error('이 브라우저에서는 캡처 저장소를 사용할 수 없어요.'));
    opening=new Promise((resolve,reject)=>{
      const req=global.indexedDB.open(DB_NAME,DB_VERSION);
      req.onupgradeneeded=()=>{
        const db=req.result;
        if(!db.objectStoreNames.contains('groups')){
          db.createObjectStore('groups',{keyPath:'id'}).add(defaultGroup());
        }
        if(!db.objectStoreNames.contains('items')){
          const items=db.createObjectStore('items',{keyPath:'id'});
          items.createIndex('groupId','groupId',{unique:false});
        }
        if(!db.objectStoreNames.contains('files')) db.createObjectStore('files',{keyPath:'id'});
      };
      req.onsuccess=()=>{
        const db=req.result;
        db.onversionchange=()=>{ db.close(); opening=null; };
        db.onclose=()=>{ opening=null; };
        resolve(db);
      };
      req.onerror=()=>{
        if(req.error&&req.error.name==='VersionError'){
          const failure=error('저장소가 새 버전으로 업데이트되었어요. 앱을 새로고침한 뒤 다시 시도해 주세요.');failure.name='VersionError';reject(failure);
        }else reject(req.error||error('캡처 저장소를 열지 못했어요.'));
      };
      req.onblocked=()=>reject(error('다른 창의 캡처 페이지를 닫은 뒤 다시 시도해 주세요.'));
    }).catch(reason=>{ opening=null; throw reason; });
    return opening;
  }
  async function transaction(names,mode,operation){
    const db=await openDB();
    return new Promise((resolve,reject)=>{
      let tx;
      try{ tx=db.transaction(names,mode); }catch(reason){ reject(reason); return; }
      const stores={};
      names.forEach(n=>{ stores[n]=tx.objectStore(n); });
      let result,reason;
      tx.oncomplete=()=>resolve(result);
      tx.onabort=()=>reject(reason||tx.error||error('자료를 저장하지 못했어요. 기존 자료는 유지돼요.'));
      // Request failures abort the whole transaction; never report a partial save.
      Promise.resolve().then(()=>operation(stores)).then(value=>{ result=value; },failure=>{
        reason=failure;
        try{ tx.abort(); }catch(_){ reject(failure); }
      });
    });
  }
  // Some WebKit sessions reject Blob records, and can stall if more writes
  // follow one in the same transaction. Probe a single tiny file once before
  // storing any user data, leaving no probe record even on failure.
  let fileFormat;
  async function needsByteStorage(){
    try{
      await transaction(['files'],'readwrite',async stores=>{
        const key=id('probe');
        await request(stores.files.add({id:key,blob:new Blob(['.'])}));
        stores.files.delete(key);
      });
      return false;
    }catch(reason){
      if(reason?.name==='UnknownError'&&/preparing Blob\/File data/i.test(reason.message))return true;
      fileFormat=null;
      throw reason;
    }
  }
  async function writeFiles(blobs,operation){
    // Convert before opening the transaction so it cannot close while awaiting bytes.
    const files=new Map();
    if(blobs.some(Boolean)&&await (fileFormat??=needsByteStorage())){
      for(const blob of new Set(blobs))if(blob)files.set(blob,{type:blob.type,bytes:await blob.arrayBuffer()});
    }
    return transaction(STORE_NAMES,'readwrite',stores=>
      operation(stores,(id,blob)=>stores.files.add({id,...(files.get(blob)||{blob})})));
  }
  function fileBlob(record){
    if(record?.blob instanceof Blob)return record.blob;
    if(record?.bytes instanceof ArrayBuffer)return new Blob([record.bytes],{type:record.type});
    throw error('원본 파일을 찾을 수 없어요. 백업 파일이 있다면 복원해 주세요.');
  }
  function sortGroups(groups){
    // Original lists and newly created lists without a rank retain creation order.
    return groups.sort((a,b)=>(a.order??Infinity)-(b.order??Infinity)||a.createdAt-b.createdAt||a.id.localeCompare(b.id));
  }
  function sortItems(items){
    return items.sort((a,b)=>a.groupId.localeCompare(b.groupId)||a.order-b.order||a.createdAt-b.createdAt||a.id.localeCompare(b.id));
  }
  async function requireGroup(stores,groupId){
    const group=await request(stores.groups.get(groupId));
    if(!group) throw error('분류가 변경되었어요. 다시 선택해 주세요.');
    return group;
  }
  async function requireItem(stores,itemId){
    const item=await request(stores.items.get(itemId));
    if(!item) throw error('자료가 삭제되었거나 변경되었어요. 다시 확인해 주세요.');
    return item;
  }
  async function groupItems(stores,groupId){
    return sortItems(await request(stores.items.index('groupId').getAll(groupId)));
  }
  function writeOrder(stores,items,now,newIds=null){
    return items.map((item,index)=>{
      const updated=item.order===index?item:{...item,order:index,updatedAt:now};
      if(newIds&&newIds.has(item.id)) stores.items.add(updated);
      else if(updated!==item) stores.items.put(updated);
      return updated;
    });
  }
  function insertionIndex(items,afterId){
    if(afterId===null||afterId===undefined) return items.length;
    const index=items.findIndex(item=>item.id===afterId);
    if(index<0) throw error('삽입할 위치가 변경되었어요. 다시 선택해 주세요.');
    return index+1;
  }
  function touchGroup(stores,group,now){ stores.groups.put({...group,updatedAt:now}); }

  async function ready(){
    return transaction(['groups','items'],'readwrite',async stores=>{
      const [groups,items]=await Promise.all([request(stores.groups.getAll()),request(stores.items.getAll())]);
      if(!groups.length){ const group=defaultGroup(); stores.groups.add(group); groups.push(group); }
      return {groups:sortGroups(groups),items:sortItems(items)};
    });
  }
  async function listGroups(){
    return transaction(['groups'],'readonly',async stores=>sortGroups(await request(stores.groups.getAll())));
  }
  async function listItems(groupId=null){
    return transaction(['items'],'readonly',async stores=>sortItems(await request(groupId===null
      ?stores.items.getAll():stores.items.index('groupId').getAll(groupId))));
  }
  async function getFile(fileId){
    return transaction(['files'],'readonly',async stores=>{
      return fileBlob(await request(stores.files.get(fileId)));
    });
  }
  async function getImageProject(itemId,options){
    const expectedFileId=options&&options.expectedFileId;
    if(options!==undefined&&(typeof expectedFileId!=='string'||!expectedFileId))throw error('편집할 이미지가 변경되었어요. 다시 열어 주세요.');
    return transaction(['items','files'],'readonly',async stores=>{
      const item=await requireItem(stores,itemId);
      if(item.kind!=='image')throw error('이미지 자료만 편집할 수 있어요.');
      if(expectedFileId&&(item.editedFileId||item.fileId)!==expectedFileId)throw error('다른 창에서 이미지가 변경되었어요. 다시 열어 주세요.');
      if(item.editProject===undefined)return null;
      if(!item.editedFileId)throw error('저장된 사진 편집 프로젝트가 올바르지 않아요.');
      const project=projectAssets(item.editProject,'fileId'),cache=new Map();
      const read=fileId=>{
        if(typeof fileId!=='string'||!fileId)throw error('사진 편집 이미지가 올바르지 않아요.');
        if(!cache.has(fileId))cache.set(fileId,request(stores.files.get(fileId)).then(file=>{
          const blob=fileBlob(file);
          if(!blob.size||blob.type!=='image/png')throw error('사진 편집 이미지를 읽지 못했어요.');
          return blob;
        }));
        return cache.get(fileId);
      };
      const [baseBlob,assets]=await Promise.all([read(item.editProject.baseFileId),Promise.all(project.assets.map(async asset=>({id:asset.id,blob:await read(asset.fileId)})))]);
      return {document:project.document,baseBlob,assets};
    });
  }
  async function createGroup(value){
    const label=name(value),now=Date.now();
    const group={id:id('group'),name:label,createdAt:now,updatedAt:now};
    return transaction(['groups'],'readwrite',stores=>{ stores.groups.add(group); return group; });
  }
  function writeGroupOrder(store,groups){
    groups.forEach((group,order)=>{
      if(group.order!==order)store.put({...group,order});
    });
  }
  async function reorderGroups(ids,expectedIds){
    return transaction(['groups'],'readwrite',async stores=>{
      const current=sortGroups(await request(stores.groups.getAll()));
      const byId=new Map(current.map(group=>[group.id,group]));
      if(!Array.isArray(ids)||ids.length!==current.length||new Set(ids).size!==ids.length||ids.some(id=>!byId.has(id)))
        throw error('목록이 변경됐어요. 창을 닫고 목록을 다시 확인해 주세요.');
      if(expectedIds&&(current.length!==expectedIds.length||current.some((g,i)=>g.id!==expectedIds[i])))
        throw error('다른 창에서 순서를 바꿨어요. 창을 닫고 목록을 다시 확인해 주세요.');
      writeGroupOrder(stores.groups,ids.map(id=>byId.get(id)));
    });
  }
  async function renameGroup(groupId,value){
    const label=name(value);
    return transaction(['groups'],'readwrite',async stores=>{
      const group=await requireGroup(stores,groupId),updated={...group,name:label,updatedAt:Date.now()};
      stores.groups.put(updated); return updated;
    });
  }
  function deletionConflict(){
    const conflict=error('다른 창에서 목록이나 자료가 변경되었어요. 확인창을 닫고 변경된 내용을 확인한 뒤 다시 삭제해 주세요.');
    conflict.name='CaptureDeleteConflict';
    return conflict;
  }
  function sameCaptureRecord(record,expected){
    return JSON.stringify(record)===JSON.stringify(expected);
  }
  async function deleteGroup(groupId,{expected}={}){
    return transaction(STORE_NAMES,'readwrite',async stores=>{
      const groups=await request(stores.groups.getAll());
      const group=groups.find(group=>group.id===groupId);
      if(expected!==undefined&&(!group||!expected||!sameCaptureRecord(group,expected.group)||!Array.isArray(expected.items))) throw deletionConflict();
      if(!group) return false;
      if(groups.length<=1) throw error('마지막 분류는 삭제할 수 없어요. 새 분류를 만든 뒤 옮겨 주세요.');
      const items=await groupItems(stores,groupId);
      if(expected!==undefined&&(items.length!==expected.items.length||items.some((item,index)=>!sameCaptureRecord(item,expected.items[index])))) throw deletionConflict();
      items.forEach(item=>{
        stores.items.delete(item.id);
        if(item.fileId) stores.files.delete(item.fileId);
        editFileIds(item).forEach(fileId=>stores.files.delete(fileId));
      });
      stores.groups.delete(groupId);
      return true;
    });
  }
  // Older records used the filename or a generated label as their title.
  // Keep that fallback for downloads and screen readers, not as card content.
  function fallbackTitle(item){
    return item.sentence?'내 문장':item.kind==='note'?'메모':item.fileName||'학습 자료';
  }
  function itemTitle(item){
    return item.titleSet||item.title!==fallbackTitle(item)?item.title:'';
  }
  function fileInput(value,index){
    const blob=value instanceof Blob?value:value&&value.blob;
    if(!(blob instanceof Blob)||!blob.size) throw error('비어 있거나 읽을 수 없는 파일이 있어요.');
    let fileName=typeof value.name==='string'?value.name:(value&&typeof value.fileName==='string'?value.fileName:'');
    let mime=(blob.type||value.type||'').toLowerCase().split(';')[0].trim();
    const extension=fileName.toLowerCase().split('.').pop();
    const imageTypes={jpg:'image/jpeg',jpeg:'image/jpeg',png:'image/png',webp:'image/webp',gif:'image/gif',bmp:'image/bmp',avif:'image/avif',heic:'image/heic',heif:'image/heif',svg:'image/svg+xml'};
    if(!mime||mime==='application/octet-stream') mime=extension==='pdf'?'application/pdf':imageTypes[extension]||'';
    const kind=mime==='application/pdf'?'pdf':mime.startsWith('image/')?'image':null;
    if(!kind) throw error('이미지 또는 PDF 파일을 선택해 주세요.');
    if(!fileName) fileName=(kind==='pdf'?'PDF 자료':'캡처 이미지')+' '+(index+1)+(kind==='pdf'?'.pdf':'');
    // Older sentence cards paired a generated PNG with the original text.
    if(!(value instanceof Blob)&&value.sentence!==undefined){
      if(mime!=='image/png')throw error('문장과 이미지를 다시 확인해 주세요.');
      const {text:sentence,sentenceSize}=sentenceFields(value.sentence,value.sentenceSize);
      return {blob,fileName,mime,kind,sentence,sentenceSize,title:value.title?name(value.title):'',caption:text(value.caption||'','메모')};
    }
    return {blob,fileName,mime,kind};
  }
  async function addFiles(groupId,files,afterId=null){
    const inputs=Array.from(files||[]).map(fileInput);
    if(!inputs.length) throw error('추가할 파일을 선택해 주세요.');
    return writeFiles(inputs.map(input=>input.blob),async (stores,addFile)=>{
      const group=await requireGroup(stores,groupId),items=await groupItems(stores,groupId),now=Date.now();
      const index=insertionIndex(items,afterId);
      const added=inputs.map(file=>({
        id:id('item'),groupId,kind:file.kind,order:0,title:file.title||fallbackTitle(file),caption:file.caption||'',text:file.sentence||'',
        ...(file.title?{titleSet:true}:{}),
        ...(file.sentence?{sentence:true,sentenceSize:file.sentenceSize}:{}),
        fileId:id('file'),mime:file.mime,fileName:file.fileName,size:file.blob.size,rotation:0,createdAt:now,updatedAt:now
      }));
      added.forEach((item,i)=>addFile(item.fileId,inputs[i].blob));
      items.splice(index,0,...added);
      const ids=new Set(added.map(item=>item.id)),ordered=writeOrder(stores,items,now,ids);
      touchGroup(stores,group,now);
      return ordered.filter(item=>ids.has(item.id));
    });
  }
  const noFile={fileId:null,mime:'',fileName:'',size:0,rotation:0};
  function addTextItem(groupId,fields,afterId){
    return transaction(['groups','items'],'readwrite',async stores=>{
      const group=await requireGroup(stores,groupId),items=await groupItems(stores,groupId),now=Date.now();
      const index=insertionIndex(items,afterId),item={
        id:id('item'),groupId,kind:'note',order:0,...fields,...noFile,createdAt:now,updatedAt:now
      };
      items.splice(index,0,item);
      const ordered=writeOrder(stores,items,now,new Set([item.id]));
      touchGroup(stores,group,now);
      return ordered.find(entry=>entry.id===item.id);
    });
  }
  async function addNote(groupId,value,afterId=null,style={}){
    const content=text(value,'제목');
    const fields={title:'메모',caption:'',text:content,...memoFields(style,content)};
    if(!hasBody(fields)) throw error('제목을 입력해 주세요.');
    return addTextItem(groupId,fields,afterId);
  }
  function sentenceFields(value,sentenceSize=sentenceSizes.initial,sentenceBold=false,sentenceRuns=[],sentenceTables=[]){
    const content=text(value,'문장');
    if(!validTextSize(sentenceSize)) throw error('문장 글자 크기를 확인해 주세요.');
    if(typeof sentenceBold!=='boolean'||!validRuns(sentenceRuns,content))throw error('문장의 글자 서식을 확인해 주세요.');
    if(!validTables(sentenceTables,content))throw error('문장의 표 범위와 행·열을 확인해 주세요.');
    const fields={text:content,sentence:true,sentenceSize,...(sentenceBold?{sentenceBold}:{}),
      ...(sentenceRuns.length?{sentenceRuns}:{}),...(sentenceTables.length?{sentenceTables}:{})};
    if(!hasBody(fields)) throw error('문장을 입력해 주세요.');
    return fields;
  }
  async function addSentence(groupId,value={},afterId=null){
    const {text:content,sentenceSize,title='',caption=''}=value;
    const fields=sentenceFields(content,sentenceSize,value.sentenceBold,value.sentenceRuns,value.sentenceTables);
    const label=cleanTitle(text(title,'제목'));
    return addTextItem(groupId,{
      title:label||fallbackTitle(fields),caption:text(caption,'메모'),...fields,...memoFields(value,caption),...titleFields(value.titleStyle,title),...(label?{titleSet:true}:{})
    },afterId);
  }
  async function updateSentence(itemId,patch,options){
    const expected={...options?.expected};
    const previousSize=expected.sentenceSize??sentenceSizes.normal;
    const {text:content,sentenceSize=previousSize}=patch||{};
    const {sentenceBold=expected.sentenceBold,sentenceRuns=content===expected.text?expected.sentenceRuns:[],
      sentenceTables=content===expected.text?expected.sentenceTables:[]}=patch||{};
    const fields=sentenceFields(content,sentenceSize,sentenceBold,sentenceRuns,sentenceTables);
    const sameStyle=(a,b)=>!!a.sentenceBold===!!b.sentenceBold&&['sentenceRuns','sentenceTables'].every(key=>
      JSON.stringify(a[key]||[])===JSON.stringify(b[key]||[]));
    return transaction(expected.fileId?STORE_NAMES:['groups','items'],'readwrite',async stores=>{
      const item=await request(stores.items.get(itemId));
      // Keep independent title, caption and order changes, but never overwrite
      // another text edit, a replaced photo, or an existing ink project.
      if(!item||item.sentence!==true||item.editedFileId||item.cleanFileId||item.editProject
        ||expected.editedFileId||expected.cleanFileId||expected.editProject
        ||['id','groupId','kind','fileId','sentence','text'].some(key=>item[key]!==expected[key])
        ||(item.sentenceSize??sentenceSizes.normal)!==previousSize||!sameStyle(item,expected)){
        const conflict=error('다른 창에서 문장이 변경되었어요. 입력을 복사한 뒤 다시 확인해 주세요.');
        conflict.name='CaptureSentenceConflict';
        throw conflict;
      }
      if(item.text===fields.text&&previousSize===fields.sentenceSize&&sameStyle(item,fields))return item;
      const group=await requireGroup(stores,item.groupId),now=Date.now();
      const updated={...item,kind:'note',...noFile,...fields,updatedAt:now};
      if(!fields.sentenceBold)delete updated.sentenceBold;
      if(!fields.sentenceRuns)delete updated.sentenceRuns;
      if(!fields.sentenceTables)delete updated.sentenceTables;
      // The first edit retires the old generated PNG in this same transaction.
      if(item.fileId)stores.files.delete(item.fileId);
      stores.items.put(updated);touchGroup(stores,group,now);
      return updated;
    });
  }
  async function updateItem(itemId,patch,options){
    if(!patch||typeof patch!=='object'||Array.isArray(patch)) throw error('수정 내용이 올바르지 않아요.');
    const allowed=new Set(['title','titleStyle','caption','text','rotation','memoSize','memoBold','memoRuns','memoTables']);
    function validField(key,value){
      if(key==='rotation')return ROTATIONS.has(value);
      if(key==='titleStyle')return !!value&&typeof value==='object'&&!Array.isArray(value);
      if(key==='memoRuns')return validRuns(value);
      if(key==='memoTables')return validTables(value);
      if(key==='memoSize')return validTextSize(value);
      if(key==='memoBold')return typeof value==='boolean';
      return typeof value==='string';
    }
    const values={};
    for(const [key,value] of Object.entries(patch)){
      if(!allowed.has(key))throw error('수정할 수 없는 항목이 있어요.');
      if(!validField(key,value))throw error('수정 내용이 올바르지 않아요.');
      values[key]=key==='title'?cleanTitle(value):value;
    }
    if('titleStyle' in values&&!('title' in values))throw error('제목을 확인해 주세요.');
    const expected={};
    if(options!==undefined){
      if(!options||!options.expected||typeof options.expected!=='object'||Array.isArray(options.expected)) throw error('수정 전 내용이 올바르지 않아요.');
      const defaults=memoStyle();
      for(const [key,raw] of Object.entries(options.expected)){
        const value=raw===undefined?defaults[key]:raw;
        if(!Object.prototype.hasOwnProperty.call(values,key)||!validField(key,value))throw error('수정 전 내용이 올바르지 않아요.');
        expected[key]=value;
      }
    }
    return transaction(['groups','items'],'readwrite',async stores=>{
      const item=await requireItem(stores,itemId),group=await requireGroup(stores,item.groupId),now=Date.now();
      const current={titleStyle:{},...item,...memoStyle(item)};
      if(Object.keys(expected).some(key=>key==='memoRuns'||key==='memoTables'||key==='titleStyle'
        ?JSON.stringify(current[key])!==JSON.stringify(expected[key]):current[key]!==expected[key])) throw error('다른 창에서 내용이 변경되었어요. 입력을 복사한 뒤 다시 확인해 주세요.');
      // Preserve missing style fields on records that still use the defaults.
      for(const [key,value] of Object.entries(memoStyle()))if(item[key]===undefined&&values[key]===value)delete values[key];
      if(item.sentence&&'text' in values)throw error('문장 수정 메뉴에서 내용을 변경해 주세요.');
      if(item.sentence&&item.kind==='note'&&values.rotation)throw error('문장은 회전할 수 없어요.');
      const updated={...item,...values,updatedAt:now};
      if(memoText(item)!==memoText(updated)){
        if(!('memoRuns' in values))delete updated.memoRuns;
        if(!('memoTables' in values))delete updated.memoTables;
      }
      if(updated.memoRuns){
        if(!validRuns(updated.memoRuns,memoText(updated)))throw error('선택한 글자 범위를 확인해 주세요.');
        if(!updated.memoRuns.length)delete updated.memoRuns;
      }
      if(updated.memoTables){
        if(!validTables(updated.memoTables,memoText(updated)))throw error('메모의 표 범위와 행·열을 확인해 주세요.');
        if(!updated.memoTables.length)delete updated.memoTables;
      }
      if('title' in values){
        if('titleStyle' in values||values.title!==item.title||!values.title){
          const {titleStyle}=titleFields(values.titleStyle,patch.title);
          if(titleStyle)updated.titleStyle=titleStyle;else delete updated.titleStyle;
        }
        if(values.title)updated.titleSet=true;
        else{updated.title=fallbackTitle(item);delete updated.titleSet;}
      }
      if(updated.kind==='note'&&!hasBody(updated)) throw error('제목을 입력해 주세요.');
      stores.items.put(updated);touchGroup(stores,group,now);
      return updated;
    });
  }
  async function saveImage(itemId,pngBlobOrNull,options){
    if(!options||typeof options.expectedFileId!=='string'||!options.expectedFileId){
      throw error('편집할 이미지가 변경되었어요. 다시 열어 주세요.');
    }
    const expectedFileId=options.expectedFileId,cleanBlob=options.cleanBlob;
    if(pngBlobOrNull!==null&&(!(pngBlobOrNull instanceof Blob)||!pngBlobOrNull.size||pngBlobOrNull.type!=='image/png')){
      throw error('편집한 이미지를 PNG 파일로 저장하지 못했어요. 다시 시도해 주세요.');
    }
    if(cleanBlob!==undefined&&(!(cleanBlob instanceof Blob)||!cleanBlob.size||cleanBlob.type!=='image/png')){
      throw error('가림 없는 이미지를 PNG 파일로 저장하지 못했어요. 다시 시도해 주세요.');
    }
    let project;
    if(options.project!==undefined){
      const value=options.project,validated=projectAssets(value,'blob');
      if(!(value.baseBlob instanceof Blob)||!value.baseBlob.size||value.baseBlob.type!=='image/png'
        ||validated.assets.some(asset=>!(asset.blob instanceof Blob)||!asset.blob.size||asset.blob.type!=='image/png'))throw error('사진 편집 프로젝트의 PNG 이미지가 올바르지 않아요.');
      project={...validated,baseBlob:value.baseBlob};
    }
    return writeFiles([pngBlobOrNull,cleanBlob,project?.baseBlob,...(project?.assets||[]).map(asset=>asset.blob)],async (stores,addFile)=>{
      const item=await requireItem(stores,itemId);
      if(item.kind!=='image') throw error('이미지 자료만 편집할 수 있어요.');
      if((item.editedFileId||item.fileId)!==expectedFileId){
        throw error('다른 창에서 이미지가 변경되었어요. 입력을 보관한 뒤 이미지를 다시 열어 주세요.');
      }
      const group=await requireGroup(stores,item.groupId),now=Date.now();
      const updated={...item,rotation:0,updatedAt:now};
      if(pngBlobOrNull!==null){
        updated.editedFileId=id('file');
        addFile(updated.editedFileId,pngBlobOrNull);
        if(cleanBlob!==undefined){
          updated.cleanFileId=id('file');
          addFile(updated.cleanFileId,cleanBlob);
        }else delete updated.cleanFileId;
        if(project){
          const baseFileId=project.baseBlob===cleanBlob?updated.cleanFileId:id('file');
          if(baseFileId!==updated.cleanFileId)addFile(baseFileId,project.baseBlob);
          const assets=project.assets.map(asset=>{
            const fileId=id('file');addFile(fileId,asset.blob);return {id:asset.id,fileId};
          });
          updated.editProject={document:project.document,baseFileId,assets};
        }else delete updated.editProject;
      }else{delete updated.editedFileId;delete updated.cleanFileId;delete updated.editProject;}
      editFileIds(item).forEach(fileId=>stores.files.delete(fileId));
      stores.items.put(updated);touchGroup(stores,group,now);
      return updated;
    });
  }
  async function replaceImage(itemId,value,{expectedFileId}={}){
    if(typeof expectedFileId!=='string'||!expectedFileId) throw error('교체할 사진을 다시 선택해 주세요.');
    const file=fileInput(value,0);
    if(file.kind!=='image') throw error('교체할 사진 파일을 선택해 주세요.');

    const url=global.URL.createObjectURL(file.blob);
    try{
      const image=new global.Image();
      image.src=url;
      await image.decode();
      if(!image.naturalWidth||!image.naturalHeight) throw error('사진 크기가 올바르지 않아요.');
    }catch(_){
      throw error('이 사진을 열 수 없어요. 다른 사진을 선택해 주세요.');
    }finally{
      global.URL.revokeObjectURL(url);
    }

    return writeFiles([file.blob],async (stores,addFile)=>{
      const item=await request(stores.items.get(itemId));
      if(!item||(item.editedFileId||item.fileId)!==expectedFileId){
        const conflict=error('다른 창에서 자료가 변경되었어요. 확인한 뒤 다시 시도해 주세요.');
        conflict.name='CaptureImageConflict';
        throw conflict;
      }
      if(item.kind!=='image') throw error('사진 자료만 교체할 수 있어요.');
      const group=await requireGroup(stores,item.groupId),now=Date.now();
      const updated={...item,fileId:id('file'),mime:file.mime,fileName:file.fileName,size:file.blob.size,rotation:0,updatedAt:now};
      // Replacing a legacy sentence PNG retires its text, not the caption.
      if(item.sentence){delete updated.sentenceBold;delete updated.sentenceRuns;delete updated.sentenceTables;}
      if(file.sentence){updated.sentence=true;updated.sentenceSize=file.sentenceSize;updated.text=file.sentence;}
      else if(item.sentence){delete updated.sentence;delete updated.sentenceSize;updated.text='';}
      if(!itemTitle(item))updated.title=fallbackTitle(updated);
      else if(item.title===fallbackTitle(updated))updated.titleSet=true;
      delete updated.editedFileId;
      delete updated.cleanFileId;
      delete updated.editProject;
      stores.files.delete(item.fileId);
      editFileIds(item).forEach(fileId=>stores.files.delete(fileId));
      addFile(updated.fileId,file.blob);
      stores.items.put(updated);
      touchGroup(stores,group,now);
      return updated;
    });
  }
  async function removeItem(itemId,{expected}={}){
    return transaction(STORE_NAMES,'readwrite',async stores=>{
      const item=await request(stores.items.get(itemId));
      if(expected!==undefined&&(!item||!sameCaptureRecord(item,expected))) throw deletionConflict();
      if(!item) return false;
      const group=await requireGroup(stores,item.groupId),items=await groupItems(stores,item.groupId),now=Date.now();
      stores.items.delete(item.id);if(item.fileId) stores.files.delete(item.fileId);
      editFileIds(item).forEach(fileId=>stores.files.delete(fileId));
      writeOrder(stores,items.filter(entry=>entry.id!==item.id),now);
      touchGroup(stores,group,now);
      return true;
    });
  }
  async function moveItem(itemId,targetGroupId){
    return transaction(['groups','items'],'readwrite',async stores=>{
      const item=await requireItem(stores,itemId),target=await requireGroup(stores,targetGroupId);
      if(item.groupId===targetGroupId) return item;
      const source=await requireGroup(stores,item.groupId);
      const [oldItems,newItems]=await Promise.all([groupItems(stores,item.groupId),groupItems(stores,targetGroupId)]);
      const now=Date.now(),moved={...item,groupId:targetGroupId,order:newItems.length,updatedAt:now};
      writeOrder(stores,oldItems.filter(entry=>entry.id!==item.id),now);
      stores.items.put(moved);touchGroup(stores,source,now);touchGroup(stores,target,now);
      return moved;
    });
  }
  async function reorderItems(groupId,ids){
    if(!Array.isArray(ids)||new Set(ids).size!==ids.length) throw error('자료 순서가 올바르지 않아요.');
    return transaction(['groups','items'],'readwrite',async stores=>{
      const group=await requireGroup(stores,groupId),items=await groupItems(stores,groupId),lookup=new Map(items.map(item=>[item.id,item]));
      if(ids.length!==items.length||ids.some(itemId=>!lookup.has(itemId))) throw error('자료 목록이 변경되었어요. 다시 시도해 주세요.');
      const now=Date.now(),ordered=writeOrder(stores,ids.map(itemId=>lookup.get(itemId)),now);
      touchGroup(stores,group,now);return ordered;
    });
  }
  async function reorderItem(itemId,direction){
    if(direction!==-1&&direction!==1) throw error('이동 방향이 올바르지 않아요.');
    return transaction(['groups','items'],'readwrite',async stores=>{
      const item=await requireItem(stores,itemId),group=await requireGroup(stores,item.groupId),items=await groupItems(stores,item.groupId);
      const from=items.findIndex(entry=>entry.id===itemId),to=from+direction;
      if(to<0||to>=items.length) return items;
      [items[from],items[to]]=[items[to],items[from]];
      const now=Date.now(),ordered=writeOrder(stores,items,now);
      touchGroup(stores,group,now);return ordered;
    });
  }

  function encode(bytes){
    const chunks=[];
    for(let i=0;i<bytes.length;i+=32768) chunks.push(String.fromCharCode.apply(null,bytes.subarray(i,i+32768)));
    return global.btoa(chunks.join(''));
  }
  function decode(value){
    if(typeof value!=='string'||!value.length||value.length%4||/[^A-Za-z0-9+/=]/.test(value)) throw error('백업 파일의 원본 자료가 올바르지 않아요.');
    let binary;
    try{ binary=global.atob(value); }catch(_){ throw error('백업 파일의 원본 자료가 올바르지 않아요.'); }
    const bytes=new Uint8Array(binary.length);
    for(let i=0;i<binary.length;i++) bytes[i]=binary.charCodeAt(i);
    return bytes;
  }
  async function exportArchiveData(){
    const snapshot=await transaction(STORE_NAMES,'readonly',async stores=>{
      const [groups,items,files]=await Promise.all(STORE_NAMES.map(key=>request(stores[key].getAll())));
      return {groups:sortGroups(groups),items:sortItems(items),files};
    });
    const files=[];
    for(const file of snapshot.files){
      const blob=fileBlob(file);
      files.push({id:file.id,type:blob.type,size:blob.size,data:encode(new Uint8Array(await blob.arrayBuffer()))});
    }
    return {format:'workbook-captures',version:1,exportedAt:Date.now(),groups:snapshot.groups,items:snapshot.items,files};
  }
  async function exportArchive(){
    return new Blob([JSON.stringify(await exportArchiveData())],{type:'application/json'});
  }
  function prepareArchiveRestore(raw){
    const bad=()=>{ throw error('올바른 캡처 백업 파일이 아니에요. 기존 자료는 변경하지 않았어요.'); };
    if(!raw||raw.format!=='workbook-captures'||raw.version!==1||!Array.isArray(raw.groups)||!raw.groups.length||!Array.isArray(raw.items)||!Array.isArray(raw.files)) bad();
    const groups=new Map(),items=new Map(),files=new Map(),usedFiles=new Set();
    const validId=value=>typeof value==='string'&&value.length>0;
    const validTime=value=>typeof value==='number'&&Number.isFinite(value)&&value>=0;
    for(const group of raw.groups){
      if(!group||!validId(group.id)||groups.has(group.id)||typeof group.name!=='string'||!group.name.trim()||!validTime(group.createdAt)||!validTime(group.updatedAt)) bad();
      if(group.order!==undefined&&(!Number.isSafeInteger(group.order)||group.order<0))bad();
      groups.set(group.id,{id:group.id,name:group.name.trim(),createdAt:group.createdAt,updatedAt:group.updatedAt,
        ...(group.order!==undefined?{order:group.order}:{})});
    }
    for(const file of raw.files){
      if(!file||!validId(file.id)||files.has(file.id)||typeof file.type!=='string'||!Number.isSafeInteger(file.size)||file.size<=0) bad();
      const bytes=decode(file.data);
      if(bytes.length!==file.size) bad();
      files.set(file.id,{id:file.id,blob:new Blob([bytes],{type:file.type})});
    }
    for(const item of raw.items){
      if(!item||!validId(item.id)||items.has(item.id)||!groups.has(item.groupId)||!KINDS.has(item.kind)||!Number.isSafeInteger(item.order)||item.order<0||!ROTATIONS.has(item.rotation)||!validTime(item.createdAt)||!validTime(item.updatedAt)) bad();
      if(['title','caption','text','mime','fileName'].some(key=>typeof item[key]!=='string')) bad();
      if(item.titleSet!==undefined&&(item.titleSet!==true||!item.title.trim()))bad();
      if(item.sentenceBold!==undefined&&(!item.sentence||typeof item.sentenceBold!=='boolean'))bad();
      if(item.sentenceRuns!==undefined&&(!item.sentence||!validRuns(item.sentenceRuns,item.text)))bad();
      if(item.sentenceTables!==undefined&&(!item.sentence||!validTables(item.sentenceTables,item.text)))bad();
      if(item.titleStyle!==undefined){
        if(!itemTitle(item)||!item.titleStyle)bad();
        try{titleFields(item.titleStyle,item.title);}catch(_){bad();}
      }
      if(item.memoRuns!==undefined&&!validRuns(item.memoRuns,memoText(item)))bad();
      if(item.memoTables!==undefined&&!validTables(item.memoTables,memoText(item)))bad();
      if(item.memoSize!==undefined&&!validTextSize(item.memoSize))bad();
      if(item.memoBold!==undefined&&typeof item.memoBold!=='boolean')bad();
      if(item.sentence!==undefined){
        if(item.sentence!==true||!hasBody(item))bad();
        if(item.kind==='note'){
          if(item.sentenceSize===undefined||item.mime||item.fileName||item.rotation)bad();
        }else if(item.kind!=='image'||item.mime!=='image/png')bad();
      }
      if(item.sentenceSize!==undefined&&(!item.sentence||!validTextSize(item.sentenceSize)))bad();
      const hasEdited=item.editedFileId!==undefined,hasClean=item.cleanFileId!==undefined,hasProject=item.editProject!==undefined;
      if(hasEdited&&item.kind!=='image') bad();
      if(hasClean&&(!hasEdited||item.kind!=='image')) bad();
      if(hasProject&&(!hasEdited||item.kind!=='image'))bad();
      if(item.kind==='note'){
        if(!hasBody(item)||item.fileId!==null||item.size!==0) bad();
      }else{
        if(!item.title.trim()||!validId(item.fileId)||!files.has(item.fileId)||usedFiles.has(item.fileId)) bad();
        if(!Number.isSafeInteger(item.size)||item.size!==files.get(item.fileId).blob.size) bad();
        if(item.kind==='pdf'&&item.mime!=='application/pdf'||item.kind==='image'&&!item.mime.startsWith('image/')) bad();
        usedFiles.add(item.fileId);
      }
      if(hasEdited){
        if(!validId(item.editedFileId)||!files.has(item.editedFileId)||usedFiles.has(item.editedFileId)
          ||files.get(item.editedFileId).blob.type!=='image/png') bad();
        usedFiles.add(item.editedFileId);
      }
      if(hasClean){
        if(!validId(item.cleanFileId)||!files.has(item.cleanFileId)||usedFiles.has(item.cleanFileId)
          ||files.get(item.cleanFileId).blob.type!=='image/png') bad();
        usedFiles.add(item.cleanFileId);
      }
      let editProject;
      if(hasProject){
        const project=projectAssets(item.editProject,'fileId'),baseFileId=item.editProject.baseFileId;
        const claim=fileId=>{
          if(!validId(fileId)||!files.has(fileId)||usedFiles.has(fileId)||files.get(fileId).blob.type!=='image/png')bad();
          usedFiles.add(fileId);
        };
        if(!hasClean||baseFileId!==item.cleanFileId)claim(baseFileId);
        const assets=project.assets.map(asset=>{claim(asset.fileId);return asset;});
        editProject={document:project.document,baseFileId,assets};
      }
      items.set(item.id,{id:item.id,groupId:item.groupId,kind:item.kind,order:item.order,title:item.title,caption:item.caption,text:item.text,fileId:item.fileId,mime:item.mime,fileName:item.fileName,size:item.size,rotation:item.rotation,createdAt:item.createdAt,updatedAt:item.updatedAt,
        ...(item.sentenceBold?{sentenceBold:true}:{}),...(item.sentenceRuns?.length?{sentenceRuns:item.sentenceRuns}:{}),
        ...(item.sentenceTables?.length?{sentenceTables:item.sentenceTables}:{}),
        ...(item.memoTables?.length?{memoTables:item.memoTables}:{}),
        ...(item.memoRuns?.length?{memoRuns:item.memoRuns}:{}),
        ...(item.memoSize!==undefined?{memoSize:item.memoSize}:{}),...(item.memoBold!==undefined?{memoBold:item.memoBold}:{}),
        ...titleFields(item.titleStyle,item.title),...(item.titleSet?{titleSet:true}:{}),...(item.sentence?{sentence:true}:{}),...(item.sentenceSize!==undefined?{sentenceSize:item.sentenceSize}:{}),
        ...(hasEdited?{editedFileId:item.editedFileId}:{}),...(hasClean?{cleanFileId:item.cleanFileId}:{}),...(hasProject?{editProject}:{})});
    }
    if(usedFiles.size!==files.size) bad();
    return {groups:[...groups.values()],items:[...items.values()],files:[...files.values()]};
  }
  async function importArchive(value){
    let raw;
    try{ raw=JSON.parse(value instanceof Blob?await value.text():text(value,'백업')); }
    catch(_){ throw error('캡처 백업 파일을 읽지 못했어요. 기존 자료는 변경하지 않았어요.'); }
    const archive=prepareArchiveRestore(raw);
    // Remap every ID before writing so restoration never replaces current work.
    const groupIds=new Map(archive.groups.map(group=>[group.id,id('group')]));
    const fileIds=new Map(archive.files.map(file=>[file.id,id('file')]));
    await writeFiles(archive.files.map(file=>file.blob),async(stores,addFile)=>{
      // Append the restored lists in their saved order, after all current lists.
      const existing=sortGroups(await request(stores.groups.getAll()));
      writeGroupOrder(stores.groups,existing);
      sortGroups(archive.groups).forEach((group,i)=>stores.groups.add({...group,id:groupIds.get(group.id),order:existing.length+i}));
      archive.files.forEach(file=>addFile(fileIds.get(file.id),file.blob));
      const ordered=sortItems(archive.items),positions=new Map();
      ordered.forEach(item=>{
        const groupId=groupIds.get(item.groupId),order=positions.get(groupId)||0;
        positions.set(groupId,order+1);
        stores.items.add({...item,id:id('item'),groupId,order,fileId:item.fileId?fileIds.get(item.fileId):null,
          ...(item.editedFileId?{editedFileId:fileIds.get(item.editedFileId)}:{}),
          ...(item.cleanFileId?{cleanFileId:fileIds.get(item.cleanFileId)}:{}),
          ...(item.editProject?{editProject:{document:item.editProject.document,baseFileId:fileIds.get(item.editProject.baseFileId),assets:item.editProject.assets.map(asset=>({id:asset.id,fileId:fileIds.get(asset.fileId)}))}}:{})});
      });
    });
    return ready();
  }
  async function replaceArchive(prepared,commitWorkbook){
    return writeFiles(prepared.files.map(file=>file.blob),(stores,addFile)=>{
      for(const name of STORE_NAMES){
        const store=stores[name];
        store.clear();
        for(const record of prepared[name]){
          if(name==='files')addFile(record.id,record.blob);
          else store.add(record);
        }
      }
      // The final read runs after all writes. Let transaction() report any earlier write failure.
      return new Promise((resolve,reject)=>{
        stores.groups.count().onsuccess=()=>{
          try{commitWorkbook();resolve();}
          catch(reason){reject(reason);}
        };
      });
    });
  }

  global.CaptureStore=Object.freeze({sentenceSizes,memoSizes,tableLimits,validTables,memoStyle,itemTitle,ready,listGroups,listItems,getFile,getImageProject,createGroup,renameGroup,reorderGroups,deleteGroup,addFiles,addNote,addSentence,updateSentence,updateItem,saveImage,replaceImage,moveItem,reorderItem,reorderItems,removeItem,exportArchive,exportArchiveData,importArchive,prepareArchiveRestore,replaceArchive});
})(window);
