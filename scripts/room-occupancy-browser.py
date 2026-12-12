"""Exercise the room occupancy comparison with an isolated demo and synthetic history."""

import os
import re
import unittest
from urllib.parse import parse_qs, urlparse

from playwright.sync_api import expect, sync_playwright

from browser_common import BASE, launch, screenshot_dir

FLAG = "input_boolean.fixture_occupancy"
MOTION = "binary_sensor.kitchen_motion"
PROXY = "binary_sensor.fixture_workstation_activity"
PROXY_DUPLICATE = "binary_sensor.fixture_other_workstation_activity"
TIMER = "timer.fixture_occupancy_hold"
MINUTE = 60_000
DEMO_FLAG = "input_boolean.demo_hallway_occupied"
DEMO_MOTION = "binary_sensor.demo_motion_group"
DEMO_PRESENCE = "binary_sensor.demo_hallway_presence"


class RoomOccupancyBrowser(unittest.TestCase):
    def test_selects_an_unassigned_flag_and_optional_workstation_or_timer(self):
        with sync_playwright() as playwright:
            browser = launch(playwright)
            page = browser.new_page(viewport={"width": 360, "height": 780})
            page.set_default_timeout(10000)
            self.assertEqual(page.request.get(BASE + "/api/hierarchy").json()["hierarchy"]["home"]["name"], "Demo House")
            reads, writes = [], []

            def hierarchy(route):
                original = route.fetch()
                body = original.json()
                entities = body["hierarchy"]["entities"]
                base = entities["binary_sensor.kitchen_occupied"]
                for entity_id, name, domain, platform, state in [
                    (FLAG, "Fixture occupancy flag", "input_boolean", "input_boolean", "on"),
                    (PROXY, "Fixture workstation activity", "binary_sensor", "demo", "off"),
                    (PROXY_DUPLICATE, "Fixture workstation activity", "binary_sensor", "demo", "off"),
                    (TIMER, "Fixture hold timer", "timer", "timer", "idle"),
                ]:
                    entities[entity_id] = {
                        **base, "entityId": entity_id, "name": name, "domain": domain, "platform": platform,
                        "state": state, "areaId": None, "ownAreaId": None, "deviceClass": None,
                        "role": "sensor" if domain == "binary_sensor" else "helper", "members": [],
                        "disabled": False, "hidden": False, "maintenance": False, "restored": False,
                    }
                route.fulfill(response=original, json=body)

            def comparison(route):
                query = parse_qs(urlparse(route.request.url).query)
                reads.append((route.request.method, query))
                selected = query["third"][0]
                bins = (
                    {
                        "kind": "binary", "onMs": 11 * MINUTE, "offMs": 42 * MINUTE, "unknownMs": 0,
                        "occupancyOffWhileOnMs": (3 * 60 + 47) * MINUTE, "jointKnownMs": 8 * 60 * MINUTE,
                    }
                    if selected == PROXY
                    else {"kind": "timer", "activeMs": 8 * MINUTE, "idleMs": 42 * MINUTE, "pausedMs": 3 * MINUTE, "unknownMs": 0}
                )
                route.fulfill(json={
                    "ok": True, "from": "2026-03-05T16:00:00.000Z", "until": "2026-03-06T00:00:00.000Z",
                    "observation": {
                        "kind": "observed", "pairKnownMs": 8 * 60 * MINUTE, "occupiedMs": 57 * MINUTE,
                        "motionOnMs": 4 * MINUTE, "motionClearMs": 53 * MINUTE, "third": bins, "issues": [],
                        "longestClear": {
                            "from": "2026-03-05T23:07:00.000Z", "until": "2026-03-06T00:00:00.000Z", "durationMs": 53 * MINUTE,
                        },
                    },
                })

            def track(request):
                if "/api/" in request.url and request.method != "GET":
                    writes.append(request.url)

            page.on("request", track)
            page.route("**/api/hierarchy*", hierarchy)
            page.route("**/api/rooms/kitchen/occupancy-history?*", comparison)
            page.goto(BASE + "/#rooms")
            page.get_by_role("button", name=re.compile(r"^Kitchen(?:\s|$)")).click()
            expect(page).to_have_url(re.compile(r"#guide/kitchen$"))
            overview = page.get_by_role("region", name="Room overview")
            compare = overview.get_by_text("Compare occupancy signals", exact=True)
            expect(compare).to_be_visible()
            flag = overview.get_by_label("Occupancy helper", exact=True)
            expect(flag).to_have_count(1)
            expect(flag).to_be_hidden()
            self.assertEqual(reads, [])
            compare.click()
            button = overview.get_by_role("button", name="Compare recorded states")
            expect(button).to_be_disabled()
            expect(flag.locator('optgroup[label="Unassigned signals · confirm the source"]').locator(f'option[value="{FLAG}"]')).to_have_count(1)
            flag.select_option(FLAG)
            overview.get_by_label("Motion sensor or group").select_option(MOTION)
            third = overview.get_by_label("Third signal or hold timer (optional)")
            expect(third.locator(f'option[value="{PROXY}"]')).to_have_text(f"Fixture workstation activity · {PROXY}")
            expect(third.locator(f'option[value="{PROXY_DUPLICATE}"]')).to_have_text(f"Fixture workstation activity · {PROXY_DUPLICATE}")
            third.select_option(PROXY)
            expect(overview.locator("code").filter(has_text=re.compile("^" + re.escape(PROXY) + "$"))).to_be_visible()
            expect(overview.get_by_label("Recorder window")).to_have_value("8")
            self.assertEqual(reads, [])
            button.click()
            expect(overview.get_by_test_id("room-occupancy-motion-clear")).to_have_text("53 min")
            expect(overview.get_by_test_id("room-occupancy-off-third-on")).to_have_text("3 hr 47 min")
            expect(overview.get_by_text("Fixture workstation activity off while occupied and motion clear")).to_be_visible()
            expect(overview.get_by_text("Longest occupied interval with motion clear")).to_be_visible()
            self.assertEqual(reads, [("GET", {"hours": ["8"], "occupancy": [FLAG], "motion": [MOTION], "third": [PROXY]})])

            third.select_option(TIMER)
            expect(overview.get_by_test_id("room-occupancy-motion-clear")).to_have_count(0)
            button.click()
            idle = overview.get_by_text("Fixture hold timer idle while occupied and motion clear", exact=True)
            expect(idle).to_be_visible()
            expect(idle.locator("xpath=following-sibling::dd[1]")).to_have_text("42 min")
            expect(overview.get_by_test_id("room-occupancy-off-third-on")).to_have_count(0)
            expect(overview.get_by_text("Fixture hold timer paused while occupied and motion clear", exact=True)).to_be_visible()
            self.assertEqual(reads[1], ("GET", {"hours": ["8"], "occupancy": [FLAG], "motion": [MOTION], "third": [TIMER]}))
            self.assertEqual(len(reads), 2)
            self.assertEqual(writes, [])
            compare.scroll_into_view_if_needed()
            page.screenshot(path=str(screenshot_dir() / "room-occupancy-comparison-phone.png"), full_page=True)
            browser.close()

    @unittest.skipUnless(os.environ.get("TAXIS_QA_OBSERVATION") == "1", "requires MOCK_HA_MOTION_OBSERVATION=1 on the demo")
    def test_hallway_comparison_uses_the_demo_recorder_endpoint(self):
        with sync_playwright() as playwright:
            browser = launch(playwright)
            page = browser.new_page(viewport={"width": 390, "height": 844})
            page.set_default_timeout(10000)
            self.assertEqual(page.request.get(BASE + "/api/hierarchy").json()["hierarchy"]["home"]["name"], "Demo House")
            history = []
            page.on("request", lambda request: history.append(request) if "/occupancy-history" in request.url else None)
            page.goto(BASE + "/#rooms")
            page.get_by_role("button", name=re.compile(r"^Hallway(?:\s|$)")).click()
            expect(page).to_have_url(re.compile(r"#guide/hallway$"))
            overview = page.get_by_role("region", name="Room overview")
            overview.get_by_text("Compare occupancy signals", exact=True).click()
            overview.get_by_label("Occupancy helper", exact=True).select_option(DEMO_FLAG)
            overview.get_by_label("Motion sensor or group", exact=True).select_option(DEMO_MOTION)
            overview.get_by_label("Third signal or hold timer (optional)", exact=True).select_option(DEMO_PRESENCE)
            expect(overview.get_by_label("Recorder window", exact=True)).to_have_value("8")
            self.assertEqual(history, [])
            with page.expect_response(lambda response: "/api/rooms/hallway/occupancy-history?" in response.url) as received:
                overview.get_by_role("button", name="Compare recorded states").click()
            self.assertEqual(received.value.status, 200)
            expect(overview.get_by_test_id("room-occupancy-motion-clear")).to_have_text("19 min")
            expect(overview.get_by_test_id("room-occupancy-off-third-on")).to_have_text("5 min")
            self.assertEqual(len(history), 1)
            self.assertEqual(history[0].method, "GET")
            self.assertEqual(parse_qs(urlparse(history[0].url).query), {
                "hours": ["8"], "occupancy": [DEMO_FLAG], "motion": [DEMO_MOTION], "third": [DEMO_PRESENCE],
            })
            overview.get_by_text("Longest occupied interval with motion clear").scroll_into_view_if_needed()
            page.screenshot(path=str(screenshot_dir() / "room-occupancy-hallway-demo-phone.png"), full_page=True)
            browser.close()


if __name__ == "__main__":
    unittest.main()
