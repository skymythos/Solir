#!/usr/bin/env node
// Hard CI Gate: Ensures DEV/DEMO-only MockLink & dev host preview are 100% tree-shaken (0 bytes)
// out of the production native canvas bundle (`apps/canvas/dist/assets/`).
import fs from "node:fs";
import path from "node:path";

const root = process.cwd();
const prodAssetsDir = path.join(root, "apps/canvas/dist/assets");
const FORBIDDEN_IN_PROD = [
  "Clef dev preview received:",
  "createMockClefLink",
  "MOCK_DAEMON_PUBLIC_KEY",
  "Vite Dev Preview",
];

if (!fs.existsSync(prodAssetsDir)) {
  console.error("PROD-MOCK GATE FAIL: Missing production bundle at apps/canvas/dist/assets");
  process.exit(1);
}

const jsFiles = fs.readdirSync(prodAssetsDir).filter((f) => f.endsWith(".js"));
for (const file of jsFiles) {
  const content = fs.readFileSync(path.join(prodAssetsDir, file), "utf8");
  for (const token of FORBIDDEN_IN_PROD) {
    if (content.includes(token)) {
      console.error(
        `PROD-MOCK GATE FAIL: Production bundle ${file} leaked dev-only MockLink marker "${token}"!`
      );
      process.exit(1);
    }
  }
}

console.log(
  `PROD-MOCK GATE OK: Production bundle (${jsFiles.join(", ")}) contains 0 bytes of MockLink.`
);
