# Datos de la barbería (piloto)

Fuente: capturas de Fresha y datos del barbero, relevados por el builder entre el 2026-09-22 y el 2026-09-23. Este archivo es el borrador del documento que el barbero va a editar (spec 004); hasta que esa spec exista, es la referencia de la que se cargan los datos a mano.

## Identidad
- **Dirección:** Guayacán 2271, S2132 Funes, Santa Fe
- **Zona horaria:** America/Argentina/Cordoba (UTC−3, sin horario de verano)
- **Número de WhatsApp del negocio:** nuevo, a dar de alta. No se reutiliza el actual de la barbería (ver `restricciones-whatsapp.md`).
- **Número de administrador:** el personal del barbero, distinto del anterior.

## Servicios

### Cortes de pelo
| Servicio | Duración | Precio | Bloques |
| :-- | --: | --: | --: |
| Corte de pelo | 40 min | 17.000 ARS | 1 |
| Corte de pelo a tijera | 40 min | 17.000 ARS | 1 |
| Corte de pelo + barba | 40 min | 19.000 ARS | 1 |

### Emprolijamiento de barba
| Servicio | Duración | Precio | Bloques |
| :-- | --: | --: | --: |
| Perfilado y arreglo de barba | 30 min | 11.000 ARS | 1 |
| Afeitado de barba | 10 min | 8.000 ARS | 1 |

### Tintura
Toda tintura incluye el corte de pelo en el precio: el agente no debe sumar un corte aparte cuando el cliente pide una tintura.

| Servicio | Duración | Precio | Bloques |
| :-- | --: | --: | --: |
| Global | 1 h 15 min | 75.000 ARS | 2 |
| Mechas blancas/grises | 1 h 15 min | 60.000 ARS | 2 |
| Mechas rubias | 1 h 15 min | 60.000 ARS | 2 |

No hay más servicios que estos ocho: confirmado con el barbero.

## Horario de atención
- **Domingo y lunes:** no trabaja.
- **Martes, miércoles y viernes:** mañana hasta las 12:40, tarde desde las 14:00 hasta las 20:00.
- **Jueves:** mañana hasta las 12:00, tarde desde las 14:00 hasta las 19:20.
- **Sábado:** corrido, sin pausa, hasta las 15:20.

La pausa del mediodía no es un horario fijo declarado: surge de que no hay turnos entre el último de la mañana y las 14:00.

## Grilla de horarios
La agenda se arma en **bloques de 40 minutos** desde las 09:20, porque el corte de pelo es el servicio más pedido y dura 40. Un servicio ocupa tantos bloques enteros como necesite.

Grilla completa: 09:20 · 10:00 · 10:40 · 11:20 · 12:00 · 12:40 · 13:20 · 14:00 · 14:40 · 15:20 · 16:00 · 16:40 · 17:20 · 18:00 · 18:40 · 19:20

**Los horarios en los que se puede empezar cada servicio son un dato por servicio y por día, no un cálculo.** El barbero los declara y el sistema los respeta tal cual; así entran sus excepciones sin lógica especial. La duración en bloques se usa solo para saber qué otros horarios quedan ocupados cuando se reserva uno.

La ocupación de un servicio de 2 bloques corre **para los dos lados**: una tintura a las 10:00 ocupa también las 10:40, y a la vez un corte a las 10:00 hace desaparecer las 09:20 de las opciones de tintura, porque una tintura ahí necesitaría 09:20 y 10:00.

### Corte de pelo · Corte de pelo a tijera · Perfilado y arreglo de barba
| Día | Horarios de inicio |
| :-- | :-- |
| Martes, miércoles, viernes | 09:20 · 10:00 · 10:40 · 11:20 · 12:00 — 14:00 · 14:40 · 15:20 · 16:00 · 16:40 · 17:20 · 18:00 · 18:40 · 19:20 |
| Jueves | 09:20 · 10:00 · 10:40 · 11:20 — 14:00 · 14:40 · 15:20 · 16:00 · 16:40 · 17:20 · 18:00 · 18:40 |
| Sábado | 09:20 · 10:00 · 10:40 · 11:20 · 12:00 · 12:40 · 13:20 · 14:00 · 14:40 |

### Afeitado de barba
Igual que el anterior, más un turno extra el sábado a las 15:20: son 10 minutos y entran después del último corte.

