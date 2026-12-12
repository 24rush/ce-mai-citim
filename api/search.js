import {
  getGoogleBooksApiKey,
  cleanIsbn,
  isValidIsbn,
  GOOGLE_BOOKS_VOLUME_FIELDS,
  extractCoverFromVolume,
  extractIsbnFromVolume,
  extractPublishedYearFromVolume,
  extractPageCountFromVolume,
  extractDescriptionFromVolume,
  extractMainCategoryFromVolume,
} from './isbn.js'

const ALLOWED_LANGUAGES = ['en', 'fr', 'ro']
const GOOGLE_BOOKS_MAX_RESULTS = 40
const DEFAULT_RESULT_LIMIT = 10

export const searchGoogleBooksVolumes = async ({
  query,
  limit = DEFAULT_RESULT_LIMIT,
  langRestrict = '',
  allowedLanguages = ALLOWED_LANGUAGES,
  apiKey = getGoogleBooksApiKey(),
  fetchFn = fetch,
} = {}) => {
  const cleanQuery = String(query || '').trim()
  if (!cleanQuery) return []

  const isIsbnQuery = isValidIsbn(cleanQuery)
  const resultLimit = Math.min(
    Math.max(Number.parseInt(limit, 10) || DEFAULT_RESULT_LIMIT, 1),
    GOOGLE_BOOKS_MAX_RESULTS,
  )

  // An ISBN identifies one edition: no language restriction, small page.
  // Free-text search: ask for the maximum page so that filtering/de-duplicating
  // the results still leaves enough books.
  const requestSize = isIsbnQuery ? 10 : GOOGLE_BOOKS_MAX_RESULTS

  const params = [
    `q=${isIsbnQuery ? `isbn:${encodeURIComponent(cleanIsbn(cleanQuery))}` : encodeURIComponent(cleanQuery)}`,
    `maxResults=${requestSize}`,
    'printType=books',
    `fields=${encodeURIComponent(GOOGLE_BOOKS_VOLUME_FIELDS)}`,
  ]
  if (apiKey) params.push(`key=${encodeURIComponent(apiKey)}`)

  const apiUrl = `https://www.googleapis.com/books/v1/volumes?${params.join('&')}`

  const res = await fetchFn(apiUrl)
  if (!res.ok) {
    const error = new Error(`Google Books API responded with status ${res.status}`)
    error.status = res.status
    throw error
  }

  const data = await res.json()
  const items = Array.isArray(data?.items) ? data.items : []
  const allowed = new Set((allowedLanguages || []).map((l) => String(l).toLowerCase()))

  const seen = new Set()
  const books = []

  // Filter + de-duplicate first, keeping Google's relevance order.
  for (const item of items) {
    if (!isIsbnQuery && allowed.size > 0) {
      const lang = String(item?.volumeInfo?.language || '').trim().toLowerCase()
      if (lang && !allowed.has(lang)) continue
    }

    const vol = item?.volumeInfo || {}
    const isbn = extractIsbnFromVolume(item)
    const bookId = item?.id ? `gb_${item.id}` : isbn ? `gb_isbn_${isbn}` : null
    if (!bookId || seen.has(bookId)) continue
    seen.add(bookId)

    const coverUrl = extractCoverFromVolume(item)
    const publishedYear = extractPublishedYearFromVolume(item)
    const pageCount = extractPageCountFromVolume(item)
    const description = extractDescriptionFromVolume(item)
    const mainCategory = extractMainCategoryFromVolume(item)

    books.push({
      bookId,
      id: bookId,
      title: vol.title || 'Titlu necunoscut',
      author: Array.isArray(vol.authors)
        ? vol.authors.join(', ')
        : (vol.authors || 'Autor necunoscut'),
      publishedYear: publishedYear || null,
      pages: pageCount || null,
      language: vol.language ? String(vol.language).trim() : null,
      description: description || null,
      mainCategory: mainCategory || null,
      isbn: isbn || null,
      coverUrl: coverUrl || null,
      imageUrl: coverUrl || null,
      link:
        vol.infoLink ||
        vol.canonicalVolumeLink ||
        (isbn ? `https://www.goodreads.com/search?q=${encodeURIComponent(isbn)}` : null),
    })
  }

  return books
}

export default async function handler(req, res) {
  if (req.method === 'OPTIONS') {
    res.setHeader('Allow', 'GET, OPTIONS')
    return res.status(200).end()
  }

  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET, OPTIONS')
    return res.status(405).json({ error: 'Method Not Allowed' })
  }

  const q = String(req.query?.q || '').trim()
  if (!q) {
    return res.status(400).json({ error: 'Search query "q" is required.' })
  }

  const limit = Math.min(
    Math.max(Number.parseInt(req.query?.limit, 10) || DEFAULT_RESULT_LIMIT, 1),
    GOOGLE_BOOKS_MAX_RESULTS,
  )
  const requestedLang = String(req.query?.lang || '').trim().toLowerCase()
  const langRestrict = ALLOWED_LANGUAGES.includes(requestedLang) ? requestedLang : ''

  try {
    const books = await searchGoogleBooksVolumes({
      query: q,
      limit,
      langRestrict,
      apiKey: req.googleBooksApiKey,
      fetchFn: req.fetchFn,
    })

    res.setHeader('Cache-Control', 'public, s-maxage=3600, stale-while-revalidate=86400')
    return res.status(200).json({ success: true, books })
  } catch (err) {
    console.error('Search Google Books failed:', err?.status || '', err?.message || err)
    const upstreamStatus = Number(err?.status) || 0
    const status = upstreamStatus === 429 || upstreamStatus === 403 ? 429 : 500
    return res.status(status).json({
      success: false,
      error:
        status === 429
          ? 'Google Books quota or rate limit reached. Please try again shortly.'
          : (err?.message || 'Failed to search Google Books.'),
    })
  }
}
