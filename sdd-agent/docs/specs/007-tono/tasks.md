# Tareas — Spec 007 (Tono: que el agente suene a una persona)

Derivado de `spec.md` y `plan.md`. Cada tarea entra en **20-40 minutos** y está en orden de dependencia: si una no se puede empezar, es porque falta una anterior.

Convención: `RF-x` y `RNF-x` remiten a `spec.md`, `Dn` a las decisiones de la spec —**D1 a D14**—, y `DTn` a las decisiones técnicas del plan, §9.

**Las tareas de esta spec se numeran `R1`, `R2`…** La 001 usó `T1` a `T54`, la 003 usa `C1` a `C24`, y la 002 todavía no abrió las suyas. El prefijo es por spec, por el motivo que la 003 dejó escrito: si dos specs numeran en la misma serie, un día las dos tienen una tarea con el mismo nombre. La `R` es de **redacción**.

**El orden es el del plan, §10, y lo fija una decisión: el juez va primero (D6).** No es lo vistoso. Es que `RNF-3` de la 002 dice que esta familia de problemas lleva **cuatro redacciones del prompt que no prendieron**, así que sin una línea base medida la fase 6 de acá es la quinta. Las fases 0 y 1 no tocan el camino del mensaje; la redacción, que es lo que se ve, entra en la fase 5.

**Cinco tareas gastan tokens y están marcadas con 💸:** R6, R17, R23, R24 y R25. Ninguna otra toca la red, y **ninguna corrida de `npm test` gasta un token** —el agente y el juez entran por parámetro y en los tests son dobles—. Antes de cada una de las cinco se avisa (RNF-5).

**Lo que no está acá, a propósito:** la lectura del barbero (es **T54** y vive en la 002, §10.2), la destilación de ejemplos del piloto (fuera de alcance en la spec) y las tareas de la 002, que arrancan **después** de esta spec (D2).

---

## Fase 0 — El juez (pasos 1 y 2 del plan)

Lo primero que se construye es la regla, no lo que se mide. Todo lo de esta fase corre **gratis** salvo R6.

- [x] **R1. La configuración del juez, por `src/config/`.** Hecha el **2026-12-08**. `ANTHROPIC_MODEL_JUEZ`, validada con zod en `env.claude.ts`, con `claude-sonnet-5-5` por omisión.
      *Cubre:* **RF-6.1** (el evaluador necesita saber con qué modelo juzga) y **D12**. Más la regla de la casa de que **nunca hay un `process.env` suelto**: la variable entra por `src/config/` y por ningún otro lado.
      *Hecho cuando:* `tests/config/env.test.ts` pasa con la variable nueva adentro, el valor por omisión es `claude-sonnet-5-5`, y las cinco puertas quedan en verde. ✔ · `tests/config/env.claude.test.ts` **nuevo, 8 tests** · `npx vitest run tests/prisma/schema.test.ts` → **75, sin tocar** · `npm test` → **2305 pasados en 72 archivos** (eran 2297 en 71) · typecheck, lint, build y format:check en verde, con `npm run format` antes.
      *Notas de cierre:* los tests se escribieron primero y salieron **5 rojos de 8** —dos de los tres que pasaban lo hacían **por vacío**, comparando contra un `undefined`, y es justo por eso que la aserción de que el valor es `claude-sonnet-5-5` convive con la de que es distinto del otro—. **Dos mutantes, dos muertos:** (a) el juez igualado a `MODELO_POR_OMISION` tira los dos tests del primer bloque; (b) el renglón sin documentar en `.env.example` pone rojo el test genérico, que además **nombra la variable** en el mensaje de la falla. La aserción que de verdad protege algo es *"no es el modelo que redacta"*: si fueran el mismo, el modelo que escribió el mensaje decidiría si suena natural y el número de RF-6 no mediría nada — se verifica, no se promete (C24). De paso se factorizó `campoDeModelo(porOmision)`, porque los dos campos de modelo comparten la rareza de que **la variable vacía cuenta como no puesta**, y esa regla ahora vive en un solo lugar en vez de dos.
      *Notas:* va en `env.claude.ts` y no en `env.ts` por el mismo motivo que `env.google.ts` está aparte: exigírsela al servidor le impediría arrancar por una variable que solo usa un comando. **`env.ts` quedó sin tocar a propósito** —importa los dos campos que el servidor necesita y el servidor nunca juzga—, así que el arranque de producción no pide nada nuevo. La constante `MODELO_DEL_JUEZ_POR_OMISION` vive en `env.claude.ts` porque `src/eval/juez.ts` nace en **R3**, y un archivo creado solo para guardar una constante es la carpeta que nadie pidió: si cuando el juez exista la necesita al lado, se muda ahí con el precedente de `MODELO_POR_OMISION`. El nombre de la variable usa `JUEZ` y no `JUDGE` porque *"juez"* ya es el identificador del concepto en este repo: el plan nombra `src/eval/juez.ts` y el comando `npm run juez`.

