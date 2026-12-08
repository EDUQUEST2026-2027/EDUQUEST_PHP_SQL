# Backend PHP 8 & MySQL — EDUQUEST v3.1.0

Ce document décrit en détail l'architecture serveur **SQL-First** d'EDUQUEST : schéma MySQL canonique (`sql/schema.sql` — **25 tables + 4 vues**, dont `sessions_persistantes`, `signalements_questions`, `classes_groupes`, `classes_membres`, `evenements_config`), migrations push-safe (`outils/migrate.php`), **13 routes d'API** JSON/multipart (`ai.php`, `analytics.php`, `auth.php`, `catalog.php`, `classes.php`, `gate.php`, `logs.php`, `members.php`, `questions.php`, `quiz.php`, `session.php`, `sync.php`, `upload.php`), RBAC `eleve`/`enseignant`/`admin`, sessions persistantes 30 jours avec verrouillage isolé du panneau admin, édition groupée de progression (`members.php` `get_game_data`/`save_game_data`), intégration **100 % n8n**, journaux anti-brute-force (`logs_connexion` / `logs_audit`), environnement local VS Code + XAMPP et déploiement continu AlwaysData.

> Tout le code est open source (GPL-3.0-or-later) et versionné. Les **seules** données absentes du dépôt sont les identifiants MySQL (`includes/config.local.json` ou `includes/config.local.php`, ignorés par `.gitignore`).

---

## Sommaire

