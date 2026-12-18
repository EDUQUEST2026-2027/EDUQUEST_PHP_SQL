# EDUQUEST — Révision gamifiée (Collège, Lycée & BTS · v3.4.0 — PHP ≥ 8.1 & MySQL Prioritaire + n8n)

Application web française open source d'apprentissage et de révision sous forme d'aventure spatiale et ludique : l'élève choisit sa **classe** (`6e → Terminale`, `BTS 1 & 2`) et, dès le lycée, sa **filière** parmi **19 voies officielles filtrées par niveau** (6 en 2nde, 15 en 1ère/Terminale, 4 en BTS 1 & 2), explore **47 îles du savoir** conformes aux programmes officiels (dont **Allemand** de la 6e au BTS 2), répond à **6 formats de quiz interactifs**, suit sa **synthèse de niveau & compétences (radar à 5 piliers)**, accomplit des missions quotidiennes, gagne de l'XP, des pièces et **79 succès**, et personnalise son avatar dans une boutique de **98 articles** (100 % icônes & illustrations **SVG** sur thème unifié *Astral & Or*).

**Version 3.4.0 (version de clôture, 18/12/2026) : accord parental à l'inscription, relecture des questions par échantillon, sauvegarde quotidienne, image de partage, fiche élève filtrée par niveau, CSP sans `'unsafe-inline'`.** **Version 3.3.0 : matières alignées sur les programmes officiels 2026 (SNT, Enseignement scientifique, EPS, LCA ; Technologie retirée de la 6e), droits et limites de l'Espace Enseignant réglables depuis l'admin, sauvegarde SQL automatique avant chaque déploiement, 2FA admin (TOTP), contrôle qualité & chapitres des questions, durcissements sécurité & RGPD (invitations de classe, sessions révocables, export/suppression de compte, CSP en observation).** **Version 3.2.0 : nouvel Espace Enseignant (`prof.php`) avec gestion des classes, suivi individuel, missions & devoirs et annonces, en plus de l'architecture SQL-First (MySQL/MariaDB prioritaire, JS en mode secours uniquement), sessions persistantes 30 jours (`EDUQUESTSID` + `sessions_appareils` / cookie `EDUQUEST_REM`) + verrouillage isolé du panneau admin, RBAC Enseignant, classes réelles, suivi pédagogique, événements planifiés, IA 100 % n8n et pilotage intégral depuis le panneau admin.** Les comptes, classes, invitations, missions et messages enseignants, signalements, événements, niveaux, filières, matières, questions (`questions_bank`), réglages site & IA/n8n, journaux connexions/brute-force (`logs_connexion`), journal d'audit (`logs_audit`), rapports CSP (`csp_rapports`), progression, quêtes, inventaire et médias sont stockés dans **MySQL / MariaDB** (**32 tables, 0 vue**, [`sql/schema.sql`](sql/schema.sql)). Les fichiers JS statiques ne servent qu'en **mode secours** si SQL est inaccessible. Toute modification effectuée sur `admin.php` est protégée (`modifie_par_admin = 1` / `supprime = 1`) contre les futurs `git push` et migrations.

---

## 📚 Documentation du projet

