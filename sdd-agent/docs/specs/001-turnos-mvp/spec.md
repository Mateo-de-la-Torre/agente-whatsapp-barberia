# Spec 001 — Turnos por WhatsApp (MVP)

Estado: borrador · Constitución: `sdd-agent/docs/constitution.md` · Brief: pruebas de aceptación 1, 2, 4, 6, 7, 8, 9, 10 (las 3 y 5 corresponden a las specs de recordatorios y calendario).

Alcance reducido: esta spec cubre el ciclo del **cliente** (sacar, consultar y cancelar turno) y la derivación a una persona. La deuda, el no-show y el canal del barbero se especifican en `001b-deuda-y-canal-barbero`; la edición de servicios y precios por parte del barbero, en la spec 004.

## 1. Contexto y objetivo
Hoy los clientes de la barbería reservan por una app externa y una parte le escribe al barbero por WhatsApp aparte; el barbero maneja dos canales y coordina a mano. Esta funcionalidad hace que cualquier cliente pueda sacar, consultar y cancelar un turno escribiendo en lenguaje natural al WhatsApp de la barbería, y que el barbero no tenga que responder ningún mensaje de coordinación. Todo lo que el agente no pueda resolver con certeza lo deriva a una persona (constitución, principio 3).

**Objetivo medible:** un cliente sin experiencia previa con el agente completa una reserva (servicio, día, hora y confirmación) en menos de 2 minutos desde su primer mensaje, sin instalar nada ni crear una cuenta.

## 2. Usuarios
- **Cliente final:** escribe al número de la barbería. Perfil variado: habituales, nuevos y un grupo de clientes mayores que nunca usó un asistente automático. No conoce comandos ni menús.
- **Barbero:** atiende solo. En esta spec es un destinatario pasivo: recibe avisos cuando una conversación se deriva, pero no le da instrucciones al agente (eso es la 001b). Su interacción diaria con el sistema es mirar su calendario (fuera de esta spec).

## 3. Historias de usuario
- HU-1 Como cliente, quiero pedir un turno escribiendo como le escribiría al barbero, para no tener que entrar a una app.
- HU-1b Como cliente, quiero que me respondan lo que pregunto sin que antes me pidan datos, porque si solo quiero saber un precio no tengo por qué presentarme.
- HU-2 Como cliente, quiero que me ofrezcan horarios reales y elegir uno, para no ir y venir con propuestas.
- HU-3 Como cliente, quiero ver un resumen y confirmar antes de que el turno quede agendado, para no equivocarme de día u hora.
- HU-4 Como cliente, quiero saber qué turno tengo, para no tener que acordarme.
- HU-5 Como cliente, quiero cancelar o cambiar mi turno desde el chat, y saber de antemano si me corresponde penalidad.
- HU-6 Como cliente, quiero que si mi pedido no se entiende me atienda una persona, en vez de recibir una respuesta inventada.
- HU-7 Como barbero, quiero que el sistema me avise solo cuando un cliente necesita que intervenga, para no leer conversaciones.

## 4. Requisitos funcionales
Notación EARS en español: *ubicuo* ("El sistema deberá…"), *evento* ("Cuando…"), *estado* ("Mientras…"), *no deseado* ("Si…, entonces…"). Cada RF cita las pruebas del brief que cubre.

### RF-1 Identificación del cliente
- RF-1.1 El sistema deberá atender a cualquier cliente sin conocer su nombre. Ninguna acción —consultar precios, buscar disponibilidad, agendar, consultar o cancelar un turno— puede quedar bloqueada por no tenerlo.
- RF-1.2 Cuando se confirma un turno de un cliente del que no hay nombre registrado, el sistema deberá pedírselo al final del mismo mensaje de confirmación, dejando claro que el turno ya quedó agendado.
- RF-1.3 Si el cliente no contesta el nombre, entonces el sistema no deberá insistir ni condicionar nada: el turno sigue confirmado y el barbero lo ve identificado por su número de teléfono.
- RF-1.4 Cuando el cliente responde con su nombre, el sistema deberá guardarlo asociado a su número y no volver a pedírselo en contactos posteriores.
- RF-1.5 Si un cliente registrado pide cambiar su nombre, entonces el sistema deberá actualizarlo sin exigir ningún otro dato.

