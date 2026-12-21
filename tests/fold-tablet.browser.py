"""Exercise folding and tablet rotation in the same live workbook page."""
from contextlib import contextmanager
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread
import json

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
TABS = {
    'study': ('#tabStudy', '#studyView', '#studyView .container'),
    'list': ('#tabList', '#listStudyView', '#listStudyView'),
    'decks': ('#tabDecks', '#deckPanel', '#deckPanel'),
    'captures': ('#tabCapture', '#captureView', '#captureView'),
}
DECKS = [
    {
        'id': 'fold-study', 'name': '접는 화면 단어장', 'stats': {}, 'dupes': [],
        'words': [
            {'eng': 'open', 'kor': '열다'},
            {'eng': 'fold', 'kor': '접다\n주름을 만들다',
             'example': ['Fold the paper.', 'Keep this example legible after unfolding the screen.'],
             'note': [{'eng': 'fold the map', 'kor': '지도를 접다'}]},
        ],
    },
    {'id': 'another-deck', 'name': '다른 단어장', 'words': [], 'stats': {}, 'dupes': []},
]
CAPTION = '접힌 화면에서 읽은 메모\n펼친 뒤에도 이어서 읽어요.'


class Quiet(SimpleHTTPRequestHandler):
    def log_message(self, *_args):
        pass


@contextmanager
def workbook(browser, base, width, height):
    context = browser.new_context(
        viewport={'width': width, 'height': height},
        is_mobile=True, has_touch=True, device_scale_factor=3,
        reduced_motion='reduce', service_workers='block',
    )
    context.route('**/*', lambda route: route.continue_() if route.request.url.startswith(base)
                  else route.abort())
    page = context.new_page()
    page.set_default_timeout(8000)
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    page.add_init_script('''
        window.workbookTestSession = crypto.randomUUID();
        window.workbookTestOrientationLocks = [];
        const recordOrientation = value => {
            window.workbookTestOrientationLocks.push(value);
            return Promise.resolve();
        };
        if (screen.orientation) screen.orientation.lock = recordOrientation;
        screen.lockOrientation = recordOrientation;
        screen.mozLockOrientation = recordOrientation;
        if (!localStorage.getItem('fold-tablet-fixture')) {
            localStorage.setItem('decks', JSON.stringify(%s));
            localStorage.setItem('activeDeckId', 'fold-study');
            localStorage.setItem('activeTab', 'study');
            localStorage.setItem('darkMode', '1');
            localStorage.setItem('soundOn', '0');
            localStorage.setItem('autoPlaySpeed', '5');
            localStorage.setItem('fold-tablet-fixture', '1');
        }
    ''' % json.dumps(DECKS, ensure_ascii=False))
    try:
        page.goto(base, wait_until='domcontentloaded')
        page.evaluate('''async caption => {
            const [group] = await CaptureStore.listGroups();
            const canvas = document.createElement('canvas');
            canvas.width = 160;
            canvas.height = 120;
            const context = canvas.getContext('2d');
            context.fillStyle = '#416890';
            context.fillRect(0, 0, canvas.width, canvas.height);
            const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
            const [item] = await CaptureStore.addFiles(group.id, [
                new File([blob], 'fold-fixture.png', {type: 'image/png'}),
            ]);
            await CaptureStore.updateItem(item.id, {title: '화면 전환 사진', caption});
        }''', CAPTION)
        manifest = page.request.get(base + 'manifest.json').json()
        assert manifest.get('orientation') in (None, 'any'), manifest.get('orientation')
        yield page
        assert not errors, errors
    finally:
        context.close()


def resize(page, width, height, session):
    page.set_viewport_size({'width': width, 'height': height})
    assert page.evaluate('innerWidth') == width
    assert page.evaluate('innerHeight') == height
    assert page.evaluate("matchMedia('(orientation: landscape)').matches") == (width > height)
    assert page.evaluate('window.workbookTestSession') == session
    page.evaluate("window.dispatchEvent(new Event('orientationchange'))")
    # Chromium may report the new innerHeight before delivering viewport resize
    # events. Finish the resize and its animation frame before measuring the card.
    page.evaluate('() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))')
    assert page.evaluate('window.workbookTestOrientationLocks') == []


