"""Capture notebook browser regressions. Run: python tests/captures.browser.py.
Requires Python Playwright and Chromium (system Chromium or Playwright install).
All browsers use isolated temporary storage; existing browser data is never opened.
"""
from functools import partial
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Thread
import json
import shutil
import struct
import zlib
from playwright.sync_api import expect, sync_playwright

ROOT=Path(__file__).resolve().parents[1]

class Quiet(SimpleHTTPRequestHandler):
    def log_message(self,*args): pass

def click_menu(card, name):
    card.locator('.cn-item-menu summary').click()
    card.locator(f'.cn-item-menu [data-action="{name}"]').click()

def pinch_and_pan_pdf(page,scroll,first_page,fit):
    fitted=first_page.bounding_box()
    x=fitted['x']+fitted['width']/2
    y=fitted['y']+fitted['height']/2
    session=page.context.new_cdp_session(page)
    def touch(kind,*offsets):
        points=[{'x':x+dx,'y':y,'id':i} for i,dx in enumerate(offsets,1)]
        session.send('Input.dispatchTouchEvent',{'type':kind,'touchPoints':points})
    try:
        touch('touchStart',-40,40)
        touch('touchMove',-80,80)
        touch('touchEnd')
        assert first_page.bounding_box()['width']>fitted['width']*1.5
        assert page.evaluate('visualViewport.scale')==1
        start=scroll.evaluate('(e)=>e.scrollLeft')
        touch('touchStart',0)
        touch('touchMove',-50)
        touch('touchEnd')
        assert scroll.evaluate('(e)=>e.scrollLeft')>start+30
    finally:
        session.detach()
    fit.click()
    expect(fit).to_have_text('100%')
    assert abs(first_page.bounding_box()['width']-fitted['width'])<1

def replace_capture_photo(page, card, replacement, image_width):
    before=page.evaluate('CaptureStore.ready()')
    cards=page.locator('#cnItems .cn-item')
    next_card=cards.nth(1).element_handle()
    original=before['items'][0]
    assert card.get_attribute('data-item-id')==original['id']
    assert cards.locator('[data-action=replace-image]').count()==2
    with page.expect_file_chooser() as chooser:
        click_menu(card, 'replace-image')
    assert not chooser.value.is_multiple()
    assert chooser.value.element.get_attribute('accept')=='image/*'
    chooser.value.set_files([])
    assert page.evaluate('CaptureStore.ready()')==before

    with page.expect_file_chooser() as chooser:
        click_menu(card, 'replace-image')
    chooser.value.set_files({'name':'invalid.png','mimeType':'image/png','buffer':b'not an image'})
    expect(page.locator('#cnStatus')).to_contain_text('이 사진을 열 수 없어요')
    assert page.evaluate('CaptureStore.ready()')==before

    with page.expect_file_chooser() as chooser:
        click_menu(card, 'replace-image')
    chooser.value.set_files(str(replacement))
    expect(page.locator('#cnStatus')).to_contain_text('사진을 교체했어요')
    expect(card.locator('.cn-capture-image')).to_have_js_property('naturalWidth',image_width)
    assert cards.nth(1).evaluate('(card, previous)=>card.isSameNode(previous)',next_card)
    after=page.evaluate('CaptureStore.ready()')['items']
    updated=after[0]
    for key in ('id','groupId','order','title','caption','createdAt'):
        assert updated[key]==original[key],key
    assert updated['fileId']!=original['fileId'] and updated['fileName']==replacement.name
    assert after[1:]==before['items'][1:]
    return updated['id']

def png(path,width,height,color):
    def chunk(kind,data):
        return struct.pack('>I',len(data))+kind+data+struct.pack('>I',zlib.crc32(kind+data)&0xffffffff)
    raw=(b'\0'+bytes(color)*width)*height
    path.write_bytes(b'\x89PNG\r\n\x1a\n'+chunk(b'IHDR',struct.pack('>IIBBBBB',width,height,8,2,0,0,0))+chunk(b'IDAT',zlib.compress(raw))+chunk(b'IEND',b''))

def pdf(path):
    objects=[b'<< /Type /Catalog /Pages 2 0 R >>',b'<< /Type /Pages /Kids [3 0 R 5 0 R 7 0 R] /Count 3 >>']
    for page in range(3):
        content=('BT /F1 24 Tf 30 350 Td (CAPTURE PDF PAGE '+str(page+1)+') Tj ET').encode()
        objects.append(('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 400] /Resources << /Font << /F1 9 0 R >> >> /Contents '+str(4+page*2)+' 0 R >>').encode())
        objects.append(b'<< /Length '+str(len(content)).encode()+b' >>\nstream\n'+content+b'\nendstream')
    objects.append(b'<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>')
    out=bytearray(b'%PDF-1.4\n');offsets=[0]
    for i,obj in enumerate(objects,1):
        offsets.append(len(out));out.extend(str(i).encode()+b' 0 obj\n'+obj+b'\nendobj\n')
    offset=len(out);out.extend(b'xref\n0 '+str(len(offsets)).encode()+b'\n0000000000 65535 f \n')
    for value in offsets[1:]:out.extend(f'{value:010d} 00000 n \n'.encode())
    out.extend(b'trailer\n<< /Size '+str(len(offsets)).encode()+b' /Root 1 0 R >>\nstartxref\n'+str(offset).encode()+b'\n%%EOF')
    path.write_bytes(out)

