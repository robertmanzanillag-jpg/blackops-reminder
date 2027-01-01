import {init} from './enlace.mjs'
try {await init();await import('./lote.mjs')}catch{console.error('Clippers: revisión necesaria antes de continuar.');process.exit(1)}
