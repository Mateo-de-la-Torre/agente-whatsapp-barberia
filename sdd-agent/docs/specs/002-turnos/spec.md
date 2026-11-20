# Spec 002 — Turnos: que la conversación avance

Estado: borrador, sin tareas abiertas · Constitución: `sdd-agent/docs/constitution.md` · Spec base: `001-turnos-mvp`

**La numeración, resuelta el 2026-11-19.** El `002` estaba usado para los **recordatorios**, que todavía no tienen carpeta. Decisión del builder: **los recordatorios pasan a ser la 006** —001, 001b, 002, 003 (Calendar), 004 (documento de servicios) y 005 (Chatwoot) están tomadas— y el `002` queda para esta spec. Las 33 referencias a *"spec 002"* y *"la 002"* ya apuntan a la 006: `AGENTS.md`, `restricciones-whatsapp.md`, `prisma/schema.prisma`, el `plan.md`, el `spec.md` y el `tasks.md` de la 001, cuatro archivos de `src/` y cuatro de `tests/` —uno de ellos, `tests/prisma/schema.test.ts`, **asertea el texto del comentario del schema**, así que la renumeración sin él rompía la suite—. Cuando se cree la carpeta de recordatorios va como `006-recordatorios`.

**De dónde sale esta spec.** De un recorrido del builder por WhatsApp de verdad, el **2026-11-19 entre las 22:03 y las 22:08** (Córdoba; `01:03`–`01:08Z` del 20 en los eventos), conversación `ef14a448`. La 001 ya hace que el turno se saque, se consulte y se cancele: lo que este recorrido midió no es si el sistema hace lo que tiene que hacer, sino **cuánto le cuesta al cliente conseguirlo**. El recorrido completo, con horas y argumentos, está en el anexo.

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

## 4. Requisitos funcionales

Notación EARS en español: *ubicuo* ("El sistema deberá…"), *evento* ("Cuando…"), *estado* ("Mientras…"), *no deseado* ("Si…, entonces…").

### RF-1 Avisar que no se puede ir es pedir cancelar o mover

- RF-1.1 Cuando el cliente con un turno vigente exprese que no va a poder ir —*"se me complicó"*, *"no voy a llegar"*, *"no puedo"*—, el sistema deberá entenderlo como la intención de **cancelar o mover** ese turno, y no como una consulta.
- RF-1.2 La respuesta a ese mensaje deberá ofrecer las dos salidas —cancelar o cambiar de horario— en un solo mensaje, con la penalidad que corresponda informada de antemano (001, RF-5.2).
- RF-1.3 Si el sistema no puede distinguir entre cancelar y mover, entonces deberá preguntar **cuál de las dos**, y nunca contestar con el detalle del turno como si le hubieran preguntado qué turno tiene.

*Lo medido.* `22:03:00` y `22:03:11` → `consultar_turno → TURNO_ACTIVO` las dos veces. El cliente había dicho que no iba y que se le había complicado; el agente le recitó el turno que tenía. Dos veces.

### RF-2 Una decisión, una confirmación

- RF-2.1 Mientras el cliente ya haya aceptado explícitamente cambiar su turno por otro, el sistema **no** deberá volver a pedirle que confirme la cancelación del turno viejo: la cancelación es parte del cambio que ya autorizó.
- RF-2.2 **Excepción, y no es negociable:** si cancelar ese turno tiene penalidad (001, RF-5.2), entonces la confirmación se mantiene y el monto se informa antes, porque ahí el cliente no está confirmando una cancelación sino un cargo. Sin penalidad, la confirmación no protege nada.
- RF-2.3 El resumen del turno nuevo antes de tomarlo (001, RF-3.2) **se mantiene**: es la única pantalla donde el cliente ve día, hora, precio y política juntos, y es la que evita el turno equivocado.
- RF-2.4 El sistema deberá cerrar el círculo del cambio ofreciendo el turno nuevo en el mismo mensaje en que avisa que canceló el viejo. Esto ya funciona y no hay que romperlo.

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

*Estado.* Es la regla de **T52m**, ya implementada en la 001: `sinRepetir` en `compose.ts` prefija el texto repetido con *"Te decía:"*. **Queda por confirmar si estaba desplegada en el momento de este recorrido**: los dos `consultar_turno` de las `22:03` están a 11,3 s uno del otro —la ventana de la bandeja de T52h— y son el caso exacto que T52m cura, pero el historial de Redis guarda diez entradas y esas dos ya habían rotado cuando se miró. La pregunta se contesta con una sola observación: si el segundo mensaje empezaba con *"Te decía:"*, T52m funcionó y lo que falta es RF-1; si no, el servidor estaba corriendo el código viejo.

- RF-4.2 Si el prefijo de T52m aparece sobre un texto que el cliente **no** necesita volver a leer —el caso de RF-1, donde la respuesta correcta no era esa—, entonces el problema no es la repetición sino la respuesta: no se tapa con el prefijo.

## 5. Requisitos no funcionales

