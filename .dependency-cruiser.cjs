/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    {
      name: "stave-values-are-independent",
      severity: "error",
      from: { path: "^packages/stave/src/types/" },
      to: { path: "^packages/stave/src/(?!types/)" },
    },
    {
      name: "stave-intents-are-independent-of-state",
      severity: "error",
      from: { path: "^packages/stave/src/intents/" },
      to: { path: "^packages/stave/src/(state|controllers|di)/" },
    },
    {
      name: "stave-state-owns-no-dispatch",
      severity: "error",
      from: { path: "^packages/stave/src/state/" },
      to: { path: "^packages/stave/src/(intents|controllers|di)/" },
    },
    {
      name: "stave-controllers-use-intent-types-only",
      severity: "error",
      from: { path: "^packages/stave/src/controllers/" },
      to: { path: "^packages/stave/src/intents/", dependencyTypesNot: ["type-only", "type-import"] },
    },
    {
      name: "stave-store-construction-stays-in-composition",
      severity: "error",
      from: { path: "^packages/stave/src/(controllers|clef)/" },
      to: { path: "^packages/stave/src/state/(store|sessionViewBinding)[.]ts$" },
    },
    {
      name: "stave-controllers-do-not-import-composition",
      severity: "error",
      from: { path: "^packages/stave/src/controllers/" },
      to: { path: "^packages/stave/src/di/" },
    },
    {
      name: "inv01-no-ui-react-to-apps",
      comment: "INV-01: packages/ui-react must never import from apps/*",
      severity: "error",
      from: { path: "^packages/ui-react" },
      to: { path: "^apps/" },
    },
    {
      name: "inv01-no-stave-to-ui-or-react",
      comment: "INV-01: packages/stave is framework-agnostic and must not import React or packages/ui-react",
      severity: "error",
      from: { path: "^packages/stave/src" },
      to: { path: "^(packages/ui-react|apps/|node_modules/react)" },
    },
    {
      name: "inv01-no-protocol-or-native-spec-upward",
      comment: "INV-01/INV-03: leaf specs (protocol, native-spec, i18n) cannot import stave, ui-react, or apps",
      severity: "error",
      from: { path: "^packages/(protocol|native-spec|i18n)/src" },
      to: { path: "^(packages/(stave|ui-react)|apps/)" },
    },
    {
      name: "inv01-no-circular",
      comment: "INV-01: strict unidirectional DAG with zero circular dependencies",
      severity: "error",
      from: { path: "^(packages|apps)/", pathNot: "^packages/protocol/src/generated/" },
      to: { circular: true, pathNot: "^packages/protocol/src/generated/" },
    },
    {
      name: "inv01-no-native-bridge-in-ui-react",
      comment: "INV-01: packages/ui-react cannot depend directly on @tauri-apps or electron",
      severity: "error",
      from: { path: "^packages/ui-react/src" },
      to: { path: "(@tauri-apps|electron)" },
    },
  ],
  options: {
    doNotFollow: {
      path: "node_modules",
    },
    tsPreCompilationDeps: true,
    enhancedResolveOptions: {
      exportsFields: ["exports"],
      conditionNames: ["import", "require", "node", "default"],
    },
  },
};
