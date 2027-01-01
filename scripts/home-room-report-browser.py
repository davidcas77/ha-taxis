"""Whole-home Rooms report checks against an isolated Demo House."""

import copy
import json
import re
import unittest
import urllib.request
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright

from browser_common import BASE, launch, screenshot_dir


ODD_NAME = "Spare <b data-room-probe>Wing</b>\n\u202eUpstairs\x1b[0m"


def demo_report_fixture(snapshot):
    body = copy.deepcopy(snapshot)
    h = body["hierarchy"]
    entity_shape = next(iter(h["entities"].values()))
    floor = {"id": "ground", "name": "Ground floor", "icon": None, "level": 0, "areaIds": []}
    h.update(entities={}, areas={}, devices={}, floors=[floor], looseAreaIds=[], unassignedEntityIds=[], configEntries={})
    for area_id, name in [("entry", "Entry"), ("studio", "Studio"), ("store", "Store"), ("spare", ODD_NAME)]:
        h["areas"][area_id] = {
            "id": area_id, "name": name, "floorId": floor["id"], "icon": None, "labels": [],
            "temperatureEntityId": None, "humidityEntityId": None, "deviceIds": [], "entityIds": [],
        }
        floor["areaIds"].append(area_id)

    def entity(entity_id, name, area, state, device_class=None):
        h["entities"][entity_id] = {
            **entity_shape, "entityId": entity_id, "name": name, "domain": entity_id.split(".")[0], "state": state,
            "unit": None, "deviceClass": device_class, "deviceId": None, "areaId": area, "ownAreaId": area,
            "areaFromEntity": False, "labels": [], "categories": {}, "categoryScope": None, "members": [],
            "maintenance": False, "disabled": False, "hidden": False, "disabledBy": None, "hiddenBy": None,
            "needsOwnName": False, "inRegistry": True, "platform": "demo", "configEntryId": None, "restored": False,
        }
        if area:
            h["areas"][area]["entityIds"].append(entity_id)
        else:
            h["unassignedEntityIds"].append(entity_id)

    entity("light.entry_light", "Entry light", "entry", "off")
    entity("binary_sensor.entry_motion", "Entry motion", "entry", "unavailable", "motion")
    entity("light.studio_lamp", "Studio lamp", "studio", "off")
    entity("binary_sensor.studio_motion", "Studio motion", "studio", "off", "motion")
    entity("binary_sensor.spare_motion", "Spare motion", None, "off", "motion")
    h["counts"] = {"areas": 4, "floors": 1, "devices": 0, "entities": 5, "disabledEntities": 0, "unassigned": 1}
    return body


