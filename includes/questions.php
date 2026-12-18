<?php
/* =============================================================================
   QUESTIONS.PHP — EDUQUEST v3.4.0 — Banque SQL prioritaire & correction SERVEUR
   -----------------------------------------------------------------------------
   SÉCURITÉ DES RÉPONSES :
   - Les questions envoyées au navigateur (eq_bank_questions_public) ne contiennent
     JAMAIS bonne_reponse, correct, accepted ni explication.
   - La correction (eq_bank_grade_answer / eq_grade_lesson_server) s'exécute
     exclusivement côté serveur via api/quiz.php ou api/ai.php, avec tolérance
     orthographique (normalisation diacritiques + Levenshtein UTF-8).

   GESTION SQL-FIRST & n8n (v3.0.0) :
   - Lecture filtrable (matière / classe / filière) sur colonnes explicites (sans SELECT *).
   - CRUD administrateur complet + déduplication par empreinte SHA-1 (`question_hash`).
   - Persistance directe des questions générées par n8n ou importées du secours JS.
   ============================================================================= */

declare(strict_types=1);

const EQ_BANK_MAX_QUESTIONS = 3000;

/**
 * Décode un champ JSON array (ou une liste séparée par « | ») en tableau de chaînes propres.
 *
 * @param mixed $raw Valeur brute issue de SQL ou JSON
 * @return string[]
 */
function eq_bank_list($raw): array
{
    if ($raw === null || $raw === '') {
        return [];
    }
    if (is_array($raw)) {
        $decoded = $raw;
    } else {
        $decoded = json_decode((string)$raw, true);
        if (!is_array($decoded)) {
            $decoded = preg_split('/\s*\|\s*/', (string)$raw);
        }
    }
    if (!is_array($decoded)) {
        return [];
    }
    $out = [];
    foreach ($decoded as $item) {
        if (is_array($item)) {
            $item = current(array_filter($item, 'is_scalar'));
        }
        if (is_scalar($item) && trim((string)$item) !== '') {
            $out[] = trim((string)$item);
        }
    }
    return $out;
}

/**
 * Normalise une chaîne en minuscules UTF-8 sans espaces superflus.
 *
 * @param string $s Chaîne brute
 * @return string
 */
function eq_bank_norm(string $s): string
{
    $s = trim($s);
    return function_exists('mb_strtolower') ? mb_strtolower($s, 'UTF-8') : strtolower($s);
}

/**
 * Normalise une réponse texte (minuscules, sans accents, espaces compacts) comme QuizEngine.normalize.
 *
 * @param string $s Réponse brute
 * @return string
 */
function eq_bank_normalize_answer(string $s): string
{
    $s = eq_bank_norm($s);
    if (class_exists('Normalizer') && function_exists('normalizer_normalize')) { // V-47 : extension intl facultative
        $nfd = Normalizer::normalize($s, Normalizer::FORM_D);
        if (is_string($nfd)) {
            $s = preg_replace('/\p{Mn}+/u', '', $nfd) ?? $s;
        }
    } else {
        $map = [
            'à' => 'a', 'â' => 'a', 'ä' => 'a', 'á' => 'a', 'ã' => 'a', 'å' => 'a',
            'é' => 'e', 'è' => 'e', 'ê' => 'e', 'ë' => 'e',
            'î' => 'i', 'ï' => 'i', 'ì' => 'i', 'í' => 'i',
            'ô' => 'o', 'ö' => 'o', 'ò' => 'o', 'ó' => 'o', 'õ' => 'o',
            'ù' => 'u', 'û' => 'u', 'ü' => 'u', 'ú' => 'u',
            'ç' => 'c', 'ñ' => 'n', 'ÿ' => 'y', 'ý' => 'y', 'œ' => 'oe', 'æ' => 'ae',
        ];
        $s = strtr($s, $map);
    }
    $s = preg_replace('/\s+/u', ' ', $s) ?? $s;
    return trim($s);
}

/**
 * Calcule la distance de Levenshtein UTF-8 (bornée à 255 caractères).
 *
 * @param string $a Chaîne 1
 * @param string $b Chaîne 2
 * @return int Distance d'édition
 */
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

/**
 * Comparaison orthographique tolérante identique à QuizEngine.isFuzzyMatch.
 *
 * @param string $expected Réponse attendue
 * @param string $given    Réponse saisie par l'élève
 * @return bool
 */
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

