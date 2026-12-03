<?php
/* =============================================================================
   CATALOG.PHP — EDUQUEST v3.0.0 — Référentiel SQL-Prioritaire & Push-Safe
   -----------------------------------------------------------------------------
   Source de vérité SQL n° 1 pour l'ensemble du catalogue et des réglages :
     - `niveaux_config`     (niveaux scolaires 6ème → BTS 2 + custom)
     - `filieres_config`    (19 filières officielles + custom)
     - `matieres_config`    (43 matières officielles + custom)
     - `configuration_site` (réglages globaux du site)
     - `configuration_ia`   (webhooks n8n, en-tête secret, pool Multi-IA)

   GARANTIES PUSH-SAFE :
   - Toute écriture issue du panneau admin positionne `modifie_par_admin = 1`.
   - Toute suppression d'un élément officiel effectue un soft-delete (`supprime = 1`)
     afin qu'aucun `git push` ou `INSERT IGNORE` ultérieur ne le réactive.
   - Cache mémoire statique par requête HTTP pour éviter toute requête SQL redondante.
   ============================================================================= */

declare(strict_types=1);

/**
 * Réinitialise le cache mémoire du catalogue pour la requête HTTP courante
 * (à appeler après toute écriture admin sur le catalogue ou les réglages).
 *
 * @return void
 */
function eq_catalog_reset_cache(): void
{
    $GLOBALS['eq_catalog_cache'] = [];
}

/**
 * Lit ou initialise une entrée dans le cache statique du catalogue.
 *
 * @param string   $key    Clé de cache
 * @param callable $loader Fonction de chargement SQL en cas de miss
 * @return mixed
 */
function eq_catalog_cached(string $key, callable $loader)
{
    if (!isset($GLOBALS['eq_catalog_cache']) || !is_array($GLOBALS['eq_catalog_cache'])) {
        $GLOBALS['eq_catalog_cache'] = [];
    }
    if (array_key_exists($key, $GLOBALS['eq_catalog_cache'])) {
        return $GLOBALS['eq_catalog_cache'][$key];
    }
    $val = $loader();
    $GLOBALS['eq_catalog_cache'][$key] = $val;
    return $val;
}

/**
 * Décode une valeur scalaires typée stockée en texte dans configuration_site / configuration_ia.
 *
 * @param string $raw Valeur texte brute
 * @return mixed Valeur typée (bool, int, float, array ou string)
 */
function eq_catalog_cast_value(string $raw)
{
    $trim = trim($raw);
    if ($trim === 'true') {
        return true;
    }
    if ($trim === 'false') {
        return false;
    }
    if ($trim !== '' && ($trim[0] === '[' || $trim[0] === '{')) {
        $decoded = json_decode($trim, true);
        if (is_array($decoded)) {
            return $decoded;
        }
    }
    if (preg_match('/^-?\d+$/', $trim)) {
        return (int)$trim;
    }
    if (preg_match('/^-?\d+\.\d+$/', $trim)) {
        return (float)$trim;
    }
    return $raw;
}

/**
 * Encode une valeur PHP en chaîne texte prête pour configuration_site / configuration_ia.
 *
 * @param mixed $value Valeur à sérialiser
 * @return string
 */
function eq_catalog_stringify_value($value): string
{
    if (is_bool($value)) {
        return $value ? 'true' : 'false';
    }
    if ($value === null) {
        return '';
    }
    if (is_scalar($value)) {
        return (string)$value;
    }
    return (string)json_encode($value, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_INVALID_UTF8_SUBSTITUTE);
}

/* ---------------------------------------------------------------------------
   LECTURE SQL-FIRST : NIVEAUX, FILIÈRES, MATIÈRES, SITE & IA
   --------------------------------------------------------------------------- */

/**
 * Retourne les niveaux scolaires stockés dans `niveaux_config`.
 *
 * @param bool $includeDeleted Inclut les niveaux supprimés logiquement (admin)
 * @return array<int, array<string, mixed>>
 */
