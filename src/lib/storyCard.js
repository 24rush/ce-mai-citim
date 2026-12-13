const STORY_WIDTH = 1080
const STORY_HEIGHT = 1920
const APP_FONT_FAMILY = '"Geist Variable", Inter, "Segoe UI", system-ui, -apple-system, sans-serif'

const toStoryCoverProxyUrl = (rawUrl) => {
  const url = String(rawUrl || '').trim()
  if (!url) return ''
  if (url.startsWith('/') || url.startsWith('data:') || url.startsWith('blob:')) return url
  if (/^https?:\/\//i.test(url)) {
    return `/api/cover?url=${encodeURIComponent(url)}`
  }
  return url
}

const loadImageForCanvas = (src) =>
  new Promise((resolve) => {
    if (!src) {
      resolve(null)
      return
    }
    const img = new Image()
    img.crossOrigin = 'anonymous'
    const timer = window.setTimeout(() => resolve(null), 10000)
    img.onload = () => {
      window.clearTimeout(timer)
      resolve(img)
    }
    img.onerror = () => {
      window.clearTimeout(timer)
      resolve(null)
    }
    img.src = src
  })

const drawRoundedRectPath = (ctx, x, y, width, height, radius) => {
  const r = Math.min(radius, width / 2, height / 2)
  ctx.beginPath()
  ctx.moveTo(x + r, y)
  ctx.arcTo(x + width, y, x + width, y + height, r)
  ctx.arcTo(x + width, y + height, x, y + height, r)
  ctx.arcTo(x, y + height, x, y, r)
  ctx.arcTo(x, y, x + width, y, r)
  ctx.closePath()
}

const drawStar = (ctx, cx, cy, outerRadius, innerRadius, fillStyle) => {
  ctx.save()
  ctx.beginPath()
  for (let i = 0; i < 10; i += 1) {
    const angle = -Math.PI / 2 + (i * Math.PI) / 5
    const r = i % 2 === 0 ? outerRadius : innerRadius
    const x = cx + Math.cos(angle) * r
    const y = cy + Math.sin(angle) * r
    if (i === 0) ctx.moveTo(x, y)
    else ctx.lineTo(x, y)
  }
  ctx.closePath()
  ctx.fillStyle = fillStyle
  ctx.fill()
  ctx.restore()
}

const wrapCanvasText = (ctx, text, maxWidth, maxLines) => {
  const clean = String(text || '').trim()
  if (!clean) return []
  const words = clean.split(/\s+/)
  const lines = []
  let current = ''

  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word
    if (ctx.measureText(candidate).width <= maxWidth || !current) {
      current = candidate
    } else {
      lines.push(current)
      current = word
      if (lines.length >= maxLines) break
    }
  }
  if (current && lines.length < maxLines) {
    lines.push(current)
  }
  if (lines.length === maxLines && words.join(' ') !== lines.join(' ')) {
    let last = lines[maxLines - 1]
    while (last.length > 1 && ctx.measureText(`${last}…`).width > maxWidth) {
      last = last.slice(0, -1).trimEnd()
    }
    lines[maxLines - 1] = `${last}…`
  }
  return lines
}

