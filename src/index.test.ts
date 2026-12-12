// Tests for the catalogue hooks: when a sidecar may be deleted, and background
// writing that never holds the core's commit hook open.
// Run with: node --experimental-strip-types src/index.test.ts

import { activate } from "./index.ts";
import { generateXmp } from "./xmp.ts";
import { fakeI18n } from "./fake-i18n.ts";
import { readFileSync } from "node:fs";
import type {
  CatalogHooksContribution,
  CatalogPhoto,
  ColorLabel,
  FlagStatus,
  NoticeHandle,
  NoticeOptions,
  PresetImporterContribution,
  SafelightAPI,
} from "./safelight";

let passed = true;
const check = (name: string, cond: boolean) => {
  if (cond) console.log(`  ✓ ${name}`);
  else {
    console.log(`  ✗ ${name}`);
    passed = false;
  }
};

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

async function until(cond: () => boolean, ms = 30_000): Promise<boolean> {
  const deadline = performance.now() + ms;
  while (!cond()) {
    if (performance.now() > deadline) return false;
    await sleep(5);
  }
  return true;
}

interface FakeDirOptions {
  closeDelayMs?: number;
  failWrite?: (name: string) => boolean;
}

// Opens lazily like the desktop build's handles: getFileHandle succeeds for a
// missing file and only reading it fails.
function fakeDir(files: Map<string, string>, opts: FakeDirOptions = {}) {
  const stats = { writes: 0, inFlight: 0, maxInFlight: 0, missingReads: 0 };
  const dir = {
    async *keys() {
      yield* [...files.keys()];
    },
    async getFileHandle(name: string) {
      return {
        name,
        async getFile() {
          const text = files.get(name);
          if (text === undefined) {
            stats.missingReads++;
            throw new DOMException("missing", "NotFoundError");
          }
          return { text: async () => text };
        },
        async createWritable() {
          let buf = "";
          stats.inFlight++;
          stats.maxInFlight = Math.max(stats.maxInFlight, stats.inFlight);
          return {
            async write(data: string) {
              buf += data;
            },
            async close() {
              try {
                if (opts.closeDelayMs) await sleep(opts.closeDelayMs);
                if (opts.failWrite?.(name)) throw new DOMException("read-only", "NoModificationAllowedError");
                files.set(name, buf);
                stats.writes++;
              } finally {
                stats.inFlight--;
              }
            },
          };
        },
      };
    },
    async removeEntry(name: string) {
      if (!files.delete(name)) throw new DOMException("missing", "NotFoundError");
    },
  } as unknown as FileSystemDirectoryHandle;
  return { dir, stats };
}

function photoIn(dir: FileSystemDirectoryHandle, filename: string, extra: Partial<CatalogPhoto> = {}): CatalogPhoto {
  return {
    id: filename,
    filename,
    directoryHandle: dir,
    fileHandle: { name: filename } as FileSystemFileHandle,
    rating: 3,
    colorLabel: "none" as ColorLabel,
    flag: "none" as FlagStatus,
    keywords: [],
    ...extra,
  };
}

interface FakeNotice extends NoticeOptions {
  open: boolean;
}

function setup(writeOn: boolean) {
  const values = new Map<string, unknown>([["writeXmpSidecars", writeOn]]);
  const listeners = new Set<(key: string, value: unknown) => void>();
  const alerts: { title: string; message: string }[] = [];
  const notices: FakeNotice[] = [];
  let hooks: CatalogHooksContribution | undefined;
  let importer: PresetImporterContribution | undefined;
  const setSetting = (key: string, value: unknown) => {
    values.set(key, value);
    for (const cb of listeners) cb(key, value);
  };
  const api = {
    version: 1,
    extensionId: "com.safelight.xmp-tools",
    registerSettings() {},
    i18n: fakeI18n("en", JSON.parse(readFileSync(new URL("../locales/en.json", import.meta.url), "utf8"))).i18n,
    registerPresetImporter(c: PresetImporterContribution) {
      importer = c;
    },
    registerCatalogHooks(c: CatalogHooksContribution) {
      hooks = c;
    },
    settings: {
      get: <T,>(key: string, fallback: T) => (values.has(key) ? (values.get(key) as T) : fallback),
      set: setSetting,
      onChange(cb: (key: string, value: unknown) => void) {
        listeners.add(cb);
        return () => listeners.delete(cb);
      },
    },
    ui: {
      async alertDialog(o: { title: string; message: string }) {
        alerts.push(o);
      },
      // Like core's: update on a notice that has gone (dismissed or closed) does nothing.
      notify(notice: string | NoticeOptions): NoticeHandle {
        const shown: FakeNotice = { ...(typeof notice === "string" ? { message: notice } : notice), open: true };
        notices.push(shown);
        return {
          update(next: Partial<NoticeOptions>) {
            if (shown.open) Object.assign(shown, next);
          },
          close() {
            shown.open = false;
          },
        };
      },
    },
  } as unknown as SafelightAPI;
  activate(api);
  if (!hooks) throw new Error("no catalogue hooks registered");
  if (!importer) throw new Error("no preset importer registered");
  return { hooks, alerts, notices, importer, setSetting };
}

