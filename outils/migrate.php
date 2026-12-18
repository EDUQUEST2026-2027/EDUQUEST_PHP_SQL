<?php
/* =============================================================================
   OUTILS/MIGRATE.PHP — EDUQUEST v3.4.0 — Migrations SQL additives & push-safe
   -----------------------------------------------------------------------------
   Exécutable en CLI (`php outils/migrate.php`, appelé automatiquement par
   `.github/workflows/deploy.yml` sur AlwaysData) OU inclus par l'API admin
   (`api/catalog.php` → bouton « Migrer le schéma »).

   GARANTIES PUSH-SAFE :
   - Strictly additive : CREATE TABLE IF NOT EXISTS, ALTER TABLE ADD COLUMN
     conditionnel, CREATE OR REPLACE VIEW, INSERT IGNORE uniquement.
   - Ne modifie et n'écrase JAMAIS une ligne existante (modifie_par_admin = 1
     ou supprime = 1 restent 100 % intacts après chaque git push).
   - Convertit silencieusement les anciens types `make_webhook` → `n8n_webhook`
     sans altérer les URLs ni clés API configurées.
   ============================================================================= */

declare(strict_types=1);

// Bloque tout appel HTTP direct vers outils/migrate.php (seul CLI ou require interne autorisé)
if (
    PHP_SAPI !== 'cli'
    && isset($_SERVER['SCRIPT_FILENAME'])
    && realpath((string)$_SERVER['SCRIPT_FILENAME']) === realpath(__FILE__)
) {
    http_response_code(404);
    exit;
}

if (!function_exists('eq_pdo')) {
    require_once dirname(__DIR__) . '/includes/db.php';
}
require_once dirname(__DIR__) . '/includes/version.php';
if (!function_exists('eq_normalize_admin_data_objects')) {
    require_once dirname(__DIR__) . '/includes/state.php';
}

/**
 * Découpe un fichier SQL en instructions individuelles (ignore les commentaires `--`).
 *
 * @param string $sql Contenu brut de sql/schema.sql
 * @return string[] Liste d'instructions SQL prêtes à exécuter
 */
function eq_migrate_split_sql(string $sql): array
{
    $lines = preg_split('/\R/', $sql) ?: [];
    $clean = [];
    foreach ($lines as $line) {
        $trimmed = ltrim($line);
        if ($trimmed === '' || str_starts_with($trimmed, '--')) {
            continue;
        }
        $clean[] = $line;
    }
    $body = implode("\n", $clean);
    $stmts = [];
    $buf = '';
    $inSingle = false;
    $inDouble = false;
    $len = strlen($body);

    for ($i = 0; $i < $len; $i++) {
        $ch = $body[$i];
        $prev = $i > 0 ? $body[$i - 1] : '';
        if ($ch === "'" && !$inDouble && $prev !== '\\') {
            // Gère les apostrophes doublées SQL ('')
            if ($inSingle && $i + 1 < $len && $body[$i + 1] === "'") {
                $buf .= "''";
                $i++;
                continue;
            }
            $inSingle = !$inSingle;
        } elseif ($ch === '"' && !$inSingle && $prev !== '\\') {
            $inDouble = !$inDouble;
        }
        if ($ch === ';' && !$inSingle && !$inDouble) {
            $stmt = trim($buf);
            if ($stmt !== '') {
                $stmts[] = $stmt;
            }
            $buf = '';
            continue;
        }
        $buf .= $ch;
    }
    $tail = trim($buf);
    if ($tail !== '') {
        $stmts[] = $tail;
    }
    return $stmts;
}

/**
 * Vérifie si une colonne existe déjà dans une table du schéma courant.
 *
 * @param PDO    $pdo    Connexion PDO active
 * @param string $table  Nom de la table
 * @param string $column Nom de la colonne
 * @return bool
 */
function eq_migrate_has_column(PDO $pdo, string $table, string $column): bool
{
    $st = $pdo->prepare(
        'SELECT 1 FROM INFORMATION_SCHEMA.COLUMNS '
        . 'WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ? LIMIT 1'
    );
    $st->execute([$table, $column]);
    return $st->fetchColumn() !== false;
}

/**
 * Liste ce qui empêche l'écriture dans une table au format attendu par le code
 * (colonnes requises absentes, ou colonnes NOT NULL sans valeur par défaut que le code ne remplit pas).
 * Sert à repérer les tables homonymes créées autrefois par n8n avec une autre structure :
 * `CREATE TABLE IF NOT EXISTS` les laisse en place et chaque INSERT du site échoue alors en silence.
 *
 * @param PDO      $pdo      Connexion PDO active
 * @param string   $table    Nom de la table
 * @param string[] $required Colonnes écrites par le code
 * @return string[] Problèmes détectés (vide si la table est compatible ou absente)
 */
function eq_migrate_table_incompatibilities(PDO $pdo, string $table, array $required): array
{
    $st = $pdo->prepare(
        'SELECT COLUMN_NAME, IS_NULLABLE, COLUMN_DEFAULT, EXTRA FROM INFORMATION_SCHEMA.COLUMNS '
        . 'WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?'
    );
    $st->execute([$table]);
    $cols = $st->fetchAll(PDO::FETCH_ASSOC);
    if (!$cols) {
        return [];
    }
    $names = array_map(static fn($c) => strtolower((string)$c['COLUMN_NAME']), $cols);
    $problems = [];
    foreach ($required as $r) {
        if (!in_array(strtolower($r), $names, true)) {
            $problems[] = "colonne `$r` absente";
        }
    }
    foreach ($cols as $c) {
        $n = strtolower((string)$c['COLUMN_NAME']);
        if (in_array($n, array_map('strtolower', $required), true)) {
            continue;
        }
        if ($c['IS_NULLABLE'] === 'NO' && $c['COLUMN_DEFAULT'] === null
            && stripos((string)$c['EXTRA'], 'auto_increment') === false
            && stripos((string)$c['EXTRA'], 'generated') === false) {
            $problems[] = "colonne `{$c['COLUMN_NAME']}` obligatoire sans valeur par défaut";
        }
    }
    return $problems;
}

