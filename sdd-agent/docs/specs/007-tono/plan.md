# Plan técnico — Spec 007 (Tono: que el agente suene a una persona)

Estado: borrador del **2026-12-08** · Spec: `spec.md` · Planes base: `../001-turnos-mvp/plan.md` y `../003-calendar/plan.md` · Constitución: `../../constitution.md`

Este plan se puede escribir porque **la mitad de la plomería ya existe**: `ResultadoDeEjecucion.datos` viaja al historial y de ahí al `tool_result` desde **T52n**, con su lista blanca en `src/messages/datos-de-la-salida.ts`. Lo que falta es la **segunda llamada**, el **guardia** que la verifica y el **juez** que la mide.

**Dos aclaraciones de alcance, dichas antes que nada.**

1. **Esta spec no introduce ninguna "racha" nueva.** La que existe es la **racha de repreguntas** de la 001 (RF-6.2): un contador de intercambios seguidos sin avanzar que, al llegar a `Barberia.maxRepreguntas`, deriva a una persona. El ciclo de dos vueltas **la puede romper de una forma concreta y silenciosa**, y la sección 5 es el pseudocódigo del invariante que lo evita. No es un algoritmo nuevo: es uno heredado que este plan tiene que probar que sobrevive.
2. **El término *"lleva un monto"* de RF-2.1 está anulado** (spec, **D9**, 2026-12-08). La línea es **puramente estructural**: forma interactiva, afirmación de una escritura, y los dos fallos de la primera vuelta. Eso resolvió la tensión que la primera versión de este plan intentaba salvar interpretando la regla —el caso del **Anexo 3**, que necesita decir *$19.000*, ahora cae del lado del modelo sin discusión— y dejó **DT-3 sin objeto**: está marcada como anulada y no borrada, para que el registro quede. Lo que la anulación abre es el **monto de la penalidad en un mensaje sin botones**, y está en §12.

---

## 1. Estructura de módulos

Cuatro archivos nuevos y seis tocados. Una responsabilidad por archivo, como en `src/calendar/`.

### Nuevos

| Archivo | Responsabilidad | RF |
| :-- | :-- | :-- |
| `src/agent/redactor.ts` | La **segunda vuelta**: arma el pedido con los hechos y el historial, llama al modelo con su propio presupuesto de tiempo y devuelve el borrador o `null`. No decide nada y no ejecuta nada. | RF-3.1, RF-3.3, RF-7.2 |
| `src/messages/fidelidad.ts` | El **guardia**: función pura `texto × hechos → ok | rechazado(afirmaciones sin respaldo)`. Sin base, sin reloj, sin red. | RF-3.2 |
| `src/messages/linea.ts` | La **línea entre el molde y el modelo**: función pura que, dado el mensaje compuesto y sus hechos, dice si ese mensaje lo escribe el código. | RF-2.1, RF-2.2, RF-2.4, RF-2.5 |
| `src/eval/juez.ts` + `src/eval/juez.cli.ts` | El **evaluador** y su cableado. `juez.ts` es lo que se puede probar —el prompt del juez, el parseo de su veredicto, la aritmética de los tres criterios—; el `.cli.ts` es cableado, como `lote.ts` y `export/cli.ts`. | RF-6.1 a RF-6.6 |

### Tocados

| Archivo | Qué cambia | RF |
| :-- | :-- | :-- |
| `src/agent/systemPrompt.ts` | Se parte en un bloque **estático por barbería** (persona, tono, ejemplos, reglas) y uno **dinámico** (ahora, propuesta pendiente, turno ofrecido). `armarSystemPrompt` se queda como envoltorio, así que ningún test existente se rompe. | RF-1.1 a RF-1.5, RNF-4 |
| `src/messages/datos-de-la-salida.ts` | La regla de gobierno se invierte y la lista blanca gana campos **de a uno**: el valor renderizado al lado del número, el día en palabras, y los tres indicadores de la sección 2. | RF-4.1 a RF-4.5 |
| `src/conversation/orchestrator.ts` | Después de `ejecutar` y **antes** de `enviar`: la línea, la segunda vuelta, el guardia y la caída al molde. La racha **no se toca** (sección 5). | RF-3.1, RF-3.3, RF-3.5, RF-7.1 |
| `src/conversation/inbox.worker.ts` o el webhook (según dónde caiga RF-5) | El orden de escritura del historial. Se decide **después** de reproducir el caso, no antes. | RF-5.1, RF-5.2 |
| `src/messages/compose.ts` | **No se reescribe ni un texto.** Solo deja de ser el final del camino: `componer` sigue devolviendo lo mismo y pasa a ser el piso. `sinRepetir` queda detrás de la línea. | RF-2.3, RF-5.3 |
| `src/config/env.claude.ts` | Las variables de la segunda vuelta y del juez, con zod, como todo (`AGENTS.md`: nunca `process.env` suelto). | RF-7.2, RF-6.1 |

### Lo que no se toca, y es a propósito

