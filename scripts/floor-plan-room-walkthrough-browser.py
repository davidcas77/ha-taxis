"""Check device placement and read-only Recorder walkthroughs against a loopback Demo House."""

import copy
import json
import os
import re
import unittest
from datetime import datetime, timezone
from urllib.parse import parse_qs, urlparse

from playwright.sync_api import expect, sync_playwright

from browser_common import BASE, launch, screenshot_dir

MOTION = "binary_sensor.kitchen_motion"
PRESENCE = "binary_sensor.kitchen_presence"
LUX = "sensor.kitchen_illuminance"
LIGHT = "light.kitchen_main"
NO_HISTORY = "light.kitchen_under_cabinet"
WINDOW = "binary_sensor.demo_kitchen_window"
FROM = "2026-03-10T10:00:00.000Z"
UNTIL = "2026-03-10T10:10:00.000Z"


def building(with_links=True, fixture_count=2):
    lights = [{"id": f"unlinked_{i}", "type": "lamp_downlight", "x": 0.4 + (i % 5) * 0.5, "z": 0.5 + (i // 5) * 0.4}
              for i in range(fixture_count)]
    return {"version": 1, "floors": [{
        "id": "work-floor", "name": "Test floor", "rooms": [
            {"id": "kitchen-map", "name": "Map kitchen", "area_id": "kitchen" if with_links else None, "points": [[0, 0], [3, 0], [3, 3], [0, 3]]},
            {"id": "hall-map", "name": "Map hall", "area_id": "hallway" if with_links else None, "points": [[3, 0], [6, 0], [6, 3], [3, 3]]},
        ],
        "openings": [{"id": "open_a", "type": "window", "room_id": "kitchen-map", "edge": 0, "offset": 1.5, "width": 0.6}],
        "furniture": lights + [
            {"id": "main-east", "name": "East spot", "type": "lamp_spot", "x": 1, "z": 2, "entity": LIGHT if with_links else None},
            {"id": "main-west", "name": "West spot", "type": "lamp_spot", "x": 2, "z": 2, "entity": LIGHT if with_links else None},
        ],
        "placements": [{"entity_id": MOTION, "x": 1, "z": 1}] if with_links else [],
    }]}


def snapshot(revision):
    floor = building()["floors"][0]
    return {"id": "main", "version": "4.2.0", "plan": {
        "exportedAt": None, "revision": str(revision), "floors": [{
            "id": floor["id"], "name": floor["name"], "haFloorId": None,
            "rooms": [{"id": room["id"], "name": room["name"], "areaId": room["area_id"], "points": room["points"], "wallHeights": []}
                      for room in floor["rooms"]],
            "walls": [], "openings": [], "objects": [{"id": "main", "name": "One drawn spot", "point": [1, 2], "fixture": True, "strip": False, "entityId": LIGHT}],
        }],
    }}


class FloorPlanRoomWalkthrough(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.origin = urlparse(BASE)
        if cls.origin.scheme != "http" or cls.origin.hostname not in ("localhost", "127.0.0.1", "::1"):
            raise RuntimeError("Run this scenario only against the isolated loopback Demo House.")
        cls.pw = sync_playwright().start()
        cls.browser = launch(cls.pw)

    @classmethod
    def tearDownClass(cls):
        cls.browser.close()
        cls.pw.stop()

    def setUp(self):
        self.context = self.browser.new_context(viewport={"width": 1440, "height": 1100}, color_scheme="dark", locale="en-GB", timezone_id="UTC")
        self.page = self.context.new_page()
        self.page.set_default_timeout(10000)
        self.blocked = []
        self.errors = []
        self.history = []
        self.house = self.page.request.get(f"{BASE}/api/hierarchy").json()
        self.assertEqual(self.house["hierarchy"]["home"]["name"], "Demo House")
        self.page.on("pageerror", lambda error: self.errors.append(str(error)))
        self.page.on("request", self.track_history)

        def guard(route):
            target = urlparse(route.request.url)
            if route.request.method == "GET" and (target.scheme, target.netloc) == (self.origin.scheme, self.origin.netloc):
                route.continue_()
            else:
                self.blocked.append((route.request.method, target.path))
                route.abort()

        self.page.route("**/*", guard)

    def tearDown(self):
        self.context.close()
        self.assertEqual(self.blocked, [])
        self.assertEqual(self.errors, [])

    def track_history(self, request):
        target = urlparse(request.url)
        if target.path.endswith("/walkthrough-history"):
            self.history.append((request.method, target.path, parse_qs(target.query), request.headers.get("x-taxis-request")))

    def open_plan(self):
        self.page.goto(f"{BASE}/#rooms")
        self.page.get_by_role("button", name="Floor plan", exact=True).click()
        plan = self.page.get_by_role("region", name="Floor plan", exact=True)
        expect(plan).to_be_focused()
        return plan

    def import_plan(self, plan, data):
        plan.get_by_label("Import NeonPlan JSON").set_input_files({
            "name": "walkthrough-fixture.json", "mimeType": "application/json",
            "buffer": json.dumps({"format": "neonplan3d", "version": 1, "building": data}).encode(),
        })

    def check_devices(self, plan, room="Map kitchen"):
        plan.get_by_role("button", name=f"Check devices in {room} on Test floor", exact=True).click()
        check = plan.get_by_role("region", name="Room device check", exact=True)
        expect(check).to_have_count(1)
        expect(check.get_by_text("Check room devices", exact=True)).to_be_focused()
        return check

    def channel(self, check, entity_id):
        return check.get_by_role("checkbox", name=re.compile(re.escape(entity_id) + r"$"))

    def capture(self, locator, filename, width):
        self.page.set_viewport_size({"width": width, "height": 1150})
        expect(locator).to_be_visible()
        self.assertEqual(self.page.evaluate("document.documentElement.scrollWidth"), width)
        locator.screenshot(path=screenshot_dir() / filename)

    def test_imported_template_has_numbered_fixture_locator_and_never_reads_recorder(self):
        plan = self.open_plan()
        self.import_plan(plan, building(with_links=False, fixture_count=13))
        panel = plan.get_by_role("region", name="Room device check", exact=True)
        expect(panel.locator("details").first).not_to_have_attribute("open", "")
        check = self.check_devices(plan)
        expect(check).to_contain_text("This export has no Home Assistant links")
        expect(check).to_contain_text("Backup → Export")
        check.get_by_text(re.compile(r"^Drawing links to check")).click()
        locator = check.get_by_role("combobox", name=re.compile("Locate an unlinked fixture"))
        self.assertEqual(locator.locator("option").count(), 15)
        locator.select_option("12")
        expect(check.get_by_role("img", name=re.compile("fixture 13, lamp downlight"))).to_be_visible()
        expect(check).to_contain_text("No contact or tilt is linked")
        expect(check.get_by_role("button", name="Read last 10 minutes")).to_have_count(0)
        self.assertEqual(self.history, [])
        self.capture(check.get_by_role("figure"), "room-device-unlinked-fixtures-390.png", 390)

    def test_connected_plan_invalidates_selection_and_recordings(self):
        revision = 3
        pending = False
        held = []
        house = copy.deepcopy(self.house)
        h = house["hierarchy"]
        extras = [f"light.fixture_spot_{number:02}" for number in range(1, 11)]
        for entity_id in extras:
            h["entities"][entity_id] = {**h["entities"][LIGHT], "entityId": entity_id, "name": entity_id, "deviceId": None}
            h["areas"]["kitchen"]["entityIds"].append(entity_id)

        def read_inventory(route):
            h["fetchedAt"] = datetime.now(timezone.utc).isoformat()
            route.fulfill(json=house)

        def read_changes(route):
            changes = [{"id": 51, "kind": "entity", "op": "update", "targetId": LIGHT, "scope": None,
                        "before": {"area_id": "kitchen"}, "after": {"area_id": "hallway"}, "createdAt": FROM}] if pending else []
            route.fulfill(json={"ok": True, "changes": changes, "version": "walkthrough-pending" if pending else "walkthrough-clear"})

        def read_recorder(route):
            ids = parse_qs(urlparse(route.request.url).query)["entities"][0].split(",")
            observation = {"kind": "observed", "channels": [
                {"entityId": entity_id, "kind": "light", "status": "no-change", "totalChanges": 0,
                 "changes": [], "knownMs": 600000, "hasGaps": False, "currentUnavailable": False} for entity_id in ids
            ]}
            if not held:
                held.append(route)
                return
            route.fulfill(json={"ok": True, "from": FROM, "until": UNTIL, "observation": observation})

        self.page.route("**/api/hierarchy*", read_inventory)
        self.page.route("**/api/changes", read_changes)
        self.page.route("**/api/floor-plan/plans", lambda route: route.fulfill(json={"ok": True, "plans": [{"id": "main", "name": None, "revision": revision}]}))
        self.page.route("**/api/floor-plan/plans/main", lambda route: route.fulfill(json={"ok": True, "snapshot": snapshot(revision)}))
        self.page.route("**/api/rooms/kitchen/walkthrough-history?*", read_recorder)

        plan = self.open_plan()
        plan.get_by_role("button", name="Find Home Assistant plans").click()
        plan.get_by_role("button", name="Load selected plan").click()
        expect(plan.get_by_text("NeonPlan 4.2.0 · Revision 3 checked", exact=False)).to_be_visible()
        check = self.check_devices(plan)
        search = check.get_by_role("searchbox", name=re.compile("Find a channel"))
        submit = check.get_by_role("button", name="Read last 10 minutes")
        expect(submit).to_be_disabled()
        search.fill("fixture_spot")
        for entity_id in extras[:8]:
            self.channel(check, entity_id).check()
        expect(self.channel(check, extras[8])).to_be_disabled()
        search.fill(NO_HISTORY)
        expect(check).to_contain_text("8 of 8 selected")
        expect(self.channel(check, NO_HISTORY)).to_be_disabled()
        self.assertEqual(self.history, [])

        submit.click()
        expect(check.get_by_text("Reading Recorder history…", exact=True)).to_be_visible()
        search.fill("fixture_spot")
        self.channel(check, extras[0]).uncheck()
        expect(check.get_by_text("Reading Recorder history…", exact=True)).to_have_count(0)
        expect(check.get_by_role("region", name="Recorder results")).to_have_count(0)
        submit.click()
        expect(check.get_by_role("region", name="Recorder results")).to_be_visible()
        self.assertEqual(self.history[-1], ("GET", "/api/rooms/kitchen/walkthrough-history", {"entities": [",".join(extras[1:8])]}, "1"))
        self.channel(check, extras[1]).uncheck()
        expect(check.get_by_role("region", name="Recorder results")).to_have_count(0)
        submit.click()
        expect(check.get_by_role("region", name="Recorder results")).to_be_visible()

        revision = 4
        plan.get_by_role("button", name="Check revision").click()
        expect(check).to_contain_text("Check the revision or reload the plan before reading Recorder")
        expect(submit).to_be_disabled()
        expect(check.get_by_role("region", name="Recorder results")).to_have_count(0)
        plan.get_by_role("button", name="Reload open plan").click()
        expect(plan.get_by_text("Revision 4 checked", exact=False)).to_be_visible()
        check = self.check_devices(plan)
        expect(check).to_contain_text("0 of 8 selected")
        self.channel(check, LIGHT).check()
        check.get_by_role("button", name="Read last 10 minutes").click()
        expect(check.get_by_role("region", name="Recorder results")).to_be_visible()
        self.check_devices(plan, room="Map hall")
        check = self.check_devices(plan)
        expect(check.get_by_role("region", name="Recorder results")).to_have_count(0)
        expect(check).to_contain_text("0 of 8 selected")

        self.channel(check, LIGHT).check()
        check.get_by_role("button", name="Read last 10 minutes").click()
        expect(check.get_by_role("region", name="Recorder results")).to_be_visible()
        self.page.get_by_role("button", name="Refresh", exact=True).click()
        expect(check.get_by_role("region", name="Recorder results")).to_have_count(0)
        expect(check).to_contain_text("0 of 8 selected")
        expect(self.channel(check, LIGHT)).to_be_enabled()
        self.channel(check, LIGHT).check()
        pending = True
        self.page.get_by_role("button", name="Refresh", exact=True).click()
        expect(check).to_contain_text("Review pending inventory changes before reading Recorder")
        expect(check.get_by_role("button", name="Read last 10 minutes")).to_be_disabled()
        self.assertEqual(len(self.history), 5)

    @unittest.skipUnless(os.environ.get("MOCK_HA_MOTION_OBSERVATION") == "1", "requires opt-in demo Recorder history")
    def test_demo_recorder_returns_changed_steady_gaps_and_empty_channels(self):
        plan = self.open_plan()
        self.import_plan(plan, building())
        check = self.check_devices(plan)
        expect(check).to_contain_text("2 drawn positions on one channel")
        expect(check).to_contain_text("Area only")
        requested = [MOTION, PRESENCE, LUX, LIGHT, NO_HISTORY, WINDOW]
        for entity_id in requested:
            self.channel(check, entity_id).check()
        self.assertEqual(self.history, [])
        check.get_by_role("button", name="Read last 10 minutes").click()
        results = check.get_by_role("region", name="Recorder results", exact=True)
        channels = results.get_by_role("list", name="Checked channels", exact=True)
        row = lambda entity_id: channels.get_by_role("listitem").filter(has=self.page.get_by_text(entity_id, exact=True))
        expect(row(MOTION)).to_contain_text("Changed · 2 recorded changes")
        expect(row(PRESENCE)).to_contain_text("Steady in recorded history")
        expect(row(LIGHT)).to_contain_text("No change in available history")
        expect(row(LIGHT)).to_contain_text("Recorder coverage has gaps")
        expect(row(NO_HISTORY)).to_contain_text("No reliable history")
        expect(row(WINDOW)).to_contain_text("Changed · 2 recorded changes")
        timeline = results.get_by_role("list", name="Recent recorded changes", exact=True)
        expect(timeline).to_contain_text("72 lx → 36 lx")
        expect(timeline).to_contain_text("36 lx → 44 lx")
        timestamps = timeline.get_by_role("listitem").locator("time").evaluate_all("times => times.map(time => [time.dateTime, time.textContent])")
        self.assertEqual([stamp for stamp, _ in timestamps], sorted(stamp for stamp, _ in timestamps))
        self.assertTrue(all(re.fullmatch(r"\d\d:\d\d:\d\d\.\d\d\d", visible) for _, visible in timestamps))
        self.assertEqual(self.history, [("GET", "/api/rooms/kitchen/walkthrough-history", {"entities": [",".join(requested)]}, "1")])
        self.capture(results, "room-device-recorder-desktop.png", 1440)
        self.capture(results, "room-device-recorder-390.png", 390)


if __name__ == "__main__":
    unittest.main()
