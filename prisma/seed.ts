/**
 * Carga de los datos del piloto (spec 001, paso 2 del orden de implementación).
 *
 * La fuente de verdad de estos datos es sdd-agent/docs/datos-barberia.md.
 * Si cambia algo allá, se cambia acá y se vuelve a correr: el seed es idempotente.
 *
 * Se declara una agenda compacta por servicio, con rangos de horarios; el seed
 * los expande a un renglón de HorarioServicio por cada turno posible. Las 24
 * líneas de declaración de abajo generan 474 filas.
 *
 *   npm run prisma:seed
 *
 * ALCANCE, A PROPÓSITO: una sola barbería, la del piloto. No es multi-tenant
 * aunque el schema sí lo sea. Cuando aparezca una segunda, o ya existe la spec
 * 004 —el barbero edita sus servicios y horarios en un documento y un sync los
 * vuelca a la base— y este archivo deja de importar para configuración, o se
 * separa en ese momento el cargador de la declaración. Construirlo hoy sería
 * trabajo para un caso que todavía no existe.
 *
 * Mientras tanto, el único camino para cambiar un precio o un horario es editar
 * este archivo y volver a correrlo: es idempotente, y hacerlo con turnos ya
 * agendados es seguro porque HorarioServicio dice cuándo se puede empezar a
 * reservar, mientras que Turno y BloqueOcupado son lo ya comprometido, y no hay
 * relación entre ellos.
 *
 * LIMITACIÓN CONOCIDA: sacar un servicio de la lista de abajo no lo da de baja
 * en la base, así que el agente lo seguiría ofreciendo. Si pasa antes de la 004,
 * se desactiva a mano. No se automatiza porque durante el piloto los ocho
 * servicios están fijos.
 *
 * CUANDO EXISTA LA 004: este seed sirve solo para dar de alta una barbería
 * nueva, nunca para actualizar una existente. Correrlo sobre una barbería cuyo
 * barbero ya editó su documento revertiría sus cambios en silencio.
 *
 * Las tres variables de entorno que usa están declaradas y validadas en
 * src/config/env.seed.ts, aparte de las del servidor: este script no necesita
 * la clave de Claude ni los tokens de WhatsApp para correr.
 */
import { PrismaClient, Prisma } from '@prisma/client';
import { envSeed } from '../src/config/env.seed';

const prisma = new PrismaClient();

// ---------------------------------------------------------------------------
// Datos del negocio
// ---------------------------------------------------------------------------

const BARBERIA = {
  nombre: "Suncho's BarberStudio",
  direccion: 'Guayacán 2271, S2132 Funes, Santa Fe',
  zonaHoraria: 'America/Argentina/Cordoba',

  // Los tres números y el nombre del barbero se pasan por entorno: son datos de
  // una persona y no van al repositorio.
  telefono: envSeed.telefono,
  whatsappPhoneNumberId: envSeed.whatsappPhoneNumberId,
  telefonoAdmin: envSeed.telefonoAdmin,
  nombreBarbero: envSeed.nombreBarbero,

  // Parámetros de agenda y política. Ver datos-barberia.md.
  bloqueMinutos: 40,
  ventanaReservaDias: 14,
  anticipacionMinimaMin: 60,
  horasCancelacionSinCargo: 4,
  pctPenalidadCancelacion: 50,
  pctPenalidadNoShow: 100,
  horasDerivacion: 12,
  maxRepreguntas: 10,
  atrasoMaximoMin: 10,
};

/** Primer turno del día. Toda la grilla se calcula desde acá. */
const PRIMER_TURNO = '09:20';

type Dia = 'dom' | 'lun' | 'mar' | 'mie' | 'jue' | 'vie' | 'sab';

const DIAS: Record<Dia, number> = {
  dom: 0,
  lun: 1,
  mar: 2,
  mie: 3,
  jue: 4,
  vie: 5,
  sab: 6,
};

/**
 * Agenda de un servicio: por día (o grupo de días separados por coma), los
 * rangos en los que toma turnos. Ambos extremos del rango son turnos válidos.
 * Un día que no figura es un día en que no se ofrece ese servicio.
 * La pausa del mediodía no se declara: es el hueco entre dos rangos.
 */
type Agenda = Record<string, string[]>;

/** Cortes, corte a tijera y perfilado de barba. */
const AGENDA_ESTANDAR: Agenda = {
  'mar,mie,vie': ['09:20-12:00', '14:00-19:20'],
  jue: ['09:20-11:20', '14:00-18:40'],
  sab: ['09:20-14:40'],
};

