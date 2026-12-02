// Gera dist/sw.js depois do `vite build`: o service worker que faz o app
// instalado no iPhone (e o site no navegador) ABRIR SEM INTERNET.
//
// A lista de arquivos é a do build de verdade — inclusive as telas carregadas
// sob demanda (React.lazy). Sem ela, uma tela nunca aberta com internet não
// abriria offline. A versão é o hash do conteúdo: build novo = cache novo, e o
// antigo é apagado na ativação.
//
// Fica fora do APK: o app nativo carrega os arquivos de dentro dele mesmo e
// `src/pwa.ts` não registra o service worker no Capacitor.
import { createHash } from 'node:crypto'
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'

// Pasta do build; um caminho no argumento serve aos testes (scripts/test-app.mts).
const dist = process.argv[2] || new URL('../dist/', import.meta.url).pathname

function list(dir) {
  return readdirSync(dir).flatMap(name => {
    const full = join(dir, name)
    return statSync(full).isDirectory() ? list(full) : [full]
  })
}

const files = list(dist)
  .map(f => relative(dist, f).split(sep).join('/'))
  .filter(f => f !== 'sw.js' && !f.endsWith('.map'))
  .sort()

const hash = createHash('sha256')
for (const f of files) hash.update(f).update(readFileSync(join(dist, f)))
// Mudou a lógica do service worker (este arquivo): cache novo também.
hash.update(readFileSync(new URL(import.meta.url)))
const version = hash.digest('hex').slice(0, 12)

// `/` e `/index.html` são a mesma página; a navegação usa `/`.
const precache = ['/', ...files.filter(f => f !== 'index.html').map(f => `/${f}`)]

const sw = `// Gerado por scripts/build-sw.mjs — não editar à mão.
const VERSION = ${JSON.stringify(version)}
const CACHE = 'assistfin-' + VERSION
const PRECACHE = ${JSON.stringify(precache)}

self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(PRECACHE)).then(() => self.skipWaiting()))
})

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k.startsWith('assistfin-') && k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim()),
  )
})

// Página: internet primeiro (pega a versão nova), com limite de espera, e a
// cópia guardada quando não há rede. Arquivos com hash no nome: cópia guardada
// primeiro. A IA (/api) e qualquer outro site passam direto, nunca são guardados.
self.addEventListener('fetch', event => {
  const req = event.request
  const url = new URL(req.url)
  if (req.method !== 'GET' || url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return

  if (req.mode === 'navigate') {
    event.respondWith((async () => {
      const cache = await caches.open(CACHE)
      try {
        const rede = await Promise.race([
          fetch(req),
          new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 4000)),
        ])
        if (rede && rede.ok) cache.put('/', rede.clone())
        return rede
      } catch {
        return (await cache.match('/', { ignoreVary: true })) || Response.error()
      }
    })())
    return
  }

  event.respondWith((async () => {
    const cache = await caches.open(CACHE)
    // ignoreVary: a tela carregada sob demanda e a fonte pedem com o cabeçalho
    // Origin, e um servidor que responde "Vary: Origin" fazia a cópia guardada
    // não servir — offline, a tela ficava em branco.
    const guardado = await cache.match(req, { ignoreSearch: true, ignoreVary: true })
    if (guardado) return guardado
    const rede = await fetch(req)
    if (rede.ok && rede.type === 'basic') cache.put(req, rede.clone())
    return rede
  })())
})
`

writeFileSync(join(dist, 'sw.js'), sw)
console.log(`sw.js: ${precache.length} arquivos, versão ${version}`)