function eq_catalog_get_levels(bool $includeDeleted = false): array
{
    $cacheKey = 'levels_' . ($includeDeleted ? 'all' : 'active');
    return eq_catalog_cached($cacheKey, static function () use ($includeDeleted): array {
        if (!eq_table_exists('niveaux_config')) {
            return [];
        }
        try {
            $sql = 'SELECT id, label, band, cycle, ordre, actif, supprime, modifie_par_admin, modifie_le '
                . 'FROM niveaux_config '
                . ($includeDeleted ? '' : 'WHERE supprime = 0 ')
                . 'ORDER BY ordre ASC, id ASC';
            $rows = eq_query($sql)->fetchAll();
            $out = [];
            foreach ($rows as $r) {
                $out[] = [
                    'id'              => (string)$r['id'],
                    'label'           => (string)$r['label'],
                    'band'            => (string)$r['band'],
                    'cycle'           => (string)$r['cycle'],
                    'order'           => (int)$r['ordre'],
                    'enabled'         => (bool)$r['actif'],
                    'deleted'         => (bool)$r['supprime'],
                    'modifiedByAdmin' => (bool)$r['modifie_par_admin'],
                ];
            }
            return $out;
        } catch (Throwable $e) {
            return [];
        }
    });
}

/**
 * Retourne les filières stockées dans `filieres_config`.
 *
 * @param bool $includeDeleted Inclut les filières supprimées logiquement (admin)
 * @return array<int, array<string, mixed>>
 */
function eq_catalog_get_filieres(bool $includeDeleted = false): array
{
    $cacheKey = 'filieres_' . ($includeDeleted ? 'all' : 'active');
    return eq_catalog_cached($cacheKey, static function () use ($includeDeleted): array {
        if (!eq_table_exists('filieres_config')) {
            return [];
        }
        try {
            $sql = 'SELECT id, track, label, short_label, icon, allowed_niveaux_json, description, ordre, actif, supprime, modifie_par_admin '
                . 'FROM filieres_config '
                . ($includeDeleted ? '' : 'WHERE supprime = 0 ')
                . 'ORDER BY ordre ASC, id ASC';
            $rows = eq_query($sql)->fetchAll();
            $out = [];
            foreach ($rows as $r) {
                $allowed = json_decode((string)$r['allowed_niveaux_json'], true);
                $out[] = [
                    'id'              => (string)$r['id'],
                    'track'           => (string)$r['track'],
                    'label'           => (string)$r['label'],
                    'shortLabel'      => (string)$r['short_label'],
                    'icon'            => (string)$r['icon'],
                    'allowedNiveaux'  => is_array($allowed) ? array_values($allowed) : [],
                    'desc'            => (string)($r['description'] ?? ''),
                    'order'           => (int)$r['ordre'],
                    'enabled'         => (bool)$r['actif'],
                    'deleted'         => (bool)$r['supprime'],
                    'modifiedByAdmin' => (bool)$r['modifie_par_admin'],
                ];
            }
            return $out;
        } catch (Throwable $e) {
            return [];
        }
    });
}

/**
 * Retourne les matières stockées dans `matieres_config` (tolère un schéma pré-v3 avant migration).
 *
 * @param bool $includeDeleted Inclut les matières supprimées logiquement (admin)
 * @return array<int, array<string, mixed>>
 */
function eq_catalog_get_subjects(bool $includeDeleted = false): array
{
    $cacheKey = 'subjects_' . ($includeDeleted ? 'all' : 'active');
    return eq_catalog_cached($cacheKey, static function () use ($includeDeleted): array {
        if (!eq_table_exists('matieres_config')) {
            return [];
        }
        try {
            $hasV3Cols = eq_column_exists('matieres_config', 'supprime')
                && eq_column_exists('matieres_config', 'ordre')
                && eq_column_exists('matieres_config', 'modifie_par_admin');

            if ($hasV3Cols) {
                $sql = 'SELECT id, nom, icone, bande, classes_json, filieres_json, specialites_json, '
                    . 'active, est_custom, ordre, supprime, modifie_par_admin, description '
                    . 'FROM matieres_config '
                    . ($includeDeleted ? '' : 'WHERE supprime = 0 ')
                    . 'ORDER BY ordre ASC, id ASC';
            } else {
                $sql = 'SELECT id, nom, icone, bande, classes_json, filieres_json, active, est_custom, description '
                    . 'FROM matieres_config ORDER BY id ASC';
            }

            $rows = eq_query($sql)->fetchAll();
            $out = [];
            foreach ($rows as $r) {
                $classes = json_decode((string)$r['classes_json'], true);
                $filieres = json_decode((string)$r['filieres_json'], true);
                $specs = isset($r['specialites_json']) && $r['specialites_json'] !== null
                    ? json_decode((string)$r['specialites_json'], true)
                    : [];
                $out[] = [
                    'id'                => (string)$r['id'],
                    'name'              => (string)$r['nom'],
                    'icon'              => (string)$r['icone'],
                    'band'              => (string)$r['bande'],
                    'allowedNiveaux'    => is_array($classes) ? array_values($classes) : [],
                    'allowedFilieres'   => is_array($filieres) ? array_values($filieres) : ['all'],
                    'specialtyFilieres' => is_array($specs) ? array_values($specs) : [],
                    'enabled'           => (bool)$r['active'],
                    'isCustom'          => (bool)$r['est_custom'],
                    'order'             => isset($r['ordre']) ? (int)$r['ordre'] : 100,
                    'deleted'           => isset($r['supprime']) ? (bool)$r['supprime'] : false,
                    'modifiedByAdmin'   => isset($r['modifie_par_admin']) ? (bool)$r['modifie_par_admin'] : false,
                    'desc'              => (string)($r['description'] ?? ''),
                ];
            }
            return $out;
        } catch (Throwable $e) {
            return [];
        }
    });
}

