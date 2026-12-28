"""Opt-in example lookup with simulated Tatoeba responses and a real offline reload."""
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread
from urllib.parse import parse_qs, urlsplit

from playwright.sync_api import expect, sync_playwright


ROOT = Path(__file__).resolve().parents[1]
API = 'https://api.tatoeba.org/v1/sentences'
HEADERS = {'Access-Control-Allow-Origin': '*'}
ORIGINAL = 'Keep my original sentence.'
# Unmodified Tatoeba examples (https://tatoeba.org/en/sentences/show/{id}).
# DJ_Saidez: https://creativecommons.org/licenses/by/2.0/fr/
# shekitten: https://creativecommons.org/publicdomain/zero/1.0/
BY = dict(id=9949547, owner='DJ_Saidez', lang='eng', license='CC BY 2.0 FR', is_unapproved=False,
          text='Serendipity is the ability to make, accidentally, happy and unexpected discoveries.')
CC0 = dict(id=9955114, owner='shekitten', lang='eng', license='CC0 1.0', is_unapproved=False,
           text='By serendipity, I ran into Tom and Mary in Boston.')


class Quiet(SimpleHTTPRequestHandler):
    def log_message(self, *_args):
        pass


def run(context, base):
    requests, unexpected, pending, errors = [], [], [], []

    def respond(route):
        req = route.request
        if req.url.startswith(base):
            return route.continue_()
        if req.url.startswith('https://cdn.jsdelivr.net/gh/orioncactus/pretendard@') and req.url.endswith('.css'):
            return route.fulfill(content_type='text/css', body='', headers=HEADERS)
        if not req.url.startswith(API + '?'):
            if req.resource_type in ('fetch', 'xhr'):
                unexpected.append(req.url)
            return route.abort()
        params = parse_qs(urlsplit(req.url).query)
        term = params['q'][0].strip('"')
        requests.append((term, req))
        if term == 'water bottle':
            pending.append(route)
            return
        if term == 'thermodynamics':
            return route.fulfill(status=503, headers=HEADERS)
        # Only the two valid, distinct English sentences should be selectable.
        data = [dict(BY, is_unapproved=True, text='An unapproved example of serendipity.'),
                dict(BY, id=17, text='A different word is used here.'),
                CC0, BY, dict(CC0, id=99, text=CC0['text'].upper())]
        route.fulfill(json={'data': data, 'paging': {'total': len(data), 'has_next': False}},
                      headers=HEADERS)

    context.route('**/*', respond)
    context.add_init_script("""(() => {
        if (localStorage.getItem('decks')) return;
        localStorage.setItem('activeDeckId', 'a');
        localStorage.setItem('soundOn', '0');
        localStorage.setItem('autoSpeak', '0');
        localStorage.setItem('decks', JSON.stringify([
          {id:'a',name:'Private deck',words:[
            {eng:'serendipity',kor:'뜻밖의 행운',wrongLinkId:'w1',
             note:[{eng:'Private note',kor:'내 메모'}],example:'Keep my original sentence.'},
            {eng:'thermodynamics',kor:'열역학'},
            {eng:'water bottle',kor:'물병'}]},
          {id:'wrong',name:'오답노트',kind:'wrong',words:[
            {eng:'serendipity',kor:'뜻밖의 행운',wrongLinkId:'w1',example:'My review.'}]}
        ]));
    })()""")
    page = context.new_page()
    page.on('pageerror', lambda error: errors.append(str(error)))
    page.goto(base, wait_until='domcontentloaded')
    page.wait_for_function('!!navigator.serviceWorker.controller', timeout=60000)
    add = page.locator('#cardExampleAddBtn')
    dialog = page.locator('#exampleLookup')
    search = dialog.locator('#exampleLookupSearch')
    cancel = dialog.locator('#exampleLookupCancel')
    save = dialog.locator('#exampleLookupSave')
    next_item = dialog.locator('#exampleLookupNext')
    text = dialog.locator('#exampleLookupText')

    def cues(*expected):
        actual = page.evaluate('cues.splice(0)')
        assert actual == list(expected), (actual, expected)

    def offer(index):
        before = len(requests)
        page.evaluate('()=>{window.cues??=[];window.playSound=name=>cues.push(name)}')
        page.evaluate('i => showWord(words[i],i,true,true)', index)
        add.tap()
        expect(dialog).to_be_visible()
        expect(search).to_be_enabled()
        expect(dialog).to_contain_text('Tatoeba')
        cues('expand')
        assert len(requests) == before

    def snapshot():
        return page.evaluate("[JSON.stringify(decks),localStorage.getItem('decks')]")

    # Declining the lookup must be private and leave the card untouched.
    original = snapshot()
    offer(0)
    page.keyboard.press('Escape')
    expect(dialog).to_be_hidden()
    cues('esc')
    assert not requests and snapshot() == original

    # A failed request and a cancelled in-flight lookup cannot mutate the deck.
    offer(1)
    with page.expect_response(lambda r: r.url.startswith(API)) as failure:
        search.tap()
    assert failure.value.status == 503
    expect(search).to_be_enabled()
    expect(save).not_to_be_visible()
    cancel.tap()
    expect(dialog).to_be_hidden()
    cues('search', 'error', 'esc')
    offer(2)
    # A worker-controlled page sees the request only after its worker replies.
    with context.expect_event('request', lambda r: r.url.startswith(API)):
        search.tap()
    cancel.tap()
    expect(dialog).to_be_hidden()
    page.evaluate('showWord(words[0],0,true,true)')
    late = dict(CC0, id=123, text='This water bottle is full.')
    pending.pop().fulfill(json={'data': [late]}, headers=HEADERS)
    page.evaluate('() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
    expect(dialog).to_be_hidden()
    cues('search', 'esc')
    assert snapshot() == original

    # Preview is independent of saving. Cycling wraps and skips duplicate results.
    offer(0)
    search.tap()
    expect(save).to_be_visible()
    expect(save).to_be_enabled()
    first = text.inner_text()
    assert first in (BY['text'], CC0['text']), first
    next_item.tap()
    assert text.inner_text() in (BY['text'], CC0['text']) and text.inner_text() != first
    next_item.tap()
    expect(text).to_have_text(first)
    cues('search', 'next', 'next')
    if first != BY['text']:
        next_item.tap()
        cues('next')
    assert snapshot() == original
    save.tap()
    expect(dialog).to_be_hidden()
    page.wait_for_function('exList(words[0]).length===2')
    cues('memoSave')
    assert page.evaluate('exList(words[0])') == [ORIGINAL, BY['text']]
    expect(page.locator('#cardExample')).to_be_hidden()

    # The next lookup offers only the unsaved result even after a page reload.
    page.reload(wait_until='domcontentloaded')
    offer(0)
    search.tap()
    expect(text).to_have_text(CC0['text'])
    save.tap()
    page.wait_for_function('exList(words[0]).length===3')
    cues('search', 'memoSave')
    assert [term for term, _ in requests] == ['thermodynamics', 'water bottle', 'serendipity', 'serendipity']
    for _, req in requests:
        params = parse_qs(urlsplit(req.url).query)
        assert req.method == 'GET' and not req.post_data and 'referer' not in req.headers
        assert params['q'] in (['serendipity'], ['"water bottle"'], ['thermodynamics'])
        assert params['lang'] == ['eng'] and params['showtrans'] == ['none']
        assert set(params) <= {'q', 'lang', 'limit', 'sort', 'word_count', 'is_orphan',
                               'is_unapproved', 'showtrans', 'license'}, params

    # No new results after both examples were saved. Closing on a card switch is silent.
    offer(0)
    search.tap()
    expect(cancel).to_have_text('닫기')
    page.evaluate('showWord(words[1],1,true,true)')
    expect(dialog).to_be_hidden()
    cues('search', 'boundary')
    assert page.evaluate("""async () => {
        for (const name of await caches.keys()) {
            if ((await (await caches.open(name)).keys()).some(req =>
                    new URL(req.url).hostname === 'api.tatoeba.org')) return false;
        }
        return true;
    }""")

    # Saved text and its provenance are part of the card and its linked review.
    context.set_offline(True)
    page.reload(wait_until='domcontentloaded')
    for path, old in (('words[0]', ORIGINAL), ('decks[1].words[0]', 'My review.')):
        word = page.evaluate(path)
        assert word['example'] == [old, BY['text'], CC0['text']]
        assert {s['en']: (str(s['id']), s['author'], s['license']) for s in word['exampleSources']} == {
            row['text']: (str(row['id']), row['owner'], row['license']) for row in [BY, CC0]}
    assert page.evaluate("words[0].note[0].eng") == 'Private note'
    page.evaluate('showWord(words[0],0,true,true);openWordEditor()')
    rows = page.locator('#wordEditExRows .example-edit-row')
    expect(rows.first.locator('.example-credit')).to_be_hidden()
    for i, source in enumerate([BY, CC0], start=1):
        links = rows.nth(i).locator('.example-credit a')
        expect(links.first).to_contain_text(source['owner'])
        expect(links.first).to_have_attribute('href', f"https://tatoeba.org/en/sentences/show/{source['id']}")
        expect(links.last).to_have_text(source['license'])
    assert not unexpected and not errors, (unexpected, errors)


if __name__ == '__main__':
    with ThreadingHTTPServer(('127.0.0.1', 0), partial(Quiet, directory=str(ROOT))) as server:
        Thread(target=server.serve_forever, daemon=True).start()
        try:
            with sync_playwright() as p:
                browser = p.chromium.launch(executable_path='/usr/bin/chromium', args=['--no-sandbox'])
                with browser.new_context(is_mobile=True, has_touch=True, service_workers='allow',
                                         viewport={'width': 360, 'height': 800}) as context:
                    run(context, f'http://127.0.0.1:{server.server_port}/')
                browser.close()
        finally:
            server.shutdown()
    print('Opt-in lookup, cancellation, privacy, candidate selection and offline credits passed.')
