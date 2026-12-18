# Architecture & Audit de Sécurité — EDUQUEST v3.4.0

Ce document décrit le modèle de menace, les protections en place sur toutes les couches (serveur PHP, base MySQL, sessions persistantes 30 j découplées du verrou admin, RBAC `enseignant`/`admin`, proxy IA, téléversements, front-end, PWA et Apache/dev-router) ainsi que les règles à respecter lors de toute évolution du code.

---

## 1. Principes directeurs (Défense en profondeur)

1. **Confiance zéro côté client :** aucune bonne réponse serveur, aucun secret API et aucune autorisation administrateur ne repose uniquement sur le navigateur.
2. **Moindre privilège :** les élèves ne peuvent modifier que leurs propres clés `eduquest_*_<scope>`, dans des bornes anti-triche strictes, sans jamais lire ni écrire les clés globales ou d'un autre joueur.
3. **Herméticité des secrets :** les identifiants MySQL (`includes/config.local.*`), les clés API IA (`apiKey`), le jeton secret **n8n** (`n8nAuthToken` / `authToken`), les webhooks privés et le hash du code PIN administrateur ne sortent jamais du serveur.
4. **Dégradation maîtrisée :** si MySQL est indisponible, l'application bascule sur le **mode secours JS** (`localStorage` cloisonné + PBKDF2-SHA256) et les tentatives de connexion sont journalisées dans `storage/logs/auth-fallback.log` sans exposer de trace technique.

---

## 2. Sécurité des réponses et anti-triche

### A. Correction 100 % serveur (`includes/questions.php`, `api/quiz.php`, `api/ai.php`)

- **Banque SQL (`questions_bank`) :** `eq_bank_questions_public()` retire systématiquement `bonne_reponse`, `correct`, `accepted` et `explication` avant d'injecter `window.EDUQUEST_SERVER.questions`. Les réponses sont corrigées côté serveur par `POST api/quiz.php { action: 'check', bankId, answer }` (tolérance orthographique + Levenshtein UTF-8 alignée sur `QuizEngine`).
- **Questions générées par IA (`api/ai.php`) :** lorsque le proxy génère une question (`action: 'fetch'`), la leçon complète (avec sa clé de correction) est stockée uniquement dans `$_SESSION['ai_pending'][$qid]` (usage unique, plafonné à 50 entrées) ; le client ne reçoit que l'énoncé et les choix. La validation passe par `POST api/ai.php { action: 'validate', questionId, answer }`.
- **Mode hors-ligne :** pour la banque locale embarquée (`js/question-bank.js`), `DB.recordLevelFailure()` persiste les erreurs par niveau (`eduquest_attempts_<scope>`) afin d'empêcher la triche aux 3 étoiles par rafraîchissement de page ; côté serveur, un élève ne peut pas supprimer sa clé `attempts`.

### B. Garde-fous anti-triche sur `api/sync.php` (`includes/state.php`)

Chaque synchronisation joueur non-administrateur est contrôlée avant écriture SQL :

| Contrôle | Constante / Règle | Protection |
|---|---|---|
| Portée utilisateur | `eq_scope($user['email'])` | Impossible d'écrire une clé appartenant à un autre compte |
| Liste blanche des options | `EQ_ALLOWED_OPTION_KEYS` (30 clés) | Empêche le flooding de la table `parametres` (128 Ko max / 32 Ko par valeur) |
| Plafond XP & pièces | `EQ_MAX_XP_TOTAL = 5 000 000`, `maxXpDeltaPerSync` (défaut `2 500`, réglable) et `maxCoinsDeltaPerSync` (défaut `1 500`, réglable) ajustés aux événements & multiplicateurs | Bloque les injections arbitraires depuis la console DevTools sans bloquer les bonus légitimes |
| Intégrité Boutique | `EQ_FREE_STARTER_ITEMS` (`aurore`, `robot`, `david-martinez`, `default`) + vérification serveur du coût | Contrôle la cohérence des achats payants (solde, articles gratuits, plafond par synchro) |
| Continuité & monotonie progression | `EQ_MAX_LEVEL = 100`, `EQ_MAX_LEVEL_JUMP_PER_SYNC = 5`, niveau `N-1` validé (`stars > 0`) avant tout déblocage de `N` (même à `stars = 0`), `max(old, new)` sur les étoiles | Empêche le saut direct au niveau 100, le déblocage non mérité et la falsification d'étoiles |
| Stock de boosters | `EQ_MAX_BOOSTER_STACK = 99`, `EQ_MAX_BOOSTER_GAIN_PER_SYNC = 10` | Empêche la génération infinie de potions |
| Série de victoires | `EQ_MAX_STREAK_JUMP_PER_SYNC = 5` | Empêche la falsification du classement de séries |
| Clés protégées | `attempts`, `parametres`, `progression` | Un élève ne peut pas les effacer (`null`) via `api/sync.php` |