1. [Vue d'ensemble](#1-vue-densemble)
2. [Arborescence complète du backend](#2-arborescence-complète-du-backend)
3. [Cycle de vie d'une page PHP](#3-cycle-de-vie-dune-page-php)
4. [Schéma de base de données MySQL](#4-schéma-de-base-de-données-mysql)
5. [Correspondance clés du jeu ⇄ tables SQL](#5-correspondance-clés-du-jeu--tables-sql)
6. [Catalogue complet des routes d'API](#6-catalogue-complet-des-routes-dapi)
7. [Sécurité & anti-triche](#7-sécurité--anti-triche)
8. [Configuration & fichiers exclus de Git](#8-configuration--fichiers-exclus-de-git)
9. [Déploiement GitHub → AlwaysData](#9-déploiement-github--alwaysdata)
10. [Développement en local (XAMPP & VS Code)](#10-développement-en-local-xampp--vs-code)
11. [Intégration n8n](#11-intégration-n8n)
12. [Dépannage & diagnostic CLI](#12-dépannage--diagnostic-cli)

---

## 1. Vue d'ensemble

Le moteur de jeu front-end (`js/app.js`, `js/db.js`, `js/core/*`) lit et écrit son état dans le `localStorage` cloisonné par compte. Le backend PHP 8 + MySQL **hydrate** ce stockage à chaque chargement de page et **synchronise** chaque mutation via une file persistée, tout en exécutant côté serveur les opérations sensibles (authentification, correction des quiz SQL/IA, appels Multi-IA, téléversements d'images et validation anti-triche) :

```text
                ┌────────────────────────────── Navigateur ──────────────────────────────┐
                │                                                                        │
 MySQL ──PHP──▶ │ window.EDUQUEST_SERVER ──▶ js/server-sync.js ──▶ localStorage ◀──▶ Jeu │
   ▲            │   (état + CSRF + quiz)       (hydratation)          │                  │
   │            │                                                     │ setItem/remove   │
   │            │                            js/server-sync.js ◀──────┘ (interception)   │
   │            └─────────────┬────────────────────┬────────────────────┬────────────────┘
   │                          │                    │                    │
   │            POST api/sync.php     POST api/quiz.php    POST api/ai.php (+ auth/members/upload)
   └─────── includes/state.php ◀──── includes/questions.php ◀───────────┘
```

- **Base joignable (`dbMode === 'sql'`, Priorité #1) :** toutes les données globales (niveaux, filières, matières, réglages site & n8n, `questions_bank`) et les comptes/progressions sont servis depuis MySQL et écrasent tout cache navigateur périmé.
- **Invité (non connecté) :** joue avec le catalogue et les questions SQL sans écriture de progression joueur.
- **Base indisponible (`dbMode === 'fallback'`) :** bascule transparente en **mode secours JS** (PWA + `localStorage` + `storage/logs/auth-fallback.log`).

---

## 2. Arborescence complète du backend

```text
├── index.php, dashboard.php, map.php,      # 6 pages PHP : require includes/bootstrap.php
│   admin.php, credits.php, legal.php       #               + eq_head_bridge() dans <head>
├── media.php                               # Service sécurisé des images de la table `medias`
├── sql/                                    # Schéma SQL canonique (bloqué du web par sql/.htaccess)
│   └── schema.sql                          # 18 tables + 4 vues + colonnes push-safe (modifie_par_admin, supprime)
├── storage/logs/                           # Repli auth-fallback.log si MySQL est indisponible (storage/.htaccess)
├── creation_tables.txt                     # Miroir exact de sql/schema.sql (import phpMyAdmin)
├── .htaccess                               # Règles Apache (fichiers interdits, Brotli/Gzip, cache, headers, 301)
├── .github/workflows/deploy.yml            # CI/CD SSH AlwaysData + config.local.json + outils/migrate.php + diagnostic
├── outils/                                 # Scripts CLI / dev (bloqué du web par outils/.htaccess)
│   ├── dev-router.php                      # Routeur de sécurité pour `php -S 127.0.0.1:8000`
│   ├── migrate.php                         # Migration SQL additive & push-safe (CLI & admin)
│   └── diagnostic.php                      # Diagnostic CLI PHP / config / PDO / 18 tables / push-safe / admins
├── includes/                               # 9 bibliothèques serveur (bloqué du web par includes/.htaccess)
│   ├── config.php                          # Résolution de configuration (défauts → env → .json → .php)
│   ├── config.local.example.php            # Modèle de configuration locale
│   ├── db.php                              # Singleton PDO, eq_query(), eq_db_health(), eq_upsert(), kv_counters
│   ├── accounts.php                        # Création de compte, bcrypt, anti-énumération
│   ├── bootstrap.php                       # Session durcie, EQ_VERSION='3.0.0', CSRF, CSP/headers, eq_head_bridge()
│   ├── catalog.php                         # CRUD SQL-First & push-safe (niveaux, filières, matières, site, IA/n8n)
│   ├── n8n-client.php                      # Client cURL anti-SSRF pour webhooks n8n (unitaire/lot/validation) + LLM
│   ├── security-log.php                    # Journaux logs_connexion / logs_audit, alertes brute-force, déblocage & purge
│   ├── state.php                           # Mapping localStorage ⇄ SQL + catalogue SQL + garde-fous anti-triche
│   └── questions.php                       # CRUD questions_bank, SHA-1 dedup, 6 types & correction serveur Levenshtein
├── api/                                    # 10 routes JSON / multipart (POST + Origin + CSRF via eq_api_init)
│   ├── auth.php                            # login, register, logout, lock_admin, me, profile, verify_pin + logs auth
│   ├── gate.php                            # Portail d'accès privé (unlock, config, revoke) + logs auth
│   ├── members.php                         # CRUD membres + resetProgress (admin uniquement)
│   ├── sync.php                            # Synchronisation transactionnelle localStorage → MySQL
│   ├── quiz.php                            # Liste questions SQL (action: 'list') + correction serveur (action: 'check')
│   ├── ai.php                              # Proxy 100 % n8n / Multi-IA (fetch, validate, test) + auto-persistance SQL
│   ├── questions.php                       # Admin : CRUD questions_bank, génération n8n (1–20), import secours JS
│   ├── catalog.php                         # Admin : catalogue SQL, site/IA, statut santé (status) & run_migrations
│   ├── logs.php                            # Admin : logs_connexion / logs_audit, brute-force, déblocage, purge, CSV
│   └── upload.php                          # Upload sécurisé d'images admin → table `medias`
└── js/
    ├── server-sync.js                      # Pont SQL-First (dbMode, catalog, postApi(), file persistée)
    ├── ai-provider.js                      # Délègue au proxy `api/ai.php` (n8n / pool IA) avec repli local
    ├── admin/                              # 3 panneaux modulaires lazy-loaded (system, questions, logs + EduAdminApi)
    └── db.js                               # Bascule auth / membres / PIN / suppression vers les routes PHP
```

---

## 3. Cycle de vie d'une page PHP

1. **`includes/bootstrap.php`** (ligne 1 de chaque page) :
   - masque `display_errors` si `debug` est faux ;
   - démarre la session `EDUQUESTSID` (`HttpOnly`, `SameSite=Lax`, `Secure` en HTTPS, `use_strict_mode=1`) ;
   - envoie les en-têtes de sécurité HTTP (`Cache-Control: no-store`, `CSP`, `X-Frame-Options: DENY`, `HSTS` en HTTPS…) ;
   - crée le jeton CSRF 256 bits (`$_SESSION['csrf']`) s'il est absent.
2. **`eq_head_bridge($withQuestions)`** dans le `<head>` (`$withQuestions = true` sur `dashboard.php` et `map.php`) :
   - construit `window.EDUQUEST_SERVER` :
     ```js
     window.EDUQUEST_SERVER = {
       apiBase: 'api/',
       csrf: '…',
       user: { id, email, username, role } | null,
       state: { 'eduquest_opts_u_…': '…', 'eduquest_prog_u_…_maths_6eme': '…', … },
       generatedAt: 1764080000000,
       version: '3.0.0',
       dbMode: 'sql' | 'fallback',
       catalog: { levels, filieres, subjects, siteConfig, aiConfig },
       hasServerAi: true | false,
       questions: [ { m: 'maths', l: '6eme', q: { type: 'qcm', title, q, opts, bankId, serverValidated: true } } ]
     };
     ```
   - charge immédiatement `js/server-sync.js`.
3. **`js/server-sync.js`** :
   - vérifie la fraîcheur (`generatedAt` vs `eduquest_sync_stamp`) pour ignorer une page périmée ;
   - hydrate `localStorage` sans jamais écraser une clé encore présente dans `eduquest_sync_pending` ;
   - intercepte `localStorage.setItem` / `removeItem` et groupe les envois vers `api/sync.php` (~700 ms de debounce + flush sur `pagehide` / déconnexion).

---

## 4. Schéma de base de données MySQL

Le script canonique [`sql/schema.sql`](../sql/schema.sql) (synchronisé à l'identique dans [`creation_tables.txt`](../creation_tables.txt)) crée de façon idempotente **18 tables** et **4 vues** (collation `utf8mb4_unicode_ci`, colonnes push-safe `modifie_par_admin` et `supprime`) :

| Table / Vue | Rôle principal |
|---|---|
| `joueurs` | Comptes : `email` (UNIQUE), `username`, `password_hash` (bcrypt), `role` (`eleve`/`admin`), `niveau`, `filiere`, `xp`, `coins`, `streak`, `max_streak`, `cree_le`, `derniere_cnx` |
| `parametres` | Options du joueur (1 ligne par clé autorisée ; `type_valeur` = `string` ou `json`) |
| `progression` | 1 ligne par `(joueur_id, matiere, niveau, niveau_num)` débloqué ou réussi (`etoiles` 0–3, `debloque`, `termine_le`) |
| `quetes_journalieres` | État JSON complet des 3 missions quotidiennes par `(joueur_id, date_quete)` et flag `bonus_reclame` |
| `inventaire` | Potions consommables (`categorie = 'booster'`, `quantite`) et articles boutique (`categorie = 'article'`, `equipe`) |
| `donnees_joueur` | Blocs JSON : `streak`, `boosters_history`, `attempts` (anti-triche), `adaptive` (anti-répétition 240 signatures) |
| `configuration_globale` | Blocs admin JSON : `admin_data`, `admin_security` (PIN hash + délai d'inactivité), `admin_audit`, `sql_seed_state` |
| `configuration_site`, `configuration_ia` | Paramètres site et configuration IA/n8n avec `modifie_par_admin` (push-safe, secrets protégés serveur) |
| `niveaux_config`, `filieres_config`, `matieres_config` | Catalogue scolaire SQL prioritaire (9 niveaux, 18 filières, 43 matières) avec `modifie_par_admin` et `supprime` |
| `lecons_manuelles` | Leçons créées manuellement depuis l'onglet Matières |
| `questions_bank` | Banque de questions SQL prioritaire (6 types : `qcm`, `vrai_faux`, `reponse_courte`, `association`, `ordre`, `texte_trous`), `filiere`, `source` (`manual`/`n8n`/`ai`/`import_js`), `hash_contenu` (déduplication SHA-1), `actif` |
| `logs_connexion` | Journal complet de toutes les tentatives d'auth (succès + échecs + 429) indexé par `(ip, cree_le)` et `(email_tente, cree_le)` |
| `logs_audit` | Journal d'audit des actions administrateur (acteur, action, cible, détail, IP, date) |
| `kv_counters` | Compteurs rate-limiting anti-brute-force à fenêtre glissante (partageable avec n8n) |
| `medias` | Images téléversées en admin (`nom`, `type_mime`, `taille`, `donnees` `MEDIUMBLOB`, `joueur_id`), servies par `media.php?id=N` |
| `v_progression_joueur`, `v_resume_joueur`, `v_classement_general`, `v_bruteforce_recent` | 4 vues analytiques SQL (suivi pédagogique, classement et détection brute-force 24h) |

---

## 5. Correspondance clés du jeu ⇄ tables SQL

`<scope>` = `u_` + e-mail en minuscules, tout caractère non alphanumérique remplacé par `_` (`eq_scope()` dans `includes/state.php` = `_userScope()` dans `js/db.js`).

| Clé `localStorage` | Lecture (`eq_build_state`) / Écriture (`eq_apply_change`) |
|---|---|
| `eduquest_opts_<scope>` | `parametres` (liste blanche 30 clés) + `joueurs.xp` / `joueurs.coins` + miroir `inventaire` (`article`) |
| `eduquest_niveau_<scope>` | `joueurs.niveau` (+ synchronisation `profils`) |
| `eduquest_filiere_<scope>` | `joueurs.filiere` (+ synchronisation `profils`) |
| `eduquest_prog_<scope>_<matiere>_<classe>` | `progression` (continuité niveau N-1, saut ≤ 5, étoiles monotones, `termine_le` conservé) |
| `eduquest_quests_<scope>` | `quetes_journalieres` (date du jour à l'écriture ; dernière date connue à la lecture) |
| `eduquest_boosters_<scope>` | `inventaire` (`categorie = 'booster'`, pile ≤ 99, gain ≤ 10/sync) |
| `eduquest_streak_<scope>` | `donnees_joueur.streak` + `joueurs.streak` / `joueurs.max_streak` (saut ≤ 5/sync) |
| `eduquest_boosters_history_<scope>` | `donnees_joueur.boosters_history` |
| `eduquest_attempts_<scope>` | `donnees_joueur.attempts` (suppression interdite aux élèves) |
| `eduquest_adaptive_<scope>` | `donnees_joueur.adaptive` |
| `eduquest_admin_data` *(admin)* | `configuration_globale.admin_data` (préservation `__SERVER_SECRET__`) + `configuration_site` + `configuration_ia` |
| `eduquest_admin_security` *(admin)* | `configuration_globale.admin_security` (`pinHash` masqué en `'server'` à la lecture) |
| `eduquest_admin_audit` *(admin)* | `configuration_globale.admin_audit` (plafonné à 100 entrées) |

---

## 6. Catalogue complet des routes d'API

Toutes les routes exigent `POST` + jeton CSRF valide (`X-CSRF-Token` ou champ `csrf`). Format de réponse uniforme : `{ ok: true, … }` ou `{ ok: false, error: "…" }` (codes HTTP `400`, `401`, `403`, `404`, `405`, `409`, `413`, `419`, `429`, `500`, `503`).

### A. `api/auth.php`
| `action` | Paramètres | Effet / Réponse |
|---|---|---|
| `login` | `{ email, password }` | Vérifie le compte (rate-limit 8/mail, 30/IP), régénère session + CSRF, renvoie `{ user, role, pinRequired, state, generatedAt }` |
| `register` | `{ email, username, password }` | Crée un compte `eleve` (si `allowRegistration !== false`, rate-limit 10/IP/h) et ouvre la session |
| `logout` | `{}` | Détruit la session joueur, régénère l'ID et fait tourner le jeton `{ ok: true, csrf }` |
| `lock_admin` | `{}` | Verrouille immédiatement la session admin (`unset pin_ok, admin_last_active`) |
| `me` | `{}` | Retourne l'utilisateur courant et son `state` actualisé |
| `profile` | `{ patch: { username?, password?, currentPassword? } }` | Modifie pseudo et/ou mot de passe (mot de passe actuel exigé pour un élève ; PIN + politique robuste pour un admin) |
| `verify_pin` | `{ pin }` | Vérifie le code PIN admin (PBKDF2/SHA-256, max 5 essais) et déverrouille la session admin |

### B. `api/members.php` *(administrateur requis)*
| `action` | Paramètres | Effet |
|---|---|---|
| `list` | `{}` | Liste complète des membres + statistiques (non-admin : retourne uniquement `data: []` et `adminCount: 0|1`) |
| `create` | `{ email, username, password, role }` | Crée un compte `eleve` ou `admin` (politique mot de passe robuste si `admin`) + audit |
| `update` | `{ email, patch: { username?, password?, role? } }` | Met à jour le compte (interdit de rétrograder son propre compte ou le dernier admin) |
| `update_data` | `{ email, patch: { niveau?, filiere?, xp?, coins?, resetProgress? } }` | Modifie les données de jeu en transaction (`resetProgress` vide progression, quêtes, boosters, `donnees_joueur` et remet XP/pièces/badges/score à l'état initial) |
| `delete` | `{ email }` | Suppression transactionnelle RGPD (`ON DELETE CASCADE`) + purge des tables n8n `profils` et `questions_historique` |

### C. `api/sync.php` *(joueur connecté)*
- **Corps :** `{ csrf, changes: { "<clé eduquest_*>": "<valeur>" | null } }` (max 50 clés élève / 200 admin, rate-limit 60 req/min).
- **Réponse :** `{ ok: true, applied: string[], ignored: string[], serverTime: int }`. Chaque clé s'exécute dans sa propre transaction PDO via `eq_apply_change()`.

### D. `api/quiz.php` *(questions SQL & correction serveur)*
- `action: 'list'` : renvoie `{ ok: true, dbMode, questions, count }` filtré par `matiere`, `level`, `filiere`, `limit` (sans jamais exposer les bonnes réponses).
- `action: 'check'` : `{ bankId: int, answer: mixed }` (rate-limit 60 req/min) → `{ ok: true, isCorrect: bool, explanation: string, answerKey: object }`.

### E. `api/ai.php` *(proxy 100 % n8n / Multi-IA anti-SSRF & auto-persistance SQL)*
| `action` | Accès | Effet |
|---|---|---|
| `fetch` | Joueur / Visiteur (30 req/min) | Sélectionne un connecteur actif (`n8n_webhook`, `openai_compatible`, `gemini`), génère une question avec en-tête secret n8n (`n8nAuthHeader`/`n8nAuthToken`), la persiste automatiquement dans `questions_bank` si `autoSaveGeneratedToSql` est actif, stocke la clé en `$_SESSION['ai_pending'][$qid]` et renvoie l'énoncé public (`bankId`, `savedToSql`) |
| `validate` | Joueur / Visiteur | Consomme `$_SESSION['ai_pending'][$qid]` (usage unique), corrige côté serveur (ou via `validateEndpoint` n8n avec en-tête secret) et renvoie `{ isCorrect, explanation, answerKey }` |
| `test` | Administrateur | Mesure la latence et valide le format de réponse du workflow n8n ou d'un fournisseur précis (`providerId`) |

### F. `api/questions.php` *(administrateur — gestion `questions_bank` & lots n8n)*
- `list` (filtres + stats), `create`, `update`, `delete` (`id` ou `ids[]`), `toggle` (`actif`), `generate_n8n` (génère 1 à 20 questions via n8n et les insère dédupliquées en SQL), `import_batch` (importe jusqu'à 250 questions de la banque secours JS vers SQL).

### G. `api/catalog.php` *(administrateur — catalogue SQL push-safe & migrations)*
- `status` (`dbMode`, `db: eq_db_health()`, `pushSafe`, `seedState`, `aiConfigured`), `get_all`, `save_level`/`delete_level`, `save_filiere`/`delete_filiere`, `save_subject`/`delete_subject`, `save_site_config`, `save_ai_config` (préserve `__SERVER_SECRET__`), `run_migrations` (exécute `outils/migrate.php`).

### H. `api/logs.php` *(administrateur — journaux connexions, brute-force & audit)*
- `list_auth` (avec résumé `bruteforce` 15 min / 24h), `list_audit`, `unblock` (`ip` et/ou `email`), `purge` (`days`, min 7), `export_csv` (UTF-8 BOM, séparateur `;`, neutralisation anti-injection CSV).

### I. `api/gate.php` & `api/upload.php` + `media.php`
- `api/gate.php` : déverrouillage testeur (`unlock`, rate-limit + journalisé dans `logs_connexion`) et configuration admin (`config`, `revoke`).
- `POST api/upload.php` (`multipart/form-data`, champ `image`, max 2 Mo, PNG/JPEG/GIF/WebP, double contrôle MIME + ré-encodage GD) → `{ ok: true, url: "media.php?id=12" }`.
- `GET media.php?id=12` sert le blob avec cache immuable 1 an et `CSP: default-src 'none'; sandbox`.

---

## 7. Sécurité & anti-triche

L'analyse complète (modèle de menace, headers CSP/HSTS, anti-SSRF, bornes anti-triche, hachage bcrypt/PBKDF2, PIN, audit et isolation PWA) est détaillée dans **[SECURITE.md](SECURITE.md)**.

---

## 8. Configuration & fichiers exclus de Git

| Fichier ignoré (`.gitignore`) | Rôle |
|---|---|
| `includes/config.local.json` | Généré sur AlwaysData par `.github/workflows/deploy.yml` depuis les Secrets GitHub (`umask 077`). |
| `includes/config.local.php` | Surcharge locale manuelle pour XAMPP / WAMP / MAMP (copie de `includes/config.local.example.php`). |
| `*.zip` | Archives locales. |

**Ordre de résolution effectif dans `includes/config.php` :**
1. Valeurs par défaut (`127.0.0.1:3306`, base `eduquest`, utilisateur `root`, mot de passe vide)
2. Variables d'environnement (`EDUQUEST_DB_HOST`, `EDUQUEST_DB_PORT`, `EDUQUEST_DB_NAME`, `EDUQUEST_DB_USER`, `EDUQUEST_DB_PASS`, `EDUQUEST_DEBUG`)
3. `includes/config.local.json`
4. `includes/config.local.php` *(prioritaire)*

---

## 9. Déploiement GitHub → AlwaysData

Le workflow [`.github/workflows/deploy.yml`](../.github/workflows/deploy.yml) (déclenché sur `push` vers `main` ou manuellement) :
1. Vérifie les 8 secrets obligatoires (`ALWAYSDATA_HOST`, `ALWAYSDATA_USER`, `ALWAYSDATA_SSH_KEY`, `DEPLOY_PATH`, `DB_HOST`, `DB_NAME`, `DB_USER`, `DB_PASSWORD`, plus `DB_PORT` optionnel).
2. Exécute `git fetch origin main && git reset --hard origin/main` en SSH dans `DEPLOY_PATH`.
3. Écrit `includes/config.local.json` en `umask 077` depuis les secrets.
4. Exécute **`php outils/migrate.php`** (migrations additives push-safe préservant toutes les modifications admin).
5. Exécute **`php outils/diagnostic.php`** pour valider la liaison MySQL et les 18 tables immédiatement après déploiement.

---

## 10. Développement en local (XAMPP & VS Code)

L'espace de travail est préconfiguré dans `.vscode/` pour lancer PHP immédiatement sous Windows/XAMPP :
- **`.vscode/settings.json`** : pointe sur `C:\xampp\php\php.exe` (PHP 8.2.12), active `intelephense`, configure `phpserver` sur `127.0.0.1:8000` avec `outils/dev-router.php` et active `EDUQUEST_DEBUG=true` dans le terminal intégré.
- **`.vscode/tasks.json`** :
  - `PHP : Démarrer le serveur local (http://127.0.0.1:8000)` *(tâche de build par défaut, `Ctrl+Shift+B`)* — lance `php -S 127.0.0.1:8000 outils/dev-router.php` ;
  - `MySQL : Démarrer XAMPP MySQL` ;
  - `PHP : Vérifier la syntaxe (php -l)` ;
  - `Tests : Suite unitaire Node.js` *(tâche de test par défaut)*.
- **`.vscode/launch.json`** : lance Chrome ou Edge directement sur `http://127.0.0.1:8000/index.php`, écoute Xdebug sur le port `9003` ou exécute le script PHP courant en CLI.
- **`.vscode/extensions.json`** : recommande `intelephense`, `phpserver`, `php-debug`, `vscode-mysql-client2` et `eslint`.

**Mise en route rapide :**
1. Démarrer MySQL (tâche VS Code ou panneau XAMPP), créer la base `eduquest` et exécuter `creation_tables.txt`.
2. Copier `includes/config.local.example.php` en `includes/config.local.php` (ou laisser les valeurs XAMPP par défaut).
3. Lancer `Ctrl+Shift+B` (ou `php -S 127.0.0.1:8000 outils/dev-router.php`) puis ouvrir `http://127.0.0.1:8000/index.php`.

---

## 11. Intégration n8n (Contrat Webhook & Base SQL)

### Contrat HTTP du nœud Webhook n8n (`includes/n8n-client.php`)
- **Méthode :** `POST` `Content-Type: application/json`
- **Authentification :** en-tête configurable dans `admin.php → Réglages → Pool Multi-IA` (`n8nAuthHeader`, par défaut `X-N8N-Token`, avec la valeur `n8nAuthToken`).
- **Payload envoyé (génération unitaire ou lot `count: 1..20`) :**
  ```json
  {
    "action": "generate",
    "matiere": "maths",
    "subjectName": "Mathématiques",
    "level": "3eme",
    "niveauBand": "college",
    "filiere": "",
    "chapitre": "Théorème de Pythagore",
    "difficultyTier": "standard",
    "type": "auto",
    "count": 5,
    "avoid": ["..."]
  }
  ```
- **Réponse attendue :** un objet JSON unique (ou `{ "questions": [ ... ] }` / tableau JSON pour un lot) contenant `{ type, q, options, correct, answer, accepted, pairs, items, blanks, hint, explain, title }`. Chaque question valide est normalisée, dédupliquée (`hash_contenu` SHA-1) et insérée dans `questions_bank` (`source = 'n8n'`).

### Tables SQL partagées avec n8n

| Table | Usage côté EDUQUEST |
|---|---|
| `questions_bank` | Source **prioritaire #1** des questions (6 types, `actif = 1`, `source`, `hash_contenu`). Auto-alimentée par `api/ai.php` et `api/questions.php` (`generate_n8n`). |
| `profils` | Synchronisée par `eq_sync_profil()` (`user_id = joueurs.id`, `niveau_global`, `preferences`). |
| `questions_historique` | Enrichie à chaque correction `api/quiz.php` (si présente) et purgée à la suppression de compte (RGPD). |
| `kv_counters` | Partagée pour le rate-limiting anti-brute-force (`eq_*`, déblocable depuis `admin.php → Logs & Sécurité`). |

---

## 12. Dépannage & diagnostic CLI

```bash
php outils/diagnostic.php
```

| Symptôme | Cause probable et action |
|---|---|
| Console : « Base de données indisponible : le jeu fonctionne en mode local » | Identifiants MySQL incorrects, service MySQL arrêté, `config.local.json`/`php` absent ou `creation_tables.txt` non exécuté. |
| HTTP `419` « Session expirée : rechargez la page » | Expiration de session PHP ou onglet resté ouvert longtemps : recharger la page renouvelle le jeton CSRF. |
| HTTP `429` « Trop de tentatives » | Limiteur anti-force brute actif : attendre la fin de la fenêtre ou purger la clé `eq_*` correspondante dans `kv_counters`. |
| HTTP `403` sur `api/members.php` ou `api/upload.php` | Compte non admin, code PIN non validé (`verify_pin`) ou délai d'inactivité admin expiré. |
| Questions `questions_bank` absentes | Vérifier `actif = 1`, la correspondance `matiere` (id ou nom) et `level` (`6eme` … `terminale`, `bts1`, `bts2`). |
