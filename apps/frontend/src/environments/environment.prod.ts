const runtime = globalThis as typeof globalThis & { RUNTIME_CONFIG?: { backendUrl?: string } };
const backendUrl = runtime.RUNTIME_CONFIG?.backendUrl?.trim() || '/api/';

export const environment = {
  production: true,
  backendUrl: `${backendUrl.replace(/\/+$/, '')}/`
};
