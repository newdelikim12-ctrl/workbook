(function(){
  'use strict';

  const FORMAT='workbook-full';
  const VERSION=1;
  const RESTORED='workbook.backup.restored';
  const flag=value=>value==='0'||value==='1';
  const choice=(...values)=>value=>values.includes(value);
  const numberInRange=(min,max)=>value=>value.trim()!==''&&Number(value)>=min&&Number(value)<=max;
  const stringList=value=>Array.isArray(value)&&value.every(entry=>typeof entry==='string');
  const json=check=>value=>{
    try{return check(JSON.parse(value));}catch(_error){return false;}
  };
  const range=value=>Array.isArray(value)&&value.length===2
    &&value.every(bound=>bound===null||Number.isSafeInteger(bound)&&bound>0);
  const preferences={
    activeDeckId:value=>!!value,
    recentDeckIds:json(stringList),
    wrongDeckId:value=>!!value,
    rangeMemo:json(value=>isRecord(value)&&Object.values(value).every(range)),
    darkMode:flag,
    soundOn:flag,
    sfxVol:numberInRange(0,3),
    lastMode:choice('all','wrong'),
    bothMode:flag,
    cardDir:choice('e2k','k2e'),
    flipSpeak:flag,
    autoSpeak:flag,
    speakMode:choice('eng','both'),
    autoPlaySpeed:choice('1','2','3','4','5','6','7','8','9','10'),
    meaningHidden:flag,
    lsFilter:choice('all','unlearned','wrong','mastered'),
    lsAutoSpeak:flag,
    rangeStep:value=>RANGE_STEPS.includes(Number(value)),
    activeTab:choice('study','list','decks','captures'),
    'wordbook.spelling.accepted.v1':json(stringList),
    'captureNotebook.mode':choice('feed','list'),
    'captureNotebook.group':()=>true,
    'captureNotebook.presets':json(value=>window.CapturePresets.valid(value))
  };
  const preferenceKeys=Object.keys(preferences);
  const storageKeys=['decks',...preferenceKeys];
  const get=id=>document.getElementById(id);
  const box=get('backupBox');
  const fileInput=get('fullBackupFile');
  const progress=get('fullBackupProgress');
  const downloadLink=get('fullBackupDownloadLink');
  let busy=false,importFile=null,downloadUrl=null;

  function status(message,isError=false){
    const line=get('fullBackupStatus');
    line.textContent=message;
    line.toggleAttribute('data-error',isError);
    if(isError)window.playSound?.('error');
  }
  function setBusy(value){
    busy=value;
    get('backup').setAttribute('aria-busy',String(value));
    get('backup').querySelectorAll('button,input,textarea').forEach(control=>{control.disabled=value;});
  }
  function readStorage(){
    if(storageKeys.some(key=>blockedStorageKeys.has(key))){
      throw new Error('앱의 저장 데이터를 읽을 수 없어요. 앱을 다시 열어 확인해 주세요.');
    }
    const snapshot=new Map(storageKeys.map(key=>[key,localStorage.getItem(key)]));
    if(snapshot.get('decks')!==_diskDecks){
      throw new Error('다른 창에서 단어장이 변경됐어요. 앱을 다시 연 뒤 시도해 주세요.');
    }
    return snapshot;
  }
  async function makeBackup(){
    const stored=readStorage();
    const settings=Object.fromEntries(preferenceKeys.map(key=>[key,stored.get(key)]));
    settings.activeDeckId=activeDeckId;
    if(settings.recentDeckIds!==null||recentDeckIds.length){
      settings.recentDeckIds=JSON.stringify(recentDeckIds);
    }
    const model=JSON.stringify(decks.map(deck=>deck.id===activeDeckId?{...deck,words,stats,dupes}:deck));
    const captures=await window.CaptureStore.exportArchiveData();
    return JSON.stringify({format:FORMAT,version:VERSION,exportedAt:new Date().toISOString(),
      decks:JSON.parse(model),activeDeckId:settings.activeDeckId,settings,captures});
  }
  async function exportBackup(asFile){
    if(busy)return;
    setBusy(true);
    status('백업을 만드는 중이에요…');
    try{
      const raw=await makeBackup();
      if(asFile){
        const url=URL.createObjectURL(new Blob([raw],{type:'application/json'}));
        if(downloadUrl)URL.revokeObjectURL(downloadUrl);
        downloadUrl=url;
        downloadLink.href=downloadUrl;
        downloadLink.download='workbook-full-backup-'+new Date().toISOString().slice(0,10)+'.json';
        downloadLink.hidden=false;
        downloadLink.click();
        status('백업 파일이 준비됐어요. 저장되지 않았다면 다운로드 링크를 눌러 주세요.');
      }else{
        importFile=null;
        box.value=raw;
        status('백업 텍스트를 만들었어요. 복사를 눌러 다른 기기로 옮길 수 있어요.');
      }
      window.playSound?.('memoSave');
    }catch(error){
      status(error.message||'전체 백업을 만들지 못했어요.',true);
    }finally{setBusy(false);}
  }
  async function copyBackup(){
    if(busy)return;
    if(!box.value.trim()){
      status('백업 텍스트 만들기를 먼저 눌러 주세요.',true);
      return;
    }
    try{
      if(navigator.clipboard?.writeText){
        await navigator.clipboard.writeText(box.value);
        status('백업을 복사했어요.');
        window.playSound?.('memoSave');
        return;
      }
    }catch(_error){}
    box.focus({preventScroll:true});
    box.select();
    box.setSelectionRange(0,box.value.length);
    try{
      if(document.execCommand('copy')){
        status('백업을 복사했어요.');
        window.playSound?.('memoSave');
        return;
      }
    }catch(_error){}
    status('선택된 텍스트를 직접 복사해 주세요. 백업 파일로도 옮길 수 있어요.',true);
  }
  async function restoreFile(){
    if(busy||!importFile)return;
    setBusy(true);
    const file=importFile;
    let raw;
    status('백업 파일을 읽는 중이에요…');
    try{raw=await file.text();}
    catch(_error){status('백업 파일을 읽지 못했어요. 파일을 다시 열어 주세요.',true);}
    finally{setBusy(false);}
    if(raw!==undefined){
      status(file.name);
      restoreBackup(raw);
    }
  }
  function restore(data){
    if(busy||confirmOpen())return;
    if(data.version!==VERSION||!isRecord(data.settings)){
      status('이 전체 백업 형식을 열 수 없어요. 앱을 업데이트한 뒤 확인해 주세요.',true);
      return;
    }
    const candidate=prepareBackupRestore(data,{replaceAll:true});
    // Backups made before outline presets were added leave local presets intact.
    const validSettings=preferenceKeys.every(key=>{
      if(!Object.hasOwn(data.settings,key))return key==='captureNotebook.presets';
      const value=data.settings[key];
      return value===null||typeof value==='string'&&preferences[key](value);
    });
    if(!candidate||!validSettings||data.settings.activeDeckId!==candidate.activeDeckId){
      status('단어장이나 설정의 백업 내용이 올바르지 않아요. 백업 텍스트나 파일 전체를 다시 확인해 주세요.',true);
      return;
    }
    let captures,before;
    try{
      captures=window.CaptureStore.prepareArchiveRestore(data.captures);
      before=readStorage();
    }catch(error){
      status(error.message||'백업 내용을 확인할 수 없어요.',true);
      return;
    }
    const values=new Map(preferenceKeys.filter(key=>Object.hasOwn(data.settings,key))
      .map(key=>[key,data.settings[key]]));
    values.set('decks',JSON.stringify(candidate.decks));
    openConfirm('전체 백업을 복원할까요?\n이 기기의 단어장, 오답 보관함, 캡처노트와 설정을 백업 내용으로 교체합니다.',
      ()=>commit(candidate,captures,before,values));
  }
  function writeValue(key,value){
    if(value===null)localStorage.removeItem(key);
    else localStorage.setItem(key,value);
  }
  async function commit(candidate,captures,before,values){
    if(busy)return;
    const written=[];
    setBusy(true);
    status('전체 백업을 복원하는 중이에요…');
    ++_sheetImportSeq;
    clearTimeout(autoPlayTimer);
    try{
      progress.showModal?.();
      // Free space for larger values before writing them. Keep the original values
      // until the capture transaction completes so an abort can restore both stores.
      const changes=[...values].filter(([key,value])=>value!==before.get(key));
      const growth=([key,value])=>(value?.length??0)-(before.get(key)?.length??0);
      changes.sort((a,b)=>growth(a)-growth(b));
      await window.CaptureStore.replaceArchive(captures,()=>{
        if(storageKeys.some(key=>localStorage.getItem(key)!==before.get(key))){
          throw new Error('복원 중 다른 창에서 데이터가 변경됐어요. 다시 시도해 주세요.');
        }
        for(const [key,value] of changes){
          writeValue(key,value);
          written.push(key);
        }
      });
    }catch(error){
      let rolledBack=true;
      for(const key of written.reverse()){
        try{if(localStorage.getItem(key)===values.get(key))writeValue(key,before.get(key));}
        catch(_error){rolledBack=false;}
      }
      if(progress.open)progress.close();
      setBusy(false);
      const message=error.name==='QuotaExceededError'
        ?'저장 공간이 부족해 복원하지 못했어요. 공간을 확보한 뒤 다시 시도해 주세요.'
        :(error.message||'백업을 저장하지 못했어요.');
      status(rolledBack?message:'복원이 중단됐고 이전 설정을 모두 되돌릴 수 없었어요. 앱을 다시 연 뒤 백업으로 복원해 주세요.',true);
      if(autoPlay&&currentIndex>=0)scheduleAutoPlay();
      return;
    }
    // pagehide and beforeunload may flush the in-memory model while reloading.
    decks=candidate.decks;
    activeDeckId=candidate.activeDeckId;
    ({words,stats,dupes}=decks.find(deck=>deck.id===activeDeckId));
    recentDeckIds=JSON.parse(values.get('recentDeckIds')||'[]');
    _diskDecks=_savedModel=values.get('decks');
    requestPersistentStorage();
    status('전체 백업을 복원했어요. 앱을 다시 여는 중이에요…');
    try{sessionStorage.setItem(RESTORED,'1');}catch(_error){}
    location.reload();
  }
  function open(){
    showTab('study');
    const heading=get('fullBackupHeading');
    if(!get('backup').classList.contains('open'))toggle('backup',heading);
    else window.playSound?.('expand');
    heading.querySelector('button').focus({preventScroll:true});
    heading.scrollIntoView({block:'start'});
  }

  get('fullBackupOpen').addEventListener('click',open);
  get('fullBackupText').addEventListener('click',()=>exportBackup(false));
  get('fullBackupCopy').addEventListener('click',copyBackup);
  get('fullBackupDownload').addEventListener('click',()=>exportBackup(true));
  // Automatic download already gets the export-success cue.
  downloadLink.addEventListener('click',event=>{if(event.isTrusted)window.playSound?.('link');});
  get('fullBackupChoose').addEventListener('click',()=>fileInput.click());
  progress.addEventListener('cancel',event=>event.preventDefault());
  fileInput.addEventListener('change',()=>{
    const file=fileInput.files[0];
    fileInput.value='';
    if(!file)return;
    importFile=file;
    box.value='';
    status(file.name+' 파일을 열었어요. 복원을 눌러 진행해 주세요.');
    window.playSound?.('select');
  });
  box.addEventListener('input',()=>{
    importFile=null;
    status('');
  });
  window.WorkbookBackup=Object.freeze({restore,restoreFile,hasFile:()=>!!importFile});
  try{
    if(sessionStorage.getItem(RESTORED)==='1'){
      sessionStorage.removeItem(RESTORED);
      showToast('전체 백업을 복원했어요.');
    }
  }catch(_error){}
})();
