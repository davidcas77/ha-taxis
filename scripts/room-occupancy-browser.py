"""Exercise the room occupancy comparison with an isolated demo and synthetic history."""

import os
import re
import unittest
from datetime import datetime, timedelta, timezone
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
DEMO_TIMER = "timer.demo_hallway_hold"


def pattern(total, longest=0, sustained=0, sustained_minutes=0, offset=0):
    start = datetime(2026, 3, 1, tzinfo=timezone.utc) + timedelta(minutes=offset)
    def stamp(value):
        return value.isoformat(timespec="milliseconds").replace("+00:00", "Z")
    return {
        "totalMs": total * MINUTE,
        "longest": {
            "from": stamp(start),
            "until": stamp(start + timedelta(minutes=longest)),
            "durationMs": longest * MINUTE,
        } if longest else None,
        "sustainedCount": sustained,
        "sustainedMs": sustained_minutes * MINUTE,
    }


FOUR_WAY = {
    "ok": True, "from": "2026-03-01T00:00:00.000Z", "until": "2026-03-08T00:00:00.000Z",
    "observation": {
        "kind": "observed", "pairKnownMs": (10080 - 2) * MINUTE, "occupiedMs": 57 * MINUTE,
        "motionOnMs": 4 * MINUTE, "motionClearMs": 53 * MINUTE,
        "longestClear": pattern(53, 18)["longest"],
        "third": {"kind": "binary", "onMs": 15 * MINUTE, "offMs": 28 * MINUTE, "unknownMs": 10 * MINUTE,
                  "occupancyOffWhileOnMs": 17 * MINUTE, "jointKnownMs": (10080 - 10) * MINUTE},
        "timer": {"kind": "timer", "activeMs": 18 * MINUTE, "idleMs": 31 * MINUTE, "pausedMs": MINUTE, "unknownMs": 3 * MINUTE},
        "currentIssues": ["third"], "issues": [{"signal": "third", "reason": "unavailable"}],
        "patterns": {
            "occupiedClearIdle": pattern(31, 18, 2, 25),
            "occupiedClearIdleBinary": {"on": pattern(12, 8, 1, 8), "off": pattern(9, 7, 1, 7, offset=78), "unknown": pattern(10, 10, 1, 10, offset=8)},
            "occupancyOffBinaryOn": pattern(17, 11, 2, 17, offset=10080 - 11),
            "occupiedClearBinaryOn": pattern(15, 8, 1, 8),
            "binaryToOccupancy": {
                "jointKnownMs": (10080 - 10) * MINUTE,
                "on": {"binary": 4, "occupancy": 3, "matched": 2, "tied": 1},
                "off": {"binary": 3, "occupancy": 2, "matched": 1, "tied": 0},
            },
            "timerKnownMs": (10080 - 6) * MINUTE, "allKnownMs": (10080 - 13) * MINUTE,
        },
    },
}


