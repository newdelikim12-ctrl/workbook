"""Exercise study saves when mobile browser storage fails after a successful load."""
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread

from playwright.sync_api import expect, sync_playwright


class Quiet(SimpleHTTPRequestHandler):
    def log_message(self, *_args):
        pass


def run(page):
    page.evaluate("""() => {
        Math.random = () => 0;
        const {getItem, setItem} = Storage.prototype;
        window.readDisk = () => getItem.call(localStorage, 'decks');
        window.fault = {read:0, write:0};
        for (const [op, method] of [['read', getItem], ['write', setItem]]) {
            Storage.prototype[op==='read'?'getItem':'setItem'] = function(key, ...args) {
                if (this===localStorage && key==='decks' && fault[op]>0) {
                    fault[op]--;
                    throw new DOMException('Simulated failure', fault.quota?'QuotaExceededError':'UnknownError');
                }
                return method.call(this, key, ...args);
            };
        }
    }""")
    card = page.locator('#front')
    done = page.locator('#cardNextBtn')
    notice = page.locator('#storageNotice')
    page.keyboard.press('q')
    expect(card).to_have_text('ant')
    original = page.evaluate('words')

    # A transient read or write error should not require a second tap.
    for operation, next_word in [('read', 'bear'), ('write', 'cat')]:
        page.evaluate('op => fault[op]=1', operation)
        done.tap()
        expect(card).to_have_text(next_word)
        assert page.evaluate('op => fault[op]===0', operation)
        expect(notice).to_be_hidden()
        assert not page.locator('#toast.show').count()

    def check_failure(word, before):
        expect(card).to_have_text(word)
        expect(notice).to_be_visible()
        expect(page.locator('#storageNoticeRefresh')).to_be_hidden()
        assert not page.locator('#toast.show').count()
        assert page.evaluate('!words[currentIndex].mastered')
        assert page.evaluate('readDisk()') == before
        assert page.evaluate("!Object.keys(localStorage).some(key=>key.startsWith('workbook.unsaved.'))")

    # A failed foreground read must not be mistaken for a different window's save.
    before = page.evaluate('readDisk()')
    page.evaluate("""() => {
        fault.read=Infinity;
        dispatchEvent(new Event('focus'));
    }""")
    page.keyboard.press('ArrowRight')
    check_failure('cat', before)
    done.tap()
    check_failure('cat', before)
    page.evaluate('fault.read=0')
    page.keyboard.press('ArrowRight')
    expect(card).to_have_text('dog')
    expect(notice).to_be_hidden()

    # A persistent quota error never counts the failed card. Retrying once
    # storage becomes writable must clear the notice without a manual dismissal.
    before = page.evaluate('readDisk()')
    page.evaluate('fault.write=Infinity; fault.quota=true')
    done.tap()
    check_failure('dog', before)
    expect(notice).to_contain_text('공간')
    expect(page.locator('#storageNoticeBackup')).to_be_visible()
    page.evaluate('fault.write=0')
    done.tap()
    expect(card).to_have_text('eel')
    expect(notice).to_be_hidden()

    expected = [dict(word, mastered=i < 4) for i, word in enumerate(original)]
    page.reload(wait_until='load')
    expect(notice).to_be_hidden()
    assert page.evaluate('words') == expected

    # After an unreadable startup, only a verified re-read can replace the
    # empty placeholder. No focus or background event may persist it.
    saved = page.evaluate("localStorage.getItem('decks')")
    page.evaluate("sessionStorage.setItem('simulateReadFailure','1')")
    page.reload(wait_until='load')
    expect(notice).to_be_visible()
    assert page.evaluate('words.length===0 && !flushDecks()')
    page.evaluate('''() => {
        Storage.prototype.getItem=window.readBeforeStartupFailure;
        dispatchEvent(new Event('focus'));
    }''')
    expect(notice).to_be_hidden()
    assert page.evaluate("localStorage.getItem('decks')") == saved
    assert page.evaluate('words') == expected


if __name__ == '__main__':
    root = Path(__file__).resolve().parents[1]
    with ThreadingHTTPServer(('127.0.0.1', 0), partial(Quiet, directory=str(root))) as server:
        Thread(target=server.serve_forever, daemon=True).start()
        base = f'http://127.0.0.1:{server.server_port}/'
        with sync_playwright() as p:
            browser = p.chromium.launch(executable_path='/usr/bin/chromium', args=['--no-sandbox'])
            page = browser.new_page(viewport={'width': 390, 'height': 844}, has_touch=True,
                                    is_mobile=True, reduced_motion='reduce', service_workers='block')
            errors = []
            page.on('pageerror', lambda error: errors.append(str(error)))
            page.route('**/*', lambda route: route.continue_() if route.request.url.startswith(base)
                       else route.abort())
            page.add_init_script("""(() => {
                if(sessionStorage.getItem('simulateReadFailure')){
                    window.readBeforeStartupFailure=Storage.prototype.getItem;
                    Storage.prototype.getItem=function(key){
                        if(this===localStorage && key==='decks')throw new DOMException('Unavailable','UnknownError');
                        return readBeforeStartupFailure.call(this,key);
                    };
                    return;
                }
                if(localStorage.getItem('decks'))return;
                const words=['ant','bear','cat','dog','eel'].map((eng,i)=>({
                    eng,kor:'뜻 '+i,mastered:false,wrong:i===2,example:['Example '+i+'.'],
                    note:[{eng,kor:'메모 '+i}],custom:{index:i}
                }));
                localStorage.setItem('decks',JSON.stringify([{id:'mobile',name:'학습',words,stats:{},dupes:[]}]));
                localStorage.setItem('activeDeckId','mobile');
                localStorage.setItem('soundOn','0');
                localStorage.setItem('autoSpeak','0');
            })();""")
            page.goto(base, wait_until='load')
            run(page)
            assert not errors, errors
            browser.close()
        server.shutdown()
    print('Study storage retry, rollback, single warning, automatic recovery and reload passed.')