| Día | Horarios de inicio |
| :-- | :-- |
| Martes, miércoles, viernes | 09:20 · 10:00 · 10:40 · 11:20 · 12:00 — 14:00 · 14:40 · 15:20 · 16:00 · 16:40 · 17:20 · 18:00 · 18:40 · 19:20 |
| Jueves | 09:20 · 10:00 · 10:40 · 11:20 — 14:00 · 14:40 · 15:20 · 16:00 · 16:40 · 17:20 · 18:00 · 18:40 |
| Sábado | 09:20 · 10:00 · 10:40 · 11:20 · 12:00 · 12:40 · 13:20 · 14:00 · 14:40 · 15:20 |

### Corte de pelo + barba
Ocupa **1 bloque**. En Fresha figura con 45 minutos, pero con turnos de 40 eso le comía un segundo turno entero para usar 5 minutos: se toma como 40.

Estos horarios son los que declara el barbero y se respetan tal cual. Que a la tarde terminen un bloque antes que los del corte simple no es una consecuencia de la duración, sino su preferencia: no toma corte+barba como último turno del día. Vale preguntarle más adelante si ahora que ocupa un solo bloque querría tomarlo también 19:20 (martes, miércoles y viernes) y 18:40 (jueves).

| Día | Horarios de inicio |
| :-- | :-- |
| Martes, miércoles, viernes | 09:20 · 10:00 · 10:40 · 11:20 · 12:00 — 14:00 · 14:40 · 15:20 · 16:00 · 16:40 · 17:20 · 18:00 · 18:40 |
| Jueves | 09:20 · 10:00 · 10:40 · 11:20 — 14:00 · 14:40 · 15:20 · 16:00 · 16:40 · 17:20 · 18:00 |
| Sábado | 09:20 · 10:00 · 10:40 · 11:20 · 12:00 · 12:40 · 13:20 · 14:00 · 14:40 |

### Tinturas (Global · Mechas blancas/grises · Mechas rubias)
Consistente con 2 bloques: cada lista termina exactamente un bloque antes que la del corte simple, en los dos tramos del día.

| Día | Horarios de inicio |
| :-- | :-- |
| Martes, miércoles, viernes | 09:20 · 10:00 · 10:40 · 11:20 — 14:00 · 14:40 · 15:20 · 16:00 · 16:40 · 17:20 · 18:00 · 18:40 |
| Jueves | 09:20 · 10:00 · 10:40 — 14:00 · 14:40 · 15:20 · 16:00 · 16:40 · 17:20 · 18:00 |
| Sábado | 09:20 · 10:00 · 10:40 · 11:20 · 12:00 · 12:40 · 13:20 · 14:00 |

## Política de turnos
- Cancelación sin cargo: hasta **4 horas** antes del turno.
- Cancelación con menos de 4 horas: **50 %** del precio del servicio.
- No presentarse: **100 %** del precio del servicio.
- Las deudas se saldan en persona con el barbero; sin saldar, no se dan turnos nuevos (spec 001b).

> [NECESITA ACLARACIÓN] Si el barbero efectivamente cobra el 50 % o lo deja pasar. Si no lo cobra nunca, el agente no debería anunciarlo como regla dura en cada confirmación.

## Ausencias
El barbero bloquea feriados, vacaciones y días sueltos como eventos en su Google Calendar, y el agente los respeta (spec 003). Si el evento tiene un motivo escrito, el agente se lo comunica al cliente que pida turno en esa fecha.

## Convivencia con Fresha
Durante el piloto, Fresha queda prendido en paralelo y sincronizado con Google Calendar. El agente lee lo que Fresha publica, así que un turno reservado por Fresha bloquea el horario y no se pisan. **Son dos calendarios y no uno**, y eso está medido: ver *Cómo sincroniza Fresha, medido contra una cuenta real*.

**Cómo sincroniza Fresha, exactamente —verificado en el centro de ayuda de Fresha el 2026-11-02.** Ofrece dos modos, y cuál esté prendido decide si la convivencia es segura. **Decidido el 2026-11-25: se le activa el two-way** (Q1b), así que la convivencia queda cubierta de los dos lados y es precondición del piloto, no de la spec 003.