class WholeHomeRoomsBrowser(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        if urlsplit(BASE).hostname not in {"localhost", "127.0.0.1", "::1"}:
            raise RuntimeError("Run this scenario on loopback with Demo House.")
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        with opener.open(BASE + "/api/hierarchy", timeout=20) as response:
            original = json.load(response)
        if original.get("hierarchy", {}).get("home", {}).get("name") != "Demo House":
            raise RuntimeError("Run this scenario against the documented mock Home Assistant.")
        cls.fixture = demo_report_fixture(original)
        cls.pw = sync_playwright().start()
        cls.browser = launch(cls.pw)

    @classmethod
    def tearDownClass(cls):
        cls.browser.close()
        cls.pw.stop()

    def setUp(self):
        self.context = None
        self.writes = []
        self.errors = []
        self.recipe_mode = "ok"
        self.fail_hierarchy = False
        self.integration_state = "loaded"
        self.changes = []

    def tearDown(self):
        if self.context:
            self.context.close()
        self.assertEqual(self.writes, [])
        self.assertEqual(self.errors, [])

    def open_report(self, mobile=False):
        viewport = {"width": 390, "height": 844} if mobile else {"width": 1360, "height": 960}
        self.context = self.browser.new_context(viewport=viewport, is_mobile=mobile, has_touch=mobile, color_scheme="dark")
        self.page = self.context.new_page()
        self.page.set_default_timeout(10000)
        self.page.on("pageerror", lambda error: self.errors.append(str(error)))
        self.page.route("**/*", self.guard)
        self.stub("**/api/hierarchy*", self.hierarchy_read)
        self.stub("**/api/changes", lambda: {"ok": True, "changes": self.changes, "version": "fixture"})
        self.stub("**/api/settings/inventory", lambda: {"ok": True, "inventory": {"entities": {}, "areas": {}}, "revision": "0"})
        self.stub("**/api/settings/guide", lambda: {"ok": True, "guide": {"areas": {
            "entry": {"profile": "hallway", "goals": ["lighting"]},
            "studio": {"profile": "office", "goals": ["lighting"]},
        }}, "revision": "0"})
        self.stub("**/api/recipes/state*", self.recipe_read)
        self.page.goto(BASE + "/#rooms", wait_until="domcontentloaded")
        self.page.get_by_role("button", name="Whole home", exact=True).click()
        report = self.page.get_by_role("region", name="Whole-home report", exact=True)
        expect(report.get_by_text("4 of 4 rooms assessed", exact=False)).to_be_visible()
        return report

    def guard(self, route):
        request = route.request
        url = urlsplit(request.url)
        if url.scheme != "blob" and url.netloc != urlsplit(BASE).netloc:
            route.abort()
        elif request.method in ("GET", "HEAD"):
            route.continue_()
        else:
            self.writes.append((request.method, request.url))
            route.fulfill(status=409, json={"ok": False, "error": "Unexpected write in Rooms report browser fixture"})

    def stub(self, pattern, read):
        def handle(route):
            if route.request.method == "GET":
                route.fulfill(json=read())
            else:
                route.fallback()
        self.page.route(pattern, handle)

    def hierarchy_read(self):
        if self.fail_hierarchy:
            return {"ok": False, "error": "Demo Home Assistant read failed"}
        body = copy.deepcopy(self.fixture)
        if self.integration_state is not None:
            body["hierarchy"]["configEntries"]["demo_bridge"] = {
                "id": "demo_bridge", "domain": "demo", "title": "Demo Bridge", "state": self.integration_state,
                "reason": None, "disabledBy": None,
            }
        if self.integration_state == "setup_retry":
            body["hierarchy"]["entities"]["binary_sensor.studio_motion"].update(configEntryId="demo_bridge", state="unknown")
        return body

    def recipe_read(self):
        if self.recipe_mode == "failed":
            return {"ok": False, "error": "Demo automation read failed"}
        fetched_at = self.fixture["hierarchy"]["fetchedAt"] if self.recipe_mode == "ok" else "2025-01-01T00:00:00Z"
        return {"ok": True, "fetchedAt": fetched_at, "installed": {"blueprints": {}, "automations": {}, "scripts": {}, "timers": {}, "controllers": {}}}

    def test_desktop_priorities_navigation_and_local_download(self):
        report = self.open_report()
        entry = report.get_by_role("article", name="Entry", exact=True)
        expect(report.get_by_role("article").first).to_have_accessible_name("Entry")
        expect(entry).to_contain_text("Equipment issue")
        expect(entry).to_contain_text("reports unavailable")
        expect(entry.get_by_text("Sensor", exact=True)).to_be_visible()
        expect(entry.get_by_text("Light", exact=True)).to_be_visible()
        expect(report.get_by_role("button", name="1 unassigned entity", exact=True)).to_be_visible()
        expect(report.locator("[data-room-probe]")).to_have_count(0)
        self.page.screenshot(path=screenshot_dir() / "whole-home-rooms-desktop.png")

        priority = report.get_by_role("combobox", name="Report findings")
        priority.select_option("attention")
        expect(report.get_by_role("article")).to_have_count(1)
        search = report.get_by_role("textbox", name="Search whole-home report")
        search.fill("ground floor entry_motion")
        expect(entry).to_be_visible()
        search.fill("studio")
        expect(report.get_by_text("No rooms match these filters.", exact=True)).to_be_visible()
        search.fill("entry_motion")

        with self.page.expect_download() as downloaded:
            report.get_by_role("button", name="Download local report").click()
        download = downloaded.value
        self.assertEqual(download.suggested_filename, "taxis-whole-home-report.txt")
        with download.path().open(encoding="utf-8") as file:
            content = file.read()
        self.assertIn("4 of 4 rooms assessed", content)
        self.assertRegex(content, r"Room \d+ — Entry \(Ground floor\)")
        self.assertRegex(content, r"Room \d+ — Studio \(Ground floor\)")
        self.assertIn("Spare <b data-room-probe>Wing</b> Upstairs [0m", content)
        self.assertNotIn("\x1b", content)
        self.assertNotIn("\u202e", content)

        entry.get_by_role("button", name="Review automatic lighting", exact=True).click()
        expect(self.page).to_have_url(re.compile(r"#guide/entry$"))
        expect(self.page.get_by_role("heading", name="Automatic lighting", exact=True)).to_be_visible()
        self.page.get_by_role("button", name="All rooms", exact=True).click()
        expect(self.page.get_by_role("button", name="Whole home", exact=True)).to_have_attribute("aria-pressed", "true")
        expect(search).to_have_value("entry_motion")
        expect(priority).to_have_value("attention")
        expect(entry).to_be_visible()

    def test_phone_helper_guidance_and_navigation(self):
        report = self.open_report(mobile=True)
        entry = report.get_by_role("article", name="Entry", exact=True)
        expect(entry.get_by_text("An occupancy start source", exact=True)).to_be_in_viewport(ratio=1)
        expect(entry.get_by_role("button", name="Review automatic lighting", exact=True)).to_be_in_viewport(ratio=1)
        self.page.screenshot(path=screenshot_dir() / "whole-home-rooms-phone.png")
        self.assertEqual(self.page.evaluate("document.documentElement.scrollWidth"), 390)
        details = report.get_by_text("Report details and Ask Taxis", exact=True)
        details.click()
        expect(details.locator("xpath=..").get_by_text("Anonymous whole-home report", exact=True)).to_be_visible()
        details.click()
        search = report.get_by_role("textbox", name="Search whole-home report")
        search.fill("studio")
        studio = report.get_by_role("article", name="Studio", exact=True)
        expect(studio).to_be_visible()
        studio.locator("summary").click()
        guidance = studio.get_by_role("region", name="Helper guidance", exact=True)
        expect(guidance).to_contain_text("Missing for this outcome")
        expect(guidance).to_contain_text("Review the source list")
        guidance.get_by_role("button", name="Review helper plan", exact=True).first.click()
        expect(self.page).to_have_url(re.compile(r"#parameters/helpers$"))

    def test_incomplete_and_previous_reads_keep_room_navigation(self):
        self.recipe_mode = "failed"
        self.changes = [{
            "id": 1, "kind": "area", "targetId": "spare", "summary": "Rename a demo area",
            "before": {"name": "Spare"}, "after": {"name": ODD_NAME}, "createdAt": "2026-12-12T08:00:00Z",
        }]
        report = self.open_report()
        expect(report.get_by_text("Automation installation could not be read.", exact=True)).to_be_visible()
        expect(report.get_by_text("Pending area edits can affect room references.", exact=False)).to_be_visible()
        expect(report.get_by_text("preview of 1 queued change", exact=False)).to_be_visible()
        self.recipe_mode = "stale"
        report.get_by_role("button", name="Retry reading automation installation").click()
        expect(report.get_by_text("Automation installation could not be matched to this Home Assistant read.", exact=True)).to_be_visible()
        self.fail_hierarchy = True
        self.page.get_by_role("button", name="Refresh", exact=True).click()
        expect(report.get_by_text("The latest data read failed. Some evidence may be out of date.", exact=True)).to_be_visible()
        report.get_by_role("button", name="Open room Entry", exact=True).click()
        expect(self.page).to_have_url(re.compile(r"#guide/entry$"))

    def test_integration_retry_is_separate_from_equipment_findings(self):
        self.integration_state = "setup_retry"
        report = self.open_report(mobile=True)
        expect(report.get_by_text("4 of 4 rooms assessed · 1 room with equipment issues", exact=True)).to_be_visible()
        expect(report.get_by_text("Demo Bridge · Home Assistant is retrying setup.", exact=True)).to_be_in_viewport()
        self.page.screenshot(path=screenshot_dir() / "whole-home-integration-retry-phone.png")
        self.page.get_by_role("button", name="Room by room", exact=True).click()
        expect(self.page.get_by_text("4 rooms · 3 with follow-ups", exact=True)).to_be_visible()
        self.page.get_by_role("combobox", name="Room follow-up").select_option(label="Follow-up needed")
        expect(self.page.get_by_role("button", name=re.compile("^Studio"))).to_contain_text("Integration needs attention")
        self.page.get_by_role("button", name="Whole home", exact=True).click()

        self.fail_hierarchy = True
        self.page.get_by_role("button", name="Refresh", exact=True).click()
        expect(report.get_by_text("The latest data read failed. Some evidence may be out of date.", exact=True)).to_be_visible()
        expect(report.get_by_text("Previous read · Demo Bridge · Home Assistant is retrying setup.", exact=True)).to_be_visible()

        self.integration_state = None
        self.fail_hierarchy = False
        self.page.get_by_role("button", name="Refresh", exact=True).click()
        expect(report.get_by_text("No integration status was returned.", exact=True)).to_be_visible()
        expect(report.get_by_text("Demo Bridge", exact=False)).to_have_count(0)
        expect(report.get_by_role("button", name="Integration details in Health")).to_have_count(0)

        self.integration_state = "setup_retry"
        self.page.get_by_role("button", name="Refresh", exact=True).click()
        report.get_by_role("button", name="Integration details in Health").click()
        expect(self.page).to_have_url(re.compile(r"#health/integrations$"))
        expect(self.page.get_by_text("Integrations with a problem (1)", exact=True)).to_be_visible()
        expect(self.page.get_by_role("region", name="Integration issues")).to_be_visible()


if __name__ == "__main__":
    unittest.main(verbosity=2)
