# Guide de Reprise & Mise en Production Serveur — EDUQUEST v3.4.0

Ce guide est destiné à **toute personne externe** (développeur, enseignant, administrateur système ou repreneur) qui récupère le dépôt EDUQUEST pour l'installer, le déployer sur un serveur, le maintenir ou le faire évoluer en toute autonomie.

---

## 1. Vue rapide en 2 minutes

- **Stack technique :** PHP **≥ 8.1** (testé en 8.2.12), MySQL **8.0+** / MariaDB **10.4+** (mode strict `ONLY_FULL_GROUP_BY`), HTML5 / CSS3 / Vanilla JS ES6+ (**0 framework, 0 build step, 0 dépendance npm/Composer**).
- **Mode de fonctionnement (v3.2.0) :**
  - **SQL Prioritaire (`🟢 SQL Prioritaire`) :** toutes les données (comptes, catalogue scolaire, `questions_bank`, réglages site & n8n, logs `logs_connexion` / `logs_audit`, médias) vivent en MySQL et sont modifiables depuis `admin.php` sans toucher au code ; chaque modification admin est protégée (`modifie_par_admin = 1` / `supprime = 1`) contre les futurs `git push`.
  - **Mode Secours JS (`🟠 Mode Secours JS`) :** repli automatique transparent via PWA (`service-worker.js`) et fichiers JS statiques uniquement si MySQL est indisponible.
- **Licence :** GNU GPL v3 ou ultérieure ([LICENSE](../LICENSE)).

---

## 2. Prérequis serveur

| Composant | Requis | Recommandé (Production) |
|---|---|---|
| **PHP** | ≥ 8.1 (`pdo_mysql`, `mbstring`) | 8.2+ avec `pdo_mysql`, `mbstring`, `fileinfo`, `gd`, `curl`, `zlib`, `intl` |
| **Base de données** | MySQL 8.0+ / MariaDB 10.4+ (`utf8mb4`, mode strict) | Sauvegarde quotidienne automatique (`mysqldump`) |
| **Serveur Web** | Apache 2.4 (`mod_rewrite`, `mod_headers`) | Apache 2.4 avec `mod_brotli` / `mod_deflate` + `mod_expires` + **HTTPS (TLS 1.2/1.3)** |
| **Node.js (dev/CI uniquement)** | ≥ 18 (tests unitaires uniquement) | Non nécessaire sur le serveur de production |

> 💡 Sur **Apache**, le fichier [`.htaccess`](../.htaccess) à la racine applique déjà : blocage des fichiers internes, en-têtes de sécurité, compression Brotli/GZIP (~80 % de réduction sur JS/CSS/SVG) et cache navigateur long pour les assets statiques.
> Sur **Nginx**, traduisez les règles de `.htaccess` (blocage de `includes/`, `outils/`, `sql/`, `storage/`, `tests/`, `docs/`, `node_modules/`, fichiers cachés `/.`, `package.json`, compression `gzip on`, cache statique et passage des `.php` à PHP-FPM).

---

## 3. Déploiement serveur pas-à-pas

### Option A — Déploiement automatique GitHub Actions → AlwaysData (recommandé)
1. Sur AlwaysData, créer un site PHP 8.2 pointant vers le dossier du clone git (`DEPLOY_PATH`), activer **HTTPS forcé** et créer une base MySQL.
2. Dans GitHub → *Settings → Secrets and variables → Actions*, définir les 8 secrets :
   - SSH : `ALWAYSDATA_HOST`, `ALWAYSDATA_USER`, `ALWAYSDATA_SSH_KEY`, `DEPLOY_PATH`
   - MySQL : `DB_HOST`, `DB_NAME`, `DB_USER`, `DB_PASSWORD` (+ `DB_PORT` si ≠ 3306)
3. Pousser sur `main` (ou lancer le workflow manuellement) : [`.github/workflows/deploy.yml`](../.github/workflows/deploy.yml) synchronise le code, génère `includes/config.local.json` (`umask 077`), exécute la migration additive push-safe **`php outils/migrate.php`** puis **`php outils/diagnostic.php`**.