/**
 * Retourne la configuration globale du site (SQL `configuration_site` prioritaire,
 * complétée par `configuration_globale.admin_data.siteConfig`).
 *
 * @return array<string, mixed>
 */
function eq_catalog_get_site_config(): array
{
    return eq_catalog_cached('site_config', static function (): array {
        $merged = [];
        if (function_exists('eq_get_global_json')) {
            $admin = eq_get_global_json('admin_data');
            if (is_array($admin) && isset($admin['siteConfig']) && is_array($admin['siteConfig'])) {
                $merged = $admin['siteConfig'];
            }
        }
        if (eq_table_exists('configuration_site')) {
            try {
                $hasAdminCol = eq_column_exists('configuration_site', 'modifie_par_admin');
                $sql = $hasAdminCol
                    ? 'SELECT cle, valeur, modifie_par_admin FROM configuration_site'
                    : 'SELECT cle, valeur FROM configuration_site';
                foreach (eq_query($sql)->fetchAll() as $r) {
                    $k = (string)$r['cle'];
                    $val = eq_catalog_cast_value((string)$r['valeur']);
                    // Une ligne explicitement modifiée en admin (ou absente du blob) fait toujours foi
                    if (!array_key_exists($k, $merged) || !empty($r['modifie_par_admin'])) {
                        $merged[$k] = $val;
                    }
                }
            } catch (Throwable $e) {
                // Tolère une lecture partielle
            }
        }
        return $merged;
    });
}

/**
 * Retourne la configuration IA & n8n (SQL `configuration_ia` + `admin_data.aiConfig`).
 * Masque systématiquement les secrets (`apiKey`, `n8nAuthToken`, `authToken`) sauf si `$includeSecrets === true`.
 *
 * @param bool $includeSecrets true uniquement pour les appels serveur sortants (api/ai.php, api/questions.php)
 * @param bool $maskForAdmin   true pour remplacer les secrets par `__SERVER_SECRET__` côté panel admin
 * @return array<string, mixed>
 */
