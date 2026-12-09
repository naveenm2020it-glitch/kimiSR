#!/usr/bin/env python3
"""E2E browser test: serves dist/, stubs the free CORS proxies with synthetic
NSE bhavcopy data, and drives the whole user flow."""
import calendar
import io
import json
import re
import subprocess
import sys
import zipfile
from datetime import date, timedelta
from playwright.sync_api import sync_playwright

PORT = 8734
BASE = f"http://localhost:{PORT}"


def next_tuesday(day: date) -> date:
    return day + timedelta(days=(1 - day.weekday()) % 7)


def last_tuesday(year: int, month: int) -> date:
    last_day = date(year, month, calendar.monthrange(year, month)[1])
    return last_day - timedelta(days=(last_day.weekday() - 1) % 7)


def next_monthly_expiry(day: date) -> date:
    expiry = last_tuesday(day.year, day.month)
    if expiry >= day:
        return expiry
    year, month = (day.year + 1, 1) if day.month == 12 else (day.year, day.month + 1)
    return last_tuesday(year, month)


def synth_csv(ymd: str) -> str:
    trade_day = date.fromisoformat(f"{ymd[:4]}-{ymd[4:6]}-{ymd[6:8]}")
    iso = trade_day.isoformat()
    base = 26000 + ((trade_day.year * 372 + trade_day.month * 31 + trade_day.day) % 12) * 50
    prev = base - 60
    option_expiry = next_tuesday(trade_day).isoformat()
    future_expiry = next_monthly_expiry(trade_day).isoformat()
    header = (
        "BizDt|Sgmt|Src|FinInstrmTp|FinInstrmId|ISIN|TckrSymb|XpryDt|"
        "FininstrmActlXpryDt|StrkPric|OptnTp|FinInstrmNm|OpnPric|HghPric|"
        "LwPric|ClsPric|LastPric|PrvsClsgPric|UndrlygPric|SttlmPric|"
        "OpnIntrst|ChngInOpnIntrst|TtlTradgVol|TtlTrfVal|TtlNbOfTxsExctd|"
        "SsnId|NewBrdLotQty|Rmks|Rsvd1|Rsvd2|Rsvd3|Rsvd4"
    )
    rows = [header]
    # Futures close is 20 points above the underlying; all OHLC values are valid.
    rows.append("|".join(map(str, [
        iso, "FO", "NSE", "IDF", 1, "", "NIFTY", future_expiry, future_expiry,
        "", "", "NIFTY FUT", base + 10, base + 60, base - 30, base + 20,
        base + 20, prev, base, base + 20, 120000, 6000, 220000, 1100000,
        1000, "1", 25, "", "", "", "", "",
    ])))
    for strike in range(base - 500, base + 501, 50):
        dist = abs(strike - base)
        ce_oi = max(500, 150000 - dist * 260 + (40000 if strike % 100 == 0 else 0))
        pe_oi = max(500, 140000 - dist * 240 + (35000 if strike % 100 == 50 else 0))
        ce_chg = (15000 if strike % 100 == 0 else -4000) + (base - strike) // 8
        pe_chg = (14000 if strike % 100 == 50 else -3500) + (strike - base) // 8
        ce_vol = max(300, 70000 - dist * 90)
        pe_vol = max(300, 65000 - dist * 85)
        for opt_type, oi, oi_change, volume in (
            ("CE", ce_oi, ce_chg, ce_vol),
            ("PE", pe_oi, pe_chg, pe_vol),
        ):
            rows.append("|".join(map(str, [
                iso, "FO", "NSE", "IDO", 2 if opt_type == "CE" else 3, "",
                "NIFTY", option_expiry, option_expiry, strike, opt_type,
                f"NIFTY {strike} {opt_type}", 10, 20, 5, 12, 12, 11, base, 12,
                oi, oi_change, volume, 50000, 400, "1", 25, "", "", "", "", "",
            ])))
    # Add a second listed expiry to prove Seller Footprint honours the
    # expiry chosen by the user instead of independently choosing the nearest.
    selected_expiry = "2026-12-15"
    trend_index = (trade_day - date(2026, 11, 20)).days
    premium = max(12, 82 - trend_index * 1.1)
    for strike in range(base - 500, base + 501, 50):
        dist = abs(strike - base)
        for opt_type in ("CE", "PE"):
            oi = max(10000, 130000 + trend_index * 3000 - dist * 30)
            volume = max(1000, 52000 - dist * 45)
            rows.append("|".join(map(str, [
                iso, "FO", "NSE", "IDO", 4 if opt_type == "CE" else 5, "",
                "NIFTY", selected_expiry, selected_expiry, strike, opt_type,
                f"NIFTY {strike} {opt_type}", premium + 1, premium + 2, premium - 2,
                premium, premium, premium + 1.5, base, premium,
                oi, 5000, volume, 50000, 400, "1", 25, "", "", "", "", "",
            ])))
    return "\n".join(rows)


