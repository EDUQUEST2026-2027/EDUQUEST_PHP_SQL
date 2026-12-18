<?php
/* =============================================================================
   INCLUDES/CSP.PHP — EDUQUEST — CSP stricte en mode observation (lot 8, V-14)
   -----------------------------------------------------------------------------
   Observation des écarts restants par rapport à une politique plus stricte :
   - la CSP effective (bootstrap.php, eq_send_security_headers) a déjà
     `script-src 'self'` (gestionnaires d'événements en `data-on-*`, voir
     js/core/safe-actions.js) mais garde `img-src https:` et `connect-src https:` ;
   - en plus, les pages HTML reçoivent `Content-Security-Policy-Report-Only`
     avec une politique stricte (script-src 'self' sans 'unsafe-inline',
     connect-src limité au site et aux hôtes IA / n8n configurés,
     img-src 'self' data: blob:). Le navigateur n'en bloque rien : il signale
     seulement les violations à api/csp-report.php ;
   - les violations sont AGRÉGÉES dans `csp_rapports` (une ligne par directive,
     source et page, avec compteur), bornées en nombre de lignes et purgées
     selon la durée de conservation des journaux (logRetentionDays) ;
   - réglage admin `cspReportOnly` (Logs & Sécurité), activé par défaut.
   Prochaine étape : restreindre img-src / connect-src aux origines observées.
   ============================================================================= */

declare(strict_types=1);

const EQ_CSP_MAX_BODY = 8192;          // octets lus au plus par rapport
const EQ_CSP_MAX_PER_IP_MINUTE = 60;   // rapports acceptés par IP et par minute
const EQ_CSP_MAX_GLOBAL_MINUTE = 600;  // rapports acceptés par minute, toutes IP confondues
const EQ_CSP_MAX_ROWS = 2000;          // lignes agrégées distinctes au plus (au-delà : seuls les compteurs existants montent)

/** Mode observation (Report-Only) activé ? Réglage admin `cspReportOnly`, activé par défaut. */
function eq_csp_report_only_enabled(): bool
{
    return function_exists('eq_privacy_bool') ? eq_privacy_bool('cspReportOnly', true) : true;
}

/** Origine https://hôte[:port] d'une URL configurée, ou null si elle n'est pas sûre à inscrire dans l'en-tête. */
function eq_csp_origin_of(string $url): ?string
{
    $url = trim($url);
    if ($url === '' || strlen($url) > 2048) {
        return null;
    }
    $p = parse_url($url);
    if (!is_array($p) || strtolower((string)($p['scheme'] ?? '')) !== 'https') {
        return null;
    }
    $host = strtolower((string)($p['host'] ?? ''));
    if ($host === '' || preg_match('/^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?$/', $host) !== 1) {
        return null;
    }
    $port = isset($p['port']) ? (int)$p['port'] : 0;
    return 'https://' . $host . (($port > 0 && $port !== 443) ? ':' . $port : '');
}

/**
 * Hôtes autorisés dans connect-src en plus de 'self' : ceux que le NAVIGATEUR peut appeler
 * directement en mode secours (js/ai-provider.js) — Gemini par défaut et les webhooks n8n /
 * points d'accès IA configurés dans le panneau admin. En mode serveur, l'IA passe par api/ai.php.
 *
 * @return list<string>
 */
function eq_csp_connect_hosts(): array
{
    $hosts = ['https://generativelanguage.googleapis.com' => true];
    try {
        if (function_exists('eq_catalog_get_ai_config') && eq_db_ready()) {
            $ai = eq_catalog_get_ai_config(false);
            $urls = [(string)($ai['generateWebhookUrl'] ?? ''), (string)($ai['validateWebhookUrl'] ?? '')];
            foreach ((is_array($ai['providers'] ?? null) ? $ai['providers'] : []) as $p) {
                if (is_array($p)) {
                    $urls[] = (string)($p['endpoint'] ?? '');
                    $urls[] = (string)($p['validateEndpoint'] ?? '');
                }
            }
            foreach ($urls as $u) {
                $o = eq_csp_origin_of($u);
                if ($o !== null) {
                    $hosts[$o] = true;
                }
                if (count($hosts) >= 20) {
                    break;
                }
            }
        }
    } catch (Throwable $e) {
        // Configuration IA illisible : seul l'hôte par défaut est inscrit
    }
    return array_keys($hosts);
}

