# Analyse Technique Complète du Dépôt — EDUQUEST v2.1.2

Ce rapport synthétise l'analyse structurelle, algorithmique, sécuritaire et ergonomique de l'ensemble du dépôt EDUQUEST après durcissement de sécurité, ajout de la synthèse de niveau & compétences et passe qualité multi-appareils.

---

## 1. Cartographie quantitative du dépôt

| Catégorie | Volume | Détail |
|---|---|---|
| **Pages PHP publiques & admin** | **6 fichiers** | `index.php`, `dashboard.php`, `map.php`, `admin.php`, `credits.php`, `legal.php` |
| **Backend PHP (`includes/`, `api/`, `media.php`, `outils/`)** | **16 fichiers** | 7 bibliothèques `includes/`, 6 routes `api/`, 1 routeur `media.php`, 2 utilitaires `outils/` (**22 fichiers PHP au total**) |
| **Modules JavaScript applicatifs** | **18 fichiers** | 7 modules `js/core/`, 1 module `js/features/`, 9 modules `js/`, 1 `service-worker.js` |
| **Feuilles de styles CSS** | **4 fichiers** | `global.css` (1 200 L), `style.css` (7 000+ L), `quests.css` (520 L), `admin.css` (830 L) |
| **Base de données MySQL** | **12 tables + 3 vues** | Schéma idempotent dans `creation_tables.txt` + compatibilité avec 6 tables n8n optionnelles |
| **Assets vectoriels & médias** | **77+ ressources** | `Image/logo.svg`, 43 îles SVG + 27 avatars SVG (minifiés XML : 249 Ko), polices WOFF2 (17 Ko), 6 pistes MP3 |
| **Tests automatisés** | **17 suites · 160 tests** | Exécution native `node:test` en ~2 s, 0 dépendance npm |
| **Documentation** | **10 documents** | `README.md`, `CHANGELOG.md`, `llms.txt` + 7 guides dans `docs/` (dont `REPRISE_ET_DEPLOIEMENT.md`) |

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

## 4. Analyse UI, Responsive & Accessibilité

- **Thème unifié *Astral & Or* :** 100 % icônes vectorielles SVG (`EduIcons`), 16 thèmes visuels CSS débloquables via la boutique (`data-theme` + variables CSS `--c-*`) et préservation de `--c-gold` lors du retour au preset UI par défaut.
- **Protection contre les titres longs :** `overflow-wrap: break-word` / `min-width: 0` / `flex-wrap: wrap` généralisés sur les cartes, onglets, boutons de menu, en-têtes admin/légaux et modales.
- **Matrice responsive vérifiée (`320px → 1440px+`) :**
  - Desktop (`≥ 1024px`) : grilles multi-colonnes, modales centrées, radar + synthèse côte à côte.
  - Tablette (`769px–900px`) : retour à la ligne sécurisé de `.dash-tabs`.
  - Mobile standard (`≤ 768px`) : barre de navigation inférieure repliable, tableaux défilants horizontalement, grille Vrai/Faux 2 colonnes (`.dash-vf-row`).
  - Très petits écrans (`≤ 420px`, testé jusqu'à `320px`) : en-tête `.map-header` compacté (`34px` + wrap), barre basse 7 onglets ajustée, radar pleine largeur et KPIs sans débordement.
- **Accessibilité :** `role="dialog"`, `aria-modal`, `aria-live`, navigation clavier (`Tab`/`Espace`/`Entrée`), respect de `prefers-reduced-motion`, option *Animations esthétiques* et *Mode Économie d'énergie*.

---

## 5. Synthèse de l'état de santé & axes d'évolution futurs

### Points forts actuels
- **Zéro dette de dépendance :** aucune vulnérabilité transitive npm/Composer, exécution instantanée sur PHP 8 + MySQL standard.
- **Sécurité cohérente de bout en bout :** correction serveur, proxy IA anti-SSRF, anti-triche SQL, CSP stricte, GD re-encoding, rate-limiting et tests dédiés.
- **Testabilité élevée :** 156 tests couvrant la logique métier, la sécurité, la cohérence pédagogique (43 matières × 18 filières × 9 classes) et les correctifs UI/CSS.

### Pistes d'évolution recommandées (futures versions)
1. **Découpage modulaire de `js/app.js` (~7 000 L) et `js/admin.js` (~4 200 L) :** extraire des sous-modules dédiés (`js/views/dashboard-view.js`, `js/views/map-view.js`, `js/views/options-modal.js`, `js/admin/tabs/*.js`) tout en conservant le chargement sans bundler.
2. **Migrations SQL versionnées :** ajouter une table `schema_migrations` si de futures évolutions nécessitent des `ALTER TABLE` incrémentaux.
3. **Tests E2E navigateur automatisés (Playwright / Chrome DevTools) :** compléter les 156 tests Node.js et les contrôles PHP CLI par une matrice de captures visuelles automatisées sur `360px`, `768px` et `1440px`.
4. **Suppression des scripts inline (`'unsafe-inline'`) dans la CSP :** déplacer les rares handlers `onclick` résiduels vers des `addEventListener` pour passer à une CSP `script-src 'self'` stricte sans `'unsafe-inline'`.
