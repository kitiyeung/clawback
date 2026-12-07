// Bar discovery over mDNS (src/mdns.ts): the query, parsing answers with name compression, and the socket loop.
import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import type { Socket } from "node:dgram";
import { barsIn, buildQuery, discoverBars, isBar, parseAnswer } from "../src/mdns.js";

function name(n: string): Buffer {
  const parts = n.split(".").map((l) => Buffer.concat([Buffer.from([l.length]), Buffer.from(l)]));
  return Buffer.concat([...parts, Buffer.from([0])]);
}

function record(owner: Buffer, type: number, data: Buffer): Buffer {
  const head = Buffer.alloc(10);
  head.writeUInt16BE(type, 0);
  head.writeUInt16BE(1, 2);
  head.writeUInt32BE(120, 4);
  head.writeUInt16BE(data.length, 8);
  return Buffer.concat([owner, head, data]);
}

/** An answer like a Bar sends: PTR to its instance (compressed), SRV with the port, an A record. */
function barAnswer(mac = "a1b2c3d4e5f6", port = 80, withQuestion = false): Buffer {
  const header = Buffer.alloc(12);
  header.writeUInt16BE(0x8400, 2);
  header.writeUInt16BE(withQuestion ? 1 : 0, 4);
  header.writeUInt16BE(3, 6);
  const question = withQuestion ? Buffer.concat([name("_http._tcp.local"), Buffer.from([0, 12, 0, 1])]) : Buffer.alloc(0);
  const serviceAt = 12 + question.length + (withQuestion ? 0 : 0);
  const service = withQuestion ? Buffer.from([0xc0, 12]) : name("_http._tcp.local");
  // The PTR data: "busybar-<mac>" then a pointer to the service name.
  const ptrOwnerAt = 12 + question.length;
  const ptrData = Buffer.concat([Buffer.from([`busybar-${mac}`.length]), Buffer.from(`busybar-${mac}`), Buffer.from([0xc0, withQuestion ? 12 : ptrOwnerAt])]);
  const ptr = record(service, 12, ptrData);
  void serviceAt;
  const srvData = Buffer.alloc(6);
  srvData.writeUInt16BE(port, 4);
  const srv = record(name(`busybar-${mac}._http._tcp.local`), 33, Buffer.concat([srvData, name("busybar.local")]));
  const a = record(name("busybar.local"), 1, Buffer.from([192, 168, 1, 30]));
  return Buffer.concat([header, question, ptr, srv, a]);
}

test("query: one PTR question for _http._tcp.local", () => {
  const q = buildQuery();
  assert.equal(q.readUInt16BE(4), 1);
  assert.deepEqual(q.subarray(12), Buffer.concat([name("_http._tcp.local"), Buffer.from([0, 12, 0, 1])]));
});

test("parse: compressed PTR names, SRV ports, questions echoed back", () => {
  for (const withQuestion of [false, true]) {
    const a = parseAnswer(barAnswer("a1b2c3d4e5f6", 8080, withQuestion));
    assert.ok(a.instances.includes("busybar-a1b2c3d4e5f6._http._tcp.local"), JSON.stringify(a.instances));
    assert.equal(a.ports.get("busybar-a1b2c3d4e5f6._http._tcp.local"), 8080);
  }
});

test("parse: malformed packets throw instead of looping", () => {
  assert.throws(() => parseAnswer(Buffer.alloc(4)));
  const good = barAnswer();
  assert.throws(() => parseAnswer(good.subarray(0, good.length - 3)));
  const loop = Buffer.alloc(16);
  loop.writeUInt16BE(1, 6);
  loop[12] = 0xc0;
  loop[13] = 12;
  assert.throws(() => parseAnswer(loop), /pointers/);
  const label = Buffer.alloc(14);
  label.writeUInt16BE(1, 6);
  label[12] = 30;
  assert.throws(() => parseAnswer(label), /label/);
  const pointer = Buffer.alloc(13);
  pointer.writeUInt16BE(1, 6);
  pointer[12] = 0xc0;
  assert.throws(() => parseAnswer(pointer), /pointer/);
  const noName = Buffer.alloc(12);
  noName.writeUInt16BE(1, 6);
  assert.throws(() => parseAnswer(noName), /name/);
  const shortRecord = Buffer.concat([Buffer.from([0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0]), name("x"), Buffer.alloc(3)]);
  assert.throws(() => parseAnswer(shortRecord), /record/);
  const longData = Buffer.concat([Buffer.from([0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0]), name("x"), Buffer.from([0, 1, 0, 1, 0, 0, 0, 0, 0, 9])]);
  assert.throws(() => parseAnswer(longData), /data/);
});

test("only busybar-<mac> HTTP services count as Bars, addressed by who answered", () => {
  assert.equal(isBar("busybar-a1b2._http._tcp.local"), true);
  assert.equal(isBar("printer._http._tcp.local"), false);
  assert.equal(isBar("busybar-a1b2._ipp._tcp.local"), false);
  const answer = { instances: ["busybar-aa._http._tcp.local", "busybar-bb._http._tcp.local", "nas._http._tcp.local"], ports: new Map([["busybar-bb._http._tcp.local", 8080]]) };
  assert.deepEqual(barsIn(answer, "192.168.1.30"), ["http://192.168.1.30", "http://192.168.1.30:8080"]);
  assert.deepEqual(barsIn({ instances: ["busybar-aa._http._tcp.local"], ports: new Map() }, "fe80::1"), ["http://[fe80::1]"]);
});

class FakeSocket extends EventEmitter {
  sent: Buffer[] = [];
  closed = false;
  sendError: Error | null = null;
  bind(_port: number, cb: () => void) {
    setImmediate(cb);
  }
  send(msg: Buffer, _port: number, _host: string, cb: (err: Error | null) => void) {
    this.sent.push(msg);
    setImmediate(() => cb(this.sendError));
  }
  close() {
    if (this.closed) throw new Error("closed twice");
    this.closed = true;
  }
}

test("discover: collects Bars that answer within the wait, ignores junk, closes the socket", async () => {
  const sock = new FakeSocket();
  const pending = discoverBars(50, () => sock as unknown as Socket);
  await new Promise((r) => setTimeout(r, 10));
  sock.emit("message", barAnswer("aa"), { address: "192.168.1.30" });
  sock.emit("message", barAnswer("aa"), { address: "192.168.1.30" });
  sock.emit("message", Buffer.from("junk"), { address: "192.168.1.9" });
  sock.emit("message", barAnswer("bb", 8080), { address: "192.168.1.31" });
  assert.deepEqual(await pending, ["http://192.168.1.30", "http://192.168.1.31:8080"]);
  assert.equal(sock.sent.length, 1);
  assert.equal(sock.closed, true);
});

test("discover: socket errors, send errors and no socket at all give an empty list", async () => {
  const broken = new FakeSocket();
  const p1 = discoverBars(1000, () => broken as unknown as Socket);
  broken.emit("error", new Error("EADDRINUSE"));
  assert.deepEqual(await p1, []);

  const noSend = new FakeSocket();
  noSend.sendError = new Error("ENETUNREACH");
  assert.deepEqual(await discoverBars(1000, () => noSend as unknown as Socket), []);

  assert.deepEqual(await discoverBars(10, () => {
    throw new Error("no udp");
  }), []);
});

test("discover: a real socket runs and closes without throwing", async () => {
  const found = await discoverBars(20);
  assert.ok(Array.isArray(found));
});