# STORE_CHECKS is inserted below from the real IndexedDB transaction regression.
STORE_CHECKS=r'''async()=>{
   const s=CaptureStore, checks=[];
   const assert=(v,m)=>{if(!v)throw Error(m);};
   const equal=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
   localStorage.setItem('decks','word-data-untouched');
   const initial=await s.ready();assert(initial.groups.length===1&&initial.items.length===0,'default group');
   const inbox=initial.groups[0].id,math=await s.createGroup('  수학  ');assert(math.name==='수학','group trim');
   const added=await s.addFiles(inbox,[new File(['image-one'],'first.png',{type:'image/png'}),new File(['%PDF-1.7 example'],'lesson.pdf',{type:'application/pdf'})]);
   assert(added.length===2&&added[0].order===0&&added[1].order===1,'batch order');
   const note=await s.addNote(inbox,'첫 줄\n\n둘째 줄',added[0].id);
   let items=await s.listItems(inbox);assert(equal(items.map(i=>i.kind),['image','note','pdf']),'insert note between files');
   assert(equal(items.map(i=>i.order),[0,1,2]),'contiguous order');
   await s.updateItem(added[0].id,{title:'복습 이미지',caption:'메모 첫 줄\n둘째 줄',rotation:90});
   assert(await(await s.getFile(added[0].fileId)).text()==='image-one','blob retained');
   await s.moveItem(added[1].id,math.id);assert((await s.listItems(math.id))[0].id===added[1].id,'move file');
   await s.reorderItem(note.id,-1);items=await s.listItems(inbox);assert(items[0].id===note.id,'move order');
   await s.reorderItems(inbox,items.map(i=>i.id).reverse());assert((await s.listItems(inbox))[0].id===added[0].id,'full reorder');
   checks.push('files, groups, interleaved notes, editing, movement and ordering');
   const before=await s.ready(),fileCountBefore=JSON.parse(await(await s.exportArchive()).text()).files.length;
   const add=IDBObjectStore.prototype.add;let writes=0,failed=false;
   IDBObjectStore.prototype.add=function(...args){if(this.name==='items'&&++writes===2)throw new DOMException('full','QuotaExceededError');return add.apply(this,args);};
   try{await s.addFiles(inbox,[new File(['new-one'],'new.png',{type:'image/png'}),new File(['new-two'],'new2.png',{type:'image/png'})]);}catch(e){failed=e.name==='QuotaExceededError';}finally{IDBObjectStore.prototype.add=add;}
   assert(failed,'quota error surfaced');assert(equal(await s.ready(),before),'quota abort metadata rollback');
   assert(JSON.parse(await(await s.exportArchive()).text()).files.length===fileCountBefore,'quota abort blob rollback');
   let rejected=false;try{await s.reorderItems(inbox,['missing']);}catch(e){rejected=true;}assert(rejected&&equal(await s.ready(),before),'stale reorder rejected');
   rejected=false;try{await s.addNote(inbox,'draft','missing-anchor');}catch(e){rejected=true;}assert(rejected&&equal(await s.ready(),before),'stale insertion rejected');
   checks.push('atomic cross-store quota rollback and stale-operation protection');
   const archive=await s.exportArchive(),raw=JSON.parse(await archive.text());assert(raw.format==='workbook-captures'&&raw.version===1,'backup format');
   assert(raw.files.length===2,'backup blob count');
   const restored=await s.importArchive(archive);assert(restored.items.length===before.items.length*2&&restored.groups.length===before.groups.length*2,'append restored count');
   for(const item of before.items)assert(equal(restored.items.find(i=>i.id===item.id),item),'restore preserved existing item');
   for(const item of restored.items.filter(i=>!before.items.some(old=>old.id===i.id))){
    if(item.kind==='note')assert(item.text==='첫 줄\n\n둘째 줄','restored multiline note');
    if(item.kind==='image')assert(await(await s.getFile(item.fileId)).text()==='image-one','restored image blob');
    if(item.kind==='pdf')assert(await(await s.getFile(item.fileId)).text()==='%PDF-1.7 example','restored PDF blob');
   }
   const bad=structuredClone(raw);bad.items.find(i=>i.kind==='image').fileId='missing';
   rejected=false;try{await s.importArchive(JSON.stringify(bad));}catch(e){rejected=true;}assert(rejected&&equal(await s.ready(),restored),'invalid archive is atomic');
   rejected=false;try{await s.importArchive('{bad-json');}catch(e){rejected=true;}assert(rejected&&equal(await s.ready(),restored),'malformed archive is atomic');
   checks.push('archive roundtrip, remapped IDs, original blobs and invalid backup preservation');
   await Promise.all([s.addNote(inbox,'concurrent A'),s.addNote(inbox,'concurrent B')]);
   items=await s.listItems(inbox);assert(items.filter(i=>i.text.startsWith('concurrent')).length===2,'concurrent additions kept');assert(equal(items.map(i=>i.order),items.map((_,i)=>i)),'concurrent contiguous order');
   checks.push('concurrent transactions reread current records');
   const movedFile=await s.getFile(added[1].fileId);assert(movedFile.size>0,'file before group deletion');
   await s.deleteGroup(math.id);rejected=false;try{await s.getFile(added[1].fileId);}catch(e){rejected=true;}assert(rejected,'deleted group removes blobs');
   await s.removeItem(added[0].id);rejected=false;try{await s.getFile(added[0].fileId);}catch(e){rejected=true;}assert(rejected,'deleted item removes blob');
   assert(localStorage.getItem('decks')==='word-data-untouched','word storage untouched');
   checks.push('atomic group/item deletion and vocabulary storage isolation');
   return {passed:true,checks,groups:(await s.listGroups()).length,items:(await s.listItems()).length};
  }'''


