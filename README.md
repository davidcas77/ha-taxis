# Taxis

Taxis is a control panel for Home Assistant that builds itself, and the place to
put the house behind it in order.

- **Control.** Open it and every room is there: lights, climate, covers, media,
  locks and scenes, live, with nothing to set up and no dashboard to edit.
- **Automate.** Taxis finds what each room can do, writes ordinary Home Assistant
  automations for it, and hands the room over from your own automations, and back,
  with one press.
- **Organise.** Your home as floors, areas, devices and entities, to rename, move and
  label. You review every change before it is applied.

![The control panel of a demo house: who is home, favourites, and a card for every room that glows when its lights are on](docs/images/control-desktop-light.png)

<p>
  <img src="docs/images/control-phone-dark.png" width="260" alt="The control panel on a phone, in the dark theme">
  <img src="docs/images/control-room-phone.png" width="260" alt="A room on a phone, with its lights and favourites">
</p>

It runs as a Home Assistant app and opens from the sidebar. It needs no token
and no account. Out of the box it talks only to your own Home Assistant; the
optional AI and Jev features contact the services you enable.
See [Privacy](#privacy) for when they send data.

> **Status: 0.8.x, still young.** Taxis reads and edits the organisation of your
> home, checks naming and configuration health, guides setup room by room, plans
> native helpers and recipe automations, maps remote and wall-button gestures to
> actions, and offers optional AI advice that cannot change anything. Every
> edit can be reviewed in Changes or previewed and confirmed directly, according
> to Settings. Both paths check for stale changes, apply the confirmed changes and verify
> results afterwards. Live remote hardware and real AI
> provider calls are not yet verified end to end, so review each change before you
> apply it.

## Install

Requires Home Assistant OS or a Supervised installation (the ones with
**Settings → Apps**).

1. Go to **Settings → Apps → App store**, open the **⋮** menu and choose
   **Repositories**.
2. Add `https://github.com/davidcas77/ha-taxis` and close the dialog.
3. Find **Taxis** in the store, choose **Install**, then **Start**.
4. Turn on **Show in sidebar** and open **Taxis**.

## What it does

- **Control panel.** Who is home, what is on, open or unlocked, and a card for every
  room with its light, temperature and who is in charge: Taxis's automations, yours,
  or nobody. Pin favourites. Unlocking a door or opening a garage door asks first.
- **Go live.** See which of your automations do the same job as the one Taxis made,
  and what will be different. One press switches yours off and Taxis's on, and one
  press hands the room back.
- **Describe.** Write what should happen and your AI service drafts an automation
  from it. Taxis checks it and shows it in plain words. It goes through Changes
  and arrives switched off.
- **Overview and Rooms.** Find a room or resume your last one. Select an automation
  to see its equipment requirements, detected sources and readiness. Match
  missing equipment with reporting entities whose names point to the room. Set
  the automation's parameters and review its proposed native groups,
  group members and automations. **Devices** and **Entities** open the
  corresponding inventory screens from the main menu.
- **Whole-home review.** Open **Rooms → Whole-home report** to compare readiness,
  equipment and next checks across registered rooms. The local report can be
  downloaded as text. Use **Floor plan** to compare drawing links with Home
  Assistant, plan a selected room's automation or check a night route against
  synthetic cases and recorded entries. Open
  **Helpers** to inspect group inputs and dependent rules, or use **Check template
  inputs** to check pasted template references locally.
- In a room’s overview, **Compare occupancy signals** checks recorded overlaps
  for its occupancy helper, motion, and optional activity signal and hold timer.
  Choose a window up to seven days. The result shows overlaps and gaps in Home
  Assistant Recorder coverage and stays local to Taxis.
- **Check motion and light patterns** in the room overview compares one motion
  detector and one light over the last 24 hours or 7 days. Use the timestamps
  to check the automation trace, bridge schedule and raw motion history before
  adding a rule.
- **Spaces:** organize floors → spaces → areas, plus areas on no floor and
  entities in no area. Spaces use Home Assistant area labels; an empty space's
  floor placement is stored in a Taxis-owned marker in its label description.
  Moving an area changes registry metadata only: review existing groups, scripts
  and automations afterwards. **Not in any area** has Cards and searchable Table
  views, with paged results, name-based area suggestions and bulk area assignment.
- **Each area:** an Overview table shows all capabilities, counted entities and
  current values, with entity names and IDs available from each count. Other tabs
  show its devices and entities, naming, labels and health, with reasons when
  something does not work.
- **Editing:** entities (name, area, labels, category, icon, hidden, disabled),
  devices (name, area, labels, disabled), areas and floors (create, rename,
  move, delete), several entities at once.
- **Labels and Categories:** create, rename, recolor, delete and see what
  they're on. An entity-first label table shows every entity's labels, supports
  bulk assignment without replacing existing labels, and can queue a new label
  inline.
- **Naming:** edit area and floor codes under **Parameters → Area codes**;
  patterns, shared type words and aggregation markers remain in Settings. Each area checks its entity
  IDs against the naming scheme and suggests display names. Area-wide motion
  groups use `motion_all`; window contacts retain their own type. Suggested
  renames can be reviewed in Changes or previewed directly.
- **Devices and Entities** (in Organize, as a table or as records): choose
  **Groups** for cards, **Devices** for collapsible device trees, or **Entities**
  for a flat entity table. They share search, filters, selection and page controls.
  Records has a resizable list and details pane. Every table scrolls inside its own card, hides the columns that don't fit (their values stay one click away) and has a **Columns** menu. A device's Records detail lists all its entities; Organize
  also has separate searchable Automations and Helpers lists, with Table and
  Records views. Entities excludes those two groups. Organize's sidebar can collapse to a remembered icon rail.
- **Blueprints** (in Organize): browse all installed automation and script
  blueprints, filter by type, and inspect descriptions, inputs and source links
  in a read-only Records view. Read errors and incomplete results are shown.
- **Health:** rule-based checks (no AI) for what is broken or forgotten:
  references to entities that are gone, devices that stopped reporting,
  automations that never fire, conditions that can never pass, switches only
  turned one way, automations fighting over the same lights, unused helpers, and
  the state of Taxis's own setup. Read-only; a fix is a link or a change for the
  list.
- **Parameters:** detect what each area has, review canonical helpers, manage
  area codes, and set inherited values with short parameter explanations and
  expandable guidance. Native area type and location labels inform recipe
  defaults, including ventilation.
  Capability counts explain which named entities count and which are excluded.
- **Recipes:** a tab of **Automations**, listing the recipes that fit each area (or all of them on request), with Table and Records views to inspect
  status, requirements and proposed native automations for occupancy, lighting,
  media, climate, ventilation and notifications. Space-scoped recipes are
  available alongside the legacy whole-home scope. The generated automations
  keep working when Taxis is stopped.
- **Buttons:** Open the button mapping page from the main menu to inspect remotes,
  wall controls and Home Assistant button inputs. Record your own mappings in
  Taxis even when Home Assistant doesn't report the control's press types. Browse
  detected presses grouped by button in Tree view, or compare button columns and
  press rows in Table view. See existing automation matches and assign an action from a fixed, safe list: control lights, switches,
  fans, covers, media players, climate and similar entities, run scripts, scenes
  and automations, or send a persistent notification. Anything that reaches Home
  Assistant itself, the host, shell commands or integration administration, and
  any reload, restart, stop, remove or delete service, is refused. **By output**
  lists every mapped button controlling an entity. Taxis queues one native automation per output,
  with separate actions per gesture; edits and disabling reuse that automation.
  Existing handlers and unreadable configs block new mappings by default.
  Explicit coexistence preserves those handlers. Unknown gesture metadata stays
  visible as unknown; mappings are reviewed or previewed before applying. See
  [Button action maps](docs/design/button-map.md) for discovery limits.
- **Changes and direct editing:** Settings chooses whether proposed edits wait
  in Changes or open a detailed preview for direct confirmation. Applying checks
  for stale data, applies changes and their
  dependencies, and reads Home Assistant back to check each change. History and
  unresolved repairs remain available across reloads and app restarts.

Taxis never deletes a device or an entity. It calls a service only when someone
presses a control or confirms Go live, and only from a fixed list; no AI feature can.
It deletes floors, areas, labels and categories only when you ask and confirm the
change. It can create its own recipe and button automations and the Announce
script; in other automations, scripts, scenes and dashboards it only replaces
renamed entity IDs. The native automations run inside Home Assistant and call the
services they need; a button can only be given the actions on a fixed safe list.
The commands Taxis may send are fixed in `server/ha/socket.ts` and
`server/ha/rest.ts`.

## Privacy

- Taxis connects to your Home Assistant through the Supervisor's own
  connection. It needs no long-lived token.
- It only answers requests that come through Home Assistant (Ingress), so only
  signed-in Home Assistant users can open it. Nothing else is served, not even
  from inside the app's own container.
- It keeps its change list, settings, snapshots, Apply history and repair
  reminders in `/data/taxis.db` inside the app. Saved API keys stay server-side
  in that data and are included in app backups.

Every outside address Taxis can contact, and when:

| Address                                                                                                | When                                                                                                                                                                                       | What it receives                                                                                                                                    |
| ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| Home Assistant through the Supervisor (`ws://supervisor/core/websocket`, `http://supervisor/core/api`) | Taxis connects to HA for local work, including opt-in monitoring                                                                                                                           | Reads of registered data, states and configuration, and writes for edits you confirm or apply                                                       |
| Anthropic (`https://api.anthropic.com`) or your configured OpenAI-compatible service                   | AI is on and you send a reviewed request, load models, test the connection, or opt in to Home ranking or AI investigation                                                                  | Provider key and the evidence listed below                                                                                                          |
| TypeSafe (`https://api.typesafe.ai/v1/systemone`)                                                      | Jev is on with a key and you view a supported check with new evidence, press **Review notes with Jev** or **Ask Jev to compare**, test the connection, or allow **Jev background ranking** | Jev key and model, bounded check evidence, typed notes with checklist criteria, a fixed test sentence, or anonymous Home investigation alternatives |

- **Ask Taxis** sends your question and reviewed context. Ordinary chat can send
  up to six earlier messages. The anonymous whole-home report sends only your
  current question and the approved numbered evidence.
- **Describe** sends your description and, for the chosen rooms, the ids, names,
  domains, device classes and units of the entities a draft can use, no states,
  after showing you the exact text. Each press is one paid request.
- **Button review** sends the selected control's reviewed evidence. **Draft with
  AI** in the floor-plan night route sends the drawing source type, rule coverage
  category, and whether motion and illuminance are linked. The drawing, local
  links, sensor values and exported draft stay in Taxis or the browser.
- **Local Home monitor** reads Home Assistant about hourly while supervised
  Taxis is running, when enabled. Local investigation and separately enabled
  retained trace checks also stay local. Optional **Automatic home analysis**
  ranks up to eight anonymous cases while Home is open using the Strong model.
  Home investigation can separately use **AI-assisted planning** with Strong or
  **Jev background ranking** with a saved Jev key. Either sends only anonymous
  case and path numbers, categories, counts and possible check sequences.
  Background investigation shares one paid attempt per 24 hours across both
  modes and uses the active provider's cap. Pausing the monitor or changing
  Jev settings requires fresh permission for Jev ranking.
- **Motion and light monitor** is a separate opt-in within **Settings → AI**.
  With the Local Home monitor enabled, it checks up to one room pair per hour
  over the last 24 hours. Home shows the latest observation and latest pattern
  while they are retained in memory. Motion and light history and results stay
  local, including when provider-backed Home features are enabled.
- **Load models** sends the request for the provider's model list. A connection
  test sends a fixed sentence.

AI and Jev receive no Home Assistant token, state values, attributes or
automation YAML, redirects are not followed, and neither can change Home
Assistant. There is no analytics, update check or telemetry. Links you click
open in your browser; Taxis does not fetch them. Details are in
[the app's documentation](taxis/DOCS.md#data-and-privacy).

For Jev setup, request accounting and data boundaries, see
[Jev decisions](docs/design/jev-decisions.md).

### Ask Taxis and AI administration

The floating sparkle button opens **Ask Taxis** in a compact floating window
above the page. It is roughly half the viewport height and keeps the page's
layout and width unchanged. Messages scroll independently; the composer stays
at the bottom. Context options are in the context chip; model details, settings,
administration and Clear chat are under the three-dot menu.
Use **Explain** (Medium), **Suggest next steps** (Strong) or **Naming help** (Low).
These use the models configured in Settings; enable AI and test each connection
there first. Replies are advice only: no HA tools, automatic proposals or Apply.

Page data starts off. Select an area and enable it for room-specific advice;
inspect the exact context from the context chip. Press Send (or Enter; Shift+Enter
adds a newline) to ask a question. Only the projected context, your question
and up to six recent messages (2,000 characters each) are sent. Room context
includes names/IDs, roles, availability flags, capability counts, helper plans
and the guide's equipment assessment. **House counts** includes just registry counts. Raw
state values, attributes, automation YAML, credentials and saved room notes are
omitted. Pending changes are explicitly identified as a preview, not live work.
Health advice needs a selected area or a finding pasted into the question; it
does not independently read the complete Health report or automation history.

In Rooms, open the context chip and select **Anonymous whole-home report**.
Review the exact evidence and approve it for the next question. The report uses
stable Room numbers for the snapshot and covers up to 64 registered areas;
coverage and any omitted detail are shown in the preview. Use **Room key** to
look up names locally. The provider receives the numbered evidence and current
question without the room key, Changes or earlier messages.

**Settings → AI** opens administration: connected functions, triggers,
model routing, data access, usage and the last 30 assistant request results.
At most 200 request metadata records are kept, with no questions, answers or room
identities. Chats stay in memory and clear when closed, scope changes or the app
reloads. Ask Taxis runs on request. See [Ask Taxis](docs/design/ask-taxis.md).

**Buttons** shows each press's matching automations, actions, conditions and
potential overlaps from the configurations Taxis can read. **Analyze with AI**
shows the exact evidence for the selected control. **Send this review to Medium
AI** sends it for an explanation. Button assignments and Apply remain separate
actions. Button analysis contributes to shared AI usage.

**Jev** can review the behavior of a selected control, suggest an existing area
for an unassigned device or entity, review sensors for a room requirement, and
check whether proposed group members belong together. With Jev enabled and a
TypeSafe API key saved, opening a supported view or selecting a record checks
that subject automatically. Taxis shows when it checked the evidence and whether
the answer came from the cache. Without a key, standard checks work as usual.
You can inspect the evidence for a decision in its details. The floor plan uses
**Ask Jev to compare** on demand to compare locally supported room outcomes using
bounded evidence counts and categories. Jev decisions cannot change Home Assistant.

## Development

You need Node.js 22.13 or newer.

```bash
npm ci
npm run dev:mock
```

`dev:mock` starts a fake Home Assistant with an invented house
(`scripts/mock-ha.ts`), the Taxis server, and the web UI at
<http://localhost:5173>. The house, devices, states and automations are dummy
data; no real Home Assistant or credentials are needed. Mock Home Assistant
lives in memory and resets when restarted. Taxis's own development settings
and pending changes are kept in the ignored `data/` directory.

Start the mock with `MOCK_HA_MOTION_OBSERVATION=1` to try the recorded check in
**Rooms → Hallway → Check motion and light patterns**. Select **Hall PIR** and
the ceiling light. The invented history repeats every 75 minutes with the light
on for four minutes.

To work against your own Home Assistant instead, copy `.env.example` to `.env`,
fill in `HA_URL` and a long-lived `HA_TOKEN`, then run `npm run dev`. The token
is full admin over your home: keep it in `.env`, which is never committed.

| Command                              | What it does                           |
| ------------------------------------ | -------------------------------------- |
| `npm run dev:mock`                   | Fake HA + server + UI, with hot reload |
| `npm run dev`                        | Server + UI against the HA in `.env`   |
| `npm test`                           | Unit tests                             |
| `npm run typecheck`                  | TypeScript                             |
| `npm run build`                      | Builds `dist/` (UI and server)         |
| `docker build -f taxis/Dockerfile .` | Builds the app image                   |

### Layout

| Path                 | Contents                                                                   |
| -------------------- | -------------------------------------------------------------------------- |
| `repository.yaml`    | Makes this repository an app repository for Home Assistant                 |
| `taxis/`             | The app: `config.yaml` (manifest), `Dockerfile`, `DOCS.md`, `CHANGELOG.md` |
| `server/`            | Node server (Hono): Home Assistant WebSocket client, SQLite store, API     |
| `shared/`            | Types and logic shared by the server and the UI                            |
| `web/`               | The UI (React, Vite, Tailwind)                                             |
| `scripts/mock-ha.ts` | The fake Home Assistant                                                    |

### Releasing

1. Bump `version` in `taxis/config.yaml` and add a `taxis/CHANGELOG.md` entry.
2. Tag the commit `v<version>` and push the tag.
3. `.github/workflows/release.yml` runs the checks, builds the images for amd64
   and aarch64 and publishes them to `ghcr.io`. Home Assistant then offers the
   update.

After the very first release, open the two `ha-taxis-*` packages on GitHub
(**Packages**) and set them to **Public**: the Supervisor downloads images
without signing in, and new packages start private. Until a release exists,
installing from the repository fails because the image isn't published yet.

The app image is always built from the repository root
(`docker build -f taxis/Dockerfile .`), because it needs the whole source tree.
The Supervisor never builds it; it downloads the published image named in
`taxis/config.yaml`.

To run the image outside Home Assistant (for testing), set `HOST=0.0.0.0` and
point it at an instance with `HA_URL` and `HA_TOKEN`.

## License

MIT. See [LICENSE](LICENSE).
