"""Real Chromium regression checks for service-worker updates and cache recovery.
Run with Python Playwright and a system Chromium. All storage is temporary.
"""
from collections import Counter
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Event, Thread
from urllib.parse import urlsplit
import json
import re
import time

from playwright.sync_api import Error as PlaywrightError, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
SOURCE = (ROOT / 'sw.js').read_text()
INDEX = (ROOT / 'index.html').read_text()
UPDATER = INDEX.rsplit('<script>', 1)[1].split('</script>', 1)[0]
SHELL = ['./', './index.html', './app.js', './lazy.js']


def worker(name, shell=None, release=''):
    source = re.sub(r"const CACHE='[^']+';", 'const CACHE=' + repr(name) + ';', SOURCE, count=1)
    source = re.sub(r"const RELEASE='[^']+';", 'const RELEASE=' + repr(release) + ';', source, count=1)
    return re.sub(r'const SHELL=.+?;\n', 'const SHELL=' + json.dumps(shell or SHELL) + ';\n', source, count=1)


class Fixture:
    def __init__(self, upgrade=False, versioned=False, updater=False):
        self.upgrade = upgrade
        self.versioned = versioned
        self.updater = updater
        self.new_worker = False
        self.network_version = None
        self.bad_asset = False
        self.bad_html = False
        self.stale_install_page = False
        self.pause_install = False
        self.install_paused = Event()
        self.resume_install = Event()
        self.lazy_delay = 0
        self.requests = Counter()
        fixture = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *_args):
                pass

            def do_GET(self):
                target = urlsplit(self.path)
                path, query = target.path, target.query
                fixture.requests[path] += 1
                status, kind, body = 200, 'text/javascript', ''
                if path == '/sw.js':
                    name = 'wordbook-pwa-old' if fixture.upgrade and not fixture.new_worker else 'wordbook-pwa-current'
                    shell = list(SHELL)
                    release = ''
                    if fixture.versioned:
                        installed_version = '2' if fixture.upgrade and fixture.new_worker else '1'
                        shell[2] += '?v=' + installed_version
                        release = 'fixture-' + installed_version
                    body = worker(name, shell, release)
                elif path in ['/', '/index.html']:
                    kind = 'text/html; charset=utf-8'
                    version = fixture.network_version or ('2' if fixture.new_worker else '1')
                    if fixture.stale_install_page and query == '_release=fixture-2':
                        version = '1'
                    stamp = "const APP_VERSION='fixture-" + version + "';" if fixture.versioned else ''
                    script = 'app.js?v=' + version if fixture.versioned else 'app.js'
                    body = '<!doctype html><title>working shell</title><body><script>' + stamp + '</script><script src="' + script + '"></script>'
                    if fixture.updater:
                        body += """<style>button:not(.show){display:none}</style>
                        <button id="updateBanner" onclick="applyUpdate()">Update</button>
                        <script>
                        function anyDialogOpen(){return false;}
                        function flushDecks(){localStorage.setItem('pwa-flushed', 'yes');return true;}
                        function retainStorageDraftForReload(){return true;}
                        </script>""" + '<script>' + UPDATER + '</script>'
                    if fixture.bad_html:
                        status, body = 503, '<!doctype html><title>outage</title><div id="error">TEMPORARY_503</div>'
                elif path == '/app.js':
                    body = 'window.pwaReady=true;document.body.insertAdjacentHTML("beforeend",\'<div id="app">WORKING_APP</div>\');'
                    body += 'window.assetRelease=' + ('2' if fixture.new_worker else '1') + ';'
                    if fixture.bad_asset:
                        status, body = 503, 'asset temporarily unavailable'
                elif path == '/lazy.js':
                    if fixture.new_worker and fixture.pause_install:
                        fixture.install_paused.set()
                        fixture.resume_install.wait(10)
                    time.sleep(fixture.lazy_delay)
                    body = 'lazy asset available'
                elif path == '/dynamic.js':
                    body = 'fresh dynamic asset'
                else:
                    status, body = 404, 'not found'
                if query == 'slow-navigation-headers':
                    time.sleep(4)
                self.send_response(status)
                self.send_header('Content-Type', kind)
                self.send_header('Cache-Control', 'no-store')
                self.end_headers()
                if query == 'slow-navigation-body':
                    time.sleep(4)
                try:
                    self.wfile.write(body.encode())
                except (BrokenPipeError, ConnectionResetError):
                    pass

        self.server = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
        Thread(target=self.server.serve_forever, daemon=True).start()
        self.url = f'http://127.0.0.1:{self.server.server_address[1]}/'

    def close(self):
        self.resume_install.set()
        self.server.shutdown()
        self.server.server_close()


