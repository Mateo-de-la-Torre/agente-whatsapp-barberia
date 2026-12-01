import type { calendar_v3 } from 'googleapis';
import { leerEnvGoogle } from '../config/env.google';
import { crearClienteDeCalendario, crearEventosDeGoogle } from './google.client';
import { interpretarArgumentosDeEspionaje } from './entrada';

function fallar(mensaje: string): never {
  console.error(mensaje);
  process.exit(1);
}

function cuando(evento: calendar_v3.Schema$Event): string {
  const inicio = evento.start?.dateTime ?? evento.start?.date ?? '?';
  const fin = evento.end?.dateTime ?? evento.end?.date ?? '?';
  const diaCompleto = evento.start?.date !== undefined && evento.start?.date !== null;

  return `${inicio} → ${fin}${diaCompleto ? '  [día completo]' : ''}`;
}

function propiedades(evento: calendar_v3.Schema$Event): string {
  const privadas = evento.extendedProperties?.private ?? {};
  const claves = Object.keys(privadas);

  return claves.length === 0 ? '—' : claves.map((k) => `${k}=${privadas[k]}`).join(' ');
}

async function espiar(): Promise<void> {
  const leido = interpretarArgumentosDeEspionaje(process.argv.slice(2));
  if (!leido.ok) fallar(leido.error);

  const { calendarId, dias } = leido.opciones;

  let credenciales;
  try {
    credenciales = leerEnvGoogle();
  } catch (error) {
    fallar(error instanceof Error ? error.message : String(error));
  }

  const cliente = crearClienteDeCalendario({
    eventos: crearEventosDeGoogle(credenciales),
  });

  const desde = new Date();
  const hasta = new Date(desde.getTime() + dias * 86_400_000);

  console.log(`Leyendo ${calendarId}`);
  console.log(`Entrando como ${credenciales.email}`);
  console.log(`Ventana: ${desde.toISOString()} → ${hasta.toISOString()} (${dias} días)\n`);

  let eventos: calendar_v3.Schema$Event[];
  try {
    eventos = await cliente.listarEventos({ calendarId, desde, hasta });
  } catch (error) {
    fallar(error instanceof Error ? error.message : String(error));
  }

  if (eventos.length === 0) {
    console.log('No hay ningún evento en esa ventana.');
    return;
  }

  console.log(`${eventos.length} evento(s):\n`);

  for (const evento of eventos) {
    console.log(`"${evento.summary ?? '(sin título)'}"`);
    console.log(`  cuando        ${cuando(evento)}`);
    console.log(`  transparency  ${evento.transparency ?? '(ausente, o sea opaque: OCUPA)'}`);
    console.log(`  eventType     ${evento.eventType ?? '(ausente, o sea default)'}`);
    console.log(`  status        ${evento.status ?? '—'}`);
    console.log(`  creator       ${evento.creator?.email ?? '—'}`);
    console.log(`  recurringEventId ${evento.recurringEventId ?? '—'}`);
    console.log(`  private       ${propiedades(evento)}`);
    console.log('');
  }

  console.log('Qué ocupa y qué no lo decide src/calendar/evento.ts, que es la tarea C9.');
  console.log('Hasta entonces esto imprime los campos crudos y el juicio lo hace quien lee.');
}

void espiar();
