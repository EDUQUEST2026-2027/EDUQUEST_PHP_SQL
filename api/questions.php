<?php
/**
 * API/QUESTIONS.PHP — EDUQUEST v3.3.0 — Administration SQL de `questions_bank` & génération n8n
 *
 * Accès réservé exclusivement aux administrateurs authentifiés (session + PIN validé + CSRF).
 *
 * Requêtes : POST JSON + CSRF
 *   - `{ action: 'list', filters?, limit?, offset? }`
 *   - `{ action: 'export_csv', filters?, sample_per_subject? }` (sample_per_subject 1-20 : échantillon de relecture, admin)
 *   - `{ action: 'create', question: { ... } }`
 *   - `{ action: 'update', id, question: { ... } }`
 *   - `{ action: 'delete', id | ids[] }`
 *   - `{ action: 'toggle', id, actif }`
 *   - `{ action: 'generate_n8n', matiere, level, filiere?, chapitre?, difficultyTier?, type?, count?, providerId? }`
 *   - `{ action: 'import_batch', items[], matiere?, level?, filiere? }`
 *   - `{ action: 'recalc_chapters_source' | 'recalc_chapters_apply' | 'recalc_chapters_restore' | 'recalc_chapters_backups' }`
 *
 * @package EduQuest\API
 */

declare(strict_types=1);

require __DIR__ . '/../includes/bootstrap.php';

// Autorise jusqu'à 512 Ko pour l'import par lot depuis la banque JS de secours
eq_api_init(524288);

$admin = eq_current_user();
if (!$admin || !eq_user_can('questions.manage', $admin)) {
    eq_fail('Accès réservé aux administrateurs et enseignants.', 403);
}
$adminEmail = (string)$admin['email'];
$isFullAdmin = eq_is_admin($admin);

/**
 * SÉCURITÉ : un enseignant ne peut modifier, (dés)activer ou supprimer QUE les questions qu'il a
 * créées (`cree_par` = son e-mail). La banque commune reste sous la responsabilité des admins
 * (un compte enseignant compromis ne peut plus vider ni altérer toute la banque).
 */
function eq_qapi_can_edit(int $id, bool $isFullAdmin, string $email): bool
{
    if ($isFullAdmin) {
        return true;
    }
    $owner = eq_query('SELECT cree_par FROM questions_bank WHERE id = ? LIMIT 1', [$id])->fetchColumn();
    return is_string($owner) && $owner !== '' && hash_equals(eq_normalize_email($owner), eq_normalize_email($email));
}

$in = eq_input(524288);
$action = (string)($in['action'] ?? '');

// Réglage admin (Réglages → Espace Enseignant) : un enseignant peut perdre le droit d'écrire dans la
// banque ; la consultation, les exports et le traitement des signalements restent possibles.
if (in_array($action, ['create', 'update', 'delete', 'toggle', 'import_batch', 'import_file'], true)) {
    eq_teacher_policy_require($admin, 'canManageQuestions');
}

/**
 * Convertit un palier adaptatif (`remediation`, `standard`, `approfondissement`) en entier 1..3.
 *
 * @param string $tier Identifiant du palier
 * @return int Niveau de difficulté (1..3)
 */
function eq_qapi_tier_to_diff(string $tier): int
{
    if ($tier === 'remediation') {
        return 1;
    }
    if ($tier === 'approfondissement') {
        return 3;
    }
    return 2;
}

/**
 * Vérifie côté serveur qu'une matière dessert bien le niveau (et optionnellement la filière) demandés
 * d'après `matieres_config` et `filieres_config`. Retourne null si cohérent, sinon un message d'erreur.
 */
function eq_qapi_validate_curriculum(string $matiere, string $level, string $filiere = ''): ?string
{
    $mat = trim($matiere);
    $lvl = trim($level);
    $fil = strtolower(trim($filiere));
    if ($mat === '' || $lvl === '' || !eq_table_exists('matieres_config')) {
        return null;
    }
    static $subCache = [];
    if (!array_key_exists($mat, $subCache)) {
        try {
            $subCache[$mat] = eq_query(
                'SELECT id, nom, classes_json, filieres_json FROM matieres_config WHERE id = ? LIMIT 1',
                [$mat]
            )->fetch() ?: null;
        } catch (Throwable $e) {
            $subCache[$mat] = null;
        }
    }
    $sub = $subCache[$mat];
    if (!$sub) {
        return null;
    }
    $subName = (string)($sub['nom'] ?: $mat);
    $classes = json_decode((string)($sub['classes_json'] ?? '[]'), true);
    if (is_array($classes) && $classes && !in_array($lvl, $classes, true)) {
        return "La matière « {$subName} » n'est pas enseignée au niveau « {$lvl} » (niveaux autorisés : " . implode(', ', $classes) . ').';
    }
    if ($fil !== '' && $fil !== 'all') {
        $subFils = json_decode((string)($sub['filieres_json'] ?? '["all"]'), true);
        if (is_array($subFils) && $subFils && !in_array('all', $subFils, true) && !in_array($fil, $subFils, true)) {
            return "La matière « {$subName} » n'est pas proposée dans la filière « {$fil} ».";
        }
        if (eq_table_exists('filieres_config')) {
            static $filCache = [];
            if (!array_key_exists($fil, $filCache)) {
                try {
                    $filCache[$fil] = eq_query(
                        'SELECT id, label, allowed_niveaux_json FROM filieres_config WHERE id = ? LIMIT 1',
                        [$fil]
                    )->fetch() ?: null;
                } catch (Throwable $e) {
                    $filCache[$fil] = null;
                }
            }
            $fRow = $filCache[$fil];
            if ($fRow) {
                $fNivs = json_decode((string)($fRow['allowed_niveaux_json'] ?? '[]'), true);
                if (is_array($fNivs) && $fNivs && !in_array($lvl, $fNivs, true)) {
                    $fLabel = (string)($fRow['label'] ?: $fil);
                    return "La filière « {$fLabel} » n'existe pas au niveau « {$lvl} ».";
                }
            }
        }
    }
    return null;
}

