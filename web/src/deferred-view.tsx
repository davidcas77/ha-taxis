import { Component, lazy, Suspense, useState, type ComponentType, type ReactNode } from "react";
import { Button } from "./ui.tsx";

type BoundaryProps = { label: string; retry: () => void; children: ReactNode };

class ViewBoundary extends Component<BoundaryProps, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    const { children, label, retry } = this.props;
    if (!this.state.failed) return children;
    return (
      <section role="alert" className="mx-3 my-3 grid justify-items-start gap-2 rounded-lg border border-line bg-surface p-3 text-sm">
        <p className="font-medium">Couldn’t open {label}.</p>
        <p className="text-muted">If Taxis was updated, reload the app to get the new files. Reloading clears open imports and unsaved edits.</p>
        <div className="flex flex-wrap gap-2">
          <Button onClick={retry}>Try again</Button>
          <Button onClick={() => window.location.reload()}>Reload app</Button>
        </div>
      </section>
    );
  }
}

export function deferredView<Props extends object>(label: string, load: () => Promise<ComponentType<Props>>) {
  const loadModule = async () => ({ default: await load() });
  const firstView = lazy(loadModule);
  return function DeferredView(props: Props) {
    const [{ View, attempt }, setView] = useState({ View: firstView, attempt: 0 });
    return (
      <ViewBoundary key={attempt} label={label} retry={() => setView({ View: lazy(loadModule), attempt: attempt + 1 })}>
        <Suspense
          fallback={
            <p role="status" className="p-4 text-sm text-muted">
              Loading {label}…
            </p>
          }
        >
          <View {...props} />
        </Suspense>
      </ViewBoundary>
    );
  };
}