- **`src/domain/`**: ni la aritmética de fechas ni la disponibilidad ni las políticas. `luxon` sigue viviendo solo en `src/domain/time.ts` (D8 de la 001).
- **`src/agent/tools.ts` y los ejecutores**, salvo para **entregar** más hechos. Ninguno cambia lo que decide ni lo que escribe: constitución, principio 2.
- **`prisma/schema.prisma`**: esta spec no agrega ni una columna. Nada de lo que hace necesita persistirse.
- **`src/calendar/`** y **`src/reminders/`**: ajenos.

---

## 2. Modelo de datos

Son dos documentos JSON: lo que **recibe** el modelo para redactar, y lo que **emite** el juez.

### 2.1 `HechosDeLaSalida` — lo que viaja en el `tool_result` (RF-4)

Es la evolución de `DatosDeLaLlamada`, que hoy tiene `nombre`, `servicio`, `servicios`, `turno`, `horarios`, `penalidad`, `pedida`, `alternativa` y `ultimaFecha`. Sigue siendo un `type` y no una `interface`, por el motivo técnico que ya está escrito en el archivo: tiene que poder viajar como JSON suelto hasta Redis sin un `as` en el medio.

**Lo que se agrega, campo por campo y con su motivo:**

| Campo | Tipo | Por qué entra | RF |
| :-- | :-- | :-- | :-- |
| `dia` | `string` | El día en palabras ya resuelto (*"el viernes"*, *"mañana"*), de `diaEnPalabras`. El modelo no calcula fechas. | RF-4.2 |
| `precioEnPesos` | `string` | El precio renderizado (*"$17.000"*), de `enPesos`. Entra **porque el guardia compara cadenas**: ver DT-4. | RF-4.2, RF-3.2 |
| `duracionTexto` | `string` | *"40 min"*. Mismo motivo, y es lo que vuelve verificable una duración: ver DT-4. | RF-4.2, RF-3.2 |
| `pedidaEstaLibre` | `boolean` | Si la hora que el cliente nombró está entre las ofrecidas. Es el dato que le permite decir *"sí, tengo mañana a las 16:00"* en vez de la grilla. | RF-3.4 (y RF-3 de la 002, parcial) |
| `escrituraConfirmada` | `boolean` | `true` cuando el mensaje afirma algo que **ya se escribió** en Postgres. Es un término de la línea, no un adorno: ver sección 3. | RF-2.1 |
| `penalidad.montoEnPesos` | `string` | *"$8.500"*. Entra por **D10**: sin la forma renderizada el guardia no puede verificar un *"son $8.500"*, y con el término del monto anulado (D9) el guardia es lo único que lo cuida. | RF-3.2, RF-4.2 |
| `penalidad.porcentajeTexto` | `string` | *"50 %"*. Mismo motivo y misma decisión. | RF-3.2, RF-4.2 |
| `primeraOfertaDeLaSesion` | `boolean` | Para que la redacción salude en el primer mensaje y no en el quinto. | RF-1.3 |

**Lo que sigue prohibido, sin excepción:** los `id`, el `inicio` en UTC, el `expiraEn`, cualquier teléfono, y el `DERIVADA` entero —que hoy no lleva datos a propósito, porque arrastra el teléfono personal del barbero—. La lista blanca es lo que permite que RF-4.1 invierta la regla del archivo sin abrir la puerta: la presión es para **agregar de a uno y a propósito** (RF-4.3).

#### Ejemplo — `buscar_disponibilidad`, el cliente pidió las 16:00 y están libres

```json
{
  "resultado": "ok",
  "funcion": "buscar_disponibilidad",
  "servicio": {
    "nombre": "Corte de pelo",
    "precio": 17000,
    "precioEnPesos": "$17.000",
    "duracionMin": 40,
    "duracionTexto": "40 min"
  },
  "horarios": [
    { "fecha": "2026-12-11", "dia": "el viernes", "hora": "16:00" },
    { "fecha": "2026-12-11", "dia": "el viernes", "hora": "16:40" },
    { "fecha": "2026-12-11", "dia": "el viernes", "hora": "17:20" }
  ],
  "pedida": "16:00",
  "pedidaEstaLibre": true,
  "primeraOfertaDeLaSesion": false,
  "escrituraConfirmada": false
}
```

Con eso el modelo puede escribir *"Sí, el viernes a las 16:00 lo tengo libre. ¿Te lo preparo?"* sin calcular nada, y el guardia puede verificar cada cifra: `16:00` está en `horarios[].hora`, `el viernes` está en `horarios[].dia`.

#### Ejemplo — el caso del Anexo 3, que es la prueba de fuego

```json
{
  "resultado": "ok",
  "origen": "atajo",
  "servicio": {
    "nombre": "Corte + barba",
    "precio": 19000,
    "precioEnPesos": "$19.000",
    "duracionMin": 70,
    "duracionTexto": "70 min"
  },
  "escrituraConfirmada": false
}
```

El `precio` y la `duracionMin` salen de la fila de `Servicio` —el `70` de este ejemplo es ilustrativo; el `$19.000` es el medido en el Anexo 3—. Hoy el molde contesta *"Dale, Corte + barba. ¿Qué día y a qué hora te viene bien?"* y **se come el precio**, que era el único dato que importaba en ese mensaje. Con estos hechos, el precio está disponible para la oración y verificable después (RF-4.4).

