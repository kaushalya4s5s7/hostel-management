/**
 * Architecture rules (ARCHITECTURE.md "Layers"). Run by scripts/verify.sh.
 * Each message says what to do instead, so an agent can fix the violation without asking.
 * @type {import("dependency-cruiser").IConfiguration}
 */
module.exports = {
  forbidden: [
    {
      name: "no-circular",
      severity: "error",
      comment: "Circular imports hide layering mistakes. Extract the shared part into src/lib.",
      from: {},
      to: { circular: true },
    },
    {
      name: "ui-never-touches-db",
      severity: "error",
      comment:
        "Pages and components never import the database layer. Call a service in src/server/<module> (it applies tenant scope and authorize()).",
      from: { path: "^src/(app|components)/" },
      to: { path: "^src/server/db/" },
    },
    {
      name: "identity-through-its-entry",
      severity: "error",
      comment:
        "Pages and components use identity (getCtx, authorize, auth) only through src/server/identity/index.ts, so every entry point goes through the same context and permission checks.",
      from: { path: "^src/(app|components)/" },
      to: { path: "^src/server/identity/(?!index\\.ts$)" },
    },
    {
      name: "server-never-imports-ui",
      severity: "error",
      comment: "src/server is UI-free. Move shared code into src/lib.",
      from: { path: "^src/server/" },
      to: { path: "^src/(app|components)/" },
    },
    {
      name: "lib-is-pure",
      severity: "error",
      comment:
        "src/lib holds pure helpers (money, dates, schemas) usable on client and server. It imports nothing from app, components or server.",
      from: { path: "^src/lib/" },
      to: { path: "^src/(app|components|server)/" },
    },
    {
      name: "ui-primitives-are-dumb",
      severity: "error",
      comment: "src/components/ui are design-system primitives: no server code, no feature code.",
      from: { path: "^src/components/ui/" },
      to: { path: "^src/(server|app)/|^src/components/(?!ui/)" },
    },
    {
      name: "demo-module-is-a-leaf",
      severity: "error",
      comment:
        "src/server/demo/ seeds every module's demo data, so nothing may depend on it but the reset route (release AC7).",
      from: { path: "^src/", pathNot: "^src/(server/demo/|app/api/demo/)" },
      to: { path: "^src/server/demo/" },
    },
    {
      name: "no-test-code-in-src",
      severity: "error",
      comment: "Production code never imports test helpers.",
      from: { path: "^src/", pathNot: "\\.test\\.tsx?$" },
      to: { path: "^(tests|e2e)/" },
    },
    {
      name: "no-dev-deps-in-src",
      severity: "error",
      comment:
        "Production code may not depend on devDependencies. Move the package to dependencies if it ships.",
      from: { path: "^src/", pathNot: "\\.test\\.tsx?$" },
      to: { dependencyTypes: ["npm-dev"], dependencyTypesNot: ["type-only"] },
    },
    {
      name: "not-to-unresolvable",
      severity: "error",
      comment: "Import that does not resolve: fix the path or add the package.",
      from: {},
      to: { couldNotResolve: true },
    },
  ],
  options: {
    doNotFollow: { path: "node_modules" },
    exclude: { path: "\\.next/" },
    tsPreCompilationDeps: true,
    tsConfig: { fileName: "tsconfig.json" },
    enhancedResolveOptions: {
      exportsFields: ["exports"],
      conditionNames: ["import", "require", "node", "default", "types"],
      extensions: [".ts", ".tsx", ".js", ".mjs", ".cjs", ".json"],
    },
  },
};
