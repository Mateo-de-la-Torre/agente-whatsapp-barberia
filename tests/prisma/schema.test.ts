import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Estas pruebas leen prisma/schema.prisma como texto y verifican que siga
 * cumpliendo los requisitos de la spec. No reemplazan a `prisma validate`, que
 * chequea la sintaxis: acá lo que se protege es el contrato.
 *
 * Valen la pena por dos motivos concretos: RNF-3 exige que cada regla de negocio
 * sea un parámetro por barbería, y el día que alguien borre uno para
 * hardcodearlo, esto falla; y el `@@unique` de Servicio es de lo que depende el
 * upsert de prisma/seed.ts, que si no se rompe recién al correrlo.
 */

const schema = readFileSync(join(process.cwd(), 'prisma', 'schema.prisma'), 'utf8');

/** Devuelve el cuerpo de un bloque, para no buscar un campo en todo el archivo. */
function bloque(tipo: 'model' | 'enum', nombre: string): string {
  const match = new RegExp(`${tipo}\\s+${nombre}\\s*\\{([\\s\\S]*?)\\n\\}`, 'm').exec(schema);
  if (!match) throw new Error(`No existe ${tipo} ${nombre} en prisma/schema.prisma`);
  return match[1];
}

const modelo = (nombre: string) => bloque('model', nombre);
const enumeracion = (nombre: string) => bloque('enum', nombre);

