# Tareas — Spec 003 (Google Calendar: espejo y ocupación externa)

Derivado de `spec.md` y `plan.md`. Cada tarea entra en 20-30 minutos y está en orden de dependencia: si una no se puede empezar, es porque falta una anterior.

Convención: `RF-x` y `RNF-x` remiten a `spec.md`, `Dn` a las decisiones — D1 a D7 son de la spec, **D8 a D14 del plan**.

**Las tareas de esta spec se numeran `C1`, `C2`… y no `T55`, `T56`…** La 001 usó `T1` a `T54` y la 002 todavía no abrió las suyas; si las dos specs siguen numerando en la misma serie, un día las dos van a tener una `T57` distinta. El prefijo es por spec y la 002 va a necesitar el suyo.

**El orden es el del plan, §10, y no es por facilidad: primero lo que cierra el agujero de producción.** Hoy el agente no lee ningún calendario y el piloto está vivo con un cliente real, así que un turno vendido por Fresha se puede pisar ahora mismo. Las fases 0 a 4 cierran eso **sin tocar el camino del mensaje**; el espejo —lo que luce— viene después, y la verificación previa a confirmar, que es la única que entra en la confirmación, va última.

---

## Fase 0 — Esquema y configuración (paso 1 del plan)

- [x] **C1. Schema: los cinco campos de calendario en `Barberia`.** `googleCalendarEscritura`, `googleCalendariosLectura`, `sincronizacionSegundos`, `ventanaSincronizacionDias`, `tiposEventoQueOcupan`, con los valores por omisión del plan §2. Hecha el **2026-11-30**.
      *Cubre:* RF-1.2, RF-6.1, RF-7.1, RNF-3. Y **habilita** RF-3.9: la columna queda, el filtro que la usa es C9.
      *Hecho cuando:* `npx prisma validate` pasa y `tests/prisma/schema.test.ts` verifica el contrato con el patrón de T5 —leyendo el schema como texto—: que los cinco existan, que `tiposEventoQueOcupan` **no** incluya `birthday`, `workingLocation` ni `fromGmail`, y que `ventanaSincronizacionDias` sea ≥ `ventanaReservaDias`. ✔ · `prisma validate` en verde · **8 tests nuevos** en `schema.test.ts` (66 en el archivo, eran 58) · suite completa **1844 pasados, cero salteados** (eran 1835) · las cinco puertas en verde.
      *Notas de cierre:* los tests se escribieron primero y fallaron los 8 por campo ausente, que es la señal de que miran lo que creen mirar. Dos de los ocho salieron **reusando el `it.each` que ya estaba** —el de *"%s es configurable por barbería"*, que ya exigía `Int @default(n)` y es literalmente RNF-3—: alcanzó con agregarle dos filas. Los otros seis son nuevos, y uno es **negativo**: que **no** exista un `googleCalendarId` suelto, con el patrón del *"no tiene campo origen"* de `Turno`, porque ése es el campo del borrador viejo y si vuelve por reflejo la convivencia con Fresha queda protegida de un solo lado sin que nada falle. **El schema y la base quedan desincronizados a propósito** hasta C4 y eso no rompe nada: verificado con la suite completa, porque `migracion.test.ts` tiene las aserciones escritas a mano y la suite corre contra `barberia_test`, migrada desde `prisma/migrations/` y no desde el schema. `prisma/migrations/` quedó sin tocar, que era la señal de que no se colara un `migrate dev`. Dato para las próximas: **prettier no mira `.prisma`** —no hay plugin instalado, nombrar el archivo da *"No parser could be inferred"*—, así que la alineación la mantiene `npx prisma format`, a mano, y no hay script de npm para eso.
      *Notas:* `Barberia` hoy no tiene **ningún** campo de calendario. Son dos campos y no uno porque Fresha sincroniza contra dos calendarios distintos (spec, anexo J): se escribe en el que Fresha **importa** y se lee del que **exporta**. `tiposEventoQueOcupan` es una columna y no una constante porque Google agrega tipos de evento y el día que agregue uno nuevo queremos un `UPDATE`, no un deploy (RNF-3). El `15` de la ventana no es un `14` mal escrito: tiene que cubrir la ventana de reserva **más** el margen asimétrico que pide `rangoDeOcupacion`.

