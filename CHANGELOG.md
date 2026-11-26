# Journal des modifications (CHANGELOG) — EDUQUEST

Toutes les évolutions notables du projet EDUQUEST sont documentées ici.

---

## [2.1.2] — 2026-11-26

### Corrections crédits, optimisation serveur & mobile, tri des fichiers
- **Sauvegarde des photos d'équipe dans les crédits (`js/admin.js`, `js/admin-store.js`, `js/server-sync.js`, `api/upload.php`) :**
  - Compression client automatique sur `<canvas>` (photos jusqu'à 15 Mo redimensionnées en 480×480 JPEG ~35–65 Ko) avant upload vers `api/upload.php` ou sauvegarde locale.
  - Sauvegarde automatique immédiate après import de photo et flush synchrone `window.EduSync.flush()` en mode serveur PHP/MySQL avec vérification de `applied`/`ignored` (évite tout retard ou échec silencieux avant d'ouvrir `credits.php`).
  - Détection réelle des dépassements de quota `localStorage` dans `AdminStore._write()` avec rollback propre et message d'erreur explicite.
  - Création automatique à la volée de la table `medias` dans `api/upload.php` si un serveur n'avait pas encore exécuté sa migration.
- **Préparation & optimisation serveur (`.htaccess`, `includes/bootstrap.php`, `includes/state.php`, `api/members.php`, `dashboard.php`, `map.php`, `service-worker.js`) :**
  - Compression HTTP **Brotli + GZIP** (`mod_brotli`, `mod_deflate`) + fallback GZIP PHP (`ob_gzhandler`), réduisant ~80 % du trafic texte/JS/CSS/SVG.
  - Élimination de la requête SQL N+1 dans `api/members.php` (`LEFT JOIN parametres` unique), cache statique par requête sur `configuration_globale` (`eq_global_cache`) et mise à jour différentielle de `inventaire` dans `eq_save_options()`.
  - Cache navigateur statique long (`mod_expires` + `Cache-Control: immutable` 1 an pour SVG/WOFF2/images, 7 jours `stale-while-revalidate` pour CSS/JS, `no-cache` sur `service-worker.js` / `manifest.webmanifest`) + préchargement `Silkscreen-Regular.woff2`.
  - Limitation de concurrence du précachage PWA (`PRECACHE_CONCURRENCY = 6`) et incrément du cache vers `eduquest-cache-v2.1.4`.
- **Optimisation mobile & charge appareil (`css/global.css`, `css/style.css`, `css/admin.css`, `credits.php`, `js/app.js`, `js/core/audio-manager.js`) :**
  - Pause complète des animations CSS en onglet masqué (`body.tab-hidden` sur `visibilitychange`, 0 % GPU/batterie en arrière-plan).
  - `content-visibility: auto` sur les grandes grilles (43 matières, 98 articles, 79 succès) et retrait des `backdrop-filter` coûteux sur les cartes défilantes mobiles (`≤ 768px`).
  - `touch-action: manipulation`, `min-height: 100dvh`, safe-area iOS/Android, réduction progressive des étoiles/nuages (22/2 sur `≤ 480px`), respect de `navigator.connection.saveData` & `prefers-reduced-motion` et `audioEl.preload = 'none'` sur mobile.
- **Tri & allègement des fichiers (~902 Ko libérés) :** suppression de `backup-avant-php.zip` (549 Ko), `.DS_Store` (6 Ko), `PressStart2P-*` inutilisés (153 Ko), doublons `Silkscreen-*.ttf` (63 Ko), ancien `test.html` redondant (72,5 Ko) et minification XML validée des 71 SVG (58,6 Ko).
- **Guide de reprise externe :** ajout de [`docs/REPRISE_ET_DEPLOIEMENT.md`](docs/REPRISE_ET_DEPLOIEMENT.md) pour permettre à toute personne externe de déployer, maintenir et faire évoluer le projet en autonomie.

### Documentation, Analyse & Commentaires complets
- **Uniformisation globale sur `v2.1.2`** across PHP (`EQ_VERSION`, pieds de page), PWA (`eduquest-cache-v2.1.2`), `package.json`, `robots.txt`, `sitemap.xml`, `llms.txt` et `creation_tables.txt`.
- **Documentation complète mise à jour et enrichie :**
  - Création de [`docs/SECURITE.md`](docs/SECURITE.md), [`docs/ANALYSE_TECHNIQUE.md`](docs/ANALYSE_TECHNIQUE.md) et `CHANGELOG.md`.
  - Refonte complète de [`README.md`](README.md), [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md), [`docs/BACKEND_PHP_MYSQL.md`](docs/BACKEND_PHP_MYSQL.md), [`docs/API_PERSISTENCE.md`](docs/API_PERSISTENCE.md), [`docs/GUIDE_CONTRIBUTION.md`](docs/GUIDE_CONTRIBUTION.md) et [`llms.txt`](llms.txt).
  - Mise à jour de `legal.php` pour refléter fidèlement les deux modes (PHP/MySQL et repli local hors-ligne).
- **Couverture complète en commentaires (PHPDoc / JSDoc / CSS / Tests) :** ajout et uniformisation des en-têtes, bannières de sections et docblocks sur l'ensemble des 22 fichiers PHP, 18 modules JS, 4 feuilles CSS, `test.html` et 18 fichiers de tests.
- **`package.json` :** ajout de `js/core/skills-summary.js` dans `npm run check` et ajout du script `npm run check:all`.

### Corrections de bugs, synchronisation & responsive multi-appareils (19 correctifs)
- **Options & Thèmes (`js/app.js`, `index.php`) :** correction des icônes `'volume'` → `'volumeOn'`/`'volumeLow'`, préservation de la couleur `--c-gold` d'un thème boutique lorsque `uiPreset === 'default'`, ajout de `id="optionsNiveauHint"` sur `index.php` et soumission clavier (`Entrée`) sur les champs de connexion/inscription.
- **Synchronisation Carte ↔ Dashboard (`js/app.js`, `js/db.js`, `js/core/audio-manager.js`) :** rafraîchissement immédiat de `carteSubject` lors d'un changement de classe/filière depuis `map.php`, synchronisation par classe de la progression et de `dash_equippedTitle`, alignement de `resetProgress` local sur `eq_reset_progress()` PHP, et synchronisation du bouton audio flottant avec `#musiqueActive`.
- **Admin & Anti-triche (`js/admin.js`, `includes/state.php`) :** correction des aperçus d'icônes matière `media.php?id=…` (suppression du préfixe `'Image/ile/'`), ajout de l'avatar gratuit `'david-martinez'` dans `EQ_FREE_STARTER_ITEMS`.
- **Responsive `320px → 1440px+` (`css/style.css`, `css/global.css`, `css/admin.css`, `js/quiz-engine.js`, `js/core/skills-summary.js`) :** grille CSS 2 colonnes `.dash-vf-row` pour Vrai/Faux, `flex-wrap: wrap` sur `.dash-tabs` et `.adm-top-right`, règles dédiées `≤ 420px` (`.map-header`, `.dash-bottom-nav`, `.dash-skills-*`), élargissement du radar SVG (`viewBox="0 0 360 286"`), styles `.audio-toggle-fab` dans `admin.css`, `forwards` sur le `fadeOut` des notifications et `z-index: 500` sur `.admin-panel-link`.
- **CSP, SEO & PWA (`includes/bootstrap.php`, `robots.txt`, `manifest.webmanifest`, `service-worker.js`) :** ajout de `worker-src 'self'; manifest-src 'self';`, blocage de `/api/`, `/includes/`, `/outils/` et `/media.php` dans `robots.txt`, mise à jour du manifeste (`43 matières officielles`) et nouvelle suite de 11 tests `tests/audit-fixes.test.js` (total **156 tests**).

---

## [2.1.0] — 2026-11-26

### Synthèse de niveau & Bilan des compétences
- Ajout du moteur UMD **`js/core/skills-summary.js`** (`SkillsSummary`) et de son onglet dédié dans `dashboard.php` : 6 rangs progressifs, 5 piliers pondérés, diagramme radar SVG natif, points forts, axes de progrès prioritaires, conseil actionnable et rapport texte copiable (+ suite `tests/skills-summary.test.js`).

### Environnement de travail PHP local (VS Code + XAMPP)
- Ajout de `.vscode/settings.json`, `.vscode/tasks.json`, `.vscode/launch.json`, `.vscode/extensions.json` et du routeur sécurisé `outils/dev-router.php` (reproduisant `.htaccess` sous `php -S`).

### Durcissement de sécurité & corrections UI titres longs
- **Correction 100 % serveur (`api/quiz.php`, `includes/questions.php`) :** les bonnes réponses de `questions_bank` ne sont plus envoyées au navigateur.
- **Proxy Multi-IA serveur anti-SSRF (`api/ai.php`) :** isolation des clés API/webhooks côté serveur, blocage des IP privées/locales/métadonnées cloud et coffre-fort de réponses en session (`$_SESSION['ai_pending']`).
- **Anti-triche & En-têtes durcis (`includes/state.php`, `includes/bootstrap.php`, `api/upload.php`, `media.php`, `service-worker.js`, `.htaccess`) :** plafonds XP/pièces/boosters/séries/progression, double contrôle MIME + ré-encodage GD, CSP stricte, protection XSS et non-cachage des pages authentifiées (+ suite `tests/security-hardening-and-ui.test.js`).
- **UI anti-débordement :** correction des débordements provoqués par les titres longs sur l'ensemble des pages.

---

## [2.0.0] — 2026-11-25

- Migration complète vers **PHP 8 + MySQL** (`includes/`, `api/auth.php`, `api/members.php`, `api/sync.php`, `api/upload.php`, `media.php`, `js/server-sync.js`, `creation_tables.txt`, `outils/diagnostic.php`, déploiement CI/CD AlwaysData).
- Intégration des tables n8n (`questions_bank`, `profils`, `questions_historique`, `kv_counters`).

---

## [1.30.0] — Versions front-end & contenus pédagogiques

- 9 classes (`6e → BTS 2`), 18 filières officielles filtrées par niveau, 43 matières illustrées 100 % SVG (dont Allemand), 98 articles boutique, 27 avatars SVG, 16 thèmes visuels, 79 succès, 5 boosters, moteur adaptatif 240 signatures, page `credits.php` et sécurité locale PBKDF2-SHA256 / PIN / journal d'audit.
