# Architecture Technique — EDUQUEST v3.3.0

## 1. Vue d'ensemble

EDUQUEST est une application web éducative **SQL-First (PHP ≥ 8.1 / MySQL ou MariaDB prioritaire + mode secours JS PWA)** sans framework ni dépendance runtime externe.

- **Priorité #1 — Base MySQL (`includes/`, `api/`, `sql/schema.sql`, `outils/migrate.php`) :** dès que MySQL répond (`dbMode === 'sql'`), toutes les données dynamiques (comptes, niveaux, filières, matières, banque de questions `questions_bank`, paramètres site & n8n, journaux `logs_connexion` / `logs_audit`, rapports CSP `csp_rapports`, sessions `sessions_appareils`, progression, boutique, médias, classes, invitations, missions, messages enseignants, signalements, événements) sont servies depuis SQL (**32 tables, 0 vue**) et pilotables depuis `admin.php`.
- **Mode secours JS (`js/`, `service-worker.js`) :** les fichiers JS statiques (`js/core/curriculum.js`, `js/question-bank.js`, `js/admin-store.js`) et `localStorage` ne servent qu'en **repli transparent** si la base SQL est inaccessible. En mode SQL, le serveur écrase toute donnée globale locale obsolète.
- **Persistance Push-Safe :** les tables de catalogue et de configuration portent `modifie_par_admin` et/ou `supprime` (soft-delete). Les déploiements Git / AlwaysData exécutent `outils/migrate.php` (additif uniquement : `CREATE TABLE IF NOT EXISTS`, `ALTER TABLE`, `INSERT IGNORE`) sans jamais écraser un réglage modifié sur le panneau admin.
- **IA 100 % n8n :** `includes/n8n-client.php` + `api/ai.php` + `api/questions.php` dialoguent avec un workflow **n8n** (en-tête secret configurable `X-N8N-Token`, anti-SSRF strict) et persistent automatiquement les questions générées dans `questions_bank` (déduplication SHA-1 via `question_hash`).

```text
┌─────────────────────────────────────────────────────────────────────────┐
│                       Pages PHP (HTML5 + CSS3)                          │
│ index · dashboard · map · admin · prof · credits · legal (.php)         │
└───────────────┬─────────────────────────────────────────┬───────────────┘
                │                                         │
        ┌───────▼────────┐                       ┌────────▼────────┐
        │ Backend PHP ≥8.1                       │  Front-end ES6  │
        │ includes/*(18) │◀──── POST + CSRF ────▶│  server-sync.js │
        │ api/* (18)     │     (JSON / Media)    │  app.js / admin │
        │ MySQL (32 tab.)│                       │  js/admin/*(14) │
        └────────────────┘                       └────────┬────────┘
             ┌──────────────────────────────┬─────────────┴─────────────┐
             ▼                              ▼                           ▼
     ┌───────────────┐            ┌──────────────────┐         ┌─────────────────┐
     │  Moteur Core  │            │ Fonctionnalités  │         │   Persistance   │
     │ EduIcons      │            │ DailyQuests      │         │ DB (SQL / local)│
     │ GameRules     │            │ QuizEngine       │         │ AdminStore      │
     │ QuizSession   │            │ QuestionBank     │         │ EduCookies      │
     │ AdaptiveEngine│            │ AiProvider       │         │ ServiceWorker   │
     │ QuizTimer     │            └──────────────────┘         └─────────────────┘
     │ AudioManager  │
     │ SkillsSummary │
     └───────────────┘
```

---

## 2. Arborescence complète du projet

