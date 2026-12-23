import { afterAll, describe, expect, test } from "bun:test";
import { isPublicAddress, parseIPv6 } from "@/lib/net/ip";
import { checkUrl, safeFetch, SafeFetchError } from "@/lib/net/safe-fetch";

const hits: string[] = [];
const server = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  fetch(req) {
    const url = new URL(req.url);
    hits.push(url.pathname);
    const to = (location: string) => new Response(null, { status: 302, headers: { location } });
    switch (url.pathname) {
      case "/ok":
        return new Response("hello", { headers: { "content-type": "text/plain" } });
      case "/host":
        return new Response(req.headers.get("host"));
      case "/to-metadata":
        return to("http://169.254.169.254/latest/meta-data/iam/security-credentials/");
      case "/to-mapped":
        return to("http://[::ffff:10.0.0.1]/");
      case "/to-file":
        return to("file:///etc/passwd");
      case "/to-ok":
        return to("/ok");
      case "/loop":
        return to("/loop");
      case "/big-declared":
        return new Response(new Uint8Array(2 * 1024 * 1024));
      case "/big-stream":
        return new Response(
          new ReadableStream({
            async pull(controller) {
              controller.enqueue(new Uint8Array(64 * 1024));
              await Bun.sleep(1);
            },
          }),
        );
      case "/busy":
        return new Response("busy", { status: 503 });
      default:
        return new Response("no", { status: 404 });
    }
  },
});
afterAll(() => server.stop(true));

const base = `http://127.0.0.1:${server.port}`;
const onlyTestServer = { allowAddress: (ip: string) => ip === "127.0.0.1", maxBytes: 1024 * 1024 };

async function failure(p: Promise<unknown>) {
  const err = await p.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(SafeFetchError);
  return err as SafeFetchError;
}

describe("isPublicAddress", () => {
  const blocked = [
    "127.0.0.1",
    "127.1.2.3",
    "10.0.0.5",
    "172.16.0.1",
    "172.31.255.255",
    "192.168.1.1",
    "169.254.169.254",
    "100.64.0.1",
    "0.0.0.0",
    "224.0.0.1",
    "255.255.255.255",
    "198.18.0.1",
    "::",
    "::1",
    "fe80::1",
    "fe80::1%en0",
    "fc00::1",
    "fd00:ec2::254",
    "ff02::1",
    "::ffff:127.0.0.1",
    "::ffff:7f00:1",
    "::ffff:169.254.169.254",
    "::ffff:a9fe:a9fe",
    "::ffff:10.0.0.1",
    "::ffff:0:192.168.0.1",
    "::127.0.0.1",
    "64:ff9b::a9fe:a9fe",
    "2002:7f00:1::",
    "2001:db8::1",
    "2001:0:4136:e378::1",
    "not-an-ip",
  ];
  const allowed = ["8.8.8.8", "1.1.1.1", "13.32.1.10", "172.32.0.1", "2606:4700:4700::1111", "2a00:1450:4001:81c::200e", "::ffff:8.8.8.8"];

  for (const ip of blocked) test(`blocks ${ip}`, () => expect(isPublicAddress(ip)).toBe(false));
  for (const ip of allowed) test(`allows ${ip}`, () => expect(isPublicAddress(ip)).toBe(true));

  test("parses IPv6 forms", () => {
    expect(parseIPv6("::ffff:1.2.3.4")).toEqual([0, 0, 0, 0, 0, 0xffff, 0x102, 0x304]);
    expect(parseIPv6("1::")).toEqual([1, 0, 0, 0, 0, 0, 0, 0]);
    expect(parseIPv6("1:2:3:4:5:6:7:8:9")).toBeNull();
    expect(parseIPv6("1::2::3")).toBeNull();
  });
});

