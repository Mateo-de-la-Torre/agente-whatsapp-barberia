# Plan técnico — Spec 001 (Turnos por WhatsApp, MVP)

Estado: borrador · Spec: `spec.md` · Constitución: `../../constitution.md` · Datos del piloto: `../../datos-barberia.md` · Límites de la plataforma: `../../restricciones-whatsapp.md`

Este documento es el **cómo**. El **qué** está en la spec y no se discute acá. Cada sección marca los RF que cubre.

---

## 1. Estructura de módulos

Se respeta el mapa de `AGENTS.md`. `[nuevo]` se crea, `[completar]` ya existe como esqueleto con TODOs.

### Entrada y salida de WhatsApp
| Archivo | Responsabilidad | RF |
| :-- | :-- | :-- |
| `src/webhook/whatsapp.routes.ts` `[completar]` | GET de verificación y POST de recepción. Valida firma, persiste, encola y devuelve 200. No hace lógica de negocio. | — |
| `src/webhook/whatsapp.signature.ts` `[nuevo]` | Verificación HMAC de `X-Hub-Signature-256` sobre el body crudo. | — |
| `src/webhook/whatsapp.parser.ts` `[nuevo]` | Normaliza el payload de Meta a un `MensajeEntranteNormalizado`. Distingue texto, respuesta de botón, respuesta de lista y no soportados. | Caso límite de audio/imagen/sticker |
| `src/webhook/telefono.ts` `[nuevo]` | Forma canónica de un número. Se aplica al guardar y al buscar, sin excepciones. | RF-1.2, RF-6.12 |
| `src/webhook/whatsapp.client.ts` `[completar]` | Envío: texto, lista interactiva, botones, tarjeta de contacto. Reintentos y registro de lo enviado. | RF-2.2, RF-2.3, RF-3.1, RF-6.3 |

### Procesamiento
| Archivo | Responsabilidad | RF |
| :-- | :-- | :-- |
| `src/conversation/inbox.queue.ts` `[nuevo]` | Define la cola de la bandeja y expone `encolar(barberiaId, clienteId)`. Es lo único que el webhook usa de BullMQ. | — |
| `src/conversation/inbox.worker.ts` `[nuevo]` | Consume esa cola. Toma el lock de la conversación, junta los mensajes pendientes de ese cliente y dispara un solo ciclo. | Casos límite de duplicado y de mensajes seguidos |
| `src/conversation/lock.ts` `[nuevo]` | Lock por conversación sobre Redis: `SET NX PX`, liberación con token en Lua, TTL de 30 s como seguro ante caída del worker. | Caso límite de mensajes seguidos |
| `src/conversation/state.ts` `[nuevo]` | Lee y escribe el estado de la conversación en Postgres: derivación, repreguntas, propuesta pendiente. Levanta la derivación vencida y **resetea los contadores cuando arranca una sesión nueva**. | RF-6.2, RF-6.5, RF-6.6, RF-6.10 |
| `src/conversation/historial.ts` `[nuevo]` | Historial de mensajes en Redis con TTL deslizante de 48 h, y deduplicación por `waMessageId`. **Es quien define si la sesión es nueva**: si la clave no existía, lo es. Al derivar o ante un error, vuelca el intercambio a `TranscripcionConversacion`. | RNF-6, RF-6.10, caso límite de duplicado |
| `src/conversation/orchestrator.ts` `[nuevo]` | El ciclo completo: resolver barbería y cliente, atajos deterministas, llamar a Claude, ejecutar la función, componer y enviar la respuesta. Es el único que coordina. Escribe un `EventoAgente` por ciclo **siempre**, haya habido función o no. | Todos |
| `src/conversation/shortcuts.ts` `[nuevo]` | Respuestas de botón y de lista se resuelven sin pasar por Claude: el `id` del botón ya dice qué hacer. Alcanza al servicio —que pregunta el día— y a confirmar/cambiar; **los horarios no, que van en texto** (RF-2.3), **y la cancelación tampoco** (T45). Si el cliente escribe en vez de tocar, el texto sigue el camino normal hacia Claude. | RF-2.2, RF-3.1 |
| `src/conversation/remitente.ts` `[nuevo]` | Clasifica de quién viene el mensaje antes de cualquier otra cosa: cliente, o número de administrador de esa barbería. El mensaje del barbero no crea cliente, no crea conversación y no llega a Claude. | RF-6.12 |

### Agente
| Archivo | Responsabilidad | RF |
| :-- | :-- | :-- |
| `src/agent/claude.client.ts` `[completar]` | Una llamada al SDK con system prompt, historial y herramientas. Devuelve qué función llamar y con qué datos. Nunca toca la base. | Principio 2 |
| `src/agent/systemPrompt.ts` `[completar]` | Prompt armado con los datos de la barbería, la fecha y hora actual en su zona, y la política vigente. | RF-2.15, RF-3.3, RNF-4 |
| `src/agent/tools.ts` `[completar]` | Definición de las herramientas (JSON Schema) que ve Claude. Solo definición. | — |
| `src/agent/executors/*.ts` `[nuevo]` | Un archivo por herramienta. Valida los argumentos, ejecuta contra el dominio y devuelve un resultado tipado. | RF-1 a RF-6 |

### Dominio
| Archivo | Responsabilidad | RF |
| :-- | :-- | :-- |
| `src/domain/availability.ts` `[nuevo]` | Cálculo de horarios ofrecibles. **Función pura**: recibe horarios declarados, bloques ocupados, parámetros y "ahora"; devuelve la lista. Incluye el reparto a lo largo del día cuando el pedido es amplio. Sin Prisma adentro. | RF-2.3, RF-2.5 a RF-2.13, RF-2.16 |
| `src/domain/blocks.ts` `[nuevo]` | De (inicio, cantidad de bloques) a la lista de bloques que ocupa. | RF-2.6, RF-2.7 |
| `src/domain/booking.ts` `[nuevo]` | Crear y cancelar turno dentro de una transacción, con la revalidación de disponibilidad. | RF-3.2, RF-3.4, RF-5.1 a RF-5.3 |
| `src/domain/policy.ts` `[nuevo]` | Cálculo de penalidad y texto de la política. | RF-3.3, RF-5.2, RF-5.3 |
| `src/domain/time.ts` `[nuevo]` | Conversión entre la zona de la barbería y UTC. Único lugar donde se hace aritmética de fechas con zona. | RF-2.15 |

### Resto
| Archivo | Responsabilidad | RF |
| :-- | :-- | :-- |
| `src/messages/compose.ts` `[nuevo]` | Arma cada mensaje saliente respetando los límites de caracteres de la plataforma. | RNF-4, RNF-5 |
| `src/simulador/cli.ts` `[nuevo]` | Inyecta mensajes directo al orquestador y muestra lo que el agente habría enviado, sin pasar por Meta. Dos modos: interactivo, para conversar desde la consola, y por lote, para correr la suite de evaluación. | RF-6.7 |
| `prisma/seed.ts` `[nuevo]` | Carga de los datos del piloto. Declaración compacta por servicio y día (rangos de horarios), que el seed expande, valida contra la grilla y escribe. Idempotente: se corre con `npm run prisma:seed`. | RNF-3 |
| `src/export/exportar.ts` `[nuevo]` | Script que vuelca clientes y turnos de una barbería a **dos CSV** (`clientes.csv` y `turnos.csv`). En T49 quedó CSV y no JSON, y con el dialecto que lee la planilla que lo abre: separador `;`, BOM y coma decimal. Alrededor, `csv.ts`, `entrada.ts` y `cli.ts`, como el simulador. | RNF-7, principio 6 |
| `src/config/env.ts` `[completar]` | Esquema zod de todas las variables, validado al importar el módulo. Falla al arrancar con la lista de lo que falta, no cuando llega el primer mensaje. Suma `WHATSAPP_APP_SECRET`. | — |
| `src/db/redis.ts` `[nuevo]` | Conexión ioredis compartida, más una fábrica de conexiones para BullMQ (sus workers necesitan `maxRetriesPerRequest: null`, distinto de lo que conviene para el lock). Solo conexión: ninguna lógica. | — |
| `src/db/prisma.ts` | Ya está. Sin cambios. | — |
| `src/types/index.ts` `[completar]` | Tipos compartidos entre capas: `MensajeEntranteNormalizado`, el resultado de cada ejecutor, el estado de sesión. | — |
| `src/calendar/`, `src/reminders/` | **No se tocan en esta spec.** Son 003 y 006. | — |

### La sesión: qué es y para qué

`Conversacion` es **una fila por cliente, para siempre**. Eso crea un problema con los campos que cuentan cosas: si `repreguntas` llega al tope y la conversación se deriva, a las 12 horas la derivación se levanta (RF-6.6) pero el contador sigue arriba, y el próximo mensaje de ese cliente deriva al instante sin repreguntar nada — queda derivado para siempre. La sesión de abajo **no alcanza** para eso, porque dura 48 h y la derivación 12: lo que lo cierra es que **la racha se reinicia cuando se deriva** (T48). Lo mismo con `turnoOfrecido`: se prende cuando pregunta un precio y, tres meses después, el agente ya no le ofrece el turno porque la bandera nunca se apagó.

Hace falta una noción de **sesión**, y no se inventa un reloj nuevo: la define el historial de Redis, que ya vence a las 48 horas de inactividad.

- `historial.ts` usa un TTL **deslizante**: cada mensaje renueva el vencimiento, así la sesión dura 48 h desde el último mensaje y no desde el primero.
- Cuando el orquestador pide el historial y la clave de Redis **no existía**, eso es una sesión nueva.
- En ese caso, `state.ts` resetea en `Conversacion`: `repreguntas = 0`, `turnoOfrecido = false`, `propuesta = null`, `horariosOfrecidos = null`.

