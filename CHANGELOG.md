# Journal des modifications (CHANGELOG) — EDUQUEST

Toutes les évolutions notables du projet EDUQUEST sont documentées ici.

---

## [3.1.0] — 2026-12-08

### Sessions persistantes, Sécurité & Gestionnaires de mots de passe
- **Sessions jeu persistantes (`sessions_persistantes`, `includes/bootstrap.php`, `api/auth.php`, `api/session.php`, `js/server-sync.js`) :**
  - Maintien de la connexion jeu pendant **30 jours glissants** (réglable de 1 à 365 j via `sessionDurationDays`) pour les élèves, enseignants et administrateurs via cookie `EDUQUESTSID` étendu + jeton HttpOnly persistant `EDUQUEST_REM` stocké haché en base (`sessions_persistantes`).
  - Reprise silencieuse après veille prolongée / purge `/tmp` (récupération automatique HTTP 419 CSRF via `api/session.php` et mise à jour horaire de `joueurs.derniere_cnx`).
  - Révocation immédiate des jetons persistants lors d'une déconnexion, d'un changement/reset de mot de passe ou d'une suspension.
- **Verrouillage isolé du panneau d'administration :**
  - L'expiration d'inactivité (15 min par défaut, réglable librement `1–240 min` dans **Réglages → Sécurité** avec synchro SQL immédiate) verrouille **uniquement** l'accès au panneau admin (`admin_panel_ok`, `pin_ok`) sans jamais déconnecter l'administrateur du jeu.
  - Nouvelles actions `unlock_admin` (rouvre `admin.php` sans déconnecter du jeu en cas d'échec) et `ping_admin` (aligne le minuteur serveur sur l'activité réelle).
- **Compatibilité gestionnaires de mots de passe (`index.php`, `js/app.js`, `js/admin.js`) :**
  - Conversion de `#panelLogin` et `#panelRegister` en vrais `<form method="post">` avec `<label for>`, `name`, `autocomplete="username"` / `current-password` / `new-password` / `nickname` et boutons `type="submit"`.
  - Isolation (`data-lpignore` / `data-1p-ignore` / `data-bwignore`) des champs non-connexion dans `admin.php` (clés API, n8n, création membre, PIN).

### Gestion pédagogique avancée, RBAC & Console Admin repensée
- **Schéma SQL étendu (`sql/schema.sql`, `creation_tables.txt`, `outils/migrate.php`) :** **25 tables + 4 vues** avec ajout de `sessions_persistantes`, `signalements_questions`, `classes_groupes`, `classes_membres`, `evenements_config`, et colonnes `joueurs.statut`, `motif_suspension`, `doit_changer_mdp`.
- **Console Admin modernisée (`js/admin.js`, `css/admin.css`, 7 modules `js/admin/*.js`) :**
  - Navigation latérale groupée en 5 domaines (16 rubriques) avec recherche instantanée, tiroir responsive tablette/mobile, fil d'Ariane et page d'accueil récapitulative (`home`).
  - **Éditeur complet de progression & suivi des comptes (`api/members.php` `get_game_data` / `save_game_data`) :** modification par onglets de la classe, filière, XP, pièces, score, série/combo, progression 0–100 et étoiles par matière (écritures SQL groupées multi-lignes), paliers adaptatifs, succès, boosters, boutique, quêtes et classes — **sans accès ni modification des données personnelles**.
  - **Pilotage intégral des paramètres :** exposition et branchement PHP/JS de tous les réglages (durée de session, mode Invité, verrou classe/filière élève, signalement questions, code classe, boosters en quiz, explications après réponse, Série/Combo, seuil urgent chrono, longueur min. mdp, essais max connexion, plafonds anti-triche, pièces de départ, XP/niveau, plafond combo, bonus Sablier, nombre/récompenses quêtes).
  - **RBAC Enseignant, Classes réelles, Suivi & Stats, Signalements, Corbeille/Snapshot JSON, Import/Export CSV/JSON et Événements planifiés** (`api/analytics.php`, `api/classes.php`, `api/catalog.php`, `api/questions.php`, `api/quiz.php`).
