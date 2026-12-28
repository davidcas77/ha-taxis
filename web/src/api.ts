import type { AiTier, AiModelsRequest, AiModelsResponse, AiSaveRequest, AiSettingsResponse, AiTestResponse, AiUsageResponse } from "../../shared/ai.ts";
import type { ButtonInventoryResponse, ButtonAssignment, ButtonAiPreview, ButtonAiResponse } from "../../shared/buttons.ts";
import type { ButtonReference, ButtonReferenceInput, ButtonReferencesResponse } from "../../shared/button-references.ts";
import type { AssistantAdminResponse, AssistantPreviewResponse, AssistantResponse, AssistantRequest, AssistantScope } from "../../shared/assistant.ts";
import type { AutomationExplanationResponse, AutomationRunResponse } from "../../shared/automation-explanation.ts";
import type { NeonPlanChoicesResponse, NeonPlanReadResponse, NightRouteRulesResponse } from "../../shared/floor-plan.ts";
import type { FloorPlanLinkHistoryResponse } from "../../shared/floor-plan-link-history.ts";
import type { ControlRequest, ControlResponse } from "../../shared/control.ts";
import type { DraftContextRequest, DraftContextResponse, DraftRequest, DraftResponse, InstalledDraftsResponse } from "../../shared/automation-draft-api.ts";
import type { GroupSettings } from "../../shared/groups.ts";
import type { HandoverActionResponse, HandoverResponse } from "../../shared/handover.ts";
import type { GuideResponse, GuideSettings } from "../../shared/guide.ts";
import type { JevReviewInput, JevReviewResponse, JevSave, JevSettingsResponse, JevTestResponse, JevUsageResponse } from "../../shared/jev.ts";
import type { JevCheckAutoResponse, JevCheckSubject } from "../../shared/jev-checks.ts";
import type { PlanAdviceRequest, PlanAdviceResult } from "../../shared/plan-advice.ts";
import type { HealthOptions, HealthRepairsResponse, HealthReportResponse } from "../../shared/health.ts";
import type { HomeAnalysisResponse, HomeAnalysisSettingsResponse } from "../../shared/home-analysis.ts";
import type { HomeInvestigationMode, HomeInvestigationResponse, HomeInvestigationSettings } from "../../shared/home-investigation.ts";
import type { HelperConsumersResponse } from "../../shared/helper-consumers.ts";
import type { HomeObserverResponse, HomeObserverSettingsResponse } from "../../shared/home-observer.ts";
import type { RoomLightControllersResponse } from "../../shared/health/lights.ts";
import type { InventorySettings } from "../../shared/inventory.ts";
import type { NightRouteDraftInput, NightRouteDraftResponse } from "../../shared/night-route-draft.ts";
import type { NightRouteHistoryRequest, NightRouteHistoryResponse } from "../../shared/night-route-history.ts";
import type { NightRouteReviewRequest, NightRouteReviewResponse } from "../../shared/night-route-review.ts";
import type { NamingSettings } from "../../shared/naming.ts";
import type { NamingIgnores } from "../../shared/naming-ignores.ts";
import type { PanelSettings, PanelSettingsResponse } from "../../shared/panel.ts";
import type { ParameterSettings } from "../../shared/parameters.ts";
import type { RecipesResponse } from "../../shared/recipes.ts";
import type { HomeMotionLightResponse, RoomMotionLightHours, RoomMotionLightResponse } from "../../shared/room-motion-light.ts";
import type { RoomOccupancyHours, RoomOccupancyResponse } from "../../shared/room-occupancy.ts";
import type { RoomWalkthroughResponse } from "../../shared/room-walkthrough.ts";
import type {
  BlueprintsResponse,
  ApplyRun,
  RepairItem,
  HistoryResponse,
  RepairsResponse,
  ApplyResponse,
  ChangeInput,
  ChangesResponse,
  GroupsResponse,
  HierarchyResponse,
  InventoryResponse,
  NamingIgnoresResponse,
  NamingResponse,
  ParametersResponse,
  ReferencesResponse,
} from "../../shared/types.ts";

// Relative URLs on purpose: under Ingress the app lives at
// /api/hassio_ingress/<token>/, so "/api/…" would miss it.

const revisions = new Map<string, string>();
export const getSettingRevision = (kind: "inventory" | "parameters") => revisions.get(`api/settings/${kind}`);
export const setSettingRevision = (kind: "inventory" | "parameters", revision: string) => revisions.set(`api/settings/${kind}`, revision);

