"""Go live: hand a room over to Taxis and back against the Demo House, then the states it has no case for."""
import json
import re
import unittest
import urllib.request

from playwright.sync_api import expect, sync_playwright

from browser_common import BASE, launch, screenshot_dir

ROOM = "taxis_area_climate_living"
OPEN = "Living room, Area climate"


def rows():
    with urllib.request.urlopen(BASE + "/api/handover?refresh=1") as response:
        return {row["automationId"]: row for row in json.load(response)["rows"]}


def post(body):
    headers = {"Content-Type": "application/json", "X-Taxis-Request": "1"}
    with urllib.request.urlopen(urllib.request.Request(BASE + "/api/handover", json.dumps(body).encode(), headers)) as response:
        assert json.load(response)["ok"]


def other(name, match="same-job", state="on", also_uses=(), also_controls=()):
    ref = lambda text: {"entityId": "sensor." + text.lower().replace(" ", "_"), "name": text}
    return {
        "id": name, "entityId": "automation." + name.lower().replace(" ", "_"), "name": name, "state": state, "editable": True, "match": match,
        "shares": [], "alsoUses": [ref(t) for t in also_uses], "alsoControls": [ref(t) for t in also_controls],
    }


def row(key, room, status, **patch):
    return {
        "automationId": key, "entityId": "automation." + key, "name": room + " – Motion lights (Taxis)", "areaId": key, "areaName": room,
        "recipe": "motion_lights", "status": status, "lastRun": None, "outputs": [{"entityId": "light.a", "name": room + " lights"}], "others": [],
        "blockers": [], "warnings": [], "handedOver": None, "token": "t", **patch,
    }


FIXTURE = [
    row("taxis_a", "Garage", "interrupted", handedOver={"at": "2026-01-01T00:00:00Z", "stoodDown": [{"id": "x", "name": "Garage old light"}]}),
    row(
        "taxis_b",
        "Hallway",
        "ready",
        others=[
            other("Hall light on motion", also_uses=["House occupied", "Lux kitchen"], also_controls=["Porch light", "Stair lamp"]),
            other("Evening scene", match="unsure"),
            other("Wall button", match="button"),
            other("Old night light", state="off"),
        ],
        warnings=["“Hall motion” is unavailable right now."],
    ),
    row("taxis_c", "Cellar", "blocked", blockers=["“binary_sensor.cellar_occupied” is used by this automation and isn't in Home Assistant."]),
    row("taxis_d", "Study", "live", lastRun="2026-01-01T00:00:00Z"),
]


