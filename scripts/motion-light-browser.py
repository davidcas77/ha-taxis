"""Exercise the local motion/light UI against a loopback Demo House and synthetic observations."""

import copy
import os
import re
import unittest
from urllib.parse import parse_qs, urlparse

from playwright.sync_api import expect, sync_playwright

from browser_common import BASE, launch, screenshot_dir

MOTION = "binary_sensor.kitchen_motion"
LIGHT = "light.kitchen_main"
START = "2026-03-01T10:00:00.000Z"
END = "2026-03-08T10:00:00.000Z"
DAY = 86_400_000


def observation(*, pattern=True, no_light=False):
    return {
        "kind": "observed",
        "currentIssues": ["motion"] if pattern else [],
        "coverage": {
            "knownMs": (7 * DAY) - 30_000 if pattern else DAY,
            "windowMs": 7 * DAY if pattern else DAY,
            "incompleteSignals": ["motion"] if pattern else [],
        },
        "motion": {"starts": 32, "matched": 24 if pattern else 0, "notFollowed": 5 if pattern else 32,
                   "uncertain": 3 if pattern else 0, "clearMs": DAY - 5_000},
        "light": {"starts": 31 if pattern else 0 if no_light else 2, "otherStarts": 4 if pattern else 0 if no_light else 2,
                  "uncertainStarts": 3 if pattern else 0, "onMs": 5_520_000 if pattern else 0 if no_light else 5_000},
        "cadence": {"starts": 12, "periodMs": 4_500_000, "maxErrorMs": 2_500,
                    "from": "2026-03-04T08:13:52.003Z", "until": "2026-03-04T21:58:52.003Z"} if pattern else None,
        "motionCadence": None,
        "duration": {"runs": 18, "durationMs": 240_000, "maxErrorMs": 1_600,
                     "from": "2026-03-06T15:40:00.023Z", "until": "2026-03-06T15:44:00.023Z"} if pattern else None,
    }


