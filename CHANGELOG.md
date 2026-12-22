# Journal des modifications (CHANGELOG) — EDUQUEST

Toutes les évolutions notables du projet EDUQUEST sont documentées ici.

---

## [Non publié] — 2026-12-22

### Référencement
- **Pages publiques des matières** (`matieres.php`, `css/matieres.css`) : liste de toutes les matières et une page par matière (classes, chapitres de la banque SQL, jamais les réponses), rendues par le serveur.
- **Balises communes** (`includes/seo.php`) : titre, description, URL canonique, Open Graph complet et données structurées schema.org (accueil, fil d'Ariane des matières).
- **`dashboard.php` et `map.php` en `noindex, follow`** : pages personnelles sans contenu propre pour un moteur de recherche.
- **`sitemap.xml`** : accueil canonique (`/`) et une URL par matière active ; `map.php` retirée. **`robots.txt`** : polices de nouveau accessibles aux robots (rendu des pages).
- **Un seul `<h1>` pertinent** sur l'accueil, les crédits et les mentions légales ; icônes PNG (180, 192, 512) pour iOS et l'installation PWA.

---

## [3.4.0] — 2026-12-18

Version de clôture : regroupe toutes les évolutions publiées en production depuis la v3.3.0 (PR #12 à #26).

### Ajouté (18/12/2026)
- **Inscription : case obligatoire « J'ai 15 ans ou plus, ou l'accord de mes parents »** (PR #21). Le serveur exige `ageOk` et garde la preuve dans `donnees_joueur.rgpd_inscription`.
- **Relecture des questions par échantillon** (PR #23) : bouton « Échantillon relecture » dans la Banque SQL (15 questions par matière, export CSV avec colonnes `avis` / `commentaire`).
- **Sauvegarde quotidienne** : `php outils/sauvegarde.php --dossier=quotidien --keep=14`, à lancer par une tâche planifiée AlwaysData (voir `docs/REPRISE_ET_DEPLOIEMENT.md`).
- **Image de partage** (PR #22) : PNG 1200×630 et `og:image` en URL absolue (`eq_abs_url()`).
- **CSP sans `'unsafe-inline'`** (PR #26) : `script-src 'self'` dans la CSP effective. Les 357 gestionnaires `on*=` sont convertis en attributs `data-on-*`, interprétés sans `eval` par `js/core/safe-actions.js` (liste blanche d'appels, précaché par le service worker). Nouveau test `tests/csp-safe-actions.test.js`.
- **Espace Enseignant** (PR #24) : l'onglet Aide de la fiche élève ne propose que les matières du niveau et de la filière de l'élève.

### Modifié
- Toutes les pages passent par `eq_asset()` (cache-busting), code mort retiré (PR #21).
- Contenu en production (via le panneau admin, pas le code) : questions MELEC, 167 énoncés « ___ » réécrits, chapitres vides complétés ; 7 218 questions, 0 chapitre sans question.

### Revue de nuit du 17/12/2026

### Corrigé
- **Feuilles CSS manquantes après le découpage v3.4** : `index.php`, `dashboard.php` et `map.php` rechargent les 5 feuilles `css/pages/*.css` (modales de l'accueil affichées dans le flux, boutons du quiz de la carte sans style). Cache PWA `eduquest-cache-v3.3.1`.
- **Admin mobile** : la barre du haut ne recouvre plus le menu latéral ni les modales (`css/admin.css`). **Espace Enseignant mobile** : contenu de nouveau sur une seule colonne pleine largeur (`css/prof.css`).
- **`admin_students_apply`** (`api/classes.php`) : l'alignement niveau/filière ne touche que les comptes élèves, refus des classes archivées et des déplacements vers la même classe, lectures groupées (plus de requêtes par élève), journal d'audit plus précis.
- **Anti-SSRF n8n** (`includes/n8n-client.php`) : refus des plages IPv6 de traduction (NAT64, 6to4, Teredo), multicast et réservées IPv4.
- **Messagerie enseignant** : « tout marquer comme lu » en une seule requête.
- **Consentement lors d'un déplacement d'élève** (`admin_students_apply`, `transfer_member`) : l'inscription reste consentie seulement si l'élève passe entre deux classes du même enseignant ; vers la classe d'un autre enseignant elle devient non consentie (ce dernier ne peut plus réinitialiser le mot de passe). Nouvelle fonction `eq_classes_same_teacher()`.
- **Mentions légales** (`legal.php`) : plus aucun « À COMPLÉTER » ; aucun DPO désigné à ce jour, serveur n8n auto-hébergé par l'équipe du projet (aucun prestataire tiers).

### Tests
- `tests/front-split-regressions.test.js`, `tests/revue-back-2026-12.test.js` et nouveaux cas d'intégration (`tests/integration/api-smoke.js`).

### Sécurité & Confidentialité
- **Suppression de l'accès au panneau admin depuis les crédits** : retrait des boutons « Panel Admin » et « Modifier les photos dans l'Admin » dans `credits.php` ainsi que de la logique associée dans `js/pages/credits-page.js` (test de non-régression ajouté dans `tests/credits.test.js`).
- **Lots 4 à 8 de l'audit de sécurité (PR #12)** : invitations de classe acceptées par l'élève (`classes_invitations`), codes de classe aléatoires à 8 caractères + limite par IP, expiration des mots de passe temporaires, sessions d'appareils révocables (`sessions_appareils`), export et suppression RGPD en autonomie (`includes/privacy.php`), rétention planifiée et IP tronquées, clés de compteurs HMAC, redirection HTTPS sûre, retrait des scripts inline (`js/core/server-bridge.js`, `js/pages/*.js`) et CSP stricte en mode observation (`csp_rapports`, `api/csp-report.php`, `js/admin/csp-panel.js`).
- **Mentions légales (`legal.php`, PR #15)** : rédaction complète des bases légales, règle des moins de 15 ans, responsable de traitement et contact.

### Corrigé
- **Double authentification TOTP introuvable dans le panneau admin** : `admin.php` ne chargeait pas `js/admin/totp-panel.js` ni `js/prof/qr-svg.js` (`window.EduAdminTotp` restait `undefined`). Les scripts sont désormais chargés, la carte TOTP s'affiche et charge son état automatiquement dans **Réglages** (sous la carte Sécurité & Code PIN) ainsi que dans **Système & SQL**, avec un bouton direct pour activer ou désactiver le TOTP.
- **Tests & cohérence du dépôt** : alignement du contrôle de schéma strict sur les **32 tables** dans `tests/php-sql-audit.test.js`, normalisation des fins de ligne Windows (`CRLF`) dans `tests/security-lot4-2026-12.test.js` et `tests/security-lot6-7-2026-12.test.js`, et mise à jour de l'ensemble de la documentation (`32 tables`, `18 routes API`, `14 modules admin`, `34 suites de tests`, `53 fichiers PHP`).
- **« [object Object] » à la place du titre de séquence** (cartes matières du tableau de bord, titre du quiz, info-bulles de la carte) : `Curriculum.getProgramChapters()` renvoie des chapitres `{ id, label }` que `padSubjectSlots()` (`js/app.js`) recopiait tels quels. Seul le libellé est désormais gardé (`_seqLabel()`), et l'info-bulle de la carte n'affiche plus « (undefined/undefined) ».
- **Espace Enseignant limité à 2 matières** (missions, questions, classes) : `prof.php` charge le catalogue en portée « menu », qui ne contenait pas les matières ; seules les matières personnalisées apparaissaient. La portée « menu » de `eq_catalog_public_payload()` inclut maintenant la liste légère des matières (sans leçons).
- **Historique des réponses jamais enregistré en production** : `questions_historique` existait déjà sous un ancien format (table n8n homonyme), `CREATE TABLE IF NOT EXISTS` la laissait en place et chaque écriture de `api/quiz.php` échouait en silence (0 ligne). Les statistiques « questions les plus ratées » (Espace Enseignant, Suivi & Stats) restaient donc vides. `outils/migrate.php` renomme désormais l'ancienne table en `questions_historique_ancienne_AAAAMMJJ` (données conservées, jamais supprimées) et recrée la table au bon format ; l'échec d'écriture est journalisé ; `outils/diagnostic.php` vérifie le format et liste les tables hors schéma.

### Pilotage admin des classes et des élèves

### Ajouté
- **Attribution des classes** (admin) : sélecteur « Responsable » directement dans la liste (« Aucun » possible, classes sans responsable signalées), carte « Répartition des enseignants » (classes et élèves par enseignant) et transfert de toutes les classes d'un enseignant vers un autre (`api/classes.php` : `set_teacher`, `reassign_all`).
- **Sous-onglet « 👥 Élèves & classes »** (`js/admin/students-classes-panel.js`) : recherche, filtre « sans classe » / par classe / par niveau, sélection multiple puis déplacer, ajouter ou retirer, avec alignement du niveau/filière (`admin_students`, `admin_students_apply`, transaction + journal d'audit).
- **Consentement** : un déplacement garde l'origine de l'inscription (code = consentie, e-mail/admin = non consentie, marquée ✉) ; un ajout par l'admin est non consenti.

### Panneau admin (PR #13)

### Chapitres des questions
- **Plus d'attribution au hasard** : les questions générées sans chapitre étaient rattachées par `index % nbChapitres` (« Résous l'équation… » rangé dans « Arithmétique et nombres premiers »). En maths, chaque type d'exercice porte maintenant son chapitre officiel (`MATH_KIND_CHAPTERS`) ; ailleurs, classement par mots-clés (racines françaises, mots-clés par chapitre) et, sans aucun indice, séquence finale « Révision mixte ».
- **Banque SQL → « Recalculer les chapitres »** : aperçu avant/après, application par lots, anciens chapitres sauvegardés dans `storage/backups/chapitres-*.json`, restauration en un clic.
- Questions à trous / à choix : la consigne n'est plus perdue quand le texte à trous n'a pas de contexte (« Résultat exact : ___. »).

### Contrôles « Qualité & système » (`api/admin-tools.php`)
- Couverture matière × classe, contrôle qualité des questions avec actions groupées, tables hors schéma et colonnes manquantes ou en trop, sauvegardes SQL complètes (liste, à la demande, téléchargement avec mot de passe redemandé), journal d'erreurs PHP masqué.
- La fonction de sauvegarde passe dans `includes/backup.php` (partagée avec `outils/sauvegarde.php`).

### Comptes
- **Double authentification admin (TOTP)** en option, en plus du mot de passe et du PIN (`includes/totp.php`, RFC 6238, anti-rejeu, aucune dépendance).
- **Mot de passe oublié** : demande depuis la fenêtre de connexion, traitée dans Système & SQL (mot de passe temporaire à changer à la connexion). Aucun e-mail sortant.

### Performances
- Les questions SQL de `map.php` et `dashboard.php` ne sont plus recopiées dans la page : `questions-data.php` les sert en fichier JS avec empreinte et ETag (304 à la revalidation).

## [3.3.0] — 2026-12-17

### Matières alignées sur les programmes officiels (rentrée 2026)
- **Technologie retirée de la 6e** : supprimée depuis la rentrée 2023 (arrêté du 7 avril 2023), suppression confirmée par le ministère en juin 2026. Elle reste proposée de la 5e à la 3e.
- **4 enseignements officiels ajoutés (47 matières au total)** :
  - `snt` — Sciences numériques & technologie (tronc commun de 2nde générale et technologique) ;
  - `ens_sci` — Enseignement scientifique (tronc commun 1re/Tle de la voie générale), avec un chapitre « Mathématiques spécifiques » préparant l'**épreuve anticipée de mathématiques de 1re** (session 2026) ;
  - `eps` — Éducation physique & sportive (connaissances théoriques, 6e → Tle) ;
  - `lca` — Langues et cultures de l'Antiquité, latin et grec (option, 5e → Tle).
- Pour chacune : référentiel et chapitres (`js/core/curriculum.js`), amorçage SQL (`sql/schema.sql`), banque de questions (`js/question-bank.js`) et corpus étendu (`js/core/question-expander.js`) : **plus de 300 questions uniques par classe** (`outils/audit-curriculum-and-bank.js` : 0 erreur sur 65 400 questions), île SVG, tableau de bord et choix d'icône admin.
- Accents cassés corrigés sur 12 îles SVG (« FRANÃ‡AIS » → « FRANÇAIS », « € »…).

### Données SQL : aucune perte possible
- **`outils/sauvegarde.php`** : sauvegarde complète de la base (structure + données, `storage/backups/*.sql.gz`, droits 600, 10 dernières gardées, lecture en flux des grosses tables). **Le déploiement la lance avant chaque migration** et s'arrête (retour au code précédent) si elle échoue.
- **Migration unique `migration_programme_officiel_2026_12`** (`outils/migrate.php`, étape 2 quater) : copie intégrale de `matieres_config` dans `configuration_globale.sauvegarde_matieres_20261217` avant tout changement, transaction, et **aucune ligne modifiée en admin n'est touchée** (`modifie_par_admin = 0`). Aucune progression, question ni mission n'est supprimée.

### Espace Enseignant piloté depuis l'admin
- Nouvelle carte **Réglages → « Espace Enseignant : droits & limites »** (`js/admin/teacher-policy-panel.js`) : 10 fonctions activables (créer des classes, ajouter des élèves par e-mail, créer des comptes, réinitialiser un mot de passe, écrire des questions, publier des annonces, créer des missions, donner des bonus, débloquer des niveaux, exporter en CSV) et 6 plafonds (classes actives par enseignant, bonus XP / pièces, récompenses de mission, vérifications d'e-mail par 24 h).
- **Appliqué par le serveur** (`includes/teacher-policy.php`, HTTP 403 explicite) ; `prof.php` masque les boutons des fonctions désactivées et affiche lesquelles le sont. Les valeurs par défaut reproduisent le comportement d'avant ; un plafond ne peut que **réduire** la limite d'origine ; les administrateurs ne sont jamais limités. Stockage dans `configuration_site` (jamais dans le blob `admin_data`), modifications tracées dans `logs_audit` (`teacher_policy_save`).
- API : `api/catalog.php` `get_teacher_policy` / `save_teacher_policy` (admin), `api/teacher.php` `policy` et champ `policy` de `overview` ; `encourage_bonus` renvoie les montants réellement accordés (`awardedXp`, `awardedCoins`).

### Tests
- Nouvelle suite `tests/programme-et-pilotage-2026.test.js` ; 2 nouveaux tests d'intégration (droits enseignants appliqués par le serveur, matières en base).

---

## [3.2.0] — 2026-12-17

### Espace Enseignant dédié (`prof.php`)
- **Nouvelle interface professeur (`prof.php`, `css/prof.css`, 9 modules `js/prof/*.js`) :** vue d'ensemble avec KPIs et alertes « Élèves à aider », gestion complète des classes (création, édition, archivage, duplication, code d'invitation régénérable, lien direct `?join=CODE` et projection avec **QR Code SVG généré localement** par `js/prof/qr-svg.js`), tableau de bord de classe (matrice Élèves × Matières, questions les plus ratées, classement, actions groupées) et **Fiche Élève** (progression, difficultés, coups de pouce, carnet privé, mot de passe temporaire).
- **API dédiées :**
  - `api/teacher.php` : `overview`, `class_dashboard`, `student_detail`, `student_help`, `class_bulk_help`, `note_save` / `note_delete`, `create_student`, `student_update_level`, `student_reset_temp_password`, `export_class_csv`.
  - `api/assignments.php` : missions & devoirs (classe ou élève, 4 types d'objectif) avec progression recalculée par le serveur et réclamation unique de la récompense (`my_assignments`, `claim_reward`).
  - `api/teacher-messages.php` : annonces épinglables, conseils et encouragements, accusés de lecture (`inbox`, `mark_read`).
  - `api/classes.php` : nouvelles actions `teachers`, `archive`, `add_member`, `add_members_batch`, `duplicate`, `transfer_member` et champs `matierePrincipale`, `description`, `anneeScolaire`, `profId`.
- **Côté élève (`js/features/teacher-hub.js` dans `dashboard.php`) :** bloc « Missions de mes profs » et « Messages & Annonces », adhésion à une classe par code, lien ou QR Code.
- **Questions & Signalements intégrés** à l'Espace Enseignant (`js/prof/questions-view.js`) ; le serveur refuse une question dont la matière ne correspond pas au niveau / à la filière (`api/questions.php`, `api/assignments.php`).
- **Admin :** la rubrique « Classes & Groupes » devient « Classes & Profs » (`js/admin/classes-panel.js`) avec réaffectation des enseignants et supervision globale des missions et annonces ; lien « 🎓 Interface Prof » dans la console. Le bouton du personnel sur `index.php` mène un enseignant vers `prof.php`.

### Schéma SQL : 29 tables (+6)
- Nouvelles tables `questions_historique`, `notes_enseignant`, `devoirs_missions`, `devoirs_suivi`, `messages_prof`, `messages_prof_lus` et colonnes `classes_groupes.matiere_principale`, `description`, `annee_scolaire`, `archivee` (création additive par `outils/migrate.php`, contrôle par `eq_db_health()` et `outils/diagnostic.php`).

### Sécurité & cloisonnement
- Capacités RBAC `teacher.panel` et `students.help` ; un enseignant n'agit que sur ses propres classes et leurs élèves (`eq_teacher_owns_student()`, `eq_assert_teacher_student_access()`), y compris dans `api/analytics.php` et `api/members.php` (liste filtrée sur ses élèves).
- Limites de débit sur les bonus, créations de comptes, mots de passe temporaires, missions et messages ; toutes les actions sensibles sont tracées dans `logs_audit`.

### Corrections
- Erreur 500 sur `class_dashboard`, affichage des élèves et de leur progression, retrait d'un élève d'une classe, filtrage des niveaux et filières par matière dans le générateur, l'éditeur et les missions.

### Documentation, versions & commentaires
- Nouveau guide [`docs/ESPACE_ENSEIGNANT.md`](docs/ESPACE_ENSEIGNANT.md) ; README, `llms.txt` et tous les guides `docs/` mis à jour (29 tables, 16 routes API, 38 fichiers PHP, 24 suites de tests).
- **Numéro de version unifié en 3.2.0** : `EQ_VERSION`, `package.json`, marqueur `schemaVersion` de `outils/migrate.php`, payload n8n par défaut, cache PWA `eduquest-cache-v3.2.0` et bandeaux d'en-tête de tous les fichiers (auparavant de v2.1.2 à v3.4.0). Règle de mise à jour ajoutée dans `docs/GUIDE_CONTRIBUTION.md`.
- Commentaires corrigés : 19 filières (et non 18), 29 tables, actions réelles de `api/teacher.php` et `api/classes.php`, format du code d'invitation, navigation de `prof.php`.

---

## [3.1.1] — 2026-12-10

### Audit complet PHP, SQL, Sécurité & Alignement Front/Docs
- **Sécurité API, sessions & médias (`includes/bootstrap.php`, `media.php`, `api/*.php`, `includes/n8n-client.php`, `api/upload.php`) :**
  - `eq_api_init()` vérifie désormais le jeton CSRF avant d'évaluer `eq_is_admin()` ou de relever le plafond de lecture `php://input` (évitant toute mutation de session sur requête non authentifiée), et `eq_input()` rejette en HTTP 400 tout corps `application/json` malformé.
  - Application dès l'ouverture de session de la durée configurée (`eq_session_lifetime_seconds()`), parité du payload de repli `eq_head_bridge()` (`gate`, `adminPanelUnlocked`), et alignement de la politique mot de passe (`eq_validate_admin_password`) pour le rôle `enseignant` sur `api/auth.php`.
  - Neutralisation CSV unifiée (`eq_csv_cell()`) appliquée dans `api/questions.php`, `api/analytics.php` et `api/logs.php` (y compris après espaces/sauts de ligne initiaux, `|` et `%`), et correction de l'export `questions_bank`.
  - Durcissement de `media.php` (vérification `statut`, empreinte `pwfp` et détection HTTPS derrière reverse proxy), de `api/upload.php` (concordance MIME via `getimagesizefromstring()`), et de `includes/n8n-client.php` (épinglage IP / échec fermé si `curl` absent + filtrage du masque `'***'` étendu aux `providers` dans `includes/catalog.php`).
- **Fiabilité SQL (MariaDB strict / `ONLY_FULL_GROUP_BY`) & Anti-triche (`api/classes.php`, `api/analytics.php`, `api/members.php`, `includes/state.php`, `outils/migrate.php`, `outils/diagnostic.php`) :**
  - Remplacement du `GROUP BY` non strict dans `api/classes.php` (`list`) par une sous-requête corrélée, validation `niv`/`fil` dans `update`, et synchronisation de `parametres` lors des changements de classe/filière.
  - Cloisonnement strict de `hardQuestions` dans `api/analytics.php` selon le périmètre enseignant/classe/filtres, contrôle `eq_gate_is_allowed()` pour les enseignants et garde-fou `promote_batch` dans `api/members.php`.
  - Fermeture du contournement de progression `N-1` (`stars === 0`) et affinement des contrôles boutique dans `includes/state.php`, utilisation de `eq_starting_coins()` dans `eq_reset_progress()`, et préservation des objets JSON vides `{}` dans `api/catalog.php` (`eq_get_global_object()` / `eq_normalize_admin_data_objects()`).
  - Correction `mb_strtolower(..., 'UTF-8')` du recalcul `question_hash` dans `outils/migrate.php`, relèvement du seuil PHP `8.1.0` dans `outils/diagnostic.php`, et soft-delete des succès personnalisés supprimés dans `includes/catalog.php`.
- **Contrats Front-end, Catalogue & Tests (`js/admin/questions-panel.js`, `index.php`, `tests/*.test.js`) :**
  - Correction de l'inversion Vrai/Faux à l'import CSV et dans `rowToDraft()`, ajout de la source `import_file` (avec `includes/questions.php`), alignement des paliers `remediation`/`approfondissement` et des libellés filières (`fi.label`).
  - Mise à jour de `index.php`, `dashboard.php` et `admin.php` pour refléter les **19 filières** (`bac_pro_ciel` et `bts_ciel` explicites) et ajout de `tests/php-sql-audit.test.js` (23 suites de tests au total).

---

## [3.1.0] — 2026-12-08

### Sessions persistantes, Sécurité & Gestionnaires de mots de passe
- **Sessions jeu persistantes (`includes/bootstrap.php`, `api/auth.php`, `api/session.php`, `js/server-sync.js`) :**
  - Maintien de la connexion jeu pendant **30 jours glissants** (réglable de 1 à 365 j via `sessionDurationDays`) pour les élèves, enseignants et administrateurs via cookie `EDUQUESTSID` étendu + jeton persistant HttpOnly sans état `EDUQUEST_REM` signé par HMAC-SHA256 (`remember_secret` dans `configuration_globale`).
  - Reprise silencieuse après veille prolongée / purge `/tmp` (récupération automatique HTTP 419 CSRF via `api/session.php` et mise à jour horaire de `joueurs.derniere_cnx`).
  - Révocation immédiate des sessions et cookies persistants lors d'une déconnexion, d'un changement/reset de mot de passe (`pwfp`) ou d'une suspension (`statut`).
- **Verrouillage isolé du panneau d'administration :**
  - L'expiration d'inactivité (15 min par défaut, réglable librement `1–240 min` dans **Réglages → Sécurité** avec synchro SQL immédiate) verrouille **uniquement** l'accès au panneau admin (`admin_panel_ok`, `pin_ok`) sans jamais déconnecter l'administrateur du jeu.
  - Nouvelles actions `unlock_admin` (rouvre `admin.php` sans déconnecter du jeu en cas d'échec) et `ping_admin` (aligne le minuteur serveur sur l'activité réelle).
- **Compatibilité gestionnaires de mots de passe (`index.php`, `js/app.js`, `js/admin.js`) :**
  - Conversion de `#panelLogin` et `#panelRegister` en vrais `<form method="post">` avec `<label for>`, `name`, `autocomplete="username"` / `current-password` / `new-password` / `nickname` et boutons `type="submit"`.
  - Isolation (`data-lpignore` / `data-1p-ignore` / `data-bwignore`) des champs non-connexion dans `admin.php` (clés API, n8n, création membre, PIN).

### Gestion pédagogique avancée, RBAC & Console Admin repensée
- **Schéma SQL étendu (`sql/schema.sql`, `outils/migrate.php`) :** **23 tables, 0 vue** avec ajout de `succes_config`, `regles_jeu_config`, `signalements_questions`, `classes_groupes`, `classes_membres`, `evenements_config`, et colonnes `joueurs.statut`, `motif_suspension`, `doit_changer_mdp`.
- **Console Admin modernisée (`js/admin.js`, `css/admin.css`, 8 modules `js/admin/*.js`) :**
  - Navigation latérale groupée en 5 domaines (16 rubriques) avec recherche instantanée, tiroir responsive tablette/mobile, fil d'Ariane et page d'accueil récapitulative (`home`).
  - **Éditeur complet de progression & suivi des comptes (`api/members.php` `get_game_data` / `save_game_data`) :** modification par onglets de la classe, filière, XP, pièces, score, série/combo, progression 0–100 et étoiles par matière (écritures SQL groupées multi-lignes), paliers adaptatifs, succès, boosters, boutique, quêtes et classes — **sans accès ni modification des données personnelles**.
  - **Pilotage intégral des paramètres :** exposition et branchement PHP/JS de tous les réglages (durée de session, mode Invité, verrou classe/filière élève, signalement questions, code classe, boosters en quiz, explications après réponse, Série/Combo, seuil urgent chrono, longueur min. mdp, essais max connexion, plafonds anti-triche, pièces de départ, XP/niveau, plafond combo, bonus Sablier, nombre/récompenses quêtes).
  - **RBAC Enseignant, Classes réelles, Suivi & Stats, Signalements, Corbeille/Snapshot JSON, Import/Export CSV/JSON et Événements planifiés** (`api/analytics.php`, `api/classes.php`, `api/catalog.php`, `api/questions.php`, `api/quiz.php`).
- **Interface Tablette, Succès & Cache-busting :** mise en page tablette dédiée (`681px–1280px`), refonte de l'affichage des Succès, masquage du bouton `Administration` pour les non-staff sur `index.php`, suppression propre des matières personnalisées et cache-busting automatique `eq_asset()` (`filemtime`) + PWA `v3.0.5`.

---

## [3.0.0] — 2026-12-03

### Architecture SQL-First, Mode Secours JS & Persistance Push-Safe
- **Schéma SQL canonique (`sql/schema.sql`) :** 18 tables initiales (étendues ensuite à **23 tables, 0 vue**), incluant les tables structurées `niveaux_config`, `filieres_config`, `matieres_config`, `configuration_site`, `configuration_ia`, `logs_connexion`, `logs_audit` et l'enrichissement de `questions_bank` (`filiere`, `source`, `question_hash`, `ordre`, `cree_par`).
- **Protection anti-écrasement (`modifie_par_admin = 1`, `supprime = 1`) & migrations additives (`outils/migrate.php`) :** toute modification ou suppression réalisée sur `admin.php` survit aux futurs `git push` et déploiements AlwaysData (`.github/workflows/deploy.yml` exécute `outils/migrate.php` automatiquement).
- **Priorité stricte SQL #1 (`includes/catalog.php`, `includes/state.php`, `js/server-sync.js`, `js/admin-store.js`, `js/app.js`) :** quand MySQL répond (`dbMode === 'sql'`), catalogue, réglages et questions SQL priment sur le navigateur et les fichiers JS, qui basculent en **mode secours uniquement** si SQL est indisponible. Option **Mode 100 % SQL** (`sqlOnlyQuestions`) ajoutée pour les questions.

### Migration complète Make.com → n8n & Auto-persistance des questions
- **Client serveur `includes/n8n-client.php` & proxy `api/ai.php` :** remplacement complet de Make par **n8n** (`n8n_webhook`, en-tête secret configurable `n8nAuthHeader` / `n8nAuthToken`, défaut `X-N8N-Token`, génération unitaire et par lots 1–20, anti-SSRF strict, alias silencieux de rétrocompatibilité pour d'anciennes entrées `make_webhook`).
- **Lien questions SQL ↔ n8n (`includes/questions.php`, `api/questions.php`, `api/quiz.php`) :** auto-enregistrement dans `questions_bank` avec déduplication SHA-1 (`question_hash`), génération en lot n8n → SQL, import depuis la banque JS de secours → SQL et route `api/quiz.php { action: 'list' }`.

### Sécurité, Journaux Anti-Brute-Force & Panneau Admin Modulaire
- **Journaux complets (`includes/security-log.php`, `api/logs.php`, `api/auth.php`, `api/gate.php`) :** journalisation de toutes les tentatives (succès et échecs : élève, admin, PIN, inscription, portail privé, HTTP 429) dans `logs_connexion` (repli `storage/logs/auth-fallback.log`), audit admin dans `logs_audit`, détection d'IPs/e-mails suspects, déblocage 1 clic, purge et export CSV neutralisé contre l'injection de formules.
- **3 nouveaux onglets admin modulaires chargés à la demande (`js/admin/system-panel.js`, `js/admin/questions-panel.js`, `js/admin/logs-panel.js`, `admin.php`, `js/admin.js`) :** helper factorisé `EduAdminApi`, **Banque SQL & n8n** (CRUD 6 types + générateur + import), **Logs & Sécurité** (alertes brute-force + filtres + déblocage + CSV + purge), **Système & SQL** (badge `🟢 SQL Prioritaire` / `🟠 Mode Secours JS`, santé 18 tables, migrations 1 clic, test n8n).
- **Optimisation AlwaysData & PWA (`.htaccess`, `sql/.htaccess`, `storage/.htaccess`, `outils/dev-router.php`, `outils/diagnostic.php`, `service-worker.js`, `package.json`, `llms.txt`) :** cache PWA `eduquest-cache-v3.0.0`, blocage strict des dossiers `sql/` et `storage/`, refonte complète de `llms.txt` et mise à jour de l'ensemble de la documentation.

---

## [2.1.2] — 2026-11-26

### Corrections crédits, optimisation serveur & mobile, tri des fichiers
- **Sauvegarde des photos d'équipe dans les crédits (`js/admin.js`, `js/admin-store.js`, `js/server-sync.js`, `api/upload.php`) :**
  - Compression client automatique sur `<canvas>` (photos jusqu'à 15 Mo redimensionnées en 480×480 JPEG ~35–65 Ko) avant upload vers `api/upload.php` ou sauvegarde locale.
  - Sauvegarde automatique immédiate après import de photo et flush synchrone `window.EduSync.flush()` en mode serveur PHP/MySQL avec vérification de `applied`/`ignored` (évite tout retard ou échec silencieux avant d'ouvrir `credits.php`).
  - Détection réelle des dépassements de quota `localStorage` dans `AdminStore._write()` avec rollback propre et message d'erreur explicite.
  - Création automatique à la volée de la table `medias` dans `api/upload.php` si un serveur n'avait pas encore exécuté sa migration.
- **Préparation & optimisation serveur (`.htaccess`, `includes/bootstrap.php`, `includes/state.php`, `api/members.php`, `dashboard.php`, `map.php`, `service-worker.js`) :**
  - Compression HTTP **Brotli + GZIP** (`mod_brotli`, `mod_deflate`) + fallback GZIP PHP (`ob_gzhandler`), réduisant ~80 % du trafic texte/JS/CSS/SVG.
  - Élimination de la requête SQL N+1 dans `api/members.php` (`LEFT JOIN parametres` unique), cache statique par requête sur `configuration_globale` (`eq_global_cache`) et mise à jour différentielle de `inventaire` dans `eq_save_options()`.
  - Cache navigateur statique long (`mod_expires` + `Cache-Control: immutable` 1 an pour SVG/WOFF2/images, 7 jours `stale-while-revalidate` pour CSS/JS, `no-cache` sur `service-worker.js` / `manifest.webmanifest`) + préchargement `Silkscreen-Regular.woff2`.
  - Limitation de concurrence du précachage PWA (`PRECACHE_CONCURRENCY = 6`) et incrément du cache vers `eduquest-cache-v2.1.4`.
- **Optimisation mobile & charge appareil (`css/global.css`, `css/style.css`, `css/admin.css`, `credits.php`, `js/app.js`, `js/core/audio-manager.js`) :**
  - Pause complète des animations CSS en onglet masqué (`body.tab-hidden` sur `visibilitychange`, 0 % GPU/batterie en arrière-plan).
  - `content-visibility: auto` sur les grandes grilles (43 matières, 98 articles, 79 succès) et retrait des `backdrop-filter` coûteux sur les cartes défilantes mobiles (`≤ 768px`).
  - `touch-action: manipulation`, `min-height: 100dvh`, safe-area iOS/Android, réduction progressive des étoiles/nuages (22/2 sur `≤ 480px`), respect de `navigator.connection.saveData` & `prefers-reduced-motion` et `audioEl.preload = 'none'` sur mobile.
- **Tri & allègement des fichiers (~902 Ko libérés) :** suppression de `backup-avant-php.zip` (549 Ko), `.DS_Store` (6 Ko), `PressStart2P-*` inutilisés (153 Ko), doublons `Silkscreen-*.ttf` (63 Ko), ancien `test.html` redondant (72,5 Ko) et minification XML validée des 71 SVG (58,6 Ko).
- **Guide de reprise externe :** ajout de [`docs/REPRISE_ET_DEPLOIEMENT.md`](docs/REPRISE_ET_DEPLOIEMENT.md) pour permettre à toute personne externe de déployer, maintenir et faire évoluer le projet en autonomie.

### Documentation, Analyse & Commentaires complets
- **Uniformisation globale sur `v2.1.2`** across PHP (`EQ_VERSION`, pieds de page), PWA (`eduquest-cache-v2.1.2`), `package.json`, `robots.txt`, `sitemap.xml`, `llms.txt` et `creation_tables.txt`.
- **Documentation complète mise à jour et enrichie :**
  - Création de [`docs/SECURITE.md`](docs/SECURITE.md), [`docs/ANALYSE_TECHNIQUE.md`](docs/ANALYSE_TECHNIQUE.md) et `CHANGELOG.md`.
  - Refonte complète de [`README.md`](README.md), [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md), [`docs/BACKEND_PHP_MYSQL.md`](docs/BACKEND_PHP_MYSQL.md), [`docs/API_PERSISTENCE.md`](docs/API_PERSISTENCE.md), [`docs/GUIDE_CONTRIBUTION.md`](docs/GUIDE_CONTRIBUTION.md) et [`llms.txt`](llms.txt).
  - Mise à jour de `legal.php` pour refléter fidèlement les deux modes (PHP/MySQL et repli local hors-ligne).
- **Couverture complète en commentaires (PHPDoc / JSDoc / CSS / Tests) :** ajout et uniformisation des en-têtes, bannières de sections et docblocks sur l'ensemble des 22 fichiers PHP, 18 modules JS, 4 feuilles CSS, `test.html` et 18 fichiers de tests.
- **`package.json` :** ajout de `js/core/skills-summary.js` dans `npm run check` et ajout du script `npm run check:all`.

### Corrections de bugs, synchronisation & responsive multi-appareils (19 correctifs)
- **Options & Thèmes (`js/app.js`, `index.php`) :** correction des icônes `'volume'` → `'volumeOn'`/`'volumeLow'`, préservation de la couleur `--c-gold` d'un thème boutique lorsque `uiPreset === 'default'`, ajout de `id="optionsNiveauHint"` sur `index.php` et soumission clavier (`Entrée`) sur les champs de connexion/inscription.
- **Synchronisation Carte ↔ Dashboard (`js/app.js`, `js/db.js`, `js/core/audio-manager.js`) :** rafraîchissement immédiat de `carteSubject` lors d'un changement de classe/filière depuis `map.php`, synchronisation par classe de la progression et de `dash_equippedTitle`, alignement de `resetProgress` local sur `eq_reset_progress()` PHP, et synchronisation du bouton audio flottant avec `#musiqueActive`.
- **Admin & Anti-triche (`js/admin.js`, `includes/state.php`) :** correction des aperçus d'icônes matière `media.php?id=…` (suppression du préfixe `'Image/ile/'`), ajout de l'avatar gratuit `'david-martinez'` dans `EQ_FREE_STARTER_ITEMS`.
- **Responsive `320px → 1440px+` (`css/style.css`, `css/global.css`, `css/admin.css`, `js/quiz-engine.js`, `js/core/skills-summary.js`) :** grille CSS 2 colonnes `.dash-vf-row` pour Vrai/Faux, `flex-wrap: wrap` sur `.dash-tabs` et `.adm-top-right`, règles dédiées `≤ 420px` (`.map-header`, `.dash-bottom-nav`, `.dash-skills-*`), élargissement du radar SVG (`viewBox="0 0 360 286"`), styles `.audio-toggle-fab` dans `admin.css`, `forwards` sur le `fadeOut` des notifications et `z-index: 500` sur `.admin-panel-link`.
- **CSP, SEO & PWA (`includes/bootstrap.php`, `robots.txt`, `manifest.webmanifest`, `service-worker.js`) :** ajout de `worker-src 'self'; manifest-src 'self';`, blocage de `/api/`, `/includes/`, `/outils/` et `/media.php` dans `robots.txt`, mise à jour du manifeste (`43 matières officielles`) et nouvelle suite de 11 tests `tests/audit-fixes.test.js` (total **156 tests**).

---

## [2.1.0] — 2026-11-26

### Synthèse de niveau & Bilan des compétences
- Ajout du moteur UMD **`js/core/skills-summary.js`** (`SkillsSummary`) et de son onglet dédié dans `dashboard.php` : 6 rangs progressifs, 5 piliers pondérés, diagramme radar SVG natif, points forts, axes de progrès prioritaires, conseil actionnable et rapport texte copiable (+ suite `tests/skills-summary.test.js`).

### Environnement de travail PHP local (VS Code + XAMPP)
- Ajout de `.vscode/settings.json`, `.vscode/tasks.json`, `.vscode/launch.json`, `.vscode/extensions.json` et du routeur sécurisé `outils/dev-router.php` (reproduisant `.htaccess` sous `php -S`).

### Durcissement de sécurité & corrections UI titres longs
- **Correction 100 % serveur (`api/quiz.php`, `includes/questions.php`) :** les bonnes réponses de `questions_bank` ne sont plus envoyées au navigateur.
- **Proxy Multi-IA serveur anti-SSRF (`api/ai.php`) :** isolation des clés API/webhooks côté serveur, blocage des IP privées/locales/métadonnées cloud et coffre-fort de réponses en session (`$_SESSION['ai_pending']`).
- **Anti-triche & En-têtes durcis (`includes/state.php`, `includes/bootstrap.php`, `api/upload.php`, `media.php`, `service-worker.js`, `.htaccess`) :** plafonds XP/pièces/boosters/séries/progression, double contrôle MIME + ré-encodage GD, CSP stricte, protection XSS et non-cachage des pages authentifiées (+ suite `tests/security-hardening-and-ui.test.js`).
- **UI anti-débordement :** correction des débordements provoqués par les titres longs sur l'ensemble des pages.

---

## [2.0.0] — 2026-11-25

- Migration complète vers **PHP 8 + MySQL** (`includes/`, `api/auth.php`, `api/members.php`, `api/sync.php`, `api/upload.php`, `media.php`, `js/server-sync.js`, `sql/schema.sql`, `outils/diagnostic.php`, déploiement CI/CD AlwaysData).
- Intégration des tables n8n (`questions_bank`, `profils`, `questions_historique`, `kv_counters`).

---

## [1.30.0] — Versions front-end & contenus pédagogiques

- 9 classes (`6e → BTS 2`), 18 filières officielles filtrées par niveau, 43 matières illustrées 100 % SVG (dont Allemand), 98 articles boutique, 27 avatars SVG, 16 thèmes visuels, 79 succès, 5 boosters, moteur adaptatif 240 signatures, page `credits.php` et sécurité locale PBKDF2-SHA256 / PIN / journal d'audit.
