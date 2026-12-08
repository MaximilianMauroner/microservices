import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";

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

const QUANTIZED_EXCEPT_SHADER_POSITIONS = /^(NORMAL|TEXCOORD_0|WEIGHTS_0)$/;

async function source([path, sha256]) {
  const response = await fetch(ASSETS + path);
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
if (positions() !== before) throw new Error("Vertex positions or order changed; foot-training.js depends on both");
doc.createExtension(EXTMeshoptCompression).setRequired(true)
  .setEncoderOptions({ method: EXTMeshoptCompression.EncoderMethod.QUANTIZE });

const glb = await io.writeBinary(doc);
writeFileSync(file, gzipSync(glb, { level: 9 }));
console.log(`athlete.glb.gz: ${glb.length} bytes unpacked, ${readFileSync(file).length} bytes gzipped`);
