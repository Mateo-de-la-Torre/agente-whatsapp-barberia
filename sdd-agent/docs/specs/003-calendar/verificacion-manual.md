# C23 — La verificación manual del calendario

El procedimiento de **C23**: los criterios de finalización de la spec 003 que **no los verifica código
nuestro**. La suite prueba contra un doble del cliente de Google; esto prueba contra Google.

Se escribió el **2026-12-05**, después de correrlo por primera vez, para que la próxima vez no se
reconstruya de memoria.

**Lo que necesitás a mano:** los dos ids de calendario. **No están en el repo a propósito** y no van
al chat: se pasan por argumento del comando. Los sacás de Google Calendar → configuración del
calendario → _Integrar calendario_ → **ID del calendario**.

## Estado

Corrido contra los **calendarios de prueba** (`Prueba agente` y `Fresha - mateo delatorre`),
compartidos con la cuenta de servicio desde el **2026-12-01**. Contra el calendario **real** del
barbero no se corrió nada todavía: eso es C22, postergado por decisión del builder el 2026-12-05.

| Prueba                                | Cubre            | Estado                                                          |
| ------------------------------------- | ---------------- | --------------------------------------------------------------- |
| Caso feliz (§1)                       | RF-2.1, prueba 5 | **pasó** el 2026-12-05 — ver la nota de abajo                   |
| A. La verificación previa             | RF-6.2, RF-6.3   | **pasó** el 2026-12-05                                          |
| B. La cancelación                     | RF-2.4           | **pasó** el 2026-12-05                                          |
| C. El bloqueo a mano (camino lento)   | RF-3.1, RF-3.4   | **pasó** el 2026-12-05                                          |
| D. El evento nuestro no ocupa         | RF-3.4, RF-6.4   | **pasó** el 2026-12-05 — 22 eventos leídos, 0 colisiones        |
| E. Los siete días de autorización     | criterio de C23  | **pasó** el 2026-12-08 — 7/7 en los dos calendarios             |
| F. Lo que ve Fresha                   | RF-1.2, RF-1.3   | **pasó** — escritura el 2026-12-05, lectura el 2026-12-07       |
| G. El nombre que llega después        | RF-2.3           | **pasó** el 2026-12-08                                          |
| H. El turno para un tercero           | RF-3.7           | **pasó** el 2026-12-07                                          |

**La nota del caso feliz:** no se corrió paso por paso, pero **B no puede dar verde sin él** — para
que un evento desaparezca, primero se tuvo que escribir. De los detalles del §1.8 se confirmaron tres
el 2026-12-05, mirando el evento del turno de las 11:20 del 11-dic: **título** `Corte de pelo —
Mateo`, **descripción** `Tel: 543415899028` y **duración real** (11:20–12:00, los 40 minutos del
servicio y no un bloque de la grilla; de paso, la conversión de zona, que en la base es 14:20 UTC).
Quedan sin mirar **los invitados** —tiene que no haber ninguno— y el color, que es el del calendario
hasta que se elija la paleta (Q8).

---

## 1. El caso feliz

### 1. Docker arriba

```
docker compose up -d
```

### 2. Probá la credencial contra el calendario de escritura

```
npm run calendario:verificar -- --calendario-de-prueba <id de escritura>
```

Tiene que dar **7 de 7 pasos OK**. Crea un evento a dos años de hoy y lo borra solo. Si esto falla,
no sigas: el problema es el permiso o la credencial, no el agente.

### 3. Cargá los ids

```
npm run calendario:ids -- --escritura <escritura> --lectura <escritura>,<el que Fresha exporta>
```

**Cuál va en cuál** (RF-1.3): en `--escritura` va el calendario que **Fresha importa** —el que se
elige en _"Which calendar to import from"_ de la pantalla de vinculación—, porque ahí nuestros
eventos le bloquean el horario a la reserva pública. En `--lectura` va **el que Fresha exporta**
(`Fresha - <cuenta>`, lo crea él solo) y también **el de escritura**, para que los bloqueos que el
barbero haga a mano ahí cuenten. El mismo calendario en los dos lados está bien: nuestros eventos van
marcados y la relectura no los cuenta como ocupación ajena.

