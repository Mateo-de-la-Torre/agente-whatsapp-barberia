/**
 * Política de cancelación: cuánto se cobra y cómo se le cuenta al cliente
 * (RF-3.3, RF-5.2, RF-5.3).
 *
 * Los tres parámetros llegan siempre por argumento, nunca leídos de una
 * constante: viven en `Barberia` porque la barbería que se venda la semana que
 * viene tiene otra política (RNF-3, principio 5 de la constitución). Los valores
 * del piloto —4 horas, 50 %, 100 %— están en `docs/datos-barberia.md` y no
 * aparecen en este archivo.
 *
 * Funciones puras, sin Prisma ni red adentro. Acá se calcula el monto y se arma
 * el texto; quién decide cobrarlo es el ejecutor de `cancelar_turno`, y el
 * registro de la deuda es materia de la spec 001b.
 *
 * Sobre la aclaración pendiente de `datos-barberia.md` —si el barbero realmente
 * cobra el 50 % o lo deja pasar—: no hace falta esperarla para escribir esto. Si
 * la respuesta es que no lo cobra, `pctPenalidadCancelacion` queda en 0 y tanto
 * el cálculo como el texto se adaptan solos, sin tocar código.
 */

/** Los tres parámetros de política de `Barberia`. */
export interface Politica {
  /** Anticipación a partir de la cual se cancela sin cargo. 4 en el piloto. */
  horasCancelacionSinCargo: number;
  /** Porcentaje del precio que se cobra al cancelar más tarde. 50 en el piloto. */
  pctPenalidadCancelacion: number;
  /** Porcentaje que se cobra al no presentarse. 100 en el piloto. */
  pctPenalidadNoShow: number;
}

export interface Penalidad {
  /** Si corresponde cobrar algo. Falso también cuando el porcentaje configurado es 0. */
  hayPenalidad: boolean;
  /** El porcentaje aplicado, o 0 si no hay penalidad. */
  porcentaje: number;
  /** El monto a cobrar, redondeado a dos decimales. 0 si no hay penalidad. */
  monto: number;
  /** Horas entre `ahora` y el turno. Negativo si el turno ya pasó. */
  horasDeAnticipacion: number;
}

function validarPolitica(politica: Politica): void {
  const { horasCancelacionSinCargo, pctPenalidadCancelacion, pctPenalidadNoShow } = politica;

  if (!Number.isFinite(horasCancelacionSinCargo) || horasCancelacionSinCargo < 0) {
    throw new Error(
      `Las horas de cancelación sin cargo no pueden ser negativas, y llegó ${horasCancelacionSinCargo}.`,
    );
  }
  for (const [nombre, pct] of [
    ['de cancelación', pctPenalidadCancelacion],
    ['por no presentarse', pctPenalidadNoShow],
  ] as const) {
    if (!Number.isFinite(pct) || pct < 0 || pct > 100) {
      throw new Error(`El porcentaje ${nombre} va de 0 a 100, y llegó ${pct}.`);
    }
  }
}

/** Un porcentaje de un precio, redondeado a dos decimales como la columna que lo guarda. */
function montoDe(precio: number, porcentaje: number): number {
  // Se multiplica antes de dividir para no arrastrar el error del punto flotante
  // de dividir por 100 primero. `montoPenalidad` es Decimal(12, 2).
  return Math.round(precio * porcentaje) / 100;
}

/**
 * Qué corresponde cobrar por cancelar un turno en este momento.
 *
 * El límite es inclusivo del lado del cliente: cancelar con exactamente la
 * anticipación configurada **no** tiene cargo, porque RF-5.1 dice "igual o mayor
 * a la configurada". Un minuto menos ya cae en RF-5.2.
 *
 * La comparación se hace en milisegundos y no sobre las horas redondeadas, para
 * que el borde de las 4 h no dependa de un redondeo.
 */
export function calcularPenalidad(args: {
  inicio: Date;
  ahora: Date;
  precio: number;
  politica: Politica;
}): Penalidad {
  const { inicio, ahora, precio, politica } = args;

  if (Number.isNaN(inicio.getTime())) {
    throw new Error('El inicio del turno no es una fecha válida.');
  }
  if (Number.isNaN(ahora.getTime())) {
    throw new Error('El momento actual no es una fecha válida.');
  }
  if (!Number.isFinite(precio) || precio < 0) {
    throw new Error(`El precio del servicio no puede ser negativo, y llegó ${precio}.`);
  }
  validarPolitica(politica);

  const faltanMs = inicio.getTime() - ahora.getTime();
  const limiteMs = politica.horasCancelacionSinCargo * 60 * 60 * 1000;

  const tarde = faltanMs < limiteMs;
  const porcentaje = tarde ? politica.pctPenalidadCancelacion : 0;

  return {
    // Con el porcentaje en 0 no hay nada que advertir ni que cobrar, aunque la
    // cancelación sea tardía: RF-5.2 pide avisar un monto, y el monto sería 0.
    hayPenalidad: porcentaje > 0,
    porcentaje,
    monto: montoDe(precio, porcentaje),
    horasDeAnticipacion: Math.round((faltanMs / (60 * 60 * 1000)) * 100) / 100,
  };
}

function enHoras(cantidad: number): string {
  return cantidad === 1 ? '1 hora' : `${cantidad} horas`;
}

/**
 * El aviso de política que va en la confirmación del turno (RF-3.3): hasta
 * cuándo se puede cancelar sin cargo, qué se cobra si se cancela después y qué
 * se cobra si el cliente no se presenta.
 *
 * Se adapta a la configuración en vez de anunciar reglas que no se aplican. Si no
 * hay penalidad por cancelar tarde —o si el límite de horas es 0, con lo cual
 * nunca es tarde—, no se menciona ningún plazo: decir "sin cargo hasta 4 horas
 * antes" cuando después tampoco hay cargo solo confunde. Si no hay penalidad por
 * no presentarse, esa línea no aparece.
 */
export function textoPolitica(politica: Politica): string {
  validarPolitica(politica);

  const lineas: string[] = [];

  if (politica.pctPenalidadCancelacion === 0 || politica.horasCancelacionSinCargo === 0) {
    lineas.push('Podés cancelar cuando quieras, sin cargo.');
  } else {
    lineas.push(
      `Podés cancelar sin cargo hasta ${enHoras(politica.horasCancelacionSinCargo)} antes del turno.`,
      `Si cancelás con menos tiempo, se cobra el ${politica.pctPenalidadCancelacion} % del servicio.`,
    );
  }

  if (politica.pctPenalidadNoShow === 100) {
    // "el 100 % del servicio" se lee peor que esto, y es como lo dice RF-3.3.
    lineas.push('Si no venís, se cobra el turno completo.');
  } else if (politica.pctPenalidadNoShow > 0) {
    lineas.push(`Si no venís, se cobra el ${politica.pctPenalidadNoShow} % del servicio.`);
  }

  return lineas.join('\n');
}
