<?php
/**
 * API/ASSIGNMENTS.PHP — EDUQUEST v3.4.0 — Missions & Devoirs ciblés (Prof ⇄ Élève)
 *
 * Sécurité & Cloisonnement strict :
 *   - POST JSON + jeton CSRF obligatoire (`eq_api_init()`).
 *   - Actions enseignant (`list`, `create`, `update`, `delete`, `progress`) :
 *     réservées à `teacher.panel`, cloisonnées aux classes dont `prof_id = $staff['id']`
 *     (ou superviseur `admin`) et aux seuls élèves inscrits dans la classe cible.
 *   - Actions élève (`my_assignments`, `claim_reward`) :
 *     calculent la progression réelle côté serveur depuis la table `progression`
 *     (aucune confiance accordée au client) et créditent la récompense une seule fois
 *     en transaction atomique (`FOR UPDATE`).
 *
 * @package EduQuest\API
 */

declare(strict_types=1);

require __DIR__ . '/../includes/bootstrap.php';

eq_api_init();

$user = eq_current_user();
if (!$user) {
    eq_fail('Authentification requise.', 401);
}

$in = eq_input();
$action = (string)($in['action'] ?? '');

$studentActions = ['my_assignments', 'claim_reward'];
$tablesReady = eq_table_exists('devoirs_missions')
    && eq_table_exists('devoirs_suivi')
    && eq_table_exists('classes_groupes')
    && eq_table_exists('classes_membres');

if (!$tablesReady) {
    if (in_array($action, $studentActions, true)) {
        eq_json(['ok' => true, 'assignments' => [], 'migrated' => false]);
    }
    eq_fail('Tables Missions & Devoirs absentes. Lancez la migration SQL (`php outils/migrate.php` ou Admin → Système & SQL).', 503);
}

/**
 * Charge une classe et vérifie que l'enseignant connecté en est propriétaire (ou admin).
 */
