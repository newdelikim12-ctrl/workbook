"""Sentence cards use the same image tools, ordering and backups as uploaded photos."""
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
from threading import Thread

from PIL import Image, ImageChops
from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]


class Quiet(SimpleHTTPRequestHandler):
    def log_message(self, *_args):
        pass


def menu(card, action):
    card.locator('.cn-item-menu summary').click()
    button = card.locator(f'.cn-item-menu [data-action="{action}"]')
    if action == 'edit-sentence':
        expect(button).to_have_text('문장·글자 크기 수정')
    button.click()


def expect_minimal_card(card):
    expect(card.locator('.cn-item-menu summary')).to_be_visible()
    expect(card.locator('.cn-item-type:visible, .cn-item-title:visible, .cn-caption:visible, '
                        '.cn-empty-memo:visible, [data-action=sentence-size]:visible')).to_have_count(0)


def submit(page):
    page.locator('#cnEditor button[type=submit]').click()
    expect(page.locator('#cnEditor')).to_be_hidden()
    expect(page.locator('#cnStatus')).not_to_have_text('자료를 불러오는 중…')


def sentence_layout(page, card):
    """Measure the saved PNG itself, so a viewer-only zoom cannot pass this check."""
    with page.expect_download() as download:
        menu(card, 'download')
    with Image.open(download.value.path()) as image:
        gray = image.convert('L')
        paper = Image.new('L', gray.size, gray.getpixel((0, 0)))
        ink = ImageChops.difference(gray, paper)
        _, rows = ink.getprojection()
        # Small gaps inside Korean and Latin glyphs are not line breaks.
        lines = sum(ink and not any(rows[max(0, i-12):i]) for i, ink in enumerate(rows))
        left, _, right, _ = ink.getbbox()
        return image.height / image.width, lines, (right - left) / image.width


