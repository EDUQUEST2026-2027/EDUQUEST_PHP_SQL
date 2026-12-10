#!/usr/bin/env node
/* =============================================================================
   TESTS/CHECK-PROJECT.JS — Vérification globale automatisée (JS, PHP, JSON)
   -----------------------------------------------------------------------------
   Découvre dynamiquement tous les fichiers du projet (aucune liste statique
   pouvant devenir obsolète) et vérifie :
     1. Syntaxe Node (`node --check`) sur 100 % des fichiers JS (js/**, tests/**,
        outils/*.js, service-worker.js).
     2. Syntaxe PHP (`php -l`) sur 100 % des fichiers PHP (racine, api/,
        includes/, outils/) dès que le binaire `php` est présent.
     3. Validité stricte des fichiers JSON de production (`package.json`,
        `manifest.webmanifest`).
     4. Absence de marqueurs de conflit Git non résolus dans le dépôt.

   USAGE :
     node tests/check-project.js            (tout vérifier)
     node tests/check-project.js --js-only  (JS + JSON uniquement)
     node tests/check-project.js --php-only (PHP uniquement)
   ============================================================================= */

'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const args = new Set(process.argv.slice(2));
const jsOnly = args.has('--js-only');
const phpOnly = args.has('--php-only');

const IGNORED_DIRS = new Set(['node_modules', '.git', 'vendor', 'storage', 'Image', 'Musique', 'fonts']);

function walkFiles(dir, ext, out = []) {
    if (!fs.existsSync(dir)) return out;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (IGNORED_DIRS.has(entry.name)) continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
            walkFiles(full, ext, out);
        } else if (entry.isFile() && entry.name.endsWith(ext)) {
            out.push(full);
        }
    }
    return out;
}

function rel(p) {
    return path.relative(ROOT, p).replace(/\\/g, '/');
}

const errors = [];

// 1. Contrôle syntaxique JS exhaustif
if (!phpOnly) {
    const jsFiles = [
        ...walkFiles(path.join(ROOT, 'js'), '.js'),
        ...walkFiles(path.join(ROOT, 'tests'), '.js'),
        ...walkFiles(path.join(ROOT, 'outils'), '.js'),
    ];
    const sw = path.join(ROOT, 'service-worker.js');
    if (fs.existsSync(sw)) jsFiles.push(sw);
    jsFiles.sort();

    for (const file of jsFiles) {
        const res = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
        if (res.status !== 0) {
            errors.push(`[JS] Erreur syntaxique dans ${rel(file)}:\n${(res.stderr || res.stdout || '').trim()}`);
        }
    }
    console.log(`[check:js] ${jsFiles.length} fichier(s) JavaScript vérifié(s).`);

    // 2. Validité JSON stricte
    const jsonFiles = ['package.json', 'manifest.webmanifest'];
    for (const jf of jsonFiles) {
        const full = path.join(ROOT, jf);
        if (!fs.existsSync(full)) {
            errors.push(`[JSON] Fichier requis introuvable : ${jf}`);
            continue;
        }
        try {
            JSON.parse(fs.readFileSync(full, 'utf8'));
        } catch (err) {
            errors.push(`[JSON] JSON invalide dans ${jf} : ${err.message}`);
        }
    }
    console.log(`[check:json] ${jsonFiles.length} fichier(s) JSON vérifié(s).`);
}

// 3. Contrôle syntaxique PHP exhaustif (si php est installé sur la machine)
if (!jsOnly) {
    const phpFiles = [
        ...fs.readdirSync(ROOT)
            .filter(name => name.endsWith('.php'))
            .map(name => path.join(ROOT, name)),
        ...walkFiles(path.join(ROOT, 'api'), '.php'),
        ...walkFiles(path.join(ROOT, 'includes'), '.php'),
        ...walkFiles(path.join(ROOT, 'outils'), '.php'),
    ].filter(f => fs.existsSync(f)).sort();

    const phpProbe = spawnSync('php', ['-v'], { encoding: 'utf8' });
    if (phpProbe.error || phpProbe.status !== 0) {
        if (phpOnly) {
            errors.push('[PHP] Binaire `php` introuvable dans le PATH (--php-only exigé).');
        } else {
            console.log(`[check:php] Binaire php absent du PATH — ${phpFiles.length} fichier(s) PHP non linté(s) sur cet environnement.`);
        }
    } else {
        for (const file of phpFiles) {
            const res = spawnSync('php', ['-l', file], { encoding: 'utf8' });
            if (res.status !== 0) {
                errors.push(`[PHP] Erreur syntaxique dans ${rel(file)}:\n${(res.stderr || res.stdout || '').trim()}`);
            }
        }
        console.log(`[check:php] ${phpFiles.length} fichier(s) PHP vérifié(s).`);
    }
}

// 4. Recherche de marqueurs de conflit Git non résolus
if (!phpOnly) {
    const codeFiles = [
        ...walkFiles(path.join(ROOT, 'js'), '.js'),
        ...walkFiles(path.join(ROOT, 'css'), '.css'),
        ...walkFiles(path.join(ROOT, 'api'), '.php'),
        ...walkFiles(path.join(ROOT, 'includes'), '.php'),
        ...walkFiles(path.join(ROOT, 'sql'), '.sql'),
    ];
    const conflictRe = /^(<<<<<<<|=======|>>>>>>>)\s/m;
    for (const file of codeFiles) {
        const content = fs.readFileSync(file, 'utf8');
        if (conflictRe.test(content)) {
            errors.push(`[GIT] Marqueur de conflit détecté dans ${rel(file)}`);
        }
    }
}

if (errors.length > 0) {
    console.error(`\n❌ ${errors.length} erreur(s) détectée(s) :\n`);
    for (const e of errors) {
        console.error(' - ' + e);
    }
    process.exit(1);
}

console.log('✅ Vérification globale du projet réussie.');
