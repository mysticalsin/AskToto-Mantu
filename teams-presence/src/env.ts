export interface PresenceNamespace {
  idFromName(name: string): unknown
  get(id: unknown): PresenceStub
}

export interface PresenceStub {
  fetch(request: Request): Promise<Response>
}

export interface Env {
  PRESENCE_ENABLED?: string
  PRESENCE_APP_ID?: string
  ALLOWED_TENANTS?: string
  TEAMS_APP_CATALOG_ID?: string
  PRESENCE_CLIENT_SECRET?: string
  /** D-TJ-05 option A is ASSUMED. Anything other than `off` uninstalls after leave. */
  PRESENCE_UNINSTALL?: string
  MEETING_PRESENCE?: PresenceNamespace
}
