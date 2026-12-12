"""Room planning against a disposable Demo House and synthetic NeonPlan data."""
import importlib.util
import json
import re
import unittest
import urllib.request
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import urlparse

from playwright.sync_api import expect

spec = importlib.util.spec_from_file_location("guide_fixture", Path(__file__).with_name("guide-browser.py"))
fixture = importlib.util.module_from_spec(spec)
spec.loader.exec_module(fixture)

PLAN = {
    "exportedAt": None, "revision": "3",
    "floors": [{
        "id": "sample", "name": "Sample floor", "haFloorId": None,
        "rooms": [
            {"id": "one", "name": "Plan living room", "areaId": "living_room", "points": [[0, 0], [4, 0], [4, 4], [0, 4]], "wallHeights": []},
            {"id": "two", "name": "Unlinked room", "areaId": None, "points": [[4, 0], [8, 0], [8, 4], [4, 4]], "wallHeights": []},
        ],
        "walls": [],
        "openings": [
            {"id": "entry", "kind": "Door", "roomId": "one", "wallId": None, "edge": 0, "offset": 1, "width": 1,
             "signals": [{"kind": "Contact", "entityId": "binary_sensor.fixture_door"}]},
        ],
        "objects": [
            {"id": "fixture1", "name": "Main light A", "point": [2, 1], "fixture": True, "strip": False, "entityId": "light.living_bulb"},
            {"id": "fixture2", "name": "Main light B", "point": [2, 3], "fixture": True, "strip": False, "entityId": "light.living_bulb"},
            {"id": "fixture3", "name": "Unmapped light", "point": [3, 3], "fixture": True, "strip": False, "entityId": None},
            {"id": "placement:pir", "name": "Entry motion", "point": [1, 1], "fixture": False, "strip": False, "entityId": "binary_sensor.living_pir"},
        ],
    }],
}


def current_time():
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


