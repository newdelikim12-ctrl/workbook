"""Directly editable, file-free sentences and compatibility with older PNG cards."""
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from io import BytesIO
import json
from pathlib import Path
from threading import Thread

from PIL import Image
from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]


class Quiet(SimpleHTTPRequestHandler):
    def log_message(self, *_args):
        pass


def menu(card, action):
    card.locator('.cn-item-menu summary').click()
    button = card.locator(f'.cn-item-menu [data-action="{action}"]')
    button.click()


def expect_minimal_card(card):
    expect(card.locator('.cn-item-menu summary')).to_be_visible()
    expect(card.locator('.cn-item-type:visible, .cn-item-title:visible, .cn-caption:visible, '
                        '.cn-empty-memo:visible, [data-action=sentence-size]:visible')).to_have_count(0)


def submit(page):
    page.locator('#cnEditor button[type=submit]').click()
    expect(page.locator('#cnEditor')).to_be_hidden()
    expect(page.locator('#cnStatus')).not_to_have_text('자료를 불러오는 중…')


def expect_native(item, text, size):
    assert item['kind'] == 'note' and item['sentence'] is True
    assert item['text'] == text and item['sentenceSize'] == size, (item,text,size)
    assert item['fileId'] is None and item['size'] == 0 and not item['mime']
    assert not item['fileName'] and 'editedFileId' not in item and 'editProject' not in item


def text_field(card):
    field = card.locator('.cn-sentence-text')
    expect(field).to_have_attribute('contenteditable', 'false')
    expect(field).to_have_attribute('aria-readonly', 'true')
    expect(card.locator('canvas,img,.cn-media-host,[data-action=edit-image],'
                        '[data-action=reveal-image],[data-action=replace-image],'
                        '[data-action=view],[data-action=download]')).to_have_count(0)
    return field


def expect_corner_menu(card):
    expect_minimal_card(card)
    assert card.evaluate("""card => {
      const trigger = card.querySelector('.cn-menu-trigger').getBoundingClientRect();
      const box = card.getBoundingClientRect();
      return trigger.width > 0 && trigger.height > 0 && trigger.top >= box.top &&
             trigger.top < box.top + 16 && trigger.right <= box.right &&
             trigger.right > box.right - 16;
    }""")


def wait_saved(page, item_id, text):
    page.wait_for_function("""async ([id, text]) =>
        (await CaptureStore.listItems()).find(i => i.id === id)?.text === text
    """, arg=[item_id, text])


def fail_next_write(page):
    page.evaluate("""() => {
      const put = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function(...args) {
        if (this.name !== 'items') return put.apply(this, args);
        IDBObjectStore.prototype.put = put;
        throw new DOMException('quota', 'QuotaExceededError');
      };
    }""")


def font_size(locator):
    return locator.evaluate('el => parseFloat(getComputedStyle(el).fontSize)')


