import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { availableParallelism } from "node:os";
import { resolve } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { ATHLETE, bodyTypeOffsets, macroTargetsFor, parseObj, parseTarget, vertexNormals } from "./athlete-shapes.mjs";

const tools = process.argv[2];
if (!tools) throw new Error("Usage: node optimize-athlete.mjs <folder with the glTF tools installed>");
const need = createRequire(resolve(tools, "package.json"));
const { NodeIO } = need("@gltf-transform/core");
const { ALL_EXTENSIONS, EXTMeshoptCompression, EXTTextureWebP } = need("@gltf-transform/extensions");
const { prune, quantize } = need("@gltf-transform/functions");
const { MeshoptEncoder, MeshoptDecoder } = need("meshoptimizer");
const sharp = need("sharp");

// MakeHuman 1.x system assets, released under CC0 (see LICENSE.ASSETS.md).
const ASSETS = "https://media.githubusercontent.com/media/dmaugis/makehuman-py3-assets/2f4033a364a7e97479e17ed630ccb999395730c6/base/";
const SOURCES = {
  skin: ["skins/textures/young_lightskinned_male_diffuse.png", "862a26e335e958b70534cb5f0d7c47ef30ab148a56c42b3e9da969cf76f12963"],
  hair: ["hair/short02/short02_diffuse.png", "47fe33831a3929567c733356dd66243116e05df2ace1f884ddca0080b728229f"],
  hairNormal: ["hair/short02/short02_normal.png", "2cfac7619f8eec77dd90df979d912415058f4f0fc16940cba40a8eb1ae6d74b5"],
};

// MakeHuman 1.x base mesh and macro targets, released under CC0 (see LICENSE.ASSETS.md).
const MAKEHUMAN = "https://raw.githubusercontent.com/makehumancommunity/makehuman/a8bc2d54ff0ac92e78ff71431b1023eda42bf482/makehuman/data/";
const MAKEHUMAN_BASE = ["3dobjs/base.obj", "8e761e6624b8f54536409135d1636da63b32486a90d4897f84e121d144f6fb4c"];
const MAKEHUMAN_TARGETS = {
  "caucasian-female-young": "118379f6e8ba9266247fdb8788a20e1df40a239f97ced0b9905bcbcc74f6e820",
  "caucasian-male-young": "70e228ba7164737dae664454394536fc5935fa48d333c1a97d77e2dc6eacc5f5",
  "universal-female-young-averagemuscle-minweight": "e53a4afc87ac2703460a59e8290b1111478aeee5c02ece6735328c1f8c62eb63",
  "universal-female-young-averagemuscle-maxweight": "3648e7f9b34d947726161b563b90ba92b29860bac4c4f82aea3cec37bad2bb4e",
  "universal-female-young-minmuscle-maxweight": "66600ccaea3d4c54b1427c81f49160a7cbb2794fbcb7a695ec6e6a4743d72364",
  "universal-male-young-averagemuscle-minweight": "fac0d53b7051f4d1f06230d0b419e916eb5bae5ce67c031a9998fdde05229755",
  "universal-male-young-averagemuscle-maxweight": "3e77ff5a07a9b870db5226507e1cf8a295f0e09c109fb72142770f5f50427b5e",
  "universal-male-young-minmuscle-maxweight": "14580444f1480b1c6b396973f8c040cc36e5ca8914addf17d11c5a023a958de2",
};
// Body types the viewer offers, as MakeHuman macro values; the athlete itself is male-average.
// Heavier takes some muscle away too: at average muscle, MakeHuman's heaviest body looks almost
// like the athlete, and at no muscle the belly hides the hips in side views.
const BODY_TYPES = {
  "female-lighter": { gender: 0, muscle: 0.5, weight: 0 },
  "female-average": { gender: 0, muscle: 0.5, weight: 0.5 },
  "female-heavier": { gender: 0, muscle: 0.25, weight: 1 },
  "male-lighter": { gender: 1, muscle: 0.5, weight: 0 },
  "male-heavier": { gender: 1, muscle: 0.25, weight: 1 },
};

const QUANTIZED_EXCEPT_SHADER_POSITIONS = /^(NORMAL|TEXCOORD_0|WEIGHTS_0)$/;