class FloorPlanPlannerRegression(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        target = urlparse(fixture.BASE)
        if target.scheme != "http" or target.hostname not in ("localhost", "127.0.0.1", "::1"):
            raise RuntimeError("The floor plan test needs the isolated loopback Demo House")
        # Check the snapshot before launching Chromium or reading settings.
        with urllib.request.urlopen(fixture.BASE + "/api/hierarchy", timeout=20) as response:
            data = json.load(response)
        if data.get("hierarchy", {}).get("home", {}).get("name") != "Demo House":
            raise RuntimeError("Use the isolated Demo House")
        fixture.GuideRegression.setUpClass.__func__(cls)

    tearDownClass = classmethod(fixture.GuideRegression.tearDownClass.__func__)
    add_entity = fixture.GuideRegression.add_entity

    def setUp(self):
        fixture.GuideRegression.setUp(self)
        self.add_entity("binary_sensor.fixture_door", "opening", "door")
        self.add_entity("binary_sensor.fixture_presence", "presence", "occupancy")
        self.body["hierarchy"]["fetchedAt"] = current_time()
        self.prefs["areas"]["living_room"] = {"profile": "living", "goals": ["occupancy", "lighting", "openings"]}
        self.revision = 3
        self.key_set = False
        self.advice_requests = []
        self.waiting = None
        self.advice_mode = "new"
        self.external_requests = []
        self.page.route("**/api/floor-plan/plans**", self.mock_plan)
        self.page.route("**/api/settings/jev", self.mock_jev)
        self.page.route("**/api/jev/plan-advice", self.mock_advice)
        self.page.route("**/*", self.guard_origin)

    def tearDown(self):
        fixture.GuideRegression.tearDown(self)
        self.assertEqual(self.posts + self.puts + self.applies + self.inventory_puts + self.parameter_puts, [])
        self.assertEqual(self.external_requests, [])

    def guard_origin(self, route):
        if urlparse(route.request.url).netloc == urlparse(fixture.BASE).netloc:
            route.fallback()
        else:
            self.external_requests.append(route.request.url)
            route.abort()

    def mock_plan(self, route):
        if route.request.method != "GET":
            route.fallback()
        elif route.request.url.endswith("/plans"):
            route.fulfill(json={"ok": True, "plans": [{"id": "main", "name": "Fixture plan", "revision": self.revision}]})
        else:
            route.fulfill(json={"ok": True, "snapshot": {"id": "main", "version": "4.1.2", "plan": {**PLAN, "revision": str(self.revision)}}})

    def mock_jev(self, route):
        if route.request.method != "GET":
            route.fallback()
            return
        route.fulfill(json={"ok": True, "jev": {"enabled": self.key_set, "keySet": self.key_set, "model": "systemone-1.0", "monthlyRequestLimit": 10}})

    def mock_advice(self, route):
        if route.request.method != "POST":
            route.fallback()
            return
        self.advice_requests.append(route.request.post_data_json)
        if self.advice_mode == "wait":
            self.waiting = route
        elif self.advice_mode == "error":
            route.fulfill(status=502, json={"ok": False, "error": "Jev connection unavailable."})
        else:
            self.send_advice(route, cached=self.advice_mode == "cached")

    def send_advice(self, route, cached=False):
        route.fulfill(json={"ok": True, "outcome": "motion_lights", "check": "compare-zones", "checkedAt": current_time(), "cached": cached})

    def open_plan(self):
        self.page.goto(fixture.BASE + "/#rooms", wait_until="networkidle")
        self.page.get_by_role("button", name="Floor plan", exact=True).click()
        plan = self.page.get_by_role("region", name="Floor plan", exact=True)
        plan.get_by_role("button", name="Find Home Assistant plans", exact=True).click()
        plan.get_by_role("button", name="Load selected plan", exact=True).click()
        expect(plan.get_by_text("Revision 3 checked", exact=False)).to_be_visible()
        expect(plan.get_by_role("combobox", name="Plan room", exact=True)).to_have_value("one")
        return plan

    def open_planner(self, plan):
        plan.get_by_text("Plan room automation", exact=True).click()
        planner = plan.get_by_role("region", name="Room automation planner", exact=True)
        expect(planner).to_be_visible()
        return planner

    def assert_equipment(self, planner, label):
        planner.get_by_role("button", name=f"Open Equipment for {label}", exact=True).click()
        expect(self.page).to_have_url(fixture.BASE + "/#guide/living_room")
        properties = self.page.get_by_role("region", name="Properties", exact=True)
        expect(properties.get_by_role("heading", name=label, exact=True)).to_be_visible()
        steps = properties.get_by_role("navigation", name="Automation setup steps")
        expect(steps.get_by_role("button", name="Equipment", exact=True)).to_have_attribute("aria-current", "step")

    def test_local_readiness_and_exact_equipment_handoff_with_no_jev_key(self):
        self.page.set_viewport_size({"width": 390, "height": 844})
        plan = self.open_plan()
        evidence = plan.get_by_label("Room automation evidence", exact=True)
        expect(evidence.get_by_text("Review motion lighting options", exact=True)).to_be_visible()
        expect(evidence.get_by_text("No saved action for the mapped lights was found.", exact=True)).to_be_visible()
        self.page.evaluate("""sessionStorage.setItem('taxis:room-automation:living_room',
            JSON.stringify({record: 'occupancy', step: 'parameters'}))""")
        planner = self.open_planner(plan)
        outcome = planner.get_by_label("Automation outcome")
        expect(outcome).to_have_value("occupancy")
        expect(planner.get_by_text("Ready to review", exact=True)).to_be_visible()
        expect(planner.get_by_text("First check.", exact=False)).to_be_visible()
        planner.get_by_text("Optional Jev review", exact=True).click()
        expect(planner.get_by_text("Enable Jev and add a key", exact=False)).to_be_visible()
        expect(planner.get_by_role("button", name="Ask Jev to compare")).to_have_count(0)
        planner.get_by_text("Optional Jev review", exact=True).click()
        planner.get_by_text("Plan and equipment evidence", exact=True).click()
        expect(planner.get_by_text("3 drawn · 1 unlinked · 1 unique linked channel. 1 usable mapped light channel.", exact=True)).to_be_visible()
        expect(planner.get_by_text("Motion 1 placed / 0 area only", exact=False)).to_be_visible()
        planner.get_by_text("Plan and equipment evidence", exact=True).click()
        self.assertTrue(self.page.evaluate("document.documentElement.scrollWidth <= innerWidth"))
        plan.get_by_text("Plan room automation", exact=True).evaluate("el => el.scrollIntoView({block:'center'})")
        self.page.screenshot(path=str(fixture.screenshot_dir() / "floor-plan-room-planner-phone.png"))
        outcome.select_option("left_open")
        self.assert_equipment(planner, "Door and window reminders")
        self.page.get_by_role("button", name="Back to floor plan", exact=True).click()
        expect(plan.get_by_role("combobox", name="Plan room", exact=True)).to_have_value("one")
        expect(plan.get_by_text("Revision 3 checked", exact=False)).to_be_visible()
        planner = self.open_planner(plan)
        planner.get_by_label("Automation outcome").select_option("motion_lights")
        self.assert_equipment(planner, "Automatic lighting")
        self.assertEqual(self.advice_requests, [])

    def test_manual_comparison_failure_cache_and_obsolete_responses(self):
        self.key_set = True
        plan = self.open_plan()
        planner = self.open_planner(plan)
        planner.get_by_text("Optional Jev review", exact=True).click()
        ask = planner.get_by_role("button", name="Ask Jev to compare", exact=True)
        expect(ask).to_be_enabled()
        self.assertEqual(self.advice_requests, [])
        self.advice_mode = "error"
        ask.click()
        expect(planner.get_by_text("You can continue with the local plan", exact=False)).to_be_visible()
        expect(planner.get_by_role("button", name="Open Equipment for Room occupancy")).to_be_enabled()
        self.advice_mode = "cached"
        ask.click()
        expect(planner.get_by_text("Cached review", exact=False)).to_be_visible()
        expect(planner.locator("time")).to_have_attribute("datetime", re.compile(r"^\d{4}-"))
        for body in self.advice_requests:
            self.assertEqual(set(body), {"outcomes", "evidence"})
            self.assertEqual(body["outcomes"], ["occupancy", "motion_lights", "left_open"])
            self.assertEqual(body["evidence"], {
                "placements": 3, "channels": 1, "sharedChannels": 1, "ambiguousChannels": 0,
                "placedMotion": 1, "areaMotion": 0, "placedPresence": 0, "areaPresence": 1,
                "placedContacts": 1, "areaContacts": 0, "openPassages": 0,
                "coverage": "partial", "existingRules": "none-reported",
            })
        planner.get_by_role("button", name="Review this outcome", exact=True).click()
        expect(planner.get_by_label("Automation outcome")).to_have_value("motion_lights")
        expect(self.page).to_have_url(fixture.BASE + "/#rooms")
        plan.get_by_text("Plan room automation", exact=True).evaluate("el => el.scrollIntoView({block:'center'})")
        self.page.screenshot(path=str(fixture.screenshot_dir() / "floor-plan-room-planner-desktop.png"))
        self.advice_mode = "wait"
        with self.page.expect_request("**/api/jev/plan-advice"):
            ask.click()
        expect(planner.get_by_role("button", name="Asking Jev…", exact=True)).to_be_disabled()
        plan.get_by_role("combobox", name="Plan room", exact=True).select_option("two")
        planner = self.open_planner(plan)
        expect(planner.get_by_role("status")).to_be_visible()
        expect(planner.get_by_role("button", name=re.compile(r"Open Equipment"))).to_have_count(0)
        with self.page.expect_response("**/api/jev/plan-advice"):
            self.send_advice(self.waiting)
        expect(plan.get_by_text("Cached review", exact=False)).to_have_count(0)
        expect(plan.get_by_text("New review", exact=False)).to_have_count(0)
        plan.get_by_role("combobox", name="Plan room", exact=True).select_option("one")
        planner = self.open_planner(plan)
        planner.get_by_text("Optional Jev review", exact=True).click()
        self.advice_mode = "cached"
        planner.get_by_role("button", name="Ask Jev to compare", exact=True).click()
        expect(planner.get_by_text("Cached review", exact=False)).to_be_visible()
        self.revision = 4
        plan.get_by_role("button", name="Check revision", exact=True).click()
        expect(planner.get_by_text("Check the revision or reload the plan", exact=False)).to_be_visible()
        expect(planner.get_by_label("Automation outcome")).to_have_count(0)
        expect(planner.get_by_text("Cached review", exact=False)).to_have_count(0)
        self.assertEqual(len(self.advice_requests), 4)

    def test_existing_lighting_rule_surfaces_before_preparation(self):
        self.add_entity("automation.fixture_lighting", "automation", platform="automation")
        self.controllers["controllers"] = [{
            "id": "fixture_lighting", "entityId": "automation.fixture_lighting", "name": "Existing entry light",
            "state": "enabled", "triggers": ["motion"],
            "targets": [{"id": "light.living_bulb", "effects": ["turn_on"]}],
        }]
        plan = self.open_plan()
        planner = self.open_planner(plan)
        planner.get_by_label("Automation outcome").select_option("motion_lights")
        expect(planner.get_by_text("Existing setup", exact=True)).to_be_visible()
        expect(planner.get_by_text("Open a mapped lighting rule below", exact=False)).to_be_visible()
        plan.get_by_text("Review lighting rules (1)", exact=True).click()
        expect(plan.get_by_role("button", name=re.compile("Existing entry light"))).to_be_visible()
        self.assertEqual(self.advice_requests, [])


if __name__ == "__main__":
    unittest.main()
