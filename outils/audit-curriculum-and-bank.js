#!/usr/bin/env node
/* =============================================================================
   OUTILS/AUDIT-CURRICULUM-AND-BANK.JS — EDUQUEST v2.2.0
   Script CLI d'audit qualité automatisé (Priorité 1 & Priorité 2) :
   1. Intégrité du référentiel pédagogique (`Curriculum.validateCurriculum()`).
   2. Parité stricte entre `js/core/curriculum.js`, `js/admin-store.js` et
      `creation_tables.txt` (`matieres_config`).
   3. Qualité complète de la banque de questions sur les 43 matières × classes
      autorisées × 50 niveaux :
      - 0 leçon invalide (`AdminStore.validateLesson`)
      - 0 doublon de signature sur 50 niveaux
      - Diversité >= 4 formats distincts par couple (matière, classe)
      - 0 explication manquante ou < 30 caractères
      - 0 option de secours « Autre réponse »
      - 100 % des questions rattachées à un chapitre officiel et à une difficulté 1..3

   EXÉCUTION : node outils/audit-curriculum-and-bank.js
   ============================================================================= */

'use strict';

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');

// Mock minimal localStorage pour Node
const store = new Map();
global.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
    clear: () => store.clear(),
};
global.window = global;

const Curriculum = require(path.join(ROOT, 'js', 'core', 'curriculum.js'));
const AdminStore = require(path.join(ROOT, 'js', 'admin-store.js'));
const QuestionBank = require(path.join(ROOT, 'js', 'question-bank.js'));

const errors = [];
const warnings = [];

console.log('=== AUDIT EDUQUEST v2.2.0 — RÉFÉRENTIEL & BANQUE DE QUESTIONS ===\n');

// 1. Validation du référentiel pédagogique
const curRes = Curriculum.validateCurriculum();
if (!curRes.ok) {
    curRes.errors.forEach(e => errors.push('[Curriculum] ' + e));
}
curRes.warnings.forEach(w => warnings.push('[Curriculum] ' + w));
console.log('[1/3] Référentiel Curriculum :', curRes.ok ? 'OK' : 'ECHEC', curRes.stats);

// 2. Parité stricte avec creation_tables.txt (matieres_config)
const sqlSrc = fs.readFileSync(path.join(ROOT, 'creation_tables.txt'), 'utf8');
const sqlRowRe = /^\s*\('([a-z0-9_]+)',\s*'((?:[^']|'')*)',\s*'([^']*)',\s*'([^']*)',\s*'(\[[^\]]*\])',\s*'(\[[^\]]*\])'/gm;
const sqlSubjects = new Map();
let m;
while ((m = sqlRowRe.exec(sqlSrc)) !== null) {
    sqlSubjects.set(m[1], {
        nom: m[2].replace(/''/g, "'"),
        icone: m[3],
        band: m[4],
        classes: JSON.parse(m[5]),
        filieres: JSON.parse(m[6]),
    });
}
if (sqlSubjects.size !== Curriculum.SUBJECTS.length) {
    errors.push(`[SQL] Nombre de matières différent : SQL=${sqlSubjects.size} vs Curriculum=${Curriculum.SUBJECTS.length}`);
}
for (const s of Curriculum.SUBJECTS) {
    const row = sqlSubjects.get(s.id);
    if (!row) {
        errors.push(`[SQL] Matière manquante dans creation_tables.txt : ${s.id}`);
        continue;
    }
    if (row.band !== s.band) {
        errors.push(`[SQL] Bande différente pour ${s.id}: SQL=${row.band} vs JS=${s.band}`);
    }
    if (JSON.stringify([...row.classes].sort()) !== JSON.stringify([...s.allowedNiveaux].sort())) {
        errors.push(`[SQL] Classes différentes pour ${s.id}`);
    }
    if (JSON.stringify([...row.filieres].sort()) !== JSON.stringify([...s.allowedFilieres].sort())) {
        errors.push(`[SQL] Filières différentes pour ${s.id}`);
    }
}
if (!/CREATE TABLE IF NOT EXISTS questions_bank/i.test(sqlSrc)) {
    errors.push('[SQL] Table questions_bank absente de creation_tables.txt');
}
console.log('[2/3] Parité SQL creation_tables.txt :', sqlSubjects.size, 'matières vérifiées.');

// 3. Audit qualité de la banque de questions (43 matières × classes autorisées × 300 questions)
const TARGET_PER_PAIR = 300;
const typeCounts = {};
const diffCounts = { 1: 0, 2: 0, 3: 0 };
let totalGen = 0;
let invalidCount = 0;
let dupPairs = 0;
let lowDivPairs = 0;
let shortExpCount = 0;
let missingChapCount = 0;
let fallbackOptCount = 0;
let longSelectOptCount = 0;
let dupPromptSelectCount = 0;
let seqOrderErrCount = 0;