Toute tentative suspecte est journalisée côté serveur via `error_log('[EDUQUEST anti-cheat] ...')`.

---

## 3. Authentification, sessions, CSRF et panneau d'administration

> **Découplage Session Jeu vs Panneau Admin (v3.1) :** la session jeu (`$_SESSION['uid']`, cookie `EDUQUESTSID` + jeton persistant HttpOnly `EDUQUEST_REM` révocable — audit V-06, lot 5 : cookie `selecteur:validateur`, seule l'empreinte SHA-256 du validateur est stockée dans `sessions_appareils`, validateur tourné à chaque restauration avec `session_regenerate_id(true)` et nouveau jeton CSRF, ligne supprimée à la déconnexion, toutes celles du compte au changement / à la réinitialisation de mot de passe, à la suspension et via « Déconnecter tous mes appareils » (profil joueur) ou la fiche membre (admin) ; expiration **absolue** réglable `1–365 j`, défaut 30 j ; sans la table, repli sur l'ancien cookie HMAC sans état, et un ancien cookie HMAC encore valide est accepté une seule fois puis converti) maintient joueurs, enseignants et admins connectés au jeu. **Seul le déverrouillage du panneau admin** (`$_SESSION['admin_panel_ok']`, `pin_ok`) expire après inactivité (`1–240 min`, défaut 15 min), sans jamais fermer la session jeu. Tout changement de mot de passe (`pwfp`) ou suspension (`statut = 'suspendu'`) invalide immédiatement toutes les sessions et cookies `EDUQUEST_REM`. L'éditeur `save_game_data` exclut strictement toute donnée personnelle (`email`, `username`, `password_hash`). Les formulaires de connexion/inscription respectent les standards `<form>`, `name` et `autocomplete` pour les gestionnaires de mots de passe.

