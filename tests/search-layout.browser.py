"""Search results keep English readable on narrow study and list screens."""
import json
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread

from playwright.sync_api import expect, sync_playwright


ROOT = Path(__file__).resolve().parents[1]
WORD = 'counterbalance'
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
    page.locator(field).fill(WORD)
    row = page.locator(f'{results} .gs-row')
    expect(row.locator('.gs-eng')).to_have_text(WORD)
    expect(row.locator('.gs-deck')).to_have_text(DECK)
    expect(row.locator('.gs-spk')).to_be_visible()
    expect(row.locator('.gs-example')).to_be_visible()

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


def run(browser, base, width):
    with browser.new_context(viewport={'width': width, 'height': 840},
                             service_workers='block') as context:
        context.route('**/*', lambda route: route.continue_() if route.request.url.startswith(base)
                      else route.abort())
        context.add_init_script('''(() => {
            const {word, deck} = %s;
            localStorage.setItem('decks', JSON.stringify([
                {id: 'main', name: '기본 단어장', words: [{eng: 'house', kor: '집'}]},
                {id: 'review', kind: 'wrong', name: deck, words: [
                    {eng: word, kor: '균형을 맞추다. 반대쪽에 힘이나 무게를 주어 서로 상쇄하게 하다.', wrong: true},
                ]},
            ]));
            localStorage.setItem('activeDeckId', 'main');
            localStorage.setItem('darkMode', '0');
            localStorage.setItem('soundOn', '0');
        })();''' % json.dumps({'word': WORD, 'deck': DECK}))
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

        check_search(page, '#gSearch', '#gSearchResults', width)
        page.locator('#tabList').click()
        page.locator('#lsSearchFab').click()
        row = check_search(page, '#lsGSearch', '#lsSearchResults', width)
        row.locator('.gs-deck').click()
        expect(page.locator('#front')).to_have_text(WORD)
        assert page.evaluate("activeDeckId === 'review'")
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
    print('Narrow and wide search results, deck navigation, and theme controls passed.')


if __name__ == '__main__':
    main()