| Document | Contenu |
|---|---|
| [docs/REPRISE_ET_DEPLOIEMENT.md](docs/REPRISE_ET_DEPLOIEMENT.md) | **Guide de reprise externe & mise en production** : prérequis serveur, déploiement AlwaysData/manuel, checklist pré-prod, optimisation disque/musiques et carte de maintenance |
| [docs/ESPACE_ENSEIGNANT.md](docs/ESPACE_ENSEIGNANT.md) | **Espace Enseignant** (`prof.php`) : accès et rôles, classes, fiche élève, coups de pouce, missions, messages, API, 6 tables et cloisonnement |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | Architecture SQL-First + mode secours JS, arborescence v3.3, modules UMD, modules admin et enseignant, flux de quiz |
| [docs/BACKEND_PHP_MYSQL.md](docs/BACKEND_PHP_MYSQL.md) | Serveur PHP ≥ 8.1, schéma SQL (32 tables, 0 vue dans `sql/schema.sql`), 18 routes API, contrat n8n, AlwaysData & XAMPP |
| [docs/SECURITE.md](docs/SECURITE.md) | Modèle de menace, sessions révocables vs verrou admin, 2FA TOTP, RBAC, RGPD, `logs_connexion`, proxy n8n anti-SSRF, CSRF, CSP/HSTS & PIN |
| [docs/API_PERSISTENCE.md](docs/API_PERSISTENCE.md) | Priorité SQL sur `localStorage`, reprise silencieuse 419, protection push-safe (`modifie_par_admin`/`supprime`) & `AdminStore` |
| [docs/ANALYSE_TECHNIQUE.md](docs/ANALYSE_TECHNIQUE.md) | Analyse technique complète du dépôt : métriques, algorithmes (SkillsSummary, AdaptiveEngine, QuestionBank), responsive & QA |
| [docs/GUIDE_CONTRIBUTION.md](docs/GUIDE_CONTRIBUTION.md) | Installation locale (VS Code + XAMPP), tests, ajout de questions/matières, standards PHPDoc/JSDoc, règle du numéro de version |
| [CHANGELOG.md](CHANGELOG.md) | Historique détaillé des versions jusqu'à `v3.4.0` |

---

## 🚀 Mise en ligne & Démarrage rapide

### A. En local (VS Code + XAMPP / WAMP / MAMP)
L'espace de travail est déjà préconfiguré dans `.vscode/` (`settings.json`, `tasks.json`, `launch.json`, `extensions.json`) :
1. Démarrer MySQL (tâche VS Code **`MySQL : Démarrer XAMPP MySQL`** ou panneau XAMPP), créer une base `eduquest` dans phpMyAdmin puis exécuter [`sql/schema.sql`](sql/schema.sql), ou lancer `php outils/migrate.php`.
2. Copier `includes/config.local.example.php` en `includes/config.local.php` et renseigner vos identifiants MySQL (ou garder les valeurs par défaut XAMPP `127.0.0.1` / `root` / mot de passe vide).
3. Lancer le serveur PHP local sécurisé avec **`Ctrl+Shift+B`** (`PHP : Démarrer le serveur local` → `php -S 127.0.0.1:8000 outils/dev-router.php`) ou via **F5** (*EDUQUEST : Ouvrir le site PHP*).
4. Vérifier la liaison base de données en ligne de commande : `php outils/diagnostic.php`.

> Sans base de données active, le site bascule automatiquement en **mode secours JS** (`localStorage` + PWA). Dès que MySQL répond (`🟢 SQL Prioritaire`), toutes les données proviennent de SQL.

