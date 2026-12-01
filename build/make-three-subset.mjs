// 生成注入到 createScopedThreejs 的 three 子集代码（只保留项目用到的 API）
//
// 用法：node build/make-three-subset.mjs
// 产物：build/three.subset.js，由 build/webpack.config.js 注入到适配层
//
// 裁剪策略：
// 1. rollup 对 three 的 ES module 源码做 tree-shaking，只保留 model-viewer 用到的 API；
// 2. 仅保留 MeshBasicMaterial / SpriteMaterial / 背景渲染所需的 ShaderLib 与 ShaderChunk，
//    移除其余材质与 shader（去掉约 100KB 未使用的 GLSL）。
import { rollup } from "rollup";
import resolve from "@rollup/plugin-node-resolve";
import terser from "@rollup/plugin-terser";
import fs from "node:fs";
import path from "node:path";

const ENTRY = `
export {
  WebGLRenderer, Scene, Color, PerspectiveCamera, AmbientLight, Group,
  Box3, Vector3, MeshBasicMaterial, DoubleSide, Mesh, SpriteMaterial, Sprite,
  DataTexture, RGBAFormat, LinearFilter, LinearSRGBColorSpace,
  LinearMipmapLinearFilter, ClampToEdgeWrapping, TextureLoader,
  BufferGeometry, BufferAttribute, REVISION
} from "three/src/Three.js";
`;

const THREE_SRC = "node_modules/three/src";
const SHADER_DIR = path.join(THREE_SRC, "renderers/shaders");

/** 需要保留的 ShaderLib 键：MeshBasicMaterial、SpriteMaterial、场景背景 */
const KEEP_LIB = ["basic", "sprite", "background", "backgroundCube"];
/** ShaderLib 键名 -> ShaderLib/*.glsl.js 文件名 */
const LIB_FILE = {
  basic: "meshbasic",
  sprite: "sprite",
  background: "background",
  backgroundCube: "backgroundCube",
};

/** WebGLProgram 以 ShaderChunk[key] 直接引用（不走 #include），必须保留 */
const KEEP_EXTRA_CHUNKS = ["colorspace_pars_fragment", "tonemapping_pars_fragment"];

/** 计算保留 shader 所需的 ShaderChunk 依赖闭包 */
function collectChunks() {
  const chunkDir = path.join(SHADER_DIR, "ShaderChunk");
  const chunks = {};
  for (const f of fs.readdirSync(chunkDir)) {
    if (f.endsWith(".glsl.js")) {
      chunks[f.replace(".glsl.js", "")] = fs.readFileSync(path.join(chunkDir, f), "utf8");
    }
  }
  const seeds = KEEP_LIB.map((n) =>
    fs.readFileSync(path.join(SHADER_DIR, "ShaderLib", `${LIB_FILE[n]}.glsl.js`), "utf8"),
  );
  const incRe = /#include\s+<(\w+)>/g;
  const keep = new Set();
  const stack = [...KEEP_EXTRA_CHUNKS];
  for (const seed of seeds) {
    let m;
    incRe.lastIndex = 0;
    while ((m = incRe.exec(seed))) stack.push(m[1]);
  }
  while (stack.length) {
    const name = stack.pop();
    if (keep.has(name)) continue;
    const code = chunks[name];
    if (code === undefined) throw new Error(`ShaderChunk not found: ${name}`);
    keep.add(name);
    let m;
    incRe.lastIndex = 0;
    while ((m = incRe.exec(code))) stack.push(m[1]);
  }
  return keep;
}

function genShaderChunk(keep) {
  const names = [...keep].sort();
  const libFiles = KEEP_LIB.map((n) => LIB_FILE[n]);
  const chunkImports = names
    .map((n) => `import ${n} from './ShaderChunk/${n}.glsl.js';`)
    .join("\n");
  // ShaderLib 的 shader 入口也会以 meshbasic_vert 之类的键暴露在 ShaderChunk 上
  const libImports = libFiles
    .map((f) => `import * as ${f} from './ShaderLib/${f}.glsl.js';`)
    .join("\n");
  const entries = [
    ...names,
    ...libFiles.flatMap((f) => [`${f}_vert: ${f}.vertex`, `${f}_frag: ${f}.fragment`]),
  ];
  return `${chunkImports}\n${libImports}\n\nconst ShaderChunk = {\n${entries.join(",\n")}\n};\n\nexport { ShaderChunk };\n`;
}

function genShaderLib() {
  const src = fs.readFileSync(path.join(SHADER_DIR, "ShaderLib.js"), "utf8");
  // 用大括号配对截取 basic/sprite 等属性块，其余材质直接删除
  const body = KEEP_LIB.map((name) => {
    const marker = `\n\t${name}: {`;
    const start = src.indexOf(marker);
    if (start < 0) throw new Error(`ShaderLib.${name} not found`);
    let i = src.indexOf("{", start);
    let depth = 0;
    for (; i < src.length; i++) {
      if (src[i] === "{") depth++;
      else if (src[i] === "}" && --depth === 0) break;
    }
    return `${name}:${src.slice(src.indexOf("{", start), i + 1)}`;
  });
  const importsEnd = src.indexOf("const ShaderLib = {");
  const imports = src.slice(0, importsEnd);
  return `${imports}const ShaderLib = {\n${body.join(",\n")}\n};\n\nexport { ShaderLib };\n`;
}

const KEEP_CHUNKS = collectChunks();

const pruneShaders = {
  name: "prune-shaders",
  load(id) {
    const norm = id.split(path.sep).join("/");
    if (norm.endsWith("/renderers/shaders/ShaderChunk.js")) return genShaderChunk(KEEP_CHUNKS);
    if (norm.endsWith("/renderers/shaders/ShaderLib.js")) return genShaderLib();
    return null;
  },
};

const bundle = await rollup({
  input: "virtual:three-entry",
  plugins: [
    {
      name: "virtual-entry",
      resolveId(id) {
        if (id === "virtual:three-entry") return "\0" + id;
      },
      load(id) {
        if (id === "\0virtual:three-entry") return ENTRY;
      },
    },
    resolve({ browser: true }),
    pruneShaders,
  ],
});

const { output } = await bundle.generate({
  format: "cjs",
  exports: "named",
  plugins: [
    terser({
      ecma: 2018,
      compress: { passes: 2 },
      mangle: true,
      format: { comments: false },
    }),
  ],
});

let code = output[0].code.replace(/^"use strict";/, "");
fs.writeFileSync(new URL("./three.subset.js", import.meta.url), code);
console.log(
  "[make-three-subset] chunks kept:",
  KEEP_CHUNKS.size,
  " bytes:",
  Buffer.byteLength(code),
);
