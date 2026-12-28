"""Mobile Helpers check via Taxis and an opt-in synthetic Home Assistant fixture.

Start the mock with MOCK_HA_MOTION_OBSERVATION=1.
"""
import os
import re
import unittest
from urllib.parse import parse_qs, urlsplit

from playwright.sync_api import expect, sync_playwright

from browser_common import BASE, launch, screenshot_dir


GROUP = "binary_sensor.demo_motion_group"


class HelperObservationRegression(unittest.TestCase):
    @unittest.skipUnless(os.environ.get("MOCK_HA_MOTION_OBSERVATION") == "1", "requires opt-in demo Recorder history")
    def test_mobile_history_is_on_demand_and_uses_the_selected_local_start(self):
        requests = []

        with sync_playwright() as playwright:
            browser = launch(playwright)
            page = browser.new_page(
                viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True, timezone_id="Europe/Athens"
            )
            page.on("request", lambda request: requests.append(request) if "/api/" in request.url else None)
            page.goto(f"{BASE}/#organize/helpers/{GROUP}", wait_until="domcontentloaded")
            panel = page.locator("details").filter(has_text="Check motion group history")
            evidence = page.get_by_role("region", name=re.compile("^Helper evidence for "))
            expect(evidence.get_by_text(re.compile(r"^Motion group · \d+ sensors?$"))).to_be_visible()
            expect(evidence.get_by_role("heading", name=re.compile(r"^Sensors in this group \(\d+\)$"))).to_be_visible()
            start = panel.get_by_label("Start time (local)")
            expect(start).to_be_hidden()
            panel.locator("summary").click()
            check = panel.get_by_role("button", name="Check recorded motion")
            expect(check).to_be_enabled()
            self.assertFalse(any("motion-group-observation" in request.url for request in requests))

            check.click()
            result = panel.get_by_role("status")
            expect(result).to_contain_text("Single sensor followed")
            expect(result).to_contain_text("Group already on")
            expect(result).to_contain_text("Demo entry motion · 1 detection")
            expect(result).to_contain_text("Group changes · On 1")
            expect(result).to_contain_text("local time")
            self.assertGreaterEqual(panel.locator("time[datetime]").count(), 5)

            properties = page.get_by_role("region", name="Properties", exact=True)
            launcher = page.get_by_role("button", name="Ask Taxis", exact=True)
            expect(launcher).to_be_visible()
            properties.evaluate("element => { element.scrollTop = element.scrollHeight; }")
            clearance = launcher.bounding_box()["y"]
            last_note = result.get_by_text("Compared the group with its current inputs.", exact=False)
            registry = properties.get_by_text("Edit registry details", exact=True)
            for content in [last_note, registry]:
                expect(content).to_be_in_viewport(ratio=1)
                bounds = content.bounding_box()
                self.assertIsNotNone(bounds)
                self.assertLessEqual(bounds["y"] + bounds["height"], clearance - 4)

            bounds = panel.bounding_box()
            self.assertIsNotNone(bounds)
            self.assertGreaterEqual(bounds["x"], 0)
            self.assertLessEqual(bounds["x"] + bounds["width"], 391)
            panel.screenshot(path=str(screenshot_dir() / "motion-group-observation-mobile.png"))

            local = page.evaluate("""
                () => {
                    const time = new Date(Date.now() - 5 * 60 * 1000);
                    time.setMilliseconds(0);
                    const local = new Date(time.getTime() - time.getTimezoneOffset() * 60 * 1000);
                    return { input: local.toISOString().slice(0, 19), utc: time.toISOString() };
                }
            """)
            start.fill(local["input"])
            expect(panel.get_by_text("Single sensor followed", exact=False)).to_be_hidden()
            check.click()
            expect(result).to_contain_text("Awaiting new motion")
            expect(result).to_contain_text("Demo entry motion · 0 detections")
            expect(result.locator("time").first).to_have_attribute("datetime", local["utc"])

            history = [request for request in requests if "motion-group-observation" in request.url]
            self.assertEqual(len(history), 2)
            self.assertFalse(urlsplit(history[0].url).query)
            self.assertEqual(parse_qs(urlsplit(history[1].url).query), {"from": [local["utc"]]})
            self.assertTrue(all(request.method == "GET" for request in requests))
            browser.close()


if __name__ == "__main__":
    unittest.main(verbosity=2)
