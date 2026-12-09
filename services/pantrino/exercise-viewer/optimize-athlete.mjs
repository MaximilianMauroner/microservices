import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { availableParallelism } from "node:os";
import { resolve } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { ATHLETE, bodyTypes, fitProxy, macroTargetsFor, parseObj, parseTarget, pullIn, scalpAnchors, tieUp, vertexNormals } from "./athlete-shapes.mjs";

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
  femaleSkin: ["skins/textures/young_lightskinned_female_diffuse.png", "b2a6ac8cd4f9febdb447368e29c76cd68410bb66e46d9dcfa2d5f75126eea8fc"],
};
// The same assets' text files are not in Git LFS.
const ASSET_TEXT = "https://raw.githubusercontent.com/dmaugis/makehuman-py3-assets/2f4033a364a7e97479e17ed630ccb999395730c6/base/";
// Hair and eyebrows that only one sex's body types wear, fitted like MakeHuman fits them. The
// athlete's own short02 hair and eyebrow003 brows are the male ones.
const PROXIES = {
  ponytail01: {
    wornBy: "female",
    mhclo: ["hair/ponytail01/ponytail01.mhclo", "3b911fa4cc4fbb357d4e7500e33c1caed4fcb43bbd21670d3bcb366e769f18ef"],
    obj: ["hair/ponytail01/ponytail01.obj", "301d4bc80b60244a41fc99c052e329b8e183649815f002a119c963c04ad676cf"],
    texture: ["hair/ponytail01/ponytail01_diffuse.png", "dcb364300cac06ce8bef91b2f7c0970baf310898bbdd06b0c6b884ee9306eb97"], size: 256,
    // Tied up into a bun, drawn with the strands in this part of the texture.
    tieUp: [0.14, 0.10, 0.34, 0.30],
  },
  eyebrow001: {
    wornBy: "female",
    mhclo: ["eyebrows/eyebrow001/eyebrow001.mhclo", "649104e2413cd343e1e462f5cc8ed020b207b0fe39adddaeead88db24a522501"],
    obj: ["eyebrows/eyebrow001/eyebrow001.obj", "b5bd3783888e31ff89d1e232cdf6269f5cc951eb25780c94f2642fbe25831e1b"],
    texture: ["eyebrows/eyebrow001/eyebrow001.png", "9940f7d0b1b223709a19b05156ba6f6e9e4dbdbced02d7574f4d51d72c58967b"], size: 256,
  },
};
// render.js shows a mesh only for body types whose name starts with its wornBy, and gives the
// female body types this skin.
const WORN_BY = { short02: "male", eyebrow003: "male", ...Object.fromEntries(Object.entries(PROXIES).map(([name, proxy]) => [name, proxy.wornBy])) };
const FEMALE_SKIN = "MakeHuman Skin female";