- [x] **R2. El corpus: las cinco situaciones.** Hecha el **2026-12-08**. `src/eval/situaciones.ts`: pregunta por el precio · avisa que no llega · pide una hora que no existe · toca un servicio en el atajo · saluda sin decir qué quiere, cada una con su recorrido, su contexto y su molde derivado.
      *Cubre:* **RF-6.4** (el corpus son situaciones medidas y no inventadas) y **D13**.
      *Hecho cuando:* un test verifica que están las cinco, que cada una trae `hechos` y el molde de hoy, que el molde **se obtiene llamando a `componer`** y no copiado a mano, y que las tres que salen del Anexo 3 citan la hora del recorrido del 2026-11-24. Sin red. ✔ · `tests/eval/situaciones.test.ts` **nuevo, 23 tests** · `npx vitest run tests/prisma/schema.test.ts` → **75, sin tocar** · `npm test` → **2328 pasados en 73 archivos** (eran 2305 en 72) · las cinco puertas en verde.
      *Notas de cierre — dos hallazgos que decidieron el diseño.* **(1) `componer` ya adjunta los hechos**: llama a `datosDeLaSalida` y los pega en `mensaje.datos`, así que una sola llamada da el molde **y** los hechos y no hay dos fuentes que se puedan desincronizar. **(2) El atajo no pasa por `componer`**: `textoPedirCuando` devuelve una cadena pelada, **sin `datos`**. O sea que la situación del atajo tiene hoy `hechos: undefined`, y eso no es un defecto del corpus — es el agujero medido del Anexo 3, el que R11 va a tapar. De (2) salió que el molde tenga **dos orígenes** y que el tipo los discrimine (`via: 'componer' | 'atajo'`).
      *Notas de cierre — cómo se resolvió "y no copiado a mano".* Con el **tipo** y no con un test: `SituacionMedida` no tiene ningún campo donde poner el texto del molde, así que no hay dónde copiarlo. El **mutante (b)** lo confirma: poner un molde literal no compila (`TS2322: Type 'string' is not assignable to type 'OrigenDelMolde'`).
      *Notas de cierre — la reproducción, que es el test que de verdad protege algo.* El fixture tiene que producir, palabra por palabra, el texto que el cliente leyó. **Las tres que tienen el texto guardado reproducen, carácter por carácter: cero deriva.** T52m y T52r entraron después de algunos recorridos y no cambiaron ninguno de estos tres moldes, así que no hubo que anotar ninguna deriva. Una sola normalización, y está escrita: la tabla del Anexo **aplanó el salto de línea** —`juntar` une con `\n` y una tabla de markdown no puede contener uno—, así que la comparación normaliza esa diferencia y ninguna otra. **Dos de las cinco no tienen el texto guardado** y lo declaran con el motivo, en vez de inventarlo: `saludo` (la ventana de Redis son diez entradas y la sesión llegó a catorce) y `no-llega` (el tramo de las 22:03 figura en `EventoAgente` con función y resultado, pero sus textos ya habían rotado).
      *Notas de cierre — mutantes, cuatro y los cuatro muertos.* (a) una hora del recorrido cambiada **por un segundo** → caen dos, el de las horas del Anexo 3 y el que ata el contexto al recorrido; (b) el molde copiado a mano → no compila; (c) hechos inventados para el atajo → cae el del agujero medido; (d) el contexto movido **un día** → lo caza el test del contexto pero **no** el de reproducción, porque del 22 al 24 sigue siendo *"el martes"*; (d′) movido al día del turno → ahí sí cae el de reproducción, *"el martes"* → *"hoy"*. Vale anotar el (d) tal cual salió: el test de reproducción no es sensible a cualquier corrimiento, y el que fija el instante es el otro.
      *Notas:* el corpus de `casos.ts` **no sirve** para esto: mide a qué función mapea un mensaje y sus casos no tienen ni `tool_result` ni texto final. Por eso el archivo nuevo se llama `situaciones.ts` y no `corpus.ts`, y `casos.ts` no se tocó. **Deuda anotada:** `hora-que-no-existe` fija el `YA_TIENE_TURNO` de hoy por decisión del builder —R6 mide la línea base sobre el comportamiento que existe—, así que **se muda cuando entre RF-5 de la 002**, y el test de reproducción se va a poner rojo y avisar; el prefijo *"Te decía:"* del `22:03:11` es T52m en vivo y es **evidencia para R15**; y la duración de 40 minutos del corte + barba es la que dijo el texto medido, no una verificación de que sea la correcta. El test del agujero del atajo **cambia de signo en R11** a propósito, y queda anotado en el archivo.

