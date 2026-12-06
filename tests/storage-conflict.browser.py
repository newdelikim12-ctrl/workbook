"""Keep saved wordbooks and unsaved editor input safe across two real tabs."""
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
WARNING = '#storageNotice'
COPY = '#storageNoticeCopy'
DRAFT = '#storageNoticeDraft'
EDITOR = '#wordEditBack'


class Quiet(SimpleHTTPRequestHandler):
    def log_message(self, *_args):
        pass


def save_meaning(page, index, meaning):
    assert page.evaluate('''({index, meaning}) => {
        const word = words[index];
        return persistWordEdit(word, word.eng, meaning, exList(word));
    }''', {'index': index, 'meaning': meaning})


def wait_for_meaning(page, index, meaning):
    page.wait_for_function('({index, meaning}) => words[index]?.kor === meaning',
                           arg={'index': index, 'meaning': meaning})


def open_editor(page, index):
    page.evaluate('index => lsOpenInStudy(index)', index)
    page.locator('#cardEditBtn').tap()
    expect(page.locator(EDITOR)).to_be_visible()
    expect(page.locator('#wordEditEng')).to_be_focused()


def put_draft(page, english, korean, example):
    page.locator('#wordEditEng').fill(english)
    page.locator('#wordEditKor').fill(korean)
    page.locator('#wordEditExRows textarea').first.fill(example)


def assert_draft(page, english, korean, example):
    expect(page.locator(EDITOR)).to_be_visible()
    expect(page.locator('#wordEditEng')).to_have_value(english)
    expect(page.locator('#wordEditKor')).to_have_value(korean)
    expect(page.locator('#wordEditExRows textarea').first).to_have_value(example)


def check_clean_updates(a, b):
    a.bring_to_front()
    session = a.evaluate('window.conflictTestSession')
    save_meaning(b, 0, '첫 단어 최신 뜻')
    wait_for_meaning(a, 0, '첫 단어 최신 뜻')
    assert a.evaluate('window.conflictTestSession') == session

    a.evaluate('window.skipWorkbookStorageEvent = true')
    save_meaning(b, 2, '복귀하면 확인할 셋째 뜻')
    a.wait_for_function('window.missedWorkbookStorageEvents === 1')
    assert a.evaluate('words[2].kor') == '셋째 뜻'
    a.evaluate('''() => {
        window.skipWorkbookStorageEvent = false;
        window.dispatchEvent(new PageTransitionEvent('pageshow', {persisted: true}));
    }''')
    wait_for_meaning(a, 2, '복귀하면 확인할 셋째 뜻')
    assert a.evaluate('window.conflictTestSession') == session
    expect(a.locator(WARNING)).to_be_hidden()

    save_meaning(a, 0, '동기화 후 저장한 첫 단어')
    b.bring_to_front()
    wait_for_meaning(b, 0, '동기화 후 저장한 첫 단어')


