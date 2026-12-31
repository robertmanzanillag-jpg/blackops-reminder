import assert from 'node:assert/strict';
import test from 'node:test';
import {readFile} from 'node:fs/promises';
import {touchesProtectedArea} from '../script/kong-repair-areas.mjs';
const refused = ['LoginScreen','loginForm','LogIn','sign-up','SignUpScreen','signIn','RegisterScreen','VerifyEmail','emailVerification','verificacionTelefono','sessionTimer','inicio-sesion','cerrarSesion','refundIntegrity','bookingRefunds','reembolsos','devoluciones','WalletScreen','miBilletera','orderList','OrderScreen','myOrders','pedidoNuevo','listaPedidos','priceTag','ticketPrices','preciosMesa','PurchaseHistory','misCompras','payoutTable','checkoutSteps','CardForm','savedCards','tarjetaGuardada','creditcard','PayButton','botonPagar','pagosPendientes','invoiceList','contraseña','otpInput'];
test('signing in and money are refused in English and Spanish, as a file or as a folder', () => {
  assert.deepEqual(refused.filter(name => !touchesProtectedArea(`client/screens/${name}.tsx`)), []);
  assert.deepEqual(refused.filter(name => !touchesProtectedArea(`client/${name}/helper.ts`)), []);
  assert.equal(touchesProtectedArea('client/screens/loginscreen.tsx'), true);
});
test('ordinary screens are still accepted, also when a short word is inside another', () => {
  for (const name of ['MapView','EventList','VenuePhoto','borderStyles','recorder','discardChanges','displayName','signal','designGrid','opinions','coffeeList','Clock'])
    assert.equal(touchesProtectedArea(`client/screens/${name}.tsx`), false, name);
});
test('the one maker asks this rule, whoever runs it', async () => {
  const maker = await readFile(new URL('../script/kong-cloud-maker.mjs', import.meta.url), 'utf8');
  assert.match(maker, /const sourcePath = path => [^\n]*!touchesProtectedArea\(path\)/);
});
