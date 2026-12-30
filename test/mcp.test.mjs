import assert from "node:assert/strict";
import { createServer } from "node:http";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import test from "node:test";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pkgRoot = path.resolve(__dirname, "..");
const distEntry = path.join(pkgRoot, "dist", "index.js");

async function load() {
  return import(pathToFileURL(distEntry).href + `?t=${Date.now()}`);
}

function startMockMcp(handler) {
  return new Promise((resolve) => {
    const server = createServer(async (req, res) => {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const bodyText = Buffer.concat(chunks).toString("utf8");
      let body = {};
      try {
        body = bodyText ? JSON.parse(bodyText) : {};
      } catch {
        body = {};
      }
      const result = await handler(req, body);
      res.writeHead(result.status || 200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(result.json ?? {}));
    });
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      resolve({
        url: `http://127.0.0.1:${port}`,
        close: () => new Promise((r) => server.close(() => r())),
      });
    });
  });
}

test("encodeMessage ndjson and lsp framing", async () => {
  const mod = await load();
  const msg = { jsonrpc: "2.0", id: 1, result: { ok: true } };
  const nd = mod.encodeMessage(msg, "ndjson");
  assert.equal(nd, JSON.stringify(msg) + "\n");
  const lsp = mod.encodeMessage(msg, "lsp");
  assert.match(lsp, /^Content-Length: \d+\r\n\r\n/);
  assert.ok(lsp.includes('"ok":true'));
});

test("FrameDecoder parses ndjson and Content-Length frames", async () => {
  const mod = await load();
  const decoder = new mod.FrameDecoder();
  const a = decoder.push('{"jsonrpc":"2.0","id":1,"method":"ping"}\n');
  assert.equal(a.length, 1);
  assert.equal(a[0].method, "ping");

  const body = JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" });
  const frame = `Content-Length: ${Buffer.byteLength(body, "utf8")}\r\n\r\n${body}`;
  const decoder2 = new mod.FrameDecoder();
  const b = decoder2.push(frame);
  assert.equal(b.length, 1);
  assert.equal(b[0].method, "tools/list");
});

test("initialize / tools/list / tools/call forwarding", async () => {
  const mock = await startMockMcp((req, body) => {
    assert.equal(req.method, "POST");
    assert.equal(req.url, "/api/mcp");
    assert.ok(req.headers["authorization"]?.startsWith("Bearer "));

    if (body.method === "initialize") {
      return {
        status: 200,
        json: {
          jsonrpc: "2.0",
          id: body.id,
          result: {
            protocolVersion: "2024-11-05",
            capabilities: { tools: {} },
            serverInfo: { name: "scanhub", version: "1.0.0" },
          },
        },
      };
    }
    if (body.method === "tools/list") {
      return {
        status: 200,
        json: {
          jsonrpc: "2.0",
          id: body.id,
          result: {
            tools: [{ name: "scan_url", description: "Scan a URL", inputSchema: { type: "object" } }],
          },
        },
      };
    }
    if (body.method === "tools/call") {
      assert.equal(body.params.name, "scan_url");
      return {
        status: 200,
        json: {
          jsonrpc: "2.0",
          id: body.id,
          result: {
            content: [{ type: "text", text: "{\"ok\":true}" }],
            structuredContent: { ok: true, grade: "A" },
          },
        },
      };
    }
    return { status: 404, json: { jsonrpc: "2.0", id: body.id, error: { code: -32601, message: "not found" } } };
  });

  try {
    const mod = await load();
    const written = [];
    const bridge = new mod.ScanHubMcpBridge({
      apiUrl: mock.url,
      apiKey: "test-key",
      write: (line) => written.push(line),
    });

    const init = await bridge.forward({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "test", version: "1" } },
    });
    assert.equal(init.result.serverInfo.name, "scanhub");

    const list = await bridge.forward({ jsonrpc: "2.0", id: 2, method: "tools/list" });
    assert.equal(list.result.tools[0].name, "scan_url");

    const call = await bridge.forward({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: "scan_url", arguments: { target: "https://example.com" } },
    });
    assert.equal(call.result.structuredContent.grade, "A");
  } finally {
    await mock.close();
  }
});

test("error handling for invalid JSON-RPC and upstream failures", async () => {
  const mod = await load();
  const bridge = new mod.ScanHubMcpBridge({
    apiUrl: "http://127.0.0.1:9",
    fetchImpl: async () => {
      throw new Error("network down");
    },
  });

  const missing = await bridge.forward({ jsonrpc: "2.0", id: 1 });
  assert.equal(missing.error.code, -32600);

  const badVersion = await bridge.forward({ jsonrpc: "1.0", id: 2, method: "ping" });
  assert.equal(badVersion.error.code, -32600);

  const down = await bridge.forward({ jsonrpc: "2.0", id: 3, method: "ping" });
  assert.equal(down.error.code, -32000);
  assert.match(down.error.message, /network down/);
});

test("rpc helpers", async () => {
  const mod = await load();
  assert.deepEqual(mod.rpcResult(1, { ok: true }), { jsonrpc: "2.0", id: 1, result: { ok: true } });
  assert.equal(mod.rpcError(null, -32700, "Parse error").error.code, -32700);
});
