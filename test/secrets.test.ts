import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { findSecret, readEnvValues } from "../src/core/secrets.js";
import { tempDir, writeFile } from "./helpers.js";

const check = (value: string, env: string[] = []) => findSecret([{ field: "reason", value }], env);

describe("secret scanner", () => {
  it.each([
    ["AWS key", "uses AKIAIOSFODNN7EXAMPLE for S3"],
    ["GitHub token", "token ghp_" + "a".repeat(20) + "B1c2D3e4F5g6H7i8J9k0"],
    ["Stripe key", "sk_live_" + "4eC39HqLyjWDarjtT1zdp7dc"],
    ["Anthropic key", "sk-ant-api03-" + "abcDEF123456ghiJKL789012"],
    ["private key", "-----BEGIN RSA PRIVATE KEY-----"],
    ["JWT", "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U"],
    ["password in URL", "connects to postgres://admin:hunter22@db.internal/app"],
    ["password assignment", 'config has password = "s3cretPass!"'],
    ["api key assignment", "apiKey: 9f8e7d6c5b4a3210"],
    ["random token", "header X-Token Zq8Lr2Vt6Np4Kw9Ys3Hd7Fm1Bx5Cj0Ga"],
  ])("refuses %s", (_name, value) => {
    expect(check(value)).not.toBeNull();
  });

  it.each([
    ["type shapes", "{ id: number; password: string; apiKey?: string; token: string | null }"],
    ["placeholders", "apiKey: <your key>, secret: process.env.SECRET, password: ***"],
    ["git hashes", "fixed in 9fceb02d0ae598e95dc970b74767f19372d61af8"],
    ["paths", "/api/users/:userId/orders/:orderId/items/:itemId/shipments"],
    ["long identifiers", "getUserOrdersByCustomerIdAndStatusWithPagination"],
    ["plain prose", "GET /api/users/:id now returns fullName instead of name."],
  ])("allows %s", (_name, value) => {
    expect(check(value)).toBeNull();
  });

  it("names the field and the kind, never the secret itself", () => {
    const finding = findSecret([{ field: "endpoints[0].response_shape", value: "AKIAIOSFODNN7EXAMPLE" }]);
    expect(finding).toEqual({ field: "endpoints[0].response_shape", kind: "an AWS access key" });
  });

  it("refuses values copied from .env files, but not from .env.example", () => {
    const dir = tempDir();
    writeFile(join(dir, ".env"), 'DB_PASSWORD="pa55word!x"\nNODE_ENV=development\nPORT=3000\n# comment\nexport TOKEN=abc12345 # inline\n');
    writeFile(join(dir, ".env.local"), "SESSION=local-secret-value-1\n");
    writeFile(join(dir, ".env.example"), "DB_PASSWORD=example-password-1\n");
    const values = readEnvValues([dir]);
    expect(values.sort()).toEqual(["abc12345", "local-secret-value-1", "pa55word!x"]);
    expect(check("the db uses pa55word!x", values)?.kind).toBe("a value from a .env file");
    expect(check("runs in development on port 3000", values)).toBeNull();
    expect(check("example-password-1", values)).toBeNull();
  });
});
