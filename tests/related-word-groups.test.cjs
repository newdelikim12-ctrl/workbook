const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');

const source=fs.readFileSync(path.join(__dirname,'../related-word-groups.js'),'utf8');

function setup(decks){
  let writes=0;
  let disk=JSON.stringify(decks);
  let writeResult=true;
  const context=vm.createContext({
    window:{},decks,
    Date:{now:()=>1234},Math:{random:()=>0.5},
    getAllWordEntries:()=>decks.flatMap(deck=>deck.words.map(word=>({
      deckId:deck.id,deckName:deck.name,word,eng:word.eng,kor:word.kor,
    }))),
    saveOnly(){
      writes++;
      if(writeResult instanceof Error) throw writeResult;
      if(writeResult) disk=JSON.stringify(decks);
      return writeResult;
    },
  });
  vm.runInContext(source,context);
  return {
    groups:context.window.RelatedWordGroups,
    saved:()=>JSON.parse(disk),writes:()=>writes,
    setWriteResult:value=>{writeResult=value;},
  };
}

const deck=(id,list,wrongArchive)=>({id,name:'단어장 '+id,words:list,...(wrongArchive?{wrongArchive}:{})});
const word=(eng,extra)=>({eng,kor:'뜻 '+eng,...extra});
const members=(model,anchor)=>Array.from(model.members(anchor),entry=>entry.eng);

test('existing words share one saved group across decks and keep their original fields',()=>{
  const primary=word('primary',{mastered:true,note:[{eng:'primarily',kor:'주로'}]});
  const primarily=word('primarily',{wrong:true,example:['Primarily for students.']});
  const primitive=word('primitive');
  const decks=[deck('a',[primary,primarily]),deck('b',[primitive])];
  const {groups,saved,writes}=setup(decks);
  const original=JSON.parse(JSON.stringify(decks));

  assert.equal(groups.save(primary,[primary,primarily,primitive]).ok,true);
  assert.equal(writes(),1);
  assert.deepEqual(members(groups,primitive),['primary','primarily','primitive']);
  assert.equal(primary.relatedGroupId,primitive.relatedGroupId);
  assert.deepEqual(saved().map(deck=>({...deck,words:deck.words.map(({relatedGroupId,...word})=>word)})),original);

  const restored=saved();
  const reopened=setup(restored).groups;
  const restoredPrimary=restored[0].words[0];
  assert.deepEqual(members(reopened,restoredPrimary),['primary','primarily','primitive']);
  restoredPrimary.kor='주된';
  restored[1].words.push(restored[0].words.shift());
  const updated=reopened.members(restoredPrimary).find(entry=>entry.word===restoredPrimary);
  assert.equal(updated.deckId,'b');
  assert.equal(updated.kor,'주된');
});

test('editing only changes the selected group and rejects overlapping or stale selections',()=>{
  const first=word('first',{relatedGroupId:'one'}), second=word('second',{relatedGroupId:'one'});
  const third=word('third',{relatedGroupId:'two'}), fourth=word('fourth',{relatedGroupId:'two'});
  const fifth=word('fifth');
  const decks=[deck('a',[first,second,third,fourth,fifth])];
  const {groups,writes}=setup(decks);

  assert.equal(groups.save(first,[first,third]).ok,false);
  assert.equal(groups.save(first,[first,word('deleted')]).ok,false);
  assert.equal(groups.save(first,[first,first]).ok,false);
  assert.equal(writes(),0);
  assert.deepEqual(members(groups,first),['first','second']);
  assert.deepEqual(members(groups,third),['third','fourth']);

  assert.equal(groups.save(first,[first,fifth]).ok,true);
  assert.equal(fifth.relatedGroupId,'one');
  assert.equal(Object.hasOwn(second,'relatedGroupId'),false);
  assert.deepEqual(members(groups,third),['third','fourth']);
  assert.equal(writes(),1);
});

test('failed writes restore exact prior field values and presence and can be retried',()=>{
  const first=word('first',{relatedGroupId:'one'});
  const second=word('second',{relatedGroupId:'one',wrongLinkId:'review-link'});
  const third=word('third',{relatedGroupId:'orphan'}), fourth=word('fourth');
  const decks=[deck('a',[first,second,third]),deck('b',[fourth])];
  const {groups,saved,setWriteResult}=setup(decks);
  const original=JSON.stringify(decks);

  for(const failure of [false,new Error('quota')]){
    setWriteResult(failure);
    assert.equal(groups.save(first,[first,third,fourth]).ok,false);
    assert.equal(JSON.stringify(decks),original);
    assert.equal(JSON.stringify(saved()),original);
    assert.equal(Object.hasOwn(fourth,'relatedGroupId'),false);
    assert.equal(groups.clear(first).ok,false);
    assert.equal(JSON.stringify(decks),original);
  }

  setWriteResult(true);
  assert.equal(groups.save(first,[first,third,fourth]).ok,true);
  assert.deepEqual(members(groups,third),['first','third','fourth']);
  assert.equal(Object.hasOwn(second,'relatedGroupId'),false);
});

test('an orphaned word can make a new group without reclaiming archived words from its old group',()=>{
  const first=word('first'), second=word('second');
  const third=word('third');
  const a=deck('a',[first,third]);
  const b=deck('b',[second],[]);
  const {groups}=setup([a,b]);

  assert.equal(groups.save(first,[first,second]).ok,true);
  const originalId=first.relatedGroupId;
  b.words.pop();
  b.wrongArchive.push({word:second});
  assert.deepEqual(members(groups,first),['first']);
  assert.equal(groups.entries().find(entry=>entry.word===first).groupId,null);

  assert.equal(groups.save(first,[first,third]).ok,true);
  assert.notEqual(first.relatedGroupId,originalId);
  b.words.push(b.wrongArchive.pop().word);
  assert.deepEqual(members(groups,first),['first','third']);
  assert.deepEqual(members(groups,second),['second']);
});

test('clearing a group unlinks its archived members so restoring them does not revive it',()=>{
  const first=word('first',{relatedGroupId:'group'}), second=word('second',{relatedGroupId:'group'});
  const third=word('third',{relatedGroupId:'group',note:[{eng:'keep',kor:'유지'}]});
  const a=deck('a',[first,second]);
  const b=deck('b',[],[{word:third}]);
  const {groups,saved,setWriteResult,writes}=setup([a,b]);

  setWriteResult(false);
  assert.equal(groups.clear(second).ok,false);
  assert.equal(third.relatedGroupId,'group');
  assert.deepEqual(members(groups,first),['first','second']);

  setWriteResult(true);
  assert.equal(groups.clear(second).ok,true);
  assert.equal(writes(),2);
  assert.equal(Object.hasOwn(saved()[1].wrongArchive[0].word,'relatedGroupId'),false);
  b.words.push(b.wrongArchive.pop().word);
  assert.deepEqual(members(groups,third),['third']);
  assert.deepEqual(third.note,[{eng:'keep',kor:'유지'}]);
});