### RF-2 Búsqueda de disponibilidad (brief: 2, 8, 9, 10)
- RF-2.1 Cuando el cliente expresa intención de sacar turno, el sistema deberá obtener servicio y preferencia de día/franja horaria, preguntando solo lo que falte, de a una cosa por mensaje.
- RF-2.2 Cuando el sistema necesita que el cliente elija un servicio, deberá ofrecerle la lista de servicios como mensaje interactivo, agrupada por categoría y con precio y duración en cada fila, aceptando igualmente que el cliente escriba el servicio en texto.
- RF-2.3 Cuando el sistema tiene servicio y preferencia, deberá ofrecer entre 3 y 5 horarios disponibles reales **en texto, dentro del mensaje**, que respeten los horarios configurados para ese servicio y ese día, dentro de la ventana de reserva configurada (por defecto: desde 1 hora después del momento actual hasta 14 días). El mensaje deberá nombrar el día al que corresponden en forma relativa ("hoy", "mañana", "el jueves"), porque el día más próximo con lugar puede ser el mismo día, y deberá cerrar dejando abierta la salida de pedir otro día u otro horario.
- RF-2.4 Si ninguno de los horarios ofrecidos le sirve al cliente, entonces el sistema deberá entender su pedido en texto ("¿tenés algo más temprano?", "¿y el jueves?") y ofrecer otra tanda a partir de esa preferencia. Elegir un horario también es escribirlo ("las 10", "la primera", "11 y veinte"), y el sistema deberá resolverlo contra los horarios que acaba de ofrecer.
- RF-2.5 El sistema deberá tomar los horarios de inicio válidos de cada servicio, para cada día de la semana, como dato configurado por barbería, y no deberá deducirlos de una hora de apertura y cierre. Esto permite que convivan las excepciones del barbero (un afeitado que entra después del último corte del sábado) y que la pausa del mediodía sea simplemente la ausencia de horarios en ese tramo.
- RF-2.6 Cuando se reserva un turno, el sistema deberá marcar como ocupados todos los bloques que consume la duración del servicio, en bloques del tamaño configurado por barbería (por defecto 40 minutos).
- RF-2.7 El sistema deberá descartar todo horario de inicio cuyos bloques siguientes no estén libres, no solo el bloque del horario pedido. Un corte a las 10:00 deja sin disponibilidad las 09:20 para un servicio de dos bloques, porque ese servicio necesitaría 09:20 y 10:00.
- RF-2.8 El sistema no deberá ofrecer ni aceptar un horario de inicio que no figure en la lista configurada para ese servicio y ese día.
- RF-2.9 El sistema deberá considerar ocupado todo intervalo que se solape con un turno activo, de modo que dos turnos nunca compartan tiempo (brief 2).
- RF-2.10 Si el cliente pide un horario fuera del horario de atención o un día que la barbería no abre, entonces el sistema deberá responder con el horario vigente y ofrecer alternativas dentro de él, sin proponer nada fuera de rango (brief 8).
- RF-2.11 Si el cliente pide un horario que no coincide con un bloque de la grilla, entonces el sistema deberá ofrecerle el bloque más cercano en vez de rechazar el pedido.
- RF-2.12 Si el cliente pide un horario ya ocupado, entonces el sistema deberá decirlo y ofrecer los horarios libres más cercanos a ese pedido (brief 2).
- RF-2.13 Si no hay ningún horario disponible en toda la ventana de reserva, entonces el sistema deberá comunicarlo explícitamente y derivar la conversación (brief 9, RF-6).
- RF-2.14 Si la barbería no tiene servicios cargados, entonces el sistema deberá responder que el negocio todavía no está configurado, no agendar nada y avisar al barbero (brief 10).
- RF-2.15 El sistema deberá interpretar expresiones relativas de fecha y hora en español rioplatense ("mañana a la tarde", "el sábado tipo 5", "la semana que viene") en la zona horaria de la barbería.
- RF-2.16 Cuando el pedido del cliente no fija una hora —"¿tienen turno esta semana?", "cualquier día", o directamente no dice nada—, el sistema deberá **repartir** los horarios que ofrece a lo largo del día: uno temprano, uno del mediodía y uno de la tarde, en vez de los primeros consecutivos de la grilla. Cuando el pedido sí fija día, franja u hora, deberá ofrecer los más cercanos a lo pedido.
- RF-2.17 Si el cliente pide un día que ya pasó o posterior al final de la ventana de reserva, entonces el sistema deberá decírselo nombrando en forma relativa el último día que sí puede pedir y dejando abierta la salida de elegir otra fecha. El límite deberá salir de la configuración de la barbería y no del modelo: el modelo no resuelve este caso por su cuenta ni reemplaza en silencio la fecha pedida por otra.