function eq_catalog_get_ai_config(bool $includeSecrets = false, bool $maskForAdmin = false): array
{
    $full = eq_catalog_cached('ai_config_full', static function (): array {
        $merged = [
            'generateWebhookUrl'     => '',
            'validateWebhookUrl'     => '',
            'n8nAuthHeader'          => 'X-N8N-Token',
            'n8nAuthToken'           => '',
            'fetchTimeoutMs'         => 8000,
            'adaptiveMode'           => true,
            'selectionStrategy'      => 'random',
            'providers'              => [],
            'fallbackToOffline'      => true,
            'autoSaveGeneratedToSql' => true,
            'sqlOnlyQuestions'       => false,
        ];

        // 1. Valeurs SQL de `configuration_ia`
        $sqlProviders = null;
        if (eq_table_exists('configuration_ia')) {
            try {
                foreach (eq_query('SELECT cle, valeur FROM configuration_ia')->fetchAll() as $r) {
                    $k = (string)$r['cle'];
                    $val = eq_catalog_cast_value((string)$r['valeur']);
                    if ($k === 'providers' && is_array($val)) {
                        $sqlProviders = $val;
                    } elseif ($k !== 'n8nAuthToken' || $val !== '***') {
                        $merged[$k] = $val;
                    }
                }
            } catch (Throwable $e) {
                // Table absente
            }
        }

        // 2. Fusion avec `admin_data.aiConfig` (contient les secrets bruts non masqués)
        if (function_exists('eq_get_global_json')) {
            $admin = eq_get_global_json('admin_data');
            if (is_array($admin) && isset($admin['aiConfig']) && is_array($admin['aiConfig'])) {
                foreach ($admin['aiConfig'] as $k => $v) {
                    if ($v !== null) {
                        $merged[$k] = $v;
                    }
                }
            }
        }

        if (empty($merged['providers']) && is_array($sqlProviders)) {
            $merged['providers'] = $sqlProviders;
        }

        // Normalisation silencieuse make_webhook → n8n_webhook
        if (isset($merged['providers']) && is_array($merged['providers'])) {
            foreach ($merged['providers'] as &$p) {
                if (!is_array($p)) {
                    continue;
                }
                if (($p['type'] ?? '') === 'make_webhook') {
                    $p['type'] = 'n8n_webhook';
                }
                if (($p['id'] ?? '') === 'make-legacy') {
                    $p['id'] = 'n8n-default';
                }
            }
            unset($p);
        }

        return $merged;
    });

    if ($includeSecrets) {
        return $full;
    }

    $safe = $full;
    $mask = defined('EQ_SECRET_MASK') ? EQ_SECRET_MASK : '__SERVER_SECRET__';
    if ($maskForAdmin) {
        $safe['n8nAuthToken'] = !empty($safe['n8nAuthToken']) ? $mask : '';
        if (isset($safe['providers']) && is_array($safe['providers'])) {
            foreach ($safe['providers'] as &$p) {
                if (!is_array($p)) {
                    continue;
                }
                $p['apiKey'] = !empty($p['apiKey']) ? $mask : '';
                if (array_key_exists('authToken', $p)) {
                    $p['authToken'] = !empty($p['authToken']) ? $mask : '';
                }
            }
            unset($p);
        }
    } else {
        $safe['generateWebhookUrl'] = '';
        $safe['validateWebhookUrl'] = '';
        $safe['n8nAuthToken'] = '';
        $safe['providers'] = [];
    }

    return $safe;
}

/* ---------------------------------------------------------------------------
   ÉCRITURES PUSH-SAFE (modifie_par_admin = 1 / soft-delete supprime = 1)
   --------------------------------------------------------------------------- */

/**
 * Crée ou met à jour un niveau scolaire dans `niveaux_config` (marqué `modifie_par_admin = 1`).
 *
 * @param array<string, mixed> $lvl Données du niveau (`id`, `label`, `band`, `cycle`, `order`, `enabled`)
 * @return bool true si persisté
 */
function eq_catalog_save_level(array $lvl): bool
{
    if (!eq_table_exists('niveaux_config')) {
        return false;
    }
    $id = preg_replace('/[^a-zA-Z0-9_-]/', '', trim((string)($lvl['id'] ?? ''))) ?? '';
    $label = eq_str_sub(trim((string)($lvl['label'] ?? '')), 0, 100);
    if ($id === '' || strlen($id) > 50 || $label === '') {
        return false;
    }
    $band = ($lvl['band'] ?? 'college') === 'lycee' ? 'lycee' : 'college';
    $cycle = in_array((string)($lvl['cycle'] ?? $band), ['college', 'lycee', 'bts'], true) ? (string)$lvl['cycle'] : $band;
    eq_upsert('niveaux_config', [
        'id'                => $id,
        'label'             => $label,
        'band'              => $band,
        'cycle'             => $cycle,
        'ordre'             => max(0, min(9999, (int)($lvl['order'] ?? $lvl['ordre'] ?? 10))),
        'actif'             => array_key_exists('enabled', $lvl) ? (!empty($lvl['enabled']) ? 1 : 0) : 1,
        'supprime'          => 0,
        'modifie_par_admin' => 1,
        'modifie_le'        => eq_now(),
    ], ['id']);
    eq_catalog_reset_cache();
    return true;
}

/**
 * Suppression logique (push-safe) d'un niveau scolaire dans `niveaux_config`.
 *
 * @param string $id Identifiant du niveau
 * @return bool
 */
function eq_catalog_delete_level(string $id): bool
{
    if (!eq_table_exists('niveaux_config') || !preg_match('/^[a-zA-Z0-9_-]{1,50}$/', $id)) {
        return false;
    }
    eq_query(
        'UPDATE niveaux_config SET supprime = 1, actif = 0, modifie_par_admin = 1, modifie_le = ? WHERE id = ?',
        [eq_now(), $id]
    );
    eq_catalog_reset_cache();
    return true;
}

/**
 * Crée ou met à jour une filière dans `filieres_config` (marquée `modifie_par_admin = 1`).
 *
 * @param array<string, mixed> $fil Données de la filière
 * @return bool
 */
