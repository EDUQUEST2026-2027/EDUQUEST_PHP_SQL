/* =============================================================================
   TESTS/CHAPITRES-COHERENCE.TEST.JS — EDUQUEST v3.4.0
   Suite unitaire : cohérence du chapitre attribué aux questions générées.

   MODULE TESTÉ :
   - js/question-bank.js (QuestionBank.classifyChapter, MATH_KIND_CHAPTERS, organizeInSequences)

   CAS COUVERTS :
   1. Chaque type d'exercice de maths renvoie vers un chapitre officiel existant.
   2. Aucune question de maths générée ne tombe en « Révision mixte » (chapitre explicite).
   3. « Résous l'équation… » en 3e va dans « Développement, factorisation et équations »
      (et plus dans « Arithmétique et nombres premiers »).
   4. Sur un échantillon multi-matières, une question classée par mots-clés partage
      au moins un mot-clé avec son chapitre ; sinon elle va en « Révision mixte »,
      jamais dans un chapitre tiré au hasard.
   5. Le suffixe hérité « · n/m » est retiré et le recalcul ignore l'ancien chapitre.

   EXÉCUTION : node --test tests/chapitres-coherence.test.js
   ============================================================================= */

const test = require('node:test');
const assert = require('node:assert/strict');
const QB = require('../js/question-bank.js');
const Curriculum = require('../js/core/curriculum.js');

const LEVELS = ['6eme', '5eme', '4eme', '3eme', '2nde', '1ere', 'terminale', 'bts1', 'bts2'];

test('chaque type d\'exercice de maths pointe vers un chapitre officiel existant', () => {
    for (const [niveau, map] of Object.entries(QB.MATH_KIND_CHAPTERS)) {
        const ids = new Set(Curriculum.getProgramChapters('maths', niveau).map(c => c.id));
        for (const [kind, chapterId] of Object.entries(map)) {
            assert.ok(ids.has(chapterId), `maths ${niveau} : « ${kind} » → « ${chapterId} » inconnu`);
        }
    }
});

test('les questions de maths générées ont toutes un chapitre officiel', () => {
    for (const niveau of LEVELS) {
        const labels = new Set(Curriculum.getProgramChapters('maths', niveau).map(c => c.label));
        for (let i = 0; i < 60; i++) {
            for (let v = 0; v < 3; v++) {
                const l = QB.generateOne('maths', i, niveau, v);
                assert.ok(labels.has(l.chapter), `maths ${niveau} #${i}/v${v} : « ${l.q} » → « ${l.chapter} »`);
            }
        }
    }
});

test('une équation de 3e est rangée dans le chapitre des équations', () => {
    for (let i = 0; i < 60; i++) {
        const l = QB.generateOne('maths', i, '3eme', 0);
        if (/Résous l'équation/.test(l.q)) {
            assert.equal(l.chapter, 'Développement, factorisation et équations', l.q);
        }
    }
    const c = QB.classifyChapter('maths', '3eme', { q: 'Résous l\'équation 3x + 6 = 15' });
    assert.equal(c && c.id, 'identites-equations');
});

test('échantillon multi-matières : chapitre justifié ou « Révision mixte », jamais au hasard', () => {
    const subjects = ['histoire', 'svt', 'physique', 'nsi', 'ses', 'geo', 'francais'];
    let checked = 0;
    for (const s of subjects) {
        for (const niveau of LEVELS) {
            const chapters = Curriculum.getProgramChapters(s, niveau);
            if (!chapters || chapters.length === 0) continue;
            const labels = new Set(chapters.map(c => c.label));
            for (let i = 0; i < 25; i++) {
                const l = QB.generateOne(s, i, niveau, 0);
                if (!l) continue;
                if (l.chapter === QB.REVISION_MIXTE.label) {
                    assert.equal(QB.classifyChapter(s, niveau, { ...l, chapter: '' }), null, `${s} ${niveau} : « ${l.q} » aurait dû être classée`);
                    continue;
                }
                assert.ok(labels.has(l.chapter) || l.chapter, `${s} ${niveau} : chapitre vide`);
                if (labels.has(l.chapter) && !l.sequenceId) {
                    const c = QB.classifyChapter(s, niveau, { ...l, chapter: '' });
                    assert.ok(c && c.score > 0, `${s} ${niveau} : « ${l.q} » classée « ${l.chapter} » sans aucun mot-clé`);
                }
                checked++;
            }
        }
    }
    assert.ok(checked > 300, 'échantillon trop petit : ' + checked);
});

test('organizeInSequences range les questions non reconnues en dernière séquence « Révision mixte »', () => {
    const lessons = [
        { type: 'qcm', q: 'Résous l\'équation 2x = 8', opts: ['4', '2'], correct: 0, title: 'Niveau 1' },
        { type: 'qcm', q: 'Xyzzy plugh ?', opts: ['a', 'b'], correct: 0, title: 'Niveau 2' },
    ];
    const out = QB.organizeInSequences('maths', '3eme', lessons);
    assert.equal(out.lessons[0].sequenceId, 'identites-equations');
    assert.equal(out.lessons[1].sequenceId, 'revision-mixte');
    assert.equal(out.sequences[out.sequences.length - 1].id, 'revision-mixte');
});

test('le recalcul ignore l\'ancien chapitre « Libellé · n/m » et retire la numérotation', () => {
    assert.equal(QB.stripChapterNumbering('Arithmétique et nombres premiers · 3/12'), 'Arithmétique et nombres premiers');
    const c = QB.classifyChapter('maths', '3eme', {
        q: 'Résous l\'équation 3x + 6 = 15',
        chapter: 'Arithmétique et nombres premiers · 3/12',
    }, { ignoreChapter: true });
    assert.equal(c.id, 'identites-equations');
});