```text
eduquest/
├── index.php                    # Accueil, modale Options unifiée, Connexion / Inscription & Quitter
├── dashboard.php                # Tableau de bord : classe/filière, Bilan & Compétences, missions, 47 matières, boutique (98), succès (79)
├── map.php                      # Carte d'aventure (niveaux 1 → 100), personnage, Options sur place, expulsion hors programme & quiz
├── credits.php                  # Page des 7 créateurs (synchronisée avec AdminStore + media.php, sans lien admin)
├── admin.php                    # Console d'administration sécurisée (14 modules js/admin/*)
├── prof.php                     # Espace Enseignant (classes, suivi élèves, missions, messages, questions) — voir docs/ESPACE_ENSEIGNANT.md
├── legal.php                    # Mentions légales (LCEN), confidentialité RGPD (PHP/MySQL & local) et cookies CNIL
├── media.php                    # Service sécurisé d'images SQL (liste blanche MIME, contrôle portail/session, CSP sandbox, cache immutable)
├── service-worker.js            # PWA hors-ligne sécurisé (19 URLs précachées + Cache-First runtime médias, 0 fuite privée/CSRF)
├── manifest.webmanifest         # Manifeste PWA (47 matières officielles, logo SVG)
├── robots.txt                   # Directives robots (exclut /admin.php, /api/, /includes/, /outils/, /media.php…)
├── sitemap.php                  # Plan du site public, servi sous /sitemap.xml (URLs absolues)
├── llms.txt                     # Documentation normalisée llmstxt.org
├── package.json                 # Scripts npm test, check, check:js, check:php et check:all
├── .htaccess                    # Sécurité Apache, compression Brotli/Gzip, cache statique, blocage fichiers sensibles
├── sql/                         # Schéma SQL canonique (interdit depuis le web via sql/.htaccess)
│   ├── schema.sql               # 32 tables actives (0 vue) + colonnes push-safe & index anti-brute-force
│   └── .htaccess                # Deny from all / Require all denied
├── storage/                     # Stockage serveur interne (interdit depuis le web via storage/.htaccess)
│   ├── logs/                    # Repli auth-fallback.log si MySQL est indisponible
│   └── .htaccess                # Deny from all / Require all denied
├── .vscode/                     # Configuration prête à l'emploi (PHP 8.2 XAMPP, tasks, launch Chrome/Edge/Xdebug, extensions)
├── .github/workflows/deploy.yml # CI/CD SSH vers AlwaysData + config.local.json + outils/migrate.php + diagnostic CLI
├── includes/                    # 10 bibliothèques serveur PHP + config.local.example.php (interdites depuis le web)
│   ├── config.php               # Résolution config (défauts → env AlwaysData → config.local.json → config.local.php)
│   ├── config.local.example.php # Modèle de configuration locale
│   ├── db.php                   # Connexion PDO MySQL, eq_query(), eq_db_health(), eq_upsert(), eq_sql_ident(), kv_counters
│   ├── accounts.php             # Création de compte, bcrypt, anti-énumération temporelle
│   ├── bootstrap.php            # Session EDUQUESTSID + EDUQUEST_REM HMAC, EQ_VERSION='3.2.0', CSRF 256 bits, CSP/HSTS, eq_csv_cell(), eq_head_bridge()
│   ├── catalog.php              # CRUD SQL-first & push-safe (niveaux, filières, matières, succès, règles, événements, site, IA/n8n)
│   ├── gate.php                 # Portail d'accès privé (site_gate) : configuration, jeton de session et contrôle d'accès
│   ├── n8n-client.php           # Client HTTP cURL anti-SSRF pour webhooks n8n (unitaire/lot/validation) + OpenAI/Gemini
│   ├── security-log.php         # Journaux logs_connexion / logs_audit, détection brute-force, déblocage & purge
│   ├── state.php                # Correspondance clés localStorage ⇄ tables SQL + helpers stdClass + anti-triche
│   └── questions.php            # CRUD questions_bank, déduplication SHA-1 (question_hash), normalisation 6 types & correction serveur
├── api/                         # 16 routes JSON / multipart (POST + Origin + CSRF via eq_api_init, sauf session.php GET/POST)
│   ├── ai.php                   # Proxy serveur 100 % n8n / Multi-IA (fetch, validate, test) + auto-persistance SQL
│   ├── analytics.php            # Suivi pédagogique & statistiques par classe/filière (summary, export_csv)
│   ├── auth.php                 # login, register, logout, lock_admin, unlock_admin, ping_admin, me, profile, verify_pin
│   ├── catalog.php              # API admin/enseignant catalogue SQL, site/IA, corbeille/snapshot, événements, status & run_migrations
│   ├── assignments.php          # Missions & devoirs prof → élèves (list, create, update, delete, progress) + my_assignments / claim_reward côté élève
│   ├── classes.php              # API classes/groupes & codes d'invitation (élève : my_classes, join, leave ; personnel : list, create, update, archive, duplicate, membres, transfert, regen_code, delete)
│   ├── gate.php                 # Portail d'accès privé (status, unlock, lock_session, toggle, save, revoke)
│   ├── logs.php                 # API admin logs_connexion / logs_audit, alertes brute-force, déblocage, purge & export CSV
│   ├── members.php              # Gestion comptes, get_game_data/save_game_data, suspension, reset MDP & promote_batch
│   ├── questions.php            # API admin/enseignant CRUD questions_bank, génération n8n, import/export & signalements
│   ├── quiz.php                 # Liste questions SQL actives (list), correction serveur (check) & signalements (report_question)
│   ├── session.php              # Reprise silencieuse (GET) de session via EDUQUEST_REM et rafraîchissement CSRF
│   ├── sync.php                 # Enregistrement transactionnel des changements localStorage → MySQL
│   ├── teacher.php              # Espace Enseignant : vue d'ensemble, tableau de classe, fiche élève, coups de pouce, carnet privé, comptes, CSV
│   ├── teacher-messages.php     # Annonces & messages prof (list, send, toggle_pin, delete) + inbox / mark_read côté élève
│   └── upload.php               # Upload sécurisé d'images admin (MIME + getimagesizefromstring + GD → table medias)
├── outils/                      # Scripts dev / CLI (interdits depuis le web)
│   ├── dev-router.php           # Routeur de sécurité pour `php -S 127.0.0.1:8000` (miroir de .htaccess)
│   ├── migrate.php              # Migration SQL idempotente push-safe (CLI & admin)
│   └── diagnostic.php           # Diagnostic CLI complet (PHP >= 8.1, config, PDO, 32 tables, comptes admin)
├── css/
│   ├── global.css               # Design system Astral & Or, 16 thèmes CSS, icônes .eq-icon, accessibilité, notifications
│   ├── style.css                # Dashboard, Bilan & Compétences, carte, 27 avatars SVG, quiz (grille VF), responsive 320px+
│   ├── quests.css               # Missions quotidiennes compactes & repliables, anneau SVG, confettis Canvas
│   ├── admin.css                # Panneau admin, legal.php, credits.php & bouton flottant .audio-toggle-fab
│   └── prof.css                 # Espace Enseignant (cartes de classes, matrice, tiroir Fiche Élève, projection QR)
├── js/
│   ├── server-sync.js           # Pont SQL-First (dbMode, catalog, postApi(), priorité SQL sur localStorage)
│   ├── app.js                   # Contrôleur principal (questions SQL en priorité #1 + mode sqlOnlyQuestions)
│   ├── db.js                    # Persistance cloisonnée par compte, pont API PHP & sécurité admin locale
│   ├── quiz-engine.js           # Rendu & notation des 6 types de quiz (Levenshtein, grille VF, drag & drop réversible)
│   ├── question-bank.js         # Banque de secours JS (47 matières + générateurs procéduraux si SQL absent/complément)
│   ├── admin-store.js           # Catalogue unifié SQL-First (mode secours JS si SQL absent, masquage secrets n8n)
│   ├── admin.js                 # Console d'administration principale (16 rubriques, 5 domaines, badge SQL/Secours, config n8n)
│   ├── ai-provider.js           # Orchestrateur n8n / Multi-IA (proxy serveur api/ai.php, repli local hors-ligne)
│   ├── cookies.js               # Bandeau de consentement RGPD/CNIL réouvrable sur place (12 mois)
│   ├── admin/                   # 8 modules admin chargés par admin.php
│   │   ├── analytics-panel.js   # Onglet Suivi & Stats (KPIs, questions difficiles, export CSV)
│   │   ├── classes-panel.js     # Onglet Classes & Profs (toutes les classes, réaffectation des profs, supervision missions & annonces)
│   │   ├── events-panel.js      # Onglet Événements planifiés (multiplicateurs XP/pièces datés)
│   │   ├── js-sql-importer.js   # Convertisseur / importateur des données JS de secours vers SQL
│   │   ├── logs-panel.js        # Onglet Logs & Sécurité (alertes brute-force, filtres, déblocage, CSV, purge)
│   │   ├── member-data-modal.js # Modale d'édition complète de progression & suivi d'un compte
│   │   ├── questions-panel.js   # Onglet Banque SQL & n8n (CRUD 6 types, génération n8n → SQL, import/export, signalements)
│   │   └── system-panel.js      # Helper factorisé EduAdminApi + onglet Système & SQL (santé, push-safe, migrations, corbeille/snapshot)
│   ├── core/
│   │   ├── icons.js             # Bibliothèque vectorielle EduIcons (icônes SVG duotones Astral & Or)
│   │   ├── curriculum.js        # Référentiel pédagogique de secours (niveaux, filières, règles matières)
│   │   ├── question-expander.js # Extension procédurale déterministe des questions de secours
│   │   ├── audio-manager.js     # Audio global continu inter-pages, coupure manuelle synchronisée & SFX Web Audio
│   │   ├── quiz-timer.js        # Chronomètre temps réel (Date.now) avec cache DOM sur tous les exercices
│   │   ├── adaptive-engine.js   # Moteur adaptatif anti-répétition (240 signatures FIFO, paliers)
│   │   ├── game-rules.js        # Règles pures partagées (étoiles, 5 boosters, combos, récompenses)
│   │   ├── quiz-session.js      # Pipeline unifié de soumission, anti-double clic & consommation boosters
│   │   └── skills-summary.js    # Moteur pur de synthèse de niveau & compétences + radar SVG 5 piliers
│   ├── features/
│   │   ├── daily-quests.js      # Missions quotidiennes déterministes (Mulberry32 + Fisher-Yates, minuit)
│   │   └── teacher-hub.js       # Espace Classe élève sur dashboard.php (missions des profs, messages & annonces)
│   └── prof/                    # 9 modules de l'Espace Enseignant chargés par prof.php
│       ├── prof-api.js          # Client API CSRF, utilitaires & référentiels
│       ├── prof-app.js          # Coquille, connexion, navigation & liens profonds
│       ├── classes-view.js      # Cartes de classes, formulaire & projection QR
│       ├── class-detail-view.js # Tableau de bord d'une classe (élèves, matrice, questions ratées, classement)
│       ├── student-drawer.js    # Fiche Élève (progression, difficultés, coups de pouce, carnet, aide compte)
│       ├── assignments-view.js  # Missions & devoirs
│       ├── messages-view.js     # Annonces & messages
│       ├── questions-view.js    # Questions SQL & signalements
│       └── qr-svg.js            # Générateur QR Code SVG local
├── fonts/, Image/, Musique/     # Polices locales, 47 îles SVG, 27 avatars SVG, logo SVG, photos équipe, 6 MP3
├── docs/                        # 8 guides techniques & reprise externe
└── tests/                       # 28 suites *.test.js + check-project.js + test-helper.js
```

