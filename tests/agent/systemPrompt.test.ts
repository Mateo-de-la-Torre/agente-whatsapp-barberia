import { describe, expect, it } from 'vitest';
import { NOMBRES_DE_HERRAMIENTAS } from '../../src/agent/tools';
import {
  armarSystemPrompt,
  type BarberiaDelPrompt,
  bloquesDinamicos,
  bloquesEstaticos,
  elPromptEstatico,
  type ServicioDelPrompt,
} from '../../src/agent/systemPrompt';
import type { MudanzaPendiente } from '../../src/conversation/state';

/**
 * El system prompt: lo único que le dice al modelo con qué barbería trabaja.
 *
 * Es una función y no una constante por dos razones distintas: los datos son
 * por inquilino y no pueden estar en el código (principio 5, RNF-3), y la fecha
 * cambia en cada llamada. Lo segundo es lo que hace posible RF-2.15: quien
 * interpreta "el sábado tipo 5" es Claude, y para eso necesita saber qué día es
 * hoy en la zona de la barbería.
 *
 * Todo lo de acá es puro: entra una barbería, unos servicios y un instante, y
 * sale texto.
 */

const FUNES: BarberiaDelPrompt = {
  nombre: 'Barbería de Funes',
  direccion: 'San Martín 1234, Funes',
  zonaHoraria: 'America/Argentina/Cordoba',
  ventanaReservaDias: 14,
  anticipacionMinimaMin: 60,
  // Martes a sábado, como el piloto: domingo y lunes no trabaja.
  diasQueAtiende: [2, 3, 4, 5, 6],
  horasCancelacionSinCargo: 4,
  pctPenalidadCancelacion: 50,
  pctPenalidadNoShow: 100,
};

/**
 * Los ocho del piloto (`docs/datos-barberia.md`), **sin precio y sin duracion**:
 * el prompt no los recibe, que es de lo que se trata T51b.
 */
const SERVICIOS: ServicioDelPrompt[] = [
  { id: 'srv-1', nombre: 'Corte de pelo', categoria: 'Cortes de pelo' },
  { id: 'srv-2', nombre: 'Corte de pelo a tijera', categoria: 'Cortes de pelo' },
  { id: 'srv-3', nombre: 'Corte de pelo + barba', categoria: 'Cortes de pelo' },
  { id: 'srv-4', nombre: 'Perfilado y arreglo de barba', categoria: 'Emprolijamiento de barba' },
  { id: 'srv-5', nombre: 'Afeitado de barba', categoria: 'Emprolijamiento de barba' },
  { id: 'srv-6', nombre: 'Global', categoria: 'Tintura' },
  { id: 'srv-7', nombre: 'Mechas blancas/grises', categoria: 'Tintura' },
  { id: 'srv-8', nombre: 'Mechas rubias', categoria: 'Tintura' },
];

/** Domingo 18 de octubre de 2026, 14:30 en Funes (17:30 UTC). */
const AHORA = new Date('2026-10-18T17:30:00Z');

function promptDeFunes(): string {
  return armarSystemPrompt({ barberia: FUNES, servicios: SERVICIOS, ahora: AHORA });
}

describe('el sí que no es un sí al cancelar (T52f)', () => {
  it('un mensaje que repite el pedido no cuenta como confirmación', () => {
    // Medido el 2026-11-14: `cancelar_turno {confirmado: true}` se disparó con
    // *“lo quiero cambiar por viernes a las 12 te dije”*, que es un reclamo. La
    // cláusula que lo causó se ganó midiendo —sin ella el modelo repite el
    // aviso y el turno queda en pie para siempre— así que **se agrega, no se
    // afloja**: queda intacta y se le suma el caso que la pasaba de largo.
    const prompt = promptDeFunes();

    expect(prompt).toMatch(/repite|reclama|insiste/i);
    expect(prompt).toMatch(/no es un sí/i);
  });

  it('y la cláusula que lo contrario sigue en pie', () => {
    // El otro lado de la balanza: aflojarla de más devuelve el “¿te lo cancelo?”
    // eterno, que es lo que ese texto vino a matar.
    expect(promptDeFunes()).toMatch(/ese primer paso ya está hecho/i);
  });
});

describe('la mudanza a medio hacer (T52f)', () => {
  const MUDANZA = {
    servicioId: SERVICIOS[0]?.id ?? '',
    inicio: new Date('2026-10-23T15:00:00.000Z'),
    nombreTercero: null,
    turnoId: 'trn-el-que-bloquea',
    /** El martes a las 10:00 de Funes: el horario que el cliente soltó. */
    inicioViejo: new Date('2026-10-20T13:00:00.000Z'),
    /** La segunda mitad: el viejo ya se canceló y falta el nuevo (A24). */
    viejoCancelado: true,
    expiraEn: new Date(AHORA.getTime() + 60 * 60 * 1000),
  };

  function conMudanza(mudanza: MudanzaPendiente | null): string {
    return armarSystemPrompt({
      barberia: FUNES,
      servicios: SERVICIOS,
      ahora: AHORA,
      mudanza,
    });
  }

  it('le dice qué turno falta preparar, con día y hora', () => {
    // Es la otra mitad del arreglo: el texto de la cancelación pregunta y
    // **el modelo tiene que saber qué preparar cuando el cliente diga que
    // sí**. Sin esto, el sí llega a un modelo que no sabe de qué se habla.
    const prompt = conMudanza(MUDANZA);

    expect(prompt).toMatch(/12:00/);
    expect(prompt).toMatch(/preparar_turno/);
  });

  it('sin mudanza no dice nada', () => {
    // Una instrucción que no aplica es ruido que compite con las que sí: es
    // el criterio de los otros bloques condicionales de este archivo.
    expect(conMudanza(null)).not.toMatch(/preparar_turno/);
  });

  it('con el turno viejo todavía en pie, el bloque no sale (A24)', () => {
    // **El bloque describe la segunda mitad y nada más.** Dice *"el turno que
    // tenía ya se canceló"* y *"falta la última mitad"*, y eso con el viejo en
    // pie es falso: el modelo le contestaría al cliente que su turno ya no
    // está mientras lo sigue teniendo, y encima lo mandaría a preparar un
    // horario que hasta que ese turno no se cancele no se puede tomar.
    //
    // Hasta A24 el caso no existía porque el único que escribía la mudanza lo
    // hacía a un ciclo de la cancelación. El productor nuevo —el horario que
    // pisa un turno suyo (A23)— anota con el viejo entero y puede no
    // cancelarse nunca, así que la mitad se mira.
    const enPie = { ...MUDANZA, viejoCancelado: false };
    const prompt = conMudanza(enPie);

    expect(prompt).not.toMatch(/preparar_turno/);
    expect(prompt).not.toMatch(/ya se cancel/i);
  });

  it('una mudanza vencida no sale', () => {
    const vencida = { ...MUDANZA, expiraEn: new Date(AHORA.getTime() - 1000) };

    expect(conMudanza(vencida)).not.toMatch(/preparar_turno/);
  });

  it('si el servicio ya no está en la lista, no se nombra', () => {
    // Mismo criterio que la propuesta: el barbero pudo darlo de baja en el
    // medio, y ofrecer algo que ya no existe manda al modelo contra un
    // `SERVICIO_INEXISTENTE`.
    const deOtro = { ...MUDANZA, servicioId: 'srv-que-no-existe' };

    expect(conMudanza(deOtro)).not.toMatch(/preparar_turno/);
  });

  describe('y el que se arrepiente (RF-2.6, A13)', () => {
    it('nombra el horario que soltó, con día y hora', () => {
      // El que dice *"uy no, mejor dejame el de antes"* no repite la hora: la
      // dijimos nosotros. Si el bloque no la nombra, el modelo tiene que
      // acordarse de un dato que el sistema sí tiene escrito, que es
      // exactamente lo que T52f dejó de hacer.
      const prompt = conMudanza(MUDANZA);

      expect(prompt).toMatch(/10:00/);
      expect(prompt).toMatch(/arrepiente|se arrepient/i);
    });

    it('le dice que ese horario no quedó guardado', () => {
      // **La mitad de RF-2.6 que es del prompt.** El turno viejo ya está
      // cancelado y su horario volvió al mundo: contestarle *"listo, te lo
      // dejé como estaba"* sin preparar nada lo manda a la barbería sin
      // turno, que es el agujero del 2026-11-14 por el otro lado.
      const prompt = conMudanza(MUDANZA);

      expect(prompt).toMatch(/no (está|quedó) guardado/i);
      expect(prompt).toMatch(/preparar_turno/);
    });

    it('una mudanza de antes de A13 no inventa qué horario era', () => {
      // Las que ya están en la columna `Json` no traen el dato. Sin él no se
      // nombra ninguna hora vieja: el bloque sigue sirviendo para la otra
      // mitad —qué preparar si dice que sí— y nada más.
      const vieja = { ...MUDANZA, inicioViejo: null };
      const prompt = conMudanza(vieja);

      expect(prompt).toMatch(/preparar_turno/);
      expect(prompt).not.toMatch(/10:00/);
      expect(prompt).not.toMatch(/arrepiente/i);
    });
  });
});

describe('quién le escribe (T52j)', () => {
  /** El prompt para un cliente con nombre guardado. */
  function paraCliente(nombre: string | null): string {
    return armarSystemPrompt({
      barberia: FUNES,
      servicios: SERVICIOS,
      ahora: AHORA,
      cliente: { nombre },
    });
  }

  it('cuando la base lo tiene, el nombre viaja al modelo', () => {
    // El bug del 2026-11-18: el ejecutor sabía que era Mateo y no le pidió el
    // nombre, y treinta segundos después el modelo contestó “no tengo tu
    // nombre registrado”. El dato llegaba hasta la puerta del modelo y se
    // quedaba afuera.
    expect(paraCliente('Mateo')).toContain('Mateo');
  });

  it('le dice que ya lo tiene guardado, no solo cómo se llama', () => {
    // Saber el nombre y saber que **ya está registrado** no es lo mismo: lo
    // segundo es lo que evita que se lo vuelva a pedir. La frase va entera y
    // no como alternativas sueltas: con un `guardado|registrado` el texto
    // pasaba igual sin decir que ya lo tiene, porque más abajo dice “no le
    // digas que no lo tenés registrado”.
    expect(paraCliente('Mateo')).toContain('ya lo tenés guardado');
  });

  it('un nombre en blanco se trata como si no lo tuviera', () => {
    // Un `nombre` con espacios no es un nombre, y sin esto el prompt diría
    // “Se llama , y ya lo tenés guardado”: el modelo saluda a nadie.
    const prompt = paraCliente('   ');

    expect(prompt).toMatch(/no sabés cómo se llama/i);
    expect(prompt).not.toContain('Se llama');
  });

  it('sin nombre, lo dice en vez de callarse', () => {
    // Omitir el bloque dejaría al modelo sin distinguir “no te lo pasaron” de
    // “no tiene”, y en la duda un modelo saluda con cualquier cosa.
    const prompt = paraCliente(null);

    expect(prompt).toMatch(/no sabés cómo se llama|todavía no/i);
    expect(prompt).not.toContain('null');
  });

  it('sin el dato del cliente, el prompt sigue armando', () => {
    // El lote (T51) y los tests del ciclo llaman sin cliente. Si esto tirara,
    // la medición de RF-6.7 se caería entera.
    const prompt = armarSystemPrompt({ barberia: FUNES, servicios: SERVICIOS, ahora: AHORA });

    expect(prompt).not.toContain('QUIÉN TE ESCRIBE');
    // Y no deja un hueco donde habría ido el bloque: los bloques se separan con
    // dos saltos, así que tres seguidos son uno vacío en el medio.
    expect(prompt).not.toMatch(/\n\n\n/);
  });

  it('sin nombre, le prohibe pedirlo de entrada (regresión medida de T52j)', () => {
    // Medido con `--claude` el 2026-11-18: con la primera versión de este
    // bloque, **2 de 4** corridas contestaron “¿cómo te llamás?” a un “hola,
    // quiero sacar un turno”, y sin el bloque 0 de 3. Decirle que no lo tiene
    // guardado lo empuja a salir a buscarlo, y el nombre recién hace falta al
    // tomar el turno —ahí lo pide `confirmar_turno` con `pedirNombre`—.
    const prompt = paraCliente(null);

    expect(prompt).toMatch(/no se lo preguntes de entrada/i);
    expect(prompt).toMatch(/formulario/i);
  });

  it('le pide saludar con el nombre', () => {
    expect(paraCliente('Mateo')).toMatch(/salud/i);
  });

  it('con nombre y apellido, le dice que salude con el primero', () => {
    // T51e hizo que el apellido vuelva a guardarse, así que el campo puede
    // traer los dos. “Hola, Mateo de la Torre” no lo dice nadie.
    const prompt = paraCliente('Mateo de la Torre');

    expect(prompt).toContain('Mateo de la Torre');
    expect(prompt).toMatch(/primer nombre/i);
  });

  it('no nombra ninguna de las ocho herramientas', () => {
    // La regla del archivo: el contrato de cada herramienta vive en su
    // descripción (T32, T33). Una segunda copia acá se desactualiza sola.
    const prompt = paraCliente('Mateo') + paraCliente(null);

    for (const herramienta of NOMBRES_DE_HERRAMIENTAS) {
      expect(prompt).not.toContain(herramienta);
    }
  });
});

