"""Transfer the complete workbook between isolated Chromium browser contexts."""
from base64 import b64encode
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from runpy import run_path
from tempfile import TemporaryDirectory
from threading import Thread
import json
import re

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
REVIEW = 'deck_wrong_mobile'
SOURCE = {'en': 'By serendipity, I ran into Tom and Mary in Boston.',
          'id': '9955114', 'author': 'shekitten', 'license': 'CC0 1.0'}
DECKS = [
    {
        'id': 'mobile-normal', 'name': '휴대폰 단어장',
        'words': [{'eng': 'take notes', 'kor': '메모하다', 'wrong': True, 'mastered': True,
                   'example': ['Take notes now.', 'Take notes again.'],
                   'note': [{'eng': 'first\nsecond', 'kor': '첫 줄\n둘째 줄'}],
                   'wrongLinkId': 'mobile-link', 'custom': {'keep': True}},
                  {'eng': 'serendipity', 'kor': '뜻밖의 행운',
                   'example': SOURCE['en'], 'exampleSources': [SOURCE]}],
        'stats': {'correct': 4}, 'dupes': [],
    },
    {
        'id': REVIEW, 'name': '오답노트', 'kind': 'wrong',
        'words': [{'eng': 'take notes', 'kor': '오답 복사본', 'wrong': False, 'mastered': False,
                   'wrongLinkId': 'mobile-link'}],
        'stats': {'correct': 1}, 'dupes': [],
        'wrongArchive': [
            {'id': 'archived-mobile', 'originalIndex': 0, 'removedAt': '2026-12-01T12:00:00Z',
             'word': {'eng': 'archive', 'kor': '보관', 'mastered': True,
                      'note': {'eng': 'archived\nnote', 'kor': '보관된 메모', 'extra': 7},
                      'example': ['Archived example.']}},
        ],
    },
]
SETTINGS = {
    'activeDeckId': REVIEW, 'recentDeckIds': json.dumps([REVIEW, 'mobile-normal'], separators=(',', ':')),
    'wrongDeckId': REVIEW, 'rangeMemo': '{"mobile-normal":[1,1],"deck_wrong_mobile":[null,1]}',
    'rangeStep': '30', 'darkMode': '1', 'soundOn': '0', 'sfxVol': '0',
    'lastMode': 'wrong', 'bothMode': '1', 'cardDir': 'k2e', 'flipSpeak': '1',
    'autoSpeak': '1', 'speakMode': 'both', 'autoPlaySpeed': '8', 'meaningHidden': '1',
    'lsFilter': 'mastered', 'lsAutoSpeak': None, 'activeTab': 'study',
    'wordbook.spelling.accepted.v1': '["webphrasing"]',
    'captureNotebook.mode': 'list',
    'captureNotebook.presets': json.dumps([
        dict(marker='◆', indent=1, delta=15, bold=True),
        dict(marker='○', indent=2, delta=5, bold=False),
        dict(marker='-', indent=3, delta=0, bold=False),
    ]),
}


class QuietHandler(SimpleHTTPRequestHandler):
    def log_message(self, *_args):
        pass


def open_phone(browser, base, decks, settings, clipboard=False):
    context = browser.new_context(viewport={'width': 390, 'height': 844}, is_mobile=True,
                                  has_touch=True, service_workers='block', accept_downloads=True)
    if clipboard:
        context.grant_permissions(['clipboard-read', 'clipboard-write'], origin=base)
    context.route('**/*', lambda route: route.continue_() if route.request.url.startswith(base)
                  else route.abort())
    page = context.new_page()
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    page.on('dialog', lambda dialog: dialog.dismiss())
    page.goto(base + '/', wait_until='domcontentloaded')
    page.evaluate("""({decks,settings})=>{
      localStorage.setItem('decks',JSON.stringify(decks));
      for(const [key,value] of Object.entries(settings)){
        if(value===null)localStorage.removeItem(key);else localStorage.setItem(key,value);
      }
    }""", {'decks': decks, 'settings': settings})
    page.reload(wait_until='domcontentloaded')
    page.wait_for_function('!!window.CaptureStore && !!window.WorkbookBackup')
    assert page.evaluate('flushDecks()')
    return context, page, errors


def open_backup(page):
    if not page.locator('#backup').evaluate("section=>section.classList.contains('open')"):
        page.locator('#fullBackupHeading').click()
    expect(page.locator('#backupBox')).to_be_visible()