- [x] **R3. El prompt del juez y el parseo de su veredicto.** Hecha el **2026-12-08**. `src/eval/juez.ts`: el prompt, el esquema zod del veredicto, el parseo y el veredicto por caso.
      *Cubre:* **RF-6.1** y **RF-6.2** enteros. **RF-6.6 solo en parte, y conviene decirlo:** el campo `porque` es lo que vuelve posible que el builder discuta un caso sin volver a pagar la corrida, pero **nada agrega todavía un caso al corpus** cuando él no coincide — eso queda abierto.
      *Hecho cuando:* con un juez falso, tres tests pasan: un veredicto bien formado se parsea; uno **mal formado cae a `no_medido` y no a `falla`**; y **una falla de fidelidad fija `veredicto: "falla"` aunque naturalidad y concisión vengan en 5**. ✔ · `tests/eval/juez.test.ts` **nuevo, 29 tests** · `npx vitest run tests/prisma/schema.test.ts` → **75, sin tocar** · `npm test` → **2357 pasados en 74 archivos** (eran 2328 en 73) · las cinco puertas en verde.
      *Notas de cierre — tres criterios, y solo dos se le preguntan al modelo.* RF-6.1 pide fidelidad, naturalidad y concisión. La **fidelidad la calcula el código** —el guardia de R16— y entra acá ya resuelta, por parámetro. Pedírsela al modelo sería **medir la alucinación con el alucinador**: el que puede inventar un precio no es quien tiene que decidir si se inventó un precio. Al modelo se le pregunta solo lo que es de opinión. El **mutante (i)** —el prompt pidiéndole la fidelidad— cae.
      *Notas de cierre — la frontera de `correr.ts` se invierte acá, y es el hallazgo de la tarea.* Allá un `ErrorDeClaude` es culpa del modelo que se mide y cuenta como **falla**. Acá el que se mide es **el que redactó**, y el juez es el **instrumento**: un instrumento roto no puede reprobar al medido, así que todo lo que tire el juez —incluido un `ErrorDeClaude`— va a `no_medido`. Con una excepción que también quedó fijada: **una falla de fidelidad sigue siendo falla aunque el juez se trabe**, porque esa la calculó el código y que el juez no conteste no borra un dato sin respaldo que ya se midió.
      *Notas de cierre — la fidelidad es puerta y no sumando.* Si entrara en un promedio, dos cincos y una falla darían 3,33 y pasarían el mínimo. El **mutante (g)** —promediarla— cae con **tres** tests, uno de ellos escrito justamente con esa cuenta adentro. Y los dos puntajes **se guardan igual** en un caso reprobado por fidelidad: son lo que R23 compara contra la línea base, y sacarlos por un caso reprobado la sesgaría.
      *Notas de cierre — el prompt lleva los hechos, y por qué.* Sin ellos no se puede ver que un mensaje **se dejó afuera el único dato que importaba**, que es exactamente lo que pasó en el Anexo 3 a las `18:23:52`: el molde del atajo no afirmó nada falso, **omitió** el precio, así que el guardia de fidelidad lo deja pasar y la prosa sola suena bien. Eso no es un cuarto criterio —RF-6.1 define tres— sino la lectura literal del primero: un mensaje que ignora el dato que tenía a mano es lo que suena a formulario. Queda anotado como una **lectura que R6 va a validar con números**, no como un criterio nuevo.
      *Notas de cierre — dos cosas chicas que importan.* El tipo `Veredicto` y las tres cubetas **se reusan de `correr.ts`**, no se redefinen. Y **el motivo nunca repite lo que contestó el juez**: lo que se juzga es un mensaje al cliente y puede llevar su nombre adentro —*"Listo, te anoto como Mateo"*—, y el motivo termina en un log (RNF-6); se dice qué campo está mal y no con qué valor, el criterio de `TEXTO_ARGUMENTOS_INVALIDOS`. Hay un test que lo fija.
      *Notas de cierre — mutantes, cuatro y los cuatro muertos.* (g) la fidelidad promediada → **3 rojos**; (h) un veredicto ilegible contado como falla → **3 rojos**; (i) el prompt pidiéndole la fidelidad al modelo → 1; (j) el parseo exigiendo el JSON pelado → 1, el del veredicto envuelto en prosa o en un bloque de código, que se tolera a propósito porque rechazarlo convertiría en `no_medido` un veredicto que estaba bien.
      *Notas:* `MINIMO_ACEPTABLE = 3` sobre 5 es el piso de los dos puntajes de opinión, en un solo lugar y no repartido por el código. Es un número que **R6 va a poder discutir con distribuciones reales en la mano**; hoy no hay ninguna. La aritmética de los promedios y los conteos **no está acá**: es R4.

- [x] **R4. La aritmética de los tres criterios y las tres cubetas.** Hecha el **2026-12-08**. `contarVeredictos` en `src/eval/juez.ts`, con la fidelidad en casos, los dos promedios y el corte por lado.
      *Cubre:* **RF-6.1** (los tres criterios, contados) y **RF-6.2** (la fidelidad como puerta también en el agregado). Más **RF-6.5** en lo que le toca: el corte `molde` contra `modelo` es lo que le da denominador a la comparación.
      *Hecho cuando:* la fidelidad se cuenta **sobre lo medido** —el ejemplo del plan §7: `3/4` y no `4/5` cuando uno se cayó con un 429—, los promedios excluyen `no_medido`, y el **mutante (g)** —promediar la fidelidad en vez de tratarla como puerta— cae con un rojo. ✔ · **17 tests nuevos** en `tests/eval/juez.test.ts`, que queda en 46 · `npx vitest run tests/prisma/schema.test.ts` → **75, sin tocar** · `npm test` → **2374 pasados en 74 archivos** (eran 2357; el archivo es el mismo) · las cinco puertas en verde.
      *Notas de cierre — dos conteos que parecían uno.* `fidelidad.medidos` son los casos **con veredicto**; `puntajes.conPuntaje` son los que **trajeron puntaje**, y no son el mismo conjunto: el caso que deja R3 —la fidelidad falló **y** el juez se trabó— tiene veredicto `falla`, así que está medido, y tiene los dos puntajes en `null`. Llamarlos igual habría hecho que un promedio se calculara sobre un denominador equivocado sin que nada se pusiera rojo. Los dos campos se llaman distinto a propósito y hay un test que fija la diferencia.
      *Notas de cierre — el test que resultó ser el único que muerde.* El **mutante (k)** —promediar los `no_medido` como cero— mata **un solo** test: el del caso borde de arriba. El que parecía cubrirlo —*"un caso sin puntajes no arrastra el promedio"*— sigue verde, porque ahí el `no_medido` lo filtra `contarVeredictos` **antes** de llamar a `promediar`, así que pasa por el filtro de arriba y no por el manejo de `null`. Sin ese caso borde el mutante sobrevivía. Queda anotado porque es el tipo de verde falso que esta casa ya cazó dos veces (T52r y la racha).
      *Notas de cierre — la fidelidad no entra en los promedios, y es el mutante (g).* Doblada adentro del promedio de naturalidad, cae con **siete** tests. Lo que sí entra son los puntajes de un caso reprobado por fidelidad: están medidos, y son lo que R23 compara contra la línea base —sacarlos la sesgaría—. Los otros dos: **(l)** la fidelidad contada sobre el total y no sobre lo medido → 2 rojos, uno de ellos el `3/4` del plan; **(m)** el promedio vacío devolviendo `0` en vez de `null` → 3 rojos, porque un *0 de 5* se lee como el peor puntaje posible cuando lo que pasó es que no se midió nada.
      *Notas:* las tres cubetas son las de `correr.ts` y se reusan por el mismo motivo que allá: un 429 o un timeout no son el modelo escribiendo mal, y contarlos como fallas haría que el número dependa de la conexión. Los no medidos se agrupan por el **motivo exacto**; acortarlo para mostrarlo —el `1 x 429` del plan— es formateo y es de **R5**.