class RoomOccupancyBrowser(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        target = urlparse(BASE)
        if target.scheme != "http" or target.hostname not in ("localhost", "127.0.0.1", "::1"):
            raise RuntimeError("Run the occupancy comparison only against the isolated loopback Demo House")

    def test_room_overview_matches_reordered_motion_groups_without_merging_them(self):
        with sync_playwright() as playwright:
            browser = launch(playwright)
            page = browser.new_page(viewport={"width": 1440, "height": 1000}, color_scheme="dark")
            page.set_default_timeout(10000)
            self.assertEqual(page.request.get(BASE + "/api/hierarchy").json()["hierarchy"]["home"]["name"], "Demo House")
            entry = "binary_sensor.fixture_entry_pir"
            desk = "binary_sensor.fixture_desk_pir"
            first = "binary_sensor.fixture_group_a"
            second = "binary_sensor.fixture_group_b"
            nested = "binary_sensor.fixture_group_nested"
            restricted = []
            hide_desk = False

            def guard(route):
                request = route.request
                path = urlparse(request.url)
                if (
                    request.method != "GET" or path.netloc != urlparse(BASE).netloc
                    or "/occupancy-history" in path.path or "/motion-group-observation/" in path.path
                ):
                    restricted.append((request.method, request.url))
                    route.abort()
                else:
                    route.continue_()

            def hierarchy(route):
                original = route.fetch()
                body = original.json()
                h = body["hierarchy"]
                base = h["entities"][MOTION]
                for entity_id, name, platform, area, members, hidden in [
                    (entry, "Fixture entry PIR", "demo", "kitchen", [], False),
                    (desk, "Fixture desk PIR", "demo", "kitchen", [], hide_desk),
                    (first, "Fixture Motion A", "group", "kitchen", [entry, desk], False),
                    (second, "Fixture Motion B", "group", None, [desk, entry], False),
                    (nested, "Fixture Motion nested", "group", "kitchen", [first, desk], False),
                ]:
                    h["entities"][entity_id] = {
                        **base, "entityId": entity_id, "name": name, "platform": platform, "deviceId": None,
                        "areaId": area, "ownAreaId": area, "members": members, "hidden": hidden,
                        "state": "off", "disabled": False, "maintenance": False, "restored": False,
                    }
                    if area:
                        h["areas"][area]["entityIds"].append(entity_id)
                route.fulfill(response=original, json=body)

            page.route("**/*", guard)
            page.route("**/api/hierarchy*", hierarchy)
            page.goto(BASE + "/#guide/kitchen", wait_until="networkidle")
            page.get_by_text("Room audit", exact=True).click()
            overview = page.get_by_role("region", name="Room overview")
            disclosure = overview.locator("details").filter(has=page.get_by_text("Same motion inputs", exact=False))
            summary = disclosure.locator("summary")
            expect(summary).to_have_text("Same motion inputs · 2 groups")
            expect(disclosure.get_by_text(first, exact=True)).to_be_hidden()
            summary.click()
            expect(disclosure.get_by_text("cannot confirm different zones independently", exact=False)).to_be_visible()
            expect(disclosure.get_by_text("automations that use it", exact=False)).to_be_visible()
            for name in (entry, desk, first, second):
                expect(disclosure.get_by_text(name, exact=True)).to_be_visible()
            expect(disclosure.get_by_text(nested, exact=True)).to_have_count(0)
            for mode, viewport in [
                ("desktop", {"width": 1440, "height": 1000}),
                ("phone", {"width": 390, "height": 844}),
            ]:
                page.set_viewport_size(viewport)
                disclosure.evaluate("el => el.scrollIntoView({block:'center'})")
                self.assertTrue(page.evaluate("document.documentElement.scrollWidth <= innerWidth"))
                page.screenshot(path=str(screenshot_dir() / f"room-same-motion-inputs-{mode}.png"))
            overview.get_by_text("Compare occupancy signals", exact=True).click()
            motion = overview.get_by_label("Motion sensor or group", exact=True)
            motion.select_option(first)
            expect(motion).to_have_value(first)
            motion.select_option(second)
            expect(motion).to_have_value(second)
            disclosure.get_by_role("button", name=re.compile(r"^Inspect Fixture Motion B")).click()
            expect(page).to_have_url(BASE + "/#organize/helpers/" + second)
            expect(page.get_by_role("region", name="Helper evidence for Fixture Motion B")).to_be_visible()
            hide_desk = True
            page.goto(BASE + "/#guide/kitchen")
            page.reload(wait_until="networkidle")
            expect(overview.get_by_text("Same motion inputs", exact=False)).to_have_count(0)
            self.assertEqual(restricted, [])
            browser.close()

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
            page.get_by_text("Room audit", exact=True).click()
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

    def test_four_way_week_preserves_selection_and_disregards_late_evidence(self):
        with sync_playwright() as playwright:
            browser = launch(playwright)
            page = browser.new_page(viewport={"width": 390, "height": 844}, color_scheme="dark")
            page.set_default_timeout(10000)
            self.assertEqual(page.request.get(BASE + "/api/hierarchy").json()["hierarchy"]["home"]["name"], "Demo House")
            reads, unexpected, errors = [], [], []
            waiting = []
            page.on("pageerror", lambda error: errors.append(str(error)))

            def guard(route):
                if route.request.method != "GET" or urlparse(route.request.url).netloc != urlparse(BASE).netloc:
                    unexpected.append((route.request.method, route.request.url))
                    route.abort()
                else:
                    route.continue_()

            def hierarchy(route):
                original = route.fetch()
                body = original.json()
                h = body["hierarchy"]
                entities = h["entities"]
                base = entities["binary_sensor.kitchen_occupied"]
                # Only one reporting motion source in this area. Neither unassigned
                # helper should be picked by the local fallback.
                for entity in entities.values():
                    if entity["areaId"] == "kitchen" and entity["role"] == "motion" and entity["entityId"] != MOTION:
                        entity["disabled"] = True
                for entity_id, name, domain, state in [
                    (FLAG, "Fixture occupancy flag", "input_boolean", "on"),
                    (PROXY, "Fixture workstation activity", "binary_sensor", "unavailable"),
                    (TIMER, "Fixture hold timer", "timer", "idle"),
                ]:
                    entities[entity_id] = {
                        **base, "entityId": entity_id, "name": name, "domain": domain, "platform": "demo" if domain == "binary_sensor" else domain,
                        "state": state, "areaId": None, "ownAreaId": None, "deviceClass": None,
                        "role": "sensor" if domain == "binary_sensor" else "helper", "members": [],
                        "disabled": False, "hidden": False, "maintenance": False, "restored": False,
                    }
                route.fulfill(response=original, json=body)

            def comparison(route):
                self.assertEqual(route.request.method, "GET")
                reads.append(parse_qs(urlparse(route.request.url).query))
                if len(reads) == 1:
                    waiting.append(route)
                else:
                    route.fulfill(json=FOUR_WAY)

            page.route("**/*", guard)
            page.route("**/api/hierarchy*", hierarchy)
            page.route("**/api/rooms/kitchen/occupancy-history?*", comparison)
            page.goto(BASE + "/#guide/kitchen", wait_until="networkidle")
            page.get_by_text("Room audit", exact=True).click()
            overview = page.get_by_role("region", name="Room overview")
            overview.get_by_text("Compare occupancy signals", exact=True).click()
            occupancy = overview.get_by_label("Occupancy helper", exact=True)
            motion = overview.get_by_label("Motion sensor or group", exact=True)
            third = overview.get_by_label("Third signal or hold timer (optional)", exact=True)
            timer = overview.get_by_label("Hold timer (optional)", exact=True)
            span = overview.get_by_label("Recorder window", exact=True)
            button = overview.get_by_role("button", name="Compare recorded states")
            expect(span).to_have_value("8")
            expect(button).to_be_disabled()
            occupancy.select_option(FLAG)
            third.select_option(PROXY)
            expect(third.locator(f'option[value="{PROXY}"]')).to_contain_text("current state unavailable")
            timer.select_option(TIMER)
            overview.get_by_role("button", name="Fill known room signals").click()
            expect(occupancy).to_have_value(FLAG)
            expect(motion).to_have_value(MOTION)
            expect(third).to_have_value(PROXY)
            expect(timer).to_have_value(TIMER)
            self.assertEqual(reads, [])
            span.select_option("168")
            with page.expect_request("**/occupancy-history?*"):
                button.click()
            expect(overview.get_by_role("button", name="Reading recorder history…", exact=True)).to_be_disabled()
            span.select_option("24")
            span.select_option("168")
            with page.expect_response("**/occupancy-history?*"):
                waiting.pop().fulfill(json=FOUR_WAY)
            expect(overview.get_by_text("The selection or room evidence changed.", exact=False)).to_be_visible()
            results = overview.get_by_role("region", name="Occupancy observations")
            expect(results).to_have_count(0)
            button.click()
            expect(results).to_be_visible()
            expect(results.get_by_test_id("room-occupancy-clear-idle-total")).to_have_text("31 min")
            expect(results.get_by_text("18 min longest", exact=False)).to_be_visible()
            expect(results.get_by_text("2 periods over 5 min · 25 min combined", exact=True)).to_be_visible()
            expect(results.get_by_test_id("room-occupancy-off-third-on")).to_have_text("17 min")
            expect(results.get_by_text("12 min on · 9 min off · 10 min unknown.", exact=False)).to_be_visible()
            expect(results.get_by_text("Current state unavailable for Fixture workstation activity.", exact=False)).to_be_visible()
            expect(results.get_by_text("The hold timer was active for 18 min", exact=False)).to_be_visible()
            expect(results.get_by_test_id("room-occupancy-joint-coverage")).to_have_text("All four states known for 6 d 23 hr 47 min of 7 d.")
            expect(results.get_by_text("Inspect the room rule at the longest clear-and-idle overlap.", exact=False)).to_be_visible()
            expect(results.get_by_text("Same-direction changes within 2 seconds", exact=True)).to_be_hidden()
            results.evaluate("el => el.scrollIntoView({block:'center'})")
            self.assertTrue(page.evaluate("document.documentElement.scrollWidth <= innerWidth"))
            page.screenshot(path=str(screenshot_dir() / "room-occupancy-week-phone.png"))
            page.set_viewport_size({"width": 1440, "height": 1000})
            results.get_by_text("Signal overlaps and timing", exact=True).click()
            expect(results.get_by_test_id("room-occupancy-idle-activity-unknown")).to_have_text("10 min")
            expect(results.get_by_test_id("room-occupancy-transition-counts")).to_contain_text("2 matched pairs (1 at the same timestamp) · 4 activity changes · 3 helper changes")
            expect(results.get_by_text("touches the window boundary", exact=False)).to_have_count(2)
            results.scroll_into_view_if_needed()
            page.screenshot(path=str(screenshot_dir() / "room-occupancy-week-desktop.png"))
            self.assertEqual(reads, [{"hours": ["168"], "occupancy": [FLAG], "motion": [MOTION], "third": [PROXY], "timer": [TIMER]}] * 2)
            self.assertEqual(unexpected + errors, [])
            browser.close()

    @unittest.skipUnless(os.environ.get("TAXIS_QA_OBSERVATION") == "1", "requires MOCK_HA_MOTION_OBSERVATION=1 on the demo")
    def test_confirmed_outage_exclusion_uses_local_times_and_the_demo_recorder(self):
        with sync_playwright() as playwright:
            browser = launch(playwright)
            page = browser.new_page(viewport={"width": 390, "height": 844}, timezone_id="America/New_York", locale="en-US")
            page.set_default_timeout(10000)
            self.assertEqual(page.request.get(BASE + "/api/hierarchy", max_redirects=0).json()["hierarchy"]["home"]["name"], "Demo House")
            reads, unexpected, errors = [], [], []
            page.on("pageerror", lambda error: errors.append(str(error)))
            history = "**/api/rooms/hallway/occupancy-history?*"

            def guard(route):
                request = route.request
                if request.method != "GET" or urlparse(request.url).netloc != urlparse(BASE).netloc:
                    unexpected.append((request.method, request.url))
                    route.abort()
                    return
                if "/occupancy-history" in urlparse(request.url).path:
                    reads.append(parse_qs(urlparse(request.url).query))
                route.continue_()

            page.route("**/*", guard)
            page.goto(BASE + "/#guide/hallway")
            page.get_by_text("Room audit", exact=True).click()
            overview = page.get_by_role("region", name="Room overview")
            overview.get_by_text("Compare occupancy signals", exact=True).click()
            overview.get_by_label("Occupancy helper", exact=True).select_option(DEMO_FLAG)
            overview.get_by_label("Motion sensor or group", exact=True).select_option(DEMO_MOTION)
            overview.get_by_label("Third signal or hold timer (optional)", exact=True).select_option(DEMO_PRESENCE)
            overview.get_by_label("Hold timer (optional)", exact=True).select_option(DEMO_TIMER)
            overview.get_by_label("Recorder window", exact=True).select_option("168")
            compare = overview.get_by_role("button", name="Compare recorded states")
            start = overview.get_by_label("Outage start", exact=True)
            end = overview.get_by_label("Outage end", exact=True)
            expect(start).to_be_hidden()
            self.assertEqual(reads, [])
            with page.expect_response(history) as first:
                compare.click()
            self.assertEqual(first.value.status, 200)
            baseline = first.value.json()
            self.assertNotIn("excluded", baseline)
            original = baseline["observation"]["patterns"]["occupiedClearIdle"]
            self.assertGreater(original["longest"]["durationMs"], 10 * MINUTE)
            initial = datetime.fromisoformat(original["longest"]["from"])
            exclude_start = initial + timedelta(minutes=7)
            exclude_end = initial + timedelta(minutes=9)
            results = overview.get_by_role("region", name="Occupancy observations")
            expect(results).to_be_visible()

            overview.get_by_text("Exclude a confirmed outage", exact=True).click()
            expect(overview.get_by_text("America/New_York", exact=False)).to_be_visible()
            start.fill("2026-03-08T02:30")
            expect(compare).to_be_disabled()
            expect(results).to_have_count(0)
            end.fill("2026-03-08T03:30")
            expect(overview.get_by_text("Enter valid local times outside any hour", exact=False)).to_be_visible()
            start.fill("2026-11-01T01:30")
            end.fill("2026-11-01T02:30")
            expect(overview.get_by_text("Enter valid local times outside any hour", exact=False)).to_be_visible()
            expect(compare).to_be_disabled()

            def utc_stamp(value):
                return value.isoformat(timespec="milliseconds").replace("+00:00", "Z")

            def local_stamp(value):
                return page.evaluate("""utc => {
                    const date = new Date(utc);
                    return new Date(+date - date.getTimezoneOffset() * 60000).toISOString().slice(0, -1);
                }""", utc_stamp(value))

            start.fill(local_stamp(exclude_start))
            end.fill(local_stamp(exclude_end))
            expect(compare).to_be_enabled()
            with page.expect_response(history) as second:
                compare.click()
            self.assertEqual(second.value.status, 200)
            reply = second.value.json()
            self.assertEqual(reply["excluded"], {"from": utc_stamp(exclude_start), "until": utc_stamp(exclude_end)})
            adjusted = reply["observation"]["patterns"]["occupiedClearIdle"]
            self.assertEqual(adjusted["totalMs"], original["totalMs"] - 2 * MINUTE)
            self.assertLess(adjusted["longest"]["durationMs"], original["longest"]["durationMs"])
            expect(results.get_by_text("Confirmed outage excluded.", exact=True)).to_be_visible()
            expect(results.get_by_text("2 min removed from the comparison.", exact=False)).to_be_visible()
            expect(results.get_by_text("last recorded state", exact=False)).to_be_visible()
            expect(results.get_by_test_id("room-occupancy-joint-coverage")).to_contain_text("6 d 23 hr 58 min included.")
            expect(results.locator(f'time[datetime="{utc_stamp(exclude_start)}"]')).to_contain_text("GMT")
            results.scroll_into_view_if_needed()
            self.assertTrue(page.evaluate("document.documentElement.scrollWidth <= innerWidth"))
            page.screenshot(path=str(screenshot_dir() / "room-occupancy-outage-phone.png"))
            overview.get_by_role("button", name="Clear exclusion").click()
            expect(results).to_have_count(0)
            expect(compare).to_be_enabled()
            self.assertEqual(len(reads), 2)
            self.assertEqual(reads[1], {**reads[0], "excludeFrom": [utc_stamp(exclude_start)], "excludeUntil": [utc_stamp(exclude_end)]})
            self.assertEqual(unexpected + errors, [])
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
            page.get_by_text("Room audit", exact=True).click()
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
            overview.get_by_label("Hold timer (optional)", exact=True).select_option(DEMO_TIMER)
            overview.get_by_label("Recorder window", exact=True).select_option("168")
            with page.expect_response(lambda response: "/api/rooms/hallway/occupancy-history?" in response.url) as received:
                overview.get_by_role("button", name="Compare recorded states").click()
            self.assertEqual(received.value.status, 200)
            results = overview.get_by_role("region", name="Occupancy observations")
            expect(results.get_by_test_id("room-occupancy-clear-idle-total")).to_have_text("29 min 9 sec")
            expect(results.get_by_text("3 periods over 5 min", exact=False)).to_be_visible()
            expect(results.get_by_test_id("room-occupancy-off-third-on")).to_have_text("5 min")
            results.get_by_text("Signal overlaps and timing", exact=True).click()
            expect(results.get_by_test_id("room-occupancy-transition-counts")).to_contain_text("1 matched pair (1 at the same timestamp)")
            self.assertEqual(len(history), 2)
            self.assertEqual(history[1].method, "GET")
            self.assertEqual(parse_qs(urlparse(history[1].url).query), {
                "hours": ["168"], "occupancy": [DEMO_FLAG], "motion": [DEMO_MOTION], "third": [DEMO_PRESENCE], "timer": [DEMO_TIMER],
            })
            browser.close()


if __name__ == "__main__":
    unittest.main()
