// Worker que consume la cola de recordatorios y dispara el mensaje de
// WhatsApp. Corre como proceso aparte del servidor web
// (ver script "worker" en package.json).
// TODO: procesar cada job de la cola y llamar a webhook/whatsapp.client.ts

export {};
