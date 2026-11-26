<?php
/* =============================================================================
   API/AI.PHP — EDUQUEST v2.1.2 — Proxy SERVEUR Multi-IA & Coffre-fort de réponses
   -----------------------------------------------------------------------------
   Requête : POST JSON { action: 'fetch' | 'validate' | 'test', … }
   SÉCURITÉ :
     - Les clés API (OpenAI, Mistral, Groq, Gemini) et webhooks Make/n8n restent
       exclusivement en base MySQL côté serveur et ne sont JAMAIS exposés au client.
     - Protection anti-SSRF (eq_is_safe_ai_url + CURLOPT_FOLLOWLOCATION=false) :
       HTTPS obligatoire, blocage localhost, IP privées/réservées et métadonnées cloud.
     - Les réponses des questions générées par IA sont conservées uniquement en session
       serveur ($_SESSION['ai_pending'], usage unique, max 50) jusqu'à `validate`.
     - Rate-limit : 30 requêtes / 60 s par joueur ou IP (hors admin).
   ============================================================================= */

declare(strict_types=1);

require __DIR__ . '/../includes/bootstrap.php';

eq_api_init();

$in = eq_input();
$action = (string)($in['action'] ?? '');

const EQ_AI_RL_WINDOW = 60;
const EQ_AI_RL_MAX = 30;
const EQ_AI_MAX_PENDING = 50;

$user = eq_current_user();
$isAdmin = eq_is_admin($user);
$rlId = $user ? ('u_' . (int)$user['id']) : ('ip_' . sha1((string)($_SERVER['REMOTE_ADDR'] ?? 'unknown')));
if (!$isAdmin && eq_counter_hit('eq_ai:' . $rlId, EQ_AI_RL_WINDOW) > EQ_AI_RL_MAX) {
    eq_fail('Trop de requêtes IA. Réessayez dans une minute.', 429);
}

/** Protection anti-SSRF : n'autorise que les hôtes HTTPS publics (aucune IP locale/privée/cloud metadata). */
function eq_is_safe_ai_url(string $url): bool
{
    $url = trim($url);
    if ($url === '' || strlen($url) > 2048) {
        return false;
    }
    $parts = parse_url($url);
    if (!is_array($parts)) {
        return false;
    }
    $scheme = strtolower((string)($parts['scheme'] ?? ''));
    if ($scheme !== 'https') {
        return false;
    }
    $host = strtolower((string)($parts['host'] ?? ''));
    if ($host === '' || $host === 'localhost' || str_ends_with($host, '.local') || str_ends_with($host, '.internal')) {
        return false;
    }
    // Bloque les IP littérales privées ou réservées
    if (filter_var($host, FILTER_VALIDATE_IP)) {
        return filter_var($host, FILTER_VALIDATE_IP, FILTER_FLAG_NO_PRIV_RANGE | FILTER_FLAG_NO_RES_RANGE) !== false;
    }
    // Résout les enregistrements DNS et rejette toute IP privée/réservée (anti DNS-rebinding basique / metadata 169.254.169.254)
    $ips = @gethostbynamel($host);
    if (!is_array($ips) || count($ips) === 0) {
        return false;
    }
    foreach ($ips as $ip) {
        if (filter_var($ip, FILTER_VALIDATE_IP, FILTER_FLAG_NO_PRIV_RANGE | FILTER_FLAG_NO_RES_RANGE) === false) {
            return false;
        }
    }
    return true;
}