def start(browser, fixture, *, control_time=False):
    context = browser.new_context()
    page = context.new_page()
    if control_time:
        page.clock.install()
    page.goto(fixture.url, wait_until='load')
    assert page.locator('#app').count() == 1
    page.evaluate("""async()=>{
      await navigator.serviceWorker.register('sw.js',{updateViaCache:'none'});
      await navigator.serviceWorker.ready;
      localStorage.setItem('pwa-user-sentinel','keep-me');
    }""")
    page.wait_for_function('!!navigator.serviceWorker.controller')
    return context, page


def idle_registration(page):
    return page.evaluate("""async()=>{
      const end=Date.now()+10000;
      while(Date.now()<end){
        const registration=await navigator.serviceWorker.getRegistration();
        if(!registration.installing&&registration.active?.state==='activated')return true;
        await new Promise(resolve=>setTimeout(resolve,50));
      }
      return false;
    }""")


def upgrade_case(browser):
    fixture = Fixture(upgrade=True)
    try:
        context, page = start(browser, fixture)
        fixture.bad_asset = fixture.new_worker = True
        page.evaluate('async()=>{await(await navigator.serviceWorker.getRegistration()).update();}')
        assert idle_registration(page)
        page.wait_for_timeout(150)
        keys = page.evaluate('caches.keys()')
        context.set_offline(True)
        working, failure = False, ''
        try:
            page.reload(wait_until='domcontentloaded', timeout=10000)
            working = page.locator('#app').count() == 1
        except PlaywrightError as error:
            failure = str(error).splitlines()[0]
        context.set_offline(False)
        fixture.bad_asset = False
        page.goto(fixture.url, wait_until='domcontentloaded')
        sentinel = page.evaluate("localStorage.getItem('pwa-user-sentinel')")
        context.close()
        return {'offlineWorkingAfterFailedUpgrade': working, 'oldCachePreserved': 'wordbook-pwa-old' in keys,
                'navigationFailure': failure, 'userDataPreserved': sentinel == 'keep-me'}
    finally:
        fixture.close()


def versioned_upgrade_case(browser):
    fixture = Fixture(upgrade=True, versioned=True)
    try:
        context, page = start(browser, fixture)
        page.evaluate('window.originalController=navigator.serviceWorker.controller')
        fixture.bad_asset = fixture.new_worker = True
        page.evaluate('async()=>{await(await navigator.serviceWorker.getRegistration()).update();}')
        assert idle_registration(page)
        page.wait_for_timeout(100)
        retained = page.evaluate('navigator.serviceWorker.controller===window.originalController')
        page.reload(wait_until='load')
        online = page.locator('#app').count() == 1 and page.evaluate('APP_VERSION') == 'fixture-1'
        context.set_offline(True)
        page.reload(wait_until='load')
        offline = page.locator('#app').count() == 1 and page.evaluate('APP_VERSION') == 'fixture-1'
        context.set_offline(False)
        fixture.bad_asset = False
        page.evaluate('window.previousController=navigator.serviceWorker.controller')
        page.evaluate('async()=>{await(await navigator.serviceWorker.getRegistration()).update();}')
        assert idle_registration(page)
        page.wait_for_function('navigator.serviceWorker.controller!==window.previousController')
        page.reload(wait_until='load')
        updated = page.locator('#app').count() == 1 and page.evaluate('APP_VERSION') == 'fixture-2'
        context.set_offline(True)
        page.reload(wait_until='load')
        updated_offline = page.locator('#app').count() == 1 and page.evaluate('APP_VERSION') == 'fixture-2'
        context.close()
        return {'previousControllerRetained': retained, 'onlineKeepsCompleteRelease': online,
                'offlineKeepsCompleteRelease': offline, 'successfulUpgradeReplacesRelease': updated,
                'successfulUpgradeWorksOffline': updated_offline}
    finally:
        fixture.close()


def cold_boot_case(browser):
    fixture = Fixture(versioned=True)
    try:
        context, page = start(browser, fixture)
        page.evaluate("caches.delete('wordbook-pwa-current')")
        fixture.bad_asset = fixture.new_worker = True
        page.reload(wait_until='load')
        uncached = page.evaluate("async()=>!await(await caches.open('wordbook-pwa-current')).match(new URL('index.html',location.href))")
        fixture.bad_asset = False
        page.reload(wait_until='load')
        online = page.locator('#app').count() == 1 and page.evaluate('APP_VERSION') == 'fixture-2'
        context.set_offline(True)
        page.reload(wait_until='load')
        offline = page.locator('#app').count() == 1 and page.evaluate('APP_VERSION') == 'fixture-2'
        context.close()
        return {'unreadyHtmlNotCommittedAfterEviction': uncached,
                'versionedBootAssetsRestoredOnline': online, 'versionedBootWorksOffline': offline}
    finally:
        fixture.close()


