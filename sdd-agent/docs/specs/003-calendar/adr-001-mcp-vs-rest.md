# ADR-001 — Cómo entramos a Google Calendar: REST con cuenta de servicio, no el MCP de Workspace

| | |
| --- | --- |
| **Estado** | Aceptada el **2026-12-03**, con **revisión obligatoria antes del 2027-02-01** |
| **Alcance** | Spec 003. Toca **D3** (cuenta de servicio), **D6** (relectura completa), **D10** y el **§7 de cuotas** del plan |
| **Decide** | Seguir con `googleapis` (`calendar_v3`) y cuenta de servicio. **No** migrar al MCP server de Google Calendar |
| **Primera ADR del repo** | Hasta hoy las decisiones vivían numeradas adentro de `plan.md` (D1…D16). Ésta va aparte porque tiene **fecha de vencimiento** y porque excede a la 003: aplica a cualquier integración futura con Workspace |

---

## 1. Por qué existe esta nota

El **24 de noviembre de 2026** Google publicó un **Workspace AI Tools Addendum** que, a partir del **1 de febrero de 2027**, obliga a los agentes de IA a entrar a Workspace por sus **MCP servers** o por la CLI (`gwscli`) en vez de llamar a las REST APIs directo.

La spec 003 está construida sobre la REST API (D3, medido 14 de 14 pasos el 2026-11-29). Esta nota deja escrito **qué se verificó**, **qué se decidió**, **qué cuesta** y **qué dispara volver a mirarlo**, para que la próxima persona que lo lea no tenga que repetir la averiguación.

---

## 2. Los hechos, separados por cuánto valen

### 2.1 Verificado en fuente primaria de Google

**La cláusula que obliga**, textual del addendum:

> *"The GWS Access Tool must use a Google MCP where the GWS Access Tool is **or is driven by** an AI Agent, an AI Harness or an AI model or service employing an AI model."*

**La consecuencia no es un bloqueo, es la cuota.** Los agentes externos que sigan llamando a REST quedan limitados al **Standard Tier: 5.000 pedidos por día, por proyecto, por producto**, sin importar el tier contratado.

**El MCP de Calendar es solo OAuth.** *"The Calendar MCP server uses OAuth 2.0 for authentication and authorization"*, con un cliente OAuth marcado *"Use this client for an AI-powered agent"*. Las cuentas de servicio entran **únicamente** por *domain-wide delegation*, que el anexo I de la spec ya tiene medido como exclusivo de un dominio de Workspace. **El barbero del piloto tiene una cuenta común de Gmail.**

**El uso interno está exento**, pero nosotros somos un tercero entrando a la cuenta de un cliente, así que casi con seguridad no aplica.

### 2.2 Reportado por fuentes secundarias, **no** verificado

El checkbox exigido desde el 11 de noviembre, la facturación medida desde abril, y los precios del Scaled Tier (entre 0,10 y 0,50 dólares cada 1.000 pedidos). Coherente entre varias fuentes, pero **no se encontró en páginas de Google**, así que no se usa para decidir.

### 2.3 Sin resolver, y es lo que más pesa

1. **¿Este backend está en alcance?** La cláusula dice *"is or is driven by"*. Acá el modelo elige una **función de dominio** (`confirmar_turno`) y el **código determinista** arma y ejecuta las llamadas a Calendar; la relectura periódica es un cron que no pasa por ningún modelo. No hay en las páginas leídas una definición de "AI Agent" que conteste esto.
2. **¿Aplica la exención de uso interno?** Ver arriba: probablemente no.
3. **¿El MCP server expande las repeticiones internamente?** `singleEvents` no está en el esquema; que no aparezca no significa que no lo fije el servidor.

**Las tres son preguntas para Google o para el texto completo del addendum, no decisiones de arquitectura.** Mientras no se contesten, la primera define si algo de esto nos toca.

---

## 3. Por qué el camino MCP hoy no está disponible

No es una preferencia: la referencia del MCP de Calendar **no expone los campos de los que depende el diseño**. Leída herramienta por herramienta el 2026-12-03:

| Lo que la spec necesita | En el esquema del MCP | Qué se cae |
| --- | --- | --- |
| `extendedProperties.private` al crear | **no aparece** | **RF-2.5**: no se pueden marcar los eventos propios |
| `privateExtendedProperty` al listar | **no aparece** | **RF-3.4**: la relectura contaría nuestros turnos como ocupación externa. Y muere el guardia anti-duplicados de C17 |
| `singleEvents` | **no aparece** | **RF-3.10**: sin él, *"instances that are not exceptions are not returned"* — un bloqueo semanal del barbero no se expande y se vende encima |
| `sendUpdates` omitido | solo `notificationLevel`, **con `ALL` por omisión** | **RF-2.7** y **D2** |
| `eventLabelVersion: 0` | **no aparece** (`colorId` sí está) | **RF-2.8**: sin la versión de etiquetas, el color se ignora en silencio |
| `watch` / `syncToken` | **no existe ninguna herramienta** | Solo queda *polling*, que es justo lo que la cuota castiga |
| Borrar un evento sin *form elicitation* | `/mcp/v1self` **no expone `delete_event`** | **RF-2.4** y C19 |