const OWN = (name: string) => generateXmp(photoIn(null as unknown as FileSystemDirectoryHandle, name));
const FOREIGN = `<x:xmpmeta xmlns:x="adobe:ns:meta/" x:xmptk="Adobe XMP Core 7.0"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" xmlns:xmp="http://ns.adobe.com/xap/1.0/" xmp:Rating="4"/></rdf:RDF></x:xmpmeta>`;

async function removeCase(opts: {
  writeOn: boolean;
  sidecar: string;
  imageOnDisk: boolean;
  copyOf?: string;
}): Promise<boolean> {
  const files = new Map<string, string>([["DSC_0012.xmp", opts.sidecar]]);
  if (opts.imageOnDisk) files.set("DSC_0012.NEF", "raw");
  const { dir } = fakeDir(files);
  const { hooks } = setup(opts.writeOn);
  const photo = photoIn(dir, "DSC_0012.NEF", opts.copyOf ? { id: "copy-1", copyOf: opts.copyOf } : {});
  await hooks.onPhotoRemove?.({ photo, dir, fileName: "DSC_0012.NEF" });
  return files.has("DSC_0012.xmp");
}

async function testRemove() {
  console.log("Testing sidecar deletion on removal...");
  check(
    "writing off: own sidecar of a deleted file is kept",
    await removeCase({ writeOn: false, sidecar: OWN("DSC_0012.NEF"), imageOnDisk: false }),
  );
  check(
    "virtual copy: the master's sidecar is kept",
    await removeCase({ writeOn: true, sidecar: OWN("DSC_0012.NEF"), imageOnDisk: false, copyOf: "DSC_0012.NEF" }),
  );
  check(
    "foreign packet is kept",
    await removeCase({ writeOn: true, sidecar: FOREIGN, imageOnDisk: false }),
  );
  check(
    "catalogue-only removal (file still on disk) keeps the sidecar",
    await removeCase({ writeOn: true, sidecar: OWN("DSC_0012.NEF"), imageOnDisk: true }),
  );
  const shared = OWN("DSC_0012.NEF").replace(
    "</rdf:Description>",
    '<dc:creator xmlns:dc="http://purl.org/dc/elements/1.1/"><rdf:Seq><rdf:li>Robin</rdf:li></rdf:Seq></dc:creator></rdf:Description>',
  );
  check(
    "our packet that another tool added to is kept",
    await removeCase({ writeOn: true, sidecar: shared, imageOnDisk: false }),
  );
  // Delete from disk sends the image to the bin; a sidecar removed outright
  // couldn't follow it back, so restoring the photo would lose its metadata.
  check(
    "our own sidecar of a file deleted from disk is kept for a restore",
    await removeCase({ writeOn: true, sidecar: OWN("DSC_0012.NEF"), imageOnDisk: false }),
  );

  const files = new Map<string, string>();
  const { dir, stats } = fakeDir(files, { closeDelayMs: 30 });
  const { hooks } = setup(true);
  const photos = Array.from({ length: 10 }, (_, i) => photoIn(dir, `IMG_${i}.NEF`));
  await hooks.onMetadataChange?.({ photos, getEditState: async () => null });
  await until(() => stats.inFlight > 0, 2000);
  await hooks.onPhotoRemove?.({ photo: photos[9], dir, fileName: "IMG_9.NEF" });
  await hooks.onPhotoRemove?.({ photo: photos[0], dir, fileName: "IMG_0.NEF" });
  check("removal waits for the photo's write in flight", files.has("IMG_0.xmp"));
  await until(() => stats.inFlight === 0 && files.size === 9, 2000);
  await sleep(60);
  check("a write still waiting at removal is dropped", !files.has("IMG_9.xmp"));
}

