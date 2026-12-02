import type { AudioTrack, ListeningProgress } from '../../domain/audiobook'

/** Ultimos segundos de un capitulo en los que ya cuenta como terminado. */
export const FINISHED_TAIL_SECONDS = 3

/**
 * Capitulo por el que seguir. Si el guardado dice que el capitulo se termino,
 * se continua en el siguiente (antes se volvia a empezar el mismo desde 0).
 */
export const resolveResumeIndex = (tracks: AudioTrack[], progress?: ListeningProgress, trackId?: string): number => {
  const targetId = trackId ?? progress?.trackId
  const found = targetId ? tracks.findIndex((item) => item.id === targetId) : 0
  if (found < 0) return 0
  if (!trackId && progress?.completed && found < tracks.length - 1) return found + 1
  return found
}

/**
 * Un "fin de capitulo" que no puede ser real: llega sin haber escuchado desde
 * la posicion reanudada hasta el final. Pasa en iOS cuando el navegador da una
 * duracion mas corta que la real y recorta la posicion.
 * `playedSeconds` es audio realmente avanzado (sin saltos), no tiempo de reloj.
 */
export const isSpuriousEnd = ({
  startAt,
  duration,
  knownDuration,
  playedSeconds,
}: {
  startAt: number
  duration: number
  knownDuration?: number
  playedSeconds: number
}): boolean => {
  if (!(startAt > 0)) return false
  const reachable = Math.max(0, playedSeconds) + 5
  if (duration > 0) {
    // La posicion guardada no estaba terminada (si no, se habria reanudado en
    // el siguiente): si el navegador dice que el capitulo acaba ahi, se equivoca.
    if (startAt > duration - FINISHED_TAIL_SECONDS) return true
    return duration - startAt > reachable
  }
  // Sin duracion del navegador, la guardada (puede ser una estimacion) como ultimo recurso.
  const known = Number(knownDuration ?? 0)
  return known > 0 && known - startAt > reachable
}
