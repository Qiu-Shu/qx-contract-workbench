"""Exercise case browsing and binding confirmation on a fresh synthetic Harness profile."""
import json
import os
from pathlib import Path
import subprocess
import sys

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parent


def check(page, runtime, cases):
    page.route('**/*', lambda r: r.continue_() if r.request.url.startswith(
        ('http://127.0.0.1:', 'data:', 'blob:')) else r.abort())
    page.route('**/api/qx-account/balance*', lambda r: r.fulfill(json={'status': 'unavailable', 'balances': []}))
    page.goto(runtime['url'], wait_until='domcontentloaded')
    button = lambda name: page.get_by_role('button', name=name, exact=True)
    button('开始使用').click(timeout=30000)
    button('新建合同审查对话').click()
    page.wait_for_function('() => !!document.documentElement.dataset.qxSessionId')
    session = page.locator('html').get_attribute('data-qx-session-id')
    url = runtime['url'].split('/?')[0] + '/api/qx-layered/'
    headers = {'x-qx-layered': '1'}

    def request(name, data=None):
        response = (page.request.get(url + name, headers=headers) if data is None
                    else page.request.post(url + name, headers=headers, data=data))
        assert response.ok, (name, response.status, response.text()[:200])
        return response.json()

    def current():
        return request('state?sessionId=' + session)['binding']['project']

    a, b = cases
    current()
    request('project', {'id': a['id'], 'title': a['title']})
    change = {'session': session, 'project': a['id']}
    preview = request('bind-preview', change)
    request('bind', {**change, **{key: preview[key] for key in ('expectedProject', 'revision', 'confirmation')}})
    assert current() == a['id']
    button('其他功能').click()
    button('知识库').click()
    button('管理').click()
    panel = page.get_by_role('dialog', name='知识管理')
    panel.get_by_text('复用已有案件与资料', exact=True).click()
    panel.get_by_role('button', name='选择已有案件', exact=True).click()
    panel.get_by_role('button', name=b['title'], exact=True).click()
    expect(panel.get_by_text('已打开案件索引', exact=False)).to_be_visible()
    assert current() == a['id']
    panel.get_by_text('项目与对话归属', exact=True).click()
    owner = panel.get_by_label('待绑定对话', exact=True)
    owner.select_option(session)
    bind = panel.get_by_role('button', name='绑定到所选项目', exact=True)
    bind.focus()
    expect(bind).to_be_focused()
    bind.scroll_into_view_if_needed()
    expect(bind).to_be_in_viewport()
    page.screenshot(path=str(Path(runtime['data']) / 'case-binding.png'))
    prompts = []

    def answer(dialog):
        prompts.append(dialog.message)
        dialog.dismiss() if len(prompts) == 1 else dialog.accept()

    page.on('dialog', answer)
    with page.expect_response('**/api/qx-layered/bind-preview'):
        bind.press('Enter')
    expect(bind).to_be_enabled()
    assert current() == a['id']
    with page.expect_response('**/api/qx-layered/bind') as response:
        bind.click()
    assert response.value.ok and current() == b['id']
    assert len(prompts) == 2 and all(a['title'] in msg and b['title'] in msg and '复核' in msg for msg in prompts)
    undo = panel.get_by_role('button', name='撤销最近归属调整')
    expect(undo).to_be_visible()
    owner.select_option('')
    expect(undo).to_have_count(0)
    owner.select_option(session)
    undo.click()
    expect(panel.get_by_text('已撤销归属调整', exact=False)).to_be_visible()
    assert current() == a['id']


if __name__ == '__main__':
    host = subprocess.Popen(['node', str(ROOT / 'contract-compare-smoke.cjs')],
                            stdout=subprocess.PIPE, creationflags=subprocess.CREATE_NO_WINDOW)
    try:
        runtime = json.loads(host.stdout.readline())
        code = Path(os.environ['QX_TEST_APP']) if runtime['packaged'] else ROOT.parent
        sys.path.insert(0, str(code / 'bridge'))
        os.environ['QX_LEGACY_ROOT'] = str(code / 'legacy')
        from store import MaterialStore
        from business_store import CaseStore
        db = CaseStore(MaterialStore(Path(runtime['workspace'])))
        cases = [db.create('虚构验收甲案'), db.create('虚构验收乙案')]
        with sync_playwright() as p:
            browser = p.chromium.launch(executable_path='C:/Program Files/Google/Chrome/Application/chrome.exe')
            page = browser.new_page(locale='zh-CN', viewport={'width': 1120, 'height': 800})
            try:
                check(page, runtime, cases)
            except Exception:
                page.screenshot(path=str(Path(runtime['data']) / 'failure.png'))
                raise
            finally:
                browser.close()
        print(json.dumps({'passed': True, 'evidence': runtime['data'], 'packaged': runtime['packaged']}, ensure_ascii=False))
    finally:
        if host.poll() is None:
            subprocess.run(['taskkill', '/pid', str(host.pid), '/t', '/f'], capture_output=True, check=True)