def dialog_regressions(browser,base,image_path):
    context=browser.new_context(viewport={'width':390,'height':844},is_mobile=True,has_touch=True,service_workers='block')
    context.route('https://cdn.jsdelivr.net/**',lambda route:route.abort())
    page=context.new_page();errors=[];page.on('pageerror',lambda error:errors.append(str(error)))
    try:
        page.goto(base+'/',wait_until='domcontentloaded');page.evaluate("showTab('captures')");page.wait_for_selector('#cnGroupChips button')
        note=page.evaluate("async()=>{const [group]=await CaptureStore.listGroups();const note=await CaptureStore.addNote(group.id,'Original note');await CaptureNotebook.open();return note;}")
        click_menu(page.locator(f'.cn-item[data-item-id="{note["id"]}"]'), 'edit-item')
        page.locator('#cnField-text').fill('Local note draft\nKeep this line')
        page.evaluate("id=>CaptureStore.updateItem(id,{text:'Other window note'})",note['id'])
        page.locator('#cnEditor button[type=submit]').click();page.wait_for_selector('#cnEditor .cn-dialog-error:not(:empty)')
        assert page.locator('#cnField-text').is_enabled() and page.locator('#cnField-text').input_value()=='Local note draft\nKeep this line'
        assert page.evaluate('id=>CaptureStore.listItems().then(items=>items.find(i=>i.id===id).text)',note['id'])=='Other window note'
        page.locator('#cnEditor').get_by_role('button',name='취소',exact=True).click();page.evaluate('()=>CaptureNotebook.open()')
        page.locator('#cnFileInput').set_input_files(str(image_path));page.wait_for_selector('#cnItems .cn-item[data-item-id] .cn-capture-image')
        image=page.evaluate("()=>CaptureStore.listItems().then(items=>items.find(i=>i.kind==='image'))")
        click_menu(page.locator(f'.cn-item[data-item-id="{image["id"]}"]'), 'edit-item')
        page.locator('#cnField-title').fill('Local image title');page.locator('#cnField-caption').fill('Local image memo\nKeep this line')
        page.evaluate("id=>CaptureStore.updateItem(id,{caption:'Other window memo'})",image['id'])
        page.locator('#cnEditor button[type=submit]').click();page.wait_for_selector('#cnEditor .cn-dialog-error:not(:empty)')
        assert page.locator('#cnField-title').input_value()=='Local image title'
        assert page.locator('#cnField-caption').is_enabled() and page.locator('#cnField-caption').input_value()=='Local image memo\nKeep this line'
        actual=page.evaluate('id=>CaptureStore.listItems().then(items=>items.find(i=>i.id===id))',image['id'])
        assert actual['title']==image['title'] and actual['caption']=='Other window memo'
        page.locator('#cnEditor').get_by_role('button',name='취소',exact=True).click()
        page.evaluate("()=>{window.captureCues=[];window.realPlaySound=window.playSound;window.playSound=cue=>captureCues.push(cue)}")
        page.evaluate("()=>{window.dialogRealStore=CaptureStore;window.CaptureStore={...CaptureStore,addNote:(...args)=>new Promise((resolve,reject)=>{window.rejectDialogSave=reject})};}")
        page.locator('[data-action=new-note]').click();page.locator('#cnField-text').fill('Pending save draft\nKeep every line')
        page.locator('#cnEditor button[type=submit]').click();page.wait_for_function('typeof rejectDialogSave==="function"')
        assert page.locator('#cnField-text').is_disabled() and page.locator('#cnEditor form').get_attribute('aria-busy')=='true'
        assert page.locator('#cnEditor').get_by_role('button',name='취소',exact=True).is_disabled()
        page.keyboard.press('Escape');assert page.locator('#cnEditor').evaluate('(dialog)=>dialog.open')
        page.evaluate("()=>rejectDialogSave(new DOMException('full','QuotaExceededError'))")
        page.wait_for_selector('#cnEditor .cn-dialog-error:not(:empty)')
        assert page.locator('#cnField-text').is_enabled() and page.locator('#cnField-text').input_value()=='Pending save draft\nKeep every line'
        assert page.evaluate('captureCues.splice(0)')==['memo']  # No save cue on failure.
        page.evaluate('()=>{window.CaptureStore=dialogRealStore}')
        page.locator('#cnEditor button[type=submit]').click();page.wait_for_function("()=>CaptureStore.listItems().then(items=>items.some(i=>i.text==='Pending save draft\\nKeep every line'))")
        page.wait_for_function('!document.querySelector("#cnEditor").open')
        expect(page.locator('#cnStatus')).to_contain_text('제목을 추가했어요')
        assert page.evaluate('captureCues.splice(0)')==['add']
        page.locator('.cn-note-text').filter(has_text='Pending save draft').click()
        field=page.locator('.cn-memo-form textarea')
        field.fill('Updated saved note')
        field.press('Control+Enter')
        expect(page.locator('#cnStatus')).to_contain_text('제목을 저장했어요')
        assert page.evaluate('captureCues.splice(0)')==['memo','memoSave']
        for mode in ('list','list','feed'):
            page.locator(f'[data-action=mode-{mode}]').click()
        assert page.evaluate('captureCues.splice(0)')==['toggle','toggle']
        page.evaluate('window.playSound=realPlaySound')
        before=page.evaluate('()=>CaptureStore.ready()')
        page.locator('[data-action=new-note]').click();page.locator('#cnField-text').fill('Canceled by leaving captures')
        page.evaluate("showTab('study')");assert not page.locator('#cnEditor').evaluate('(dialog)=>dialog.open')
        assert page.locator('#studyView').is_visible() and page.evaluate('()=>CaptureStore.ready()')==before
        page.evaluate("showTab('captures')");page.wait_for_selector('#cnItems .cn-item')
        page.locator('[data-action=new-note]').click();assert page.locator('#cnField-text').input_value()==''
        page.locator('#cnEditor').get_by_role('button',name='취소',exact=True).click()

        peer=context.new_page()
        peer.goto(base+'/manifest.json')
        peer.add_script_tag(url=base+'/captures-store.js')
        group=page.evaluate("""async()=>{
          const group=await CaptureStore.createGroup('Concurrent capture list');
          await CaptureStore.addNote(group.id,'First confirmed note');
          await CaptureNotebook.open();
          return group;
        }""")
        page.locator('#cnGroupChips button').filter(has_text='Concurrent capture list').click()
        page.wait_for_selector('#cnItems .cn-note-text:text("First confirmed note")')
        dialog=page.locator('#cnEditor')
        submit=dialog.locator('button[type=submit]')
        cancel=dialog.locator('button[type=button]')
        page.locator('[data-action=delete-group]').click()
        assert '1개' in dialog.locator('.cn-dialog-description').inner_text()
        late=peer.evaluate("id=>CaptureStore.addNote(id,'Added in another window')",group['id'])
        submit.click()
        dialog.locator('.cn-dialog-error:text("다른 창에서")').wait_for()
        assert page.evaluate("id=>CaptureStore.listItems(id).then(items=>items.map(i=>i.text))",group['id'])==['First confirmed note','Added in another window']
        cancel.click()
        page.locator('[data-action=delete-group]').click()
        assert '2개' in dialog.locator('.cn-dialog-description').inner_text()
        peer.evaluate("id=>CaptureStore.updateItem(id,{text:'Edited in another window'})",late['id'])
        submit.click()
        dialog.locator('.cn-dialog-error:text("다른 창에서")').wait_for()
        assert page.evaluate("id=>CaptureStore.listItems(id).then(items=>items.map(i=>i.text))",group['id'])==['First confirmed note','Edited in another window']
        cancel.click()
        late_row=page.locator(f'.cn-item[data-item-id="{late["id"]}"]')
        late_row.locator('summary').click()
        late_row.locator('[data-action=delete-item]').press('Enter')
        peer.evaluate("id=>CaptureStore.updateItem(id,{text:'Edited again in another window'})",late['id'])
        submit.click()
        dialog.locator('.cn-dialog-error:text("다른 창에서")').wait_for()
        assert page.evaluate("id=>CaptureStore.listItems(id).then(items=>items.map(i=>i.text))",group['id'])==['First confirmed note','Edited again in another window']
        cancel.click()
        late_row.locator('summary').click()
        late_row.locator('[data-action=delete-item]').press('Enter')
        submit.click()
        late_row.wait_for(state='detached')
        page.locator('[data-action=delete-group]').click()
        assert '1개' in dialog.locator('.cn-dialog-description').inner_text()
        submit.click()
        page.locator('#cnGroupChips button').filter(has_text='Concurrent capture list').wait_for(state='detached')
        assert not page.evaluate('id=>CaptureStore.listGroups().then(groups=>groups.some(g=>g.id===id))',group['id'])
        peer.close()

        assert not errors,errors
        return {'case':'capture edit dialogs','staleNoteAndCaptionDraftsPreserved':True,'pendingSaveFieldsLocked':True,'failedSaveRetry':True,'leavingClosesUnsavedDialog':True,'concurrentDeletionRequiresNewConfirmation':True,'errors':errors}
    finally:context.close()


