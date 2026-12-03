import { describe, expect, it } from 'vitest'
import type { AudioTrack, ListeningProgress } from '../../domain/audiobook'
import { isSpuriousEnd, resolvePlaybackPoint, resolveResumeIndex } from './resume'

const tracks = ['a', 'b', 'c'].map(
  (id, index): AudioTrack => ({ id, bookId: 'book', title: id, index, format: 'mp3' }),
)

const progress = (trackId: string, completed: boolean): ListeningProgress => ({
  bookId: 'book',
  trackId,
  positionSeconds: 100,
  updatedAt: '2026-11-27T00:00:00.000Z',
  completed,
  speed: 1,
})

describe('resolveResumeIndex', () => {
  it('sigue en el capitulo guardado si no esta terminado', () => {
    expect(resolveResumeIndex(tracks, progress('b', false))).toBe(1)
  })

  it('pasa al siguiente si el guardado esta terminado', () => {
    expect(resolveResumeIndex(tracks, progress('b', true))).toBe(2)
  })

  it('en el ultimo capitulo terminado se queda en el', () => {
    expect(resolveResumeIndex(tracks, progress('c', true))).toBe(2)
  })

  it('un capitulo elegido a mano manda sobre el guardado', () => {
    expect(resolveResumeIndex(tracks, progress('b', true), 'b')).toBe(1)
  })

  it('sin progreso empieza por el primero', () => {
    expect(resolveResumeIndex(tracks)).toBe(0)
  })
})

describe('isSpuriousEnd', () => {
  it('fin justo al reanudar a mitad de capitulo: falso', () => {
    expect(isSpuriousEnd({ startAt: 1200, duration: 3600, playedSeconds: 1 })).toBe(true)
  })

  it('el navegador da una duracion mas corta que la posicion guardada: falso', () => {
    expect(isSpuriousEnd({ startAt: 1800, duration: 1500, playedSeconds: 0.5 })).toBe(true)
  })

  it('el navegador dice que quedaba menos de lo que cuenta como terminado: falso', () => {
    expect(isSpuriousEnd({ startAt: 1800, duration: 1801, playedSeconds: 1 })).toBe(true)
  })

  it('una duracion guardada erronea no impide pasar de capitulo al terminar', () => {
    expect(isSpuriousEnd({ startAt: 1200, duration: 3000, knownDuration: 3600, playedSeconds: 1800 })).toBe(false)
  })

  it('sin duracion del navegador usa la guardada', () => {
    expect(isSpuriousEnd({ startAt: 1200, duration: 0, knownDuration: 3600, playedSeconds: 2 })).toBe(true)
  })

  it('fin tras escuchar hasta el final: real', () => {
    expect(isSpuriousEnd({ startAt: 1200, duration: 3600, knownDuration: 3600, playedSeconds: 2400 })).toBe(false)
  })

  it('reanudado cerca del final: real', () => {
    expect(isSpuriousEnd({ startAt: 3580, duration: 3600, knownDuration: 3600, playedSeconds: 19 })).toBe(false)
  })

  it('sin posicion reanudada nunca es falso', () => {
    expect(isSpuriousEnd({ startAt: 0, duration: 3600, playedSeconds: 1 })).toBe(false)
  })
})

describe('resolvePlaybackPoint', () => {
  const timed = tracks.map((track) => ({ ...track, durationSeconds: 600 }))

  it('sin cargar usa la duracion del capitulo, no la del libro', () => {
    const point = resolvePlaybackPoint({ tracks: timed, saved: progress('b', false), totalDurationSeconds: 1800 })
    expect(point).toMatchObject({ index: 1, position: 100, duration: 600 })
  })

  it('con el guardado terminado muestra el siguiente desde 0', () => {
    expect(resolvePlaybackPoint({ tracks: timed, saved: progress('b', true) })).toMatchObject({ index: 2, position: 0 })
  })

  it('cargado manda el reproductor', () => {
    const live = { trackId: 'c', position: 42, duration: 590 }
    expect(resolvePlaybackPoint({ tracks: timed, saved: progress('a', false), live })).toMatchObject({ index: 2, position: 42, duration: 590 })
  })

  it('cargado sin duracion aun, usa la conocida', () => {
    const live = { trackId: 'c', position: 42, duration: 0 }
    expect(resolvePlaybackPoint({ tracks: timed, live }).duration).toBe(600)
  })
})
