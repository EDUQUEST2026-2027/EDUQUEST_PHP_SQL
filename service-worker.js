/* =============================================================================
   SERVICE-WORKER.JS — EDUQUEST v3.0.0
   Service Worker PWA sécurisé (cache hors-ligne sans fuite de données privées).

   RÔLE ARCHITECTURAL :
   - Précacher les ressources statiques (CSS, JS, polices, avatars, îles) et
     les coquilles HTML publiques pour un chargement rapide et un mode hors-ligne.
   - Appliquer une politique de sécurité stricte : AUCUNE page PHP authentifiée,
     AUCUNE réponse `Cache-Control: no-store / private`, AUCUN jeton CSRF et
     AUCUNE route `/api/*` ou `media.php` ne sont écrits dans Cache Storage.
   - Stratégie hybride :
     * Network-First pour les documents et le code applicatif (PHP/HTML/JS/CSS).
     * Cache-First pour les médias statiques immuables (SVG, JPG, polices).

   ENVIRONNEMENT : ServiceWorkerGlobalScope (`self`) — enregistré par js/app.js.

   SOMMAIRE :
   1. Manifeste de précachage (cœur applicatif & médias statiques)
   2. Prédicats de sécurité et de routage des requêtes
   3. Cycle de vie : install & activate (purge des anciens caches)
   4. Interception réseau : fetch (Network-First vs Cache-First)
   ============================================================================= */

/* ================= 1. MANIFESTE DE PRÉCACHAGE ================= */

const CACHE_NAME = 'eduquest-cache-v3.0.0';
const PRECACHE_CONCURRENCY = 6;

/** Ressources cœur précachées avec `credentials: 'omit'` (coquilles anonymes uniquement). */
const CORE_PRECACHE_URLS = [
  './',
  'index.php',
  'admin.php',
  'dashboard.php',
  'map.php',
  'credits.php',
  'legal.php',
  'css/global.css',
  'css/style.css',
  'css/quests.css',
  'css/admin.css',
  'js/core/icons.js',
  'js/core/curriculum.js',
  'js/core/question-expander.js',
  'js/app.js',
  'js/server-sync.js',
  'js/db.js',
  'js/admin.js',
  'js/admin/system-panel.js',
  'js/admin/questions-panel.js',
  'js/admin/logs-panel.js',
  'js/admin-store.js',
  'js/ai-provider.js',
  'js/cookies.js',
  'js/question-bank.js',
  'js/quiz-engine.js',
  'js/core/audio-manager.js',
  'js/core/quiz-timer.js',
  'js/core/adaptive-engine.js',
  'js/core/game-rules.js',
  'js/core/quiz-session.js',
  'js/core/skills-summary.js',
  'js/features/daily-quests.js',
  'manifest.webmanifest',
  'fonts/Silkscreen-Regular.woff2',
  'fonts/Silkscreen-Bold.woff2',
  'Image/logo.svg'
];