for (const s of Curriculum.SUBJECTS) {
    for (const niv of s.allowedNiveaux) {
        const ext = QuestionBank.extend({ id: s.id, lessons: [] }, TARGET_PER_PAIR, niv);
        const seenSigs = new Set();
        const formats = new Set();
        let dups = 0;
        let prevSeqIdx = 0;
        for (let lIdx = 0; lIdx < ext.lessons.length; lIdx++) {
            const lesson = ext.lessons[lIdx];
            totalGen++;
            const t = lesson.type || 'qcm';
            typeCounts[t] = (typeCounts[t] || 0) + 1;
            formats.add(t);
            if (!lesson.sequenceId || !lesson.sequenceTitle || lesson.sequenceIndex < prevSeqIdx || lesson.levelNumber !== lIdx + 1) {
                seqOrderErrCount++;
                if (seqOrderErrCount <= 10) {
                    errors.push(`[Seq] Rupture d'ordre/lien séquentiel sur ${s.id} (${niv}) niveau ${lIdx + 1}`);
                }
            }
            prevSeqIdx = lesson.sequenceIndex || prevSeqIdx;
            if (lesson.difficulty >= 1 && lesson.difficulty <= 3) diffCounts[lesson.difficulty]++;
            if (!lesson.chapter) missingChapCount++;
            if (!lesson.exp || lesson.exp.trim().length < 30) shortExpCount++;
            if (Array.isArray(lesson.opts) && lesson.opts.some(o => String(o).startsWith('Autre réponse'))) {
                fallbackOptCount++;
            }
            if (t === 'texte_a_choix' && Array.isArray(lesson.choices)) {
                const flatChoices = lesson.choices.flat();
                if (flatChoices.some(c => String(c || '').length > 40)) {
                    longSelectOptCount++;
                    if (longSelectOptCount <= 10) {
                        errors.push(`[UI] Option <select> trop longue (> 40 car.) sur ${s.id} (${niv}) : ${flatChoices.find(c => String(c || '').length > 40)}`);
                    }
                }
                const normQ = String(lesson.q || '').trim().toLowerCase();
                const normBody = String(lesson.textWithBlanks || '').trim().toLowerCase();
                if (normQ.length >= 25 && normBody.includes(normQ)) {
                    dupPromptSelectCount++;
                    if (dupPromptSelectCount <= 10) {
                        errors.push(`[UI] Énoncé dupliqué dans texte_a_choix sur ${s.id} (${niv}) : ${lesson.q}`);
                    }
                }
            }
            const err = AdminStore.validateLesson(lesson);
            if (err) {
                invalidCount++;
                if (invalidCount <= 10) errors.push(`[Bank] ${s.id} (${niv}) invalide : ${err}`);
            }
            const sig = QuestionBank.questionSignature(lesson);
            if (seenSigs.has(sig)) dups++;
            seenSigs.add(sig);
        }
        if (dups > 0) {
            dupPairs++;
            errors.push(`[Bank] Doublons sur ${TARGET_PER_PAIR} questions pour ${s.id} (${niv}) : ${dups}`);
        }
        if (formats.size < 4) {
            lowDivPairs++;
            errors.push(`[Bank] Diversité insuffisante pour ${s.id} (${niv}) : ${[...formats].join(', ')}`);
        }
    }
}

if (shortExpCount > 0) errors.push(`[Bank] ${shortExpCount} explications trop courtes (< 30 caractères).`);
if (missingChapCount > 0) errors.push(`[Bank] ${missingChapCount} questions sans chapitre officiel.`);
if (fallbackOptCount > 0) errors.push(`[Bank] ${fallbackOptCount} options de secours « Autre réponse ».`);
if (longSelectOptCount > 0) errors.push(`[UI] ${longSelectOptCount} questions texte_a_choix avec option > 40 caractères.`);
if (dupPromptSelectCount > 0) errors.push(`[UI] ${dupPromptSelectCount} questions texte_a_choix répétant l'énoncé.`);
if (seqOrderErrCount > 0) errors.push(`[Seq] ${seqOrderErrCount} ruptures d'ordre ou de liaison séquentielle.`);

console.log('[3/3] Banque de questions :', {
    totalGen,
    typeCounts,
    diffCounts,
    invalidCount,
    dupPairs,
    lowDivPairs,
    shortExpCount,
    missingChapCount,
    fallbackOptCount,
    longSelectOptCount,
    dupPromptSelectCount,
    seqOrderErrCount,
});

if (warnings.length > 0) {
    console.log('\nAvertissements (' + warnings.length + ') :');
    warnings.forEach(w => console.log('  ⚠', w));
}

if (errors.length > 0) {
    console.error('\n❌ ÉCHEC AUDIT (' + errors.length + ' erreur(s)) :');
    errors.forEach(e => console.error('  ✖', e));
    process.exit(1);
}

console.log('\n✅ AUDIT 100 % VALIDÉ : 0 erreur sur le référentiel et les ' + totalGen + ' questions analysées.');