describe('con qué barbería trabaja', () => {
  it('la nombra y dice dónde queda', () => {
    const prompt = promptDeFunes();

    expect(prompt).toContain('Barbería de Funes');
    expect(prompt).toContain('San Martín 1234, Funes');
  });

  it('no recibe datos internos del inquilino', () => {
    // El teléfono del barbero, el id de la barbería y el `phone_number_id` de
    // Meta no le sirven al modelo y uno de ellos es un dato personal. Que la
    // entrada sea cerrada es lo que impide que entren por descuido el día que
    // alguien le pase la fila de Prisma completa.
    expect(() =>
      armarSystemPrompt({
        // @ts-expect-error: `telefonoAdmin` no es parte de lo que el prompt recibe.
        barberia: { ...FUNES, telefonoAdmin: '543411111111' },
        servicios: SERVICIOS,
        ahora: AHORA,
      }),
    ).not.toThrow();
  });
});

describe('cuándo es ahora (RF-2.15)', () => {
  it('dice la fecha y la hora locales de la barbería', () => {
    const prompt = promptDeFunes();

    expect(prompt).toContain('domingo 18 de octubre de 2026');
    expect(prompt).toContain('14:30');
  });

  it('la hora es la de la barbería, no la del servidor', () => {
    const enMadrid = armarSystemPrompt({
      barberia: { ...FUNES, zonaHoraria: 'Europe/Madrid' },
      servicios: SERVICIOS,
      ahora: AHORA,
    });

    expect(enMadrid).toContain('19:30');
    expect(enMadrid).not.toContain('14:30');
  });

  it('a la noche no se adelanta al día siguiente', () => {
    // 02:00 UTC del 19 son las 23:00 del 18 en Funes. Con la fecha de UTC, el
    // modelo resolvería "mañana" un día de más y ofrecería turnos del día
    // equivocado toda la noche.
    const prompt = armarSystemPrompt({
      barberia: FUNES,
      servicios: SERVICIOS,
      ahora: new Date('2026-10-19T02:00:00Z'),
    });

    expect(prompt).toContain('domingo 18 de octubre de 2026');
    expect(prompt).toContain('23:00');
    expect(prompt).not.toContain('19 de octubre');
  });

  it('un día de un dígito se escribe sin el cero', () => {
    // La fecha local viene como `2027-01-05`; "05 de enero" se lee a máquina.
    const prompt = armarSystemPrompt({
      barberia: FUNES,
      servicios: SERVICIOS,
      ahora: new Date('2027-01-05T15:00:00Z'),
    });

    expect(prompt).toContain('5 de enero de 2027');
    expect(prompt).not.toContain('05 de enero');
  });

  it('le dice que resuelva las fechas relativas contra esa referencia', () => {
    expect(promptDeFunes()).toMatch(/mañana|el sábado|la semana que viene/i);
  });

  it('nombra la zona, para que no la adivine', () => {
    expect(promptDeFunes()).toContain('America/Argentina/Cordoba');
  });

  it('el instante entra por parámetro: el mismo pedido da el mismo texto', () => {
    // Si leyera el reloj adentro, dos llamadas del mismo ciclo podrían decir
    // horas distintas y no habría forma de reproducir un prompt para depurar.
    expect(promptDeFunes()).toBe(promptDeFunes());
  });
});

describe('qué se puede reservar', () => {
  it('dice la ventana de reserva y la anticipación mínima', () => {
    const prompt = promptDeFunes();

    expect(prompt).toContain('14 días');
    expect(prompt).toContain('1 hora');
  });

  it('las dos salen de la configuración, no del código', () => {
    const otra = armarSystemPrompt({
      barberia: { ...FUNES, ventanaReservaDias: 30, anticipacionMinimaMin: 90 },
      servicios: SERVICIOS,
      ahora: AHORA,
    });

    expect(otra).toContain('30 días');
    expect(otra).toContain('1 hora y 30 minutos');
    expect(otra).not.toContain('14 días');
  });

  it('nunca escribe "1 horas"', () => {
    // El singular no es cosmético: el prompt es lo que fija el registro con el
    // que el modelo le va a escribir al cliente.
    expect(promptDeFunes()).not.toContain('1 horas');
  });

  it('una anticipación en minutos se dice en minutos', () => {
    const otra = armarSystemPrompt({
      barberia: { ...FUNES, anticipacionMinimaMin: 45 },
      servicios: SERVICIOS,
      ahora: AHORA,
    });

    expect(otra).toContain('45 minutos');
  });
});

describe('qué días atiende (RF-2.10)', () => {
  /**
   * El renglón de los días, y no el bloque AHORA entero: *"pasalo igual a las
   * herramientas"* ya estaba ahí por la ventana de reserva, así que preguntarle
   * al bloque dejaba pasar un test que no medía nada.
   */
  function reglaDeLosDias(): string {
    const renglones = promptDeFunes()
      .split('\n')
      .filter((renglon) => renglon.startsWith('Atiende '));

    expect(renglones, 'el renglón de los días').toHaveLength(1);

    return renglones[0] ?? '';
  }

  it('dice con nombre los días que atiende', () => {
    const regla = reglaDeLosDias();

    for (const dia of ['martes', 'miércoles', 'jueves', 'viernes', 'sábado']) {
      expect(regla, dia).toContain(dia);
    }
  });

  it('prohíbe ofrecer un día cerrado, que es el bug que trajo esta tarea', () => {
    // La corrida de T51c: a *"el finde"* contestó **"¿Te viene bien el domingo
    // 8 o el sábado 14?"** y esta barbería no atiende los domingos. De los
    // cuatro fallos de esa corrida era el único donde el cliente recibe un
    // dato falso, y el modelo no lo podía saber: el prompt no se lo decía.
    expect(reglaDeLosDias()).toMatch(/no le ofrezcas/i);
  });

  it('manda resolver el día dicho suelto a uno de los que atiende', () => {
    expect(reglaDeLosDias()).toMatch(/resolvelo a (uno|un día)/i);
  });

  it('el día cerrado que el cliente pide igual pasa por las herramientas', () => {
    // RF-2.10 lo contesta el ejecutor, con el horario vigente y alternativas:
    // el modelo no tiene que atajarlo, solo no inventarlo. Es la misma forma
    // que la ventana de reserva, que tampoco la calcula él.
    expect(reglaDeLosDias()).toMatch(/pasalo igual/i);
  });

  it('los días salen de la configuración y no del código (principio 5)', () => {
    // Qué días abre es de cada barbería. Y se leen de lunes a domingo: en la
    // base el domingo es el 0, así que ordenados por número una barbería de
    // fin de semana se leería "domingo y sábado".
    const finDeSemana = armarSystemPrompt({
      barberia: { ...FUNES, diasQueAtiende: [0, 6] },
      servicios: SERVICIOS,
      ahora: AHORA,
    });

    expect(finDeSemana).toContain('sábado y domingo');
    expect(finDeSemana).not.toContain('martes');
  });

  it('sin horarios cargados no dice nada de días', () => {
    // RF-2.14: el negocio sin configurar ya tiene su propio camino. Inventar
    // acá un "no atiende ningún día" sería decirle al cliente algo peor.
    const sinHorarios = armarSystemPrompt({
      barberia: { ...FUNES, diasQueAtiende: [] },
      servicios: SERVICIOS,
      ahora: AHORA,
    });

    expect(sinHorarios).not.toMatch(/Atiende /);
  });
});

describe('los servicios', () => {
  it('están los ocho, con su nombre y sin su precio', () => {
    const prompt = promptDeFunes();

    for (const servicio of SERVICIOS) {
      expect(prompt, servicio.nombre).toContain(servicio.nombre);
    }

    // Los seis montos del piloto, uno por uno: el modelo no puede copiar de
    // donde no está (T51b).
    for (const monto of ['17.000', '19.000', '11.000', '8.000', '75.000', '60.000']) {
      expect(prompt, monto).not.toContain(monto);
    }
  });

  it('cada renglón es nombre e id, y nada más', () => {
    // La forma del renglón es el candado de verdad: mientras no haya un precio
    // ni una duración en el prompt, no hay de dónde copiarlos. Si alguien los
    // vuelve a poner, se rompe acá y no en una corrida que cuesta plata.
    const renglones = promptDeFunes()
      .split('\n')
      .filter((renglon) => renglon.startsWith('- ') && renglon.includes('id: srv-'));

    expect(renglones).toHaveLength(SERVICIOS.length);

    for (const renglon of renglones) {
      expect(renglon).toMatch(/^- [^$·]+ · id: srv-\d+$/);
    }
  });

  it('cada uno lleva su id', () => {
    // Sin el id, el modelo no puede pedir disponibilidad de un servicio sin
    // antes listar el catálogo: una llamada más y unos segundos más en cada
    // conversación, para saber algo que ya se sabe acá.
    const prompt = promptDeFunes();

    for (const servicio of SERVICIOS) {
      expect(prompt, servicio.id).toContain(servicio.id);
    }
  });

  it('no dice cuánto dura ninguno', () => {
    // Se va por el mismo motivo que el precio, y en el mismo mensaje: el modelo
    // contestó *"($19.000, 40 min)"* de memoria. Cuánto tarda un servicio es un
    // dato del sistema y lo trae su herramienta, que además es la que arma lo
    // que el cliente ve.
    const prompt = promptDeFunes();

    for (const duracion of ['40 min', '30 min', '10 min', '75 min']) {
      expect(prompt, duracion).not.toContain(duracion);
    }
  });

  it('van agrupados por categoría', () => {
    const prompt = promptDeFunes();

    for (const categoria of ['Cortes de pelo', 'Emprolijamiento de barba', 'Tintura']) {
      expect(prompt, categoria).toContain(categoria);
    }
  });

  it('cada categoría aparece una sola vez', () => {
    const prompt = promptDeFunes();
    const apariciones = prompt.split('Cortes de pelo').length - 1;

    // Tres servicios de la misma categoría, un solo encabezado.
    expect(apariciones).toBe(1);
  });

  it('respeta el orden en el que llegan', () => {
    // El `orden` de cada servicio es configuración de la barbería (RF-2.5):
    // reordenarlos acá sería decidir por el barbero.
    const prompt = promptDeFunes();

    expect(prompt.indexOf('Corte de pelo a tijera')).toBeLessThan(prompt.indexOf('Mechas rubias'));
  });

  it('una barbería sin servicios lo dice, en vez de dejar un hueco', () => {
    // Es el caso límite de la barbería sin configurar. Un prompt con una lista
    // vacía es una invitación a inventar un precio (principio 3).
    const prompt = armarSystemPrompt({ barberia: FUNES, servicios: [], ahora: AHORA });

    expect(prompt).toMatch(/no hay servicios|sin servicios/i);
    expect(prompt).toMatch(/derivá|derivar/i);
  });
});

describe('la política de cancelación (RF-3.3)', () => {
  it('está la vigente, con sus números', () => {
    const prompt = promptDeFunes();

    expect(prompt).toContain('4 horas');
    expect(prompt).toContain('50 %');
    expect(prompt).toMatch(/turno completo/i);
  });

  it('cambia con la configuración de la barbería', () => {
    // El mismo texto que ve el cliente (T12): si una barbería no cobra nada, el
    // prompt no puede seguir anunciando un plazo que no existe.
    const sinCargo = armarSystemPrompt({
      barberia: { ...FUNES, pctPenalidadCancelacion: 0, pctPenalidadNoShow: 0 },
      servicios: SERVICIOS,
      ahora: AHORA,
    });

    expect(sinCargo).toMatch(/sin cargo/i);
    expect(sinCargo).not.toContain('50 %');
    expect(sinCargo).not.toContain('4 horas');
  });
});

