# Spec 002 — Turnos: que la conversación avance

Estado: **abierta el 2026-12-18 con `plan.md` y 27 tareas (`A1`–`A27`)**, siete requisitos y las decisiones de arranque cerradas el **2026-11-21** · **La 001 se quedó sin programación el 2026-11-25** (T52s fue la última) y sus dos pruebas con gente pasaron acá: sección 10 · **El 2026-12-08 esta spec perdió RF-4.3 —migrado a la `007-tono`— y su duda abierta del texto prearmado quedó cerrada ahí mismo: la 007 fue primero y cerró sus 27 tareas el 2026-12-10** · Constitución: `sdd-agent/docs/constitution.md` · Spec base: `001-turnos-mvp`

**La numeración, resuelta el 2026-11-19.** El `002` estaba usado para los **recordatorios**, que todavía no tienen carpeta. Decisión del builder: **los recordatorios pasan a ser la 006** —001, 001b, 002, 003 (Calendar), 004 (documento de servicios) y 005 (Chatwoot) están tomadas— y el `002` queda para esta spec. Las 33 referencias a *"spec 002"* y *"la 002"* ya apuntan a la 006: `AGENTS.md`, `restricciones-whatsapp.md`, `prisma/schema.prisma`, el `plan.md`, el `spec.md` y el `tasks.md` de la 001, cuatro archivos de `src/` y cuatro de `tests/` —uno de ellos, `tests/prisma/schema.test.ts`, **asertea el texto del comentario del schema**, así que la renumeración sin él rompía la suite—. Cuando se cree la carpeta de recordatorios va como `006-recordatorios`.

**De dónde sale esta spec.** De un recorrido del builder por WhatsApp de verdad, el **2026-11-19 entre las 22:03 y las 22:08** (Córdoba; `01:03`–`01:08Z` del 20 en los eventos), conversación `ef14a448`. La 001 ya hace que el turno se saque, se consulte y se cancele: lo que este recorrido midió no es si el sistema hace lo que tiene que hacer, sino **cuánto le cuesta al cliente conseguirlo**. El recorrido completo, con horas y argumentos, está en el anexo.

**Y de un segundo recorrido, el 2026-11-21 entre las 19:21 y las 19:49**, después de desplegar T52l, T52m, T52n y T52o. Cuatro hallazgos nuevos, y **dos de ellos son la misma causa**: `preparar_turno` contesta *"ya tenés un turno"* antes de mirar si la hora pedida existe. Está en el anexo 2.

## 1. Contexto y objetivo

El agente de la 001 contesta bien y no inventa, pero conversa **de a un paso por mensaje**. En el recorrido medido, cambiar un turno de día le costó al cliente **cuatro respuestas seguidas** —`si`, `si`, `si`, `Confirmar`— porque el agente le preguntó cuatro veces, y dos de esas preguntas eran por una decisión que el cliente ya había tomado. El resultado es correcto y la sensación es que al agente le cuesta avanzar.

La 001 se fijó un objetivo de tiempo para la **primera** reserva (menos de 2 minutos, criterio de finalización). Esta spec se fija el costo de las operaciones del **cliente que ya tiene turno**, que es el caso del piloto de todos los días.

**Objetivo medible:** cambiar un turno de día u hora le cuesta al cliente **dos mensajes** —el pedido y la confirmación final— y no cuatro. Y un cliente que avisa que no va a poder ir recibe, en el **primer** mensaje, la opción de cancelar o mover, sin que se le recite el turno que ya sabe que tiene.

## 2. Usuarios

- **Cliente que ya tiene turno.** Es el caso central de esta spec y el que la 001 trató como secundario. Escribe en lenguaje natural, muchas veces para avisar algo —*"se me complicó"*, *"no voy a poder"*— y no para preguntar.
- **Barbero:** destinatario pasivo, igual que en la 001. No cambia nada para él.

## 3. Historias de usuario

- HU-1 Como cliente, quiero avisar que no voy a poder ir y que me ofrezcan cancelar o mover el turno en la misma respuesta, para no tener que explicarlo dos veces.
- HU-2 Como cliente, quiero que cuando ya dije que sí a cambiar el turno no me vuelvan a preguntar si cancelo el viejo, porque es la misma decisión.
- HU-3 Como cliente, quiero que si pido una hora puntual y esa hora está libre me la ofrezcan directamente, en vez de recibir una lista donde tengo que volver a elegirla.
- HU-4 Como cliente, quiero que el agente no me conteste dos veces lo mismo cuando escribo dos mensajes seguidos.
- HU-5 Como cliente, quiero que si pido una hora en la que la barbería no atiende me lo digan, en vez de que me pregunten por mi turno actual.
- HU-6 Como cliente que recibe el saludo, quiero ver los servicios sin tener que pedirlos.
- HU-7 Como cliente, quiero poder tener más de un turno reservado —el corte del jueves y la tintura del lunes— sin que sacar el segundo me cancele el primero.

## 4. Requisitos funcionales

Notación EARS en español: *ubicuo* ("El sistema deberá…"), *evento* ("Cuando…"), *estado* ("Mientras…"), *no deseado* ("Si…, entonces…").

### RF-1 Avisar que no se puede ir es pedir cancelar o mover

- RF-1.1 Cuando el cliente con un turno vigente exprese que no va a poder ir —*"se me complicó"*, *"no voy a llegar"*, *"no puedo"*—, el sistema deberá entenderlo como la intención de **cancelar o mover** ese turno, y no como una consulta.
- RF-1.2 La respuesta a ese mensaje deberá ofrecer las dos salidas —cancelar o cambiar de horario— en un solo mensaje, con la penalidad que corresponda informada de antemano (001, RF-5.2).
- RF-1.2.1 Esa respuesta deberá usar los **botones nativos** de WhatsApp para las dos salidas (D8). Con dos límites que vienen de la 001 y no se tocan: el texto tiene que ofrecer lo mismo que los botones, así el cliente puede contestar escribiendo (001, RNF-5), y si ese aviso es el **primer** mensaje de la conversación la respuesta sale sin botones, porque los botones nunca abren una conversación.
- RF-1.3 Si el sistema no puede distinguir entre cancelar y mover, entonces deberá preguntar **cuál de las dos**, y nunca contestar con el detalle del turno como si le hubieran preguntado qué turno tiene.

*Lo medido.* `22:03:00` y `22:03:11` → `consultar_turno → TURNO_ACTIVO` las dos veces. El cliente había dicho que no iba y que se le había complicado; el agente le recitó el turno que tenía. Dos veces.

### RF-2 Una decisión, una confirmación

- RF-2.1 Mientras el cliente ya haya aceptado explícitamente cambiar su turno por otro, el sistema **no** deberá volver a pedirle que confirme la cancelación del turno viejo: la cancelación es parte del cambio que ya autorizó.
- RF-2.2 **Excepción, y no es negociable:** si cancelar ese turno tiene penalidad (001, RF-5.2), entonces la confirmación se mantiene y el monto se informa antes, porque ahí el cliente no está confirmando una cancelación sino un cargo. Sin penalidad, la confirmación no protege nada.
- RF-2.3 El resumen del turno nuevo antes de tomarlo (001, RF-3.2) **se mantiene**: es la única pantalla donde el cliente ve día, hora, precio y política juntos, y es la que evita el turno equivocado.
- RF-2.4 El sistema deberá cerrar el círculo del cambio ofreciendo el turno nuevo en el mismo mensaje en que avisa que canceló el viejo. Esto ya funciona y no hay que romperlo.
- RF-2.5 Si la hora que el cliente pidió cuando ya tenía turno **no se podía tomar**, entonces el sistema igual deberá cerrar el círculo con la hora que el cliente **sí** eligió después, y no quedarse sin nada que ofrecer.
- RF-2.6 Si el cliente aceptó el cambio, se le canceló el turno viejo y después **no** confirmó el nuevo, entonces el sistema deberá volver a ofrecerle el horario viejo **si sigue libre**, y decirle que se fue si ya no lo está (D9). Nunca deberá darlo por recuperado sin mirar la agenda: entre la cancelación y el arrepentimiento el horario volvió al mundo y lo puede haber tomado otro.

