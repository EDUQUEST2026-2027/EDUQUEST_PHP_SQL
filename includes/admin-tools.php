<?php
/**
 * INCLUDES/ADMIN-TOOLS.PHP — EDUQUEST v3.3.0 — Outils de contrôle du panneau d'administration
 *
 * Fonctions serveur de l'onglet « Qualité & système » (api/admin-tools.php) :
 *   - couverture de la banque `questions_bank` (matière × classe, chapitres, types) ;
 *   - contrôle qualité des questions (énoncés vides, « ___ » sans contexte, options en double,
 *     bonne réponse absente des options, chapitres hérités « · n/m ») ;
 *   - format des tables : tables hors schéma, colonnes manquantes ou en trop par rapport à sql/schema.sql ;
 *   - journal d'erreurs PHP (dernières lignes, e-mails et IP masqués).
 *
 * Lecture seule, sauf les actions groupées sur les questions (désactiver, changer de chapitre, supprimer).
 *
 * @package EduQuest\Includes
 */

declare(strict_types=1);

/**
 * Lit sql/schema.sql et renvoie les colonnes attendues de chaque table du schéma canonique.
 *
 * @return array<string, string[]> table => noms de colonnes (ordre du fichier)
 */
function eq_tools_schema_expected(): array
{
    static $cache = null;
    if ($cache !== null) {
        return $cache;
    }
    $sql = (string)@file_get_contents(dirname(__DIR__) . '/sql/schema.sql');
    // Retire les commentaires « -- … » pour ne pas confondre une colonne commentée
    $sql = (string)preg_replace('/--[^\n]*/', '', $sql);
    $out = [];
    if (preg_match_all('/CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?`?([a-z0-9_]+)`?\s*\((.*?)\)\s*ENGINE/is', $sql, $m, PREG_SET_ORDER)) {
        foreach ($m as $t) {
            $cols = [];
            foreach (preg_split('/,\s*\n/', $t[2]) ?: [] as $line) {
                $line = trim($line);
                if ($line === '' || preg_match('/^(PRIMARY|UNIQUE|INDEX|KEY|FOREIGN|CONSTRAINT|FULLTEXT|CHECK)\b/i', $line)) {
                    continue;
                }
                if (preg_match('/^`?([a-z0-9_]+)`?\s+[a-z]/i', $line, $c)) {
                    $cols[] = strtolower($c[1]);
                }
            }
            $out[strtolower($t[1])] = $cols;
        }
    }
    return $cache = $out;
}

/**
 * Compare la base réelle au schéma canonique.
 *
 * @return array{expectedTables: int, presentTables: int, unknownTables: array<int, array<string, mixed>>,
 *               missingTables: string[], columnDiffs: array<int, array<string, mixed>>}
 */
function eq_tools_schema_report(): array
{
    $expected = eq_tools_schema_expected();
    $pdo = eq_pdo();
    $present = $pdo->query("SHOW FULL TABLES WHERE Table_type = 'BASE TABLE'")->fetchAll(PDO::FETCH_COLUMN);
    $present = array_map('strval', $present);

    $actualCols = [];
    $rows = eq_query(
        'SELECT TABLE_NAME AS t, COLUMN_NAME AS c FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() ORDER BY TABLE_NAME, ORDINAL_POSITION'
    )->fetchAll();
    foreach ($rows as $r) {
        $actualCols[strtolower((string)$r['t'])][] = strtolower((string)$r['c']);
    }

    $unknown = [];
    foreach ($present as $t) {
        $lt = strtolower($t);
        if (isset($expected[$lt])) {
            continue;
        }
        $count = null;
        try {
            $count = (int)$pdo->query('SELECT COUNT(*) FROM ' . eq_sql_ident($t))->fetchColumn();
        } catch (Throwable $e) {
            $count = null;
        }
        $unknown[] = ['table' => $t, 'rows' => $count, 'columns' => $actualCols[$lt] ?? []];
    }

    $presentSet = array_flip(array_map('strtolower', $present));
    $missing = [];
    $diffs = [];
    foreach ($expected as $t => $cols) {
        if (!isset($presentSet[$t])) {
            $missing[] = $t;
            continue;
        }
        $have = $actualCols[$t] ?? [];
        $miss = array_values(array_diff($cols, $have));
        $extra = array_values(array_diff($have, $cols));
        if ($miss || $extra) {
            $diffs[] = ['table' => $t, 'missingColumns' => $miss, 'extraColumns' => $extra];
        }
    }

    return [
        'expectedTables' => count($expected),
        'presentTables'  => count($present),
        'unknownTables'  => $unknown,
        'missingTables'  => $missing,
        'columnDiffs'    => $diffs,
    ];
}

/**
 * Couverture de la banque SQL : questions actives par matière × classe, avec répartition
 * par chapitre et par type, et classes prévues par `matieres_config` sans aucune question.
 *
 * @return array{cells: array<int, array<string, mixed>>, gaps: array<int, array<string, string>>, totals: array<string, int>}
 */
