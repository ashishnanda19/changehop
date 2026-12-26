import { describe, expect, it } from "vitest";
import { looksLikeSql, sqlOps } from "../src/core/fit/sql.js";
import { fit, project, seen, type Files } from "./fit-helpers.js";

const say = (sql: string) => sqlOps(sql).map((o) => `${o.line} ${o.do} ${o.table}${o.column ? `.${o.column}` : ""}${o.to ? ` > ${o.to}` : ""}${o.careful ? " ?" : ""}`);
const START: Files = { "README.md": "shop\n" };
const meet = (base: Files, ann: Files, bob: Files) => fit(project({ ...START, ...base }, ann, bob), "ann", "bob");

describe("reading SQL", () => {
  it.each([
    ["CREATE TABLE IF NOT EXISTS public.\"Users\" (id int, name text);", ["1 new users ?"]],
    ["-- a; b\nALTER TABLE users\n  ADD COLUMN age int DEFAULT 0,\n  DROP COLUMN name,\n  RENAME COLUMN a TO b;", ["3 new users.age", "4 gone users.name", "5 gone users.a > b", "5 new users.b"]],
    ["ALTER TABLE `a` RENAME TO `b`; DROP TABLE c, d CASCADE;", ["1 gone a > b", "1 new b", "1 gone c", "1 gone d"]],
    ["ALTER TABLE o ADD CONSTRAINT fk FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;", ["1 use o.user_id", "1 use users"]],
    ["CREATE UNIQUE INDEX i ON users (email, lower(name));", ["1 use users.email"]],
    ["INSERT INTO t (a) VALUES ('x; DROP TABLE u');", ["1 use t", "1 use t.a"]],
    ["CREATE TABLE a (id int);\n-- +goose Down\nDROP TABLE a;", ["1 new a"]],
    ["DO $$ BEGIN DROP TABLE x; END $$;", []],
  ])("%s", (sql, expected) => {
    expect(say(sql)).toEqual(expected);
  });

  it("the columns of a query, only where it is clear whose they are", () => {
    expect(say("SELECT id, count(*) AS n FROM users WHERE age > 3 ORDER BY id")).toEqual(["1 use users", "1 use users.id", "1 use users.age", "1 use users.id"]);
    expect(say("SELECT u.name, o.total, id FROM users u\nJOIN orders AS o ON o.user_id = u.id")).toEqual(["1 use users", "2 use orders", "1 use users.name", "1 use orders.total", "2 use orders.user_id", "2 use users.id"]);
    expect(say("UPDATE users SET name = $1 WHERE id = :id")).toEqual(["1 use users", "1 use users.name", "1 use users.id"]);
    expect(say('SELECT "order" FROM "case"')).toEqual(["1 use case", "1 use case.order"]);
    expect(say("WITH t AS (SELECT a FROM b) SELECT a FROM t")).toEqual(["1 use b"]);
    expect(["Select a file from the list", "update your profile", "with care"].some(looksLikeSql)).toBe(true); // English like this names no table that is gone
  });
});

const alembic = (id: string, after: string | null, body: string) => `"""x"""\nfrom alembic import op\nimport sqlalchemy as sa\n\nrevision = "${id}"\ndown_revision: str | None = ${after === null ? "None" : after.startsWith("(") ? after : `"${after}"`}\n\n\ndef upgrade() -> None:\n    ${body}\n\n\ndef downgrade() -> None:\n    op.drop_table("everything")\n`;
const django = (after: string, body: string) => `from django.db import migrations, models\n\n\nclass Migration(migrations.Migration):\n    dependencies = [${after ? `("shop", "${after}"), ` : ""}("auth", "0001_initial")]\n    operations = [\n        ${body},\n    ]\n`;

