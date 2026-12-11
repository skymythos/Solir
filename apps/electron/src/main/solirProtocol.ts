import fs from "node:fs";
import { protocol } from "electron";
import {
  resolveSolirAssetPath,
  SOLIR_APP_HOST,
  SOLIR_ENTRY_URL,
  SOLIR_SCHEME,
  type ResolvedSolirAsset,
} from "./solirProtocolResolver";

export { resolveSolirAssetPath, SOLIR_APP_HOST, SOLIR_ENTRY_URL, SOLIR_SCHEME };
export type { ResolvedSolirAsset };

export function registerSolirPrivilegedScheme(): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: SOLIR_SCHEME,
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: true,
        corsEnabled: true,
        stream: true,
      },
    },
  ]);
}

export function mountSolirProtocolHandler(assetRootDir: string): void {
  protocol.handle(SOLIR_SCHEME, async (request) => {
    const resolved = resolveSolirAssetPath(request.url, assetRootDir);
    if (resolved === null) {
      return new Response("Not Found", {
        status: 404,
        headers: { "content-type": "text/plain; charset=utf-8" },
      });
    }
    const bytes = await fs.promises.readFile(resolved.filePath);
    return new Response(bytes, {
      status: 200,
      headers: {
        "content-type": resolved.mimeType,
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
      },
    });
  });
}