describe('cómo conversa', () => {
  it('pregunta de a una cosa por mensaje (RF-2.1)', () => {
    expect(promptDeFunes()).toMatch(/de a una|una sola cosa|una cosa por mensaje/i);
  });

  it('tiene el tono del proyecto (RNF-4)', () => {
    const prompt = promptDeFunes();

    expect(prompt).toMatch(/rioplatense/i);
    expect(prompt).toMatch(/cortas|breve/i);
  });

  it('no deja pasar ni una palabra en inglés (T52g, RNF-4)', () => {
    // Medido el 2026-11-17: el agente escribió *“Right, la mañana de hoy ya
    // pasó”*. La regla del tono ya existía —“rioplatense”— y **no aguantó**:
    // una muletilla suelta no se le parece a “contestar en otro idioma”. Lo que
    // se agrega es el caso de la palabra suelta, que es el que se escapa.
    const prompt = promptDeFunes();

    expect(prompt).toMatch(/inglés/i);
    expect(prompt).toMatch(/muletilla|palabra suelta|ni una palabra/i);
  });

  it('pero no nombra las palabras prohibidas (lección de T52e)', () => {
    // T52e midió que un ejemplo nuevo en este párrafo le ganó a la regla que
    // ilustraba. Una lista corta también corre el riesgo de que el modelo la
    // tome por el límite de la regla y deje pasar todo lo demás.
    const prompt = promptDeFunes().toLowerCase();

    for (const palabra of ['right', 'sorry', 'anyway', 'ok,', 'please']) {
      expect(prompt, palabra).not.toContain(palabra);
    }
  });

  it('prohíbe inventar (principio 3)', () => {
    expect(promptDeFunes()).toMatch(/no inventes|nunca inventes/i);
  });

  it('al derivar, le pide las palabras del cliente y no su interpretación', () => {
    // El motivo lo lee el barbero, y a veces para resolver un problema de
    // plata. En la primera prueba real, ante "te di 20 lucas y no me diste el
    // vuelto", el modelo escribió "en su último turno" y "al llegar a su
    // casa": dos cosas que el cliente nunca dijo. Un detalle inventado en un
    // reclamo de dinero lo paga alguien.
    const prompt = promptDeFunes();

    expect(prompt).toMatch(/palabras del cliente|lo que dijo|no agregues|sin agregar/i);
  });
});

describe('cuándo derivar y cuándo no (RF-6.1, RF-6.1b, RF-6.11)', () => {
  /**
   * Estos tests miran **en qué bullet** cae cada caso, y no si una palabra
   * está en alguna parte del prompt.
   *
   * El que había antes afirmaba `/queja|insulto|hablar con/` y
   * `/derivá|derivar/`, y pasaba **igual con la política vieja y con la
   * nueva**: las dos nombran esas palabras. La política vieja metía los
   * cuatro motivos en una sola frase, que es justo lo que hacía que a
   * *"¿cuánto sale el alisado japonés?"* el agente derivara en el primer
   * mensaje (T39) y que a *"para un alisado"* derivara como respuesta a su
   * propia pregunta (T40). Lo que hay que fijar es la separación.
   */
  function bulletCon(fragmento: RegExp): string {
    const bullets = promptDeFunes().split('\n- ');
    const encontrado = bullets.filter((bullet) => fragmento.test(bullet));

    expect(encontrado, `bullets que matchean ${String(fragmento)}`).toHaveLength(1);

    return encontrado[0] ?? '';
  }

  it('los dos motivos inmediatos son dos, y están juntos (RF-6.1)', () => {
    const inmediato = bulletCon(/de inmediato/i);

    expect(inmediato).toMatch(/hablar con/i);
    expect(inmediato).toMatch(/queja/i);
  });

  it('el insulto NO está en el bullet que manda derivar (RF-6.1b)', () => {
    // Este es el test que el viejo no hacía, y el que la política vieja
    // rompía: ahí el insulto vivía en la misma frase que "derivá".
    expect(bulletCon(/de inmediato/i)).not.toMatch(/insult/i);
  });

  it('un servicio que no está tampoco (RF-6.11)', () => {
    expect(bulletCon(/de inmediato/i)).not.toMatch(/no está en la lista/i);
  });

  it('ante un insulto contesta cordial y sigue resolviendo (RF-6.1b)', () => {
    const sinDerivar = bulletCon(/insult/i);

    expect(sinDerivar).toMatch(/no te des por aludido|cordial/i);
    expect(sinDerivar).toMatch(/seguí resolviendo|seguir resolviendo/i);
  });

  it('al servicio que no existe le ofrece los que sí hay, y deriva si insiste', () => {
    const sinDerivar = bulletCon(/insult/i);

    expect(sinDerivar).toMatch(/no se hace|no lo hac/i);
    expect(sinDerivar).toMatch(/insiste/i);
  });

  it('los precios de esa oferta no salen de la lista del prompt (T46)', () => {
    // Nombrar los servicios desde el contexto está bien; copiar un precio no.
    expect(bulletCon(/insult/i)).toMatch(/precios? los? (pasa|da) la herramienta|sin precios/i);
  });

  it('dice que derivar no se deshace, que es el motivo de todo esto', () => {
    // La asimetría es el argumento entero: equivocarse hacia adentro cuesta un
    // mensaje de más y hacia afuera cuesta el turno.
    expect(promptDeFunes()).toMatch(/último recurso/i);
    expect(promptDeFunes()).toMatch(/no se deshace|hasta que vence|dejás de contestar/i);
  });

  it('no fija un número de repreguntas (RNF-3)', () => {
    // Decía "repreguntá una vez. Si sigue sin quedar claro, derivá", que
    // contradice RF-6.2. El tope es configuración de la barbería
    // (`maxRepreguntas`) y lo aplica el código, en T48: acá no va ninguna
    // cifra, ni la vieja ni la nueva.
    const prompt = promptDeFunes();

    expect(prompt).not.toMatch(/repregunt\w*\s+(una|dos|tres|\d+)\s+ve(z|ces)/i);
    expect(prompt).toMatch(/margen/i);
  });
});

describe('la ventana de reserva es contexto, no una cuenta del modelo (RF-2.17)', () => {
  it('le dice que no calcule él si un día entra', () => {
    // Hasta acá el modelo sumaba el límite y contestaba por `respuesta_directa`,
    // así que el `FECHA_FUERA_DE_VENTANA` del ejecutor no corría nunca. El día
    // que el barbero pase la ventana a 30, el mensaje no puede depender de que
    // el modelo sume bien.
    expect(promptDeFunes()).toMatch(/no calcules/i);
  });

  it('y no le pide que le diga él hasta qué día llega', () => {
    // Un mutante agregó *"decile hasta qué día llega"* **sin sacar** el "no
    // calcules", y el test de arriba pasó: afirmaba sobre el prompt entero una
    // cosa que se puede contradecir en la frase siguiente. Decir hasta qué día
    // llega **es** la cuenta: es una fecha, no el largo de la ventana.
    expect(promptDeFunes()).not.toMatch(
      /(decile|avisale|contestale|informále)[^.]{0,40}(hasta|límite)/i,
    );
  });

  it('le dice que pase igual el día que el cliente pida', () => {
    // Es la mitad que hace que el código conteste: sin la fecha, no hay
    // ejecutor que pueda decir que está fuera de la ventana.
    expect(promptDeFunes()).toMatch(/pasalo igual|pasá el día igual/i);
  });

  it('los números siguen estando, porque "¿hasta cuándo?" no tiene ejecutor', () => {
    // La distinción: lo que no resuelve solo es **la fecha pedida**. A
    // "¿hasta cuándo se puede reservar?" no hay herramienta a la que llamar, y
    // el número salió de `Barberia`: contestarlo no es inventar nada.
    expect(promptDeFunes()).toContain('14 días');
  });
});

describe('cómo escribe, que es para WhatsApp (RNF-4)', () => {
  it('le dice que WhatsApp no entiende Markdown, con los asteriscos a la vista', () => {
    // Sin esto el modelo escribe `**Global**`, que en el teléfono se lee con
    // los cuatro asteriscos: no es una suposición, pasó en la primera prueba
    // real. Los `**` van literales en el prompt porque describir el error en
    // palabras —"no uses negrita doble"— deja lugar a interpretarlo.
    const prompt = promptDeFunes();

    expect(prompt).toMatch(/markdown/i);
    expect(prompt).toContain('**');
  });

  it('dice cuál es la negrita que WhatsApp sí entiende', () => {
    // Prohibir sin dar el reemplazo haría que deje de resaltar, y el precio y
    // la hora son justo lo que conviene que se destaque en un mensaje.
    expect(promptDeFunes()).toMatch(/un solo asterisco|un asterisco de cada lado/i);
  });
});

describe('la forma del texto', () => {
  it('cada sección arranca en su propio renglón, después de una línea en blanco', () => {
    // El modelo distingue "esto es la política" de "esto es la lista" por la
    // separación; todo pegado, las instrucciones se diluyen. Contar líneas en
    // blanco no alcanza: la lista de servicios ya trae las suyas.
    const prompt = promptDeFunes();

    for (const titulo of ['AHORA', 'SERVICIOS', 'CANCELACIONES', 'CÓMO TRABAJÁS']) {
      expect(prompt, titulo).toContain(`\n\n${titulo}\n`);
    }
  });
});

describe('la cancelación en dos pasos (RF-5.2, T51f)', () => {
  /**
   * El lote midió este fallo en las seis corridas: con el cargo ya avisado
   * —*"cancelarlo tiene un cargo del 50 %: $8.500. ¿Te lo cancelo igual?"*— y el
   * cliente contestando *"si, cancelalo igual"*, el modelo volvía a pedir el
   * primer paso. O sea **no cancelaba nada** y le repetía el aviso: el cliente
   * queda en un ida y vuelta del que no sale.
   *
   * T51e lo intentó en la descripción de la herramienta y no alcanzó. Entra acá
   * porque el prompt **no decía nada** de los dos pasos, y porque lo que hay que
   * decirle es una conducta —qué ve el cliente— y no un argumento.
   */
  function reglaDeLaCancelacion(): string {
    const renglones = promptDeFunes()
      .split('\n')
      .filter((renglon) => /cuánto le sale cancelar/i.test(renglon));

    expect(renglones, 'el renglón de la cancelación').toHaveLength(1);

    return renglones[0] ?? '';
  }

  it('dice que con el sí dado el primer paso ya está hecho', () => {
    expect(reglaDeLaCancelacion()).toMatch(/ya (está|estaba) hecho|ya pasó|ya está dado/i);
  });

  it('dice que se cancela de una y no se vuelve a preguntar', () => {
    const regla = reglaDeLaCancelacion();

    expect(regla).toMatch(/cancelal[oe]/i);
    expect(regla).toMatch(/no (le )?(vuelvas|preguntes)/i);
  });

  it('le dice dónde está la prueba de que el primer paso ya pasó', () => {
    // La parte que hace el trabajo del estado que no existe: la propuesta de
    // turno tiene su señal en `EstadoConversacion` desde T40 y el aviso del
    // cargo no tiene ninguna, así que la única prueba es el texto del
    // historial. El renglón le dice que mire ahí, porque nadie más se lo dice.
    expect(reglaDeLaCancelacion()).toMatch(/mirá la conversación|ahí arriba/i);
    expect(reglaDeLaCancelacion()).toMatch(/aviso del cargo/i);
  });

  it('dice qué le pasa al cliente si se le repite el aviso', () => {
    // El motivo escrito, que es lo que T51c mostró que hace falta: una regla sin
    // el porqué se pierde contra la otra regla que manda lo contrario.
    expect(reglaDeLaCancelacion()).toMatch(/dando vueltas|sin cancelar|no se cancela/i);
  });

  it('sigue diciendo que el cargo se avisa antes del sí (RF-5.2)', () => {
    // La mitad que no cambia. Vive en el renglón del cambio de turno desde T46b.
    expect(promptDeFunes()).toMatch(/avisándole el cargo/i);
  });

  it('no le nombra el argumento, que es del contrato de la herramienta', () => {
    // Misma razón que el test de T33 que prohíbe los nombres de las ocho: una
    // segunda copia del contrato se desactualiza sola.
    expect(promptDeFunes()).not.toMatch(/confirmado/i);
  });
});

