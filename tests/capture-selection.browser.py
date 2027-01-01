"""Selected text supports inline, modal, touch and keyboard formatting."""
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from io import BytesIO
from PIL import Image
from threading import Thread

from playwright.sync_api import expect, sync_playwright


ROOT = Path(__file__).resolve().parents[1]
TEXT = '첫 줄🌿\nremember the phrase.'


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


def check_toolbar(page):
    bar = page.locator('.cn-format-bar')
    expect(bar).to_be_visible()
    # Measure the actual text range, including size changes and line breaks.
    metrics = bar.evaluate('''async bar => {
        await new Promise(requestAnimationFrame);
        const range=getSelection().getRangeAt(0);
        const text=range.getBoundingClientRect(), box=bar.getBoundingClientRect();
        const body=range.startContainer.parentElement.closest('.cn-sentence-body');
        const save=body?.querySelector('.cn-primary');
        return {gap:box.top-text.bottom, left:box.left, right:innerWidth-box.right,
                room:save ? save.getBoundingClientRect().top-box.bottom : null,
                reachable:!save || document.elementFromPoint(
                    save.getBoundingClientRect().left+save.offsetWidth/2,
                    save.getBoundingClientRect().top+save.offsetHeight/2)===save};
    }''')
    assert 8 <= metrics['gap'] <= 12, metrics
    assert min(metrics['left'], metrics['right']) >= 4, metrics
    if metrics['room'] is not None:
        assert metrics['room'] >= 10 and metrics['reachable'], metrics


def select_text(memo, start, end):
    memo.evaluate("""(element, [start,end])=>{
        element.focus();
        const walker=document.createTreeWalker(element,NodeFilter.SHOW_TEXT);
        let at=0,found=false;
        const range=document.createRange();
        for(let text=walker.nextNode();text;text=walker.nextNode()){
            if(!found && start<=at+text.length){range.setStart(text,start-at);found=true;}
            if(end<=at+text.length){
                range.setEnd(text,end-at);
                const sel=getSelection();sel.removeAllRanges();sel.addRange(range);
                return;
            }
            at+=text.length;
        }
    }""",[start,end])


def hold_word(page, memo, start, end):
    x, y = memo.evaluate("""(el,[start,end])=>{
        const r=document.createRange();
        r.setStart(el.firstChild,start);r.setEnd(el.firstChild,end);
        const rect=r.getBoundingClientRect();
        return [rect.x+rect.width/2, rect.y+rect.height/2];
    }""", [start,end])
    session = page.context.new_cdp_session(page)
    try:
        session.send('Input.dispatchTouchEvent', {'type':'touchStart','touchPoints':[{'x':x,'y':y,'id':1}]})
        page.wait_for_timeout(680)
        session.send('Input.dispatchTouchEvent', {'type':'touchEnd','touchPoints':[]})
    finally:
        session.detach()


