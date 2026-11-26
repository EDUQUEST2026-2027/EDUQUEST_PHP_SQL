<?php
/* =============================================================================
   API/QUIZ.PHP — EDUQUEST v2.1.2 — Correction SERVEUR des réponses (questions_bank)
   -----------------------------------------------------------------------------
   Empêche toute lecture des bonnes réponses dans le code source / DevTools :
   les réponses de `questions_bank` ne quittent JAMAIS le serveur avant soumission.
   Requête : POST JSON { action: 'check', bankId: 42, answer: ... }
   Réponse : { ok: true, isCorrect: bool, explanation: string, answerKey: object }
   Rate-limit : 60 soumissions / 60 s par joueur connecté ou par empreinte IP.
   ============================================================================= */

declare(strict_types=1);

require __DIR__ . '/../includes/bootstrap.php';

eq_api_init();

$in = eq_input();
$action = (string)($in['action'] ?? '');

const EQ_QUIZ_RL_WINDOW = 60;
const EQ_QUIZ_RL_MAX = 60;

$user = eq_current_user();
$rlId = $user ? ('u_' . (int)$user['id']) : ('ip_' . sha1((string)($_SERVER['REMOTE_ADDR'] ?? 'unknown')));
if (eq_counter_hit('eq_quiz:' . $rlId, EQ_QUIZ_RL_WINDOW) > EQ_QUIZ_RL_MAX) {
    eq_fail('Trop de soumissions de réponses. Ralentissez quelques secondes.', 429);
}

switch ($action) {

    case 'check': {
        $bankId = isset($in['bankId']) ? (int)$in['bankId'] : 0;
        if ($bankId <= 0) {
            eq_fail('Question introuvable.', 400);
        }
        $answer = $in['answer'] ?? null;
        $graded = eq_bank_grade_answer($bankId, $answer);
        if ($graded === null) {
            eq_fail('Question indisponible ou inactive.', 404);
        }

        // Enregistre optionnellement dans questions_historique (table n8n si présente)
        if ($user) {
            try {
                eq_query(
                    'INSERT INTO questions_historique (user_id, question_id, correct, cree_le) VALUES (?, ?, ?, ?)',
                    [(string)$user['id'], $bankId, $graded['isCorrect'] ? 1 : 0, eq_now()]
                );
            } catch (Throwable $e) {
                // Table questions_historique facultative ou schéma n8n différent : on n'interrompt pas le quiz
            }
        }

        eq_json([
            'ok'          => true,
            'isCorrect'   => (bool)$graded['isCorrect'],
            'explanation' => (string)$graded['explanation'],
            'answerKey'   => $graded['answerKey'],
        ]);
        break;
    }

    default:
        eq_fail('Action inconnue.', 400);
}
