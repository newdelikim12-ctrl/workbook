"""Search results stay readable and toggle word pairs on the current card."""
import json
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread

from playwright.sync_api import expect, sync_playwright


ROOT = Path(__file__).resolve().parents[1]
WORD = 'counterbalance'
MEANING = '균형을 맞추다. 반대쪽에 힘이나 무게를 주어 서로 상쇄하게 하다.'
DECK = '오답노트 · 자주 헷갈리는 단어 다시 보기'


class Quiet(SimpleHTTPRequestHandler):
    def log_message(self, *_args):
        pass


def check_text_contrast(page):
    # Check the small labels against both themes, including each end of button gradients.
    ratios = page.evaluate("""() => {
        const palette = getComputedStyle(document.body);
        const ctx = document.createElement('canvas').getContext('2d', {willReadFrequently:true});
        function luminance(name) {
            const color = palette.getPropertyValue('--' + name);
            if (!CSS.supports('color', color)) throw new Error('Missing color ' + name);
            ctx.fillStyle = color;
            ctx.fillRect(0, 0, 1, 1);
            const [r, g, b] = Array.from(ctx.getImageData(0, 0, 1, 1).data, channel => {
                const c = channel / 255;
                return c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4;
            });
            return .2126*r + .7152*g + .0722*b;
        }
        return [
            ['text-main', 'surface-raised'], ['muted', 'surface-raised'], ['muted', 'input-bg'],
            ['accent', 'accent-tint'], ['on-text', 'on-1'], ['on-text', 'on-2'],
            ['danger', 'danger-tint'], ['success', 'success-tint'],
        ].map(([ink, base]) => [ink, base, (luminance(ink) + .05) / (luminance(base) + .05)]);
    }""")
    for ink, base, ratio in ratios:
        assert ratio >= 4.5, (ink, base, ratio)


def check_search(page, field, results, width):
    if page.locator(field).input_value() != WORD:
        page.locator(field).fill(WORD)
    row = page.locator(f'{results} .gs-row')
    expect(row.locator('.gs-eng')).to_have_text(WORD)
    expect(row.locator('.gs-deck')).to_have_text(DECK)
    expect(row.locator('.gs-spk')).to_be_visible()
    expect(row.locator('.gs-example')).to_be_visible()
    expect(row.locator('.gs-add-note')).to_be_visible()
    assert page.locator(results).evaluate('box => box.scrollWidth <= box.clientWidth + 1')

    layout = row.evaluate('''row => {
        const english = row.querySelector('.gs-eng');
        const meaning = row.querySelector('.gs-kor').getBoundingClientRect();
        const badge = row.querySelector('.gs-deck').getBoundingClientRect();
        const range = document.createRange();
        range.selectNodeContents(english);
        const word = english.getBoundingClientRect();
        return {
            lines: range.getClientRects().length,
            badgeBelow: badge.top >= Math.max(word.bottom, meaning.bottom),
            meaningBelow: meaning.top >= word.bottom,
            fits: row.scrollWidth <= row.clientWidth + 1,
        };
    }''')
    assert layout['lines'] == 1 and layout['badgeBelow'] and layout['fits'], layout
    if width <= 390:
        assert layout['meaningBelow'], layout
    return row


def expect_note_button(button, saved):
    expect(button).to_be_enabled()
    expect(button).to_have_text('✓ 추가됨' if saved else '＋ 메모')
    expect(button).to_have_attribute('aria-pressed', 'true' if saved else 'false')
    if saved:
        assert '삭제' in button.get_attribute('title')


def check_note_toggle(page, row):
    # The same headword with a different meaning is a separate note.
    original = {'eng': WORD, 'kor': '균형추'}
    imported = {'eng': WORD, 'kor': MEANING}
    local = {'eng': "one's own", 'kor': '자기 자신의'}
    source = page.evaluate("decks.find(d => d.id === 'review').words")
    button = row.locator('.gs-add-note')
    expect(page.locator('#gSearchResults .gs-note-target strong')).to_have_text('house')
    expect_note_button(button, False)
    button.press('Enter')
    expect(page.locator('#gSearch')).to_have_value(WORD)
    expect(page.locator('#front')).to_have_text('house')
    expect(page.locator('#cardNote')).to_be_hidden()
    expect(page.locator('#noteBack')).to_be_hidden()
    assert page.evaluate("activeDeckId === 'main' && currentIndex === 0 && !document.querySelector('#card.revealed')")
    assert page.evaluate('words[0].note') == [original, imported]
    expect_note_button(button, True)
    button.click()
    expect_note_button(button, False)
    assert page.evaluate('words[0].note') == [original]
    button.click()
    assert page.evaluate('words[0].note') == [original, imported]

    # A result that stays open follows the current card, even for the last note.
    page.evaluate('showWord(words[1], 1, true, true)')
    expect(page.locator('#gSearchResults .gs-note-target strong')).to_have_text(local['eng'])
    expect_note_button(button, False)
    button.click()
    expect_note_button(button, True)
    assert page.evaluate('words[1].note') == [imported]
    button.click()
    expect_note_button(button, False)
    assert page.evaluate('!words[1].note')
    assert page.evaluate('words[0].note') == [original, imported]
    page.evaluate('showWord(words[0], 0, true, true)')
    expect_note_button(button, True)

    page.locator('#front').click()
    expect(page.locator('#cardNote .nt-kor')).to_have_text([original['kor'], MEANING])
    page.locator('#gSearch').fill('자기')
    expect(row.locator('.gs-eng')).to_have_text(local['eng'])
    page.get_by_role('heading', name='전체 단어').click()
    page.locator('#allWordsTools summary').click()
    page.locator('#searchBox').fill('자기')
    expect(page.locator('#allWordsList .wl-eng')).to_have_text([local['eng']])
    local_button = page.locator('#allWordsList .gs-add-note')
    local_button.click()
    expect_note_button(local_button, True)
    expect_note_button(button, True)
    local_button.click()
    expect_note_button(local_button, False)
    expect_note_button(button, False)
    expect(page.locator('#cardNote .nt-kor')).to_have_text([original['kor'], MEANING])
    button.click()
    expect_note_button(local_button, True)
    expect(page.locator('#searchBox')).to_have_value('자기')
    expect(page.locator('#cardNote')).to_be_visible()
    expect(page.locator('#cardNote .nt-eng')).to_have_text([WORD, WORD, local['eng']])
    expected = [original, imported, local]
    assert page.evaluate('words[0].note') == expected
    assert page.evaluate("decks.find(d => d.id === 'review').words") == source
    assert page.evaluate('!words[1].note')

    page.reload(wait_until='load')
    page.evaluate('lsOpenInStudy(0)')
    page.locator('#cardNoteAdd').click()
    rows = page.locator('#noteRows .note-row')
    expect(rows).to_have_count(len(expected))
    for index, pair in enumerate(expected):
        fields = rows.nth(index).locator('textarea')
        expect(fields.nth(0)).to_have_value(pair['eng'])
        expect(fields.nth(1)).to_have_value(pair['kor'])
    page.keyboard.press('Escape')