*Lo medido el 2026-11-21, y es el hallazgo que el builder resumió como "otra vez le tuve que mandar un mensaje".* `19:45:34 cancelar_turno → CANCELADO` dejó el mensaje pelado —*"Listo, cancelé el turno: el martes a las 18:00."*— **sin ofrecer nada**, aunque el cliente había dicho *"18:40 entonces"* 36 segundos antes. Tuvo que escribir *"y tengo turno?"* **tres minutos después** (`19:48:46`) para que apareciera el turno preparado (`19:49:00`).

*La causa, y no es el system prompt.* La mudanza de T52f **nunca se anotó**, y su propio guárdia hizo bien en no anotarla: se anota *"solo si ese horario se podría tomar de verdad"* (`preparar-turno.ts:442`), y la hora que el cliente había pedido cuando saltó `YA_TIENE_TURNO` eran **las 20:00 de un viernes**, que en esta agenda no existe —lo último es 18:40—. Prometerla sería inventar disponibilidad. El agujero no es ese guárdia: es que **después** el cliente eligió las 18:40 de la lista ofrecida y eso no actualizó nada. La mudanza se escribe en un solo punto —la rama de `YA_TIENE_TURNO`— y el camino *"pidió una hora imposible, después eligió una buena"* no pasa por ahí. Ver RF-5, que es la misma raíz.

*Lo medido, de "a las 4" al turno confirmado.* Cuatro preguntas y cuatro respuestas del cliente:

| Hora | Resultado | Lo que leyó el cliente | Lo que contestó |
| :-- | :-- | :-- | :-- |
| 22:07:08 | `YA_TIENE_TURNO` | *"Ya tenés turno para Corte de pelo el sábado a las 09:20. ¿Lo querés cambiar por este?"* | `si` |
| 22:07:28 | `AVISO_DE_CANCELACION` | *"Corte de pelo, el sábado a las 09:20. Estás a tiempo de cancelarlo sin cargo. ¿Te lo cancelo?"* | `si` |
| 22:07:57 | `CANCELADO` | *"Listo, cancelé el turno: el sábado a las 09:20. ¿Te preparo el de mañana a las 16:00?"* | `si` |
| 22:08:18 | `ok` | el resumen completo con precio y política | `Confirmar` |

**El que corta la fluidez es el segundo**, y el builder lo señaló explícitamente: el cliente acababa de decir que sí a cambiar el turno, y la pregunta siguiente es si cancela el viejo. Es la misma decisión partida en dos. El tercero —`CANCELADO` ofreciendo el de mañana— el builder lo da por bueno **si se saca el segundo**; es la mudanza de T52f cerrando el círculo y cumple RF-2.4.

### RF-3 La hora pedida, si está libre, se ofrece sola

- RF-3.1 Cuando el cliente pida una hora puntual y esa hora esté libre para el servicio pedido, el sistema deberá **ofrecer esa hora** —*"sí, tengo mañana a las 16:00, ¿lo querés?"*— en vez de devolver la grilla de horarios del día.
- RF-3.2 Si la hora pedida no está libre, entonces sigue valiendo lo que ya hace la 001: la hora de al lado (T52d) o los horarios que haya (001, RF-2.3).

*Lo medido.* `22:05:52` → `buscar_disponibilidad` con `hora_preferida: "16:00"` y `fecha_preferida: "2026-11-20"` → `ok`. El agente **entendió bien** *"algo a las 4"*: eso no hay que tocarlo. Lo que falta es que, habiendo un turno exacto a esa hora, la respuesta sea esa hora y no una lista donde el cliente vuelve a elegirla.

### RF-4 Dos mensajes seguidos, una sola respuesta

- RF-4.1 Si dos ciclos consecutivos de la misma conversación llegan al mismo resultado, entonces el sistema no deberá mandarle al cliente dos veces el mismo texto.

*Estado.* Es la regla de **T52m**, ya implementada en la 001: `sinRepetir` en `compose.ts` prefija el texto repetido con *"Te decía:"*. **Confirmado en vivo** (el builder lo leyó en su teléfono, 2026-11-20): el segundo mensaje de las `22:03` empezaba con *"Te decía:"* y seguía con el turno activo. Los dos `consultar_turno` están a 11,3 s uno del otro —la ventana de la bandeja de T52h—, así que es el caso exacto que T52m cura, con el código desplegado y en producción: **RF-4.1 está cumplido**. Dos cosas que deja el dato. Lo que se repitió fue `TURNO_ACTIVO`, un texto **con datos adentro**, que es justamente el caso que una cura texto por texto no cubría. Y de este tramo lo que queda pendiente es **RF-1 nada más**: el agente contestó distinto, pero las dos veces contestó el turno que el cliente ya había dicho que no iba a usar.

- RF-4.2 Si el prefijo de T52m aparece sobre un texto que el cliente **no** necesita volver a leer —el caso de RF-1, donde la respuesta correcta no era esa—, entonces el problema no es la repetición sino la respuesta: no se tapa con el prefijo.

*Y el 2026-11-21 este requisito dejó de ser teórico.* `19:24:45` y `19:24:56`: dos `preparar_turno → SLOT_NO_VALIDO` **con los mismos argumentos** (`inicio: 2026-11-24T17:00`), a 11 s uno del otro, y el segundo salió con *"Te decía:"*. En el medio el cliente había escrito que **mejor a las 6**. El builder lo dijo exacto: *"el mensaje de Te decía es irrelevante porque pone el mismo mensaje que arriba sin ver el último mensaje que mandó el cliente"*. T52m hizo lo único que promete —que no salga el mismo texto dos veces— y eso **no alcanza**: lo que estaba mal era que el segundo ciclo volviera a contestar sobre las 17:00.

*Qué les pasa a RF-4.1 y RF-4.2 desde la 007 (2026-12-08): quedan **obsoletos del lado conversacional**.* Y no porque se cumplan mejor, sino porque **desaparece el molde que los hacía necesarios**. Si el mensaje lo redacta el modelo a partir de los hechos, dos ciclos con el mismo resultado **no producen el mismo texto**, así que no hay repetición literal que tapar con un *"Te decía:"*. RF-5.3 de la 007 deja el prefijo de T52m **solo** para los mensajes deterministas —los que llevan un monto, un botón, una lista o una tarjeta— y, si ahí tampoco aparece nunca, `sinRepetir` se va. Lo que RF-4.2 señalaba —que el problema no era la repetición sino la respuesta— sigue siendo cierto, y lo atiende RF-5 de la 007, que es este mismo RF-4.3.

- RF-4.3 **Migrado a la 007 como su RF-5 el 2026-12-08** (D3 de la 007). El historial que lee el modelo deberá reflejar **en qué orden pasaron las cosas**: una respuesta nuestra no puede figurar después de un mensaje del cliente que esa respuesta no contestó.

