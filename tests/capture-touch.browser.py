"""Tap two words to format without native selection or an editing focus."""
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread

from playwright.sync_api import expect, sync_playwright


class Quiet(SimpleHTTPRequestHandler):
    def log_message(self, *_args):
        pass


def touch_word(page, field, word):
    x, y = field.evaluate("""(field,word) => {
        const walker=document.createTreeWalker(field,NodeFilter.SHOW_TEXT);
        for(let n;n=walker.nextNode();){
            const i=n.data.indexOf(word);
            if(i<0)continue;
            const range=new Range();
            range.setStart(n,i);
            range.setEnd(n,i+word.length);
            const r=range.getBoundingClientRect();
            return [r.left+r.width/2,r.top+r.height/2];
        }
    }""", word)
    page.touchscreen.tap(x, y)


def run(page, url):
    errors = []
    page.on('pageerror', lambda err: errors.append(str(err)))
    page.set_default_timeout(6500)
    page.route('https://**/*', lambda route: route.abort())
    page.goto(url, wait_until='domcontentloaded')
    page.locator('#tabCapture').tap()
    page.wait_for_selector('#cnGroupChips button')
    page.evaluate(r"""async () => {
        const group=(await CaptureStore.listGroups())[0].id;
        await CaptureStore.addSentence(group,{text:'🌱 공무원 시험 준비\n적용 기간 확인'});
        await CaptureStore.addNote(group,'기한,날짜\n공고,오늘');
        await CaptureNotebook.open();
    }""")
    sentence = page.locator('.cn-sentence-text')
    note = page.locator('.cn-note-text')
    bar = page.locator('.cn-format-bar')
    toggle = page.locator('.cn-touch-format')
    toggle.tap()
    expect(toggle).to_have_attribute('aria-pressed', 'true')
    expect(sentence).to_have_attribute('contenteditable', 'false')
    assert sentence.evaluate("""e => getComputedStyle(e).userSelect==='none' &&
        !e.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true}))""")
    touch_word(page, sentence, '시험')
    touch_word(page, sentence, '기간')
    bar.locator('.cn-format-larger').tap()
    bar.locator('.cn-format-bold').tap()
    expect(sentence.locator('.cn-memo-run')).to_have_text('시험 준비\n적용 기간')
    expect(bar.locator('output')).to_have_text('45%')
    page.wait_for_function("""async () => {
        const run=(await CaptureStore.listItems())[0].sentenceRuns?.[0];
        return run?.size===45 && run.bold;
    }""")
    assert page.evaluate("""() => {
        const bar=document.querySelector('.cn-format-bar').getBoundingClientRect();
        const hint=document.querySelector('.cn-touch-hint').getBoundingClientRect();
        return getSelection().isCollapsed && !document.activeElement.isContentEditable &&
          bar.bottom<=hint.top && bar.left>0 && bar.right<innerWidth &&
          hint.bottom<=document.querySelector('#tabBar').getBoundingClientRect().top;
    }""")
    page.keyboard.press('Control+z')
    expect(bar.locator('.cn-format-bold')).to_have_attribute('aria-pressed', 'false')
    page.keyboard.press('Control+y')
    expect(bar.locator('.cn-format-bold')).to_have_attribute('aria-pressed', 'true')
    page.locator('.cn-touch-clear').tap()
    expect(bar).to_be_hidden()
    # Reverse selection on a saved note, then convert only the tapped range.
    touch_word(page, note, '오늘')
    touch_word(page, note, '기한')
    bar.locator('.cn-format-table').tap()
    dialog = page.locator('#cnTableEditor')
    expect(dialog.locator('textarea')).to_have_count(4)
    expect(dialog.locator('select')).to_have_value('comma')
    dialog.locator('select').select_option('line')
    expect(dialog.locator('textarea')).to_have_count(2)
    dialog.locator('select').select_option('comma')
    dialog.locator('button[type=submit]').tap()
    expect(note.locator('td')).to_have_text(['기한', '날짜', '공고', '오늘'])
    page.locator('.cn-touch-done').tap()
    expect(sentence).to_have_attribute('contenteditable', 'false')
    assert sentence.evaluate("""e=>e.dispatchEvent(new MouseEvent('contextmenu',
        {bubbles:true,cancelable:true}))""")
    note.locator('td').first.tap()
    expect(dialog).to_be_hidden()
    note.locator('td').first.tap()
    dialog.locator('.cn-ungrid').tap()
    expect(note.locator('table')).to_have_count(0)
    page.wait_for_function("""async () => !(await CaptureStore.listItems())[1].memoTables""")
    assert note.text_content() == '기한\t날짜\n공고\t오늘'
    sentence.tap()
    expect(sentence).to_have_attribute('contenteditable', 'false')
    sentence.tap()
    expect(sentence).to_have_attribute('contenteditable', 'plaintext-only')
    expect(sentence).to_be_focused()
    # The native selection toolbar also offers the switch, even deep in a note.
    sentence.evaluate('e => getSelection().selectAllChildren(e)')
    bar.locator('.cn-format-touch').tap()
    expect(toggle).to_have_attribute('aria-pressed', 'true')
    expect(bar.locator('.cn-format-larger')).to_be_visible()
    assert page.evaluate('getSelection().isCollapsed')
    expect(sentence).not_to_be_focused()
    page.keyboard.press('Escape')
    page.locator('.cn-menu-trigger').first.tap()
    page.locator('.cn-menu-button[data-action=touch-format]').first.tap()
    expect(toggle).to_have_attribute('aria-pressed', 'true')
    page.keyboard.press('Escape')
    expect(toggle).to_have_attribute('aria-pressed', 'false')
    assert not errors, errors


if __name__ == '__main__':
    root = Path(__file__).resolve().parents[1]
    with ThreadingHTTPServer(('127.0.0.1', 0), partial(Quiet, directory=str(root))) as server:
        Thread(target=server.serve_forever, daemon=True).start()
        with sync_playwright() as p:
            browser = p.chromium.launch(executable_path='/usr/bin/chromium', args=['--no-sandbox'])
            for width in [320, 750]:
                page = browser.new_page(viewport={'width': width, 'height': 800}, has_touch=True,
                                        is_mobile=True, service_workers='block')
                run(page, f'http://127.0.0.1:{server.server_port}/')
                page.close()
            browser.close()
        server.shutdown()
    print('Capture touch selection, formatting, table conversion and native editing passed.')
