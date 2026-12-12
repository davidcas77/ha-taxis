"""Verify Home investigation UI against the isolated Demo House app."""

import json
import os
import unittest
import urllib.request
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright

from browser_common import BASE, launch, screenshot_dir


class HomeInvestigationBrowser(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        if urlsplit(BASE).hostname not in {"localhost", "127.0.0.1"}:
            raise RuntimeError("Run this scenario on loopback with Demo House.")
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        with opener.open(BASE + "/api/hierarchy", timeout=20) as reply:
            data = json.load(reply)
        if data.get("hierarchy", {}).get("home", {}).get("name") != "Demo House":
            raise RuntimeError("Run this scenario against the documented mock Home Assistant.")
        cls.pw = sync_playwright().start()
        cls.browser = launch(cls.pw)

    @classmethod
    def tearDownClass(cls):
        cls.browser.close()
        cls.pw.stop()

    def setUp(self):
        self.context = self.browser.new_context(viewport={"width": 390, "height": 844})
        self.page = self.context.new_page()
        self.writes = []
        self.errors = []
        self.mode = "paused"
        self.revision = 0
        self.verify_retained_trace = False
        self.page.on("pageerror", lambda error: self.errors.append(str(error)))
        self.page.route("**/*", self.guard)
        self.page.route(
            "**/api/settings/home-observer",
            lambda route: route.fulfill(json={"ok": True, "available": True, "enabled": True, "revision": "0"}),
        )
        self.page.route("**/api/settings/home-investigation", self.preference)

    def tearDown(self):
        self.context.close()
        self.assertEqual(self.writes, [])
        self.assertEqual(self.errors, [])

    def guard(self, route):
        if urlsplit(route.request.url).netloc != urlsplit(BASE).netloc:
            route.abort()
        elif route.request.method in ("GET", "HEAD"):
            route.continue_()
        else:
            self.writes.append((route.request.method, route.request.url))
            route.fulfill(status=409, json={"ok": False, "error": "Unexpected write in investigation browser fixture"})

    def preference(self, route):
        if route.request.method == "PUT":
            self.assertEqual(route.request.headers.get("if-match"), str(self.revision))
            changes = route.request.post_data_json
            self.mode = changes.get("mode", self.mode)
            self.verify_retained_trace = changes.get("verifyRetainedTrace", self.verify_retained_trace)
            self.revision += 1
        elif route.request.method != "GET":
            route.fallback()
            return
        route.fulfill(json={
            "ok": True,
            "available": True,
            "monitorEnabled": True,
            "mode": self.mode,
            "needsConsent": False,
            "verifyRetainedTrace": self.verify_retained_trace,
            "revision": str(self.revision),
        })

    def test_mobile_plan_links_evidence_and_explains_reuse(self):
        link = {"kind": "health", "check": "unavailable", "label": "Affected inputs"}
        helper = {"kind": "entity", "type": "helpers", "id": "binary_sensor.demo_hall_presence", "label": "Hall presence group"}
        automation = {"kind": "entity", "type": "automations", "id": "automation.kitchen_motion_light", "label": "Kitchen motion light"}
        started = "2026-12-11T07:51:26.000Z"
        self.page.route("**/api/health/home-investigation", lambda route: route.fulfill(json={
            "ok": True,
            "available": True,
            "mode": "ai",
            "status": "prepared",
            "attemptedAt": "2026-12-12T10:00:00.000Z",
            "readAt": "2026-12-12T10:00:00.000Z",
            "aiAt": "2026-12-12T09:00:00.000Z",
            "cases": 3,
            "cached": True,
            "verification": {"kind": "retained", "automation": automation, "startedAt": started, "observation": "condition-blocked"},
            "plan": {
                "title": "Check the sample bridge first",
                "evidence": "Home Assistant is retrying setup.",
                "counts": {"inputs": 2, "groups": 1, "automations": 2, "rooms": 2},
                "steps": [
                    {"action": "restore-integration", "target": {"kind": "integration", "label": "Sample bridge"}},
                    {"action": "check-reporting", "target": link},
                    {"action": "check-group-state", "target": helper},
                    {"action": "check-trigger", "target": automation},
                ],
                "evidenceLinks": [link, helper, automation],
            },
        }))
        self.page.goto(BASE + "/")
        investigation = self.page.get_by_role("region", name="Home investigation", exact=True)
        expect(investigation.get_by_role("heading", name="Check the sample bridge first")).to_be_visible()
        expect(investigation).to_contain_text("2 inputs · 1 group · 2 automations · 2 rooms")
        expect(investigation).to_contain_text("Reused AI plan from")
        expect(investigation.get_by_text("Confirm the input reports", exact=False)).to_be_visible()
        trace = investigation.get_by_role("region", name="Retained execution check")
        expect(trace).to_contain_text("Linked automation")
        expect(trace).to_contain_text("A recorded condition stopped this execution before its actions.")
        expect(trace.locator(f'time[datetime="{started}"]')).to_be_visible()
        self.assertEqual(self.page.evaluate("document.documentElement.scrollWidth"), 390)
        if os.environ.get("TAXIS_SCREENSHOT_DIR"):
            trace.evaluate("element => element.scrollIntoView({block: 'center'})")
            trace.screenshot(path=screenshot_dir() / "home-investigation-retained-trace-mobile.png")
        trace.get_by_role("button", name="Kitchen motion light").click()
        expect(self.page).to_have_url(BASE + "/#organize/automations/automation.kitchen_motion_light")
        self.page.goto(BASE + "/")
        investigation.get_by_text("Show connected evidence").click()
        expect(investigation.get_by_role("button", name="Affected inputs")).to_have_count(2)
        if os.environ.get("TAXIS_SCREENSHOT_DIR"):
            self.page.set_viewport_size({"width": 1080, "height": 850})
            investigation.screenshot(path=screenshot_dir() / "home-investigation-chain.png")
        investigation.get_by_role("button", name="Affected inputs").first.click()
        expect(self.page.get_by_role("heading", name="Health", exact=True)).to_be_visible()

    def test_settings_offer_local_mode_explicit_ai_consent_and_pause(self):
        self.page.goto(BASE + "/#settings/ai")
        investigation = self.page.get_by_role("region", name="Home investigation", exact=True)
        expect(investigation).to_contain_text("entity IDs, locations, configuration and free text stay local")
        expect(investigation.get_by_role("status")).to_have_text("Paused")
        allow_traces = investigation.get_by_role("button", name="Allow retained trace checks")
        expect(allow_traces).to_be_disabled()
        investigation.get_by_role("button", name="Use local planning").click()
        expect(investigation.get_by_role("status")).to_have_text("Local planning")
        expect(allow_traces).to_be_enabled()
        allow_traces.click()
        expect(investigation.get_by_role("button", name="Turn off retained trace checks")).to_be_visible()
        expect(investigation.get_by_role("status")).to_have_text("Local planning")
        expect(investigation).to_contain_text("Trace data stays local to Taxis and Home Assistant.")
        investigation.get_by_role("button", name="Allow AI-assisted planning").click()
        expect(investigation.get_by_role("status")).to_have_text("AI-assisted planning")
        investigation.get_by_role("button", name="Turn off retained trace checks").click()
        expect(allow_traces).to_be_visible()
        investigation.get_by_role("button", name="Pause investigation").click()
        expect(investigation.get_by_role("status")).to_have_text("Paused")
        self.assertEqual(self.revision, 5)


if __name__ == "__main__":
    unittest.main()
