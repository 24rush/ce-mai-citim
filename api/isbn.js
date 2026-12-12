import { createDefaultDbQuery, ensureEnvLoaded } from './_lib/db.js'
import { convertIsbn10To13, convertIsbn13To10, resolveBookIsbns } from '../src/lib/goodreads.js'

export const getGoogleBooksApiKey = () => {
  ensureEnvLoaded()
  return (
    process.env.GOOGLE_BOOKS_API_KEY ||
    process.env.GOOGLE_API_KEY ||
    ''
  ).trim()
}

export const GOOGLE_BOOKS_VOLUME_FIELDS =
  'items(id,volumeInfo(title,authors,publishedDate,pageCount,language,description,mainCategory,categories,industryIdentifiers,imageLinks,infoLink,canonicalVolumeLink))'

export const cleanIsbn = (val = '') => {
  if (!val) return ''
  return String(val).replace(/[^0-9X]/gi, '').trim()
}

export const isValidIsbn = (val = '') => {
  const cleaned = cleanIsbn(val)
  return cleaned.length === 10 || cleaned.length === 13
}

export const buildGoogleBooksQuery = (title = '', author = '') => {
  const cleanTitle = String(title || '').trim()
  const cleanAuthor = String(author || '').trim()
  if (!cleanTitle) return ''

  const parts = [`intitle:${cleanTitle}`]
  if (cleanAuthor) {
    parts.push(`inauthor:${cleanAuthor}`)
  }
  return parts.join(' ')
}

