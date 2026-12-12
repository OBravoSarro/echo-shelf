import { env } from './env'

/** URL de una funcion serverless de /api, respetando `authApiBaseUrl` si esta configurada. */
export const buildApiUrl = (path: string): string => {
  const base = env.authApiBaseUrl?.trim()
  if (!base) return path
  if (base.endsWith('/')) return `${base.slice(0, -1)}${path}`
  return `${base}${path}`
}
