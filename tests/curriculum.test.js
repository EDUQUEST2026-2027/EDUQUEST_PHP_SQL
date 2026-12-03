/* =============================================================================
   TESTS/CURRICULUM.TEST.JS — EDUQUEST v2.2.0
   Suite dédiée aux 2 chantiers globaux :
   1. Priorité 1 — Référentiel pédagogique (Curriculum source unique de vérité,
      parité SQL, séparation bac_pro_ciel / bts_ciel + alias 'ciel', Français
      exclu en Terminale G/T mais conservé en Bac Pro & BTS, chapitres officiels).
   2. Priorité 2 — Qualité banque de questions (filtrage par classe des niveaux
      1–5, étanchéité inter-classes 6e≠3e, 6 formats, difficulté 1..3, chapitres,
      et pilotage réel de la difficulté par AdaptiveEngine).

   EXÉCUTION : node --test tests/curriculum.test.js
   ============================================================================= */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');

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
const AdaptiveEngine = require(path.join(ROOT, 'js', 'core', 'adaptive-engine.js'));

test.describe('Priorité 1 — Référentiel pédagogique unifié (Curriculum)', () => {
    test('validateCurriculum() passe avec 0 erreur et couvre 9 niveaux, 19 filières, 43 matières et 43 programmes', () => {
        const res = Curriculum.validateCurriculum();
        assert.equal(res.ok, true, `Erreurs référentiel : ${res.errors.join(' | ')}`);
        assert.equal(res.stats.levels, 9);
        assert.equal(res.stats.filieres, 19);
        assert.equal(res.stats.subjects, 43);
        assert.equal(res.stats.programs, 43);
    });

    test('Séparation bac_pro_ciel / bts_ciel avec alias transparent "ciel"', () => {
        assert.equal(Curriculum.normalizeFiliereId('ciel', '2nde'), 'bac_pro_ciel');
        assert.equal(Curriculum.normalizeFiliereId('ciel', 'terminale'), 'bac_pro_ciel');
        assert.equal(Curriculum.normalizeFiliereId('ciel', 'bts1'), 'bts_ciel');
        assert.equal(Curriculum.normalizeFiliereId('ciel', 'bts2'), 'bts_ciel');

        assert.equal(AdminStore.isSubjectAllowedForNiveau({ id: 'pse' }, 'terminale', 'bac_pro_ciel'), true);
        assert.equal(AdminStore.isSubjectAllowedForNiveau({ id: 'pse' }, 'bts1', 'bts_ciel'), false);
        assert.equal(AdminStore.isSubjectAllowedForNiveau({ id: 'cybersecurite' }, 'bts1', 'ciel'), true);
        assert.equal(AdminStore.isSubjectAllowedForNiveau({ id: 'cybersecurite' }, '2nde', 'ciel'), true);
    });

    test('Français exclu en Terminale Générale & Technologique mais conservé en Terminale Bac Pro et en BTS (CGE)', () => {
        for (const gt of ['generale', 'sciences_spe', 'nsi_spe', 'hlp_llce', 'stmg', 'sti2d', 'st2s', 'stl', 'std2a', 'sthr', 'stav', 's2tmd']) {
            assert.equal(AdminStore.isSubjectAllowedForNiveau({ id: 'francais' }, 'terminale', gt), false, `Français doit être retiré en Terminale ${gt}`);
            assert.equal(AdminStore.isSubjectAllowedForNiveau({ id: 'philo' }, 'terminale', gt), true, `Philo doit être présente en Terminale ${gt}`);
            assert.equal(AdminStore.isSubjectAllowedForNiveau({ id: 'francais' }, '1ere', gt), true, `Français doit être présent en 1ère ${gt}`);
        }
        for (const pro of ['bac_pro_ciel', 'bac_pro_melec', 'bac_pro_assp']) {
            assert.equal(AdminStore.isSubjectAllowedForNiveau({ id: 'francais' }, 'terminale', pro), true, `Français conservé en Terminale ${pro}`);
            assert.equal(AdminStore.isSubjectAllowedForNiveau({ id: 'philo' }, 'terminale', pro), false, `Philo absente en Bac Pro ${pro}`);
        }
        for (const bts of ['bts_ciel', 'bts_sio', 'bts_mco', 'bts_cg']) {
            assert.equal(AdminStore.isSubjectAllowedForNiveau({ id: 'francais' }, 'bts1', bts), true, `CGE (Français) conservé en BTS1 ${bts}`);
            assert.equal(AdminStore.isSubjectAllowedForNiveau({ id: 'francais' }, 'bts2', bts), true, `CGE (Français) conservé en BTS2 ${bts}`);
        }
    });

    test('Nettoyage des matières hors-filière (spécialités techno/pro/BTS strictement cloisonnées)', () => {
        assert.equal(AdminStore.isSubjectAllowedForNiveau({ id: 'nsi' }, '2nde', 'generale'), false);
        assert.equal(AdminStore.isSubjectAllowedForNiveau({ id: 'spcl' }, 'terminale', 'st2s'), false);
        assert.equal(AdminStore.isSubjectAllowedForNiveau({ id: 'spcl' }, 'terminale', 'sti2d'), false);
        assert.equal(AdminStore.isSubjectAllowedForNiveau({ id: 'pse' }, 'terminale', 'stl'), false);
        assert.equal(AdminStore.isSubjectAllowedForNiveau({ id: 'pse' }, 'terminale', 'st2s'), false);
        assert.equal(AdminStore.isSubjectAllowedForNiveau({ id: 'llce' }, 'terminale', 'sthr'), false);
        assert.equal(AdminStore.isSubjectAllowedForNiveau({ id: 'llce' }, 'terminale', 'std2a'), false);
        assert.equal(AdminStore.isSubjectAllowedForNiveau({ id: 'dev_bdd' }, 'terminale', 'stmg'), false);
        assert.equal(AdminStore.isSubjectAllowedForNiveau({ id: 'maths' }, 'bts1', 'bts_mco'), false);
        assert.equal(AdminStore.isSubjectAllowedForNiveau({ id: 'maths' }, 'bts1', 'bts_cg'), true);
    });

    test('Parité stricte entre Curriculum.SUBJECTS et creation_tables.txt (matieres_config)', () => {
        const sql = fs.readFileSync(path.join(ROOT, 'creation_tables.txt'), 'utf8');
        const re = /^\s*\('([a-z0-9_]+)',\s*'((?:[^']|'')*)',\s*'([^']*)',\s*'([^']*)',\s*'(\[[^\]]*\])',\s*'(\[[^\]]*\])'/gm;
        const found = new Map();
        let m;
        while ((m = re.exec(sql)) !== null) {
            found.set(m[1], { band: m[4], classes: JSON.parse(m[5]), filieres: JSON.parse(m[6]) });
        }
        assert.equal(found.size, Curriculum.SUBJECTS.length);
        for (const s of Curriculum.SUBJECTS) {
            const row = found.get(s.id);
            assert.ok(row, `${s.id} manquant dans creation_tables.txt`);
            assert.equal(row.band, s.band);
            assert.deepEqual([...row.classes].sort(), [...s.allowedNiveaux].sort());
            assert.deepEqual([...row.filieres].sort(), [...s.allowedFilieres].sort());
        }
        assert.match(sql, /CREATE TABLE IF NOT EXISTS questions_bank/i);
    });
});