### 2.2 El registro del juez (RF-6)

Un objeto por caso evaluado. Es lo que `--json` imprime y lo que se guarda como línea base.

```json
{
  "caso": "precio-en-medio-de-la-charla",
  "situacion": "pregunta-por-el-precio",
  "lado": "modelo",
  "texto": "Dale, Corte + barba: son $19.000 y 70 min. ¿Qué día te viene bien?",
  "fidelidad": { "veredicto": "ok", "sinRespaldo": [] },
  "naturalidad": 4,
  "concision": 5,
  "veredicto": "acierto",
  "modeloQueRedacto": "claude-haiku-5-5",
  "modeloQueJuzgo": "claude-sonnet-5-5"
}
```

- `lado`: `"molde"` o `"modelo"`. Es lo que permite comparar la línea base contra la redacción **sobre el mismo caso** (RF-6.5).
- `fidelidad.veredicto`: `"ok"` o `"falla"`, nunca un número. `sinRespaldo` lista las afirmaciones que no estaban en los hechos. **Una falla de fidelidad fija `veredicto: "falla"` cualquiera sean los otros dos puntajes** (RF-6.2).
- `naturalidad` y `concision`: 1 a 5.
- `veredicto`: `"acierto"`, `"falla"` o `"no_medido"`. Las tres cubetas son las de `correr.ts` y se reusan por el mismo motivo que allá: un 429 o un timeout no son el modelo escribiendo mal, y contarlos como fallas haría que el número dependa de la conexión.

---

## 3. La línea entre el molde y el modelo (RF-2)

### El algoritmo

```
esDeterminista(mensaje, hechos, resultado):

    # 1. Forma interactiva: el mensaje lleva algo que se toca.
    #    Los tipos ya existen en mensaje.ts y no hay que inventar nada.
    si mensaje.botones  != vacio -> SI      # el "si" del cliente compromete algo
    si mensaje.lista    != vacio -> SI      # el catalogo
    si mensaje.contacto != vacio -> SI      # la tarjeta del barbero (DERIVADA)

    # 2. Afirma una escritura que ya ocurrio en Postgres.
    si hechos.escrituraConfirmada == verdadero -> SI

    # 3. La primera vuelta ya fallo: pedirle al modelo que redacte
    #    seria pedirle que arregle su propio error. Lista cerrada de dos,
    #    comentada, al estilo de PLANTILLAS en tests/agents.test.ts.
    si resultado en { ARGUMENTOS_INVALIDOS, NEGOCIO_SIN_CONFIGURAR } -> SI

    # 4. Sin hechos no hay nada que redactar.
    si hechos == indefinido -> SI

    # NO hay termino de "monto": anulado por D9. Los mensajes que
    # comprometen plata entran por el 1 (botones) o por el 2 (escritura).

    sino -> NO    # lo redacta el modelo
```

Cuatro términos: el primero se calcula de estructuras que **ya existen** —`botones`, `lista` y `contacto` viven en `mensaje.ts`—, el segundo de un booleano nuevo y whitelisteado, y los otros dos son una lista cerrada de dos códigos y el caso sin hechos. Ni un juicio semántico y ni una tabla de dieciocho códigos que alguien tenga que mantener: eso es lo que RF-2.2 pide y lo que la hace testeable.

### Por qué `CANCELADO` obliga a que sea una pregunta y no una lista

`CANCELADO` **afirma una escritura** —el turno dejó de existir en Postgres—, así que entra por el término 2 cualquiera sea la penalidad. Lo que una lista de códigos no puede expresar es el **motivo**: el día que un ejecutor nuevo afirme una escritura, la pregunta lo clasifica solo, mientras la lista lo dejaría del lado del modelo hasta que alguien se acuerde de agregarlo.

### La verificación de RF-2.2

El test **no** repite la regla. Recorre los **dieciocho códigos** que hoy resuelve `aTexto`, compone cada uno con sus fixtures, y afirma dos cosas: que ningún mensaje con `botones`, `lista`, `contacto` o `escrituraConfirmada` cae del lado del modelo, y que la cuenta de cada lado es la esperada. El día que aparezca un código diecinueve, el test lo clasifica solo; el día que alguien le agregue botones a un mensaje conversacional, el test se pone rojo. Es el patrón de C24: **se verifica, no se promete.**

---

## 4. El guardia de fidelidad (RF-3.2)

Es la pieza que sostiene el **principio 3 de la constitución**, y es código, no prompt.

```
afirmaciones(texto) -> conjunto de cadenas normalizadas
    horas      : HH:MM, y las formas que el cliente lee ("a las 16", "16 hs")
    precios    : $N.NNN
    duraciones : N min
    dias       : las formas que diaEnPalabras sabe producir
    # Todo numero que no caiga en esas cuatro formas NO se mira.
    # El guardia no adivina: solo lee lo que el sistema sabe escribir.

respaldo(hechos) -> conjunto de cadenas normalizadas
    las "hora" de horarios[], turno, alternativa, pedida
    los "precioEnPesos" de servicio, servicios[], turno
    el "montoEnPesos" y el "porcentajeTexto" de penalidad     # D10
    los "duracionTexto" de los mismos
    los "dia" de los mismos

fidelidad(texto, hechos):
    sinRespaldo = afirmaciones(texto) - respaldo(hechos)
    si sinRespaldo esta vacio -> ok
    sino -> rechazado(sinRespaldo)        # el mensaje NO sale; sale el molde
```

