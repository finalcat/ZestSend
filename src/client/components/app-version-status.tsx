import { RiRefreshLine } from "@remixicon/react";
import { appVersion, useAppVersion } from "../lib/app-version";
import { cn } from "../lib/utils";

const versionCopy = {
  en: { version: "Version", available: "New version available", refresh: "Refresh page" },
  zh: { version: "版本", available: "发现新版本", refresh: "刷新页面" },
};

type AppVersionStatusProps = {
  className?: string;
  locale: keyof typeof versionCopy;
};

export function AppVersionStatus({ className, locale }: AppVersionStatusProps) {
  const copy = versionCopy[locale];
  const { updateAvailable } = useAppVersion();

  return (
    <div className={cn("flex min-w-0 flex-wrap items-center text-xs", updateAvailable && "gap-x-3 gap-y-1", className)}>
      <span className="whitespace-nowrap text-[var(--zest-ink-strong)] opacity-75" data-app-version={appVersion.label}>
        {copy.version} <span className="font-medium tabular-nums">{appVersion.label}</span>
      </span>
      <div className={cn("inline-flex flex-wrap items-center gap-x-2", updateAvailable && "text-[var(--zest-chip-info-fg)]")}>
        <span role="status">{updateAvailable ? copy.available : null}</span>
        {updateAvailable ? (
          <button
            className="inline-flex min-h-8 items-center gap-1 whitespace-nowrap rounded-lg bg-[var(--zest-chip-info-bg)] px-2 font-semibold transition-colors hover:text-[var(--zest-ink-strong)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-current"
            onClick={() => window.location.reload()}
            type="button"
          >
            <RiRefreshLine aria-hidden="true" className="size-3.5" />
            {copy.refresh}
          </button>
        ) : null}
      </div>
    </div>
  );
}