**`derivadaHasta` no se resetea nunca por sesión.** Tiene su propio reloj (RF-6.6) y es justo el campo que alguien tocaría por descuido: si el reseteo lo borrara, un cliente derivado volvería a ser atendido por el agente apenas pase medio día sin escribir, que es exactamente lo que RF-6.5 prohíbe.

La ventaja de atar la sesión al historial es que no hay dos vencimientos que mantener sincronizados: si mañana cambiás el TTL de 48 h, los contadores lo siguen solos.

---

### Desarrollar sin número de WhatsApp

El número definitivo del negocio todavía no está provisionado, y aun cuando lo esté, probar cada cambio por WhatsApp real es lento y cuesta plata. Hay tres piezas, de menor a mayor dependencia de Meta:

**1. El simulador (`src/simulador/cli.ts`).** Entra por el mismo borde que el webhook: arma un `MensajeEntranteNormalizado` y se lo pasa al orquestador, que no sabe de dónde vino. En vez de llamar a la Graph API, imprime en consola el mensaje que habría salido, incluidos los botones y las filas de la lista con su largo en caracteres. Usa la misma base y el mismo Redis que el servidor.

```
npm run simular                      # conversación interactiva
npm run simular -- --lote            # la suite de evaluación completa
```

El modo lote es lo que hace medible RF-6.7: corre los 30 y pico de mensajes de prueba, compara la función que eligió Claude contra la esperada y reporta el porcentaje y los casos fallados. Por WhatsApp real eso sería inviable. **El conjunto quedó en T50 como módulo TypeScript (`src/eval/casos.ts`) y no como un JSON por argumento** —el motivo está en la tarea: así un nombre de función mal tipeado no compila—, así que el flag no lleva archivo. Un caso puede aceptar **más de una conducta** y puede esperar **ninguna función**, así que T51 reporta dos porcentajes: el global y el de los casos que esperan función. **El lote no pasa por el ciclo:** le habla al puerto `Agente` directo, porque medir el mapeo no requiere ejecutar nada y el ciclo dejaría 38 clientes, 38 eventos y turnos de verdad en la base, con los casos pisándose entre sí. El motivo entero está en `src/eval/contexto.ts` y en T51.

**2. El número de prueba de Meta.** La app de WhatsApp en Meta for Developers incluye un número de prueba gratuito que admite hasta cinco destinatarios verificados. Alcanza para toda la 001 —texto, listas, botones, tarjeta de contacto— y **no requiere ningún cambio de código**: usa el mismo `phone_number_id` y el mismo token que uno real. Por eso `whatsappPhoneNumberId` vive en la tabla `Barberia` y no en la configuración del servidor: pasar al número definitivo es cambiar una fila.

No sirve para el piloto de verdad, porque solo le puede escribir a esos cinco números, y las plantillas propias necesitan la cuenta de negocio verificada — eso pega en la 006, no acá.

**3. Un túnel HTTPS.** Meta necesita una URL pública para el webhook. En desarrollo, `ngrok` o Cloudflare Tunnel apuntando al puerto local.

El orden importa: con el simulador se construye el dominio entero, el orquestador, los ejecutores y los mensajes sin depender de Meta; el número de prueba y el túnel entran recién cuando se quiere ver la conversación en el teléfono.

---

`src/index.ts` `[completar]`: además del servidor web, arranca el worker de la bandeja. El worker de recordatorios sigue siendo un proceso aparte (spec 006).

---

## 2. Modelo de datos

### Cambios a `prisma/schema.prisma`

Se transcriben las nueve tablas, incluidas las que no cambian, para que el schema completo se lea en un solo lugar. Las líneas `@relation` se omiten salvo donde dicen algo que no es obvio; los índices y restricciones de unicidad, en cambio, están todos, porque son parte del diseño y no un detalle mecánico.

**`Barberia`** — hoy tiene `id`, `nombre`, `telefono`. Se agrega toda la configuración, porque el principio 5 de la constitución y RNF-3 prohíben hardcodearla: cada valor de abajo es un parámetro por tenant, y los del piloto salen de `datos-barberia.md`.

```prisma
model Barberia {
  id                     String   @id @default(uuid())
  nombre                 String
  telefono               String   @unique  // número del negocio (Cloud API)
  whatsappPhoneNumberId  String   @unique  // enruta el webhook a este tenant
  telefonoAdmin          String            // número personal del barbero
  direccion              String
  zonaHoraria            String   @default("America/Argentina/Cordoba")

  bloqueMinutos            Int @default(40)
  ventanaReservaDias       Int @default(14)
  anticipacionMinimaMin    Int @default(60)
  horasCancelacionSinCargo Int @default(4)
  pctPenalidadCancelacion  Int @default(50)
  pctPenalidadNoShow       Int @default(100)
  horasDerivacion          Int @default(12)
  maxRepreguntas           Int @default(10)
}
```

Fila de ejemplo: `("Barbería X", "+5493410000000", "123456789012345", "+5493411111111", "Guayacán 2271, S2132 Funes, Santa Fe", "America/Argentina/Cordoba", 40, 14, 60, 4, 50, 100, 12, 2)`.

**`Servicio`** — se agregan categoría, bloques, nombre corto y orden.

```prisma
model Servicio {
  id          String  @id @default(uuid())
  barberiaId  String
  nombre      String            // "Perfilado y arreglo de barba"
  nombreCorto String            // "Perfilado de barba" — máx. 24 caracteres
  categoria   String            // "Cortes de pelo" | "Emprolijamiento de barba" | "Tintura"
  precio      Decimal
  duracionMin Int
  bloques     Int     @default(1)
  orden       Int     @default(0)
  activo      Boolean @default(true)
  horarios    HorarioServicio[]

  @@unique([barberiaId, nombre])   // permite que el seed haga upsert y sea idempotente
}
```

> **`nombreCorto` no es un capricho.** Las filas de una lista de WhatsApp aceptan 24 caracteres y *"Perfilado y arreglo de barba"* tiene 28: con el nombre completo, ese servicio no se puede mostrar. Los otros siete entran. Es el único caso, pero el campo se agrega para los ocho.

Fila de ejemplo: `("Corte de pelo + barba", "Corte + barba", "Cortes de pelo", 19000, 40, 1, 3, true)`.

**`HorarioServicio`** — tabla nueva, el corazón de RF-2.5. Un renglón por servicio, día de la semana y hora de inicio permitida.

```prisma
model HorarioServicio {
  id         String @id @default(uuid())
  servicioId String
  diaSemana  Int    // 0 domingo … 6 sábado
  hora       String // "HH:mm" en la zona de la barbería
  @@unique([servicioId, diaSemana, hora])
}
```

Fila de ejemplo: `(servicio "Afeitado de barba", 6, "15:20")` — la excepción del sábado. Domingo y lunes simplemente no tienen filas. La pausa del mediodía tampoco existe como dato: es la ausencia de filas entre las 12:40 y las 14:00.

**`Cliente`** — ya existe y **no cambia**: los campos que tiene alcanzan para toda la spec. Se transcribe entero para que quede claro que queda igual a propósito y no por olvido.

```prisma
model Cliente {
  id         String   @id @default(uuid())
  barberiaId String
  telefono   String
  nombre     String?  // null mientras no lo dio; nunca bloquea nada (RF-1.1, RF-1.3)
  createdAt  DateTime @default(now())

  turnos         Turno[]
  conversaciones Conversacion[]   // única línea nueva: la relación con la tabla nueva

  @@unique([barberiaId, telefono])
}
```

Fila de ejemplo: `(brb-01, "+5493415551234", NULL, 2026-09-30T14:05:11Z)` en el instante del primer mensaje; `nombre` pasa a `"Mateo"` cuando contesta.

Dos cosas que ya estaban bien resueltas y conviene no tocar: `nombre` es nullable **y puede quedar en null para siempre**, porque el nombre se pide recién después de confirmar un turno y el cliente puede no contestarlo (RF-1.2, RF-1.3); y la unicidad es `(barberiaId, telefono)` y no solo `telefono`, así el mismo señor puede ser cliente de dos barberías tuyas sin pisarse.

Para las specs siguientes tampoco hace falta nada: la deuda de la 001b va en su propia tabla, con el saldo calculado, y no como un campo acá.

**`BloqueOcupado`** — tabla nueva. Un renglón por bloque de 40 minutos ocupado. **Es lo que hace imposible la doble reserva a nivel base**, no una validación en código.

```prisma
model BloqueOcupado {
  id         String   @id @default(uuid())
  barberiaId String
  inicio     DateTime // UTC, inicio del bloque
  turnoId    String?  // null = ocupación externa (Fresha, bloqueo del barbero) — spec 003
  origen     String   @default("turno")

  @@unique([barberiaId, inicio])  // la doble reserva es imposible a nivel motor
  @@index([turnoId])              // al cancelar: DELETE WHERE turnoId = ?
}
```

Fila de ejemplo: una tintura del sábado 09:20 hora local inserta dos filas, `12:20Z` y `13:00Z`, ambas con el mismo `turnoId`.

**`Turno`** — ya existe; se agregan el tercero, la baja, el monto y los campos de las specs siguientes. Queda así completo:

```prisma
enum EstadoTurno {
  confirmado
  cancelado
  completado
  no_asistido   // lo escribe la 001b
}

model Turno {
  id                String      @id @default(uuid())
  barberiaId        String
  clienteId         String
  servicioId        String

  inicio            DateTime    // UTC
  fin               DateTime    // inicio + Servicio.duracionMin, no + bloques × 40
  estado            EstadoTurno @default(confirmado)

  nombreTercero     String?     // RF-3.7

  canceladoEn       DateTime?
  penalidadAplicada Boolean     @default(false)     // prueba 4 del brief
  montoPenalidad    Decimal?

  googleEventId         String?   // spec 003
  recordatorioJobId     String?   // spec 006
  recordatorioEnviadoEn DateTime? // spec 006

  createdAt DateTime @default(now())

  barberia Barberia        @relation(fields: [barberiaId], references: [id])
  cliente  Cliente         @relation(fields: [clienteId],  references: [id])
  servicio Servicio        @relation(fields: [servicioId], references: [id])
  bloques  BloqueOcupado[]

  @@index([barberiaId, inicio])
  @@index([clienteId, estado])   // RF-3.5 y RF-4.1: el turno futuro activo del cliente
}
```