def run(browser, base, width):
    with browser.new_context(viewport={'width': width, 'height': 840},
                             service_workers='block') as context:
        context.route('**/*', lambda route: route.continue_() if route.request.url.startswith(base)
                      else route.abort())
        context.add_init_script('''(() => {
            if (localStorage.getItem('decks')) return;
            const {word, meaning, deck} = %s;
            localStorage.setItem('decks', JSON.stringify([
                {id: 'main', name: '기본 단어장', words: [
                    {eng: 'house', kor: '집', note: [{eng: word, kor: '균형추'}]},
                    {eng: "one's own", kor: '자기 자신의'},
                ]},
                {id: 'review', kind: 'wrong', name: deck, words: [
                    {eng: word, kor: meaning, wrong: true},
                ]},
            ]));
            localStorage.setItem('activeDeckId', 'main');
            localStorage.setItem('darkMode', '0');
            localStorage.setItem('soundOn', '0');
        })();''' % json.dumps({'word': WORD, 'meaning': MEANING, 'deck': DECK}))
        page = context.new_page()
        errors = []
        page.on('pageerror', lambda error: errors.append(str(error)))
        page.goto(base, wait_until='load')

        theme = page.locator('#darkBtn')
        theme.click()
        expect(theme).to_have_text('블루모드')
        expect(page.locator('meta[name=theme-color]')).to_have_attribute('content', '#0c0d0f')
        check_text_contrast(page)
        theme.click()
        expect(theme).to_have_text('다크모드')
        check_text_contrast(page)
        assert page.evaluate("""() => document.querySelector('meta[name=theme-color]').content ===
            getComputedStyle(document.documentElement).getPropertyValue('--page-bg').trim()""")

        if width == 320:
            idle = check_search(page, '#gSearch', '#gSearchResults', width)
            expect(idle.locator('.gs-add-note')).to_be_disabled()
            expect(page.locator('#gSearchResults .gs-note-target')).to_contain_text('먼저 선택')
        page.evaluate('lsOpenInStudy(0)')
        row = check_search(page, '#gSearch', '#gSearchResults', width)
        if width == 320:
            check_note_toggle(page, row)
        page.locator('#tabList').click()
        page.locator('#lsSearchFab').click()
        row = check_search(page, '#lsGSearch', '#lsSearchResults', width)
        if width == 320:
            button = row.locator('.gs-add-note')
            expect_note_button(button, True)
            before = page.evaluate('words[0].note')
            button.click()
            expect_note_button(button, False)
            assert page.evaluate('words[0].note') == [before[0], before[2]]
        row.locator('.gs-deck').click()
        expect(page.locator('#front')).to_have_text(WORD)
        assert page.evaluate("activeDeckId === 'review'")
        if width == 320:
            page.reload(wait_until='load')
            assert page.evaluate("decks.find(d => d.id === 'main').words[0].note") == [before[0], before[2]]
        assert not errors, errors


def main():
    with ThreadingHTTPServer(('127.0.0.1', 0), partial(Quiet, directory=str(ROOT))) as server:
        Thread(target=server.serve_forever, daemon=True).start()
        try:
            with sync_playwright() as p:
                browser = p.chromium.launch(executable_path='/usr/bin/chromium', args=['--no-sandbox'])
                for width in (320, 390, 1280):
                    run(browser, f'http://127.0.0.1:{server.server_port}/', width)
                browser.close()
        finally:
            server.shutdown()
    print('Narrow and wide search results, note toggles, deck navigation, and theme controls passed.')


if __name__ == '__main__':
    main()