- [x] **C2. Schema: `Servicio.colorId`.** Nullable; null = sin color. Hecha el **2026-11-30**.
      *Cubre:* RF-2.8, **la parte de dónde vive el dato**, más RNF-3 y el principio 5. Lo que **no** cubre: pintar el evento, que es mandar el `colorId` en el cuerpo con `eventLabelVersion: 0` y es **C20**; y cargar qué color va con qué servicio, que lo decide el barbero y también es C20.
      *Hecho cuando:* `npx prisma validate` pasa y los tests de contrato lo verifican. ✔ · `prisma validate` en verde · **2 tests nuevos** (68 en el archivo, eran 66) · suite completa **1846 pasados, cero salteados** (eran 1844) · las cinco puertas en verde · `prisma/migrations/` sin tocar.
      *Notas de cierre:* `String?` y no `Int?` porque la API de Google maneja los ids de color como texto —`"1"`…`"11"`, y el endpoint `colors` los da como claves de objeto—: un `Int` obligaría a convertir en el borde para nada. **Sin `@default`**, y hay un test que lo afirma: un valor por omisión pintaría los ocho servicios del mismo color sin que nadie lo pida, y `null` es el estado correcto hasta que el barbero elija. El segundo test es el que protege la lectura torcida de RF-2.8: la frase *"un color por servicio, configurado por barbería"* invita a poner la columna en `Barberia`, y el test afirma que está en `Servicio` y **no** ahí — `Servicio` ya cuelga de `Barberia`, así que la columna en el servicio **es** por barbería. Los dos tests fallaron primero por columna ausente. Código sin comentarios, a pedido del builder, como quedó C1.

- [x] **C3. Schema: `ColisionCalendario`.** Con su `@@unique([turnoId, inicio])`, el `@@index([barberiaId, avisadaEn])` y `avisadaEn` nullable. Hecha el **2026-11-30**.
      *Cubre:* RF-5.1 (la parte que esta spec sí cierra: que la colisión quede **registrada**), RF-5.2, RF-6.4 vía el `@@unique`, RF-7.1 y D13. Lo que **no** cubre: detectar y escribir la fila, que es **C12**; y entregar el aviso, que es RF-7 de la **001b**.
      *Hecho cuando:* `npx prisma validate` pasa y los tests de contrato lo verifican. ✔ · `prisma validate` en verde · **7 tests nuevos** (75 en el archivo, eran 68) · suite completa **1853 pasados, cero salteados** (eran 1846) · las cinco puertas en verde · `prisma/migrations/` sin tocar · el schema pasa a **10 modelos**.
      *Notas de cierre:* `turnoId` **no es nullable y eso es la definición**: un bloque externo sin turno propio no es una colisión, es ocupación externa normal y vive en `BloqueOcupado` con `turnoId` en null. Lo que hace de esto una colisión es que haya un turno vendido del otro lado, y hay un test con `(?!\?)` que lo fija. **`barberiaId` es derivable del turno y va igual, a propósito**: la consulta que la 001b va a hacer es *"qué le debo contar a este barbero"* —`barberiaId = ? AND avisadaEn IS NULL`— y su índice necesita la columna acá para no joinear en cada ciclo. **No lleva un `@@index([turnoId])` suelto** al contrario de `BloqueOcupado`: allá el unique es `[barberiaId, inicio]` y no empieza por `turnoId`, así que el borrado por turno necesitaba su propio índice; acá el unique ya empieza por `turnoId` y cubre la consulta y la clave foránea. `onDelete: Cascade` es la única opción sensata con `turnoId` no nullable: `SetNull` no aplica y `Restrict` bloquearía el borrado del turno. **Las dos back-relations son obligatorias** —`colisiones ColisionCalendario[]` en `Barberia` y en `Turno`—: sin ellas `prisma validate` falla, que es el mismo tropiezo que T6 documentó, y por eso acá `prisma validate` es la verificación de verdad y no un trámite. Los 7 tests fallaron primero, y el del modelo nuevo de la forma más brusca: el helper `bloque()` tira al definir el `describe`, así que **el archivo entero no carga** (`Error: No existe model ColisionCalendario`) y vitest reporta *"no tests"* en vez de 68 verdes. Código sin comentarios.
      *Hallazgo, para C4:* `tests/prisma/migracion.test.ts:41` se llama *"creó las 9 tablas del schema"* y compara contra una lista literal de nueve. **Ahora el schema tiene diez.** El test **sigue pasando** —usa `toContain`, no cuenta—, y **no se tocó acá a propósito**: agregar `ColisionCalendario` a esa lista lo pondría rojo, porque la tabla no existe en la base hasta que corra la migración. Actualizar la lista y el nombre del test es parte de **C4**.
      *Notas:* el `@@unique` es lo que hace que RF-6.4 valga también para las colisiones: la relectura corre cada dos minutos y la colisión sigue ahí, pero la fila es una sola y `avisadaEn` no se pisa. `avisadaEn` en null es, literalmente, el puntero a la 001b: cuando exista el canal, el aviso es un `SELECT` de lo no avisado (RF-7.1 de la 001b). **`Turno.googleEventId` ya existe** desde la fase 1 de la 001 (`prisma/schema.prisma:146`, comentado *"spec 003"*): no hay que agregarlo, y el plan §2 no lo lista justamente por eso.