- **"Import events to calendar"**: trae los eventos de Google adentro de Fresha como tiempo bloqueado. **No** manda los turnos de Fresha a Google.
- **"Two-way sync"**, que existe **solo con Google Calendar**: manda los turnos de Fresha a Google **y** trae los eventos externos de Google como tiempo bloqueado.

El two-way es el único que cierra el círculo en los dos sentidos: con él prendido, **el evento que el agente escribe en Google Calendar le bloquea el horario a Fresha**, así que Fresha no puede vender un turno que el agente ya vendió. Sin él la protección es de un solo lado —nosotros no pisamos a Fresha, pero Fresha nos pisa a nosotros—, y es el lado peligroso, porque de este lado el turno ya se le confirmó a un cliente. Fuente: <https://www.fresha.com/help-center/knowledge-base/calendar/208-sync-your-fresha-calendar>.

**Cuál tiene prendido no lo sabemos: es Q1b, y bloquea el piloto —no la 001.**

**Dos límites que quedan incluso con el two-way prendido.**

1. **~~Fresha sincroniza contra un calendario, no contra varios.~~ Medido el 2026-11-29: es falso, y eran dos.** Lo que importa sigue en pie pero cambia de forma: el agente tiene que **escribir en el calendario que Fresha importa** —si escribe en otro, Fresha no ve ni un turno del agente y volvemos a la protección de un solo lado— y **leer el que Fresha se crea**. Lo bueno es que el calendario de escritura **se elige** al vincular, así que no hay que resignarse al que venga. Ver *Cómo sincroniza Fresha, medido contra una cuenta real*.
2. **Latencia. Medida el 2026-11-29: las dos direcciones son inmediatas**, bastante mejor que los *"up to 15 minutes"* del centro de ayuda, que son la sincronización inicial. Igual queda la ventana de carrera: dos personas pidiendo el mismo horario en el mismo segundo, una por Fresha y una por el agente, no se ven entre sí. No se arregla con código nuestro: sigue siendo un argumento para que la convivencia sea **corta**, no para blindarla.

### Cómo sincroniza Fresha, medido contra una cuenta real el 2026-11-29 y el 30

Lo de arriba sale del centro de ayuda. Esto sale de una cuenta de Fresha de prueba del builder, vinculada en two-way a un Google de prueba, leída con la API desde la cuenta de servicio. **Donde los dos no coinciden, manda esto.**

**Son dos calendarios, no uno.** Es lo primero que se cayó:

| Dirección | Calendario |
| :-- | :-- |
| Fresha **exporta** sus turnos y bloqueos a | un calendario que **se crea él solo**, llamado `Fresha - <nombre de la cuenta>` |
| Fresha **importa** de | un calendario **que se elige** al vincular (*"Which calendar to import from"*) |

Consecuencia directa para el agente: **escribe** en el que Fresha importa —ahí sus turnos le bloquean el horario a Fresha— y **lee** el que Fresha creó. No es el mismo. Fresha **no** reimporta lo que exportó, así que no hay bucle.

**Qué publica Fresha, exactamente.** Dos títulos fijos, los dos en inglés y sin ningún dato del cliente:

- `"Fresha Appointment"` para un turno.
- `"Fresha Blocked Time"` para un rato bloqueado.

Los turnos traen en la descripción *"Please make changes to this appointment in Fresha. Any changes made here will be overwritten during the next sync"* más un link. O sea que **editar un evento de Fresha desde Google no sirve**: Fresha lo pisa en la próxima sincronización.

**Fresha firma todo lo suyo** con una propiedad privada extendida, `fresha_origin: "true"`. Eso permite separar sin ambigüedad tres grupos en un calendario: lo que escribió el agente, lo que escribió Fresha y lo que escribió el barbero a mano. No choca con la marca del agente.

**El tiempo bloqueado sale recurrente.** Un bloqueo cargado una vez volvió como **once instancias diarias**, todas con el mismo evento padre y **el mismo `iCalUID`**. Dos cosas se siguen de ahí: hay que pedir las repeticiones expandidas o se lee una sola de las once, y **el `iCalUID` no identifica una instancia**.

**Nada viene marcado como libre.** Turnos y bloqueos vuelven con `transparency` ausente —que significa ocupado— y `eventType: default`. Era el riesgo grande: si Fresha hubiera marcado sus eventos como *Libre*, el agente los habría ignorado y vendido encima.

