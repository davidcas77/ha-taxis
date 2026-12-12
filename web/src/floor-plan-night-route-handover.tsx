import { useState } from "react";
import {
  NIGHT_ROUTE_REPORT_SECONDS,
  nightRouteAutomationId,
  nightRouteFields,
  type NightRouteEntities,
  type NightRouteField,
} from "../../shared/night-route-review.ts";
import { nightRouteYaml, type NightRoutePolicy } from "./floor-plan-night-route-yaml.ts";
import { Button } from "./ui.tsx";

type Case = { label: string; result: string; reason: string };
const fields = Object.keys(nightRouteFields) as NightRouteField[];

function download(file: string, value: string, type: string) {
  const url = URL.createObjectURL(new Blob([value], { type }));
  const link = document.createElement("a");
  link.href = url;
  link.download = file;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function NightRouteHandover({
  title,
  links,
  policy,
  contactInverted,
  sun,
  cases,
  issues,
  controllers,
  expiresAt,
}: {
  title: string;
  links: NightRouteEntities;
  policy: NightRoutePolicy;
  contactInverted: boolean;
  sun: string;
  cases: Case[];
  issues: string[];
  controllers: string[];
  expiresAt: number;
}) {
  const [confirmed, setConfirmed] = useState(false);
  const [message, setMessage] = useState("");
  const fresh = () => Date.now() < expiresAt;
  const yamlCandidate = !issues.length && fresh() ? nightRouteYaml(links, policy, contactInverted) : null;
  const yaml = confirmed ? yamlCandidate : null;
  const checks = [
    `Motion must change from off to on within ${policy.windowSeconds} seconds of the contact changing to ${contactInverted ? "off" : "on"} (open).`,
    policy.allowAlreadyOpen
      ? `After that window, motion can qualify while the door stays open if the contact reported in the last ${NIGHT_ROUTE_REPORT_SECONDS / 60} minutes.`
      : "After the entry window, wait for the next door opening.",
    `${sun} must be below the horizon. Illuminance must be at least 0 and below ${policy.luxThreshold} lx, with a report from the last ${NIGHT_ROUTE_REPORT_SECONDS / 60} minutes.`,
    "The chosen main light, pause helper and strip must all be off. Unavailable inputs skip the action.",
    "The strip uses its Home Assistant turn-on defaults for brightness and color. The route has no turn-off action.",
  ];
  const notes =
    [
      `Night route review · ${title}`,
      ...fields.map((field) => `${nightRouteFields[field].label}: ${links[field] || "Unselected"}`),
      "",
      ...checks,
      ...(issues.length
        ? ["", "Review before preparing an automation", ...issues]
        : ["", "Home Assistant proposal starts disabled. Confirm indirect, external and physical controls before installing."]),
      ...(controllers.length ? ["", "Compare or reuse", ...controllers] : []),
      "",
      "Shadow test",
      ...cases.map(({ label, result, reason }) => `${label} — ${result}. ${reason}`),
    ].join("\n") + "\n";
  const copy = async (value: string, isYaml: boolean) => {
    if (isYaml && !fresh()) return setMessage("The controller check expired. Run Check existing rules again.");
    try {
      await navigator.clipboard.writeText(value);
      setMessage(isYaml ? "Copied YAML." : "Copied review notes.");
    } catch {
      setMessage(isYaml ? "Clipboard unavailable. Download the YAML file." : "Clipboard unavailable. Download the review notes.");
    }
  };

  return (
    <section aria-label="Night route handover" className="grid min-w-0 gap-2 rounded-md border border-line p-2.5 text-xs">
      <h3 className="font-semibold">Night route handover</h3>
      <p className="wrap-anywhere font-medium">{title}</p>
      <ul className="list-disc space-y-1 pl-4 text-muted">
        {checks.map((check) => (
          <li key={check}>{check}</li>
        ))}
      </ul>
      {issues.length > 0 && (
        <ul className="list-disc space-y-1 pl-4 text-warn">
          {issues.map((issue) => (
            <li key={issue}>{issue}</li>
          ))}
        </ul>
      )}
      {!issues.length && !yamlCandidate && <p className="text-warn">Refresh the route check and verify the selected entity IDs.</p>}
      {yamlCandidate && (
        <label className="flex items-start gap-2">
          <input type="checkbox" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} />I checked the strip’s other controls, including
          button assignments and external or physical controls, and confirmed the selected pause and main light.
        </label>
      )}
      {yaml && (
        <>
          <details className="min-w-0 rounded-md border border-line p-2">
            <summary className="cursor-pointer font-medium">Home Assistant YAML · starts disabled</summary>
            <pre className="mt-2 max-h-80 overflow-auto p-1 text-[11px]">{yaml}</pre>
          </details>
          <p className="text-muted">Give this draft to the Home Assistant owner. Check the configuration and confirm it is disabled when first loaded.</p>
          <div className="flex flex-wrap gap-2">
            <Button onClick={() => void copy(yaml, true)}>Copy YAML</Button>
            <Button
              onClick={() => {
                if (!fresh()) return setMessage("The controller check expired. Run Check existing rules again.");
                download(`${nightRouteAutomationId(links.strip)}.yaml`, yaml, "application/yaml");
              }}
            >
              Download YAML
            </Button>
          </div>
        </>
      )}
      <div className="flex flex-wrap gap-2">
        <Button onClick={() => void copy(notes, false)}>Copy review notes</Button>
        <Button onClick={() => download("night-route-review.txt", notes, "text/plain;charset=utf-8")}>Download review notes</Button>
      </div>
      {message && (
        <p role="status" className="text-muted">
          {message}
        </p>
      )}
    </section>
  );
}