- [ ] **C4. Migración y cliente.** `npm run prisma:migrate` y `npm run prisma:generate`.
      *Hecho cuando:* las columnas y la tabla existen en la base y `tests/prisma/migracion.test.ts` lo verifica preguntándole a `information_schema` y `pg_indexes`, con el patrón de T8: un `@@unique` en el archivo no sirve de nada si no llegó a la base.

- [ ] **C5. `src/config/env.google.ts`.** Las dos variables de la cuenta de servicio, validadas con zod, con el patrón de `env.db.ts` y `env.redis.ts`. Desescapa los `\n` de la clave privada y **valida la forma al arrancar**.
      *Cubre:* D8, RNF-2.
      *Hecho cuando:* con la clave pegada en una sola línea o sin `-----BEGIN PRIVATE KEY-----`, el proceso **no arranca** y el error dice cuál es el problema; con la clave bien, el desescapado devuelve una clave multilínea. Tests unitarios sobre el desescapado y sobre los dos rechazos.
      *Notas:* la trampa es clásica y vale escribirla: las variables de entorno se comen los saltos de línea literales. Lo que no puede pasar es que el error aparezca recién en el primer `events.insert`, con un cliente esperando. **El mensaje de error no imprime la clave**, ni un pedazo: dice la forma que esperaba, no lo que recibió.

- [ ] **C6. Sacar las tres variables de OAuth y poner las dos nuevas.** `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` y `GOOGLE_REDIRECT_URI` salen de `src/config/env.ts:39-41` y `:58-60` y de `.env.example:24-27`, con su comentario de encabezado; entran `GOOGLE_SERVICE_ACCOUNT_EMAIL` y `GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY`.
      *Cubre:* D8, RNF-2.
      *Hecho cuando:* no queda ninguna referencia a `GOOGLE_CLIENT_` ni a `GOOGLE_REDIRECT_URI` en `src/` ni en `.env.example`, y las cinco puertas pasan.
      *Notas:* son del camino OAuth que D3 descartó. Dejarlas sería dejar una puerta que nadie usa y que el próximo que lea el archivo va a creer que es la vigente. `.env.example` se actualiza en la misma tarea, que es la regla de `AGENTS.md`.

## Fase 1 — El cliente de Google (paso 2)

- [ ] **C7. `src/calendar/google.client.ts` de verdad.** Reemplaza el stub de 6 líneas, que todavía describe el flujo OAuth con refresh token que D3 descartó. Autenticación con la cuenta de servicio —JWT, alcance `https://www.googleapis.com/auth/calendar`— y cuatro llamadas finas: listar, crear, actualizar y borrar.
      *Cubre:* RF-1.1, RF-1.4 (el 403/404 como señal de autorización perdida).
      *Hecho cuando:* los 14 pasos del script de C8 pasan contra el calendario de prueba.
      *Notas:* **el único archivo del repo que importa `googleapis`**, que ya está instalada (`^144.0.0`). Se **inyecta**, como `db` en los ejecutores: ningún test de la suite habla con Google. La biblioteca renueva sola el token de 3600 s —medido, 3598—, así que acá no hay lógica de renovación, ni token por barbería, ni cifrado: lo único que se guarda por barbería es el id del calendario.