- [x] **R5. `juez.cli.ts`: argumentos, salida humana y los tres códigos.** Hecha el **2026-12-08**. `npm run juez`, repartido en tres: `juez.entrada.ts` (los argumentos), `juez.reporte.ts` (la salida humana y los tres códigos) y `juez.cli.ts` (el cableado, sin tests).
      *Cubre:* **RF-6.3** (mide la redacción final: el texto y los hechos salen de `moldeDeHoy`, que llama al código de verdad), **RNF-5** (el encabezado avisa antes de la primera llamada), **DT-8** y **DT-9** enteros. **RF-6.5 en lo que le toca:** `--linea-base` escribe el archivo y `--comparar` lo lee y muestra la diferencia por criterio; el número que va adentro lo pone R6.
      *Hecho cuando:* `npm run juez` corre las cinco situaciones **con maniquí, sin tocar la red**, y sale `0`; sin corpus o sin línea base para comparar sale `2`; con una falla de fidelidad simulada sale `1`; `--json` imprime el registro del plan §2.2; y el progreso se escribe caso por caso mientras corre. ✔ · los cinco se corrieron de verdad: `0` con el maniquí, `2` por los cuatro caminos que hay —argumento mal escrito, `--situacion` que no existe, `--comparar` sin línea base, y `--linea-base` con `--comparar`—, `1` con el guardia mutado y `2` otra vez con el juez mutado para trabarse en los cinco casos. · `tests/eval/juez.entrada.test.ts` **nuevo, 20 tests** · `tests/eval/juez.reporte.test.ts` **nuevo, 40 tests** · `tests/eval/juez.test.ts` **46 → 73** · `npx vitest run tests/prisma/schema.test.ts` → **75, sin tocar** · `npm test` → **2462 pasados en 76 archivos** (eran 2374 en 74) · las cinco puertas en verde.
      *Notas de cierre — el test de la casa que obligó a documentar el comando.* La suite creció **88** y los archivos nuevos suman 87. El que falta no lo escribió esta tarea: `tests/agents.test.ts` tiene un `it.each` sobre los scripts de `package.json` que exige que cada uno esté documentado en `AGENTS.md`, así que agregar `"juez"` agregó un test solo. Vale anotarlo porque es la casa funcionando: la línea de `AGENTS.md` no fue prolijidad, era la condición para que la suite siguiera verde.
      *Notas de cierre — el timeout heredado, que es el hallazgo de la tarea.* `crearClienteDelSdk` fija 8 s, y esos 8 s son el presupuesto del **ciclo del cliente** (RNF-1 da 10 s para todo). El juez corre fuera de ese camino, contra un modelo más grande y sin nadie esperando en un chat: con los 8 s heredados, R6 habría pagado los tokens de entrada de las cinco situaciones y medido `no_medido` por timeout en todas, que es la peor forma de gastar. Se le dio un presupuesto propio —`TIMEOUT_DEL_JUEZ_MILISEGUNDOS`, un minuto— con un parámetro **opcional** en `crearClienteDelSdk`: el valor por omisión no se movió, así que el servidor y el simulador siguen con el de siempre. Eso toca `claude.client.ts`, que el plan §1 **no listaba entre los tocados**, y queda escrito acá.
      *Notas de cierre — la fidelidad se puede volver un promedio sin tocar una cuenta.* En R4 el riesgo era la aritmética; acá alcanza con **imprimirla** como *"4,2 de 5"* al lado de los otros dos, y el criterio que era una puerta pasa a ser un sumando sin que ningún número cambie. Por eso el renglón dice al lado qué es. El **mutante (r)** —la fidelidad formateada como promedio— cae con **cuatro** tests, uno de ellos el que afirma que *no* aparece como *"X de 5"*.
      *Notas de cierre — el orden de los códigos es una decisión.* La fidelidad se evalúa **antes** que la comparación contra la línea base: al revés, un texto que inventó un precio se salvaría por haber subido el promedio. El **mutante (n)** —la puerta de fidelidad fuera del código de salida— cae con 2, y uno de los dos es exactamente ese caso. Los otros dos: **(q)** `--claude` prendido por omisión → **3 rojos**, los tres que fijan que para gastar hay que escribirlo (DT-8, RNF-5); **(p)** el maniquí contestando 5 en vez del mínimo → 1, porque un 5 regalado hace que una corrida gratis se confunda con una medición buena.
      *Notas de cierre — los tests se escribieron primero pero no se los vio en rojo.* Los tres archivos se escribieron antes del código y la primera corrida salió verde de una, así que la etapa roja no se observó. Lo que prueba que muerden son los seis mutantes y no esa corrida, y conviene decirlo así en vez de dar por buena una secuencia que no pasó.
      *Notas:* el maniquí es el modo por omisión y los tokens se piden a mano con `--claude`, igual que en `npm run simular`. **Tres módulos y no uno:** el plan §1 agrupaba `juez.ts` + `juez.cli.ts`, y los argumentos y la salida humana se fueron a módulos propios por la convención de la casa —`export/entrada.ts`, `reporte.ts`—, que es justo lo que permite que el cableado siga sin tests y que los tres códigos sí los tengan. **La línea base por omisión vive en `sdd-agent/docs/specs/007-tono/linea-base.json`**, dentro de la spec, para que la medición se revise en el mismo diff que el documento que la pide; **hoy no existe y la escribe R6** —la que se usó para probar el viaje ida y vuelta era del maniquí y se borró—. Su esquema está **anotado con el tipo** (`z.ZodType<RegistroDelJuez>`): si el registro gana un campo, el esquema deja de compilar en vez de leer una línea base vieja a la que le falta un dato. **Dos deudas nombradas:** la fidelidad entra por un puerto que **aprueba todo** hasta R16 —los moldes son correctos por construcción, DT-6, y está escrito en un solo lugar con su nombre a la vista—; y hoy cada situación da **un** caso, el del molde, así que `--caso` arma el id con `-molde` pegado: cuando entre la redacción (R18 a R21) va a dar dos y ese filtro se toca.