**El calendario de Fresha declara zona `UTC`**, no la de la barbería. Los eventos de día completo hay que interpretarlos con la zona de la **barbería**; usar la del calendario los correría tres horas.

**Latencia, medida:** las dos direcciones resultaron **inmediatas** una vez vinculado. Los *"up to 15 minutes"* del centro de ayuda son la sincronización inicial, no el régimen. No elimina la ventana de carrera —dos personas pidiendo el mismo horario en el mismo segundo siguen sin verse—, pero es mucho mejor de lo que decía la documentación.

**Cancelar en Fresha borra el evento de Google.** Medido: los turnos cancelados desaparecieron del calendario. Con el reemplazo entero de la ventana que hace la sincronización, el agente devuelve esos bloques a la venta sin lógica propia.

**La protección contra Fresha es real, pero hay que decir contra quién.** Son dos caminos distintos y se midieron los dos:

- **Un cliente que reserva por el link público: no puede pisar un turno del agente.** Medido el 2026-11-30 con un evento de la cuenta de servicio de 15:00 a 15:40 y un servicio de 1 h 30: la página pública ofreció las 13:30 —que termina justo a las 15:00— y después saltó a las 15:45 —que empieza justo después de las 15:40—, sin ofrecer nada en el medio. **Los bordes del hueco coinciden exactamente con los del evento.** Este es el accidente que la convivencia podía producir, y no puede pasar.
- **El barbero, reservando a mano adentro de Fresha, sí puede superponer.** Y no es que Fresha ignore nuestro bloqueo en particular: **no impide superponer nada, ni siquiera sus propios turnos** —en la prueba quedaron dos turnos de Fresha encimados entre sí—. Es, casi con seguridad, deliberado: el que atiende el mostrador tiene que poder encajar un turno a propósito. O sea que si pisa un turno del agente, **lo está decidiendo con el bloque a la vista**, no por un agujero del sistema.

**Y lo que cierra el círculo:** un evento escrito por la cuenta de servicio en el calendario que Fresha importa **aparece en Fresha como tiempo bloqueado**. Verificado en la pantalla de Fresha el 2026-11-29. Es el criterio de finalización de la spec 003 que estaba anotado como *"no lo verifica código nuestro"*.


**La convivencia es la rampa de salida de Fresha, no el estado del piloto.** Mientras conviva, el barbero paga Fresha **más** el agente: los USD 9 no son el precio del competidor, son el presupuesto que se libera el día que lo apaga. Y la convivencia se desarma casi sola —el canal de entrada real de Fresha hoy es el automático de WhatsApp que manda el link (ver *Pendientes*, al final de este documento), y ese automático lo reemplaza el agente—: Fresha queda como libro histórico y como la web donde reserva algún cliente suelto, así que el riesgo de doble reserva baja por volumen antes que por ingeniería. Conviene darle un criterio de salida explícito —por ejemplo, dos semanas seguidas sin un solo turno entrado por Fresha— y recién ahí cobrar el producto contra los 9 dólares liberados.

**Qué ve hoy, y dónde —relevado en persona el 2026-11-02.** Fresha **tiene su propio calendario**, y ahí sí ve el nombre del cliente y un color distinto por cada servicio. Lo que **exporta** a Google Calendar es un bloque genérico —títulos medidos el 2026-11-29: **`"Fresha Appointment"`** y **`"Fresha Blocked Time"`**, no "Ocupado" ni "Cita de Fresha" como decía esta línea— con hora de inicio y fin, sin nombre, teléfono ni servicio: para saber quién viene tiene que abrir Fresha. Ahí está la diferencia a favor del agente, y conviene no exagerarla al contarla: no es que Fresha no tenga el dato, es que no lo deja en el calendario. El agente escribe el evento completo —"Corte + Barba — Carlos Pérez (+54 9 341…)"— así que la jornada detallada se ve desde Google Calendar, que es la única pantalla que el barbero abre todos los días.

