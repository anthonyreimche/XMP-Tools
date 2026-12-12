// Parse a Lightroom / Adobe Camera Raw preset (.xmp) into Safelight develop
// params. Regex-based, mirroring the style of parseXmp() — handles both the
// attribute form (crs:Exposure2012="+1.50") and the element form
// (<crs:Exposure2012>+1.50</crs:Exposure2012>) Lightroom emits across versions.
//
// Only the subset of crs: settings that map cleanly onto Safelight is read;
// everything else (crop, transform, lens, masks) is left for core's
// normalizeParams() to fill with defaults.

import type {
  DevelopParams,
  HSLChannel,
  ColorGradingRange,
  VignetteParams,
  GrainParams,
} from "./safelight";

// DevelopParams' index signature (extension params) is left out, or every key
// would read as unknown.
type NamedParams = { [K in keyof DevelopParams as string extends K ? never : K]: DevelopParams[K] };
type NumericParam = {
  [K in keyof NamedParams]: NamedParams[K] extends number ? K : never;
}[keyof NamedParams];

interface ScalarMapping {
  /** crs: keys to read, the first present winning. */
  crs: string[];
  param: NumericParam;
  min: number;
  max: number;
}

// Lightroom stores each slider as its UI reads (exposure in EV, ±100 sliders,
// Kelvin), the same scales as Safelight's, so values only need clamping to
// Safelight's ranges. Process 2010's Contrast and Shadows mean something else,
// so only Exposure and Clarity, which kept their scale, fall back to 2010 keys.
const SCALARS: ScalarMapping[] = [
  { crs: ["Exposure2012", "Exposure"], param: "exposure", min: -5, max: 5 },
  { crs: ["Contrast2012"], param: "contrast", min: -100, max: 100 },
  { crs: ["Highlights2012"], param: "highlights", min: -100, max: 100 },
  { crs: ["Shadows2012"], param: "shadows", min: -100, max: 100 },
  { crs: ["Whites2012"], param: "whites", min: -100, max: 100 },
  { crs: ["Blacks2012"], param: "blacks", min: -100, max: 100 },
  { crs: ["Texture"], param: "texture", min: -100, max: 100 },
  { crs: ["Clarity2012", "Clarity"], param: "clarity", min: -100, max: 100 },
  { crs: ["Dehaze"], param: "dehaze", min: -100, max: 100 },
  { crs: ["Vibrance"], param: "vibrance", min: -100, max: 100 },
  { crs: ["Saturation"], param: "saturation", min: -100, max: 100 },
  { crs: ["Tint"], param: "tint", min: -150, max: 150 },
  { crs: ["Sharpness"], param: "sharpening", min: 0, max: 150 },
  { crs: ["SharpenRadius"], param: "sharpenRadius", min: 1, max: 3 },
  { crs: ["SharpenDetail"], param: "sharpenDetail", min: 0, max: 100 },
  { crs: ["SharpenEdgeMasking"], param: "sharpenMasking", min: 0, max: 100 },
  { crs: ["LuminanceSmoothing"], param: "luminanceNR", min: 0, max: 100 },
  { crs: ["LuminanceNoiseReductionDetail"], param: "luminanceNRDetail", min: 0, max: 100 },
  { crs: ["LuminanceNoiseReductionContrast"], param: "luminanceNRContrast", min: 0, max: 100 },
  { crs: ["ColorNoiseReduction"], param: "colorNR", min: 0, max: 100 },
  { crs: ["ColorNoiseReductionDetail"], param: "colorNRDetail", min: 0, max: 100 },
  { crs: ["ColorNoiseReductionSmoothness"], param: "colorNRSmoothness", min: 0, max: 100 },
];

// Lightroom's Kelvin scale starts at 2000; a lower value isn't a Kelvin
// temperature, and clamping it would turn the photo deep blue.
const KELVIN_MIN = 2000;
const KELVIN_MAX = 50000;

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

// Lightroom HSL channel names = Safelight's, just capitalized.
const HSL_COLORS: { crs: string; ch: HSLChannel }[] = [
  { crs: "Red", ch: "red" },
  { crs: "Orange", ch: "orange" },
  { crs: "Yellow", ch: "yellow" },
  { crs: "Green", ch: "green" },
  { crs: "Aqua", ch: "aqua" },
  { crs: "Blue", ch: "blue" },
  { crs: "Purple", ch: "purple" },
  { crs: "Magenta", ch: "magenta" },
];

function readCrsRaw(xml: string, key: string): string | null {
  const attr = xml.match(new RegExp(`crs:${key}\\s*=\\s*"([^"]*)"`));
  if (attr) return attr[1];
  const el = xml.match(new RegExp(`<crs:${key}>([^<]*)</crs:${key}>`));
  if (el) return el[1];
  return null;
}

function readCrsNum(xml: string, key: string): number | null {
  const raw = readCrsRaw(xml, key);
  if (raw == null) return null;
  const n = parseFloat(raw.trim().replace(/^\+/, ""));
  return Number.isFinite(n) ? n : null;
}

