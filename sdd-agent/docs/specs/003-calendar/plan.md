# Plan técnico — Spec 003 (Google Calendar: espejo y ocupación externa)

Estado: borrador del **2026-11-29** · Spec: `spec.md` · Plan base: `../001-turnos-mvp/plan.md` · Constitución: `../../constitution.md`

Este plan se puede escribir porque **D3 está cerrada** (spec, §9 y anexo I): el backend entra con una **cuenta de servicio** a un calendario que el barbero le compartió. Medido contra la API el 2026-11-29, 14 de 14 pasos. Todo lo que sigue asume eso, y la sección 3 dice qué cambia si algún día hay que volver al camino OAuth.

Las decisiones técnicas de este plan se numeran **desde D8**, porque la spec ya usó D1 a D7.

---

## 1. Estructura de módulos

Archivos nuevos, todos en `src/calendar/`:

| Archivo | Qué hace | Toca red o base |
| --- | --- | --- |
| `google.client.ts` | **Reemplaza el stub.** Autenticación con la cuenta de servicio y cuatro llamadas finas: listar, crear, actualizar y borrar eventos. El único archivo que importa `googleapis`. | red |
| `evento.ts` | Traduce un evento de Google a un intervalo ocupado, o lo descarta. Acá viven RF-3.4, RF-3.8 y RF-3.9. **Función pura.** | no |
| `espejo.ts` | Traduce un turno a un cuerpo de evento: título, descripción, color, marca propia. **Función pura.** | no |
| `sincronizar.ts` | La lectura completa: leer la ventana, calcular bloques, reemplazar filas, detectar colisiones. | las dos |
| `cola.ts` + `worker.ts` | La cola del calendario: los reintentos de escritura (RF-2.6) y la relectura periódica (RF-6.1). | las dos |

Y uno en el dominio:

| Archivo | Qué hace |
| --- | --- |
| `src/domain/ocupacion-externa.ts` | **El corazón del plan**: de intervalos a instantes de bloque de la grilla de esta barbería. Pura, sin Prisma ni red, como `availability.ts`. |

Y uno en configuración: `src/config/env.google.ts`, con el patrón de `env.db.ts` y `env.redis.ts`.

Lo que se **toca** de lo que ya existe: `prisma/schema.prisma` (sección 2), `src/config/env.ts` (saca tres variables que sobran, sección 3), `src/agent/executors/confirmar-turno.ts` (RF-2.1 y RF-6.2), `registrar-nombre.ts` (RF-2.3), `cancelar-turno.ts` (RF-2.4), `src/index.ts` (levanta el worker) y `.env.example`.

Lo que **no se toca, y es el punto**: `src/domain/availability.ts`, `blocks.ts` y `preparar-turno.ts`. Ni una línea. La spec lo explica: los dos lugares que consultan ocupación leen `BloqueOcupado` sin mirar `turnoId` ni `origen`.

**Enmienda del 2026-12-01: `src/domain/time.ts` también se toca, y no estaba en ninguna de las dos listas.** C9 le agregó `comienzoDelDia(fecha, zona)`, que es con lo que se arma el intervalo de un evento de día completo. Tenía que ir ahí y no en `evento.ts` porque D8 de la 001 dice que la aritmética con zona nombrada vive en un solo archivo, y hay un test del repo que lo hace cumplir. No cambió ninguna función existente: es una función nueva al lado de `aUtc`, y la diferencia entre las dos está medida y documentada en el módulo.

**Enmienda del 2026-11-30: `buscar-disponibilidad.ts` salió de esa lista.** Estaba ahí por error mío y lo descubrió el `tasks.md`: RF-4.3 pide contestar distinto cuando el día que el cliente pidió quedó sin lugar, y hoy eso no pasa —ver el hallazgo en `tasks.md` y la tarea C13b—. El cambio es de **texto y no de cálculo**: se agrega un campo a la salida del ejecutor, con el patrón de `franjaVacia`, y su frase en `compose.ts`. **La afirmación grande sigue en pie y es la que importa: ningún cálculo de disponibilidad cambia**, `availability.ts` queda intacto y la ocupación externa entra por la puerta que la fase 1 de la 001 ya dejó abierta.

