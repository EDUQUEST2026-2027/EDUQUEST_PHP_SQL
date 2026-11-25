# Backend PHP & MySQL — EDUQUEST v2.0.0

Ce document explique **tout le fonctionnement serveur** d'EDUQUEST : comment le jeu (écrit en JavaScript) est relié à la base MySQL, quelles tables sont utilisées, quelles routes d'API existent, comment la sécurité est assurée et comment le site est déployé sur AlwaysData.

> Tout le code est open source et commitable. Les **seules** informations qui ne sont jamais dans le dépôt sont les identifiants MySQL (voir [§ 8](#8-ce-qui-nest-pas-dans-le-dépôt-et-pourquoi)).

---

## Sommaire

1. [Vue d'ensemble](#1-vue-densemble)
2. [Arborescence du backend](#2-arborescence-du-backend)
3. [Cycle de vie d'une page](#3-cycle-de-vie-dune-page)
4. [Base de données](#4-base-de-données)
5. [Correspondance clés du jeu ⇄ tables](#5-correspondance-clés-du-jeu--tables)
6. [Routes d'API](#6-routes-dapi)
7. [Sécurité](#7-sécurité)
8. [Ce qui n'est pas dans le dépôt (et pourquoi)](#8-ce-qui-nest-pas-dans-le-dépôt-et-pourquoi)
9. [Déploiement GitHub → AlwaysData](#9-déploiement-github--alwaysdata)
10. [Développement en local](#10-développement-en-local)
11. [Intégration n8n](#11-intégration-n8n)
12. [Dépannage](#12-dépannage)

---

## 1. Vue d'ensemble

Le moteur du jeu (`js/app.js`, `js/db.js`, …) a été conçu pour lire et écrire ses données dans le `localStorage` du navigateur. Plutôt que de réécrire ces ~1 Mo de JavaScript, le backend PHP **alimente** ce `localStorage` depuis MySQL et **récupère** chaque modification :

```text
                ┌──────────────────────────── Navigateur ────────────────────────────┐
                │                                                                     │
 MySQL ──PHP──▶ │ window.EDUQUEST_SERVER ──▶ js/server-sync.js ──▶ localStorage ◀──▶ jeu (app.js, db.js…)
   ▲            │   (état du joueur)          (hydratation)          │                 │
   │            │                                                    │ setItem()        │
   │            │                          js/server-sync.js ◀───────┘ (interception)   │
   │            └──────────────────────────────────┬──────────────────────────────────┘
   │                                               │ POST api/sync.php (file d'attente)
   └────────────── includes/state.php ◀────────────┘
```

- **Joueur connecté** : ses données sont lues dans MySQL à chaque page et toute modification y est renvoyée.
- **Invité** (non connecté) : le jeu reste jouable, les données restent dans le navigateur (aucune synchronisation).
- **Base indisponible** : le site bascule automatiquement en mode local (comme la version 1.x).

---

## 2. Arborescence du backend

```text
├── index.php, dashboard.php, map.php,      # Pages : require includes/bootstrap.php
│   admin.php, credits.php, legal.php       #         + eq_head_bridge() dans le <head>
├── creation_tables.txt                     # Commandes SQL de création des tables (phpMyAdmin)
├── .htaccess                               # index.php par défaut, fichiers sensibles interdits, redirections .html → .php
├── .github/workflows/deploy.yml            # Déploiement automatique sur AlwaysData
├── outils/diagnostic.php                   # Vérification de la liaison à la base (SSH uniquement)
├── includes/                               # Code PHP non accessible depuis le web (includes/.htaccess)
│   ├── config.php                          # Lecture de la configuration (aucun mot de passe dedans)
│   ├── config.local.example.php            # Modèle de configuration locale
│   ├── db.php                              # Connexion PDO MySQL, eq_query(), eq_upsert(), compteurs kv_counters
│   ├── bootstrap.php                       # Session, CSRF, utilisateur connecté, réponses JSON, eq_head_bridge()
│   ├── accounts.php                        # Création de compte, vérification / hachage des mots de passe
│   ├── state.php                           # Correspondance clés du jeu ⇄ tables (lecture et écriture)
│   └── questions.php                       # Lecture de questions_bank → leçons du jeu
├── api/
│   ├── auth.php                            # Connexion, inscription, déconnexion, profil, code PIN admin
│   ├── members.php                         # Gestion des comptes (panneau admin)
│   ├── sync.php                            # Enregistrement des données modifiées par le jeu
│   └── upload.php                          # Envoi d'une image (admin) → table medias
├── media.php                               # Affiche une image de la table medias
└── js/
    ├── server-sync.js                      # Pont localStorage ⇄ MySQL (chargé avant les scripts du jeu)
    └── db.js                               # Bascule auth / membres / PIN vers l'API PHP quand le serveur est présent
```

---

## 3. Cycle de vie d'une page

1. **`includes/bootstrap.php`** (première ligne de chaque page) : ouvre la session PHP (`EDUQUESTSID`, HttpOnly, SameSite=Lax, Secure en HTTPS), crée le jeton CSRF, envoie `Cache-Control: no-store`.
2. **`eq_head_bridge()`** dans le `<head>` : construit l'état du joueur (`eq_build_state()`) et l'injecte :
   ```js
   window.EDUQUEST_SERVER = {
     apiBase: 'api/', csrf: '…', user: { id, email, username, role } | null,
     state: { 'eduquest_opts_u_…': '…', 'eduquest_prog_u_…_maths_6eme': '…', … },
     generatedAt: 1764080000000,      // horodatage serveur (ms)
     questions: [ { m: 'maths', l: '6eme', q: { type: 'qcm', … } } ]   // dashboard.php et map.php
   };
   ```
3. **`js/server-sync.js`** (chargé juste après) :
   - recopie `state` dans le `localStorage` (les clés du joueur absentes côté serveur sont supprimées) ;
   - écrit la session (`eduquest_session`) à partir de `user` ;
   - intercepte `localStorage.setItem/removeItem` : chaque clé synchronisable modifiée est mise dans une **file d'attente persistée** (`eduquest_sync_pending`) puis envoyée à `api/sync.php` (regroupée, ~0,7 s après la dernière modification, et à la fermeture de la page).
4. Les scripts du jeu démarrent et lisent le `localStorage` comme avant.

**Protection contre la perte de données :**
- une clé en attente d'envoi n'est **jamais écrasée** par la version du serveur ; elle est renvoyée au chargement suivant ;
- une page plus ancienne que les dernières données reçues (ex. servie depuis le cache hors-ligne) est détectée grâce à `generatedAt` / `eduquest_sync_stamp` et n'écrase rien ;
- à la déconnexion, les modifications en attente sont envoyées avant la fermeture de la session.

---

## 4. Base de données

Les tables du site se créent en collant [`creation_tables.txt`](../creation_tables.txt) dans l'onglet **SQL** de phpMyAdmin (idempotent : `IF NOT EXISTS`, `INSERT IGNORE`).

| Table | Rôle |
|---|---|
| `joueurs` | Comptes : `email`, `username`, `password_hash` (bcrypt), `role` (`eleve` / `admin`), `niveau`, `filiere`, `xp`, `coins`, `streak`, `max_streak`, `cree_le`, `derniere_cnx` |
| `parametres` | Options de jeu (une ligne par option ; `type_valeur` = `string` ou `json`) |
| `progression` | Une ligne par niveau débloqué ou réussi : `matiere`, `niveau` (classe), `niveau_num` (1–100), `etoiles` (0–3), `debloque`, `termine_le` |
| `quetes_journalieres` | État complet des missions du jour (JSON) par date, `bonus_reclame` |
| `inventaire` | Potions (`categorie = 'booster'`, `quantite`) et articles achetés (`categorie = 'article'`, `equipe`) |
| `donnees_joueur` | Données JSON : `streak`, `boosters_history`, `attempts` (anti-triche), `adaptive` (anti-répétition) |
| `configuration_globale` | Configuration complète du panneau admin (`admin_data`), sécurité admin (`admin_security`), journal d'audit (`admin_audit`) |
| `configuration_site` / `configuration_ia` | Copies lisibles de `siteConfig` / `aiConfig`, mises à jour à chaque enregistrement admin |
| `matieres_config` / `lecons_manuelles` | Référentiel des 43 matières officielles |
| `medias` | Images envoyées depuis le panneau admin (photos des crédits), servies par `media.php?id=…` |
| Vues `v_progression_joueur`, `v_resume_joueur`, `v_classement_general` | Requêtes prêtes à l'emploi pour phpMyAdmin |

Les colonnes de clé (`parametres.cle`, `progression.matiere/niveau`, `inventaire.item_id`) sont en `utf8mb4_bin` (sensibles à la casse) pour éviter les collisions entre clés du jeu.

Tables du workflow n8n (déjà présentes, non créées par le site) : `profils`, `questions_bank`, `questions_historique`, `session_logs`, `kv_counters`, `kv_cache` — voir [§ 11](#11-intégration-n8n).

---

## 5. Correspondance clés du jeu ⇄ tables

`<scope>` = `u_` + e-mail en minuscules, chaque caractère non alphanumérique remplacé par `_` (même règle que `_userScope()` dans `js/db.js`). Implémentation : `includes/state.php`.

| Clé `localStorage` | Lecture (`eq_build_state`) / écriture (`eq_apply_change`) |
|---|---|
| `eduquest_opts_<scope>` | `parametres` (remplacement complet) + `joueurs.xp` / `joueurs.coins` (depuis `dash_xp` / `dash_coins`) + miroir `inventaire` des articles (`dash_ownedSkins`, `dash_equipped*`) |
| `eduquest_niveau_<scope>` | `joueurs.niveau` (+ mise à jour de `profils`) |
| `eduquest_filiere_<scope>` | `joueurs.filiere` (+ mise à jour de `profils`) |
| `eduquest_prog_<scope>_<matière>_<classe>` | `progression` (lignes ajoutées / modifiées / supprimées ; `termine_le` conservé) |
| `eduquest_quests_<scope>` | `quetes_journalieres` (ligne de la date du jour ; lecture = date la plus récente) |
| `eduquest_boosters_<scope>` | `inventaire` (`categorie = 'booster'`) |
| `eduquest_streak_<scope>` | `donnees_joueur.streak` + `joueurs.streak` / `joueurs.max_streak` |
| `eduquest_boosters_history_<scope>` | `donnees_joueur.boosters_history` |
| `eduquest_attempts_<scope>` | `donnees_joueur.attempts` |
| `eduquest_adaptive_<scope>` | `donnees_joueur.adaptive` |
| `eduquest_admin_data` *(admin)* | `configuration_globale.admin_data` + `configuration_site` + `configuration_ia` |
| `eduquest_admin_security` *(admin)* | `configuration_globale.admin_security` (le hash du PIN n'est jamais renvoyé au navigateur : il est remplacé par le marqueur `server`) |
| `eduquest_admin_audit` *(admin)* | `configuration_globale.admin_audit` |

Une valeur `null` (clé supprimée par le jeu) supprime les lignes correspondantes.

---

## 6. Routes d'API

Toutes les routes sont en **POST JSON** et exigent le jeton CSRF (en-tête `X-CSRF-Token` ou champ `csrf`). Réponse : `{ ok: true, … }` ou `{ ok: false, error: "message" }` avec un code HTTP adapté (400, 401, 403, 404, 409, 419 session expirée, 429 trop de tentatives, 503 base indisponible).

### `api/auth.php`

| `action` | Corps | Réponse |
|---|---|---|
| `login` | `{ email, password }` | `{ user, username, role, pinRequired, state, generatedAt }` |
| `register` | `{ email, username, password }` | idem `login` (refusé si `siteConfig.allowRegistration === false`) |
| `logout` | `{}` | `{ ok: true }` (le jeton CSRF reste valide) |
| `me` | `{}` | `{ user, state, generatedAt }` |
| `profile` | `{ patch: { username?, password? } }` | `{ data: user }` |
| `verify_pin` | `{ pin }` | `{ state, generatedAt }` — valide le code PIN admin pour la session |

### `api/members.php` (administrateur)

| `action` | Corps | Effet |
|---|---|---|
| `list` | `{}` | Liste des comptes avec classe, filière, XP, pièces, nombre de succès. Un non-admin ne reçoit que `adminCount`. |
| `create` | `{ email, username, password, role }` | Crée un compte élève ou admin (mot de passe admin : 8 car. min., lettre + chiffre) |
| `update` | `{ email, patch: { username?, password?, role? } }` | Impossible de rétrograder le dernier admin |
| `update_data` | `{ email, patch: { niveau?, filiere?, xp?, coins?, resetProgress? } }` | `resetProgress` vide progression, quêtes, potions et données de jeu |
| `delete` | `{ email }` | Supprime le compte (cascade) + ses lignes `profils` / `questions_historique` |

### `api/upload.php` (administrateur)

`POST multipart/form-data`, champ `image` (PNG, JPEG, GIF ou WebP, 2 Mo max, type vérifié dans le contenu du fichier) → `{ ok: true, url: "media.php?id=12" }`. Utilisé par l'onglet Crédits : seule l'adresse de l'image est enregistrée dans la configuration, ce qui évite de saturer le stockage du navigateur (environ 5 Mo).

### `api/sync.php` (joueur connecté)

```json
{ "csrf": "…", "changes": { "eduquest_opts_u_eleve_ecole_fr": "{\"dash_xp\":\"120\"}", "eduquest_boosters_u_eleve_ecole_fr": null } }
```
Réponse : `{ ok, applied: [clés enregistrées], ignored: [clés refusées ou invalides], serverTime }`. Chaque clé est traitée dans sa propre transaction ; une clé qui n'appartient pas au joueur connecté (ou une clé admin envoyée par un non-admin) est ignorée.

---

## 7. Sécurité

| Sujet | Mesure |
|---|---|
| Mots de passe | `password_hash()` (bcrypt), jamais stockés ni renvoyés en clair. Rehachage automatique si l'algorithme évolue. |
| Premier admin créé à la main | Un mot de passe saisi en clair dans phpMyAdmin est accepté **une fois** puis remplacé par son hash bcrypt (`eq_check_password`, `includes/accounts.php`). |
| Création d'admins | Aucun écran public : seul un admin connecté peut créer d'autres comptes admin (onglet Membres). |
| Sessions | Cookie `EDUQUESTSID` HttpOnly, SameSite=Lax, Secure en HTTPS, identifiant régénéré à la connexion / déconnexion. |
| CSRF | Jeton aléatoire de 256 bits vérifié par `hash_equals` sur chaque route d'API. |
| Force brute | `kv_counters` : 8 échecs par e-mail et 30 par IP sur 15 min, 5 essais de PIN admin. |
| Droits admin | Revérifiés côté serveur à chaque requête (`eq_is_admin`) ; si un code PIN est activé, il doit être validé par `verify_pin` pour la session. |
| Injection SQL | Requêtes préparées PDO partout (`eq_query`, `eq_upsert`). |
| XSS | Contenus injectés en JSON avec `JSON_HEX_TAG` ; les questions sont échappées par `QuizEngine`. |
| Fichiers | `includes/` et `tests/` interdits par `.htaccess` ; `.git`, fichiers cachés, `*.sql`, `*.md`, `*.zip`, `package.json`, `creation_tables.txt` interdits depuis le web. |
| Cache | Pages en `Cache-Control: no-store` ; le service worker ne met jamais `api/` en cache. |

---

## 8. Ce qui n'est pas dans le dépôt (et pourquoi)

| Fichier ignoré (`.gitignore`) | Raison |
|---|---|
| `includes/config.local.json` | Contient le mot de passe MySQL. **Généré sur le serveur** par le workflow à partir des secrets GitHub. |
| `includes/config.local.php` | Configuration facultative pour travailler en local (copie de `config.local.example.php` avec vos identifiants). |
| `*.zip` | Archives et sauvegardes locales (l'historique git suffit). |

Tout le reste (code, schéma SQL, workflow, documentation) est versionné.

**Ordre de lecture de la configuration** (`includes/config.php`) : valeurs par défaut → variables d'environnement `EDUQUEST_DB_HOST/PORT/NAME/USER/PASS`, `EDUQUEST_DEBUG` → `config.local.json` → `config.local.php`.

---

## 9. Déploiement GitHub → AlwaysData

Le serveur AlwaysData contient un **clone git** du dépôt. Le workflow [`.github/workflows/deploy.yml`](../.github/workflows/deploy.yml), déclenché par un push sur `main` (ou manuellement) :
1. se connecte en SSH (`appleboy/ssh-action`) ;
2. exécute `git fetch origin main` puis `git reset --hard origin/main` dans `DEPLOY_PATH` ;
3. écrit `includes/config.local.json` à partir des secrets (le fichier étant ignoré par git, le `reset` ne l'efface pas).

**Secrets GitHub** (*Settings → Secrets and variables → Actions*) :

| Secret | Contenu |
|---|---|
| `ALWAYSDATA_HOST`, `ALWAYSDATA_USER`, `ALWAYSDATA_SSH_KEY`, `DEPLOY_PATH` | Connexion SSH et dossier du site |
| `DB_HOST` | ex. `mysql-moncompte.alwaysdata.net` |
| `DB_NAME` | ex. `moncompte_eduquest` |
| `DB_USER` | utilisateur MySQL |
| `DB_PASSWORD` | mot de passe MySQL |
| `DB_PORT` *(facultatif)* | si différent de 3306 |

`DB_HOST`, `DB_NAME`, `DB_USER` et `DB_PORT` peuvent aussi être déclarés en **Variables**.

**Première mise en ligne :**
1. Créer les secrets ci-dessus, puis pousser sur `main`.
2. phpMyAdmin → sélectionner la base → onglet **SQL** → coller `creation_tables.txt` → Exécuter.
3. Créer le premier administrateur (requête en commentaire à la fin de `creation_tables.txt`), puis se connecter immédiatement sur `admin.php`.

---

## 10. Développement en local

Prérequis : PHP ≥ 8.0 avec `pdo_mysql` et `mbstring`, MySQL ou MariaDB (XAMPP, WAMP, MAMP, Laragon…).

1. Placer le dépôt dans le dossier web (ex. `htdocs/eduquest`).
2. Créer une base vide `eduquest` dans phpMyAdmin et y exécuter `creation_tables.txt`.
3. Copier `includes/config.local.example.php` en `includes/config.local.php` et renseigner les identifiants (souvent `root` / mot de passe vide ; MAMP : `root` / `root`, port 8889).
4. Ouvrir `http://localhost/eduquest/`.

Alternative sans fichier : définir les variables d'environnement `EDUQUEST_DB_*`.

Tests JavaScript : `npm test` (Node ≥ 18) et `npm run check`. Ces tests chargent les modules sans navigateur : `window.EDUQUEST_SERVER` est absent, ils couvrent donc le mode local.

---

## 11. Intégration n8n

| Table n8n | Utilisation par le site |
|---|---|
| `questions_bank` | **Lue** sur `dashboard.php` et `map.php` (`includes/questions.php`) : les questions `actif = 1` sont ajoutées **après** les questions intégrées de la matière, pour la classe `level`, dans la limite de 100 niveaux. Correspondance de la matière par identifiant (`maths`) ou par nom (`Mathématiques`), sans tenir compte des accents ni de la casse. 3000 questions maximum par page. |
| `profils` | **Écrite** : une ligne par joueur (`user_id` = `joueurs.id`), `niveau_global` et `preferences` (`username`, `niveau`, `filiere`) mis à jour quand ils changent. Les compteurs (`nb_sessions_total`, `taux_reussite_30j`…) restent gérés par n8n. |
| `questions_historique` | Purgée à la suppression d'un compte (RGPD). |
| `kv_counters` | Partagée : le site y stocke ses compteurs anti force brute (clés préfixées `eq_`). |
| `session_logs`, `kv_cache` | Non utilisées par le site. |

Conversion des questions (`eq_bank_to_lesson`) :

| `type` | Champs utilisés | Leçon produite |
|---|---|---|
| `qcm` (défaut) | `options` (JSON array), `bonne_reponse` (texte de l'option, lettre `A`–`Z` ou index 0) | `{ type: 'qcm', opts, correct }` |
| `vrai_faux` | `bonne_reponse` : `vrai/true/1/oui` ou `faux/false/0/non` | `{ type: 'vrai_faux', correct }` |
| `ouvert`, `reponse_courte` | `bonne_reponse` + `reponses_acceptees` (JSON array) | `{ type: 'reponse_courte', accepted }` |

`chapitre` devient le titre du niveau et `explication` l'explication affichée après la réponse. Une ligne inexploitable (bonne réponse introuvable…) est ignorée.

---

## 12. Dépannage

**Premier réflexe :** en SSH sur le serveur, depuis le dossier du site :
```bash
php outils/diagnostic.php
```
Le script (utilisable uniquement en ligne de commande, `outils/` est interdit depuis le web) vérifie PHP, la présence de `includes/config.local.json`, les valeurs de connexion utilisées (sans afficher le mot de passe), la connexion MySQL avec le message d'erreur exact et l'explication, puis les tables et les comptes admin.

| Symptôme | Cause probable |
|---|---|
| Console : « Base de données indisponible : le jeu fonctionne en mode local » | Identifiants MySQL incorrects, `config.local.json` absent (secrets manquants : voir le log du workflow) ou tables non créées. |
| « Session expirée : rechargez la page » (419) | La session PHP a expiré : recharger la page renouvelle le jeton CSRF. |
| « Trop de tentatives de connexion » (429) | Attendre 15 min, ou vider les lignes `eq_login_%` de `kv_counters`. |
| Le premier admin ne peut pas se connecter | Vérifier `role = 'admin'` et que l'e-mail saisi correspond (la casse n'a pas d'importance). |
| Les questions de `questions_bank` n'apparaissent pas | Vérifier `actif = 1`, que `matiere` correspond à l'identifiant ou au nom de la matière et que `level` correspond à la classe choisie (`6eme`, `5eme`, … `terminale`, `bts1`, `bts2`). |