- [ ] **C8. El script de verificación contra la API, como herramienta del repo.** Escribe, lee, filtra por propiedad extendida y borra, contra un calendario de prueba. Es el que hay que correr cuando `googleapis` sube de versión.
      *Hecho cuando:* corre los 14 pasos y **se niega a correr** si no se le pasa explícitamente el calendario de prueba.
      *Notas:* ya existe, escrito para cerrar D3 el 2026-11-29 (`probar-cuenta-servicio.cjs`, en el scratchpad de esa sesión): esta tarea es traerlo al repo con su script de npm, no escribirlo de cero. Hay un segundo script del mismo día, el espía de solo lectura, que imprime `transparency`, `eventType`, `creator` y `extendedProperties` y dice qué eventos descartaría el agente: vale traerlo también, porque es la herramienta con la que se diagnostica "por qué este bloqueo no me tapó el horario". **La clave de la cuenta de servicio viaja por ruta, nunca pegada en el chat** (spec, D3): la primera se quemó así y hubo que rotarla.

## Fase 2 — Dominio puro (paso 3)

Sin Prisma ni red adentro, como `availability.ts`. **Acá se gana o se pierde la correctitud de toda la spec**, y por eso va antes que cualquier cosa que escriba en la base.

- [ ] **C9. `src/calendar/evento.ts`.** Los cuatro descartes en orden —propio, `transparent`, tipo que no ocupa, cancelado— y la traducción de lo que sobrevive a un intervalo `[inicio, fin)` en UTC.
      *Cubre:* RF-3.4, RF-3.8, RF-3.9.
      *Hecho cuando:* los tests del plan §8, y el del cumpleaños es el más explícito del archivo: un evento de día completo con `eventType: 'birthday'` **no ocupa ni un bloque**. Más: `transparency: 'transparent'` no ocupa y **ausente sí ocupa**; `eventType` desconocido o ausente **ocupa** (ante la duda, no vender); un evento propio, reconocido por su marca, no ocupa; un día completo del 2 al 3 ocupa **un** día y no dos.
      *Notas:* las dos reglas que parecen detalles son los dos defectos que la medición encontró en el primer borrador de la spec, y los dos cerraban la barbería sin que nadie se enterara. Los días completos se arman a medianoche **en la zona de la barbería**, vía `src/domain/time.ts` y en ningún otro lado (D8 de la 001) — **y no en la del calendario**: el que Fresha se crea declara zona `UTC` (anexo J), así que leerlo con la zona del calendario correría cada día completo tres horas.

- [ ] **C10. `src/domain/ocupacion-externa.ts`.** De intervalos a instantes de bloque: construir G y cruzar.
      *Cubre:* RF-3.2, RF-3.3, D14.
      *Hecho cuando:* un evento de 11:15 a 12:00 ocupa los bloques que toca a medias **y ninguno más**; un evento que arranca antes de la apertura ocupa lo que toca de la jornada y nada de lo que no existe; y el test que prueba la propiedad de 4.3: **dos servicios con horarios de inicio que no comparten red** y un evento que tapa los candidatos de los dos.
      *Notas:* lo que hay que no olvidar es por qué no es obvio. `evaluarDisponibilidad` compara ocupación **por instante exacto**, así que insertar una fila a las 11:15 porque un evento arranca ahí no tapa nada: ningún candidato empieza a las 11:15. Y la grilla no es una red global de 40 minutos —los horarios son un dato por servicio y por día, y la excepción del afeitado del sábado a las 15:20 existe justamente por eso—. G son todos los instantes que pueden ser inicio de un bloque de **algún** candidato, y por eso cubrirla cubre todos los servicios a la vez. RF-3.3 sale gratis: un día completo es un intervalo largo y el mismo cruce marca todos sus bloques, sin caso especial.

## Fase 3 — La sincronización (paso 4)

**Con esta fase el agente ya no puede pisar un turno de Fresha**, que es el motivo por el que esta spec es requisito de producción y no una mejora.