`--lectura` **reemplaza la lista entera**, así que los dos ids van en la misma corrida. El comando
imprime cómo estaba la fila y cómo quedó. No hace falta reiniciar nada: la relectura y el espejo leen
la fila en cada ciclo.

> **Lo único que hay que mirar en Fresha.** Que el _"Which calendar to import from"_ esté apuntado al
> calendario de escritura. Es configurable y decide todo: si quedó apuntado a otro, el agente tiene
> que escribir en **ese**, o Fresha no ve ni uno de nuestros turnos y volvemos a la protección de un
> solo lado. Es la pregunta que C22 deja abierta sobre la cuenta real.

### 4. Levantá el servidor

```
npm run dev
```

Tienen que aparecer `Servidor escuchando en el puerto 3000` y
`[calendario] relectura programada: 1 barberías`. El worker del calendario corre **en este mismo
proceso** (D12), así que con esto alcanza.

Cada `sincronizacionSegundos` (120 en el piloto) sale el renglón del ciclo:

```
[calendario] <barberiaId>: N calendarios, N eventos, N instantes, N bloques borrados, N insertados, 0 colisiones
```

### 5. El túnel

```
ngrok http 3000 --url vintage-unplanned-envelope.ngrok-free.dev
```

El webhook del panel de Meta apunta ahí desde T53: no hay nada que reconfigurar mientras el dominio
sea ese.

### 6. Sacá el turno desde el teléfono

**"hola"** → saludo + la lista de servicios. Elegís el servicio, pedís día y hora (escrito o tocando
un horario), llega el resumen, **"dale"** o el botón **Confirmar**.

### 7. La consola

Al confirmar, en un segundo o dos:

```
[calendario] crear <turnoId>: evento escrito: <eventId>
```

Si dice `no se escribió nada (sin-calendario-de-escritura)`, el paso 3 no quedó.

### 8. El evento en Google

- **Título** `<Servicio> — <Nombre>`, con el nombre del que se sienta en la silla.
- **Descripción** `Tel: <número>`.
- **Duración** la **real** del servicio (40 min el corte), no los bloques de la grilla.
- **Color** el `colorId` del servicio, o el del calendario mientras la paleta no esté elegida (Q8).
- **Sin invitados** y sin mail a nadie (RF-2.7).

Y la marca, que en la interfaz no se ve:

```
npm run calendario:espiar -- --calendario <id> --dias 20
```

Tiene que decir `private  agenteBarberia=<turnoId>`.

**Esto cierra la prueba 5 del brief**, pendiente desde el arranque de la 003.

---

## 2. Las pruebas, en orden de valor

### A. La verificación previa (RF-6.2, RF-6.3)

La única que no espera un ciclo de relectura.

1. Pedí un horario y llegá **hasta el resumen**, sin confirmar.
2. Con el resumen en pantalla, **creá un evento a mano encima de ese horario**.
3. Decí "dale".

Tiene que **negar el turno** y ofrecer alternativas, y en la consola:

```
[calendario] <barberiaId>: el horario <ISO> está ocupado en el calendario y el turno no se confirma (RF-6.2). N bloques anotados.
```

Lo fino de mirar: **ninguna de las alternativas es el horario que se acaba de bloquear**. Eso es lo
que compran los bloques anotados.

### B. La cancelación (RF-2.4)

"Cancelá mi turno" → confirmás → el evento **desaparece** y la consola dice
`[calendario] borrar <turnoId>: evento borrado: <eventId>`.

### C. El bloqueo a mano, por el camino lento (RF-3.1, RF-3.4)

1. Bloqueá a mano un par de horas en un día de atención dentro de la ventana
   (`ventanaSincronizacionDias`, 15 en el piloto).
2. Esperá un ciclo (dos minutos). El renglón de la relectura muestra los `insertados`.
3. Pedí turno ese día: esos horarios **no se ofrecen**.
4. Borrá el bloqueo, esperá otro ciclo: **vuelven a ofrecerse**.