def check_dirty_update(a, b, quota_failure=False):
    a.bring_to_front()
    index = 2 if quota_failure else 1
    draft = ('gamma draft', '임시 실험 메모\n두 번째 줄', 'Keep a quota-failed draft.') if quota_failure else (
        'beta draft', '작성 중인 뜻\n다음 문장', 'Keep this example.',
    )
    new_meaning = '다른 창 셋째 단어의 저장된 뜻' if quota_failure else '다른 창 둘째 단어의 저장된 뜻'
    session = a.evaluate('window.conflictTestSession')
    open_editor(a, index)
    put_draft(a, *draft)
    if quota_failure:
        a.evaluate('''() => {
            const original = Storage.prototype.setItem;
            window.failedRecoveryWrites = 0;
            Storage.prototype.setItem = function(key, value) {
                if (String(key).startsWith('workbook.unsaved.')) {
                    failedRecoveryWrites += 1;
                    throw new DOMException('Simulated recovery quota', 'QuotaExceededError');
                }
                return original.call(this, key, value);
            };
            navigator.clipboard.writeText = () => Promise.reject(new Error('Simulated clipboard denial'));
            document.execCommand = () => false;
        }''')
    save_meaning(b, index, new_meaning)
    saved = b.evaluate("localStorage.getItem('decks')")
    a.locator(EDITOR + ' .cf-ok').tap()
    expect(a.locator(WARNING)).to_be_visible()
    assert_draft(a, *draft)
    assert a.evaluate("localStorage.getItem('decks')") == saved
    if quota_failure:
        assert a.evaluate('failedRecoveryWrites') >= 1

    fragments = [draft[0], *draft[1].splitlines(), draft[2]]
    a.locator(COPY).tap()
    if quota_failure:
        expect(a.locator(DRAFT)).to_be_visible()
        expect(a.locator(DRAFT)).to_have_js_property('readOnly', True)
        assert all(fragment in a.locator(DRAFT).input_value() for fragment in fragments)
    else:
        a.wait_for_function('''async fields => {
            const copied = await navigator.clipboard.readText();
            return fields.every(field => copied.includes(field));
        }''', arg=fragments)
    assert_draft(a, *draft)

    if quota_failure:
        a.reload(wait_until='domcontentloaded')
        assert a.evaluate('window.conflictTestSession') != session
        expect(a.locator(WARNING)).to_be_hidden()
    else:
        a.locator('#storageNoticeRefresh').tap()
        assert a.evaluate('window.conflictTestSession') == session
        expect(a.locator(DRAFT)).to_be_visible()
        assert all(fragment in a.locator(DRAFT).input_value() for fragment in fragments)
        a.locator('#storageNoticeClose').tap()
    wait_for_meaning(a, index, new_meaning)
    assert a.evaluate("localStorage.getItem('decks')") == saved
    expect(a.locator(EDITOR)).to_be_hidden()

    if not quota_failure:
        open_editor(a, index)
        put_draft(a, *draft)
        a.locator(EDITOR + ' .cf-ok').tap()
        expect(a.locator(EDITOR)).to_be_hidden()
        a.wait_for_function('''draft => {
            const [word] = JSON.parse(localStorage.getItem('decks'))[0].words.filter(w => w.eng === draft[0]);
            return word?.kor === draft[1] && word.example.includes(draft[2]);
        }''', arg=list(draft))
        b.bring_to_front()
        wait_for_meaning(b, index, draft[1])
        assert a.evaluate('words.map(word => word.eng)') == ['alpha', 'beta draft', 'gamma']
        assert a.evaluate('words[0].kor') == '동기화 후 저장한 첫 단어'


def run(browser, base):
    with browser.new_context(viewport={'width': 390, 'height': 844}, is_mobile=True,
                             has_touch=True, reduced_motion='reduce', service_workers='block') as context:
        context.route('**/*', lambda route: route.continue_() if route.request.url.startswith(base)
                      else route.abort())
        context.grant_permissions(['clipboard-read', 'clipboard-write'], origin=base.rstrip('/'))
        context.add_init_script('''(() => {
            window.conflictTestSession = crypto.randomUUID();
            window.skipWorkbookStorageEvent = false;
            window.missedWorkbookStorageEvents = 0;
            window.addEventListener('storage', event => {
                if (event.key === 'decks' && window.skipWorkbookStorageEvent) {
                    missedWorkbookStorageEvents += 1;
                    event.stopImmediatePropagation();
                }
            }, true);
            if (!localStorage.getItem('conflict-browser-fixture')) {
                const words = [['alpha', '첫째 뜻'], ['beta', '둘째 뜻'], ['gamma', '셋째 뜻']]
                    .map(([eng, kor]) => ({eng, kor, example:[], wrong:false, mastered:false}));
                localStorage.setItem('decks', JSON.stringify([
                    {id:'conflict-browser', name:'저장 충돌 검증', words, stats:{}, dupes:[]},
                ]));
                localStorage.setItem('activeDeckId', 'conflict-browser');
                localStorage.setItem('soundOn', '0');
                localStorage.setItem('conflict-browser-fixture', '1');
            }
        })();''')
        alerts, errors = [], []

        def record_dialog(dialog):
            alerts.append(dialog.message)
            dialog.dismiss()

        pages = []
        for _ in range(2):
            page = context.new_page()
            page.set_default_timeout(6000)
            page.on('dialog', record_dialog)
            page.on('pageerror', lambda error: errors.append(str(error)))
            page.goto(base, wait_until='domcontentloaded')
            pages.append(page)
        a, b = pages
        check_clean_updates(a, b)
        check_dirty_update(a, b)
        check_dirty_update(a, b, quota_failure=True)
        assert not alerts, alerts
        assert not errors, errors


def main():
    with ThreadingHTTPServer(('127.0.0.1', 0), partial(Quiet, directory=str(ROOT))) as server:
        Thread(target=server.serve_forever, daemon=True).start()
        try:
            with sync_playwright() as p:
                browser = p.chromium.launch(executable_path='/usr/bin/chromium', args=['--no-sandbox'])
                run(browser, f'http://127.0.0.1:{server.server_port}/')
                browser.close()
        finally:
            server.shutdown()
    print('Storage reconciliation, editor draft, clipboard, reload, and backup quota passed.')


if __name__ == '__main__':
    main()
