import { describe, expect, it } from 'vitest'
import { htmlToPlainText, parseAudibleProducts } from './book-enrichment'

const product = {
  asin: 'B09X25589T',
  title: 'Hijos de Dune',
  authors: [{ name: 'Frank Herbert' }, { name: 'Domingo Santos' }],
  narrators: [{ name: 'Daniel García' }],
  publisher_name: 'Penguin Random House Audio',
  release_date: '2022-04-28',
  language: 'spanish',
  merchandising_summary: '<p>Leto Atreides &amp; Ghanima.</p> <p>Segunda parte.</p>',
  product_images: { '500': 'https://m.media-amazon.com/images/I/513ADJczTJL._SL500_.jpg' },
  category_ladders: [
    { ladder: [{ name: 'Literatura y ficcion' }, { name: 'Clasicos' }] },
    { ladder: [{ name: 'Literatura y ficcion' }, { name: 'Ciencia ficcion' }] },
  ],
}

describe('parseAudibleProducts', () => {
  it('normaliza un producto: autor sin traductor, narrador, portada grande y generos unicos', () => {
    const [item] = parseAudibleProducts({ products: [product] })
    expect(item).toEqual({
      source: 'audible',
      title: 'Hijos de Dune',
      author: 'Frank Herbert',
      narrator: 'Daniel García',
      language: 'spanish',
      description: 'Leto Atreides & Ghanima.\n\nSegunda parte.',
      coverUrl: 'https://m.media-amazon.com/images/I/513ADJczTJL._SL1000_.jpg',
      publishedYear: 2022,
      genres: ['Literatura y ficcion', 'Clasicos', 'Ciencia ficcion'],
      publisher: 'Penguin Random House Audio',
    })
  })

  it('prefiere la sinopsis completa (publisher_summary) a la recortada con "..."', () => {
    const [item] = parseAudibleProducts({
      products: [{ ...product, merchandising_summary: '<p>Corto...</p>', publisher_summary: '<p>Sinopsis larga.</p><p>Segundo parrafo.</p>' }],
    })
    expect(item.description).toBe('Sinopsis larga.\n\nSegundo parrafo.')
  })

  it('une varios narradores y descarta productos sin titulo o autor', () => {
    const items = parseAudibleProducts({
      products: [{ ...product, narrators: [{ name: 'Simon Vance' }, { name: 'Scott Brick' }] }, { asin: 'x' }, { ...product, authors: [] }],
    })
    expect(items).toHaveLength(1)
    expect(items[0].narrator).toBe('Simon Vance, Scott Brick')
  })

  it('devuelve vacio ante una respuesta que no tiene la forma esperada', () => {
    expect(parseAudibleProducts(null)).toEqual([])
    expect(parseAudibleProducts({ nope: true })).toEqual([])
  })

  it('tolera campos con el tipo equivocado sin invalidar el producto', () => {
    const [item] = parseAudibleProducts({ products: [{ ...product, release_date: 5, narrators: 'x', product_images: 3 }] })
    expect(item.title).toBe('Hijos de Dune')
    expect(item.publishedYear).toBeUndefined()
    expect(item.narrator).toBeUndefined()
    expect(item.coverUrl).toBeUndefined()
  })
})

describe('htmlToPlainText', () => {
  it('convierte parrafos y entidades a texto plano', () => {
    expect(htmlToPlainText('<p> </p> <p>Uno &quot;dos&quot;</p><br/><b>tres</b>')).toBe('Uno "dos"\ntres')
  })
})
