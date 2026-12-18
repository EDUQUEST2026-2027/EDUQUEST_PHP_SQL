<?php
/**
 * API/ANALYTICS.PHP — EDUQUEST v3.4.0 — Suivi pédagogique & Statistiques (Admin & Enseignants)
 *
 * Exploite directement les tables SQL canoniques (`joueurs`, `progression`,
 * `questions_bank`, `classes_groupes`, `classes_membres`).
 *
 * Requêtes : POST JSON + CSRF
 *   - `{ action: 'summary', niveau?, filiere?, classeId?, days? }`
 *   - `{ action: 'export_csv', niveau?, filiere?, classeId? }`
 *
 * @package EduQuest\API
 */

declare(strict_types=1);

require __DIR__ . '/../includes/bootstrap.php';

eq_api_init();

$staff = eq_require_capability('analytics.view');
$staffEmail = (string)$staff['email'];
// V-33 : l'e-mail d'un élève n'est communiqué qu'à un administrateur ; un enseignant ne reçoit que le pseudo
// (et un identifiant interne `eleve#id` dans l'export CSV, pour distinguer deux homonymes).
$showEmail = eq_is_admin($staff);

$in = eq_input();
$action = (string)($in['action'] ?? 'summary');

$niveau = trim((string)($in['niveau'] ?? ''));
if ($niveau !== '' && !preg_match('/^[a-zA-Z0-9_-]{1,50}$/', $niveau)) {
    $niveau = '';
}
$filiere = strtolower(trim((string)($in['filiere'] ?? '')));
if ($filiere !== '' && !preg_match('/^[a-zA-Z0-9_-]{1,50}$/', $filiere)) {
    $filiere = '';
}
$classeId = (int)($in['classeId'] ?? 0);
$days = max(0, min(365, (int)($in['days'] ?? 30)));

// Si enseignant + filtre classe, vérifie qu'il est bien propriétaire de la classe
if ($classeId > 0 && eq_is_teacher($staff) && eq_table_exists('classes_groupes')) {
    $owner = eq_query('SELECT prof_id FROM classes_groupes WHERE id = ?', [$classeId])->fetchColumn();
    if ((int)$owner !== (int)$staff['id']) {
        eq_fail('Vous ne pouvez consulter les statistiques que de vos propres classes.', 403);
    }
}

$join = '';
$where = ["j.role = 'eleve'"];
$params = [];
if ($classeId > 0 && eq_table_exists('classes_membres')) {
    $join = ' JOIN classes_membres cm ON cm.joueur_id = j.id';
    $where[] = 'cm.classe_id = ?';
    $params[] = $classeId;
} elseif (eq_is_teacher($staff)) {
    // Cloisonnement strict : sans filtre de classe, un enseignant ne voit QUE les élèves de ses propres classes
    if (eq_table_exists('classes_groupes') && eq_table_exists('classes_membres')) {
        $where[] = 'EXISTS (SELECT 1 FROM classes_membres cm_own JOIN classes_groupes cg_own ON cg_own.id = cm_own.classe_id WHERE cm_own.joueur_id = j.id AND cg_own.prof_id = ?)';
        $params[] = (int)$staff['id'];
    } else {
        $where[] = '1 = 0';
    }
}
if ($niveau !== '') {
    $where[] = 'j.niveau = ?';
    $params[] = $niveau;
}
if ($filiere !== '') {
    $where[] = 'j.filiere = ?';
    $params[] = $filiere;
}
$whereSql = implode(' AND ', $where);