**Esto contesta la duda abierta de la spec** —*"¿cómo distingue el guardia un precio de un «40 min»?"*—: **no distingue por forma, distingue por respaldo.** Un *"40 min"* está bien si los hechos traen `duracionTexto: "40 min"`, y está mal si traen `"70 min"`. Lo que decide es si el sistema puede mostrar de dónde salió.

**Lo que queda sin cubrir, dicho acá:** un número en prosa que coincida con una de las cuatro formas sin ser una afirmación —*"a las 10 te espero"* cuando las 10:00 no están ofrecidas— es un **falso positivo**, y el costo es que sale el molde, que es el comportamiento de hoy. La tasa se mide sobre el corpus (RF-6.4) antes de dar la tarea por cerrada.

---

## 5. La racha de repreguntas: el invariante que esta spec no puede romper

**Qué es.** El único camino **automático** de derivación que la 001 permite (RF-6.2): un contador de intercambios seguidos que no hicieron avanzar la conversación. El tope es `Barberia.maxRepreguntas`, se lee de la base en cada vuelta —principio 5, nunca hardcodeado— y un tope inválido no deriva a nadie y avisa.

**Por qué entra en este plan.** Porque la segunda vuelta es **otra llamada al modelo que devuelve texto**, y la racha cuenta exactamente eso: `decision.tipo === 'respuesta'`. Si la redacción se implementara reentrando por el camino de la decisión, **cada función que corre bien sumaría una repregunta**, y toda conversación derivaría a una persona a los `maxRepreguntas` ciclos. Sería un bug silencioso: nada falla, el agente contesta bien, y a los pocos mensajes el cliente queda derivado.

**El invariante, en una línea: la segunda vuelta no es una decisión.** Es un paso de redacción posterior a la decisión, que ya fue clasificada y contada.

### Pseudocódigo del ciclo con la racha marcada

```
# ---- VUELTA 1: la decision. Sin cambios respecto de hoy. ----
decision = modelo.decidir(historial, systemPrompt)

si decision.tipo == 'respuesta' y decision.origen != 'atajo':
    # El atajo queda afuera (T52r): tocar una fila es la senal mas clara
    # de que el cliente entendio y eligio.
    repreguntas = contarRepregunta(conversacionId)        # +1 en Postgres
    tope        = barberia.maxRepreguntas                 # de la base, principio 5

    si no esEnteroPositivo(tope):
        avisar en el log; no derivar      # salida segura: un tope en 0
                                          # derivaria a cualquiera que diga "hola"
    sino si repreguntas >= tope:
        decision = derivar_a_humano(motivoPorInsistencia(tope))
        # "en vez de" seguir respondiendo, no "ademas de": el texto
        # del modelo no se manda.

# ---- EJECUCION: sin cambios. ----
mensaje = ejecutar(decision)           # trae resultado, texto del molde y hechos

# ---- VUELTA 2: NUEVA. No toca la racha. ----
si no esDeterminista(mensaje, mensaje.hechos, mensaje.resultado):
    borrador = redactar(mensaje.hechos, historial)   # presupuesto propio, sin reintento
    si borrador != nulo
       y fidelidad(borrador, mensaje.hechos) == ok
       y largo(borrador) <= TECHO:
        mensaje.texto = borrador
    # en cualquier otro caso queda el molde, y eso NO es una repregunta:
    # el cliente recibio una respuesta correcta.

enviar(mensaje)

# ---- DESPUES: sin cambios. ----
avanzo = decision.tipo == 'funcion' o decision.origen == 'atajo'
si avanzo:
    si mensaje.resultado == ARGUMENTOS_INVALIDOS:
        contarRepregunta(conversacionId)   # el cliente recibio una repregunta igual,
                                           # y de quien es la culpa el no lo ve
    sino si repreguntas > 0:
        reiniciarRepreguntas(conversacionId)
```

### Las tres propiedades que el test tiene que fijar

1. Una función que corre bien **y se redacta** no suma repregunta y **reinicia** la racha. (El mutante que la rompe: la segunda vuelta pasando por el camino de la decisión.)
2. Una redacción que **cae al molde** —timeout, rechazo, fidelidad rechazada— **tampoco** suma repregunta.
3. `ARGUMENTOS_INVALIDOS` sigue sumando, y su mensaje sigue siendo determinista (RF-2.4): las dos cosas a la vez, en el mismo test.

---

## 6. El ciclo de dos vueltas y el presupuesto de tiempo (RF-7)

Hoy la única llamada tiene **8 segundos** de techo y **un reintento**, contra los **10 segundos** de RNF-1 de la 001. Dos llamadas con ese presupuesto no entran.

