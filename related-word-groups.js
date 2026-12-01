(function(){
'use strict';

function groupIdOf(word){
  const id=word.relatedGroupId;
  return typeof id==='string'&&id.trim()?id:null;
}

function entries(){
  const all=getAllWordEntries();
  const counts=new Map();
  for(const {word} of all){
    const id=groupIdOf(word);
    if(id) counts.set(id,(counts.get(id)||0)+1);
  }
  return all.map(entry=>{
    const id=groupIdOf(entry.word);
    // A group reduced to one live word is available for a new group.
    return {...entry,groupId:counts.get(id)>1?id:null};
  });
}

function members(anchorWord){
  const all=entries();
  const anchor=all.find(entry=>entry.word===anchorWord);
  if(!anchor) return [];
  return anchor.groupId?all.filter(entry=>entry.groupId===anchor.groupId):[anchor];
}

function archivedWords(){
  return decks.flatMap(deck=>(deck.wrongArchive||[]).map(entry=>entry.word));
}

function newGroupId(all){
  const used=new Set([...all.map(entry=>entry.word),...archivedWords()].map(groupIdOf));
  const base='rg_'+Date.now().toString(36)+'_'+Math.random().toString(36).slice(2,10);
  let id=base;
  for(let suffix=1;used.has(id);suffix++) id=base+'_'+suffix;
  return id;
}

function writeMembership(changes){
  const before=[];
  for(const [word,id] of changes){
    const had=Object.hasOwn(word,'relatedGroupId');
    const previous=word.relatedGroupId;
    if(id===null?!had:id===previous) continue;
    before.push({word,had,previous,id});
    // JSON omits undefined, and a failed save can restore the field in place.
    word.relatedGroupId=id===null?undefined:id;
  }
  if(!before.length) return {ok:true};
  try{
    if(saveOnly()){
      for(const {word,id} of before) if(id===null) delete word.relatedGroupId;
      return {ok:true};
    }
  }catch(_error){}
  for(const {word,had,previous} of before){
    if(had) word.relatedGroupId=previous;
    else delete word.relatedGroupId;
  }
  return {ok:false,error:'묶음을 저장하지 못했어요. 다시 시도해 주세요.'};
}

function save(anchorWord,selectedWords){
  const selected=new Set(Array.isArray(selectedWords)?selectedWords:[]);
  if(selected.size<2||!selected.has(anchorWord)){
    return {ok:false,error:'현재 단어와 함께 묶을 단어를 하나 이상 골라 주세요.'};
  }
  const all=entries();
  const byWord=new Map(all.map(entry=>[entry.word,entry]));
  const anchor=byWord.get(anchorWord);
  if(!anchor||[...selected].some(word=>!byWord.has(word))){
    return {ok:false,error:'목록이 바뀌었어요. 단어를 다시 확인해 주세요.'};
  }
  if([...selected].some(word=>byWord.get(word).groupId&&byWord.get(word).groupId!==anchor.groupId)){
    return {ok:false,error:'다른 묶음에 들어 있는 단어가 있어요.'};
  }
  const id=anchor.groupId||newGroupId(all);
  const changes=new Map();
  for(const entry of all){
    if(selected.has(entry.word)) changes.set(entry.word,id);
    else if(entry.groupId===id) changes.set(entry.word,null);
  }
  return writeMembership(changes);
}

function clear(anchorWord){
  const all=entries();
  const anchor=all.find(entry=>entry.word===anchorWord);
  if(!anchor) return {ok:false,error:'현재 단어를 찾을 수 없어요.'};
  const id=groupIdOf(anchor.word);
  if(!id) return {ok:true};
  const records=new Set([...all.map(entry=>entry.word),...archivedWords()]);
  const changes=new Map();
  for(const word of records){
    if(groupIdOf(word)===id) changes.set(word,null);
  }
  return writeMembership(changes);
}

window.RelatedWordGroups={entries,members,save,clear};
})();
