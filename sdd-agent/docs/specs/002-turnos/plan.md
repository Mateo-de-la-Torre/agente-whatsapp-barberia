# Plan técnico — Spec 002 (Turnos: que la conversación avance)

Deriva de `spec.md`: siete requisitos, doce decisiones. Acá va **cómo** se hace cada uno, con los
archivos y las funciones en la mano, y qué se decide que la spec dejó abierto.

**Lo que este plan asume y conviene decir primero.** La 007 ya está puesta: el mensaje que lee el
cliente **lo redacta el modelo** a partir de los hechos que viajan en el `tool_result`, y el molde de
`compose.ts` es lo que sale cuando esa segunda vuelta falla, tarda o está apagada. Eso cambia dónde
se trabaja en esta spec: **lo que el cliente lee se cambia en los hechos** (`src/messages/datos-de-la-salida.ts`)
y no en los textos. Y hay un guardia de por medio (RF-3.2 de la 007): toda cifra que el modelo
afirme tiene que estar en los hechos, o el mensaje no sale. Así que un campo que falte en los hechos
no es un detalle de prolijidad — **bloquea el mensaje**.

El orden de las fases es el de **D12** (builder, 2026-12-18): RF-5 y RF-6 primero, después RF-1,
RF-2 y RF-3, y RF-7 al final.

## 1. Estructura de módulos

### Tocados

| Archivo | Qué le pasa | RF |
| :-- | :-- | :-- |
| `src/agent/executors/preparar-turno.ts` | Se reordena: la grilla se valida **antes** de mirar el turno vigente | RF-5, RF-2.5 |
| `src/conversation/bienvenida.ts` | La condición del catálogo deja de usar `respuestaDirecta` | RF-6 |
| `src/conversation/orchestrator.ts` | Le pasa a `catalogoDelSaludo` qué pidió el cliente, no si hubo función | RF-6 |
| `src/agent/executors/cancelar-turno.ts` | Deja de cancelar *"el que viene"* y cancela **el que se nombró** | RF-1, RF-7 |
| `src/agent/executors/consultar-turno.ts` | `turnoQueViene` pasa a ser plural, y `consultar_turno` cuenta todos | RF-7 |
| `src/domain/booking.ts` | `turnoFuturoActivo` (`:322`) devuelve uno; pasa a devolver la lista | RF-7 |
| `src/messages/datos-de-la-salida.ts` | El hecho `turno` (`:222`) es singular; aparece el plural y las dos salidas del aviso | RF-1, RF-7 |
| `src/messages/compose.ts` | Los moldes de respaldo, en plural y con la segunda puerta | RF-1, RF-7 |
| `prisma/schema.prisma` | Un campo en `Conversacion` y uno en `Barberia` (el tope de turnos) | RF-7 |
| `src/agent/tools.ts` | La descripción de `cancelar_turno` y la de `registrar_nombre` | RF-1, RF-6 |
| `src/agent/systemPrompt.ts` | El renglón que dice que con un turno en pie no se puede preparar otro | RF-7 |

### Lo que no se toca, y es a propósito

- **`cancelar_turno` no recibe argumentos nuevos.** Sigue sin `turno_id`. Es el principio de la
  constitución y la razón de ser del par `preparar_turno` + `confirmar_turno`. Ver §4.
- **El resumen antes de tomar el turno** (001, RF-3.2 / D3 de esta spec). No se toca.
- **El par aviso + confirmación de `cancelar_turno`** como mecanismo. Lo que cambia es **cuándo** la
  confirmación es obligatoria (RF-2.1), no que exista.
- **La bandeja** (`inbox.*`), el historial y el lock. RF-4 está cerrado y la ventana se tocó el
  2026-12-18 por otro motivo.
- **`nombraUnServicio`** (`bienvenida.ts:74`). Es el filtro que importa de RF-6 y ya está bien.
- **La redacción de la 007**: el juez, el guardia de fidelidad, la racha. Esta spec le cambia los
  **hechos** que recibe, nunca el mecanismo.

## 2. El reordenamiento de `preparar_turno` (RF-5 y RF-2.5, D6)

`prepararTurno` tiene **seis salidas** y seis puntos de retorno (`:414`, `:477`, `:497`, `:521`,
`:559`, `:583`). El orden de hoy:

