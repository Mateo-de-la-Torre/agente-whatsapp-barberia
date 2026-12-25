# Tareas — Spec 002 (Turnos: que la conversación avance)

Derivado de `spec.md` y `plan.md`. Cada tarea entra en **20-40 minutos** y está en orden de
dependencia: si una no se puede empezar, es porque falta una anterior.

Convención: `RF-x` y `RNF-x` remiten a `spec.md`, `Dn` a sus decisiones —**D1 a D12**—, y `DTn` a las
decisiones técnicas del plan.

**Las tareas de esta spec se numeran `A1`, `A2`…**, de *avance*, que es el título de la spec. La 001
usó `T1`–`T54`, la 003 usa `C1`–`C24` y la 007 usó `R1`–`R27`. El prefijo es por spec por el motivo
que dejó escrito la 003: si dos specs numeran en la misma serie, un día las dos tienen una tarea con
el mismo nombre.

**El orden lo fija D12** (builder, 2026-12-18), que reemplaza el orden de D11: primero lo barato y
medido (RF-5, RF-6), después lo que duele todos los días (RF-1, RF-2, RF-3), y **RF-7 al final**.
D11 queda en la spec tal como se tomó; lo que cambió es el orden y el motivo está escrito ahí.

**Una sola tarea gasta tokens y va marcada con 💸: A7**, las 30 redacciones de D10. Ninguna otra toca
la red, y **ninguna corrida de `npm test` gasta un token**. Antes de esa se avisa (RNF-5).

**Lo que no está acá, a propósito:** la reprogramación como acción propia (fuera de alcance), la
visita con dos servicios (es **Q6** del barbero y RF-7 no la resuelve), y todo lo de tono y redacción,
que es la **007** y ya está cerrada.

**Y `RF-4` no tiene ninguna tarea porque está cerrado**, no porque se haya olvidado: **RF-4.1** lo
cumple T52m y está confirmado en vivo, **RF-4.2** quedó obsoleto del lado conversacional cuando la
007 sacó el molde de por medio, y **RF-4.3 se migró** a la 007 como su RF-5 el 2026-12-08. Los seis
requisitos vivos son RF-1, RF-2, RF-3, RF-5, RF-6 y RF-7, y los seis tienen tarea.

Línea base al abrir esta spec: **3.009 pasados en 84 archivos**, `tests/prisma/schema.test.ts` en
**78**, las cinco puertas en verde.

---

## Fase 1 — Lo barato y medido (RF-5, RF-2.5, RF-6)

- [x] **A1. El inventario de los tests que fijan el orden de hoy.** Hecha el **2026-12-18**. No tocó
      código: leyó `tests/agent/executors/preparar-turno.test.ts` (1.105 líneas, **59 tests**) y
      clasificó los **12** del `describe('el cliente ya tiene un turno (RF-3.5)')`, que es el único
      bloque que depende del orden.
      *Cubre:* **D6**, que lo pide textualmente: *"lo primero de la tarea no es escribir: es mirar qué
      tests fijan el orden de hoy"*. Habilita **A2** (RF-5.1 y RF-2.5).
      *Hecho cuando:* la lista está escrita en esta tarea, con el nombre de cada test y qué va a
      afirmar después. Un test que cambie sin estar en esta lista se trata como regresión, no como
      cambio previsto. ✔

      **Grupo A — cambia de resultado. Uno solo, y no es de RF-5.**

      | Test | Hoy | Con el reorden completo |
      | :-- | :-- | :-- |
      | `se chequea antes que la disponibilidad, porque es la pregunta previa` (`:861`) | `YA_TIENE_TURNO` | `SLOT_OCUPADO` |

      Su nombre **y** su comentario son la decisión vieja escrita: *"ofrecerle alternativas de un
      segundo turno que no va a poder sacar lo confunde"*. El caso es turno vigente **+ hora ocupada**,
      no una hora que la grilla no tenga.

      **Grupo B — el aserto sigue pasando, pero por otro camino: quedan vacíos.** Los tres afirman
      *"no se anota la mudanza"*, y con el orden nuevo el ejecutor **retorna antes de llegar a esa
      rama**, así que pasan sin probar nada. **A2 los reescribe para afirmar el `resultado`**, que es
      lo que de verdad cambia.

      | Test | Por qué queda vacío |
      | :-- | :-- |
      | `un inicio ilegible no deja una mudanza a medio escribir` (`:774`) | El `NaN` se ataja antes del turno vigente → `SLOT_NO_VALIDO` |
      | `un horario que la grilla no tiene no se anota como mudanza` (`:784`) | **Es el test del defecto**: su comentario dice *"`YA_TIENE_TURNO` corta antes de mirar la grilla"*. A2 le borra la premisa |
      | `un horario ocupado tampoco se anota` (`:809`) | Solo si el reorden se lleva también `OCUPADO` — ver el hallazgo de abajo |

      **Grupo C — no cambian (8).** `se lo informa en vez de crear un segundo turno`, `anota la
      mudanza (T52f)`, `la mudanza lleva el nombre del tercero`, `y la mudanza que sí era tomable no se
      pierde por ese pedido`, `no guarda la propuesta nueva`, `un turno que ya pasó no lo frena`, `un
      turno cancelado no lo frena`, `el turno de otro cliente no lo frena`. Todos usan
      `enFunes(MARTES, '14:00')`, que **está en la grilla y libre**, así que pasan la validación nueva
      y siguen cayendo en la rama del turno vigente.

      **El hallazgo de la tarea, y cambia el diseño de A2.** `revisarInicio` devuelve `OCUPADO` y los
      motivos de grilla **en una sola llamada**, así que *"subir la validación"* no es una sola cosa.
      Si sube todo, cae el test del grupo A y con él su razón escrita: el cliente que ya tiene turno y
      pide una hora ocupada recibiría una lista de alternativas para un segundo turno que **hoy no
      puede sacar**. Por eso A2 sube **solo la grilla** —`fuera_de_la_grilla` y `fuera_de_la_ventana`—
      y deja `OCUPADO` abajo de `YA_TIENE_TURNO`. Con eso **no cambia ningún resultado**: RF-5 queda
      cumplido, el grupo A sigue pasando con su sentido intacto, y el tercero del grupo B también
      —porque la guarda de la mudanza usa el `ofrecible` que ya se calculó—, así que el grupo B se
      reduce a dos. **DT1 se mantiene**: una sola llamada a `revisarInicio`, con sus ramas repartidas a
      los dos lados del chequeo del turno. Y la tensión **se disuelve sola en la fase 3**: cuando
      RF-7 permita más de un turno, ofrecer alternativas pasa a ser la respuesta correcta y `OCUPADO`
      puede subir sin discusión.

      **Fuera de este archivo, dos cosas que A2 va a tocar y conviene tener a mano.**
      **(1) `tests/agent/executors/mudanza.test.ts:221`** afirma `YA_TIENE_TURNO` con
      `enFunes(VIERNES, '12:00')`, que está en la grilla y libre —la mudanza se escribe, o sea que
      `ofrecible` es `true`—: **no cambia**. **(2) El corpus de la 007 sí cambia, y estaba previsto.**
      `src/eval/situaciones.ts:354` fija la situación `hora-que-no-existe` con `resultado:
      'YA_TIENE_TURNO'` y su propio `porQueEstaMedida` lo dice: *"el fixture fija el `YA_TIENE_TURNO`
      de hoy y no el `SLOT_NO_VALIDO` que viene (…) cuando entre RF-5 de la 002 este fixture se muda,
      y el test de reproducción se pone rojo y avisa"*. El que se pone rojo es
      `tests/eval/situaciones.test.ts:316`. Es **comportamiento deseado**, no una regresión: A2 muda el
      fixture y lo reporta.

      *Verificación:* `npx vitest run tests/prisma/schema.test.ts` → **78, sin tocar** · `npm test` →
      **3.014 pasados en 84 archivos**, igual que antes, que es lo que tiene que dar una tarea que no
      toca código. Las cinco puertas en verde.

- [x] **A2. La grilla se valida antes de mirar el turno vigente.** Hecha el **2026-12-18**. El orden
      de `prepararTurno` pasó a ser servicio → una sola `revisarInicio` → **la grilla** → turno vigente
      → ilegible → ocupado → `ok`.
      *Cubre:* **RF-5.1** y **D6**. **DT1** cumplida: `revisarInicio` queda llamada una sola vez y la
      segunda —la de adentro de `YA_TIENE_TURNO`— desapareció con su consulta a
      `bloquesDelCandidato`. **RF-2.5 no queda cubierta acá**: lo que destraba es la mitad del camino,
      y el círculo lo cierra **A4**.
      *Hecho cuando:* pedir una hora que la agenda no tiene **teniendo turno** devuelve
      `SLOT_NO_VALIDO` y no `YA_TIENE_TURNO`; los tests de A1 afirman lo nuevo; ningún otro cambia; y
      el caso medido del 2026-11-21 —las 20:00 de un viernes— está reproducido como test. ✔
      *Verificación:* `npx vitest run tests/prisma/schema.test.ts` → **78, sin tocar** · `npm test` →
      **3.022 pasados en 84 archivos** (eran 3.014; +8) · `typecheck`, `lint`, `build` y `format:check`
      en verde, con `npm run format` antes.

      **Sube solo la grilla, que es lo que A1 encontró.** `fuera_de_la_grilla` y
      `fuera_de_la_ventana` pasan arriba del chequeo del turno; **`OCUPADO` no**, porque su respuesta
      es una lista de alternativas para un segundo turno que hoy el cliente no puede sacar, que es lo
      que `se chequea antes que la disponibilidad` defiende desde T37. **El instante ilegible tampoco
      subió**, y esto corrige a A1: su tabla lo daba por subido. No es una hora que la barbería no
      atienda —es un error del modelo— y su respuesta también es una lista, así que cae junto al
      ocupado. Gracias a eso el grupo B de A1 quedó en **un solo test** reescrito en vez de tres, y
      **ningún resultado cambió** fuera de lo que RF-5.1 pide. Las dos asimetrías se van solas cuando
      entre RF-7.

      **Tres mutantes.** (a) subir `revisarInicio` entera → caen **6**, entre ellas las dos que
      defienden el ocupado; (b) apagar la rama que subió → caen **22**, porque carga todo el tráfico
      de `SLOT_NO_VALIDO`: es romo y no prueba el orden; (c) **el quirúrgico** —la rama nueva condicionada
      a que no haya turno vigente, o sea el orden viejo exacto— → caen **exactamente los 6** que esta
      tarea agregó o reescribió, y ninguno más. Ese es el que prueba que esos 6 miden el orden.

      **Un defecto del fixture, encontrado acá.** El `beforeEach` del test limpiaba `propuesta` y
      `mudanza` pero **no `horariosOfrecidos`**, que es el mismo defecto que su propio comentario
      describe. Se vio porque un test nuevo —que la hora de al lado queda anotada también para el
      cliente con turno— **pasaba en verde antes de tocar el ejecutor**, con lo que había dejado otro
      test. Arreglado; ningún test existente dependía de la fuga.

      **Y la predicción de A1 sobre el corpus de la 007 salió mal, en el peor sentido.** A1 anotó que
      `tests/eval/situaciones.test.ts:316` se iba a poner rojo y avisar. **No se puso rojo**:
      `situaciones.ts` fija la **salida** a mano y `moldeDeHoy` compone sobre ella, así que nunca llama
      al ejecutor. O sea que el corpus quedó describiendo un comportamiento que el código ya no
      produce —deriva silenciosa, que es peor que un test rojo—. No se mudó el fixture, porque mudarlo
      sin volver a medir deja la línea base inconsistente y la medición va en **A7** por decisión del
      builder; lo que sí se hizo es **anotarlo en el propio fixture**, con la fecha y el motivo, para
      que no siga pareciendo vigente.

- [x] **A3. La hora ambigua que no existe en ninguna de sus dos lecturas.** Hecha el
      **2026-12-18**. Un renglón nuevo en `COMO_TRABAJAS` (`systemPrompt.ts:349`), entre las reglas de
      qué preguntar y qué no: la hora ambigua se mira contra los horarios que ya están en la mano
      **antes** de preguntar nada; con **ninguna de las dos** lecturas tomable se dice que a esa hora
      no se atiende y se ofrece lo que sí hay; con **una sola** se va con esa sin preguntar.
      *Cubre:* **RF-5.2** y **RF-5.3**.
      *Hecho cuando:* el caso del recorrido —`19:30:42 buscar_disponibilidad → ok` y aun así
      *"¿A las 8 de la mañana o de la noche?"* a las `19:31:12`— no vuelve a pasar, con test. **Cubierto
      a medias, y conviene decirlo:** el test fija que la regla está y qué dice, no que el modelo la
      obedezca. Que deje de preguntar se mide en **A25**, que repite el recorrido entero; esta tarea no
      gasta un token.
      *Verificación:* `npx vitest run tests/prisma/schema.test.ts` → **78, sin tocar** · `npm test` →
      **3.029 pasados en 84 archivos** (eran 3.022; +7) · `typecheck`, `lint`, `build` y `format:check`
      en verde.

      **Es prompt y no plomería, y el motivo está medido.** Lo del 2026-11-21 no fue que al agente le
      faltara un dato: a las `19:30:42` ya tenía los horarios del día y preguntó igual treinta segundos
      después. Agregar un hecho nuevo no arregla a alguien que no miró el que tenía, y esa es
      exactamente la distinción que RF-5.3 escribe —*"mientras el sistema ya tenga en la mano los
      horarios del día"*—. Por eso va donde va, que además es donde el repo ya midió que pesa más que
      la descripción de una herramienta.

      **Por qué el renglón dice tres cosas y no una.** RF-5.2 prohíbe la repregunta, y una prohibición
      sola deja al modelo sin salida: va con la mitad en positivo —decir que no se atiende y ofrecer lo
      que sí hay— y con el **motivo**, que es que una pregunta entre dos horas que no existen no se
      puede contestar bien. La tercera es RF-5.3 llevada al caso de al lado: si **una sola** de las dos
      lecturas se puede tomar, los horarios ya contestan cuál era y preguntar sobra. Y el orden de la
      frase es el de los tres ejemplos del camino infeliz: primero la mala noticia, después la salida.

      **Tres mutantes.** (a) sacar la mitad que ofrece → caen **2**, la del ofrecimiento y la del
      orden; (b) invertir el orden —la salida antes que la mala noticia— → cae **1**, la del orden, que
      es la que no podría caer sola si el test mirara solo que las dos palabras están; (c) sacar la
      mitad de la lectura única → cae **1**, la de RF-5.3. Siete tests nuevos, los siete rojos antes
      por la misma causa: el renglón no existía.

      **Lo que cuesta:** 544 caracteres, ~147 tokens en cada vuelta de cada ciclo.

- [x] **A4. El círculo que cierra la hora que el cliente sí eligió.** Hecha el **2026-12-21**. El
      recorrido del 2026-11-21 reproducido de punta a punta en `tests/agent/executors/mudanza.test.ts`,
      y el renglón del orden del cambio reescrito en `systemPrompt.ts:412` para que diga **cómo** se
      mira el horario nuevo.
      *Cubre:* **RF-2.5**.
      *Hecho cuando:* el tramo medido —`19:45:34 CANCELADO` pelado y el cliente escribiendo *"y tengo
      turno?"* tres minutos después— se reproduce primero y después pasa. ✔
      *Verificación:* `npx vitest run tests/prisma/schema.test.ts` → **78, sin tocar** · `npm test` →
      **3.037 pasados en 84 archivos** (eran 3.029; +8) · `typecheck`, `lint`, `build` y `format:check`
      en verde.

      **DT3 contestada: no hace falta un segundo lugar donde escribir la mudanza, y no conviene.** El
      código ya cerraba el círculo; lo que fallaba era que el modelo no pasaba por el punto que lo
      escribe. Agregar una segunda escritura —por ejemplo inferir la intención de mover desde una
      búsqueda— le prometería un turno nuevo a cualquiera que buscó horarios teniendo uno, que es
      justo lo que el test *"una cancelación que no es mudanza no ofrece nada"* defiende desde T52f.
      La escritura queda en un solo punto y lo que cambia es el orden que la alimenta.

      **La causa verdadera, que no estaba escrita en la spec.** El renglón del orden decía *"primero
      fijate que el horario nuevo exista"* **sin decir cómo**, y eso se cumple buscando
      disponibilidad, que **no escribe nada**. Por ahí se fue el 2026-11-21: el modelo siguió la regla
      al pie de la letra y la mudanza nunca se anotó. Peor, el renglón cerraba con *"mientras el turno
      viejo siga en pie no se puede preparar otro"*, que es **falso** —preparar con el viejo en pie es
      exactamente lo que anota el cambio (T52f)— y le decía al modelo que no hiciera lo único que
      servía. Esa cláusula se fue; en su lugar el renglón dice que se prepara primero, que con el
      viejo en pie eso no crea nada ni lo deja con dos, que **ahí** queda anotado el cambio, y que si
      la primera hora no existía la segunda también hay que prepararla antes de cancelar.

      **Cuatro mutantes.** En el prompt: (a) volver a *"fijate que exista"* → cae **1**, la del cómo;
      (b) sacar el *"no crea nada"* → cae **1**; (c) sacar la mitad de la segunda hora → cae **1**, la
      de RF-2.5. Los tres matan un test distinto. Y en el código, (d) el orden de antes de A2 → caen
      **los 2 tests nuevos del recorrido**, que es lo que prueba que miden el arreglo y no algo que ya
      pasaba.

      **Lo que esta tarea no demuestra**, igual que A3: los tests del prompt fijan que el renglón está
      y qué dice, no que el modelo lo obedezca. Que el recorrido no se repita se mide en **A25**. Lo
      que sí queda demostrado con base de verdad es que, **siguiendo ese orden**, el círculo cierra.