### RF-3 Creación del turno (brief: 1, 2)
- RF-3.1 Cuando el cliente elige un horario, el sistema deberá mostrar un resumen (servicio, día, hora, duración, precio, dirección) y pedir confirmación explícita antes de agendar, ofreciendo botones de confirmar y cambiar, y aceptando igualmente la respuesta en texto.
- RF-3.2 Cuando el cliente confirma, el sistema deberá registrar el turno como confirmado y enviar la confirmación al cliente en menos de 3 minutos desde el mensaje de confirmación (brief 1; la parte de calendario de esa prueba queda para la spec correspondiente).
- RF-3.3 Cuando el sistema envía la confirmación, deberá incluir el aviso de política vigente: hasta cuántas horas antes puede cancelar sin cargo (por defecto 4), que cancelar después de ese límite tiene una penalidad del 50 % del servicio, y que no presentarse obliga a abonar el turno completo. *(El registro y el cobro efectivo de esa deuda se especifican en la 001b; acá el aviso es solo el texto de la política.)*
- RF-3.4 Si el horario elegido dejó de estar libre entre la oferta y la confirmación, entonces el sistema no deberá agendar y deberá ofrecer alternativas (brief 2).
- RF-3.5 Si el cliente ya tiene un turno futuro activo, entonces el sistema deberá informárselo y ofrecer cambiarlo (cancelar + agendar) en vez de crear un segundo turno. **→ Este límite lo levanta la spec 002 el 2026-12-25** (RF-7, tarea A24; migrado el 2026-11-21 y decidido entonces que *"la 001 se cierra con su límite escrito"*): el cliente puede tener más de un turno futuro, cuántos lo decide cada barbería (`Barberia.maxTurnosFuturos`, A22) y pedir otro teniendo uno **prepara el segundo** en vez de preguntarle si cambia el primero. Lo que sigue vigente de este renglón es la primera mitad —**informárselo**—: el resumen le dice cuáles tiene, y cancelar con varios pregunta de cuál habla antes de borrar nada (002, RF-7.3 y RF-7.4).
- RF-3.6 Si el cliente no confirma ni rechaza, entonces el sistema deberá mantener la propuesta abierta sin agendar; nada se crea sin confirmación.
- RF-3.7 Cuando el cliente pide el turno para otra persona, el sistema deberá agendarlo a nombre de quien escribe e incluir el nombre del tercero en el resumen y en el registro del turno.

### RF-4 Consulta del turno
- RF-4.1 Cuando el cliente pregunta por su turno, el sistema deberá responder con servicio, día y hora de su turno futuro activo.
- RF-4.2 Si el cliente no tiene turno futuro activo, entonces el sistema deberá decirlo y ofrecer sacar uno.

### RF-5 Cancelación y penalidad (brief: 4)
- RF-5.1 Cuando el cliente pide cancelar con anticipación igual o mayor a la configurada (por defecto 4 horas), el sistema deberá pedir confirmación, cancelar sin cargo y liberar el horario.
- RF-5.2 Cuando el cliente pide cancelar con menos anticipación que la configurada, el sistema deberá advertir antes de cancelar que corresponde una penalidad del 50 % del precio del servicio, indicar el monto, y cancelar solo si el cliente confirma.
- RF-5.3 Cuando se confirma una cancelación tardía, el sistema deberá marcar ese turno con penalidad aplicada e incluir el monto del 50 % en la respuesta, sin intervención del barbero (brief 4).
- RF-5.4 Cuando el cliente pide cambiar día u hora, el sistema deberá tratarlo como cancelación (con la misma política de anticipación) seguida de una nueva reserva, informando al cliente si la cancelación implica penalidad antes de proceder.

