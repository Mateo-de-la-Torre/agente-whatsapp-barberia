# Spec 007 — Tono: que el agente suene a una persona

Estado: borrador con siete requisitos y **catorce decisiones** cerradas el **2026-12-08** · Plan técnico: `plan.md` · Sin tareas abiertas · Constitución: `sdd-agent/docs/constitution.md` · Specs base: `001-turnos-mvp` y `002-turnos`

**De dónde sale esta spec, y no es de una idea nueva.** Sale de la **última duda abierta de la 002**, que el builder planteó el **2026-11-24** con dos recorridos de WhatsApp en la mano y precisó el **2026-11-25**:

> *"estamos limitando mucho al agente poniendo tantos mensajes predeterminados (...) lo ideal sería que sepa resolver en las situaciones, no siempre un mensaje ya prearmado"*
>
> *"Al agente hay que darle todas las herramientas y contexto para que no alucine y esté entrenado para resolver las situaciones que se le planteen, pero no encasillarlo en responder siempre un mismo mensaje prearmado para cada situación"*
>
> Y el síntoma que lo trajo: *"me cansé de ver los mismos mensajes"*.

Esa duda quedó escrita en la 002 con la instrucción de cómo contestarla —*"se contesta con una tarea en la mano y se mide contra los textos del Anexo 3"*— y con la tensión que tiene adentro ya señalada. Esta spec es esa respuesta.

**Por qué es una spec propia y no una tarea de la 002 (D1, 2026-12-08).** Porque el loop de redacción **no resuelve** los requisitos de la 002: el recuento está en la sección 7, y es uno y medio de siete. La 002 es sobre *qué hace* el sistema —qué función elige, en qué orden valida, cuántos turnos permite—; esta es sobre *qué dice*. La línea la escribió la propia 002: *"el molde gana donde lo que está en juego es **qué se hace** y pierde donde lo que está en juego es **qué se dice**"*. Juntarlas dejaba una spec de catorce requisitos donde la mitad se mide con tests de dominio y la otra con un juez.

**Y por qué va primero (D2).** Porque las tareas que le quedan a la 002 están pagando el impuesto de los moldes, y hay dos pruebas escritas en ella: **D6** descartó partir `YA_TIENE_TURNO` porque *"son dos textos nuevos para decir algo que el código ya sabe calcular y tira"*, y **RF-7** tiene anotado que *"los textos de `compose.ts` hablan de 'el turno' en singular: `TURNO_ACTIVO`, `YA_CONFIRMADO`, `CANCELADO`, `AVISO_DE_CANCELACION`"*. Hacer la 002 primero es escribir esos textos y después tirarlos.

## 1. Contexto y objetivo

Hoy el ciclo llama al modelo **una sola vez** por tanda de mensajes y corta ahí: el modelo elige la función, el ejecutor la corre, y el texto que lee el cliente lo escribe `compose.ts`. Así que **cuando hay datos de por medio, el modelo nunca redacta**: habla el molde. `aTexto` resuelve hoy **dieciocho códigos de resultado** y `compose.ts` tiene **1080 líneas** (la 002 contó *catorce textos fijos* sobre 1045 líneas el 2026-11-25).

Eso no es un problema estético, y el Anexo 3 de la 002 lo mide: a las `18:23:52` el cliente tocó *Corte + barba* (**$19.000**) viniendo de dos servicios de $17.000, en el medio de una conversación que era sobre el precio, y el molde contestó *"Dale, Corte + barba. ¿Qué día y a qué hora te viene bien?"* —**sin el precio**, que era el único dato que importaba—. Dos ciclos después el modelo tapó el hueco **disculpándose por un error que no había cometido**. El molde no solo suena a máquina: **pierde el dato, y el modelo improvisa para cubrirlo.**

Y el prompt empuja para el mismo lado. Está escrito en forma defensiva y operativa —*"no hagas esto"*, *"no repitas aquello"*—, que es lo que garantiza precisión y lo que lo vuelve seco.

**Objetivo medible.** Que el cliente sienta que le escribe alguien del local, **sin perder un gramo de fidelidad al dato**: cada precio, horario y política que el agente afirme sigue saliendo de Postgres, y eso se verifica antes de que el mensaje salga —no después, en un juez—. El tono se mide contra la línea base de los moldes de hoy, y la fidelidad es falla automática.

**Lo que esta spec afirma, y conviene decirlo de frente porque es donde roza la constitución.** El principio 3 dice *"Nunca inventar; disponibilidad, precios y políticas salen de Postgres"*. **No se relaja.** Lo que se mueve es **quién escribe la oración**, no de dónde sale el dato: el dato sigue viniendo del ejecutor que leyó la base, y el modelo lo teje en una frase. Con el guardia de RF-3.2 el principio queda **más** verificable que hoy, no menos: hoy nada compara el texto que sale con los datos que lo respaldan, porque el texto *es* el molde.

## 2. Usuarios

- **Cliente, cualquiera.** Es la primera spec cuyo beneficiario no es un caso de uso sino todos: el que saca su primer turno y el que lo mueve por décima vez. El que más gana es **el que vuelve**, porque es el que ya leyó el molde.
- **Barbero:** dos cambios. Deja de poder aprobar dieciocho textos de una lista y pasa a aprobar **cómo habla el agente, leyendo conversaciones en distintas situaciones** (es T54 y vive en la 002, sección 10.2). Y es el que puso el reclamo.

