-- AlterTable
ALTER TABLE "Barberia" ADD COLUMN     "googleCalendarEscritura" TEXT,
ADD COLUMN     "googleCalendariosLectura" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "sincronizacionSegundos" INTEGER NOT NULL DEFAULT 120,
ADD COLUMN     "tiposEventoQueOcupan" TEXT[] DEFAULT ARRAY['default', 'outOfOffice', 'focusTime']::TEXT[],
ADD COLUMN     "ventanaSincronizacionDias" INTEGER NOT NULL DEFAULT 15;

-- AlterTable
ALTER TABLE "Servicio" ADD COLUMN     "colorId" TEXT;

-- CreateTable
CREATE TABLE "ColisionCalendario" (
    "id" TEXT NOT NULL,
    "barberiaId" TEXT NOT NULL,
    "turnoId" TEXT NOT NULL,
    "inicio" TIMESTAMP(3) NOT NULL,
    "detectadaEn" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "avisadaEn" TIMESTAMP(3),

    CONSTRAINT "ColisionCalendario_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ColisionCalendario_barberiaId_avisadaEn_idx" ON "ColisionCalendario"("barberiaId", "avisadaEn");

-- CreateIndex
CREATE UNIQUE INDEX "ColisionCalendario_turnoId_inicio_key" ON "ColisionCalendario"("turnoId", "inicio");

-- AddForeignKey
ALTER TABLE "ColisionCalendario" ADD CONSTRAINT "ColisionCalendario_barberiaId_fkey" FOREIGN KEY ("barberiaId") REFERENCES "Barberia"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ColisionCalendario" ADD CONSTRAINT "ColisionCalendario_turnoId_fkey" FOREIGN KEY ("turnoId") REFERENCES "Turno"("id") ON DELETE CASCADE ON UPDATE CASCADE;
