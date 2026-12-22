import assert from "node:assert/strict";
import stave from "./oxlint-stave-plugin.mjs";
import { parseCatalog, webAudit } from "./check-i18n-web.mjs";
import { auditNativeUsage } from "./i18n-keys.mjs";

function nativeErrors(retired, active = ["current"]) {
  const errors = [];
  const catalog = { current: "Current", legacy: "Legacy" };
  auditNativeUsage(catalog, ["current", "legacy", "missing"], retired, (key) => active.includes(key), errors);
  return errors;
}

assert.deepEqual(nativeErrors({ legacy: 1 }), []);
assert.match(nativeErrors({ legacy: 0 }).join(), /Invalid retired native slot/);
assert.match(nativeErrors({ legacy: 1, missing: 2 }).join(), /Invalid retired native slot/);
assert.match(nativeErrors({ legacy: 1 }, ["current", "legacy"]).join(), /still referenced/);
assert.match(nativeErrors({}).join(), /Dead native.json key/);

function catalogErrors(text, locale = "en-US") {
  const errors = [];
  parseCatalog(locale + "/web.json", text, errors);
  return errors;
}

const han = String.fromCodePoint(0x20000);
assert.deepEqual(catalogErrors('{"title":"' + han + '"}', "zh-CN"), []);
assert.match(catalogErrors('{"title":"\\ud840\\udc00"}').join(), /Han/);
assert.match(catalogErrors('{"title":"\\ud83d\\udd25"}', "zh-CN").join(), /Lucide/);
assert.match(catalogErrors('{"title":"A","\\u0074itle":"B"}').join(), /Duplicate/);
assert.match(catalogErrors('{"title":"{bad}"}').join(), /Malformed/);
assert.throws(() => catalogErrors('{"title":"   "}'), /nonempty/);

function audit(source) {
  const errors = [];
  const check = webAudit({ web: { title: "Open {{name}} {{name}}", button: "Send" }, native: { button: "Native" } }, errors);
  check.collect("fixture.tsx", source);
  check.finish();
  return errors.join("\n");
}

const alias = "const {t: tr}=useI18n();";
assert.equal(audit(alias + 'tr("title",{name}); const choice="button"; tr(choice);'), "");
assert.equal(audit('props.t("title",params); graph.i18n.t("web:button");'), "");
assert.match(audit(alias + 'tr("title");'), /Placeholder mismatch/);
assert.match(audit('t("title",{name,extra});'), /Placeholder mismatch/);
assert.match(audit('t("missing");'), /Unknown translation/);
assert.match(audit('t("group." + key);'), /Enumerate/);
assert.match(audit('function Native(){const {t}=useTranslation("native");t("button");}'), /Unused web.json key button/);
assert.match(audit('const x="\\u4e00";'), /Han/);
assert.match(audit('<p title="' + han + '" />'), /Han/);
assert.match(audit('<span>\u{1f525}</span>'), /Lucide/);
assert.match(audit("const x = \x60win \\u{1f3c6} \x24{n}\x60;"), /Lucide/);
assert.match(audit('<p title="&#x4e00;" />'), /Han/);
assert.match(audit('<p>&#128293;</p>'), /Lucide/);

const pluginErrors = [];
const pluginAudit = webAudit({ web: { title: "Title", hint: "Hint", legacy: "Unused", dynamic: "Open {{name}}" } }, pluginErrors);
pluginAudit.collectPluginFields("catalog.go", '  LabelKey:  "title",\nDescriptionKey: "hint",\nKey: "legacy",\nLabelKey: "unknown",\nLabelKey: "dynamic",');
pluginAudit.finish();
assert.deepEqual(pluginErrors, [
  "[Web] catalog.go Unknown translation unknown",
  "[Web] catalog.go Unexpected placeholder for dynamic",
  "[Gate 2] Unused web.json key legacy",
]);

const reports = [];
const jsx = stave.rules["no-hardcoded-ui-copy"].create({ report: (item) => reports.push(item.messageId) });
function attribute(name, part) {
  const expression = { type: "TemplateLiteral", quasis: [{ value: { cooked: part } }] };
  jsx.JSXAttribute({ name: { name }, value: { type: "JSXExpressionContainer", expression } });
}
attribute("aria-label", "Remove ");
attribute("title", " default model");
attribute("className", "some-class");
attribute("aria-label", " · ");
jsx.JSXExpressionContainer({ parent: { type: "JSXElement" }, expression: { type: "Literal", value: "Local" } });
assert.deepEqual(reports, ["hardcodedCopy", "hardcodedCopy", "hardcodedCopy"]);
console.log("I18N SELF-TEST OK: catalogues, typed references, aliases, interpolation and UI copy.");
