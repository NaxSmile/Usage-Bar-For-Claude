# End-to-end check: loads the unpacked extension in Chromium against a mocked claude.ai.
# Run: pip install playwright && playwright install chromium && python e2e.py ..
import json, os, sys, tempfile, datetime as dt
os.environ['PW_EXPERIMENTAL_SERVICE_WORKER_NETWORK_EVENTS'] = '1'
from playwright.sync_api import sync_playwright

ext = os.path.abspath(sys.argv[1])
ORG = '11111111-1111-4111-8111-111111111111'
CHAT = '22222222-2222-4222-8222-222222222222'
later = lambda h: (dt.datetime.now(dt.timezone.utc) + dt.timedelta(hours=h)).isoformat()
state = {'usage': {'five_hour': {'utilization': 72, 'resets_at': later(2.5)},
                   'seven_day': {'utilization': 12, 'resets_at': later(100)}}, 'status': 200}
calls = []
msg = lambda u, p, s, content, **kw: {'uuid': u, 'parent_message_uuid': p, 'sender': s, 'content': content, **kw}
T = lambda n: [{'type': 'text', 'text': 'x' * n}]
tree = {'current_leaf_message_uuid': 'b', 'chat_messages': [
    msg('a', 'root', 'human', T(4000), attachments=[{'extracted_content': 'y' * 8000}]),
    msg('old', 'a', 'assistant', T(999999)),  # retried reply, off the active branch
    msg('b', 'a', 'assistant', [{'type': 'thinking', 'thinking': 'z' * 90000}, *T(400),
        {'type': 'tool_use', 'input': 'q' * 398}, {'type': 'tool_result', 'content': T(1600)}])]}
PAGE = '''<!doctype html><html data-mode="light"><body style="margin:0;font-family:sans-serif">
<div style="max-width:720px;margin:460px auto 0"><fieldset style="border:0;padding:0"><div class="rounded-composer" id="box"
 style="border:1px solid #ccc;border-radius:16px;padding:16px"><div data-testid="chat-input" contenteditable="true">Reply to Claude</div></div></fieldset></div></body></html>'''

def handle(route):
    url = route.request.url
    calls.append(url)
    if url.endswith('/usage'):
        return route.fulfill(status=state['status'], json=state['usage'])
    if url.endswith('/completion'):
        return route.fulfill(body='done')
    if '/chat_conversations/' in url:
        return route.fulfill(json=tree)
    route.fulfill(content_type='text/html', body=PAGE)

with sync_playwright() as p:
    ctx = p.chromium.launch_persistent_context(tempfile.mkdtemp(), channel='chromium', headless=True,
        args=[f'--disable-extensions-except={ext}', f'--load-extension={ext}'], viewport={'width': 900, 'height': 600})
    ctx.route('https://claude.ai/**', handle)
    ctx.add_cookies([{'name': 'lastActiveOrg', 'value': ORG, 'url': 'https://claude.ai'}])
    sw = ctx.service_workers[0] if ctx.service_workers else ctx.wait_for_event('serviceworker')
    page = ctx.new_page()
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.goto(f'https://claude.ai/chat/{CHAT}')
    text = lambda i: page.evaluate(f"document.getElementById('usage-bar-for-claude').shadowRoot.getElementById('{i}').textContent")
    page.wait_for_timeout(3000)
    got = {i: text(i) for i in ['s5', 's7', 'sctx', 'scache', 'smsg', 'ttext', 'ttools', 'tfiles', 'errors']}
    print(got)
    assert got['s5'].startswith('5h · 2h') and got['s7'].startswith('7d · 4d')
    assert (got['ttext'], got['ttools'], got['tfiles']) == ('1.1k tok', '500 tok', '2k tok'), got
    assert got['sctx'] == '3.6k / 200k (2%)' and got['smsg'].startswith('2 msgs · ahead'), got
    assert got['scache'] == 'idle'
    assert any(u.endswith('/usage') for u in calls)

    reads = lambda: sum('tree=True' in u for u in calls)
    assert reads() == 1, calls
    page.evaluate(f"fetch('/api/organizations/{ORG}/chat_conversations/{CHAT}/completion', {{method:'POST'}}).then(r => r.text())")
    page.wait_for_timeout(3500)
    assert reads() == 2 and text('scache').startswith('4m'), (reads(), text('scache'))
    page.evaluate("document.body.insertAdjacentHTML('beforeend', '<div data-is-streaming=true id=st></div>')")
    page.wait_for_timeout(500)
    page.evaluate("document.getElementById('st').setAttribute('data-is-streaming', 'false')")
    page.wait_for_timeout(2500)
    assert reads() == 3, reads()

    # React re-render and SPA navigation must not duplicate the bar.
    page.evaluate("const b=document.getElementById('box'); b.replaceWith(b.cloneNode(true)); history.pushState({}, '', '/new')")
    page.wait_for_timeout(1500)
    assert page.locator('#usage-bar-for-claude').count() == 1
    assert page.evaluate("document.getElementById('usage-bar-for-claude').nextElementSibling.id") == 'box'
    assert text('sctx') == '–'
    page.evaluate(f"history.pushState({{}}, '', '/chat/{CHAT}')")
    page.wait_for_timeout(1500)

    page.locator('#usage-bar-for-claude #main').click()
    page.wait_for_timeout(500)
    page.screenshot(path='light.png')
    page.locator('#usage-bar-for-claude [data-ttl="3600"]').click()
    page.locator('#usage-bar-for-claude #limitbtn').click()
    page.locator('#usage-bar-for-claude #limit').fill('5000')
    page.locator('#usage-bar-for-claude #limit').press('Enter')
    page.wait_for_timeout(500)
    assert '/ 5k (72%)' in text('sctx'), text('sctx')
    page.evaluate("document.documentElement.dataset.mode='dark'; document.body.style.background='#1f1e1d'; document.body.style.color='#eee'")
    page.wait_for_timeout(1500)
    page.screenshot(path='dark.png')

    # Rate limit keeps the old numbers and marks them stale.
    state['status'] = 429
    page.wait_for_timeout(8000)
    page.locator('#usage-bar-for-claude #refresh').click()
    page.wait_for_timeout(1500)
    assert text('r5') == '72%' and 'stale' in text('sstale') and '429' in text('errors'), text('errors')

    # Free plan: null limits show N/A.
    state.update(status=200, usage={'five_hour': None, 'seven_day': None})
    sw.evaluate("chrome.storage.local.remove('usage')")
    page.wait_for_timeout(500)
    page.locator('#usage-bar-for-claude #refresh').click()
    page.wait_for_timeout(1500)
    assert (text('s5'), text('s7')) == ('5h · N/A', '7d · N/A'), (text('s5'), text('s7'))
    page.mouse.click(5, 5); page.wait_for_timeout(1200); page.screenshot(path='free.png')
    page.locator('#usage-bar-for-claude #collapse').click()
    page.wait_for_timeout(300)
    assert page.locator('#usage-bar-for-claude #sctx').is_hidden()
    assert not errors, errors
    print('ALL CHECKS PASSED')
    ctx.close()
