# Guide de Reprise & Mise en Production Serveur — EDUQUEST v2.1.2

Ce guide est destiné à **toute personne externe** (développeur, enseignant, administrateur système ou repreneur) qui récupère le dépôt EDUQUEST pour l'installer, le déployer sur un serveur, le maintenir ou le faire évoluer en toute autonomie.

---

## 1. Vue rapide en 2 minutes

- **Stack technique :** PHP **8.0+** (testé en 8.2), MySQL **8** / MariaDB **10.4+**, HTML5 / CSS3 / Vanilla JS ES6+ (**0 framework, 0 build step, 0 dépendance npm/Composer**).
- **Mode de fonctionnement :**
  - **En ligne (serveur PHP + MySQL) :** authentification bcrypt, sessions sécurisées, synchronisation `localStorage ⇄ MySQL`, correction serveur des quiz `questions_bank` (`api/quiz.php`), proxy IA anti-SSRF (`api/ai.php`), upload d'images compressées en base (`api/upload.php` → `media.php`).
  - **Hors-ligne / Invité :** repli automatique transparent via PWA (`service-worker.js`) et `localStorage` cloisonné par compte.
- **Licence :** GNU GPL v3 ou ultérieure ([LICENSE](../LICENSE)).

---

## 2. Prérequis serveur

| Composant | Requis | Recommandé (Production) |
|---|---|---|
| **PHP** | ≥ 8.0 (`pdo_mysql`, `mbstring`) | 8.2+ avec `pdo_mysql`, `mbstring`, `fileinfo`, `gd`, `curl`, `zlib`, `intl` |
| **Base de données** | MySQL 8 / MariaDB 10.4+ (`utf8mb4`) | Sauvegarde quotidienne automatique (`mysqldump`) |
| **Serveur Web** | Apache 2.4 (`mod_rewrite`, `mod_headers`) | Apache 2.4 avec `mod_brotli` / `mod_deflate` + `mod_expires` + **HTTPS (TLS 1.2/1.3)** |
| **Node.js (dev/CI uniquement)** | ≥ 18 (tests unitaires uniquement) | Non nécessaire sur le serveur de production |

> 💡 Sur **Apache**, le fichier [`.htaccess`](../.htaccess) à la racine applique déjà : blocage des fichiers internes, en-têtes de sécurité, compression Brotli/GZIP (~80 % de réduction sur JS/CSS/SVG) et cache navigateur long pour les assets statiques.
> Sur **Nginx**, traduisez les règles de `.htaccess` (blocage de `includes/`, `outils/`, `tests/`, `docs/`, fichiers cachés `/.`, `creation_tables.txt`, `package.json`, `test.html`, compression `gzip on`, cache statique et passage des `.php` à PHP-FPM).

---

## 3. Déploiement serveur pas-à-pas

### Option A — Déploiement automatique GitHub Actions → AlwaysData (recommandé)
1. Sur AlwaysData, créer un site PHP 8.2 pointant vers le dossier du clone git (`DEPLOY_PATH`), activer **HTTPS forcé** et créer une base MySQL.
2. Dans GitHub → *Settings → Secrets and variables → Actions*, définir les 8 secrets :
   - SSH : `ALWAYSDATA_HOST`, `ALWAYSDATA_USER`, `ALWAYSDATA_SSH_KEY`, `DEPLOY_PATH`
   - MySQL : `DB_HOST`, `DB_NAME`, `DB_USER`, `DB_PASSWORD` (+ `DB_PORT` si ≠ 3306)
3. Pousser sur `main` (ou lancer le workflow manuellement) : [`.github/workflows/deploy.yml`](../.github/workflows/deploy.yml) synchronise le code, génère `includes/config.local.json` (`umask 077`) et exécute `php outils/diagnostic.php`.

