const fs = require("fs");
const path = require("path");
const StringReplacePlugin = require("string-replace-webpack-plugin");

// 注入的 three 代码：默认使用 make-three-subset.mjs 产出的按需裁剪子集
// （先执行 `node build/make-three-subset.mjs` 生成 build/three.subset.js）；
// 可通过环境变量 FULL_THREE=1 回退到完整版 three。
function resolveThreeModule() {
  const subsetPath = path.join(__dirname, "three.subset.js");
  if (process.env.FULL_THREE !== "1" && fs.existsSync(subsetPath)) {
    return fs.readFileSync(subsetPath, "utf8");
  }
  const threePath = require.resolve("three");
  const code = fs.readFileSync(path.resolve(threePath), "utf8");
  return code;
}

module.exports = {
  entry: path.join(__dirname, "../src/index"),
  target: "web",
  output: {
    path: path.join(__dirname, "../dist"),
    filename: "index.js",
    libraryTarget: "commonjs",
  },
  module: {
    rules: [
      {
        test: /\.js$/,
        exclude: /node_modules/,
        loader: "babel-loader",
        options: {
          presets: ["@babel/preset-env"],
          plugins: ["@babel/plugin-proposal-class-properties"],
        },
      },
      {
        test: /\index.js$/,
        loader: StringReplacePlugin.replace({
          replacements: [
            {
              pattern: /__INJECT_THREE__/gi,
              replacement: () => {
                return resolveThreeModule();
              },
            },
          ],
        }),
      },
    ],
  },
  plugins: [
    // an instance of the plugin must be present
    new StringReplacePlugin(),
  ],
  optimization: {
    minimize: true,
  },
};
