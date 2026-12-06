import { createDefaultDbQuery, ensureEnvLoaded } from '../api/_lib/db.js'
import { getFeedEvents } from '../api/feed.js'
import { getExploreCollections, getFavoriteCollections } from '../api/collections.js'
import { getUserShelves } from '../api/shelves.js'
import { USER_BOOKS_SQL } from '../api/goodreads/[userId].js'

ensureEnvLoaded()

const hrMs = (start) => Number(process.hrtime.bigint() - start) / 1e6

async function measure(label, fn) {
  const t0 = process.hrtime.bigint()
  try {
    const result = await fn()
    const ms = hrMs(t0)
    console.log(`[OK] ${label}: ${ms.toFixed(1)} ms`)
    return { ok: true, ms, result }
  } catch (err) {
    const ms = hrMs(t0)
    console.log(`[ERR] ${label}: ${ms.toFixed(1)} ms -> ${err?.message || err}`)
    return { ok: false, ms, error: err }
  }
}

async function run() {
  console.log('=== Goodreads-Lib Feed & Main Page Server Benchmark ===')
  const baseQuery = await createDefaultDbQuery()

  // Wrap queryFn to count queries & measure per-query SQL time
  const queryLogs = []
  const timedQuery = async (sqlText, values = []) => {
    const t0 = process.hrtime.bigint()
    const rows = await baseQuery(sqlText, values)
    const ms = hrMs(t0)
    const preview = String(sqlText).replace(/\s+/g, ' ').trim().slice(0, 90)
    queryLogs.push({ ms, rowCount: Array.isArray(rows) ? rows.length : 0, preview })
    return rows
  }

  // 1. Cold DB round-trip
  await measure('DB ping (SELECT 1)', () => baseQuery('SELECT 1 AS ok', []))

  // 2. Table row counts & indexes
  await measure('Table row counts', async () => {
    const counts = await baseQuery(
      `SELECT
         (SELECT COUNT(*)::int FROM users) AS users,
         (SELECT COUNT(*)::int FROM books) AS books,
         (SELECT COUNT(*)::int FROM covers) AS covers,
         (SELECT COUNT(*)::int FROM user_shelves) AS user_shelves,
         (SELECT COUNT(*)::int FROM collections) AS collections,
         (SELECT COUNT(*)::int FROM collection_books) AS collection_books,
         (SELECT COUNT(*)::int FROM feed_events) AS feed_events`,
      [],
    )
    console.log('  Row counts:', counts?.[0])
    return counts
  })

  // 3. Benchmark getFeedEvents({ limit: 30 })
  queryLogs.length = 0
  const feedRes = await measure('getFeedEvents({ limit: 30 })', () =>
    getFeedEvents({ limit: 30, queryFn: timedQuery }),
  )
  for (const q of queryLogs) {
    console.log(`  -> SQL (${q.ms.toFixed(1)} ms, ${q.rowCount} rows): ${q.preview}...`)
  }
  if (feedRes.ok) {
    const payloadBytes = Buffer.byteLength(JSON.stringify(feedRes.result), 'utf8')
    console.log(`  -> Feed payload: ${feedRes.result.count} events, ${(payloadBytes / 1024).toFixed(1)} KB`)
  }

  // 4. Benchmark getExploreCollections()
  queryLogs.length = 0
  const exploreRes = await measure('getExploreCollections()', () =>
    getExploreCollections({ queryFn: timedQuery }),
  )
  for (const q of queryLogs) {
    console.log(`  -> SQL (${q.ms.toFixed(1)} ms, ${q.rowCount} rows): ${q.preview}...`)
  }
  if (exploreRes.ok) {
    const payloadBytes = Buffer.byteLength(JSON.stringify(exploreRes.result), 'utf8')
    console.log(
      `  -> Explore collections payload: ${exploreRes.result.length} collections, ${(payloadBytes / 1024).toFixed(1)} KB`,
    )
  }

  // 5. EXPLAIN ANALYZE on main feed_events query
  await measure('EXPLAIN ANALYZE feed_events query', async () => {
    const plan = await baseQuery(
      `EXPLAIN ANALYZE
       SELECT
         fe.id, fe.user_id, COALESCE(NULLIF(u.display_name, ''), fe.user_id) AS username,
         fe.event_type, fe.book_id, b.title, b.author, b.isbn,
         b.description, b.number_of_pages, b.original_publication_year,
         COALESCE(cov.url, '') AS cover_url,
         fe.collection_id, col.title, col.description, col.is_private,
         fe.metadata, fe.created_at
       FROM feed_events fe
       LEFT JOIN users u ON u.user_id = fe.user_id
       LEFT JOIN books b ON b.book_id = fe.book_id
       LEFT JOIN covers cov ON cov.isbn = b.isbn AND b.isbn IS NOT NULL AND b.isbn <> ''
       LEFT JOIN collections col ON col.collection_id = fe.collection_id
       WHERE (col.is_private IS NULL OR col.is_private = FALSE)
       ORDER BY fe.created_at DESC, fe.id DESC
       LIMIT 30`,
      [],
    )
    for (const row of plan || []) {
      console.log('  ', row['QUERY PLAN'])
    }
  })

  // 6. Optional: sample user endpoints timing if any user exists
  const sampleUsers = await baseQuery('SELECT user_id FROM users LIMIT 1', [])
  if (sampleUsers?.[0]?.user_id) {
    const uid = sampleUsers[0].user_id
    queryLogs.length = 0
    await measure(`getFavoriteCollections(${uid})`, () =>
      getFavoriteCollections({ userId: uid, queryFn: timedQuery }),
    )
    for (const q of queryLogs) {
      console.log(`  -> SQL (${q.ms.toFixed(1)} ms, ${q.rowCount} rows): ${q.preview}...`)
    }

    queryLogs.length = 0
    await measure(`getUserShelves(${uid})`, () =>
      getUserShelves({ userId: uid, queryFn: timedQuery }),
    )
    for (const q of queryLogs) {
      console.log(`  -> SQL (${q.ms.toFixed(1)} ms, ${q.rowCount} rows): ${q.preview}...`)
    }

    await measure(`USER_BOOKS_SQL(${uid})`, async () => {
      const rows = await baseQuery(USER_BOOKS_SQL, [uid])
      const bytes = Buffer.byteLength(JSON.stringify(rows || []), 'utf8')
      console.log(`  -> Rows: ${(rows || []).length}, raw payload: ${(bytes / 1024).toFixed(1)} KB`)
      return rows
    })
  }
}

run().catch((err) => {
  console.error('Benchmark failed:', err)
  process.exitCode = 1
})
