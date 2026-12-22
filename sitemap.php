<?php
/* sitemap.php — sitemap.xml dynamique : URLs ABSOLUES (exigées par le protocole sitemaps),
   construites à partir du domaine réellement servi. Servi sous /sitemap.xml via .htaccess.
   Ne liste que les pages indexables : dashboard.php et map.php sont en « noindex ». */

// Sans session ni cookie : ce fichier n'est lu que par des robots
const EQ_STATELESS_ENDPOINT = true;
require __DIR__ . '/includes/bootstrap.php';
require_once __DIR__ . '/includes/seo.php';

if (!str_starts_with(eq_abs_url(''), 'http')) {
    http_response_code(404);
    exit;
}
// Chemin canonique => fichier dont la date de modification sert de lastmod (null = date inconnue)
$pages = ['' => 'index.php', 'matieres.php' => null];
foreach (array_keys(eq_seo_subjects()) as $id) {
    $pages['matieres.php?m=' . rawurlencode((string)$id)] = null;
}
$pages += ['credits.php' => 'credits.php', 'legal.php' => 'legal.php'];

header_remove('Pragma');
header('Content-Type: application/xml; charset=UTF-8');
header('Cache-Control: public, max-age=3600');
echo '<?xml version="1.0" encoding="UTF-8"?>' . "\n";
echo '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' . "\n";
foreach ($pages as $path => $file) {
    $mtime = $file !== null ? (int)@filemtime(__DIR__ . '/' . $file) : 0;
    echo '  <url><loc>' . eq_abs_url($path) . '</loc>'
        . ($mtime > 0 ? '<lastmod>' . gmdate('Y-m-d', $mtime) . '</lastmod>' : '') . "</url>\n";
}
echo "</urlset>\n";