/** Exécute un POST JSON sécurisé vers un fournisseur IA externe. */
function eq_ai_http_post(string $url, array $payload, array $headers = [], int $timeoutMs = 8000): ?array
{
    if (!eq_is_safe_ai_url($url)) {
        return null;
    }
    $body = json_encode($payload, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    if (!is_string($body)) {
        return null;
    }
    $timeoutSec = max(2, min(25, (int)ceil($timeoutMs / 1000)));
    $allHeaders = array_merge(['Content-Type: application/json', 'Accept: application/json'], $headers);

    if (function_exists('curl_init')) {
        $ch = curl_init($url);
        curl_setopt_array($ch, [
            CURLOPT_POST           => true,
            CURLOPT_POSTFIELDS     => $body,
            CURLOPT_HTTPHEADER     => $allHeaders,
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_TIMEOUT        => $timeoutSec,
            CURLOPT_CONNECTTIMEOUT => min(5, $timeoutSec),
            CURLOPT_FOLLOWLOCATION => false, // évite le contournement SSRF par redirection 302
            CURLOPT_SSL_VERIFYPEER => true,
            CURLOPT_SSL_VERIFYHOST => 2,
            CURLOPT_PROTOCOLS      => CURLPROTO_HTTPS,
        ]);
        $resp = curl_exec($ch);
        $code = (int)curl_getinfo($ch, CURLINFO_HTTP_CODE);
        curl_close($ch);
        if (!is_string($resp) || $code < 200 || $code >= 300) {
            return null;
        }
        $decoded = json_decode($resp, true);
        return is_array($decoded) ? $decoded : null;
    }

    $ctx = stream_context_create([
        'http' => [
            'method'           => 'POST',
            'header'           => implode("\r\n", $allHeaders),
            'content'          => $body,
            'timeout'          => $timeoutSec,
            'follow_location'  => 0,
            'ignore_errors'    => true,
        ],
        'ssl' => [
            'verify_peer'      => true,
            'verify_peer_name' => true,
        ],
    ]);
    $resp = @file_get_contents($url, false, $ctx);
    if (!is_string($resp) || $resp === '') {
        return null;
    }
    $decoded = json_decode($resp, true);
    return is_array($decoded) ? $decoded : null;
}

/**
 * Extrait un objet JSON depuis une réponse LLM pouvant être entourée de blocs Markdown ```json.
 *
 * @param mixed $raw Réponse brute (tableau déjà décodé ou chaîne texte)
 * @return array|null Objet décodé ou null si non exploitable
 */
function eq_ai_extract_json($raw): ?array
{
    if (is_array($raw)) {
        return $raw;
    }
    if (!is_string($raw) || trim($raw) === '') {
        return null;
    }
    $txt = trim($raw);
    if (preg_match('/```(?:json)?\s*([\s\S]*?)```/i', $txt, $m)) {
        $txt = trim($m[1]);
    }
    $decoded = json_decode($txt, true);
    if (is_array($decoded)) {
        return $decoded;
    }
    $first = strpos($txt, '{');
    $last = strrpos($txt, '}');
    if ($first !== false && $last !== false && $last > $first) {
        $decoded = json_decode(substr($txt, $first, $last - $first + 1), true);
        return is_array($decoded) ? $decoded : null;
    }
    return null;
}

/**
 * Charge depuis `admin_data.aiConfig` la liste des fournisseurs IA actifs
 * (OpenAI-compatible, Gemini, webhooks Make/n8n), le timeout et la stratégie de sélection.
 *
 * @return array{providers: array<int, array>, timeout: int, strategy: string}
 */
function eq_ai_get_active_providers(): array
{
    $admin = eq_get_global_json('admin_data');
    $ai = (is_array($admin) && isset($admin['aiConfig']) && is_array($admin['aiConfig'])) ? $admin['aiConfig'] : [];
    $timeout = max(1000, min(25000, (int)($ai['fetchTimeoutMs'] ?? $ai['timeoutMs'] ?? 8000)));
    $strategy = (($ai['selectionStrategy'] ?? 'random') === 'round_robin') ? 'round_robin' : 'random';
    $active = [];
    $seen = [];

    if (isset($ai['providers']) && is_array($ai['providers'])) {
        foreach ($ai['providers'] as $p) {
            if (!is_array($p) || (isset($p['enabled']) && $p['enabled'] === false)) {
                continue;
            }
            $type = (string)($p['type'] ?? 'make_webhook');
            if ($type === 'gemini') {
                $model = preg_replace('/[^a-zA-Z0-9._-]/', '', (string)($p['model'] ?? 'gemini-2.0-flash')) ?: 'gemini-2.0-flash';
                $ep = trim((string)($p['endpoint'] ?? '')) ?: "https://generativelanguage.googleapis.com/v1beta/models/{$model}:generateContent";
                if (empty($p['apiKey']) && empty($p['endpoint'])) {
                    continue;
                }
                $p['endpoint'] = $ep;
                $active[] = $p;
                $seen[$ep] = true;
            } elseif (!empty($p['endpoint'])) {
                $active[] = $p;
                $seen[(string)$p['endpoint']] = true;
            }
        }
    }

    $genHook = trim((string)($ai['generateWebhookUrl'] ?? ''));
    if ($genHook !== '' && !isset($seen[$genHook])) {
        $active[] = [
            'id'               => 'make-legacy',
            'name'             => 'Agent IA Make',
            'type'             => 'make_webhook',
            'endpoint'         => $genHook,
            'validateEndpoint' => trim((string)($ai['validateWebhookUrl'] ?? '')),
            'weight'           => 1,
            'enabled'          => true,
        ];
    }

    return ['providers' => $active, 'timeout' => $timeout, 'strategy' => $strategy];
}

/**
 * Interroge un fournisseur IA donné (make_webhook, openai_compatible ou gemini)
 * avec le contexte pédagogique (matière, classe, palier adaptatif, questions à éviter).
 *
 * @param array $provider  Configuration complète du fournisseur (issue de MySQL)
 * @param array $ctx       Contexte de génération transmis par le jeu
 * @param int   $timeoutMs Délai maximal en millisecondes
 * @return array|null Tableau contenant `lesson` (et métadonnées Make optionnelles) ou null
 */
function eq_ai_invoke_provider(array $provider, array $ctx, int $timeoutMs): ?array
{
    $type = (string)($provider['type'] ?? 'make_webhook');
    $tierLabels = [
        'remediation'       => 'Consolidation (question accessible, notions fondamentales)',
        'standard'          => 'Standard (niveau attendu du programme officiel)',
        'approfondissement' => 'Approfondissement (question stimulante de défi)',
    ];
    $tier = (string)($ctx['difficultyTier'] ?? 'standard');
    $avoid = array_slice(array_filter((array)($ctx['avoidQuestions'] ?? []), 'is_string'), -10);
    $avoidBlock = $avoid ? ("\nQuestions déjà posées à NE PAS répéter :\n- " . implode("\n- ", $avoid)) : '';

    $system = 'Tu es un enseignant français expert pour le jeu éducatif EDUQUEST. '
        . 'Génère UNE question pédagogique rigoureuse, exacte et adaptée au programme scolaire français. '
        . 'Réponds UNIQUEMENT par un objet JSON valide sans aucun texte autour. '
        . 'Format QCM attendu : {"type":"qcm","q":"...","opts":["A","B","C","D"],"correct":0,"exp":"Explication claire en 1-2 phrases."} '
        . 'Les 4 options doivent être toutes distinctes et plausibles, et "correct" est l’indice entier (0..3) de l’unique bonne réponse.';
    $userPrompt = 'Matière : ' . eq_str_sub((string)($ctx['subjectName'] ?? $ctx['subjectId'] ?? 'maths'), 0, 80)
        . "\nClasse : " . eq_str_sub((string)($ctx['niveau'] ?? '6eme'), 0, 30) . ' (' . eq_str_sub((string)($ctx['niveauBand'] ?? 'college'), 0, 20) . ')'
        . "\nNiveau de jeu : " . ((int)($ctx['index'] ?? 0) + 1)
        . "\nDifficulté adaptative : " . ($tierLabels[$tier] ?? $tierLabels['standard'])
        . $avoidBlock;

    if ($type === 'make_webhook') {
        $data = eq_ai_http_post((string)$provider['endpoint'], [
            'subjectId'      => (string)($ctx['subjectId'] ?? ''),
            'subjectName'    => (string)($ctx['subjectName'] ?? ''),
            'index'          => (int)($ctx['index'] ?? 0),
            'niveau'         => (string)($ctx['niveau'] ?? '6eme'),
            'niveauBand'     => (string)($ctx['niveauBand'] ?? 'college'),
            'difficultyTier' => $tier,
            'avoidQuestions' => $avoid,
            'salt'           => (int)($ctx['salt'] ?? 0),
        ], [], $timeoutMs);
        if (!$data) {
            return null;
        }
        $lesson = isset($data['lesson']) && is_array($data['lesson']) ? $data['lesson'] : $data;
        return [
            'lesson'           => $lesson,
            'makeQuestionId'   => isset($data['questionId']) ? (string)$data['questionId'] : null,
            'validateEndpoint' => (string)($provider['validateEndpoint'] ?? ''),
        ];
    }

    if ($type === 'openai_compatible') {
        $headers = [];
        if (!empty($provider['apiKey'])) {
            $headers[] = 'Authorization: Bearer ' . trim((string)$provider['apiKey']);
        }
        $data = eq_ai_http_post((string)$provider['endpoint'], [
            'model'           => (string)($provider['model'] ?? 'gpt-4o-mini'),
            'temperature'     => 0.75,
            'response_format' => ['type' => 'json_object'],
            'messages'        => [
                ['role' => 'system', 'content' => $system],
                ['role' => 'user', 'content' => $userPrompt],
            ],
        ], $headers, $timeoutMs);
        $content = $data['choices'][0]['message']['content'] ?? null;
        $parsed = eq_ai_extract_json($content);
        if (!$parsed) {
            return null;
        }
        return ['lesson' => (isset($parsed['lesson']) && is_array($parsed['lesson'])) ? $parsed['lesson'] : $parsed];
    }

    if ($type === 'gemini') {
        $headers = [];
        if (!empty($provider['apiKey'])) {
            $headers[] = 'x-goog-api-key: ' . trim((string)$provider['apiKey']);
        }
        $data = eq_ai_http_post((string)$provider['endpoint'], [
            'system_instruction' => ['parts' => [['text' => $system]]],
            'contents'           => [['role' => 'user', 'parts' => [['text' => $userPrompt]]]],
            'generationConfig'   => [
                'temperature'      => 0.75,
                'responseMimeType' => 'application/json',
            ],
        ], $headers, $timeoutMs);
        $content = $data['candidates'][0]['content']['parts'][0]['text'] ?? null;
        $parsed = eq_ai_extract_json($content);
        if (!$parsed) {
            return null;
        }
        return ['lesson' => (isset($parsed['lesson']) && is_array($parsed['lesson'])) ? $parsed['lesson'] : $parsed];
    }

    return null;
}

/** Valide qu'une leçon renvoyée par l'IA est bien formée avant de la mettre en coffre-fort. */
function eq_ai_sanitize_lesson(array $lesson, int $levelIndex, bool $hasRemoteValidator): ?array
{
    $type = strtolower(trim((string)($lesson['type'] ?? 'qcm'))) ?: 'qcm';
    $q = trim((string)($lesson['q'] ?? ''));
    if ($q === '' || eq_str_len($q) > 2000) {
        return null;
    }
    $clean = [
        'type'  => $type,
        'title' => trim((string)($lesson['title'] ?? '')) ?: ('Niveau ' . ($levelIndex + 1)),
        'q'     => $q,
        'exp'   => trim((string)($lesson['exp'] ?? '')),
    ];

    if ($type === 'qcm') {
        $opts = isset($lesson['opts']) && is_array($lesson['opts'])
            ? array_values(array_filter(array_map(static fn($o) => is_scalar($o) ? trim((string)$o) : '', $lesson['opts']), static fn($o) => $o !== ''))
            : [];
        if (count($opts) < 2 || count(array_unique($opts)) !== count($opts)) {
            return null;
        }
        $clean['opts'] = $opts;
        if (isset($lesson['correct']) && is_int($lesson['correct']) || (isset($lesson['correct']) && is_numeric($lesson['correct']) && (int)$lesson['correct'] == $lesson['correct'])) {
            $c = (int)$lesson['correct'];
            if ($c < 0 || $c >= count($opts)) {
                return null;
            }
            $clean['correct'] = $c;
        } elseif (!$hasRemoteValidator) {
            return null;
        }
        return $clean;
    }

    if ($type === 'vrai_faux') {
        if (!isset($lesson['correct']) || !is_bool($lesson['correct'])) {
            return null;
        }
        $clean['correct'] = $lesson['correct'];
        return $clean;
    }

    if ($type === 'reponse_courte') {
        $acc = isset($lesson['accepted']) && is_array($lesson['accepted'])
            ? array_values(array_filter(array_map(static fn($a) => is_scalar($a) ? trim((string)$a) : '', $lesson['accepted']), static fn($a) => $a !== ''))
            : [];
        if (!$acc && !$hasRemoteValidator) {
            return null;
        }
        $clean['accepted'] = $acc;
        return $clean;
    }

    return null;
}

switch ($action) {

    case 'fetch': {
        $cfg = eq_ai_get_active_providers();
        $providers = $cfg['providers'];
        if (!$providers) {
            eq_json(['ok' => false, 'fallback' => true, 'error' => 'Aucun fournisseur IA configuré.']);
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
            'difficultyTier' => (string)($in['difficultyTier'] ?? 'standard'),
            'avoidQuestions' => is_array($in['avoidQuestions'] ?? null) ? $in['avoidQuestions'] : [],
            'salt'           => max(0, (int)($in['salt'] ?? 0)),
        ];

        foreach ($providers as $provider) {
            $res = eq_ai_invoke_provider($provider, $ctx, $cfg['timeout']);
            if (!$res || empty($res['lesson']) || !is_array($res['lesson'])) {
                continue;
            }
            $hasRemoteValidator = !empty($res['makeQuestionId']) && !empty($res['validateEndpoint']);
            $clean = eq_ai_sanitize_lesson($res['lesson'], $ctx['index'], $hasRemoteValidator);
            if (!$clean) {
                continue;
            }

            // Stocke la clé de réponse uniquement en session PHP (jamais envoyée au navigateur !)
            $qid = 'ai_' . bin2hex(random_bytes(12));
            if (!isset($_SESSION['ai_pending']) || !is_array($_SESSION['ai_pending'])) {
                $_SESSION['ai_pending'] = [];
            }
            $_SESSION['ai_pending'][$qid] = [
                'lesson'           => $clean,
                'makeQuestionId'   => $res['makeQuestionId'] ?? null,
                'validateEndpoint' => $res['validateEndpoint'] ?? '',
                'createdAt'        => time(),
            ];
            if (count($_SESSION['ai_pending']) > EQ_AI_MAX_PENDING) {
                $_SESSION['ai_pending'] = array_slice($_SESSION['ai_pending'], -EQ_AI_MAX_PENDING, null, true);
            }

            $publicLesson = [
                'type'            => $clean['type'],
                'title'           => $clean['title'],
                'q'               => $clean['q'],
                'serverValidated' => true,
                'aiQuestionId'    => $qid,
            ];
            if (isset($clean['opts'])) {
                $publicLesson['opts'] = $clean['opts'];
            }

            eq_json([
                'ok'           => true,
                'questionId'   => $qid,
                'lesson'       => $publicLesson,
                'providerId'   => (string)($provider['id'] ?? 'ai'),
                'providerName' => (string)($provider['name'] ?? 'IA distante'),
            ]);
        }

        eq_json(['ok' => false, 'fallback' => true, 'error' => 'Fournisseurs IA indisponibles.']);
        break;
    }

    case 'validate': {
        $qid = (string)($in['questionId'] ?? '');
        $answer = $in['answer'] ?? null;
        if ($qid === '' || !isset($_SESSION['ai_pending'][$qid]) || !is_array($_SESSION['ai_pending'][$qid])) {
            eq_fail('Question IA expirée ou inconnue.', 404);
        }
        $entry = $_SESSION['ai_pending'][$qid];
        unset($_SESSION['ai_pending'][$qid]); // usage unique

        // Validation distante Make si configurée
        if (!empty($entry['makeQuestionId']) && !empty($entry['validateEndpoint'])) {
            $resp = eq_ai_http_post((string)$entry['validateEndpoint'], [
                'questionId' => $entry['makeQuestionId'],
                'answer'     => $answer,
            ], [], 8000);
            if ($resp && isset($resp['isCorrect']) && is_bool($resp['isCorrect'])) {
                eq_json([
                    'ok'          => true,
                    'isCorrect'   => $resp['isCorrect'],
                    'explanation' => (string)($resp['explanation'] ?? ''),
                    'answerKey'   => is_array($resp['answerKey'] ?? null) ? $resp['answerKey'] : [],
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
        $providerId = (string)($in['providerId'] ?? '');
        $cfg = eq_ai_get_active_providers();
        $target = null;
        foreach ($cfg['providers'] as $p) {
            if ((string)($p['id'] ?? '') === $providerId) {
                $target = $p;
                break;
            }
        }
        if (!$target) {
            eq_fail('Fournisseur IA introuvable ou désactivé.', 404);
        }
        $t0 = microtime(true);
        $res = eq_ai_invoke_provider($target, [
            'subjectId'      => 'maths',
            'subjectName'    => 'Mathématiques',
            'index'          => 0,
            'niveau'         => '6eme',
            'niveauBand'     => 'college',
            'difficultyTier' => 'standard',
            'avoidQuestions' => [],
            'salt'           => time() % 1000,
        ], $cfg['timeout']);
        $ms = (int)round((microtime(true) - $t0) * 1000);
        if (!$res || empty($res['lesson'])) {
            eq_json(['ok' => false, 'latencyMs' => $ms, 'error' => 'Aucune réponse valide reçue (vérifiez URL HTTPS et clé API).']);
        }
        $clean = eq_ai_sanitize_lesson($res['lesson'], 0, !empty($res['validateEndpoint']));
        if (!$clean) {
            eq_json(['ok' => false, 'latencyMs' => $ms, 'error' => 'Format de question IA invalide.']);
        }
        eq_json(['ok' => true, 'latencyMs' => $ms, 'lesson' => ['q' => $clean['q'], 'type' => $clean['type']]]);
        break;
    }

    default:
        eq_fail('Action inconnue.', 400);
}
