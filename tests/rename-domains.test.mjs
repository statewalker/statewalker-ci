import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { renamer, renameSite } from "../scripts/rename-domains.mjs";

const domains = {
  "httpeers.net": "mesh.example.org",
  "p.httpeers.net": "sessions.example.com",
  "statewalker.com": "example.com",
};
const sha = (text) => `sha256-${createHash("sha256").update(text).digest("base64")}`;

test("a name and its subdomains are replaced, the most specific entry first", () => {
  const rename = renamer(domains);
  for (const [from, to] of [
    ["https://relay.httpeers.net/x", "https://relay.mesh.example.org/x"],
    ["stun:stun.httpeers.net:3478", "stun:stun.mesh.example.org:3478"],
    ["https://a.p.httpeers.net", "https://a.sessions.example.com"],
    ['endsWith(".httpeers.net")', 'endsWith(".mesh.example.org")'],
    ["See StateWalker.com.", "See example.com."],
    ["/^x\\.httpeers\\.net$/", "/^x\\.mesh\\.example\\.org$/"],
    ['"\\nhttpeers.net"', '"\\nmesh.example.org"'],
    ["?u=https%3A%2F%2Fstatewalker.com%2F", "?u=https%3A%2F%2Fexample.com%2F"],
  ]) {
    assert.equal(rename(from), to);
  }
});

test("another name that only looks alike stays", () => {
  const rename = renamer(domains);
  for (const text of ["myhttpeers.net", "x-statewalker.com", "statewalker.community", "httpeersxnet"]) {
    assert.equal(rename(text), text);
  }
});

test("names that swap are replaced once", () => {
  assert.equal(renamer({ "a.test": "b.test", "b.test": "a.test" })("a.test b.test"), "b.test a.test");
});

test("a site: hashes follow the renamed scripts, other files are untouched", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "rename-"));
  const file = (name) => path.join(dir, name);
  const script = 'fetch("https://relay.httpeers.net")';
  const same = "console.log(1)";
  mkdirSync(file("a"));
  writeFileSync(file("a/index.html"), `<script>${script}</script><script type="m">${same}</script>`);
  writeFileSync(file("_headers"), `/*\n  CSP: script-src '${sha(script)}' '${sha(same)}' https://stats.statewalker.com\n`);
  writeFileSync(file("app.js"), script);
  writeFileSync(file("b.html"), `<script src="app.js" integrity="${sha(script)}"></script>`);
  const binary = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("httpeers.net")]);
  writeFileSync(file("x.wasm"), binary);
  writeFileSync(file("broken.txt"), binary);

  assert.equal(renameSite(dir, domains), 4);
  const now = 'fetch("https://relay.mesh.example.org")';
  assert.match(readFileSync(file("a/index.html"), "utf8"), /relay\.mesh\.example\.org/);
  assert.equal(
    readFileSync(file("_headers"), "utf8"),
    `/*\n  CSP: script-src '${sha(now)}' '${sha(same)}' https://stats.example.com\n`,
  );
  assert.ok(readFileSync(file("b.html"), "utf8").includes(sha(now)));
  assert.deepEqual(readFileSync(file("x.wasm")), binary);
  assert.deepEqual(readFileSync(file("broken.txt")), binary);
  // The replacement character is an ordinary one in a bundle; it does not make a file binary.
  writeFileSync(file("entities.js"), `const bad="\uFFFD";${script}`);
  assert.equal(renameSite(dir, domains), 1);
  assert.equal(readFileSync(file("entities.js"), "utf8"), `const bad="\uFFFD";${now}`);
  // With no map nothing changes.
  assert.equal(renameSite(dir, {}), 0);
});
