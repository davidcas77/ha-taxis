"""Verify the read-only diagnostics in the Demo House on desktop and phone."""
from datetime import datetime, timedelta
import re
import unittest
from urllib.parse import parse_qs, urlparse
from playwright.sync_api import expect, sync_playwright
from browser_common import BASE, launch, screenshot_dir


WITHIN_SCREEN = """element => {
    let left = 0;
    let right = document.documentElement.clientWidth;
    for (let ancestor = element.parentElement; ancestor; ancestor = ancestor.parentElement) {
        if (getComputedStyle(ancestor).overflowX !== "visible") {
            const box = ancestor.getBoundingClientRect();
            left = Math.max(left, box.left);
            right = Math.min(right, box.right);
        }
    }
    const text = document.createRange();
    text.selectNodeContents(element);
    const boxes = Array.from(text.getClientRects()).filter(box => box.width > 0);
    return boxes.length > 0 && boxes.every(box => box.left >= left - 0.5 && box.right <= right + 0.5);
}"""


class AutomationExplanationBrowser(unittest.TestCase):
    def test_compare_a_same_room_lux_sensor_from_retained_evidence(self):
        self._compare_lux_at_width(320, "phone")

    def test_compare_lux_near_run_start_on_desktop(self):
        self._compare_lux_at_width(1280, "desktop")

    def _compare_lux_at_width(self, width, device):
        with sync_playwright() as playwright:
            browser = launch(playwright)
            page = browser.new_page(viewport={"width": width, "height": 780})
            page.set_default_timeout(10000)
            self.assertEqual(page.request.get(BASE + "/api/hierarchy").json()["hierarchy"]["home"]["name"], "Demo House")
            reads, writes = [], []
            trace = {}

            def track(request):
                if "/api/" in request.url and request.method != "GET":
                    writes.append(request.url)

            def sample_trace(route):
                response = route.fetch()
                body = response.json()
                run = body["run"]
                step = next(step for step in run["steps"] if step.get("canCompareLux"))
                # The demo's real scope and target are Kitchen. Use a synthetic
                # remote original sensor so the selector offers its local peer.
                step["entityId"] = "sensor.living_illuminance"
                trace.update(run=run, step=step)
                route.fulfill(response=response, json=body)

            def compare(route):
                url = urlparse(route.request.url)
                reads.append((route.request.method, url.path, parse_qs(url.query)))
                started = datetime.fromisoformat(trace["run"]["startedAt"])
                observed = started - timedelta(seconds=42 if len(reads) == 1 else 301)
                reading = {"kind": "compared", "value": 21, "passed": True, "changed": True} if len(reads) == 1 else {"kind": "stale"}
                later = {
                    "kind": "observed",
                    "observedAt": (started + timedelta(milliseconds=20)).isoformat(),
                    "elapsedMicros": 20000,
                    "value": 101 if len(reads) == 1 else 21,
                    "valueChanged": len(reads) == 1,
                    "thresholdChanged": True if len(reads) == 1 else None,
                }
                route.fulfill(json={"ok": True, "comparison": {**reading, "observedAt": observed.isoformat(), "nearStart": later}})

            page.on("request", track)
            page.route(re.compile(r"/api/automation-explanation/[^/]+/runs/[a-f0-9]{32}$"), sample_trace)
            page.route("**/compare-lux?*", compare)
            page.goto(BASE + "/#organize/automations/list")
            row = page.get_by_role("table", name="Automations list").get_by_role("row").filter(has_text="Kitchen motion light")
            row.get_by_role("button", name="Kitchen motion light Enabled").click()
            panel = page.get_by_role("region", name="Automation explanation")
            expect(panel.get_by_role("button", name="Explain automation")).to_have_count(0)
            panel.get_by_text("Step by step and other runs", exact=True).click()
            collapsed = panel.get_by_text("Compare another lux sensor", exact=True)
            expect(collapsed).to_be_visible()
            selector = panel.get_by_label("Alternative lux sensor")
            expect(selector).to_be_hidden()
            self.assertEqual(reads, [])
            collapsed.click()
            expect(selector.locator('optgroup[label="Lighting target area · Kitchen"] option')).to_have_attribute("value", "sensor.kitchen_illuminance")
            button = panel.get_by_role("button", name="Check recorded reading")
            expect(button).to_be_disabled()
            selector.select_option("sensor.kitchen_illuminance")
            self.assertEqual(reads, [])
            button.click()
            changed = panel.get_by_text("The pre-run reading passes the brightness threshold. The trace recorded a failure.", exact=True)
            expect(changed).to_be_visible()
            self.assertTrue(changed.evaluate(WITHIN_SCREEN))
            expect(panel.get_by_text("42 sec before the run", exact=False)).to_be_visible()
            timing = panel.get_by_text("Recorded lux changed 20 ms after the run started (101 lx).", exact=True)
            for evidence in (
                timing,
                panel.get_by_text("The later reading would give a different result at the brightness threshold.", exact=True),
                panel.get_by_text("Compare both sensors’ update times across several traces before changing the condition.", exact=True),
            ):
                expect(evidence).to_be_visible()
                self.assertTrue(evidence.evaluate(WITHIN_SCREEN))
            expect(timing.locator("time")).to_have_attribute(
                "datetime", (datetime.fromisoformat(trace["run"]["startedAt"]) + timedelta(milliseconds=20)).isoformat()
            )
            self.assertEqual(reads, [
                ("GET", f"/api/automation-explanation/automation.kitchen_motion_light/runs/{trace['run']['id']}/compare-lux",
                 {"sensor": ["sensor.kitchen_illuminance"], "step": [trace["step"]["path"]], "at": [trace["step"]["at"]]}),
            ])
            comparison = panel.locator('[aria-label="Recorded lux comparison"]')
            comparison.evaluate("element => element.scrollIntoView({ block: 'center', inline: 'nearest' })")
            comparison.screenshot(path=str(screenshot_dir() / f"automation-lux-comparison-{device}.png"))
            panel.get_by_label("Run time").select_option(index=1)
            expect(changed).to_have_count(0)
            panel.get_by_text("Compare another lux sensor", exact=True).click()
            selector.select_option("sensor.kitchen_illuminance")
            button.click()
            expect(panel.get_by_text("The last recorded update was over 5 minutes before the run.", exact=False)).to_be_visible()
            expect(panel.get_by_text("Home Assistant recorded an update 20 ms after the run started (21 lx).", exact=True)).to_be_visible()
            expect(panel.get_by_text("A recent pre-run reading is needed to compare threshold outcomes.", exact=True)).to_be_visible()
            expect(timing).to_have_count(0)
            self.assertEqual(len(reads), 2)
            self.assertEqual(writes, [])
            browser.close()

    def test_retained_evidence_repairs_and_phone_navigation(self):
        with sync_playwright() as playwright:
            browser = launch(playwright)
            page = browser.new_page(viewport={"width": 320, "height": 780})
            page.set_default_timeout(10000)
            home = page.request.get(BASE + "/api/hierarchy").json()
            self.assertEqual(home["hierarchy"]["home"]["name"], "Demo House")
            writes, read_trace = [], []

            def track(request):
                if "/api/" in request.url and request.method != "GET":
                    writes.append(request.url)
                if "/api/automation-explanation/" in request.url:
                    read_trace.append(request.url)

            page.on("request", track)
            page.goto(BASE + "/#organize/automations/list")
            nav = page.get_by_role("navigation", name="Pages")
            tools = nav.get_by_role("button", name="Tools", exact=True)
            for primary in ["Overview", "Rooms", "Automations", "Changes", "Devices", "Entities", "Helpers"]:
                # On a phone the last three are in the Tools menu.
                if primary == "Devices":
                    tools.click()
                button = nav.get_by_role("button", name=primary, exact=True)
                expect(button).to_be_visible()
                self.assertTrue(button.evaluate(WITHIN_SCREEN), primary)
            tools.click()

            row = page.get_by_role("table", name="Automations list").get_by_role("row").filter(has_text="Kitchen motion light")
            expect(row.get_by_text("Enabled", exact=True)).to_be_visible()
            row.get_by_role("button", name="Kitchen motion light Enabled").click()
            panel = page.get_by_role("region", name="Automation explanation")
            expect(panel.get_by_role("heading", name="Kitchen motion light")).to_be_visible()
            expect(page.get_by_role("textbox", name="Entity id")).to_have_count(0)
            # It reads itself: what it does and the last run, with nothing pressed.
            does = panel.get_by_role("region", name="What it does")
            for line in ["When", "Only if", "Then"]:
                expect(does.get_by_text(line, exact=True)).to_be_visible()
            expect(does.get_by_role("button", name="Kitchen main", exact=True)).to_be_visible()
            expect(does.locator("li").filter(has_text="Kitchen motion turns on")).to_be_visible()
            last = panel.get_by_role("region", name="Last run")
            line = last.get_by_role("status")
            expect(line).to_contain_text("it started, but did nothing, because Kitchen illuminance was 122 lx and it needs less than 65 lx.")
            self.assertTrue(line.evaluate(WITHIN_SCREEN))
            self.assertEqual(len(read_trace), 2)
            for word in ["evidence", "retained", "Configured behavior"]:
                expect(panel.get_by_text(word, exact=False)).to_have_count(0)
            expect(panel.get_by_label("Run time")).to_be_hidden()
            last.get_by_text("Step by step and other runs", exact=True).click()
            for evidence in [
                "Actions skipped because a condition failed",
                "Observed 122 lx. The condition required below 65 lx.",
            ]:
                text = panel.get_by_text(evidence, exact=True)
                expect(text).to_be_visible()
                self.assertTrue(text.evaluate(WITHIN_SCREEN), evidence)
            expect(panel.locator("time[datetime]").first).to_be_visible()
            expect(panel.get_by_text("Condition did not match", exact=True)).to_have_count(1)
            expect(panel.get_by_text("Home Assistant sent", exact=False)).to_have_count(0)
            page.screenshot(path=str(screenshot_dir() / "automation-explanation-phone.png"), full_page=True)

            panel.get_by_label("Run time").select_option(index=1)
            for evidence in ["Observed 34 lx. The condition required below 65 lx.", "Physical device response was not verified."]:
                text = panel.get_by_text(evidence, exact=True)
                expect(text).to_be_visible()
                self.assertTrue(text.evaluate(WITHIN_SCREEN), evidence)
            expect(line).to_contain_text("122 lx")
            retained = panel.get_by_role("region", name="Last run")
            expect(retained.locator('span[title="light.turn_on"]')).to_be_visible()
            expect(retained.locator('span[title="light.turn_on"]')).to_contain_text("turn on ")
            expect(retained.get_by_text("light.turn_on", exact=True)).to_have_count(0)
            expect(retained.locator('button[title="light.kitchen_main"]')).to_be_visible()
            self.assertEqual(len(read_trace), 3)

            page.get_by_text("Edit registry details", exact=True).click()
            expect(page.get_by_role("textbox", name="Entity id")).to_be_visible()
            close_buttons = page.get_by_role("button", name="Close", exact=True)
            expect(close_buttons).to_have_count(2)
            for editor_close in close_buttons.all():
                expect(editor_close).to_be_visible()
                self.assertTrue(editor_close.evaluate(WITHIN_SCREEN))

            page.set_viewport_size({"width": 1400, "height": 950})
            page.get_by_text("Edit registry details", exact=True).click()
            expect(page.get_by_role("textbox", name="Entity id")).to_have_count(0)
            page.screenshot(path=str(screenshot_dir() / "automation-explanation-desktop.png"), full_page=True)
            page.goto(BASE + "/#health")
            expect(page.get_by_text("Device needs attention", exact=True)).to_be_visible()
            self.assertEqual(writes, [])
            browser.close()


if __name__ == "__main__":
    unittest.main()
