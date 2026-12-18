# Guide de Contribution & Maintenance — EDUQUEST v3.4.0

Ce guide décrit la mise en place de l'environnement de développement local, les **34 suites de tests automatisés**, les protocoles d'extension (questions, matières, API) et les standards de qualité et de documentation du projet.

---

## 0. Démarrer le projet en local (VS Code + XAMPP)

EDUQUEST est distribué sous licence **GNU GPL v3 ou ultérieure** ([LICENSE](../LICENSE)) ; toute contribution est publiée sous cette même licence.

### Prérequis
- **PHP ≥ 8.1** (testé en CI sur PHP 8.1 et 8.4, version de production AlwaysData avec MariaDB 11.8 ; XAMPP local en PHP 8.2 ; types de retour `: never` utilisés dans `includes/bootstrap.php`) avec les extensions `pdo_mysql`, `mbstring` (et optionnellement `fileinfo`, `gd`, `curl`, `zlib`, `intl`).
- **MySQL 8.0+ / MariaDB 10.4+** en mode strict (`STRICT_TRANS_TABLES,STRICT_ALL_TABLES,ONLY_FULL_GROUP_BY`, XAMPP, WAMP, MAMP ou Laragon).
- **Node.js ≥ 18** pour la suite de tests unitaires et les vérifications statiques (aucun `npm install` requis : 0 dépendance externe).

### Configuration VS Code incluse (`.vscode/`)
1. Ouvrir le dossier du projet dans VS Code et accepter les extensions recommandées (`.vscode/extensions.json`) : `Intelephense`, `PHP Server`, `PHP Debug (Xdebug)`, `MySQL Client`, `ESLint`.
2. Lancer MySQL (`Ctrl+Shift+P` → *Tasks: Run Task* → **`MySQL : Démarrer XAMPP MySQL`**), créer la base `eduquest` et exécuter [`sql/schema.sql`](../sql/schema.sql) (32 tables, 0 vue) dans phpMyAdmin ou lancer `php outils/migrate.php`.
3. Copier `includes/config.local.example.php` en `includes/config.local.php` (jamais commité — présent dans `.gitignore`) si vos identifiants diffèrent des valeurs par défaut XAMPP.
4. Appuyer sur **`Ctrl+Shift+B`** pour lancer **`PHP : Démarrer le serveur local (http://127.0.0.1:8000)`** (exécute `php -S 127.0.0.1:8000 outils/dev-router.php` qui reproduit les règles de `.htaccess`) ou sur **`F5`** pour ouvrir le site dans Chrome/Edge.
5. Vérifier la liaison base de données :
   ```bash
   php outils/diagnostic.php
   ```

> ⚠️ **Ne jamais commiter** `includes/config.local.php` ni `includes/config.local.json`.

---

## 1. Exécution des tests et contrôles automatisés

### A. Tests unitaires & contrôle statique Node.js (**34 suites `tests/*.test.js`**)

```bash
node tests/check-project.js   # Contrôle statique JS + JSON + PHP (si `php` est dans le PATH)
npm test                      # Exécute node --test tests/*.test.js (Windows PowerShell : npm.cmd test)
npm run check:all             # Enchaîne check + test (Windows PowerShell : npm.cmd run check:all)
```