### RF-6 Derivación a humano (brief: 6, 7)
- RF-6.1 Cuando el cliente pide explícitamente hablar con el barbero, o plantea una queja que necesita una respuesta del barbero —un reclamo por un trabajo hecho, por plata, o cualquier cosa que el agente no pueda resolver con sus herramientas—, el sistema no deberá ejecutar ninguna acción sobre la agenda y deberá derivar la conversación de inmediato (brief 7). **Son los dos únicos motivos de derivación inmediata.**
- RF-6.1b Fuera de esos dos casos, la derivación deberá ser el último recurso. Ante un insulto o una agresión el sistema no deberá derivar ni responder en el mismo tono: deberá mantener el trato cordial, no darse por aludido y seguir intentando resolver lo que el cliente necesite. Solo deberá derivar cuando la conversación se vuelva insostenible según RF-6.2.
- RF-6.2 Si tras la cantidad configurada de intercambios (por defecto 10) el sistema sigue sin poder determinar qué quiere el cliente, o la conversación sigue sin avanzar hacia ninguna acción soportada, entonces deberá derivar la conversación en vez de seguir respondiendo. Ese contador es el **único camino automático** a la derivación: es un freno contra quien usa el agente para jugar, no un límite que un cliente conversando normalmente pueda alcanzar.
- RF-6.3 Cuando una conversación se marca como derivada, el sistema deberá enviarle al cliente la tarjeta de contacto del barbero para que le escriba directamente, y decirle en una línea que de ahí en más lo atiende él.
- RF-6.4 Cuando una conversación se marca como derivada, el sistema deberá avisarle al barbero con nombre, número y el último mensaje del cliente, aclarando que ese cliente le va a escribir y que cualquier turno suyo lo tiene que agendar él.
- RF-6.5 Mientras una conversación esté derivada, el sistema no deberá responderle nada a ese cliente.
- RF-6.6 Cuando pasa el tiempo de derivación configurado sin actividad (por defecto 12 horas), el sistema deberá levantar la derivación y volver a responder a ese cliente. *(Que el barbero la levante antes a mano es parte de la 001b.)*
- RF-6.7 El sistema deberá mapear correctamente a una acción soportada al menos el 90 % de un conjunto de mensajes de prueba en lenguaje natural, incluidos mensajes escritos por clientes mayores sin experiencia previa (brief 6).
- RF-6.8 Cuando el cliente pregunta el precio de un servicio concreto, el sistema deberá responderlo y, en el mismo mensaje, ofrecerle avanzar hacia ese turno preguntándole por el día. El servicio ya quedó determinado por la pregunta, así que no se le vuelve a pedir que lo elija, y no se le pide ningún dato antes.
- RF-6.9 Si el cliente pregunta por precios en general, sin nombrar un servicio, entonces el sistema deberá mostrarle la lista de servicios con sus precios y esperar a que elija uno.
- RF-6.10 Si el cliente no responde a esa oferta o dice que no, entonces el sistema no deberá insistir ni volver a ofrecerla en esa conversación.
- RF-6.11 El sistema deberá responder únicamente con los servicios y precios cargados. Si el cliente pide uno que no está cargado, entonces deberá decirle que ese no se hace y ofrecerle los que sí están, **sin derivar**; solo si el cliente insiste con el servicio inexistente aplicará RF-6.1b.
- RF-6.12 Si el mensaje proviene del número del barbero, entonces el sistema no deberá tratarlo como cliente ni agendarle nada: responderá que esa función todavía no está disponible. *(El tratamiento real del número del barbero es la 001b.)*

