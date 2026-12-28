"""Verify Home investigation UI against the isolated Demo House app."""

import http.client
import json
import os
import unittest
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright

from browser_common import BASE, launch, screenshot_dir


class HomeInvestigationBrowser(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.origin = urlsplit(BASE)
        if cls.origin.scheme != "http" or cls.origin.hostname not in {"localhost", "127.0.0.1"}:
            raise RuntimeError("Run this scenario on loopback with Demo House.")
        connection = http.client.HTTPConnection(cls.origin.hostname, cls.origin.port, timeout=20)
        try:
            connection.request("GET", cls.origin.path.rstrip("/") + "/api/hierarchy")
            reply = connection.getresponse()
            if reply.status != 200:
                raise RuntimeError("The isolated Demo House inventory could not be read.")
            data = json.load(reply)
        finally:
            connection.close()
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
        self.outbound = []
        self.mode = "paused"
        self.revision = 0
        self.monitor_enabled = True
        self.jev_enabled = False
        self.jev_key_set = False
        self.jev_revision = 0
        self.jev_consent = None
        self.preferences = []
        self.verify_retained_trace = False
        self.page.on("pageerror", lambda error: self.errors.append(str(error)))
        self.page.route("**/*", self.guard)
        self.page.route(
            "**/api/settings/home-observer",
            lambda route: route.fulfill(json={"ok": True, "available": True, "enabled": self.monitor_enabled, "revision": "0"}),
        )
        self.page.route("**/api/settings/home-investigation", self.preference)

    def tearDown(self):
        self.context.close()
        self.assertEqual(self.writes, [])
        self.assertEqual(self.errors, [])
        self.assertEqual(self.outbound, [])

    def guard(self, route):
        target = urlsplit(route.request.url)
        if (target.scheme, target.netloc) != (self.origin.scheme, self.origin.netloc):
            self.outbound.append((route.request.method, target.hostname))
            route.abort()
        elif route.request.method in ("GET", "HEAD"):
            route.continue_()
        else:
            self.writes.append((route.request.method, route.request.url))
            route.fulfill(status=409, json={"ok": False, "error": "Unexpected write in investigation browser fixture"})

    def preference(self, route):
        if route.request.method == "PUT":
            self.assertEqual(route.request.headers.get("if-match"), str(self.revision))
            self.assertEqual(route.request.headers.get("x-taxis-request"), "1")
            changes = route.request.post_data_json
            self.preferences.append(changes)
            if changes.get("mode") == "jev":
                self.assertEqual(set(changes), {"mode", "allowUnattendedJev", "jevRevision"})
                self.assertIs(changes["allowUnattendedJev"], True)
                self.assertTrue(self.jev_enabled and self.jev_key_set and self.monitor_enabled)
                if changes["jevRevision"] != f"jev-config-{self.jev_revision}":
                    route.fulfill(status=409, json={"ok": False, "error": "Jev settings changed. Review them before allowing background ranking."})
                    return
                self.jev_consent = self.jev_revision
            elif "mode" in changes:
                self.jev_consent = None
            self.mode = changes.get("mode", self.mode)
            self.verify_retained_trace = changes.get("verifyRetainedTrace", self.verify_retained_trace)
            self.revision += 1
        elif route.request.method != "GET":
            route.fallback()
            return
        route.fulfill(json={
            "ok": True,
            "available": True,
            "monitorEnabled": self.monitor_enabled,
            "mode": self.mode,
            "needsConsent": self.mode == "jev" and self.jev_consent != self.jev_revision,
            "verifyRetainedTrace": self.verify_retained_trace,
            "jevReady": self.jev_enabled and self.jev_key_set,
            "jevRevision": f"jev-config-{self.jev_revision}",
            "revision": str(self.revision),
        })

    def jev_settings(self, route):
        if route.request.method == "PUT":
            value = route.request.post_data_json
            self.assertIn(set(value), ({"enabled", "model", "monthlyRequestLimit", "key"}, {"enabled", "model", "monthlyRequestLimit"}))
            self.assertEqual(value["model"], "jev-1.14.0")
            self.assertEqual(value["monthlyRequestLimit"], 10)
            self.jev_enabled = value["enabled"]
            if "key" in value:
                self.assertEqual(value["key"], "isolated-fixture-key")
                self.jev_key_set = True
            self.jev_revision += 1
        elif route.request.method != "GET":
            route.fallback()
            return
        route.fulfill(json={"ok": True, "jev": {
            "enabled": self.jev_enabled, "keySet": self.jev_key_set, "model": "jev-1.14.0", "monthlyRequestLimit": 10,
        }})

    def capture_mobile(self, locator, filename):
        expect(locator).to_be_visible()
        self.assertEqual(self.page.evaluate("document.documentElement.scrollWidth"), 390)
        if os.environ.get("TAXIS_SCREENSHOT_DIR"):
            locator.screenshot(path=screenshot_dir() / filename)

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
            "source": "strong",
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
        self.page.goto(BASE + "/#guide")
        line = self.page.get_by_role("region", name="Needs attention").get_by_role("paragraph").filter(has_text="Home investigation")
        expect(line).to_contain_text("Check the sample bridge first")
        line.get_by_role("link", name="Home investigation").click()
        expect(self.page).to_have_url(BASE + "/#health/background")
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
        self.page.goto(BASE + "/#health/background")
        investigation.get_by_text("Show connected evidence").click()
        expect(investigation.get_by_role("button", name="Affected inputs")).to_have_count(2)
        if os.environ.get("TAXIS_SCREENSHOT_DIR"):
            self.page.set_viewport_size({"width": 1080, "height": 850})
            investigation.screenshot(path=screenshot_dir() / "home-investigation-chain.png")
        investigation.get_by_role("button", name="Affected inputs").first.click()
        expect(self.page).to_have_url(BASE + "/#health/unavailable")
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

    def test_mobile_jev_setup_requires_explicit_current_consent(self):
        self.mode = "local"
        self.page.route("**/api/settings/jev", self.jev_settings)
        self.page.goto(BASE + "/#settings/ai")
        panel = self.page.get_by_role("region", name="Home investigation", exact=True)
        settings = self.page.get_by_role("region", name="Jev decisions", exact=True)
        permit = panel.get_by_role("button", name="Allow Jev background ranking", exact=True)
        setup = panel.get_by_role("link", name="Set up Jev", exact=True)
        expect(panel.get_by_role("status")).to_have_text("Local planning")
        expect(permit).to_be_disabled()
        expect(setup).to_have_count(1)
        self.capture_mobile(panel, "home-jev-settings-no-key-390.png")
        self.assertEqual(self.preferences, [])

        setup.click()
        expect(self.page).to_have_url(BASE + "/#settings/ai/jev")
        expect(settings).to_be_focused()
        settings.get_by_role("checkbox", name="Enable Jev decisions").check()
        settings.get_by_label("Jev API key", exact=True).fill("isolated-fixture-key")
        settings.get_by_role("button", name="Save Jev settings", exact=True).click()
        expect(permit).to_be_enabled()
        expect(setup).to_have_count(0)
        expect(panel.get_by_role("status")).to_have_text("Local planning")
        expect(panel).to_contain_text("without a Strong model")
        expect(panel).to_contain_text("at most one provider request in 24 hours")
        expect(panel).to_contain_text("may incur charges and count toward your shared monthly Jev request limit (UTC)")
        self.capture_mobile(panel, "home-jev-settings-ready-390.png")
        self.assertEqual(self.preferences, [])

        self.jev_revision += 1
        permit.click()
        expect(panel.get_by_role("alert")).to_contain_text("Jev settings changed")
        self.assertEqual(self.mode, "local")
        panel.get_by_role("button", name="Reload investigation preference", exact=True).click()
        expect(permit).to_be_enabled()
        permit.click()
        expect(panel.get_by_role("status")).to_have_text("Jev-assisted ranking")
        expect(panel.get_by_role("button", name="Jev ranking allowed", exact=True)).to_be_disabled()

        settings.get_by_role("checkbox", name="Enable Jev decisions").uncheck()
        settings.get_by_role("button", name="Save Jev settings", exact=True).click()
        renew = panel.get_by_role("button", name="Allow Jev ranking again", exact=True)
        expect(renew).to_be_disabled()
        expect(setup).to_be_visible()
        expect(panel.get_by_role("status")).to_have_text("Jev-assisted ranking · Jev permission needed")

        self.monitor_enabled = False
        self.page.reload()
        expect(panel).to_contain_text("Enable Home monitoring to run checks")
        settings.get_by_role("checkbox", name="Enable Jev decisions").check()
        settings.get_by_role("button", name="Save Jev settings", exact=True).click()
        expect(setup).to_have_count(0)
        expect(renew).to_be_disabled()
        self.assertEqual(self.preferences, [
            {"mode": "jev", "allowUnattendedJev": True, "jevRevision": "jev-config-1"},
            {"mode": "jev", "allowUnattendedJev": True, "jevRevision": "jev-config-2"},
        ])

    def test_home_shows_fresh_cached_and_local_fallback_for_jev(self):
        tried = "2026-03-10T10:00:00.000Z"
        ranked = "2026-03-10T09:00:00.000Z"
        link = {"kind": "health", "check": "unavailable", "label": "Affected inputs"}
        evidence = {
            "ok": True, "available": True, "mode": "jev", "status": "prepared", "source": "jev", "attemptedAt": tried,
            "readAt": tried, "aiAt": ranked, "cases": 3, "cached": False, "verification": None,
            "plan": {
                "title": "Check the sample bridge first", "evidence": "Home Assistant is retrying setup.",
                "counts": {"inputs": 2, "groups": 1, "automations": 3, "rooms": 1},
                "steps": [{"action": "check-reporting", "target": link}], "evidenceLinks": [link],
            },
        }
        self.page.route("**/api/health/home-investigation", lambda route: route.fulfill(json=evidence))
        self.page.clock.install()
        self.page.goto(BASE + "/#health/background")
        panel = self.page.get_by_role("region", name="Home investigation", exact=True)
        expect(panel).to_contain_text("Jev-assisted ranking")
        expect(panel).to_contain_text("Ranked by Jev from verified local evidence")
        expect(panel).to_contain_text("3 issues across the house")
        expect(panel).to_contain_text("2 inputs · 1 group · 3 automations · 1 room")
        expect(panel).to_contain_text("Check the sample bridge first")
        expect(panel.get_by_text("New Jev ranking", exact=False).locator("time")).to_have_attribute("datetime", ranked)
        expect(panel.get_by_text("Last check", exact=False).locator("time")).to_have_attribute("datetime", tried)
        self.capture_mobile(panel, "home-jev-fresh-ranking-390.png")

        evidence["cached"] = True
        self.page.clock.fast_forward(30_000)
        expect(panel.get_by_text("Reused Jev ranking from", exact=False).locator("time")).to_have_attribute("datetime", ranked)
        expect(panel.get_by_text("New Jev ranking", exact=False)).to_have_count(0)

        evidence.update({"status": "budget", "source": "local", "aiAt": None, "cached": False})
        self.page.clock.fast_forward(30_000)
        expect(panel).to_contain_text("Using local evidence. The monthly Jev request limit was reached.")
        expect(panel.get_by_text("Reused Jev ranking from", exact=False)).to_have_count(0)
        expect(panel).to_contain_text("Check the sample bridge first")

        evidence["status"] = "setup"
        self.page.clock.fast_forward(30_000)
        expect(panel).to_contain_text("Using local evidence. Enable Jev and save a key in Settings.")
        expect(panel.get_by_role("link", name="Set up Jev", exact=True)).to_have_attribute("href", "#settings/ai/jev")
        self.capture_mobile(panel, "home-jev-local-fallback-390.png")


if __name__ == "__main__":
    unittest.main()
