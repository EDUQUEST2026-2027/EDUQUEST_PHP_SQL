<?php
/* =============================================================================
   QUESTIONS.PHP — EDUQUEST v2.1.2 — Lecture & correction SERVEUR (questions_bank)
   -----------------------------------------------------------------------------
   SÉCURITÉ DES RÉPONSES :
   - Les questions envoyées au navigateur (eq_bank_questions_public) ne contiennent
     JAMAIS bonne_reponse, correct, accepted ni explication.
   - La correction (eq_bank_grade_answer / eq_grade_lesson_server) s'exécute
     exclusivement côté serveur via api/quiz.php ou api/ai.php, avec tolérance
     orthographique (normalisation diacritiques + Levenshtein UTF-8) alignée
     sur js/quiz-engine.js.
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
    if (!is_array($decoded)) {
        return [];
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

/** Normalise une chaîne en minuscules UTF-8 sans espaces superflus en début/fin. */
function eq_bank_norm(string $s): string
{
    $s = trim($s);
    $s = function_exists('mb_strtolower') ? mb_strtolower($s, 'UTF-8') : strtolower($s);
    return $s;
}

/** Normalise une réponse texte (minuscules, sans accents, espaces compacts) comme QuizEngine.normalize. */
function eq_bank_normalize_answer(string $s): string
{
    $s = eq_bank_norm($s);
    if (class_exists('Normalizer')) {
        $nfd = Normalizer::normalize($s, Normalizer::FORM_D);
        if (is_string($nfd)) {
            $s = preg_replace('/\p{Mn}+/u', '', $nfd) ?? $s;
        }
    } else {
        $map = [
            'à' => 'a',
            'â' => 'a',
            'ä' => 'a',
            'á' => 'a',
            'ã' => 'a',
            'å' => 'a',
            'é' => 'e',
            'è' => 'e',
            'ê' => 'e',
            'ë' => 'e',
            'î' => 'i',
            'ï' => 'i',
            'ì' => 'i',
            'í' => 'i',
            'ô' => 'o',
            'ö' => 'o',
            'ò' => 'o',
            'ó' => 'o',
            'õ' => 'o',
            'ù' => 'u',
            'û' => 'u',
            'ü' => 'u',
            'ú' => 'u',
            'ç' => 'c',
            'ñ' => 'n',
            'ÿ' => 'y',
            'ý' => 'y',
            'œ' => 'oe',
            'æ' => 'ae',
        ];
        $s = strtr($s, $map);
    }
    $s = preg_replace('/\s+/u', ' ', $s) ?? $s;
    return trim($s);
}

/** Distance de Levenshtein UTF-8 (bornée à 255 caractères pour éviter toute lenteur). */
function eq_bank_levenshtein(string $a, string $b): int
{
    if ($a === $b) {
        return 0;
    }
    $a = eq_str_sub($a, 0, 255);
    $b = eq_str_sub($b, 0, 255);
    $charsA = preg_split('//u', $a, -1, PREG_SPLIT_NO_EMPTY);
    $charsB = preg_split('//u', $b, -1, PREG_SPLIT_NO_EMPTY);
    if (!is_array($charsA) || !is_array($charsB)) {
        return levenshtein(substr($a, 0, 255), substr($b, 0, 255));
    }
    $lenA = count($charsA);
    $lenB = count($charsB);
    if ($lenA === 0) {
        return $lenB;
    }
    if ($lenB === 0) {
        return $lenA;
    }
    $v0 = range(0, $lenB);
    $v1 = array_fill(0, $lenB + 1, 0);
    for ($i = 0; $i < $lenA; $i++) {
        $v1[0] = $i + 1;
        for ($j = 0; $j < $lenB; $j++) {
            $cost = ($charsA[$i] === $charsB[$j]) ? 0 : 1;
            $v1[$j + 1] = min($v1[$j] + 1, $v0[$j + 1] + 1, $v0[$j] + $cost);
        }
        $v0 = $v1;
    }
    return $v0[$lenB];
}

/** Comparaison tolérante identique à QuizEngine.isFuzzyMatch. */
function eq_bank_fuzzy_match(string $expected, string $given): bool
{
    $e = eq_bank_normalize_answer($expected);
    $g = eq_bank_normalize_answer($given);
    if ($e === '' || $g === '') {
        return false;
    }
    if ($e === $g) {
        return true;
    }
    $eLen = eq_str_len($e);
    $maxDist = $eLen >= 7 ? 2 : ($eLen >= 4 ? 1 : 0);
    return eq_bank_levenshtein($e, $g) <= $maxDist;
}