| | Vuelta 1 (decisión) | Vuelta 2 (redacción) |
| :-- | :-- | :-- |
| Techo | se baja, y el nuevo valor sale de medir la latencia real | **estrictamente menor**, y configurable |
| Reintentos | se mantiene en 1 | **cero** (RF-7.2) |
| Si no llega | el camino de hoy: deriva sin interpretar | **sale el molde** (RF-3.3) |
| `max_tokens` | 16.000 como hoy | un techo chico: devuelve una o dos frases |

**La caída al molde es gratis y eso es lo que hace seguro todo el resto.** El molde ya está compuesto **antes** de la segunda vuelta —`componer` corre igual—, así que el camino de fallo no tiene que construir nada: descarta el borrador y manda lo que ya tenía. Nunca silencio (001, RNF-2).

**El caché de prompt** (RNF-4) es lo que vuelve la segunda llamada casi gratis, porque el bloque estático del prompt y las herramientas se releen de caché. Pero hoy **no hay `cache_control` en ninguna parte de `src/`**, y el caché tiene un mínimo de tokens para activarse. Así que la partición del prompt de la sección 1 se hace igual —sirve para RF-1 sola—, y el descuento **se mide en su propia tarea antes de contarlo** (DT-10).

---

## 7. Contrato de la CLI del juez (RF-6)

`npm run juez` → `tsx src/eval/juez.cli.ts`. Mismo patrón que `simular`, `exportar` y los tres `calendario:*`.

### Comandos

| Invocación | Qué hace |
| :-- | :-- |
| `npm run juez` | Corre el corpus completo con el **maniquí**: no toca la red y no gasta un token. Prueba la plomería. |
| `npm run juez -- --claude` | La medición de verdad. **Gasta tokens**: redacta con `claude-haiku-5-5` y juzga con `claude-sonnet-5-5` (D12). |
| `npm run juez -- --linea-base --claude` | Puntúa **los moldes de hoy** y guarda el resultado. Es RF-6.5 y es lo primero que hay que correr. |
| `npm run juez -- --comparar --claude` | Molde contra redacción sobre los mismos casos, con la diferencia por criterio. Necesita una línea base guardada. |
| `npm run juez -- --situacion <nombre>` | Solo los casos de una situación. |
| `npm run juez -- --caso <id>` | Un caso, para iterar sin pagar el corpus entero. |
| `npm run juez -- --json` | El registro de la sección 2.2, uno por línea, a `stdout`. Para scripts. |
| `npm run juez -- --guardar <ruta>` | Escribe el resultado como línea base. |

**El maniquí es el modo por omisión y los tokens se piden a mano.** Es el precedente de `npm run simular`, donde `--claude` es opt-in, y es lo que hace cumplible RNF-5 sin depender de que alguien se acuerde.

### Salidas

En modo humano, el progreso caso por caso mientras corre —porque sin eso son minutos de consola muda y no se sabe si avanza, que es lo que ya resolvió `lote.ts`— y después el reporte:

```
Corriendo 5 situaciones contra claude-haiku-5-5, juzgadas por claude-sonnet-5-5.
Esto tarda y gasta tokens.

   1/5  ok   saluda-sin-decir-que-quiere
   2/5  NO   pregunta-por-el-precio          fidelidad: "$17.000" sin respaldo
   3/5  ok   avisa-que-no-llega
   4/5  ··   pide-una-hora-que-no-existe     no medido: 429
   5/5  ok   toca-un-servicio-en-el-atajo

Fidelidad    3/4 ok, 1 falla         <- es una puerta, no un promedio
Naturalidad  4,1 de 5   (molde: 2,3)
Concision    4,6 de 5   (molde: 4,8)
No medidos   1          (1 x 429)
```

Las cinco situaciones son las de **D13**; los puntajes son de ejemplo. La fidelidad dice `3/4` y no `4/5` a propósito: se cuenta **sobre lo medido**, y el caso que se cayó con un `429` no entra en ninguna de las dos cubetas.

La fidelidad se reporta **en casos y no en promedio**, a propósito: promediar un criterio que es falla automática lo convierte en un criterio más.

### Códigos de salida

| Código | Significa | Cuándo |
| :-- | :-- | :-- |
| `0` | Corrió y **pasó** | Cero fallas de fidelidad, y el tono no bajó de la línea base |
| `1` | Corrió y **falló** | Al menos una falla de fidelidad, o naturalidad/concisión por debajo de la línea base |
| `2` | **No se pudo medir** | Sin corpus, sin clave, sin línea base para comparar, la API no contestó, o los argumentos están mal |

**Tres códigos y no dos, y es una decisión** (DT-9): la fidelidad es una puerta, y un script que no distingue *"la API no contestó"* de *"el agente inventó un precio"* o bloquea por flakiness o deja pasar una falla de fidelidad. Esto se aparta de la convención de la casa —los otros cuatro CLI usan `process.exit(1)` también para argumentos inválidos— y el motivo es ese: acá el `1` tiene que significar una sola cosa.

---

## 8. Estrategia de tests