```
leerAgendaDelServicio  → SERVICIO_INEXISTENTE | NEGOCIO_SIN_CONFIGURAR   (:414)
turnoFuturoActivo      → YA_TIENE_TURNO                                   (:477)  ← corta acá
inicio ilegible        → SLOT_NO_VALIDO (fuera_de_la_grilla)              (:497)
revisarInicio OCUPADO  → SLOT_OCUPADO                                     (:521)
revisarInicio !ofrecible → SLOT_NO_VALIDO                                 (:559)
                       → ok                                              (:583)
```

**El problema, en una línea:** `YA_TIENE_TURNO` corta en `:477` y la validación de la grilla vive en
`:507`, así que nunca corre. El cliente que pide las 20:00 de un viernes —que en esta agenda no
existe— recibe *"ya tenés turno el martes a las 18:00, ¿lo querés cambiar por este?"*: una pregunta
sobre cambiar su turno **por un horario que no existe**.

**Lo que lo vuelve barato: el código ya sabe la respuesta y la tira.** Dentro de la rama de
`YA_TIENE_TURNO` ya se llama a `revisarInicio` (`:456`), se obtiene `ofrecible: false`, y ese
resultado se usa **solo para no anotar la mudanza**. Nadie se lo dice al cliente.

### El orden después

```
leerAgendaDelServicio  → SERVICIO_INEXISTENTE | NEGOCIO_SIN_CONFIGURAR
inicio ilegible        → SLOT_NO_VALIDO (fuera_de_la_grilla)
revisarInicio          → SLOT_OCUPADO | SLOT_NO_VALIDO        ← una sola llamada
turnoFuturoActivo      → YA_TIENE_TURNO                        (solo si el horario existe)
                       → ok
```

**DT1. `revisarInicio` se llama una sola vez.** Hoy se llama dos (`:456` y `:507`) con los mismos
argumentos, y eso es consecuencia directa del orden invertido: la rama de arriba necesitaba saber lo
que la de abajo iba a calcular. Al subir la validación, la segunda llamada desaparece y con ella una
consulta a `bloquesDelCandidato`. No es una optimización buscada: es lo que queda cuando el orden se
arregla, y conviene dejarlo escrito para que nadie la reponga.

**DT2. La mudanza se anota igual, en el mismo lugar lógico.** Con el orden nuevo, cuando se llega a
`YA_TIENE_TURNO` el horario pedido **ya está validado**, así que el guardia *"solo si ese horario se
podría tomar de verdad"* deja de ser una llamada aparte y pasa a ser una condición que ya se cumple
por construcción. El comportamiento no cambia: con un horario imposible nunca se anotó mudanza, y
ahora directamente no se llega a esa rama.

**Lo primero de la tarea no es escribir.** `tests/agent/executors/preparar-turno.test.ts` son 1.105
líneas y hay tests que fijan el orden de hoy. El primer paso es **inventariarlos**: cuáles afirman
`YA_TIENE_TURNO` sobre un horario que no existe, y por lo tanto cambian de resultado **a propósito**.
Eso lo pide D6 textualmente y es lo que separa un reordenamiento de una regresión.

### RF-2.5: el círculo que queda abierto

El agujero que midió el recorrido del 21: el cliente pidió las 20:00 (imposible), después eligió
**18:40** de la lista ofrecida, y eso **no actualizó nada**, porque la mudanza se escribe en un solo
punto —la rama de `YA_TIENE_TURNO`— y el camino *"pidió una hora imposible, después eligió una
buena"* no pasa por ahí. Resultado: `cancelar_turno → CANCELADO` salió pelado y el cliente tuvo que
escribir *"y tengo turno?"* tres minutos después.

**DT3.** Con el orden nuevo, la segunda vuelta —las 18:40— entra por el camino normal y termina en
`ok` con su propuesta guardada, así que el círculo lo cierra `propuesta` y no hace falta una mudanza.
Lo que hay que verificar es el caso en que el cliente elige la hora buena **sin** volver a disparar
`preparar_turno`: ahí la tarea tiene que decidir si se anota mudanza o se exige el paso por el
ejecutor. Es una decisión de la tarea, con el test del recorrido delante.

## 3. El catálogo del saludo (RF-6, D7)

`catalogoDelSaludo` (`bienvenida.ts:69`) exige hoy `sesionNueva && respuestaDirecta`.
`respuestaDirecta` la calcula `orchestrator.ts:482` como `decision.tipo === 'respuesta'`, o sea
*"el agente contestó sin llamar ninguna función"*. El ciclo del saludo suele ser `registrar_nombre`,
que **es** una función, así que el catálogo no sale.