class GoLive(unittest.TestCase):
    def setUp(self):
        self.playwright = sync_playwright().start()
        self.browser = launch(self.playwright)
        self.errors = []

    def tearDown(self):
        self.browser.close()
        self.playwright.stop()

    def open(self, width=1360, scheme="light"):
        context = self.browser.new_context(viewport={"width": width, "height": 900 if width > 500 else 844}, color_scheme=scheme)
        page = context.new_page()
        page.on("pageerror", lambda error: self.errors.append(str(error)))
        return page

    def button(self, page, name):
        return page.get_by_role("button", name=name, exact=True)

    def fits(self, page):
        self.assertLessEqual(page.evaluate("document.documentElement.scrollWidth - window.innerWidth"), 0)
        for button in page.locator("main button:visible").all():
            self.assertGreaterEqual(button.bounding_box()["height"], 44, button.inner_text())

    def test_hand_over_and_back_in_the_demo_house(self):
        before = rows()[ROOM]
        page = self.open()
        page.goto(BASE + "/#automations/live")
        expect(page.get_by_role("heading", name="Go live", level=1)).to_be_visible()
        if before["handedOver"] is None and before["status"] == "live":
            expect(page.get_by_role("heading", name="Both are on")).to_be_visible()
            self.button(page, "Resolve: " + OPEN).click()
            expect(page.get_by_role("heading", name="Living room: Taxis is already on")).to_be_focused()
            self.button(page, "Cancel").click()
        if before["status"] == "live":
            post({"action": "hand-back", "automationId": ROOM})
        try:
            page.reload()
            expect(page.get_by_text("Yours now: Heating schedule")).to_be_visible()
            review = self.button(page, "Review: " + OPEN)
            review.click()
            heading = page.get_by_role("heading", name="Switch Living room over")
            expect(heading).to_be_focused()
            page.keyboard.press("Escape")
            expect(heading).to_have_count(0)
            expect(review).to_be_focused()
            page.keyboard.press("Enter")
            mine = page.get_by_role("checkbox", name="Heating schedule")
            expect(mine).to_be_checked()
            mine.uncheck()
            expect(page.get_by_text("Heating schedule stays on too")).to_be_visible()
            mine.check()
            self.button(page, "Switch over").click()
            expect(page.get_by_role("heading", name="Living room is live")).to_be_focused()
            self.assertEqual(rows()[ROOM]["others"][0]["state"], "off")
            page.screenshot(path=str(screenshot_dir() / "go-live-demo-result.png"), full_page=True)

            self.button(page, "Hand back").first.click()
            self.button(page, "Cancel").click()
            self.button(page, "Hand back: " + OPEN).click()
            question = page.get_by_role("alertdialog")
            expect(question).to_contain_text("These come on again: Heating schedule.")
            question.get_by_role("button", name="Hand back", exact=True).click()
            expect(page.get_by_role("heading", name="Living room is handed back")).to_be_visible()
            state = rows()[ROOM]
            self.assertEqual((state["status"], state["others"][0]["state"]), ("ready", "on"))

            page.goto(BASE + "/#automations/recipes")
            page.get_by_role("table", name="Recipe types").get_by_role("button", name="Area climate", exact=True).click()
            page.get_by_role("tab", name="Availability", exact=True).click()
            page.get_by_role("navigation", name="Recipe areas").get_by_role("button", name=re.compile("^Living room")).click()
            details = page.get_by_role("article", name="Recipe details")
            expect(details.get_by_text("Installed, off", exact=True)).to_be_visible()
            details.get_by_role("link", name="Go live", exact=True).click()
            expect(page.get_by_role("heading", name="Go live", level=1)).to_be_visible()
        finally:
            # Leave the Demo House as the other scenarios expect it: both on.
            last = rows()[ROOM]
            if last["status"] == "ready":
                post({"action": "go-live", "automationId": ROOM, "standDown": [], "token": last["token"]})
        page.goto(BASE + "/#guide")
        expect(page.get_by_role("heading", name=re.compile(r"^Automations: \d+ of \d+ live$"))).to_be_visible()
        page.screenshot(path=str(screenshot_dir() / "go-live-home.png"))
        self.assertEqual(self.errors, [])

    def test_every_state_on_phone_and_desktop(self):
        for width in (1360, 390):
            for scheme in ("light", "dark"):
                with self.subTest(width=width, scheme=scheme):
                    self.states(width, scheme)
        self.assertEqual(self.errors, [])

    def states(self, width, scheme):
        page = self.open(width, scheme)
        step = lambda name, ok, message: {"id": name, "name": name, "to": "off", "ok": ok, "message": message}
        answers = [
            (409, {"ok": False, "error": "Something changed since you reviewed this. Review it again."}),
            (502, {"ok": False, "error": "Couldn't switch over.", "steps": [step("Hall light on motion", True, "Switched off."), step("Hallway lights", False, "Didn't switch on.")]}),
        ]
        sent = []

        def handover(route):
            if route.request.method == "GET":
                return route.fulfill(json={"ok": True, "rows": FIXTURE, "fetchedAt": "2026-01-01T00:00:00Z"})
            sent.append(route.request.post_data_json)
            status, body = answers.pop(0)
            route.fulfill(status=status, json=body)

        page.route("**/api/handover*", handover)
        shot = lambda name: page.screenshot(path=str(screenshot_dir() / f"go-live-{name}-{width}-{scheme}.png"), full_page=True)
        page.goto(BASE + "/#automations/live")
        expect(page.get_by_role("heading", name="Blocked")).to_be_visible()
        titles = page.locator("main h2").all_inner_texts()
        self.assertEqual(titles[:4], ["Interrupted", "Ready", "Blocked", "Live"])
        self.fits(page)
        shot("list")

        self.button(page, "Review: Hallway, Motion lights").click()
        expect(page.get_by_role("checkbox", name="Hall light on motion")).to_be_checked()
        expect(page.get_by_role("checkbox", name="Evening scene")).not_to_be_checked()
        expect(page.get_by_text("Taxis can't tell whether this does the same job.")).to_be_visible()
        expect(page.get_by_text("Also controls Porch light, Stair lamp, which will no longer be automated by it.")).to_be_visible()
        expect(page.get_by_text("Yours also looks at: House occupied, Lux kitchen. Taxis doesn't.")).to_be_visible()
        expect(page.get_by_text("Old night light: already off")).to_be_visible()
        expect(page.get_by_text("Stays on: Wall button (a button or remote)")).to_be_visible()
        self.fits(page)
        shot("review")

        self.button(page, "Switch over").click()
        expect(page.get_by_role("alert").filter(has_text="Something changed")).to_be_visible()
        self.button(page, "Switch over").click()
        expect(page.get_by_role("heading", name="Hallway: that didn't work")).to_be_focused()
        expect(page.get_by_text("Didn't switch on.")).to_be_visible()
        expect(page.get_by_role("heading", name="Hallway is live")).to_have_count(0)
        self.assertEqual(sent[0]["standDown"], ["Hall light on motion"])
        self.fits(page)
        shot("result")
        page.context.close()


if __name__ == "__main__":
    unittest.main(verbosity=2)