def synth_zip(ymd: str) -> bytes:
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        archive.writestr("BhavCopy.csv", synth_csv(ymd))
    return buffer.getvalue()


def synth_contract_delta(date_iso: str, expiry_iso: str = "2026-12-15") -> str:
    trade_day = date.fromisoformat(date_iso)
    base = 26000 + ((trade_day.year * 372 + trade_day.month * 31 + trade_day.day) % 12) * 50
    rows = ["date,symbol,expiry,strike,optionType,deltaFactor"]
    for strike in range(base - 500, base + 501, 50):
        rows.append(f"{date_iso},NIFTY,{expiry_iso},{strike},CE,0.50")
        rows.append(f"{date_iso},NIFTY,{expiry_iso},{strike},PE,-0.50")
    return "\n".join(rows) + "\n"


def main():
    server = subprocess.Popen(
        [sys.executable, "-m", "http.server", str(PORT), "--directory", "dist"],
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
    )
    errors = []
    relay_requests = []
    proxy_requests = []
    proxy_matches = []
    try:
        with sync_playwright() as pw:
            browser = pw.chromium.launch()
            page = browser.new_page(viewport={"width": 1440, "height": 900})
            page.on("console", lambda m: errors.append(m.text + " @ " + str(m.location)) if m.type == "error" else None)
            page.on("pageerror", lambda e: errors.append(str(e)))
            page.on("response", lambda response: errors.append("HTTP " + str(response.status) + " " + response.url) if response.status >= 400 else None)

            def handle_route(route):
                url = route.request.url
                if "/api/nse/holiday-master" in url:
                    match = re.search(r"[?&]year=(\\d{4})", url)
                    if not match:
                        return route.fulfill(status=400, body="calendar year missing")
                    year = int(match.group(1))
                    holidays = {
                        2026: [
                            "15-Jan-2026", "26-Jan-2026", "03-Mar-2026", "26-Mar-2026",
                            "31-Mar-2026", "03-Apr-2026", "14-Apr-2026", "01-May-2026",
                            "28-May-2026", "26-Jun-2026", "14-Sep-2026", "02-Oct-2026",
                            "20-Oct-2026", "10-Nov-2026", "24-Nov-2026", "25-Dec-2026",
                            "08-Nov-2026",
                        ],
                    }
                    fo_rows = []
                    for value in holidays.get(year, []):
                        special = value == "08-Nov-2026"
                        fo_rows.append({
                            "tradingDate": value,
                            "weekDay": date.strptime(value, "%d-%b-%Y").strftime("%A") if hasattr(date, "strptime") else "",
                            "description": "Diwali Laxmi Pujan Special Trading" if special else "NSE F&O Holiday",
                        })
                    print("stubbed official NSE FO holiday calendar:", year, "rows:", len(fo_rows))
                    return route.fulfill(
                        status=200,
                        content_type="application/json",
                        headers={"Access-Control-Allow-Origin": "*"},
                        body=json.dumps({"year": year, "segment": "FO", "holidays": fo_rows, "source": "fixture"}),
                    )
                if "/api/nse/contract-delta" in url:
                    m = re.search(r"[?&]date=(\d{4}-\d{2}-\d{2})", url)
                    if not m:
                        return route.fulfill(status=400, body="selected date missing")
                    selected_date = m.group(1)
                    csv = synth_contract_delta(selected_date)
                    file_date = selected_date[8:10] + selected_date[5:7] + selected_date[:4]
                    print("stubbed exact-date Contract Delta:", selected_date, "for selected expiry 2026-12-15")
                    return route.fulfill(
                        status=200,
                        content_type="text/csv",
                        headers={
                            "Access-Control-Allow-Origin": "*",
                            "Access-Control-Expose-Headers": "Content-Disposition, X-NSE-Trade-Date",
                            "Content-Disposition": f'attachment; filename="Contract_Delta_{file_date}.csv"',
                            "X-NSE-Trade-Date": selected_date,
                        },
                        body=csv,
                    )
                if "kimi-sr-nse-relay.onrender.com/api/nse/bhavcopy" in url:
                    relay_requests.append(url)
                    m = re.search(r"[?&]date=(\d{4}-\d{2}-\d{2})", url)
                    if not m:
                        return route.fulfill(status=400, body="invalid date")
                    selected_day = date.fromisoformat(m.group(1))
                    ymd = m.group(1).replace("-", "")
                    if selected_day.weekday() >= 5 and selected_day.isoformat() != "2026-11-08":
                        print("stubbed NSE archive 404 for non-trading weekend:", selected_day.isoformat())
                        return route.fulfill(
                            status=404,
                            content_type="application/json",
                            headers={"Access-Control-Allow-Origin": "*"},
                            body='{"error":"No NSE F&O bhavcopy for this date","code":"NSE_ARCHIVE_NOT_FOUND"}',
                        )
                    if len(relay_requests) == 1:
                        blob = b"PK\\x03\\x04" + (b"corrupt relay payload " * 40)
                        print("first relay response is intentionally corrupt to verify proxy fallback")
                    else:
                        blob = synth_zip(ymd)
                    return route.fulfill(status=200, content_type="application/zip", headers={"Access-Control-Allow-Origin": "*"}, body=blob)
                if any(h in url for h in ("proxy.cors.dev", "allorigins", "codetabs")):
                    proxy_requests.append(url)
                    m = re.search(r"BhavCopy_NSE_FO_0_0_0_(\d{8})", url)
                    if m:
                        proxy_matches.append(m.group(1))
                        if len(proxy_matches) == 1:
                            blob = b"PK\\x03\\x04" + (b"corrupt archive payload " * 40)
                            print("first proxy intentionally returns a corrupt ZIP to verify fallback")
                        else:
                            blob = synth_zip(m.group(1))
                            print("stubbed valid NSE ZIP:", m.group(1), "bytes:", len(blob), "url:", url[:180])
                        return route.fulfill(status=200, content_type="application/zip", headers={"Access-Control-Allow-Origin": "*"}, body=blob)
                    print("unmatched proxy request:", url)
                    return route.fulfill(status=404, body="not found")
                return route.continue_()

            page.route("**/*", handle_route)
            page.goto(BASE, wait_until="networkidle")
            page.wait_for_timeout(800)

            service_worker = page.evaluate("fetch('./sw.js', { cache: 'no-store' }).then((r) => r.text())")
            assert "nse-app-shell-v2" in service_worker, "new network-first app-shell worker was not deployed"
            assert page.locator("h1").inner_text().strip().upper().startswith("NSE"), "header missing"
            manifest_href = page.locator('link[rel="manifest"]').get_attribute("href")
            assert manifest_href, "PWA manifest link missing"
            manifest = page.evaluate("(url) => fetch(url).then((response) => response.json())", manifest_href)
            assert manifest.get("start_url") == "./", f"unexpected PWA start_url: {manifest.get('start_url')}"
            assert manifest.get("scope") == "./", f"unexpected PWA scope: {manifest.get('scope')}"
            print("PWA manifest uses relative start URL and scope")

            # Step 1: download NSE report for default date
            page.get_by_role("button", name=re.compile("Download NSE report")).click()
            try:
                page.wait_for_selector("text=NSE F&O bhavcopy loaded", timeout=20000)
            except Exception:
                print("E2E download diagnostic body:", page.locator("body").inner_text()[:4000])
                print("E2E proxy requests:", proxy_requests)
                print("E2E proxy matched dates:", proxy_matches)
                print("E2E browser errors:", errors[:20])
                raise

            assert relay_requests, "the NSE relay was not attempted"
            assert proxy_requests, "proxy fallback was not exercised after the invalid relay response"
            assert len(proxy_matches) >= 1, f"proxy fallback did not request a dated NSE ZIP: {proxy_requests}"
            print("invalid relay ZIP was rejected; concurrent public fallback retrieved and validated the NSE ZIP")

            # Historical date selection is allowed; the official archive decides whether a date traded.
            date_input = page.locator('input[type="date"]')
            initial_date = date_input.input_value()
            date_input.fill("2026-11-28")
            assert date_input.input_value() == "2026-11-28", "historical date selection should be retained"
            page.wait_for_selector("text=not an NSE F&O trading session", timeout=20000)
            date_input.fill("2026-11-08")
            page.wait_for_selector("text=NSE F&O bhavcopy loaded", timeout=20000)
            assert date_input.input_value() == "2026-11-08", "official Muhurat Sunday session should auto-load"
            date_input.fill(initial_date)
            assert date_input.input_value() == initial_date, "valid selected date was not restored"
            page.wait_for_selector("text=NSE F&O bhavcopy loaded", timeout=20000)

            # Step 2: expiry auto-selected with nearest
            expiry_sel = page.locator("select").nth(1)
            assert expiry_sel.input_value() != "", "expiry not auto-selected"
            print("expiry auto-selected:", expiry_sel.input_value())

            # Seller Footprint UI integration: test a historical date and non-nearest expiry.
            seller_date = "2026-12-07"
            date_input.fill(seller_date)
            page.wait_for_selector("text=NSE F&O bhavcopy loaded", timeout=20000)
            expiry_sel = page.locator("select").nth(1)
            expiry_options = expiry_sel.locator("option").evaluate_all("(options) => options.map((option) => option.value)")
            assert "2026-12-15" in expiry_options, "selected-date expiry list did not include 15-Dec-2026"
            expiry_sel.select_option("2026-12-15")
            body_text = page.locator("body").inner_text()
            assert "Trading date: 2026-12-07" in body_text, "Seller Footprint did not display the selected date"
            assert "Expiry: 2026-12-15" in body_text, "Seller Footprint did not display the user-selected expiry"
            seller_button = page.get_by_role("button", name="Find seller footprint zones")
            assert seller_button.is_enabled(), "Seller Footprint should enable after date UDiFF and expiry are ready"
            seller_button.click()
            page.wait_for_selector("text=Signal date 2026-12-07", timeout=60000)
            body_text = page.locator("body").inner_text()
            assert "2026-12-15" in body_text, "seller engine ignored user-selected expiry"
            assert page.get_by_text("SUPPORT S1").count() == 1, "selected-date scan did not render support"
            assert page.get_by_text("RESISTANCE R1").count() == 1, "selected-date scan did not render resistance"
            session_lines = [line.strip() for line in body_text.splitlines() if line.strip().startswith("Sessions used:")]
            assert session_lines and session_lines[-1].endswith("2026-12-07"), "seller history did not end on selected date: " + repr(session_lines)
            print("Seller Footprint UI used selected date 2026-12-07 and expiry 2026-12-15; S/R zones rendered")

            # Restore the original date before testing the standard S/R engine.
            date_input.fill(initial_date)
            page.wait_for_selector("text=NSE F&O bhavcopy loaded", timeout=20000)
            expiry_sel = page.locator("select").nth(1)

            # Step 3: generate levels
            page.get_by_role("button", name="Generate S/R levels").click()
            page.wait_for_selector("text=pts away", timeout=20000)
            cards = page.locator("text=pts away")
            assert cards.count() == 4, f"expected 4 level cards, got {cards.count()}"
            page.screenshot(path="/tmp/e2e_results.png", full_page=False)
            print("4 level cards rendered")

            # Changing the source date must clear the previous report instead of showing stale levels.
            source_date = date_input.input_value()
            alternate_date = "2026-12-02" if source_date != "2026-12-02" else "2026-12-01"
            date_input.fill(alternate_date)
            assert page.locator("text=pts away").count() == 0, "old result remained visible after changing source date"
            date_input.fill(source_date)
            assert page.locator("text=pts away").count() == 0, "old result returned before re-analysis"
            page.get_by_role("button", name=re.compile("Download NSE report")).click()
            page.wait_for_selector("text=from your local storage", timeout=20000)
            page.get_by_role("button", name="Generate S/R levels").click()
            page.wait_for_selector("text=pts away", timeout=20000)
            assert f"Source data: " in page.locator("body").inner_text(), "source/target date context missing"
            print("changing source date clears stale levels; report shows source and target dates")

            # Model & backtest tab: run short autonomous backtest (30 days)
            page.get_by_role("tab", name="Model").click()
            page.locator("select").nth(2).select_option("30")
            page.get_by_role("button", name=re.compile("Run backtest")).click()
            page.wait_for_selector("text=Autonomous backtest", timeout=5000)
            page.wait_for_selector("text=Published rank vs nearest-level baseline", timeout=60000)
            for rank in ("S1", "S2", "R1", "R2"):
                assert page.locator("tr").filter(has_text=rank).count() >= 1, f"missing selected-rank result: {rank}"
            if page.locator("td:has-text('Logistic regression')").count():
                assert page.locator("text=selected").count() >= 1, "no validation-selected model shown"
                print("backtest finished with published-rank metrics and candidate model comparison")
            else:
                assert page.get_by_text("Model comparison was not run", exact=False).count() >= 1, "rank-only result did not explain why ML comparison was skipped"
                print("backtest finished with rank-only results; ML sample gate correctly held")
            page.screenshot(path="/tmp/e2e_backtest.png")

            # Re-analyze so the latest heuristic report is stored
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
            assert ("BhavCopy" in download.suggested_filename or "Contract_Delta" in download.suggested_filename), download.suggested_filename
            print("save-to-device OK:", download.suggested_filename)
            n_before = page.locator("ul li").count()
            page.locator("button[title='Delete']").first.click()
            page.wait_for_timeout(500)
            n_after = page.locator("ul li").count()
            assert n_after == n_before - 1, f"delete failed: {n_before} -> {n_after}"
            print("file delete OK")

            # Manual NSE ZIP import bypasses unreliable public CORS proxies and stays local.
            manual_date = proxy_matches[0]
            page.locator("#nse-manual-import").set_input_files({
                "name": "manual-nse.zip",
                "mimeType": "application/zip",
                "buffer": synth_zip(manual_date),
            })
            page.wait_for_selector("text=NSE-format bhavcopy imported locally", timeout=20000)
            page.get_by_role("button", name=re.compile("Download NSE report")).click()
            page.wait_for_selector("text=from your local storage", timeout=20000)
            print("manual NSE ZIP import and cache-first reload OK")
            page.get_by_role("button", name="Generate S/R levels").click()
            page.wait_for_selector("text=pts away", timeout=20000)
            print("analysis from manually imported NSE ZIP OK")

            # mobile viewport check
            page.set_viewport_size({"width": 375, "height": 800})
            page.wait_for_timeout(600)
            page.screenshot(path="/tmp/e2e_mobile.png", full_page=False)
            overflow = page.evaluate("document.documentElement.scrollWidth > document.documentElement.clientWidth + 1")
            assert not overflow, "horizontal scroll on mobile"
            print("mobile viewport OK")

            # Confirm that the installed PWA shell can reopen without a network connection.
            page.unroute("**/*", handle_route)
            page.wait_for_function("Boolean(navigator.serviceWorker && navigator.serviceWorker.controller)", timeout=20000)
            # Prime the network-first navigation cache after the worker takes control.
            page.reload(wait_until="domcontentloaded")
            page.context.set_offline(True)
            page.reload(wait_until="domcontentloaded")
            page.wait_for_selector("h1", timeout=10000)
            print("offline app-shell navigation OK")
            page.context.set_offline(False)

            browser.close()
    finally:
        server.terminate()

    def expected_archive_miss(message):
        return (
            "/api/nse/bhavcopy?date=" in message
            and ("HTTP 404 " in message or "404 (Not Found)" in message)
        )

    real_errors = [
        message for message in errors
        if "favicon" not in message.lower() and not expected_archive_miss(message)
    ]
    if real_errors:
        print("CONSOLE ERRORS:", real_errors[:10])
        sys.exit(1)
    print("ALL E2E TESTS PASSED")


if __name__ == "__main__":
    main()
