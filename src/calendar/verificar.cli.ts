import { leerEnvGoogle } from '../config/env.google';
import { crearClienteDeCalendario, crearEventosDeGoogle } from './google.client';
import { interpretarArgumentosDeVerificacion } from './entrada';

const CLAVE_DE_PRUEBA = 'verificacion';
const MARCA = `${CLAVE_DE_PRUEBA}=${Date.now()}`;
const ANIOS_ADELANTE = 2;
const DURACION_MINUTOS = 40;

interface Paso {
  nombre: string;
  ok: boolean;
  detalle: string;
}

const pasos: Paso[] = [];

async function intentar(nombre: string, fn: () => Promise<string>): Promise<boolean> {
  try {
    const detalle = await fn();
    pasos.push({ nombre, ok: true, detalle });
    console.log(`  ok   ${nombre}${detalle === '' ? '' : ` — ${detalle}`}`);
    return true;
  } catch (error) {
    const detalle = error instanceof Error ? error.message : String(error);
    pasos.push({ nombre, ok: false, detalle });
    console.error(`  FALLA ${nombre} — ${detalle}`);
    return false;
  }
}

function ventanaDePrueba(): { inicio: Date; fin: Date } {
  const inicio = new Date();
  inicio.setFullYear(inicio.getFullYear() + ANIOS_ADELANTE);
  inicio.setUTCHours(13, 0, 0, 0);

  return { inicio, fin: new Date(inicio.getTime() + DURACION_MINUTOS * 60_000) };
}

function fallar(mensaje: string): never {
  console.error(mensaje);
  process.exit(1);
}

async function verificar(): Promise<void> {
  const leido = interpretarArgumentosDeVerificacion(process.argv.slice(2));
  if (!leido.ok) fallar(leido.error);

  const { calendarId } = leido.opciones;

  let credenciales;
  try {
    credenciales = leerEnvGoogle();
  } catch (error) {
    fallar(error instanceof Error ? error.message : String(error));
  }

  const cliente = crearClienteDeCalendario({
    eventos: crearEventosDeGoogle(credenciales),
  });

  console.log(`Verificando contra ${calendarId}`);
  console.log(`Entrando como ${credenciales.email}\n`);

  const { inicio, fin } = ventanaDePrueba();
  let eventId: string | null = null;

  try {
    const puedeLeer = await intentar('La credencial entra y el calendario se ve', async () => {
      const eventos = await cliente.listarEventos({
        calendarId,
        desde: new Date(),
        hasta: new Date(Date.now() + 86_400_000),
      });
      return `${eventos.length} evento(s) en las próximas 24 h`;
    });

    if (!puedeLeer) {
      console.error('\nSin lectura no hay nada más que probar. Revisá que el calendario esté');
      console.error(`compartido con ${credenciales.email} con permiso de hacer cambios,`);
      console.error('y que la API de Calendar esté habilitada en el proyecto.');
      return resumen();
    }

    const creado = await intentar('Crear un evento con la marca propia', async () => {
      eventId = await cliente.crearEvento({
        calendarId,
        evento: {
          summary: 'Verificación del agente — se borra sola',
          description: 'La creó npm run calendario:verificar. Si quedó, se puede borrar a mano.',
          start: { dateTime: inicio.toISOString() },
          end: { dateTime: fin.toISOString() },
          extendedProperties: { private: { [CLAVE_DE_PRUEBA]: MARCA.split('=')[1] } },
        },
      });
      return `id ${eventId}`;
    });

    if (!creado) return resumen();

    await intentar('Encontrarlo filtrando por la propiedad extendida', async () => {
      const encontrados = await cliente.listarEventos({
        calendarId,
        desde: new Date(inicio.getTime() - 86_400_000),
        hasta: new Date(fin.getTime() + 86_400_000),
        propiedadPrivada: MARCA,
      });

      if (encontrados.length !== 1) {
        throw new Error(`se esperaba 1 evento con la marca y vinieron ${encontrados.length}`);
      }
      return `"${encontrados[0].summary}"`;
    });

    await intentar('Cambiarle el título con patch', async () => {
      if (eventId === null) throw new Error('sin id no se puede');
      await cliente.actualizarEvento({
        calendarId,
        eventId,
        cambios: { summary: 'Verificación del agente — título cambiado' },
      });
      return '';
    });

    await intentar('El cambio quedó y la marca sigue', async () => {
      const encontrados = await cliente.listarEventos({
        calendarId,
        desde: new Date(inicio.getTime() - 86_400_000),
        hasta: new Date(fin.getTime() + 86_400_000),
        propiedadPrivada: MARCA,
      });

      const titulo = encontrados[0]?.summary ?? '';
      if (!titulo.includes('título cambiado')) {
        throw new Error(`el título no cambió: "${titulo}"`);
      }
      return `"${titulo}"`;
    });
  } finally {
    if (eventId !== null) {
      const id = eventId;
      await intentar('Borrarlo', async () => {
        await cliente.borrarEvento({ calendarId, eventId: id });
        eventId = null;
        return '';
      });

      await intentar('Ya no está', async () => {
        const quedan = await cliente.listarEventos({
          calendarId,
          desde: new Date(inicio.getTime() - 86_400_000),
          hasta: new Date(fin.getTime() + 86_400_000),
          propiedadPrivada: MARCA,
        });

        if (quedan.length !== 0) throw new Error(`quedaron ${quedan.length}`);
        return '';
      });
    }

    resumen();
  }
}

function resumen(): void {
  const ok = pasos.filter((p) => p.ok).length;
  console.log(`\n${ok} de ${pasos.length} pasos OK`);

  if (ok !== pasos.length) {
    console.error('\nLo que falló:');
    for (const paso of pasos.filter((p) => !p.ok)) {
      console.error(`  - ${paso.nombre}: ${paso.detalle}`);
    }
    process.exitCode = 1;
  }
}

void verificar();