---

## 2. Modelo de datos

### `Barberia` — hoy no tiene **ningún** campo de calendario

```prisma
// Spec 003. Nada hardcodeado: RNF-3.
googleCalendarEscritura    String?  // donde el agente escribe: el que Fresha IMPORTA
googleCalendariosLectura   String[] @default([]) // de dónde lee: el de Fresha, y los que el barbero use
sincronizacionSegundos     Int      @default(120)
ventanaSincronizacionDias  Int      @default(15)
tiposEventoQueOcupan       String[] @default(["default", "outOfOffice", "focusTime"])
```

`tiposEventoQueOcupan` es una columna y no una constante **porque Google agrega tipos de evento** y el día que agregue uno nuevo no queremos un deploy: queremos un `UPDATE`. El valor por omisión deja afuera `birthday`, `workingLocation` y `fromGmail`, que es RF-3.9 — el defecto que cerraba la barbería el día del cumpleaños de un contacto.

`ventanaSincronizacionDias` arranca en 15 y no en 14: tiene que cubrir la ventana de reserva **más el margen asimétrico** que pide `rangoDeOcupacion`, y un día de más es gratis. Que la ventana sincronizada nunca sea menor que la que consulta la disponibilidad es un invariante y va a tener su test.

### `Servicio` — el color de RF-2.8

```prisma
colorId String? // id del evento en la paleta de Google; null = sin color
```

### `BloqueOcupado` — **no cambia**

Las dos columnas que esta spec necesita ya están puestas desde la fase 1 de la 001: `turnoId String?` y `origen String @default("turno")`. Y el `@@unique([barberiaId, inicio])` es el que hace imposible la doble venta.

### `ColisionCalendario` — nueva, y la sección 11 explica por qué hace falta

```prisma
model ColisionCalendario {
  id         String   @id @default(uuid())
  barberiaId String
  turnoId    String   // el turno propio que quedó en riesgo
  inicio     DateTime // el bloque en disputa, UTC
  detectadaEn DateTime @default(now())
  avisadaEn   DateTime? // null = el barbero todavía no se enteró

  barberia Barberia @relation(fields: [barberiaId], references: [id])
  turno    Turno    @relation(fields: [turnoId], references: [id], onDelete: Cascade)

  @@unique([turnoId, inicio]) // la misma colisión detectada en veinte relecturas es una fila
  @@index([barberiaId, avisadaEn]) // "qué le debo contar a este barbero"
}
```

El `@@unique` es lo que hace que RF-6.4 valga también para las colisiones: la relectura corre cada dos minutos y la colisión sigue ahí, pero la fila es una sola y `avisadaEn` no se pisa.

---

## 3. Autenticación y configuración

### Cómo entra el backend

Un JWT firmado con la clave de la cuenta de servicio, cambiado por un token de **3600 segundos** que la biblioteca renueva sola. No hay persona en el medio, no hay token por barbería, no hay nada que se venza a los siete días. Alcance: `https://www.googleapis.com/auth/calendar`.

### Cómo viaja la clave — **D8**

**D8. La clave viaja en dos variables de entorno, no en un archivo.** En Railway, Render o Fly no hay un disco donde dejar un JSON con confianza. Van `GOOGLE_SERVICE_ACCOUNT_EMAIL` y `GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY`, las dos leídas y validadas en `src/config/env.google.ts` con zod, nunca `process.env` suelto (AGENTS.md, sin excepciones).