def assert_fits(page, selector, min_fraction=0):
    view = page.locator(selector)
    expect(view).to_be_visible()
    box = view.bounding_box()
    width = page.viewport_size['width']
    assert box['width'] >= width * min_fraction, (width, selector, box)
    assert box['x'] >= -1 and box['x'] + box['width'] <= width + 1, (width, selector, box)
    fit = view.evaluate('''node => ({
        viewport: innerWidth,
        page: document.documentElement.scrollWidth,
        surface: node.scrollWidth,
        content: node.clientWidth,
    })''')
    assert fit['page'] <= width + 1 and fit['surface'] <= fit['content'] + 1, (selector, fit)
    return box


def assert_active_tab(page, name, min_fraction=0):
    for tab, (button, view, _) in TABS.items():
        expect(page.locator(button)).to_have_attribute('aria-current', 'page' if tab == name else 'false')
        if tab == name:
            expect(page.locator(view)).to_be_visible()
        else:
            expect(page.locator(view)).to_be_hidden()
    assert_fits(page, '#tabBar')
    return assert_fits(page, TABS[name][2], min_fraction)


def visit_tab(page, name, min_fraction=0):
    page.locator(TABS[name][0]).tap()
    box = assert_active_tab(page, name, min_fraction)
    if name == 'study':
        expect(page.locator('#card')).to_be_visible()
    elif name == 'list':
        expect(page.locator('#lsList .ls-eng')).to_have_text(['open', 'fold'])
    elif name == 'decks':
        expect(page.locator('#deckList .deck-name-label')).to_have_text(['접는 화면 단어장', '다른 단어장'])
    elif name == 'captures':
        expect(page.locator('.cn-title-button')).to_have_text('화면 전환 사진')
        expect(page.locator('.cn-caption')).to_have_text(CAPTION)
        expect(page.locator('.cn-media-host img')).to_be_visible()
    return box


def open_second_card(page):
    visit_tab(page, 'list')
    page.locator('#lsList .ls-row[data-i="1"] .ls-num').click()
    assert_active_tab(page, 'study')
    expect(page.locator('#front')).to_have_text('fold')


def card_text_size(page):
    layout = page.locator('#cardContent .card-content-inner').evaluate('''async inner => {
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const frame = inner.parentElement.getBoundingClientRect();
        const style = getComputedStyle(inner);
        const fields = ['#front', '#back', '#cardExample', '#cardNote'];
        const clipped = fields.filter(selector => {
            const field = inner.querySelector(selector);
            const block = field.getBoundingClientRect();
            const texts = document.createTreeWalker(field, NodeFilter.SHOW_TEXT);
            const range = document.createRange();
            const lines = [];
            while (texts.nextNode()) {
                if (!texts.currentNode.textContent.trim()) continue;
                range.selectNodeContents(texts.currentNode);
                lines.push(...range.getClientRects());
            }
            // Use line boxes for vertical fit because Range includes font ascent.
            return block.top < frame.top - 1 || block.bottom > frame.bottom + 1 ||
              !lines.length || lines.some(line =>
                line.left < frame.left - 1 || line.right > frame.right + 1);
        });
        return {
            transform: style.transform,
            scale: style.scale,
            frontSize: parseFloat(getComputedStyle(inner.querySelector('#front')).fontSize),
            clipped,
        };
    }''')
    assert layout['transform'] == layout['scale'] == 'none', layout
    assert not layout['clipped'], layout
    return layout['frontSize']