function eq_tools_bank_coverage(): array
{
    $cells = [];
    $byKey = [];
    $rows = eq_query(
        'SELECT matiere, level, chapitre, type, COUNT(*) AS n FROM questions_bank WHERE actif = 1 '
        . 'GROUP BY matiere, level, chapitre, type ORDER BY matiere, level'
    )->fetchAll();
    foreach ($rows as $r) {
        $key = $r['matiere'] . '|' . $r['level'];
        if (!isset($byKey[$key])) {
            $byKey[$key] = ['matiere' => (string)$r['matiere'], 'level' => (string)$r['level'], 'total' => 0, 'chapters' => [], 'types' => []];
        }
        $n = (int)$r['n'];
        $ch = trim((string)($r['chapitre'] ?? ''));
        $ch = $ch === '' ? '(sans chapitre)' : (string)preg_replace('/\s*·\s*\d+\s*\/\s*\d+\s*$/u', '', $ch);
        $ty = (string)$r['type'];
        $byKey[$key]['total'] += $n;
        $byKey[$key]['chapters'][$ch] = ($byKey[$key]['chapters'][$ch] ?? 0) + $n;
        $byKey[$key]['types'][$ty] = ($byKey[$key]['types'][$ty] ?? 0) + $n;
    }

    // Déséquilibre : un chapitre qui pèse plus de 60 % de la classe (si ≥ 3 chapitres attendus)
    foreach ($byKey as $cell) {
        $max = $cell['chapters'] ? max($cell['chapters']) : 0;
        $cell['imbalanced'] = count($cell['chapters']) >= 2 && $cell['total'] >= 20 && $max / max(1, $cell['total']) > 0.6;
        arsort($cell['chapters']);
        arsort($cell['types']);
        $cells[] = $cell;
    }

    // Trous : classes prévues pour une matière active sans aucune question SQL active
    $gaps = [];
    $subjects = eq_query('SELECT id, nom, classes_json FROM matieres_config WHERE supprime = 0 AND active = 1 ORDER BY ordre, id')->fetchAll();
    foreach ($subjects as $s) {
        $levels = json_decode((string)($s['classes_json'] ?? '[]'), true);
        if (!is_array($levels)) {
            continue;
        }
        foreach ($levels as $lvl) {
            if (!isset($byKey[$s['id'] . '|' . $lvl])) {
                $gaps[] = ['matiere' => (string)$s['id'], 'nom' => (string)$s['nom'], 'level' => (string)$lvl];
            }
        }
    }

    $totals = ['questions' => array_sum(array_column($cells, 'total')), 'cells' => count($cells), 'gaps' => count($gaps)];
    return ['cells' => $cells, 'gaps' => $gaps, 'totals' => $totals];
}

/**
 * Détecte les problèmes de qualité d'une ligne `questions_bank`.
 *
 * @param array<string, mixed> $r Ligne SQL (id, type, enonce, options, bonne_reponse, chapitre)
 * @return string[] Codes de problème (vide si la question est saine)
 */
function eq_tools_question_issues(array $r): array
{
    $issues = [];
    $type = eq_bank_norm((string)($r['type'] ?? 'qcm'));
    $q = trim((string)($r['enonce'] ?? ''));
    $plain = trim((string)preg_replace('/_{2,}|[\s.:;,!?…«»"\'()-]+/u', ' ', $q));

    if ($q === '' || mb_strlen($plain) < 12) {
        $issues[] = 'enonce_court';
    }
    if (preg_match('/_{2,}/', $q) && mb_strlen($plain) < 30) {
        $issues[] = 'trou_sans_contexte';
    }
    if (preg_match('/\s*·\s*\d+\s*\/\s*\d+\s*$/u', (string)($r['chapitre'] ?? ''))) {
        $issues[] = 'chapitre_herite';
    }
    if (trim((string)($r['chapitre'] ?? '')) === '') {
        $issues[] = 'sans_chapitre';
    }

    if ($type === 'qcm') {
        $opts = eq_bank_list($r['options'] ?? null);
        $norm = array_map(static fn($o) => eq_bank_norm((string)$o), $opts);
        if (count($opts) < 2) {
            $issues[] = 'options_insuffisantes';
        }
        if (count(array_unique($norm)) !== count($norm)) {
            $issues[] = 'options_en_double';
        }
        // Même résolution que le jeu (lettre, indice ou texte de l'option) : null = réponse introuvable
        $lesson = count($opts) >= 2 ? eq_bank_to_lesson($r + ['reponses_acceptees' => null]) : null;
        if ($q !== '' && count($opts) >= 2 && (!$lesson || ($lesson['type'] ?? '') !== 'qcm')) {
            $issues[] = 'reponse_hors_options';
        }
    }
    return $issues;
}

/** Libellés lisibles des codes de problème de qualité. */
function eq_tools_issue_labels(): array
{
    return [
        'enonce_court'          => 'Énoncé vide ou trop court',
        'trou_sans_contexte'    => '« ___ » sans contexte',
        'options_insuffisantes' => 'Moins de 2 options',
        'options_en_double'     => 'Options en double',
        'reponse_hors_options'  => 'Bonne réponse absente des options',
        'chapitre_herite'       => 'Chapitre hérité « · n/m »',
        'sans_chapitre'         => 'Sans chapitre',
    ];
}

