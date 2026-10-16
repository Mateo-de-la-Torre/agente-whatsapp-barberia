import { createHmac } from 'crypto';
import { createServer } from 'http';
import type { AddressInfo } from 'net';
import express from 'express';
import { describe, expect, it } from 'vitest';
import {
  CABECERA_FIRMA,
  capturarCuerpoCrudo,
  cuerpoCrudoDe,
  firmaValida,
} from '../../src/webhook/whatsapp.signature';

/**
 * La verificación de `X-Hub-Signature-256` (paso 1 del POST del webhook).
 *
 * La URL del webhook es pública —Meta tiene que poder pegarle sin
 * credenciales—, así que la firma es lo único que prueba que un POST salió de
 * Meta y no de cualquiera que descubrió la dirección. Sin ella se pueden sacar y
 * cancelar turnos en nombre de otro, quemar tokens de Claude, y hacerse pasar
 * por el teléfono del barbero (RF-6.12).
 *
 * El secreto de los tests es inventado y no se parece al de producción.
 */
const SECRETO = 'un-app-secret-de-prueba-0123456789';

/** Firma un cuerpo como lo firmaría Meta. */
function firmar(cuerpo: string | Buffer, secreto = SECRETO): string {
  return 'sha256=' + createHmac('sha256', secreto).update(cuerpo).digest('hex');
}

/** Un payload con el espaciado irregular que tiene el de Meta de verdad. */
const CUERPO =
  '{"object":"whatsapp_business_account","entry":[{"changes":[{"field":"messages",' +
  '"value":{"metadata":{"phone_number_id":"123456789012345"},' +
  '"messages":[{"from":"5493415551234","id":"wamid.HBgN","type":"text",' +
  '"text":{"body":"hola, quería un turno"}}]}}]}]}';

