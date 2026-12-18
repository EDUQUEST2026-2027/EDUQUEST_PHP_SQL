<?php
/* =============================================================================
   QUESTIONS-DATA.PHP — EDUQUEST v3.4.0 — Questions publiques SQL en fichier JS cachable
   -----------------------------------------------------------------------------
   map.php et dashboard.php embarquaient les questions publiques de questions_bank
   directement dans la page (plusieurs centaines de Ko, Cache-Control: no-store :
   retéléchargées à chaque visite). Elles sont désormais servies ici :
     questions-data.php?m=<matière>&l=<classe>&h=<empreinte>
   - même contenu qu'avant (eq_bank_questions_public : SANS bonne réponse ni explication) ;
   - empreinte `h` calculée par eq_head_bridge() à partir du nombre de questions actives,
     de leur dernière modification et de la version du code : l'URL change dès que la
     banque change, le navigateur peut donc garder le fichier (cache privé) ;
   - ETag + 304 : la revalidation forcée par le service worker ne retélécharge rien.
   Le portail de tests (site gate) s'applique comme sur les pages (bootstrap.php).
   ============================================================================= */

declare(strict_types=1);

require __DIR__ . '/includes/bootstrap.php';

$m = (isset($_GET['m']) && is_string($_GET['m']) && preg_match('/^[a-zA-Z0-9_-]{1,100}$/', $_GET['m'])) ? $_GET['m'] : null;
$l = (isset($_GET['l']) && is_string($_GET['l']) && preg_match('/^[a-zA-Z0-9_-]{1,50}$/', $_GET['l'])) ? $_GET['l'] : null;

header('Content-Type: text/javascript; charset=utf-8');
header('X-Content-Type-Options: nosniff');

if (!eq_db_ready()) {
    header('Cache-Control: no-store');
    echo "/* Base indisponible : mode secours JS */\n";
    exit;
}

$etag = '"' . eq_bank_public_fingerprint($m, $l) . '"';
header_remove('Pragma');
header('Cache-Control: private, max-age=86400');
header('ETag: ' . $etag);
$inm = (string)($_SERVER['HTTP_IF_NONE_MATCH'] ?? '');
if ($inm !== '' && trim($inm) === $etag) {
    http_response_code(304);
    exit;
}

$json = json_encode(
    eq_bank_questions_public($m, $l),
    JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_HEX_TAG | JSON_HEX_AMP | JSON_HEX_APOS | JSON_HEX_QUOT | JSON_INVALID_UTF8_SUBSTITUTE
);
echo 'window.EDUQUEST_SERVER = window.EDUQUEST_SERVER || {};window.EDUQUEST_SERVER.questions = ' . ($json ?: '[]') . ";\n";
