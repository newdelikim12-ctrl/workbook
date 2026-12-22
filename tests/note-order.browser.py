"""Reorder bilingual card notes without losing edits or saving canceled changes."""
import json
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread

from playwright.sync_api import expect, sync_playwright


ROOT = Path(__file__).resolve().parents[1]
ORIGINAL = [{'eng': 'home', 'kor': '집'}, {'eng': 'garden', 'kor': '정원'}]
EDITED = {'eng': 'garden\nbackyard', 'kor': '정원\n뒷마당'}
ADDED = {'eng': 'roof', 'kor': '지붕'}


class Quiet(SimpleHTTPRequestHandler):
    def log_message(self, *_args):
        pass


def fill_row(row, pair):
    fields = row.locator('textarea')
    fields.nth(0).fill(pair['eng'])
    fields.nth(1).fill(pair['kor'])


def check_rows(rows, expected):
    expect(rows).to_have_count(len(expected))
    for i, pair in enumerate(expected):
        row = rows.nth(i)
        fields = row.locator('textarea')
        expect(fields).to_have_count(2)
        expect(fields.nth(0)).to_have_value(pair['eng'])
        expect(fields.nth(1)).to_have_value(pair['kor'])
        expect(row.locator('.nr-up')).to_be_enabled(enabled=i > 0)
        expect(row.locator('.nr-down')).to_be_enabled(enabled=i < len(expected) - 1)
        expect(row.locator('.nr-del')).to_be_enabled()


def check_layout(page):
    assert page.evaluate("""() => {
        const root = document.documentElement;
        const dialog = document.querySelector('#noteBack .cf-box');
        const list = document.querySelector('#noteRows');
        if ([root, dialog, list].some(el => el.scrollWidth > el.clientWidth + 1)) return false;
        return Array.from(list.querySelectorAll('.note-row')).every(row => {
            const bounds = row.getBoundingClientRect();
            const boxes = Array.from(row.querySelectorAll('textarea,.nr-up,.nr-down,.nr-del'),
                el => el.getBoundingClientRect());
            return boxes.every((b, i) => b.width > 0 && b.height > 0 &&
                b.left >= bounds.left - 1 && b.right <= bounds.right + 1 &&
                boxes.slice(0, i).every(a => a.right <= b.left || a.left >= b.right ||
                    a.bottom <= b.top || a.top >= b.bottom));
        });
    }"""), 'Note controls overlap or overflow'


def check_card(page, expected):
    items = page.locator('#cardNote .nt-item')
    expect(items.first).to_be_visible()
    expect(items).to_have_count(len(expected))
    for field in ('eng', 'kor'):
        assert items.locator('.nt-' + field).all_text_contents() == [n[field] for n in expected]


def run(browser, base, width):
    mobile = width == 320
    with browser.new_context(viewport={'width': width, 'height': 800}, is_mobile=mobile,
                             has_touch=mobile, service_workers='block') as context:
        context.route('**/*', lambda route: route.continue_() if route.request.url.startswith(base)
                      else route.abort())
        context.add_init_script("""(() => {
            if (localStorage.getItem('decks')) return;
            localStorage.setItem('decks', JSON.stringify([
                {id:'main', name:'기본 단어장', words:[{eng:'house', kor:'주택', note:%s}]}
            ]));
            localStorage.setItem('activeDeckId', 'main');
            localStorage.setItem('soundOn', '0');
        })();""" % json.dumps(ORIGINAL))
        page = context.new_page()
        errors = []
        page.on('pageerror', lambda error: errors.append(str(error)))
        page.goto(base)
        page.evaluate('lsOpenInStudy(0); cardReveal(true)')
        opener = page.locator('#cardNoteAdd')
        editor = page.locator('#noteBack')
        rows = editor.locator('.note-row')
        opener.click()
        check_rows(rows, ORIGINAL)
        check_layout(page)

        rows.first.locator('.nr-down').click()
        check_rows(rows, ORIGINAL[::-1])
        rows.first.locator('.nr-del').click()
        check_rows(rows, ORIGINAL[:1])
        rows.first.locator('.nr-del').click()
        check_rows(rows, [{'eng': '', 'kor': ''}])
        editor.locator('.cf-cancel').click()
        expect(editor).to_be_hidden()
        check_card(page, ORIGINAL)

        # Selecting a later field immediately on open must keep keyboard focus.
        assert opener.evaluate("""button => {
            button.click();
            const fields = document.querySelectorAll('#noteRows textarea');
            const ready = document.activeElement === fields[0];
            fields[fields.length - 1].focus();
            return ready;
        }""")
        check_rows(rows, ORIGINAL)
        expect(rows.last.locator('textarea').last).to_be_focused()
        fill_row(rows.last, EDITED)
        rows.last.locator('.nr-up').click()
        check_rows(rows, [EDITED, ORIGINAL[0]])
        page.keyboard.press('Escape')
        expect(editor).to_be_hidden()
        check_card(page, ORIGINAL)

        opener.click()
        check_rows(rows, ORIGINAL)
        fill_row(rows.last, EDITED)
        editor.locator('#noteAddRow').click()
        fill_row(rows.last, ADDED)
        rows.last.locator('.nr-up').click()
        check_rows(rows, [ORIGINAL[0], ADDED, EDITED])
        check_layout(page)
        rows.last.locator('.nr-up').click()
        rows.first.locator('.nr-down').click()
        saved = [EDITED, ORIGINAL[0], ADDED]
        check_rows(rows, saved)
        editor.locator('.cf-ok').click()
        expect(editor).to_be_hidden()
        check_card(page, saved)

        page.reload()
        page.evaluate('lsOpenInStudy(0); cardReveal(true)')
        check_card(page, saved)
        opener.click()
        check_rows(rows, saved)
        assert not errors, errors


def main():
    with ThreadingHTTPServer(('127.0.0.1', 0), partial(Quiet, directory=str(ROOT))) as server:
        Thread(target=server.serve_forever, daemon=True).start()
        try:
            with sync_playwright() as p:
                browser = p.chromium.launch(executable_path='/usr/bin/chromium', args=['--no-sandbox'])
                for width in (320, 1280):
                    run(browser, f'http://127.0.0.1:{server.server_port}/', width)
                browser.close()
        finally:
            server.shutdown()
    print('Mobile and desktop note ordering, cancellation, and persistence passed.')


if __name__ == '__main__':
    main()
