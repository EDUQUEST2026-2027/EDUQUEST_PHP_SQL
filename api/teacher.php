<?php
/**
 * API/TEACHER.PHP — EDUQUEST v3.3.0 — Espace Enseignant dédié (Suivi, Fiche Élève & Coups de pouce)
 *
 * Sécurité & Cloisonnement strict :
 *   - Réservé aux rôles `enseignant` et `admin` (`eq_require_capability('teacher.panel')`).
 *   - Toutes les requêtes exigent POST JSON + jeton CSRF valide (`eq_api_init()`).
 *   - Un enseignant ne peut consulter et aider QUE les élèves inscrits dans ses propres classes
 *     (`classes_groupes.prof_id = $staff['id']`), vérifié systématiquement côté serveur.
 *   - Toutes les actions d'accompagnement et d'aide compte sont tracées dans `logs_audit`.
 *
 * Actions supportées :
 *   - `overview`                    : Vue d'ensemble des classes du prof, KPIs et alertes prioritaires
 *                                     (un admin superviseur voit toutes les classes)
 *   - `class_dashboard`             : Tableau de bord complet d'une classe + matrice Élèves × Matières
 *   - `student_detail`              : Fiche individuelle d'un élève (progression, erreurs, notes privées)
 *   - `student_help`                : Coups de pouce individuels (`helpType` : set_adaptive_tier,
 *                                     clear_attempts, reset_adaptive, unlock_level, encourage_bonus)
 *   - `class_bulk_help`             : Mêmes coups de pouce appliqués à une sélection d'élèves
 *                                     d'une classe (80 élèves max par appel)
 *   - `note_save` / `note_delete`   : Carnet de suivi pédagogique privé (invisible pour l'élève)
 *   - `create_student`              : Création d'un compte élève inscrit directement dans la classe
 *                                     (mot de passe temporaire, 40 créations / heure max)
 *   - `student_update_level`        : Changement de niveau scolaire / filière d'un élève
 *   - `student_reset_temp_password` : Mot de passe temporaire pour un élève de sa classe
 *   - `export_class_csv`            : Export CSV sécurisé (UTF-8 BOM, anti-injection de formules)
 *
 * @package EduQuest\API
 */

declare(strict_types=1);

require __DIR__ . '/../includes/bootstrap.php';

eq_api_init();

$staff = eq_require_capability('teacher.panel');
$staffId = (int)$staff['id'];
$staffEmail = (string)$staff['email'];
$isAdmin = eq_is_admin($staff);

if (!eq_table_exists('classes_groupes') || !eq_table_exists('classes_membres')) {
    eq_fail('Tables de classes absentes. Demandez à l\'administrateur de lancer la migration SQL.', 503);
}

$in = eq_input();
$action = (string)($in['action'] ?? 'overview');

/**
 * Charge une classe et vérifie que le membre du personnel connecté en est propriétaire (ou admin).
 */
function eq_teacher_assert_class(array $staff, int $classeId): array
{
    if ($classeId <= 0) {
        eq_fail('Identifiant de classe invalide.', 400);
    }
    $cls = eq_query('SELECT * FROM classes_groupes WHERE id = ? LIMIT 1', [$classeId])->fetch();
    if (!$cls) {
        eq_fail('Classe introuvable.', 404);
    }
    if (!eq_is_admin($staff) && (int)($cls['prof_id'] ?? 0) !== (int)$staff['id']) {
        eq_fail('Accès refusé : cette classe appartient à un autre enseignant.', 403);
    }
    return $cls;
}

/**
 * Évalue l'état pédagogique synthétique d'un élève pour l'affichage des alertes.
 *
 * @return array{status: string, reasons: string[]}
 */
function eq_teacher_evaluate_student_alert(int $done, float $avgStars, ?string $lastLogin, int $inactiveDays = 7): array
{
    $reasons = [];
    $cutoff = strtotime("-{$inactiveDays} days");
    $lastTs = !empty($lastLogin) ? (int)strtotime($lastLogin) : 0;

    if ($lastTs <= 0) {
        $reasons[] = 'Jamais connecté';
    } elseif ($lastTs < $cutoff) {
        $daysAgo = max(1, (int)floor((time() - $lastTs) / 86400));
        $reasons[] = "Inactif depuis {$daysAgo} j";
    }
    if ($done === 0) {
        $reasons[] = 'Aucun niveau validé';
    } elseif ($avgStars > 0 && $avgStars < 1.8) {
        $reasons[] = 'Moyenne faible (' . number_format($avgStars, 1, ',', '') . ' ★)';
    }

    if ($done > 0 && $avgStars > 0 && $avgStars < 1.8) {
        $status = 'struggling';
    } elseif ($done === 0 || $lastTs <= 0 || $lastTs < $cutoff) {
        $status = 'attention';
    } else {
        $status = 'ok';
    }
    return ['status' => $status, 'reasons' => $reasons];
}