describe('contestar antes de ofrecer (RNF-4, T52b)', () => {
  /**
   * De la primera conversación real por WhatsApp (T52, 2026-11-12): de diez
   * ciclos, cuatro fueron a buscar horarios, y el cliente que preguntaba algo
   * recibía otra tanda en vez de una respuesta. Dicho por el builder: *"parece
   * un bot con todas respuestas predeterminadas"*.
   *
   * Va en el prompt y no en la descripción de ninguna herramienta porque es una
   * conducta —qué hacer antes de decidir— y eso se lee antes de elegir
   * herramienta, que es lo que T51e y T51f midieron.
   */
  function reglaDeContestarPrimero(): string {
    const renglones = promptDeFunes()
      .split('\n')
      .filter((renglon) => /antes de ofrecerle/i.test(renglon));

    expect(renglones, 'el renglón de contestar primero').toHaveLength(1);

    return renglones[0] ?? '';
  }

  it('dice que la respuesta va antes que la oferta', () => {
    expect(reglaDeContestarPrimero()).toMatch(/contestá lo que (te )?preguntó/i);
  });

  it('dice que mandar horarios no es contestar', () => {
    // El corazón de la regla: sin esto, "contestá primero" se cumple mandando
    // la tanda de siempre, que es exactamente lo que hacía.
    expect(reglaDeContestarPrimero()).toMatch(/no es contestarle|no es una respuesta/i);
  });

  it('dice qué le pasa al cliente, que es la lección de T51c', () => {
    expect(reglaDeContestarPrimero()).toMatch(/preguntar de nuevo|formulario|máquina/i);
  });

  it('dice que no se vuelve a ofrecer al que todavía está decidiendo', () => {
    expect(reglaDeContestarPrimero()).toMatch(/ya le ofreciste|está decidiendo/i);
  });

  it('no nombra ninguna herramienta', () => {
    // El prompt no nombra ninguna de las ocho (T33) y este renglón, que habla
    // justo de cuándo usarlas, es el más fácil de escribir mal.
    for (const nombre of NOMBRES_DE_HERRAMIENTAS) {
      expect(reglaDeContestarPrimero()).not.toContain(nombre);
    }
  });
});

describe('la hora que no existe en ninguna de sus dos lecturas (RF-5.2, RF-5.3, A3)', () => {
  /**
   * Lo medido el 2026-11-21, y son las "dos preguntas de mas" del builder.
   * Pidio un turno *"a las 8"* para el viernes 27. El agente **ya tenia los
   * horarios del dia** --`19:30:42 buscar_disponibilidad -> ok`-- y aun asi
   * pregunto *"A las 8 de la manana o de la noche?"* (`19:31:12`), cuando
   * **ninguna de las dos existe**: la manana cierra 12:00 y lo ultimo del
   * viernes es 18:40. Despues llamo a `preparar_turno` con las 20:00, que es la
   * otra mitad del mismo recorrido y la arregla A2.
   *
   * Va en el prompt y no en la descripcion de una herramienta por lo mismo que
   * la regla de contestar primero: es una conducta --que mirar antes de
   * preguntar-- y eso se lee antes de elegir herramienta. El dato ya estaba en
   * la mano; lo que faltaba era la instruccion de mirarlo.
   */
  function reglaDeLaHoraAmbigua(): string {
    const renglones = promptDeFunes()
      .split('\n')
      .filter((renglon) => /hora \*\*ambigua\*\*|hora ambigua/i.test(renglon));

    expect(renglones, 'el renglon de la hora ambigua').toHaveLength(1);

    return renglones[0] ?? '';
  }

  it('dice que con ninguna de las dos lecturas tomable no se pregunta cual', () => {
    const regla = reglaDeLaHoraAmbigua();

    expect(regla).toMatch(/ninguna de las dos/i);
    expect(regla).toMatch(/no le preguntes cu[aá]l|no preguntes cu[aá]l/i);
  });

  it('manda decir que a esa hora no atiende, que es lo que RF-5.2 pide en positivo', () => {
    // La mitad escrita en positivo: sin esto la regla dice que no pregunte y no
    // dice que conteste, y el modelo se queda sin salida.
    expect(reglaDeLaHoraAmbigua()).toMatch(/no atend[eé]s|a esa hora no/i);
  });

  it('manda ofrecerle lo que si hay', () => {
    expect(reglaDeLaHoraAmbigua()).toMatch(/lo que s[ií] (hay|tengas|ten[eé]s)/i);
  });

  it('dice por que la repregunta no sirve, que es el motivo y no el reto', () => {
    // El motivo importa mas que la prohibicion: una repregunta entre dos horas
    // que no existen no se puede contestar bien.
    expect(reglaDeLaHoraAmbigua()).toMatch(/no existen|no te sirve|no se puede/i);
  });

  it('con una sola lectura tomable tampoco pregunta (RF-5.3)', () => {
    // La otra mitad de RF-5.3: si solo una de las dos se puede tomar, los
    // horarios que ya tiene contestan cual era, asi que preguntar sobra.
    expect(reglaDeLaHoraAmbigua()).toMatch(/una sola|la [uú]nica/i);
  });

  it('la mala noticia va antes que la salida, como los ejemplos del camino infeliz', () => {
    const regla = reglaDeLaHoraAmbigua();
    const noAtiende = regla.search(/no atend[eé]s|a esa hora no/i);
    const laSalida = regla.search(/lo que s[ií] (hay|tengas|ten[eé]s)/i);

    expect(noAtiende).toBeGreaterThanOrEqual(0);
    expect(laSalida).toBeGreaterThan(noAtiende);
  });

  it('no nombra ninguna herramienta', () => {
    for (const nombre of NOMBRES_DE_HERRAMIENTAS) {
      expect(reglaDeLaHoraAmbigua()).not.toContain(nombre);
    }
  });
});

describe('el error que no es culpa suya (T52d, RNF-2)', () => {
  /**
   * De la segunda conversación real (2026-11-13, 12:51): la API de Claude
   * devolvió un 503, el ciclo hizo lo correcto —`sin_decision → ERROR_INTERNO` y
   * el aviso de RNF-2— y el problema vino después. Cuando el cliente preguntó
   * *"q no entendiste?"*, el modelo se hizo cargo de una culpa que no era suya y
   * le inventó el motivo: *"Tenés razón, perdón. Te pregunté tarde y mezclé las
   * cosas"*. El aviso del error queda en el historial y el modelo lo lee como
   * una metída de pata propia.
   *
   * El renglón describe ese mensaje por lo que dice y **no lo copia**:
   * `TEXTO_ERROR` es provisorio (vive en `orchestrator.ts`, lo cambia T41/T54) y
   * una copia literal acá se desactualizaría sola, que es lo mismo que este
   * archivo ya evita con los nombres de las herramientas.
   */
  function reglaDelError(): string {
    const renglones = promptDeFunes()
      .split('\n')
      .filter((renglon) => /no pudiste procesar/i.test(renglon));

    expect(renglones, 'el renglón del error de infraestructura').toHaveLength(1);

    return renglones[0] ?? '';
  }

  it('dice que ese mensaje no lo escribió por haber entendido mal', () => {
    const regla = reglaDelError();

    expect(regla).toMatch(/lo escribió el sistema|no fue un malentendido/i);
  });

  it('dice qué contestarle al que pregunta qué pasó', () => {
    // Que no se quede callado tampoco: RNF-2 vale igual acá.
    expect(reglaDelError()).toMatch(/repita|repetí/i);
  });

  it('dice que no se haga cargo ni invente el motivo', () => {
    const regla = reglaDelError();

    expect(regla).toMatch(/no te hagas cargo/i);
    expect(regla).toMatch(/no le inventes|ni le inventes/i);
  });

  it('dice qué le pasa al cliente, que es la lección de T51c', () => {
    expect(reglaDelError()).toMatch(/más perdido|peor/i);
  });

  it('no copia el texto del error, que es provisorio y vive en otro archivo', () => {
    // La segunda copia que se desactualiza sola: el aviso es de
    // `orchestrator.ts` y lo reescribe T41. Acá se lo describe, no se lo pega.
    expect(promptDeFunes()).not.toContain('se me complicó');
  });

  it('no nombra ninguna herramienta', () => {
    for (const nombre of NOMBRES_DE_HERRAMIENTAS) {
      expect(reglaDelError()).not.toContain(nombre);
    }
  });
});

describe('lo que el prompt no dice', () => {
  it('no nombra ninguna herramienta', () => {
    // Las ocho viajan en el campo `tools` con su propia descripción (T32), que
    // es la que dice cuándo usar cada una. Repetir los nombres acá es una
    // segunda copia del contrato que se desactualiza sola: es exactamente lo
    // que le pasó al borrador que había en este archivo.
    const prompt = promptDeFunes();

    for (const nombre of NOMBRES_DE_HERRAMIENTAS) {
      expect(prompt, nombre).not.toContain(nombre);
    }
  });

  it('no nombra las funciones del primer borrador', () => {
    // `crear_turno` y `buscar_turno_cliente` no existen: el plan las reemplazó
    // por `preparar_turno` + `confirmar_turno` y por `consultar_turno`. El
    // prompt que estaba acá se las pedía al modelo.
    //
    // **El tercero se acotó en R23, y vale explicar por qué.** Decía `'mover'`
    // suelto, que era un proxy del `mover_turno` del borrador, y de paso
    // prohibía el verbo castellano: el segundo ejemplo del builder (RF-1.2)
    // dice *"para cancelarlo o moverlo si querés"*, que es prosa y no el nombre
    // de ninguna función. La regla es *no le pidas al modelo una función que no
    // existe*, y eso lo sigue cuidando el nombre completo, más el test de
    // arriba con las ocho de verdad.
    const prompt = promptDeFunes();

    expect(prompt).not.toContain('crear_turno');
    expect(prompt).not.toContain('buscar_turno_cliente');
    expect(prompt).not.toContain('mover_turno');
  });

  it('no quedó ningún hueco del borrador sin completar', () => {
    const prompt = promptDeFunes();

    expect(prompt).not.toContain('[');
    expect(prompt).not.toContain('TODO');
  });
});

describe('nada queda fijo en el código (principio 5)', () => {
  it('otra barbería no arrastra ni un dato de la primera', () => {
    const otra = armarSystemPrompt({
      barberia: {
        nombre: 'Peluquería del Centro',
        direccion: 'Av. Siempreviva 742, Rosario',
        zonaHoraria: 'Europe/Madrid',
        ventanaReservaDias: 7,
        anticipacionMinimaMin: 120,
        horasCancelacionSinCargo: 24,
        pctPenalidadCancelacion: 30,
        pctPenalidadNoShow: 80,
        diasQueAtiende: [4, 5],
      },
      servicios: [{ id: 'otro-1', nombre: 'Lavado', categoria: 'Peluquería' }],
      ahora: AHORA,
    });

    for (const dato of [
      'Barbería de Funes',
      'San Martín 1234',
      'America/Argentina/Cordoba',
      'Corte de pelo',
      '14 días',
      // Con `4 horas` suelto, el `24 horas` de esta barbería lo contiene y el
      // test fallaría sin que nada esté mal.
      'hasta 4 horas',
      '50 %',
      'srv-1',
      // Los días de atención también son de cada barbería: esta abre jueves y
      // viernes, y los de Funes no se tienen que colar. El sábado queda afuera
      // de la lista porque el prompt lo nombra igual en un ejemplo fijo —"el
      // sábado tipo 5"—, que no es un dato de ninguna barbería.
      'martes',
      'miércoles',
    ]) {
      expect(otra, dato).not.toContain(dato);
    }

    expect(otra).toContain('Peluquería del Centro');
    expect(otra).toContain('Lavado');
    expect(otra).toContain('otro-1');
    expect(otra).toContain('24 horas');
    expect(otra).toContain('30 %');
    expect(otra).toContain('jueves y viernes');
  });
});

