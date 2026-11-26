<?php
/* =============================================================================
   DB.PHP — EDUQUEST v2.1.2 — Connexion PDO MySQL / MariaDB & utilitaires SQL
   -----------------------------------------------------------------------------
   - Connexion singleton PDO en mode strict (exceptions, UTF-8 utf8mb4,
     requêtes préparées natives : ATTR_EMULATE_PREPARES = false).
   - Validation stricte des identifiants SQL (eq_sql_ident) et helper eq_upsert.
   - Compteurs de limitation de débit (rate-limiting) sur table kv_counters
     avec repli transparent en session PHP si la table n8n est absente.
   ============================================================================= */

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
 * Ouvre (une seule fois) la connexion PDO.
 * @param bool $withDatabase false = connexion au serveur sans choisir de base
 */
function eq_pdo(bool $withDatabase = true): PDO
{
    static $pdo = null;
    if ($withDatabase && $pdo !== null) {
        return $pdo;
    }
    $cfg = eq_config();
    $dsn = 'mysql:host=' . $cfg['host'] . ';port=' . (int)$cfg['port'] . ';charset=utf8mb4';
    if ($withDatabase) {
        $dsn .= ';dbname=' . $cfg['database'];
    }
    $conn = new PDO($dsn, $cfg['username'], $cfg['password'], [
        PDO::ATTR_ERRMODE            => PDO::ERRMODE_EXCEPTION,
        PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
        PDO::ATTR_EMULATE_PREPARES   => false,
    ]);
    if ($withDatabase) {
        $pdo = $conn;
    }
    return $conn;
}

/** Date/heure courante au format DATETIME. */
function eq_now(): string
{
    return date('Y-m-d H:i:s');
}

/** Valide strictement un identifiant SQL (table / colonne) sans jamais le modifier silencieusement. */
function eq_sql_ident(string $name): string
{
    if (!preg_match('/^[a-zA-Z_][a-zA-Z0-9_]{0,63}$/', $name)) {
        throw new InvalidArgumentException('Identifiant SQL invalide.');
    }
    return '`' . $name . '`';
}

/**
 * INSERT … ON DUPLICATE KEY UPDATE (insère ou met à jour si la clé existe déjà).
 *
 * @param string        $table      Nom de la table
 * @param array         $data       Colonnes => valeurs
 * @param string[]      $keyCols    Colonnes de la clé unique / primaire
 * @param string[]|null $updateCols Colonnes à mettre à jour si la ligne existe (défaut : toutes sauf la clé)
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
        . implode(', ', array_map(fn($c) => eq_sql_ident((string)$c) . ' = VALUES(' . eq_sql_ident((string)$c) . ')', $updateCols));
    eq_pdo()->prepare($sql)->execute(array_values($data));
}

/** Exécute une requête préparée et renvoie le PDOStatement. */
function eq_query(string $sql, array $params = []): PDOStatement
{
    $st = eq_pdo()->prepare($sql);
    $st->execute($params);
    return $st;
}

/** Vrai si la table existe (sert à détecter une base non installée). */
function eq_table_exists(string $table): bool
{
    try {
        eq_pdo()->query('SELECT 1 FROM ' . eq_sql_ident($table) . ' LIMIT 1');
        return true;
    } catch (Throwable $e) {
        return false;
    }
}

/**
 * Compteur à fenêtre fixe (table kv_counters, avec repli sûr en session PHP si la table n8n est absente).
 * Incrémente la clé et renvoie la nouvelle valeur ; la fenêtre redémarre à expiration.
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
        return eq_counter_get($key);
    } catch (Throwable $e) {
        // Repli en session si la table optionnelle kv_counters n'est pas encore installée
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
 * Lit la valeur courante d'un compteur de limitation de débit non expiré (0 si absent ou expiré).
 *
 * @param string $key Clé de compteur (ex. eq_login_ip:<sha1>)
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