Los tests van en `tests/` espejando `src/`, como siempre. **Primero los tests, después el código.**

| Archivo | Qué fija | RF |
| :-- | :-- | :-- |
| `tests/messages/fidelidad.test.ts` | El guardia, con tabla de texto × hechos. Incluye el **corpus de falsos positivos** —*"40 min"*, *"a las 10 te espero"*, *"el 9 de diciembre"*— y que un `duracionTexto` que no coincide **se rechaza**. Función pura: sin base y sin red. | RF-3.2 |
| `tests/messages/linea.test.ts` | Los **dieciocho códigos**, clasificados por la función y no por una lista del test. Las dos invariantes: nada con forma interactiva o escritura confirmada cae del lado del modelo; `CANCELADO` cae del lado determinista **siempre**, por la escritura y no por la penalidad. | RF-2.1, RF-2.2, RF-2.4, RF-2.5 |
| `tests/agent/redactor.test.ts` | La segunda vuelta contra un doble: timeout → `null`, rechazo → `null`, **el cliente se llama una sola vez** (cero reintentos), y qué hechos se mandaron de verdad. | RF-3.1, RF-3.3, RF-7.2 |
| `tests/conversation/orchestrator.test.ts` (+) | **Las tres propiedades de la racha** de la sección 5, el orden —línea, redacción, guardia, enviar—, y que `EventoAgente` guarda el **código** y no el texto redactado. | RF-3.5, RF-7.1, y RF-6.2 de la 001 |
| `tests/messages/datos-de-la-salida.test.ts` (+) | Que los campos nuevos viajan y que la **lista blanca sigue cerrada**: ni `id`, ni UTC, ni `expiraEn`, ni teléfonos, ni datos en `DERIVADA`. | RF-4.1 a RF-4.5 |
| `tests/agent/systemPrompt.test.ts` (+) | Que el bloque estático no contiene nada dinámico —ni la hora, ni la propuesta— porque si lo contuviera el caché nunca acertaría; y que `armarSystemPrompt` sigue devolviendo lo mismo que antes. | RF-1.1 a RF-1.5, RNF-4 |
| `tests/eval/juez.test.ts` | La aritmética de los tres criterios, **que una falla de fidelidad manda sobre los otros dos puntajes**, las tres cubetas, y el parseo de un veredicto mal formado del juez. Con un juez falso: ni un test llega a la red. | RF-6.1, RF-6.2, RF-6.6 |

**Lo que no lleva tests:** `juez.cli.ts`, por la misma razón escrita en `lote.ts` —es cableado, y lo que se puede probar vive al lado—.

### Mutantes

Se corren, se restituyen con un script y se reporta qué cayó con cada uno:

**(a)** el guardia devuelve siempre `ok`; **(b)** la línea manda un mensaje con botones al modelo; **(c)** el borrador reemplaza al molde aunque la fidelidad lo rechace; **(d)** la segunda vuelta reintenta; **(e)** la segunda vuelta pasa por el camino de la decisión —**el mutante de la racha**—; **(f)** los hechos pierden `precioEnPesos`; **(g)** el juez promedia la fidelidad en vez de tratarla como puerta; **(h)** el bloque estático del prompt se queda con la hora adentro.

### Las cinco puertas

`npm run format` y después `npm test`, `npm run typecheck`, `npm run lint`, `npm run build`, `npm run format:check`. Línea base al cerrar C24: **2297 tests en 71 archivos**.

**Ninguna corrida de la suite gasta tokens:** el agente y el juez entran por parámetro y en los tests son dobles, como ya pasa con el cliente de Google en toda la suite de la 003. Lo que gasta es el CLI con `--claude`, y se avisa antes.

---

## 9. Decisiones técnicas de este plan

