# Preguntas abiertas para el barbero

Última actualización: 2026-12-04. Lo ya respondido no vive acá: está aplicado en `datos-barberia.md`, `restricciones-whatsapp.md` y las specs. Las conversaciones con el barbero las maneja el builder (brief: la relación humana queda bajo su control).

## Abiertas

**Q2. ¿Cobra el 50 % en la práctica?**
Cuando le cancelan sobre la hora, ¿efectivamente cobra la mitad o lo deja pasar? Si no lo cobra nunca, el agente no debería anunciarlo como regla dura en cada confirmación: le generaría fricción con sus clientes por algo que él no aplica. Afecta al texto de RF-3.3 de la 001, no a la lógica.

**Q3. Volumen.**
Cuántos turnos maneja por día y cuál es el peor momento de la semana. No cambia ningún requisito; sirve para dimensionar el costo por conversación de WhatsApp y para saber contra qué carga probar antes de lanzar.

**Q4. Corte + barba al final del día.** *(Menor, se puede resolver después de lanzar.)*
Ahora que corte+barba ocupa un solo turno de 40 minutos, sus horarios para ese servicio terminan un bloque antes que los del corte simple (18:40 en vez de 19:20 martes/miércoles/viernes, 18:00 en vez de 18:40 los jueves). ¿Es a propósito o quedó de cuando lo tenía en 45 minutos? Si lo extiende, gana dos turnos por semana.

**Q5. El chip del número nuevo, a su nombre.** *(No bloquea código; sí el calendario del piloto.)*
Quedó decidido que el número del negocio y la cuenta de WhatsApp Business van **a nombre de él** y no del builder: sus clientes lo van a tener agendado, y si queda a nombre de otro, el día que se vaya de la plataforma lo pierde. Para eso hacen falta tres cosas suyas: que **compre un chip prepago** (no un número virtual —Meta rechaza varios rangos de VoIP—), que pueda **recibir un código de verificación una vez** en ese chip, y saber **con qué datos se da de alta el negocio** en Meta, que depende de si tiene la barbería a nombre propio o por monotributo. El trámite arranca ya y en paralelo, porque la verificación de Meta puede demorar y no depende de ninguna tarea de código.

**Q6. ¿Se pueden hacer dos servicios en una misma visita?** *(No bloquea el piloto; cambia lo que el agente puede ofrecer.)*
Salió probando por WhatsApp el 2026-11-19: el builder quiso sacar una tintura **para el mismo momento** en que ya tenía un corte. Hoy eso no existe —un cliente tiene un turno a la vez, y dos turnos simultáneos son físicamente imposibles con un solo barbero— pero lo que pedía era otra cosa: **una visita con dos servicios**, corte más tintura, 115 minutos seguidos. Es una pregunta suya y no una decisión del código: si lo hace, hay que saber qué combinaciones acepta, si el precio es la suma y si la duración es la suma o menos. Si no lo hace, el agente tiene que **decirlo**, que hoy tampoco lo dice.

**Q7. ¿Sabe que lo que escribe en un evento del calendario lo pueden leer sus clientes?** *(No bloquea el código; decide un requisito de la spec 003.)*
Estaba resuelto que si un evento bloqueado tiene motivo escrito, el agente se lo comunica al cliente que pida turno ese día. La spec 003 lo **apagó por omisión** (RF-4.2) y pide reconfirmarlo, por dos cosas que cambiaron después: con el two-way de Fresha prendido el calendario se llena de títulos *"Ocupado"* y *"Cita de Fresha"* —que no son un motivo que valga transmitir, y no hay forma confiable de distinguirlos de los que sí lo son—, y ese calendario es también su calendario personal, así que la regla tal como está escrita le manda *"Dentista"* por WhatsApp a un cliente. Lo que hay que preguntarle: si quiere que el motivo salga, y si está dispuesto a escribir esos eventos sabiendo quién los lee. El caso que la regla quería cubrir —*"cerrado por vacaciones"*— sigue siendo bueno y se puede cubrir aparte.

**Q8. ¿Qué color va con qué servicio?** *(No bloquea nada; es el único dato que le falta a RF-2.8, ya implementada.)*
El color por servicio ya está escrito en el código (C20 de la spec 003): el agente pinta cada evento con el color que tenga cargado el servicio, y **mientras no haya ninguno el evento sale con el color por omisión del calendario, que es exactamente lo que pasa hoy**. Lo que falta es suyo y no nuestro: el mapa servicio → color es un dato de barbería (principio 5), y es lo único de la pantalla de Fresha que todavía no iguala.

Google acepta **once colores** por evento. Los ids son los que van en la base; los nombres son los de la interfaz de Google —no medidos por nosotros contra el endpoint `colors`—:

