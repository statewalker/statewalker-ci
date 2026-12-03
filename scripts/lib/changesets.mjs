// The changesets configuration convention.
import fs from "node:fs";
import path from "node:path";

const BIOME_CONFIGS = ["biome.json", "biome.jsonc"];

/**
 * Problems with `.changeset/config.json` at `root`: a repository using Biome must set
 * `"format": false`. `@changesets/apply-release-plan` 8.2 (`@changesets/cli` 3.1) detects Biome and
 * formats the changelogs with `pnpm exec @biomejs/biome format`, which pnpm cannot run (exit 254),
 * so the `version` job fails whenever changesets are pending (statewalker/statewalker-root#528).
 */
export function changesetConfigProblems(root = process.cwd()) {
  const file = path.join(root, ".changeset", "config.json");
  if (!fs.existsSync(file)) return [];
  const biome = BIOME_CONFIGS.find((name) => fs.existsSync(path.join(root, name)));
  if (biome == null) return [];
  let config;
  try {
    config = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (error) {
    return [`.changeset/config.json: not valid JSON (${error.message})`];
  }
  if (config?.format === false) return [];
  return [
    `.changeset/config.json: set "format": false (the repository uses Biome, ${biome}; changesets 3.1 runs ` +
      `"pnpm exec @biomejs/biome format" on the changelogs, which fails, and nothing gets versioned)`,
  ];
}