def check_legacy(page, cards, archive):
    # Restore a generated PNG without an explicit size and a second one with ink.
    image = next(i for i in archive['items'] if i['kind'] == 'image')
    png, = archive['files']
    legacy = dict(image, sentence=True, title='내 문장', text='Old sentence.', order=0)
    marked = dict(legacy, id='marked', fileId='original', editedFileId='ink', order=1,
                  text='Marked sentence.', title='필기 자료', caption='기존 메모', sentenceSize=95)
    archive['groups'][0]['name'] = '이전 버전 문장'
    archive['items'] = [legacy, marked]
    archive['files'] = [png, dict(png, id='original'), dict(png, id='ink')]
    page.locator('#cnRestoreInput').set_input_files({
        'name': 'legacy.json', 'mimeType': 'application/json', 'buffer': json.dumps(archive).encode()
    })
    submit(page)
    group = page.locator('#cnGroupChips button').filter(has_text='이전 버전 문장')
    group.click()
    expect(cards).to_have_count(2)
    group_id = group.get_attribute('data-id')

    def items():
        return page.evaluate('id => CaptureStore.listItems(id)', group_id)

    old, marked = items()
    sentence = text_field(cards.first)
    expect(sentence).to_have_text(old['text'])
    menu(cards.first, 'edit-sentence')
    expect(page.locator('#cnSentenceSize')).to_have_value('100')
    page.keyboard.press('Escape')
    assert items()[0] == old

    # The first direct edit converts the record and removes its PNG atomically.
    draft = 'Typed again.\n바로 고친 문장'
    fail_next_write(page)
    sentence.press('F2')
    sentence.fill(draft)
    sentence.press('Control+Enter')
    expect(cards.first.locator('.cn-inline-error')).to_contain_text('저장 공간')
    expect(sentence).to_have_text(draft)
    assert items()[0] == old
    assert page.evaluate('async id => (await CaptureStore.getFile(id)).size', old['fileId']) == png['size']
    sentence.press('Control+Enter')
    wait_saved(page, old['id'], draft)
    converted, unchanged = items()
    expect_native(converted, draft, 100)
    assert unchanged == marked
    assert not page.evaluate(
        'async id => (await CaptureStore.exportArchiveData()).files.some(f => f.id === id)', old['fileId'])

    # Never discard or shift old ink. Editing a marked sentence creates a text-only copy.
    menu(cards.nth(1), 'edit-sentence')
    expect(page.locator('#cnEditor button[type=submit]')).to_have_text('사본 저장')
    expect(page.locator('#cnField-text')).to_have_value(marked['text'])
    expect(page.locator('#cnSentenceSize')).to_have_value('95')
    page.locator('#cnField-text').fill('A fresh copy.')
    page.locator('#cnSentenceSize').fill('115')
    submit(page)
    expect(cards).to_have_count(3)
    first, unchanged, copy = items()
    assert first == converted and unchanged == marked
    expect_native(copy, 'A fresh copy.', 115)
    expect(text_field(cards.last)).to_have_text(copy['text'])
    assert copy['title'] == marked['title'] and copy['caption'] == marked['caption']