export const extractCoverFromVolume = (item) => {
  const links = item?.volumeInfo?.imageLinks
  if (!links || typeof links !== 'object') return null

  const candidate =
    links.extraLarge ||
    links.large ||
    links.medium ||
    links.small ||
    links.thumbnail ||
    links.smallThumbnail ||
    null

  if (!candidate) return null

  let url = String(candidate).trim().replace(/^http:\/\//i, 'https://')
  url = url.replace(/&edge=curl/gi, '')
  return url
}

export const extractIsbnFromVolume = (item) => {
  const identifiers = item?.volumeInfo?.industryIdentifiers
  if (!Array.isArray(identifiers)) return null

  let isbn13 = null
  let isbn10 = null

  for (const idObj of identifiers) {
    const rawId = cleanIsbn(idObj?.identifier)
    if (!rawId) continue

    if (idObj?.type === 'ISBN_13' || rawId.length === 13) {
      isbn13 = rawId
    } else if (idObj?.type === 'ISBN_10' || rawId.length === 10) {
      isbn10 = rawId
    }
  }

  return isbn13 || isbn10 || null
}

export const extractBestIsbnFromItems = (items = []) => {
  if (!Array.isArray(items) || items.length === 0) return null

  let firstIsbn10 = null
  for (const item of items) {
    const isbn = extractIsbnFromVolume(item)
    if (isbn) {
      if (isbn.length === 13) {
        return isbn
      }
      if (!firstIsbn10) {
        firstIsbn10 = isbn
      }
    }
  }
  return firstIsbn10
}

export const extractPublishedYearFromVolume = (item) => {
  const publishedDate = item?.volumeInfo?.publishedDate
  if (!publishedDate) return null
  const str = String(publishedDate).trim()
  const match = str.match(/\b([12]\d{3})\b/)
  if (match) {
    const year = Number.parseInt(match[1], 10)
    if (Number.isFinite(year) && year > 0) {
      return year
    }
  }
  return null
}

export const extractPageCountFromVolume = (item) => {
  const pageCount = item?.volumeInfo?.pageCount
  if (pageCount !== undefined && pageCount !== null && pageCount !== '') {
    const parsed = Number.parseInt(pageCount, 10)
    if (Number.isFinite(parsed) && parsed > 0) {
      return parsed
    }
  }
  return null
}

export const extractDescriptionFromVolume = (item) => {
  const desc = item?.volumeInfo?.description
  if (!desc || typeof desc !== 'string') return null
  const cleaned = desc.trim()
  if (!cleaned) return null
  return cleaned.length > 500 ? cleaned.slice(0, 500) : cleaned
}

export const extractMainCategoryFromVolume = (item) => {
  const mainCat = item?.volumeInfo?.mainCategory
  if (mainCat && typeof mainCat === 'string' && mainCat.trim()) {
    return mainCat.trim()
  }
  const categories = item?.volumeInfo?.categories
  if (Array.isArray(categories) && categories.length > 0) {
    const firstCat = categories[0]
    if (typeof firstCat === 'string' && firstCat.trim()) {
      return firstCat.trim()
    }
  }
  return null
}

export const buildSearchResult = (topItem, defaultIsbn, defaultTitle, defaultAuthor, allItems = []) => {
  if (!topItem) return null
  const resolvedIsbn = defaultIsbn || extractIsbnFromVolume(topItem) || extractBestIsbnFromItems(allItems) || null
  let coverUrl = extractCoverFromVolume(topItem)

  if (!coverUrl && Array.isArray(allItems)) {
    for (const item of allItems) {
      const candidateCover = extractCoverFromVolume(item)
      if (candidateCover) {
        coverUrl = candidateCover
        break
      }
    }
  }

  let description = extractDescriptionFromVolume(topItem)
  if (!description && Array.isArray(allItems)) {
    for (const item of allItems) {
      const candidateDesc = extractDescriptionFromVolume(item)
      if (candidateDesc) {
        description = candidateDesc
        break
      }
    }
  }

  let mainCategory = extractMainCategoryFromVolume(topItem)
  if (!mainCategory && Array.isArray(allItems)) {
    for (const item of allItems) {
      const candidateCat = extractMainCategoryFromVolume(item)
      if (candidateCat) {
        mainCategory = candidateCat
        break
      }
    }
  }

  const publishedDate = topItem?.volumeInfo?.publishedDate || null
  const publishedYear = extractPublishedYearFromVolume(topItem)
  const pageCount = extractPageCountFromVolume(topItem)

  return {
    isbn: resolvedIsbn,
    title: topItem?.volumeInfo?.title || defaultTitle,
    author: topItem?.volumeInfo?.authors?.[0] || defaultAuthor,
    coverUrl,
    imageUrl: coverUrl,
    thumbnail: coverUrl,
    publishedDate,
    publishedYear,
    pageCount,
    description,
    mainCategory,
  }
}

export const searchGoogleBooks = async ({
  title,
  author,
  isbn: queryIsbn,
  apiKey = getGoogleBooksApiKey(),
  fetchFn = fetch,
} = {}) => {
  const cleanTitle = String(title || '').trim()
  const cleanAuthor = String(author || '').trim()
  const cleanProvidedIsbn = cleanIsbn(queryIsbn)
  if (!cleanTitle && !cleanProvidedIsbn) return null

  const keyParam = apiKey ? `&key=${encodeURIComponent(apiKey)}` : ''

  let partialResult = null

  // 1. If ISBN is provided, try exact ISBN query first
  if (cleanProvidedIsbn) {
    try {
      const isbnUrl = `https://www.googleapis.com/books/v1/volumes?q=isbn:${encodeURIComponent(
        cleanProvidedIsbn,
      )}&maxResults=5&printType=books&fields=${encodeURIComponent(GOOGLE_BOOKS_VOLUME_FIELDS)}${keyParam}`
      const res = await fetchFn(isbnUrl)
      if (res.ok) {
        const data = await res.json()
        const items = data?.items || []
        const topItem = items[0]
        if (topItem) {
          const isbn = extractIsbnFromVolume(topItem) || cleanProvidedIsbn
          const result = buildSearchResult(topItem, isbn, cleanTitle, cleanAuthor, items)
          if (result?.coverUrl || !cleanTitle) {
            return result
          }
          partialResult = result
        }
      }
    } catch {
      // Continue to title/author search
    }
  }

  // 2. Primary strict search: intitle: + inauthor:
  const primaryQuery = buildGoogleBooksQuery(cleanTitle, cleanAuthor)
  if (primaryQuery) {
    try {
      const primaryUrl = `https://www.googleapis.com/books/v1/volumes?q=${encodeURIComponent(
        primaryQuery,
      )}&maxResults=5&printType=books&fields=${encodeURIComponent(GOOGLE_BOOKS_VOLUME_FIELDS)}${keyParam}`
      const res = await fetchFn(primaryUrl)
      if (res.ok) {
        const data = await res.json()
        const items = data?.items || []
        const isbn = extractBestIsbnFromItems(items)
        if (isbn || items.length > 0) {
          const topItem =
            (isbn && items.find((item) => extractIsbnFromVolume(item) === isbn)) ||
            items[0]
          const result = buildSearchResult(topItem, isbn || partialResult?.isbn, cleanTitle, cleanAuthor, items)
          if (partialResult) {
            return {
              ...partialResult,
              ...result,
              isbn: partialResult.isbn || result.isbn,
              coverUrl: result.coverUrl || partialResult.coverUrl,
              imageUrl: result.coverUrl || partialResult.coverUrl,
              thumbnail: result.coverUrl || partialResult.coverUrl,
              publishedYear: partialResult.publishedYear || result.publishedYear,
              pageCount: partialResult.pageCount || result.pageCount,
              description: result.description || partialResult.description,
              mainCategory: result.mainCategory || partialResult.mainCategory,
            }
          }
          if (result?.coverUrl || !cleanTitle) {
            return result
          }
          partialResult = result
        }
      }
    } catch {
      // Continue to fallback search
    }
  }

  // 3. Fallback general search: title + author
  const fallbackQuery = `${cleanTitle} ${cleanAuthor}`.trim()
  if (fallbackQuery && fallbackQuery !== primaryQuery) {
    try {
      const fallbackUrl = `https://www.googleapis.com/books/v1/volumes?q=${encodeURIComponent(
        fallbackQuery,
      )}&maxResults=5&printType=books&fields=${encodeURIComponent(GOOGLE_BOOKS_VOLUME_FIELDS)}${keyParam}`
      const fallbackRes = await fetchFn(fallbackUrl)
      if (fallbackRes.ok) {
        const fallbackData = await fallbackRes.json()
        const items = fallbackData?.items || []
        const fallbackIsbn = extractBestIsbnFromItems(items)
        if (fallbackIsbn || items.length > 0) {
          const topItem =
            (fallbackIsbn && items.find((item) => extractIsbnFromVolume(item) === fallbackIsbn)) ||
            items[0]
          const result = buildSearchResult(topItem, fallbackIsbn || partialResult?.isbn, cleanTitle, cleanAuthor, items)
          if (partialResult) {
            return {
              ...partialResult,
              ...result,
              isbn: partialResult.isbn || result.isbn,
              coverUrl: result.coverUrl || partialResult.coverUrl,
              imageUrl: result.coverUrl || partialResult.coverUrl,
              thumbnail: result.coverUrl || partialResult.coverUrl,
              publishedYear: partialResult.publishedYear || result.publishedYear,
              pageCount: partialResult.pageCount || result.pageCount,
              description: result.description || partialResult.description,
              mainCategory: result.mainCategory || partialResult.mainCategory,
            }
          }
          return result
        }
      }
    } catch {
      // Return null on failure
    }
  }

  return partialResult
}

export const checkOpenLibraryCover = async (isbn, fetchFn = fetch) => {
  const clean = cleanIsbn(isbn)
  if (!clean || clean.length < 8) return null

  const candidates = [clean]
  const cand13 = clean.length === 10 ? convertIsbn10To13(clean) : null
  const cand10 = clean.length === 13 ? convertIsbn13To10(clean) : null
  if (cand13 && cand13 !== clean) candidates.push(cand13)
  if (cand10 && cand10 !== clean) candidates.push(cand10)

  for (const cand of candidates) {
    const url = `https://covers.openlibrary.org/b/isbn/${cand}-L.jpg?default=false`
    try {
      let res
      try {
        res = await fetchFn(url, { method: 'HEAD' })
      } catch {
        res = null
      }
      if (!res || res.status === 405 || res.status === 501) {
        res = await fetchFn(url, { method: 'GET' })
      }
      if (res && res.ok && res.status !== 404) {
        return `https://covers.openlibrary.org/b/isbn/${cand}-L.jpg`
      }
    } catch {
      // Continue to next candidate
    }
  }

  return null
}

export const updateBookMetadataInDb = async ({
  userId: _userId,
  bookId,
  isbn,
  description,
  mainCategory,
  pageCount,
  publishedYear,
  googleBooksQueried = true,
  queryFn,
}) => {
  if (!bookId) return null
  const executeQuery = queryFn || (await createDefaultDbQuery())
  const sql = `
    UPDATE books
    SET
      isbn = COALESCE(NULLIF(isbn, ''), $1),
      description = COALESCE(NULLIF(description, ''), $2),
      main_category = COALESCE(NULLIF(main_category, ''), $3),
      number_of_pages = COALESCE(number_of_pages, $4),
      original_publication_year = COALESCE(original_publication_year, $5),
      google_books_queried = COALESCE($6, google_books_queried, TRUE),
      updated_at = NOW()
    WHERE book_id = $7
    RETURNING book_id, title, author, isbn, description, main_category, number_of_pages, original_publication_year, google_books_queried;
  `.trim()

  const rows = await executeQuery(sql, [
    isbn || null,
    description ? String(description).slice(0, 500) : null,
    mainCategory || null,
    pageCount && pageCount > 0 ? pageCount : null,
    publishedYear && publishedYear > 0 ? publishedYear : null,
    googleBooksQueried,
    bookId,
  ])
  return rows?.[0] || null
}

export const updateBookIsbnInDb = async ({ userId: _userId, bookId, isbn, queryFn }) => {
  if (!bookId) return null
  const executeQuery = queryFn || (await createDefaultDbQuery())
  const sql = `
    UPDATE books
    SET
      isbn = COALESCE(NULLIF(isbn, ''), $1),
      google_books_queried = TRUE,
      updated_at = NOW()
    WHERE book_id = $2
    RETURNING book_id, title, author, isbn, google_books_queried;
  `.trim()

  const rows = await executeQuery(sql, [isbn || null, bookId])
  return rows?.[0] || null
}

export const upsertCoverInDb = async ({ isbn, url, queryFn }) => {
  const clean = cleanIsbn(isbn)
  if (!clean || !url) return null
  const executeQuery = queryFn || (await createDefaultDbQuery())
  const sql = `
    INSERT INTO covers (isbn, url)
    VALUES ($1, $2)
    ON CONFLICT (isbn)
    DO UPDATE SET url = EXCLUDED.url
    RETURNING isbn, url;
  `.trim()

  const rows = await executeQuery(sql, [clean, url])

  const altIsbn =
    clean.length === 13 ? convertIsbn13To10(clean) : convertIsbn10To13(clean)
  if (altIsbn && altIsbn !== clean) {
    try {
      await executeQuery(sql, [altIsbn, url])
    } catch {
      // Best effort
    }
  }

  return rows?.[0] || null
}

export const backfillUserBooksWithoutIsbn = async ({
  userId,
  limit = 10,
  apiKey,
  fetchFn = fetch,
  queryFn,
} = {}) => {
  if (!userId) {
    return { success: false, error: 'User id is required.' }
  }

  const executeQuery = queryFn || (await createDefaultDbQuery())
  const selectSql = `
    SELECT b.book_id, b.title, b.author
    FROM user_shelves us
    JOIN books b ON b.book_id = us.book_id
    WHERE us.user_id = $1
      AND (b.isbn IS NULL OR b.isbn = '')
    LIMIT $2;
  `.trim()

  const booksToUpdate = await executeQuery(selectSql, [userId, limit])
  if (!booksToUpdate || booksToUpdate.length === 0) {
    return { success: true, updatedCount: 0, scannedCount: 0, books: [] }
  }

  const updatedBooks = []
  for (const book of booksToUpdate) {
    try {
      const result = await searchGoogleBooks({
        title: book.title,
        author: book.author,
        apiKey,
        fetchFn,
      })
      if (result?.isbn) {
        await updateBookIsbnInDb({
          userId,
          bookId: book.book_id,
          isbn: result.isbn,
          queryFn: executeQuery,
        })
        if (result.coverUrl) {
          try {
            await upsertCoverInDb({
              isbn: result.isbn,
              url: result.coverUrl,
              queryFn: executeQuery,
            })
          } catch {
            // Ignore cover upsert errors in backfill
          }
        }
        updatedBooks.push({
          bookId: book.book_id,
          title: book.title,
          author: book.author,
          isbn: result.isbn,
          coverUrl: result.coverUrl || null,
        })
      }
    } catch (err) {
      console.error(`Failed to lookup ISBN for book ${book.book_id} (${book.title}):`, err)
    }
  }

  return {
    success: true,
    updatedCount: updatedBooks.length,
    scannedCount: booksToUpdate.length,
    books: updatedBooks,
  }
}

export const parseJsonBody = async (req) => {
  if (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) {
    return req.body
  }

  if (typeof req.body === 'string') {
    try {
      return JSON.parse(req.body)
    } catch {
      return {}
    }
  }

  if (Buffer.isBuffer(req.body)) {
    try {
      return JSON.parse(req.body.toString('utf8'))
    } catch {
      return {}
    }
  }

  if (typeof req[Symbol.asyncIterator] === 'function') {
    try {
      const chunks = []
      for await (const chunk of req) {
        chunks.push(typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk)
      }
      if (chunks.length > 0) {
        const text = Buffer.concat(chunks).toString('utf8')
        return JSON.parse(text)
      }
    } catch {
      return {}
    }
  }

  return {}
}

export default async function handler(req, res) {
  if (req.method === 'OPTIONS') {
    res.setHeader('Allow', 'GET, POST, OPTIONS')
    return res.status(204).end ? res.status(204).end() : res.status(204).json({})
  }

  if (req.method !== 'GET' && req.method !== 'POST') {
    res.setHeader('Allow', 'GET, POST, OPTIONS')
    return res.status(405).json({ error: 'Method Not Allowed' })
  }

  ensureEnvLoaded()

  try {
    const query = req.query || {}
    const body = req.method === 'POST' ? await parseJsonBody(req) : {}

    const title = String(body.title || query.title || '').trim()
    const author = String(body.author || query.author || '').trim()
    const userId = String(body.userId || query.userId || '').trim()
    const bookId = String(body.bookId || query.bookId || '').trim()
    const inputIsbn = cleanIsbn(body.isbn || query.isbn)
    const isBackfill = Boolean(
      body.backfill ||
      query.backfill === 'true' ||
      body.action === 'backfill' ||
      query.action === 'backfill',
    )
    const limit = Math.min(
      Math.max(Number.parseInt(body.limit || query.limit || '10', 10) || 10, 1),
      25,
    )

    const apiKey = getGoogleBooksApiKey()
    const fetchFn = req.fetchFn || fetch
    const queryFn = req.dbQuery

    // Handle backfill mode
    if (isBackfill) {
      if (!userId) {
        return res.status(400).json({ error: 'User id is required for backfill.' })
      }
      const backfillResult = await backfillUserBooksWithoutIsbn({
        userId,
        limit,
        apiKey,
        fetchFn,
        queryFn,
      })
      return res.status(200).json(backfillResult)
    }

    const executeQuery = queryFn || (await createDefaultDbQuery())

    let dbBook = null
    if (bookId) {
      try {
        const rows = await executeQuery(
          `SELECT
             b.book_id,
             b.title,
             b.author,
             b.isbn,
             b.number_of_pages,
             b.original_publication_year,
             b.description,
             b.main_category,
             b.google_books_queried,
             c.url AS cover_url
           FROM books b
           LEFT JOIN covers c ON c.isbn = b.isbn AND b.isbn IS NOT NULL AND b.isbn <> ''
           WHERE b.book_id = $1`,
          [bookId],
        )
        dbBook = rows?.[0] || null
      } catch (err) {
        console.warn('[isbn] Failed to query book by bookId:', err?.message)
      }
    }

    const effectiveTitle = title || dbBook?.title || ''
    const effectiveAuthor = author || dbBook?.author || ''
    const effectiveIsbn = inputIsbn || cleanIsbn(dbBook?.isbn) || ''

    // Server-side check:
    // If google_books_queried is already true, or book already has description in DB:
    // Skip external search and return immediately!
    if (dbBook && (dbBook.google_books_queried || dbBook.description)) {
      return res.status(200).json({
        success: true,
        isbn: dbBook.isbn || effectiveIsbn || null,
        title: dbBook.title || effectiveTitle,
        author: dbBook.author || effectiveAuthor,
        coverUrl: dbBook.cover_url || null,
        imageUrl: dbBook.cover_url || null,
        thumbnail: dbBook.cover_url || null,
        publishedDate: null,
        publishedYear: dbBook.original_publication_year || null,
        pageCount: dbBook.number_of_pages || null,
        description: dbBook.description || null,
        mainCategory: dbBook.main_category || null,
        updated: false,
      })
    }

    if (!effectiveTitle && !effectiveIsbn) {
      return res.status(400).json({ error: 'Book title is required.' })
    }

    const searchResult = await searchGoogleBooks({
      title: effectiveTitle,
      author: effectiveAuthor,
      isbn: effectiveIsbn,
      apiKey,
      fetchFn,
    })

    if (!searchResult || !searchResult.isbn) {
      // Mark google_books_queried = true in DB so we don't repeatedly query Google Books when no data exists
      if (bookId) {
        try {
          await updateBookMetadataInDb({
            userId,
            bookId,
            isbn: effectiveIsbn,
            description: dbBook?.description,
            mainCategory: dbBook?.main_category,
            pageCount: dbBook?.number_of_pages,
            publishedYear: dbBook?.original_publication_year,
            googleBooksQueried: true,
            queryFn: executeQuery,
          })
        } catch {}
      }

      return res.status(404).json({
        success: false,
        isbn: null,
        message: 'No ISBN found for the given title and author.',
      })
    }

    let updatedDbRecord = null
    if (bookId) {
      try {
        if (
          searchResult.description ||
          searchResult.mainCategory ||
          searchResult.pageCount ||
          searchResult.publishedYear
        ) {
          updatedDbRecord = await updateBookMetadataInDb({
            userId,
            bookId,
            isbn: searchResult.isbn,
            description: searchResult.description,
            mainCategory: searchResult.mainCategory,
            pageCount: searchResult.pageCount,
            publishedYear: searchResult.publishedYear,
            googleBooksQueried: true,
            queryFn: executeQuery,
          })
        } else {
          updatedDbRecord = await updateBookIsbnInDb({
            userId,
            bookId,
            isbn: searchResult.isbn,
            queryFn: executeQuery,
          })
        }
      } catch (dbErr) {
        console.error('Failed to update book metadata in database:', dbErr)
      }
    }

    if (searchResult.coverUrl) {
      try {
        await upsertCoverInDb({
          isbn: searchResult.isbn,
          url: searchResult.coverUrl,
          queryFn: executeQuery,
        })
      } catch (coverErr) {
        console.error('Failed to save cover in database:', coverErr)
      }
    }

    return res.status(200).json({
      success: true,
      isbn: searchResult.isbn,
      title: searchResult.title,
      author: searchResult.author,
      coverUrl: searchResult.coverUrl,
      imageUrl: searchResult.coverUrl,
      thumbnail: searchResult.thumbnail,
      publishedDate: searchResult.publishedDate || null,
      publishedYear: searchResult.publishedYear || null,
      pageCount: searchResult.pageCount || null,
      description: searchResult.description || null,
      mainCategory: searchResult.mainCategory || null,
      updated: Boolean(updatedDbRecord),
    })
  } catch (error) {
    console.error('ISBN lookup error:', error)
    return res.status(500).json({ error: error?.message || 'Failed to lookup ISBN.' })
  }
}

