"""The page of all automations against the Demo House: groups, filters, "New automation", the links into it and a read that fails. It switches nothing."""
import json
import re
import unittest
import urllib.request

from playwright.sync_api import expect, sync_playwright

from browser_common import BASE, launch, screenshot_dir


def get(path):
    with urllib.request.urlopen(BASE + path) as response:
        return json.load(response)


class AutomationsPage(unittest.TestCase):
    def setUp(self):
        self.playwright = sync_playwright().start()
        self.browser = launch(self.playwright)
        self.errors, self.writes = [], []
        entities = get("/api/hierarchy")["hierarchy"]["entities"].values()
        self.automations = [e for e in entities if e["domain"] == "automation"]

    def tearDown(self):
        self.browser.close()
        self.playwright.stop()

    def open(self, hash="#automations", width=1360, scheme="light"):
        context = self.browser.new_context(viewport={"width": width, "height": 900 if width > 500 else 780}, color_scheme=scheme)
        page = context.new_page()
        page.on("pageerror", lambda error: self.errors.append(str(error)))
        page.on("request", lambda r: r.method != "GET" and re.search(r"/api/(handover|changes|automation-drafts)", r.url) and self.writes.append(r.url))
        page.goto(BASE + "/" + hash)
        return page

    def total(self, page):
        # In one step: a locator finds the headings and reads them in two, and a row can move group in between.
        titles = page.evaluate("() => [...document.querySelectorAll('main h2')].map((h) => h.innerText)")
        for title in titles:
            self.assertRegex(title, r"^(Needs attention|On|Off) \(\d+\)$")
        return sum(int(re.search(r"\d+", title).group()) for title in titles)

    def narrow(self, page):
        self.assertLessEqual(page.evaluate("document.documentElement.scrollWidth - window.innerWidth"), 0)

    def test_groups_filters_and_the_old_list(self):
        page = self.open()
        expect(page.get_by_role("heading", name="Automations", level=1)).to_be_visible()
        expect(page.get_by_text("Checking…")).to_have_count(0)
        expect(page.get_by_text("Reading what it does…")).to_have_count(0)
        self.assertEqual(self.total(page), len(self.automations))
        expect(page.locator("main li").get_by_text("Made by Taxis").first).to_be_visible()
        page.screenshot(path=str(screenshot_dir() / "automations-desktop-light.png"), full_page=True)

        whose = page.get_by_role("combobox", name="Whose")
        whose.select_option("yours")
        yours = [e for e in self.automations if not str(e.get("automationId") or "").startswith("taxis_")]
        self.assertEqual(self.total(page), len(yours))
        page.reload()
        expect(whose).to_have_value("yours")
        page.get_by_role("button", name="Clear all filters").click()
        page.get_by_role("textbox", name="Find an automation").fill("no such thing")
        expect(page.get_by_text("No automation matches")).to_be_visible()
        page.get_by_role("textbox", name="Find an automation").fill("")

        first = sorted(self.automations, key=lambda e: e["name"])[0]
        page.get_by_role("button", name=first["name"], exact=True).first.click()
        expect(page).to_have_url(BASE + "/#organize/automations/" + first["entityId"])
        nav = page.get_by_role("navigation", name="Pages")
        expect(nav.get_by_role("button", name="Automations", exact=True)).to_have_attribute("aria-current", "page")
        page.get_by_role("button", name="All automations", exact=True).click()
        page.get_by_role("button", name="Edit names and rooms", exact=True).click()
        expect(page).to_have_url(BASE + "/#organize/automations/list")
        page.get_by_role("button", name="Records", exact=True).click()
        expect(page.locator("table[aria-label='Automations list']")).to_be_visible()
        self.assertEqual((self.errors, self.writes), ([], []))

    def test_button_rows_the_long_off_list_and_back_on_a_phone(self):
        page = self.open()
        expect(page.get_by_text("Checking…")).to_have_count(0)
        expect(page.get_by_text("Reading what it does…")).to_have_count(0)
        expect(page.locator("main li p[data-does]").filter(has_text="When Desk remote button 2 is used, turn on Living lamp.")).to_be_visible()

        def many_off(route):
            body = route.fetch().json()
            entities = body["hierarchy"]["entities"]
            for n in range(12):
                key = f"automation.spare_{n}"
                entities[key] = {**self.automations[0], "entityId": key, "name": f"Spare {n}", "state": "off", "automationId": str(n), "disabled": n == 0}
            route.fulfill(json=body)

        page.route("**/api/hierarchy*", many_off)
        page.reload()
        row = page.get_by_role("button", name="Spare 1", exact=True)
        summary = page.locator("main summary")
        expect(summary).to_contain_text("Off (")
        expect(row).to_be_hidden()
        page.get_by_role("textbox", name="Find an automation").fill("spare")
        expect(row).to_be_visible()
        expect(page.get_by_text("Disabled in Home Assistant")).to_be_visible()
        page.get_by_role("textbox", name="Find an automation").fill("")
        expect(row).to_be_hidden()
        summary.click()
        expect(row).to_be_visible()
        summary.scroll_into_view_if_needed()
        page.screenshot(path=str(screenshot_dir() / "automations-desktop-rest.png"))

        phone = self.open(width=360)
        first = sorted(self.automations, key=lambda e: e["name"])[0]
        phone.get_by_role("button", name=first["name"], exact=True).first.click()
        back = phone.get_by_role("button", name="Automations", exact=True).last
        back.click()
        expect(phone).to_have_url(BASE + "/#automations")
        phone.get_by_role("button", name="Edit names and rooms").click()
        phone.get_by_role("button", name="Records", exact=True).click()
        phone.locator("table[aria-label='Automations list']").get_by_role("button").filter(has_text=first["name"]).first.click()
        expect(phone).to_have_url(BASE + "/#organize/automations/" + first["entityId"])
        back.click()
        expect(phone).to_have_url(BASE + "/#organize/automations/list")
        self.assertEqual((self.errors, self.writes), ([], []))

    def test_every_row_says_what_it_does_and_nothing_moves(self):
        context = self.browser.new_context(viewport={"width": 1440, "height": 900}, color_scheme="dark")
        page = context.new_page()
        page.on("pageerror", lambda error: self.errors.append(str(error)))
        held = []
        page.route("**/api/recipes/state?*", lambda route: held.append(route) if "controls=1" in route.request.url else route.continue_())
        page.goto(BASE + "/#automations")
        expect(page.get_by_text("Reading what it does…").first).to_be_visible()
        expect(page.get_by_text("Still checking what needs attention…")).to_have_count(0)
        line = page.locator("main li p[data-does]").first
        before = line.bounding_box()["height"]
        for route in held:
            route.continue_()
        expect(page.get_by_text("Reading what it does…")).to_have_count(0)
        self.assertEqual(line.bounding_box()["height"], before)
        # One line each on a wide screen, with the whole sentence in the title.
        self.assertTrue(page.evaluate("() => [...document.querySelectorAll('main li p[data-does]')].every(p => p.getBoundingClientRect().height < 24 && p.title === p.textContent)"))
        sentences = page.locator("main li p[data-does]").all_inner_texts()
        self.assertEqual(len(sentences), len(self.automations))
        self.assertTrue(any(text == "When Hall motion turns on, turn on Hall lights." for text in sentences), sentences)
        self.assertEqual([text for text in sentences if "light." in text or "does nothing" in text or "blueprint “occupancy”" in text], [])
        self.assertTrue(any(text == "When Bedroom button is pressed once, switch Bedside left on or off." for text in sentences), sentences)
        page.get_by_role("textbox", name="Find an automation").fill("turn on Hall lights")
        expect(page.locator("main li")).to_have_count(sum("turn on hall lights" in text.lower() for text in sentences))
        self.assertEqual((self.errors, self.writes), ([], []))

    def test_new_automation_choices_and_old_links(self):
        page = self.open()
        choices = [("For a room", "#guide"), ("In your own words", "#automations/describe"),
                   ("For a button or remote", "#automations/buttons"), ("For the whole house", "#automations/recipes/house")]
        menu = page.get_by_role("button", name="New automation")
        menu.click()
        page.screenshot(path=str(screenshot_dir() / "new-automation-desktop-light.png"))
        page.keyboard.press("Escape")
        expect(menu).to_be_focused()
        expect(page.get_by_role("group", name="New automation")).to_be_hidden()
        for label, hash in choices:
            page.goto(BASE + "/#automations")
            menu.click()
            page.get_by_role("group", name="New automation").get_by_role("button", name=re.compile("^" + label)).click()
            expect(page).to_have_url(BASE + "/" + hash)
            # The URL changes before a page loading for the first time replaces this one; going back now would find the menu still open.
            expect(menu).to_have_count(0)
        rows = page.get_by_role("table", name="Recipe types").locator("tbody tr")
        expect(rows).to_have_count(5)
        page.get_by_role("button", name="Show all").click()
        expect(rows).to_have_count(15)
        control = "#automations/buttons/device%3Ademo_wall_buttons"
        for old, new in [("#recipes", "#automations/recipes"), ("#parameters/recipes", "#automations/recipes"), ("#buttons", "#automations/buttons"),
                         ("#buttons/device%3Ademo_wall_buttons", control), ("#automations/live", "#automations/live"),
                         ("#automations/describe", "#automations/describe"), ("#organize/automations", "#automations")]:
            with self.subTest(old=old):
                page.goto("about:blank")
                page.goto(BASE + "/" + old)
                expect(page).to_have_url(BASE + "/" + new)
                expect(page.get_by_role("tablist", name="Automations")).to_be_visible()
        self.assertEqual((self.errors, self.writes), ([], []))

    def test_a_row_opens_go_live_where_it_still_asks(self):
        page = self.open()
        action = page.get_by_role("button", name=re.compile(r"^(Review and go live|Resolve|Hand back): ")).first
        kind = action.inner_text()
        action.click()
        expect(page).to_have_url(re.compile(r"#automations/live/taxis_"))
        if kind == "Hand back":
            expect(page.get_by_role("alertdialog")).to_be_visible()
        else:
            expect(page.get_by_role("button", name="Switch over")).to_be_visible()
        self.assertEqual((self.errors, self.writes), ([], []))

    def test_it_says_while_it_is_still_checking(self):
        context = self.browser.new_context(viewport={"width": 1360, "height": 900})
        page = context.new_page()
        page.on("pageerror", lambda error: self.errors.append(str(error)))
        held = []
        page.route("**/api/handover*", lambda route: held.append(route))
        page.goto(BASE + "/#automations")
        status = page.get_by_role("status").filter(has_text="Still checking what needs attention…")
        expect(status).to_be_visible()
        self.assertEqual(self.total(page), len(self.automations))
        for route in held:
            route.continue_()
        expect(status).to_have_count(0)
        self.assertEqual(self.errors, [])

    def test_a_failed_hand_over_read_still_lists_and_can_be_tried_again(self):
        context = self.browser.new_context(viewport={"width": 360, "height": 780}, color_scheme="dark")
        page = context.new_page()
        page.on("pageerror", lambda error: self.errors.append(str(error)))
        down = [True]
        page.route("**/api/handover*", lambda route: route.fulfill(status=502, json={"ok": False, "error": "down"}) if down[0] else route.continue_())
        page.goto(BASE + "/#automations")
        alert = page.get_by_role("alert").filter(has_text="Taxis couldn't read what can go live.")
        expect(alert).to_be_visible()
        self.assertEqual(self.total(page), len(self.automations))
        self.narrow(page)
        down[0] = False
        alert.get_by_role("button", name="Try again").click()
        expect(alert).to_have_count(0)
        expect(page.get_by_text("Checking…")).to_have_count(0)
        self.narrow(page)
        page.screenshot(path=str(screenshot_dir() / "automations-phone-dark.png"), full_page=True)
        page.get_by_role("button", name="New automation").click()
        self.narrow(page)
        box = page.get_by_role("group", name="New automation").bounding_box()
        self.assertGreaterEqual(box["x"], 0)
        self.assertLessEqual(box["x"] + box["width"], 360)
        page.screenshot(path=str(screenshot_dir() / "new-automation-phone-dark.png"))
        page.keyboard.press("Escape")
        for tab in ["Go live", "Buttons", "Describe", "Ready-made", "All"]:
            page.get_by_role("tablist", name="Automations").get_by_role("tab", name=tab, exact=True).press("Enter")
            expect(page.get_by_role("tab", name=tab, exact=True)).to_have_attribute("aria-selected", "true")
            self.narrow(page)
        self.assertEqual(self.errors, [])


if __name__ == "__main__":
    unittest.main()