async function testBackgroundWrites() {
  console.log("Testing background sidecar writes...");
  const files = new Map<string, string>();
  const { dir, stats } = fakeDir(files, { closeDelayMs: 1 });
  const { hooks } = setup(true);
  const photos = Array.from({ length: 3000 }, (_, i) => photoIn(dir, `IMG_${i}.NEF`, { rating: 2 }));
  const getEditState = async () => null;

  const t0 = performance.now();
  await hooks.onMetadataChange?.({ photos, getEditState });
  const elapsed = performance.now() - t0;
  check(`3,000-photo hook returns at once (${elapsed.toFixed(0)} ms)`, elapsed < 250);
  check("writes still pending when the hook returns", stats.writes < 3000);

  await hooks.onMetadataChange?.({ photos: photos.map((p) => ({ ...p, rating: 5 })), getEditState });
  const done = await until(() => stats.inFlight === 0 && files.size === 3000 && [...files.values()].every((t) => t.includes("<xmp:Rating>5</xmp:Rating>")));
  check("every sidecar ends with the latest rating", done);
  check(`repeated ids coalesce (${stats.writes} writes)`, stats.writes <= 3000 + 8);
  check(`writes run concurrently but bounded (max ${stats.maxInFlight})`, stats.maxInFlight > 1 && stats.maxInFlight <= 4);
}

async function testCopiesAndEdits() {
  console.log("Testing copies and edit commits...");
  const files = new Map<string, string>([["DSC_0012.NEF", "raw"]]);
  const { dir } = fakeDir(files);
  const { hooks } = setup(true);
  const master = photoIn(dir, "DSC_0012.NEF", { rating: 2 });
  const copy = photoIn(dir, "DSC_0012.NEF", { id: "copy-1", copyOf: master.id, rating: 5 });
  await hooks.onMetadataChange?.({ photos: [master, copy], getEditState: async () => null });
  await until(() => files.has("DSC_0012.xmp"));
  await sleep(20);
  check("a virtual copy's rating stays out of the master's sidecar", files.get("DSC_0012.xmp")?.includes("<xmp:Rating>2</xmp:Rating>") === true);

  const editState = {
    photoId: master.id,
    currentIndex: 0,
    stack: [{ timestamp: 1, label: "Exposure", params: { exposure: 1 } }],
  } as unknown as Parameters<NonNullable<CatalogHooksContribution["onEditCommit"]>>[0]["editState"];
  await hooks.onEditCommit?.({ photo: master, editState });
  check("edit commit writes the develop params", await until(() => files.get("DSC_0012.xmp")?.includes("safelight:DevelopParams") === true, 2000));
}

async function testFailures() {
  console.log("Testing write failure reporting...");
  const files = new Map<string, string>();
  const { dir } = fakeDir(files, { failWrite: (name) => /^IMG_[0-4]\.xmp$/.test(name) });
  const { hooks, alerts, notices } = setup(true);
  const photos = Array.from({ length: 20 }, (_, i) => photoIn(dir, `IMG_${i}.NEF`));
  const errors: unknown[][] = [];
  const realError = console.error;
  console.error = (...args: unknown[]) => void errors.push(args);
  try {
    await hooks.onMetadataChange?.({ photos, getEditState: async () => null });
    await until(() => notices.length > 0, 2000);
    await sleep(20);
  } finally {
    console.error = realError;
  }
  check("the other sidecars are written", files.size === 15);
  check("one notice for the batch", notices.length === 1);
  check("the notice counts the failures", notices[0]?.message.includes("5 ") === true);
  check("the notice stays until dismissed", notices[0]?.tone === "warning");
  // A read-only sidecar in a writable folder fails the same way as a read-only
  // folder, so the advice has to point at both.
  check("the notice points at the folder and its .xmp files", notices[0]?.message.includes("the folder and its .xmp files can be written to") === true);
  // A background write failing must not stop whatever the person is doing.
  check("no modal dialogue blocks the app", alerts.length === 0);
  check("failures are logged", errors.length > 0);
}