describe("checkUrl", () => {
  for (const raw of ["file:///etc/passwd", "data:,x", "data:application/pdf;base64,JVBERi0=", "gopher://x/", "ftp://example.com/a.pdf", "javascript:alert(1)", "not a url"]) {
    test(`rejects ${raw}`, () => expect(() => checkUrl(raw)).toThrow(SafeFetchError));
  }
  test("rejects credentials in the URL", () => expect(() => checkUrl("https://user:pass@example.com/a.pdf")).toThrow(/credentials/));
  test("accepts http and https", () => {
    expect(checkUrl("https://d2ufls9ug2ki79.cloudfront.net/a.pdf").hostname).toBe("d2ufls9ug2ki79.cloudfront.net");
    expect(checkUrl("http://example.com:8080/a.pdf").port).toBe("8080");
  });
});

describe("safeFetch", () => {
  test("refuses loopback without connecting", async () => {
    const before = hits.length;
    const err = await failure(safeFetch(`${base}/ok`, { maxBytes: 1024, allowPrivate: false }));
    expect(err.code).toBe("blocked_address");
    expect(err.retryable).toBe(false);
    expect(hits.length).toBe(before);
  });

  test("refuses IPv4-mapped IPv6 loopback and a hostname that resolves to loopback", async () => {
    expect((await failure(safeFetch(`http://[::ffff:127.0.0.1]:${server.port}/ok`, { maxBytes: 1024, allowPrivate: false }))).code).toBe("blocked_address");
    expect((await failure(safeFetch(`http://localhost:${server.port}/ok`, { maxBytes: 1024, allowPrivate: false }))).code).toBe("blocked_address");
  });

  test("refuses a host when any DNS answer is private", async () => {
    const resolve = async () => ["93.184.216.34", "10.0.0.7"];
    expect((await failure(safeFetch("http://mixed.example/a.pdf", { maxBytes: 1024, resolve, allowPrivate: false }))).code).toBe("blocked_address");
  });

  test("refuses file: and data: URLs", async () => {
    expect((await failure(safeFetch("file:///etc/hosts", { maxBytes: 1024 }))).code).toBe("blocked_scheme");
    expect((await failure(safeFetch("data:,hello", { maxBytes: 1024 }))).code).toBe("blocked_scheme");
  });

  test("fetches an allowed address and follows a same-host redirect", async () => {
    const res = await safeFetch(`${base}/to-ok`, onlyTestServer);
    expect(new TextDecoder().decode(res.bytes)).toBe("hello");
    expect(res.url).toBe(`${base}/ok`);
  });

  test("checks every redirect hop", async () => {
    expect((await failure(safeFetch(`${base}/to-metadata`, onlyTestServer))).code).toBe("blocked_address");
    expect((await failure(safeFetch(`${base}/to-mapped`, onlyTestServer))).code).toBe("blocked_address");
    expect((await failure(safeFetch(`${base}/to-file`, onlyTestServer))).code).toBe("blocked_scheme");
    expect((await failure(safeFetch(`${base}/loop`, onlyTestServer))).code).toBe("too_many_redirects");
  });

  test("connects to the pinned address and keeps the original Host header", async () => {
    const asked: string[] = [];
    const resolve = async (host: string) => {
      asked.push(host);
      return ["127.0.0.1"];
    };
    const res = await safeFetch(`http://files.example:${server.port}/host`, { ...onlyTestServer, resolve });
    expect(new TextDecoder().decode(res.bytes)).toBe(`files.example:${server.port}`);
    expect(asked).toEqual(["files.example"]);
  });

  test("aborts bodies over the byte cap, declared or streamed", async () => {
    const declared = await failure(safeFetch(`${base}/big-declared`, onlyTestServer));
    expect(declared.code).toBe("too_large");
    const streamed = await failure(safeFetch(`${base}/big-stream`, { ...onlyTestServer, timeoutMs: 10_000 }));
    expect(streamed.code).toBe("too_large");
    expect(streamed.retryable).toBe(false);
  });

  test("reports HTTP errors without the URL and marks 5xx retryable", async () => {
    const missing = await failure(safeFetch(`${base}/missing`, onlyTestServer));
    expect(missing).toMatchObject({ code: "http", httpStatus: 404, retryable: false });
    expect(missing.message).not.toContain("127.0.0.1");
    expect(await failure(safeFetch(`${base}/busy`, onlyTestServer))).toMatchObject({ code: "http", retryable: true });
  });
});
