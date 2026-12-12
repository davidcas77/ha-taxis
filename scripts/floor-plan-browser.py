"""Floor plan tests against an isolated demo house and synthetic NeonPlan data."""
import importlib.util
import json
from pathlib import Path
import unittest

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


if __name__ == "__main__":
    unittest.main()
