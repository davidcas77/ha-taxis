"""Render taxis/branding/*.svg to the app store's taxis/icon.png and taxis/logo.png.

The browser is the one scripts/browser_common.py launches (CHROMIUM_PATH, or
Playwright's own). The word in the logo uses a system font, so look at the PNG
after rendering it on another machine.
"""
from playwright.sync_api import sync_playwright

from browser_common import REPO_ROOT, launch

SIZES = {"icon": (128, 128), "logo": (250, 100)}

with sync_playwright() as playwright:
    browser = launch(playwright)
    for name, (width, height) in SIZES.items():
        page = browser.new_page(viewport={"width": width, "height": height})
        page.goto((REPO_ROOT / "taxis" / "branding" / f"{name}.svg").as_uri())
        page.screenshot(path=str(REPO_ROOT / "taxis" / f"{name}.png"), omit_background=True)
        page.close()
    browser.close()
