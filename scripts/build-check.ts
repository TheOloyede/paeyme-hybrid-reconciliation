/** Builds docs/check/app.js, the script behind the check page, from the library and the saved evidence. */
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { build } from "esbuild";
import { savedCases } from "./evidence.ts";

const cases = savedCases().map(({ quote, merchant, bank, signature, final }) => ({
  quote, merchant, bank, signature, final: { invoiceId: final.invoiceId, amountDueKobo: final.amountDueKobo },
}));
const json = JSON.stringify(cases, (_key, value: unknown) => (typeof value === "bigint" ? value.toString() : value));

const { metafile } = await build({
  metafile: true,
  entryPoints: ["site/check.ts"],
  outfile: "docs/check/app.js",
  bundle: true,
  minify: true,
  format: "iife",
  target: "es2022",
  legalComments: "eof",
  define: { SAVED_CASES: JSON.stringify(json) },
  plugins: [{
    name: "no-node-modules",
    // @payops/core also exports file-reading test tools. The page never calls them.
    setup(plugin) {
      plugin.onResolve({ filter: /^node:/ }, ({ path }) => ({ path, namespace: "empty" }));
      // Error messages in 50 languages, which the page never shows.
      plugin.onResolve({ filter: /\/locales\/index\.js$/ }, ({ path }) => ({ path, namespace: "empty" }));
      plugin.onLoad({ filter: /.*/, namespace: "empty" }, () => ({ contents: "module.exports = {}", loader: "js" }));
    },
  }],
});

// app.js contains other people's code, so their licences go with it.
const packages = new Set(
  Object.values(metafile.outputs).flatMap((output) => Object.entries(output.inputs))
    .filter(([, { bytesInOutput }]) => bytesInOutput > 0)
    .flatMap(([path]) => /^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//.exec(path)?.[1] ?? []),
);
const licences = [...packages].sort().map((folder) => {
  const { name, version, license } = JSON.parse(readFileSync(`${folder}/package.json`, "utf8"));
  const file = readdirSync(folder).find((entry) => /^licen[cs]e/i.test(entry));
  const text = file && existsSync(`${folder}/${file}`) ? readFileSync(`${folder}/${file}`, "utf8").replaceAll("\r\n", "\n").trim() : `Licence: ${license}`;
  return `${name} ${version}\n\n${text}\n`;
});
writeFileSync("docs/check/SOFTWARE-LICENCES.txt", licences.join("\n----------\n\n"));
