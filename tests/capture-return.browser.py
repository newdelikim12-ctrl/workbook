"""Saving an edited photo keeps the same place in a long capture feed."""
from functools import partial
from http.server import ThreadingHTTPServer
from pathlib import Path
from threading import Thread
import importlib.util

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('recall', ROOT / 'tests/capture-recall.browser.py')
r = importlib.util.module_from_spec(spec)
spec.loader.exec_module(r)


def run(browser, base):
    page = browser.new_page(viewport={'width': 390, 'height': 844}, has_touch=True,
                            is_mobile=True, service_workers='block')
    page.set_default_timeout(10000)
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.route('https://**/*', lambda route: route.abort())
    page.goto(base, wait_until='domcontentloaded')
    page.locator('#tabCapture').tap()
    page.wait_for_selector('#cnGroupChips button')
    target = page.evaluate("""async () => {
      const group = (await CaptureStore.listGroups())[0];
      const canvas = document.createElement('canvas');
      canvas.width = 480; canvas.height = 720;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#eff4fc'; ctx.fillRect(0, 0, 480, 720);
      const blob = await new Promise(done => canvas.toBlob(done));
      const files = Array.from({length: 20}, (_, i) => new File([blob], i+'.png', {type: blob.type}));
      const added = await CaptureStore.addFiles(group.id, files);
      await CaptureNotebook.open();
      return added[10].id;
    }""")
    # Traverse the feed so the photos above the target have their actual heights.
    cards = page.locator('#cnItems .cn-item')
    for i in range(0, 13, 2):
        cards.nth(i).evaluate("c=>c.scrollIntoView({block:'center',behavior:'instant'})")
        cards.nth(i).locator('.cn-capture-image').wait_for()
    card = r.card(page, target)
    page.wait_for_function("document.querySelectorAll('#cnItems .cn-item:nth-child(-n+13) img').length === 13")
    for viewer in [False, True]:
        card.evaluate("c=>scrollBy(0,c.getBoundingClientRect().top-115)")
        before = card.bounding_box()['y']
        if viewer:
            card.locator('.cn-capture-image').tap()
            page.wait_for_selector('#cnViewer .cn-capture-image')
            page.locator('#cnViewer [data-action="viewer-edit-image"]').tap()
            page.wait_for_selector('#cneDialog[data-state=ready][open]')
            r.action(page, 'rotate').tap()
        else:
            r.open_editor(page, target)
            r.tool(page, 'mask')
            r.drag(page, (.25, .35), (.75, .55))
        expected = r.draft(page)
        r.action(page, 'save').tap()
        page.wait_for_function('!CaptureNotebook.hasOpenDialog()')
        after = card.bounding_box()['y']
        assert abs(after - before) <= 4, (viewer, before, after)
        assert r.displayed(page, r.card_image(target))['hash'] == expected['hash']

    # A photo caption edit should not rebuild the feed either.
    before = card.bounding_box()['y']
    r.open_menu_action(page, target, 'edit-item').tap()
    page.locator('#cnField-caption').fill('자료 메모')
    page.locator('#cnEditor button[type=submit]').tap()
    card.locator('.cn-caption').wait_for()
    assert card.locator('.cn-caption').inner_text() == '자료 메모'
    assert abs(card.bounding_box()['y'] - before) <= 4

    # A slow preview must not pull the reader back after they scroll on.
    card.evaluate("c=>scrollBy(0,c.getBoundingClientRect().top-240)")
    r.open_editor(page, target)
    r.action(page, 'rotate').tap()
    expected = r.draft(page)
    page.evaluate("""() => {
      const media = window.CaptureMedia;
      const gate = new Promise(done => window.releasePreview = done);
      window.CaptureMedia = {...media, async mount(...args) {
        await gate;
        return media.mount(...args);
      }};
    }""")
    r.action(page, 'save').tap()
    page.locator('#cneDialog').wait_for(state='hidden')
    start = page.evaluate('scrollY')
    page.mouse.move(170, 500)
    page.mouse.wheel(0, 180)
    page.wait_for_function('start => scrollY >= start + 175', arg=start)
    moved = page.evaluate('scrollY')
    page.evaluate('releasePreview()')
    page.wait_for_function('!CaptureNotebook.hasOpenDialog()')
    assert r.displayed(page, r.card_image(target))['hash'] == expected['hash']
    page.evaluate('() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))')
    assert abs(page.evaluate('scrollY') - moved) <= 4
    assert not errors, errors
    page.close()


if __name__ == '__main__':
    with ThreadingHTTPServer(('127.0.0.1', 0), partial(r.Quiet, directory=str(ROOT))) as server:
        Thread(target=server.serve_forever, daemon=True).start()
        with sync_playwright() as p:
            browser = p.chromium.launch(executable_path='/usr/bin/chromium', args=['--no-sandbox'])
            run(browser, f'http://127.0.0.1:{server.server_port}/')
            browser.close()
        server.shutdown()
    print('Capture feed position after annotation, rotation, caption edit and manual scrolling passed.')
