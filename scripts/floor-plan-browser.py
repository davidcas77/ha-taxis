"""Floor plan tests against an isolated demo house and synthetic NeonPlan data."""
import importlib.util
import copy
import json
from pathlib import Path
import unittest
from urllib.parse import parse_qs, urlparse

from playwright.sync_api import expect

spec = importlib.util.spec_from_file_location("guide_fixture", Path(__file__).with_name("guide-browser.py"))
fixture = importlib.util.module_from_spec(spec)
spec.loader.exec_module(fixture)

BUILDING = {
    "version": 1,
    "floors": [{
        "id": "test-floor", "name": "Sample plan", "rooms": [
            {"id": "left", "name": "Map living room", "area_id": "living_room", "points": [[0, 0], [3, 0], [3, 3], [0, 3]]},
            {"id": "right", "name": "Map bedroom", "area_id": "bedroom", "points": [[3, 0], [6, 0], [6, 3], [3, 3]]},
        ],
        "openings": [],
        "furniture": [{"id": "fixture", "type": "led_strip", "x": 4.5, "z": 1.5, "entity": "light.fixture_strip"}],
    }],
}
NORMALIZED = {
    "exportedAt": None, "revision": "3",
    "floors": [{
        "id": floor["id"], "name": floor["name"], "haFloorId": None,
        "rooms": [{"id": room["id"], "name": room["name"], "areaId": room["area_id"], "points": room["points"], "wallHeights": []}
                  for room in floor["rooms"]],
        "walls": [], "openings": [], "objects": [],
    } for floor in BUILDING["floors"]],
}