class MotionLightBrowser(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        location = urlparse(BASE)
        if location.scheme != "http" or location.hostname not in ("localhost", "127.0.0.1", "::1"):
            raise RuntimeError("Run this scenario only against the isolated loopback Demo House.")
        cls.pw = sync_playwright().start()
        cls.browser = launch(cls.pw)

    @classmethod
    def tearDownClass(cls):
        cls.browser.close()
        cls.pw.stop()

    def setUp(self):
        self.context = self.browser.new_context(viewport={"width": 1440, "height": 1100}, color_scheme="dark", timezone_id="UTC")
        self.page = self.context.new_page()
        self.page.set_default_timeout(10000)
        self.calls = []
        self.blocked = []
        self.errors = []
        self.page.on("pageerror", lambda error: self.errors.append(str(error)))
        body = self.page.request.get(f"{BASE}/api/hierarchy").json()
        self.assertEqual(body["hierarchy"]["home"]["name"], "Demo House")
        self.hierarchy = body

        def guard(route):
            request = route.request
            if request.method == "GET" and urlparse(request.url).netloc == urlparse(BASE).netloc:
                route.continue_()
            else:
                self.blocked.append((request.method, urlparse(request.url).path))
                route.abort()

        self.page.route("**/*", guard)

    def tearDown(self):
        self.context.close()
        self.assertEqual(self.blocked, [])
        self.assertEqual(self.errors, [])

    def open_room_check(self, area="kitchen"):
        self.page.goto(f"{BASE}/#guide/{area}")
        self.page.get_by_text("Room audit", exact=True).click()
        room = self.page.get_by_role("region", name="Room overview")
        room.get_by_text("Check motion and light patterns", exact=True).click()
        return room.locator("details").filter(has=self.page.get_by_text("Check motion and light patterns", exact=True)).first

    def select_pair(self, check):
        motion = check.get_by_role("combobox", name="Motion detector", exact=True)
        expect(motion.locator(f'option[value="{MOTION}"]')).to_have_count(1)
        expect(motion.locator('option[value="binary_sensor.kitchen_any_motion"]')).to_have_count(0)
        expect(motion.locator('option[value="binary_sensor.kitchen_presence"]')).to_have_count(0)
        motion.select_option(MOTION)
        check.get_by_role("combobox", name="Light", exact=True).select_option(LIGHT)

    def capture(self, locator, filename, width):
        self.page.set_viewport_size({"width": width, "height": 1100})
        expect(locator).to_be_visible()
        self.assertEqual(self.page.evaluate("document.documentElement.scrollWidth"), width)
        locator.screenshot(path=screenshot_dir() / filename)

    def test_room_patterns_and_history_limits(self):
        response = {"ok": True, "from": START, "until": END, "observation": observation()}
        response["observation"]["motionCadence"] = response["observation"]["cadence"]

        def history(route):
            request = route.request
            self.assertEqual(request.method, "GET")
            self.assertEqual(request.headers.get("x-taxis-request"), "1")
            self.calls.append(parse_qs(urlparse(request.url).query))
            route.fulfill(json=response)

        self.page.route("**/api/rooms/kitchen/motion-light-history?*", history)
        check = self.open_room_check()
        window = check.get_by_role("combobox", name="History window")
        expect(window).to_have_value("24")
        expect(check.get_by_role("button", name="Check history")).to_be_disabled()
        self.select_pair(check)
        window.select_option("168")
        self.assertEqual(self.calls, [])
        check.get_by_role("button", name="Check history").click()
        expect(check).to_contain_text("12 motion starts about 1 h 15 min apart")
        expect(check).to_contain_text("18 times the light stayed on for about 4 min")
        expect(check).to_contain_text("Both states known for over 99.9%")
        expect(check).to_contain_text("Recorder gaps affect motion detector")
        expect(check).to_contain_text("Compare the matching automation trace, any bridge schedule, and the raw motion history")
        expect(check).to_contain_text("Timing alone cannot establish what turned the light on or whether anyone was in the room")
        expect(check.get_by_text("Regular motion starts", exact=True)).to_have_count(0)
        expect(check.get_by_role("link", name="Open this pair in Home Assistant History")).to_have_count(0)
        expect(check.get_by_text("32 motion starts", exact=False)).not_to_be_visible()
        self.capture(check, "motion-light-room-desktop.png", 1440)
        check.get_by_text("Show timing evidence", exact=True).click()
        expect(check.get_by_text("32 motion starts", exact=False)).to_be_visible()
        expect(check.locator('time[datetime="2026-03-04T08:13:52.003Z"]')).to_be_visible()
        self.capture(check, "motion-light-room-390.png", 390)
        self.assertEqual(self.calls, [{"motion": [MOTION], "light": [LIGHT], "hours": ["168"]}])

        window.select_option("24")
        expect(check.get_by_text("18 times the light stayed on", exact=False)).to_have_count(0)
        response["from"] = "2026-03-07T10:00:00.000Z"
        response["observation"] = observation(pattern=False, no_light=True)
        check.get_by_role("button", name="Check history").click()
        expect(check.get_by_text("Light never reported on in this window", exact=True)).to_be_visible()
        response["observation"] = observation(pattern=False)
        check.get_by_role("button", name="Check history").click()
        expect(check.get_by_text("No paired starts", exact=True)).to_be_visible()
        response["observation"]["motionCadence"] = {
            **observation()["cadence"], "starts": 11,
            "from": "2026-03-07T10:13:52.003Z", "until": "2026-03-07T22:43:52.003Z",
        }
        check.get_by_role("button", name="Check history").click()
        expect(check.get_by_text("Regular motion starts", exact=True).filter(visible=True)).to_have_count(1)
        expect(check).to_contain_text("11 motion starts about 1 h 15 min apart. No regular sequence of paired starts was confirmed.")
        response["observation"] = {"kind": "no-history"}
        check.get_by_role("button", name="Check history").click()
        expect(check).to_contain_text("Check that Recorder includes both entities")
        response["from"] = START
        response["observation"] = {"kind": "history-limited"}
        window.select_option("168")
        check.get_by_role("button", name="Check history").click()
        expect(check).to_contain_text("Try the last 24 hours")
        self.assertEqual([entry["hours"][0] for entry in self.calls], ["168", "24", "24", "24", "24", "168"])

    def test_room_without_eligible_pair_makes_no_recorder_request(self):
        body = copy.deepcopy(self.hierarchy)
        body["hierarchy"]["entities"][MOTION]["hidden"] = True
        self.page.route("**/api/hierarchy*", lambda route: route.fulfill(json=body))
        self.page.route("**/api/rooms/kitchen/motion-light-history?*", lambda route: self.fail("No Recorder read should start"))
        check = self.open_room_check()
        expect(check).to_contain_text("This check needs an eligible motion detector and light assigned to this room")
        expect(check.get_by_role("button", name="Check history")).to_have_count(0)

    @unittest.skipUnless(os.environ.get("MOCK_HA_MOTION_OBSERVATION") == "1", "requires opt-in demo Recorder history")
    def test_opt_in_demo_uses_real_recorder_path(self):
        check = self.open_room_check("hallway")
        motion = check.get_by_role("combobox", name="Motion detector", exact=True)
        expect(motion.locator('option[value="binary_sensor.porch_camera_motion"]')).to_have_count(0)
        motion.select_option("binary_sensor.hall_motion")
        check.get_by_role("combobox", name="Light", exact=True).select_option("light.hall_ceiling")
        expect(check.get_by_role("combobox", name="History window")).to_have_value("24")
        check.get_by_role("button", name="Check history").click()
        expect(check).to_contain_text("8 motion starts about 1 h 15 min apart")
        expect(check).to_contain_text("8 times the light stayed on for about 4 min")

    def test_home_monitor_recovers_after_a_failed_status_read(self):
        attempts = 0

        def monitor_status(route):
            nonlocal attempts
            self.assertEqual(route.request.method, "GET")
            attempts += 1
            if attempts == 1:
                route.fulfill(status=503, json={"ok": False, "error": "Temporary test failure"})
            else:
                route.fulfill(json={
                    "ok": True, "available": True, "monitorEnabled": True, "enabled": True,
                    "running": False, "lastAttemptAt": None, "snapshot": None, "finding": None,
                })

        self.page.route("**/api/health/home-motion-light", monitor_status)
        self.page.clock.install()
        self.page.goto(f"{BASE}/#guide")
        health = self.page.get_by_role("region", name="Needs attention")
        error = health.get_by_text("Could not read the motion and light monitor. Retrying in 30 seconds.", exact=True)
        expect(error).to_be_visible()
        self.assertEqual(attempts, 1)

        self.page.clock.fast_forward(30_000)
        expect(error).to_have_count(0)
        self.assertEqual(attempts, 2)
        self.page.goto(f"{BASE}/#health/background")
        expect(self.page.get_by_role("main").get_by_text("Waiting for the first check", exact=True).filter(visible=True)).to_be_visible()

    def test_supervised_opt_in_and_home_observations(self):
        preferences = {"ok": True, "available": True, "enabled": False}
        status = {"ok": True, "available": True, "monitorEnabled": False, "enabled": False, "running": False,
                  "lastAttemptAt": None, "snapshot": None, "finding": None}
        changes = []

        def settings(route, target, key):
            if route.request.method == "PUT":
                self.assertEqual(route.request.headers.get("x-taxis-request"), "1")
                payload = route.request.post_data_json
                self.assertEqual(set(payload), {"enabled"})
                target[key] = payload["enabled"]
                status["monitorEnabled"] = preferences["enabled"]
                changes.append((key, payload["enabled"]))
            else:
                self.assertEqual(route.request.method, "GET")
            route.fulfill(json=target)

        self.page.route("**/api/health/home-motion-light", lambda route: route.fulfill(json=status))
        self.page.route("**/api/settings/home-motion-light", lambda route: settings(route, status, "enabled"))
        self.page.route("**/api/settings/home-observer", lambda route: settings(route, preferences, "enabled"))
        self.page.goto(f"{BASE}/#settings/ai")
        panel = self.page.get_by_role("region", name="Motion and light monitor", exact=True)
        expect(panel.get_by_role("status")).to_have_text("Off")
        expect(panel).to_contain_text("Recorder reads stay local")
        expect(panel).to_contain_text("It sends nothing to AI providers")
        self.assertEqual(changes, [])
        panel.get_by_role("button", name="Enable motion and light monitoring").click()
        expect(panel.get_by_role("status")).to_have_text("Paused with Local Home monitor")
        self.page.get_by_role("button", name="Enable Home monitoring", exact=True).click()
        expect(panel.get_by_role("status")).to_have_text("Waiting for the first check")
        self.assertEqual(changes, [("enabled", True), ("enabled", True)])

        found = {
            "checkedAt": "2026-03-08T09:00:02.000Z", "areaId": "kitchen", "motion": MOTION, "light": LIGHT,
            "from": "2026-03-07T09:00:00.000Z", "until": "2026-03-08T09:00:00.000Z", "observation": observation(),
            "rotation": {"eligibleRooms": 5, "eligiblePairs": 8, "roomPosition": 1, "pairPosition": 1, "pairsInRoom": 2},
        }
        found["observation"]["coverage"] = {"knownMs": DAY, "windowMs": DAY, "incompleteSignals": []}
        found["observation"]["cadence"].update({"from": "2026-03-07T09:13:52.003Z", "until": "2026-03-07T20:28:52.003Z", "starts": 10})
        found["observation"]["duration"].update({"from": "2026-03-07T15:40:00.023Z", "until": "2026-03-07T15:44:00.023Z", "runs": 12})
        latest = {**found, "checkedAt": "2026-03-08T10:00:02.000Z", "light": "light.kitchen_under_cabinet",
                  "until": END, "from": "2026-03-07T10:00:00.000Z", "observation": observation(pattern=False),
                  "rotation": {**found["rotation"], "pairPosition": 2}}
        status.update(snapshot=latest, finding=found, lastAttemptAt="2026-03-08T10:00:00.000Z")
        self.page.goto(f"{BASE}/#guide")
        line = self.page.get_by_role("region", name="Needs attention").get_by_role("paragraph").filter(has_text="Motion and light monitor")
        expect(line).to_contain_text("Kitchen · ")
        line.get_by_role("link", name="Motion and light monitor").click()
        expect(self.page).to_have_url(f"{BASE}/#health/background")
        health = self.page.get_by_role("main")
        health.get_by_text("Motion and light monitor", exact=True).click()
        monitor = health.locator("details").filter(has=self.page.get_by_text("Motion and light monitor", exact=True)).last
        pattern = monitor.get_by_role("region", name="Latest pattern")
        sample = monitor.get_by_role("region", name="Latest observation")
        expect(pattern).to_contain_text("10 motion starts about 1 h 15 min apart")
        expect(pattern).to_contain_text("Pair 1 of 2 in this room")
        expect(sample).to_contain_text("Pair 2 of 2 in this room")
        expect(sample).to_contain_text("No paired starts")
        expect(sample.locator('time[datetime="2026-03-08T10:00:02.000Z"]')).to_be_visible()
        self.capture(monitor, "motion-light-home-desktop.png", 1440)
        self.capture(monitor, "motion-light-home-390.png", 390)
        pattern.get_by_text("Show timing evidence", exact=True).click()
        self.capture(pattern, "motion-light-home-evidence-390.png", 390)
        pattern.get_by_role("button", name="Open Kitchen", exact=True).click()
        expect(self.page).to_have_url(re.compile(r"#guide/kitchen$"))

        self.page.goto(f"{BASE}/#settings/ai")
        panel.get_by_role("button", name="Pause motion and light monitoring").click()
        expect(panel.get_by_role("status")).to_have_text("Off")
        self.assertEqual(changes[-1], ("enabled", False))


if __name__ == "__main__":
    unittest.main()