- **Interface Tablette, Succès & Cache-busting :** mise en page tablette dédiée (`681px–1280px`), refonte de l'affichage des Succès, masquage du bouton `Administration` pour les non-staff sur `index.php`, suppression propre des matières personnalisées et cache-busting automatique `eq_asset()` (`filemtime`) + PWA `v3.0.5`.

---

## [3.0.0] — 2026-12-03

### Architecture SQL-First, Mode Secours JS & Persistance Push-Safe
- **Schéma SQL canonique (`sql/schema.sql` + miroir `creation_tables.txt`) :** 18 tables et 4 vues, incluant les tables structurées `niveaux_config`, `filieres_config`, `matieres_config`, `configuration_site`, `configuration_ia`, `logs_connexion`, `logs_audit` et l'enrichissement de `questions_bank` (`filiere`, `source`, `hash_contenu`, `ordre`, `cree_par`).
- **Protection anti-écrasement (`modifie_par_admin = 1`, `supprime = 1`) & migrations additives (`outils/migrate.php`) :** toute modification ou suppression réalisée sur `admin.php` survit aux futurs `git push` et déploiements AlwaysData (`.github/workflows/deploy.yml` exécute `outils/migrate.php` automatiquement).
- **Priorité stricte SQL #1 (`includes/catalog.php`, `includes/state.php`, `js/server-sync.js`, `js/admin-store.js`, `js/app.js`) :** quand MySQL répond (`dbMode === 'sql'`), catalogue, réglages et questions SQL priment sur le navigateur et les fichiers JS, qui basculent en **mode secours uniquement** si SQL est indisponible. Option **Mode 100 % SQL** (`sqlOnlyQuestions`) ajoutée pour les questions.

### Migration complète Make.com → n8n & Auto-persistance des questions
- **Client serveur `includes/n8n-client.php` & proxy `api/ai.php` :** remplacement complet de Make par **n8n** (`n8n_webhook`, en-tête secret configurable `n8nAuthHeader` / `n8nAuthToken`, défaut `X-N8N-Token`, génération unitaire et par lots 1–20, anti-SSRF strict, alias silencieux de rétrocompatibilité pour d'anciennes entrées `make_webhook`).
- **Lien questions SQL ↔ n8n (`includes/questions.php`, `api/questions.php`, `api/quiz.php`) :** auto-enregistrement dans `questions_bank` avec déduplication SHA-1 (`hash_contenu`), génération en lot n8n → SQL, import depuis la banque JS de secours → SQL et route `api/quiz.php { action: 'list' }`.

### Sécurité, Journaux Anti-Brute-Force & Panneau Admin Modulaire
- **Journaux complets (`includes/security-log.php`, `api/logs.php`, `api/auth.php`, `api/gate.php`) :** journalisation de toutes les tentatives (succès et échecs : élève, admin, PIN, inscription, portail privé, HTTP 429) dans `logs_connexion` (repli `storage/logs/auth-fallback.log`), audit admin dans `logs_audit`, détection d'IPs/e-mails suspects, déblocage 1 clic, purge et export CSV neutralisé contre l'injection de formules.
- **3 nouveaux onglets admin modulaires chargés à la demande (`js/admin/system-panel.js`, `js/admin/questions-panel.js`, `js/admin/logs-panel.js`, `admin.php`, `js/admin.js`) :** helper factorisé `EduAdminApi`, **Banque SQL & n8n** (CRUD 6 types + générateur + import), **Logs & Sécurité** (alertes brute-force + filtres + déblocage + CSV + purge), **Système & SQL** (badge `🟢 SQL Prioritaire` / `🟠 Mode Secours JS`, santé 18 tables, migrations 1 clic, test n8n).
- **Optimisation AlwaysData & PWA (`.htaccess`, `sql/.htaccess`, `storage/.htaccess`, `outils/dev-router.php`, `outils/diagnostic.php`, `service-worker.js`, `package.json`, `llms.txt`) :** cache PWA `eduquest-cache-v3.0.0`, blocage strict des dossiers `sql/` et `storage/`, refonte complète de `llms.txt` et mise à jour de l'ensemble de la documentation.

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