- [ ] **C11. `src/calendar/sincronizar.ts`: el reemplazo de la ventana.** Leer **todas** las páginas de `events.list` fuera de la transacción —una llamada por calendario de lectura—, abortar sin tocar nada si alguna falló, y después el `DELETE` + `INSERT` en una transacción.
      *Cubre:* RF-3.1, RF-3.5, RF-3.6, RF-3.7, RF-6.4, RF-7.1, D9.
      *Hecho cuando:* tests de integración contra Postgres real. **RF-3.6 es el peligroso y lleva un test que lo intente**: una sincronización no borra jamás una fila con `turnoId`, se arma un turno, se corre el ciclo y su bloque sigue ahí. **RF-6.4:** dos ciclos seguidos con el mismo calendario dejan exactamente las mismas filas. **RF-3.5:** un evento que desaparece de la lista libera sus bloques. **RF-7.1:** dos barberías con bloques externos no se ven.
      *Notas:* el `DELETE` lleva `origen = 'calendar'` y eso **es** RF-3.6: sin esa condición, un error de red le borraría los bloques a un turno vendido. El reemplazo entero en vez de la diferencia incremental (D9) regala RF-3.5, RF-6.4 y media RF-3.7 sin una línea para cada uno: las filas de bloque no tienen datos propios que perder, son un instante. El `INSERT` va con `skipDuplicates` para que una carrera no voltee el ciclo.

- [ ] **C12. Detección y persistencia de la colisión.** Después del `DELETE`, preguntar cuáles de los instantes deseados ya están ocupados: eso son exactamente las colisiones, con su `turnoId` a mano. `UPSERT` en `ColisionCalendario`.
      *Cubre:* RF-5.1 (detección y registro), RF-5.2, D13.
      *Hecho cuando:* un evento externo sobre un bloque vendido no toca el turno, no inserta el bloque y deja **una** fila; veinte ciclos después sigue habiendo **una**, con el `avisadaEn` original.
      *Notas:* se detecta **comparando y no atrapando la violación del índice único**: después del `DELETE` lo único que puede quedar en la ventana son filas de turnos. El índice sigue siendo la garantía de último recurso. **La entrega del aviso no es de esta tarea ni de esta spec:** es RF-7.1 de la 001b, mudada el 2026-11-30 por decisión del builder, porque hoy no existe ninguna línea de código que le mande un mensaje al barbero y fuera de la ventana de 24 h de Meta hace falta una plantilla aprobada. Acá se garantiza que la colisión **no se pierda**.
      *Duda abierta, anotada en C3 el 2026-11-30:* **qué pasa con la fila cuando la colisión se resuelve.** Si el barbero borra su evento de Fresha, el choque desaparece del calendario pero la fila queda. Las dos salidas son borrarla o dejarla, y dejarla parece lo correcto —es el registro de que la convivencia falló una vez, que es el valor de canario de esta tabla—, pero entonces hace falta distinguir *"pendiente de avisar"* de *"ya no es un problema"*, porque avisarle al barbero de algo que él ya resolvió es ruido. Decisión del builder cuando se abra esta tarea.

- [ ] **C13. El invariante de la ventana sincronizada.** Un test que falle si `ventanaSincronizacionDias` llega a cubrir menos que lo que pide `rangoDeOcupacion`.
      *Cubre:* RF-3.1.
      *Notas:* es corto y parece de más, pero protege contra el cambio de configuración más fácil de hacer y más difícil de ver: bajar la ventana sincronizada un día deja la última franja de la ventana de reserva **sin ocupación externa**, o sea vendible sobre un turno de Fresha, y ningún test que no sea éste se pone rojo.

- [ ] **C13b. El día que el cliente pidió y quedó sin lugar.** Un campo nuevo en la salida de `buscar-disponibilidad.ts`, con el patrón de `franjaVacia`, y su frase en `compose.ts`.
      *Cubre:* RF-4.3, reescrito el 2026-11-30.
      *Hecho cuando:* con el día pedido tapado entero y horarios libres en otros días, el cliente lee que **ese día** no queda lugar y abajo lo más cercano; y **no** lee que el negocio no atiende ese día. Un test afirma que `DIA_SIN_ATENCION` sigue saliendo solo cuando el día no tiene horarios declarados, que es lo que de verdad significa.
      *Notas:* sale del hallazgo de abajo. El cálculo **no** se toca: `diaPedidoSinAtencion` sigue siendo lo que es y `availability.ts` queda intacto; lo que falta es un campo de salida y un texto, igual que `franjaVacia` (T52b), que vive en el ejecutor y en `compose.ts`. El texto es casi literalmente el que ya existe en `compose.ts:929` sin la franja: *"Para \<el día\> no me queda nada."* y abajo la lista. **Hay una regla de precedencia que decidir y es parte de la tarea:** hoy `franjaVacia` le gana al borde del día y el otro se calla, porque dos avisos antes de ver un horario es el formulario que RNF-4 viene evitando; con este tercero la regla tiene que seguir dejando **un solo** aviso arriba de la lista, y el más específico es el que explica mejor por qué los horarios no son los que pidió. Se puede hacer antes de la fase 3 —no depende de Google— y se deja acá porque es con la ocupación externa puesta cuando un día se llena de verdad sin que nadie venda nada.

