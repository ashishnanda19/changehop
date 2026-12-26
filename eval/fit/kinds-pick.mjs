/** For each kind: what two branches do in a real project that does not fit. */
export const kinds = {
  /** One branch renames a field of an exported type where it is declared, the other adds a function that reads it, with an import line the project really has. */
  *types({ grep, show, shuffled, pick, dirname, join }) {
    for (const l of shuffled(grep("-n", "-E", "^export (interface|type) [A-Z][A-Za-z0-9]+ (extends [A-Za-z0-9, ]+ )?(= )?\\{$", "HEAD", "--", "*.ts", "*.tsx"))) {
      yield null;
      const [, file, n, name] = l.match(/^([^:]+):(\d+):export (?:interface|type) (\w+)/);
      if (/\.d\.ts$|(^|\/)(dist|build|generated|vendor)\//.test(file)) continue;
      const lines = show(file).split("\n");
      const own = [];
      for (let i = Number(n); i < lines.length && !/^\}|\($/.test(lines[i]); i++) if (/^(\t| {2,4})\w+\??: /.test(lines[i])) own.push(i);
      // Only fields that stand right under the name, not in an object inside it.
      const least = Math.min(...own.map((i) => lines[i].search(/\S/)));
      own.splice(0, own.length, ...own.filter((i) => lines[i].search(/\S/) === least && !lines.slice(Number(n), i).some((x) => /^\s*\($/.test(x))));
      if (!own.length) continue;
      const users = grep("-n", "-E", `^import .*[{, ]${name}[ ,}].* from ['\"]`, "HEAD", "--", "*.ts", "*.tsx").map((u) => u.match(/^([^:]+):\d+:(.*)$/)).filter((u) => u && u[1] !== file && !/ as /.test(u[2]));
      // Two types with this name: which one is meant cannot be told from the text.
      if (!users.length || grep("-l", "-w", "-E", `(interface|type|class|enum) ${name}`, "HEAD", "--", "*.ts", "*.tsx").length > 1) continue;
      const i = pick(own);
      const field = lines[i].trim().match(/^\w+/)[0];
      const [, user, line] = pick(users);
      lines[i] = lines[i].replace(field, `${field}Renamed`);
      const at = join(dirname(user), "planted_new.ts");
      yield { a: { [file]: lines.join("\n") }, b: { [at]: `${line}\n\nexport const planted = (x: ${name}) => x.${field};\n` }, at: [at], kinds: ["type-field"], what: `${file}: ${name}.${field}, used in ${user}: ${line}` };
    }
  },

  /** One branch renames a named schema everywhere in the file, the other adds a path that points to it. Or one renames a path, the other newly calls it the way the project calls it now. */
  *openapi({ show, shuffled, files, dirname, join, grep }) {
    const all = files();
    for (const file of all.filter((f) => /(openapi|swagger)[^/]*\.(ya?ml|json)$/i.test(f) && !/openapitools|\.github/.test(f))) {
      const text = show(file);
      const json = file.endsWith(".json");
      const names = [...new Set([...text.matchAll(/#\/components\/schemas\/([\w.-]+)/g)].map((m) => m[1]))];
      const picks = shuffled(names).slice(0, 15).map((name) => {
        const word = new RegExp(`(?<![\\w-])${name}(?![\\w-])`, "g");
        const ref = `#/components/schemas/${name}`;
        const start = text.search(json ? /"paths": \{\n/ : /^paths:\n/m);
        const at = text.indexOf("\n", start) + 1;
        const add = json ? `    "/planted": { "get": { "operationId": "planted", "responses": { "200": { "description": "", "content": { "application/json": { "schema": { "$ref": "${ref}" } } } } } } },\n` : `  /planted:\n    get:\n      operationId: planted\n      responses:\n        '200':\n          description: ok\n          content:\n            application/json:\n              schema:\n                $ref: '${ref}'\n`;
        return start < 0 ? null : { a: { [file]: text.replace(word, `${name}Renamed`) }, b: { [file]: text.slice(0, at) + add + text.slice(at) }, at: [file], kinds: ["missing-ref"], what: `${file}: ${name}` };
      });
      const calls = shuffled(grep("-n", "-E", "^import [A-Za-z]+ from ['\"]@?[./\\w]*api['\"];?$", "HEAD", "--", "*.js", "*.ts")).slice(0, 60).map((l) => {
        const [, user, line] = l.match(/^([^:]+):\d+:(.*)$/);
        const resource = show(user).match(/^const resource = ["']\/?([\w/-]+)["']/m)?.[1];
        const path = resource && new RegExp(`(/${resource})(?=[/:"'])`, "g");
        if (!resource || !new RegExp(`^ {2,4}["']?(/\\{\\w+\\})?/${resource}["']?:`, "m").test(text)) return null;
        const at = join(dirname(user), "planted_new.js");
        const client = line.match(/^import (\w+)/)[1];
        return { a: { [file]: text.replace(path, "$1-renamed") }, b: { [at]: `${line}\n\nconst resource = "${resource}"\n\nexport const planted = (options) => ${client}.get(\`/\${resource}\`, { params: { ...options } })\n` }, at: [at], kinds: ["wrong-path"], what: `${file}: /${resource}, called in ${user}` };
      });
      yield* [...picks, ...calls];
    }
  },

  /** Two new migrations after the same one; a column that one drops and the other indexes or asks for in SQL; the same column added by both. In the form the project's own migrations have. */
  *migrations({ show, shuffled, files, dirname, join }) {
    const all = files().filter((f) => /(^|\/)(migrations?|versions)\/[^/]+\.(py|[jt]s)$/.test(f) && !/__init__|\/index\./.test(f));
    const folders = Map.groupBy(all, dirname);
    const every = [];
    for (const [folder, list] of folders) {
      if (list.length < 3) continue;
      const texts = new Map(list.map((f) => [f, show(f)]));
      const some = [...texts.values()].join("\n");
      const sql = join(dirname(dirname(folder)), `planted_new.${list[0].endsWith(".py") ? "py" : "ts"}`);
      const asks = (table, column) => (sql.endsWith(".py") ? `def planted(db):\n    return db.execute("""\n        SELECT id, ${column}\n        FROM "${table}"\n    """)\n` : `export const planted = (db: any) => db.query(\`SELECT "id", "${column}" FROM "${table}"\`);\n`);
      const add = (what, mine, theirs, kinds, at) => every.push({ a: mine, b: theirs, at: [at], kinds, what: `${folder}: ${what}` });
      if (/^down_revision/m.test(some)) {
        const ids = new Map([...texts].map(([f, t]) => [t.match(/^revision(?:: str)? = ["'](\w+)["']/m)?.[1], f]));
        const last = [...ids.keys()].filter((id) => id && some.match(new RegExp(`["']${id}["']`, "g")).length === 1);
        if (last.length !== 1) continue;
        const make = (id, after, body) => ({ [`${folder}/${id}_planted.py`]: `"""planted"""\n\nfrom alembic import op\nimport sqlalchemy as sa\n\nrevision = "${id}"\ndown_revision = "${after}"\n\n\ndef upgrade():\n    ${body}\n\n\ndef downgrade():\n    pass\n` });
        add("two ends", make("aaaa11112222", last[0], "pass"), make("bbbb11112222", last[0], "pass"), ["two-ends"], `${folder}/bbbb11112222_planted.py`);
        for (const [, table, column] of shuffled([...some.matchAll(/op\.add_column\(\s*["'](\w+)["'],\s*sa\.Column\(\s*["'](\w+)["']/g)]).slice(0, 12)) {
          const drop = make("aaaa11112222", last[0], `op.drop_column("${table}", "${column}")`);
          add(`${table}.${column} in SQL`, drop, { [sql]: asks(table, column) }, ["gone-from-database"], sql);
          add(`${table}.${column} in an index`, drop, make("bbbb11112222", last[0], `op.create_index("ix_planted", "${table}", ["${column}"])`), ["gone-from-database"], `${folder}/bbbb11112222_planted.py`);
        }
      } else if (/migrations\.Migration/.test(some)) {
        const app = dirname(folder).split("/").at(-1);
        const last = list.map((f) => f.split("/").at(-1).slice(0, -3)).filter((id) => !new RegExp(`["']${app}["'],\\s*["']${id}["']`).test(some));
        if (last.length !== 1) continue;
        const make = (id, body) => ({ [`${folder}/${id}.py`]: `from django.db import migrations, models\n\n\nclass Migration(migrations.Migration):\n    dependencies = [\n        ("${app}", "${last[0]}"),\n    ]\n\n    operations = [\n        ${body}\n    ]\n` });
        const [, model, name] = shuffled([...some.matchAll(/migrations\.AddField\(\s*model_name="(\w+)",\s*name="(\w+)"/g)])[0] ?? [];
        add("two ends", make("9001_a", ""), make("9001_b", ""), ["two-ends"], `${folder}/9001_b.py`);
        if (model) add(`${model}.${name} altered`, make("9001_a", `migrations.RemoveField(model_name="${model}", name="${name}"),`), make("9001_b", `migrations.AlterField(model_name="${model}", name="${name}", field=models.TextField()),`), ["gone-from-database"], `${folder}/9001_b.py`);
      } else if (/ALTER TABLE/.test(some)) {
        for (const [, table, column] of shuffled([...some.matchAll(/ALTER TABLE "(\w+)" ADD "(\w+)"/g)]).slice(0, 15)) {
          const make = (id, body) => ({ [`${folder}/${id}-Planted.ts`]: `import { Kysely, sql } from 'kysely';\n\nexport async function up(db: Kysely<any>): Promise<void> {\n  await sql\`${body}\`.execute(db);\n}\n\nexport async function down(db: Kysely<any>): Promise<void> {}\n` });
          const drop = make("1900000000000", `ALTER TABLE "${table}" RENAME COLUMN "${column}" TO "planted";`);
          add(`${table}.${column} in SQL`, drop, { [sql]: asks(table, column) }, ["gone-from-database"], sql);
          add(`${table}.${column} in an index`, drop, make("1900000000001", `CREATE INDEX "planted_idx" ON "${table}" ("${column}");`), ["gone-from-database"], `${folder}/1900000000001-Planted.ts`);
          add(`${table}.planted twice`, make("1900000000000", `ALTER TABLE "${table}" ADD "planted" integer;`), make("1900000000001", `ALTER TABLE "${table}" ADD "planted" text;`), ["made-twice"], `${folder}/1900000000001-Planted.ts`);
        }
      }
    }
    yield* shuffled(every);
  },

  /** One branch renames the path of a route, or a field of the class it answers with or takes; the other newly calls it with the project's own base address, or newly reads the field in Python. */
  *fastapi({ show, shuffled, files, dirname, join, grep }) {
    const every = [];
    const py = files().filter((f) => f.endsWith(".py") && !/(^|\/)tests?\//.test(f));
    const texts = new Map(py.map((f) => [f, show(f)]));
    // Fields: a class with simple lines, that another file imports by its full name.
    for (const [file, text] of texts) {
      if (!/BaseModel|DispatchBase|MealieModel/.test(text)) continue;
      for (const [, name, body] of text.matchAll(/^class (\w+)\((?:\w*(?:BaseModel|DispatchBase|MealieModel))\):\n((?: {4}.*\n|\n(?= {4}))+)/gm)) {
        const fields = [...body.matchAll(/^ {4}([a-z]\w{3,}): /gm)].map((m) => m[1]);
        if (!fields.length || [...texts.values()].filter((t) => new RegExp(`^class ${name}\\b`, "m").test(t)).length > 1) continue;
        // A class that comes from this one may have the field itself.
        if ([...texts.values()].some((t) => new RegExp(`^class \\w+\\([^)]*\\b${name}\\b`, "m").test(t))) continue;
        const user = shuffled([...texts]).find(([f, t]) => f !== file && new RegExp(`^from [\\w.]+ import [^\\n(]*\\b${name}\\b`, "m").test(t));
        if (!user) continue;
        const field = shuffled(fields)[0];
        const line = user[1].match(new RegExp(`^from [\\w.]+ import [^\\n(]*\\b${name}\\b[^\\n]*`, "m"))[0];
        const at = join(dirname(user[0]), "planted_new.py");
        every.push({ a: { [file]: text.replace(body, body.replace(new RegExp(`^( {4})${field}: `, "m"), `$1${field}_renamed: `)) }, b: { [at]: `${line}\n\n\ndef planted(item: ${name}):\n    return item.${field}\n` }, at: [at], kinds: ["py-field"], what: `${file}: ${name}.${field}, used by ${user[0]}: ${line}` });
      }
    }
    // Paths: a call the frontend makes today, written once more in a new file next to it.
    for (const l of shuffled(grep("-n", "-E", "fetch\\(`\\$\\{[A-Z_]+\\}/[a-z_/-]+`", "HEAD", "--", "*.ts", "*.js"))) {
      const [, user, base, path] = l.match(/^([^:]+):\d+:.*fetch\(`\$\{([A-Z_]+)\}\/([a-z_/-]+?)\/?`/) ?? [];
      if (!path || !path.includes("/")) continue;
      const [first, ...rest] = path.split("/");
      const text = [...texts].filter(([f, t]) => f.endsWith(`/${first}.py`) && t.includes(`('/${rest.join("/")}'`));
      if (text.length !== 1) continue;
      const imported = show(user).match(new RegExp(`^import .*\\b${base}\\b.*$`, "m"))?.[0];
      const method = text[0][1].match(new RegExp(`@router\\.(\\w+)\\('/${rest.join("/")}'`))?.[1]?.toUpperCase();
      if (!imported || !method || [...text[0][1].matchAll(new RegExp(`\\('/${rest.join("/")}'`, "g"))].length > 1) continue;
      const at = join(dirname(user), "planted_new.ts");
      every.push({ a: { [text[0][0]]: text[0][1].replace(`('/${rest.join("/")}'`, `('/${rest.join("/")}-renamed'`) }, b: { [at]: `${imported}\n\nexport const planted = async () => (await fetch(\`\${${base}}/${path}\`, { method: "${method}" })).json();\n` }, at: [at], kinds: ["wrong-path", "wrong-method"], what: `${text[0][0]}: ${method} /${path}` });
    }
    yield* shuffled(every);
  },
};
