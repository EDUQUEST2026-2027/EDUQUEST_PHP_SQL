<?php
/* =============================================================================
   INCLUDES/TEACHER-POLICY.PHP — EDUQUEST v3.4.0
   Droits et limites de l'Espace Enseignant, pilotés depuis le panneau admin
   (onglet Réglages → « Espace Enseignant »), sans toucher au code.

   - Stockage : table configuration_site (clés `teacher*`), via l'action
     existante api/catalog.php?action=save_site_config.
   - Les valeurs par défaut reproduisent EXACTEMENT le comportement d'avant
     (tout autorisé, mêmes plafonds) : rien ne change tant que l'admin ne
     modifie pas un réglage.
   - Sécurité : ces réglages ne peuvent que RESTREINDRE les enseignants.
     Chaque plafond numérique est borné côté serveur par sa valeur historique
     (impossible de dépasser 200 XP de bonus, 500 XP de mission, etc.).
   - Les administrateurs ne sont jamais limités par ces réglages.
   ============================================================================= */

declare(strict_types=1);

/**
 * Définition des réglages : clé configuration_site => [type, défaut, min, max, libellé].
 * Les booléens n'ont pas de bornes. Les entiers sont toujours ramenés dans [min, max].
 */
const EQ_TEACHER_POLICY_SPEC = [
    // Autorisations (true = comportement historique)
    'teacherCanCreateClasses'         => ['bool', true, null, null, 'créer des classes'],
    'teacherCanAddStudentsByEmail'    => ['bool', true, null, null, 'ajouter des élèves par e-mail'],
    'teacherCanCreateStudentAccounts' => ['bool', true, null, null, 'créer des comptes élèves'],
    'teacherCanResetStudentPasswords' => ['bool', true, null, null, 'réinitialiser le mot de passe d\'un élève'],
    'teacherCanManageQuestions'       => ['bool', true, null, null, 'créer ou modifier des questions'],
    'teacherCanSendMessages'          => ['bool', true, null, null, 'publier des annonces aux classes'],
    'teacherCanCreateMissions'        => ['bool', true, null, null, 'créer des missions (devoirs)'],
    'teacherCanGiveBonus'             => ['bool', true, null, null, 'donner des bonus d\'encouragement'],
    'teacherCanUnlockLevels'          => ['bool', true, null, null, 'débloquer des niveaux pour les élèves'],
    'teacherCanExportCsv'             => ['bool', true, null, null, 'exporter les résultats en CSV'],
    // Limites (0 = illimité pour maxClasses ; sinon bornées par la valeur historique)
    'teacherMaxClasses'               => ['int', 0, 0, 200, 'classes actives par enseignant (0 = illimité)'],
    'teacherMaxBonusXp'               => ['int', 200, 0, 200, 'XP maximum par bonus individuel'],
    'teacherMaxBonusCoins'            => ['int', 100, 0, 100, 'pièces maximum par bonus individuel'],
    'teacherMissionMaxXp'             => ['int', 500, 0, 500, 'XP maximum de récompense par mission'],
    'teacherMissionMaxCoins'          => ['int', 250, 0, 250, 'pièces maximum de récompense par mission'],
    'teacherEmailLookupsPerDay'       => ['int', 200, 0, 200, 'adresses e-mail vérifiables par enseignant et par 24 h'],
];

/** Convertit une valeur brute (chaîne SQL, booléen JSON, nombre) selon la définition du réglage. */
function eq_teacher_policy_cast(string $key, $raw)
{
    [$type, $default, $min, $max] = EQ_TEACHER_POLICY_SPEC[$key];
    if ($type === 'bool') {
        if (is_bool($raw)) {
            return $raw;
        }
        if (is_int($raw) || is_float($raw)) {
            return (int)$raw !== 0;
        }
        if (is_string($raw)) {
            $v = strtolower(trim($raw));
            if (in_array($v, ['1', 'true', 'on', 'yes', 'oui'], true)) {
                return true;
            }
            if (in_array($v, ['0', 'false', 'off', 'no', 'non'], true)) {
                return false;
            }
        }
        return (bool)$default;
    }
    if (!is_numeric($raw)) {
        return (int)$default;
    }
    return max((int)$min, min((int)$max, (int)$raw));
}

/**
 * Réglages effectifs de l'Espace Enseignant (valeurs bornées, défauts historiques).
 *
 * @return array<string, bool|int> Clés courtes : canCreateClasses, maxBonusXp…
 */
function eq_teacher_policy(): array
{
    $out = [];
    foreach (EQ_TEACHER_POLICY_SPEC as $key => $spec) {
        $raw = function_exists('eq_site_config') ? eq_site_config($key, $spec[1]) : $spec[1];
        $out[lcfirst(substr($key, strlen('teacher')))] = eq_teacher_policy_cast($key, $raw);
    }
    return $out;
}

