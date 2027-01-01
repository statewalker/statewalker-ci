// Where site.yml and publish-site.yml publish to: the steps' own scripts, taken from the workflow
// files and run with a stand-in `curl` and `rclone` that record how they were called.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { parse } from "yaml";
import { repoRoot } from "./helpers.mjs";

const workflow = (name) =>
  parse(readFileSync(path.join(repoRoot, ".github/workflows", name), "utf8"));
const files = ["site.yml", "publish-site.yml"];

/** Run one step's script as GitHub does; returns its result, GITHUB_OUTPUT and the calls made. */
function step(file, job, name, env) {
  const { run } = workflow(file).jobs[job].steps.find((s) => s.name === name);
  const dir = mkdtempSync(path.join(tmpdir(), "site-target-"));
  const bin = path.join(dir, "bin");
  mkdirSync(bin);
  mkdirSync(path.join(dir, "site"));
  for (const tool of ["curl", "rclone"]) {
    writeFileSync(path.join(bin, tool), `#!/bin/sh\necho "${tool} $*" >>"$CALLS"\nprintf 200\n`);
    chmodSync(path.join(bin, tool), 0o755);
  }
  const at = (f) => path.join(dir, f);
  for (const f of ["output", "env", "calls"]) writeFileSync(at(f), "");
  const res = spawnSync("bash", ["-e", "-c", run], {
    cwd: dir,
    encoding: "utf8",
    env: {
      PATH: `${bin}:${process.env.PATH}`,
      GITHUB_OUTPUT: at("output"),
      GITHUB_ENV: at("env"),
      CALLS: at("calls"),
      ...env,
    },
  });
  const output = Object.fromEntries(
    readFileSync(at("output"), "utf8")
      .split("\n")
      .filter(Boolean)
      .map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]),
  );
  return {
    code: res.status,
    out: res.stdout + res.stderr,
    output,
    githubEnv: readFileSync(at("env"), "utf8"),
    calls: readFileSync(at("calls"), "utf8"),
  };
}

for (const file of files) {
  const name = (ASKED, DOMAINS) =>
    step(file, "publish", "The site's name", {
      ASKED,
      ASKED_CHECK: ASKED,
      DOMAINS: typeof DOMAINS === "object" ? JSON.stringify(DOMAINS) : (DOMAINS ?? ""),
    });

  test(`${file}: with no SITES_DOMAINS the name is the one asked for`, () => {
    assert.equal(name("vcs.statewalker.com").output.domain, "vcs.statewalker.com");
  });

  test(`${file}: SITES_DOMAINS replaces a name, a zone, and the most specific first`, () => {
    const map = {
      "httpeers.net": "example.org",
      "p.httpeers.net": "sessions.example.com",
      "statewalker.com": "example.com",
    };
    for (const [from, to] of [
      ["pr-12-demo.httpeers.net", "pr-12-demo.example.org"],
      ["httpeers.net", "example.org"],
      ["p.httpeers.net", "sessions.example.com"],
      ["statewalker.com", "example.com"],
      ["nothttpeers.net", "nothttpeers.net"],
      ["cellb.dev", "cellb.dev"],
    ]) {
      assert.equal(name(from, map).output.domain, to, from);
    }
  });

  test(`${file}: a name that is not a host name, or a broken map, stops the job`, () => {
    assert.notEqual(name("../other").code, 0);
    assert.notEqual(name("a.example", { "a.example": "b.example/other" }).code, 0);
    assert.notEqual(name("a.example", "not json").code, 0);
  });

  test(`${file}: the check asks the server SITES_SERVER_ADDRESS names, or follows the DNS`, () => {
    const check = (SERVER) =>
      step(file, "publish", "Check the site answers", { DOMAIN: "a.example", CHECK_HOST: "a.example", SERVER });
    assert.match(check("192.0.2.7").calls, /--resolve a\.example:443:192\.0\.2\.7 /);
    const dns = check("");
    assert.equal(dns.code, 0, dns.out);
    assert.doesNotMatch(dns.calls, /--resolve/);
  });

  test(`${file}: the storage comes from variables, today's values without them`, () => {
    const { env } = workflow(file).jobs.publish;
    assert.match(
      env.RCLONE_CONFIG_SITES_ENDPOINT,
      /inputs\.endpoint \|\| vars\.SITES_S3_ENDPOINT \|\| 'https:\/\/s3\.httpeers\.net'/,
    );
    assert.match(env.BUCKET, /inputs\.bucket \|\| vars\.SITES_S3_BUCKET \|\| 'sites'/);
    assert.match(env.RCLONE_CONFIG_SITES_PROVIDER, /vars\.SITES_S3_PROVIDER \|\| 'Other'/);
    assert.match(env.RCLONE_CONFIG_SITES_REGION, /vars\.SITES_S3_REGION/);
    const { inputs } = workflow(file).on.workflow_call;
    assert.equal(inputs.endpoint.default, "", "a default here would hide the variable");
    assert.equal(inputs.bucket.default, "");
  });

  test(`${file}: the files are renamed before they are published, and only with a map`, () => {
    const { steps } = workflow(file).jobs.publish;
    const at = (name) => steps.findIndex((s) => s.name === name);
    assert.ok(at("The site's name") < at("Rename the domains in the site"));
    assert.ok(at("Rename the domains in the site") < at("Publish"));
    for (const name of ["The renaming script", "Rename the domains in the site"]) {
      assert.match(steps[at(name)].if, /vars\.SITES_DOMAINS != ''/);
    }
  });

  test(`${file}: rclone is one version, checked before it runs`, () => {
    const s = workflow(file).jobs.publish.steps.find((x) => x.name === "rclone");
    assert.match(s.env.VERSION, /^\d+\.\d+\.\d+$/);
    assert.match(s.env.SHA256, /^[0-9a-f]{64}$/);
    assert.match(s.run, /sha256sum -c/);
    assert.doesNotMatch(s.run, /install\.sh/);
    assert.doesNotMatch(s.run, /\| head/, "under pipefail, head closing the pipe fails the step");
  });
}