## Fase 4 — La relectura periódica (paso 5)

- [ ] **C14. La cola `calendario`: `src/calendar/cola.ts` y `worker.ts`.** Cola nueva, con el patrón de `src/conversation/inbox.queue.ts`.
      *Cubre:* RF-6.1, D11, D12.
      *Notas:* separada de `bandeja` y de `recordatorios` por la misma razón que D13 de la 001: una tanda de sincronizaciones no tiene que demorar la respuesta de alguien que está escribiendo. El worker corre **en el proceso del servidor por ahora** (D12), como ya hace `crearWorkerBandeja`; `npm run worker` está reservado para la 006 y `src/reminders/` sigue vacío.

- [ ] **C15. El job repetible por barbería y el arranque.** `src/index.ts` registra o refresca el repetible de cada barbería al levantar, con el intervalo de `Barberia.sincronizacionSegundos`.
      *Cubre:* RF-6.1, RNF-3.
      *Hecho cuando:* cambiar `sincronizacionSegundos` en la base y reiniciar cambia la frecuencia, sin quedar dos repetibles para la misma barbería.
      *Notas:* cambiar la frecuencia es borrar el repetible y volver a crearlo, y eso va en el mismo lugar que lo registra. **Y hay un número que conviene no olvidar:** con una cuenta de servicio el "usuario" de la cuota es uno solo para todas las barberías (plan §7). A 120 segundos el techo está arriba de mil barberías, pero bajarlo a 20 lo divide por seis.

## Fase 5 — El espejo (paso 6)

Lo que distingue al producto: Fresha exporta a Google un bloque genérico sin nombre, teléfono ni servicio.

- [ ] **C16. `src/calendar/espejo.ts`.** Función pura: de un turno al cuerpo del evento. Título, descripción, `start`/`end` con el fin **real del servicio**, la marca propia en `extendedProperties.private`, sin `attendees`.
      *Cubre:* RF-2.1, RF-2.2, RF-2.5, RF-2.7.
      *Hecho cuando:* el título sale con servicio y cliente, y con el servicio solo cuando todavía no dio el nombre; un test afirma que **la clave de la marca propia tiene menos de 44 caracteres**; y un test afirma que no hay `attendees` ni `sendUpdates`.
      *Notas:* los dos topes de las propiedades extendidas son **silenciosos**: una clave larga no falla, **desaparece** (anexo F). De ahí el test del largo, porque es el tipo de cosa que alguien "mejora" renombrando. `sendUpdates` se **omite** en vez de mandarse en `none`: el valor por omisión ya es no notificar, y la documentación advierte textualmente que `none` puede causar *"events not syncing to external calendars"* — que es exactamente de lo que depende que Fresha vea nuestros eventos (D2).

- [ ] **C17. El job `crear` y `confirmar-turno.ts` encolando.** `crearTurno` ok → job. El job escribe el evento y guarda `Turno.googleEventId`.
      *Cubre:* RF-2.1, RF-2.6, D10, RNF-5.
      *Hecho cuando:* el evento aparece en el calendario en menos de un minuto —**es la prueba 5 del brief**, la que la 001 dejó afuera—; con Google caído el turno queda guardado igual, el cliente recibe su confirmación sin enterarse, y el job reintenta.
      *Notas:* **nunca dentro de la transacción del turno ni en el camino del mensaje** (D10): RNF-5 y RNF-1 juntos. De ahí sale RF-2.6 gratis, porque el reintento es lo que una cola de BullMQ ya sabe hacer. La cola no está para demorar: un job de ésta corre en milisegundos. Y `googleEventId` es el ida y vuelta del estado: sin esa columna no se puede actualizar ni borrar después.

