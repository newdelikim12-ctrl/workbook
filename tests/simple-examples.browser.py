"""A tap prefers a contextual example and keeps old examples available offline."""
import re
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright


ROOT = Path(__file__).resolve().parents[1]
EXAMPLES = '/vendor/examples/short-en.txt'


class Quiet(SimpleHTTPRequestHandler):
    def log_message(self, *_args):
        pass


def assert_example(text, word, min_words=8):
    assert re.search(rf'\b{word}\b', text, re.I), text
    assert min_words <= len(text.split()) <= 15 and text.endswith(('.', '?', '!')), text
    with (ROOT / EXAMPLES.lstrip('/')).open(encoding='utf-8') as source:
        for line in source:
            if line.endswith(f'\t{text}\n'):
                sentence_id, author, _ = line.split('\t')
                return sentence_id, author
    raise AssertionError(f'Not a bundled example: {text}')


def assert_credit(row, source):
    sentence_id, author = source
    links = row.locator('.example-credit a')
    expect(links.first).to_have_text(f'Tatoeba · {author}')
    expect(links.first).to_have_attribute('href', f'https://tatoeba.org/en/sentences/show/{sentence_id}')
    expect(links.last).to_have_text('CC BY 2.0 FR')
    expect(links.last).to_have_attribute('href', 'https://creativecommons.org/licenses/by/2.0/fr/')


def assert_card_fits(page, sentence):
    example = page.locator('#cardExample .card-ex').last
    expect(example).to_be_visible()
    expect(example).to_contain_text(sentence)
    fits = example.evaluate(r"""async example => {
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const frame = example.closest('#cardContent').getBoundingClientRect();
        const box = example.getBoundingClientRect();
        // pre-wrap can hang whitespace beyond the line. Measure each visible word.
        const text = document.createRange(), node = example.firstChild;
        const lines = [];
        for (const match of node.textContent.matchAll(/\S+/g)) {
            text.setStart(node, match.index);
            text.setEnd(node, match.index + match[0].length);
            lines.push(...text.getClientRects());
        }
        return box.top >= frame.top - 1 && box.bottom <= frame.bottom + 1 &&
            lines.length > 0 && lines.every(line =>
                line.left >= frame.left - 1 && line.right <= frame.right + 1);
    }""")
    assert fits, (page.viewport_size, sentence)