- [x] **R6. 💸 La línea base: los moldes de hoy, puntuados.** Hecha el **2026-12-09**. `sdd-agent/docs/specs/007-tono/linea-base.json`, cinco registros, juzgados por `claude-sonnet-5-5`. **Naturalidad 3,6 · concisión 4,4** sobre 5.
      *Cubre:* **RF-6.5** y **D7** (los moldes de hoy pasaron por el mismo juez, primero, y el archivo queda), y **RNF-6** en la mitad que le toca: el costo del **juez** está medido; el costo **por conversación en producción** —la segunda llamada por ciclo— no existe todavía y se mide cuando entre el redactor (R18 a R21).
      *Hecho cuando:* existe el archivo de línea base con un puntaje de naturalidad y de concisión **por situación**, la fidelidad de los moldes está en cero fallas —si no lo está, eso es un hallazgo y se escribe—, y **el costo de la corrida está medido y anotado**, que es lo que confirma o desmiente el supuesto de D12 de poder correr el juez en cada tarea. ✔ · `npm run juez -- --linea-base --claude` → **5 casos, 0 fallas de fidelidad, código 0**, archivo escrito · **US$ 0,0119** la corrida · `--comparar` verificado contra el archivo de verdad **gratis, con el maniquí**: 3,0 contra 3,6 → código **1**, que es el camino de *"bajó de la línea base"* ejercitado con datos reales · **17 tests nuevos** (`juez.reporte.test.ts` 40 → 57) · `npx vitest run tests/prisma/schema.test.ts` → **75, sin tocar** · `npm test` → **2479 pasados en 76 archivos** (eran 2462) · las cinco puertas en verde.
      *La línea base, por situación.* `atajo` **5 · 5** · `precio` **5 · 5** · `no-llega` **4 · 4** · `saludo` **2 · 4** · `hora-que-no-existe` **2 · 4** (naturalidad · concisión). Dos de cinco reprobaron por naturalidad, y son **los dos primeros mensajes de una conversación**. El `saludo` es la tesis de la spec con número: a un *"hola"* el molde contesta *"Listo, te anoto como Mateo."*, y el juez escribió que responde *"como si hubiera pedido algo, sin saludar ni preguntar qué necesita"*.
      *Notas de cierre — el hallazgo, y es grande: el caso que justifica la spec sacó 5/5.* El `atajo` —el del Anexo 3, el que **se come el precio**— salió con naturalidad 5 y concisión 5, o sea en el techo de la escala. Y lo sacó **por el agujero que R2 documentó**: el atajo no pasa por `componer`, así que sus `hechos` son `undefined`, el prompt del juez le dijo *"sin hechos"* y el juez juzgó **la prosa sola**, que está impecable. **La línea base subestima lo malo que es hoy**, y en ese caso R23 no tiene a dónde subir. Tres consecuencias, anotadas para que nadie las descubra tarde: **(1)** le pone número a la lectura que R3 dejó escrita —el juez solo puede ver una **omisión** si los hechos están a la vista—; **(2)** **R11 tiene que entrar antes de que ese caso se vuelva a medir**, porque es el que le da hechos al atajo; **(3)** cuando R11 entre, **ese 5/5 va a bajar, y esa baja es una mejora de la medición y no una regresión** —R23 no la puede leer como que el prompt empeoró—. La prueba de que el mecanismo funciona cuando sí hay hechos está en el otro caso: en `hora-que-no-existe` el juez escribió solo *"omite el precio de 17000 que el mostrador diría"*, sin que se le pregunte por eso.
      *Notas de cierre — las cero fallas de fidelidad **no están medidas**, y hay que decirlo.* El número es cero porque **el guardia de R16 todavía no existe** y el puerto del CLI aprueba todo (los moldes son correctos por construcción, DT-6). O sea que es tautológico, no un resultado: la fidelidad de la línea base se vuelve a medir de verdad cuando R16 entre, y recién ahí ese cero significa algo. Lo único que hay hoy es evidencia indirecta y vale lo que vale: en los cinco porqués el juez —al que **no** se le pregunta por fidelidad— no señaló ni un dato falso.
      *Notas de cierre — el costo, que es el dato que decide.* **US$ 0,0119 la corrida completa**: 3.394 tokens de entrada y 509 de salida, a US$ 2 y US$ 10 por millón. **D12 queda confirmado con número**: correr el juez en cada tarea cuesta un centavo, y cien corridas US$ 1,19, así que no hace falta racionarlo a una por spec. La estimación previa fue US$ 0,02 y **se equivocó en los dos lados, que se compensaron**: la entrada salió **54 % más alta** —la relación real es ~2,2 caracteres por token en español con JSON adentro, no 3,5— y la salida salió **un tercio** de lo supuesto, 509 contra 1.500, o sea que con `effort: low` el razonamiento casi no gastó. Las dos relaciones quedan escritas para la próxima estimación.
      *Notas de cierre — un hueco de DT-9 que esta corrida destapó.* La corrida salió con código **0** teniendo **dos de cinco casos con veredicto `falla`**. Es exactamente lo que dice la tabla del plan §7 —el `1` es por fidelidad o por bajar de la línea base, y sin línea base no hay de qué bajar— pero conviene tenerlo escrito: **una corrida sin línea base no puede fallar por tono**. Desde ahora el archivo existe, así que el caso deja de darse en la práctica; queda anotado por si alguien corre el juez en un clon sin él.
      *Notas:* se avisó antes de correrla con la estimación al lado, y es la primera vez que esta spec gastó. **Lo que R6 tocó del territorio de R5 y por qué:** la sección *"Por situación"* del reporte, porque el *Hecho cuando* pide un puntaje **por situación** y una línea base que para leerse hay que abrir con un editor es una línea base que nadie mira. La tabla de precios vive en `juez.reporte.ts` con **los dos modelos que este repo usa y la fecha de la lista**: un modelo que no esté ahí no se cobra a ojo, el reporte muestra los tokens y dice que no sabe cuánto costó. **El archivo se commitea** —no lleva nada que no esté ya en `situaciones.ts`— y vive dentro de la spec para revisarse en el mismo diff que el documento que lo pide.

