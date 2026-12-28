"""Measure built route loading and exercise recovery with the isolated Demo House."""

import http.client
import json
import re
import unittest
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright

from browser_common import BASE, launch, screenshot_dir


INGRESS = "/api/hassio_ingress/test-ingress/"
COLD_EXCLUSIONS = {
    "assistant", "areas-page", "buttons", "floor-plan", "guide-room", "home-whole-house-guide",
    "room-audit", "rooms-overview", "settings-ai", "settings-page",
}
DRAWING = {
    "format": "neonplan3d",
    "version": 1,
    "building": {
        "version": 1,
        "floors": [{
            "id": "sample-floor",
            "name": "Sample floor",
            "rooms": [
                {"id": "west", "name": "Map living room", "area_id": "living_room", "points": [[0, 0], [3, 0], [3, 3], [0, 3]]},
                {"id": "east", "name": "Map bedroom", "area_id": "bedroom", "points": [[3, 0], [6, 0], [6, 3], [3, 3]]},
            ],
            "openings": [],
            "furniture": [],
        }],
    },
}


ASSETS = Path(__file__).resolve().parents[1] / "dist" / "web" / "assets"


def chunk_name(path):
    file = path.rsplit("/", 1)[-1]
    name = re.sub(r"-[a-zA-Z0-9_-]{8}\.js$", "", file)
    # The shared room rules (shared/guide.ts) build into a chunk of the same name as the Guide page.
    if name == "guide" and file.endswith(".js") and "Whole-house guide" not in (ASSETS / file).read_text(encoding="utf-8"):
        return "shared-guide"
    return name


