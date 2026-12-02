import { cloudflare } from "@cloudflare/vite-plugin";
import react from "@vitejs/plugin-react";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath, URL } from "node:url";
import { defineConfig, type Plugin } from "vite";
import { excalidrawArtBrushPlugin } from "./excalidraw-art-brush-plugin.ts";

function readGitCommit(): string | undefined {
  const workersCommit = process.env.WORKERS_CI_COMMIT_SHA?.trim().toLowerCase();
  if (workersCommit && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(workersCommit)) return workersCommit;
  if (!existsSync(new URL("./.git", import.meta.url))) return undefined;

  try {
    return execFileSync("git", ["rev-parse", "--verify", "HEAD"], {
      cwd: fileURLToPath(new URL(".", import.meta.url)),
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return undefined;
  }
}

function appVersionPlugin(): Plugin {
  const moduleId = "virtual:zestsend-version";
  const resolvedModuleId = `\0${moduleId}`;
  const commit = readGitCommit();
  const metadata = JSON.stringify({ id: commit ?? "unknown", label: commit?.slice(0, 7) ?? "—" });

  return {
    name: "zestsend-version",
    resolveId(source) {
      if (source === moduleId) return resolvedModuleId;
    },
    load(source) {
      if (source === resolvedModuleId) return `export const appVersion = ${metadata};`;
    },
    generateBundle() {
      if (this.environment.name === "client") {
        this.emitFile({ type: "asset", fileName: "version.json", source: metadata });
      }
    },
  };
}

export default defineConfig({
  plugins: [react(), cloudflare(), appVersionPlugin(), excalidrawArtBrushPlugin()],
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src/client", import.meta.url)),
    },
  },
});