**La trampa, y es la clásica:** la clave privada tiene saltos de línea literales y las variables de entorno los comen. Se guarda con los `\n` escapados y `env.google.ts` los desescapa. Y **valida la forma al arrancar** —que empiece con `-----BEGIN PRIVATE KEY-----` y tenga más de un renglón—, así que una clave pegada mal **falla al arrancar con un mensaje que lo dice**. Lo que no puede pasar es que el error aparezca recién en el primer `events.insert`, con un cliente esperando.

Las tres variables que hoy están en `src/config/env.ts` —`GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI`— son del camino OAuth que D3 descartó: **se sacan**, y `.env.example` se actualiza. Dejarlas sería dejar una puerta que nadie usa pero que el próximo que lea el archivo va a creer que es la vigente.

### Si algún día hay que volver a OAuth

Lo único que cambia es `google.client.ts` y `env.google.ts`. Nada más del plan depende del mecanismo: no hay token por barbería que guardar, no hay flujo de callback, no hay pantalla. Es el seguro que compra que los RF-1 estén escritos sin nombrar el mecanismo.

### Conectar una barbería

No hay pantalla y no hay código: el barbero comparte el calendario con la dirección de la cuenta de servicio dándole *"Hacer cambios en los eventos"*, y nosotros cargamos `Barberia.googleCalendarEscritura` y `googleCalendariosLectura` (sección 2). **Revocar es un clic suyo**, en su propia cuenta (RF-1.5), y aparece de nuestro lado como un 403 o un 404 sobre el calendario, que RF-1.4 ya cubre.

---

## 4. La lectura: de Google a `BloqueOcupado`

Va primero porque **es la que cierra el agujero de producción**. Hoy el agente no lee ningún calendario y el piloto tiene un cliente real: un turno vendido por Fresha se puede pisar ahora mismo. El espejo de la sección 5 es lo que distingue al producto; esto es lo que evita que dos personas se sienten en la misma silla.

### 4.1 Qué se le pide a Google

Una sola llamada, `events.list`, por barbería y por ciclo:

| Parámetro | Valor | Por qué |
| --- | --- | --- |
| `calendarId` | cada uno de `Barberia.googleCalendariosLectura` | **Explícito, nunca descubierto listando**: el calendario compartido no aparece en la `calendarList` de la cuenta de servicio (anexo I, medido). Es **una llamada por calendario de lectura**; con Fresha prendido son dos (el de Fresha y, si el barbero bloquea ahí, el suyo). |
| `timeMin` | inicio de la ventana | Filtra por la **hora de fin** del evento. |
| `timeMax` | fin de la ventana | Filtra por la **hora de inicio**. |
| `singleEvents` | `true` | RF-3.10. Sin esto, un bloqueo semanal se lee una sola vez y los martes siguientes quedan libres. |
| `maxResults` | 2500 | El tope. Igual se paginan todas las páginas antes de escribir nada. |
| `orderBy` | — | No se pide: no hace falta orden y pedirlo ata las manos. |

**La asimetría de `timeMin`/`timeMax` es justo la que queremos**, y conviene decir por qué: un evento que arrancó ayer y termina hoy adentro de la ventana tiene su fin mayor que `timeMin`, así que **entra**. Leerlos como simétricos lo dejaría afuera y liberaría bloques que están ocupados.

No se usa `freebusy.query` —no devuelve títulos ni propiedades, así que no permite reconocer los eventos propios (RF-3.4)— ni `syncToken` —no se puede combinar con `timeMin`/`timeMax`, D6 de la spec—.

### 4.2 Qué evento se descarta, y es `evento.ts` — función pura

En este orden:

1. **Propio** (RF-3.4): tiene nuestra marca en `extendedProperties.private`. Se descarta: sus bloques ya están en la tabla por su turno.
2. **No bloquea** (RF-3.8): `transparency === 'transparent'`. **La ausencia del campo significa `opaque`**, o sea ocupado — medido, viene ausente cuando nadie lo fijó (anexo I).
3. **Tipo que no ocupa** (RF-3.9): `eventType` fuera de `Barberia.tiposEventoQueOcupan`. Un `eventType` ausente o desconocido se trata como `default`, o sea **ocupa**: ante la duda, el lado seguro es no vender.
4. **Cancelado**: `status === 'cancelled'`. Por omisión Google no los manda, pero si aparece se descarta.