## 3. Historias de usuario

- HU-1 Como cliente, quiero que me contesten como una persona del local y no como un sistema, para no sentir que estoy llenando un formulario por WhatsApp.
- HU-2 Como cliente, quiero que cuando digo para qué es el turno —*"es para el casamiento de mi hermano"*, *"me corté cualquiera en otro lado"*— el agente lo registre en una línea antes de ir al trámite.
- HU-3 Como cliente, quiero que si toco un servicio en medio de una charla sobre el precio, la respuesta traiga el precio.
- HU-4 Como cliente, quiero que la respuesta a mi último mensaje sea sobre mi último mensaje, y no sobre el anterior.
- HU-5 Como barbero, quiero que el agente no le invente nunca un precio ni un horario a un cliente, aunque suene más simpático.
- HU-6 Como builder, quiero poder decir si el tono mejoró con un número y no con una impresión.

## 4. Requisitos funcionales

Notación EARS en español: *ubicuo* ("El sistema deberá…"), *evento* ("Cuando…"), *estado* ("Mientras…"), *no deseado* ("Si…, entonces…").

### RF-1 El agente tiene una persona, y vive en el prompt

- RF-1.1 El system prompt deberá abrir dándole al modelo el rol de **quien atiende el mostrador o el teléfono del local**, y no el de un asistente de WhatsApp. El nombre de la barbería sale de la base, como hoy.
- RF-1.2 El prompt deberá enseñar el tono con **ejemplos de cómo suena lo que se quiere** y no con una lista de prohibiciones. Los tres del builder (2026-12-08) quedan escritos acá para que no se pierdan:
  - Cliente: *"hola tenes lugar hoy?"* → *"¡Buenas! ¿Cómo va? ¿Estabas buscando un corte de pelo o algun otro servicio?"*
  - Cliente: *"uy me re colgué, no llego hoy"* → *"No pasa nada, tranqui. Ahí me fijo tu turno para cancelarlo o moverlo si querés."*
  - Cliente: *"genial gracias"* → *"¡De nada! Nos vemos el sábado, cualquier cosa chiflame."*
- RF-1.3 El sistema deberá permitirle al agente **reaccionar brevemente a lo que el cliente trajo** antes de ir al trámite, sin romper lo que ya está fijado: frases cortas (001, RNF-4) y una sola pregunta por mensaje.
- RF-1.4 El agente deberá poder usar emojis cotidianos de forma moderada, **solo acompañando el saludo o un cierre**. En un mensaje que informe un cargo no va ninguno. *Al 2026-12-08, con el término del monto anulado (D9), este límite **perdió su apoyo estructural** y vuelve a ser una regla de prompt*: ya no lo garantiza la línea, así que por RF-1.6 no cuenta hasta medirlo. **D11 lo deja ahí a propósito**, fuera del guardia: el emoji es tono y no fidelidad, y lo mide el juez como parte de naturalidad.
- RF-1.5 Las preguntas del agente no deberán ser fórmulas fijas: *"¿Qué te querés hacer?"* o *"¿Venís por corte, barba o los dos?"* en vez de *"¿Para qué servicio es el turno?"*.
- RF-1.6 Si un renglón nuevo del prompt es lo único que sostiene un comportamiento, entonces **no cuenta como hecho hasta medirlo** (RNF-4, heredado de la 002).

*Por qué este requisito es el más frágil de la spec, dicho acá y no al final.* La 002 tiene escrito que esta familia de problemas lleva **cuatro redacciones del prompt que se filtraron o no prendieron**, y que la que funcionó (T52l) fue la que le **sacó** la decisión al modelo. Todo RF-1 es trabajo de prompt. La única cosa que lo vuelve legítimo es RF-6: el juez. Sin él, RF-1 es la quinta redacción.

### RF-2 La línea entre el molde y el modelo es una pregunta, no una lista

- RF-2.1 El sistema deberá redactar con **texto determinista** todo mensaje que lleve **un botón, una lista interactiva o una tarjeta de contacto**, y todo mensaje que **afirme una escritura que ya ocurrió**. Todo el resto lo redacta el modelo.

  *Anulado el 2026-12-08 (builder, D9): el término "lleva un monto" se cae.* Los mensajes que comprometen plata siguen siendo deterministas, pero **por lo que son** —una autorización con botones, o el comprobante de una escritura— y no por mencionar una cifra. Con eso la línea queda sin ningún juicio semántico que haya que reinterpretar en cada código nuevo.
- RF-2.2 Esa línea **se deberá calcular y verificar con un test**: ningún código de resultado que lleve forma interactiva o que afirme una escritura puede caer del lado del modelo. No alcanza con una lista de códigos escrita a mano en un archivo, porque es exactamente la clase de lista que envejece sin que nadie se entere.
- RF-2.3 Los textos de `compose.ts` **no se borran**: pasan a ser el **piso**. Dejan de ser lo que el cliente lee por omisión y se vuelven lo que lee cuando la segunda vuelta no está disponible (RF-3.3). Eso contesta la pregunta de la 002 —*"cuáles de los catorce moldes sobreviven como piso y cuáles se van"*—: **sobreviven todos**, y lo que cambia es cuándo salen.
- RF-2.4 Si el modelo ya falló en la primera vuelta —argumentos inválidos—, entonces la respuesta deberá ser determinista, aunque no lleve botones ni afirme ninguna escritura: es el único caso donde pedirle al modelo que redacte es pedirle que arregle su propio error.
- RF-2.5 Mientras la barbería no tenga los datos cargados (`NEGOCIO_SIN_CONFIGURAR`), la respuesta deberá ser determinista y derivar: no hay hechos que redactar.

