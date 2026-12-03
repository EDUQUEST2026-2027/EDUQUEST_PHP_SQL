# Risques résiduels et vérifications impossibles

Liste honnête de ce qui n'est **pas** résolu, ou pas vérifiable dans l'environnement d'audit.

## 1. Limites de l'audit lui-même

- **Aucun test dynamique exécuté.** PHP, Node.js et MySQL ne sont pas installés sur la machine d'audit. Aucun `php -l`, aucun `npm test`, aucune requête HTTP réelle, aucune base de test. Toutes les vérifications sont des relectures de code (par l'auteur des correctifs, un agent de vérification et une Red Team indépendante).
- **Correctifs non revérifiés par un tiers.** Les compléments ajoutés après la dernière passe de vérification (voir `VULNERABILITIES.md`, statut « non revérifié ») n'ont été relus que par leur auteur : prise en compte générique du jeton CSRF dans `js/db.js`, rattachement des secrets à `validateEndpoint` et restriction du jeton n8n global, refus de l'auto-réinitialisation dans `members.php`, exemption « IP connue » du login, réponse unique quand le portail est fermé, plafond global du portail / PIN sur échecs uniquement, `X-Forwarded-Host` dans le contrôle d'origine, budget IA quotidien.
- **Comportement du proxy AlwaysData non confirmé.** Trois correctifs dépendent de lui : lecture de `X-Forwarded-For` (V-03), détection HTTPS (V-34) et contrôle `Origin` (V-39). **À tester en production** : connexion, PIN admin, synchronisation, upload. Si toutes les API répondent 403 « Origine de la requête refusée », comparer l'en-tête `Origin` aux en-têtes `Host` / `X-Forwarded-Host` reçus.
- **Privilèges réels du compte MySQL de production non vérifiés** (aucun accès). Voir `DATABASE_SECURITY.md`.

## 2. Risques connus non corrigés

### R-01 — Économie du jeu calculée côté client (V-19) — MEDIUM
XP, pièces, étoiles, série, badges, quêtes et achats de la boutique sont envoyés par le navigateur via `api/sync.php`. Le serveur ne fait que plafonner chaque envoi (+2 500 XP / +1 500 pièces par synchronisation, 60 synchronisations par minute). Un élève peut donc gonfler **son propre** compte en quelques minutes, obtenir les articles payants pour 1 pièce et marquer tous les niveaux à 3 étoiles. Il n'y a pas de classement : aucun autre élève n'est affecté, mais les statistiques vues par l'admin sont falsifiables.
**Recommandation :** attribuer les récompenses côté serveur à partir des corrections de `api/quiz.php` / `api/ai.php` (grand livre `rewards_ledger`), ajouter une action d'achat serveur qui débite le prix du catalogue dans une transaction, et ignorer `dash_xp`, `dash_coins`, `dash_ownedSkins` et `dash_badges` envoyés par les non-admins. C'est une refonte, hors du périmètre d'un correctif de sécurité.

### R-02 — Corrigé accessible via `api/quiz.php` `check` (V-09) — MEDIUM
Le plafond quotidien ralentit l'aspiration sans l'empêcher : plusieurs comptes ou adresses IP permettent toujours de récupérer tout le corrigé.
**Recommandation :** mémoriser en session les identifiants de questions réellement servies (comme `ai_pending`), n'accepter qu'une correction par question servie, et ne renvoyer `answerKey` qu'après la tentative.

### R-03 — CSP avec `'unsafe-inline'` et `connect-src https:` (V-18) — MEDIUM (défense en profondeur)
Environ 250 gestionnaires `onclick=` en ligne et 4 blocs `<script>` en ligne empêchent de retirer `'unsafe-inline'`. Une future XSS pourrait lire le jeton CSRF et appeler les API admin. Aucune XSS exploitable n'a été trouvée aujourd'hui.
**Recommandation :** migrer vers `addEventListener`, utiliser des nonces, puis restreindre `connect-src` à `'self'` (sauf en mode secours JS).

### R-04 — Données personnelles dans l'historique Git (V-20) — MEDIUM
`api/storage/eduquest.sqlite` (commits `f8c8620`, `6387316`, supprimé dans `39fac26`) contient environ 8 e-mails `@eduquest.fr` et 6 hashs bcrypt. Il reste lisible dans l'historique du dépôt GitHub.
**Actions (décision du propriétaire, non effectuées) :**
1. changer le mot de passe de tout compte réel concerné ;
2. réécrire l'historique (`git filter-repo --path api/storage/eduquest.sqlite --invert-paths`) puis faire un force-push ;
3. demander à GitHub la purge des caches et vérifier les forks ;
4. lancer `git gc --prune=now` sur le clone de production.

