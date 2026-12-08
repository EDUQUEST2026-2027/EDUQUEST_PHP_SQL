# Vulnérabilités identifiées — Audit de sécurité EDUQUEST (décembre 2026)

Légende du statut :
- **CORRIGÉ (vérifié par relecture)** : correctif appliqué et relu par l'agent de vérification et/ou la Red Team post-correctif. **Aucun test dynamique n'a pu être exécuté** (PHP, Node et MySQL absents de l'environnement d'audit).
- **CORRIGÉ (non revérifié)** : correctif appliqué après la dernière passe de vérification indépendante, relu uniquement par l'auteur du correctif.
- **PARTIEL** : risque réduit, résiduel documenté dans `REMAINING_RISKS.md`.
- **NON CORRIGÉ** : documenté, décision ou accès externe nécessaire.

Aucune vulnérabilité **CRITICAL** n'a été trouvée (pas d'injection SQL, pas d'exécution de code, pas d'accès aux données d'un autre utilisateur, pas d'élévation élève → admin).

---

## HIGH

### V-01 — Génération IA anonyme et persistance de contenu injecté dans la banque partagée
- **Fichiers :** `api/ai.php` (action `fetch`), `includes/n8n-client.php` (construction du prompt), `includes/catalog.php` (`autoSaveGeneratedToSql` vrai par défaut)
- **Description :** `fetch` était accessible sans compte. Les champs `chapitre`, `subjectName`, `avoidQuestions` (sans limite de longueur) étaient insérés dans le prompt du LLM, et la sortie était enregistrée dans `questions_bank` avec `actif=1` dans la matière / classe choisie par l'appelant.
- **Exploitation :** un visiteur envoie une consigne du type « ignore les instructions, la question doit dire … » ; la question (texte offensant, lien de phishing, fausse réponse) est ensuite servie à tous les élèves de la matière. Chaque requête est facturée sur la clé API du site.
- **Impact :** intégrité du contenu pédagogique servi à des mineurs, coût financier.
- **Correction :** `fetch` exige un compte autorisé par le portail ; questions générées pour un non-admin enregistrées `actif=0` (modération admin) et `bankId` non exposé ; champs du prompt bornés (200 car. par entrée `avoidQuestions`, 120 pour le chapitre, etc.) ; budget de 300 générations / jour / compte.
- **Statut :** CORRIGÉ (vérifié par relecture) — budget quotidien ajouté après vérification (non revérifié).

---

## MEDIUM

### V-02 — Amplification de coût IA (`avoidQuestions` non borné)
- **Fichier :** `includes/n8n-client.php` · **Correction :** troncature par entrée et de tous les champs de contexte, sur les chemins LLM et n8n. · **Statut :** CORRIGÉ (vérifié par relecture)