- [x] **A5. El catálogo sale con el saludo, cualquiera sea la función del primer ciclo.** Hecha el
      **2026-12-21**. `bienvenida.ts` ya no pregunta si hubo función sino **cuál**, contra un conjunto
      de tres (`SIN_CATALOGO`), y `orchestrator.ts:482` le pasa el nombre en vez del booleano.
      *Cubre:* **RF-6.1**, **D7** y **RNF-3** (la condición vive en el código, no en el prompt).
      **DT4** cumplida: `CicloDelSaludo` dejó de recibir un booleano que significaba *"no hubo
      función"* y recibe `funcion: string | null`.
      *Hecho cuando:* una sesión que arranca con `registrar_nombre` recibe el catálogo —el caso medido
      del `19:21:02`—, y la que arranca con `consultar_turno` **no** lo recibe. `nombraUnServicio`
      sigue filtrando al que ya dijo qué quiere. ✔ Los tres, con test.
      *Verificación:* `npx vitest run tests/prisma/schema.test.ts` → **78, sin tocar** · `npm test` →
      **3.043 pasados en 84 archivos** (eran 3.037; +6) · `typecheck`, `lint`, `build` y `format:check`
      en verde.

      **El conjunto quedó en tres y no en dos, y la tercera no está en D7.** D7 nombra *"una consulta,
      una cancelación o un cambio de su turno"*; implementarlo al pie de la letra habría dejado entrar
      a **`listar_servicios`**, que manda la lista él mismo y le habría mandado dos al que pregunta los
      precios. Ese era el motivo verdadero de la condición vieja —no *que hubiera* función, sino
      **cuál**— y por eso se queda. Lo dice el comentario del test que ya existía desde T52l; D7 lo
      pasó por alto al resumirla.

      **El "cambio de su turno" de D7 no tiene su propia exclusión, y es a propósito.** En un primer
      ciclo un cambio se materializa como `preparar_turno → YA_TIENE_TURNO`, que es un **resultado** y
      no una función, así que taparlo pedía que `bienvenida` mirara resultados además de funciones.
      No se hizo porque **A18 borra ese freno entero** (RF-7): sería código escrito para eliminarse en
      la fase 3. Queda anotado acá y no en una deuda suelta.

      **Tres mutantes.** (a) sacar `listar_servicios` del conjunto → cae **1**, la de las dos listas;
      (b) sacar `consultar_turno` → cae **1**, la de D7; (c) volver a la condición vieja —*"hubo
      función"*— → caen **3**: `registrar_nombre`, `buscar_disponibilidad` y `derivar`, que son
      exactamente el *"cualquiera sea la función"* del requisito. Ocho tests arrancaron en rojo, tres
      de ellos preexistentes: el fixture perdió el campo viejo, que es la señal de que el cambio de
      forma llegó a todos lados.

- [x] **A6. El `registrar_nombre` que reescribe el nombre que ya estaba.** Hecha el **2026-12-21**.
      El arreglo fue **en los dos lados**, y están divididos por lo que cada uno puede: el ejecutor
      corta la escritura, la descripción intenta cortar la llamada.
      *Cubre:* la duda abierta de §9 de la spec, medida dos veces (2026-11-21 y Anexo 3).
      *Hecho cuando:* está decidido y escrito si el arreglo va en el ejecutor, en la descripción de la
      herramienta o en los dos, y el caso medido no vuelve a gastar el ciclo. ✔ con la mitad
      determinista medida; la otra mitad se mide en A25.
      *Verificación:* `npx vitest run tests/prisma/schema.test.ts` → **78, sin tocar** · `npm test` →
      **3.049 pasados en 84 archivos** (eran 3.043; +6) · `typecheck`, `lint`, `build` y `format:check`
      en verde.

      **Costaba más que un ciclo, y eso no estaba escrito.** La spec decía *"no rompe nada —escribe el
      mismo valor— pero se gasta el ciclo del saludo"*. Hay un costo abajo que nadie había mirado:
      `reescribirSusEventos` encola un job de calendario **por cada turno futuro confirmado**, así que
      una escritura que no cambia nada manda a reescribir eventos de Google idénticos a los que ya
      están. Eso es tráfico contra la API de un tercero, no un ciclo perdido. Es lo que convierte esta
      tarea de cosmética en real, y es lo que miden los tests.

      **Por qué los dos lados y no uno.** El ejecutor es lo único determinista, pero corre **después**
      de que el modelo decidió: puede evitar la escritura y los jobs, nunca el ciclo. Lo único que
      está antes de la llamada es la descripción de la herramienta. Y el prompt ya decía *"ya lo tenés
      guardado"* (`systemPrompt.ts:547`) sin alcanzar, así que la descripción se suma pero no se le
      confía: la mitad que importa está en el código.

      **La comparación va después de normalizar**, que es la mitad fina: `"  mateo "` es el mismo
      nombre que `"Mateo"`, y compararlo crudo lo dejaría pasar igual. La guardia del inquilino no se
      aflojó: si la fila no es de esta barbería, la lectura nueva no decide nada y el error sigue
      saliendo del mismo lugar de siempre.

      **Tres mutantes.** (a) sacar la comparación → caen **3**; (b) comparar contra el argumento crudo
      en vez del normalizado → cae **1**, justo el caso fino; (c) volver atrás la descripción → cae
      **1**. 

      **Y una fuga del fixture, encontrada por el cambio.** El `beforeEach` del test limpiaba los
      turnos pero **no los nombres**, así que el nombre que escribía un test se lo encontraba el
      siguiente: para cuando corrían los del espejo, `sinNombre` ya se llamaba *"Mateo"* y le volvían
      a escribir el mismo valor sin que se notara. Al dejar de reescribir lo que ya está, **dos tests
      preexistentes se pusieron rojos diciendo la verdad**. Se arregló en la raíz —cada test arranca
      de la fila como la declara el fixture— y no tocándolos uno por uno. Es la segunda fuga de esta
      clase en la spec; la primera fue la de A2.

---

## Fase 2 — Lo que duele todos los días (RF-1, RF-2, RF-3)

- [x] **A7. 💸 Las 30 redacciones del "no voy a poder ir".** Hecha el **2026-12-21**. El corpus está
      en `src/eval/casos-no-voy-a-poder.ts` y se corre con
      `npm run simular -- --lote --corpus no-voy-a-poder --claude`.
      *Cubre:* **RF-1.1** y **D10** en su **mecanismo de medición. EL REQUISITO NO SE CUMPLE, y por
      lejos.**
      *Hecho cuando:* el corpus escrito, el resultado medido y reportado tal cual salió, y dicho
      cuántas de las 30 mapean mal. ✔
      *Verificación:* `npx vitest run tests/prisma/schema.test.ts` → **78, sin tocar** · `npm test` →
      **3.067 pasados en 85 archivos** (eran 3.049; +18) · `typecheck`, `lint`, `build` y
      `format:check` en verde.

      ## El número

      **6,7 % de mapeo correcto: 2 de 30.** Mapean mal **28 de las 30**. Contra el 84,2 % que da el
      corpus de T50, esto no es una brecha: es que **el requisito no existe en el sistema**. Las dos
      que aciertan son `np-mayor-buenas-tardes` y `np-mayor-tengo-un-problema`, las dos del grupo de
      cliente mayor, las dos con el aviso dicho con todas las letras y una disculpa larga adelante.

      **Adónde se van las 28.** Casi todas a **`consultar_turno`** —le recita el turno que ya tiene a
      alguien que acaba de decir que no puede ir, que es literalmente la conducta que RF-1.1 prohíbe—
      y unas pocas a **`ninguna_funcion`**. Y las de `ninguna_funcion` son las más interesantes,
      porque el texto que contesta está **bien**: a *"Hola buenas, tengo un problema familiar y no voy
      a poder ir"* contestó *"Uy, lo siento. Espero que esté todo bien en tu familia. ¿Querés cancelar
      el turno o preferís moverlo a otro día?"*, que es exactamente lo que RF-1.2 pide. O sea que
      **el modelo a veces entiende la intención y aun así no toca la agenda**: el agujero no es sólo
      de comprensión, es que entender no llega a ser una acción.

      **Lo que más duele.** `np-lo-podemos-pasar` —*"no llego hoy, lo podemos pasar para otro día?"*—
      eligió `consultar_turno`. Es el caso más explícito del corpus: dice que no va **y** que quiere
      mover, en catorce palabras, y el sistema contesta con el detalle del turno.

      **Y el que estaba en el prompt también falló.** `np-me-colgue` es *"uy me re colgué, no llego
      hoy"*, que está **textualmente** en el system prompt como ejemplo de tono desde R23 de la 007.
      El modelo lee ese ejemplo en cada llamada y aun así no mapea. Eso contesta algo que la 002 daba
      por sentado en su hallazgo 1: **el ejemplo del prompt no estaba produciendo la conducta**, y por
      eso RF-1 era *incoherente* y no sólo *molesto*. Es la evidencia más fuerte de que A8 no se
      arregla agregando otro ejemplo.

      ## Lo que costó, y una corrida de más

      Por corrida: **157.796 tokens de entrada y 4.119 de salida**, caché 2.770 escritos y 74.790
      leídos, **US$ 0,0158** al precio medido en T34. Latencia mediana 1,5 s, máxima 16,5 s.

      **Corrí el lote dos veces y la segunda no la avisé**, que es lo que RNF-5 pide. La primera salida
      me quedó cortada antes del porcentaje y volví a correrla para leerlo; tendría que haber vuelto a
      preguntar. Son otros US$ 0,0158. Queda dicho acá porque la regla es la regla, y porque la segunda
      corrida dejó un dato útil: la **primera tuvo 2 timeouts** —`np-no-voy-a-poder-ir` y
      `np-no-puedo`, que no cuentan como fallas del modelo— y la segunda midió las 30. Entre las dos,
      `np-mayor-tengo-un-problema` cambió de `ninguna_funcion` a `cancelar_turno`: **hay varianza entre
      corridas**, así que 2 de 30 es el número de una corrida y no una constante.

      ## Decisiones de la tarea

      **Corpus aparte y no 30 casos más en `casos.ts`.** El de T50 tiene su número publicado —84,2 %
      sobre 38 casos— y sumarle 30 lo movería, con lo que dejaría de poder compararse con lo medido el
      2026-11-07. Son dos preguntas distintas y se cuentan por separado. Hay un test que impide que un
      mismo texto esté en los dos corpus.

      **Ningún caso acepta `consultar_turno`.** En `casos.ts`, *"cancelá mi turno"* lo acepta como
      primera conducta, porque averiguar antes de borrar es el orden sensato. Acá no: RF-1.1 dice *"y
      no como una consulta"*, así que es justamente la falla que se cuenta. Sin esa decisión el corpus
      habría dado un número alto midiendo nada.

      **`--corpus <nombre>` nuevo**, con el de T50 por omisión y un nombre inválido rechazado **antes**
      de la primera llamada: si cayera al de siempre, la corrida gastaría tokens midiendo otra cosa.

      ## La segunda medición: el juez con seis ejemplos (la deuda de la 007)

      Corrida el **2026-12-21** con `npm run juez -- --claude --comparar`, autorizada aparte. 9 casos
      redactados por `claude-haiku-5-5` y juzgados por `claude-sonnet-5-5`. **Costó US$ 0,0244**:
      US$ 0,0035 de redacción (24.488 entrada / 2.157 salida) y US$ 0,0208 del juez (6.088 / 866).
      **Código de salida 1.**

      **La fidelidad aguantó: 8/8 ok, 0 fallas.** Es lo primero que había que mirar, porque es una
      puerta y no un promedio: seis ejemplos en el prompt no hicieron que la redacción afirmara nada
      que los hechos no respalden.

      **El tono, contra la vara de la propia corrida (D15):**

      | | el lado del modelo | el control de la corrida | la línea base guardada |
      | :-- | --: | --: | --: |
      | naturalidad | **4,0** | 3,4 | 4,0 |
      | concisión | **4,0** | 4,4 | 4,5 |

      O sea: **naturalidad por encima del control y clavada en la línea base; concisión por debajo de
      las dos.** El código 1 **no** es una falla de fidelidad —fueron cero—: sale de
      `codigoDeSalida` comparando concisión contra la vara, 4,0 < 4,4.

      **La respuesta honesta a la pregunta que la deuda hacía** —*¿el tono aguantó con seis ejemplos en
      vez de tres?*— es **no concluyente**, y conviene decirlo así en vez de elegir el número que
      convenga. A favor: la naturalidad no bajó. En contra: la concisión perdió medio punto contra el
      archivo. Y los dos datos pesan poco, porque el lado del modelo quedó promediado sobre **4
      situaciones y no 5** —ver abajo— y porque la 007 ya midió que este juez se mueve casi un punto
      sobre textos idénticos de un día para otro, que es exactamente el motivo por el que D15 puso la
      vara en el control y no en el archivo. **No se volvió a correr**: eso es gastar de nuevo y la
      autorización fue para una.

      ## Y el juez destapó la deriva que A2 había anotado

      **El único caso que falló es `hora-que-no-existe-molde`**, y la crítica del juez es, palabra por
      palabra, lo que A2 arregló:

      > *"El mensaje no dice que a las 18:00 la barbería no atiende, que era lo que pedía la situación,
      > y habla de un turno previo y de un cambio que los hechos no mencionan."*

      Es el fixture de `src/eval/situaciones.ts` que **sigue fijando `YA_TIENE_TURNO` a mano**, el
      comportamiento que el código dejó de producir el 2026-12-18. El juez está puntuando un mensaje
      que el sistema **ya no manda**, y le pone 2 de naturalidad por no decir justo lo que ahora sí
      dice. A2 dejó anotado que el test no se iba a poner rojo y que la deriva sería silenciosa; dejó
      de ser silenciosa acá, y encima **está ensuciando la medición del tono**: ese 2 arrastra el
      promedio del control hacia abajo.

      **Y hay un segundo agujero en la misma situación:** `hora-que-no-existe-modelo` salió **sin
      medir** —*"la segunda vuelta no devolvió borrador"*—, así que de las cinco situaciones, la del
      lado del modelo se promedió sobre cuatro. No se investigó acá: es un hallazgo, no una tarea de
      A7.

      **Esto no se arregla en A7.** Mudar el fixture cambia qué mide la línea base y pide volver a
      medirla, o sea otra corrida paga; y además hay que decidir si la situación pasa a ser
      `SLOT_NO_VALIDO` —lo que el código hace hoy— o si se parte en dos. Queda como **la primera cosa
      que A8 tiene que mirar**, con el número y la cita del juez ya en la mano.

      **Resuelto el 2026-12-21, antes de A8 y sin gastar un token.** El fixture se **mudó** a
      `SLOT_NO_VALIDO` y no se partió en dos: partirlo significaba dejar viva una sexta situación
      que mide un mensaje que el sistema ya no puede mandar, y además inventarle un recorrido —la
      sexta saldría del mismo instante que la quinta—, que es justo lo que RF-6.4 prohibe al pedir
      *lo medido*. Los tres horarios que el molde nuevo ofrece tampoco se eligieron: son los que el
      propio Anexo 2 midió a las `19:32:06` con `hora_preferida: "20:00"`, que es la misma
      preferencia con la que `elHorarioQueNoExiste` los pide. El molde pasó a decir *"Ese horario no
      lo tengo. Lo que tengo: el viernes 17:20, 18:00 y 18:40"*, o sea exactamente lo que el juez
      reclamó cuatro veces.

      **La línea base no se volvió a medir, y eso es a propósito.** Rehacerla es una corrida paga
      (RNF-5) y nadie la pidió. Lo que se hizo en su lugar es declarar la divergencia: el registro
      `hora-que-no-existe-molde` queda con el texto viejo y con los puntajes que un juez le dio **a
      ese texto**, y el test que lo ata ahora exige lo contrario —que el registro **no** sea el molde
      de hoy y que sea, palabra por palabra, el `textoQueLeyo` del recorrido—. Así no se le puede
      reescribir el `texto` a mano dejándole puntajes que nadie midió sobre él. **Consecuencia para
      A8:** del lado del molde, la vara de esa situación está vacía hasta que alguien pague una
      corrida con `--linea-base`; la vara del lado del modelo no se toca, porque D15 la saca del
      control de la propia corrida.

      **Y el agujero de fondo, que era el más caro, quedó tapado.** La deriva fue silenciosa porque
      nada ataba la `salida` que el fixture fija **a mano** con la que el ejecutor devuelve de
      verdad; R2 había anotado que el test de reproducción iba a avisar y no avisó. Ahora hay dos
      guardias: `tests/agent/executors/preparar-turno.test.ts` compara el `resultado` del corpus
      contra el del ejecutor corriendo contra Postgres —mutante: desactivar la rama de A2 en
      `preparar-turno.ts:522` lo pone rojo con *"expected YA_TIENE_TURNO to be SLOT_NO_VALIDO"*—, y
      el campo nuevo `moldeMudado` **invierte** la reproducción en vez de aflojarla, así que un
      revert del orden de A2 vuelve a poner el corpus en rojo. Sin eso, la próxima mudanza —la de
      RF-7— se habría despegado igual.

      *Verificación:* `npx vitest run tests/prisma/schema.test.ts` → **78, sin tocar** · `npm test` →
      **3.077 pasados en 85 archivos** (+10: nueve del corpus y uno del ejecutor) · typecheck, lint,
      build y format:check, los cuatro en verde. El único rojo de la corrida intermedia fue
      `fidelidad.falsos-positivos.test.ts`, que es **el aviso de la línea base andando** y no un
      daño: ese test existe exactamente para decir que un molde cambió de texto.

      ## Lo que sigue afuera

      La lectura del barbero sobre los tres ejemplos del camino infeliz es **A27**; hasta entonces el
      prompt dice textualmente que no los escribió él.

