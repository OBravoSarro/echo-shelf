/**
 * Registro corto de lo que hace el reproductor (cargas, posiciones, fines de
 * capitulo, guardados). Vive solo en el dispositivo y se puede copiar desde
 * Ajustes para diagnosticar fallos que solo pasan en el movil.
 */
const STORAGE_KEY = 'echo-shelf:playback-log'
const MAX_ENTRIES = 80

export interface PlaybackLogEntry {
  at: string
  event: string
  data?: Record<string, unknown>
}

const round = (value: unknown): unknown => (typeof value === 'number' && Number.isFinite(value) ? Math.round(value * 10) / 10 : value)

export const readPlaybackLog = (): PlaybackLogEntry[] => {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    return raw ? (JSON.parse(raw) as PlaybackLogEntry[]) : []
  } catch {
    return []
  }
}

export const logPlayback = (event: string, data?: Record<string, unknown>): void => {
  try {
    const entry: PlaybackLogEntry = {
      at: new Date().toISOString(),
      event,
      data: data && Object.fromEntries(Object.entries(data).map(([key, value]) => [key, round(value)])),
    }
    const entries = [...readPlaybackLog(), entry].slice(-MAX_ENTRIES)
    localStorage.setItem(STORAGE_KEY, JSON.stringify(entries))
  } catch {
    // Sin almacenamiento (modo privado, cuota): el diagnostico es opcional.
  }
}

export const clearPlaybackLog = (): void => {
  try {
    localStorage.removeItem(STORAGE_KEY)
  } catch {
    // ignorado
  }
}

export const formatPlaybackLog = (entries: PlaybackLogEntry[]): string =>
  entries.map((entry) => `${entry.at.slice(5, 19).replace('T', ' ')} ${entry.event} ${entry.data ? JSON.stringify(entry.data) : ''}`.trim()).join('\n')
