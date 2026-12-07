# SPDX-License-Identifier: AGPL-3.0-or-later
# End-to-end test of app/dist/tachi-vault.html in headless Chrome (Playwright), opened via file://,
# against a throwaway local anvil prepared like tools/demo-local.mjs (no compiler). Public BIP-39
# test phrase only. Every request that is not file://, blob:, data: or http://127.0.0.1 is aborted
# and the test fails if any was attempted.
#
#   cd app && python3 -I test/e2e/e2e.py        (needs: node deps installed, built page, anvil)
import json, os, subprocess, sys, time, urllib.request
from playwright.sync_api import sync_playwright

APP = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
URL = "file://" + os.path.join(APP, "dist", "tachi-vault.html")
SHOTS = os.path.join(APP, "evidence", "screens")
os.makedirs(SHOTS, exist_ok=True)
PHRASE = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about"
RECIPIENT = "0x000000000000000000000000000000000000bEEF"
CAST = "/home/claude/quip/tools/foundry/cast"
results = []

def ok(cond, what):
    results.append((bool(cond), what))
    print(("PASS " if cond else "FAIL ") + what, flush=True)
    if not cond:
        raise SystemExit(1)

def rpc(url, method, params):
    assert url.startswith("http://127.0.0.1:")
    req = urllib.request.Request(url, data=json.dumps({"jsonrpc": "2.0", "id": 1, "method": method, "params": params}).encode(),
                                 headers={"content-type": "application/json"})
    j = json.load(urllib.request.urlopen(req, timeout=60))
    if "error" in j: raise RuntimeError(j["error"])
    return j["result"]

def wait_receipt(url, h):
    for _ in range(300):
        r = rpc(url, "eth_getTransactionReceipt", [h])
        if r: return r
        time.sleep(0.1)
    raise RuntimeError("no receipt")

def send_eth(url, frm, to, wei):
    h = rpc(url, "eth_sendTransaction", [{"from": frm, "to": to, "value": hex(wei), "gas": hex(100000)}])
    ok(wait_receipt(url, h)["status"] == "0x1", f"anvil account sent {wei / 1e18} ETH to {to}")

def shot(pg, name):
    pg.screenshot(path=os.path.join(SHOTS, name), full_page=True)
    print(f"     screenshot {name}", flush=True)

# ---------------------------------------------------------------- anvil
env = subprocess.Popen(["node", os.path.join(APP, "test", "anvil-env.mjs")], stdout=subprocess.PIPE, text=True, cwd=APP)
line = env.stdout.readline()
E = json.loads(line)
A = E["rpc"]; DEV = E["dev"]
print(f"anvil {A}  factory {E['factory']}  impl {E['impl']}", flush=True)

blocked = []
network_log = []   # every request the page attempted (anything not file:, blob:, data:)
def guard(route):
    u = route.request.url
    if not u.startswith(("file://", "blob:", "data:")): network_log.append(u)
    if u.startswith(("file://", "blob:", "data:", "http://127.0.0.1:")): route.continue_()
    else: blocked.append(u); route.abort()

def setup_page(ctx, override=True):
    pg = ctx.new_page()
    pg.set_viewport_size({"width": 820, "height": 1000})
    pg.on("pageerror", lambda e: print("     pageerror:", e, flush=True))
    pg.goto(URL)
    if override:
        pg.click("#advDetails > summary")
        pg.fill("#inRpc", A); pg.fill("#inChain", "31337"); pg.fill("#inFactory", E["factory"]); pg.fill("#inImpl", E["impl"]); pg.fill("#inExplorer", "")
        pg.click("#btnSaveAdv")
        pg.click("#advDetails > summary")
    return pg

def import_phrase(pg):
    pg.click("#tabImport")
    pg.fill("#taPhrase", PHRASE)
    t0 = time.time()
    pg.click("#btnImport")
    pg.wait_for_selector("#cellAddr", state="visible", timeout=120000)
    return time.time() - t0