/** Normalise une difficulté (1 = Fondamentaux, 2 = Application, 3 = Approfondissement). */
function eq_bank_normalize_difficulty($raw): int
{
    if (is_numeric($raw)) {
        $n = (int)$raw;
        return max(1, min(3, $n));
    }
    $s = eq_bank_norm((string)$raw);
    if (in_array($s, ['facile', 'easy', 'debutant', 'remediation', 'consolidation', '1'], true)) {
        return 1;
    }
    if (in_array($s, ['difficile', 'hard', 'expert', 'approfondissement', '3'], true)) {
        return 3;
    }
    return 2;
}

/** Décode un JSON arbitraire (objet ou tableau) ou renvoie null. */
function eq_bank_json($raw)
{
    if ($raw === null || $raw === '') {
        return null;
    }
    $decoded = json_decode((string)$raw, true);
    return is_array($decoded) ? $decoded : null;
}

/** Convertit une ligne de questions_bank en leçon COMPLÈTE (usage serveur uniquement). */
function eq_bank_to_lesson(array $r): ?array
{
    $q = trim((string)($r['enonce'] ?? ''));
    if ($q === '') {
        return null;
    }
    $chapitre = trim((string)($r['chapitre'] ?? ''));
    $base = [
        'title'      => $chapitre !== '' ? $chapitre : 'Banque de questions',
        'chapter'    => $chapitre,
        'difficulty' => eq_bank_normalize_difficulty($r['difficulte'] ?? 1),
        'q'          => $q,
        'hint'       => trim((string)($r['indice'] ?? '')),
        'exp'        => trim((string)($r['explication'] ?? '')),
        'bankId'     => (int)($r['id'] ?? 0),
        'source'     => 'questions_bank',
    ];
    if (!empty($r['filiere'])) {
        $base['filiere'] = eq_bank_norm((string)$r['filiere']);
    }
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

    if (in_array($type, ['texte_a_trous', 'texte-a-trous', 'trous', 'fill_blank'], true)) {
        $blanksRaw = eq_bank_json($answer);
        if (!is_array($blanksRaw)) {
            $parts = eq_bank_list($answer);
            $blanksRaw = array_map(static fn($v) => [$v], $parts);
        }
        $blanks = [];
        foreach ($blanksRaw as $b) {
            $alts = is_array($b) ? array_values(array_filter(array_map('trim', array_map('strval', $b)))) : [trim((string)$b)];
            if ($alts) {
                $blanks[] = $alts;
            }
        }
        if (!$blanks) {
            return null;
        }
        $distractors = eq_bank_list($r['options'] ?? null);
        return $base + [
            'type'           => 'texte_a_trous',
            'textWithBlanks' => $q,
            'blanks'         => $blanks,
            'distractors'    => $distractors,
        ];
    }

    if (in_array($type, ['texte_a_choix', 'texte-a-choix', 'choix_deroulant', 'dropdown'], true)) {
        $choicesRaw = eq_bank_json($r['options'] ?? null);
        $blanksRaw = eq_bank_json($answer);
        if (!is_array($blanksRaw)) {
            $blanksRaw = array_map(static fn($v) => [$v], eq_bank_list($answer));
        }
        if (!is_array($choicesRaw) || !$choicesRaw || !is_array($blanksRaw) || !$blanksRaw) {
            return null;
        }
        $choices = [];
        foreach ($choicesRaw as $c) {
            if (is_array($c)) {
                $clean = array_values(array_filter(array_map('trim', array_map('strval', $c))));
                if ($clean) {
                    $choices[] = $clean;
                }
            }
        }
        $blanks = [];
        foreach ($blanksRaw as $b) {
            $alts = is_array($b) ? array_values(array_filter(array_map('trim', array_map('strval', $b)))) : [trim((string)$b)];
            if ($alts) {
                $blanks[] = $alts;
            }
        }
        if (count($choices) !== count($blanks) || !$choices) {
            return null;
        }
        return $base + [
            'type'           => 'texte_a_choix',
            'textWithBlanks' => $q,
            'choices'        => $choices,
            'blanks'         => $blanks,
        ];
    }

    if (in_array($type, ['drag_and_drop', 'drag-and-drop', 'association', 'matching'], true)) {
        $pairs = eq_bank_json($answer);
        if (!is_array($pairs) || count($pairs) < 2) {
            return null;
        }
        $cleanPairs = [];
        foreach ($pairs as $k => $v) {
            $ks = trim((string)$k);
            $vs = trim((string)$v);
            if ($ks !== '' && $vs !== '') {
                $cleanPairs[$ks] = $vs;
            }
        }
        if (count($cleanPairs) < 2) {
            return null;
        }
        $items = array_keys($cleanPairs);
        $targets = array_values($cleanPairs);
        return $base + [
            'type'    => 'drag_and_drop',
            'items'   => $items,
            'targets' => $targets,
            'pairs'   => $cleanPairs,
        ];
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
 * Retire les champs de réponse d'une leçon avant envoi au navigateur.
 * La correction se fait ensuite via POST api/quiz.php { action: 'check', bankId, answer }.
 */
function eq_lesson_to_public(array $lesson): array
{
    $type = (string)($lesson['type'] ?? 'qcm');
    $public = [
        'type'            => $type,
        'title'           => $lesson['title'] ?? 'Banque de questions',
        'chapter'         => $lesson['chapter'] ?? '',
        'difficulty'      => (int)($lesson['difficulty'] ?? 1),
        'q'               => $lesson['q'] ?? '',
        'hint'            => $lesson['hint'] ?? '',
        'bankId'          => (int)($lesson['bankId'] ?? 0),
        'source'          => $lesson['source'] ?? 'questions_bank',
        'serverValidated' => true,
    ];
    if (!empty($lesson['filiere'])) {
        $public['filiere'] = (string)$lesson['filiere'];
    }
    if ($type === 'qcm' && isset($lesson['opts']) && is_array($lesson['opts'])) {
        $public['opts'] = array_values($lesson['opts']);
    } elseif ($type === 'texte_a_trous') {
        $public['textWithBlanks'] = (string)($lesson['textWithBlanks'] ?? $lesson['q'] ?? '');
        $public['blankCount'] = is_array($lesson['blanks'] ?? null) ? count($lesson['blanks']) : 0;
        if (!empty($lesson['distractors']) && is_array($lesson['distractors'])) {
            $public['distractors'] = array_values($lesson['distractors']);
        }
    } elseif ($type === 'texte_a_choix') {
        $public['textWithBlanks'] = (string)($lesson['textWithBlanks'] ?? $lesson['q'] ?? '');
        $public['choices'] = is_array($lesson['choices'] ?? null) ? array_values($lesson['choices']) : [];
    } elseif ($type === 'drag_and_drop') {
        $public['items'] = is_array($lesson['items'] ?? null) ? array_values($lesson['items']) : [];
        $targets = is_array($lesson['targets'] ?? null) ? array_values($lesson['targets']) : [];
        // Mélange déterministe des cibles pour ne pas révéler les paires par position
        if (count($targets) > 1) {
            usort($targets, static fn($a, $b) => strcmp(md5($a . ':' . ($lesson['bankId'] ?? 0)), md5($b . ':' . ($lesson['bankId'] ?? 0))));
        }
        $public['targets'] = $targets;
    }
    return $public;
}

/**
 * Questions actives de questions_bank prêtes pour le navigateur :
 * AUCUNE bonne réponse ni explication n'est exposée dans le HTML / JS.
 * @return array<int, array{m: string, l: string, q: array}>
 */
function eq_bank_questions_public(): array
{
    try {
        $rows = eq_query(
            'SELECT * FROM questions_bank WHERE actif = 1 ORDER BY matiere, level, difficulte, id LIMIT ' . EQ_BANK_MAX_QUESTIONS
        )->fetchAll();
    } catch (Throwable $e) {
        return []; // table absente : le jeu garde ses questions intégrées
    }
    $out = [];
    foreach ($rows as $r) {
        $lesson = eq_bank_to_lesson($r);
        if ($lesson) {
            $out[] = [
                'm' => (string)$r['matiere'],
                'l' => (string)$r['level'],
                'q' => eq_lesson_to_public($lesson),
            ];
        }
    }
    return $out;
}

/** Alias de rétrocompatibilité : renvoie les versions publiques sans réponses. */
function eq_bank_questions(): array
{
    return eq_bank_questions_public();
}

/**
 * Corrige une réponse soumise contre une leçon complète (côté serveur uniquement).
 * @return array{isCorrect: bool, explanation: string, answerKey: array}
 */
function eq_grade_lesson_server(array $lesson, $submitted): array
{
    $type = (string)($lesson['type'] ?? 'qcm');
    $isCorrect = false;
    $answerKey = [];

    if ($submitted === 'TEMPS_ECOULE') {
        $isCorrect = false;
    } elseif ($type === 'qcm') {
        $correct = isset($lesson['correct']) ? (int)$lesson['correct'] : -1;
        $isCorrect = (is_int($submitted) || (is_string($submitted) && ctype_digit($submitted)))
            && (int)$submitted === $correct
            && $correct >= 0;
        $answerKey = ['correct' => $correct];
    } elseif ($type === 'vrai_faux') {
        $expected = (bool)($lesson['correct'] ?? false);
        if (is_bool($submitted)) {
            $isCorrect = ($submitted === $expected);
        } elseif (is_string($submitted)) {
            $s = strtolower(trim($submitted));
            if ($s === 'true' || $s === 'vrai' || $s === '1') {
                $isCorrect = ($expected === true);
            } elseif ($s === 'false' || $s === 'faux' || $s === '0') {
                $isCorrect = ($expected === false);
            }
        }
        $answerKey = ['correct' => $expected];
    } elseif ($type === 'reponse_courte') {
        $accepted = is_array($lesson['accepted'] ?? null) ? $lesson['accepted'] : [];
        if (is_scalar($submitted)) {
            $given = (string)$submitted;
            foreach ($accepted as $cand) {
                if (is_scalar($cand) && eq_bank_fuzzy_match((string)$cand, $given)) {
                    $isCorrect = true;
                    break;
                }
            }
        }
        $answerKey = ['accepted' => $accepted];
    } elseif ($type === 'texte_a_trous' || $type === 'texte_a_choix') {
        $blanks = is_array($lesson['blanks'] ?? null) ? $lesson['blanks'] : [];
        if (is_array($submitted) && count($submitted) === count($blanks) && count($blanks) > 0) {
            $allOk = true;
            foreach ($blanks as $idx => $acceptedList) {
                $given = is_scalar($submitted[$idx] ?? null) ? (string)$submitted[$idx] : '';
                $matched = false;
                $cands = is_array($acceptedList) ? $acceptedList : [$acceptedList];
                foreach ($cands as $cand) {
                    if ($type === 'texte_a_choix') {
                        if (eq_bank_normalize_answer((string)$cand) === eq_bank_normalize_answer($given)) {
                            $matched = true;
                            break;
                        }
                    } elseif (eq_bank_fuzzy_match((string)$cand, $given)) {
                        $matched = true;
                        break;
                    }
                }
                if (!$matched) {
                    $allOk = false;
                    break;
                }
            }
            $isCorrect = $allOk;
        }
        $answerKey = ['blanks' => $blanks];
    } elseif ($type === 'drag_and_drop') {
        $pairs = is_array($lesson['pairs'] ?? null) ? $lesson['pairs'] : [];
        if (is_array($submitted) && count($pairs) > 0 && count($submitted) === count($pairs)) {
            $allOk = true;
            foreach ($pairs as $item => $expectedTarget) {
                $givenTarget = isset($submitted[$item]) && is_scalar($submitted[$item]) ? (string)$submitted[$item] : '';
                if (eq_bank_normalize_answer($givenTarget) !== eq_bank_normalize_answer((string)$expectedTarget)) {
                    $allOk = false;
                    break;
                }
            }
            $isCorrect = $allOk;
        }
        $answerKey = ['pairs' => $pairs];
    }

    return [
        'isCorrect'   => $isCorrect,
        'explanation' => (string)($lesson['exp'] ?? ''),
        'answerKey'   => $answerKey,
    ];
}

/**
 * Charge une question par son identifiant dans questions_bank et corrige la réponse côté serveur.
 * @return array{isCorrect: bool, explanation: string, answerKey: array}|null
 */
function eq_bank_grade_answer(int $bankId, $submitted): ?array
{
    if ($bankId <= 0) {
        return null;
    }
    try {
        $row = eq_query(
            'SELECT * FROM questions_bank WHERE id = ? AND actif = 1',
            [$bankId]
        )->fetch();
    } catch (Throwable $e) {
        return null;
    }
    if (!$row) {
        return null;
    }
    $lesson = eq_bank_to_lesson($row);
    if (!$lesson) {
        return null;
    }
    return eq_grade_lesson_server($lesson, $submitted);
}
