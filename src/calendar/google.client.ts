// OAuth2 + llamadas a Google Calendar API. El barbero autoriza una vez
// (flujo OAuth) y acá guardamos/usamos su refresh token para crear, mover
// y borrar eventos cuando cambia un turno en Postgres.
// TODO: getAuthUrl(), handleOAuthCallback(), createEvent(), updateEvent(), deleteEvent()

export {};
