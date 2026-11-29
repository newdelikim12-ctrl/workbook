"""Check mobile browser gestures and page-level zoom shortcuts in Chromium."""

from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread

from playwright.sync_api import sync_playwright


ROOT = Path(__file__).resolve().parents[1]


class Quiet(SimpleHTTPRequestHandler):
    def log_message(self, *_args):
        pass


def run_mobile(browser, url):
    with browser.new_context(
        viewport={"width": 390, "height": 844},
        is_mobile=True,
        has_touch=True,
        service_workers="block",
    ) as context:
        context.route("https://**/*", lambda route: route.abort())
        page = context.new_page()
        page.goto(url, wait_until="domcontentloaded")
        session = context.new_cdp_session(page)

        def touch(kind, points):
            session.send("Input.dispatchTouchEvent", {
                "type": kind,
                "touchPoints": [{"x": x, "y": y, "id": i} for i, (x, y) in enumerate(points)],
            })

        touch("touchStart", [(180, 290), (210, 290)])
        for spread in range(21, 142, 6):
            touch("touchMove", [(195 - spread, 290), (195 + spread, 290)])
            page.wait_for_timeout(16)
        touch("touchEnd", [])
        assert page.evaluate("visualViewport.scale") == 1, "Pinch changed the viewport scale"

        title = page.locator("#studyView h2").first.bounding_box()
        x, y = title["x"] + title["width"] / 2, title["y"] + title["height"] / 2
        page.touchscreen.tap(x, y)
        page.touchscreen.tap(x, y)
        page.wait_for_timeout(350)
        assert page.evaluate("visualViewport.scale") == 1, "Double tap changed the viewport scale"

        touch("touchStart", [(195, 750)])
        for y in range(735, 449, -15):
            touch("touchMove", [(195, y)])
            page.wait_for_timeout(16)
        touch("touchEnd", [])
        page.wait_for_function("scrollY > 100")

        for selector in ("#rangeFrom", "#autoPlaySpeed", "#wordEditEng"):
            assert page.locator(selector).evaluate("el => parseFloat(getComputedStyle(el).fontSize)") >= 16


def run_desktop(browser, url):
    with browser.new_context(service_workers="block") as context:
        context.route("https://**/*", lambda route: route.abort())
        page = context.new_page()
        page.goto(url, wait_until="domcontentloaded")
        dialog = page.locator("#moveWordsDialog")
        dialog.evaluate("el => el.showModal()")
        target = dialog.locator("select")
        result = target.evaluate("""el => {
          const options = {bubbles: true, cancelable: true};
          const key = (value, modifier) => el.dispatchEvent(new KeyboardEvent('keydown', {
            ...options, key: value, [modifier]: true,
          }));
          const wheel = modifier => el.dispatchEvent(new WheelEvent('wheel', {
            ...options, deltaY: 100, [modifier]: true,
          }));
          return {
            zoomKeys: ['ctrlKey', 'metaKey'].every(modifier => ['+', '=', '-'].every(k => !key(k, modifier))),
            zoomWheel: !wheel('ctrlKey') && !wheel('metaKey'),
            safariGestures: ['gesturestart', 'gesturechange'].every(type => !el.dispatchEvent(new Event(type, options))),
            ordinaryEvents: key('+', 'shiftKey') && key('ArrowDown', 'shiftKey') && wheel('shiftKey'),
          };
        }""")
        assert all(result.values()), result


def main():
    with ThreadingHTTPServer(("127.0.0.1", 0), partial(Quiet, directory=str(ROOT))) as server:
        thread = Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            url = f"http://127.0.0.1:{server.server_address[1]}/"
            with sync_playwright() as playwright:
                browser = playwright.chromium.launch(executable_path="/usr/bin/chromium", headless=True)
                run_mobile(browser, url)
                run_desktop(browser, url)
                browser.close()
            print("Mobile gestures, touch scrolling, and desktop zoom events passed")
        finally:
            server.shutdown()
            thread.join()


if __name__ == "__main__":
    main()