**El cambio:** `respuestaDirecta` sale de la condición y entra *"el primer ciclo no fue una consulta,
una cancelación ni un cambio de su turno"*. Las otras tres condiciones quedan intactas: sesión nueva,
`nombraUnServicio`, y la cuenta de que con menos de dos servicios no hay nada que elegir.

**DT4. La condición se arma sobre la función que el modelo eligió, no sobre su texto.** El ciclo ya
sabe qué herramienta se ejecutó; lo que cambia es que `CicloDelSaludo` deja de recibir un booleano
que significa *"no hubo función"* y pasa a recibir **cuál** fue. Es un campo más honesto y es el que
la condición necesita. La regla vive en el código y no en el prompt (RNF-3): T52l ya demostró que el
modelo no sostiene esta.

**El `registrar_nombre` redundante**, que la spec deja como duda abierta, se atiende acá al lado: el
ejecutor no compara contra lo que ya está guardado (`registrar-nombre.ts:82`) y la descripción de la
herramienta dice *"usala cuando te dice su nombre"* sin excluir el nombre que el prompt ya le da.
No rompe nada —escribe el mismo valor— pero **se gasta el ciclo del saludo**, que es justo el ciclo
que RF-6 quiere. Por eso va en la misma fase y no en la lista de deudas.

## 4. Cancelar con varios turnos, sin darle un id al modelo (RF-7.4)

Es la parte difícil de la spec y el único camino que **borra** algo que el cliente ya tiene.

**Dónde está hoy.** `cancelarTurnoDelCliente` arranca con `turnoQueViene(db, contexto)`, que devuelve
*el más próximo*. Con un solo turno eso alcanza. Lo que sí está bien resuelto y hay que conservar: a
la hora de escribir, el dominio recibe `turnoId: turno.id` —**el que se le mostró al cliente**— y no
*"el más próximo ahora"*, con el comentario que explica por qué. Esa garantía ya existe; lo que falta
es **cómo se elige** ese turno cuando hay varios.

**DT5. El turno sale de la conversación, igual que los horarios ofrecidos.** `Conversacion` ya guarda
tres cosas del mismo tipo: `propuesta`, `horariosOfrecidos` —*"los últimos que se mostraron, para
validar el botón"*— y `mudanza`. El turno del que se está hablando es exactamente eso: se agrega
**`turnoDelQueHablamos`**, que se escribe cada vez que el sistema **nombra** un turno en un mensaje
(el aviso, la consulta, la tarjeta) y se lee cuando llega el `confirmado: true`.

Por qué esto y no un `turno_id` en los argumentos:

- El id no lo elige el modelo: lo escribió **el sistema** cuando armó el mensaje anterior. El modelo
  no puede nombrar un turno que el cliente no haya visto, que es la garantía entera.
- Es el mecanismo que ya se usa para validar el botón de un horario ofrecido, y que ya se reseteó
  bien al arrancar sesión nueva. No se inventa una pieza: se reusa la que hay.
- Si no hay nada guardado y el cliente tiene **más de uno**, la respuesta correcta no es cancelar: es
  preguntar cuál, nombrando día y hora (RF-7.3). Un ejecutor que no puede saber de cuál le hablan
  **no escribe**.

**Lo que esto deja abierto para la tarea:** qué pasa cuando el cliente dice *"cancelá el del jueves"*
y hay dos el jueves. La respuesta corta es la misma —se pregunta—, pero el caso se escribe con el
test delante.

## 5. El plural, de los hechos para afuera (RF-7.1 a RF-7.3)

El orden de este bloque **no es el obvio**, y es la consecuencia más concreta de tener la 007 puesta.

1. **`src/domain/booking.ts`** — `turnoFuturoActivo` (`:322`) devuelve uno. Pasa a devolver la lista
   ordenada por fecha. **DT6:** no conviven las dos. La singular se borra en la misma tarea y sus dos
   llamadores —`preparar-turno.ts:422` y `turnoQueViene`— se adaptan ahí mismo, porque una fuente de
   verdad doble sobre *"qué turnos tiene"* es exactamente el tipo de cosa que después nadie recuerda.
2. **Los hechos** (`datos-de-la-salida.ts:222`, `turno?: TurnoDeLosDatos`) — acá es donde el cliente
   lee. Si el cliente tiene dos turnos y los hechos llevan uno, el modelo **no puede** nombrar el
   otro: el guardia de fidelidad bloquea toda cifra que no esté en los hechos. O sea que RF-7.3
   —*"nombrar de cuál está hablando"*— se cumple o se incumple **acá**, no en `compose.ts`.