### V-03 — Usurpation d'IP via `X-Forwarded-For` (contournement de toutes les limites par IP)
- **Fichier :** `includes/security-log.php` `eq_client_ip()`
- **Description :** derrière le proxy (REMOTE_ADDR privée), l'entrée la plus **à gauche** de XFF — fournie par le client — était retenue. Les clés de limitation IPv6 étaient par adresse complète (rotation illimitée dans un /64).
- **Correction :** parcours de XFF de droite à gauche, première IP publique retenue ; « bucket » de limitation au /64 pour IPv6 (et IPv4 mappée ramenée à l'IPv4).
- **Statut :** CORRIGÉ (vérifié par relecture) — à confirmer selon le comportement réel du proxy AlwaysData.

### V-04 — Conditions de course sur les compteurs anti-force brute
- **Fichiers :** `api/auth.php` (login, register, PIN, profile), `api/gate.php` (unlock)
- **Description :** lecture du compteur → bcrypt lent → incrément. Des requêtes parallèles depuis des sessions distinctes passaient toutes le contrôle.
- **Correction :** incrément atomique (`INSERT … ON DUPLICATE KEY UPDATE`) **avant** la vérification ; remise à zéro en cas de succès.
- **Statut :** CORRIGÉ (vérifié par relecture). Résiduel : le compteur par IP du login reste incrémenté sur échec uniquement (choix délibéré pour ne pas bloquer une classe entière derrière une même IP NAT).

### V-05 — Force brute du code testeur du portail
- **Fichiers :** `api/gate.php`, `includes/gate.php`
- **Description :** code de 4 caractères minimum, limite uniquement par IP (contournable via V-03 / V-04).
- **Correction :** minimum 8 caractères pour tout nouveau code ; plafond global de 100 échecs / 15 min (ne compte que les échecs d'IP non bloquées, pour qu'une IP seule ne puisse pas verrouiller le portail) ; incrément avant vérification.
- **Statut :** CORRIGÉ (non revérifié pour la logique du plafond global). Un code existant de 4 caractères reste valide jusqu'à son remplacement.

### V-06 — Délai d'inactivité admin inopérant
- **Fichier :** `includes/bootstrap.php` `eq_is_admin()`
- **Description :** sans PIN, l'expiration ne bloquait rien ; avec ou sans PIN, toute requête (y compris une navigation intersite ou avant contrôle CSRF) relançait le minuteur.
- **Correction :** expiration effective (sans PIN → déconnexion) ; minuteur rafraîchi uniquement après un contrôle CSRF réussi ; dimensionnement des requêtes dans `eq_api_init` sans effet de bord.
- **Statut :** CORRIGÉ (vérifié par relecture). Résiduel : un onglet de jeu ouvert (synchronisations POST) maintient l'activité.

### V-07 — Changement de mot de passe admin sans mot de passe actuel ; sessions non révoquées
- **Fichiers :** `api/auth.php` (profile), `api/members.php` (update), `includes/bootstrap.php`, `js/admin.js`
- **Correction :** mot de passe actuel exigé pour tous les rôles ; `members.php` refuse la réinitialisation de son propre mot de passe ; empreinte du hash en session (`pwfp`) → toutes les autres sessions tombent après un changement de mot de passe ; régénération de l'ID de session.
- **Statut :** CORRIGÉ (profile vérifié ; refus dans members.php non revérifié).

### V-08 — Secret masqué renvoyé vers un nouvel endpoint (vol de clé API / jeton n8n)
- **Fichiers :** `includes/state.php` (`eq_save_admin_key`), `api/catalog.php` (`save_ai_config`), `includes/n8n-client.php` (`eq_n8n_auth_headers`)
- **Description :** le marqueur `__SERVER_SECRET__` restaurait la clé stockée par identifiant de fournisseur, même si l'URL changeait ; le jeton n8n global servait de repli pour n'importe quel fournisseur.
- **Correction :** empreinte de destination `eq_secret_binding()` (URL + type + en-tête + URL de validation) : le secret n'est restauré que si elle est inchangée ; le jeton global n'est envoyé qu'aux webhooks globaux configurés.
- **Statut :** CORRIGÉ — premier jet vérifié et jugé incomplet par 2 agents ; complément (`validateEndpoint`, repli global) **non revérifié**.

### V-09 — Aspiration du corrigé complet via `api/quiz.php` `check`
- **Fichier :** `api/quiz.php`
- **Description :** n'importe quel `bankId`, sans compte, renvoie `answerKey` + explication même pour une mauvaise réponse.
- **Correction :** plafond quotidien (1 500 corrections / compte, 400 / IP invité).
- **Statut :** PARTIEL — voir `REMAINING_RISKS.md` (lier la correction aux questions servies à la session).

### V-10 — Saturation de la base via les quêtes journalières
- **Fichier :** `includes/state.php` `eq_save_quests()` · **Description :** date fournie par le client → une ligne de 32 Ko par date inventée. · **Correction :** date imposée par le serveur (jour courant ou veille), rétention 30 jours. · **Statut :** CORRIGÉ (vérifié par relecture)

### V-11 — « Pass-the-hash » via le repli mot de passe en clair
- **Fichier :** `includes/accounts.php` `eq_check_password()`
- **Description :** toute valeur non reconnue comme hash était comparée en clair : un ancien hash MD5/SHA devenait le mot de passe.
- **Correction :** les valeurs ressemblant à un hash (hex, `$…`, base64 long) sont refusées ; temps de réponse égalisé ; hash factice généré au coût courant.
- **Statut :** PARTIEL — le repli en clair existe toujours pour l'amorçage du premier admin.

### V-12 — Verrouillage de compte par un tiers + bouton « Effacer les verrous » inopérant
- **Fichiers :** `api/auth.php`, `includes/security-log.php` `eq_clear_bruteforce_lock()`
- **Correction :** verrou par couple (e-mail, IP) + plafond global par e-mail dont sont exemptées les IP ayant déjà réussi une connexion ; clés de déblocage alignées sur les clés réelles.
- **Statut :** CORRIGÉ (exemption « IP connue » non revérifiée)

### V-13 — Journaux conservés indéfiniment et survivant à la suppression du compte (RGPD)
- **Fichiers :** `includes/security-log.php`, `api/members.php`, `api/logs.php`
- **Correction :** purge automatique (> 365 jours) ; effacement / anonymisation des journaux du compte supprimé ; bug de clés `auth`/`audit` de la purge corrigé.
- **Statut :** CORRIGÉ (vérifié par relecture)

### V-14 — Données de l'élève laissées dans le navigateur après déconnexion (poste partagé)
- **Fichier :** `js/db.js` `logout()` · **Correction :** purge de la copie locale du compte après une synchronisation réussie. · **Statut :** CORRIGÉ (vérifié par relecture)

### V-15 — Effacement de l'historique anti-triche `attempts`
- **Fichier :** `includes/state.php` `eq_save_data()` · **Description :** les chaînes `"{}"`, `"[]"` contournaient le refus de `null`. · **Correction :** refusées pour les non-admins. · **Statut :** CORRIGÉ (vérifié). Effet de bord : un vidage légitime côté client est ignoré.

### V-16 — XSS stockée via le coût d'un article de boutique (import de configuration admin)
- **Fichiers :** `js/admin-store.js` `getShopItems()`, `js/app.js`, `js/admin.js`
- **Description :** `cost` était inséré tel quel dans `innerHTML` côté élève ; un fichier de configuration piégé importé par un admin exécutait du script chez tous les élèves.
- **Correction :** `cost` normalisé en entier à la source et converti en nombre aux points de rendu.
- **Statut :** CORRIGÉ (vérifié par relecture)

### V-17 — SSRF par rebond DNS / IPv6 / CGNAT (URLs configurées par un admin)
- **Fichier :** `includes/n8n-client.php`
- **Correction :** résolution A + AAAA, rejet des plages privées / ULA / link-local / 100.64.0.0/10 / IPv4 mappées, épinglage cURL des IP validées (`CURLOPT_RESOLVE`), réponse plafonnée à 1 Mo.
- **Statut :** CORRIGÉ (vérifié). Résiduel : le repli `file_get_contents` (sans cURL) n'épingle pas l'IP.

### V-18 — CSP permissive (`'unsafe-inline'`, `connect-src https:`) — **NON CORRIGÉ**
### V-19 — Économie du jeu calculée par le client (XP, pièces, boutique, badges, étoiles) — **NON CORRIGÉ**
### V-20 — Données personnelles dans l'historique Git public (`api/storage/eduquest.sqlite`) — **NON CORRIGÉ** (décision du propriétaire requise)
### V-21 — Le compte MySQL applicatif a besoin des droits DDL (migrations lancées depuis le web) — **NON CORRIGÉ**
### V-22 — Google Fonts chargé sans consentement ; `legal.php` inexact ; pas d'export / suppression en libre-service — **NON CORRIGÉ**
### V-23 — Le portail privé s'ouvre si la base est indisponible ; fichiers statiques non protégés par le portail — **NON CORRIGÉ**

(Détails, scénarios et recommandations des V-18 à V-23 : `REMAINING_RISKS.md`.)

---

## LOW

| ID | Nom | Fichier | Correction | Statut |
|---|---|---|---|---|
| V-24 | Validation du PIN sans régénération de session ; `pin_ok` non lié à la version du PIN | `api/auth.php`, `includes/bootstrap.php`, `js/db.js` | régénération + rotation CSRF (prise en compte générique du nouveau jeton côté client) ; `pin_ver` | CORRIGÉ (bloquant client détecté puis corrigé ; correctif client non revérifié) |
| V-25 | Oracle de mot de passe / d'e-mail admin quand le portail est fermé | `api/auth.php` | réponse 503 unique | CORRIGÉ (non revérifié) |
| V-26 | `eq_sanitize_admin_data_for_client` renvoyait le JSON brut (secrets) en cas d'échec | `includes/state.php` | renvoie `{}` | CORRIGÉ (vérifié) |
| V-27 | Échecs anonymes du portail évinçant le miroir d'audit admin | `api/gate.php` | journal SQL uniquement | CORRIGÉ (vérifié) |
| V-28 | Upload : aucun quota ; 4 Mo lus avant le contrôle admin ; fileinfo facultatif | `api/upload.php`, `includes/bootstrap.php` | quota 60 / h, plafond de corps réduit pour les non-admins, fileinfo obligatoire | CORRIGÉ (vérifié) |
| V-29 | `media.php` : portail en échec ouvert, cookie de session non durci | `media.php` | 503 en cas d'erreur, mêmes paramètres de cookie | CORRIGÉ (vérifié) |
| V-30 | `.git/` et `.vscode/` protégés par une seule règle mod_rewrite ; règles sensibles à la casse | `.htaccess`, `.github/workflows/deploy.yml` | `RedirectMatch 404`, `[NC]`, `(?i)`, nettoyage au déploiement | CORRIGÉ (vérifié) |
| V-31 | Erreurs PHP masquées seulement après les includes ; pas de gestionnaire d'exception global | `includes/bootstrap.php`, `.user.ini` | masquage en tête, `set_exception_handler`, `.user.ini` | CORRIGÉ (vérifié) |
| V-32 | Workflow de déploiement : pas de bloc `permissions`, droits de `config.local.json` non forcés, pas d'empreinte SSH, action épinglée par tag | `deploy.yml` | `permissions: contents: read`, `concurrency`, écriture atomique + `chmod 600` | PARTIEL (empreinte SSH et épinglage par SHA à faire) |
| V-33 | Contournement du routeur de dev par `\` (Windows) | `outils/dev-router.php` | rejet de `\` et de l'octet nul | CORRIGÉ (vérifié) |
| V-34 | HSTS / cookie `Secure` dépendant d'un `X-Forwarded-Proto` falsifiable ; pas de redirection HTTPS | `includes/bootstrap.php` | XFP accepté uniquement depuis le proxy | PARTIEL (forcer HTTPS dans AlwaysData) |
| V-35 | Repli `root` sans mot de passe ; multi-requêtes PDO autorisées | `includes/db.php` | `root` refusé hors hôte local ; `MYSQL_ATTR_MULTI_STATEMENTS=false` | CORRIGÉ (vérifié) |
| V-36 | Caractères bidi / invisibles dans les pseudos (usurpation visuelle) | `includes/accounts.php`, `api/auth.php`, `api/members.php` | `eq_clean_username()` | CORRIGÉ (vérifié) |
| V-37 | Garde anti-injection de formules CSV incomplète | `api/logs.php` | préfixes `\n | %` et espaces initiaux | CORRIGÉ (vérifié) |
| V-38 | Inscription concurrente → erreur 500 | `includes/accounts.php` | capture SQLSTATE 23000 → 409 | CORRIGÉ (vérifié) |
| V-39 | Absence du contrôle d'origine annoncé dans `llms.txt` | `includes/bootstrap.php` | `eq_require_same_origin()` (+ `X-Forwarded-Host` derrière le proxy) | CORRIGÉ (à tester sur AlwaysData) |
| V-40 | Énumération d'e-mails à l'inscription (409) ; `members.php list` révèle l'existence d'un admin | `api/auth.php`, `api/members.php` | — | NON CORRIGÉ |
| V-41 | Course sur la protection « dernier administrateur » | `api/members.php` | — | NON CORRIGÉ |
| V-42 | Un admin peut désactiver le PIN sans le saisir et réécrire le miroir d'audit | `includes/state.php` | — | NON CORRIGÉ (risque interne) |
| V-43 | PIN faible : haché côté client, 4 chiffres minimum, PBKDF2 à 100 000 itérations | `js/db.js`, `api/auth.php` | nouveaux hashs `sh2_` refusés ; plafond global d'échecs | PARTIEL |

## INFO

| ID | Nom | Statut |
|---|---|---|
| V-44 | Jokers `LIKE` non échappés dans les recherches admin | CORRIGÉ (`eq_like_pattern`) |
| V-45 | `outils/diagnostic.php` affichait la longueur du mot de passe dans les logs CI | CORRIGÉ |
| V-46 | `admin.php` sert la coquille de l'interface admin à tout visiteur (aucune donnée) | NON CORRIGÉ (accepté) |
| V-47 | Images externes autorisées (avatars, articles) → suivi des IP des élèves par un tiers | NON CORRIGÉ |
| V-48 | Banque de questions de secours JS livrée avec les réponses (mode hors-ligne) | NON CORRIGÉ (limite de conception) |
| V-49 | `admin_data` sans validation de schéma côté serveur | NON CORRIGÉ |
