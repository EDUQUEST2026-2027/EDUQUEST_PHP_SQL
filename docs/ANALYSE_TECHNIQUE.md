# Analyse Technique Complète du Dépôt — EDUQUEST v3.4.0

Ce rapport synthétise l'analyse structurelle, algorithmique, sécuritaire et ergonomique de l'ensemble du dépôt EDUQUEST après durcissement de sécurité, passage SQL-First et audit PHP/SQL complet.

---

## 1. Cartographie quantitative du dépôt

| Catégorie | Volume | Détail |
|---|---|---|
| **Pages PHP & routeurs** | **11 fichiers** | `index.php`, `dashboard.php`, `map.php`, `admin.php`, `prof.php`, `credits.php`, `legal.php`, `media.php`, `questions-data.php`, `robots.php`, `sitemap.php` |
| **Backend PHP (`includes/`, `api/`, `outils/`)** | **42 fichiers** | 18 modules `includes/` + `config.local.example.php` (19), 18 routes `api/`, 5 scripts PHP `outils/` (**53 fichiers PHP au total**, PHP ≥ 8.1) |
| **Modules JavaScript applicatifs** | **50 fichiers** | 9 modules `js/`, 14 modules `js/admin/`, 11 modules `js/core/`, 3 modules `js/features/`, 3 modules `js/pages/`, 9 modules `js/prof/`, 1 `service-worker.js` |
| **Feuilles de styles CSS** | **6 fichiers** | `fonts.css`, `global.css`, `style.css`, `quests.css`, `admin.css`, `prof.css` |
| **Base de données MySQL/MariaDB** | **32 tables, 0 vue** | Schéma idempotent dans [`sql/schema.sql`](../sql/schema.sql) (compatible MariaDB 10.4+ / MySQL 8.0+ strict `ONLY_FULL_GROUP_BY`) |
| **Assets vectoriels & médias** | **80+ ressources** | `Image/logo.svg`, 47 îles SVG + 27 avatars SVG, polices WOFF2 hébergées localement (`Cinzel`, `Rajdhani`, `Silkscreen`), 6 pistes MP3 |
| **Tests automatisés** | **34 suites `*.test.js`** | Exécution native `node:test` (`npm test`) + `tests/check-project.js` + `tests/test-helper.js` + `tests/integration/`, 0 dépendance npm |
| **Documentation** | **11 documents** | `README.md`, `CHANGELOG.md`, `llms.txt` + 8 guides dans `docs/` |

---

## 2. Architecture & Choix de conception

### A. Patron hybride « Pont localStorage ⇄ MySQL »
Plutôt que de dupliquer toute la logique de jeu entre le navigateur et le serveur, EDUQUEST combine :
1. **Hydratation synchrone au chargement (`eq_head_bridge` → `js/server-sync.js`) :** les données SQL du joueur sont injectées dans `window.EDUQUEST_SERVER` puis recopiées dans un `localStorage` cloisonné par portée (`u_<email>`).
2. **File de synchronisation persistée (`eduquest_sync_pending`) :** les écritures sont regroupées (debounce 700 ms + flush `pagehide`/déconnexion) et validées transactionnellement clé par clé par `api/sync.php` → `includes/state.php`.
3. **Déport serveur des opérations sensibles :** l'authentification (`api/auth.php`), la modération (`api/members.php`), la correction de la banque SQL (`api/quiz.php`), les appels Multi-IA (`api/ai.php`) et les uploads d'images (`api/upload.php`) s'exécutent exclusivement en PHP.

**Avantages clés :** latence zéro dans l'interface, continuité 100 % hors-ligne via PWA, réconciliation sûre contre les onglets périmés (`generatedAt` / `eduquest_sync_stamp`) et 0 dépendance serveur lourde (hébergement mutualisé PHP 8 + MySQL).

### B. Modularité UMD testable hors navigateur
Tous les moteurs métier (`icons.js`, `game-rules.js`, `quiz-session.js`, `quiz-timer.js`, `adaptive-engine.js`, `skills-summary.js`, `daily-quests.js`, `quiz-engine.js`, `question-bank.js`, `db.js`, `admin-store.js`, `ai-provider.js`, `cookies.js`, `audio-manager.js`) suivent un enveloppement UMD (`module.exports` + `window.*`). Cela permet de tester la logique réelle, la sécurité et les non-régressions en CLI sans navigateur headless.

---

## 3. Analyse des moteurs algorithmiques clés

### A. Synthèse de niveau & Compétences (`js/core/skills-summary.js`)
- **Pureté & déterminisme :** `SkillsSummary.compute(input)` ne mute aucun état et ne dépend pas du DOM ; il agrège la progression détaillée par classe/matière, la qualité d'étoiles, l'historique adaptatif récent, l'XP, la série/combo, les quêtes et les badges de la filière.
- **Modèle de notation anti-biais :**
  - Jalon réaliste par matière plafonné à 20 niveaux pour l'indice de maîtrise (évite de pénaliser artificiellement sur 100 niveaux procéduraux).
  - Plafonnement progressif sur les matières tout juste démarrées (≤ 45 % après 1 niveau, ≤ 65 % après 2 niveaux) pour éviter les faux statuts « Expert ».
  - Pondération équilibrée des 5 piliers : Progression (25 %), Précision (25 %), Maîtrise (20 %), Polyvalence (15 %), Régularité (15 %).
- **Rendu SVG sans bibliothèque :** `renderRadarSvg()` trace le pentagone de compétences en trigonométrie polaire pure dans un `viewBox="0 0 360 286"` avec ancrage adaptatif des libellés (`start`/`middle`/`end`) afin d'éviter tout rognage sur petit écran.

