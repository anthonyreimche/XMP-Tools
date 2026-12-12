# XMP Tools

Keep your ratings, labels, keywords, and edits in standard `.xmp` sidecar files
so your photo library stays portable, and bring your Lightroom looks with you.

## What it does

- **Reads your existing metadata.** When Safelight imports a photo that already
  has an `.xmp` sidecar, your star rating, colour label, flag, and keywords come
  along automatically.
- **Writes sidecars as you work.** Ratings, labels, keywords, and develop edits
  can be saved back to `.xmp` files next to your images, so other photo apps
  that read `.xmp` sidecars see the same metadata.
  Writes merge into the existing sidecar, so captions, copyright, GPS, and
  anything else another tool put there stay untouched.
- **Imports Lightroom presets.** Use the **Import** button in the Presets panel
  to bring in a Lightroom preset (`.xmp`) and apply it like any built-in preset.
- **Keeps sidecars with your photos.** Removing a photo from the catalogue, or
  deleting it from disk, leaves its sidecar in place. When the photo comes back
  into the catalogue, imported again or restored from the Recycle Bin or Trash,
  it gets its rating, label, and keywords back from the sidecar. Safelight
  brings a restored photo back only once it has rescanned the folder while the
  file was gone. If you restored it sooner, move the file out of the folder,
  reopen the folder in Safelight, then move the file back and reopen the
  folder again.

## Turning on sidecar writing

Writing is **off by default**, so Safelight never touches the files alongside
your photos until you say so. To turn it on, open **Preferences > Extensions >
XMP Tools** and switch on **Write XMP sidecars**. From the Extensions window,
the ⚙ menu on **XMP Tools** has a **Settings** item that opens the same page.

Reading existing sidecars on import always works; only writing is gated by this
setting.

## What gets imported from Lightroom presets

Tone and colour adjustments are mapped on import: basic tone/colour sliders,
sharpening, noise reduction, the 8-channel HSL mix, Process-2012 tone curves,
and best-effort colour grading. Values beyond the range of a Safelight slider
are brought to the end of that range, except white balance (below).

Some settings come in only in part:

- **Black and white.** A black-and-white preset comes in as full desaturation;
  its black-and-white colour mix isn't imported.
- **White balance.** Only a custom temperature and tint are imported. A preset
  set to As Shot or Auto leaves each photo's own white balance alone. A custom
  temperature below 2000 K isn't on the Kelvin scale, so it is left out, and
  its tint with it.
- **Process 2010 presets.** Only Exposure and Clarity come in. The other 2010
  tone sliders, such as Contrast, Brightness, and Fill Light, work on a
  different scale from Safelight's and aren't imported.

Crop, transform, lens corrections, and masks are **not** imported. Older
`.lrtemplate` presets aren't supported; use the `.xmp` preset format. A damaged
or incomplete preset file is refused with a message rather than imported in
part.

## Languages

From 1.3.0, on Safelight 3.2.11 or newer, its settings page, the sidecar warning and the preset importer follow Safelight's language: English, French, German, Simplified Chinese and Traditional Chinese. The translations are in `locales/`, keyed by the English text.

## Compatibility

Requires Safelight 3.2.11 or newer. MIT licensed.

---

### For developers

This extension is built to a single ESM bundle and installed into Safelight's
plugins directory like any external extension.

```sh
node scripts/build.mjs        # bundle only → index.js
node scripts/install.mjs      # bundle + copy into the plugins dir
npm test                      # run the XMP, catalogue-hook and preset-import tests
npm run typecheck             # type-check src with tsc
```

The installer auto-detects Safelight's `userData/plugins` directory; override
with `SAFELIGHT_PLUGINS_DIR=/path/to/plugins` or `--dir /path/to/plugins`.
Restart Safelight (or toggle the extension in the Extensions manager) to load
it. The app core knows nothing about XMP: it emits catalogue lifecycle hooks
(`onPhotoImport`, `onMetadataChange`, `onEditCommit`, `onPhotoRemove`) plus a
pluggable preset importer, which this extension subscribes to.