3. **Los moldes de respaldo** (`compose.ts`) — `TURNO_ACTIVO` (`:620`), `YA_CONFIRMADO` (`:591`),
   `AVISO_DE_CANCELACION` (`:630`), `CANCELADO` (`:646`) y `YA_TIENE_TURNO` (`:578`) hablan de *"el
   turno"* en singular. Son lo que el cliente lee cuando la segunda vuelta falla, así que tienen que
   decir la verdad igual.
4. **`preparar_turno` sin el freno** — `YA_TIENE_TURNO` deja de ser un freno (RF-7.2). Para entonces
   RF-5 ya la movió de lugar, que es el otro motivo por el que RF-5 va primero.
5. **El prompt y la herramienta** — el renglón que dice que con un turno en pie no se puede preparar
   otro deja de ser verdad, y la mudanza de T52f se ata a un `turnoId` que ya no bloquea nada: ese
   camino se vuelve a pensar con la tarea en la mano.

**El tope de turnos futuros** va a `Barberia`, nunca hardcodeado (RNF-3), como los otros doce límites
del piloto. Hoy nada frena a alguien que reserve diez.

**El solapamiento** ya lo impide `BloqueOcupado`; lo que falta es el mensaje.

## 6. RF-1: el aviso que ofrece las dos salidas

Se parte en dos mitades que se miden distinto.

**(a) El mapeo.** *"se me complicó"* tiene que llegar a `cancelar_turno(confirmado: false)` y no a
`consultar_turno`. Hoy llega a `consultar_turno` y por eso el cliente recibe el turno recitado. Esto
es lenguaje, así que lo decide el modelo, y por eso **se mide y no se promete**: las **30 redacciones**
de D10, el mismo tamaño de conjunto con el que la 001 midió el mapeo. Es la única tarea de la spec
que puede gastar tokens.

**(b) La respuesta.** `cancelar_turno(confirmado: false)` ya devuelve `AVISO_DE_CANCELACION` **con la
penalidad calculada**, que es la mitad de RF-1.2. Lo que falta es la **segunda puerta** —mover— y los
botones. Eso es un campo en los hechos y dos botones, con los dos límites de la 001 intactos: el
texto ofrece lo mismo que los botones, y si el aviso es el **primer** mensaje de la conversación sale
sin botones, porque los botones nunca abren una conversación.

**Y hay una incoherencia que arreglar, no solo una mejora.** `systemPrompt.ts:267`, uno de los tres
ejemplos de tono que entró con R23 de la 007, dice: *"uy me re colgué, no llego hoy" → "No pasa nada,
tranqui. Ahí me fijo tu turno para cancelarlo o moverlo si querés."* El agente **ya promete RF-1** y
el código no lo cumple. Mientras RF-1 no esté, ese ejemplo le enseña a prometer algo que no sabe
hacer.

## 7. RF-2: la confirmación que se saca y la que se queda

La regla es estrecha a propósito (D2): la confirmación de la cancelación se saca **solo** cuando (1)
no hay penalidad y (2) el cliente ya aceptó explícitamente el cambio. En cualquier otro caso se
queda.

**RNF-2 es la razón de que sea estrecha:** las confirmaciones de la 001 existen por dos motivos
distintos —no perder un turno por error, y no cobrar sin avisar— y solo el primero es redundante
cuando el cliente ya autorizó el cambio. Con penalidad, el cliente no está confirmando una
cancelación: está confirmando **un cargo**.

**DT7. "Ya aceptó el cambio" no es una lectura del modelo: es `mudanza`.** El campo ya existe en
`Conversacion`, ya lo escribe `preparar_turno` y ya dice *"el turno que quiso cuando ya tenía uno, y
cuál se lo bloqueaba"*. Esa es la prueba de que el cambio está en curso, y es un dato del sistema y
no una inferencia. Sin `mudanza` viva, la confirmación se queda.

**RF-2.6, el arrepentimiento** (D9): si el cliente aceptó, se le canceló el viejo y después no
confirmó el nuevo, se le vuelve a ofrecer el horario viejo **si sigue libre**, y se le dice que se fue
si ya no está. Nunca se da por recuperado sin mirar la agenda: entre la cancelación y el
arrepentimiento ese horario volvió al mundo y lo puede haber tomado otro —incluso desde Fresha, que
escribe en el mismo calendario—.