Lo que sobrevive se convierte en un intervalo `[inicio, fin)` en UTC:

- **Con hora:** `start.dateTime` y `end.dateTime`, tal cual.
- **De día completo:** `start.date` y `end.date` a medianoche **en la zona de la barbería**, vía `src/domain/time.ts` y en ningún otro lado (D8 de la 001). **Y no en la del calendario, que no es lo mismo:** el calendario que Fresha se crea declara zona `UTC` (spec, anexo J), así que leerlo con la zona del calendario correría cada día completo tres horas. El fin es **exclusivo** y está confirmado contra la API (anexo I): un día cerrado va del día al siguiente. Leerlo como inclusivo cerraría un día de más.

### 4.3 De intervalos a instantes de bloque — `ocupacion-externa.ts`

Acá está la parte que había que pensar, y conviene escribir por qué no es obvia.

`evaluarDisponibilidad` recibe `ocupados` como una lista de **instantes de inicio de bloque** y descarta un candidato cuando alguno de los bloques que necesita coincide con uno de esos instantes. La comparación es por **instante exacto**. Entonces no sirve de nada insertar una fila a las 11:15 porque un evento arranca ahí: ningún candidato empieza a las 11:15 y la fila no taparía nada.

Y la grilla **no es una red global de 40 minutos**: los horarios de inicio son un dato por servicio y por día (`HorarioServicio`), y pueden no compartir una red —la excepción del afeitado del sábado a las 15:20 existe justamente por eso—.

**La solución, y es demostrable.** Para un día, la grilla es el conjunto

> G = { S + k × bloqueMinutos : S es un horario de inicio declarado de **algún** servicio ese día, 0 ≤ k < bloques(ese servicio) }

o sea **todos los instantes que pueden ser inicio de un bloque de algún candidato**. Entonces: se inserta una fila en cada `B ∈ G` tal que `[B, B + bloqueMinutos)` se cruza con algún intervalo ocupado.

Eso cubre **a todos los servicios a la vez**, y se puede probar en dos líneas: si un candidato del servicio Y se superpone con un evento externo, entonces alguno de sus bloques se cruza con el evento; el inicio de ese bloque está en G por construcción; así que hay fila; así que el candidato queda descartado. Sin suponer que los horarios de los servicios comparten una red — si la comparten, G es más chico y el resultado es el mismo.

Es RF-3.2 (*"todo bloque de la grilla que el evento toque, aunque lo toque parcialmente"*) escrito como código, y RF-3.3 sale **gratis**: un evento de día completo es un intervalo largo y el mismo cruce marca todos los bloques del día. Sin un caso especial.

Tamaño: un día tiene del orden de 20 horarios declarados por servicio, así que G ronda los 60 instantes; por 15 días, unos 900 cruces contra una lista de eventos. No es un problema de rendimiento ni cerca.

### 4.4 Escribir: reemplazo de la ventana, en una transacción

```
(fuera de la transacción) leer TODAS las páginas de events.list
(si la lectura falló en cualquier página) abortar sin tocar nada  → RF-3.7
BEGIN
  DELETE BloqueOcupado WHERE barberiaId = ? AND origen = 'calendar'
                         AND inicio >= desde AND inicio < hasta      → RF-3.6
  SELECT inicio FROM BloqueOcupado WHERE barberiaId = ? AND inicio IN (G∩ocupados)
      -- lo que sobrevive al DELETE y coincide: son turnos. Esas son las colisiones. → RF-5
  INSERT los instantes restantes con turnoId = null, origen = 'calendar'
  UPSERT ColisionCalendario por cada colisión
COMMIT
```

**Reemplazo entero y no diferencial — D9.**