// MakeHuman 1.x base mesh and macro targets, released under CC0 (see LICENSE.ASSETS.md).
const MAKEHUMAN = "https://raw.githubusercontent.com/makehumancommunity/makehuman/a8bc2d54ff0ac92e78ff71431b1023eda42bf482/makehuman/data/";
const MAKEHUMAN_BASE = ["3dobjs/base.obj", "8e761e6624b8f54536409135d1636da63b32486a90d4897f84e121d144f6fb4c"];
const MAKEHUMAN_TARGETS = {
  "caucasian-female-young": "118379f6e8ba9266247fdb8788a20e1df40a239f97ced0b9905bcbcc74f6e820",
  "caucasian-male-young": "70e228ba7164737dae664454394536fc5935fa48d333c1a97d77e2dc6eacc5f5",
  "universal-female-young-averagemuscle-minweight": "e53a4afc87ac2703460a59e8290b1111478aeee5c02ece6735328c1f8c62eb63",
  "universal-female-young-averagemuscle-maxweight": "3648e7f9b34d947726161b563b90ba92b29860bac4c4f82aea3cec37bad2bb4e",
  "universal-female-young-minmuscle-maxweight": "66600ccaea3d4c54b1427c81f49160a7cbb2794fbcb7a695ec6e6a4743d72364",
  "universal-female-young-minmuscle-minweight": "856167f0a03efedd69f91e1cbad065957c8e8fef6acaaaf5b85a32b0f018fa67",
  "universal-female-young-minmuscle-averageweight": "ab588aadac1ce474969f38b3dbc08c2dc081e861a223f70250e5cae135d054a3",
  "universal-male-young-averagemuscle-minweight": "fac0d53b7051f4d1f06230d0b419e916eb5bae5ce67c031a9998fdde05229755",
  "universal-male-young-averagemuscle-maxweight": "3e77ff5a07a9b870db5226507e1cf8a295f0e09c109fb72142770f5f50427b5e",
  "universal-male-young-minmuscle-maxweight": "14580444f1480b1c6b396973f8c040cc36e5ca8914addf17d11c5a023a958de2",
  "universal-male-young-minmuscle-minweight": "3af713db636eb41f32af5010981bad30efe743a3ab1d4a61c619c664b610a51a",
  "universal-male-young-minmuscle-averageweight": "aa2bd57c3d82cbcbaee3f35e75c7d03952bbb9624003d7ee6f1aa50e04bfa5ba",
};
// Body types the viewer offers, as MakeHuman macro values; the athlete itself is male-average.
// The athlete is lean and muscular, so lighter also takes some muscle away and goes 30 % past
// MakeHuman's lightest body: at weight 0 it hardly differs from average at phone size. Heavier
// takes some muscle away too: at average muscle,
// MakeHuman's heaviest body looks almost like the athlete, and at no muscle the belly hides the
// hips in side views.
const BODY_TYPES = {
  "female-lighter": { gender: 0, muscle: 0.25, weight: -0.3 },
  "female-average": { gender: 0, muscle: 0.5, weight: 0.5 },
  "female-heavier": { gender: 0, muscle: 0.25, weight: 1 },
  "male-lighter": { gender: 1, muscle: 0.25, weight: -0.3 },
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
// Proxies and the female skin come from their sources on every run; drop the ones of an earlier run.
for (const node of doc.getRoot().listNodes()) if (Object.hasOwn(PROXIES, node.getName())) {
  const mesh = node.getMesh(), material = mesh.listPrimitives()[0].getMaterial();
  material.getBaseColorTexture()?.dispose();
  // A target outlives its primitive and would keep its accessors in the file.
  for (const part of [material, ...mesh.listPrimitives().flatMap((p) => [...p.listTargets(), p]), mesh, node]) part.dispose();
}
for (const material of doc.getRoot().listMaterials()) if (material.getName() === FEMALE_SKIN) { material.getBaseColorTexture()?.dispose(); material.dispose(); }
const positions = () => {
  const hash = createHash("sha256");
  for (const mesh of doc.getRoot().listMeshes()) if (!Object.hasOwn(PROXIES, mesh.getName())) hash.update(mesh.listPrimitives()[0].getAttribute("POSITION").getArray());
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
// No mesh uses the female skin; render.js swaps it in for the female body types.
doc.createMaterial(FEMALE_SKIN).setBaseColorTexture(doc.createTexture(FEMALE_SKIN)
  .setImage(await webp(await source(SOURCES.femaleSkin), 1536, 82)).setMimeType("image/webp"));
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
  const primitive = (mesh) => mesh.listPrimitives()[0];
  const skinMesh = doc.getRoot().listMeshes().find((mesh) => primitive(mesh).getMaterial()?.getName() === "MakeHuman Skin");
  const joints = doc.getRoot().listSkins()[0].listJoints();
  const body = primitive(skinMesh);
  const skin = {
    position: read(body.getAttribute("POSITION")), uv: read(body.getAttribute("TEXCOORD_0")), garment: read(body.getAttribute("_GARMENT")),
    joints: read(body.getAttribute("JOINTS_0")), weights: read(body.getAttribute("WEIGHTS_0")), index: body.getIndices().getArray(),
  };
  await addProxies(skin, { base, targets }, doc.getRoot().listNodes().find((node) => node.getMesh() === skinMesh).getSkin());
  const meshes = doc.getRoot().listMeshes();
  for (const mesh of meshes) if (WORN_BY[mesh.getName()]) mesh.setExtras({ ...mesh.getExtras(), wornBy: WORN_BY[mesh.getName()] });
  const input = {
    skin,
    skeleton: joints.map((joint) => ({ name: joint.getName(), parent: joints.indexOf(joint.getParentNode()), position: joint.getWorldTranslation() })),
    attached: Object.fromEntries(meshes.filter((mesh) => mesh !== skinMesh).map((mesh) => [mesh.getName(), read(primitive(mesh).getAttribute("POSITION"))])),
    makehuman: { base, targets }, shapes: BODY_TYPES,
  };
  // Morph targets: each body type, and the flattening that some motions need on top of it.
  // shapes: { name: { offsets: { skin, attached }, over } }; a flattening target stores its
  // difference to `over`, the body type's own offsets.
  const isBodyTarget = (name) => /^(fe)?male-/.test(name);
  const setTargets = (shapes, contacts = {}) => {
    for (const mesh of meshes) {
      const p = primitive(mesh), names = mesh.getExtras().targetNames ?? [], keep = names.map((name) => !isBodyTarget(name));
      p.listTargets().forEach((target, i) => { if (!keep[i]) target.dispose(); });
      const position = read(p.getAttribute("POSITION")), index = p.getIndices().getArray(), kept = names.filter((_, i) => keep[i]);
      const own = (offsets) => (mesh === skinMesh ? offsets.skin : offsets.attached[mesh.getName()]);
      const normals = (offset) => vertexNormals(offset ? position.map((v, i) => v + offset[i]) : position, index);
      // A mesh that only one sex wears only needs that sex's body types.
      const wornBy = mesh.getExtras().wornBy;
      for (const [name, { offsets, over }] of Object.entries(shapes)) {
        if (wornBy && !name.startsWith(`${wornBy}-`)) continue;
        const offset = own(offsets), under = over && own(over), delta = under ? offset.map((v, i) => v - under[i]) : offset;
        // A flattening target leaves alone the vertices it moves less than 0.3 mm, so it compresses well.
        const still = (i) => under && Math.max(...[0, 1, 2].map((k) => Math.abs(delta[3 * Math.floor(i / 3) + k]))) < 3e-4;
        if (under) delta.forEach((_, i) => { if (still(i)) delta[i] = 0; });
        if (under && delta.every((v) => v === 0)) continue;
        // Offsets stay under 10 cm, so a normalized int16 keeps them to 0.03 mm.
        const stored = Int16Array.from(delta, (v) => { if (Math.abs(v) >= 1) throw new Error(`${name} moves a vertex ${v} m`); return Math.round(v * 32767); });
        const from = normals(under), turned = normals(offset).map((v, i) => (still(i) ? 0 : Math.max(-1, Math.min(1, v - from[i]))));
        p.addTarget(doc.createPrimitiveTarget(name)
          .setAttribute("POSITION", doc.createAccessor().setType("VEC3").setArray(stored).setNormalized(true))
          .setAttribute("NORMAL", doc.createAccessor().setType("VEC3").setArray(turned)));
        kept.push(name);
      }
      const extras = { ...mesh.getExtras(), targetNames: kept };
      if (mesh === skinMesh) extras.contacts = contacts;
      mesh.setExtras(extras).setWeights(kept.map(() => 0));
    }
  };
  const full = (shape) => Object.fromEntries(Object.keys(BODY_TYPES).map((name) => [name, { offsets: shape(name) }]));
  setTargets(full(bodyTypes(input).shape));
  // Hair stands off the head; where a motion would put it into a pad or the floor, it moves in
  // toward the scalp before the second pass binds it to the body.
  const anchors = Object.fromEntries(Object.keys(PROXIES).map((name) => [name, scalpAnchors(skin, input.attached[name])]));
  const { motions, hair } = await contactLimits(anchors);
  for (const [name, share] of Object.entries(hair)) {
    const p = primitive(meshes.find((mesh) => mesh.getName() === name)), position = pullIn(input.attached[name], anchors[name], share);
    p.getAttribute("POSITION").setArray(position);
    p.getAttribute("NORMAL").setArray(vertexNormals(position, p.getIndices().getArray()));
    input.attached[name] = position;
  }
  // Each body type keeps nearly its full shape, except in the motions that put it against a pad,
  // a bar or the floor: motions that need about the same flattening share one target, which
  // render.js adds for them.
  const types = bodyTypes(input), shapes = {}, contacts = {};
  for (const name of Object.keys(BODY_TYPES)) {
    const own = Object.fromEntries(Object.entries(motions).flatMap(([motion, limits]) => (limits[name] ? [[motion, limits[name]]] : [])));
    const { share, groups } = types.contactGroups(name, own);
    shapes[name] = { offsets: types.shape(name, share) };
    groups.forEach(({ motions: group, share }, k) => {
      const target = `${name}~${k + 1}`;
      shapes[target] = { offsets: types.shape(name, share), over: shapes[name].offsets };
      for (const motion of group) (contacts[name] ??= {})[motion] = target;
    });
  }
  setTargets(shapes, contacts);
}

// Adds each proxy as a mesh on the athlete's skeleton.
async function addProxies(skin, makehuman, skeleton) {
  const scene = doc.getRoot().listScenes()[0], buffer = doc.getRoot().listBuffers()[0];
  const accessor = (type, array) => doc.createAccessor().setType(type).setArray(array).setBuffer(buffer);
  for (const [name, proxy] of Object.entries(PROXIES)) {
    const text = async (file) => (await source(file, ASSET_TEXT)).toString("utf8");
    let fit = fitProxy({ skin, makehuman, mhclo: await text(proxy.mhclo), obj: await text(proxy.obj) });
    if (proxy.tieUp) fit = tieUp(fit, { skin, head: skeleton.listJoints().findIndex((joint) => joint.getName() === "Head"), uvBox: proxy.tieUp });
    const texture = doc.createTexture(name).setImage(await webp(await source(proxy.texture), proxy.size, 82)).setMimeType("image/webp");
    const material = doc.createMaterial(name).setBaseColorTexture(texture).setAlphaMode("MASK").setAlphaCutoff(0.15)
      .setDoubleSided(true).setRoughnessFactor(0.9).setMetallicFactor(0);
    const shape = doc.createPrimitive().setMaterial(material).setIndices(accessor("SCALAR", fit.index))
      .setAttribute("POSITION", accessor("VEC3", fit.position)).setAttribute("NORMAL", accessor("VEC3", vertexNormals(fit.position, fit.index)))
      .setAttribute("TEXCOORD_0", accessor("VEC2", fit.uv)).setAttribute("JOINTS_0", accessor("VEC4", fit.joints)).setAttribute("WEIGHTS_0", accessor("VEC4", fit.weights));
    scene.addChild(doc.createNode(name).setMesh(doc.createMesh(name).addPrimitive(shape)).setSkin(skeleton));
  }
}

// Runs contactLimits() per motion and hairLimits() on the model as it is now, in the viewer page,
// in headless Chromium. Each page takes every few motions; a hair vertex keeps the smallest share.
async function contactLimits(anchors) {
  const { chromium } = need("playwright-core");
  const { studioDocument } = createRequire(import.meta.url)("./build.cjs");
  const model = gzipSync(await io.writeBinary(doc)).toString("base64"), html = studioDocument();
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM, args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
  // Each page runs in a context of its own, so in a renderer process of its own.
  const open = async () => { const page = await (await browser.newContext()).newPage(); await page.setContent(html, { waitUntil: "load" }); return page; };
  // Shares come back in 32 steps, as bytes: a motion lists only the body types it flattens.
  const run = (page, keys) => page.evaluate(async ({ model, keys, anchors }) => {
    const figures = await Fig3D.createFigures(Uint8Array.from(atob(model), (c) => c.charCodeAt(0)), { editable: true });
    const bytes = (share) => Array.from(share, (s) => Math.round(s * 32));
    return {
      motions: Object.fromEntries(keys.map((key) => [key, Object.fromEntries(Object.entries(figures.contactLimits([key])).filter(([, share]) => share.some((s) => s < 1)).map(([name, share]) => [name, bytes(share)]))])),
      hair: Object.fromEntries(Object.entries(anchors).map(([name, at]) => [name, bytes(figures.hairLimits(name, Float32Array.from(at), keys))])),
    };
  }, { model, keys, anchors: Object.fromEntries(Object.entries(anchors).map(([name, at]) => [name, Array.from(at)])) });
  try {
    const keys = await (await open()).evaluate(() => Object.keys(Fig3D.MOTIONS));
    const pages = Math.min(keys.length, Math.max(1, availableParallelism() - 2));
    const parts = await Promise.all(Array.from({ length: pages }, async (_, p) => run(await open(), keys.filter((_, i) => i % pages === p))));
    const shares = (bytes) => Float32Array.from(bytes, (b) => b / 32);
    const motions = Object.fromEntries(parts.flatMap((part) => Object.entries(part.motions)).sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([key, bodies]) => [key, Object.fromEntries(Object.entries(bodies).map(([name, bytes]) => [name, shares(bytes)]))]));
    const hair = Object.fromEntries(Object.keys(anchors).map((name) => [name, Float32Array.from(parts[0].hair[name], (_, i) => Math.min(...parts.map((part) => part.hair[name][i])) / 32)]));
    return { motions, hair };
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

// The app ships the model inside the demo page; keep the page quick to open on a phone.
const MAX_GZIPPED_BYTES = 1_600_000;
const glb = await io.writeBinary(doc), gz = gzipSync(glb, { level: 9 });
if (gz.length > MAX_GZIPPED_BYTES) throw new Error(`athlete.glb.gz would be ${gz.length} bytes; the limit is ${MAX_GZIPPED_BYTES}. Lower a texture size or raise spread in contactGroups()`);
writeFileSync(file, gz);
console.log(`athlete.glb.gz: ${glb.length} bytes unpacked, ${readFileSync(file).length} bytes gzipped`);
