export interface Bindings {
  DB: D1Database;
  ALLOWED_ORIGINS?: string;
  OWNER_USERNAME?: string;
  OWNER_PASSWORD?: string;
  SESSION_SECRET?: string;
}

export interface AppRuntimeOptions {
  now?: () => number;
  fetchImpl?: typeof fetch;
}

export interface AppVariables {
  ownerSession?: {
    sub: "owner";
    iat: number;
    exp: number;
    ver: number;
  };
}

export interface AppEnv {
  Bindings: Bindings;
  Variables: AppVariables;
}