/**
 * Normalise une difficulté sur l'échelle 1..3 (Fondamentaux / Application / Approfondissement).
 *
 * @param mixed $raw Entier ou libellé texte
 * @return int 1, 2 ou 3
 */
function eq_bank_normalize_difficulty($raw): int
{
    if (is_numeric($raw)) {
        return max(1, min(3, (int)$raw));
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

/**
 * Décode un JSON arbitraire (objet ou tableau) ou renvoie null.
 *
 * @param mixed $raw Chaîne JSON ou tableau
 * @return array|null
 */
function eq_bank_json($raw): ?array
{
    if (is_array($raw)) {
        return $raw;
    }
    if ($raw === null || $raw === '') {
        return null;
    }
    $decoded = json_decode((string)$raw, true);
    return is_array($decoded) ? $decoded : null;
}

/**
 * Énoncé SQL d'une question à trous / à choix.
 *
 * Le texte à trous seul (« Résultat exact : ___. ») perdait la consigne du générateur
 * (« Simplifie √45… ») : 9 questions vides étaient arrivées ainsi en production. Quand le
 * texte à trous n'a presque pas de contexte et ne reprend pas la consigne, on garde les deux.
 *
 * @param string $q   Consigne (`q`) de la leçon
 * @param string $twb Texte à trous (`textWithBlanks`)
 * @return string Énoncé à enregistrer
 */
function eq_bank_blank_enonce(string $q, string $twb): string
{
    $q = trim($q);
    $twb = trim($twb);
    if ($twb === '') {
        return $q;
    }
    if ($q === '' || mb_stripos($twb, $q) !== false) {
        return $twb;
    }
    $context = trim((string)preg_replace('/_{2,}|[\s.:;,!?…-]+/u', ' ', $twb));
    if (mb_strlen($context) < 40) {
        return $q . ' — ' . $twb;
    }
    return $twb;
}

/**
 * Calcule l'empreinte SHA-1 anti-doublon d'une question (`matiere|level|enonce_normalise`).
 *
 * @param string $matiere Identifiant de matière
 * @param string $level   Identifiant de classe
 * @param string $enonce  Énoncé de la question
 * @return string Empreinte SHA-1 de 40 caractères hexadécimaux
 */
function eq_question_hash(string $matiere, string $level, string $enonce): string
{
    $normQ = eq_bank_norm((string)preg_replace('/\s+/u', ' ', trim($enonce)));
    return sha1(eq_bank_norm($matiere) . '|' . eq_bank_norm($level) . '|' . $normQ);
}

/**
 * Convertit une ligne SQL de `questions_bank` en leçon COMPLÈTE (usage serveur uniquement).
 *
 * @param array<string, mixed> $r Ligne SQL
 * @return array<string, mixed>|null Leçon prête pour correction ou projection publique
 */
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
        'source'     => !empty($r['source']) ? (string)$r['source'] : 'questions_bank',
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
            $blanksRaw = array_map(static fn($v) => [$v], eq_bank_list($answer));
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
        return $base + [
            'type'           => 'texte_a_trous',
            'textWithBlanks' => $q,
            'blanks'         => $blanks,
            'distractors'    => eq_bank_list($r['options'] ?? null),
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
        return $base + [
            'type'    => 'drag_and_drop',
            'items'   => array_keys($cleanPairs),
            'targets' => array_values($cleanPairs),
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
    if ($correct === null && preg_match('/^[A-Za-z]$/', $answer)) {
        $idx = ord(strtoupper($answer)) - ord('A');
        $correct = $idx < count($opts) ? $idx : null;
    }
    if ($correct === null && ctype_digit($answer) && (int)$answer < count($opts)) {
        $correct = (int)$answer;
    }
    if ($correct === null) {
        return null;
    }
    return $base + ['type' => 'qcm', 'opts' => $opts, 'correct' => $correct];
}

/**
 * Retire les champs de réponse d'une leçon avant envoi au navigateur.
 * La correction se fait côté serveur via POST api/quiz.php { action: 'check', bankId, answer }.
 *
 * @param array<string, mixed> $lesson Leçon complète serveur
 * @return array<string, mixed> Leçon publique expurgée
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
        if (count($targets) > 1) {
            usort($targets, static fn($a, $b) => strcmp(md5($a . ':' . ($lesson['bankId'] ?? 0)), md5($b . ':' . ($lesson['bankId'] ?? 0))));
        }
        $public['targets'] = $targets;
    }
    return $public;
}

/**
 * Empreinte courte des questions publiques d'une matière / classe (cache de questions-data.php).
 * Change dès qu'une question est ajoutée, modifiée, (dés)activée ou supprimée, ou que le code change.
 *
 * @param string|null $matiere Matière (ou null pour toutes)
 * @param string|null $level   Classe (ou null pour toutes)
 * @return string 16 caractères hexadécimaux
 */
function eq_bank_public_fingerprint(?string $matiere, ?string $level): string
{
    $where = ['1=1'];
    $params = [];
    if ($matiere !== null && $matiere !== '') {
        $where[] = 'matiere = ?';
        $params[] = $matiere;
    }
    if ($level !== null && $level !== '') {
        $where[] = 'level = ?';
        $params[] = $level;
    }
    $sig = '';
    try {
        // Toutes les lignes (actives ou non) : une désactivation change SUM(actif) ou MAX(modifie_le)
        $r = eq_query(
            'SELECT COUNT(*) AS n, SUM(actif) AS a, MAX(id) AS mx, MAX(modifie_le) AS mod_le FROM questions_bank WHERE ' . implode(' AND ', $where),
            $params
        )->fetch();
        $sig = implode('|', array_map('strval', $r ?: []));
    } catch (Throwable $e) {
        $sig = 'err';
    }
    return substr(sha1(EQ_VERSION . '|' . (string)@filemtime(__FILE__) . '|' . $matiere . '|' . $level . '|' . $sig), 0, 16);
}

/**
 * Retourne les questions actives de `questions_bank` prêtes pour le navigateur
 * (SANS aucune bonne réponse ni explication), avec filtrage optionnel pour limiter la bande passante.
 *
 * @param string|null $matiere Filtre matière optionnel (ex. 'maths')
 * @param string|null $level   Filtre classe optionnel (ex. '6eme')
 * @param string|null $filiere Filtre filière optionnel (retourne 'all', NULL ou la filière demandée)
 * @param int         $limit   Plafond de lignes retournées
 * @return array<int, array{m: string, l: string, q: array<string, mixed>}>
 */
function eq_bank_questions_public(?string $matiere = null, ?string $level = null, ?string $filiere = null, int $limit = EQ_BANK_MAX_QUESTIONS): array
{
    $limit = max(1, min(EQ_BANK_MAX_QUESTIONS, $limit));
    $where = ['actif = 1'];
    $params = [];

    if ($matiere !== null && trim($matiere) !== '' && preg_match('/^[a-zA-Z0-9_-]{1,100}$/', trim($matiere))) {
        $where[] = 'matiere = ?';
        $params[] = trim($matiere);
    }
    if ($level !== null && trim($level) !== '' && preg_match('/^[a-zA-Z0-9_-]{1,50}$/', trim($level))) {
        $where[] = 'level = ?';
        $params[] = trim($level);
    }
    if ($filiere !== null && trim($filiere) !== '' && preg_match('/^[a-zA-Z0-9_-]{1,50}$/', trim($filiere))) {
        $where[] = "(filiere IS NULL OR filiere = '' OR filiere = 'all' OR filiere = ?)";
        $params[] = eq_bank_norm($filiere);
    }

    $hasV3Cols = eq_column_exists('questions_bank', 'ordre') && eq_column_exists('questions_bank', 'source');
    $cols = $hasV3Cols
        ? 'id, matiere, level, filiere, chapitre, difficulte, type, enonce, options, bonne_reponse, reponses_acceptees, explication, indice, source, ordre'
        : 'id, matiere, level, filiere, chapitre, difficulte, type, enonce, options, bonne_reponse, reponses_acceptees, explication, indice';
    $orderSql = $hasV3Cols ? 'ORDER BY matiere, level, ordre ASC, difficulte ASC, id ASC' : 'ORDER BY matiere, level, difficulte ASC, id ASC';

    try {
        $sql = 'SELECT ' . $cols . ' FROM questions_bank WHERE ' . implode(' AND ', $where) . ' ' . $orderSql . ' LIMIT ' . $limit;
        $rows = eq_query($sql, $params)->fetchAll();
    } catch (Throwable $e) {
        return [];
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

/* ---------------------------------------------------------------------------
   CRUD & PERSISTANCE SQL (PANNEAU ADMIN, GÉNÉRATION n8n & IMPORT JS)
   --------------------------------------------------------------------------- */

/**
 * Convertit une leçon normalisée (issue de n8n, du panel admin ou du JS) en ligne prête
 * pour `INSERT/UPDATE` dans `questions_bank` (prend en charge les 6 formats de quiz).
 *
 * @param array<string, mixed> $lesson Leçon structurée
 * @param array<string, mixed> $meta   Métadonnées : matiere, level, filiere, chapitre, difficulte, source, cree_par, ordre, actif
 * @return array<string, mixed>|null Colonnes SQL normalisées ou null si invalide
 */
function eq_bank_lesson_to_row(array $lesson, array $meta = []): ?array
{
    $matiere = eq_str_sub(trim((string)($meta['matiere'] ?? $lesson['matiere'] ?? $lesson['subjectId'] ?? '')), 0, 100);
    $level = eq_str_sub(trim((string)($meta['level'] ?? $lesson['level'] ?? $lesson['niveau'] ?? '')), 0, 50);
    if ($matiere === '' || $level === '' || !preg_match('/^[a-zA-Z0-9_-]{1,100}$/', $matiere) || !preg_match('/^[a-zA-Z0-9_-]{1,50}$/', $level)) {
        return null;
    }

    $sanitized = function_exists('eq_n8n_sanitize_lesson')
        ? eq_n8n_sanitize_lesson($lesson, 0, false)
        : $lesson;
    if (!is_array($sanitized) || empty($sanitized['q'])) {
        return null;
    }

    $type = (string)$sanitized['type'];
    $enonce = eq_str_sub(trim((string)$sanitized['q']), 0, 4000);
    $optionsSql = null;
    $bonneReponseSql = null;
    $acceptedSql = null;

    if ($type === 'qcm') {
        $opts = is_array($sanitized['opts'] ?? null) ? array_values($sanitized['opts']) : [];
        $correctIdx = isset($sanitized['correct']) ? (int)$sanitized['correct'] : -1;
        if (count($opts) < 2 || $correctIdx < 0 || $correctIdx >= count($opts)) {
            return null;
        }
        $optionsSql = json_encode($opts, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
        $bonneReponseSql = (string)$opts[$correctIdx];
    } elseif ($type === 'vrai_faux') {
        if (!array_key_exists('correct', $sanitized) || !is_bool($sanitized['correct'])) {
            return null;
        }
        $bonneReponseSql = $sanitized['correct'] ? 'vrai' : 'faux';
    } elseif ($type === 'reponse_courte') {
        $acc = is_array($sanitized['accepted'] ?? null) ? array_values($sanitized['accepted']) : [];
        if (!$acc) {
            return null;
        }
        $bonneReponseSql = (string)$acc[0];
        $acceptedSql = json_encode($acc, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    } elseif ($type === 'texte_a_trous') {
        $blanks = is_array($sanitized['blanks'] ?? null) ? array_values($sanitized['blanks']) : [];
        if (!$blanks) {
            return null;
        }
        $enonce = eq_str_sub(eq_bank_blank_enonce($enonce, (string)($sanitized['textWithBlanks'] ?? '')), 0, 4000);
        $bonneReponseSql = json_encode($blanks, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
        $distractors = is_array($sanitized['distractors'] ?? null) ? array_values($sanitized['distractors']) : [];
        $optionsSql = $distractors ? json_encode($distractors, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES) : null;
    } elseif ($type === 'texte_a_choix') {
        $choices = is_array($sanitized['choices'] ?? null) ? array_values($sanitized['choices']) : [];
        $blanks = is_array($sanitized['blanks'] ?? null) ? array_values($sanitized['blanks']) : [];
        if (!$choices || count($choices) !== count($blanks)) {
            return null;
        }
        $enonce = eq_str_sub(eq_bank_blank_enonce($enonce, (string)($sanitized['textWithBlanks'] ?? '')), 0, 4000);
        $optionsSql = json_encode($choices, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
        $bonneReponseSql = json_encode($blanks, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    } elseif ($type === 'drag_and_drop') {
        $pairs = is_array($sanitized['pairs'] ?? null) ? $sanitized['pairs'] : [];
        if (count($pairs) < 2) {
            return null;
        }
        $bonneReponseSql = json_encode($pairs, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    } else {
        return null;
    }

    $filiereRaw = trim((string)($meta['filiere'] ?? $lesson['filiere'] ?? ''));
    $filiere = ($filiereRaw !== '' && preg_match('/^[a-zA-Z0-9_-]{1,50}$/', $filiereRaw)) ? eq_bank_norm($filiereRaw) : null;
    $chapitre = eq_str_sub(trim((string)($meta['chapitre'] ?? $sanitized['chapter'] ?? $sanitized['title'] ?? '')), 0, 150);
    $sourceRaw = trim((string)($meta['source'] ?? 'manual'));
    $source = in_array($sourceRaw, ['manual', 'n8n', 'ai', 'import_js', 'import_file'], true) ? $sourceRaw : 'manual';

    return [
        'matiere'            => $matiere,
        'level'              => $level,
        'filiere'            => $filiere,
        'chapitre'           => $chapitre !== '' ? $chapitre : null,
        'difficulte'         => eq_bank_normalize_difficulty($meta['difficulte'] ?? $sanitized['difficulty'] ?? 1),
        'type'               => $type,
        'enonce'             => $enonce,
        'options'            => $optionsSql,
        'bonne_reponse'      => $bonneReponseSql,
        'reponses_acceptees' => $acceptedSql,
        'explication'        => eq_str_sub(trim((string)($meta['explication'] ?? $sanitized['exp'] ?? '')), 0, 2000) ?: null,
        'indice'             => eq_str_sub(trim((string)($meta['indice'] ?? $sanitized['hint'] ?? '')), 0, 255) ?: null,
        'source'             => $source,
        'question_hash'      => eq_question_hash($matiere, $level, $enonce),
        'ordre'              => max(0, min(99999, (int)($meta['ordre'] ?? 0))),
        'cree_par'           => isset($meta['cree_par']) && $meta['cree_par'] !== '' ? eq_str_sub(trim((string)$meta['cree_par']), 0, 191) : null,
        'actif'              => array_key_exists('actif', $meta) ? (!empty($meta['actif']) ? 1 : 0) : 1,
    ];
}

/**
 * Insère une question dans `questions_bank` avec déduplication automatique via `question_hash`.
 *
 * @param array<string, mixed> $row         Ligne issue de eq_bank_lesson_to_row()
 * @param bool                 $deduplicate Si true, retourne l'ID existant en cas de doublon
 * @return array{ok: bool, id: int, duplicate: bool, error: ?string}
 */
function eq_bank_insert_question(array $row, bool $deduplicate = true): array
{
    if (!eq_table_exists('questions_bank')) {
        return ['ok' => false, 'id' => 0, 'duplicate' => false, 'error' => 'Table questions_bank absente.'];
    }
    $hasV3Cols = eq_column_exists('questions_bank', 'question_hash') && eq_column_exists('questions_bank', 'source');
    $hash = (string)($row['question_hash'] ?? eq_question_hash((string)$row['matiere'], (string)$row['level'], (string)$row['enonce']));

    if ($deduplicate && $hasV3Cols) {
        try {
            $existingId = eq_query('SELECT id FROM questions_bank WHERE question_hash = ? LIMIT 1', [$hash])->fetchColumn();
            if ($existingId !== false) {
                return ['ok' => true, 'id' => (int)$existingId, 'duplicate' => true, 'error' => null];
            }
        } catch (Throwable $e) {
            // Poursuit l'insertion
        }
    }

    $now = eq_now();
    try {
        if ($hasV3Cols) {
            eq_query(
                'INSERT INTO questions_bank '
                . '(matiere, level, filiere, chapitre, difficulte, type, enonce, options, bonne_reponse, reponses_acceptees, explication, indice, source, question_hash, ordre, cree_par, actif, cree_le, modifie_le) '
                . 'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
                [
                    $row['matiere'],
                    $row['level'],
                    $row['filiere'] ?? null,
                    $row['chapitre'] ?? null,
                    (int)($row['difficulte'] ?? 1),
                    $row['type'] ?? 'qcm',
                    $row['enonce'],
                    $row['options'] ?? null,
                    $row['bonne_reponse'] ?? null,
                    $row['reponses_acceptees'] ?? null,
                    $row['explication'] ?? null,
                    $row['indice'] ?? null,
                    $row['source'] ?? 'manual',
                    $deduplicate ? $hash : null,
                    (int)($row['ordre'] ?? 0),
                    $row['cree_par'] ?? null,
                    isset($row['actif']) ? (int)$row['actif'] : 1,
                    $now,
                    $now,
                ]
            );
        } else {
            eq_query(
                'INSERT INTO questions_bank '
                . '(matiere, level, filiere, chapitre, difficulte, type, enonce, options, bonne_reponse, reponses_acceptees, explication, indice, actif, cree_le, modifie_le) '
                . 'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
                [
                    $row['matiere'],
                    $row['level'],
                    $row['filiere'] ?? null,
                    $row['chapitre'] ?? null,
                    (int)($row['difficulte'] ?? 1),
                    $row['type'] ?? 'qcm',
                    $row['enonce'],
                    $row['options'] ?? null,
                    $row['bonne_reponse'] ?? null,
                    $row['reponses_acceptees'] ?? null,
                    $row['explication'] ?? null,
                    $row['indice'] ?? null,
                    isset($row['actif']) ? (int)$row['actif'] : 1,
                    $now,
                    $now,
                ]
            );
        }
        return ['ok' => true, 'id' => (int)eq_pdo()->lastInsertId(), 'duplicate' => false, 'error' => null];
    } catch (Throwable $e) {
        if ($deduplicate && $hasV3Cols && str_contains($e->getMessage(), '1062')) {
            $existingId = (int)(eq_query('SELECT id FROM questions_bank WHERE question_hash = ? LIMIT 1', [$hash])->fetchColumn() ?: 0);
            return ['ok' => $existingId > 0, 'id' => $existingId, 'duplicate' => true, 'error' => null];
        }
        return ['ok' => false, 'id' => 0, 'duplicate' => false, 'error' => 'Erreur SQL lors de l\'insertion.'];
    }
}

/**
 * Met à jour une question existante dans `questions_bank`.
 *
 * @param int                  $id  Identifiant de la question
 * @param array<string, mixed> $row Ligne normalisée issue de eq_bank_lesson_to_row()
 * @return array{ok: bool, id: int, error: ?string}
 */
function eq_bank_update_question(int $id, array $row): array
{
    if ($id <= 0 || !eq_table_exists('questions_bank')) {
        return ['ok' => false, 'id' => 0, 'error' => 'Question introuvable.'];
    }
    $hasV3Cols = eq_column_exists('questions_bank', 'question_hash') && eq_column_exists('questions_bank', 'ordre');
    $now = eq_now();
    try {
        if ($hasV3Cols) {
            $hash = (string)($row['question_hash'] ?? eq_question_hash((string)$row['matiere'], (string)$row['level'], (string)$row['enonce']));
            // Vérifie qu'une autre ligne ne possède pas déjà le même hash
            $clash = eq_query('SELECT id FROM questions_bank WHERE question_hash = ? AND id <> ? LIMIT 1', [$hash, $id])->fetchColumn();
            if ($clash !== false) {
                return ['ok' => false, 'id' => $id, 'error' => 'Une question identique existe déjà dans la base SQL (#'.$clash.').'];
            }
            eq_query(
                'UPDATE questions_bank SET '
                . 'matiere = ?, level = ?, filiere = ?, chapitre = ?, difficulte = ?, type = ?, enonce = ?, '
                . 'options = ?, bonne_reponse = ?, reponses_acceptees = ?, explication = ?, indice = ?, '
                . 'question_hash = ?, ordre = ?, actif = ?, modifie_le = ? WHERE id = ?',
                [
                    $row['matiere'],
                    $row['level'],
                    $row['filiere'] ?? null,
                    $row['chapitre'] ?? null,
                    (int)($row['difficulte'] ?? 1),
                    $row['type'] ?? 'qcm',
                    $row['enonce'],
                    $row['options'] ?? null,
                    $row['bonne_reponse'] ?? null,
                    $row['reponses_acceptees'] ?? null,
                    $row['explication'] ?? null,
                    $row['indice'] ?? null,
                    $hash,
                    (int)($row['ordre'] ?? 0),
                    isset($row['actif']) ? (int)$row['actif'] : 1,
                    $now,
                    $id,
                ]
            );
        } else {
            eq_query(
                'UPDATE questions_bank SET '
                . 'matiere = ?, level = ?, filiere = ?, chapitre = ?, difficulte = ?, type = ?, enonce = ?, '
                . 'options = ?, bonne_reponse = ?, reponses_acceptees = ?, explication = ?, indice = ?, '
                . 'actif = ?, modifie_le = ? WHERE id = ?',
                [
                    $row['matiere'],
                    $row['level'],
                    $row['filiere'] ?? null,
                    $row['chapitre'] ?? null,
                    (int)($row['difficulte'] ?? 1),
                    $row['type'] ?? 'qcm',
                    $row['enonce'],
                    $row['options'] ?? null,
                    $row['bonne_reponse'] ?? null,
                    $row['reponses_acceptees'] ?? null,
                    $row['explication'] ?? null,
                    $row['indice'] ?? null,
                    isset($row['actif']) ? (int)$row['actif'] : 1,
                    $now,
                    $id,
                ]
            );
        }
        return ['ok' => true, 'id' => $id, 'error' => null];
    } catch (Throwable $e) {
        return ['ok' => false, 'id' => $id, 'error' => 'Erreur SQL lors de la mise à jour.'];
    }
}

/**
 * Supprime définitivement une question de `questions_bank`.
 *
 * @param int $id Identifiant SQL
 * @return bool
 */
function eq_bank_delete_question(int $id): bool
{
    if ($id <= 0 || !eq_table_exists('questions_bank')) {
        return false;
    }
    return eq_query('DELETE FROM questions_bank WHERE id = ?', [$id])->rowCount() > 0;
}

/**
 * Active ou désactive une question dans `questions_bank` sans la supprimer.
 *
 * @param int  $id     Identifiant SQL
 * @param bool $active Nouvel état actif
 * @return bool
 */
function eq_bank_toggle_question(int $id, bool $active): bool
{
    if ($id <= 0 || !eq_table_exists('questions_bank')) {
        return false;
    }
    return eq_query(
        'UPDATE questions_bank SET actif = ?, modifie_le = ? WHERE id = ?',
        [$active ? 1 : 0, eq_now(), $id]
    )->rowCount() > 0;
}

/**
 * Liste paginée et filtrable de `questions_bank` pour le panneau d'administration
 * (inclut les réponses et explications, réservée aux admins).
 *
 * @param array<string, mixed> $filters Filtres : matiere, level, filiere, type, source, actif, q
 * @param int                  $limit   Nombre de lignes par page (1..200)
 * @param int                  $offset  Décalage de pagination
 * @return array{items: array<int, array<string, mixed>>, total: int, stats: array<string, int>}
 */
function eq_bank_list_admin(array $filters = [], int $limit = 50, int $offset = 0): array
{
    if (!eq_table_exists('questions_bank')) {
        return ['items' => [], 'total' => 0, 'stats' => ['total' => 0, 'active' => 0, 'n8n' => 0, 'manual' => 0]];
    }
    $limit = max(1, min(200, $limit));
    $offset = max(0, $offset);
    $hasV3Cols = eq_column_exists('questions_bank', 'source');

    $where = [];
    $params = [];
    if (!empty($filters['matiere']) && is_string($filters['matiere'])) {
        $where[] = 'matiere = ?';
        $params[] = trim($filters['matiere']);
    }
    if (!empty($filters['level']) && is_string($filters['level'])) {
        $where[] = 'level = ?';
        $params[] = trim($filters['level']);
    }
    if (!empty($filters['filiere']) && is_string($filters['filiere'])) {
        $where[] = 'filiere = ?';
        $params[] = eq_bank_norm($filters['filiere']);
    }
    if (!empty($filters['type']) && is_string($filters['type'])) {
        $where[] = 'type = ?';
        $params[] = eq_bank_norm($filters['type']);
    }
    if ($hasV3Cols && !empty($filters['source']) && is_string($filters['source'])) {
        $where[] = 'source = ?';
        $params[] = eq_bank_norm($filters['source']);
    }
    if ($hasV3Cols && !empty($filters['cree_par']) && is_string($filters['cree_par'])) {
        $where[] = 'cree_par = ?'; // posé par le serveur pour les exports d'un enseignant (V-16)
        $params[] = trim($filters['cree_par']);
    }
    if (isset($filters['actif']) && ($filters['actif'] === '0' || $filters['actif'] === '1')) {
        $where[] = 'actif = ?';
        $params[] = (int)$filters['actif'];
    }
    if (isset($filters['ids']) && is_array($filters['ids'])) {
        // Liste d'identifiants fixée par le serveur (échantillon de relecture) : jamais une liste vide
        $ids = array_values(array_unique(array_filter(array_map('intval', $filters['ids']), static fn($v) => $v > 0)));
        $ids = $ids ?: [0];
        $where[] = 'id IN (' . implode(',', array_fill(0, count($ids), '?')) . ')';
        array_push($params, ...$ids);
    }
    if (!empty($filters['q']) && is_string($filters['q'])) {
        $like = eq_like_pattern((string)$filters['q']);
        $where[] = '(enonce LIKE ? OR chapitre LIKE ? OR bonne_reponse LIKE ? OR explication LIKE ?)';
        array_push($params, $like, $like, $like, $like);
    }

    $whereSql = $where ? (' WHERE ' . implode(' AND ', $where)) : '';
    $cols = $hasV3Cols
        ? 'id, matiere, level, filiere, chapitre, difficulte, type, enonce, options, bonne_reponse, reponses_acceptees, explication, indice, source, ordre, cree_par, actif, cree_le, modifie_le'
        : 'id, matiere, level, filiere, chapitre, difficulte, type, enonce, options, bonne_reponse, reponses_acceptees, explication, indice, actif, cree_le, modifie_le';

    try {
        $total = (int)eq_query('SELECT COUNT(*) FROM questions_bank' . $whereSql, $params)->fetchColumn();
        $rows = eq_query(
            'SELECT ' . $cols . ' FROM questions_bank' . $whereSql . ' ORDER BY id DESC LIMIT ' . $limit . ' OFFSET ' . $offset,
            $params
        )->fetchAll();

        foreach ($rows as &$r) {
            $r['id'] = (int)$r['id'];
            $r['difficulte'] = (int)$r['difficulte'];
            $r['actif'] = (bool)$r['actif'];
            $r['ordre'] = isset($r['ordre']) ? (int)$r['ordre'] : 0;
            $r['source'] = $r['source'] ?? 'manual';
            $r['lesson'] = eq_bank_to_lesson($r);
        }
        unset($r);

        $statSql = $hasV3Cols
            ? "SELECT COUNT(*) AS total, SUM(CASE WHEN actif = 1 THEN 1 ELSE 0 END) AS active, SUM(CASE WHEN source IN ('n8n','ai') THEN 1 ELSE 0 END) AS n8n, SUM(CASE WHEN source = 'manual' THEN 1 ELSE 0 END) AS manual FROM questions_bank"
            : 'SELECT COUNT(*) AS total, SUM(CASE WHEN actif = 1 THEN 1 ELSE 0 END) AS active, 0 AS n8n, COUNT(*) AS manual FROM questions_bank';
        $stRow = eq_query($statSql)->fetch() ?: [];

        return [
            'items' => $rows,
            'total' => $total,
            'stats' => [
                'total'  => (int)($stRow['total'] ?? 0),
                'active' => (int)($stRow['active'] ?? 0),
                'n8n'    => (int)($stRow['n8n'] ?? 0),
                'manual' => (int)($stRow['manual'] ?? 0),
            ],
        ];
    } catch (Throwable $e) {
        return ['items' => [], 'total' => 0, 'stats' => ['total' => 0, 'active' => 0, 'n8n' => 0, 'manual' => 0]];
    }
}

/* ---------------------------------------------------------------------------
   CORRECTION SERVEUR SÉCURISÉE
   --------------------------------------------------------------------------- */

/**
 * Corrige une réponse soumise contre une leçon complète (côté serveur uniquement).
 *
 * @param array<string, mixed> $lesson    Leçon complète (incluant correct/accepted/blanks/pairs)
 * @param mixed                $submitted Réponse transmise par le navigateur
 * @return array{isCorrect: bool, explanation: string, answerKey: array<string, mixed>}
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
 * Charge une question active par son ID dans `questions_bank` et corrige la réponse côté serveur.
 *
 * @param int   $bankId    Identifiant SQL dans `questions_bank`
 * @param mixed $submitted Réponse transmise par le navigateur
 * @return array{isCorrect: bool, explanation: string, answerKey: array<string, mixed>}|null
 */
function eq_bank_grade_answer(int $bankId, $submitted): ?array
{
    if ($bankId <= 0) {
        return null;
    }
    try {
        $row = eq_query(
            'SELECT id, matiere, level, filiere, chapitre, difficulte, type, enonce, options, bonne_reponse, reponses_acceptees, explication, indice '
            . 'FROM questions_bank WHERE id = ? AND actif = 1',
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