*Lo que cae de cada lado con la línea de RF-2.1, para que la spec se pueda leer sin el código al lado.* Deterministas: el resumen del turno antes de tomarlo (precio, política y los botones Confirmar/Cambiar — la 002, RF-2.3, lo protege explícitamente), el aviso de cancelación con su penalidad (002, RF-2.2, *"no negociable"*), el comprobante del turno confirmado, el catálogo con su lista interactiva, y la derivación con la tarjeta del barbero. Del modelo: los horarios que hay y los que no (`DIA_SIN_ATENCION`, `AGENDA_LLENA`, `FECHA_FUERA_DE_VENTANA`, `SLOT_OCUPADO`, `SLOT_NO_VALIDO`), lo que el cliente ya tiene (`TURNO_ACTIVO`, `SIN_TURNO`, `TURNO_YA_PASO`, `YA_CONFIRMADO`), el nombre, y el atajo del servicio tocado —que es el del Anexo 3—.

*El caso que obliga a que la regla sea una pregunta y no una lista.* `CANCELADO` **afirma una escritura** —el turno dejó de existir en Postgres—, así que cae del lado determinista cualquiera sea la penalidad. Lo que una lista de códigos no puede expresar es el **motivo**: el día que un ejecutor nuevo afirme una escritura, la pregunta de RF-2.1 lo clasifica solo, y la lista lo dejaría del lado del modelo hasta que alguien se acuerde de agregarlo.

### RF-3 El modelo redacta desde los hechos, y lo que afirma se verifica antes de salir

- RF-3.1 Cuando un ejecutor termine y el mensaje caiga del lado del modelo, el sistema deberá volver a llamar al modelo con el resultado de la herramienta y **dejar que redacte el mensaje**, en vez de componerlo con un molde.
- RF-3.2 **Antes de mandarlo, el sistema deberá verificar que todo dato que la redacción afirme esté en los hechos que se le pasaron.** Si afirma una hora, un precio o una fecha que no está, entonces ese mensaje no sale: sale el molde. Esta es la pieza que sostiene el principio 3 de la constitución, y es código, no prompt.
- RF-3.3 Si la segunda vuelta falla, tarda de más o el modelo se niega, entonces el sistema deberá mandar el molde. **Nunca silencio** (001, RNF-2).
- RF-3.4 La redacción no deberá preguntarle al cliente nada que los hechos que recibió ya contesten (es RF-5.3 de la 002, que acá se vuelve cumplible: el modelo tiene los horarios en la mano cuando escribe).
- RF-3.5 El sistema deberá seguir registrando el **código del resultado** tal cual en `EventoAgente` (001, RNF-6), que es lo que permite diagnosticar: la redacción cambia lo que lee el cliente, no la contabilidad.

*Lo que ya está hecho y no hay que construir.* La mitad de esto existe desde **T52n**: `ResultadoDeEjecucion.datos` ya viaja al historial y de ahí al `tool_result`, con una lista blanca de campos en `datos-de-la-salida.ts`. Lo que falta es la segunda llamada y el guardia de RF-3.2.

### RF-4 Los datos tienen que alcanzar para escribir el mensaje

- RF-4.1 La regla de gobierno de los datos del `tool_result` deberá pasar de *"respaldan lo que el texto afirma, y no agregan nada que el texto no diga"* a **"alcanzan para escribir el texto"**.
- RF-4.2 Los hechos deberán llegarle al modelo **ya resueltos en lenguaje humano**: el día en palabras (`diaEnPalabras`), la hora como la lee el cliente, el precio en pesos. El modelo no calcula fechas ni convierte zonas: eso es de `src/domain/time.ts` y no se mueve (D8 de la 001).
- RF-4.3 La **lista blanca se queda**, y con ella el test que la protege. Ni los `id`, ni el `inicio` en UTC, ni el `expiraEn`, ni ningún teléfono pasan a viajar porque ahora el modelo redacte.
- RF-4.4 Cuando el cliente toque un servicio en el atajo de la lista, los hechos deberán incluir su **precio y su duración**, que es el dato que el molde del Anexo 3 perdió.
- RF-4.5 Si un ejecutor no puede entregar los hechos que su mensaje necesita, entonces ese mensaje queda del lado determinista hasta que los entregue. No se redacta sobre datos incompletos.

*Por qué este requisito es el más delicado de la spec.* `datos-de-la-salida.ts` tiene su motivo escrito en el encabezado: *"con una lista blanca, el día que un ejecutor gane un campo nuevo ese campo **no viaja** hasta que alguien lo agregue a propósito. Con un volcado genérico, viajaría solo, **y el primero que se cuele puede ser un teléfono**."* RF-4.1 **invierte la regla de ese archivo**: el mismo lugar que existe para que no viaje un dato personal pasa a ser la fuente del mensaje. La lista blanca es lo que hace que las dos cosas convivan, y por eso RF-4.3 la deja intacta: la presión de RF-4.1 es para **agregar** campos a propósito, uno por uno, no para abrir la puerta.

