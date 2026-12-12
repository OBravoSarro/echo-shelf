import { AnimatePresence, motion, useReducedMotion, useScroll, useTransform } from 'framer-motion'
import { ChevronLeft, CloudUpload, Download, Gauge, Layers, LoaderCircle, Pause, Pencil, Play, SkipBack, SkipForward } from 'lucide-react'
import { type ReactNode, useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom'
import { TiltCard } from '../../components/motion/tilt-card'
import { EqualizerBars } from '../../components/ui/equalizer-bars'
import { ProgressRing } from '../../components/ui/progress-ring'
import { SegmentedControl } from '../../components/ui/segmented-control'
import { Sheet } from '../../components/ui/sheet'
import { Scrubber } from '../../components/ui/scrubber'
import { useAuthStore } from '../auth/auth-store'
import { useFinePointer } from '../../components/motion/use-fine-pointer'
import { formatHoursRatio } from '../../lib/format'
import { CollectionPicker } from '../collections/collection-picker'
import { useCollectionStore } from '../collections/collection-store'
import { isDrivePermissionError } from '../library/drive-metadata'
import { useLibraryStore } from '../library/library-store'
import { useResolvedCover } from '../library/use-resolved-cover'
import { useDownloadStore } from '../downloads/download-store'
import { type EnrichedMetadataCandidate, searchBookMetadata } from '../metadata/book-enrichment'
import { type SuggestionFieldKey, buildSuggestionRows } from '../metadata/suggestion-merge'
import { ChapterList } from './chapter-list'
import { usePlayerStore } from './player-store'
import { PlaybackStatus } from './playback-status'
import { useBookPlayback } from './use-book-playback'

const SPEEDS = [0.9, 1, 1.15, 1.3, 1.5, 1.75, 2]
const EASE_OUT = [0.16, 1, 0.3, 1] as const

export const PlayerPage = () => {
  const reduceMotion = useReducedMotion()
  const finePointer = useFinePointer()
  const navigate = useNavigate()
  const location = useLocation()
  const params = useParams()
  const bookId = params.bookId
  // Si venimos de una coleccion, el boton de volver regresa a ella
  const backTarget = (location.state as { from?: string; fromLabel?: string } | null) ?? undefined
  const backTo = backTarget?.from?.startsWith('/') ? backTarget.from : '/'
  const backLabel = backTarget?.from?.startsWith('/') && backTarget.fromLabel ? backTarget.fromLabel : 'Biblioteca'
  const collections = useCollectionStore((state) => state.collections)
  const setBookMembership = useCollectionStore((state) => state.setBookMembership)
  const bookCollections = useMemo(
    () => (bookId ? collections.filter((item) => item.bookIds.includes(bookId)) : []),
    [bookId, collections],
  )
  const library = useLibraryStore()
  const updateBookMetadata = useLibraryStore((state) => state.updateBookMetadata)
  const exportBookMetadata = useLibraryStore((state) => state.exportBookMetadata)
  const reconnectDrive = useAuthStore((state) => state.reconnect)
  const readTrackIdsByBook = useLibraryStore((state) => state.readTrackIdsByBook)
  const enqueueBook = useDownloadStore((state) => state.enqueueBook)
  const activeBookId = usePlayerStore((state) => state.activeBookId)
  const loadBook = usePlayerStore((state) => state.loadBook)
  const {
    track,
    index: trackIndex,
    position,
    duration,
    percent: readPercent,
    listenedSeconds,
    isActive,
    playing: isPlayingThis,
    pending,
    speed,
    controls,
  } = useBookPlayback(bookId ?? '')
  const book = library.books.find((item) => item.id === bookId)
  const tracks = bookId ? library.tracksByBook[bookId] ?? [] : []
  const hasTracks = tracks.length > 0
  const readTrackIds = readTrackIdsByBook[bookId ?? ''] ?? []
  const cover = useResolvedCover({
    bookId: book?.id,
    source: book?.source ?? 'drive',
    coverFileId: book?.coverFileId,
    coverUrl: book?.coverUrl,
  })
  const [editing, setEditing] = useState(false)
  const [draftTitle, setDraftTitle] = useState('')
  const [draftAuthor, setDraftAuthor] = useState('')
  const [draftNarrator, setDraftNarrator] = useState('')
  const [draftDescription, setDraftDescription] = useState('')
  const [draftPublisher, setDraftPublisher] = useState('')
  const [draftPublishedYear, setDraftPublishedYear] = useState('')
  const [draftGenres, setDraftGenres] = useState('')
  const [draftIsbn, setDraftIsbn] = useState('')
  const [suggestions, setSuggestions] = useState<EnrichedMetadataCandidate[]>([])
  const [suggestionsLoading, setSuggestionsLoading] = useState(false)
  const [suggestionsError, setSuggestionsError] = useState<string | undefined>()
  const [draftCollectionIds, setDraftCollectionIds] = useState<string[]>([])
  const [draftNewCollections, setDraftNewCollections] = useState<string[]>([])
  // Sugerencia que se esta revisando, que campos se van a aplicar y la portada elegida (se guarda con el resto).
  const [reviewing, setReviewing] = useState<EnrichedMetadataCandidate | undefined>()
  const [reviewSelected, setReviewSelected] = useState<SuggestionFieldKey[]>([])
  const [draftCoverUrl, setDraftCoverUrl] = useState<string | undefined>()
  const [exporting, setExporting] = useState(false)
  const [exportStatus, setExportStatus] = useState<{ kind: 'ok' | 'error'; text: string; reconnect?: boolean } | undefined>()

  // Las colecciones se inicializan al abrir la hoja (no cuando cambia `book`, que se
  // actualiza al aplicar una sugerencia y perderia la seleccion en curso).
  const openEditor = () => {
    setDraftCollectionIds(bookCollections.map((item) => item.id))
    setDraftNewCollections([])
    setExportStatus(undefined)
    setReviewing(undefined)
    setDraftCoverUrl(undefined)
    setEditing(true)
  }

  useEffect(() => {
    if (!book) return
    setDraftTitle(book.title)
    setDraftAuthor(book.author)
    setDraftNarrator(book.narrator)
    setDraftDescription(book.description ?? '')
    setDraftPublisher(book.publisher ?? '')
    setDraftPublishedYear(book.publishedYear ? String(book.publishedYear) : '')
    setDraftGenres((book.genres ?? []).join(', '))
    setDraftIsbn(book.isbn ?? '')
    setSuggestions([])
    setSuggestionsError(undefined)
    setReviewing(undefined)
    setDraftCoverUrl(undefined)
  }, [book])

  useEffect(() => {
    if (!bookId || !hasTracks || activeBookId === bookId) return
    // Consultar la ficha de otro libro no debe cortar el que esta sonando: se
    // ve su punto guardado y solo se carga al usar los controles.
    const { playing, pending } = usePlayerStore.getState()
    if (playing || (pending && activeBookId)) return
    void loadBook(bookId)
  }, [activeBookId, bookId, hasTracks, loadBook])

  const { scrollY } = useScroll()
  // Parallax: la portada se adelanta al scroll y se aleja (zoom-out) dando profundidad
  const coverY = useTransform(scrollY, [0, 400], [0, -40])
  const coverScale = useTransform(scrollY, [0, 400], [1, 0.88])
  // Fondo ambient: se acerca y oscurece conforme bajas
  const ambientScale = useTransform(scrollY, [0, 800], [1.5, 1.9])
  const ambientDim = useTransform(scrollY, [0, 600], [0.35, 0.7])

  if (!book || !bookId) {
    return (
      <section className="glass mt-10 rounded-[2rem] p-10 text-center text-white/60">
        Libro no encontrado.
      </section>
    )
  }

  const saveMetadata = async (exportToDrive = false) => {
    const yearNumber = Number(draftPublishedYear)
    const genres = draftGenres
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean)
    await updateBookMetadata(book.id, {
      title: draftTitle,
      author: draftAuthor,
      narrator: draftNarrator,
      description: draftDescription,
      publisher: draftPublisher || undefined,
      publishedYear: Number.isFinite(yearNumber) && yearNumber > 0 ? yearNumber : undefined,
      genres: genres.length > 0 ? genres : undefined,
      isbn: draftIsbn || undefined,
      // Solo si se eligio una portada nueva: si no, no se toca la que hay.
      ...(draftCoverUrl ? { coverUrl: draftCoverUrl, coverFileId: undefined } : {}),
    })
    await setBookMembership(book.id, draftCollectionIds, draftNewCollections)
    if (!exportToDrive) {
      setEditing(false)
      return
    }
    // Lo editado ya esta guardado en el dispositivo; si Drive falla, no se pierde nada.
    setExporting(true)
    setExportStatus(undefined)
    try {
      await exportBookMetadata(book.id)
      setExportStatus({ kind: 'ok', text: 'Guardado y exportado a metadata.json en la carpeta de Drive del libro.' })
    } catch (error) {
      if (isDrivePermissionError(error)) {
        setExportStatus({
          kind: 'error',
          reconnect: true,
          text: 'Cambios guardados, pero Drive no permitio escribir. Reconecta Drive para conceder permiso de escritura y comprueba que puedes editar la carpeta.',
        })
      } else {
        const offline = typeof navigator !== 'undefined' && !navigator.onLine
        setExportStatus({
          kind: 'error',
          text: offline
            ? 'Cambios guardados, pero sin conexion no se pudo exportar a Drive.'
            : `Cambios guardados, pero no se pudo exportar: ${error instanceof Error ? error.message : 'error desconocido'}`,
        })
      }
    } finally {
      setExporting(false)
    }
  }

  // Lo que el formulario muestra ahora: la sugerencia se compara contra esto, no contra lo guardado.
  const currentValues = {
    title: draftTitle,
    author: draftAuthor,
    narrator: draftNarrator,
    description: draftDescription,
    publisher: draftPublisher,
    publishedYear: draftPublishedYear,
    genres: draftGenres,
    isbn: draftIsbn,
    hasCover: Boolean(cover) || Boolean(draftCoverUrl),
    coverUrl: draftCoverUrl ?? book.coverUrl,
  }
  const reviewRows = reviewing ? buildSuggestionRows(currentValues, reviewing) : []

  const startReview = (candidate: EnrichedMetadataCandidate) => {
    setReviewing(candidate)
    setReviewSelected(
      buildSuggestionRows(currentValues, candidate)
        .filter((row) => row.defaultSelected)
        .map((row) => row.key),
    )
  }

  const toggleReviewField = (key: SuggestionFieldKey) =>
    setReviewSelected((selected) => (selected.includes(key) ? selected.filter((item) => item !== key) : [...selected, key]))

  // Vuelca al formulario solo lo marcado. Nada se guarda hasta pulsar "Guardar cambios".
  const applyReview = () => {
    for (const row of reviewRows) {
      if (!reviewSelected.includes(row.key)) continue
      switch (row.key) {
        case 'title':
          setDraftTitle(row.suggested)
          break
        case 'author':
          setDraftAuthor(row.suggested)
          break
        case 'narrator':
          setDraftNarrator(row.suggested)
          break
        case 'description':
          setDraftDescription(row.suggested)
          break
        case 'publisher':
          setDraftPublisher(row.suggested)
          break
        case 'publishedYear':
          setDraftPublishedYear(row.suggested)
          break
        case 'genres':
          setDraftGenres(row.suggested)
          break
        case 'isbn':
          setDraftIsbn(row.suggested)
          break
        case 'cover':
          setDraftCoverUrl(row.suggested)
          break
      }
    }
    setReviewing(undefined)
  }

  return (
    <>
      {/* Fondo ambient a pantalla completa con la portada (estilo Apple Music).
          Portal a body: el wrapper de transición de página no debe actuar de containing block. */}
      {createPortal(
        <div aria-hidden="true" className="pointer-events-none fixed inset-0 z-0 overflow-hidden bg-black">
          <AnimatePresence>
            <motion.div
              key={cover ?? book.coverGradient ?? 'fallback'}
              className="absolute inset-0"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 1.2 }}
            >
              <motion.div className="absolute inset-0" style={reduceMotion ? { scale: 1.5 } : { scale: ambientScale }}>
                {/* El giro continuo con blur a pantalla completa gasta GPU/bateria: en movil, nunca; en escritorio, solo sonando. */}
                <div className={`absolute inset-0 ${!reduceMotion && finePointer && isPlayingThis ? 'animate-[spin_90s_linear_infinite]' : ''}`}>
                  {cover ? (
                    <img src={cover} alt="" className={`h-full w-full object-cover opacity-80 saturate-[1.8] ${finePointer ? 'blur-[90px]' : 'blur-[60px]'}`} />
                  ) : (
                    <div
                      className="h-full w-full opacity-80 blur-[80px]"
                      style={{ background: book.coverGradient ?? 'linear-gradient(130deg,#1d2a62,#7f49e8,#f03daf)' }}
                    />
                  )}
                </div>
              </motion.div>
            </motion.div>
          </AnimatePresence>
          <motion.div className="absolute inset-0 bg-black" style={{ opacity: reduceMotion ? 0.5 : ambientDim }} />
          <div className="absolute inset-0 bg-gradient-to-b from-transparent via-black/20 to-black/80" />
        </div>,
        document.body,
      )}

      <section className="relative mx-auto max-w-6xl pb-8 pt-2 sm:pt-6">
        {/* Barra superior */}
        <motion.div
          initial={reduceMotion ? false : { opacity: 0, y: -12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.6, ease: EASE_OUT }}
          className="relative z-20 mb-6 flex items-center justify-between gap-2"
        >
          <button type="button" onClick={() => navigate(backTo)} className="btn-pill glass min-w-0 pl-2.5 text-[13px] text-white/90">
            <ChevronLeft className="size-4 shrink-0" /> <span className="max-w-[160px] truncate">{backLabel}</span>
          </button>
          <button type="button" onClick={openEditor} className="btn-pill glass shrink-0 text-[13px] text-white/90">
            <Pencil className="size-3.5" /> Editar metadatos
          </button>
        </motion.div>

        <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] lg:gap-16">
          {/* Columna principal: portada + info + transporte */}
          <div className="lg:sticky lg:top-8 lg:self-start">
            {/* Portada: parallax de scroll (capa externa) + escala por play/pause (capa media) + tilt 3D */}
            <motion.div
              className="relative mx-auto mb-6 w-full max-w-[380px] sm:mb-10"
              style={reduceMotion ? undefined : { y: coverY, scale: coverScale, transformOrigin: 'center top' }}
            >
              <motion.div
                initial={reduceMotion ? false : { opacity: 0, scale: 0.8, rotateX: 25, y: 40 }}
                animate={{ opacity: 1, scale: isPlayingThis || reduceMotion ? 1 : 0.84, rotateX: 0, y: 0 }}
                transition={{ type: 'spring', stiffness: 200, damping: 22, mass: 0.9 }}
                style={{ transformPerspective: 1200 }}
              >
                <TiltCard maxTilt={14} hoverScale={1.02} glareRadiusClassName="rounded-[2rem]">
                  <div
                    className={`relative aspect-square overflow-hidden rounded-[2rem] transition-shadow duration-700 ease-apple-out ${isPlayingThis ? 'shadow-[0_50px_100px_-20px_rgba(0,0,0,0.9)]' : 'shadow-[0_24px_48px_-16px_rgba(0,0,0,0.75)]'}`}
                    style={{ background: book.coverGradient ?? 'linear-gradient(130deg,#1d2a62,#7f49e8)' }}
                  >
                    {cover ? <img src={cover} alt={`Portada de ${book.title}`} className="absolute inset-0 h-full w-full object-cover" /> : null}
                    <div className="pointer-events-none absolute inset-0 bg-gradient-to-b from-white/10 via-transparent to-black/25" />
                    <div className="pointer-events-none absolute inset-0 rounded-[inherit] shadow-[inset_0_0_0_1px_rgba(255,255,255,0.1)]" />
                  </div>
                </TiltCard>
              </motion.div>
            </motion.div>

            <motion.div
              initial={reduceMotion ? false : { opacity: 0, y: 20, filter: 'blur(10px)' }}
              animate={{ opacity: 1, y: 0, filter: 'blur(0px)' }}
              transition={{ duration: 0.9, ease: EASE_OUT, delay: 0.1 }}
              className="space-y-1.5 text-center lg:text-left"
            >
              <p className="text-eyebrow inline-flex items-center gap-2 text-white/60">
                <EqualizerBars active={isPlayingThis} className="text-white" />
                <span className="truncate">{track ? track.title : 'Sin capitulos'}</span>
              </p>
              <h1 className="text-display text-[2rem] leading-[1.05] sm:text-[2.6rem]">{book.title}</h1>
              <p className="text-[15px] text-white/65">{book.author} · {book.narrator}</p>
              {(book.publisher || book.publishedYear || book.isbn) && (
                <p className="text-xs text-white/40">
                  {[book.publisher, book.publishedYear ? String(book.publishedYear) : undefined, book.isbn ? `ISBN ${book.isbn}` : undefined]
                    .filter(Boolean)
                    .join(' · ')}
                </p>
              )}
              {bookCollections.length > 0 && (
                <div className="flex flex-wrap justify-center gap-1.5 pt-2 lg:justify-start">
                  {bookCollections.map((item) => (
                    <Link
                      key={item.id}
                      to={`/collections/${item.id}`}
                      className="inline-flex max-w-[220px] items-center gap-1.5 rounded-full border border-white/[0.1] bg-white/[0.07] px-3 py-1 text-xs text-white/75 backdrop-blur-md transition hover:bg-white/[0.14] hover:text-white"
                    >
                      <Layers className="size-3 shrink-0" />
                      <span className="truncate">{item.name}</span>
                    </Link>
                  ))}
                </div>
              )}
              <div className="flex justify-center pt-3 lg:justify-start">
                <div className="glass inline-flex items-center gap-2.5 rounded-full py-1 pl-1 pr-3.5">
                  <ProgressRing percent={readPercent} size={36} strokeWidth={3} label={`Porcentaje leido de ${book.title}`} />
                  <span className="text-xs tabular-nums text-white/75">{formatHoursRatio(listenedSeconds, book.totalDurationSeconds)}</span>
                </div>
              </div>
            </motion.div>

            {/* Scrubber */}
            <div className="mt-6">
              <Scrubber value={position} max={duration} onSeek={(seconds) => void controls.seek(seconds)} label="Progreso del capitulo" />
            </div>

            {/* Transporte */}
            <div className="mt-6 flex items-center justify-center gap-3 sm:gap-5">
              <TransportButton onClick={() => void controls.skip(-15)} label="Retroceder 15 segundos">
                <span className="text-[12px] font-semibold tabular-nums">-15</span>
              </TransportButton>
              <TransportButton onClick={() => void controls.prev()} label="Capitulo anterior" bare>
                <SkipBack className="size-7" fill="currentColor" />
              </TransportButton>
              <motion.button
                type="button"
                onClick={() => void controls.toggle()}
                aria-label={isPlayingThis ? 'Pausar' : 'Reproducir'}
                whileTap={reduceMotion ? undefined : { scale: 0.86 }}
                whileHover={reduceMotion ? undefined : { scale: 1.06 }}
                transition={{ type: 'spring', stiffness: 400, damping: 18 }}
                className="relative inline-flex size-[76px] items-center justify-center rounded-full bg-white text-black shadow-[0_16px_40px_-10px_rgba(255,255,255,0.5)]"
              >
                <AnimatePresence mode="popLayout" initial={false}>
                  <motion.span
                    key={pending ? 'pending' : isPlayingThis ? 'pause' : 'play'}
                    initial={reduceMotion ? false : { scale: 0.3, opacity: 0, rotate: -60 }}
                    animate={{ scale: 1, opacity: 1, rotate: 0 }}
                    exit={reduceMotion ? undefined : { scale: 0.3, opacity: 0, rotate: 60 }}
                    transition={{ type: 'spring', stiffness: 500, damping: 26 }}
                    className="inline-flex"
                  >
                    {pending ? (
                      <LoaderCircle className="size-8 animate-spin" />
                    ) : isPlayingThis ? (
                      <Pause className="size-8" fill="currentColor" />
                    ) : (
                      <Play className="size-8 translate-x-[2px]" fill="currentColor" />
                    )}
                  </motion.span>
                </AnimatePresence>
              </motion.button>
              <TransportButton onClick={() => void controls.next()} label="Capitulo siguiente" bare>
                <SkipForward className="size-7" fill="currentColor" />
              </TransportButton>
              <TransportButton onClick={() => void controls.skip(15)} label="Avanzar 15 segundos">
                <span className="text-[12px] font-semibold tabular-nums">+15</span>
              </TransportButton>
            </div>

            {/* Velocidad */}
            <div className="mt-6 flex flex-col items-center gap-3 sm:mt-8 lg:items-start">
              <p className="text-eyebrow inline-flex items-center gap-1.5">
                <Gauge className="size-3.5" /> Velocidad
              </p>
              <SegmentedControl
                layoutId="player-speed"
                value={String(speed)}
                onChange={(value) => void controls.setSpeed(Number(value))}
                options={SPEEDS.map((value) => ({ value: String(value), label: `${value}x` }))}
                className="justify-center"
              />
            </div>

            {isActive && <PlaybackStatus />}
          </div>

          {/* Capítulos */}
          <div className="min-w-0">
            <motion.div
              initial={reduceMotion ? false : { opacity: 0, y: 16 }}
              whileInView={{ opacity: 1, y: 0 }}
              viewport={{ once: true, amount: 'some' }}
              transition={{ duration: 0.6, ease: EASE_OUT }}
              className="mb-4 flex items-end justify-between gap-2"
            >
              <div>
                <p className="text-eyebrow mb-1">{track ? `Vas por el ${trackIndex + 1} de ${tracks.length}` : `${tracks.length} pistas`}</p>
                <h2 className="text-display text-2xl">Capitulos</h2>
              </div>
              {book.source === 'drive' && (
                <button
                  type="button"
                  onClick={() => {
                    void enqueueBook(book.id)
                  }}
                  className="btn-secondary text-xs"
                >
                  <Download className="size-3.5" /> Descargar todo
                </button>
              )}
            </motion.div>
            <ChapterList
              bookId={bookId}
              tracks={tracks}
              totalDurationSeconds={book.totalDurationSeconds}
              readTrackIds={readTrackIds}
              targetTrackId={track?.id}
              isActive={isActive}
              playing={isPlayingThis}
              position={position}
              duration={duration}
            />

            {book.description?.trim() && (
              <div className="mt-8">
                <p className="text-eyebrow mb-2">Sinopsis</p>
                <p className="text-[15px] leading-relaxed text-white/60">{book.description}</p>
              </div>
            )}
          </div>
        </div>
      </section>

      <Sheet
        open={editing}
        onClose={() => setEditing(false)}
        title="Editar metadatos"
        footer={
          <div className="space-y-2">
            {exportStatus && (
              <p role="status" className={`text-xs ${exportStatus.kind === 'ok' ? 'text-emerald-300' : 'text-rose-300'}`}>
                {exportStatus.text}
                {exportStatus.reconnect && (
                  <>
                    {' '}
                    <button type="button" onClick={() => void reconnectDrive()} className="underline underline-offset-2">
                      Reconectar Drive
                    </button>
                  </>
                )}
              </p>
            )}
            <div className="flex flex-wrap justify-end gap-2">
              <button type="button" onClick={() => setEditing(false)} className="btn-secondary">
                Cancelar
              </button>
              {book.folderId && (
                <button type="button" disabled={exporting} onClick={() => void saveMetadata(true)} className="btn-secondary">
                  {exporting ? <LoaderCircle className="size-3.5 animate-spin" /> : <CloudUpload className="size-3.5" />}
                  Guardar y exportar a Drive
                </button>
              )}
              <button type="button" disabled={exporting} onClick={() => void saveMetadata()} className="btn-primary">
                Guardar cambios
              </button>
            </div>
          </div>
        }
      >
        <div className="space-y-3">
          {book.metadataFileId && (
            <p className="text-xs text-white/45">
              Valores por defecto leidos del metadata.json de la carpeta de Drive. Lo que edites aqui tiene prioridad.
            </p>
          )}
          <input value={draftTitle} onChange={(event) => setDraftTitle(event.target.value)} className="field" placeholder="Titulo" />
          <input value={draftAuthor} onChange={(event) => setDraftAuthor(event.target.value)} className="field" placeholder="Autor" />
          <input value={draftNarrator} onChange={(event) => setDraftNarrator(event.target.value)} className="field" placeholder="Narrador" />
          <textarea
            value={draftDescription}
            onChange={(event) => setDraftDescription(event.target.value)}
            className="field h-28 resize-none"
            placeholder="Descripcion"
          />
          <input value={draftPublisher} onChange={(event) => setDraftPublisher(event.target.value)} className="field" placeholder="Editorial" />
          <div className="grid gap-3 sm:grid-cols-2">
            <input value={draftIsbn} onChange={(event) => setDraftIsbn(event.target.value)} className="field" placeholder="ISBN" />
            <input
              value={draftPublishedYear}
              onChange={(event) => setDraftPublishedYear(event.target.value)}
              className="field"
              placeholder="Ano de publicacion"
            />
          </div>
          <input value={draftGenres} onChange={(event) => setDraftGenres(event.target.value)} className="field" placeholder="Generos (coma separados)" />

          <CollectionPicker
            collections={collections}
            selectedIds={draftCollectionIds}
            newNames={draftNewCollections}
            onChangeSelected={setDraftCollectionIds}
            onChangeNewNames={setDraftNewCollections}
          />

          <div className="grouped mt-2 p-4">
            <div className="mb-3 flex items-center justify-between">
              <h3 className="text-sm font-semibold">Sugerencias online</h3>
              <button
                type="button"
                onClick={async () => {
                  setSuggestionsLoading(true)
                  setSuggestionsError(undefined)
                  try {
                    const results = await searchBookMetadata(draftTitle || book.title, draftAuthor || book.author, draftIsbn)
                    setSuggestions(results)
                  } catch (error) {
                    setSuggestionsError(error instanceof Error ? error.message : 'No se pudieron cargar sugerencias')
                  } finally {
                    setSuggestionsLoading(false)
                  }
                }}
                className="btn-secondary px-3 py-1.5 text-xs"
              >
                {suggestionsLoading && <LoaderCircle className="size-3.5 animate-spin" />}
                Buscar metadata
              </button>
            </div>
            {suggestionsLoading && <p className="text-xs text-white/55">Buscando en Open Library y Google Books...</p>}
            {suggestionsError && <p className="text-xs text-rose-300">{suggestionsError}</p>}
            {!suggestionsLoading && suggestions.length === 0 && <p className="text-xs text-white/40">Sin sugerencias cargadas todavia.</p>}
            {!suggestionsLoading && suggestions.length > 0 && !reviewing && (
              <p className="mb-2 text-xs text-white/40">Elige una sugerencia para revisar que campos aplicar. No se cambia nada sin tu permiso.</p>
            )}
            <div className="max-h-48 space-y-2 overflow-y-auto">
              {suggestions.map((candidate, index) => (
                <motion.button
                  key={`${candidate.source}-${candidate.title}-${index}`}
                  type="button"
                  initial={reduceMotion ? false : { opacity: 0, y: 8 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ delay: index * 0.04, duration: 0.4, ease: EASE_OUT }}
                  onClick={() => startReview(candidate)}
                  className="w-full rounded-xl border border-white/[0.06] bg-white/[0.04] px-3 py-2.5 text-left transition hover:bg-white/[0.08]"
                >
                  <p className="truncate text-sm font-medium">{candidate.title}</p>
                  <p className="truncate text-xs text-white/45">
                    {[candidate.author, candidate.narrator ? `narra ${candidate.narrator}` : undefined, candidate.source].filter(Boolean).join(' · ')}
                  </p>
                </motion.button>
              ))}
            </div>
            {reviewing && (
              <div className="mt-3 rounded-xl border border-white/[0.1] bg-white/[0.04] p-3" role="group" aria-label="Revisar sugerencia">
                <p className="mb-2 text-xs font-semibold text-white/80">
                  Revisar sugerencia de {reviewing.source}: <span className="font-normal text-white/60">{reviewing.title}</span>
                </p>
                {reviewRows.length === 0 ? (
                  <p className="text-xs text-white/45">Esta sugerencia no aporta nada distinto de lo que ya tienes.</p>
                ) : (
                  <ul className="space-y-2">
                    {reviewRows.map((row) => (
                      <li key={row.key}>
                        <label className="flex cursor-pointer items-start gap-2.5">
                          <input
                            type="checkbox"
                            className="mt-0.5 size-4 shrink-0 accent-white"
                            checked={reviewSelected.includes(row.key)}
                            onChange={() => toggleReviewField(row.key)}
                          />
                          <span className="min-w-0 flex-1 text-xs">
                            <span className="block text-white/55">
                              {row.label}
                              {row.current ? '' : ' (vacio)'}
                            </span>
                            {row.current && row.key !== 'cover' && <span className="block truncate text-white/35 line-through">{row.current}</span>}
                            {row.key === 'cover' ? (
                              <img src={row.suggested} alt="Portada sugerida" className="mt-1 size-16 rounded-lg object-cover" loading="lazy" />
                            ) : (
                              <span className="line-clamp-3 block break-words text-white/85">{row.suggested}</span>
                            )}
                            {row.key === 'cover' && row.current && <span className="block text-white/35">Reemplazaria la portada actual</span>}
                          </span>
                        </label>
                      </li>
                    ))}
                  </ul>
                )}
                <div className="mt-3 flex items-center justify-between gap-2">
                  <p className="text-[11px] text-white/35">Se aplica al formulario; se guarda con "Guardar cambios".</p>
                  <div className="flex shrink-0 gap-2">
                    <button type="button" onClick={() => setReviewing(undefined)} className="btn-secondary px-3 py-1.5 text-xs">
                      Descartar
                    </button>
                    {reviewRows.length > 0 && (
                      <button type="button" onClick={applyReview} disabled={reviewSelected.length === 0} className="btn-primary px-3 py-1.5 text-xs">
                        Aplicar marcados
                      </button>
                    )}
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      </Sheet>
    </>
  )
}

const TransportButton = ({
  onClick,
  label,
  children,
  bare = false,
}: {
  onClick: () => void
  label: string
  children: ReactNode
  bare?: boolean
}) => {
  const reduceMotion = useReducedMotion()
  return (
    <motion.button
      type="button"
      onClick={onClick}
      aria-label={label}
      whileTap={reduceMotion ? undefined : { scale: 0.82 }}
      whileHover={reduceMotion ? undefined : { scale: 1.08 }}
      transition={{ type: 'spring', stiffness: 420, damping: 20 }}
      className={
        bare
          ? 'inline-flex size-12 items-center justify-center rounded-full text-white/90 transition-colors hover:text-white'
          : 'inline-flex size-12 items-center justify-center rounded-full border border-white/10 bg-white/[0.08] text-white backdrop-blur-md transition-colors hover:bg-white/[0.16]'
      }
    >
      {children}
    </motion.button>
  )
}