describe('Barberia', () => {
  const barberia = modelo('Barberia');

  function porDefecto(campo: string): number {
    const match = new RegExp(`${campo}\\s+Int\\s+@default\\((\\d+)\\)`).exec(barberia);
    if (!match) throw new Error(`Falta ${campo} con valor por defecto en Barberia`);
    return Number(match[1]);
  }

  function tiposEventoQueOcupan(): string[] {
    const match = /tiposEventoQueOcupan\s+String\[\]\s+@default\(\[([^\]]*)\]\)/.exec(barberia);
    if (!match) throw new Error('Falta tiposEventoQueOcupan con valor por defecto en Barberia');
    return match[1]
      .split(',')
      .map((tipo) => tipo.trim().replace(/^"|"$/g, ''))
      .filter((tipo) => tipo !== '');
  }

  it('identifica el negocio y a quién le pertenece', () => {
    for (const campo of ['nombre', 'telefono', 'telefonoAdmin', 'direccion', 'zonaHoraria']) {
      expect(barberia, `falta ${campo}`).toMatch(new RegExp(`^\\s*${campo}\\s`, 'm'));
    }
  });

  /**
   * RF-6.3: la tarjeta de contacto de la derivación necesita un
   * `formatted_name`, y hasta T47 **ninguna columna tenía el nombre del
   * barbero**: `nombre` es el del local.
   *
   * Es `String?` y no obligatoria a propósito. Una barbería cargada sin el
   * nombre tiene que poder derivar igual —la tarjeta cae al nombre del
   * local—: quedarse sin tarjeta justo cuando se deriva sería el peor
   * momento para fallar. Que el piloto sí lo tenga lo garantiza el seed,
   * que exige la variable de entorno.
   */
  it('guarda el nombre del barbero, que es opcional', () => {
    expect(barberia).toMatch(/nombreBarbero\s+String\?/);
  });

  it('enruta el webhook por el identificador del número, que es único', () => {
    expect(barberia).toMatch(/whatsappPhoneNumberId\s+String\s+@unique/);
  });

  // RNF-3 y principio 5 de la constitución: ninguna de estas reglas puede
  // terminar como constante en src/.
  it.each([
    ['bloqueMinutos', 40],
    ['ventanaReservaDias', 14],
    ['anticipacionMinimaMin', 60],
    ['horasCancelacionSinCargo', 4],
    ['pctPenalidadCancelacion', 50],
    ['pctPenalidadNoShow', 100],
    ['horasDerivacion', 12],
    ['maxRepreguntas', 10],
    ['atrasoMaximoMin', 10],
    ['maxTurnosFuturos', 3],
    ['sincronizacionSegundos', 120],
    ['ventanaSincronizacionDias', 15],
  ])('%s es configurable por barbería, con %i de valor por defecto', (campo, porDefecto) => {
    expect(barberia).toMatch(new RegExp(`${campo}\\s+Int\\s+@default\\(${porDefecto}\\)`));
  });

  /**
   * **El tope de turnos futuros** (RF-7, A22), y por qué el comentario importa.
   *
   * El número no es una preferencia: tiene un motivo medido que el próximo que
   * lo toque no tiene por qué adivinar —el molde plural de `TURNO_ACTIVO` pasa
   * el techo de la redacción a partir del quinto turno, A21—. Un `@default(3)`
   * pelado se cambia a 5 un martes sin que nadie se entere de que eso rompe una
   * propiedad de otro archivo.
   */
  it('el tope de turnos dice en el schema por qué es ese número (RF-7, A22)', () => {
    expect(barberia).toMatch(/maxTurnosFuturos/);
    expect(barberia).toMatch(/techo de la redacción|A21/);
  });

  it('la zona horaria es un dato del inquilino, no del servidor', () => {
    expect(barberia).toMatch(/zonaHoraria\s+String\s+@default\("America\/Argentina\/Cordoba"\)/);
  });

  it('tiene un calendario de escritura y una lista de calendarios de lectura', () => {
    expect(barberia).toMatch(/googleCalendarEscritura\s+String\?/);
    expect(barberia).toMatch(/googleCalendariosLectura\s+String\[\]\s+@default\(\[\]\)/);
  });

  it('no tiene un único googleCalendarId, que es el campo del borrador viejo', () => {
    expect(barberia).not.toMatch(/googleCalendarId\s/);
  });

  it('declara qué tipos de evento cuentan como tiempo ocupado', () => {
    expect(tiposEventoQueOcupan()).toEqual(
      expect.arrayContaining(['default', 'outOfOffice', 'focusTime']),
    );
  });

  it.each(['birthday', 'workingLocation', 'fromGmail'])(
    'no cuenta %s como tiempo ocupado',
    (tipo) => {
      expect(tiposEventoQueOcupan()).not.toContain(tipo);
    },
  );

  /**
   * Estricto y no `>=`: la ventana sincronizada es semiabierta y el rango que
   * consulta la disponibilidad es inclusive, así que con los dos valores
   * iguales el instante del borde se consulta y nunca se escribe.
   *
   * Lo que el schema alcanza a afirmar termina acá. El margen asimétrico de
   * `rangoDeOcupacion` depende de `Servicio.bloques` y de `bloqueMinutos`, que
   * son filas y no valores por omisión: el invariante completo está en
   * tests/calendar/ventana-sincronizada.test.ts (C13).
   */
  it('una barbería nueva sincroniza más días de los que deja reservar', () => {
    expect(porDefecto('ventanaSincronizacionDias')).toBeGreaterThan(
      porDefecto('ventanaReservaDias'),
    );
  });

  it('tiene la relación con sus colisiones de calendario', () => {
    expect(barberia).toMatch(/colisiones\s+ColisionCalendario\[\]/);
  });
});

