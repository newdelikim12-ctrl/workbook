"""Memo formatting is local to each capture note or caption."""
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from io import BytesIO
from pathlib import Path
from threading import Thread

from PIL import Image
from playwright.sync_api import expect, sync_playwright


ROOT = Path(__file__).resolve().parents[1]
TEXT = '첫 메모\n<b>Literal</b> & ' + 'longword' * 8


class Quiet(SimpleHTTPRequestHandler):
    def log_message(self, *_args):
        pass


def menu(card, name='edit-item'):
    card.locator('.cn-item-menu summary').tap()
    card.locator(f'[data-action="{name}"]').tap()


def submit(page):
    page.locator('#cnEditor button[type=submit]').tap()
    expect(page.locator('#cnEditor')).to_be_hidden()
    expect(page.locator('#cnStatus')).not_to_have_text('자료를 불러오는 중…')


def font(element):
    return element.evaluate("""el => {
        const style = getComputedStyle(el);
        return [parseFloat(style.fontSize), parseInt(style.fontWeight)];
    }""")


def controls(editor, size=100, bold=False):
    slider = editor.locator('.cn-memo-size[type=range]')
    expect(slider).to_have_value(str(size))
    expect(editor.locator('.cn-memo-bold')).to_have_attribute('aria-pressed', str(bold).lower())


def set_style(editor, size, bold):
    editor.locator('.cn-memo-size').fill(str(size))
    button = editor.locator('.cn-memo-bold')
    if button.get_attribute('aria-pressed') != str(bold).lower():
        button.tap()
    controls(editor, size, bold)
    assert editor.evaluate("""el => {
        const root = document.documentElement;
        return [root, el, el.querySelector('.cn-memo-preview')].every(
            box => box.scrollWidth <= box.clientWidth + 1);
    }"""), 'Memo editor overflows on a narrow phone'