Fila de ejemplo: `(brb-01, cli-91b2, srv-a1, 2026-10-03T17:00:00Z, 2026-10-03T17:40:00Z, confirmado, NULL, NULL, false, NULL, NULL, NULL, NULL)`.

**`estado` es un enum y no un `String`.** Con texto libre, nada impide guardar `"Confirmado"` con mayúscula: ese turno existiría pero sería invisible para la consulta de RF-3.5, y el cliente podría sacar un segundo turno teniendo uno activo. Es el mismo criterio que D1 — que el invariante lo garantice el motor, no la disciplina de quien escribe la consulta. El costo es que sumar un valor exige una migración, lo cual es deseable: la 001b va a agregar `no_asistido` de forma deliberada y no por accidente.

**`Turno` no lleva un campo `origen`.** Se evaluó marcar si el turno lo creó el agente o vino del calendario, y no aplica: un evento de Fresha es un bloque genérico sin cliente ni servicio, y `Turno` exige los dos. Los eventos externos se modelan como filas de `BloqueOcupado` con `turnoId` en null, nunca como turnos. Ninguna de las specs del camino —001b, 003, 004 ni 006— crea un turno con otro origen, así que el campo valdría siempre lo mismo.

**`Conversacion`** — tabla nueva. El estado que hoy no existe en ningún lado.

```prisma
model Conversacion {
  id            String    @id @default(uuid())
  barberiaId    String
  clienteId     String
  derivadaHasta DateTime? // no null = derivada; vencida = se levanta sola (RF-6.6)
                          // NO se resetea por sesión: tiene su propio reloj

  // Los cuatro de abajo se resetean al arrancar una sesión nueva,
  // es decir cuando el historial de Redis venció (ver "La sesión").
  repreguntas       Int     @default(0)       // RF-6.2
  turnoOfrecido     Boolean @default(false)   // RF-6.10
  propuesta         Json?   // { servicioId, inicio, expiraEn } (RF-3.1, RF-3.6)
  horariosOfrecidos Json?   // últimos horarios mostrados, para validar el botón

  ultimoMensajeEn DateTime?
  @@unique([barberiaId, clienteId])
}
```

**`EventoAgente`** — tabla nueva. Una fila por decisión del agente, no por mensaje. Es lo que cubre RNF-6.

```prisma
model EventoAgente {
  id             String   @id @default(uuid())
  barberiaId     String
  conversacionId String
  funcion        String   // buscar_disponibilidad | preparar_turno | … | respuesta_directa
  argumentos     Json?    // lo que devolvió Claude; null en respuesta_directa
  resultado      String   // ok | SLOT_OCUPADO | AGENDA_LLENA | …
  origen         String   // claude | atajo
  latenciaMs     Int      // alimenta la medición de RNF-1
  creadoEn       DateTime @default(now())

  @@index([conversacionId, creadoEn])  // reconstruir qué pasó en una conversación
  @@index([barberiaId, creadoEn])      // latencia del mes y purga por barbería
}
```

Filas de ejemplo:

```
("buscar_disponibilidad", {servicio_id:"…", franja:"tarde"}, "ok", "atajo",  60)
("registrar_nombre",      {nombre:"Mateo"},                  "ok", "claude", 2110)
("respuesta_directa",     null,                              "ok", "claude", 1890)
```

Ninguno de estos dos campos hace falta para que el sistema funcione; los dos existen para poder diagnosticar.

- **`origen`** distingue si la decisión la tomó el modelo o la resolvió un atajo de botón. Sin él, el promedio de latencia miente: en un flujo típico, cuatro de seis eventos son atajos de ~50 ms y dos son llamadas a Claude. El promedio da 400 ms y parece excelente mientras las dos llamadas que el cliente realmente espera tardan segundos. Separados, cada número dice algo; mezclados, ninguno.
- **`respuesta_directa`** cubre los turnos en que Claude contesta sin llamar ninguna función: el saludo, el pedido del nombre, una aclaración. Son los más lentos de todos, porque pasan enteros por el modelo. Si no se registraran, la medición de RNF-1 dejaría afuera justamente el peor caso.

### Retención

`EventoAgente` y `TranscripcionConversacion` se conservan **90 días**. El número sale del ciclo del negocio: un cliente de barbería vuelve cada dos a cuatro semanas, así que 90 días son unos tres ciclos completos — suficiente para distinguir un patrón ("siempre falla con los turnos del sábado") de un caso aislado, y para reconstruir un reclamo del barbero sobre algo del mes pasado.

**La purga no se implementa en esta spec.** A volumen de piloto son unas 33.000 filas al año, que para Postgres no es nada: un borrado programado ahora sería infraestructura para un problema que todavía no existe. El plazo se fija ahora para que sea una regla y no un olvido; el borrado se escribe cuando el volumen lo justifique o al sumar la tercera barbería. El índice `[barberiaId, creadoEn]` ya está puesto para que, cuando llegue ese momento, la purga corra por barbería sin necesitar otro índice.

**`TranscripcionConversacion`** — tabla nueva, pero **solo se escribe cuando algo salió mal**: la conversación terminó derivada (RF-6.1, RF-6.2) o hubo una excepción (RNF-2). Guarda el intercambio completo para poder reconstruir qué pasó. Las conversaciones que terminaron en un turno agendado no dejan transcripción.

```prisma
model TranscripcionConversacion {
  id             String   @id @default(uuid())
  barberiaId     String
  conversacionId String
  motivo         String   // derivacion | error
  mensajes       Json     // el intercambio completo, volcado desde Redis
  creadoEn       DateTime @default(now())

  @@index([barberiaId, creadoEn])  // las últimas conversaciones que fallaron
}
```

### Sobre los índices

Las dos consultas más calientes **ya están cubiertas sin agregar nada**, y conviene saberlo para no sumar índices redundantes:

- La búsqueda de disponibilidad hace `BloqueOcupado WHERE barberiaId = ? AND inicio BETWEEN ? AND ?`, y el `@@unique([barberiaId, inicio])` la sirve entera: el rango va sobre el segundo campo del índice compuesto.
- Los horarios de un servicio para un día hacen `WHERE servicioId = ? AND diaSemana = ?`, cubierto por el prefijo del `@@unique([servicioId, diaSemana, hora])`.

Lo que sí hacía falta agregar:

| Índice | Consulta | Por qué |
| :-- | :-- | :-- |
| `BloqueOcupado @@index([turnoId])` | `DELETE WHERE turnoId = ?` | Corre en **cada cancelación** sobre una tabla que crece con cada turno. Es el único que realmente importa. |
| `EventoAgente @@index([conversacionId, creadoEn])` | Reconstruir una conversación | Es el camino de diagnóstico por el que vas a entrar siempre. |
| `EventoAgente @@index([barberiaId, creadoEn])` | Latencia del período, purga | Sirve para medir RNF-1 y para borrar por barbería, lo que evita un tercer índice solo para la purga. |
| `TranscripcionConversacion @@index([barberiaId, creadoEn])` | Últimos fallos | El menos importante de los cuatro: esa tabla solo crece cuando algo sale mal. Es barato y lo dejo. |

`Turno @@index([clienteId, estado])` alcanza para RF-3.5 y RF-4.1 sin sumarle `inicio`: un cliente tiene pocos turnos, así que filtrar por fecha sobre ese puñado no cuesta nada.

**El historial vivo y la deduplicación no van a Postgres: van a Redis**, que ya está en el stack por BullMQ. Ver la decisión D5.

### Carga de los datos del piloto

Los horarios son **474 filas** de `HorarioServicio`: escribirlas a mano es inviable. `prisma/seed.ts` declara una agenda compacta por servicio, con rangos, y las expande:

```ts
const AGENDA_ESTANDAR = {
  'mar,mie,vie': ['09:20-12:00', '14:00-19:20'],
  jue:           ['09:20-11:20', '14:00-18:40'],
  sab:           ['09:20-14:40'],
};
```

Tres líneas → 63 filas. Las 24 líneas de los ocho servicios → 474 filas. Los dos extremos de cada rango son turnos válidos, porque la hora de cierre es el último turno que el barbero toma. La pausa del mediodía no se declara: es el hueco entre dos rangos. Un día que no figura es un día en que no se ofrece ese servicio, y así quedan representados el domingo y el lunes sin ningún campo booleano.

Tres validaciones que corren antes de escribir, y que hacen fallar el seed entero en vez de cargar datos malos:

- **Cada extremo cae en la grilla.** Un `09:30` en vez de `09:20` generaría horarios que no encastran con los demás y que el sistema ofrecería igual.
- **Ningún `nombreCorto` supera 24 caracteres**, el límite de una fila de lista de WhatsApp.
- **Ningún horario se repite** dentro de un servicio, que es lo que pasaría con dos rangos que se pisan.

Es idempotente: la barbería y los servicios se escriben con `upsert` —de ahí la restricción `@@unique([barberiaId, nombre])`— y los horarios se borran y se regeneran enteros, porque son datos derivados de la declaración y reconciliarlos uno por uno no aportaría nada.

Los tres números de teléfono se pasan por variables de entorno y no van al repositorio: el de administrador es el teléfono personal del barbero.

**El seed es monotenant a propósito**, aunque el schema no lo sea. Hoy carga una sola barbería, la del piloto. Cuando aparezca la segunda, o ya existe la spec 004 —el barbero edita sus servicios y horarios en un documento y un sync los vuelca a la base— y el seed deja de importar para configuración, o se separa en ese momento el cargador de la declaración. Diferirlo no cuesta nada: no hay datos que migrar ni nada escrito que haya que rehacer.

