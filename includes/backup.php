<?php
/**
 * INCLUDES/BACKUP.PHP — EDUQUEST v3.3.0 — Sauvegardes complètes de la base SQL
 *
 * Utilisé par outils/sauvegarde.php (déploiement, CLI) et par le panneau admin
 * (api/admin-tools.php : liste, sauvegarde à la demande, téléchargement).
 * Les fichiers vont dans storage/backups/ (interdit en HTTP, droits 600).
 *
 * @package EduQuest\Includes
 */

declare(strict_types=1);

/** Dossier des sauvegardes (storage/backups). */
function eq_backup_dir(): string
{
    return dirname(__DIR__) . '/storage/backups';
}

/**
 * Liste les sauvegardes complètes (eduquest-*.sql[.gz]), les plus récentes d'abord.
 *
 * @return array<int, array{name: string, bytes: int, date: string}>
 */
function eq_backup_list(): array
{
    $files = glob(eq_backup_dir() . '/eduquest-*.sql*') ?: [];
    $files = array_values(array_filter($files, static fn($f) => substr($f, -5) !== '.part'));
    rsort($files);
    $out = [];
    foreach ($files as $f) {
        $out[] = ['name' => basename($f), 'bytes' => (int)@filesize($f), 'date' => date('c', (int)@filemtime($f))];
    }
    return $out;
}

/**
 * Chemin absolu d'une sauvegarde à partir de son nom, ou null si le nom est invalide / absent.
 * Le nom est contrôlé par expression régulière : aucune traversée de dossier possible.
 */
function eq_backup_path(string $name): ?string
{
    if (!preg_match('/^eduquest-\d{8}-\d{6}\.sql(\.gz)?$/', $name)) {
        return null;
    }
    $path = eq_backup_dir() . '/' . $name;
    return is_file($path) ? $path : null;
}

/**
 * Écrit une sauvegarde complète (structure + données) de toutes les tables de la base.
 *
 * @param PDO    $pdo  Connexion à la base
 * @param string $dir  Dossier de destination
 * @param int    $keep Nombre de sauvegardes à conserver (les plus anciennes sont supprimées)
 * @return array{file: string, tables: int, rows: int, bytes: int}
 */
function eq_backup_database(PDO $pdo, string $dir, int $keep = 10): array
{
    if (!is_dir($dir) && !@mkdir($dir, 0700, true) && !is_dir($dir)) {
        throw new RuntimeException("Impossible de créer le dossier de sauvegarde : {$dir}");
    }
    $gzip = function_exists('gzopen');
    $file = rtrim($dir, '/') . '/eduquest-' . date('Ymd-His') . ($gzip ? '.sql.gz' : '.sql');
    $tmp = $file . '.part';
    $old = umask(077);
    $fh = $gzip ? gzopen($tmp, 'wb6') : fopen($tmp, 'wb');
    umask($old);
    if (!$fh) {
        throw new RuntimeException("Impossible d'écrire {$tmp}");
    }
    $write = static function (string $s) use ($fh, $gzip): void {
        $ok = $gzip ? gzwrite($fh, $s) : fwrite($fh, $s);
        if ($ok === false || ($s !== '' && $ok === 0)) {
            throw new RuntimeException('Écriture de la sauvegarde interrompue (disque plein ?)');
        }
    };

    $tables = 0;
    $rows = 0;
    try {
        $write("-- Sauvegarde EDUQUEST " . EQ_VERSION . ' du ' . date('Y-m-d H:i:s') . "\n");
        $write("SET NAMES utf8mb4;\nSET FOREIGN_KEY_CHECKS = 0;\n\n");

        $list = $pdo->query("SHOW FULL TABLES WHERE Table_type = 'BASE TABLE'")->fetchAll(PDO::FETCH_NUM);
        foreach ($list as $t) {
            $table = (string)$t[0];
            $q = '`' . str_replace('`', '``', $table) . '`';
            $create = $pdo->query("SHOW CREATE TABLE {$q}")->fetch(PDO::FETCH_NUM);
            $write("DROP TABLE IF EXISTS {$q};\n" . $create[1] . ";\n\n");

            // Colonnes binaires écrites en hexadécimal (médias) pour rester valides quel que soit l'encodage
            $binary = [];
            foreach ($pdo->query("SHOW COLUMNS FROM {$q}")->fetchAll(PDO::FETCH_ASSOC) as $col) {
                $binary[$col['Field']] = (bool)preg_match('/blob|binary/i', (string)$col['Type']);
            }

            // Lecture en flux (non bufferisée) : les grosses tables de journaux ne chargent pas la mémoire
            $pdo->setAttribute(PDO::MYSQL_ATTR_USE_BUFFERED_QUERY, false);
            $stmt = $pdo->query("SELECT * FROM {$q}", PDO::FETCH_ASSOC);
            $batch = [];
            $cols = null;
            foreach ($stmt as $row) {
                if ($cols === null) {
                    $cols = '(' . implode(', ', array_map(static fn($c) => '`' . str_replace('`', '``', (string)$c) . '`', array_keys($row))) . ')';
                }
                $vals = [];
                foreach ($row as $c => $v) {
                    if ($v === null) {
                        $vals[] = 'NULL';
                    } elseif (!empty($binary[$c])) {
                        $vals[] = $v === '' ? "''" : '0x' . bin2hex((string)$v);
                    } else {
                        $vals[] = $pdo->quote((string)$v);
                    }
                }
                $batch[] = '(' . implode(', ', $vals) . ')';
                $rows++;
                if (count($batch) >= 200) {
                    $write("INSERT INTO {$q} {$cols} VALUES\n" . implode(",\n", $batch) . ";\n");
                    $batch = [];
                }
            }
            $stmt->closeCursor();
            $pdo->setAttribute(PDO::MYSQL_ATTR_USE_BUFFERED_QUERY, true);
            if ($batch) {
                $write("INSERT INTO {$q} {$cols} VALUES\n" . implode(",\n", $batch) . ";\n");
            }
            $write("\n");
            $tables++;
        }
        $write("SET FOREIGN_KEY_CHECKS = 1;\n-- Fin de la sauvegarde ({$tables} tables, {$rows} lignes)\n");
    } catch (Throwable $e) {
        $pdo->setAttribute(PDO::MYSQL_ATTR_USE_BUFFERED_QUERY, true);
        $gzip ? gzclose($fh) : fclose($fh);
        @unlink($tmp);
        throw $e;
    }
    $gzip ? gzclose($fh) : fclose($fh);
    if (!rename($tmp, $file)) {
        @unlink($tmp);
        throw new RuntimeException("Impossible de finaliser {$file}");
    }
    @chmod($file, 0600);

    // Rotation : on ne garde que les $keep sauvegardes les plus récentes
    $all = glob(rtrim($dir, '/') . '/eduquest-*.sql*') ?: [];
    $all = array_values(array_filter($all, static fn($f) => substr($f, -5) !== '.part'));
    rsort($all);
    foreach (array_slice($all, max(1, $keep)) as $f) {
        @unlink($f);
    }

    return ['file' => $file, 'tables' => $tables, 'rows' => $rows, 'bytes' => (int)filesize($file)];
}

