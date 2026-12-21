"""Sentence cards use the same image tools, ordering and backups as uploaded photos."""
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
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
    card.locator(f'.cn-item-menu [data-action="{action}"]').click()


def submit(page):
    page.locator('#cnEditor button[type=submit]').click()
    expect(page.locator('#cnEditor')).to_be_hidden()
    expect(page.locator('#cnStatus')).not_to_have_text('자료를 불러오는 중…')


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
    source = 'Even if it rains, we can walk.\n\n비가 와도 걸을 수 있어요.\nA < B & C > D.'
    page.locator('[data-action=new-sentence]').click()
    for invalid in ('  \n ', '\n'.join(['a'] * 65), 'a' + ' ' * 8192):
        field.fill(invalid)
        page.locator('#cnEditor button[type=submit]').click()
        expect(page.locator('#cnEditor .cn-dialog-error:not(:empty)')).to_be_visible()
        expect(field).to_have_value(invalid)
        assert not page.evaluate('CaptureStore.listItems()')
    field.fill(source)
    submit(page)
    expect(cards).to_have_count(1)
    original, = page.evaluate('CaptureStore.listItems()')
    assert original['kind'] == 'image' and original['sentence'] and original['text'] == source
    assert original['mime'] == 'image/png' and original['size'] > 0
    card = page.locator(f'#cnItems [data-item-id="{original["id"]}"]')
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
    expect(cards.last.locator('[data-action=edit-sentence]')).to_have_count(0)

    # Inserting between cards, adding at the bottom and reordering work across both origins.
    menu(card, 'insert-sentence')
    field.fill('Inserted in the middle.')
    submit(page)
    page.locator('[data-action=sentence-bottom]').click()
    field.fill('Added at the bottom.')
    submit(page)
    assert [i['text'] for i in page.evaluate('CaptureStore.listItems()')] == [
        source, 'Inserted in the middle.', '', 'Added at the bottom.']
    menu(card, 'down')
    expect(cards.nth(1)).to_have_attribute('data-item-id', original['id'])

    menu(card, 'edit-item')
    page.locator('#cnField-title').fill('산책 연습')
    page.locator('#cnField-caption').fill('조건절\n복습')
    submit(page)
    menu(card, 'edit-sentence')
    expect(field).to_have_value(source)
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
    assert page.evaluate('async ()=>(await CaptureStore.exportArchiveData()).files.length') == 4
    for query in ('산책 연습', '조건절', 'UMBRELLA', '걸을 수'):
        page.locator('#cnSearch').fill(query)
        expect(cards).to_have_count(1)
        expect(card).to_be_visible()
    page.locator('#cnSearch').fill('')
    mask_sentence(page, card)

    # Reflowing text would invalidate pen and mask locations. Preserve the marked original.
    marked = page.evaluate('CaptureStore.listItems()')[1]
    menu(card, 'edit-sentence')
    expect(field).to_have_value(updated)
    expect(page.locator('#cnEditor button[type=submit]')).to_have_text('사본 저장')
    field.fill('A fresh copy.')
    submit(page)
    after = page.evaluate('CaptureStore.listItems()')
    assert len(after) == 5 and after[1] == marked
    copy = after[2]
    assert copy['sentence'] and copy['text'] == 'A fresh copy.' and copy['fileId'] != marked['fileId']
    assert 'editedFileId' not in copy and 'editProject' not in copy
    assert copy['title'] == marked['title'] and copy['caption'] == marked['caption']

    # Replacing the copy with a photo must also remove its searchable source and text action.
    with page.expect_file_chooser() as chooser:
        menu(cards.nth(2), 'replace-image')
    chooser.value.set_files({'name': 'new.png', 'mimeType': 'image/png', 'buffer': png})
    expect(cards.nth(2).locator('[data-action=edit-sentence]')).to_have_count(0)
    replaced = page.evaluate('CaptureStore.listItems()')[2]
    assert replaced['id'] == copy['id'] and not replaced.get('sentence') and replaced['text'] == ''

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
    menu(cards.first, 'edit-sentence')
    expect(field).to_have_value(updated)
    page.keyboard.press('Escape')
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
    print('Sentence creation, PNG, mixed ordering, text edits, photo tools, search, move and backup passed.')
