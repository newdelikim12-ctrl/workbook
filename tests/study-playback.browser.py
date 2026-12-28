"""Exercise real study controls with predictable autoplay time and queued speech."""
from datetime import datetime, timedelta, timezone
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread

from playwright.sync_api import sync_playwright


class Quiet(SimpleHTTPRequestHandler):
    def log_message(self, *_args):
        pass


def run(page, url):
    errors = []
    page.on('pageerror', lambda exc: errors.append(str(exc)))
    page.route('https://**/*', lambda route: route.abort())
    page.add_init_script("""(() => {
        const words = [{eng:'paper',kor:'종이'}, {eng:'pen',kor:'펜'}];
        localStorage.setItem('decks', JSON.stringify([{id:'d',name:'연습',words}]));
        localStorage.setItem('activeDeckId','d');
        localStorage.setItem('soundOn','0');
        localStorage.setItem('autoPlaySpeed','1');
        // Keep utterances alive until the app actually cancels them.
        window.playbackQueue = [];
        window.SpeechSynthesisUtterance = class {constructor(text){this.text=text;}};
        Object.defineProperty(window,'speechSynthesis',{value:{
            paused:false, get speaking(){return playbackQueue.length>0;},
            speak(u){playbackQueue.push(u.text);}, cancel(){playbackQueue.length=0;}
        }});
    })()""")
    start = datetime.now(timezone.utc)
    page.clock.install(time=start)
    page.goto(url, wait_until='domcontentloaded')
    page.clock.pause_at(start + timedelta(minutes=1))
    page.set_default_timeout(5000)

    def click(selector):
        page.locator(selector).first.evaluate('el => el.click()')

    # Going back on the first card gives boundary feedback and leaves the
    # current countdown running. Only the first word can advance this time.
    page.evaluate('lsOpenInStudy(0)')
    click('#autoPlayBtn')
    assert page.evaluate('playbackQueue') == ['paper']
    page.keyboard.press('ArrowLeft')
    assert page.evaluate('currentIndex===0 && autoPlay && !words[0].mastered')
    page.clock.run_for(1100)
    assert page.evaluate('currentIndex===1 && words[0].mastered && !words[1].mastered')
    assert page.evaluate('playbackQueue') == ['pen']

    # The current word is excluded by this filter. Resolve it before the
    # expensive list build, and stop both the queue and the countdown.
    page.evaluate("""() => {
        lsFilter='mastered';
        document.getElementById('lsSearch').value='paper';
        window.listBuilds = 0;
        new MutationObserver(records=>{
            for(const record of records) if(record.addedNodes.length) listBuilds++;
        }).observe(document.getElementById('lsList'), {childList:true});
    }""")
    click('#cardListBtn')
    assert page.evaluate('listBuilds') == 1
    assert page.locator('#lsList .ls-row[data-i="1"]').is_visible()
    assert page.evaluate('!autoPlay && !playbackQueue.length')
    page.clock.run_for(1500)
    assert page.evaluate('!words[1].mastered')
    click('#tabStudy')
    click('#autoPlayBtn')
    assert page.evaluate('playbackQueue') == ['pen']
    click('#autoPlayBtn')
    assert page.evaluate('!autoPlay && !playbackQueue.length')

    # Start an inline edit during an active countdown. The draft and keyboard
    # focus must survive multiple intervals until the user closes the editor.
    click('#autoPlayBtn')
    click('h3[onclick*="allWords"]')
    click('#allWordsTools summary')
    click('#allWordsList button[aria-label="단어 수정"]')
    field = page.locator('#editEng')
    field.focus()
    page.keyboard.insert_text(' unsaved')
    draft = field.input_value()
    assert 'unsaved' in draft
    page.clock.run_for(2600)
    assert page.evaluate('currentIndex===1 && !words[1].mastered')
    assert field.evaluate('el => document.activeElement===el')
    assert field.input_value() == draft
    click('#allWordsList button[onclick="cancelEdit()"]')
    steady_row = page.locator('#allWordsList .wl-row[data-i="0"]').element_handle()
    page.clock.run_for(2100)
    assert steady_row.evaluate('row => row.isConnected')
    assert page.locator('#allWordsList .wl-row[data-i="1"] button[onclick^="toggleMaster"]').inner_html() == (
        page.locator('#allWordsList .wl-row[data-i="0"] button[onclick^="toggleMaster"]').inner_html())
    assert page.evaluate('currentIndex===-1 && words.every(w=>w.mastered) && !autoPlay')

    # Reviewing the last card after completion must not restart autoplay.
    page.keyboard.press('ArrowLeft')
    page.clock.run_for(2100)
    assert page.evaluate('currentIndex===1 && !autoPlay')
    assert not errors, errors


if __name__ == '__main__':
    root = Path(__file__).resolve().parents[1]
    with ThreadingHTTPServer(('127.0.0.1', 0), partial(Quiet, directory=str(root))) as server:
        Thread(target=server.serve_forever, daemon=True).start()
        try:
            with sync_playwright() as p:
                browser = p.chromium.launch(executable_path='/usr/bin/chromium', args=['--no-sandbox'])
                page = browser.new_page(viewport={'width': 390, 'height': 844}, is_mobile=True,
                                        has_touch=True, service_workers='block', reduced_motion='reduce')
                run(page, f'http://127.0.0.1:{server.server_port}/')
                browser.close()
        finally:
            server.shutdown()
    print('Autoplay boundaries, speech cancellation, list navigation, edits and completion passed.')
