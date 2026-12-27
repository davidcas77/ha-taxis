"""Read-only mobile missing-reference review using an isolated Demo House."""
import copy
import json
import re
import unittest
from urllib.parse import urlsplit
from urllib.request import ProxyHandler, build_opener

from playwright.sync_api import expect, sync_playwright

from browser_common import BASE, launch, screenshot_dir


ROOM = "demo_reference_workshop"
OLD = "binary_sensor.demo_workshop_contact_old"
OFFLINE = "binary_sensor.demo_workshop_contact_offline"
REPORTING = "binary_sensor.demo_workshop_contact_reporting"
TYPO = "binary_sensor.demo_workshop_service_dooor"
TYPO_OFFLINE = "binary_sensor.demo_workshop_service_door"
SINGLE_WORD_TYPO = "binary_sensor.demo_workshop_main_dooor"
SINGLE_WORD_CONTACT = "binary_sensor.demo_staircase_door_workshop"
RULES = ("Workshop entry alert", "Workshop closing reminder")


class MissingReferenceBrowser(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        if urlsplit(BASE).hostname not in {"localhost", "127.0.0.1"}:
            raise RuntimeError("Run this scenario on loopback with Demo House.")
        opener = build_opener(ProxyHandler({}))
        with opener.open(BASE + "/api/hierarchy", timeout=15) as result:
            cls.hierarchy = json.load(result)
        if cls.hierarchy["hierarchy"]["home"]["name"] != "Demo House":
            raise RuntimeError("Run this scenario with Demo House.")
        with opener.open(BASE + "/api/health/report", timeout=15) as result:
            cls.health = json.load(result)
        cls.playwright = sync_playwright().start()
        cls.browser = launch(cls.playwright, args=["--no-sandbox", "--disable-background-networking", "--disable-component-update"])

    @classmethod
    def tearDownClass(cls):
        cls.browser.close()
        cls.playwright.stop()

    def setUp(self):
        self.context = self.browser.new_context(viewport={"width": 390, "height": 1120}, service_workers="block")
        self.page = self.context.new_page()
        self.writes = []
        self.errors = []
        self.page.on("pageerror", lambda error: self.errors.append(str(error)))
        self.context.route("**/*", self.guard)

    def tearDown(self):
        self.context.close()
        self.assertEqual(self.writes, [])
        self.assertEqual(self.errors, [])

    def guard(self, route):
        request = route.request
        if urlsplit(request.url).netloc != urlsplit(BASE).netloc:
            route.abort()
        elif request.method not in {"GET", "HEAD"}:
            self.writes.append((request.method, request.url))
            route.fulfill(status=409, json={"ok": False, "error": "Unexpected write"})
        else:
            route.continue_()

    def install_fixture(self, *, reporting=False, older=False, typo=False, one_word_typo=False):
        hierarchy = copy.deepcopy(self.hierarchy)
        health = copy.deepcopy(self.health)
        h = hierarchy["hierarchy"]
        h["areas"][ROOM] = {
            "id": ROOM, "name": "Demo Workshop", "floorId": None, "icon": None, "labels": [],
            "deviceIds": [], "entityIds": [], "temperatureEntityId": None, "humidityEntityId": None,
        }
        h["looseAreaIds"].append(ROOM)
        h["configEntries"]["demo_contact_bridge"] = {
            "id": "demo_contact_bridge", "domain": "mqtt", "title": "Demo contact bridge",
            "state": "setup_retry", "reason": "Synthetic connection failure", "disabledBy": None,
        }
        h["configEntries"]["demo_contact_coordinator"] = {
            "id": "demo_contact_coordinator", "domain": "zha", "title": "Demo contact coordinator",
            "state": "loaded", "reason": None, "disabledBy": None,
        }
        template = h["entities"]["binary_sensor.hall_motion"]
        reference = SINGLE_WORD_TYPO if one_word_typo else TYPO if typo else OLD
        offline = SINGLE_WORD_CONTACT if one_word_typo else TYPO_OFFLINE if typo else OFFLINE
        contacts = [(offline, "Demo Offline Contact", "unavailable", "demo_contact_bridge", "mqtt")]
        if reporting:
            available = "binary_sensor.demo_workshop_service_entrance" if typo else REPORTING
            contacts.append((available, "Demo Reporting Contact", "off", "demo_contact_coordinator", "zha"))
        for index, (id_, name, state, entry, platform) in enumerate(contacts, 1):
            device = f"demo_diagnostic_device_{index}"
            h["devices"][device] = {
                "id": device, "name": name, "customName": None, "manufacturer": None, "model": None, "areaId": ROOM,
                "viaDeviceId": None, "isService": False, "disabled": False, "disabledBy": None, "labels": [],
                "entityIds": [id_],
            }
            h["areas"][ROOM]["deviceIds"].append(device)
            h["areas"][ROOM]["entityIds"].append(id_)
            h["entities"][id_] = {
                **template, "entityId": id_, "name": name, "areaId": ROOM, "ownAreaId": ROOM, "deviceId": device,
                "domain": "binary_sensor", "role": "door", "deviceClass": "door", "deviceClassOverride": None,
                "state": state, "configEntryId": entry,
                "platform": platform, "categoryScope": None, "maintenance": False, "inRegistry": True,
                "restored": False, "disabled": False, "hidden": False, "members": [],
            }
        automation = next(entity for entity in h["entities"].values() if entity["domain"] == "automation")
        findings = []
        for index, title in enumerate(RULES, 1):
            key = f"demo_workshop_rule_{index}"
            entity = f"automation.{key}"
            rule_room = None if typo or one_word_typo else ROOM
            if rule_room:
                h["areas"][rule_room]["entityIds"].append(entity)
            h["entities"][entity] = {
                **automation, "entityId": entity, "name": title, "areaId": rule_room, "ownAreaId": rule_room,
                "state": "on", "members": [],
            }
            rows = [{"role": "trigger", "path": f"Trigger {index} · entity_id"}]
            if index == 2:
                rows.append({"role": "target", "path": "Action 1 · target · entity_id"})
            findings.append({
                "id": f"references:automation:{key}", "check": "references", "severity": "error",
                "area": rule_room, "entity": reference, "entities": [reference], "title": f"{title} uses a missing entity",
                "detail": f"Check {reference} in {title}.",
                "item": {"kind": "automation", "id": key, "entityId": entity, "name": title},
                "referenceRoles": {reference: [row["role"] for row in rows]},
                "referenceReview": {reference: {"locations": rows, "otherUses": False}},
            })
        health["report"]["findings"] = findings
        health["report"]["readAt"] = "2024-01-01T10:00:00Z" if older else h["fetchedAt"]
        self.page.route("**/api/hierarchy*", lambda route: route.fulfill(json=hierarchy))
        self.page.route("**/api/health/report*", lambda route: route.fulfill(json=health))

    def open_health_row(self, reference=OLD):
        self.page.goto(BASE + "/#health/references", wait_until="domcontentloaded")
        self.page.get_by_role("button", name="Missing " + reference, exact=True).click()

    def test_home_and_health_explain_offline_contact_and_find_both_rules(self):
        self.install_fixture()
        self.page.goto(BASE + "/#guide", wait_until="domcontentloaded")
        health = self.page.get_by_role("region", name="What needs attention")
        expect(health.get_by_role("heading", name=re.compile("Workshop.*missing"))).to_have_count(1)
        health.get_by_text("Compare replacement options", exact=True).click()
        affected = health.get_by_role("region", name="Affected rules and fields")
        expect(affected.get_by_text(RULES[0], exact=True)).to_be_visible()
        expect(affected.get_by_text(RULES[1], exact=True)).to_be_visible()
        expect(affected).to_contain_text("Trigger 1 · entity_id")
        expect(affected).to_contain_text("Trigger 2 · entity_id")
        expect(affected).to_contain_text("Action 1 · target · entity_id")
        diagnostics = health.get_by_role("region", name="Other evidence to check")
        expect(diagnostics).to_contain_text("Demo Workshop")
        expect(diagnostics).to_contain_text("Demo contact bridge")
        expect(diagnostics).to_contain_text("Integration status is setup retry.")
        expect(diagnostics).to_contain_text("Unavailable at this read.")
        expect(health.get_by_role("button", name=re.compile("^Preview Demo"))).to_have_count(0)
        expect(health.get_by_role("region", name="Before and after review")).to_have_count(0)
        health.get_by_role("button", name="Open in Health", exact=True).click()
        expect(self.page).to_have_url(re.compile(r"#health/references$"))
        self.page.get_by_role("button", name="Missing " + OLD, exact=True).click()
        self.page.get_by_role("button", name=f"Inspect {RULES[1]} in Taxis").click()
        expect(self.page).to_have_url(re.compile(r"#organize/automations/automation\.demo_workshop_rule_2$"))

    def test_reporting_contact_has_read_only_before_after_and_the_offline_contact_is_blocked(self):
        self.install_fixture(reporting=True)
        self.open_health_row()
        preview = self.page.get_by_role("region", name="Before and after review")
        expect(preview).to_have_count(0)
        expect(self.page.get_by_role("button", name="Preview Demo Offline Contact")).to_have_count(0)
        self.page.get_by_role("button", name="Preview Demo Reporting Contact").click()
        expect(preview.get_by_text(OLD, exact=True)).to_be_visible()
        expect(preview.get_by_text(REPORTING, exact=True)).to_be_visible()
        for rule in RULES:
            expect(preview.get_by_text(rule, exact=True)).to_be_visible()
        expect(preview).to_contain_text("Verify the physical device")
        expect(preview).to_contain_text("rerun Health")
        self.assertEqual(self.page.evaluate("document.documentElement.scrollWidth"), 390)
        preview.evaluate("element => element.scrollIntoView({block: 'center'})")
        preview.screenshot(path=screenshot_dir() / "missing-reference-review-mobile.png")

    def test_disagreeing_read_times_block_a_replacement_preview(self):
        self.install_fixture(reporting=True, older=True)
        self.open_health_row()
        expect(self.page.get_by_text("Refresh the Home Assistant inventory and Health", exact=False)).to_be_visible()
        expect(self.page.get_by_role("button", name="Preview Demo Reporting Contact")).to_have_count(0)

    def test_typo_shared_by_unassigned_rules_gives_advice_only(self):
        self.install_fixture(reporting=True, typo=True)
        self.open_health_row(TYPO)
        for rule in RULES:
            expect(self.page.get_by_role("region", name="Affected rules and fields").get_by_text(rule, exact=True)).to_be_visible()
        evidence = self.page.get_by_role("region", name="Other evidence to check")
        offline = evidence.get_by_role("listitem").filter(has_text=TYPO_OFFLINE)
        expect(offline).to_contain_text("workshop, service")
        expect(offline).to_contain_text("may contain a repeated letter")
        expect(offline).to_contain_text("No shared room is recorded")
        expect(offline).to_contain_text("Unavailable at this read")
        expect(offline).to_contain_text("Demo contact bridge")
        expect(offline).to_contain_text("Integration status is setup retry.")
        expect(self.page.get_by_role("button", name=re.compile("^Preview Demo"))).to_have_count(0)

    def test_one_word_and_an_outage_only_show_a_weak_clue(self):
        self.install_fixture(one_word_typo=True)
        self.open_health_row(SINGLE_WORD_TYPO)
        affected = self.page.get_by_role("region", name="Affected rules and fields")
        for rule in RULES:
            expect(affected.get_by_text(rule, exact=True)).to_be_visible()
        clue = self.page.get_by_role("region", name="Weak clue from one shared word")
        expect(clue).to_contain_text(SINGLE_WORD_CONTACT)
        expect(clue).to_contain_text("connection to the missing reference unconfirmed")
        expect(clue).to_contain_text("Integration status is setup retry.")
        expect(self.page.get_by_role("button", name=re.compile("^Preview Demo"))).to_have_count(0)
        expect(self.page.get_by_role("region", name="Before and after review")).to_have_count(0)


if __name__ == "__main__":
    unittest.main(verbosity=2)
