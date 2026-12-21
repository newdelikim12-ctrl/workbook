"""Check cross-deck search, multiline edits and unsaved list-study drafts."""
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread

from playwright.sync_api import expect, sync_playwright


ROOT = Path(__file__).resolve().parents[1]
EXAMPLE = 'Line one.\nLine two.'


class Quiet(SimpleHTTPRequestHandler):
    def log_message(self, *_args):
        pass


def check_search(page, field, results):
    query = page.locator(field)
    box = page.locator(results)
    query.fill('artist')
    expect(box.locator('.gs-row')).to_have_count(30)
    expect(box.locator('.gs-none')).to_have_count(0)
    for term in ('ART', '예술'):
        query.fill(term)
        expect(box.locator('.gs-eng').first).to_have_text('art')
        expect(box.locator('.gs-row')).to_have_count(30)
        expect(box.locator('.gs-none')).to_contain_text('30개')
    query.fill('')


def add_line(page, field):
    expect(field).to_have_value(EXAMPLE)
    field.focus()
    field.evaluate('el => el.setSelectionRange(el.value.length, el.value.length)')
    field.press('Enter')
    page.keyboard.insert_text('Line three.')
    expect(field).to_have_value(EXAMPLE + '\nLine three.')
    assert page.evaluate('words[0].example') == [EXAMPLE, 'Other.']


def run(context, base):
    context.route('**/*', lambda route: route.continue_() if route.request.url.startswith(base)
                  else route.abort())
    context.add_init_script(r"""if (!localStorage.getItem('decks')) {
        localStorage.setItem('soundOn','0');
        localStorage.setItem('activeDeckId','a');
        localStorage.setItem('decks',JSON.stringify([
            {id:'a',name:'첫 단어장',words:[
                {eng:'first',kor:'첫',example:['Line one.\nLine two.', 'Other.']},
                ...Array.from({length:30},(_,i)=>({eng:'artist'+i,kor:'예술가'+i}))
            ]},
            {id:'b',name:'다음 단어장',words:[{eng:'art',kor:'예술'}]}
        ]));
    }""")
    page = context.new_page()
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    page.goto(base, wait_until='load')
    check_search(page, '#gSearch', '#gSearchResults')

    # Editing just the meaning must not join the lines of the first example.
    page.get_by_role('heading', name='전체 단어').click()
    page.evaluate('startEdit(0)')
    example = page.locator('#editEx')
    add_line(page, example)
    example.fill(EXAMPLE)
    page.locator('#editKor').fill('처음')
    page.evaluate('saveEdit(0)')
    page.reload(wait_until='load')
    assert page.evaluate('[words[0].kor,words[0].example]') == ['처음', [EXAMPLE, 'Other.']]

    page.locator('#tabList').click()
    page.locator('#lsSearchFab').click()
    check_search(page, '#lsGSearch', '#lsSearchResults')
    page.evaluate('lsToggleSearch(false)')
    first = page.locator('#lsList .ls-row[data-i="0"]')
    assert first.locator('.ls-ex').first.evaluate('el => getComputedStyle(el).whiteSpace') == 'pre-wrap'
    first.get_by_role('button', name='단어 수정').click()
    draft = page.locator('#lsEditEx')
    add_line(page, draft)
    page.locator('#lsEditKor').fill('맨 처음')
    page.evaluate("window.draftField = document.querySelector('#lsEditEx')")

    # Revealing another word updates progress without rebuilding the edited row.
    second = page.locator('#lsList .ls-row[data-i="1"]')
    second.locator('.kor-mean').click()
    expect(second.locator('.kor-mean.peek')).to_be_visible()
    expect(second.get_by_role('button', name='학습취소')).to_be_visible()
    expect(page.locator('#lsCntMastered')).to_have_text('1')
    expect(page.locator('#lsProg')).to_have_text('1 / 31 (3%)')
    assert draft.evaluate('el => el === window.draftField')
    expect(draft).to_have_value(EXAMPLE + '\nLine three.')
    expect(page.locator('#lsEditKor')).to_have_value('맨 처음')
    first.get_by_role('button', name='저장').click()
    page.reload(wait_until='load')
    assert page.evaluate('words[0].example') == [EXAMPLE + '\nLine three.', 'Other.']
    assert page.evaluate('words[0].kor') == '맨 처음'
    assert page.evaluate('words[1].mastered')
    assert not errors, errors


def main():
    with ThreadingHTTPServer(('127.0.0.1', 0), partial(Quiet, directory=str(ROOT))) as server:
        Thread(target=server.serve_forever, daemon=True).start()
        try:
            with sync_playwright() as p:
                browser = p.chromium.launch(executable_path='/usr/bin/chromium', args=['--no-sandbox'])
                with browser.new_context(service_workers='block', is_mobile=True, has_touch=True,
                                         viewport={'width': 390, 'height': 844}) as context:
                    run(context, f'http://127.0.0.1:{server.server_port}/')
                browser.close()
        finally:
            server.shutdown()
    print('Cross-deck search, multiline edits, list-study drafts and progress passed.')


if __name__ == '__main__':
    main()
