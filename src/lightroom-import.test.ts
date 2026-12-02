// Tests for Lightroom (.xmp) preset parsing.
// Run with: node --experimental-strip-types src/lightroom-import.test.ts

import { readFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { parseLightroomXmp } from "./lightroom-import.ts";

let failures = 0;
function check(name: string, cond: boolean) {
  if (cond) {
    console.log(`  ✓ ${name}`);
  } else {
    console.log(`  ✗ ${name}`);
    failures++;
  }
}

// A minimal preset: crs: attributes on the top-level description, plus any
// child elements.
function preset(attrs: string, body = ""): string {
  return `<?xml version="1.0"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/">
  <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
    <rdf:Description xmlns:crs="http://ns.adobe.com/camera-raw-settings/1.0/"
      ${attrs}>
      ${body}
    </rdf:Description>
  </rdf:RDF>
</x:xmpmeta>`;
}

// The profile Lightroom embeds in every preset. Its parameters describe how the
// profile renders, not what the preset adjusts.
const ADOBE_COLOR_LOOK = `<crs:Look>
        <rdf:Description crs:Name="Adobe Color" crs:Amount="1">
          <crs:Parameters>
            <rdf:Description crs:ProcessVersion="11.0" crs:Clarity2012="+40">
              <crs:ToneCurvePV2012>
                <rdf:Seq>
                  <rdf:li>0, 0</rdf:li>
                  <rdf:li>22, 16</rdf:li>
                  <rdf:li>255, 255</rdf:li>
                </rdf:Seq>
              </crs:ToneCurvePV2012>
            </rdf:Description>
          </crs:Parameters>
        </rdf:Description>
      </crs:Look>`;

// 1 — attribute form (how Lightroom usually writes presets)
function testAttributeForm() {
  console.log("Testing attribute-form crs: parsing...");
  const xml = `<?xml version="1.0"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/">
  <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
    <rdf:Description xmlns:crs="http://ns.adobe.com/camera-raw-settings/1.0/"
      crs:Exposure2012="+1.50"
      crs:Contrast2012="+25"
      crs:Highlights2012="-40"
      crs:Saturation="-100"
      crs:Temperature="5500"
      crs:Sharpness="60">
      <crs:Name><rdf:Alt><rdf:li xml:lang="x-default">B&amp;W Punch</rdf:li></rdf:Alt></crs:Name>
    </rdf:Description>
  </rdf:RDF>
</x:xmpmeta>`;
  const r = parseLightroomXmp(xml);
  check("returns a result", r != null);
  if (!r) return;
  check("exposure 1.5", r.params.exposure === 1.5);
  check("contrast 25", r.params.contrast === 25);
  check("highlights -40", r.params.highlights === -40);
  check("saturation -100", r.params.saturation === -100);
  check("temperature 5500", r.params.temperature === 5500);
  check("sharpening 60", r.params.sharpening === 60);
  check("preset name from crs:Name", r.name === "B&W Punch");
  console.log("");
}

// 2 — element form + HSL + tone curve
function testElementFormHslCurve() {
  console.log("Testing element-form + HSL + tone curve...");
  const xml = `<?xml version="1.0"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/">
  <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
    <rdf:Description xmlns:crs="http://ns.adobe.com/camera-raw-settings/1.0/">
      <crs:Exposure2012>-0.25</crs:Exposure2012>
      <crs:SaturationAdjustmentRed>-80</crs:SaturationAdjustmentRed>
      <crs:SaturationAdjustmentAqua>+30</crs:SaturationAdjustmentAqua>
      <crs:LuminanceAdjustmentBlue>-15</crs:LuminanceAdjustmentBlue>
      <crs:ToneCurvePV2012>
        <rdf:Seq>
          <rdf:li>0, 0</rdf:li>
          <rdf:li>128, 150</rdf:li>
          <rdf:li>255, 255</rdf:li>
        </rdf:Seq>
      </crs:ToneCurvePV2012>
    </rdf:Description>
  </rdf:RDF>
</x:xmpmeta>`;
  const r = parseLightroomXmp(xml);
  check("returns a result", r != null);
  if (!r) return;
  check("exposure -0.25 (element form)", r.params.exposure === -0.25);
  check("HSL red sat -80", r.params.hsl?.saturation.red === -80);
  check("HSL aqua sat +30", r.params.hsl?.saturation.aqua === 30);
  check("HSL blue luminance -15", r.params.hsl?.luminance.blue === -15);
  check("HSL untouched channel stays 0", r.params.hsl?.saturation.green === 0);
  const rgb = r.params.toneCurve?.rgb;
  check("tone curve has 3 points", rgb?.length === 3);
  check("curve x normalized to 0..1", rgb?.[1].x === 128 / 255);
  check("curve y normalized to 0..1", rgb?.[1].y === 150 / 255);
  check("untouched red channel is identity", r.params.toneCurve?.red.length === 2);
  console.log("");
}

// 3 — non-XMP / no crs content → null
function testNonXmp() {
  console.log("Testing non-preset input...");
  check("plain text → null", parseLightroomXmp("not xml at all") === null);
  check(
    "xmp without crs → null",
    parseLightroomXmp('<x:xmpmeta><rdf:Description xmlns:dc="..."/></x:xmpmeta>') === null,
  );
  console.log("");
}

// 4 — Effects panel post-crop vignette
function testPostCropVignette() {
  console.log("Testing post-crop vignette...");
  const full = parseLightroomXmp(preset(`
      crs:PostCropVignetteAmount="-25"
      crs:PostCropVignetteMidpoint="35"
      crs:PostCropVignetteRoundness="-20"
      crs:PostCropVignetteFeather="70"
      crs:PostCropVignetteHighlightContrast="40"
      crs:VignetteAmount="-50"`));
  check(
    "all five post-crop keys map to vignette",
    isDeepStrictEqual(full?.params.vignette, {
      amount: -25, midpoint: 35, roundness: -20, feather: 70, highlights: 40,
    }),
  );

  const amountOnly = parseLightroomXmp(preset(`crs:PostCropVignetteAmount="-30"`));
  check(
    "missing post-crop keys take Lightroom's defaults",
    isDeepStrictEqual(amountOnly?.params.vignette, {
      amount: -30, midpoint: 50, roundness: 0, feather: 50, highlights: 0,
    }),
  );

  const lensOnly = parseLightroomXmp(preset(`
      crs:Exposure2012="+0.50"
      crs:VignetteAmount="-50"
      crs:VignetteMidpoint="30"`));
  check("lens vignetting correction is not a vignette", lensOnly?.params.vignette === undefined);
  console.log("");
}

// 5 — Effects panel grain
function testGrain() {
  console.log("Testing grain...");
  const full = parseLightroomXmp(preset(`
      crs:GrainAmount="35"
      crs:GrainSize="60"
      crs:GrainFrequency="70"`));
  check(
    "amount, size and frequency map to grain",
    isDeepStrictEqual(full?.params.grain, { amount: 35, size: 60, roughness: 70, color: 0 }),
  );

  const amountOnly = parseLightroomXmp(preset(`crs:GrainAmount="20"`));
  check(
    "missing grain keys take Lightroom's defaults",
    isDeepStrictEqual(amountOnly?.params.grain, { amount: 20, size: 25, roughness: 50, color: 0 }),
  );
  console.log("");
}

// 6 — the embedded profile (crs:Look) is not part of the preset's adjustments
function testEmbeddedLookIgnored() {
  console.log("Testing embedded crs:Look is ignored...");
  const noOwnCurve = parseLightroomXmp(
    preset(`crs:Exposure2012="+0.30"`, ADOBE_COLOR_LOOK),
    "Fallback",
  );
  check("profile curve is not imported as a user curve", noOwnCurve?.params.toneCurve === undefined);
  check("profile scalars are not imported", noOwnCurve?.params.clarity === undefined);
  check("profile name is not the preset name", noOwnCurve?.name === "Fallback");

  const lookFirst = parseLightroomXmp(preset(`crs:Exposure2012="+0.30"`, `${ADOBE_COLOR_LOOK}
      <crs:ToneCurvePV2012>
        <rdf:Seq>
          <rdf:li>0, 24</rdf:li>
          <rdf:li>255, 245</rdf:li>
        </rdf:Seq>
      </crs:ToneCurvePV2012>`));
  check(
    "preset's own curve wins when the Look comes first",
    isDeepStrictEqual(lookFirst?.params.toneCurve?.rgb, [
      { x: 0, y: 24 / 255 },
      { x: 1, y: 245 / 255 },
    ]),
  );
  console.log("");
}

// 7 — a real Lightroom Classic export
function testWarmMatteFixture() {
  console.log("Testing Lightroom Classic fixture (Warm Matte)...");
  const xml = readFileSync(new URL("./__fixtures__/warm-matte.xmp", import.meta.url), "utf8");
  const r = parseLightroomXmp(xml);
  check("returns a result", r != null);
  if (!r) return;
  check("name", r.name === "Warm Matte");
  check(
    "vignette",
    isDeepStrictEqual(r.params.vignette, {
      amount: -15, midpoint: 50, roundness: 0, feather: 50, highlights: 0,
    }),
  );
  check(
    "grain",
    isDeepStrictEqual(r.params.grain, { amount: 20, size: 25, roughness: 50, color: 0 }),
  );
  check(
    "rgb curve is the preset's, not the profile's",
    isDeepStrictEqual(r.params.toneCurve?.rgb, [
      { x: 0, y: 24 / 255 },
      { x: 64 / 255, y: 60 / 255 },
      { x: 192 / 255, y: 200 / 255 },
      { x: 1, y: 245 / 255 },
    ]),
  );

  const withoutOwnCurve = xml.replace(
    /<crs:ToneCurvePV2012>[\s\S]*?<\/crs:ToneCurvePV2012>/,
    "",
  );
  const stripped = parseLightroomXmp(withoutOwnCurve);
  check(
    "without its own rgb curve, rgb stays identity",
    isDeepStrictEqual(stripped?.params.toneCurve?.rgb, [
      { x: 0, y: 0 },
      { x: 1, y: 1 },
    ]),
  );
  console.log("");
}

function testGrayscale() {
  console.log("Testing black-and-white presets...");
  const attr = parseLightroomXmp(preset(`
      crs:ConvertToGrayscale="True"
      crs:Contrast2012="+20"
      crs:Saturation="+30"`));
  check("ConvertToGrayscale desaturates fully", attr?.params.saturation === -100);
  check("the rest of the preset still maps", attr?.params.contrast === 20);
  const element = parseLightroomXmp(preset("", "<crs:ConvertToGrayscale>True</crs:ConvertToGrayscale>"));
  check("element form desaturates too", element?.params.saturation === -100);
  const colour = parseLightroomXmp(preset(`crs:ConvertToGrayscale="False" crs:Saturation="+30"`));
  check("a colour preset keeps its saturation", colour?.params.saturation === 30);
  console.log("");
}

function testClamping() {
  console.log("Testing clamping to Safelight's ranges...");
  const r = parseLightroomXmp(preset(`
      crs:WhiteBalance="Custom"
      crs:Exposure2012="+7.25"
      crs:Contrast2012="+150"
      crs:Sharpness="160"
      crs:SharpenRadius="+4.0"
      crs:Temperature="60000"
      crs:Tint="-200"
      crs:HueAdjustmentRed="+150"
      crs:ColorGradeShadowHue="400"
      crs:ColorGradeShadowSat="120"
      crs:PostCropVignetteAmount="-150"
      crs:GrainAmount="120"
      crs:GrainSize="10"`,
    `<crs:ToneCurvePV2012><rdf:Seq><rdf:li>0, 0</rdf:li><rdf:li>300, 280</rdf:li></rdf:Seq></crs:ToneCurvePV2012>`));
  const p = r?.params;
  check("exposure clamps to 5", p?.exposure === 5);
  check("contrast clamps to 100", p?.contrast === 100);
  check("sharpening clamps to 150", p?.sharpening === 150);
  check("sharpen radius clamps to 3", p?.sharpenRadius === 3);
  check("temperature clamps to 50000", p?.temperature === 50000);
  check("tint clamps to -150", p?.tint === -150);
  check("HSL clamps to 100", p?.hsl?.hue.red === 100);
  check("grade hue clamps to 360", p?.colorGrading?.shadows.hue === 360);
  check("grade saturation clamps to 100", p?.colorGrading?.shadows.sat === 100);
  check("vignette amount clamps to -100", p?.vignette?.amount === -100);
  check("grain amount clamps to 100", p?.grain?.amount === 100);
  check("grain size clamps to 25", p?.grain?.size === 25);
  check("curve points clamp to 1", isDeepStrictEqual(p?.toneCurve?.rgb[1], { x: 1, y: 1 }));
  console.log("");
}

function testWhiteBalance() {
  console.log("Testing white balance...");
  const asShot = parseLightroomXmp(preset(`
      crs:WhiteBalance="As Shot"
      crs:Temperature="5500"
      crs:Tint="+10"
      crs:Exposure2012="+0.5"`));
  check("an As Shot preset carries no temperature", asShot?.params.temperature === undefined);
  check("an As Shot preset carries no tint", asShot?.params.tint === undefined);
  const custom = parseLightroomXmp(preset(`crs:WhiteBalance="Custom" crs:Temperature="5500" crs:Tint="+10"`));
  check("a Custom balance keeps its temperature", custom?.params.temperature === 5500);
  check("a Custom balance keeps its tint", custom?.params.tint === 10);
  const notKelvin = parseLightroomXmp(preset(`crs:Temperature="+20" crs:Tint="+10" crs:Exposure2012="+0.5"`));
  check("a temperature below 2000 K is not a Kelvin value", notKelvin?.params.temperature === undefined);
  check("its tint goes with it", notKelvin?.params.tint === undefined);
  const customLow = parseLightroomXmp(preset(`crs:WhiteBalance="Custom" crs:Temperature="1500" crs:Tint="+20" crs:Exposure2012="+0.2"`));
  check("a Custom balance below 2000 K drops its temperature", customLow?.params.temperature === undefined);
  check("and its tint, as Lightroom Preset Importer does", customLow?.params.tint === undefined);
  check("the rest of the preset still comes in", customLow?.params.exposure === 0.2);
  console.log("");
}

function testProcess2010Keys() {
  console.log("Testing Process 2010 keys...");
  const r = parseLightroomXmp(preset(`crs:Exposure="+1.00" crs:Clarity="+20" crs:Contrast="+25"`));
  check("Exposure is read when Exposure2012 is absent", r?.params.exposure === 1);
  check("Clarity is read when Clarity2012 is absent", r?.params.clarity === 20);
  check("2010 Contrast means something else and is not read", r?.params.contrast === undefined);
  const both = parseLightroomXmp(preset(`crs:Exposure="+1.00" crs:Exposure2012="+2.00"`));
  check("Exposure2012 wins over Exposure", both?.params.exposure === 2);
  console.log("");
}

function throwsWith(fn: () => unknown): string | null {
  try {
    fn();
    return null;
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}

function testMalformed() {
  console.log("Testing damaged presets...");
  const truncated = `<?xml version="1.0"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/">
  <rdf:RDF>
    <rdf:Description xmlns:crs="http://ns.adobe.com/camera-raw-settings/1.0/"
      crs:Exposure2012="+1.00">
      <crs:Name><rdf:Alt><rdf:li xml:lang="x-default">Broken</rdf:li></rdf:Alt></crs:Name>`;
  const reason = throwsWith(() => parseLightroomXmp(truncated, "malformed"));
  check("a truncated preset is refused", reason !== null);
  check("with a reason saying the file is damaged", /damaged|incomplete/.test(reason ?? ""));
  const unclosed = preset(`crs:Exposure2012="+1.00"`).replace("</rdf:Description>", "");
  check("an unclosed Description is refused", throwsWith(() => parseLightroomXmp(unclosed)) !== null);
  const noRdfNs = preset(`crs:Exposure2012="+1.00"`).replace(/ xmlns:rdf="[^"]*"/, "");
  check("a missing rdf namespace is refused", throwsWith(() => parseLightroomXmp(noRdfNs)) !== null);
  const selfClosed = `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" xmlns:crs="http://ns.adobe.com/camera-raw-settings/1.0/" crs:Exposure2012="+1.00"/></rdf:RDF></x:xmpmeta>`;
  check("a self-closed Description is well formed", parseLightroomXmp(selfClosed)?.params.exposure === 1);
  check("a well-formed preset is not refused", throwsWith(() => parseLightroomXmp(preset(`crs:Exposure2012="+1.00"`))) === null);
  console.log("");
}

console.log("=== Lightroom Import Tests ===\n");
testAttributeForm();
testElementFormHslCurve();
testNonXmp();
testPostCropVignette();
testGrain();
testEmbeddedLookIgnored();
testWarmMatteFixture();
testGrayscale();
testClamping();
testWhiteBalance();
testProcess2010Keys();
testMalformed();

console.log("=========================");
if (failures === 0) {
  console.log("✓ All tests passed!");
} else {
  console.log(`✗ ${failures} checks failed`);
  process.exitCode = 1;
}