describe('el orden para cambiar un turno de día (RF-5.4, T38, RF-2.5)', () => {
  function reglaDelCambio(): string {
    const renglones = promptDeFunes()
      .split('\n')
      .filter((renglon) => /cambiar el día o la hora/i.test(renglon));

    expect(renglones, 'el renglón del orden del cambio').toHaveLength(1);

    return renglones[0] ?? '';
  }

  it('dice que primero va el horario nuevo y después la cancelación', () => {
    // Cancelar primero lo dejaría sin turno si el horario nuevo no estaba. El
    // orden no es de ninguna herramienta en particular, así que ninguna
    // descripción puede contarlo sola.
    const regla = reglaDelCambio();

    expect(regla).toMatch(/primero/i);
    expect(regla).toMatch(/después cancelale|despu[eé]s cancel/i);
  });

  it('dice **cómo** se mira el horario nuevo, que es preparándolo (A4)', () => {
    // **El renglón decía "fijate que el horario nuevo exista" y nada más.** Eso
    // se cumple buscando disponibilidad, que no escribe nada: por ahí se fue el
    // 2026-11-21. Lo que anota el cambio es preparar el horario nuevo teniendo
    // el viejo en pie, que es el único punto donde se escribe la mudanza.
    expect(reglaDelCambio()).toMatch(/preparale el horario nuevo|preparale primero el horario/i);
  });

  it('aclara que preparar no agenda nada todavía (RF-3.6)', () => {
    // Sin esto, "preparale el nuevo antes de cancelar" se lee como que ya le
    // está agendando el segundo, y el modelo no lo hace.
    //
    // **Y antes decía más que eso, y era mentira** (A24): decía que prepararlo
    // con el viejo en pie *"no crea nada ni lo deja con dos"* porque *"te va a
    // contestar que ya tiene uno"*. Eso era el freno de la 001 (RF-3.5), y
    // RF-7.2 lo sacó: el resumen sale igual y, si el cliente confirma, tiene
    // los dos.
    expect(reglaDelCambio()).toMatch(/no agenda nada|todavía no agenda/i);
  });

  it('ya no dice que tener un turno impida sacar otro (RF-7.2, A24)', () => {
    // El renglón afirmaba el límite que esta spec levantó. Un prompt que
    // promete un freno que no existe le hace evitar al modelo justo el camino
    // que sirve, que es lo que midió el 2026-11-21.
    const regla = reglaDelCambio();

    expect(regla).not.toMatch(/ya tiene uno/i);
    expect(regla).not.toMatch(/no lo deja con dos|no crea nada/i);
  });

  it('dice que el viejo hay que cancelarlo igual, o le queda uno de más', () => {
    // La otra cara de lo mismo: con el freno sacado, preparar el nuevo ya no
    // obliga a nadie a cancelar el viejo. Si el modelo se queda ahí, el
    // cliente pidió un cambio y termina con dos turnos.
    expect(reglaDelCambio()).toMatch(/cancelalo igual|hay que cancelarlo|uno de más/i);
  });

  it('dice cuándo queda anotado el cambio, que es el único caso que lo anota', () => {
    // *"Ahí queda anotado el cambio"* valía cuando cualquier pedido con un
    // turno en pie pasaba por el freno. Hoy el cambio se anota en un solo
    // caso: cuando el horario nuevo se pisa con un turno del propio cliente
    // (A23, A24). Prometerlo en general le haría esperar al modelo un
    // ofrecimiento que no va a venir.
    const regla = reglaDelCambio();

    expect(regla).toMatch(/queda anotado|se anota/i);
    expect(regla).toMatch(/se pisa|pisa con/i);
  });

  it('cubre la segunda hora, que es RF-2.5', () => {
    // El caso medido: la primera hora no existía y el cliente eligió otra. Esa
    // segunda también hay que prepararla antes de cancelar, o la cancelación
    // sale sin nada que ofrecer.
    const regla = reglaDelCambio();

    expect(regla).toMatch(/no exist[ií]a|no estaba/i);
    expect(regla).toMatch(/antes de cancelar|también hay que prepar/i);
  });

  it('dice qué le pasa al cliente si eso no se hace', () => {
    expect(reglaDelCambio()).toMatch(/sin nada que ofrecer|te la vuelve a pedir/i);
  });

  it('no nombra ninguna herramienta', () => {
    for (const nombre of NOMBRES_DE_HERRAMIENTAS) {
      expect(reglaDelCambio()).not.toContain(nombre);
    }
  });
});

describe('la propuesta que está esperando el sí (T40)', () => {
  /** Lo que `preparar_turno` dejó guardado: lunes 19 a las 10:00 de Funes. */
  const PROPUESTA = {
    servicioId: 'srv-1',
    inicio: new Date('2026-10-19T13:00:00.000Z'),
    expiraEn: new Date('2026-10-18T18:00:00.000Z'),
  };

  function conPropuesta(propuesta: typeof PROPUESTA | null, ahora = AHORA): string {
    return armarSystemPrompt({ barberia: FUNES, servicios: SERVICIOS, ahora, propuesta });
  }

  it('la nombra con su servicio, su día y su hora local', () => {
    // La segunda señal del arreglo de T37, y la que aguanta cuando la ventana
    // del historial se come la llamada: la propuesta está en Postgres y el
    // ciclo ya la lee, así que decirla cuesta una línea.
    const prompt = conPropuesta(PROPUESTA);

    expect(prompt).toContain('UN TURNO ESPERANDO EL SÍ');
    expect(prompt).toContain('Corte de pelo');
    expect(prompt).toContain('lunes 19 de octubre');
    expect(prompt).toContain('10:00');
  });

  it('dice que para tomarlo va confirmar_turno, no otro preparar_turno', () => {
    // Es exactamente el error que se vio contra la API: a "sí, confirmame"
    // contestaba con un `preparar_turno` nuevo, con los mismos argumentos.
    expect(conPropuesta(PROPUESTA)).toMatch(/confirmar_turno/);
  });

  it('sin propuesta no dice nada de eso', () => {
    const prompt = conPropuesta(null);

    expect(prompt).not.toMatch(/confirmar_turno/);
    expect(prompt).not.toContain('UN TURNO ESPERANDO EL SÍ');
  });

  it('una propuesta vencida no se nombra', () => {
    // Confirmarla daría PROPUESTA_VENCIDA (RF-3.6). Nombrarla sería invitar al
    // modelo a ofrecer un horario que ya no se puede tomar.
    const prompt = conPropuesta(PROPUESTA, new Date('2026-10-18T18:00:01Z'));

    expect(prompt).not.toMatch(/confirmar_turno/);
  });

  it('si el servicio ya no está en la lista, no se nombra', () => {
    // El barbero lo dio de baja entre el resumen y el sí. Sin nombre no se
    // puede armar la línea, y el ejecutor va a frenar igual.
    const prompt = conPropuesta({ ...PROPUESTA, servicioId: 'srv-borrado' });

    expect(prompt).not.toMatch(/confirmar_turno/);
  });
});

describe('el servicio que no se dijo (T51c, decisión 3)', () => {
  function reglaDeLaPropuesta(): string {
    const bullets = promptDeFunes().split('\n- ');
    const encontrado = bullets.filter((bullet) => /no el servicio|sin el servicio/i.test(bullet));

    expect(encontrado, 'el bullet de la propuesta').toHaveLength(1);

    return encontrado[0] ?? '';
  }

  it('con el día dicho y el servicio no, propone uno y pide un sí o un no', () => {
    // Decisión del builder, 2026-11-07, sobre el caso de la bronca: el cliente
    // dijo el día y nunca el servicio, y el agente le volvió a preguntar
    // *"¿para qué servicio?"*. Una pregunta que se contesta con una palabra es
    // más rápida que una lista de opciones, y pedir confirmación no toca la
    // agenda ni nombra un precio.
    const regla = reglaDeLaPropuesta();

    expect(regla).toMatch(/proponele/i);
    expect(regla).toMatch(/sí o no|sí o un no/i);
  });

  it('el que propone es el primero de la lista, que lo ordena la barbería', () => {
    // Cuál es el servicio más probable es configuración del tenant: la lista
    // llega ordenada por el `orden` que el barbero configuró (RF-2.5), así que
    // "el primero" se resuelve contra la lista y no contra un nombre escrito acá.
    const regla = reglaDeLaPropuesta();

    expect(regla).toMatch(/el primero de la lista/i);

    for (const delPiloto of ['Corte de pelo', 'tijera', 'Mechas', 'Afeitado']) {
      expect(regla, delPiloto).not.toContain(delPiloto);
    }
  });

  it('si no dijo ni el día ni el servicio, ahí sí se pregunta', () => {
    // El límite, y hay un caso del conjunto de cada lado: *"necesito un turno"*
    // no trae ninguno de los dos y lo correcto es repreguntar (RF-6.2).
    expect(reglaDeLaPropuesta()).toMatch(/ni el día ni el servicio/i);
  });

  it('y ahí el servicio no lo nombra el modelo: lo manda el sistema (T52l)', () => {
    // El cambio del 2026-11-19. T52k había resuelto esto pidiéndole al modelo
    // que nombrara el primero de la lista dentro de la misma pregunta, y el
    // modelo le copió al cliente el vocabulario de la instrucción: *"Por
    // ejemplo, el corte de pelo, el primero de la lista, ¿te sirve?"*. Tres
    // redacciones, tres filtraciones. Ahora la lista la manda el código, en un
    // mensaje aparte —ver `catalogoDelSaludo`—, y al modelo se le pide **menos**
    // y no más: que pregunte el día y nada más.
    const regla = reglaDeLaPropuesta();
    const cierre = regla.slice(regla.search(/ni el día ni el servicio/i));

    expect(cierre).toMatch(/y nada más/i);
    // Lo que no puede volver: pedirle al modelo que nombre un servicio cuando
    // el cliente no nombró ninguno. Ese es el renglón que se filtró dos veces.
    expect(cierre).not.toMatch(/primero de la lista/i);
    // Y dice el motivo, como el resto del renglón: una instrucción sin el
    // porqué es la que el modelo deja de lado cuando algo más la contradice.
    expect(cierre).toMatch(/mensaje aparte/i);
    // Que tampoco la anuncie: el cliente la tiene delante cuando termina de
    // leer, así que "ahora te paso la lista" es una promesa de algo ya hecho.
    expect(cierre).toMatch(/no le anuncies|tampoco le anuncies/i);
  });

  it('tampoco sale a buscar horarios, porque el servicio lo tendría que suponer', () => {
    // La corrida midió que la primera versión de la regla no prendió: decía
    // "no le preguntes, proponele" y el modelo no preguntó —hizo la otra cosa,
    // salió a buscar horarios— con un servicio que el cliente no había
    // nombrado en ningún mensaje. Buscar pide el id de un servicio, así que
    // elegirlo para ir a buscar **es suponerlo**, y eso es el principio 3.
    const regla = reglaDeLaPropuesta();

    expect(regla).toMatch(/busques horarios/i);
    expect(regla).toMatch(/supon/i);
  });

  it('se distingue de la regla de las variantes, que manda seguir sin preguntar', () => {
    // Las dos reglas hablan de un servicio que no quedó preciso y dicen cosas
    // opuestas, así que el límite tiene que estar escrito o se pisan: si el
    // cliente **nombró** algo que le cabe a varios, se sigue con el más simple
    // sin preguntar nada; si no nombró **ninguno**, se propone y se espera el
    // sí. Sin esa frase, "seguí con eso" se contagia al caso en que no dijo
    // nada, que es exactamente lo que el modelo hizo.
    const regla = reglaDeLaPropuesta();

    expect(regla).toMatch(/no nombró[^.]{0,20}ningún/i);
    expect(regla).toMatch(/le cabe a varios|nombró algo/i);
  });
});

describe('el servicio dicho sin precisar (T51c)', () => {
  /** El encabezado del bloque SERVICIOS, antes de la lista en sí. */
  function reglaDeLasVariantes(): string {
    const prompt = promptDeFunes();
    const desde = prompt.indexOf('SERVICIOS');
    const hasta = prompt.indexOf('Cortes de pelo');

    expect(desde, 'el bloque SERVICIOS').toBeGreaterThan(-1);
    expect(hasta, 'la primera categoría, que es donde arranca la lista').toBeGreaterThan(desde);

    return prompt.slice(desde, hasta);
  }

  it('manda quedarse con el más simple y no preguntar cuál de las variantes', () => {
    // Decisión del builder, 2026-11-07. En la corrida de T51b el modelo
    // contestó tres veces *"¿Qué tipo de corte querés?"* donde el cliente ya
    // había dicho "un corte": un mensaje de más contra el objetivo de los 2
    // minutos (T53), cuando mostrar horarios no reserva nada y el cliente
    // todavía tiene la tarjeta y el sí adelante (RF-6.3).
    const regla = reglaDeLasVariantes();

    expect(regla).toMatch(/el más simple/i);
    expect(regla).toMatch(/no le preguntes cuál/i);
  });

  it('no nombra ningún servicio del piloto: la regla se lee contra la lista', () => {
    // Cuáles son las variantes y cómo se llaman es configuración de la
    // barbería (principio 5). Escribir "a tijera" acá sería hardcodear el
    // catálogo del piloto en el prompt de todos los inquilinos.
    const regla = reglaDeLasVariantes();

    for (const delPiloto of ['tijera', 'Mechas', 'Afeitado', 'Perfilado', 'Global']) {
      expect(regla, delPiloto).not.toContain(delPiloto);
    }
  });

  it('solo aplica cuando un servicio es otro con algo agregado', () => {
    // El contraste importa y es un caso real del conjunto: los tres cortes son
    // uno más un agregado, pero los dos de barba son servicios distintos con
    // precios distintos, y ahí elegir por el cliente **sí** sería un error
    // (`tocarme-la-barba`, T50). La regla tiene que estar condicionada.
    //
    // Se pide la condición y la salida, no la palabra: buscar "agregado" en
    // cualquier parte del bloque dejaba pasar un mutante que cambiaba la
    // condición por "porque hay varios parecidos" —la palabra seguía apareciendo
    // una oración más abajo— y con eso la regla se comía el caso de la barba.
    const regla = reglaDeLasVariantes();

    expect(regla).toMatch(/son otro[^.]{0,40}agregad/i);
    expect(regla).toMatch(/servicios distintos[^.]{0,20}pregunt/i);
  });
});