def add_capture_data(page, pdf):
    return page.evaluate("""async pdf=>{
      const {groups}=await CaptureStore.ready();
      const group=await CaptureStore.createGroup('옮길 캡처 목록');
      await CaptureStore.reorderGroups([group.id,...groups.map(g=>g.id)]);
      const canvas=document.createElement('canvas');
      canvas.width=12;canvas.height=10;
      const ctx=canvas.getContext('2d');
      const png=async color=>{
        ctx.fillStyle=color;ctx.fillRect(0,0,12,10);
        return new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
      };
      const original=await png('#456789'),edited=await png('#d38765'),clean=await png('#9db9ab');
      const bytes=Uint8Array.from(atob(pdf),character=>character.charCodeAt(0));
      const [photo]=await CaptureStore.addFiles(group.id,[
        new File([original],'사진.png',{type:'image/png'}),
        new File([bytes],'본문.pdf',{type:'application/pdf'}),
        {blob:original,fileName:'문장.png',sentence:'I took notes.\\n필기했어요.'}
      ]);
      await CaptureStore.updateItem(photo.id,{
        title:'사진 제목',titleStyle:{memoSize:115,memoRuns:[{start:3,end:5,size:150,bold:true}]},
        caption:'사진 메모\\n\\n둘째 문단',memoSize:90,memoBold:true
      });
      await CaptureStore.addNote(group.id,'텍스트 메모\\n다음 줄',photo.id,{memoSize:145,memoBold:true,
        memoRuns:[{start:0,end:3,size:180,bold:false}]});
      const sentence=await CaptureStore.addSentence(group.id,{
        text:'I can edit this.\\n\\n바로 수정해요. <A & B>',sentenceSize:75
      });
      await CaptureStore.updateItem(sentence.id,{caption:'문장 복습',memoSize:120,memoBold:true});
      await CaptureStore.saveImage(photo.id,edited,{
        expectedFileId:photo.fileId,cleanBlob:clean,
        project:{document:{version:1,width:12,height:10,objects:[{
          id:'transfer-note', kind:'text', matrix:[1,0,0,1,0,0],
          clip:{x:0,y:0,width:12,height:10},
          data:{x:1,y:2,text:'편집 글자',color:'#000000',size:3}
        }]},baseBlob:clean,assets:[]}
      });
      localStorage.setItem('captureNotebook.group',group.id);
      return group.id;
    }""", pdf)


def snapshot(page, keys):
    return page.evaluate("""async keys=>{
      const capture=JSON.parse(await(await CaptureStore.exportArchive()).text());
      delete capture.exportedAt;
      return {
        decks:JSON.parse(localStorage.getItem('decks')),capture,
        settings:Object.fromEntries(keys.map(key=>[key,localStorage.getItem(key)]))
      };
    }""", keys)


def click_restore(page):
    page.locator('#backup [onclick="restoreBackup()"]').click()
    expect(page.locator('#confirmBack')).to_have_class(re.compile(r'\bshow\b'))


