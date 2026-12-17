<?php
/**
 * API/AI.PHP — EDUQUEST v3.3.0 — Proxy serveur Multi-IA (n8n + LLM) & coffre-fort de réponses
 *
 * Requête : POST JSON + CSRF { action: 'fetch' | 'validate' | 'test', … }
 * Sécurité :
 *   - Toutes les clés API, webhooks n8n et jetons secrets restent côté serveur (MySQL).
 *   - Protection anti-SSRF centralisée dans `includes/n8n-client.php` (HTTPS public strict).
 *   - Les bonnes réponses des questions générées restent en session serveur (`$_SESSION['ai_pending']`).
 *   - Auto-persistance optionnelle (`autoSaveGeneratedToSql`) dans `questions_bank` avec déduplication SHA-1.
 *   - Rate-limit : 30 requêtes / 60 s par joueur ou empreinte IP (hors administrateurs).
 *
 * @package EduQuest\API
 */

declare(strict_types=1);

require __DIR__ . '/../includes/bootstrap.php';

eq_api_init();

$in = eq_input();
$action = (string)($in['action'] ?? '');

const EQ_AI_RL_WINDOW = 60;
const EQ_AI_RL_MAX = 30;
const EQ_AI_MAX_PENDING = 50;
const EQ_AI_MAX_PROVIDER_ATTEMPTS = 2;      // V-31 : au plus 2 fournisseurs essayés par demande (au lieu de tous)
const EQ_AI_GLOBAL_DAILY_DEFAULT = 2000;    // V-31 : générations par jour, tous élèves confondus (réglage admin aiDailyGlobalQuota ; 0 = illimité)

$user = eq_current_user();
$isAdmin = eq_is_admin($user);
$rlId = $user ? ('u_' . (int)$user['id']) : ('ip_' . eq_counter_hash(eq_client_ip_bucket()));
if (!$isAdmin && eq_counter_hit('eq_ai:' . $rlId, EQ_AI_RL_WINDOW) > EQ_AI_RL_MAX) {
    eq_fail('Trop de requêtes IA. Réessayez dans une minute.', 429);
}

/**
 * Convertit un palier adaptatif (`remediation`, `standard`, `approfondissement`) en difficulté SQL (1..3).
 *
 * @param string $tier Identifiant du palier adaptatif
 * @return int Niveau de difficulté (1 à 3)
 */