### RF-5 El historial deberá decir en qué orden pasaron las cosas

*Migrado de la 002, donde era RF-4.3 (D3, 2026-12-08).*

- RF-5.1 El historial que lee el modelo deberá reflejar **en qué orden pasaron las cosas**: una respuesta nuestra no puede figurar después de un mensaje del cliente que esa respuesta no contestó.
- RF-5.2 Antes de arreglarlo, el sistema deberá **reproducir el caso con el historial a la vista**. Es la condición que puso la 002 y no se relaja.

*Por qué se muda acá, y es la razón por la que esta spec lo necesita más que la 002.* La causa está verificada en el código: el mensaje del cliente se anota **cuando llega** y nuestra respuesta **cuando el ciclo termina**, así que un mensaje que entra mientras un ciclo corre queda anotado **antes** de la respuesta al mensaje anterior. El historial termina diciendo *cliente: "a las 5"*, *cliente: "mejor a las 6"*, *herramienta: (sobre las 17:00)*, y para el modelo el pedido nuevo del cliente ya figura atendido.

Todo el valor de esta spec es que **el modelo redacte mirando lo que el cliente acaba de decir**. Si el historial dice que al cliente ya le contestaron, la segunda vuelta redacta cálido y sobre el tema equivocado — y lo hace con más confianza que un molde, porque suena a persona. **RF-5 no es un requisito más: es la precondición de RF-3.**

- RF-5.3 El prefijo de la repetición (*"Te decía:"*, T52m) deberá quedar **solo del lado determinista**. Del lado del modelo no tiene sentido: dos redacciones de los mismos hechos no salen idénticas, así que no hay repetición literal que tapar. Con esto **RF-4.1 y RF-4.2 de la 002 quedan obsoletos para los mensajes conversacionales**, y la 002 tiene que decirlo.

### RF-6 El tono se mide, no se promete

- RF-6.1 El sistema deberá tener un evaluador automático que puntúe las respuestas generadas con tres criterios: **fidelidad** (¿los precios, horarios y políticas coinciden exactamente con los hechos?), **naturalidad** (¿suena a alguien del local y no a un formulario?) y **concisión** (¿una o dos frases cortas, sin relleno?).
- RF-6.2 La **fidelidad es falla automática**: un dato que no esté en los hechos reprueba el caso, por bien escrito que esté. No es un puntaje de uno a cinco, es un sí o un no.
- RF-6.3 El evaluador deberá medir la **redacción final**, lo que obliga a alimentarlo con el resultado de la herramienta y el mensaje compuesto.
- RF-6.4 El corpus de evaluación deberá salir de **lo medido y no de lo imaginado**: los textos del Anexo 3 de la 002 y los recorridos cronometrados del 2026-11-19, 11-21 y 11-24.
- RF-6.5 **Los moldes de hoy deberán pasar por el mismo evaluador, primero**, para que exista una línea base. Sin ella, *"mejoró el tono"* no tiene denominador.
- RF-6.6 Si el evaluador y el builder no coinciden en un caso, entonces manda el builder y el caso se agrega al corpus con lo que él decidió.

*Lo que hay que saber antes de planificarlo, y es más trabajo del que parece.* El harness de evaluación que ya existe (`src/eval/`, T50 y T51) **se detiene en la decisión**: compara qué función pidió el modelo y con qué argumentos, nunca ejecuta un ejecutor ni compone un texto, y sus casos no tienen ni `tool_result` ni mensaje final. Así que RF-6 **no es un paso más en el harness de hoy: es un harness nuevo**, y los casos de hoy no sirven como su corpus porque miden otra cosa.

### RF-7 Nada de esto puede hacer que el cliente espere

- RF-7.1 El ciclo completo con sus dos vueltas deberá seguir contestándole al cliente en **menos de 10 segundos** (001, RNF-1).
- RF-7.2 La segunda vuelta deberá tener **presupuesto de tiempo propio y más corto** que la primera, y **no deberá reintentar**: si no llega, sale el molde (RF-3.3). Hoy la única llamada tiene 8 segundos de techo y un reintento, así que dos llamadas con ese presupuesto no entran en los 10.
- RF-7.3 Si la segunda vuelta se vuelve el cuello de botella de un recorrido real, entonces se saca y se vuelve al molde: el tono no se paga con latencia.

## 5. Requisitos no funcionales

- RNF-1 Todo lo de la 001 y la 002 sigue en pie. En particular: **RNF-1** (10 s), **RNF-2** (ningún mensaje sin respuesta), **RNF-4** (español rioplatense, cordial y directo, frases cortas) y **RNF-5** (los botones y listas son atajo, nunca única vía ni primer mensaje) de la 001. Esta spec es la primera cuyo objeto *es* RNF-4.
- RNF-2 **La constitución no se relaja.** El principio 3 —disponibilidad, precios y políticas salen de Postgres— se cumple por RF-3.2, que es código. El principio 2 —Claude devuelve función + argumentos, el backend valida y ejecuta— **no se toca**: la segunda vuelta redacta un texto, no ejecuta nada. Claude sigue sin escribir en la base ni en Calendar.
- RNF-3 **Ningún arreglo de esta spec cuenta sin medirlo** (es RNF-3 de la 002). Acá pesa más que en cualquier otra spec, porque acá casi todo es prompt.
- RNF-4 El descuento del caché de prompt **se mide antes de contar con él**. Hoy no hay `cache_control` en ninguna parte de `src/`, el modelo por omisión es `claude-haiku-5-5`, y el caché tiene un mínimo de tokens para activarse: el 90 % es una hipótesis razonable, no un dato.
- RNF-5 **Cada corrida que gasta tokens se avisa antes.** Esta spec gasta más que ninguna: una llamada más por ciclo en producción, y el juez corre contra un modelo más grande.
- RNF-6 El costo por conversación deberá quedar medido y escrito antes de dar la spec por terminada, con la línea base de hoy al lado.

