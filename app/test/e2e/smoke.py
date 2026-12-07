# Smoke: page loads from file://, override RPC to a dead loopback port, import the public test phrase,
# address appears. Every request that is not file:// or 127.0.0.1 is aborted and reported.
import sys, time
from playwright.sync_api import sync_playwright
URL = "file:///home/claude/tqv-page/app/dist/tachi-vault.html"
with sync_playwright() as p:
    b = p.chromium.launch(channel="chrome", headless=True)
    ctx = b.new_context()
    blocked = []
    def guard(route):
        u = route.request.url
        if u.startswith("file://") or u.startswith("http://127.0.0.1") or u.startswith("blob:") or u.startswith("data:"):
            route.continue_()
        else:
            blocked.append(u); route.abort()
    ctx.route("**/*", guard)
    pg = ctx.new_page()
    pg.set_viewport_size({"width": 390, "height": 844})
    logs = []
    pg.on("console", lambda m: logs.append(f"{m.type}: {m.text}"))
    pg.on("pageerror", lambda e: logs.append(f"pageerror: {e}"))
    reqlog = []
    pg.on("request", lambda r: reqlog.append(r.url) if not r.url.startswith(("file:", "blob:", "data:")) else None)
    pg.goto(URL)
    pg.click("#advDetails > summary")
    pg.fill("#inRpc", "http://127.0.0.1:9"); pg.fill("#inChain", "31337")
    pg.click("#btnSaveAdv")
    pg.click("#tabImport")
    pg.fill("#taPhrase", "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about")
    pg.click("#btnImport")
    pg.wait_for_selector("#cellAddr", state="visible", timeout=60000)
    print("addr", pg.inner_text("#cellAddr")); print("time", pg.text_content("#kvTime"))
    time.sleep(2); print("requests before Go online:", reqlog); pg.click("#btnRefresh"); time.sleep(2); print("msg3", pg.inner_text("#msg3"))
    import os; pg.screenshot(path=os.path.join(os.path.dirname(__file__), "..", "..", "evidence", "screens", "15-mobile-390px.png"), full_page=False)
    print("\n".join(logs[:20])); print("blocked", blocked)
    b.close()
