'use strict';
// Garde-fous de outils/export-anonymise.php (copie anonymisée de la base de production)
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const src = fs.readFileSync(path.join(root, 'outils/export-anonymise.php'), 'utf8');
const wf = fs.readFileSync(path.join(root, '.github/workflows/export-anonymise.yml'), 'utf8');

test('export anonymisé : CLI uniquement et lecture seule', () => {
  assert.match(src, /PHP_SAPI !== 'cli'/);
  assert.match(src, /SET SESSION TRANSACTION READ ONLY/);
  assert.match(src, /START TRANSACTION WITH CONSISTENT SNAPSHOT/);
  assert.doesNotMatch(src, /\b(INSERT|UPDATE|DELETE|DROP|ALTER|TRUNCATE|REPLACE)\b[^\n]*\$pdo->(exec|query|prepare)/);
  assert.doesNotMatch(src.replace(/\$write\([^;]*;/g, ''), /->exec\(\s*['"](INSERT|UPDATE|DELETE|DROP|ALTER|TRUNCATE)/i);
});

test('export anonymisé : données personnelles et secrets remplacés', () => {
  for (const col of ['password_hash', 'email_tente', 'user_agent', 'code_invitation', 'acteur', 'traite_par', 'cree_par']) {
    assert.ok(src.includes(`'${col}'`), `colonne ${col} traitée`);
  }
  for (const t of ['notes_enseignant', 'messages_prof', 'devoirs_missions', 'signalements_questions', 'classes_groupes']) {
    assert.match(src, new RegExp(`'${t}'\\s*=>\\s*\\[`), `texte libre de ${t} masqué`);
  }
  assert.match(src, /TABLE INCONNUE DU SCHÉMA/);
  assert.match(src, /eq_anon_placeholder_media/);
});

test('workflow d’export : manuel, chiffré, brouillon, main uniquement', () => {
  assert.match(wf, /on:\s*\n\s*workflow_dispatch:/);
  assert.doesNotMatch(wf, /\n\s*push:/);
  assert.match(wf, /github\.ref == 'refs\/heads\/main'/);
  assert.match(wf, /\| age -r "\$AGE_RECIPIENT"/);
  assert.match(wf, /--draft/);
  assert.doesNotMatch(wf, /upload-artifact/);
});
