// On the Bar the first timer handle is 0, so `if (timer)` skips a live timer: Back on an empty list hung Clawback
// (#57) and Back never quit Clawpad's demo. Every timer test must compare with null. This reads the sources of
// both entries and fails on any timer tested for truth.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const ROOTS = ["src"];
// `if (fooTimer)`, `if (!fooTimer)`, `&& fooTimer)`, `&& !fooTimer)`, `if (t) clearTimeout(t)`.
const TRUTHY = [/\bif\s*\(\s*!?\s*\w*Timer\s*\)/, /(&&|\|\|)\s*!?\s*\w*Timer\s*\)/, /if\s*\(\s*\w+\s*\)\s*clear(Timeout|Interval)/];

function sources(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...sources(path));
    else if (name.endsWith(".ts")) out.push(path);
  }
  return out;
}

test("timer handles are compared with null, never tested for truth", () => {
  const bad = [];
  for (const root of ROOTS) {
    for (const file of sources(root)) {
      readFileSync(file, "utf8").split("\n").forEach((line, i) => {
        if (TRUTHY.some((re) => re.test(line))) bad.push(`${file}:${i + 1}: ${line.trim()}`);
      });
    }
  }
  assert.deepEqual(bad, []);
});