async function source([path, sha256], from = ASSETS) {
  const response = await fetch(from + path);
  if (!response.ok) throw new Error(`${path}: HTTP ${response.status}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  const actual = createHash("sha256").update(bytes).digest("hex");
  if (actual !== sha256) throw new Error(`${path}: expected sha256 ${sha256}, got ${actual}`);
  return bytes;
}

const webp = (image, size, quality) =>
  sharp(image).resize(size, size).webp({ quality, alphaQuality: 90, effort: 6 }).toBuffer();

const file = new URL("athlete.glb.gz", import.meta.url);
await Promise.all([MeshoptEncoder.ready, MeshoptDecoder.ready]);
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS)
  .registerDependencies({ "meshopt.encoder": MeshoptEncoder, "meshopt.decoder": MeshoptDecoder });
const doc = await io.readBinary(gunzipSync(readFileSync(file)));
const positions = () => {
  const hash = createHash("sha256");
  for (const mesh of doc.getRoot().listMeshes()) hash.update(mesh.listPrimitives()[0].getAttribute("POSITION").getArray());
  return hash.digest("hex");
};
const before = positions();
const material = (name) => {
  const found = doc.getRoot().listMaterials().find((m) => m.getName() === name);
  if (!found) throw new Error(`The model has no material named ${name}`);
  return found;
};

await addBodyTypes();
const skin = material("MakeHuman Skin").getBaseColorTexture();
skin.setImage(await webp(await source(SOURCES.skin), 2048, 82)).setMimeType("image/webp");
const hair = material("short02");
hair.getBaseColorTexture().setImage(await webp(await source(SOURCES.hair), 1024, 82)).setMimeType("image/webp");
const hairNormal = hair.getNormalTexture() ?? doc.createTexture("short02_normal");
hairNormal.setImage(await webp(await source(SOURCES.hairNormal), 1024, 85)).setMimeType("image/webp");
hair.setNormalTexture(hairNormal);
for (const texture of doc.getRoot().listTextures()) {
  if (texture.getMimeType() === "image/webp") continue;
  const { width } = await sharp(texture.getImage()).metadata();
  texture.setImage(await webp(texture.getImage(), width, 82)).setMimeType("image/webp");
}
doc.createExtension(EXTTextureWebP).setRequired(true);

// Body types are morph targets on every mesh, so clothes, hair and shoes change with the body.
// They replace the ones from an earlier run; the bones and the base vertices never change.
// The first pass gives each body type its full shape. contactLimits() in render.js then poses
// every motion in a browser, and the second pass flattens the body where it would go into a pad,
// a bar or the floor.
async function addBodyTypes() {
  const needed = macroTargetsFor([ATHLETE, ...Object.values(BODY_TYPES)]);
  const missing = needed.filter((name) => !MAKEHUMAN_TARGETS[name]);
  if (missing.length) throw new Error(`Pin these MakeHuman targets first: ${missing.join(", ")}`);
  const base = parseObj((await source(MAKEHUMAN_BASE, MAKEHUMAN)).toString("utf8"));
  const targets = Object.fromEntries(await Promise.all(needed.map(async (name) =>
    [name, parseTarget((await source([`targets/macrodetails/${name}.target`, MAKEHUMAN_TARGETS[name]], MAKEHUMAN)).toString("utf8"), base.v.length)])));
  const read = (accessor) => {
    const out = new Float32Array(accessor.getCount() * accessor.getElementSize()), element = [];
    for (let i = 0; i < accessor.getCount(); i++) out.set(accessor.getElement(i, element), i * accessor.getElementSize());
    return out;
  };
  const meshes = doc.getRoot().listMeshes(), primitive = (mesh) => mesh.listPrimitives()[0];
  const skinMesh = meshes.find((mesh) => primitive(mesh).getMaterial()?.getName() === "MakeHuman Skin");
  const joints = doc.getRoot().listSkins()[0].listJoints();
  const body = primitive(skinMesh);
  const input = {
    skin: {
      position: read(body.getAttribute("POSITION")), uv: read(body.getAttribute("TEXCOORD_0")), garment: read(body.getAttribute("_GARMENT")),
      joints: read(body.getAttribute("JOINTS_0")), weights: read(body.getAttribute("WEIGHTS_0")), index: body.getIndices().getArray(),
    },
    skeleton: joints.map((joint) => ({ name: joint.getName(), parent: joints.indexOf(joint.getParentNode()), position: joint.getWorldTranslation() })),
    attached: Object.fromEntries(meshes.filter((mesh) => mesh !== skinMesh).map((mesh) => [mesh.getName(), read(primitive(mesh).getAttribute("POSITION"))])),
    makehuman: { base, targets }, shapes: BODY_TYPES,
  };
  const setTargets = (offsets) => {
    for (const mesh of meshes) {
      const p = primitive(mesh), names = mesh.getExtras().targetNames ?? [], keep = names.map((name) => !Object.hasOwn(BODY_TYPES, name));
      p.listTargets().forEach((target, i) => { if (!keep[i]) target.dispose(); });
      const position = read(p.getAttribute("POSITION")), index = p.getIndices().getArray(), normals = vertexNormals(position, index), kept = names.filter((_, i) => keep[i]);
      for (const name of Object.keys(BODY_TYPES)) {
        const offset = mesh === skinMesh ? offsets.skin[name] : offsets.attached[mesh.getName()][name];
        // Offsets stay under 10 cm, so a normalized int16 keeps them to 0.03 mm.
        const stored = Int16Array.from(offset, (v) => { if (Math.abs(v) >= 1) throw new Error(`${name} moves a vertex ${v} m`); return Math.round(v * 32767); });
        const turned = vertexNormals(position.map((v, i) => v + offset[i]), index).map((v, i) => Math.max(-1, Math.min(1, v - normals[i])));
        p.addTarget(doc.createPrimitiveTarget(name)
          .setAttribute("POSITION", doc.createAccessor().setType("VEC3").setArray(stored).setNormalized(true))
          .setAttribute("NORMAL", doc.createAccessor().setType("VEC3").setArray(turned)));
        kept.push(name);
      }
      mesh.setExtras({ ...mesh.getExtras(), targetNames: kept }).setWeights(kept.map(() => 0));
    }
  };
  setTargets(bodyTypeOffsets(input));
  setTargets(bodyTypeOffsets({ ...input, limits: await contactLimits() }));
}

// Runs contactLimits() on the model as it is now, in the viewer page, in headless Chromium: each
// page takes every few motions, and a vertex keeps the smallest share any page finds.
async function contactLimits() {
  const { chromium } = need("playwright-core");
  const { studioDocument } = createRequire(import.meta.url)("./build.cjs");
  const model = gzipSync(await io.writeBinary(doc)).toString("base64"), html = studioDocument();
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM, args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
  // Each page runs in a context of its own, so in a renderer process of its own.
  const open = async () => { const page = await (await browser.newContext()).newPage(); await page.setContent(html, { waitUntil: "load" }); return page; };
  const run = (page, keys) => page.evaluate(async ({ model, keys }) => {
    const figures = await Fig3D.createFigures(Uint8Array.from(atob(model), (c) => c.charCodeAt(0)), { editable: true });
    return Object.fromEntries(Object.entries(figures.contactLimits(keys)).map(([name, share]) => [name, Array.from(share)]));
  }, { model, keys });
  try {
    const motions = await (await open()).evaluate(() => Object.keys(Fig3D.MOTIONS));
    const pages = Math.min(motions.length, Math.max(1, availableParallelism() - 2));
    const parts = await Promise.all(Array.from({ length: pages }, async (_, p) => run(await open(), motions.filter((_, i) => i % pages === p))));
    return Object.fromEntries(Object.keys(parts[0]).map((name) => [name, Float32Array.from(parts[0][name], (_, i) => Math.min(...parts.map((part) => part[name][i])))]));
  } finally {
    await browser.close();
  }
}

for (const mesh of doc.getRoot().listMeshes()) for (const primitive of mesh.listPrimitives()) {
  const garment = primitive.getAttribute("_GARMENT");
  if (garment?.getArray() instanceof Float32Array) garment.setArray(Uint8Array.from(garment.getArray()));
  // The export has weights down to -0.003, which quantize() rejects. Clamp them and renormalise.
  const weights = primitive.getAttribute("WEIGHTS_0").getArray();
  if (!(weights instanceof Float32Array)) continue;
  for (let i = 0; i < weights.length; i += 4) {
    for (let k = 0; k < 4; k++) weights[i + k] = Math.max(0, weights[i + k]);
    const sum = weights[i] + weights[i + 1] + weights[i + 2] + weights[i + 3];
    for (let k = 0; k < 4; k++) weights[i + k] /= sum;
  }
}
await doc.transform(
  quantize({ pattern: QUANTIZED_EXCEPT_SHADER_POSITIONS, quantizeNormal: 8, quantizeTexcoord: 14, quantizeWeight: 8, cleanup: false }),
  prune({ propertyTypes: ["Accessor"] }),
);
// quantize() swaps tied weights on every run. One fixed order (heavier first, then lower joint;
// joint 0 for an unused slot) keeps a rebuild byte for byte the same.
for (const mesh of doc.getRoot().listMeshes()) for (const primitive of mesh.listPrimitives()) {
  const joints = primitive.getAttribute("JOINTS_0"), weights = primitive.getAttribute("WEIGHTS_0"), j = [], w = [];
  for (let i = 0; i < joints.getCount(); i++) {
    joints.getElement(i, j); weights.getElement(i, w);
    const order = [0, 1, 2, 3].sort((a, b) => w[b] - w[a] || j[a] - j[b]);
    joints.setElement(i, order.map((k) => (w[k] ? j[k] : 0)));
    weights.setElement(i, order.map((k) => w[k]));
  }
}
if (positions() !== before) throw new Error("Vertex positions or order changed; foot-training.js depends on both");
doc.createExtension(EXTMeshoptCompression).setRequired(true)
  .setEncoderOptions({ method: EXTMeshoptCompression.EncoderMethod.QUANTIZE });

const glb = await io.writeBinary(doc);
writeFileSync(file, gzipSync(glb, { level: 9 }));
console.log(`athlete.glb.gz: ${glb.length} bytes unpacked, ${readFileSync(file).length} bytes gzipped`);
