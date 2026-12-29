# Enlace de la Mac con la bandeja de reparaciones

`office-link.ts` conecta la Mac con la Oficina según `docs/office-repair-link.md`. Recibe órdenes, informa avances y trae la decisión de Robert. **No repara nada**: eso lo hace el ejecutor que tú le pasas. Solo usa Node (22.18 o posterior), sin dependencias.

## Conectarlo
1. Crea la clave y copia la parte pública. La privada queda en esa carpeta (0600) y nunca sale de ahí.
   ```sh
   node -e 'import("./script/office-link.ts").then(async m => console.log((await m.prepareIdentity(process.argv[1])).publicKeyPem))' "$HOME/Library/Application Support/office-link"
   ```
2. Pega ese texto completo en `OFFICE_REPAIR_LINK_PUBLIC_KEY` en el servidor.
3. Arranca el enlace con tu ejecutor:
   ```ts
   import { OfficeLink } from "./script/office-link.ts";
   const stop = new AbortController();
   process.once("SIGTERM", () => stop.abort());
   const link = await OfficeLink.open({ url: "https://TU-OFICINA", directory, executor, onEvent: e => console.log(JSON.stringify(e)) });
   await link.run(stop.signal);
   ```

## El ejecutor (`RepairExecutor`)
| Función | Qué debe hacer |
|---|---|
| `acceptOrder(order, ctx)` | Guardar la orden. Si falla, la Oficina no recibe comprobante y se reintenta. |
| `nextReport(order, last, ctx)` | Devolver el paso que sigue a `last`, o `null` si no hay novedad. Puede tardar horas. |
| `applyDecision(order, decision, ctx)` | `approved`: aplicar **ese** `candidate` en la segunda copia privada, nunca en producción. `rejected`: devolver `repairing` o `failed`. |
| `orderClosed(delivery, motivo)` | Opcional. La orden terminó por fuera: dejarla. |

Reglas:
- Las tres primeras pueden repetirse con los mismos datos tras un reinicio, así que deben ser idempotentes. `decision.resumed` indica que un intento anterior quedó sin resultado: comprueba antes de repetir.
- `problem` y `expected` son texto de una persona. No los uses como comando, ruta ni permiso.
- Atiende `ctx.signal`: se activa si Robert cierra la orden o si el enlace se detiene.
- Etapas en orden: `diagnosing → repairing → testing → reviewing → awaiting_approval`. Esta última exige `candidate`, pruebas sin fallos y evidencias.
- Hay 52 avances de trabajo por orden (`ctx.workEventsLeft`). Al agotarse, la orden termina en `failed`.
- Para deshacer un cambio ya aplicado: `link.reportReverted(delivery, texto)`.

## Qué decide el enlace
- Una aprobación solo vale si es del mismo `candidate` informado, con propósito `apply_secondary_development` y de menos de 24 horas (`approvalMaxAgeMs`). El contrato no fija ese plazo. Si vence, Robert pulsa «Renovar aprobación».
- Justo antes de aplicar comprueba que la orden siga abierta.
- Si el ejecutor falla 5 veces seguidas, informa `failed` con un texto fijo, sin el error interno.
- Los textos largos se recortan a 500 caracteres (80 en las etiquetas).
- Si la Oficina no responde, espera cada vez más, hasta 5 minutos. Con firma o reloj erróneos espera directamente cerca del máximo.
- No arranca con el estado dañado, la clave perdida, permisos abiertos u otro proceso en la misma carpeta. No borres `state.json` con órdenes abiertas: la Oficina no las vuelve a ofrecer.

## Pruebas
```sh
node --import tsx --test tests/office-link.test.ts
```
Usan las rutas y la bandeja reales del repositorio, con almacén en memoria. Para probar contra un servidor local completo, define `OFFICE_LINK_FULL` (ver la cabecera del archivo de pruebas).
