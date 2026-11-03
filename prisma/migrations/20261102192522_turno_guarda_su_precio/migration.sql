-- `Turno` guarda el precio del servicio al momento de confirmar.
--
-- En tres pasos y escrita a mano: el `ALTER TABLE ... ADD COLUMN NOT NULL` que
-- genera Prisma solo funciona con la tabla vacía, y el día que esta migración
-- corra sobre turnos reales tiene que no perder nada. El relleno usa el precio
-- que el servicio tiene hoy, que es lo mejor que se puede saber de un turno ya
-- creado: a partir de acá cada turno guarda el suyo y deja de depender de eso.

-- 1. La columna, por ahora opcional para que los turnos existentes entren.
ALTER TABLE "Turno" ADD COLUMN "precio" DECIMAL(12,2);

-- 2. Los turnos que ya existían, con el precio actual de su servicio.
UPDATE "Turno" AS t
SET "precio" = s."precio"
FROM "Servicio" AS s
WHERE t."servicioId" = s."id" AND t."precio" IS NULL;

-- 3. Obligatoria: un turno sin precio no tiene que poder existir.
ALTER TABLE "Turno" ALTER COLUMN "precio" SET NOT NULL;
