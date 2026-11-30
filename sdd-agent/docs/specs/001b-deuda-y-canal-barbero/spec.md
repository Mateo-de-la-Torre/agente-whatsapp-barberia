# Spec 001b — Deuda, no-show y canal del barbero

Estado: borrador · Constitución: `sdd-agent/docs/constitution.md` · Depende de: `001-turnos-mvp` (debe estar implementada y validada antes de empezar esta). **Al 2026-11-25:** la 001 está implementada —sin tareas de programación abiertas— y la parte de *validada* —el recorrido cronometrado y el visto bueno del barbero sobre los textos— pasó a `002-turnos`, sección 10. O sea que esta spec arranca cuando esas dos pruebas se hagan, y se hacen con los arreglos de la 002 puestos. **Al 2026-11-30** hereda además los dos avisos al barbero de la spec 003 (RF-7), que la 003 detecta y registra pero no puede entregar.

## 1. Contexto y objetivo
La 001 deja al cliente sacando, consultando y cancelando turnos solo. Queda un agujero: el barbero cobra el turno igual cuando alguien no se presenta, y hoy eso lo lleva de memoria. Además, cuando el agente deriva una conversación, el barbero se entera pero no tiene forma de decirle al sistema que ya la atendió.

Esta spec cierra ese circuito sin romper el principio 1 de la constitución: el barbero no aprende ninguna interfaz nueva, le habla al mismo agente por WhatsApp desde su propio número, en lenguaje natural.

**Objetivo medible:** el barbero puede marcar un no-show, dar una deuda por saldada y cerrar una derivación escribiendo un mensaje común de WhatsApp, sin abrir ninguna otra herramienta; y un cliente con deuda pendiente nunca saca un turno nuevo sin que el barbero lo sepa.

## 2. Usuarios
- **Barbero (nuevo rol activo):** su número se reconoce como administrador de su barbería. Recibe avisos y da instrucciones en lenguaje natural. No tiene panel, planilla de control ni comandos que memorizar.
- **Cliente final:** solo cambia su experiencia si tiene deuda pendiente; en ese caso el agente se lo dice y lo pone en contacto con el barbero en vez de agendar.

## 3. Historias de usuario
- HU-1 Como barbero, quiero marcar que un cliente no vino, para que quede registrado lo que me debe sin anotarlo aparte.
- HU-2 Como barbero, quiero marcar que un cliente ya me pagó lo que debía, para que vuelva a poder sacar turno.
- HU-3 Como barbero, quiero cerrar una derivación cuando ya hablé con el cliente, para que el agente vuelva a atenderlo.
- HU-4 Como barbero, quiero que el agente no le dé turno a alguien que me debe plata sin avisarme, para no enterarme cuando ya está sentado en la silla.
- HU-5 Como cliente, quiero que si tengo una deuda me lo digan con claridad y me pongan en contacto con el barbero, en vez de recibir un "no" sin explicación.

## 4. Requisitos funcionales
Misma notación EARS que la 001. Los RF de esta spec conviven con los de la 001; donde uno reemplaza a otro, se indica.

### RF-1 Reconocimiento del barbero
- RF-1.1 El sistema deberá reconocer el número configurado de cada barbería como administrador de esa barbería y tratar sus mensajes de forma distinta a los de un cliente. *(Reemplaza RF-6.7 de la 001.)*
- RF-1.2 Si un mensaje del barbero no corresponde a ninguna instrucción soportada, entonces el sistema deberá decírselo y listar en una línea qué cosas sí puede pedirle.
- RF-1.3 Si una instrucción del barbero menciona a un cliente de forma ambigua (varios clientes con el mismo nombre, nombre que no existe), entonces el sistema deberá preguntar cuál en vez de asumir.
- RF-1.4 El sistema no deberá ejecutar ninguna instrucción de administrador que llegue desde un número que no sea el del barbero de esa barbería.

