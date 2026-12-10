import { build, context } from "esbuild";

const watch = process.argv.includes("--watch");

/** @type {import("esbuild").BuildOptions} */
const options = {
  entryPoints: ["src/main.ts"],
  bundle: true,
  format: "esm",
  platform: "browser",
  target: "chrome120",
  outfile: "dist/main.js",
  sourcemap: true,
  logLevel: "info",
  define: {
    "process.env.NODE_ENV": '"production"',
  },
};

if (watch) {
  const ctx = await context(options);
  await ctx.watch();
  console.log("virtual-dm | watching for changes");
} else {
  await build(options);
  console.log("virtual-dm | built dist/main.js");
}
