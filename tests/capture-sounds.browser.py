"""One cue for each committed capture action, none for input or no-ops."""
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread

from playwright.sync_api import expect, sync_playwright


class Quiet(SimpleHTTPRequestHandler):
    def log_message(self, *_args):
        pass


def run(page):
    page.locator('#tabCapture').tap()
    page.wait_for_selector('#cnGroupChips button')
    page.set_default_timeout(8000)
    page.evaluate('()=>{window.cues=[]; window.playSound=name=>cues.push(name)}')

    def cues(*expected):
        actual = page.evaluate('cues.splice(0)')
        assert actual == list(expected), (actual, expected)

    page.locator('[data-action=preset-settings]').tap()
    page.locator('#cnPresetSettings [data-preset="2"] button').tap()
    page.keyboard.press('Escape')
    expect(page.locator('#cnPresetSettings')).to_be_hidden()
    cues('expand', 'format', 'esc')
    page.locator('[data-action=sentence-bottom]').tap()
    field = page.locator('#cnField-text')
    field.fill('공백과 서식')
    field.press('Alt+2')
    field.press('Alt+2')
    field.press('Control+z')
    field.press('Control+y')
    cues('memo', 'format', 'undo', 'redo')
    slider = page.locator('#cnSentenceSize')
    slider.evaluate("""el=>{
        for(const n of [45,50,55,60]){el.value=n;el.dispatchEvent(new Event('input'))}
        el.dispatchEvent(new Event('change'));
    }""")
    cues('format')
    field.press('Control+Enter')
    text = page.locator('.cn-sentence-text')
    expect(text).to_have_text('    * 공백과 서식')
    cues('add')
    text.evaluate('el=>{el.focus();getSelection().selectAllChildren(el)}')
    page.keyboard.press('Alt+1')
    expect(page.locator('#cnStatus')).to_contain_text('문장을 저장')
    cues('format')
    # Deselect the saved text before opening the menu.
    page.evaluate('getSelection().removeAllRanges()')
    menu = page.locator('.cn-menu-trigger')
    menu.tap()
    menu.tap()
    cues('expand', 'collapse')
    page.locator('[data-action=mode-list]').tap()
    before = text.element_handle()
    page.locator('[data-action=mode-list]').tap()
    page.locator('#cnSearch').fill('  ')
    assert before.evaluate('el=>el.isConnected')
    cues('toggle')
    page.evaluate("""async () => {
        const group=(await CaptureStore.listGroups())[0].id;
        const blob=await new Promise(done=>document.createElement('canvas').toBlob(done));
        await CaptureStore.addFiles(group,[new File([blob],'image.png',{type:blob.type})]);
        await CaptureNotebook.open();
    }""")
    page.locator('.cn-capture-image').tap()
    expect(page.locator('#cnViewer .cn-zoom button').last).to_be_enabled()
    page.keyboard.press('Control+=')
    page.locator('#cnViewer .cn-zoom button').first.tap()
    page.keyboard.press('Escape')
    expect(page.locator('#cnViewer')).to_be_hidden()
    cues('expand', 'zoom', 'zoom', 'esc')


if __name__ == '__main__':
    root = Path(__file__).resolve().parents[1]
    with ThreadingHTTPServer(('127.0.0.1', 0), partial(Quiet, directory=str(root))) as server:
        Thread(target=server.serve_forever, daemon=True).start()
        with sync_playwright() as p:
            browser = p.chromium.launch(executable_path='/usr/bin/chromium', args=['--no-sandbox'])
            page = browser.new_page(viewport={'width': 360, 'height': 760}, has_touch=True,
                                    is_mobile=True, service_workers='block')
            errors = []
            page.on('pageerror', lambda err: errors.append(str(err)))
            page.route('https://**/*', lambda route: route.abort())
            page.goto(f'http://127.0.0.1:{server.server_port}/', wait_until='domcontentloaded')
            run(page)
            assert not errors, errors
            browser.close()
        server.shutdown()
    print('Capture editing, menus, zoom and no-op sound feedback passed.')