function readCrsRange(xml: string, key: string, min: number, max: number): number | null {
  const n = readCrsNum(xml, key);
  return n == null ? null : clamp(n, min, max);
}

function readCrsBool(xml: string, key: string): boolean {
  return /^\s*true\s*$/i.test(readCrsRaw(xml, key) ?? "");
}

function zeroHSL(): Record<HSLChannel, number> {
  return {
    red: 0, orange: 0, yellow: 0, green: 0,
    aqua: 0, blue: 0, purple: 0, magenta: 0,
  };
}

// Parse a crs tone-curve element (an rdf:Seq of "x, y" pairs in 0..255) into
// Safelight CurvePoint[] in 0..1. Returns null if the curve is absent/empty.
function parseCurve(xml: string, key: string): { x: number; y: number }[] | null {
  const block = xml.match(new RegExp(`<crs:${key}>([\\s\\S]*?)</crs:${key}>`));
  if (!block) return null;
  const pts: { x: number; y: number }[] = [];
  const liRegex = /<rdf:li>\s*(-?[0-9.]+)\s*,\s*(-?[0-9.]+)\s*<\/rdf:li>/g;
  let m: RegExpExecArray | null;
  while ((m = liRegex.exec(block[1])) !== null) {
    pts.push({ x: clamp(parseFloat(m[1]) / 255, 0, 1), y: clamp(parseFloat(m[2]) / 255, 0, 1) });
  }
  return pts.length >= 2 ? pts : null;
}

// Build one colour-grading range from crs ColorGrade* keys, falling back to the
// older SplitToning* keys when present. Returns null if nothing is set.
function readGradeRange(
  xml: string,
  gradeKey: string,
  splitKey?: string,
): ColorGradingRange | null {
  let hue = readCrsRange(xml, `ColorGrade${gradeKey}Hue`, 0, 360);
  let sat = readCrsRange(xml, `ColorGrade${gradeKey}Sat`, 0, 100);
  const luma = readCrsRange(xml, `ColorGrade${gradeKey}Lum`, -100, 100);
  if ((hue == null || sat == null) && splitKey) {
    hue = hue ?? readCrsRange(xml, `SplitToning${splitKey}Hue`, 0, 360);
    sat = sat ?? readCrsRange(xml, `SplitToning${splitKey}Saturation`, 0, 100);
  }
  if (hue == null && sat == null && luma == null) return null;
  return { hue: hue ?? 0, sat: sat ?? 0, luma: luma ?? 0 };
}

// The Effects panel's post-crop vignette. Plain Vignette* keys are lens
// vignetting correction, a different adjustment, and are not read.
function readVignette(xml: string): VignetteParams | null {
  const amount = readCrsRange(xml, "PostCropVignetteAmount", -100, 100);
  const midpoint = readCrsRange(xml, "PostCropVignetteMidpoint", 0, 100);
  const roundness = readCrsRange(xml, "PostCropVignetteRoundness", -100, 100);
  const feather = readCrsRange(xml, "PostCropVignetteFeather", 0, 100);
  const highlights = readCrsRange(xml, "PostCropVignetteHighlightContrast", 0, 100);
  if ([amount, midpoint, roundness, feather, highlights].every((v) => v == null)) return null;
  return {
    amount: amount ?? 0,
    midpoint: midpoint ?? 50,
    roundness: roundness ?? 0,
    feather: feather ?? 50,
    highlights: highlights ?? 0,
  };
}

// The Effects panel's grain. GrainFrequency is the Roughness slider; Lightroom
// has no colour grain, so it stays mono. Safelight's grain size starts at 25.
function readGrain(xml: string): GrainParams | null {
  const amount = readCrsRange(xml, "GrainAmount", 0, 100);
  const size = readCrsRange(xml, "GrainSize", 25, 100);
  const roughness = readCrsRange(xml, "GrainFrequency", 0, 100);
  if (amount == null && size == null && roughness == null) return null;
  return { amount: amount ?? 0, size: size ?? 25, roughness: roughness ?? 50, color: 0 };
}

// Every preset embeds its profile as a crs:Look whose parameters (tone curve
// included) describe how the profile renders, not what the preset adjusts.
function withoutEmbeddedLook(xml: string): string {
  return xml.replace(/<crs:Look\b[\s\S]*?<\/crs:Look>/g, "");
}