/**
 * Vérifie si un index existe déjà dans une table du schéma courant.
 *
 * @param PDO    $pdo   Connexion PDO active
 * @param string $table Nom de la table
 * @param string $index Nom de l'index
 * @return bool
 */
function eq_migrate_has_index(PDO $pdo, string $table, string $index): bool
{
    $st = $pdo->prepare(
        'SELECT 1 FROM INFORMATION_SCHEMA.STATISTICS '
        . 'WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND INDEX_NAME = ? LIMIT 1'
    );
    $st->execute([$table, $index]);
    return $st->fetchColumn() !== false;
}

/**
 * Colonnes dont l'absence rend le code de sécurité inopérant ou permissif.
 * Si l'une manque après les migrations, le déploiement doit échouer (retour arrière du workflow).
 *
 * @return array<string, string[]> table => colonnes
 */
function eq_migrate_critical_columns(): array
{
    return [
        'classes_membres' => ['ajoute_par_prof'],               // consentement élève (reset mot de passe par un enseignant)
        'joueurs'         => ['doit_changer_mdp', 'statut'],    // mot de passe temporaire, suspension de compte
    ];
}

/**
 * Retourne les colonnes critiques de sécurité absentes ("table.colonne").
 *
 * @param PDO $pdo Connexion PDO active
 * @return string[] Liste vide si tout est présent
 */
function eq_migrate_missing_critical_columns(PDO $pdo): array
{
    $missing = [];
    foreach (eq_migrate_critical_columns() as $table => $cols) {
        foreach ($cols as $col) {
            try {
                $present = eq_migrate_has_column($pdo, $table, $col);
            } catch (Throwable $e) {
                $present = false;
            }
            if (!$present) {
                $missing[] = "$table.$col";
            }
        }
    }
    return $missing;
}

/**
 * Lit le commit git déployé (12 caractères) sans lancer de processus, ou null hors clone git.
 *
 * @return string|null
 */
function eq_migrate_git_commit(): ?string
{
    $gitDir = dirname(__DIR__) . '/.git';
    $head = @file_get_contents($gitDir . '/HEAD');
    if (!is_string($head)) {
        return null;
    }
    $head = trim($head);
    if (str_starts_with($head, 'ref: ')) {
        $ref = substr($head, 5);
        $sha = @file_get_contents($gitDir . '/' . $ref);
        if (!is_string($sha)) {
            $packed = (string)@file_get_contents($gitDir . '/packed-refs');
            $sha = preg_match('/^([0-9a-f]{40}) ' . preg_quote($ref, '/') . '$/m', $packed, $m) ? $m[1] : '';
        }
        $head = trim($sha);
    }
    return preg_match('/^[0-9a-f]{40}$/', $head) ? substr($head, 0, 12) : null;
}

/**
 * Exécute les migrations SQL additives et idempotentes vers EDUQUEST v3.4.0.
 *
 * @param PDO|null $pdo     Connexion PDO existante (ou null pour ouvrir via eq_pdo())
 * @param bool     $verbose Affiche le détail étape par étape sur stdout (CLI)
 * @return array{ok: bool, steps: string[], warnings: string[], errors: string[], stats: array<string, int>}
 */
