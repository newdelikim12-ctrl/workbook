"""Check the painted edges of real feed images and list previews."""
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from io import BytesIO
from pathlib import Path
from threading import Thread

from PIL import Image
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]


class Quiet(SimpleHTTPRequestHandler):
    def log_message(self, *_args):
        pass


def photo_bounds(host):
    host.evaluate("el => el.scrollIntoView({block:'center', behavior:'instant'})")
    host.locator('img').wait_for()
    image = Image.open(BytesIO(host.screenshot())).convert('RGB')
    # Locate the test photo within any letterboxing. Sample the painted
    # corners, since rounded clips don't change the DOM bounding rectangle.
    def red(x, y):
        r, g, b = image.getpixel((x, y))
        return r > 220 and g < 40 and b < 40

    xs = [x for x in range(image.width) if red(x, image.height // 2)]
    ys = [y for y in range(image.height) if red(image.width // 2, y)]
    assert xs and ys, 'No photo pixels across the preview center'
    corners = [red(x, y) for y in (ys[0] + 1, ys[-1] - 1) for x in (xs[0] + 1, xs[-1] - 1)]
    return len(xs), len(ys), corners


def run(browser, base):
    page = browser.new_page(viewport={'width': 390, 'height': 844}, has_touch=True,
                            is_mobile=True, service_workers='block')
    page.route('https://**/*', lambda route: route.abort())
    page.goto(base, wait_until='domcontentloaded')
    page.locator('#tabCapture').tap()
    page.wait_for_selector('#cnGroupChips button')
    page.evaluate("""async () => {
      const [group] = await CaptureStore.listGroups();
      async function photo(w, h) {
        const canvas = document.createElement('canvas');
        canvas.width = w; canvas.height = h;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = 'red'; ctx.fillRect(0, 0, w, h);
        const blob = await new Promise(done => canvas.toBlob(done));
        return new File([blob], 'sample.png', {type: blob.type});
      }
      const files = [await photo(300, 200), await photo(200, 300), await photo(300, 200)];
      const [, portrait, rotated] = await CaptureStore.addFiles(group.id, files);
      await CaptureStore.updateItem(portrait.id, {title:'사진', caption:'저장한 메모'});
      await CaptureStore.updateItem(rotated.id, {rotation:90});
      await CaptureNotebook.open();
    }""")
    hosts = page.locator('#cnItems .cn-media-host')

    def check(mode):
        for index, ratio in enumerate((3 / 2, 2 / 3, 2 / 3)):
            w, h, corners = photo_bounds(hosts.nth(index))
            assert all(corners), (mode, index, w, h, corners)
            assert abs(w - h * ratio) <= 2, (mode, index, w, h, ratio)

    check('feed')
    page.locator('[data-action=mode-list]').tap()
    check('list')
    page.set_viewport_size({'width': 744, 'height': 780})
    check('list after unfolding')
    page.close()


if __name__ == '__main__':
    with ThreadingHTTPServer(('127.0.0.1', 0), partial(Quiet, directory=str(ROOT))) as server:
        Thread(target=server.serve_forever, daemon=True).start()
        with sync_playwright() as p:
            browser = p.chromium.launch(executable_path='/usr/bin/chromium', args=['--no-sandbox'])
            run(browser, f'http://127.0.0.1:{server.server_port}/')
            browser.close()
        server.shutdown()
    print('Whole photo corners and aspect ratios passed in feed and list.')