---

## Fase 1 — El historial (paso 3 del plan, DT-11)

Va antes de la redacción porque es su **precondición**: si el historial dice que al cliente ya le contestaron, la redacción sale cálida y sobre el tema equivocado.

- [ ] **R7. Reproducir el caso de RF-5 con el historial a la vista.** Dos mensajes del cliente con un ciclo corriendo en el medio.
      *Cubre:* RF-5.2.
      *Hecho cuando:* hay un test que **falla mostrando el historial desordenado** —*cliente: "a las 5"*, *cliente: "mejor a las 6"*, *herramienta: (sobre las 17:00)*—. **Si no se puede reproducir, la tarea se cierra escribiendo por qué y RF-5 no se toca:** es la condición que puso la 002 y que la spec no relaja.
      *Notas:* la causa está verificada en el código —el mensaje del cliente se anota cuando llega y la respuesta cuando el ciclo termina— pero que eso sea lo que hizo decidir al modelo **no está probado**: el historial de Redis guarda diez entradas y los textos de las `19:24` ya habían rotado cuando se miró.

- [ ] **R8. Arreglar el orden del historial.** Cuál de los dos lados se mueve lo decide R7 y no este plan.
      *Cubre:* RF-5.1.
      *Hecho cuando:* el test de R7 pasa, un test nuevo fija que **una respuesta nuestra nunca figura después de un mensaje del cliente que esa respuesta no contestó**, y la suite completa sigue en verde.

---

## Fase 2 — Los hechos (paso 4 del plan)

- [ ] **R9. Los valores renderizados: `precioEnPesos`, `duracionTexto`, `dia`.** El precio en pesos, la duración en palabras y el día en palabras, al lado del número que ya viaja.
      *Cubre:* RF-4.2, DT-4.
      *Hecho cuando:* los tres campos viajan; un test verifica que **salen de `enPesos` y `diaEnPalabras`** y no de un formateo nuevo escrito al lado —si hubiera dos formas de escribir un precio, el guardia de R16 fallaría contra una de las dos—; y el test de la lista blanca sigue cerrado.
      *Notas:* esto es lo que vuelve posible el guardia, y es DT-4: el guardia **compara cadenas**, así que con solo `17000` un *"$17.000"* correcto nunca coincidiría y el guardia sería inútil o rechazaría todo.

- [ ] **R10. `penalidad.montoEnPesos` y `porcentajeTexto`.** Los dos campos que D10 agregó.
      *Cubre:* RF-4.2, RF-3.2, D10.
      *Hecho cuando:* los dos viajan en las salidas que traen penalidad, el guardia de R16 los va a poder leer, y el test de la lista blanca sigue en verde.
      *Notas:* entran ahora y no cuando la 002 los necesite. Con el término del monto anulado (D9), el guardia es lo único que cuida ese dato, y donde va a morder es en la **002, RF-1.2**: el aviso de *"no voy a poder ir"* informa la penalidad **sin botones** cuando es el primer mensaje de la conversación.

- [ ] **R11. Los tres indicadores: `pedidaEstaLibre`, `escrituraConfirmada`, `primeraOfertaDeLaSesion`.**
      *Cubre:* RF-3.4, RF-2.1, RF-1.3, RF-4.4, RF-4.5.
      *Hecho cuando:* un test por indicador verifica que sale `true` en el caso que lo justifica y `false` en el resto; y **el atajo trae el precio y la duración del servicio tocado**, que es el dato que el molde del Anexo 3 perdió.
      *Notas:* `escrituraConfirmada` no es un adorno: es el término 2 de la línea de R13, y es lo que hace que `CANCELADO` sea determinista **siempre** y no según la penalidad.