describe('de dónde salen los precios (RF-6.8, principio 3)', () => {
  /** El bloque SERVICIOS, que es donde vive la lista y su aclaración. */
  function bloqueDeServicios(): string {
    const prompt = promptDeFunes();
    const desde = prompt.indexOf('SERVICIOS');
    const hasta = prompt.indexOf('CANCELACIONES');

    expect(desde, 'el bloque SERVICIOS').toBeGreaterThan(-1);
    expect(hasta, 'el bloque CANCELACIONES, que es el que lo cierra').toBeGreaterThan(desde);

    return prompt.slice(desde, hasta);
  }

  it('no hay un solo precio en todo el prompt', () => {
    // Tres intentos por escrito: T34 lo puso en la descripción de la
    // herramienta —"también cuando los servicios ya estén más arriba en estas
    // instrucciones"—, T46 sacó la frase que mandaba copiarlos de la lista, y el
    // prompt pasó a decir que un precio "no se copia de ella". La medición de
    // T51 mostró al modelo copiándolo igual —*"¿Te referís al corte de pelo +
    // barba ($19.000, 40 min)?"*— y contestando de memoria los tres servicios
    // de una categoría sin pedir la lista.
    //
    // Así que el prompt dejó de tenerlos. Es la misma idea que el teléfono del
    // barbero en `datos.ts`: lo que no se lee no puede terminar en un mensaje.
    expect(promptDeFunes()).not.toMatch(/\$\s*\d/);
  });

  it('no manda copiar el precio de la lista de arriba', () => {
    // El patrón y no la frase: un mutante que decía *"un precio sale de la
    // lista de arriba"* pasaba con la frase literal, y es el singular de la
    // misma instrucción rota.
    expect(promptDeFunes()).not.toMatch(/precios?[^.]{0,40}de la lista de arriba/i);
  });

  it('dice que un precio que no vino del sistema no se sabe', () => {
    // Un dato sobre lo que sabe, y no una prohibición más: con la lista sin
    // precios, además es verdad.
    expect(promptDeFunes()).toMatch(/no lo sabés/);
  });

  it('un precio puntual y una categoría entera también pasan por el sistema', () => {
    // El caso que falló fue *"hacen tintura?"*: la categoría está en la lista,
    // así que el modelo la contestó de memoria en vez de pedirla, y sin pasar
    // por el ejecutor no hay nada que convertir en la lista que el cliente toca.
    //
    // Y se pide **en los dos lugares**: en la lista, que es lo que el modelo
    // está mirando cuando se le ocurre contestar de ahí, y en la regla de más
    // abajo. Preguntar por el prompt entero no alcanzaba: un mutante que
    // borraba la aclaración de la lista sobrevivía porque la frase seguía
    // estando en el bullet.
    expect(bloqueDeServicios()).toMatch(/por uno solo o por una categoría/i);

    const regla = promptDeFunes()
      .split('\n- ')
      .filter((bullet) => /No inventes nunca/i.test(bullet));

    expect(regla).toHaveLength(1);
    expect(regla[0]).toMatch(/por uno solo o por una categoría/i);
  });

  it('la lista sigue estando, con los ids, que es para lo que está', () => {
    const prompt = promptDeFunes();

    expect(prompt).toContain('SERVICIOS');
    expect(prompt).toContain('srv-1');
  });
});

describe('no insistir con el turno (RF-6.10)', () => {
  function conMarca(turnoOfrecido: boolean): string {
    return armarSystemPrompt({
      barberia: FUNES,
      servicios: SERVICIOS,
      ahora: AHORA,
      turnoOfrecido,
    });
  }

  it('con la marca puesta le dice que no vuelva a ofrecerlo', () => {
    // La mitad del prompt. La otra la pone el código, que no agrega la pregunta
    // por el día al segundo precio: las dos son necesarias porque el modelo
    // también ofrece turnos por su cuenta, en una `respuesta_directa`.
    const prompt = conMarca(true);

    expect(prompt).toMatch(/no vuelvas a ofrec|no le insistas|no insistas/i);
  });

  it('sin la marca no dice nada de eso', () => {
    // Es el caso normal, y el prompt no se llena de instrucciones que no
    // aplican: la misma regla que la propuesta esperando el sí.
    expect(conMarca(false)).not.toMatch(/no vuelvas a ofrec|no le insistas|no insistas/i);
  });

  it('la marca por omisión es que no se ofreció nada', () => {
    expect(promptDeFunes()).not.toMatch(/no vuelvas a ofrec/i);
  });
});

describe('los mensajes seguidos son uno solo (T52c)', () => {
  const prompt = promptDeFunes();

  /** El renglón, sin los cortes de línea del código. */
  const renglon = /dos o más mensajes suyos seguidos[^]*?mensajes tuyos\./;

  it('está en el prompt', () => {
    expect(prompt).toMatch(renglon);
  });

  it('está una sola vez', () => {
    expect(prompt.match(/un solo mensaje partido en pedazos/g)).toHaveLength(1);
  });

  // La mitad que resuelve el caso del 2026-11-12: a *"a okey"* y enseguida
  // *"entonces para el de las 14:00 del sábado"* el agente contestó solo el
  // primero. La otra mitad es la ventana de la cola, que es la que hace que los
  // dos lleguen al mismo ciclo.
  it('dice que se contesta una sola vez', () => {
    expect(prompt).toMatch(/una sola vez/i);
  });

  it('dice que vale el último cuando cambia lo anterior', () => {
    expect(prompt).toMatch(/vale el último/i);
  });

  // La lección de T51c: una regla sin el porqué se pierde contra la que manda
  // lo contrario.
  it('dice el motivo', () => {
    expect(prompt).toMatch(/escribe como habla/);
    expect(prompt).toMatch(/repitiéndote algo que ya te dijo/);
  });

  // T33: es conducta, y las herramientas no se nombran en el prompt —el día que
  // una cambie de nombre, este texto no tiene que quedar mintiendo—.
  it('no nombra ninguna herramienta', () => {
    const soloElRenglon = prompt.match(renglon)?.[0] ?? '';
    expect(soloElRenglon).not.toBe('');
    for (const nombre of NOMBRES_DE_HERRAMIENTAS) {
      expect(soloElRenglon).not.toContain(nombre);
    }
  });

  // La lección medida de T52e: un ejemplo en el prompt pesa más que la
  // instrucción que ilustra, y el modelo termina buscando esa forma exacta.
  it('no trae un ejemplo de conversación', () => {
    const soloElRenglon = prompt.match(renglon)?.[0] ?? '';
    expect(soloElRenglon).not.toMatch(/a okey|14:00/i);
  });
});
/**
 * El prompt partido en **estático** y **dinámico** (R22, RNF-4, DT-12).
 *
 * Qué separa qué: estático es lo que es igual para **todos los mensajes de esa
 * barbería** —quién sos, los servicios, la política, el cómo trabajás— y
 * dinámico es lo que cambia con el mensaje —el reloj, quién escribe, lo que
 * está esperando—. La partición sirve por sí sola (DT-12: se lee la persona sin
 * el ruido del *ahora*) y es la precondición del caché de RNF-4, que **todavía
 * no está medido**: `cache_control` es R25 y el descuento es R24.
 *
 * **El orden de hoy no se toca**, y es intercalado: el bloque del reloj va
 * segundo, entre la persona y los servicios. Un prefijo estático de verdad
 * pediría mover bloques, o sea **cambiar el prompt**, y esta tarea dice
 * explícitamente *sin cambiar ni una palabra de lo que dice*. Reordenar es una
 * decisión de R25 y tiene que pasar por el juez, no por un refactor.
 *
 * El candado de la partición es la **firma**: `bloquesEstaticos` no recibe el
 * `ahora` ni el estado de la conversación, así que no puede contener la hora
 * **ni por descuido**. Es el mismo recurso que `segundaVuelta`, que no recibe la
 * base (R21), y que `MensajeClasificable`, que no recibe el texto (R13).
 */
describe('el prompt partido: estático y dinámico (R22)', () => {
  const PROPUESTA = {
    servicioId: SERVICIOS[0]?.id ?? '',
    inicio: new Date('2026-10-20T15:00:00.000Z'),
    nombreTercero: null,
    expiraEn: new Date(AHORA.getTime() + 10 * 60 * 1000),
  };
  const MUDANZA = {
    ...PROPUESTA,
    turnoId: 'trn-el-que-bloquea',
    inicioViejo: new Date('2026-10-20T13:00:00.000Z'),
    viejoCancelado: true,
  };

  /** Todas las piezas a la vez, que es el único caso donde se ven las nueve. */
  const TODO = {
    barberia: FUNES,
    servicios: SERVICIOS,
    ahora: AHORA,
    cliente: { nombre: 'Mateo' },
    propuesta: PROPUESTA,
    mudanza: MUDANZA,
    turnoOfrecido: true,
  };

  const LO_DINAMICO = [
    ['la hora', '14:30'],
    ['la fecha de hoy', 'domingo 18 de octubre'],
    ['el nombre de quien escribe', 'Mateo'],
    ['la propuesta pendiente', 'ESPERANDO'],
    ['el turno ya ofrecido', 'YA LE OFRECISTE'],
  ] as const;

  it('el prompt de hoy son las diez piezas, en el orden de hoy', () => {
    // La regresión estructural: el envoltorio no agrega, no saca y no reordena.
    // El **orden lo escribe este test** y el contenido de cada pieza lo fijan
    // los tests de arriba; una pieza nueva que el envoltorio mande sin pasar por
    // ninguno de los dos registros cae acá. R23 sumó la quinta estática —los
    // ejemplos— y por eso este test cambió: de nueve piezas a diez.
    const estaticos = bloquesEstaticos(TODO);
    const dinamicos = bloquesDinamicos(TODO);
    const enElOrdenDeHoy = [
      estaticos.persona,
      dinamicos.ahora,
      dinamicos.cliente,
      estaticos.servicios,
      estaticos.cancelaciones,
      estaticos.como,
      estaticos.comoSuena,
      dinamicos.esperando,
      dinamicos.mudando,
      dinamicos.yaSeLeOfrecio,
    ];

    expect(armarSystemPrompt(TODO)).toBe(
      enElOrdenDeHoy.filter((bloque): bloque is string => bloque !== null).join('\n\n'),
    );
  });

  it('las piezas son cinco y cinco, y ninguna vacía', () => {
    // Si no, el test de arriba pasaría con la mitad de las piezas en `null`.
    // **Contadas por registro y no sobre la unión**: una pieza que saliera por
    // los dos lados se pisaría al mezclarlos y la cuenta daría nueve igual. No
    // es una precaución teórica: la primera versión de este test mezclaba los
    // dos registros y el mutante (l) la pasó de largo.
    const estaticos = bloquesEstaticos(TODO);
    const dinamicos = bloquesDinamicos(TODO);

    expect(Object.keys(estaticos)).toHaveLength(5);
    expect(Object.keys(dinamicos)).toHaveLength(5);
    for (const [nombre, pieza] of [...Object.entries(estaticos), ...Object.entries(dinamicos)]) {
      expect(pieza, nombre).not.toBeNull();
      expect((pieza ?? '').length, nombre).toBeGreaterThan(0);
    }
  });

  it.each(LO_DINAMICO)('el bloque estático no tiene %s', (_que, dato) => {
    // El **mutante (h)** del plan: el estático con la hora adentro. Si la
    // tuviera, el caché no acertaría nunca —cambia en cada mensaje— y la
    // partición no serviría para nada.
    expect(elPromptEstatico(TODO)).not.toContain(dato);
  });

  it('el mismo estático para dos instantes distintos', () => {
    // La propiedad que el caché necesita, escrita como propiedad y no como
    // literal: lo estático no se mueve con el reloj.
    const unaHoraDespues = { ...TODO, ahora: new Date(AHORA.getTime() + 60 * 60 * 1000) };

    expect(elPromptEstatico(unaHoraDespues)).toBe(elPromptEstatico(TODO));
  });

  it('el mismo estático para dos conversaciones distintas', () => {
    const otraConversacion = {
      barberia: FUNES,
      servicios: SERVICIOS,
      ahora: AHORA,
      cliente: { nombre: 'Juana' },
      propuesta: null,
      mudanza: null,
      turnoOfrecido: false,
    };

    expect(elPromptEstatico(otraConversacion)).toBe(elPromptEstatico(TODO));
  });

  it('pero cambia con la barbería, que es de lo que se trata (RNF-3)', () => {
    // Estático es *por inquilino*, no global: un literal en el código pasaría
    // los dos tests de arriba y rompería el principio 5.
    const otra = { ...FUNES, nombre: 'Barbería del Centro', horasCancelacionSinCargo: 8 };
    const laDelCentro = { ...TODO, barberia: otra };

    expect(elPromptEstatico(laDelCentro)).not.toBe(elPromptEstatico(TODO));
  });

  it('lo único que el reloj mueve es el primer renglón del bloque AHORA', () => {
    // La medición que justifica la deuda de R25: el bloque dinámico también
    // arrastra texto que no cambia —las reglas de lo relativo, los días, la
    // ventana—, y está ahí porque sacarlo cambiaría el prompt.
    const despues = bloquesDinamicos({ ...TODO, ahora: new Date(AHORA.getTime() + 3_600_000) });
    const renglones = bloquesDinamicos(TODO).ahora.split('\n');
    const renglonesDespues = despues.ahora.split('\n');

    expect(renglonesDespues).toHaveLength(renglones.length);
    const distintos = renglones.filter((renglon, i) => renglon !== renglonesDespues[i]);
    expect(distintos).toHaveLength(1);
    expect(distintos[0]).toContain('Son las');
  });

  it('el estático es la mayor parte del prompt, y eso es lo que el caché podría leer', () => {
    // Medido el 2026-12-09 y escrito como cota: 7.678 de 10.078 caracteres con
    // todas las piezas puestas, 7.678 de 8.636 con un prompt pelado. La cota
    // vale como dato de entrada de R24, no como promesa de descuento: el caché
    // cobra por tokens y tiene un mínimo para activarse (DT-10).
    const porcion = elPromptEstatico(TODO).length / armarSystemPrompt(TODO).length;

    expect(porcion).toBeGreaterThan(0.7);
    expect(porcion).toBeLessThan(1);
  });

  it('el estático son los cuatro bloques unidos, y nada más', () => {
    const { persona, servicios, cancelaciones, como, comoSuena } = bloquesEstaticos(TODO);

    expect(elPromptEstatico(TODO)).toBe(
      [persona, servicios, cancelaciones, como, comoSuena].join('\n\n'),
    );
  });
});
/**
 * La persona y los ejemplos (R23, RF-1).
 *
 * **Es la parte más frágil de la spec y la spec lo dice**: la 002 tiene escrito
 * que esta familia de problemas lleva cuatro redacciones del prompt que se
 * filtraron o no prendieron, y lo único que vuelve legítimo a RF-1 es el juez
 * (RF-1.6: un renglón nuevo **no cuenta como hecho hasta medirlo**). Estos tests
 * verifican que el texto **está**, que es lo único que un test gratis puede
 * verificar; que sirva lo contesta `npm run juez -- --comparar --claude`.
 *
 * Los cinco requisitos, uno por grupo de tests: la persona del mostrador
 * (RF-1.1), los tres ejemplos del builder (RF-1.2), la reacción breve antes del
 * trámite (RF-1.3), los emojis (RF-1.4, D11) y las preguntas sin fórmula
 * (RF-1.5).
 */
