/* =============================================================================
   SERVICE-WORKER.JS — EDUQUEST v3.4.0
   Service Worker PWA sécurisé et allégé (cache hors-ligne sans fuite privée).

   RÔLE ARCHITECTURAL :
   - Précacher au `install` UNIQUEMENT le strict cœur applicatif critique
     (coquilles principales, CSS jeu, scripts cœur, polices et logo — 19 URLs).
   - Mettre en cache à la volée (runtime Cache-First) les 70+ illustrations SVG
     (îles, avatars), médias statiques et scripts différés (banque JS de secours
     ~1,17 Mo, modules admin) uniquement lorsqu'ils sont réellement demandés.
   - Appliquer une politique de sécurité stricte : AUCUNE page PHP authentifiée,
     AUCUNE réponse `Cache-Control: no-store / private`, AUCUN jeton CSRF et
     AUCUNE route `/api/*` ou `media.php` ne sont écrits dans Cache Storage.
   - Stratégie hybride :
     * Network-First pour les documents et le code applicatif (PHP/HTML/JS/CSS).
     * Cache-First à la volée pour les médias statiques immuables (SVG, JPG, polices).

   ENVIRONNEMENT : ServiceWorkerGlobalScope (`self`) — enregistré par js/app.js.

   SOMMAIRE :
   1. Manifeste de précachage minimal (cœur critique uniquement)
   2. Prédicats de sécurité et de routage des requêtes
   3. Cycle de vie : install & activate (purge des anciens caches)
   4. Interception réseau : fetch (Network-First code vs Cache-First médias runtime)
   ============================================================================= */

/* ================= 1. MANIFESTE DE PRÉCACHAGE MINIMAL ================= */

const CACHE_NAME = 'eduquest-cache-v3.4.0';
const MEDIA_CACHE_NAME = 'eduquest-media-v3.0.2';
const PRECACHE_CONCURRENCY = 6;

/**
 * Strict cœur critique précaché au `install` avec `credentials: 'omit'`.
 * Les 70+ SVG (îles/avatars), les scripts d'administration et la banque JS de secours
 * (~1,17 Mo) ne sont plus téléchargés au `install` mais mis en cache à la volée.
 */
const CORE_PRECACHE_URLS = [
  './',
  'index.php',
  'dashboard.php',
  'map.php',
  'css/global.css',
  'css/style.css',
  'css/pages/home-modals.css',
  'css/pages/map.css',
  'css/pages/dashboard.css',
  'css/pages/game-components.css',
  'css/pages/responsive-skills.css',
  'css/fonts.css',
  'css/quests.css',
  'js/core/server-bridge.js',
  'js/core/safe-actions.js',
  'js/server-sync.js',
  'js/core/icons.js',
  'js/db.js',
  'js/core/curriculum.js',
  'js/admin-store.js',
  'js/core/audio-manager.js',
  'js/app.js',
  'js/pages/home-auth-options.js',
  'js/pages/map-page.js',
  'js/pages/dashboard-page.js',
  'js/cookies.js',
  'manifest.webmanifest',
  'fonts/Silkscreen-Regular.woff2',
  'fonts/Silkscreen-Bold.woff2',
  'Image/logo.svg'
];

/* ================= 2. PRÉDICATS DE SÉCURITÉ & ROUTAGE ================= */

/**
 * Indique si le chemin correspond à une page PHP dynamique susceptible d'embarquer
 * l'état utilisateur (`window.EDUQUEST_SERVER`) ou un jeton CSRF.
 *
 * @param {string} pathname - Chemin de l'URL de la requête.
 * @returns {boolean} True pour tout fichier `.php` ou répertoire racine `/`.
 */
function isDynamicPhpPage(pathname) {
  return /\.php$/i.test(pathname) || pathname.endsWith('/');
}

/**
 * Vérifie qu'une réponse HTTP peut être stockée en toute sécurité dans Cache Storage.
 * Rejette toute réponse non-200, cross-origin, `no-store`/`private` ou page PHP.
 *
 * @param {Response} response - Réponse retournée par `fetch()`.
 * @param {string} pathname - Chemin de la requête associée.
 * @returns {boolean} True uniquement si la mise en cache ne présente aucun risque de fuite.
 */
function isCacheableResponse(response, pathname) {
  if (!response || response.status !== 200 || response.type !== 'basic') return false;
  // Respecte strictement Cache-Control: no-store / private (jamais de données joueur ou CSRF dans Cache Storage)
  const cc = (response.headers.get('Cache-Control') || '').toLowerCase();
  if (cc.includes('no-store') || cc.includes('private')) return false;
  if (isDynamicPhpPage(pathname)) return false;
  return true;
}

