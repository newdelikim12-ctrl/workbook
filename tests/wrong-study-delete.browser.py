"""Wrong-notebook learning controls preserve words and archive buttons move them."""
from functools import partial
from http.server import SimpleHTTPRequestHandler,ThreadingHTTPServer
from pathlib import Path
from threading import Thread
import json
import os
from playwright.sync_api import sync_playwright

ROOT=Path(__file__).resolve().parents[1]
DECKS=[
    {'id':'ordinary','name':'원본 단어장','words':[{'eng':'cat','kor':'원본 고양이','wrong':True,'mastered':True,
      'example':['Original example.','Another original.'],'note':[{'eng':'kitten','kor':'남겨 둘 원본 메모'}],'custom':7}],'stats':{'correct':9},'dupes':[]},
    {'id':'deck_wrong_review','name':'다시 볼 단어','words':[
      {'eng':'cat','kor':'오답 복사본','example':['Review example.'],'note':'지울 복사본 메모'},
      {'eng':'dog','kor':'다음 학습 단어','example':['Dog example.'],'note':'다음 단어 메모'},
      {'eng':'bird','kor':'이미 외운 단어','mastered':True}],'stats':{'correct':2},'dupes':[]},
    {'id':'otherwrong','name':'다른 복습장','kind':'wrong','words':[{'eng':'cat','kor':'다른 오답 복사본','note':'별도 보존 메모'}],'stats':{},'dupes':[]}
]


class Quiet(SimpleHTTPRequestHandler):
    def log_message(self,*_args):pass


def assert_no_confirmation(page):
    assert not page.locator('#confirmBack').evaluate('(node)=>node.classList.contains("show")')


