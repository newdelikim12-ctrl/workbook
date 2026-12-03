"""Core learning, deck actions, and search with isolated Chromium storage."""
from functools import partial
from http.server import SimpleHTTPRequestHandler,ThreadingHTTPServer
from pathlib import Path
from threading import Thread
from urllib.parse import quote
import json
from playwright.sync_api import expect, sync_playwright
ROOT=Path(__file__).resolve().parents[1]
class Quiet(SimpleHTTPRequestHandler):
    def log_message(self,*args): pass

def check_external_search(page, input_id, results_id):
    field = page.locator(input_id)
    results = page.locator(results_id)
    links = results.locator('.gs-links a')
    for typed, query in [('  FISH  ', 'fish'), ('missing', 'missing'), ('없는 단어 & 예문?', '없는 단어 & 예문?')]:
        field.fill(typed)
        expect(links).to_have_text(['네이버 사전', '구글 검색'])
        expect(links.nth(0)).to_have_attribute('href', 'https://en.dict.naver.com/#/search?query=' + quote(query, safe=''))
        expect(links.nth(1)).to_have_attribute('href', 'https://www.google.com/search?q=' + quote(query + ' 뜻', safe=''))
        expect(results.get_by_role('button', name='사전에서 찾기')).to_have_count(0)
        if query == 'fish':
            row = results.locator('.gs-row')
            expect(row.get_by_title('영어 단어 복사')).to_have_text('fish')
            expect(row.get_by_title('뜻 복사')).to_have_text('물고기')
        else:
            expect(results.locator('.gs-none')).to_contain_text('모든 단어장에서 찾지 못했어요')
            expect(results.locator('.gs-row')).to_have_count(0)
    page.locator(input_id + ' + .clear-x').click()
    expect(field).to_have_value('')
    expect(results).to_be_hidden()

def find_bow_results(page, input_id, results_id):
    page.locator(input_id).fill('bow')
    rows = page.locator(results_id).locator('.gs-row')
    expect(rows.get_by_title('뜻 복사')).to_have_text(['활', '인사'])
    return rows

def check_clear_fields(page):
    sheet_panel = page.locator('.source-panel').filter(has=page.locator('#sheetUrl'))
    sheet_panel.locator('summary').click()
    sheet_url = sheet_panel.locator('#sheetUrl')
    sheet_url.fill('시트 링크 초안')
    sheet_clear = sheet_panel.locator('#sheetUrl + .clear-x')
    expect(sheet_clear).to_have_attribute('tabindex', '-1')
    page.keyboard.press('Tab')
    expect(sheet_panel.get_by_role('button', name='시트 목록 불러오기')).to_be_focused()
    page.keyboard.press('Shift+Tab')
    expect(sheet_url).to_be_focused()
    sheet_clear.click()
    expect(sheet_url).to_have_value('')
    sheet_panel.locator('summary').click()

    page.locator('#rangeFrom').fill('1')
    page.locator('#rangeFrom + .clear-x').click()
    expect(page.locator('#rangeFrom')).to_have_value('')

    page.get_by_role('heading', name='단어 추가').click()
    example = page.locator('#bulkRows .bulkEx').first
    for field in page.locator('#bulkRows .row').first.locator('textarea, input').all():
        text_width = field.evaluate('''el => {
            const style = getComputedStyle(el);
            return el.clientWidth - parseFloat(style.paddingInlineStart) - parseFloat(style.paddingInlineEnd);
        }''')
        assert text_width >= 48
    example.fill('예문 초안')
    page.locator('#bulkRows .bulkEx + .clear-x').first.click()
    expect(example).to_have_value('')
    expect(page.locator('#bulkRows .row')).to_have_count(3)
    page.get_by_role('heading', name='단어 추가').click()

    page.evaluate('lsOpenInStudy(0);openWordEditor(false)')
    word_edit_eng = page.locator('#wordEditEng')
    word_edit_clear = page.locator('#wordEditEng + .clear-x')
    expect(word_edit_eng).to_be_focused()
    expect(word_edit_clear).to_have_attribute('tabindex', '-1')
    page.keyboard.press('Tab')
    expect(page.locator('#wordEditKor')).to_be_focused()
    page.keyboard.press('Shift+Tab')
    expect(word_edit_eng).to_be_focused()
    word_edit_clear.click()
    expect(word_edit_eng).to_have_value('')
    expect(word_edit_eng).to_be_focused()
    expect(page.locator('#wordEditBack')).to_be_visible()
    expect(page.locator('#wordEditKor')).to_have_value('고양이')
    assert page.evaluate('words[0].eng') == 'cat'
    page.keyboard.press('Escape')

    page.evaluate('openNoteEditor()')
    note_row = page.locator('#noteRows .note-row')
    note_row.locator('textarea + .clear-x').first.click()
    expect(note_row.locator('textarea').nth(0)).to_have_value('')
    expect(note_row.locator('textarea').nth(1)).to_have_value('직접 메모')
    page.keyboard.press('Escape')