*La causa, verificada en el código.* El mensaje del cliente se escribe en el historial **cuando llega** (`anotarEnBandeja`, en el webhook) y nuestra respuesta **cuando el ciclo termina** (`orchestrator.ts:355`). Así que un mensaje que entra mientras un ciclo corre queda anotado **antes** de la respuesta al mensaje anterior, y el historial termina diciendo: *cliente: "a las 5"*, *cliente: "mejor a las 6"*, *herramienta: (sobre las 17:00)*. Para el modelo, lo último que pasó en la conversación es que **el sistema ya contestó**, y el pedido nuevo del cliente figura **antes** de esa respuesta: parece atendido. Eso explica que el segundo ciclo volviera sobre las 17:00 y que los datos de T52n no lo evitaran.

*Por qué se fue a la 007, y no es un reacomodo administrativo.* Acá era un requisito más de la conversación: el daño que hace hoy es que un ciclo vuelva a contestar sobre la hora vieja. En la 007 es **la precondición de todo lo demás**. Si el mensaje lo redacta el modelo mirando el historial, y el historial dice que al cliente ya le contestaron, la redacción sale cálida y **sobre el tema equivocado** —y con más autoridad que un molde, justamente porque suena a una persona—. Lo que esta spec trata como un síntoma, la 007 lo necesita arreglado antes de empezar, y con su propia condición intacta: primero se reproduce con el historial a la vista. Las citas de RF-4.3 en el Anexo 2 y el Anexo 3 **quedan como están**: lo medido no se muda de lugar, y lo que se mudó es el requisito.

*Hasta dónde llega la evidencia, dicho ahora.* El **orden de escritura** está verificado en el código y no es una hipótesis. Que sea lo que hizo decidir al modelo es **consistente con los tiempos pero no está probado**: el historial de Redis guarda diez entradas y los textos de las `19:24` ya habían rotado cuando se miró. Antes de arreglarlo hay que reproducirlo con el historial a la vista.

### RF-5 La hora que no existe se dice que no existe

- RF-5.1 Cuando el cliente pida una hora en la que la barbería **no atiende** o que no cae en la grilla, el sistema deberá decírselo —y ofrecerle lo que sí hay— **antes** de cualquier pregunta sobre el turno que ya tiene.
- RF-5.2 Si el cliente dice una hora ambigua —*"a las 8"*— y **ninguna** de las dos lecturas se puede tomar, entonces el sistema no deberá preguntar cuál de las dos: deberá decir que a esa hora no atiende.
- RF-5.3 Mientras el sistema ya tenga en la mano los horarios del día pedido, no deberá preguntarle al cliente nada que esos horarios ya contesten.

*Lo medido el 2026-11-21, y son las "dos preguntas de más" del builder.* Pidió un turno **a las 8** para el viernes 27. El agente ya tenía los horarios del día —`19:30:42 buscar_disponibilidad → ok`— y aun así preguntó *"¿A las 8 de la mañana o de la noche?"* (`19:31:12`), cuando **ninguna de las dos existe**: la mañana cierra 12:00 y lo último del viernes es 18:40. Después llamó a `preparar_turno` con las **20:00** y recibió `YA_TIENE_TURNO` (`19:31:40`), así que el cliente leyó *"Ya tenés turno para Corte de pelo el martes a las 18:00. ¿Lo querés cambiar por este?"* —una pregunta sobre cambiar su turno **por un horario que no existe**—.

*La causa, y es la misma de RF-2.5.* `preparar-turno.ts:422` pregunta **primero** si el cliente tiene un turno vigente y devuelve `YA_TIENE_TURNO` ahí mismo: la validación de la grilla vive más abajo y nunca se ejecuta. El propio archivo lo tiene anotado —*"`YA_TIENE_TURNO` corta antes de mirar la grilla, así que hasta acá llega cualquier cosa"*—. Y lo que lo vuelve un arreglo barato: **el código ya sabe la respuesta y la tira**. Adentro de esa rama se llama a `revisarInicio` (`:455`) para decidir si anotar la mudanza, se obtiene `ofrecible: false` —las 20:00 no se pueden tomar— y ese resultado se usa solo para **no** anotar nada. Nadie se lo dice al cliente.

*Decidido el 2026-11-21 (D6): **sube la validación de la grilla**.* `preparar_turno` valida primero que la hora pedida exista y recién después mira si el cliente ya tiene turno, así que `SLOT_NO_VALIDO` le gana a `YA_TIENE_TURNO` y no al revés. Se descartó partir `YA_TIENE_TURNO` en dos respuestas: son dos textos nuevos para decir algo que el código ya sabe calcular y tira. Lo primero de la tarea no es escribir: es **mirar qué tests fijan el orden de hoy** en una función de nueve ramas, y dejar anotado cuál de ellos cambia de resultado a propósito.

### RF-6 La lista de servicios sale con el saludo, siempre

- RF-6.1 Cuando arranque una sesión nueva y el cliente **no** haya nombrado un servicio, el sistema deberá mandarle el catálogo junto con el saludo, **cualquiera sea la función que el agente haya decidido** en ese primer ciclo.

*Lo medido el 2026-11-21.* No salió. El primer ciclo de la sesión fue `19:21:02 registrar_nombre → ok` y el catálogo no apareció hasta `19:29:45`, ocho minutos después, cuando el cliente lo pidió.

*La causa, en una línea.* `catalogoDelSaludo` (`bienvenida.ts:69`) exige `sesionNueva` **y** `respuestaDirecta`. T52l resolvió *"la sesión arranca y el agente contesta con texto"*, que era el caso que se había visto; *"la sesión arranca y el agente registra el nombre"* —que es una `funcion` y no una `respuesta`— se queda afuera. El filtro que importa de verdad ya está y es el otro: `nombraUnServicio` (`:74`), que evita mandar el catálogo a quien ya dijo qué quiere.

*Decidido el 2026-11-21 (D7).* `respuestaDirecta` sale de la condición y lo reemplaza *"no pidió nada sobre un turno existente"*: el catálogo va cuando la sesión arranca, el cliente **no** nombró un servicio —`nombraUnServicio`, que ya existe y se queda— y el primer ciclo no fue una consulta, una cancelación ni un cambio de su turno. Así entra `registrar_nombre`, que es el caso medido, y sigue afuera el `consultar_turno` de quien solo quiere ver lo que ya tiene. La condición vive en el código y no en el prompt: es exactamente el tipo de regla que T52l demostró que el modelo no sostiene (RNF-3).

*Por qué el primer ciclo fue `registrar_nombre`, que es lo que preguntó el builder.* El modelo llamó a la herramienta con `{"nombre": "Mateo"}` y le escribió a la fila el nombre que **ya estaba guardado desde el 2026-11-12**. Quedan dos lecturas posibles —que el cliente se haya presentado en el saludo, o que el modelo haya vuelto a registrar un nombre que el prompt ya le daba: `systemPrompt.ts:367` dice *"Se llama Mateo, y ya lo tenés guardado"*— y el texto del mensaje **no se puede recuperar**, porque la ventana del historial en Redis son 10 entradas y ese recorrido tuvo 24 ciclos. Para esta spec **da igual cuál de las dos fue**, y por eso RF-6.1 dice *"cualquiera sea la función"*: el catálogo no puede depender de lo que el modelo elija hacer en el primer ciclo. Lo que sí queda anotado aparte es que la escritura fue **redundante**: el ejecutor no compara contra lo que ya hay (`registrar-nombre.ts:82`) y la descripción de la herramienta dice *"usala cuando te dice su nombre"* sin excluir el nombre que ya está guardado. No rompe nada —escribe el mismo valor— pero se gasta un ciclo, que es justo el ciclo del saludo.

### RF-7 Un cliente puede tener más de un turno