---

## 3. Modules Core UMD & Fonctionnalités majeures

Les modules `js/core/*`, `js/features/daily-quests.js`, `js/db.js`, `js/question-bank.js`, `js/quiz-engine.js`, `js/admin-store.js`, `js/ai-provider.js` et `js/cookies.js` exposent un format UMD compatible navigateur (`window.*`) et Node.js (`module.exports`) pour permettre l'exécution des **28 suites de tests automatisés** sans navigateur.

### `js/core/skills-summary.js` — Synthèse de niveau & Bilan des compétences (`SkillsSummary`)
- **Calcul pur (`SkillsSummary.compute(input)`)** dérivé des données réelles de progression, étoiles, historique adaptatif, XP, séries/combos, quêtes et badges :
  - **Niveau joueur :** `floor(xp / 100) + 1` et progression vers le niveau suivant.
  - **5 Piliers (`0..100`) & pondération du score global (`globalMasteryPct`) :**
    - `Progression` (**25 %**) : niveaux validés rapportés à l'objectif réaliste de la filière.
    - `Précision` (**25 %**) : 55 % qualité d'étoiles + 45 % taux de réussite adaptatif récent (ou qualité d'étoiles seule si < 3 réponses adaptatives).
    - `Maîtrise` (**20 %**) : 55 % taux de sans-faute 3★ + 25 % succès de la filière + 20 % matières en palier Approfondissement.
    - `Polyvalence` (**15 %**) : couverture des matières du programme (+ 25 % bonus spécialités).
    - `Régularité` (**15 %**) : 45 % record de série (`/12`) + 35 % combo max (`/10`) + 20 % quêtes du jour.
  - **6 Rangs progressifs (`RANKS`) :** *Apprenti Explorateur* (0 % / Niv. 1) → *Éclaireur Curieux* (15 % / Niv. 2) → *Disciple Assidu* (32 % / Niv. 4) → *Stratège Confirmé* (52 % / Niv. 7) → *Érudit Astral* (72 % / Niv. 12) → *Maître du Savoir* (88 % / Niv. 18).
  - **Diagnostic pédagogique :** statuts par matière (*À découvrir*, *À consolider*, *En progrès*, *Maîtrisé*, *Expert*), Top 3 points forts, Top 3 axes prioritaires et conseil `nextAction`.