def check_photo_fields(page, url):
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.route('https://**/*', lambda route: route.abort())
    page.goto(url, wait_until='domcontentloaded')
    page.locator('#tabCapture').tap()
    page.wait_for_selector('#cnGroupChips button')
    page.set_default_timeout(9000)
    buffer = BytesIO()
    Image.new('RGB', (320, 160), '#fafafa').save(buffer, 'PNG')
    with page.expect_file_chooser() as chooser:
        page.locator('[data-action=upload-bottom]').tap()
    chooser.value.set_files({'name':'photo.png','mimeType':'image/png','buffer':buffer.getvalue()})
    card = page.locator('#cnItems .cn-item')
    expect(card.locator('.cn-capture-image')).to_be_visible()
    dots = card.locator('.cn-menu-trigger')
    # The dots should be faint over a photo, with no pill hiding the image.
    assert 0 < float(dots.evaluate("e=>getComputedStyle(e).opacity")) <= .2
    assert dots.evaluate('''e => {
        const bg = getComputedStyle(e, '::before');
        return (bg.content === 'none' || bg.backgroundColor === 'rgba(0, 0, 0, 0)')
          && e.offsetWidth >= 36 && e.offsetHeight >= 36;
    }''')
    dots.tap()
    expect(dots).to_have_css('opacity', '1')
    expect(card.locator('.cn-menu-panel')).to_have_css('opacity', '1')
    dots.tap()
    expect(dots).to_have_css('opacity', '0.18')
    menu(card)
    editor = page.locator('#cnEditor')
    name = editor.locator('#cnField-title')
    text = editor.locator('#cnField-caption')
    name.fill('  단어 photo 정리  ')
    name.evaluate('e=>e.setSelectionRange(5,10)')
    name.press('Control+b')
    name.press('Control+]')
    expect(editor.locator('.cn-title-size')).to_have_value('105')
    expect(editor.locator('.cn-title-preview .cn-memo-run')).to_have_text('photo')
    text.fill('첫 줄\n사진 설명')
    text.evaluate('e=>e.setSelectionRange(4,6)')
    text.press('Control+[')
    text.press('Control+b')
    expect(editor.locator('.cn-memo-size')).to_have_value('95')
    expect(editor.locator('.cn-memo-preview .cn-memo-run')).to_have_text('사진')
    expect(editor.locator('.cn-title-preview')).to_be_hidden()
    assert editor.evaluate("el=>el.scrollWidth<=el.clientWidth+1")
    submit(page)
    title = card.locator('.cn-title-button')
    caption = card.locator('.cn-caption')
    title_run = title.locator('.cn-memo-run')
    caption_run = caption.locator('.cn-memo-run')
    expect(title_run).to_have_text('photo')
    expect(caption_run).to_have_text('사진')
    assert font(title_run)[0] > font(title)[0] and font(title_run)[1] > font(title)[1]
    assert font(caption_run)[0] < font(caption)[0] and font(caption_run)[1] > font(caption)[1]
    bar = page.locator('.cn-format-bar')
    select_text(title,3,8)
    check_toolbar(page)
    page.keyboard.press('Control+]')
    bar.locator('.cn-format-larger').tap()
    expect(bar.locator('output')).to_have_text('115%')
    select_text(caption,4,6)
    # The same toolbar stays visible while selectionchange moves it from
    # the 115% title to the 95% caption. Wait for that event before measuring.
    expect(bar.locator('output')).to_have_text('95%')
    check_toolbar(page)
    page.keyboard.press('Control+b')
    page.keyboard.press('Control+[')
    expect(bar.locator('output')).to_have_text('90%')
    assert font(caption_run)[1] == font(caption)[1]
    page.wait_for_function("""async () => {
        const [item]=await CaptureStore.listItems();
        return item.titleStyle?.memoRuns[0].size===115 && item.memoRuns[0].size===90 && !item.memoRuns[0].bold;
    }""")
    expect(bar).to_be_hidden()
    assert page.evaluate('getSelection().isCollapsed')
    inline = card.locator('.cn-title-form')
    title.tap()
    expect(inline).to_have_count(0)
    title.tap()
    field = inline.locator('input[type=text]')
    field.evaluate('e=>e.setSelectionRange(3,8)')
    field.press('Control+[')
    expect(inline.locator('.cn-title-size')).to_have_value('110')
    field.press('Home')
    page.keyboard.insert_text('새 ')
    field.press('Enter')
    expect(title).to_have_text('새 단어 photo 정리')
    expect(title_run).to_have_text('photo')
    expect(caption_run).to_have_text('사진')
    page.reload(wait_until='domcontentloaded')
    page.locator('#tabCapture').tap()
    expect(title_run).to_have_text('photo')
    expect(caption_run).to_have_text('사진')
    assert page.evaluate("""async () => {
        const s=CaptureStore, raw=await s.exportArchiveData();
        const [item]=s.prepareArchiveRestore(raw).items;
        const r=item.titleStyle.memoRuns[0];
        if(r.start!==5||r.end!==10||r.size!==110||!r.bold||item.memoRuns[0].size!==90)return false;
        const snapshot=structuredClone(item);
        await s.updateItem(item.id,{title:item.title,titleStyle:{memoSize:140}});
        try{
            await s.updateItem(item.id,{title:item.title,titleStyle:{}},
                {expected:{title:snapshot.title,titleStyle:snapshot.titleStyle}});
            return false;
        }catch{}
        raw.items[0].titleStyle.memoRuns[0].end=999;
        try{s.prepareArchiveRestore(raw);return false;}catch{return true;}
    }""")
    assert not errors, errors


