"""Rooms overview regressions and large-house timing against the isolated mock."""

import copy
import json
import re
import time
import unittest
import urllib.request

from playwright.sync_api import expect, sync_playwright

from browser_common import BASE, launch, screenshot_dir

NEWER = "2099-01-01T00:00:00Z"


def fixture(original, large=False):
    body = copy.deepcopy(original)
    h = body["hierarchy"]
    entity_shape = next(iter(h["entities"].values()))
    h.update(entities={}, areas={}, devices={}, looseAreaIds=[], unassignedEntityIds=[], configEntries={})
    floor = {"id": "test_floor", "name": "Όροφος δοκιμής", "level": 1, "icon": None, "areaIds": []}
    h["floors"] = [floor, {**floor, "id": "empty_floor", "name": "Unused floor", "areaIds": []}]
    names = ["Lamp-only room", "Landing", "Kitchen", "Future room", "Garden"]
    if large:
        names += [f"Studio {number:02}" for number in range(6, 30)]
    for index, name in enumerate(names, 1):
        area_id = f"room_{index:02}"
        h["areas"][area_id] = {
            "id": area_id, "name": name, "floorId": floor["id"], "icon": None, "labels": [],
            "temperatureEntityId": None, "humidityEntityId": None, "deviceIds": [], "entityIds": [],
        }
        floor["areaIds"].append(area_id)

    def entity(entity_id, name, area, device_class=None, state="off", platform="demo", members=None):
        room_id = f"room_{area:02}" if area is not None else None
        h["entities"][entity_id] = {
            **entity_shape, "entityId": entity_id, "name": name, "domain": entity_id.split(".")[0], "state": state,
            "unit": None, "deviceClass": device_class, "deviceId": None, "areaId": room_id, "ownAreaId": room_id,
            "areaFromEntity": False, "labels": [], "categories": {}, "categoryScope": None, "members": members or [],
            "maintenance": False, "disabled": False, "hidden": False, "disabledBy": None, "hiddenBy": None,
            "needsOwnName": False, "inRegistry": True, "platform": platform, "configEntryId": None, "restored": False,
        }
        if room_id:
            h["areas"][room_id]["entityIds"].append(entity_id)
        else:
            h["unassignedEntityIds"].append(entity_id)

    entity("light.work_lamp", "Working lamp", 1)
    entity("light.landing_wall", "Landing wall light", 2)
    entity("binary_sensor.landing_pir", "Landing PIR", 2, "motion", "unavailable")
    entity("light.kitchen_ceiling", "Kitchen ceiling", 3)
    entity("binary_sensor.kitchen_motion", "Kitchen motion", None, "motion")
    entity("light.garden_path", "Garden path light", 5)
    inventory = {"entities": {}, "areas": {"room_05": {"type": "exterior"}}}

    if large:
        occupied = [index for index in range(1, len(names) + 1) if index != 4]
        for area in occupied:
            entity(f"input_boolean.room_{area:02}_override", "Manual override", area, platform="input_boolean")
            entity(f"timer.room_{area:02}_hold", "Hold timer", area, state="idle", platform="timer")
        for number in range(5200 - len(h["entities"])):
            entity_id = f"sensor.fixture_temperature_{number}"
            area = None if number % 4 == 0 else occupied[number % len(occupied)]
            entity(entity_id, f"Temperature point {number}", area, "temperature", state="19.3")
            if number % 5 == 0:
                inventory["entities"][entity_id] = {"counts": False}

    h["counts"] = {
        "areas": len(names), "floors": len(h["floors"]), "devices": 0, "entities": len(h["entities"]),
        "disabledEntities": 0, "unassigned": len(h["unassignedEntityIds"]),
    }
    return body, inventory