- [ ] **R12. La regla de gobierno del archivo, invertida.** De *"los datos respaldan lo que el texto afirma"* a *"alcanzan para escribir el texto"*.
      *Cubre:* RF-4.1, RF-4.3.
      *Hecho cuando:* el encabezado de `datos-de-la-salida.ts` dice la regla nueva **y sigue diciendo por qué la lista blanca existe** —*"el primero que se cuele puede ser un teléfono"*—, y el test que la protege cubre también los campos de R9, R10 y R11: ni `id`, ni el `inicio` en UTC, ni `expiraEn`, ni ningún teléfono, ni datos en `DERIVADA`.
      *Notas:* es la tarea más chica de la spec y la más delicada de leer: el mismo archivo que existe para que no viaje un dato personal pasa a ser la fuente del mensaje. La lista blanca es lo que hace que las dos cosas convivan.

---

## Fase 3 — La línea (paso 5 del plan)

- [ ] **R13. `linea.ts`: los cuatro términos.** Forma interactiva · afirmación de una escritura · los dos fallos de la primera vuelta · sin hechos.
      *Cubre:* RF-2.1, RF-2.4, RF-2.5, D4, D9.
      *Hecho cuando:* hay un test por término; el **mutante (b)** —un mensaje con botones mandado al modelo— cae; y cae también un mutante que **reintroduce el término del monto**, que es lo que D9 anuló.
      *Notas:* cuatro términos y ni un juicio semántico. Los mensajes que comprometen plata entran por el término 1 (botones) o por el 2 (escritura), no por mencionar una cifra.

- [ ] **R14. El test de los dieciocho códigos.** La verificación que RF-2.2 exige, y que no repite la regla.
      *Cubre:* RF-2.2, D4.
      *Hecho cuando:* el test recorre **los dieciocho códigos** que hoy resuelve `aTexto`, los clasifica con la función de R13 —no con una lista escrita en el test—, y afirma que nada con `botones`, `lista`, `contacto` o `escrituraConfirmada` cae del lado del modelo; que `CANCELADO` es determinista **siempre**; y que agregar un código ficticio con botones lo pone **rojo**.
      *Notas:* es el patrón de C24 —se verifica, no se promete— y es lo que impide que la línea se vuelva una tabla que alguien tenga que mantener.

- [ ] **R15. El prefijo de la repetición, detrás de la línea.** El *"Te decía:"* de T52m queda solo del lado determinista.
      *Cubre:* RF-5.3.
      *Hecho cuando:* un test fija que el prefijo **no puede aparecer en un mensaje que redactó el modelo**, y queda anotado en la spec si del lado determinista aparece alguna vez —si no aparece nunca, `sinRepetir` se borra, y eso es una duda abierta que esta tarea deja medida en vez de decidirla a ciegas.

---

## Fase 4 — El guardia (paso 6 del plan)

- [ ] **R16. `fidelidad.ts`: las cuatro formas y el respaldo.** Horas, precios, duraciones y días en palabras contra lo que los hechos puedan mostrar.
      *Cubre:* RF-3.2 y **RNF-2**: es la tarea que sostiene el principio 3 de la constitución, y la única de la spec que lo vuelve verificable.
      *Hecho cuando:* la tabla de texto × hechos pasa; un `duracionTexto` que **no** coincide se rechaza; un precio sin respaldo se rechaza; un monto de penalidad sin respaldo se rechaza (R10); y el **mutante (a)** —el guardia devuelve siempre `ok`— cae.
      *Notas:* es código y no prompt, y es lo que permite afirmar que *"nunca inventar"* sigue en pie: hoy nada compara el texto que sale con los datos que lo respaldan, porque el texto **es** el molde. Función pura: sin base, sin reloj y sin red. El principio 2 no lo toca nadie —la segunda vuelta redacta un texto, no ejecuta nada— y el principio 5 lo cuida R21, que lee el tope de la racha de la base.

- [ ] **R17. 💸 La tasa de falsos positivos del guardia.** Sobre el corpus de R2 y la línea base de R6.
      *Cubre:* RF-3.2, y la duda abierta del guardia en la spec.
      *Hecho cuando:* el número está **medido y escrito**; y si pasa del umbral que esta tarea fija por adelantado, queda anotado **qué forma hay que dejar de mirar** —el candidato es la duración, porque *"N min"* colisiona con cualquier número en prosa—.
      *Notas:* mientras no esté medido el guardia se queda como está: el costo de un falso positivo es que sale el molde, que es el comportamiento de hoy.

---

## Fase 5 — El redactor (paso 7 del plan)

- [ ] **R18. El presupuesto de tiempo de la segunda vuelta.** Por `src/config/`, con zod.
      *Cubre:* RF-7.2.
      *Hecho cuando:* la variable está en `.env.example` y en el esquema —`tests/config/env.test.ts` en verde—, y un test fija que **el techo de la segunda vuelta es estrictamente menor que el de la primera** y que los reintentos son **cero**.
      *Notas:* hoy la única llamada tiene 8 segundos y un reintento, contra los 10 de RNF-1 de la 001: dos llamadas con ese presupuesto no entran.

- [ ] **R19. `redactor.ts`: la segunda llamada.** Arma el pedido con los hechos y el historial, y devuelve el borrador o `null`.
      *Cubre:* RF-3.1, RF-7.2.
      *Hecho cuando:* contra un doble, cuatro tests pasan: el timeout devuelve `null`, el rechazo devuelve `null`, **el cliente se llama una sola vez** —el mutante (d), que reintenta, cae—, y los hechos que se mandan son los del `tool_result` y nada más.
      *Notas:* vive en su propio archivo y no en `claude.client.ts` (DT-1): el contrato de ese archivo es devolver **una decisión**, y mezclarlo es lo que habilita el mutante de la racha.

