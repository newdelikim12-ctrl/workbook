"""The active capture line stays above a keyboard that covers the layout viewport."""
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread

from playwright.sync_api import TimeoutError as PlaywrightTimeout, expect, sync_playwright


class Quiet(SimpleHTTPRequestHandler):
    def log_message(self, *_args):
        pass


def keyboard(page, height, top=0):
    # Keep the real VisualViewport object and its listeners. Samsung Internet
    # and mobile Safari can move and shrink this area without resizing the page.
    page.evaluate("""([height,top]) => {
        const v = visualViewport;
        Object.defineProperties(v, {
            height: {configurable:true, value:height},
            offsetTop: {configurable:true, value:top}
        });
        v.dispatchEvent(new Event('resize'));
        v.dispatchEvent(new Event('scroll'));
    }""", [height, top])
    assert page.evaluate('innerHeight') == page.viewport_size['height']


def visible_line(page, field):
    expect(field).to_be_focused()
    assert field.evaluate("el => el.inputMode !== 'none' && !el.readOnly")
    try:
        page.wait_for_function("""async () => {
            if(!window.lineBounds()?.visible)return false;
            await new Promise(requestAnimationFrame);
            return window.lineBounds()?.visible;
        }""", timeout=4000)
    except PlaywrightTimeout as exc:
        raise AssertionError((field, page.viewport_size, page.evaluate('window.lineBounds()'))) from exc


def run(page, url):
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    page.route('https://**/*', lambda route: route.abort())
    page.goto(url, wait_until='domcontentloaded')
    page.locator('#tabCapture').tap()
    page.wait_for_selector('#cnGroupChips button')
    page.evaluate("""async () => {
        const group = (await CaptureStore.listGroups())[0].id;
        await CaptureStore.addNote(group, '첫 메모');
        await CaptureStore.addSentence(group, {
            text: Array.from({length:48}, (_,i) => '복습 문장 '+(i+1)).join('\\n')
        });
        await CaptureNotebook.open();
        window.lineBounds = () => {
            const el = document.activeElement, box = el.getBoundingClientRect();
            const v = visualViewport, dialog = el.closest('dialog')?.getBoundingClientRect();
            const nav = document.querySelector('#tabBar').getBoundingClientRect();
            const min = Math.max(v.offsetTop, box.top, dialog?.top ?? 0);
            const max = Math.min(v.offsetTop+v.height, box.bottom,
                dialog?.bottom ?? (nav.height ? nav.top : innerHeight));
            let top, bottom;
            if(el.isContentEditable) {
                const sel = getSelection();
                if(!sel.rangeCount || !sel.isCollapsed || !el.contains(sel.focusNode))return null;
                ({top,bottom} = sel.getRangeAt(0).getBoundingClientRect());
            } else if(el.tagName === 'TEXTAREA') {
                // These fixture lines are intentionally too short to wrap.
                const line = el.value.slice(0,el.selectionEnd).split('\\n').length-1;
                const css = getComputedStyle(el), h = parseFloat(css.lineHeight);
                top = box.top + el.clientTop + parseFloat(css.paddingTop) + line*h - el.scrollTop;
                bottom = top+h;
            }
            return {min,max,top,bottom,visible:bottom>top && top>=min-1 && bottom<=max+1};
        };
    }""")
    screen = page.viewport_size
    height = screen['height']
    # The keyboard arrives after focus. Use real key actions without letting
    # Playwright scroll a locator into view between keystrokes.
    note = page.locator('.cn-note-text')
    memo = page.locator('.cn-memo-form textarea')
    note.tap()
    expect(memo).to_have_count(0)
    note.tap()
    expect(memo).to_be_focused()
    keyboard(page, 310, 24)
    visible_line(page, memo)
    page.keyboard.press('Control+End')
    page.keyboard.insert_text('\n추가 줄' * 18)
    visible_line(page, memo)
    page.keyboard.press('Control+Home')
    visible_line(page, memo)
    page.keyboard.press('Control+Enter')
    expect(memo).to_have_count(0)
    keyboard(page, height)
    assert note.text_content() == '첫 메모' + '\n추가 줄' * 18

    # The last card is taller than the screen. Scrolling the whole field
    # into view cannot put both the first and the last line above the IME.
    sentence = page.locator('.cn-sentence-text')
    sentence.press('Enter')
    expect(sentence).to_have_attribute('contenteditable', 'plaintext-only')
    page.keyboard.press('Control+End')
    keyboard(page, 300, 32)
    visible_line(page, sentence)
    page.keyboard.insert_text(' 끝')
    visible_line(page, sentence)
    page.keyboard.press('Control+Home')
    visible_line(page, sentence)
    page.keyboard.press('Control+End')
    visible_line(page, sentence)
    # Enter can create a caret with no client rect on a new empty line.
    # The user needs to see that line before the first character is typed.
    page.keyboard.press('Enter')
    page.wait_for_function("""() => {
        const bottom = document.activeElement.getBoundingClientRect().bottom;
        return bottom > visualViewport.offsetTop+16 && bottom <= visualViewport.offsetTop+visualViewport.height;
    }""", timeout=4000)
    page.keyboard.insert_text('새 줄')
    visible_line(page, sentence)
    # Chrome may also resize both viewports. The fixed navigation now
    # sits inside the visible page, overlapping its bottom few lines.
    page.set_viewport_size(dict(width=screen['width'], height=364))
    keyboard(page, 364)
    page.keyboard.press('Control+Home')
    visible_line(page, sentence)
    page.keyboard.press('Control+End')
    visible_line(page, sentence)
    page.keyboard.press('Control+Enter')
    page.wait_for_function(r"async () => (await CaptureStore.listItems()).some(i => i.text.endsWith('48 끝\n새 줄'))")
    page.set_viewport_size(screen)
    keyboard(page, height)

    # A modal scrolls independently of the open notebook behind it.
    page.locator('[data-action=sentence-bottom]').tap()
    field = page.locator('#cnField-text')
    expect(field).to_be_focused()
    before = page.evaluate('scrollY')
    keyboard(page, 320, 40)
    page.keyboard.insert_text('입력' + '\n계속' * 22)
    visible_line(page, field)
    page.keyboard.press('Control+Home')
    visible_line(page, field)
    assert abs(page.evaluate('scrollY')-before) < 2
    page.keyboard.press('Escape')
    expect(page.locator('#cnEditor')).to_be_hidden()
    assert not errors, errors


if __name__ == '__main__':
    root = Path(__file__).resolve().parents[1]
    with ThreadingHTTPServer(('127.0.0.1', 0), partial(Quiet, directory=str(root))) as server:
        Thread(target=server.serve_forever, daemon=True).start()
        with sync_playwright() as p:
            browser = p.chromium.launch(executable_path='/usr/bin/chromium', args=['--no-sandbox'])
            for width, height in [(390, 844), (750, 790)]:
                page = browser.new_page(viewport=dict(width=width, height=height),
                                        is_mobile=True, has_touch=True, service_workers='block')
                run(page, f'http://127.0.0.1:{server.server_port}/')
                page.close()
            browser.close()
        server.shutdown()
    print('Capture keyboard, inline memo, sentence caret and dialog visibility passed.')
