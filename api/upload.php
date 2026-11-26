<?php
/* =============================================================================
   API/UPLOAD.PHP — EDUQUEST v2.1.2 — Téléversement sécurisé d'images (admin)
   -----------------------------------------------------------------------------
   Requête : POST multipart/form-data, champ « image », en-tête X-CSRF-Token
   Réponse : { ok: true, url: "media.php?id=12" }
   Mesures de sécurité :
     - Réservé aux administrateurs authentifiés (session + PIN validé)
     - Taille bornée à 2 Mo et dimensions validées (1..4096 px)
     - Double vérification MIME binaire (`getimagesize` + `finfo`)
     - Ré-encodage propre via GD si présent (purge EXIF & polyglots)
     - Traçabilité dans le journal d'audit serveur (`media_upload`)
   ============================================================================= */

declare(strict_types=1);

require __DIR__ . '/../includes/bootstrap.php';

eq_api_init(EQ_MAX_API_BYTES_ADMIN);

if (!eq_is_admin()) {
    eq_fail('Accès réservé aux administrateurs.', 403);
}

const EQ_UPLOAD_MAX = 2 * 1024 * 1024; // 2 Mo
const EQ_UPLOAD_MAX_DIM = 4096;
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
if ((int)$file['size'] <= 0 || (int)$file['size'] > EQ_UPLOAD_MAX) {
    eq_fail('Image invalide ou trop lourde (2 Mo maximum).');
}

$tmpPath = (string)$file['tmp_name'];

// 1. Type réel et dimensions lus dans l'en-tête binaire
$info = @getimagesize($tmpPath);
if ($info === false || !isset(EQ_UPLOAD_TYPES[$info[2]])) {
    eq_fail('Format non autorisé : PNG, JPEG, GIF ou WebP uniquement.');
}
$width = (int)($info[0] ?? 0);
$height = (int)($info[1] ?? 0);
if ($width < 1 || $height < 1 || $width > EQ_UPLOAD_MAX_DIM || $height > EQ_UPLOAD_MAX_DIM) {
    eq_fail('Dimensions d\'image invalides (max 4096×4096 px).');
}
$mime = EQ_UPLOAD_TYPES[$info[2]];

// 2. Double vérification via Fileinfo si disponible
if (class_exists('finfo')) {
    $finfo = new finfo(FILEINFO_MIME_TYPE);
    $detected = $finfo->file($tmpPath);
    if (!is_string($detected) || $detected !== $mime) {
        eq_fail('Le contenu du fichier ne correspond pas à une image valide.');
    }
}

// 3. Ré-encodage propre via GD si disponible (nettoie EXIF et éventuels polyglots)
$data = null;
if (extension_loaded('gd')) {
    $img = null;
    if ($info[2] === IMAGETYPE_PNG && function_exists('imagecreatefrompng')) {
        $img = @imagecreatefrompng($tmpPath);
    } elseif ($info[2] === IMAGETYPE_JPEG && function_exists('imagecreatefromjpeg')) {
        $img = @imagecreatefromjpeg($tmpPath);
    } elseif ($info[2] === IMAGETYPE_WEBP && function_exists('imagecreatefromwebp')) {
        $img = @imagecreatefromwebp($tmpPath);
    }
    if ($img) {
        ob_start();
        $encoded = false;
        if ($info[2] === IMAGETYPE_PNG && function_exists('imagepng')) {
            imagesavealpha($img, true);
            $encoded = imagepng($img, null, 6);
        } elseif ($info[2] === IMAGETYPE_JPEG && function_exists('imagejpeg')) {
            $encoded = imagejpeg($img, null, 88);
        } elseif ($info[2] === IMAGETYPE_WEBP && function_exists('imagewebp')) {
            $encoded = imagewebp($img, null, 88);
        }
        $buf = ob_get_clean();
        imagedestroy($img);
        if ($encoded && is_string($buf) && strlen($buf) > 0 && strlen($buf) <= EQ_UPLOAD_MAX) {
            $data = $buf;
        }
    }
}
if ($data === null) {
    $data = (string)file_get_contents($tmpPath);
}
if (strlen($data) === 0 || strlen($data) > EQ_UPLOAD_MAX) {
    eq_fail('Image invalide ou trop lourde (2 Mo maximum).');
}

$name = eq_str_sub(preg_replace('/[^\w.\- ]+/u', '_', (string)$file['name']) ?? 'image', 0, 255);
$user = eq_current_user();

try {
    eq_query(
        'INSERT INTO medias (nom, type_mime, taille, donnees, joueur_id, cree_le) VALUES (?, ?, ?, ?, ?, ?)',
        [$name, $mime, strlen($data), $data, (int)$user['id'], eq_now()]
    );
} catch (Throwable $e) {
    // Si la table `medias` n'existait pas encore (ex. mise à jour depuis un schéma antérieur), on la crée à la volée puis on réessaie.
    $isMissingTable = str_contains($e->getMessage(), '42S02') || str_contains($e->getMessage(), '1146');
    if ($isMissingTable) {
        try {
            eq_pdo()->exec(
                'CREATE TABLE IF NOT EXISTS medias (
                    id INT AUTO_INCREMENT PRIMARY KEY,
                    nom VARCHAR(255) NOT NULL,
                    type_mime VARCHAR(50) NOT NULL,
                    taille INT NOT NULL,
                    donnees MEDIUMBLOB NOT NULL,
                    joueur_id INT DEFAULT NULL,
                    cree_le DATETIME DEFAULT CURRENT_TIMESTAMP,
                    FOREIGN KEY (joueur_id) REFERENCES joueurs(id) ON DELETE SET NULL
                ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci'
            );
            eq_query(
                'INSERT INTO medias (nom, type_mime, taille, donnees, joueur_id, cree_le) VALUES (?, ?, ?, ?, ?, ?)',
                [$name, $mime, strlen($data), $data, (int)$user['id'], eq_now()]
            );
        } catch (Throwable $e2) {
            error_log('[EDUQUEST upload auto-create] ' . $e2->getMessage());
            eq_fail('Impossible d\'enregistrer l\'image en base (vérifiez creation_tables.txt).', 500);
        }
    } else {
        error_log('[EDUQUEST upload] ' . $e->getMessage());
        eq_fail('Impossible d\'enregistrer l\'image (table medias absente ? relancez creation_tables.txt).', 500);
    }
}

eq_append_server_audit($user ? $user['email'] : 'admin', 'media_upload', 'Image envoyée : ' . $name);
eq_json(['ok' => true, 'url' => 'media.php?id=' . (int)eq_pdo()->lastInsertId()]);
