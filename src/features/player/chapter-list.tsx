import { AnimatePresence, motion, useReducedMotion } from 'framer-motion'
import { AlertCircle, ArrowDown, ArrowUp, CheckCircle2, Circle, Download, HardDriveDownload, LoaderCircle, RefreshCw, Trash2 } from 'lucide-react'
import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { EqualizerBars } from '../../components/ui/equalizer-bars'
import type { AudioTrack } from '../../domain/audiobook'
import { resolveTrackDurationSeconds } from '../../lib/book-progress'
import { formatSeconds } from '../../lib/format'
import { useDownloadStore } from '../downloads/download-store'
import { useLibraryStore } from '../library/library-store'
import { usePlayerStore } from './player-store'
import { percentOf } from './playback-status-label'

/** Tras tocar la lista no se mueve sola durante este tiempo. */
const USER_SCROLL_HOLD_MS = 8000

interface ChapterListProps {
  bookId: string
  tracks: AudioTrack[]
  totalDurationSeconds: number
  readTrackIds: string[]
  /** Capitulo activo o, si el libro no esta cargado, por el que se seguiria. */
  targetTrackId?: string
  isActive: boolean
  playing: boolean
  position: number
  duration: number
}

/**
 * Capitulos en un panel con altura acotada y scroll propio. Se coloca en el
 * capitulo actual y lo sigue al cambiar, moviendo solo el panel (nunca la
 * pagina) y sin interrumpir a quien lo esta explorando. El scroll se encadena
 * con el de la pagina al llegar a los extremos.
 */