### Option B — Déploiement manuel (FTP / SSH / Serveur dédié)
1. Copier les fichiers du projet sur le serveur **en excluant** les fichiers dev non nécessaires en prod : `.git/`, `.github/`, `.vscode/`, `tests/`, `docs/`, `test.html`, `package.json` *(note : même s'ils restent présents, `.htaccess` interdit tout accès HTTP)*.
2. Créer `includes/config.local.php` à partir de [`includes/config.local.example.php`](../includes/config.local.example.php) avec vos identifiants MySQL et `debug => false` (permissions `chmod 600` recommandées).
3. Importer [`creation_tables.txt`](../creation_tables.txt) dans phpMyAdmin (onglet **SQL**) — crée les **12 tables** et **3 vues** sans altérer les tables n8n existantes.
4. Créer le **premier compte administrateur** (une seule fois en SQL) :
   ```sql
   INSERT INTO joueurs (email, username, password_hash, role)
   VALUES ('admin@votre-domaine.fr', 'Admin', 'UnMotDePasseSolide123', 'admin');
   ```
5. Se connecter immédiatement sur `https://votre-domaine.fr/admin.php` (le mot de passe provisoire est instantanément remplacé par un hash **bcrypt**).
6. Exécuter en SSH :
   ```bash
   php outils/diagnostic.php
   ```
   Le script doit afficher `✔ Tout est en ordre : le site est relié à la base.`

---

## 4. Checklist obligatoire avant ouverture publique

- [ ] **HTTPS actif** : vérifie automatiquement `Secure` sur le cookie `EDUQUESTSID` et active `Strict-Transport-Security` (HSTS).
- [ ] **`debug => false`** dans `includes/config.local.php` / `config.local.json` (`display_errors` désactivé).
- [ ] **Premier admin connecté** (mot de passe migré en bcrypt) + **Code PIN administrateur activé** dans `admin.php` → onglet *Sécurité*.
- [ ] **Mentions légales complétées** : dans `admin.php` → onglet *Crédits*, renseigner éditeur, contact DPO et site ; compléter la ligne « Hébergement » dans `legal.php`.
- [ ] **Test d'accès bloqués** : vérifier que `https://votre-domaine.fr/includes/config.php`, `/outils/diagnostic.php`, `/creation_tables.txt` et `/.git/HEAD` retournent **HTTP 403**.
- [ ] **Test fonctionnel complet** : création d'un compte élève, connexion, un quiz sur `dashboard.php` et `map.php`, consultation de l'onglet *Bilan & Compétences*, upload d'une photo dans `admin.php` → *Crédits* puis vérification immédiate sur `credits.php`.

---

## 5. Espace disque & Optimisation de la bande passante

Le nettoyage de `v2.1.2` a supprimé **~902 Ko** d'archives, outils redondants, doublons de polices et commentaires SVG (`backup-avant-php.zip`, `.DS_Store`, `PressStart2P-*`, doublons `.ttf` de `Silkscreen`, ancien `test.html` remplacé par les 160 tests Node.js, et minification XML des 71 SVG).

### Répartition actuelle du poids du projet
- **`Musique/` (~33,8 Mo — 6 pistes MP3)** : représente > 90 % du volume disque. Sur mobile et en mode *Économie de données*, `AudioManager` utilise `preload="none"` pour ne rien télécharger avant lecture effective.
- **Reste de l'application entière (PHP + JS + CSS + 71 SVG minifiés + polices WOFF2 + docs + tests)** : **~3,0 Mo non compressés** (~600 Ko transférés avec Brotli/GZIP via `.htaccess`).

### Optionnel : compresser les musiques avant déploiement (~34 Mo → ~9 Mo)
Si votre hébergement impose un quota disque serré, ré-encodez les 6 pistes en 96 kbps (avec `ffmpeg`) sans changer leurs noms :
```bash
for f in Musique/music*.mp3; do
  ffmpeg -i "$f" -codec:a libmp3lame -b:a 96k -ac 2 "${f%.mp3}.tmp.mp3" && mv "${f%.mp3}.tmp.mp3" "$f"
done
```

---

## 6. Où modifier quoi ? (Carte de reprise rapide)

| Besoin | Fichiers à ouvrir |
|---|---|
| Ajouter / modifier une matière ou une filière | `js/admin-store.js` (`SUBJECT_DEFAULT_RULES`, `DEFAULT_FILIERES`), `creation_tables.txt`, `service-worker.js` (`MEDIA_PRECACHE_URLS`) |
| Ajouter des questions locales ou procédurales | `js/question-bank.js`, `js/app.js` (`RAW_DASH_SUBJECTS`), ou depuis `admin.php` / table SQL `questions_bank` |
| Modifier les règles d'XP, étoiles, boosters ou combos | `js/core/game-rules.js`, `js/core/quiz-session.js` |
| Ajuster le calcul du Bilan & Compétences / Radar | `js/core/skills-summary.js` (poids des 5 piliers, seuils des 6 rangs) |
| Modifier les crédits ou la gestion des photos d'équipe | `js/admin.js` (`compressTeamAvatar`, `handleTeamImageUpload`, `creditsSave`), `api/upload.php`, `media.php`, `credits.php` |
| Ajuster les bornes anti-triche ou la synchro SQL | `includes/state.php` (constantes `EQ_MAX_*`, `EQ_ALLOWED_OPTION_KEYS`), `js/server-sync.js` |
| Modifier la CSP, session ou en-têtes HTTP | `includes/bootstrap.php`, `.htaccess`, `outils/dev-router.php` |
| Configurer le proxy Multi-IA | `admin.php` → onglet *IA*, `api/ai.php` (anti-SSRF), `js/ai-provider.js` |
| Ajuster le thème visuel ou le responsive mobile | `css/global.css`, `css/style.css`, `css/quests.css`, `css/admin.css` |

---

## 7. Maintenance courante, sauvegardes & validation

### Sauvegarde recommandée (cron serveur)
```bash
mysqldump -h "$DB_HOST" -u "$DB_USER" -p"$DB_PASSWORD" --single-transaction --routines "$DB_NAME" | gzip > "backup_eduquest_$(date +%F).sql.gz"
```

### Commandes de contrôle avant chaque mise à jour
```bash
# 1. Contrôle syntaxique des 18 modules JS + Service Worker et exécution des tests
npm run check:all

# 2. Contrôle syntaxique de tous les fichiers PHP
find . -name "*.php" -exec php -l {} \;

# 3. Vérification de la connexion et des tables sur le serveur
php outils/diagnostic.php
```

> **Important lors d'une mise à jour en production :** incrémenter `CACHE_NAME` dans [`service-worker.js`](../service-worker.js) afin que les navigateurs ayant installé la PWA purgent automatiquement l'ancien cache statique.

---

## 8. Documentation de référence complète

- [README.md](../README.md) — Présentation générale et démarrage rapide
- [ARCHITECTURE.md](ARCHITECTURE.md) — Architecture globale, modules UMD et flux de quiz
- [BACKEND_PHP_MYSQL.md](BACKEND_PHP_MYSQL.md) — Schéma SQL, routes API, VS Code/XAMPP et AlwaysData
- [SECURITE.md](SECURITE.md) — Modèle de menace, anti-triche, anti-SSRF, CSP, upload GD & audit
- [API_PERSISTENCE.md](API_PERSISTENCE.md) — Clés `localStorage`, schéma `AdminStore` et synchro
- [ANALYSE_TECHNIQUE.md](ANALYSE_TECHNIQUE.md) — Analyse détaillée des algorithmes, métriques et pistes d'évolution
- [GUIDE_CONTRIBUTION.md](GUIDE_CONTRIBUTION.md) — Standards de code, 17 suites de tests et ajout de contenus
- [CHANGELOG.md](../CHANGELOG.md) — Historique complet des versions