export async function call<T extends { ok: boolean }>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      ...init,
      // The server refuses changes without this header (a cross-site guard).
      headers: {
        "Content-Type": "application/json",
        "X-Taxis-Request": "1",
        ...(init?.method === "PUT" && revisions.has(path) ? { "If-Match": revisions.get(path)! } : {}),
        ...(init?.headers ?? {}),
      },
    });
  } catch {
    return { ok: false, error: "Couldn't reach the Taxis server." } as unknown as T;
  }
  try {
    const body = await res.json();
    if (body.ok && path.startsWith("api/settings/") && typeof body.revision === "string") revisions.set(path, body.revision);
    return body as T;
  } catch {
    return { ok: false, error: `The Taxis server answered with HTTP ${res.status}.` } as unknown as T;
  }
}

export type { ApplyRun };
export type Repair = RepairItem;
export type HomeInvestigationPreference =
  { mode: Exclude<HomeInvestigationMode, "jev"> } | { mode: "jev"; allowUnattendedJev: true; jevRevision: string } | { verifyRetainedTrace: boolean };
const buttonReferencesPath = (controlId: string) => `api/buttons/${encodeURIComponent(controlId)}/references`;
const automationExplanationPath = (entityId: string) => `api/automation-explanation/${encodeURIComponent(entityId)}`;
export type DirectPreviewResponse =
  | {
      ok: true;
      changes: import("../../shared/types.ts").Change[];
      previewVersion: string;
      localOnly?: boolean;
      notes?: string[];
    }
  | { ok: false; error: string };