## 8. RF-3: la hora puntual libre se ofrece sola

`buscar_disponibilidad` ya entiende *"algo a las 4"* y lo manda como `hora_preferida: "16:00"` —es
uno de los tres aciertos que D1 protege y no se toca—. Lo que falta es que, **habiendo un turno exacto
a esa hora**, la respuesta sea esa hora y no la grilla del día donde el cliente vuelve a elegirla.
Es el camino más corto de la spec: el dato ya está en la salida, y lo que cambia es qué se hace con
él cuando la hora pedida coincide con una ofrecida.

## 9. Estrategia de tests

El patrón de siempre, sin novedad: **test primero**, después el código. Mutante aplicado, corrido,
restituido con `sed` —nunca `git checkout`, por el CRLF—, y se reporta **cuál** test cayó, no cuántos.

Lo propio de esta spec:

- **El inventario antes del reordenamiento.** RF-5 cambia resultados de tests que hoy pasan. Cada uno
  de esos cambios se nombra y se justifica antes de tocar el ejecutor; un test que cambia sin que
  nadie lo haya previsto es una regresión disfrazada.
- **Los candados de las garantías que no se tocan.** `cancelar_turno` sin argumentos y el resumen
  antes de confirmar son invariantes de la constitución: si RF-7 los puede romper, les corresponde un
  test que falle cuando se rompan, por lo mismo que el tope de la bandeja lo tuvo el 2026-12-18.
- **`tests/prisma/schema.test.ts` asertea el texto de los comentarios del schema.** Los dos campos
  nuevos de RF-7 pasan por ahí.
- **El recorrido del anexo, entero**, como test de aceptación al cierre de cada fase.

### Las cinco puertas

`npm run format` y después `npm test`, `npm run typecheck`, `npm run lint`, `npm run build`,
`npm run format:check`. Línea base al abrir esta spec: **3.009 pasados en 84 archivos**, y
`tests/prisma/schema.test.ts` en **78**.

## 10. Orden de implementación (D12)

| Fase | Qué | Por qué ahí |
| :-- | :-- | :-- |
| **1** | RF-5 + RF-2.5, y RF-6 | Defectos medidos y baratos. RF-5 además mueve la pieza que RF-7 necesita movida |
| **2** | RF-1, RF-2, RF-3 | El objetivo de la spec y lo que el piloto siente a diario. RF-1 además cierra la incoherencia con el prompt de la 007 |
| **3** | RF-7 | El más caro, el único con camino destructivo, y llega con sus tres dudas contestables y el resto andando |
| **4** | El recorrido del anexo repetido, el cronometrado (§10.1) y la lectura del barbero (§10.2) | Las dos con gente, y la del barbero se hace **una sola vez** y al final |

## 11. Qué RF cubre cada parte

| RF | Dónde | Decisiones |
| :-- | :-- | :-- |
| RF-1 | §6 — mapeo medido + segunda puerta y botones | D8, D10 |
| RF-2 | §7 — la regla estrecha, con `mudanza` como prueba | D2, D9, RNF-2 |
| RF-3 | §8 | D1 |
| RF-4 | **Cerrado**: 4.1 cumplido por T52m, 4.2 obsoleto por la 007, 4.3 migrado | — |
| RF-5 | §2 — el reordenamiento | D6 |
| RF-6 | §3 — la condición del catálogo | D7, RNF-3 |
| RF-7 | §4 y §5 — cancelar sin id, y el plural de los hechos para afuera | D11, RNF-3 |

## 12. Lo que este plan no cubre del todo

- **El tope de turnos futuros, cuál se cancela cuando hay varios y el solapamiento** quedan
  planteados en §4 y §5 con una propuesta, pero se **deciden con la tarea en la mano**: es lo que la
  spec pide y lo que la fase 3 permite.
- **La reprogramación como acción propia** no entra (fuera de alcance). Sigue siendo cancelar +
  reservar; lo que esta spec hace es que ese camino se sienta como una sola operación.
- **La visita con dos servicios** —el caso que motivó RF-7— no la resuelve RF-7 y no la resuelve esta
  spec: el barbero es uno solo. Es **Q6** en `preguntas-barbero.md`.
- **El tono y quién redacta** es la 007 y ya está. Esta spec le cambia los hechos, no el mecanismo.
