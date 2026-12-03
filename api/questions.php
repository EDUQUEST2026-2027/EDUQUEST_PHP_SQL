<?php
/**
 * API/QUESTIONS.PHP — EDUQUEST v3.0.0 — Administration SQL de `questions_bank` & génération n8n
 *
 * Accès réservé exclusivement aux administrateurs authentifiés (session + PIN validé + CSRF).
 *
 * Requêtes : POST JSON + CSRF
 *   - `{ action: 'list', filters?, limit?, offset? }`
 *   - `{ action: 'create', question: { ... } }`
 *   - `{ action: 'update', id, question: { ... } }`
 *   - `{ action: 'delete', id | ids[] }`
 *   - `{ action: 'toggle', id, actif }`
 *   - `{ action: 'generate_n8n', matiere, level, filiere?, chapitre?, difficultyTier?, type?, count?, providerId? }`
 *   - `{ action: 'import_batch', items[], matiere?, level?, filiere? }`
 *
 * @package EduQuest\API
 */

declare(strict_types=1);

require __DIR__ . '/../includes/bootstrap.php';

// Autorise jusqu'à 512 Ko pour l'import par lot depuis la banque JS de secours
eq_api_init(524288);

$admin = eq_current_user();
if (!$admin || !eq_is_admin($admin)) {
    eq_fail('Accès réservé aux administrateurs.', 403);
}
$adminEmail = (string)$admin['email'];

$in = eq_input(524288);
$action = (string)($in['action'] ?? '');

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
            if (eq_bank_delete_question($id)) {
                $deleted++;
            }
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
        $matiere = trim((string)($in['matiere'] ?? $in['subjectId'] ?? ''));
        $level = trim((string)($in['level'] ?? $in['niveau'] ?? '6eme'));
        if ($matiere === '') {
            eq_fail('Choisissez une matière pour la génération n8n.', 400);
        }
        $count = max(1, min(20, (int)($in['count'] ?? 5)));
        $tier = (string)($in['difficultyTier'] ?? 'standard');
        $filiere = trim((string)($in['filiere'] ?? ''));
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

    default:
        eq_fail('Action inconnue.', 400);
}
