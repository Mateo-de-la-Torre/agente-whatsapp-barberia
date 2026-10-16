-- CreateEnum
CREATE TYPE "EstadoTurno" AS ENUM ('confirmado', 'cancelado', 'completado', 'no_asistido');

-- CreateTable
CREATE TABLE "Barberia" (
    "id" TEXT NOT NULL,
    "nombre" TEXT NOT NULL,
    "telefono" TEXT NOT NULL,
    "whatsappPhoneNumberId" TEXT NOT NULL,
    "telefonoAdmin" TEXT NOT NULL,
    "direccion" TEXT NOT NULL,
    "zonaHoraria" TEXT NOT NULL DEFAULT 'America/Argentina/Cordoba',
    "bloqueMinutos" INTEGER NOT NULL DEFAULT 40,
    "ventanaReservaDias" INTEGER NOT NULL DEFAULT 14,
    "anticipacionMinimaMin" INTEGER NOT NULL DEFAULT 60,
    "horasCancelacionSinCargo" INTEGER NOT NULL DEFAULT 4,
    "pctPenalidadCancelacion" INTEGER NOT NULL DEFAULT 50,
    "pctPenalidadNoShow" INTEGER NOT NULL DEFAULT 100,
    "horasDerivacion" INTEGER NOT NULL DEFAULT 12,
    "maxRepreguntas" INTEGER NOT NULL DEFAULT 2,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Barberia_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Cliente" (
    "id" TEXT NOT NULL,
    "barberiaId" TEXT NOT NULL,
    "telefono" TEXT NOT NULL,
    "nombre" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Cliente_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Servicio" (
    "id" TEXT NOT NULL,
    "barberiaId" TEXT NOT NULL,
    "nombre" TEXT NOT NULL,
    "nombreCorto" TEXT NOT NULL,
    "categoria" TEXT NOT NULL,
    "precio" DECIMAL(12,2) NOT NULL,
    "duracionMin" INTEGER NOT NULL,
    "bloques" INTEGER NOT NULL DEFAULT 1,
    "orden" INTEGER NOT NULL DEFAULT 0,
    "activo" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "Servicio_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HorarioServicio" (
    "id" TEXT NOT NULL,
    "servicioId" TEXT NOT NULL,
    "diaSemana" INTEGER NOT NULL,
    "hora" TEXT NOT NULL,

    CONSTRAINT "HorarioServicio_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Turno" (
    "id" TEXT NOT NULL,
    "barberiaId" TEXT NOT NULL,
    "clienteId" TEXT NOT NULL,
    "servicioId" TEXT NOT NULL,
    "inicio" TIMESTAMP(3) NOT NULL,
    "fin" TIMESTAMP(3) NOT NULL,
    "estado" "EstadoTurno" NOT NULL DEFAULT 'confirmado',
    "nombreTercero" TEXT,
    "canceladoEn" TIMESTAMP(3),
    "penalidadAplicada" BOOLEAN NOT NULL DEFAULT false,
    "montoPenalidad" DECIMAL(12,2),
    "googleEventId" TEXT,
    "recordatorioJobId" TEXT,
    "recordatorioEnviadoEn" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Turno_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BloqueOcupado" (
    "id" TEXT NOT NULL,
    "barberiaId" TEXT NOT NULL,
    "inicio" TIMESTAMP(3) NOT NULL,
    "turnoId" TEXT,
    "origen" TEXT NOT NULL DEFAULT 'turno',

    CONSTRAINT "BloqueOcupado_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Conversacion" (
    "id" TEXT NOT NULL,
    "barberiaId" TEXT NOT NULL,
    "clienteId" TEXT NOT NULL,
    "derivadaHasta" TIMESTAMP(3),
    "repreguntas" INTEGER NOT NULL DEFAULT 0,
    "turnoOfrecido" BOOLEAN NOT NULL DEFAULT false,
    "propuesta" JSONB,
    "horariosOfrecidos" JSONB,
    "ultimoMensajeEn" TIMESTAMP(3),

    CONSTRAINT "Conversacion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EventoAgente" (
    "id" TEXT NOT NULL,
    "barberiaId" TEXT NOT NULL,
    "conversacionId" TEXT NOT NULL,
    "funcion" TEXT NOT NULL,
    "argumentos" JSONB,
    "resultado" TEXT NOT NULL,
    "origen" TEXT NOT NULL,
    "latenciaMs" INTEGER NOT NULL,
    "creadoEn" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EventoAgente_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TranscripcionConversacion" (
    "id" TEXT NOT NULL,
    "barberiaId" TEXT NOT NULL,
    "conversacionId" TEXT NOT NULL,
    "motivo" TEXT NOT NULL,
    "mensajes" JSONB NOT NULL,
    "creadoEn" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TranscripcionConversacion_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Barberia_telefono_key" ON "Barberia"("telefono");

-- CreateIndex
CREATE UNIQUE INDEX "Barberia_whatsappPhoneNumberId_key" ON "Barberia"("whatsappPhoneNumberId");

-- CreateIndex
CREATE UNIQUE INDEX "Cliente_barberiaId_telefono_key" ON "Cliente"("barberiaId", "telefono");

-- CreateIndex
CREATE UNIQUE INDEX "Servicio_barberiaId_nombre_key" ON "Servicio"("barberiaId", "nombre");

-- CreateIndex
CREATE UNIQUE INDEX "HorarioServicio_servicioId_diaSemana_hora_key" ON "HorarioServicio"("servicioId", "diaSemana", "hora");

-- CreateIndex
CREATE INDEX "Turno_barberiaId_inicio_idx" ON "Turno"("barberiaId", "inicio");

-- CreateIndex
CREATE INDEX "Turno_clienteId_estado_idx" ON "Turno"("clienteId", "estado");

-- CreateIndex
CREATE INDEX "BloqueOcupado_turnoId_idx" ON "BloqueOcupado"("turnoId");

-- CreateIndex
CREATE UNIQUE INDEX "BloqueOcupado_barberiaId_inicio_key" ON "BloqueOcupado"("barberiaId", "inicio");

-- CreateIndex
CREATE UNIQUE INDEX "Conversacion_barberiaId_clienteId_key" ON "Conversacion"("barberiaId", "clienteId");

-- CreateIndex
CREATE INDEX "EventoAgente_conversacionId_creadoEn_idx" ON "EventoAgente"("conversacionId", "creadoEn");

-- CreateIndex
CREATE INDEX "EventoAgente_barberiaId_creadoEn_idx" ON "EventoAgente"("barberiaId", "creadoEn");

-- CreateIndex
CREATE INDEX "TranscripcionConversacion_barberiaId_creadoEn_idx" ON "TranscripcionConversacion"("barberiaId", "creadoEn");

-- AddForeignKey
ALTER TABLE "Cliente" ADD CONSTRAINT "Cliente_barberiaId_fkey" FOREIGN KEY ("barberiaId") REFERENCES "Barberia"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Servicio" ADD CONSTRAINT "Servicio_barberiaId_fkey" FOREIGN KEY ("barberiaId") REFERENCES "Barberia"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HorarioServicio" ADD CONSTRAINT "HorarioServicio_servicioId_fkey" FOREIGN KEY ("servicioId") REFERENCES "Servicio"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Turno" ADD CONSTRAINT "Turno_barberiaId_fkey" FOREIGN KEY ("barberiaId") REFERENCES "Barberia"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Turno" ADD CONSTRAINT "Turno_clienteId_fkey" FOREIGN KEY ("clienteId") REFERENCES "Cliente"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Turno" ADD CONSTRAINT "Turno_servicioId_fkey" FOREIGN KEY ("servicioId") REFERENCES "Servicio"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BloqueOcupado" ADD CONSTRAINT "BloqueOcupado_barberiaId_fkey" FOREIGN KEY ("barberiaId") REFERENCES "Barberia"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BloqueOcupado" ADD CONSTRAINT "BloqueOcupado_turnoId_fkey" FOREIGN KEY ("turnoId") REFERENCES "Turno"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Conversacion" ADD CONSTRAINT "Conversacion_barberiaId_fkey" FOREIGN KEY ("barberiaId") REFERENCES "Barberia"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Conversacion" ADD CONSTRAINT "Conversacion_clienteId_fkey" FOREIGN KEY ("clienteId") REFERENCES "Cliente"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EventoAgente" ADD CONSTRAINT "EventoAgente_barberiaId_fkey" FOREIGN KEY ("barberiaId") REFERENCES "Barberia"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EventoAgente" ADD CONSTRAINT "EventoAgente_conversacionId_fkey" FOREIGN KEY ("conversacionId") REFERENCES "Conversacion"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TranscripcionConversacion" ADD CONSTRAINT "TranscripcionConversacion_barberiaId_fkey" FOREIGN KEY ("barberiaId") REFERENCES "Barberia"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TranscripcionConversacion" ADD CONSTRAINT "TranscripcionConversacion_conversacionId_fkey" FOREIGN KEY ("conversacionId") REFERENCES "Conversacion"("id") ON DELETE CASCADE ON UPDATE CASCADE;