switch ($action) {

    case 'list': {
        $filters = is_array($in['filters'] ?? null) ? $in['filters'] : $in;
        $limit = isset($in['limit']) ? (int)$in['limit'] : 50;
        $offset = isset($in['offset']) ? (int)$in['offset'] : 0;
        $res = eq_bank_list_admin($filters, $limit, $offset);
        eq_json([
            'ok'    => true,
            'items' => $res['items'],
            'total' => $res['total'],
            'stats' => $res['stats'],
        ]);
        break;
    }

    case 'create': {
        $payload = is_array($in['question'] ?? null) ? $in['question'] : $in;
        $meta = [
            'matiere'    => (string)($payload['matiere'] ?? $payload['subjectId'] ?? ''),
            'level'      => (string)($payload['level'] ?? $payload['niveau'] ?? '6eme'),
            'filiere'    => $payload['filiere'] ?? null,
            'chapitre'   => $payload['chapitre'] ?? null,
            'difficulte' => $payload['difficulte'] ?? 1,
            'source'     => 'manual',
            'ordre'      => (int)($payload['ordre'] ?? 0),
            'cree_par'   => $adminEmail,
            'actif'      => array_key_exists('actif', $payload) ? (!empty($payload['actif']) ? 1 : 0) : 1,
        ];
        $row = eq_bank_lesson_to_row($payload, $meta);
        if ($row === null) {
            eq_fail('Format de question invalide : vérifiez la matière, l\'énoncé, les options et la bonne réponse.', 400);
        }
        $currErr = eq_qapi_validate_curriculum((string)$row['matiere'], (string)$row['level'], (string)($row['filiere'] ?? ''));
        if ($currErr !== null) {
            eq_fail($currErr, 400);
        }
        $ins = eq_bank_insert_question($row, true);
        if (!$ins['ok']) {
            eq_fail((string)($ins['error'] ?? 'Impossible d\'enregistrer la question.'), 500);
        }
        eq_log_audit_event(
            $adminEmail,
            'question_create',
            ($ins['duplicate'] ? 'Doublon détecté #' : 'Question ajoutée #') . $ins['id']
                . ' (' . $row['matiere'] . '/' . $row['level'] . ', ' . $row['type'] . ')',
            'questions_bank:' . $ins['id']
        );
        eq_json([
            'ok'        => true,
            'id'        => $ins['id'],
            'duplicate' => $ins['duplicate'],
        ]);
        break;
    }

    case 'update': {
        $id = isset($in['id']) ? (int)$in['id'] : 0;
        if ($id <= 0) {
            eq_fail('Identifiant de question invalide.', 400);
        }
        if (!eq_qapi_can_edit($id, $isFullAdmin, $adminEmail)) {
            eq_fail('Vous ne pouvez modifier que les questions que vous avez créées.', 403);
        }
        $payload = is_array($in['question'] ?? null) ? $in['question'] : $in;
        $meta = [
            'matiere'    => (string)($payload['matiere'] ?? $payload['subjectId'] ?? ''),
            'level'      => (string)($payload['level'] ?? $payload['niveau'] ?? '6eme'),
            'filiere'    => $payload['filiere'] ?? null,
            'chapitre'   => $payload['chapitre'] ?? null,
            'difficulte' => $payload['difficulte'] ?? 1,
            'ordre'      => (int)($payload['ordre'] ?? 0),
            'actif'      => array_key_exists('actif', $payload) ? (!empty($payload['actif']) ? 1 : 0) : 1,
        ];
        $row = eq_bank_lesson_to_row($payload, $meta);
        if ($row === null) {
            eq_fail('Format de question invalide : vérifiez l\'énoncé, les options et la bonne réponse.', 400);
        }
        $currErr = eq_qapi_validate_curriculum((string)$row['matiere'], (string)$row['level'], (string)($row['filiere'] ?? ''));
        if ($currErr !== null) {
            eq_fail($currErr, 400);
        }
        $upd = eq_bank_update_question($id, $row);
        if (!$upd['ok']) {
            eq_fail((string)($upd['error'] ?? 'Impossible de mettre à jour la question.'), 400);
        }
        eq_log_audit_event(
            $adminEmail,
            'question_update',
            'Question modifiée #' . $id . ' (' . $row['matiere'] . '/' . $row['level'] . ')',
            'questions_bank:' . $id
        );
        eq_json(['ok' => true, 'id' => $id]);
        break;
    }

    case 'delete': {
        $ids = [];
        if (isset($in['ids']) && is_array($in['ids'])) {
            foreach ($in['ids'] as $rawId) {
                $i = (int)$rawId;
                if ($i > 0) {
                    $ids[] = $i;
                }
            }
            $ids = array_slice(array_values(array_unique($ids)), 0, 100);
        } elseif (isset($in['id']) && (int)$in['id'] > 0) {
            $ids[] = (int)$in['id'];
        }
        if (!$ids) {
            eq_fail('Aucun identifiant de question fourni.', 400);
        }
        $deleted = 0;
        foreach ($ids as $id) {
            if (!eq_qapi_can_edit($id, $isFullAdmin, $adminEmail)) {
                continue;
            }
            if (eq_bank_delete_question($id)) {
                $deleted++;
            }
        }
        if ($deleted === 0 && !$isFullAdmin) {
            eq_fail('Vous ne pouvez supprimer que les questions que vous avez créées.', 403);
        }
        eq_log_audit_event(
            $adminEmail,
            'question_delete',
            $deleted . ' question(s) supprimée(s) (' . implode(', ', array_slice($ids, 0, 10)) . ')',
            'questions_bank'
        );
        eq_json(['ok' => true, 'deleted' => $deleted]);
        break;
    }

    case 'toggle': {
        $id = isset($in['id']) ? (int)$in['id'] : 0;
        if ($id <= 0) {
            eq_fail('Identifiant de question invalide.', 400);
        }
        $actif = !empty($in['actif']);
        if (!eq_qapi_can_edit($id, $isFullAdmin, $adminEmail)) {
            eq_fail('Vous ne pouvez activer ou désactiver que les questions que vous avez créées.', 403);
        }
        if (!eq_bank_toggle_question($id, $actif)) {
            eq_fail('Question introuvable.', 404);
        }
        eq_log_audit_event(
            $adminEmail,
            'question_toggle',
            'Question #' . $id . ' ' . ($actif ? 'activée' : 'désactivée'),
            'questions_bank:' . $id
        );
        eq_json(['ok' => true, 'id' => $id, 'actif' => $actif]);
        break;
    }

    case 'generate_n8n': {
        // Chaque génération consomme des crédits IA : quota horaire pour les enseignants
        if (!$isFullAdmin && eq_counter_hit('eq_qgen:' . (int)$admin['id'], 3600) > 20) {
            eq_fail('Limite atteinte : 20 générations par heure. Réessayez plus tard.', 429);
        }
        $matiere = trim((string)($in['matiere'] ?? $in['subjectId'] ?? ''));
        $level = trim((string)($in['level'] ?? $in['niveau'] ?? '6eme'));
        if ($matiere === '') {
            eq_fail('Choisissez une matière pour la génération n8n.', 400);
        }
        $count = max(1, min(20, (int)($in['count'] ?? 5)));
        $tier = (string)($in['difficultyTier'] ?? 'standard');
        $filiere = trim((string)($in['filiere'] ?? ''));
        $currErr = eq_qapi_validate_curriculum($matiere, $level, $filiere);
        if ($currErr !== null) {
            eq_fail($currErr, 400);
        }
        $chapitre = trim((string)($in['chapitre'] ?? ''));
        $subjectName = trim((string)($in['subjectName'] ?? $matiere));
        $niveauBand = trim((string)($in['niveauBand'] ?? 'college'));
        $type = trim((string)($in['type'] ?? ''));
        $providerId = trim((string)($in['providerId'] ?? ''));

        $cfg = eq_n8n_get_active_providers();
        $providers = $cfg['providers'];
        if (!$providers) {
            eq_fail('Aucun workflow n8n ni fournisseur IA actif. Configurez-en un dans l\'onglet IA / n8n.', 400);
        }

        $target = null;
        if ($providerId !== '') {
            foreach ($providers as $p) {
                if ((string)($p['id'] ?? '') === $providerId) {
                    $target = $p;
                    break;
                }
            }
        }
        if (!$target) {
            // Priorise un webhook n8n par défaut, sinon le premier fournisseur actif
            foreach ($providers as $p) {
                if (($p['type'] ?? '') === 'n8n_webhook') {
                    $target = $p;
                    break;
                }
            }
            if (!$target) {
                $target = $providers[0];
            }
        }

        // Récupère les 15 derniers énoncés existants pour éviter les répétitions
        $avoid = [];
        try {
            $stmt = eq_query(
                'SELECT enonce FROM questions_bank WHERE matiere = ? AND level = ? ORDER BY id DESC LIMIT 15',
                [$matiere, $level]
            );
            foreach ($stmt->fetchAll() as $r) {
                if (!empty($r['enonce'])) {
                    $avoid[] = (string)$r['enonce'];
                }
            }
        } catch (Throwable $e) {
            // Ignore si table pas encore migrée
        }

        $ctx = [
            'subjectId'      => $matiere,
            'subjectName'    => $subjectName,
            'index'          => 0,
            'niveau'         => $level,
            'niveauBand'     => $niveauBand,
            'filiere'        => $filiere,
            'chapitre'       => $chapitre,
            'difficultyTier' => $tier,
            'type'           => $type,
            'avoidQuestions' => $avoid,
            'salt'           => time() % 10000,
        ];

        $batchTimeout = max($cfg['timeout'], 20000);
        $res = eq_n8n_invoke_provider($target, $ctx, $batchTimeout, $cfg['aiConfig'], $count);
        if (!$res || empty($res['lessons'])) {
            eq_fail('Le workflow n8n / fournisseur IA n\'a renvoyé aucune question exploitable.', 502);
        }

        $pType = (string)($target['type'] ?? 'n8n_webhook');
        $source = ($pType === 'n8n_webhook' || $pType === 'make_webhook') ? 'n8n' : 'ai';
        $inserted = 0;
        $duplicates = 0;
        $rejected = 0;
        $items = [];

        foreach ($res['lessons'] as $idx => $rawLesson) {
            if (!is_array($rawLesson)) {
                $rejected++;
                continue;
            }
            $clean = eq_n8n_sanitize_lesson($rawLesson, (int)$idx, false);
            if ($clean === null) {
                $rejected++;
                continue;
            }
            $row = eq_bank_lesson_to_row($clean, [
                'matiere'    => $matiere,
                'level'      => $level,
                'filiere'    => $filiere !== '' ? $filiere : null,
                'chapitre'   => $chapitre !== '' ? $chapitre : ($clean['title'] ?? null),
                'difficulte' => eq_qapi_tier_to_diff($tier),
                'source'     => $source,
                'cree_par'   => $adminEmail,
                'actif'      => 1,
            ]);
            if ($row === null) {
                $rejected++;
                continue;
            }
            $ins = eq_bank_insert_question($row, true);
            if (!$ins['ok']) {
                $rejected++;
                continue;
            }
            if ($ins['duplicate']) {
                $duplicates++;
            } else {
                $inserted++;
                $items[] = [
                    'id'     => $ins['id'],
                    'type'   => $row['type'],
                    'enonce' => $row['enonce'],
                ];
            }
        }

        eq_log_audit_event(
            $adminEmail,
            'question_generate_n8n',
            "Lot {$source} ({$matiere}/{$level}) : {$inserted} ajoutée(s), {$duplicates} doublon(s), {$rejected} rejetée(s)",
            'questions_bank'
        );

        eq_json([
            'ok'           => true,
            'providerId'   => (string)($target['id'] ?? 'n8n-default'),
            'providerName' => (string)($target['name'] ?? 'Workflow IA n8n'),
            'inserted'     => $inserted,
            'duplicates'   => $duplicates,
            'rejected'     => $rejected,
            'items'        => $items,
        ]);
        break;
    }

    case 'import_batch': {
        $rawItems = is_array($in['items'] ?? null) ? $in['items'] : [];
        if (!$rawItems) {
            eq_fail('Aucune question à importer.', 400);
        }
        $rawItems = array_slice($rawItems, 0, 250);
        $defaultMat = trim((string)($in['matiere'] ?? ''));
        $defaultLvl = trim((string)($in['level'] ?? '6eme'));
        $defaultFil = trim((string)($in['filiere'] ?? ''));

        $inserted = 0;
        $duplicates = 0;
        $rejected = 0;

        foreach ($rawItems as $item) {
            if (!is_array($item)) {
                $rejected++;
                continue;
            }
            $row = eq_bank_lesson_to_row($item, [
                'matiere'    => trim((string)($item['matiere'] ?? $item['subjectId'] ?? $defaultMat)),
                'level'      => trim((string)($item['level'] ?? $item['niveau'] ?? $defaultLvl)),
                'filiere'    => $item['filiere'] ?? ($defaultFil !== '' ? $defaultFil : null),
                'chapitre'   => $item['chapitre'] ?? ($item['title'] ?? null),
                'difficulte' => $item['difficulte'] ?? 1,
                'source'     => 'import_js',
                'ordre'      => (int)($item['ordre'] ?? 0),
                'cree_par'   => $adminEmail,
                'actif'      => 1,
            ]);
            if ($row === null) {
                $rejected++;
                continue;
            }
            $ins = eq_bank_insert_question($row, true);
            if (!$ins['ok']) {
                $rejected++;
            } elseif ($ins['duplicate']) {
                $duplicates++;
            } else {
                $inserted++;
            }
        }

        eq_log_audit_event(
            $adminEmail,
            'question_import_js',
            "Import secours JS → SQL : {$inserted} ajoutée(s), {$duplicates} doublon(s), {$rejected} ignorée(s)",
            'questions_bank'
        );

        eq_json([
            'ok'         => true,
            'inserted'   => $inserted,
            'duplicates' => $duplicates,
            'rejected'   => $rejected,
        ]);
        break;
    }

    case 'export_csv': {
        $filters = is_array($in['filters'] ?? null) ? $in['filters'] : $in;
        // V-16 : un enseignant n'exporte que SES questions (corrigés inclus) ; l'admin exporte toute la banque
        if (!$isFullAdmin) {
            $filters['cree_par'] = eq_normalize_email($adminEmail);
        } else {
            unset($filters['cree_par']);
        }
        // Échantillon de relecture (admin) : N questions actives tirées au hasard par matière,
        // avec deux colonnes vides « avis » et « commentaire » à remplir par les enseignants.
        $sample = $isFullAdmin ? max(0, min(20, (int)($in['sample_per_subject'] ?? 0))) : 0;
        if ($sample > 0) {
            $sWhere = ['actif = 1'];
            $sParams = [];
            foreach (['matiere', 'level'] as $col) {
                if (!empty($filters[$col]) && is_string($filters[$col])) {
                    $sWhere[] = $col . ' = ?';
                    $sParams[] = trim($filters[$col]);
                }
            }
            $filters = ['ids' => array_map('intval', eq_query(
                'SELECT id FROM (SELECT id, ROW_NUMBER() OVER (PARTITION BY matiere ORDER BY RAND()) AS rn FROM questions_bank WHERE '
                . implode(' AND ', $sWhere) . ') t WHERE rn <= ' . $sample,
                $sParams
            )->fetchAll(PDO::FETCH_COLUMN))];
        }
        $allItems = [];
        for ($off = 0; $off < 1000; $off += 200) {
            $batch = eq_bank_list_admin($filters, 200, $off);
            $batchItems = is_array($batch['items'] ?? null) ? $batch['items'] : [];
            if (!$batchItems) {
                break;
            }
            array_push($allItems, ...$batchItems);
            if (count($batchItems) < 200 || count($allItems) >= (int)($batch['total'] ?? 0)) {
                break;
            }
        }
        if ($sample > 0) {
            usort($allItems, static fn($a, $b) => [(string)$a['matiere'], (string)$a['level'], (int)$a['id']] <=> [(string)$b['matiere'], (string)$b['level'], (int)$b['id']]);
        }
        $lines = ["\xEF\xBB\xBF" . 'id;matiere;level;filiere;type;enonce;options;reponse;explication;indice;chapitre;difficulte;source;actif' . ($sample > 0 ? ';avis (OK / A corriger / A supprimer);commentaire' : '')];
        foreach ($allItems as $q) {
            $lesson = is_array($q['lesson'] ?? null) ? $q['lesson'] : null;
            $qType = (string)($lesson['type'] ?? $q['type'] ?? 'qcm');
            $opts = '';
            $rep = '';
            if ($lesson !== null) {
                if ($qType === 'qcm') {
                    $optsArr = is_array($lesson['opts'] ?? null) ? $lesson['opts'] : [];
                    $opts = implode(' | ', array_map('strval', $optsArr));
                    $cIdx = isset($lesson['correct']) ? (int)$lesson['correct'] : -1;
                    $rep = ($cIdx >= 0 && isset($optsArr[$cIdx]))
                        ? (string)$optsArr[$cIdx]
                        : (string)($q['bonne_reponse'] ?? '');
                } elseif ($qType === 'vrai_faux') {
                    $rep = !empty($lesson['correct']) ? 'vrai' : 'faux';
                } elseif ($qType === 'reponse_courte') {
                    $acc = is_array($lesson['accepted'] ?? null) ? $lesson['accepted'] : [];
                    $rep = implode(' | ', array_map('strval', $acc));
                } elseif ($qType === 'texte_a_trous') {
                    $dist = is_array($lesson['distractors'] ?? null) ? $lesson['distractors'] : [];
                    $opts = implode(' | ', array_map('strval', $dist));
                    $blanks = is_array($lesson['blanks'] ?? null) ? $lesson['blanks'] : [];
                    $rep = (string)json_encode($blanks, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
                } elseif ($qType === 'texte_a_choix') {
                    $choices = is_array($lesson['choices'] ?? null) ? $lesson['choices'] : [];
                    $blanks = is_array($lesson['blanks'] ?? null) ? $lesson['blanks'] : [];
                    $opts = (string)json_encode($choices, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
                    $rep = (string)json_encode($blanks, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
                } elseif ($qType === 'drag_and_drop') {
                    $items = is_array($lesson['items'] ?? null) ? $lesson['items'] : [];
                    $pairs = is_array($lesson['pairs'] ?? null) ? $lesson['pairs'] : [];
                    $opts = implode(' | ', array_map('strval', $items));
                    $rep = (string)json_encode($pairs, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
                }
            } else {
                $decodedOpts = eq_bank_json($q['options'] ?? null);
                if (is_array($decodedOpts)) {
                    $allScalar = !empty($decodedOpts) && count(array_filter($decodedOpts, 'is_scalar')) === count($decodedOpts);
                    $opts = $allScalar
                        ? implode(' | ', array_map('strval', $decodedOpts))
                        : (string)json_encode($decodedOpts, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
                } else {
                    $opts = (string)($q['options'] ?? '');
                }
                $decodedAcc = eq_bank_json($q['reponses_acceptees'] ?? null);
                if (is_array($decodedAcc) && $decodedAcc) {
                    $rep = implode(' | ', array_map('strval', array_filter($decodedAcc, 'is_scalar')));
                } else {
                    $rep = (string)($q['bonne_reponse'] ?? '');
                }
            }
            $lines[] = implode(';', [
                (int)($q['id'] ?? 0),
                eq_csv_cell((string)($q['matiere'] ?? '')),
                eq_csv_cell((string)($q['level'] ?? '')),
                eq_csv_cell((string)($q['filiere'] ?? '')),
                eq_csv_cell((string)($q['type'] ?? 'qcm')),
                eq_csv_cell((string)($q['enonce'] ?? '')),
                eq_csv_cell($opts),
                eq_csv_cell($rep),
                eq_csv_cell((string)($q['explication'] ?? '')),
                eq_csv_cell((string)($q['indice'] ?? '')),
                eq_csv_cell((string)($q['chapitre'] ?? '')),
                (int)($q['difficulte'] ?? 1),
                eq_csv_cell((string)($q['source'] ?? 'manual')),
                !empty($q['actif']) ? '1' : '0',
            ]) . ($sample > 0 ? ';;' : '');
        }
        eq_log_audit_event($adminEmail, 'questions_export_csv', ($sample > 0 ? "Échantillon de relecture ({$sample}/matière) : " : 'Export CSV de ') . count($allItems) . ' question(s)', 'questions_bank');
        eq_json(['ok' => true, 'filename' => 'eduquest-' . ($sample > 0 ? 'relecture' : 'questions') . '-' . date('Ymd-His') . '.csv', 'csv' => implode("\r\n", $lines), 'count' => count($allItems)]);
        break;
    }

    case 'export_json': {
        $filters = is_array($in['filters'] ?? null) ? $in['filters'] : $in;
        if (!$isFullAdmin) {
            $filters['cree_par'] = eq_normalize_email($adminEmail); // V-16 : ses propres questions seulement
        } else {
            unset($filters['cree_par']);
        }
        $allItems = [];
        for ($off = 0; $off < 1000; $off += 200) {
            $batch = eq_bank_list_admin($filters, 200, $off);
            $batchItems = is_array($batch['items'] ?? null) ? $batch['items'] : [];
            if (!$batchItems) {
                break;
            }
            array_push($allItems, ...$batchItems);
            if (count($batchItems) < 200 || count($allItems) >= (int)($batch['total'] ?? 0)) {
                break;
            }
        }
        eq_log_audit_event($adminEmail, 'questions_export_json', 'Export JSON de ' . count($allItems) . ' question(s)', 'questions_bank');
        eq_json(['ok' => true, 'filename' => 'eduquest-questions-' . date('Ymd-His') . '.json', 'items' => $allItems, 'count' => count($allItems)]);
        break;
    }

    case 'import_file': {
        $rawItems = is_array($in['items'] ?? null) ? $in['items'] : [];
        if (!$rawItems) {
            eq_fail('Aucune question valide à importer.', 400);
        }
        $rawItems = array_slice($rawItems, 0, 300);
        $defaultMat = trim((string)($in['matiere'] ?? ''));
        $defaultLvl = trim((string)($in['level'] ?? '6eme'));
        $defaultFil = trim((string)($in['filiere'] ?? ''));

        $inserted = 0;
        $duplicates = 0;
        $rejected = 0;
        $errors = [];

        foreach ($rawItems as $idx => $item) {
            if (!is_array($item)) {
                $rejected++;
                continue;
            }
            $row = eq_bank_lesson_to_row($item, [
                'matiere'    => trim((string)($item['matiere'] ?? $item['subjectId'] ?? $defaultMat)),
                'level'      => trim((string)($item['level'] ?? $item['niveau'] ?? $defaultLvl)),
                'filiere'    => $item['filiere'] ?? ($defaultFil !== '' ? $defaultFil : null),
                'chapitre'   => $item['chapitre'] ?? ($item['title'] ?? null),
                'difficulte' => $item['difficulte'] ?? 1,
                'source'     => 'import_file',
                'ordre'      => (int)($item['ordre'] ?? 0),
                'cree_par'   => $adminEmail,
                'actif'      => 1,
            ]);
            if ($row === null) {
                $rejected++;
                if (count($errors) < 10) {
                    $errors[] = 'Ligne ' . ($idx + 1) . ' invalide (matière, énoncé ou réponse manquante).';
                }
                continue;
            }
            $currErr = eq_qapi_validate_curriculum((string)$row['matiere'], (string)$row['level'], (string)($row['filiere'] ?? ''));
            if ($currErr !== null) {
                $rejected++;
                if (count($errors) < 10) {
                    $errors[] = 'Ligne ' . ($idx + 1) . ' ignorée : ' . $currErr;
                }
                continue;
            }
            $ins = eq_bank_insert_question($row, true);
            if (!$ins['ok']) {
                $rejected++;
            } elseif ($ins['duplicate']) {
                $duplicates++;
            } else {
                $inserted++;
            }
        }
        eq_log_audit_event($adminEmail, 'questions_import_file', "Import fichier : {$inserted} ajoutée(s), {$duplicates} doublon(s), {$rejected} rejetée(s)", 'questions_bank');
        eq_json(['ok' => true, 'inserted' => $inserted, 'duplicates' => $duplicates, 'rejected' => $rejected, 'errors' => $errors]);
        break;
    }

    case 'recalc_chapters_source': {
        // Lot de questions à re-chapitrer, lu par le panneau (le classement est fait côté navigateur
        // avec le même moteur que le jeu : QuestionBank.classifyChapter). Admin uniquement.
        if (!$isFullAdmin) {
            eq_fail('Réservé aux administrateurs.', 403);
        }
        $limit = max(1, min(1000, (int)($in['limit'] ?? 500)));
        $afterId = max(0, (int)($in['afterId'] ?? 0));
        $where = ['id > ?'];
        $params = [$afterId];
        foreach (['matiere', 'level', 'source'] as $k) {
            $v = trim((string)($in[$k] ?? ''));
            if ($v !== '') {
                $where[] = "{$k} = ?";
                $params[] = $v;
            }
        }
        $rows = eq_query(
            'SELECT id, matiere, level, chapitre, type, enonce, options, bonne_reponse, explication FROM questions_bank WHERE '
            . implode(' AND ', $where) . ' ORDER BY id ASC LIMIT ' . $limit,
            $params
        )->fetchAll();
        $items = [];
        foreach ($rows as $r) {
            $opts = eq_bank_json($r['options'] ?? null);
            $flat = [];
            if (is_array($opts)) {
                array_walk_recursive($opts, static function ($v) use (&$flat) {
                    $flat[] = (string)$v;
                });
            }
            $items[] = [
                'id'       => (int)$r['id'],
                'matiere'  => (string)$r['matiere'],
                'level'    => (string)$r['level'],
                'chapitre' => (string)($r['chapitre'] ?? ''),
                'type'     => (string)$r['type'],
                'q'        => (string)$r['enonce'],
                'opts'     => array_slice($flat, 0, 12),
                'exp'      => eq_str_sub((string)($r['explication'] ?? ''), 0, 600),
            ];
        }
        $lastId = $items ? $items[count($items) - 1]['id'] : $afterId;
        eq_json(['ok' => true, 'items' => $items, 'lastId' => $lastId, 'done' => count($items) < $limit]);
        break;
    }

    case 'recalc_chapters_apply': {
        // Applique un lot de nouveaux chapitres. Les anciennes valeurs sont d'abord écrites dans
        // storage/backups/chapitres-*.json (restauration possible via 'recalc_chapters_restore').
        if (!$isFullAdmin) {
            eq_fail('Réservé aux administrateurs.', 403);
        }
        $changes = is_array($in['changes'] ?? null) ? array_slice($in['changes'], 0, 2000) : [];
        $clean = [];
        foreach ($changes as $c) {
            $id = (int)($c['id'] ?? 0);
            $ch = eq_str_sub(trim((string)($c['chapitre'] ?? '')), 0, 150);
            if ($id > 0 && $ch !== '') {
                $clean[$id] = $ch;
            }
        }
        if (!$clean) {
            eq_fail('Aucun changement valide.', 400);
        }
        $ids = array_keys($clean);
        $place = implode(',', array_fill(0, count($ids), '?'));
        $old = eq_query("SELECT id, chapitre FROM questions_bank WHERE id IN ({$place})", $ids)->fetchAll();
        $backup = [];
        foreach ($old as $r) {
            $backup[] = ['id' => (int)$r['id'], 'chapitre' => $r['chapitre']];
        }
        $dir = dirname(__DIR__) . '/storage/backups';
        if (!is_dir($dir) && !@mkdir($dir, 0700, true) && !is_dir($dir)) {
            eq_fail('Impossible de créer storage/backups : aucun changement appliqué.', 500);
        }
        $name = 'chapitres-' . date('Ymd-His') . '-' . bin2hex(random_bytes(3)) . '.json';
        $json = json_encode(['date' => date('c'), 'par' => $adminEmail, 'lignes' => $backup], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
        if ($json === false || @file_put_contents($dir . '/' . $name, $json, LOCK_EX) === false) {
            eq_fail('Sauvegarde des anciens chapitres impossible : aucun changement appliqué.', 500);
        }
        @chmod($dir . '/' . $name, 0600);
        $pdo = eq_pdo();
        $pdo->beginTransaction();
        try {
            $stmt = $pdo->prepare('UPDATE questions_bank SET chapitre = ?, modifie_le = NOW() WHERE id = ?');
            $updated = 0;
            foreach ($clean as $id => $ch) {
                $stmt->execute([$ch, $id]);
                $updated += $stmt->rowCount();
            }
            $pdo->commit();
        } catch (Throwable $e) {
            $pdo->rollBack();
            throw $e;
        }
        eq_log_audit_event($adminEmail, 'questions_recalc_chapters', "{$updated} chapitre(s) recalculé(s), sauvegarde {$name}", 'questions_bank');
        eq_json(['ok' => true, 'updated' => $updated, 'backup' => $name]);
        break;
    }

    case 'recalc_chapters_restore': {
        // Restaure les chapitres d'une sauvegarde chapitres-*.json (annulation d'un recalcul).
        if (!$isFullAdmin) {
            eq_fail('Réservé aux administrateurs.', 403);
        }
        $name = basename((string)($in['backup'] ?? ''));
        if (!preg_match('/^chapitres-\d{8}-\d{6}-[0-9a-f]{6}\.json$/', $name)) {
            eq_fail('Nom de sauvegarde invalide.', 400);
        }
        $path = dirname(__DIR__) . '/storage/backups/' . $name;
        $data = is_file($path) ? json_decode((string)file_get_contents($path), true) : null;
        if (!is_array($data) || !is_array($data['lignes'] ?? null)) {
            eq_fail('Sauvegarde introuvable ou illisible.', 404);
        }
        $stmt = eq_pdo()->prepare('UPDATE questions_bank SET chapitre = ?, modifie_le = NOW() WHERE id = ?');
        $restored = 0;
        foreach ($data['lignes'] as $l) {
            $stmt->execute([isset($l['chapitre']) ? (string)$l['chapitre'] : null, (int)($l['id'] ?? 0)]);
            $restored += $stmt->rowCount();
        }
        eq_log_audit_event($adminEmail, 'questions_recalc_restore', "{$restored} chapitre(s) restauré(s) depuis {$name}", 'questions_bank');
        eq_json(['ok' => true, 'restored' => $restored]);
        break;
    }

    case 'recalc_chapters_backups': {
        if (!$isFullAdmin) {
            eq_fail('Réservé aux administrateurs.', 403);
        }
        $files = glob(dirname(__DIR__) . '/storage/backups/chapitres-*.json') ?: [];
        rsort($files);
        $out = [];
        foreach (array_slice($files, 0, 30) as $f) {
            $out[] = ['name' => basename($f), 'bytes' => (int)@filesize($f), 'date' => date('c', (int)@filemtime($f))];
        }
        eq_json(['ok' => true, 'backups' => $out]);
        break;
    }

    case 'list_reports': {
        if (!eq_table_exists('signalements_questions')) {
            eq_json(['ok' => true, 'items' => [], 'openCount' => 0, 'needsMigration' => true]);
        }
        $statut = trim((string)($in['statut'] ?? 'ouvert'));
        $allowed = ['ouvert', 'corrige', 'ignore', 'all'];
        if (!in_array($statut, $allowed, true)) {
            $statut = 'ouvert';
        }
        $conds = [];
        $params = [];
        if ($statut !== 'all') {
            $conds[] = 's.statut = ?';
            $params[] = $statut;
        }
        $join = '';
        $emailCol = ', j.email AS joueur_email';
        if (!$isFullAdmin) {
            // SÉCURITÉ : un enseignant ne voit que les signalements portant sur SES questions,
            // et jamais l'e-mail de l'élève signaleur (donnée personnelle réservée aux admins).
            $join = ' JOIN questions_bank qb ON qb.id = s.question_id';
            $conds[] = 'qb.cree_par = ?';
            $params[] = eq_normalize_email($adminEmail);
            $emailCol = '';
        }
        $where = $conds ? 'WHERE ' . implode(' AND ', $conds) : '';
        $rows = eq_query(
            "SELECT s.*, j.username AS joueur_nom{$emailCol}
             FROM signalements_questions s
             LEFT JOIN joueurs j ON j.id = s.joueur_id{$join}
             {$where}
             ORDER BY s.cree_le DESC, s.id DESC
             LIMIT 150",
            $params
        )->fetchAll();
        if ($isFullAdmin) {
            $openCount = (int)eq_query("SELECT COUNT(*) FROM signalements_questions WHERE statut = 'ouvert'")->fetchColumn();
        } else {
            $openCount = (int)eq_query(
                "SELECT COUNT(*) FROM signalements_questions s JOIN questions_bank qb ON qb.id = s.question_id
                 WHERE s.statut = 'ouvert' AND qb.cree_par = ?",
                [eq_normalize_email($adminEmail)]
            )->fetchColumn();
        }
        eq_json(['ok' => true, 'items' => $rows, 'openCount' => $openCount]);
        break;
    }

    case 'resolve_report': {
        if (!eq_table_exists('signalements_questions')) {
            eq_fail('Table signalements_questions absente.', 404);
        }
        $rid = (int)($in['id'] ?? 0);
        $decision = trim((string)($in['decision'] ?? 'corrige'));
        $disableQuestion = !empty($in['disableQuestion']);
        if ($rid <= 0 || !in_array($decision, ['corrige', 'ignore', 'ouvert'], true)) {
            eq_fail('Paramètres de modération invalides.', 400);
        }
        $rep = eq_query('SELECT * FROM signalements_questions WHERE id = ?', [$rid])->fetch();
        if (!$rep) {
            eq_fail('Signalement introuvable.', 404);
        }
        // SÉCURITÉ : un enseignant ne traite (et ne désactive) que les signalements portant sur une question qu'il peut éditer
        if (!$isFullAdmin) {
            $repQid = (int)($rep['question_id'] ?? 0);
            if ($repQid <= 0 || !eq_qapi_can_edit($repQid, false, $adminEmail)) {
                eq_fail('Vous ne pouvez traiter que les signalements portant sur vos propres questions.', 403);
            }
        }
        eq_query(
            'UPDATE signalements_questions SET statut = ?, traite_par = ?, traite_le = ? WHERE id = ?',
            [$decision, $adminEmail, eq_now(), $rid]
        );
        $disabledQid = 0;
        if ($disableQuestion && !empty($rep['question_id']) && eq_table_exists('questions_bank')
            && eq_qapi_can_edit((int)$rep['question_id'], $isFullAdmin, $adminEmail)) {
            $disabledQid = (int)$rep['question_id'];
            eq_query('UPDATE questions_bank SET actif = 0, modifie_le = ? WHERE id = ?', [eq_now(), $disabledQid]);
        }
        eq_log_audit_event(
            $adminEmail,
            'report_resolved',
            "Signalement #{$rid} → {$decision}" . ($disabledQid > 0 ? " (question #{$disabledQid} désactivée)" : ''),
            'signalements_questions:' . $rid
        );
        eq_json(['ok' => true, 'id' => $rid, 'statut' => $decision, 'disabledQuestionId' => $disabledQid]);
        break;
    }

    default:
        eq_fail('Action inconnue.', 400);
}
