import { useEffect, useState } from "react";
import { appVersion } from "virtual:zestsend-version";

export { appVersion };

const CHECK_INTERVAL_MS = 60_000;
const CHECK_COOLDOWN_MS = 5_000;
const REQUEST_TIMEOUT_MS = 10_000;

function readVersionId(version: unknown): string | null {
  if (version === null || typeof version !== "object"
    || !("id" in version) || typeof version.id !== "string" || !version.id.trim()
    || !("label" in version) || typeof version.label !== "string" || !version.label.trim()) return null;
  return version.id;
}

export function useAppVersion() {
  const [updateAvailable, setUpdateAvailable] = useState(false);

  useEffect(() => {
    if (import.meta.env.DEV) return;

    let pending: AbortController | undefined;
    let lastCheckAt = -Infinity;

    async function checkVersion(afterReconnect = false) {
      if (pending || document.visibilityState === "hidden" || !navigator.onLine) return;
      const now = Date.now();
      if (!afterReconnect && now - lastCheckAt < CHECK_COOLDOWN_MS) return;

      lastCheckAt = now;
      const request = new AbortController();
      pending = request;
      const timeout = window.setTimeout(() => request.abort(), REQUEST_TIMEOUT_MS);

      try {
        const response = await fetch("/version.json", { cache: "no-store", signal: request.signal });
        if (!response.ok) return;
        const versionId = readVersionId(await response.json());
        if (!request.signal.aborted && versionId !== null) {
          setUpdateAvailable(versionId !== appVersion.id);
        }
      } catch {
        // Keep the current page usable if the version endpoint is unavailable.
      } finally {
        window.clearTimeout(timeout);
        pending = undefined;
      }
    }

    const check = () => void checkVersion();
    const reconnect = () => void checkVersion(true);

    check();
    const timer = window.setInterval(check, CHECK_INTERVAL_MS);
    document.addEventListener("visibilitychange", check);
    window.addEventListener("focus", check);
    window.addEventListener("pageshow", check);
    window.addEventListener("online", reconnect);

    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", check);
      window.removeEventListener("focus", check);
      window.removeEventListener("pageshow", check);
      window.removeEventListener("online", reconnect);
      pending?.abort();
    };
  }, []);

  return { updateAvailable };
}