export const api = {
  floorPlanLinkHistory: (entities: readonly string[], signal: AbortSignal) =>
    call<FloorPlanLinkHistoryResponse>("api/floor-plan/link-history", { method: "POST", cache: "no-store", body: JSON.stringify({ entities }), signal }),
  roomWalkthroughHistory: (areaId: string, entities: readonly string[], signal: AbortSignal) =>
    call<RoomWalkthroughResponse>(`api/rooms/${encodeURIComponent(areaId)}/walkthrough-history?${new URLSearchParams({ entities: entities.join(",") })}`, {
      cache: "no-store",
      signal,
    }),
  roomMotionLightHistory: (areaId: string, hours: RoomMotionLightHours, motion: string, light: string, signal: AbortSignal) =>
    call<RoomMotionLightResponse>(
      `api/rooms/${encodeURIComponent(areaId)}/motion-light-history?${new URLSearchParams({ hours: String(hours), motion, light })}`,
      {
        cache: "no-store",
        signal,
      },
    ),
  roomOccupancyHistory: (areaId: string, window: RoomOccupancyHours, signals: { occupancy: string; motion: string; third?: string; timer?: string }) => {
    const query = new URLSearchParams({ hours: String(window), occupancy: signals.occupancy, motion: signals.motion });
    if (signals.third) query.set("third", signals.third);
    if (signals.timer) query.set("timer", signals.timer);
    return call<RoomOccupancyResponse>(`api/rooms/${encodeURIComponent(areaId)}/occupancy-history?${query}`);
  },
  nightRouteDraft: (input: NightRouteDraftInput) =>
    call<NightRouteDraftResponse>("api/floor-plan/night-route-draft", { method: "POST", body: JSON.stringify(input) }),
  neonPlanChoices: () => call<NeonPlanChoicesResponse>("api/floor-plan/plans"),
  neonPlan: (id: string) => call<NeonPlanReadResponse>(`api/floor-plan/plans/${encodeURIComponent(id)}`),
  nightRouteRules: (entities: { contact: string; motion?: string; illuminance?: string; strip: string }) =>
    call<NightRouteRulesResponse>(`api/floor-plan/night-route-rules?${new URLSearchParams(entities)}`),
  nightRouteReview: (links: NightRouteReviewRequest) => call<NightRouteReviewResponse>(`api/health/night-route-review?${new URLSearchParams(links)}`),
  nightRouteHistory: ({ hours, windowSeconds, luxThreshold, contactInverted, ...links }: NightRouteHistoryRequest, signal: AbortSignal) =>
    call<NightRouteHistoryResponse>(
      `api/floor-plan/night-route-history?${new URLSearchParams({ ...links, hours: String(hours), windowSeconds: String(windowSeconds), luxThreshold: String(luxThreshold), contactInverted: String(contactInverted) })}`,
      { cache: "no-store", signal },
    ),
  automationExplanation: (entityId: string) => call<AutomationExplanationResponse>(automationExplanationPath(entityId)),
  automationRun: (entityId: string, runId: string) => call<AutomationRunResponse>(`${automationExplanationPath(entityId)}/runs/${encodeURIComponent(runId)}`),
  buttons: (refresh = false) => call<ButtonInventoryResponse>(`api/buttons${refresh ? "?refresh=1" : ""}`),
  assignButton: (value: ButtonAssignment) => call<ChangesResponse>("api/buttons/assign", { method: "POST", body: JSON.stringify(value) }),
  previewButtonDirect: (value: ButtonAssignment, settingsRevision: string) =>
    call<DirectPreviewResponse>("api/buttons/preview-assignment", { method: "POST", body: JSON.stringify({ ...value, settingsRevision }) }),
  assignButtonDirect: (value: ButtonAssignment, settingsRevision: string, previewVersion: string) =>
    call<ApplyResponse>("api/buttons/assign", { method: "POST", body: JSON.stringify({ ...value, settingsRevision, previewVersion }) }),
  buttonAiPreview: (id: string) =>
    call<{ ok: true; preview: ButtonAiPreview } | { ok: false; error: string }>(`api/buttons/${encodeURIComponent(id)}/ai-preview`),
  buttonAiReview: (id: string, fingerprint: string) =>
    call<ButtonAiResponse>(`api/buttons/${encodeURIComponent(id)}/ai-review`, { method: "POST", body: JSON.stringify({ fingerprint }) }),
  buttonReferences: (controlId: string) => call<ButtonReferencesResponse>(buttonReferencesPath(controlId)),
  saveButtonReference: (controlId: string, value: ButtonReferenceInput, current: ButtonReference | null) =>
    current
      ? call<ButtonReferencesResponse>(`${buttonReferencesPath(controlId)}/${encodeURIComponent(current.id)}`, {
          method: "PUT",
          body: JSON.stringify({ ...value, revision: current.revision }),
        })
      : call<ButtonReferencesResponse>(buttonReferencesPath(controlId), { method: "POST", body: JSON.stringify(value) }),
  deleteButtonReference: (controlId: string, current: ButtonReference) =>
    call<ButtonReferencesResponse>(`${buttonReferencesPath(controlId)}/${encodeURIComponent(current.id)}`, {
      method: "DELETE",
      body: JSON.stringify({ revision: current.revision }),
    }),
  assistantAdmin: () => call<AssistantAdminResponse>("api/assistant/admin"),
  assistantContext: (scope: AssistantScope) => call<AssistantPreviewResponse>("api/assistant/context", { method: "POST", body: JSON.stringify(scope) }),
  assistantAsk: (request: AssistantRequest) => call<AssistantResponse>("api/assistant/ask", { method: "POST", body: JSON.stringify(request) }),
  jev: () => call<JevSettingsResponse>("api/settings/jev"),
  saveJev: (value: JevSave) => call<JevSettingsResponse>("api/settings/jev", { method: "PUT", body: JSON.stringify(value) }),
  jevTest: () => call<JevTestResponse>("api/jev/test", { method: "POST", body: "{}" }),
  jevUsage: () => call<JevUsageResponse>("api/jev/usage"),
  jevRoomNotes: (value: JevReviewInput) => call<JevReviewResponse>("api/jev/room-notes", { method: "POST", body: JSON.stringify(value) }),
  jevCheckAuto: (subject: JevCheckSubject) => call<JevCheckAutoResponse>("api/jev/checks/auto", { method: "POST", body: JSON.stringify(subject) }),
  planAdvice: (input: PlanAdviceRequest) => call<PlanAdviceResult>("api/jev/plan-advice", { method: "POST", body: JSON.stringify(input) }),
  guide: () => call<GuideResponse>("api/settings/guide"),
  saveGuide: (guide: GuideSettings) => call<GuideResponse>("api/settings/guide", { method: "PUT", body: JSON.stringify(guide) }),
  blueprints: () => call<BlueprintsResponse>("api/blueprints"),
  history: () => call<HistoryResponse>("api/history"),
  repairs: () => call<RepairsResponse>("api/repairs"),
  acknowledgeRepair: (id: number) => call<RepairsResponse>(`api/repairs/${id}/acknowledge`, { method: "POST" }),
  general: () =>
    call<{ ok: true; general: { reviewChangesBeforeApplying: boolean }; revision: string; directEditingAvailable?: boolean } | { ok: false; error: string }>(
      "api/settings/general",
    ),
  saveGeneral: (reviewChangesBeforeApplying: boolean, revision: string) =>
    call<{ ok: true; general: { reviewChangesBeforeApplying: boolean }; revision: string; directEditingAvailable?: boolean } | { ok: false; error: string }>(
      "api/settings/general",
      {
        method: "PUT",
        headers: { "If-Match": revision },
        body: JSON.stringify({ reviewChangesBeforeApplying }),
      },
    ),
  previewDirect: (changes: ChangeInput[], settingsRevision: string) =>
    call<DirectPreviewResponse>("api/direct-preview", { method: "POST", body: JSON.stringify({ changes, settingsRevision }) }),
  directChanges: (changes: ChangeInput[], settingsRevision: string, previewVersion: string) =>
    call<ApplyResponse>("api/direct-changes", { method: "POST", body: JSON.stringify({ changes, settingsRevision, previewVersion }) }),
  previewDirectSetting: (kind: "inventory" | "parameters", value: InventorySettings | ParameterSettings, revision: string, settingsRevision: string) =>
    call<DirectPreviewResponse>("api/direct-settings-preview", { method: "POST", body: JSON.stringify({ kind, value, revision, settingsRevision }) }),
  commitDirectSetting: (
    kind: "inventory" | "parameters",
    value: InventorySettings | ParameterSettings,
    revision: string,
    settingsRevision: string,
    previewVersion: string,
  ) =>
    call<
      | { ok: true; saved: { kind: "inventory" | "parameters"; value: InventorySettings | ParameterSettings; revision: string }; apply: ApplyResponse | null }
      | { ok: false; error: string }
    >("api/direct-settings", { method: "POST", body: JSON.stringify({ kind, value, revision, settingsRevision, previewVersion }) }),
  naming: () => call<NamingResponse>("api/settings/naming"),
  saveNaming: (naming: NamingSettings) => call<NamingResponse>("api/settings/naming", { method: "PUT", body: JSON.stringify(naming) }),
  namingIgnores: () => call<NamingIgnoresResponse>("api/settings/naming-ignores"),
  saveNamingIgnores: (ignores: NamingIgnores) => call<NamingIgnoresResponse>("api/settings/naming-ignores", { method: "PUT", body: JSON.stringify(ignores) }),
  panelSettings: () => call<PanelSettingsResponse>("api/settings/panel"),
  savePanelSettings: (panel: PanelSettings) => call<PanelSettingsResponse>("api/settings/panel", { method: "PUT", body: JSON.stringify(panel) }),
  groups: () => call<GroupsResponse>("api/settings/groups"),
  saveGroups: (groups: GroupSettings) => call<GroupsResponse>("api/settings/groups", { method: "PUT", body: JSON.stringify(groups) }),
  inventory: () => call<InventoryResponse>("api/settings/inventory"),
  saveInventory: (inventory: InventorySettings) => call<InventoryResponse>("api/settings/inventory", { method: "PUT", body: JSON.stringify(inventory) }),
  parameters: () => call<ParametersResponse>("api/settings/parameters"),
  saveParameters: (parameters: ParameterSettings) => call<ParametersResponse>("api/settings/parameters", { method: "PUT", body: JSON.stringify(parameters) }),
  // Optional AI. The key goes up with a save and never comes back: the browser
  // learns only whether one is set and how it ends.
  ai: () => call<AiSettingsResponse>("api/settings/ai"),
  saveAi: (ai: AiSaveRequest) => call<AiSettingsResponse>("api/settings/ai", { method: "PUT", body: JSON.stringify(ai) }),
  homeAnalysisSettings: () => call<HomeAnalysisSettingsResponse>("api/settings/home-analysis"),
  saveHomeAnalysisSettings: (enabled: boolean) =>
    call<HomeAnalysisSettingsResponse>("api/settings/home-analysis", { method: "PUT", body: JSON.stringify({ enabled }) }),
  homeAnalysis: (readAt: string, options: HealthOptions) =>
    call<HomeAnalysisResponse>("api/ai/home-analysis", { method: "POST", body: JSON.stringify({ readAt, options }) }),
  aiModels: (typed: AiModelsRequest) => call<AiModelsResponse>("api/ai/models", { method: "POST", body: JSON.stringify(typed) }),
  aiTest: (tier: AiTier) => call<AiTestResponse>("api/ai/test", { method: "POST", body: JSON.stringify({ tier }) }),
  aiUsage: () => call<AiUsageResponse>("api/ai/usage"),
  // What Home Assistant holds that recipes need: blueprints, their automations, timers.
  recipesState: (refresh = false) => call<RecipesResponse>(`api/recipes/state${refresh ? "?refresh=1" : ""}`),
  // The same, with what each automation controls: the control panel's.
  recipesControls: () => call<RecipesResponse>("api/recipes/state?controls=1"),
  helperConsumers: (entityId: string, refresh = false) =>
    call<HelperConsumersResponse>(`api/health/helper-consumers/${encodeURIComponent(entityId)}${refresh ? "?refresh=1" : ""}`),
  roomLightControllers: (areaId: string) => call<RoomLightControllersResponse>(`api/health/room-light-controllers?area=${encodeURIComponent(areaId)}`),
  // The health checks. Read-only; refresh reads Home Assistant again.
  homeObserver: () => call<HomeObserverResponse>("api/health/home-observer"),
  homeMotionLight: () => call<HomeMotionLightResponse>("api/health/home-motion-light", { cache: "no-store" }),
  saveHomeMotionLight: (enabled: boolean) =>
    call<HomeMotionLightResponse>("api/settings/home-motion-light", { method: "PUT", body: JSON.stringify({ enabled }) }),
  homeInvestigation: () => call<HomeInvestigationResponse>("api/health/home-investigation", { cache: "no-store" }),
  homeInvestigationSettings: () => call<HomeInvestigationSettings>("api/settings/home-investigation", { cache: "no-store" }),
  saveHomeInvestigationSettings: (preference: HomeInvestigationPreference) =>
    call<HomeInvestigationSettings>("api/settings/home-investigation", { method: "PUT", body: JSON.stringify(preference) }),
  homeObserverSettings: () => call<HomeObserverSettingsResponse>("api/settings/home-observer"),
  saveHomeObserverSettings: (enabled: boolean) =>
    call<HomeObserverSettingsResponse>("api/settings/home-observer", { method: "PUT", body: JSON.stringify({ enabled }) }),
  healthRepairs: () => call<HealthRepairsResponse>("api/health/repairs"),
  healthReport: (refresh = false, options?: Partial<HealthOptions>) => {
    const q = new URLSearchParams();
    if (refresh) q.set("refresh", "1");
    if (options?.unavailableHours !== undefined) q.set("unavailableHours", String(options.unavailableHours));
    if (options?.staleDays !== undefined) q.set("staleDays", String(options.staleDays));
    const query = q.toString();
    return call<HealthReportResponse>(`api/health/report${query ? `?${query}` : ""}`);
  },
  hierarchy: (refresh = false) => call<HierarchyResponse>(`api/hierarchy${refresh ? "?refresh=1" : ""}`),
  changes: () => call<ChangesResponse>("api/changes"),
  // Where each pending rename's old id is used: what Apply updates, what it can't.
  references: () => call<ReferencesResponse>("api/references"),
  addChange: (input: ChangeInput) => call<ChangesResponse>("api/changes", { method: "POST", body: JSON.stringify(input) }),
  // Several edits at once, all or nothing: the server keeps every one or none (and says which was refused).
  addChanges: (inputs: ChangeInput[]) => call<ChangesResponse>("api/changes/batch", { method: "POST", body: JSON.stringify({ changes: inputs }) }),
  removeChange: (id: number) => call<ChangesResponse>(`api/changes/${id}`, { method: "DELETE" }),
  clearChanges: () => call<ChangesResponse>("api/changes", { method: "DELETE" }),
  // The version of the list the user saw and confirmed: the server refuses if
  // the list has changed since.
  // `only`: the ids of the changes to apply; the server adds the ones they need.
  apply: (version: string, only?: number[]) =>
    call<ApplyResponse>("api/apply", { method: "POST", body: JSON.stringify({ version, ...(only ? { only } : {}) }) }),
  // Describe. Only makeDraft calls the AI provider.
  draftContext: (input: DraftContextRequest) => call<DraftContextResponse>("api/automation-drafts/context", { method: "POST", body: JSON.stringify(input) }),
  makeDraft: (input: DraftRequest) => call<DraftResponse>("api/automation-drafts", { method: "POST", body: JSON.stringify(input) }),
  automationDrafts: (refresh = false) => call<InstalledDraftsResponse>(`api/automation-drafts${refresh ? "?refresh=1" : ""}`, { cache: "no-store" }),
  // Go live: which automations Taxis made are live, and handing a room over or back.
  handover: (refresh = false) => call<HandoverResponse>(`api/handover${refresh ? "?refresh=1" : ""}`, { cache: "no-store" }),
  goLive: (automationId: string, standDown: string[], token: string) =>
    call<HandoverActionResponse>("api/handover", { method: "POST", body: JSON.stringify({ action: "go-live", automationId, standDown, token }) }),
  handBack: (automationId: string) =>
    call<HandoverActionResponse>("api/handover", { method: "POST", body: JSON.stringify({ action: "hand-back", automationId }) }),
};

/** A control the user pressed. `needsConfirm`: ask, then send again with `confirmed: true`. */
export const control = (request: ControlRequest) => call<ControlResponse>("api/control", { method: "POST", body: JSON.stringify(request) });
