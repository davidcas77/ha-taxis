"""The control panel (#control), at 390 and 1360 px.

Needs the fake house with things to control, so start the fake Home Assistant
with MOCK_HA_CONTROL=1, fresh for each run, then (see browser_common.py):
  MOCK_HA_CONTROL=1 TAXIS_TEST_URL=http://localhost:8099 python3 scripts/control-browser.py
The presses change the fake house; the favourites are cleared at the start.
"""
import os
import re
import time
import unittest

from playwright.sync_api import expect, sync_playwright

from browser_common import BASE, launch, screenshot_dir

HEADERS = {"X-Taxis-Request": "1", "Content-Type": "application/json"}
FITS = "document.documentElement.scrollWidth <= document.documentElement.clientWidth && [...document.querySelectorAll('main')].every(m => m.scrollWidth <= m.clientWidth)"


@unittest.skipUnless(os.environ.get("MOCK_HA_CONTROL") == "1", "requires the fake house with things to control (scripts/browser-fixtures.sh)")
class ControlBrowser(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.playwright = sync_playwright().start()
        cls.browser = launch(cls.playwright)

    @classmethod
    def tearDownClass(cls):
        cls.browser.close()
        cls.playwright.stop()

    def open(self, width, path="/", before=None):
        context = self.browser.new_context(viewport={"width": width, "height": 844})
        self.addCleanup(context.close)
        page = context.new_page()
        page.set_default_timeout(10000)
        errors = []
        page.on("pageerror", lambda error: errors.append(str(error)))
        self.addCleanup(lambda: self.assertEqual(errors, []))
        if before:
            before(page)
        page.goto(BASE + path)
        return page

    def lights(self, page, room):
        return page.get_by_role("switch", name=f"{room} lights", exact=True)

    def press_elsewhere(self, page, intent, ids, confirmed=False):
        """Another client: the same server, not this page."""
        body = {"intent": intent, "entityIds": ids, **({"confirmed": True} if confirmed else {})}
        self.assertTrue(page.request.post(BASE + "/api/control", data=body, headers=HEADERS).ok)

    def press_elsewhere_value(self, page, intent, ids, value):
        body = {"intent": intent, "entityIds": ids, "value": value}
        self.assertTrue(page.request.post(BASE + "/api/control", data=body, headers=HEADERS).ok)

    def save_favourites(self, page, ids):
        revision = page.request.get(BASE + "/api/settings/panel").json()["revision"]
        saved = page.request.put(BASE + "/api/settings/panel", data={"favourites": ids}, headers={**HEADERS, "If-Match": revision})
        self.assertTrue(saved.ok)

    def set_room(self, page, room, on):
        switch = self.lights(page, room)
        expect(switch).to_be_enabled()
        if switch.get_attribute("aria-checked") != str(on).lower():
            switch.click()
        expect(switch).to_have_attribute("aria-checked", str(on).lower())

    def test_opens_by_default_and_fits(self):
        for width in [390, 1360]:
            with self.subTest(width=width):
                page = self.open(width)
                expect(page.get_by_role("heading", level=1, name="Demo House")).to_be_visible()
                expect(page.get_by_role("navigation", name="Pages").get_by_role("button", name="Control", exact=True)).to_have_attribute("aria-current", "page")
                expect(self.lights(page, "Kitchen")).to_be_enabled()
                self.assertTrue(page.evaluate(FITS))
                if width == 390:
                    card = page.locator("[data-room]").first.bounding_box()
                    self.assertLessEqual(card["y"] + card["height"], 844, "a whole room card on the first screen")
                    expect(page.get_by_role("button", name="Ask Taxis")).to_have_count(0)
                    nav = page.get_by_role("navigation", name="Pages")
                    nav.get_by_role("button", name="Tools", exact=True).click()
                    nav.get_by_role("button", name="Ask Taxis", exact=True).click()
                    expect(page.get_by_role("dialog", name="Ask Taxis assistant")).to_be_visible()
                page.goto(BASE + "/#control/living_room")
                expect(page.get_by_role("heading", level=1, name="Living room")).to_be_visible()
                self.assertTrue(page.evaluate(FITS))
                page.screenshot(path=str(screenshot_dir() / f"control-room-{width}.png"))

    def test_presses_and_other_clients(self):
        for width in [390, 1360]:
            with self.subTest(width=width):
                page = self.open(width)
                self.set_room(page, "Kitchen", False)
                # Let that press be confirmed before someone else presses.
                page.wait_for_timeout(1500)
                # Switched on somewhere else: shown without a reload.
                self.press_elsewhere(page, "on", ["light.kitchen_main"])
                expect(self.lights(page, "Kitchen")).to_have_attribute("aria-checked", "true")
                self.press_elsewhere(page, "off", ["light.kitchen_main"])
                expect(self.lights(page, "Kitchen")).to_have_attribute("aria-checked", "false")

                # Shown at once while the request hasn't been answered, then confirmed.
                held = []
                page.route("**/api/control", lambda route: held.append(route))
                self.lights(page, "Kitchen").click()
                expect(self.lights(page, "Kitchen")).to_have_attribute("aria-checked", "true")
                page.wait_for_timeout(200)
                held[0].continue_()
                page.unroute("**/api/control")
                page.wait_for_timeout(5500)
                expect(self.lights(page, "Kitchen")).to_have_attribute("aria-checked", "true")

                # A failed press goes back, with the server's sentence.
                page.route("**/api/control", lambda route: route.fulfill(status=502, json={"ok": False, "error": "The kitchen hub is asleep."}))
                self.lights(page, "Kitchen").click()
                expect(page.get_by_text("The kitchen hub is asleep.")).to_be_visible()
                expect(self.lights(page, "Kitchen")).to_have_attribute("aria-checked", "true")

    def test_unlock_asks_and_all_off(self):
        page = self.open(390)
        self.set_room(page, "Kitchen", True)
        self.press_elsewhere(page, "lock", ["lock.front_door"])
        page.goto(BASE + "/#control/hallway")
        sent = []
        page.on("request", lambda request: sent.append(request.post_data) if request.url.endswith("/api/control") else None)
        unlock = page.get_by_role("button", name=re.compile(r"^Unlock .*Front door"))
        unlock.click()
        question = page.locator("dialog[open]")
        expect(question).to_contain_text(re.compile(r"Unlock .*Front door in Hallway\?"))
        question.get_by_role("button", name="Cancel").click()
        expect(question).to_have_count(0)
        expect(unlock).to_be_focused()
        self.assertEqual(sent, [])

        page.goto(BASE + "/#control")
        house = page.get_by_role("region", name="The house")
        house.get_by_role("button", name=re.compile(r"lights? on$")).click()
        house.get_by_role("button", name=re.compile(r"^Turn off \d+ lights?$")).click()
        expect(house.get_by_role("button", name="Lights off")).to_be_visible()
        expect(house.get_by_role("button", name=re.compile("^Turn off"))).to_have_count(0)
        house.get_by_role("button", name="Lights off").click()
        expect(house.get_by_role("button", name="Lights off")).to_have_count(0)
        expect(self.lights(page, "Kitchen")).to_have_attribute("aria-checked", "false")

    def test_a_groups_hidden_lamp_counts_and_switches(self):
        page = self.open(390)
        desk = self.lights(page, "Study")
        expect(desk).to_have_attribute("aria-checked", "true")
        self.set_room(page, "Cellar", True)
        # The listed lamp off elsewhere: the hidden one is still on.
        self.press_elsewhere(page, "off", ["light.cellar_bulb"])
        page.reload()
        expect(self.lights(page, "Cellar")).to_have_attribute("aria-checked", "true")
        self.set_room(page, "Cellar", False)
        # Only the cellar's part of the group was switched.
        expect(desk).to_have_attribute("aria-checked", "true")

    def test_a_slider_let_go_where_it_began_follows_again(self):
        page = self.open(390, "/#control/living_room")
        slider = page.get_by_role("slider", name=re.compile("Living lamp.*brightness", re.IGNORECASE))
        expect(slider).to_be_enabled()
        slider.evaluate("""(input) => {
            const put = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
            const start = input.value;
            for (const value of [String(Number(start) + 5), start]) {
                put.call(input, value);
                input.dispatchEvent(new Event("input", { bubbles: true }));
            }
            input.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
        }""")
        page.wait_for_timeout(1500)
        self.press_elsewhere_value(page, "brightness", ["light.living_lamp"], 80)
        expect(slider).to_have_value("80")

    def test_a_favourite_that_is_gone_can_be_removed(self):
        page = self.open(390)
        self.save_favourites(page, ["light.gone_for_good"])
        page.reload()
        favourites = page.get_by_role("region", name="Favourites")
        favourites.get_by_role("button", name="Edit favourites").click()
        expect(favourites).to_contain_text("Not in Home Assistant any more")
        favourites.get_by_role("button", name="Remove light.gone_for_good from favourites").click()
        expect(favourites).to_have_count(0)
        self.assertEqual(page.request.get(BASE + "/api/settings/panel").json()["panel"]["favourites"], [])

    def test_pause_and_resume_a_room(self):
        for width in [390, 1360]:
            with self.subTest(width=width):
                page = self.open(width)
                card = page.locator("[data-room='kitchen']")
                page.get_by_role("button", name="Pause Kitchen automation").click()
                expect(card).to_contain_text("Paused")
                resume = page.get_by_role("button", name="Resume Kitchen automation")
                expect(resume).to_be_focused()
                resume.click()
                expect(card).to_contain_text("Automatic")

    def test_favourites(self):
        page = self.open(390)
        self.save_favourites(page, [])
        page.goto(BASE + "/#control/living_room")
        first = page.get_by_role("button", name="Add Living room Living lamp to favourites")
        first.click()
        expect(first).to_have_attribute("aria-pressed", "true")
        second = page.get_by_role("button", name="Add Living room Living spots to favourites")
        second.click()
        expect(second).to_have_attribute("aria-pressed", "true")
        page.goto(BASE + "/#control")
        favourites = page.get_by_role("region", name="Favourites")
        names = favourites.locator("li span.truncate.font-medium")
        expect(names).to_have_text(["Living lamp", "Living spots"])
        favourites.get_by_role("button", name="Edit favourites").click()
        later = favourites.get_by_role("button", name="Move Living room Living lamp later")
        later.click()
        expect(names).to_have_text(["Living spots", "Living lamp"])
        expect(later).to_be_focused()
        page.screenshot(path=str(screenshot_dir() / "control-favourites-edit.png"))
        favourites.get_by_role("button", name="Done editing favourites").click()
        page.reload()
        expect(names).to_have_text(["Living spots", "Living lamp"])
        tile = favourites.get_by_role("button", name="Living room Living lamp")
        before = tile.get_attribute("aria-pressed")
        tile.click()
        expect(tile).to_have_attribute("aria-pressed", "false" if before == "true" else "true")
        page.screenshot(path=str(screenshot_dir() / "control-favourites.png"))
        self.save_favourites(page, [])

    def test_search(self):
        for width in [390, 1360]:
            with self.subTest(width=width):
                page = self.open(width)
                expect(self.lights(page, "Kitchen")).to_be_enabled()
                page.keyboard.press("/")
                field = page.get_by_role("searchbox", name="Find a room or device")
                expect(field).to_be_focused()
                field.fill("kitchen")
                results = page.get_by_role("region", name="Search results")
                expect(results.get_by_role("link", name="Kitchen")).to_be_visible()
                expect(results.get_by_role("switch", name="Kitchen main")).to_be_visible()
                self.assertTrue(page.evaluate(FITS))
                page.screenshot(path=str(screenshot_dir() / f"control-search-{width}.png"))
                page.keyboard.press("Escape")
                expect(field).to_have_value("")
                field.fill("kitchen")
                page.keyboard.press("Enter")
                page.wait_for_url("**/#control/kitchen")

    def test_stale_and_recovery(self):
        page = self.open(390)
        stream = page.request.fetch(BASE + "/api/hierarchy")
        self.assertTrue(stream.ok)
        calls = []

        def cut(route):
            calls.append(1)
            if len(calls) == 1:
                route.fulfill(status=200, content_type="text/event-stream", body='event: snapshot\ndata: {"states":{}}\n\n')
            elif len(calls) < 4:
                route.fulfill(status=503, body="no")
            else:
                route.continue_()

        page.route("**/api/live", cut)
        page.reload()
        stale = page.get_by_text(re.compile(r"^Reconnecting\. What you see is from "))
        expect(stale).to_be_visible()
        expect(stale).to_have_count(0, timeout=20000)
        expect(self.lights(page, "Kitchen")).to_be_enabled()

    def without_rooms(self, page, extra=0):
        """The same home, before any device is in a room."""

        def strip(route):
            reply = route.fetch()
            body = reply.json()
            hierarchy = body["hierarchy"]
            # Such a home has no automations or helpers of its own for a room yet, which would make a card.
            helpers = ("automation", "timer", "input_boolean")
            platforms = ("group", "template", "min_max")
            hierarchy["entities"] = {k: e for k, e in hierarchy["entities"].items() if e["domain"] not in helpers and e["platform"] not in platforms}
            lamp = hierarchy["entities"]["light.stair_lamp"]
            for i in range(extra):
                hierarchy["entities"][f"light.extra_{i}"] = {**lamp, "entityId": f"light.extra_{i}", "name": f"Extra {i:02}", "deviceId": None}
            for kind in ["devices", "entities"]:
                for item in hierarchy[kind].values():
                    item["areaId"] = None
            for area in hierarchy["areas"].values():
                area["entityIds"] = []
            hierarchy["unassignedEntityIds"] = list(hierarchy["entities"])
            route.fulfill(response=reply, json=body)

        page.route("**/api/hierarchy*", strip)

    def test_a_house_before_devices_are_in_rooms(self):
        for width in [390, 1360]:
            with self.subTest(width=width):
                page = self.open(width, before=self.without_rooms)
                self.save_favourites(page, [])
                page.reload()
                expect(page.get_by_text("Press a star to keep something here.")).to_be_visible()
                expect(page.get_by_role("heading", level=2, name="Lights", exact=True)).to_be_visible()
                expect(page.get_by_role("heading", level=2, name="Media", exact=True)).to_be_visible()
                expect(page.get_by_text(re.compile(r"^Not in a room"))).to_have_count(0)
                expect(page.locator("[data-room]")).to_have_count(0)
                expect(page.get_by_text("30 devices aren't in a room yet. Taxis can suggest a room for 14 of them.")).to_be_visible()
                self.assertTrue(page.evaluate(FITS))
                page.screenshot(path=str(screenshot_dir() / f"control-no-rooms-{width}.png"))
                page.get_by_role("link", name="Put them in rooms").click()
                # Most of the suggestions are on the Entities tab, and one is for a lamp counted here.
                entities = page.get_by_role("tab", name=re.compile(r"^Entities"))
                expect(entities).to_have_attribute("aria-selected", "true")
                expect(page.get_by_role("tabpanel")).to_contain_text(re.compile(r"Bathroom ceiling\s*Suggested · Bathroom"))
                devices = page.get_by_role("tab", name=re.compile(r"^Devices"))
                devices.click()
                page.wait_for_url("**/#unassigned")
                expect(devices).to_have_attribute("aria-selected", "true")
                page.goto(BASE + "/#unassigned/entities")
                expect(entities).to_have_attribute("aria-selected", "true")
                page.go_back()
                expect(devices).to_have_attribute("aria-selected", "true")
                page.go_back()
                expect(entities).to_have_attribute("aria-selected", "true")
                page.screenshot(path=str(screenshot_dir() / f"control-no-rooms-target-{width}.png"))

    def test_a_long_kind_shows_60_until_asked(self):
        page = self.open(390, before=lambda p: self.without_rooms(p, extra=70))
        stars = page.get_by_role("button", name=re.compile(r"^Add Extra \d+ to favourites$"))
        more = page.get_by_role("button", name=re.compile(r"^Show all \d+$"))
        expect(more).to_have_text("Show all 88")
        expect(page.get_by_role("button", name="Add Extra 69 to favourites")).to_have_count(0)
        more.click()
        expect(stars).to_have_count(70)

    def test_with_room_cards_what_is_loose_stays_closed_below_them(self):
        page = self.open(390)
        expect(self.lights(page, "Kitchen")).to_be_enabled()
        summary = page.get_by_text(re.compile(r"^Not in a room \(\d+\)$"))
        expect(summary).to_be_visible()
        expect(page.get_by_text("Taxis can suggest a room")).to_have_count(0)
        expect(page.get_by_role("link", name="Put them in rooms")).to_have_count(0)
        summary.click()
        expect(page.locator("details h2").first).to_be_visible()

    def test_the_room_page_says_who_is_in_charge_and_when_it_is_old(self):
        for width in [390, 1360]:
            with self.subTest(width=width):
                page = self.open(width, "/#control/kitchen")
                expect(page.get_by_text("Taxis runs this room.")).to_be_visible()
                page.get_by_role("button", name="Pause Kitchen automation").click()
                expect(page.get_by_text("Taxis is waiting until you resume.")).to_be_visible()
                page.get_by_role("button", name="Resume Kitchen automation").click()
                expect(page.get_by_text("Taxis runs this room.")).to_be_visible()
                page.screenshot(path=str(screenshot_dir() / f"control-room-explained-{width}.png"))

                page.goto(BASE + "/#control")
                manual = page.locator("[data-room]", has_text="Manual").first
                room = manual.get_by_role("heading").inner_text()
                manual.get_by_role("link").click()
                expect(page.get_by_text("No automation runs just this room.")).to_be_visible()
                expect(page.get_by_role("link", name="Set up this room")).to_have_count(1)
                page.screenshot(path=str(screenshot_dir() / f"control-room-manual-{width}.png"))

                down = []

                # The snapshot every time until the page has it (a first request can be dropped), then nothing.
                def cut(route):
                    if not down:
                        route.fulfill(status=200, content_type="text/event-stream", body='event: snapshot\ndata: {"states":{}}\n\n')
                    else:
                        route.fulfill(status=503, body="no")

                heading = page.get_by_role("heading", level=1, name=room, exact=True)
                before = heading.bounding_box()
                # A new page, so that the stream of the old one can't take the only snapshot.
                page = self.open(width, "/#" + page.url.split("#")[1], before=lambda p: p.route("**/api/live", cut))
                heading = page.get_by_role("heading", level=1, name=room, exact=True)
                expect(page.get_by_role("heading", level=2, name="Lights", exact=True)).to_be_visible()
                expect(page.get_by_text("Loading")).to_have_count(0)
                down.append(True)
                expect(page.get_by_text(re.compile(r"^Reconnecting\. What you see is from "))).to_be_visible()
                self.assertEqual(heading.bounding_box()["y"], before["y"], "nothing moves for the notice")
                self.assertTrue(page.evaluate(FITS))
                page.screenshot(path=str(screenshot_dir() / f"control-room-stale-{width}.png"))

    def test_keyboard_only_through_a_room(self):
        page = self.open(1360)
        self.set_room(page, "Kitchen", False)
        link = page.get_by_role("link", name="Kitchen", exact=True)
        link.focus()
        page.keyboard.press("Enter")
        page.wait_for_url("**/#control/kitchen")
        switch = page.get_by_role("switch", name="Kitchen main")
        expect(switch).to_be_enabled()
        for _ in range(30):
            if switch.evaluate("e => e === document.activeElement"):
                break
            page.keyboard.press("Tab")
        expect(switch).to_be_focused()
        page.keyboard.press("Space")
        expect(switch).to_have_attribute("aria-checked", "true")
        slider = page.get_by_role("slider", name="Kitchen main brightness")
        page.keyboard.press("Tab")
        expect(slider).to_be_focused()
        page.keyboard.press("ArrowLeft")
        expect(slider).to_have_attribute("aria-valuetext", "99 percent")
        time.sleep(1)
        back = page.get_by_role("link", name="All rooms")
        back.focus()
        page.keyboard.press("Enter")
        page.wait_for_url("**/#control")


if __name__ == "__main__":
    unittest.main(verbosity=2)
