<?php
/* =============================================================================
   DB.PHP — EDUQUEST v3.4.0 — Connexion PDO MySQL / MariaDB & utilitaires SQL
   -----------------------------------------------------------------------------
   - Connexion singleton PDO optimisée AlwaysData : timeout court (3 s) pour
     bascule rapide en mode secours JS si MySQL est injoignable, connexions non
     persistantes (évite la saturation des slots partagés), utf8mb4 et requêtes
     préparées natives (ATTR_EMULATE_PREPARES = false).
   - Validation stricte des identifiants SQL (eq_sql_ident) et helper eq_upsert.
   - Diagnostics santé SQL (eq_db_health, eq_column_exists).
   - Compteurs de limitation de débit (rate-limiting) sur table SQL kv_counters
     avec nettoyage probabiliste des entrées expirées et repli session PHP.
   ============================================================================= */

declare(strict_types=1);

/**
 * Retourne (avec mise en cache statique) la configuration MySQL résolue par config.php.
 *
 * @return array{host: string, port: int, database: string, username: string, password: string, debug: bool}
 */
function eq_config(): array
{
    static $cfg = null;
    if ($cfg === null) {
        $cfg = require __DIR__ . '/config.php';
    }
    return $cfg;
}

/**
 * Ouvre (une seule fois par requête HTTP) la connexion PDO vers MySQL/MariaDB.
 *
 * @param bool $withDatabase false = connexion au serveur sans sélectionner la base
 * @return PDO Instance PDO configurée en mode strict
 */
function eq_pdo(bool $withDatabase = true): PDO
{
    static $pdo = null;
    if ($withDatabase && $pdo !== null) {
        return $pdo;
    }
    $cfg = eq_config();
    // Moindre privilège : le compte MySQL « root » n'est toléré que pour un serveur local de
    // développement (XAMPP/WAMP). En production, un compte applicatif dédié est obligatoire.
    $isLocalHost = in_array(strtolower((string)$cfg['host']), ['127.0.0.1', 'localhost', '::1'], true);
    if (strtolower((string)$cfg['username']) === 'root' && !$isLocalHost) {
        throw new RuntimeException('Compte MySQL root refusé hors environnement local.');
    }
    $dsn = 'mysql:host=' . $cfg['host'] . ';port=' . (int)$cfg['port'] . ';charset=utf8mb4';
    if ($withDatabase) {
        $dsn .= ';dbname=' . $cfg['database'];
    }
    $options = [
        PDO::ATTR_ERRMODE            => PDO::ERRMODE_EXCEPTION,
        PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
        PDO::ATTR_EMULATE_PREPARES   => false,
        PDO::ATTR_TIMEOUT            => 3,
        PDO::ATTR_PERSISTENT         => false,
    ];
    // Défense en profondeur : interdit l'empilement de requêtes « ; » (exec/query)
    if (defined('PDO::MYSQL_ATTR_MULTI_STATEMENTS')) {
        $options[PDO::MYSQL_ATTR_MULTI_STATEMENTS] = false;
    }
    $conn = new PDO($dsn, $cfg['username'], $cfg['password'], $options);
    if ($withDatabase) {
        $pdo = $conn;
    }
    return $conn;
}

/**
 * Retourne la date/heure courante au format SQL DATETIME (Europe/Paris).
 *
 * @return string Date/heure `YYYY-MM-DD HH:MM:SS`
 */
function eq_now(): string
{
    return date('Y-m-d H:i:s');
}

/**
 * Valide strictement un identifiant SQL (table ou colonne) et l'entoure de backticks.
 *
 * @param string $name Nom brut de table ou colonne
 * @return string Identifiant échappé `` `name` ``
 * @throws InvalidArgumentException Si l'identifiant contient un caractère interdit
 */
function eq_sql_ident(string $name): string
{
    if (!preg_match('/^[a-zA-Z_][a-zA-Z0-9_]{0,63}$/', $name)) {
        throw new InvalidArgumentException('Identifiant SQL invalide.');
    }
    return '`' . $name . '`';
}

/**
 * Exécute un INSERT … ON DUPLICATE KEY UPDATE sécurisé par requête préparée.
 *
 * @param string        $table      Nom de la table cible
 * @param array         $data       Tableau associatif colonne => valeur
 * @param string[]      $keyCols    Colonnes composant la clé primaire / unique
 * @param string[]|null $updateCols Colonnes mises à jour en cas de conflit (défaut : toutes sauf la clé)
 * @return void
 */
