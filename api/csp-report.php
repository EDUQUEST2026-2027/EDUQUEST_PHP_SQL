<?php
/**
 * API/CSP-REPORT.PHP — EDUQUEST — Collecte des violations CSP (mode observation, lot 8, V-14)
 *
 * Point de collecte appelé par le NAVIGATEUR (directive `report-uri` de l'en-tête
 * Content-Security-Policy-Report-Only) : POST sans jeton CSRF ni session, corps
 * `application/csp-report` ou `application/reports+json`.
 * Sécurité :
 *   - aucune session PHP ouverte, aucune donnée renvoyée (204 vide) ;
 *   - corps lu au plus EQ_CSP_MAX_BODY octets (8 Ko), sinon ignoré ;
 *   - limite par IP (60 rapports par minute) et globale (600 par minute), via kv_counters
 *     (clés HMAC, sans IP en clair) ;
 *   - stockage agrégé et borné (`csp_rapports` : directive, source sans paramètres, page, compteur),
 *     purgé selon la durée de conservation des journaux ;
 *   - rien n'est enregistré si l'admin a désactivé le mode observation (réglage cspReportOnly).
 * Consultation : panneau admin, Logs & Sécurité (api/logs.php, action csp_summary).
 *
 * @package EduQuest\API
 */

declare(strict_types=1);

const EQ_STATELESS_ENDPOINT = true;

require __DIR__ . '/../includes/bootstrap.php';

eq_send_security_headers(true);

/** Réponse vide (le navigateur n'attend rien). */
function eq_csp_done(int $status = 204): never
{
    http_response_code($status);
    exit;
}

if (($_SERVER['REQUEST_METHOD'] ?? 'GET') !== 'POST') {
    header('Allow: POST');
    eq_csp_done(405);
}
$len = (int)($_SERVER['CONTENT_LENGTH'] ?? 0);
if ($len > EQ_CSP_MAX_BODY) {
    eq_csp_done(413);
}
if (!eq_db_ready() || !eq_csp_report_only_enabled()) {
    eq_csp_done();
}

$ipKey = 'eq_csp_ip:' . eq_counter_hash(eq_client_ip_bucket());
if (eq_counter_hit($ipKey, 60) > EQ_CSP_MAX_PER_IP_MINUTE || eq_counter_hit('eq_csp_global', 60) > EQ_CSP_MAX_GLOBAL_MINUTE) {
    eq_csp_done(429);
}

$fh = fopen('php://input', 'rb');
$raw = $fh ? (string)stream_get_contents($fh, EQ_CSP_MAX_BODY + 1) : '';
if ($fh) {
    fclose($fh);
}
if ($raw === '' || strlen($raw) > EQ_CSP_MAX_BODY) {
    eq_csp_done($raw === '' ? 400 : 413);
}

try {
    eq_csp_record(eq_csp_parse_reports($raw));
} catch (Throwable $e) {
    error_log('[EDUQUEST] Rapport CSP non enregistré : ' . $e->getMessage());
}
eq_csp_done();