| id | nombre | id | nombre |
| --: | :-- | --: | :-- |
| 1 | Lavanda | 7 | Pavo real (celeste) |
| 2 | Salvia (verde claro) | 8 | Grafito (gris) |
| 3 | Uva (violeta) | 9 | Arándano (azul) |
| 4 | Flamenco (rosa) | 10 | Albahaca (verde) |
| 5 | Banana (amarillo) | 11 | Tomate (rojo) |
| 6 | Mandarina (naranja) | | |

Son once para ocho servicios, así que entra uno por servicio y sobran tres. **Propuesta para que diga "dale" o cambie lo que quiera** —agrupada por categoría, y con los dos guiños obvios: las mechas blancas/grises en gris y las rubias en amarillo—:

| Servicio | Color propuesto | id |
| :-- | :-- | --: |
| Corte de pelo | Pavo real (celeste) | 7 |
| Corte de pelo a tijera | Arándano (azul) | 9 |
| Corte de pelo + barba | Lavanda | 1 |
| Perfilado y arreglo de barba | Albahaca (verde) | 10 |
| Afeitado de barba | Salvia (verde claro) | 2 |
| Global | Tomate (rojo) | 11 |
| Mechas blancas/grises | Grafito (gris) | 8 |
| Mechas rubias | Banana (amarillo) | 5 |

Cuando conteste, son ocho `UPDATE` sobre `Servicio.colorId` y nada más: no hace falta tocar código ni volver a desplegar. Y si carga un valor que Google no acepta, el evento se escribe **igual** y sin color, con un aviso en el log: un color mal cargado no puede costarle el evento.

**Q9. ¿Cuántos turnos por delante le parece bien que tenga un cliente?** *(No bloquea nada; el valor ya está puesto y es configurable.)*
Hasta la 002 el agente permitía **uno solo**, y no por decisión suya: era un efecto del freno que `preparar_turno` tenía puesto. RF-7 lo levantó —ahora un cliente puede tener varios— y con eso hizo falta elegir un tope, que quedó en **3** (`Barberia.maxTurnosFuturos`, A22). El 3 sale de dos cosas y ninguna es suya: que un cliente con tres cortes por delante ya es raro, y que arriba de cuatro el mensaje que se los nombra se pasa de largo. Lo que hay que preguntarle es si tres le cierra para su clientela —al que corta cada quince días y quiere dejar el mes armado le quedan cortos—, y sobre todo **si le molesta que alguien le ocupe tres lugares de la agenda a la vez**, que es el riesgo real de subirlo. Cambiarlo es una fila en la base, no código.

## Borrador de mensaje

> Che [nombre], me quedaron siete cosas:
>
> 1. Cuando alguien te cancela sobre la hora, ¿le cobrás el 50 % en serio o lo dejás pasar? Te lo pregunto porque el bot se lo va a avisar a cada cliente cuando saque turno, y si en la práctica no lo cobrás mejor no decirlo.
> 2. ¿Cuántos turnos hacés por día más o menos? ¿Y cuál es el peor momento de la semana?
> 3. El corte+barba lo tenías en 45 min y lo pasamos a 40, así ocupa un solo turno. Pero en tu lista ese servicio termina 18:40 y el corte simple 19:20. ¿Lo querés dejar así o tomás corte+barba también a las 19:20?
> 4. ¿Se puede hacer corte y tintura en la misma visita, uno atrás del otro? Son como dos horas en total. Te lo pregunto porque si se puede, el bot lo tiene que poder ofrecer, y si no se puede tiene que saber decirlo —hoy no hace ninguna de las dos—.
> 5. Para el número nuevo del negocio necesito que compres un chip prepago —de los comunes, no un número por internet, que Meta los rechaza— y que puedas recibir un mensaje con un código una sola vez. Lo pongo a tu nombre y no al mío a propósito: ese número va a quedar agendado en el teléfono de todos tus clientes, así que tiene que ser tuyo pase lo que pase conmigo. ¿La barbería la tenés a tu nombre o por monotributo? Es para saber con qué datos la doy de alta.
> 6. Una cosa del calendario: cuando bloqueás un día y le ponés un motivo —"vacaciones", "feriado"—, ¿querés que el bot se lo diga al cliente que pida turno ese día? Te lo pregunto porque es el mismo calendario donde tenés tus cosas personales, y si lo prendo, lo que escribas ahí lo va a leer el que pida turno. Por ahora lo dejé apagado: el bot dice que ese día no atendés y nada más.
> 7. El color por servicio en el Google Calendar ya está hecho, me falta que elijas los colores. Google te da once y tenés ocho servicios, así que entra uno por servicio. Te tiro una propuesta y cambiás lo que quieras: corte celeste, corte a tijera azul, corte+barba lila, perfilado verde, afeitado verde claro, tintura global rojo, mechas blancas gris y mechas rubias amarillo. Si te va, lo cargo y listo; si no, decime cuál querés para cada uno.

