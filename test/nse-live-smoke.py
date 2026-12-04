#!/usr/bin/env python3
"""Run the real NSE archive and parser smoke test inside Chromium."""
import json
import os
import subprocess
import sys
import time
import urllib.error
import urllib.request
from playwright.sync_api import sync_playwright

PORT = 8735
BASE = f"http://127.0.0.1:{PORT}"
TRADE_DATE = os.environ.get("NSE_TEST_DATE", "2026-12-03")


def wait_for_server(process):
    for _ in range(60):
        if process.poll() is not None:
            raise RuntimeError("Vite server exited before becoming ready.")
        try:
            with urllib.request.urlopen(BASE, timeout=2):
                return
        except (urllib.error.URLError, TimeoutError):
            time.sleep(1)
    raise TimeoutError("Vite server did not become ready.")


def main():
    server = subprocess.Popen(
        ["npm", "run", "dev", "--", "--host", "127.0.0.1", "--port", str(PORT), "--strictPort"],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    try:
        wait_for_server(server)
        with sync_playwright() as playwright:
            browser = playwright.chromium.launch()
            page = browser.new_page()
            page.goto(BASE, wait_until="domcontentloaded")
            result = page.evaluate(
                """async (date) => {
                  const probe = await import('/test/nse-live-smoke.ts');
                  return await probe.runLiveNseSmoke(date);
                }""",
                TRADE_DATE,
            )
            print(json.dumps(result, indent=2))
            browser.close()
    finally:
        server.terminate()
        try:
            server.wait(timeout=10)
        except subprocess.TimeoutExpired:
            server.kill()
            server.wait()


if __name__ == "__main__":
    main()