test.describe('Priorité 2 — Qualité, diversité multi-formats & difficulté adaptative', () => {
    test('Les leçons de vitrine (RAW_DASH_SUBJECTS) sont filtrées par classe dans extend()', () => {
        const appSrc = fs.readFileSync(path.join(ROOT, 'js', 'app.js'), 'utf8');
        const rawMatch = appSrc.match(/const RAW_DASH_SUBJECTS = (\[[\s\S]*?\n\]);/);
        assert.ok(rawMatch);
        const rawSubs = eval(rawMatch[1]);
        const maths = rawSubs.find(s => s.id === 'maths');
        const francais = rawSubs.find(s => s.id === 'francais');

        const maths6e = QuestionBank.extend(maths, 15, '6eme');
        assert.equal(maths6e.lessons.some(l => /Pythagore/i.test(l.q || l.title)), false, 'Pythagore ne doit pas apparaître en 6ème');

        const francaisBts = QuestionBank.extend(francais, 15, 'bts2');
        assert.equal(francaisBts.lessons.some(l => /Le chat noir dort/i.test(l.q || '')), false, 'Question 6ème ne doit pas apparaître en BTS 2');
    });

    test('Étanchéité inter-classes dans FACT_BANKS (aucune question de 3ème en Histoire 6ème)', () => {
        const hist6e = QuestionBank.getQuestionsForNiveau('histoire', '6eme');
        assert.ok(hist6e.length >= 8);
        for (const q of hist6e) {
            assert.equal(q.levels.includes('3eme'), false, `Question de 3ème infiltrée en 6ème : ${q.q}`);
        }
    });

    test('Diversité multi-formats (6 formats) & qualité (0 doublon sur 50 niveaux, chapitres, difficulté, exp >= 30 car.)', () => {
        const globalTypes = new Set();
        for (const sid of ['maths', 'francais', 'histoire', 'svt', 'cybersecurite', 'pse', 'stss', 'hlp']) {
            const niv = Curriculum.getSubject(sid).allowedNiveaux[0];
            const ext = QuestionBank.extend({ id: sid, lessons: [] }, 50, niv);
            const sigs = new Set();
            const localTypes = new Set();
            for (const l of ext.lessons) {
                assert.equal(AdminStore.validateLesson(l), null, `${sid} (${niv}) invalide`);
                assert.ok(l.difficulty >= 1 && l.difficulty <= 3);
                assert.ok(l.chapter && l.chapter.length > 0);
                assert.ok(l.exp && l.exp.length >= 30, `Explication trop courte sur ${sid}: ${l.exp}`);
                localTypes.add(l.type);
                globalTypes.add(l.type);
                sigs.add(QuestionBank.questionSignature(l));
            }
            assert.equal(sigs.size, 50, `Doublons détectés sur ${sid} (${niv})`);
            assert.ok(localTypes.size >= 4, `Diversité trop faible sur ${sid}: ${[...localTypes].join(',')}`);
        }
        assert.equal(globalTypes.size, 6, `Les 6 formats doivent être représentés, trouvés : ${[...globalTypes].join(',')}`);
    });

    test('AdaptiveEngine cible réellement la difficulté 1 en remédiation et 2-3 en approfondissement', () => {
        AdaptiveEngine.resetAll();
        // 2 échecs → palier remediation
        AdaptiveEngine.recordOutcome('svt', '3eme', { isCorrect: false, firstTry: false });
        AdaptiveEngine.recordOutcome('svt', '3eme', { isCorrect: false, firstTry: false });
        const remPick = AdaptiveEngine.pickLocalQuestion({ subjectId: 'svt', levelIndex: 10, niveau: '3eme', adaptiveMode: true });
        assert.equal(remPick.difficultyTier, 'remediation');
        assert.equal(remPick.lesson.difficulty, 1);
        assert.ok(['qcm', 'vrai_faux', 'texte_a_choix'].includes(remPick.lesson.type));

        // 3 succès → palier approfondissement
        AdaptiveEngine.resetBucket('svt', '3eme');
        AdaptiveEngine.recordOutcome('svt', '3eme', { isCorrect: true, firstTry: true });
        AdaptiveEngine.recordOutcome('svt', '3eme', { isCorrect: true, firstTry: true });
        AdaptiveEngine.recordOutcome('svt', '3eme', { isCorrect: true, firstTry: true });
        const appPick = AdaptiveEngine.pickLocalQuestion({ subjectId: 'svt', levelIndex: 10, niveau: '3eme', adaptiveMode: true });
        assert.equal(appPick.difficultyTier, 'approfondissement');
        assert.ok(appPick.lesson.difficulty >= 2);
    });

    test('Capacité massive : >= 300 questions authentiquement distinctes et valides sur un échantillon complet + 150 niveaux consécutifs sans répétition', () => {
        const samplePairs = [
            ['maths', '6eme'], ['maths', 'terminale'], ['maths', 'bts2'],
            ['francais', '4eme'], ['histoire', '3eme'], ['emc', 'terminale'],
            ['svt', '1ere'], ['cybersecurite', 'bts1'], ['reseaux', 'bts2'],
            ['comptabilite', 'bts1'], ['pse', '1ere'], ['spectacle', '2nde'],
        ];
        for (const [sid, niv] of samplePairs) {
            const ext = QuestionBank.extend({ id: sid, lessons: [] }, 300, niv);
            const sigs = new Set();
            const formats = new Set();
            for (const l of ext.lessons) {
                assert.equal(AdminStore.validateLesson(l), null, `${sid} (${niv}) invalide`);
                if (l.type === 'texte_a_choix' && Array.isArray(l.choices)) {
                    for (const opt of l.choices.flat()) {
                        assert.ok(String(opt || '').length <= 40, `Option <select> trop longue (${opt.length} car.) sur ${sid} (${niv}): ${opt}`);
                    }
                    const qNorm = String(l.q || '').trim().toLowerCase();
                    const bNorm = String(l.textWithBlanks || '').trim().toLowerCase();
                    assert.ok(qNorm.length < 25 || !bNorm.includes(qNorm), `Énoncé dupliqué dans texte_a_choix sur ${sid} (${niv})`);
                }
                sigs.add(QuestionBank.questionSignature(l));
                formats.add(l.type);
            }
            assert.equal(sigs.size, 300, `${sid} (${niv}) doit produire 300 questions distinctes (obtenu ${sigs.size})`);
            assert.ok(formats.size >= 4, `${sid} (${niv}) doit varier >= 4 formats`);
        }

        // Anti-répétition AdaptiveEngine sur 150 parties consécutives (> 100 niveaux)
        for (const [sid, niv] of [['maths', '3eme'], ['emc', 'terminale'], ['cybersecurite', 'bts1']]) {
            AdaptiveEngine.resetAll();
            const seen = new Set();
            for (let i = 0; i < 150; i++) {
                const pick = AdaptiveEngine.pickLocalQuestion({ subjectId: sid, levelIndex: i % 100, niveau: niv, adaptiveMode: true });
                seen.add(pick.signature);
            }
            assert.equal(seen.size, 150, `AdaptiveEngine ne doit répéter aucune question sur 150 niveaux (${sid} ${niv})`);
        }
    });

    test('Tri et chaînage en séquences : QuestionBank.extend() & AdminStore.getSubjectQuestionsForGrade()', () => {
        for (const [sid, niv] of [['maths', '6eme'], ['francais', '3eme'], ['cybersecurite', 'bts1'], ['histoire', 'terminale']]) {
            const ext = QuestionBank.extend({ id: sid, lessons: [] }, 60, niv);
            assert.ok(Array.isArray(ext.sequences) && ext.sequences.length >= 2, `${sid} (${niv}) doit contenir >= 2 séquences`);
            let prevSeq = 0;
            let prevDiffInSeq = 0;
            let totalFromSeq = 0;
            for (let i = 0; i < ext.lessons.length; i++) {
                const l = ext.lessons[i];
                assert.equal(l.levelNumber, i + 1);
                assert.equal(l.prevLevel, i > 0 ? i : null);
                assert.equal(l.nextLevel, i + 1 < ext.lessons.length ? i + 2 : null);
                assert.ok(l.sequenceIndex >= prevSeq, `Séquences non triées sur ${sid} (${niv}) au niveau ${i + 1}`);
                if (l.sequenceIndex === prevSeq) {
                    assert.ok((l.difficulty || 1) >= prevDiffInSeq, `Difficulté non croissante dans la séquence ${l.sequenceIndex} (${sid} ${niv})`);
                } else {
                    prevDiffInSeq = 0;
                }
                prevSeq = l.sequenceIndex;
                prevDiffInSeq = l.difficulty || 1;
            }
            for (const seq of ext.sequences) {
                totalFromSeq += seq.count;
                assert.equal(seq.endLevel - seq.startLevel + 1, seq.count, `Séquence ${seq.index} doit être contiguë`);
            }
            assert.equal(totalFromSeq, 60, `Somme des séquences = 60 niveaux sur ${sid} (${niv})`);

            // Vérifie l'API admin (séquences + questions triées)
            const adm = AdminStore.getSubjectQuestionsForGrade(sid, niv, 0, 30);
            assert.equal(adm.generated.length, 30);
            assert.ok(Array.isArray(adm.sequences) && adm.sequences.length >= 2);
            for (let i = 1; i < adm.generated.length; i++) {
                assert.ok(adm.generated[i].sequenceIndex >= adm.generated[i - 1].sequenceIndex);
            }
        }
    });

    test('Étanchéité stricte aux programmes officiels (0 hors-programme en Techno Collège, Maths, Sciences, Histoire, Langues et Spécialités)', () => {
        const appSrc = fs.readFileSync(path.join(ROOT, 'js', 'app.js'), 'utf8');
        const rawSubs = eval(appSrc.match(/const RAW_DASH_SUBJECTS = (\[[\s\S]*?\n\]);/)[1]);
        const guards = [
            ['techno', ['6eme', '5eme', '4eme', '3eme'], /\b(adresse ip|routeur|switch|commutateur|trame|ethernet|wi-?fi|bluetooth|binaire sur 4 bits|octet)\b/i],
            ['physique', ['6eme'], /(loi d'ohm|U = R|P = U|P = m|newton|voltmètre|ampèremètre|340 m\/s|300 000)/i],
            ['physique', ['5eme'], /(loi d'ohm|U = R|P = U|P = m|voltmètre|ampèremètre)/i],
            ['chimie', ['6eme'], /(numéro atomique|proton|\bion\b|\banion\b|\bcation\b|\bpH\b|H₂O|CO₂|CH₄|sulfate de cuivre)/i],
            ['chimie', ['4eme'], /(numéro atomique|\bpH\b|nitrate d'argent|fiole jaugée)/i],
            ['histoire', ['6eme'], /(1789|1804|1848|1914|1916|1918|1940|1944|1958|1962|1989|1991|Shoah|Verdun|Charlemagne|Louis XIV)/i],
            ['histoire', ['5eme'], /(1789|1804|1848|1914|1918|1940|1958|1989|1991|Shoah|Verdun)/i],
            ['histoire', ['4eme'], /(1914|1916|1918|1940|1944|1958|1962|1989|1991|Shoah|Verdun|Charlemagne)/i],
            ['svt', ['6eme'], /(\bADN\b|chromosome|phagocytose|tectonique|volcanisme|insuline|pancréas|moelle osseuse|plaquettes|rétine|chloroplaste)/i],
            ['maths', ['6eme'], /(pythagore|thalès|cosinus|racine carrée|√|discriminant|dérivée|intégrale|fonction affine|angles d'un triangle)/i],
            ['maths', ['4eme'], /(fonction affine|discriminant|dérivée|intégrale|logarithme|binomiale)/i],
            ['maths', ['2nde'], /(discriminant|nombre dérivé|dérivée|intégrale|∫|logarithme|ln\(|binomiale|produit scalaire|suite arithmétique|suite géométrique)/i],
            ['maths', ['1ere'], /(intégrale|∫|logarithme|ln\()/i],
            ['anglais', ['6eme'], /(past participle|present perfect|preterite|simple past)/i],
            ['anglais', ['5eme'], /(past participle|present perfect)/i],
            ['allemand', ['6eme'], /(perfekt|accusatif|datif|génitif|konjunktiv)/i],
            ['francais', ['6eme'], /(subjonctif|conditionnel|oxymore|litote|focalisation|naturalisme)/i],
            ['ses', ['2nde'], /(schumpeter|ricardo|olson|bourdieu|externalité|asymétrie d'information|création monétaire)/i],
            ['hggsp', ['1ere'], /(new space|clausewitz|antarctique|cour pénale internationale|anthropocène|nuremberg)/i],
            ['nsi', ['1ere'], /(interblocage|deadlock|ospf|dijkstra|programmation dynamique|arbre binaire|clé étrangère)/i],
        ];
        for (const [sid, grades, forbiddenRe] of guards) {
            const rawSub = rawSubs.find(s => s.id === sid) || { id: sid, lessons: [] };
            for (const g of grades) {
                const ext = QuestionBank.extend(rawSub, 120, g);
                for (const l of ext.lessons) {
                    const correctText = (l.opts && typeof l.correct === 'number') ? l.opts[l.correct] : '';
                    const haystack = [l.title, l.chapter, l.q, l.textWithBlanks, correctText, ...(l.items || []), ...(l.targets || [])].filter(Boolean).join(' | ');
                    assert.equal(forbiddenRe.test(haystack), false, `Fuite hors-programme détectée sur ${sid} (${g}) : ${l.q}`);
                }
            }
        }
    });
});