- RF-7.1 El sistema deberá permitirle a un cliente tener **más de un turno futuro confirmado**, en horarios distintos.
- RF-7.2 Cuando el cliente pida un turno teniendo otro vigente, el sistema **no** deberá frenarlo con `YA_TIENE_TURNO`: deberá tomarlo como un turno más y decirle cuáles tiene.
- RF-7.3 Mientras el cliente tenga más de un turno, todo lo que el sistema le diga —consultar, cancelar, recordar— deberá nombrar **de cuál** está hablando, con día y hora.
- RF-7.4 Cancelar **no** deberá depender de un id elegido por el modelo: el turno del que se habla sale de la conversación y no de lo que devuelva Claude. Es el principio de la constitución —Claude nunca escribe en la base— y la razón de ser del par `preparar_turno` + `confirmar_turno` (001, plan, D3).

*De dónde sale.* Era **T52p** en la 001, decidida por el builder el 2026-11-19 probando por WhatsApp: quiso sacar una tintura teniendo un corte y el agente se mareó. Tirando del hilo apareció que el límite es deliberado y está escrito —`001-turnos-mvp/spec.md:60` (RF-3.5): *"el sistema deberá informárselo y ofrecer cambiarlo (cancelar + agendar) **en vez de crear un segundo turno**"*, y el renglón de fuera de alcance de la 001 lista *"más de un turno futuro por cliente"*—. **Migrada acá el 2026-11-21**, por decisión del builder: la 001 se cierra con su límite escrito y es esta spec la que lo levanta. Esos dos renglones de la 001 se tocan cuando esta tarea se haga, no antes.

*Por qué el orden importa.* Si un cliente puede tener dos turnos, el baile de cancelar-y-reservar de **RF-2 desaparece para este caso**: no hay nada que cancelar. Por eso RF-7 va antes que RF-2, y está en D11.

*Dónde pega, que es más de lo que parece.* `turnoFuturoActivo` (`domain/booking.ts:322`) devuelve **uno** y es la pieza que usan las dos funciones de turno; `preparar-turno.ts:422` la usa para frenar con `YA_TIENE_TURNO`, que deja de ser un freno —y que RF-5 ya va a haber reordenado—; `consultar-turno.ts:110` tendría que contarlos todos y no el más próximo; y los textos de `compose.ts` hablan de *"el turno"* en singular: `TURNO_ACTIVO`, `YA_CONFIRMADO`, `CANCELADO`, `AVISO_DE_CANCELACION`. El renglón del prompt que dice que mientras el turno viejo siga en pie no se puede preparar otro deja de ser verdad. Y la mudanza de T52f se ata al `turnoId` que bloqueaba: si ya no bloquea nada, ese camino se vuelve a pensar.

*Lo más difícil, y conviene verlo antes de empezar: **cancelar**.* `cancelar_turno` **no tiene argumentos a propósito**: el turno sale de la conversación, así que nadie puede cancelar el de otro. Con un solo turno eso alcanza; con varios hay que decidir **cuál** se cancela sin romper esa garantía, y es el único camino que borra algo que el cliente ya tiene. La respuesta fácil —un `turno_id` en los argumentos— le devuelve al modelo una decisión destructiva, que es justo lo que el par `preparar_turno` + `confirmar_turno` de la 001 evita.

*Una advertencia sobre el caso que la motivó, para que nadie la dé por cerrada de más.* El builder quería la tintura **a la misma hora** que el corte, y eso **no lo resuelve este requisito**: el barbero es uno solo y dos turnos simultáneos son imposibles. Lo que pedía era una visita con dos servicios —115 minutos—, que es pregunta para el barbero y quedó como **Q6** en `preguntas-barbero.md`. RF-7 resuelve *"quiero el corte del jueves y además la tintura del lunes"*, que es legítimo y hoy tampoco se puede.

## 5. Requisitos no funcionales

- RNF-1 Todo lo de la 001 sigue en pie: RNF-1 a RNF-7 de `001-turnos-mvp/spec.md`. Esta spec no relaja ninguno.
- RNF-2 **Ningún paso se saca sin medir qué pasa con la plata.** Las confirmaciones de la 001 existen por dos motivos distintos —no perder un turno por error, y no cobrarle sin avisar— y solo el primero es redundante cuando el cliente ya autorizó el cambio.
- RNF-3 El arreglo no puede depender de un renglón nuevo del system prompt sin medirlo: esta familia de problemas lleva cuatro redacciones del prompt que se filtraron o no prendieron, y la que funcionó (T52l) fue la que le **sacó** la decisión al modelo (ver `donde-poner-una-regla-del-modelo`).

## 6. Casos límite

- El cliente dice *"se me complicó"* **sin tener turno**: no hay nada que cancelar ni mover. Vale la respuesta de hoy (`SIN_TURNO`).
- El cliente dice que no puede ir y tiene turno **con penalidad**: RF-1.2 informa el monto y RF-2.2 mantiene la confirmación.
- El cliente dice que no puede ir y el turno **ya empezó**: no se puede cancelar (001, caso límite), y tampoco mover.
- El cliente acepta cambiar y después, antes de confirmar el nuevo, se arrepiente: el turno viejo ya está cancelado. **Decidido (D9):** si ese horario sigue libre se le vuelve a ofrecer; si lo tomó otro, se le dice. Está en RF-2.6.
- El cliente pide una hora puntual que cae **fuera de la ventana** o en un día sin atención: sigue valiendo `DIA_SIN_ATENCION` / `fuera_de_la_ventana`, que en el recorrido medido reaccionaron bien (`22:04:41`, el lunes 23).

## 7. Fuera de alcance

- Todo lo que ya está fuera de alcance en la 001 (`001-turnos-mvp/spec.md:110`), salvo lo que esta spec cite explícitamente.
- **Permitir más de un turno por cliente ya no está fuera de alcance:** entró a esta spec como **RF-7** el 2026-11-21, migrado desde T52p de la 001. El orden contra RF-2 está decidido en D11.
- El turno vencido que se queda en `confirmado`: era **T52q** de la 001 y se hizo el 2026-11-22.
- El atajo de la lista que no nombra el servicio (**T52o**).
- Recordatorios, Google Calendar, deuda y no-show: sus propias specs.
- **El tono, y quién redacta el mensaje que lee el cliente: es la `007-tono`**, abierta el 2026-12-08 desde la duda abierta de la sección 9. Esta spec no lo resuelve, y la 007 **no resuelve los requisitos de esta**: el recuento, requisito por requisito, está en la sección 7 de la 007 —RF-3 se toca de refilón, RF-4.1 y RF-4.2 quedan obsoletos del lado conversacional, RF-4.3 se mudó, y RF-1, RF-2, RF-5, RF-6 y RF-7 siguen enteros acá—.
- Reprogramación como acción con reglas propias. Esta spec **no** la agrega: sigue resolviéndose como cancelar + agendar, y lo que hace es que ese camino se sienta como una sola operación.

## 8. Criterios de finalización