## 6. Casos límite

- **La segunda vuelta se niega a contestar.** Sale el molde (RF-3.3). El rechazo ya tiene su camino en el cliente de Claude y no se cambia.
- **La redacción sale correcta pero larguísima.** Hay un techo de caracteres; pasado el techo, sale el molde. Un párrafo de cinco frases incumple RNF-4 de la 001 aunque cada frase sea cierta.
- **El guardia de RF-3.2 da un falso positivo.** *"40 min"*, *"a las 10 te espero"*, *"el 9 de diciembre"*: una cifra en el texto no siempre es una afirmación sobre la agenda. El costo de un falso positivo es un molde, que es el comportamiento de hoy. **Medido el 2026-12-09 (R17): 1 de 15 (6,7 %)** sobre los mensajes que el guardia mira, y **0 de 3** sobre el corpus; el umbral era 10 %, así que el guardia se queda mirando las cinco formas. De las tres cifras de arriba, el *"40 min"* se respalda cuando los hechos lo traen, el *"el 9 de diciembre"* **no se mira** —ningún texto escribe una fecha así— y el *"a las 10 te espero"* es el único que sigue siendo un falso positivo de verdad. Un caso más y el umbral se pasa (2 de 15 son 13,3 %), así que esto se vuelve a mirar cuando entren los mensajes de la 002. **Y apareció uno del lado del modelo el 2026-12-09 (R23), que R17 no podía ver porque ese lado no existía:** el **número del día** —*"el martes 24"*, *"el sábado 21"*—, bien sacado del reloj del prompt y sin respaldo en los hechos, que traen solo *"el martes"*. Cerrado por **D16**: el número pasa a ser un hecho, así que deja de ser un falso positivo sin que el guardia perdone nada.
- **El cliente escribe algo que no mapea a ninguna función.** No cambia nada: no se toca la agenda y se marca `derivar_a_humano = true` (constitución, principio 3).
- **La ventana de 24 h de Meta.** Los dos mensajes de un ciclo son respuestas al cliente dentro de la misma ventana: esta spec no agrega ningún mensaje iniciado por el sistema. Los recordatorios y sus plantillas son la 006.
- **El cliente escribe en otro idioma.** Fuera de alcance, como en la 001.
- **Dos mensajes seguidos del cliente.** Lo cubre RF-5, y es el caso que hoy se tapa con *"Te decía:"*.

## 7. Fuera de alcance

- **Los requisitos de la 002.** Esta spec **no** resuelve RF-1 (el aviso de que no va a poder ir), RF-2 (la confirmación de más), RF-5 (la hora que no existe), RF-6 (el catálogo del saludo) ni RF-7 (más de un turno). El recuento, hecho requisito por requisito el 2026-12-08:

  | RF de la 002 | ¿Lo resuelve esta spec? | Por qué |
  | :-- | :-- | :-- |
  | RF-1 avisar que no va → cancelar o mover | **No** | Falló *qué función eligió* el modelo, que es la primera vuelta. Y RF-1.2 pide botones: determinista por RF-2.1. |
  | RF-2 una decisión, una confirmación | **No** | La confirmación de más es una rama del ejecutor. |
  | RF-3 la hora pedida libre se ofrece sola | **Parcial** | La redacción hace que salga *"sí, tengo mañana a las 16:00"* en vez de la grilla, pero el ejecutor igual tiene que marcar que la hora pedida está libre. |
  | RF-4 dos mensajes, una respuesta | **Se disuelve, menos 4.3** | RF-4.1 y 4.2 quedan obsoletos del lado conversacional (RF-5.3). RF-4.3 **se muda acá**. |
  | RF-5 la hora que no existe | **No** | Es el orden de validación de `preparar_turno`. |
  | RF-6 el catálogo con el saludo | **No** | Es la condición del catálogo, y la lista es determinista. |
  | RF-7 más de un turno | **No** | Toca schema, dominio y el camino de cancelar. Es más grande que toda esta spec. |

- **Cambiar de modelo.** `claude-haiku-5-5` se queda (D8). Medir con otro es lo que ya existe para eso: la variable de entorno del modelo.
- **Fine-tuning.** No hace falta y no entra: lo que esta spec usa son ejemplos en el prompt, hechos medidos y un juez.
- **La destilación de ejemplos del piloto.** Mirar los `EventoAgente` de las conversaciones que salieron redondas y convertirlas en ejemplos nuevos es el camino natural y queda **anotado como dirección**, pero exige el piloto corriendo con clientes de verdad: no es condición para cerrar esta spec.
- **Reescribir los moldes.** No se tocan los textos de `compose.ts` para que suenen mejor: o los redacta el modelo, o quedan como están. Mejorar un molde es la trampa de la que esta spec sale.
- Recordatorios (006), Calendar (003), el documento de servicios (004), Chatwoot (005).

