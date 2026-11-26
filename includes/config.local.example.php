<?php
/* =============================================================================
   CONFIG.LOCAL.EXAMPLE.PHP — EDUQUEST v2.1.2
   Modèle de configuration MySQL locale (fichier exemple versionné).
   -----------------------------------------------------------------------------
   Copiez ce fichier en « config.local.php » dans le même dossier puis adaptez
   vos identifiants. « config.local.php » est ignoré par git (.gitignore) afin
   qu'aucun secret ne soit jamais publié dans le dépôt.
   ============================================================================= */

return [
    // --- Exemple AlwaysData ---
    'host'     => 'mysql-moncompte.alwaysdata.net',
    'port'     => 3306,
    'database' => 'moncompte_eduquest',
    'username' => 'moncompte',
    'password' => 'mot-de-passe-mysql',
    'debug'    => false,

    // --- Exemple XAMPP / WAMP en local ---
    // 'host' => '127.0.0.1', 'database' => 'eduquest', 'username' => 'root', 'password' => '', 'debug' => true,
];
