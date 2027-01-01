import assert from 'node:assert/strict';
import test from 'node:test';
import {readFile} from 'node:fs/promises';
import {makerMayTouch,touchesProtectedArea} from '../script/kong-repair-areas.mjs';
// Every file here is invented: a word of the rule inside a name that exists nowhere.
const inside = ['login','LogIn','SignUp','signIn','register','verify','verificacion','session','inicioSesion','cerrarSesion','refund','reembolso','devolucion','wallet','billetera','price','precio','purchase','compra','payout','checkout','tarjeta','creditCard','pagos','invoice','contraseña','finance','earnings','revenue','discount','descuento','deposit','deposito','redemption','reward','recovery','recuperar','accessCode','codigoAcceso','contract','contrato','promoCode','promocode','codigoPromo','loyalty','fidelidad','lealtad','points','puntos','prize','premio','raffle','sorteo','giveaway','userMerge'];
const whole = ['order','orders','pedido','pedidos','card','cards','pay','otp','cash','fee','promo','promos','promotion','promocion','ledger','quote','benefits','referral','gift'];
const upper = word => word[0].toUpperCase() + word.slice(1), dashed = word => word.replace(/([a-z])([A-Z])/g, '$1-$2').toLowerCase();
test('signing in, money and prizes are refused in English and Spanish, as a file or as a folder', () => {
  const names = [...inside.flatMap(word => [`quux${upper(word)}Zork`, `quux-${dashed(word)}-zork`, `quux${word.toLowerCase()}zork`]), ...whole.flatMap(word => [`quux${upper(word)}Zork`, `quux-${word}-zork`])];
  assert.deepEqual(names.filter(name => !touchesProtectedArea(`client/quux/${name}.tsx`)), []);
  assert.deepEqual(names.filter(name => !touchesProtectedArea(`client/${name}/zork.ts`)), []);
});
test('ordinary names are still accepted, also when a short word is inside another', () => {
  for (const name of ['quuxMapZork','borderQuux','recorderQuux','discardQuux','displayQuux','signalQuux','designQuux','opinionsQuux','coffeeQuux','clockQuux','breakpointsQuux','endpointsQuux','quux-waypoints','pointerQuux','appointmentQuux','promoterQuux','giftedQuux'])
    assert.equal(touchesProtectedArea(`client/quux/${name}.tsx`), false, name);
  assert.equal(touchesProtectedArea('client/quux/endpointsLoyalty.tsx'), true); assert.equal(touchesProtectedArea('client/quux/endpointsOfPoints.tsx'), true);
});
test('the one maker asks this rule, whoever runs it', async () => {
  const maker = await readFile(new URL('../script/kong-cloud-maker.mjs', import.meta.url), 'utf8');
  assert.match(maker, /const sourcePath = path => allowedChange\(path\) && makerMayTouch\(path\);/);
  for (const path of ['server/quuxPayZork.ts','client/login/zork.tsx','server/quux-points.ts','shared/promoCodeQuux.ts','server/routes.ts','dist/quux.js','server/../quux.ts','server/quux.sql']) assert.equal(makerMayTouch(path), false, path);
  assert.equal(makerMayTouch('server/quuxMapZork.ts'), true);
});