Durante el piloto, el único camino para cambiar un precio o un horario es editar el seed y volver a correrlo. Eso sale gratis del `upsert` y es seguro con turnos ya agendados, porque `HorarioServicio` dice cuándo se puede empezar a reservar mientras que `Turno` y `BloqueOcupado` son lo ya comprometido, y no hay relación entre ellos.

Dos límites conocidos, aceptados mientras dure el piloto: sacar un servicio de la declaración no lo da de baja en la base (se desactiva a mano), y a partir de la 004 el seed sirve solo para dar de alta una barbería nueva —correrlo sobre una cuyo barbero ya editó su documento revertiría sus cambios en silencio.

### Lo que van a necesitar las otras specs

Se diseña una sola vez para no encadenar migraciones. Ya quedan incluidos arriba:

- **001b (deuda y canal del barbero):** `Barberia.telefonoAdmin` y `pctPenalidadNoShow` ya están; `Turno.estado` ya contempla `no_asistido` y `Turno.montoPenalidad` existe. Falta solo una tabla `Deuda (clienteId, turnoId, monto, origen, saldadaEn)`, que no se crea ahora porque en la 001 ninguna deuda puede saldarse y quedaría muerta.
- **006 (recordatorios):** `Turno.recordatorioJobId String?` y `recordatorioEnviadoEn DateTime?`. Se agregan **ahora**, aunque no se usen: son dos columnas nullable y evitan una migración sobre una tabla con datos reales.
- **003 (Calendar):** cuando un cliente da su nombre después de que el turno ya se escribió en el calendario, hay que actualizar el título del evento. Es un caso que la 003 tiene que contemplar y que nace de que el nombre se pide después de confirmar (RF-1.2). `Turno.googleEventId` ya existe. `BloqueOcupado.turnoId` es nullable y `origen` distingue `turno` de `calendar` justamente para que los eventos de Fresha y los bloqueos del barbero ocupen bloques sin ser turnos. `Barberia.googleRefreshToken String?` y `googleCalendarId String?` **los agrega la 003**, no esta spec: hoy nadie los escribiría ni los leería, y su forma depende de cómo resulte el flujo OAuth. Es la excepción al criterio de adelantar columnas nullable, porque acá el campo no está definido todavía.
- **005 (Chatwoot):** no necesita nada del schema. Es un espejo: un módulo que empuja cada mensaje entrante y saliente a su canal de API, sin tocar el dominio. La topología está fijada en D17 y en `restricciones-whatsapp.md`.
- **004 (documento de servicios):** `Servicio.orden` y `activo` alcanzan; el sync desactiva en vez de borrar, para no romper turnos históricos. Es la spec que reemplaza al seed como vía de cambio y la que resuelve tanto el cambio de precios del piloto como la configuración de cada barbería nueva, porque es por tenant desde el diseño. Tiene que contemplar negarse a que el seed pise datos ya editados por el barbero.

---

## 3. Algoritmo de disponibilidad

Cubre RF-2.3, RF-2.5 a RF-2.13.

```
función horariosOfrecibles(barberia, servicio, preferencia, ahora):

    si no hay servicios activos en barberia:
        devolver NEGOCIO_SIN_CONFIGURAR                      # RF-2.14

    tz      = barberia.zonaHoraria
    desde   = ahora + barberia.anticipacionMinimaMin         # 1 h
    hasta   = ahora + barberia.ventanaReservaDias            # 14 días
    tamBloq = barberia.bloqueMinutos                         # 40

    ocupados = BloqueOcupado.inicio  donde barberiaId y inicio entre desde y hasta+margen
               → cargar en un Set                            # una sola consulta

    candidatos = []
    para cada fecha F entre desde y hasta, en tz:
        horarios = HorarioServicio de servicio donde diaSemana = diaDeLaSemana(F, tz)
        si horarios está vacío:
            continuar                                        # no trabaja, o no hace ese servicio ese día

        para cada h en horarios:                             # RF-2.5, RF-2.8
            inicio = aUtc(F + h, tz)
            si inicio < desde o inicio > hasta: continuar

            bloques = bloquesQueOcupa(inicio, servicio.bloques, tamBloq)
            si algún b de bloques está en ocupados: continuar # RF-2.7, RF-2.9

            candidatos.push(inicio)

    si candidatos está vacío:
        devolver AGENDA_LLENA                                # RF-2.13 → deriva

    si la preferencia fija dia, franja u hora:
        ordenar candidatos por distancia a preferencia       # RF-2.11, RF-2.12
        devolver primeros maxOfrecidos                       # RF-2.3
    si no:
        devolver maxOfrecidos repartidos a lo largo del dia  # RF-2.16
```

**La ocupación "hacia atrás" no necesita lógica propia.** Sale sola de chequear *todos* los bloques del servicio y no solo el primero: una tintura de las 09:20 pide `{09:20, 10:00}`, y si un corte ocupa las 10:00, ese candidato se descarta. El ejemplo de RF-2.7 es exactamente este caso.

**Zona horaria.** La base guarda UTC (regla de `AGENTS.md`); `HorarioServicio.hora` guarda hora local porque es lo que declara el barbero y no se mueve si cambia el offset. Toda conversión pasa por `src/domain/time.ts`.

**Quién interpreta "el sábado tipo 5" (RF-2.15).** Claude, no el backend. El system prompt lleva la fecha y hora actual en la zona de la barbería, y Claude devuelve `fecha_preferida: "2026-10-03"` y `franja: "tarde"`. El backend nunca parsea lenguaje natural; el modelo nunca hace aritmética de fechas. Cada uno hace lo que hace bien.

**La franja (`mañana`/`tarde`), pendiente de T36.** El límite entre las dos no se configura: **se deduce de la pausa del mediodía**, que es el hueco entre los dos tramos declarados de ese servicio en ese día (RF-2.5). Por eso no aparece como campo de `Barberia` ni como constante: ya está en los datos, y en una barbería que corte el mediodía en otro horario sale bien sin tocar nada. Dos cosas abiertas: el sábado del piloto no tiene pausa —de 09:20 a 14:40 seguido, con 12:40 y 13:20 declarados—, así que ese día no hay hueco del cual deducir el límite; y la franja son dos tramos mientras que el reparto de RF-2.16 son tres (temprano, mediodía, tarde), con los del mediodía existiendo de verdad el sábado. Se cierra en T36, con el ejecutor a la vista.

**Fuera de horario (RF-2.10).** No es un caso especial del algoritmo: si el cliente pide un domingo, `horarios` viene vacío todos los días pedidos y el ejecutor devuelve `DIA_SIN_ATENCION` junto con el horario vigente, que el compositor convierte en el mensaje.

---

## 4. Contrato de las herramientas de Claude

Reglas que valen para todas:

- **Claude nunca recibe ni envía `barberiaId` ni `clienteId`.** El backend los inyecta desde la conversación. Un cliente no puede tocar el turno de otro ni aunque el modelo lo intente.
- **Claude nunca escribe.** Devuelve nombre de función y argumentos; el ejecutor valida y ejecuta (principio 2).
- Todo ejecutor devuelve un resultado **tipado y discriminado**, nunca texto listo para enviar: el texto lo arma `compose.ts`.
- Argumentos inválidos no se ejecutan: se devuelve `ARGUMENTOS_INVALIDOS` y se cuenta como repregunta.

| Herramienta | Parámetros | Devuelve | Errores | Validación previa del backend | RF |
| :-- | :-- | :-- | :-- | :-- | :-- |
| `registrar_nombre` | `nombre: string` | `{ ok, nombre }` | `NOMBRE_INVALIDO` (vacío, solo dígitos, > 60) | Recorta y normaliza espacios. Se invoca cuando el cliente contesta el pedido posterior a la confirmación, o cuando pide cambiarlo | RF-1.2, RF-1.4, RF-1.5 |
| `listar_servicios` | `servicio_id?: string` | `{ servicios: […] }`; con `servicio_id`, solo ese | `NEGOCIO_SIN_CONFIGURAR`, `SERVICIO_INEXISTENTE` | Solo activos, ordenados por `orden`. Con un servicio puntual alimenta la respuesta de precio de RF-6.8; sin argumento, la lista completa de RF-2.2 y RF-6.9 | RF-2.2, RF-6.8, RF-6.9, RF-6.11 |
| `buscar_disponibilidad` | `servicio_id: string`, `fecha_preferida?: "YYYY-MM-DD"`, `franja?: "mañana"\|"tarde"`, `hora_preferida?: "HH:mm"` | `{ horarios: [{inicio, etiqueta}] }` (3-5, repartidos si no hay preferencia de hora) | `NEGOCIO_SIN_CONFIGURAR`, `DIA_SIN_ATENCION` (+ horario vigente), `AGENDA_LLENA`, `SERVICIO_INEXISTENTE` | Que el servicio pertenezca a la barbería y esté activo; que la fecha esté en la ventana | RF-2.3 a RF-2.15 |
| `preparar_turno` | `servicio_id: string`, `inicio: ISO8601`, `nombre_tercero?: string` | `{ resumen: {servicio, inicio, duracion, precio, direccion}, politica }` | `SLOT_NO_VALIDO` (no está en los horarios declarados), `SLOT_OCUPADO` (+ alternativas), `YA_TIENE_TURNO` (+ turno actual) | Revalida disponibilidad y guarda la propuesta con vencimiento | RF-3.1, RF-3.5, RF-3.7 |
| `confirmar_turno` | — | `{ ok, turno }` | `SIN_PROPUESTA`, `PROPUESTA_VENCIDA`, `SLOT_OCUPADO` (+ alternativas) | Exige propuesta vigente en la conversación | RF-3.2, RF-3.4, RF-3.6 |
| `consultar_turno` | — | `{ turno \| null }` | — | Solo el turno futuro activo del cliente | RF-4.1, RF-4.2 |
| `cancelar_turno` | `confirmado: boolean` | Con `false`: `{ requiere_confirmacion, hayPenalidad, monto }`. Con `true`: `{ ok, penalidadAplicada, monto }` | `SIN_TURNO`, `TURNO_YA_PASO` | Calcula la penalidad antes de mostrarla | RF-5.1 a RF-5.4 |
| `derivar_a_humano` | `motivo: string` | `{ ok }` | — | Marca la conversación, manda contacto y avisa al barbero | RF-6.1, RF-6.3, RF-6.4 |

