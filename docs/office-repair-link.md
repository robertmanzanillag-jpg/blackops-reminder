# Bandeja web de reparaciones del CEO

La Oficina guarda la orden de Robert y muestra lo que informa su Mac. No repara nada por sí misma. Está apagada hasta que exista `OFFICE_REPAIR_LINK_PUBLIC_KEY`.

## Enlace
`POST /api/integrations/office-repairs/link`, un mensaje JSON por petición, máximo 16.384 bytes.

- La Mac inicia siempre la conexión.
- mTLS no sirve detrás de Replit, porque su proxy termina TLS antes de la app. La Mac firma los bytes exactos del cuerpo con Ed25519 y envía la firma en base64 en `x-ceo-link-signature`. La clave privada nunca sale de la Mac.
- Cuerpo: `{protocol:"ceo-private-v1", at, nonce, message}`. `at` es ISO en UTC con ±5 minutos; `nonce` son 64 hex y no se repite. Cada reintento lleva `at`, `nonce` y firma nuevos.
- `recipient` = SHA-256 de la clave pública en DER (SPKI). `content` = SHA-256 de `JSON.stringify([problem, expected])` en UTF-8.

## Mensajes
| Mac envía | Oficina responde |
|---|---|
| `{type:"poll"}` | `empty`, `offer.payload`, `check.challenge` o `decision` |
| `{type:"observed",delivery}` | `check.challenge` (o `recorded`) |
| `{type:"witness",delivery,value}` | `recorded`, o `pending` si `value` es `null` |
| `{type:"progress",delivery,event}` | `accepted` |

`event = {seq, stage, summary, tests?, candidate?, evidence[]}`, con `seq` desde 1 y sin saltos (máximo 60). Repetir el mismo evento es seguro; cambiarlo da error.

Etapas: `diagnosing → repairing → testing → reviewing → awaiting_approval → applied → reverted`. `failed` cierra la orden, y se puede volver a `repairing` antes de aplicar.

- `awaiting_approval` exige `candidate` (huella del cambio), pruebas sin fallos y evidencias.
- `applied` exige que Robert haya aprobado esa misma huella. La decisión llega por `poll` como `{type:"decision",delivery,candidate,value}` hasta que la Mac informe otra etapa.
- Un acuse solo prueba que la orden llegó; nunca cuenta como avance.
