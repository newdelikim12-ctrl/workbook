"""Check study feedback against real card actions and saved learning state."""
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread

from playwright.sync_api import TimeoutError as PlaywrightTimeout, expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
LAYER = '.workbook-effect-layer'


class Quiet(SimpleHTTPRequestHandler):
    def log_message(self, *_args):
        pass


def calls(page):
    return page.evaluate('studyFeedbackCalls.splice(0)')


def audio_calls(page):
    # Include any extra cues queued by the same input.
    voices = page.evaluate('''async () => {
        await new Promise(resolve => setTimeout(resolve, 0));
        return studyAudio.splice(0);
    }''')
    names = list({voice.get('cue', 0): voice.get('kind', 'unlabeled') for voice in voices}.values())
    return names, [voice['gain'] for voice in voices]


def expect_audio(page, *expected):
    try:
        page.wait_for_function(
            'names => names.every(name => studyAudio.some(voice => voice.kind === name))',
            arg=expected, timeout=3000,
        )
    except PlaywrightTimeout as error:
        details = page.evaluate("() => ({voices:studyAudio, state:audioCtx?.state, hidden:document.hidden})")
        raise AssertionError((expected, details)) from error
    names, gains = audio_calls(page)
    assert names == list(expected), (expected, names)
    return gains


def press_in_quick_succession(page, keys):
    # Keep the actions in the same browser task to exercise sound priority while a cue is active.
    page.evaluate('''keys => {
        for (const key of keys) {
            document.body.dispatchEvent(new KeyboardEvent('keydown', {key, bubbles:true, cancelable:true}));
        }
    }''', keys)


def check_control_feedback(page):
    # Wait out the previous cue so a stray button sound could not be masked.
    page.wait_for_function('activeEffects.size === 0')
    page.locator('#speakSegEng').tap()
    assert page.evaluate('studySpeech.splice(0)') == ['paper']
    expect_audio(page)

    # Only the turn sound gets quieter during pronunciation. A quick return
    # to the front should use the same level without changing the volume slider.
    volume = page.evaluate('masterGain.gain.value')
    for cue, speech in [('toggle', ['종이', 'paper']), ('off', [])]:
        page.locator('#flipSpeakBtn').tap()
        expect_audio(page, cue)
        press_in_quick_succession(page, ['ArrowUp', 'ArrowUp'])
        assert page.evaluate('studySpeech.splice(0)') == speech
        assert calls(page) == ['reveal']
        assert set(page.evaluate('studyAudio.map(v => v.level)')) == {0.5 if speech else 1}
        assert set(expect_audio(page, 'flip', 'fold')) == {volume}

    for selector, cue in [
        ('#darkBtn', 'toggle'), ('#darkBtn', 'toggle'),
        ('#rangeNextBtn', 'navUp'), ('#rangePrevBtn', 'navDown'),
    ]:
        page.locator(selector).tap()
        expect_audio(page, cue)
    page.keyboard.press('d')
    page.keyboard.press('a')
    expect_audio(page, 'navUp', 'navDown')
    page.locator('#rangeWrap').get_by_role('button', name='전체', exact=True).tap()
    assert page.evaluate('rangeFrom === null && rangeTo === null')
    expect_audio(page, 'off')
    # Manual range entry must put the caret in the endpoint that was tapped.
    page.locator('#rangeTo').tap()
    expect_audio(page, 'toggle')
    page.locator('#rangePicker [onclick="rangePickerType()"]').tap()
    expect(page.locator('#rangeTo')).to_be_focused()
    expect_audio(page, 'select')
    page.locator('#rangeTo').blur()
    # Showing the word after a note save must not play an extra flip.
    page.evaluate('cardReveal(true); cardReveal(false)')
    expect_audio(page)