function eq_ai_tier_to_difficulty(string $tier): int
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

    case 'fetch': {
        // SÉCURITÉ : génération IA réservée aux comptes connectés autorisés par le portail
        // (évite l'abus anonyme de l'API payante et l'injection de contenu dans la banque partagée).
        if (!$user || !eq_gate_is_allowed($user)) {
            eq_json(['ok' => false, 'fallback' => true, 'error' => 'Connexion requise pour les questions IA.']);
        }
        // Budget quotidien par compte (limite le coût des API IA payantes) : au-delà, repli local
        if (!$isAdmin && eq_counter_hit('eq_ai_day:u_' . (int)$user['id'], 86400) > 300) {
            eq_json(['ok' => false, 'fallback' => true, 'error' => 'Quota quotidien de questions IA atteint.']);
        }
        // Quota global journalier (tous comptes non-admin) : borne le coût des API IA payantes (V-31)
        $globalQuota = eq_privacy_int('aiDailyGlobalQuota', EQ_AI_GLOBAL_DAILY_DEFAULT, 0, 100000);
        if (!$isAdmin && $globalQuota > 0 && eq_counter_hit('eq_ai_day_global:' . gmdate('Ymd'), 86400) > $globalQuota) {
            eq_json(['ok' => false, 'fallback' => true, 'error' => 'Quota quotidien global de questions IA atteint. Réessayez demain.']);
        }
        $cfg = eq_n8n_get_active_providers();
        $providers = $cfg['providers'];
        if (!$providers) {
            eq_json(['ok' => false, 'fallback' => true, 'error' => 'Aucun fournisseur IA / n8n configuré.']);
        }

        $excludeId = (string)($in['excludeProviderId'] ?? '');
        if ($excludeId !== '' && count($providers) > 1) {
            usort($providers, static fn($a, $b) => (($a['id'] ?? '') === $excludeId ? 1 : 0) <=> (($b['id'] ?? '') === $excludeId ? 1 : 0));
        } elseif ($cfg['strategy'] === 'random' && count($providers) > 1) {
            shuffle($providers);
        }

        $ctx = [
            'subjectId'      => (string)($in['subjectId'] ?? 'maths'),
            'subjectName'    => (string)($in['subjectName'] ?? ''),
            'index'          => max(0, (int)($in['index'] ?? 0)),
            'niveau'         => (string)($in['niveau'] ?? '6eme'),
            'niveauBand'     => (string)($in['niveauBand'] ?? 'college'),
            'filiere'        => (string)($in['filiere'] ?? ''),
            'chapitre'       => (string)($in['chapitre'] ?? ''),
            'difficultyTier' => (string)($in['difficultyTier'] ?? 'standard'),
            'avoidQuestions' => is_array($in['avoidQuestions'] ?? null) ? $in['avoidQuestions'] : [],
            'salt'           => max(0, (int)($in['salt'] ?? 0)),
        ];

        $attempts = 0;
        foreach ($providers as $provider) {
            // Arrêt dès le premier fournisseur qui répond (eq_json termine la requête) et après
            // EQ_AI_MAX_PROVIDER_ATTEMPTS échecs : plus de boucle sur tous les fournisseurs payants.
            if (++$attempts > EQ_AI_MAX_PROVIDER_ATTEMPTS) {
                break;
            }
            $res = eq_n8n_invoke_provider($provider, $ctx, $cfg['timeout'], $cfg['aiConfig'], 1);
            if (!$res || empty($res['lesson']) || !is_array($res['lesson'])) {
                continue;
            }
            $hasRemoteValidator = !empty($res['n8nQuestionId']) && !empty($res['validateEndpoint']);
            $clean = eq_n8n_sanitize_lesson($res['lesson'], $ctx['index'], $hasRemoteValidator);
            if (!$clean) {
                continue;
            }

            // Auto-persistance en base SQL (questions_bank) si activée et clé de réponse locale disponible
            $bankId = 0;
            $savedToSql = false;
            if ($cfg['autoSaveGeneratedToSql'] && !$hasRemoteValidator && eq_db_ready()) {
                $pType = (string)($provider['type'] ?? 'n8n_webhook');
                $row = eq_bank_lesson_to_row($clean, [
                    'matiere'    => $ctx['subjectId'],
                    'level'      => $ctx['niveau'],
                    'filiere'    => $ctx['filiere'] !== '' ? $ctx['filiere'] : null,
                    'chapitre'   => $ctx['chapitre'] !== '' ? $ctx['chapitre'] : null,
                    'difficulte' => eq_ai_tier_to_difficulty($ctx['difficultyTier']),
                    'source'     => ($pType === 'n8n_webhook' || $pType === 'make_webhook') ? 'n8n' : 'ai',
                    // V-18 : identifiant interne (« eleve#12 ») au lieu de l'e-mail, visible de tout le personnel
                    'cree_par'   => $user
                        ? (($isAdmin || eq_is_teacher($user)) ? (string)$user['email'] : ('eleve#' . (int)$user['id']))
                        : 'system',
                    // SÉCURITÉ : une question générée à la demande d'un élève (contexte influençable
                    // côté client) reste inactive jusqu'à validation par un administrateur.
                    'actif'      => $isAdmin ? 1 : 0,
                ]);
                if ($row !== null) {
                    $ins = eq_bank_insert_question($row, true);
                    if ($ins['ok'] && $ins['id'] > 0) {
                        $bankId = (int)$ins['id'];
                        $savedToSql = !$ins['duplicate'];
                    }
                }
            }

            // Stocke la clé de réponse uniquement en session PHP (jamais exposée au navigateur)
            $qid = 'ai_' . bin2hex(random_bytes(12));
            if (!isset($_SESSION['ai_pending']) || !is_array($_SESSION['ai_pending'])) {
                $_SESSION['ai_pending'] = [];
            }
            $_SESSION['ai_pending'][$qid] = [
                'lesson'           => $clean,
                'n8nQuestionId'    => $res['n8nQuestionId'] ?? null,
                'validateEndpoint' => $res['validateEndpoint'] ?? '',
                'authHeaders'      => is_array($res['authHeaders'] ?? null) ? $res['authHeaders'] : [],
                'bankId'           => $bankId,
                'createdAt'        => time(),
            ];
            if (count($_SESSION['ai_pending']) > EQ_AI_MAX_PENDING) {
                $_SESSION['ai_pending'] = array_slice($_SESSION['ai_pending'], -EQ_AI_MAX_PENDING, null, true);
            }

            $publicLesson = eq_lesson_to_public($clean);
            $publicLesson['serverValidated'] = true;
            $publicLesson['aiQuestionId'] = $qid;
            if ($bankId > 0 && !$hasRemoteValidator && $isAdmin) {
                $publicLesson['bankId'] = $bankId;
            }

            eq_json([
                'ok'           => true,
                'questionId'   => $qid,
                'bankId'       => ($bankId > 0 && $isAdmin) ? $bankId : null,
                'savedToSql'   => $savedToSql,
                'lesson'       => $publicLesson,
                'providerId'   => (string)($provider['id'] ?? 'n8n-default'),
                'providerName' => (string)($provider['name'] ?? 'Workflow IA n8n'),
            ]);
        }

        eq_json(['ok' => false, 'fallback' => true, 'error' => 'Fournisseurs IA / n8n indisponibles.']);
        break;
    }

    case 'validate': {
        $qid = (string)($in['questionId'] ?? '');
        $answer = $in['answer'] ?? null;
        if ($qid === '' || !isset($_SESSION['ai_pending'][$qid]) || !is_array($_SESSION['ai_pending'][$qid])) {
            eq_fail('Question IA expirée ou inconnue.', 404);
        }
        // V-16 : sans réponse soumise, ni corrigé ni consommation de la question
        if ($answer === null || $answer === '' || $answer === [] || (is_string($answer) && trim($answer) === '')) {
            eq_json(['ok' => true, 'isCorrect' => false, 'explanation' => '', 'answerKey' => new stdClass(), 'noAnswer' => true]);
        }
        $entry = $_SESSION['ai_pending'][$qid];
        unset($_SESSION['ai_pending'][$qid]); // usage unique

        // Validation distante n8n si configurée (avec en-tête secret)
        if (!empty($entry['n8nQuestionId']) && !empty($entry['validateEndpoint'])) {
            $headers = is_array($entry['authHeaders'] ?? null) ? $entry['authHeaders'] : [];
            $resp = eq_n8n_http_post((string)$entry['validateEndpoint'], [
                'questionId' => $entry['n8nQuestionId'],
                'answer'     => $answer,
            ], $headers, 8000);
            if ($resp['ok'] && is_array($resp['data']) && isset($resp['data']['isCorrect']) && is_bool($resp['data']['isCorrect'])) {
                $d = $resp['data'];
                eq_json([
                    'ok'          => true,
                    'isCorrect'   => $d['isCorrect'],
                    'explanation' => (string)($d['explanation'] ?? ''),
                    'answerKey'   => is_array($d['answerKey'] ?? null) ? $d['answerKey'] : [],
                ]);
            }
        }

        $graded = eq_grade_lesson_server($entry['lesson'], $answer);
        eq_json([
            'ok'          => true,
            'isCorrect'   => (bool)$graded['isCorrect'],
            'explanation' => (string)$graded['explanation'],
            'answerKey'   => $graded['answerKey'],
        ]);
        break;
    }

    case 'test': {
        if (!$isAdmin) {
            eq_fail('Accès réservé aux administrateurs.', 403);
        }
        $providerId = trim((string)($in['providerId'] ?? ''));
        $cfg = eq_n8n_get_active_providers();
        $target = null;
        if ($providerId !== '') {
            foreach ($cfg['providers'] as $p) {
                if ((string)($p['id'] ?? '') === $providerId) {
                    $target = $p;
                    break;
                }
            }
        } elseif (!empty($cfg['providers'])) {
            $target = $cfg['providers'][0];
        }

        if (!$target) {
            eq_fail('Fournisseur IA / n8n introuvable ou désactivé.', 404);
        }

        $t0 = microtime(true);
        $res = eq_n8n_invoke_provider($target, [
            'subjectId'      => 'maths',
            'subjectName'    => 'Mathématiques',
            'index'          => 0,
            'niveau'         => '6eme',
            'niveauBand'     => 'college',
            'difficultyTier' => 'standard',
            'avoidQuestions' => [],
            'salt'           => time() % 1000,
        ], $cfg['timeout'], $cfg['aiConfig'], 1);
        $ms = (int)round((microtime(true) - $t0) * 1000);

        if (!$res || empty($res['lesson'])) {
            eq_json([
                'ok'        => false,
                'latencyMs' => $ms,
                'error'     => 'Aucune réponse valide reçue (vérifiez URL HTTPS, en-tête secret n8n ou clé API).',
            ]);
        }
        $clean = eq_n8n_sanitize_lesson($res['lesson'], 0, !empty($res['validateEndpoint']));
        if (!$clean) {
            eq_json([
                'ok'        => false,
                'latencyMs' => $ms,
                'error'     => 'Format de question retourné par n8n/IA invalide.',
            ]);
        }

        eq_json([
            'ok'           => true,
            'latencyMs'    => $ms,
            'providerId'   => (string)($target['id'] ?? 'n8n-default'),
            'providerName' => (string)($target['name'] ?? 'Workflow IA n8n'),
            'lesson'       => ['q' => $clean['q'], 'type' => $clean['type']],
        ]);
        break;
    }

    default:
        eq_fail('Action inconnue.', 400);
}
