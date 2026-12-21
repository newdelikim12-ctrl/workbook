// Optional online lookup. Opening the chooser never submits a word.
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
      if(/[<>\t\r\n]/.test(en+author)||en.length>135||!/[.!?]$/.test(en)||
         /\b(?:fuck\w*|shit\w*|bitch\w*|porn\w*|sex\w*|rape|racist|suicide)\b/i.test(en))continue;
      const count=en.split(/\s+/).length;
      if(count<3||count>15||saved.has(exampleKey(en)))continue;
      const id=String(row.id);
      lines.push([id,author,en].join('\t'));
      sources.set(id,{id,en,author,license:row.license});
    }
    // Use the same whole-word matching, inflections and sentence preferences offline and online.
    return rankExamples(lines.join('\n'),query).map(row=>sources.get(row.id));
  }

  function choose(word,previous,editing=false){
    const query=word.trim().normalize('NFKC').replace(/[’‘]/g,"'").replace(/[‐‑]/g,'-').replace(/ +/g,' ');
    if(!/^[a-zA-Z]+(?:[' -][a-zA-Z]+)*$/.test(query)||query.length>72||query.split(' ').length>8){
      showToast('영어 단어나 짧은 표현으로 검색해 주세요.');
      return null;
    }
    if(!navigator.onLine){
      showToast('내장 예문이 없어요. 연결 후 다시 시도해 주세요.');
      return null;
    }
    if(dialog.open)return null;
    const saved=new Set(previous.map(exampleKey));
    return new Promise(resolve=>{
      let controller=null,selected=null,results=[],index=0,closed=false;
      term.textContent=query;
      status.textContent='추가할 내장 예문이 없어요. 온라인 검색을 누르면 위 영어 표현만 Tatoeba에 전송합니다.';
      text.hidden=credit.hidden=next.hidden=save.hidden=true;
      search.hidden=search.disabled=false;
      search.textContent='온라인 검색';
      cancel.textContent='취소';
      save.textContent=editing?'입력란에 넣기':'예문 추가';
      function preview(){
        const item=results[index];
        status.textContent='예문 '+(index+1)+' / '+results.length;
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
          word_count:'3-15',is_orphan:'no',is_unapproved:'no',limit:10,showtrans:'none'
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
      dialog.showModal();
    });
  }
  return {choose};
})();