**D9. Cada ciclo borra las filas de `origen = 'calendar'` de la ventana y escribe las que correspondan.** No hay diferencia incremental, no hay id de evento guardado por fila. De ahí salen tres requisitos sin escribir una línea para ellos: **RF-3.5** (un evento que se borró o se movió deja de estar porque la lista nueva no lo trae), **RF-6.4** (correr dos veces da el mismo resultado: es idempotente por construcción) y la mitad de **RF-3.7** (si la lectura falla no se abre la transacción y lo guardado queda como estaba). Las filas de bloque no tienen datos propios que perder: son un instante. Lo diferencial sería más código para administrar un estado que no hace falta.

**El `DELETE` lleva `origen = 'calendar'` y eso es RF-3.6**, el requisito más peligroso de la spec: sin esa condición, un error de red le borraría los bloques a un turno vendido. Va a tener un test que lo intente.

**Las colisiones se detectan comparando, no atrapando la violación del índice.** Después del `DELETE`, lo único que puede quedar en la ventana son filas de turnos; preguntar cuáles de los instantes deseados ya están ocupados devuelve exactamente las colisiones, con su `turnoId` a mano para el aviso. El índice único sigue siendo la garantía de último recurso, y el `INSERT` va con `skipDuplicates` para que una carrera no voltee el ciclo.

---

## 5. La escritura: del turno al evento

### 5.1 Nunca adentro de la transacción del turno — D10

**D10. La escritura en Google nunca corre dentro de la transacción que crea el turno, ni en el camino del mensaje.** Es RNF-5 y RNF-1 juntos. `confirmar-turno.ts` llama a `crearTurno` y, si salió bien, **encola** un job; no espera a Google. Tres cosas salen de ahí: el cliente recibe su confirmación sin esperar a Google; **RF-2.6 es gratis**, porque el reintento es lo que una cola de BullMQ ya sabe hacer; y una caída de Google no puede voltear el webhook.

El criterio de la spec es *"en menos de un minuto"* y un job de esta cola corre en milisegundos: la cola es para que el reintento exista, no para demorar.

### 5.2 El cuerpo del evento — `espejo.ts`, función pura

| Campo | Valor | Requisito |
| --- | --- | --- |
| `summary` | `"<servicio> — <cliente>"`, o el servicio solo si todavía no dio el nombre | RF-2.1, RF-2.2 |
| `description` | el teléfono del cliente | RF-2.2 |
| `start` / `end` | `Turno.inicio` y `Turno.fin` — el fin **real del servicio**, no inicio + bloques × 40 | RF-2.1 |
| `colorId` | `Servicio.colorId`, con **`eventLabelVersion: 0`** | RF-2.8 |
| `extendedProperties.private` | una clave corta con el `turnoId` | RF-2.5 |
| `attendees` | **ausente** | RF-2.7 |
| `sendUpdates` | **no se manda** | RF-2.7, y ver abajo |

**Por qué `sendUpdates` se omite en vez de mandarlo en `none`.** El valor por omisión ya es no notificar, y la documentación pone una advertencia textual sobre el explícito: *"Using the value `none` can have significant adverse effects, including events not syncing to external calendars or events being lost altogether for some users"*. "No sincronizar con calendarios externos" es exactamente lo que **no** queremos, porque de eso depende que Fresha vea nuestros eventos (D2). Sin invitados la diferencia probablemente sea nula, pero el lado seguro es no mandar el campo.

**La clave de la marca propia tiene menos de 44 caracteres** y el valor es un uuid de 36, bien abajo de 1024. Los dos topes son silenciosos: una clave larga no falla, **desaparece** (anexo F). Va a tener un test que afirme el largo, porque es el tipo de cosa que alguien "mejora" renombrando.

### 5.3 Los tres momentos

