# EDUQUEST — Révision gamifiée (Collège, Lycée & BTS · v2.1.2 — PHP 8 & MySQL)

Application web française open source d'apprentissage et de révision sous forme d'aventure spatiale et ludique : l'élève choisit sa **classe** (`6e → Terminale`, `BTS 1 & 2`) et, dès le lycée, sa **filière** parmi **18 voies officielles filtrées par niveau** (6 en 2nde, 15 en 1ère/Terminale, 4 en BTS 1 & 2), explore **43 îles du savoir** conformes aux programmes officiels (dont **Allemand** de la 6e au BTS 2), répond à **6 formats de quiz interactifs**, suit sa **synthèse de niveau & compétences (radar à 5 piliers)**, accomplit des missions quotidiennes, gagne de l'XP, des pièces et **79 succès**, et personnalise son avatar dans une boutique de **98 articles** (100 % icônes & illustrations **SVG** sur thème unifié *Astral & Or*).

**Version 2.1.2 : architecture hybride PHP 8 / MySQL + PWA hors-ligne sécurisée.** Les comptes, la progression, les options, les quêtes, l'inventaire, les médias et la configuration administrateur sont stockés dans **MySQL** (12 tables + 3 vues) avec correction côté serveur (`api/quiz.php`), proxy Multi-IA anti-SSRF (`api/ai.php`), garde-fous anti-triche (`includes/state.php`) et repli transparent hors-ligne (`service-worker.js` + `localStorage` cloisonné).

---

## 📚 Documentation du projet

| Document | Contenu |
|---|---|
| [docs/REPRISE_ET_DEPLOIEMENT.md](docs/REPRISE_ET_DEPLOIEMENT.md) | **Guide de reprise externe & mise en production** : prérequis serveur, déploiement AlwaysData/manuel, checklist pré-prod, optimisation disque/musiques et carte de maintenance |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | Architecture front-end & back-end, arborescence complète, modules UMD, flux de quiz et synthèse des compétences |
| [docs/BACKEND_PHP_MYSQL.md](docs/BACKEND_PHP_MYSQL.md) | Serveur PHP 8, schéma SQL (12 tables + 3 vues + 6 tables n8n), 6 routes API, AlwaysData, XAMPP & VS Code |
| [docs/SECURITE.md](docs/SECURITE.md) | Modèle de menace, correction serveur, anti-triche SQL, proxy IA anti-SSRF, CSP/HSTS, upload GD, PIN & audit |
| [docs/API_PERSISTENCE.md](docs/API_PERSISTENCE.md) | Clés `localStorage` / `sessionStorage`, schéma JSON `AdminStore`, file de synchronisation et isolation multi-élèves |
| [docs/ANALYSE_TECHNIQUE.md](docs/ANALYSE_TECHNIQUE.md) | Analyse technique complète du dépôt : métriques, algorithmes (SkillsSummary, AdaptiveEngine, QuestionBank), responsive & QA |
| [docs/GUIDE_CONTRIBUTION.md](docs/GUIDE_CONTRIBUTION.md) | Installation locale (VS Code + XAMPP), 17 suites de tests (160 tests), ajout de questions/matières, standards PHPDoc/JSDoc |
| [CHANGELOG.md](CHANGELOG.md) | Historique détaillé des versions jusqu'à `v2.1.2` |

---

## 🚀 Mise en ligne & Démarrage rapide

### A. En local (VS Code + XAMPP / WAMP / MAMP)
L'espace de travail est déjà préconfiguré dans `.vscode/` (`settings.json`, `tasks.json`, `launch.json`, `extensions.json`) :
1. Démarrer MySQL (tâche VS Code **`MySQL : Démarrer XAMPP MySQL`** ou panneau XAMPP), créer une base `eduquest` dans phpMyAdmin puis exécuter [`creation_tables.txt`](creation_tables.txt).
2. Copier `includes/config.local.example.php` en `includes/config.local.php` et renseigner vos identifiants MySQL (ou garder les valeurs par défaut XAMPP `127.0.0.1` / `root` / mot de passe vide).
3. Lancer le serveur PHP local sécurisé avec **`Ctrl+Shift+B`** (`PHP : Démarrer le serveur local` → `php -S 127.0.0.1:8000 outils/dev-router.php`) ou via **F5** (*EDUQUEST : Ouvrir le site PHP*).
4. Vérifier la liaison base de données en ligne de commande : `php outils/diagnostic.php`.

