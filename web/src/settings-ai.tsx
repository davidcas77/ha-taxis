import { useState } from "react";
import { AiAdminPanel } from "./ai-admin.tsx";
import { AiSection } from "./ai.tsx";
import { HomeAnalysisSettings } from "./home-analysis.tsx";
import { HomeObserverSettings } from "./home-observer.tsx";
import { JevSection } from "./jev.tsx";

export function AiSettings({ focusJev }: { focusJev: boolean }) {
  const [jevVersion, setJevVersion] = useState(0);
  return (
    <>
      <AiAdminPanel />
      <AiSection />
      <HomeAnalysisSettings />
      <HomeObserverSettings jevVersion={jevVersion} />
      <JevSection focus={focusJev} onSettingsSaved={() => setJevVersion((value) => value + 1)} />
    </>
  );
}