## 5. Requisitos no funcionales
- RNF-1 Tiempo de respuesta a cada mensaje del cliente: menos de 10 segundos en condiciones normales; confirmación de turno en menos de 3 minutos (brief 1).
- RNF-2 Ningún mensaje del cliente queda sin respuesta: ante un fallo interno, el sistema responde que hubo un problema y deriva (RF-6), nunca silencio.
- RNF-3 Las reglas configurables por barbería (horario de atención por día de la semana, horas de anticipación para cancelar, porcentaje de penalidad, ventana de reserva, anticipación mínima, tiempo de derivación, servicios con precio y duración, dirección, zona horaria) no están fijas en el sistema (constitución, principio 5).
- RNF-4 Tono: español rioplatense, cordial y directo, frases cortas, sin comandos que el cliente tenga que memorizar.
- RNF-5 Los botones y listas nativos de WhatsApp se usan como atajo, nunca como única vía ni como primer mensaje. Para los **horarios** no se usan en absoluto: se ofrecen en texto (RF-2.3). El cliente siempre puede escribir libremente en cualquier punto de la conversación y el sistema debe entenderlo igual; el primer mensaje del agente es siempre conversacional, porque ahí está el diferencial contra reservar por una app.
- RNF-6 Cada decisión del agente queda registrada de forma consultable y duradera para diagnosticar errores: qué función ejecutó, con qué datos, con qué resultado y cuánto tardó. El texto de la conversación se conserva solo mientras está viva y, de forma duradera, únicamente en las conversaciones que terminaron derivadas o con error. No se acumula el contenido de los chats que salieron bien: lo que hace falta para depurar es qué decidió el agente, no qué escribió el cliente.
- RNF-7 Datos del cliente (nombre, teléfono, turnos) exportables por barbería (constitución, principio 6).

## 6. Casos límite
- Mensajes de audio, imágenes o stickers: se responde que por ahora solo se atiende por texto; no se deriva.
- Varios mensajes seguidos del mismo cliente antes de que el sistema responda: se procesan en orden y se responde una sola vez con el contexto completo.
- Mensaje duplicado (mismo mensaje recibido dos veces): se procesa una sola vez.
- Cliente confirma un horario después de mucho tiempo (la propuesta quedó vieja): se vuelve a verificar disponibilidad (RF-3.4).
- Cliente pide "lo de siempre" sin historial: se pregunta el servicio.
- Cliente que confirmó un turno y nunca dio su nombre, y vuelve a sacar otro: se le vuelve a pedir al confirmar, una sola vez por turno. Nunca se insiste dentro de la misma conversación.
- Cliente cancela y vuelve a pedir el mismo horario: se permite si sigue libre.
- Cliente derivado que quería sacar turno: el agente no agenda nada y le pasa el contacto del barbero, así que ese turno lo arreglan entre ellos por fuera del sistema. El aviso al barbero se lo aclara (RF-6.4). El número del negocio no se puede usar a mano, por eso la conversación sigue en el chat personal del barbero y no en el del negocio (ver `sdd-agent/docs/restricciones-whatsapp.md`).
- Turno cuyo horario ya pasó: no se puede cancelar. Marcarlo como no asistido es parte de la 001b.
- Cambio de horario de atención con turnos ya agendados fuera del nuevo rango: los turnos existentes se respetan.

## 7. Fuera de alcance
- Deuda, no-show, bloqueo de reservas y canal del barbero como administrador (spec 001b).
- Servicios y precios editables por el barbero desde un documento (spec 004). En esta spec los carga el builder.
- Recordatorios automáticos antes del turno (spec 006).
- Espejo en Google Calendar y detección de turnos cargados a mano por el barbero (spec 003). **Nota:** durante el piloto Fresha queda prendido en paralelo y sincronizado con el mismo calendario, así que la 003 deja de ser una mejora y pasa a ser requisito para salir a producción: sin leer el calendario, un turno reservado por Fresha se pisaría con uno del agente.
- Cobro online de turnos o penalidades.
- Más de un barbero por barbería. **Más de un turno futuro por cliente salió de acá el 2026-12-25**: lo cubre la spec 002 (RF-7, tarea A24), con el tope por barbería en la base (RNF-3).
- Reprogramación como acción con reglas propias (se resuelve como cancelar + agendar).
- Mensajes proactivos de marketing o promociones.
- Idiomas distintos del español.