/** Chemin absolu de api/csp-report.php à partir du script courant (site éventuellement dans un sous-dossier). */
function eq_csp_report_path(): string
{
    $dir = str_replace('\\', '/', dirname((string)($_SERVER['SCRIPT_NAME'] ?? '/index.php')));
    $dir = rtrim(preg_replace('#[^A-Za-z0-9/_.~-]#', '', $dir) ?? '', '/');
    return $dir . '/api/csp-report.php';
}

/** Politique stricte observée (Report-Only). */
function eq_csp_report_only_policy(): string
{
    return "default-src 'self'; "
        . "script-src 'self'; "
        . "style-src 'self' 'unsafe-inline'; "
        . "font-src 'self' data:; "
        . "img-src 'self' data: blob:; "
        . "media-src 'self'; "
        . "connect-src 'self' " . implode(' ', eq_csp_connect_hosts()) . '; '
        . "worker-src 'self'; "
        . "manifest-src 'self'; "
        . "object-src 'none'; "
        . "base-uri 'self'; "
        . "form-action 'self'; "
        . "frame-ancestors 'none'; "
        . 'report-uri ' . eq_csp_report_path();
}

/** Ajoute l'en-tête Report-Only aux pages HTML (jamais aux API) si le mode observation est actif. */
function eq_csp_send_report_only_header(): void
{
    if (PHP_SAPI === 'cli' || headers_sent()) {
        return;
    }
    $script = str_replace('\\', '/', (string)($_SERVER['SCRIPT_NAME'] ?? ''));
    if (str_contains($script, '/api/') || !function_exists('eq_db_ready') || !eq_db_ready()) {
        return;
    }
    try {
        if (eq_csp_report_only_enabled()) {
            header('Content-Security-Policy-Report-Only: ' . eq_csp_report_only_policy());
        }
    } catch (Throwable $e) {
        // Jamais bloquant : la CSP effective reste envoyée
    }
}

/* ---------------------------------------------------------------------------
   Rapports
   --------------------------------------------------------------------------- */

/** Coupe une chaîne à $len caractères UTF-8 valides. */
function eq_csp_clip(mixed $v, int $len): string
{
    $s = is_scalar($v) ? (string)$v : '';
    $s = preg_replace('/[\x00-\x1F\x7F]+/', ' ', $s) ?? '';
    if (!mb_check_encoding($s, 'UTF-8')) {
        $s = mb_convert_encoding($s, 'UTF-8', 'UTF-8');
    }
    return function_exists('mb_substr') ? mb_substr($s, 0, $len, 'UTF-8') : substr($s, 0, $len);
}

/** Réduit une URL à une forme compacte sans requête ni fragment (aucune donnée personnelle des paramètres). */
function eq_csp_compact_url(string $u): string
{
    $u = trim($u);
    if ($u === '' || preg_match('/^[a-z-]+$/i', $u) === 1) {
        return strtolower($u); // inline, eval, data, blob, self…
    }
    $p = parse_url($u);
    if (!is_array($p)) {
        return '';
    }
    if (!empty($p['scheme']) && in_array(strtolower($p['scheme']), ['data', 'blob'], true)) {
        return strtolower($p['scheme']);
    }
    $host = isset($p['host']) ? strtolower((string)$p['host']) : '';
    $path = (string)($p['path'] ?? '');
    return ($host !== '' ? ($p['scheme'] ?? 'https') . '://' . $host : '') . $path;
}

/**
 * Normalise un rapport (format `report-uri` : {"csp-report": {...}} ou Reporting API :
 * [{"type": "csp-violation", "body": {...}}]) en liste de violations compactes.
 *
 * @return list<array{directive: string, source: string, page: string}>
 */
