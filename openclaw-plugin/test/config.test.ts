// Settings (src/config.ts): defaults, clamping and bad values never break the plugin.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULTS, checkConfig, readConfig } from "../src/config.js";

test("config: nothing set gives the defaults", () => {
  assert.deepEqual(readConfig(undefined), DEFAULTS);
  assert.deepEqual(readConfig(null), DEFAULTS);
  assert.deepEqual(readConfig([]), DEFAULTS);
  assert.deepEqual(readConfig({ bar: "x", presets: 3 }), DEFAULTS);
});

test("config: Bar address is trimmed of spaces and trailing slashes", () => {
  assert.equal(readConfig({ bar: { address: " http://10.0.0.5/// " } }).bar.address, "http://10.0.0.5");
});

test("config: a user:pass@ part of the Bar address is dropped, and never echoed in a warning (#151)", () => {
  for (const given of ["http://admin:hunter2@10.0.0.5", "admin:hunter2@10.0.0.5"]) {
    const { config, warnings } = checkConfig({ bar: { address: given } });
    assert.equal(config.bar.address, "http://10.0.0.5", given);
    assert.ok(warnings.some((w) => /user name or password/.test(w)), given);
    assert.ok(warnings.every((w) => !w.includes("hunter2")), given);
  }
});

test("config: numbers are rounded and clamped", () => {
  assert.equal(readConfig({ bar: { pollSeconds: 0 } }).bar.pollSeconds, 1);
  assert.equal(readConfig({ bar: { pollSeconds: 9999 } }).bar.pollSeconds, 300);
  assert.equal(readConfig({ bar: { pollSeconds: 2.6 } }).bar.pollSeconds, 3);
  assert.equal(readConfig({ bar: { pollSeconds: Number.NaN } }).bar.pollSeconds, DEFAULTS.bar.pollSeconds);
  assert.equal(readConfig({ bar: { pollSeconds: "5" } }).bar.pollSeconds, DEFAULTS.bar.pollSeconds);
  assert.equal(readConfig({ listen: { port: 70000 } }).listen.port, 65535);
  assert.equal(readConfig({ listen: { port: -1 } }).listen.port, 0);
});

test("config: an empty listen host falls back to every interface", () => {
  assert.equal(readConfig({ listen: { host: "  " } }).listen.host, "0.0.0.0");
  assert.equal(readConfig({ listen: { host: "127.0.0.1" } }).listen.host, "127.0.0.1");
});

test("config: unknown presets fall back per slot", () => {
  const c = readConfig({ presets: { busy: "loud", custom: "off", onCall: null } });
  assert.deepEqual(c.presets, { busy: "deep_work", custom: "off", onCall: "deep_work" });
});

test("config: lists keep trimmed non-empty strings only", () => {
  const c = readConfig({ allow: { to: [" a ", "", 3, null, "b"], channels: "sms" } });
  assert.deepEqual(c.allow.to, ["a", "b"]);
  assert.deepEqual(c.allow.channels, [], "not a list: default");
  assert.deepEqual(readConfig({ urgent: { keywords: [] } }).urgent.keywords, [], "an empty list is kept, not defaulted");
});

test("config: booleans only accept booleans", () => {
  assert.equal(readConfig({ releaseOnEnd: false }).releaseOnEnd, false);
  assert.equal(readConfig({ releaseOnEnd: "false" }).releaseOnEnd, true);
  assert.equal(readConfig({ focusContext: false }).focusContext, false);
});

test("config: timeZone keeps a known IANA zone and drops an unknown one", () => {
  assert.equal(readConfig({ timeZone: " Australia/Adelaide " }).timeZone, "Australia/Adelaide");
  assert.equal(readConfig({ timeZone: "Mars/Olympus" }).timeZone, "");
  assert.equal(readConfig({}).timeZone, "");
});