def run(page, base):
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    page.route('https://**/*', lambda route: route.abort())
    page.goto(base, wait_until='domcontentloaded')
    page.locator('#tabCapture').click()
    page.wait_for_selector('#cnGroupChips button')
    cards = page.locator('#cnItems .cn-item')
    field = page.locator('#cnField-text')
    size = page.locator('#cnSentenceSize')
    preview = page.locator('#cnSentencePreview')
    source = 'Even if it rains tomorrow, we can walk.\n\n내일 비가 와도 걸을 수 있어요.\n<b>A</b> & C > D.'
    page.locator('[data-action=sentence-bottom]').click()
    expect(size).to_have_value('40')
    for attr, limit in [('min', '40'), ('max', '200'), ('step', '5')]:
        expect(size).to_have_attribute(attr, limit)
    field.fill('  \n ')
    page.locator('#cnEditor button[type=submit]').click()
    expect(page.locator('#cnEditor .cn-dialog-error:not(:empty)')).to_be_visible()
    assert not page.evaluate('CaptureStore.listItems()')
    field.fill(source)
    expect(preview).to_have_text(source)
    expect(preview.locator('b,canvas,img')).to_have_count(0)
    smaller = page.get_by_role('button', name='글자 작게', exact=True)
    larger = page.get_by_role('button', name='글자 크게', exact=True)
    expect(smaller).to_be_disabled()
    larger.click()
    expect(size).to_have_value('45')
    smaller.click()
    expect(size).to_have_value('40')
    size.fill('200')
    expect(larger).to_be_disabled()
    page.locator('#cnEditor').get_by_text('기본값', exact=True).click()
    expect(size).to_have_value('40')
    expect(smaller).to_be_disabled()
    size.fill('80')
    size.press('ArrowRight')
    expect(size).to_have_value('85')
    submit(page)
    expect(cards).to_have_count(1)
    original, = page.evaluate('CaptureStore.listItems()')
    expect_native(original, source, 85)
    raw = page.evaluate('CaptureStore.exportArchiveData()')
    assert raw['files'] == []
    assert page.evaluate("""archive => {
      const item = archive.items[0];
      return [{sentenceSize:35}, {sentenceSize:205}, {sentenceSize:42},
              {fileId:'fake-png'}, {text:'  '}, {editedFileId:'ink'}].every(patch => {
        try {
          CaptureStore.prepareArchiveRestore({...archive,items:[{...item,...patch}]});
          return false;
        } catch {return true;}
      });
    }""", raw)
    card = page.locator(f'#cnItems [data-item-id="{original["id"]}"]')
    expect_corner_menu(card)
    sentence = text_field(card)
    expect(sentence).to_have_text(source)

    # The first tap must keep the sentence in reading mode. Double tapping
    # enters inline editing without selecting or replacing an entire word.
    sentence.scroll_into_view_if_needed()
    x, y = sentence.evaluate('''e => {
        const r = new Range();
        r.setStart(e.firstChild, 2);
        r.collapse(true);
        const rect = r.getBoundingClientRect();
        return [rect.left+1, rect.top+rect.height/2];
    }''')
    page.touchscreen.tap(x, y)
    expect(sentence).to_have_attribute('contenteditable', 'false')
    expect(card.locator('.cn-inline-actions')).to_be_hidden()
    page.wait_for_timeout(550)
    page.touchscreen.tap(x, y)
    expect(sentence).to_have_attribute('contenteditable', 'false')
    page.touchscreen.tap(x, y)
    expect(sentence).to_have_attribute('contenteditable', 'plaintext-only')
    expect(sentence).to_have_attribute('aria-readonly', 'false')
    expect(sentence).to_be_focused()
    assert page.evaluate('getSelection().isCollapsed')
    page.keyboard.insert_text('★')
    expect(sentence).to_have_text(source[:2] + '★' + source[2:])
    expect(page.locator('#cnEditor')).to_be_hidden()
    card.get_by_role('button', name='비우기', exact=True).tap()
    expect(sentence).to_be_focused()
    expect(sentence).to_have_text('')
    sentence.fill('Discard this.')
    sentence.press('Control+a')
    sentence.press('Control+b')
    expect(page.locator('.cn-format-bar')).to_be_visible()
    sentence.press('Escape')
    expect(page.locator('.cn-format-bar')).to_be_hidden()
    expect(sentence).to_have_text(source)
    # A tap on Cancel can otherwise fire blur first and save the discarded edit.
    expect(sentence).to_have_attribute('contenteditable', 'false')
    sentence.dblclick()
    sentence.fill('취소할 문장')
    card.get_by_role('button', name='취소', exact=True).tap()
    expect(sentence).to_have_text(source)
    assert page.evaluate('CaptureStore.listItems()')[0] == original
    sentence.press('F2')
    sentence.fill('')
    sentence.blur()
    expect(card.locator('.cn-inline-error:not(:empty)')).to_be_visible()
    expect(sentence).to_have_text('')
    assert page.evaluate('CaptureStore.listItems()')[0] == original
    updated = source + '\nBring an umbrella.'
    sentence.press('F2')
    sentence.fill(updated)
    sentence.blur()
    wait_saved(page, original['id'], updated)
    expect_native(page.evaluate('CaptureStore.listItems()')[0], updated, 85)
    updated += '\n손으로 저장'
    sentence.press('F2')
    sentence.fill(updated)
    card.get_by_role('button', name='저장', exact=True).tap()
    wait_saved(page, original['id'], updated)
    expect(sentence).to_have_attribute('contenteditable', 'false')

    # Tab can traverse Cancel and Save before leaving the editor on desktop.
    draft = updated + '\nKeyboard edit.'
    sentence.press('F2')
    sentence.fill(draft)
    for _ in range(3):
        page.keyboard.press('Tab')
        if not card.locator('.cn-inline-actions :focus').count():
            break
        assert page.evaluate('CaptureStore.listItems()')[0]['text'] == updated
    wait_saved(page, original['id'], draft)
    updated = draft

    # An immediate reload may interrupt IndexedDB before the blur write finishes.
    updated += '\n새로고침해도 남는 입력'
    sentence.press('F2')
    sentence.fill(updated)
    page.reload(wait_until='domcontentloaded')
    page.locator('#tabCapture').click()
    expect(sentence).to_have_text(updated)
    sentence.press('Enter')
    sentence.press('Control+Enter')
    wait_saved(page, original['id'], updated)

    # Regular photos keep their tools and fill the card behind the menu.
    png = BytesIO()
    Image.new('RGB', (320, 180), '#334455').save(png, format='PNG')
    page.locator('#cnFileInput').set_input_files({
        'name': 'photo.png', 'mimeType': 'image/png', 'buffer': png.getvalue()
    })
    expect(cards).to_have_count(2)
    photo = cards.last
    expect(photo.locator('.cn-capture-image')).to_be_visible()
    expect_corner_menu(photo)
    assert photo.evaluate("""card => {
        const media = card.querySelector('.cn-media-host').getBoundingClientRect();
        const menu = card.querySelector('.cn-menu-trigger').getBoundingClientRect();
        return media.width >= card.clientWidth - 2 && menu.right <= media.right && menu.top >= media.top;
    }""")
    for action in ('edit-image', 'replace-image', 'download'):
        expect(photo.locator(f'[data-action={action}]')).to_have_count(1)
    expect(photo.locator('[data-action=edit-sentence]')).to_have_count(0)
    legacy = page.evaluate('CaptureStore.exportArchiveData()')

    # Insertion, resizing and reordering work across both origins.
    menu(card, 'insert-sentence')
    expect(size).to_have_value('40')
    field.fill('Inserted in the middle.')
    submit(page)
    inserted = cards.nth(1)
    expect_minimal_card(inserted)
    expect_native(page.evaluate('CaptureStore.listItems()')[1], 'Inserted in the middle.', 40)
    small = font_size(text_field(inserted))
    menu(inserted, 'edit-sentence')
    expect(size).to_have_value('40')
    preview_small = font_size(preview)
    size.fill('100')
    assert font_size(preview) > preview_small
    submit(page)
    assert 0.35 <= small / font_size(text_field(inserted)) <= 0.45
    menu(inserted, 'edit-sentence')
    expect(size).to_have_value('100')
    size.fill('200')
    page.keyboard.press('Escape')
    expect(page.locator('#cnEditor')).to_be_hidden()
    assert page.evaluate('CaptureStore.listItems()')[1]['sentenceSize'] == 100

    # The old canvas limit of 64 lines no longer applies.
    bottom = 'Added at the bottom.' + '\nLine' * 65
    page.locator('[data-action=sentence-bottom]').click()
    expect(size).to_have_value('40')
    field.fill(bottom)
    submit(page)
    assert [i['text'] for i in page.evaluate('CaptureStore.listItems()')] == [
        updated, 'Inserted in the middle.', '', bottom]
    menu(card, 'down')
    expect(cards.nth(1)).to_have_attribute('data-item-id', original['id'])

    menu(card, 'edit-item')
    expect(page.locator('#cnField-title')).to_have_value('')
    expect(page.locator('#cnField-caption')).to_have_value('')
    page.locator('#cnField-title').fill('산책 연습')
    page.locator('#cnField-caption').fill('조건절\n복습')
    submit(page)
    expect(card.locator('.cn-item-title')).to_have_text('산책 연습')
    expect(card.locator('.cn-caption')).to_have_text('조건절\n복습')
    updated += '\n비가 온다.'
    sentence.press('F2')
    sentence.fill(updated)
    sentence.press('Control+Enter')
    wait_saved(page, original['id'], updated)
    menu(card, 'edit-sentence')
    expect(field).to_have_value(updated)
    expect(size).to_have_value('85')
    size.fill('140')
    submit(page)
    saved = page.evaluate('CaptureStore.listItems()')[1]
    assert saved['id'] == original['id'] and saved['order'] == 1
    assert saved['title'] == '산책 연습' and saved['caption'] == '조건절\n복습'
    expect_native(saved, updated, 140)
    assert page.evaluate('async () => (await CaptureStore.exportArchiveData()).files.length') == 1
    for query in ('산책 연습', '조건절', 'UMBRELLA', '걸을 수'):
        page.locator('#cnSearch').fill(query)
        expect(cards).to_have_count(1)
        expect(sentence).to_have_text(updated)
    page.locator('#cnSearch').fill('')

    # A concurrent edit wins, leaving the stale draft available to copy.
    other = text_field(cards.last)
    other.press('F2')
    other.fill('Keep this draft.')
    peer = page.evaluate("""async () => {
      const store = CaptureStore, old = (await store.listItems()).at(-1);
      return store.updateSentence(old.id,{text:'From another window.'},{expected:old});
    }""")
    other.press('Control+Enter')
    expect(cards.last.locator('.cn-inline-error')).to_contain_text('다른 창')
    expect(other).to_have_text('Keep this draft.')
    assert page.evaluate('CaptureStore.listItems()')[-1] == peer
    other.press('Escape')
    page.reload(wait_until='domcontentloaded')
    page.locator('#tabCapture').click()
    expect(sentence).to_have_text(updated)
    expect(text_field(cards.last)).to_have_text(peer['text'])

    page.locator('[data-action=new-group]').click()
    page.locator('#cnField-name').fill('문장 복습')
    submit(page)
    target = page.evaluate('CaptureStore.listGroups()')[1]['id']
    page.locator(f'#cnGroupChips [data-id="{original["groupId"]}"]').click()
    menu(card, 'move')
    page.locator('#cnField-groupId').select_option(target)
    submit(page)
    expect(card).to_have_count(0)
    page.locator(f'#cnGroupChips [data-id="{target}"]').click()
    expect(sentence).to_have_text(updated)
    moved, = page.evaluate('id => CaptureStore.listItems(id)', target)
    expect_native(moved, updated, 140)

    # Restore appends a separate copy. Deleting the first leaves the second editable.
    with page.expect_download() as backup:
        page.locator('[data-action=export]').click()
    page.locator('#cnRestoreInput').set_input_files(backup.value.path())
    submit(page)
    copies = [i for i in page.evaluate('CaptureStore.listItems()') if i['text'] == updated]
    assert len(copies) == 2 and moved in copies
    restored, = [i for i in copies if i != moved]
    assert restored['id'] != moved['id'] and restored['groupId'] != moved['groupId']
    expect_native(restored, updated, 140)
    page.locator(f'#cnGroupChips [data-id="{target}"]').click()
    menu(card, 'delete-item')
    submit(page)
    expect(card).to_have_count(0)
    page.locator(f'#cnGroupChips [data-id="{restored["groupId"]}"]').click()
    expect(text_field(cards.first)).to_have_text(updated)
    check_legacy(page, cards, legacy)
    assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
    assert not errors, errors


if __name__ == '__main__':
    with ThreadingHTTPServer(('127.0.0.1', 0), partial(Quiet, directory=str(ROOT))) as server:
        Thread(target=server.serve_forever, daemon=True).start()
        try:
            with sync_playwright() as p:
                browser = p.chromium.launch(executable_path='/usr/bin/chromium', args=['--no-sandbox'])
                with browser.new_context(viewport={'width': 360, 'height': 800}, service_workers='block',
                                         has_touch=True, is_mobile=True) as context:
                    run(context.new_page(), f'http://127.0.0.1:{server.server_port}/')
                browser.close()
        finally:
            server.shutdown()
    print('Direct sentence editing, menu placement, size, conflicts, backups and legacy PNG compatibility passed.')