class RouteLoadingBrowser(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        address = urlsplit(BASE)
        if (
            address.scheme != "http"
            or address.hostname not in {"localhost", "127.0.0.1", "::1"}
            or address.path not in {"", "/"}
            or address.username is not None
            or address.query
            or address.fragment
        ):
            raise RuntimeError("Use the isolated loopback Demo House")
        cls.origin = f"{address.scheme}://{address.netloc}"
        connection = http.client.HTTPConnection(address.hostname, address.port, timeout=15)
        try:
            connection.request("GET", "/api/hierarchy")
            response = connection.getresponse()
            if response.status != 200 or json.load(response).get("hierarchy", {}).get("home", {}).get("name") != "Demo House":
                raise RuntimeError("Use the isolated loopback Demo House")
        finally:
            connection.close()
        cls.playwright = sync_playwright().start()
        cls.browser = launch(cls.playwright)

    @classmethod
    def tearDownClass(cls):
        cls.browser.close()
        cls.playwright.stop()

    def open_browser(self, width, ingress=False):
        context = self.browser.new_context(viewport={"width": width, "height": 900}, color_scheme="dark", service_workers="block")
        self.addCleanup(context.close)
        self.blocked = []
        self.errors = []
        self.requests = []
        self.missing_buttons = False
        self.missing_requests = []
        self.root = self.origin + (INGRESS if ingress else "/")
        page = context.new_page()
        page.on("pageerror", lambda error: self.errors.append(str(error)))

        def guarded(route):
            request = route.request
            url = urlsplit(request.url)
            if not request.url.startswith(self.root) or request.method not in {"GET", "HEAD"}:
                self.blocked.append(f"{request.method} {request.url}")
                route.abort()
                return
            self.requests.append(url.path)
            if self.missing_buttons and chunk_name(url.path) == "buttons" and url.path.endswith(".js"):
                self.missing_requests.append(url.path)
                route.fulfill(status=404, content_type="text/plain", body="Simulated missing file from an older app build")
            elif ingress:
                suffix = request.url.removeprefix(self.root)
                route.fulfill(response=route.fetch(url=f"{self.origin}/{suffix}", max_redirects=0))
            else:
                route.continue_()

        context.route("**/*", guarded)
        return page

    def chunks(self):
        return {chunk_name(path) for path in self.requests if "/assets/" in path and path.endswith(".js")}

    def expect_clean(self):
        self.assertEqual(self.blocked, [])
        self.assertEqual(self.errors, [])

    def check_cold_home(self, width, screenshot):
        page = self.open_browser(width)
        page.goto(self.root + "#guide", wait_until="networkidle")
        expect(page.get_by_role("heading", name="Overview", exact=True)).to_be_visible()
        expect(page.get_by_role("heading", name="Rooms", exact=True)).to_be_visible()
        self.assertIn("guide", self.chunks())
        self.assertFalse(COLD_EXCLUSIONS & self.chunks(), COLD_EXCLUSIONS & self.chunks())
        timings = page.evaluate("""() => performance.getEntriesByType('resource').flatMap(entry => {
            const path = new URL(entry.name).pathname;
            return path.includes('/assets/') && path.endsWith('.js') ? [[path, entry.decodedBodySize, entry.encodedBodySize]] : [];
        })""")
        sizes = {path: (decoded, encoded) for path, decoded, encoded in timings}
        self.assertEqual({chunk_name(path) for path in sizes}, self.chunks())
        decoded = sum(size[0] for size in sizes.values())
        encoded = sum(size[1] for size in sizes.values())
        largest = max(size[0] for size in sizes.values())
        print(f"\nCold Home at {width}px: {len(sizes)} JS files, {decoded:,} decoded bytes, {encoded:,} encoded bytes, largest {largest:,} bytes", flush=True)
        self.assertTrue(all(size[0] > 0 for size in sizes.values()), sizes)
        self.assertLess(decoded, 800_000)
        self.assertLess(largest, 500_000)
        page.screenshot(path=str(screenshot_dir() / screenshot))
        page.get_by_text("Whole-house guide", exact=True).click()
        expect(page.get_by_role("heading", name="Automation ideas")).to_be_visible()
        self.assertIn("home-whole-house-guide", self.chunks())
        self.expect_clean()

    def test_cold_home_desktop(self):
        self.check_cold_home(1440, "route-loading-home-desktop.png")

    def test_cold_home_phone(self):
        self.check_cold_home(390, "route-loading-home-phone.png")

    def test_missing_chunk_keeps_navigation_and_import_then_explicit_reload_recovers(self):
        page = self.open_browser(390)
        page.goto(self.root + "#rooms", wait_until="networkidle")
        expect(page.get_by_role("group", name="Rooms view")).to_be_visible()
        self.assertIn("rooms-overview", self.chunks())
        self.assertNotIn("guide", self.chunks())
        self.assertNotIn("floor-plan", self.chunks())
        page.get_by_role("button", name="Floor plan", exact=True).click()
        plan = page.get_by_role("region", name="Floor plan", exact=True)
        expect(plan).to_be_focused()
        self.assertIn("floor-plan", self.chunks())
        plan.get_by_label("Import NeonPlan JSON").set_input_files({
            "name": "sample-plan.json", "mimeType": "application/json", "buffer": json.dumps(DRAWING).encode(),
        })
        room = plan.get_by_role("button", name="Map bedroom", exact=True)
        room.click()
        expect(room).to_have_attribute("aria-pressed", "true")
        plan.get_by_role("button", name="Open room", exact=True).click()
        expect(page).to_have_url(self.root + "#guide/bedroom")
        page.get_by_role("button", name="Back to floor plan", exact=True).click()
        expect(plan).to_be_focused()
        expect(room).to_have_attribute("aria-pressed", "true")
        page.evaluate("window.testRouteDocument = 'original'")
        self.assertNotIn("buttons", self.chunks())

        self.missing_buttons = True
        page.evaluate("location.hash = '#automations/buttons'")
        failure = page.get_by_role("alert").filter(has_text="Couldn’t open button mappings.")
        expect(failure).to_be_visible()
        expect(failure.get_by_role("button", name="Try again")).to_be_visible()
        expect(failure.get_by_role("button", name="Reload app")).to_be_visible()
        self.assertEqual(len(self.missing_requests), 1)
        self.assertEqual(page.evaluate("window.testRouteDocument"), "original")
        page.screenshot(path=str(screenshot_dir() / "route-loading-missing-phone.png"))

        page.evaluate("location.hash = '#rooms'")
        expect(room).to_have_attribute("aria-pressed", "true")
        expect(room).to_be_visible()
        expect(failure).to_have_count(0)
        page.evaluate("location.hash = '#automations/buttons'")
        expect(failure).to_be_visible()
        self.assertEqual(page.evaluate("window.testRouteDocument"), "original")
        self.missing_buttons = False
        failure.get_by_role("button", name="Reload app").click()
        expect(page.get_by_role("complementary", name="Button controls")).to_be_visible()
        expect(page).to_have_url(self.root + "#automations/buttons")
        self.assertIsNone(page.evaluate("window.testRouteDocument"))
        self.expect_clean()

    def test_ingress_relative_settings_deep_link_focus(self):
        page = self.open_browser(1440, ingress=True)
        page.goto(self.root + "#settings/ai/jev", wait_until="networkidle")
        expect(page.get_by_role("heading", name="Settings", exact=True)).to_be_visible()
        expect(page.get_by_role("region", name="Jev decisions")).to_be_focused()
        self.assertTrue({"settings-page", "settings-ai"}.issubset(self.chunks()))
        self.assertFalse({"guide", "buttons", "floor-plan", "rooms-overview"} & self.chunks())
        self.assertIn(INGRESS + "api/settings/jev", self.requests)
        self.expect_clean()


if __name__ == "__main__":
    unittest.main(verbosity=2)