def mask_sentence(page, card):
    menu(card, 'edit-image')
    page.wait_for_selector('#cneDialog[open][data-state=ready]')
    page.locator('#cneDialog [data-cne-tool=mask]').click()
    bounds = page.locator('#cneOverlay').bounding_box()
    page.mouse.move(bounds['x'] + bounds['width'] * .2, bounds['y'] + bounds['height'] * .2)
    page.mouse.down()
    page.mouse.move(bounds['x'] + bounds['width'] * .7, bounds['y'] + bounds['height'] * .5, steps=6)
    page.mouse.up()
    page.locator('#cneDialog [data-cne-action=save]').click()
    expect(page.locator('#cneDialog')).to_be_hidden()
    expect(card.locator('[data-action=reveal-image]')).to_have_count(1)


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
    source = 'Even if it rains tomorrow, we can walk.\n\n내일 비가 와도 걸을 수 있어요.\nA < B & C > D.'
    page.locator('[data-action=new-sentence]').click()
    expect(size).to_have_value('40')
    for attr, limit in [('min', '40'), ('max', '200'), ('step', '5')]:
        expect(size).to_have_attribute(attr, limit)
    for invalid in ('  \n ', '\n'.join(['a'] * 65), 'a' + ' ' * 8192):
        field.fill(invalid)
        page.locator('#cnEditor button[type=submit]').click()
        expect(page.locator('#cnEditor .cn-dialog-error:not(:empty)')).to_be_visible()
        expect(field).to_have_value(invalid)
        assert not page.evaluate('CaptureStore.listItems()')
    field.fill(source)
    expect(preview).to_be_visible()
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
    assert original['kind'] == 'image' and original['sentence'] and original['text'] == source
    assert original['sentenceSize'] == 85
    assert original['mime'] == 'image/png' and original['size'] > 0
    legacy = page.evaluate('CaptureStore.exportArchiveData()')
    assert page.evaluate("""archive=>{
      return [35,205].every(size=>{
        archive.items[0].sentenceSize=size;
        try{CaptureStore.prepareArchiveRestore(archive);return false;}catch{return true;}
      });
    }""", legacy)
    del legacy['items'][0]['sentenceSize']
    legacy['groups'][0]['name'] = '이전 버전 문장'
    card = page.locator(f'#cnItems [data-item-id="{original["id"]}"]')
    expect_minimal_card(card)
    card.locator('.cn-capture-image').click()
    expect(page.locator('#cnViewer .cn-capture-image')).to_be_visible()
    page.locator('#cnViewer').get_by_role('button', name='확대', exact=True).click()
    page.locator('#cnViewer [aria-label="자료 보기 닫기"]').click()

    # Downloaded cards are actual images and can also be uploaded as regular photos.
    with page.expect_download() as download:
        menu(card, 'download')
    png = download.value.path().read_bytes()
    with Image.open(download.value.path()) as image:
        assert image.format == 'PNG' and image.width >= 640
        low, high = image.convert('L').getextrema()
        assert high - low > 60
    page.locator('#cnFileInput').set_input_files({'name': 'photo.png', 'mimeType': 'image/png', 'buffer': png})
    expect(cards).to_have_count(2)
    expect_minimal_card(cards.last)
    expect(cards.last.locator('[data-action=edit-sentence]')).to_have_count(0)
    expect(cards.last.locator('[data-action=sentence-size]')).to_have_count(0)

    # Inserting between cards, adding at the bottom and reordering work across both origins.
    menu(card, 'insert-sentence')
    expect(size).to_have_value('40')
    field.fill('Inserted in the middle.')
    submit(page)
    inserted = cards.nth(1)
    expect_minimal_card(inserted)
    assert page.evaluate('CaptureStore.listItems()')[1]['sentenceSize'] == 40

    # The 40% default must shrink the actual glyphs relative to the old 100% size.
    _, lines40, ink40 = sentence_layout(page, inserted)
    menu(inserted, 'edit-sentence')
    expect(size).to_have_value('40')
    size.fill('100')
    submit(page)
    _, lines100, ink100 = sentence_layout(page, inserted)
    assert lines40 == lines100 == 1
    assert 0.35 <= ink40 / ink100 <= 0.45, (ink40, ink100)

    page.locator('[data-action=sentence-bottom]').click()
    expect(size).to_have_value('40')
    field.fill('Added at the bottom.')
    submit(page)
    assert [i['text'] for i in page.evaluate('CaptureStore.listItems()')] == [
        source, 'Inserted in the middle.', '', 'Added at the bottom.']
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
    menu(card, 'edit-sentence')
    expect(field).to_have_value(source)
    expect(size).to_have_value('85')
    updated = source + '\nBring an umbrella.'
    field.fill(updated)
    # Even after the old file deletion has been scheduled, a failed write must roll it back.
    page.evaluate('''() => {
      const add=IDBObjectStore.prototype.add;
      IDBObjectStore.prototype.add=function(...args){
        if(this.name!=='files')return add.apply(this,args);
        IDBObjectStore.prototype.add=add;
        throw new DOMException('quota','QuotaExceededError');
      };
    }''')
    page.locator('#cnEditor button[type=submit]').click()
    expect(page.locator('#cnEditor .cn-dialog-error')).to_contain_text('저장 공간')
    expect(field).to_have_value(updated)
    assert page.evaluate('CaptureStore.listItems()')[1]['text'] == source
    assert page.evaluate('async id=>(await CaptureStore.getFile(id)).size', original['fileId']) == len(png)
    submit(page)
    saved = page.evaluate('CaptureStore.listItems()')[1]
    assert saved['id'] == original['id'] and saved['order'] == 1
    assert saved['title'] == '산책 연습' and saved['caption'] == '조건절\n복습'
    assert saved['text'] == updated and saved['fileId'] != original['fileId']
    assert saved['sentenceSize'] == 85

    # A cancelled size adjustment must not change either the PNG or the stored value.
    menu(card, 'edit-sentence')
    expect(size).to_have_value('85')
    size.fill('200')
    page.keyboard.press('Escape')
    expect(page.locator('#cnEditor')).to_be_hidden()
    assert page.evaluate('CaptureStore.listItems()')[1] == saved

    # Only change the font size. The preview and PNG should both reflow the same text.
    before = saved
    small_height, small_lines, _ = sentence_layout(page, card)
    menu(card, 'edit-sentence')
    expect(size).to_have_value('85')
    expect(field).to_have_value(updated)
    expect(preview).to_be_visible()
    small_ratio = preview.evaluate('canvas=>canvas.height / canvas.width')
    size.fill('140')
    page.wait_for_function("""ratio=>{
      const canvas=document.getElementById('cnSentencePreview');
      return canvas.height/canvas.width>ratio;
    }""", arg=small_ratio)
    submit(page)
    saved = page.evaluate('CaptureStore.listItems()')[1]
    for key in ('id', 'groupId', 'order', 'title', 'caption', 'text'):
        assert saved[key] == before[key], key
    assert saved['sentenceSize'] == 140 and saved['fileId'] != before['fileId']
    large_height, large_lines, _ = sentence_layout(page, card)
    assert large_height > small_height and large_lines > small_lines
    assert page.evaluate('async ()=>(await CaptureStore.exportArchiveData()).files.length') == 4
    for query in ('산책 연습', '조건절', 'UMBRELLA', '걸을 수'):
        page.locator('#cnSearch').fill(query)
        expect(cards).to_have_count(1)
        expect(card).to_be_visible()
    page.locator('#cnSearch').fill('')
    mask_sentence(page, card)

    # Reflowing text would invalidate pen and mask locations. Preserve the marked original.
    marked = page.evaluate('CaptureStore.listItems()')[1]
    assert marked['sentenceSize'] == 140
    menu(card, 'edit-sentence')
    expect(field).to_have_value(updated)
    expect(size).to_have_value('140')
    expect(page.locator('#cnEditor button[type=submit]')).to_have_text('사본 저장')
    field.fill('A fresh copy.')
    size.fill('115')
    submit(page)
    after = page.evaluate('CaptureStore.listItems()')
    assert len(after) == 5 and after[1] == marked
    copy = after[2]
    assert copy['sentence'] and copy['text'] == 'A fresh copy.' and copy['fileId'] != marked['fileId']
    assert 'editedFileId' not in copy and 'editProject' not in copy
    assert copy['title'] == marked['title'] and copy['caption'] == marked['caption']
    assert copy['sentenceSize'] == 115
    sizes = page.evaluate("""async()=>{
      const raw=await CaptureStore.exportArchiveData();
      const restored=CaptureStore.prepareArchiveRestore(raw);
      return Object.fromEntries(restored.items.map(item=>[item.id,item.sentenceSize]));
    }""")
    assert sizes[marked['id']] == 140 and sizes[copy['id']] == 115

    # Replacing the copy with a photo must also remove its searchable source and text action.
    with page.expect_file_chooser() as chooser:
        menu(cards.nth(2), 'replace-image')
    chooser.value.set_files({'name': 'new.png', 'mimeType': 'image/png', 'buffer': png})
    expect(cards.nth(2).locator('[data-action=edit-sentence]')).to_have_count(0)
    replaced = page.evaluate('CaptureStore.listItems()')[2]
    assert replaced['id'] == copy['id'] and not replaced.get('sentence') and replaced['text'] == ''
    assert 'sentenceSize' not in replaced
    expect(cards.nth(2).locator('[data-action=sentence-size]')).to_have_count(0)

    # A concurrent photo replacement wins over a stale sentence draft.
    menu(cards.last, 'edit-sentence')
    field.fill('Keep this draft.')
    peer = page.evaluate('''async () => {
      const store=CaptureStore, old=(await store.listItems()).at(-1);
      return store.replaceImage(old.id,await store.getFile(old.fileId),{expectedFileId:old.fileId});
    }''')
    page.locator('#cnEditor button[type=submit]').click()
    expect(page.locator('#cnEditor .cn-dialog-error')).to_contain_text('다른 창')
    expect(field).to_have_value('Keep this draft.')
    assert page.evaluate('CaptureStore.listItems()')[-1] == peer
    page.keyboard.press('Escape')
    page.reload(wait_until='domcontentloaded')
    page.locator('#tabCapture').click()
    expect(card.locator('[data-action=reveal-image]')).to_have_count(1)
    assert page.evaluate('CaptureStore.listItems()')[1]['text'] == updated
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
    expect(card.locator('.cn-capture-image')).to_be_visible()
    moved, = page.evaluate('id=>CaptureStore.listItems(id)', target)
    assert moved['text'] == updated and moved['editedFileId'] and moved['fileId'] == saved['fileId']

    # Restore appends a separate copy. Deleting the first still leaves the second editable.
    with page.expect_download() as backup:
        page.locator('[data-action=export]').click()
    page.locator('#cnRestoreInput').set_input_files(backup.value.path())
    submit(page)
    copies = [i for i in page.evaluate('CaptureStore.listItems()') if i['text'] == updated]
    assert len(copies) == 2 and moved in copies
    restored, = [i for i in copies if i != moved]
    for key in ('id', 'groupId', 'fileId', 'editedFileId'):
        assert restored[key] != moved[key], key
    page.locator(f'#cnGroupChips [data-id="{target}"]').click()
    menu(card, 'delete-item')
    submit(page)
    expect(card).to_have_count(0)
    page.locator(f'#cnGroupChips [data-id="{restored["groupId"]}"]').click()
    expect(cards.first.locator('.cn-capture-image')).to_be_visible()
    expect(cards.first.locator('[data-action=reveal-image]')).to_have_count(1)
    assert restored['sentence'] and page.evaluate('CaptureStore.listItems()').count(restored) == 1
    assert restored['sentenceSize'] == moved['sentenceSize'] == 140
    menu(cards.first, 'edit-sentence')
    expect(field).to_have_value(updated)
    expect(size).to_have_value('140')
    page.keyboard.press('Escape')

    # Older backups have source text and PNGs but no explicit size.
    page.locator('#cnRestoreInput').set_input_files({
        'name': 'legacy.json', 'mimeType': 'application/json', 'buffer': json.dumps(legacy).encode()
    })
    submit(page)
    page.locator('#cnGroupChips button').filter(has_text='이전 버전 문장').click()
    expect_minimal_card(cards.first)
    menu(cards.first, 'edit-sentence')
    expect(field).to_have_value(source)
    expect(size).to_have_value('100')
    size.fill('120')
    submit(page)
    legacy_id = cards.first.get_attribute('data-item-id')
    entries = page.evaluate('CaptureStore.listItems()')
    assert next(item for item in entries if item['id'] == legacy_id)['sentenceSize'] == 120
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
    print('Sentence creation, preview, text size and wrapping, PNG, edits, photo tools, move and backup passed.')