def restore_between_phones(browser, base, pdf):
    source_context, source, source_errors = open_phone(browser, base, DECKS, {
        **SETTINGS, 'private-test-key': 'must not leave the source',
    }, clipboard=True)
    try:
        group_id = add_capture_data(source, pdf)
        keys = [*SETTINGS, 'captureNotebook.group']
        open_backup(source)
        source.locator('#fullBackupText').click()
        box = source.locator('#backupBox')
        expect(box).to_have_value(re.compile(r'"format"\s*:\s*"workbook-full"'))
        text = box.input_value()
        payload = json.loads(text)
        assert payload['format'] == 'workbook-full' and payload['version'] == 1
        assert payload['activeDeckId'] == REVIEW and payload['settings']['activeDeckId'] == REVIEW
        assert payload['settings']['captureNotebook.group'] == group_id
        captures = payload['captures']['items']
        legacy, native = [item for item in captures if item.get('sentence')]
        note = next(i for i in captures if i['kind'] == 'note' and not i.get('sentence'))
        photo = next(i for i in captures if i.get('editProject'))
        assert note['text'] == '텍스트 메모\n다음 줄' and note['memoSize'] == 145 and note['memoBold'] is True
        assert note['memoRuns'] == [dict(start=0, end=3, size=180, bold=False)]
        assert photo['titleStyle'] == dict(memoSize=115, memoRuns=[dict(start=3, end=5, size=150, bold=True)])
        assert photo['caption'] == '사진 메모\n\n둘째 문단' and photo['memoSize'] == 90 and photo['memoBold'] is True
        assert native['caption'] == '문장 복습' and native['memoSize'] == 120 and native['memoBold'] is True
        assert legacy['kind'] == 'image' and legacy['fileId']
        assert native['kind'] == 'note' and native['fileId'] is None and native['size'] == 0
        assert native['text'] == 'I can edit this.\n\n바로 수정해요. <A & B>' and native['sentenceSize'] == 75
        assert 'private-test-key' not in text and 'must not leave the source' not in text
        source.locator('#fullBackupCopy').click()
        source.wait_for_function('async expected=>await navigator.clipboard.readText()===expected',
                                 arg=text)
        source.evaluate("""()=>{
          navigator.clipboard.writeText=()=>Promise.reject(new Error('Clipboard denied'));
          document.execCommand=()=>false;
        }""")
        source.locator('#fullBackupCopy').click()
        expect(source.locator('#fullBackupStatus')).to_contain_text('직접 복사')
        assert box.evaluate('field=>field.selectionStart===0&&field.selectionEnd===field.value.length')
        with source.expect_download() as download:
            source.locator('#fullBackupDownload').click()
        downloaded = download.value.path().read_text(encoding='utf-8')
        file_payload = json.loads(downloaded)
        for backup in [payload, file_payload]:
            backup.pop('exportedAt', None)
            backup['captures'].pop('exportedAt', None)
        assert file_payload == payload
        expected = snapshot(source, keys)
        assert not source_errors, source_errors
    finally:
        source_context.close()

    old_decks = [{'id': 'recipient', 'name': '기존 단어장',
                  'words': [{'eng': 'old word', 'kor': '원래 단어'}], 'stats': {}, 'dupes': []}]
    target_context, target, target_errors = open_phone(browser, base, old_decks, {
        'activeDeckId': 'recipient', 'speakMode': 'eng', 'darkMode': '0', 'lsAutoSpeak': '1',
        'activeTab': 'study', 'private-test-key': 'must stay on the recipient',
    })
    try:
        target.evaluate("""async()=>{
          const group=await CaptureStore.createGroup('기존 캡처 목록');
          await CaptureStore.addNote(group.id,'원래 캡처 메모',null,{memoSize:85,memoBold:true});
          localStorage.setItem('captureNotebook.group',group.id);
        }""")
        before = snapshot(target, keys)
        open_backup(target)
        box = target.locator('#backupBox')
        box.fill(text)
        click_restore(target)
        target.locator('#confirmBack .cf-cancel').click()
        assert snapshot(target, keys) == before

        target.evaluate("""()=>{
          const original=Storage.prototype.setItem;
          window.restoreBackupStorage=()=>{Storage.prototype.setItem=original};
          Storage.prototype.setItem=function(key,value){
            if(this===localStorage&&key==='speakMode'&&value==='both'&&!window.backupQuotaTriggered){
              window.backupQuotaTriggered=true;
              throw new DOMException('Test quota limit','QuotaExceededError');
            }
            return original.call(this,key,value);
          };
        }""")
        click_restore(target)
        target.locator('#confirmBack .cf-ok').click()
        target.wait_for_function('window.backupQuotaTriggered===true')
        expect(target.locator('#fullBackupStatus[data-error]')).to_contain_text('저장 공간이 부족')
        assert snapshot(target, keys) == before
        expect(box).to_have_value(text)
        target.evaluate('restoreBackupStorage()')

        click_restore(target)
        with target.expect_navigation(wait_until='domcontentloaded'):
            target.locator('#confirmBack .cf-ok').click()
        target.wait_for_function('!!window.CaptureStore')
        assert snapshot(target, keys) == expected
        assert target.evaluate("localStorage.getItem('private-test-key')") == 'must stay on the recipient'
        assert target.evaluate('activeDeckId') == REVIEW
        assert target.evaluate("document.documentElement.dataset.theme") == 'dark'
        assert target.evaluate('getWrongArchiveEntries()[0].word.note.extra') == 7
        assert target.evaluate('exampleSources(decks[0].words[1])') == [SOURCE]

        target.locator('#tabCapture').click()
        expect(target.locator('.cn-group-title')).to_have_text('옮길 캡처 목록')
        expect(target.locator('#cnGroupChips button')).to_have_text(['옮길 캡처 목록', '내 캡처'])
        expect(target.locator('#cnItems')).to_have_attribute('data-mode', 'list')
        expect(target.locator('#cnItems .cn-item')).to_have_count(5)
        expect(target.locator('#cnItems [data-action=edit-sentence]')).to_have_count(2)
        for item in (legacy, native):
            card = target.locator(f'#cnItems [data-item-id="{item["id"]}"]')
            expect(card.locator('.cn-sentence-text')).to_have_text(item['text'])
            expect(card.locator('[data-action=edit-image]')).to_have_count(0)
        target.locator('#tabStudy').click()
        open_backup(target)
        target.locator('#fullBackupFile').set_input_files({
            'name': '휴대폰-백업.json', 'mimeType': 'application/json', 'buffer': downloaded.encode('utf-8'),
        })
        expect(target.locator('#backupBox')).to_have_value('')
        # Reproduce WebKit's rejection of Blob records in an ephemeral session.
        # All files should survive a fresh reload as bytes, including editing layers.
        target.evaluate("""()=>{
          const add=IDBObjectStore.prototype.add;
          IDBObjectStore.prototype.add=function(value,...args){
            if(this.name==='files'&&value.blob instanceof Blob){
              sessionStorage.setItem('blockedBlob','1');
              throw new DOMException('Error preparing Blob/File data to be stored in object store','UnknownError');
            }
            return add.call(this,value,...args);
          };
        }""")
        click_restore(target)
        with target.expect_navigation(wait_until='domcontentloaded'):
            target.locator('#confirmBack .cf-ok').click()
        target.wait_for_function('!!window.CaptureStore')
        assert target.evaluate("sessionStorage.getItem('blockedBlob')") == '1'
        assert snapshot(target, keys) == expected
        assert target.evaluate("""async()=>{
          const items=await CaptureStore.listItems();
          const photo=items.find(item=>item.editProject),sentence=items.find(item=>item.sentence&&item.kind==='image');
          const project=await CaptureStore.getImageProject(photo.id);
          return project.baseBlob.type==='image/png'&&(await CaptureStore.getFile(sentence.fileId)).size===sentence.size;
        }""")
        target.locator('#tabCapture').click()
        field = target.locator(f'#cnItems [data-item-id="{native["id"]}"] .cn-sentence-text')
        changed = 'Edited on my new phone.\n새 기기에서 수정했어요.'
        expect(field).to_have_attribute('contenteditable', 'false')
        field.dblclick()
        expect(field).to_be_editable()
        field.fill(changed)
        field.blur()
        target.wait_for_function("""async ([id,text])=>
          (await CaptureStore.listItems()).some(i=>i.id===id&&i.text===text&&i.sentenceSize===75&&i.fileId===null)
        """, arg=[native['id'], changed])
        after = snapshot(target, keys)
        assert after['capture']['files'] == expected['capture']['files']
        assert all(item in after['capture']['items'] for item in (legacy, note, photo))
        # Updating restored sentence text must leave the independently styled caption alone.
        edited = next(i for i in after['capture']['items'] if i['id'] == native['id'])
        for key in ('caption', 'memoSize', 'memoBold', 'sentenceSize'):
            assert edited[key] == native[key]
        assert not target_errors, target_errors
    finally:
        target_context.close()


def main():
    server = ThreadingHTTPServer(('127.0.0.1', 0), partial(QuietHandler, directory=str(ROOT)))
    Thread(target=server.serve_forever, daemon=True).start()
    try:
        with TemporaryDirectory() as directory, sync_playwright() as playwright:
            pdf = Path(directory) / 'fixture.pdf'
            run_path(str(ROOT / 'tests/captures.browser.py'))['pdf'](pdf)
            browser = playwright.chromium.launch(executable_path='/usr/bin/chromium', headless=True,
                                                 args=['--no-sandbox', '--disable-dev-shm-usage'])
            restore_between_phones(browser, f'http://127.0.0.1:{server.server_address[1]}',
                                   b64encode(pdf.read_bytes()).decode('ascii'))
            browser.close()
        print('Full workbook text transfer, captures, settings, and quota rollback passed.')
    finally:
        server.shutdown()
        server.server_close()


if __name__ == '__main__':
    main()
