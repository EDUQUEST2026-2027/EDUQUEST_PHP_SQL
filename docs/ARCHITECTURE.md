# Architecture Technique — EDUQUEST v3.1.0

## 1. Vue d'ensemble

EDUQUEST est une application web éducative **SQL-First (PHP 8 / MySQL prioritaire + mode secours JS PWA)** sans framework ni dépendance runtime externe.

- **Priorité #1 — Base MySQL (`includes/`, `api/`, `sql/schema.sql`, `outils/migrate.php`) :** dès que MySQL répond (`dbMode === 'sql'`), toutes les données dynamiques (comptes, niveaux, filières, matières, banque de questions `questions_bank`, paramètres site & n8n, journaux `logs_connexion` / `logs_audit`, progression, boutique, médias) sont servies depuis SQL et pilotables depuis `admin.php`.
- **Mode secours JS (`js/`, `service-worker.js`) :** les fichiers JS statiques (`js/core/curriculum.js`, `js/question-bank.js`, `js/admin-store.js`) et `localStorage` ne servent qu'en **repli transparent** si la base SQL est inaccessible. En mode SQL, le serveur écrase toute donnée globale locale obsolète.
- **Persistance Push-Safe :** les tables de catalogue et de configuration portent `modifie_par_admin` et `supprime` (soft-delete). Les déploiements Git / AlwaysData exécutent `outils/migrate.php` (additif uniquement : `CREATE TABLE IF NOT EXISTS`, `ALTER TABLE`, `INSERT IGNORE`) sans jamais écraser un réglage modifié sur le panneau admin.
- **IA 100 % n8n :** `includes/n8n-client.php` + `api/ai.php` + `api/questions.php` dialoguent avec un workflow **n8n** (en-tête secret configurable `X-N8N-Token`, anti-SSRF strict) et persistent automatiquement les questions générées dans `questions_bank` (déduplication SHA-1).

