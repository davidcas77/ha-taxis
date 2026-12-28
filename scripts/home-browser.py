"""Room-first Home regressions against the isolated Home Assistant mock."""

import copy
import json
import re
import unittest
import urllib.request
from playwright.sync_api import expect, sync_playwright
from browser_common import BASE, launch, screenshot_dir


def read_json(path):
    with urllib.request.urlopen(BASE + path, timeout=20) as response:
        return json.load(response)


class HomeRegression(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.original = read_json("/api/hierarchy")
        if cls.original.get("hierarchy", {}).get("home", {}).get("name") != "Demo House":
            raise RuntimeError("Run this scenario against the documented mock Home Assistant.")
        cls.health = read_json("/api/health/report")
        cls.pw = sync_playwright().start()
        cls.browser = launch(cls.pw)

    @classmethod
    def tearDownClass(cls):
        cls.browser.close()
        cls.pw.stop()

    def setUp(self):
        self.body = copy.deepcopy(self.original)
        self.context = self.browser.new_context(viewport={"width": 1440, "height": 1010}, color_scheme="dark")
        self.page = self.context.new_page()
        self.page.set_default_timeout(12000)
        self.writes = []
        self.errors = []
        self.page.on("pageerror", lambda error: self.errors.append(str(error)))

        def guard(route):
            if route.request.method in ("GET", "HEAD"):
                route.continue_()
            else:
                self.writes.append((route.request.method, route.request.url))
                route.fulfill(status=409, json={"ok": False, "error": "Unexpected write in Home browser test"})

        self.page.route("**/api/**", guard)
        self.stub_read("**/api/hierarchy*", lambda url: self.body)
        self.stub_read("**/api/settings/guide", lambda url: {"ok": True, "guide": {"areas": {}}, "revision": "0"})

    def stub_read(self, pattern, response):
        def handle(route):
            if route.request.method == "GET":
                route.fulfill(json=response(route.request.url))
            else:
                route.fallback()

        self.page.route(pattern, handle)

    def tearDown(self):
        self.context.close()
        self.assertEqual(self.writes, [])
        self.assertEqual(self.errors, [])

    def open_home(self):
        self.page.goto(BASE + "/#guide")
        expect(self.page.get_by_role("heading", name="Overview", exact=True)).to_be_visible()

    def report_with_shared_cause(self):
        body = copy.deepcopy(self.health)
        body["report"]["findings"] = [
            {
                "id": f"references:automation:{item}",
                "check": "references",
                "severity": "error",
                "item": {"kind": "automation", "id": item, "entityId": None, "name": label},
                "entity": "binary_sensor.unmapped_contact",
                "entities": ["binary_sensor.unmapped_contact"],
                "title": f"{label} uses an entity that does not exist",
                "detail": f"{label} refers to the same contact.",
            }
            for item, label in [("entry_alarm", "Entry alarm"), ("entry_reminder", "Entry reminder")]
        ]
        return body

    def test_home_shows_evidence_and_filters_health_without_writes(self):
        self.stub_read("**/api/health/report*", lambda url: self.report_with_shared_cause())
        self.stub_read(
            "**/api/health/repairs",
            lambda url: {
                "ok": True,
                "repairs": [
                    {"domain": "automation", "title": "Check notification action", "severity": "warning", "createdAt": None, "fixable": True}
                ],
                "total": 1,
            },
        )
        self.open_home()
        main = self.page.get_by_role("main")
        expect(main).to_contain_text(re.compile(r"\d+ rooms · [\d,]+ devices · [\d,]+ active entities"))
        expect(main.get_by_title(re.compile("^Home Assistant read "))).to_contain_text("Read ")
        rooms = self.page.get_by_role("table", name="Rooms")
        expect(rooms.get_by_role("columnheader")).to_have_text(["Room", "Has", "Can have", "Check"])
        expect(rooms.locator("tbody td:nth-child(3)").filter(has_text=re.compile(r"^\d+$"))).not_to_have_count(0)
        health = self.page.get_by_role("region", name="Needs attention")
        issue = health.get_by_role("link", name=re.compile("Entry alarm and 1 other use a missing sensor"))
        expect(issue).to_have_count(1)
        expect(health.get_by_role("link", name="1 Home Assistant repair")).to_be_visible()
        expect(health.get_by_text("Lights without an area")).to_have_count(0)
        expect(self.page.get_by_role("heading", name="How Taxis builds your home")).to_have_count(0)
        self.page.screenshot(path=screenshot_dir() / "home-desktop.png")
        issue.click()
        expect(self.page).to_have_url(re.compile(r"#health/finding/missing-reference%3Abinary_sensor\.unmapped_contact$"))
        row = self.page.get_by_role("button", name="Missing binary_sensor.unmapped_contact", exact=True)
        expect(row).to_have_attribute("aria-expanded", "true")
        expect(row).to_be_in_viewport()
        expect(main).to_contain_text("Entry alarm refers to the same contact.")
        expect(main).to_contain_text("Entry reminder refers to the same contact.")
        expect(main).to_contain_text("Next step: Verify the intended sensor")
        expect(main.get_by_text("Check notification action")).to_be_visible()
        self.page.reload()
        expect(row).to_have_attribute("aria-expanded", "true")
        # An old link to one check still filters the table.
        self.page.goto(BASE + "/#health/references")
        expect(self.page.get_by_role("combobox", name="Check", exact=True)).to_have_value("references")
        expect(row).to_have_attribute("aria-expanded", "false")
        # A link to a finding that is gone is harmless.
        self.page.goto(BASE + "/#health/finding/gone")
        expect(row).to_have_attribute("aria-expanded", "false")
        self.page.goto(BASE + "/#guide")
        self.page.get_by_text("Whole-house guide", exact=True).click()
        expect(self.page.get_by_role("heading", name="How Taxis builds your home")).to_be_visible()
        expect(self.page.get_by_role("region", name="Automation ideas").get_by_role("link")).not_to_have_count(0)

    def test_one_integration_incident_explains_six_unavailable_readings(self):
        report = copy.deepcopy(self.health)
        bridge_ids = {"unavailable:device:demo_cellar_monitor", "unavailable:device:demo_garage_monitor"}
        report["report"]["findings"] = [
            finding for finding in report["report"]["findings"]
            if finding["id"] in bridge_ids or finding["title"].startswith("Hall PIR has not reported")
        ]
        self.assertEqual(len(report["report"]["findings"]), 3)
        self.assertEqual(report["report"]["readAt"], self.body["hierarchy"]["fetchedAt"])
        self.stub_read("**/api/health/report*", lambda url: report)
        self.open_home()
        health = self.page.get_by_role("region", name="Needs attention")
        summary = health.get_by_text("Cellar MQTT bridge has a problem", exact=True)
        expect(health.get_by_role("link", name=re.compile("Hall PIR has not reported"))).to_be_visible()
        expect(health.get_by_role("link", name=re.compile("climate monitor has not reported"))).to_have_count(0)
        summary.click()
        expect(health).to_contain_text("Cellar MQTT bridge · 6 entities unavailable")
        health.get_by_role("link", name="Details in Health").click()
        expect(self.page).to_have_url(re.compile(r"#health/integrations$"))
        incidents = self.page.get_by_role("region", name="Integration issues", exact=True)
        expect(incidents.get_by_role("article")).to_have_count(1)
        bridge = incidents.get_by_role("article", name="Cellar MQTT bridge")
        expect(bridge).to_contain_text("6 sensors unavailable across 2 rooms")
        expect(bridge).to_contain_text("Settings › Devices & services")
        expect(bridge.get_by_text("Connection refused", exact=False)).not_to_be_visible()
        bridge.get_by_text("Show integration evidence", exact=True).click()
        expect(bridge.get_by_text("Connection refused", exact=False)).to_be_visible()
        expect(bridge.get_by_text("sensor.cellar_bridge_pressure", exact=True)).to_be_visible()
        expect(bridge.get_by_text("sensor.garage_bridge_pressure", exact=True)).to_be_visible()
        expect(bridge).not_to_contain_text("sensor.garage_bridge_signal")
        expect(bridge).not_to_contain_text("sensor.workshop_bridge_temperature")
        self.page.set_viewport_size({"width": 360, "height": 800})
        self.assertEqual(self.page.evaluate("document.documentElement.scrollWidth"), 360)
        self.page.screenshot(path=screenshot_dir() / "home-integration-incident-mobile.png")
        bridge.get_by_role("button", name="Garage", exact=True).click()
        expect(self.page).to_have_url(re.compile(r"#guide/garage$"))
        incident = self.page.get_by_role("region", name="Integration issues in this room").get_by_role("article", name="Cellar MQTT bridge")
        expect(incident).to_be_visible()
        expect(incident).to_contain_text("3 sensors unavailable in this room · 6 unavailable in total")
        incident.get_by_text("Show integration evidence", exact=True).click()
        expect(incident.get_by_text("sensor.garage_bridge_pressure", exact=True)).to_be_visible()
        expect(incident.get_by_text("sensor.cellar_bridge_pressure", exact=True)).to_have_count(0)
        expect(incident.get_by_role("button", name="Cellar", exact=True)).to_be_visible()

    def test_phone_chooses_room_from_long_list_and_resumes_after_reload(self):
        h = self.body["hierarchy"]
        floor = {"id": "guest_floor", "name": "Όροφος δοκιμής", "level": 2, "icon": None, "areaIds": []}
        for number in range(1, 30):
            area_id = f"guest_{number}"
            h["areas"][area_id] = {
                "id": area_id, "name": f"Δωμάτιο {number}", "floorId": floor["id"], "icon": None, "labels": [],
                "temperatureEntityId": None, "humidityEntityId": None, "deviceIds": [], "entityIds": [],
            }
            floor["areaIds"].append(area_id)
        h["floors"].append(floor)
        h["counts"]["areas"] = len(h["areas"])
        h["counts"]["floors"] = len(h["floors"])
        self.page.set_viewport_size({"width": 360, "height": 800})
        self.open_home()
        expect(self.page.get_by_role("link", name=re.compile("^Continue: "))).to_have_count(0)
        attention = self.page.get_by_role("region", name="Needs attention")
        expect(attention.locator("ol a").filter(visible=True)).to_have_count(3)
        tops = [self.page.get_by_role("heading", name=name).bounding_box()["y"] for name in ("Needs attention", "Rooms")]
        tops.append(self.page.get_by_role("button", name="Go live", exact=True).bounding_box()["y"])
        self.assertEqual(tops, sorted(tops))
        table = self.page.get_by_role("table", name="Rooms")
        self.assertGreaterEqual(table.get_by_role("row", name=re.compile("Kitchen")).bounding_box()["height"], 44)
        expect(table.get_by_role("button", name=re.compile("^Δωμάτιο 29"))).to_have_count(0)
        table.get_by_role("button", name=re.compile(r"rooms? with nothing to set up yet$")).click()
        expect(table.get_by_role("button", name=re.compile("^Δωμάτιο 29"))).to_be_visible()
        self.page.get_by_role("textbox", name="Search rooms").fill("οροφοσ δοκιμησ δωματιο 29")
        # Its floor holds the most rooms, so the row does not repeat it.
        expect(table.get_by_role("button")).to_have_text(["Δωμάτιο 29"])
        self.page.get_by_role("textbox", name="Search rooms").fill("zzz")
        expect(self.page.get_by_text("No rooms match your search.")).to_be_visible()
        self.page.get_by_role("navigation", name="Pages").get_by_role("button", name="Rooms", exact=True).click()
        expect(self.page.get_by_role("heading", name="Rooms", exact=True)).to_be_visible()
        floor_list = self.page.get_by_role("region", name="Όροφος δοκιμής", exact=True)
        expect(floor_list).not_to_be_visible()
        self.page.get_by_text(re.compile(r"^Empty areas \(")).click()
        expect(floor_list).to_be_visible()
        expect(floor_list.get_by_role("button")).to_have_count(29)
        search = self.page.get_by_role("textbox", name="Search rooms")
        search.fill("zzz")
        expect(self.page.get_by_text("No rooms match your search.")).to_be_visible()
        search.fill("οροφοσ δοκιμησ δωματιο 29")
        floor_list.get_by_role("button", name=re.compile(r"^Δωμάτιο 29")).click()
        expect(self.page).to_have_url(re.compile(r"#guide/guest_29$"))
        expect(self.page.get_by_role("heading", name="Δωμάτιο 29", exact=True)).to_be_visible()
        self.page.get_by_text("Room audit", exact=True).click()
        expect(self.page.get_by_role("region", name="Room overview")).to_contain_text("No devices or entities are assigned")
        self.page.get_by_role("button", name="All rooms", exact=True).click()
        expect(self.page.get_by_role("textbox", name="Search rooms")).to_have_value("οροφοσ δοκιμησ δωματιο 29")
        self.page.get_by_role("button", name=re.compile(r"^Δωμάτιο 29")).click()
        self.page.get_by_role("navigation", name="Room navigation").get_by_role("button", name="Overview", exact=True).click()
        resume = self.page.get_by_role("link", name="Continue: Δωμάτιο 29")
        expect(resume).to_be_visible()
        self.page.reload()
        expect(resume).to_be_visible()
        self.assertEqual(self.page.evaluate("document.documentElement.scrollWidth"), 360)
        self.page.screenshot(path=screenshot_dir() / "home-mobile.png")
        resume.click()
        expect(self.page).to_have_url(re.compile(r"#guide/guest_29$"))

    def test_home_search_is_available_during_read_failure_and_health_can_retry(self):
        self.stub_read(
            "**/api/settings/guide",
            lambda url: {"ok": False, "error": "Could not load saved room decisions"},
        )

        def report(url):
            return self.report_with_shared_cause() if "refresh=1" in url else {"ok": False, "error": "Mock Health read failed"}

        self.stub_read("**/api/health/report*", report)
        self.open_home()
        expect(self.page.get_by_role("button", name="Retry reading room decisions")).to_be_visible()
        health = self.page.get_by_role("region", name="Needs attention")
        expect(health.get_by_role("alert")).to_contain_text("Health checks could not be read.")
        health.get_by_role("button", name="Retry Health").click()
        expect(health.get_by_role("link", name=re.compile("use a missing sensor"))).to_be_visible()
        search = self.page.get_by_role("textbox", name="Search rooms")
        search.fill("kitchen")
        rooms = self.page.get_by_role("table", name="Rooms")
        # Saved room decisions failed, so the rooms show without counts.
        expect(rooms.get_by_role("row", name=re.compile("Kitchen")).locator("td:nth-child(3)")).to_have_text("")
        rooms.get_by_role("button", name=re.compile("^Kitchen")).click()
        expect(self.page).to_have_url(re.compile(r"#guide/kitchen$"))

    def test_overview_fits_one_screen_and_an_issue_opens_its_own_finding(self):
        self.page.set_viewport_size({"width": 1440, "height": 900})
        self.open_home()
        rooms = self.page.get_by_role("table", name="Rooms").locator("tbody tr").filter(has=self.page.locator("td:nth-child(4)"))
        expect(rooms.nth(9)).to_be_visible()
        for number in range(10):
            expect(rooms.nth(number)).to_be_in_viewport(ratio=1)
        for name in ("Rooms", "Needs attention"):
            expect(self.page.get_by_role("heading", name=name)).to_be_in_viewport(ratio=1)
        expect(self.page.get_by_role("button", name="Go live", exact=True)).to_be_in_viewport(ratio=1)
        issue = self.page.get_by_role("region", name="Needs attention").locator("ol a").nth(2)
        title = issue.locator("span[title]").get_attribute("title")
        issue.click()
        expect(self.page).to_have_url(re.compile(r"#health/finding/"))
        linked = self.page.locator("tr[data-linked]")
        expect(linked).to_have_count(1)
        expect(linked).to_be_in_viewport()
        expect(linked.locator("button[aria-expanded]")).to_have_attribute("aria-expanded", "true")
        self.assertIn("Garden watering", title)
        expect(linked).to_contain_text("Garden watering")
        self.page.go_back()
        self.page.set_viewport_size({"width": 360, "height": 800})
        expect(self.page.get_by_role("table", name="Rooms")).to_be_visible()
        self.assertEqual(self.page.evaluate("document.documentElement.scrollWidth"), 360)
        self.assertEqual(self.page.evaluate("(() => { const m = document.querySelector('main'); return m.scrollWidth - m.clientWidth })()"), 0)

    def twenty_nine_rooms(self):
        """The Demo House grown to 29 rooms, 14 with something to offer, and 8 failing integrations."""
        h = self.body["hierarchy"]
        with_something = len(h["areas"]) - 1
        light = h["entities"]["light.living_lamp"]
        motion = {**h["entities"]["binary_sensor.living_presence"], "deviceClass": "motion"}
        floor = h["floors"][0]
        for number in range(29 - len(h["areas"])):
            area_id = f"more_{number}"
            entity_ids = []
            if with_something < 14:
                with_something += 1
                for source in (light, motion):
                    entity_id = f"{source['domain']}.{area_id}"
                    h["entities"][entity_id] = {
                        **source, "entityId": entity_id, "name": entity_id, "areaId": area_id, "ownAreaId": area_id, "deviceId": None,
                    }
                    entity_ids.append(entity_id)
            h["areas"][area_id] = {
                "id": area_id, "name": f"Sample room {number}", "floorId": floor["id"], "icon": None, "labels": [],
                "temperatureEntityId": None, "humidityEntityId": None, "deviceIds": [], "entityIds": entity_ids,
            }
            floor["areaIds"].append(area_id)
        h["counts"]["areas"] = len(h["areas"])
        template = next(iter(h["configEntries"].values()))
        failing = sum(entry["state"] != "loaded" for entry in h["configEntries"].values())
        for number in range(8 - failing):
            key = f"sample_{number}"
            h["configEntries"][key] = {**template, "id": key, "title": f"Sample bridge {number}", "state": "setup_retry", "disabledBy": None}

    def test_twenty_nine_rooms_fit_one_screen(self):
        self.twenty_nine_rooms()
        self.page.set_viewport_size({"width": 1440, "height": 900})
        held = []
        self.page.route("**/api/settings/guide", lambda route: held.append(route))
        self.open_home()
        table = self.page.get_by_role("table", name="Rooms")
        expect(table.locator("tbody tr[aria-hidden]")).to_have_count(8)
        expect(table.get_by_role("button")).to_have_count(0)
        top = table.bounding_box()["y"]
        for route in held:
            route.fulfill(json={"ok": True, "guide": {"areas": {}}, "revision": "0"})
        fold = table.get_by_role("button", name="15 rooms with nothing to set up yet")
        expect(fold).to_be_in_viewport(ratio=1)
        expect(table.locator("tbody tr[aria-hidden]")).to_have_count(0)
        self.assertEqual(table.bounding_box()["y"], top)
        attention = self.page.get_by_role("region", name="Needs attention")
        expect(attention.get_by_text("8 integrations have a problem")).to_be_visible()
        expect(attention.locator("ol a").filter(visible=True)).to_have_count(5)
        expect(self.page.get_by_role("button", name="Go live", exact=True)).to_be_in_viewport(ratio=1)
        self.page.screenshot(path=screenshot_dir() / "overview-29-rooms.png")

    def test_phone_rooms_stay_put_when_health_arrives(self):
        self.page.set_viewport_size({"width": 360, "height": 800})
        held = []
        self.page.route("**/api/health/report*", lambda route: held.append(route))
        self.page.route("**/api/health/repairs", lambda route: held.append(route))
        self.open_home()
        heading = self.page.get_by_role("heading", name="Rooms", exact=True)
        first_room = self.page.get_by_role("table", name="Rooms").get_by_role("button").first
        expect(first_room).to_be_visible()
        attention = self.page.get_by_role("region", name="Needs attention")
        expect(attention.get_by_text("Reading Health checks…")).to_be_visible()
        top, first_top = heading.bounding_box()["y"], first_room.bounding_box()["y"]
        self.page.screenshot(path=screenshot_dir() / "overview-390-loading.png")
        for route in held:
            route.continue_()
        expect(attention.locator("ol a").filter(visible=True)).to_have_count(3)
        expect(attention.get_by_role("link", name=re.compile("Home Assistant repair"))).to_be_visible()
        self.assertEqual((heading.bounding_box()["y"], first_room.bounding_box()["y"]), (top, first_top))

    def test_no_rooms_offers_area_organization_and_ignores_stale_resume(self):
        h = self.body["hierarchy"]
        h["areas"], h["looseAreaIds"], h["entities"], h["devices"] = {}, [], {}, {}
        for floor in h["floors"]:
            floor["areaIds"] = []
        h["counts"]["areas"] = 0
        self.page.add_init_script('localStorage.setItem("taxis:last-worked-room", "removed_room")')
        self.open_home()
        expect(self.page.get_by_text("No rooms yet.", exact=False)).to_be_visible()
        expect(self.page.get_by_role("link", name=re.compile("^Continue: "))).to_have_count(0)
        self.page.get_by_role("button", name="Manage floors and areas").click()
        expect(self.page).to_have_url(re.compile(r"#organize/spaces$"))


if __name__ == "__main__":
    unittest.main()