def run(context, base):
    requests, external, errors = [], [], []

    def respond(route):
        req = route.request
        if not req.url.startswith(base):
            if req.resource_type in ('fetch', 'xhr'):
                external.append(req.url)
            return route.abort()
        url = urlsplit(req.url)
        if url.path == EXAMPLES:
            requests.append(url)
            # Simulate an unavailable collection on the very first lookup.
            if len(requests) == 1:
                return route.fulfill(status=503)
        return route.continue_()

    context.route('**/*', respond)
    context.add_init_script("""(() => {
        if (localStorage.getItem('decks')) return;
        localStorage.setItem('soundOn','0');
        localStorage.setItem('activeDeckId','a');
        localStorage.setItem('decks', JSON.stringify([{id:'a',name:'단어장',words:[
          {eng:'piano',kor:'피아노',example:'My own example.'},
          {eng:'bicycle',kor:'자전거'},
          {eng:'zzzunknownwordzzz',kor:'없는',example:'Keep this.'}
        ]}]));
    })()""")
    page = context.new_page()
    page.on('pageerror', lambda err: errors.append(str(err)))
    page.goto(base)
    add = page.locator('#cardExampleAddBtn')
    expect(add).to_be_disabled()
    page.evaluate('showWord(words[0],0,true,true)')
    for width in (390, 320, 361, 320):
        page.set_viewport_size({'width': width, 'height': 844})
        # Check immediately, including the first frames after a narrow resize.
        frames = page.locator('.card-toolbar').evaluate("""async bar => {
          const frames=[];
          for(let i=0;i<4;i++){
            const box=bar.getBoundingClientRect();
            const rects=[...bar.querySelectorAll('button')].map(b=>b.getBoundingClientRect()).sort((a,b)=>a.x-b.x);
            frames.push(rects.map((r,j)=>Math.min(r.left-(j?rects[j-1].right:box.left),box.right-r.right,
                r.top-box.top,box.bottom-r.bottom)));
            await new Promise(requestAnimationFrame);
          }
          return frames;
        }""")
        assert all(len(frame) == 4 and min(frame) >= -0.5 for frame in frames), (width, frames)
        expect(page.locator('#cardNaverBtn')).to_be_visible()
        expect(add).to_be_visible()
    page.evaluate('cardReveal(true);cardReveal(false)')
    assert not requests
    before = page.evaluate('JSON.stringify(decks)')
    add.tap()
    expect(add).to_be_enabled()
    assert len(requests) == 1 and page.evaluate('JSON.stringify(decks)') == before

    # Retry without reloading. Use the real data served from this checkout.
    add.tap()
    page.wait_for_function('exList(words[0]).length===2')
    examples = page.evaluate('exList(words[0])')
    assert examples[0] == 'My own example.'
    source = assert_example(examples[1], 'piano')
    expect(page.locator('#cardExample')).to_be_hidden()
    assert not page.locator('#card').evaluate("card=>card.classList.contains('revealed')")
    page.set_viewport_size({'width': 320, 'height': 640})
    # A tap must not turn the next study shortcut into another button click.
    page.keyboard.press('Enter')
    assert_card_fits(page, examples[1])
    assert page.evaluate('exList(words[0])') == examples
    direction = page.locator('#cardDirBtn')
    direction.tap()
    assert page.evaluate("cardDir === 'k2e'")
    page.keyboard.press('Space')
    assert page.evaluate("cardDir === 'k2e' && currentIndex !== 0 && !words[0].mastered")
    page.keyboard.press('ArrowLeft')
    assert page.evaluate('currentIndex === 0')
    # Explicit keyboard focus still activates the control.
    page.locator('#cardNaverBtn').focus()
    page.keyboard.press('Tab')
    expect(direction).to_be_focused()
    page.keyboard.press('Enter')
    assert page.evaluate("cardDir === 'e2k' && currentIndex === 0")
    page.reload()
    assert page.evaluate('exList(words[0])') == examples
    page.evaluate('showWord(words[0],0,true,true);openWordEditor()')
    rows = page.locator('#wordEditExRows .example-edit-row')
    expect(rows.first.locator('.example-credit')).to_be_hidden()
    assert_credit(rows.last, source)
    assert rows.last.locator('textarea').evaluate("""field =>
        field.scrollHeight <= field.clientHeight + 1 && field.scrollWidth <= field.clientWidth + 1
    """)
    page.evaluate('closeWordEditor(false)')

    page.evaluate('showWord(words[1],1,true,true);cardReveal(true)')
    # A failed write restores both the model and the visible examples.
    before = page.evaluate('JSON.stringify(decks)')
    page.evaluate('() => {window.saveNormally=saveOnly; saveOnly=()=>false}')
    add.tap()
    expect(add).to_be_enabled()
    assert page.evaluate('JSON.stringify(decks)') == before
    expect(page.locator('#cardExample')).to_be_hidden()
    page.evaluate('() => {saveOnly=window.saveNormally}')
    add.press('Enter')
    expect(page.locator('#cardExample')).to_be_visible()
    sentence, = page.evaluate('exList(words[1])')
    assert_example(sentence, 'bicycle')
    assert_card_fits(page, sentence)
    saved = page.evaluate('JSON.stringify(decks)')

    # Exhaust the candidates to check normalized duplicate detection.
    page.evaluate("""sentence => {
        window.lookup = getExamples;
        getExamples = async () => [{en:sentence.toUpperCase()}];
    }""", sentence)
    add.tap()
    page.locator('#exampleLookupCancel').tap()
    expect(add).to_be_enabled()
    assert page.evaluate('JSON.stringify(decks)') == saved

    page.evaluate('getExamples=window.lookup;showWord(words[2],2,true,true)')
    add.tap()
    page.locator('#exampleLookupCancel').tap()
    expect(add).to_be_enabled()
    # No per-word requests and no fallbacks to an external dictionary.
    assert not external, external
    assert len(requests) == 3 and len(set(requests)) == 1, requests
    assert page.evaluate('JSON.stringify(decks)') == saved

    # A reply for a previous card must not alter either word.
    page.evaluate('() => {getExamples = () => new Promise(resolve => window.reply=resolve)}')
    add.tap()
    page.wait_for_function("typeof window.reply==='function'")
    page.evaluate("""async () => {
        showWord(words[0],0,true,true);
        reply([{en:'This was for the previous card.'}]);
        await new Promise(requestAnimationFrame);
    }""")
    assert page.evaluate('JSON.stringify(decks)') == saved
    assert not errors, errors


