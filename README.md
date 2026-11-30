# Agente de WhatsApp para barberías

Un agente de IA que vive dentro de WhatsApp para que los clientes de una barbería saquen, consulten y cancelen turnos escribiendo en lenguaje natural, y reciban recordatorios automáticos.

El barbero no usa ninguna interfaz nueva: su única interacción diaria es abrir Google Calendar. El agente escribe ahí cada turno y lee lo que ocuparon otras herramientas o el propio barbero (feriados, vacaciones, ratos personales), así que durante el piloto puede convivir con lo que la barbería ya usa.

Multi-tenant desde el día uno: todo cuelga de `Barberia`, y los límites configurables —horarios, precios, duración de los bloques, política de cancelación, tiempo de derivación— viven en la base, nunca en el código.

## Cómo funciona

Hay un solo punto de orquestación, el backend. Nada más se habla entre sí.

```
WhatsApp (Meta Cloud API)
        │  webhook firmado
        ▼
  webhook  ──►  bandeja (Redis)  ──►  cola (BullMQ)  ──►  worker
                                                             │
                                                             ▼
                                                        orquestador
                                        ┌────────────────────┼────────────────────┐
                                        ▼                    ▼                    ▼
                                  Claude (decide)      PostgreSQL         Google Calendar
                                  qué función             (verdad)          (espejo del barbero)
                                  ejecutar
```

- **Claude nunca escribe** en la base ni en el calendario: devuelve qué función ejecutar y con qué datos. El backend valida y ejecuta.
- **Nada se inventa**: disponibilidad, precios y políticas salen de Postgres.
- El webhook contesta `200` antes de procesar, así Meta no reintenta mientras el modelo piensa. El trabajo pasa por una cola con reintentos y un lock por conversación, para que varios mensajes seguidos del mismo cliente se contesten una sola vez.

## Stack

| | |
| :-- | :-- |
| Lenguaje | TypeScript 5 estricto, Node 22, CommonJS |
| HTTP | Express 4 |
| Base de datos | PostgreSQL con Prisma |
| Cola y estado efímero | Redis con BullMQ e ioredis |
| Modelo | Claude con function calling (`@anthropic-ai/sdk`) |
| Canal | WhatsApp Cloud API (Meta, directo) |
| Calendario | Google Calendar API con OAuth2 |
| Fechas | luxon, con la aritmética de zona horaria en un solo módulo |
| Validación | zod, para el entorno y para lo que devuelve el modelo |
| Tests | vitest |

## Cómo levantarlo

Hace falta Node 22 y Docker.

```bash
# 1. Postgres y Redis en local
docker compose up -d

# 2. Dependencias
npm install

# 3. Variables de entorno
cp .env.example .env     # y completar (ver abajo)

# 4. Base de datos y datos del piloto
npm run prisma:migrate
npm run prisma:seed

# 5. La base contra la que corren los tests (otra, aparte de la de arriba)
npm run test:db

# 6. Que todo pase
npm test
```

El servidor se levanta con `npm run dev` (recarga en caliente) o `npm run build && npm start`.

### Qué completar en `.env`

Para correr los tests y las migraciones alcanza con `POSTGRES_PASSWORD`, `DATABASE_URL` y `REDIS_URL`. Las credenciales de Meta, Claude y Google recién hacen falta cuando se conecta cada parte; lo que falte, el arranque lo dice por nombre: todas las variables pasan por `src/config/`, validadas con zod, y nunca se lee `process.env` suelto en otro archivo.

### La suite no toca los datos de verdad

`npm test` corre contra **otra base** —la misma de arriba con el sufijo `_test`— y contra **otro índice de Redis** —el 1; el 0 es el de todos los días—. Las dos URL se derivan solas de `DATABASE_URL` y `REDIS_URL`, no hay variables nuevas que completar, y `npm run test:db` crea esa base, le aplica las migraciones y le carga el seed.

No es una comodidad: antes de esto, cada corrida de `npm test` escribía sobre la base y el Redis en uso, y llegó a dejar mal un turno real y a borrarle el historial a una conversación en curso.

Si Postgres no está levantado, los tests que lo necesitan **se saltean solos** —son 483 de 1835, así que conviene mirar el número de *skipped* y no solo el verde— y `npm test` pasa igual en una máquina recién clonada. Pero si Postgres **sí** está levantado y la base de test no existe, la corrida **falla a propósito** y dice qué comando correr: un olvido de preparar la base no se puede parecer a no tener Docker.

### Otros comandos

```bash
npm run typecheck     # tipos de src/ y tests/
npm run lint          # eslint
npm run format        # prettier
npm run simular       # conversar con el agente sin número de WhatsApp
npm run test:db       # crea y carga la base contra la que corren los tests
```

## Dónde está escrito el por qué

El proyecto se construye con **Spec-Driven Development**: primero la spec, después el plan, después las tareas, y una tarea a la vez. Todo eso vive en [`sdd-agent/docs/`](sdd-agent/docs/):

| | |
| :-- | :-- |
| [`constitution.md`](sdd-agent/docs/constitution.md) | los principios innegociables |
| [`specs/001-turnos-mvp/spec.md`](sdd-agent/docs/specs/001-turnos-mvp/spec.md) | **el qué**: requisitos funcionales y casos límite |
| [`specs/001-turnos-mvp/plan.md`](sdd-agent/docs/specs/001-turnos-mvp/plan.md) | **el cómo**: arquitectura y decisiones técnicas, cada una con su alternativa descartada |
| [`specs/001-turnos-mvp/tasks.md`](sdd-agent/docs/specs/001-turnos-mvp/tasks.md) | las tareas, en orden de dependencia, con lo que quedó aprendido en cada una |
| [`datos-barberia.md`](sdd-agent/docs/datos-barberia.md) | servicios, precios, horarios y parámetros del piloto |
| [`restricciones-whatsapp.md`](sdd-agent/docs/restricciones-whatsapp.md) | los límites duros de la plataforma de Meta |

Si vas a tocar código, `tasks.md` es el lugar para empezar: cada tarea terminada dice qué cubre, qué decisiones se tomaron y qué se descartó.

## Estado

Spec 001 (turnos por WhatsApp, MVP) en curso. El dominio, la entrada del webhook y el ciclo de conversación están hechos y probados; el agente todavía responde con un maniquí en lugar de Claude, y los mensajes no salen de verdad. Lo que falta, en orden, está en `tasks.md`.

## Convenciones

- El vocabulario del dominio va en **español** (`Barberia`, `Turno`, `Servicio`, `buscar_disponibilidad`): es el idioma del barbero y de las specs.
- Los tests viven en `tests/`, espejando `src/`.
- En la base todo es UTC; la zona horaria de cada barbería se aplica solo al mostrar o al interpretar lo que escribe el cliente.
- `.env` no se commitea nunca, y `.env.example` se actualiza cada vez que aparece una variable nueva.
