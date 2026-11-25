<?php
/* =============================================================================
   DB.PHP — Connexion PDO MySQL / MariaDB et petits utilitaires SQL
   ============================================================================= */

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
    $q = fn(string $c) => '`' . str_replace('`', '', $c) . '`';
    $cols = array_keys($data);
    $updateCols = $updateCols ?? array_values(array_diff($cols, $keyCols));
    if (!$updateCols) {
        $updateCols = [$keyCols[0]];
    }
    $sql = 'INSERT INTO ' . $q($table) . ' (' . implode(', ', array_map($q, $cols)) . ') VALUES ('
        . implode(', ', array_fill(0, count($cols), '?')) . ') ON DUPLICATE KEY UPDATE '
        . implode(', ', array_map(fn($c) => $q($c) . ' = VALUES(' . $q($c) . ')', $updateCols));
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
        eq_pdo()->query('SELECT 1 FROM `' . str_replace('`', '', $table) . '` LIMIT 1');
        return true;
    } catch (Throwable $e) {
        return false;
    }
}

/**
 * Compteur à fenêtre fixe (table kv_counters, partagée avec n8n).
 * Incrémente la clé et renvoie la nouvelle valeur ; la fenêtre redémarre à expiration.
 */
function eq_counter_hit(string $key, int $windowSeconds): int
{
    $now = time();
    eq_query('DELETE FROM kv_counters WHERE `key` = ? AND expires_at <= ?', [$key, $now]);
    eq_query(
        'INSERT INTO kv_counters (`key`, `value`, expires_at) VALUES (?, 1, ?) ON DUPLICATE KEY UPDATE `value` = `value` + 1',
        [$key, $now + $windowSeconds]
    );
    return eq_counter_get($key);
}

function eq_counter_get(string $key): int
{
    $v = eq_query('SELECT `value` FROM kv_counters WHERE `key` = ? AND expires_at > ?', [$key, time()])->fetchColumn();
    return $v === false ? 0 : (int)$v;
}

function eq_counter_clear(string $key): void
{
    eq_query('DELETE FROM kv_counters WHERE `key` = ?', [$key]);
}
