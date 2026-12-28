"""Three Devices & entities modes, tested against the local mock only.

Start the mock app, then run:
  TAXIS_TEST_URL=http://localhost:5173 python3 scripts/device-views-browser.py
All browser writes are intercepted. No live HA access is used.
"""
import os
from pathlib import Path
import re
import unittest
from playwright.sync_api import sync_playwright, expect
from browser_common import BASE, launch, screenshot_dir

MODE_KEY = "taxis:devices-entities:mode:v2"


class DeviceViews(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.playwright = sync_playwright().start()
        cls.browser = launch(cls.playwright)

    @classmethod
    def tearDownClass(cls):
        cls.browser.close()
        cls.playwright.stop()

    def setUp(self):
        self.context = self.browser.new_context(viewport={"width": 1600, "height": 1000})
        self.page = self.context.new_page()
        self.page.set_default_timeout(60000)
        self.page.set_default_navigation_timeout(60000)
        expect.set_options(timeout=60000)
        self.page.route("**/api/**", lambda route: route.continue_() if route.request.method == "GET" else route.fulfill(status=403, json={"ok": False, "error": "Browser regression blocks writes"}))
        self.page.add_init_script("localStorage.setItem('taxis:organize-view:devices', 'table')")

    def tearDown(self):
        self.context.close()

    def open(self, hash="organize/devices"):
        self.page.goto(BASE + "/#" + hash, wait_until="networkidle")
        self.modes = self.page.get_by_role("group", name="Entity view", exact=True)
        expect(self.modes).to_be_visible()
        expect(self.modes.get_by_role("button")).to_have_count(3)
        expect(self.page.get_by_role("checkbox", name="Show entities", exact=True)).to_have_count(0)
        expect(self.page.get_by_role("checkbox", name="Group by type", exact=True)).to_have_count(0)

    def mode(self, name):
        button = self.modes.get_by_role("button", name=name, exact=True)
        button.click()
        expect(button).to_have_attribute("aria-pressed", "true")

    def test_device_hierarchy_and_flat_entities_share_selection(self):
        self.open()
        self.mode("Devices")
        expect(self.page.locator('tr[data-device-child="true"]')).to_have_count(0)
        parents = self.page.locator('tr[data-branch="device"]')
        self.assertGreater(parents.count(), 0)
        arrow = re.compile("^Show the entities of ")
        parent = next(parents.nth(index) for index in range(parents.count()) if parents.nth(index).get_by_role("button", name=arrow).count())
        parent.get_by_role("button", name=re.compile("^Show the entities of ")).click()
        child = self.page.locator('tr[data-device-child="true"]').first
        expect(child).to_be_visible()
        parent_name = parent.get_by_role("textbox", name=re.compile("^Name of device ")).bounding_box()
        child_name = child.get_by_role("textbox", name=re.compile("^Name of ")).bounding_box()
        self.assertGreaterEqual(child_name["x"] - parent_name["x"], 16)
        self.assertLessEqual(child_name["x"] - parent_name["x"], 22)
        entity_id = child.get_attribute("data-entity-id")
        child.get_by_role("checkbox").check()
        self.mode("Entities")
        expect(self.page.locator('tr[data-branch]')).to_have_count(0)
        expect(self.page.locator('tr[data-device-child="true"]')).to_have_count(0)
        search = self.page.get_by_role("textbox", name="Find a device or an entity")
        search.fill(entity_id)
        entity = self.page.locator('tr[data-entity-id="' + entity_id + '"]')
        expect(entity.get_by_role("checkbox")).to_be_checked()
        expect(entity.get_by_role("button", name=re.compile("^Open "))).to_be_visible()
        # Every visible column resizes; the chooser also keeps visibility choices.
        visible_headers = self.page.locator("table th[data-column-id]").count()
        self.assertGreater(visible_headers, 0)
        self.assertEqual(self.page.get_by_role("separator", name=re.compile(r"^Resize .* column")).count(), visible_headers)
        expect(self.page.get_by_role("button", name=re.compile(r"^Columns of "))).to_have_count(1)
        table = self.page.get_by_role("table", name="Devices and entities", exact=True)
        wrapper = table.locator("xpath=ancestor::*[@data-table-id][1]")
        toolbar = wrapper.get_by_role("toolbar", name="Table controls for Devices and entities", exact=True)
        expect(toolbar.get_by_role("textbox", name="Find a device or an entity", exact=True)).to_have_count(1)
        expect(toolbar.get_by_role("button", name="Columns of Devices and entities", exact=True)).to_be_visible()
        self.assertGreater(table.locator("tr").first.locator("th").count(), 0)
        self.assertEqual(table.locator("tr").first.locator("td").count(), 0)
        self.mode("Devices")
        expect(self.page.locator('tr[data-device-child="true"]').first).to_be_visible()
        expect(search).to_have_value(entity_id)

    def test_no_arrow_that_opens_nothing(self):
        # Whether each device has something to list, as the wide table says it: a narrow one hides that column.
        listed = {}
        for width in (1600, 1100, 800):
            self.page.set_viewport_size({"width": width, "height": 900})
            self.open()
            self.mode("Devices")
            checked = 0
            for row in self.page.locator('tr[data-branch="device"]').all():
                text = row.inner_text()
                name = row.locator('input:not([type="checkbox"])').first.input_value()
                if "entit" in text or "none shown" in text:
                    listed.setdefault(name, not ("none shown" in text or "0 entities" in text))
                if name not in listed:
                    continue
                checked += 1
                self.assertEqual(row.get_by_role("button", name=re.compile("^Show the entities of ")).count(), int(listed[name]), f"{width}: {text}")
            self.assertGreater(checked, 0, f"no row was checked at {width}")
            self.assertIn(False, listed.values(), "no device without anything to list was seen")
            # An arrow to the other columns opens at least one value, and no empty one.
            closed = self.page.get_by_role("button", name="Show the other columns of this row")
            # An opened arrow is renamed, so the first closed one is always the next.
            for _ in range(min(closed.count(), 8)):
                closed.first.click()
            for value in self.page.locator("tbody dd").all_inner_texts():
                self.assertNotIn(value.strip(), ["", "–"])
            if not self.page.get_by_role("button", name=re.compile("the other columns of this row")).count():
                expect(self.page.get_by_text("open a row's arrow", exact=False)).to_have_count(0)

    def test_a_device_whose_entities_are_all_filtered_out_says_so(self):
        chosen = []

        def all_hidden(route):
            response = route.fetch()
            body = response.json()
            h = body["hierarchy"]
            device = next(d for d in h["devices"].values() if any(e["deviceId"] == d["id"] for e in h["entities"].values()))
            own = [e for e in h["entities"].values() if e["deviceId"] == device["id"]]
            for entity in own:
                entity["hidden"] = True
            chosen[:] = [device["name"], len(own)]
            route.fulfill(response=response, json=body)

        self.page.route("**/api/hierarchy*", all_hidden)
        self.open()
        self.mode("Devices")
        self.page.get_by_role("textbox", name="Find a device or an entity").fill(chosen[0])
        row = self.page.locator('tr[data-branch="device"]').filter(has=self.page.get_by_role("button", name="Open device " + chosen[0], exact=True))
        expect(row).to_contain_text(f"none shown, {chosen[1]} hidden")
        expect(row.get_by_role("button", name=re.compile("^Show the entities of "))).to_have_count(0)

    def test_global_groups_and_filters_are_meaningful(self):
        self.open()
        self.mode("Groups")
        # The global callback uses the same cards as the area page; if a caller
        # deliberately omits it, the shared component has a grouped-table fallback.
        cards = self.page.locator('section[aria-label="Lights"]')
        expect(cards).to_be_visible()
        self.page.get_by_role("textbox", name="Find a device or an entity").fill("kitchen_main")
        expect(cards).to_contain_text("Kitchen")
        self.mode("Entities")
        rows = self.page.locator('tr[data-entity-id]')
        self.assertGreater(rows.count(), 0)
        self.assertTrue(all("kitchen_main" in value for value in rows.evaluate_all("rows => rows.map(row => row.dataset.entityId)")))
        self.page.reload(wait_until="networkidle")
        expect(self.page.get_by_role("group", name="Entity view").get_by_role("button", name="Entities", exact=True)).to_have_attribute("aria-pressed", "true")

    def test_area_has_all_three_modes(self):
        self.open("area/living_room/devices-entities")
        for name in ["Groups", "Devices", "Entities"]:
            self.mode(name)
            if name == "Groups":
                expect(self.page.locator('section[aria-label="Lights"]')).to_be_visible()
            elif name == "Devices":
                self.assertGreater(self.page.locator('tr[data-branch]').count(), 0)
                self.page.get_by_role("button", name=re.compile("^Show the entities of ")).first.click()
            else:
                self.assertGreater(self.page.locator('tr[data-entity-id]').count(), 0)
                expect(self.page.locator('tr[data-branch]')).to_have_count(0)
            output = screenshot_dir()
            output.mkdir(parents=True, exist_ok=True)
            self.page.screenshot(path=str(output / ("view-mode-" + name.lower() + ".png")))

    def test_legacy_preferences_migrate(self):
        for legacy, expected in [({"taxis:devices-entities-view": "groups"}, "Groups"), ({"taxis:devices-entities-view": "devices", "taxis:group-by-type:devices-entities": "1"}, "Entities"), ({"taxis:devices-entities-view": "devices", "taxis:devices-entities:show:devices": "1"}, "Entities"), ({"taxis:devices-entities-view": "devices", "taxis:devices-entities:show:devices": "0"}, "Devices")]:
            self.page.goto(BASE + "/", wait_until="networkidle")
            self.page.evaluate("values => { localStorage.clear(); localStorage.setItem('taxis:organize-view:devices', 'table'); for (const [key, value] of Object.entries(values)) localStorage.setItem(key, value); }", legacy)
            self.open()
            expect(self.modes.get_by_role("button", name=expected, exact=True)).to_have_attribute("aria-pressed", "true")


if __name__ == "__main__":
    unittest.main(verbosity=2)