def run(page, url):
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.route('https://**/*', lambda route: route.abort())
    page.goto(url, wait_until='domcontentloaded')
    page.locator('#tabCapture').tap()
    page.wait_for_selector('#cnGroupChips button')
    page.set_default_timeout(6500)
    page.locator('[data-action=new-note]').tap()
    page.locator('#cnField-text').fill(TEXT)
    submit(page)
    card = page.locator('#cnItems .cn-item').first
    memo = card.locator('.cn-note-text')
    run = memo.locator('.cn-memo-run')
    bar = page.locator('.cn-format-bar')
    expect(memo).to_have_text(TEXT)
    expect(card.locator('.cn-menu-trigger')).to_have_css('opacity', '0.18')
    base, plain = font(memo)
    if page.context.browser.browser_type.name == 'chromium':
        hold_word(page, memo, 6, 14)
        expect(bar).to_be_visible()
        expect(card.locator('.cn-memo-form')).to_have_count(0)
        assert page.evaluate('getSelection().toString().trim()') == 'remember'
    else:
        select_text(memo, 6, 14)
    expect(bar).to_be_visible()
    assert page.evaluate('getSelection().toString()') == 'remember'
    page.keyboard.press('Control+b')
    expect(run).to_have_text('remember')
    assert font(run)[1] > plain
    for n in range(4):
        page.keyboard.press('Control+]')
    page.keyboard.press('Control+[')
    expect(bar.locator('output')).to_have_text('115%')
    assert 1.14 < font(run)[0] / base < 1.16 and font(memo) == [base,plain]
    assert page.evaluate('getSelection().toString()') == 'remember'
    bar.locator('.cn-format-larger').tap()
    expect(bar.locator('output')).to_have_text('120%')
    bar.locator('.cn-format-bold').tap()
    assert font(run)[1] == plain
    bar.locator('.cn-format-bold').tap()
    assert font(run)[1] > plain
    page.wait_for_function("""async () => {
        const r=(await CaptureStore.listItems())[0].memoRuns;
        return r?.length===1 && r[0].size===120 && r[0].bold;
    }""")
    assert page.locator('.cn-memo-form').count()==0
    # No manual deselection is necessary after a burst of direct formatting.
    expect(bar).to_be_hidden()
    assert page.evaluate('getSelection().isCollapsed')
    memo.dblclick()
    form=card.locator('.cn-memo-form')
    field=form.locator('textarea')
    field.focus()
    field.press('Control+Home')
    page.keyboard.insert_text('추가 ')
    expect(form.locator('.cn-memo-run')).to_have_text('remember')
    field.evaluate("e=>e.setSelectionRange(9,12)")
    field.press('Control+b')
    field.press('Control+[')
    expect(form.locator('.cn-memo-run')).to_have_text(['rem','ember'])
    field.press('Control+Enter')
    expect(form).to_be_hidden()
    expect(run).to_have_text(['rem','ember'])
    assert font(run.first)[1]==plain and font(run.last)[1]>plain
    menu(card)
    editor=page.locator('#cnEditor')
    field=editor.locator('#cnField-text')
    field.focus()
    field.evaluate("e=>e.setSelectionRange(9,17)")
    editor.locator('.cn-memo-size').fill('135')
    editor.locator('.cn-memo-bold').tap()
    expect(editor.locator('.cn-memo-run')).to_have_text('remember')
    submit(page)
    expect(run).to_have_text('remember')
    assert 1.34 < font(run)[0]/base < 1.36 and font(run)[1]>plain
    page.reload(wait_until='domcontentloaded')
    page.locator('#tabCapture').tap()
    expect(run).to_have_text('remember')
    assert memo.text_content()=='추가 '+TEXT
    stored=page.evaluate('CaptureStore.listItems()')[0]
    assert stored['memoRuns']==[dict(start=9,end=17,size=135,bold=True)]
    # The attached memo shares no styling with the sentence body.
    page.locator('[data-action=sentence-bottom]').tap()
    page.locator('#cnField-text').fill('Independent sentence.')
    submit(page)
    sentence=page.locator('#cnItems .cn-item').last
    menu(sentence)
    field=editor.locator('#cnField-caption')
    field.fill('한글 메모와 나머지')
    field.evaluate('e=>e.setSelectionRange(0,2)')
    field.press('Control+b')
    submit(page)
    caption=sentence.locator('.cn-caption')
    expect(caption.locator('.cn-memo-run')).to_have_text('한글')
    select_text(caption,3,5)
    page.keyboard.press('Control+]')
    expect(caption.locator('.cn-memo-run')).to_have_text(['한글','메모'])
    page.wait_for_function("async()=> (await CaptureStore.listItems())[1].memoRuns?.length===2")
    assert page.evaluate("""async ()=>{
        const store=CaptureStore, raw=await store.exportArchiveData();
        const restored=store.prepareArchiveRestore(raw);
        if(restored.items[0].memoRuns[0].start!==9 || restored.items[1].memoRuns.length!==2)return false;
        raw.items[0].memoRuns[0].end=1000;
        try{store.prepareArchiveRestore(raw);return false;}catch{return true;}
    }""")
    # Apply styles to the actual sentence separately from the caption.
    body = sentence.locator('.cn-sentence-text')
    body.evaluate("el => el.scrollIntoView({block:'center',behavior:'instant'})")
    body.press('F2')
    select_text(body, 0, 11)
    check_toolbar(page)
    page.keyboard.press('Control+b')
    page.keyboard.press('Control+]')
    page.keyboard.press('Control+]')
    page.keyboard.press('Control+[')
    expect(bar.locator('output')).to_have_text('45%')
    expect(body.locator('.cn-memo-run')).to_have_text('Independent')
    assert font(body.locator('.cn-memo-run'))[1] > font(body)[1]
    assert page.evaluate('getSelection().toString()') == 'Independent'
    bar.locator('.cn-format-larger').tap()
    expect(bar.locator('output')).to_have_text('50%')
    page.wait_for_function("""async () => {
        const item=(await CaptureStore.listItems())[1];
        return item.sentenceRuns?.[0]?.size===50 && item.sentenceRuns[0].bold && item.memoRuns.length===2;
    }""")
    check_toolbar(page)
    # Explicit Save also finishes a selection that has already been autosaved.
    sentence.get_by_role('button',name='저장',exact=True).tap()
    expect(bar).to_be_hidden(timeout=900)
    assert page.evaluate('getSelection().isCollapsed')
    body.press('F2')
    body.press('Control+Home')
    page.keyboard.insert_text('학습 ')
    body.press('Control+End')
    body.press('Enter')
    body.press('Enter')
    page.keyboard.insert_text('둘째 문단')
    select_text(body,3,14)
    check_toolbar(page)
    page.keyboard.press('Control+]')
    page.keyboard.press('Control+[')
    expect(bar).to_be_visible()
    body.press('Control+Enter')
    expect(bar).to_be_hidden(timeout=900)
    assert page.evaluate('getSelection().isCollapsed')
    page.wait_for_function("""async () => {
        const item=(await CaptureStore.listItems())[1];
        return item.text==='학습 Independent sentence.\\n\\n둘째 문단' && item.sentenceRuns[0].start===3;
    }""", timeout=5000)
    menu(sentence, 'edit-sentence')
    field = editor.locator('#cnField-text')
    field.focus()
    field.evaluate('e=>e.setSelectionRange(3,14)')
    field.press('Control+b')
    field.press('Control+]')
    expect(editor.locator('#cnSentencePreview .cn-memo-run')).to_have_text('Independent')
    expect(editor.locator('#cnSentenceSize')).to_have_value('55')
    submit(page)
    expect(body.locator('.cn-memo-run')).to_have_text('Independent')
    expect(caption.locator('.cn-memo-run')).to_have_text(['한글','메모'])
    # Change the selection while the previous range's close timer is running.
    # Verify both writes before adding the next card and testing a cold reload.
    body.scroll_into_view_if_needed()
    bold = bar.locator('.cn-format-bold')
    select_text(body,3,6)
    expect(bold).to_have_attribute('aria-pressed','false')
    bold.tap()
    expect(bold).to_have_attribute('aria-pressed','true')
    select_text(body,7,14)
    page.wait_for_function('''async () => {
        const runs = (await CaptureStore.listItems())[1].sentenceRuns;
        return runs.length===2 && runs[0].bold && !runs[1].bold;
    }''')
    page.wait_for_timeout(1450)
    expect(bar).to_be_visible()
    assert page.evaluate('getSelection().toString()')=='pendent'
    select_text(body,3,6)
    expect(bold).to_have_attribute('aria-pressed','true')
    bold.tap()
    expect(body.locator('.cn-memo-run')).to_have_text('Independent')
    expect(bar).to_be_hidden()
    assert page.evaluate('getSelection().isCollapsed')
    expect(body).not_to_be_focused()
    stored = page.evaluate('CaptureStore.listItems()')[1]
    assert stored['sentenceRuns'] == [dict(start=3,end=14,size=55,bold=False)]
    page.locator('[data-action=sentence-bottom]').tap()
    field.fill('직접 입력한 문장')
    field.evaluate('e=>e.setSelectionRange(3,6)')
    field.press('Control+b')
    field.press('Control+]')
    expect(editor.locator('#cnSentencePreview .cn-memo-run')).to_have_text('입력한')
    submit(page)
    page.reload(wait_until='domcontentloaded')
    page.locator('#tabCapture').tap()
    expect(page.locator('.cn-sentence-text .cn-memo-run')).to_have_text(['Independent','입력한'])
    restored = page.evaluate('''async () => {
        const archive = await CaptureStore.exportArchiveData();
        return CaptureStore.prepareArchiveRestore(archive).items;
    }''')
    _, first, second = restored
    assert len(first['memoRuns']) == 2 and first['sentenceSize'] == 40
    assert first['sentenceRuns'] == [dict(start=3,end=14,size=55,bold=False)]
    assert second['sentenceRuns'] == [dict(start=3,end=6,size=45,bold=True)]
    assert not errors,errors


if __name__ == '__main__':
    with ThreadingHTTPServer(('127.0.0.1', 0), partial(Quiet, directory=str(ROOT))) as server:
        Thread(target=server.serve_forever, daemon=True).start()
        try:
            with sync_playwright() as p:
                browser = p.chromium.launch(executable_path='/usr/bin/chromium', args=['--no-sandbox'])
                with browser.new_context(viewport={'width': 320, 'height': 740}, has_touch=True,
                                         is_mobile=True, service_workers='block') as context:
                    run(context.new_page(), f'http://127.0.0.1:{server.server_port}/')
                with browser.new_context(viewport={'width':320, 'height':740}, has_touch=True,
                                         is_mobile=True, service_workers='block') as context:
                    check_photo_fields(context.new_page(), f'http://127.0.0.1:{server.server_port}/')
                browser.close()
        finally:
            server.shutdown()
    print('Selected text formatting, shortcuts, edits and persistence passed.')