**Por qué `preparar_turno` y `confirmar_turno` en vez de un solo `crear_turno`.** RF-3.6 dice que nada se crea sin confirmación explícita. Con una sola herramienta, ese requisito depende de que el modelo se porte bien. Partido en dos, es estructural: `confirmar_turno` falla si no hay una propuesta guardada, así que el modelo **no puede** agendar sin haber mostrado el resumen antes. El botón de confirmar mapea directo a `confirmar_turno` sin pasar por Claude.

**Cómo se garantiza la no-colisión (RF-2.9, prueba 2 del brief).** `confirmar_turno` abre una transacción, inserta el `Turno` e inserta un `BloqueOcupado` por cada bloque. El índice único `(barberiaId, inicio)` hace que la segunda reserva falle con violación de unicidad; el ejecutor captura ese error específico y devuelve `SLOT_OCUPADO` con alternativas. No hay ventana de carrera entre el chequeo y la escritura porque el chequeo *es* la escritura.

---

## 5. Contrato del webhook

Payloads de la Graph API `v21.0`. Los ejemplos están recortados a los campos que el backend usa.

### `GET /webhook/whatsapp` — verificación

Meta pega una sola vez, al cargar la URL en el panel.

```
GET /webhook/whatsapp?hub.mode=subscribe
                     &hub.verify_token=<el token configurado>
                     &hub.challenge=1158201444
```

Si `hub.mode` es `subscribe` y el token coincide con `env.whatsappVerifyToken`, responde `200` con el `challenge` **crudo, como texto plano**; devolverlo envuelto en JSON hace que Meta rechace la configuración. Si no coincide, `403`.

### `POST /webhook/whatsapp` — recepción

Orden de procesamiento:

1. **Firma.** Se verifica `X-Hub-Signature-256` (HMAC-SHA256 del body crudo con el app secret). Sin firma válida, `401` y no se procesa nada. Requiere capturar el body crudo con la opción `verify` de `express.json`, porque después de parsear ya no se puede recalcular. **Variable nueva: `WHATSAPP_APP_SECRET`**, a agregar en `.env.example` y `env.ts`.
2. **Enrutado del tenant.** `metadata.phone_number_id` → `Barberia.whatsappPhoneNumberId`. Si no matchea ninguna, se registra y se responde `200` (no es un error de Meta).
3. **Quién escribe (RF-6.12).** Si el remitente normalizado es el `telefonoAdmin` de esa barbería, el mensaje **no** entra al circuito del cliente: no se crea `Cliente` ni `Conversacion`, no se llama a Claude, y se responde que esa función todavía no está disponible. Sin este corte, el barbero que contesta un aviso de derivación terminaría con el agente ofreciéndole un turno. El tratamiento real de sus instrucciones es la 001b.
4. **Qué llega.** `value.messages[]` son mensajes; `value.statuses[]` son acuses de entrega y se ignoran.
5. **Guardar y encolar.** El mensaje se agrega al historial de la conversación en Redis y se encola un job por conversación. Nada de esto toca Postgres.
6. **Responder.** `200` siempre, en menos de un segundo, antes de llamar a Claude.

#### Mensaje de texto

```json
{
  "object": "whatsapp_business_account",
  "entry": [{
    "changes": [{
      "field": "messages",
      "value": {
        "messaging_product": "whatsapp",
        "metadata": {
          "display_phone_number": "5493410000000",
          "phone_number_id": "123456789012345"
        },
        "contacts": [{ "profile": { "name": "Mateo" }, "wa_id": "5493415551234" }],
        "messages": [{
          "from": "5493415551234",
          "id": "wamid.HBgNNTQ5MzQxNTU1MTIzNBUCABIYFjNBMEIy...",
          "timestamp": "1790000711",
          "type": "text",
          "text": { "body": "hola, quería sacar un turno para el sábado a la tarde" }
        }]
      }
    }]
  }]
}
```

| Campo | Para qué |
| :-- | :-- |
| `metadata.phone_number_id` | Resuelve la `Barberia`. |
| `messages[0].from` | Se normaliza y se compara contra `telefonoAdmin`; si no, identifica al `Cliente`. |
| `messages[0].id` | Clave de deduplicación en Redis. |
| `messages[0].text.body` | Al historial y a la cola. |
| `contacts[0].profile.name` | **No se usa.** Es el nombre del perfil de WhatsApp: puede ser un apodo o venir vacío. RF-1.1 exige preguntarlo. |

#### Respuesta de lista

```json
"messages": [{
  "from": "5493415551234",
  "id": "wamid.HBgNNTQ5...",
  "type": "interactive",
  "interactive": {
    "type": "list_reply",
    "list_reply": { "id": "srv:srv-a1", "title": "Corte de pelo", "description": "40 min · $17.000" }
  }
}]
```

El `id` lo escribimos nosotros al armar la lista. `shortcuts.ts` lo parte en prefijo y objeto, y resuelve sin pasar por Claude.

**Dos correcciones de T45 —decisiones del builder, 2026-11-04.** (1) Tocar una fila **pregunta el día y la hora** en vez de buscar disponibilidad: la fila dice qué quiere y no cuándo, y el servicio no se pierde porque el historial guarda el título que el cliente tocó. (2) **El par de botones de la cancelación se fue**, con sus dos ids: en WhatsApp un botón no vence y un "Sí, cancelar" viejo cancelaría el turno de hoy con un cargo del que nunca se le avisó. La cancelación se confirma por texto. Los motivos completos están en T45 de `tasks.md`.

**Y la lista no terminó queriendo decir dos cosas —T46, 2026-11-04.** T45 dejó anotado el riesgo: con la lista abierta para contestar precios, tocar una fila significaría "decime el precio de este". No pasa, porque el cuerpo del mensaje lleva **los ocho precios** (decisión del 2026-11-03): la lista no esconde ninguno, así que tocar una fila solo puede significar "quiero este". No hubo que agregar un prefijo `pre:<id>` ni tocar `shortcuts.ts`.

#### Respuesta de botón

```json
"interactive": {
  "type": "button_reply",
  "button_reply": { "id": "confirmar", "title": "Confirmar" }
}
```

Los `id` posibles son `confirmar`, `cambiar` y el sí/no de la cancelación: desde D18 **no hay botones de horario**, así que por acá no entra ningún instante. El horario elegido llega como texto y lo resuelve el ejecutor.

#### Acuse de entrega — se ignora

```json
"value": {
  "messaging_product": "whatsapp",
  "metadata": { "phone_number_id": "123456789012345" },
  "statuses": [{ "id": "wamid.HBgM...", "status": "delivered", "recipient_id": "5493415551234" }]
}
```

No trae `messages`. Si el parser no distingue, se procesan los acuses como si fueran mensajes del cliente y el agente termina contestándose a sí mismo.

#### Tipo no soportado

```json
"messages": [{ "type": "audio", "audio": { "id": "...", "mime_type": "audio/ogg; codecs=opus" } }]
```

Sin `text` ni `interactive`. Responde el mensaje de "por ahora solo por texto" y **no deriva**, según el caso límite de la spec.

### Comportamientos transversales

**Mensaje duplicado.** Antes de encolar se intenta crear en Redis la clave `msg:<id>` con `SET NX` y TTL de 48 horas. Si ya existe, es un reintento de Meta y se descarta. Si Redis se perdiera y se escapara un duplicado, el peor caso es una respuesta repetida: el turno doble lo sigue impidiendo el índice único de `BloqueOcupado` (D1).

**Mensajes seguidos del mismo cliente.** El worker toma un lock en Redis por `(barberiaId, clienteId)` antes de procesar. Si está tomado, el job reintenta con backoff. Cuando lo consigue, junta **todos** los mensajes no procesados de esa conversación en orden, los pasa juntos a Claude y responde una sola vez.

**Fallo interno (RNF-2).** El orquestador envuelve todo en un try/catch: ante cualquier excepción no prevista, manda un mensaje de disculpa y deriva (RF-6). Ningún mensaje del cliente queda sin respuesta.

---

## 6. Mensajes interactivos

Cubre RF-2.2, RF-2.3, RF-3.1, RF-6.3 y RNF-5. Límites tomados de `restricciones-whatsapp.md`.

| Momento | Tipo | Detalle |
| :-- | :-- | :-- |
| Saludo | **Texto** | Nunca un menú: RNF-5 lo prohíbe y ahí está el diferencial. Responde a lo que el cliente preguntó, sin pedirle datos antes (RF-1.1). |
| Elegir servicio | **Lista** + texto | 3 secciones por categoría, 8 filas. Título de fila = `nombreCorto` (≤ 24). Descripción = `"40 min · $17.000"` (≤ 72). El cuerpo del mensaje lleva los ocho con su precio: en una lista el precio vive detrás del botón y el que no toca no ve ninguno. |
| Elegir horario | **Texto** | De 3 a 5 horarios en el cuerpo del mensaje —hoy **3**: ver la nota de abajo—, con el día en relativo y **un renglón por día**, porque la tanda puede cruzar días. Repartidos a lo largo del día si el cliente no pidió hora (RF-2.16). Cierra con la salida abierta: *"si te viene mejor otro día u otro horario, decime y me fijo"*. |
| Confirmar | **Botones** | `"Confirmar"` y `"Ver otros horarios"` (18). |
| Confirmación final, política y pedido de nombre | **Texto** | Demasiado largo para caber en otra cosa. Si el cliente no tiene nombre registrado, la última línea se lo pide, aclarando que el turno ya quedó agendado (RF-1.2). |
| Cancelación con penalidad | **Botones** | `"Sí, cancelar"` y `"No, dejarlo"`. |
| Derivación | **Tarjeta de contacto** + texto | El contacto del barbero y una línea explicando. |

