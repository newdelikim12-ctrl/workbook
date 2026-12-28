"""Feedback is tied to user intent, not rendering or stale async results."""
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread

from playwright.sync_api import sync_playwright


class Quiet(SimpleHTTPRequestHandler):
    def log_message(self, *_args):
        pass


def run(page, url):
    page.goto(url, wait_until='domcontentloaded')
    page.evaluate("""() => {
        const archive = Array.from({length:81}, (_,i)=>({
            id:'entry'+i,originalIndex:i,removedAt:'2026-01-01',
            word:{eng:'test '+i,kor:'테스트',example:['This is a test.']}
        }));
        localStorage.setItem('decks',JSON.stringify([
            {id:'a',name:'기초',words:[{eng:'word',kor:'단어'}]},
            {id:'wrong',name:'오답노트',kind:'wrong',words:[],wrongArchive:archive}
        ]));
        localStorage.setItem('activeDeckId','a');
        localStorage.setItem('activeTab','decks');
    }""")
    page.reload(wait_until='domcontentloaded')
    page.evaluate('()=>{window.cues=[];window.playSound=name=>cues.push(name)}')

    def cues(*expected):
        actual = page.evaluate('cues.splice(0)')
        assert actual == list(expected), (actual, expected)

    page.locator('#wordAuditOpen').tap()
    page.locator('#waSpellingTab').tap()
    page.locator('#waShowReview').check()
    page.locator('#waAcceptedSummary').tap()
    page.locator('#waAcceptedSummary').tap()
    cues('search', 'toggle', 'toggle', 'expand', 'collapse')
    # A cancelled dictionary load must never produce a late completion cue.
    page.evaluate("""window.WordSpelling={ready:()=>new Promise(r=>window.finish=r),
        checkEnglish:()=>[],checkKorean:()=>[]}""")
    page.locator('#waScan').tap()
    page.wait_for_function("cues.includes('search')")
    page.locator('#waCancelScan').tap()
    page.evaluate('finish()')
    cues('search', 'stop')
    page.evaluate('window.WordSpelling=null')
    page.locator('#waScan').tap()
    page.keyboard.press('Escape')
    cues('error', 'esc')

    page.locator('#fullBackupOpen').tap()
    page.evaluate('cues.length=0')
    page.locator('#fullBackupCopy').tap()
    page.locator('#fullBackupFile').set_input_files(
        dict(name='invalid.json', mimeType='application/json', buffer=b'{"format":"workbook-full"}'))
    page.locator('#backup [onclick="restoreBackup()"]').tap()
    page.wait_for_function('document.querySelector("#fullBackupStatus").hasAttribute("data-error")')
    cues('error', 'select', 'error')
    page.locator('#wrongArchivePanel .war-toggle').tap()
    page.evaluate('cues.length=0')
    page.locator('#wrongArchiveSearch').fill('test')
    page.locator('#wrongArchivePanel .war-more').tap()
    assert page.locator('.war-item').count() == 81
    cues('expand')
    page.locator('.war-item [data-war-action=restore]').first.tap()
    assert page.locator('.war-item').count() == 80
    cues('restore')


if __name__ == '__main__':
    root = Path(__file__).resolve().parents[1]
    with ThreadingHTTPServer(('127.0.0.1', 0), partial(Quiet, directory=str(root))) as server:
        Thread(target=server.serve_forever, daemon=True).start()
        with sync_playwright() as p:
            browser = p.chromium.launch(executable_path='/usr/bin/chromium', args=['--no-sandbox'])
            page = browser.new_page(viewport={'width':390,'height':844}, has_touch=True,
                                    is_mobile=True, service_workers='block')
            errors = []
            page.on('pageerror', lambda e: errors.append(str(e)))
            page.set_default_timeout(10000)
            page.route('https://**/*', lambda route:route.abort())
            run(page, f'http://127.0.0.1:{server.server_port}/')
            assert not errors, errors
            browser.close()
        server.shutdown()
    print('Audit, backup and wrong archive feedback passed.')
