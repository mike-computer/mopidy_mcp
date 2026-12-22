/**
 * Layering rules (see openspec/changes/add-server-bootstrap/design.md, D1).
 * Run with `pnpm depcruise`. These are enforced, not advisory.
 * @type {import('dependency-cruiser').IConfiguration}
 */
module.exports = {
  forbidden: [
    {
      name: "mopidy-only-in-client-layer",
      comment:
        "Only src/mopidy/** may import mopidy.js; tools get the MopidyClient wrapper.",
      severity: "error",
      from: { pathNot: "^src/mopidy/" },
      to: { path: "node_modules/mopidy/" },
    },
    {
      name: "tools-are-transport-agnostic",
      comment:
        "Tool, resource and event modules must not depend on transports or the Node HTTP package.",
      severity: "error",
      from: { path: "^src/(tools|resources|events)/" },
      to: {
        path: ["^src/transports/", "node_modules/@modelcontextprotocol/node/"],
      },
    },
    {
      name: "events-extension-only-in-events",
      comment:
        "Only src/events/** may import the experimental MCP Events extension, so the beta feature stays removable (add-mcp-events design.md D10).",
      severity: "error",
      from: { pathNot: "^src/events/" },
      to: {
        path: "node_modules/@modelcontextprotocol/server/dist/ext/events/",
      },
    },
    {
      name: "events-independent-of-resources",
      comment:
        "MCP events and state resources share only MopidyClient.onEvent (add-mcp-events design.md D6).",
      severity: "error",
      from: { path: "^src/(events|resources)/" },
      to: {
        path: "^src/(events|resources)/",
        pathNot: "^src/$1/",
      },
    },
    {
      name: "node-http-only-in-transports",
      comment: "Only src/transports/** may import @modelcontextprotocol/node.",
      severity: "error",
      from: { pathNot: "^src/transports/" },
      to: { path: "node_modules/@modelcontextprotocol/node/" },
    },
    {
      name: "client-layer-is-mcp-agnostic",
      comment: "The Mopidy client layer must not know about MCP.",
      severity: "error",
      from: { path: "^src/mopidy/" },
      to: {
        path: [
          "node_modules/@modelcontextprotocol/",
          "^src/tools/",
          "^src/transports/",
        ],
      },
    },
    {
      name: "no-test-code-in-src",
      comment: "Production code must not import test helpers.",
      severity: "error",
      from: { path: "^src/", pathNot: "\\.test\\.ts$" },
      to: { path: ["^test/", "\\.test\\.ts$"] },
    },
    {
      name: "no-circular",
      severity: "error",
      from: {},
      to: { circular: true },
    },
    {
      name: "not-to-unresolvable",
      severity: "error",
      from: {},
      to: { couldNotResolve: true },
    },
    {
      name: "not-to-dev-dep",
      comment: "Production code must not import devDependencies.",
      severity: "error",
      from: { path: "^src/", pathNot: "\\.test\\.ts$" },
      to: { dependencyTypes: ["npm-dev"] },
    },
  ],
  options: {
    doNotFollow: { path: "node_modules" },
    tsPreCompilationDeps: true,
    tsConfig: { fileName: "tsconfig.json" },
    enhancedResolveOptions: {
      exportsFields: ["exports"],
      conditionNames: ["import", "require", "node", "default", "types"],
      mainFields: ["module", "main", "types", "typings"],
    },
  },
};
