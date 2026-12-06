"""Check study feedback against real card actions and saved learning state."""
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
LAYER = '.workbook-effect-layer'


class Quiet(SimpleHTTPRequestHandler):
    def log_message(self, *_args):
        pass


def calls(page):
    return page.evaluate('studyFeedbackCalls.splice(0)')


def run(browser, base):
    with browser.new_context(
        viewport={'width': 390, 'height': 844},
        is_mobile=True, has_touch=True, service_workers='block',
    ) as context:
        context.route('**/*', lambda route: route.continue_() if route.request.url.startswith(base)
                      else route.abort())
        context.add_init_script('''(() => {
            const words = ['ant', 'bear', 'cat', 'dog', 'eel', 'fox'].map((eng, i) => ({
                eng, kor: '뜻 ' + i, wrong: eng === 'cat' || eng === 'dog',
            }));
            localStorage.setItem('decks', JSON.stringify([
                {id: 'study-feedback', name: '학습 효과 확인', words, stats: {}, dupes: []},
            ]));
            localStorage.setItem('activeDeckId', 'study-feedback');
            localStorage.setItem('soundOn', '0');

            window.studyAudio = [];
            const start = OscillatorNode.prototype.start;
            OscillatorNode.prototype.start = function (...args) {
                studyAudio.push(masterGain.gain.value);
                return start.apply(this, args);
            };
        })();''')
        page = context.new_page()
        page.set_default_timeout(8000)
        errors = []
        page.on('pageerror', lambda error: errors.append(str(error)))
        page.goto(base, wait_until='domcontentloaded')
        page.wait_for_function("typeof window.WorkbookEffects?.play === 'function'")
        page.evaluate('''() => {
            Math.random = () => 0;
            window.studyFeedbackCalls = [];
            const effects = window.WorkbookEffects;
            window.WorkbookEffects = {
                ...effects,
                play(kind, anchor) {
                    studyFeedbackCalls.push(kind);
                    return effects.play(kind, anchor);
                },
            };
        }''')

        front = page.locator('#front')
        page.keyboard.press('q')
        expect(front).to_have_text('ant')
        assert calls(page) == []

        front.tap()
        expect(page.locator('#back')).to_be_visible()
        assert calls(page) == ['reveal']
        expect(page.locator(LAYER + '[data-kind="reveal"]')).to_have_count(1)
        assert page.evaluate('studyAudio.length') == 0

        page.emulate_media(reduced_motion='reduce')
        expect(page.locator(LAYER)).to_have_count(0)
        front.tap()
        expect(page.locator('#back')).to_be_hidden()
        page.evaluate('cardReveal(true); cardReveal(false)')
        assert calls(page) == []
        front.tap()
        assert calls(page) == ['reveal']
        expect(page.locator(LAYER)).to_have_count(0)

        page.locator('#cardNextMini').tap()
        expect(front).to_have_text('bear')
        assert calls(page) == [] and page.evaluate('!words[0].mastered')

        disk = page.evaluate("localStorage.getItem('decks')")
        page.evaluate('''() => {
            window.writeBeforeFeedbackTest = Storage.prototype.setItem;
            Storage.prototype.setItem = function (key, value) {
                if (key === 'decks') throw new Error('Simulated storage quota');
                return writeBeforeFeedbackTest.call(this, key, value);
            };
        }''')
        page.locator('#cardNextBtn').tap()
        expect(front).to_have_text('bear')
        expect(page.locator('#toast')).to_contain_text('저장하지 못해')
        assert calls(page) == [] and page.evaluate('!words[1].mastered')
        assert page.evaluate("localStorage.getItem('decks')") == disk
        page.evaluate('() => { Storage.prototype.setItem = writeBeforeFeedbackTest; }')

        for next_word in ('cat', 'dog', 'eel', 'fox'):
            page.keyboard.press('ArrowRight')
            expect(front).to_have_text(next_word)
            assert calls(page) == ['learn']
        assert page.evaluate('words.filter(word => word.mastered).length') == 4
        assert page.evaluate('studyAudio.length') == 0

        page.locator('#soundBtn').tap()
        page.wait_for_function("audioCtx?.state === 'running'")
        page.locator('#volBtn').tap()
        volume = page.locator('#volRange')
        volume.press('Home')
        for _ in range(3):
            volume.press('ArrowRight')
        expect(volume).to_have_value('30')
        page.locator('#volBtn').tap()
        page.evaluate('studyAudio.length = 0')
        page.keyboard.press('ArrowRight')
        expect(front).to_have_text('ant')
        assert calls(page) == ['milestone']
        expect(page.locator(LAYER)).to_have_count(0)
        gains = page.evaluate('studyAudio.splice(0)')
        assert gains and all(abs(gain - 0.3) < 0.001 for gain in gains), gains

        page.emulate_media(reduced_motion='no-preference')
        page.locator('#soundBtn').tap()
        page.evaluate('studyAudio.length = 0')
        page.keyboard.press('ArrowRight')
        expect(front).to_contain_text('모두 학습했어요')
        assert calls(page) == ['complete']
        assert page.evaluate("JSON.parse(localStorage.getItem('decks'))[0].words.every(word => word.mastered)")
        assert page.evaluate('studyAudio.length') == 0
        celebration = page.locator(LAYER + '[data-kind="complete"]')
        expect(celebration).to_have_count(1)
        expect(celebration).to_have_attribute('aria-hidden', 'true')
        assert celebration.locator('.workbook-effect-particle').count() > 10
        page.emulate_media(reduced_motion='reduce')
        expect(page.locator(LAYER)).to_have_count(0)

        page.keyboard.press('y')
        expect(front).to_have_text('cat')
        assert calls(page) == []
        page.locator('#cardNextBtn').tap()
        expect(front).to_have_text('dog')
        assert calls(page) == ['review']
        assert page.evaluate("words[2].wrongResult === 'correct' && words[3].wrongResult !== 'correct'")
        page.locator('#cardNextBtn').tap()
        expect(front).to_contain_text('오답노트 끝')
        assert calls(page) == ['complete']
        assert page.evaluate("""JSON.parse(localStorage.getItem('decks'))[0].words
            .filter(word => word.wrong).every(word => word.wrongResult === 'correct')""")
        assert not errors, errors


def main():
    with ThreadingHTTPServer(('127.0.0.1', 0), partial(Quiet, directory=str(ROOT))) as server:
        Thread(target=server.serve_forever, daemon=True).start()
        try:
            with sync_playwright() as p:
                browser = p.chromium.launch(executable_path='/usr/bin/chromium',
                                            args=['--no-sandbox', '--autoplay-policy=no-user-gesture-required'])
                run(browser, f'http://127.0.0.1:{server.server_port}/')
                browser.close()
        finally:
            server.shutdown()
    print('Study effects, durable completions, reduced motion, mute, and volume passed.')


if __name__ == '__main__':
    main()