## 8. Criterios de finalización

- **Los moldes de hoy tienen puntaje del juez** (la línea base de RF-6.5), y la redacción nueva lo supera en naturalidad y concisión **sin perder un solo caso de fidelidad**. **Contra qué se supera cambió el 2026-12-10** (D15): contra los moldes de **la misma corrida** y no contra el archivo de R6, porque R23 midió que el juez se mueve casi un punto sobre textos idénticos entre un día y otro. El archivo queda como registro.
- **Fidelidad: cero casos** en los que la redacción afirme un dato que no esté en los hechos. Es falla automática y no se promedia.
- El caso del **Anexo 3** de la 002 —el atajo a *Corte + barba* de $19.000 en medio de una conversación sobre el precio— se contesta **con el precio**.
- **Ningún mensaje con botón, lista, tarjeta o afirmación de una escritura sale del modelo**, y hay un test que lo fija y que falla si alguien mueve un código de lado.
- Con la segunda vuelta caída, apagada o vencida, el cliente **recibe el molde** y nunca silencio.
- Un recorrido completo sigue contestando **en menos de 10 segundos** por mensaje, medido sobre el recorrido del anexo de la 002.
- El **costo por conversación** está medido y escrito, con la línea base de hoy al lado.
- El caso de RF-5 está **reproducido con el historial a la vista** antes de arreglarse.
- **El barbero lee conversaciones del agente en distintas situaciones y da el visto bueno.** Ese criterio **no es de esta spec: queda en la 002**, que es donde vive como T54, y el builder lo reescribió el 2026-12-08 para que diga exactamente eso —antes decía *"lee los textos del agente"*—. El cambio es consecuencia directa de esta spec: con la redacción puesta ya no hay una lista de dieciocho textos que se pueda leer de corrido, así que lo que el barbero aprueba pasa a ser **cómo habla el agente** y no qué dice en cada caso. Acá queda citado; se cumple allá, una sola vez y después de esta spec (002, sección 10.2).

## 9. Decisiones tomadas y dudas abiertas

**Tomadas** (todas del builder, 2026-12-08, salvo donde se diga)

- **D1 Spec propia y no una tarea de la 002.** El loop de redacción resuelve uno y medio de los siete requisitos de la 002; el recuento está en la sección 7. La 002 es *qué se hace*, esta es *qué se dice*, y la línea la escribió la 002.
- **D2 Esta spec va antes que lo que queda de la 002.** D6 de la 002 descartó una opción por *"dos textos nuevos"* y RF-7 de la 002 necesita versiones en plural de cuatro moldes: las dos cosas se abaratan o desaparecen si la redacción ya está. El orden global queda **007 → 002 (RF-5 → RF-7 → RF-2)**.
- **D3 RF-4.3 de la 002 se muda acá como RF-5**, porque es precondición de la redacción y no un requisito más de la conversación.
- **D4 La línea entre molde y modelo es una pregunta —¿lleva botón, lista o tarjeta, o afirma una escritura?— y no una lista de códigos**, y se verifica con un test. Es el patrón que C24 dejó en la casa: se verifica, no se promete. *Corregida por D9.*
- **D5 Los moldes no se borran: quedan como piso.** Es lo que vuelve seguro todo el resto, y contesta la pregunta de la 002 sobre cuáles sobreviven.
- **D6 El juez va primero, no último.** RNF-3 de la 002 lo obliga: cuatro redacciones del prompt no prendieron, y sin medición esta sería la quinta.
- **D7 Se mide contra la línea base de los moldes de hoy**, puntuados por el mismo juez.
- **D8 `claude-haiku-5-5` se queda.** El tono se arregla con el prompt y los hechos, no cambiando de modelo. Si al final no alcanza, eso es un dato y se escribe.
- **D9 El término *"lleva un monto"* de la línea queda anulado.** La línea pasa a ser **puramente estructural**: forma interactiva, afirmación de una escritura, y los dos fallos de la primera vuelta (RF-2.4 y RF-2.5). Los cinco mensajes que comprometen plata siguen deterministas sin ese término —el resumen y el aviso de cancelación **por sus botones**, el comprobante y `CANCELADO` **por la escritura**, el catálogo **por su lista**—, así que lo que se pierde no es protección: es un juicio semántico que había que reinterpretar en cada código nuevo. Y de paso el caso del Anexo 3, que necesita decir *$19.000*, cae del lado del modelo sin discusión. Lo que **sí** queda descubierto es el monto de la penalidad en un mensaje **sin** botones, que es la primera duda abierta de acá abajo.