/** Afeitado: igual que la estándar, más un turno extra el sábado a las 15:20. */
const AGENDA_AFEITADO: Agenda = {
  'mar,mie,vie': ['09:20-12:00', '14:00-19:20'],
  jue: ['09:20-11:20', '14:00-18:40'],
  sab: ['09:20-15:20'],
};

/** Corte + barba: el barbero no lo toma como último turno de la tarde. */
const AGENDA_CORTE_BARBA: Agenda = {
  'mar,mie,vie': ['09:20-12:00', '14:00-18:40'],
  jue: ['09:20-11:20', '14:00-18:00'],
  sab: ['09:20-14:40'],
};

/** Tinturas: ocupan dos bloques, así que terminan un turno antes en cada tramo. */
const AGENDA_TINTURA: Agenda = {
  'mar,mie,vie': ['09:20-11:20', '14:00-18:40'],
  jue: ['09:20-10:40', '14:00-18:00'],
  sab: ['09:20-14:00'],
};

interface ServicioSeed {
  nombre: string;
  nombreCorto: string; // máximo 24 caracteres: límite de una fila de lista de WhatsApp
  categoria: string;
  precio: number;
  duracionMin: number;
  bloques: number;
  agenda: Agenda;
}

const SERVICIOS: ServicioSeed[] = [
  {
    nombre: 'Corte de pelo',
    nombreCorto: 'Corte de pelo',
    categoria: 'Cortes de pelo',
    precio: 17000,
    duracionMin: 40,
    bloques: 1,
    agenda: AGENDA_ESTANDAR,
  },
  {
    nombre: 'Corte de pelo a tijera',
    nombreCorto: 'Corte a tijera',
    categoria: 'Cortes de pelo',
    precio: 17000,
    duracionMin: 40,
    bloques: 1,
    agenda: AGENDA_ESTANDAR,
  },
  {
    nombre: 'Corte de pelo + barba',
    nombreCorto: 'Corte + barba',
    categoria: 'Cortes de pelo',
    precio: 19000,
    duracionMin: 40,
    bloques: 1,
    agenda: AGENDA_CORTE_BARBA,
  },
  {
    nombre: 'Perfilado y arreglo de barba',
    nombreCorto: 'Perfilado de barba', // el nombre completo tiene 28 caracteres y no entra
    categoria: 'Emprolijamiento de barba',
    precio: 11000,
    duracionMin: 30,
    bloques: 1,
    agenda: AGENDA_ESTANDAR,
  },
  {
    nombre: 'Afeitado de barba',
    nombreCorto: 'Afeitado de barba',
    categoria: 'Emprolijamiento de barba',
    precio: 8000,
    duracionMin: 10,
    bloques: 1,
    agenda: AGENDA_AFEITADO,
  },
  {
    nombre: 'Global',
    nombreCorto: 'Tintura global',
    categoria: 'Tintura',
    precio: 75000,
    duracionMin: 75,
    bloques: 2,
    agenda: AGENDA_TINTURA,
  },
  {
    nombre: 'Mechas blancas/grises',
    nombreCorto: 'Mechas blancas/grises',
    categoria: 'Tintura',
    precio: 60000,
    duracionMin: 75,
    bloques: 2,
    agenda: AGENDA_TINTURA,
  },
  {
    nombre: 'Mechas rubias',
    nombreCorto: 'Mechas rubias',
    categoria: 'Tintura',
    precio: 60000,
    duracionMin: 75,
    bloques: 2,
    agenda: AGENDA_TINTURA,
  },
];

// ---------------------------------------------------------------------------
// Expansión y validación
// ---------------------------------------------------------------------------

function aMinutos(hora: string): number {
  const m = /^(\d{2}):(\d{2})$/.exec(hora);
  if (!m) throw new Error(`Hora mal escrita: "${hora}". Se espera HH:mm.`);
  return Number(m[1]) * 60 + Number(m[2]);
}