| # | Decisión | Alternativa descartada | Por qué |
| :-- | :-- | :-- | :-- |
| **DT-1** | La segunda vuelta vive en `src/agent/redactor.ts`. | Agregarle un modo a `crearAgenteDeClaude`. | El contrato de `claude.client.ts` es devolver **una decisión**, y el archivo tiene escrito que *"lo que vuelve no se confía"*. Mezclar las dos cosas es justamente lo que habilita el mutante (e): un borrador que puede parecer una decisión y entrar a la racha. |
| **DT-2** | La línea se **calcula** del mensaje y los hechos. | Un `Set` de códigos deterministas. | RF-2.2. Una lista de dieciocho entradas envejece sin que nadie se entere; es la lección de C24 y de la línea de `AGENTS.md` que decía OAuth2. |
| **DT-3** | ~~*"Lleva un monto"* se lee como "compromete plata del cliente"~~ — **ANULADA el 2026-12-08** por D9 de la spec: el término del monto se cae y la línea queda puramente estructural. | — | Se deja el renglón y no se borra, para que el registro quede: este plan nació interpretando una regla que después se anuló, y la interpretación dejó de hacer falta. Lo que la anulación destapó —el monto de la penalidad en un mensaje sin botones— está en §12. |
| **DT-4** | Los hechos llevan el **valor renderizado** junto al número: `precio` + `precioEnPesos`, `duracionMin` + `duracionTexto`, `fecha` + `dia`. | Solo el número, y que el modelo formatee. | El guardia compara **cadenas**: con solo `17000`, un *"$17.000"* correcto nunca coincide y el guardia es inútil o rechaza todo. De paso cumple RF-4.2 sin que el modelo calcule, y vuelve verificable la duración. |
| **DT-5** | El guardia es una **función pura**. | Pedirle a otro modelo que verifique la redacción. | Costo y latencia en el camino del cliente (RF-7), y un verificador probabilístico no puede sostener el principio 3: la constitución pide algo **verificable**. |
| **DT-6** | El guardia **rechaza el mensaje entero** y cae al molde. | Corregir el dato malo dentro del texto. | Un texto parcheado afirma algo que nadie escribió y que ningún test cubre. El molde ya es correcto por construcción. |
| **DT-7** | Presupuesto propio y **cero reintentos** para la segunda vuelta. | Reusar los 8 s y el reintento de hoy. | No entra en los 10 s de RNF-1. Y un reintento de la redacción compra muy poco: el molde ya está listo. |
| **DT-8** | El juez corre con **maniquí por omisión** y gasta solo con `--claude`. | Que gaste siempre. | RNF-5, y el precedente de `npm run simular`. Hace que la plomería se pueda probar gratis. |
| **DT-9** | **Tres códigos de salida** en el CLI del juez. | El criterio de `lote.ts`: todo lo que no pasa es `1`. | La fidelidad es una puerta. Un CI que no separa *"no se pudo medir"* de *"falló"* bloquea por flakiness o deja pasar una falla de fidelidad. |
| **DT-10** | El caché se **mide** en su propia tarea. | Activarlo de entrada y contar con el 90 %. | RNF-4: hoy no hay `cache_control` en `src/` y el caché tiene un mínimo de tokens. El descuento es una hipótesis razonable, no un dato. |
| **DT-11** | **RF-5 primero**, antes de la redacción. | Hacer la redacción primero, que es lo vistoso. | RF-5 es precondición de RF-3: redactar sobre un historial desordenado mide el tono equivocado y lo hace con más autoridad que un molde. Y su propia condición no se relaja: primero **reproducir** con el historial a la vista. |
| **DT-12** | El `systemPrompt` se parte en estático y dinámico **aunque el caché todavía no esté medido**. | Esperar a la medición del caché. | La partición sirve para RF-1 sola: la persona y los ejemplos son estáticos por barbería, y separarlos es lo que permite leerlos sin el ruido del *ahora*. Si el caché no rinde, la partición no se tira. |

---

## 10. Orden de implementación sugerido

El orden lo fijan las dependencias, no el entusiasmo. **Las tareas se abren en `tasks.md`, que no es parte de este plan.**

1. **El juez, con maniquí.** Gratis, y es la plomería de todo lo que viene después (RF-6.1 a RF-6.3, RF-6.6).
2. **La línea base, con `--claude`.** Los moldes de hoy puntuados. Sin esto, *"mejoró el tono"* no tiene denominador (RF-6.5, D6, D7). **Gasta tokens: se avisa antes.**
3. **RF-5: el historial.** Reproducir con el historial a la vista, después arreglar (RF-5.1, RF-5.2, RF-5.3). Es DT-11.
4. **Los hechos.** La lista blanca gana sus campos, de a uno (RF-4).
5. **La línea.** Función pura y su test de los dieciocho códigos (RF-2).
6. **El guardia.** Función pura, con la tasa de falsos positivos medida sobre el corpus (RF-3.2).
7. **El redactor y el cableado.** La segunda vuelta, el presupuesto, la caída al molde (RF-3.1, RF-3.3, RF-3.5, RF-7).
8. **El prompt.** La persona y los ejemplos, medidos contra la línea base del paso 2 (RF-1).
9. **El cierre: costo y latencia** por conversación, escritos con la línea base al lado (RNF-6, RF-7.1).

El 5 y el 6 se pueden hacer en cualquier orden; el 7 necesita los dos.

---

## 11. Qué RF cubre cada parte