class RoomsOverviewRegression(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        with urllib.request.urlopen(BASE + "/api/hierarchy", timeout=20) as response:
            cls.original = json.load(response)
        if cls.original.get("hierarchy", {}).get("home", {}).get("name") != "Demo House":
            raise RuntimeError("Run this scenario against the documented mock Home Assistant.")
        cls.pw = sync_playwright().start()
        cls.browser = launch(cls.pw)

    @classmethod
    def tearDownClass(cls):
        cls.browser.close()
        cls.pw.stop()

    def setUp(self):
        self.body, self.inventory = fixture(self.original)
        self.context = self.browser.new_context(viewport={"width": 1440, "height": 1010}, color_scheme="dark")
        self.page = self.context.new_page()
        self.page.set_default_timeout(10000)
        self.writes = []
        self.errors = []
        self.reads = []
        self.recipe_mode = "ok"
        self.page.on("pageerror", lambda error: self.errors.append(str(error)))
        self.page.on("request", lambda request: self.reads.append(request.url) if request.method == "GET" else None)

        def guard(route):
            if route.request.method in ("GET", "HEAD"):
                route.continue_()
            else:
                self.writes.append((route.request.method, route.request.url))
                route.fulfill(status=409, json={"ok": False, "error": "Unexpected write in Rooms browser test"})

        self.page.route("**/api/**", guard)
        self.stub("**/api/hierarchy*", lambda: self.body)
        self.stub("**/api/settings/inventory", lambda: {"ok": True, "inventory": self.inventory, "revision": "0"})
        self.stub("**/api/settings/guide", lambda: {"ok": True, "guide": {"areas": {}}, "revision": "0"})
        self.stub("**/api/recipes/state*", self.recipe_read)

    def stub(self, pattern, response):
        def handle(route):
            if route.request.method == "GET":
                route.fulfill(json=response())
            else:
                route.fallback()
        self.page.route(pattern, handle)

    def recipe_read(self):
        if self.recipe_mode == "failed":
            return {"ok": False, "error": "Read failed"}
        if self.recipe_mode == "newer":
            at = NEWER
        else:
            at = self.body["hierarchy"]["fetchedAt"] if self.recipe_mode == "ok" else "2025-01-01T00:00:00Z"
        return {
            "ok": True, "fetchedAt": at,
            "installed": {"blueprints": {}, "automations": {}, "scripts": {}, "timers": {}, "controllers": {}},
        }

    def tearDown(self):
        self.context.close()
        self.assertEqual(self.writes, [])
        self.assertEqual(self.errors, [])

    def open_rooms(self):
        self.page.goto(BASE + "/#rooms", wait_until="domcontentloaded")
        expect(self.page.get_by_role("heading", name="Rooms", exact=True)).to_be_visible()

    def test_room_findings_and_filters_retain_context_on_return(self):
        self.open_rooms()
        expect(self.page.get_by_text("Empty areas (1)", exact=True)).to_be_visible()
        self.page.get_by_text("Floors with no areas (1)", exact=True).click()
        expect(self.page.get_by_text("Unused floor", exact=True)).to_be_visible()
        outcome = self.page.get_by_role("combobox", name="Automation outcome")
        view = self.page.get_by_role("combobox", name="Room follow-up")
        outcome.select_option("motion_lights")
        self.page.get_by_role("button", name=re.compile("^Lamp-only room")).get_by_text("Occupancy start source · missing from the room").wait_for()
        landing = self.page.get_by_role("button", name=re.compile("^Landing"))
        expect(landing).to_contain_text("Occupancy start source · unavailable")
        expect(landing).to_contain_text("1 light reporting")
        expect(self.page.get_by_role("button", name=re.compile("^Garden"))).to_have_count(0)
        expect(self.page.get_by_role("button", name=re.compile("^Kitchen"))).to_contain_text("Occupancy start source · possible assignment")
        self.assertEqual(sum("/api/recipes/state" in url for url in self.reads), 1)
        self.assertFalse(any("light-controllers" in url for url in self.reads))

        view.select_option("assignments")
        expect(landing).to_have_count(0)
        self.page.get_by_role("textbox", name="Search rooms").fill("οροφοσ κου")
        expect(self.page.get_by_text("No rooms match these filters.", exact=True)).to_be_visible()
        self.page.get_by_role("textbox", name="Search rooms").fill("οροφοσ kitchen")
        self.page.get_by_role("button", name=re.compile("^Kitchen")).click()
        expect(self.page).to_have_url(re.compile(r"#guide/room_03$"))
        self.page.get_by_text("Room audit", exact=True).click()
        expect(self.page.get_by_role("region", name="Room overview")).to_be_visible()
        self.page.get_by_role("button", name="All rooms", exact=True).click()
        expect(outcome).to_have_value("motion_lights")
        expect(view).to_have_value("assignments")
        expect(self.page.get_by_role("textbox", name="Search rooms")).to_have_value("οροφοσ kitchen")
        expect(self.page.get_by_role("button", name=re.compile("^Kitchen"))).to_be_visible()

    def test_installation_failure_leaves_equipment_and_navigation_available(self):
        self.recipe_mode = "failed"
        self.open_rooms()
        expect(self.page.get_by_role("alert").get_by_text("Automation installation could not be read.", exact=True)).to_be_visible()
        self.page.get_by_role("combobox", name="Automation outcome").select_option("motion_lights")
        expect(self.page.get_by_role("button", name=re.compile("^Lamp-only room"))).to_contain_text("Occupancy start source · missing from the room")
        self.recipe_mode = "stale"
        self.page.get_by_role("button", name="Retry reading automation installation").click()
        expect(self.page.get_by_text("Automation installation could not be matched to this Home Assistant read.", exact=True)).to_be_visible()

    def newer_body(self):
        body = copy.deepcopy(self.body)
        body["hierarchy"]["fetchedAt"] = NEWER
        return body

    def hierarchy_reads(self):
        return [url for url in self.reads if "/api/hierarchy" in url]

    def test_newer_installation_read_is_caught_up_once_without_a_warning(self):
        self.recipe_mode = "newer"
        served = []

        def hierarchy():
            served.append(True)
            return self.body if len(served) == 1 else self.newer_body()

        self.stub("**/api/hierarchy*", hierarchy)
        self.open_rooms()
        self.page.get_by_role("combobox", name="Automation outcome").select_option("motion_lights")
        expect(self.page.get_by_role("button", name=re.compile("^Lamp-only room"))).to_contain_text("Occupancy start source · missing from the room")
        self.page.wait_for_load_state("networkidle")
        expect(self.page.get_by_text("Automation installation could not be", exact=False)).to_have_count(0)
        self.assertEqual(len(self.hierarchy_reads()), 2)
        self.assertFalse(any("refresh=1" in url for url in self.hierarchy_reads()))

    def test_retry_clears_the_warning_once_the_reads_can_match(self):
        self.recipe_mode = "newer"
        self.open_rooms()
        warning = self.page.get_by_text("Automation installation could not be matched to this Home Assistant read.", exact=True)
        expect(warning).to_be_visible()
        self.page.wait_for_load_state("networkidle")
        self.assertEqual(len(self.hierarchy_reads()), 2)
        self.stub("**/api/hierarchy*", self.newer_body)
        with self.page.expect_response("**/api/hierarchy*"):
            self.page.get_by_role("button", name="Retry reading automation installation").click()
        self.page.get_by_role("combobox", name="Automation outcome").select_option("motion_lights")
        expect(self.page.get_by_role("button", name=re.compile("^Lamp-only room"))).to_contain_text("Occupancy start source · missing from the room")
        expect(warning).to_have_count(0)
        self.assertEqual(len(self.hierarchy_reads()), 3)

    def test_large_house_opens_and_searches_at_phone_width(self):
        self.body, self.inventory = fixture(self.original, large=True)
        self.page.set_viewport_size({"width": 360, "height": 800})
        started = time.monotonic()
        self.open_rooms()
        expect(self.page.get_by_role("button", name=re.compile("^Lamp-only room"))).to_contain_text(
            "Automatic lighting · occupancy start source · missing from the room"
        )
        overview_seconds = time.monotonic() - started
        search = self.page.get_by_role("textbox", name="Search rooms")
        started = time.monotonic()
        search.fill("studio 29")
        expect(self.page.get_by_role("button", name=re.compile("^Studio 29"))).to_be_visible()
        expect(self.page.get_by_role("button", name=re.compile("^Lamp-only room"))).to_have_count(0)
        search_seconds = time.monotonic() - started
        print(f"Rooms (29 rooms, 5,200 entities) opened in {overview_seconds:.2f}s and filtered in {search_seconds:.2f}s", flush=True)
        self.assertLess(overview_seconds, 6.0)
        self.assertLess(search_seconds, 1.0)
        self.assertEqual(self.page.evaluate("document.documentElement.scrollWidth"), 360)
        self.page.screenshot(path=screenshot_dir() / "rooms-large-house-mobile.png")


class RoomsOverviewAgainstTheServer(unittest.TestCase):
    """No stubs: the server answers for the read the page shows, however old it is by then."""

    def test_rooms_opened_after_the_cache_time_needs_no_second_read(self):
        with sync_playwright() as playwright:
            browser = launch(playwright)
            page = browser.new_page()
            reads = []
            page.on("request", lambda request: reads.append(request.url) if "/api/hierarchy" in request.url else None)
            page.goto(BASE + "/#changes", wait_until="networkidle")
            page.wait_for_timeout(31_000)
            page.goto(BASE + "/#rooms")
            with page.expect_response("**/api/recipes/state*"):
                pass
            page.wait_for_load_state("networkidle")
            expect(page.get_by_role("heading", name="Rooms", exact=True)).to_be_visible()
            expect(page.get_by_text("Reading automation installation", exact=False)).to_have_count(0)
            expect(page.get_by_text("Automation installation could not be", exact=False)).to_have_count(0)
            self.assertEqual(len(reads), 1)
            browser.close()


if __name__ == "__main__":
    unittest.main()