def staged_page_case(browser):
    fixture = Fixture(upgrade=True, versioned=True)
    try:
        context, page = start(browser, fixture)
        page.evaluate('window.originalController=navigator.serviceWorker.controller')
        asset_requests = fixture.requests['/app.js']
        fixture.new_worker = fixture.stale_install_page = True
        page.evaluate('async()=>{await(await navigator.serviceWorker.getRegistration()).update();}')
        assert idle_registration(page)
        retained = page.evaluate('navigator.serviceWorker.controller===window.originalController')
        # Fetching the online HTML as a resource must not replace the retained app page.
        fetched = page.evaluate("async()=> (await (await fetch('index.html')).text()).includes('fixture-2')")
        page.goto(fixture.url + 'index.html', wait_until='load')
        gated = page.evaluate('APP_VERSION') == 'fixture-1'
        context.set_offline(True)
        page.reload(wait_until='load')
        offline = page.evaluate("APP_VERSION==='fixture-1'&&window.assetRelease===1")
        assets_retained = fixture.requests['/app.js'] == asset_requests
        context.close()
        return {'checksExpectedInstallPage': retained, 'onlineDocumentIsNewer': fetched,
                'navigationKeepsRetainedPage': gated, 'retainedAssetsNotRefetched': assets_retained,
                'retainedPageWorksOffline': offline}
    finally:
        fixture.close()


def update_button_case(browser, pending):
    fixture = Fixture(upgrade=True, versioned=True, updater=True)
    try:
        context, page = start(browser, fixture)
        fixture.pause_install = pending
        fixture.new_worker = True
        button = page.locator('#updateBanner')
        if pending:
            page.evaluate('checkForUpdate(true)')
            button.wait_for()
            assert fixture.install_paused.wait(5), 'The update must be installing before the tap'
            button.click()
            page.wait_for_function("document.getElementById('updateBanner').disabled")
            assert page.evaluate('APP_VERSION') == 'fixture-1'
            fixture.resume_install.set()
        else:
            # An active replacement should announce itself even if the old page never
            # reads the new network HTML, then reload successfully with no network.
            page.evaluate('async()=>{await(await navigator.serviceWorker.getRegistration()).update();}')
            button.wait_for()
            fixture.network_version = '1'
            page.evaluate('checkForUpdate(true)')
            page.wait_for_function('updateCheck===null')
            assert button.evaluate("element=>element.classList.contains('show')")
            context.set_offline(True)
            button.click()
        page.wait_for_function("typeof APP_VERSION!=='undefined'&&APP_VERSION==='fixture-2'")
        updated = page.locator('#app').count() == 1
        flushed = page.evaluate("localStorage.getItem('pwa-flushed')") == 'yes'
        retained = page.evaluate("localStorage.getItem('pwa-user-sentinel')") == 'keep-me'
        context.close()
        return {'singleTapLoadsNewPage': updated, 'pendingEditsFlushed': flushed, 'userDataPreserved': retained}
    finally:
        fixture.close()


def update_discovery_case(browser):
    fixture = Fixture(versioned=True, updater=True)
    try:
        context, page = start(browser, fixture, control_time=True)
        page.clock.fast_forward(1600)
        page.wait_for_function('lastUpdateCheck>0&&updateCheck===null')
        fixture.network_version = '10'
        page.clock.fast_forward(60000)
        page.wait_for_function("advertisedUpdate==='fixture-10'")
        fixture.network_version = '2'
        page.evaluate('checkForUpdate(true)')
        page.wait_for_function('updateCheck===null')
        kept_latest = page.evaluate("advertisedUpdate==='fixture-10'")
        fixture.network_version = '1'
        page.clock.fast_forward(60000)
        page.wait_for_function("advertisedUpdate.length === 0")
        fixture.network_version = '0'
        page.evaluate('checkForUpdate(true)')
        page.wait_for_function('updateCheck===null')
        no_stale_banner = page.locator('#updateBanner.show').count() == 0
        context.close()
        return {'visiblePageDiscoversUpdates': True, 'keepsLatestAdvertisedVersion': kept_latest,
                'currentReleaseClearsWithdrawnUpdate': True, 'ignoresOlderRelease': no_stale_banner}
    finally:
        fixture.close()


def slow_navigation_case(browser):
    fixture = Fixture(versioned=True)
    try:
        context, page = start(browser, fixture)
        result = {}
        for delay in ('headers', 'body'):
            page.goto(fixture.url + '?slow-navigation-' + delay, wait_until='load', timeout=3000)
            result[delay + 'Fallback'] = page.locator('#app').count() == 1 and page.evaluate('APP_VERSION') == 'fixture-1'
        context.set_offline(True)
        page.reload(wait_until='load', timeout=3000)
        result['offlinePageStillStored'] = page.locator('#app').count() == 1
        result['userDataPreserved'] = page.evaluate("localStorage.getItem('pwa-user-sentinel')") == 'keep-me'
        context.close()
        return result
    finally:
        fixture.close()


