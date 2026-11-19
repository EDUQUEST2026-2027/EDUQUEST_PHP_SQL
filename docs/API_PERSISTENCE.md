# Guide de Persistance & Schéma des Données — EDUQUEST v1.26.0

EDUQUEST implémente une couche d'accès aux données unifiée ([js/db.js](file:///js/db.js)) capable de fonctionner dans deux modes transparents et commutables à chaud depuis le panneau d'administration (`admin.html` → Réglages) :
1. **Mode Local (par défaut) :** Persistance 100 % hors-ligne dans le `localStorage` du navigateur avec isolation complète par profil d'élève (`_userScope`) et hachage salé par e-mail (`sha256s:<hex>`).
2. **Mode API PHP 8 / SQL (`api/index.php`) :** Synchronisation bidirectionnelle vers le backend REST PHP 8 / PDO fourni dans `api/` (compatible MySQL 8 / MariaDB via [schema.sql](file:///schema.sql) avec repli automatique SQLite PDO zéro-configuration si le démon MySQL est arrêté).

---

## 1. Mode Local (LocalStorage)

Toutes les clés sont préfixées par `eduquest_` (et scopées par utilisateur `eduquest_u_<scope>_`) pour éviter tout conflit :

| Clé | Type | Description |
|---|---|---|
| `eduquest_options` | `Object` | Préférences du joueur (volume sonore, plein écran, défi chrono, XP, pièces) |
| `eduquest_niveau` | `String` | Niveau scolaire sélectionné par l'élève (`6eme`, `5eme`, `4eme`, `3eme`, `2nde`, `1ere`, `terminale`) |
| `eduquest_session` | `Object` | Session active (`{ token, username, email, role }`) |
| `eduquest_local_users` | `Array` | Comptes locaux enregistrés (`{ email, username, passHash, role, created }`) |
| `eduquest_daily_quests` | `Object` | État des quêtes du jour et coffre bonus quotidien |
| `eduquest_boosters` | `Object` | Inventaire des potions et consommables (Double XP, Bouclier, Indice) |
| `eduquest_grimoire` | `Array` | Cartes du Grimoire des Erreurs (répétition espacée Leitner Boîtes 1 → 3) |
| `eduquest_devoirs_local` | `Array` | Codes Devoirs créés par l'enseignant (`MATHS-6E`, `FR-5E`, `HIST-3E`…) |
| `eduquest_admin_data` | `Object` | Configuration globale, matières, leçons, IA et boutique (`AdminStore`) |
| `eduquest_cookie_consent` | `Object` | Choix de consentement RGPD (durée de validité 12 mois) |
| `eduquest_api_url` | `String` | URL dynamique du backend PHP/SQL (configurable depuis `admin.html`) |

---

## 2. Schéma Relationnel SQL ([schema.sql](file:///schema.sql))

Le schéma SQL comprend **15 tables relationnelles** et **4 vues analytiques** :
- **Tables** : `joueurs`, `parametres`, `configuration_site`, `configuration_ia`, `matieres_config` (13 matières canoniques : `maths`, `francais`, `histoire`, `geographie`, `svt`, `anglais`, `physique`, `chimie`, `technologie`, `philosophie`, `emc`, `nsi`, `ses`), `lecons_manuelles`, `progression`, `quetes_journalieres`, `inventaire`, `boutique_catalogue`, `badges_catalogue`, `joueurs_badges`, `grimoire_erreurs`, `devoirs`, `devoirs_resultats`.
- **Vues SQL** : `v_progression_joueur`, `v_resume_joueur`, `v_classement_general`, `v_statistiques_matieres`.

---

## 3. Routes REST du Backend PHP 8 / PDO (`api/index.php`)

### Authentification & Profil (`api/controllers/AuthController.php`) :
- `POST /auth/login` : `{ email, password }` → `{ token, username, email, role, niveau_scolaire }`
- `POST /auth/register` : `{ email, username, password }` → `{ token, username, email, role }`
- `POST /auth/logout` : invalide le jeton de session SQL
- `PUT /auth/profile` : mise à jour du pseudo ou du mot de passe (hachage `password_hash` bcrypt)

### Gameplay, Grimoire SRS & Devoirs (`api/controllers/GameController.php`) :
- `GET /options` & `POST /options` : lecture et écriture des options et statistiques du joueur
- `GET /progression/:matiere/:niveau` & `POST /progression` : sauvegarde atomique des niveaux et étoiles
- `GET /quests/daily` & `POST /quests/daily` : quêtes journalières et coffre bonus
- `GET /inventory` & `POST /inventory` : boutique, objets équipés et boosters
- `GET /badges` & `POST /badges` : succès débloqués par le joueur
- `GET /grimoire`, `POST /grimoire`, `PUT /grimoire/review` : système Leitner de répétition espacée
- `GET /devoirs/:code` & `POST /devoirs/:code/submit` : récupération et soumission d'un Code Devoir
- `POST /sync` : synchronisation complète `localStorage` → SQL en une transaction PDO

### Classement (`api/controllers/LeaderboardController.php`) :
- `GET /leaderboard?grade=all` : classement général ou filtré par niveau scolaire via `v_classement_general`

### Administration & Proxy IA (`api/controllers/AdminController.php` & `AiController.php`) :
- `GET /admin/bootstrap` & `POST /admin/sync` : chargement et sauvegarde globale du CMS Admin
- `GET /admin/members`, `POST /admin/members`, `PUT /admin/members`, `DELETE /admin/members` : gestion des comptes SQL
- `GET /admin/devoirs` & `POST /admin/devoirs` : création de Codes Devoirs enseignant
- `GET /admin/stats` : statistiques de cohorte (`v_statistiques_matieres`)
- `POST /ai/generate` : proxy serveur cURL sécurisé pour OpenAI, Gemini, Claude, Mistral et Make.com (aucune clé API exposée côté navigateur)