def run(browser,base,width):
    context=browser.new_context(viewport={'width':width,'height':844},is_mobile=width<600,has_touch=width<600,service_workers='block')
    page=context.new_page();errors=[];page.on('pageerror',lambda error:errors.append(str(error)));page.on('dialog',lambda dialog:dialog.dismiss())
    page.goto(base,wait_until='domcontentloaded')
    page.evaluate("""decks=>{localStorage.setItem('decks',JSON.stringify(decks));localStorage.setItem('activeDeckId','deck_wrong_review');
      localStorage.setItem('wrongDeckId','deck_wrong_review');localStorage.setItem('activeTab','study');localStorage.setItem('soundOn','0');}""",DECKS)
    page.reload(wait_until='domcontentloaded');page.evaluate('flushDecks();lsOpenInStudy(0)')
    original=page.evaluate('JSON.stringify(decks[0])');other=page.evaluate('JSON.stringify(decks[2])')
    assert page.locator('#front').inner_text()=='cat'
    learn=page.locator('#cardNextBtn');card_archive=page.locator('#cardArchiveBtn')
    assert learn.inner_text()=='학습' and card_archive.inner_text()=='보관'
    for button in [learn,card_archive]:
        assert button.evaluate('(e)=>e.scrollWidth<=e.clientWidth+1&&e.getBoundingClientRect().height>=44')
    if os.environ.get('WORD_STUDY_SCREENSHOTS'):
        directory=Path(os.environ['WORD_STUDY_SCREENSHOTS']);directory.mkdir(parents=True,exist_ok=True)
        page.screenshot(path=str(directory/f'wrong-study-delete-{width}.png'))
    # Learning keeps the word in the deck and advances to an eligible card.
    learn.click();assert_no_confirmation(page)
    assert page.locator('#front').inner_text()=='dog'
    assert page.evaluate('words.length===3&&words[0].mastered&&getWrongArchiveEntries().length===0')
    page.keyboard.press('ArrowLeft')
    assert page.locator('#front').inner_text()=='cat'
    # The single-word action archives immediately; recovery stays in the archive.
    before=page.evaluate("localStorage.getItem('decks')")
    card_archive.click();assert_no_confirmation(page)
    assert page.evaluate("localStorage.getItem('decks')")!=before
    assert page.locator('#front').inner_text()=='dog'
    assert page.evaluate('words.map(w=>w.eng)')==['dog','bird']
    assert page.evaluate('getWrongArchiveEntries().length')==1
    assert page.evaluate('getWrongArchiveEntries()[0].word.note')=='지울 복사본 메모'
    assert page.evaluate('JSON.stringify(decks[0])')==original and page.evaluate('JSON.stringify(decks[2])')==other
    # A quota failure leaves the current card and exact in-memory array intact.
    before=page.evaluate("localStorage.getItem('decks')")
    page.evaluate("""()=>{window.studyWords=words;window.studyWrite=Storage.prototype.setItem;
      Storage.prototype.setItem=function(key,value){if(key==='decks')throw Error('quota');return studyWrite.call(this,key,value);};}""")
    card_archive.click();assert_no_confirmation(page)
    assert page.locator('#front').inner_text()=='dog' and page.evaluate('words===studyWords')
    assert page.evaluate("localStorage.getItem('decks')")==before
    page.evaluate('()=>{Storage.prototype.setItem=studyWrite;}')
    card_archive.click();assert_no_confirmation(page)
    assert page.evaluate('words.map(w=>w.eng)')==['bird']
    assert page.evaluate('currentIndex')==-1 and not page.locator('#cardActions').is_visible()
    # The mastered row is removable without navigating to another notebook.
    page.locator('#tabList').click()
    row=page.locator('#lsList .ls-row');assert row.count()==1
    archive=row.locator('[data-action=delete-wrong-word]')
    assert archive.inner_text()=='보관'
    archive.click();assert_no_confirmation(page)
    assert page.evaluate('words.length')==0 and page.evaluate('activeDeckId')=='deck_wrong_review'
    assert page.evaluate('JSON.stringify(decks[0])')==original and page.evaluate('JSON.stringify(decks[2])')==other
    # Additional kind-marked wrong notebooks get the same immediate action.
    page.evaluate("switchDeck('otherwrong','study')")
    if not page.locator('#allWords').evaluate('(e)=>e.classList.contains("open")'):
        page.locator('h3').filter(has_text='전체 단어').click()
    page.locator('#allWordsTools summary').click()
    archive=page.locator('#allWordsList .wl-row [data-action=delete-wrong-word]')
    assert archive.inner_text()=='보관'
    archive.click();assert_no_confirmation(page)
    assert page.evaluate('words.length')==0 and page.evaluate('JSON.stringify(decks[0])')==original
    page.reload(wait_until='domcontentloaded')
    assert page.evaluate('decks.find(d=>d.id==="deck_wrong_review").words.length')==0
    assert page.evaluate('decks.find(d=>d.id==="otherwrong").words.length')==0
    assert page.evaluate('getWrongArchiveEntries().length')==4
    assert page.evaluate('JSON.stringify(decks[0])')==original
    # Ordinary originals, even when marked wrong, have no new delete action.
    page.evaluate("switchDeck('ordinary','study');lsOpenInStudy(0)")
    assert learn.inner_text()=='✓ 학습완료' and not card_archive.is_visible()
    assert page.locator('[data-action=delete-wrong-word]').count()==0
    before=page.evaluate("localStorage.getItem('decks')");page.evaluate('deleteWrongStudyWord(0)')
    assert not page.locator('#confirmBack').evaluate('(e)=>e.classList.contains("show")')
    assert page.evaluate("localStorage.getItem('decks')")==before and page.evaluate('JSON.stringify(decks[0])')==original
    assert page.evaluate('document.documentElement.scrollWidth<=innerWidth') and not errors,errors
    context.close();return {'width':width,'separateLearningAndArchive':True,'cardAndListDelete':True,'immediateWithoutConfirmation':True,'nextEligibleCard':True,'quotaRollback':True,
      'onlySelectedWrongNotebook':True,'originalNotesAndExamplesPreserved':True,'reload':True,'errors':errors}