function eq_csp_parse_reports(string $raw): array
{
    $data = json_decode($raw, true);
    if (!is_array($data)) {
        return [];
    }
    $items = [];
    if (isset($data['csp-report']) && is_array($data['csp-report'])) {
        $items[] = $data['csp-report'];
    } elseif (array_is_list($data)) {
        foreach (array_slice($data, 0, 20) as $r) {
            if (is_array($r) && ($r['type'] ?? '') === 'csp-violation' && is_array($r['body'] ?? null)) {
                $items[] = $r['body'];
            }
        }
    }
    $out = [];
    foreach ($items as $b) {
        $directive = (string)($b['effective-directive'] ?? $b['effectiveDirective'] ?? $b['violated-directive'] ?? $b['violatedDirective'] ?? '');
        $directive = strtolower(trim(explode(' ', trim($directive))[0] ?? ''));
        if (preg_match('/^[a-z-]{3,40}$/', $directive) !== 1) {
            continue;
        }
        $source = eq_csp_compact_url((string)($b['blocked-uri'] ?? $b['blockedURL'] ?? $b['blockedURI'] ?? ''));
        $page = eq_csp_compact_url((string)($b['document-uri'] ?? $b['documentURL'] ?? $b['documentURI'] ?? ''));
        // Garde seulement le chemin de la page (l'hôte est le site lui-même)
        $pagePath = (string)(parse_url($page, PHP_URL_PATH) ?? '');
        $out[] = [
            'directive' => $directive,
            'source'    => eq_csp_clip($source !== '' ? $source : 'inline', 190),
            'page'      => eq_csp_clip(basename($pagePath) !== '' ? basename($pagePath) : '/', 120),
        ];
    }
    return $out;
}

/** Table des rapports disponible (migration du lot 8 jouée) ? */
function eq_csp_table_ready(): bool
{
    return function_exists('eq_table_exists') && eq_table_exists('csp_rapports');
}

/** Enregistre (agrège) des violations ; renvoie le nombre de lignes touchées. */
function eq_csp_record(array $violations): int
{
    if (!$violations || !eq_csp_table_ready()) {
        return 0;
    }
    $now = eq_now();
    $n = 0;
    $rows = null;
    foreach (array_slice($violations, 0, 20) as $v) {
        $key = substr(hash('sha256', $v['directive'] . '|' . $v['source'] . '|' . $v['page']), 0, 40);
        $upd = eq_query('UPDATE csp_rapports SET compte = compte + 1, dernier_le = ? WHERE cle = ?', [$now, $key]);
        if ($upd->rowCount() > 0) {
            $n++;
            continue;
        }
        $rows ??= (int)eq_query('SELECT COUNT(*) FROM csp_rapports')->fetchColumn();
        if ($rows >= EQ_CSP_MAX_ROWS) {
            continue; // table pleine : pas de nouvelle combinaison (les compteurs existants continuent)
        }
        eq_query(
            'INSERT INTO csp_rapports (cle, directive, source, page, compte, premier_le, dernier_le) VALUES (?, ?, ?, ?, 1, ?, ?) '
            . 'ON DUPLICATE KEY UPDATE compte = compte + 1, dernier_le = VALUES(dernier_le)',
            [$key, $v['directive'], $v['source'], $v['page'], $now, $now]
        );
        $rows++;
        $n++;
    }
    // Conservation : même durée que les journaux de sécurité (purge légère, ~1 rapport sur 50)
    if (mt_rand(1, 50) === 1) {
        $days = function_exists('eq_log_retention_days') ? eq_log_retention_days() : 365;
        eq_query('DELETE FROM csp_rapports WHERE dernier_le < ?', [date('Y-m-d H:i:s', time() - $days * 86400)]);
    }
    return $n;
}

/**
 * Synthèse pour le panneau admin : total par directive et 50 dernières violations.
 *
 * @return array{enabled: bool, ready: bool, byDirective: list<array>, latest: list<array>, total: int}
 */
function eq_csp_summary(): array
{
    $out = ['enabled' => eq_csp_report_only_enabled(), 'ready' => eq_csp_table_ready(), 'byDirective' => [], 'latest' => [], 'total' => 0];
    if (!$out['ready']) {
        return $out;
    }
    foreach (eq_query('SELECT directive, SUM(compte) AS n, COUNT(*) AS sources, MAX(dernier_le) AS dernier FROM csp_rapports GROUP BY directive ORDER BY n DESC LIMIT 30')->fetchAll() as $r) {
        $out['byDirective'][] = ['directive' => (string)$r['directive'], 'count' => (int)$r['n'], 'sources' => (int)$r['sources'], 'last' => (string)$r['dernier']];
        $out['total'] += (int)$r['n'];
    }
    foreach (eq_query('SELECT directive, source, page, compte, premier_le, dernier_le FROM csp_rapports ORDER BY dernier_le DESC, id DESC LIMIT 50')->fetchAll() as $r) {
        $out['latest'][] = [
            'directive' => (string)$r['directive'],
            'source'    => (string)$r['source'],
            'page'      => (string)$r['page'],
            'count'     => (int)$r['compte'],
            'first'     => (string)$r['premier_le'],
            'last'      => (string)$r['dernier_le'],
        ];
    }
    return $out;
}