- **RF-2.1 — confirmar:** `crearTurno` ok → job `crear`. El job escribe el evento y guarda `Turno.googleEventId`. Es el ida y vuelta del estado: sin esa columna no se puede actualizar ni borrar después.
- **RF-2.3 — el nombre llega después:** `registrar-nombre.ts` → job `actualizar`, que reescribe el título. Es el caso **normal**, no el raro: el nombre se pide después de confirmar.
- **RF-2.4 — cancelar:** `cancelar-turno.ts` → job `borrar`, con el `googleEventId`. Si es null —el `crear` todavía no corrió o falló— el job reintenta y, si el turno ya está cancelado y nunca hubo evento, se da por hecho.

Un `404` al actualizar o al borrar **no es un error**: significa que el barbero borró el evento a mano, que es un caso límite que la spec ya resuelve a favor de Postgres. Se registra y el job se da por cumplido.

---

## 6. Cada cuánto, y la verificación previa

**D11. La relectura es un job repetible de BullMQ por barbería, en una cola propia.** Cola nueva `calendario`, separada de `bandeja` y de `recordatorios` por la misma razón de D13 de la 001: una tanda de sincronizaciones no tiene que demorar la respuesta de alguien que está escribiendo. El intervalo sale de `Barberia.sincronizacionSegundos` (RF-6.1, RNF-3). Al arrancar, `src/index.ts` registra o refresca el job repetible de cada barbería; cambiar la frecuencia es borrar el repetible y volver a crearlo, y eso va en el mismo lugar.

**D12. El worker del calendario corre en el mismo proceso que el de la bandeja, por ahora.** Es lo que ya hace `crearWorkerBandeja` en `src/index.ts`. Mover el calendario a un proceso aparte es un cambio de arranque y no de diseño, y `npm run worker` está reservado para la 006.

**RF-6.2, la única llamada sincrónica permitida.** Antes de `crearTurno`, un `events.list` acotado al rango del turno. Si dice que está ocupado, no se confirma y el cliente recibe el mismo texto de horario ocupado que ya existe. Si **falla o tarda**, se confirma igual (RF-6.3): negarle el turno a un cliente porque Google no contesta es el peor de los dos errores. Hay que ponerle un **timeout corto y propio** —el camino de confirmación ya arrastra una espera de 12 a 13,5 segundos medida en T52h— y el timeout cuenta como "no se pudo verificar", o sea que confirma.

---

## 7. Las cuentas de cuota (RNF-4)

Por barbería y por día, con relectura cada 2 minutos y unos 20 turnos diarios:

| Concepto | Pedidos/día |
| --- | --- |
| Relectura periódica (720 ciclos × 1 página) | 720 |
| Escrituras del espejo (20 turnos × hasta 3) | 60 |
| Verificación previa (RF-6.2) | 20 |
| **Total** | **~800**, o **0,56 por minuto** |

Contra 600 por minuto por usuario: **0,09 %**. El criterio de la spec pide menos del 1 % y sobra un orden de magnitud.

**Y una consecuencia de D3 que conviene tener escrita.** Con una cuenta de servicio, el "usuario" de la cuota es **uno solo para todas las barberías**: los 600 por minuto se comparten, cosa que no pasaría con un OAuth por barbero. A 2 minutos de relectura el techo está en más de mil barberías, así que no es un problema — pero es un número que hay que recordar el día que se piense bajar la frecuencia, porque bajarla a 20 segundos divide ese techo por seis.

---

## 8. Estrategia de tests

**Unitarios, y son la mayoría.** `evento.ts` y `ocupacion-externa.ts` son puras, así que todo lo caro se prueba sin levantar nada:

- **El cumpleaños que cerraba la barbería**: un evento de día completo con `eventType: 'birthday'` no ocupa ni un bloque. Es el defecto que encontró la medición y merece el test más explícito del archivo.
- `transparency: 'transparent'` no ocupa; **ausente sí ocupa**.
- `eventType` desconocido ocupa (ante la duda, no vender).
- Un evento propio, reconocido por su marca, no ocupa.
- Un evento de 11:15 a 12:00 ocupa los bloques que toca a medias, y **ninguno más**.
- Un día completo del 2 al 3 ocupa **un** día, no dos.
- Un evento que arranca antes de la apertura y termina adentro ocupa lo que toca de la jornada y nada de lo que no existe.
- Dos servicios con horarios de inicio que **no** comparten red: el evento tapa los candidatos de los dos. Es el test que prueba la propiedad de 4.3.