**El color por servicio es lo único de esa pantalla que el agente todavía no iguala, y va —decisión del builder, 2026-11-02.** Google Calendar acepta un color por evento (`colorId`) y hay once colores para ocho servicios, así que entra uno por servicio. Se escribe en la spec 003, que es la del calendario; el mapa servicio → color es un dato de barbería como cualquier otro (principio 5), no una constante del código. **El código quedó hecho el 2026-12-04** (C20): el evento se pinta con `Servicio.colorId` y, mientras esa columna esté en null, sale con el color por omisión del calendario —lo mismo que pasa hoy—. **Qué color va con qué servicio lo elige él: es Q8 en `preguntas-barbero.md`, con una propuesta de ocho para que la confirme o la cambie.**

**Cuánto paga: USD 9 por mes.** Es el precio contra el que compite el producto.

**Cómo bloquea un horario que no puede atender: crea un turno falso** y lo pone en ese horario. Vale conocer el hábito: el equivalente en el agente es un evento en Google Calendar (spec 003), y él ya está acostumbrado a resolverlo creando algo en la agenda, no configurando nada en una pantalla de ajustes.

**El no-show se lo recuerda:** si marca que un cliente faltó, Fresha se lo muestra la próxima vez que ese cliente pida turno. El agente va más lejos (001b): registra el 100 % como deuda y no le da turno nuevo hasta que la salde.

## Lo que no le gusta de Fresha
Relevado en persona el 2026-11-02, en una charla sin intención de vender: lo nombró él, sin que se lo preguntaran.

**Marcar los asistidos a mano, todas las noches.** Al terminar la jornada tiene que marcar uno por uno los turnos a los que el cliente vino.

**Para qué los marca, y qué mira exactamente —contestado el 2026-11-02.** A fin de mes cuenta **los turnos realizados por servicio, la ganancia por servicio y la cantidad de clientes nuevos**. Fresha trae ese reporte, pero **lo hace a mano igual, y el motivo es el dolor de arriba**: no confía en los asistidos que marcó, porque la mayoría de las veces se olvida de marcarlos. O sea que el reporte de Fresha no le falla por cómo está hecho sino porque el dato que lo alimenta depende de que él se acuerde todas las noches.

Las dos cosas se cruzan con algo que el agente ya tiene decidido y conviene verlo junto: **RF-2.5 de la 001b da por cumplido todo turno cuyo horario ya pasó, y el agente nunca le pregunta si el cliente asistió** —marcar un no-show es siempre iniciativa suya—. O sea que el trabajo de todas las noches desaparece sin agregar nada: el valor por omisión es "vino" y él solo avisa las faltas. Y como los turnos cumplidos quedan en la base, el recuento de fin de mes deja de necesitar trabajo manual: lo que falta no es el dato sino quién lo muestra, y los reportes están hoy fuera de alcance de la 001b. **La contracara, que no hay que perder de vista:** una falta que el barbero no avise queda contada como turno hecho, así que el recuento es tan bueno como su hábito de avisarlas.

## Parámetros de agenda
- Ventana de reserva: desde 1 hora después del momento actual hasta 14 días adelante.
- Tiempo que una derivación queda abierta antes de levantarse sola: 12 horas.
- Intercambios sin avanzar antes de derivar (`maxRepreguntas`, RF-6.2): 10. *(La base y `prisma/seed.ts` todavía dicen 2; se corrige con T48, y hoy no lo lee nadie.)*
- Turnos futuros activos por cliente (`maxTurnosFuturos`, RF-7 de la 002): **3**. *(Era 1 hasta la 002: ese límite lo imponía el freno de `preparar_turno` y A18 lo sacó. El 3 tiene un motivo medido además del de negocio: arriba de cuatro, el molde de respaldo que nombra los turnos pasa el techo de 350 caracteres de la redacción —317 con cuatro, 387 con cinco—. Falta confirmarlo con el barbero: es Q9 en `preguntas-barbero.md`.)*

## Pendientes
Ver `preguntas-barbero.md`. Ninguno bloquea la spec 001: falta la cuenta de Google (bloquea la 003), si cobra el 50 % en la práctica (afecta un texto, no la lógica) y el volumen de turnos por día.

Dato ya relevado sobre el canal actual: hoy responde los mensajes de WhatsApp con un automático que manda el link de Fresha, y parte de los clientes (mayores, madres que llevan a un hijo) no entra al link por desconfianza o por no entenderlo. Es el argumento de venta más directo del producto.
