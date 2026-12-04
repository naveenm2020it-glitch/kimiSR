#!/usr/bin/env python3
"""E2E browser test: serves dist/, stubs the free CORS proxies with synthetic
NSE bhavcopy data, and drives the whole user flow."""
import re
import subprocess
import sys
import time
from playwright.sync_api import sync_playwright

PORT = 8734
BASE = f"http://localhost:{PORT}"


def synth_csv(ymd: str) -> str:
    y, m, d = int(ymd[:4]), int(ymd[4:6]), int(ymd[6:8])
    base = 26000 + ((y * 372 + m * 31 + d) % 12) * 50
    prev = base - 60
    rows = ["TradDt|Sgmt|Src|FinInstrmTp|FinInstrmId|TckrSymb|XpryDt|StrkPric|OptnTp|OpnPric|HghPric|LwrPric|ClsPric|LastPric|PrvsClsgPric|OpnIntrst|ChngInOpnIntrst|TtlTradgVol|TtlTrfVal"]
    expiry = f"{y}-{m:02d}-{(d // 7) * 7 + 7:02d}"
    rows.append(f"{ymd[:4]}-{ymd[4:6]}-{ymd[6:8]}|FO|NSE|IDF|1|NIFTY|{expiry}|0|XX|{prev}|{base+40}|{base-50}|{base}|{base}|{prev}|120000|6000|220000|1100000")
    for k in range(base - 500, base + 501, 50):
        dist = abs(k - base)
        ce_oi = max(500, 150000 - dist * 260 + (30000 if k % 100 == 0 else 0))
        pe_oi = max(500, 140000 - dist * 240 + (26000 if k % 100 == 50 else 0))
        ce_chg = (14000 if k % 100 == 0 else -4000) + (base - k) // 8
        pe_chg = (13000 if k % 100 == 50 else -3500) + (k - base) // 8
        ce_vol = max(300, 70000 - dist * 90)
        pe_vol = max(300, 65000 - dist * 85)
        iso = f"{ymd[:4]}-{ymd[4:6]}-{ymd[6:8]}"
        rows.append(f"{iso}|FO|NSE|IDO|2|NIFTY|{expiry}|{k}|CE|10|20|5|12|12|11|{ce_oi}|{ce_chg}|{ce_vol}|50000")
        rows.append(f"{iso}|FO|NSE|IDO|3|NIFTY|{expiry}|{k}|PE|10|20|5|12|12|11|{pe_oi}|{pe_chg}|{pe_vol}|50000")
    return "\n".join(rows)


def main():
    server = subprocess.Popen(
        [sys.executable, "-m", "http.server", str(PORT), "--directory", "dist"],
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
    )
    errors = []
    try:
        with sync_playwright() as pw:
            browser = pw.chromium.launch()
            page = browser.new_page(viewport={"width": 1440, "height": 900})
            page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
            page.on("pageerror", lambda e: errors.append(str(e)))

            def handle_route(route):
                url = route.request.url
                if any(h in url for h in ("corsproxy.io", "allorigins", "codetabs")):
                    m = re.search(r"BhavCopy_NSE_FO_0_0_0_(\d{8})", url)
                    if m:
                        return route.fulfill(status=200, content_type="text/plain", body=synth_csv(m.group(1)))
                    return route.fulfill(status=404, body="not found")
                return route.continue_()

            page.route("**/*", handle_route)
            page.goto(BASE, wait_until="networkidle")
            page.wait_for_timeout(800)

            assert page.locator("h1").inner_text().strip().upper().startswith("NSE"), "header missing"

            # Step 1: download NSE report for default date
            page.get_by_role("button", name=re.compile("Download NSE report")).click()
            page.wait_for_selector("text=Official NSE F&O bhavcopy loaded", timeout=20000)

            # Step 2: expiry auto-selected with nearest
            expiry_sel = page.locator("select").nth(1)
            assert expiry_sel.input_value() != "", "expiry not auto-selected"
            print("expiry auto-selected:", expiry_sel.input_value())

            # Step 3: generate levels
            page.get_by_role("button", name="Generate S/R levels").click()
            page.wait_for_selector("text=pts away", timeout=20000)
            cards = page.locator("text=pts away")
            assert cards.count() == 4, f"expected 4 level cards, got {cards.count()}"
            page.screenshot(path="/tmp/e2e_results.png", full_page=False)
            print("4 level cards rendered")

            # Model & backtest tab: run short autonomous backtest (30 days)
            page.get_by_role("tab", name="Model").click()
            page.locator("select").nth(2).select_option("30")
            page.get_by_role("button", name="Run backtest").click()
            page.wait_for_selector("text=Autonomous backtest", timeout=5000)
            page.wait_for_selector("td:has-text('Logistic regression')", timeout=60000)
            assert page.locator("text=SELECTED").count() >= 1 or page.locator("text=selected").count() >= 1, "no validation-selected model shown"
            page.screenshot(path="/tmp/e2e_backtest.png")
            print("backtest finished, model comparison shown")

            # Re-analyze so the ML-scored report is stored
            page.get_by_role("tab", name="NSE files").click()
            page.get_by_role("button", name=re.compile("Download NSE report")).click()
            page.wait_for_selector("text=from your local storage", timeout=20000)
            page.get_by_role("button", name="Generate S/R levels").click()
            page.wait_for_selector("text=levels for", timeout=20000)

            # My reports: view + delete
            page.get_by_role("tab", name="My reports").click()
            page.wait_for_selector("li:has-text('SR-NIFTY')", timeout=10000)
            page.screenshot(path="/tmp/e2e_reports.png")
            page.locator("button[title='View / hide']").first.click()
            page.wait_for_selector("pre", timeout=5000)
            print("report view OK, reports stored:", page.locator("li:has-text('SR-NIFTY')").count())
            page.locator("button[title='Delete']").first.click()
            page.wait_for_timeout(500)

            # NSE files: save-to-device + delete
            page.get_by_role("tab", name="NSE files").click()
            n_files = page.locator("ul li").count()
            assert n_files >= 1, "no downloaded files listed"
            with page.expect_download() as dl:
                page.locator("button[title='Save to device']").first.click()
            download = dl.value
            assert "BhavCopy" in download.suggested_filename, download.suggested_filename
            print("save-to-device OK:", download.suggested_filename)
            n_before = page.locator("ul li").count()
            page.locator("button[title='Delete']").first.click()
            page.wait_for_timeout(500)
            n_after = page.locator("ul li").count()
            assert n_after == n_before - 1, f"delete failed: {n_before} -> {n_after}"
            print("file delete OK")

            # mobile viewport check
            page.set_viewport_size({"width": 375, "height": 800})
            page.wait_for_timeout(600)
            page.screenshot(path="/tmp/e2e_mobile.png", full_page=False)
            overflow = page.evaluate("document.documentElement.scrollWidth > document.documentElement.clientWidth + 1")
            assert not overflow, "horizontal scroll on mobile"
            print("mobile viewport OK")

            browser.close()
    finally:
        server.terminate()

    real_errors = [e for e in errors if "favicon" not in e.lower()]
    if real_errors:
        print("CONSOLE ERRORS:", real_errors[:10])
        sys.exit(1)
    print("ALL E2E TESTS PASSED")


if __name__ == "__main__":
    main()
