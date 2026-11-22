# Preguntas abiertas para el barbero

Última actualización: 2026-11-21. Lo ya respondido no vive acá: está aplicado en `datos-barberia.md`, `restricciones-whatsapp.md` y las specs. Las conversaciones con el barbero las maneja el builder (brief: la relación humana queda bajo su control).

## Abiertas

**Q1. Cuenta de Google para el calendario.** *(Bloquea la spec 003.)*
Con qué cuenta de Google va a conectar el calendario, y confirmar que Fresha ya está sincronizando contra esa misma cuenta. Lo del calendario aparte llamado "Barbería" es mejor a la larga —lo prende y apaga para ver solo lo personal, y si algún día se va de la plataforma se lleva el calendario entero— pero **no se puede mientras Fresha siga prendido**: Fresha sincroniza contra un solo calendario, así que si el agente escribe en otro, Fresha no ve los turnos del agente y se los pisa. Durante la convivencia, los dos escriben en el mismo; el aparte se hace cuando Fresha se apaga. El detalle está en `datos-barberia.md`.

**Q1b. ¿Qué modo de sincronización tiene prendido en Fresha?** *(Bloquea el piloto y la spec 003.)*
Fresha tiene dos: uno que solo **trae** los eventos de Google adentro de Fresha, y el "two-way sync" que además **manda** los turnos de Fresha a Google. Solo el segundo hace que un turno del agente le bloquee el horario a Fresha; con el otro, **Fresha va a vender horarios que el agente ya vendió** y el cliente se entera cuando llega al local. Conviene mirarlo en la pantalla con él y no preguntárselo de memoria: es una casilla de configuración y nadie se acuerda cuál activó. Los dos modos, en `datos-barberia.md`.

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

## Borrador de mensaje

> Che [nombre], me quedaron seis cosas:
>
> 1. ¿Con qué cuenta de Google tenés el calendario, y Fresha ya te tira los turnos a esa misma cuenta? Y hay una cosa que necesito mirar con vos en la pantalla de Fresha: en la configuración del calendario hay una sincronización "de ida y vuelta" (two-way). Si está prendida, los turnos que dé el bot le bloquean el horario a Fresha y no se pisan nunca; si está la otra, Fresha te puede vender un horario que el bot ya dio y el cliente se entera cuando llega. Son dos clics, pero mejor verlo juntos.
> 2. Cuando alguien te cancela sobre la hora, ¿le cobrás el 50 % en serio o lo dejás pasar? Te lo pregunto porque el bot se lo va a avisar a cada cliente cuando saque turno, y si en la práctica no lo cobrás mejor no decirlo.
> 3. ¿Cuántos turnos hacés por día más o menos? ¿Y cuál es el peor momento de la semana?
> 4. El corte+barba lo tenías en 45 min y lo pasamos a 40, así ocupa un solo turno. Pero en tu lista ese servicio termina 18:40 y el corte simple 19:20. ¿Lo querés dejar así o tomás corte+barba también a las 19:20?
> 5. ¿Se puede hacer corte y tintura en la misma visita, uno atrás del otro? Son como dos horas en total. Te lo pregunto porque si se puede, el bot lo tiene que poder ofrecer, y si no se puede tiene que saber decirlo —hoy no hace ninguna de las dos—.
> 6. Para el número nuevo del negocio necesito que compres un chip prepago —de los comunes, no un número por internet, que Meta los rechaza— y que puedas recibir un mensaje con un código una sola vez. Lo pongo a tu nombre y no al mío a propósito: ese número va a quedar agendado en el teléfono de todos tus clientes, así que tiene que ser tuyo pase lo que pase conmigo. ¿La barbería la tenés a tu nombre o por monotributo? Es para saber con qué datos la doy de alta.

## Ya resueltas

Quedan anotadas para no volver a preguntarlas. El detalle está en los documentos que se indican.

| Tema | Resolución | Dónde quedó |
| :-- | :-- | :-- |
| Número de WhatsApp del negocio | Número nuevo; conserva el suyo, que pasa a ser el de administrador. **A nombre de él**, no del builder (decisión del builder, 2026-11-03): el número es del negocio y tiene que poder irse con él | `restricciones-whatsapp.md` |
| Número de prueba de Meta | Alcanza para T52 y no para el piloto: cinco destinatarios y no se pueden borrar | `restricciones-whatsapp.md`, T52 |
| Fresha durante el piloto | Queda prendido y sincronizado al mismo calendario; el agente lo lee y no lo pisa. Que no nos pise **a nosotros** depende del modo de sincronización: es Q1b | `datos-barberia.md` |
| Cómo sincroniza Fresha con Google | Dos modos; solo el "two-way sync" manda los turnos de Fresha a Google y además importa los externos. Verificado en su centro de ayuda, 2026-11-02 | `datos-barberia.md` |
| Pausa de almuerzo | No es un horario declarado: es la ausencia de turnos entre el último de la mañana y las 14:00 | `datos-barberia.md` |
| Feriados y vacaciones | Los bloquea en Google Calendar; si el evento tiene motivo, el agente se lo comunica al cliente | spec 003 |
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
| Color por servicio en el calendario | Va, un color por servicio (decisión del builder, 2026-11-02) | `datos-barberia.md`, spec 003 |
