import { describe, expect, it } from "vitest";
import { checkContract, scanWorktree } from "../src/core/contract/check.js";
import { isSpec, maybeSpec, readSpec } from "../src/core/openapi.js";
import { commit, fit, project, seen } from "./fit-helpers.js";
import { makeRepo } from "./helpers.js";

const PET = (name = "Pet", field = "price") => `    ${name}:
      type: object
      required: [id, ${field}]
      properties:
        id: { type: integer }
        ${field}:
          type: number
        tags: { type: array, items: { type: string } }
        status: { type: string, enum: [free, sold] }
`;
const API = (o: { path?: string; schema?: string; name?: string; more?: string } = {}) => `openapi: 3.0.3
info: { title: Pets, version: "1" }
servers:
  - url: https://pets.example/api
paths:
  ${o.path ?? "/pets"}:
    get:
      operationId: listPets
      responses:
        "200":
          description: ok
          content:
            application/json:
              schema:
                type: array
                items:
                  $ref: "#/components/schemas/${o.name ?? "Pet"}"
    post:
      operationId: addPet
      requestBody:
        content:
          application/json:
            schema:
              $ref: "#/components/schemas/${o.name ?? "Pet"}"
      responses:
        "204": { description: none }
${o.more ?? ""}components:
  schemas:
${o.schema ?? PET()}`;
const CALL = 'export async function all() {\n  const pets = await (await fetch("/api/pets")).json();\n  return pets.map((p) => p.price);\n}\n';
const START = { "web/start.js": "export const start = 1;\n" };