```text
┌─────────────────────────────────────────────────────────────────────────┐
│                       Pages PHP (HTML5 + Bootstrap)                     │
│   index.php · dashboard.php · map.php · admin.php · credits.php · legal │
└───────────────┬─────────────────────────────────────────┬───────────────┘
                │                                         │
        ┌───────▼────────┐                       ┌────────▼────────┐
        │ Backend PHP 8  │                       │  Front-end ES6  │
        │ includes/* (9) │◀──── POST + CSRF ────▶│  server-sync.js │
        │ api/* (13)     │     (JSON / Media)    │  app.js / admin │
        │ MySQL (25+4v)  │                       │  js/admin/* (8) │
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
├── dashboard.php                # Tableau de bord : classe/filière, Bilan & Compétences, missions, 43 matières, boutique (98), succès (79)
├── map.php                      # Carte d'aventure (niveaux 1 → 100), personnage, Options sur place, expulsion hors programme & quiz
├── credits.php                  # Page des 7 créateurs (synchronisée avec AdminStore + media.php)
├── admin.php                    # Console d'administration sécurisée (12 onglets, lazy-loading SQL/n8n/Logs/Système)
├── legal.php                    # Mentions légales (LCEN), confidentialité RGPD (PHP/MySQL & local) et cookies CNIL
├── media.php                    # Service sécurisé d'images SQL (liste blanche MIME, CSP sandbox, cache immutable)
├── service-worker.js            # PWA hors-ligne sécurisé (eduquest-cache-v3.0.0, précachage bridé à 6 req., 0 fuite privée/CSRF)
├── manifest.webmanifest         # Manifeste PWA (43 matières officielles, logo SVG)
├── robots.txt                   # Directives robots (exclut /admin.php, /api/, /includes/, /outils/, /media.php…)
├── sitemap.xml                  # Plan du site public (5 pages indexables)
├── llms.txt                     # Documentation normalisée llmstxt.org refaite de zéro (v3.0.0)
├── package.json                 # Scripts npm test, check et check:all (v3.0.0)
├── creation_tables.txt          # Miroir exact de sql/schema.sql (compatibilité import phpMyAdmin)
├── .htaccess                    # Sécurité Apache, compression Brotli/Gzip, cache statique, blocage fichiers sensibles
├── sql/                         # Schéma SQL canonique (interdit depuis le web via sql/.htaccess)
│   ├── schema.sql               # 18 tables + 4 vues + colonnes push-safe & index anti-brute-force
│   └── .htaccess                # Deny from all / Require all denied
├── storage/                     # Stockage serveur interne (interdit depuis le web via storage/.htaccess)
│   ├── logs/                    # Repli auth-fallback.log si MySQL est indisponible
│   └── .htaccess                # Deny from all / Require all denied
├── .vscode/                     # Configuration prête à l'emploi (PHP 8.2 XAMPP, tasks, launch Chrome/Edge/Xdebug, extensions)
├── .github/workflows/deploy.yml # CI/CD SSH vers AlwaysData + config.local.json + outils/migrate.php + diagnostic CLI
├── includes/                    # 9 bibliothèques serveur PHP (interdites depuis le web)
│   ├── config.php               # Résolution config (défauts → env AlwaysData → config.local.json → config.local.php)
│   ├── config.local.example.php # Modèle de configuration locale
│   ├── db.php                   # Connexion PDO MySQL, eq_query(), eq_db_health(), eq_upsert(), eq_sql_ident(), kv_counters
│   ├── accounts.php             # Création de compte, bcrypt, anti-énumération temporelle
│   ├── bootstrap.php            # Session EDUQUESTSID, EQ_VERSION='3.0.0', CSRF 256 bits, CSP/HSTS, PIN, eq_head_bridge()
│   ├── catalog.php              # CRUD SQL-first & push-safe (niveaux, filières, matières, site, config IA/n8n)
│   ├── n8n-client.php           # Client HTTP cURL anti-SSRF pour webhooks n8n (unitaire/lot/validation) + OpenAI/Gemini
│   ├── security-log.php         # Journaux logs_connexion / logs_audit, détection brute-force, déblocage & purge
│   ├── state.php                # Correspondance clés localStorage ⇄ tables SQL + catalogue SQL + anti-triche
│   └── questions.php            # CRUD questions_bank, déduplication SHA-1, normalisation 6 types & correction serveur
├── api/                         # 10 routes JSON / multipart (POST + Origin + CSRF obligatoire via eq_api_init)
│   ├── auth.php                 # login, register, logout, lock_admin, me, profile, verify_pin + logs complets bons/mauvais/429
│   ├── gate.php                 # Portail d'accès privé (unlock, config, revoke) + logs auth
│   ├── members.php              # list, create, update, update_data (resetProgress), delete (admin)
│   ├── sync.php                 # Enregistrement transactionnel des changements localStorage → MySQL
│   ├── quiz.php                 # Liste questions SQL actives (action: 'list') + correction serveur (action: 'check')
│   ├── ai.php                   # Proxy serveur 100 % n8n / Multi-IA (fetch, validate, test) + auto-persistance SQL
│   ├── questions.php            # API admin CRUD questions_bank, génération en lot n8n (1–20) & import secours JS
│   ├── catalog.php              # API admin catalogue SQL, réglages site/IA, santé (status) & migrations (run_migrations)
│   ├── logs.php                 # API admin logs_connexion / logs_audit, alertes brute-force, déblocage, purge & export CSV
│   └── upload.php               # Upload sécurisé d'images admin (double MIME + ré-encodage GD → table medias)
├── outils/                      # Scripts dev / CLI (interdits depuis le web)
│   ├── dev-router.php           # Routeur de sécurité pour `php -S 127.0.0.1:8000` (miroir de .htaccess)
│   ├── migrate.php              # Migration SQL idempotente push-safe (CLI & admin)
│   └── diagnostic.php           # Diagnostic CLI complet (PHP, config, PDO, 18 tables, push-safe, comptes admin)
├── css/
│   ├── global.css               # Design system Astral & Or, 16 thèmes CSS, icônes .eq-icon, accessibilité, notifications
│   ├── style.css                # Dashboard, Bilan & Compétences, carte, 27 avatars SVG, quiz (grille VF), responsive 320px+
│   ├── quests.css               # Missions quotidiennes compactes & repliables, anneau SVG, confettis Canvas
│   └── admin.css                # Panneau admin, legal.php, credits.php & bouton flottant .audio-toggle-fab
├── js/
│   ├── server-sync.js           # Pont SQL-First (dbMode, catalog, postApi(), priorité SQL sur localStorage)
│   ├── app.js                   # Contrôleur principal (questions SQL en priorité #1 + mode sqlOnlyQuestions)
│   ├── db.js                    # Persistance cloisonnée par compte, pont API PHP & sécurité admin locale
│   ├── quiz-engine.js           # Rendu & notation des 6 types de quiz (Levenshtein, grille VF, drag & drop réversible)
│   ├── question-bank.js         # Banque de secours JS (43 matières + générateurs procéduraux si SQL absent/complément)
│   ├── admin-store.js           # Catalogue unifié SQL-First (mode secours JS si SQL absent, masquage secrets n8n)
│   ├── admin.js                 # Console d'administration principale (12 onglets, badge SQL/Secours, config n8n)
│   ├── ai-provider.js           # Orchestrateur n8n / Multi-IA (proxy serveur api/ai.php, repli local hors-ligne)
│   ├── cookies.js               # Bandeau de consentement RGPD/CNIL réouvrable sur place (12 mois)
│   ├── admin/
│   │   ├── system-panel.js      # Helper factorisé EduAdminApi + onglet Système & SQL (santé, push-safe, migrations, test n8n)
│   │   ├── questions-panel.js   # Onglet Banque SQL & n8n (CRUD 6 types, génération en lot n8n → SQL, import JS)
│   │   └── logs-panel.js        # Onglet Logs & Sécurité (alertes brute-force, filtres, déblocage, CSV, purge)
│   ├── core/
│   │   ├── icons.js             # Bibliothèque vectorielle EduIcons (70+ icônes SVG duotones Astral & Or)
│   │   ├── curriculum.js        # Référentiel pédagogique de secours (niveaux, filières, règles matières)
│   │   ├── question-expander.js # Extension procédurale déterministe des questions de secours
│   │   ├── audio-manager.js     # Audio global continu inter-pages, coupure manuelle synchronisée & SFX Web Audio
│   │   ├── quiz-timer.js        # Chronomètre temps réel (Date.now) avec cache DOM sur tous les exercices
│   │   ├── adaptive-engine.js   # Moteur adaptatif anti-répétition (240 signatures FIFO, paliers)
│   │   ├── game-rules.js        # Règles pures partagées (étoiles, 5 boosters, combos, récompenses)
│   │   ├── quiz-session.js      # Pipeline unifié de soumission, anti-double clic & consommation boosters
│   │   └── skills-summary.js    # Moteur pur de synthèse de niveau & compétences + radar SVG 5 piliers
│   └── features/
│       └── daily-quests.js      # Missions quotidiennes déterministes (Mulberry32 + Fisher-Yates, minuit)
├── fonts/, Image/, Musique/     # Polices locales, 43 îles SVG, 27 avatars SVG, logo SVG, photos équipe, 6 MP3
├── docs/                        # 7 guides techniques & reprise externe
└── tests/                       # 17 suites unitaires & non-régression Node.js (160 tests) + test-helper.js
```

---

## 3. Modules Core UMD & Fonctionnalités majeures

Les modules `js/core/*`, `js/features/*`, `js/db.js`, `js/question-bank.js`, `js/quiz-engine.js`, `js/admin-store.js`, `js/ai-provider.js` et `js/cookies.js` exposent un format UMD compatible navigateur (`window.*`) et Node.js (`module.exports`) pour permettre l'exécution des **160 tests automatisés** sans navigateur.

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
- **9 niveaux** (`6eme` → `bts2`), **18 filières** avec `allowedNiveaux` stricts (`getFilieresForNiveau`, `resolveFiliereForNiveau`), **43 matières officielles** (`SUBJECT_DEFAULT_RULES`, `isSubjectAllowedForNiveau`, `isSubjectSpecialtyForFiliere`), **98 articles boutique** (dont 4 gratuits d'origine alignés sur `EQ_FREE_STARTER_ITEMS` côté PHP), **79 succès** (`isBadgeRelevantFor`), **9 quêtes** et **7 créateurs**.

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
