import esbuild from "esbuild";
import process from "process";
import builtins from "builtin-modules";

const banner = `/*
Video Note Workbench - a local-first video study workbench for Obsidian.
*/`;

const prod = process.argv[2] === "production";
const test = process.argv[2] === "test";

const ctx = await esbuild.context({
  banner: { js: banner },
  entryPoints: test ? ["src/core/test-entry.ts"] : ["src/main.ts"],
  bundle: true,
  external: [
    "obsidian",
    "electron",
    "@codemirror/autocomplete",
    "@codemirror/collab",
    "@codemirror/commands",
    "@codemirror/language",
    "@codemirror/lint",
    "@codemirror/search",
    "@codemirror/state",
    "@codemirror/view",
    "@lezer/common",
    "@lezer/highlight",
    "@lezer/lr",
    ...builtins,
  ],
  format: "cjs",
  target: "es2018",
  logLevel: "info",
  sourcemap: prod ? false : "inline",
  treeShaking: true,
  outfile: test ? "tests/bundle.cjs" : "main.js",
  minify: prod,
});

if (prod || test) {
  await ctx.rebuild();
  await ctx.dispose();
  process.exit(0);
} else {
  await ctx.watch();
}
