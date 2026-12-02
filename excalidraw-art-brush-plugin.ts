import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { normalizePath, type Plugin } from "vite";

const sdkPackage = "@excalidraw/excalidraw";
const sdkVersion = "0.18.1";
const rendererImport = "virtual:zestsend-art-brush-renderer";
const rendererUrl = "/src/client/lib/art-brush.ts";
const rendererFile = normalizePath(fileURLToPath(new URL("./src/client/lib/art-brush.ts", import.meta.url)));

const devFreedraw = 'case "freedraw": {\n      context.save();\n      context.fillStyle = element.strokeColor;\n      const path = getFreeDrawPath2D(element);';
const prodFreedraw = 'case"freedraw":{n.save(),n.fillStyle=e.strokeColor;let i=Bm(e),a=he.get(e);';

const nativeRenderers = [
  {
    file: "dev/chunk-4FTI6OG3.js",
    branch: devFreedraw,
    casePrefix: 'case "freedraw": {\n',
    dispatch: "      if (renderZestSendArtBrush(context, element)) break;\n",
  },
  {
    file: "prod/chunk-K2UTITRG.js",
    branch: prodFreedraw,
    casePrefix: 'case"freedraw":{',
    dispatch: "if(renderZestSendArtBrush(n,e))break;",
  },
] as const;

const embedValidation = [
  {
    file: "dev/index.js",
    branch: "if (!this.embedsValidationStatus.has(element.id)) {",
    replacement: `this.zestValidatedEmbedLinks ??= new Map();
          if (this.zestValidatedEmbedLinks.get(element.id) !== element.link) {
            this.zestValidatedEmbedLinks.set(element.id, element.link);`,
  },
  {
    file: "prod/index.js",
    branch: "if(t.add(n.id),!this.embedsValidationStatus.has(n.id)){",
    replacement: "if(t.add(n.id),this.zestValidatedEmbedLinks??=new Map(),this.zestValidatedEmbedLinks.get(n.id)!==n.link){this.zestValidatedEmbedLinks.set(n.id,n.link);",
  },
] as const;

function branchIndex(code: string, { branch, file }: { branch: string; file: string }): number {
  const index = code.indexOf(branch);
  if (index === -1 || index !== code.lastIndexOf(branch)) {
    throw new Error(`Cannot locate the expected Excalidraw ${sdkVersion} code in ${file}. Update the Excalidraw integration with the SDK.`);
  }
  return index;
}

function patchExcalidraw(code: string, id: string): string | undefined {
  const path = normalizePath(id.split("?", 1)[0]!);
  const validation = embedValidation.find(({ file }) => path.endsWith(`/node_modules/${sdkPackage}/dist/${file}`));
  if (validation) {
    // A drawn frame can receive its link later, locally or from a peer.
    const position = branchIndex(code, validation);
    return code.slice(0, position) + validation.replacement + code.slice(position + validation.branch.length);
  }
  const renderer = nativeRenderers.find(({ file }) => path.endsWith(`/node_modules/${sdkPackage}/dist/${file}`));
  if (!renderer) return;

  // Excalidraw still handles layer order, transforms, element caching and final opacity.
  const position = branchIndex(code, renderer) + renderer.casePrefix.length;
  const source = `import { renderArtBrushElement as renderZestSendArtBrush } from "${rendererImport}";\n`;
  return source + code.slice(0, position) + renderer.dispatch + code.slice(position);
}

export function excalidrawArtBrushPlugin(): Plugin {
  return {
    name: "zestsend:excalidraw-art-brush",
    enforce: "pre",
    applyToEnvironment: (environment) => environment.name === "client",
    configResolved({ root }) {
      const entry = createRequire(join(root, "package.json")).resolve(sdkPackage);
      const sdkRoot = dirname(dirname(dirname(entry)));
      const info = JSON.parse(readFileSync(join(sdkRoot, "package.json"), "utf8")) as { version: string };
      if (info.version !== sdkVersion) {
        throw new Error(`The canvas integration requires Excalidraw ${sdkVersion}, found ${info.version}.`);
      }
      for (const patch of [...nativeRenderers, ...embedValidation]) {
        branchIndex(readFileSync(join(sdkRoot, "dist", patch.file), "utf8"), patch);
      }
    },
    configEnvironment(name) {
      if (name !== "client") return;

      return {
        optimizeDeps: {
          rolldownOptions: {
            plugins: [{
              name: "zestsend:excalidraw-canvas-dependency",
              // The app owns this source module, including dev hot updates.
              resolveId: (id: string) => id === rendererImport ? { id: rendererUrl, external: true } : undefined,
              transform: patchExcalidraw,
            }],
          },
        },
      };
    },
    resolveId: (id) => id === rendererImport ? rendererFile : undefined,
    transform: patchExcalidraw,
  };
}
