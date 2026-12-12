export function OpenHomeAssistantHelpers() {
  const ingress = typeof window !== "undefined" && window.location.pathname.startsWith("/api/hassio_ingress/");
  return ingress ? (
    <a className="text-accent hover:underline" href="/config/helpers" target="_blank" rel="noreferrer">
      Open Helpers in Home Assistant
    </a>
  ) : (
    <span>Home Assistant → Settings → Devices &amp; services → Helpers</span>
  );
}