> Sans base de données active, le site reste 100 % jouable en mode hors-ligne local (`localStorage` + PWA).

### B. En production (GitHub → AlwaysData)
1. **Secrets GitHub** (*Settings → Secrets and variables → Actions*) : `ALWAYSDATA_HOST`, `ALWAYSDATA_USER`, `ALWAYSDATA_SSH_KEY`, `DEPLOY_PATH`, `DB_HOST`, `DB_NAME`, `DB_USER`, `DB_PASSWORD` (`DB_PORT` facultatif).
2. **Push sur `main`** : [`.github/workflows/deploy.yml`](.github/workflows/deploy.yml) met à jour le clone en SSH, écrit `includes/config.local.json` (`umask 077`, ignoré par git) et lance `php outils/diagnostic.php`.
3. **Créer les tables** : dans phpMyAdmin → onglet **SQL** → exécuter [`creation_tables.txt`](creation_tables.txt) (idempotent, n'altère pas les tables n8n).
4. **Créer le premier administrateur** (une seule fois dans phpMyAdmin — aucun écran public de création d'admin) :
   ```sql
   INSERT INTO joueurs (email, username, password_hash, role)
   VALUES ('vous@exemple.fr', 'Admin', 'MotDePasseProvisoire1', 'admin');
   ```
   Le mot de passe provisoire en clair n'est accepté qu'une seule fois : il est automatiquement haché en **bcrypt** dès la première connexion sur `admin.php`.

---

## ✨ Fonctionnalités clés (`v2.1.2`)

- **📊 Synthèse de niveau & Bilan des compétences (`js/core/skills-summary.js`) :**
  - Onglet dédié dans le tableau de bord calculant en temps réel le **rang global** (6 paliers d'*Apprenti Explorateur* à *Maître du Savoir*), la **maîtrise globale (`/100 %`)**, les **KPIs clés** et un **diagramme radar SVG à 5 piliers** (*Progression*, *Précision*, *Régularité*, *Polyvalence*, *Maîtrise*).
  - Identification automatique des **points forts** (Top 3), des **axes de progrès prioritaires** (Top 3), d'un **conseil personnalisé actionnable**, du statut de chaque matière (*À découvrir / À consolider / En progrès / Maîtrisé / Expert*) et d'un **rapport texte copiable**.
- **🧭 18 Filières officielles strictement filtrées par niveau & 9 Classes (`6e → BTS 2`) :**
  - **Collège (6e → 3e) :** tronc commun sans filière (Maths, Français, Histoire, Géographie, EMC, Anglais, **Allemand dès la 6e**, Espagnol dès la 5e, SVT, Physique, Chimie, Technologie, Arts & Musique).
  - **2nde (6 voies) :** Voie Générale, STHR, S2TMD, CIEL, Bac Pro MELEC, Bac Pro ASSP.
  - **1ère & Terminale (15 voies) :** Voie Générale, Spécialité NSI, HLP / LLCE, Maths & Sciences, STMG, STI2D, ST2S, STL, STD2A, STHR, STAV, S2TMD, CIEL, Bac Pro MELEC, Bac Pro ASSP.
  - **BTS 1 & BTS 2 (4 voies) :** CIEL, BTS SIO (SLAM / SISR), BTS MCO, BTS CG.
- **🏝️ 43 Îles illustrées 100 % SVG (100 niveaux chacune) :** banques socles + générateurs procéduraux déterministes jusqu'à 100 niveaux + lecture de la table SQL `questions_bank` (n8n).
- **📝 6 Types de questions & Indice pédagogique :** QCM (options mélangées), Vrai/Faux (grille 2 colonnes responsive), Réponse courte (tolérance Levenshtein UTF-8), Texte à trous (`___`/`[___]`), Texte à choix déroulant (`<select>`) et Association réversible.
- **🛍️ Boutique (98 articles), 27 Avatars SVG, 16 Thèmes débloqués dans Options & 5 Boosters actifs :**
  - 24 Auras, 27 Personnages SVG, 26 Titres, 16 Thèmes visuels CSS (`default` offert + 15 déblocables via Boutique) et 5 Potions (`boost-xp`, `boost-shield`, `boost-coins`, `boost-time` +15 s, `boost-combo`).
- **🏆 79 Succès filtrés par filière & Missions quotidiennes déterministes :** PRNG Mulberry32 + Fisher-Yates, renouvellement à minuit, séparation claire **Série de victoires** vs **Énergie Combo (`x1.0 → x2.5`)**.
- **🤖 Moteur adaptatif local & Proxy Multi-IA serveur :** mémoire anti-répétition de 240 signatures FIFO, paliers *Consolidation / Standard / Approfondissement*, proxy serveur anti-SSRF (`api/ai.php`) pour Make/n8n, API OpenAI-compatibles et Google Gemini avec repli 100 % hors-ligne.
- **🔒 Sécurité durcie & RGPD :**
  - Correction 100 % serveur des questions SQL (`api/quiz.php`) et IA (`api/ai.php`, coffre-fort en session).
  - Garde-fous anti-triche côté serveur sur XP, pièces, boutique, boosters, séries et progression (`includes/state.php`).
  - En-têtes HTTP stricts (CSP, HSTS, `X-Frame-Options: DENY`, `nosniff`, `COOP`), CSRF 256 bits, bcrypt + anti-énumération, rate-limiting, code PIN admin serveur, upload d'images vérifié + ré-encodé GD (`api/upload.php`, `media.php`), et cache PWA sans fuite de session (`service-worker.js`).
- **📱 Responsive intégral (`320px → 1440px+`) & Accessibilité :** modale Options sur place sur toutes les pages, protection anti-débordement des titres longs, grilles adaptatives jusqu'aux très petits smartphones (`≤ 420px`), audio global continu (`AudioManager`) et navigation clavier.

---

## 🗂️ Vue synthétique de l'arborescence

```text
├── index.php, dashboard.php, map.php, credits.php, admin.php, legal.php, media.php
├── service-worker.js, manifest.webmanifest, robots.txt, sitemap.xml, llms.txt, creation_tables.txt
├── .htaccess, package.json, README.md, CHANGELOG.md
├── .vscode/   → settings.json, tasks.json, launch.json, extensions.json
├── includes/  → config.php, db.php, accounts.php, bootstrap.php, state.php, questions.php
├── api/       → auth.php, members.php, sync.php, quiz.php, ai.php, upload.php
├── outils/    → dev-router.php, diagnostic.php
├── css/       → global.css, style.css, quests.css, admin.css
├── js/        → server-sync.js, app.js, db.js, quiz-engine.js, question-bank.js, admin.js, admin-store.js, ai-provider.js, cookies.js
│   ├── core/     → icons.js, audio-manager.js, quiz-timer.js, adaptive-engine.js, game-rules.js, quiz-session.js, skills-summary.js
│   └── features/ → daily-quests.js
├── Image/     → logo.svg, ile/ (43 SVG), personnages/ (27 SVG), team/ (photos créateurs)
├── fonts/     → Silkscreen (.woff2, 17 Ko — doublons .ttf et polices inutilisées supprimés)
├── Musique/   → music1.mp3 … music6.mp3
├── docs/      → REPRISE_ET_DEPLOIEMENT.md, ARCHITECTURE.md, BACKEND_PHP_MYSQL.md, SECURITE.md, API_PERSISTENCE.md, ANALYSE_TECHNIQUE.md, GUIDE_CONTRIBUTION.md
└── tests/     → 17 suites de tests unitaires et non-régression (160 tests) + test-helper.js
```

---

## 🧪 Validation & Tests Automatisés

```bash
# Exécuter les 17 suites de tests unitaires & non-régression (160 tests, 0 dépendance npm)
npm test

# Contrôle statique de syntaxe des 18 modules JS + Service Worker
npm run check

# Enchaîner syntaxe JS + suite complète de tests
npm run check:all

# Vérifier la syntaxe des 22 fichiers PHP (XAMPP / CLI)
php -l index.php   # ou tâche VS Code « PHP : Vérifier la syntaxe (php -l) »
```

---

## 📜 Licence

Code source : **https://github.com/EDUQUEST2026-2027/EDUQUEST_PHP_SQL**

EDUQUEST est un logiciel libre distribué sous licence **GNU GPL v3 ou ultérieure** (`GPL-3.0-or-later`) — texte complet dans [LICENSE](LICENSE).

Les ressources tierces conservent leur licence propre :
- polices **Silkscreen** et **Press Start 2P** : SIL Open Font License (`fonts/OFL-*.txt`) ;
- musiques (`Musique/`) et photos de l'équipe (`Image/team/`) : propriété de leurs auteurs respectifs.
