import type { ZodType, infer as Inferir } from 'zod';

/**
 * Valida un conjunto de variables de entorno y, si falta algo, corta el arranque
 * con la lista completa de lo que hay que corregir.
 *
 * El punto es que falle acá y no cuando llegue el primer mensaje un sábado a la
 * tarde: sin esto, una variable vacía deja el proceso levantado y rompe recién
 * al primer uso.
 */
export function validarEntorno<T extends ZodType>(esquema: T, contexto: string): Inferir<T> {
  const resultado = esquema.safeParse(process.env);
  if (resultado.success) return resultado.data;

  const problemas = resultado.error.issues
    .map((issue) => `  - ${issue.path.join('.') || '(raíz)'}: ${issue.message}`)
    .join('\n');

  throw new Error(
    `No se puede arrancar ${contexto}, falta configuración:\n${problemas}\n\n` +
      'Las variables están documentadas en .env.example.',
  );
}
