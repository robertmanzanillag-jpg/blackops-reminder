// The parts of the screen that wait real seconds, in their own file: the release gate gives each file four minutes.
import assert from "node:assert/strict";
import test from "node:test";
import { fakeScouts } from "./fixtures/scouts-kong-server.mjs";
import { site, toast, back, SEND, QUEUE, mailed, becomes, lead, rest, sent } from "./helpers/scouts-site.mjs";

test("the seconds to undo, and leaving the page right after the tap", { timeout: 220_000 }, async t => {
  const { holder, open, url } = await site(t), renew = options => holder.fake = fakeScouts(options); void url;

  await t.test("undo takes it out of the queue, even before the server answered; after ten seconds it is no longer offered", async () => {
    const fake = renew(), { page, context } = await open(390); await lead(page).waitFor(); fake.delay = 600; await page.getByLabel(/^Tu respuesta/).fill("KONG es mi app. Otra."); await page.getByRole("button", QUEUE).click(); await page.waitForFunction(() => /Despedida de soltero/.test(document.activeElement.textContent)); await toast(page).getByRole("button", { name: /^Deshacer/ }).click(); await page.getByRole("heading", { name: /8 amigas/ }).waitFor(); fake.delay = 0;
    await becomes(() => fake.leads[0].state, "encontrado"); assert.equal(await page.getByLabel(/^Tu respuesta/).inputValue(), "KONG es mi app. Otra."); await rest(page); await page.getByRole("button", QUEUE).click(); await page.waitForTimeout(8500); assert.equal(await toast(page).count(), 1); await page.waitForTimeout(2200); assert.equal(await toast(page).count(), 0); await becomes(() => fake.leads[0].state, "aprobado"); await context.close();
  });
  await t.test("a real send can be undone for ten seconds; a double tap is one; it is called sent only when it was", async () => {
    const fake = renew(); mailed(fake); const { page, context } = await open(390); await lead(page).waitFor(); assert.match(await lead(page).innerText(), /Calle Inventada 1/); await page.getByRole("button", SEND).dblclick(); await page.getByRole("heading", { name: /Despedida de soltero/ }).waitFor({ timeout: 300 }); await page.waitForTimeout(1500); assert.deepEqual(fake.accepted, ["lead-0"]); assert.match(await toast(page).innerText(), /Sale en unos segundos/);
    await toast(page).getByRole("button", { name: /^Deshacer/ }).click(); await page.getByRole("heading", { name: /8 amigas/ }).waitFor(); await page.waitForTimeout(10_000); assert.deepEqual(fake.out, [], "undone = never sent");
    await page.getByRole("button", SEND).click(); await rest(page); await page.getByRole("button", SEND).click(); await page.waitForTimeout(500); assert.equal(await toast(page).count(), 2); assert.equal(await page.getByText("Enviado", { exact: true }).count(), 0); await page.getByRole("button", { name: /^Enviados 2/ }).waitFor({ timeout: 15_000 }); assert.deepEqual(fake.out, ["lead-0", "lead-1"]); await context.close();
  });
  await t.test("closing, leaving or reloading right after the tap loses nothing, and it goes out once", async () => {
    for (const how of ["close", "reload", "leave"]) {
      const fake = renew(); mailed(fake); const { page, context } = await open(390); await lead(page).waitFor(); await page.getByRole("button", SEND).click(); if (how === "close") await page.close({ runBeforeUnload: true }); else if (how === "reload") await page.reload(); else await page.getByRole("link", { name: "Oficina" }).click();
      if (how === "reload") { await page.getByRole("heading", { name: /Despedida de soltero/ }).waitFor(); await rest(page); assert.equal(await back(page).count(), 0); } await new Promise(done => setTimeout(done, 11_000)); assert.deepEqual([fake.accepted, fake.out, fake.leads[0].state], [["lead-0"], ["lead-0"], "enviado"], how); await context.close();
    }
  });
});