async function testFailureNotice() {
  console.log("Testing that the failure notice follows the writes...");
  const readOnly = new Set<string>(["A.xmp"]);
  const files = new Map<string, string>();
  const { dir, stats } = fakeDir(files, { failWrite: (name) => readOnly.has(name) });
  const { hooks, notices, setSetting } = setup(true);
  const live = () => notices.filter((n) => n.open);
  let rating = 1;
  const rate = async (...names: string[]) => {
    rating = (rating % 5) + 1;
    await hooks.onMetadataChange?.({ photos: names.map((n) => photoIn(dir, `${n}.NEF`, { rating })), getEditState: async () => null });
    await until(() => stats.inFlight === 0, 2000);
    await sleep(20);
  };
  const realError = console.error;
  console.error = () => {};
  try {
    await rate("A");
    check("a failed write shows one notice", live().length === 1 && live()[0].message.startsWith("1 XMP sidecar couldn't"));
    await rate("B");
    check("another photo writing cleanly leaves it up while A still fails", live().length === 1);

    readOnly.delete("A.xmp");
    await rate("A");
    check("the notice closes once the failing sidecar is written", live().length === 0);

    readOnly.add("A.xmp");
    await rate("A");
    check("a later failure shows one bar, not a second under a stale one", live().length === 1 && notices.length === 2);

    readOnly.add("C.xmp");
    await rate("C");
    check("a failure on another photo still shows one bar", live().length === 1);
    check("with the new count", live()[0]?.message.startsWith("2 XMP sidecars couldn't") === true);

    const shown = notices.length;
    await rate("A");
    check("the same photo failing again updates the bar in place", live().length === 1 && notices.length === shown);

    readOnly.delete("A.xmp");
    await rate("A");
    check("a recovered sidecar drops out of the count", live()[0]?.message.startsWith("1 XMP sidecar couldn't") === true);

    await hooks.onPhotoRemove?.({ photo: photoIn(dir, "C.NEF"), dir, fileName: "C.NEF" });
    check("removing the last failing photo closes the notice", live().length === 0);

    await rate("C");
    const dismissed = notices.at(-1);
    if (dismissed) dismissed.open = false;
    const afterDismissal = notices.length;
    await rate("C");
    check("a dismissed notice isn't brought back by the same photo failing again", live().length === 0 && notices.length === afterDismissal);

    readOnly.add("D.xmp");
    await rate("D");
    check("a photo that starts failing after a dismissal shows a new bar", live().length === 1 && notices.length === afterDismissal + 1);
    check("counting every failing sidecar", live()[0]?.message.startsWith("2 XMP sidecars couldn't") === true);

    setSetting("writeXmpSidecars", false);
    setSetting("writeXmpSidecars", true);
    await rate("D");
    check("after the failures are cleared, a new failure shows again", live().length === 1 && notices.length === afterDismissal + 2);
    setSetting("writeXmpSidecars", false);
    check("turning writing off closes the notice", live().length === 0);
  } finally {
    console.error = realError;
  }
}

async function testImportProbe() {
  console.log("Testing the sidecar read at import...");
  const files = new Map<string, string>([
    ["A.NEF", "raw"],
    ["B.NEF", "raw"],
    ["C.NEF", "raw"],
    ["C.xmp", OWN("C.NEF")],
  ]);
  const { dir, stats } = fakeDir(files);
  const { hooks } = setup(false);
  const results: (Partial<CatalogPhoto> | void | undefined)[] = [];
  for (const fileName of ["A.NEF", "B.NEF", "C.NEF"]) {
    const photo = photoIn(dir, fileName, { rating: 0 });
    results.push(await hooks.onPhotoImport?.({ photo, dir, fileName }));
  }
  check("no read is tried for a sidecar the folder doesn't hold", stats.missingReads === 0);
  check("a photo without a sidecar gets nothing", !results[0] && !results[1]);
  check("a sidecar that is there is read", results[2] ? results[2].rating === 3 : false);

  const listed = fakeDir(new Map([["D.xmp", OWN("D.NEF")]])).dir;
  const unlistable = Object.assign(Object.create(listed), {
    keys() {
      throw new Error("listing refused");
    },
  }) as FileSystemDirectoryHandle;
  const photo = photoIn(unlistable, "D.NEF", { rating: 0 });
  const read = await hooks.onPhotoImport?.({ photo, dir: unlistable, fileName: "D.NEF" });
  check("a folder that can't be listed is still read", read ? read.rating === 3 : false);
}