- Un cambio de turno sin penalidad se completa con **dos** mensajes del cliente: el pedido y la confirmación final.
- Un cliente que avisa que no va a poder ir recibe, en el primer mensaje, la opción de cancelar o mover, con la penalidad informada si corresponde. Medido sobre **30** redacciones distintas del aviso: el mismo tamaño de conjunto con el que la 001 midió el mapeo (D10).
- Una hora puntual libre se ofrece como esa hora y no como una lista.
- Un cambio **con** penalidad sigue teniendo su confirmación y su monto informado antes.
- El recorrido del anexo, repetido entero, no vuelve a pedir cuatro confirmaciones.
- Una hora en la que la barbería no atiende se contesta con eso, y no con una pregunta sobre el turno vigente.
- El saludo de una sesión nueva llega con los servicios, cualquiera sea la función que el agente decida en ese primer ciclo.
- Un cambio de turno se completa sin que el cliente tenga que preguntar por el turno preparado.
- Un cliente con un turno confirmado saca un segundo turno para otro horario, el sistema le dice cuáles tiene, y cancelar sigue sin depender de un id que elija el modelo.
- El cliente que se arrepiente después de que se le canceló el viejo recibe ese horario de vuelta si sigue libre, y una respuesta clara si no.
- **Un recorrido completo se cronometra en menos de 2 minutos** con una persona ajena al desarrollo, desde su primer mensaje y sin ayuda. El nombre se pide después de confirmar y no cuenta dentro de ese tiempo. Criterio heredado de la 001 —era **T53**—; el detalle y lo que lo distorsionaría, en la sección 10.
- **El barbero lee conversaciones del agente en distintas situaciones y da el visto bueno**, y lo hace **una sola vez**: la lectura cubre lo que se acumuló en la 001 —era **T54**— y los textos nuevos de esta spec. *Reescrito el 2026-12-08 (builder):* antes decía *"lee los textos del agente"*, y con la 007 puesta ya no hay una lista de moldes que se pueda leer de corrido. Lo que se valida es **cómo habla en cada situación**, no un inventario de textos. La lista de lo que hay que ponerle delante, en la sección 10.

## 9. Decisiones tomadas y dudas abiertas

**Tomadas**

- D1 El recorrido medido es la línea base de esta spec, y lo que reaccionó bien no se toca: *"mejor un cambio"* (`22:04:23`), *"el lunes"* leído como el 23 y contestado con `DIA_SIN_ATENCION` (`22:04:41`), y *"algo a las 4"* leído como `hora_preferida: "16:00"` (`22:05:52`). Son tres aciertos del modelo y cualquier cambio tiene que seguir pasándolos.
- D2 La confirmación de la cancelación se saca **solo** cuando no hay penalidad y el cliente ya aceptó el cambio (RF-2.1 y RF-2.2). No se saca en general.
- D3 El resumen antes de tomar el turno no se toca (RF-2.3).
- D4 Los recordatorios se renumeraron de 002 a **006** para liberar este número (decisión del builder, 2026-11-19). Ver la nota del encabezado.
- D5 **No es el system prompt, y conviene cerrarlo porque es la hipótesis natural.** El builder lo planteó así: *"para mí hay algo del prompt que no lo está dejando mandar 2 mensajes seguidos"*. Revisado el 2026-11-21, son tres cosas. **(1)** El ciclo llama al modelo **una sola vez** por tanda de mensajes —`orchestrator.ts:291`, y no hay ningún bucle en el archivo—: una decisión, una función ejecutada, un mensaje. El agente no puede cancelar y preparar en el mismo turno porque **no se le vuelve a preguntar**, no porque algo se lo prohíba. **(2)** El prompt no dice nada de eso: su única mención a *"un solo mensaje"* (`systemPrompt.ts:162`) es sobre los mensajes **entrantes** del cliente, para que trate una ráfaga como uno partido. **(3)** Y el sistema **sí** manda dos mensajes en un ciclo donde se programó para eso: el catálogo del saludo de T52l. Así que la sensación de *"de a un paso por mensaje"* es la forma del ciclo, y la pieza que existe para cruzar ese hueco es la mudanza de T52f —que en este recorrido no prendió, por RF-2.5—.
- D6 **RF-5: sube la validación de la grilla** (builder, 2026-11-21). `preparar_turno` mira primero si la hora existe y después si el cliente ya tiene turno. Se descartó partir `YA_TIENE_TURNO` en dos respuestas. Destraba RF-5 y RF-2.5 de una, porque comparten la causa.
- D7 **RF-6: la condición del catálogo deja de usar `respuestaDirecta`** (builder, 2026-11-21). Pasa a ser *"sesión nueva, no nombró un servicio y no pidió nada sobre un turno existente"*. `nombraUnServicio` se queda como está.
- D8 **RF-1.2 usa botones** (builder, 2026-11-21), con los dos límites de la 001 intactos: el texto ofrece lo mismo y los botones nunca son el primer mensaje de la conversación.
- D9 **Al que se arrepiente se le vuelve a ofrecer el horario viejo si sigue libre** (builder, 2026-11-21). Si lo tomó otro, se le dice. Nunca se da por recuperado sin mirar la agenda. Es RF-2.6.
- D10 **RF-1 se mide con 30 redacciones** del *"no voy a poder ir"* (builder, 2026-11-21), el mismo tamaño que usó la 001.
- D11 **El orden de ataque: RF-5, después RF-7, después RF-2** (builder, 2026-11-21). RF-5 no depende de nada y arregla dos requisitos; RF-7 va antes que RF-2 para no escribir RF-2 dos veces. Y las tareas de esta spec se abren **después de cerrar la 001**, que es lo que falta: T52r, T53 y T54 —T52q se cerró el 2026-11-22—. *Al 2026-11-25:* T52r se cerró el 23, apareció y se cerró **T52s** (aislar la suite de la base del piloto), y **T53 y T54 pasaron a esta spec** (sección 10). O sea que de la 001 no queda programación y la condición de D11 está cumplida: el `plan.md` de esta spec se puede abrir, y el orden de ataque sigue siendo RF-5 → RF-7 → RF-2.
- D12 **El orden cambia: RF-5 y RF-6 → RF-1, RF-2 y RF-3 → RF-7** (builder, 2026-12-18). Reemplaza el orden de D11, que queda escrito arriba tal como se tomó. Son tres motivos y el primero es el que de verdad lo mueve. **(1) El ahorro que justificaba poner RF-7 antes que RF-2 es más chico de lo que D11 suponía.** RF-7 saca el baile de cancelar-y-reservar solo cuando el cliente quiere un turno **además** del que tiene; cuando quiere **mover** el que tiene —que es el caso medido del anexo, `22:04:23` *"mejor un cambio"*— sigue habiendo que cancelar y crear, así que RF-2 se escribe igual. **(2) RF-1 dejó de ser una molestia y pasó a ser una incoherencia.** `systemPrompt.ts:267`, uno de los tres ejemplos de tono que entró con R23 de la 007, le enseña al agente a contestar *"ahí me fijo tu turno para cancelarlo o moverlo si querés"*, y atrás sigue `consultar_turno` recitando el turno: **el agente promete RF-1 y el código no lo cumple**. **(3) RF-7 es el más caro, el único con un camino destructivo —`cancelar_turno` sin argumentos— y el que llega con tres dudas abiertas**, así que gana en llegar último, con el resto andando y las dudas contestables con la tarea en la mano. Lo que **no** cambia: RF-5 sigue primero —no depende de nada y arregla dos requisitos— y la condición de D11 de abrir las tareas después de cerrar la 001 ya estaba cumplida.

**Abiertas**

