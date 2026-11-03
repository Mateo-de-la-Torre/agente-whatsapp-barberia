# Restricciones de la plataforma de WhatsApp

Límites que impone Meta Cloud API y que condicionan el diseño de todas las specs. No son decisiones nuestras: son las reglas de la plataforma que elegimos en el brief (Cloud API directo, sin BSP).

> Verificar precios y límites en la documentación oficial antes de cerrar el precio de la suscripción: Meta los cambia.

## 1. El número del negocio no vive en ningún teléfono
Un número registrado en Cloud API **no puede usarse en la app de WhatsApp ni en WhatsApp Business**. Deja de ser una línea de teléfono y pasa a ser una dirección en los servidores de Meta a la que le habla el backend por HTTP.

Consecuencias:
- El barbero no puede abrir ese chat ni contestar a mano desde ningún dispositivo.
- No necesita un celular ni una SIM para ese número. Hace falta una sola vez, para recibir el código de verificación del alta (SMS o llamada); después el chip es irrelevante.
- Meta ofrece WhatsApp Manager para administrar el número, las plantillas y la calidad, pero no es un cliente de chat para atender clientes.
- El barbero opera **desde su número personal**, hablándole al agente. Para *ver* las conversaciones, en cambio, está previsto Chatwoot (ver abajo): una ventana opcional, no una herramienta que tenga que aprender para trabajar.

Decisión tomada: el número del negocio es **nuevo**, no el que usa hoy la barbería, así que el barbero conserva su WhatsApp actual.

## 2. Ventana de 24 horas
Cuando un cliente le escribe al negocio se abre una ventana de 24 horas durante la cual el agente puede mandar **mensajes libres**. Pasada esa ventana, solo se pueden enviar **plantillas aprobadas previamente por Meta**: texto fijo con variables, revisado por Meta antes de poder usarse.

Consecuencias por spec:
- **001:** toda la conversación de reserva ocurre dentro de la ventana. Sin problema.
- **001 (derivación):** la tarjeta de contacto se manda en el momento, dentro de la ventana. Sin problema. Después de eso el barbero habla con el cliente desde su propio número, fuera del sistema y sin límite de ventana.
- **002 (recordatorios):** un recordatorio casi siempre cae **fuera** de la ventana, porque el cliente reservó días antes. Por lo tanto **tiene que ser una plantilla aprobada**, no un texto que el agente redacte en el momento. Las plantillas hay que diseñarlas y mandarlas a aprobar antes de poder probar la 002. Problema conocido, se resuelve al llegar a esa spec.

## 3. Costos por conversación
Meta cobra por los mensajes de plantilla (utilidad, marketing, autenticación) y no cobra las conversaciones que inicia el cliente. Los recordatorios de la 002 son plantillas de utilidad: tienen costo por mensaje.

Esto entra directo en el precio de la suscripción: cada turno confirmado genera al menos un recordatorio pagado. Hay que calcular el costo por barbería al mes antes de definir cuánto cobrarle.

## 4. Tipos de mensaje disponibles
Además de texto, la API permite mandar tarjetas de contacto, imágenes, documentos y mensajes interactivos.

- La **tarjeta de contacto** es la pieza de la derivación: el agente le pasa al cliente el contacto personal del barbero para que le escriba directo, y deja de responderle.
- Los **mensajes interactivos** solo se pueden enviar dentro de la ventana de 24 horas. Toda la conversación de reserva ocurre ahí, así que no es un problema para la 001.

### Límites de los mensajes interactivos
| Tipo | Límite | Uso en el proyecto |
| :-- | :-- | :-- |
| Botones de respuesta | 3 botones, título de 20 caracteres | Confirmar/cambiar y el sí/no de la cancelación. **No se usan para los horarios** (D18) |
| Lista | 10 filas en total, 10 secciones, título de fila 24 caracteres, descripción 72, **título de sección 24**, texto del botón 20 | Elegir servicio: 8 servicios en 3 secciones, entra justo |

**El título de sección son 24 y entra al borde —verificado el 2026-11-03.** La referencia de Meta lo dice así: *"Title of the section. Required if the message has more than one section. Max 24 characters."* Y una de las tres categorías del piloto, **"Emprolijamiento de barba", mide 24 justos**: si el barbero renombra una categoría con un carácter más, WhatsApp rechaza el mensaje entero. Lo mide un test contra la base (T42), no contra un fixture, para que el día que eso pase falle antes de salir.

Los otros cuatro límites de la fila de arriba **ya no figuran en la referencia actual de Meta**, que para `rows` solo describe los campos. Vienen de cuando se escribió este documento y coinciden con lo que publican los proveedores; el título de fila 24 además está probado en producción ajena. Se dejan como son, anotando de dónde salen: si algún día un mensaje rebota por largo, esta es la línea a revisar.

El límite de 10 filas es la razón por la que los horarios **no** pueden ofrecerse como lista: un martes tiene 14 turnos. Y desde D18 tampoco van como botones: se ofrecen de 3 a 5 en el texto del mensaje, repartidos a lo largo del día, lo que además esquiva los dos límites.

