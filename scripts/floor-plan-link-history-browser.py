"""Exercise the whole-plan link check against an isolated loopback Demo House."""

import copy
import json
import os
import re
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import parse_qs, urlparse

from playwright.sync_api import expect, sync_playwright

from browser_common import BASE, launch, screenshot_dir

LIGHT = "light.kitchen_main"
CABINET = "light.kitchen_under_cabinet"
MOTION = "binary_sensor.kitchen_motion"
PRESENCE = "binary_sensor.kitchen_presence"
WINDOW = "binary_sensor.demo_kitchen_window"
FOREIGN = "binary_sensor.living_balcony_door"
RELAY = "switch.spare_plug"
GROUP = "light.downstairs"
MISSING = "light.synthetic_removed"
HISTORY_PATH = "/api/floor-plan/link-history"
INGRESS = "/api/hassio_ingress/test-ingress/"
FROM = "2026-03-10T10:00:00.000Z"
UNTIL = "2026-03-17T10:00:00.000Z"
INERT_NAME = "<img src=x onerror=alert(1)>"


def building(with_links=True):
    lights = [LIGHT, LIGHT, CABINET, RELAY, None]
    return {"version": 1, "floors": [{
        "id": "test-floor", "name": "Test floor", "rooms": [
            {"id": "kitchen-map", "name": "Map kitchen", "area_id": "kitchen" if with_links else None, "points": [[0, 0], [3, 0], [3, 3], [0, 3]]},
            {"id": "hall-map", "name": INERT_NAME, "area_id": "hallway" if with_links else None, "points": [[3, 0], [6, 0], [6, 3], [3, 3]]},
        ],
        "openings": [
            {"id": "entry", "type": "door", "room_id": "kitchen-map", "edge": 1, "offset": 1.5, "width": 0.6, "contact": FOREIGN if with_links else None},
            {"id": "window", "type": "window", "room_id": "kitchen-map", "edge": 0, "offset": 1.5, "width": 0.6, "contact": WINDOW if with_links else None},
            {"id": "unlinked", "type": "window", "room_id": "hall-map" if with_links else None, "edge": 0, "offset": 1.5, "width": 0.6},
        ],
        "furniture": [
            {"id": f"lamp_{index}", "type": "lamp_downlight", "x": 0.5 + index * 0.5, "z": 2.0, "entity": link if with_links else None}
            for index, link in enumerate(lights)
        ],
        "placements": [{"entity_id": entity_id, "x": 0.5 + index * 0.5, "z": 1}
                       for index, entity_id in enumerate([MOTION, PRESENCE, GROUP, MISSING])] if with_links else [],
    }]}


def connected_snapshot(revision, channels):
    floor = building()["floors"][0]
    return {"id": "main", "version": "4.2.0", "plan": {
        "revision": str(revision), "exportedAt": None, "floors": [{
            "id": floor["id"], "name": floor["name"], "haFloorId": None,
            "rooms": [{"id": row["id"], "name": row["name"], "areaId": row["area_id"], "points": row["points"], "wallHeights": []}
                      for row in floor["rooms"]],
            "objects": [{"id": entity_id, "name": "Synthetic light position", "point": [1, 2], "fixture": True, "strip": False, "entityId": entity_id}
                        for entity_id in channels],
            "openings": [], "walls": [],
        }],
    }}