### B. Moteur adaptatif & Banque procédurale (`js/core/adaptive-engine.js`, `js/question-bank.js`)
- **Non-répétition :** mémoire FIFO de 240 signatures par `(matière, classe)` ; lorsque le vivier est épuisé, les questions les plus anciennes sont recyclées en priorité.
- **Paliers dynamiques :** transition automatique entre `remediation` (Consolidation), `standard` et `approfondissement` selon les résultats récents.
- **Génération déterministe & paresseuse :** `QuestionBank.extend()` génère jusqu'à 100 niveaux reproductibles via PRNG interne et *lazy getters*, garantissant un démarrage rapide et une séparation stricte entre programmes Collège et Lycée/BTS.

### C. Correction multi-formats & Tolérance orthographique (`js/quiz-engine.js` & `includes/questions.php`)
- Algorithme harmonisé entre client JS et serveur PHP : normalisation Unicode NFD (suppression des diacritiques, minuscules, compaction des espaces) puis distance de Levenshtein UTF-8 avec seuil adaptatif (`0` pour mots ≤ 3 car., `1` pour 4–6 car., `2` pour ≥ 7 car.).

### D. Quêtes journalières (`js/features/daily-quests.js`)
- Génération déterministe par date (`YYYY-MM-DD`) via PRNG **Mulberry32** et mélange **Fisher-Yates**, garantissant un renouvellement cohérent à minuit sans requête serveur obligatoire.

---

### E. Espace Enseignant (`prof.php`, `api/teacher.php`, `api/assignments.php`, `api/teacher-messages.php`)
- **Alertes pédagogiques serveur :** `eq_teacher_evaluate_student_alert()` classe chaque élève en `struggling` (au moins un niveau validé et moyenne < 1,8 ★), `attention` (aucun niveau validé, jamais connecté ou inactif depuis plus de 7 jours) ou `ok`.
- **Progression des devoirs recalculée côté serveur :** quatre objectifs (`levels_count`, `reach_level`, `stars_count`, `quiz_perfect`) évalués sur la meilleure note de chaque niveau dans `progression` ; un devoir terminé ne régresse jamais et la récompense n'est créditée qu'une fois (transaction `FOR UPDATE`).
- **QR Code local (`js/prof/qr-svg.js`) :** encodeur ISO/IEC 18004 autonome (mode octet, ECC L, versions 1 à 6) qui produit un SVG sans aucun appel réseau.
- Documentation fonctionnelle et API complète : [ESPACE_ENSEIGNANT.md](ESPACE_ENSEIGNANT.md).

## 4. Analyse UI, Responsive & Accessibilité

- **Thème unifié *Astral & Or* :** 100 % icônes vectorielles SVG (`EduIcons`), 16 thèmes visuels CSS débloquables via la boutique (`data-theme` + variables CSS `--c-*`) et préservation de `--c-gold` lors du retour au preset UI par défaut.
- **Protection contre les titres longs :** `overflow-wrap: break-word` / `min-width: 0` / `flex-wrap: wrap` généralisés sur les cartes, onglets, boutons de menu, en-têtes admin/légaux et modales.
- **Matrice responsive vérifiée (`320px → 1440px+`) :**
  - Desktop (`≥ 1024px`) : grilles multi-colonnes, modales centrées, radar + synthèse côte à côte.
  - Tablette (`681px–1280px`) : mise en page tablette dédiée et retour à la ligne sécurisé de `.dash-tabs`.
  - Mobile standard (`≤ 768px`) : barre de navigation inférieure repliable, tableaux défilants horizontalement, grille Vrai/Faux 2 colonnes (`.dash-vf-row`).
  - Très petits écrans (`≤ 420px`, testé jusqu'à `320px`) : en-tête `.map-header` compacté (`34px` + wrap), barre basse 7 onglets ajustée, radar pleine largeur et KPIs sans débordement.
- **Accessibilité :** `role="dialog"`, `aria-modal`, `aria-live`, navigation clavier (`Tab`/`Espace`/`Entrée`), respect de `prefers-reduced-motion`, option *Animations esthétiques* et *Mode Économie d'énergie*.

---

## 5. Synthèse de l'état de santé & axes d'évolution futurs

### Points forts actuels
- **Zéro dette de dépendance :** aucune vulnérabilité transitive npm/Composer, exécution instantanée sur PHP ≥ 8.1 + MySQL/MariaDB standard.
- **Sécurité cohérente de bout en bout :** correction serveur, proxy IA anti-SSRF, anti-triche SQL, CSP stricte, double validation MIME + ré-encodage GD, rate-limiting, neutralisation CSV `eq_csv_cell()` et sessions persistantes HMAC sans table dédiée.
- **Testabilité élevée :** **28 suites** de tests couvrant la logique métier, la sécurité, l'audit PHP/SQL, la cohérence pédagogique (47 matières × 19 filières × 9 classes) et les correctifs UI/CSS.

### Pistes d'évolution recommandées (futures versions)
1. **Découpage modulaire de `js/app.js` et `js/admin.js` :** extraire des sous-modules dédiés (`js/views/*.js`) tout en conservant le chargement sans bundler.
2. **Migrations SQL versionnées :** ajouter une table `schema_migrations` si de futures évolutions nécessitent des `ALTER TABLE` incrémentaux au-delà de `outils/migrate.php`.
3. **Tests E2E navigateur automatisés (Playwright / Chrome DevTools) :** compléter les 28 suites Node.js et les contrôles PHP CLI par une matrice de captures visuelles automatisées sur `360px`, `768px` et `1440px`.
4. **Suppression des scripts inline (`'unsafe-inline'`) dans la CSP :** déplacer les handlers inline résiduels vers des `addEventListener` pour passer à une CSP `script-src 'self'` stricte sans `'unsafe-inline'`.