function eq_catalog_save_filiere(array $fil): bool
{
    if (!eq_table_exists('filieres_config')) {
        return false;
    }
    $id = preg_replace('/[^a-zA-Z0-9_-]/', '', trim((string)($fil['id'] ?? ''))) ?? '';
    $label = eq_str_sub(trim((string)($fil['label'] ?? '')), 0, 120);
    if ($id === '' || strlen($id) > 50 || $label === '') {
        return false;
    }
    $track = in_array((string)($fil['track'] ?? 'generale'), ['generale', 'technologique', 'professionnelle', 'bts'], true)
        ? (string)$fil['track']
        : 'generale';
    $short = eq_str_sub(trim((string)($fil['shortLabel'] ?? $fil['short_label'] ?? $label)), 0, 50);
    $icon = eq_str_sub(trim((string)($fil['icon'] ?? '📚')), 0, 20);
    $allowed = is_array($fil['allowedNiveaux'] ?? null) ? array_values(array_filter(array_map('strval', $fil['allowedNiveaux']))) : ['2nde', '1ere', 'terminale'];
    eq_upsert('filieres_config', [
        'id'                   => $id,
        'track'                => $track,
        'label'                => $label,
        'short_label'          => $short,
        'icon'                 => $icon,
        'allowed_niveaux_json' => json_encode($allowed, JSON_UNESCAPED_UNICODE),
        'description'          => eq_str_sub(trim((string)($fil['desc'] ?? $fil['description'] ?? '')), 0, 1000),
        'ordre'                => max(0, min(9999, (int)($fil['order'] ?? $fil['ordre'] ?? 50))),
        'actif'                => array_key_exists('enabled', $fil) ? (!empty($fil['enabled']) ? 1 : 0) : 1,
        'supprime'             => 0,
        'modifie_par_admin'    => 1,
        'modifie_le'           => eq_now(),
    ], ['id']);
    eq_catalog_reset_cache();
    return true;
}

/**
 * Suppression logique (push-safe) d'une filière dans `filieres_config`.
 *
 * @param string $id Identifiant de filière
 * @return bool
 */
function eq_catalog_delete_filiere(string $id): bool
{
    if (!eq_table_exists('filieres_config') || !preg_match('/^[a-zA-Z0-9_-]{1,50}$/', $id)) {
        return false;
    }
    eq_query(
        'UPDATE filieres_config SET supprime = 1, actif = 0, modifie_par_admin = 1, modifie_le = ? WHERE id = ?',
        [eq_now(), $id]
    );
    eq_catalog_reset_cache();
    return true;
}

/**
 * Crée ou met à jour une matière dans `matieres_config` (marquée `modifie_par_admin = 1`).
 *
 * @param array<string, mixed> $sub Données de la matière
 * @return bool
 */
function eq_catalog_save_subject(array $sub): bool
{
    if (!eq_table_exists('matieres_config')) {
        return false;
    }
    $id = preg_replace('/[^a-zA-Z0-9_-]/', '', trim((string)($sub['id'] ?? ''))) ?? '';
    $nom = eq_str_sub(trim((string)($sub['name'] ?? $sub['nom'] ?? '')), 0, 100);
    if ($id === '' || strlen($id) > 50 || $nom === '') {
        return false;
    }
    $icone = eq_str_sub(trim((string)($sub['icon'] ?? $sub['icone'] ?? 'Image/ile/maths.svg')), 0, 100);
    $bande = in_array((string)($sub['band'] ?? $sub['bande'] ?? 'all'), ['all', 'college', 'lycee'], true)
        ? (string)($sub['band'] ?? $sub['bande'] ?? 'all')
        : 'all';
    $classes = is_array($sub['allowedNiveaux'] ?? null) ? array_values(array_map('strval', $sub['allowedNiveaux'])) : ['6eme', '5eme', '4eme', '3eme'];
    $filieres = is_array($sub['allowedFilieres'] ?? null) ? array_values(array_map('strval', $sub['allowedFilieres'])) : ['all'];
    $specs = is_array($sub['specialtyFilieres'] ?? null) ? array_values(array_map('strval', $sub['specialtyFilieres'])) : [];

    $row = [
        'id'            => $id,
        'nom'           => $nom,
        'icone'         => $icone,
        'bande'         => $bande,
        'classes_json'  => json_encode($classes, JSON_UNESCAPED_UNICODE),
        'filieres_json' => json_encode($filieres, JSON_UNESCAPED_UNICODE),
        'active'        => array_key_exists('enabled', $sub) ? (!empty($sub['enabled']) ? 1 : 0) : 1,
        'est_custom'    => !empty($sub['isCustom']) || !empty($sub['est_custom']) ? 1 : 0,
        'description'   => eq_str_sub(trim((string)($sub['desc'] ?? $sub['description'] ?? '')), 0, 1000),
        'modifie_le'    => eq_now(),
    ];
    if (eq_column_exists('matieres_config', 'modifie_par_admin')) {
        $row['specialites_json'] = json_encode($specs, JSON_UNESCAPED_UNICODE);
        $row['ordre'] = max(0, min(9999, (int)($sub['order'] ?? $sub['ordre'] ?? 100)));
        $row['supprime'] = 0;
        $row['modifie_par_admin'] = 1;
    }
    eq_upsert('matieres_config', $row, ['id']);
    eq_catalog_reset_cache();
    return true;
}