export const ChapterList = ({ bookId, tracks, totalDurationSeconds, readTrackIds, targetTrackId, isActive, playing, position, duration }: ChapterListProps) => {
  const reduceMotion = useReducedMotion()
  const scrollRef = useRef<HTMLDivElement>(null)
  const lastTouchedAt = useRef(0)
  const placedFor = useRef<string>()
  const [away, setAway] = useState<'up' | 'down'>()
  const [atEnd, setAtEnd] = useState(true)

  const findRow = useCallback(
    () => (targetTrackId ? scrollRef.current?.querySelector<HTMLElement>(`[data-track-id="${CSS.escape(targetTrackId)}"]`) : undefined),
    [targetTrackId],
  )

  const measure = useCallback(() => {
    const box = scrollRef.current
    if (!box) return
    setAtEnd(box.scrollTop + box.clientHeight >= box.scrollHeight - 2)
    const row = findRow()
    if (!row) return setAway(undefined)
    if (row.offsetTop + row.offsetHeight <= box.scrollTop + 8) setAway('up')
    else if (row.offsetTop >= box.scrollTop + box.clientHeight - 8) setAway('down')
    else setAway(undefined)
  }, [findRow])

  const scrollToTarget = useCallback(
    (smooth: boolean) => {
      const box = scrollRef.current
      const row = findRow()
      if (!box || !row) return
      // Deja el capitulo anterior a la vista y, debajo, los siguientes.
      const top = Math.max(0, row.offsetTop - row.offsetHeight)
      box.scrollTo({ top, behavior: smooth && !reduceMotion ? 'smooth' : 'instant' })
    },
    [findRow, reduceMotion],
  )

  useLayoutEffect(() => {
    const first = placedFor.current !== bookId
    if (targetTrackId) {
      if (first) {
        placedFor.current = bookId
        lastTouchedAt.current = 0
        scrollToTarget(false)
      } else if (Date.now() - lastTouchedAt.current > USER_SCROLL_HOLD_MS) {
        scrollToTarget(true)
      }
    }
    measure()
  }, [bookId, measure, scrollToTarget, targetTrackId, tracks.length])

  // Girar el movil o cambiar el tamano de la ventana cambia la altura del panel.
  useEffect(() => {
    const box = scrollRef.current
    if (!box || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => measure())
    observer.observe(box)
    return () => observer.disconnect()
  }, [measure])

  const touched = () => {
    lastTouchedAt.current = Date.now()
  }

  return (
    <motion.div
      className="grouped relative"
      initial={reduceMotion ? false : { opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.5, ease: [0.16, 1, 0.3, 1] }}
    >
      <div
        ref={scrollRef}
        data-testid="chapter-scroll"
        onScroll={measure}
        onWheel={touched}
        onTouchStart={touched}
        onTouchMove={touched}
        onPointerDown={touched}
        onKeyDown={touched}
        className="scrollbar-subtle relative max-h-[min(62dvh,36rem)] overflow-y-auto lg:max-h-[max(20rem,calc(100dvh-17rem))]"
      >
        {tracks.map((track, index) => {
          const trackDuration = resolveTrackDurationSeconds({ track, totalDurationSeconds, trackCount: tracks.length })
          const isTarget = track.id === targetTrackId
          const isRead = readTrackIds.includes(track.id)
          // El capitulo actual muestra por donde va aunque ya estuviera leido.
          const total = isTarget && duration > 0 ? duration : trackDuration
          const progress = isTarget && position > 0 && total > 0 ? Math.min(100, (position / total) * 100) : isRead ? 100 : 0
          return (
            <ChapterRow
              key={track.id}
              bookId={bookId}
              track={track}
              index={index}
              trackDuration={total}
              trackProgress={Math.round(progress * 2) / 2}
              isCurrent={isTarget}
              isLoaded={isTarget && isActive}
              isRead={isRead}
              playing={isTarget && playing}
            />
          )
        })}
      </div>
      {!atEnd && <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 bottom-0 h-12 bg-gradient-to-t from-black/60 to-transparent" />}
      <AnimatePresence>
        {away && (
          <motion.button
            type="button"
            initial={reduceMotion ? false : { opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={reduceMotion ? undefined : { opacity: 0, y: 8 }}
            onClick={() => {
              lastTouchedAt.current = 0
              scrollToTarget(true)
            }}
            className="btn-pill glass-strong absolute inset-x-0 bottom-3 z-10 mx-auto w-fit text-[12px] text-white"
          >
            {away === 'up' ? <ArrowUp className="size-3.5" /> : <ArrowDown className="size-3.5" />} Ir al actual
          </motion.button>
        )}
      </AnimatePresence>
    </motion.div>
  )
}

interface ChapterRowProps {
  bookId: string
  track: AudioTrack
  index: number
  trackDuration: number
  trackProgress: number
  isCurrent: boolean
  /** Es el capitulo cargado en el reproductor (no solo el que tocaria). */
  isLoaded: boolean
  isRead: boolean
  playing: boolean
}

/** Memoizada: con muchos capitulos, cada tick del audio solo repinta la actual. */
const ChapterRow = memo(({ bookId, track, index, trackDuration, trackProgress, isCurrent, isLoaded, isRead, playing: isPlayingThis }: ChapterRowProps) => {
  const loadBook = usePlayerStore((state) => state.loadBook)
  const cancelLoad = usePlayerStore((state) => state.cancelLoad)
  const isLoading = usePlayerStore((state) => isLoaded && state.pending && state.loadStatus.trackId === track.id)
  const loadStatus = usePlayerStore((state) => (isLoaded && state.loadStatus.trackId === track.id ? state.loadStatus : undefined))
  const markTrackRead = useLibraryStore((state) => state.markTrackRead)
  const enqueueTrack = useDownloadStore((state) => state.enqueueTrack)
  const removeTrackDownload = useDownloadStore((state) => state.removeTrackDownload)
  const downloaded = useDownloadStore((state) => state.downloadedTrackIds.includes(track.id))
  const job = useDownloadStore((state) => state.jobs.find((item) => item.trackId === track.id))
  // Progreso de carga en la propia fila: al reproducir algo no descargado
  // o mientras se descarga/precarga en segundo plano.
  const fetchingForPlayback = isLoading && loadStatus?.phase === 'downloading'
  const fetchPercent =
    fetchingForPlayback && loadStatus
      ? percentOf(loadStatus)
      : job?.status === 'running'
        ? Math.round((job.progress || 0) * 100)
        : undefined
  const showFetchBar = fetchingForPlayback || job?.status === 'running'

  return (
    <div
      data-track-id={track.id}
      aria-current={isCurrent ? 'true' : undefined}
      className={`grouped-row text-sm transition-colors duration-300 ${isCurrent ? 'bg-white/[0.1]' : 'hover:bg-white/[0.05]'}`}
    >
      {/* Barra de progreso del capítulo como fondo sutil */}
      {trackProgress > 0 && (isCurrent || trackProgress < 100) && (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-0 left-0 bg-white/[0.04]"
          style={{ width: `${trackProgress}%` }}
        />
      )}
      {/* Barra de carga del audio en el borde inferior de la fila */}
      <AnimatePresence>
        {showFetchBar && (
          <motion.span
            aria-hidden="true"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="pointer-events-none absolute inset-x-0 bottom-0 h-[2px] overflow-hidden bg-white/[0.06]"
          >
            <span
              className={`absolute inset-y-0 left-0 bg-accent-cyan transition-[width] duration-300 ease-out ${fetchPercent === undefined ? 'w-1/4 animate-pulse' : ''}`}
              style={fetchPercent === undefined ? undefined : { width: `${Math.max(2, fetchPercent)}%` }}
            />
          </motion.span>
        )}
      </AnimatePresence>
      <span className="relative grid w-6 shrink-0 place-items-center text-xs tabular-nums text-white/35">
        {isLoading ? (
          <LoaderCircle className="size-3.5 animate-spin text-accent-cyan" />
        ) : isLoaded ? (
          <EqualizerBars active={isPlayingThis} className="text-accent-cyan" />
        ) : (
          index + 1
        )}
      </span>
      <button
        type="button"
        onClick={() => loadBook(bookId, track.id, true)}
        className={`relative min-w-0 flex-1 truncate text-left ${isCurrent ? 'font-semibold text-white' : isRead ? 'text-white/45' : 'text-white/85'}`}
      >
        {track.title}
      </button>
      <span className="relative ml-2 flex shrink-0 items-center gap-1.5">
        <button
          type="button"
          onClick={() => {
            void markTrackRead(bookId, track.id, !isRead)
          }}
          className={`rounded-full p-2 sm:p-1 transition ${isRead ? 'text-emerald-300 hover:text-emerald-200' : 'text-white/30 hover:text-white'}`}
          aria-label={isRead ? 'Marcar capitulo como no leido' : 'Marcar capitulo como leido'}
          title={isRead ? 'Marcado como leido' : 'Marcar como leido'}
        >
          {isRead ? <CheckCircle2 className="size-4" /> : <Circle className="size-4" />}
        </button>
        <span className="hidden w-8 text-right text-[10px] tabular-nums text-white/40 sm:inline">{Math.round(trackProgress)}%</span>
        <span className="w-12 text-right text-xs tabular-nums text-white/50">{formatSeconds(trackDuration)}</span>
        {(() => {
          if (fetchingForPlayback && !job) {
            return (
              <button
                type="button"
                onClick={cancelLoad}
                className="inline-flex items-center gap-1 rounded-full p-2 text-accent-cyan sm:p-1"
                aria-label="Cancelar carga del capitulo"
              >
                <LoaderCircle className="size-3.5 animate-spin" />
                {fetchPercent !== undefined && <span className="text-[10px] tabular-nums">{fetchPercent}%</span>}
              </button>
            )
          }
          if (downloaded) {
            return (
              <>
                <HardDriveDownload className="size-3.5 text-emerald-300" />
                <button
                  type="button"
                  onClick={() => {
                    void removeTrackDownload(track.id)
                  }}
                  className="rounded-full p-2 sm:p-1 text-white/40 transition hover:text-white"
                  aria-label="Eliminar descarga"
                >
                  <Trash2 className="size-3.5" />
                </button>
              </>
            )
          }
          if (job?.status === 'running') {
            return (
              <span className="inline-flex items-center gap-1 text-accent-cyan">
                <LoaderCircle className="size-3.5 animate-spin" />
                <span className="text-[10px] tabular-nums">{Math.round((job.progress || 0) * 100)}%</span>
              </span>
            )
          }
          if (job?.status === 'queued') {
            return (
              <span className="inline-flex items-center gap-1 text-accent-cyan">
                <LoaderCircle className="size-3.5 animate-spin" />
              </span>
            )
          }
          if (job?.status === 'error') {
            return (
              <button
                type="button"
                onClick={() => {
                  void enqueueTrack(bookId, track.id)
                }}
                className="inline-flex items-center gap-1 rounded-full p-2 sm:p-1 text-rose-300 hover:text-rose-200"
                aria-label="Reintentar descarga"
              >
                <AlertCircle className="size-3.5" />
                <RefreshCw className="size-3.5" />
              </button>
            )
          }
          return (
            <button
              type="button"
              onClick={() => {
                void enqueueTrack(bookId, track.id)
              }}
              className="rounded-full p-2 sm:p-1 text-white/40 transition hover:text-white"
              aria-label="Descargar capitulo"
            >
              <Download className="size-3.5" />
            </button>
          )
        })()}
      </span>
    </div>
  )
})
ChapterRow.displayName = 'ChapterRow'
