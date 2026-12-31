"""Move a formatted grid through other tables, across text, and in a form draft."""
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread

from playwright.sync_api import expect, sync_playwright


class Quiet(SimpleHTTPRequestHandler):
    def log_message(self, *_args):
        pass


def run(page):
    page.set_default_timeout(8000)
    page.locator('#tabCapture').tap()
    page.wait_for_selector('#cnGroupChips button')
    first, second = 'A B\t\nC\tD', 'X\tY'
    source = f'첫 줄🌱\n{first}\n가운데문장\n{second}\n마지막'
    page.evaluate("""async ([text,a,b])=>{
        const group=(await CaptureStore.listGroups())[0];
        const start=text.indexOf(a),other=text.indexOf(b);
        const table={start,end:start+a.length,widths:[115,0],heights:[75,0],
          merges:[{row:0,col:0,rows:1,cols:2,parts:[1,1]}]};
        const sentenceTables=[table,{start:other,end:other+b.length,align:'right'}];
        const sentenceRuns=[{start,end:start+3,size:55,bold:true}];
        await CaptureStore.addSentence(group.id,{text,sentenceTables,sentenceRuns});
        await CaptureNotebook.open();
    }""", [source, first, second])
    sentence = page.locator('.cn-sentence-text')
    grips = sentence.locator('.cn-table-grip')
    dialog = page.locator('#cnTableEditor')

    def submit():
        dialog.locator('button[type=submit]').tap()
        expect(dialog).to_be_hidden()

    def check(text):
        assert sentence.text_content() == text, sentence.text_content()
        page.wait_for_function("async t=>(await CaptureStore.listItems()).some(i=>i.text===t)", arg=text)
        assert page.evaluate("""async ([a,b])=>{
          const item=(await CaptureStore.listItems()).find(i=>i.sentence);
          const {text,sentenceTables:tables,sentenceRuns:[run]}=item;
          const [one,two]=text.indexOf(a)<text.indexOf(b)?tables:[...tables].reverse();
          return text.slice(one.start,one.end)===a && text.slice(two.start,two.end)===b &&
            two.align==='right' && one.merges[0].cols===2 && one.widths[0]===115 &&
            one.heights[0]===75 && run.size===55 && run.bold && text.slice(run.start,run.end)==='A B';
        }""", [first, second])

    # Tapping the handle opens position controls without focusing a cell.
    grips.first.tap()
    expect(dialog.locator('.cn-move-panel')).to_be_visible()
    dialog.locator('[data-move=last]').tap()
    submit()
    end = f'첫 줄🌱\n가운데문장\n{second}\n마지막\n{first}'
    check(end)
    sentence.press('Control+z')
    check(source)
    sentence.press('Control+y')
    check(end)
    page.evaluate('getSelection().removeAllRanges()')

    # A character-level drop splits the line, never the neighbouring grid.
    grips.last.tap()
    line = dialog.locator('.cn-move-line', has_text='가운데문장')
    line.scroll_into_view_if_needed()
    x, y = line.evaluate("""e=>{
        const range=new Range();
        range.setStart(e.firstChild,3);range.collapse(true);
        const rect=range.getBoundingClientRect();
        return [rect.left+1,rect.top+rect.height/2];
    }""")
    page.touchscreen.tap(x, y)
    expect(dialog.locator('.cn-move-location + .cn-move-line')).to_have_text('문장')
    submit()
    check(f'첫 줄🌱\n가운데\n{first}\n문장\n{second}\n마지막')

    # Repeated shortcuts must keep focus on the same table after a re-render.
    grips.first.focus()
    page.keyboard.press('Alt+ArrowDown')
    expect(grips.first).to_be_focused()
    page.keyboard.press('Alt+ArrowDown')
    expect(grips.last).to_be_focused()
    check(f'첫 줄🌱\n가운데\n문장\n{second}\n{first}\n마지막')

    # Drag the grip to the top of the note with real touch pointer events.
    sentence.evaluate("e=>e.scrollIntoView({block:'center',behavior:'instant'})")
    box, handle = sentence.bounding_box(), grips.last.bounding_box()
    cdp = page.context.new_cdp_session(page)
    x, y = handle['x']+handle['width']/2, handle['y']+handle['height']/2
    for event, position in [('touchStart', y), ('touchMove', y-25), ('touchMove', box['y']-3)]:
        cdp.send('Input.dispatchTouchEvent', {'type': event, 'touchPoints': [{'x': x, 'y': position, 'id': 1}]})
    expect(page.locator('.cn-drop-point')).to_be_visible()
    cdp.send('Input.dispatchTouchEvent', {'type': 'touchEnd', 'touchPoints': []})
    cdp.detach()
    expect(dialog).to_be_hidden()
    moved = f'{first}\n첫 줄🌱\n가운데\n문장\n{second}\n마지막'
    check(moved)
    page.reload(wait_until='domcontentloaded')
    page.locator('#tabCapture').tap()
    expect(grips).to_have_count(2)
    check(moved)

    # A preview is a draft. Applying the position there must be undoable
    # without changing the stored note until the outer form is saved.
    page.evaluate(r"""async()=>{
        const group=(await CaptureStore.listGroups())[0];
        await CaptureStore.addNote(group.id,'앞\nX\tY\n뒤',null,{memoTables:[{start:2,end:5}]});
        await CaptureNotebook.open();
    }""")
    note = page.locator('.cn-note-text')
    note.press('Enter')
    inline = page.locator('.cn-memo-form')
    field = inline.locator('textarea.cn-inline-input')
    # A preview is already inside an edit session. One tap still edits a cell.
    inline.locator('.cn-memo-preview td').first.tap()
    expect(dialog.locator('textarea.cn-cell').first).to_have_value('X')
    page.keyboard.press('Escape')
    expect(dialog).to_be_hidden()
    inline.locator('.cn-memo-preview .cn-table-grip').press('Enter')
    dialog.locator('[data-move=first]').tap()
    submit()
    expect(field).to_have_value('X\tY\n앞\n뒤')
    field.press('Control+z')
    expect(field).to_have_value('앞\nX\tY\n뒤')
    field.press('Control+y')
    field.press('Control+Enter')
    expect(note.locator('.cn-table-wrap')).to_have_attribute('data-start', '0')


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
    print('Capture table movement, formatting, history and draft controls passed.')
