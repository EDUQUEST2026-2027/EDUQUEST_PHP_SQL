<?php
/* sitemap.php — sitemap.xml dynamique : URLs ABSOLUES (exigées par le protocole sitemaps),
   construites à partir du domaine réellement servi. Servi sous /sitemap.xml via .htaccess. */
$https = (!empty($_SERVER['HTTPS']) && strtolower((string)$_SERVER['HTTPS']) !== 'off')
    || strtolower((string)($_SERVER['HTTP_X_FORWARDED_PROTO'] ?? '')) === 'https';
$host = (string)($_SERVER['HTTP_HOST'] ?? '');
if (!preg_match('/^[A-Za-z0-9.\-]+(:\d{1,5})?$/', $host)) {
    http_response_code(404);
    exit;
}
$base = ($https ? 'https://' : 'http://') . $host;
$pages = [
    ['index.php', 'weekly', '1.0'],
    ['map.php', 'monthly', '0.8'],
    ['credits.php', 'monthly', '0.5'],
    ['legal.php', 'yearly', '0.3'],
];
header('Content-Type: application/xml; charset=UTF-8');
header('Cache-Control: public, max-age=3600');
echo '<?xml version="1.0" encoding="UTF-8"?>' . "\n";
echo '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' . "\n";
foreach ($pages as [$path, $freq, $prio]) {
    $lastmod = gmdate('Y-m-d', (int)@filemtime(__DIR__ . '/' . $path));
    echo "  <url><loc>" . htmlspecialchars($base . '/' . $path, ENT_XML1) . "</loc><lastmod>{$lastmod}</lastmod>"
        . "<changefreq>{$freq}</changefreq><priority>{$prio}</priority></url>\n";
}
echo "</urlset>\n";
