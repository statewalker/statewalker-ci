import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { changesetConfigProblems } from "../scripts/lib/changesets.mjs";

function repo(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "conventions-"));
  for (const [name, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    fs.writeFileSync(path.join(root, name), content);
  }
  return root;
}

const config = (extra = {}) => JSON.stringify({ changelog: "@changesets/cli/changelog", ...extra });

test("a Biome repository whose changesets config lacks format: false fails", () => {
  for (const biome of ["biome.json", "biome.jsonc"]) {
    const problems = changesetConfigProblems(repo({ [biome]: "{}", ".changeset/config.json": config() }));
    assert.equal(problems.length, 1);
    assert.match(problems[0], /"format": false/);
    assert.match(problems[0], new RegExp(biome.replace(".", "\\.")));
  }
});

test("format set to anything but false still fails", () => {
  const root = repo({ "biome.json": "{}", ".changeset/config.json": config({ format: "auto" }) });
  assert.equal(changesetConfigProblems(root).length, 1);
});

test("a Biome repository with format: false passes", () => {
  const root = repo({ "biome.json": "{}", ".changeset/config.json": config({ format: false }) });
  assert.deepEqual(changesetConfigProblems(root), []);
});

test("without Biome or without changesets there is nothing to check", () => {
  assert.deepEqual(changesetConfigProblems(repo({ ".changeset/config.json": config() })), []);
  assert.deepEqual(changesetConfigProblems(repo({ "biome.json": "{}" })), []);
});

test("an unreadable config is reported, not thrown", () => {
  const root = repo({ "biome.json": "{}", ".changeset/config.json": "{" });
  assert.match(changesetConfigProblems(root)[0], /not valid JSON/);
});
