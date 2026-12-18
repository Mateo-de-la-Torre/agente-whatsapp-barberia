# AGENTS.md — Agente de WhatsApp para Barberías

## Proyecto
Agente de IA que vive dentro de WhatsApp para que los clientes de una barbería saquen, consulten y cancelen turnos escribiendo en lenguaje natural, y reciban recordatorios automáticos. El barbero no usa ninguna interfaz nueva: su única interacción diaria es abrir Google Calendar. Compite con Fresha (app externa + recordatorios por mail), pero durante el piloto convive con él: los dos escriben en el mismo Google Calendar y el agente lo lee para no pisar turnos.

Arquitectura: un solo punto de orquestación, el **backend**. Nada más se habla entre sí.
- **WhatsApp Cloud API (Meta, directo)** → canal de entrada/salida (webhook entrante, mensajes salientes, recordatorios).
- **Backend Node.js/TypeScript + Express** → recibe el webhook, arma el contexto, llama a Claude, ejecuta la función que Claude decide y es el único que escribe en Postgres y en Google Calendar.
- **Claude API (function calling)** → interpreta el mensaje y devuelve qué función ejecutar: `buscar_disponibilidad`, `crear_turno`, `cancelar_turno`, `consultar_turno`. Nunca escribe directo en la base.
- **PostgreSQL (Prisma)** → fuente de verdad de barberías, clientes, servicios y turnos. Multi-tenant desde el día uno (todo cuelga de `Barberia`).
- **Google Calendar API (googleapis + cuenta de servicio, sin MCP)** → espejo visual para el barbero y, a la vez, fuente de ocupación externa: el agente escribe ahí cada turno y lee lo que ocuparon Fresha o el propio barbero (feriados, vacaciones, ratos personales). La credencial es **una sola del backend** y no una por barbería (D3): el barbero comparte su calendario con la cuenta de servicio, y lo único que se guarda por barbería son los ids del calendario, en la base. No hay token que caduque ni pantalla de reautorización que nadie va a atender — medido a los siete días (C23). Por qué REST y no el MCP de Calendar: `docs/specs/003-calendar/adr-001-mcp-vs-rest.md`.
- **BullMQ + Redis** → tres colas separadas (D13): `bandeja`, un job `ciclo` por mensaje entrante, que es lo que le deja al webhook contestarle 200 a Meta antes de trabajar (D4); `calendario`, con cuatro jobs — `sincronizar` (la relectura periódica) y `crear`, `actualizar` y `borrar` (el espejo de cada turno); y la de recordatorios, todavía vacía (spec 006). Los workers de `bandeja` y de `calendario` corren **dentro del proceso del servidor** (D12); el de recordatorios es aparte, `npm run worker`.
- Hosting: Railway / Render / Fly.io. Abierto: dónde hostear Redis.

Mapa del código: `src/webhook/` (rutas y cliente de WhatsApp), `src/agent/` (system prompt, tools, cliente de Claude), `src/conversation/` (la bandeja: cola, worker e historial), `src/calendar/`, `src/reminders/` (queue + worker), `src/domain/` (la aritmética pura: bloques, disponibilidad, zonas), `src/db/prisma.ts`, `src/config/env.ts`, `prisma/schema.prisma`.

Adentro de `src/calendar/`, una responsabilidad por archivo: `google.client.ts` es **lo único que habla con la API** de Google; `evento.ts` lee un evento ajeno y decide si ocupa, y pone la marca que distingue los nuestros; `espejo.ts` arma el cuerpo del evento de un turno (título, descripción, color); `escribir.ts` lo crea, lo actualiza y lo borra; `sincronizar.ts` es la relectura periódica, que convierte eventos en bloques ocupados y detecta colisiones; `verificacion-previa.ts` es la única llamada sincrónica a Google, justo antes de confirmar un turno; `cola.ts` y `worker.ts` son la cola `calendario` y sus cuatro jobs; `entrada.ts` interpreta los argumentos de los tres comandos; y los comandos son `ids.ts` + `ids.cli.ts`, `verificar.cli.ts` y `espiar.cli.ts`.

Documentos de referencia en `docs/`: `constitution.md` (principios innegociables), `specs/` (el qué de cada funcionalidad), `datos-barberia.md` (servicios, precios, horarios y parámetros del piloto), `restricciones-whatsapp.md` (límites de la plataforma de Meta), `preguntas-barbero.md` (lo que falta confirmar).