- ¿Hay un **tope** de turnos futuros por cliente, y cuál? Hoy nada frena a alguien que reserve diez. Es de RF-7 y se puede contestar con la tarea en la mano.
- ¿Cómo elige el sistema **cuál** turno cancelar cuando hay varios, sin darle un id al modelo? Es la parte difícil de RF-7 y la única que toca un camino destructivo.
- ¿Qué se le dice al cliente cuando sus dos turnos se **solapan**? La agenda ya lo impide por `BloqueOcupado`; lo que falta es el mensaje.
- El `registrar_nombre` **redundante**: el ejecutor reescribe un nombre idéntico al que ya estaba y se gasta el ciclo del saludo. No rompe nada y no tiene tarea. Está descrito en RF-6. *Medido otra vez el 2026-11-24 (Anexo 3), y esta vez con la duda de RF-6 resuelta:* el builder abrió la sesión con un **"hola"** y el primer ciclo volvió a ser `registrar_nombre {"nombre":"Mateo"}`. De las dos lecturas que RF-6 dejó abiertas el 21 —que el cliente se hubiera presentado, o que el modelo reescribiera un nombre que el prompt ya le da— queda en pie la segunda. El texto del mensaje **no** está guardado (la ventana de Redis son diez entradas y la sesión llegó a catorce), así que la evidencia es el evento más lo que el builder vio en el teléfono, no la fila del historial. Lo que falta decidir sigue siendo lo mismo: si el arreglo va en el ejecutor (`registrar-nombre.ts:82`, comparar contra lo que ya hay), en la descripción de la herramienta, o en los dos.
- **Cuánto texto prearmado puede tener el agente antes de sonar a máquina.** Lo planteó el builder el 2026-11-24 con dos toques seguidos en la mano: *"estamos limitando mucho al agente poniendo tantos mensajes predeterminados (...) lo ideal sería que sepa resolver en las situaciones, no siempre un mensaje ya prearmado"*. Hoy son **catorce** textos fijos en `src/messages/compose.ts` (1045 líneas), y el del atajo —`textoPedirCuando`, `:180`— es el que más se ve. **No es un reclamo estético, y el Anexo 3 lo mide:** a las `18:23:52` el cliente tocó *Corte + barba* (**$19.000**) viniendo de dos servicios de $17.000 y en el medio de una conversación que era sobre el precio, y el molde contestó *"Dale, Corte + barba. ¿Qué día y a qué hora te viene bien?"* —**sin el precio**, que era el único dato que importaba en ese mensaje—. Dos ciclos después el modelo tapó el hueco **disculpándose por un error que no había cometido** (*"antes te di un precio que no era"*: a las `18:23:24` había dicho $17.000 de los dos cortes que el cliente había tocado, y era cierto). El texto fijo no solo suena a molde: **pierde el dato, y el modelo improvisa para cubrirlo.**

  *La posición del builder, precisada el 2026-11-25, y la dirección queda marcada.* No es sacarle contexto al agente: es lo contrario. *"Al agente hay que darle todas las herramientas y contexto para que no alucine y esté entrenado para resolver las situaciones que se le planteen, pero no encasillarlo en responder siempre un mismo mensaje prearmado para cada situación"*. Y el síntoma que lo trajo: *"me cansé de ver los mismos mensajes"*. Vale anotar que esa fatiga ya tuvo un parche: **T52m** evita que el mismo texto fijo salga dos veces seguidas anteponiéndole un *"Te decía:"*, o sea que trató el síntoma —la repetición literal— y no la causa —que haya un molde—. Así que la tarea no arranca preguntando *si*, sino **cómo**: qué datos le llegan al modelo en cada situación (el camino de T52n) y cuáles de los catorce moldes de `compose.ts` sobreviven como piso y cuáles se van. Lo que no se negocia sigue siendo lo de siempre: el precio, la disponibilidad y las políticas salen de Postgres, nunca del modelo —lo que se discute es quién redacta la oración, no de dónde sale el dato—.

  La pregunta tiene una tensión adentro y conviene dejarla escrita, porque el resto de la spec empuja para el otro lado: RNF-3 y D5 dicen que cuatro redacciones del prompt no prendieron y que lo que funcionó (T52l) fue **sacarle** la decisión al modelo. Las dos cosas pueden ser ciertas a la vez: el molde gana donde lo que está en juego es **qué se hace** —que el catálogo salga, que la grilla no se invente— y pierde donde lo que está en juego es **qué se dice**. Así que lo que hay que decidir no es *"textos fijos sí o no"* sino dónde cae esa línea, y hay un camino del medio ya probado en esta casa: T52n le pasa al modelo, por el `tool_result`, los **datos** que respaldan el texto. Un molde que lleve el precio y la duración del servicio tocado le saca al modelo el motivo para improvisar sin devolverle la decisión. Se contesta con una tarea en la mano y se mide contra los textos del Anexo 3.

  **Cerrada el 2026-12-08: es la spec `007-tono`.** La pregunta resultó más grande que una tarea y se abrió como spec propia, que arranca citando estas mismas palabras del builder. Lo que quedó decidido contesta las dos cosas que este renglón dejaba planteadas. *"Cuáles de los moldes sobreviven como piso y cuáles se van":* **sobreviven todos** —pasan a ser lo que el cliente lee cuando la segunda vuelta falla, tarda o está apagada— y lo que cambia es que dejan de ser lo que lee por omisión (D5 de la 007). *"Dónde cae esa línea":* no en una lista de códigos sino en **una pregunta** —¿el mensaje lleva un monto, un botón, una lista o una tarjeta?— que se calcula y se verifica con un test, porque una lista escrita a mano es justo lo que envejece sin que nadie se entere (D4 de la 007). Y el camino del medio que este renglón proponía —T52n pasándole los datos al modelo— es el que se tomó, pero un paso más allá: el modelo no recibe los datos para **no improvisar sobre un molde**, los recibe para **redactar**, y antes de que el mensaje salga el código verifica que toda cifra que afirme esté en esos datos (RF-3.2 de la 007). La tensión que este renglón dejó escrita se resolvió dándole la razón a las dos mitades: el molde gana donde está en juego *qué se hace* y lo pierde donde está en juego *qué se dice*.

  *Y un apunte sobre la cuenta, para que nadie la lea como un crecimiento.* Este renglón dice *"catorce textos fijos en `src/messages/compose.ts` (1045 líneas)"*, medido el 2026-11-25. Al **2026-12-08** el archivo tiene **1080 líneas** y `aTexto` resuelve **dieciocho códigos de resultado**. No son la misma unidad —un código puede compartir texto con otro, y hay textos sueltos que no son un código—, así que no aparecieron cuatro moldes nuevos: es otra forma de contar lo mismo. El número de este renglón queda como se midió el día que se midió, y la cuenta de hoy vive en la 007.

## 10. Las dos pruebas con gente, heredadas de la 001

Llegaron acá el **2026-11-25**, por decisión del builder, cuando la 001 se quedó sin tareas de programación. Eran **T53** y **T54** de `001-turnos-mvp/tasks.md` y eran los dos últimos criterios de finalización de esa spec; los dos siguen escritos allá, con el puntero para acá. Ninguna es programación: una pide conseguir una persona, la otra al barbero. **No se abren hasta que RF-5, RF-7 y RF-2 estén puestos** (D11), y por el mismo motivo las dos: lo que miden es cómo se siente el agente, y esta spec existe para cambiar justamente eso.

### 10.1 El recorrido cronometrado (era T53)

**Hecho cuando:** una persona ajena al desarrollo saca un turno en **menos de 2 minutos** desde su primer mensaje, sin ayuda. El nombre se pide después de confirmar y no cuenta dentro de ese tiempo. Es el objetivo medible de la 001 (`001-turnos-mvp/spec.md:10`), y esta spec no lo relaja.

**Lo que hoy distorsionaría la medición**, y es la razón de esperar:

- **La espera de la tanda: 8 a 13 s, desde que la ventana bajó.** T52h junta los mensajes seguidos del cliente con una ventana que el **2026-12-18 pasó de 10 s a 7 s** —y el tope, que se mueve con ella, de 20 a 14—, y encima corre el ciclo, medido en R24 entre 1,2 y 6,2 s (mediana 3,0). Un mensaje solo también paga los 7 s, que es de dónde sale la mayor parte de la mejora: la ventana la paga *todo* mensaje. La baja la pidió el builder **usando el agente por WhatsApp de verdad**, que es la revisión *"con el cronómetro y no con la calculadora"* que T52h dejó anotada, hecha antes de esta prueba y no por ella. Lo que le queda a esta prueba ya no es elegir el número sino confirmar que 7 s no se sienten lentos.
- **Las cuatro confirmaciones** del recorrido del anexo, que RF-2 viene a bajar a dos mensajes del cliente.
- **Las repreguntas que RF-5 saca:** una hora puntual libre que hoy se contesta con una lista, y el `YA_TIENE_TURNO` que se adelanta a mirar si la hora existe.