- [ ] **C18. El job `actualizar` y `registrar-nombre.ts`.** Reescribe el título cuando el nombre llega.
      *Cubre:* RF-2.3.
      *Notas:* es el caso **normal** y no el raro: el nombre se pide después de confirmar (RF-1.2 de la 001).

- [ ] **C19. El job `borrar` y `cancelar-turno.ts`.**
      *Cubre:* RF-2.4.
      *Hecho cuando:* un turno cancelado desaparece del calendario; con `googleEventId` en null el job reintenta y, si el turno ya está cancelado y nunca hubo evento, se da por hecho; **un `404` se registra y el job se da por cumplido.**
      *Notas:* el 404 no es un error: significa que el barbero borró el evento a mano, caso límite que la spec ya resuelve a favor de Postgres.

- [ ] **C20. El color por servicio.** `colorId` en el cuerpo y **`eventLabelVersion: 0`** en la llamada, más los colores de los ocho servicios del piloto.
      *Cubre:* RF-2.8.
      *Notas:* **con la versión de etiquetas equivocada, `colorId` se ignora en silencio** (spec, RF-2.8): el evento sale sin color y no hay error. Es lo que el barbero tiene hoy adentro de Fresha y pierde al exportar a Google, así que con esto lo recupera en la pantalla que sí abre. **Qué color para qué servicio lo decide el barbero**, no nosotros: hasta que lo diga, `colorId` en null y el evento sale con el color por omisión del calendario, que es exactamente lo que pasa hoy.

## Fase 6 — La verificación previa (paso 7)

- [ ] **C21. RF-6.2: un `events.list` acotado antes de confirmar, con timeout propio.**
      *Cubre:* RF-6.2, RF-6.3, RNF-1.
      *Hecho cuando:* si el calendario dice que está ocupado, no se confirma y el cliente recibe **el mismo texto de horario ocupado que ya existe**; si la consulta falla **o tarda**, el turno se confirma igual.
      *Notas:* va última porque **es la única tarea de la spec que entra en el camino de la confirmación**, que hoy ya arrastra una espera de 12 a 13,5 segundos medida en T52h. El timeout cuenta como "no se pudo verificar", o sea confirma: negarle el turno a un cliente porque Google no contesta es el peor de los dos errores (RF-6.3, principio 4).

## Fase 7 — Cierre (paso 8)

- [ ] **C22. Cargar los dos ids de calendario del piloto.** El de escritura —el que Fresha **importa**— y la lista de lectura, que incluye el que Fresha **exporta**.
      *Cubre:* RF-1.3.
      *Notas:* **no es programación**: es la acción del builder con el barbero, y es **precondición del piloto** (D1, D2). Sin el primero, el agente escribe donde Fresha no mira y volvemos a la protección de un solo lado. El two-way de Fresha ya quedó medido contra una cuenta de prueba el 2026-11-29 y el 30, así que lo que falta es hacerlo en la cuenta real y mirar **contra cuál calendario de esa cuenta quedó colgado**.

- [ ] **C23. La verificación manual, que es la que cierra el círculo.** Los criterios de finalización que no verifica código nuestro: que un evento del agente aparezca **en la pantalla de Fresha** como tiempo ocupado, que un bloqueo hecho a mano deje de ofrecerse, que borrarlo devuelva el horario a la venta, y que **la autorización sobreviva más de siete días corridos** sin que nadie la renueve.
      *Notas:* el primero **ya está verificado** contra la cuenta de prueba el 2026-11-29 (spec, §8 y anexo J); lo que falta es repetirlo contra la real. El de los siete días es un criterio y no un detalle: es la mitad de por qué D3 se midió en vez de leerse. Se cuenta desde el día en que la cuenta de servicio quede conectada al calendario de la barbería, así que **arranca con C22 y no al final**.

- [ ] **C24. `AGENTS.md` y `.env.example` al día.** La cola `calendario` nueva, las dos variables de la cuenta de servicio, el script de verificación de C8, y el mapa de `src/calendar/` con sus archivos reales.
      *Notas:* hoy `AGENTS.md` describe el acceso a Calendar como *"googleapis + OAuth2, sin MCP"* en dos lugares, y eso dejó de ser cierto con D3. Es la clase de línea que el próximo que lea el archivo va a creer.

---

## Notas de ejecución