- [ ] **R20. El cableado en el ciclo: línea → redacción → guardia → enviar.**
      *Cubre:* RF-2.3, RF-3.1, RF-3.3, RF-3.5, D5.
      *Hecho cuando:* el orden está fijado por un test; con la segunda vuelta caída, vencida o rechazada por el guardia **sale el molde y nunca silencio**; un borrador que pasa el techo de caracteres cae al molde; `EventoAgente` guarda **el código** y no el texto redactado; el **mutante (c)** —el borrador reemplaza al molde aunque la fidelidad lo rechace— cae; y **el `git diff` de `compose.ts` no muestra ni un texto borrado ni reescrito** (RF-2.3): los dieciocho moldes quedan como piso, y lo único que cambia es cuándo salen.
      *Notas:* el molde ya está compuesto **antes** de la segunda vuelta, así que el camino de fallo no construye nada: descarta el borrador y manda lo que ya tenía.

- [ ] **R21. La racha: las tres propiedades.** El invariante de que **la segunda vuelta no es una decisión**.
      *Cubre:* RF-6.2 de la **001** —el invariante heredado—, y el plan §5.
      *Hecho cuando:* los tres tests pasan: (1) una función que corre bien **y se redacta** no suma repregunta y **reinicia** la racha; (2) una redacción que cae al molde **tampoco** suma; (3) `ARGUMENTOS_INVALIDOS` sigue sumando **y** su mensaje sigue siendo determinista. Y el **mutante (e)** —la segunda vuelta pasando por el camino de la decisión— cae con los tres.
      *Notas:* es el test más importante de la spec y el que protege el bug más silencioso: si la redacción reentrara por el camino de la decisión, **cada función que corre bien sumaría una repregunta** y toda conversación derivaría a una persona a los `maxRepreguntas` ciclos. Nada falla, el agente contesta bien, y el cliente queda derivado.

---

## Fase 6 — El prompt (paso 8 del plan)

Recién acá, y con la línea base de R6 en la mano. Antes de R6 esto sería la quinta redacción del prompt sin medir.

- [ ] **R22. Partir el prompt en estático y dinámico.** Sin cambiar ni una palabra de lo que dice.
      *Cubre:* RF-1.1, RNF-4, DT-12.
      *Hecho cuando:* un test de regresión verifica que `armarSystemPrompt` devuelve **exactamente lo mismo** que antes del cambio; otro fija que el bloque estático **no contiene la hora, ni la propuesta pendiente, ni nada que cambie por mensaje** —si lo contuviera, el caché nunca acertaría— y el **mutante (h)** cae; y la suite completa sigue verde.
      *Notas:* la partición sirve para RF-1 sola, aunque el caché todavía no esté medido (DT-12). Si el caché no rinde, esto no se tira.

- [ ] **R23. 💸 La persona y los ejemplos.** El rol de quien atiende el mostrador, los tres ejemplos del builder y las preguntas sin fórmula.
      *Cubre:* RF-1.1, RF-1.2, RF-1.3, RF-1.4, RF-1.5, RF-1.6, D11.
      *Hecho cuando:* `npm run juez -- --comparar --claude` muestra que la **naturalidad y la concisión suben sobre la línea base de R6 sin perder un solo caso de fidelidad**, y el caso del Anexo 3 —el atajo a *Corte + barba* en medio de una charla sobre el precio— **sale con el precio**. Si la naturalidad no sube, eso es el resultado y se escribe: RF-1.6.
      *Notas:* el límite de emojis queda acá, en el prompt, y lo mide el juez como parte de naturalidad (D11). Fuera del guardia a propósito: el emoji es tono y no fidelidad.

---

## Fase 7 — El cierre (paso 9 del plan)

- [ ] **R24. 💸 Latencia y costo por conversación.** El ciclo entero, con sus dos vueltas.
      *Cubre:* RF-7.1, RF-7.3, RNF-6.
      *Hecho cuando:* la latencia del ciclo completo está medida sobre el recorrido del anexo de la 002 y queda **por debajo de los 10 segundos** de RNF-1; el **costo por conversación** está escrito con la línea base de hoy al lado; y si la segunda vuelta resulta el cuello de botella, queda escrito y **se aplica RF-7.3**: se saca y se vuelve al molde.
      *Notas:* es el criterio que puede dar por tierra con la spec entera, y por eso va al final y no se suaviza. El tono no se paga con latencia.

- [ ] **R25. 💸 El caché de prompt: medir el descuento.**
      *Cubre:* RNF-4.
      *Hecho cuando:* hay dos corridas comparables —con y sin `cache_control`— y **el ahorro real está escrito**. Si no rinde, queda escrito que no rinde, y la partición de R22 se queda igual.
      *Notas:* hoy **no hay `cache_control` en ninguna parte de `src/`** y el caché tiene un mínimo de tokens para activarse, así que el 90 % es una hipótesis razonable y no un dato. Va última porque es la única tarea cuyo resultado no cambia ninguna decisión: cambia el número del costo de R24.

---

## Lo que queda abierto al cerrar la spec

- **El cliente enojado** (D14): afuera del corpus, anotado como hueco. Entra cuando el piloto produzca uno de verdad.
- ***Se arrepiente después de cancelar*** (D13): afuera del corpus por no tener recorrido medido, así que **el camino más destructivo no está medido**.
- **Cuántas conversaciones por situación** se le ponen delante al barbero en T54. Se acuerda con él.
- **Si `sinRepetir` se borra** (R15 lo deja medido, no decidido).
- **Si la redacción baja el techo de `max_tokens`** —hoy son 16.000 para algo que devuelve dos frases—.
- **La destilación de ejemplos del piloto**: fuera de alcance en la spec, anotada como dirección.
