// Gives a built site the names of another environment, just before it is published there.
//
//   SITES_DOMAINS='{"httpeers.net":"example.org"}' node scripts/rename-domains.mjs <folder>
//
// A build holds host names in its pages, scripts, styles, `_headers` and sitemap: the relay, the
// statistics, the session zone, canonical addresses, links to sister sites. All are replaced in
// the built files, so one build goes to several environments and no project needs a setting for
// each name. A name in the map covers its subdomains; the most specific entry wins.
//
// A page's Content Security Policy lists the hashes of its inline scripts, and `integrity` those
// of files: a hash of text this changed is recomputed.
import { isUtf8 } from "node:buffer";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** Files read as text. Anything else (images, fonts, wasm, compressed indexes) is left alone. */
const TEXT =
  /\.(html?|m?js|cjs|css|json|map|txt|md|xml|svg|webmanifest|a2ui)$|(^|\/)(_headers|_redirects|CNAME)$/i;

const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** A function that replaces every name of `domains` (`{ from: to }`) in a text. */
export function renamer(domains) {
  const names = Object.keys(domains).sort((a, b) => b.length - a.length);
  if (names.length === 0) return (text) => text;
  // The dot may be escaped, as in a regular expression: `httpeers\.net`.
  const any = names.map((n) => n.split(".").map(escape).join("(?:\\\\*)\\.")).join("|");
  // Not the end of a longer label (`myhttpeers.net`), but the end of an escape is no label:
  // `\nhttpeers.net` in a script, `%2Fhttpeers.net` in an address.
  const before = "(?<=^|[^a-z0-9-]|\\\\[bfnrtv]|\\\\x[0-9a-f]{2}|\\\\u[0-9a-f]{4}|%[0-9a-f]{2})";
  const pattern = new RegExp(`${before}(?:${any})(?![a-z0-9-])`, "gi");
  return (text) =>
    text.replace(pattern, (found) => {
      const slashes = /\\*(?=\.)/.exec(found)[0];
      return domains[found.replaceAll("\\", "").toLowerCase()].replaceAll(".", `${slashes}.`);
    });
}

const ALGORITHMS = ["sha256", "sha384", "sha512"];
const hashes = (content) =>
  ALGORITHMS.map((a) => `${a}-${createHash(a).update(content).digest("base64")}`);
const inline = (html) =>
  [...html.matchAll(/<(script|style)\b[^>]*>([\s\S]*?)<\/\1\s*>/gi)].map((m) => m[2]);

/** Renames in every text file of `folder`; returns how many files changed. */
export function renameSite(folder, domains) {
  const rename = renamer(domains);
  const before = new Map();
  const after = new Map();
  for (const entry of readdirSync(folder, { recursive: true, withFileTypes: true })) {
    const file = path.join(entry.parentPath, entry.name);
    if (!entry.isFile() || !TEXT.test(file)) continue;
    const bytes = readFileSync(file);
    if (!isUtf8(bytes)) {
      // Writing it back as text would damage it.
      console.log(`::warning::${file} is not UTF-8: left as it is, old names included`);
      continue;
    }
    const text = bytes.toString("utf8");
    before.set(file, text);
    after.set(file, rename(text));
  }

  const moved = new Map();
  const note = (was, is) => {
    if (was === is) return;
    const old = hashes(was);
    hashes(is).forEach((hash, i) => moved.set(old[i], hash));
  };
  for (const [file, was] of before) {
    const is = after.get(file);
    note(was, is);
    if (/\.html?$/i.test(file)) {
      const now = inline(is);
      inline(was).forEach((script, i) => note(script, now[i]));
    }
  }
  if (moved.size > 0) {
    const hash = /sha(?:256|384|512)-[A-Za-z0-9+/]+={0,2}/g;
    for (const [file, text] of after) {
      after.set(file, text.replace(hash, (h) => moved.get(h) ?? h));
    }
  }

  let count = 0;
  for (const [file, text] of after) {
    if (text === before.get(file)) continue;
    writeFileSync(file, text);
    count++;
  }
  return count;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const folder = process.argv[2];
  const domains = JSON.parse(process.env.SITES_DOMAINS || "{}");
  if (!folder) throw new Error("usage: SITES_DOMAINS=<json> rename-domains.mjs <folder>");
  const count = renameSite(folder, domains);
  console.log(`${count} file(s) of ${folder} renamed to this environment's domains`);
}
