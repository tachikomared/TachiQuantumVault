# SPDX-License-Identifier: AGPL-3.0-or-later
# Network-less check, run inside `unshare -rn` (new network namespace; only loopback, brought up
# here with an ioctl). Confirms there is no route out, then opens the page via file://, sets the RPC
# to a dead loopback port, imports the public test phrase and reads the derived address.
#   unshare -rn python3 -I test/e2e/offline.py
import fcntl, os, socket, struct, sys, time
SIOCGIFFLAGS, SIOCSIFFLAGS, IFF_UP = 0x8913, 0x8914, 0x1
s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
ifr = struct.pack("16sH14s", b"lo", 0, b"\0" * 14)
flags = struct.unpack("16sH14s", fcntl.ioctl(s, SIOCGIFFLAGS, ifr))[1]
fcntl.ioctl(s, SIOCSIFFLAGS, struct.pack("16sH14s", b"lo", flags | IFF_UP, b"\0" * 14))
print("interfaces:", [n for _, n in socket.if_nameindex()])
try:
    socket.create_connection(("1.1.1.1", 443), timeout=3); print("UNEXPECTED: outbound connect worked"); sys.exit(1)
except OSError as e:
    print("outbound connect to 1.1.1.1:443 fails as expected:", e)
from playwright.sync_api import sync_playwright
APP = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
URL = "file://" + os.path.join(APP, "dist", "tachi-vault.html")
with sync_playwright() as p:
    b = p.chromium.launch(channel="chrome", headless=True, args=["--no-sandbox"])
    pg = b.new_page()
    errs = []
    pg.on("pageerror", lambda e: errs.append(str(e)))
    reqlog = []
    pg.on("request", lambda r: reqlog.append(r.url) if not r.url.startswith(("file:", "blob:", "data:")) else None)
    pg.goto(URL)
    pg.click("#advDetails > summary")
    pg.fill("#inRpc", "http://127.0.0.1:1"); pg.fill("#inChain", "8453")
    pg.click("#btnSaveAdv")
    print("header:", pg.text_content("#netbadge"))
    pg.click("#tabImport")
    pg.fill("#taPhrase", "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about")
    pg.click("#btnImport")
    pg.wait_for_selector("#cellAddr", state="visible", timeout=120000)
    print("derived vault address (Base 8453, Base factory):", pg.text_content("#cellAddr"))
    print("commitment:", pg.text_content("#kvCommit"))
    print("keygen:", pg.text_content("#kvTime"))
    time.sleep(1.5)
    print("requests before Go online:", reqlog)
    pg.click("#btnRefresh")
    time.sleep(1.5)
    print("RPC message:", pg.text_content("#msg3"))
    print("page errors:", errs)
    b.close()
print("OFFLINE CHECK DONE")