## Comandos
- Instalar: `npm install`
- Tests: `npm test` (una pasada) · `npm run test:watch` · `npm run test:db` (crea y carga la base contra la que corren). **La suite corre aislada**: base `_test` e índice 1 de Redis, derivados solos de `DATABASE_URL` y `REDIS_URL` (T52s). Nunca escribe sobre los datos en uso. Si Postgres está arriba y la base de test no existe, la corrida falla a propósito en vez de saltear en silencio todos los tests que necesitan base.
- Tipos: `npm run typecheck` (cubre `src/` y `tests/`)
- Lint: `npm run lint` · `npm run lint:fix`
- Formato: `npm run format` · `npm run format:check`
- Build / start producción: `npm run build` → `npm start`
- Ejecutar servidor (dev, con recarga): `npm run dev`
- Prisma: `npm run prisma:generate` (cliente) · `npm run prisma:migrate` (migración en dev) · `npm run prisma:seed` (datos del piloto)
- Simulador de conversaciones: `npm run simular` — conversar con el agente desde la consola, sin número de WhatsApp. Opciones: `--telefono <número>` (con quién se escribe; por omisión un número de prueba), `--barberia <id>` (hace falta solo si hay más de una) y `--claude` (hablar con el modelo de verdad en vez del maniquí: **cuesta tokens** y pide `ANTHROPIC_API_KEY`). Adentro, `/ayuda` lista los comandos. Necesita Postgres y Redis, y **escribe en la base de verdad**.
- Juez de la redacción: `npm run juez` — puntúa cómo suenan los mensajes que lee el cliente, sobre las cinco situaciones medidas de la spec 007 (`src/eval/situaciones.ts`). Por omisión corre con un **maniquí**: no toca la red, no gasta un token y lo único que prueba es la plomería. Opciones: `--claude` (**gasta tokens**: juzga con `ANTHROPIC_MODEL_JUEZ`, que tiene que ser distinto del que redacta), `--linea-base` (guarda el resultado como línea base), `--comparar` (contra la línea base guardada), `--situacion <id>`, `--caso <id>`, `--json` (un registro por línea, para scripts) y `--guardar <ruta>`. **La vara es el control de la propia corrida** y no la línea base guardada (D15): el lado del modelo se compara contra los moldes puntuados en la misma llamada, porque el juez se mueve casi un punto sobre textos idénticos de un día para otro. La línea base se sigue imprimiendo al lado, y es lo que delata que un molde cambió de texto. Una corrida sin lado del modelo —la que arma la línea base— se compara contra el archivo, porque ahí no hay control. **Tres códigos de salida**, no dos: `0` pasó, `1` falló —una falla de fidelidad, o el tono por debajo de la vara— y `2` no se pudo medir —sin corpus, sin clave, sin línea base o con los argumentos mal—. No necesita Postgres ni Redis y no escribe en la base.
- Cargar los calendarios de una barbería: `npm run calendario:ids -- --escritura <id> --lectura <id,id>` — escribe `Barberia.googleCalendarEscritura` y `googleCalendariosLectura`, que son la precondición del espejo y de la relectura. Solo escribe lo que se nombra, e imprime cómo estaba la fila y cómo quedó. Con más de una barbería hay que agregar `--barberia <id>`. Necesita Postgres y **escribe en la base de verdad**; no habla con Google: que la cuenta de servicio pueda escribir en ese calendario lo prueba `calendario:verificar`.
- Probar la credencial de Google: `npm run calendario:verificar -- --calendario-de-prueba <id>` — siete pasos contra la API de verdad (entrar, crear un evento marcado, encontrarlo por la marca, modificarlo, confirmar el cambio, borrarlo, confirmar que no está). Es lo que contesta si la cuenta de servicio puede escribir en ese calendario, y es lo primero que hay que correr cuando algo del calendario no anda. El evento que crea lo borra solo.
- Ver qué hay en un calendario: `npm run calendario:espiar -- --calendario <id> --dias <n>` — lista los eventos como los ve la cuenta de servicio, con la marca `agenteBarberia` de los que escribimos nosotros. Solo lee.
- Exportar los datos de una barbería: `npm run exportar` — los datos son del barbero y se tiene que poder ir con ellos.
- Worker de recordatorios: `npm run worker` — *spec 006, todavía vacío.*

Los tres `calendario:*` necesitan la cuenta de servicio configurada; los dos primeros además que el calendario esté compartido con ella. **Ninguno de los tres pide los ids al código**: van por argumento, porque no son del repo.

Los cinco primeros corren sin nada más instalado. `dev`, `start`, los de Prisma y el simulador necesitan configuración: sin ella no arrancan y el error dice exactamente qué falta (ver `src/config/env.ts`).

