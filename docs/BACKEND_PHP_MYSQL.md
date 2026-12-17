# Backend PHP ≥ 8.1 & MySQL — EDUQUEST v3.3.0

Ce document décrit en détail l'architecture serveur **SQL-First** d'EDUQUEST : schéma MySQL/MariaDB canonique (`sql/schema.sql` — **32 tables, 0 vue**, incluant `succes_config`, `regles_jeu_config`, `signalements_questions`, `classes_groupes`, `classes_membres`, `classes_invitations`, `sessions_appareils`, `csp_rapports`, `evenements_config` et les 6 tables de l'Espace Enseignant), migrations push-safe (`outils/migrate.php`), **18 routes d'API** JSON/multipart (`admin-tools.php`, `ai.php`, `analytics.php`, `assignments.php`, `auth.php`, `catalog.php`, `classes.php`, `csp-report.php`, `gate.php`, `logs.php`, `members.php`, `questions.php`, `quiz.php`, `session.php`, `sync.php`, `teacher.php`, `teacher-messages.php`, `upload.php`), RBAC `eleve`/`enseignant`/`admin`, sessions persistantes révocables (`EDUQUESTSID` + `sessions_appareils` / cookie `EDUQUEST_REM`) avec verrouillage isolé du panneau admin et 2FA TOTP optionnelle, édition groupée de progression (`members.php` `get_game_data`/`save_game_data`), intégration **100 % n8n**, journaux anti-brute-force (`logs_connexion` / `logs_audit`), environnement local VS Code + XAMPP et déploiement continu AlwaysData.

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
├── index.php, dashboard.php, map.php,      # 7 pages PHP : require includes/bootstrap.php
│   admin.php, prof.php, credits.php,       #               + eq_head_bridge() dans <head>
│   legal.php                               #
├── media.php                               # Service sécurisé des images de la table `medias`
├── questions-data.php                      # Cache JS avec empreinte & ETag/304 des questions SQL
├── robots.php, sitemap.php                 # Génération dynamique robots.txt / sitemap.xml absolus
├── sql/                                    # Schéma SQL canonique (bloqué du web par sql/.htaccess)
│   └── schema.sql                          # 32 tables (0 vue) + colonnes push-safe (modifie_par_admin, supprime)
├── storage/logs/                           # Repli auth-fallback.log si MySQL est indisponible (storage/.htaccess)
├── .htaccess                               # Règles Apache (fichiers interdits, Brotli/Gzip, cache, headers, 301)
├── .github/workflows/deploy.yml            # CI/CD SSH AlwaysData + config.local.json + sauvegarde + outils/migrate.php + diagnostic
├── outils/                                 # Scripts CLI / dev (bloqué du web par outils/.htaccess)
│   ├── dev-router.php                      # Routeur de sécurité pour `php -S 127.0.0.1:8000`
│   ├── migrate.php                         # Migration SQL additive & push-safe (CLI & admin)
│   ├── create-admin.php                    # Création CLI sécurisée d'un compte administrateur (bcrypt)
│   ├── sauvegarde.php                      # Sauvegarde SQL complète compressée (.sql.gz, avant migration)
│   └── diagnostic.php                      # Diagnostic CLI PHP ≥ 8.1 / config / PDO / 32 tables / admins
├── includes/                               # 18 bibliothèques serveur + config.local.example.php (bloqué par includes/.htaccess)
│   ├── config.php                          # Résolution de configuration (défauts → env → .json → .php)
│   ├── config.local.example.php            # Modèle de configuration locale
│   ├── version.php                         # Version unifiée EQ_VERSION ('3.3.0') & helper eq_asset()
│   ├── db.php                              # Singleton PDO, eq_query(), eq_db_health(), eq_upsert(), kv_counters
│   ├── accounts.php                        # Création de compte, bcrypt, anti-énumération, mots de passe courants
│   ├── common-passwords.php                # Liste de mots de passe triviaux refusés
│   ├── bootstrap.php                       # Session durcie + EDUQUEST_REM / sessions_appareils, CSRF, eq_csv_cell(), CSP/headers, eq_head_bridge()
│   ├── catalog.php                         # CRUD SQL-First & push-safe (niveaux, filières, matières, succès, règles, événements, site, IA/n8n)
│   ├── gate.php                            # Portail d'accès privé (site_gate) & vérification de session/rôle
│   ├── n8n-client.php                      # Client cURL anti-SSRF pour webhooks n8n (unitaire/lot/validation) + LLM
│   ├── security-log.php                    # Journaux logs_connexion / logs_audit, alertes brute-force, déblocage & purge
│   ├── privacy.php                         # RGPD : effacement complet, export utilisateur, rétention, IP tronquées, clés HMAC
│   ├── csp.php                             # Politique CSP (observation / stricte) & enregistrement des rapports
│   ├── teacher-policy.php                  # Droits et plafonds configurables de l'Espace Enseignant
│   ├── admin-tools.php                     # Contrôle qualité questions, couverture, tables hors schéma & logs PHP
│   ├── backup.php                          # Sauvegarde SQL complète (.sql.gz) partagée CLI / admin
│   ├── totp.php                            # Double authentification admin TOTP (RFC 6238, anti-rejeu)
│   ├── state.php                           # Mapping localStorage ⇄ SQL + helpers stdClass + garde-fous anti-triche
│   └── questions.php                       # CRUD questions_bank, SHA-1 dedup (`question_hash`), 6 types & correction serveur Levenshtein
├── api/                                    # 18 routes JSON / multipart (POST + Origin + CSRF via eq_api_init, sauf session.php GET/POST et csp-report.php)
│   ├── admin-tools.php                     # Admin : contrôle qualité, recalcul chapitres, tables hors schéma, sauvegardes SQL, 2FA TOTP, mdp oubliés
│   ├── ai.php                              # Proxy 100 % n8n / Multi-IA (fetch, validate, test) + auto-persistance SQL
│   ├── analytics.php                       # Suivi pédagogique cloisonné par classe/enseignant (summary, export_csv)
│   ├── assignments.php                     # Missions & devoirs (prof : list, create, update, delete, progress ; élève : my_assignments, claim_reward)
│   ├── auth.php                            # login, register, logout, sessions, export/delete RGPD, forgot_password, lock/unlock_admin, me, profile, verify_pin
│   ├── catalog.php                         # Admin/enseignant : catalogue SQL, site/IA, teacher_policy, corbeille/snapshot, événements, status & run_migrations
│   ├── classes.php                         # Classes & groupes, codes aléatoires 8 car. & invitations (accept/decline/cancel)
│   ├── csp-report.php                      # Collecteur de rapports CSP (Content-Security-Policy-Report-Only) → table `csp_rapports`
│   ├── gate.php                            # Portail d'accès privé (status, unlock, lock_session, toggle, save, revoke)
│   ├── logs.php                            # Admin : logs_connexion / logs_audit, brute-force, rétention RGPD, déblocage, purge, CSV
│   ├── members.php                         # CRUD membres, get_game_data/save_game_data, suspend, reset_temp_password & promote_batch
│   ├── questions.php                       # Admin/enseignant : CRUD questions_bank, génération n8n, import/export & signalements
│   ├── quiz.php                            # Liste questions SQL (list), correction serveur (check) & signalements (report_question)
│   ├── session.php                         # Reprise silencieuse de session (GET) via EDUQUEST_REM et rafraîchissement CSRF
│   ├── sync.php                            # Synchronisation transactionnelle localStorage → MySQL
│   ├── teacher.php                         # Espace Enseignant (overview, policy, class_dashboard, student_detail, coups de pouce, carnet, comptes, CSV)
│   ├── teacher-messages.php                # Annonces & messages (prof : list, send, toggle_pin, delete ; élève : inbox, mark_read)
│   └── upload.php                          # Upload sécurisé d'images admin (MIME + getimagesizefromstring + GD) → table `medias`
└── js/
    ├── server-sync.js                      # Pont SQL-First (dbMode, catalog, postApi(), file persistée)
    ├── ai-provider.js                      # Délègue au proxy `api/ai.php` (n8n / pool IA) avec repli local
    ├── admin/                              # 14 panneaux modulaires admin (system, system-tools, questions, bank-health, chapters-recalc, logs, csp, totp, teacher-policy, analytics, classes, events, js-sql-importer, member-data-modal)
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
       version: '3.2.0',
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

Le script canonique [`sql/schema.sql`](../sql/schema.sql) crée de façon idempotente **32 tables** et **0 vue** (collation `utf8mb4_unicode_ci`, compatible MariaDB 10.4+ / MySQL 8.0+ en mode strict `ONLY_FULL_GROUP_BY`, colonnes push-safe `modifie_par_admin` et `supprime`) :

| Table | Rôle principal |
|---|---|
| `joueurs` | Comptes : `email` (UNIQUE), `username`, `password_hash` (bcrypt), `role` (`eleve`/`enseignant`/`admin`), `statut` (`actif`/`suspendu`), `motif_suspension`, `doit_changer_mdp`, `niveau`, `filiere`, `xp`, `coins`, `streak`, `max_streak`, `cree_le`, `derniere_cnx` |
| `parametres` | Options du joueur (1 ligne par clé autorisée ; `type_valeur` = `string` ou `json`) |
| `progression` | 1 ligne par `(joueur_id, matiere, niveau, niveau_num)` débloqué ou réussi (`etoiles` 0–3, `debloque`, `termine_le`) |
| `quetes_journalieres` | État JSON complet des missions quotidiennes par `(joueur_id, date_quete)` et flag `bonus_reclame` |
| `inventaire` | Potions consommables (`categorie = 'booster'`, `quantite`) et articles boutique (`categorie = 'article'`, `equipe`) |
| `donnees_joueur` | Blocs JSON : `streak`, `boosters_history`, `attempts` (anti-triche), `adaptive` (anti-répétition 240 signatures) |
| `configuration_globale` | Blocs serveur JSON/secret : `admin_data`, `admin_security` (PIN hash + délai d'inactivité), `admin_audit`, `site_gate`, `sql_seed_state`, `remember_secret` (clé HMAC-SHA256 pour `EDUQUEST_REM`) |
| `configuration_site`, `configuration_ia` | Paramètres site et configuration IA/n8n avec `modifie_par_admin` (push-safe, secrets protégés serveur) |
| `niveaux_config`, `filieres_config`, `matieres_config` | Catalogue scolaire SQL prioritaire (9 niveaux, 19 filières, 47 matières officielles) avec `modifie_par_admin` et `supprime` |
| `succes_config`, `regles_jeu_config` | Référentiel SQL des 79+ succès et des règles/barèmes de jeu (`modifie_par_admin`, `supprime`) |
| `medias` | Images téléversées en admin (`nom`, `type_mime`, `taille`, `donnees` `MEDIUMBLOB`, `joueur_id`), servies par `media.php?id=N` |
| `questions_bank` | Banque de questions SQL prioritaire (6 types : `qcm`, `vrai_faux`, `reponse_courte`, `texte_a_trous`, `texte_a_choix`, `drag_and_drop`), `filiere`, `chapitre`, `difficulte`, `source` (`manual`/`n8n`/`ai`/`import_js`/`import_file`), `question_hash` (déduplication SHA-1), `actif` |
| `logs_connexion` | Journal complet de toutes les tentatives d'auth (succès + échecs + 429) indexé par `(ip, cree_le)` et `(email_tente, cree_le)` |
| `logs_audit` | Journal d'audit des actions administrateur (acteur, action, cible, détail, IP, date) |
| `kv_counters` | Compteurs rate-limiting anti-brute-force à fenêtre glissante |
| `signalements_questions` | File de modération des erreurs signalées sur les questions par les élèves (`ouvert`, `corrige`, `ignore`) |
| `classes_groupes`, `classes_membres`, `classes_invitations` | Classes / groupes réels avec `code_invitation` aléatoire 8 car., professeur référent (`prof_id`), appartenance des élèves et invitations en attente d'acceptation par l'élève (lot 4) |
| `sessions_appareils` | Sessions persistantes révocables par appareil (sélecteur + validateur haché, lot 5) |
| `csp_rapports` | Rapports de violation CSP collectés en mode observation (`api/csp-report.php`, lot 8) |
| `questions_historique` | Historique individuel des réponses aux questions SQL (alimenté par `api/quiz.php`, lu par l'Espace Enseignant et `api/analytics.php`) |
| `notes_enseignant` | Carnet de suivi privé prof → élève (jamais visible par l'élève) |
| `devoirs_missions`, `devoirs_suivi` | Missions & devoirs assignés par un enseignant et avancement / récompense par élève |
| `messages_prof`, `messages_prof_lus` | Annonces de classe, conseils et encouragements, avec accusés de lecture |
| `evenements_config` | Événements planifiés datés (`date_debut`, `date_fin`, `xp_mult`, `coins_mult`, `matiere_id`, `filieres_json`) |

> **Note :** aucune table `lecons_manuelles` et aucune vue SQL ne figurent dans `sql/schema.sql`. La persistance de connexion 30 jours repose sur `EDUQUESTSID` + `sessions_appareils` (avec cookie HttpOnly `EDUQUEST_REM` révocable par appareil). La table externe optionnelle `profils` (workflows n8n) est tolérée lorsqu'elle existe sans être requise par le schéma canonique. `questions_historique` fait partie du schéma canonique.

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

### A. `api/auth.php` & `api/session.php`
| Route / `action` | Paramètres | Effet / Réponse |
|---|---|---|
| `GET api/session.php` | — | Restaure silencieusement la session jeu via `EDUQUEST_REM` (sans déverrouiller le panneau admin) et renvoie `{ ok, csrf, user, adminPanelUnlocked, gateLocked, serverTime }` |
| `login` | `{ email, password }` | Vérifie le compte (rate-limit 8/mail+IP, 40/mail global, 30/IP), régénère session + CSRF, émet `EDUQUEST_REM` et renvoie `{ user, role, pinRequired, state, generatedAt }` |
| `register` | `{ email, username, password }` | Crée un compte `eleve` (si `allowRegistration !== false`, rate-limit 10/IP/h) et ouvre la session |
| `logout` | `{}` | Détruit la session joueur, efface `EDUQUEST_REM`, régénère l'ID et fait tourner le jeton `{ ok: true, csrf }` |
| `lock_admin` | `{}` | Verrouille immédiatement le panneau admin (`unset admin_panel_ok, pin_ok, admin_last_active`) sans fermer la session jeu |
| `unlock_admin` | `{ password, pin? }` | Déverrouille `admin.php` pour un compte `admin` déjà connecté (sans fermer la session jeu en cas d'échec) |
| `ping_admin` | `{}` | Rafraîchit le minuteur d'inactivité du panneau admin (`admin_last_active`) |
| `me` | `{}` | Retourne l'utilisateur courant, `inactivityMinutes` et son `state` actualisé |
| `profile` | `{ patch: { username?, password?, currentPassword? } }` | Modifie pseudo et/ou mot de passe (mot de passe actuel exigé pour un élève ; politique robuste `eq_validate_admin_password` pour `enseignant` et `admin` + PIN pour `admin`) |
| `verify_pin` | `{ pin }` | Vérifie le code PIN admin (PBKDF2/SHA-256, max 5 essais) et déverrouille le panneau admin |

### B. `api/members.php` *(administrateur, ou capacités `students.view` pour `list`/`get_game_data`/`promote_batch`)*
| `action` | Paramètres | Effet |
|---|---|---|
| `list` | `{}` | Liste des membres + statistiques (scopée aux classes du professeur si `enseignant` ; non-staff : `data: []` et `adminCount: 0|1`) |
| `create` | `{ email, username, password, role }` | Crée un compte `eleve`, `enseignant` ou `admin` (politique mot de passe robuste si staff) + audit |
| `update` | `{ email, patch: { username?, password?, role? } }` | Met à jour le compte (interdit de rétrograder son propre compte ou le dernier admin) |
| `update_data` | `{ email, patch: { niveau?, filiere?, xp?, coins?, resetProgress? } }` | Modifie les données de jeu en transaction (synchronise `parametres` ; `resetProgress` remet les pièces à `eq_starting_coins()`) |
| `get_game_data` / `save_game_data` | `{ email, data? }` | Lecture et édition complète de progression (xp, coins, niveau, filière, étoiles par matière, quêtes, succès, boutique, boosters) sans données personnelles |
| `suspend` / `reset_temp_password` | `{ email, ... }` | Suspend/réactive un compte (avec motif) ou génère un mot de passe provisoire (`doit_changer_mdp = 1`) |
| `promote_batch` | `{ classeId?, targetNiveau, targetFiliere? }` | Passage de classe groupé (avec garde-fous sur `classeId` et synchronisation `parametres`) |
| `delete` | `{ email }` | Suppression transactionnelle RGPD (`ON DELETE CASCADE`) + purge éventuelle des tables externes `profils` et `questions_historique` |

### C. `api/sync.php` *(joueur connecté)*
- **Corps :** `{ csrf, changes: { "<clé eduquest_*>": "<valeur>" | null } }` (max 50 clés élève / 200 admin, rate-limit 60 req/min).
- **Réponse :** `{ ok: true, applied: string[], ignored: string[], serverTime: int }`. Chaque clé s'exécute dans sa propre transaction PDO via `eq_apply_change()`.

### D. `api/quiz.php` *(questions SQL, correction serveur & signalements)*
- `action: 'list'` : renvoie `{ ok: true, dbMode, questions, count }` filtré par `matiere`, `level`, `filiere`, `limit` (sans jamais exposer les bonnes réponses).
- `action: 'check'` : `{ bankId: int, answer: mixed }` (rate-limit 60 req/min) → `{ ok: true, isCorrect: bool, explanation: string, answerKey: object }`.
- `action: 'report_question'` : enregistre un signalement élève dans `signalements_questions` (rate-limit 15/h).

### E. `api/ai.php` *(proxy 100 % n8n / Multi-IA anti-SSRF & auto-persistance SQL)*
| `action` | Accès | Effet |
|---|---|---|
| `fetch` | Joueur connecté (30 req/min, quota 300/j) | Sélectionne un connecteur actif (`n8n_webhook`, `openai_compatible`, `gemini`), génère une question avec en-tête secret n8n (`n8nAuthHeader`/`n8nAuthToken`), la persiste automatiquement dans `questions_bank` si `autoSaveGeneratedToSql` est actif (`actif = 1` si admin, `0` sinon), stocke la clé en `$_SESSION['ai_pending'][$qid]` et renvoie l'énoncé public (`bankId`, `savedToSql`) |
| `validate` | Joueur connecté / Visiteur | Consomme `$_SESSION['ai_pending'][$qid]` (usage unique), corrige côté serveur (ou via `validateEndpoint` n8n avec en-tête secret) et renvoie `{ isCorrect, explanation, answerKey }` |
| `test` | Administrateur | Mesure la latence et valide le format de réponse du workflow n8n ou d'un fournisseur précis (`providerId`) |

### F. `api/questions.php` *(admin / enseignant — gestion `questions_bank`, lots n8n & signalements)*
- `list`, `create`, `update`, `delete` (`id` ou `ids[]`), `toggle` (`actif`), `generate_n8n` (1 à 20 questions via n8n → SQL), `import_batch` (import JS → SQL), `import_file` (CSV/JSON → SQL, `source = 'import_file'`), `export_csv` (neutralisé par `eq_csv_cell()`), `export_json`, `list_reports`, `resolve_report`.

### G. `api/catalog.php` *(admin / enseignant — catalogue SQL push-safe, événements & migrations)*
- `status` (`dbMode`, `db: eq_db_health()`, `pushSafe`, `seedState`, `aiConfigured`), `get_all`, `save_level`/`delete_level`, `save_filiere`/`delete_filiere`, `save_subject`/`delete_subject`, `save_badge`/`delete_badge`, `save_rule`, `import_subjects_batch`/`import_badges_batch`/`import_rules_batch`, `save_site_config`, `save_ai_config` (préserve `__SERVER_SECRET__` et `{}` via `eq_get_global_object()`), `run_migrations`, `list_trash`/`restore_item`/`purge_item`, `export_snapshot`/`import_snapshot`, `list_events`/`save_event`/`delete_event`.

### H. `api/analytics.php` & `api/classes.php` *(suivi pédagogique & classes réelles)*
- `api/analytics.php` : `summary` et `export_csv` (neutralisé par `eq_csv_cell()`) strictement cloisonnés aux classes du professeur connecté pour les `enseignant` (y compris `hardQuestions`).
- `api/classes.php` : `my_classes`, `join`, `leave` (élèves) et `list`, `teachers`, `create`, `update`, `archive`, `add_member`, `add_members_batch`, `duplicate`, `transfer_member`, `regen_code`, `delete`, `members`, `remove_member` (admin / enseignant, cloisonné aux classes du professeur).

### H bis. Espace Enseignant : `api/teacher.php`, `api/assignments.php`, `api/teacher-messages.php`
- Réservées au rôle `enseignant` (capacité `teacher.panel`) et aux admins, sauf les actions élève `my_assignments`, `claim_reward`, `inbox` et `mark_read`.
- Référence complète des actions, paramètres, limites de débit et événements d'audit : [ESPACE_ENSEIGNANT.md](ESPACE_ENSEIGNANT.md).

### I. `api/logs.php`, `api/gate.php`, `api/upload.php` & `media.php`
- `api/logs.php` : `list_auth` (avec résumé `bruteforce`), `list_audit`, `unblock`, `purge` (`days`, min 7), `export_csv` (UTF-8 BOM, `;`, neutralisé via `eq_csv_cell()`).
- `api/gate.php` : `status`, `unlock` (rate-limit + logs), `lock_session`, `toggle`, `save`, `revoke`.
- `POST api/upload.php` (`multipart/form-data`, champ `image`, max 2 Mo, PNG/JPEG/GIF/WebP, contrôle `finfo` + `getimagesizefromstring()` + ré-encodage GD) → `{ ok: true, url: "media.php?id=12" }`.
- `GET media.php?id=12` contrôle `site_gate` (avec `statut`, `pwfp` et HTTPS proxy-aware) et sert le blob avec cache immuable 1 an et `CSP: default-src 'none'; sandbox`.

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
5. Exécute **`php outils/diagnostic.php`** pour valider la liaison MySQL et les 32 tables immédiatement après déploiement.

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
1. Démarrer MySQL (tâche VS Code ou panneau XAMPP), créer la base `eduquest` et exécuter `sql/schema.sql`.
2. Copier `includes/config.local.example.php` en `includes/config.local.php` (ou laisser les valeurs XAMPP par défaut).
3. Lancer `Ctrl+Shift+B` (ou `php -S 127.0.0.1:8000 outils/dev-router.php`) puis ouvrir `http://127.0.0.1:8000/index.php`.

---

## 11. Intégration n8n (Contrat Webhook & Base SQL)

### Contrat HTTP du nœud Webhook n8n (`includes/n8n-client.php`)
- **Méthode :** `POST` `Content-Type: application/json`
- **Authentification :** en-tête configurable dans `admin.php → Réglages → Pool Multi-IA` (`n8nAuthHeader`, par défaut `X-N8N-Token`, avec la valeur `n8nAuthToken`).
- **Payload envoyé (génération unitaire `mode: "single"` ou lot `mode: "batch"`, `count: 1..20`) :**
  ```json
  {
    "source": "eduquest",
    "version": "3.2.0",
    "mode": "batch",
    "count": 5,
    "subjectId": "maths",
    "subjectName": "Mathématiques",
    "index": 0,
    "niveau": "3eme",
    "niveauBand": "college",
    "filiere": "",
    "chapitre": "Théorème de Pythagore",
    "difficultyTier": "standard",
    "type": "",
    "avoidQuestions": ["..."],
    "salt": 0
  }
  ```
- **Réponse attendue :** un objet JSON unique (ou `{ "questions": [ ... ] }` / tableau JSON pour un lot) contenant `{ type, q, opts, correct, answer, accepted, pairs, items, targets, blanks, choices, textWithBlanks, hint, exp, title }`. Chaque question valide est normalisée, dédupliquée (`question_hash` SHA-1) et insérée dans `questions_bank` (`source = 'n8n'`).

### Tables SQL principales & optionnelles avec n8n

| Table | Usage côté EDUQUEST |
|---|---|
| `questions_bank` | Source **prioritaire #1** des questions (6 types, `actif = 1`, `source`, `question_hash`). Auto-alimentée par `api/ai.php` et `api/questions.php` (`generate_n8n`). |
| `kv_counters` | Rate-limiting anti-brute-force (`eq_*`, déblocable depuis `admin.php → Logs & Sécurité`). |
| `profils` *(optionnelle)* | Synchronisée si présente par `eq_sync_profil()` (`user_id = joueurs.id`, `niveau_global`, `preferences`). |
| `questions_historique` | Alimentée lors de la correction `api/quiz.php`, consultée par l'Espace Enseignant et `api/analytics.php` (`hardQuestions`), purgée à la suppression de compte (RGPD). |

---

## 12. Dépannage & diagnostic CLI

```bash
php outils/diagnostic.php
```

| Symptôme | Cause probable et action |
|---|---|
| Console : « Base de données indisponible : le jeu fonctionne en mode local » | Identifiants MySQL incorrects, service MySQL arrêté, `config.local.json`/`php` absent ou `sql/schema.sql` non exécuté. |
| HTTP `419` « Session expirée : rechargez la page » | Expiration de session PHP ou onglet resté ouvert longtemps : recharger la page renouvelle le jeton CSRF. |
| HTTP `429` « Trop de tentatives » | Limiteur anti-force brute actif : attendre la fin de la fenêtre ou purger la clé `eq_*` correspondante dans `kv_counters`. |
| HTTP `403` sur `api/members.php` ou `api/upload.php` | Compte non admin, code PIN non validé (`verify_pin`) ou délai d'inactivité admin expiré. |
| Questions `questions_bank` absentes | Vérifier `actif = 1`, la correspondance `matiere` (id ou nom) et `level` (`6eme` … `terminale`, `bts1`, `bts2`). |