## Ya resueltas

Quedan anotadas para no volver a preguntarlas. El detalle está en los documentos que se indican.

| Tema | Resolución | Dónde quedó |
| :-- | :-- | :-- |
| Número de WhatsApp del negocio | Número nuevo; conserva el suyo, que pasa a ser el de administrador. **A nombre de él**, no del builder (decisión del builder, 2026-11-03): el número es del negocio y tiene que poder irse con él | `restricciones-whatsapp.md` |
| Número de prueba de Meta | Alcanza para T52 y no para el piloto: cinco destinatarios y no se pueden borrar | `restricciones-whatsapp.md`, T52 |
| Fresha durante el piloto | Queda prendido y sincronizado al mismo calendario; el agente lo lee y no lo pisa. Que no nos pise **a nosotros** lo resuelve el two-way sync, que se le activa (Q1b, contestada el 2026-11-25) | `datos-barberia.md`, spec 003 |
| Cuenta de Google del calendario | **La de la barbería**, no una del builder ni del producto: así el día que se vaya de la plataforma el calendario con todo su historial ya es suyo (Q1, contestada el 2026-11-25). Falta mirar con él **contra cuál calendario de esa cuenta** está colgado Fresha, porque el agente tiene que escribir en ese mismo | spec 003, RF-1 |
| Modo de sincronización de Fresha | Se le activa el **two-way sync**: los turnos de Fresha llegan a Google y los eventos del agente le bloquean el horario a Fresha. Es precondición del piloto y lo hace el builder con él (Q1b, contestada el 2026-11-25) | spec 003, D2 |
| Cómo sincroniza Fresha con Google | Dos modos; solo el "two-way sync" manda los turnos de Fresha a Google y además importa los externos. Verificado en su centro de ayuda, 2026-11-02 | `datos-barberia.md` |
| Pausa de almuerzo | No es un horario declarado: es la ausencia de turnos entre el último de la mañana y las 14:00 | `datos-barberia.md` |
| Feriados y vacaciones | Los bloquea en Google Calendar y el agente los respeta. La segunda mitad —que el agente comunique el motivo escrito— la **reabrió la spec 003** por privacidad: es **Q7** | spec 003, RF-4 |
| Servicios | Son ocho, no hay más categorías | `datos-barberia.md` |
| Duración de corte + barba | 40 min, un solo bloque | `datos-barberia.md` |
| Horarios por servicio y día | Se toman tal cual los declara, incluida la excepción del afeitado del sábado 15:20 | `datos-barberia.md` |
| Penalidades | 50 % por cancelar con menos de 4 h, 100 % por no presentarse | `datos-barberia.md` |
| Derivación | El agente manda el contacto del barbero y deja de responder; se levanta sola a las 12 h | spec 001 |
| Cómo le habla el barbero al agente | Desde su número personal, en lenguaje natural | spec 001b |
| WhatsApp vs. Fresha | Sin dato exacto, pero hoy responde los mensajes con un automático que manda el link de Fresha, y parte de los clientes no entra al link por desconfianza o por no entenderlo | `datos-barberia.md` |
| Cuánto paga por Fresha | USD 9 por mes | `datos-barberia.md` |
| Qué ve en el calendario de Fresha | Nombre del cliente y un color por servicio, pero eso vive adentro de Fresha: a Google Calendar exporta un bloque genérico | `datos-barberia.md` |
| Cómo se bloquea un horario hoy | Crea un turno falso en Fresha y lo pone ahí | `datos-barberia.md` |
| Qué hace Fresha con un no-show | Se lo recuerda la próxima vez que ese cliente pida turno | `datos-barberia.md` |
| Marcar los asistidos | Es lo que más le molesta de Fresha: uno por uno, todas las noches. El agente invierte el valor por omisión (RF-2.5 de la 001b) | spec 001b |
| Qué cuenta a fin de mes | Turnos realizados por servicio, ganancia por servicio y cantidad de clientes nuevos | `datos-barberia.md` |
| Por qué no usa el reporte de Fresha | No confía en los asistidos, porque la mayoría de las veces se olvida de marcarlos | `datos-barberia.md` |
| Color por servicio en el calendario | Va, un color por servicio (decisión del builder, 2026-11-02). El **código** quedó hecho el 2026-12-04 (C20); **qué color va con qué servicio sigue abierto y es Q8** | `datos-barberia.md`, spec 003 |
