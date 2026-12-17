/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Public URL of a hosted backend. Unset, the console uses the Vite proxy at /api. */
  readonly VITE_API_BASE_URL?: string;
}