def offline(context, base):
    # Install without opening any examples. A fresh offline page must work from
    # the service worker, not from an in-memory result or previous lookup.
    page = context.new_page()
    page.goto(base, wait_until='domcontentloaded')
    page.evaluate("""() => {
        localStorage.setItem('soundOn', '0');
        localStorage.setItem('activeDeckId', 'a');
        localStorage.setItem('decks', JSON.stringify([{id:'a',name:'단어장',words:[
          {eng:'metric',kor:'미터법의'}, {eng:'narrative',kor:'이야기'},
          {eng:'apple',kor:'사과',example:'I eat an apple.'},
          {eng:'trapezoid',kor:'사다리꼴'}
        ]}]));
    }""")
    page.wait_for_function('!!navigator.serviceWorker.controller', timeout=60000)
    context.set_offline(True)
    page.reload(wait_until='domcontentloaded')
    page.evaluate('showWord(words[0],0,true,true)')
    page.locator('#cardExampleAddBtn').tap()
    page.wait_for_function('exList(words[0]).length===1')
    assert 'metric system' in page.evaluate('exList(words[0])[0]')
    page.keyboard.press('Enter')
    page.locator('#examplePracticeBtn').tap()
    expect(page.locator('#practiceTopic')).to_have_text('9급 대비 · 안내문')
    expect(page.locator('#practiceSentence')).not_to_contain_text('metric')
    page.locator('#practiceReveal').tap()
    expect(page.locator('#practiceSentence mark')).to_have_text('metric')
    expect(page.locator('#practiceMeaning')).to_contain_text('미터법')
    expect(page.locator('#practiceTip')).to_contain_text('convert')
    page.locator('#practiceClose').tap()

    page.evaluate('showWord(words[1],1,true,true);openWordEditor()')
    page.locator('#wordEditExRows button[title="예문 자동으로 가져오기"]').tap()
    example = page.locator('#wordEditExRows textarea')
    expect(example).not_to_have_value('')
    narrative = example.input_value()
    assert 'narrative' in narrative and 'chronological' in narrative
    expect(page.locator('#wordEditExRows .example-credit')).to_contain_text('9급 대비 · 독해')
    example.fill('I wrote this myself.')
    expect(page.locator('#wordEditExRows .example-credit')).to_be_hidden()
    page.evaluate('closeWordEditor(false)')
    assert not page.evaluate('exList(words[1])')

    # A short example saved with the previous release still has its own attribution.
    page.evaluate('showWord(words[2],2,true,true);openWordEditor()')
    expect(example).to_have_value('I eat an apple.')
    assert_credit(page.locator('#wordEditExRows'), ('1098565', 'cntrational'))
    page.evaluate('closeWordEditor(false)')

    # The collection only has short examples for this less common word.
    page.evaluate('showWord(words[3],3,true,true)')
    page.locator('#cardExampleAddBtn').tap()
    page.wait_for_function('exList(words[3]).length===1')
    assert_example(page.evaluate('exList(words[3])[0]'), 'trapezoid', min_words=3)

    # Exercise the same local lookup with a wireless keyboard in both layouts.
    def send_key(key, **options):
        return page.evaluate('''options => !document.activeElement.dispatchEvent(
            new KeyboardEvent('keydown', {code:'KeyO', bubbles:true, cancelable:true, ...options})
        )''', dict(key=key, **options))

    page.evaluate('showWord(words[1],1,true,true)')
    search = page.locator('#gSearch')
    search.focus()
    assert not send_key('ㅐ')
    assert not send_key('Process', isComposing=True)
    search.blur()
    assert not send_key('o', ctrlKey=True)
    page.keyboard.press('n')
    expect(example).to_be_focused()
    assert not send_key('o')
    # Closing an editor must release its field even before the next paint.
    assert page.evaluate('''() => {
        document.activeElement.dispatchEvent(new KeyboardEvent('keydown', {
            key:'Escape',bubbles:true,cancelable:true
        }));
        return !document.activeElement.closest('#wordEditBack');
    }''')
    expect(example).to_be_hidden()
    assert not page.evaluate('exList(words[1])')

    page.keyboard.press('o')
    page.wait_for_function('exList(words[1]).length===1', timeout=5000)
    assert page.evaluate('exList(words[1])[0]') == narrative
    assert send_key('o', repeat=True)
    assert page.evaluate('pendingCardExample === null && currentIndex === 1')
    page.evaluate('showWord(words[2],2,true,true);cardReveal(true)')
    assert send_key('ㅐ', code='')
    page.wait_for_function('exList(words[2]).length===2', timeout=5000)
    saved = page.evaluate('exList(words[2])')
    assert saved[0]=='I eat an apple.' and saved[1]!=saved[0]
    expect(page.locator('#cardExample')).to_contain_text(saved[1])
    page.evaluate('showWord(words[0],0,true,true)')
    assert send_key('Process', isComposing=True)
    # The next general example for a tagged sense is previewed even offline.
    expect(page.locator('#exampleLookupTitle')).to_have_text('일반 예문 확인')
    expect(page.locator('#exampleLookupSearch')).to_be_hidden()
    assert page.evaluate('exList(words[0]).length===1')
    page.locator('#exampleLookupSave').tap()
    page.wait_for_function('exList(words[0]).length===2', timeout=5000)
    page.reload(wait_until='domcontentloaded')
    assert page.evaluate('exList(words[2])') == saved

    # Distinguish senses without sending the Korean gloss to a search service.
    cases = [
        ('issue', '발급하다', 'issue a replacement'),
        ('issue', '문제', 'resolve the issue'),
        ('account for', '차지하다', 'larger proportion'),
        ('account for', '설명하다', 'discrepancy'),
        ('book', '책', 'library'),
        ('book', '예약하다', 'in advance'),
        ('apply', '적용되다', 'rules apply'),
        ('meet', '충족하다', 'meet the requirements'),
        ('metric', '지표', 'popularity'),
        ('affect', '영향을 미치다', 'affect'),
        ('sleep', '수면', 'sleep'),
    ]
    sentences = page.evaluate("""async cases => Promise.all(cases.map(async ([en,ko])=>{
        const [row] = await getExamples(en,new Set(),ko);
        if (!row?.topic || !row.ko || !row.tip) throw Error(en+' has no study cues');
        return row.en;
    }))""", cases)
    for case, sentence in zip(cases, sentences):
        assert case[2] in sentence, (case, sentence)
    # Existing examples and saved practice sentences can be revisited together.
    page.evaluate("""() => {
        words[0].eng='account for';
        words[0].kor='차지하다';
        setExList(words[0],['Rent accounts for half of our monthly spending.']);
        showWord(words[0],0,true,true);
        cardReveal(true);
    }""")
    page.keyboard.press('o')
    page.wait_for_function('exList(words[0]).length===2')
    before = page.evaluate('JSON.stringify(decks)')
    page.locator('#examplePracticeBtn').tap()
    expect(page.locator('#practiceSentence')).not_to_contain_text('account for')
    expect(page.locator('#cardContent')).to_be_hidden()
    page.keyboard.press('Enter')
    expect(page.locator('#practiceSentence mark')).to_have_text('account for')
    expect(page.locator('#practiceTip')).to_contain_text('비중')
    page.keyboard.press('ArrowLeft')
    expect(page.locator('#practiceAnswer')).to_be_hidden()
    expect(page.locator('#practiceSentence')).not_to_contain_text('accounts for')
    page.locator('#practiceReveal').tap()
    expect(page.locator('#practiceSentence mark')).to_have_text('accounts for')
    expect(page.locator('#practiceMeaning')).to_have_text('차지하다')
    expect(page.locator('#practiceTip')).to_be_hidden()
    page.keyboard.press('Escape')
    expect(page.locator('#cardContent')).to_be_visible()
    assert page.evaluate('JSON.stringify(decks)') == before


if __name__ == '__main__':
    with ThreadingHTTPServer(('127.0.0.1', 0), partial(Quiet, directory=str(ROOT))) as server:
        Thread(target=server.serve_forever, daemon=True).start()
        try:
            with sync_playwright() as p:
                browser = p.chromium.launch(executable_path='/usr/bin/chromium', args=['--no-sandbox'])
                base = f'http://127.0.0.1:{server.server_port}/'
                with browser.new_context(is_mobile=True, has_touch=True, service_workers='block') as context:
                    run(context, base)
                with browser.new_context(is_mobile=True, has_touch=True, service_workers='allow') as context:
                    offline(context, base)
                browser.close()
        finally:
            server.shutdown()
    print('Local examples, retry, rollback, persistence, duplicates, stale responses and offline use passed.')
