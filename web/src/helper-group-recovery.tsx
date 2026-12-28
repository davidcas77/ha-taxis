import { useId, useMemo, useState, type ReactNode } from "react";
import { helperKind } from "../../shared/helper-kind.ts";
import { areaSpace } from "../../shared/spaces.ts";
import type { EntityItem, Hierarchy } from "../../shared/types.ts";
import type { HelperMember } from "./helper-evidence-data.ts";
import { OpenHomeAssistantHelpers } from "./helper-evidence-link.tsx";
import { groupRecovery, hasRecoveryConflict } from "./helper-group-recovery-data.ts";
import { useTaxis, type Route } from "./state.tsx";
import { Button, inputClass } from "./ui.tsx";

type Props = { h: Hierarchy; group: EntityItem; members: readonly HelperMember[]; go: (route: Route) => void; children: ReactNode };

export function HelperGroupRecovery({ h, group, members, go, children }: Props) {
  const { inventory, inventoryLoaded } = useTaxis();
  const problems = useMemo(() => (inventoryLoaded ? groupRecovery(h, group, members, inventory) : []), [h, group, members, inventory, inventoryLoaded]);
  // Keep a checked replacement tied to the exact observed membership and
  // candidate IDs. A refresh that changes its evidence needs a new review.
  const revision = JSON.stringify([group.entityId, group.areaId, group.members, problems.map(({ options }) => options.map(({ entityId }) => entityId))]);
  return (
    <RecoveryDraft key={revision} h={h} group={group} members={members} problems={problems} go={go}>
      {children}
    </RecoveryDraft>
  );
}