def check_opening_and_navigation(page):
    front = page.locator('#front')
    assert audio_calls(page)[0] == [] and calls(page) == []
    page.locator('#tabDecks').tap()
    page.wait_for_function("audioCtx?.state === 'running'")
    assert calls(page) == []
    assert set(audio_calls(page)[0]) <= {'tap'}

    page.locator('#deckList .deck-card[data-id="opening-check"]').tap()
    expect(page.locator('#tabStudy')).to_have_attribute('aria-current', 'page')
    expect(front).to_have_text('단어를 선택하세요')
    assert page.evaluate('activeDeckId') == 'opening-check'
    assert calls(page) == ['deck-open']
    expect_audio(page, 'deckOpen')
    expect(page.locator(LAYER + '[data-kind="deck-open"]')).to_have_count(1)

    page.evaluate('document.activeElement.blur()')
    page.keyboard.press('Space')
    expect(front).to_have_text('paper')
    assert calls(page) == ['start']
    expect_audio(page, 'start')
    expect(page.locator(LAYER + '[data-kind="start"]')).to_have_count(1)

    press_in_quick_succession(page, ['ArrowDown', 'ArrowLeft'])
    expect(front).to_have_text('paper')
    assert calls(page) == []
    expect_audio(page, 'next', 'prev')
    page.keyboard.press('ArrowLeft')
    expect(front).to_have_text('paper')
    expect(page.locator('#toast')).to_contain_text('첫 번째 단어')
    assert calls(page) == []
    expect_audio(page, 'boundary')
    assert page.evaluate('words.every(word => !word.mastered)')
    check_control_feedback(page)
    # Dialog creation, typing and automatic row setup should produce no extra cues.
    for opener, add, remove, cancel in [
        ('#cardEditBtn', '#wordEditAddEx', '#wordEditExRows [aria-label="예문 줄 삭제"]', '#wordEditBack .cf-cancel'),
        ('#cardNoteAdd', '#noteAddRow', '#noteRows .nr-del', '#noteBack .cf-cancel'),
    ]:
        page.locator(opener).tap()
        expect_audio(page, 'memo')
        page.locator(add).tap()
        expect_audio(page, 'add')
        page.locator(remove).last.tap()
        expect_audio(page, 'delete')
        page.locator(cancel).tap()
        expect_audio(page, 'esc')
    heading = page.locator('h3[onclick*="allWords"]')
    heading.tap()
    expect_audio(page, 'expand')
    page.locator('#allWordsTools summary').tap()
    expect_audio(page, 'expand')
    page.locator('#wlWrongTools button[onclick="wlToggleSelMode()"]').tap()
    expect_audio(page, 'toggle')
    first = page.locator('#allWordsList [role=checkbox]').first
    first.tap()
    expect_audio(page, 'select')
    first.tap()
    expect_audio(page, 'clear')
    for cue, checked in [('select', 'true'), ('clear', 'false')]:
        page.locator('button[onclick="wlSelectAll()"]').tap()
        expect_audio(page, cue)
        expect(page.locator('#allWordsList [aria-checked="'+checked+'"]')).to_have_count(2)
    page.locator('#wlSelBar button[onclick="wlToggleSelMode()"]').tap()
    expect_audio(page, 'off')
    heading.tap()
    expect_audio(page, 'collapse')

    press_in_quick_succession(page, ['ArrowRight', 'ArrowRight'])
    expect(front).to_contain_text('모두 학습했어요')
    assert calls(page) == ['learn', 'complete']
    expect_audio(page, 'done', 'complete')
    completed = page.evaluate("localStorage.getItem('decks')")
    page.keyboard.press('ArrowLeft')
    expect(front).to_have_text('pen')
    page.keyboard.press('ArrowUp')
    expect(page.locator('#back')).to_be_visible()
    assert calls(page) == ['reveal']
    expect_audio(page, 'prev', 'flip')
    page.keyboard.press('ArrowRight')
    expect(front).to_contain_text('모두 학습했어요')
    expect(page.locator(LAYER + '[data-kind="complete"]')).to_have_count(1)
    assert calls(page) == ['complete']
    expect_audio(page, 'complete')
    assert page.evaluate("localStorage.getItem('decks')") == completed
    # Pressing forward on the completion screen itself is not another review.
    page.keyboard.press('ArrowRight')
    assert calls(page) == []
    expect_audio(page)

    page.locator('#tabList').tap()
    assert calls(page) == []
    assert set(audio_calls(page)[0]) <= {'tap'}
    page.locator('#lsList .ls-row[data-i="1"] .ls-num').tap()
    expect(front).to_have_text('pen')
    assert calls(page) == ['start']
    expect_audio(page, 'start')

    page.keyboard.press('Alt+ArrowRight')
    assert page.evaluate('activeDeckId') == 'study-feedback'
    page.keyboard.press('Alt+ArrowLeft')
    assert page.evaluate('activeDeckId') == 'opening-check'
    assert calls(page) == []
    expect_audio(page, 'navUp', 'navDown')

    page.locator('#recentDecksBar .deckbar-chip[data-id="study-feedback"]').tap()
    assert page.evaluate('activeDeckId') == 'study-feedback'
    assert calls(page) == ['deck-open']
    expect_audio(page, 'deckOpen')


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
                {id: 'opening-check', name: '시작 효과 확인', stats: {}, dupes: [],
                 words: [{eng:'paper', kor:'종이'}, {eng:'pen', kor:'펜'}]},
            ]));
            localStorage.setItem('activeDeckId', 'study-feedback');
            localStorage.setItem('soundOn', '1');

            window.studySpeech = [];
            window.SpeechSynthesisUtterance = class { constructor(text) { this.text = text; } };
            Object.defineProperty(window, 'speechSynthesis', {value: {
                cancel() {}, speak(utterance) { studySpeech.push(utterance.text); utterance.onend(); },
            }});
            window.studyAudio = [];
            for (const Source of [OscillatorNode, AudioBufferSourceNode]) {
                const start = Source.prototype.start;
                Source.prototype.start = function (...args) {
                    studyAudio.push({...window.studyVoice, gain:masterGain.gain.value});
                    return start.apply(this, args);
                };
            }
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
            let cue = 0;
            for (const [kind, synthesize] of Object.entries(SOUND_EFFECTS)) {
                SOUND_EFFECTS[kind] = function(...args) {
                    window.studyVoice = {kind, cue:++cue, level:args[0].output.gain.value};
                    try { return synthesize.apply(this, args); }
                    finally { window.studyVoice = null; }
                };
            }
            const effects = window.WorkbookEffects;
            window.WorkbookEffects = {
                ...effects,
                play(kind, anchor) {
                    studyFeedbackCalls.push(kind);
                    return effects.play(kind, anchor);
                },
            };
        }''')
        page.wait_for_load_state('load')
        expect(page.locator(LAYER)).to_have_count(0)
        check_opening_and_navigation(page)

        front = page.locator('#front')
        page.locator('#soundBtn').tap()
        assert page.evaluate("localStorage.getItem('soundOn')") == '0'
        expect_audio(page)
        page.keyboard.press('q')
        expect(front).to_have_text('ant')
        assert calls(page) == ['start']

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

        # Let the unrelated deck-switch toast finish before testing the warning.
        expect(page.locator('#toast.show')).to_have_count(0)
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
        assert calls(page) == [] and page.evaluate('!words[1].mastered')
        assert page.evaluate("localStorage.getItem('decks')") == disk
        expect(page.locator('#storageNotice')).to_be_visible()
        assert not page.locator('#toast.show').count()
        page.locator('#storageNoticeClose').tap()
        expect(page.locator('#storageNotice')).to_be_hidden()
        page.evaluate('() => { Storage.prototype.setItem = writeBeforeFeedbackTest; }')

        for next_word in ('cat', 'dog', 'eel', 'fox'):
            page.keyboard.press('ArrowRight')
            expect(front).to_have_text(next_word)
            assert calls(page) == ['learn']
        assert page.evaluate('words.filter(word => word.mastered).length') == 4
        assert page.evaluate('studyAudio.length') == 0

        page.locator('#soundBtn').tap()
        page.wait_for_function("audioCtx?.state === 'running'")
        expect_audio(page, 'add')
        page.wait_for_function('activeEffects.size === 0')
        page.locator('#volBtn').tap()
        expect_audio(page, 'tap')
        volume = page.locator('#volRange')
        volume.press('Home')
        expect(volume).to_have_value('0')
        expect_audio(page)
        for _ in range(3):
            volume.press('ArrowRight')
            expect_audio(page, 'add')
        expect(volume).to_have_value('30')
        page.locator('#volBtn').tap()
        expect_audio(page, 'collapse')
        press_in_quick_succession(page, ['ArrowRight', 'ArrowUp', 'ArrowUp'])
        expect(front).to_have_text('ant')
        expect(page.locator('#back')).to_be_hidden()
        assert calls(page) == ['milestone', 'reveal']
        expect(page.locator(LAYER)).to_have_count(0)
        gains = expect_audio(page, 'milestone', 'flip', 'fold')
        assert all(abs(gain - 0.3) < 0.001 for gain in gains), gains

        page.emulate_media(reduced_motion='no-preference')
        completion = page.evaluate('''() => {
            const press = key => document.body.dispatchEvent(
                new KeyboardEvent('keydown', {key, bubbles:true, cancelable:true}));
            press('ArrowRight');
            const layer = document.querySelector('.workbook-effect-layer[data-kind="complete"]');
            const result = {
                heading: document.getElementById('front').innerText,
                hidden: layer?.getAttribute('aria-hidden'),
                particles: layer?.querySelectorAll('.workbook-effect-particle').length,
            };
            press('y'); press('ArrowUp'); press('ArrowUp');
            return result;
        }''')
        assert '모두 학습했어요' in completion['heading'] and completion.get('hidden') == 'true', completion
        assert completion.get('particles', 0) > 10, completion
        assert calls(page) == ['complete', 'start', 'reveal']
        expect_audio(page, 'complete', 'start', 'flip', 'fold')
        assert page.evaluate("JSON.parse(localStorage.getItem('decks'))[0].words.every(word => word.mastered)")
        expect(front).to_have_text('cat')

        page.emulate_media(reduced_motion='reduce')
        expect(page.locator(LAYER)).to_have_count(0)
        page.locator('#soundBtn').tap()
        audio_calls(page)
        page.locator('#cardNextBtn').tap()
        expect(front).to_have_text('dog')
        assert calls(page) == ['review']
        assert page.evaluate("words[2].wrongResult === 'correct' && words[3].wrongResult !== 'correct'")
        page.locator('#cardNextBtn').tap()
        expect(front).to_contain_text('오답노트 끝')
        assert calls(page) == ['complete']
        assert page.evaluate("""JSON.parse(localStorage.getItem('decks'))[0].words
            .filter(word => word.wrong).every(word => word.wrongResult === 'correct')""")
        page.keyboard.press('ArrowLeft')
        expect(front).to_have_text('dog')
        page.locator('#cardNextBtn').tap()
        expect(front).to_contain_text('오답노트 끝')
        assert calls(page) == ['complete']
        expect(page.locator(LAYER)).to_have_count(0)
        assert audio_calls(page)[0] == []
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
    print('Study opening, navigation, success effects, reduced motion, mute, and volume passed.')


if __name__ == '__main__':
    main()
