"""Mobile Helpers checks against Demo House, with one intercepted recovery fixture."""
import re
import unittest

from playwright.sync_api import expect, sync_playwright

from browser_common import BASE, launch, screenshot_dir


GROUP = "binary_sensor.recovery_demo"
REMOVED = "binary_sensor.previous_motion"
REPLACEMENT = "binary_sensor.kitchen_motion"
FIXTURE_TIME = "2026-01-01T10:00:00Z"


class HelperRecoveryRegression(unittest.TestCase):
    def test_mobile_group_preview_requires_verification_and_hands_off_to_changes(self):
        requests = []
        staged = []

        def hierarchy(route):
            response = route.fetch()
            body = response.json()
            h = body["hierarchy"]
            self.assertEqual(h["home"]["name"], "Demo House")
            group = {
                **h["entities"]["binary_sensor.downstairs_motion"],
                "entityId": GROUP,
                "name": "Recovery demo",
                "areaId": "kitchen",
                "ownAreaId": "kitchen",
                "members": [REPLACEMENT] if staged else [REMOVED],
                "configEntryId": "mock-recovery-demo",
            }
            h["entities"][GROUP] = group
            h["areas"]["kitchen"]["entityIds"].append(GROUP)
            route.fulfill(response=response, json=body)

        def changes(route):
            if route.request.method == "POST":
                request = route.request.post_data_json
                requests.append(request)
                staged.append({
                    "id": 4001,
                    "kind": request["kind"],
                    "op": request["op"],
                    "targetId": request["targetId"],
                    "scope": None,
                    "before": {"entities": [REMOVED]},
                    "after": request["fields"],
                    "createdAt": FIXTURE_TIME,
                })
            if staged:
                route.fulfill(json={"ok": True, "changes": staged, "version": "recovery-demo"})
            else:
                route.continue_()

        with sync_playwright() as playwright:
            browser = launch(playwright)
            page = browser.new_page(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True)
            page.route("**/api/hierarchy*", hierarchy)
            page.route("**/api/changes", changes)
            page.goto(f"{BASE}/#organize/helpers/{GROUP}", wait_until="domcontentloaded")
            recovery = page.get_by_role("region", name=re.compile(r"in this group (isn't|aren't) responding$"))
            select = recovery.get_by_role("combobox")
            expect(select.locator("option")).to_have_count(2)
            expect(select).to_have_value("")
            self.assertEqual(requests, [])
            select.select_option(REPLACEMENT)
            preview = recovery.get_by_role("region", name="Group membership preview")
            expect(preview.get_by_text(REMOVED, exact=True)).to_be_visible()
            expect(preview.get_by_text(REPLACEMENT, exact=True)).to_be_visible()
            expect(recovery.get_by_text("Keep its current Any/All setting.", exact=False)).to_be_visible()
            expect(recovery.get_by_role("button", name="Check related automations and scripts")).to_be_visible()
            queue = recovery.get_by_role("button", name="Add replacement to Changes")
            expect(queue).to_be_disabled()
            self.assertEqual(requests, [])
            bounds = recovery.bounding_box()
            self.assertIsNotNone(bounds)
            self.assertGreaterEqual(bounds["x"], 0)
            self.assertLessEqual(bounds["x"] + bounds["width"], 391)
            recovery.screenshot(path=str(screenshot_dir() / "helper-group-recovery-mobile.png"))
            recovery.get_by_role("checkbox").check()
            expect(queue).to_be_enabled()
            queue.click()
            page.wait_for_url("**/#changes")
            expect(page.get_by_text(f"Change group membership of {GROUP}: add 1 and remove 1", exact=True)).to_be_visible()
            self.assertEqual(requests, [{
                "kind": "helper", "op": "update", "targetId": GROUP, "fields": {"entities": [REPLACEMENT]},
            }])
            browser.close()

    def test_a_light_group_says_what_it_is(self):
        with sync_playwright() as playwright:
            browser = launch(playwright)
            page = browser.new_page(viewport={"width": 1440, "height": 900}, color_scheme="dark")
            page.goto(f"{BASE}/#organize/helpers/light.hall_lights", wait_until="domcontentloaded")
            panel = page.get_by_role("region", name="Helper evidence for Hall lights")
            expect(panel.get_by_text(re.compile(r"^Light group · \d+ lights$"))).to_be_visible()
            expect(panel.get_by_text(re.compile(r"^Turning it on or off does the same to (both|all \d+) lights\.$"))).to_be_visible()
            expect(panel.get_by_role("heading", name=re.compile(r"^Lights in this group \(\d+\)$"))).to_be_visible()
            expect(panel.get_by_text("Reporting", exact=False)).to_have_count(0)
            expect(panel.locator("li").filter(has_text="· Off").first).to_be_visible()
            expect(panel.get_by_role("heading", name="Used by", exact=True)).to_be_visible()
            row = page.get_by_role("table", name="Helpers list").get_by_role("row").filter(has_text="Hall lights")
            expect(row.get_by_text(re.compile(r"^Light group · \d+ lights$"))).to_be_visible()
            page.screenshot(path=str(screenshot_dir() / "helper-light-group-desktop-dark.png"))
            browser.close()

    def test_unavailable_group_member_and_template_input_status_stay_local(self):
        with sync_playwright() as playwright:
            browser = launch(playwright)
            page = browser.new_page(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True)
            page.goto(f"{BASE}/#organize/helpers/binary_sensor.downstairs_motion", wait_until="domcontentloaded")
            recovery = page.get_by_role("region", name=re.compile(r"in this group (isn't|aren't) responding$"))
            expect(recovery.get_by_text("An unavailable or restored input", exact=False)).to_be_visible()
            expect(recovery.get_by_text("No matching replacement", exact=False)).to_be_visible()
            expect(recovery.get_by_role("combobox")).to_have_count(0)

            page.goto(f"{BASE}/#organize/helpers/binary_sensor.kitchen_any_motion", wait_until="domcontentloaded")
            pasted = page.get_by_label("Paste the State template")
            expect(pasted).to_be_hidden()
            page.get_by_text("Check template inputs", exact=True).click()
            requests = []
            page.on("request", lambda request: requests.append(request.url))
            pasted.fill(
                "{{ is_state('binary_sensor.unknown_demo_input', 'on') or "
                "is_state('binary_sensor.hall_motion', 'on') or is_state('binary_sensor.kitchen_motion', 'on') }}"
            )
            page.get_by_role("button", name="Check pasted template").click()
            results = page.locator("details").filter(has_text="Check template inputs").get_by_role("status")
            expect(results).to_contain_text("binary_sensor.unknown_demo_input · Missing")
            expect(results).to_contain_text("binary_sensor.hall_motion · Unavailable")
            expect(results).to_contain_text("binary_sensor.kitchen_motion · off")
            expect(pasted).to_have_value("")
            self.assertEqual(requests, [])
            results.locator("xpath=../..").screenshot(path=str(screenshot_dir() / "helper-template-inputs-mobile.png"))
            browser.close()


if __name__ == "__main__":
    unittest.main(verbosity=2)
