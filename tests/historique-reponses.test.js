'use strict';
// Historique des réponses (questions_historique) : réparation d'une ancienne table n8n homonyme
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');

test('migrate.php renomme (sans supprimer) une questions_historique au mauvais format', () => {
  const src = read('outils/migrate.php');
  assert.match(src, /function eq_migrate_table_incompatibilities\(/);
  assert.match(src, /'questions_historique' => \['user_id', 'question_id', 'correct', 'cree_le'\]/);
  assert.match(src, /RENAME TABLE/);
  assert.doesNotMatch(src, /DROP TABLE[^;]*questions_historique/);
  // La réparation passe AVANT les CREATE TABLE IF NOT EXISTS (étape 1)
  assert.ok(src.indexOf('RENAME TABLE') < src.indexOf('$stmts = eq_migrate_split_sql('));
});

test('quiz.php journalise l’échec d’écriture de l’historique au lieu de l’ignorer', () => {
  assert.match(read('api/quiz.php'), /error_log\('\[EDUQUEST quiz historique\] '/);
});

test('diagnostic.php vérifie le format de questions_historique et liste les tables hors schéma', () => {
  const src = read('outils/diagnostic.php');
  assert.match(src, /Format de questions_historique/);
  assert.match(src, /Tables hors schéma/);
});