- **D10 El guardia verifica el monto de la penalidad.** `penalidad` gana su forma renderizada —`montoEnPesos` y `porcentajeTexto`—, mismo patrón que el precio, y entra en la misma tarea que el resto de los hechos. Son dos campos de la lista blanca y cierran el agujero que destapó D9 **antes** de que la 002 llegue a su RF-1.2, en vez de que aparezca como deuda en medio de otra tarea.
- **D11 El límite de emojis queda en el prompt, y lo mide el juez** como parte de naturalidad. **No entra al guardia:** el emoji es cuestión de tono y no de fidelidad, y cargar el guardia de RF-3.2 con una regla de estilo lo haría rechazar mensajes correctos. Lo que se gana en garantía dura no compensa: un emoji de más no le cuesta plata a nadie, y un molde de más por un emoji sí cuesta el tono que esta spec vino a arreglar.
- **D12 El juez juzga con `claude-sonnet-5-5`.** Está por encima del que redacta, así que **no se juzga a sí mismo** —que es lo que invalidaría el número que RF-6 existe para producir—, y es lo bastante barato para correrlo **en cada tarea** y no una vez por spec. `claude-opus-5-5` queda disponible para los casos donde el veredicto del juez no coincida con el del builder (RF-6.6). El gasto por corrida se mide en la primera y se escribe (RNF-6).
- **D13 El corpus arranca con las cinco situaciones que tienen recorrido medido:** pregunta por el precio · avisa que no llega · pide una hora que no existe · toca un servicio en el atajo · saluda sin decir qué quiere. *"Se arrepiente después de cancelar"* **queda afuera**: sale de una decisión de la 002 —su D9— y no de algo medido, y RF-6.4 pide lo medido. Entra cuando haya un recorrido. Es la **misma lista** que el barbero lee en T54 (002, §10.2).
- **D14 El cliente enojado queda afuera del corpus**, anotado como hueco conocido. Es el caso donde la calidez puede sonar **peor** que el molde —un recargo por cancelar tarde contestado con un *"¡Dale, tranqui!"*— y justamente por eso no se puede inventar: RF-6.4 manda. Entra cuando el piloto produzca uno de verdad. El riesgo queda **escrito** en vez de tapado con un caso imaginado.

- **D15 La vara del juez es el control de la propia corrida, no el archivo guardado.** Decidida el **2026-12-10** por el builder, sobre lo que midió R23: los **mismos cuatro moldes** que en R6 sacaron naturalidad 4,0 sacaron **3,2, 3,2 y 3,4** en tres corridas del mismo día, con el mismo modelo juez —entre corridas de hoy el instrumento se mueve ±0,2, y contra R6 casi un punto—. Con esa deriva, comparar contra el archivo mide el humor del juez tanto como el prompt, y *"la naturalidad no subió"* puede ser cierto y no significar nada. Así que el código de salida pasa a comparar el lado del modelo contra **los moldes de su propia corrida**, que son los mismos textos y se puntuaron con la misma llamada. La línea base guardada **no se borra**: queda en el reporte como contexto histórico y como lo que detecta que un molde cambió, pero deja de ser la puerta. Es **R26**.

- **D16 El día con su número se vuelve un hecho; el guardia no se relaja.** Decidida el **2026-12-10** por el builder. R23 midió el primer falso positivo del lado del modelo: los hechos traen `dia: "el martes"` —la forma corta, que es la que `diaEnPalabras` produce cuando el nombre solo ya ubica— y el borrador escribió *"el martes 24"*, con el número bien sacado del reloj que el prompt le da. Correcto, sin respaldo, descartado. La salida **no** es aflojar la comparación —aceptar un nombre de día e ignorarle el número haría pasar un *"el martes 31"*, que es un dato falso— sino **darle el número al guardia como hecho**: el día viaja en sus **dos** formas renderizadas, la corta y la que lleva el número, las dos escritas por `en-palabras.ts`. Es exactamente el precedente que el archivo del guardia ya tiene escrito para la duración —*"acepta las dos formas"*— y el que la pregunta cerrada de abajo nombra para `DIA_SIN_ATENCION`: *"lo que le falta es un hecho y no una forma de menos"*. Así el número queda **verificado** y no perdonado, y el principio 3 de la constitución no se toca. Es **R27**.

- **D17 En producción redacta `claude-haiku-5-5`, y se acepta lo que eso cuesta.** Decidida el **2026-12-10** por el builder, con el número a la vista: con el **mismo prompt**, haiku perdió **dos** de cuatro casos de fidelidad y `claude-opus-5-5` **ninguno** (R23). O sea que hoy, de los mensajes que la línea manda al modelo, **cerca de la mitad de los borradores se descartan** y el cliente lee el molde. **No es una falla**: es RF-3.3 funcionando, el cliente nunca ve el invento y el peor caso es el tono de ayer. Lo que se acepta es pagar dos llamadas para que una se tire. **No hace falta tarea**: `ANTHROPIC_MODEL` ya es haiku por omisión y no se toca ni una línea. Se vuelve a mirar en **R24**, que es la que pone el costo por conversación al lado del beneficio, y si ahí no cierra, la salida ya está escrita en RF-7.3: la segunda vuelta se saca.

**Abiertas**