def html_case(browser):
    fixture = Fixture()
    try:
        context, page = start(browser, fixture)
        fixture.bad_html = True
        page.reload(wait_until='domcontentloaded')
        online = page.locator('#app').count() == 1
        page.wait_for_timeout(100)
        context.set_offline(True)
        page.reload(wait_until='domcontentloaded')
        offline = page.locator('#app').count() == 1
        context.close()
        return {'temporary503KeepsOnlineApp': online, 'temporary503KeepsOfflineApp': offline}
    finally:
        fixture.close()


def recovery_case(browser):
    fixture = Fixture()
    try:
        context, page = start(browser, fixture)
        page.evaluate("caches.delete('wordbook-pwa-current')")
        fixture.requests.clear()
        fixture.lazy_delay = 0.35
        page.reload(wait_until='load')
        page.evaluate("""async()=>await Promise.all([1,2].map(number=>new Promise(resolve=>{
          const frame=document.createElement('iframe');frame.onload=resolve;
          frame.src='index.html?concurrent-repair='+number;document.body.append(frame);
        })))""")
        restored = page.evaluate("""async()=>{
          const end=Date.now()+10000;
          while(Date.now()<end){
            if(await(await caches.open('wordbook-pwa-current')).match(new URL('lazy.js',location.href)))return true;
            await new Promise(resolve=>setTimeout(resolve,100));
          }
          return false;
        }""")
        context.set_offline(True)
        lazy = page.evaluate("async()=>{try{const r=await fetch('lazy.js');return r.ok&&await r.text()==='lazy asset available';}catch(e){return false;}}")
        context.close()
        return {'unusedShellRepaired': restored, 'offlineUnusedAssetWorks': lazy,
                'concurrentRepairsDeduplicated': fixture.requests['/lazy.js'] == 1}
    finally:
        fixture.close()


def scope_case(browser):
    fixture = Fixture()
    try:
        context, page = start(browser, fixture)
        page.evaluate("async()=>{const c=await caches.open('wordbook-orphaned-old');await c.put(new URL('dynamic.js',location.href),new Response('stale dynamic asset'));}")
        value = page.evaluate("async()=>await(await fetch('dynamic.js')).text()")
        context.close()
        return {'ignoresOrphanedCache': value == 'fresh dynamic asset'}
    finally:
        fixture.close()


def no_store_case(browser):
    fixture = Fixture()
    try:
        context, page = start(browser, fixture)
        value = page.evaluate("async()=>await(await fetch('dynamic.js',{cache:'no-store'})).text()")
        for index in range(3):
            page.evaluate("async n=>await(await fetch('index.html?_v='+n,{cache:'no-store'})).text()", index)
            page.goto(fixture.url + '?visit=' + str(index), wait_until='load')
        page.wait_for_timeout(100)
        keys = page.evaluate("async()=>(await(await caches.open('wordbook-pwa-current')).keys()).map(r=>r.url)")
        context.close()
        return {'noStoreUsesNetwork': value == 'fresh dynamic asset',
                'noStoreRequestsNotCached': not any('dynamic.js' in key or '_v=' in key for key in keys),
                'navigationQueriesNotAccumulated': not any('visit=' in key for key in keys)}
    finally:
        fixture.close()


def main():
    assert re.search(r"const RELEASE='([^']+)'", SOURCE)[1] == re.search(r"const APP_VERSION='([^']+)'", INDEX)[1]
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(executable_path='/usr/bin/chromium', headless=True,
                                              args=['--no-sandbox', '--disable-dev-shm-usage'])
        results = {'failedUpgrade': upgrade_case(browser), 'versionedUpgrade': versioned_upgrade_case(browser),
                   'stagedPage': staged_page_case(browser), 'clickBeforeActivation': update_button_case(browser, True),
                   'clickAfterActivationOffline': update_button_case(browser, False),
                   'updateDiscovery': update_discovery_case(browser),
                   'slowNavigation': slow_navigation_case(browser),
                   'coldVersionedBoot': cold_boot_case(browser), 'temporary503': html_case(browser),
                   'cacheRecovery': recovery_case(browser), 'cacheScope': scope_case(browser),
                   'requestPolicy': no_store_case(browser)}
        browser.close()
    print(json.dumps(results, ensure_ascii=False, indent=2), flush=True)
    checks = [value for case in results.values() for value in case.values() if isinstance(value, bool)]
    assert all(checks), 'Service-worker recovery or request policy regression'


if __name__ == '__main__':
    main()