def check_all_words_tools(page):
    heading = page.get_by_role('heading', name='전체 단어')
    heading.click()
    section = page.locator('#allWords')
    menu = section.locator('#allWordsTools')
    summary = menu.locator('summary')
    search = menu.locator('#searchBox')
    english = section.locator('#allWordsList .wl-eng')
    actions = section.locator('#allWordsList .wl-actions').first
    jumps = section.locator('.list-jump-btns button')
    expect(summary).to_contain_text('목록 메뉴')
    expect(menu).to_have_js_property('open', False)
    expect(english).to_have_text(['cat', 'dog'])
    expect(jumps).to_have_text(['처음', '중간', '끝'])
    expect(search).to_be_hidden()
    expect(actions).to_be_hidden()
    expect(menu.locator('.list-scroll-btns')).to_be_hidden()
    word_list = section.locator('#allWordsList')
    word_list.evaluate("list => list.style.maxHeight = '44px'")
    jumps.filter(has_text='끝').click()
    page.wait_for_function("document.querySelector('#allWordsList').scrollTop > 0")
    jumps.filter(has_text='처음').click()
    page.wait_for_function("document.querySelector('#allWordsList').scrollTop === 0")
    word_list.evaluate("list => list.style.removeProperty('max-height')")

    summary.press('Enter')
    expect(search).to_be_visible()
    expect(actions).to_be_visible()
    expect(menu.locator('.list-scroll-btns')).to_be_visible()
    search.fill('dog')
    expect(english).to_have_text(['dog'])
    summary.press('Space')
    page.evaluate('render()')
    expect(menu).to_have_js_property('open', False)
    expect(english).to_have_text(['dog'])
    expect(actions).to_be_hidden()
    summary.click()
    expect(search).to_have_value('dog')
    menu.locator('#searchBox + .clear-x').click()
    expect(english).to_have_text(['cat', 'dog'])

    actions.locator('button[onclick^="startEdit("]').click()
    expect(section.locator('#editEng + .clear-x')).to_have_attribute('tabindex', '-1')
    section.locator('#editEng').fill('temporary edit')
    summary.click()
    expect(section.locator('#editEng')).to_have_value('temporary edit')
    expect(section.get_by_role('button', name='💾 저장', exact=True)).to_be_visible()
    section.get_by_role('button', name='↩️ 취소', exact=True).click()
    expect(english).to_have_text(['cat', 'dog'])
    expect(actions).to_be_hidden()
    heading.click()