### Option B — Déploiement manuel (FTP / SSH / Serveur dédié)
1. Copier les fichiers du projet sur le serveur **en excluant** les fichiers dev non nécessaires en prod : `.git/`, `.github/`, `.vscode/`, `tests/`, `docs/`, `package.json` *(note : même s'ils restent présents, `.htaccess`, `sql/.htaccess` et `storage/.htaccess` interdisent tout accès HTTP)*.
2. Créer `includes/config.local.php` à partir de [`includes/config.local.example.php`](../includes/config.local.example.php) avec vos identifiants MySQL et `debug => false` (permissions `chmod 600` recommandées).
3. Importer [`sql/schema.sql`](../sql/schema.sql) dans phpMyAdmin, puis exécuter `php outils/migrate.php` (ou cliquer sur **« Migrer / réparer le schéma SQL »** dans `admin.php → Système & SQL`) — crée les **32 tables** (0 vue) sans écraser les données existantes.
4. Créer le **premier compte administrateur** en SSH, depuis la racine du site (audit V-22) :
   ```bash
   php outils/create-admin.php admin@votre-domaine.fr "Admin"
   ```
   Le script demande le mot de passe deux fois (saisie masquée via `stty`), le hache directement en **bcrypt** et crée le compte (ou promeut un compte existant, réactivé, appareils « rester connecté » révoqués). Politique : 8 caractères à 72 octets, une lettre et un chiffre, pas un mot de passe courant. Pour un script : `--password-stdin` (mot de passe lu sur l'entrée standard) ; `--password=...` fonctionne mais laisse le mot de passe dans l'historique du shell. Le script refuse toute exécution HTTP (et `outils/` est bloqué par `.htaccess`).
   *Sans accès SSH (repli)* : la requête `INSERT` commentée à la fin de [`sql/schema.sql`](../sql/schema.sql) avec un mot de passe en clair reste acceptée **uniquement tant qu'aucun administrateur ne possède de mot de passe haché** (amorçage) ; ensuite, toute valeur en clair dans `password_hash` est refusée et journalisée (`plaintext_password_refused`).
5. Se connecter immédiatement sur `https://votre-domaine.fr/admin.php`, puis activer le **code PIN administrateur** (onglet *Sécurité*).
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
- [ ] **Test d'accès bloqués** : vérifier que `https://votre-domaine.fr/includes/config.php`, `/sql/schema.sql`, `/storage/logs/auth-fallback.log`, `/outils/diagnostic.php`, `/package.json` et `/.git/HEAD` retournent **HTTP 403** (ou **404**).
- [ ] **Vérification SQL & n8n** : ouvrir `admin.php → Système & SQL` (vérifier `🟢 SQL Prioritaire` et 32/32 tables), configurer le webhook **n8n** dans *Réglages → Pool Multi-IA*, tester la génération vers SQL dans *Banque SQL & n8n*, et contrôler les journaux dans *Logs & Sécurité*.

---

## 5. Espace disque & Optimisation de la bande passante

Le nettoyage du dépôt a retiré les anciennes archives, doublons de polices et `creation_tables.txt`, et minifié les SVG (`Image/ile/`, `Image/personnages/`).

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
| Ajouter / modifier une matière, un niveau ou une filière | **Sans toucher au code :** `admin.php` (persisté en SQL avec `modifie_par_admin = 1`) ; mode secours JS : `js/core/curriculum.js`, `js/admin-store.js`, `sql/schema.sql` |
| Ajouter, corriger ou générer des questions via n8n | **Sans toucher au code :** `admin.php → Banque SQL & n8n` (`api/questions.php`, `questions_bank`) ; secours JS : `js/question-bank.js` |
| Créer un compte enseignant ou gérer ses classes | `admin.php → Membres` (rôle `enseignant`) puis `prof.php` ; supervision globale dans `admin.php → Classes & Profs` (voir [ESPACE_ENSEIGNANT.md](ESPACE_ENSEIGNANT.md)) |
| Modifier l'Espace Enseignant (classes, fiche élève, missions, messages) | `prof.php`, `js/prof/*.js`, `css/prof.css`, `api/teacher.php`, `api/assignments.php`, `api/teacher-messages.php`, `api/classes.php` |
| Surveiller les connexions / brute-force / débloquer une IP | `admin.php → Logs & Sécurité` (`api/logs.php`, `includes/security-log.php`) |
| Diagnostiquer la BDD ou lancer une migration SQL | `admin.php → Système & SQL` (`api/catalog.php`, `outils/migrate.php`, `outils/diagnostic.php`) |
| Configurer le connecteur IA / n8n | `admin.php → Réglages → Pool Multi-IA` (`includes/n8n-client.php`, `api/ai.php`, `js/ai-provider.js`) |
| Modifier les règles d'XP, étoiles, boosters ou combos | `js/core/game-rules.js`, `js/core/quiz-session.js` |
| Ajuster le calcul du Bilan & Compétences / Radar | `js/core/skills-summary.js` (poids des 5 piliers, seuils des 6 rangs) |
| Modifier les crédits ou la gestion des photos d'équipe | `js/admin.js` (`compressTeamAvatar`, `handleTeamImageUpload`, `creditsSave`), `api/upload.php`, `media.php`, `credits.php` |
| Ajuster les bornes anti-triche ou la synchro SQL | `includes/state.php` (constantes `EQ_MAX_*`, `EQ_ALLOWED_OPTION_KEYS`), `js/server-sync.js` |
| Modifier la CSP, session ou en-têtes HTTP | `includes/bootstrap.php`, `.htaccess`, `outils/dev-router.php` |
| Configurer le proxy Multi-IA (n8n / LLM) | `admin.php` → onglet *Réglages (Pool Multi-IA)*, `includes/n8n-client.php`, `api/ai.php` (anti-SSRF), `js/ai-provider.js` |
| Ajuster le thème visuel ou le responsive mobile | `css/global.css`, `css/style.css`, `css/quests.css`, `css/admin.css`, `css/prof.css` |

---

## 7. Maintenance courante, sauvegardes & validation

### Sauvegardes automatiques (depuis la v3.3.0)
Chaque déploiement lance `php outils/sauvegarde.php --keep=10` **avant** `outils/migrate.php` : la base complète est écrite dans `storage/backups/eduquest-AAAAMMJJ-HHMMSS.sql.gz` (droits 600, dossier interdit en HTTP, jamais versionné) et seules les 10 dernières sont gardées. Si la sauvegarde échoue, la migration n'est pas lancée et le code précédent est remis en place.

Restaurer une sauvegarde (manuellement, jamais automatique) :
```bash
gunzip -c storage/backups/eduquest-AAAAMMJJ-HHMMSS.sql.gz | mysql -h "$DB_HOST" -u "$DB_USER" -p "$DB_NAME"
```
ou décompresser le fichier puis l'importer dans phpMyAdmin (onglet Importer).

Les migrations de données ponctuelles gardent en plus leur propre copie dans `configuration_globale` (ex. `sauvegarde_matieres_20261217` : la table `matieres_config` telle qu'elle était avant l'alignement sur les programmes officiels).

### Sauvegarde quotidienne indépendante du déploiement (tâche planifiée AlwaysData)
Les sauvegardes d'avant migration ne tournent qu'au déploiement (10 gardées). Pour avoir aussi une copie chaque jour, même sans déploiement :

1. Administration AlwaysData > **Avancé > Tâches planifiées** > **Ajouter une tâche planifiée**.
2. Type **Exécuter la commande**, fréquence **quotidienne** (ex. 03:30).
3. Commande (remplacer `DOSSIER_DU_SITE` par la valeur du secret GitHub `DEPLOY_PATH`) :
   ```bash
   php DOSSIER_DU_SITE/outils/sauvegarde.php --dossier=quotidien --keep=14
   ```

Les fichiers vont dans `storage/backups/quotidien/` (14 derniers jours gardés, rotation séparée : ils n'effacent pas les sauvegardes d'avant migration). Restauration identique (`gunzip -c … | mysql …`). Les sauvegardes propres à AlwaysData (menu **Sauvegardes** de l'administration) restent une deuxième ligne de défense, hors du dossier du site.

### Commandes de contrôle avant chaque mise à jour
```bash
# 1. Contrôle syntaxique complet (JS + JSON + tous les 44 fichiers PHP si `php` est dans le PATH)
node tests/check-project.js

# 2. Exécution des 28 suites de tests Node.js (Windows PowerShell : npm.cmd test)
npm test

# 3. Contrôle syntaxique explicite des 44 fichiers PHP (Linux/macOS ; sous Windows PowerShell, boucle Get-ChildItem + php -l)
find . -name "*.php" -exec php -l {} \;

# 4. Migration push-safe + vérification de la connexion et des 32 tables sur AlwaysData
php outils/migrate.php
php outils/diagnostic.php
```

> **Important lors d'une mise à jour en production :** incrémenter `CACHE_NAME` dans [`service-worker.js`](../service-worker.js) afin que les navigateurs ayant installé la PWA purgent automatiquement l'ancien cache statique.

---

## 8. Documentation de référence complète

- [README.md](../README.md) — Présentation générale et démarrage rapide
- [ARCHITECTURE.md](ARCHITECTURE.md) — Architecture globale, modules UMD et flux de quiz
- [BACKEND_PHP_MYSQL.md](BACKEND_PHP_MYSQL.md) — Schéma SQL, routes API, VS Code/XAMPP et AlwaysData
- [SECURITE.md](SECURITE.md) — Modèle de menace, anti-triche, anti-SSRF, CSP, upload GD & audit
- [ESPACE_ENSEIGNANT.md](ESPACE_ENSEIGNANT.md) — Espace Enseignant `prof.php` : fonctionnalités, API, tables et cloisonnement
- [API_PERSISTENCE.md](API_PERSISTENCE.md) — Clés `localStorage`, schéma `AdminStore` et synchro
- [ANALYSE_TECHNIQUE.md](ANALYSE_TECHNIQUE.md) — Analyse détaillée des algorithmes, métriques et pistes d'évolution
- [GUIDE_CONTRIBUTION.md](GUIDE_CONTRIBUTION.md) — Standards de code, 28 suites de tests, numéro de version et ajout de contenus
- [CHANGELOG.md](../CHANGELOG.md) — Historique complet des versions