def navigation_regression(browser,base,image_path,pdf_path):
    context=browser.new_context(viewport={'width':390,'height':700},is_mobile=True,has_touch=True,
                                reduced_motion='reduce',service_workers='block')
    context.route('https://cdn.jsdelivr.net/**',lambda route:route.abort())
    try:
        page=context.new_page()
        page.goto(base+'/',wait_until='domcontentloaded')
        page.locator('#tabCapture').click()
        page.wait_for_selector('#cnGroupChips button')
        group_id=page.evaluate("""async()=>{
          const group=await CaptureStore.createGroup('이동 테스트');
          const matching=new Set([1,2,3,7,9,10,11]);
          for(let index=0;index<13;index++){
            const label=matching.has(index)?'찾을 메모':'다른 메모';
            await CaptureStore.addNote(group.id,label+' '+index+'\\n내용'.repeat(index>=9?24:5));
          }
          await CaptureNotebook.open();
          return group.id;
        }""")
        page.locator(f'#cnGroupChips [data-id="{group_id}"]').click()
        cards=page.locator('#cnItems .cn-item')
        expect(cards).to_have_count(13)
        rail=page.locator('.cn-scroll-nav')
        search=page.locator('#cnSearch')
        search.fill('찾을 메모')
        expect(cards).to_have_count(7)
        up=rail.locator('[data-position=start]')
        down=rail.locator('[data-position=end]')
        expect(rail.locator('[data-position=middle]')).to_have_count(0)
        expect(up).to_be_hidden()
        expect(down).to_be_visible()
        page.evaluate("scrollTo({top:document.scrollingElement.scrollHeight/2,behavior:'instant'})")
        expect(up).to_be_visible()
        expect(down).to_be_visible()
        up.click()
        page.wait_for_function('scrollY < 2')
        expect(up).to_be_hidden()
        search.clear()
        down.click()
        page.wait_for_function('document.scrollingElement.scrollHeight-innerHeight-scrollY < 2')
        expect(up).to_be_visible()
        expect(down).to_be_hidden()

        upload=page.get_by_role('button',name='목록 끝에 이미지·PDF 추가',exact=True)
        assert upload.evaluate("button=>button.getBoundingClientRect().bottom<=document.getElementById('tabBar').getBoundingClientRect().top")
        before=page.evaluate('id=>CaptureStore.listItems(id)',group_id)
        with page.expect_file_chooser() as chooser:
            upload.click()
        assert chooser.value.is_multiple() and chooser.value.element.get_attribute('id')=='cnFileInput'
        chooser.value.set_files([str(image_path),str(pdf_path)])
        expect(cards).to_have_count(15)
        after=page.evaluate('id=>CaptureStore.listItems(id)',group_id)
        assert after[:13]==before and [entry['kind'] for entry in after[13:]]==['image','pdf']
        page.locator('#tabList').click()
        expect(rail).to_be_hidden()
        expect(upload).to_be_hidden()
        return {'case':'capture navigation','contextualScrollButtons':True,'appendMediaToActiveGroup':True}
    finally:context.close()