| RF | Dónde se cubre |
| :-- | :-- |
| RF-1.1 | §1 (`systemPrompt.ts` partido): la persona abre el **bloque estático**, porque no cambia por mensaje |
| RF-1.2 | §1: los ejemplos del builder van en el bloque estático, y §7 los mide —son lo que la naturalidad de §2.2 puntúa— |
| RF-1.3 | §2.1 `primeraOfertaDeLaSesion`, que es lo que le dice al modelo si corresponde saludar, y el criterio de **concisión** de §2.2, que lo acota |
| RF-1.4 | Con **D9** el límite perdió su apoyo estructural y **D11** lo deja en el prompt, medido por naturalidad en §7. Fuera del guardia a propósito: el emoji es tono, no fidelidad |
| RF-1.5 | §1 y §10 paso 8, medidos contra la línea base del paso 2 |
| RF-1.6 | §7 y §8 enteras: el juez **es** la medición que RF-1.6 exige |
| RF-2.1 | §3, los cuatro términos del algoritmo, ya **sin** el término del monto (D9) |
| RF-2.2 | §3 "La verificación de RF-2.2" y `tests/messages/linea.test.ts` |
| RF-2.3 | §1 (`compose.ts` no se reescribe), §6 (el molde se compone antes) |
| RF-2.4 / RF-2.5 | §3, términos 4 y 5 |
| RF-3.1 | §1 (`redactor.ts`), §5 pseudocódigo "VUELTA 2", §6 |
| RF-3.2 | §4 entera, `fidelidad.ts`, y la columna `fidelidad` de §2.2 |
| RF-3.3 | §6 "La caída al molde es gratis", §5 propiedad 2 |
| RF-3.4 | §2.1 `pedidaEstaLibre`; el modelo tiene los horarios cuando escribe |
| RF-3.5 | §1 (`orchestrator.ts`), test de que `EventoAgente` guarda el código |
| RF-4.1 a RF-4.5 | §2.1 entera, con la lista blanca intacta (RF-4.3) y `duracionTexto`/`precioEnPesos` (RF-4.2, RF-4.4) |
| RF-5.1 / RF-5.2 | §1 (el archivo se decide después de reproducir), §10 paso 3, DT-11 |
| RF-5.3 | §1 (`sinRepetir` queda detrás de la línea), §3 |
| RF-6.1 a RF-6.3 | §2.2, §7, `juez.ts` y su test |
| RF-6.4 | §4 (el corpus mide los falsos positivos), §7 `--situacion` con las cinco de **D13**, y §12 con los dos huecos que quedan escritos (D13 y **D14**) |
| RF-6.5 | §7 `--linea-base` y `--comparar`, §10 paso 2 |
| RF-6.6 | §2.2 (`veredicto` revisable), test del veredicto mal formado |
| RF-7.1 a RF-7.3 | §6 entera, DT-7, §10 paso 9 |
| RNF-1 (10 s, nunca silencio, tono, botones) | §6 y §3 término 1 |
| RNF-2 (constitución) | §4 (principio 3), §1 "lo que no se toca" (principio 2), §5 (principio 5) |
| RNF-3 (nada cuenta sin medirlo) | §7, §8, §10 pasos 1, 2 y 9 |
| RNF-4 (el caché se mide) | §6 último párrafo, DT-10, DT-12 |
| RNF-5 (se avisa antes de gastar) | §7 (maniquí por omisión, `--claude` opt-in), DT-8 |
| RNF-6 (costo escrito) | §10 paso 9 |

---

## 12. RF y RNF que este plan no cubre del todo

Dicho ahora y no al final de la implementación.

- **RF-5 no tiene archivo asignado.** La causa está verificada —el mensaje del cliente se anota cuando llega y la respuesta cuando el ciclo termina— pero **cuál de los dos lados se mueve** no se decide sin reproducirlo (RF-5.2). Este plan nombra los dos candidatos y nada más. Es la única parte sin diseño cerrado, y es a propósito.
- **El guardia no cubre lo que el sistema no sabe escribir.** Lee horas, precios, duraciones y días en palabras. Una política inventada en prosa —*"podés cancelar hasta dos horas antes"* cuando son cuatro— **no la agarra**, porque no es una cifra con forma reconocible. Queda para el juez, que sí la ve, pero el juez corre **después** y no en el camino del cliente.
- ~~El monto de la penalidad quedó sin guardia.~~ **Cerrado por D10:** `penalidad` gana `montoEnPesos` y `porcentajeTexto`, y el guardia los verifica como cualquier precio (§2.1 y §4). Queda el registro de por qué hizo falta: mientras el término del monto existía, un mensaje con penalidad era determinista por definición; anulado (D9), siguen siendo deterministas **por sus botones**, y eso alcanzaba hoy pero no iba a alcanzar en la **002, RF-1.2**, donde el aviso de *"no voy a poder ir"* informa la penalidad **sin botones** si es el primer mensaje de la conversación.
- **RF-1 sigue siendo lo más frágil, y el plan no lo cambia.** La spec ya lo dice. El juez lo vuelve medible, no lo vuelve robusto: un prompt que mide bien en dieciocho casos puede filtrarse en el diecinueve. Lo que lo acota es que el guardia es código.
- **El techo de caracteres de la redacción no tiene número.** Sale de la línea base del paso 2: el largo de los moldes de hoy es el techo razonable, y poner un número antes de medirlo sería inventarlo.
- **El corpus son cinco situaciones sobre tres recorridos medidos** (D13). Es poco para un criterio de tono. Crece con la destilación del piloto, que está **fuera de alcance** en la spec, así que el número con el que se cierra es chico y hay que leerlo así. Y de las seis candidatas quedó una afuera por no tener recorrido —*se arrepiente después de cancelar*—, así que **el camino más destructivo no está en el corpus**.
- **Nada de esto mide al cliente enojado** (D14). Queda afuera a propósito: no hay ningún recorrido medido con alguien molesto y RF-6.4 no deja inventarlo. Es el caso donde la calidez puede sonar **peor** que el molde, así que el hueco está escrito y no tapado.