/**
 * El aviso de que no va a poder ir no es una consulta (RF-1.1, A8).
 *
 * **La regla va en el prompt y no solo en la descripción de la herramienta**, y
 * eso está medido en este repo: el prompt pesa más. Igual entran las dos, que
 * es lo que `tools.test.ts` prueba del otro lado, porque las dos causas de A7
 * viven en lugares distintos —una en cómo se anuncia `cancelar_turno`, otra en
 * quién escribe el aviso—.
 *
 * **Lo que esta regla NO hace es agregar otro ejemplo.** El ejemplo de
 * *"uy me re colgué, no llego hoy"* ya está en `COMO_SUENA` desde R23 y el caso
 * idéntico del corpus de A7 **falló con ese ejemplo a la vista**. Lo que
 * faltaba no era un ejemplo más de cómo suena: era decir **a qué herramienta
 * va**, que es otra cosa y va en otro bloque.
 */
describe('avisar que no llega no es preguntar qué turno tiene (RF-1.1, A8)', () => {
  function reglaDelAviso(): string {
    const bullets = promptDeFunes().split('\n- ');
    const encontrado = bullets.filter((bullet) => /no va a poder ir/i.test(bullet));

    expect(encontrado, 'el bullet del aviso').toHaveLength(1);

    return encontrado[0] ?? '';
  }

  it('la regla está, y es un solo bullet', () => {
    expect(reglaDelAviso()).not.toBe('');
  });

  it('nombra las formas con las que el cliente lo dice', () => {
    // Salen del corpus de A7, que las sacó de RF-1.1 y del recorrido medido.
    const regla = reglaDelAviso();

    expect(regla).toMatch(/no llego/i);
    expect(regla).toMatch(/me surgi|enfermo|imposible/i);
  });

  it('dice que no es una pregunta sobre el turno, y por qué', () => {
    // El *por qué* es lo que hace que la regla gane contra la costumbre: el
    // cliente **ya sabe** qué turno tiene, así que recitárselo no le mueve nada.
    const regla = reglaDelAviso();

    expect(regla).toMatch(/ya sabe/i);
    expect(regla).toMatch(/recit|repetirle|leérselo|no le sirve/i);
  });

  it('manda al camino de cancelar, y a su primer paso', () => {
    const regla = reglaDelAviso();

    expect(regla).toMatch(/camino de cancelar/i);
    expect(regla).toMatch(/primer paso/i);
  });

  it('pero sin nombrar la herramienta ni su argumento, que es la regla del archivo', () => {
    // Me lo comí al escribir esta regla y cuatro tests me lo cobraron: el
    // contrato de cada herramienta vive en **su descripción** (T32, T33), y una
    // segunda copia acá se desactualiza sola el día que la firma cambie —RF-7
    // va a tocar justo esta—. La conducta se describe; el contrato no se pega.
    const regla = reglaDelAviso();

    for (const nombre of NOMBRES_DE_HERRAMIENTAS) {
      expect(regla, nombre).not.toContain(nombre);
    }
    expect(regla).not.toMatch(/confirmado/i);
  });

  it('y aclara que ese paso no cancela nada: es lo que saca el miedo', () => {
    // La causa medida: el cliente no pidió que le cancelen, así que el modelo
    // esquiva una herramienta que suena a borrar. Si el prompt dice que el
    // primer paso no borra, deja de ser una decisión arriesgada.
    expect(reglaDelAviso()).toMatch(/no cancela nada|no borra nada|no toca la agenda/i);
  });

  it('y que el aviso lo arma la herramienta y no él', () => {
    // Lo que produce los `ninguna_funcion` con el texto correcto: el modelo
    // hace el primer paso a mano y el turno queda en pie.
    expect(reglaDelAviso()).toMatch(/no se lo contestes a mano|no lo escribas vos|lo arma/i);
  });

  it('no se agregó un ejemplo más: el que ya estaba sigue siendo uno solo', () => {
    // `np-me-colgue` del corpus de A7 **es** este ejemplo, y falló igual. Si
    // alguien más adelante quiere arreglar esto con otro ejemplo, que primero
    // explique por qué el séptimo va a prender donde el sexto no prendió.
    const prompt = promptDeFunes();

    expect(prompt.match(/me re colgué/g) ?? []).toHaveLength(1);
  });
});

/**
 * **La duda entre cancelar y mover no se repregunta a mano** (RF-1.3, A11).
 *
 * **Lo que A8 dejó medido y sin explicar.** De los 30 del corpus quedaron seis
 * fallando; tres iban a *mover*, que todavía no existía, y los otros tres
 * —*"no puedo"*, *"se me complico"*, *"mil disculpas, se me complicó todo
 * hoy"*— son mensajes donde el modelo **repreguntó** en vez de llamar. A8 los
 * anotó como *"mensajes cortos"* y los dejó para acá.
 *
 * **Y no fallaban porque la regla de A8 fuera floja: fallaban porque otra regla
 * del prompt les gana.** Al bullet de derivar le cierra esta frase: *"si no
 * entendés qué quiere, volvé a preguntarle: tenés margen de sobra para
 * repreguntar"*. Un *"no puedo"* pelado es exactamente *"no entendés qué
 * quiere"*, así que el modelo hizo lo que el prompt le pide. Por eso A11 **no
 * agrega un ejemplo más** —A8 ya mostró que por ahí no— ni toca la descripción
 * de la herramienta, que ya nombra el caso y no alcanzó: le abre a esa regla su
 * única excepción, en el bullet donde vive, y completa el del aviso con la
 * mitad que es RF-1.3.
 *
 * **La excepción se sostiene sola, y es el argumento entero:** el primer paso
 * de cancelar **es** la pregunta de RF-1.3 —ofrece las dos salidas— y la hace
 * mejor que el modelo, porque además dice el cargo. Repreguntar a mano es más
 * lento, pierde el cargo y deja el turno en pie.
 */
describe('la duda entre cancelar y mover no se repregunta a mano (RF-1.3, A11)', () => {
  /** El bullet del aviso, el mismo único que fija A8. */
  function reglaDelAviso(): string {
    const bullets = promptDeFunes().split('\n- ');
    const encontrado = bullets.filter((bullet) => /no va a poder ir/i.test(bullet));

    expect(encontrado, 'el bullet del aviso').toHaveLength(1);

    return encontrado[0] ?? '';
  }

  /** El bullet que dice que hay margen para repreguntar: el que competía. */
  function reglaDeRepreguntar(): string {
    const bullets = promptDeFunes().split('\n- ');
    const encontrado = bullets.filter((bullet) => /margen de sobra/i.test(bullet));

    expect(encontrado, 'el bullet de repreguntar').toHaveLength(1);

    return encontrado[0] ?? '';
  }

  it('la regla general de repreguntar le abre su excepción, y ahí mismo', () => {
    // **Acá y no en otro bullet.** Es la regla que gana en ese punto de la
    // decisión: la excepción escrita tres bullets más abajo no compite con
    // ella, compite con el recuerdo de ella.
    const regla = reglaDeRepreguntar();

    expect(regla).toMatch(/margen de sobra/i);
    // **Con otras palabras que el bullet del aviso, y no por estilo.**
    // `reglaDelAviso` se queda con el único bullet que dice *"no va a poder
    // ir"*: repetir ahí esa frase partiría ese filtro en dos y dejaría al
    // prompt con dos copias de la misma regla, que es lo que T32 evita.
    expect(regla).toMatch(/no llega al turno|avisando que no/i);
    expect(regla).not.toMatch(/no va a poder ir/i);
  });

  it('y la excepción dice adónde ir, no solo que no repregunte', () => {
    // Una prohibición sin salida deja al modelo sin nada que hacer con el
    // mensaje. El vocabulario es el mismo de A8 —*"camino de cancelar"*—, que
    // es lo que ata las dos reglas sin depender de en qué orden quedaron.
    expect(reglaDeRepreguntar()).toMatch(/camino de cancelar/i);
  });

  it('sigue sin fijar un número de repreguntas (RNF-3)', () => {
    // El tope es `maxRepreguntas` de la barbería y lo aplica el código (T48).
    // La excepción nueva no puede colar una cifra por la ventana.
    const prompt = promptDeFunes();

    expect(prompt).not.toMatch(/repregunt\w*\s+(una|dos|tres|\d+)\s+ve(z|ces)/i);
    expect(prompt).toMatch(/margen/i);
  });

  it('el bullet del aviso cubre también el mensaje corto, que es RF-1.3', () => {
    expect(reglaDelAviso()).toMatch(/cort|no estás seguro|no sabés a qué/i);
  });

  it('y dice qué hacer con él: arrancar igual, no preguntarle a qué se refiere', () => {
    const regla = reglaDelAviso();

    expect(regla).toMatch(/igual/i);
    expect(regla).toMatch(/a qué se refiere|qué quiso decir|qué quiere decir/i);
  });

  it('porque ese primer paso **es** la pregunta de RF-1.3, y ofrece las dos', () => {
    // Es lo que convierte la prohibición en una mejora: no se le pide que
    // pregunte menos, se le muestra quién pregunta mejor.
    const regla = reglaDelAviso();

    expect(regla).toMatch(/es la pregunta|esa pregunta la hace|la pregunta la hace/i);
    expect(regla).toMatch(/cancelarlo o moverlo|las dos salidas/i);
  });

  it('y la hace mejor, porque sabe el cargo y él no', () => {
    expect(reglaDelAviso()).toMatch(/cargo/i);
  });

  it('equivocarse ahí no cuesta nada, que es lo que lo vuelve la salida segura', () => {
    // El mismo argumento con el que A8 le sacó el miedo a la herramienta,
    // aplicado al caso en que de verdad no sabe: si no se cancela nada, probar
    // es gratis y la respuesta del cliente desempata.
    expect(reglaDelAviso()).toMatch(/no se cancela nada|no rompe nada|no cancela nada/i);
  });

  it('lo único prohibido sigue siendo contestarle el detalle del turno (RF-1.3)', () => {
    // La segunda mitad del requisito, literal: *"y nunca contestar con el
    // detalle del turno como si le hubieran preguntado qué turno tiene"*. Es el
    // tramo medido de las 22:03.
    expect(reglaDelAviso()).toMatch(/qué turno tiene|detalle de su turno/i);
  });

  it('con un solo borde: un "no puedo" sobre el horario recién ofrecido es del horario', () => {
    // El falso positivo que la regla podría crear, y el único que importa: si
    // lo último que le ofreciste fue un horario, esa negativa es sobre **ese
    // horario**. Sin esto, A11 rompería los casos de elección del otro corpus.
    const regla = reglaDelAviso();

    expect(regla).toMatch(/último que le ofreciste|si le ofreciste|recién le ofreciste/i);
    expect(regla).toMatch(/ese horario/i);
  });

  it('no se agregó ningún ejemplo, y menos uno del corpus que se va a medir', () => {
    // **La leccion de A8, que acá vale el doble.** Un caso del corpus copiado en
    // el prompt deja de ser evidencia de que generaliza: es lo que le pasó a
    // `np-me-colgue`. Estos tres son los que A11 viene a arreglar, así que si
    // alguno aparece acá, la medición de A11 no prueba nada.
    const prompt = promptDeFunes().toLowerCase();

    for (const delCorpus of ['no puedo', 'mil disculpas', 'se me complic']) {
      expect(prompt, delCorpus).not.toContain(delCorpus);
    }
    expect(promptDeFunes().match(/me re colgué/g) ?? []).toHaveLength(1);
  });

  it('y nada de esto nombra una herramienta ni un argumento (T32, T33)', () => {
    for (const nombre of NOMBRES_DE_HERRAMIENTAS) {
      expect(reglaDelAviso(), nombre).not.toContain(nombre);
      expect(reglaDeRepreguntar(), nombre).not.toContain(nombre);
    }
    expect(reglaDelAviso()).not.toMatch(/confirmado/i);
    expect(reglaDeRepreguntar()).not.toMatch(/confirmado/i);
  });
});