describe('firmaValida', () => {
  describe('lo que la tarea pide', () => {
    it('una firma válida pasa', () => {
      const crudo = Buffer.from(CUERPO, 'utf8');
      expect(firmaValida(crudo, firmar(crudo), SECRETO)).toBe(true);
    });

    it('una firma inválida da false', () => {
      const crudo = Buffer.from(CUERPO, 'utf8');
      const inventada = 'sha256=' + 'a'.repeat(64);
      expect(firmaValida(crudo, inventada, SECRETO)).toBe(false);
    });
  });

  describe('por qué tiene que ser el cuerpo crudo', () => {
    it('con un payload minificado y sin escapes, reserializar no se nota', () => {
      // Esto es lo que hace peligrosa la trampa: con el payload de ejemplo,
      // `JSON.stringify(JSON.parse(x))` devuelve exactamente los mismos bytes,
      // así que verificar sobre el body parseado parece funcionar.
      expect(JSON.stringify(JSON.parse(CUERPO))).toBe(CUERPO);
      expect(
        firmaValida(
          Buffer.from(JSON.stringify(JSON.parse(CUERPO)), 'utf8'),
          firmar(CUERPO),
          SECRETO,
        ),
      ).toBe(true);
    });

    it('con un escape unicode, el mismo JSON reserializado ya no valida', () => {
      // Y esto es por qué igual hace falta la opción `verify`: en cuanto el
      // cuerpo trae un escape —o un espacio, o las claves en otro orden—, los
      // bytes que vuelven de `stringify` son otros y la firma no coincide.
      // Falla con los mensajes reales, que son los que tienen acentos.
      const comoLoManda = '{"texto":"ma\\u00f1ana"}';
      const reserializado = JSON.stringify(JSON.parse(comoLoManda));
      expect(reserializado).not.toBe(comoLoManda);
      expect(firmaValida(Buffer.from(reserializado, 'utf8'), firmar(comoLoManda), SECRETO)).toBe(
        false,
      );
    });

    it('un espacio de más en el cuerpo ya no valida', () => {
      const firma = firmar(CUERPO);
      const conEspacio = CUERPO.replace('{"object":', '{ "object": ');
      expect(firmaValida(Buffer.from(conEspacio, 'utf8'), firma, SECRETO)).toBe(false);
    });

    it('un acento escapado no es el mismo cuerpo que el acento crudo', () => {
      // Los dos JSON significan lo mismo y tienen bytes distintos. Los mensajes
      // reales vienen con acentos.
      const conAcento = '{"texto":"mañana"}';
      const escapado = '{"texto":"ma\\u00f1ana"}';
      expect(firmaValida(Buffer.from(escapado, 'utf8'), firmar(conAcento), SECRETO)).toBe(false);
    });

    it('un solo byte cambiado no valida', () => {
      const crudo = Buffer.from(CUERPO, 'utf8');
      const firma = firmar(crudo);
      const tocado = Buffer.from(crudo);
      tocado[tocado.length - 5] ^= 0x01;
      expect(firmaValida(tocado, firma, SECRETO)).toBe(false);
    });

    it('firma los bytes y no el texto', () => {
      // Un 0xFF suelto no es UTF-8 válido: pasar el cuerpo por `toString()`
      // antes de firmarlo lo reemplaza por el carácter de relleno y el HMAC
      // cambia. Es la misma idea que el cuerpo crudo, un nivel más abajo.
      const bytesRaros = Buffer.from([0x7b, 0x22, 0x61, 0x22, 0x3a, 0xff, 0x7d]);
      expect(Buffer.from(bytesRaros.toString('utf8'), 'utf8')).not.toEqual(bytesRaros);
      expect(firmaValida(bytesRaros, firmar(bytesRaros), SECRETO)).toBe(true);
    });

    it('un cuerpo vacío firmado es válido: la función no opina del contenido', () => {
      // Que el payload vacío no sirva para nada lo decide el POST (T23). Acá la
      // única pregunta es si la firma corresponde al cuerpo.
      const vacio = Buffer.alloc(0);
      expect(firmaValida(vacio, firmar(vacio), SECRETO)).toBe(true);
    });
  });

  describe('cabeceras que no sirven', () => {
    const crudo = Buffer.from(CUERPO, 'utf8');

    it('sin cabecera', () => {
      expect(firmaValida(crudo, undefined, SECRETO)).toBe(false);
    });

    it('la cabecera vacía', () => {
      expect(firmaValida(crudo, '', SECRETO)).toBe(false);
    });

    it('el hex solo, sin el prefijo sha256=', () => {
      const sinPrefijo = firmar(crudo).slice('sha256='.length);
      expect(firmaValida(crudo, sinPrefijo, SECRETO)).toBe(false);
    });

    it('otro algoritmo en el prefijo', () => {
      const comoSha1 = firmar(crudo).replace('sha256=', 'sha1=');
      expect(firmaValida(crudo, comoSha1, SECRETO)).toBe(false);
    });

    it('otro prefijo del mismo largo que sha256=, con el hex correcto detrás', () => {
      // `sha512=` mide lo mismo que `sha256=`, así que cortar siete caracteres
      // sin mirar qué dicen deja pasar esta cabecera con la firma válida
      // adentro. El prefijo se compara, no se descuenta.
      const otroPrefijo = firmar(crudo).replace('sha256=', 'sha512=');
      expect(firmaValida(crudo, otroPrefijo, SECRETO)).toBe(false);
    });

    it('un hex más corto o más largo que un SHA-256', () => {
      expect(firmaValida(crudo, 'sha256=' + 'a'.repeat(32), SECRETO)).toBe(false);
      expect(firmaValida(crudo, 'sha256=' + 'a'.repeat(128), SECRETO)).toBe(false);
    });

    it('algo que no es hexadecimal, sin tirar', () => {
      expect(firmaValida(crudo, 'sha256=' + 'z'.repeat(64), SECRETO)).toBe(false);
      expect(firmaValida(crudo, 'sha256=no-es-hex', SECRETO)).toBe(false);
    });

    it('espacios alrededor del hex', () => {
      const firma = firmar(crudo);
      expect(firmaValida(crudo, firma.replace('=', '= '), SECRETO)).toBe(false);
      expect(firmaValida(crudo, firma + ' ', SECRETO)).toBe(false);
    });

    it('el mismo hex en mayúsculas sí vale: el hexadecimal no distingue caso', () => {
      const firma = firmar(crudo);
      const mayusculas = 'sha256=' + firma.slice('sha256='.length).toUpperCase();
      expect(mayusculas).not.toBe(firma);
      expect(firmaValida(crudo, mayusculas, SECRETO)).toBe(true);
    });
  });

  describe('el secreto', () => {
    const crudo = Buffer.from(CUERPO, 'utf8');

    it('una firma hecha con otro secreto no vale', () => {
      expect(firmaValida(crudo, firmar(crudo, 'otro-secreto'), SECRETO)).toBe(false);
    });

    it('con el secreto vacío nada vale, ni siquiera su propia firma', () => {
      // Un secreto vacío es un secreto conocido: cualquiera podría calcular la
      // firma. Si alguna vez llega vacío, lo que corresponde es rechazar todo y
      // no validar a cualquiera.
      expect(firmaValida(crudo, firmar(crudo, ''), '')).toBe(false);
      expect(firmaValida(crudo, firmar(crudo), '')).toBe(false);
    });
  });
});