switch ($action) {

    case 'policy': {
        eq_json(['ok' => true, 'policy' => eq_teacher_policy_for_client($staff)]);
        break;
    }

    case 'overview': {
        $hasArchiveCol = eq_column_exists('classes_groupes', 'archivee');
        $clsWhere = $isAdmin ? '' : 'WHERE cg.prof_id = ?';
        $clsParams = $isAdmin ? [] : [$staffId];
        $orderSql = $hasArchiveCol ? 'ORDER BY cg.archivee ASC, cg.nom ASC' : 'ORDER BY cg.nom ASC';

        $classes = eq_query(
            "SELECT cg.*, j.username AS prof_nom,
                    (SELECT COUNT(*) FROM classes_membres cm WHERE cm.classe_id = cg.id) AS nb_eleves
             FROM classes_groupes cg
             LEFT JOIN joueurs j ON j.id = cg.prof_id
             {$clsWhere}
             {$orderSql}",
            $clsParams
        )->fetchAll();

        $activeClassIds = [];
        $archivedCount = 0;
        foreach ($classes as &$c) {
            $c['id'] = (int)$c['id'];
            $c['nb_eleves'] = (int)($c['nb_eleves'] ?? 0);
            $c['archivee'] = !empty($c['archivee']);
            $c['actif'] = !empty($c['actif']);
            if ($c['archivee']) {
                $archivedCount++;
            } else {
                $activeClassIds[] = $c['id'];
            }
        }
        unset($c);

        $students = [];
        $studentClassesMap = [];
        if ($activeClassIds) {
            $ph = implode(', ', array_fill(0, count($activeClassIds), '?'));
            $links = eq_query(
                "SELECT cm.joueur_id, cg.id AS classe_id, cg.nom AS classe_nom
                 FROM classes_membres cm
                 JOIN classes_groupes cg ON cg.id = cm.classe_id
                 WHERE cm.classe_id IN ({$ph})
                 ORDER BY cg.nom ASC",
                $activeClassIds
            )->fetchAll();
            foreach ($links as $lnk) {
                $jid = (int)$lnk['joueur_id'];
                $studentClassesMap[$jid][] = [
                    'id'  => (int)$lnk['classe_id'],
                    'nom' => (string)$lnk['classe_nom'],
                ];
            }

            try {
                $hasStreak = eq_column_exists('joueurs', 'streak');
                $hasMaxStreak = eq_column_exists('joueurs', 'max_streak');
                $stCols = ($hasStreak ? 'j.streak' : '0 AS streak') . ', ' . ($hasMaxStreak ? 'j.max_streak' : '0 AS max_streak');
                $students = eq_query(
                    "SELECT j.id, j.username, j.email, j.niveau, j.filiere, j.xp, j.coins, {$stCols}, j.derniere_cnx
                     FROM joueurs j
                     WHERE COALESCE(NULLIF(TRIM(j.role), ''), 'eleve') = 'eleve'
                       AND EXISTS (
                           SELECT 1 FROM classes_membres cm_f
                           WHERE cm_f.joueur_id = j.id AND cm_f.classe_id IN ({$ph})
                       )
                     ORDER BY j.username ASC",
                    $activeClassIds
                )->fetchAll();
                if ($students && eq_table_exists('progression')) {
                    $sIds = array_map(static fn(array $r): int => (int)$r['id'], $students);
                    $sPh = implode(', ', array_fill(0, count($sIds), '?'));
                    $progMap = [];
                    foreach (
                        eq_query(
                            "SELECT joueur_id,
                                    COALESCE(SUM(etoiles), 0) AS total_etoiles,
                                    COUNT(CASE WHEN etoiles > 0 THEN 1 END) AS niveaux_reussis,
                                    COUNT(CASE WHEN etoiles = 3 THEN 1 END) AS niveaux_parfaits
                             FROM progression
                             WHERE joueur_id IN ({$sPh})
                             GROUP BY joueur_id",
                            $sIds
                        )->fetchAll() as $pr
                    ) {
                        $progMap[(int)$pr['joueur_id']] = $pr;
                    }
                    foreach ($students as &$stRow) {
                        $pm = $progMap[(int)$stRow['id']] ?? null;
                        $stRow['total_etoiles'] = $pm ? (int)$pm['total_etoiles'] : 0;
                        $stRow['niveaux_reussis'] = $pm ? (int)$pm['niveaux_reussis'] : 0;
                        $stRow['niveaux_parfaits'] = $pm ? (int)$pm['niveaux_parfaits'] : 0;
                    }
                    unset($stRow);
                } else {
                    foreach ($students as &$stRow) {
                        $stRow['total_etoiles'] = 0;
                        $stRow['niveaux_reussis'] = 0;
                        $stRow['niveaux_parfaits'] = 0;
                    }
                    unset($stRow);
                }
            } catch (Throwable $e) {
                error_log('[EDUQUEST] teacher overview students: ' . $e->getMessage());
                $students = [];
            }
        }

        $totalStudents = count($students);
        $cut7 = strtotime('-7 days');
        $cut30 = strtotime('-30 days');
        $active7 = 0;
        $active30 = 0;
        $sumXp = 0;
        $sumStars = 0;
        $sumDone = 0;
        $alerts = [];

        foreach ($students as $s) {
            $jid = (int)$s['id'];
            $xp = (int)$s['xp'];
            $stars = (int)$s['total_etoiles'];
            $done = (int)$s['niveaux_reussis'];
            $avgStars = $done > 0 ? round($stars / $done, 2) : 0.0;
            $lastTs = !empty($s['derniere_cnx']) ? (int)strtotime((string)$s['derniere_cnx']) : 0;

            $sumXp += $xp;
            $sumStars += $stars;
            $sumDone += $done;
            if ($lastTs >= $cut7) {
                $active7++;
            }
            if ($lastTs >= $cut30) {
                $active30++;
            }

            $eval = eq_teacher_evaluate_student_alert($done, $avgStars, $s['derniere_cnx'] ?? null, 7);
            if ($eval['status'] !== 'ok') {
                $alerts[] = [
                    'id'        => $jid,
                    'username'  => (string)$s['username'],
                    'email'     => (string)$s['email'],
                    'niveau'    => (string)($s['niveau'] ?? ''),
                    'filiere'   => (string)($s['filiere'] ?? ''),
                    'xp'        => $xp,
                    'done'      => $done,
                    'avgStars'  => $avgStars,
                    'lastLogin' => $s['derniere_cnx'] ?? null,
                    'status'    => $eval['status'],
                    'reasons'   => $eval['reasons'],
                    'classes'   => $studentClassesMap[$jid] ?? [],
                ];
            }
        }

        usort($alerts, static function (array $a, array $b): int {
            $prioA = $a['status'] === 'struggling' ? 0 : 1;
            $prioB = $b['status'] === 'struggling' ? 0 : 1;
            if ($prioA !== $prioB) {
                return $prioA <=> $prioB;
            }
            return ($a['done'] <=> $b['done']) ?: strcmp($a['username'], $b['username']);
        });

        $openReports = 0;
        if ($activeClassIds && eq_table_exists('signalements_questions')) {
            $ph = implode(', ', array_fill(0, count($activeClassIds), '?'));
            $openReports = (int)eq_query(
                "SELECT COUNT(*)
                 FROM signalements_questions sq
                 WHERE sq.statut = 'ouvert'
                   AND sq.joueur_id IS NOT NULL
                   AND EXISTS (
                       SELECT 1 FROM classes_membres cm_r
                       WHERE cm_r.joueur_id = sq.joueur_id AND cm_r.classe_id IN ({$ph})
                   )",
                $activeClassIds
            )->fetchColumn();
        }

        $activeAssignments = 0;
        if ($activeClassIds && eq_table_exists('devoirs_missions')) {
            $ph = implode(', ', array_fill(0, count($activeClassIds), '?'));
            $activeAssignments = (int)eq_query(
                "SELECT COUNT(*) FROM devoirs_missions WHERE actif = 1 AND classe_id IN ({$ph})",
                $activeClassIds
            )->fetchColumn();
        }
        $sentMessages = 0;
        if ($activeClassIds && eq_table_exists('messages_prof')) {
            $ph = implode(', ', array_fill(0, count($activeClassIds), '?'));
            $sentMessages = (int)eq_query(
                "SELECT COUNT(*) FROM messages_prof WHERE classe_id IN ({$ph})",
                $activeClassIds
            )->fetchColumn();
        }

        eq_json([
            'ok'      => true,
            // Droits & limites réglés en admin : l'interface masque les fonctions désactivées
            'policy'  => eq_teacher_policy_for_client($staff),
            'kpis'    => [
                'activeClasses'     => count($activeClassIds),
                'archivedClasses'   => $archivedCount,
                'totalStudents'     => $totalStudents,
                'activeStudents7d'  => $active7,
                'activeStudents30d' => $active30,
                'avgXp'             => $totalStudents > 0 ? (int)round($sumXp / $totalStudents) : 0,
                'totalCompleted'    => $sumDone,
                'avgStars'          => $sumDone > 0 ? round($sumStars / $sumDone, 2) : 0.0,
                'alertsCount'       => count($alerts),
                'openReports'       => $openReports,
                'activeAssignments' => $activeAssignments,
                'sentMessages'      => $sentMessages,
            ],
            'classes' => $classes,
            'alerts'  => array_slice($alerts, 0, 40),
        ]);
        break;
    }

    case 'class_dashboard': {
        $classeId = (int)($in['classeId'] ?? 0);
        $cls = eq_teacher_assert_class($staff, $classeId);
        $filterNiveau = trim((string)($in['niveau'] ?? ''));
        if ($filterNiveau !== '' && !preg_match('/^[a-zA-Z0-9_-]{1,50}$/', $filterNiveau)) {
            $filterNiveau = '';
        }

        $hasStreakCol = eq_column_exists('joueurs', 'streak');
        $hasMaxStreakCol = eq_column_exists('joueurs', 'max_streak');
        $streakSelect = ($hasStreakCol ? 'j.streak' : '0 AS streak') . ', ' . ($hasMaxStreakCol ? 'j.max_streak' : '0 AS max_streak');
        $hasJoinedCol = eq_column_exists('classes_membres', 'rejoint_le');
        $joinedSelect = $hasJoinedCol ? 'cm.rejoint_le' : 'NULL AS rejoint_le';

        $membersRaw = eq_query(
            "SELECT j.id, j.username, j.email, j.role, j.niveau, j.filiere, j.xp, j.coins, {$streakSelect},
                    j.derniere_cnx, {$joinedSelect}
             FROM classes_membres cm
             JOIN joueurs j ON j.id = cm.joueur_id
             WHERE cm.classe_id = ?
             ORDER BY j.username ASC",
            [$classeId]
        )->fetchAll();

        $progByMember = [];
        if ($membersRaw && eq_table_exists('progression')) {
            try {
                $mIds = array_map(static fn(array $r): int => (int)$r['id'], $membersRaw);
                $mPh = implode(', ', array_fill(0, count($mIds), '?'));
                foreach (
                    eq_query(
                        "SELECT joueur_id,
                                COALESCE(SUM(etoiles), 0) AS total_etoiles,
                                COUNT(CASE WHEN etoiles > 0 THEN 1 END) AS niveaux_reussis,
                                COUNT(CASE WHEN etoiles = 3 THEN 1 END) AS niveaux_parfaits
                         FROM progression
                         WHERE joueur_id IN ({$mPh})
                         GROUP BY joueur_id",
                        $mIds
                    )->fetchAll() as $pr
                ) {
                    $progByMember[(int)$pr['joueur_id']] = $pr;
                }
            } catch (Throwable $e) {
                error_log('[EDUQUEST] teacher class_dashboard progression: ' . $e->getMessage());
            }
        }

        $members = [];
        $cut7 = strtotime('-7 days');
        $active7 = 0;
        $sumXp = 0;
        $sumStars = 0;
        $sumDone = 0;
        $strugglingCount = 0;
        $inactiveCount = 0;

        foreach ($membersRaw as $m) {
            $mid = (int)$m['id'];
            $pm = $progByMember[$mid] ?? null;
            $done = $pm ? (int)$pm['niveaux_reussis'] : 0;
            $stars = $pm ? (int)$pm['total_etoiles'] : 0;
            $perfect = $pm ? (int)$pm['niveaux_parfaits'] : 0;
            $xp = (int)($m['xp'] ?? 0);
            $avgStars = $done > 0 ? round($stars / $done, 2) : 0.0;
            $lastTs = !empty($m['derniere_cnx']) ? (int)strtotime((string)$m['derniere_cnx']) : 0;
            $roleNorm = eq_normalize_role($m['role'] ?? 'eleve');

            $sumXp += $xp;
            $sumStars += $stars;
            $sumDone += $done;
            if ($lastTs >= $cut7) {
                $active7++;
            } else {
                $inactiveCount++;
            }
            $eval = eq_teacher_evaluate_student_alert($done, $avgStars, $m['derniere_cnx'] ?? null, 7);
            if ($eval['status'] === 'struggling') {
                $strugglingCount++;
            }

            $members[] = [
                'id'              => $mid,
                'username'        => (string)$m['username'],
                'email'           => (string)$m['email'],
                'role'            => $roleNorm,
                'isStudent'       => $roleNorm === 'eleve',
                'niveau'          => (string)($m['niveau'] ?? ''),
                'filiere'         => (string)($m['filiere'] ?? ''),
                'xp'              => $xp,
                'coins'           => (int)($m['coins'] ?? 0),
                'streak'          => (int)($m['streak'] ?? 0),
                'maxStreak'       => (int)($m['max_streak'] ?? 0),
                'lastLogin'       => $m['derniere_cnx'] ?? null,
                'joinedAt'        => $m['rejoint_le'] ?? null,
                'totalStars'      => $stars,
                'completedLevels' => $done,
                'perfectLevels'   => $perfect,
                'avgStars'        => $avgStars,
                'status'          => $eval['status'],
                'reasons'         => $eval['reasons'],
            ];
        }

        // Matrice Élèves × Matières
        $progParams = [$classeId];
        $nivCond = '';
        if ($filterNiveau !== '') {
            $nivCond = ' AND p.niveau = ?';
            $progParams[] = $filterNiveau;
        }
        $matrixRows = [];
        try {
            $matrixRows = eq_query(
                "SELECT p.joueur_id, p.matiere,
                        COUNT(CASE WHEN p.etoiles > 0 THEN 1 END) AS valides,
                        ROUND(AVG(CASE WHEN p.etoiles > 0 THEN p.etoiles END), 2) AS moy_etoiles,
                        MAX(CASE WHEN p.etoiles > 0 THEN p.niveau_num ELSE 0 END) AS max_niv
                 FROM classes_membres cm
                 JOIN progression p ON p.joueur_id = cm.joueur_id
                 WHERE cm.classe_id = ?{$nivCond}
                 GROUP BY p.joueur_id, p.matiere",
                $progParams
            )->fetchAll();
        } catch (Throwable $e) {
            error_log('[EDUQUEST] teacher class_dashboard matrixRows: ' . $e->getMessage());
            $matrixRows = [];
        }

        $matrix = [];
        $subjectStats = [];
        foreach ($matrixRows as $mr) {
            $valides = (int)$mr['valides'];
            if ($valides <= 0) {
                continue;
            }
            $jid = (int)$mr['joueur_id'];
            $mat = (string)$mr['matiere'];
            $moy = (float)($mr['moy_etoiles'] ?? 0);
            $matrix[$jid][$mat] = [
                'completed' => $valides,
                'avgStars'  => round($moy, 2),
                'maxLevel'  => (int)$mr['max_niv'],
            ];
            if (!isset($subjectStats[$mat])) {
                $subjectStats[$mat] = ['matiere' => $mat, 'students' => 0, 'completed' => 0, 'starsWeighted' => 0.0];
            }
            $subjectStats[$mat]['students']++;
            $subjectStats[$mat]['completed'] += $valides;
            $subjectStats[$mat]['starsWeighted'] += ($moy * $valides);
        }

        $mainSub = (string)($cls['matiere_principale'] ?? '');
        if ($mainSub !== '' && !isset($subjectStats[$mainSub])) {
            $subjectStats[$mainSub] = ['matiere' => $mainSub, 'students' => 0, 'completed' => 0, 'starsWeighted' => 0.0];
        }

        $subjectsSummary = [];
        foreach ($subjectStats as $mat => $st) {
            $subjectsSummary[] = [
                'matiere'   => $mat,
                'isMain'    => ($mainSub !== '' && $mat === $mainSub),
                'students'  => $st['students'],
                'completed' => $st['completed'],
                'avgStars'  => $st['completed'] > 0 ? round($st['starsWeighted'] / $st['completed'], 2) : 0.0,
            ];
        }
        usort($subjectsSummary, static function (array $a, array $b): int {
            if ($a['isMain'] !== $b['isMain']) {
                return $a['isMain'] ? -1 : 1;
            }
            return ($b['completed'] <=> $a['completed']) ?: strcmp($a['matiere'], $b['matiere']);
        });

        // Questions SQL les plus ratées par les élèves de cette classe (tolérant aux schémas anciens)
        $hardQuestions = [];
        if (eq_table_exists('questions_historique') && eq_table_exists('questions_bank')) {
            try {
                $hasChap = eq_column_exists('questions_bank', 'chapitre');
                $hasDiff = eq_column_exists('questions_bank', 'difficulte');
                $chapSel = $hasChap ? 'MAX(q.chapitre) AS chapitre' : "'' AS chapitre";
                $diffSel = $hasDiff ? 'MAX(q.difficulte) AS difficulte' : '2 AS difficulte';
                $hardQuestions = eq_query(
                    "SELECT q.id, MAX(q.matiere) AS matiere, MAX(q.level) AS level, {$chapSel}, {$diffSel}, MAX(q.enonce) AS enonce,
                            COUNT(h.id) AS tentatives,
                            SUM(CASE WHEN h.correct = 1 THEN 1 ELSE 0 END) AS reussites,
                            ROUND(100 * SUM(CASE WHEN h.correct = 1 THEN 1 ELSE 0 END) / COUNT(h.id), 1) AS taux_reussite
                     FROM classes_membres cm
                     JOIN questions_historique h ON h.user_id = cm.joueur_id
                     JOIN questions_bank q ON q.id = h.question_id
                     WHERE cm.classe_id = ?
                     GROUP BY q.id
                     HAVING COUNT(h.id) >= 2
                     ORDER BY taux_reussite ASC, tentatives DESC
                     LIMIT 12",
                    [$classeId]
                )->fetchAll();
            } catch (Throwable $e) {
                error_log('[EDUQUEST] teacher class_dashboard hardQuestions: ' . $e->getMessage());
                $hardQuestions = [];
            }
        }

        $totalMembers = count($members);
        eq_json([
            'ok'            => true,
            'classe'        => [
                'id'                => (int)$cls['id'],
                'nom'               => (string)$cls['nom'],
                'code_invitation'   => (string)$cls['code_invitation'],
                'niveau_defaut'     => $cls['niveau_defaut'] ?? null,
                'filiere_defaut'    => $cls['filiere_defaut'] ?? null,
                'matiere_principale'=> $cls['matiere_principale'] ?? null,
                'description'       => $cls['description'] ?? null,
                'annee_scolaire'    => $cls['annee_scolaire'] ?? null,
                'actif'             => !empty($cls['actif']),
                'archivee'          => !empty($cls['archivee']),
            ],
            'kpis'          => [
                'totalStudents'   => $totalMembers,
                'active7d'        => $active7,
                'avgXp'           => $totalMembers > 0 ? (int)round($sumXp / $totalMembers) : 0,
                'totalCompleted'  => $sumDone,
                'avgStars'        => $sumDone > 0 ? round($sumStars / $sumDone, 2) : 0.0,
                'strugglingCount' => $strugglingCount,
                'inactiveCount'   => $inactiveCount,
            ],
            'members'       => $members,
            // V-04 : invitations par e-mail non encore acceptées (pseudo + statut, aucune donnée)
            'invitations'   => eq_class_pending_invitations($classeId),
            'subjects'      => $subjectsSummary,
            'matrix'        => (object)$matrix,
            'hardQuestions' => $hardQuestions,
        ]);
        break;
    }

    case 'student_detail': {
        $joueurId = (int)($in['joueurId'] ?? 0);
        $student = eq_assert_teacher_student_access($staff, $joueurId);
        $curNiv = (string)($student['niveau'] ?: '6eme');
        $inspectNiv = trim((string)($in['inspectNiveau'] ?? ''));
        if ($inspectNiv === '' || !preg_match('/^[a-zA-Z0-9_-]{1,50}$/', $inspectNiv)) {
            $inspectNiv = $curNiv;
        }

        // Classes communes avec ce professeur (ou toutes pour un admin)
        $clsSql = $isAdmin
            ? 'SELECT cg.id, cg.nom, cg.niveau_defaut, cg.filiere_defaut, cg.matiere_principale, cm.rejoint_le
               FROM classes_membres cm
               JOIN classes_groupes cg ON cg.id = cm.classe_id
               WHERE cm.joueur_id = ?
               ORDER BY cg.nom ASC'
            : 'SELECT cg.id, cg.nom, cg.niveau_defaut, cg.filiere_defaut, cg.matiere_principale, cm.rejoint_le
               FROM classes_membres cm
               JOIN classes_groupes cg ON cg.id = cm.classe_id
               WHERE cm.joueur_id = ? AND cg.prof_id = ?
               ORDER BY cg.nom ASC';
        $clsParams = $isAdmin ? [$joueurId] : [$joueurId, $staffId];
        $studentClasses = eq_query($clsSql, $clsParams)->fetchAll();

        // Progression par matière
        $progRows = eq_query(
            'SELECT matiere, niveau, niveau_num, etoiles, debloque, termine_le
             FROM progression
             WHERE joueur_id = ?
             ORDER BY matiere ASC, niveau_num ASC',
            [$joueurId]
        )->fetchAll();

        $storedNiveaux = [$curNiv => true];
        $bySubject = [];
        $totalDoneAll = 0;
        $totalStarsAll = 0;
        foreach ($progRows as $pr) {
            $niv = (string)$pr['niveau'];
            $mat = (string)$pr['matiere'];
            $num = (int)$pr['niveau_num'];
            $stars = (int)$pr['etoiles'];
            $unlocked = !empty($pr['debloque']);
            $storedNiveaux[$niv] = true;

            if ($stars > 0) {
                $totalDoneAll++;
                $totalStarsAll += $stars;
            }
            if ($niv !== $inspectNiv) {
                continue;
            }
            if (!isset($bySubject[$mat])) {
                $bySubject[$mat] = [
                    'matiere'         => $mat,
                    'completed'       => 0,
                    'maxUnlocked'     => 1,
                    'totalStars'      => 0,
                    'avgStars'        => 0.0,
                    'perfectCount'    => 0,
                    'lastCompletedAt' => null,
                ];
            }
            if ($unlocked && $num > $bySubject[$mat]['maxUnlocked']) {
                $bySubject[$mat]['maxUnlocked'] = $num;
            }
            if ($stars > 0) {
                $bySubject[$mat]['completed']++;
                $bySubject[$mat]['totalStars'] += $stars;
                if ($stars === 3) {
                    $bySubject[$mat]['perfectCount']++;
                }
                if (!empty($pr['termine_le']) && ($bySubject[$mat]['lastCompletedAt'] === null || $pr['termine_le'] > $bySubject[$mat]['lastCompletedAt'])) {
                    $bySubject[$mat]['lastCompletedAt'] = (string)$pr['termine_le'];
                }
            }
        }
        foreach ($bySubject as &$st) {
            $st['avgStars'] = $st['completed'] > 0 ? round($st['totalStars'] / $st['completed'], 2) : 0.0;
        }
        unset($st);

        // Données adaptatives & verrous de tentatives
        $dj = [];
        if (eq_table_exists('donnees_joueur')) {
            try {
                $djRows = eq_query('SELECT cle, valeur FROM donnees_joueur WHERE joueur_id = ?', [$joueurId])->fetchAll();
                foreach ($djRows as $dr) {
                    $dj[(string)$dr['cle']] = json_decode((string)$dr['valeur'], true);
                }
            } catch (Throwable $e) {
                error_log('[EDUQUEST] teacher student_detail donnees_joueur: ' . $e->getMessage());
            }
        }
        $adaptiveRaw = is_array($dj['adaptive'] ?? null) ? $dj['adaptive'] : [];
        $adaptiveBuckets = [];
        foreach ($adaptiveRaw as $bKey => $bVal) {
            if (!is_array($bVal)) {
                continue;
            }
            $tier = (string)($bVal['tier'] ?? 'standard');
            if (!in_array($tier, ['remediation', 'standard', 'approfondissement'], true)) {
                $tier = 'standard';
            }
            $recent = is_array($bVal['recentResults'] ?? null) ? $bVal['recentResults'] : [];
            $recentCount = count($recent);
            $recentOk = 0;
            foreach ($recent as $rv) {
                if ($rv) {
                    $recentOk++;
                }
            }
            $adaptiveBuckets[(string)$bKey] = [
                'tier'           => $tier,
                'streak'         => (int)($bVal['streak'] ?? 0),
                'recentCount'    => $recentCount,
                'recentAccuracy' => $recentCount > 0 ? (int)round(100 * $recentOk / $recentCount) : null,
            ];
        }
        $attemptsCount = is_array($dj['attempts'] ?? null) ? count($dj['attempts']) : 0;

        // Quêtes du jour
        $dailyQuests = null;
        if (eq_table_exists('quetes_journalieres')) {
            try {
                $qRow = eq_query(
                    'SELECT date_quete, quetes_json, bonus_reclame FROM quetes_journalieres WHERE joueur_id = ? ORDER BY date_quete DESC LIMIT 1',
                    [$joueurId]
                )->fetch();
                if ($qRow) {
                    $qParsed = json_decode((string)$qRow['quetes_json'], true);
                    $dailyQuests = [
                        'date'         => (string)$qRow['date_quete'],
                        'bonusClaimed' => !empty($qRow['bonus_reclame']),
                        'quests'       => is_array($qParsed['quests'] ?? null) ? $qParsed['quests'] : [],
                    ];
                }
            } catch (Throwable $e) {
                error_log('[EDUQUEST] teacher student_detail dailyQuests: ' . $e->getMessage());
            }
        }

        // Questions récemment ratées par cet élève
        $failedQuestions = [];
        if (eq_table_exists('questions_historique') && eq_table_exists('questions_bank')) {
            try {
                $hasChap = eq_column_exists('questions_bank', 'chapitre');
                $hasDiff = eq_column_exists('questions_bank', 'difficulte');
                $chapSel = $hasChap ? 'MAX(q.chapitre) AS chapitre' : "'' AS chapitre";
                $diffSel = $hasDiff ? 'MAX(q.difficulte) AS difficulte' : '2 AS difficulte';
                $failedQuestions = eq_query(
                    "SELECT q.id, MAX(q.matiere) AS matiere, MAX(q.level) AS level, {$chapSel}, {$diffSel}, MAX(q.enonce) AS enonce,
                            COUNT(h.id) AS echecs,
                            MAX(h.cree_le) AS dernier_echec
                     FROM questions_historique h
                     JOIN questions_bank q ON q.id = h.question_id
                     WHERE h.user_id = ? AND h.correct = 0
                     GROUP BY q.id
                     ORDER BY dernier_echec DESC, echecs DESC
                     LIMIT 15",
                    [$joueurId]
                )->fetchAll();
            } catch (Throwable $e) {
                error_log('[EDUQUEST] teacher student_detail failedQuestions: ' . $e->getMessage());
                $failedQuestions = [];
            }
        }

        // Notes pédagogiques privées (uniquement celles écrites par le membre du personnel courant)
        $notes = [];
        if (eq_table_exists('notes_enseignant')) {
            $notes = eq_query(
                'SELECT id, classe_id, contenu, cree_le, modifie_le
                 FROM notes_enseignant
                 WHERE prof_id = ? AND joueur_id = ?
                 ORDER BY modifie_le DESC, id DESC
                 LIMIT 50',
                [$staffId, $joueurId]
            )->fetchAll();
        }

        $avgAll = $totalDoneAll > 0 ? round($totalStarsAll / $totalDoneAll, 2) : 0.0;
        $eval = eq_teacher_evaluate_student_alert($totalDoneAll, $avgAll, $student['derniere_cnx'] ?? null, 7);

        eq_json([
            'ok'                => true,
            'student'           => [
                'id'                 => $joueurId,
                'username'           => (string)$student['username'],
                'email'              => (string)$student['email'],
                'niveau'             => $curNiv,
                'filiere'            => (string)($student['filiere'] ?? 'generale'),
                'xp'                 => (int)$student['xp'],
                'coins'              => (int)$student['coins'],
                'streak'             => (int)($student['streak'] ?? 0),
                'maxStreak'          => (int)($student['max_streak'] ?? 0),
                'createdAt'          => $student['cree_le'] ?? null,
                'lastLogin'          => $student['derniere_cnx'] ?? null,
                'mustChangePassword' => !empty($student['doit_changer_mdp']),
                'canResetPassword'   => $isAdmin || eq_teacher_trusts_student($staffId, $joueurId),
                'totalCompleted'     => $totalDoneAll,
                'totalStars'         => $totalStarsAll,
                'avgStars'           => $avgAll,
                'status'             => $eval['status'],
                'reasons'            => $eval['reasons'],
            ],
            'classes'           => $studentClasses,
            'inspectNiveau'     => $inspectNiv,
            'storedNiveaux'     => array_keys($storedNiveaux),
            'progressBySubject' => array_values($bySubject),
            'adaptiveBuckets'   => (object)$adaptiveBuckets,
            'attemptsCount'     => $attemptsCount,
            'dailyQuests'       => $dailyQuests,
            'failedQuestions'   => $failedQuestions,
            'notes'             => $notes,
        ]);
        break;
    }

    case 'student_help': {
        eq_require_capability('students.help');
        $joueurId = (int)($in['joueurId'] ?? 0);
        $student = eq_assert_teacher_student_access($staff, $joueurId);
        $helpType = (string)($in['helpType'] ?? '');
        $now = eq_now();

        switch ($helpType) {
            case 'set_adaptive_tier': {
                $matiere = strtolower(trim((string)($in['matiere'] ?? '')));
                $niveau = trim((string)($in['niveau'] ?? ($student['niveau'] ?: '6eme')));
                $tier = trim((string)($in['tier'] ?? ''));
                if (!preg_match('/^[a-zA-Z0-9_-]{1,60}$/', $matiere) || !preg_match('/^[a-zA-Z0-9_-]{1,50}$/', $niveau)) {
                    eq_fail('Matière ou niveau invalide.', 400);
                }
                if (!in_array($tier, ['remediation', 'standard', 'approfondissement'], true)) {
                    eq_fail('Palier adaptatif invalide.', 400);
                }
                $bKey = $matiere . '::' . $niveau;
                $adRaw = eq_query("SELECT valeur FROM donnees_joueur WHERE joueur_id = ? AND cle = 'adaptive'", [$joueurId])->fetchColumn();
                $adMap = is_string($adRaw) ? (json_decode($adRaw, true) ?: []) : [];
                if (!isset($adMap[$bKey]) || !is_array($adMap[$bKey])) {
                    $adMap[$bKey] = [
                        'tier'            => $tier,
                        'seenSignatures'  => [],
                        'recentQuestions' => [],
                        'recentResults'   => [],
                        'streak'          => 0,
                    ];
                } else {
                    $adMap[$bKey]['tier'] = $tier;
                }
                eq_upsert('donnees_joueur', [
                    'joueur_id'  => $joueurId,
                    'cle'        => 'adaptive',
                    'valeur'     => (string)json_encode($adMap, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES),
                    'modifie_le' => $now,
                ], ['joueur_id', 'cle']);
                eq_log_audit_event($staffEmail, 'teacher_set_tier', "Palier adaptatif {$bKey} → {$tier} pour {$student['email']}", 'joueurs:' . $joueurId);
                eq_json(['ok' => true, 'bucketKey' => $bKey, 'tier' => $tier]);
                break;
            }

            case 'clear_attempts': {
                eq_query("DELETE FROM donnees_joueur WHERE joueur_id = ? AND cle = 'attempts'", [$joueurId]);
                eq_log_audit_event($staffEmail, 'teacher_clear_attempts', "Levée des verrous 3★ pour {$student['email']}", 'joueurs:' . $joueurId);
                eq_json(['ok' => true]);
                break;
            }

            case 'reset_adaptive': {
                eq_query("DELETE FROM donnees_joueur WHERE joueur_id = ? AND cle = 'adaptive'", [$joueurId]);
                eq_log_audit_event($staffEmail, 'teacher_reset_adaptive', "Réinitialisation adaptative pour {$student['email']}", 'joueurs:' . $joueurId);
                eq_json(['ok' => true]);
                break;
            }

            case 'unlock_level': {
                eq_teacher_policy_require($staff, 'canUnlockLevels');
                $matiere = strtolower(trim((string)($in['matiere'] ?? '')));
                $niveau = trim((string)($in['niveau'] ?? ($student['niveau'] ?: '6eme')));
                $niveauNum = (int)($in['niveauNum'] ?? 0);
                if (!preg_match('/^[a-zA-Z0-9_-]{1,60}$/', $matiere) || !preg_match('/^[a-zA-Z0-9_-]{1,50}$/', $niveau)) {
                    eq_fail('Matière ou niveau invalide.', 400);
                }
                if ($niveauNum < 1 || $niveauNum > 100) {
                    eq_fail('Numéro de niveau invalide (1 à 100).', 400);
                }
                // Débloque tous les paliers jusqu'à $niveauNum sans écraser les étoiles déjà obtenues
                $pdo = eq_pdo();
                $pdo->beginTransaction();
                try {
                    for ($n = 1; $n <= $niveauNum; $n++) {
                        eq_query(
                            'INSERT INTO progression (joueur_id, matiere, niveau, niveau_num, etoiles, debloque, modifie_le)
                             VALUES (?, ?, ?, ?, 0, 1, ?)
                             ON DUPLICATE KEY UPDATE debloque = 1, modifie_le = VALUES(modifie_le)',
                            [$joueurId, $matiere, $niveau, $n, $now]
                        );
                    }
                    $pdo->commit();
                } catch (Throwable $e) {
                    if ($pdo->inTransaction()) {
                        $pdo->rollBack();
                    }
                    throw $e;
                }
                eq_log_audit_event($staffEmail, 'teacher_unlock_level', "Déblocage jusqu'au niveau {$niveauNum} ({$matiere}/{$niveau}) pour {$student['email']}", 'joueurs:' . $joueurId);
                eq_json(['ok' => true, 'matiere' => $matiere, 'niveau' => $niveau, 'unlockedUpTo' => $niveauNum]);
                break;
            }

            case 'encourage_bonus': {
                eq_teacher_policy_require($staff, 'canGiveBonus');
                $xpCap = eq_teacher_policy_cap($staff, 'maxBonusXp', 200);
                $coinsCap = eq_teacher_policy_cap($staff, 'maxBonusCoins', 100);
                $xpBonus = max(0, min($xpCap, (int)($in['xpBonus'] ?? 0)));
                $coinsBonus = max(0, min($coinsCap, (int)($in['coinsBonus'] ?? 0)));
                $motif = eq_str_sub(trim((string)($in['motif'] ?? 'Encouragement enseignant')), 0, 140);
                if ($xpBonus <= 0 && $coinsBonus <= 0) {
                    eq_fail("Indiquez un bonus XP (1–{$xpCap}) ou pièces (1–{$coinsCap}).", 400);
                }
                if (!$isAdmin && eq_counter_hit("eq_tch_bonus:{$staffId}:{$joueurId}", 86400) > 3) {
                    eq_fail('Limite atteinte : maximum 3 bonus d\'encouragement par élève et par 24 h.', 429);
                }
                eq_query(
                    'UPDATE joueurs SET xp = LEAST(5000000, xp + ?), coins = LEAST(5000000, coins + ?) WHERE id = ?',
                    [$xpBonus, $coinsBonus, $joueurId]
                );
                $updated = eq_query('SELECT xp, coins FROM joueurs WHERE id = ?', [$joueurId])->fetch();
                $newXpVal = (int)($updated['xp'] ?? 0);
                $newCoinsVal = (int)($updated['coins'] ?? 0);
                eq_upsert('parametres', [
                    'joueur_id'   => $joueurId,
                    'cle'         => 'dash_xp',
                    'valeur'      => (string)$newXpVal,
                    'type_valeur' => 'string',
                    'modifie_le'  => $now,
                ], ['joueur_id', 'cle']);
                eq_upsert('parametres', [
                    'joueur_id'   => $joueurId,
                    'cle'         => 'dash_coins',
                    'valeur'      => (string)$newCoinsVal,
                    'type_valeur' => 'string',
                    'modifie_le'  => $now,
                ], ['joueur_id', 'cle']);
                eq_sync_profil($joueurId);
                eq_log_audit_event(
                    $staffEmail,
                    'teacher_encourage_bonus',
                    "Bonus (+{$xpBonus} XP, +{$coinsBonus} pièces) accordé à {$student['email']} — {$motif}",
                    'joueurs:' . $joueurId
                );
                eq_json([
                    'ok'           => true,
                    'xp'           => (int)($updated['xp'] ?? 0),
                    'coins'        => (int)($updated['coins'] ?? 0),
                    // Montants réellement accordés (plafonnés par le réglage admin de l'Espace Enseignant)
                    'awardedXp'    => $xpBonus,
                    'awardedCoins' => $coinsBonus,
                ]);
                break;
            }

            default:
                eq_fail('Type de coup de pouce inconnu.', 400);
        }
        break;
    }

    case 'class_bulk_help': {
        eq_require_capability('students.help');
        $classeId = (int)($in['classeId'] ?? 0);
        $cls = eq_teacher_assert_class($staff, $classeId);
        $helpType = (string)($in['helpType'] ?? '');
        $now = eq_now();

        $rawIds = is_array($in['joueurIds'] ?? null) ? $in['joueurIds'] : [];
        $requestedIds = [];
        foreach ($rawIds as $rid) {
            $sid = (int)$rid;
            if ($sid > 0) {
                $requestedIds[$sid] = true;
            }
            if (count($requestedIds) >= 80) {
                break;
            }
        }

        if ($requestedIds) {
            $idList = array_keys($requestedIds);
            $ph = implode(', ', array_fill(0, count($idList), '?'));
            $targets = eq_query(
                "SELECT j.id, j.email, j.niveau
                 FROM classes_membres cm
                 JOIN joueurs j ON j.id = cm.joueur_id
                 WHERE cm.classe_id = ? AND j.role = 'eleve' AND j.id IN ({$ph})",
                array_merge([$classeId], $idList)
            )->fetchAll();
        } else {
            $targets = eq_query(
                "SELECT j.id, j.email, j.niveau
                 FROM classes_membres cm
                 JOIN joueurs j ON j.id = cm.joueur_id
                 WHERE cm.classe_id = ? AND j.role = 'eleve'
                 LIMIT 80",
                [$classeId]
            )->fetchAll();
        }

        if (!$targets) {
            eq_fail('Aucun élève ciblé dans cette classe.', 400);
        }

        $affected = 0;
        switch ($helpType) {
            case 'set_adaptive_tier': {
                $matiere = strtolower(trim((string)($in['matiere'] ?? '')));
                $tier = trim((string)($in['tier'] ?? ''));
                $niveauOverride = trim((string)($in['niveau'] ?? ($cls['niveau_defaut'] ?? '')));
                if (!preg_match('/^[a-zA-Z0-9_-]{1,60}$/', $matiere)) {
                    eq_fail('Matière invalide.', 400);
                }
                if ($niveauOverride !== '' && !preg_match('/^[a-zA-Z0-9_-]{1,50}$/', $niveauOverride)) {
                    $niveauOverride = '';
                }
                if (!in_array($tier, ['remediation', 'standard', 'approfondissement'], true)) {
                    eq_fail('Palier adaptatif invalide.', 400);
                }
                foreach ($targets as $stu) {
                    $sid = (int)$stu['id'];
                    $niv = $niveauOverride !== '' ? $niveauOverride : ((string)($stu['niveau'] ?: '6eme'));
                    $bKey = $matiere . '::' . $niv;
                    $adRaw = eq_query("SELECT valeur FROM donnees_joueur WHERE joueur_id = ? AND cle = 'adaptive'", [$sid])->fetchColumn();
                    $adMap = is_string($adRaw) ? (json_decode($adRaw, true) ?: []) : [];
                    if (!isset($adMap[$bKey]) || !is_array($adMap[$bKey])) {
                        $adMap[$bKey] = [
                            'tier'            => $tier,
                            'seenSignatures'  => [],
                            'recentQuestions' => [],
                            'recentResults'   => [],
                            'streak'          => 0,
                        ];
                    } else {
                        $adMap[$bKey]['tier'] = $tier;
                    }
                    eq_upsert('donnees_joueur', [
                        'joueur_id'  => $sid,
                        'cle'        => 'adaptive',
                        'valeur'     => (string)json_encode($adMap, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES),
                        'modifie_le' => $now,
                    ], ['joueur_id', 'cle']);
                    $affected++;
                }
                eq_log_audit_event($staffEmail, 'teacher_bulk_set_tier', "Palier {$matiere} → {$tier} appliqué à {$affected} élève(s) de « {$cls['nom']} »", 'classes_groupes:' . $classeId);
                eq_json(['ok' => true, 'affected' => $affected, 'tier' => $tier]);
                break;
            }

            case 'unlock_level': {
                eq_teacher_policy_require($staff, 'canUnlockLevels');
                $matiere = strtolower(trim((string)($in['matiere'] ?? '')));
                $niveauOverride = trim((string)($in['niveau'] ?? ($cls['niveau_defaut'] ?? '')));
                $niveauNum = (int)($in['niveauNum'] ?? 0);
                if (!preg_match('/^[a-zA-Z0-9_-]{1,60}$/', $matiere)) {
                    eq_fail('Matière invalide.', 400);
                }
                if ($niveauOverride !== '' && !preg_match('/^[a-zA-Z0-9_-]{1,50}$/', $niveauOverride)) {
                    $niveauOverride = '';
                }
                if ($niveauNum < 1 || $niveauNum > 100) {
                    eq_fail('Numéro de niveau invalide (1 à 100).', 400);
                }
                $pdo = eq_pdo();
                $pdo->beginTransaction();
                try {
                    foreach ($targets as $stu) {
                        $sid = (int)$stu['id'];
                        $niv = $niveauOverride !== '' ? $niveauOverride : ((string)($stu['niveau'] ?: '6eme'));
                        for ($n = 1; $n <= $niveauNum; $n++) {
                            eq_query(
                                'INSERT INTO progression (joueur_id, matiere, niveau, niveau_num, etoiles, debloque, modifie_le)
                                 VALUES (?, ?, ?, ?, 0, 1, ?)
                                 ON DUPLICATE KEY UPDATE debloque = 1, modifie_le = VALUES(modifie_le)',
                                [$sid, $matiere, $niv, $n, $now]
                            );
                        }
                        $affected++;
                    }
                    $pdo->commit();
                } catch (Throwable $e) {
                    if ($pdo->inTransaction()) {
                        $pdo->rollBack();
                    }
                    throw $e;
                }
                eq_log_audit_event($staffEmail, 'teacher_bulk_unlock', "Déblocage jusqu'au niveau {$niveauNum} ({$matiere}) pour {$affected} élève(s) de « {$cls['nom']} »", 'classes_groupes:' . $classeId);
                eq_json(['ok' => true, 'affected' => $affected, 'unlockedUpTo' => $niveauNum]);
                break;
            }

            case 'encourage_bonus': {
                eq_teacher_policy_require($staff, 'canGiveBonus');
                // Bonus collectif : 3/4 du plafond individuel fixé en admin (150 XP / 75 pièces au maximum)
                $xpCap = min(150, intdiv(eq_teacher_policy_cap($staff, 'maxBonusXp', 200) * 3, 4));
                $coinsCap = min(75, intdiv(eq_teacher_policy_cap($staff, 'maxBonusCoins', 100) * 3, 4));
                $xpBonus = max(0, min($xpCap, (int)($in['xpBonus'] ?? 0)));
                $coinsBonus = max(0, min($coinsCap, (int)($in['coinsBonus'] ?? 0)));
                $motif = eq_str_sub(trim((string)($in['motif'] ?? 'Bonus collectif enseignant')), 0, 140);
                if ($xpBonus <= 0 && $coinsBonus <= 0) {
                    eq_fail("Indiquez un bonus XP (1–{$xpCap}) ou pièces (1–{$coinsCap}).", 400);
                }
                if (!$isAdmin && eq_counter_hit("eq_tch_bulk_bonus:{$staffId}:{$classeId}", 86400) > 2) {
                    eq_fail('Limite atteinte : maximum 2 bonus collectifs par classe et par 24 h.', 429);
                }
                foreach ($targets as $stu) {
                    $sid = (int)$stu['id'];
                    eq_query(
                        'UPDATE joueurs SET xp = LEAST(5000000, xp + ?), coins = LEAST(5000000, coins + ?) WHERE id = ?',
                        [$xpBonus, $coinsBonus, $sid]
                    );
                    $updated = eq_query('SELECT xp, coins FROM joueurs WHERE id = ?', [$sid])->fetch();
                    eq_upsert('parametres', [
                        'joueur_id'   => $sid,
                        'cle'         => 'dash_xp',
                        'valeur'      => (string)(int)($updated['xp'] ?? 0),
                        'type_valeur' => 'string',
                        'modifie_le'  => $now,
                    ], ['joueur_id', 'cle']);
                    eq_upsert('parametres', [
                        'joueur_id'   => $sid,
                        'cle'         => 'dash_coins',
                        'valeur'      => (string)(int)($updated['coins'] ?? 0),
                        'type_valeur' => 'string',
                        'modifie_le'  => $now,
                    ], ['joueur_id', 'cle']);
                    eq_sync_profil($sid);
                    $affected++;
                }
                eq_log_audit_event($staffEmail, 'teacher_bulk_bonus', "Bonus collectif (+{$xpBonus} XP, +{$coinsBonus} pièces) accordé à {$affected} élève(s) de « {$cls['nom']} » — {$motif}", 'classes_groupes:' . $classeId);
                eq_json(['ok' => true, 'affected' => $affected]);
                break;
            }

            default:
                eq_fail('Type d\'action collective inconnu.', 400);
        }
        break;
    }

    case 'note_save': {
        if (!eq_table_exists('notes_enseignant')) {
            eq_fail('Table notes_enseignant absente. Exécutez la migration SQL.', 503);
        }
        $joueurId = (int)($in['joueurId'] ?? 0);
        $student = eq_assert_teacher_student_access($staff, $joueurId);
        $noteId = (int)($in['noteId'] ?? 0);
        $classeId = isset($in['classeId']) && (int)$in['classeId'] > 0 ? (int)$in['classeId'] : null;
        if ($classeId !== null) {
            eq_teacher_assert_class($staff, $classeId);
        }
        $contenu = eq_str_sub(trim((string)($in['contenu'] ?? '')), 0, 2000);
        if ($contenu === '') {
            eq_fail('Le contenu de la note ne peut pas être vide.', 400);
        }
        $now = eq_now();
        if ($noteId > 0) {
            $own = eq_query('SELECT id FROM notes_enseignant WHERE id = ? AND prof_id = ? AND joueur_id = ?', [$noteId, $staffId, $joueurId])->fetchColumn();
            if (!$own) {
                eq_fail('Note introuvable ou non autorisée.', 404);
            }
            eq_query(
                'UPDATE notes_enseignant SET contenu = ?, classe_id = ?, modifie_le = ? WHERE id = ? AND prof_id = ?',
                [$contenu, $classeId, $now, $noteId, $staffId]
            );
            $savedId = $noteId;
        } else {
            eq_query(
                'INSERT INTO notes_enseignant (prof_id, joueur_id, classe_id, contenu, cree_le, modifie_le) VALUES (?, ?, ?, ?, ?, ?)',
                [$staffId, $joueurId, $classeId, $contenu, $now, $now]
            );
            $savedId = (int)eq_pdo()->lastInsertId();
        }
        eq_log_audit_event($staffEmail, 'teacher_note_saved', "Note pédagogique enregistrée pour {$student['email']}", 'notes_enseignant:' . $savedId);
        eq_json(['ok' => true, 'id' => $savedId, 'modifie_le' => $now]);
        break;
    }

    case 'note_delete': {
        if (!eq_table_exists('notes_enseignant')) {
            eq_fail('Table notes_enseignant absente.', 503);
        }
        $noteId = (int)($in['noteId'] ?? 0);
        if ($noteId <= 0) {
            eq_fail('Identifiant de note invalide.', 400);
        }
        $row = eq_query('SELECT id, joueur_id FROM notes_enseignant WHERE id = ? AND prof_id = ?', [$noteId, $staffId])->fetch();
        if (!$row) {
            eq_fail('Note introuvable ou non autorisée.', 404);
        }
        eq_query('DELETE FROM notes_enseignant WHERE id = ? AND prof_id = ?', [$noteId, $staffId]);
        eq_json(['ok' => true, 'id' => $noteId]);
        break;
    }

    case 'create_student': {
        eq_require_capability('classes.manage');
        eq_teacher_policy_require($staff, 'canCreateStudentAccounts');
        $classeId = (int)($in['classeId'] ?? 0);
        $cls = eq_teacher_assert_class($staff, $classeId);
        if (!$isAdmin && eq_counter_hit('eq_tch_create_stu:' . $staffId, 3600) > 40) {
            eq_fail('Limite atteinte : maximum 40 comptes élèves créés par heure.', 429);
        }
        $username = eq_clean_username((string)($in['username'] ?? ''));
        $email = eq_normalize_email((string)($in['email'] ?? ''));
        if ($username === '' || eq_str_len($username) < 2 || eq_str_len($username) > 100) {
            eq_fail('Saisissez un prénom / pseudo valide (2 à 100 caractères).', 400);
        }
        // E-mail facultatif : sans adresse, on génère un identifiant de connexion interne sur le
        // domaine réservé « .invalid » (RFC 2606). L'enseignant n'a donc plus besoin de saisir
        // l'adresse personnelle d'un élève, ce qui évite aussi de « réserver » l'e-mail d'un tiers.
        $generatedLogin = false;
        if ($email === '') {
            $base = strtolower((string)preg_replace('/[^a-z0-9]+/i', '.', (function_exists('iconv') ? (string)@iconv('UTF-8', 'ASCII//TRANSLIT//IGNORE', $username) : $username)));
            $base = trim(substr($base, 0, 30), '.') ?: 'eleve';
            for ($try = 0; $try < 6; $try++) {
                $candidate = $base . '.' . random_int(1000, 9999) . '@eleves.eduquest.invalid';
                if (!eq_query('SELECT 1 FROM joueurs WHERE email = ?', [$candidate])->fetchColumn()) {
                    $email = $candidate;
                    break;
                }
            }
            if ($email === '') {
                eq_fail('Impossible de générer un identifiant unique. Réessayez.', 503);
            }
            $generatedLogin = true;
        } else {
            if (!filter_var($email, FILTER_VALIDATE_EMAIL) || strlen($email) > 191) {
                eq_fail('Saisissez une adresse e-mail valide pour cet élève (ou laissez le champ vide).', 400);
            }
            eq_teacher_consume_email_lookups($staff, 1);
        }
        $alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789';
        $tempPw = 'Eq';
        for ($i = 0; $i < 8; $i++) {
            $tempPw .= $alphabet[random_int(0, strlen($alphabet) - 1)];
        }
        $tempPw .= (string)random_int(10, 99);

        $created = eq_create_account($email, $username, $tempPw, 'eleve');
        if (is_string($created)) {
            if (str_contains($created, 'déjà utilisé')) {
                eq_fail('Un compte existe déjà avec cette adresse : demandez à l\'élève de rejoindre la classe avec son code, ou laissez le champ e-mail vide pour créer un identifiant.', 409);
            }
            eq_fail($created, 409);
        }
        $newId = (int)$created;
        $nowCr = eq_now();
        if (eq_column_exists('joueurs', 'doit_changer_mdp')) {
            eq_query('UPDATE joueurs SET doit_changer_mdp = 1 WHERE id = ?', [$newId]);
        }
        eq_temp_password_set_expiry($newId); // V-19 : mot de passe temporaire limité dans le temps
        if (!empty($cls['niveau_defaut'])) {
            $nivDef = (string)$cls['niveau_defaut'];
            eq_query('UPDATE joueurs SET niveau = ? WHERE id = ?', [$nivDef, $newId]);
            eq_upsert('parametres', [
                'joueur_id'   => $newId,
                'cle'         => 'niveau_actuel',
                'valeur'      => $nivDef,
                'type_valeur' => 'string',
                'modifie_le'  => $nowCr,
            ], ['joueur_id', 'cle']);
        }
        if (!empty($cls['filiere_defaut'])) {
            $filDef = (string)$cls['filiere_defaut'];
            eq_query('UPDATE joueurs SET filiere = ? WHERE id = ?', [$filDef, $newId]);
            eq_upsert('parametres', [
                'joueur_id'   => $newId,
                'cle'         => 'filiere_actuelle',
                'valeur'      => $filDef,
                'type_valeur' => 'string',
                'modifie_le'  => $nowCr,
            ], ['joueur_id', 'cle']);
        }
        eq_class_member_add($classeId, $newId, false, $nowCr);
        eq_sync_profil($newId);
        eq_log_audit_event($staffEmail, 'teacher_create_student', "Création compte élève {$email} dans classe « {$cls['nom']} »", 'joueurs:' . $newId);
        eq_json([
            'ok'           => true,
            'student'      => [
                'id'       => $newId,
                'username' => $username,
                'email'    => $email,
                'niveau'   => $cls['niveau_defaut'] ?? '6eme',
                'filiere'  => $cls['filiere_defaut'] ?? 'generale',
            ],
            'tempPassword' => $tempPw,
            'generatedLogin' => $generatedLogin,
        ]);
        break;
    }

    case 'student_update_level': {
        eq_require_capability('students.help');
        $joueurId = (int)($in['joueurId'] ?? 0);
        $student = eq_assert_teacher_student_access($staff, $joueurId);
        $niveau = trim((string)($in['niveau'] ?? ''));
        $filiere = strtolower(trim((string)($in['filiere'] ?? '')));
        if ($niveau === '' || !preg_match('/^[a-zA-Z0-9_-]{1,50}$/', $niveau)) {
            eq_fail('Niveau scolaire invalide.', 400);
        }
        if ($filiere !== '' && !preg_match('/^[a-zA-Z0-9_-]{1,50}$/', $filiere)) {
            $filiere = '';
        }
        $nowUpd = eq_now();
        eq_query('UPDATE joueurs SET niveau = ?, filiere = ? WHERE id = ?', [$niveau, $filiere !== '' ? $filiere : ($student['filiere'] ?? 'generale'), $joueurId]);
        eq_upsert('parametres', [
            'joueur_id'   => $joueurId,
            'cle'         => 'niveau_actuel',
            'valeur'      => $niveau,
            'type_valeur' => 'string',
            'modifie_le'  => $nowUpd,
        ], ['joueur_id', 'cle']);
        if ($filiere !== '') {
            eq_upsert('parametres', [
                'joueur_id'   => $joueurId,
                'cle'         => 'filiere_actuelle',
                'valeur'      => $filiere,
                'type_valeur' => 'string',
                'modifie_le'  => $nowUpd,
            ], ['joueur_id', 'cle']);
        }
        eq_sync_profil($joueurId);
        eq_log_audit_event($staffEmail, 'teacher_update_student_level', "Niveau élève {$student['email']} → {$niveau}" . ($filiere !== '' ? " ({$filiere})" : ''), 'joueurs:' . $joueurId);
        eq_json(['ok' => true, 'niveau' => $niveau, 'filiere' => $filiere]);
        break;
    }

    case 'student_reset_temp_password': {
        eq_require_capability('students.help');
        eq_teacher_policy_require($staff, 'canResetStudentPasswords');
        $joueurId = (int)($in['joueurId'] ?? 0);
        $student = eq_assert_teacher_student_access($staff, $joueurId);
        // SÉCURITÉ : un élève ajouté par simple e-mail (sans code ni création par l'enseignant)
        // ne peut pas voir son mot de passe réinitialisé par l'enseignant (prise de contrôle de compte).
        if (!$isAdmin && !eq_teacher_trusts_student($staffId, $joueurId)) {
            eq_fail('Cet élève a été ajouté par e-mail : seul un administrateur peut réinitialiser son mot de passe. Il peut aussi rejoindre la classe avec son code.', 403);
        }
        if (!$isAdmin && eq_counter_hit('eq_tch_pwreset:' . $staffId, 3600) > 15) {
            eq_fail('Trop de réinitialisations de mot de passe cette heure-ci. Réessayez plus tard.', 429);
        }
        $alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789';
        $temp = 'Eq';
        for ($i = 0; $i < 8; $i++) {
            $temp .= $alphabet[random_int(0, strlen($alphabet) - 1)];
        }
        $temp .= (string)random_int(10, 99);
        $hash = password_hash($temp, PASSWORD_DEFAULT);

        if (eq_column_exists('joueurs', 'doit_changer_mdp')) {
            eq_query('UPDATE joueurs SET password_hash = ?, doit_changer_mdp = 1 WHERE id = ?', [$hash, $joueurId]);
        } else {
            eq_query('UPDATE joueurs SET password_hash = ? WHERE id = ?', [$hash, $joueurId]);
        }
        eq_temp_password_set_expiry($joueurId); // V-19 : mot de passe temporaire limité dans le temps
        eq_revoke_all_devices($joueurId);       // V-06 : jetons « rester connecté » de l'élève révoqués
        eq_log_audit_event($staffEmail, 'teacher_temp_password', 'Mot de passe temporaire généré pour l\'élève ' . $student['email'], 'joueurs:' . $joueurId);
        eq_json([
            'ok'           => true,
            'tempPassword' => $temp,
            'username'     => (string)$student['username'],
            'email'        => (string)$student['email'],
        ]);
        break;
    }

    case 'export_class_csv': {
        eq_teacher_policy_require($staff, 'canExportCsv');
        $classeId = (int)($in['classeId'] ?? 0);
        $cls = eq_teacher_assert_class($staff, $classeId);

        $rows = eq_query(
            "SELECT j.id, j.username, j.email, j.niveau, j.filiere, j.xp, j.coins, j.streak, j.derniere_cnx, cm.rejoint_le,
                    COALESCE(SUM(p.etoiles), 0) AS total_etoiles,
                    COUNT(CASE WHEN p.etoiles > 0 THEN 1 END) AS niveaux_reussis,
                    COUNT(CASE WHEN p.etoiles = 3 THEN 1 END) AS niveaux_parfaits
             FROM classes_membres cm
             JOIN joueurs j ON j.id = cm.joueur_id
             LEFT JOIN progression p ON p.joueur_id = j.id
             WHERE cm.classe_id = ? AND j.role = 'eleve'
             GROUP BY j.id, j.username, j.email, j.niveau, j.filiere, j.xp, j.coins, j.streak, j.derniere_cnx, cm.rejoint_le
             ORDER BY j.username ASC",
            [$classeId]
        )->fetchAll();

        // V-33 : l'export d'un enseignant ne contient pas l'e-mail des élèves (pseudo + identifiant interne) ; l'admin le garde
        $csvShowEmail = eq_is_admin($staff);
        $lines = ["\xEF\xBB\xBF" . 'classe;pseudo;' . ($csvShowEmail ? 'email' : 'identifiant') . ';niveau;filiere;xp;pieces;serie;niveaux_reussis;niveaux_3_etoiles;total_etoiles;moyenne_etoiles;statut_suivi;rejoint_le;derniere_connexion'];
        foreach ($rows as $r) {
            $done = (int)$r['niveaux_reussis'];
            $stars = (int)$r['total_etoiles'];
            $avg = $done > 0 ? round($stars / $done, 2) : 0.0;
            $eval = eq_teacher_evaluate_student_alert($done, $avg, $r['derniere_cnx'] ?? null, 7);
            $statusLabel = $eval['status'] === 'struggling'
                ? 'A accompagner'
                : ($eval['status'] === 'attention' ? 'Inactif / A suivre' : 'En progression');

            $lines[] = implode(';', [
                eq_csv_cell((string)$cls['nom']),
                eq_csv_cell((string)$r['username']),
                eq_csv_cell($csvShowEmail ? (string)$r['email'] : 'eleve#' . (int)$r['id']),
                eq_csv_cell((string)($r['niveau'] ?? '')),
                eq_csv_cell((string)($r['filiere'] ?? '')),
                (int)$r['xp'],
                (int)$r['coins'],
                (int)$r['streak'],
                $done,
                (int)$r['niveaux_parfaits'],
                $stars,
                eq_csv_cell($done > 0 ? number_format($avg, 2, ',', '') : '0'),
                eq_csv_cell($statusLabel),
                eq_csv_cell((string)($r['rejoint_le'] ?? '')),
                eq_csv_cell((string)($r['derniere_cnx'] ?? '')),
            ]);
        }

        $slug = strtolower((string)preg_replace('/[^a-zA-Z0-9_-]+/', '-', (string)$cls['nom']));
        $slug = trim($slug, '-') ?: ('classe-' . $classeId);
        eq_log_audit_event($staffEmail, 'teacher_export_csv', "Export CSV classe « {$cls['nom']} » (" . count($rows) . ' élèves)', 'classes_groupes:' . $classeId);
        eq_json([
            'ok'       => true,
            'filename' => "eduquest-{$slug}-" . date('Ymd-His') . '.csv',
            'csv'      => implode("\r\n", $lines),
            'count'    => count($rows),
        ]);
        break;
    }

    default:
        eq_fail('Action inconnue.', 400);
}