| Mécanisme | Implémentation | Fichiers |
|---|---|---|
| **Hachage des mots de passe (serveur)** | `password_hash(..., PASSWORD_DEFAULT)` (bcrypt) + rehachage auto ; premier admin créé par `php outils/create-admin.php` (haché directement) ; un mot de passe en clair saisi dans phpMyAdmin n'est accepté que pendant l'amorçage (aucun admin haché), puis refusé et journalisé ; nouveaux mots de passe : 8 caractères min. (réglable 6–64), 72 octets max., liste intégrée de mots de passe courants refusée | `includes/accounts.php`, `api/auth.php` |
| **Hachage local (mode hors-ligne)** | PBKDF2-SHA256 salé (100 000 itérations, `pbkdf2_<salt>_<hex>`) avec migration transparente des anciens formats | `js/db.js` |
| **Anti-énumération** | `eq_dummy_password_verify()` + latence constante (`usleep(300000)`) + message d'erreur générique | `includes/accounts.php`, `api/auth.php` |
| **Session PHP durcie** | Cookie `EDUQUESTSID`, `HttpOnly`, `SameSite=Lax`, `Secure` automatique sous HTTPS/reverse proxy (`eq_is_https()`), `use_strict_mode=1`, durée alignée sur `eq_session_lifetime_seconds()`, `session_regenerate_id(true)` à chaque login/logout | `includes/bootstrap.php`, `api/auth.php` |
| **Protection CSRF** | Jeton aléatoire 256 bits (`random_bytes(32)`), vérifié par `hash_equals` via `X-CSRF-Token` ou champ `csrf` **avant** toute vérification `eq_is_admin()` ou lecture complète de payload dans `eq_api_init()`, tourné (`eq_rotate_csrf()`) à chaque connexion/déconnexion ; corps `application/json` malformé rejeté en HTTP 400 | `includes/bootstrap.php`, `js/server-sync.js` |
| **Politique mot de passe staff** | 8 à 128 caractères, au moins une lettre et un chiffre, liste noire des mots de passe triviaux (`eq_validate_admin_password`) — appliquée aux comptes `admin` et `enseignant` (création, mise à jour, profil, promotion) | `includes/bootstrap.php`, `api/members.php`, `api/auth.php` |
| **Code PIN & inactivité admin** | Double authentification optionnelle vérifiée côté serveur (`api/auth.php?action=verify_pin`, PBKDF2 ; l'ancien format `sh2_` n'est plus accepté seul et il est converti en PBKDF2 au déverrouillage par mot de passe + PIN — audit V-23 ; double authentification TOTP par compte administrateur, `includes/totp.php`), délai d'inactivité (1–240 min, défaut 15 min) vérifié côté serveur (`eq_is_admin`) **et** verrouillage d'onglet `sessionStorage` côté client ; le hash PIN n'est jamais renvoyé (`pinHash: 'server'`) | `includes/bootstrap.php`, `includes/state.php`, `api/auth.php`, `js/db.js` |
| **Journaux connexions & anti-brute-force** | Toute tentative d'authentification (succès **et** échec : `login_eleve`, `login_admin`, `register`, `logout`, `pin_admin`, `gate_unlock`, `rate_limit` 429) est enregistrée dans la table SQL `logs_connexion` (sans jamais stocker de mot de passe ou PIN), avec repli fichier `storage/logs/auth-fallback.log`. Détection automatique des IPs et e-mails suspects (`eq_bruteforce_summary`), déblocage 1 clic, purge et export CSV neutralisé par `eq_csv_cell()` (`=+-@\t\n\|%`, même après espaces initiaux) dans `api/logs.php`, `api/questions.php` et `api/analytics.php` | `includes/security-log.php`, `includes/bootstrap.php`, `api/auth.php`, `api/gate.php`, `api/logs.php`, `js/admin/logs-panel.js` |
| **Journal d'audit admin** | Toute action sensible (`login_ok`, `login_fail`, `pin_*`, `password_reset`, `member_*`, `question_*`, `catalog_*`, `db_migrate`, `bruteforce_unblock`, `logs_purge`, `media_upload`) est persistée dans `logs_audit` (SQL) + miroir `configuration_globale.admin_audit` | `includes/security-log.php`, `includes/state.php`, `api/*.php` |
| **Protection du dernier admin** | Impossible de supprimer ou rétrograder le dernier compte `admin`, ni de rétrograder son propre compte | `api/members.php` |

---

## 4. Limitation de débit (Rate-Limiting) & DoS

Les compteurs reposent sur `kv_counters` (MySQL) avec repli transparent en `$_SESSION['eq_rl']` (`includes/db.php`) :

| Route / Action | Limite | Fenêtre | Code HTTP |
|---|---|---|---|
| `api/auth.php` → `login` | 8 essais / e-mail et 30 essais / IP | 15 min | `429` |
| `api/auth.php` → `register` | 10 créations / IP | 1 heure | `429` |
| `api/auth.php` → `profile` | 15 modifications / utilisateur | 15 min | `429` |
| `api/auth.php` → `verify_pin` | 5 tentatives / admin | 15 min | `429` |
| `api/sync.php` | 60 synchronisations / élève | 60 s | `429` |
| `api/quiz.php` | 60 corrections / utilisateur ou IP | 60 s | `429` |
| `api/ai.php` | 30 requêtes / utilisateur ou IP (hors admin) | 60 s | `429` |
| `api/gate.php` → `unlock` | 10 tentatives / IP | 15 min | `429` |
| `api/classes.php` → `join` | 15 essais / élève + 40 codes erronés / IP (rôle élève uniquement, codes de 8 caractères aléatoires) | 15 min | `429` |
| `api/classes.php` → `add_member` / `add_members_batch` | 30 ajouts / 10 lots par personnel (lots : hors admin) | 10 min | `429` |
| `api/teacher.php` → `encourage_bonus` | 3 bonus / élève (individuel), 2 bonus collectifs / classe — hors admin | 24 h | `429` |
| `api/teacher.php` → `create_student` / `student_reset_temp_password` | 40 créations / 15 réinitialisations par enseignant (hors admin) | 1 heure | `429` |
| `api/assignments.php` → `create` / `update` | 40 modifications / enseignant (hors admin) | 1 heure | `429` |
| `api/teacher-messages.php` → `send` | 50 envois / enseignant (hors admin) | 1 heure | `429` |
| `api/questions.php`, `api/catalog.php`, `api/logs.php`, `api/analytics.php`, `api/teacher.php` | Réservés aux administrateurs authentifiés + PIN (`eq_is_admin`) ou capacités RBAC enseignant (`eq_require_capability`) | — | `403` |