### RF-2 No-show y registro de deuda
- RF-2.1 Cuando el barbero indica que un cliente no se presentó a un turno pasado, el sistema deberá marcar ese turno como no asistido, registrar como deuda pendiente el 100 % del precio del servicio y confirmárselo al barbero con el monto.
- RF-2.2 Si el turno mencionado ya está cancelado o todavía no ocurrió, entonces el sistema no deberá marcarlo como no asistido y deberá explicar por qué.
- RF-2.3 Cuando una cancelación tardía marca un turno con penalidad aplicada (RF-5.3 de la 001), el sistema deberá además registrar el 50 % correspondiente como deuda pendiente de ese cliente.
- RF-2.4 El sistema deberá acumular las deudas de un mismo cliente en un único saldo pendiente por barbería.
- RF-2.5 El sistema deberá dar por cumplido todo turno cuyo horario ya pasó y que el barbero no haya marcado como no asistido. El sistema no deberá preguntarle al barbero si el cliente asistió: marcar un no-show es siempre iniciativa suya.

### RF-3 Cliente con deuda pendiente
- RF-3.1 Si un cliente con deuda pendiente intenta sacar un turno, entonces el sistema no deberá agendarlo: deberá informarle el monto adeudado y el motivo, decirle que el barbero se va a comunicar, y derivar la conversación (RF-6 de la 001).
- RF-3.2 Cuando una conversación se deriva por deuda, el sistema deberá avisarle al barbero con nombre, número, monto adeudado y el turno que la originó.
- RF-3.3 Mientras un cliente tenga deuda pendiente, el sistema no deberá crearle turnos nuevos por ninguna vía automática.
- RF-3.4 El sistema deberá permitirle al cliente con deuda consultar su turno existente y cancelarlo; solo la creación queda bloqueada.

### RF-4 Saldar la deuda
- RF-4.1 Cuando el barbero indica que un cliente saldó su deuda, el sistema deberá dejar el saldo de ese cliente en cero, habilitarle reservas nuevas y confirmárselo al barbero.
- RF-4.2 Cuando el barbero salda la deuda de un cliente que estaba esperando turno, el sistema deberá avisarle al cliente que ya puede sacar turno.
- RF-4.3 Cuando el barbero pide darle un turno a un cliente con deuda sin saldarla, el sistema deberá pedirle que primero la dé por saldada, explicando que después lo arreglan en persona.
- RF-4.4 Si el barbero pregunta quién le debe plata, entonces el sistema deberá responder con la lista de clientes con saldo pendiente y sus montos.
- RF-4.5 Cuando el barbero decide perdonar una deuda en vez de cobrarla, el sistema deberá registrarla como saldada, igual que si la hubiera cobrado; no existe un estado distinto para deuda perdonada.

### RF-5 Cierre de derivaciones
- RF-5.1 Cuando el barbero indica que ya atendió a un cliente derivado, el sistema deberá levantar la derivación y volver a responderle a ese cliente.
- RF-5.2 El sistema deberá mantener el levantamiento automático por tiempo (RF-6.6 de la 001) como respaldo, para que una derivación nunca quede abierta para siempre.
- RF-5.3 Si el barbero pregunta qué conversaciones están derivadas, entonces el sistema deberá listarlas con nombre, número y hace cuánto esperan.

> **Relay de mensajes (fuera de alcance por ahora).** Se evaluó que el barbero le dictara mensajes al agente para que este los reenviara desde el número del negocio. Se descartó para el MVP: la derivación entrega el contacto del barbero y la conversación sigue directamente entre ellos (RF-6.3 de la 001). Queda anotado por si más adelante se quiere un solo número de cara al cliente.

### RF-6 Aviso de política al cliente
- RF-6.1 El aviso de política de la 001 (RF-3.3) deberá reflejar lo que esta spec efectivamente aplica: 50 % por cancelar pasado el límite, 100 % por no presentarse, y que no se dan turnos nuevos hasta saldar lo adeudado.

### RF-7 Avisos que hereda de la spec 003

Los dos vienen de la 003, que los **detecta y los registra** pero no los puede entregar: cuando se escribieron no existía ningún canal de salida hacia el barbero, y fuera de la ventana de 24 h de Meta hace falta una plantilla aprobada (`restricciones-whatsapp.md`, §2). Se mudaron acá el **2026-11-30** (builder) porque esta spec es la dueña del canal.