**Integración con Postgres real**, que es donde viven los requisitos peligrosos:

- **RF-3.6**: una sincronización no borra jamás una fila con `turnoId`. Se arma un turno, se corre el ciclo y se verifica que su bloque siga ahí.
- **RF-6.4**: dos ciclos seguidos con el mismo calendario dejan exactamente las mismas filas.
- **RF-5**: un evento externo sobre un bloque vendido no toca el turno, no inserta el bloque y deja **una** fila en `ColisionCalendario`; veinte ciclos después sigue habiendo una.
- **RF-3.5**: un evento que desaparece de la lista libera sus bloques.
- **El invariante de la ventana**: `ventanaSincronizacionDias` nunca cubre menos que lo que pide `rangoDeOcupacion`.
- **RF-7.1**: dos barberías con bloques externos no se ven.

**Nada de la suite habla con Google.** `google.client.ts` se inyecta, como `db` en los ejecutores. La suite ya corre aislada contra base e índice de Redis propios (T52s) y esto no lo cambia.

**Verificación contra la API, aparte de los tests.** El script de la prueba de D3 queda como herramienta: un comando que, contra un calendario de prueba, escribe, lee, filtra por propiedad extendida y borra. Es lo que hay que correr cuando `googleapis` sube de versión.

**Manual, porque no hay otra forma.** Que un evento del agente aparezca **en Fresha** como tiempo ocupado no lo verifica código nuestro: se mira en la pantalla de Fresha. Es el criterio que cierra el círculo de la convivencia.

---

## 9. Decisiones técnicas de este plan

- **D8** La clave de la cuenta de servicio viaja en dos variables de entorno, validadas y con la forma chequeada al arrancar. Las tres variables de OAuth se sacan.
- **D9** Reemplazo entero de la ventana en cada ciclo, no diferencia incremental. Regala RF-3.5, RF-6.4 y media RF-3.7.
- **D10** La escritura en Google nunca va en la transacción del turno ni en el camino del mensaje: va por cola.
- **D11** La relectura es un job repetible por barbería, en una cola propia.
- **D12** El worker del calendario corre en el proceso del servidor, por ahora.
- **D13** Las colisiones se detectan comparando después del `DELETE`, no atrapando la violación del índice único, y se guardan en una tabla porque hoy no hay a quién avisarle (sección 11).
- **D14** La ocupación externa se calcula contra la grilla derivada de los horarios declarados, no contra una red global de 40 minutos (4.3).

---

## 10. Orden de implementación sugerido

El orden no es por facilidad: **primero lo que cierra el agujero de producción**, después lo que luce.

1. **Esquema y configuración.** Las columnas de la sección 2, la migración, `env.google.ts`, sacar las tres variables de OAuth, `.env.example`. Nada visible todavía.
2. **`google.client.ts` de verdad**, con el script de verificación contra el calendario de prueba.
3. **`evento.ts` y `ocupacion-externa.ts` con sus tests.** Puras, sin red ni base. Acá se gana o se pierde la correctitud de toda la spec, y acá se clava el cumpleaños.
4. **`sincronizar.ts`**: el reemplazo de la ventana, RF-3.6 y la detección de colisiones. Con esto el agente **ya no puede pisar un turno de Fresha**, que es el motivo por el que esta spec es requisito de producción.
5. **El job repetible** (RF-6.1) y el arranque.
6. **El espejo** (RF-2 entero): crear, actualizar el título cuando llega el nombre, borrar al cancelar, el color, los reintentos.
7. **La verificación previa a confirmar** (RF-6.2) con su timeout.
8. **Verificación manual** contra el calendario de la barbería y la pantalla de Fresha.