describe("changehop fit: database migrations", () => {
  const V = "db/alembic/versions";

  it("Alembic: two migrations after the same one, and not when one branch joins them", () => {
    const base = { [`${V}/a.py`]: alembic("a", null, "pass") };
    const one = { [`${V}/b.py`]: alembic("b", "a", 'op.add_column("users", sa.Column("age", sa.Integer()))') };
    const two = { [`${V}/c.py`]: alembic("c", "a", "pass") };
    const r = meet(base, one, two);
    expect(seen(r)).toEqual([`break two-ends ${V}/c.py:1`]);
    expect(r.findings[0]!.message).toContain("Alembic does not run with two ends");
    expect(seen(meet(base, one, { ...one, ...two, [`${V}/d.py`]: alembic("d", '("b", "c")', "pass") }))).toEqual([]);
    // Two ends before: a project may want them.
    expect(seen(meet({ ...base, ...one, ...two }, { [`${V}/e.py`]: alembic("e", "b", "pass") }, { [`${V}/f.py`]: alembic("f", "c", "pass") }))).toEqual([]);
  });

  it("Django: two last migrations of one app, but not of two apps", () => {
    const base = { "shop/migrations/0001_initial.py": django("", 'migrations.CreateModel(name="Order", fields=[])') };
    const r = meet(base, { "shop/migrations/0002_a.py": django("0001_initial", 'migrations.AddField(model_name="order", name="x", field=models.IntegerField())') }, { "shop/migrations/0002_b.py": django("0001_initial", "migrations.RunPython(go)") });
    expect(seen(r).filter((x) => x.startsWith("break"))).toEqual(["break two-ends shop/migrations/0002_b.py:1"]);
    expect(r.notRead.join("\n")).toContain("What some migrations do (shop/migrations/0002_b.py: code that runs (RunPython)).");
    expect(seen(meet(base, { "shop/migrations/0002_a.py": django("0001_initial", "") }, { "other/migrations/0001_a.py": django("", "") }))).toEqual([]);
  });

  it("the same column added by both", () => {
    const add = 'migrations.AddField(\n            model_name="order", name="note", field=models.TextField())';
    const base = { "shop/migrations/0001_initial.py": django("", 'migrations.CreateModel(name="Order", fields=[])') };
    const r = meet(base, { "shop/migrations/0002_a.py": django("0001_initial", add) }, { "shop/migrations/0002_b.py": django("0001_initial", add) });
    expect(seen(r)).toContain("break made-twice shop/migrations/0002_b.py:7");
    expect(r.findings.find((f) => f.kind === "made-twice")!.message).toBe("adds the column shop.order.note, which 0002_a.py adds, too (line 7). The second one fails.");
    expect(seen(meet({}, { "migrations/2_a.sql": "CREATE TABLE a (id int);" }, { "migrations/3_a.sql": "CREATE TABLE IF NOT EXISTS a (id int);" }))).toEqual([]);
  });

  it("a column the other branch dropped or renamed: in a later migration, and in the code's SQL", () => {
    const base = { "migrations/1_users.sql": "CREATE TABLE users (id int, name text);", "app.py": "x = 1\n" };
    const r = meet(base, { "migrations/2_rename.sql": "ALTER TABLE users\n  RENAME COLUMN name TO full_name;" }, {
      "migrations/3_index.sql": "CREATE INDEX i ON users (name);",
      "app.py": 'x = 1\n\n\ndef names(db):\n    return db.execute("""\n        SELECT id, name\n        FROM users\n    """)\n',
      "server.ts": "export const q = (db) => db.query(`SELECT u.id FROM users u WHERE u.name = $1`);\n",
    });
    expect(seen(r)).toEqual(["break gone-from-database app.py:6", "break gone-from-database migrations/3_index.sql:1"]);
    const code = r.findings.find((f) => f.file === "app.py")!;
    expect(code).toMatchObject({ by: "bob", other: "ann", message: "its SQL uses the column users.name, which a migration renames.", why: "renamed it to full_name (migrations/2_rename.sql:2)", also: ["server.ts:1"] });
    expect(r.findings.find((f) => f.file !== "app.py")!.message).toContain("It runs after that and fails.");
  });

  it("a migration that would run before the other one is only something to look at", () => {
    const base = { "migrations/1_users.sql": "CREATE TABLE users (id int, name text);" };
    expect(seen(meet(base, { "migrations/3_drop.sql": "DROP TABLE users;" }, { "migrations/2_index.sql": "CREATE INDEX i ON users (name);" }))).toEqual(["look gone-from-database migrations/2_index.sql:1"]);
  });

  it("says nothing when the code used it before, or adds it again", () => {
    const base = { "migrations/1.sql": "CREATE TABLE users (id int, name text);", "a.py": 'q = "SELECT name FROM users"\n' };
    const drop = { "migrations/2_drop.sql": "ALTER TABLE users DROP COLUMN name;" };
    expect(seen(meet(base, drop, { "a.py": 'q = "SELECT name FROM users"\ny = 2\n' }))).toEqual([]);
    expect(seen(meet(base, drop, { "b.py": 'q = "SELECT id FROM users"\nw = "SELECT name FROM shops"\n' }))).toEqual([]);
  });

  it.each([
    ["Knex", 'exports.up = (knex) => knex.schema.alterTable("users", (t) => {\n  t.dropColumn("name");\n  t.string("nick").notNullable();\n});\nexports.down = (knex) => knex.schema.dropTable("orders");\n'],
    ["Kysely", 'export async function up(db) {\n  await db.schema.alterTable("users").dropColumn("name").execute();\n}\nexport async function down(db) { await db.schema.dropTable("orders").execute(); }\n'],
    ["Sequelize", 'module.exports = {\n  up: async (queryInterface, S) => {\n    await queryInterface.removeColumn("users", "name");\n  },\n  down: async (queryInterface) => queryInterface.dropTable("orders"),\n};\n'],
    ["TypeORM", 'export class A1 {\n  async up(queryRunner) {\n    await queryRunner.query(`ALTER TABLE "users" DROP COLUMN "name"`);\n  }\n  async down(queryRunner) { await queryRunner.query(`DROP TABLE "orders"`); }\n}\n'],
  ])("%s: what the way up drops", (_, text) => {
    const use = 'export const a = (db) => db.query("SELECT name FROM users");\nexport const b = (db) => db.query("SELECT id FROM orders");\n';
    const r = meet({ "a.js": "export {};\n" }, { "src/migrations/2_x.js": text }, { "b.js": use });
    expect(seen(r)).toEqual(["break gone-from-database b.js:1"]);
  });

  it("Rails", () => {
    const text = "class A < ActiveRecord::Migration[7.1]\n  def up\n    rename_column :users, :name, :full_name\n  end\n\n  def down\n    drop_table :orders\n  end\nend\n";
    expect(seen(meet({}, { "db/migrate/20260101_a.rb": text }, { "app/a.rb": 'Q = "SELECT name FROM users"\nR = "SELECT id FROM orders"\n' }))).toEqual(["break gone-from-database app/a.rb:1"]);
  });

  it("Prisma: a field and a model the other branch's schema no longer has", () => {
    const schema = (field: string, model = "Order") => `generator client { provider = "prisma-client-js" }\nmodel User {\n  id Int @id\n  ${field} String\n  org Int\n  @@unique([org, id])\n}\nmodel ${model} {\n  id Int @id\n}\n`;
    const use = 'import { prisma } from "./db";\nexport const a = () => prisma.user.findMany({\n  where: { org_id: { org: 1, id: 2 }, AND: [] },\n  select: { id: true, name: true },\n});\nexport const b = () => prisma.order.count();\n';
    const r = meet({ "prisma/schema.prisma": schema("name"), "a.ts": "export {};\n" }, { "prisma/schema.prisma": schema("fullName", "Purchase") }, { "b.ts": use });
    expect(seen(r)).toEqual(["break gone-from-database b.ts:4", "break gone-from-database b.ts:6"]);
    expect(r.findings[0]).toMatchObject({ message: 'asks for "name" of User, which prisma/schema.prisma does not have.', why: 'took "name" out of prisma/schema.prisma (it was at line 4)' });
  });

  it("two files of Flyway with one version, which it refuses", () => {
    expect(seen(meet({}, { "db/migration/V7__a.sql": "CREATE TABLE a (id int);" }, { "db/migration/V7__b.sql": "CREATE TABLE b (id int);" }))).toEqual(["break same-number db/migration/V7__b.sql:1"]);
    expect(seen(meet({}, { "db/migration/V7.1__a.sql": "CREATE TABLE a (id int);", "db/migrate/2026-03-09_a.sql": "SELECT 1" }, { "db/migration/V7.2__b.sql": "CREATE TABLE b (id int);", "db/migrate/2026-04-09_b.sql": "SELECT 1" }))).toEqual([]);
  });
});