describe('Servicio', () => {
  const servicio = modelo('Servicio');

  it('separa el nombre real del que entra en una fila de lista de WhatsApp', () => {
    expect(servicio).toMatch(/^\s*nombre\s+String/m);
    expect(servicio).toMatch(/^\s*nombreCorto\s+String/m);
  });

  it('distingue la duración que se le dice al cliente de los bloques que ocupa', () => {
    expect(servicio).toMatch(/duracionMin\s+Int/);
    expect(servicio).toMatch(/bloques\s+Int\s+@default\(1\)/);
  });

  it('se agrupa por categoría y se ordena para la lista', () => {
    expect(servicio).toMatch(/^\s*categoria\s+String/m);
    expect(servicio).toMatch(/orden\s+Int\s+@default\(0\)/);
  });

  it('se desactiva en vez de borrarse, porque hay turnos que lo referencian', () => {
    expect(servicio).toMatch(/activo\s+Boolean\s+@default\(true\)/);
  });

  it('tiene la unicidad de la que depende el upsert del seed', () => {
    expect(servicio).toMatch(/@@unique\(\[barberiaId,\s*nombre\]\)/);
  });

  it('el precio tiene precisión acotada y no la de 65 dígitos que Prisma pone por defecto', () => {
    expect(servicio).toMatch(/precio\s+Decimal\s+@db\.Decimal\(/);
  });

  it('el color es opcional y no tiene valor por omisión', () => {
    expect(servicio).toMatch(/colorId\s+String\?/);
    expect(servicio).not.toMatch(/colorId\s+String\?.*@default/);
  });

  it('el color es del servicio y no de la barbería', () => {
    expect(servicio).toMatch(/^\s*colorId\s/m);
    expect(modelo('Barberia')).not.toMatch(/colorId/);
  });
});

describe('HorarioServicio', () => {
  const horario = modelo('HorarioServicio');

  // RF-2.5: los horarios de inicio son un dato por servicio y por día, no algo
  // que se deduzca de una hora de apertura y cierre.
  it('es un renglón por servicio, día y hora', () => {
    expect(horario).toMatch(/servicioId\s+String/);
    expect(horario).toMatch(/diaSemana\s+Int/);
    expect(horario).toMatch(/hora\s+String/);
  });

  it('no admite el mismo horario dos veces para un servicio y un día', () => {
    expect(horario).toMatch(/@@unique\(\[servicioId,\s*diaSemana,\s*hora\]\)/);
  });

  it('guarda la hora local como texto, no un instante UTC', () => {
    // El barbero declara "atiendo a las nueve y veinte"; eso no se mueve si
    // algún día cambia el offset del país.
    expect(horario).toMatch(/hora\s+String/);
    expect(horario).not.toMatch(/hora\s+DateTime/);
  });
});

describe('EstadoTurno', () => {
  const estados = enumeracion('EstadoTurno');

  // Con un String libre, un "Confirmado" con mayúscula crea un turno que existe
  // pero que las consultas de sus turnos no encuentran, y el cliente queda con un
  // turno teniendo uno activo. Mismo criterio que D1: el invariante lo garantiza
  // el motor, no la disciplina de quien escribe la consulta.
  it('es un enum y no texto libre', () => {
    expect(schema).toMatch(/enum\s+EstadoTurno/);
    expect(modelo('Turno')).toMatch(/estado\s+EstadoTurno\s+@default\(confirmado\)/);
  });

  it.each(['confirmado', 'cancelado', 'completado', 'no_asistido'])(
    'contempla el estado %s',
    (estado) => {
      // \b y no $: un valor puede llevar un comentario al lado.
      expect(estados).toMatch(new RegExp(String.raw`^\s*${estado}\b`, 'm'));
    },
  );
});

describe('Turno', () => {
  const turno = modelo('Turno');

  it('guarda el intervalo comprometido', () => {
    expect(turno).toMatch(/inicio\s+DateTime/);
    // fin es inicio + duracionMin, no inicio + bloques × 40: el afeitado termina
    // a los 10 minutos aunque reserve un bloque entero.
    expect(turno).toMatch(/fin\s+DateTime/);
  });

  // RF-3.7
  it('permite agendar para un tercero sin dejar de ser de quien escribe', () => {
    expect(turno).toMatch(/nombreTercero\s+String\?/);
  });

  // RF-5.3 y prueba 4 del brief
  it('registra la penalidad y su monto', () => {
    expect(turno).toMatch(/penalidadAplicada\s+Boolean\s+@default\(false\)/);
    expect(turno).toMatch(/montoPenalidad\s+Decimal\?/);
    expect(turno).toMatch(/canceladoEn\s+DateTime\?/);
  });

  it('el monto de la penalidad tiene la misma precisión que el precio', () => {
    expect(turno).toMatch(/montoPenalidad\s+Decimal\?\s+@db\.Decimal\(12,\s*2\)/);
  });

  // Columnas nullable que hoy nadie escribe: agregarlas ahora a una tabla vacía
  // es gratis, y hacerlo después sobre turnos reales de un cliente que paga, no.
  it.each([
    ['googleEventId', 'spec 003'],
    ['recordatorioJobId', 'spec 006'],
    ['recordatorioEnviadoEn', 'spec 006'],
  ])('deja listo %s para la %s', (campo) => {
    expect(turno).toMatch(new RegExp(String.raw`${campo}\s+\w+\?`));
  });

  it('tiene los índices de las dos consultas que corren siempre', () => {
    // La agenda de un día y, en cada mensaje, el turno futuro activo del cliente.
    expect(turno).toMatch(/@@index\(\[barberiaId,\s*inicio\]\)/);
    expect(turno).toMatch(/@@index\(\[clienteId,\s*estado\]\)/);
  });

  // Se evaluó y se descartó: un evento de Fresha no tiene cliente ni servicio,
  // así que nunca puede ser un Turno. El campo valdría siempre lo mismo.
  it('tiene la relación con sus colisiones de calendario', () => {
    expect(turno).toMatch(/colisiones\s+ColisionCalendario\[\]/);
  });

  it('no tiene campo origen', () => {
    expect(turno).not.toMatch(/^\s*origen\s/m);
  });
});

describe('BloqueOcupado', () => {
  const bloqueOcupado = modelo('BloqueOcupado');

  // RF-2.6: al reservar se ocupan todos los bloques que consume el servicio.
  it('es un renglón por bloque, anclado a su barbería', () => {
    expect(bloqueOcupado).toMatch(/barberiaId\s+String/);
    expect(bloqueOcupado).toMatch(/inicio\s+DateTime/);
  });

  // RF-2.9 y prueba 2 del brief. Es D1: la doble reserva no la impide una
  // validación que alguien puede olvidarse de llamar, la impide el motor.
  it('hace imposible la doble reserva a nivel base', () => {
    expect(bloqueOcupado).toMatch(/@@unique\(\[barberiaId,\s*inicio\]\)/);
  });

  it('indexa el borrado por turno, que corre en cada cancelación', () => {
    expect(bloqueOcupado).toMatch(/@@index\(\[turnoId\]\)/);
  });

  // La ocupación externa de la spec 003: un turno de Fresha o un feriado que el
  // barbero bloqueó ocupan bloques sin ser turnos nuestros.
  it('admite ocupación que no viene de un turno propio', () => {
    expect(bloqueOcupado).toMatch(/turnoId\s+String\?/);
    expect(bloqueOcupado).toMatch(/origen\s+String\s+@default\("turno"\)/);
  });

  it('si se borra el turno se lleva sus bloques, en vez de dejarlos huérfanos', () => {
    // Con SetNull, que es el default de Prisma para una relación opcional, el
    // bloque quedaría pareciendo ocupación externa y nadie lo liberaría nunca.
    expect(bloqueOcupado).toMatch(/onDelete:\s*Cascade/);
  });
});

describe('Conversacion', () => {
  const conversacion = modelo('Conversacion');

  it('es una fila por cliente y barbería, para siempre', () => {
    expect(conversacion).toMatch(/@@unique\(\[barberiaId,\s*clienteId\]\)/);
  });

  // RF-6.5 y RF-6.6: con fecha está derivada; vencida, se levanta sola.
  // Nullable para que "no derivada" sea un estado representable.
  it('marca la derivación con su propio vencimiento', () => {
    expect(conversacion).toMatch(/derivadaHasta\s+DateTime\?/);
  });

  // RF-3.6: nada se agenda sin confirmación. confirmar_turno falla si esto está
  // vacío, así que el modelo no puede agendar sin haber mostrado el resumen.
  it('guarda la propuesta pendiente y los horarios que mostró', () => {
    expect(conversacion).toMatch(/propuesta\s+Json\?/);
    expect(conversacion).toMatch(/horariosOfrecidos\s+Json\?/);
  });

  // Los campos que se resetean al arrancar una sesión nueva necesitan un valor
  // por defecto para que el reseteo sea trivial. derivadaHasta no está acá a
  // propósito: tiene su propio reloj y resetearlo rompería RF-6.5.
  it('repreguntas arranca en cero', () => {
    expect(conversacion).toMatch(/repreguntas\s+Int\s+@default\(0\)/);
  });

  /**
   * RF-7.4 (A19, DT5): de cuál de sus turnos se viene hablando sale de la
   * conversación y no de un argumento del modelo. El id lo escribió **el
   * sistema** cuando armó el mensaje anterior, así que el modelo no puede
   * nombrar un turno que el cliente no haya visto: esa es la garantía entera.
   *
   * **`String?` y no una relación a `Turno`, a propósito.** Lo que apunta es a
   * lo que el cliente **leyó**, y un turno que ya no está —cancelado, o de una
   * sesión de hace dos días— se lee como que no hay ninguno: es un estado
   * previsto y no un error de integridad. Una clave foránea convertiría eso en
   * una regla de la base, y de paso le pondría a `Turno` una relación inversa
   * —*"las conversaciones que hablaron de este turno"*— que nadie necesita. Es
   * el mismo criterio con el que `mudanza.turnoId` viaja como id pelado.
   */
  it('recuerda de cuál de sus turnos se viene hablando (RF-7.4, A19)', () => {
    expect(conversacion).toMatch(/turnoDelQueHablamos\s+String\?/);
    // Sin `@relation`: el campo no es una clave foránea. El `\n` corta en el
    // renglón, porque el atributo tendría que estar en el mismo.
    expect(conversacion).not.toMatch(/turnoDelQueHablamos[^\n]*@relation/);
  });

  /**
   * El comentario que encabeza el bloque dice **cuántos** se resetean, y es lo
   * primero que queda viejo cuando entra uno nuevo. Quien lo lea para saber qué
   * se borra al arrancar una sesión tiene que poder creerle al número: un "cinco"
   * con seis campos abajo hace dudar de cuál es el que sobra.
   */
  it('el comentario del reseteo cuenta bien cuántos campos borra', () => {
    expect(conversacion).toMatch(/Estos seis sí se resetean/);
  });

  // RF-6.10: si el cliente ignoró la oferta, no se vuelve a ofrecer.
  it('recuerda que ya ofreció el turno tras una consulta de precio', () => {
    expect(conversacion).toMatch(/turnoOfrecido\s+Boolean\s+@default\(false\)/);
  });

  it('registra el último mensaje, que abre la ventana de 24 h de Meta', () => {
    expect(conversacion).toMatch(/ultimoMensajeEn\s+DateTime\?/);
  });
});

describe('EventoAgente', () => {
  const evento = modelo('EventoAgente');

  // RNF-6: lo que queda de forma duradera son las decisiones del agente, no el
  // texto de las conversaciones. Es lo que vas a leer cuando el barbero diga
  // que el sábado le diste mal un horario a alguien.
  it('registra qué función se ejecutó, con qué datos y con qué resultado', () => {
    expect(evento).toMatch(/funcion\s+String/);
    expect(evento).toMatch(/resultado\s+String/);
  });

  // respuesta_directa no lleva argumentos: Claude contestó sin llamar nada.
  it('los argumentos son opcionales', () => {
    expect(evento).toMatch(/argumentos\s+Json\?/);
  });

  // Sin esto el promedio miente: cuatro de seis eventos son atajos de ~50 ms y
  // dos son llamadas al modelo que el cliente realmente espera.
  it('distingue si decidió el modelo o lo resolvió un atajo', () => {
    expect(evento).toMatch(/origen\s+String/);
  });

  // RNF-1 se mide con esto, así que no puede ser nullable: con la mitad de las
  // mediciones faltando, el número no dice nada.
  it('mide la latencia y no admite que falte', () => {
    expect(evento).toMatch(/latenciaMs\s+Int(?!\?)/);
  });

  it('indexa las dos consultas de diagnóstico', () => {
    // Reconstruir una conversación, y la latencia del período por barbería.
    expect(evento).toMatch(/@@index\(\[conversacionId,\s*creadoEn\]\)/);
    expect(evento).toMatch(/@@index\(\[barberiaId,\s*creadoEn\]\)/);
  });

  // R24, RF-7.3: `latenciaMs` sola no puede decir **cuál** de las dos vueltas
  // tardó, y esa es la pregunta que decide si la segunda se saca.
  it('reparte la latencia entre las dos vueltas', () => {
    expect(evento).toMatch(/latenciaDecisionMs\s+Int\?/);
    expect(evento).toMatch(/latenciaRedaccionMs\s+Int\?/);
  });

  // Los dos opcionales **a propósito**, y es el mismo argumento que `origen`:
  // un mensaje determinista no tiene segunda vuelta, y un cero ahí no diría
  // *"no hubo"* sino *"tardó nada"*, que es lo que arruina un promedio.
  it('y las deja faltar, porque no todo ciclo tiene dos vueltas', () => {
    expect(evento).toMatch(/latenciaRedaccionMs\s+Int\?/);
    expect(evento).not.toMatch(/latenciaRedaccionMs\s+Int\s/);
  });

  // La otra mitad de RF-7.3: cuántas veces se pagó una llamada que terminó en
  // el molde. Sin esto, el costo de la spec no se puede poner contra su
  // beneficio.
  it('registra qué pasó con el borrador', () => {
    expect(evento).toMatch(/redaccion\s+String\?/);
  });
});

describe('TranscripcionConversacion', () => {
  const transcripcion = modelo('TranscripcionConversacion');

  // Solo se escribe cuando algo salió mal: derivación o excepción. Una
  // conversación que terminó en un turno agendado no deja transcripción.
  it('guarda el intercambio completo y por qué se guardó', () => {
    expect(transcripcion).toMatch(/motivo\s+String/);
    expect(transcripcion).toMatch(/mensajes\s+Json/);
  });

  it('indexa los últimos fallos de una barbería', () => {
    expect(transcripcion).toMatch(/@@index\(\[barberiaId,\s*creadoEn\]\)/);
  });
});

describe('ColisionCalendario', () => {
  const colision = modelo('ColisionCalendario');

  it('registra qué turno propio quedó en riesgo y en qué bloque', () => {
    expect(colision).toMatch(/turnoId\s+String(?!\?)/);
    expect(colision).toMatch(/inicio\s+DateTime(?!\?)/);
  });

  it('la misma colisión detectada veinte veces es una sola fila', () => {
    expect(colision).toMatch(/@@unique\(\[turnoId,\s*inicio\]\)/);
  });

  it('distingue cuándo se detectó de cuándo se avisó, que todavía no pasa', () => {
    expect(colision).toMatch(/detectadaEn\s+DateTime\s+@default\(now\(\)\)/);
    expect(colision).toMatch(/avisadaEn\s+DateTime\?/);
  });

  it('indexa lo que le falta contar a cada barbero', () => {
    expect(colision).toMatch(/@@index\(\[barberiaId,\s*avisadaEn\]\)/);
  });

  it('si se borra el turno se lleva sus colisiones', () => {
    expect(colision).toMatch(/turno\s+Turno\s+@relation\([^)]*onDelete:\s*Cascade/);
  });
});

describe('Cliente', () => {
  const cliente = modelo('Cliente');

  // Venía de T6 y se difirió hasta tener la tabla a la que apunta.
  it('tiene la relación con sus conversaciones', () => {
    expect(cliente).toMatch(/conversaciones\s+Conversacion\[\]/);
  });

  // RF-1.1 y RF-1.3: el nombre se pide después de confirmar y el cliente puede
  // no contestarlo nunca. Nada puede quedar bloqueado por no tenerlo.
  it('el nombre es opcional y puede quedar vacío para siempre', () => {
    expect(cliente).toMatch(/nombre\s+String\?/);
  });

  // El mismo señor puede ser cliente de dos barberías tuyas sin pisarse.
  it('la unicidad del teléfono es por barbería', () => {
    expect(cliente).toMatch(/@@unique\(\[barberiaId,\s*telefono\]\)/);
  });
});