function eq_upsert(string $table, array $data, array $keyCols, ?array $updateCols = null): void
{
    $cols = array_keys($data);
    $updateCols = $updateCols ?? array_values(array_diff($cols, $keyCols));
    if (!$updateCols) {
        $updateCols = [$keyCols[0]];
    }
    $sql = 'INSERT INTO ' . eq_sql_ident($table) . ' (' . implode(', ', array_map('eq_sql_ident', $cols)) . ') VALUES ('
        . implode(', ', array_fill(0, count($cols), '?')) . ') ON DUPLICATE KEY UPDATE '
        . implode(', ', array_map(static fn($c) => eq_sql_ident((string)$c) . ' = VALUES(' . eq_sql_ident((string)$c) . ')', $updateCols));
    eq_pdo()->prepare($sql)->execute(array_values($data));
}

/**
 * Construit un motif LIKE « contient » sûr : échappe les jokers % _ et \ saisis par
 * l'utilisateur et borne la longueur (évite les balayages coûteux sur motifs géants).
 */
function eq_like_pattern(string $needle, int $maxLen = 100): string
{
    $needle = trim($needle);
    $needle = function_exists('mb_substr') ? mb_substr($needle, 0, $maxLen, 'UTF-8') : substr($needle, 0, $maxLen);
    return '%' . addcslashes($needle, '%_\\') . '%';
}

/**
 * Prépare et exécute une requête SQL paramétrée.
 *
 * @param string $sql    Requête SQL avec marqueurs `?` ou nommés
 * @param array  $params Valeurs liées
 * @return PDOStatement Résultat exécuté
 */
function eq_query(string $sql, array $params = []): PDOStatement
{
    $st = eq_pdo()->prepare($sql);
    $st->execute($params);
    return $st;
}

/**
 * Vérifie si une table existe dans la base active (résultat mis en cache par requête).
 *
 * @param string $table Nom de la table
 * @return bool true si la table existe et est lisible
 */
function eq_table_exists(string $table): bool
{
    static $cache = [];
    if (!empty($cache[$table])) {
        return true;
    }
    try {
        eq_pdo()->query('SELECT 1 FROM ' . eq_sql_ident($table) . ' LIMIT 1');
        $cache[$table] = true;
        return true;
    } catch (Throwable $e) {
        return false;
    }
}

/**
 * Vérifie si une colonne donnée existe dans une table (avec cache statique par requête).
 * Permet d'assurer la compatibilité pendant une montée de version avant migration.
 *
 * PERFORMANCE : au premier appel, toutes les colonnes du schéma sont lues en UNE requête
 * INFORMATION_SCHEMA (au lieu d'une requête par colonne testée, jusqu'à 7 par appel d'API).
 * Une colonne absente de cet instantané est revérifiée individuellement (cas d'une migration
 * exécutée pendant la même requête HTTP, ex. bouton « Migrer le schéma »).
 *
 * @param string $table  Nom de la table
 * @param string $column Nom de la colonne
 * @return bool true si la colonne existe
 */
function eq_column_exists(string $table, string $column): bool
{
    static $known = null;
    $key = $table . '.' . $column;
    if ($known === null) {
        $known = [];
        try {
            $rows = eq_query(
                'SELECT TABLE_NAME, COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = DATABASE()'
            )->fetchAll(PDO::FETCH_NUM);
            foreach ($rows as [$t, $c]) {
                $known[$t . '.' . $c] = true;
            }
        } catch (Throwable $e) {
            // Instantané indisponible : repli sur la vérification colonne par colonne ci-dessous
        }
    }
    if (isset($known[$key])) {
        return true;
    }
    try {
        $st = eq_query(
            'SELECT 1 FROM INFORMATION_SCHEMA.COLUMNS '
            . 'WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ? LIMIT 1',
            [$table, $column]
        );
        if ($st->fetchColumn() !== false) {
            $known[$key] = true;
            return true;
        }
    } catch (Throwable $e) {
        // Colonne absente ou erreur transitoire
    }
    return false;
}

/**
 * Retourne un diagnostic synthétique de santé SQL (utilisé par le panneau Système & SQL).
 *
 * @return array{
 *   ok: bool,
 *   mode: string,
 *   latencyMs: int,
 *   serverVersion: ?string,
 *   tables: array<string, ?int>,
 *   missingTables: string[]
 * }
 */