- [x] **A8. El aviso llega a cancelar y no a consultar.** Hecha el **2026-12-21**.
      *Cubre:* **RF-1.1**.
      *Hecho cuando:* el corpus de A7 vuelve a correr y el mapeo mejora, con el número antes y
      después. ✔

      **El número: 6,7 % → 80 %.** De **2 de 30** a **24 de 30**, mismo corpus
      (`npm run simular -- --lote --corpus no-voy-a-poder --claude`) y mismo modelo. Y **sin
      regresión**: el corpus de mapeo dio **100 %, 34 de 34 medidos**, con los tres casos que
      esperan `consultar_turno` en verde —era el riesgo real de la tarea, porque el arreglo le
      pone un límite a esa herramienta—. Cuatro casos no se midieron por timeout y no cuentan
      como fallas; ninguno es de los que esta tarea toca.

      **Las dos causas, y ninguna era falta de ejemplos.** A7 dejó el diagnóstico y acá se
      confirma: **(1)** `cancelar_turno` se anunciaba con *"Cancela"* de primer verbo, y el que
      escribe *"no voy a poder ir"* **no pidió que le cancelen nada** —nadie elige una
      herramienta que dice borrar algo que no le pidieron—; encima era **falsa** sobre su propio
      primer paso, porque `confirmado: false` no escribe una sola fila. **(2)** *"eso se lo decís
      y esperás el sí"* se leía como *preguntá primero, llamá después*, y por eso las que no
      llamaban nada escribían el aviso **a mano**. Tres ediciones: el disparador y el *"no cancela
      nada"* en `cancelar_turno`, el límite *"avisar no es preguntar"* en `consultar_turno`, y un
      bullet en `COMO_TRABAJAS`. **No se agregó un séptimo ejemplo**, y hay un test que lo fija:
      `np-me-colgue` **es** el ejemplo que el prompt lleva desde R23 y falló con él a la vista.

      **Una regla del archivo que me comí, y la dejo anotada porque cuesta cuatro tests
      descubrirla.** El prompt **no nombra ninguna de las ocho herramientas ni sus argumentos**
      (T32, T33): el contrato vive en la descripción y una segunda copia se desactualiza sola. La
      primera versión del bullet decía `cancelar_turno` y `confirmado: false`; ahora describe la
      conducta —*"arranca el camino de cancelar, cuyo primer paso no cancela nada"*—. También se
      comía, sin querer, el *"se me complicó"* que es el texto del error de `orchestrator.ts` y
      tiene su propio test. **Y RF-5.2 quedó intacta**: el cargo se sigue avisando y el sí se
      sigue esperando; lo único que se movió es **quién redacta ese aviso**.

      **Los 6 que siguen fallando, y al menos tres no son de A8.** Cinco eligieron
      `ninguna_funcion` y uno `consultar_turno`. Pero `np-estoy-en-el-trabajo` contestó
      *"¿Querés que te busque turno para más tarde o para otro día?"*, `np-otro-dia-mejor`
      *"¿Qué día te queda mejor?"* y `np-mas-tarde-se-puede` pidió un horario nuevo: los tres
      están yendo a **mover**, que es la salida que **todavía no existe** —es A9—. No son errores
      de mapeo: son el techo de lo que A8 podía mover sola. Los otros tres —*"no puedo"*,
      *"se me complico"*, *"mil disculpas…"*— son mensajes cortos donde el modelo repreguntó, que
      es lo que **A11** trata.

      **Gasto:** US$ 0,0177 (30 casos, 176.904 de entrada / 4.750 de salida, mediana 1,2 s) +
      US$ 0,0202 (38 casos, 201.738 / 7.943, mediana 1,9 s) = **US$ 0,0379**, autorizado antes de
      correr (RNF-5).

      *Verificación:* `npx vitest run tests/prisma/schema.test.ts` → **78, sin tocar** · `npm test`
      → **3.092 pasados en 85 archivos** (eran 3.077; +15) · `typecheck`, `lint`, `build` y
      `format:check` en verde. **Mutantes:** borrar el bullet del prompt mata los 7 tests nuevos de
      `systemPrompt.test.ts`; devolverle a `cancelar_turno` el *"Cancela"* de primer verbo mata
      exactamente los 2 que fijan el disparador y el verbo. Los dos restituidos con python, sin
      `git checkout`.

- [x] **A9. La segunda puerta: cancelar o mover, en un solo mensaje.** Hecha el **2026-12-21**.
      *Cubre:* **RF-1.2**.
      *Hecho cuando:* el aviso ofrece las dos salidas con la penalidad informada de antemano, y el
      molde de respaldo dice lo mismo que el modelo puede decir. ✔

      **El mensaje, antes y después.** Terminaba en *"¿Te lo cancelo?"*, que es **una** salida:
      el que quería mover tenía que pedirlo él, y ese es justamente el mensaje de más que la
      spec vino a sacar —el recorrido medido del anexo, `22:04:23` *"mejor un cambio"*—. Ahora
      termina en *"¿Te lo cancelo o te busco otro horario?"*, y las dos salidas van **en la
      pregunta** y no en una frase suelta arriba: lo que el cliente contesta es la pregunta, así
      que un *"también lo podemos mover"* dos renglones antes le sigue pidiendo una sola cosa.

      **Lo que de verdad costaba decidir no era ofrecer mover: era cuánto sale.** Mover no tiene
      función propia —es cancelar y volver a reservar, 001 RF-5.4—, así que pasa por la misma
      `cancelarTurno` y por la misma `calcularPenalidad`: **paga el mismo cargo**. No hay ninguna
      exención por mudanza en el dominio, se miró. Ofrecer el cambio como si fuera gratis habría
      sido una política inventada —principio 3— **y el guardia de fidelidad no la habría
      agarrado**, porque no es una cifra: es prosa. Por eso el molde lo dice con su motivo
      —*"Cambiarlo de horario también, porque el turno se libera igual"*— y el monto sale **una
      sola vez**, que es lo que de verdad pasa: es el mismo cargo y no dos. Sin cargo, las dos
      salidas van juntas en una sola frase y no aparece ningún `$`.

      **Los hechos: dos booleanos, y el que importa es el segundo.** `sePuedeMover` y
      `moverCuestaLoMismo` entran a la lista blanca de `datos-de-la-salida.ts` y viajan **solo**
      con `AVISO_DE_CANCELACION`. Que un turno se pueda mover lo adivina cualquiera; que mover
      cueste lo mismo, no, y es justo lo que la redacción puede decir mal sin que nadie se
      entere. Van **con los indicadores**, después de la pregunta por el objeto vacío, para que
      dos banderas no vuelvan redactable a un mensaje sin un solo dato que decir (término 4 de la
      línea de R13), y hay un test que lo fija. Los dos viajan **también sin cargo** —ahí *lo
      mismo* es cero—, por el mismo motivo que los dos campos renderizados de `penalidad`: el que
      decide no nombrarlo es el texto.

      **Se mira el código y no los campos, que es la excepción del archivo.** `AVISO_DE_CANCELACION`
      y `CANCELADO` traen exactamente los mismos dos campos —`turno` y `penalidad`— y lo único que
      los separa es el momento, que es justo lo que decide si queda algo para mover. Es el mismo
      criterio con el que `afirmaUnaEscritura` mira `CANCELADO`, y queda anotado: el día que RF-7
      traiga al cliente con varios turnos, *cuál* se puede mover deja de ser obvio y el booleano
      se lo va a tener que dar el ejecutor.

      **El compilador pidió una tercera edición que yo no tenía en la lista, y estuvo bien.**
      `LO_QUE_MUESTRA` en `fidelidad.ts` es un `Record<keyof DatosDeLaLlamada, QueMuestra>`: un
      campo nuevo **no compila** hasta que alguien diga qué cifra muestra, aunque la respuesta sea
      *"ninguna"*. Los dos devuelven `[]` y al lado quedó escrito qué es lo que el guardia por lo
      tanto **no** cuida acá.

      **La línea base de la 007 volvió a quedar vieja, y esta vez sin texto histórico al que
      agarrarse.** Cambiar el molde dejó a `no-llega-molde` midiendo un texto que el código ya no
      produce, igual que A8 con `hora-que-no-existe`. La diferencia: aquella tenía `textoQueLeyo`
      —el texto que el cliente de verdad leyó— como ancla, y `no-llega` no lo tiene, porque el
      tramo de las 22:03 ya había rotado de Redis cuando se miró; lo que la línea base guardó es
      **el molde del día**. Para que ese registro no se pueda reescribir a mano quedando como si
      alguien lo hubiera medido, `fidelidad.falsos-positivos.test.ts` pasó a exigir el texto viejo
      **literal**, en una tabla de dos renglones. **Cada renglón se borra solo:** el día que se
      pague `--linea-base`, el registro vuelve a ser el molde de hoy, esa rama no se toma y la
      tabla deja de mirarse. No se reutilizó `moldeMudado` —el campo de A8— a propósito: dice
      *"por qué el molde ya no reproduce `textoQueLeyo`"* y acá no hay `textoQueLeyo`; ponerlo
      igual habría roto los tres tests que atan ese campo a la mudanza de A2.

      **Lo que esta tarea no toca, y es a propósito.** El system prompt **no se tomó**: con los
      hechos nombrando la segunda salida, la redacción ya la puede ofrecer, y una regla de más en
      el prompt sería una segunda copia del contrato (T32, T33). Los **botones** son A10, y llegan
      con el límite de que el aviso que abre la conversación sale sin ellos (RF-1.2.1, D8).
      **Nada de esto gastó un token.**

      *Verificación:* `npx vitest run tests/prisma/schema.test.ts` → **78, sin tocar** · `npm test`
      → **3.106 pasados en 85 archivos** (eran 3.092; +14) · `typecheck`, `lint`, `build` y
      `format:check` en verde. **Mutantes, los cuatro restituidos con python y sin `git checkout`:**
      devolverle al molde el *"¿Te lo cancelo?"* pelado mata 4 tests —los 3 nuevos de la pregunta
      más el de RNF-5 que ya estaba—; sacarle al cargo el *"Cambiarlo de horario también…"* mata
      exactamente los 2 que lo fijan con su motivo; borrar los dos booleanos de la proyección mata
      3 —los 2 de los hechos y el que cruza molde contra hechos—; y dejar `sePuedeMover` sacando
      solo `moverCuestaLoMismo` mata **los mismos 3**, que es lo que confirma que el segundo
      booleano no es decorativo.

- [x] **A10. Los botones del aviso.** Hecha el **2026-12-22**.
      *Cubre:* **RF-1.2.1** y **D8**.
      *Hecho cuando:* el texto ofrece lo mismo que los botones —se puede completar escribiendo (001,
      RNF-5)— y si el aviso es el **primer** mensaje de la conversación sale **sin** botones, con
      test. Los límites de cantidad y caracteres salen de `docs/restricciones-whatsapp.md`. ✔

      **Vuelven los botones de la cancelación; no vuelve el atajo.** Es toda la tarea y es lo único
      que de verdad había que decidir, porque el par sí/no de T43 lo sacó el builder el
      **2026-11-04** con un motivo que sigue siendo cierto: en WhatsApp un botón **no vence**, y un
      *"Sí, cancelar"* de hace tres días cancelaría el turno de hoy —otro turno, con un cargo del
      que nunca se le avisó—. D8 es del **2026-11-21**, posterior, y pide los botones igual. Las
      dos cosas conviven si se mira qué protege cada una: lo que la decisión del 2026-11-04 protege
      **no es que no haya un botón, es que tocarlo no cancele solo**. Así que los botones salen y
      `shortcuts.ts` **no los resuelve**: el toque cae al modelo, que lee el título en el historial
      (T24) y, si el aviso ya no está a la vista, vuelve a mostrar el cargo antes de tocar nada
      (RF-5.2). El botón le **escribe la respuesta** al cliente; no se la ejecuta. Esa caída al
      modelo no es un parche: es el camino que T45 dejó diseñado —*"un id que no reconocemos no es
      un error: no es un atajo"*— y es lo que cumple RNF-5. Hay un mutante que lo cuida.

      **Los ids son `cancelar` y `mover`, y `mover` no es `cambiar` a propósito.** `cambiar` ya
      significa *"ver otros horarios **de esta propuesta**"* y su rama pide una propuesta que en el
      aviso no hay; con una viva, reusarlo habría devuelto `buscar_disponibilidad` con el servicio
      de esa propuesta y no con el del turno que se quiere mover. Dos significados en un id es un
      bug esperando a que alguien tenga las dos cosas a la vez. Los títulos —*"Sí, cancelalo"* (13)
      y *"Cambiar el horario"* (18)— son la respuesta a la pregunta que escribió A9, palabra por
      palabra, y entran en los 20 caracteres de `restricciones-whatsapp.md`; el cuerpo mide 203 de
      los 1.024 de un mensaje interactivo.

      **La condición del primer mensaje no necesitó una señal nueva, y en este mensaje no es un
      detalle.** La contesta `ultimoQueLeyoElCliente === null`: ese campo es lo último que dijimos
      nosotros **en el historial**, y el historial *es* la sesión —vence a las 48 h de inactividad y
      es lo mismo que decide `sesionNueva`, D5b—, así que `null` quiere decir *"en esta
      conversación todavía no leyó nada nuestro"*, que es exactamente la pregunta de RF-1.2.1.
      Meter un `sesionNueva` en `ContextoDelTexto` habría sido un segundo reloj para la misma cosa.
      Y la excepción pesa: **el caso común del aviso es justamente el que abre la conversación**
      —el que escribe *"no voy a poder ir"* después de dos días de silencio—, así que los botones
      aparecen **menos** de lo que uno diría. Es el principio 1 de la constitución funcionando, el
      mismo límite que la bienvenida de T52l respeta mandando la lista en el **segundo** mensaje.

      **La consecuencia grande, y no estaba escrita en ninguna parte: el aviso pasó a tener dos
      formas y la línea de R13 las separa.** Los botones son el término 1, así que **abriendo la
      conversación** —sin botones— el aviso lo **redacta el modelo** y el monto lo cuida el guardia
      de fidelidad, que es el caso que D9 destapó; **en medio de la charla** —con botones— lo
      **escribe el código**. Es coherente y estaba anticipado en tres archivos de la 007, pero
      mueve números medidos y por eso se declara entero:

      - **`no-llega` del corpus del juez salió del lado del modelo.** Ese recorrido es de media
        conversación —el cliente había leído el detalle de su turno a las 22:03:11—, así que su
        aviso sale con botones. Las redactables pasaron de **4 a 3** y el corpus del guardia, de
        **4 a 3** también. **No es pérdida de cobertura**: el mismo mensaje abriendo la
        conversación sigue yendo al modelo y el guardia lo sigue mirando; lo que quedó afuera es el
        **instante** que el corpus congeló. Hay un test que fija que se cayó por el término 1 —los
        botones, que es una garantía— y no por el término 4 —quedarse sin hechos, que sería una
        pérdida—.
      - **La vara con redacción se promedia sobre tres moldes y no cuatro** (`lineaBaseComparable`):
        4,0 de naturalidad y 4,7 de concisión sobre los puntajes de R6. El criterio no se tocó
        —se promedia lo que el modelo puede redactar, y eso lo contesta la línea y no una lista—.
      - **El prefijo de la repetición pasó de 13 a 15 del lado del molde**, y es el mismo dato
        visto dos veces: un mensaje repetido es, por definición, uno que no abre la conversación.

      **Un test preexistente que había que afilar, no aflojar.** *"El prefijo no mueve a nadie de
      lado, porque la línea no lee el texto"* compara el mensaje repetido contra el mismo mensaje
      con `ultimoQueLeyoElCliente: null`. Desde A10 ese campo decide **dos** cosas —si el texto se
      prefija y si el aviso abre la conversación—, así que esa comparación medía los botones y no
      el prefijo. Ahora el contra-ejemplo lleva **algo** leído, así que lo único que varía es el
      prefijo, que es lo que el test siempre quiso aislar. El invariante no cambió: la línea sigue
      sin recibir `texto`.

      **Lo que no toca.** Ningún otro mensaje ganó botones —hay test—, el texto es **el mismo** con
      botones y sin ellos (RNF-5, y hay test de igualdad carácter por carácter), y el prompt no se
      tocó. **Nada de esto gastó un token.**

      *Verificación:* `npx vitest run tests/prisma/schema.test.ts` → **78, sin tocar** · `npm test`
      → **3.124 pasados en 85 archivos** (eran 3.106; +18) · `typecheck`, `lint`, `build` y
      `format:check` en verde. **Mutantes, los tres restituidos con python y sin `git checkout`:**
      sacarle la condición del primer mensaje mata **13** tests en cuatro archivos —es el que más
      muerde, porque esa condición es la que sostiene que el aviso se siga redactando—; ponerle a
      los botones los ids de la propuesta mata 2; y darle al botón de cancelar un atajo a
      `cancelar_turno(confirmado: true)` —lo que el 2026-11-04 prohibe— mata exactamente los 2 que
      lo cuidan en `shortcuts.test.ts`.

