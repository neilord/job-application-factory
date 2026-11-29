import { lookup } from "node:dns";
import { Agent, get } from "node:https";
import { BlockList } from "node:net";
import { Readable } from "node:stream";

const nonPublic = new BlockList();
for (const [network, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 3],
] as const)
  nonPublic.addSubnet(network, prefix);
nonPublic.addSubnet("2001::", 23, "ipv6");
nonPublic.addSubnet("2001:db8::", 32, "ipv6");
nonPublic.addSubnet("2002::", 16, "ipv6");
nonPublic.addSubnet("3fff::", 20, "ipv6");
const globalIPv6 = new BlockList();
globalIPv6.addSubnet("2000::", 3, "ipv6");

const agent = new Agent({
  keepAlive: true,
  lookup(host, options, callback) {
    // Resolve inside the socket's lookup so the address we check is the
    // address TLS connects to, even when a resolver returns changing answers.
    lookup(host, { ...options, all: true }, (error, addresses) => {
      if (error) return callback(error, "", 0);
      if (
        !addresses.length ||
        addresses.some(({ address, family }) =>
          family === 6
            ? !globalIPv6.check(address, "ipv6") ||
              nonPublic.check(address, "ipv6")
            : nonPublic.check(address),
        )
      )
        return callback(new Error("Expected a public DNS address."), "", 0);
      const first = addresses[0];
      if (!first) return callback(new Error("No DNS addresses."), "", 0);
      if (options.all) callback(null, addresses);
      else callback(null, first.address, first.family);
    });
  },
});

/** GET a public website without forwarding cookies or resolving private addresses. */
export const publicWebRequest: typeof fetch = (input, options) =>
  new Promise<Response>((resolve, reject) => {
    const url = new URL(String(input));
    const headers = new Headers(options?.headers);
    headers.set("accept-encoding", "identity");
    get(
      url,
      {
        agent,
        headers: Object.fromEntries(headers),
        signal: options?.signal ?? undefined,
      },
      (incoming) => {
        const status = incoming.statusCode ?? 500;
        const responseHeaders = new Headers();
        for (const [key, value] of Object.entries(incoming.headers)) {
          if (value !== undefined) responseHeaders.set(key, String(value));
        }
        if ([204, 205, 304].includes(status)) {
          incoming.resume();
          resolve(new Response(null, { status, headers: responseHeaders }));
          return;
        }
        resolve(
          new Response(Readable.toWeb(incoming) as ReadableStream<Uint8Array>, {
            status,
            headers: responseHeaders,
          }),
        );
      },
    ).on("error", reject);
  });