### B. En production (GitHub → AlwaysData)
1. **Secrets GitHub** (*Settings → Secrets and variables → Actions*) : `ALWAYSDATA_HOST`, `ALWAYSDATA_USER`, `ALWAYSDATA_SSH_KEY`, `DEPLOY_PATH`, `DB_HOST`, `DB_NAME`, `DB_USER`, `DB_PASSWORD` (`DB_PORT` facultatif).
2. **Push sur `main`** : [`.github/workflows/deploy.yml`](.github/workflows/deploy.yml) déploie le code en SSH, génère `includes/config.local.json` (`umask 077`, ignoré par git), exécute la migration additive push-safe **`php outils/migrate.php`** (qui n'écrase jamais vos modifications admin) puis **`php outils/diagnostic.php`**.
3. **Import initial (si base vide)** : exécuter [`sql/schema.sql`](sql/schema.sql) dans phpMyAdmin, ou cliquer sur **« Migrer / réparer le schéma SQL »** dans `admin.php → Système & SQL`.
4. **Configurer n8n** : dans `admin.php → Réglages → Pool Multi-IA`, renseigner l'URL du webhook **n8n** (génération / validation), l'en-tête secret (défaut `X-N8N-Token`) et le jeton partagé. Tester en 1 clic puis générer des lots de questions directement vers SQL depuis `admin.php → Banque SQL & n8n`.
5. **Créer le premier administrateur** (aucun écran public de création d'admin) en SSH, depuis la racine du site :
   ```bash
   php outils/create-admin.php vous@exemple.fr "Admin"
   ```
   Saisie masquée du mot de passe, haché directement en **bcrypt** (jamais écrit en clair dans la base). Sans SSH, l'ancienne requête `INSERT` avec un mot de passe en clair (fin de `sql/schema.sql`) n'est acceptée que tant qu'aucun administrateur haché n'existe (amorçage) : voir [docs/REPRISE_ET_DEPLOIEMENT.md](docs/REPRISE_ET_DEPLOIEMENT.md).

---

## ✨ Fonctionnalités clés (`v3.4.0`)

- **🎓 Espace Enseignant (`prof.php`) — nouveau en v3.2.0 :**
  - Classes avec code d'invitation, lien direct et **QR Code SVG local** à projeter ; ajout, création, transfert et retrait d'élèves ; archivage et duplication.
  - Tableau de bord de classe (matrice Élèves × Matières, questions les plus ratées, classement), alertes « Élèves à aider » et **Fiche Élève** (progression, difficultés, coups de pouce, carnet privé, mot de passe temporaire).
  - **Missions & Devoirs** avec progression calculée par le serveur et récompense à réclamer, **Annonces & Messages** avec accusés de lecture, côté élève dans `dashboard.php`.
  - Cloisonnement strict : un enseignant ne voit que ses classes et ses élèves. Détails : [docs/ESPACE_ENSEIGNANT.md](docs/ESPACE_ENSEIGNANT.md).

- **🗄️ Architecture SQL-First, Mode Secours JS & Persistance Push-Safe :**
  - Quand MySQL répond (`🟢 SQL Prioritaire`), niveaux, filières, matières, questions, paramètres site et configuration n8n proviennent directement de SQL. Les fichiers JS ne servent qu'en **mode secours** si la BDD est hors-ligne.
  - Les modifications faites sur `admin.php` sont marquées `modifie_par_admin = 1` ou `supprime = 1` : les futurs `git push` et migrations `outils/migrate.php` préservent intégralement les réglages admin.
- **🤖 Connecteur IA 100 % n8n & Auto-persistance SQL (`includes/n8n-client.php`, `api/ai.php`, `api/questions.php`) :**
  - Webhook POST JSON vers **n8n** sécurisé par en-tête secret configurable (`X-N8N-Token` par défaut) et protection anti-SSRF côté serveur (OpenAI-compatible & Gemini également supportés).
  - Auto-enregistrement des questions générées (en quiz live ou par lots de 1 à 20 en admin) dans `questions_bank` avec déduplication SHA-1 (`question_hash`) + mode optionnel **100 % SQL** (`sqlOnlyQuestions`).
- **🛡️ Console Admin Modulaire (14 modules `js/admin/*.js`) & RBAC (`admin` / `enseignant`) :**
  - Navigation latérale par domaines avec recherche instantanée, page d'accueil récapitulative, aperçu Vue Élève, **Suivi & Stats** (`api/analytics.php`), **Classes & Profs** (supervision de toutes les classes, réaffectation des enseignants, missions et annonces, `api/classes.php`), **Événements planifiés**, **Banque SQL & n8n** (CRUD, import/export CSV/JSON, recalcul des chapitres, contrôle qualité, file de signalements élèves), **Logs & Sécurité** (CSP en observation, rétention RGPD, 2FA TOTP), **Système & SQL** (santé 32 tables, sauvegardes SQL, corbeille/restauration, snapshot JSON), **éditeur complet de progression & suivi des comptes** (hors données personnelles) et pilotage de tous les paramètres de jeu, d'économie, de sessions, des droits enseignants et de sécurité.

- **📊 Synthèse de niveau & Bilan des compétences (`js/core/skills-summary.js`) :**
  - Onglet dédié dans le tableau de bord calculant en temps réel le **rang global** (6 paliers d'*Apprenti Explorateur* à *Maître du Savoir*), la **maîtrise globale (`/100 %`)**, les **KPIs clés** et un **diagramme radar SVG à 5 piliers** (*Progression*, *Précision*, *Régularité*, *Polyvalence*, *Maîtrise*).
  - Identification automatique des **points forts** (Top 3), des **axes de progrès prioritaires** (Top 3), d'un **conseil personnalisé actionnable**, du statut de chaque matière (*À découvrir / À consolider / En progrès / Maîtrisé / Expert*) et d'un **rapport texte copiable**.
- **🧭 19 Filières officielles strictement filtrées par niveau & 9 Classes (`6e → BTS 2`) :**
  - **Collège (6e → 3e) :** tronc commun sans filière (Maths, Français, Histoire, Géographie, EMC, Anglais, **Allemand dès la 6e**, Espagnol dès la 5e, SVT, Physique, Chimie, Technologie, Arts & Musique).
  - **2nde (6 voies) :** Voie Générale, STHR, S2TMD, Bac Pro CIEL, Bac Pro MELEC, Bac Pro ASSP.
  - **1ère & Terminale (15 voies) :** Voie Générale, Spécialité NSI, HLP / LLCE, Maths & Sciences, STMG, STI2D, ST2S, STL, STD2A, STHR, STAV, S2TMD, Bac Pro CIEL, Bac Pro MELEC, Bac Pro ASSP.
  - **BTS 1 & BTS 2 (4 voies) :** BTS CIEL, BTS SIO (SLAM / SISR), BTS MCO, BTS CG.
- **🏝️ 47 Îles illustrées 100 % SVG (100 niveaux chacune) :** banques socles + générateurs procéduraux déterministes jusqu'à 100 niveaux + lecture de la table SQL `questions_bank` (n8n).
- **📝 6 Types de questions & Indice pédagogique :** `qcm` (options mélangées), `vrai_faux` (grille 2 colonnes responsive), `reponse_courte` (tolérance Levenshtein UTF-8), `texte_a_trous` (`___`/`[___]`), `texte_a_choix` (menu déroulant `<select>`) et `drag_and_drop` (association réversible).
- **🛍️ Boutique (98 articles), 27 Avatars SVG, 16 Thèmes débloqués dans Options & 5 Boosters actifs :**
  - 24 Auras, 27 Personnages SVG, 26 Titres, 16 Thèmes visuels CSS (`default` offert + 15 déblocables via Boutique) et 5 Potions (`boost-xp`, `boost-shield`, `boost-coins`, `boost-time` +15 s, `boost-combo`).
- **🏆 79 Succès filtrés par filière & Missions quotidiennes déterministes :** PRNG Mulberry32 + Fisher-Yates, renouvellement à minuit, séparation claire **Série de victoires** vs **Énergie Combo (`x1.0 → x2.5`)**.
- **🤖 Moteur adaptatif local & Proxy Multi-IA serveur :** mémoire anti-répétition de 240 signatures FIFO, paliers *Consolidation / Standard / Approfondissement*, proxy serveur anti-SSRF (`api/ai.php`, `includes/n8n-client.php`) pour **n8n**, API OpenAI-compatibles et Google Gemini avec persistance SQL et repli 100 % hors-ligne.
- **🔒 Sécurité durcie & RGPD :**
  - Correction 100 % serveur des questions SQL (`api/quiz.php`) et IA (`api/ai.php`, coffre-fort en session).
  - Garde-fous anti-triche côté serveur sur XP, pièces, boutique, boosters, séries et progression (`includes/state.php`).
  - En-têtes HTTP stricts (CSP, HSTS, `X-Frame-Options: DENY`, `nosniff`, `COOP`), CSRF 256 bits, bcrypt + anti-énumération, rate-limiting, code PIN admin serveur, upload d'images vérifié + ré-encodé GD (`api/upload.php`, `media.php`), et cache PWA sans fuite de session (`service-worker.js`).
- **📱 Responsive intégral (`320px → 1440px+`) & Accessibilité :** modale Options sur place sur toutes les pages, protection anti-débordement des titres longs, grilles adaptatives jusqu'aux très petits smartphones (`≤ 420px`), audio global continu (`AudioManager`) et navigation clavier.

---

## 🗂️ Vue synthétique de l'arborescence

```text
├── index.php, dashboard.php, map.php, credits.php, admin.php, prof.php, legal.php, media.php, questions-data.php, robots.php, sitemap.php
├── service-worker.js, manifest.webmanifest, robots.txt (+ robots.php, sitemap.php), llms.txt
├── .htaccess, .user.ini, package.json, README.md, CHANGELOG.md
├── .vscode/   → settings.json, tasks.json, launch.json, extensions.json
├── sql/       → schema.sql (32 tables, 0 vue), .htaccess
├── storage/   → logs/ (repli auth-fallback.log), .htaccess
├── includes/  → config.php, config.local.example.php, db.php, accounts.php, bootstrap.php, state.php, questions.php, catalog.php, n8n-client.php, security-log.php, gate.php, privacy.php, csp.php, teacher-policy.php, admin-tools.php, backup.php, totp.php, common-passwords.php, version.php
├── api/       → auth.php, members.php, sync.php, quiz.php, ai.php, upload.php, gate.php, questions.php, catalog.php, logs.php, analytics.php, classes.php, session.php, teacher.php, assignments.php, teacher-messages.php, admin-tools.php, csp-report.php
├── outils/    → dev-router.php, diagnostic.php, migrate.php, create-admin.php, sauvegarde.php, audit-curriculum-and-bank.js, optimize-media.ps1
├── css/       → fonts.css, global.css, style.css, quests.css, admin.css, prof.css
├── js/        → server-sync.js, app.js, db.js, quiz-engine.js, question-bank.js, admin.js, admin-store.js, ai-provider.js, cookies.js
│   ├── admin/    → analytics-panel.js, bank-health-panel.js, chapters-recalc.js, classes-panel.js, csp-panel.js, events-panel.js, js-sql-importer.js, logs-panel.js, member-data-modal.js, questions-panel.js, system-panel.js, system-tools-panel.js, teacher-policy-panel.js, totp-panel.js
│   ├── core/     → icons.js, curriculum.js, question-expander.js, audio-manager.js, quiz-timer.js, adaptive-engine.js, game-rules.js, quiz-session.js, skills-summary.js, force-password.js, server-bridge.js
│   ├── features/ → daily-quests.js, forgot-password.js, teacher-hub.js
│   ├── pages/    → credits-page.js, gate-page.js, legal-page.js
│   └── prof/     → prof-api.js, prof-app.js, classes-view.js, class-detail-view.js, student-drawer.js, assignments-view.js, messages-view.js, questions-view.js, qr-svg.js
├── Image/     → logo.svg, ile/ (47 SVG), personnages/ (27 SVG), team/ (photos créateurs)
├── fonts/     → Cinzel, Rajdhani, Silkscreen (.woff2 hébergées localement, RGPD)
├── Musique/   → music1.mp3 … music6.mp3
├── docs/      → REPRISE_ET_DEPLOIEMENT.md, ESPACE_ENSEIGNANT.md, ARCHITECTURE.md, BACKEND_PHP_MYSQL.md, SECURITE.md, API_PERSISTENCE.md, ANALYSE_TECHNIQUE.md, GUIDE_CONTRIBUTION.md
└── tests/     → 34 suites *.test.js + check-project.js + test-helper.js + integration/
```

---

## 🧪 Validation & Tests Automatisés

```bash
# Exécuter toutes les suites de tests unitaires & non-régression (0 dépendance npm)
npm test   # (ou node --test tests/*.test.js ; sous PowerShell : npm.cmd test)

# Contrôle statique global (JS + JSON + PHP si `php` est dans le PATH)
node tests/check-project.js

# Chaîner contrôle statique + tests
npm run check:all

# Migration SQL idempotente push-safe (CLI) & diagnostic serveur
php outils/migrate.php
php outils/diagnostic.php

# Vérifier la syntaxe des 53 fichiers PHP (PHP >= 8.1 requis)
php -l index.php   # ou boucle PowerShell / tâche VS Code « PHP : Vérifier la syntaxe (php -l) »
```

---

## 📜 Licence

Code source : **https://github.com/EDUQUEST2026-2027/EDUQUEST_PHP_SQL**

EDUQUEST est un logiciel libre distribué sous licence **GNU GPL v3 ou ultérieure** (`GPL-3.0-or-later`) — texte complet dans [LICENSE](LICENSE).

Les ressources tierces conservent leur licence propre :
- polices **Silkscreen** et **Press Start 2P** : SIL Open Font License (`fonts/OFL-*.txt`) ;
- musiques (`Musique/`) et photos de l'équipe (`Image/team/`) : propriété de leurs auteurs respectifs.