class FloorPlanLinkHistory(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.origin = urlparse(BASE)
        if cls.origin.scheme != "http" or cls.origin.hostname not in ("localhost", "127.0.0.1", "::1"):
            raise RuntimeError("Run only against the isolated loopback Demo House.")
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
        self.history_override = None
        self.house = self.page.request.get(f"{BASE}/api/hierarchy", max_redirects=0).json()
        self.assertEqual(self.house["hierarchy"]["home"]["name"], "Demo House")
        self.page.on("pageerror", lambda error: self.errors.append(str(error)))
        self.page.on("dialog", lambda dialog: (self.errors.append(dialog.message), dialog.dismiss()))

        def guard(route):
            request = route.request
            target = urlparse(request.url)
            same_origin = (target.scheme, target.netloc) == (self.origin.scheme, self.origin.netloc)
            history_path = target.path in (HISTORY_PATH, INGRESS.removesuffix("/") + HISTORY_PATH)
            if same_origin and history_path and request.method == "POST":
                body = request.post_data_json
                ids = body.get("entities", []) if isinstance(body, dict) else []
                if (set(body or {}) == {"entities"} and isinstance(ids, list) and 1 <= len(ids) <= 64
                        and all(isinstance(item, str) and re.fullmatch(r"(?:light|switch|binary_sensor)\.[a-z0-9_]+", item) for item in ids)
                        and len(set(ids)) == len(ids) and "?" not in request.url and request.headers.get("x-taxis-request") == "1"):
                    self.history.append(ids)
                    if self.history_override:
                        self.history_override(route, ids)
                    else:
                        route.fulfill(response=route.fetch(url=BASE + HISTORY_PATH, max_redirects=0))
                    return
            if same_origin and request.method == "GET" and not history_path:
                route.continue_()
            else:
                self.blocked.append((request.method, target.path))
                route.abort()

        self.page.route("**/*", guard)

    def tearDown(self):
        self.context.close()
        self.assertEqual(self.blocked, [])
        self.assertEqual(self.errors, [])

    def open_plan(self, path="/"):
        self.page.goto(f"{BASE}{path}#rooms")
        self.page.get_by_role("button", name="Floor plan", exact=True).click()
        return self.page.get_by_role("region", name="Floor plan", exact=True)

    def proxy_ingress(self):
        ingress_root = BASE + INGRESS

        def ingress_proxy(route):
            request = route.request
            if request.method == "GET" and request.url.startswith(ingress_root):
                route.fulfill(response=route.fetch(url=BASE + "/" + request.url.removeprefix(ingress_root), max_redirects=0))
            else:
                route.fallback()

        self.page.route(f"**{INGRESS}**", ingress_proxy)

    def import_plan(self, plan, with_links=True):
        plan.get_by_label("Import NeonPlan JSON").set_input_files({
            "name": "link-check-fixture.json", "mimeType": "application/json",
            "buffer": json.dumps({"format": "neonplan3d", "version": 1, "building": building(with_links)}).encode(),
        })
        panel = plan.get_by_role("region", name="Plan link check", exact=True)
        expect(panel).to_be_visible()
        return panel

    def open_check(self, panel):
        expect(panel).to_have_count(1)
        summary = panel.get_by_text("Check plan links", exact=True)
        expect(summary).to_have_count(1)
        expect(summary).to_be_visible()
        summary.click()
        return panel.get_by_role("button", name="Check past 7 days", exact=True)

    def check_devices(self, plan, panel):
        panel.get_by_role("combobox", name="Filter by room", exact=True).select_option("0")
        panel.get_by_role("button", name="Check devices", exact=True).click()
        walkthrough = plan.get_by_role("region", name="Room device check", exact=True)
        expect(walkthrough).to_have_count(1)
        expect(walkthrough.get_by_text("Check room devices", exact=True)).to_be_focused()
        expect(plan.get_by_role("combobox", name="Plan room", exact=True)).to_have_value("kitchen-map")

    def capture(self, locator, filename, width):
        self.page.set_viewport_size({"width": width, "height": 1150})
        expect(locator).to_be_visible()
        self.assertEqual(self.page.evaluate("document.documentElement.scrollWidth"), width)
        locator.screenshot(path=screenshot_dir() / filename)

    def test_template_has_no_history_request(self):
        plan = self.open_plan()
        panel = self.import_plan(plan, with_links=False)
        expect(panel).to_contain_text("5 light positions · 0 linked · 0 distinct IDs · 5 unlinked")
        expect(panel).to_contain_text("This plan has no Home Assistant links")
        expect(panel.locator("details")).not_to_have_attribute("open", "")
        expect(self.open_check(panel)).to_be_disabled()
        unlocated = "No clear plan room for 1 opening without contact or tilt."
        expect(panel.get_by_text(unlocated, exact=True)).to_be_visible()
        with self.page.expect_download() as downloaded:
            panel.get_by_role("button", name="Download link report", exact=True).click()
        report = Path(downloaded.value.path()).read_text(encoding="utf-8")
        self.assertIn(unlocated, report.splitlines())
        self.assertNotIn("0 unlinked light positions", report)
        selector = panel.get_by_role("combobox", name="Filter by room", exact=True)
        selector.select_option("1")
        self.assertIn(INERT_NAME, selector.locator("option:checked").inner_text())
        expect(panel.locator("img[src='x']")).to_have_count(0)
        self.assertEqual(self.history, [])

    def test_ingress_skipped_channel_links_only_to_native_history(self):
        self.proxy_ingress()
        panel = self.import_plan(self.open_plan(INGRESS))
        self.open_check(panel)
        link = panel.get_by_role("link", name=f"Open {GROUP} in Home Assistant History", exact=True)
        expect(link).to_have_attribute("href", f"/history?entity_id={GROUP}")
        expect(link).to_have_attribute("target", "_top")
        expect(panel.get_by_role("link", name=re.compile("in Home Assistant History$"))).to_have_count(1)
        row = panel.get_by_role("listitem").filter(has=self.page.get_by_text(MISSING, exact=True))
        expect(row.get_by_text("Missing in Home Assistant", exact=False)).to_be_visible()
        self.assertEqual(self.history, [])

    def test_shared_interruption_summary_export_and_activity_on_narrow_screen(self):
        self.proxy_ingress()
        latest = datetime(2026, 3, 17, 7, 30, tzinfo=timezone.utc)
        as_iso = lambda date: date.isoformat(timespec="milliseconds").replace("+00:00", "Z")
        recent = [{"at": as_iso(latest - timedelta(hours=i)), "channelCount": 3, "areaCount": 2} for i in range(10)]

        def recorder(route, submitted):
            route.fulfill(json={"ok": True, "from": FROM, "until": UNTIL, "interruptions": {"total": 12, "recent": recent}, "channels": [
                {"entityId": MOTION, "kind": "motion", "areaId": "kitchen", "status": "changed", "changeCount": 3,
                 "knownMs": 600000000, "hasGaps": True, "currentUnavailable": True},
            ]})

        self.history_override = recorder
        panel = self.import_plan(self.open_plan(INGRESS))
        button = self.open_check(panel)
        expect(panel.get_by_text("Shared interruptions", exact=False)).to_have_count(0)
        self.assertEqual(self.history, [])
        button.click()
        disclosure = panel.get_by_text("Shared interruptions · 12 detected", exact=True)
        incidents = disclosure.locator("..")
        expect(incidents.get_by_role("listitem")).to_have_count(0)
        disclosure.click()
        expect(incidents.get_by_role("listitem")).to_have_count(10)
        expect(incidents).to_contain_text("History gaps show incomplete Recorder coverage. This check uses explicit state changes.")
        expect(incidents).to_contain_text("Showing the latest 10 of 12 detected.")
        expect(incidents.get_by_role("listitem").first).to_contain_text("3 channels · 2 areas")
        expect(incidents.locator("time").first).to_have_attribute("datetime", recent[0]["at"])
        expect(panel.get_by_text("Unavailable at read", exact=False)).to_be_visible()
        self.capture(incidents, "floor-plan-interruptions-desktop.png", 1440)
        self.capture(incidents, "floor-plan-interruptions-320.png", 320)
        activity = incidents.get_by_role("link", name="Open in Home Assistant Activity", exact=True).first
        expect(activity).to_have_attribute("target", "_top")
        with self.page.expect_download() as downloaded:
            panel.get_by_role("button", name="Download link report", exact=True).click()
        report = Path(downloaded.value.path()).read_text(encoding="utf-8")
        interruption_section = report.split("\nShared interruptions", 1)[1].split("\n\n", 1)[0].splitlines()
        self.assertIn("Showing the latest 10 of 12 detected.", interruption_section)
        self.assertIn("History gaps show incomplete Recorder coverage. This check uses explicit state changes.", interruption_section)
        self.assertEqual([line for line in interruption_section if line.startswith("2026-")],
                         [f"{entry['at']} · 3 channels · 2 areas" for entry in recent])
        self.assertIn("Unavailable at read", next(line for line in report.splitlines() if line.startswith(MOTION + " ·")))
        # The demo window contact exists only with opt-in observation; a missing entity is not submitted.
        window = [WINDOW] if WINDOW in self.house["hierarchy"]["entities"] else []
        self.assertEqual(self.history, [sorted([LIGHT, CABINET, MOTION, PRESENCE, *window, FOREIGN, RELAY])])
        self.page.route(re.compile(re.escape(BASE) + r"/logbook\?"), lambda route: route.fulfill(body="Synthetic Activity destination"))
        activity.click()
        expect(self.page.get_by_text("Synthetic Activity destination", exact=True)).to_be_visible()
        target = urlparse(self.page.url)
        self.assertEqual(target.path, "/logbook")
        self.assertEqual(parse_qs(target.query), {
            "start_date": [as_iso(latest - timedelta(minutes=5))],
            "end_date": [as_iso(latest + timedelta(minutes=10))],
        })

    @unittest.skipUnless(os.environ.get("MOCK_HA_MOTION_OBSERVATION") == "1", "requires opt-in demo Recorder history")
    def test_demo_history_status_and_room_jump(self):
        plan = self.open_plan()
        panel = self.import_plan(plan)
        expect(panel).to_contain_text("5 light positions · 4 linked · 3 distinct IDs · 1 unlinked")
        expect(panel).to_contain_text("3 openings · 2 with contact or tilt · 2 distinct IDs · 1 without contact or tilt")
        expect(panel).to_contain_text("1 motion pin · 1 motion ID · 1 presence pin · 1 presence ID")
        button = self.open_check(panel)
        expect(panel).to_contain_text("9 unique linked channels · 7 eligible for Recorder · 2 skipped.")
        expect(panel).to_contain_text("Area only ·")
        expect(panel).to_contain_text("Skipped channels may still have history in Home Assistant.")
        expect(panel).to_contain_text("Open History in Home Assistant and search by entity ID.")
        expect(panel.get_by_role("link", name=re.compile("in Home Assistant History$"))).to_have_count(0)
        row = lambda entity_id: panel.get_by_role("listitem").filter(has=self.page.get_by_text(entity_id, exact=True))
        expect(row(GROUP)).to_contain_text("Home Assistant group with combined states")
        expect(row(GROUP)).to_contain_text("Skipped by this Recorder check")
        expect(row(MISSING)).to_contain_text("Missing in Home Assistant")
        self.capture(panel, "floor-plan-link-history-skipped-390.png", 390)
        self.page.set_viewport_size({"width": 1440, "height": 1100})
        self.assertEqual(self.history, [])
        button.click()
        summary = panel.get_by_role("status", name="Recorder summary")
        expect(summary).to_contain_text("7 checked · 4 with changes · 2 with no recorded changes · 1 without evidence · 1 with history gaps")
        expect(panel).to_contain_text("No shared interruptions detected in the readable Recorder history for this batch.")
        timestamps = summary.locator("time").evaluate_all("items => items.map(item => item.dateTime)")
        self.assertEqual(datetime.fromisoformat(timestamps[1]) - datetime.fromisoformat(timestamps[0]), timedelta(days=7))
        self.assertEqual(self.history, [sorted([LIGHT, CABINET, MOTION, PRESENCE, WINDOW, FOREIGN, RELAY])])
        panel.get_by_role("combobox", name="Show", exact=True).select_option("checked")
        expect(row(LIGHT)).to_contain_text("4 recorded changes")
        expect(row(MOTION)).to_contain_text("3 recorded changes · History has gaps")
        expect(row(WINDOW)).to_contain_text("2 recorded changes")
        expect(row(FOREIGN)).to_contain_text("Different Home Assistant area")
        expect(row(CABINET)).to_contain_text("No Recorder evidence")
        expect(row(PRESENCE)).to_contain_text("No recorded changes")
        expect(row(RELAY)).to_contain_text("No Home Assistant area · No recorded changes")
        self.capture(panel, "floor-plan-link-history-desktop.png", 1440)
        self.capture(panel, "floor-plan-link-history-390.png", 390)
        opportunity = plan.get_by_role("listitem").filter(has=self.page.get_by_role("button", name="Review Map kitchen on Test floor", exact=True))
        self.assertTrue(opportunity.evaluate("""row => {
            const [text, controls] = [...row.children].map(element => element.getBoundingClientRect());
            return text.width > 240 && controls.top >= text.bottom && Math.abs(controls.left - text.left) < 1;
        }"""), "Room opportunity controls must sit below the full-width text on a 390px viewport.")
        room = panel.get_by_role("combobox", name="Filter by room", exact=True)
        room.select_option("0")
        search = panel.get_by_role("searchbox", name="Find a channel", exact=True)
        search.fill(CABINET)
        expect(row(LIGHT)).to_have_count(0)
        expect(row(CABINET)).to_be_visible()
        with self.page.expect_download() as downloaded:
            panel.get_by_role("button", name="Download link report", exact=True).click()
        report = Path(downloaded.value.path()).read_text(encoding="utf-8")
        self.assertIn(INERT_NAME, report)
        self.assertIn("4 recorded changes", report)
        self.assertIn("3 distinct IDs", report)
        self.assertIn("9 unique linked channels · 7 eligible for Recorder · 2 skipped.", report)
        self.assertIn("Open History in Home Assistant and search by entity ID.", report)
        self.assertIn("Home Assistant group with combined states", next(line for line in report.splitlines() if line.startswith(GROUP + " ·")))
        self.assertIn("Missing in Home Assistant", next(line for line in report.splitlines() if line.startswith(MISSING + " ·")))
        self.check_devices(plan, panel)

    def test_connected_revision_and_batch_clear_pending_history(self):
        revision = 3
        inventory_pending = False
        house = copy.deepcopy(self.house)
        h = house["hierarchy"]
        ids = [f"light.synthetic_spot_{index:02}" for index in range(65)]
        held = []
        for entity_id in ids:
            h["entities"][entity_id] = {**h["entities"][LIGHT], "entityId": entity_id, "name": entity_id, "deviceId": None}
            h["areas"]["kitchen"]["entityIds"].append(entity_id)

        def inventory(route):
            h["fetchedAt"] = datetime.now(timezone.utc).isoformat()
            route.fulfill(json=house)

        def changes(route):
            pending = [{"id": 71, "kind": "entity", "op": "update", "targetId": ids[0], "scope": None,
                        "before": {"area_id": "kitchen"}, "after": {"area_id": "hallway"}, "createdAt": FROM}] if inventory_pending else []
            route.fulfill(json={"ok": True, "changes": pending, "version": "link-pending" if pending else "link-clear"})

        def recorder(route, submitted):
            if not held:
                held.append(route)
                return
            route.fulfill(json={"ok": True, "from": FROM, "until": UNTIL, "interruptions": {"total": 0, "recent": []}, "channels": [
                {"entityId": entity_id, "kind": "light", "areaId": "kitchen", "status": "steady", "changeCount": 0,
                 "knownMs": 604800000, "hasGaps": False, "currentUnavailable": False} for entity_id in submitted
            ]})

        self.history_override = recorder
        self.page.route("**/api/hierarchy*", inventory)
        self.page.route("**/api/changes", changes)
        self.page.route("**/api/floor-plan/plans", lambda route: route.fulfill(json={"ok": True, "plans": [{"id": "main", "name": None, "revision": revision}]}))
        self.page.route("**/api/floor-plan/plans/main", lambda route: route.fulfill(json={"ok": True, "snapshot": connected_snapshot(revision, ids)}))

        plan = self.open_plan()
        plan.get_by_role("button", name="Find Home Assistant plans").click()
        plan.get_by_role("button", name="Load selected plan").click()
        panel = plan.get_by_role("region", name="Plan link check", exact=True)
        read = self.open_check(panel)
        summary = panel.get_by_role("status", name="Recorder summary")
        batch = panel.get_by_role("combobox", name="Recorder batch", exact=True)
        expect(panel).to_contain_text("65 unique linked channels · 65 eligible for Recorder · 0 skipped.")
        expect(batch.locator("option:checked")).to_contain_text("Batch 1 of 2 · IDs 1–64")
        self.assertEqual(self.history, [])
        read.click()
        expect(panel).to_contain_text("Reading seven days of Recorder history")
        batch.select_option("1")
        expect(read).to_be_enabled()
        expect(summary).to_have_count(0)
        read.click()
        expect(summary).to_contain_text("1 checked · 0 with changes · 1 with no recorded changes")
        self.assertEqual(self.history, [ids[:64], [ids[64]]])

        revision = 4
        plan.get_by_role("button", name="Check revision").click()
        expect(read).to_be_disabled()
        expect(summary).to_have_count(0)
        expect(panel).to_contain_text("Check the revision or reload the plan before reading Recorder")
        plan.get_by_role("button", name="Reload open plan").click()
        expect(plan.get_by_text("Revision 4 checked", exact=False)).to_be_visible()
        read = self.open_check(panel)
        expect(read).to_be_enabled()
        expect(summary).to_have_count(0)
        expect(batch.locator("option:checked")).to_contain_text("Batch 1 of 2 · IDs 1–64")
        read.click()
        expect(summary).to_contain_text("64 checked")
        self.check_devices(plan, panel)
        inventory_pending = True
        self.page.get_by_role("button", name="Refresh", exact=True).click()
        expect(read).to_be_disabled()
        expect(summary).to_have_count(0)
        expect(panel).to_contain_text("Review pending inventory changes before reading Recorder")
        self.assertEqual(self.history, [ids[:64], [ids[64]], ids[:64]])


if __name__ == "__main__":
    unittest.main()
