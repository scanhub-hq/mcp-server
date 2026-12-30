#!/usr/bin/env node
/**
 * @scanhub/mcp-server
 *
 * Zero-heavy-dependency stdio MCP bridge.
 * Forwards JSON-RPC 2.0 requests (initialize, tools/list, tools/call, ping)
 * to https://scanhub.com/api/mcp with optional SCANHUB_API_KEY auth.
 */
import { createInterface } from "node:readline";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

export const VERSION = "1.0.2";
export const DEFAULT_API_URL = "https://scanhub.com";

export type JsonRpcId = string | number | null;

export interface JsonRpcRequest {
  jsonrpc?: string;
  id?: JsonRpcId;
  method?: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: JsonRpcId;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

export interface McpServerOptions {
  apiUrl?: string;
  apiKey?: string;
  fetchImpl?: typeof fetch;
  write?: (line: string) => void;
}

export function normalizeApiUrl(url?: string): string {
  return (url || process.env.SCANHUB_API_URL || DEFAULT_API_URL).replace(/\/$/, "");
}

export function buildHeaders(apiKey?: string): Record<string, string> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json",
    "User-Agent": `scanhub-mcp-server/${VERSION}`,
  };
  const key = apiKey || process.env.SCANHUB_API_KEY;
  if (key) {
    headers.Authorization = `Bearer ${key}`;
    headers["X-API-Key"] = key;
    headers["X-ScanHub-Api-Key"] = key;
  }
  return headers;
}

export function rpcResult(id: JsonRpcId, result: unknown): JsonRpcResponse {
  return { jsonrpc: "2.0", id: id ?? null, result };
}

export function rpcError(id: JsonRpcId, code: number, message: string, data?: unknown): JsonRpcResponse {
  return {
    jsonrpc: "2.0",
    id: id ?? null,
    error: data === undefined ? { code, message } : { code, message, data },
  };
}

/**
 * Encode a JSON-RPC message using MCP stdio framing:
 *   Content-Length: <n>\r\n\r\n<body>
 * Also accepts raw newline-delimited JSON for simple clients/tests.
 */
export function encodeMessage(message: unknown, framing: "lsp" | "ndjson" = "ndjson"): string {
  const body = JSON.stringify(message);
  if (framing === "lsp") {
    return `Content-Length: ${Buffer.byteLength(body, "utf8")}\r\n\r\n${body}`;
  }
  return body + "\n";
}

export class FrameDecoder {
  #buffer = Buffer.alloc(0);
  #mode: "unknown" | "lsp" | "ndjson" = "unknown";

  push(chunk: Buffer | string): JsonRpcRequest[] {
    const buf = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
    this.#buffer = Buffer.concat([this.#buffer, buf]);
    const out: JsonRpcRequest[] = [];

    while (this.#buffer.length > 0) {
      if (this.#mode === "unknown") {
        const preview = this.#buffer.toString("utf8", 0, Math.min(this.#buffer.length, 32));
        if (/^Content-Length:/i.test(preview)) this.#mode = "lsp";
        else this.#mode = "ndjson";
      }

      if (this.#mode === "lsp") {
        const headerEnd = this.#buffer.indexOf("\r\n\r\n");
        if (headerEnd === -1) break;
        const header = this.#buffer.toString("utf8", 0, headerEnd);
        const match = header.match(/Content-Length:\s*(\d+)/i);
        if (!match) {
          // Corrupt header — fall back to ndjson on remaining data.
          this.#mode = "ndjson";
          this.#buffer = this.#buffer.subarray(headerEnd + 4);
          continue;
        }
        const length = Number(match[1]);
        const start = headerEnd + 4;
        if (this.#buffer.length < start + length) break;
        const body = this.#buffer.subarray(start, start + length).toString("utf8");
        this.#buffer = this.#buffer.subarray(start + length);
        out.push(JSON.parse(body) as JsonRpcRequest);
      } else {
        const nl = this.#buffer.indexOf("\n");
        if (nl === -1) break;
        const line = this.#buffer.subarray(0, nl).toString("utf8").replace(/\r$/, "");
        this.#buffer = this.#buffer.subarray(nl + 1);
        if (!line.trim()) continue;
        out.push(JSON.parse(line) as JsonRpcRequest);
      }
    }
    return out;
  }
}

export class ScanHubMcpBridge {
  readonly apiUrl: string;
  readonly apiKey?: string;
  readonly fetchImpl: typeof fetch;
  readonly write: (line: string) => void;
  framing: "lsp" | "ndjson" = "ndjson";