async function testWriteProbe() {
  console.log("Testing the sidecar read before a write...");
  const files = new Map<string, string>([
    ["A.NEF", "raw"],
    ["B.NEF", "raw"],
    ["B.xmp", FOREIGN.replace('xmp:Rating="4"', 'xmp:Rating="4" xmp:CreatorTool="Camera"')],
  ]);
  const { dir, stats } = fakeDir(files);
  const { hooks } = setup(true);
  await hooks.onMetadataChange?.({ photos: [photoIn(dir, "A.NEF"), photoIn(dir, "B.NEF")], getEditState: async () => null });
  await until(() => files.has("A.xmp") && files.get("B.xmp")?.includes("<xmp:Rating>3</xmp:Rating>") === true, 2000);
  check("no read is tried for a sidecar the folder doesn't hold", stats.missingReads === 0);
  check("a sidecar that is there is still merged into", files.get("B.xmp")?.includes('xmp:CreatorTool="Camera"') === true);

  files.set("A.xmp", files.get("A.xmp")!.replace("</rdf:Description>", "<xmp:CreatorTool>Camera</xmp:CreatorTool></rdf:Description>"));
  await hooks.onMetadataChange?.({ photos: [photoIn(dir, "A.NEF", { rating: 5 })], getEditState: async () => null });
  await until(() => files.get("A.xmp")?.includes("<xmp:Rating>5</xmp:Rating>") === true, 2000);
  check("a sidecar written moments ago is read before the next write", files.get("A.xmp")?.includes("<xmp:CreatorTool>Camera</xmp:CreatorTool>") === true);

  // The folder was just listed for A's write; another app makes C's sidecar
  // straight after, and the next change to C must merge into it.
  files.set("C.NEF", "raw");
  files.set("C.xmp", FOREIGN.replace('xmp:Rating="4"', 'xmp:Rating="4" xmp:CreatorTool="Other App"'));
  await hooks.onMetadataChange?.({ photos: [photoIn(dir, "C.NEF", { rating: 2 })], getEditState: async () => null });
  await until(() => files.get("C.xmp")?.includes("<xmp:Rating>2</xmp:Rating>") === true, 2000);
  check("a sidecar another app made since the last listing is merged into", files.get("C.xmp")?.includes('xmp:CreatorTool="Other App"') === true);
  check("and its rating is updated", files.get("C.xmp")?.includes("<xmp:Rating>2</xmp:Rating>") === true);
}

async function testImporter() {
  console.log("Testing the preset importer...");
  const { importer } = setup(false);
  const damaged = new File(
    ['<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF><rdf:Description xmlns:crs="http://ns.adobe.com/camera-raw-settings/1.0/" crs:Exposure2012="+1">'],
    "malformed.xmp",
  );
  let reason: string | null = null;
  try {
    await importer.parse(damaged);
  } catch (e) {
    reason = e instanceof Error ? e.message : String(e);
  }
  check("a damaged preset fails with a reason", reason !== null && /damaged|incomplete/.test(reason));
}

interface VersionedJson {
  version?: string;
  minAppVersion?: string;
  repository?: string;
  homepage?: string;
  packages?: Record<string, { version?: string }>;
}

function testManifest() {
  console.log("Testing the manifest...");
  const read = (path: string): VersionedJson => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));
  const manifest = read("../safelight.json");
  const pkg = read("../package.json");
  const lock = read("../package-lock.json");
  check("declares its repository as owner/repo", manifest.repository === "anthonyreimche/XMP-Tools");
  check("declares a homepage", manifest.homepage === "https://github.com/anthonyreimche/XMP-Tools");
  // api.i18n, which its text is read through, arrived in Safelight 3.2.11.
  check("requires the core that translates extensions", manifest.minAppVersion === "3.2.11");
  const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8");
  check("the README names the same minimum Safelight", readme.includes(`Requires Safelight ${manifest.minAppVersion} or newer`));
  // The Library has no import that names a file, which is what brings back a
  // tombstoned photo restored before a rescan; only the CLI has one.
  check("the README gives restore advice the app can follow", !/import it again/i.test(readme));
  // Nothing watches the folder, so a file moved back in shows only after
  // the folder is reopened once more.
  check("the restore advice ends by reopening the folder again", /move the file back,? and reopen the folder again/i.test(readme.replace(/\s+/g, " ")));
  check(
    "versions agree across safelight.json, package.json and the lockfile",
    manifest.version === pkg.version && pkg.version === lock.version && lock.packages?.[""]?.version === pkg.version,
  );
}

console.log("=== XMP catalogue hook tests ===\n");
await testRemove();
await testBackgroundWrites();
await testCopiesAndEdits();
await testFailures();
await testFailureNotice();
await testImportProbe();
await testWriteProbe();
await testImporter();
testManifest();
console.log(passed ? "\n✓ All tests passed!" : "\n✗ Some tests failed");
if (!passed) process.exitCode = 1;