def go_online(pg):
    pg.click("#btnRefresh")

def wait_text(pg, sel, needle, timeout=120):
    end = time.time() + timeout
    while time.time() < end:
        t = pg.text_content(sel) or ""
        if needle in t: return t
        time.sleep(0.2)
    raise AssertionError(f"timeout waiting for {needle!r} in {sel}; have {pg.text_content(sel)!r}")

def withdraw(pg, amount, expect_leaf):
    pg.fill("#inTo", RECIPIENT); pg.fill("#inAmount", amount)
    pg.click("#btnPrepare")
    pg.wait_for_selector("#prepBox", state="visible", timeout=60000)
    kv = pg.text_content("#prepKv")
    ok(f"One-time leaf{expect_leaf} (epoch 1" in kv, f"prepared withdrawal of {amount} ETH at leaf {expect_leaf}")

try:
    with sync_playwright() as p:
        b = p.chromium.launch(channel="chrome", headless=True)
        ctx = b.new_context(accept_downloads=True)
        ctx.route("**/*", guard)
        pg = setup_page(ctx, override=False)
        hdr = pg.text_content("#netbadge")
        ok("Base mainnet \u00b7 chain 8453 \u00b7 factory 0x5710\u2026" + "8cD4" in hdr, f"default header reads 'Base mainnet \u00b7 chain 8453 \u00b7 factory 0x5710\u20268cD4' ({hdr!r})")
        ok("0x5710765C207f1268298A5A71D1CC7E4b07ec8cD4" in pg.get_attribute("#facAddr", "title"), "full factory address available on hover (title)")
        pg.click("#facAddr")
        ok(pg.text_content("#facAddr") == "0x5710765C207f1268298A5A71D1CC7E4b07ec8cD4", "click on the factory shows the full address")
        shot(pg, "01-start-default-base.png")
        # network is opt-in: default Base config, import the phrase, derive the address: zero requests
        import_phrase(pg)
        time.sleep(3)
        base_addr = pg.text_content("#cellAddr").strip()
        ok(pg.is_visible("#onlineNote") and "sees your IP address and your vault address" in pg.text_content("#onlineNote"), "before going online the page shows the RPC privacy note")
        ok(network_log == [], f"default Base config: phrase import + key + address {base_addr} with ZERO requests attempted ({network_log})")
        shot(pg, "01b-default-base-address-no-requests.png")
        go_online(pg)
        time.sleep(2)
        ok(network_log and all(u.startswith("https://mainnet.base.org") for u in network_log) and len(blocked) == len(network_log),
           f"only after pressing 'Go online' the page tried the default RPC; the test aborted it before it left ({len(network_log)} attempt(s) to mainnet.base.org)")
        expected_blocked = len(blocked)
        network_log.clear()
        pg.close()

        pg = setup_page(ctx)
        hdr = pg.text_content("#netbadge")
        ok("Developer override" in hdr and "chain 31337" in hdr and E["factory"].lower() in pg.get_attribute("#facAddr", "title").lower(), "header shows the developer override, chain 31337 and the local factory")

        # ---- 1 + 2: phrase and address
        secs = import_phrase(pg)
        cell = pg.text_content("#cellAddr").strip()
        commit = pg.text_content("#kvCommit").strip()
        kt = pg.text_content("#kvTime")
        print(f"     keygen (budget 256, 2 wasm keygens) in browser: {kt}; click-to-address {secs:.2f}s", flush=True)
        pred = subprocess.check_output([CAST, "call", "--rpc-url", A, E["factory"], "predictCell(bytes32)(address)", commit], text=True).strip()
        ok(pred.lower() == cell.lower(), f"address shown by the page {cell} == factory.predictCell(commitment) on anvil")
        ok(network_log == [], "override config: address derived with zero requests before 'Go online'")
        go_online(pg)
        wait_text(pg, "#kvExists", "not created yet")
        shot(pg, "02-phrase-and-address.png")

        # ---- 3: fund the vault and the gas wallet
        send_eth(A, DEV, cell, 10**18)
        pg.click("#btnGwCreate")
        gw = pg.text_content("#gwAddr").strip()
        ok(gw.startswith("0x") and len(gw) == 42, f"gas wallet created {gw}")
        send_eth(A, DEV, gw, 5 * 10**16)
        pg.click("#btnRefresh")
        wait_text(pg, "#kvEth", "1 ETH")
        wait_text(pg, "#gwBal", "0.05 ETH")
        ok(True, "page shows 1 ETH in the not-yet-created vault and 0.05 ETH in the gas wallet")
        shot(pg, "03-funded.png")

        # ---- 4: create
        pg.click("#btnCreate")
        wait_text(pg, "#msg4", "Vault created at")
        wait_text(pg, "#kvState", "epoch 1, nonce 0, budget 256")
        ok(True, "createCell sent by the gas wallet; state() epoch 1, nonce 0, budget 256")
        shot(pg, "04-created.png")

        # ---- 5: two withdrawals with the gas wallet
        wait_text(pg, "#leafInfo", "Next one-time leaf: 1")
        withdraw(pg, "0.1", 1)
        shot(pg, "05a-prepared-leaf1.png")
        pg.click("#btnSign")
        t = wait_text(pg, "#sendBox", "(leaf 1,")
        ok("Paid 0.1 ETH" in t, "withdraw #1 receipt decoded as Withdrawn at leaf 1")
        shot(pg, "05b-withdrawn-leaf1.png")
        wait_text(pg, "#leafInfo", "Next one-time leaf: 2")
        withdraw(pg, "0.1", 2)
        pg.click("#btnSign")
        t = wait_text(pg, "#sendBox", "(leaf 2,")
        ok("Paid 0.1 ETH" in t, "withdraw #2 receipt decoded as Withdrawn at leaf 2")
        wait_text(pg, "#leafInfo", "Next one-time leaf: 3")
        shot(pg, "06-withdrawn-leaf2.png")

        # ---- reload: phrase gone (memory only), reservations survive, next leaf 3
        pg.reload()
        ok(not pg.is_visible("#phraseLoaded"), "after reload the phrase is gone (memory only by default)")
        ok("Developer override" in pg.text_content("#netbadge"), "after reload the developer settings persisted")
        import_phrase(pg)
        go_online(pg)
        t = wait_text(pg, "#leafInfo", "Next one-time leaf: 3")
        ok("highest used on-chain in this epoch: 2" in t and "highest recorded here: 2" in t, "after reload: next leaf 3, on-chain max 2, local max 2")
        rows = pg.locator("#resBody tr").count()
        ok(rows == 2, f"after reload the reservation table has {rows} rows (leaves 1 and 2)")
        ok(pg.locator("#resBody").text_content().count("used on-chain") == 2, "both reservations shown as used on-chain")
        shot(pg, "07-after-reload-next-leaf-3.png")

        # ---- second tab B prepares at leaf 3 (stale), tab A reserves leaf 3 for another message via copy mode
        pb = setup_page(ctx, override=False)  # same browser profile: same localStorage and settings
        import_phrase(pb)
        go_online(pb)
        wait_text(pb, "#leafInfo", "Next one-time leaf: 3")
        withdraw(pb, "0.07", 3)
        shot(pb, "08-tabB-prepared-leaf3.png")

        pg.check('input[name="sender"][value="copy"]')
        withdraw(pg, "0.05", 3)
        pg.click("#btnSign")
        pg.wait_for_selector("#sendBox pre.tx", timeout=60000)
        txj = json.loads(pg.text_content("#sendBox pre.tx"))
        ok(txj["to"].lower() == cell.lower() and txj["chainId"] == 31337 and txj["gas"] >= 900000, f"copy mode shows the transaction (to = vault, gas limit {txj['gas']})")
        shot(pg, "09-tabA-copy-transaction-leaf3.png")

        pb.click("#btnSign")
        t = wait_text(pb, "#msg5", "Refused")
        ok("leaf 3 is already reserved for a different message" in t, "tab B: a second, different message at reserved leaf 3 is REFUSED by the page before signing")
        shot(pb, "10-tabB-refused-reserved-leaf.png")

        # relay tab A's transaction from an unrelated anvil account, paste the hash back
        h = rpc(A, "eth_sendTransaction", [{"from": DEV, "to": txj["to"], "data": txj["data"], "value": txj["value"], "gas": hex(txj["gas"])}])
        pg.fill("#sendBox input", h)
        pg.click("#sendBox button:has-text('Follow')")
        t = wait_text(pg, "#sendBox", "(leaf 3,")
        ok("Paid 0.05 ETH" in t, "relayed copy-mode withdrawal decoded as Withdrawn at leaf 3")
        shot(pg, "11-tabA-relayed-withdrawn-leaf3.png")

        # tab B tries again now that leaf 3 is used on-chain
        pb.click("#btnSign")
        t = wait_text(pb, "#msg5", "leaf 3")
        ok("Refused" in t or "already used on-chain" in t, "tab B: the stale leaf-3 message is refused again after leaf 3 was used on-chain")
        pb.click("#btnRefresh")
        wait_text(pb, "#leafInfo", "Next one-time leaf: 4")
        ok(True, "tab B moves on to leaf 4 after refresh")
        pb.close()

        bal = int(rpc(A, "eth_getBalance", [RECIPIENT, "latest"]), 16)
        ok(bal == 25 * 10**16, f"recipient holds {bal / 1e18} ETH (0.1 + 0.1 + 0.05)")
        used = subprocess.check_output([CAST, "call", "--rpc-url", A, cell, "state()(bytes32,uint64,uint64,uint32,uint64)"], text=True).split()
        ok(used[2] == "3", f"on-chain nonce is {used[2]}")

        # export state
        with pg.expect_download() as dl:
            pg.click("#btnExport")
        path = os.path.join(APP, "evidence", "e2e_exported_state.json")
        dl.value.save_as(path)
        st = json.load(open(path))
        ok(st["format"] == "tachi-vault-reservations-v1" and sorted(r["leaf"] for r in st["reservations"]) == [1, 2, 3], "exported state has leaves 1, 2, 3")
        txt = open(path).read().lower()
        ok(PHRASE.split()[0] + " " + PHRASE.split()[1] not in txt and "privatekey" not in txt, "exported state contains no phrase and no private key")
        shot(pg, "12-final-tabA.png")

        # ---- new device: fresh browser profile, same phrase, no local history
        ctx2 = b.new_context(accept_downloads=True)
        ctx2.route("**/*", guard)
        pn = setup_page(ctx2)
        import_phrase(pn)
        go_online(pn)
        wait_text(pn, "#leafInfo", "Read the warning above")
        ok(pn.is_visible("#newDevice") and not pn.is_visible("#wForm"), "new device: warning shown, withdrawal form hidden until acknowledged")
        shot(pn, "13-new-device-warning.png")
        pn.check("#chkAck")
        t = wait_text(pn, "#leafInfo", "Next one-time leaf:")
        ok("Next one-time leaf: 8" in t, "new device after acknowledgement: next leaf = 1 + on-chain max 3 + margin 4 = 8")
        # importing the exported state clears the new-device condition
        pn.set_input_files("#inImport", path)
        wait_text(pn, "#msgRes", "Imported: 3 new")
        t = wait_text(pn, "#leafInfo", "Next one-time leaf: 4")
        ok(not pn.is_visible("#newDevice"), "after importing the state file: no warning, next leaf 4")
        shot(pn, "14-new-device-after-import.png")
        b.close()

    ok(len(blocked) == expected_blocked, f"no request left the machine; the only aborted attempts were the deliberate default-RPC check above ({blocked})")
finally:
    env.terminate()
    env.wait(timeout=10)

print(f"\nE2E SUMMARY: {sum(1 for r in results if r[0])}/{len(results)} checks passed")