  constructor(options: McpServerOptions = {}) {
    this.apiUrl = normalizeApiUrl(options.apiUrl);
    this.apiKey = options.apiKey || process.env.SCANHUB_API_KEY;
    this.fetchImpl = options.fetchImpl || fetch;
    this.write = options.write || ((line: string) => process.stdout.write(line));
  }

  async forward(request: JsonRpcRequest): Promise<JsonRpcResponse> {
    if (!request || typeof request !== "object") {
      return rpcError(null, -32600, "Invalid Request");
    }
    if (request.jsonrpc && request.jsonrpc !== "2.0") {
      return rpcError(request.id ?? null, -32600, "Invalid Request");
    }
    if (!request.method) {
      return rpcError(request.id ?? null, -32600, "Missing method");
    }

    try {
      const res = await this.fetchImpl(`${this.apiUrl}/api/mcp`, {
        method: "POST",
        headers: buildHeaders(this.apiKey),
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: request.id ?? null,
          method: request.method,
          params: request.params || {},
        }),
      });
      const text = await res.text();
      let payload: JsonRpcResponse;
      try {
        payload = JSON.parse(text) as JsonRpcResponse;
      } catch {
        return rpcError(request.id ?? null, -32000, `Upstream returned non-JSON (HTTP ${res.status})`);
      }
      if (!payload.jsonrpc) {
        // Upstream may return a bare result object in edge cases — wrap it.
        return rpcResult(request.id ?? null, payload);
      }
      // Preserve upstream id if present; otherwise echo request id.
      if (payload.id === undefined || payload.id === null) {
        payload.id = request.id ?? null;
      }
      return payload;
    } catch (err) {
      return rpcError(
        request.id ?? null,
        -32000,
        err instanceof Error ? err.message : "Upstream request failed",
      );
    }
  }

  send(response: JsonRpcResponse): void {
    this.write(encodeMessage(response, this.framing));
  }

  async handle(request: JsonRpcRequest): Promise<void> {
    // Notifications (no id) for initialized — acknowledge locally without upstream noise.
    if (request.method === "notifications/initialized" || request.method === "initialized") {
      return;
    }
    const response = await this.forward(request);
    // Only respond when the request had an id (JSON-RPC notification rule).
    if (request.id !== undefined) {
      this.send(response);
    }
  }
}

export async function startStdioServer(options: McpServerOptions = {}): Promise<ScanHubMcpBridge> {
  const bridge = new ScanHubMcpBridge(options);
  const decoder = new FrameDecoder();

  // Prefer Content-Length framing once we see it; otherwise NDJSON lines.
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity, terminal: false });

  // Also support raw binary Content-Length frames via stdin 'data' when not using readline chunks cleanly.
  // Readline is sufficient for NDJSON; for LSP framing we listen on stdin directly.
  process.stdin.on("data", async (chunk: Buffer) => {
    try {
      // Detect framing from first bytes
      const preview = chunk.toString("utf8", 0, Math.min(chunk.length, 32));
      if (/^Content-Length:/i.test(preview)) bridge.framing = "lsp";

      // When using Content-Length, bypass readline path by feeding decoder.
      if (bridge.framing === "lsp") {
        const messages = decoder.push(chunk);
        for (const msg of messages) {
          await bridge.handle(msg);
        }
      }
    } catch (err) {
      bridge.send(rpcError(null, -32700, err instanceof Error ? err.message : "Parse error"));
    }
  });

  rl.on("line", async (line) => {
    if (bridge.framing === "lsp") return; // handled by data listener
    try {
      if (!line.trim()) return;
      const msg = JSON.parse(line) as JsonRpcRequest;
      await bridge.handle(msg);
    } catch (err) {
      bridge.send(rpcError(null, -32700, err instanceof Error ? err.message : "Parse error"));
    }
  });

  // Keep process alive.
  process.stdin.resume();
  return bridge;
}

const isDirectRun = (() => {
  try {
    const thisFile = realpathSync(fileURLToPath(import.meta.url));
    const invoked = process.argv[1] ? realpathSync(path.resolve(process.argv[1])) : "";
    return thisFile === invoked;
  } catch {
    return false;
  }
})();

if (isDirectRun) {
  if (process.argv.includes("--help") || process.argv.includes("-h")) {
    console.log(`@scanhub/mcp-server v${VERSION}

Stdio MCP bridge to ScanHub.

Env:
  SCANHUB_API_URL   Base URL (default https://scanhub.com)
  SCANHUB_API_KEY   Optional API key for Pro+ quotas

Usage:
  npx @scanhub/mcp-server
  node dist/index.js
`);
    process.exit(0);
  }
  startStdioServer().catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