function aHora(minutos: number): string {
  const h = Math.floor(minutos / 60);
  const m = minutos % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

/**
 * Expande "09:20-12:00" a ["09:20","10:00","10:40","11:20","12:00"].
 * Los dos extremos son turnos válidos: la hora de cierre es el último turno
 * que el barbero toma, no la hora en que cierra el local.
 */
function expandirRango(rango: string, paso: number, contexto: string): string[] {
  const partes = rango.split('-');
  if (partes.length !== 2) {
    throw new Error(`Rango mal escrito en ${contexto}: "${rango}". Se espera "HH:mm-HH:mm".`);
  }

  const desde = aMinutos(partes[0]);
  const hasta = aMinutos(partes[1]);
  if (hasta < desde) {
    throw new Error(`Rango invertido en ${contexto}: "${rango}".`);
  }

  // Los dos extremos tienen que caer en la grilla, o se generarían turnos que
  // nunca encastran con los demás.
  const base = aMinutos(PRIMER_TURNO);
  for (const [etiqueta, valor] of [
    ['inicio', desde],
    ['fin', hasta],
  ] as const) {
    if ((valor - base) % paso !== 0 || valor < base) {
      throw new Error(
        `El ${etiqueta} del rango "${rango}" en ${contexto} no cae en la grilla. ` +
          `Los turnos van de ${paso} en ${paso} minutos desde las ${PRIMER_TURNO}.`,
      );
    }
  }

  const horarios: string[] = [];
  for (let t = desde; t <= hasta; t += paso) horarios.push(aHora(t));
  return horarios;
}

/** Convierte la agenda compacta de un servicio en pares (díaSemana, hora). */
function expandirAgenda(
  agenda: Agenda,
  paso: number,
  nombreServicio: string,
): Array<{ diaSemana: number; hora: string }> {
  const filas: Array<{ diaSemana: number; hora: string }> = [];
  const vistos = new Set<string>();

  for (const [clave, rangos] of Object.entries(agenda)) {
    for (const abreviatura of clave.split(',')) {
      const dia = abreviatura.trim() as Dia;
      const diaSemana = DIAS[dia];
      if (diaSemana === undefined) {
        throw new Error(
          `Día desconocido "${dia}" en ${nombreServicio}. Use dom, lun, mar, mie, jue, vie o sab.`,
        );
      }

      for (const rango of rangos) {
        for (const hora of expandirRango(rango, paso, `${nombreServicio} / ${dia}`)) {
          const llave = `${diaSemana}-${hora}`;
          if (vistos.has(llave)) {
            throw new Error(
              `Horario repetido en ${nombreServicio}: ${dia} ${hora}. Hay dos rangos que se pisan.`,
            );
          }
          vistos.add(llave);
          filas.push({ diaSemana, hora });
        }
      }
    }
  }

  return filas;
}

// ---------------------------------------------------------------------------
// Escritura
// ---------------------------------------------------------------------------

async function main(): Promise<void> {
  const barberia = await prisma.barberia.upsert({
    where: { telefono: BARBERIA.telefono },
    update: BARBERIA,
    create: BARBERIA,
  });
  console.log(`Barbería: ${barberia.nombre} (${barberia.id})`);

  let totalHorarios = 0;

  for (const [indice, s] of SERVICIOS.entries()) {
    if (s.nombreCorto.length > 24) {
      throw new Error(
        `El nombre corto "${s.nombreCorto}" tiene ${s.nombreCorto.length} caracteres. ` +
          'Una fila de lista de WhatsApp admite 24.',
      );
    }

    const servicio = await prisma.servicio.upsert({
      where: { barberiaId_nombre: { barberiaId: barberia.id, nombre: s.nombre } },
      update: {
        nombreCorto: s.nombreCorto,
        categoria: s.categoria,
        precio: new Prisma.Decimal(s.precio),
        duracionMin: s.duracionMin,
        bloques: s.bloques,
        orden: indice,
        activo: true,
      },
      create: {
        barberiaId: barberia.id,
        nombre: s.nombre,
        nombreCorto: s.nombreCorto,
        categoria: s.categoria,
        precio: new Prisma.Decimal(s.precio),
        duracionMin: s.duracionMin,
        bloques: s.bloques,
        orden: indice,
      },
    });

    // Los horarios son datos derivados de la declaración: se regeneran enteros
    // en vez de intentar reconciliarlos uno por uno.
    const filas = expandirAgenda(s.agenda, BARBERIA.bloqueMinutos, s.nombre);
    await prisma.$transaction([
      prisma.horarioServicio.deleteMany({ where: { servicioId: servicio.id } }),
      prisma.horarioServicio.createMany({
        data: filas.map((f) => ({ servicioId: servicio.id, ...f })),
      }),
    ]);

    totalHorarios += filas.length;
    console.log(`  ${s.nombre.padEnd(30)} ${String(filas.length).padStart(3)} horarios`);
  }

  console.log(`\n${SERVICIOS.length} servicios, ${totalHorarios} horarios.`);
}

main()
  .catch((e) => {
    console.error('\nEl seed falló y no se escribió nada incompleto:\n');
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