#### Inventaire des 34 suites de tests (`tests/`) :
1. `tests/adaptive-and-multi-ai.test.js` : anti-triche 3★ persisté, reset sur échec, mémoire FIFO 240 signatures et sélection Multi-IA.
2. `tests/admin-store.test.js` : validation des 6 types de questions, cycles, classes autorisées, avatars SVG, `siteConfig` et `aiConfig`.
3. `tests/audio-manager.test.js` : musique continue inter-pages, coupure manuelle persistée, synchronisation inter-onglets et extinction sur Quitter.
4. `tests/audit-fixes.test.js` : non-régression des corrections d'audit (icônes Options, thème boutique vs preset UI, formulaire `<form>` connexion/inscription, `eq_asset()`, grille Vrai/Faux, `audio-toggle-fab`, CSP, `robots.txt`).
5. `tests/cookies.test.js` : conformité RGPD/CNIL, durée 12 mois et granularité du consentement.
6. `tests/credits.test.js` : intégrité des 7 créateurs, photo `Image/team/clement-amisse.jpg`, persistance `AdminStore`, filtrage XSS et absence d'accès au panneau admin depuis `credits.php`.
7. `tests/curriculum.test.js` : intégrité du référentiel pédagogique de secours (`js/core/curriculum.js`).
8. `tests/daily-quests.test.js` : déterminisme Mulberry32, tirage Fisher-Yates et renouvellement minuit.
9. `tests/db.test.js` : isolation par portée `_userScope()`, boosters, combos, bouclier d'étoile et tentatives anti-triche.
10. `tests/filieres-and-improvements.test.js` : cohérence stricte niveau ↔ 19 filières, 47 matières (dont Allemand), intégrité SVG (47 îles + 27 avatars) et gestion cache PWA runtime.
11. `tests/game-rules-and-session.test.js` : règles pures (étoiles, 5 boosters, multiplicateurs, pipeline `QuizSession.submit`).
12. `tests/management-v31.test.js` : RBAC enseignant, classes & codes d'invitation, édition de progression, signalements et événements datés.
13. `tests/php-sql-audit.test.js` : vérifications PHP/SQL/JS (neutralisation `eq_csv_cell()`, `eq_save_progress()`, `eq_input()`, strict-mode `api/classes.php`, `api/analytics.php`, `media.php`, import CSV Vrai/Faux).
14. `tests/project-integrity.test.js` : cohérence des 32 tables entre `sql/schema.sql`, `includes/db.php` et `outils/diagnostic.php`, absence de vues et d'artefacts retirés.
15. `tests/question-bank.test.js` : déterminisme procédural, non-répétition et séparation stricte Collège / Lycée / BTS.
16. `tests/quiz-engine.test.js` : rendu et notation des 6 types de questions avec distance de Levenshtein.
17. `tests/quiz-timer.test.js` : chronomètre à horloge réelle (`Date.now`), réessais et expiration unique.
18. `tests/security-audit-2026.test.js` : audit de sécurité (IP client `eq_client_ip()`, SSRF `eq_n8n_validate_url()`, RBAC, anti-triche).
19. `tests/security-hardening-and-ui.test.js` : CSP, en-têtes HTTP, anti-triche serveur `state.php`, `api/quiz.php`, `api/ai.php`, `api/upload.php`, PWA sécurisé et anti-débordement des titres longs.
20. `tests/security-options-themes.test.js` : PBKDF2-SHA256 salé, politique mot de passe admin, `verifyAdminSession`, verrou `sessionStorage`, anti-force brute, PIN, audit, Options sur place et déblocage Boutique → Options.
21. `tests/site-gate.test.js` : portail d'accès privé (`site_gate`), isolation par scope et `media.php`.
22. `tests/skills-summary.test.js` : calcul des 5 piliers, 6 rangs, statuts de matières, points forts/axes prioritaires, radar SVG et export texte (`SkillsSummary`).
23. `tests/svg-and-audit.test.js` : bibliothèque `EduIcons`, parité procédurale `procIdx`, élisions françaises, purge RGPD, atomicité `importJson` et masquage des clés API.
24. `tests/teacher-panel.test.js` : Espace Enseignant (`prof.php`) — schéma et migrations des tables enseignant, RBAC `teacher.panel` et cloisonnement par classe, QR Code SVG local, intégrité de `js/prof/*` et lien `?join=CODE`.
25. `tests/security-teacher-2026-12.test.js` : audit sécurité enseignant du 17/12/2026 (consentement `ajoute_par_prof`, changement forcé du mot de passe temporaire, quotas de recherche par email).
26. `tests/security-lot1-2026-12.test.js` : lots 1 et 3 de l'audit du 17/12/2026 (panneau admin, PIN, signalements, déploiement).
27. `tests/programme-et-pilotage-2026.test.js` : 47 matières conformes au programme officiel (SNT, Enseignement scientifique, EPS, LCA ; Technologie de la 5e à la 3e), migration sauvegardée et droits enseignants pilotés depuis l'admin.
28. `tests/historique-reponses.test.js` : réparation par `migrate.php` d'une ancienne table `questions_historique` (n8n) au mauvais format, journalisation des échecs d'écriture et contrôle dans `diagnostic.php`.
29. `tests/chapitres-coherence.test.js` : cohérence des chapitres officiels et du recalcul des chapitres sur la banque de questions.
30. `tests/totp.test.js` : génération/vérification RFC 6238 et protection anti-rejeu de la 2FA TOTP admin (`includes/totp.php`).
31. `tests/security-lot4-2026-12.test.js` : lot 4 de l'audit (invitations de classe `classes_invitations`, codes aléatoires 8 car. + limite IP, expiration mot de passe temporaire).
32. `tests/security-lot5-2026-12.test.js` : lot 5 de l'audit (sessions révocables `sessions_appareils`, déconnexion d'appareils).
33. `tests/security-lot6-7-2026-12.test.js` : lots 6 et 7 (RGPD export/suppression, rétention, IP tronquées, clés HMAC, redirection HTTPS, plafonds).
34. `tests/security-lot8-2026-12.test.js` : lot 8 (CSP stricte en mode observation `csp_rapports`, retrait des scripts inline).

### B. Syntaxe PHP (53 fichiers `.php`)

```powershell
# Contrôle syntaxique de tous les fichiers PHP (tâche VS Code disponible)
Get-ChildItem -Recurse -Filter '*.php' | Where-Object { $_.FullName -notmatch 'node_modules' } | ForEach-Object { & 'C:\xampp\php\php.exe' -l $_.FullName }
```

---

## 2. Ajouter ou modifier des questions