### D. El evento nuestro no se cuenta como ocupación ajena (RF-3.4, RF-6.4)

**Solo significa algo si el calendario de escritura está también en la lista de lectura** —que es lo
que deja el paso 3—: ahí la relectura lee nuestros propios eventos en cada ciclo. Si los contara, el
instante del turno saldría como ocupación ajena y `colisionesDeLaVentana` lo cruzaría contra el
`BloqueOcupado` de **ese mismo turno**: una colisión, y un aviso al barbero por un turno que el
agente escribió él mismo.

**El síntoma es la colisión, no una fila de más.** `BloqueOcupado` tiene `@@unique([barberiaId,
inicio])` y el insert usa `skipDuplicates`, así que el bloque "de calendario" sobre el instante del
turno se descarta en silencio. Y el ciclo **no puede duplicar el evento en Google**: `sincronizar`
solo llama a `listarEventos`; el único que escribe eventos es el espejo.

1. Con un turno confirmado y su evento escrito, dejá correr **un ciclo** —tiene que ser posterior a
   la escritura del evento— y leé el renglón: `eventos` **cuenta el nuestro**, pero `instantes` no
   crece por él y `colisiones` queda en **0**.
2. Confirmalo donde queda el daño:

```
docker exec barberia-postgres psql -U postgres -d barberia -c 'SELECT count(*) FROM \"ColisionCalendario\";'
```

Un turno de un bloque que se contara da **exactamente 1 colisión**, así que el 0 es la prueba.

> **Las barras invertidas son para PowerShell**, que si no se come las comillas dobles: Postgres
> recibe el nombre sin ellas, lo pasa a minúsculas y contesta
> `relation "colisioncalendario" does not exist`. Parece un problema de la base y es de comillas. En
> Git Bash van sin barras. Vale para cualquier consulta de este documento que nombre una tabla.

**La versión inequívoca.** Con otros calendarios en la lista de lectura, `instantes` nunca da 0 y hay
que hacer la cuenta a mano. Para verlo en una línea, dejá un ciclo con **solo** el de escritura
(`npm run calendario:ids -- --lectura <escritura>`): tiene que dar
`1 calendarios, N eventos, 0 instantes, 0 insertados, 0 colisiones` —leyó eventos y no bloqueó nada—.
Después se restaura la lista completa y los bloques ajenos vuelven en el ciclo siguiente, porque la
relectura borra y reinserta la ventana entera cada vez.

### E. Los siete días de autorización

El criterio de C23 que no se puede apurar, y **el reloj corre solo**. La cuenta de servicio quedó
conectada el 2026-12-01, así que el **2026-12-08** se cumplen: volvés a correr
`npm run calendario:verificar -- --calendario-de-prueba <id>` y si da 7/7 **sin que nadie haya
renovado nada**, el criterio queda cerrado. Es gratis y es la mitad de por qué D3 se midió en vez de
leerse.

**Pasó el 2026-12-08**, siete días corridos después de conectar la cuenta y sin que nadie renovara
nada: **7 de 7 en los dos calendarios**, el de escritura y el que Fresha exporta. Los siete pasos
—entrar, crear, encontrar por la marca, modificar, confirmar que el cambio quedó, borrar, confirmar
que no está— siguen funcionando igual que el primer día. Era lo esperable, porque el JWT se firma con
la clave de la cuenta de servicio en cada llamada y no hay refresh token que caduque ni pantalla de
reautorización, pero **eso era la hipótesis de D3 y ahora está medido**.

De paso quedó visto que la cuenta de servicio **también puede escribir** en el calendario que Fresha
exporta. No se escribe ahí ni conviene: Fresha no reimporta lo que exportó, así que un evento nuestro
en ese calendario sería invisible para él.

### F. Lo que ve Fresha (D2)

La que más vale, y la que la cuenta real todavía no tiene (C22).

1. Reservá algo desde Fresha → al ciclo siguiente el agente **deja de ofrecer** ese horario (eso es
   leer donde Fresha exporta).
2. Sacá un turno con el agente → **mirá la pantalla de Fresha**: tiene que verse como tiempo
   ocupado (eso es escribir donde Fresha importa).

