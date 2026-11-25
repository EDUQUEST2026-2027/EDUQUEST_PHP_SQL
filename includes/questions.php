<?php
/* =============================================================================
   QUESTIONS.PHP — Lecture de la table questions_bank (workflow n8n)
   -----------------------------------------------------------------------------
   Les questions actives (actif = 1) sont converties au format des leçons du jeu
   puis envoyées au navigateur. app.js les ajoute aux questions intégrées de la
   matière (même identifiant ou même nom) pour la classe correspondante (level).

   Conversion des types :
     qcm                         → { type: 'qcm', opts: [...], correct: index }
     vrai_faux                   → { type: 'vrai_faux', correct: true|false }
     ouvert / reponse_courte     → { type: 'reponse_courte', accepted: [...] }
   ============================================================================= */

const EQ_BANK_MAX_QUESTIONS = 3000;

/** Décode un champ JSON array (ou une liste « a | b | c ») en tableau de chaînes. */
function eq_bank_list($raw): array
{
    if ($raw === null || $raw === '') {
        return [];
    }
    $decoded = json_decode((string)$raw, true);
    if (!is_array($decoded)) {
        $decoded = preg_split('/\s*\|\s*/', (string)$raw);
    }
    $out = [];
    foreach ($decoded as $item) {
        if (is_array($item)) { // ex. [{"texte": "…"}] : on garde la première valeur textuelle
            $item = current(array_filter($item, 'is_scalar'));
        }
        if (is_scalar($item) && trim((string)$item) !== '') {
            $out[] = trim((string)$item);
        }
    }
    return $out;
}

function eq_bank_norm(string $s): string
{
    $s = function_exists('mb_strtolower') ? mb_strtolower(trim($s), 'UTF-8') : strtolower(trim($s));
    return $s;
}

/** Convertit une ligne de questions_bank en leçon du jeu (ou null si inexploitable). */
function eq_bank_to_lesson(array $r): ?array
{
    $q = trim((string)$r['enonce']);
    if ($q === '') {
        return null;
    }
    $base = [
        'title'  => trim((string)($r['chapitre'] ?? '')) ?: 'Banque de questions',
        'q'      => $q,
        'exp'    => trim((string)($r['explication'] ?? '')),
        'bankId' => (int)$r['id'],
        'source' => 'questions_bank',
    ];
    $type = eq_bank_norm((string)($r['type'] ?? 'qcm'));
    $answer = trim((string)($r['bonne_reponse'] ?? ''));

    if (in_array($type, ['vrai_faux', 'vrai-faux', 'vraifaux', 'vf', 'true_false', 'boolean'], true)) {
        $a = eq_bank_norm($answer);
        if (in_array($a, ['vrai', 'true', '1', 'oui', 'v'], true)) {
            return $base + ['type' => 'vrai_faux', 'correct' => true];
        }
        if (in_array($a, ['faux', 'false', '0', 'non', 'f'], true)) {
            return $base + ['type' => 'vrai_faux', 'correct' => false];
        }
        return null;
    }

    $accepted = eq_bank_list($r['reponses_acceptees'] ?? null);
    if ($answer !== '') {
        array_unshift($accepted, $answer);
    }
    $accepted = array_values(array_unique($accepted));

    if (in_array($type, ['ouvert', 'reponse_courte', 'open', 'courte', 'short'], true)) {
        return $accepted ? $base + ['type' => 'reponse_courte', 'accepted' => $accepted] : null;
    }

    // QCM (type par défaut)
    $opts = eq_bank_list($r['options'] ?? null);
    if (count($opts) < 2) {
        return $accepted ? $base + ['type' => 'reponse_courte', 'accepted' => $accepted] : null;
    }
    $correct = null;
    foreach ($opts as $i => $opt) {
        if (eq_bank_norm($opt) === eq_bank_norm($answer)) {
            $correct = $i;
            break;
        }
    }
    if ($correct === null && preg_match('/^[A-Za-z]$/', $answer)) {   // « B » → 2e option
        $idx = ord(strtoupper($answer)) - ord('A');
        $correct = $idx < count($opts) ? $idx : null;
    }
    if ($correct === null && ctype_digit($answer) && (int)$answer < count($opts)) { // index 0-based
        $correct = (int)$answer;
    }
    if ($correct === null) {
        return null;
    }
    return $base + ['type' => 'qcm', 'opts' => $opts, 'correct' => $correct];
}

/**
 * Questions actives de questions_bank, prêtes pour le jeu.
 * @return array<int, array{m: string, l: string, q: array}>  m = matière, l = classe (level), q = leçon
 */
function eq_bank_questions(): array
{
    try {
        $rows = eq_query(
            'SELECT id, matiere, level, enonce, type, options, bonne_reponse, reponses_acceptees, explication, chapitre
             FROM questions_bank WHERE actif = 1 ORDER BY matiere, level, difficulte, id LIMIT ' . EQ_BANK_MAX_QUESTIONS
        )->fetchAll();
    } catch (Throwable $e) {
        return []; // table absente : le jeu garde ses questions intégrées
    }
    $out = [];
    foreach ($rows as $r) {
        $lesson = eq_bank_to_lesson($r);
        if ($lesson) {
            $out[] = ['m' => (string)$r['matiere'], 'l' => (string)$r['level'], 'q' => $lesson];
        }
    }
    return $out;
}