def run(page, url):
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.route('https://**/*', lambda route: route.abort())
    page.goto(url, wait_until='domcontentloaded')
    page.locator('#tabCapture').tap()
    page.wait_for_selector('#cnGroupChips button')
    cards = page.locator('#cnItems .cn-item')
    editor = page.locator('#cnEditor')
    expect(page.locator('#cnDropzone, .cn-upload-buttons')).to_have_count(0)
    bottom = page.locator('.cn-bottom-actions button')
    expect(bottom).to_have_text(['＋', '문장 입력', '제목 입력'])
    assert bottom.evaluate_all('''buttons => buttons.every(el => {
        const r = el.getBoundingClientRect();
        return r.left >= 0 && r.right <= innerWidth && Math.abs(r.top - buttons[0].getBoundingClientRect().top) < 3;
    })''')
    page.locator('[data-action=new-note]').tap()
    expect(editor.locator('#cnEditorTitle')).to_have_text('제목 입력')
    controls(editor)
    for attr, value in [('min', '40'), ('max', '200'), ('step', '5')]:
        expect(editor.locator('.cn-memo-size')).to_have_attribute(attr, value)
    editor.locator('#cnField-text').fill(TEXT)
    preview = editor.locator('.cn-memo-preview')
    expect(preview).to_have_text(TEXT)
    expect(preview.locator('b')).to_have_count(0)
    normal, regular = font(preview)
    set_style(editor, 140, True)
    large, heavy = font(preview)
    assert 1.35 < large / normal < 1.45 and heavy > regular
    submit(page)
    expect(cards).to_have_count(1)
    memo = cards.first.locator('.cn-note-text')
    expect(memo).to_have_text(TEXT)

    assert memo.evaluate("el => getComputedStyle(el,'::after').content") in ('none', 'normal')

    # A newly inserted note starts with its own regular 100% style.
    menu(cards.first, 'insert-note')
    controls(editor)
    editor.locator('#cnField-text').fill('다른 메모')
    submit(page)
    expect(cards).to_have_count(2)
    other = cards.nth(1).locator('.cn-note-text')
    base, default_weight = font(other)
    assert 1.35 < font(memo)[0] / base < 1.45 and font(memo)[1] > default_weight
    original = page.evaluate('CaptureStore.listItems()')
    assert original[0]['memoSize'] == 140 and original[0]['memoBold'] is True

    # Cancel leaves both the text and formatting intact, even in the two-column view.
    page.locator('[data-action=mode-list]').tap()
    page.wait_for_function("""() => {
        const [a,b]=[...document.querySelectorAll('#cnItems .cn-note-text')].map(el=>getComputedStyle(el));
        return a && b && parseFloat(a.fontSize)>parseFloat(b.fontSize) && +a.fontWeight>+b.fontWeight;
    }""", timeout=5000)
    assert font(memo)[0] > font(other)[0] and font(memo)[1] > font(other)[1]
    inline = cards.first.locator('.cn-memo-form')
    memo.tap()
    expect(inline).to_have_count(0)
    memo.tap()
    controls(inline, 140, True)
    set_style(inline, 200, False)
    inline.locator('textarea').fill('취소할 내용')
    expect(inline.locator('.cn-memo-preview')).to_have_text('취소할 내용')
    # Expanding a card to edit it can put its neighbor in the opposite column.
    neighbor = cards.nth(1).locator('.cn-menu-trigger')
    neighbor.evaluate("el => el.scrollIntoView({block:'center',behavior:'instant'})")
    neighbor.tap()
    page.wait_for_function("""() => {
        const panel = document.querySelector('#cnItems details[open] .cn-menu-panel');
        const box = panel?.getBoundingClientRect();
        return box?.width && box.left >= 0 && box.right <= innerWidth;
    }""", timeout=5000)
    neighbor.tap()
    inline.get_by_role('button', name='취소', exact=True).tap()
    expect(memo).to_have_text(TEXT)
    assert page.evaluate('CaptureStore.listItems()') == original

    # Save a style-only edit inline, then reopen via the menu and turn bold back on.
    page.locator('[data-action=mode-feed]').tap()
    memo.dblclick()
    controls(inline, 140, True)
    set_style(inline, 80, False)
    inline.locator('textarea').press('Control+Enter')
    expect(memo).to_have_text(TEXT)
    assert 0.75 < font(memo)[0] / base < 0.85 and font(memo)[1] == default_weight
    menu(cards.first)
    controls(editor, 80, False)
    set_style(editor, 120, True)
    submit(page)
    assert font(other) == [base, default_weight]

    # A photo caption and a sentence caption are separate from the sentence's own size.
    buffer = BytesIO()
    Image.new('RGB', (128, 72), '#325678').save(buffer, 'PNG')
    page.locator('#cnFileInput').set_input_files({
        'name': 'image.png', 'mimeType': 'image/png', 'buffer': buffer.getvalue()
    })
    expect(cards).to_have_count(3)
    page.locator('[data-action=sentence-bottom]').tap()
    editor.locator('#cnField-text').fill('Keep this sentence.')
    submit(page)
    expect(cards).to_have_count(4)
    sentence = cards.last.locator('.cn-sentence-text')
    initial_font = font(sentence)
    for i, title, size, bold in [(2, '사진', 130, True), (3, '문장', 90, False)]:
        menu(cards.nth(i))
        controls(editor)
        editor.locator('#cnField-caption').fill(title + ' 설명')
        set_style(editor, size, bold)
        submit(page)
        expect(cards.nth(i).locator('.cn-caption')).to_have_text(title + ' 설명')
    caption = cards.nth(2).locator('.cn-caption')
    assert font(caption)[0] > font(cards.last.locator('.cn-caption'))[0]
    assert font(caption)[1] > font(cards.last.locator('.cn-caption'))[1]
    assert font(sentence) == initial_font
    inline = cards.nth(2).locator('.cn-memo-form')
    caption.tap()
    expect(inline).to_have_count(0)
    caption.tap()
    controls(inline, 130, True)
    set_style(inline, 40, False)
    inline.get_by_role('button', name='저장', exact=True).tap()
    expect(inline).to_be_hidden()

    snapshot = page.evaluate('CaptureStore.listItems()')
    assert [(i.get('memoSize', 100), i.get('memoBold', False)) for i in snapshot] == [
        (120, True), (100, False), (40, False), (90, False)]
    assert snapshot[1] == original[1] and snapshot[-1]['sentenceSize'] == 40
    page.reload(wait_until='domcontentloaded')
    page.locator('#tabCapture').tap()
    expect(cards).to_have_count(4)
    assert cards.evaluate_all('cs => cs.map(c => c.dataset.itemId)') == [i['id'] for i in snapshot]
    page.wait_for_function("""() => {
        const [a,b]=[...document.querySelectorAll('#cnItems .cn-note-text')].map(el=>getComputedStyle(el));
        return a && b && parseFloat(a.fontSize)>parseFloat(b.fontSize) && +a.fontWeight>+b.fontWeight;
    }""", timeout=5000)
    assert font(memo)[0] > font(other)[0] and font(memo)[1] > font(other)[1]
    assert font(caption)[0] < font(cards.last.locator('.cn-caption'))[0]
    assert font(sentence) == initial_font
    page.locator('#cnSearch').fill('literal')
    expect(cards).to_have_count(1)
    expect(memo).to_have_text(TEXT)
    check_group_order(page, snapshot)
    assert not errors, errors


