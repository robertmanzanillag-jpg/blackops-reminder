import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

// `drizzle-kit push` proposes DROP TABLE for any table it finds that is neither
// declared in shared/schema.ts nor excluded by tablesFilter in drizzle.config.ts.
test("every table created at runtime is declared in the schema or excluded from db:push", () => {
  const sources = ["server", "script"].flatMap(root => (readdirSync(root, { recursive: true }) as string[])
    .filter(file => /\.(?:[cm]?[jt]s|sql)$/.test(file)).map(file => path.join(root, file)));
  const created = new Set(sources.flatMap(file => [...readFileSync(file, "utf8")
    .matchAll(/CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:public\.)?"?([a-z][a-z0-9_]*)"?\s*\(/gi)].map(match => match[1].toLowerCase())));
  const declared = new Set((readdirSync("shared", { recursive: true }) as string[]).filter(file => file.endsWith(".ts"))
    .flatMap(file => [...readFileSync(path.join("shared", file), "utf8").matchAll(/pgTable\(\s*"([a-z0-9_]+)"/g)].map(match => match[1])));
  const filters = [...readFileSync("drizzle.config.ts", "utf8").matchAll(/"!([a-z0-9_*]+)"/g)].map(match => match[1]);
  const excluded = (table: string) => filters.some(filter => filter.endsWith("*") ? table.startsWith(filter.slice(0, -1)) : filter === table);
  assert.ok(created.has("blackops_ai_provider_ledger") && created.has("software_factory_jobs"));
  assert.deepEqual([...created].filter(table => !declared.has(table) && !excluded(table)), []);
});