## 5. Números de teléfono
El número del negocio puede ser un fijo o un prepago; solo tiene que poder recibir el código de verificación una vez. Conviene un chip prepago propio y no un número virtual: Meta rechaza algunos rangos de VoIP.

### El número de prueba de Meta, y por qué no alcanza

Meta regala un número de prueba con la app de desarrollo. Sirve para T52 y nada más, por tres límites:

- **Cinco destinatarios, y son para siempre.** Solo se le puede escribir a números cargados a mano en la lista de la app, el tope es cinco, y **un número registrado no se puede borrar**. No es un cupo que se recicle: es una decisión de una sola vez por cada uno de los cinco.
- **El token temporal expira enseguida.** La referencia de Meta dice que *"expires quickly and is not suitable for development purposes"* y recomienda un token permanente de *system user*. Con el temporal hay que volver a pegarlo en `.env` todos los días.
- **No es el número del negocio.** Es de Meta, no se puede portar ni publicar, y con cinco destinatarios fijos no atiende a un cliente real.

> Procedencia: el tope de cinco y la imposibilidad de borrar **no figuran en la referencia actual de Meta** —la página de *get started* no los menciona— y están confirmados por varias fuentes de terceros y por el comportamiento conocido de la plataforma. Verificado el 2026-11-03. Mismo criterio que los límites de los mensajes interactivos: se anotan con su origen para que el día que algo no cierre, esta sea la línea a revisar.

### El camino al número real

El piloto con los clientes del barbero necesita un número propio verificado, que es el chip prepago del párrafo de arriba. Dos cosas que conviene tener claras antes de arrancar:

- **El trámite no depende de ninguna tarea de código** y la verificación de Meta puede demorar, así que corre en paralelo (decisión del builder, 2026-11-03). Es lo que ya recomendaba la nota de ejecución de `tasks.md`.
- **El número y la cuenta de WhatsApp Business quedan a nombre del barbero** (decisión del builder, 2026-11-03). El número es el activo más valioso del negocio —sus clientes lo van a tener agendado— y si queda a nombre del builder, el día que el barbero se vaya de la plataforma lo pierde. Eso contradiría el innegociable de que los datos son del barbero y que nada le impida irse. Transferir un número entre cuentas de WhatsApp Business después no es gratis ni instantáneo, así que se hace bien de entrada.

Una vez registrado un número real, el tope de destinatarios desaparece: el límite pasa a ser el de conversaciones iniciadas por el negocio, que es otra cosa (sección 2) y que no afecta a un agente que **siempre contesta**, nunca inicia.


## 6. Chatwoot como bandeja de visualización

Solo se puede registrar **un webhook por aplicación** en Meta, así que nuestro backend y Chatwoot no pueden recibir los mensajes los dos: uno tiene que estar adelante. Queda decidido que **el que está adelante es nuestro backend** y Chatwoot es un espejo al que se le empuja cada mensaje entrante y saliente a través de su canal de API.

**Por qué no al revés.** Si Chatwoot recibiera el webhook y nuestro backend fuera un bot suyo:

- Se pierden, muy probablemente, los **mensajes interactivos**. Toda la experiencia de la 001 —la lista de 8 servicios, los 3 botones de horarios, confirmar/cambiar, la tarjeta de contacto de la derivación— depende de tipos de mensaje de la Cloud API cuyo soporte de envío desde Chatwoot es limitado. *Verificar antes de cambiar de opinión: es el punto que decide.*
- Chatwoot entra al camino crítico, y su caída pasa a ser una violación de RNF-1 y RNF-2.
- El brief exige Cloud API directo, sin intermediario; Chatwoot adelante lo es en los hechos.

**Qué habilita.** Si el barbero contesta desde Chatwoot, ese mensaje llega por un webhook nuestro y sale hacia Meta por nuestro backend. Eso es, de hecho, **el relay que la 001b descartó**: el barbero escribe en una pantalla y el cliente lo recibe en el mismo chat de siempre, con un solo número de cara al cliente. Si se implementa, la derivación podría dejar de mandar la tarjeta de contacto y pasar a que el agente simplemente se calle mientras el barbero sigue la conversación.

**Tensión con el principio 1, asumida a conciencia.** La constitución dice que el barbero no aprende ninguna interfaz nueva. Chatwoot es una pantalla más. Se acepta porque es **opcional y de solo mirar**: su día a día sigue siendo abrir Google Calendar, y ninguna funcionalidad del agente puede depender de que él entre a Chatwoot. Si algún día algo lo exige, eso sí viola el principio.

**Dos costos reales.** Chatwoot guarda el contenido de todas las conversaciones de forma indefinida, lo que convive mal con la decisión de que en Postgres solo queden las decisiones y el texto viva 48 horas en Redis (D5) — no está mal, son datos del barbero en su herramienta, pero la historia de privacidad deja de ser uniforme. Y autogestionarlo suma Postgres, Redis y Sidekiq propios: otra cosa que se puede romper un sábado para alguien que trabaja solo.

**Alcance.** No es parte de la spec 001. Va en una spec propia, porque la 001 se recortó a propósito y Chatwoot no hace falta para que el agente funcione. Lo que queda fijado hoy es la topología.