test("site.yml: which environments a build goes to", () => {
  const target = (env) =>
    step("site.yml", "build", "Target", {
      REF: "refs/heads/main",
      DEFAULT_REF: "refs/heads/main",
      REPO: "o/r",
      HEAD_REPO: "o/r",
      PR: "7",
      ACTION: "opened",
      DOMAIN: "a.example",
      NAME: "a",
      PUBLISH: "true",
      ...env,
    });
  const both = '["site-publish", "site-publish-new"]';
  assert.equal(target({ EVENT: "push" }).output.environments, '["site-publish"]');
  assert.equal(
    target({ EVENT: "push", TARGETS: both }).output.environments,
    '["site-publish","site-publish-new"]',
  );
  // A preview never goes to an environment that holds a publishing key.
  const preview = target({ EVENT: "pull_request", TARGETS: both });
  assert.equal(preview.output.environments, '["site-preview"]');
  assert.equal(preview.output.domain, "pr-7-a.httpeers.net");
  assert.equal(
    target({ EVENT: "pull_request", PREVIEW_TARGETS: '["site-preview-new"]' }).output.environments,
    '["site-preview-new"]',
  );
  for (const bad of ["[]", "site-publish", '[""]', "{}"]) {
    assert.notEqual(target({ EVENT: "push", TARGETS: bad }).code, 0, bad);
  }
});

test("publish-site.yml: check-host is asked instead of a domain without an address, renamed as it is", () => {
  const { jobs, on } = workflow("publish-site.yml");
  assert.equal(on.workflow_call.inputs["check-host"].default, "");
  assert.match(jobs.publish.env.ASKED_CHECK, /inputs\.check-host \|\| inputs\.domain/);
  const named = step("publish-site.yml", "publish", "The site's name", {
    ASKED: "p.httpeers.net",
    ASKED_CHECK: "check.p.httpeers.net",
    DOMAINS: '{"httpeers.net": "example.org"}',
  });
  assert.equal(named.output.domain, "p.example.org");
  assert.match(named.githubEnv, /^CHECK_HOST=check\.p\.example\.org$/m);
  const asked = step("publish-site.yml", "publish", "Check the site answers", {
    DOMAIN: "p.example.org",
    CHECK_HOST: "check.p.example.org",
    SERVER: "",
  });
  assert.match(asked.calls, /https:\/\/check\.p\.example\.org\//);
});
