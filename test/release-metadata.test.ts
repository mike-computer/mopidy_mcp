// Keeps the MCP Registry manifest (server.json) and the Docker image in sync
// with package.json, so a version bump cannot publish mismatched metadata.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { SETTINGS } from "../src/config.js";

const read = (path: string) =>
  readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

interface PackageJson {
  name: string;
  version: string;
  mcpName: string;
  packageManager: string;
  engines: { node: string };
}

interface ServerJson {
  name: string;
  version: string;
  packages: {
    registryType: string;
    identifier: string;
    version?: string;
    environmentVariables?: { name: string }[];
  }[];
}

const pkg = JSON.parse(read("package.json")) as PackageJson;
const server = JSON.parse(read("server.json")) as ServerJson;
const dockerfile = read("Dockerfile");
const byType = (type: string) =>
  server.packages.find((entry) => entry.registryType === type);

describe("server.json", () => {
  it("name matches package.json mcpName", () => {
    expect(server.name).toBe(pkg.mcpName);
  });

  it("server and npm package versions match package.json", () => {
    expect(server.version).toBe(pkg.version);
    expect(byType("npm")).toMatchObject({
      identifier: pkg.name,
      version: pkg.version,
    });
  });

  it("OCI package points at the GHCR image tagged with the package.json version", () => {
    expect(byType("oci")?.identifier).toBe(
      `ghcr.io/mike-computer/mopidy-mcp:${pkg.version}`,
    );
  });

  it("documents only environment variables the server reads", () => {
    const known = new Set<string>(
      Object.values(SETTINGS).map((setting) => setting.env),
    );
    const documented = server.packages.flatMap((entry) =>
      (entry.environmentVariables ?? []).map((variable) => variable.name),
    );
    expect(documented.length).toBeGreaterThan(0);
    expect(documented.filter((name) => !known.has(name))).toEqual([]);
  });
});

describe("Dockerfile", () => {
  it("labels the image with the MCP server name for registry ownership checks", () => {
    expect(dockerfile).toContain(
      `io.modelcontextprotocol.server.name="${pkg.mcpName}"`,
    );
  });

  it("uses the pnpm version from packageManager and the Node major from engines", () => {
    const pnpm = pkg.packageManager.replace(/^pnpm@/, "");
    const nodeMajor = /\d+/.exec(pkg.engines.node)?.[0];
    expect(dockerfile).toContain(`ARG PNPM_VERSION=${pnpm}`);
    expect(dockerfile).toMatch(
      new RegExp(`ARG NODE_IMAGE=node:${nodeMajor ?? "?"}-`),
    );
  });
});