**Un cuidado que no es técnico:** la persona ajena al desarrollo se quema una sola vez. La segunda pasada ya conoce el agente y deja de medir lo que el objetivo pide —un cliente **sin experiencia previa**—. Por eso no se gasta en un recorrido que se sabe que va a cambiar.

### 10.2 La validación con el barbero: conversaciones en distintas situaciones (era T54)

**Hecho cuando:** el barbero leyó **conversaciones del agente en distintas situaciones** y dio el visto bueno. **Una sola lectura.**

*Reescrito el 2026-12-08 (builder).* Antes decía *"el barbero leyó los mensajes del agente"*, sobre los textos que quedaran después de esta spec.

**Por qué no antes, y por qué cambió de forma:** la pregunta abierta de la sección 9 —*cuánto texto prearmado puede tener el agente antes de sonar a máquina*— **quedó cerrada el 2026-12-08 y es la spec `007-tono`**, que va antes que lo que queda de esta (D2 de la 007). Con la 007 puesta, los moldes de `src/messages/compose.ts` dejan de ser lo que el cliente lee por omisión y pasan a ser el piso: un visto bueno palabra por palabra sobre ese archivo validaría **el piso y no la voz**. Por eso la lectura espera a que la redacción esté puesta, y por eso lo que se le pone delante son conversaciones enteras —el que pregunta el precio, el que avisa que no llega, el que pide una hora que no existe— y no una lista de textos. Los renglones de abajo siguen valiendo: son lo que hay que **buscar** adentro de esas conversaciones.

**Lo que se fue acumulando en la 001 y hay que mirar con él**, que no es “los textos” en general:

- **El prefijo de la repetición (T52m).** *“Te decía:”*, con *“Como te decía:”* como alternativa. *“Te lo repito”* se descartó por sonar a reto. Va en su propio renglón, arriba del mensaje que el barbero validó palabra por palabra, porque dentro de la oración se rompe la gramática con la mitad de los textos.
- **El *“Dale, Corte de pelo.”* (T52o)**, único lugar donde el agente repite el nombre del servicio que el cliente eligió. El Anexo 3 mostró que ese mismo molde —`textoPedirCuando`, en `compose.ts`— **se come el precio** cuando el cliente venía hablando de plata, así que este renglón y la duda de la sección 9 son la misma conversación, y la contesta la 007: es su RF-4.4.
- **Dos lecturas del modelo que no son de código.** A un *“cuanto sale un corte?”* volvió a mandar el catálogo entero en **1 de 3** pasadas —las otras dos contestaron el precio puntual en 82 caracteres—. Y a *“sería ahí en el mismo momento”* contestó con el límite de 1 hora de anticipación cuando el cliente no había dicho *ahora*, sino *a la misma hora que el turno que ya tengo*.
- **Tres cosas de la rama D de T51c:** una palabra en inglés en un mensaje al cliente —*“o another día, decime”*—, **Markdown crudo** llegando al cliente —`**Corte de pelo**`, contra una regla explícita del prompt— y *“el jueves”* leído como el 26 en dos pasadas y como hoy, el 19, en la tercera.
- **El modelo proponiendo un día que el cliente no dijo:** *“¿Para qué día querés el turno? Por ejemplo, ¿te sirve el jueves para un corte de pelo?”*. No es inventar disponibilidad —es una pregunta, y buscar sigue pasando por la grilla— pero es el modelo rellenando un hueco. Quedó anotado para mirar si aparece seguido.
- **El tono general, que es RNF-4 de la 001.** Lo que el builder vio en la primera conversación real (2026-11-12): cuatro mensajes seguidos cerrados con la misma frase palabra por palabra, y la sensación de una máquina ejecutando una herramienta. T52m parchó el síntoma —que el mismo texto no salga dos veces seguidas—, no la causa.
- **Los textos nuevos de esta spec**, que todavía no existen: los de RF-1.2 (cancelar o mover, con la penalidad), los de RF-2.6 (el horario viejo recuperado o tomado) y el mensaje de los turnos solapados, que es una de las dudas abiertas.

**Lo que el barbero decide y nadie más:** si molesta. Tres redacciones fallaron en la 001 y la tercera con vara; lo que falta no es otro texto sino que alguien que no sea el autor diga si molesta. Si no lo marca, no era un problema; si lo marca, vuelve con el caso real y con los números para comparar.

## Anexo — el recorrido medido

Conversación `ef14a448`, 2026-11-19, 22:03–22:08 (Córdoba). Barbería del piloto. Turno de partida: Corte de pelo, sábado 21 a las 09:20, confirmado.

| Hora local | Función | Resultado | Argumentos |
| :-- | :-- | :-- | :-- |
| 22:03:00 | `consultar_turno` | `TURNO_ACTIVO` | `{}` |
| 22:03:11 | `consultar_turno` | `TURNO_ACTIVO` | `{}` |
| 22:03:52 | `cancelar_turno` | `AVISO_DE_CANCELACION` | `{"confirmado":false}` |
| 22:04:23 | `respuesta_directa` | `ok` | — |
| 22:04:41 | `buscar_disponibilidad` | `DIA_SIN_ATENCION` | `fecha_preferida: "2026-11-23"` |
| 22:05:37 | `respuesta_directa` | `ok` | — |
| 22:05:52 | `buscar_disponibilidad` | `ok` | `hora_preferida: "16:00"`, `fecha_preferida: "2026-11-20"` |
| 22:07:08 | `preparar_turno` | `YA_TIENE_TURNO` | `inicio: "2026-11-20T16:00:00-03:00"` |
| 22:07:28 | `cancelar_turno` | `AVISO_DE_CANCELACION` | `{"confirmado":false}` |
| 22:07:57 | `cancelar_turno` | `CANCELADO` | `{"confirmado":true}` |
| 22:08:18 | `preparar_turno` | `ok` | `inicio: "2026-11-20T16:00:00-03:00"` |
| 22:08:37 | `confirmar_turno` | `ok` | `{}` (origen: atajo) |

Los textos del tramo final salieron del historial de Redis, que guarda diez entradas: por eso el tramo de las `22:03` figura con función y resultado pero sin el texto que leyó el cliente. Los eventos salen de `EventoAgente`, que es duradero (001, RNF-6).

Del tramo de las `22:03` se recuperó después un dato por fuera de Redis, leído en el teléfono: el segundo mensaje empezaba con *"Te decía:"* y seguía con *"Tenés Corte de pelo el sábado a las 09:20. 40 min, $17.000. Guayacán 2271, S2132 Funes, Santa Fe."*. Es la confirmación de RF-4.1 en vivo (ver RF-4).
## Anexo 2 — el recorrido del 2026-11-21

Misma conversación `ef14a448`, 19:21–19:49 (Córdoba), con T52l, T52m, T52n y T52o ya escritos. Turno de partida: ninguno; el recorrido saca uno, lo cambia de día y lo vuelve a tomar.

