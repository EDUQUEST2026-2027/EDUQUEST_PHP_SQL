<?php
/* =============================================================================
   API/UPLOAD.PHP — Envoi d'une image depuis le panneau d'administration
   Requête : POST multipart/form-data, champ « image », en-tête X-CSRF-Token
   Réponse : { ok: true, url: "media.php?id=12" }
   L'image est stockée dans la table medias (MySQL) : elle survit aux
   déploiements (git reset) et ne passe plus par le stockage du navigateur.
   ============================================================================= */

declare(strict_types=1);

require __DIR__ . '/../includes/bootstrap.php';

eq_api_init();

if (!eq_is_admin()) {
    eq_fail('Accès réservé aux administrateurs.', 403);
}

const EQ_UPLOAD_MAX = 2 * 1024 * 1024; // 2 Mo
const EQ_UPLOAD_TYPES = [
    IMAGETYPE_PNG  => 'image/png',
    IMAGETYPE_JPEG => 'image/jpeg',
    IMAGETYPE_GIF  => 'image/gif',
    IMAGETYPE_WEBP => 'image/webp',
];

$file = $_FILES['image'] ?? null;
if (!is_array($file) || !isset($file['error']) || is_array($file['error'])) {
    eq_fail('Aucune image reçue.');
}
if ($file['error'] === UPLOAD_ERR_INI_SIZE || $file['error'] === UPLOAD_ERR_FORM_SIZE) {
    eq_fail('Image trop lourde pour le serveur (2 Mo maximum).');
}
if ($file['error'] !== UPLOAD_ERR_OK || !is_uploaded_file((string)$file['tmp_name'])) {
    eq_fail('Échec de l\'envoi de l\'image (code ' . (int)$file['error'] . ').');
}
if ((int)$file['size'] > EQ_UPLOAD_MAX) {
    eq_fail('Image trop lourde (2 Mo maximum).');
}

// Type réel lu dans le contenu du fichier (et non l'extension annoncée par le navigateur)
$info = @getimagesize((string)$file['tmp_name']);
if ($info === false || !isset(EQ_UPLOAD_TYPES[$info[2]])) {
    eq_fail('Format non autorisé : PNG, JPEG, GIF ou WebP uniquement.');
}

$data = (string)file_get_contents((string)$file['tmp_name']);
$name = substr(preg_replace('/[^\w.\- ]+/u', '_', (string)$file['name']) ?? 'image', 0, 255);
$user = eq_current_user();

try {
    eq_query(
        'INSERT INTO medias (nom, type_mime, taille, donnees, joueur_id, cree_le) VALUES (?, ?, ?, ?, ?, ?)',
        [$name, EQ_UPLOAD_TYPES[$info[2]], strlen($data), $data, (int)$user['id'], eq_now()]
    );
} catch (Throwable $e) {
    error_log('[EDUQUEST upload] ' . $e->getMessage());
    eq_fail('Impossible d\'enregistrer l\'image (table medias absente ? relancez creation_tables.txt).', 500);
}

eq_json(['ok' => true, 'url' => 'media.php?id=' . (int)eq_pdo()->lastInsertId()]);