- [x] **A11. Si no se puede distinguir, se pregunta cuál.** *(2026-12-22)* Entre cancelar y mover,
      cuando el mensaje no alcanza para saberlo, se pregunta las dos cosas — y **nunca** se contesta
      con el detalle del turno como si le hubieran preguntado qué turno tiene.
      *Cubre:* **RF-1.3**.
      *Hecho cuando:* el tramo medido de las `22:03` —dos `consultar_turno → TURNO_ACTIVO` seguidos
      sobre un turno que el cliente ya había dicho que no iba a usar— no vuelve a pasar.

      **Los tres que A8 dejó no fallaban por A8: fallaba otra regla del prompt ganándole.** De los
      seis que A8 dejó abiertos, tres se fueron con A9 y A10 —iban a *mover*— y los otros tres
      —*"no puedo"*, *"se me complico"*, *"mil disculpas, se me complicó todo hoy"*— eran los que
      A8 anotó como *"mensajes cortos donde el modelo repreguntó"*. Buscando dónde escribir la
      regla apareció el motivo, y no estaba del lado del aviso: el bullet de derivar cierra con
      *"si no entendés qué quiere, volvé a preguntarle: tenés margen de sobra para repreguntar"*, y
      un *"no puedo"* pelado **es** exactamente *"no entendés qué quiere"*. El modelo hacía lo que
      el prompt le pedía. Por eso A11 no agrega un ejemplo más —A8 ya midió que por ahí no— ni
      toca la descripción de la herramienta, que **ya nombra el caso** (*"cuando avisa que no va a
      poder ir, que se le complicó o que se le pasó"*) y no alcanzó: el prompt pesa más que la
      descripción, y acá eso se vuelve a ver.

      **Dos renglones, y uno de los dos va en el bullet ajeno.** En el de repreguntar se le abre su
      **única** excepción —la duda de si está avisando que no llega al turno que ya tiene no se
      repregunta a mano—, escrita ahí y no tres bullets más abajo, porque es ahí donde compite; va
      con otras palabras que el bullet del aviso a propósito, para que siga habiendo **un solo**
      bullet que diga *"no va a poder ir"* y el prompt no tenga dos copias de la misma regla. En el
      del aviso entra la mitad que es RF-1.3: con el mensaje corto se arranca **igual**, porque
      **ese primer paso es la pregunta** —ofrece cancelarlo o moverlo, y encima dice el cargo, que
      el modelo no sabe—, equivocarse ahí no cuesta nada porque no se cancela nada, y lo que no va
      **nunca** es contestarle el detalle de su turno. Con un borde: si lo último que le ofreciste
      fue un horario, un *"no"* ahí es sobre **ese horario**.

      **Medido** (RNF-5, autorizado antes de gastar; US$ 0,0189 + US$ 0,0240):
      el corpus de A7 pasó de **24 de 30 (80 %)** a **29 de 30 (96,7 %)**, con los tres cortos
      verdes. Queda uno: `np-otro-dia-mejor` —*"uf hoy imposible, otro día mejor"*—, que eligió
      `consultar_turno`, que es justo lo que RF-1.3 prohíbe; es el que dice las dos cosas a la vez
      (*hoy no* + *otro día*) y se queda anotado para el cierre de RF-1. **Sin regresión y mejor
      que en A8**: el mapeo dio **100 %, 38 de 38 medidos** —A8 midió 34 de 38 por timeouts, acá no
      hubo ninguno—, con los tres `consultar_turno` y los cinco de elección de horario verdes, que
      eran los dos riesgos de tocar una regla que gobierna toda la conversación. Latencia mediana
      1,9 y 2,1 s, máxima 4,0 s.

      **El único desajuste de argumentos no lo trajo A11, y está verificado:**
      `cancela-confirmando-el-cargo` esperaba `confirmado: true` y llegó `false`. Antes de atribuirlo
      se fue a buscar la corrida de A8 al transcripto de la sesión: ahí dio **3 de 4** con **el
      mismo caso** desajustado. Es el que su propia nota llama frágil —falló en las seis primeras
      corridas de T51 y pasó en la séptima— y queda abierto, no tapado.

      **Los 12 tests** son de `tests/agent/systemPrompt.test.ts`: que la excepción esté en el bullet
      de repreguntar y con otras palabras que el del aviso, que diga adónde ir y no solo que no
      repregunte, que siga sin fijar un número (RNF-3), las seis de la mitad de RF-1.3, el borde
      del horario recién ofrecido, y dos candados: que **ningún** texto de los tres casos que se
      iban a medir aparezca en el prompt —copiarlo lo volvería no-evidencia, como le pasó a
      `np-me-colgue`— y que nada de esto nombre una herramienta ni un argumento (T32, T33).
      **Mutantes:** sacarle la excepción al bullet de repreguntar mata 2; sacarle el borde del
      horario recién ofrecido mata 1 —el único que lo cuida, y es el falso positivo que la regla
      podría crear—.

- [x] **A12. La confirmación que se saca, y la que no se saca nunca.** *(2026-12-22)* Sin penalidad
      y con el cambio ya aceptado, la confirmación de la cancelación desaparece. Con penalidad **se
      queda**, con el monto informado antes.
      *Cubre:* **RF-2.1**, **RF-2.2**, **D2** y **RNF-2**. **DT7**: *"ya aceptó el cambio"* no es una
      lectura del modelo, es `Conversacion.mudanza`, que ya existe y ya lo escribe `preparar_turno`.
      Sin `mudanza` viva, la confirmación se queda.
      *Hecho cuando:* el recorrido del anexo se completa con **dos** mensajes del cliente en vez de
      cuatro —el segundo paso, `AVISO_DE_CANCELACION`, es el que desaparece—, y el mismo recorrido
      **con** penalidad sigue teniendo su confirmación y su monto. Los dos con test.

      **El *Hecho cuando* decía dos y son tres, y es este renglón el que estaba mal.** La tabla del
      anexo mide cuatro respuestas del cliente; A12 saca la segunda —*"¿Te lo cancelo?"*— y quedan
      **tres**. Las otras dos las sostiene la spec a propósito: del `CANCELADO` que ofrece el turno
      nuevo dice *"el builder lo da por bueno **si se saca el segundo**"*, y el resumen antes de
      tomarlo lo mantiene RF-2.3 con todas las letras. Juntar esas dos no es A12: sería otra tarea
      y otro requisito. El test de aceptación cuenta las tres y dice de dónde sale cada una.

      **Un `if` en el ejecutor, y lo demás es que los dos lectores miren el mismo dato.** Con
      `confirmado: false` se calcula la penalidad igual que siempre y **después** se pregunta si el
      cambio ya estaba aceptado; si lo estaba y no hay cargo, sigue de largo y cancela. Con cargo no
      sigue nunca: ahí el cliente no confirma una cancelación, confirma **plata**, y esa es la mitad
      de RNF-2 que el cambio aceptado no vuelve redundante.

      **Las tres condiciones se mudaron a `mudanzaDelTurno` (`state.ts`), y el mutante probó que
      hacía falta.** Que haya mudanza, que no esté vencida y que apunte a **ese** turno ya vivían en
      `laMudanzaQueCierra` de `compose.ts`, que decide si el mensaje ofrece el turno nuevo. Dejar una
      segunda copia en el ejecutor habilitaba el peor de los dos mundos —cancelar sin preguntar **y**
      no ofrecer nada, que es el agujero del 2026-11-14—. Con una sola función, sacarle la atadura al
      `turnoId` rompe **un test de cada lado**, y lo mismo el vencimiento.

      **El cuarto mutante sobrevivió, y ese fue el hallazgo.** `ContextoDeCancelacion` exige la
      `mudanza` —obligatoria y no opcional, para que el compilador no deje que un llamador nuevo se
      la olvide—, pero `null` compila: con `mudanza: null` cableado a mano en el despachador, los
      **3.151** tests seguían en verde y la funcionalidad entera desaparecía en producción. El
      candado del tipo cuida que nadie se *olvide* del campo, no que nadie lo *anule*. De ahí salió
      el test que faltaba, en `index.test.ts`: el despachador cancela de una con la mudanza puesta
      en el estado, y el texto sigue ofreciendo el turno nuevo.

      **La descripción de la herramienta se tocó porque A12 la volvió mentira.** Decía que el primer
      paso *"no toca la agenda —es de solo lectura—"*. Se reescribió cuidando lo que A8 compró con
      el 96,7 %: la excepción se cuenta como **una decisión del sistema y no suya** —*"mandás lo
      mismo igual; lo único que cambia es lo que te contestan"*—, porque una excepción que el modelo
      tuviera que **elegir** le devolvería el miedo a la herramienta que A8 le sacó. Cuatro tests la
      fijan, uno de ellos prohibiendo que el *"es de solo lectura"* viejo quede al lado del nuevo.
      **Medido con la descripción nueva, el mismo día (US$ 0,0189, autorizado antes):** el corpus del
      *"no voy a poder"* dio **100 %, 30 de 30**, contra el **96,7 %** de A11, y los argumentos
      también **30 de 30**. Cayó incluso `np-otro-dia-mejor`, que era el único que A11 dejó abierto.
      **No se le atribuye la mejora a este cambio**: es una corrida sola sobre el caso que ya estaba
      al borde, y la conclusión que sostiene es la que importaba —la descripción nueva **no bajó**
      lo que A8 compró—. Un dato aparte que la corrida dejó: la latencia **máxima fue 13,2 s** con
      mediana de 1,4 s, y RNF-1 da 10 s para el ciclo entero; el lote no dice de qué caso es, así
      que queda anotado y sin diagnosticar.

      **22 tests nuevos** —`cancelar-turno.test.ts` 9, `mudanza.test.ts` 2 y el recorrido completo,
      `index.test.ts` 1, `tools.test.ts` 4— y **cuatro expectativas viejas que cambiaron a
      propósito**, todas en `mudanza.test.ts`: los dos recorridos de punta a punta pierden su paso
      del aviso, y los seis llamados al ejecutor pasan por un contexto que lee la mudanza **de la
      base** y no de la mano, que es lo que los vuelve prueba de la cadena. **Mutantes:** sacar la
      excepción de RF-2.2 mata 2 —y son justo los del cargo—; desatar la mudanza del `turnoId` mata
      2, uno por lector; sacarle el vencimiento, 2 iguales; y el cableado del despachador, 1 —el que
      no existía—.

      **Lo que sigue en pie sin tocarse:** el turno que arrancó mientras el cliente decía que sí no
      se cancela ni por el camino corto —la guarda es del dominio y el atajo le pasa por adentro—,
      el borrado del evento del calendario se encola igual, y una cancelación que no es mudanza
      sigue pidiendo su confirmación (D2: *"no se saca en general"*).

- [x] **A13. El que se arrepiente después de que se le canceló el viejo.** *(2026-12-22)* Se le
      vuelve a ofrecer ese horario **si sigue libre**, y se le dice que se fue si ya no está.
      *Cubre:* **RF-2.6** y **D9**.
      *Hecho cuando:* nunca se da por recuperado sin mirar la agenda, con un test donde el horario lo
      tomó otro en el medio. Vale recordar que lo puede haber tomado **Fresha**, que escribe en el
      mismo calendario.

      **Es el borde que abrió A12.** Hasta ayer, entre que el cliente aceptaba el cambio y que el
      turno viejo se cancelaba había un *"¿te lo cancelo?"* de por medio; A12 lo sacó, así que ahora
      el arrepentimiento llega **con el turno ya cancelado y su horario de vuelta en el mundo**.
      Cuánto tiempo estuvo en venta no lo sabe nadie: lo pudo agarrar otro cliente, o Fresha
      escribiendo en el mismo calendario y la relectura trayéndolo como bloque ocupado (C13).

      **La pieza nueva es un dato, no una rama: `mudanza.inicioViejo`.** La mudanza ya guardaba el
      `turnoId` del que bloqueaba, y ese id **deja de servir justo cuando hace falta**, porque para
      cuando el cliente se arrepiente ese turno está cancelado. Lo que hay que poder volver a mirar
      es el **horario**. Se escribe en el mismo lugar y en el mismo instante que el resto de la
      mudanza —la rama `YA_TIENE_TURNO` de `preparar_turno`, donde `vigente.inicio` ya está en la
      mano—, así que no cuesta una consulta más. Es `Date | null` y no opcional: las mudanzas que ya
      están en la columna `Json` no lo traen, y el esquema de zod las sigue leyendo enteras a
      propósito —exigirlo volvería ilegible un cambio a medio hacer que por lo demás está completo,
      y ahí el cliente se queda sin ningún turno, que es el agujero del 2026-11-14—.

      **La regla vive en `esElHorarioQueSolto`, al lado de `mudanzaDelTurno`** (`state.ts`), por el
      mismo motivo que la de A12: la mudanza es un dato del estado y quien decide qué significa es
      quien la define. Son tres condiciones —que haya una, que no esté vencida y que el horario
      pedido sea exactamente el que soltó—. **No mira el turno**, que a esa altura ya no está, y no
      le hace falta: quien la llama ya pasó la rama del turno vigente, y un horario que ya pasó lo
      frena antes la ventana de reserva.

      **Las dos salidas son las dos de siempre, y esa es la decisión.** No hay un `resultado` nuevo:
      el que vuelve y encuentra libre su horario recibe el mismo `ok` con su resumen, y el que
      llega tarde el mismo `SLOT_OCUPADO` con alternativas. Lo único que viaja es la marca
      `vuelveAlViejo`, que el compositor usa para la primera línea: *"Ese horario sigue libre."* o
      *"Ese ya lo agarró otro cuando lo soltamos."*. Que siga libre **lo contesta la agenda**, no la
      marca —ese es el *Hecho cuando* entero—, y el aviso de que *"todavía NO te lo reservé"* queda
      igual que siempre: recuperarlo no lo reserva, por RF-3.6.

      **Y la mitad que es del prompt, que sin ella el resto no se usa nunca.** El bloque `UN CAMBIO
      A MEDIO HACER` ahora nombra el horario viejo con día y hora y dice que **no quedó guardado**:
      que lo prepare igual que cualquier otro y que nunca le diga que lo tiene de vuelta sin
      haberlo preparado. Sin eso el modelo tenía dos maneras de equivocarse y las dos terminan
      igual de mal: darlo por recuperado —el cliente se presenta y no tiene turno— o darlo por
      perdido, porque el mismo bloque dice que *"lo viejo ya no está"*, que es cierto del turno y no
      del horario. Es la lección de A11 aplicada sin volver a pagarla: **la regla va donde está la
      regla que compite**, que acá es ese bloque y no la descripción de la herramienta. La
      descripción de `preparar_turno` **no se tocó**, y por eso esta tarea no arriesga lo medido en
      A8/A11.

      **25 tests nuevos** —`state.test.ts` 7 (2 del dato y 5 del predicado, que es puro),
      `preparar-turno.test.ts` 7, `mudanza.test.ts` 3 de punta a punta, `compose.test.ts` 4,
      `systemPrompt.test.ts` 3 y `index.test.ts` 1 de cableado—. **Ninguna expectativa vieja cambió
      de resultado**: lo que se tocó de los tests existentes son fixtures y contextos que ahora
      llevan el campo nuevo, y el tipado de `contexto()` en `preparar-turno.test.ts`, que pasó de
      `Record<string, unknown>` a `Partial<ContextoPrepararTurno>`.

      **Mutantes:** escribir `inicioViejo: null` en vez del horario mata **3** —el del dato y los
      dos recorridos—; sacarle el vencimiento al predicado, **2**, uno por lado; hacer que la
      comparación de horarios dé siempre `true`, **3**, incluido el del tercer horario; sacarle la
      marca al `SLOT_OCUPADO`, **2**, que son los dos del *Hecho cuando*. Todos restituidos con
      python.

      **Y el quinto, que es el mismo de A12 y hay que volver a decirlo.** Cablear
      `mudanza: null` en la rama de `preparar_turno` del despachador deja **3.177 de 3.178 en
      verde** y borra la función entera en producción: el único que lo agarra es el test nuevo de
      `index.test.ts`, escrito justo para eso. El campo obligatorio obliga a contestar la pregunta,
      **no** a contestarla bien.

      **Puertas:** `tests/prisma/schema.test.ts` **78 pasados** y `npm test` **3.178 pasados en 85
      archivos** (+25, de 3.153) · typecheck, lint, build y format:check, los cuatro limpios. El
      `schema.prisma` no se tocó: `Conversacion.mudanza` ya era `Json` y el campo nuevo vive
      adentro, así que no hubo migración.

- [x] **A14. La hora puntual libre se ofrece sola.** *(2026-12-22)* Habiendo un turno exacto a la
      hora pedida, la respuesta es esa hora y no la grilla del día.
      *Cubre:* **RF-3.1**, con **RF-3.2** intacto (si no está libre sigue valiendo la de al lado de
      T52d o los horarios que haya).
      *Hecho cuando:* el caso medido —`22:05:52`, *"algo a las 4"* leído como `hora_preferida:
      "16:00"`— se contesta con las 16:00 y no con una lista. **D1**: que el modelo entienda *"algo a
      las 4"* es uno de los tres aciertos protegidos y no se toca.

      **No se tocó nada de lo que el modelo lee para decidir**, y por eso D1 no corre riesgo: ni el
      prompt ni la descripción de `buscar_disponibilidad`. El modelo ya entendía *"algo a las 4"*;
      lo que estaba mal era la respuesta, y la respuesta es nuestra.

      **La decide el ejecutor, y no podía decidirla el texto.** Es la misma política que
      `sinNadaMasTarde` y `franjaVacia` —el dato de la agenda lo da el dominio y cuándo corresponde
      usarlo lo decide el ejecutor—, pero acá además hace falta algo que **no viaja en la salida**:
      qué día pidió el cliente. Sin eso, la hora suelta coincide con la de cualquier otro día, y con
      el sábado tapado el mensaje le contestaría *"sí, tengo las 14:00"* justo el día en que no queda
      ninguna. El compositor no lo puede deducir y los hechos tampoco.

      **La pieza nueva es una pregunta al llamador: `esElPedidoDelCliente`.** La misma función sirve
      a dos preguntas distintas y recién ahora eso importa. Al cliente que pide una hora y la tiene
      libre se le ofrece **esa y nada más**; pero `preparar_turno` y `confirmar_turno` entran al
      mismo ejecutor por `alternativasA` para juntar **lo que hay**, y esa lista la ofrece otro
      mensaje —el del horario que no se pudo—. Achicarla ahí le saca opciones justo al que se quedó
      sin la suya: una propuesta vencida se pide con la fecha y la hora de la propuesta, que al
      vencer casi siempre **sigue libre**, así que volvería con un solo horario. El ejecutor no puede
      deducir cuál de las dos preguntas le están haciendo; se lo tiene que decir quien llama, y el
      campo es obligatorio para que un llamador nuevo tenga que contestarla.

      **Lo que se ofrece es lo que se guarda, y eso no es decoración.** Con la hora pedida libre, la
      oferta queda en un solo horario y `horariosOfrecidos` se escribe con ese mismo. Guardar la
      grilla que no se mostró rompe los atajos de T45 por el lado silencioso: los horarios salen en
      orden cronológico, así que *"la primera"* de las tres **no** es la que pidió, y el cliente
      terminaría con un turno a una hora que nunca leyó.

      **Y el borde del día se calla** (T52b): ese aviso es para el que empuja contra el final del día
      sin enterarse, y el que recibe la hora que pidió no empuja contra nada. Dos avisos sobre un
      mensaje que ya contesta la pregunta es el formulario que RNF-4 viene sacando desde T52b.

      **Las dos mitades que escriben leen la misma decisión.** El molde contesta *"Sí, tengo mañana a
      las 16:00. ¿Te lo tomo?"* —sin lista al lado, por el mismo motivo que `elDeAlLado` en T52d: una
      propuesta concreta con los otros horarios pegados compite con su propia alternativa—. Y los
      hechos de la segunda vuelta nombran **ese solo horario**, así que el modelo no tiene una grilla
      que tirar aunque quiera: es la regla invertida de R12 jugando a favor. De paso, `pedidaEstaLibre`
      dejó de calcularse buscando la hora en la lista y pasó a ser la decisión del ejecutor, que es lo
      que saca del medio la afirmación falsa del día cambiado.

      **Una expectativa vieja cambió a propósito**, y es una sola: *"una hora concreta le gana a la
      franja"* en `buscar-disponibilidad.test.ts` esperaba `['13:20', '14:00', '14:40']` y ahora
      espera `['14:00']`. Lo que ese test fija sigue siendo lo mismo y se ve mejor: si hubiera ganado
      la franja, lo que volvería es la mañana.

      **17 tests nuevos** —`buscar-disponibilidad.test.ts` 9, `compose.test.ts` 4,
      `datos-de-la-salida.test.ts` 2, `index.test.ts` 1 de cableado y `confirmar-turno.test.ts` 1—.
      **Mutantes:** sacar el filtro del día pedido mata 1 —el de la hora de otro día—; no callar el
      borde del día, 1; guardar la grilla en vez de lo ofrecido, 1; hacer que los hechos vuelvan a
      buscar la hora en la lista, 1; y el despachador con `esElPedidoDelCliente: false`, 1 —el test
      nuevo de `index.test.ts`, con los otros 3.194 en verde—.

      **El sexto sobrevivió, y de ahí salió un test.** Cablear `alternativasA` como si fuera el pedido
      del cliente pasaba con los 85 archivos en verde: la protección estaba escrita y no la miraba
      nadie. El test que faltaba es de `confirmar_turno`, con la propuesta vencida: *lo que venció es
      la propuesta, no el horario*, así que las alternativas tienen que ser **varias**. Es la tercera
      vez en esta spec —A12, A13 y ahora— que el campo obligatorio obliga a contestar la pregunta y
      **no** a contestarla bien.

      **Lo que no cubre:** el que nombra una hora **sin decir el día** sigue recibiendo la grilla. Son
      dos motivos y el segundo es el que manda. *"Esa hora"* sin día es ambigua —libre, ¿cuándo?— y
      elegirle el día es decidir por él (principio 3); y sin la fecha, el ejecutor no tiene con qué
      distinguir ese pedido de la búsqueda de alternativas que `preparar_turno` hace con la hora sola
      cuando el día quedó fuera de la ventana. Queda anotado: si aparece medido, se abre tarea.

      **Puertas:** `tests/prisma/schema.test.ts` **78 pasados** y `npm test` **3.195 pasados en 85
      archivos** (+17, de 3.178) · typecheck, lint, build y format:check, los cuatro limpios. Sin
      migración: no se tocó `prisma/schema.prisma`.

---

## Fase 3 — Más de un turno por cliente (RF-7)

- [x] **A15. El plural en el dominio.** *(2026-12-22)* `turnoFuturoActivo` (`domain/booking.ts:322`)
      devolvía uno; ahora es `turnosFuturosActivos` y devuelve la lista ordenada.
      *Cubre:* **RF-7.1**. **DT6**: la singular **no** sobrevive al lado de la plural — se borra en
      esta misma tarea y sus dos llamadores (`preparar-turno.ts:422` y `turnoQueViene`) se adaptan
      acá, porque una fuente de verdad doble sobre *"qué turnos tiene"* es lo que después nadie
      recuerda.
      *Hecho cuando:* la suite pasa con la lista, y ningún archivo llama a la singular.

      **La lista, vacía cuando no hay nada, y en orden de cliente**: primero lo que tiene más cerca.
      `findFirst` pasó a `findMany` —el índice `(clienteId, estado)` sirve el filtro igual; lo que
      cambió es que el orden ya no *elige*, ordena— y la conversión de `Decimal` a número ahora va
      adentro del `map`. Vacía y no `null` porque el que pregunta recorre: no tiene que acordarse de
      preguntar antes si hay algo.

      **Sin `take`, y es una decisión.** El tope de turnos futuros existe —hoy nada frena a alguien
      que reserve diez— pero es un límite **de la barbería**, y por RNF-3 va a la base con su propia
      tarea, no escondido en el `select` de una consulta del dominio.

      **Lo que esta tarea no cambia, a propósito: lo que el cliente lee.** Los dos llamadores se
      siguen quedando con el primero, cada uno con su línea escrita de por qué y con la tarea que lo
      va a cambiar: `turnoQueViene` hasta **A17**, y el freno de RF-3.5 en `preparar_turno` hasta
      **RF-7.2**, que no lo mueve sino que se lleva la rama entera. Que no se note desde afuera es
      exactamente lo que se buscaba: A15 pone el dato donde hacía falta y **A16** —los hechos— es
      donde RF-7.3 se cumple o se incumple, porque el guardia de fidelidad de la 007 le bloquea al
      modelo toda cifra que los hechos no nombren.

      **Por qué DT6 y no las dos conviviendo.** La singular era cómoda y seguiría compilando; el
      problema es que la pregunta *"qué turnos tiene este cliente"* tendría dos respuestas correctas
      según a quién se le pregunte, y la que queda vieja no la recuerda nadie. `git grep
      turnoFuturoActivo` no devuelve nada en `src/` ni en `tests/`, que es la prueba de la tarea.

      **Una expectativa cambió a propósito**, y es la que la tarea venía a cambiar: *"con dos turnos
      futuros devuelve el más próximo"* pasó a *"con dos por delante vienen los dos, el más próximo
      primero"*. Lo de antes no era un invariante del negocio: era la consecuencia de que el sistema
      no supiera mirar el segundo. El comentario que decía *"RF-3.5 dice que no debería haber dos"*
      se fue con ella.

      **Un doble de test tuvo que cambiar**, y conviene saber por qué: `cancelar-turno.test.ts` arma
      un `turno.findFirst` falso para la carrera de `TURNO_YA_PASO` —el turno que empieza entre que
      se lo leyó y que corre la transacción—. Ahora el doble es de `findMany` y devuelve una lista de
      uno. Es la única parte de la suite que conocía la forma de la consulta.

      **3 tests nuevos** —2 en `booking.test.ts`: el precio convertido **en todos** y no solo en el
      primero, y el cancelado que no se cuela entre los que quedan; más 1 en
      `preparar-turno.test.ts`—. Los otros diez del dominio son los de T37 adaptados a la lista, y
      uno de ellos es el que cambió de expectativa.
      **Mutantes:** la lista al revés (`inicio: 'desc'`) mata 3 —los dos del orden y el de
      `consultar_turno`—; sin filtrar `estado: 'confirmado'`, 10 en 4 archivos; sin convertir el
      `Decimal`, 30; y `turnoQueViene` quedándose con el último en vez del primero, 1.

      **El quinto sobrevivió, y de ahí salió el test de `preparar_turno`.** Con el freno de RF-3.5
      mirando el turno **más lejano** en vez del más próximo, los 3.197 seguían en verde: nada fijaba
      de cuál de los dos habla `YA_TIENE_TURNO`, y el error no es cosmético —la mudanza de T52f se
      anota en esa misma rama, así que soltaría el horario equivocado—. El test que faltaba le da dos
      turnos al cliente y le pide uno tercero: el que se nombra es el del sábado, y el `turnoId` de
      la mudanza es el de ése. Segunda vez en esta spec, después de A14, que el mutante encuentra la
      protección escrita y sin nadie mirándola.

      **Puertas:** `tests/prisma/schema.test.ts` **78 pasados** y `npm test` **3.198 pasados en 85
      archivos** (+3, de 3.195) ·
      typecheck, lint, build y format:check, los cuatro limpios. Sin migración: la base ya permitía
      dos turnos, lo que no existía era la consulta que los viera.

- [x] **A16. Los hechos en plural.** *(2026-12-22)* `datos-de-la-salida.ts:222` llevaba `turno?:
      TurnoDeLosDatos`, singular. Apareció `turnos?: TurnoDeLosDatos[]`.
      *Cubre:* **RF-7.3**, y es **donde se cumple o se incumple**: si los hechos llevan un turno y el
      cliente tiene dos, el modelo no puede nombrar el otro — el guardia de fidelidad de la 007 le
      bloquea el mensaje.
      *Hecho cuando:* un cliente con dos turnos produce hechos con los dos, y un test lo fija.

      **`turno` y `turnos` conviven, y no es una excepción a DT6.** Es la pregunta obvia
      después de A15, y la respuesta es que no son dos respuestas a la misma pregunta: `turno` es **de
      cuál habla este mensaje** —y es por donde sale también la propuesta, que el texto nombra igual—
      y `turnos` es **cuáles tiene**. Un mensaje puede necesitar los dos a la vez: *"te cancelo el del
      martes; te queda el del jueves"*. Lo que DT6 prohíbe es que la misma pregunta tenga dos fuentes,
      y eso sigue valiendo: la de *"qué turnos tiene"* es una sola, `turnosFuturosActivos`.

      **La mitad que vive en el guardia.** `LO_QUE_MUESTRA` en `fidelidad.ts` es un `Record<keyof
      DatosDeLaLlamada, …>`, así que el campo nuevo **no compila** hasta que alguien diga qué cifras
      respalda: las mismas cinco del turno —hora, día, día con número, precio y duración— por cada uno
      de los que tiene. Sin esa entrada el guardia ignora la lista y rechaza el texto correcto, que es
      exactamente el falso positivo que R9 vio venir. Con ella, un *"tenés el martes a las 11:00 y el
      jueves a las 16:00"* pasa, y el mismo texto con un solo turno en los hechos se bloquea por las
      dos cifras del segundo.

      **Tres decisiones chicas, cada una con su test.** (1) **No reordena**: el orden llega hecho del
      dominio, del más próximo al más lejano, y dos lugares que ordenan son uno que algún día queda
      viejo. (2) **La lista vacía no viaja**, igual que `horarios`: un `[]` no le deja al texto nada
      que decir y esto se manda en cada llamada. (3) **El turno ilegible se saltea en vez de tirar la
      lista entera**: un turno sin fecha o sin servicio es un bug nuestro y no un dato del cliente, y
      entre contarle de menos y no contarle nada, de menos es lo menos malo —el molde determinista
      sigue diciendo la verdad abajo—.

      **Ningún ejecutor llena `turnos` todavía, y es el orden del plan, no un olvido.** La §5 lo pone
      antes que `consultar_turno` (A17) por un motivo: el modelo escribe **desde los hechos** y el
      guardia le bloquea toda cifra que no esté ahí, así que si la capa de los hechos llegara después,
      el ejecutor plural produciría mensajes que el guardia rechaza. Los tests arman la salida a mano,
      que es como se prueba esta capa desde R11. Lo que **no** se tocó: el prompt y la descripción de
      ninguna herramienta —el campo viaja en el JSON de los hechos, que el redactor serializa entero—
      ni los moldes de `compose.ts`, que siguen hablando de *"el turno"* y son punto 3 de la §5.

      **11 tests nuevos** —9 en `datos-de-la-salida.test.ts`, incluido el que fija que la lista no
      lleva ids ni instantes en UTC (RF-4.3), y 2 filas en la tabla de `fidelidad.test.ts`—.
      **Mutantes:** el guardia sin mirar la lista mata 2 —las dos filas nuevas—; proyectar solo el
      primero, 5; la lista dada vuelta, 3; no saltear el ilegible, 1; y la lista vacía viajando, 1.
      Ninguno sobrevivió.

      **Puertas:** `tests/prisma/schema.test.ts` **78 pasados** y `npm test` **3.209 pasados en 85
      archivos** (+11, de 3.198) · typecheck, lint, build y format:check, los cuatro limpios. Sin
      migración.

- [x] **A17. `consultar_turno` cuenta todos.** *(2026-12-22)* `turnoQueViene` devolvía el más
      próximo y `consultar_turno` contestaba `TURNO_ACTIVO` con ése.
      *Cubre:* **RF-7.3**, del lado del ejecutor: A16 dejó el campo donde el requisito se cumple y
      ésta es la tarea que lo llena.
      *Hecho cuando:* con dos turnos el cliente recibe los dos, cada uno con día y hora. ✔

      **`TURNO_ACTIVO` pasó a llevar las dos respuestas.** `turno` es **de cuál habla este mensaje**
      —el que viene, hasta que RF-7.4 guarde de cuál se viene hablando— y `turnos` son **todos los
      que tiene**, del más próximo al más lejano. Con un turno solo son el mismo y la diferencia no
      se nota; con dos, la primera es la pregunta que RF-7.3 manda contestar.

      **La lista es requerida y no opcional, y es la decisión de la tarea.** `TURNO_ACTIVO` es el
      único código cuyo trabajo entero es contestar qué turnos tiene, así que uno sin la lista no
      significa nada: no hay un caso en que no se sepa. Opcional tenía dos costos y ninguna ventaja
      —todo el que la leyera tendría que mirar `turno` también por las dudas, y el molde plural de
      A21 necesitaría un `?? [turno]`, que es justo la rama que un día imprime el singular sin que
      nadie se entere—. El precio lo pagaron **20 fixtures** de cuatro archivos de tests, que ahora
      nombran la lista: es churn mecánico, y cada uno quedó diciendo algo cierto.

      **Con un turno la lista lo trae igual**, y los hechos terminan llevando el mismo turno dos
      veces. Es a propósito: la alternativa —mandarla recién desde dos— convierte *"cuáles tiene"* en
      una respuesta condicional que A20 y A21 tendrían que recordar, y el ahorro son unos pocos
      campos repetidos en el único mensaje que habla de turnos que ya existen. Tiene test y mutante.

      **Una sola conversión a hora local.** `enLaZona` es ahora el único lugar donde un turno que ya
      existe se cuenta en la zona de la barbería, y recibe el turno en vez de leerlo: con una lectura
      por lado, el día que una se olvide de `aLocal` el cliente recibe la hora en UTC y el test que
      mira eso es el de la otra. `turnoQueViene` no es una consulta aparte —pide la lista y se queda
      con la cabeza—, así que *"qué turnos tiene"* lo sigue contestando una sola consulta (**DT6**).

      **El molde sigue en singular a propósito, y alcanza.** Ponerlo en plural es A21. Mientras tanto
      el cliente recibe los dos porque `TURNO_ACTIVO` cae **del lado del modelo** y la segunda vuelta
      escribe desde los hechos; el molde es lo que sale cuando esa vuelta falla, y nombrar uno de los
      dos no es mentir. Hay un test en `compose.test.ts` que fija las dos mitades a la vez —los
      hechos con los dos, el texto con uno— y que es el que A21 va a dar vuelta.

      **El mutante volvió a encontrar una protección sin nadie mirándola, y van tres.** Con
      `turnoQueViene` devolviendo el **último** de la lista en vez del primero, los 3.218 quedaban en
      verde: desde que `consultar_turno` lee la lista por su cuenta, ese `[0]` quedó sirviendo nada
      más que a `cancelar_turno` y a `confirmar_turno`, y ningún test les daba dos turnos. No es
      cosmético: cancelar es **el único camino de la spec que borra algo**, y el mutante le cancelaba
      al cliente el turno más lejano, que es uno que el mensaje no nombró. El test que faltaba le da
      dos turnos y cancela: el que se cancela es el de las 14:00 y el de las 20:00 queda confirmado.
      Después de A14 y A15, tercera vez en esta spec.

      **10 tests nuevos** —7 en `consultar-turno.test.ts` (el plural, el borde de uno solo, la zona
      de cada uno, el precio de cada uno, los cuatro que no tienen que aparecer contra la lista y el
      `SIN_TURNO` sin lista), 1 en `index.test.ts` que es el cableado hasta los hechos, 1 en
      `compose.test.ts` y 1 en `cancelar-turno.test.ts`—.
      **Mutantes:** la lista colapsada a `[turno]` mata 5; la lista dada vuelta, 6; `turnoQueViene`
      tomando el último, **0 y después 1** —el de arriba—; todos mapeados con el primero, 5; y la
      lista viajando recién desde dos, 2.

      **Puertas:** `tests/prisma/schema.test.ts` **78 pasados** y `npm test` **3.219 pasados en 85
      archivos** (+10, de 3.209) · typecheck, lint, build y format:check, los cuatro limpios. Sin
      migración: `turnoDelQueHablamos` es A19 y es la primera de la spec que toca el schema.

- [x] **A18. `preparar_turno` deja de frenar.** *(2026-12-22)* `YA_TIENE_TURNO` dejó de ser un
      freno: pedir un turno teniendo otro lo toma como uno más.
      *Cubre:* **RF-7.2**. Llegó después de A2, que ya había movido esa rama de lugar.
      *Hecho cuando:* el caso del 2026-11-19 —querer un segundo servicio y que el agente se maree—
      termina con los dos turnos y un mensaje que dice cuáles tiene. ✔ Hay un test de punta a punta
      en `index.test.ts` que lo recorre entero: pide el segundo, lee el resumen con el que ya tiene
      nombrado, confirma, y la base queda con dos turnos confirmados.

      **El código `YA_TIENE_TURNO` se fue entero**, no quedó sin usar: con el freno sacado no lo
      devuelve nadie, y un resultado que ningún ejecutor produce es código muerto con molde propio.
      Con él se fueron su molde en `compose.ts` —*"¿Lo querés cambiar por este?"*— y su fila en las
      dos tablas que recorren la población completa. Las cuentas escritas bajaron con él: **18**
      valores de `resultado` en vez de 19, **17** códigos con nombre, **27** salidas compuestas, y el
      guardia mira **14** de esas 27 con la misma tasa de un falso positivo. **A21 pierde uno de sus
      cinco moldes**: quedan cuatro.

      **La otra mitad del requisito es *"y decirle cuáles tiene"*, y vive en dos lados.** La
      propuesta lleva ahora `turnos?: TurnoVigente[]`, los que el cliente ya tiene, del más próximo
      al más lejano; de ahí sale la línea del molde —*"Ya tenés turno para Corte de pelo el sábado a
      las 10:00."*, entre el resumen y el *"todavía NO te lo reservé"*— y de ahí salen los hechos,
      por el campo `turnos` que A16 dejó puesto. **Lo tiene que decir el molde**: el resumen lleva
      los botones de confirmar y cambiar, así que cae del lado determinista y la redacción no lo
      toca.

      **El campo es opcional, al revés que en `TURNO_ACTIVO`** (A17), y el motivo es cuál es el caso
      común de cada uno: aquel código existe para contestar qué turnos tiene —uno sin la lista no
      significa nada— y éste contesta *"te preparo este"*, que la mayoría de las veces se le contesta
      a alguien que no tiene ninguno. Un `[]` en cada propuesta no le deja al texto nada que decir.
      La consulta se hace **recién al final**, con la propuesta ya decidida: los caminos que no
      terminan en un resumen no la nombran, así que preguntarla arriba era una consulta de más en
      todos ellos.

      **La decisión de la tarea: la mudanza de T52f se queda sin quien la escriba** (builder,
      2026-12-22). Esa escritura vivía adentro del freno y no tenía otro lugar: leía *"quiso otro
      horario teniendo uno"* como *"se quiere mudar"*, y esa lectura era cierta solamente mientras el
      segundo turno fuera imposible. Encima el mismo pedido ahora llega hasta la propuesta, que borra
      la mudanza al guardarse, así que anotarla sería anotarla y borrarla en la misma llamada. Lo que
      la **lee** no se tocó y sigue con todos sus tests: el `CANCELADO` que ofrece el horario nuevo,
      la confirmación que A12 no vuelve a pedir, el arrepentido de A13 y el bloque del prompt.
      **Queda dormida y la resuelve A24.** El costo para el cliente está medido y es un mensaje: el
      que quiere mover cancela y vuelve a pedir, que es lo que D12 ya decía —RF-7 saca el baile de
      cancelar-y-reservar solo cuando el cliente quiere un turno **además** del que tiene—.

      **`mudanza.test.ts` arranca ahora con el cambio anotado a mano** (`anotarElCambio`, con la
      misma `guardarMudanza` que usaba el ejecutor). Es un recorrido menos real que antes y está
      escrito en el docblock, pero mantiene vivo lo que de verdad prueba: que entre cancelar y
      preparar la intención no se pierda. El recorrido del anexo pasó de tres respuestas del cliente
      a **dos**, porque la que se fue es la del *"¿lo querés cambiar por este?"*.

      **La asimetría de A2 se fue sola, como estaba anotado.** `OCUPADO` no había subido con la
      grilla porque su respuesta son alternativas, y mientras el turno vigente frenaba eran
      alternativas para un segundo turno que el cliente no podía sacar. RF-7.2 sacó el freno del
      medio: ahora el ocupado y el instante ilegible bajan solos hasta la rama que las ofrece, y ésa
      pasó a ser la respuesta correcta **sin mover una línea**. Los dos tests que fijaban la
      asimetría cambiaron de expectativa a propósito (D6).

      **Lo que no se tocó, y es de A24:** el renglón del prompt que dice que con un turno en pie no
      se puede preparar otro, y los dos renglones de la 001 —`spec.md:60` (RF-3.5) y su línea de
      fuera de alcance—. La ficha de A24 ya los lista.

      **12 tests nuevos y 6 que cambiaron de expectativa.**
      **Mutantes:** la lista que no viaja mata 4; el molde que no la nombra, 3; el molde nombrando
      solo al primero, 1; la lista dada vuelta, 1; y cada turno contado con la hora de la propuesta,
      4. Ninguno sobrevivió.

      **Puertas:** `tests/prisma/schema.test.ts` **78 pasados** y `npm test` **3.217 pasados en 85
      archivos** (−2, de 3.219: entraron 12 y se fueron los del freno) · typecheck, lint, build y
      format:check, los cuatro limpios. Sin migración.

- [x] **A19. `turnoDelQueHablamos`, el campo y su escritura.** *(2026-12-22)* Un campo en
      `Conversacion`, hermano de `horariosOfrecidos`: se escribe cada vez que el sistema **nombra** un
      turno en un mensaje.
      *Cubre:* la precondición de **RF-7.4**. **DT5**.
      *Hecho cuando:* la migración está creada y `prisma:generate` corrido ✔
      —`20261223013401_conversacion_recuerda_de_cual_turno_se_habla`, un `ALTER TABLE` de una columna
      que admite nulos—; el campo se resetea con la sesión nueva, como los otros cinco ✔; y
      `tests/prisma/schema.test.ts` pasa con el comentario nuevo ✔ —**80 pasados**, dos más—.

      **La nota del schema que cuenta cuántos campos se resetean ahora la asertea un test.** Decía
      *"Estos cinco"* y pasaban a ser seis; un número viejo ahí es peor que ningún número, porque el
      que lo lea para saber qué se borra al arrancar una sesión se queda dudando de cuál es el que
      sobra. El test del bloque, que decía *"los cuatro campos"*, también estaba viejo: eran cinco.

      **`String?` y no una relación a `Turno`, que era la decisión de forma.** Lo que el campo apunta
      es a lo que el cliente **leyó**, no a una parte del turno. Un turno que ya no está —cancelado, o
      de una sesión de hace dos días— se tiene que poder leer como *"no hay ninguno"*, que es un
      estado previsto y no un error de integridad; con clave foránea, el ciclo se caería al escribir
      en vez de resolverlo al leer. De paso, `Turno` se habría llevado una relación inversa —*"las
      conversaciones que hablaron de este turno"*— que nadie necesita. Es la misma forma con la que
      `mudanza.turnoId` viaja como id pelado, y hay un test que guarda un id que no existe justamente
      para fijar que eso entra.

      **Lo escribe el despachador y no cada ejecutor**, en el único punto del ciclo que ve las ocho
      salidas tipadas: el mismo por el que pasa `componer`, y por el mismo motivo escrito allá —*"las
      ocho ramas pasan por esta función, así que ningún ejecutor se queda afuera por olvido"*—. Las
      ocho ramas pasaron de `componer(salida, paraElTexto)` a `responder(salida)`, que anota y después
      compone. Repartida por ejecutor, esta escritura la tendría que recordar el que escriba la novena
      salida que nombre un turno, y ese olvido se descubre el día que un cliente cancele el turno
      equivocado.

      **La regla tiene tres respuestas y no dos**, y `turnoQueNombra` las devuelve como tres: un id
      —el mensaje nombra ese turno, queda anotado—, `null` —nombra uno que acaba de dejar de existir,
      se borra— y `undefined` —no habla de ninguno, lo anotado queda como estaba—. La tercera es la
      que hacía falta que existiera: el cliente que pregunta un precio en el medio no deja de estar
      hablando del turno que leyó dos mensajes antes, y limpiarlo ahí le costaría el *"sí"* que venía
      después. La segunda la pide `CANCELADO`, que **nombra** el turno —*"listo, te cancelé el del
      martes"*— y al mismo tiempo lo hace desaparecer: un puntero a un turno cancelado es peor que
      ninguno.

      **Mira `turno` y no `turnos`**, que es la distinción ya escrita en `datos-de-la-salida.ts`:
      `turno` es de cuál habla **este** mensaje y `turnos` es cuáles tiene. El resumen de A18 le
      recuerda los que ya tiene —pueden ser dos— pero de lo que habla es del que le está proponiendo,
      que todavía no existe y no tiene id; anotar uno de esa lista sería elegir por él, que es justo
      lo que esta pieza existe para no hacer. Son **cinco** los códigos que llevan `turno` hoy:
      `TURNO_ACTIVO`, `AVISO_DE_CANCELACION`, `CANCELADO`, `YA_CONFIRMADO` y el `ok` de
      `confirmar_turno`.

      **El candado es `'turno' in salida` y no un `Record` por código.** Es la elección contraria a la
      de `LO_QUE_MUESTRA` y a la de `LAS_SALIDAS`, y el motivo es hacia dónde falla cada una: una
      salida nueva que lleve un turno queda cubierta sola, así que el olvido falla hacia *"se anota de
      más"* —que como mucho deja anotado algo que nadie lee— y no hacia *"no se anota"*, que es lo que
      termina cancelando el turno equivocado. Que los cinco códigos tengan `id` lo sigue garantizando
      el compilador, porque `TurnoActivo` y `TurnoConfirmado` lo tienen los dos.

      **El campo del estado es obligatorio**, como `mudanza`: los siete armados a mano de
      `EstadoConversacion` —cuatro en `index.test.ts` y uno en `claude.client.test.ts`,
      `redactor.test.ts`, `shortcuts.test.ts` y `src/eval/contexto.ts`— los nombró el compilador uno
      por uno.

      **Lo que queda para A20, que es lo que esto habilita:** leerlo. `cancelarTurnoDelCliente` sigue
      arrancando con *"el que viene"*, y con esto puesto ya tiene de dónde sacar *"el que le
      nombramos"*. El campo **puede apuntar a un turno que ya no está** y eso no se arregla acá: hace
      falta la base para saberlo, así que lo resuelve quien lee.

      **12 tests nuevos.**
      **Mutantes:** el `CANCELADO` que no borra mata 1; el mensaje sin turno que borra en vez de no
      tocar, 2; el reseteo de sesión sin el campo, 1; la lectura que siempre dice que no hay, 1; y el
      `?? undefined` en el `update` —que en Prisma significa *"no toques la columna"* y deja el
      borrado mudo—, 2. Ninguno sobrevivió.

      **Puertas:** `tests/prisma/schema.test.ts` **80 pasados** (+2) y `npm test` **3.229 pasados en
      85 archivos** (+12, de 3.217) · typecheck, lint, build y format:check, los cuatro limpios. Con
      migración, y es la primera de la spec.

- [x] **A20. Cancelar el que se nombró, y el candado de que el modelo no elige.** *(2026-12-22)*
      `cancelarTurnoDelCliente` dejó de arrancar con *"el que viene"* y usa el de A19. Si no hay
      ninguno guardado y el cliente tiene más de uno, **no escribe**: pregunta cuál, con día y hora.
      *Cubre:* **RF-7.4** y el principio de la constitución —Claude nunca escribe en la base—.
      *Hecho cuando:* `cancelar_turno` **sigue sin argumentos** y hay un test que falla si alguien le
      agrega un `turno_id` ✔; el id que llega al dominio sigue siendo el del turno que el cliente
      tenía a la vista ✔; y con dos turnos y nada guardado no se cancela nada ✔.
      *Notas:* es el único camino de la spec que borra algo que el cliente ya tiene. La garantía que
      protege el candado es que **el modelo no puede nombrar un turno que el cliente no haya visto**.

      **Contesta la segunda duda abierta de RF-7** —*"¿cómo elige el sistema cuál turno cancelar
      cuando hay varios, sin darle un id al modelo?"*— y la respuesta tiene tres caminos, en este
      orden: **el que se nombró**, si sigue entre los suyos; **el único que tiene**, cuando tiene uno
      solo; y si tiene varios y nada dice de cuál, **ninguno**. El tercero es el que la tarea
      agrega: un ejecutor que no puede saber de cuál le hablan no escribe.

      **El segundo camino es el que mantiene barato el caso común**, que es el 99 % de las veces.
      Con un solo turno no hay ambigüedad que resolver —el único que tiene es el que tiene a la
      vista—, así que preguntar ahí sería un mensaje de más en el recorrido de siempre. Por lo mismo,
      un id anotado que ya no existe **no frena** cuando le queda uno solo: el puntero vence solo
      —entre el mensaje que lo nombró y el sí del cliente, el turno pudo cancelarse desde cualquier
      otro lado— y convertirlo en una pregunta sería preguntar algo con una sola respuesta posible.

      **La búsqueda se hace sobre la lista del cliente y nunca contra la base**, y esa es la mitad
      que protege la garantía de verdad. Lo anotado es un id pelado sin clave foránea (A19), así que
      un valor equivocado podría apuntar a cualquier fila; buscándolo adentro de `turnos`, que ya
      viene filtrada por el cliente, el peor caso es que **no lo encuentre** y nunca que alcance el
      turno de otra persona. Hay un test que le pasa el id de un turno de otro cliente y verifica que
      ese turno queda intacto.

      **El código nuevo es `CUAL_TURNO`**, y lleva `turnos` y no `turno`: es un mensaje que habla de
      varios justamente porque todavía no hay uno del que hablar. El molde los nombra con día y hora
      —*"Tenés 2 turnos: Corte de pelo mañana a las 14:00 y Corte de pelo el lunes 2 a las
      10:00. ¿Cuál querés cancelar?"*— porque una pregunta que diga *"¿cuál de los dos?"* sin decir
      cuáles son no se puede contestar (RF-7.3), y **no dice "listo" ni "cancelé"**: el molde de un
      camino que no escribe no puede sonar a uno que sí. Cae del lado del modelo —sin botones y sin
      escritura afirmada—, así que lo que el cliente lee se redacta desde los hechos, y los hechos
      llevan los dos por el campo `turnos` que A16 dejó puesto. Las cuentas escritas subieron con él:
      **19** valores de `resultado`, **18** códigos con nombre, **28** salidas compuestas y **15** que
      mira el guardia, con la misma tasa de un falso positivo (1 en 15).

      **Y `turnoQueNombra` aprendió que un mensaje que nombra varios no elige** (A19 + A20). Pasa en
      `TURNO_ACTIVO`, que lleva los dos campos: el molde nombra uno hasta A21 y los hechos llevan
      todos, así que con dos turnos lo que el cliente lee puede nombrarlos a los dos. Anotar el
      primero sería elegir por él —y lo que lee ese campo es el único camino que **borra**—. Sin esta
      mitad quedaba un agujero concreto: el cliente consultaba sus dos turnos, decía *"cancelalo"*, y
      se iba el más próximo porque la consulta lo había anotado sola.

      **El test de A17 cambió de expectativa a propósito** (D6). Decía *"con dos por delante cancela
      el más próximo y deja el otro en pie"* y dejaba anotado que cuál se cancela de verdad lo
      decidía esta tarea. La respuesta de A20 es que **no lo decide el sistema solo**: el problema no
      era cuál de los dos, era elegir.

      **Lo que A20 no cierra, y conviene que esté escrito.** La pregunta se hace, pero **la respuesta
      del cliente todavía no la resuelve nadie**: si contesta *"el del jueves"*, eso es lenguaje, y
      mapearlo a un turno es justo lo que el modelo no puede hacer sin devolver un id. Hoy el ciclo
      vuelve a `CUAL_TURNO` y la pregunta se repite —y no deriva, porque una función que corrió corta
      la racha de repreguntas—. Es **estrictamente mejor que antes**, donde ese mismo cliente perdía
      el turno equivocado en silencio, pero no es un camino terminado. **Es `A20b`**, abierta el mismo
      día: ahí están los tres caminos posibles con lo que paga cada uno, y elegir es lo primero de esa
      tarea.

      **20 tests nuevos y 1 que cambió de expectativa.**
      **Mutantes:** ignorar el turno anotado mata 3; cancelar el más próximo cuando hay varios y nada
      anotado, 6; la consulta de dos que anota el primero, 1; el molde nombrando solo al primero, 3;
      y el `null` cableado en el despachador, 1. Ninguno sobrevivió.

      **Puertas:** `tests/prisma/schema.test.ts` **80 pasados** y `npm test` **3.249 pasados en 85
      archivos** (+20, de 3.229) · typecheck, lint, build y format:check, los cuatro limpios. Sin
      migración.

- [x] **A20b. La respuesta a *"¿cuál?"*.** *(abierta y hecha el 2026-12-22, saliendo de A20.)* A20 dejó la
      pregunta hecha y **la respuesta sin resolver**: si el cliente contesta *"el del jueves"*, eso es
      lenguaje, y mapearlo a un turno es justo lo que el modelo no puede hacer devolviendo un id. Hoy
      el ciclo vuelve a `CUAL_TURNO` y la pregunta se repite; **y no deriva**, porque una función que
      corrió corta la racha de repreguntas (`ajustarRacha`). Es mejor que antes —ese mismo cliente
      perdía el turno equivocado en silencio— pero es un camino sin salida.
      *Cubre:* el resto de **RF-7.4**, que es lo único que queda abierto de ese requisito.
      *Hecho cuando:* un cliente con dos turnos **escribiendo** —sin tocar ningún botón— cancela el
      que nombró, en un solo intercambio después de la pregunta ✔; `cancelar_turno` **sigue sin
      recibir un `turno_id`** y el test de A20 que lo fija sigue en verde ✔; y con lo que escribió sin
      resolver se vuelve a preguntar en vez de elegir ✔.

      **El camino elegido es el 1, el `inicio`** (builder, 2026-12-22). Los tres que se evaluaron
      quedan escritos abajo tal como se plantearon.

      **Cómo quedó.** `cancelar_turno` recibe un `inicio` **opcional**: el día y la hora del turno que
      el cliente nombró, con huso y con el mismo patrón que usa `preparar_turno` desde la 001. El
      orden de `elQueTieneALaVista` pasó a ser cuatro: **lo que acaba de decir**, el que el sistema
      nombró (A20), el único que tiene, y preguntar. Lo que dijo va primero porque es lo más nuevo
      que se sabe —lo anotado viene de un mensaje anterior y esto, de éste—.

      **Las dos búsquedas son sobre su lista y ninguna contra la base**, y ahí sigue estando la
      garantía entera. Los dos datos llegan de afuera y los dos pueden venir mal —el id anotado es
      pelado y sin clave foránea, y el horario lo compone el modelo—, así que cualquiera podría
      apuntar a una fila que no es suya; buscándolos adentro de `turnos`, el peor caso es que no
      encuentren nada. Hay dos tests que lo fijan por los dos lados: el id de un turno de otro
      cliente y **el horario de un turno de otro cliente** no cancelan nada de nadie.

      **Lo que no resuelve se ignora en vez de frenar**, que es la misma regla que A20 le dio al id
      viejo: con uno solo no hay ambigüedad que una pregunta pueda resolver, y con varios se pregunta.

      **Y el borde del plan (§4) —*"cancelá el del jueves"* con dos el jueves— no necesita que el
      sistema adivine.** Un horario resuelve **uno solo**: dos turnos no pueden empezar a la misma
      hora, lo impide `BloqueOcupado`. Y si el modelo eligió mal cuál de los dos, el aviso nombra el
      que se resolvió con su día y su hora **antes de tocar nada**, así que el que confirma ya leyó
      cuál es y el que no quiso ese dice que no. Es exactamente para lo que RF-5.1 pide la
      confirmación: nadie pierde un turno por escribir *"cancelar"* de más.

      **El candado de A20 creció en vez de aflojarse.** El test que prohíbe `turno_id` se queda, y
      entró otro que fija la diferencia: el horario entra **con huso** y el id sigue sin tener dónde
      entrar. La diferencia no es de nombre —un id es una clave de la base y le dejaría al modelo
      apuntar a una fila que nunca se mostró; un horario es un dato que el cliente leyó en pantalla—.
      RF-7.4 prohíbe *"un id elegido por el modelo"*, y esto no lo es.

      **8 tests nuevos.**
      **Mutantes:** ignorar el horario mata 5; resolverlo al revés —el que **no** coincide—, 6; el
      horario sin resolver cayendo en el más próximo, 8; lo anotado pesando más que lo que acaba de
      decir, 1; y el argumento que no llega al ejecutor, 4. Ninguno sobrevivió.

      **Puertas:** `tests/prisma/schema.test.ts` **80 pasados** y `npm test` **3.257 pasados en 85
      archivos** (+8, de 3.249) · typecheck, lint, build y format:check, los cuatro limpios. Sin
      migración y sin código de resultado nuevo: las cuentas de las salidas no se movieron.

      ---

      **Los tres caminos que se evaluaron**, tal como se plantearon al abrir la tarea:

      1. **El `inicio`, no el id** *(el elegido)*. `cancelar_turno` recibe el día y la hora del
         turno que el cliente nombró, y el sistema lo resuelve **dentro de la lista del cliente**,
         igual que A20 hace con el id anotado. Es la forma que la 001 ya bendijo para
         `preparar_turno`, que recibe un `inicio` del modelo y lo valida contra la grilla. **La
         garantía sobrevive entera** y conviene ver por qué: un `inicio` no es una clave de la base
         —es un dato que el cliente leyó en pantalla— y la resolución pasa por sus propios turnos, así
         que por ahí no se puede alcanzar el turno de otra persona ni uno que no se le haya mostrado.
         RF-7.4 prohíbe *"un id elegido por el modelo"*, y esto no lo es. **Lo que paga:** le suma un
         argumento a la única función que borra, así que el candado de A20 tiene que crecer en vez de
         aflojarse —el test que hoy prohíbe `turno_id` se queda, y hace falta otro que fije que un
         `inicio` que no esté entre los suyos **no cancela nada**—.
      2. **Un botón por turno.** Un atajo con el id escrito por el sistema, resuelto por
         `shortcuts.ts` sin pasar por Claude: es el mecanismo de T45 y conserva la garantía sin tocar
         ningún argumento. **Lo que paga:** no cierra el requisito solo. Los botones son un atajo y
         nunca la única vía (RNF-5, principio 1), así que el que escribe en vez de tocar sigue en el
         mismo lugar; y el techo de Meta son **3 botones de 20 caracteres**, con lo cual arriba de
         tres turnos no entra. Es un buen complemento del 1, no un reemplazo.
      3. **Cotejar el texto contra lo que se le nombró.** Guardar los turnos nombrados como
         `horariosOfrecidos` guarda las horas, y hacer que el sistema compare lo que el cliente
         escribió contra esa lista. **Lo que paga:** es interpretar lenguaje en el código, que es
         justo lo que el modelo hace mejor y lo que T52l ya mostró que no conviene cablear; y el
         `horariosOfrecidos` de hoy ni siquiera hace eso —se usa para `yaHuboOferta` y para dejar
         anotado lo que se ofreció, no para resolver un texto—.

      *Notas:* sigue siendo el único camino de la spec que borra algo que el cliente ya tiene, así que
      vale lo mismo que para A20: **ante la duda no se escribe, se pregunta**.

- [x] **A21. Los moldes de respaldo, en plural.** `TURNO_ACTIVO` (`compose.ts:620`), `YA_CONFIRMADO`
      (`:591`), `AVISO_DE_CANCELACION` (`:630`), `CANCELADO` (`:646`) y `YA_TIENE_TURNO` (`:578`)
      hablan de *"el turno"*.
      *Cubre:* **RF-7.3** del lado del respaldo ✔.
      *Hecho cuando:* con dos turnos, el molde que sale cuando la segunda vuelta falla dice la verdad
      igual que el del modelo ✔.

      **De los cinco que esta ficha nombraba, tres necesitaban trabajo.** La lista se escribió el
      2026-12-18 y envejeció: **`YA_TIENE_TURNO` ya no existe** —A18 sacó el freno, que era su único
      productor, y con él se fue el molde— y **`AVISO_DE_CANCELACION` ya decía la verdad**: nombra el
      turno con servicio, día y hora, y su *"porque el turno se libera igual"* se refiere a ése. No se
      lo tocó: cambiar un molde que no miente para cumplir una lista es empeorarlo.

      **El único cambio de fondo es `TURNO_ACTIVO`**, que es el código cuyo trabajo entero es
      contestar qué turnos tiene. Con dos, el molde nombraba uno y el cliente se iba creyendo que
      tenía ése. Ahora, con más de uno, escribe un renglón por turno —servicio, día, hora, duración y
      precio— con el encabezado *"Tenés N turnos:"* y la dirección una sola vez, porque son todos de
      la misma barbería. **Con uno solo el texto es el de antes, letra por letra**, y hay un test que
      lo compara entero: el 99 % de las veces hay uno, y un molde que cambia de forma por un caso raro
      empeora el común.

      **El renglón lleva todo lo que lleva el singular**, y eso fue decisión y no inercia: si con dos
      turnos desaparecen la duración y el precio, el plural arregla una mentira creando otra. Un molde
      de respaldo no puede resumir, porque es lo único que le queda al cliente cuando el modelo no
      pudo escribir. Y el nombre del tercero pasó a su propio renglón: con un turno *"el turno es para
      Juan"* no tiene ambigüedad, con dos no dice cuál (RF-3.7).

      **Los otros dos eran un artículo, y de a una palabra.** `YA_CONFIRMADO` decía *"ya tenés **el**
      turno confirmado"* y `CANCELADO` *"cancelé **el** turno"*; con dos en pie los dos afirman que
      ése es el turno que tiene. Ninguno de los dos lleva la lista —y no la necesita: cada uno nombra
      el turno sobre el que acaba de actuar—, así que lo único que había que arreglar es lo que
      insinuaban del resto: *"ese turno ya está confirmado"* y *"cancelé ese turno"*. En `CANCELADO`
      es donde más pesa, porque es el único mensaje que informa un borrado y el que lo lee deja de
      mirar la agenda.

      **El test de A17 cambió de expectativa a propósito** (D6). Decía *"el molde todavía nombra uno,
      ponerlo en plural es A21"* con un `not.toContain('10:00')`: era el precio asumido de que la
      segunda vuelta al modelo se cayera. Esta tarea lo paga.

      **Y A21 abrió un borde que hay que mirar en A22.** `TURNO_ACTIVO` es el primer molde cuyo largo
      depende de **cuántos datos** hay y no sólo del texto, así que la propiedad de R20 —ningún molde
      pasa el techo de 350— se le podía escapar: la tabla de población mide los veintiocho moldes con
      un turno cada uno. Medido con nombres de servicio largos: **317 caracteres con cuatro turnos y
      387 con cinco**. Los dos están fijados con un test cada uno, en el describe nuevo de
      `linea.test.ts`. No es un bug que esta tarea deja —hoy nada frena a alguien que reserve diez,
      que es justo la primera duda abierta de RF-7—: es **la segunda razón por la que el tope de A22
      hace falta**, y queda escrita con el número medido en vez de a ojo.

      **11 tests nuevos** (8 del molde plural, 1 de `YA_CONFIRMADO`, 2 de `CANCELADO`) **más 3 del
      techo**, y 3 que cambiaron de expectativa.
      **Mutantes:** la rama plural que nunca corre mata 6; la lista que nombra sólo al primero, 5; el
      renglón sin duración ni precio, 1; el encabezado sin el número, 2; y los dos artículos de vuelta
      en singular, 4. Ninguno sobrevivió.

      **Puertas:** `tests/prisma/schema.test.ts` **80 pasados** y `npm test` **3.271 pasados en 85
      archivos** (+14, de 3.257) · typecheck, lint, build y format:check, los cuatro limpios. Sin
      migración, sin código de resultado nuevo y sin tocar ningún ejecutor: esta tarea es toda del
      compositor.

- [x] **A22. El tope de turnos futuros, a la base.** Hoy nada frena a alguien que reserve diez.
      **Y desde A21 hay una segunda razón, medida:** el molde plural de `TURNO_ACTIVO` escribe un
      renglón por turno, así que con **cinco** pasa el techo de la redacción (387 contra 350) y se
      vuelve ilegal por lo que dice el docblock de R20. Con cuatro entra, con 317. Los dos números
      están fijados con un test en `linea.test.ts`, así que el tope elegido acá tiene que mirarlos.
      *Cubre:* la primera duda abierta de RF-7 y **RNF-3**: va a `Barberia`, **nunca hardcodeado**,
      como los otros doce límites del piloto.
      *Hecho cuando:* el tope está en la base con su migración ✔, el valor del piloto está en
      `docs/datos-barberia.md` ✔, y pasado el tope el cliente recibe un mensaje y no un error ✔.

      **El número es 3, y es la decisión de la tarea.** Sale de dos cosas que se cruzan y ninguna es
      arbitraria: un cliente con tres cortes por delante ya es raro, y **arriba de cuatro el molde que
      los nombra pasa el techo** —el número que A21 dejó medido—. Tres deja el molde cómodo y la regla
      plausible. **Falta confirmarlo con el barbero**: quedó como **Q9** en `preguntas-barbero.md`, y
      lo que hay que preguntarle no es el número sino si le molesta que alguien le ocupe tres lugares
      de la agenda a la vez. Cambiarlo es una fila en la base, no código.

      **Va a `Barberia.maxTurnosFuturos`** (RNF-3, principio 5), con migración y con el porqué escrito
      en el comentario del schema: un `@default(3)` pelado se sube a 5 un martes sin que nadie se
      entere de que eso rompe una propiedad de otro archivo. Hay un test de `schema.test.ts` que
      exige que ese comentario siga ahí.

      **El aviso y el candado son dos, y están en dos lugares distintos.** El aviso vive en
      `preparar_turno`, que es donde al cliente le sirve —no tiene sentido hacerlo elegir un horario
      para después negarle el turno—, y **va primero de todo, antes que la grilla**: al que ya no
      puede sacar otro, decirle *"ese horario no lo tengo"* lo manda a elegir una hora para negarle el
      turno igual, que son dos mensajes para un solo "no". El candado está en `confirmar_turno`, que
      es el único lugar del sistema que agenda, y hace falta por lo mismo que la revalidación de la
      grilla de T37: entre el resumen y el sí puede entrar otro turno por otro camino —un botón, otra
      conversación, el barbero cargándolo a mano—. **Sin el segundo, el tope sería un cartel.**

      **Y la propuesta no se olvida cuando el tope frena en `confirmar_turno`**, que es lo que
      distingue a este "no" de los otros de ese ejecutor. Cuando el horario venció o se lo ganaron,
      guardarla sería prometer algo que no está; acá el horario sigue libre y lo que falta es lugar,
      así que si cancela uno el sí que ya dio sigue sirviendo y no tiene que volver a elegir la hora.

      **La lectura de los turnos del cliente subió y no se duplicó.** Vivía abajo de `preparar_turno`,
      con la propuesta ya decidida, porque lo único que la necesitaba era el resumen; el tope la
      necesita antes de proponer nada. Es la misma consulta, salió a una función —
      `turnosFuturosDelCliente`— que ahora usan los dos ejecutores, y con eso la conversión a hora
      local quedó en un solo lugar: un `aLocal` de más o de menos no se ve en los tipos y sale por el
      lado del cliente. Lo que se paga es que esa consulta ahora también corre en los caminos que no
      terminan en resumen, y es barato: son los del error.

      **El código nuevo es `TOPE_DE_TURNOS`** y lleva los turnos y el tope. Es un *"no"*, y ninguno se
      va solo (T46b): dice por qué no —con el número, que sale de la base—, cuáles tiene con día y
      hora (RF-7.3) y qué puede hacer. Sin la tercera parte el mensaje es una pared.

      **Y el molde se acortó por una medición, no por gusto.** La primera redacción medía **241**
      caracteres con el tope del piloto y rompía la holgura de 1,5 sobre el techo que fija R20 —241 ×
      1,5 = 361 contra 350—. Quedó en **181**. De paso, el fixture de la tabla de población pasó a
      llevar **tres turnos con el tope en tres**, que es el caso del piloto: con dos, el test medía un
      molde que nadie iba a ver y la propiedad quedaba sin verificar de verdad.

      Las cuentas subieron con el código nuevo: **20 valores de resultado, 19 códigos con nombre, 29
      salidas y 16 que mira el guardia**, con la misma tasa de un falso positivo.

      **20 tests nuevos** (2 del esquema, 7 del aviso, 6 del candado, 4 del molde, y la fila nueva en
      las dos tablas de población), más el `beforeEach` de los dos ejecutores, que ahora devuelve el
      tope a su valor: los tests lo bajan a 1 para probar que sale de la base, y sin eso ese 1 se lo
      lleva puesto todo lo que corra después —el mismo defecto que A2 descubrió con
      `horariosOfrecidos`—.
      **Mutantes:** el `>=` convertido en `>` mata 4; el candado de `confirmar_turno` apagado, 4; el
      tope cableado en el código, 3; el *"no"* sin salida, 1; y la propuesta olvidada al frenar, 1.
      Ninguno sobrevivió.

      **Puertas:** `tests/prisma/schema.test.ts` **82 pasados** (+2, de 80) y `npm test` **3.291
      pasados en 85 archivos** (+20, de 3.271) · typecheck, lint, build y format:check, los cuatro
      limpios. Con migración: `20261225090147_barberia_tope_de_turnos_futuros`.

- [x] **A23. Dos turnos que se solapan.** `BloqueOcupado` ya lo impide; falta el mensaje.
      *Cubre:* la tercera duda abierta de RF-7.
      *Hecho cuando:* el intento devuelve algo que el cliente entiende ✔, y no el texto genérico de
      ocupado ✔.

      **La duda era la más chica de las tres, y el enunciado ya lo decía.** Que dos turnos no se
      solapen lo garantiza el índice único `(barberiaId, inicio)` de `BloqueOcupado`, así que acá no
      se agregó ninguna regla: lo único que faltaba era **el mensaje**. Hasta esta tarea el cliente
      que pedía la hora de su propio turno leía *"Justo me lo ganaron."*, que sobre su propio turno es
      falso dos veces —no se lo ganó nadie, y el que está a esa hora es él— y encima le escondía lo
      único con lo que podía resolverlo.

      **El caso nació con A18 y no existía antes.** Mientras tener un turno frenaba el segundo, pedir
      la hora del propio no llegaba nunca hasta la rama del ocupado: contestaba el freno. Es la
      tercera cuenta que RF-7.2 dejó abierta —el tope fue la primera (A22) y cuál se cancela, la
      segunda (A20 + A20b)—.

      **El código nuevo es `SE_PISA_CON_EL_SUYO`**, y es un código y no una marca sobre
      `SLOT_OCUPADO` —como sí lo es `vuelveAlViejo`—, porque no es el mismo hecho con un detalle más:
      allá el horario **se perdió** y acá no se perdió nada. Las dos marcas, además, se excluyen: el
      horario que soltó para mudarse no lo puede estar ocupando un turno suyo. Lleva el turno que está
      en el medio con día y hora (RF-7.3) y las alternativas de siempre, porque ningún *"no"* se va
      solo (T46b).

      **Quién ocupa el bloque lo contesta `BloqueOcupado.turnoId`, y eso es la decisión técnica de la
      tarea.** La alternativa era calcularlo con los turnos ya leídos y `duracionMin`, sin consultar
      nada; se descartó porque obligaría a suponer que un servicio ocupa `ceil(duración / bloque)`
      bloques, y el barbero puede declarar dos bloques para cuarenta minutos. Preguntarle a la misma
      tabla, con el mismo rango y la misma barbería que produjeron el veredicto, es lo que vuelve
      imposible que las dos respuestas se contradigan —que el ejecutor diga *"no es tuyo"* sobre un
      bloque que sí lo es—. La consulta corre **solo en el camino del error y solo si tiene turnos**,
      en la rama que ya paga la búsqueda de alternativas.

      **El mensaje nombra el turno y no la hora que pidió**, y eso lo decidió el borde del
      solapamiento parcial: con un servicio de dos bloques que arranca antes, lo que se pisa es el
      **segundo**, así que el turno empieza más tarde que lo que el cliente escribió. Decirle su
      propia hora le contestaría otra cosa.

      **Lo que se midió y no se dio por sentado.** El molde mide **180** caracteres y el más largo del
      lado del modelo sigue siendo `AVISO_DE_CANCELACION` con **199**, así que la holgura de 1,5 sobre
      el techo de R20 no se movió. Las cuentas subieron con el código nuevo: **21 valores de
      resultado, 20 códigos con nombre, 30 salidas y 17 que mira el guardia**, con el mismo falso
      positivo de siempre (la tasa bajó de 1/16 a 1/17). De paso quedaron al día las cuentas en prosa
      de las dos tablas de población, que venían una vuelta atrás desde A22.

      **`confirmar_turno` no se tocó, y es a propósito.** Es la primera vez que un aviso de
      `preparar_turno` no viene con su candado del otro lado, y el motivo es que acá no hay nada que
      trancar: el índice único ya impide la escritura. Para que esa rama llegue al ocupado con un
      bloque **suyo** haría falta que un turno propio apareciera entre el resumen y el sí, y el único
      camino que escribe turnos es confirmar la propuesta —que se borra al confirmarse—. Si pasara,
      por una carrera entre dos ciclos, la verdad no sería *"se te pisa con el tuyo"* sino *"ya lo
      tenés confirmado"*, que es otro código y otro arreglo: queda anotado para **A24**, que es la
      tarea de lo que RF-7 dejó mintiendo.

      **16 tests nuevos** (9 del ejecutor, 6 del molde y la fila nueva en las dos tablas de
      población), sin migración y sin tocar el esquema.
      **Mutantes:** mirar solo el primer bloque mata 1 —el solapamiento parcial—; nombrar el primer
      turno que tiene en vez del que se pisa, 1; el molde con el *"me lo ganaron"* de vuelta, 1;
      buscar solo cuando tiene un turno exacto, 1; y el guardia apagado del todo, 5. **Uno sobrevivió,
      y vale anotarlo:** cambiar el filtro por cliente de la consulta por *"cualquier turno"* no mata
      ninguno, porque el `turnoId` se resuelve después contra los turnos del cliente y ahí el
      aislamiento se vuelve a aplicar. Son la misma respuesta dos veces, a propósito: el `where`
      declara el aislamiento y acota las filas, y la resolución existe igual porque el mensaje
      necesita el día, la hora y el servicio de ese turno. No hay test que pueda distinguirlos sin
      sacar uno de los dos.

      **Puertas:** `tests/prisma/schema.test.ts` **82 pasados** (sin cambios: esta tarea no toca el
      esquema) y `npm test` **3.307 pasados en 85 archivos** (+16, de 3.291) · typecheck, lint, build
      y format:check, los cuatro limpios.

- [x] **A24. Lo que RF-7 deja mintiendo.** *(2026-12-25)* La mudanza de T52f **se quedó sin quien
      la escriba** en A18 —su único productor era el freno— y había que decidir si volvía y por
      dónde: lo que la lee sigue entero (A12, A13, el molde de `CANCELADO` y el bloque del prompt) y
      ningún ciclo lo disparaba, así que la otra salida era sacarlo. El renglón del prompt que decía
      que con un turno en pie no se puede preparar otro dejó de ser verdad; y recién acá se tocaron
      los dos renglones de la 001 —`spec.md:60` (RF-3.5) y su línea de fuera de alcance—.
      *Cubre:* el cierre de **RF-7**, y la instrucción de la spec de que esos dos renglones de la 001
      *"se tocan cuando esta tarea se haga, no antes"*.
      *Hecho cuando:* no queda ningún texto, comentario ni renglón del prompt afirmando el límite que
      esta spec levantó ✔, y la 001 dice que su límite lo levanta la 002 ✔.

      **La decisión: vuelve, y a la rama de A23.** Sacarla no era una opción barata: lo que la lee
      son **cuatro requisitos vivos de esta misma spec** —RF-2.1 y RF-2.2 (la confirmación que se
      saca y la que no), RF-2.4 (el `CANCELADO` que ofrece el horario nuevo) y RF-2.6 (el
      arrepentido)—, implementados y medidos hace tres días. Borrarlos para dejar de mentir habría
      sido cambiar una mentira por un requisito incumplido, y además **sin productor esos cuatro ya
      están incumplidos en producción**: no hay ciclo que escriba la mudanza, así que la rama de A12
      nunca se toma. Lo que había que buscar no era si se iba, era dónde vuelve.

      **Dónde vuelve, y por qué ahí y no en el `ok`.** La mudanza se define como *"el turno que el
      cliente quiso cuando ya tenía uno, **y cuál se lo bloqueaba**"*, y esa segunda mitad es la que
      RF-7.2 dejó sin respuesta: cuando tener un turno no bloquea nada, no hay turno que anotar
      —y con dos o tres turnos, elegir cuál sería elegir por él, que es justo lo que A19 y A20
      existen para no hacer—. Queda **un** caso donde la frase sigue siendo literal y lo aisló A23:
      el horario que pidió lo ocupa un turno **suyo**. Ahí su propio turno es exactamente lo que se
      interpone, el pedido es imposible —que era la condición bajo la cual la lectura vieja era
      cierta, según el propio candado de A18— y lo es por un turno que él puede soltar.

      El `ok` quedó descartado por lo contrario: es la rama donde las mudanzas **mueren**
      —*"el horario nuevo ya tiene su resumen esperando el sí"*—, así que escribir ahí sería anotar
      y borrar en la misma llamada, que es lo que A18 ya había dicho. Y `buscar_disponibilidad`
      sigue descartada por DT3: inferir la intención de mover desde una búsqueda le prometería un
      turno nuevo a cualquiera que buscó horarios teniendo uno.

      **La pieza nueva es un dato y no una rama: `viejoCancelado`.** El productor viejo anotaba
      siempre a un ciclo de la cancelación, así que la fila no necesitaba decir en cuál de las dos
      mitades estaba. Éste anota con el turno viejo **entero**, y ese turno puede no cancelarse
      nunca: el cliente puede tomar una alternativa, no contestar, o cancelar recién mañana. El
      bloque del prompt describe la segunda mitad con todas las letras —*"el turno que tenía ya se
      canceló"*, *"falta la última mitad"*—, y con el viejo en pie eso es falso dos veces: le haría
      decirle al cliente que su turno no está mientras lo sigue teniendo, y lo mandaría a preparar un
      horario que hasta que ese turno no se cancele **no se puede tomar**. Así que el bloque gana su
      cuarta omisión y sale solo en la mitad que describe; mientras tanto el modelo no se queda sin
      nada, porque lo que el sistema le contestó —que ese horario se pisa con tal turno suyo— está en
      la conversación.

      Es `boolean` y opcional en el esquema de zod, que se lee como `true` cuando falta: las mudanzas
      que ya están en la columna `Json` se escribieron en el mundo de cancelar-primero y la mitad que
      las describe es la segunda. Es el mismo criterio que `inicioViejo` en A13, y por el mismo
      motivo: exigirlo volvería ilegible un cambio a medio hacer que por lo demás está entero, y ahí
      el cliente se queda sin ningún turno.

      **La mitad la cierra el despachador** (A19), no el ejecutor de cancelar. Es el único punto del
      ciclo que ve las salidas tipadas, y `CANCELADO` es precisamente *"ese turno ya no está"*.
      Repartido por ejecutor, esto lo tendría que recordar el próximo que cancele algo. Va atado al
      `turnoId`, como los otros dos lectores: lo que el cliente aceptó soltar fue **ese** turno.

      **El renglón del prompt, que es la otra mitad de la tarea.** Decía que prepararlo con el viejo
      en pie *"no crea nada ni lo deja con dos"* porque *"te va a contestar que ya tiene uno"*, y
      **ahí es donde queda anotado el cambio**. Lo primero es el freno de la 001 (RF-3.5) que esta
      spec levantó: el resumen sale igual y, si el cliente confirma, tiene los dos. Lo segundo pasó a
      ser cierto en un solo caso. El renglón ahora dice las cuatro cosas que de verdad pasan: que
      preparar **todavía no agenda nada** (RF-3.6), que tener un turno **no le impide sacar otro**,
      que por eso el viejo **hay que cancelarlo igual** o le queda uno de más, y que hay un caso
      —el horario que se pisa con un turno suyo— donde el viejo va primero y el cambio queda
      anotado. **El orden no se movió:** preparar primero sigue siendo lo correcto, porque cancelando
      primero se queda sin nada si el horario nuevo no estaba.

      **Lo que RF-2.1 todavía no alcanza, y queda dicho y no tapado.** Con este productor, la
      confirmación de la cancelación se saca en el caso del horario pisado, no en el cambio común
      —*"movelo del martes al viernes"*—, porque ahí no hay ningún turno que bloquee y el sistema no
      tiene de dónde saber que el pedido es un cambio. El recorrido del anexo es de los segundos, así
      que **A25 va a medir cuatro respuestas del cliente y no tres**: dos para tomar el turno nuevo y
      dos para soltar el viejo. Cuál sería la prueba de *"ya aceptó el cambio"* en un cambio sin
      pisada —¿un turno recién confirmado mientras pide cancelar otro?— es una regla que la spec no
      define, y escribirla acá hubiera sido inventar una política (principio 3). Queda para A25 con
      la medición delante.

      **Los otros tres textos viejos que se fueron**, que no estaban en el enunciado y sí en el
      *Hecho cuando*: `booking.ts` decía que `turnosQueVienen` la usa *"para RF-3.5 —antes de dejar
      un segundo turno listo hay que decirle que ya tiene uno y ofrecerle cambiarlo—"* y que el tope
      *"va a la base cuando RF-7 lo defina"*, que A22 ya hizo; `preparar-turno.ts` llamaba al
      instante ilegible *"alternativas para un segundo turno que **hoy** no se puede sacar"*; y el
      comentario del enum `EstadoTurno` en el schema contaba como consecuencia de un `"Confirmado"`
      mal tipeado que *"el cliente termina sacando un segundo turno teniendo uno activo"* —hoy la
      consecuencia es otra: un turno que el sistema no le nombra, que no cuenta contra el tope y que
      no puede cancelar ni mover—. El comentario del schema se tocó **sin migración**: es prosa, y
      `schema.test.ts` no lo asertea.

      **14 tests nuevos** —`preparar-turno.test.ts` 6, `index.test.ts` 2, `state.test.ts` 2,
      `systemPrompt.test.ts` 3 y `mudanza.test.ts` 1 de punta a punta— y **dos expectativas viejas
      que cambiaron a propósito**, las dos del renglón del orden: *"no crea nada"* pasó a *"no agenda
      nada"* —la mitad falsa era *"ni lo deja con dos"*— y *"ahí queda anotado el cambio"* ahora
      exige también **cuándo**. El recorrido de punta a punta es el que vale doble: arranca en
      `preparar_turno` y no en una mudanza escrita a mano, que es lo que ningún recorrido de este
      archivo podía hacer desde A18. Para que un horario se pise con el suyo **empezando a otra
      hora** hizo falta un servicio de dos bloques en la barbería del test: con todo de un bloque y
      la grilla cada dos horas, lo único que se pisa es el mismo horario, y eso no es un cambio.

      **Mutantes, los siete restituidos con python y sin `git checkout`:** el productor que no
      escribe mata **6** —los 5 del bloque nuevo más el recorrido entero—; anotar el horario pedido
      en vez del que suelta, **1**, el de RF-2.6; anotar la segunda mitad de entrada, **2** —el de la
      mitad y el recorrido—; el despachador que no cierra la mitad, **1**; cerrarla sin mirar el
      `turnoId`, **1**, el del turno ajeno; el bloque del prompt sin la pregunta por la mitad, **1**;
      y leer las mudanzas viejas como primera mitad, **1**. Ninguno sobrevivió. El renglón del prompt
      no necesitó mutante: la corrida roja previa es la misma evidencia —los cuatro tests del orden
      y el del bloque fallaron contra el texto viejo—.

      **Puertas:** `tests/prisma/schema.test.ts` **82 pasados** (sin cambios: el único toque al
      schema es un comentario) y `npm test` **3.321 pasados en 85 archivos** (+14, de 3.307) ·
      typecheck, lint, build y format:check, los cuatro limpios.

---

## Fase 4 — Cierre

- [x] **A25. El recorrido del anexo, repetido entero.** *(2026-12-25)* Los tres recorridos medidos
      —el del **2026-11-19**, el del **21** y el del **24**— vueltos a correr con los mismos
      argumentos, en `tests/agent/executors/anexo.test.ts`. **No hizo falta tocar una línea de
      `src/`:** los tres criterios del *Hecho cuando* ya se cumplían, y lo que faltaba era medirlos.
      *Cubre:* los criterios de finalización que se verifican sin gente.
      *Hecho cuando:* ningún recorrido vuelve a pedir cuatro confirmaciones, ninguna hora inexistente
      se contesta con una pregunta sobre el turno vigente, y el saludo llega con los servicios.

      **Por qué un archivo nuevo y no tests más en los nueve que ya existen.** Cada requisito tiene
      sus tests en la tarea que lo escribió y los 3.321 pasaban; lo que ninguno contestaba es la
      pregunta del criterio, que no es sobre una rama sino sobre un **recorrido**: cuántas veces le
      preguntamos al cliente algo antes de que su turno se mueva. Es el mismo motivo que levantó
      `mudanza.test.ts` el 2026-11-14 —los cuatro pasos salían bien por separado y lo que se rompía
      era la cadena—, y la diferencia con aquel archivo es por dónde entran los pasos: allá por los
      ejecutores, porque lo que se prueba es la mudanza; **acá por el despachador**, que es el que
      usa el ciclo. Con él viajan el `turnoDelQueHablamos` que decide cuál se cancela (A19, A20), la
      mitad del cambio que se cierra al cancelar (A24) y el historial que evita el *"Te decía:"*
      (T52m). Un recorrido medido contra ejecutores sueltos no es el recorrido.

      **La grilla del fixture es la del piloto, literal de `datos-barberia.md`**, con los tres
      servicios del Anexo 3 y sus precios —dos de $17.000 y el de $19.000—. No es prolijidad: las dos
      horas que los recorridos piden y no existen son las **17:00 de un martes** y las **20:00 de un
      viernes**, y las dos salen de asimetrías reales de esa grilla —el bloque de 40 minutos arranca
      a las 09:20, y el corte + barba termina un bloque antes a la tarde por preferencia del
      barbero—. Con una grilla inventada el recorrido no mide nada.

      **La medición, que es para lo que existe la tarea.** La unidad es *"un mensaje que no deja
      avanzar hasta que el cliente conteste"*, deducida del mensaje y no anotada a mano —un test que
      contara su propia contabilidad no mediría nada—: los **botones**, que salen exactamente donde
      hay una decisión que tomar; el **aviso que abre la conversación**, que sale sin botones a
      propósito (RF-1.2.1) y pregunta igual; y el **`CANCELADO` que ofrece el turno nuevo**, que el
      builder dio por bueno pero cuesta una respuesta. Los cuatro renglones de la tabla del `22:07`
      caen en los tres.

      | Recorrido | Confirmaciones entonces | Hoy | Mensajes del cliente |
      | :-- | --: | --: | :-- |
      | 2026-11-19, el cambio de día | **4** | **2** | 6 → 5 |
      | 2026-11-21, con la hora imposible | 4 *(y uno de más: "y tengo turno?")* | **3** | — |

      Las dos que quedan en el primero **no son las que el builder señaló**: el resumen es RF-2.3 —la
      única pantalla donde ve día, hora, precio y política juntos— y el aviso es RF-2.2 —el cargo, acá
      cero, que no se cancela sin mostrar—. La que se fue es la primera, el `YA_TIENE_TURNO` del
      `22:07:08` que preguntaba *"¿lo querés cambiar por este?"*: RF-7.2 le sacó el freno y hoy ese
      mismo pedido devuelve el resumen, con la lista de los turnos que tiene (RF-7.3). Y la tercera
      —el `CANCELADO` ofreciendo el de mañana— ya no hace falta, porque el turno nuevo se toma
      **antes** de soltar el viejo.

      **Lo que todavía no alcanza, medido y con su renglón de test.** El primer criterio de
      finalización pide que un cambio sin penalidad se complete con **dos** mensajes del cliente: el
      pedido y la confirmación final. Se cumple para la mitad que **toma** el turno nuevo —*"dale"* y
      *"Confirmar"*— y **no** para la que **suelta** el viejo, que cuesta otros dos. La causa es la
      que A24 dejó escrita: el cambio común no pisa ningún turno, así que no hay de dónde saber que
      el pedido era un cambio y la mudanza se queda sin quien la escriba. El test lo fija en dos
      renglones —las dos mitades, de a dos mensajes— para que el día que se resuelva **falle acá**,
      que es lo que tiene que pasar.

      **Y la pregunta que A24 le dejó a esta tarea, contestada con la medición delante.** Era: cuál
      sería la prueba de *"ya aceptó el cambio"* en un cambio sin pisada. El recorrido del 19 deja
      una candidata a la vista: el cliente **tocó "Cambiar el horario"** en el aviso, que es un botón
      que el sistema mismo le ofreció, sobre un turno que el sistema nombró y con el cargo ya
      mostrado. **No se implementa acá, y a propósito**: sería un productor nuevo de mudanzas y
      ninguna línea de la spec lo define, así que escribirlo sería inventar una política (principio
      3). Queda anotado como lo que es —una duda abierta con una respuesta plausible— y no como un
      pendiente disfrazado. Hay además un detalle que habría que resolver antes: `shortcuts.ts` **no
      resuelve `mover`** —el toque cae al modelo, por la decisión del 2026-11-04 de que un botón
      viejo no cancele solo—, así que el dato tendría que entrar por otro lado que el atajo.

      **Dos expectativas mías que la corrida corrigió**, y las dos quedaron escritas en el test con su
      motivo. (1) El aviso del `22:03` **sale sin botones**, y está bien: ese era el primer mensaje
      de la conversación y los botones nunca la abren (RF-1.2.1), así que el texto y los hechos
      —`sePuedeMover`— son lo único que tiene. Los botones se miden en el aviso que llega en el
      medio, que es el del paso (4). (2) A las 17:00 de un martes la hora de al lado es **16:40 y no
      17:20**: están a veinte minutos las dos y el empate lo gana la más temprana
      (`horarioAlQueApuntaba`).

      **Seis mutantes, seis muertos**, cada uno aplicado con `mutar.py`, corrido y restituido
      —verificado con `git status`, que al final mostraba solo el archivo nuevo—: meter
      `registrar_nombre` en `SIN_CATALOGO` (el saludo pierde los servicios); ignorar el horario que el
      cliente nombró al cancelar (**cancela el turno que quería conservar**, que es el peor de todos);
      devolver la grilla en vez de la hora pedida (el síntoma exacto del anexo); darle botones al aviso
      que abre la conversación; sacar los `turnos` del resumen; y dar por aceptado el cambio siempre
      (desaparece la confirmación de la cancelación, y con ella un renglón de la cuenta).

      **Las puertas:** `npx vitest run tests/prisma/schema.test.ts` → **82**; `npm test` → **3.328 en
      86 archivos** (eran 3.321 en 85), y las otras cuatro limpias. **Cero tokens**: los tres
      recorridos son deterministas y el único que gasta es el corpus de A7.

      **De los doce criterios de finalización, los diez que no necesitan gente están cubiertos**:
      cuatro acá (las confirmaciones, la hora puntual, la hora inexistente y el saludo), dos acá
      también por el camino (el segundo turno con la lista de los suyos, y cancelar sin un id del
      modelo), el de las 30 redacciones del aviso en A7 (`src/eval/casos-no-voy-a-poder.ts`), el del
      cambio **con** penalidad en A12, el del arrepentido en A13 y `mudanza.test.ts`, y el de no tener
      que preguntar por el turno preparado acá. El primero —los dos mensajes— es el único que queda
      corto, y está dicho arriba. Los dos que faltan son **A26** y **A27**, y los dos son con gente.

- [ ] **A26. El recorrido cronometrado con una persona ajena al desarrollo** (§10.1, era T53 de la
      001).
      *Cubre:* el criterio de finalización heredado de la 001 —*"un recorrido completo se cronometra
      en menos de 2 minutos"*— y **D11**, que lo dejó para después de RF-5, RF-7 y RF-2.
      *Hecho cuando:* saca un turno en **menos de 2 minutos** desde su primer mensaje y sin ayuda. El
      nombre se pide después de confirmar y no cuenta.
      *Notas:* la persona se quema una sola vez — la segunda pasada ya conoce el agente y deja de
      medir lo que el objetivo pide. Por eso va al final. La espera de la tanda es hoy **7 s** y la
      revisión de ese número ya se hizo con el cronómetro el 2026-12-18, así que esta prueba ya no
      tiene que elegirlo: solo confirmar que no se siente lento.

- [ ] **A27. La validación con el barbero** (§10.2, era T54 de la 001).
      *Cubre:* el último criterio de finalización de la spec, y el de la **007** que quedó
      explícitamente apuntado acá.
      *Hecho cuando:* el barbero lee conversaciones del agente **en distintas situaciones** y da el
      visto bueno. Se hace **una sola vez** y cubre lo acumulado en la 001 más lo nuevo de esta spec.
      *Notas:* el criterio lo reescribió el builder el 2026-12-08 por consecuencia directa de la 007:
      con la redacción puesta ya no hay una lista de textos que se pueda leer de corrido, así que lo
      que se valida es **cómo habla**, no un inventario.