Les questions proviennent de trois sources complémentaires :
1. **Leçons socles & générateurs procéduraux :** `js/app.js` (`RAW_DASH_SUBJECTS`) et `js/question-bank.js` (`FACT_BANKS` + générateurs jusqu'au niveau 100).
2. **Panneau d'administration (`admin.php`) :** enregistrées dans `eduquest_admin_data` (`configuration_globale`).
3. **Table SQL `questions_bank` (n8n) :** lues côté serveur par `includes/questions.php` et corrigées via `api/quiz.php`.

### Formats de questions supportés par `QuizEngine` :
1. **QCM (`type: 'qcm'`) :** `{ q, opts: ["A","B","C","D"], correct: 0, exp }`
2. **Vrai / Faux (`type: 'vrai_faux'`) :** `{ type: "vrai_faux", q, correct: true, exp }`
3. **Réponse courte (`type: 'reponse_courte'`) :** `{ type: "reponse_courte", q, accepted: ["peint", "Peint"], exp }`
4. **Texte à trous (`type: 'texte_a_trous'`) :** `{ type: "texte_a_trous", q, textWithBlanks: "E = m * ___^2", blanks: [["c","C"]], distractors: ["v","a"] }`
5. **Texte à choix déroulant (`type: 'texte_a_choix'`) :** `{ type: "texte_a_choix", q, textWithBlanks: "Il pleut, ___ je prends un parapluie.", choices: [["donc","mais","car"]], blanks: [["donc"]] }`
6. **Association / Paires (`type: 'drag_and_drop'`) :** `{ type: "drag_and_drop", q, items: ["Hugo","Molière"], targets: ["Les Misérables","Le Tartuffe"], pairs: { "Hugo": "Les Misérables", "Molière": "Le Tartuffe" } }`

---

## 3. Standards de code, sécurité et documentation

- **Backend PHP (`includes/`, `api/`) :**
  - Toujours commencer par `declare(strict_types=1);` et `require __DIR__ . '/../includes/bootstrap.php';` puis `eq_api_init();` sur toute route API.
  - Requêtes SQL exclusivement préparées via `eq_query()` / `eq_upsert()` ; jamais d'interpolation SQL directe (utiliser `eq_sql_ident()` si un nom de table/colonne est dynamique).
  - Ne jamais renvoyer de secrets API, de hash de mot de passe ou de bonne réponse de `questions_bank` au navigateur.
  - Toute nouvelle clé `localStorage` synchronisable doit être déclarée dans `includes/state.php` **et** dans `js/server-sync.js`.
- **Front-end JS (`js/`) :**
  - Zéro dépendance externe intrusive ; tout doit fonctionner 100 % hors-ligne.
  - Tout nouveau module Core doit suivre le format UMD (`window.*` + `module.exports`) ; `tests/check-project.js` découvre automatiquement tous les fichiers JS/PHP du dépôt.
  - Tout texte dynamique inséré en HTML doit être échappé (`QuizEngine.esc`, `AdminStore.esc`, `EduAdminApi.esc`, `escapeHtml`).
  - Tout nouvel asset SVG (`Image/ile/*.svg`, `Image/personnages/*.svg`) est mis en cache à la volée (`MEDIA_CACHE_NAME`) par `service-worker.js` et doit être référencé dans le catalogue correspondant.
- **Standards de commentaires (PHPDoc / JSDoc) :**
  - Chaque fichier commence par un bandeau d'en-tête indiquant son rôle, ses dépendances et ses exports.
  - Toute fonction publique ou critique est documentée par un bloc `/** ... */` en français précisant `@param`, `@returns`/`@return` et les invariants métier ou de sécurité.
  - Avant chaque commit, exécuter `node tests/check-project.js` (avec `php` dans le `PATH`) et `npm test` (ou `npm run check:all`).

---

## 4. Numéro de version (une seule source de vérité)

Depuis la v3.2.0, toutes les mentions de version doivent être identiques. À chaque nouvelle version :

1. Modifier `EQ_VERSION` dans `includes/version.php` (utilisée par les pages, le cache-busting `eq_asset()`, l'export snapshot et le payload n8n).
2. Modifier `"version"` dans `package.json`.
3. Modifier `schemaVersion` dans `outils/migrate.php` (étape 8, marqueur `sql_seed_state`).
4. Renommer `CACHE_NAME` dans `service-worker.js` (`eduquest-cache-vX.Y.Z`) pour purger l'ancien précache PWA.
5. Mettre à jour la ligne « EDUQUEST vX.Y.Z » des bandeaux d'en-tête des fichiers et le titre des guides `docs/*.md`.
6. Ajouter une entrée datée en tête de `CHANGELOG.md`.

Commande utile pour repérer les oublis : `grep -rnE "EDUQUEST v[0-9]" --include=*.php --include=*.js --include=*.css --include=*.sql --include=*.md . | grep -v "vX.Y.Z"` (remplacer `X.Y.Z` par la nouvelle version).