def main():
    server=ThreadingHTTPServer(('127.0.0.1',0),partial(Quiet,directory=str(ROOT)))
    Thread(target=server.serve_forever,daemon=True).start()
    try:
        with sync_playwright() as p:
            browser=p.chromium.launch(executable_path='/usr/bin/chromium',headless=True,args=['--no-sandbox','--disable-dev-shm-usage'])
            results=[]
            for width in [320,390,1280]:
                context=browser.new_context(viewport={'width':width,'height':900},service_workers='block')
                context.add_init_script("""if(!localStorage.getItem('core-seed')){
                  localStorage.setItem('decks',JSON.stringify([{id:'a',name:'A',words:[{eng:'cat',kor:'고양이',example:['Keep.'],note:[{eng:'kitten',kor:'직접 메모'}],custom:7},{eng:'dog',kor:'개'}],stats:{correct:3},dupes:[]},{id:'b',name:'B',words:[{eng:'fish',kor:'물고기'},{eng:'bow',kor:'활'},{eng:'bow',kor:'인사'}],stats:{},dupes:[]}]));
                  localStorage.setItem('activeDeckId','a');localStorage.setItem('soundOn','0');localStorage.setItem('autoSpeak','0');localStorage.setItem('core-seed','1');}
                """)
                page=context.new_page();errors=[];page.on('pageerror',lambda e:errors.append(str(e)));page.on('dialog',lambda d:d.accept())
                page.goto(f'http://127.0.0.1:{server.server_address[1]}/',wait_until='domcontentloaded')
                page.wait_for_function('!!window.WrongArchive && !!window.CaptureNotebook')
                check_clear_fields(page)
                check_all_words_tools(page)
                check_external_search(page, '#gSearch', '#gSearchResults')
                rows = find_bow_results(page, '#gSearch', '#gSearchResults')
                rows.filter(has_text='인사').locator('.gs-deck').click()
                expect(page.locator('#front')).to_have_text('bow')
                expect(page.locator('#back')).to_have_text('인사')
                assert page.evaluate('activeDeckId === "b"')
                page.locator('#gSearch').fill('')
                expect(page.locator('#gSearchResults')).to_be_hidden()
                page.locator('#tabList').click()
                page.locator('#lsSearchFab').click()
                check_external_search(page, '#lsGSearch', '#lsSearchResults')
                rows = find_bow_results(page, '#lsGSearch', '#lsSearchResults')
                page.evaluate('() => { [words[1], words[2]] = [words[2], words[1]]; }')
                rows.filter(has_text='활').locator('.gs-deck').click()
                expect(page.locator('#back')).to_have_text('활')
                assert page.evaluate('currentIndex === 2')
                page.locator('#recentDecksBar [data-id="a"]').click()
                original=page.evaluate('JSON.stringify(decks[0].words)')
                page.evaluate("""()=>{flushDecks();window.coreSet=Storage.prototype.setItem;Storage.prototype.setItem=function(k,v){if(k==='decks')throw new DOMException('full','QuotaExceededError');return coreSet.call(this,k,v);};lsOpenInStudy(0);autoPlay=true;nextCard();}""")
                assert page.evaluate('JSON.stringify(decks[0].words)')==original
                assert page.evaluate('currentIndex===0&&!autoPlay')
                assert '자동재생 중' not in page.locator('#autoPlayBtn').inner_text()
                page.evaluate('markWrong(0);del(0)');page.locator('#confirmBack.show .cf-ok').click()
                assert page.evaluate('decks.length===2&&words.length===2')
                page.evaluate('deleteDeck("b")');page.locator('#confirmBack.show .cf-ok').click()
                assert page.evaluate('decks.length===2&&activeDeckId==="a"')
                page.evaluate('Storage.prototype.setItem=coreSet;markWrong(0)')
                assert page.evaluate('decks.length===3&&decks.find(d=>d.kind==="wrong").words[0].custom===7')
                page.reload(wait_until='domcontentloaded')
                assert page.evaluate('words[0].wrong&&words[0].note[0].kor==="직접 메모"')
                deck_dialog=page.locator('#deckNameDialog')
                deck_name=deck_dialog.get_by_role('textbox',name='단어장 이름')
                clear_name=deck_dialog.locator('#deckNameInput + .clear-x')
                page.evaluate('()=>{window.coreNow=Date.now;Date.now=()=>1234;}')
                for deck_index in range(2):
                    page.locator('#tabDecks').click()
                    page.get_by_role('button',name='새 단어장 만들기').click()
                    expect(deck_dialog).to_be_visible()
                    expect(deck_name).to_be_focused()
                    if deck_index==0:
                        deck_name.fill('Temporary name')
                        clear_name.click()
                        expect(deck_name).to_have_value('')
                        deck_dialog.get_by_role('button',name='만들기',exact=True).click()
                        expect(deck_dialog.get_by_role('alert')).to_have_text('단어장 이름을 입력해 주세요.')
                    deck_name.fill('  Audit deck  ')
                    deck_name.press('Enter')
                    expect(deck_dialog).to_be_hidden()
                page.evaluate('Date.now=coreNow')
                assert page.evaluate('decks.length===5&&new Set(decks.map(d=>d.id)).size===5')
                created=page.evaluate('activeDeckId')
                page.locator('#tabDecks').click()
                rename=page.locator(f'.deck-card[data-id="{created}"]').get_by_role('button',name='단어장 이름 변경')
                rename.click()
                expect(deck_name).to_have_value('Audit deck')
                clear_name.click()
                expect(deck_name).to_have_value('')
                deck_name.press('Escape')
                expect(deck_dialog).to_be_hidden()
                rename.click()
                expect(deck_name).to_have_value('Audit deck')
                deck_name.fill('Renamed deck')
                deck_dialog.get_by_role('button',name='변경',exact=True).click()
                expect(deck_dialog).to_be_hidden()
                expect(rename).to_be_focused()
                assert page.evaluate('decks.find(d=>d.id===activeDeckId).name==="Renamed deck"')
                page.locator('#tabStudy').click()
                page.evaluate('id=>deleteDeck(id)',created);page.locator('#confirmBack.show .cf-ok').click()
                assert page.evaluate('decks.length===4&&activeDeckId==="a"&&words.length===2')
                assert page.locator('#front').inner_text()=='단어를 선택하세요'
                page.evaluate('del(0);words[0].kor="Changed after confirmation"');page.locator('#confirmBack.show .cf-ok').click()
                assert page.evaluate('words.length===2')
                page.evaluate('del(0)');page.locator('#confirmBack.show .cf-ok').click()
                assert page.evaluate('words.length===1&&words[0].eng==="dog"')
                page.reload(wait_until='domcontentloaded')
                assert page.evaluate('words.length===1&&words[0].eng==="dog"&&decks[1].words[0].eng==="fish"')
                assert page.evaluate('document.documentElement.scrollWidth<=innerWidth+1')
                assert not errors,errors
                results.append({'width':width,'allWordsTools':True,'twoProviderSearch':True,'exactSearchResult':True,'failedLearningAndDeletionRollback':True,'autoplayStops':True,'wrongCopyPreserved':True,'uniqueDeckIDs':True,'deckDeleteAndSwitch':True,'exactConfirmedWord':True,'reload':True,'errors':errors})
                context.close()
            browser.close();print(json.dumps({'passed':True,'cases':results}))
    finally:
        server.shutdown();server.server_close()
if __name__=='__main__':main()