/* ================= 3. CYCLE DE VIE : INSTALL & ACTIVATE ================= */

/**
 * Exécute des tâches asynchrones avec concurrence bornée (évite de saturer le réseau
 * mobile et le serveur lors de l'installation PWA).
 *
 * @param {string[]} items - Liste d'URLs à traiter.
 * @param {number} limit - Nombre maximal de requêtes simultanées.
 * @param {(url: string) => Promise<void>} worker - Fonction de mise en cache unitaire.
 */
async function runWithConcurrency(items, limit, worker) {
  let cursor = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const idx = cursor++;
      try {
        await worker(items[idx]);
      } catch (_) {
        // Échec isolé toléré : une ressource indisponible ne bloque pas l'installation PWA
      }
    }
  });
  await Promise.all(runners);
}

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then(async cache => {
        // Précachage minimal du cœur sans cookies (credentials: 'omit', cache: 'no-cache')
        await runWithConcurrency(CORE_PRECACHE_URLS, PRECACHE_CONCURRENCY, async url => {
          const resp = await fetch(new Request(url, { credentials: 'omit', cache: 'no-cache' }));
          if (resp && resp.status === 200 && resp.type === 'basic') {
            await cache.put(url, resp);
          }
        });
      })
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', event => {
  const currentCaches = [CACHE_NAME, MEDIA_CACHE_NAME];
  // Purge des anciennes versions du cache puis prise de contrôle immédiate des onglets ouverts
  event.waitUntil(
    caches.keys()
      .then(cacheNames => cacheNames.filter(name => !currentCaches.includes(name)))
      .then(oldCaches => Promise.all(oldCaches.map(name => caches.delete(name))))
      .then(() => self.clients.claim())
  );
});

/**
 * Détermine si une requête cible une ressource de code applicatif ou une navigation
 * devant suivre la stratégie Network-First pour garantir la fraîcheur du site.
 *
 * @param {Request} request - Requête interceptée par l'événement `fetch`.
 * @returns {boolean} True pour les navigations et fichiers PHP/HTML/JS/CSS/manifest.
 */
function isAppCodeRequest(request) {
  const url = new URL(request.url);
  if (request.mode === 'navigate') return true;
  return /\.(php|html|js|css|webmanifest)$/i.test(url.pathname) || url.pathname.endsWith('/');
}

/* ================= 4. INTERCEPTION RÉSEAU : FETCH ================= */

self.addEventListener('fetch', event => {
  if (event.request.method !== 'GET') return;
  const reqUrl = new URL(event.request.url);
  if (reqUrl.origin !== self.location.origin) return;
  // Routes d'API PHP et médias dynamiques : jamais interceptées par le cache
  if (reqUrl.pathname.includes('/api/') || reqUrl.pathname.endsWith('/media.php')) return;
  // Requêtes audio Range (streaming partiel MP3) : laisser passer en direct
  if (event.request.headers.has('range')) return;

  // Stratégie Network-First pour HTML / PHP / JS / CSS :
  // force la revalidation HTTP (`cache: 'no-cache'`) pour éviter le cache disque périmé,
  // et n'écrit jamais les pages PHP authentifiées (no-store/private) dans Cache Storage.
  if (isAppCodeRequest(event.request)) {
    const netReq = event.request.mode === 'navigate'
      ? event.request
      : new Request(event.request, { cache: 'no-cache' });
    event.respondWith(
      fetch(netReq)
        .then(response => {
          if (isCacheableResponse(response, reqUrl.pathname)) {
            const copy = response.clone();
            caches.open(CACHE_NAME).then(cache => cache.put(event.request, copy));
          }
          return response;
        })
        .catch(() => caches.match(event.request, { ignoreSearch: true }))
    );
    return;
  }

  // Stratégie Cache-First à la volée (runtime) pour les 70+ SVG, images et polices statiques
  event.respondWith(
    caches.open(MEDIA_CACHE_NAME).then(mediaCache =>
      mediaCache.match(event.request).then(cached => {
        if (cached) return cached;
        return caches.match(event.request).then(coreCached => {
          if (coreCached) return coreCached;
          return fetch(event.request).then(response => {
            if (!response || response.status !== 200 || response.type !== 'basic') {
              return response;
            }
            const cc = (response.headers.get('Cache-Control') || '').toLowerCase();
            if (!cc.includes('no-store') && !cc.includes('private')) {
              const copy = response.clone();
              mediaCache.put(event.request, copy);
            }
            return response;
          });
        });
      })
    )
  );
});