describe("reading an OpenAPI file", () => {
  it("its paths with the servers' prefix, the fields of answer and request, and their lines", () => {
    const text = API();
    expect(isSpec(text)).toBe(true);
    const spec = readSpec("openapi.yaml", text);
    expect(spec.error).toBeNull();
    expect(spec.endpoints.map((e) => [e.method, e.path, e.line, e.response, e.request])).toEqual([
      ["GET", "/api/pets", 7, 'Array<{ id: number; price: number; tags?: Array<string>; status?: string }>', "none"],
      ["POST", "/api/pets", 18, "none", "{ id: number; price: number; tags?: Array<string>; status?: string }"],
    ]);
    expect(text.split("\n")[spec.schemas.get("Pet")! - 1]).toBe("    Pet:");
  });

  it("Swagger 2 in JSON, allOf, and a schema that points to itself", () => {
    const spec = readSpec("swagger.json", JSON.stringify({
      swagger: "2.0", basePath: "/v1",
      paths: { "/a/{id}": { parameters: [{ in: "path", name: "id" }], put: { parameters: [{ in: "body", schema: { $ref: "#/definitions/Node" } }], responses: { 200: { schema: { allOf: [{ $ref: "#/definitions/Node" }, { type: "object", properties: { extra: { type: "boolean" } } }] } } } } } },
      definitions: { Node: { type: "object", required: ["name"], properties: { name: { type: "string" }, next: { $ref: "#/definitions/Node" } } } },
    }, null, 2));
    const [e] = spec.endpoints;
    expect([e!.method, e!.path]).toEqual(["PUT", "/v1/a/{id}"]);
    expect(e!.response).toMatch(/^\{ name: string; next\?: \{ name: string; .*extra\?: boolean \}$/);
  });

  it("says why when it does not parse, and what it does not know", () => {
    expect(readSpec("a.yaml", "openapi: 3.0.0\n paths: [\n").error).toMatchObject({ line: expect.any(Number), text: expect.any(String) });
    const e = readSpec("a.yaml", 'openapi: 3.0.0\npaths:\n  /a:\n    get:\n      responses: { "200": { description: ok, content: { text/plain: { schema: { type: string } } } } }\n').endpoints[0]!;
    expect([e.response, e.why]).toEqual([null, "the answer is not JSON"]);
  });

  it("only files with a telling name are opened", () => {
    expect(["openapi.yaml", "docs/swagger.json", "api/v1.yml", "open-api/immich-openapi-specs.json"].every(maybeSpec)).toBe(true);
    expect(["package.json", "api/package.json", "locales/en.json", "api/tsconfig.json", ".github/workflows/api.yml"].some(maybeSpec)).toBe(false);
  });
});

describe("changehop check with an OpenAPI file as the backend", () => {
  const check = (files: Record<string, string>) => {
    const repo = makeRepo();
    commit(repo, files);
    return checkContract({ ...scanWorktree(repo), shapes: [] });
  };

  it("finds a call the file does not have, a field it does not list and one that is missing", () => {
    const r = check({ "openapi.yaml": API(), "backend/main.go": "package main\n", "web/a.js": 'export async function f() {\n  await fetch("/api/dogs");\n  const pets = await (await fetch("/api/pets")).json();\n  pets[0].cost;\n  await fetch("/api/pets", { method: "POST", body: JSON.stringify({ id: 1 }) });\n}\n' });
    expect(r.problems.map((p) => [p.kind, p.line])).toEqual([["wrong-path", 2], ["unknown-field", 4], ["missing-request-field", 5]]);
    expect(r.problems[1]!.message).toContain("but openapi.yaml does not list it");
    expect(r.problems[2]!.message).toBe('does not send "price", which POST /api/pets requires (openapi.yaml line 18).');
  });

  it("the client openapi-fetch", () => {
    const r = check({ "openapi.yaml": API(), "web/a.ts": 'import createClient from "openapi-fetch";\nconst client = createClient({ baseUrl: "https://pets.example/api" });\nexport async function f() {\n  const { data } = await client.GET("/pets");\n  await client.GET("/cats");\n  return data[0].cost;\n}\n' });
    expect(r.problems.map((p) => [p.kind, p.line])).toEqual([["unknown-field", 6]]);
    expect(r.calls).toBe(1); // a path whose beginning is not known is only matched, not blamed
  });

  it("the code counts where changehop reads its routes", () => {
    const r = check({ "openapi.yaml": API(), "server.js": 'import express from "express";\nconst app = express();\napp.get("/api/pets", (q, s) => s.json([{ id: 1, cost: 2 }]));\n', "web/a.js": CALL.replace("p.price", "p.cost") });
    expect(r.problems).toEqual([]);
  });
});

describe("changehop fit: OpenAPI files", () => {
  it("a field and a path the other branch's file no longer has", () => {
    const repo = project({ "openapi.yaml": API(), ...START }, { "openapi.yaml": API({ schema: PET("Pet", "cost") }) }, { "web/pets.js": CALL });
    const r = fit(repo, "ann", "bob");
    expect(seen(r)).toEqual(["break unknown-field web/pets.js:3"]);
    expect(r.findings[0]).toMatchObject({ by: "bob", other: "ann" });
    expect(seen(fit(project({ "openapi.yaml": API(), ...START }, { "openapi.yaml": API({ path: "/animals" }) }, { "web/pets.js": CALL }), "ann", "bob"))).toEqual(["break wrong-path web/pets.js:2"]);
  });

  it("a $ref to a schema the other branch renamed", () => {
    const more = '  /best:\n    get:\n      responses:\n        "200":\n          description: ok\n          content: { application/json: { schema: { $ref: "#/components/schemas/Pet" } } }\n';
    const r = fit(project({ "openapi.yaml": API({ more: "  /z: {}\n" }) }, { "openapi.yaml": API({ more: "  /z: {}\n", name: "Animal", schema: PET("Animal") }) }, { "openapi.yaml": API({ more: `${more}  /z: {}\n` }) }), "ann", "bob");
    expect(r.findings).toHaveLength(1);
    expect(r.findings[0]).toMatchObject({ kind: "missing-ref", code: more.trim().split("\n").at(-1)!.trim(), by: "bob", why: expect.stringContaining('took "Pet" out of openapi.yaml') });
    expect(r.findings[0]!.why).toContain('which now has "Animal"');
  });

  it("a file it points to that the other branch moved", () => {
    const part = '/a:\n  get:\n    responses:\n      "200": { $ref: "../common/ok.yaml" }\n';
    const r = fit(project({ "api/openapi.yaml": API(), "api/common/ok.yaml": "description: ok\n" }, { "api/common/ok.yaml": null, "api/shared/ok.yaml": "description: ok\n" }, { "api/paths/a.yaml": part }), "ann", "bob");
    expect(seen(r)).toEqual(["break missing-ref api/paths/a.yaml:4"]);
    expect(r.findings[0]!.why).toBe("moved api/common/ok.yaml to api/shared/ok.yaml");
  });

  it("a path that both added", () => {
    const at = (where: "top" | "end") => {
      const add = `  /dogs:\n    get:\n      operationId: dogs${where}\n      responses: { "204": { description: ok } }\n`;
      const mid = Array.from({ length: 6 }, (_, i) => `  /m${i}:\n    get: { responses: { "204": { description: ok } } }\n`).join("");
      return API({ more: where === "top" ? add + mid : mid + add });
    };
    const base = API({ more: Array.from({ length: 6 }, (_, i) => `  /m${i}:\n    get: { responses: { "204": { description: ok } } }\n`).join("") });
    const r = fit(project({ "openapi.yaml": base }, { "openapi.yaml": at("top") }, { "openapi.yaml": at("end") }), "ann", "bob");
    expect(seen(r)).toHaveLength(1);
    expect(r.findings[0]).toMatchObject({ kind: "declared-twice", message: expect.stringMatching(/^has "\/dogs" twice/) });
  });

  it('generated types that are not in git: components["schemas"]["Pet"]', () => {
    const use = 'import type { components } from "./api-types";\ntype Pet = components["schemas"]["Pet"];\nexport const price = (p: Pet) => p.price;\nexport const free = (p: components["schemas"]["Pet"]) => p.status === "free";\n';
    const r = fit(project({ "openapi.yaml": API(), "web/a.ts": "export {};\n" }, { "openapi.yaml": API({ schema: PET("Pet", "cost").replace("free, sold", "open, sold") }) }, { "web/b.ts": use }), "ann", "bob");
    expect(seen(r).filter((x) => x.includes("type-"))).toEqual(["break type-field web/b.ts:3"]);
    expect(r.findings.find((f) => f.kind === "type-field")!.message).toBe(`reads "price" from Pet, which has no such field (openapi.yaml:${API().split("\n").indexOf("    Pet:") + 1}).`);
  });

  it("says when a file does not parse or points to an address", () => {
    const r = fit(project({ "openapi.yaml": API(), "a.txt": "a" }, { "openapi.yaml": API({ more: '  /x: { $ref: "https://example.com/x.yaml" }\n' }) }, { "a.txt": "b" }), "ann", "bob");
    expect(r.notRead.join("\n")).toContain("openapi.yaml: it points to another address, which changehop does not open");
  });
});

describe("a client of the project's own", () => {
  it("a call whose beginning is not known does not fit a route only because that ends with a parameter", () => {
    const more = '  /dogs/{id}:\n    get: { responses: { "204": { description: ok } } }\n';
    const use = 'import API from "@/api";\nexport const all = () => API.get("/pets");\n';
    const r = fit(project({ "openapi.yaml": API({ more }), ...START }, { "openapi.yaml": API({ more, path: "/animals" }) }, { "web/pets.js": use }), "ann", "bob");
    expect(seen(r)).toEqual(["break wrong-path web/pets.js:2"]);
  });

  it("imported from another file, with a constant in the path and a prefix it adds itself", () => {
    const use = 'import API from "@/api";\nconst resource = "pets";\nexport default {\n  all: () => API.get(`${resource}`),\n  add: (pet) => API.post(`/${resource}`, pet),\n  one: (id) => API.get(`/${resource}/${id}`),\n};\n';
    const r = fit(project({ "openapi.yaml": API(), ...START }, { "openapi.yaml": API({ path: "/animals" }) }, { "web/pets.js": use }), "ann", "bob");
    // The third one had no route before either.
    expect(seen(r)).toEqual(["break wrong-path web/pets.js:4", "break wrong-path web/pets.js:5"]);
  });
});