def keyboard_and_swipes(browser,base):
    with browser.new_context(viewport={'width':390,'height':844},has_touch=True,service_workers='block') as context:
        page=context.new_page();errors=[]
        page.on('pageerror',lambda error:errors.append(str(error)))
        page.on('dialog',lambda dialog:dialog.dismiss())
        page.add_init_script("""if (!localStorage.getItem('decks')) {
          const word=(eng)=>({eng,kor:'뜻',wrongResult:null});
          localStorage.setItem('soundOn','0');
          localStorage.setItem('activeDeckId','ordinary');
          localStorage.setItem('decks',JSON.stringify([
            {id:'ordinary',name:'일반',words:[word('constructor')]},
            {id:'review',kind:'wrong',name:'오답',words:['alpha','beta','gamma','delta','epsilon','zeta'].map(word)},
            {id:'another',kind:'wrong',name:'다른 오답',words:[{...word('other'),wrong:true},{...word('review-next'),wrong:true}]}
          ]));
        }""")
        page.goto(base,wait_until='domcontentloaded')
        page.evaluate("randomMode('all');randomMode('wrong')")
        assert page.evaluate("lastMode==='all'&&localStorage.getItem('lastMode')==='all'&&currentIndex===0")
        direction=page.locator('#cardDirBtn')
        direction.focus();page.keyboard.press('Enter')
        assert page.evaluate("cardDir==='k2e'&&currentIndex===0&&!document.getElementById('card').classList.contains('revealed')")
        page.keyboard.press('Space')
        assert page.evaluate("cardDir==='e2k'&&currentIndex===0")
        page.evaluate('document.activeElement.blur()');page.keyboard.press('Enter')
        assert page.locator('#card').evaluate("el=>el.classList.contains('revealed')")

        page.evaluate("getExamples=async ()=>[{en:'First example.'},{en:'Second example.'}];openWordEditor()")
        example=page.locator('#wordEditExRows textarea')
        fill=page.locator('#wordEditExRows button[title="예문 자동으로 가져오기"]')
        fill.click();assert example.input_value()=='First example.'
        fill.click();assert example.input_value()=='Second example.'
        page.evaluate('closeWordEditor(false);document.activeElement.blur()')
        page.keyboard.press('ArrowRight')
        assert page.evaluate("words[0].mastered&&words[0].wrongResult===null")
        page.evaluate('del(0)')
        page.locator('#confirmBack.show .cf-cancel').focus();page.keyboard.press('Enter')
        assert_no_confirmation(page)
        assert page.evaluate('words.length')==1

        page.evaluate("""()=>{
          window.testSwipe=(selector)=>{
            const element=document.querySelector(selector);
            for (const [type,x] of [['touchstart',225],['touchmove',65],['touchend',65]]) {
              const coordinates=[{clientX:x,clientY:120}];
              const event=new Event(type,{bubbles:true,cancelable:true});
              Object.defineProperties(event,{touches:{value:coordinates},changedTouches:{value:coordinates}});
              element.dispatchEvent(event);
            }
          };
          Math.random=()=>0;
          switchDeck('review','study');lsOpenInStudy(0);document.activeElement.blur();
        }""")
        page.keyboard.press('ArrowRight')
        assert page.locator('#front').inner_text()=='beta'
        assert page.evaluate('words.length===6&&words[0].mastered&&getWrongArchiveEntries().length===0')
        page.evaluate("testSwipe('#card')")
        assert page.locator('#front').inner_text()=='gamma'
        assert page.evaluate('words.length===6&&words[1].mastered&&getWrongArchiveEntries().length===0')
        page.keyboard.press('ArrowLeft')
        assert page.locator('#front').inner_text()=='beta'
        page.keyboard.press('Backspace')
        assert page.evaluate('words[0].mastered&&!words[1].mastered')
        page.keyboard.press('ArrowRight')
        assert page.locator('#front').inner_text()!='beta'
        assert page.evaluate('words[1].mastered')

        page.evaluate("""showTab('list');testSwipe('.ls-row[data-i="0"]');testSwipe('.ls-row[data-i="1"]')""")
        # The old row swipe waited for its animation before archiving the word.
        page.wait_for_timeout(200)
        assert page.evaluate('words.map(w=>w.eng)')==['alpha','beta','gamma','delta','epsilon','zeta']
        assert page.evaluate("localStorage.getItem('activeTab')==='list'&&getWrongArchiveEntries().length===0")

        page.evaluate("switchDeck('another','study');randomMode('wrong');document.activeElement.blur()")
        assert page.locator('#front').inner_text()=='other'
        page.keyboard.press('ArrowRight')
        assert page.locator('#front').inner_text()=='review-next'
        assert page.evaluate("words.length===2&&words[0].wrongResult==='correct'&&getWrongArchiveEntries().length===0")
        page.reload(wait_until='domcontentloaded')
        assert page.evaluate("decks.find(d=>d.id==='review').words.slice(0,2).every(w=>w.mastered)")
        assert page.evaluate("decks.find(d=>d.id==='another').words[0].wrongResult==='correct'")
        assert not errors,errors
    return {'focusedControls':True,'cancelWithEnter':True,'emptyWrongMode':True,'exampleCycle':True,
            'completionShortcutsPreserveWords':True,'completionUndo':True,'listSwipePreservesWords':True,
            'wrongReviewCompletion':True,'completionSurvivesReload':True}


def main():
    server=ThreadingHTTPServer(('127.0.0.1',0),partial(Quiet,directory=str(ROOT)));Thread(target=server.serve_forever,daemon=True).start()
    try:
        with sync_playwright() as p:
            browser=p.chromium.launch(executable_path='/usr/bin/chromium',headless=True,args=['--no-sandbox','--disable-dev-shm-usage'])
            base=f'http://127.0.0.1:{server.server_address[1]}/'
            result=[run(browser,base,width) for width in [320,390,1280]]
            result.append(keyboard_and_swipes(browser,base));browser.close()
        print(json.dumps(result,ensure_ascii=False))
    finally:server.shutdown();server.server_close()


if __name__=='__main__':main()