**Lo que bloquea a lo que.** La fase 0 destraba todo. Las fases 2 y 3 son la columna: sin C9 y C10 nada de lo que escribe en la base es confiable. La fase 5 (el espejo) **no depende de la fase 3**: toca otros archivos y se podría hacer antes, y se deja después a propósito, porque lo que cierra el agujero de producción va primero. C21 depende de C7 y de nada más, y va última por riesgo y no por dependencia.

**Lo que no es tiempo de programación:** C22 depende del barbero, y C23 depende de C22 más siete días de reloj. Conviene arrancar C22 **antes** de empezar a programar, por eso mismo: el reloj de los siete días no corre hasta que el calendario esté conectado.

**Lo que esta spec no cubre, y está escrito en el plan §11:** la **entrega** de los dos avisos al barbero —la colisión y el calendario caído— pasó a la 001b (RF-7 de esa spec, mudado el 2026-11-30). Acá se detecta y se registra. El barbero moviendo en Google el evento de un turno queda como la spec dice hoy: la próxima relectura lo reescribe donde Postgres manda. El motivo escrito de un evento (RF-4.2, **Q7**) queda apagado. Dos barberías conectando el mismo calendario no se impide ni se detecta.

### Hallazgos abiertos

**RF-4.3 no salía gratis y el plan no lo cubría — decidido el 2026-11-30, es C13b.** El requisito pedía que un día bloqueado entero se contestara *"con el mismo texto con el que hoy contesta un día sin atención (`DIA_SIN_ATENCION`)"*, y era también un criterio de finalización. Pero ese resultado se dispara **solo** mirando el día de la semana contra los horarios declarados: `diaPedidoSinAtencion` es `!porDia.has(diaSemanaLocal(...))` en `src/domain/availability.ts:616-617`, y no mira ocupación. Un martes tapado entero por un evento de calendario **tiene** horarios declarados, así que todos sus candidatos salen descartados por ocupación y el cliente cae en el camino normal: se le ofrecen otros días, o `AGENDA_LLENA` si no queda ninguno en toda la ventana. Y nada en el mensaje le dice que el día que pidió se llenó —`franjaVacia` cubre ese hueco **solo si pidió una franja**: con `franja === null` devuelve null (`buscar-disponibilidad.ts:232`)—.

**La decisión del builder: el día tapado se toma como ocupado, no como que no abre.** O sea que lo que estaba mal era el requisito y no el código, y RF-4.3 se reescribió en la spec junto con su criterio de finalización. El motivo es que `DIA_SIN_ATENCION` dice *"Ese día no atiendo"* **más el horario vigente del negocio**, y eso no es un día que el barbero se tomó: es una política fija, y un cliente al que se le dice *"los martes no atiendo"* no vuelve a preguntar por un martes. La tarea es **C13b** y el plan quedó enmendado: `buscar-disponibilidad.ts` salió de la lista de archivos que esta spec no toca.

~~**El plan nombra `Barberia.googleCalendarId` en §3**, dos veces.~~ **Corregido el 2026-11-30.** Era el nombre de campo que la propia §2 reemplazó por `googleCalendarEscritura` y `googleCalendariosLectura` cuando RF-1.2 y RF-1.3 se reescribieron contra lo medido: un resto del borrador anterior y no un campo distinto. Se corrigió antes de empezar C1 para que nadie cree una tercera columna.

**La clave huérfana del índice 1 de Redis.** La corrida completa del 2026-11-30 —1835 pasados, cero salteados, la primera desde que existe el aislamiento de T52s— dejó una clave `hist:<barberia>:<telefono>` en el índice de test. **El dueño es `tests/conversation/orchestrator.test.ts:1608`**, que es el mismo archivo que tiene el `keys('hist:*')` ancho en `:201`: el único que barre todas las claves de historial que encuentra es también el único que deja una sin limpiar. Con el índice 1 es basura inocua, pero acotar ese patrón a los ids que el archivo crea —que es lo que la deuda anotada en el `tasks.md` de la 001 viene pidiendo desde el 2026-11-19— cierra las dos mitades de una vez.

**Prisma avisa que hay 8.0.0-rc disponible** y el repo está en 5.22. Es un cambio mayor y un release candidate, con un piloto vivo: no es algo para hacer ahora. Queda anotado y nada más.