**Cloisonnement de l'Espace Enseignant (`prof.php`) :** un enseignant n'agit que sur les classes dont il est `prof_id` (`eq_teacher_assert_class`) et sur les élèves inscrits dans ces classes (`eq_teacher_owns_student`, `eq_assert_teacher_student_access`) ; aucune action ne peut viser un compte `admin` ou `enseignant`. Sans filtre de classe, `api/analytics.php` et `api/members.php` ne lui renvoient que ses propres élèves. Détails : [ESPACE_ENSEIGNANT.md](ESPACE_ENSEIGNANT.md#8-sécurité-et-cloisonnement).

**Consentement de l'élève (audit 17/12/2026, lot 4) :** l'ajout par e-mail d'un compte élève existant par un enseignant crée une **invitation** (`classes_invitations`) que l'élève accepte ou refuse dans son tableau de bord ; tant qu'elle est en attente, l'enseignant ne voit que le pseudo et le statut, et aucune action (fiche, messages individuels, notes, bonus, niveau, mot de passe) n'est possible. Le code de classe, les comptes créés par l'enseignant et les ajouts par un administrateur restent immédiats. Réglage admin : « Les ajouts par e-mail par un enseignant exigent l'acceptation de l'élève » (`teacherEmailAddRequiresConsent`, activé par défaut). Les **mots de passe temporaires** expirent après `tempPasswordTtlHours` heures (72 par défaut, 1 à 720, réglable dans Admin → Réglages du site) : passé ce délai, la connexion est refusée (« mot de passe temporaire expiré »).

**Bornes de taille des requêtes (`eq_input`) :** `512 Ko` pour un utilisateur standard (`EQ_MAX_API_BYTES_USER`), `4 Mo` pour un administrateur validé après CSRF (`EQ_MAX_API_BYTES_ADMIN`), réponse `413 Payload Too Large` en cas de dépassement.

---

## 5. Sécurité du Proxy Multi-IA & Connecteur n8n (`includes/n8n-client.php`, `api/ai.php`)

- **Isolation des secrets :** le jeton secret **n8n** (`n8nAuthToken` / `authToken`, envoyé dans l'en-tête configurable `n8nAuthHeader`, défaut `X-N8N-Token`), les clés OpenAI / Mistral / Groq / Gemini et les URL de webhooks n8n restent côté serveur (`configuration_ia` + `configuration_globale.admin_data`). `eq_sanitize_admin_data_for_client()` remplace les secrets par `__SERVER_SECRET__` pour l'administrateur et les supprime totalement pour les autres utilisateurs (les masques `'__SERVER_SECRET__'` et `'***'` ne sont jamais réémis vers l'extérieur).
- **Anti-SSRF (`eq_n8n_validate_url`) :**
  - Schéma **`https://`** obligatoire en production (`CURLPROTO_HTTPS`).
  - Blocage explicite de `localhost`, `*.local`, `*.internal`.
  - Validation des IP littérales et résolution DNS préalable avec rejet de toute plage privée ou réservée (`FILTER_FLAG_NO_PRIV_RANGE | FILTER_FLAG_NO_RES_RANGE`, bloquant notamment `127.0.0.0/8`, `10.0.0.0/8`, `169.254.169.254`).
  - Épinglage de l'IP résolue via `CURLOPT_RESOLVE` (et connexion sur IP épinglée / échec fermé si `curl` est absent) pour prévenir le DNS rebinding.
  - Redirections HTTP désactivées (`CURLOPT_FOLLOWLOCATION => false`, `follow_location => 0`) pour prévenir tout contournement SSRF par redirection `302`.
  - Vérification TLS complète (`CURLOPT_SSL_VERIFYPEER => true`, `CURLOPT_SSL_VERIFYHOST => 2`).

---

## 6. Sécurité des téléversements & médias (`api/upload.php`, `media.php`)

1. Réservé aux administrateurs (`eq_is_admin()`) + jeton CSRF.
2. Taille limitée à **2 Mo** (`EQ_UPLOAD_MAX`), dimensions validées entre **1×1** et **4096×4096 px**.
3. Double contrôle du type MIME binaire : `finfo(FILEINFO_MIME_TYPE)` **et** `getimagesizefromstring()` (liste blanche stricte : PNG, JPEG, GIF, WebP ; pas de SVG uploadé arbitraire).
4. **Ré-encodage GD** (si extension `gd` chargée) pour les PNG/JPEG/WebP : supprime les métadonnées EXIF, rejette tout fichier corrompu/polyglot et neutralise les charges utiles.
5. **Service isolé (`media.php`) :** vérifie le portail `site_gate` (y compris `statut !== 'suspendu'`, empreinte `pwfp` et HTTPS proxy-aware), et sert l'image avec `Content-Security-Policy: default-src 'none'; sandbox`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Cross-Origin-Resource-Policy: same-origin` et `Referrer-Policy: no-referrer`.

---

## 7. En-têtes HTTP, CSP, XSS, SQL & Protection des fichiers

- **En-têtes HTTP (`includes/bootstrap.php` & `.htaccess`) :**
  - `Content-Security-Policy` stricte sur pages HTML (`default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com data:; img-src 'self' data: blob: https:; media-src 'self'; connect-src 'self' https:; worker-src 'self'; manifest-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'`).
  - `Content-Security-Policy: default-src 'none'; frame-ancestors 'none'` et `X-Robots-Tag: noindex, nofollow` sur toutes les routes API.
  - `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy`, `Cross-Origin-Opener-Policy: same-origin`, `X-Permitted-Cross-Domain-Policies: none`, `Strict-Transport-Security` (HSTS 1 an sous HTTPS) et suppression de `X-Powered-By`.
- **SQL :** 100 % requêtes préparées natives (`PDO::ATTR_EMULATE_PREPARES => false`) et validation regex des identifiants dynamiques (`eq_sql_ident`).
- **XSS :** encodage `JSON_HEX_TAG | JSON_HEX_AMP | JSON_HEX_APOS | JSON_HEX_QUOT` sur l'état `window.EDUQUEST_SERVER` (depuis le lot 8 : bloc `<script type="application/json" id="eq-server-bridge">` non exécuté, lu par `js/core/server-bridge.js`), échappement HTML systématique (`eq_e`, `QuizEngine.esc`, `AdminStore.esc`, `escapeHTML`) et validation des schémas URL (`safeWebUrl`, `safeAvatarUrl`).
- **Accès disque :** `.htaccess` (production Apache), `sql/.htaccess`, `storage/.htaccess`, `includes/.htaccess`, `outils/.htaccess`, `tests/.htaccess` **et** `outils/dev-router.php` (développement `php -S`) bloquent les fichiers cachés (`.git`, `.env`), `includes/`, `sql/`, `storage/`, `outils/`, `tests/`, `docs/`, `node_modules/`, `package.json` et toutes les archives/dumps.
- **XSS dans le panneau admin modulaire :** tous les rendus dynamiques dans les 8 modules `js/admin/*.js` passent systématiquement par `EduAdminApi.esc()` / `esc()`.
- **PWA (`service-worker.js`) :** pré-cachage minimal des 19 URLs cœur (`CORE_PRECACHE_URLS`) avec `credentials: 'omit'`, Cache-First runtime (`MEDIA_CACHE_NAME`) pour les médias SVG, et exclusion absolue de `/api/`, `/media.php`, des pages `.php` dynamiques et de toute réponse `Cache-Control: no-store` ou `private` (aucun jeton CSRF ni état joueur n'entre dans Cache Storage).

---

## 8. Couverture par tests automatisés de sécurité

Les garde-fous ci-dessus sont vérifiés en continu par les suites dédiées (`24` suites `tests/*.test.js` au total) :
- `tests/security-hardening-and-ui.test.js` : CSP, anti-triche serveur, `api/quiz.php`, `api/ai.php` anti-SSRF, `api/upload.php`, `service-worker.js`, échappement XSS et anti-débordement UI.
- `tests/security-options-themes.test.js` : PBKDF2-SHA256, politique mot de passe admin, `verifyAdminSession`, verrouillage d'onglet `sessionStorage`, anti-force brute, PIN et journal d'audit.
- `tests/security-audit-2026.test.js` & `tests/php-sql-audit.test.js` : neutralisation CSV `eq_csv_cell()`, `eq_save_progress()`, `eq_input()`, `api/classes.php` strict-mode, `api/analytics.php` cloisonnement enseignant, `media.php` et contrats JS-PHP.
- `tests/teacher-panel.test.js` : RBAC `teacher.panel`, cloisonnement enseignant (`api/teacher.php`, `api/classes.php`, `api/analytics.php`, `api/members.php`), migrations des tables enseignant et QR Code SVG local.
- `tests/audit-fixes.test.js` : alignement `EQ_FREE_STARTER_ITEMS`, CSP `worker-src`/`manifest-src`, `robots.txt` et non-régressions de sécurité/UX.

---

## 9. Données personnelles, conservation et durcissements (lots 6 et 7, audit du 17/12/2026)

**Droits de l'utilisateur.** Fenêtre « Compte » : *Exporter mes données* (`api/auth.php` → `export_my_data`, JSON sans hash ni jeton) et *Supprimer mon compte* (`delete_my_account` : mot de passe actuel + confirmation ; refusé pour le dernier administrateur). L'effacement passe par `eq_erase_account()` (`includes/privacy.php`), la même routine que la suppression par l'admin et la purge des comptes inactifs : lignes liées (CASCADE), signalements, historique de réponses, tables n8n, journaux de connexion, e-mail dans `logs_audit.detail`/`cible`, miroir JSON `admin_audit`, `cree_par`/`traite_par` (remplacés par `[compte supprimé #id]`), compteurs de limitation. Les classes d'un enseignant supprimé sont archivées et détachées, jamais supprimées. Les notes pédagogiques privées d'un enseignant ne figurent pas dans l'export (accès sur demande auprès du responsable de traitement).

**Conservation (Admin → Réglages du site, clés de `siteConfig`).** `logRetentionDays` (180 par défaut, 30 à 730), `logTruncateIp` (activé : IPv4 /24, IPv6 /48 pour les nouvelles lignes), `inactiveStudentPurgeMonths` (0 = désactivée ; 6 à 120 ; élèves uniquement), `teacherMessageRetentionDays` (0 = illimitée ; 30 à 3650). Purge planifiée sans cron : au plus une fois par 20 h, déclenchée par une écriture de journal (1 sur 25) ou la connexion d'un admin, avec verrou. Aperçu et lancement manuel : Logs & Sécurité → « Lancer la purge de conservation » (`api/logs.php` : `retention_preview`, `retention_run`). Le journal de secours fichier `storage/logs/auth-fallback.log` n'est pas modifié ligne à ligne : il est supprimé en entier lorsqu'il n'a plus été écrit depuis la durée de conservation.

**Quotas (siteConfig).** `maxXpPerDay` (20 000) et `maxCoinsPerDay` (10 000) par compte et par jour via la synchronisation ; `aiDailyGlobalQuota` (2 000 générations IA par jour, 0 = illimité) ; `loginMaxPerIp` (100 échecs / 15 min par IP, en plus du verrou par couple e-mail+IP) ; `registerMaxPerIpPerHour` (30). Les clés de compteurs sont des HMAC-SHA256 d'un secret serveur (plus de sha1 d'e-mail ni d'IP) ; le changement de clé a remis les compteurs à zéro.

**HTTPS.** `eq_enforce_https()` (bootstrap) redirige HTTP vers HTTPS pour tout hôte public (jamais localhost, IP, `.test`, serveur PHP intégré) ; derrière un proxy sans en-tête `X-Forwarded-Proto` elle ne redirige pas (pas de boucle possible) ; désactivable par `"forceHttps": false` dans la configuration locale. `.htaccess` ne redirige que si le proxy annonce explicitement `http`. Le préfixe de cookie `__Host-` n'est volontairement pas utilisé : il invaliderait toutes les sessions existantes.

**Non traité.** CSP stricte sans `'unsafe-inline'` (V-14) : première étape au lot 8 (mode observation, § 10) ; le remplacement des gestionnaires `on*=` reste à découper en plusieurs PR. Le portail testeur (`api/gate.php`) garde ses seuils actuels (V-25 partiel). Aucune clé étrangère n'a été ajoutée sur `classes_groupes.prof_id` (risque de refus de migration sur des données existantes) : la routine d'effacement s'en charge.

---

## 10. CSP stricte en mode observation (lot 8, audit du 17/12/2026)

La double authentification TOTP des administrateurs (V-23) est livrée par le panneau admin (PR #13, `includes/totp.php`) et n'est pas décrite ici.

### V-14 — CSP stricte en mode observation (aucun changement de comportement)

- La CSP **effective** est inchangée (`'unsafe-inline'` conservé). Les pages HTML reçoivent **en plus** un en-tête `Content-Security-Policy-Report-Only` strict (`includes/csp.php`) : `script-src 'self'` sans `'unsafe-inline'`, `img-src 'self' data: blob:`, `connect-src 'self'` + `https://generativelanguage.googleapis.com` + les origines HTTPS des webhooks n8n / points d'accès IA configurés (seuls appels directs du navigateur, en mode secours), `report-uri …/api/csp-report.php`. Jamais sur les routes API.
- **Collecte** (`api/csp-report.php`) : sans session ni CSRF, corps ≤ 8 Ko, 60 rapports / min / IP et 600 / min au total (clés HMAC), agrégation dans `csp_rapports` (directive, source sans paramètres de requête, nom de page, compteur, première et dernière occurrence), 2 000 lignes distinctes au plus, purge selon `logRetentionDays`.
- **Admin** : Logs & Sécurité → « Politique de sécurité du contenu (CSP) — mode observation » : case « Activer la CSP stricte en mode observation » (`cspReportOnly`, activée par défaut ; désactivée = ni en-tête ni enregistrement), violations par directive et 50 dernières.
- **Scripts inline retirés** : pont d'état `window.EDUQUEST_SERVER` (toutes les pages, bloc JSON non exécuté + `js/core/server-bridge.js`, y compris le mode secours), `credits.php` → `js/pages/credits-page.js`, `legal.php` → `js/pages/legal-page.js`, portail privé `includes/gate.php` → `js/pages/gate-page.js` (jeton CSRF en attribut `data-csrf`). Plus aucun `<script>` inline exécuté dans les pages PHP.

**Plan pour retirer `'unsafe-inline'` de `script-src`.** Il reste **393 gestionnaires `on*=` inline** (décompte du 17/12/2026, attributs `onclick=`, `onchange=`, `oninput=`, `onsubmit=`, `onkeydown=`, `onerror=`, `onfocus=`, `onpointerdown=`…) :

| Fichier | `on*=` |
|---|---|
| `js/admin.js` | 233 |
| `js/app.js` | 53 |
| `js/admin/member-data-modal.js` | 47 |
| `js/prof/prof-app.js` | 18 |
| `js/admin/logs-panel.js` | 12 |
| `js/features/teacher-hub.js` | 11 |
| `index.php` | 6 |
| `js/prof/class-detail-view.js` | 3 |
| `dashboard.php`, `map.php`, `js/admin/questions-panel.js`, `js/prof/classes-view.js` | 2 chacun |
| `credits.php`, `legal.php` | 1 chacun |

1. Observer quelques semaines les rapports (Logs & Sécurité) pour repérer toute source non prévue (extensions, hôtes IA, `eval`).
2. Remplacer les `on*=` fichier par fichier par une délégation d'événements (`data-action` + un écouteur `addEventListener` sur le conteneur, comme `js/admin/logs-panel.js` le fait déjà pour ses boutons), en commençant par les pages publiques (`index.php`, `dashboard.php`, `map.php`, `js/app.js`), puis l'Espace Enseignant, puis le panneau admin (`js/admin.js`, le plus gros). Une PR par fichier, avec un test qui compte les `on*=` restants.
3. Quand le décompte atteint 0 et que les rapports `script-src` / `script-src-attr` sont vides, retirer `'unsafe-inline'` de `script-src` dans la CSP effective, puis restreindre `connect-src` et `img-src` (`https:` actuellement) aux origines observées. `style-src 'unsafe-inline'` (attributs `style=`) est un chantier distinct, moins prioritaire.

