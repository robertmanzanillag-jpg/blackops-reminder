// What the automatic maker may never touch, by the name of the file or of any of its folders: signing in, identity and money, in
// English and Spanish. One rule for every place that runs the maker. When in doubt it says no: a person can still repair it.
const ANYWHERE = [
  // Signing in and identity.
  'login','logon','logout','signin','signup','signout','register','registration','registro','iniciarsesion','iniciosesion','cerrarsesion','session','sesion','auth','oauth','identity','identidad','verif','password','passcode','contrasena','clave','credential','credencial','biometric','account','cuenta',
  // Money.
  'refund','reembols','devoluci','wallet','billetera','monedero','price','pricing','precio','tarifa','purchase','compra','payout','payment','pago','pagar','cobro','cobrar','charge','checkout','billing','factura','invoice','stripe','cashback','subscription','suscripci','balance','saldo','currency','coupon','cupon','creditcard','debitcard','tarjeta','settlement','liquidaci','commission','comision',
  'finance','financ','finanz','earning','ganancia','revenue','ingreso','discount','descuento','deposit','redemption','redeem','canje','reward','recompensa','promocode','codigopromo','loyalty','lealtad','fidelidad','fidelizacion','puntos','contract','contrato',
  // Getting back into an account, and codes that open something.
  'recovery','recuper','accesscode','codigoacceso','codigodeacceso',
];
/** Short words that are also part of innocent ones ("border", "discard", "display"): only whole. */
const WHOLE = new Set(['card','cards','order','orders','orden','ordenes','pedido','pedidos','pay','paid','paying','paywall','buy','buying','sale','sales','venta','ventas','cart','carrito','fee','fees','money','dinero','cash','tax','taxes','otp','sms','mfa','kyc','pin','sign','token','tokens','role','roles','usuario']);
/** "points" is money here, but not in these. */
const NOT_POINTS = /(?:break|check|data|end|view|way)points/g;
const plain = value => value.normalize('NFKD').replace(/[\u0300-\u036f]/g,'');

export function touchesProtectedArea(path) {
  const name = plain(String(path)), joined = name.toLowerCase().split('/').map(part => part.replace(/[^a-z0-9]/g,''));
  if (joined.some(part => part.replace(NOT_POINTS,'').includes('points'))) return true;
  if (joined.some(part => ANYWHERE.some(word => part.includes(word)))) return true;
  return name.replace(/([a-z0-9])([A-Z])/g,'$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g,'$1 $2').toLowerCase().split(/[^a-z]+/).some(word => WHOLE.has(word));
}
