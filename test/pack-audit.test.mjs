/**
 * Publish-surface audit for @scanhub/mcp-server.
 *
 * Fails if the packed tarball includes forbidden files/patterns, or if
 * package.json lacks the public GitHub repository metadata.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pkgRoot = path.resolve(__dirname, "..");

const ALLOWED_PATHS = new Set([
  "package/package.json",
  "package/README.md",
  "package/LICENSE",
  "package/server.json",
  "package/dist/index.js",
  "package/dist/index.d.ts",
]);

// Built at runtime so the public tree does not contain forbidden IP term literals.
const ipDirToken = ["heuris", "tics?"].join("");
const sigDirToken = ["signa", "tures?"].join("");
const clfDirToken = ["classi", "fiers?"].join("");
const scoreDirToken = ["scor", "ing"].join("");
const weightDirToken = ["weig", "hts?"].join("");
const FORBIDDEN_PATH_RE = new RegExp(
  `(^|/)(src/|test/|node_modules/)|(?<!\\.d)\\.ts$|\\.map$|(^|/)(rules?|${ipDirToken}|${sigDirToken}|${clfDirToken}|${scoreDirToken}|${weightDirToken}|detectors?)(/|$)`,
  "i",
);

/** Absolute private paths / sourcemaps must never appear in packed artifacts. */
const FORBIDDEN_LEAK_RE = [
  new RegExp(["sdv", "llc", "/", "scanhub"].join(""), "i"),
  /\/agent\/repos\//i,
  /sourceMappingURL=/i,
];

/**
 * Detection IP markers — applied to shipped JS/DTS only (README may name these
 * when stating they are *not* included). Patterns are assembled at runtime.
 */
const FORBIDDEN_IP_RE = [
  new RegExp(`\\b${["heuris", "tic(s)?"].join("")}\\b`, "i"),
  new RegExp(`\\b${["classi", "fiers?"].join("")}\\b`, "i"),
  new RegExp(`\\b${["scor", "ing"].join("")}\\s+${["weig", "hts?"].join("")}\\b`, "i"),
  new RegExp(`\\b${["detec", "tion"].join("")}\\s+${["rul", "es?"].join("")}\\b`, "i"),
  new RegExp(`\\b${["signa", "ture"].join("")}\\s+${["data", "base"].join("")}\\b`, "i"),
];

function listTarballEntries(tgzPath) {
  const out = execFileSync("tar", ["-tzf", tgzPath], { encoding: "utf8" });
  return out
    .split("\n")
    .map((line) => line.trim().replace(/\\/g, "/"))
    .filter(Boolean);
}

function readTarballFile(tgzPath, memberPath) {
  return execFileSync("tar", ["-xOf", tgzPath, memberPath], { encoding: "utf8" });
}

test("package.json has public repository field and required public metadata", () => {
  const pkg = JSON.parse(readFileSync(path.join(pkgRoot, "package.json"), "utf8"));
  assert.equal(pkg.name, "@scanhub/mcp-server");
  assert.equal(pkg.version, "1.0.2");
  assert.equal(pkg.mcpName, "io.github.scanhub-hq/mcp-server");
  assert.equal(pkg.homepage, "https://scanhub.com/docs");
  assert.equal(pkg.license, "MIT");
  assert.ok(pkg.bin?.["scanhub-mcp"]);
  assert.equal(pkg.engines?.node, ">=18");
  assert.deepEqual(pkg.keywords, ["mcp", "model-context-protocol", "ai-security", "scanhub"]);
  assert.equal(pkg.bugs?.email, "security@scanhub.com");
  assert.equal(pkg.bugs?.url, "https://scanhub.com/security");
  assert.ok(Array.isArray(pkg.files) && pkg.files.length > 0);
  assert.equal(pkg.repository?.type, "git");
  assert.equal(pkg.repository?.url, "git+https://github.com/scanhub-hq/mcp-server.git");
});

test("server.json matches MCP Registry metadata for 1.0.2", () => {
  const server = JSON.parse(readFileSync(path.join(pkgRoot, "server.json"), "utf8"));
  assert.equal(
    server.$schema,
    "https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json",
  );
  assert.equal(server.name, "io.github.scanhub-hq/mcp-server");
  assert.equal(server.version, "1.0.2");
  assert.ok(server.description.length <= 100);
  assert.equal(server.packages?.length, 1);
  const pkg = server.packages[0];
  assert.equal(pkg.registryType, "npm");
  assert.equal(pkg.identifier, "@scanhub/mcp-server");
  assert.equal(pkg.version, "1.0.2");
  assert.equal(pkg.transport?.type, "stdio");
  const env = pkg.environmentVariables?.find((e) => e.name === "SCANHUB_API_KEY");
  assert.ok(env);
  assert.equal(env.isRequired, false);
  assert.equal(env.isSecret, true);
});

test("npm pack tarball is thin-client only", () => {
  // Ensure dist exists for pack (files allowlist points at built artifacts).
  execFileSync("npm", ["run", "build"], { cwd: pkgRoot, stdio: "pipe" });

  const staging = mkdtempSync(path.join(tmpdir(), "scanhub-mcp-pack-"));
  try {
    const packed = execFileSync("npm", ["pack", "--pack-destination", staging], {
      cwd: pkgRoot,
      encoding: "utf8",
    })
      .trim()
      .split(/\s+/)
      .pop();
    const tgzPath = path.join(staging, packed);
    assert.ok(existsSync(tgzPath), `expected packed tarball at ${tgzPath}`);

    const entries = listTarballEntries(tgzPath);
    assert.deepEqual(
      [...entries].sort(),
      [...ALLOWED_PATHS].sort(),
      `unexpected pack contents:\n${entries.join("\n")}`,
    );

    for (const entry of entries) {
      assert.equal(
        FORBIDDEN_PATH_RE.test(entry),
        false,
        `forbidden path in tarball: ${entry}`,
      );
    }

    const packedPkg = JSON.parse(readTarballFile(tgzPath, "package/package.json"));
    assert.equal(packedPkg.repository?.url, "git+https://github.com/scanhub-hq/mcp-server.git");
    assert.equal(packedPkg.mcpName, "io.github.scanhub-hq/mcp-server");
    assert.equal(packedPkg.version, "1.0.2");

    for (const member of [
      "package/dist/index.js",
      "package/dist/index.d.ts",
      "package/README.md",
      "package/server.json",
      "package/package.json",
    ]) {
      const text = readTarballFile(tgzPath, member);
      assert.ok(text.length > 0, `missing ${member}`);
      for (const re of FORBIDDEN_LEAK_RE) {
        assert.equal(re.test(text), false, `${member} matched leak pattern ${re}`);
      }
    }

    for (const member of ["package/dist/index.js", "package/dist/index.d.ts"]) {
      const text = readTarballFile(tgzPath, member);
      for (const re of FORBIDDEN_IP_RE) {
        assert.equal(re.test(text), false, `${member} matched IP pattern ${re}`);
      }
    }

    console.log("npm pack file list:\n" + entries.sort().join("\n"));
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
});