- RNF-1 Todo lo de la 001 sigue en pie: RNF-1 a RNF-7 de `001-turnos-mvp/spec.md`. Esta spec no relaja ninguno.
- RNF-2 **Ningún paso se saca sin medir qué pasa con la plata.** Las confirmaciones de la 001 existen por dos motivos distintos —no perder un turno por error, y no cobrarle sin avisar— y solo el primero es redundante cuando el cliente ya autorizó el cambio.
- RNF-3 El arreglo no puede depender de un renglón nuevo del system prompt sin medirlo: esta familia de problemas lleva cuatro redacciones del prompt que se filtraron o no prendieron, y la que funcionó (T52l) fue la que le **sacó** la decisión al modelo (ver `donde-poner-una-regla-del-modelo`).

## 6. Casos límite

- El cliente dice *"se me complicó"* **sin tener turno**: no hay nada que cancelar ni mover. Vale la respuesta de hoy (`SIN_TURNO`).
- El cliente dice que no puede ir y tiene turno **con penalidad**: RF-1.2 informa el monto y RF-2.2 mantiene la confirmación.
- El cliente dice que no puede ir y el turno **ya empezó**: no se puede cancelar (001, caso límite), y tampoco mover.
- El cliente acepta cambiar y después, antes de confirmar el nuevo, se arrepiente: el turno viejo ya está cancelado. Hay que decidir si se ofrece volver a tomarlo o si se le dice que el horario puede haberse ido.
- El cliente pide una hora puntual que cae **fuera de la ventana** o en un día sin atención: sigue valiendo `DIA_SIN_ATENCION` / `fuera_de_la_ventana`, que en el recorrido medido reaccionaron bien (`22:04:41`, el lunes 23).

## 7. Fuera de alcance

- Todo lo que ya está fuera de alcance en la 001 (`001-turnos-mvp/spec.md:110`), salvo lo que esta spec cite explícitamente.
- **Permitir más de un turno por cliente.** Es **T52p** en `001-turnos-mvp/tasks.md`, y cambia la spec 001. Está acá mencionada porque si un cliente pudiera tener dos turnos, el baile de cancelar-y-después-reservar de RF-2 **desaparecería** para este caso: no habría nada que cancelar. Las dos tareas se pisan y conviene decidir el orden antes de abrir tareas de esta spec.
- El turno vencido que se queda en `confirmado` (**T52q**).
- El atajo de la lista que no nombra el servicio (**T52o**).
- Recordatorios, Google Calendar, deuda y no-show: sus propias specs.
- Reprogramación como acción con reglas propias. Esta spec **no** la agrega: sigue resolviéndose como cancelar + agendar, y lo que hace es que ese camino se sienta como una sola operación.

## 8. Criterios de finalización

- Un cambio de turno sin penalidad se completa con **dos** mensajes del cliente: el pedido y la confirmación final.
- Un cliente que avisa que no va a poder ir recibe, en el primer mensaje, la opción de cancelar o mover, con la penalidad informada si corresponde. Medido sobre al menos cinco redacciones distintas del aviso.
- Una hora puntual libre se ofrece como esa hora y no como una lista.
- Un cambio **con** penalidad sigue teniendo su confirmación y su monto informado antes.
- El recorrido del anexo, repetido entero, no vuelve a pedir cuatro confirmaciones.
- El builder valida los textos nuevos con el barbero antes de cerrar la spec (igual que la 001).

## 9. Decisiones tomadas y dudas abiertas

**Tomadas**

- D1 El recorrido medido es la línea base de esta spec, y lo que reaccionó bien no se toca: *"mejor un cambio"* (`22:04:23`), *"el lunes"* leído como el 23 y contestado con `DIA_SIN_ATENCION` (`22:04:41`), y *"algo a las 4"* leído como `hora_preferida: "16:00"` (`22:05:52`). Son tres aciertos del modelo y cualquier cambio tiene que seguir pasándolos.
- D2 La confirmación de la cancelación se saca **solo** cuando no hay penalidad y el cliente ya aceptó el cambio (RF-2.1 y RF-2.2). No se saca en general.
- D3 El resumen antes de tomar el turno no se toca (RF-2.3).
- D4 Los recordatorios se renumeraron de 002 a **006** para liberar este número (decisión del builder, 2026-11-19). Ver la nota del encabezado.

**Abiertas**

- ¿T52p (más de un turno) va antes o después de RF-2? Si va antes, RF-2 cambia de forma.
- ¿Qué pasa con el cliente que acepta el cambio, se le cancela el viejo y después no confirma el nuevo? Hoy queda sin turno. Hay que decidir el texto y si se intenta recuperar el horario viejo.
- ¿Cuántas redacciones distintas del *"no voy a poder ir"* hay que cubrir para dar RF-1 por bueno? La 001 usó un conjunto de 30 mensajes como criterio; acá habría que extenderlo.
- ¿La respuesta de RF-1.2 usa botones? Serían dos opciones claras —cancelar o cambiar—, pero RNF-5 de la 001 exige que el texto diga lo mismo y que nunca sea el primer mensaje.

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