class FloorPlanRegression(fixture.GuideRegression):
    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        if cls.original["hierarchy"]["home"]["name"] != "Demo House":
            raise RuntimeError("Use the isolated dummy HA only")

    def open_plan(self):
        self.page.goto(fixture.BASE + "/#rooms", wait_until="networkidle")
        self.page.get_by_role("button", name="Floor plan", exact=True).click()
        plan = self.page.get_by_role("region", name="Floor plan", exact=True)
        expect(plan).to_be_focused()
        return plan

    def test_import_navigation_keeps_the_plan_in_memory_and_focuses_a_polygon(self):
        calls = []
        self.page.route("**/api/floor-plan/**", lambda route: (calls.append(route.request.url), route.abort()))
        plan = self.open_plan()
        plan.get_by_label("Import NeonPlan JSON").set_input_files({
            "name": "fixture-plan.json", "mimeType": "application/json",
            "buffer": json.dumps({"format": "neonplan3d", "version": 1, "building": BUILDING}).encode(),
        })
        room = plan.get_by_role("button", name="Map bedroom", exact=True)
        room.focus()
        self.page.keyboard.press("Enter")
        expect(room).to_have_attribute("aria-pressed", "true")
        border = room.evaluate("(el) => ({ outline: getComputedStyle(el).outlineStyle, stroke: getComputedStyle(el).strokeWidth })")
        self.assertEqual(border, {"outline": "none", "stroke": "3px"})
        self.assertTrue(plan.locator("svg").evaluate("svg => svg.lastElementChild.querySelector('text').textContent.includes('Map living room')"))
        plan.get_by_role("button", name="Open room", exact=True).click()
        expect(self.page).to_have_url(fixture.BASE + "/#guide/bedroom")
        self.page.get_by_role("button", name="Back to floor plan", exact=True).click()
        expect(room).to_have_attribute("aria-pressed", "true")
        expect(plan).to_be_focused()
        plan.get_by_role("button", name="Clear plan", exact=True).click()
        expect(plan.get_by_role("button", name="Clear plan", exact=True)).to_have_count(0)
        self.assertEqual(calls, [])
        self.assertEqual(self.posts + self.puts + self.applies, [])

    def test_live_snapshot_checks_drift_and_retains_last_drawing_on_failure(self):
        revision = 3
        unavailable = False
        calls = []
        def related(route):
            calls.append(route.request.url)
            if unavailable:
                route.fulfill(json={"ok": False, "error": "Provider unavailable"})
            elif route.request.url.endswith("/plans"):
                route.fulfill(json={"ok": True, "plans": [{"id": "main", "name": None, "revision": revision}]})
            else:
                route.fulfill(json={"ok": True, "snapshot": {"id": "main", "version": "4.1.2", "plan": {**NORMALIZED, "revision": str(revision)}}})

        self.page.route("**/api/floor-plan/plans**", related)
        plan = self.open_plan()
        self.assertEqual(calls, [])
        plan.get_by_role("button", name="Find Home Assistant plans", exact=True).click()
        plan.get_by_role("button", name="Load selected plan", exact=True).click()
        expect(plan.get_by_text("Revision 3 checked", exact=False)).to_be_visible()
        revision = 4
        plan.get_by_role("button", name="Check revision", exact=True).click()
        expect(plan.get_by_text("The open plan may be out of date.", exact=False)).to_be_visible()
        plan.get_by_role("button", name="Reload open plan", exact=True).click()
        expect(plan.get_by_text("Revision 4 checked", exact=False)).to_be_visible()
        unavailable = True
        plan.get_by_role("button", name="Check revision", exact=True).click()
        expect(plan.get_by_text("Home Assistant could not verify the open plan.", exact=False)).to_be_visible()
        expect(plan.get_by_role("button", name="Map living room", exact=True)).to_be_visible()
        self.assertEqual(len(calls), 5)
        self.assertEqual(self.posts + self.puts + self.applies, [])

    def open_night_route(self, review):
        bedroom = "bedroom"
        self.add_entity("binary_sensor.fixture_door", "opening", "door")
        self.add_entity("binary_sensor.fixture_motion", "motion", "motion", area=bedroom)
        self.add_entity("sensor.fixture_lux", "illuminance", "illuminance", area=bedroom)
        self.body["hierarchy"]["entities"]["sensor.fixture_lux"].update(state="12", unit="lx")
        self.add_entity("light.fixture_strip", "light", area=bedroom)
        self.add_entity("light.fixture_main", "light", area=bedroom)
        self.add_entity("input_boolean.fixture_pause", "helper", platform="input_boolean", area=None)
        snapshot = copy.deepcopy(NORMALIZED)
        floor = snapshot["floors"][0]
        floor["openings"] = [{"id": "door", "kind": "Door", "roomId": "left", "wallId": None, "edge": 1,
                              "offset": 1.5, "width": 1, "signals": [{"kind": "Contact", "entityId": "binary_sensor.fixture_door", "inverted": True}]}]
        floor["objects"] = [{"id": "strip", "name": "Fixture strip", "point": [4.5, 1.5], "fixture": True, "strip": True, "entityId": "light.fixture_strip"},
                            {"id": "main", "name": "Fixture main", "point": [5, 2], "fixture": True, "strip": False, "entityId": "light.fixture_main"}]
        self.page.route("**/api/floor-plan/plans", lambda route: route.fulfill(json={"ok": True, "plans": [{"id": "main", "name": None, "revision": 3}]}))
        self.page.route("**/api/floor-plan/plans/main", lambda route: route.fulfill(json={"ok": True, "snapshot": {"id": "main", "version": "4.1.2", "plan": snapshot}}))
        self.page.route("**/api/floor-plan/night-route-rules?**", lambda route: route.fulfill(json={"ok": True, "rules": [], "truncated": False}))
        def verify(request):
            self.assertEqual(request.request.method, "GET")
            self.assertEqual(parse_qs(urlparse(request.request.url).query), {
                "from": ["living_room"], "to": [bedroom], "contact": ["binary_sensor.fixture_door"], "motion": ["binary_sensor.fixture_motion"],
                "strip": ["light.fixture_strip"], "illuminance": ["sensor.fixture_lux"], "main": ["light.fixture_main"], "pause": ["input_boolean.fixture_pause"],
            })
            request.fulfill(json=review)
        self.page.route("**/api/health/night-route-review?**", verify)
        plan = self.open_plan()
        plan.get_by_role("button", name="Find Home Assistant plans", exact=True).click()
        plan.get_by_role("button", name="Load selected plan", exact=True).click()
        plan.get_by_role("button", name="Review Map bedroom on Sample plan", exact=True).click()
        expect(plan.get_by_label("Entry door contact")).to_have_value("door")
        expect(plan.get_by_label("Destination strip")).to_have_value("light.fixture_strip")
        expect(plan.get_by_label("Destination motion")).to_have_value("binary_sensor.fixture_motion")
        expect(plan.get_by_label("Destination illuminance")).to_have_value("sensor.fixture_lux")
        main = plan.get_by_label("Main light or its switch")
        pause = plan.get_by_label("Pause helper")
        expect(main).to_have_value("")
        expect(pause).to_have_value("")
        main.select_option("light.fixture_main")
        pause.select_option("input_boolean.fixture_pause")
        plan.get_by_role("button", name="Run shadow test", exact=True).click()
        plan.get_by_role("button", name="Check existing rules", exact=True).click()
        return plan

    def test_room_opportunities_include_unmapped_areas_and_existing_light_controls(self):
        self.add_entity("light.fixture_strip", "light", area="bedroom", name="Mapped strip")
        self.add_entity("binary_sensor.fixture_motion", "motion", "motion", area="bedroom")
        self.add_entity("binary_sensor.fixture_window", "opening", "window", area="bedroom")
        self.add_entity("automation.fixture", "automation", platform="automation", name="Existing light control", area=None)
        self.controllers = {
            "ok": True,
            "controllers": [{"id": "fixture", "entityId": "automation.fixture", "name": "Existing light control", "state": "disabled", "triggers": ["motion"],
                             "targets": [{"id": "light.fixture_strip", "effects": ["turn_off"]}, {"id": "light.living_bulb", "effects": ["turn_on"]}]}],
            "unreadable": 1,
        }
        building = copy.deepcopy(BUILDING)
        building["floors"][0]["openings"] = [{"id": "window", "type": "window", "room_id": "left", "edge": 1,
                                                "offset": 1.5, "width": 1, "contact": "binary_sensor.fixture_window"}]
        plan = self.open_plan()
        plan.get_by_label("Import NeonPlan JSON").set_input_files({
            "name": "fixture-plan.json", "mimeType": "application/json",
            "buffer": json.dumps({"format": "neonplan3d", "version": 1, "building": building}).encode(),
        })
        expect(plan.get_by_text("Automation opportunities · 2 drawn rooms", exact=True)).to_be_visible()
        plan.get_by_text("Home Assistant areas outside the drawing", exact=False).click()
        expect(plan.get_by_role("button", name="Kitchen", exact=True)).to_be_visible()
        plan.get_by_role("button", name="Review Map bedroom on Sample plan", exact=True).click()
        expect(plan.get_by_text("Motion: 1 assigned in Home Assistant without a plan placement.", exact=True)).to_be_visible()
        expect(plan.get_by_text("Window monitoring: 1 of 1 mapped windows have a reporting contact or tilt link.", exact=True)).to_be_visible()
        expect(plan.get_by_text("Motion lighting (1 disabled)", exact=True)).to_be_visible()
        plan.get_by_text("Review lighting rules (1)", exact=True).click()
        expect(plan.get_by_role("button", name="Existing light control", exact=True)).to_be_visible()
        expect(plan.get_by_text("Turn off · Mapped strip", exact=True)).to_be_visible()
        expect(plan.get_by_text("Turn on · light.living_bulb", exact=True)).to_have_count(0)
        plan.get_by_text("Prepare a night route to Map bedroom", exact=True).click()
        expect(plan.get_by_label("Entry door contact")).to_be_disabled()
        expect(plan.get_by_role("button", name="Check existing rules", exact=True)).to_be_disabled()
        self.page.screenshot(path=str(fixture.screenshot_dir() / "floor-plan-opportunities.png"), full_page=True)
        self.assertEqual(self.posts + self.puts + self.applies, [])

    def test_night_route_exports_only_reviewed_disabled_yaml_and_expires(self):
        self.page.clock.install()
        plan = self.open_night_route({"ok": True, "controllers": [], "opaque": [], "truncated": False, "issues": []})
        handover = plan.get_by_role("region", name="Night route handover", exact=True)
        confirm = handover.get_by_role("checkbox", name="I checked the strip’s other controls", exact=False)
        expect(confirm).to_be_visible()
        expect(handover.get_by_role("button", name="Download YAML", exact=True)).to_have_count(0)
        plan.get_by_role("combobox", name="Entry window", exact=False).select_option("30")
        plan.get_by_role("combobox", name="Illuminance below", exact=False).select_option("10")
        plan.get_by_role("checkbox", name="Also allow motion after the entry window", exact=False).check()
        confirm.check()
        handover.get_by_text("Home Assistant YAML · starts disabled", exact=True).click()
        expect(handover.locator("pre")).to_contain_text("initial_state: false")
        expect(handover.locator("pre")).to_contain_text("id: already_open")
        expect(handover.locator("pre")).to_contain_text("timeout: 30")
        expect(handover.locator("pre")).to_contain_text("0 <= level < 10")
        expect(handover.locator("pre")).to_contain_text("input_boolean.fixture_pause")
        self.page.screenshot(path=str(fixture.screenshot_dir() / "night-route-disabled-yaml.png"), full_page=True)
        with self.page.expect_download() as downloaded:
            handover.get_by_role("button", name="Download YAML", exact=True).click()
        self.assertEqual(downloaded.value.suggested_filename, "taxis_night_route_fixture_strip.yaml")
        self.assertIn("entity_id: light.fixture_strip", Path(downloaded.value.path()).read_text(encoding="utf-8"))
        self.page.clock.fast_forward(61000)
        expect(handover.get_by_role("button", name="Download YAML", exact=True)).to_have_count(0)
        expect(handover.get_by_text("The controller check expired.", exact=False)).to_be_visible()
        self.assertEqual(self.posts + self.puts + self.applies, [])

    def test_night_route_existing_controller_exports_review_notes_only(self):
        self.add_entity("automation.fixture_lighting", "automation", platform="automation", area=None)
        plan = self.open_night_route({"ok": True, "controllers": [{"id": "fixture_lighting", "entityId": "automation.fixture_lighting",
                                     "name": "Existing lighting", "state": "off", "kind": "automation"}], "opaque": [], "truncated": False, "issues": []})
        handover = plan.get_by_role("region", name="Night route handover", exact=True)
        expect(plan.get_by_role("button", name="Existing lighting", exact=True)).to_be_visible()
        expect(handover.get_by_text("Compare or reuse the existing controller.", exact=False)).to_be_visible()
        expect(handover.get_by_role("button", name="Download YAML", exact=True)).to_have_count(0)
        self.page.screenshot(path=str(fixture.screenshot_dir() / "night-route-existing-controller.png"), full_page=True)
        with self.page.expect_download() as downloaded:
            handover.get_by_role("button", name="Download review notes", exact=True).click()
        notes = Path(downloaded.value.path()).read_text(encoding="utf-8")
        self.assertIn("Existing lighting", notes)
        self.assertIn("Main light or its switch: light.fixture_main", notes)
        self.assertIn("Compare existing rule", notes)
        plan.get_by_role("button", name="Existing lighting", exact=True).click()
        expect(self.page).to_have_url(fixture.BASE + "/#organize/automations/automation.fixture_lighting")
        self.assertEqual(self.posts + self.puts + self.applies, [])


if __name__ == "__main__":
    unittest.main()