- ~~**¿El guardia tiene que verificar el monto de la penalidad?**~~ **Cerrada el 2026-12-08 por D10: sí.** Hoy `penalidad` viaja como `{ hayPenalidad, porcentaje, monto }` —números crudos— y el guardia compara cadenas, así que un *"son $8.500"* no se podía verificar. Donde iba a morder es en la **002, RF-1.2**: el aviso de *"no voy a poder ir"* informa la penalidad y sale **sin botones** cuando es el primer mensaje de la conversación.
- ~~**¿El límite de emojis lleva un chequeo determinista?**~~ **Cerrada el 2026-12-08 por D11: queda en el prompt.** Ver RF-1.4.
- ~~**¿Cómo distingue el guardia de RF-3.2 un precio de un *"40 min"*?**~~ **Cerrada el 2026-12-09 por R16 y R17: no distingue por forma, distingue por respaldo.** Un *"40 min"* está bien si los hechos traen `duracionTexto: "40 min"` y está mal si traen `"70 min"`; lo único que se pregunta es si el sistema puede mostrar de dónde salió el número, y la clave lleva el tipo adelante para que un *"$40"* no quede respaldado por un *"40 min"*. **La tasa de falsos positivos quedó medida** sobre los moldes de los mensajes que el guardia mira —los del lado del modelo, que son los únicos que pasan por él—: **1 de 15 (6,7 %)** sobre los veintiocho mensajes de los dieciocho códigos y **0 de 3** sobre el corpus de las cinco situaciones, contra un umbral de **10 %** fijado por su costo (un falso positivo cuesta un molde, el mismo costo que el camino de fallo de RF-3.3). Así que **el guardia se queda como está y no hay que dejar de mirar ninguna forma**. El candidato que la tarea nombraba —la duración— genera **cero**: un número en prosa no viene con un *"min"* pegado. El único rechazo del lado del modelo es `DIA_SIN_ATENCION`, y lo que le falta es **un hecho y no una forma de menos**: ese texto dice el horario vigente de la barbería —*"Trabajo los martes y miércoles de 09:20 a 19:20"*— y el horario vigente no tiene campo en la lista blanca.
- **¿Cuántos ejemplos en el prompt?** Entre cinco y ocho es la intuición del builder. Cada uno se paga en cada llamada —cacheado o no— y hay un punto donde el modelo imita el ejemplo en vez de usarlo. Se mide.
- **¿Cuánto cuesta una corrida del juez?** El modelo quedó decidido (D12: `claude-sonnet-5-5`); lo que sigue abierto es **el número**, y se mide en la primera corrida. Es lo que confirma o desmiente el supuesto de D12 de que se puede correr en cada tarea.
- ~~**¿`sinRepetir` y el *"Te decía:"* se borran o se quedan?**~~ **Cerrada el 2026-12-09 por R15: se quedan.** Medido componiendo las **veintiocho** salidas de los dieciocho códigos dos veces, la segunda con la primera ya leída: las veintiocho se repiten letra por letra y **trece** caen del lado determinista, así que el prefijo no es código muerto. Entre esas trece está `SIN_TURNO`, que es el caso del 2026-11-19 que creó la cura. Y `sinRepetir` **no se condiciona** a la línea: se calcula sobre el molde, que es el texto determinista —el piso al que se vuelve cuando la segunda vuelta no contesta (RF-2.3, RF-3.3)—, y condicionarlo reabriría T52m en ese camino. Lo que hace que el prefijo no pueda aparecer en un texto redactado es que vive en `texto` y en ningún otro campo: el borrador lo reemplaza entero. **Queda un camino abierto y anotado**: el texto prefijado llega al modelo por el **historial** (`claude.client.ts` lo manda como `assistant`, fiel a lo que el cliente leyó), no por los hechos. Eso es del prompt de R19.
- **¿Qué pasa con el tono cuando el cliente está enojado?** Los ejemplos del builder son todos de alguien de buen humor. Un cliente molesto con un recargo es el caso donde la calidez puede sonar peor que el molde, y hoy no hay ninguno medido. **Sigue abierta a propósito** (D14): queda afuera del corpus y anotada como hueco, en vez de contestarse con un caso inventado.
- ~~**¿Qué situaciones tiene la muestra que lee el barbero?**~~ **Cerrada el 2026-12-08 por D13: las cinco medidas.** T54 quedó en la 002 con su redacción nueva —*"conversaciones del agente en distintas situaciones"*—, y esas situaciones son las del corpus de RF-6.4. Lo que queda por decidir es **cuántas conversaciones por situación** se le ponen delante, y eso se acuerda con él.
- **¿La redacción cambia el techo de `max_tokens`?** Hoy son 16.000 para una llamada que casi siempre devuelve una función. La segunda vuelta devuelve un mensaje corto y no necesita ese techo; bajarlo es gratis y puede que convenga. Se mira en la tarea.

## Anexo — de dónde salen los hechos de esta spec

No se copian acá: viven medidos en la 002 y se citan.

- **El recorrido del 2026-11-19** (22:03–22:08, conversación `ef14a448`): las cuatro confirmaciones. Anexo de la 002.
- **El recorrido del 2026-11-21** (19:21–19:49): las dos preguntas de más y el *"Te decía:"* que contestó sobre la hora vieja. Anexo 2 de la 002.
- **El recorrido del 2026-11-24** (18:23): el atajo que perdió el precio y el modelo disculpándose por un error que no cometió. **Anexo 3 de la 002**, y es el caso que esta spec usa como prueba de fuego.
- **Lo verificado en el código el 2026-12-08**, que es la base de RF-2, RF-3, RF-6 y RF-7: `aTexto` resuelve dieciocho códigos de resultado en 1080 líneas; el ciclo llama al modelo una sola vez; `ResultadoDeEjecucion.datos` ya viaja al `tool_result` desde T52n con su lista blanca; no hay `cache_control` en `src/`; el harness de `src/eval/` se detiene en la decisión y nunca compone un texto; la llamada al modelo tiene 8 segundos de techo y un reintento, contra los 10 segundos de RNF-1 de la 001.
