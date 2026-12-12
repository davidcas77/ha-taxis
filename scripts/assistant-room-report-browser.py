"""Exercise the local report preview and intercepted Ask Taxis sends against Demo House."""

import json
import unittest

from playwright.sync_api import expect, sync_playwright

from browser_common import BASE, launch, screenshot_dir


class AnonymousRoomReportBrowser(unittest.TestCase):
    def test_mobile_anonymous_report_requires_review_each_time_and_keeps_room_key_local(self):
        with sync_playwright() as pw:
            browser = launch(pw)
            page = browser.new_page(viewport={"width": 390, "height": 844})
            snapshot = page.request.get(BASE + "/api/hierarchy").json()["hierarchy"]
            self.assertEqual(snapshot["home"]["name"], "Demo House")
            captured, previews, mutations = [], [], []

            def preview(route):
                original = route.fetch()
                previews.append((route.request.post_data_json, original.json()))
                route.fulfill(response=original)

            def ask(route):
                captured.append(route.request.post_data_json)
                route.fulfill(json={"ok": True, "answer": {
                    "text": "Check the motion input in Room 1.", "tier": "medium", "model": "demo-model",
                    "provider": "anthropic", "costUsd": None, "inputTokens": 50, "outputTokens": 10, "truncated": False,
                }})

            def requests(request):
                if "/api/" in request.url and request.method != "GET" and "/api/assistant/" not in request.url:
                    mutations.append(request.url)

            page.route("**/api/settings/ai", lambda r: r.fulfill(json={"ok": True, "ai": {
                "enabled": True, "provider": "anthropic", "models": {"low": "demo-model", "medium": "demo-model", "strong": "demo-model"},
            }}))
            page.route("**/api/assistant/context", preview)
            page.route("**/api/assistant/ask", ask)
            page.on("request", requests)
            page.goto(BASE + "/#rooms")
            page.get_by_role("button", name="Ask Taxis", exact=True).click()
            panel = page.get_by_role("dialog", name="Ask Taxis assistant")
            panel.get_by_role("button", name="Assistant context", exact=True).click()
            option = panel.get_by_role("checkbox", name="Anonymous whole-home report", exact=True)
            expect(option).not_to_be_checked()
            expect(panel.get_by_role("checkbox", name="Include page data", exact=True)).not_to_be_checked()
            option.check()
            confirmation = panel.get_by_role("checkbox", name="Include this reviewed report with my next question", exact=True)
            expect(confirmation).to_be_visible()
            coverage = panel.get_by_label("Room report coverage")
            expect(coverage).to_have_text(f"{len(snapshot['areas'])} of {len(snapshot['areas'])} registered rooms included")
            preview_text = panel.get_by_label("Assistant context preview")
            exact = panel.get_by_text("Review exactly what will be sent", exact=True)
            expect(preview_text).to_be_hidden()
            exact.click()
            expect(preview_text).to_be_visible()
            context = json.loads(preview_text.inner_text())
            self.assertEqual(previews[-1][0], {"page": "guide", "section": "", "areaId": None, "includeData": False, "anonymousRoomReport": True})
            self.assertEqual(context["coverage"]["included"], len(snapshot["areas"]))
            self.assertEqual(len(context["rooms"]), len(snapshot["areas"]))
            self.assertNotIn("Demo House", preview_text.inner_text())
            self.assertNotIn("light.kitchen", preview_text.inner_text())
            self.assertNotIn("https://", preview_text.inner_text())
            panel.screenshot(path=screenshot_dir() / "ask-taxis-anonymous-exact-preview-mobile.png")
            exact.click()
            expect(preview_text).to_be_hidden()
            panel.screenshot(path=screenshot_dir() / "ask-taxis-anonymous-room-report-mobile.png")
            page.set_viewport_size({"width": 1440, "height": 960})
            panel.screenshot(path=screenshot_dir() / "ask-taxis-anonymous-room-report-desktop.png")
            page.set_viewport_size({"width": 390, "height": 844})
            panel.get_by_text("Room key · stays in Taxis", exact=True).click()
            key = previews[-1][1]["preview"]["roomKey"]
            expect(panel.get_by_text(f"Room {key[0]['ref']}", exact=True)).to_be_visible()
            expect(panel.get_by_text(key[0]["name"], exact=True)).to_be_visible()
            self.assertEqual(captured, [])
            self.assertFalse(page.evaluate("document.documentElement.scrollWidth > window.innerWidth"))
            panel.get_by_text(f"Room {key[0]['ref']}", exact=True).scroll_into_view_if_needed()
            panel.screenshot(path=screenshot_dir() / "ask-taxis-anonymous-room-key-mobile.png")

            question = panel.get_by_label("Your question")
            send = panel.get_by_role("button", name="Send message", exact=True)
            question.fill("What should I check in Room 1?")
            expect(send).to_be_disabled()
            confirmation.check()
            send.click()
            expect(panel.get_by_text("Check the motion input in Room 1.", exact=True)).to_be_visible()
            sent = captured[-1]
            self.assertEqual(sent["history"], [])
            self.assertEqual(sent["fingerprint"], previews[-1][1]["preview"]["fingerprint"])
            self.assertIs(sent["confirmAnonymousRoomReport"], True)
            self.assertNotIn("roomKey", sent)
            self.assertNotIn("content", sent)
            question.fill("Which question should I ask next?")
            expect(send).to_be_disabled()
            panel.get_by_role("button", name="Review and approve report for this question").click()
            expect(confirmation).not_to_be_checked()
            confirmation.check()
            send.click()
            expect(panel.get_by_text("Check the motion input in Room 1.", exact=True)).to_have_count(2)
            self.assertEqual([body["history"] for body in captured], [[], []])
            self.assertEqual(mutations, [])
            browser.close()


if __name__ == "__main__":
    unittest.main()