## Estilo y convenciones
- TypeScript 5 estricto (`strict: true`), Node 22, CommonJS. Sin `any` salvo en bordes de terceros y con comentario del porqué.
- Código en **inglés** (identificadores, funciones, tipos) salvo los nombres del dominio y del schema de Prisma, que quedan en **español** tal como están (`Barberia`, `Turno`, `Servicio`, `penalidadAplicada`, `buscar_disponibilidad`…). No traducir el dominio: es el vocabulario del barbero y de las specs.
- Comentarios, commits, mensajes de log y todo texto que ve el usuario en **español**. Los mensajes del agente al cliente en **español rioplatense**, cordial y directo, frases cortas, sin tono de call center.
- Nombres de archivo: `kebab.tipo.ts` (`whatsapp.client.ts`, `google.client.ts`). Un módulo por responsabilidad.
- Los tests van en **`tests/`**, espejando la estructura de `src/`: `tests/domain/blocks.test.ts` prueba `src/domain/blocks.ts`. Un test dentro de `src/` no lo encuentra nadie.
- Hay **dos tsconfig**: `tsconfig.json` cubre `src/` y `tests/` y no emite nada — es el que encuentra el editor, así que ningún archivo queda sin tipos. `tsconfig.build.json` compila solo `src/` a `dist/`. Si creás un `.ts` fuera de esas dos carpetas, agregalo al `include` del raíz o el editor lo va a tratar como huérfano.
- Fechas/horas: siempre en UTC en la base; la zona horaria de la barberia se guarda por tenant y se aplica solo al mostrar o al interpretar lo que escribe el cliente.
- Toda variable de entorno pasa por `src/config/`, validada con zod: `env.ts` para el servidor, `env.seed.ts` para el seed, y `env.google.ts` para las dos de la cuenta de servicio —`GOOGLE_SERVICE_ACCOUNT_EMAIL` y `GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY`—, que están aparte porque las lee el cliente de Calendar y no el servidor: exigírselas al servidor le impediría arrancar sin motivo. Nunca `process.env` suelto en otro archivo, sin excepciones.
- Comentarios: solo donde el código no lo dice solo; densidad similar a la que ya hay en `src/`.

## Reglas
- Leé `docs/constitution.md` y la spec activa en `docs/specs/` antes de tocar código. Si no hay spec para lo que se pide, primero se escribe la spec, después el código.
- Antes de escribir algo que mande o reciba mensajes de WhatsApp, leé `docs/restricciones-whatsapp.md`: el número del negocio no se puede usar a mano, los mensajes libres solo salen dentro de la ventana de 24 h, y los botones y listas tienen límites duros de cantidad y de caracteres.
- **Claude nunca escribe en la base ni en Calendar**: solo devuelve función + argumentos; el backend valida y ejecuta. No cambiar esto.
- **Nunca inventar** disponibilidad, precios ni políticas: todo sale de Postgres. Si un mensaje no mapea a una función soportada (queja, pedido ambiguo, pedir hablar con una persona), no se ejecuta nada sobre la agenda y se marca `derivar_a_humano = true`.
- Los límites configurables por barbería **nunca van hardcodeados**: viven en la base. Son los horarios de inicio válidos por servicio y por día, las horas de anticipación para cancelar sin penalidad (4 en el piloto), los porcentajes de penalidad (50 % por cancelar tarde, 100 % por no presentarse), la ventana de reserva, el tamaño de bloque (40 min), el tiempo de derivación (12 h), los servicios con precio y duración, la dirección, la zona horaria y el número de administrador. Los valores del piloto están en `docs/datos-barberia.md`.
- Los datos son del barbero: no agregar nada que impida exportarlos o irse de la plataforma.
- No cambiar el stack (WhatsApp Cloud API directo, Claude, Postgres, BullMQ/Redis, Google Calendar vía cuenta de servicio) sin preguntar. No sumar dependencias nuevas sin justificarlo en la spec. Ya está instalada y conviene reusarla antes de escribir algo a mano: **zod** (validación de entorno y de los argumentos que devuelve Claude, D15). **luxon** para la aritmética de fechas con zona horaria (D8), que entró con `src/domain/time.ts`: ese es el único lugar donde se convierte entre la zona de la barbería y UTC, y no se hace esa aritmética a mano en ningún otro archivo.
- No agregar paneles, interfaces ni pasos que le exijan al barbero aprender algo nuevo. El barbero opera por WhatsApp desde su número personal, en lenguaje natural.
- Los botones y listas nativos de WhatsApp son un atajo, nunca la única vía ni el primer mensaje: todo flujo se tiene que poder completar escribiendo.
- No tocar nada que esté en producción con un cliente real (deploy, precios, cobro) sin ok explícito del builder.
- Nunca commitear `.env` ni credenciales; `.env.example` se actualiza cada vez que aparece una variable nueva.
- **Ningún teléfono real entra al repo, tampoco en la documentación.** El repo se trata como si fuera público. Las verificaciones manuales se copian de la pantalla tal cual, y ahí es por donde se cuela: cuando una nota tiene que mostrar el formato de un título, de una descripción de Calendar o de un log, el número va enmascarado (`54341XXXXXXX`) o inventado (`5493415551234`), nunca el del builder ni el del barbero. Lo mismo con mails de clientes e ids de calendario reales —esos van por argumento del comando, no en un archivo (D3)—. Antes de pushear: `git grep -nE "54[0-9]{10,}"` y que lo que salga sean todos inventados.

## Al terminar cualquier tarea
- `npm run build`, `npm run typecheck`, `npm test` y `npm run lint` pasan los cuatro. Si tocaste código, `npm run format` antes de darla por terminada.
- Si se tocó `prisma/schema.prisma`: migración creada y `npm run prisma:generate` corrido.
- Verificar contra las pruebas de aceptación de la spec activa (`docs/specs/`) y decir explícitamente cuáles quedan cubiertas y cuáles no.
- Si aparece una variable de entorno nueva: agregada a `.env.example` y a `src/config/env.ts`.
- Reportar el resultado tal cual: si algo falla o quedó afuera, decirlo con la salida, sin suavizarlo.
