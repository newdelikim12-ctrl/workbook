"""Table dimensions and merged cells survive editing, history and backup."""
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread

from playwright.sync_api import expect, sync_playwright


class Quiet(SimpleHTTPRequestHandler):
    def log_message(self, *_args):
        pass


def run(page):
    page.set_default_timeout(8000)
    page.locator('#tabCapture').tap()
    page.wait_for_selector('#cnGroupChips button')
    # A pre-layout table has no explicit alignment, widths or spans.
    values = ['두 단어', '영어', '🌱', '뜻']
    source = '\t'.join(values[:2]) + '\n' + '\t'.join(values[2:])
    page.evaluate("""async text => {
        const group=(await CaptureStore.listGroups())[0];
        await CaptureStore.addSentence(group.id,{text,sentenceTables:[{start:0,end:text.length}]});
        await CaptureNotebook.open();
    }""", source)
    sentence = page.locator('.cn-sentence-text')
    cells = sentence.locator('td')
    editor = page.locator('#cnTableEditor')
    fields = editor.locator('textarea.cn-cell')

    def edit_first_cell():
        cells.first.tap()
        expect(editor).to_be_hidden()
        cells.first.tap()

    def submit():
        editor.locator('button[type=submit]').tap()
        expect(editor).to_be_hidden()

    expect(cells).to_have_text(values)
    expect(cells.first).to_have_css('text-align', 'center')
    expect(cells.first).to_have_css('vertical-align', 'middle')
    # A tap in another cell cannot count towards the double tap on this one.
    cells.nth(1).tap()
    expect(editor).to_be_hidden()
    expect(sentence).to_have_attribute('contenteditable', 'false')
    edit_first_cell()
    expect(fields.first).to_be_focused()
    expect(fields.first).to_have_css('text-align', 'center')
    editor.locator('.cn-grid-style').tap()
    editor.locator('.cn-row-height').fill('96')
    editor.locator('.cn-col-width').fill('144')
    editor.locator('[data-align=right]').tap()
    expect(fields.first).to_have_css('text-align', 'right')
    assert editor.evaluate('e => e.scrollWidth <= e.clientWidth+1')
    submit()
    expect(cells.first).to_have_css('text-align', 'right')
    rect = cells.first.bounding_box()
    assert abs(rect['width']-144) <= 2 and abs(rect['height']-96) <= 2, rect
    page.wait_for_function("""async () => {
        const [item]=await CaptureStore.listItems();
        const table=item.sentenceTables[0];
        return table.widths?.[0]===144 && table.heights?.[0]===96;
    }""")

    # Span a rectangle with text in every cell, including spaces and a surrogate pair.
    edit_first_cell()
    fields.first.tap()
    editor.locator('.cn-merge').tap()
    editor.locator('td[data-row="1"][data-col="1"]').tap()
    editor.locator('.cn-merge-apply').tap()
    expect(fields).to_have_count(1)
    expect(fields).to_have_value(' '.join(values))
    submit()
    expect(cells).to_have_count(1)
    expect(cells).to_have_attribute('colspan', '2')
    expect(cells).to_have_attribute('rowspan', '2')
    expect(cells).to_have_text(' '.join(values))

    # Undo only the merge, leaving the previous layout change in place.
    sentence.press('Control+z')
    expect(cells).to_have_text(values)
    expect(cells.first).to_have_css('text-align', 'right')
    sentence.press('Control+y')
    expect(cells).to_have_count(1)
    page.wait_for_function('async () => (await CaptureStore.listItems())[0].sentenceTables[0].merges?.length===1')
    assert page.evaluate("""async () => {
        const store=CaptureStore,raw=await store.exportArchiveData();
        const [restored]=store.prepareArchiveRestore(raw).items;
        const original=raw.items[0];
        if(restored.text!==original.text ||
           JSON.stringify(restored.sentenceTables)!==JSON.stringify(original.sentenceTables))return false;
        // Overlapping spans must be rejected before a backup can replace user data.
        const spans=original.sentenceTables[0].merges;
        spans.push({...spans[0]});
        try{store.prepareArchiveRestore(raw);return false;}catch{return true;}
    }""")

    page.reload(wait_until='domcontentloaded')
    page.locator('#tabCapture').tap()
    expect(cells).to_have_count(1)
    edit_first_cell()
    editor.locator('.cn-split').tap()
    assert fields.evaluate_all('fields=>fields.map(f=>f.value)') == values
    page.keyboard.press('Escape')
    expect(editor).to_be_hidden()
    expect(cells).to_have_count(1)
    edit_first_cell()
    editor.locator('.cn-split').tap()
    editor.locator('.cn-grid-style').tap()
    editor.locator('[data-align=center]').tap()
    submit()
    expect(cells).to_have_text(values)
    expect(cells.first).to_have_css('text-align', 'center')
    assert sentence.text_content() == source

    # Split one ordinary cell. The cell beneath it must keep its full width.
    edit_first_cell()
    editor.locator('.cn-split').tap()
    editor.locator('.cn-split-col').tap()
    expect(fields).to_have_count(5)
    fields.nth(1).fill('새 칸')
    submit()
    expect(cells).to_have_text([values[0], '새 칸', *values[1:]])
    expect(cells.nth(3)).to_have_attribute('colspan', '2')
    assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')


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
    print('Capture grid sizing, alignment, merge, split, history and backup passed.')