def check_group_order(page, snapshot):
    groups = page.locator('#cnGroupChips button')
    sort = page.locator('[data-action=reorder-groups]')
    editor = page.locator('#cnEditor')
    rows = editor.locator('.cn-order-row')
    expect(sort).to_be_disabled()
    for name in ('영어 독해', '복습'):
        page.locator('[data-action=new-group]').tap()
        editor.locator('#cnField-name').fill(name)
        submit(page)
    expect(groups).to_have_text(['내 캡처', '영어 독해', '복습'])
    sort.tap()
    expect(rows.first.locator('.cn-order-up')).to_be_disabled()
    expect(rows.last.locator('.cn-order-down')).to_be_disabled()
    rows.first.locator('.cn-order-down').tap()
    expect(rows.locator('.cn-order-name')).to_have_text(['영어 독해', '내 캡처', '복습'])
    editor.get_by_role('button', name='취소').tap()
    expect(groups).to_have_text(['내 캡처', '영어 독해', '복습'])
    sort.tap()
    rows.last.locator('.cn-order-up').tap()
    rows.nth(1).locator('.cn-order-up').tap()
    submit(page)
    order = ['복습', '내 캡처', '영어 독해']
    expect(groups).to_have_text(order)
    expect(groups.first).to_have_attribute('aria-pressed', 'true')
    page.reload(wait_until='domcontentloaded')
    page.locator('#tabCapture').tap()
    expect(groups).to_have_text(order)
    expect(groups.first).to_have_attribute('aria-pressed', 'true')
    assert page.evaluate('CaptureStore.listItems()') == snapshot
    # A stale dialog must not overwrite a newer order. Restored lists append in order.
    result = page.evaluate("""async () => {
        const s = CaptureStore;
        const ids = (await s.listGroups()).map(g => g.id);
        const reversed = [...ids].reverse();
        await s.reorderGroups(reversed, ids);
        try { await s.reorderGroups(ids, ids); return false; } catch {}
        try { await s.reorderGroups([ids[0],ids[0],ids[1]]); return false; } catch {}
        const archive = await s.exportArchive();
        await s.createGroup('추가');
        await s.importArchive(archive);
        return (await s.listGroups()).map(g => g.name);
    }""")
    assert result == order[::-1] + ['추가'] + order[::-1]


if __name__ == '__main__':
    with ThreadingHTTPServer(('127.0.0.1', 0), partial(Quiet, directory=str(ROOT))) as server:
        Thread(target=server.serve_forever, daemon=True).start()
        try:
            with sync_playwright() as p:
                browser = p.chromium.launch(executable_path='/usr/bin/chromium', args=['--no-sandbox'])
                with browser.new_context(viewport={'width': 320, 'height': 740}, has_touch=True,
                                         is_mobile=True, service_workers='block') as context:
                    run(context.new_page(), f'http://127.0.0.1:{server.server_port}/')
                browser.close()
        finally:
            server.shutdown()
    print('Independent capture memo styles, previews, inline editing and persistence passed.')