/** Illustrations vectorielles (avatars, îles de matières) et visuels statiques. */
const MEDIA_PRECACHE_URLS = [
  'Image/personnages/robot.svg',
  'Image/personnages/david-martinez.svg',
  'Image/personnages/fall-guys.svg',
  'Image/personnages/hope-fortnite.svg',
  'Image/personnages/kasane-teto.svg',
  'Image/personnages/helldiver.svg',
  'Image/personnages/space-marine.svg',
  'Image/personnages/doom-guy.svg',
  'Image/personnages/einstein.svg',
  'Image/personnages/marie-curie.svg',
  'Image/personnages/christophe-colomb.svg',
  'Image/personnages/lovelace.svg',
  'Image/personnages/pythagore.svg',
  'Image/personnages/davinci.svg',
  'Image/personnages/hugo.svg',
  'Image/personnages/astronaute.svg',
  'Image/personnages/mage.svg',
  'Image/personnages/nikola-tesla.svg',
  'Image/personnages/pasteur.svg',
  'Image/personnages/rosalind-franklin.svg',
  'Image/personnages/galilee.svg',
  'Image/personnages/alan-turing.svg',
  'Image/personnages/hypatie.svg',
  'Image/personnages/cleopatre.svg',
  'Image/personnages/samourai-cyber.svg',
  'Image/personnages/alchimiste-etoile.svg',
  'Image/personnages/chevalier-astral.svg',
  'Image/ile/maths.svg',
  'Image/ile/francais.svg',
  'Image/ile/histoire.svg',
  'Image/ile/geo.svg',
  'Image/ile/svt.svg',
  'Image/ile/anglais.svg',
  'Image/ile/allemand.svg',
  'Image/ile/physique.svg',
  'Image/ile/chimie.svg',
  'Image/ile/technologie.svg',
  'Image/ile/philo.svg',
  'Image/ile/emc.svg',
  'Image/ile/nsi.svg',
  'Image/ile/ses.svg',
  'Image/ile/espagnol.svg',
  'Image/ile/arts.svg',
  'Image/ile/hggsp.svg',
  'Image/ile/si.svg',
  'Image/ile/msgn.svg',
  'Image/ile/droit_eco.svg',
  'Image/ile/mercatique.svg',
  'Image/ile/i2d.svg',
  'Image/ile/sin.svg',
  'Image/ile/cybersecurite.svg',
  'Image/ile/reseaux.svg',
  'Image/ile/electronique.svg',
  'Image/ile/stss.svg',
  'Image/ile/biotech.svg',
  'Image/ile/design.svg',
  'Image/ile/hotellerie.svg',
  'Image/ile/agronomie.svg',
  'Image/ile/spectacle.svg',
  'Image/ile/hlp.svg',
  'Image/ile/dev_bdd.svg',
  'Image/ile/commerce.svg',
  'Image/ile/comptabilite.svg',
  'Image/ile/electrotech.svg',
  'Image/ile/biopathologie.svg',
  'Image/ile/spcl.svg',
  'Image/ile/rh_comm.svg',
  'Image/ile/architecture_habitat.svg',
  'Image/ile/llce.svg',
  'Image/ile/pse.svg',
  'Image/team/clement-amisse.jpg'
];

/** Liste complète des URLs gérées lors de l'installation du Service Worker. */
const PRECACHE_URLS = CORE_PRECACHE_URLS.concat(MEDIA_PRECACHE_URLS);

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
 * mobile et le serveur avec 100+ requêtes simultanées lors de l'installation PWA).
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
        // 1. Précachage cœur sans cookies (credentials: 'omit', cache: 'no-cache') par lots de 6
        await runWithConcurrency(CORE_PRECACHE_URLS, PRECACHE_CONCURRENCY, async url => {
          const resp = await fetch(new Request(url, { credentials: 'omit', cache: 'no-cache' }));
          if (resp && resp.status === 200 && resp.type === 'basic') {
            await cache.put(url, resp);
          }
        });
        // 2. Précachage progressif des médias statiques (SVG/images) sans bloquer le réseau mobile
        await runWithConcurrency(MEDIA_PRECACHE_URLS, PRECACHE_CONCURRENCY, url => cache.add(url));
      })
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', event => {
  const currentCaches = [CACHE_NAME];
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

  // Stratégie Cache-First pour les médias statiques (images, polices, musiques)
  event.respondWith(
    caches.match(event.request).then(cached => {
      if (cached) return cached;
      return fetch(event.request).then(response => {
        if (!response || response.status !== 200 || response.type !== 'basic') {
          return response;
        }
        // Double contrôle Cache-Control même pour les ressources non-PHP
        const cc = (response.headers.get('Cache-Control') || '').toLowerCase();
        if (!cc.includes('no-store') && !cc.includes('private')) {
          const copy = response.clone();
          caches.open(CACHE_NAME).then(cache => cache.put(event.request, copy));
        }
        return response;
      });
    })
  );
});