- RF-7.1 Cuando la 003 registra una **colisión** —un evento externo que cae sobre un bloque que ya tiene un turno del agente—, el sistema deberá avisarle al barbero con el día, la hora y el cliente del turno propio, y marcar ese registro como avisado. *(Entrega de RF-5.1 de la 003.)*
- RF-7.2 Cuando la 003 registra que **el calendario dejó de estar disponible** —caído, autorización revocada o vencida—, el sistema deberá avisarle al barbero en una línea. *(Entrega de RF-1.4 de la 003.)*
- RF-7.3 El sistema no deberá avisar dos veces la misma colisión, ni perder una por haber estado fuera de la ventana de 24 h cuando se detectó. Un aviso que no se pudo entregar queda pendiente y se entrega cuando se pueda.

> **Esto no le agrega un problema nuevo a esta spec, le agrega dos casos al que ya tiene.** RF-3.2 y RF-4.2 ya son avisos que salen sin que nadie haya escrito primero, así que la ventana de 24 h y la plantilla hay que resolverlas igual. Lo que cambia es que la lista de avisos salientes ahora incluye estos dos, y la plantilla —si se diseña una sola— tiene que servir para todos.

## 5. Requisitos no funcionales
- RNF-1 El barbero no necesita recordar ningún formato: las instrucciones se entienden escritas como se las diría a una persona ("Juan no vino hoy", "el de las 3 ya me pagó", "ya hablé con el señor que preguntó por el precio").
- RNF-2 Ninguna instrucción del barbero que modifique dinero o acceso (marcar no-show, saldar deuda) se ejecuta sin que el sistema la confirme de vuelta en el mismo chat, para que él vea qué entendió.
- RNF-3 El número de administrador es configuración por barbería, no una constante del sistema (constitución, principio 5).
- RNF-4 El historial de deudas (origen, monto, fecha, quién la saldó) queda registrado y es exportable por barbería (constitución, principio 6).
- RNF-5 Mismo tono que la 001 para el cliente; con el barbero, más breve y directo todavía.

## 6. Casos límite
- El barbero marca un no-show de un turno de hace semanas: se permite, pero el sistema le confirma la fecha del turno antes de registrar la deuda.
- El barbero marca dos veces el mismo no-show: la deuda se registra una sola vez.
- Un cliente con deuda escribe solo para preguntar un precio: se le responde el precio; la deuda se menciona recién si intenta agendar.
- El cliente discute el monto de la deuda: el agente no negocia, deriva al barbero.
- El barbero salda una deuda de un cliente que no tiene ninguna: el sistema lo dice y no hace nada.
- El barbero quiere sacarse un turno a sí mismo o bloquear un horario personal: fuera de alcance de este canal; se resuelve bloqueando el horario en su Google Calendar (spec 003).
- Dos clientes con el mismo nombre y ambos con deuda: aplica RF-1.3.
- El barbero manda una instrucción mientras hay una conversación derivada de ese mismo cliente: primero se ejecuta la instrucción, después se cierra la derivación si corresponde.

