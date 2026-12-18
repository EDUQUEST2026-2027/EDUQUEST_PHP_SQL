# Guide de Persistance & Schéma des Données — EDUQUEST v3.4.0

EDUQUEST applique le principe **SQL-First (Priorité #1)** avec **Mode Secours JS** uniquement en cas d'indisponibilité de la base :

1. **Mode SQL Prioritaire (`dbMode === 'sql'`) :** les **32 tables MySQL/MariaDB** constituent la source de vérité unique (comptes, classes `classes_groupes`/`classes_membres`/`classes_invitations`, sessions révocables `sessions_appareils`, rapports CSP `csp_rapports`, Espace Enseignant `devoirs_missions`/`devoirs_suivi`/`messages_prof`/`messages_prof_lus`/`notes_enseignant`/`questions_historique`, signalements `signalements_questions`, événements `evenements_config`, catalogue scolaire `niveaux_config`/`filieres_config`/`matieres_config`, succès `succes_config`, règles `regles_jeu_config`, banque `questions_bank`, réglages `configuration_site`/`configuration_ia`/`configuration_globale`, journaux `logs_connexion`/`logs_audit`). La persistance de session 30 jours repose sur `EDUQUESTSID` + `sessions_appareils` / cookie HttpOnly `EDUQUEST_REM`. Au chargement, `js/server-sync.js` impose le catalogue et les réglages SQL en écrasant tout `localStorage` global périmé, et récupère silencieusement un jeton CSRF frais via `GET api/session.php` en cas de réponse HTTP 419 après veille prolongée. Les modifications admin portent `modifie_par_admin = 1` ou `supprime = 1` pour résister aux futurs `git push`.
2. **Mode Secours JS (`dbMode === 'fallback'`) :** si MySQL est inaccessible, l'application bascule automatiquement sur les fichiers JS statiques (`js/core/curriculum.js`, `js/question-bank.js`, `js/admin-store.js`) et le `localStorage` cloisonné par compte.

---

## 1. Clés `localStorage` et `sessionStorage`

Toutes les clés applicatives sont préfixées par `eduquest_`. Le suffixe `<scope>` vaut `guest` pour un invité, ou `u_<email_normalise>` pour un compte connecté (règle identique entre `_userScope()` dans `js/db.js` et `eq_scope()` dans `includes/state.php`).

### A. Données cloisonnées par utilisateur (`<scope>`)

| Clé | Type | Description & Correspondance SQL |
|---|---|---|
| `eduquest_opts_<scope>` *(invité : `eduquest_options`)* | `Object` | Préférences UI/audio (30 clés autorisées : audio, chrono, particules, animations, éco-énergie, apparence, `dash_xp`, `dash_coins`, `dash_total_score`, `dash_badges`, `dash_progress`, `dash_ownedSkins`, `dash_equipped*`, `dash_quests_collapsed`, `mobile_bottom_nav_hidden`) → tables `parametres`, `joueurs` et miroir `inventaire` |
| `eduquest_niveau_<scope>` *(invité : `eduquest_niveau`)* | `String` | Classe active (`6eme` → `terminale`, `bts1`, `bts2`) → `joueurs.niveau` + `parametres.niveau_actuel` *(+ `profils` si présente)* |
| `eduquest_filiere_<scope>` *(invité : `eduquest_filiere`)* | `String` | Filière lycée/BTS active parmi les **19 voies officielles** cohérentes avec la classe (`bac_pro_ciel` et `bts_ciel` distincts) → `joueurs.filiere` + `parametres.filiere_actuelle` *(+ `profils` si présente)* |
| `eduquest_prog_<scope>_<matiere>_<niveau>` | `Object` | Progression détaillée par matière et par classe (`{ levels: { "1": { unlocked: true, stars: 3 }, ... } }`) → table `progression` |
| `eduquest_quests_<scope>` *(invité : `eduquest_daily_quests`)* | `Object` | État des 3 missions quotidiennes et coffre bonus du jour → table `quetes_journalieres` |
| `eduquest_boosters_<scope>` | `Object` | Stock des 5 potions consommables (`boost-xp`, `boost-shield`, `boost-coins`, `boost-time`, `boost-combo`) → table `inventaire` (`categorie='booster'`) |
| `eduquest_boosters_history_<scope>` | `Object` | Historique `{ acquired: {}, used: {} }` pour l'attribution des succès → `donnees_joueur.boosters_history` |
| `eduquest_streak_<scope>` | `Object` | Série de victoires et combo (`{ count, best, combo, maxCombo, lastPlayedDate }`) → `donnees_joueur.streak` + `joueurs.streak/max_streak` |
| `eduquest_attempts_<scope>` | `Object` | Suivi anti-triche par niveau (erreurs persistées, bouclier consommé, sel anti-répétition, signatures ratées) → `donnees_joueur.attempts` |
| `eduquest_adaptive_<scope>` | `Object` | Historique anti-répétition FIFO (jusqu'à 240 signatures) et palier adaptatif par `(matière, classe)` → `donnees_joueur.adaptive` |

> **Synthèse de niveau & Bilan des compétences (`js/core/skills-summary.js`) :** ne crée aucune clé supplémentaire ; le moteur calcule en temps réel (de manière pure et déterministe) le rang, le score global `/100`, les 5 piliers du radar SVG et les points forts/axes de progrès à partir des progressions (`eduquest_prog_*`), de `dash_xp`, `dash_badges`, `eduquest_streak_*` et des règles officielles d'`AdminStore`.

### B. Données globales, session, synchronisation & préférences appareil

| Clé | Stockage | Description |
|---|---|---|
| `eduquest_session` | `localStorage` | Session courante (`{ token: 'php-session', server: true, username, email, role }` en mode serveur, ou preuve PBKDF2 en local) |
| `eduquest_sync_pending` | `localStorage` | File d'attente des mutations non encore confirmées par `api/sync.php` (protège contre toute perte hors-ligne) |
| `eduquest_sync_stamp` | `localStorage` | Horodatage serveur (`generatedAt` / `serverTime`) empêchant une page en cache périmée d'écraser des données plus récentes |
| `eduquest_local_users` | `localStorage` | Comptes locaux hors-ligne uniquement (mots de passe hachés **PBKDF2-SHA256**, 100 000 itérations ; inutilisé en mode serveur MySQL) |
| `eduquest_admin_data` | `localStorage` | Configuration globale `AdminStore` (niveaux, filières, matières, leçons, boutique, badges, quêtes, IA sans secrets, crédits) → `configuration_globale.admin_data` |
| `eduquest_admin_security` | `localStorage` | Paramètres sécurité admin (`pinEnabled`, `pinHash: 'server'` en mode PHP, `inactivityMinutes`) → `configuration_globale.admin_security` |
| `eduquest_admin_audit` | `localStorage` | Journal d'audit des 100 derniers événements de sécurité admin → `configuration_globale.admin_audit` |
| `eduquest_admin_panel_lock` | `sessionStorage` | Verrou de session du panneau admin isolé à l'onglet (détruit à la fermeture de l'onglet ou par inactivité) |
| `eduquest_admin_lockout` | `localStorage` | Compteur local anti-force brute (mode hors-ligne ; côté serveur : `kv_counters`) |
| `eduquest_audio_manual_mute` | `localStorage` | Persistance stricte de la coupure audio manuelle (`'true'` / `'false'`) |
| `eduquest_current_track`, `eduquest_music_time` | `localStorage` | Continuité musicale inter-pages (indice de piste et position en secondes) |
| `eduquest_cookie_consent` | `localStorage` | Choix de consentement RGPD/CNIL (validité 12 mois) |

---

## 2. Schéma JSON de `eduquest_admin_data` (`AdminStore`, format `v: 1`)

```json
{
  "v": 1,
  "levels": null,
  "filieres": null,
  "subjects": {
    "overrides": {
      "maths": {
        "name": "Mathématiques",
        "band": "all",
        "allowedNiveaux": ["6eme", "5eme", "4eme", "3eme", "2nde", "1ere", "terminale", "bts1", "bts2"],
        "allowedFilieres": ["all"],
        "specialtyFilieres": ["sciences_spe"],
        "enabled": true,
        "lessons": []
      }
    },
    "customs": []
  },
  "shop": { "overrides": {}, "customs": [] },
  "badges": { "overrides": {}, "customs": [] },
  "quests": null,
  "rewards": {
    "xpBase": 15,
    "coinsBase": 10,
    "chronoBonusMaxXp": 15,
    "dailyChestCoins": 50,
    "firstTryBonusXp": 10,
    "questRewardMultiplier": 1
  },
  "siteConfig": {
    "title": "EDUQUEST",
    "tagline": "Le jeu de révision Collège, Lycée & BTS",
    "announcement": "",
    "defaultNiveau": "6eme",
    "defaultFiliere": "generale",
    "quizTimerSeconds": 45,
    "xpMultiplier": 1.0,
    "coinMultiplier": 1.0,
    "defaultSfxVolume": 60,
    "defaultBgmVolume": 35,
    "soundEnabledByDefault": true,
    "allowRegistration": true,
    "enableShop": true,
    "enableQuests": true,
    "enableBadges": true,
    "enableChrono": true,
    "enableParticlesByDefault": true,
    "enableConfetti": true,
    "maintenanceMode": false,
    "maintenanceMessage": ""
  },
  "aiConfig": {
    "generateWebhookUrl": "",
    "validateWebhookUrl": "",
    "n8nAuthHeader": "X-N8N-Token",
    "n8nAuthToken": "",
    "autoSaveGeneratedToSql": true,
    "sqlOnlyQuestions": false,
    "providers": [],
    "adaptiveMode": true,
    "selectionStrategy": "random",
    "fetchTimeoutMs": 8000,
    "fallbackToOffline": true
  },
  "credits": {}
}
```

> En mode serveur PHP, `eq_sanitize_admin_data_for_client()` masque systématiquement `aiConfig.n8nAuthToken`, `aiConfig.providers[].authToken` et `aiConfig.providers[].apiKey` en `__SERVER_SECRET__` pour l'administrateur (restaurés à la sauvegarde) et supprime toutes les clés API et URLs de webhooks pour les élèves/visiteurs. Côté serveur, `api/catalog.php` utilise `eq_get_global_object()` et `eq_normalize_admin_data_objects()` afin que les objets vides (`subjects.overrides`, `shop.overrides`, `badges.overrides`, `credits`) restent `{}` en JSON et ne soient jamais convertis en `[]`. Les anciennes entrées `make_webhook` sont silencieusement normalisées en `n8n_webhook`.

---

## 3. Protocole de synchronisation & réconciliation (`js/server-sync.js` ↔ `api/sync.php`)

1. **Hydratation au chargement :**
   - `server-sync.js` compare `EDUQUEST_SERVER.generatedAt` à `eduquest_sync_stamp`. Si la page provient d'un cache plus ancien que la dernière écriture confirmée, l'état serveur périmé est ignoré.
   - Les clés encore en attente dans `eduquest_sync_pending` ne sont **jamais écrasées** par le serveur ; un flush est immédiatement replanifié.
   - Les anciennes clés du scope courant absentes côté serveur (ex. après un `resetProgress` administrateur) sont purgées localement.
2. **Capture et regroupement :**
   - `Storage.prototype.setItem` / `removeItem` sont interceptés pour les clés synchronisables du joueur courant (et les 3 clés globales pour un admin).
   - Les écritures sont dédupliquées dans `eduquest_sync_pending` et envoyées en un lot POST JSON à `api/sync.php` après 700 ms d'accalmie (ou immédiatement sur `pagehide` / `visibilitychange: hidden` / `logout`).
3. **Validation serveur transactionnelle :**
   - Chaque clé du lot `changes` est appliquée dans sa propre transaction PDO par `eq_apply_change()`.
   - Toute clé hors portée, hors liste blanche ou violant un garde-fou anti-triche (voir [SECURITE.md](SECURITE.md)) est renvoyée dans `ignored[]` sans bloquer les autres clés légitimes.
4. **Réinitialisation cohérente :**
   - Côté serveur (`eq_reset_progress()`) comme côté local (`DB.updateLocalMemberData({ resetProgress: true })`), la réinitialisation purge progression, quêtes, boosters, historique et remet `dash_xp='0'`, `dash_coins` à la valeur configurée (`eq_starting_coins()`, `30` par défaut), `dash_badges='[]'`, `dash_progress='{}'`, `dash_total_score='0'`.

---

## 4. Isolation multi-élèves sur poste partagé

En salle informatique ou sur tablette partagée :
- chaque compte connecté dispose de son propre `<scope>` dans `localStorage` ;
- la déconnexion flush d'abord les changements en attente vers MySQL, appelle `api/auth.php?action=logout`, régénère la session et le jeton CSRF, et bascule proprement vers la portée `guest` ;
- le panneau `admin.php` maintient en plus un verrou d'onglet `sessionStorage` détruit dès la fermeture de l'onglet.

📘 Voir également : [BACKEND_PHP_MYSQL.md](BACKEND_PHP_MYSQL.md) et [SECURITE.md](SECURITE.md).
