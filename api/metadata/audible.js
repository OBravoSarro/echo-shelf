import { verifyFirebaseSession } from '../_lib/firebase.js'
import { json, methodNotAllowed } from '../_lib/http.js'

// El catalogo publico de Audible no envia cabeceras CORS: el navegador no puede
// llamarlo directamente, asi que esta funcion hace de proxy fino. Se devuelve el
// JSON de Audible tal cual; el cliente lo valida con zod y lo normaliza.
const MARKETPLACES = ['es', 'com']
const RESPONSE_GROUPS = ['product_desc', 'product_extended_attrs', 'product_attrs', 'contributors', 'media', 'series', 'category_ladders'].join(',')
const MAX_QUERY_LENGTH = 160
const UPSTREAM_TIMEOUT_MS = 8000

const readParam = (value) => {
  const raw = Array.isArray(value) ? value[0] : value
  return typeof raw === 'string' ? raw.trim().slice(0, MAX_QUERY_LENGTH) : ''
}

const searchMarketplace = async (marketplace, { title, author }) => {
  const url = new URL(`https://api.audible.${marketplace}/1.0/catalog/products`)
  url.searchParams.set('title', title)
  if (author) url.searchParams.set('author', author)
  url.searchParams.set('num_results', '6')
  url.searchParams.set('products_sort_by', 'Relevance')
  url.searchParams.set('response_groups', RESPONSE_GROUPS)
  const response = await fetch(url, { signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS) })
  if (!response.ok) throw new Error(`audible.${marketplace} responded ${response.status}`)
  const body = await response.json()
  return Array.isArray(body?.products) ? body.products : []
}

export default async function handler(req, res) {
  if (req.method !== 'GET') {
    return methodNotAllowed(res, 'GET')
  }

  const session = await verifyFirebaseSession(req)
  if (!session.ok) {
    return json(res, session.status, { code: session.code, message: 'Sesion Firebase invalida.' })
  }

  const title = readParam(req.query.title)
  const author = readParam(req.query.author)
  if (!title) {
    return json(res, 400, { code: 'missing_title', message: 'Falta el titulo.' })
  }

  const settled = await Promise.allSettled(MARKETPLACES.map((marketplace) => searchMarketplace(marketplace, { title, author })))
  if (settled.every((item) => item.status === 'rejected')) {
    return json(res, 502, { code: 'audible_unavailable', message: 'Audible no respondio.' })
  }

  const products = []
  const seen = new Set()
  for (const item of settled) {
    if (item.status !== 'fulfilled') continue
    for (const product of item.value) {
      if (!product?.asin || seen.has(product.asin)) continue
      seen.add(product.asin)
      products.push(product)
    }
  }

  // El catalogo cambia poco: el navegador puede reutilizar la respuesta una hora (private: va con sesion).
  res.setHeader('Cache-Control', 'private, max-age=3600')
  return json(res, 200, { products })
}
