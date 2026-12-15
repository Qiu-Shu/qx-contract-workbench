"""Exercise the sidebar menu in an isolated Harness workspace, using synthetic data."""
import json
import os
from pathlib import Path
import subprocess
import sys

from playwright.sync_api import expect, sync_playwright


ROOT = Path(__file__).resolve().parent
FUNCTIONS = ['拓客内容', '功能组件', '本地法库', '知识库', '微信连接', '飞书连接']


def check(page, url, evidence):
    page.set_viewport_size({'width': 1100, 'height': 760})
    page.route('**/*', lambda r: r.continue_() if r.request.url.startswith(
        ('http://127.0.0.1:', 'data:', 'blob:')) else r.abort())
    page.route('**/api/qx-account/balance*', lambda r: r.fulfill(
        json={'status': 'unavailable', 'balances': []}))
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    page.goto(url, wait_until='domcontentloaded')
    start = page.get_by_role('button', name='开始使用', exact=True)
    trigger = page.get_by_role('button', name='其他功能', exact=True)
    # The first-run dialog loads independently of the footer in this fresh profile.
    start.click(timeout=30000)
    expect(page.locator('[role="presentation"] [class*="_mask_"]:visible')).to_have_count(0)
    expect(trigger).to_be_visible(timeout=15000)
    popup = page.get_by_role('group', name='其他功能', exact=True)
    item = lambda name: popup.get_by_role('button', name=name, exact=True)
    native = page.get_by_role('checkbox', name='原生电脑操作', exact=True)

    def closed():
        expect(trigger).to_have_attribute('aria-expanded', 'false')
        expect(popup).to_be_hidden()
        for name in FUNCTIONS:
            expect(page.get_by_role('button', name=name, exact=True)).to_be_hidden()

    def opened():
        expect(trigger).to_have_attribute('aria-expanded', 'true')
        expect(popup.get_by_role('button')).to_have_count(len(FUNCTIONS))
        for name in FUNCTIONS:
            expect(item(name)).to_have_text(name)
            expect(item(name)).to_be_enabled()

    def capture(name):
        # Keep the screenshot on the sidebar and its flyout, away from the empty chat.
        y = min(el['y'] for el in [trigger.bounding_box()] +
                ([popup.bounding_box()] if popup.is_visible() else []))
        top = max(0, int(y) - 20)
        page.screenshot(path=str(evidence / name),
                        clip={'x': 0, 'y': top, 'width': 295, 'height': 760 - top})

    def close_dialog(name):
        dialog = page.get_by_role('dialog', name=name, exact=True)
        expect(dialog).to_be_visible()
        expect(popup).to_be_hidden()
        page.keyboard.press('Escape')
        expect(dialog).to_be_hidden()
        expect(trigger).to_be_focused()
        closed()

    # Ensure both the optional content plugin and the rest of the workspace have loaded.
    expect(page.get_by_role('button', name='新建客户接待对话', exact=True)).to_be_visible()
    closed()
    capture('closed.png')
    trigger.hover()
    opened()
    box = item('飞书连接').bounding_box()
    page.mouse.move(box['x'] + box['width'] / 2, box['y'] + box['height'] / 2, steps=12)
    expect(item('飞书连接')).to_be_in_viewport()
    capture('open.png')
    page.mouse.move(1030, 50)
    closed()

    trigger.click()
    opened()
    page.mouse.move(1030, 50)
    # A click pins the menu past the hover exit delay.
    page.wait_for_timeout(500)
    expect(popup).to_be_visible()
    page.mouse.click(1030, 50)
    closed()

    trigger.click()
    opened()
    trigger.click()
    closed()
    trigger.focus()
    page.keyboard.press('Enter')
    opened()
    page.keyboard.press('Tab')
    expect(item(FUNCTIONS[0])).to_be_focused()
    page.keyboard.press('Enter')
    close_dialog(FUNCTIONS[0])

    page.keyboard.press('Enter')
    opened()
    page.keyboard.press('Escape')
    closed()
    expect(trigger).to_be_focused()

    for name in FUNCTIONS[1:]:
        trigger.click()
        item(name).click()
        if name == '功能组件':
            if sys.getwindowsversion().build >= 22000:
                expect(native).to_be_checked()
                native.click()
            expect(native).not_to_be_checked()
            expect(native).to_be_enabled()
        close_dialog(name)

    trigger.click()
    opened()
    page.get_by_role('button', name='收起侧边栏', exact=True).click()
    expect(page.locator('.qx-sidebar-account-compact')).to_be_visible()
    closed()
    page.set_viewport_size({'width': 680, 'height': 470})
    page.emulate_media(color_scheme='dark')
    expect(page.locator('body')).to_have_attribute('data-ds-dark-theme', '')
    # RC2 uses a drawer at this width. Open it via the same control as the user.
    expect(page.get_by_role('button', name='打开侧边栏', exact=True)).to_be_visible()
    page.keyboard.press('Control+Alt+b')
    expect(trigger).to_be_visible()
    trigger.click()
    opened()
    for name in FUNCTIONS:
        item(name).click(trial=True)
    bounds = popup.bounding_box()
    assert bounds['x'] >= 0 and bounds['y'] >= 0, bounds
    assert bounds['x'] + bounds['width'] <= 681 and bounds['y'] + bounds['height'] <= 471, bounds
    page.keyboard.press('Escape')
    closed()

    page.route('**/api/qx-content-watch/client.js', lambda r: r.abort())
    page.set_viewport_size({'width': 1100, 'height': 760})
    with page.expect_event('requestfailed', predicate=lambda request: request.url.endswith('/api/qx-content-watch/client.js')):
        page.reload(wait_until='domcontentloaded')
    previous_session = page.evaluate('document.documentElement.dataset.qxSessionId')
    page.get_by_role('button', name='新建客户接待对话', exact=True).click()
    page.wait_for_function('previous => document.documentElement.dataset.qxSessionId && '
                           'document.documentElement.dataset.qxSessionId !== previous', arg=previous_session)
    expect(page.get_by_role('region', name='客户接待业务引导', exact=True)).to_be_visible()
    for name in FUNCTIONS[1:]:
        trigger.click()
        expect(item('拓客内容')).to_be_disabled()
        item(name).click()
        if name == '功能组件':
            expect(native).not_to_be_checked()
        close_dialog(name)
    assert not errors, errors


if __name__ == '__main__':
    env = dict(os.environ)
    env.setdefault('QX_TEST_OUTPUT_ROOT', str(ROOT.parents[1] / '.local' / 'other-functions'))
    host = subprocess.Popen(['node', str(ROOT / 'contract-compare-smoke.cjs')], env=env,
                            stdout=subprocess.PIPE, creationflags=subprocess.CREATE_NO_WINDOW)
    try:
        runtime = json.loads(host.stdout.readline())
        with sync_playwright() as playwright:
            browser = playwright.chromium.launch(executable_path='C:/Program Files/Google/Chrome/Application/chrome.exe')
            check(browser.new_page(locale='zh-CN'), runtime['url'], Path(runtime['data']))
            browser.close()
        print(json.dumps({'dialogs': FUNCTIONS, 'evidence': runtime['data']}, ensure_ascii=False))
    finally:
        if host.poll() is None:
            subprocess.run(['taskkill', '/pid', str(host.pid), '/t', '/f'], capture_output=True, check=True)