## 7. Fuera de alcance
- Relay de mensajes: que el barbero le dicte al agente un mensaje para que este lo reenvíe desde el número del negocio. Evaluado y descartado para el MVP.
- Cobro online de deudas o turnos: el dinero se arregla en persona.
- Pagos parciales de una deuda.
- Bloquear horarios personales del barbero desde el chat.
- Reportes o estadísticas del negocio (facturación, clientes frecuentes, huecos). **Hay un pedido real detrás, con alcance ya relevado — 2026-11-02.** El barbero hace a mano el recuento de fin de mes —turnos realizados por servicio, ganancia por servicio y clientes nuevos— y lo hace a mano **aunque Fresha traiga el reporte**, porque no confía en los asistidos: se olvida de marcarlos. RF-2.5 ataca la causa, no el síntoma: con el valor por omisión en "cumplido", olvidarse no rompe nada y el dato queda bien sin que él lo toque. Mostrarlo sigue siendo una spec aparte, todavía sin número, y las tres métricas ya están definidas. **Lo que había que resolver antes de esa spec y no en ella, ya hecho el 2026-11-02:** la ganancia por servicio necesita el precio **vigente al momento del turno**, y `Turno` no lo guardaba —habría salido de `Servicio.precio`, el precio de hoy, así que el primer aumento habría hecho mentir a todos los meses anteriores—. Se agregó `Turno.precio` (migración `20261102192522_turno_guarda_su_precio`, en tres pasos para no perder los turnos que ya existan), con el mismo argumento que el schema ya traía escrito para `googleEventId` y `recordatorioJobId`: *"se agregan ahora, con la tabla vacía, porque hacerlo después sobre turnos reales de un cliente que paga no es gratis"*. De paso, **la penalidad por cancelar tarde pasó a calcularse sobre ese precio** y no sobre el del servicio: es el que el cliente aceptó al confirmar, y es también el que se le muestra cuando consulta el turno que tiene. La cantidad de clientes nuevos ya salía sola de `Cliente.createdAt`.
- Que el barbero agende, mueva o cancele turnos de clientes desde el chat.
- Edición de servicios y precios (spec 004).
- Más de un administrador por barbería.

## 8. Criterios de finalización
- El barbero completa, en una prueba real por WhatsApp y sin instrucciones previas, estas cuatro cosas: marcar un no-show, consultar quién le debe, saldar una deuda y cerrar una derivación.
- Un cliente con deuda que intenta sacar turno termina derivado y con el barbero avisado, y puede volver a sacar turno inmediatamente después de que el barbero salde la deuda.
- Ninguna instrucción de administrador se ejecuta desde un número que no sea el del barbero (RF-1.4), verificado con un caso de prueba.
- Las deudas registradas cuadran con los turnos que las originaron: cada deuda es trazable a un turno no asistido o a una cancelación tardía.
- El builder valida con el barbero los textos que el agente le manda a él y los que le manda a un cliente con deuda.

## 9. Decisiones tomadas y dudas abiertas

**Resueltas:**
- El canal del barbero es WhatsApp desde su propio número, en lenguaje natural, sin comandos ni panel.
- **RF-2.5 quedó validado con el barbero (relevado el 2026-11-02).** Lo que más le molesta de Fresha es tener que marcar a mano, cada noche, los turnos a los que el cliente vino. El agente invierte el valor por omisión —todo turno pasado se da por cumplido y el barbero solo avisa las faltas—, así que ese trabajo desaparece sin que haya que agregar nada. Dos cosas que el relevamiento suma y conviene no perder: él marca los asistidos **para** tener el recuento de fin de mes, así que el valor por omisión tiene que ser correcto o el recuento sale mal; y la contracara es que una falta que no avise queda contada como turno hecho. Lo segundo no cambia el requisito —avisar una falta es un mensaje y marcar treinta asistencias son treinta— pero sí el texto con el que el agente le confirma un no-show tardío.
- Cliente con deuda: no se le agenda; se le avisa el monto y se lo deriva al barbero. El barbero marca la deuda como saldada, le da el turno y lo arreglan en persona.
- No-show: 100 % del precio del servicio. Cancelación tardía: 50 %. Ambos generan deuda pendiente.
- Las deudas se acumulan en un saldo único por cliente y barbería.
- Los turnos pasados se dan por cumplidos salvo que el barbero marque lo contrario; el sistema nunca le pregunta si el cliente vino (RF-2.5).
- Perdonar una deuda se registra igual que cobrarla: queda saldada, sin estado aparte (RF-4.5).

- El barbero le responde a un cliente derivado por fuera del sistema: la derivación le entrega al cliente la tarjeta de contacto del barbero y la conversación sigue entre ellos dos. El relay a través del agente se descartó para el MVP.
- Horarios personales, feriados y vacaciones: los bloquea como eventos en su Google Calendar y el agente los respeta (spec 003). No se suman instrucciones a este canal.

**Pendientes:** ninguno.
