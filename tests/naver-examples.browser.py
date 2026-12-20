"""A tap adds one matching Naver sentence without replacing the learner's writing."""
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread
from urllib.parse import unquote

from playwright.sync_api import expect, sync_playwright


ROOT = Path(__file__).resolve().parents[1]
MATCH = 'Noise can affect sleep.'


class Quiet(SimpleHTTPRequestHandler):
    def log_message(self, *_args):
        pass


def run(context, base):
    requests, errors = [], []

    def respond(route):
        if route.request.url.startswith(base):
            return route.continue_()
        if route.request.resource_type not in ('fetch', 'xhr'):
            return route.abort()
        url = unquote(route.request.url)
        requests.append(url)
        headers = {'Access-Control-Allow-Origin': '*'}
        if 'query=missing' in url:
            return route.fulfill(status=503, headers=headers)
        items = [{'expExample1': 'Noise can <b>affect</b> sleep.', 'expExample2': '소음은 수면에 영향을 줄 수 있다.'}]
        if 'query=affect' in url:
            items[:0] = [
                {'expExample1': 'They slept.', 'expExample2': '그들은 잤다.'},
                {'expExample1': 'He showed little affect.', 'expExample2': '그는 감정을 거의 보이지 않았다.'},
            ]
        response = {'searchResultMap': {'searchResultListMap': {'EXAMPLE': {'items': items}}}}
        route.fulfill(json=response, headers=headers)

    context.route('**/*', respond)
    context.add_init_script("""(() => {
        if (localStorage.getItem('decks')) return;
        localStorage.setItem('soundOn','0');
        localStorage.setItem('activeDeckId','a');
        localStorage.setItem('decks', JSON.stringify([{id:'a',name:'단어장',words:[
          {eng:'affect',kor:'영향을 주다',example:'My own example.'},
          {eng:'sleep',kor:'수면'},
          {eng:'missing',kor:'없는',example:'Keep this.'}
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
    add.tap()
    page.wait_for_function('exList(words[0]).length===2')
    assert page.evaluate('exList(words[0])') == ['My own example.', MATCH]
    expect(page.locator('#cardExample')).to_be_hidden()
    assert not page.locator('#card').evaluate("card=>card.classList.contains('revealed')")
    page.reload()
    assert page.evaluate('exList(words[0])') == ['My own example.', MATCH]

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
    expect(page.locator('#cardExample')).to_contain_text(MATCH)
    saved = page.evaluate('JSON.stringify(decks)')
    add.tap()
    expect(add).to_be_enabled()
    assert page.evaluate('JSON.stringify(decks)') == saved

    page.evaluate('showWord(words[2],2,true,true)')
    add.tap()
    expect(add).to_be_enabled()
    assert any('query=missing' in url for url in requests)
    assert all('en.dict.naver.com/api3/enko/search?' in url and 'range=example' in url for url in requests), requests
    assert page.evaluate('JSON.stringify(decks)') == saved

    # A reply for a previous card must not alter either word.
    page.evaluate('() => {naverExamples = () => new Promise(resolve => window.reply=resolve)}')
    add.tap()
    page.wait_for_function("typeof window.reply==='function'")
    page.evaluate("""async () => {
        showWord(words[0],0,true,true);
        reply([{en:'My keys are missing.',ko:'내 열쇠가 없어졌다.'}]);
        await new Promise(requestAnimationFrame);
    }""")
    assert page.evaluate('JSON.stringify(decks)') == saved
    assert not errors, errors


if __name__ == '__main__':
    with ThreadingHTTPServer(('127.0.0.1', 0), partial(Quiet, directory=str(ROOT))) as server:
        Thread(target=server.serve_forever, daemon=True).start()
        try:
            with sync_playwright() as p:
                browser = p.chromium.launch(executable_path='/usr/bin/chromium', args=['--no-sandbox'])
                with browser.new_context(is_mobile=True, has_touch=True, service_workers='block') as context:
                    run(context, f'http://127.0.0.1:{server.server_port}/')
                browser.close()
        finally:
            server.shutdown()
    print('Naver example selection, rollback, persistence, duplicate, unavailable and stale responses passed.')
