import type { PrismaClient } from '@prisma/client';
import { armarSystemPrompt } from '../agent/systemPrompt';
import type { LeerDatosDeLaBarberia } from '../agent/claude.client';
import type { Agente } from '../conversation/orchestrator';
import type { PropuestaPendiente } from '../conversation/state';
import { aUtc, fechasEntre } from '../domain/time';
import { CASOS, type CasoDeEvaluacion } from './casos';
import { CASOS_NO_VOY_A_PODER } from './casos-no-voy-a-poder';
import type { NombreDeCorpus } from '../simulador/entrada';
import { servicioDeLaPropuesta } from './contexto';
import { contar, correrLote, type UsoDeTokens } from './correr';
import { formatearReporte } from './reporte';

/**
 * `npm run simular -- --lote`: el conjunto de T50 contra el agente (T51).
 *
 * Este archivo es **cableado**, como `simulador/cli.ts` y `export/cli.ts`: arma
 * la propuesta contra el seed, llama al recorrido e imprime. Lo que se puede
 * probar vive al lado y tiene tests —`contexto.ts`, `correr.ts`, `reporte.ts`—.
 *
 * Con el maniquí corre gratis y el número es bajísimo, porque decide siempre lo
 * mismo: eso es lo que prueba la plomería. Con `--claude` es la medición de
 * RF-6.7, y cada caso es una llamada a la API.
 */

/** La hora de la tarjeta de los casos que piden propuesta. */
const HORA_DE_LA_PROPUESTA = '10:40';

/** Lo mismo que le da `preparar_turno` en producción (`preparar-turno.ts`). */
const HORAS_PARA_CONFIRMAR = 6;

export interface BarberiaDelLote {
  id: string;
  nombre: string;
  telefonoAdmin: string;
  zonaHoraria: string;
}

export interface PuertosDelCableado {
  db: Pick<PrismaClient, 'servicio'>;
  agente: Agente;
  leerDatos: LeerDatosDeLaBarberia;
  barberia: BarberiaDelLote;
  /** `null` cuando corre con el maniquí. */
  modelo: string | null;
  tokens?: () => UsoDeTokens;
  escribir?: (linea: string) => void;
  /** Cuál conjunto correr. Por omisión el de T50, que es el de siempre (A7). */
  corpus?: NombreDeCorpus;
}

/**
 * Los dos conjuntos, por nombre.
 *
 * `armarLaPropuesta` sigue mirando el de T50 aunque se corra el otro: es quien
 * resuelve el `servicioId` contra el seed, y el de RF-1.1 no declara ninguna
 * propuesta. Pedirle una propuesta al corpus que no la usa no cuesta nada y
 * mantiene un solo camino de armado.
 */
const CORPUS: Record<NombreDeCorpus, CasoDeEvaluacion[]> = {
  mapeo: CASOS,
  'no-voy-a-poder': CASOS_NO_VOY_A_PODER,
};

export async function correrElLote(puertos: PuertosDelCableado): Promise<void> {
  const escribir = puertos.escribir ?? ((linea: string) => console.log(linea));
  const ahora = new Date();

  const { propuesta, motivo } = await armarLaPropuesta(puertos, ahora);
  const nombre = puertos.corpus ?? 'mapeo';
  const casos = CORPUS[nombre];

  escribir(
    `Corriendo ${casos.length} casos del corpus \`${nombre}\` de a uno contra ` +
      `${puertos.modelo ?? 'el maniquí'}. Esto tarda.`,
  );
  if (motivo !== null) escribir(`· sin propuesta pendiente: ${motivo}`);

  const resultado = await correrLote(casos, {
    agente: puertos.agente,
    barberia: puertos.barberia,
    ahora,
    modelo: puertos.modelo,
    propuesta,
    motivoSinPropuesta: motivo,
    tokens: puertos.tokens,
    // Sin esto son más de un minuto de consola muda, y no se sabe si avanza.
    avisar: (caso, hechos, total) =>
      escribir(`  ${String(hechos).padStart(2)}/${total}  ${marca(caso.veredicto)}  ${caso.id}`),
  });

  escribir('');
  escribir(formatearReporte(resultado, puertos.barberia));

  // Para que una corrida que no llegó al umbral no se pueda confundir con una
  // que sí, ni en la consola ni en un script.
  const conteo = contar(resultado);
  if (conteo.porcentajeGlobal === null || conteo.porcentajeGlobal < 90) process.exitCode = 1;
}

function marca(veredicto: 'acierto' | 'falla' | 'no_medido'): string {
  if (veredicto === 'acierto') return 'ok ';
  return veredicto === 'falla' ? 'NO ' : '·· ';
}

/**
 * La propuesta pendiente de los casos que la declaran, resuelta contra la base.
 *
 * Dos candados hacen que el bloque del prompt desaparezca **en silencio**
 * (`systemPrompt.ts`): que el servicio no esté entre los activos de la
 * barbería, y que la propuesta ya haya vencido. Por eso acá no alcanza con
 * armarla: se arma y después se **verifica contra el prompt de verdad** que el
 * bloque haya salido. Si no salió, se devuelve el motivo y esos casos no se
 * miden, que es lo honesto: preguntarle a un modelo que no sabe que hay un
 * turno esperando si lo quiere confirmar no mide nada y se paga igual.
 */
async function armarLaPropuesta(
  puertos: PuertosDelCableado,
  ahora: Date,
): Promise<{ propuesta: PropuestaPendiente | null; motivo: string | null }> {
  const servicios = await puertos.db.servicio.findMany({
    where: { barberiaId: puertos.barberia.id, activo: true },
    select: { id: true, nombre: true },
    orderBy: { orden: 'asc' },
  });

  const servicio = servicioDeLaPropuesta(CASOS, servicios);
  if (servicio === null) {
    return {
      propuesta: null,
      motivo: 'ningún servicio activo de la barbería coincide con el de la tarjeta de los casos',
    };
  }

  // "Mañana" en la zona de la barbería, que es lo que dice la tarjeta. El día
  // siguiente se saca con `fechasEntre` y no a mano: la aritmética con zona
  // horaria vive en `domain/time.ts` y en ningún otro lado (D8).
  const manana = fechasEntre(
    ahora,
    new Date(ahora.getTime() + 36 * 60 * 60 * 1_000),
    puertos.barberia.zonaHoraria,
  )[1];

  const propuesta: PropuestaPendiente = {
    servicioId: servicio.id,
    inicio: aUtc(manana, HORA_DE_LA_PROPUESTA, puertos.barberia.zonaHoraria),
    expiraEn: new Date(ahora.getTime() + HORAS_PARA_CONFIRMAR * 60 * 60 * 1_000),
    nombreTercero: null,
  };

  const datos = await puertos.leerDatos(puertos.barberia.id);
  const prompt = armarSystemPrompt({ ...datos, ahora, propuesta, turnoOfrecido: false });
  if (!prompt.includes('UN TURNO ESPERANDO EL SÍ')) {
    return {
      propuesta: null,
      motivo: 'la propuesta se armó pero el prompt no la muestra: el bloque se cayó en silencio',
    };
  }

  return { propuesta, motivo: null };
}