/**
 * Parcourt la banque et renvoie les questions qui posent problème (au plus `$limit`).
 *
 * @param array<string, mixed> $filters `matiere`, `level`, `issue`, `actif` ('' | '0' | '1')
 * @param int                  $limit   Nombre maximal de questions renvoyées
 * @return array{items: array<int, array<string, mixed>>, counts: array<string, int>, scanned: int}
 */
function eq_tools_quality_scan(array $filters, int $limit = 300): array
{
    $where = ['1=1'];
    $params = [];
    foreach (['matiere', 'level'] as $k) {
        $v = trim((string)($filters[$k] ?? ''));
        if ($v !== '') {
            $where[] = "{$k} = ?";
            $params[] = $v;
        }
    }
    $actif = (string)($filters['actif'] ?? '1');
    if ($actif === '0' || $actif === '1') {
        $where[] = 'actif = ?';
        $params[] = (int)$actif;
    }
    $only = (string)($filters['issue'] ?? '');
    $counts = array_fill_keys(array_keys(eq_tools_issue_labels()), 0);
    $items = [];
    $scanned = 0;

    $pdo = eq_pdo();
    $stmt = $pdo->prepare(
        'SELECT id, matiere, level, chapitre, type, enonce, options, bonne_reponse, source, actif FROM questions_bank WHERE '
        . implode(' AND ', $where) . ' ORDER BY id'
    );
    $stmt->execute($params);
    while ($r = $stmt->fetch(PDO::FETCH_ASSOC)) {
        $scanned++;
        $issues = eq_tools_question_issues($r);
        foreach ($issues as $code) {
            $counts[$code] = ($counts[$code] ?? 0) + 1;
        }
        if (!$issues || ($only !== '' && !in_array($only, $issues, true)) || count($items) >= $limit) {
            continue;
        }
        $items[] = [
            'id'       => (int)$r['id'],
            'matiere'  => (string)$r['matiere'],
            'level'    => (string)$r['level'],
            'chapitre' => (string)($r['chapitre'] ?? ''),
            'type'     => (string)$r['type'],
            'enonce'   => eq_str_sub((string)$r['enonce'], 0, 240),
            'source'   => (string)$r['source'],
            'actif'    => (int)$r['actif'],
            'issues'   => $issues,
        ];
    }
    return ['items' => $items, 'counts' => $counts, 'scanned' => $scanned];
}

/**
 * Chemin du journal d'erreurs PHP lisible par le site (réglage `error_log` de PHP,
 * sinon storage/logs/php-errors.log), ou null s'il n'existe pas.
 */
function eq_tools_error_log_path(): ?string
{
    $candidates = [];
    $ini = (string)ini_get('error_log');
    if ($ini !== '' && $ini !== 'syslog' && strpos($ini, '://') === false) {
        $candidates[] = $ini;
    }
    $candidates[] = dirname(__DIR__) . '/storage/logs/php-errors.log';
    foreach ($candidates as $c) {
        if (@is_file($c) && @is_readable($c)) {
            return $c;
        }
    }
    return null;
}

/** Masque les adresses e-mail et IP d'une ligne de journal (données personnelles). */
function eq_tools_mask_line(string $line): string
{
    $line = (string)preg_replace('/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i', '[e-mail]', $line);
    $line = (string)preg_replace('/\b(?:\d{1,3}\.){3}\d{1,3}\b/', '[IP]', $line);
    $line = (string)preg_replace('/\b(?:[0-9a-f]{1,4}:){2,7}[0-9a-f]{0,4}\b/i', '[IP]', $line);
    return $line;
}

/**
 * Dernières lignes du journal d'erreurs PHP, masquées.
 *
 * @param int $maxLines Nombre de lignes (1..500)
 * @return array{available: bool, file: string, sizeBytes: int, lines: string[]}
 */
function eq_tools_error_log_tail(int $maxLines = 200): array
{
    $maxLines = max(1, min(500, $maxLines));
    $path = eq_tools_error_log_path();
    if ($path === null) {
        return ['available' => false, 'file' => '', 'sizeBytes' => 0, 'lines' => []];
    }
    $size = (int)@filesize($path);
    $fh = @fopen($path, 'rb');
    if (!$fh) {
        return ['available' => false, 'file' => basename($path), 'sizeBytes' => $size, 'lines' => []];
    }
    $chunk = min($size, 131072);
    if ($chunk > 0) {
        fseek($fh, -$chunk, SEEK_END);
    }
    $data = $chunk > 0 ? (string)fread($fh, $chunk) : '';
    fclose($fh);
    $lines = preg_split('/\r?\n/', $data) ?: [];
    if ($chunk < $size) {
        array_shift($lines); // première ligne probablement tronquée
    }
    $lines = array_values(array_filter($lines, static fn($l) => trim($l) !== ''));
    $lines = array_slice($lines, -$maxLines);
    $lines = array_map(static fn($l) => eq_tools_mask_line(eq_str_sub($l, 0, 2000)), $lines);
    return ['available' => true, 'file' => basename($path), 'sizeBytes' => $size, 'lines' => $lines];
}
