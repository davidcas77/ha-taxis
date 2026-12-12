import { useState } from "react";
import type { Change, EntityItem, Hierarchy } from "../../shared/types.ts";
import { OpenHomeAssistantHelpers } from "./helper-evidence-link.tsx";
import { templateInputIds, templateInputStates } from "./helper-template-inputs-data.ts";
import { Button, inputClass } from "./ui.tsx";

const MAX_TEMPLATE_LENGTH = 32_000;

export function HelperTemplateInputs({
  h,
  changes,
  hasHelperSettings,
  inspect,
}: {
  h: Hierarchy;
  changes: readonly Change[];
  hasHelperSettings: boolean;
  inspect: (item: EntityItem) => void;
}) {
  const [result, setResult] = useState<{ ids: string[] } | { error: string } | null>(null);
  const inputs = result && "ids" in result ? templateInputStates(h, result.ids, changes) : [];
  return (
    <details className="min-w-0 rounded-md border border-line bg-sunken p-2.5">
      <summary className="cursor-pointer font-semibold">Check template inputs</summary>
      <div className="mt-2 grid min-w-0 gap-2">
        <p>A missing input can make an “is on” test false. A helper can show Off or Away while its source is missing.</p>
        <p className="text-muted">
          {hasHelperSettings ? (
            <>
              <OpenHomeAssistantHelpers />. Select the helper, then settings → Template options → State.
            </>
          ) : (
            "Copy the State template from its Home Assistant configuration."
          )}
        </p>
        <form
          className="grid min-w-0 gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            const form = event.currentTarget;
            const pasted = String(new FormData(form).get("template") ?? "");
            if (!pasted.trim()) return;
            form.reset();
            setResult(pasted.length > MAX_TEMPLATE_LENGTH ? { error: "Paste a State template under 32,000 characters." } : { ids: templateInputIds(pasted) });
          }}
        >
          <label className="grid min-w-0 gap-1 font-medium">
            Paste the State template
            <textarea name="template" className={inputClass} rows={3} spellCheck={false} autoComplete="off" autoCorrect="off" autoCapitalize="off" required />
          </label>
          <Button type="submit" className="justify-self-start">
            Check pasted template
          </Button>
        </form>
        <p className="text-muted">
          Taxis checks common literal state lookups against its current entity snapshot. The text is cleared after checking and stays in this tab. Review
          dynamic IDs and indirect sources in Home Assistant.
        </p>
        {result && (
          <div role="status" className="min-w-0">
            {"error" in result ? (
              <p className="text-warn">{result.error}</p>
            ) : inputs.length === 0 ? (
              <p>No literal state lookups recognized.</p>
            ) : (
              <ul className="grid gap-1">
                {inputs.map(({ id, entity, label, reporting }) => (
                  <li key={id} className="wrap-anywhere">
                    {entity ? (
                      <button type="button" className="text-left font-medium text-accent hover:underline" onClick={() => inspect(entity)}>
                        <code>{id}</code>
                      </button>
                    ) : (
                      <code>{id}</code>
                    )}
                    <span className={reporting ? "text-muted" : "text-warn"}> · {label}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>
    </details>
  );
}