**El camino del precio (RF-6.8 a RF-6.11).** Una pregunta por el precio de un servicio concreto se responde en **texto**, no con la lista: el servicio ya quedó elegido por la propia pregunta. El mismo mensaje cierra ofreciendo el turno —*"¿Qué día y a qué hora te viene bien?"*, la frase del barbero—, así que la conversación entra directo al paso de los horarios salteándose la selección de servicio. Una pregunta por precios en general sí abre la lista, porque todavía no hay servicio, y cierra preguntando cuál le interesa. Si el cliente ignora la oferta o dice que no, no se repite: `Conversacion.turnoOfrecido` marca que ya se ofreció, el ejecutor no vuelve a agregar la pregunta y el prompt tampoco la propone (RF-6.10).

**Lo que faltaba no era el camino, era que corriera —T46, 2026-11-04.** El ejecutor ya aceptaba `servicio_id` desde T35, pero el prompt decía *"los precios de la lista de arriba"*, así que el modelo contestaba el precio de memoria en una `respuesta_directa` y el compositor —el único que escribe la oferta del día— no se llegaba a ejecutar. Es el mismo problema que tenía la ventana de reserva (RF-2.17). La corrección **no nombra la herramienta**, porque el prompt no nombra ninguna (T33) y la descripción de `listar_servicios` ya dice que es la única fuente de precios: lo único roto era que el prompt decía lo contrario.

**Y la tarea se partió en dos —decisión del builder, 2026-11-04.** T46 quedó con el camino del precio (RF-6.8, RF-6.9, RF-6.10), que se verifica con tests y con el simulador, y **T46b** con la política de derivación (RF-6.1, RF-6.1b, RF-6.11) y la ventana de reserva (RF-2.17), que son prompt y descripciones de herramientas y se verifican conversando. Los motivos están en `tasks.md`.

**La derivación quedó en dos niveles —T46b, 2026-11-04.** El prompt y la descripción de `derivar_a_humano` metían queja, insulto, pedido de hablar con una persona y servicio que no está en la misma frase, y la herramienta cerraba con *"o cualquier cosa que no mapee con certeza"*. Ahora: **dos** motivos inmediatos —pedir hablar con el barbero, y una queja que necesite su respuesta— y todo lo demás es último recurso, con el insulto y el servicio inexistente nombrados como lo que **no** deriva. El servicio que no existe lo contesta el modelo sin llamar a ninguna herramienta —dice que no se hace, nombra los que sí hay sin precios y ofrece la lista—, porque el ciclo ejecuta una función por mensaje y el texto compuesto reemplazaría lo que el modelo escribió. El tope de repreguntas **no** entró al prompt: es configuración de la barbería y lo aplica el código en T48.

**Y la ventana dejó de ser una cuenta del modelo (RF-2.17).** Los números se quedan en el prompt —leídos de `Barberia`— porque a *"¿hasta cuándo se puede reservar?"* no hay ejecutor al que llamar. Lo que cambió es que **no calcula él si un día entra**: el día que el cliente pida viaja igual a las herramientas y contesta el código, con el texto que T43 dejó. De paso T46b encontró que, sin alternativas cerca, el mensaje prometía *"te paso con el barbero"* y **nadie derivaba**: ahora dice la verdad y cierra con la salida abierta.

**El tope real es 3 y no 5 —decisión del builder, 2026-11-03.** `MAX_HORARIOS_OFRECIDOS` vale 3 y se queda ahí a propósito: un mensaje de botones acepta **3 opciones como máximo**, así que mientras el tope sea 3 volver a los botones es cambiar una constante, y subirlo a 5 cerraría esa puerta. El texto que escribe T43 aguanta 5 sin cambios —hay un test—, así que el día que se decida subirlo no hay nada más que hacer.

**Por qué los horarios van en texto y no en botones.** Con botones el techo son 3 opciones de 20 caracteres, y la conversación se vuelve un formulario de tres casilleros: si ninguno sirve, el cliente tiene que salirse del camino que le ofrecimos. En texto entran 5, se pueden repartir a lo largo del día y el mismo mensaje puede ofrecer y preguntar a la vez —*"para mañana tengo 10:00, 12:00 y 16:40; si te viene mejor otro día, decime"*—, que es el modo en que una persona contesta esto por WhatsApp. Es el diferencial de RNF-5 llevado hasta el final. Lo que se paga está en D18.

**Ninguno de los horarios le sirve (RF-2.4).** El cliente nunca queda atrapado: escribe "¿tenés algo más temprano?" o "¿y el jueves?", eso va a Claude como cualquier texto, y una nueva llamada a `buscar_disponibilidad` con otra preferencia devuelve la tanda siguiente. Elegir también es escribir: "las 10", "la primera", "11 y veinte". El modelo elige de la lista que se acaba de ofrecer y el backend valida contra `Conversacion.horariosOfrecidos` antes de preparar nada; lo que no esté ahí se trata como propuesta vencida y se revalida disponibilidad. Es la misma validación que tenía el `id` del botón, con la entrada en texto.

**La respuesta escrita siempre vale.** El `id` de cada botón y fila codifica la acción y el objeto (`srv:<uuid>`, `confirmar`, `cambiar`; los tres únicos que quedaron, ver T45). Cuando llega una respuesta interactiva, `shortcuts.ts` la resuelve directo contra ese id: es determinista, no cuesta una llamada a Claude y no puede malinterpretarse. Cuando llega texto, va a Claude como cualquier otro mensaje. **Los dos caminos terminan en el mismo ejecutor**, así que nunca hay una función que solo se pueda alcanzar tocando un botón.

### Payloads de salida

Todos van al mismo endpoint, cambia el `type`:

```
POST https://graph.facebook.com/v21.0/<phone_number_id>/messages
Authorization: Bearer <WHATSAPP_ACCESS_TOKEN>
```

**Texto**

```json
{
  "messaging_product": "whatsapp",
  "recipient_type": "individual",
  "to": "5493415551234",
  "type": "text",
  "text": { "preview_url": false, "body": "¡Hola! Soy el asistente de la barbería. ¿Cómo te llamás?" }
}
```

**Lista de servicios** — ocho filas sobre un máximo de diez, tres secciones. En `title` va `nombreCorto`, no `nombre`.

**El `body` no es la línea corta que se ve abajo —decisión del builder, 2026-11-03.** En una lista de WhatsApp el precio vive adentro de la fila, detrás del botón "Ver servicios", así que con un cuerpo de una línea el cliente que no toca nada no ve **ningún** precio. Y ese es el cliente del que nace el producto: el que hoy no entra al link de Fresha por desconfianza o por no entenderlo. Así que el `body` lleva los ocho servicios agrupados por categoría con precio y duración —el mismo texto que se manda cuando no hay lista— y la lista queda como atajo. Es el innegociable de que los botones y listas nunca sean la única vía (RNF-5). El ejemplo de abajo conserva el cuerpo corto porque muestra la **forma** del payload; el texto real lo arma `compose.ts` (T42).

```json
{
  "type": "interactive",
  "interactive": {
    "type": "list",
    "body": { "text": "Estos son los servicios. Tocá el que quieras:" },
    "action": {
      "button": "Ver servicios",
      "sections": [
        { "title": "Cortes de pelo", "rows": [
          { "id": "srv:srv-a1", "title": "Corte de pelo",          "description": "40 min · $17.000" },
          { "id": "srv:srv-a2", "title": "Corte de pelo a tijera", "description": "40 min · $17.000" },
          { "id": "srv:srv-a3", "title": "Corte + barba",          "description": "40 min · $19.000" }
        ]},
        { "title": "Emprolijamiento de barba", "rows": [
          { "id": "srv:srv-b1", "title": "Perfilado de barba", "description": "30 min · $11.000" },
          { "id": "srv:srv-b2", "title": "Afeitado de barba",  "description": "10 min · $8.000" }
        ]},
        { "title": "Tintura", "rows": [
          { "id": "srv:srv-c1", "title": "Global",                "description": "1 h 15 · $75.000 — incluye corte" },
          { "id": "srv:srv-c2", "title": "Mechas blancas/grises", "description": "1 h 15 · $60.000 — incluye corte" },
          { "id": "srv:srv-c3", "title": "Mechas rubias",         "description": "1 h 15 · $60.000 — incluye corte" }
        ]}
      ]
    }
  }
}
```

**Horarios** — texto plano (D18). Los instantes en UTC que corresponden a esas horas quedan guardados en `Conversacion.horariosOfrecidos`, no viajan en el mensaje.

```json
{
  "type": "text",
  "text": { "body": "Para el sábado tengo 09:20, 13:20 y 14:40. ¿Alguno te sirve? Si te viene mejor otro día u otro horario, decime y me fijo." }
}
```

**Confirmación**

```json
{
  "type": "interactive",
  "interactive": {
    "type": "button",
    "body": { "text": "Te resumo:

*Corte de pelo*
Sábado 3/10 a las 14:00 · 40 min
$17.000
Guayacán 2271, Funes

¿Confirmo?" },
    "action": { "buttons": [
      { "type": "reply", "reply": { "id": "confirmar", "title": "Confirmar" } },
      { "type": "reply", "reply": { "id": "cambiar",   "title": "Ver otros horarios" } }
    ]}
  }
}
```

**Derivación** — un texto de una línea, seguido de la tarjeta de contacto.

```json
{
  "to": "5493415551234",
  "type": "contacts",
  "contacts": [{
    "name": { "formatted_name": "Barberia.nombreBarbero", "first_name": "<su primera palabra>" },
    "phones": [{ "phone": "+5493411111111", "type": "CELL", "wa_id": "5493411111111" }]
  }]
}
```

La respuesta de cualquiera de estos trae el `wamid` del mensaje enviado.

