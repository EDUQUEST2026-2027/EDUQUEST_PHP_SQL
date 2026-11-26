# Guide de Contribution & Maintenance — EDUQUEST v2.1.2

Ce guide décrit la mise en place de l'environnement de développement local, les 17 suites de tests automatisés, les protocoles d'extension (questions, matières, API) et les standards de qualité et de documentation du projet.

---

## 0. Démarrer le projet en local (VS Code + XAMPP)

EDUQUEST est distribué sous licence **GNU GPL v3 ou ultérieure** ([LICENSE](../LICENSE)) ; toute contribution est publiée sous cette même licence.

### Prérequis
- **PHP ≥ 8.0** (testé sur PHP 8.2.12 XAMPP) avec les extensions `pdo_mysql`, `mbstring` (et optionnellement `fileinfo`, `gd`, `curl`, `intl`).
- **MySQL 8 / MariaDB 10.4+** (XAMPP, WAMP, MAMP ou Laragon).
- **Node.js ≥ 18** pour la suite de tests unitaires et les vérifications statiques (aucun `npm install` requis : 0 dépendance externe).

### Configuration VS Code incluse (`.vscode/`)
1. Ouvrir le dossier du projet dans VS Code et accepter les extensions recommandées (`.vscode/extensions.json`) : `Intelephense`, `PHP Server`, `PHP Debug (Xdebug)`, `MySQL Client`, `ESLint`.
2. Lancer MySQL (`Ctrl+Shift+P` → *Tasks: Run Task* → **`MySQL : Démarrer XAMPP MySQL`**), créer la base `eduquest` et exécuter [`creation_tables.txt`](../creation_tables.txt) dans phpMyAdmin.
3. Copier `includes/config.local.example.php` en `includes/config.local.php` (jamais commité — présent dans `.gitignore`) si vos identifiants diffèrent des valeurs par défaut XAMPP.
4. Appuyer sur **`Ctrl+Shift+B`** pour lancer **`PHP : Démarrer le serveur local (http://127.0.0.1:8000)`** (exécute `php -S 127.0.0.1:8000 outils/dev-router.php` qui reproduit les règles de `.htaccess`) ou sur **`F5`** pour ouvrir le site dans Chrome/Edge.
5. Vérifier la liaison base de données :
   ```bash
   php outils/diagnostic.php
   ```

> ⚠️ **Ne jamais commiter** `includes/config.local.php` ni `includes/config.local.json`.

---

## 1. Exécution des tests et contrôles automatisés

### A. Tests unitaires & non-régression Node.js (**17 suites · 160 tests**)

```bash
npm test          # équivaut à : node --test tests/*.test.js
npm run check     # contrôle syntaxique des 18 modules JS + service-worker.js
npm run check:all # enchaîne check + test
```

#### Inventaire des 17 suites de tests (`tests/`) :
1. `tests/adaptive-and-multi-ai.test.js` : anti-triche 3★ persisté, reset sur échec, mémoire FIFO 240 signatures et sélection Multi-IA.
2. `tests/admin-store.test.js` : validation des 6 types de questions, cycles, classes autorisées, avatars SVG, `siteConfig` et `aiConfig`.
3. `tests/audio-manager.test.js` : musique continue inter-pages, coupure manuelle persistée, synchronisation inter-onglets et extinction sur Quitter.
4. `tests/audit-fixes.test.js` : non-régression des 19 corrections d'audit (icônes Options, thème boutique vs preset UI, touche Entrée connexion, synchro progression dashboard↔map, `EQ_FREE_STARTER_ITEMS`, grille Vrai/Faux, `audio-toggle-fab`, CSP `worker-src`/`manifest-src`, `robots.txt`, radar `viewBox`).
5. `tests/cookies.test.js` : conformité RGPD/CNIL, durée 12 mois et granularité du consentement.
6. `tests/credits.test.js` : intégrité des 7 créateurs, photo `Image/team/clement-amisse.jpg`, persistance `AdminStore` et filtrage XSS.
7. `tests/daily-quests.test.js` : déterminisme Mulberry32, tirage Fisher-Yates et renouvellement minuit.
8. `tests/db.test.js` : isolation par portée `_userScope()`, boosters, combos, bouclier d'étoile et tentatives anti-triche.
9. `tests/filieres-and-improvements.test.js` : cohérence stricte niveau ↔ 18 filières, 43 matières (dont Allemand), intégrité SVG (logo + 43 îles + 27 avatars) et pré-cache PWA.
10. `tests/game-rules-and-session.test.js` : règles pures (étoiles, 5 boosters, multiplicateurs, pipeline `QuizSession.submit`).
11. `tests/question-bank.test.js` : déterminisme procédural, non-répétition et séparation stricte Collège / Lycée / BTS.
12. `tests/quiz-engine.test.js` : rendu et notation des 6 types de questions avec distance de Levenshtein.
13. `tests/quiz-timer.test.js` : chronomètre à horloge réelle (`Date.now`), réessais et expiration unique.
14. `tests/security-hardening-and-ui.test.js` : CSP, en-têtes HTTP, anti-triche serveur `state.php`, `api/quiz.php`, proxy anti-SSRF `api/ai.php`, `api/upload.php`, PWA sécurisé et anti-débordement des titres longs.
15. `tests/security-options-themes.test.js` : PBKDF2-SHA256 salé, politique mot de passe admin, `verifyAdminSession`, verrou `sessionStorage`, anti-force brute, PIN, audit, Options sur place et déblocage Boutique → Options.
16. `tests/skills-summary.test.js` : calcul des 5 piliers, 6 rangs, statuts de matières, points forts/axes prioritaires, radar SVG et export texte (`SkillsSummary`).
17. `tests/svg-and-audit.test.js` : bibliothèque `EduIcons`, parité procédurale `procIdx`, élisions françaises, purge RGPD, atomicité `importJson` et masquage des clés API.

### B. Syntaxe PHP & rendu des pages

```powershell
# Contrôle syntaxique de tous les fichiers PHP (tâche VS Code disponible)
Get-ChildItem -Recurse -Filter '*.php' | ForEach-Object { & 'C:\xampp\php\php.exe' -l $_.FullName }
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
  - Tout nouveau module Core doit suivre le format UMD (`window.*` + `module.exports`) et être ajouté à `npm run check` (`package.json`) et à `CORE_PRECACHE_URLS` (`service-worker.js`).
  - Tout texte dynamique inséré en HTML doit être échappé (`QuizEngine.esc`, `AdminStore.esc`, `escapeHtml`).
  - Tout nouvel asset SVG (`Image/ile/*.svg`, `Image/personnages/*.svg`) doit être référencé dans `service-worker.js` et dans le catalogue correspondant.
- **Standards de commentaires (PHPDoc / JSDoc) :**
  - Chaque fichier commence par un bandeau d'en-tête (`NOM — EDUQUEST v2.1.2`, rôle, dépendances/exports).
  - Toute fonction publique ou critique est documentée par un bloc `/** ... */` en français précisant `@param`, `@returns`/`@return` et les invariants métier ou de sécurité.
  - Avant chaque commit, exécuter `npm run check:all` et la vérification `php -l` sur tous les fichiers PHP modifiés.