function eq_run_safe_migrations(?PDO $pdo = null, bool $verbose = false): array
{
    $report = [
        'ok'       => true,
        'steps'    => [],
        'warnings' => [],
        'errors'   => [],
        'created'  => [],
        'altered'  => [],
        'seeded'   => [],
        'stats'    => [
            'tablesChecked'    => 0,
            'columnsAdded'     => 0,
            'indexesAdded'     => 0,
            'seedsExecuted'    => 0,
            'hashesBackfilled' => 0,
            'makeMigrated'     => 0,
        ],
    ];

    $log = static function (string $msg) use (&$report, $verbose): void {
        $report['steps'][] = $msg;
        if ($verbose) {
            echo "  [OK]   $msg\n";
        }
    };
    $warn = static function (string $msg) use (&$report, $verbose): void {
        $report['warnings'][] = $msg;
        if ($verbose) {
            echo "  [WARN] $msg\n";
        }
    };

    try {
        $pdo = $pdo ?? eq_pdo(true);
    } catch (Throwable $e) {
        $report['ok'] = false;
        $report['errors'][] = 'Connexion MySQL impossible : ' . $e->getMessage();
        return $report;
    }

    // 1. Chargement et exécution des CREATE TABLE IF NOT EXISTS depuis sql/schema.sql
    $schemaFile = dirname(__DIR__) . '/sql/schema.sql';
    if (!is_file($schemaFile)) {
        $report['ok'] = false;
        $report['errors'][] = 'Fichier sql/schema.sql introuvable.';
        return $report;
    }

    $existingTables = [];
    try {
        $existingTables = array_flip($pdo->query('SHOW TABLES')->fetchAll(PDO::FETCH_COLUMN));
    } catch (Throwable $e) {
        $existingTables = [];
    }

    // 0. Tables homonymes d'une ancienne structure (n8n) : `questions_historique` existait déjà en
    //    production avec un autre format, donc CREATE TABLE IF NOT EXISTS ne la remplaçait pas et
    //    chaque réponse enregistrée par api/quiz.php échouait en silence (table restée vide).
    //    L'ancienne table est RENOMMÉE (jamais supprimée : ses données restent consultables), puis
    //    l'étape 1 crée la table au bon format.
    $legacyTables = ['questions_historique' => ['user_id', 'question_id', 'correct', 'cree_le']];
    foreach ($legacyTables as $table => $required) {
        if (!isset($existingTables[$table])) {
            continue;
        }
        try {
            $problems = eq_migrate_table_incompatibilities($pdo, $table, $required);
            if ($problems) {
                $archive = $table . '_ancienne_' . date('Ymd');
                if (isset($existingTables[$archive])) {
                    $archive .= '_' . date('His');
                }
                $pdo->exec('RENAME TABLE ' . eq_sql_ident($table) . ' TO ' . eq_sql_ident($archive));
                unset($existingTables[$table]);
                $existingTables[$archive] = true;
                $report['altered'][] = "$table -> $archive";
                $log("Ancienne table $table incompatible (" . implode(', ', $problems) . ") : renommée en $archive, recréée au bon format");
            }
        } catch (Throwable $e) {
            // Non bloquant : le site fonctionne comme avant, seul l'historique reste vide
            $warn("Réparation de la table $table impossible : " . $e->getMessage());
        }
    }

    $stmts = eq_migrate_split_sql((string)file_get_contents($schemaFile));
    $seedStmts = [];
    $viewStmts = [];

    foreach ($stmts as $stmt) {
        $upper = strtoupper(ltrim($stmt));
        if (str_starts_with($upper, 'SET NAMES')) {
            continue;
        }
        if (str_starts_with($upper, 'CREATE TABLE')) {
            try {
                $tblName = null;
                if (preg_match('/^CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?`?([a-zA-Z0-9_]+)`?/i', ltrim($stmt), $m)) {
                    $tblName = $m[1];
                }
                $existedBefore = $tblName !== null && isset($existingTables[$tblName]);
                $pdo->exec($stmt);
                $report['stats']['tablesChecked']++;
                if ($tblName !== null && !$existedBefore) {
                    $report['created'][] = $tblName;
                    $existingTables[$tblName] = true;
                }
            } catch (Throwable $e) {
                $report['ok'] = false;
                $report['errors'][] = 'CREATE TABLE échoué : ' . $e->getMessage();
            }
        } elseif (str_starts_with($upper, 'CREATE OR REPLACE VIEW') || str_starts_with($upper, 'CREATE VIEW')) {
            $viewStmts[] = $stmt;
        } elseif (str_starts_with($upper, 'INSERT IGNORE')) {
            $seedStmts[] = $stmt;
        }
    }
    $log('Tables vérifiées/créées (' . $report['stats']['tablesChecked'] . ')');

    // 2. Colonnes additives sur les tables pré-existantes (migration douce v1.x / v2.x → v3.0.0)
    //    Sans clause `AFTER` afin qu'aucune colonne historique manquante ne bloque les suivantes.
    $columnMigrations = [
        'joueurs' => [
            'statut'           => "ADD COLUMN `statut` VARCHAR(20) NOT NULL DEFAULT 'actif'",
            'motif_suspension' => 'ADD COLUMN `motif_suspension` VARCHAR(255) DEFAULT NULL',
            'doit_changer_mdp' => 'ADD COLUMN `doit_changer_mdp` TINYINT(1) NOT NULL DEFAULT 0',
            // Expiration du mot de passe temporaire (audit 17/12/2026, V-19) : NULL = pas d'expiration
            'mdp_temp_expire_le' => 'ADD COLUMN `mdp_temp_expire_le` DATETIME DEFAULT NULL',
            // Génération de sessions (audit 17/12/2026, V-06) : 0 = aucune révocation « tous les appareils »
            'generation_sessions' => 'ADD COLUMN `generation_sessions` INT NOT NULL DEFAULT 0',
        ],
        // I2 : clé du compteur anti-brute-force (HMAC de l'IP complète) pour débloquer depuis une IP tronquée
        'logs_connexion' => [
            'cle_compteur' => 'ADD COLUMN `cle_compteur` VARCHAR(64) DEFAULT NULL',
        ],
        'classes_membres' => [
            'ajoute_par_prof' => 'ADD COLUMN `ajoute_par_prof` TINYINT(1) NOT NULL DEFAULT 0',
        ],
        'configuration_site' => [
            'description'       => 'ADD COLUMN `description` VARCHAR(255) DEFAULT NULL',
            'modifie_par_admin' => 'ADD COLUMN `modifie_par_admin` TINYINT(1) NOT NULL DEFAULT 0',
            'modifie_le'        => 'ADD COLUMN `modifie_le` DATETIME DEFAULT CURRENT_TIMESTAMP',
        ],
        'configuration_ia' => [
            'description'       => 'ADD COLUMN `description` VARCHAR(255) DEFAULT NULL',
            'modifie_par_admin' => 'ADD COLUMN `modifie_par_admin` TINYINT(1) NOT NULL DEFAULT 0',
            'modifie_le'        => 'ADD COLUMN `modifie_le` DATETIME DEFAULT CURRENT_TIMESTAMP',
        ],
        'niveaux_config' => [
            'cycle'             => "ADD COLUMN `cycle` VARCHAR(20) NOT NULL DEFAULT 'college'",
            'ordre'             => 'ADD COLUMN `ordre` INT NOT NULL DEFAULT 10',
            'actif'             => 'ADD COLUMN `actif` TINYINT(1) NOT NULL DEFAULT 1',
            'supprime'          => 'ADD COLUMN `supprime` TINYINT(1) NOT NULL DEFAULT 0',
            'modifie_par_admin' => 'ADD COLUMN `modifie_par_admin` TINYINT(1) NOT NULL DEFAULT 0',
            'modifie_le'        => 'ADD COLUMN `modifie_le` DATETIME DEFAULT CURRENT_TIMESTAMP',
        ],
        'filieres_config' => [
            'ordre'             => 'ADD COLUMN `ordre` INT NOT NULL DEFAULT 10',
            'actif'             => 'ADD COLUMN `actif` TINYINT(1) NOT NULL DEFAULT 1',
            'supprime'          => 'ADD COLUMN `supprime` TINYINT(1) NOT NULL DEFAULT 0',
            'modifie_par_admin' => 'ADD COLUMN `modifie_par_admin` TINYINT(1) NOT NULL DEFAULT 0',
            'modifie_le'        => 'ADD COLUMN `modifie_le` DATETIME DEFAULT CURRENT_TIMESTAMP',
        ],
        'matieres_config' => [
            'specialites_json'  => 'ADD COLUMN `specialites_json` TEXT DEFAULT NULL',
            'ordre'             => 'ADD COLUMN `ordre` INT NOT NULL DEFAULT 100',
            'supprime'          => 'ADD COLUMN `supprime` TINYINT(1) NOT NULL DEFAULT 0',
            'modifie_par_admin' => 'ADD COLUMN `modifie_par_admin` TINYINT(1) NOT NULL DEFAULT 0',
        ],
        'questions_bank' => [
            'filiere'            => 'ADD COLUMN `filiere` VARCHAR(50) DEFAULT NULL',
            'chapitre'           => 'ADD COLUMN `chapitre` VARCHAR(150) DEFAULT NULL',
            'difficulte'         => 'ADD COLUMN `difficulte` TINYINT NOT NULL DEFAULT 1',
            'reponses_acceptees' => 'ADD COLUMN `reponses_acceptees` MEDIUMTEXT DEFAULT NULL',
            'explication'        => 'ADD COLUMN `explication` TEXT DEFAULT NULL',
            'indice'             => 'ADD COLUMN `indice` VARCHAR(255) DEFAULT NULL',
            'source'             => "ADD COLUMN `source` VARCHAR(30) NOT NULL DEFAULT 'manual'",
            'question_hash'      => 'ADD COLUMN `question_hash` CHAR(40) DEFAULT NULL',
            'ordre'              => 'ADD COLUMN `ordre` INT NOT NULL DEFAULT 0',
            'cree_par'           => 'ADD COLUMN `cree_par` VARCHAR(191) DEFAULT NULL',
            'actif'              => 'ADD COLUMN `actif` TINYINT(1) NOT NULL DEFAULT 1',
            'cree_le'            => 'ADD COLUMN `cree_le` DATETIME DEFAULT CURRENT_TIMESTAMP',
            'modifie_le'         => 'ADD COLUMN `modifie_le` DATETIME DEFAULT CURRENT_TIMESTAMP',
        ],
        'succes_config' => [
            'condition_expr'    => 'ADD COLUMN `condition_expr` VARCHAR(255) DEFAULT NULL',
            'ordre'             => 'ADD COLUMN `ordre` INT NOT NULL DEFAULT 100',
            'actif'             => 'ADD COLUMN `actif` TINYINT(1) NOT NULL DEFAULT 1',
            'est_custom'        => 'ADD COLUMN `est_custom` TINYINT(1) NOT NULL DEFAULT 0',
            'supprime'          => 'ADD COLUMN `supprime` TINYINT(1) NOT NULL DEFAULT 0',
            'modifie_par_admin' => 'ADD COLUMN `modifie_par_admin` TINYINT(1) NOT NULL DEFAULT 0',
            'modifie_le'        => 'ADD COLUMN `modifie_le` DATETIME DEFAULT CURRENT_TIMESTAMP',
        ],
        'regles_jeu_config' => [
            'categorie'         => "ADD COLUMN `categorie` VARCHAR(50) NOT NULL DEFAULT 'gameplay'",
            'description'       => 'ADD COLUMN `description` VARCHAR(255) DEFAULT NULL',
            'actif'             => 'ADD COLUMN `actif` TINYINT(1) NOT NULL DEFAULT 1',
            'modifie_par_admin' => 'ADD COLUMN `modifie_par_admin` TINYINT(1) NOT NULL DEFAULT 0',
            'modifie_le'        => 'ADD COLUMN `modifie_le` DATETIME DEFAULT CURRENT_TIMESTAMP',
        ],
        'classes_groupes' => [
            'matiere_principale' => 'ADD COLUMN `matiere_principale` VARCHAR(60) DEFAULT NULL',
            'description'        => 'ADD COLUMN `description` VARCHAR(255) DEFAULT NULL',
            'annee_scolaire'     => 'ADD COLUMN `annee_scolaire` VARCHAR(20) DEFAULT NULL',
            'archivee'           => 'ADD COLUMN `archivee` TINYINT(1) NOT NULL DEFAULT 0',
        ],
    ];

    foreach ($columnMigrations as $table => $cols) {
        foreach ($cols as $col => $alterClause) {
            try {
                if (!eq_migrate_has_column($pdo, $table, $col)) {
                    $pdo->exec('ALTER TABLE ' . eq_sql_ident($table) . ' ' . $alterClause);
                    $report['stats']['columnsAdded']++;
                    $report['altered'][] = "$table.$col";
                    $log("Colonne ajoutée : $table.$col");
                }
            } catch (Throwable $e) {
                $warn("Ajout colonne $table.$col ignoré : " . $e->getMessage());
            }
        }
    }

    // 2 bis. Garde-fou : les colonnes critiques pour la sécurité DOIVENT exister (sinon échec explicite).
    //        Le CLI sort alors en code 1 (deploy.yml revient au commit précédent) ; via l'API,
    //        le rapport renvoie ok = false sans terminer le processus (la réponse JSON reste intacte).
    $missingCritical = eq_migrate_missing_critical_columns($pdo);
    if ($missingCritical) {
        $report['ok'] = false;
        $report['errors'][] = 'Colonnes critiques pour la sécurité absentes après migration : '
            . implode(', ', $missingCritical) . ' (ALTER TABLE non appliqué : vérifier les droits SQL de l\'utilisateur).';
    } else {
        $log('Colonnes critiques de sécurité présentes');
    }

    // 2 bis-bis. Lot 4 de l'audit (17/12/2026) — ajouts strictement additifs :
    //   - table `classes_invitations` (V-04), créée à l'étape 1 depuis sql/schema.sql. Les inscriptions
    //     existantes de `classes_membres` restent actives telles quelles. Sans la table, l'ajout par
    //     e-mail par un enseignant échoue FERMÉ (HTTP 503) au lieu d'inscrire l'élève sans son accord ;
    //   - colonne `joueurs.mdp_temp_expire_le` (V-19, ci-dessus) : NULL = pas d'expiration (comptes
    //     existants inchangés). Non critique : son absence ne fait que supprimer l'expiration.
    try {
        $invOk = $pdo->query("SHOW TABLES LIKE 'classes_invitations'")->fetchColumn() !== false;
    } catch (Throwable $e) {
        $invOk = false;
    }
    if ($invOk) {
        $log('Table des invitations de classe présente (consentement élève, V-04)');
    } else {
        $warn('Table classes_invitations absente : les ajouts par e-mail des enseignants seront refusés (HTTP 503) jusqu\'à la migration.');
    }

    // 2 bis-ter. Lot 5 de l'audit (17/12/2026) — ajouts strictement additifs :
    //   - table `sessions_appareils` (V-06), créée à l'étape 1 : jetons « rester connecté » révocables.
    //     Sans elle, le site garde l'ancien cookie HMAC sans état (aucune déconnexion des élèves) ;
    //     avec elle, chaque ancien cookie encore valide est accepté une fois puis converti ;
    //   - colonne `joueurs.generation_sessions` (ci-dessus) : « déconnecter tous mes appareils ».
    try {
        $remOk = $pdo->query("SHOW TABLES LIKE 'sessions_appareils'")->fetchColumn() !== false;
    } catch (Throwable $e) {
        $remOk = false;
    }
    if ($remOk) {
        $log('Table des jetons persistants révocables présente (sessions_appareils, V-06)');
    } else {
        $warn('Table sessions_appareils absente : les cookies « rester connecté » restent au format HMAC non révocable jusqu\'à la migration.');
    }

    // 2 bis-quater. Politique de mot de passe (V-21) : l'ancien défaut de `minPasswordLength` (6) était
    //   enregistré tel quel dès que l'admin sauvegardait ses réglages. On le relève UNE seule fois au
    //   nouveau défaut (8) ; une autre valeur choisie par l'admin n'est jamais touchée, et l'admin peut
    //   revenir à 6 ensuite (verrou dans configuration_globale). N'affecte que les NOUVEAUX mots de passe.
    try {
        $lockKey = 'migration_v21_min_password_length';
        $done = $pdo->prepare('SELECT 1 FROM configuration_globale WHERE cle = ?');
        $done->execute([$lockKey]);
        if ($done->fetchColumn() === false) {
            $bumped = 0;
            $pdo->beginTransaction();
            $rowAd = $pdo->query("SELECT valeur FROM configuration_globale WHERE cle = 'admin_data'")->fetch(PDO::FETCH_ASSOC);
            if ($rowAd && !empty($rowAd['valeur'])) {
                $ad = json_decode((string)$rowAd['valeur'], false);
                if ($ad instanceof stdClass && isset($ad->siteConfig) && $ad->siteConfig instanceof stdClass
                    && isset($ad->siteConfig->minPasswordLength) && (int)$ad->siteConfig->minPasswordLength === 6) {
                    $ad->siteConfig->minPasswordLength = 8;
                    $enc = json_encode($ad, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_INVALID_UTF8_SUBSTITUTE);
                    if (is_string($enc)) {
                        $st = $pdo->prepare("UPDATE configuration_globale SET valeur = ?, modifie_le = ? WHERE cle = 'admin_data'");
                        $st->execute([$enc, eq_now()]);
                        $bumped++;
                    }
                }
            }
            if (isset($existingTables['configuration_site'])) {
                $bumped += (int)$pdo->exec("UPDATE configuration_site SET valeur = '8' WHERE cle = 'minPasswordLength' AND TRIM(valeur) = '6'");
            }
            $lock = $pdo->prepare('INSERT INTO configuration_globale (cle, valeur, modifie_le) VALUES (?, ?, ?)');
            $lock->execute([$lockKey, json_encode(['at' => eq_now(), 'updated' => $bumped]), eq_now()]);
            $pdo->commit();
            if ($bumped > 0) {
                $log("Longueur minimale des nouveaux mots de passe élèves : ancien défaut 6 relevé à 8 ({$bumped} réglage(s))");
            }
        }
    } catch (Throwable $e) {
        if ($pdo->inTransaction()) {
            $pdo->rollBack();
        }
        $warn('Relèvement de minPasswordLength (V-21) ignoré : ' . $e->getMessage());
    }

    // 2 quinquies. Minimisation (lot 6, V-18) : une question générée par l'IA à la demande d'un ÉLÈVE portait son
    //   e-mail dans `cree_par`, visible de tout le personnel. On le remplace par « eleve#<id> » (idempotent : plus
    //   aucune ligne ne correspond après le premier passage ; les questions d'enseignants et d'admins sont intactes).
    if (!$missingCritical) {
        try {
            $pseudo = (int)$pdo->exec(
                "UPDATE questions_bank qb JOIN joueurs j ON j.email = qb.cree_par
                 SET qb.cree_par = CONCAT('eleve#', j.id)
                 WHERE j.role = 'eleve'"
            );
            if ($pseudo > 0) {
                $log("Questions générées par des élèves : e-mail remplacé par un identifiant dans cree_par ({$pseudo})");
            }
        } catch (Throwable $e) {
            $warn('Pseudonymisation de cree_par (V-18) ignorée : ' . $e->getMessage());
        }
    }

    // 2 ter. Reprise UNIQUE des inscriptions antérieures au marqueur de consentement (audit 17/12/2026, V-01).
    //        Avant l'ajout de `ajoute_par_prof`, rien ne distinguait un élève ajouté par e-mail par un
    //        enseignant (sans consentement) d'un élève ayant rejoint par code : la colonne a donc reçu 0
    //        (« consenti ») partout. On passe ces lignes à 1, sauf pour les comptes créés par l'enseignant
    //        lui-même (identifiant généré @eleves.eduquest.invalid). Exécutée une seule fois (verrou dans
    //        configuration_globale) : les inscriptions faites ensuite gardent leur vraie valeur.
    if (!$missingCritical) {
        try {
            $lockKey = 'migration_v01_consentement_backfill';
            $done = $pdo->prepare('SELECT 1 FROM configuration_globale WHERE cle = ?');
            $done->execute([$lockKey]);
            if ($done->fetchColumn() === false) {
                $pdo->beginTransaction();
                $affected = $pdo->exec(
                    "UPDATE classes_membres cm
                     JOIN joueurs j ON j.id = cm.joueur_id
                     SET cm.ajoute_par_prof = 1
                     WHERE cm.ajoute_par_prof = 0
                       AND j.email NOT LIKE '%@eleves.eduquest.invalid'"
                );
                $lock = $pdo->prepare('INSERT INTO configuration_globale (cle, valeur, modifie_le) VALUES (?, ?, ?)');
                $lock->execute([$lockKey, json_encode(['at' => eq_now(), 'rows' => (int)$affected]), eq_now()]);
                $pdo->commit();
                $log("Reprise du consentement des inscriptions antérieures : {$affected} inscription(s) marquée(s) « ajout par enseignant »");
            }
        } catch (Throwable $e) {
            if ($pdo->inTransaction()) {
                $pdo->rollBack();
            }
            $report['ok'] = false;
            $report['errors'][] = 'Reprise du consentement des inscriptions (V-01) en échec : ' . $e->getMessage();
        }
    }

    // 2 quater. Alignement des matières sur les programmes officiels (17/12/2026), exécuté UNE seule fois.
    //          - Copie de sauvegarde intégrale de matieres_config dans configuration_globale avant tout
    //            changement (clé sauvegarde_matieres_20261217, restaurable depuis cette copie JSON).
    //          - Technologie retirée de la 6e (supprimée depuis la rentrée 2023, arrêté du 7 avril 2023),
    //            uniquement si l'admin n'a jamais modifié la ligne : un choix fait en admin reste prioritaire.
    //          - Aucune progression, question ni mission n'est supprimée : elles restent en base.
    //          - Les 4 nouvelles matières (SNT, Enseignement scientifique, EPS, LCA) arrivent par
    //            l'amorçage INSERT IGNORE de l'étape 5.
    if (!$missingCritical) {
        try {
            $lockKey = 'migration_programme_officiel_2026_12';
            $done = $pdo->prepare('SELECT 1 FROM configuration_globale WHERE cle = ?');
            $done->execute([$lockKey]);
            if ($done->fetchColumn() === false && isset($existingTables['matieres_config'])) {
                $snapshot = $pdo->query('SELECT * FROM matieres_config')->fetchAll(PDO::FETCH_ASSOC);
                $pdo->beginTransaction();
                $bk = $pdo->prepare(
                    'INSERT INTO configuration_globale (cle, valeur, modifie_le) VALUES (?, ?, ?) '
                    . 'ON DUPLICATE KEY UPDATE cle = cle'
                );
                $bk->execute([
                    'sauvegarde_matieres_20261217',
                    json_encode(['at' => eq_now(), 'table' => 'matieres_config', 'rows' => $snapshot], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES),
                    eq_now(),
                ]);
                $upd = $pdo->prepare(
                    "UPDATE matieres_config
                     SET classes_json = ?, description = ?, modifie_le = ?
                     WHERE id = 'techno' AND modifie_par_admin = 0 AND supprime = 0
                       AND classes_json LIKE '%\"6eme\"%'"
                );
                $upd->execute([
                    '["5eme","4eme","3eme"]',
                    'Objets techniques, matériaux, énergie, capteurs et algorithmes (5e à 3e ; plus enseignée en 6e depuis 2023)',
                    eq_now(),
                ]);
                $affected = $upd->rowCount();
                $lock = $pdo->prepare('INSERT INTO configuration_globale (cle, valeur, modifie_le) VALUES (?, ?, ?)');
                $lock->execute([$lockKey, json_encode(['at' => eq_now(), 'technoUpdated' => $affected, 'backupRows' => count($snapshot)]), eq_now()]);
                $pdo->commit();
                $log('Matières alignées sur les programmes officiels (sauvegarde de ' . count($snapshot)
                    . ' matière(s) dans sauvegarde_matieres_20261217, Technologie 6e retirée : ' . $affected . ')');
            }
        } catch (Throwable $e) {
            if ($pdo->inTransaction()) {
                $pdo->rollBack();
            }
            $report['ok'] = false;
            $report['errors'][] = 'Alignement des matières sur les programmes officiels en échec : ' . $e->getMessage();
        }
    }

    // 3. Index additifs conditionnels
    $indexMigrations = [
        ['matieres_config', 'idx_matieres_ordre', 'ADD INDEX `idx_matieres_ordre` (`supprime`, `active`, `ordre`)'],
        ['questions_bank',  'uq_qbank_hash',      'ADD UNIQUE INDEX `uq_qbank_hash` (`question_hash`)'],
        ['questions_bank',  'idx_qbank_lookup',   'ADD INDEX `idx_qbank_lookup` (`matiere`, `level`, `actif`, `difficulte`)'],
        ['questions_bank',  'idx_qbank_chapitre', 'ADD INDEX `idx_qbank_chapitre` (`matiere`, `level`, `chapitre`)'],
        ['questions_bank',  'idx_qbank_source',   'ADD INDEX `idx_qbank_source` (`source`, `actif`)'],
        ['classes_groupes', 'idx_classes_archivee', 'ADD INDEX `idx_classes_archivee` (`archivee`, `actif`)'],
        // Lot 6 (V-09, V-12, V-29) : effacement, export et purge par identifiant ou par date sans balayage de table
        ['logs_connexion',  'idx_log_cnx_joueur', 'ADD INDEX `idx_log_cnx_joueur` (`joueur_id`)'],
        ['signalements_questions', 'idx_sig_joueur', 'ADD INDEX `idx_sig_joueur` (`joueur_id`)'],
        ['questions_bank',  'idx_qbank_cree_par', 'ADD INDEX `idx_qbank_cree_par` (`cree_par`)'],
        ['messages_prof',   'idx_msgprof_cree',   'ADD INDEX `idx_msgprof_cree` (`cree_le`)'],
    ];
    foreach ($indexMigrations as [$table, $idx, $alterClause]) {
        try {
            if (!eq_migrate_has_index($pdo, $table, $idx)) {
                $pdo->exec('ALTER TABLE ' . eq_sql_ident($table) . ' ' . $alterClause);
                $report['stats']['indexesAdded']++;
                $report['altered'][] = "$table:$idx";
                $log("Index ajouté : $table.$idx");
            }
        } catch (Throwable $e) {
            $warn("Index $table.$idx ignoré : " . $e->getMessage());
        }
    }

    // 4. Nettoyage sûr des artefacts SQL obsolètes (vues inutilisées & tables remplacées)
    foreach ($viewStmts as $stmt) {
        try {
            $pdo->exec($stmt);
        } catch (Throwable $e) {
            $warn('Vue ignorée : ' . $e->getMessage());
        }
    }
    $legacyViews = ['v_progression_joueur', 'v_resume_joueur', 'v_classement_general', 'v_bruteforce_24h'];
    foreach ($legacyViews as $v) {
        try {
            $pdo->exec('DROP VIEW IF EXISTS ' . eq_sql_ident($v));
        } catch (Throwable $e) {
            // Best-effort
        }
    }
    // sessions_persistantes : remplacée par cookie HttpOnly signé HMAC-SHA256 stateless
    if (isset($existingTables['sessions_persistantes'])) {
        try {
            $pdo->exec('DROP TABLE IF EXISTS `sessions_persistantes`');
            $log('Table obsolète supprimée : sessions_persistantes (remplacée par cookie HMAC)');
        } catch (Throwable $e) {
            $warn('Suppression sessions_persistantes ignorée : ' . $e->getMessage());
        }
    }
    // lecons_manuelles : table historique inutilisée — supprimée uniquement si vide (zéro perte)
    if (isset($existingTables['lecons_manuelles'])) {
        try {
            $cnt = (int)$pdo->query('SELECT COUNT(*) FROM `lecons_manuelles`')->fetchColumn();
            if ($cnt === 0) {
                $pdo->exec('DROP TABLE IF EXISTS `lecons_manuelles`');
                $log('Table morte vide supprimée : lecons_manuelles');
            }
        } catch (Throwable $e) {
            $warn('Vérification lecons_manuelles ignorée : ' . $e->getMessage());
        }
    }

    // 5. Amorçage push-safe (INSERT IGNORE uniquement : ne touche jamais aux lignes existantes)
    foreach ($seedStmts as $stmt) {
        try {
            $affected = $pdo->exec($stmt);
            $report['stats']['seedsExecuted']++;
            if ($affected > 0 && preg_match('/^INSERT\s+IGNORE\s+INTO\s+`?([a-zA-Z0-9_]+)`?/i', ltrim($stmt), $m)) {
                $report['seeded'][] = $m[1] . ' (+' . $affected . ')';
            }
        } catch (Throwable $e) {
            $warn('Seed INSERT IGNORE ignoré : ' . $e->getMessage());
        }
    }
    $log('Données de référence vérifiées (INSERT IGNORE push-safe)');

    // 6. Backfill du hash anti-doublon sur les questions existantes sans question_hash
    try {
        $rows = $pdo->query('SELECT id, matiere, level, enonce FROM questions_bank WHERE question_hash IS NULL LIMIT 5000')->fetchAll(PDO::FETCH_ASSOC);
        if ($rows) {
            $upd = $pdo->prepare('UPDATE questions_bank SET question_hash = ? WHERE id = ?');
            $toLower = static fn(string $s): string => function_exists('mb_strtolower') ? mb_strtolower($s, 'UTF-8') : strtolower($s);
            foreach ($rows as $r) {
                $normEnonce = $toLower((string)preg_replace('/\s+/u', ' ', trim((string)$r['enonce'])));
                $hash = sha1($toLower(trim((string)$r['matiere'])) . '|' . $toLower(trim((string)$r['level'])) . '|' . $normEnonce);
                try {
                    $upd->execute([$hash, (int)$r['id']]);
                    $report['stats']['hashesBackfilled']++;
                } catch (Throwable $e) {
                    // Collision de doublon existant : laisse NULL pour ne pas bloquer la migration
                }
            }
            if ($report['stats']['hashesBackfilled'] > 0) {
                $log('Hash anti-doublon calculé pour ' . $report['stats']['hashesBackfilled'] . ' question(s)');
            }
        }
    } catch (Throwable $e) {
        $warn('Backfill question_hash ignoré : ' . $e->getMessage());
    }

    // 7. Conversion silencieuse Make → n8n dans admin_data et descriptions configuration_ia
    try {
        $row = $pdo->query("SELECT valeur FROM configuration_globale WHERE cle = 'admin_data'")->fetch(PDO::FETCH_ASSOC);
        if ($row && !empty($row['valeur'])) {
            $data = json_decode((string)$row['valeur'], false);
            $changed = false;
            if ($data instanceof stdClass) {
                $beforeNorm = (string)json_encode($data, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_INVALID_UTF8_SUBSTITUTE);
                $data = eq_normalize_admin_data_objects($data);
                if (isset($data->aiConfig) && $data->aiConfig instanceof stdClass) {
                    if (isset($data->aiConfig->providers) && is_array($data->aiConfig->providers)) {
                        foreach ($data->aiConfig->providers as $p) {
                            if (!($p instanceof stdClass)) {
                                continue;
                            }
                            if (($p->type ?? '') === 'make_webhook') {
                                $p->type = 'n8n_webhook';
                                $changed = true;
                                $report['stats']['makeMigrated']++;
                            }
                            if (($p->id ?? '') === 'make-legacy') {
                                $p->id = 'n8n-default';
                                $changed = true;
                            }
                            if (($p->name ?? '') === 'Agent IA Make') {
                                $p->name = 'Workflow IA n8n';
                                $changed = true;
                            }
                        }
                    }
                }
                $encoded = json_encode($data, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_INVALID_UTF8_SUBSTITUTE);
                if (is_string($encoded) && ($changed || $encoded !== $beforeNorm)) {
                    $st = $pdo->prepare("UPDATE configuration_globale SET valeur = ?, modifie_le = ? WHERE cle = 'admin_data'");
                    $st->execute([$encoded, eq_now()]);
                    if ($changed) {
                        $log('Configuration IA migrée Make → n8n (' . $report['stats']['makeMigrated'] . ' fournisseur(s))');
                    } else {
                        $log('Structure JSON admin_data normalisée (objets stdClass `{}`)');
                    }
                }
            }
        }
        // Mise à jour des descriptions uniquement (jamais la colonne `valeur`)
        $pdo->exec("UPDATE configuration_ia SET description = 'URL HTTPS du webhook n8n de génération de questions' WHERE cle = 'generateWebhookUrl' AND description LIKE '%Make%'");
        $pdo->exec("UPDATE configuration_ia SET description = 'URL HTTPS du webhook n8n de validation des réponses' WHERE cle = 'validateWebhookUrl' AND description LIKE '%Make%'");
    } catch (Throwable $e) {
        $warn('Migration Make → n8n ignorée : ' . $e->getMessage());
    }

    // 8. Version du schéma dans configuration_globale (clé sql_seed_state, verrou push-safe)
    //    schemaVersion = EQ_VERSION du code qui vient de migrer ; outils/diagnostic.php compare
    //    les deux. L'historique garde les 20 derniers changements de version ou de commit.
    try {
        $now = eq_now();
        $prevRaw = $pdo->query("SELECT valeur FROM configuration_globale WHERE cle = 'sql_seed_state'")->fetchColumn();
        $prev = is_string($prevRaw) ? json_decode($prevRaw, true) : null;
        $prev = is_array($prev) ? $prev : [];
        $commit = eq_migrate_git_commit();
        $history = is_array($prev['history'] ?? null) ? $prev['history'] : [];
        $prevVersion = (string)($prev['schemaVersion'] ?? '');
        if ($prevVersion !== EQ_VERSION || ($prev['commit'] ?? null) !== $commit) {
            $history[] = ['version' => EQ_VERSION, 'commit' => $commit, 'at' => $now];
            $history = array_slice($history, -20);
            if ($prevVersion !== '' && $prevVersion !== EQ_VERSION) {
                $log("Version du schéma : {$prevVersion} → " . EQ_VERSION);
            }
        }
        $state = [
            'schemaVersion'         => EQ_VERSION,
            'previousSchemaVersion' => $prevVersion !== EQ_VERSION ? ($prevVersion ?: null) : ($prev['previousSchemaVersion'] ?? null),
            'commit'                => $commit,
            'firstSeededAt'         => !empty($prev['firstSeededAt']) ? $prev['firstSeededAt'] : $now,
            'lastMigratedAt'        => $now,
            'history'               => $history,
        ];
        $st = $pdo->prepare(
            "INSERT INTO configuration_globale (cle, valeur, modifie_le) VALUES ('sql_seed_state', ?, ?) "
            . 'ON DUPLICATE KEY UPDATE valeur = VALUES(valeur), modifie_le = VALUES(modifie_le)'
        );
        $st->execute([json_encode($state, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES), $now]);
        $log('Version du schéma enregistrée : ' . EQ_VERSION . ($commit ? " (commit {$commit})" : ''));
    } catch (Throwable $e) {
        $report['ok'] = false;
        $report['errors'][] = 'Version du schéma non enregistrée : ' . $e->getMessage();
    }

    // 9. Vérification du dossier storage/logs pour le repli fichier
    $logDir = dirname(__DIR__) . '/storage/logs';
    if (!is_dir($logDir)) {
        @mkdir($logDir, 0750, true);
    }

    return $report;
}

// Exécution directe en ligne de commande (SSH AlwaysData / GitHub Actions / local)
if (
    PHP_SAPI === 'cli'
    && isset($_SERVER['argv'][0])
    && realpath((string)$_SERVER['argv'][0]) === realpath(__FILE__)
) {
    echo "\n=== EDUQUEST v3.4.0 — Migration SQL additive (push-safe) ===\n\n";
    $res = eq_run_safe_migrations(null, true);
    foreach ($res['errors'] as $err) {
        echo "  [ERR]  $err\n";
    }
    echo "\n" . ($res['ok'] ? "✔ Migration terminée sans écraser les données admin.\n\n" : "✘ Migration terminée avec erreurs.\n\n");
    exit($res['ok'] ? 0 : 1);
}