function RecoveryDraft({ h, group, members, problems, go, children }: Props & { problems: ReturnType<typeof groupRecovery> }) {
  const { changes, inventoryLoaded, generalLoaded, generalSaving, reviewChanges, directEditingAvailable, loading, error, busy, propose } = useTaxis();
  const heading = useId();
  const [picked, setPicked] = useState<Record<string, string>>({});
  const [verified, setVerified] = useState(false);
  const chosen = new Map(
    problems.flatMap(({ member, options }) => {
      const replacement = options.find(({ entityId }) => entityId === picked[member.id]);
      return replacement ? [[member.id, replacement.entityId] as const] : [];
    }),
  );
  const after = group.members.map((id) => chosen.get(id) ?? id);
  const scope = group.areaId ? areaSpace(h, group.areaId, changes) : null;
  const stillMissing = members.some(({ id, state }) => state === "Missing" && !chosen.has(id));
  const pending = changes.some((change) => change.kind === "helper" && change.targetId === group.entityId && "entities" in change.after);
  if (pending)
    return (
      <>
        <p className="text-muted">
          A membership change is awaiting review.{" "}
          <button className="text-accent hover:underline" type="button" onClick={() => go({ page: "changes" })}>
            Open Changes
          </button>
        </p>
        {children}
      </>
    );

  const manual = !group.inRegistry || !group.configEntryId || group.disabled || group.restored || scope?.kind !== "legacy";
  const editBlocked = manual || (!reviewChanges && !directEditingAvailable);
  const conflict = hasRecoveryConflict(h, changes, group, after);
  const invalidList = new Set(after).size !== after.length;
  const ready = chosen.size > 0 && !editBlocked && !conflict && !stillMissing && !invalidList;
  const canSubmit = ready && verified && generalLoaded && !generalSaving && !loading && !error && !busy;
  const area = group.areaId ? h.areas[group.areaId] : undefined;
  const hasOptions = problems.some(({ options }) => options.length > 0);
  const silent = members.filter(({ state }) => state !== "Reporting").length;
  if (!silent) return children;
  // A member Home Assistant no longer has is missing, not silent.
  const gone = members.filter(({ state }) => state === "Missing").length;
  const wrong = gone === silent ? "missing" : gone ? "missing or not responding" : null;
  const noun = helperKind(group).members ?? { one: "member", many: "members" };

  const review = async () => {
    if (!canSubmit) return;
    const success = await propose({ kind: "helper", op: "update", targetId: group.entityId, fields: { entities: after } });
    if (success && reviewChanges) go({ page: "changes" });
  };
  const memberList = (label: string, ids: string[]) => (
    <div className="min-w-0">
      <h4 className="font-medium">{label}</h4>
      <ul className="mt-1 grid gap-1">
        {ids.map((id, index) => (
          <li key={`${id}:${index}`} className="wrap-anywhere">
            {h.entities[id] && <span className="block">{h.entities[id].name}</span>}
            <code className="text-[11px] text-muted">{id}</code>
          </li>
        ))}
      </ul>
    </div>
  );
  return (
    <section aria-labelledby={heading} className="grid min-w-0 gap-2 rounded-md border border-line bg-sunken p-2.5">
      <h3 id={heading} className="text-sm font-semibold">
        {silent === 1
          ? `1 ${noun.one} in this group ${wrong ? `is ${wrong}` : "isn't responding"}`
          : `${silent} ${noun.many} in this group ${wrong ? `are ${wrong}` : "aren't responding"}`}
      </h3>
      {members.some(({ state }) => state === "Missing") && (
        <p>A missing input ID is absent from Home Assistant's registry and states. Check whether the entity was renamed or removed.</p>
      )}
      {members.some(({ entity, state }) => state === "Unavailable" || entity?.restored) && (
        <p>An unavailable or restored input still has an entity record. Check its device and integration before replacing it.</p>
      )}
      {members.some(({ entity, state }) => state === "Disabled" || (state === "No usable state" && !entity?.restored)) && (
        <p>Check why a disabled input or an input without a usable state has stopped reporting.</p>
      )}
      {!inventoryLoaded ? (
        <p role="status" className="text-muted">
          Checking the area's inventory…
        </p>
      ) : hasOptions ? (
        <>
          <p className="wrap-anywhere text-muted">Options match the reported signal in {area?.name}. Confirm the physical coverage before choosing one.</p>
          {problems.map(({ member, options }) =>
            options.length > 0 ? (
              <label key={member.id} className="grid min-w-0 gap-1">
                <span className="wrap-anywhere font-medium">
                  Replace {member.entity?.name ?? member.id}
                  {member.entity && <code className="ml-1 text-[11px] font-normal text-muted">{member.id}</code>}
                </span>
                <select
                  className={inputClass}
                  value={chosen.get(member.id) ?? ""}
                  disabled={busy}
                  onChange={(event) => {
                    setPicked({ ...picked, [member.id]: event.currentTarget.value });
                    setVerified(false);
                  }}
                >
                  <option value="">Choose a replacement</option>
                  {options.map((entity) => (
                    <option
                      key={entity.entityId}
                      value={entity.entityId}
                      disabled={[...chosen.values()].includes(entity.entityId) && chosen.get(member.id) !== entity.entityId}
                    >
                      {entity.name} · {entity.deviceClass ?? entity.domain} · {entity.state}
                    </option>
                  ))}
                </select>
              </label>
            ) : (
              <p key={member.id} className="wrap-anywhere text-muted">
                No matching replacement for <code>{member.id}</code>.
              </p>
            ),
          )}
        </>
      ) : (
        <p className="text-muted">
          No matching replacement can be identified from the reported area and signal. Confirm the source and its coverage in Home Assistant.
        </p>
      )}
      {chosen.size > 0 && (
        <>
          <section className="grid min-w-0 gap-2 sm:grid-cols-2" aria-label="Group membership preview">
            {memberList("Before", group.members)}
            {memberList("After", after)}
          </section>
          <p className="wrap-anywhere">
            Membership only for <code>{group.entityId}</code>. Keep its device class and hidden-member setting.
            {group.domain === "binary_sensor" && " Keep its current Any/All setting. Check that setting in Home Assistant."}
          </p>
          <p>
            After the edit, refresh the group and exercise the new and kept inputs. Confirm the group changes state and its related rules respond as expected.
          </p>
          <p>Check related rules below. A rule using this group will follow its new inputs.</p>
        </>
      )}
      {children}
      {chosen.size > 0 && (
        <>
          {stillMissing && <p className="text-warn">Choose a replacement for each missing input before continuing in Taxis.</p>}
          {invalidList && <p className="text-warn">The proposed list has duplicate inputs. Review the membership in Home Assistant.</p>}
          {conflict && <p className="text-warn">Review the pending group or input changes before planning this replacement.</p>}
          {ready && (
            <label className="flex items-start gap-2">
              <input
                type="checkbox"
                className="mt-0.5 shrink-0 accent-[var(--accent)]"
                checked={verified}
                onChange={(event) => setVerified(event.currentTarget.checked)}
              />
              I checked each replacement's physical coverage and saw it report the expected state.
            </label>
          )}
          {ready && (
            <Button className="justify-self-start" tone="primary" disabled={!canSubmit} onClick={() => void review()}>
              {reviewChanges ? "Add replacement to Changes" : "Preview replacement"}
            </Button>
          )}
        </>
      )}
      {editBlocked && scope?.kind === "space" && <p className="text-muted">Use the Home Assistant group editor for this Space's membership repair.</p>}
      {editBlocked && scope?.kind === "conflict" && <p className="text-muted">{scope.error}</p>}
      <p className="text-muted">{group.configEntryId ? <OpenHomeAssistantHelpers /> : "Check the group's YAML configuration in Home Assistant."}</p>
    </section>
  );
}
