"""Touch scrolling in capture editors with only the area above a keyboard visible."""
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread

from playwright.sync_api import expect, sync_playwright


class Quiet(SimpleHTTPRequestHandler):
    def log_message(self, *_args):
        pass


def drag(page, target, dy=0, dx=0):
    # Filling an auto-growing memo schedules a caret adjustment for the next
    # frame. Position the drag target after that layout, before touching it.
    target.evaluate("""async el => {
        const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
        await frame();
        await frame();
        el.scrollIntoView({block:'center', behavior:'instant'});
        await frame();
    }""")
    x, y, before = target.evaluate("""el => {
        const r = el.getBoundingClientRect();
        const fraction = el.type === 'range' ? (el.value - el.min)/(el.max - el.min) : 0.5;
        const x = r.x + 10 + fraction * (r.width - 20), y = r.y + r.height / 2;
        if (!el.contains(document.elementFromPoint(x,y))) throw Error('Drag target obscured');
        return [x, y, (el.closest('dialog') || document.scrollingElement).scrollTop];
    }""")
    session = page.context.new_cdp_session(page)
    try:
        for step in range(9):
            session.send('Input.dispatchTouchEvent', {
                'type': 'touchMove' if step else 'touchStart',
                'touchPoints': [dict(x=x+dx*step/8, y=y+dy*step/8, id=1)],
            })
        page.wait_for_timeout(160)  # Settle before lifting so this isn't a fling.
        session.send('Input.dispatchTouchEvent', {'type': 'touchEnd', 'touchPoints': []})
        page.wait_for_timeout(160)
    finally:
        session.detach()
    after = target.evaluate("el => (el.closest('dialog') || document.scrollingElement).scrollTop")
    if dy:
        assert (after-before) * (1 if dy < 0 else -1) > 30, (target, dy, before, after)
    else:
        assert abs(after-before) < 3, 'Horizontal size change scrolled the page'


def run(page):
    page.locator('#tabCapture').tap()
    page.wait_for_selector('#cnGroupChips button')
    page.evaluate("""async () => {
        const group = (await CaptureStore.listGroups())[0].id;
        const blob = await new Promise(done => document.createElement('canvas').toBlob(done));
        const [image] = await CaptureStore.addFiles(group,[new File([blob],'card.png',{type:blob.type})]);
        await CaptureStore.updateItem(image.id,{title:'근로기준법 상 사용자 / 사업경영담당자',caption:'메모'});
        await CaptureStore.addNote(group,'다음 항목');
        await CaptureNotebook.open();
    }""")
    # Adjacent fields of one photo must not share a double-tap.
    page.locator('.cn-caption').tap()
    page.locator('.cn-title-button').tap()
    expect(page.locator('.cn-title-form, .cn-memo-form')).to_have_count(0)
    page.locator('.cn-title-button').tap()
    form = page.locator('.cn-title-form')
    field = form.locator('.cn-inline-input')
    expect(field).to_be_focused()
    slider = form.locator('.cn-title-size')
    for selector in ['.cn-inline-input', '.cn-title-bold', '.cn-format-hint', '.cn-title-preview']:
        drag(page, form.locator(selector), dy=-100)
        expect(field).to_be_focused()
    drag(page, form.locator('.cn-title-preview'), dy=90)
    expect(slider).to_have_value('100')
    expect(form.locator('.cn-title-bold')).to_have_attribute('aria-pressed', 'false')
    drag(page, slider, dx=120)
    assert int(slider.input_value()) > 100
    drag(page, form.locator('.cn-title-preview'), dy=-100)
    save = form.locator('button[type=submit]')
    assert save.evaluate("""el => {
        const r = el.getBoundingClientRect();
        return r.top > 0 && r.bottom < document.querySelector('#tabBar').getBoundingClientRect().top;
    }""")
    save.tap()
    expect(form).to_have_count(0)

    page.locator('.cn-caption').tap()
    expect(page.locator('.cn-memo-form')).to_have_count(0)
    page.locator('.cn-caption').tap()
    memo = page.locator('.cn-memo-form')
    long_text = '첫 줄' + '\n다음 줄' * 13
    memo.locator('textarea').fill(long_text)
    drag(page, memo.locator('textarea'), dy=-100)
    drag(page, memo.locator('.cn-memo-preview'), dy=90)
    expect(memo.locator('textarea')).to_have_value(long_text)
    memo.locator('button[type=submit]').tap()
    expect(memo).to_have_count(0)

    page.locator('[data-action=sentence-bottom]').tap()
    editor = page.locator('#cnEditor')
    editor.locator('#cnField-text').fill(long_text)
    drag(page, editor.locator('#cnSentencePreview'), dy=85)
    drag(page, editor.locator('#cnSentencePreview'), dy=-85)
    editor.locator('button[type=submit]').tap()
    expect(editor).to_be_hidden()
    print('Capture title, memo and sentence touch scrolling and font slider passed')


if __name__ == '__main__':
    root = Path(__file__).resolve().parents[1]
    with ThreadingHTTPServer(('127.0.0.1', 0), partial(Quiet, directory=str(root))) as server:
        Thread(target=server.serve_forever, daemon=True).start()
        with sync_playwright() as playwright:
            browser = playwright.chromium.launch(executable_path='/usr/bin/chromium', args=['--no-sandbox'])
            page = browser.new_page(viewport={'width': 750, 'height': 364}, is_mobile=True,
                                    has_touch=True, service_workers='block')
            page.route('https://**/*', lambda route: route.abort())
            page.goto(f'http://127.0.0.1:{server.server_port}/')
            run(page)
            browser.close()
        server.shutdown()