export async function generateBookStoryBlob({
  title = '',
  author = '',
  coverUrl = '',
  rating = 0,
} = {}) {
  const canvas = document.createElement('canvas')
  canvas.width = STORY_WIDTH
  canvas.height = STORY_HEIGHT
  const ctx = canvas.getContext('2d')
  if (!ctx) {
    throw new Error('Canvas 2D context is not available.')
  }

  // Background gradient matching the app's dark slate/navy theme
  const bg = ctx.createLinearGradient(0, 0, 0, STORY_HEIGHT)
  bg.addColorStop(0, '#192030')
  bg.addColorStop(0.5, '#151b28')
  bg.addColorStop(1, '#101520')
  ctx.fillStyle = bg
  ctx.fillRect(0, 0, STORY_WIDTH, STORY_HEIGHT)

  const coverImg = await loadImageForCanvas(toStoryCoverProxyUrl(coverUrl))

  const coverW = 640
  const coverH = 960
  const coverRadius = 14

  const brandHeight = 90
  const brandGap = 76

  const numericRating = Number(rating) || 0
  const hasRating = numericRating > 0
  const pillGap = 44
  const pillW = 356
  const pillH = 82

  ctx.font = `700 60px ${APP_FONT_FAMILY}`
  const titleLines = wrapCanvasText(ctx, title || 'Carte citită', 880, 3)
  const titleLineHeight = 74
  const titleTopGap = 48

  ctx.font = `400 34px ${APP_FONT_FAMILY}`
  const authorLines = wrapCanvasText(ctx, author || '', 840, 2)
  const authorLineHeight = 44
  const authorTopGap = authorLines.length > 0 ? 18 : 0

  const totalHeight =
    brandHeight +
    brandGap +
    coverH +
    (hasRating ? pillGap + pillH : 0) +
    titleTopGap +
    titleLines.length * titleLineHeight +
    authorTopGap +
    authorLines.length * authorLineHeight

  const startY = Math.max(96, Math.round((STORY_HEIGHT - totalHeight) / 2))
  const brandY = Math.max(76, startY - 54)

  // Top "Ce mai citesc" brand heading packed above the cover
  ctx.save()
  ctx.font = `800 68px ${APP_FONT_FAMILY}`
  ctx.fillStyle = '#f8fafc'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'top'
  ctx.fillText('Ce mai citesc', STORY_WIDTH / 2, brandY)
  const accentRgb =
    (typeof document !== 'undefined' &&
      getComputedStyle(document.documentElement).getPropertyValue('--accent-300-rgb').trim()) ||
    '56, 189, 248'
  ctx.fillStyle = `rgba(${accentRgb}, 0.85)`
  ctx.fillRect(STORY_WIDTH / 2 - 56, brandY + 80, 112, 4)
  ctx.restore()

  const coverX = Math.round((STORY_WIDTH - coverW) / 2)
  const coverY = startY + brandHeight + brandGap

  // Cover drop shadow
  ctx.save()
  ctx.shadowColor = 'rgba(0, 0, 0, 0.55)'
  ctx.shadowBlur = 46
  ctx.shadowOffsetY = 20
  drawRoundedRectPath(ctx, coverX, coverY, coverW, coverH, coverRadius)
  ctx.fillStyle = '#1e2436'
  ctx.fill()
  ctx.restore()

  // Cover artwork clipped to rounded rectangle
  ctx.save()
  drawRoundedRectPath(ctx, coverX, coverY, coverW, coverH, coverRadius)
  ctx.clip()
  if (coverImg && coverImg.naturalWidth > 0 && coverImg.naturalHeight > 0) {
    const imgAspect = coverImg.naturalWidth / coverImg.naturalHeight
    const boxAspect = coverW / coverH
    let drawW = coverW
    let drawH = coverH
    let drawX = coverX
    let drawY = coverY
    if (imgAspect > boxAspect) {
      drawH = coverH
      drawW = coverH * imgAspect
      drawX = coverX - (drawW - coverW) / 2
    } else {
      drawW = coverW
      drawH = coverW / imgAspect
      drawY = coverY - (drawH - coverH) / 2
    }
    ctx.drawImage(coverImg, drawX, drawY, drawW, drawH)
  } else {
    ctx.fillStyle = '#22293d'
    ctx.fillRect(coverX, coverY, coverW, coverH)
  }
  ctx.restore()

  // Subtle warm-gold border around cover
  ctx.save()
  drawRoundedRectPath(ctx, coverX, coverY, coverW, coverH, coverRadius)
  ctx.strokeStyle = 'rgba(226, 196, 152, 0.85)'
  ctx.lineWidth = 3
  ctx.stroke()
  ctx.restore()

  let cursorY = coverY + coverH

  // Rating pill
  if (hasRating) {
    cursorY += pillGap
    const pillX = Math.round((STORY_WIDTH - pillW) / 2)
    ctx.save()
    drawRoundedRectPath(ctx, pillX, cursorY, pillW, pillH, pillH / 2)
    ctx.fillStyle = 'rgba(255, 255, 255, 0.05)'
    ctx.fill()
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.28)'
    ctx.lineWidth = 2
    ctx.stroke()
    ctx.restore()

    const starCount = 5
    const starStep = 44
    const starsStartX = pillX + 46
    const starCenterY = cursorY + pillH / 2
    const filledStars = Math.round(numericRating)
    for (let i = 0; i < starCount; i += 1) {
      drawStar(
        ctx,
        starsStartX + i * starStep,
        starCenterY,
        16,
        7.2,
        i < filledStars ? '#e2a86b' : 'rgba(148, 163, 184, 0.32)',
      )
    }

    ctx.save()
    ctx.font = `600 32px ${APP_FONT_FAMILY}`
    ctx.fillStyle = '#f8fafc'
    ctx.textAlign = 'left'
    ctx.textBaseline = 'middle'
    ctx.fillText(numericRating.toFixed(1), starsStartX + starCount * starStep + 8, starCenterY + 1)
    ctx.restore()

    cursorY += pillH
  }

  // Title
  cursorY += titleTopGap
  ctx.save()
  ctx.font = `700 60px ${APP_FONT_FAMILY}`
  ctx.fillStyle = '#ffffff'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'top'
  for (let i = 0; i < titleLines.length; i += 1) {
    ctx.fillText(titleLines[i], STORY_WIDTH / 2, cursorY + i * titleLineHeight)
  }
  ctx.restore()
  cursorY += titleLines.length * titleLineHeight

  // Author
  if (authorLines.length > 0) {
    cursorY += authorTopGap
    ctx.save()
    ctx.font = `400 34px ${APP_FONT_FAMILY}`
    ctx.fillStyle = '#cbd5e1'
    ctx.textAlign = 'center'
    ctx.textBaseline = 'top'
    for (let i = 0; i < authorLines.length; i += 1) {
      ctx.fillText(authorLines[i], STORY_WIDTH / 2, cursorY + i * authorLineHeight)
    }
    ctx.restore()
  }

  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) resolve(blob)
        else reject(new Error('Failed to export Story image.'))
      },
      'image/png',
    )
  })
}