**Dos correcciones de T44 —decisiones del builder, 2026-11-04.** (1) El `wamid` **no** se guarda junto al `EventoAgente`: esa tabla no tiene columna y nada de la spec 001 lo lee —sirve para rastrear un mensaje con el soporte de Meta y para los acuses de entrega, que son de la 006—, así que va al log y la columna queda anotada. (2) De los cuatro payloads de arriba salen **tres**: la tarjeta de contacto necesita el nombre del barbero y ninguna columna lo tiene, así que se arma en T47, que es la que la usa. Los motivos completos están en T44 y T47 de `tasks.md`.

**Y la tarjeta salió en T47, con dos cambios sobre lo de arriba —decisiones del builder, 2026-11-05.** (1) **El nombre vive en la base**: `Barberia.nombreBarbero`, por entorno en el seed como los tres teléfonos, y opcional —si falta, la tarjeta dice el nombre del local, porque una barbería mal cargada tiene que poder derivar igual—. (2) **El orden es el inverso**: primero el texto y después la tarjeta. Un payload `contacts` no tiene cuerpo, así que son dos envíos; si la tarjeta fuera primero y el texto fallara, el cliente recibiría un contacto sin explicación, y el texto lleva el número escrito igual (RNF-5). La tarjeta va best-effort por lo mismo. El **aviso al barbero** (RF-6.4) es el primer mensaje a alguien que no escribió primero: fuera de la ventana de 24 h Meta exige plantilla y devuelve `131047`, así que también es best-effort y en el piloto puede no llegar —la plantilla es de la 006—. Los motivos completos están en T47 de `tasks.md`.

**Validación del horario elegido.** El horario que el cliente escribe —"las 10", "la primera", "11 y veinte"— lo resuelve Claude contra la lista que se le acaba de ofrecer, y el ejecutor lo coteja contra `Conversacion.horariosOfrecidos` antes de preparar nada. Un instante que no esté ahí se trata como propuesta vencida y se revalida disponibilidad: es el caso límite del cliente que contesta tarde, y también el candado contra un horario inventado por el modelo. Los ids que sí siguen viniendo de un botón (`srv:<uuid>`, `confirmar`, `cambiar`) se validan igual, contra el catálogo y contra la propuesta vigente.

---

## 7. Decisiones técnicas

| # | Decisión | Por qué | Alternativa descartada |
| :-- | :-- | :-- | :-- |
| D1 | **Tabla `BloqueOcupado` con índice único** por barbería e inicio de bloque | Convierte la no-colisión en una garantía de la base, no en una validación que se puede olvidar. Sirve igual para la ocupación externa de la 003. | Índice único sobre `Turno(barberiaId, inicio)`: no detecta el solapamiento de un servicio de 2 bloques con el turno siguiente. También se evaluó una restricción `EXCLUDE` con `tstzrange`, más elegante en Postgres puro, pero Prisma no la modela y obliga a migraciones a mano. |
| D2 | **Horarios declarados en tabla**, no calculados desde apertura y cierre | Es lo que pide RF-2.5 y lo que hace que las excepciones del barbero entren sin código especial. | Calcularlos desde apertura, cierre y duración: no representa ni la pausa del mediodía ni el afeitado extra del sábado sin casos particulares. |
| D3 | **`preparar_turno` + `confirmar_turno`** | Hace estructural el "nada sin confirmación" de RF-3.6 en vez de depender del prompt. | Un solo `crear_turno`: una alucinación del modelo agenda un turno real. |
| D4 | **Procesamiento asíncrono** con respuesta 200 inmediata | Meta reintenta si no recibe 200 rápido, y una llamada a Claude tarda segundos. Sin esto, cada mensaje lento se duplica. | Procesar sincrónico dentro del request: más simple, pero genera duplicados bajo la latencia real del modelo. |
| D5 | **Historial vivo y deduplicación en Redis con TTL; en Postgres solo las decisiones** | El historial se lee en cada mensaje, solo hacen falta los últimos diez y no sirve después: es el caso de uso textual de Redis. Para la dedup alcanza una clave propia con TTL, porque los reintentos de Meta ocurren en minutos. Y si alguna vez se escapa un duplicado el daño es un mensaje repetido, no un turno doble: eso lo sigue impidiendo el índice único de D1. Guardar el contenido de todas las conversaciones sería acumular datos personales de terceros sin que aporten a depurar. | Guardar todos los mensajes en Postgres con borrado a los 90 días: más simple, pero acumula chats que nunca se van a leer. También se descartó el `jobId` de BullMQ para la dedup, porque su ventana depende de `removeOnComplete` y se pierde al purgar. |
| D5b | **TTL por inactividad (48 h), no por fecha del turno** | Quien reserva para dentro de 14 días no necesita que su charla viva dos semanas, y quien solo pregunta un precio no tiene turno al cual anclar el vencimiento. Además, a las 24 h sin mensaje del cliente ya no se le puede escribir libremente (ventana de Meta): esa conversación terminó de hecho. | Vencer el historial cuando pasa el turno: no aplica a las conversaciones sin turno y retiene de más las que sí lo tienen. |
| D5c | **El estado de la conversación sí va a Postgres** | Derivación, propuesta pendiente y contador de repreguntas son chicos pero no se pueden perder: si Redis se reinicia, un cliente derivado vuelve a recibir respuestas del agente, justo lo que RF-6.5 prohíbe. | Meter también el estado en Redis: ahorra una tabla y rompe un requisito. |
| D6 | **Respuestas de botón sin pasar por Claude** | Determinista, instantáneo y más barato en las decisiones que ya son inequívocas: elegir servicio de la lista, confirmar o cambiar, y el sí/no de una cancelación con penalidad. Desde D18 no alcanza a los horarios, así que cubre menos camino que antes. | Mandar todo a Claude: gasto y riesgo de error donde no hay nada que interpretar. |
| D7 | **Claude interpreta fechas, el backend hace la aritmética** | Cada parte hace lo que hace bien. Un parser propio de "el sábado tipo 5" sería frágil; un modelo calculando offsets de zona, impredecible. | Parsear lenguaje natural en el backend, o dejar que el modelo devuelva el timestamp final ya convertido. |
| D8 | **Sumar `luxon`** como única dependencia nueva de producción | Aritmética de fechas en zona nombrada. `AGENTS.md` exige justificar dependencias: el `Intl` nativo permite formatear pero no operar cómodamente, y la conversión a mano es la fuente clásica de bugs de agenda. | `date-fns-tz` (equivalente, API de zonas menos directa) y `Intl` pelado (verboso y propenso a error). |
| D9 | **Lock por conversación en Redis**, no global | Dos clientes distintos se atienden en paralelo; el mismo cliente, en orden. Redis ya está en el stack por BullMQ, no suma infraestructura. | Lock global (serializa toda la barbería) o ninguno (dos respuestas encimadas al mismo cliente). |
| D10 | **La derivación se levanta de forma perezosa** | No hace falta un job programado: al llegar un mensaje se compara `derivadaHasta` con el momento actual. Menos piezas móviles. | Un job de BullMQ por derivación: infraestructura extra para algo que solo importa cuando el cliente vuelve a escribir. |
| D11 | **Campo `nombreCorto` en `Servicio`** | *"Perfilado y arreglo de barba"* tiene 28 caracteres y el límite de una fila de lista es 24: sin este campo, ese servicio no se puede mostrar. | Truncar en tiempo de ejecución: produce *"Perfilado y arreglo de b…"*, que se lee mal y no lo controla el barbero. |
| D12 | **Normalizar todo número de teléfono al guardarlo y al buscarlo** | En Argentina y México, el `9` que sigue al código de país puede aparecer o no según el campo y el contexto, así que el mismo teléfono llega con dos representaciones distintas. Si `Cliente.telefono` se guarda crudo y después se compara contra un `telefonoAdmin` cargado a mano, el barbero deja de ser reconocido como administrador (rompe RF-6.12) o un cliente conocido entra como nuevo y se le vuelve a pedir el nombre (rompe RF-1.2). Una única función canónica, aplicada en los dos lados, lo evita. | Guardar el número tal como viene: anda perfecto con el número de prueba y falla con el del barbero, que es el peor momento para descubrirlo. |
| D13 | **Dos colas separadas: la bandeja y los recordatorios**, compartiendo solo la conexión a Redis | Corren en procesos distintos (la bandeja dentro del web, los recordatorios aparte); los jobs no se parecen —uno se procesa en segundos, el otro se programa con `delay` para dentro de días—, piden políticas de reintento y concurrencia opuestas, y una tanda de recordatorios atrasados no tiene que demorar la respuesta a alguien que está escribiendo en ese momento. | Una sola cola para todo: un único worker consumiría las dos cosas y se pierde la separación de procesos, además de atar la concurrencia de las dos cargas. |
| D14 | **`lock.ts` e `historial.ts` viven en `src/conversation/`, no en `src/db/`** | No son conexiones: son lógica de conversación que casualmente se guarda en Redis. `src/db/` contiene cómo nos conectamos (`prisma.ts`, `redis.ts`) y nada más; si mañana el historial cambiara de motor, el archivo no cambiaría de carpeta. | Agrupar todo lo que toca Redis en `src/db/`: mezcla la conexión con lo que se guarda y contradice el "un módulo por responsabilidad" de `AGENTS.md`. |
| D15 | **Sumar `zod` para validar las variables de entorno** | Hoy `env.ts` devuelve `''` cuando falta una variable, así que un despliegue sin `ANTHROPIC_API_KEY` arranca bien y falla recién cuando el primer cliente escribe un sábado a la tarde. Con un esquema, el proceso no levanta y el error dice exactamente qué falta. `AGENTS.md` exige justificar cada dependencia nueva: esta es la justificación. De paso queda disponible para validar los argumentos que devuelve Claude antes de ejecutar una herramienta, que es el otro borde donde entran datos sin tipar. | Validar a mano con un `if` por variable: funciona, pero es código repetido que nadie actualiza al sumar la variable número doce, y no da tipos derivados del esquema. |
| D16 | **Un simulador local como vía de entrada paralela al webhook** | Entra por el mismo borde que el webhook y el orquestador no sabe de dónde vino el mensaje, así que no duplica nada. Resuelve tres cosas de una: permite construir el sistema entero sin tener el número de WhatsApp provisionado, hace medible RF-6.7 —correr 30 mensajes de evaluación por WhatsApp real sería lento, caro y dependiente de que alguien conteste— y deja ver la salida exacta de cada mensaje interactivo, con el largo de cada botón y fila, que en el teléfono no se puede inspeccionar. | Esperar al número de prueba de Meta y desarrollar todo contra él: bloquea el arranque, encarece cada iteración y deja la suite de evaluación sin forma práctica de correrse. |
| D18 | **Los horarios se ofrecen en texto, no con botones** | Con botones el techo son 3 opciones de 20 caracteres y el cliente queda frente a un formulario de tres casilleros. En texto entran de 3 a 5, se reparten a lo largo del día (RF-2.16) y el mismo mensaje ofrece y pregunta a la vez, que es como contesta una persona. Lo que se paga: cada elección de horario pasa por Claude, así que se pierde el camino instantáneo de D6 justo en el paso más frecuente —más latencia y más tokens— y aparece el problema de resolver "las 10" a un instante exacto, que se contiene validando contra `Conversacion.horariosOfrecidos`. El riesgo se mide en T51, con la diferencia de que ahí ya no queda la red de "ampliar los atajos por botón". | Botones de hasta 3 horarios (lo que decía RF-2.3 hasta el 2026-10-11): determinista y rápido, pero convierte la conversación en un menú y obliga a salirse del camino ofrecido cuando ninguna de las tres opciones sirve. Decidido con el builder; los botones de servicio, confirmación y cancelación quedan en pie y se revisan cuando se llegue a esos mensajes. |
| D17 | **Nuestro backend recibe el webhook de Meta; Chatwoot va detrás, como espejo** | Meta admite un solo webhook por aplicación, así que uno de los dos tiene que estar adelante. Con Chatwoot adelante se pierden, muy probablemente, los mensajes interactivos —listas, botones y tarjeta de contacto, de los que depende toda la experiencia de la 001—, entra al camino crítico de RNF-1 y RNF-2, y pasa a ser el intermediario que el brief excluye. Como espejo, el impacto es un módulo nuevo y una llamada no bloqueante; el dominio, el orquestador y los ejecutores no se enteran. | Chatwoot adelante con nuestro backend como bot suyo: daría la bandeja gratis, pero al precio de la interfaz conversacional que define el producto. |