## 8. Criterios de finalización
- Las pruebas de aceptación 1 (sin la parte de calendario), 2, 4, 6, 7, 8, 9 y 10 del brief pasan de forma automatizada.
- Existe un conjunto de al menos 30 mensajes de prueba en lenguaje natural, con al menos 10 redactados como los escribiría un cliente mayor sin experiencia, y RF-6.5 se cumple sobre ese conjunto.
- Un recorrido completo (primer contacto → servicio → horarios → elección → confirmación) se completa en menos de 2 minutos en una prueba real con una persona que no participó del desarrollo. El nombre se pide después de confirmar y no cuenta dentro de ese tiempo. **→ Este criterio pasa a la spec 002 el 2026-11-25** (era T53; vive en `002-turnos/spec.md`, sección 10): se mide con los arreglos de esa spec puestos, porque lo que hoy se cronometraría son las esperas y las repreguntas que ella viene a sacar. El objetivo medible del encabezado **no se relaja**: sigue siendo menos de 2 minutos, lo que cambia es cuándo se mide.
- Un cliente nuevo que pregunta el precio de un corte recibe el precio y una sola pregunta ofreciéndole el turno. No se le pide ningún dato antes, y si no contesta a esa oferta, no se insiste.
- Un recorrido de cancelación tardía termina con el turno marcado con penalidad aplicada y el monto del 50 % informado al cliente.
- El builder valida los textos del agente con el barbero antes de dar la spec por cerrada. **→ Este criterio pasa a la spec 002 el 2026-11-25** (era T54; vive en `002-turnos/spec.md`, sección 10): la 002 tiene abierta la pregunta de cuánto texto prearmado sobrevive, así que el barbero lee una sola vez y sobre los textos que queden.

## 9. Decisiones tomadas y dudas abiertas

**Resueltas:**
- Penalidad: 50 % del servicio por cancelar pasado el límite de anticipación; 100 % por no presentarse. Son dos montos distintos a propósito: avisar tarde deja al barbero una chance de rellenar el hueco, no aparecer no. El brief menciona solo el 50 %; el 100 % por no-show es un agregado posterior y se implementa en la 001b.
- Límite de anticipación para cancelar sin cargo: 4 horas, confirmado, configurable por barbería.
- Fin de la derivación: se levanta sola a las 12 horas, confirmado. Consecuencia asumida: mientras el agente está fuera de ese chat, si el cliente quería un turno lo agenda el barbero a mano (ver casos límite y RF-6.2). El barbero puede levantar la derivación antes en la 001b.
- Servicios, precios, duraciones, horario de atención y dirección: relevados y registrados en `sdd-agent/docs/datos-barberia.md`.
- Turnos para terceros: se agendan a nombre de quien escribe, con el nombre del tercero en el resumen y en el registro (RF-3.7).
- El nombre se pide **después** de confirmar el turno, no al principio, y no bloquea nada. Pedirlo de entrada convierte el primer mensaje en un formulario: alguien que solo quiere saber un precio tendría que presentarse antes de que le contesten, que es justo la fricción que el producto viene a eliminar. El nombre igual importa, porque es lo que hace que el barbero vea "Corte + Barba — Carlos Pérez" en su calendario en vez de un número, así que se pide en el momento de mejor predisposición: cuando el cliente ya consiguió el turno.
- Cliente con deuda: el agente le avisa de la deuda y lo deriva al barbero para que lo arreglen entre ellos; el barbero marca la deuda como saldada y le da el turno. Se especifica en la 001b.
- Servicios y precios: el barbero los edita en un documento propio que el sistema sincroniza y valida; la base sigue siendo la fuente de verdad (constitución, principio 4). Se especifica en la spec 004.

- Hora de cierre: es el último turno que toma, no el cierre del local. Un corte que arranca 19:20 termina 20:00.
- Grilla: bloques de 40 minutos desde la apertura, porque el corte de pelo es el servicio más pedido y dura 40. Cada servicio ocupa los bloques enteros que necesite, redondeando hacia arriba (RF-2.6).