- **Rendu & Export :** `renderRadarSvg(pillars)` génère un diagramme radar pentagonal SVG natif (`viewBox="0 0 360 286"`) accessible et responsive ; `formatPlainTextReport(summary, meta)` produit un bilan texte copiable.

### `js/core/icons.js` — Icônes SVG (`EduIcons`)
- 70+ icônes vectorielles duotones (`viewBox="0 0 24 24"`) dans la palette *Astral & Or*.
- API : `svg(name, opts)`, `fromEmoji(emoji, opts)`, `stars(earned, total, opts)`, `stripLeadingEmoji(text)`, `iconFromLabel(text, fallback, opts)`.

### `js/admin-store.js` — Référentiel pédagogique & Boutique
- **9 niveaux** (`6eme` → `bts2`, 3 cycles : Collège, Lycée, BTS), **19 filières** avec `allowedNiveaux` stricts (`getFilieresForNiveau`, `resolveFiliereForNiveau`), **47 matières officielles** (`SUBJECT_DEFAULT_RULES`, `isSubjectAllowedForNiveau`, `isSubjectSpecialtyForFiliere`), **98 articles boutique** (dont 4 gratuits d'origine alignés sur `EQ_FREE_STARTER_ITEMS` côté PHP), **79 succès** (`isBadgeRelevantFor`), **9 quêtes** et **7 créateurs**.

### `js/core/adaptive-engine.js` & `js/question-bank.js` — Anti-répétition & Génération
- Mémoire FIFO de **240 signatures** par `(matière, classe)` (`MAX_SEEN_SIGNATURES = 240`), paliers dynamiques (`remediation` / `standard` / `approfondissement`) et reset sur question différente après échec.
- `QuestionBank.extend()` génère des variantes paresseuses (*lazy getter*) jusqu'au niveau 100 sans jamais mélanger les cycles Collège et Lycée/BTS.

### `js/core/game-rules.js`, `quiz-session.js`, `quiz-timer.js` & `audio-manager.js`
- Règles pures des étoiles, des 5 boosters (`boost-xp`, `boost-shield`, `boost-coins`, `boost-time`, `boost-combo`) et du multiplicateur Combo (`x1.0 → x2.5`).
- `QuizTimer` fondé sur `Date.now()` avec cache DOM ; `AudioManager` continu inter-pages avec synchronisation de coupure manuelle (`#musiqueActive` ↔ `.audio-toggle-fab`).

---

## 4. Flux de validation d'un quiz (Local & Serveur)

```text
Ouverture d'un niveau (dashboard.php ou map.php)
         │
         ├── Si modeChrono + boost-time en stock → +15 s (Sablier Temporel)
         ▼
L'élève soumet sa réponse
         │
         ├── Question SQL (`bankId`) ──▶ POST api/quiz.php { action: 'check' } ──▶ Correction serveur
         ├── Question IA (`aiQuestionId`) ──▶ POST api/ai.php { action: 'validate' } ──▶ Coffre-fort session
         └── Question locale / procédurale ──▶ QuizEngine.grade(question, rawAnswer)
         │
         ▼
QuizSession.submit(attempt, rawAnswer, ctx)
    ├── Anti-double soumission (checking = true)
    ├── Erreur :
    │     ├── Bouclier d'Étoile (boost-shield) absorbe la 1re erreur
    │     ├── Sinon, Flamme Éternelle (boost-combo) préserve série/combo (> 0)
    │     └── Persistance anti-triche (DB.recordLevelFailure) & palier AdaptiveEngine
    └── Succès :
          ├── DB.recordCorrectAnswer() (⚡ Combo) & DB.recordLevelVictory() (🔥 Série)
          ├── Consommation boost-xp / boost-coins & GameRules.computeLevelRewards()
          ├── Sauvegarde progression par classe (synchronisée dashboard ↔ map ↔ api/sync.php)
          ├── Recalcul temps réel du Bilan & Compétences (SkillsSummary), Quêtes & 79 Succès
          └── Célébration Confettis Canvas (respecte Particules / Animations / Mode Éco)
```

📘 Voir aussi : [BACKEND_PHP_MYSQL.md](BACKEND_PHP_MYSQL.md), [SECURITE.md](SECURITE.md), [API_PERSISTENCE.md](API_PERSISTENCE.md) et [ANALYSE_TECHNIQUE.md](ANALYSE_TECHNIQUE.md).
