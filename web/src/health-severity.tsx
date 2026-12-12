import { AlertTriangle, Info, OctagonAlert } from "lucide-react";
import { SEVERITY_LABEL, type Severity } from "../../shared/health/types.ts";
import { Badge, toneOfSeverity } from "./ui.tsx";

const ICON = { error: OctagonAlert, warning: AlertTriangle, info: Info } as const;

export function SeverityBadge({ severity }: { severity: Severity }) {
  const Icon = ICON[severity];
  return (
    <Badge tone={toneOfSeverity(severity)} icon={<Icon className="size-3" aria-hidden />}>
      {SEVERITY_LABEL[severity]}
    </Badge>
  );
}