function eq_asgn_assert_class(array $staff, int $classeId): array
{
    if ($classeId <= 0) {
        eq_fail('Veuillez sélectionner une classe.', 400);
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
 * Résout le catalogue { id => nom } des matières pour accepter à la fois l'ID (`maths`)
 * et le libellé (`Mathématiques`) stockés dans `progression.matiere`.
 *
 * @return array<string, string>
 */
function eq_asgn_subject_names(): array
{
    static $map = null;
    if ($map !== null) {
        return $map;
    }
    $map = [];
    if (eq_table_exists('matieres_config')) {
        foreach (eq_query('SELECT id, nom FROM matieres_config')->fetchAll() as $r) {
            $id = strtolower(trim((string)$r['id']));
            if ($id !== '') {
                $map[$id] = trim((string)$r['nom']);
            }
        }
    }
    return $map;
}

/**
 * Normalise une date d'échéance saisie par l'enseignant (`YYYY-MM-DD` ou `YYYY-MM-DDTHH:MM`).
 */
function eq_asgn_parse_due_date(mixed $raw): ?string
{
    $s = trim((string)($raw ?? ''));
    if ($s === '') {
        return null;
    }
    if (preg_match('/^\d{4}-\d{2}-\d{2}$/', $s)) {
        $ts = strtotime($s . ' 23:59:59');
        return $ts !== false ? date('Y-m-d H:i:s', $ts) : null;
    }
    $sNorm = str_replace('T', ' ', $s);
    $ts = strtotime($sNorm);
    if ($ts === false) {
        eq_fail('Format de date d\'échéance invalide.', 400);
    }
    return date('Y-m-d H:i:s', $ts);
}

/**
 * Calcule la progression réelle d'un élève sur un devoir à partir de ses lignes `progression`.
 *
 * @param array<int, array<string, mixed>> $studentProgRows Lignes `progression` de l'élève
 * @return array{current: int, target: int, pct: int, statut: string}
 */
function eq_asgn_evaluate(array $devoir, array $studentProgRows, ?string $fallbackNiveau = null): array
{
    $matId = strtolower(trim((string)($devoir['matiere'] ?? '')));
    $names = eq_asgn_subject_names();
    $matNomLower = isset($names[$matId])
        ? (function_exists('mb_strtolower') ? mb_strtolower($names[$matId], 'UTF-8') : strtolower($names[$matId]))
        : '';

    $targetNiv = trim((string)($devoir['niveau'] ?? ''));
    if ($targetNiv === '' && $fallbackNiveau !== null && $fallbackNiveau !== '') {
        $targetNiv = trim($fallbackNiveau);
    }

    // Déduplique par (niveau, niveau_num) en conservant le meilleur nombre d'étoiles
    $bestStarsByLevel = [];
    foreach ($studentProgRows as $pr) {
        $pMatRaw = trim((string)($pr['matiere'] ?? ''));
        $pMatLow = function_exists('mb_strtolower') ? mb_strtolower($pMatRaw, 'UTF-8') : strtolower($pMatRaw);
        if ($pMatLow !== $matId && ($matNomLower === '' || $pMatLow !== $matNomLower)) {
            continue;
        }
        $pNiv = trim((string)($pr['niveau'] ?? ''));
        if ($targetNiv !== '' && $pNiv !== $targetNiv) {
            continue;
        }
        $num = (int)($pr['niveau_num'] ?? 0);
        $stars = (int)($pr['etoiles'] ?? 0);
        if ($num <= 0) {
            continue;
        }
        $key = $pNiv . '#' . $num;
        if (!isset($bestStarsByLevel[$key]) || $stars > $bestStarsByLevel[$key]['stars']) {
            $bestStarsByLevel[$key] = ['num' => $num, 'stars' => $stars];
        }
    }

    $type = (string)($devoir['objectif_type'] ?? 'levels_count');
    $target = max(1, (int)($devoir['objectif_cible'] ?? 1));
    $current = 0;

    foreach ($bestStarsByLevel as $entry) {
        $st = $entry['stars'];
        if ($st <= 0) {
            continue;
        }
        switch ($type) {
            case 'reach_level':
                if ($entry['num'] > $current) {
                    $current = $entry['num'];
                }
                break;
            case 'stars_count':
                $current += $st;
                break;
            case 'quiz_perfect':
                if ($st >= 3) {
                    $current++;
                }
                break;
            case 'levels_count':
            default:
                $current++;
                break;
        }
    }

    $pct = (int)min(100, round(($current / $target) * 100));
    if ($current >= $target) {
        $statut = 'termine';
    } elseif ($current > 0) {
        $statut = 'en_cours';
    } else {
        $statut = 'a_faire';
    }

    return [
        'current' => $current,
        'target'  => $target,
        'pct'     => $pct,
        'statut'  => $statut,
    ];
}

/**
 * Synchronise la ligne `devoirs_suivi` d'un élève sans jamais régresser un devoir déjà terminé.
 *
 * @return array{current: int, target: int, pct: int, statut: string, termineLe: ?string, claimed: bool}
 */
function eq_asgn_sync_row(int $devoirId, int $joueurId, array $eval, ?array $existing, string $now): array
{
    $wasDone = $existing && (($existing['statut'] ?? '') === 'termine' || !empty($existing['recompense_reclamee']));
    $claimed = $existing && !empty($existing['recompense_reclamee']);
    $target = $eval['target'];
    $current = $wasDone ? max($target, $eval['current']) : $eval['current'];
    $statut = $wasDone ? 'termine' : $eval['statut'];
    $pct = $statut === 'termine' ? 100 : $eval['pct'];
    $termineLe = $existing['termine_le'] ?? null;
    if ($statut === 'termine' && empty($termineLe)) {
        $termineLe = $now;
    }

    if (
        !$existing
        || (int)($existing['progression_courante'] ?? -1) !== $current
        || (string)($existing['statut'] ?? '') !== $statut
    ) {
        eq_query(
            'INSERT INTO devoirs_suivi (devoir_id, joueur_id, progression_courante, statut, termine_le, recompense_reclamee, modifie_le)
             VALUES (?, ?, ?, ?, ?, 0, ?)
             ON DUPLICATE KEY UPDATE
                 progression_courante = GREATEST(progression_courante, VALUES(progression_courante)),
                 statut = IF(statut = \'termine\' OR recompense_reclamee = 1, \'termine\', VALUES(statut)),
                 termine_le = COALESCE(termine_le, VALUES(termine_le)),
                 modifie_le = VALUES(modifie_le)',
            [$devoirId, $joueurId, $current, $statut, $termineLe, $now]
        );
    }

    return [
        'current'   => $current,
        'target'    => $target,
        'pct'       => $pct,
        'statut'    => $statut,
        'termineLe' => $termineLe,
        'claimed'   => $claimed,
    ];
}

/* ============================================================================
   VOLET ÉLÈVE : Consultation & Réclamation de récompense
   ============================================================================ */
if (in_array($action, $studentActions, true)) {
    $uid = (int)$user['id'];
    $now = eq_now();
    $nowTs = time();
    $hasArchiveCol = eq_column_exists('classes_groupes', 'archivee');
    $archiveFilter = $hasArchiveCol ? ' AND cg.archivee = 0' : '';

    if ($action === 'my_assignments') {
        $rows = eq_query(
            "SELECT dm.*, cg.nom AS classe_nom, cg.niveau_defaut AS classe_niveau, j.username AS prof_nom
             FROM devoirs_missions dm
             JOIN classes_membres cm ON cm.classe_id = dm.classe_id AND cm.joueur_id = ?
             JOIN classes_groupes cg ON cg.id = dm.classe_id
             LEFT JOIN joueurs j ON j.id = dm.prof_id
             WHERE dm.actif = 1 AND cg.actif = 1{$archiveFilter}
               AND (dm.joueur_id IS NULL OR dm.joueur_id = ?)
             ORDER BY dm.cree_le DESC
             LIMIT 40",
            [$uid, $uid]
        )->fetchAll();

        if (!$rows) {
            eq_json(['ok' => true, 'assignments' => [], 'migrated' => true]);
        }

        $progRows = eq_query(
            'SELECT matiere, niveau, niveau_num, etoiles FROM progression WHERE joueur_id = ?',
            [$uid]
        )->fetchAll();

        $devoirIds = array_map(static fn(array $r): int => (int)$r['id'], $rows);
        $ph = implode(', ', array_fill(0, count($devoirIds), '?'));
        $suiviMap = [];
        foreach (
            eq_query(
                "SELECT * FROM devoirs_suivi WHERE joueur_id = ? AND devoir_id IN ({$ph})",
                array_merge([$uid], $devoirIds)
            )->fetchAll() as $sr
        ) {
            $suiviMap[(int)$sr['devoir_id']] = $sr;
        }

        $subjNames = eq_asgn_subject_names();
        $out = [];
        foreach ($rows as $dm) {
            $did = (int)$dm['id'];
            $fallbackNiv = (string)($dm['classe_niveau'] ?: ($user['niveau'] ?? ''));
            $eval = eq_asgn_evaluate($dm, $progRows, $fallbackNiv);
            $sync = eq_asgn_sync_row($did, $uid, $eval, $suiviMap[$did] ?? null, $now);

            $dueStr = !empty($dm['date_echeance']) ? (string)$dm['date_echeance'] : null;
            $dueTs = $dueStr ? (int)strtotime($dueStr) : 0;
            $isLate = $dueTs > 0 && $dueTs < $nowTs && $sync['statut'] !== 'termine';
            $matId = strtolower((string)$dm['matiere']);

            $out[] = [
                'id'              => $did,
                'classeId'        => (int)$dm['classe_id'],
                'classeNom'       => (string)($dm['classe_nom'] ?? ''),
                'profNom'         => (string)($dm['prof_nom'] ?? 'Enseignant'),
                'isIndividual'    => $dm['joueur_id'] !== null,
                'titre'           => (string)$dm['titre'],
                'consigne'        => (string)($dm['consigne'] ?? ''),
                'matiere'         => $matId,
                'matiereNom'      => $subjNames[$matId] ?? $matId,
                'niveau'          => (string)($dm['niveau'] ?: $fallbackNiv),
                'objectifType'    => (string)$dm['objectif_type'],
                'objectifCible'   => $sync['target'],
                'current'         => $sync['current'],
                'pct'             => $sync['pct'],
                'statut'          => $sync['statut'],
                'dateEcheance'    => $dueStr,
                'isLate'          => $isLate,
                'recompenseXp'    => (int)$dm['recompense_xp'],
                'recompenseCoins' => (int)$dm['recompense_coins'],
                'claimed'         => $sync['claimed'],
                'canClaim'        => $sync['statut'] === 'termine' && !$sync['claimed'] && ((int)$dm['recompense_xp'] > 0 || (int)$dm['recompense_coins'] > 0),
                'createdAt'       => (string)$dm['cree_le'],
            ];
        }

        // Tri pédagogique : récompenses à réclamer d'abord, puis missions à faire (échéance proche), puis terminées
        usort($out, static function (array $a, array $b): int {
            $prioA = $a['canClaim'] ? 0 : ($a['statut'] !== 'termine' ? 1 : 2);
            $prioB = $b['canClaim'] ? 0 : ($b['statut'] !== 'termine' ? 1 : 2);
            if ($prioA !== $prioB) {
                return $prioA <=> $prioB;
            }
            if ($a['dateEcheance'] && $b['dateEcheance']) {
                return strcmp($a['dateEcheance'], $b['dateEcheance']);
            }
            if ($a['dateEcheance']) {
                return -1;
            }
            if ($b['dateEcheance']) {
                return 1;
            }
            return $b['id'] <=> $a['id'];
        });

        eq_json(['ok' => true, 'assignments' => $out, 'migrated' => true]);
    }

    // claim_reward
    $devoirId = (int)($in['devoirId'] ?? 0);
    if ($devoirId <= 0) {
        eq_fail('Identifiant de mission invalide.', 400);
    }
    $dm = eq_query(
        "SELECT dm.*, cg.niveau_defaut AS classe_niveau
         FROM devoirs_missions dm
         JOIN classes_membres cm ON cm.classe_id = dm.classe_id AND cm.joueur_id = ?
         JOIN classes_groupes cg ON cg.id = dm.classe_id
         WHERE dm.id = ? AND dm.actif = 1 AND cg.actif = 1{$archiveFilter}
           AND (dm.joueur_id IS NULL OR dm.joueur_id = ?)
         LIMIT 1",
        [$uid, $devoirId, $uid]
    )->fetch();
    if (!$dm) {
        eq_fail('Mission introuvable ou non accessible.', 404);
    }

    $progRows = eq_query(
        'SELECT matiere, niveau, niveau_num, etoiles FROM progression WHERE joueur_id = ?',
        [$uid]
    )->fetchAll();
    $fallbackNiv = (string)($dm['classe_niveau'] ?: ($user['niveau'] ?? ''));
    $eval = eq_asgn_evaluate($dm, $progRows, $fallbackNiv);

    $xpGain = max(0, min(500, (int)$dm['recompense_xp']));
    $coinsGain = max(0, min(250, (int)$dm['recompense_coins']));

    $pdo = eq_pdo();
    $pdo->beginTransaction();
    try {
        eq_query(
            'INSERT IGNORE INTO devoirs_suivi (devoir_id, joueur_id, progression_courante, statut, termine_le, recompense_reclamee, modifie_le)
             VALUES (?, ?, ?, ?, ?, 0, ?)',
            [$devoirId, $uid, $eval['current'], $eval['statut'], $eval['statut'] === 'termine' ? $now : null, $now]
        );
        $locked = eq_query(
            'SELECT * FROM devoirs_suivi WHERE devoir_id = ? AND joueur_id = ? FOR UPDATE',
            [$devoirId, $uid]
        )->fetch();

        $isDone = $eval['statut'] === 'termine' || ($locked && ($locked['statut'] ?? '') === 'termine');
        if (!$isDone) {
            $pdo->rollBack();
            eq_fail('Objectif pas encore atteint (' . $eval['current'] . ' / ' . $eval['target'] . ').', 400);
        }
        if ($locked && !empty($locked['recompense_reclamee'])) {
            $pdo->rollBack();
            eq_fail('Récompense déjà réclamée pour cette mission.', 409);
        }

        eq_query(
            "UPDATE devoirs_suivi
             SET progression_courante = GREATEST(progression_courante, ?),
                 statut = 'termine',
                 termine_le = COALESCE(termine_le, ?),
                 recompense_reclamee = 1,
                 reclamee_le = ?,
                 modifie_le = ?
             WHERE devoir_id = ? AND joueur_id = ?",
            [$eval['target'], $now, $now, $now, $devoirId, $uid]
        );

        if ($xpGain > 0 || $coinsGain > 0) {
            eq_query(
                'UPDATE joueurs SET xp = LEAST(5000000, xp + ?), coins = LEAST(5000000, coins + ?) WHERE id = ?',
                [$xpGain, $coinsGain, $uid]
            );
        }
        $wallet = eq_query('SELECT xp, coins FROM joueurs WHERE id = ? LIMIT 1', [$uid])->fetch();
        $newXp = (int)($wallet['xp'] ?? 0);
        $newCoins = (int)($wallet['coins'] ?? 0);

        // Maintient les miroirs `parametres` alignés avec `joueurs`
        eq_upsert('parametres', [
            'joueur_id'   => $uid,
            'cle'         => 'dash_xp',
            'valeur'      => (string)$newXp,
            'type_valeur' => 'string',
            'modifie_le'  => $now,
        ], ['joueur_id', 'cle']);
        eq_upsert('parametres', [
            'joueur_id'   => $uid,
            'cle'         => 'dash_coins',
            'valeur'      => (string)$newCoins,
            'type_valeur' => 'string',
            'modifie_le'  => $now,
        ], ['joueur_id', 'cle']);

        $pdo->commit();
    } catch (Throwable $e) {
        if ($pdo->inTransaction()) {
            $pdo->rollBack();
        }
        throw $e;
    }

    eq_sync_profil($uid);
    eq_json([
        'ok'          => true,
        'devoirId'    => $devoirId,
        'xpGained'    => $xpGain,
        'coinsGained' => $coinsGain,
        'xp'          => $newXp,
        'coins'       => $newCoins,
    ]);
}

/* ============================================================================
   VOLET ENSEIGNANT / ADMIN : Création, Pilotage & Suivi par élève
   ============================================================================ */
$staff = eq_require_capability('teacher.panel');
$staffId = (int)$staff['id'];
$staffEmail = (string)$staff['email'];
$isAdmin = eq_is_admin($staff);
$allowedTypes = ['levels_count', 'reach_level', 'stars_count', 'quiz_perfect'];

switch ($action) {

    case 'list': {
        $filterClasseId = (int)($in['classeId'] ?? 0);
        if ($filterClasseId > 0) {
            eq_asgn_assert_class($staff, $filterClasseId);
        }

        $conds = [];
        $params = [];
        if (!$isAdmin) {
            $conds[] = 'cg.prof_id = ?';
            $params[] = $staffId;
        }
        if ($filterClasseId > 0) {
            $conds[] = 'dm.classe_id = ?';
            $params[] = $filterClasseId;
        }
        if (empty($in['includeInactive'])) {
            $conds[] = 'dm.actif = 1';
        }
        $whereSql = $conds ? ('WHERE ' . implode(' AND ', $conds)) : '';

        $rows = eq_query(
            "SELECT dm.*, cg.nom AS classe_nom, cg.niveau_defaut AS classe_niveau,
                    j.username AS eleve_nom, p.username AS prof_nom
             FROM devoirs_missions dm
             JOIN classes_groupes cg ON cg.id = dm.classe_id
             LEFT JOIN joueurs j ON j.id = dm.joueur_id
             LEFT JOIN joueurs p ON p.id = dm.prof_id
             {$whereSql}
             ORDER BY dm.actif DESC, dm.cree_le DESC
             LIMIT 120",
            $params
        )->fetchAll();

        if (!$rows) {
            eq_json(['ok' => true, 'assignments' => []]);
        }

        // Précharge les membres des classes concernées et leur progression pour un calcul exact sans N+1
        $classIds = [];
        foreach ($rows as $r) {
            $classIds[(int)$r['classe_id']] = true;
        }
        $cIds = array_keys($classIds);
        $cPh = implode(', ', array_fill(0, count($cIds), '?'));
        $classMembers = [];
        $studentIdsSet = [];
        foreach (
            eq_query(
                "SELECT cm.classe_id, j.id, j.niveau
                 FROM classes_membres cm
                 JOIN joueurs j ON j.id = cm.joueur_id
                 WHERE cm.classe_id IN ({$cPh}) AND j.role = 'eleve'",
                $cIds
            )->fetchAll() as $cm
        ) {
            $cid = (int)$cm['classe_id'];
            $sid = (int)$cm['id'];
            $classMembers[$cid][$sid] = (string)($cm['niveau'] ?? '');
            $studentIdsSet[$sid] = true;
        }

        $progByStudent = [];
        if ($studentIdsSet) {
            $sIds = array_keys($studentIdsSet);
            $sPh = implode(', ', array_fill(0, count($sIds), '?'));
            foreach (
                eq_query(
                    "SELECT joueur_id, matiere, niveau, niveau_num, etoiles
                     FROM progression
                     WHERE joueur_id IN ({$sPh})",
                    $sIds
                )->fetchAll() as $pr
            ) {
                $progByStudent[(int)$pr['joueur_id']][] = $pr;
            }
        }

        $devoirIds = array_map(static fn(array $r): int => (int)$r['id'], $rows);
        $dPh = implode(', ', array_fill(0, count($devoirIds), '?'));
        $suiviByDevoir = [];
        foreach (
            eq_query("SELECT * FROM devoirs_suivi WHERE devoir_id IN ({$dPh})", $devoirIds)->fetchAll() as $sr
        ) {
            $suiviByDevoir[(int)$sr['devoir_id']][(int)$sr['joueur_id']] = $sr;
        }

        $now = eq_now();
        $nowTs = time();
        $subjNames = eq_asgn_subject_names();
        $list = [];

        foreach ($rows as $dm) {
            $did = (int)$dm['id'];
            $cid = (int)$dm['classe_id'];
            $targetUid = $dm['joueur_id'] !== null ? (int)$dm['joueur_id'] : null;
            $members = $classMembers[$cid] ?? [];
            if ($targetUid !== null) {
                $members = isset($members[$targetUid]) ? [$targetUid => $members[$targetUid]] : [];
            }

            $totalTargets = count($members);
            $doneCount = 0;
            $inProgressCount = 0;
            $claimedCount = 0;
            $dueStr = !empty($dm['date_echeance']) ? (string)$dm['date_echeance'] : null;
            $dueTs = $dueStr ? (int)strtotime($dueStr) : 0;

            foreach ($members as $sid => $sNiv) {
                $fallbackNiv = (string)($dm['classe_niveau'] ?: $sNiv);
                $eval = eq_asgn_evaluate($dm, $progByStudent[$sid] ?? [], $fallbackNiv);
                $ex = $suiviByDevoir[$did][$sid] ?? null;
                $sync = eq_asgn_sync_row($did, $sid, $eval, $ex, $now);
                if ($sync['statut'] === 'termine') {
                    $doneCount++;
                } elseif ($sync['statut'] === 'en_cours') {
                    $inProgressCount++;
                }
                if ($sync['claimed']) {
                    $claimedCount++;
                }
            }

            $lateCount = ($dueTs > 0 && $dueTs < $nowTs) ? max(0, $totalTargets - $doneCount) : 0;
            $matId = strtolower((string)$dm['matiere']);

            $list[] = [
                'id'              => $did,
                'classeId'        => $cid,
                'classeNom'       => (string)$dm['classe_nom'],
                'joueurId'        => $targetUid,
                'eleveNom'        => $dm['eleve_nom'] ?? null,
                'profNom'         => $dm['prof_nom'] ?? null,
                'titre'           => (string)$dm['titre'],
                'consigne'        => (string)($dm['consigne'] ?? ''),
                'matiere'         => $matId,
                'matiereNom'      => $subjNames[$matId] ?? $matId,
                'niveau'          => (string)($dm['niveau'] ?: ($dm['classe_niveau'] ?? '')),
                'objectifType'    => (string)$dm['objectif_type'],
                'objectifCible'   => (int)$dm['objectif_cible'],
                'dateEcheance'    => $dueStr,
                'recompenseXp'    => (int)$dm['recompense_xp'],
                'recompenseCoins' => (int)$dm['recompense_coins'],
                'actif'           => !empty($dm['actif']),
                'createdAt'       => (string)$dm['cree_le'],
                'stats'           => [
                    'totalTargets'    => $totalTargets,
                    'completedCount'  => $doneCount,
                    'inProgressCount' => $inProgressCount,
                    'todoCount'       => max(0, $totalTargets - $doneCount - $inProgressCount),
                    'claimedCount'    => $claimedCount,
                    'lateCount'       => $lateCount,
                    'completionPct'   => $totalTargets > 0 ? (int)round(($doneCount / $totalTargets) * 100) : 0,
                ],
            ];
        }

        eq_json(['ok' => true, 'assignments' => $list]);
        break;
    }

    case 'create':
    case 'update': {
        eq_teacher_policy_require($staff, 'canCreateMissions');
        if (!$isAdmin && eq_counter_hit("eq_tch_asgn_mut:{$staffId}", 3600) > 40) {
            eq_fail('Trop de modifications de devoirs sur une heure. Réessayez plus tard.', 429);
        }

        $isUpdate = ($action === 'update');
        $devoirId = $isUpdate ? (int)($in['devoirId'] ?? 0) : 0;
        $existing = null;
        if ($isUpdate) {
            if ($devoirId <= 0) {
                eq_fail('Identifiant de devoir invalide.', 400);
            }
            $existing = eq_query('SELECT * FROM devoirs_missions WHERE id = ? LIMIT 1', [$devoirId])->fetch();
            if (!$existing) {
                eq_fail('Devoir introuvable.', 404);
            }
            eq_asgn_assert_class($staff, (int)$existing['classe_id']);
        }

        $classeId = isset($in['classeId']) ? (int)$in['classeId'] : (int)($existing['classe_id'] ?? 0);
        $cls = eq_asgn_assert_class($staff, $classeId);

        $joueurId = isset($in['joueurId']) && (int)$in['joueurId'] > 0 ? (int)$in['joueurId'] : null;
        if ($joueurId !== null) {
            eq_assert_teacher_student_access($staff, $joueurId);
            $inClass = eq_query(
                'SELECT 1 FROM classes_membres WHERE classe_id = ? AND joueur_id = ? LIMIT 1',
                [$classeId, $joueurId]
            )->fetchColumn();
            if ($inClass === false) {
                eq_fail('Cet élève n\'est pas inscrit dans la classe sélectionnée.', 400);
            }
        }

        $titre = eq_str_sub(trim((string)($in['titre'] ?? '')), 0, 140);
        if (mb_strlen($titre, 'UTF-8') < 2) {
            eq_fail('Le titre de la mission doit contenir au moins 2 caractères.', 400);
        }
        $consigne = eq_str_sub(trim((string)($in['consigne'] ?? '')), 0, 1500);
        $matiere = strtolower(trim((string)($in['matiere'] ?? '')));
        if (!preg_match('/^[a-zA-Z0-9_-]{1,60}$/', $matiere)) {
            eq_fail('Veuillez choisir une matière valide.', 400);
        }
        $niveau = trim((string)($in['niveau'] ?? ($cls['niveau_defaut'] ?? '')));
        if ($niveau !== '' && !preg_match('/^[a-zA-Z0-9_-]{1,50}$/', $niveau)) {
            eq_fail('Niveau scolaire invalide.', 400);
        }
        if ($niveau !== '' && eq_table_exists('matieres_config')) {
            try {
                $subRow = eq_query('SELECT nom, classes_json FROM matieres_config WHERE id = ? LIMIT 1', [$matiere])->fetch();
                if ($subRow) {
                    $allowedCls = json_decode((string)($subRow['classes_json'] ?? '[]'), true);
                    if (is_array($allowedCls) && $allowedCls && !in_array($niveau, $allowedCls, true)) {
                        $sName = (string)($subRow['nom'] ?: $matiere);
                        eq_fail("La matière « {$sName} » n'est pas enseignée au niveau « {$niveau} ».", 400);
                    }
                }
            } catch (Throwable $e) {
                // Tolérant si schéma ancien
            }
        }
        $objectifType = trim((string)($in['objectifType'] ?? 'levels_count'));
        if (!in_array($objectifType, $allowedTypes, true)) {
            eq_fail('Type d\'objectif invalide.', 400);
        }
        $objectifCible = max(1, min(300, (int)($in['objectifCible'] ?? 3)));
        $dateEcheance = eq_asgn_parse_due_date($in['dateEcheance'] ?? null);
        // Plafonds réglables en admin (Réglages → Espace Enseignant), jamais au-delà de 500 XP / 250 pièces
        $recompenseXp = max(0, min(eq_teacher_policy_cap($staff, 'missionMaxXp', 500), (int)($in['recompenseXp'] ?? 50)));
        $recompenseCoins = max(0, min(eq_teacher_policy_cap($staff, 'missionMaxCoins', 250), (int)($in['recompenseCoins'] ?? 25)));
        $actif = !array_key_exists('actif', $in) || !empty($in['actif']) ? 1 : 0;
        $now = eq_now();

        if ($isUpdate) {
            eq_query(
                'UPDATE devoirs_missions
                 SET classe_id = ?, joueur_id = ?, titre = ?, consigne = ?, matiere = ?, niveau = ?,
                     objectif_type = ?, objectif_cible = ?, date_echeance = ?, recompense_xp = ?,
                     recompense_coins = ?, actif = ?, modifie_le = ?
                 WHERE id = ?',
                [
                    $classeId,
                    $joueurId,
                    $titre,
                    $consigne !== '' ? $consigne : null,
                    $matiere,
                    $niveau !== '' ? $niveau : null,
                    $objectifType,
                    $objectifCible,
                    $dateEcheance,
                    $recompenseXp,
                    $recompenseCoins,
                    $actif,
                    $now,
                    $devoirId,
                ]
            );
            eq_log_audit_event($staffEmail, 'teacher_assignment_update', "Mission #{$devoirId} mise à jour ({$titre})", 'classes_groupes:' . $classeId);
        } else {
            eq_query(
                'INSERT INTO devoirs_missions
                    (prof_id, classe_id, joueur_id, titre, consigne, matiere, niveau,
                     objectif_type, objectif_cible, date_debut, date_echeance,
                     recompense_xp, recompense_coins, actif, cree_le, modifie_le)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
                [
                    (int)($cls['prof_id'] ?: $staffId),
                    $classeId,
                    $joueurId,
                    $titre,
                    $consigne !== '' ? $consigne : null,
                    $matiere,
                    $niveau !== '' ? $niveau : null,
                    $objectifType,
                    $objectifCible,
                    $now,
                    $dateEcheance,
                    $recompenseXp,
                    $recompenseCoins,
                    $actif,
                    $now,
                    $now,
                ]
            );
            $devoirId = (int)eq_pdo()->lastInsertId();
            eq_log_audit_event($staffEmail, 'teacher_assignment_create', "Mission #{$devoirId} créée ({$titre}) pour classe #{$classeId}", 'classes_groupes:' . $classeId);
        }

        eq_json(['ok' => true, 'devoirId' => $devoirId]);
        break;
    }

    case 'delete': {
        $devoirId = (int)($in['devoirId'] ?? 0);
        if ($devoirId <= 0) {
            eq_fail('Identifiant de devoir invalide.', 400);
        }
        $existing = eq_query('SELECT * FROM devoirs_missions WHERE id = ? LIMIT 1', [$devoirId])->fetch();
        if (!$existing) {
            eq_fail('Devoir introuvable.', 404);
        }
        eq_asgn_assert_class($staff, (int)$existing['classe_id']);
        eq_query('DELETE FROM devoirs_missions WHERE id = ?', [$devoirId]);
        eq_log_audit_event($staffEmail, 'teacher_assignment_delete', "Mission #{$devoirId} supprimée ({$existing['titre']})", 'classes_groupes:' . (int)$existing['classe_id']);
        eq_json(['ok' => true]);
        break;
    }

    case 'progress': {
        $devoirId = (int)($in['devoirId'] ?? 0);
        if ($devoirId <= 0) {
            eq_fail('Identifiant de devoir invalide.', 400);
        }
        $dm = eq_query(
            'SELECT dm.*, cg.nom AS classe_nom, cg.niveau_defaut AS classe_niveau
             FROM devoirs_missions dm
             JOIN classes_groupes cg ON cg.id = dm.classe_id
             WHERE dm.id = ? LIMIT 1',
            [$devoirId]
        )->fetch();
        if (!$dm) {
            eq_fail('Devoir introuvable.', 404);
        }
        eq_asgn_assert_class($staff, (int)$dm['classe_id']);

        $params = [(int)$dm['classe_id']];
        $targetCond = '';
        if ($dm['joueur_id'] !== null) {
            $targetCond = ' AND j.id = ?';
            $params[] = (int)$dm['joueur_id'];
        }
        $students = eq_query(
            "SELECT j.id, j.username, j.email, j.niveau, j.derniere_cnx
             FROM classes_membres cm
             JOIN joueurs j ON j.id = cm.joueur_id
             WHERE cm.classe_id = ? AND j.role = 'eleve'{$targetCond}
             ORDER BY j.username ASC",
            $params
        )->fetchAll();

        $progByStudent = [];
        $suiviMap = [];
        if ($students) {
            $sIds = array_map(static fn(array $s): int => (int)$s['id'], $students);
            $sPh = implode(', ', array_fill(0, count($sIds), '?'));
            foreach (
                eq_query(
                    "SELECT joueur_id, matiere, niveau, niveau_num, etoiles
                     FROM progression WHERE joueur_id IN ({$sPh})",
                    $sIds
                )->fetchAll() as $pr
            ) {
                $progByStudent[(int)$pr['joueur_id']][] = $pr;
            }
            foreach (
                eq_query('SELECT * FROM devoirs_suivi WHERE devoir_id = ?', [$devoirId])->fetchAll() as $sr
            ) {
                $suiviMap[(int)$sr['joueur_id']] = $sr;
            }
        }

        $now = eq_now();
        $nowTs = time();
        $dueStr = !empty($dm['date_echeance']) ? (string)$dm['date_echeance'] : null;
        $dueTs = $dueStr ? (int)strtotime($dueStr) : 0;
        $rowsOut = [];

        foreach ($students as $st) {
            $sid = (int)$st['id'];
            $fallbackNiv = (string)($dm['classe_niveau'] ?: ($st['niveau'] ?? ''));
            $eval = eq_asgn_evaluate($dm, $progByStudent[$sid] ?? [], $fallbackNiv);
            $sync = eq_asgn_sync_row($devoirId, $sid, $eval, $suiviMap[$sid] ?? null, $now);

            $rowsOut[] = [
                'id'        => $sid,
                'username'  => (string)$st['username'],
                'email'     => (string)$st['email'],
                'lastLogin' => $st['derniere_cnx'] ?? null,
                'current'   => $sync['current'],
                'target'    => $sync['target'],
                'pct'       => $sync['pct'],
                'statut'    => $sync['statut'],
                'termineLe' => $sync['termineLe'],
                'claimed'   => $sync['claimed'],
                'isLate'    => $dueTs > 0 && $dueTs < $nowTs && $sync['statut'] !== 'termine',
            ];
        }

        $subjNames = eq_asgn_subject_names();
        $matId = strtolower((string)$dm['matiere']);
        eq_json([
            'ok'         => true,
            'assignment' => [
                'id'              => (int)$dm['id'],
                'classeId'        => (int)$dm['classe_id'],
                'classeNom'       => (string)$dm['classe_nom'],
                'titre'           => (string)$dm['titre'],
                'consigne'        => (string)($dm['consigne'] ?? ''),
                'matiere'         => $matId,
                'matiereNom'      => $subjNames[$matId] ?? $matId,
                'niveau'          => (string)($dm['niveau'] ?: ($dm['classe_niveau'] ?? '')),
                'objectifType'    => (string)$dm['objectif_type'],
                'objectifCible'   => (int)$dm['objectif_cible'],
                'dateEcheance'    => $dueStr,
                'recompenseXp'    => (int)$dm['recompense_xp'],
                'recompenseCoins' => (int)$dm['recompense_coins'],
            ],
            'students'   => $rowsOut,
        ]);
        break;
    }

    default:
        eq_fail('Action assignments inconnue.', 400);
}
