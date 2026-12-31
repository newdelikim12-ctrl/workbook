"""Capture editing history restores text, selections, and formatting together."""
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread

from playwright.sync_api import expect, sync_playwright


class Quiet(SimpleHTTPRequestHandler):
    def log_message(self, *_args):
        pass


def selection(field):
    return field.evaluate('e => [e.selectionStart, e.selectionEnd]')


def run(page):
    press = page.keyboard.press
    insert = page.keyboard.insert_text
    page.locator('#tabCapture').tap()
    page.wait_for_selector('#cnGroupChips button')
    page.set_default_timeout(9000)

    # Format changes must take their own places in the history of a draft.
    page.locator('[data-action=new-note]').tap()
    field = page.locator('#cnField-text')
    preview = page.locator('#cnEditor .cn-note-preview')
    # IME composition updates must not become separate undo steps.
    field.focus()
    session = page.context.new_cdp_session(page)
    try:
        for text in ['ㅎ', '하', '한']:
            session.send('Input.imeSetComposition', dict(text=text, selectionStart=1, selectionEnd=1))
        session.send('Input.insertText', dict(text='한'))
    finally:
        session.detach()
    expect(field).to_have_value('한')
    press('Control+z')
    expect(field).to_have_value('')
    press('Control+y')
    expect(field).to_have_value('한')
    field.fill('단어 목록')
    field.evaluate('e => e.setSelectionRange(0, 2)')
    press('Control+b')
    press('Control+]')
    press('Alt+Digit1')
    assert field.input_value() == '■ 단어 목록'
    press('Control+z')
    assert field.input_value() == '단어 목록'
    assert selection(field) == [0, 2]
    expect(preview.locator('.cn-memo-run')).to_have_text('단어')
    size = page.locator('#cnEditor .cn-memo-size')
    bold = page.locator('#cnEditor .cn-memo-bold')
    expect(size).to_have_value('105')
    expect(bold).to_have_attribute('aria-pressed', 'true')
    press('Control+z')
    expect(size).to_have_value('100')
    expect(bold).to_have_attribute('aria-pressed', 'true')
    press('Control+z')
    expect(preview.locator('.cn-memo-run')).to_have_count(0)
    for _ in range(3):
        press('Control+y')
    assert field.input_value() == '■ 단어 목록'
    assert selection(field) == [2, 4]
    # Some Korean hardware keyboards report Hangul without a physical key code.
    for key, text in [('ㅋ', '단어 목록'), ('ㅛ', '■ 단어 목록')]:
        assert field.evaluate("""(e, key) => !e.dispatchEvent(new KeyboardEvent('keydown', {
            key, ctrlKey:true, cancelable:true, bubbles:true
        }))""", key)
        assert field.input_value() == text
    press('Control+Enter')
    note = page.locator('.cn-note-text')
    expect(note).to_have_text('■ 단어 목록')

    # A new edit after undo discards the redo branch.
    note.dblclick()
    inline = page.locator('.cn-memo-form textarea')
    inline.press('Control+End')
    insert('🌱')
    press('Alt+Digit3')
    assert inline.input_value() == ' # 단어 목록🌱'
    press('Control+z')
    assert inline.input_value() == '■ 단어 목록🌱'
    press('Control+z')
    assert inline.input_value() == '■ 단어 목록'
    assert selection(inline) == [7, 7]
    press('Control+y')
    assert inline.input_value() == '■ 단어 목록🌱'
    press('Control+z')
    insert('!')
    press('Control+y')
    assert inline.input_value() == '■ 단어 목록!'
    press('Control+Enter')
    expect(note).to_have_text('■ 단어 목록!')

    # Direct formatting uses asynchronous writes. Check both DOM and storage.
    note.evaluate('e => { e.focus(); getSelection().selectAllChildren(e); }')
    press('Alt+Digit2')
    assert note.text_content() == '    * 단어 목록!'
    # History remains usable once the floating selection controls dismiss themselves.
    expect(page.locator('.cn-format-bar')).to_be_hidden()
    assert page.evaluate('getSelection().isCollapsed')
    press('Control+z')
    assert note.text_content() == '■ 단어 목록!'
    press('Control+y')
    assert note.text_content() == '    * 단어 목록!'
    page.wait_for_function("""async () => {
        const note = (await CaptureStore.listItems())[0];
        const style = CaptureStore.memoStyle(note);
        return note.text === '    * 단어 목록!' && style.memoSize === 100 && !style.memoBold && !style.memoRuns.length;
    }""")

    # Sentence text is contenteditable. Exercise both text changes and presets.
    page.locator('[data-action=sentence-bottom]').tap()
    field.fill('문장')
    field.press('Control+Enter')
    sentence = page.locator('.cn-sentence-text')
    sentence.press('F2')
    sentence.press('Control+End')
    insert(' 수정')
    press('Alt+Digit1')
    assert sentence.text_content() == '■ 문장 수정'
    press('Control+z')
    assert sentence.text_content() == '문장 수정'
    press('Control+z')
    assert sentence.text_content() == '문장'
    press('Control+y')
    press('Control+y')
    assert sentence.text_content() == '■ 문장 수정'
    insert('!')
    press('Control+Enter')
    page.wait_for_function("""async () => {
        const item = (await CaptureStore.listItems()).find(i => i.sentence);
        return item.text === '■ 문장 수정!' && item.sentenceRuns?.[0]?.size === 45 && item.sentenceRuns[0].bold;
    }""")

    # Fields in the same dialog have independent undo/redo stacks.
    card = page.locator('.cn-item[data-kind=sentence]')
    card.locator('.cn-menu-trigger').tap()
    card.locator('[data-action=edit-item]').tap()
    title, caption = page.locator('#cnField-title'), page.locator('#cnField-caption')
    title.fill('제목')
    title.press('Alt+Digit2')
    caption.fill('메모')
    caption.press('Alt+Digit3')
    title.press('Control+z')
    assert title.input_value() == '제목' and caption.input_value() == ' # 메모'
    caption.press('Control+z')
    title.press('Control+y')
    assert title.input_value() == '    * 제목' and caption.input_value() == '메모'
    title.press('Control+Enter')
    expect(card.locator('.cn-title-button')).to_have_text('    * 제목')
    page.reload(wait_until='domcontentloaded')
    page.locator('#tabCapture').tap()
    expect(sentence).to_have_text('■ 문장 수정!')
    assert card.locator('.cn-title-button').text_content() == '    * 제목'
    assert note.text_content() == '    * 단어 목록!'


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
    print('Capture text, formatting, presets, per-field undo/redo and saved results passed.')
