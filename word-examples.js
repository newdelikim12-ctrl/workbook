// Local grade 9 practice and optional online lookup. Only an explicit search sends a word.
window.WorkbookExamples=(()=>{
  'use strict';
  const dialog=document.getElementById('exampleLookup');
  const field=name=>document.getElementById('exampleLookup'+name);
  const term=field('Term'), status=field('Status'), text=field('Text'), credit=field('Credit');
  const search=field('Search'), next=field('Next'), save=field('Save'), cancel=field('Cancel');

  function candidates(data,query,saved){
    const lines=[],sources=new Map();
    for(const row of Array.isArray(data)?data.slice(0,10):[]){
      if(!row||row.lang!=='eng'||row.is_unapproved!==false||
         !Number.isSafeInteger(row.id)||row.id<=0||typeof row.text!=='string'||
         typeof row.owner!=='string'||!row.owner.trim()||row.owner.length>100||
         !['CC BY 2.0 FR','CC0 1.0'].includes(row.license))continue;
      const en=row.text.trim(), author=row.owner.trim();
      if(/[<>\t\r\n]/.test(en+author)||en.length>165||!/[.!?]$/.test(en)||
         /\b(?:fuck\w*|shit\w*|bitch\w*|porn\w*|sex\w*|rape|racist|suicide)\b/i.test(en))continue;
      const count=en.split(/\s+/).length;
      if(count<3||count>22||saved.has(exampleKey(en)))continue;
      const id=String(row.id);
      lines.push([id,author,en].join('\t'));
      sources.set(id,{id,en,author,license:row.license});
    }
    // Use the same whole-word matching, inflections and sentence preferences offline and online.
    return rankExamples(lines.join('\n'),query).map(row=>sources.get(row.id));
  }

  function choose(word,previous,editing=false,local=[],meaning=''){
    const query=word.trim().normalize('NFKC').replace(/[’‘]/g,"'").replace(/[‐‑]/g,'-').replace(/ +/g,' ');
    if(!/^[a-zA-Z]+(?:[' -][a-zA-Z]+)*$/.test(query)||query.length>72||query.split(' ').length>8){
      showToast('영어 단어나 짧은 표현으로 검색해 주세요.');
      return null;
    }
    if(!local.length&&!navigator.onLine){
      showToast('내장 예문이 없어요. 연결 후 다시 시도해 주세요.');
      return null;
    }
    if(dialog.open)return null;
    const saved=new Set(previous.map(exampleKey));
    return new Promise(resolve=>{
      let controller=null,selected=null,results=local,index=0,closed=false;
      field('Title').textContent=local.length?'일반 예문 확인':'온라인 예문';
      term.textContent=local.length?query+' · '+meaning:query;
      status.textContent='추가할 내장 예문이 없어요. 온라인 검색을 누르면 위 영어 표현만 Tatoeba에 전송합니다.';
      text.hidden=credit.hidden=next.hidden=save.hidden=true;
      search.hidden=search.disabled=false;
      search.textContent='온라인 검색';
      cancel.textContent='취소';
      save.textContent=editing?'입력란에 넣기':'예문 추가';
      function preview(){
        const item=results[index];
        const hint=local.length?'저장한 뜻에 맞는 문장인지 확인해 주세요. ':'';
        status.textContent=hint+'예문 '+(index+1)+' / '+results.length;
        text.textContent=item.en;
        text.hidden=save.hidden=false;
        search.hidden=true;
        next.hidden=results.length<2;
        drawExampleCredit(credit,item);
      }
      next.onclick=()=>{index=(index+1)%results.length;preview();};
      save.onclick=()=>{selected=results[index];dialog.close();};
      cancel.onclick=()=>dialog.close();
      dialog.onclose=()=>{
        closed=true;
        controller?.abort();
        dialog.onclose=search.onclick=next.onclick=save.onclick=cancel.onclick=null;
        text.textContent=term.textContent=status.textContent='';
        credit.replaceChildren();
        resolve(selected);
      };
      search.onclick=async()=>{
        if(search.disabled||!dialog.open)return;
        search.disabled=true;
        status.textContent='Tatoeba에서 예문을 찾는 중이에요…';
        const params=new URLSearchParams({
          lang:'eng',q:query.includes(' ')?'"'+query+'"':query,sort:'relevance',
          word_count:'3-22',is_orphan:'no',is_unapproved:'no',limit:10,showtrans:'none'
        });
        controller=new AbortController();
        const timer=setTimeout(()=>controller.abort(),8000);
        try{
          const response=await fetch('https://api.tatoeba.org/v1/sentences?'+params,{
            credentials:'omit',cache:'no-store',referrerPolicy:'no-referrer',signal:controller.signal
          });
          if(!response.ok)throw Error('Lookup failed');
          const body=await response.json();
          if(closed||!dialog.open)return;
          if(controller.signal.aborted)throw Error('Lookup timed out');
          results=candidates(body?.data,query,saved);
          if(results.length){
            preview();
            (next.hidden?save:next).focus();
          }else{
            status.textContent='이 표현에 맞는 새 예문을 찾지 못했어요.';
            search.hidden=true;
            cancel.textContent='닫기';
            cancel.focus();
          }
        }catch(_error){
          if(closed||!dialog.open)return;
          status.textContent='온라인 예문을 불러오지 못했어요. 잠시 후 다시 시도해 주세요.';
          search.textContent='다시 시도';
          search.disabled=false;
        }finally{ clearTimeout(timer); }
      };
      if(local.length)preview();
      dialog.showModal();
    });
  }
  // Original practice sentences. Keep the user's saved example as plain English,
  // so edits, backups, old cards and speech keep using the existing format.
  let studyPromise;
  function studyBook(){
    if(!studyPromise){
      const parts=['office','communication','reading','usage'];
      studyPromise=Promise.all(parts.map(name=>
        fetchT('./vendor/examples/grade9-'+name+'.tsv?v=2026-12-27.171',4500,true)
      )).then(files=>{
        const rows=new Map();
        for(const file of files){
          for(const line of file.trim().split(/\r?\n/)){
            const [targets,topic,en,ko,tip]=line.split('\t');
            if(!tip||!en||!ko||!topic)continue;
            const tags=targets.split('|').map(entry=>{
              const [word,sense]=entry.split('~');
              return {word:word.replace(/-/g,' '),hints:sense?sense.split(','):[]};
            });
            rows.set(en,{en,topic,ko,tip,tags});
          }
        }
        return rows;
      }).catch(()=>{
        studyPromise=null; // A temporary failure must not disable the general collection.
        return new Map();
      });
    }
    return studyPromise;
  }
  async function details(en){return (await studyBook()).get(en);}

  async function study(word,meaning,exclude){
    const forms=exampleVariants(word);
    if(!forms.length)return {rows:[]};
    const pattern=examplePattern(forms);
    const gloss=(meaning||'').replace(/\s+/g,'');
    const ranked=[];
    for(const row of (await studyBook()).values()){
      pattern.lastIndex=0;
      const match=pattern.exec(row.en);
      if(!match)continue;
      const tag=row.tags.find(t=>forms.includes(t.word));
      // "bring up" is not a safe example of the standalone verb "bring".
      if(!tag&&!forms[0].includes(' ')&&row.tags.some(t=>
        t.word.includes(' ')&&t.word.split(' ').some(part=>forms.includes(part))))continue;
      const sense=tag?.hints.some(h=>gloss.includes(h));
      const exact=exampleKey(match[2]).replace(/-/g,' ')===forms[0];
      const score=(tag?40:0)+(exact?8:0)+contextScore(row.en);
      ranked.push({row,tag,sense,score});
    }
    const hasSense=ranked.some(r=>r.sense);
    const tagged=ranked.some(r=>r.tag);
    const rows=ranked.filter(({row,tag,sense})=>{
      if(exclude?.has(exampleKey(row.en)))return false;
      if(hasSense)return sense;
      if(tag?.hints.length&&/[가-힣]/.test(gloss))return false;
      return !!tag||(!tagged&&forms[0].length>=4);
    }).sort((a,b)=>b.score-a.score).map(r=>r.row);
    // A general example has no Korean sense label. If the matching sense ran
    // out (or none fit), let the learner check the context before saving it.
    const confirmGeneral=/[가-힣]/.test(gloss)&&ranked.some(r=>r.tag?.hints.length);
    return {rows,confirmGeneral};
  }

  const practice=document.getElementById('examplePractice');
  const start=document.getElementById('examplePracticeBtn');
  const part=name=>document.getElementById('practice'+name);
  const reveal=part('Reveal'),answer=part('Answer'),sentence=part('Sentence');
  let drills=[],position=0;
  function practiceButton(examples,word){
    drills=[];
    if(examples.length&&word){
      const variants=exampleVariants(word.eng);
      if(variants.length){
        const pattern=examplePattern(variants);
        for(const en of examples){
          const matches=Array.from(en.matchAll(pattern));
          if(matches.length)drills.push({en,matches,meaning:word.kor});
        }
      }
    }
    start.hidden=!drills.length;
    if(practice.open)practice.close();
  }
  function paintSentence(item,show){
    let from=0;
    sentence.replaceChildren();
    for(const match of item.matches){
      const at=match.index+match[1].length;
      sentence.append(item.en.slice(from,at));
      const target=document.createElement(show?'mark':'span');
      if(show)target.textContent=match[2];
      else{
        target.className='practice-gap';
        target.setAttribute('role','img');
        target.setAttribute('aria-label','빈칸');
      }
      sentence.append(target);
      from=at+match[2].length;
    }
    sentence.append(item.en.slice(from));
  }
  function renderAnswer(item){
    const data=item.data;
    part('Topic').textContent=data?'9급 대비 · '+data.topic:'내 예문';
    part('Meaning').textContent=data?.ko||item.meaning;
    part('Tip').textContent=data?.tip||'';
  }
  async function showDrill(index){
    position=(index+drills.length)%drills.length;
    const item=drills[position];
    answer.hidden=true;
    reveal.textContent='정답 확인';
    reveal.setAttribute('aria-expanded','false');
    part('Count').textContent=(position+1)+' / '+drills.length;
    practice.querySelector('.practice-controls').hidden=drills.length<2;
    paintSentence(item,false);
    renderAnswer(item);
    practice.scrollTop=0;
    const data=await details(item.en);
    if(drills[position]!==item||!practice.open)return;
    item.data=data;
    renderAnswer(item);
  }
  start.onclick=()=>{
    if(!drills.length||anyDialogOpen())return;
    showDrill(drills.length-1);
    practice.showModal();
    reveal.focus({preventScroll:true});
  };
  reveal.onclick=()=>{
    const show=answer.hidden;
    paintSentence(drills[position],show);
    answer.hidden=!show;
    reveal.textContent=show?'다시 풀기':'정답 확인';
    reveal.setAttribute('aria-expanded',String(show));
  };
  part('Close').onclick=()=>practice.close();
  part('Previous').onclick=()=>showDrill(position-1);
  part('Next').onclick=()=>showDrill(position+1);
  practice.addEventListener('keydown',event=>{
    if(drills.length>1&&['ArrowLeft','ArrowRight'].includes(event.key)){
      event.preventDefault();
      showDrill(position+(event.key==='ArrowRight'?1:-1));
    }
  });
  practice.addEventListener('close',()=>{
    sentence.replaceChildren();
    part('Meaning').textContent=part('Tip').textContent='';
    answer.hidden=true;
  });
  return {choose,study,details,practiceButton};
})();