`*.sqlite` et `*.db` sont désormais ignorés par Git.

### R-05 — Droits DDL à l'exécution (V-21) — MEDIUM
`api/catalog.php` (`run_migrations`) et `api/upload.php` créent ou modifient des tables avec le compte web. Le compte applicatif ne peut donc pas être limité à SELECT / INSERT / UPDATE / DELETE.
**Recommandation :** ne lancer les migrations que depuis la CI / SSH avec un compte dédié, retirer `run_migrations` du panneau, et donner au compte web uniquement les droits de manipulation de données (voir `DATABASE_SECURITY.md`).

### R-06 — RGPD (V-22) — MEDIUM
- **Google Fonts :** chargé avant tout consentement, ce qui transfère l'IP des visiteurs vers Google aux États-Unis. Il faut héberger Cinzel et Rajdhani localement, comme Silkscreen.
- **`legal.php` inexact :** il affirme « aucun service tiers », alors que les données passent par l'IA / n8n et par la synchronisation MySQL. Il omet aussi les journaux IP / user-agent et leur conservation (désormais 365 jours), le responsable de traitement, le DPO, la base légale et le consentement parental des moins de 15 ans. La rédaction juridique revient au responsable de traitement.
- **Droits des élèves :** pas d'export ni de suppression de compte en libre-service. Seul l'admin peut supprimer.
- **Photo :** `Image/team/clement-amisse.jpg` montre une personne nommée ; il faut vérifier son consentement.

### R-07 — Le portail privé s'ouvre si la base est indisponible ; fichiers statiques non protégés (V-23) — LOW / MEDIUM
Si MySQL ne répond plus, `eq_gate_is_enabled()` renvoie faux : le site passe en mode secours JS sans portail. Ce mode n'offre aucun accès serveur (toutes les API répondent 503), mais le contenu pré-lancement devient visible. Les `js/*.js`, dont la banque de questions de secours avec ses réponses, sont servis sans contrôle du portail.
**Recommandation :** utiliser un indicateur « portail attendu » hors base (constante ou fichier dans `storage/`) pour fermer en cas d'échec.

### R-08 — PIN admin (V-43) — LOW
Le PIN est haché dans le navigateur (le serveur ne peut pas imposer sa longueur), il peut faire 4 chiffres et il est commun à tous les admins.
**Recommandation :** hachage côté serveur avec `password_hash`, minimum 6 chiffres, PIN par administrateur ou TOTP.

### R-09 — Autres points LOW / INFO non corrigés
- Énumération d'e-mails à l'inscription (réponse 409) et existence d'un admin révélée par `members.php list` (V-40).
- Course sur la protection « dernier administrateur » (V-41).
- Un admin peut désactiver le PIN sans le saisir et réécrire le miroir d'audit `admin_audit` ; la table SQL `logs_audit` reste intacte (V-42).
- Workflow de déploiement : ajouter `fingerprint:` (empreinte SSH, nouveau secret GitHub) et épingler `appleboy/ssh-action` par SHA (V-32).
- Forcer HTTPS dans le panneau AlwaysData, ou ajouter une redirection `.htaccess` adaptée à l'environnement (V-34).
- Repli mot de passe en clair pour l'amorçage du premier admin (V-11) : à remplacer par un script CLI qui appelle `password_hash()`.
- Le compteur par IP du login ne compte que les échecs : sous forte concurrence, une pulvérisation de mots de passe depuis une même IP reste possible dans la limite des plafonds par e-mail.
- `media.php` ne vérifie pas l'empreinte de mot de passe (`pwfp`) : une session révoquée garde l'accès aux médias quand le portail est fermé (faible enjeu).
- Le repli `file_get_contents` (sans cURL) n'épingle pas l'IP résolue.
- Les tentatives de connexion bloquées (`rate_limit`) sont toutes journalisées : croissance de la table possible en cas d'attaque (purge à 365 jours).
- Après le déploiement, chaque admin devra ressaisir son PIN une fois (`pin_ver`).
- Un nouveau PIN ne peut plus être enregistré sur HTTP hors `localhost` (format `sh2_` refusé).
- Images externes autorisées (V-47), banque de secours avec réponses (V-48), `admin_data` sans validation de schéma (V-49).

**Le site n'est pas déclaré « 100 % sécurisé ».** Ce document liste les risques connus à ce jour.
