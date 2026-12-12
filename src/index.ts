// XMP Tools — optional Safelight extension.
//
// Owns everything XMP: reads sidecar metadata on import, writes sidecars on
// metadata/edit changes, and teaches the Presets panel to import Lightroom
// (.xmp) presets.

import type { CatalogPhoto, EditState, NoticeHandle, SafelightAPI } from "./safelight";
import { getXmpSidecarName, readXmpSidecar, writeXmpSidecar, xmpToPhotoOverrides } from "./xmp.ts";
import { DAMAGED, parseLightroomXmp } from "./lightroom-import.ts";
import { createKeyedQueue } from "./sidecar-queue.ts";
import { folderLists, listingMark } from "./folder-listing.ts";

const WRITE_KEY = "writeXmpSidecars";
const WRITE_CONCURRENCY = 4;
const WRITE_FAILED =
  "{count} XMP sidecars couldn't be written. Ratings, labels and keywords are still saved in the catalogue. Check that the folder and its .xmp files can be written to, then change the photos again to retry.";

/** A queued sidecar write; `editState` is set by an edit commit and also
 *  writes the develop params. `listedAfter` marks when the change was made. */
interface SidecarJob {
  photo: CatalogPhoto;
  editState?: EditState;
  listedAfter: number;
}

export function activate(api: SafelightAPI): void {
  const writeEnabled = () => api.settings.get(WRITE_KEY, false);

  api.registerSettings({
    title: "XMP Tools",
    fields: [
      {
        key: WRITE_KEY,
        label: "Write XMP sidecars",
        hint: "Save ratings, labels, keywords, and edits to .xmp files alongside your images. Enables interoperability with other photo tools.",
        type: "boolean",
        default: false,
      },
    ],
  });

  // Photos whose latest sidecar write failed. The notice stands while any do
  // and counts them. Core gives no word of a dismissal and its update does
  // nothing on a dismissed notice, so a photo that wasn't failing when the bar
  // last changed opens a new bar in place of the old one; the same photos
  // failing again only update it.
  const failing = new Set<string>();
  let announced = new Set<string>();
  let notice: NoticeHandle | null = null;
  const showFailures = () => {
    if (failing.size === 0) {
      notice?.close();
      notice = null;
      announced = new Set();
      return;
    }
    const message = api.i18n.t(WRITE_FAILED, { count: failing.size });
    const newlyFailing = [...failing].some((id) => !announced.has(id));
    if (notice && !newlyFailing) {
      notice.update({ message });
    } else {
      notice?.close();
      notice = api.ui.notify({ tone: "warning", message });
    }
    announced = new Set(failing);
  };

  const writes = createKeyedQueue<SidecarJob>({
    concurrency: WRITE_CONCURRENCY,
    async run({ photo, editState, listedAfter }) {
      if (!writeEnabled() || !photo.directoryHandle || !photo.fileHandle) return;
      try {
        await writeXmpSidecar(photo.directoryHandle, photo.fileHandle.name, photo, editState, {
          includePrivateNamespace: editState !== undefined,
          listedAfter,
        });
      } catch (error) {
        failing.add(photo.id);
        throw error;
      }
      failing.delete(photo.id);
    },
    merge: (waiting, next) => ({ ...next, editState: next.editState ?? waiting.editState }),
    onDrain(failures) {
      for (const { job, error } of failures) {
        console.error(`[xmp] failed to write sidecar for ${job.photo.filename}:`, error);
      }
      showFailures();
    },
  });

  api.settings.onChange((key) => {
    if (key !== WRITE_KEY || writeEnabled()) return;
    failing.clear();
    showFailures();
  });

  // A virtual copy carries its master's handles; writing it would overwrite
  // the master's sidecar with the copy's metadata.
  const queueWrite = (photo: CatalogPhoto, editState?: EditState) => {
    if (photo.copyOf) return;
    writes.push(photo.id, { photo, editState, listedAfter: listingMark() });
  };

  api.registerCatalogHooks({
    id: "com.safelight.xmp-tools.sidecars",

    // Read sidecar metadata when a photo is discovered; merged with precedence.
    async onPhotoImport({ dir, fileName }) {
      if ((await folderLists(dir, getXmpSidecarName(fileName))) === false) return undefined;
      const xmp = await readXmpSidecar(dir, fileName);
      return xmp ? xmpToPhotoOverrides(xmp) : undefined;
    },

    // These run inside the core's commit under its hook timeout, so the writes
    // are queued and drained in the background.
    async onMetadataChange({ photos }) {
      if (!writeEnabled()) return;
      for (const p of photos) queueWrite(p);
    },

    async onEditCommit({ photo, editState }) {
      if (!writeEnabled()) return;
      queueWrite(photo, editState);
    },

    // The sidecar stays: Delete from disk sends the image to the bin, and a
    // sidecar removed outright couldn't come back with it, so a restored photo
    // would lose its rating, label and keywords. Only the queued write goes.
    async onPhotoRemove({ photo }) {
      writes.cancel(photo.id);
      await writes.settled(photo.id);
      if (failing.delete(photo.id)) showFailures();
    },
  });

  api.registerPresetImporter({
    id: "com.safelight.xmp-tools.lightroom",
    label: "Lightroom preset (.xmp)",
    extensions: [".xmp"],
    async parse(file) {
      const text = await file.text();
      const fallback = file.name.replace(/\.xmp$/i, "");
      try {
        return parseLightroomXmp(text, fallback);
      } catch (error) {
        // The Presets panel shows the reason as it is thrown.
        if (error instanceof Error && error.message === DAMAGED) throw new Error(api.i18n.t(DAMAGED));
        throw error;
      }
    },
  });
}

export function deactivate(): void {
  // No standing side effects: the host sweeps our registry contributions
  // (settings, hooks, importer) on disable/uninstall.
}
