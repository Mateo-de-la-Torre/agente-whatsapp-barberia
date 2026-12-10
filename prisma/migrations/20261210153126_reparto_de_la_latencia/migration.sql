-- AlterTable
ALTER TABLE "EventoAgente" ADD COLUMN     "latenciaDecisionMs" INTEGER,
ADD COLUMN     "latenciaRedaccionMs" INTEGER,
ADD COLUMN     "redaccion" TEXT;
