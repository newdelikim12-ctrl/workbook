"""Apply line presets from a hardware keyboard in the capture notebook."""
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread

from playwright.sync_api import expect, sync_playwright


class Quiet(SimpleHTTPRequestHandler):
    def log_message(self, *_args):
        pass


def submit(page):
    page.locator('#cnEditor button[type=submit]').tap()
    expect(page.locator('#cnEditor')).to_be_hidden()
    expect(page.locator('#cnStatus')).not_to_have_text('자료를 불러오는 중…')


def check_style(item, text, size, bold, field='text'):
    # Both the selection API and the archive use UTF-16 offsets.
    before = item[field][:item[field].index(text)]
    start = len(before.encode('utf-16-le')) // 2
    style = item.get('titleStyle', {}) if field == 'title' else item
    prefix = 'sentence' if field == 'text' and item.get('sentence') else 'memo'
    base = (style.get(prefix+'Size', 100), style.get(prefix+'Bold', False))
    for i in range(start, start + len(text.encode('utf-16-le')) // 2):
        actual = next(((r['size'], r['bold']) for r in style.get(prefix+'Runs', [])
                       if r['start'] <= i < r['end']), base)
        assert actual == (size, bold), (text, i, actual, item)


def run(page):
    # Old defaults change per slot. Preserve a customized slot and the original
    # storage until the user saves the settings form.
    defaults = [
        dict(marker='■', indent=0, delta=5, bold=True),
        dict(marker='*', indent=4, delta=0, bold=False),
        dict(marker='#', indent=1, delta=0, bold=False),
        dict(marker='', indent=4, delta=0, bold=False),
        dict(marker='', indent=0, delta=0, bold=False),
    ]
    custom = dict(marker='◆', indent=2, delta=10, bold=True)
    migrated = page.evaluate("""([custom,defaults]) => {
        const key = 'captureNotebook.presets', previous = localStorage.getItem(key);
        const legacy = [{marker:'■',indent:0,delta:10,bold:true},custom,{marker:'-',indent:2,delta:0,bold:false}];
        const numbered = {marker:'1.',indent:0,delta:0,bold:false};
        const old = [custom,numbered,defaults[2],defaults[3]];
        if(CapturePresets.valid({version:4,rows:defaults})||CapturePresets.valid({version:5,rows:old}))
            throw Error('Wrong row count accepted');
        const rows = [legacy, {version:2,rows:legacy}, {version:2,rows:old.slice(0,3)},
                      {version:3,rows:old}, {version:3,rows:[custom,{...numbered,indent:1},...old.slice(2)]},
                      {version:4,rows:old}, {version:4,rows:[...old.slice(0,3),custom]},
                      {version:5,rows:[...old,custom]}].map(settings=>{
            if(!CapturePresets.valid(settings))throw Error('Invalid legacy backup');
            localStorage.setItem(key, JSON.stringify(settings));
            const result = CapturePresets.read();
            if(localStorage.getItem(key)!==JSON.stringify(settings))throw Error('Unexpected preferences write');
            return result;
        });
        if (previous===null) localStorage.removeItem(key);
        else localStorage.setItem(key,previous);
        return rows;
    }""", [custom, defaults])
    assert migrated[0] == [defaults[0], custom, *defaults[2:]]
    # Saved v2 choices matching even older defaults were deliberate.
    assert migrated[1] == [dict(marker='■', indent=0, delta=10, bold=True), custom,
                           dict(marker='-', indent=2, delta=0, bold=False), *defaults[3:]]
    assert migrated[2] == migrated[3] == [custom, *defaults[1:]]
    assert migrated[4][1] == dict(marker='1.', indent=1, delta=0, bold=False)
    assert migrated[5][1] == dict(marker='1.', indent=0, delta=0, bold=False)
    assert migrated[5][3:] == defaults[3:]
    assert migrated[6][3:] == [custom, defaults[4]]
    assert migrated[7][3:] == [defaults[3], custom]
    assert page.evaluate('CapturePresets.read()') == defaults
    page.locator('#tabCapture').tap()
    page.wait_for_selector('#cnGroupChips button')
    page.set_default_timeout(9000)
    field = page.locator('#cnField-text')
    search = page.locator('#cnSearch')
    search.press('Shift+Digit1')
    expect(search).to_have_value('!')
    search.fill('')

    # Apply before typing, switch from a bold heading, and keep plain
    # indentation distinct from the star. Compare exact ASCII spaces.
    page.locator('[data-action=sentence-bottom]').tap()
    field.press('Alt+Digit2')
    assert field.input_value() == '    * '
    page.keyboard.insert_text('첫째')
    assert field.input_value() == '    * 첫째'
    field.fill('첫째\n\n둘째🌿\n*본문')
    field.press('Control+a')
    field.press('Alt+Digit1')
    starred = '    * 첫째\n\n    * 둘째🌿\n    * *본문'
    field.press('Alt+Digit2')
    assert field.input_value() == starred
    expect(page.locator('#cnSentenceSize')).to_have_value('40')
    expect(page.locator('#cnEditor .cn-memo-bold')).to_have_attribute('aria-pressed', 'false')
    field.press('Control+z')
    assert field.input_value() == '■ 첫째\n\n■ 둘째🌿\n■ *본문'
    field.press('Control+y')
    assert field.input_value() == starred
    field.press('Alt+Digit4')
    assert field.input_value() == '    첫째\n\n    둘째🌿\n    *본문'
    field.press('Alt+Digit5')
    assert field.input_value() == '첫째\n\n둘째🌿\n*본문'
    page.locator('#cnEditor [data-outline="2"]').tap()
    field.press('Alt+Digit2')
    assert field.input_value() == starred
    page.locator('#cnEditor [data-outline="0"]').tap()
    assert field.input_value() == '첫째\n\n둘째🌿\n*본문'
    page.locator('#cnEditor .cn-dialog-actions .cn-outline').tap()

    # Reset one line in a field whose base was changed manually, then
    # restore the entire field, including an otherwise empty indented line.
    page.locator('[data-action=sentence-bottom]').tap()
    field.fill('유지\n    \n본문')
    field.press('Control+End')
    page.locator('#cnEditor .cn-size-row button').last.tap()
    page.locator('#cnEditor .cn-memo-bold').tap()
    field.press('Alt+Numpad5')
    expect(page.locator('#cnSentenceSize')).to_have_value('40')
    expect(page.locator('#cnEditor .cn-memo-bold')).to_have_attribute('aria-pressed', 'false')
    field.press('Control+Home')
    expect(page.locator('#cnSentenceSize')).to_have_value('45')
    expect(page.locator('#cnEditor .cn-memo-bold')).to_have_attribute('aria-pressed', 'true')
    field.press('Control+a')
    page.locator('#cnEditor [data-outline="5"]').tap()
    assert field.input_value() == '유지\n\n본문'
    field.press('Control+End')
    expect(page.locator('#cnSentenceSize')).to_have_value('40')
    expect(page.locator('#cnEditor .cn-memo-bold')).to_have_attribute('aria-pressed', 'false')
    page.locator('#cnEditor .cn-dialog-actions .cn-outline').tap()

    # Numbering remains available when deliberately selected and saved.
    page.locator('[data-action=preset-settings]').tap()
    settings = page.locator('#cnPresetSettings')
    second = settings.locator('[data-preset="2"]')
    expect(second.locator('select[name=marker]')).to_have_value('*')
    expect(second.locator('select[name=indent]')).to_have_value('4')
    expect(second.locator('select[name=delta]')).to_have_value('0')
    expect(second.locator('button[aria-pressed]')).to_have_attribute('aria-pressed', 'false')
    second.locator('select[name=marker]').select_option('1.')
    second.locator('select[name=indent]').select_option('0')
    settings.locator('button[type=submit]').tap()
    expect(settings).to_be_hidden()
    assert page.evaluate("JSON.parse(localStorage.getItem('captureNotebook.presets')).version") == 5
    assert page.evaluate('CapturePresets.read()[1]') == dict(marker='1.', indent=0, delta=0, bold=False)

    page.locator('[data-action=new-note]').tap()
    # Shift stays available to type punctuation even inside a formatted field.
    for n in range(1, 6):
        field.press(f'Shift+Digit{n}')
        keys = 'Alt+4 Alt+R' if n == 4 else f'Alt+{n}'
        expect(page.locator(f'#cnEditor [data-outline="{n}"]')).to_have_attribute('aria-keyshortcuts', keys)
    assert field.input_value() == '!@#$%'
    fourth = page.locator('#cnEditor [data-outline="4"]')

    # Number nonempty lines once, preserving decimal values and the blank line.
    lines = ['3.14 원주율', '', '둘째🌿', '셋째', '넷째', '다섯째', '여섯째', '일곱째', '여덟째', '아홉째', '열째']
    original = '\n'.join(lines)
    numbered = '1. 3.14 원주율\n\n' + '\n'.join(f'{i}. {line}' for i, line in enumerate(lines[2:], 2))
    field.fill(original)
    field.press('Control+a')
    for _ in range(2):
        field.press('Alt+Digit2')
        assert field.input_value() == numbered
    field.press('Control+z')
    assert field.input_value() == original
    field.press('Control+y')
    assert field.input_value() == numbered
    field.press('Alt+Digit3')
    assert field.input_value() == '\n'.join(' # ' + line if line else '' for line in lines)
    indented = '\n'.join('    ' + line if line else '' for line in lines)
    fourth.tap()
    assert field.input_value() == indented
    field.press('Alt+r')
    assert field.input_value() == indented
    page.locator('#cnEditor [data-outline="0"]').tap()
    assert field.input_value() == original
    # Korean keyboard without a physical KeyR code.
    assert field.evaluate("""e => !e.dispatchEvent(new KeyboardEvent('keydown', {
        key:'ㄱ', altKey:true, bubbles:true, cancelable:true
    }))""")
    assert field.input_value() == indented
    field.press('Alt+Digit2')
    assert field.input_value() == numbered
    page.locator('#cnEditor [data-outline="5"]').tap()
    assert field.input_value() == original

    # A partial selection skips blank lines and excludes the next line at offset zero.
    field.fill('첫째🌿\n\n둘째\n보존')
    field.evaluate('e=>e.setSelectionRange(e.value.indexOf("보존"),e.value.length)')
    field.press('Control+b')
    field.evaluate('e=>e.setSelectionRange(1,e.value.indexOf("보존"))')
    field.press('Alt+Digit1')
    assert field.input_value() == '■ 첫째🌿\n\n■ 둘째\n보존'
    field.press('Control+Home')
    for n in (2, 3, 3):
        field.press(f'Alt+{n}')
    title = ' # 첫째🌿\n\n■ 둘째\n보존'
    assert field.input_value() == title
    submit(page)
    expect(page.locator('.cn-note-text')).to_have_text(title)

    # Replace old markers without touching literal hashtags in the content.
    page.locator('[data-action=sentence-bottom]').tap()
    field.fill(' ○ 이전 말머리\n  - #태그')
    field.press('Control+a')
    size = page.locator('#cnSentenceSize')
    bold = page.locator('#cnEditor .cn-memo-bold')
    field.press('Alt+Digit1')
    assert field.input_value() == '■ 이전 말머리\n■ #태그'
    expect(size).to_have_value('45')
    expect(bold).to_have_attribute('aria-pressed', 'true')
    field.press('Alt+r')
    assert field.input_value() == '    이전 말머리\n    #태그'
    expect(size).to_have_value('40')
    expect(bold).to_have_attribute('aria-pressed', 'false')
    field.press('Control+z')
    assert field.input_value() == '■ 이전 말머리\n■ #태그'
    expect(size).to_have_value('45')
    expect(bold).to_have_attribute('aria-pressed', 'true')
    field.press('Control+y')
    assert field.input_value() == '    이전 말머리\n    #태그'
    field.press('Alt+Digit3')
    assert field.input_value() == ' # 이전 말머리\n # #태그'
    expect(size).to_have_value('40')
    expect(bold).to_have_attribute('aria-pressed', 'false')

    # Reset formatting even if there is no prefix to remove. A style-only
    # change must still be undoable and redoable as a single action.
    field.fill('그대로 #태그')
    field.press('Control+a')
    field.press('Control+]')
    field.press('Control+b')
    field.press('Alt+Digit5')
    assert field.input_value() == '그대로 #태그'
    expect(size).to_have_value('40')
    expect(bold).to_have_attribute('aria-pressed', 'false')
    field.press('Control+z')
    expect(size).to_have_value('45')
    expect(bold).to_have_attribute('aria-pressed', 'true')
    field.press('Control+y')
    expect(size).to_have_value('40')
    expect(bold).to_have_attribute('aria-pressed', 'false')

    # Applying the preset before typing must also style the new text.
    field.fill('')
    field.press('Alt+Digit4')
    assert field.input_value() == '    '
    field.press('Alt+Digit4')
    assert field.input_value() == '    '
    field.press('Alt+Digit5')
    assert field.input_value() == ''
    page.keyboard.insert_text('들여쓰기')
    assert field.input_value() == '들여쓰기'
    field.press('Alt+r')
    assert field.input_value() == '    들여쓰기'
    field.fill('')
    field.press('Alt+Digit1')
    expect(size).to_have_value('45')
    expect(bold).to_have_attribute('aria-pressed', 'true')
    page.keyboard.insert_text('제목')
    field.press('Enter')
    field.press('Alt+Digit2')
    expect(size).to_have_value('40')
    expect(bold).to_have_attribute('aria-pressed', 'false')
    page.keyboard.insert_text('첫째')
    field.press('Enter')
    assert field.input_value() == '■ 제목\n1. 첫째\n2. '
    field.press('Control+z')
    assert field.input_value() == '■ 제목\n1. 첫째'
    field.press('Control+y')
    field.press('Alt+Digit2')
    assert field.input_value() == '■ 제목\n1. 첫째\n2. '
    page.keyboard.insert_text('둘째')
    field.press('Enter')
    assert field.input_value().endswith('\n3. ')
    field.press('Enter')
    assert field.input_value() == '■ 제목\n1. 첫째\n2. 둘째\n'
    field.fill('')
    field.press('Alt+Digit2')
    page.keyboard.insert_text('Opening')
    assert field.input_value() == '1. Opening'
    submit(page)
    body = page.locator('.cn-sentence-text')
    expect(body).to_have_text('1. Opening')
    body.press('F2')
    body.press('Control+End')
    body.press('Enter')
    assert body.text_content() == '1. Opening\n2. '
    body.press('Control+z')
    assert body.text_content() == '1. Opening'
    body.press('Control+y')
    assert body.text_content() == '1. Opening\n2. '
    body.press('Alt+Digit1')
    page.keyboard.insert_text('다음 줄')
    body.press('Enter')
    body.press('Alt+Digit4')
    page.keyboard.insert_text('부연 설명')
    body.press('Control+Enter')
    sentence = '1. Opening\n■ 다음 줄\n    부연 설명'
    page.wait_for_function('async s => (await CaptureStore.listItems()).some(i=>i.text===s)', arg=sentence)

    # A photo title is normally trimmed. Its intentional indent must survive.
    page.evaluate("""async () => {
        const group=(await CaptureStore.listGroups())[0].id;
        const blob=await new Promise(done=>document.createElement('canvas').toBlob(done));
        await CaptureStore.addFiles(group,[new File([blob],'card.png',{type:blob.type})]);
        await CaptureNotebook.open();
    }""")
    photo = page.locator('.cn-item[data-kind=image]')
    photo.locator('.cn-menu-trigger').tap()
    photo.locator('[data-action=edit-item]').tap()
    name = page.locator('#cnField-title')
    name.fill('표제')
    name.press('Alt+Digit3')
    page.locator('#cnField-caption').fill('설명')
    submit(page)
    caption = photo.locator('.cn-caption')
    caption.evaluate('e=>{e.focus();getSelection().selectAllChildren(e)}')
    page.keyboard.press('Alt+Digit1')
    page.wait_for_function('''async () => (await CaptureStore.listItems()).some(i=>i.caption==='■ 설명')''')

    page.reload(wait_until='domcontentloaded')
    page.locator('#tabCapture').tap()
    expect(body).to_have_text(sentence)
    restored = page.evaluate("""async () => {
        const archive=await CaptureStore.exportArchiveData();
        return CaptureStore.prepareArchiveRestore(archive).items;
    }""")
    note, line, image = sorted(restored, key=lambda item: item['order'])
    assert note['text'] == title and line['text'] == sentence
    assert image['title'] == ' # 표제' and image['caption'] == '■ 설명'
    check_style(note, '첫째🌿', 100, False)
    check_style(note, '둘째', 105, True)
    check_style(note, '보존', 100, True)
    check_style(line, '1. Opening', 40, False)
    check_style(line, '■ 다음 줄', 45, True)
    check_style(line, '    부연 설명', 40, False)
    check_style(image, ' # 표제', 100, False, 'title')
    check_style(image, '설명', 105, True, 'caption')

    # A markerless photo title must also survive trimming and reload.
    photo.locator('.cn-title-button').dblclick()
    inline_title = photo.locator('.cn-title-field input')
    inline_title.press('Alt+Digit4')
    assert inline_title.input_value() == '    표제'
    inline_title.press('Alt+Digit5')
    assert inline_title.input_value() == '표제'
    inline_title.press('Alt+r')
    assert inline_title.input_value() == '    표제'
    inline_title.press('Enter')
    page.wait_for_function("async () => (await CaptureStore.listItems()).some(i=>i.title==='    표제')")

    # The settings affect subsequent applications without rewriting old notes.
    page.locator('[data-action=preset-settings]').tap()
    expect(settings.locator('kbd')).to_have_text([f'Alt + {n}' for n in range(1, 6)])
    for n, indent in ((4, '4'), (5, '0')):
        row = settings.locator(f'[data-preset="{n}"]')
        expect(row.locator('select[name=marker]')).to_have_value('')
        expect(row.locator('select[name=indent]')).to_have_value(indent)
        expect(row.locator('select[name=delta]')).to_have_value('0')
        expect(row.locator('button[aria-pressed]')).to_have_attribute('aria-pressed', 'false')
    first = settings.locator('[data-preset="1"]')
    first.locator('select[name=marker]').select_option('◆')
    first.locator('select[name=indent]').select_option('1')
    first.locator('select[name=delta]').select_option('15')
    first.locator('button[aria-pressed]').tap()
    settings.locator('button[type=submit]').tap()
    expect(settings).to_be_hidden()
    assert page.evaluate("CapturePresets.valid(JSON.parse(localStorage.getItem('captureNotebook.presets')))")
    page.reload(wait_until='domcontentloaded')
    page.locator('#tabCapture').tap()
    assert photo.locator('.cn-title-button').text_content() == '    표제'
    page.locator('[data-action=new-note]').tap()
    field.fill('새 서식')
    field.press('Alt+Digit1')
    assert field.input_value() == ' ◆ 새 서식'
    page.locator('#cnEditor [data-outline="0"]').tap()
    assert field.input_value() == '새 서식'
    page.locator('#cnEditor [data-outline="1"]').tap()
    assert field.input_value() == ' ◆ 새 서식'
    submit(page)
    notes = page.locator('.cn-note-text')
    expect(notes).to_have_count(2)
    assert notes.first.text_content() == title
    check_style(page.evaluate('CaptureStore.listItems()')[-1], '새 서식', 115, False)
    page.locator('[data-action=preset-settings]').tap()
    settings.locator('#cnPresetDefaults').tap()
    settings.locator('button[type=submit]').tap()
    expect(settings).to_be_hidden()
    assert page.evaluate('CapturePresets.read()') == defaults
    # Previously saved numbers stay intact when restoring defaults. Change
    # just the middle line to a star using the editable sentence surface.
    assert body.text_content() == sentence
    body.press('F2')
    body.evaluate("e => { e.focus(); getSelection().collapse(e.querySelector('.cn-memo-run').firstChild, 2); }")
    body.press('Alt+Digit2')
    body.press('Control+Enter')
    updated = sentence.replace('■ 다음 줄', '    * 다음 줄')
    page.wait_for_function('async s => (await CaptureStore.listItems()).some(i=>i.text===s)', arg=updated)
    saved = page.evaluate("async () => (await CaptureStore.listItems()).find(i=>i.sentence)")
    check_style(saved, '    * 다음 줄', 40, False)

    # Reset a mixture of numbered, bold and indented lines on the saved
    # contenteditable surface, then verify plain text and runs after reload.
    body.press('F2')
    body.press('Control+End')
    body.press('Alt+Digit1')
    body.press('Control+a')
    body.press('Alt+Digit5')
    plain = 'Opening\n다음 줄\n부연 설명'
    assert body.text_content() == plain
    body.press('Control+Enter')
    page.wait_for_function('async s => (await CaptureStore.listItems()).some(i=>i.text===s)', arg=plain)
    page.reload(wait_until='domcontentloaded')
    expect(body).to_have_text(plain)
    saved = page.evaluate("async () => (await CaptureStore.listItems()).find(i=>i.sentence)")
    check_style(saved, plain, 40, False)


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
    print('Capture presets, Alt+1–5, Alt+R, labels, relative font sizes, selection and reload passed.')
