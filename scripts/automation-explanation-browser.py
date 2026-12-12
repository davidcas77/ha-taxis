"""Verify the read-only diagnostics in the Demo House at a narrow viewport."""
import unittest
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
            page.goto(BASE + "/#organize/automations")
            nav = page.get_by_role("navigation", name="Pages")
            for primary in ["Home", "Rooms", "Automations", "Changes", "Devices", "Entities", "Buttons", "Helpers"]:
                button = nav.get_by_role("button", name=primary, exact=True)
                expect(button).to_be_visible()
                self.assertTrue(button.evaluate(WITHIN_SCREEN), primary)

            row = page.get_by_role("table", name="Automations list").get_by_role("row").filter(has_text="Kitchen motion light")
            expect(row.get_by_text("Enabled", exact=True)).to_be_visible()
            row.get_by_role("button", name="Kitchen motion light Enabled").click()
            panel = page.get_by_role("region", name="Automation explanation")
            expect(panel.get_by_role("heading", name="Kitchen motion light")).to_be_visible()
            expect(page.get_by_role("textbox", name="Entity id")).to_have_count(0)
            self.assertEqual(read_trace, [])

            panel.get_by_role("button", name="Explain automation").click()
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
            retained = panel.get_by_role("region", name="Retained run evidence")
            expect(retained.get_by_text("light.turn_on", exact=True)).to_be_visible()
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