Los pasos 1 a 5 se pueden hacer **sin tocar el camino del mensaje**, así que no ponen en riesgo lo que hoy funciona con un cliente real. El paso 7 es el único que entra en la confirmación, y por eso va último.

---

## 11. RF y RNF que este plan no cubre del todo

**Lo más importante de esta sección, y es un hallazgo del plan: hoy no existe ningún canal de salida hacia el barbero.**

`RF-1.4` pide *"avisarle al barbero en una línea por WhatsApp"* y `RF-5.1` pide avisarle de una colisión *"con el día, la hora y el cliente"*. Ninguno de los dos se puede cumplir como están escritos:

- No hay **una sola línea de código** que le mande un mensaje al barbero. `derivar.ts` le da el número del barbero **al cliente**; nunca le escribe a él. El único uso de `telefonoAdmin` para salida es ese.
- Y aunque se escribiera: fuera de la ventana de 24 horas de Meta solo se pueden mandar **plantillas aprobadas previamente** (`restricciones-whatsapp.md`, §2). Una colisión a las tres de la mañana cae fuera de la ventana casi siempre. Las plantillas hay que diseñarlas y mandarlas a aprobar **antes** de poder probarlas, que es el mismo problema conocido de la 006.
- El canal del barbero es, por diseño, la **spec 001b** (*deuda y canal del barbero*).

**Qué hace este plan al respecto, que es lo máximo honesto sin invadir la 001b.** La **detección** entra completa y la **entrega** no: la colisión se guarda en `ColisionCalendario` con `avisadaEn` en null y se registra en el log. Nada se pierde, y el día que exista el canal el aviso es un `SELECT` de lo no avisado. Si la ventana de 24 h está abierta porque el barbero escribió hace poco, se manda; es oportunista y no se puede prometer.

**Consecuencia directa, y hay que decirla:** el criterio de finalización de la spec *"con el calendario caído o la autorización revocada, el agente sigue dando turnos **y el barbero recibe un aviso**"* **no se puede cumplir con esta spec sola**. La primera mitad sí. La segunda depende de la 001b o de una plantilla aprobada. **Decidido el 2026-11-30 (builder): se mueve a la 001b**, como se movieron T53 y T54 a la 002. El motivo que lo cierra es que la 001b **ya tiene** avisos salientes al barbero y al cliente —RF-3.2, RF-4.2— y por lo tanto ya es dueña del problema de la ventana de 24 h: mudar esto ahí no le agrega un problema nuevo, lo junta con el que tiene que resolver igual. Y al revés, meter el trámite de una plantilla de Meta adentro de la 003 le colgaría una dependencia externa a la spec que cierra el agujero de producción.

Lo demás que queda afuera:

- **El barbero mueve en Google el evento de un turno.** Duda abierta de la spec. Este plan hace lo que la spec dice hoy: la próxima relectura reescribe el evento donde Postgres manda. No lee el movimiento como una reprogramación.
- **La frecuencia de relectura** (RF-6.1). El plan pone 120 segundos por omisión y la deja configurable; el número que corresponde se mide con el barbero, porque lo decide cuánto tarda en enterarse de que un bloqueo suyo recién puesto ya cuenta.
- **El motivo escrito de un evento** (RF-4.2 y **Q7**). Queda apagado, que es lo que la spec decide. Prenderlo es otra tarea y primero hay que preguntarle.
- **D2, el two-way de Fresha**, y **contra cuál calendario de la cuenta de la barbería está colgado** (RF-1.3). Las dos son acciones del builder con el barbero, no código, y las dos son precondición del piloto. Sin la segunda no se puede cargar `googleCalendarEscritura`, que es justamente el calendario que Fresha importa (RF-1.3).
- **Dos barberías conectando el mismo calendario** (caso límite de la spec): no se impide y no se detecta.