El 2026-11-29 el segundo paso se midió contra una cuenta de prueba y dio: un evento escrito por la
cuenta de servicio apareció en Fresha como tiempo bloqueado. Fresha **no reimporta lo que exportó**,
así que no hay bucle.

**Verificado de nuevo el 2026-12-05**, ahora con un turno de verdad sacado por WhatsApp: el evento
del turno de las 11:20 del 11-dic **se ve en la pantalla de Fresha** con su título y su teléfono,
ocupando esa franja. Eso prueba de una sola vez que la cuenta de servicio escribe donde Fresha
importa y que el _"Which calendar to import from"_ de esa cuenta está apuntado al calendario de
escritura — el dato que no se puede deducir y hay que mirar.

Es la cuenta de Fresha **del builder**, no la del barbero: el mecanismo queda probado de punta a
punta, y lo que C22 agrega es hacerlo sobre la cuenta real y mirar contra cuál de sus calendarios
quedó colgado el import.

**El paso 1 pasó el 2026-12-07.** Se le pidió al agente un turno el viernes 11 cerca de las 12:00
—justo la franja que Fresha tenía tomada con un turno propio, 12:00 a 12:40— y contestó que no la
tenía, ofreciendo las 09:20, las 10:00 y las 14:00. El horario que Fresha vendió no se vende de
nuevo.

Con los dos pasos, **F queda cerrada**: el agente escribe donde Fresha importa y lee donde Fresha
exporta, y ninguno de los dos pisa al otro. Es el requisito que justifica la spec entera.

### G. El nombre que llega después (RF-2.3)

Con un cliente que **ya tiene nombre** en la base, el agente no lo pregunta y el título sale completo
desde el principio: por ese camino no se puede ver el título reescribirse. Para verlo hay dos
caminos, los dos con costo:

- Usar **otro de los cinco destinatarios** de Meta — son permanentes, no se reciclan.
- Ponerle `nombre = NULL` a una fila de `Cliente` en la base de dev. Es un `UPDATE` sobre la base del
  piloto, así que **solo si el builder lo pide**.

**Pasó el 2026-12-08** por el segundo camino: con el nombre en `NULL`, el turno se agendó en Google
**sin nombre**, y al contestarle al agente cómo se llamaba, el título del evento que ya estaba
escrito **ganó el nombre**. Es el job `actualizar` de C18 visto contra Google.

El `UPDATE` se deshizo solo por el camino normal: el agente pregunta el nombre, el cliente lo dice y
queda guardado igual que estaba. No hubo que tocar la base para volver atrás.

Con esto **los tres momentos del espejo quedaron vistos contra Google de verdad**: `crear` en el caso
feliz, `actualizar` acá y `borrar` en la cancelación.

### H. El turno para un tercero (RF-3.7)

"Es para mi hermano Benja" → el evento sale con título **`<Servicio> — Benja`** y la descripción con
`Tel: <número de quien escribió>` y `Reservó: <quien escribió>`. El título nombra al que se sienta en
la silla.

**Pasó el 2026-12-07:** `14:00 - 14:40 Corte de pelo — Benja`, `Tel: 543415899028 Reservó: Mateo`.
El teléfono es el del titular, que es a quién hay que llamar.

---

## 3. Tres cosas que muerden

- **Los turnos viejos no se escriben solos.** Un turno que ya estaba `confirmado` antes de conectar
  el calendario no aparece en Google: nada reconcilia hacia atrás. Es la deuda del barrido anotada
  desde C17. Si ya pasó, tampoco bloquea sacar uno nuevo: RF-3.5 mira los que vienen.
- **El túnel caído y el aviso de mensaje viejo.** Un mensaje que llega con más de `atrasoMaximoMin`
  (10) de atraso recibe el aviso de mensaje viejo (T52c). No es un bug: levantá ngrok y escribí
  después.
- **Los eventos de prueba de D3** (`agenteBarberia=turno-de-prueba` y `turno-de-prueba-2`) que
  quedaron en el calendario de prueba están marcados como nuestros, así que no cuentan como ocupación
  y no molestan.
