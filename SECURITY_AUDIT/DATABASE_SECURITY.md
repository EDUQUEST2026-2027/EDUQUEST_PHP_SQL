# Sécurité de la base de données

## Connexions SQL

- **Connexion unique, côté serveur :** une connexion PDO par requête HTTP, ouverte dans `includes/db.php` (`eq_pdo()`).
  - Le navigateur n'accède jamais directement à MySQL.
  - Aucun identifiant MySQL n'apparaît dans le HTML, le JavaScript ou les réponses JSON.
- **Ordre de lecture de la configuration :**
  1. variables d'environnement `EDUQUEST_DB_*` ;
  2. `includes/config.local.json`, écrit par la CI à partir des secrets GitHub ;
  3. `includes/config.local.php`.
  
  Les fichiers locaux sont ignorés par Git et bloqués en HTTP par `includes/.htaccess` et par la règle `RedirectMatch 404` de la racine.
- **Options PDO :**
  - `charset=utf8mb4` dans le DSN, ce qui évite toute confusion d'encodage ;
  - `ATTR_EMULATE_PREPARES=false` : requêtes préparées natives ;
  - `ERRMODE_EXCEPTION` ;
  - délai de connexion de 3 s ;
  - connexions non persistantes ;
  - **nouveau :** `MYSQL_ATTR_MULTI_STATEMENTS=false`, qui empêche d'enchaîner plusieurs requêtes avec `;`.
- **Nouveau :** le compte `root` est refusé si l'hôte n'est pas `127.0.0.1`, `localhost` ou `::1`.
- **Nouveau :** un gestionnaire d'exceptions global empêche toute fuite de SQLSTATE, de requête ou de DSN vers le client, et `zend.exception_ignore_args` est activé.
- **Nouveau :** le déploiement écrit `config.local.json` de façon atomique avec les droits `600`.

## Protection contre les injections

**Aucune injection SQL n'a été trouvée.** Plus de 150 appels ont été revus.

- **Valeurs :** toutes sont liées par `eq_query()` (préparée) ou `eq_upsert()`.
- **Identifiants dynamiques :** ils sont validés par `eq_sql_ident()` (`^[a-zA-Z_][a-zA-Z0-9_]{0,63}$` entouré de backticks) ou proviennent de listes codées en dur :
  - `state.php` : `niveau` / `filiere` ;
  - `members.php` : `xp` / `coins` ;
  - liste des tables de `catalog.php`.
- **ORDER BY :** toujours une chaîne fixe.
- **LIMIT / OFFSET :** convertis en entier et bornés.
- **Listes IN :** construites avec des marqueurs `?`.
- **Injection de second ordre :** les valeurs relues en base (configuration admin, questions générées par l'IA) sont toujours re-liées en paramètres, jamais concaténées.
- **Nouveau :** les jokers `LIKE` (`%`, `_`, `\`) saisis dans les recherches admin sont échappés et la longueur est bornée (`eq_like_pattern()`).
- **Panneau admin :** il n'existe aucune console SQL. L'import (`js/admin/js-sql-importer.js`) passe par des actions JSON structurées vers des upserts préparés.

## Contrôles d'accès aux données

- Les tables par joueur (`parametres`, `progression`, `quetes_journalieres`, `inventaire`, `donnees_joueur`) sont toujours filtrées par `joueur_id` = l'identifiant de session.
- La suppression d'un compte vide ces tables par `ON DELETE CASCADE`, ainsi que les tables n8n.
- **Nouveau :** la suppression d'un compte efface aussi ses lignes dans `logs_connexion` et anonymise l'acteur dans `logs_audit`.
- Les hashs de mots de passe ne sont jamais sélectionnés pour être renvoyés. `eq_current_user()` lit le hash uniquement pour calculer l'empreinte de révocation des sessions, puis le retire de la ligne.
- Les secrets IA stockés dans `configuration_globale.admin_data` sont :
  - masqués pour les admins (`__SERVER_SECRET__`) ;
  - vidés pour les autres ;
  - **nouveau :** remplacés par un objet vide si le JSON est illisible ;
  - **nouveau :** liés à leur endpoint.

## Privilèges nécessaires (moindre privilège)

Les privilèges réels du compte de production **n'ont pas pu être vérifiés** (aucun accès). Aucune permission de production n'a été modifiée.

**Compte web applicatif recommandé** (à créer dans AlwaysData, sous la forme d'un second utilisateur limité à la base) :

| Tables | Privilèges |
|---|---|
| `joueurs`, `parametres`, `progression`, `quetes_journalieres`, `inventaire`, `donnees_joueur`, `configuration_globale`, `configuration_site`, `configuration_ia`, `niveaux_config`, `filieres_config`, `matieres_config`, `succes_config`, `regles_jeu_config`, `questions_bank`, `kv_counters`, `profils`, `questions_historique` | SELECT, INSERT, UPDATE, DELETE |
| `logs_connexion` | SELECT, INSERT, DELETE (et UPDATE, désormais utilisé par l'anonymisation) |
| `logs_audit` | SELECT, INSERT, UPDATE (anonymisation), DELETE (purge) |
| `medias` | SELECT, INSERT |
| `lecons_manuelles` | SELECT |

**Ne jamais accorder** au compte web : FILE, PROCESS, SUPER, GRANT OPTION, CREATE USER, EVENT, TRIGGER, EXECUTE, et les droits globaux `*.*`.

**Compte de migration distinct**, utilisé par la CI / SSH uniquement : CREATE, ALTER, INDEX, DROP, CREATE VIEW, REFERENCES en plus.

⚠ **Contrainte actuelle :**
- le bouton « Lancer les migrations » du panneau admin (`api/catalog.php` `run_migrations`) ;
- la création automatique de la table `medias` (`api/upload.php`).

Ces deux fonctions exécutent du DDL avec le compte web. Tant qu'elles existent, le compte web a besoin des droits DDL (risque R-05 de `REMAINING_RISKS.md`).

## Risques restants

- Droits DDL à l'exécution (R-05).
- Ancienne base SQLite contenant des e-mails et des hashs dans l'historique Git (R-04).
- Repli `root` en local : acceptable pour XAMPP, refusé ailleurs.

## Recommandations de configuration

1. Créer le compte web limité ci-dessus, puis mettre à jour le secret `DB_USER` / `DB_PASSWORD`.
2. Retirer `run_migrations` du panneau et ne lancer `outils/migrate.php` qu'en CI, avec le compte de migration.
3. Activer les sauvegardes chiffrées d'AlwaysData et en limiter l'accès.
4. Vérifier qu'aucun mot de passe en clair ne subsiste dans la base :
   `SELECT id FROM joueurs WHERE password_hash NOT LIKE '$2y$%' AND password_hash NOT LIKE '$argon2%';`
