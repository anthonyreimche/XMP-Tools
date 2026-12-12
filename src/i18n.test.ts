// XMP Tools in the interface's language (Safelight 3.2.11, #326). Its text is
// keyed by the English: the sidecar warning and a damaged preset's reason are
// read through api.i18n, and what it registers (its settings page, the preset
// importer) Safelight translates under the same keys. Every locale file
// translates every key the extension shows; en.json holds only the English
// plural forms.
// Run with: node --experimental-strip-types src/i18n.test.ts

import { readdirSync, readFileSync } from "node:fs";
import { activate } from "./index.ts";
import { fakeI18n, type Message } from "./fake-i18n.ts";
import type {
  CatalogHooksContribution,
  CatalogPhoto,
  NoticeOptions,
  PresetImporterContribution,
  SafelightAPI,
  SettingsContribution,
} from "./safelight";

let passed = true;
const check = (name: string, cond: boolean) => {
  if (cond) console.log(`  ✓ ${name}`);
  else {
    console.log(`  ✗ ${name}`);
    passed = false;
  }
};

const manifest: { name: string; minAppVersion: string; languages: { available: string[] } } = JSON.parse(
  readFileSync(new URL("../safelight.json", import.meta.url), "utf8"),
);
const locale = (code: string): Record<string, Message> =>
  JSON.parse(readFileSync(new URL(`../locales/${code}.json`, import.meta.url), "utf8"));
const forms = (message: Message): string[] =>
  typeof message === "string" ? [message] : Object.values(message).filter((form) => form !== undefined);
const placeholders = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join();

// A folder whose sidecars can't be written, so every write fails.
const READ_ONLY = {
  async *keys() {},
  async getFileHandle() {
    throw new DOMException("read-only", "NoModificationAllowedError");
  },
} as unknown as FileSystemDirectoryHandle;

const photo = (id: string): CatalogPhoto => ({
  id,
  filename: `${id}.NEF`,
  directoryHandle: READ_ONLY,
  fileHandle: { name: `${id}.NEF` } as FileSystemFileHandle,
  rating: 3,
  colorLabel: "none",
  flag: "none",
  keywords: [],
});

const DAMAGED_PRESET = new File(
  ['<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF><rdf:Description xmlns:crs="http://ns.adobe.com/camera-raw-settings/1.0/" crs:Exposure2012="+1">'],
  "malformed.xmp",
);

/** Activates XMP Tools with writing on, in `language`, and drives what it
 *  shows: a failing sidecar write and a damaged preset. */
async function run(language: string, messages: Readonly<Record<string, Message>>) {
  const { i18n, asked } = fakeI18n(language, messages);
  const settings: SettingsContribution[] = [];
  const notices: NoticeOptions[] = [];
  let hooks: CatalogHooksContribution | undefined;
  let importer: PresetImporterContribution | undefined;
  const api = {
    version: 1,
    extensionId: "com.safelight.xmp-tools",
    i18n,
    registerSettings: (c: SettingsContribution) => void settings.push(c),
    registerCatalogHooks: (c: CatalogHooksContribution) => void (hooks = c),
    registerPresetImporter: (c: PresetImporterContribution) => void (importer = c),
    settings: {
      get: <T,>(key: string, fallback: T) => (key === "writeXmpSidecars" ? (true as T) : fallback),
      set() {},
      onChange: () => () => {},
    },
    ui: {
      notify(notice: string | NoticeOptions) {
        const shown = typeof notice === "string" ? { message: notice } : { ...notice };
        notices.push(shown);
        return { update: (next: Partial<NoticeOptions>) => Object.assign(shown, next), close() {} };
      },
    },
  } satisfies SafelightAPI;
  activate(api);
  if (!hooks || !importer) throw new Error("XMP Tools registered no hooks or importer");
  await hooks.onMetadataChange?.({ photos: [photo("a")], getEditState: async () => null });
  const deadline = performance.now() + 5000;
  while (notices.length === 0 && performance.now() < deadline) await new Promise((r) => setTimeout(r, 5));
  let reason = "";
  try {
    await importer.parse(DAMAGED_PRESET);
  } catch (e) {
    reason = e instanceof Error ? e.message : String(e);
  }
  const registered = [manifest.name, importer.label];
  for (const s of settings) {
    if (s.title) registered.push(s.title);
    for (const f of s.fields) registered.push(f.label, ...(f.hint ? [f.hint] : []));
  }
  return { keys: new Set([...registered, ...asked]), notices, reason };
}

console.log("=== XMP Tools in other languages ===\n");
// The failing writes are the point here; their logs aren't.
console.error = () => {};

const files = readdirSync(new URL("../locales/", import.meta.url)).map((f) => f.replace(/\.json$/, "")).sort();
check("declares exactly the languages it ships", [...manifest.languages.available].sort().join() === files.join());
check("needs the Safelight that reads them", manifest.minAppVersion === "3.2.11");

const { keys } = await run("en", locale("en"));
check("shows a sidecar warning and a damaged preset's reason", keys.size >= 6);
for (const code of manifest.languages.available.filter((c) => c !== "en")) {
  const table = locale(code);
  const missing = [...keys].filter((k) => !(k in table));
  const unused = Object.keys(table).filter((k) => !keys.has(k));
  check(`${code} translates every key it shows${missing.length ? `: missing ${missing.join(" | ")}` : ""}`, missing.length === 0);
  check(`${code} has no unused keys${unused.length ? `: ${unused.join(" | ")}` : ""}`, unused.length === 0);
  const off = [...keys].filter((k) => k in table && forms(table[k]).some((form) => placeholders(form) !== placeholders(k)));
  check(`${code} keeps every placeholder${off.length ? `: ${off.join(" | ")}` : ""}`, off.length === 0);
}
const en = locale("en");
check(
  "English holds only plural forms of keys it shows",
  Object.entries(en).every(([k, m]) => keys.has(k) && typeof m === "object" && forms(m).every((f) => placeholders(f) === placeholders(k))),
);

const english = await run("en", locale("en"));
check("in English, one failing sidecar reads in the singular", english.notices[0]?.message.startsWith("1 XMP sidecar couldn't") === true);

const de = await run("de", locale("de"));
check("in German, the warning is German and counts the sidecar", de.notices[0]?.message.startsWith("1 XMP-Filialdatei konnte nicht") === true);
check("and a damaged preset's reason is German", de.reason === "die Datei ist beschädigt oder unvollständig");

const zh = await run("zh-Hant", locale("zh-Hant"));
check("in Traditional Chinese, the warning is Traditional Chinese", zh.notices[0]?.message.startsWith("1 個 XMP 附屬檔案無法寫入") === true);

console.log(passed ? "\n✓ All tests passed!" : "\n✗ Some tests failed");
if (!passed) process.exitCode = 1;
