const { readFileSync, writeFileSync, renameSync, mkdirSync, existsSync } = require("node:fs");
const path = require("node:path");
const { buildSync } = require("esbuild");

function studioDocument() {
  const read = (file) => readFileSync(path.join(__dirname, file), "utf8");
  const result = buildSync({
    entryPoints: [path.join(__dirname, "render.js")],
    bundle: true, minify: true, format: "iife", globalName: "Fig3D", write: false,
  });
  const fonts = ["400Regular", "500Medium", "600SemiBold"].map(weight => {
    const file = require.resolve("@expo-google-fonts/instrument-sans/" + weight + "/InstrumentSans_" + weight + ".ttf");
    const bytes = readFileSync(file).toString("base64");
    return '@font-face{font-family:"Instrument Sans";font-weight:' + weight.slice(0, 3) + ';font-display:swap;src:url(data:font/ttf;base64,' + bytes + ') format("truetype")}';
  }).join("\n");
  return read("studio.html")
    .replace("/*FONTS*/", () => fonts)
    .replace(/\/\*INLINE:([\w.-]+)\*\//g, (_, file) => read(file))
    .replace("/*ATHLETE*/", () => readFileSync(path.join(__dirname, "athlete.glb.gz")).toString("base64"))
    .replace("/*RENDERER*/", () => result.outputFiles[0].text.replace(/<\/script/gi, "<\\/script"));
}

function generateModule() {
  const dir = path.join(__dirname, "../.expo/exercise-viewer");
  const filename = path.join(dir, "studio.js");
  const content = "module.exports = " + JSON.stringify(studioDocument()) + ";\n";
  if (existsSync(filename) && readFileSync(filename, "utf8") === content) return;
  mkdirSync(dir, { recursive: true });
  const temp = path.join(dir, "studio-" + process.pid + ".tmp");
  writeFileSync(temp, content);
  renameSync(temp, filename);
}

module.exports = { generateModule, studioDocument };
