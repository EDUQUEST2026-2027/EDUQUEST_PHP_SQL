<?php
/* =============================================================================
   Modèle de configuration locale (NON versionnée).
   Copiez ce fichier en « config.local.php » dans le même dossier puis remplissez-le.
   config.local.php est ignoré par git (.gitignore) : vos mots de passe restent privés.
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
