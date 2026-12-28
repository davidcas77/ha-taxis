"""Button mapping flows against the dummy HA. All writes and paid calls intercepted."""
import copy
import hashlib
import importlib.util
import json
import os
import re
from pathlib import Path
import unittest
from playwright.sync_api import expect
import urllib.request
from urllib.parse import unquote, urlsplit

spec = importlib.util.spec_from_file_location('guide_fixture', Path(__file__).with_name('guide-browser.py'))
fixture = importlib.util.module_from_spec(spec)
spec.loader.exec_module(fixture)


class ButtonsRegression(fixture.GuideFixture):
    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        if cls.original['hierarchy']['home']['name'] != 'Demo House':
            raise RuntimeError('Use the isolated dummy HA only')
        with urllib.request.urlopen(fixture.BASE + '/api/buttons', timeout=30) as response:
            cls.button_original = json.load(response)
        if not any(c['id'] == 'device:demo_wall_buttons' for c in cls.button_original['inventory']['controls']):
            raise RuntimeError('Start the current mock with button demonstration data')

    def setUp(self):
        super().setUp()
        self.inv = copy.deepcopy(self.button_original['inventory'])
        self.inv['controls'] = [c for c in self.inv['controls'] if c['id'].startswith('device:demo_')]
        self.inv['managed'], self.inv['notes'] = [], []
        self.inv['coverage'] = {'automations': 1, 'readable': 1, 'unreadable': 0}
        self.inv['controls'].append({'id': 'device:unknown', 'deviceId': 'unknown', 'name': 'Unexposed keypad', 'areaId': None, 'manufacturer': 'Fixture', 'model': 'Keypad', 'integrations': ['other'], 'gestures': [], 'notes': ['No button metadata returned.'], 'existing': {}})
        base = copy.deepcopy(next(iter(self.original['hierarchy']['devices'].values())))
        for c in self.inv['controls']:
            self.body['hierarchy']['devices'][c['deviceId']] = {**base, 'id': c['deviceId'], 'name': c['name'], 'areaId': c['areaId'], 'entityIds': []}
        self.add_entity('light.living_all', 'light', platform='group', members=['light.living_bulb'])
        self.add_entity('script.goodnight', 'automation')
        self.queue_calls, self.ai_calls, self.ai_previews = [], [], []
        self.ai_results = []
        self.ai_preview = {'content': '{"control":"Selected fixture","matches":1}', 'fingerprint': 'b' * 64, 'count': 1}
        self.fail_queue = False
        self.fingerprint = 'a' * 64
        self.page.route('**/api/buttons*', lambda r: r.fulfill(json={'ok': True, 'inventory': self.inv, 'fingerprint': self.fingerprint}))
        self.page.route('**/api/changes', lambda r: r.fulfill(json={'ok': True, 'changes': self.queued, 'version': f'{len(self.queue_calls):016x}'}))
        def queue(route):
            body = route.request.post_data_json
            self.queue_calls.append(body)
            control_id = body['controlId']
            c = next(c for c in self.inv['controls']
                     if c['id'] == control_id or c.get('companionControl', {}).get('id') == control_id)
            g = next(g for g in c['gestures'] if g['key'] == body['gestureKey'] and g.get('sourceControlId', c['id']) == control_id)
            sibling_keys = [g['key']]
            if 'physicalButton' in g:
                sibling_keys = [s['key'] for s in c['gestures']
                                if s.get('physicalButton') == g['physicalButton'] and s['gesture'] == g['gesture']
                                and s.get('sourceControlId', c['id']) == control_id]
            conflicts = [item for key in sibling_keys for item in c['existing'].get(key, [])]
            if self.fail_queue or (conflicts or self.inv['coverage']['unreadable']) and not body['allowExisting']:
                route.fulfill(status=409, json={'ok': False, 'error': 'Existing or unreadable automations may handle this button. Review coexistence first.'})
                return
            output = body['action']['entityId'] or 'service:' + body['action']['service']
            digest = hashlib.sha256(json.dumps(output, separators=(',', ':')).encode()).hexdigest()[:20]
            target = 'taxis_buttons_' + digest
            old = next((v for v in self.queued if v['targetId'] == target), None)
            key = hashlib.sha256(json.dumps([control_id, g['key']], separators=(',', ':')).encode()).hexdigest()[:24]
            binding = {'key': key, 'controlId': control_id, 'gestureKey': g['key'], 'button': g['button'], 'gesture': g['gesture'], 'trigger': g['trigger'], 'action': body['action'], 'enabled': body['enabled']}
            for k in ['eventEntity', 'eventType']:
                if k in g:
                    binding[k] = g[k]
            mappings = [b for b in old['after']['button_map']['bindings'] if b['key'] != key] if old else []
            mappings.append(binding)
            after = {'automation_id': target, 'alias': 'Taxis buttons · ' + output, 'button_map': {'version': 1, 'output': output, 'bindings': mappings, 'expected': None, 'allowExisting': body['allowExisting']}}
            if old:
                old['after'] = after
            else:
                self.queued.append({'id': len(self.queued) + 1, 'kind': 'automation', 'op': 'create', 'targetId': target, 'scope': None, 'before': {}, 'after': after, 'createdAt': '2026-10-28T00:00:00Z'})
            route.fulfill(json={'ok': True, 'changes': self.queued, 'version': f'{len(self.queue_calls):016x}'})
        self.page.route('**/api/buttons/assign', queue)
        def ai_preview(route):
            self.ai_previews.append(route.request.url)
            route.fulfill(json={'ok': True, 'preview': self.ai_preview})
        self.page.route('**/api/buttons/*/ai-preview', ai_preview)
        def ai_review(route):
            self.ai_calls.append(route.request.post_data_json)
            if self.ai_results:
                status, body = self.ai_results.pop(0)
                route.fulfill(status=status, json=body)
            else:
                route.fulfill(json={'ok': True, 'model': 'middle-fixture', 'text': 'Review the existing trigger before adding a second handler.'})
        self.page.route('**/api/buttons/*/ai-review', ai_review)
        self.reference_rows, self.reference_calls = {}, []
        def references(route):
            path = unquote(urlsplit(route.request.url).path).split("/")
            control_id = path[-2] if path[-1] == "references" else path[-3]
            rows = self.reference_rows.setdefault(control_id, [])
            method = route.request.method
            if method == "GET":
                route.fulfill(json={"ok": True, "references": rows})
                return
            body = route.request.post_data_json
            self.reference_calls.append((method, control_id, path[-1], body))
            if method == "POST":
                rows.append({**body, "id": "24d5e061-6d13-4353-bfc6-8d909bf5864f", "revision": 1})
            elif method in ("PUT", "DELETE"):
                note = next((item for item in rows if item["id"] == path[-1] and item["revision"] == body["revision"]), None)
                if note is None:
                    route.fulfill(status=409, json={"ok": False, "error": "This button note changed or was removed."})
                    return
                if method == "PUT":
                    note.update({**body, "revision": body["revision"] + 1})
                else:
                    rows.remove(note)
            route.fulfill(json={"ok": True, "references": rows})
        self.page.route(re.compile(r"/api/buttons/[^/]+/references(?:/[^/]+)?$"), references)

    def open_control(self, id='demo_wall_buttons'):
        self.page.goto(fixture.BASE + '/#automations/buttons/' + 'device%3A' + id, wait_until='networkidle')
        self.page.get_by_role('heading', name='Buttons', exact=True).wait_for()
        c = next(c for c in self.inv['controls'] if c['deviceId'] == id)
        self.page.get_by_role('heading', name=c['name'], exact=True).wait_for()

    def table(self, control='Bedroom wall control'):
        return self.page.get_by_role('table', name='Buttons of ' + control, exact=True)

    def tree(self, control='Bedroom wall control'):
        return self.page.get_by_role('list', name='Button tree for ' + control, exact=True)

    def branch(self, button, control='Bedroom wall control'):
        return self.tree(control).locator(f'details[aria-label="{button}"]')

    def press(self, button='Right', gesture='Short press', control='Bedroom wall control'):
        return self.branch(button, control).locator(f'details[aria-label="{button} · {gesture}"]')

    def show_press(self, details):
        if details.get_attribute('open') is None:
            details.locator(':scope > summary').click()

    def row(self, button='Right', gesture='Short press', source='aqara device trigger', control='Bedroom wall control'):
        """The leaf for one Home Assistant trigger source."""
        details = self.press(button, gesture, control)
        self.show_press(details)
        return details.get_by_role('group', name=gesture + ' · ' + source, exact=True)

    def editor(self, row, target='light.living_all', service='light.toggle'):
        row.get_by_role('button', name=re.compile(r'^Assign action to ')).click()
        form = self.page.get_by_role('form', name=re.compile(r'^Assign '))
        form.get_by_label('Button action target', exact=True).select_option(target)
        form.get_by_label('Button action service', exact=True).select_option(service)
        return form

    def save(self, form):
        form.get_by_role('button', name='Add to changes', exact=True).click()
        self.page.get_by_role('status').filter(has_text='Button mapping added to changes').first.wait_for()
        # An earlier notice can still be on screen; the form closing is what says this one went in.
        expect(form).to_have_count(0)

    def test_buttons_header_keeps_bookmarked_control_selected(self):
        self.open_control()
        header = self.page.get_by_role('navigation', name='Pages')
        expect(header.get_by_role('button', name='Automations', exact=True)).to_have_attribute('aria-current', 'page')
        buttons = self.page.get_by_role('tablist', name='Automations').get_by_role('tab', name='Buttons', exact=True)
        expect(buttons).to_have_attribute('aria-selected', 'true')
        buttons.click()
        expect(self.page).to_have_url(fixture.BASE + '/#automations/buttons/device%3Ademo_wall_buttons')
        expect(self.tree()).to_be_visible()

    def test_press_type_mismatch_starts_collapsed_and_links_to_the_automation(self):
        control = next(c for c in self.inv['controls'] if c['id'] == 'device:demo_wall_buttons')
        control['eventTypeIssues'] = [{
            'sourceEntityId': 'event.fixture_press',
            'automationEntityId': 'automation.fixture_press_filter',
            'automationId': 'fixture_press_filter',
            'advertised': ['single_press', 'multi_press', 'long_press_start'],
            'triggerValues': [],
            'conditionValues': ['Single press', 'Double press', 'Long press'],
        }]
        self.add_entity('automation.fixture_press_filter', 'automation', name='Fixture press filter')
        self.open_control()
        mismatch = self.page.locator('details').filter(has_text='Review press types · 1 mismatch')
        link = mismatch.get_by_role('link', name='Fixture press filter')
        expect(link).to_be_hidden()
        mismatch.locator('summary').click()
        expect(link).to_have_attribute('href', '/config/automation/edit/fixture_press_filter')
        expect(mismatch).to_contain_text('event.fixture_press')
        expect(mismatch).to_contain_text('State conditions use Single press, Double press, Long press.')
        expect(mismatch).to_contain_text('The event source advertises single_press, multi_press, long_press_start.')
        expect(mismatch).to_contain_text('how many events it produces')
        mismatch.screenshot(path=str(fixture.screenshot_dir() / 'buttons-press-type-mismatch.png'))

        control['eventTypeIssues'][0]['lastTypeConflicts'] = True
        self.page.reload(wait_until='networkidle')
        conflict = self.page.locator('details').filter(has_text='Review conflicting press type evidence')
        explanation = conflict.get_by_text('Home Assistant’s last recorded event type differs from this list.', exact=False)
        expect(explanation).to_be_hidden()
        conflict.locator('summary').click()
        expect(explanation).to_be_visible()
        expect(conflict).to_contain_text('Verify a fresh press before changing a filter.')
        conflict.screenshot(path=str(fixture.screenshot_dir() / 'buttons-press-type-conflict.png'))
        self.assertEqual(self.queue_calls, [])
        self.assertEqual(self.ai_calls, [])

    def test_buttons_direct_assignment_requires_exact_confirmation(self):
        self.page.route('**/api/settings/general', lambda route: route.fulfill(json={'ok': True, 'general': {'reviewChangesBeforeApplying': False}, 'revision': 'direct-revision'}))
        calls = []
        preview = {'ok': True, 'previewVersion': 'button-preview', 'requiresNoBackupConfirmation': False, 'changes': [{'id': 1, 'kind': 'automation', 'op': 'create', 'targetId': 'taxis_buttons_fixture', 'scope': None, 'before': {}, 'after': {'action': 'light.toggle'}, 'createdAt': ''}]}
        self.page.route('**/api/buttons/preview-assignment', lambda route: route.fulfill(json=preview))
        def direct(route):
            calls.append(route.request.post_data_json)
            route.fulfill(json={'ok': True, 'backup': {'made': False}, 'results': [{'changeId': 1, 'ok': True, 'status': 'verified', 'message': 'Applied'}]})
        self.page.route('**/api/buttons/assign', direct)
        self.open_control()
        form = self.editor(self.row())
        form.get_by_role('button', name='Apply assignment').click()
        dialog = self.page.get_by_role('dialog', name='Review before applying')
        self.assertIn('taxis_buttons_fixture', dialog.inner_text())
        self.assertEqual(calls, [])
        self.assertEqual(dialog.get_by_role('checkbox').count(), 0)
        dialog.get_by_role('button', name='Confirm and apply').click()
        self.page.get_by_role('status').filter(has_text='Button mapping applied to Home Assistant').wait_for()
        self.assertNotIn('allowWithoutBackup', calls[0])
        self.assertEqual(calls[0]['previewVersion'], 'button-preview')
        self.assertEqual(calls[0]['settingsRevision'], 'direct-revision')
        self.assertEqual(self.posts + self.puts, [])

    def test_buttons_direct_assignment_partial_failure_stays_visible(self):
        self.page.route('**/api/settings/general', lambda route: route.fulfill(json={'ok': True, 'general': {'reviewChangesBeforeApplying': False}, 'revision': 'direct-revision'}))
        self.page.route('**/api/buttons/preview-assignment', lambda route: route.fulfill(json={'ok': True, 'previewVersion': 'button-preview', 'requiresNoBackupConfirmation': False, 'changes': []}))
        calls = []
        def direct(route):
            calls.append(route.request.post_data_json)
            route.fulfill(json={'ok': True, 'backup': {'made': False, 'reason': 'Taxis did not make a backup.'}, 'results': [{'changeId': 1, 'ok': True, 'status': 'partial', 'message': 'Assignment applied with a problem.', 'details': ['Manual repair required.']}]})
        self.page.route('**/api/buttons/assign', direct)
        self.open_control()
        form = self.editor(self.row())
        form.get_by_role('button', name='Apply assignment').click()
        self.page.get_by_role('dialog', name='Review before applying').get_by_role('button', name='Confirm and apply').click()
        self.page.get_by_role('alert').filter(has_text='Manual repair required.').wait_for()
        self.assertTrue(form.is_visible())
        self.assertEqual(calls[0]['settingsRevision'], 'direct-revision')
        self.assertEqual(self.posts + self.puts, [])

    def test_buttons_across_integrations_and_combined_presses_are_visible_without_writes(self):
        self.open_control()
        expect(self.branch('Both')).to_be_visible()
        for label in ['Short press', 'Double press', 'Long press']:
            self.assertTrue(self.row(gesture=label).is_visible())
        sidebar = self.page.get_by_role('complementary', name='Button controls')
        for label in ['Six-button remote', 'Matter bedside button', 'Bedroom wall control']:
            self.assertTrue(sidebar.get_by_role('button', name=re.compile('^' + label)).is_visible())
        self.assertEqual(self.queue_calls + self.ai_calls + self.posts + self.puts, [])

    def test_buttons_homekit_remote_uses_two_physical_buttons_and_a_persistent_transposed_table(self):
        remote_id = "demo_bedroom_david_remote"
        name = "Bedroom David remote"
        gestures = [
            {"key": f"{button}-{suffix}", "button": f"Button {button}", "gesture": press,
             "source": "homekit_controller device trigger",
             "trigger": {"trigger": "device", "domain": "homekit_controller", "device_id": remote_id,
                         "type": f"button{button}", "subtype": suffix}}
            for button in (1, 2)
            for suffix, press in (("single_press", "Single press"), ("double_press", "Double press"), ("long_press", "Long press"))
        ]
        self.inv["controls"].append({"id": f"device:{remote_id}", "deviceId": remote_id, "name": name,
            "areaId": None, "manufacturer": "Fixture", "model": "Remote", "integrations": ["homekit_controller"],
            "gestures": gestures, "notes": [], "existing": {}})
        self.open_control(remote_id)
        layout = self.page.get_by_role("group", name="Button layout", exact=True)
        expect(layout.get_by_text("2 buttons · 6 gestures", exact=True)).to_be_visible()
        expect(layout.get_by_role("button", name="Tree", exact=True)).to_have_attribute("aria-pressed", "true")
        expect(self.tree(name).locator(":scope > li > details > summary")).to_have_text(["Button 1", "Button 2"])
        for button in ("Button 1", "Button 2"):
            expect(self.branch(button, name)).to_have_attribute("open", "")
            for press in ("Single press", "Double press", "Long press"):
                details = self.press(button, press, name)
                expect(details).not_to_have_attribute("open", "")
                summary = details.locator(":scope > summary")
                expect(summary).to_be_visible()
                expect(summary).to_contain_text(press)
                expect(summary).to_contain_text("No readable handler matched")
                expect(details.get_by_text("homekit_controller device trigger", exact=True)).not_to_be_visible()
                expect(details.get_by_role("button", name=re.compile("Assign action"))).to_have_count(0)
        first = self.press("Button 1", "Single press", name)
        neighbor = self.press("Button 1", "Double press", name)
        self.show_press(first)
        expect(first.get_by_text("homekit_controller device trigger", exact=True)).to_be_visible()
        expect(neighbor).not_to_have_attribute("open", "")
        self.show_press(neighbor)
        first.locator(":scope > summary").click()
        expect(first).not_to_have_attribute("open", "")
        expect(neighbor).to_have_attribute("open", "")
        self.branch("Button 1", name).locator(":scope > summary").click()
        expect(first.locator(":scope > summary")).not_to_be_visible()
        expect(self.press("Button 2", "Single press", name).locator(":scope > summary")).to_be_visible()
        layout.get_by_role("button", name="Table", exact=True).click()
        table = self.table(name)
        expect(table.get_by_role("columnheader")).to_have_text(["Press type", "Button 1", "Button 2"])
        expect(table.get_by_role("rowheader")).to_have_text(["Single press", "Double press", "Long press"])
        expect(table.locator("td > details:not([open]) > summary")).to_have_text(["No readable handler matched"] * 6)
        self.page.reload(wait_until="networkidle")
        expect(layout.get_by_role("button", name="Table", exact=True)).to_have_attribute("aria-pressed", "true")
        expect(table).to_be_visible()
        self.page.set_viewport_size({"width": 390, "height": 844})
        scroll = self.page.get_by_role("region", name="Scrollable button table", exact=True)
        self.assertTrue(scroll.evaluate("el => el.scrollWidth > el.clientWidth"))
        self.assertFalse(self.page.evaluate("document.documentElement.scrollWidth > innerWidth"))
        double = table.get_by_role("row", name=re.compile("^Double press"))
        target = double.get_by_role("cell").nth(1).locator("details[aria-label='Button 2 · Double press']")
        neighbor = double.get_by_role("cell").nth(0).locator("details[aria-label='Button 1 · Double press']")
        self.show_press(target)
        expect(neighbor).not_to_have_attribute("open", "")
        self.show_press(neighbor)
        target.locator(":scope > summary").click()
        expect(target).not_to_have_attribute("open", "")
        expect(neighbor).to_have_attribute("open", "")
        self.show_press(target)
        self.save(self.editor(target))
        self.assertEqual(self.queue_calls[-1]["gestureKey"], "2-double_press")
        layout.get_by_role("button", name="Tree", exact=True).click()
        expect(self.press("Button 2", "Double press", name).locator(":scope > summary")).to_contain_text("Queued · Toggle")
        expect(self.row("Button 2", "Double press", "homekit_controller device trigger", name)).to_contain_text("In changes")
        self.assertFalse(self.page.evaluate("document.documentElement.scrollWidth > innerWidth"))
        self.assertEqual(self.posts + self.puts + self.applies, [])

    def test_paired_button_sources_keep_one_press_summary_and_their_own_ids(self):
        name, hk, lan = "Piano switch", "demo_homekit_piano", "demo_lanlink_piano"
        alias = f"device:{lan}"
        gestures = []
        for channel in range(1, 5):
            event_id = f"event.fixture_piano_{channel}"
            presses = ("single",) if channel <= 2 else ("single", "double", "long")
            for press in presses:
                press_type = f"{press}_press"
                gestures.extend((
                    {"key": f"native-{channel}-{press}", "button": f"Button {channel}", "gesture": f"{press.title()} press",
                     "physicalButton": channel, "source": "homekit_controller device trigger", "sourceIntegration": "homekit_controller",
                     "trigger": {"platform": "device", "device_id": hk, "type": f"button{channel}", "subtype": press_type}},
                    {"key": f"event-{channel}-{press}", "button": f"Renamed piano input {channel}", "gesture": f"{press.title()} press",
                     "source": "HA event types", "sourceIntegration": "homekit_controller", "eventEntity": event_id, "eventType": press_type,
                     "trigger": {"platform": "state", "entity_id": event_id}},
                ))
        for domain in ("sensor", "event"):
            for channel in (1, 2):
                eid = f"{domain}.fixture_aqara_{channel}"
                for press in ("single", "double"):
                    press_type = f"{press}_press"
                    gesture = {"key": f"lan-{domain}-{channel}-{press}", "button": f"Aqara {domain} {channel}", "sourceControlId": alias,
                               "gesture": f"{press.title()} press", "source": "HA event types" if domain == "event" else "HA enum sensor",
                               "trigger": {"platform": "state", "entity_id": eid}}
                    if domain == "event":
                        gesture.update(eventEntity=eid, eventType=press_type)
                    else:
                        gesture["enumSensor"] = eid
                        gesture["trigger"]["to"] = press_type
                    gestures.append(gesture)
        self.add_entity("light.kitchen_all", "light")
        router = {"id": "piano_router", "entityId": "automation.piano_router", "name": "Piano router", "enabled": True,
                  "match": "exact", "services": ["light.turn_off"], "targets": ["light.kitchen_all", "light.living_all"], "managed": False}
        lan_action = {**router, "id": "lan_action", "entityId": "automation.lan_action", "name": "LAN only action",
                      "services": ["light.turn_on"], "targets": ["light.living_all"]}
        self.inv["controls"].append({
            "id": f"device:{hk}", "deviceId": hk, "name": name, "areaId": None,
            "manufacturer": "Aqara", "model": "Piano", "integrations": ["homekit_controller", "aqara_lanlink"],
            "companionControl": {"id": alias, "name": "Aqara registry alias", "areaId": None, "integration": "aqara_lanlink"},
            "gestures": gestures, "notes": [],
            "existing": {"event-4-double": [router], "lan-event-2-double": [lan_action]},
        })
        self.reference_rows[alias] = [{
            "id": "24d5e061-6d13-4353-bfc6-8d909bf5864f", "revision": 1,
            "button": "Lanlink channel", "press": "Single press", "action": {"kind": "custom", "description": "Original note"},
        }]
        self.page.goto(fixture.BASE + '/#automations/buttons/device%3A' + lan, wait_until='networkidle')
        expect(self.page.get_by_role("heading", name=name, exact=True)).to_be_visible()
        sidebar = self.page.get_by_role("complementary", name="Button controls")
        search = sidebar.get_by_role("textbox", name="Find button control")
        for value in ("Aqara registry alias", "Renamed piano input 4"):
            search.fill(value)
            expect(sidebar.get_by_role("button", name=re.compile(r"^Piano switch"))).to_have_count(1)
        expect(self.tree(name).locator(":scope > li")).to_have_count(4)
        section = self.page.get_by_role("region", name="Button gestures")
        expect(section.get_by_text("4 buttons · 8 gestures", exact=True)).to_be_visible()
        group = self.press("Button 4", "Double press", name)
        expect(group).to_have_count(1)
        expect(group.locator(":scope > summary")).to_contain_text("No readable handler matched")
        homekit = section.get_by_role("list", name="Unverified HomeKit event input tree")
        event_mappings = section.get_by_role("list", name="Unverified HomeKit event mappings")
        expect(homekit).not_to_be_visible()
        expect(event_mappings).to_contain_text("Renamed piano input 4 · Double press · Trigger match · Off")
        expect(event_mappings).to_contain_text("light.kitchen_all, light.living_all")
        section.locator("summary").filter(has_text="Unverified HomeKit event sources · 8 presses").click()
        expect(homekit.locator(":scope > li")).to_have_count(4)
        event = homekit.locator("details[aria-label='Renamed piano input 4 · Double press']")
        self.show_press(event)
        expect(event.get_by_text("event.fixture_piano_4", exact=True)).to_be_visible()
        expect(event.get_by_role("button", name=re.compile("^Assign action to "))).to_have_count(1)
        self.show_press(group)
        expect(group.get_by_role("button", name=re.compile("^Assign action to "))).to_have_count(1)
        supplemental = section.get_by_role("list", name="Additional Aqara LAN input tree")
        expect(supplemental).not_to_be_visible()
        expect(section.get_by_role("list", name="Additional Aqara LAN mappings")).to_contain_text("Aqara event 2 · Double press · Trigger match · On")
        section.locator("summary").filter(has_text="Additional Aqara LAN sources · 8 presses").click()
        expect(supplemental.locator(":scope > li")).to_have_count(4)
        sensor = supplemental.locator("details[aria-label='Aqara sensor 1 · Single press']")
        self.show_press(sensor)
        self.save(self.editor(sensor.get_by_role("group", name="Single press · HA enum sensor", exact=True)))
        self.assertEqual(self.queue_calls[-1]["controlId"], alias)
        self.assertEqual(self.queue_calls[-1]["gestureKey"], "lan-sensor-1-single")
        expect(self.page.get_by_text("Original note", exact=True)).to_be_visible()
        self.page.get_by_role("button", name="Edit Lanlink channel note").click()
        note_form = self.page.get_by_role("form", name="Edit button note")
        note_form.get_by_label("Button name or number").fill("Updated Lanlink channel")
        note_form.get_by_role("button", name="Save button note").click()
        expect(note_form).to_have_count(0)
        self.assertEqual(self.reference_calls[-1][1], alias)
        self.page.get_by_role("button", name="Table", exact=True).click()
        expect(self.table(name).get_by_role("columnheader")).to_have_text(["Press type", "Button 1", "Button 2", "Button 3", "Button 4"])
        details = self.table(name).locator("details[aria-label='Button 4 · Double press']")
        expect(details).to_have_count(1)
        expect(details.locator(":scope > summary")).to_contain_text("No readable handler matched")
        expect(event_mappings).to_contain_text("Renamed piano input 4 · Double press · Trigger match · Off")
        expect(section.get_by_role("list", name="Additional Aqara LAN mappings")).to_contain_text("Queued · Toggle")
        self.assertEqual(self.posts + self.puts + self.applies, [])

    def test_maintenance_control_is_available_only_when_opted_in(self):
        device = "demo_maintenance"
        self.inv["controls"].append({
            "id": f"device:{device}", "deviceId": device, "name": "Button maintenance", "areaId": None,
            "manufacturer": "Fixture", "model": "Button hub", "integrations": ["backup"],
            "gestures": [], "notes": [], "existing": {}, "maintenanceOnly": True,
        })
        self.open_control()
        sidebar = self.page.get_by_role("complementary", name="Button controls")
        button = sidebar.get_by_role("button", name=re.compile("^Button maintenance"))
        expect(button).to_have_count(0)
        sidebar.get_by_role("checkbox", name="Show devices without button metadata").check()
        expect(button).to_be_visible()
        button.click()
        expect(self.page.get_by_text("Home Assistant exposes maintenance or system inputs here.")).to_be_visible()
        expect(self.page.get_by_role("button", name="Add button note")).to_be_enabled()

    def test_buttons_distinct_sources_share_one_button_press_without_merging_assignments(self):
        control = next(c for c in self.inv["controls"] if c["id"] == "device:demo_wall_buttons")
        original = next(g for g in control["gestures"] if g["button"] == "Right" and g["gesture"] == "Short press")
        extra = {**original, "key": "fixture-other-source", "source": "HA event types", "eventEntity": "event.fixture_right",
                 "eventType": "short_press", "trigger": {"trigger": "state", "entity_id": "event.fixture_right"}}
        same_source = {**original, "key": "fixture-same-source",
                       "trigger": {**original["trigger"], "subtype": "right_short_alternative"}}
        control["gestures"].extend((extra, same_source))
        self.open_control()
        press = self.press()
        expect(press).to_have_count(1)
        self.show_press(press)
        native_keys = sorted((original["key"], same_source["key"]))
        original_name = f"Short press · aqara device trigger · Source {native_keys.index(original['key']) + 1}"
        alternate_name = f"Short press · aqara device trigger · Source {native_keys.index(same_source['key']) + 1}"
        native = press.get_by_role("group", name=original_name, exact=True)
        alternate = press.get_by_role("group", name=alternate_name, exact=True)
        expect(alternate).to_contain_text("right_short_alternative")
        expect(native.get_by_role("button", name=re.compile("Assign action to .*Source " + str(native_keys.index(original["key"]) + 1)))).to_be_visible()
        expect(alternate.get_by_role("button", name=re.compile("Assign action to .*Source " + str(native_keys.index(same_source["key"]) + 1)))).to_be_visible()
        source = self.row(source="HA event types")
        expect(source).to_contain_text("event.fixture_right")
        self.save(self.editor(source, service="light.turn_on"))
        expect(native).not_to_contain_text("In changes")
        self.page.get_by_role("group", name="Button layout").get_by_role("button", name="Table", exact=True).click()
        table = self.table()
        column_index = table.get_by_role("columnheader").all_inner_texts().index("Right") - 1
        row = table.get_by_role("row", name=re.compile("^Short press"))
        right_cell = row.get_by_role("cell").nth(column_index)
        self.show_press(right_cell.locator("details[aria-label='Right · Short press']"))
        expect(right_cell.get_by_role("group", name="Short press · HA event types", exact=True)).to_contain_text("In changes")
        self.save(self.editor(right_cell.get_by_role("group", name=original_name, exact=True), service="light.turn_off"))
        self.assertEqual([request["gestureKey"] for request in self.queue_calls], [extra["key"], original["key"]])
        self.assertEqual(len(self.queued[0]["after"]["button_map"]["bindings"]), 2)
        expect(table.get_by_role("rowheader", name="Short press", exact=True)).to_have_count(1)
        self.assertEqual(self.posts + self.puts + self.applies, [])

    def test_buttons_blocked_mapping_details_stay_with_the_press_and_preserve_legacy_warnings(self):
        control = next(c for c in self.inv['controls'] if c['id'] == 'device:demo_wall_buttons')
        gesture = next(g for g in control['gestures'] if g['button'] == 'Right' and g['gesture'] == 'Short press')
        binding = {'key': 'mapped', 'controlId': control['id'], 'gestureKey': gesture['key'], 'button': gesture['button'],
                   'gesture': gesture['gesture'], 'trigger': gesture['trigger'], 'enabled': True,
                   'action': {'service': 'light.toggle', 'entityId': 'light.living_all', 'data': {}}}
        legacy = {**binding, 'key': 'legacy', 'gestureKey': 'no-longer-exposed', 'gesture': 'Previous press'}
        self.inv['managed'].append({'id': 'taxis_fixture', 'entityId': 'automation.taxis_fixture', 'alias': 'Fixture',
            'enabled': True, 'fingerprint': 'fixture',
            'map': {'version': 1, 'output': 'light.living_all', 'expected': None, 'allowExisting': False, 'bindings': [binding, legacy]},
            'blocked': [{'key': 'mapped', 'reason': 'Unsupported mapped action.'}, {'key': 'legacy', 'reason': 'Unsupported legacy action.'}]})
        self.open_control()
        press = self.press()
        expect(press.locator(':scope > summary')).to_contain_text('Blocked by Taxis · Toggle')
        expect(self.page.get_by_text('Unsupported legacy action.')).to_be_visible()
        expect(self.page.get_by_text('Unsupported mapped action.')).not_to_be_visible()
        self.show_press(press)
        expect(press.get_by_text('Unsupported mapped action.')).to_be_visible()
        expect(press.get_by_role('link', name='Open it in HA')).to_have_attribute('href', '/config/automation/edit/taxis_fixture')
        self.page.get_by_role('button', name='Table', exact=True).click()
        expect(self.table().locator('details[aria-label="Right · Short press"] > summary')).to_contain_text('Blocked by Taxis · Toggle')
        expect(self.page.get_by_text('Unsupported mapped action.')).not_to_be_visible()
        expect(self.page.get_by_text('Unsupported legacy action.')).to_be_visible()
        self.assertEqual(self.queue_calls + self.posts + self.puts + self.applies, [])

    def test_buttons_three_inputs_share_one_group_map_with_on_off_toggle(self):
        self.open_control()
        for gesture, service in [('Short press', 'light.turn_on'), ('Double press', 'light.turn_off'), ('Long press', 'light.toggle')]:
            self.save(self.editor(self.row(gesture=gesture), service=service))
        self.assertEqual(len(self.queued), 1)
        mappings = self.queued[0]['after']['button_map']['bindings']
        self.assertEqual({b['action']['service'] for b in mappings}, {'light.turn_on', 'light.turn_off', 'light.toggle'})
        self.assertEqual(len(mappings), 3)
        self.assertEqual(self.posts + self.puts, [])

    def test_buttons_reverse_view_shows_all_controls_for_one_output(self):
        self.open_control()
        self.save(self.editor(self.row()))
        self.page.get_by_role('complementary', name='Button controls').get_by_role('button', name=re.compile('^Six-button remote')).click()
        self.save(self.editor(self.row(button='2', source='mqtt device trigger', control='Six-button remote')))
        self.page.get_by_role('button', name='By output', exact=True).click()
        self.page.get_by_role('complementary', name='Button controls').get_by_role('button', name=re.compile('light.living_all')).click()
        table = self.page.get_by_role('table', name='Buttons controlling output')
        self.assertIn('Bedroom wall control', table.inner_text())
        self.assertIn('Six-button remote', table.inner_text())
        self.assertEqual(len(self.queued), 1)

    def test_buttons_existing_handler_is_shown_and_a_new_handler_is_blocked(self):
        self.open_control()
        row = self.row(button='Left')
        self.assertIn('Existing wall button toggle', row.inner_text())
        form = self.editor(row)
        form.get_by_role('button', name='Add to changes', exact=True).click()
        form.get_by_role('alert').wait_for()
        self.assertEqual(self.queued, [])
        self.assertEqual(form.get_by_label('Button action target').input_value(), 'light.living_all')

    def test_buttons_edit_replaces_the_assignment_and_can_disable_it(self):
        self.open_control()
        row = self.row()
        self.save(self.editor(row))
        row.get_by_role('button', name=re.compile(r'^Edit assignment of ')).click()
        form = self.page.get_by_role('form', name=re.compile(r'^Assign '))
        form.get_by_label('Button action service').select_option('light.turn_off')
        form.get_by_role('checkbox', name='Enable this assignment after Apply').uncheck()
        self.save(form)
        self.assertEqual(len(self.queued[0]['after']['button_map']['bindings']), 1)
        self.assertFalse(self.queued[0]['after']['button_map']['bindings'][0]['enabled'])

    def test_buttons_support_scripts_and_service_actions_with_json_data(self):
        self.open_control()
        form = self.editor(self.row(), target='script.goodnight', service='script.turn_on')
        form.locator('summary').click()
        form.get_by_label('Button action data').fill('{"variables":{"room":"bedroom"}}')
        self.save(form)
        self.assertEqual(self.queue_calls[0]['action']['data'], {'variables': {'room': 'bedroom'}})
        form = self.editor(self.row(gesture='Double press'), target='', service='persistent_notification.create')
        self.assertNotIn('light.turn_on', form.get_by_label('Button action service').inner_text())
        self.save(form)
        self.assertEqual(len(self.queued), 2)

    def test_buttons_invalid_data_never_queues_or_executes_anything(self):
        self.open_control()
        form = self.editor(self.row())
        form.locator('summary').click()
        form.get_by_label('Button action data').fill('{"entity_id":"all"}')
        form.get_by_role('button', name='Add to changes').click()
        form.get_by_role('alert').wait_for()
        self.assertEqual(self.queue_calls + self.posts + self.puts, [])

    def test_buttons_unsaved_assignment_survives_cancelled_navigation_and_view_switch(self):
        self.open_control()
        form = self.editor(self.row())
        self.page.once('dialog', lambda d: d.dismiss())
        self.page.get_by_role('button', name='By output', exact=True).click()
        self.assertTrue(form.is_visible())
        self.page.once('dialog', lambda d: d.dismiss())
        nav = self.page.get_by_role('navigation', name='Pages')
        nav.get_by_role('button', name='Tools', exact=True).click()
        nav.get_by_role('button', name='Areas', exact=True).click()
        self.assertTrue(form.is_visible())

    def test_buttons_missing_metadata_is_explicit_and_does_not_invent_clicks(self):
        self.open_control('unknown')
        self.assertIn('HA did not expose button gestures', self.page.get_by_role('main').inner_text())
        self.assertEqual(self.page.get_by_role('button', name=re.compile(r'^Assign action')).count(), 0)

    def test_buttons_ai_is_manual_and_has_a_reviewable_payload(self):
        self.open_control()
        self.page.get_by_text('Analyze with AI', exact=True).click()
        self.assertEqual(self.ai_calls, [])
        expect(self.page.get_by_label('AI request evidence')).to_have_text(self.ai_preview['content'])
        self.assertEqual(self.ai_calls, [])
        self.page.get_by_role('button', name='Send this review to Medium AI', exact=True).click()
        expect(self.page.get_by_role('region', name='AI analysis')).to_contain_text('Review the existing trigger before adding a second handler.')
        self.assertEqual(self.ai_calls, [{'fingerprint': 'b' * 64}])
        self.assertEqual(self.queued, [])

    def test_buttons_press_evidence_survives_an_unavailable_ai_provider(self):
        control = next(c for c in self.inv['controls'] if c['id'] == 'device:demo_wall_buttons')
        gesture = next(g for g in control['gestures'] if g['button'] == 'Left' and g['gesture'] == 'Short press')
        control['existing'][gesture['key']] = []
        target = {'id': 'light.living_all', 'name': 'Living room lights'}
        handler = {'id': 'fixture_lights', 'name': 'Bedtime lights', 'enabled': True, 'match': 'exact', 'managed': False,
                   'conditions': ['After sunset'], 'notes': [], 'actions': [{'service': 'light.turn_on', 'targets': [target],
                        'conditions': ['Guest mode is off'], 'branches': ['Choose option 1'], 'via': ['via script.bedtime'], 'uncertain': False}]}
        possible = {**handler, 'id': 'fixture_other', 'name': 'Hall keypad behavior', 'match': 'possible', 'enabled': None, 'actions': []}
        self.ai_preview['analysis'] = {'control': {'name': control['name'], 'integrations': control['integrations']}, 'notes': [],
            'coverage': {'automations': 3, 'readable': 2, 'unreadable': 1}, 'related': [],
            'gestures': [{'key': gesture['key'], 'button': gesture['button'], 'gesture': gesture['gesture'], 'source': gesture['source'],
                          'handlers': [handler, possible], 'overlaps': [{'target': target, 'handlers': [handler['id'], possible['id']],
                                                                       'kind': 'opposing', 'conditional': True}]}]}
        self.inv['coverage'] = self.ai_preview['analysis']['coverage']
        self.ai_results = [(502, {'ok': False, 'error': 'AI is disabled.'})]
        self.open_control()
        press = self.press(button='Left')
        summary = press.locator(':scope > summary')
        expect(summary).to_contain_text('Conditional action · On · Living room lights · 1 possible match · 1 overlap to review')
        expect(press.get_by_text('After sunset', exact=True)).not_to_be_visible()
        expect(press.get_by_role('link', name='Bedtime lights')).to_have_count(0)
        row = self.row(button='Left')
        expect(row.get_by_role('link', name='Bedtime lights')).to_have_attribute('href', '/config/automation/edit/fixture_lights')
        expect(row).to_contain_text('Trigger match')
        expect(row).to_contain_text('After sunset')
        expect(row).to_contain_text('Living room lights')
        expect(row).to_contain_text('Guest mode is off')
        expect(row).to_contain_text('via script.bedtime')
        expect(row).to_contain_text('Possible match')
        expect(row).to_contain_text('Possible opposing actions on Living room lights')
        expect(self.page.get_by_text(re.compile('2 of 3 automation configs readable'))).to_be_visible()
        expect(self.row()).to_contain_text('No readable handler matched')
        self.assertEqual(self.ai_calls, [])
        self.page.get_by_text('Analyze with AI', exact=True).click()
        self.page.get_by_role('button', name='Send this review to Medium AI').click()
        expect(self.page.get_by_role('alert').filter(has_text='AI is disabled.')).to_be_visible()
        expect(row).to_contain_text('After sunset')
        self.assertEqual(len(self.ai_calls), 1)
        self.assertEqual(self.queue_calls + self.posts + self.puts, [])

    def test_buttons_stale_ai_preview_requires_fresh_consent(self):
        self.ai_results = [(409, {'ok': False, 'code': 'stale', 'error': 'The mapping evidence changed.'})]
        self.open_control()
        self.page.get_by_text('Analyze with AI', exact=True).click()
        send = self.page.get_by_role('button', name='Send this review to Medium AI')
        send.click()
        expect(self.page.get_by_role('alert').filter(has_text='The mapping evidence changed.')).to_be_visible()
        expect(send).to_have_count(0)
        self.ai_preview = {'content': '{"control":"Refreshed fixture"}', 'fingerprint': 'c' * 64, 'count': 1}
        self.page.get_by_role('button', name='Refresh preview').click()
        expect(self.page.get_by_label('AI request evidence')).to_have_text(self.ai_preview['content'])
        self.assertEqual(self.ai_calls, [{'fingerprint': 'b' * 64}])
        send.click()
        expect(self.page.get_by_role('region', name='AI analysis')).to_be_visible()
        self.assertEqual(self.ai_calls, [{'fingerprint': 'b' * 64}, {'fingerprint': 'c' * 64}])

    def test_buttons_late_ai_answer_cannot_cross_selected_controls(self):
        pending = []
        self.page.route('**/api/buttons/*/ai-review', lambda route: pending.append(route))
        self.open_control()
        self.page.get_by_text('Analyze with AI', exact=True).click()
        with self.page.expect_request('**/api/buttons/*/ai-review'):
            self.page.get_by_role('button', name='Send this review to Medium AI').click()
        self.page.get_by_role('button', name=re.compile('^Six-button remote')).click()
        expect(self.page.get_by_role('heading', name='Six-button remote', exact=True)).to_be_visible()
        pending.pop().fulfill(json={'ok': True, 'model': 'fixture', 'text': 'Answer for the previous control'})
        self.page.get_by_text('Analyze with AI', exact=True).click()
        expect(self.page.get_by_text('Answer for the previous control')).to_have_count(0)
        expect(self.page.get_by_role('button', name='Send this review to Medium AI')).to_be_enabled()

    def test_buttons_changes_review_explains_the_grouped_map(self):
        self.open_control()
        self.save(self.editor(self.row()))
        self.page.get_by_role('button', name='Review changes', exact=True).click()
        self.page.get_by_role('heading', name='Changes', exact=True).wait_for()
        self.assertIn('button automation', self.page.get_by_role('main').inner_text())
        self.assertIn('Short press', self.page.get_by_role('main').inner_text())
        self.assertIn('light.toggle', self.page.get_by_role('main').inner_text())
        self.assertNotIn('recipe for undefined', self.page.get_by_role('main').inner_text())

    def test_buttons_reference_notes_for_a_control_with_no_detected_gestures(self):
        jev_calls = []
        self.page.route("**/api/jev/checks/*", lambda route: (
            jev_calls.append(route.request.post_data_json), route.fulfill(json={"ok": False, "error": "Unexpected Jev call"}),
        ))
        self.add_entity("button.kitchen_strip_identify", "button", "identify", name="Kitchen Strip Identify")
        self.add_entity("button.kitchen_strip_blink", "button", name="Kitchen Strip Blink")
        self.add_entity("button.desk_press", "button", name="Desk press")
        self.inv["identifyButtons"] = ["button.kitchen_strip_blink"]
        if "button.press" not in self.inv["services"]:
            self.inv["services"].append("button.press")
        self.open_control("unknown")
        notes = self.page.get_by_role("region", name="Button reference notes", exact=True)
        expect(notes).to_contain_text("Saved in Taxis for reference")
        expect(self.page.get_by_text("HA did not expose button gestures", exact=False)).to_be_visible()
        notes.get_by_role("button", name="Add button note", exact=True).click()
        form = notes.get_by_role("form", name="New button note", exact=True)
        expect(form.locator("datalist option")).to_have_count(5)
        expect(form.get_by_label("Function type")).to_have_value("service")
        form.get_by_label("Button name or number").fill("Button 2")
        form.get_by_label("Press type").fill("Triple tap")
        form.get_by_label("Function type").select_option("custom")
        form.get_by_label("Function description").fill("Closes the blinds over the keypad’s hub.")
        self.page.once("dialog", lambda dialog: dialog.dismiss())
        self.page.get_by_role("complementary", name="Button controls").get_by_role("button", name=re.compile("^Bedroom wall control")).click()
        expect(form.get_by_label("Function description")).to_have_value("Closes the blinds over the keypad’s hub.")
        form.get_by_role("button", name="Save button note", exact=True).click()
        expect(notes.get_by_role("list", name="Saved button notes")).to_contain_text("Button 2 · Triple tap")
        self.page.reload(wait_until="networkidle")
        expect(notes.get_by_text("Closes the blinds over the keypad’s hub.", exact=True)).to_be_visible()
        notes.get_by_role("button", name="Edit Button 2 note", exact=True).click()
        form = notes.get_by_role("form", name="Edit button note", exact=True)
        form.get_by_label("Function type").select_option("service")
        form.get_by_label("Press type").fill("Long press")
        form.get_by_label("Home Assistant service", exact=True).select_option("button.press")
        target = form.get_by_label("Entity target (optional)", exact=True)
        expect(target.locator("option[value='button.desk_press']")).to_have_count(1)
        expect(target.locator("option[value^='button.kitchen_strip']")).to_have_count(0)
        form.get_by_label("Home Assistant service", exact=True).select_option("light.toggle")
        target.select_option("light.living_all")
        form.get_by_role("button", name="Save button note", exact=True).click()
        expect(notes.get_by_role("list", name="Saved button notes")).to_contain_text("light.toggle")
        notes.get_by_role("button", name="Remove Button 2 note", exact=True).click()
        notes.get_by_role("group", name="Confirm", exact=True).get_by_role("button", name="Remove", exact=True).click()
        expect(notes.get_by_role("list", name="Saved button notes")).to_have_count(0)
        self.assertEqual([call[0] for call in self.reference_calls], ["POST", "PUT", "DELETE"])
        self.assertEqual(self.reference_calls[0][3], {
            "button": "Button 2", "press": "Triple tap", "action": {"kind": "custom", "description": "Closes the blinds over the keypad’s hub."},
        })
        self.assertEqual(self.reference_calls[1][3]["action"]["target"]["id"], "light.living_all")
        self.assertEqual(self.reference_calls[1][3]["revision"], 1)
        self.assertEqual(self.reference_calls[2][3], {"revision": 2})
        self.assertEqual(jev_calls + self.queue_calls + self.ai_calls + self.posts + self.applies, [])

    def test_buttons_reference_late_load_and_save_stay_with_the_original_control(self):
        held = []
        next_method = ["GET"]
        def delay(route):
            path = unquote(urlsplit(route.request.url).path)
            if path.endswith("/device:unknown/references") and next_method and route.request.method == next_method[0]:
                next_method.pop()
                held.append(route)
            else:
                route.fallback()
        self.page.route("**/api/buttons/*/references", delay)
        self.page.goto(fixture.BASE + "/#automations/buttons/device%3Aunknown", wait_until="domcontentloaded")
        controls = self.page.get_by_role("complementary", name="Button controls")
        expect(self.page.get_by_role("region", name="Button reference notes", exact=True)).to_be_visible()
        expect(self.page.get_by_role("heading", name="Unexposed keypad", exact=True)).to_be_visible()
        expect(self.page.get_by_text("Reading button notes…", exact=True)).to_be_visible()
        controls.get_by_role("button", name=re.compile("^Bedroom wall control")).click()
        expect(self.page.get_by_role("heading", name="Bedroom wall control", exact=True)).to_be_visible()
        late = {"id": "24d5e061-6d13-4353-bfc6-8d909bf5864f", "revision": 1, "button": "Previous control", "press": "Single press",
                "action": {"kind": "custom", "description": "Previous control description"}}
        held.pop().fulfill(json={"ok": True, "references": [late]})
        expect(self.page.get_by_text("Previous control description", exact=True)).to_have_count(0)
        controls.get_by_role("button", name=re.compile("^Unexposed keypad")).click()
        expect(self.page.get_by_role("heading", name="Unexposed keypad", exact=True)).to_be_visible()
        notes = self.page.get_by_role("region", name="Button reference notes", exact=True)
        notes.get_by_role("button", name="Add button note", exact=True).click()
        form = notes.get_by_role("form", name="New button note", exact=True)
        form.get_by_label("Button name or number").fill("Original keypad")
        form.get_by_label("Press type").fill("Single press")
        form.get_by_label("Function type").select_option("custom")
        form.get_by_label("Function description").fill("Do not show in the new control")
        next_method.append("POST")
        with self.page.expect_request(lambda request: request.url.endswith("/references") and request.method == "POST"):
            form.get_by_role("button", name="Save button note", exact=True).click()
        self.page.once("dialog", lambda dialog: dialog.accept())
        controls.get_by_role("button", name=re.compile("^Bedroom wall control")).click()
        expect(self.page.get_by_role("heading", name="Bedroom wall control", exact=True)).to_be_visible()
        held.pop().fulfill(json={"ok": True, "references": [late]})
        expect(self.page.get_by_text("Previous control description", exact=True)).to_have_count(0)
        expect(self.page.get_by_text("Button note saved in Taxis.", exact=True)).to_have_count(0)

    def test_buttons_native_mapping_target_picker_excludes_identify_entities(self):
        self.add_entity("button.kitchen_strip_identify", "button", "identify", name="Kitchen Strip Identify")
        self.add_entity("button.kitchen_strip_blink", "button", name="Kitchen Strip Blink")
        self.add_entity("button.desk_press", "button", name="Desk press")
        self.inv["identifyButtons"] = ["button.kitchen_strip_blink"]
        if "button.press" not in self.inv["services"]:
            self.inv["services"].append("button.press")
        self.open_control()
        form = self.editor(self.row())
        target = form.get_by_label("Button action target", exact=True)
        expect(target.locator("option[value='light.living_all']")).to_have_count(1)
        expect(target.locator("option[value='button.desk_press']")).to_have_count(1)
        expect(target.locator("option[value^='button.kitchen_strip']")).to_have_count(0)
        self.assertEqual(self.queue_calls + self.posts + self.applies, [])

    def test_buttons_mobile_layout_fits_and_desktop_screenshot_is_readable(self):
        self.page.set_viewport_size({'width': 390, 'height': 844})
        self.open_control()
        self.assertFalse(self.page.evaluate('document.documentElement.scrollWidth > innerWidth'))
        form = self.editor(self.row())
        self.assertLessEqual(form.bounding_box()['width'], 390)
        self.page.once('dialog', lambda d: d.accept())
        form.get_by_role('button', name='Cancel', exact=True).click()
        self.page.set_viewport_size({'width': 1600, 'height': 1100})
        self.page.get_by_role('heading', name='Bedroom wall control', exact=True).scroll_into_view_if_needed()
        screenshot_dir = os.environ.get('TAXIS_SCREENSHOT_DIR')
        if screenshot_dir:
            Path(screenshot_dir).mkdir(parents=True, exist_ok=True)
            self.page.screenshot(path=str(Path(screenshot_dir) / 'buttons-page.png'))


if __name__ == '__main__':
    unittest.main()