Y dos señales de para qué fue diseñado ese esquema: `create_event` declara **`Idempotent Hint: ❌`**, y `startTime` es un string con la instrucción *"Pass the local time with no UTC offset and no trailing `Z`; only include an offset if the user themselves stated one"*. Ese *"if the user themselves stated one"* es la prueba: **es una superficie para un modelo conversando con una persona**, no para un motor de sincronización. El `pageSize` recomendado es **10**; nosotros pedimos 2500 por página.

---

## 4. La decisión

**Seguimos con `googleapis` y cuenta de servicio**, sin cambios en el código. Por este orden de razones:

1. **El camino compatible no existe para este cliente.** El MCP exige OAuth, y la única puerta de cuenta de servicio es *domain-wide delegation*, que necesita Workspace. Cumplir significaría **volver a OAuth por barbería** — justo lo que D3 midió y descartó — con pantalla de consentimiento, verificación de la app ante Google, refresh tokens cifrados por inquilino y reautorización.
2. **Aunque el auth se resolviera, el esquema no alcanza** (sección 3). No es cambiar el transporte: es rehacer D6, que es el corazón de la spec.
3. **No está claro que estemos en alcance** (2.3), y la respuesta es barata de conseguir comparada con una migración.
4. **El piloto no corre riesgo hoy.** Las cuentas están en la sección 5.

### Lo que esta decisión **no** toca

Ni una línea de lo construido. La transacción de C11, la cola de C14, la idempotencia de C17, los puertos y los 2140 tests viven igual de los dos lados. Lo que está en juego es **el transporte y la autenticación**, no la arquitectura. Es exactamente por eso que `google.client.ts` es el único archivo que importa `googleapis`: el día que haya que cambiar, se cambia ahí.

---

## 5. Consecuencias, incluida la mala

**El techo de escala baja dos órdenes de magnitud si estamos en alcance.** El §7 del plan dice que a 120 segundos de relectura el techo está arriba de mil barberías; ese número sale del límite de 600 por minuto por usuario. Contra el Standard Tier:

```
relectura cada 120 s          =   720 ciclos/dia
x 2 calendarios de lectura    = 1.440 pedidos/dia por barberia
+ escrituras del espejo       ≈    60
                                -----
                                ~1.500/dia   ->   3 barberias en 5.000/dia
```

**El piloto entra con holgura; el modelo de negocio no.** Esa corrección hay que aplicarla al §7 el día que se confirme que estamos en alcance.

---

## 6. Plan de contingencia, ordenado por costo

1. **Notificaciones push (`watch`).** En vez de preguntar 720 veces por día si algo cambió, Google avisa. Colapsa los 1.440 pedidos a casi cero y el techo de 5.000 deja de importar. **Es REST-only**: el MCP no tiene ninguna herramienta de suscripción, así que *la salida buena solo existe del lado que estaríamos abandonando.*
2. **Subir `Barberia.sincronizacionSegundos`.** Ya es por barbería y vive en la base (RNF-3), justamente para esto. Es el parche, no el arreglo: a 600 segundos son 144 pedidos por día y entran unas 30 barberías, a costa de frescura.
3. **MCP + OAuth por barbería.** Redispara D3 y obliga a rehacer D6 (sección 3). Es el último recurso y necesita spec propia.

---

## 7. Qué dispara volver a abrir esta nota

- **Antes del 2027-02-01**, sí o sí.
- **Antes de dar de alta la segunda barbería**, porque ahí el techo empieza a importar.
- Un **429** de la Calendar API, o cualquier aviso de Google sobre el proyecto.
- Que la referencia del MCP **agregue `extendedProperties` y `privateExtendedProperty`**: eso cambiaría la sección 3 y habría que rehacer la cuenta.
- Que el barbero pase a **Google Workspace**, porque habilitaría *domain-wide delegation* y con eso la cuenta de servicio podría hablar MCP.

---

## 8. Fuentes

- Workspace AI Tools Addendum — <https://workspace.google.com/terms/ai-tools/>
- Usage tiers and quotas for Google Workspace APIs and MCP servers — <https://developers.google.com/workspace/guides/quota-usage-tiers>
- Understand Google Workspace API and MCP server pricing and billing tiers — <https://developers.google.com/workspace/guides/quota-pricing>
- Configure the Google Calendar MCP server — <https://developers.google.com/workspace/calendar/api/guides/configure-mcp-server>
- Referencia del MCP de Calendar (esquemas de `list_events`, `create_event`, `update_event`, `delete_event`, `search_events`) — <https://developers.google.com/workspace/calendar/api/v3/reference/mcp>
- Built for trust and control: New AI agent protections and developer tools in Google Workspace — <https://workspace.google.com/blog/product-announcements/built-for-trust-and-control-new-ai-agent-protections-and-developer-tools-in-google-workspace>
- Control which apps access Google Workspace data — <https://knowledge.workspace.google.com/admin/apps/control-which-apps-access-google-workspace-data>

Lo medido de la REST API que esta nota da por sentado está en la propia spec: **§9 y anexo I** (cuenta de servicio, D3), **anexo F** (propiedades extendidas y sus dos topes silenciosos) y **anexo H** (parámetros de `events.list`).