/**
 * Suppression logique (push-safe) d'une matière dans `matieres_config`.
 *
 * @param string $id Identifiant de matière
 * @return bool
 */
function eq_catalog_delete_subject(string $id): bool
{
    if (!eq_table_exists('matieres_config') || !preg_match('/^[a-zA-Z0-9_-]{1,50}$/', $id)) {
        return false;
    }
    if (eq_column_exists('matieres_config', 'supprime')) {
        eq_query(
            'UPDATE matieres_config SET supprime = 1, active = 0, modifie_par_admin = 1, modifie_le = ? WHERE id = ?',
            [eq_now(), $id]
        );
    } else {
        eq_query('UPDATE matieres_config SET active = 0, modifie_le = ? WHERE id = ?', [eq_now(), $id]);
    }
    eq_catalog_reset_cache();
    return true;
}

/**
 * Enregistre des clés de configuration site dans `configuration_site` (marquées `modifie_par_admin = 1`).
 *
 * @param array<string, mixed> $kv Paires clé => valeur
 * @return bool
 */
function eq_catalog_save_site_config(array $kv): bool
{
    if (!eq_table_exists('configuration_site')) {
        return false;
    }
    $hasFlag = eq_column_exists('configuration_site', 'modifie_par_admin');
    $now = eq_now();
    foreach ($kv as $cle => $val) {
        $cle = (string)$cle;
        if ($cle === '' || strlen($cle) > 100) {
            continue;
        }
        $data = [
            'cle'        => $cle,
            'valeur'     => eq_catalog_stringify_value($val),
            'modifie_le' => $now,
        ];
        $updateCols = ['valeur', 'modifie_le'];
        if ($hasFlag) {
            $data['modifie_par_admin'] = 1;
            $updateCols[] = 'modifie_par_admin';
        }
        eq_upsert('configuration_site', $data, ['cle'], $updateCols);
    }
    eq_catalog_reset_cache();
    return true;
}

/**
 * Enregistre des clés de configuration IA/n8n dans `configuration_ia` (marquées `modifie_par_admin = 1`).
 * Les clés API / jetons n8n sont masqués (`***`) dans cette table lisible.
 *
 * @param array<string, mixed> $kv Paires clé => valeur
 * @return bool
 */
function eq_catalog_save_ai_config(array $kv): bool
{
    if (!eq_table_exists('configuration_ia')) {
        return false;
    }
    $hasFlag = eq_column_exists('configuration_ia', 'modifie_par_admin');
    $now = eq_now();
    foreach ($kv as $cle => $val) {
        $cle = (string)$cle;
        if ($cle === '' || strlen($cle) > 100) {
            continue;
        }
        if ($cle === 'n8nAuthToken') {
            $val = !empty($val) ? '***' : '';
        } elseif ($cle === 'providers' && is_array($val)) {
            $val = array_map(static function ($p) {
                if (!is_array($p)) {
                    return $p;
                }
                if (($p['type'] ?? '') === 'make_webhook') {
                    $p['type'] = 'n8n_webhook';
                }
                $p['apiKey'] = !empty($p['apiKey']) ? '***' : '';
                if (array_key_exists('authToken', $p)) {
                    $p['authToken'] = !empty($p['authToken']) ? '***' : '';
                }
                return $p;
            }, $val);
        }
        $data = [
            'cle'        => $cle,
            'valeur'     => eq_catalog_stringify_value($val),
            'modifie_le' => $now,
        ];
        $updateCols = ['valeur', 'modifie_le'];
        if ($hasFlag) {
            $data['modifie_par_admin'] = 1;
            $updateCols[] = 'modifie_par_admin';
        }
        eq_upsert('configuration_ia', $data, ['cle'], $updateCols);
    }
    eq_catalog_reset_cache();
    return true;
}