function eq_db_health(): array
{
    $expected = [
        'joueurs',
        'parametres',
        'progression',
        'quetes_journalieres',
        'inventaire',
        'donnees_joueur',
        'configuration_globale',
        'configuration_site',
        'configuration_ia',
        'niveaux_config',
        'filieres_config',
        'matieres_config',
        'medias',
        'questions_bank',
        'succes_config',
        'regles_jeu_config',
        'logs_connexion',
        'logs_audit',
        'kv_counters',
        'signalements_questions',
        'classes_groupes',
        'classes_membres',
        'classes_invitations',
        'sessions_appareils',
        'csp_rapports',
        'questions_historique',
        'notes_enseignant',
        'devoirs_missions',
        'devoirs_suivi',
        'messages_prof',
        'messages_prof_lus',
        'evenements_config',
    ];
    $t0 = microtime(true);
    try {
        $pdo = eq_pdo();
        $version = (string)$pdo->getAttribute(PDO::ATTR_SERVER_VERSION);
        $present = $pdo->query('SHOW TABLES')->fetchAll(PDO::FETCH_COLUMN);
        $presentSet = array_flip($present);
        $tables = [];
        $missing = [];
        foreach ($expected as $t) {
            if (!isset($presentSet[$t])) {
                $tables[$t] = null;
                $missing[] = $t;
            } else {
                try {
                    $tables[$t] = (int)$pdo->query('SELECT COUNT(*) FROM ' . eq_sql_ident($t))->fetchColumn();
                } catch (Throwable $e) {
                    $tables[$t] = 0;
                }
            }
        }
        return [
            'ok'            => isset($presentSet['joueurs']),
            'mode'          => isset($presentSet['joueurs']) ? 'sql' : 'fallback',
            'latencyMs'     => (int)round((microtime(true) - $t0) * 1000),
            'serverVersion' => $version,
            'tables'        => $tables,
            'missingTables' => $missing,
        ];
    } catch (Throwable $e) {
        return [
            'ok'            => false,
            'mode'          => 'fallback',
            'latencyMs'     => (int)round((microtime(true) - $t0) * 1000),
            'serverVersion' => null,
            'tables'        => [],
            'missingTables' => $expected,
        ];
    }
}

/**
 * Incrémente un compteur de limitation de débit à fenêtre fixe (table kv_counters,
 * avec repli transparent en session PHP si la base est indisponible).
 * Nettoie de façon probabiliste (1/200) les compteurs expirés pour garder la table légère.
 *
 * @param string $key           Clé du compteur (ex. eq_login_ip:<sha1>)
 * @param int    $windowSeconds Durée de la fenêtre en secondes
 * @return int Nouvelle valeur du compteur dans la fenêtre active
 */
function eq_counter_hit(string $key, int $windowSeconds): int
{
    $now = time();
    $windowSeconds = max(1, $windowSeconds);
    try {
        eq_query('DELETE FROM kv_counters WHERE `key` = ? AND expires_at <= ?', [$key, $now]);
        eq_query(
            'INSERT INTO kv_counters (`key`, `value`, expires_at) VALUES (?, 1, ?) ON DUPLICATE KEY UPDATE `value` = `value` + 1',
            [$key, $now + $windowSeconds]
        );
        // Purge opportuniste légère (~0,5 % des appels) pour éviter l'accumulation sans cron dédié
        if (mt_rand(1, 200) === 1) {
            eq_query('DELETE FROM kv_counters WHERE expires_at <= ?', [$now]);
        }
        return eq_counter_get($key);
    } catch (Throwable $e) {
        if (!isset($_SESSION['eq_rl']) || !is_array($_SESSION['eq_rl'])) {
            $_SESSION['eq_rl'] = [];
        }
        $entry = $_SESSION['eq_rl'][$key] ?? null;
        if (!is_array($entry) || (int)($entry['exp'] ?? 0) <= $now) {
            $_SESSION['eq_rl'][$key] = ['val' => 1, 'exp' => $now + $windowSeconds];
            return 1;
        }
        $_SESSION['eq_rl'][$key]['val'] = (int)$entry['val'] + 1;
        return (int)$_SESSION['eq_rl'][$key]['val'];
    }
}

/**
 * Lit la valeur courante d'un compteur de limitation de débit non expiré (0 si absent/expiré).
 *
 * @param string $key Clé de compteur
 * @return int Nombre d'occurrences dans la fenêtre active
 */
function eq_counter_get(string $key): int
{
    $now = time();
    try {
        $v = eq_query('SELECT `value` FROM kv_counters WHERE `key` = ? AND expires_at > ?', [$key, $now])->fetchColumn();
        return $v === false ? 0 : (int)$v;
    } catch (Throwable $e) {
        $entry = $_SESSION['eq_rl'][$key] ?? null;
        if (!is_array($entry) || (int)($entry['exp'] ?? 0) <= $now) {
            return 0;
        }
        return (int)($entry['val'] ?? 0);
    }
}

/**
 * Réinitialise un compteur de limitation de débit en base (kv_counters) et en session PHP.
 *
 * @param string $key Clé de compteur à supprimer
 * @return void
 */
function eq_counter_clear(string $key): void
{
    try {
        eq_query('DELETE FROM kv_counters WHERE `key` = ?', [$key]);
    } catch (Throwable $e) {
        // Table absente : nettoyage du repli session ci-dessous
    }
    if (isset($_SESSION['eq_rl']) && is_array($_SESSION['eq_rl'])) {
        unset($_SESSION['eq_rl'][$key]);
    }
}