describe('la persona del mostrador (R23, RF-1.1)', () => {
  const prompt = promptDeFunes();

  it('abre diciendo que atendés el mostrador del local', () => {
    expect(prompt).toMatch(/atendés el mostrador/i);
  });

  it('y ya no dice que sos el asistente de WhatsApp de nadie', () => {
    // RF-1.1 literal: *el rol de quien atiende el mostrador o el teléfono del
    // local, y no el de un asistente*. La palabra no aparece **en ninguna
    // parte**, tampoco como prohibición: una lista de lo que no sos es
    // justamente lo que RF-1.2 manda no hacer.
    expect(prompt).not.toMatch(/asistente/i);
    expect(prompt).not.toMatch(/\bbot\b/i);
  });

  it('el nombre y la dirección siguen saliendo de la fila (RNF-3)', () => {
    expect(prompt).toContain(FUNES.nombre);
    expect(prompt).toContain(FUNES.direccion);
  });

  it('la persona está en el primer bloque, que es el que abre el prompt', () => {
    expect(prompt.indexOf('mostrador')).toBeLessThan(prompt.indexOf('AHORA'));
  });
});

describe('los tres ejemplos del builder (R23, RF-1.2)', () => {
  const prompt = promptDeFunes();

  /** Textuales de la spec, que los dejó escritos *para que no se pierdan*. */
  const LOS_TRES = [
    [
      'hola tenes lugar hoy?',
      '¡Buenas! ¿Cómo va? ¿Estabas buscando un corte de pelo o algun otro servicio?',
    ],
    [
      'uy me re colgué, no llego hoy',
      'No pasa nada, tranqui. Ahí me fijo tu turno para cancelarlo o moverlo si querés.',
    ],
    ['genial gracias', '¡De nada! Nos vemos el sábado, cualquier cosa chiflame.'],
  ] as const;

  /**
   * Los del **camino infeliz**, agregados el 2026-12-18 a pedido del builder.
   *
   * El hueco que tapan estaba escrito y era deliberado: D14 de la 007 dejó
   * abierta *"¿qué pasa con el tono cuando el cliente está enojado?"* porque los
   * tres del barbero son **todos de alguien de buen humor**, y prefirió el hueco
   * anotado antes que un caso inventado. Lo que cambió es que el builder pidió
   * los ejemplos; lo que **no** cambia es que estos tres no están medidos, y por
   * eso el bloque dice de dónde sale cada grupo.
   *
   * Los tres códigos que ilustran caen del lado del **modelo** y no del molde
   * —`DIA_SIN_ATENCION`, `AGENDA_LLENA` y `AVISO_DE_CANCELACION`, los tres en
   * `DEL_MODELO` de `tests/messages/linea.test.ts`—, que es la condición para
   * que un ejemplo sirva de algo: sobre un mensaje determinista el modelo no
   * escribe, así que el ejemplo sería tinta que se paga en cada llamada sin
   * mover nada.
   */
  const LOS_DEL_CAMINO_INFELIZ = [
    [
      'tenes algo el domingo a la mañana?',
      'Uh, los domingos no abro. ¿Querés que te busque algo el sábado?',
    ],
    [
      'necesito si o si hoy',
      'Te entiendo, pero hoy ya no me queda nada libre. ¿Te busco para mañana?',
    ],
    [
      'me estas jodiendo, igual me cobras?',
      'Te entiendo el fastidio, y te lo digo derecho: a esta altura el cargo corre y no es algo ' +
        'que yo pueda sacar. ¿Querés que lo cancelemos igual, o preferís dejarlo?',
    ],
  ] as const;

  it.each(LOS_TRES)('está el de "%s", con su respuesta', (delCliente, laRespuesta) => {
    expect(prompt).toContain(delCliente);
    expect(prompt).toContain(laRespuesta);
  });

  it.each(LOS_DEL_CAMINO_INFELIZ)(
    'está el del camino infeliz de "%s", con su respuesta',
    (delCliente, laRespuesta) => {
      expect(prompt).toContain(delCliente);
      expect(prompt).toContain(laRespuesta);
    },
  );

  it('enseña con ejemplos y no con una lista de prohibiciones', () => {
    // RF-1.2. Lo que se verifica es que el bloque **muestre** la respuesta
    // entera: un *"no suenes a call center"* sin un ejemplo al lado es lo que
    // ya estaba y lo que no alcanzó.
    const bloque = bloquesEstaticos({ barberia: FUNES, servicios: SERVICIOS }).comoSuena;

    expect(bloque.split('→')).toHaveLength(LOS_TRES.length + LOS_DEL_CAMINO_INFELIZ.length + 1);
  });

  it('dice cuáles escribió el barbero y cuáles no', () => {
    // La línea de hoy dice *"están tal cual los escribió el barbero"* y con los
    // del camino infeliz adentro eso sería **falso**. No es prolijidad: el
    // prompt es lo que después se cita como evidencia de qué aprobó el barbero,
    // y A27 de la 002 es la tarea donde los lee. Hasta entonces, el bloque
    // tiene que distinguirlos solo.
    const bloque = bloquesEstaticos({ barberia: FUNES, servicios: SERVICIOS }).comoSuena;

    expect(bloque).toMatch(/los tres primeros.*escribió el barbero/is);
    expect(bloque).toMatch(/sin medir|no están medidos|todavía no los leyó/i);
  });

  it('en los del camino infeliz, la mala noticia va antes que la salida', () => {
    // Es lo que estos tres vienen a enseñar y lo único que los distingue de los
    // otros como grupo: primero se dice que no, después se ofrece algo. El
    // orden inverso —ofrecer y después aclarar que no se puede— es el que suena
    // a que se escondió el problema.
    for (const [, respuesta] of LOS_DEL_CAMINO_INFELIZ) {
      const pregunta = respuesta.indexOf('¿');

      expect(pregunta, `"${respuesta}" no cierra con una salida`).toBeGreaterThan(0);
      // Hay texto antes de la pregunta: la mala noticia no arranca por la salida.
      expect(respuesta.slice(0, pregunta).trim().length).toBeGreaterThan(20);
    }
  });

  it('avisa que son el tono y no un molde para copiar (T52e)', () => {
    // La lección medida de T52e: un ejemplo pesa más que la instrucción que
    // ilustra y el modelo termina buscando esa forma exacta. El renglón que lo
    // desarma es parte del bloque, no un comentario de este test.
    expect(prompt).toMatch(/son el tono.*no un molde/is);
    expect(prompt).toMatch(/no copies/i);
  });

  it('y aclara que los acentos sí se escriben, aunque el ejemplo no los tenga', () => {
    // *"algun"* va textual porque la spec lo fijó textual, y el prompt también
    // dice *español rioplatense*: sin esta aclaración el ejemplo enseñaría a
    // comerse un acento.
    expect(prompt).toContain('algun otro servicio');
    expect(prompt).toMatch(/acentos/i);
  });
});

describe('reaccionar a lo que el cliente trajo (R23, RF-1.3)', () => {
  const prompt = promptDeFunes();

  it('hay un renglón que lo pide, antes del trámite', () => {
    expect(prompt).toMatch(/antes de ir al trámite/i);
  });

  it('y lo acota: pocas palabras y una sola frase', () => {
    // RF-1.3 literal: *sin romper lo que ya está fijado*, o sea frases cortas
    // (001, RNF-4) y una sola pregunta por mensaje.
    expect(prompt).toMatch(/pocas palabras/i);
  });

  it('lo que ya estaba sigue en pie: de a una cosa por mensaje', () => {
    expect(prompt).toMatch(/de a una cosa por mensaje/i);
  });
});

describe('los emojis (R23, RF-1.4, D11)', () => {
  const prompt = promptDeFunes();

  it('se permiten de a uno, en el saludo o el cierre', () => {
    expect(prompt).toMatch(/emoji/i);
    expect(prompt).toMatch(/de a uno/i);
  });

  it('y ninguno en un mensaje que informe un cargo', () => {
    expect(prompt).toMatch(/cargo[^]*?ninguno/i);
  });

  it('la regla vive en el prompt y no en el guardia (D11)', () => {
    // D11: el emoji es tono y no fidelidad. Lo que este test fija es **dónde**
    // está la regla; que el modelo la respete lo mide el juez como parte de
    // naturalidad, y por RF-1.6 no cuenta hasta eso.
    expect(elPromptEstatico({ barberia: FUNES, servicios: SERVICIOS })).toMatch(/emoji/i);
  });
});

describe('las preguntas sin fórmula (R23, RF-1.5)', () => {
  const prompt = promptDeFunes();

  it('trae las dos preguntas que la spec puso de ejemplo', () => {
    expect(prompt).toContain('¿Qué te querés hacer?');
    expect(prompt).toContain('¿Venís por corte, barba o los dos?');
  });

  it('y no trae la fórmula que no se quiere, para no enseñarla (T52e)', () => {
    // RF-1.5 la nombra como el contraejemplo. Escribirla en el prompt para
    // decir que no se use es la forma más rápida de que el modelo la use: la
    // lección de T52e otra vez.
    expect(prompt).not.toContain('¿Para qué servicio es el turno?');
  });

  it('dice por qué, que es lo que hace que un renglón prenda (T51c)', () => {
    expect(prompt).toMatch(/formulario/i);
  });
});

describe('todo lo de RF-1 viaja a las dos vueltas (R23)', () => {
  /**
   * Lo nuevo entra en el bloque **estático**, y eso no es prolijidad: la
   * segunda vuelta manda el mismo prompt que la primera (`elPromptDeLaVuelta`,
   * R20), así que la persona y los ejemplos llegan a la vuelta que **escribe**
   * el mensaje sin que haya que repetirlos en la instrucción del redactor. Si
   * esto cayera del lado dinámico, además, el caché de R25 no lo alcanzaría.
   */
  const LO_DE_RF_1 = [
    ['la persona (RF-1.1)', 'mostrador'],
    ['los ejemplos (RF-1.2)', 'chiflame'],
    ['la reacción breve (RF-1.3)', 'Antes de ir al trámite'],
    ['los emojis (RF-1.4)', 'emoji'],
    ['las preguntas (RF-1.5)', '¿Qué te querés hacer?'],
  ] as const;

  it.each(LO_DE_RF_1)('%s está en el bloque estático', (_que, texto) => {
    expect(elPromptEstatico({ barberia: FUNES, servicios: SERVICIOS })).toContain(texto);
  });
});
