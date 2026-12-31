"""Create, convert and re-edit capture tables on a narrow touch screen."""
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from io import BytesIO
from pathlib import Path
from threading import Thread

from PIL import Image
from playwright.sync_api import expect, sync_playwright


class Quiet(SimpleHTTPRequestHandler):
    def log_message(self, *_args):
        pass


def submit(dialog):
    dialog.locator('button[type=submit]').tap()
    expect(dialog).to_be_hidden()


def run(page):
    page.set_default_timeout(9000)
    page.locator('#tabCapture').tap()
    page.wait_for_selector('#cnGroupChips button')
    editor = page.locator('#cnEditor')
    grid = page.locator('#cnTableEditor')
    cells = grid.locator('textarea.cn-cell')
    tool = '.cn-memo-style:visible button.cn-table-tool'

    # Create a table without typing delimiters. Tab should stay in the grid.
    page.locator('[data-action=sentence-bottom]').tap()
    editor.locator(tool).tap()
    expect(cells).to_have_count(4)
    grid.locator('.cn-add-row').tap()
    expect(cells).to_have_count(6)
    grid.locator('.cn-add-col').tap()
    expect(cells).to_have_count(9)
    cells.first.fill('단어')
    page.keyboard.press('Tab')
    expect(cells.nth(1)).to_be_focused()
    cells.nth(1).fill('뜻')
    cells.last.fill('<b>그대로</b>')
    assert grid.evaluate('d => d.scrollWidth <= d.clientWidth + 1')
    submit(grid)
    submit(editor)
    sentence = page.locator('.cn-sentence-text table td')
    expect(sentence).to_have_count(9)
    expect(sentence.last).to_have_text('<b>그대로</b>')
    expect(sentence.last.locator('b')).to_have_count(0)

    sentence.nth(1).tap()
    expect(grid).to_be_hidden()
    sentence.nth(1).tap()
    expect(cells.nth(1)).to_have_value('뜻')
    grid.locator('.cn-del-col').tap()
    expect(grid.locator('.cn-grid-confirm')).to_be_visible()
    grid.locator('.cn-grid-confirm .cn-outline').tap()
    expect(cells).to_have_count(9)
    cells.nth(1).fill('취소할 내용')
    page.keyboard.press('Escape')
    expect(grid).to_be_hidden()
    expect(sentence.nth(1)).to_have_text('뜻')
    sentence.nth(1).tap()
    expect(grid).to_be_hidden()
    sentence.nth(1).tap()
    cells.nth(1).fill('의미')
    submit(grid)
    expect(sentence.nth(1)).to_have_text('의미')

    # Typing outside the first/last grid must not become part of a cell
    # or remove its saved range when focus leaves the sentence.
    field = page.locator('.cn-sentence-text')
    expect(field).to_have_attribute('contenteditable', 'false')
    field.press('Enter')
    expect(field).to_have_attribute('contenteditable', 'plaintext-only')
    field.press('Control+Home')
    page.keyboard.insert_text('앞')
    page.keyboard.press('Control+End')
    page.keyboard.insert_text('뒤')
    page.keyboard.press('Control+Enter')
    page.wait_for_function(r'''async () => {
        const [item]=await CaptureStore.listItems();
        return item.text.startsWith('앞\n단어') && item.text.endsWith('</b>\n뒤')
          && item.sentenceTables?.[0].end===item.text.length-2;
    }''')
    expect(sentence).to_have_count(9)

    # Converting TSV changes only the table range. Undo must still work and
    # text outside the selection, including a surrogate pair, must survive.
    body = '🌱 복습\n영어\t뜻\ncheck\t확인\n끝'
    page.locator('[data-action=new-note]').tap()
    editor.locator('#cnField-text').fill(body)
    submit(editor)
    note = page.locator('.cn-note-text')
    inline = page.locator('.cn-memo-form')
    note.tap()
    expect(inline).to_be_hidden()
    note.tap()
    field = inline.locator('textarea.cn-inline-input')
    field.evaluate("e => e.setSelectionRange(e.value.indexOf('영어'), e.value.indexOf('\\n끝'))")
    inline.locator(tool).tap()
    expect(cells).to_have_count(4)
    assert cells.evaluate_all('els => els.map(e => e.value)') == ['영어', '뜻', 'check', '확인']
    submit(grid)
    preview = inline.locator('.cn-memo-preview table')
    expect(preview).to_have_count(1)
    field.press('Control+z')
    expect(preview).to_have_count(0)
    field.press('Control+y')
    expect(preview).to_have_count(1)
    field.press('Control+Enter')
    expect(note.locator('td')).to_have_text(['영어', '뜻', 'check', '확인'])
    expect(note).to_contain_text('🌱 복습')
    expect(note).to_contain_text('끝')

    # A photo caption owns its own table and the original image.
    buffer = BytesIO()
    Image.new('RGB', (128, 72), '#325678').save(buffer, 'PNG')
    page.locator('#cnFileInput').set_input_files({
        'name': 'image.png', 'mimeType': 'image/png', 'buffer': buffer.getvalue()
    })
    photo = page.locator('.cn-item[data-kind=image]')
    photo.locator('.cn-menu-trigger').tap()
    photo.locator('[data-action=edit-item]').tap()
    editor.locator('#cnField-caption').focus()
    editor.locator(tool).tap()
    cells.first.fill('사진 설명')
    submit(grid)
    submit(editor)
    caption = photo.locator('.cn-caption td')
    expect(caption.first).to_have_text('사진 설명')

    page.reload(wait_until='domcontentloaded')
    page.locator('#tabCapture').tap()
    expect(sentence.nth(1)).to_have_text('의미')
    expect(caption.first).to_have_text('사진 설명')
    page.locator('#cnSearch').fill('CHECK')
    expect(page.locator('#cnItems .cn-item')).to_have_count(1)
    expect(note.locator('td').last).to_have_text('확인')
    assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
    original, restored = page.evaluate("""async () => {
        const s = CaptureStore;
        await s.importArchive(await s.exportArchive());
        return Promise.all((await s.listGroups()).map(g => s.listItems(g.id)));
    }""")
    assert len(original) == len(restored) == 3
    assert page.evaluate('''async () => {
        const s=CaptureStore,raw=await s.exportArchiveData();
        const record=raw.items.find(i=>i.sentenceTables);
        record.sentenceTables[0].end=record.text.length+1;
        try{s.prepareArchiveRestore(raw);return false;}catch{return true;}
    }''')
    assert original[1]['text'] == body
    for item, copy in zip(original, restored):
        key = 'sentenceTables' if item.get('sentence') else 'memoTables'
        assert item['id'] != copy['id']
        assert item[key] and item[key] == copy[key]
        assert (item['text'], item['caption']) == (copy['text'], copy['caption'])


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
    print('Capture tables, conversion, undo/redo, direct edits, search and backups passed.')