def study_navigation_anchor(page):
    page.evaluate('''() => {
        Math.random = () => 0;
        const scroll = window.scrollTo.bind(window);
        window.studyScrolls = [];
        window.studyScrollEnd = null;
        window.addEventListener('scrollend', () => { studyScrollEnd = scrollY; });
        window.scrollTo = (...args) => {
            if (typeof args[0] === 'object') studyScrolls.push(args[0]);
            return scroll(...args);
        };
    }''')
    front = page.locator('#front')
    page.keyboard.press('q')
    expect(front).to_have_text('open')
    page.wait_for_function('''() => {
        const session = document.getElementById('studySession');
        return Math.abs(session.getBoundingClientRect().top -
            parseFloat(getComputedStyle(session).scrollMarginTop)) <= 1;
    }''')
    anchor = page.evaluate('scrollY')
    assert anchor > 100
    assert page.evaluate('studyScrolls.at(-1).behavior') == 'instant'

    def move_away():
        page.evaluate('''() => {
            window.scrollTo({top:0, behavior:'instant'});
            studyScrolls.length = 0;
            studyScrollEnd = null;
        }''')
        assert page.evaluate('scrollY') == 0

    def wait_at_anchor(behavior):
        page.wait_for_function('''({anchor, smooth}) =>
            Math.abs(scrollY - anchor) <= 1 &&
            (!smooth || (studyScrollEnd !== null && Math.abs(studyScrollEnd - anchor) <= 1))
        ''', arg={'anchor': anchor, 'smooth': behavior == 'smooth'}, timeout=4000)
        assert page.evaluate('studyScrolls.at(-1)?.behavior') == behavior

    move_away()
    page.keyboard.press('ArrowDown')
    expect(front).to_have_text('fold')
    wait_at_anchor('instant')
    assert page.evaluate('words.every(word => !word.mastered)')

    page.emulate_media(reduced_motion='no-preference')
    move_away()
    page.keyboard.press('ArrowLeft')
    expect(front).to_have_text('open')
    wait_at_anchor('smooth')

    move_away()
    page.keyboard.press('ArrowUp')
    expect(page.locator('#back')).to_be_visible()
    page.evaluate('() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
    flip_position = page.evaluate('({top: scrollY, requests: studyScrolls})')
    assert abs(flip_position['top']) <= 1 and not flip_position['requests'], flip_position

    # A leftward touch gesture finishes the same first word without a keyboard.
    box = page.locator('#card').bounding_box()
    y = min(box['y'] + box['height'] * 0.5, page.viewport_size['height'] - 20)
    assert box['y'] < y < box['y'] + box['height'], box
    touch = page.context.new_cdp_session(page)
    for kind, fraction in [('touchStart', 0.75), ('touchMove', 0.55), ('touchMove', 0.25), ('touchEnd', None)]:
        touch.send('Input.dispatchTouchEvent', {
            'type': kind, 'touchPoints': [] if fraction is None else [
                {'x': box['x'] + box['width'] * fraction, 'y': y},
            ],
        })
    expect(front).to_have_text('fold')
    wait_at_anchor('smooth')
    assert page.evaluate('words[0].mastered && !words[1].mastered')

    move_away()
    page.keyboard.press('ArrowRight')
    expect(front).to_contain_text('모두 학습했어요')
    wait_at_anchor('smooth')
    assert page.evaluate('words.every(word => word.mastered)')


def fold_round_trip(page):
    session = page.evaluate('window.workbookTestSession')
    open_second_card(page)
    page.locator('#autoPlaySpeed').select_option('7')
    page.locator('#front').click()
    expect(page.locator('#back')).to_be_visible()
    expect(page.locator('#cardExample')).to_contain_text('Fold the paper.')
    expect(page.locator('#cardNote')).to_contain_text('fold the map')
    folded_font = card_text_size(page)
    closed = assert_fits(page, '#studyView .container')

    page.locator('#cardNoteAdd').click()
    draft = page.locator('#noteRows .note-row textarea').first
    expect(draft).to_have_value('fold the map')
    draft.fill('fold the map\nkept during folding')
    for width, height, minimum in [(675, 720, 0.9), (360, 800, 0)]:
        resize(page, width, height, session)
        view = assert_active_tab(page, 'study', minimum)
        font = card_text_size(page)
        if width == 675:
            assert view['width'] > closed['width'] + 200, (closed, view)
            assert font > folded_font, (folded_font, font)
        else:
            assert abs(font - folded_font) <= 0.5, (folded_font, font)
        expect(page.locator('#front')).to_have_text('fold')
        expect(page.locator('#back')).to_be_visible()
        expect(page.locator('#autoPlaySpeed')).to_have_value('7')
        expect(page.locator('#noteTitle')).to_contain_text('fold')
        assert_fits(page, '#noteBack .cf-box')
        expect(draft).to_have_value('fold the map\nkept during folding')
        expect(page.locator('#noteRows .note-row textarea').nth(1)).to_have_value('지도를 접다')

    page.locator('#noteBack .cf-ok').click()
    expect(page.locator('#noteBack')).to_be_hidden()
    expect(page.locator('#cardNote')).to_contain_text('kept during folding')
    card_text_size(page)
    for tab in ('list', 'decks', 'captures', 'study'):
        visit_tab(page, tab)
    expect(page.locator('#front')).to_have_text('fold')
    expect(page.locator('#cardNote')).to_contain_text('kept during folding')
    assert page.evaluate("localStorage.getItem('darkMode')") == '1'
    assert page.evaluate("localStorage.getItem('autoPlaySpeed')") == '7'
    page.reload(wait_until='domcontentloaded')
    open_second_card(page)
    page.locator('#cardNoteAdd').click()
    expect(page.locator('#noteRows .note-row textarea').first).to_have_value('fold the map\nkept during folding')
    expect(page.locator('#autoPlaySpeed')).to_have_value('7')


def fold_action_framing(page):
    session = page.evaluate('window.workbookTestSession')
    page.evaluate('Math.random = () => 0')
    page.keyboard.press('q')
    front = page.locator('#front')
    learn = page.locator('#cardNextBtn')
    expect(front).to_have_text('open')
    expect(learn).to_contain_text('학습완료')
    cover_card = page.locator('#card').bounding_box()
    assert abs(cover_card['height'] - 344) <= 1, cover_card

    def wait_for_study_frame():
        frame = page.wait_for_function('''() => {
            const rect = selector => document.querySelector(selector).getBoundingClientRect();
            const viewport = window.visualViewport;
            const top = viewport?.offsetTop || 0;
            const bottom = top + Math.min(innerHeight, viewport?.height || innerHeight);
            const selectors = ['.study-range', '#card', '#cardActions', '#cardNextBtn',
                               '#autoPlayBar', '.progress-wrap'];
            if (!selectors.map(rect).every(box =>
                box.height > 0 && box.top >= top - 1 && box.bottom <= bottom + 1
            )) return false;
            const range = rect('.study-range');
            const search = rect('#gSearch');
            return {
                gap: range.top - search.bottom,
                top: range.top - top,
                bottom: bottom - rect('.progress-wrap').bottom,
                searchEnd: search.bottom - top,
                libraryStart: rect('.study-library > h3').top - bottom,
            };
        }''', timeout=4000).json_value()
        assert learn.bounding_box()['height'] >= 44
        assert frame['gap'] >= 8, (page.viewport_size, frame)
        assert frame['searchEnd'] <= 1 and frame['libraryStart'] >= -1, (page.viewport_size, frame)
        assert min(frame['top'], frame['bottom']) >= 6, (page.viewport_size, frame)
        assert abs(frame['top'] - frame['bottom']) <= 2, (page.viewport_size, frame)
        return frame['top']

    cover_anchor = wait_for_study_frame()
    # Resizing a window inside one breakpoint should keep an active card aligned.
    for dimensions in ([(320, 640), (360, 800)] * 2 + [(760, 865), (680, 700)] * 2):
        resize(page, *dimensions, session)
        wait_for_study_frame()

    # A search or a deliberate scroll to the header must not be pulled back to the card.
    page.evaluate("window.scrollTo({top:0, behavior:'instant'})")
    resize(page, 760, 865, session)
    assert page.evaluate('scrollY') <= 1
    page.locator('#gSearch').focus()
    resize(page, 360, 800, session)
    expect(page.locator('#gSearch')).to_be_focused()
    assert page.evaluate('scrollY') <= 1
    page.locator('#gSearch').blur()

    # Alternate screens so both folding and unfolding must realign the active card.
    for width, height in [
        (690, 690), (384, 824), (674, 680), (412, 915), (720, 720),
        (360, 740), (600, 550), (320, 568), (540, 620),
    ]:
        page.evaluate("window.scrollTo({top:0, behavior:'instant'})")
        assert page.evaluate('scrollY') <= 1
        resize(page, width, height, session)
        expect(front).to_have_text('open')
        anchor = wait_for_study_frame()

        # Both navigation directions restore the same frame after manual scrolling.
        for key, expected, offset in [('ArrowDown', 'fold', 0), ('ArrowLeft', 'open', height)]:
            page.evaluate("top => window.scrollTo({top, behavior:'instant'})", offset)
            page.keyboard.press(key)
            expect(front).to_have_text(expected)
            assert abs(wait_for_study_frame() - anchor) <= 1
        assert page.evaluate('words.every(word => !word.mastered)')

    # The visible bottom action still works on the unfolded layout.
    learn.tap()
    expect(front).to_have_text('fold')
    assert abs(wait_for_study_frame() - anchor) <= 1
    assert page.evaluate('words.filter(word => word.mastered).length') == 1

    resize(page, 360, 800, session)
    expect(front).to_have_text('fold')
    assert abs(wait_for_study_frame() - cover_anchor) <= 1
    refolded_card = page.locator('#card').bounding_box()
    assert abs(refolded_card['height'] - cover_card['height']) <= 1, (cover_card, refolded_card)
    assert abs(refolded_card['width'] - cover_card['width']) <= 1, (cover_card, refolded_card)


def check_study_columns(page, side_by_side):
    study = page.locator('#studySession').bounding_box()
    words = page.get_by_role('heading', name='전체 단어').bounding_box()
    assert study and words
    if side_by_side:
        assert words['x'] >= study['x'] + study['width'] - 1, (study, words)
        assert words['y'] < study['y'] + study['height'], (study, words)
    else:
        assert words['y'] >= study['y'] + study['height'] - 1, (study, words)


def check_list_columns(page, side_by_side):
    rows = page.locator('#lsList .ls-row')
    first = rows.nth(0).bounding_box()
    second = rows.nth(1).bounding_box()
    assert first and second
    if side_by_side:
        assert second['x'] >= first['x'] + first['width'] and abs(second['y'] - first['y']) <= 1
    else:
        assert second['y'] >= first['y'] + first['height'] - 1


def tablet_round_trip(page):
    session = page.evaluate('window.workbookTestSession')
    open_second_card(page)
    page.locator('#front').click()
    for width, height, split in [(800, 1280, False), (1280, 800, True), (800, 1280, False)]:
        if page.viewport_size != {'width': width, 'height': height}:
            resize(page, width, height, session)
            assert_active_tab(page, 'captures', 0.9)
            expect(page.locator('.cn-viewer[open] .cn-viewer-title')).to_have_text('화면 전환 사진')
            assert_fits(page, '.cn-viewer[open]', 0.9)
            page.get_by_role('button', name='자료 보기 닫기').click()
        visit_tab(page, 'study', 0.9)
        expect(page.locator('#front')).to_have_text('fold')
        card_text_size(page)
        check_study_columns(page, split)
        visit_tab(page, 'list', 0.9)
        check_list_columns(page, split)
        visit_tab(page, 'decks', 0.9)
        visit_tab(page, 'captures', 0.9)
        page.locator('.cn-media-host').click()
        expect(page.locator('.cn-viewer[open]')).to_be_visible()
    page.get_by_role('button', name='자료 보기 닫기').click()

    for width, split in [(599, False), (600, False), (959, False), (960, True)]:
        resize(page, width, 850, session)
        visit_tab(page, 'study', 0.9)
        check_study_columns(page, split)
        visit_tab(page, 'list', 0.9)
        check_list_columns(page, split)


def main():
    with ThreadingHTTPServer(('127.0.0.1', 0), partial(Quiet, directory=str(ROOT))) as server:
        Thread(target=server.serve_forever, daemon=True).start()
        base = f'http://127.0.0.1:{server.server_port}/'
        try:
            with sync_playwright() as playwright:
                browser = playwright.chromium.launch(
                    executable_path='/usr/bin/chromium', args=['--no-sandbox', '--disable-dev-shm-usage'],
                )
                with workbook(browser, base, 360, 800) as page:
                    fold_round_trip(page)
                with workbook(browser, base, 360, 800) as page:
                    study_navigation_anchor(page)
                with workbook(browser, base, 360, 800) as page:
                    fold_action_framing(page)
                with workbook(browser, base, 800, 1280) as page:
                    tablet_round_trip(page)
                browser.close()
        finally:
            server.shutdown()
    print('Fold resize and study controls, tablet orientations, and responsive navigation passed.')


if __name__ == '__main__':
    main()
