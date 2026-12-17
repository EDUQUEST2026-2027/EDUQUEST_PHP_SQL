<?php
/* robots.php — sert robots.txt avec une directive Sitemap ABSOLUE (la forme relative est ignorée
   par les moteurs de recherche). Servi sous /robots.txt via .htaccess. */
$https = (!empty($_SERVER['HTTPS']) && strtolower((string)$_SERVER['HTTPS']) !== 'off')
    || strtolower((string)($_SERVER['HTTP_X_FORWARDED_PROTO'] ?? '')) === 'https';
$host = (string)($_SERVER['HTTP_HOST'] ?? '');
$txt = (string)file_get_contents(__DIR__ . '/robots.txt');
if (preg_match('/^[A-Za-z0-9.\-]+(:\d{1,5})?$/', $host)) {
    $txt = preg_replace('~^Sitemap:.*$~mi', 'Sitemap: ' . ($https ? 'https://' : 'http://') . $host . '/sitemap.xml', $txt);
}
header('Content-Type: text/plain; charset=UTF-8');
header('Cache-Control: public, max-age=3600');
echo $txt;