/**
 * Synchronise automatiquement le blob `admin_data` (sauvegardé par admin.php via api/sync.php)
 * vers les tables SQL dédiées (`configuration_site`, `configuration_ia`, `niveaux_config`,
 * `filieres_config`, `matieres_config`) en marquant chaque ligne `modifie_par_admin = 1`
 * et `supprime = 1` pour les éléments retirés (persistance push-safe).
 *
 * @param array<string, mixed> $adminData Snapshot décodé de `eduquest_admin_data`
 * @return void
 */
function eq_catalog_sync_from_admin_data(array $adminData): void
{
    try {
        if (isset($adminData['siteConfig']) && is_array($adminData['siteConfig'])) {
            eq_catalog_save_site_config($adminData['siteConfig']);
        }
        if (isset($adminData['aiConfig']) && is_array($adminData['aiConfig'])) {
            eq_catalog_save_ai_config($adminData['aiConfig']);
        }

        // Niveaux scolaires (si personnalisés dans admin_data.levels)
        if (isset($adminData['levels']) && is_array($adminData['levels']) && count($adminData['levels']) > 0 && eq_table_exists('niveaux_config')) {
            $presentIds = [];
            foreach (array_values($adminData['levels']) as $idx => $lvl) {
                if (!is_array($lvl) || empty($lvl['id'])) {
                    continue;
                }
                $lvl['order'] = $idx + 1;
                if (eq_catalog_save_level($lvl)) {
                    $presentIds[] = (string)$lvl['id'];
                }
            }
            if ($presentIds) {
                $ph = implode(', ', array_fill(0, count($presentIds), '?'));
                eq_query(
                    "UPDATE niveaux_config SET supprime = 1, actif = 0, modifie_par_admin = 1, modifie_le = ? WHERE id NOT IN ($ph)",
                    array_merge([eq_now()], $presentIds)
                );
            }
        }

        // Filières (si personnalisées dans admin_data.filieres)
        if (isset($adminData['filieres']) && is_array($adminData['filieres']) && count($adminData['filieres']) > 0 && eq_table_exists('filieres_config')) {
            $presentIds = [];
            foreach (array_values($adminData['filieres']) as $idx => $fil) {
                if (!is_array($fil) || empty($fil['id'])) {
                    continue;
                }
                $fil['order'] = $idx + 1;
                if (eq_catalog_save_filiere($fil)) {
                    $presentIds[] = (string)$fil['id'];
                }
            }
            if ($presentIds) {
                $ph = implode(', ', array_fill(0, count($presentIds), '?'));
                eq_query(
                    "UPDATE filieres_config SET supprime = 1, actif = 0, modifie_par_admin = 1, modifie_le = ? WHERE id NOT IN ($ph)",
                    array_merge([eq_now()], $presentIds)
                );
            }
        }

        // Matières : overrides + customs dans matieres_config
        if (isset($adminData['subjects']) && is_array($adminData['subjects']) && eq_table_exists('matieres_config')) {
            $hasV3Cols = eq_column_exists('matieres_config', 'modifie_par_admin');
            $now = eq_now();

            if (isset($adminData['subjects']['overrides']) && is_array($adminData['subjects']['overrides'])) {
                foreach ($adminData['subjects']['overrides'] as $id => $ov) {
                    if (!is_string($id) || !preg_match('/^[a-zA-Z0-9_-]{1,50}$/', $id) || !is_array($ov)) {
                        continue;
                    }
                    $existing = eq_query('SELECT * FROM matieres_config WHERE id = ?', [$id])->fetch();
                    if (!$existing) {
                        continue;
                    }
                    $sets = ['modifie_le = ?'];
                    $params = [$now];
                    if ($hasV3Cols) {
                        $sets[] = 'modifie_par_admin = 1';
                    }
                    if (array_key_exists('name', $ov) && is_string($ov['name']) && trim($ov['name']) !== '') {
                        $sets[] = 'nom = ?';
                        $params[] = eq_str_sub(trim($ov['name']), 0, 100);
                    }
                    if (array_key_exists('icon', $ov) && is_string($ov['icon']) && trim($ov['icon']) !== '') {
                        $sets[] = 'icone = ?';
                        $params[] = eq_str_sub(trim($ov['icon']), 0, 100);
                    }
                    if (array_key_exists('band', $ov) && in_array($ov['band'], ['all', 'college', 'lycee'], true)) {
                        $sets[] = 'bande = ?';
                        $params[] = $ov['band'];
                    }
                    if (array_key_exists('allowedNiveaux', $ov) && is_array($ov['allowedNiveaux'])) {
                        $sets[] = 'classes_json = ?';
                        $params[] = json_encode(array_values($ov['allowedNiveaux']), JSON_UNESCAPED_UNICODE);
                    }
                    if (array_key_exists('allowedFilieres', $ov) && is_array($ov['allowedFilieres'])) {
                        $sets[] = 'filieres_json = ?';
                        $params[] = json_encode(array_values($ov['allowedFilieres']), JSON_UNESCAPED_UNICODE);
                    }
                    if ($hasV3Cols && array_key_exists('specialtyFilieres', $ov) && is_array($ov['specialtyFilieres'])) {
                        $sets[] = 'specialites_json = ?';
                        $params[] = json_encode(array_values($ov['specialtyFilieres']), JSON_UNESCAPED_UNICODE);
                    }
                    if (array_key_exists('enabled', $ov)) {
                        $sets[] = 'active = ?';
                        $params[] = !empty($ov['enabled']) ? 1 : 0;
                    }
                    if (array_key_exists('desc', $ov) && is_string($ov['desc'])) {
                        $sets[] = 'description = ?';
                        $params[] = eq_str_sub(trim($ov['desc']), 0, 1000);
                    }
                    if ($hasV3Cols && array_key_exists('deleted', $ov)) {
                        $sets[] = 'supprime = ?';
                        $params[] = !empty($ov['deleted']) ? 1 : 0;
                    }
                    $params[] = $id;
                    eq_query('UPDATE matieres_config SET ' . implode(', ', $sets) . ' WHERE id = ?', $params);
                }
            }

            if (isset($adminData['subjects']['customs']) && is_array($adminData['subjects']['customs'])) {
                foreach ($adminData['subjects']['customs'] as $idx => $c) {
                    if (!is_array($c) || empty($c['id'])) {
                        continue;
                    }
                    $c['isCustom'] = true;
                    $c['order'] = 200 + (int)$idx;
                    eq_catalog_save_subject($c);
                }
            }
        }
    } catch (Throwable $e) {
        // Ne bloque jamais la sauvegarde principale si une table secondaire n'est pas encore migrée
    }
    eq_catalog_reset_cache();
}

