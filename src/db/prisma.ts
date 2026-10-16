import { PrismaClient } from '@prisma/client';

// Instancia única de Prisma para todo el backend (fuente de verdad de
// turnos, clientes y servicios).
export const prisma = new PrismaClient();