describe('el cuerpo crudo del request', () => {
  it('el hook lo guarda y se puede recuperar', () => {
    const pedido = {};
    const crudo = Buffer.from(CUERPO, 'utf8');
    capturarCuerpoCrudo(pedido, {}, crudo);
    expect(cuerpoCrudoDe(pedido)).toBe(crudo);
  });

  it('un request que nunca pasó por el hook no tiene cuerpo', () => {
    // Importa que sea `undefined` y no un buffer vacío: con un buffer vacío, el
    // POST verificaría la firma del cuerpo vacío en vez de rechazar el pedido.
    expect(cuerpoCrudoDe({})).toBeUndefined();
  });

  it('dos requests no se pisan', () => {
    const uno = {};
    const otro = {};
    capturarCuerpoCrudo(uno, {}, Buffer.from('uno', 'utf8'));
    capturarCuerpoCrudo(otro, {}, Buffer.from('otro', 'utf8'));
    expect(cuerpoCrudoDe(uno)?.toString('utf8')).toBe('uno');
    expect(cuerpoCrudoDe(otro)?.toString('utf8')).toBe('otro');
  });

  it('con express.json de verdad: quedan los bytes originales y el parseo sigue andando', async () => {
    // Lo que no se puede probar llamando al hook a mano: que express lo acepte
    // como opción `verify`, que corra antes de parsear y que no rompa el body.
    const app = express();
    app.use(express.json({ verify: capturarCuerpoCrudo }));

    let visto: { body: unknown; crudo: Buffer | undefined; valida: boolean } | undefined;
    app.post('/webhook/whatsapp', (req, res) => {
      const crudo = cuerpoCrudoDe(req);
      visto = {
        body: req.body,
        crudo,
        valida: crudo !== undefined && firmaValida(crudo, req.get(CABECERA_FIRMA), SECRETO),
      };
      res.sendStatus(200);
    });

    const servidor = createServer(app);
    await new Promise<void>((listo) => servidor.listen(0, '127.0.0.1', listo));
    const { port } = servidor.address() as AddressInfo;

    try {
      const respuesta = await fetch(`http://127.0.0.1:${port}/webhook/whatsapp`, {
        method: 'POST',
        // La cabecera va con el nombre literal que manda Meta, no con la
        // constante: así el test se rompe si la constante deja de coincidir.
        headers: { 'content-type': 'application/json', 'x-hub-signature-256': firmar(CUERPO) },
        body: CUERPO,
      });
      expect(respuesta.status).toBe(200);
    } finally {
      await new Promise<void>((listo) => servidor.close(() => listo()));
    }

    expect(visto?.crudo?.toString('utf8')).toBe(CUERPO);
    expect(visto?.valida).toBe(true);
    expect(visto?.body).toMatchObject({ object: 'whatsapp_business_account' });
  });
});