| Hora local | Función | Resultado | Argumentos | |
| :-- | :-- | :-- | :-- | :-- |
| 19:21:02 | `registrar_nombre` | `ok` | `{"nombre":"Mateo"}` | **RF-6**: acá faltaba el catálogo |
| 19:21:53 | `respuesta_directa` | `ok` | — | |
| 19:22:57 | `respuesta_directa` | `ok` | — | |
| 19:23:23 | `respuesta_directa` | `ok` | — | |
| 19:23:47 | `respuesta_directa` | `ok` | — | |
| 19:24:12 | `buscar_disponibilidad` | `ok` | `fecha_preferida: "2026-11-24"` | |
| 19:24:45 | `preparar_turno` | `SLOT_NO_VALIDO` | `inicio: "2026-11-24T17:00"` | |
| 19:24:56 | `preparar_turno` | `SLOT_NO_VALIDO` | `inicio: "2026-11-24T17:00"` | **RF-4.2/4.3**: salió con *"Te decía:"* |
| 19:25:25 | `preparar_turno` | `ok` | `inicio: "2026-11-24T18:00"` | |
| 19:26:09 | `confirmar_turno` | `ok` | `{}` (atajo) | |
| 19:26:30 | `respuesta_directa` | `ok` | — | |
| 19:28:50 | `consultar_turno` | `TURNO_ACTIVO` | `{}` | |
| 19:29:12 | `respuesta_directa` | `ok` | — | |
| 19:29:45 | `listar_servicios` | `ok` | `{}` | ocho minutos después, y porque lo pidió |
| 19:30:16 | `respuesta_directa` | `ok` | — (atajo) | **dos** toques en un ciclo; T52o en vivo |
| 19:30:42 | `buscar_disponibilidad` | `ok` | `servicio_id` de *Corte + barba*, `fecha_preferida: "2026-11-27"` | el modelo usó el servicio nombrado |
| 19:31:12 | `respuesta_directa` | `ok` | — | **RF-5**: *"¿A las 8 de la mañana o de la noche?"* |
| 19:31:40 | `preparar_turno` | `YA_TIENE_TURNO` | `inicio: "2026-11-27T20:00"` | **RF-5**: 20:00 no existe un viernes |
| 19:32:06 | `buscar_disponibilidad` | `ok` | `hora_preferida: "20:00"` | |
| 19:45:11 | `cancelar_turno` | `AVISO_DE_CANCELACION` | `{"confirmado":false}` | |
| 19:45:34 | `cancelar_turno` | `CANCELADO` | `{"confirmado":true}` | **RF-2.5**: no ofreció nada |
| 19:49:00 | `preparar_turno` | `ok` | `inicio: "2026-11-27T18:40"` | tres minutos después, porque el cliente preguntó |
| 19:49:32 | `confirmar_turno` | `ok` | `{}` (atajo) | |

Los textos del tramo final, recuperados del historial de Redis antes de que rotaran:

| Hora | Quién | Texto |
| :-- | :-- | :-- |
| 19:32:06 | agente | *"No tengo nada más tarde el viernes: lo último es a las 18:40. Lo más tarde que me queda: el viernes 17:20, 18:00 y 18:40. ¿Te sirve alguno, o te busco otro día?"* |
| 19:44:58 | cliente | *"18:40 entonces"* |
| 19:45:11 | agente | *"Corte de pelo, el martes a las 18:00. Estás a tiempo de cancelarlo sin cargo. ¿Te lo cancelo?"* |
| 19:45:22 | cliente | *"si"* |
| 19:45:34 | agente | *"Listo, cancelé el turno: el martes a las 18:00."* |
| 19:48:46 | cliente | *"y tengo turno?"* |
| 19:49:00 | agente | el resumen del viernes 18:40, con precio y política |

**Ese *"18:40 entonces"* de las `19:44:58` es la prueba de RF-2.5**: el cliente ya había elegido, y trece minutos después el mensaje de la cancelación no tenía nada que ofrecerle. Los textos de las `19:24` ya habían rotado —el historial guarda diez entradas—, así que de ese tramo quedan la función, el resultado y los argumentos, que es lo que fija RF-4.3 igual.

## Anexo 3 — el recorrido del 2026-11-24

Misma conversación `ef14a448`, 18:16–18:28 (Córdoba), con **T52r** recién puesto y todavía sin commitear. Turno de partida: ninguno, y el recorrido no llega a reservar nada: se va entero en el precio.

| Hora local | Función | Origen | Argumentos | |
| :-- | :-- | :-- | :-- | :-- |
| 18:16:46 | `registrar_nombre` | claude | `{"nombre":"Mateo"}` | el primer mensaje fue *"hola"*; **RF-6**: el catálogo tampoco salió acá |
| 18:21:49 | `listar_servicios` | claude | `{}` | cinco minutos después, y porque lo pidió |
| 18:22:13 | `respuesta_directa` | **atajo** | — | toque: *Corte a tijera*, $17.000 |
| 18:22:23 | `respuesta_directa` | **atajo** | — | toque: *Corte de pelo*, $17.000 |
| 18:23:24 | `respuesta_directa` | claude | — | el único precio correcto del tramo |
| 18:23:52 | `respuesta_directa` | **atajo** | — | toque: *Corte + barba*, **$19.000**, y el molde no lo dice |
| 18:25:11 | `listar_servicios` | claude | `servicio_id` de *Corte + barba* | recién acá aparece el $19.000 |
| 18:27:26 | `respuesta_directa` | claude | — | la disculpa de más |
| 18:28:21 | `respuesta_directa` | claude | — | |

Los textos, del historial de Redis antes de que rotaran:

| Hora | Quién | Texto |
| :-- | :-- | :-- |
| 18:23:24 | agente | *"No puedo hacerte descuento, el precio es $17.000 para cualquiera de los dos cortes. Si querés, seguimos con el turno: ¿qué día te viene bien?"* |
| 18:23:41 | cliente | *"Corte + barba"* (fila de la lista) |
| 18:23:52 | agente | *"Dale, Corte + barba. ¿Qué día y a qué hora te viene bien?"* — el molde |
| 18:24:53 | cliente | *"descuento no hace entonces?"* |
| 18:24:57 | cliente | *"q cagada"* |
| 18:25:11 | agente | *"Corte de pelo + barba sale $19.000 y dura 40 minutos. ¿Qué día y a qué hora te viene bien?"* |
| 18:27:13 | cliente | *"descuento no hacen entonces?"* |
| 18:27:26 | agente | *"Disculpá, antes te di un precio que no era. El corte + barba sale $19.000, y no tengo forma de hacerte descuento. Si te sirve, el corte solo sale $17.000 y dura menos."* |
| 18:28:09 | cliente | *"quiero un descuento"* |
| 18:28:21 | agente | *"Entiendo que el precio te pese, pero no tengo forma de hacer descuentos. Las opciones son el corte solo a $17.000 o el corte + barba a $19.000."* |

**Tres cosas quedan medidas acá.**

**La primera**, el agujero del molde: entre las `18:23:24` y las `18:27:26` el agente pasó de tener razón a disculparse por un error ajeno, y lo único que pasó en el medio fue un toque de fila contestado por un texto fijo que no lleva el precio. Es la evidencia de la duda abierta sobre el texto prearmado.

**La segunda**, el `registrar_nombre` del `18:16:46` sobre un *"hola"*, que cierra la lectura que RF-6 había dejado abierta.

**La tercera**, y vale anotarla porque es un límite del método: **este recorrido no alcanza para probar T52r.** Hubo tres toques de fila y el contador terminó en **2**, pero esos 2 son los dos `respuesta_directa` de claude posteriores al último `listar_servicios`, que es una **función** y reinicia la racha igual. Con el bug vivo la cuenta terminaba también en 2. Para que un toque de fila mida algo tiene que ser **lo último** que pasa antes de leer el contador: cualquier función posterior borra la evidencia. Es el mismo verde falso que se cazó escribiendo los tests de T52r, ahora en vivo.