def run():
    server=ThreadingHTTPServer(('127.0.0.1',0),partial(Quiet,directory=str(ROOT)))
    Thread(target=server.serve_forever,daemon=True).start()
    base=f'http://127.0.0.1:{server.server_address[1]}'
    reports=[]
    try:
        with TemporaryDirectory() as temp,sync_playwright() as p:
            fixtures=Path(temp);one=fixtures/'first.png';two=fixtures/'second.png';document=fixtures/'lesson.pdf';replacement=fixtures/'replacement.png'
            png(one,180,240,(70,110,160));png(two,240,140,(150,100,70));pdf(document)
            replacement_width=156
            png(replacement,replacement_width,211,(80,130,85))
            binary=shutil.which('chromium') or shutil.which('google-chrome')
            options={'headless':True,'args':['--no-sandbox','--disable-dev-shm-usage']}
            if binary:options['executable_path']=binary
            browser=p.chromium.launch(**options)
            isolated=browser.new_context(service_workers='block')
            store_page=isolated.new_page();store_page.goto(base+'/manifest.json')
            store_page.add_script_tag(url=base+'/captures-store.js')
            reports.append(store_page.evaluate(STORE_CHECKS));isolated.close()
            for width,height in [(320,740),(390,844),(1280,960)]:
                context=browser.new_context(viewport={'width':width,'height':height},is_mobile=width<600,has_touch=width<600,service_workers='allow' if width==390 else 'block',accept_downloads=True)
                context.route('https://cdn.jsdelivr.net/**',lambda route:route.abort())
                context.add_init_script("if(!localStorage.getItem('capture-regression-seeded')){localStorage.setItem('decks',JSON.stringify([{id:'words',name:'기존 단어장',words:[{eng:'keep',kor:'유지하다',example:['Keep my example.'],note:[{eng:'retained',kor:'보존한 메모'}]},{eng:'safe',kor:'안전한'}],stats:{},dupes:[]}]));localStorage.setItem('activeDeckId','words');localStorage.setItem('darkMode','0');localStorage.setItem('capture-regression-seeded','1');}")
                page=context.new_page();errors=[];page.on('pageerror',lambda e:errors.append(str(e)))
                page.goto(base+'/',wait_until='domcontentloaded');page.wait_for_function('!!window.CaptureNotebook')
                # Allow a slow browser to complete the tab click before the first automatic advance.
                page.evaluate('showWord(words[0],0);autoPlay=true;autoPlaySpeed=10;scheduleAutoPlay()')
                words_before=page.evaluate('JSON.stringify(words)');page.evaluate('flushDecks()');disk_before=page.evaluate("localStorage.getItem('decks')")
                page.locator('#tabCapture').click();page.wait_for_selector('#cnGroupChips button')
                assert page.evaluate('autoPlay') is False
                assert page.locator('#captureView').is_visible() and page.locator('#studyView').is_hidden()
                page.keyboard.press('w');page.keyboard.press('p');page.keyboard.press('Space');page.keyboard.press('ArrowRight')
                assert page.locator('#captureView').is_visible() and page.evaluate('currentIndex')==0
                page.locator('[data-action=new-group]').click();page.locator('#cnField-name').fill('시험 캡처');page.locator('#cnEditor button[type=submit]').click()
                page.wait_for_function("document.querySelector('.cn-group-title').textContent==='시험 캡처'")
                page.locator('#cnFileInput').set_input_files([str(one),str(document)])
                page.wait_for_function("document.querySelectorAll('#cnItems .cn-item').length===2")
                cards=page.locator('#cnItems .cn-item');first=cards.first
                with page.expect_file_chooser() as chooser:
                    click_menu(first, 'insert-files')
                chooser.value.set_files(str(two))
                page.wait_for_function("document.querySelectorAll('#cnItems .cn-item').length===3",timeout=20000)
                # Generated names are still stored and searchable without a visible header.
                assert [i['fileName'] for i in page.evaluate('CaptureStore.listItems()')]==[one.name,two.name,document.name]
                expect(cards.locator('.cn-item-title, .cn-caption, .cn-item-type, .cn-empty-memo')).to_have_count(0)
                expect(cards.locator('.cn-menu-trigger:visible')).to_have_count(3)
                page.wait_for_function("document.querySelectorAll('#cnItems .cn-capture-image').length===2")
                assert cards.locator('.cn-item-foot').count()==0
                menu_actions=first.locator('.cn-item-menu [data-action]')
                assert not menu_actions.first.is_visible()
                assert cards.evaluate_all("""([first,second,pdf])=>{
                  const a=first.getBoundingClientRect(),b=second.getBoundingClientRect(),c=pdf.getBoundingClientRect();
                  const host=first.querySelector('.cn-media-host'),image=host.getBoundingClientRect();
                  const menu=first.querySelector('summary').getBoundingClientRect();
                  const imageGap=b.top-a.bottom, nextGap=c.top-b.bottom;
                  return image.top-a.top<=2&&menu.right<=a.right&&a.x===b.x&&a.width===b.width&&a.bottom-image.bottom<=2&&imageGap>=0&&imageGap<=10&&imageGap<nextGap;
                }""")
                pdf_card=cards.nth(2);pdf_card.scroll_into_view_if_needed()
                page.wait_for_function("document.querySelectorAll('#cnItems .cn-pdf-page').length===3",timeout=20000)
                click_menu(pdf_card, 'view');page.wait_for_selector('#cnViewer .cn-pdf-page')
                viewer=page.locator('#cnViewer')
                assert viewer.locator('.cn-pdf-page').count()==3
                zoom_in=viewer.get_by_role('button',name='확대',exact=True)
                zoom_out=viewer.get_by_role('button',name='축소',exact=True)
                fit=viewer.get_by_role('button',name='화면에 맞추기',exact=True)
                for button in (zoom_in,zoom_out,fit):
                    expect(button).to_be_visible()
                scroll=viewer.locator('.cn-viewer-scroll')
                assert scroll.evaluate('(e)=>{e.scrollTop=100;return e.scrollTop>0&&e.scrollWidth<=e.clientWidth;}')
                first_page=viewer.locator('.cn-pdf-page-box').first
                assert first_page.evaluate('(e)=>e.clientHeight>e.clientWidth')
                fit_width=first_page.bounding_box()['width']
                for button,direction in [(zoom_in,1),(zoom_out,-1)]:
                    button.click()
                    page.wait_for_function("""([width,direction])=>{
                      const pages=document.querySelectorAll('#cnViewer .cn-pdf-page-box');
                      return pages.length===3 && [...pages].every(p=>(p.getBoundingClientRect().width-width)*direction>1);
                    }""",arg=[fit_width,direction])
                    fit.click()
                    page.wait_for_function("""width=>{
                      const pages=document.querySelectorAll('#cnViewer .cn-pdf-page-box');
                      return pages.length===3 && [...pages].every(p=>Math.abs(p.getBoundingClientRect().width-width)<1);
                    }""",arg=fit_width)
                    assert scroll.evaluate('(e)=>e.scrollWidth<=e.clientWidth')
                    expect(fit).to_have_text('100%')
                if width==390:
                    pinch_and_pan_pdf(page,scroll,first_page,fit)
                viewer.get_by_role('button',name='오른쪽으로 회전').click()
                assert first_page.evaluate('(e)=>e.clientHeight<e.clientWidth')
                viewer.get_by_role('button',name='자료 보기 닫기').click()
                if width==390:
                    # Title and memo are independent. Clearing the last one collapses the header.
                    click_menu(first, 'edit-item')
                    expect(page.locator('#cnField-title')).to_have_value('')
                    page.locator('#cnField-caption').fill('설명만 보이기')
                    page.locator('#cnEditor button[type=submit]').click()
                    expect(first.locator('.cn-caption')).to_have_text('설명만 보이기')
                    expect(first.locator('.cn-item-title')).to_have_count(0)
                    click_menu(first, 'edit-item')
                    page.locator('#cnField-title').fill(one.name)
                    page.locator('#cnField-caption').fill('')
                    page.locator('#cnEditor button[type=submit]').click()
                    expect(first.locator('.cn-item-title')).to_have_text(one.name)
                    expect(first.locator('.cn-caption')).to_have_count(0)
                    first.locator('[data-action=edit-title]').click()
                    first.locator('.cn-title-field input').fill('')
                    first.locator('.cn-title-field input').press('Enter')
                    expect(first.locator('.cn-item-title, .cn-caption, .cn-title-form')).to_have_count(0)
                    expect(first.locator('.cn-menu-trigger')).to_be_visible()
                    page.locator('#cnSearch').fill(one.name)
                    expect(cards).to_have_count(1)
                    page.locator('#cnSearch').fill('')
                    expect(cards).to_have_count(3)
                click_menu(first, 'insert-note')
                page.locator('#cnField-text').fill('핵심 첫 줄');page.locator('#cnField-text').press('Enter');page.keyboard.insert_text('둘째 줄 with W and P')
                assert page.locator('#cnEditor').evaluate('(e)=>e.open')
                page.locator('#cnEditor button[type=submit]').click();page.wait_for_function("document.querySelectorAll('#cnItems .cn-item').length===4")
                note=cards.nth(1)
                assert note.locator('.cn-note-text').inner_text()=='핵심 첫 줄\n둘째 줄 with W and P'
                note.locator('[data-action=edit-memo]').click()
                note_memo=note.get_by_role('textbox',name='제목',exact=True)
                assert note_memo.input_value()=='핵심 첫 줄\n둘째 줄 with W and P' and page.locator('#cnEditor').is_hidden()
                note_memo.fill('저장하지 않을 초안');note_memo.press('Escape')
                assert note.locator('.cn-note-text').inner_text()=='핵심 첫 줄\n둘째 줄 with W and P'
                updated_note='핵심 첫 줄\n바로 수정한 둘째 줄'
                note.locator('[data-action=edit-memo]').click();note_memo.fill(updated_note)
                note_memo.press('Control+Enter');note_memo.wait_for(state='hidden')
                assert note.locator('.cn-note-text').inner_text()==updated_note
                click_menu(first, 'edit-item')
                expect(page.locator('#cnEditor').get_by_label('자료 제목',exact=True)).to_be_visible()
                expect(page.locator('#cnEditor').get_by_label('자료 메모',exact=True)).to_be_visible()
                page.locator('#cnField-title').fill('첫 캡처');page.locator('#cnField-caption').fill('자료 메모\n보존할 줄바꿈');page.locator('#cnEditor button[type=submit]').click()
                page.wait_for_function("document.querySelector('#cnItems .cn-item-title')?.textContent==='첫 캡처'")
                page.locator('[data-action=mode-list]').click();assert page.locator('#cnItems').get_attribute('data-mode')=='list'
                first.locator('[data-action=edit-title]').click()
                title=first.get_by_role('textbox',name='자료 제목')
                expect(first.locator('.cn-title-form > label')).to_be_visible()
                assert title.input_value()=='첫 캡처' and page.locator('#cnEditor').is_hidden()
                first.locator('.cn-title-field .clear-x').click()
                assert title.input_value()==''
                title.press('Escape')
                assert first.locator('.cn-item-title').inner_text()=='첫 캡처'
                first.locator('[data-action=edit-title]').click()
                title.fill('바로 수정한 제목');title.press('Enter')
                page.wait_for_function("document.querySelector('#cnItems .cn-item-title')?.textContent==='바로 수정한 제목'")
                assert first.locator('.cn-caption').inner_text()=='자료 메모\n보존할 줄바꿈'
                memo_button=first.locator('[data-action=edit-memo]')
                memo_form=first.locator('.cn-memo-form')
                memo=first.get_by_role('textbox',name='자료 메모',exact=True)
                memo_button.click()
                expect(memo_form.locator(':scope > label')).to_be_visible()
                assert memo.input_value()=='자료 메모\n보존할 줄바꿈' and page.locator('#cnEditor').is_hidden()
                memo.fill('저장하지 않을 자료 메모');memo_form.get_by_role('button',name='취소',exact=True).click()
                assert first.locator('.cn-caption').inner_text()=='자료 메모\n보존할 줄바꿈'
                memo_button.click();memo.fill('');memo_form.get_by_role('button',name='저장',exact=True).click()
                memo_form.wait_for(state='hidden')
                expect(memo_button).to_have_count(0)
                expect(first.locator('.cn-item-title')).to_have_text('바로 수정한 제목')
                click_menu(first, 'edit-item')
                expect(page.locator('#cnField-caption')).to_have_value('')
                updated_caption='바로 적은 메모\n\n보존할 줄바꿈'
                field=page.locator('#cnField-caption')
                field.fill('바로 적은 메모');field.press('Enter');field.press('Enter');page.keyboard.insert_text('보존할 줄바꿈')
                assert field.input_value()==updated_caption
                page.locator('#cnEditor button[type=submit]').click()
                expect(first.locator('.cn-caption')).to_be_visible()
                assert first.locator('.cn-caption').inner_text()==updated_caption
                page.locator('#cnItems .cn-item').first.locator('summary').click()
                menu=page.locator('#cnItems .cn-item').first.locator('.cn-menu-panel').bounding_box();assert menu['x']>=0 and menu['x']+menu['width']<=width
                page.locator('#cnItems .cn-item').first.locator('summary').click()
                page.locator('#cnSearch').fill('핵심');assert page.locator('#cnItems .cn-item').count()==1
                page.locator('#cnSearch').fill('');page.locator('[data-action=mode-feed]').click()
                assert page.evaluate('document.documentElement.scrollWidth<=innerWidth'),('horizontal overflow',width)
                page.locator('[data-action=new-note]').click();page.locator('#cnField-text').fill('저장 실패에도 유지할 초안\n둘째 줄')
                page.evaluate("()=>{window.originalCaptureAdd=IDBObjectStore.prototype.add;IDBObjectStore.prototype.add=function(...args){if(this.name==='items')throw new DOMException('quota','QuotaExceededError');return window.originalCaptureAdd.apply(this,args);};}")
                page.locator('#cnEditor button[type=submit]').click();page.wait_for_selector('#cnEditor .cn-dialog-error:not(:empty)')
                assert page.locator('#cnField-text').input_value()=='저장 실패에도 유지할 초안\n둘째 줄'
                page.evaluate('()=>{IDBObjectStore.prototype.add=window.originalCaptureAdd;}');page.locator('#cnEditor').get_by_role('button',name='취소',exact=True).click()
                if width==390:
                    replaced_id=replace_capture_photo(page,first,replacement,replacement_width)
                    before=page.evaluate('CaptureStore.ready()')
                    with page.expect_download() as downloaded:page.locator('[data-action=export]').click()
                    backup=downloaded.value.path();assert json.loads(Path(backup).read_text())['format']=='workbook-captures'
                    page.locator('#cnRestoreInput').set_input_files(backup);page.locator('#cnEditor button[type=submit]').click()
                    page.wait_for_function('(n)=>CaptureStore.ready().then(s=>s.items.length===n)',arg=len(before['items'])*2)
                    snapshot=page.evaluate('CaptureStore.ready()');assert len(snapshot['groups'])==len(before['groups'])*2
                    for item in before['items']:assert item in snapshot['items']
                    expect(page.locator('#cnStatus')).to_contain_text('백업의 자료를 추가했어요')
                    original_group=before['items'][0]['groupId']
                    page.locator(f'#cnGroupChips [data-id="{original_group}"]').click()
                    expect(first).to_have_attribute('data-item-id',replaced_id)
                    bad=fixtures/'invalid.json';bad.write_text('{bad-json')
                    page.locator('#cnRestoreInput').set_input_files(str(bad));page.locator('#cnEditor button[type=submit]').click();page.wait_for_selector('#cnEditor .cn-dialog-error:not(:empty)')
                    assert page.evaluate('CaptureStore.ready()')==snapshot
                    page.locator('#cnEditor').get_by_role('button',name='취소',exact=True).click()
                    page.evaluate('()=>navigator.serviceWorker.ready');page.wait_for_function('!!navigator.serviceWorker.controller')
                    assert page.evaluate("async()=>!!(await caches.match('vendor/pdfjs/pdf.worker.min.mjs'))")
                    context.set_offline(True);page.reload(wait_until='domcontentloaded')
                    page.wait_for_selector('#cnItems .cn-item');assert page.locator('#cnItems .cn-item').count()==4
                    assert first.get_attribute('data-item-id')==replaced_id
                    expect(first.locator('.cn-capture-image')).to_have_js_property('naturalWidth',replacement_width)
                    pdf_card=page.locator('#cnItems .cn-item[data-kind=pdf]');pdf_card.scroll_into_view_if_needed()
                    page.wait_for_function("document.querySelectorAll('#cnItems .cn-pdf-page').length===3",timeout=20000)
                    page.wait_for_selector('#cnItems canvas[data-rendered=true]',timeout=20000)
                    context.set_offline(False)
                else:
                    page.reload(wait_until='domcontentloaded');page.wait_for_selector('#cnItems .cn-item');assert page.locator('#cnItems .cn-item').count()==4
                assert page.locator('#cnItems .cn-note-text').inner_text()==updated_note
                assert page.locator('#cnItems .cn-item-title').first.inner_text()=='바로 수정한 제목'
                assert first.locator('.cn-caption').inner_text()==updated_caption
                assert page.evaluate('JSON.stringify(words)')==words_before
                assert page.evaluate("localStorage.getItem('decks')")==disk_before
                page.locator('#tabList').click();assert page.locator('#listStudyView').is_visible()
                page.locator('#tabStudy').click();assert page.locator('#studyView').is_visible()
                assert not errors,errors
                reports.append({'width':width,'multiFilePDFNotesAndViewerZoom':True,'reload':True,'wordDataUnchanged':True,'offlineBackup':width==390,'photoReplacement':width==390,'errors':errors})
                context.close()
            reports.append(dialog_regressions(browser,base,one))
            reports.append(navigation_regression(browser,base,one,document))
            browser.close()
        print(json.dumps(reports,ensure_ascii=False))
    finally:server.shutdown();server.server_close()

if __name__=='__main__':run()
