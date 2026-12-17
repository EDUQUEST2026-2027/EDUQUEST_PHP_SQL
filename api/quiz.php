<?php
/**
 * API/QUIZ.PHP — EDUQUEST v3.3.0 — Chargement & correction serveur des questions SQL (`questions_bank`)
 *
 * Empêche toute lecture des bonnes réponses dans le code source / DevTools :
 * les réponses de `questions_bank` ne quittent JAMAIS le serveur avant soumission.
 *
 * Requêtes : POST JSON + CSRF
 *   - `{ action: 'list', matiere?, level?, filiere?, limit? }` :
 *       Charge à la demande les questions publiques SQL filtrées (sans bonnes réponses).
 *   - `{ action: 'check', bankId: 42, answer: ... }` :
 *       Corrige la réponse côté serveur et enregistre optionnellement dans `questions_historique`.
 *
 * Rate-limit : 60 requêtes / 60 s par joueur connecté ou empreinte IP.
 *
 * @package EduQuest\API
 */

declare(strict_types=1);

require __DIR__ . '/../includes/bootstrap.php';

eq_api_init();

$in = eq_input();
$action = (string)($in['action'] ?? '');

const EQ_QUIZ_RL_WINDOW = 60;
const EQ_QUIZ_RL_MAX = 60;
// Plafond quotidien de corrections (limite l'aspiration du corrigé complet de questions_bank)
const EQ_QUIZ_DAY_WINDOW = 86400;
const EQ_QUIZ_DAY_MAX_USER = 1500;
const EQ_QUIZ_DAY_MAX_GUEST = 400;

$user = eq_current_user();
if (!eq_gate_is_allowed($user)) {
    eq_fail('Accès restreint : le site est actuellement en phase de tests privés.', 503, ['gateLocked' => true]);
}

$rlId = $user ? ('u_' . (int)$user['id']) : ('ip_' . eq_counter_hash(eq_client_ip_bucket()));
if (!eq_is_admin($user) && eq_counter_hit('eq_quiz:' . $rlId, EQ_QUIZ_RL_WINDOW) > EQ_QUIZ_RL_MAX) {
    eq_fail('Trop de requêtes de quiz. Ralentissez quelques secondes.', 429);
}

switch ($action) {

    case 'list': {
        $matiere = isset($in['matiere']) && is_string($in['matiere']) && trim($in['matiere']) !== ''
            ? eq_str_sub(trim($in['matiere']), 0, 80)
            : null;
        $level = isset($in['level']) && is_string($in['level']) && trim($in['level']) !== ''
            ? eq_str_sub(trim($in['level']), 0, 32)
            : null;
        $filiere = isset($in['filiere']) && is_string($in['filiere']) && trim($in['filiere']) !== ''
            ? eq_str_sub(trim($in['filiere']), 0, 64)
            : null;
        $limit = isset($in['limit']) ? max(1, min(EQ_BANK_MAX_QUESTIONS, (int)$in['limit'])) : 500;

        $ready = eq_db_ready();
        $questions = $ready ? eq_bank_questions_public($matiere, $level, $filiere, $limit) : [];
        eq_json([
            'ok'        => true,
            'dbMode'    => $ready ? 'sql' : 'fallback',
            'questions' => $questions,
            'count'     => count($questions),
        ]);
        break;
    }

    case 'check': {
        $bankId = isset($in['bankId']) ? (int)$in['bankId'] : 0;
        if ($bankId <= 0) {
            eq_fail('Question introuvable.', 400);
        }
        if (!eq_is_admin($user)) {
            $dayMax = $user ? EQ_QUIZ_DAY_MAX_USER : EQ_QUIZ_DAY_MAX_GUEST;
            if (eq_counter_hit('eq_quiz_day:' . $rlId, EQ_QUIZ_DAY_WINDOW) > $dayMax) {
                eq_fail('Limite quotidienne de corrections atteinte. Revenez demain.', 429);
            }
        }
        $answer = $in['answer'] ?? null;
        $graded = eq_bank_grade_answer($bankId, $answer);
        if ($graded === null) {
            eq_fail('Question indisponible ou inactive.', 404);
        }
        // V-16 : le corrigé n'est renvoyé qu'APRÈS une réponse réellement soumise. Sans réponse (champ absent,
        // null, chaîne vide, tableau vide), on ne révèle ni la clé ni la correction et rien n'est enregistré.
        $hasAnswer = !($answer === null || $answer === '' || $answer === [] || (is_string($answer) && trim($answer) === ''));
        if (!$hasAnswer) {
            eq_json([
                'ok'          => true,
                'isCorrect'   => false,
                'explanation' => '',
                'answerKey'   => new stdClass(),
                'noAnswer'    => true,
            ]);
        }

        // Enregistre la réponse dans questions_historique (table canonique, exploitée par l'Espace Enseignant et Suivi & Stats)
        if ($user) {
            try {
                eq_query(
                    'INSERT INTO questions_historique (user_id, question_id, correct, cree_le) VALUES (?, ?, ?, ?)',
                    [(string)$user['id'], $bankId, $graded['isCorrect'] ? 1 : 0, eq_now()]
                );
            } catch (Throwable $e) {
                // On n'interrompt pas le quiz, mais l'échec est journalisé (il passait inaperçu)
                error_log('[EDUQUEST quiz historique] ' . $e->getMessage());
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

    case 'report_question': {
        if (eq_site_config('allowQuestionReporting', true) === false) {
            eq_fail('Le signalement de questions est temporairement désactivé par l\'administrateur.', 403);
        }
        if (!eq_db_ready() || !eq_table_exists('signalements_questions')) {
            eq_fail('Le signalement est momentanément indisponible (migration SQL requise).', 503);
        }
        if (eq_counter_hit('eq_report:' . $rlId, 3600) > 15) {
            eq_fail('Trop de signalements envoyés cette heure-ci. Réessayez plus tard.', 429);
        }
        $matiereId = eq_str_sub(trim((string)($in['matiereId'] ?? $in['matiere'] ?? '')), 0, 60);
        $niveau = eq_str_sub(trim((string)($in['niveau'] ?? $in['level'] ?? '')), 0, 50);
        $extrait = eq_str_sub(trim((string)($in['questionText'] ?? $in['enonce'] ?? '')), 0, 300);
        $motif = trim((string)($in['motif'] ?? 'erreur_reponse'));
        $allowedMotifs = ['erreur_reponse', 'faute', 'hors_programme', 'bug_affichage', 'autre'];
        if (!in_array($motif, $allowedMotifs, true)) {
            $motif = 'autre';
        }
        $commentaire = eq_str_sub(trim((string)($in['commentaire'] ?? '')), 0, 600);
        $questionId = isset($in['questionId']) && (int)$in['questionId'] > 0 ? (int)$in['questionId'] : null;
        if ($matiereId === '' || $extrait === '') {
            eq_fail('Informations de question insuffisantes pour le signalement.', 400);
        }
        eq_query(
            'INSERT INTO signalements_questions (question_id, matiere_id, niveau, question_extrait, motif, commentaire, joueur_id, statut, cree_le) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
            [$questionId, $matiereId, $niveau ?: null, $extrait, $motif, $commentaire ?: null, $user ? (int)$user['id'] : null, 'ouvert', eq_now()]
        );
        eq_json(['ok' => true, 'message' => 'Signalement enregistré. Merci pour ton aide !']);
        break;
    }

    default:
        eq_fail('Action inconnue.', 400);
}
