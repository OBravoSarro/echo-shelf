import { useMemo } from 'react'
import { useBookProgressGetter } from '../library/use-book-progress'
import { useLibraryStore } from '../library/library-store'
import { usePlayerStore } from './player-store'
import { resolvePlaybackPoint } from './resume'

/** Carga el libro en el punto guardado si no es el activo. */
const ensureLoaded = async (bookId: string): Promise<boolean> => {
  if (usePlayerStore.getState().activeBookId !== bookId) await usePlayerStore.getState().loadBook(bookId)
  return usePlayerStore.getState().activeBookId === bookId
}

const createControls = (bookId: string) => {
  const player = usePlayerStore.getState
  return {
    /** Sin capitulo explicito: el store decide por donde seguir. */
    toggle: async () => {
      if (player().activeBookId === bookId) await player().playPause()
      else await player().loadBook(bookId, undefined, true)
    },
    prev: async () => {
      if (await ensureLoaded(bookId)) await player().prev()
    },
    next: async () => {
      if (await ensureLoaded(bookId)) await player().next()
    },
    skip: async (seconds: number) => {
      if (await ensureLoaded(bookId)) player().skip(seconds)
    },
    seek: async (seconds: number) => {
      if (await ensureLoaded(bookId)) player().seek(seconds)
    },
    setSpeed: async (speed: number) => {
      if (await ensureLoaded(bookId)) await player().setSpeed(speed)
    },
  }
}

/**
 * Unica fuente para cualquier widget de reproduccion (ficha, "Continuar",
 * mini player, coleccion): mismos datos y mismos controles en todos.
 */
export const useBookPlayback = (bookId: string) => {
  const getProgress = useBookProgressGetter()
  const tracks = useLibraryStore((state) => state.tracksByBook[bookId])
  const saved = useLibraryStore((state) => state.progressByBook[bookId])
  const isActive = usePlayerStore((state) => state.activeBookId === bookId)
  const trackId = usePlayerStore((state) => (state.activeBookId === bookId ? state.currentTrackId : undefined))
  const position = usePlayerStore((state) => (state.activeBookId === bookId ? state.position : 0))
  const duration = usePlayerStore((state) => (state.activeBookId === bookId ? state.duration : 0))
  const playing = usePlayerStore((state) => state.activeBookId === bookId && state.playing)
  const pending = usePlayerStore((state) => state.activeBookId === bookId && state.pending)
  const liveSpeed = usePlayerStore((state) => state.speed)
  const controls = useMemo(() => createControls(bookId), [bookId])
  const snapshot = getProgress(bookId)
  const point = resolvePlaybackPoint({
    tracks: tracks ?? [],
    saved,
    live: trackId ? { trackId, position, duration } : undefined,
    totalDurationSeconds: snapshot.totalSeconds,
  })
  return { ...snapshot, ...point, trackCount: tracks?.length ?? 0, isActive, playing, pending, speed: isActive ? liveSpeed : (saved?.speed ?? liveSpeed), controls }
}
