// Abre site/ no Chrome já instalado e confere o que não pode quebrar para quem visita.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { extname, join, normalize } from 'node:path'
import { after, before, test } from 'node:test'
import { chromium } from 'playwright-core'

const root = join(import.meta.dirname, '..', 'site')
const types = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2' }
let server, browser, url

before(async () => {
  server = createServer(async (req, res) => {
    const { pathname } = new URL(req.url, 'http://x')
    const file = join(root, normalize(pathname === '/' ? '/index.html' : pathname))
    try {
      const body = await readFile(file)
      res.writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream' }).end(body)
    } catch {
      // Como o CloudFront: a página 404.html, com status 404
      res.writeHead(404, { 'content-type': 'text/html' }).end(await readFile(join(root, '404.html')))
    }
  })
  await new Promise((ready) => server.listen(0, '127.0.0.1', ready))
  url = `http://127.0.0.1:${server.address().port}/`
  browser = await chromium.launch({ channel: 'chrome' })
})

after(async () => {
  await browser?.close()
  server?.close()
})

// Abre o endereço e guarda o que não respondeu 200 e os erros de JavaScript
async function open(path, width, height, options = {}) {
  const page = await browser.newPage({ viewport: { width, height }, colorScheme: 'dark', reducedMotion: 'reduce', ...options })
  page.setDefaultTimeout(10_000) // uma quebra falha em segundos, não em 30 s
  page.failed = []
  page.on('response', (r) => { if (r.status() !== 200) page.failed.push(`${r.status()} ${new URL(r.url()).pathname}`) })
  page.on('pageerror', (e) => page.failed.push(e.message))
  await page.goto(url + path, { waitUntil: 'load' })
  await page.evaluate(() => document.fonts.ready)
  return page
}

const pageWidth = (page) => page.evaluate(() => document.documentElement.scrollWidth)

for (const [width, height] of [[320, 740], [390, 844], [768, 1024], [1440, 900]]) {
  test(`${width}x${height}: início sem rolagem lateral, sem erro e com os contatos`, async () => {
    const page = await open('', width, height)
    assert.equal(await pageWidth(page), width)
    assert.deepEqual(page.failed, [])
    for (const link of ['mailto:joshuel@joshuel.com.br', 'https://www.linkedin.com/in/joshuelnobre']) {
      assert.ok(await page.locator(`#contact a[href="${link}"]`).isVisible(), link)
    }
    await page.close()
  })
}

// Contraste entre o texto e o cartão, pela fórmula da WCAG
const titleContrast = (page) => page.evaluate(() => {
  const light = (color) => {
    const [r, g, b] = color.match(/[\d.]+/g).map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4))
    return 0.2126 * r + 0.7152 * g + 0.0722 * b
  }
  const pair = [getComputedStyle(document.querySelector('h1')).color, getComputedStyle(document.querySelector('.card')).backgroundColor].map(light).sort((x, y) => y - x)
  return (pair[0] + 0.05) / (pair[1] + 0.05)
})

for (const [colorScheme, background] of [['dark', 'rgb(5, 6, 8)'], ['light', 'rgb(246, 247, 249)']]) {
  test(`endereço que não existe mostra a página 404 completa, tema ${colorScheme}`, async () => {
    for (const [width, height] of [[320, 740], [390, 844], [1440, 900]]) {
      // Numa subpasta, um caminho relativo quebraria o visual
      const page = await open('folder/missing', width, height, { colorScheme })
      assert.deepEqual(page.failed, ['404 /folder/missing'], 'só o endereço pedido falha, com 404')
      assert.equal(await page.locator('h1').textContent(), 'This page doesn’t exist')
      assert.equal(await page.locator('meta[name="robots"]').getAttribute('content'), 'noindex')
      assert.equal(await page.evaluate(() => getComputedStyle(document.body).backgroundColor), background)
      assert.ok(await titleContrast(page) >= 4.5, 'título legível')
      assert.equal(await pageWidth(page), width)
      for (const link of await page.locator('a').all()) assert.ok((await link.boundingBox()).height >= 44)
      await page.click('main .btn--primary')
      await page.waitForURL(url)
      await page.close()
    }
  })
}

test('na página 404, o teclado passa por tudo com foco visível e abre os projetos', async () => {
  const page = await open('folder/missing', 390, 844)
  const stops = []
  for (let i = 0; i < 4; i++) {
    await page.keyboard.press('Tab')
    stops.push(await page.evaluate(() => {
      const el = document.activeElement
      return [el.getAttribute('href') ?? el.className, getComputedStyle(el).boxShadow !== 'none']
    }))
  }
  assert.deepEqual(stops, [['/', true], ['icon-btn theme-toggle', true], ['/', true], ['/#projects', true]])
  await page.keyboard.press('Enter')
  await page.waitForURL(`${url}#projects`)
  // A seção abre no alto da tela, não só o endereço muda
  await page.waitForFunction(() => {
    const top = document.getElementById('projects')?.getBoundingClientRect().top
    return top >= 0 && top < innerHeight / 2
  })
  assert.ok(await page.locator('#projects h2').first().isVisible())
  await page.close()
})

test('o tema escolhido no início continua na página 404', async () => {
  const page = await open('', 390, 844)
  await page.click('.theme-toggle')
  await page.goto(`${url}missing`)
  assert.equal(await page.evaluate(() => getComputedStyle(document.body).backgroundColor), 'rgb(246, 247, 249)')
  await page.click('.theme-toggle')
  assert.equal(await page.evaluate(() => getComputedStyle(document.body).backgroundColor), 'rgb(5, 6, 8)')
  await page.close()
})

test('abas dos diagramas pelo teclado; sem JavaScript todos aparecem', async () => {
  const page = await open('', 1440, 900)
  const panels = page.locator('[data-tabs] [role="tabpanel"]')
  const visible = async (p) => (await Promise.all((await p.all()).map((el) => el.isVisible()))).filter(Boolean).length
  const total = await panels.count()
  assert.ok(total > 1)
  assert.equal(await visible(panels), 1)
  await page.focus('[role="tab"][aria-selected="true"]')
  await page.keyboard.press('End')
  assert.ok(await panels.last().isVisible())
  assert.equal(await visible(panels), 1)
  await page.close()

  const plain = await open('', 1440, 900, { javaScriptEnabled: false })
  assert.equal(await visible(plain.locator('[data-tabs] [role="tabpanel"]')), total)
  await plain.close()
})

test('todos os arquivos citados nas páginas e no CSS existem', async () => {
  const sources = ['index.html', '404.html', 'css/tokens.css', 'css/base.css', 'css/components.css', 'css/sections.css']
  const text = (await Promise.all(sources.map((f) => readFile(join(root, f), 'utf8')))).join('\n')
  const files = new Set([...text.matchAll(/\/((?:img|fonts|css)\/[\w/.-]+\.\w+)/g)].map((m) => m[1]))
  assert.ok(files.size > 20)
  for (const file of files) await readFile(join(root, file))
})
