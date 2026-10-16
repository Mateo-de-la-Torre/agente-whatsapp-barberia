// Acá vive la llamada a la API de Claude con function calling: recibe el
// mensaje del cliente + el contexto de la conversación, y devuelve qué
// función ejecutar (ver ./tools.ts) y con qué datos. Nunca escribe directo
// en la base — eso lo hace el backend después de leer la respuesta.
// TODO: instanciar @anthropic-ai/sdk y armar la llamada con SYSTEM_PROMPT + tools.

export {};