/** Libellés lisibles (pour l'admin et les messages d'erreur). */
function eq_teacher_policy_labels(): array
{
    $out = [];
    foreach (EQ_TEACHER_POLICY_SPEC as $key => $spec) {
        $out[lcfirst(substr($key, strlen('teacher')))] = $spec[4];
    }
    return $out;
}

/**
 * Bloque (HTTP 403) une action d'enseignant désactivée par l'administrateur.
 * Sans effet pour un administrateur.
 *
 * @param array  $staff Utilisateur courant
 * @param string $flag  Clé courte, ex. 'canSendMessages'
 */
function eq_teacher_policy_require(array $staff, string $flag): void
{
    if (eq_is_admin($staff)) {
        return;
    }
    $policy = eq_teacher_policy();
    if (array_key_exists($flag, $policy) && $policy[$flag] === false) {
        $label = eq_teacher_policy_labels()[$flag] ?? 'cette action';
        eq_fail("L'administrateur a désactivé cette fonction pour les enseignants ({$label}).", 403);
    }
}

/**
 * Plafond numérique applicable : la valeur fixée par l'admin pour un enseignant, sans jamais
 * dépasser $hardMax (limite historique de la route). Un administrateur garde $hardMax.
 */
function eq_teacher_policy_cap(array $staff, string $key, int $hardMax): int
{
    if (eq_is_admin($staff)) {
        return $hardMax;
    }
    $policy = eq_teacher_policy();
    $val = isset($policy[$key]) ? (int)$policy[$key] : $hardMax;
    return max(0, min($hardMax, $val));
}

/**
 * Réglages tels qu'ils s'appliquent à l'utilisateur courant, pour l'interface prof.php :
 * un administrateur voit tout autorisé avec les plafonds historiques.
 */
function eq_teacher_policy_for_client(array $staff): array
{
    $policy = eq_teacher_policy();
    if (eq_is_admin($staff)) {
        foreach (EQ_TEACHER_POLICY_SPEC as $key => $spec) {
            $short = lcfirst(substr($key, strlen('teacher')));
            $policy[$short] = $spec[0] === 'bool' ? true : ($short === 'maxClasses' ? 0 : (int)$spec[3]);
        }
    }
    $policy['isAdmin'] = eq_is_admin($staff);
    return $policy;
}

/** true si la clé de configuration_site appartient aux réglages de l'Espace Enseignant. */
function eq_teacher_policy_is_key(string $key): bool
{
    return array_key_exists($key, EQ_TEACHER_POLICY_SPEC);
}

/**
 * Retire les réglages enseignants d'un tableau siteConfig (blob admin_data) : ils ne vivent que
 * dans configuration_site, pour qu'une ancienne copie du blob ne puisse jamais les écraser.
 */
function eq_teacher_policy_strip(array $siteConfig): array
{
    foreach (array_keys($siteConfig) as $k) {
        if (eq_teacher_policy_is_key((string)$k)) {
            unset($siteConfig[$k]);
        }
    }
    return $siteConfig;
}

/**
 * Description complète des réglages pour le panneau admin (valeur actuelle, défaut, bornes, libellé).
 *
 * @return array<int, array<string, mixed>>
 */
function eq_teacher_policy_admin_payload(): array
{
    $policy = eq_teacher_policy();
    $out = [];
    foreach (EQ_TEACHER_POLICY_SPEC as $key => [$type, $default, $min, $max, $label]) {
        $short = lcfirst(substr($key, strlen('teacher')));
        $out[] = [
            'key'     => $key,
            'name'    => $short,
            'type'    => $type,
            'value'   => $policy[$short],
            'default' => $default,
            'min'     => $min,
            'max'     => $max,
            'label'   => $label,
        ];
    }
    return $out;
}

/**
 * Enregistre les réglages fournis (clés longues `teacher*` ou courtes `canSendMessages`…), bornés.
 * Les clés inconnues sont ignorées.
 *
 * @param array<string, mixed> $values
 * @return array<string, bool|int> Réglages enregistrés (clés longues)
 */
function eq_teacher_policy_save(array $values): array
{
    $clean = [];
    foreach ($values as $k => $v) {
        $k = (string)$k;
        $long = eq_teacher_policy_is_key($k) ? $k : 'teacher' . ucfirst($k);
        if (!eq_teacher_policy_is_key($long)) {
            continue;
        }
        $clean[$long] = eq_teacher_policy_cast($long, $v);
    }
    if ($clean && function_exists('eq_catalog_save_site_config')) {
        eq_catalog_save_site_config($clean);
    }
    return $clean;
}
