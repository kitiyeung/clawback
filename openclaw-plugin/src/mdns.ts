// Finds BUSY Bars on the local network with one mDNS question, so pairing needs no address in the common case.
//
// Every Bar announces its web API as an `_http._tcp` service named `busybar-<mac>` (firmware web_server.c,
// web_srv_discovery_init). We ask once from a random port (a "legacy unicast" query, RFC 6762 section 6.7), so
// responders answer us directly and nothing has to bind port 5353, which Avahi or Bonjour may already hold.
// Discovery only reaches the gateway's own link: across subnets, VPNs or containers the user gives the Bar's address.
import { createSocket, type Socket } from "node:dgram";

const MDNS_GROUP = "224.0.0.251";
const MDNS_PORT = 5353;
const SERVICE = "_http._tcp.local";
const PTR = 12;
const SRV = 33;

/** A DNS query for the PTR records of `name`. */
export function buildQuery(name = SERVICE, id = 0): Buffer {
  const labels = name.split(".").filter((l) => l !== "");
  const parts = labels.map((l) => {
    const bytes = Buffer.from(l, "utf8");
    return Buffer.concat([Buffer.from([bytes.length]), bytes]);
  });
  const header = Buffer.alloc(12);
  header.writeUInt16BE(id, 0);
  header.writeUInt16BE(1, 4); // one question
  const tail = Buffer.alloc(4);
  tail.writeUInt16BE(PTR, 0);
  tail.writeUInt16BE(1, 2); // class IN
  return Buffer.concat([header, ...parts, Buffer.from([0]), tail]);
}

/** Reads a possibly compressed name at `offset`. Returns the name and where the record continues. */
function readName(buf: Buffer, offset: number): { name: string; next: number } {
  const labels: string[] = [];
  let at = offset;
  let next = -1;
  for (let jumps = 0; jumps < 32; jumps++) {
    if (at >= buf.length) throw new Error("name past the end");
    const len = buf[at]!;
    if (len === 0) {
      if (next < 0) next = at + 1;
      return { name: labels.join("."), next };
    }
    if ((len & 0xc0) === 0xc0) {
      if (at + 1 >= buf.length) throw new Error("pointer past the end");
      if (next < 0) next = at + 2;
      at = ((len & 0x3f) << 8) | buf[at + 1]!;
      continue;
    }
    if (at + 1 + len > buf.length) throw new Error("label past the end");
    labels.push(buf.toString("utf8", at + 1, at + 1 + len));
    at += 1 + len;
  }
  throw new Error("too many name pointers");
}

export interface Announcement {
  /** Service instance names announced (PTR targets and SRV owners), lower case. */
  instances: string[];
  /** Port of each instance from its SRV record. */
  ports: Map<string, number>;
}

/** Pulls the PTR and SRV records out of an mDNS answer. Throws on a malformed packet. */
export function parseAnswer(buf: Buffer): Announcement {
  if (buf.length < 12) throw new Error("short packet");
  const questions = buf.readUInt16BE(4);
  const records = buf.readUInt16BE(6) + buf.readUInt16BE(8) + buf.readUInt16BE(10);
  let at = 12;
  for (let i = 0; i < questions; i++) at = readName(buf, at).next + 4;
  const instances = new Set<string>();
  const ports = new Map<string, number>();
  for (let i = 0; i < records; i++) {
    const owner = readName(buf, at);
    at = owner.next;
    if (at + 10 > buf.length) throw new Error("record past the end");
    const type = buf.readUInt16BE(at);
    const length = buf.readUInt16BE(at + 8);
    const data = at + 10;
    if (data + length > buf.length) throw new Error("data past the end");
    if (type === PTR) instances.add(readName(buf, data).name.toLowerCase());
    if (type === SRV && length >= 6) {
      const name = owner.name.toLowerCase();
      instances.add(name);
      ports.set(name, buf.readUInt16BE(data + 4));
    }
    at = data + length;
  }
  return { instances: [...instances], ports };
}

/** True for the name a Bar gives its web API: `busybar-<mac>._http._tcp.local`. */
export function isBar(instance: string): boolean {
  return /^busybar-[0-9a-f]+\._http\._tcp\.local$/i.test(instance);
}

/** The Bar base URLs one answer points to, addressed by the answer's sender. */
export function barsIn(answer: Announcement, from: string): string[] {
  const host = from.includes(":") ? `[${from}]` : from;
  return answer.instances.filter(isBar).map((name) => {
    const port = answer.ports.get(name) ?? 80;
    return port === 80 ? `http://${host}` : `http://${host}:${port}`;
  });
}

export type SocketFactory = () => Socket;

/**
 * Asks the local network for BUSY Bars and collects answers for `waitMs`. Never throws: no network, no multicast or
 * no answer all give an empty list.
 */
export function discoverBars(waitMs = 1500, socket: SocketFactory = () => createSocket({ type: "udp4", reuseAddr: true })): Promise<string[]> {
  return new Promise((resolve) => {
    const found = new Set<string>();
    let sock: Socket;
    try {
      sock = socket();
    } catch {
      resolve([]);
      return;
    }
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try {
        sock.close();
      } catch {
        // already closed
      }
      resolve([...found]);
    };
    const timer = setTimeout(finish, waitMs);
    sock.on("error", finish);
    sock.on("message", (msg: Buffer, rinfo: { address: string }) => {
      try {
        for (const url of barsIn(parseAnswer(msg), rinfo.address)) found.add(url);
      } catch {
        // Not a packet we can read: other devices answer too.
      }
    });
    sock.bind(0, () => {
      sock.send(buildQuery(), MDNS_PORT, MDNS_GROUP, (err) => {
        if (err) finish();
      });
    });
  });
}