function unescapeXml(text: string): string {
  return text
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

function readPresetName(xml: string): string | null {
  // <crs:Name><rdf:Alt><rdf:li xml:lang="x-default">My Preset</rdf:li>…
  const alt = xml.match(/<crs:Name>[\s\S]*?<rdf:li[^>]*>([^<]+)<\/rdf:li>/);
  if (alt) return unescapeXml(alt[1].trim());
  const plain = readCrsRaw(xml, "Name");
  return plain ? unescapeXml(plain.trim()) : null;
}

const RDF_NS_DECLARED = /\sxmlns:rdf\s*=\s*["']http:\/\/www\.w3\.org\/1999\/02\/22-rdf-syntax-ns#["']/;

/** The regex reads below would take settings out of a truncated or broken
 *  file as readily as from a whole one, so the packet's structure is checked
 *  first: the namespaces it uses are declared and its elements are closed. */
function isWholePacket(xml: string): boolean {
  if (!RDF_NS_DECLARED.test(xml) || !/<\/rdf:RDF\s*>/.test(xml)) return false;
  if (!/\sxmlns:crs\s*=/.test(xml)) return false;
  if (/<x:xmpmeta\b/.test(xml) && !/<\/x:xmpmeta\s*>/.test(xml)) return false;
  const opened = (xml.match(/<rdf:Description\b[^>]*>/g) ?? []).filter((tag) => !/\/\s*>$/.test(tag)).length;
  const closed = (xml.match(/<\/rdf:Description\s*>/g) ?? []).length;
  return opened === closed;
}

/** The reason a damaged preset fails with, keyed for translation. */
export const DAMAGED = "the file is damaged or incomplete";

/** Parse a Lightroom/ACR .xmp preset. Returns null if it has no recognizable
 *  crs: develop settings, and throws, with the reason the Presets panel shows,
 *  when the file is damaged. */
export function parseLightroomXmp(
  source: string,
  fallbackName = "Imported preset",
): { name: string; params: Partial<DevelopParams> } | null {
  if (!source.includes("crs:")) return null;
  if (!isWholePacket(source)) throw new Error(DAMAGED);

  const xml = withoutEmbeddedLook(source);
  const params: Partial<DevelopParams> = {};

  for (const { crs, param, min, max } of SCALARS) {
    const key = crs.find((k) => readCrsRaw(xml, k) != null);
    const n = key ? readCrsRange(xml, key, min, max) : null;
    if (n != null) params[param] = n;
  }

  const temperature = readCrsNum(xml, "Temperature");
  if (temperature != null && temperature >= KELVIN_MIN) {
    params.temperature = Math.min(temperature, KELVIN_MAX);
  }
  // Temperature and tint are one white balance, so a tint without its
  // temperature would leave the photo half balanced. As Shot and Auto are one
  // photo's own balance, not an adjustment to carry onto other photos.
  const balance = readCrsRaw(xml, "WhiteBalance");
  if (temperature != null && params.temperature === undefined) delete params.tint;
  if (balance != null && balance.trim() !== "Custom") {
    delete params.temperature;
    delete params.tint;
  }

  const hue = zeroHSL();
  const saturation = zeroHSL();
  const luminance = zeroHSL();
  let hslTouched = false;
  for (const { crs, ch } of HSL_COLORS) {
    const h = readCrsRange(xml, `HueAdjustment${crs}`, -100, 100);
    const s = readCrsRange(xml, `SaturationAdjustment${crs}`, -100, 100);
    const l = readCrsRange(xml, `LuminanceAdjustment${crs}`, -100, 100);
    if (h != null) { hue[ch] = h; hslTouched = true; }
    if (s != null) { saturation[ch] = s; hslTouched = true; }
    if (l != null) { luminance[ch] = l; hslTouched = true; }
  }
  if (hslTouched) params.hsl = { hue, saturation, luminance };

  // Tone curves (Process 2012)
  const rgb = parseCurve(xml, "ToneCurvePV2012");
  const red = parseCurve(xml, "ToneCurvePV2012Red");
  const green = parseCurve(xml, "ToneCurvePV2012Green");
  const blue = parseCurve(xml, "ToneCurvePV2012Blue");
  if (rgb || red || green || blue) {
    const identity = [{ x: 0, y: 0 }, { x: 1, y: 1 }];
    params.toneCurve = {
      rgb: rgb ?? identity,
      red: red ?? identity,
      green: green ?? identity,
      blue: blue ?? identity,
    };
  }

  // Colour grading (best-effort: ColorGrade*, SplitToning* fallback)
  const shadows = readGradeRange(xml, "Shadow", "Shadow");
  const midtones = readGradeRange(xml, "Midtone");
  const highlights = readGradeRange(xml, "Highlight", "Highlight");
  const global = readGradeRange(xml, "Global");
  if (shadows || midtones || highlights || global) {
    const zero: ColorGradingRange = { hue: 0, sat: 0, luma: 0 };
    params.colorGrading = {
      shadows: shadows ?? zero,
      midtones: midtones ?? zero,
      highlights: highlights ?? zero,
      global: global ?? zero,
      shadowRange: 50,
      highlightRange: 50,
    };
  }

  const vignette = readVignette(xml);
  if (vignette) params.vignette = vignette;
  const grain = readGrain(xml);
  if (grain) params.grain = grain;

  // Safelight has no black-and-white mode, so full desaturation is the nearest
  // look. Lightroom ignores Saturation in black and white, so it is overridden.
  if (readCrsBool(xml, "ConvertToGrayscale")) params.saturation = -100;

  if (Object.keys(params).length === 0) return null;
  return { name: readPresetName(xml) ?? fallbackName, params };
}