/**
 * Construit la charge utile compacte SQL-first injectée dans `window.EDUQUEST_SERVER.catalog`.
 * Aucun secret n8n / clé API n'est jamais exposé aux non-administrateurs.
 *
 * Scopes supportés (optimisation AlwaysData / HTML) :
 * - `'minimal'` (credits.php, legal.php) : `siteConfig` uniquement (évite 4 requêtes SQL).
 * - `'menu'`    (index.php)              : `levels`, `filieres`, `siteConfig` (évite 43 matières + IA).
 * - `'full'`    (dashboard, map, admin)  : catalogue complet SQL-first.
 *
 * @param bool   $isAdmin true si la session courante est administrateur authentifié
 * @param string $scope   Portée du catalogue ('minimal'|'menu'|'full')
 * @return array<string, mixed>
 */
function eq_catalog_public_payload(bool $isAdmin = false, string $scope = 'full'): array
{
    if ($scope === 'minimal') {
        return [
            'source'     => 'sql',
            'scope'      => 'minimal',
            'siteConfig' => eq_catalog_get_site_config(),
        ];
    }
    if ($scope === 'menu') {
        return [
            'source'     => 'sql',
            'scope'      => 'menu',
            'levels'     => eq_catalog_get_levels(false),
            'filieres'   => eq_catalog_get_filieres(false),
            'siteConfig' => eq_catalog_get_site_config(),
        ];
    }
    $ai = eq_catalog_get_ai_config(false, $isAdmin);
    return [
        'source'                 => 'sql',
        'scope'                  => 'full',
        'levels'                 => eq_catalog_get_levels(false),
        'filieres'               => eq_catalog_get_filieres(false),
        'subjects'               => eq_catalog_get_subjects(false),
        'siteConfig'             => eq_catalog_get_site_config(),
        'sqlOnlyQuestions'       => !empty($ai['sqlOnlyQuestions']),
        'autoSaveGeneratedToSql' => !array_key_exists('autoSaveGeneratedToSql', $ai) || !empty($ai['autoSaveGeneratedToSql']),
    ];
}