switch ($action) {

    case 'summary': {
        $students = eq_query(
            "SELECT j.id, j.username, j.email, j.niveau, j.filiere, j.xp, j.coins, j.streak, j.max_streak, j.cree_le, j.derniere_cnx,
                    COALESCE(SUM(p.etoiles), 0) AS total_etoiles,
                    COUNT(CASE WHEN p.etoiles > 0 THEN 1 END) AS niveaux_reussis,
                    COUNT(CASE WHEN p.etoiles = 3 THEN 1 END) AS niveaux_parfaits
             FROM joueurs j
             {$join}
             LEFT JOIN progression p ON p.joueur_id = j.id
             WHERE {$whereSql}
             GROUP BY j.id, j.username, j.email, j.niveau, j.filiere, j.xp, j.coins, j.streak, j.max_streak, j.cree_le, j.derniere_cnx
             ORDER BY j.xp DESC, total_etoiles DESC",
            $params
        )->fetchAll();

        if (!$showEmail) {
            foreach ($students as &$stRow) {
                unset($stRow['email']);
            }
            unset($stRow);
        }
        $totalStudents = count($students);
        $activeCutoff = $days > 0 ? strtotime("-{$days} days") : 0;
        $activeCount = 0;
        $sumXp = 0;
        $sumStars = 0;
        $sumCompleted = 0;
        $inactiveStudents = [];
        $strugglingStudents = [];

        foreach ($students as $s) {
            $xp = (int)$s['xp'];
            $stars = (int)$s['total_etoiles'];
            $done = (int)$s['niveaux_reussis'];
            $sumXp += $xp;
            $sumStars += $stars;
            $sumCompleted += $done;
            $lastTs = !empty($s['derniere_cnx']) ? strtotime((string)$s['derniere_cnx']) : 0;
            $isRecent = $activeCutoff === 0 ? ($lastTs > 0) : ($lastTs >= $activeCutoff);
            if ($isRecent) {
                $activeCount++;
            } else {
                $inactiveStudents[] = [
                    'username'  => (string)$s['username'],
                    'email'     => $showEmail ? (string)$s['email'] : null,
                    'niveau'    => (string)($s['niveau'] ?? '—'),
                    'filiere'   => (string)($s['filiere'] ?? '—'),
                    'xp'        => $xp,
                    'lastLogin' => $s['derniere_cnx'] ?? null,
                ];
            }
            $avgStars = $done > 0 ? round($stars / $done, 2) : 0.0;
            if ($done === 0 || $avgStars < 1.8) {
                $strugglingStudents[] = [
                    'username'   => (string)$s['username'],
                    'email'      => $showEmail ? (string)$s['email'] : null,
                    'niveau'     => (string)($s['niveau'] ?? '—'),
                    'done'       => $done,
                    'avgStars'   => $avgStars,
                    'xp'         => $xp,
                ];
            }
        }

        // Réussite par matière
        $bySubject = eq_query(
            "SELECT p.matiere,
                    COUNT(DISTINCT p.joueur_id) AS eleves,
                    COUNT(CASE WHEN p.etoiles > 0 THEN 1 END) AS niveaux_valides,
                    ROUND(AVG(CASE WHEN p.etoiles > 0 THEN p.etoiles END), 2) AS moyenne_etoiles,
                    SUM(CASE WHEN p.etoiles = 3 THEN 1 END) AS parfaits
             FROM progression p
             JOIN joueurs j ON j.id = p.joueur_id
             {$join}
             WHERE {$whereSql}
             GROUP BY p.matiere
             ORDER BY niveaux_valides DESC, moyenne_etoiles ASC
             LIMIT 45",
            $params
        )->fetchAll();

        // Questions les plus ratées (si questions_historique & questions_bank sont renseignées)
        $hardQuestions = [];
        if (eq_table_exists('questions_historique') && eq_table_exists('questions_bank')) {
            try {
                $hardQuestions = eq_query(
                    "SELECT q.id, q.matiere, q.level, q.enonce,
                            COUNT(h.id) AS tentatives,
                            SUM(CASE WHEN h.correct = 1 THEN 1 ELSE 0 END) AS reussites,
                            ROUND(100 * SUM(CASE WHEN h.correct = 1 THEN 1 ELSE 0 END) / COUNT(h.id), 1) AS taux_reussite
                     FROM questions_historique h
                     JOIN questions_bank q ON q.id = h.question_id
                     JOIN joueurs j ON j.id = h.user_id
                     {$join}
                     WHERE {$whereSql}
                     GROUP BY q.id, q.matiere, q.level, q.enonce
                     HAVING COUNT(h.id) >= 2
                     ORDER BY taux_reussite ASC, tentatives DESC
                     LIMIT 12",
                    $params
                )->fetchAll();
            } catch (Throwable $e) {
                $hardQuestions = [];
            }
        }

        // Liste des classes réelles disponibles pour le filtre
        $classes = [];
        if (eq_table_exists('classes_groupes')) {
            try {
                if (eq_is_teacher($staff)) {
                    $classes = eq_query('SELECT id, nom, code_invitation, niveau_defaut FROM classes_groupes WHERE prof_id = ? ORDER BY nom ASC', [(int)$staff['id']])->fetchAll();
                } else {
                    $classes = eq_query('SELECT id, nom, code_invitation, niveau_defaut FROM classes_groupes ORDER BY nom ASC')->fetchAll();
                }
            } catch (Throwable $e) {
                $classes = [];
            }
        }

        eq_json([
            'ok'      => true,
            'kpis'    => [
                'totalStudents'  => $totalStudents,
                'activeStudents' => $activeCount,
                'avgXp'          => $totalStudents > 0 ? (int)round($sumXp / $totalStudents) : 0,
                'totalStars'     => $sumStars,
                'totalCompleted' => $sumCompleted,
                'avgStars'       => $sumCompleted > 0 ? round($sumStars / $sumCompleted, 2) : 0.0,
            ],
            'bySubject'          => $bySubject,
            'topStudents'        => array_slice($students, 0, 15),
            'inactiveStudents'   => array_slice($inactiveStudents, 0, 25),
            'strugglingStudents' => array_slice($strugglingStudents, 0, 25),
            'hardQuestions'      => $hardQuestions,
            'classes'            => $classes,
        ]);
        break;
    }

    case 'export_csv': {
        $rows = eq_query(
            "SELECT j.id, j.username, j.email, j.niveau, j.filiere, j.xp, j.coins, j.streak, j.derniere_cnx,
                    COALESCE(SUM(p.etoiles), 0) AS total_etoiles,
                    COUNT(CASE WHEN p.etoiles > 0 THEN 1 END) AS niveaux_reussis
             FROM joueurs j
             {$join}
             LEFT JOIN progression p ON p.joueur_id = j.id
             WHERE {$whereSql}
             GROUP BY j.id, j.username, j.email, j.niveau, j.filiere, j.xp, j.coins, j.streak, j.derniere_cnx
             ORDER BY j.username ASC",
            $params
        )->fetchAll();
        $lines = ["\xEF\xBB\xBF" . 'pseudo;' . ($showEmail ? 'email' : 'identifiant') . ';niveau;filiere;xp;pieces;serie;niveaux_reussis;total_etoiles;derniere_connexion'];
        foreach ($rows as $r) {
            $lines[] = implode(';', [
                eq_csv_cell((string)$r['username']),
                eq_csv_cell($showEmail ? (string)$r['email'] : 'eleve#' . (int)$r['id']),
                eq_csv_cell((string)($r['niveau'] ?? '')),
                eq_csv_cell((string)($r['filiere'] ?? '')),
                (int)$r['xp'],
                (int)$r['coins'],
                (int)$r['streak'],
                (int)$r['niveaux_reussis'],
                (int)$r['total_etoiles'],
                eq_csv_cell((string)($r['derniere_cnx'] ?? '')),
            ]);
        }
        eq_log_audit_event($staffEmail, 'analytics_export_csv', 'Export CSV suivi pédagogique (' . count($rows) . ' élèves)', 'analytics');
        eq_json(['ok' => true, 'filename' => 'eduquest-suivi-eleves-' . date('Ymd-His') . '.csv', 'csv' => implode("\r\n", $lines), 'count' => count($rows)]);
        break;
    }

    default:
        eq_fail('Action inconnue.', 400);
}