- Horarios de inicio: son un dato por servicio y por día, declarado por el barbero, no un cálculo a partir de apertura y cierre (RF-2.5). Así entran su pausa del mediodía y sus excepciones sin lógica especial. Relevados en `datos-barberia.md`.
- Servicios: son ocho, confirmado; no hay categorías que hayan quedado afuera.
- Ausencias: el barbero bloquea feriados, vacaciones y días sueltos en su Google Calendar y el agente los respeta (spec 003). Si el evento tiene motivo escrito, el agente se lo comunica al cliente que pida turno ese día.
- Derivación: el agente le manda al cliente la tarjeta de contacto del barbero y deja de responderle; la conversación sigue entre ellos dos. Se descartó el relay a través del agente para el MVP. Se deriva por pedido del cliente, por mala intención, o cuando el pedido se alarga sin converger (RF-6.2).
- Corte + barba: ocupa 1 bloque. En Fresha figura con 45 minutos, pero con turnos de 40 eso le consumía un segundo turno entero para usar 5 minutos. Los horarios de ese servicio quedan tal como los declaró el barbero, aunque a la tarde terminen un bloque antes que los del corte simple: es su preferencia, no una consecuencia de la duración.
- Ocupación de servicios de 2 bloques: corre hacia adelante y hacia atrás (RF-2.7).
- Servicio que no existe: **se ofrecen primero los que sí hay, y se deriva solo si el cliente insiste** (RF-6.11).
- Cuándo se deriva, en dos niveles **(decisión del builder, 2026-10-27)**. Inmediato en dos casos y nada más: que el cliente pida hablar con el barbero, y que haya una queja que necesite la respuesta del barbero. Todo lo demás tiene que ser casi imposible que derive: un insulto se responde con calma y se sigue resolviendo, y la derivación llega recién cuando la conversación es insostenible. El motivo es la asimetría: la derivación no se puede deshacer hasta que vence (RF-6.6) y saca al cliente del circuito, así que equivocarse hacia adentro cuesta un mensaje de más y equivocarse hacia afuera cuesta el turno. El tope de RF-6.2 sube de 2 a 10 y se reusa `maxRepreguntas` en vez de agregar un contador nuevo: a 2 lo alcanzaba un cliente conversando normal, a 10 solo llega quien está jugando con el agente, y el que de verdad no se hace entender tiene a mano el camino corto, que es pedir hablar con el barbero. Lo motivó la prueba de T40: *"para un alisado"* derivó al instante, y encima como respuesta a la pregunta que el propio agente acababa de hacer. Se implementa en T46 (la conducta) y T48 (el contador). La spec decía derivar de una, y en la prueba adversaria del 2026-10-26 el agente hizo exactamente eso: *"¿cuánto sale el alisado japonés?"* lo sacó del agente en el primer mensaje. Choca con lo que pidió el barbero —*"lo ideal sería que no se derive nunca"*— y encima le cierra la puerta a alguien que probablemente quería un corte. Un mensaje de más antes de derivar es gratis; la derivación no se puede deshacer hasta que venza. Se implementa en T46.

- El límite de la ventana lo dice el sistema, no el modelo **(decisión del builder, 2026-11-02)**. Hoy, a *"quiero un corte para el 20 de diciembre"* el modelo contesta solo con `respuesta_directa` —*"solo se reserva con hasta 14 días de anticipación… podemos agendar hasta el 16 de noviembre"*— usando los 14 días que le pasa el prompt, y el `FECHA_FUERA_DE_VENTANA` que el código ya tiene nunca corre en producción. **Lo que va:** la fecha pedida viaja igual a `buscar_disponibilidad` y el código contesta, por el mismo motivo por el que los precios no los dice el modelo de memoria (principio 5): el límite es un dato de la barbería y si el barbero cambia la ventana a 30 días el mensaje tiene que cambiar solo, sin depender de que el modelo sume bien. **No cuesta un ida y vuelta más:** el texto del ejecutor se le manda al cliente directo, sin segunda pasada por el modelo (`orchestrator.ts:188-196`), así que las dos formas son una sola llamada. En cambio sí hay que mejorar el texto, que hoy dice *"por ahora hasta el 2026-11-16"* y cierra sin ofrecer nada: el día va en palabras y el mensaje termina preguntando. **Lo que esta decisión no arregla:** en la prueba del 2026-11-02, tras tres correcciones de fecha seguidas, el modelo ignoró el *"mejor para el 20 de diciembre"* y repitió el pedido anterior, ofreciendo horarios de mañana como si fueran los de diciembre. Ese despiste es del modelo y se mide en T50 y T51; lo que lo volvió engañoso es que la oferta no dice de qué día son los horarios, que es lo que arregla T43. Se implementa en T46 (el prompt) y T43 (el texto).

**Pendientes (ver `sdd-agent/docs/datos-barberia.md`):** ninguno que bloquee esta spec. Quedan abiertos con el barbero si cobra el 50 % en la práctica y el volumen de turnos por día, que no afectan a ningún RF.
