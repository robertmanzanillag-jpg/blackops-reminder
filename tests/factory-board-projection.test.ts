import test from "node:test";
import assert from "node:assert/strict";
import { createCouncilStore, councilOwnerKey, type CouncilPool } from "../server/agent-council-store";

const fixture = {
  company: { orders: [{ id: "order-A", text: "fixture" }], unrelated: "ignored" },
  officeExecution: { selfHeal: { entries: [], notes: [{ role: "code" }] }, roleWork: { audits: [] }, unrelated: "ignored" },
  unrelated: "ignored",
};

function mockPool() {
  let reads = 0, released = 0;
  const pool: CouncilPool = { async connect() {
    return { release() { released++; }, async query(sql, params) {
      reads++;
      assert.match(sql.replace(/\s+/g," ").trim(), /^SELECT state #> '\{company,orders\}' AS orders, state #> '\{officeExecution,selfHeal\}' AS self_heal, state #> '\{officeExecution,roleWork\}' AS role_work, \(state #> '\{officeExecution,selfHeal\}'\) IS NOT NULL AS has_self_heal FROM agent_council_state WHERE owner_key = \$1$/);
      assert.equal(params?.length, 1);
      if (params?.[0] === councilOwnerKey("unavailable")) throw Error("fixture failure");
      if (params?.[0] === councilOwnerKey("missing")) return { rows: [] };
      if (params?.[0] === councilOwnerKey("partial")) return { rows: [{ orders: null, self_heal: null, role_work: null, has_self_heal: false }] };
      if (params?.[0] === councilOwnerKey("explicit-null")) return { rows: [{ orders: [], self_heal: null, role_work: null, has_self_heal: true }] };
      assert.equal(params?.[0], councilOwnerKey("owner"));
      return { rows: [{ orders: fixture.company.orders, self_heal: fixture.officeExecution.selfHeal, role_work: fixture.officeExecution.roleWork, has_self_heal: true }] };
    } };
  } };
  return { store: createCouncilStore(pool), counts: () => [reads, released] };
}

test("agents panel selects only the three displayed sections for the specified owner", async () => {
  const {store, counts} = mockPool();
  const result = await store.readFactoryBoard("owner");
  assert.deepEqual(result, {company: {orders: fixture.company.orders}, officeExecution: {selfHeal: fixture.officeExecution.selfHeal, roleWork: fixture.officeExecution.roleWork}});
  assert.deepEqual(counts(), [1, 1]);
});

test("an absent or incomplete council never becomes a confirmed empty queue", async () => {
  const {store, counts} = mockPool();
  assert.equal(await store.readFactoryBoard("missing"), undefined);
  const partial = await store.readFactoryBoard("partial");
  assert.equal(partial?.company.orders, null);
  assert.equal(partial?.officeExecution.selfHeal, undefined);
  const present = await store.readFactoryBoard("explicit-null");
  assert.equal(present?.officeExecution.selfHeal, null);
  assert.deepEqual(present?.company.orders, []);
  assert.deepEqual(counts(), [3, 3]);
});

test("connection released on failure and no query for empty owner", async () => {
  const {store, counts} = mockPool();
  await assert.rejects(store.readFactoryBoard("unavailable"), /fixture failure/);
  await assert.rejects(store.readFactoryBoard(" "), /Council owner required/);
  assert.deepEqual(counts(), [1, 1]);
});
