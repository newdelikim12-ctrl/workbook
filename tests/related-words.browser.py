"""Create, navigate, and edit a related-word group from the mobile card UI."""

import json
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread

from playwright.sync_api import expect, sync_playwright


ROOT = Path(__file__).resolve().parents[1]
DECKS = [
    {
        "id": "a", "name": "기초", "stats": {}, "dupes": [],
        "words": [
            {"eng": "prim", "kor": "점잔 빼는", "note": [{"eng": "prim", "kor": "비교 메모"}]},
            {"eng": "primitive", "kor": "원시적인", "mastered": True},
            {"eng": "primary", "kor": "일차의"},
        ],
    },
    {
        "id": "b", "name": "심화", "stats": {}, "dupes": [],
        "words": [{"eng": "primary", "kor": "주된"}, {"eng": "primarily", "kor": "주로"}],
    },
]


class Quiet(SimpleHTTPRequestHandler):
    def log_message(self, *_args):
        pass


def open_card(page, word, deck):
    page.locator("#gSearch").fill(word)
    row = page.locator("#gSearchResults .gs-row").filter(
        has=page.get_by_role("button", name=word, exact=True)
    )
    row.get_by_role("button", name=deck, exact=True).tap()
    expect(page.locator("#front")).to_have_text(word)


def words_and_progress(page):
    return page.evaluate("""decks.map(deck => [deck.id, deck.words.map(word => [
        word.eng, word.kor, word.note ?? null, word.mastered
    ])])""")


def run(browser, url):
    with browser.new_context(
        viewport={"width": 320, "height": 844},
        is_mobile=True, has_touch=True, service_workers="block",
    ) as context:
        context.route("https://**/*", lambda route: route.abort())
        context.add_init_script(f"""if (!localStorage.getItem('related-words-test')) {{
            localStorage.setItem('decks', JSON.stringify({json.dumps(DECKS)}));
            localStorage.setItem('activeDeckId', 'a');
            localStorage.setItem('rangeMemo', JSON.stringify({{b: [2, 2]}}));
            localStorage.setItem('soundOn', '0');
            localStorage.setItem('related-words-test', '1');
        }}""")
        page = context.new_page()
        errors = []
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.goto(url, wait_until="domcontentloaded")
        original = words_and_progress(page)

        trigger = page.locator("#cardRelatedBtn")
        dialog = page.locator("#relatedWordsDialog")
        search = dialog.locator("#relatedWordsSearch")
        results = dialog.locator("#relatedWordsResults")
        selected = dialog.locator("#relatedWordsSelected")
        members = dialog.locator("#relatedWordsMembers")

        open_card(page, "prim", "기초")
        trigger.tap()
        expect(search).to_be_visible()
        expect(selected).to_contain_text("점잔 빼는")
        for word, meaning in (("primitive", "원시적인"), ("primary", "주된"), ("primarily", "주로")):
            search.fill(word)
            candidate = results.get_by_role("button").filter(has_text=meaning)
            if word == "primary":
                expect(results).to_contain_text("일차의")
                expect(candidate).to_contain_text("심화")
            candidate.tap()
            expect(selected).to_contain_text(meaning)

        dialog.get_by_role("button", name="저장", exact=True).tap()
        expect(members).to_be_visible()
        for meaning in ("점잔 빼는", "원시적인", "주된", "주로"):
            expect(members).to_contain_text(meaning)
        expect(members).not_to_contain_text("일차의")
        assert dialog.evaluate("el => el.scrollWidth <= el.clientWidth + 1")

        members.get_by_role("button").filter(has_text="주된").tap()
        expect(dialog).to_be_hidden()
        expect(page.locator("#front")).to_have_text("primary")
        expect(page.locator("#back")).to_have_text("주된")
        assert page.evaluate("activeDeckId") == "b"
        expect(page.locator("#rangeFrom")).to_have_value("2")
        expect(page.locator("#rangeTo")).to_have_value("2")

        trigger.tap()
        expect(members).to_contain_text("원시적인")
        dialog.get_by_role("button", name="묶음 편집", exact=True).tap()
        selected.get_by_role("button", name="primitive 빼기").tap()
        dialog.get_by_role("button", name="저장", exact=True).tap()
        expect(members).to_be_visible()
        expect(members).not_to_contain_text("원시적인")
        assert words_and_progress(page) == original

        page.reload(wait_until="domcontentloaded")
        open_card(page, "primarily", "심화")
        trigger.tap()
        expect(members).to_contain_text("점잔 빼는")
        expect(members).to_contain_text("주된")
        expect(members).not_to_contain_text("원시적인")
        page.keyboard.press("Escape")
        expect(dialog).to_be_hidden()
        expect(page.locator("#front")).to_have_text("primarily")
        assert words_and_progress(page) == original
        assert not errors, errors


def main():
    with ThreadingHTTPServer(("127.0.0.1", 0), partial(Quiet, directory=str(ROOT))) as server:
        thread = Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            with sync_playwright() as playwright:
                with playwright.chromium.launch(executable_path="/usr/bin/chromium", headless=True) as browser:
                    run(browser, f"http://127.0.0.1:{server.server_address[1]}/")
            print("Related-word group creation, navigation, editing, and mobile persistence passed")
        finally:
            server.shutdown()
            thread.join()


if __name__ == "__main__":
    main()