---

## 8. Estrategia de tests

Primero hay que montar lo que no existe (principio 8 de la constitución): **vitest**, **eslint** y **prettier** como dependencias de desarrollo, más los scripts `test`, `test:watch` y `lint` en `package.json`. Esto va antes de la primera línea de la 001, y `AGENTS.md` se actualiza para sacar los dos "todavía no configurado".

### Unitarios — la mayor parte
Sin base ni red. `src/domain/` está diseñado como funciones puras justamente para esto.

| Qué | Casos | RF |
| :-- | :-- | :-- |
| `availability.ts` | Día sin atención; pausa del mediodía; ventana de 14 días; anticipación de 1 h; agenda llena; el afeitado del sábado 15:20; tintura descartada porque el bloque siguiente está tomado; **tintura de las 09:20 descartada por un corte a las 10:00** (el caso de RF-2.7); un pedido sin hora devuelve horarios repartidos y no tres seguidos de la mañana (RF-2.16) | RF-2.3, RF-2.5 a RF-2.13, RF-2.16 |
| `blocks.ts` | 1 bloque, 2 bloques, bloque que cruza el corte del mediodía | RF-2.6, RF-2.7 |
| `policy.ts` | Cancelación a 4 h y 1 minuto (sin cargo); a 3 h 59 (50 %); cálculo del monto sobre cada precio | RF-5.1 a RF-5.3 |
| `time.ts` | Ida y vuelta local↔UTC; cambio de día por el offset | RF-2.15 |
| `compose.ts` | **Ningún título de fila supera 24 caracteres ni ningún botón 20, para los ocho servicios reales** | RNF-5 |
| Registro de eventos | Todo ciclo deja exactamente un `EventoAgente`, incluso cuando Claude responde sin llamar ninguna función | RNF-6 |
| `telefono.ts` | Las dos formas del mismo número argentino, con y sin el `9`, dan la misma forma canónica; el barbero se reconoce como administrador escrito de cualquiera de las dos maneras | RF-1.2, RF-6.12 |
| `lock.ts` | Dos tomas simultáneas: solo una gana. Liberar con un token ajeno no borra el lock del otro. Vencido el TTL, se puede volver a tomar | Caso límite de mensajes seguidos |

Ese último test es el que impide que el bug de `nombreCorto` vuelva por la puerta de atrás cuando el barbero agregue un servicio con nombre largo.

### Integración — Postgres real
Base de prueba efímera, Prisma real, Claude y WhatsApp simulados.

- Webhook completo: firma inválida → 401; firma válida → 200 en menos de un segundo.
- Mismo `waMessageId` dos veces → un solo procesamiento.
- Dos mensajes seguidos del mismo cliente → una sola respuesta con ambos en contexto.
- **Dos `confirmar_turno` concurrentes sobre el mismo horario → uno crea, el otro recibe `SLOT_OCUPADO`** (prueba 2 del brief; es el test que valida D1).
- Cancelación tardía → turno con penalidad aplicada y monto (prueba 4 del brief).
- Barbería sin servicios → `NEGOCIO_SIN_CONFIGURAR` y aviso al barbero (prueba 10).
- Pregunta por el precio de un corte → responde el precio y ofrece el turno en el mismo mensaje, sin pedir nombre ni mostrar la lista de servicios (RF-6.8, RF-1.1).
- **Sesión vencida:** un cliente con `repreguntas` en el tope y `turnoOfrecido = true` cuyo historial de Redis expiró vuelve a arrancar en cero y es atendido con normalidad; su `derivadaHasta`, en cambio, no se toca (RF-6.2, RF-6.5, RF-6.10).
- Derivación → conversación marcada, sin efectos sobre la agenda (prueba 7); a las 12 h se levanta sola.

### Evaluación del modelo — aparte de los tests
RF-6.7 y la prueba 6 del brief piden 90 % de mapeo correcto sobre 30+ mensajes reales, 10 de ellos escritos como los escribiría un cliente mayor. Eso **no es un test unitario**: llama a la API de verdad, cuesta plata y no es determinista. Se corre con el simulador en modo lote (`npm run simular -- --lote`), a mano, cuando cambia el prompt o las herramientas, y reporta el porcentaje y los casos fallados. No bloquea el CI; sí bloquea el lanzamiento.

### Manual
Lo que ninguna prueba automática cubre: el recorrido completo por WhatsApp real con una persona ajena al desarrollo, cronometrado contra los 2 minutos del objetivo, y la validación de los textos con el barbero. Los dos están en los criterios de finalización de la spec.

---

## 9. RF y RNF que este plan no cubre del todo

Honestamente, no todo queda garantizado por el diseño:

- **RF-6.7 (90 % de mapeo).** El plan construye el arnés de medición, pero alcanzar el umbral es empírico: depende del prompt y del modelo, y puede requerir varias iteraciones. Si no se llega, la salida no es relajar el número sino ampliar los atajos por botón, que no fallan.
- **RNF-1 (respuesta en menos de 10 s).** Depende de la latencia de Claude, que no controlamos. El plan la hace medible (`EventoAgente.latenciaMs` en cada ciclo, separable por `origen` y con los turnos de `respuesta_directa` incluidos) y la reduce donde puede (D6: los botones no llaman al modelo), pero no la garantiza. Desde D18 el atajo cubre menos: elegir un horario, que es el paso más frecuente, pasa por Claude.
- **RF-2.14, el aviso al barbero.** El envío está resuelto porque `telefonoAdmin` existe desde el día uno, pero el barbero todavía no tiene forma de responder: eso es la 001b.
- **Purga de `EventoAgente` y `TranscripcionConversacion`.** El plazo está decidido —90 días— pero el borrado no se implementa acá, por volumen. Es deuda consciente: si el piloto se extiende más de un año sin que nadie la escriba, esas tablas crecen sin techo.
- **RNF-7 (exportación).** Queda cubierta por un script de línea de comandos, no por algo que el barbero pueda usar solo. Para el piloto alcanza, porque el builder lo corre a pedido; si se vende a más barberías hay que revisarlo.

Ningún otro RF ni RNF de la spec queda sin sección que lo cubra.

---

## 10. Orden de implementación sugerido

1. Herramientas de desarrollo (vitest, eslint, prettier) y el esquema zod de `env.ts`.
2. Schema completo y migración, con la carga de los datos del piloto desde `datos-barberia.md`.
3. `src/domain/` con sus tests unitarios. Es el corazón y no depende de nada externo.
4. Webhook: firma, parseo, persistencia, 200 inmediato. Se verifica mandando payloads de ejemplo con `curl`, sin necesidad de Meta.
5. Cola, lock y orquestador, con un agente falso que siempre devuelve la misma función.
6. **Simulador en modo interactivo.** Desde acá hasta el paso 9 no hace falta ni número ni túnel.
7. Claude real: herramientas, prompt, ejecutores.
8. Mensajes interactivos y atajos, verificados contra la salida del simulador.
9. Derivación.
10. Suite de evaluación en modo lote.
11. Número de prueba de Meta, túnel y prueba manual de punta a punta en el teléfono.

Los pasos 3 y 4 son independientes y se pueden hacer en cualquier orden. El paso 4 es el único que necesita el túnel antes del 11, y solo si se quiere ver un webhook real de Meta; con el simulador se puede diferir.
