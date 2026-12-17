/* =============================================================================
   QUESTION-BANK.JS — EDUQUEST v3.3.0
   Banque de questions et moteur de génération procédurale pour les 47 matières
   officielles et les 9 niveaux scolaires (19 filières au lycée & BTS) :
   - Collège : 6ème, 5ème, 4ème, 3ème
   - Lycée & Post-Bac : 2nde, 1ère, Terminale, BTS 1ère année, BTS 2ème année

   RÔLE ARCHITECTURAL :
   - Fournit un vivier reproductible et sans répétition jusqu'à 100 niveaux par
     matière, combinant banques factuelles ciblées par classe (`FACT_BANKS`) et
     générateurs procéduraux déterministes (42 générateurs + Maths 100 % procédural).
   - Garantit l'étanchéité stricte des cycles (aucun mélange Collège ↔ Lycée/BTS)
     et l'unicité des 4 propositions QCM (anti-doublons numériques et textuels).
   - Optimise le temps de démarrage via des variantes paresseuses (`variants`
     définies par getter sur chaque leçon lors de `extend()`).

   INTERACTIONS & EXPORTS :
   - Consommé par `js/app.js` (`ensureSubjectsLoaded`, quiz carte & dashboard)
     et `js/core/adaptive-engine.js` (sélection anti-répétition / remédiation).
   - Exports universels : `window.QuestionBank`, `globalThis.QuestionBank`,
     et `module.exports` (compatibilité tests unitaires Node.js).

   SOMMAIRE :
   0. PRNG déterministe (Mulberry32), normalisation, tirage & accords français
   1. Générateurs procéduraux par matière (Collège / Lycée / BTS)
   2. Banques de faits ciblées par classe (`FACT_BANKS`)
   3. Filtrage par cycle, caches, sélection non-répétitive & variantes lazy
   4. API publique (`generateOne`, `extend`, `getLesson`) & exports universels
   ============================================================================= */

const QuestionBank = (() => {

    /* ==========================================================================
       0. PRNG DÉTERMINISTE, NORMALISATION, TIRAGE & ACCORDS TYPOGRAPHIQUES
       ========================================================================== */

    /**
     * Calcule une graine entière non signée sur 32 bits à partir d'une chaîne
     * (hachage polynomial ×31) afin de rendre toute génération reproductible.
     *
     * @param {string} str - Clé textuelle de graine (ex. "maths:6eme:0:v0").
     * @returns {number} Entier non signé 32 bits utilisable par `seededRng`.
     */
    function hashSeed(str) {
        let h = 0;
        for (let i = 0; i < str.length; i++) {
            h = (Math.imul(31, h) + str.charCodeAt(i)) | 0;
        }
        return h >>> 0;
    }

    /**
     * Crée un générateur pseudo-aléatoire déterministe basé sur l'algorithme
     * Mulberry32, produisant des flottants uniformes dans l'intervalle [0, 1[.
     *
     * @param {number} seed - Graine numérique 32 bits (issue de `hashSeed`).
     * @returns {function(): number} Fonction renvoyant le tirage suivant dans [0, 1[.
     */
    function seededRng(seed) {
        let a = seed >>> 0;
        return function () {
            a |= 0; a = (a + 0x6D2B79F5) | 0;
            let t = Math.imul(a ^ (a >>> 15), 1 | a);
            t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
            return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
        };
    }

    /**
     * Normalise tout libellé ou identifiant de classe vers l'une des 9 clés
     * canoniques du moteur (`6eme`..`3eme`, `2nde`, `1ere`, `terminale`,
     * `bts1`, `bts2`). Repli par défaut sur `'6eme'`.
     *
     * @param {string|number} n - Niveau brut (ex. "3ème", "Terminale", "BTS 2").
     * @returns {string} Clé canonique normalisée.
     */
    function normalizeNiveau(n) {
        const str = String(n || '').toLowerCase()
            .normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim();
        if (str === 'bts2' || (str.includes('bts') && str.includes('2'))) return 'bts2';
        if (str === 'bts1' || str.includes('bts')) return 'bts1';
        if (str === '6' || str.startsWith('6')) return '6eme';
        if (str === '5' || str.startsWith('5')) return '5eme';
        if (str === '4' || str.startsWith('4')) return '4eme';
        if (str === '3' || str.startsWith('3')) return '3eme';
        if (str === '2' || str.startsWith('2') || str.includes('sec')) return '2nde';
        if (str === '1' || str.startsWith('1') || str.includes('prem')) return '1ere';
        if (str.includes('term') || str === 'tle') return 'terminale';
        if (str === 'lycee') return '2nde';
        return '6eme';
    }

    /**
     * Détermine le cycle scolaire général (`'college'` ou `'lycee'`, incluant BTS)
     * associé à un niveau donné. Utilisé pour garantir l'étanchéité entre cycles.
     *
     * @param {string} niveau - Niveau brut ou normalisé.
     * @returns {'college'|'lycee'} Bande de cycle correspondante.
     */
    function bandForNiveau(niveau) {
        const norm = normalizeNiveau(niveau);
        const lyceeGrades = ['2nde', '1ere', 'terminale', 'bts1', 'bts2'];
        return lyceeGrades.includes(norm) ? 'lycee' : 'college';
    }

    /**
     * Mélange de façon déterministe (Fisher-Yates) les options d'un QCM et
     * recalcule le nouvel indice de la bonne réponse.
     *
     * @param {Array<string>} opts - Liste initiale des propositions.
     * @param {number} correctIndex - Indice de la réponse exacte dans `opts`.
     * @param {function(): number} rng - Fonction PRNG dans [0, 1[.
     * @returns {{ opts: Array<string>, correct: number }} Options mélangées et nouvel indice.
     */
    function shuffleOptions(opts, correctIndex, rng) {
        const order = opts.map((_, i) => i);
        for (let i = order.length - 1; i > 0; i--) {
            const j = Math.floor(rng() * (i + 1));
            [order[i], order[j]] = [order[j], order[i]];
        }
        return {
            opts: order.map(i => opts[i]),
            correct: order.indexOf(correctIndex),
        };
    }

    /**
     * Ré-ordonne de manière déterministe les options des leçons écrites en dur
     * (via un clone superficiel défensif). Préserve intactes les questions validées
     * côté serveur (`serverValidated`) afin de ne pas désynchroniser l'index attendu
     * par `api/quiz.php`, ainsi que les types non-QCM.
     *
     * @param {Object} lesson - Objet leçon source.
     * @param {string} subjectId - Identifiant de la matière.
     * @param {number} index - Indice du niveau (0-based).
     * @returns {Object} Leçon clonée avec options mélangées si applicable.
     */
    function reshuffleHandWritten(lesson, subjectId, index) {
        if (!lesson || typeof lesson !== 'object') return lesson;
        const copy = { ...lesson };
        // Ne jamais permuter un QCM corrigé côté serveur : l'index est vérifié par api/quiz.php
        if (copy.serverValidated) return copy;
        if (copy.type && copy.type !== 'qcm') return copy;
        if (!Array.isArray(copy.opts) || copy.opts.length === 0) return copy;
        const safeCorrect = (Number.isInteger(copy.correct) && copy.correct >= 0 && copy.correct < copy.opts.length)
            ? copy.correct : 0;
        const rng = seededRng(hashSeed(subjectId + ':fixed:' + index));
        const { opts, correct } = shuffleOptions(copy.opts, safeCorrect, rng);
        return { ...copy, opts, correct };
    }

    /**
     * Construit exactement 3 distracteurs numériques entiers uniques et distincts
     * de `correct`. Si la liste `candidates` ne fournit pas 3 valeurs valides,
     * complète par oscillation autour de `correct` (+1, -1, +2, -2…).
     *
     * @param {number} correct - Valeur numérique exacte à exclure des distracteurs.
     * @param {Array<number>} candidates - Propositions fausses plausibles prioritaires.
     * @param {boolean} allowNegative - Autorise les distracteurs strictement négatifs.
     * @returns {Array<number>} Tableau de 3 entiers distincts.
     */
    function uniqueWrongs(correct, candidates, allowNegative) {
        const seen = new Set([correct]);
        const result = [];
        for (const c of candidates) {
            const n = Math.round(c);
            if (Number.isFinite(n) && !seen.has(n) && (allowNegative || n >= 0)) { seen.add(n); result.push(n); }
            if (result.length === 3) break;
        }
        let delta = 1;
        while (result.length < 3) {
            const n = correct + delta;
            if (!seen.has(n) && (allowNegative || n >= 0)) { seen.add(n); result.push(n); }
            delta = delta > 0 ? -delta : -delta + 1;
        }
        return result;
    }

    /**
     * Garantit exactement 3 distracteurs textuels uniques et distincts de
     * `correctStr` (dédoublonnage insensible à la casse et aux espaces externes),
     * avec vivier de secours optionnel puis repli générique.
     *
     * @param {string} correctStr - Bonne réponse à exclure.
     * @param {Array<string>} candidates - Distracteurs prioritaires.
     * @param {Array<string>} [fallbackPool] - Distracteurs secondaires en cas de doublon.
     * @returns {Array<string>} Tableau garanti de 3 chaînes uniques.
     */
    function uniqueStringWrongs(correctStr, candidates, fallbackPool) {
        const normKey = (s) => String(s ?? '').trim().toLowerCase();
        const seen = new Set([normKey(correctStr)]);
        const result = [];
        const add = (val) => {
            const s = String(val ?? '').trim();
            if (!s) return;
            const k = normKey(s);
            if (!seen.has(k)) {
                seen.add(k);
                result.push(s);
            }
        };
        (candidates || []).forEach(c => { if (result.length < 3) add(c); });
        (fallbackPool || []).forEach(c => { if (result.length < 3) add(c); });
        let idx = 1;
        while (result.length < 3) {
            add('Autre réponse ' + (idx++));
        }
        return result.slice(0, 3);
    }

    /**
     * Effectue un mélange déterministe non destructif (Fisher-Yates) d'un tableau
     * à partir d'une graine textuelle, utilisé pour les decks de tirage sans répétition.
     *
     * @template T
     * @param {Array<T>} arr - Tableau source (non muté).
     * @param {string} seedStr - Graine textuelle.
     * @returns {Array<T>} Nouvelle copie mélangée de façon reproductible.
     */
    function seededShuffle(arr, seedStr) {
        const out = arr.slice();
        const rng = seededRng(hashSeed(seedStr));
        for (let i = out.length - 1; i > 0; i--) {
            const j = Math.floor(rng() * (i + 1));
            [out[i], out[j]] = [out[j], out[i]];
        }
        return out;
    }

    /**
     * Calcule un indice séquentiel dense pour la rotation des sous-types dans les
     * générateurs procéduraux.
     *
     * INVARIANT DE COHÉRENCE DE PARITÉ :
     * `generateBankLesson()` n'invoque les générateurs procéduraux que lorsque
     * `(index + variant) % 2 === 1`. Utiliser directement `(index + variant) % 2`
     * ou `% 4` dans un générateur bloquerait définitivement les cas pairs (0 et 2).
     * La division entière par 2 restaure toutes les classes de congruence (0, 1, 2, 3…),
     * tandis que `+ variant` décale le sous-type entre les variantes d'un même niveau.
     *
     * @param {number} index - Indice du niveau (0-based).
     * @param {number} variant - Numéro de variante (0, 1, 2…).
     * @returns {number} Indice séquentiel sans biais de parité.
     */
    function procIdx(index, variant) {
        return Math.floor((index + variant) / 2) + variant;
    }

    /**
     * Helpers d'élision et de contractions typographiques françaises
     * (évite « de le », « à le », « que il », « je ai » dans les énoncés générés).
     */
    const VOWEL_OR_H_MUET_RE = /^[aàâäeéèêëiîïoôöuùûüyœæ]|^h(?!(aut|ar|ér|ou|ib|ol|ur|uit))/i;

    /**
     * Contracte la préposition « de » devant un groupe nominal (« de le » → « du »,
     * « de les » → « des », élision « d' » devant voyelle ou h muet).
     *
     * @param {string} s - Groupe nominal ou nom propre.
     * @returns {string} Syntagme prépositionnel accordé.
     */
    function deNom(s) {
        const str = String(s || '');
        if (/^le\s+/i.test(str)) return 'du ' + str.slice(3);
        if (/^les\s+/i.test(str)) return 'des ' + str.slice(4);
        if (/^(la\s+|l['’])/i.test(str)) return 'de ' + str;
        return VOWEL_OR_H_MUET_RE.test(str) ? "d'" + str : 'de ' + str;
    }

    /**
     * Applique l'élision « de » / « d' » devant un verbe à l'infinitif.
     *
     * @param {string} s - Groupe infinitif.
     * @returns {string} Forme élidée (« de … » ou « d'… »).
     */
    function deInf(s) {
        const str = String(s || '');
        return VOWEL_OR_H_MUET_RE.test(str) ? "d'" + str : 'de ' + str;
    }

    /**
     * Applique l'élision « que » / « qu' » devant une proposition subordonnée.
     *
     * @param {string} s - Début de proposition subordonnée.
     * @returns {string} Conjonction élidée suivie de la proposition.
     */
    function queClause(s) {
        const str = String(s || '');
        return /^[aàâäeéèêëiîïoôöuùûüyœæ]/i.test(str) ? "qu'" + str : 'que ' + str;
    }

    /**
     * Accorde « au » / « à l' » devant un nom masculin ou commençant par voyelle/h muet.
     *
     * @param {string} s - Nom sans article.
     * @returns {string} Forme contractée.
     */
    function auNom(s) {
        const str = String(s || '');
        return VOWEL_OR_H_MUET_RE.test(str) ? "à l'" + str : 'au ' + str;
    }

    /**
     * Formate un nom de temps grammatical en minuscule (« à l'imparfait », « au présent »).
     *
     * @param {string} tense - Temps verbal ('présent', 'imparfait', 'futur').
     * @returns {string} Locution prépositionnelle en minuscule.
     */
    function auTemps(tense) {
        return tense === 'imparfait' ? "à l'imparfait" : 'au ' + tense;
    }

    /**
     * Variante capitalisée de `auTemps` pour les débuts de phrase d'explication.
     *
     * @param {string} tense - Temps verbal ('présent', 'imparfait', 'futur').
     * @returns {string} Locution prépositionnelle avec majuscule initiale.
     */
    function auTempsCap(tense) {
        return tense === 'imparfait' ? "À l'imparfait" : 'Au ' + tense;
    }

    /**
     * Élise le pronom « je » en « j' » devant une forme verbale commençant par une voyelle.
     *
     * @param {string} person - Pronom sujet.
     * @param {string} form - Forme verbale conjuguée.
     * @returns {string} Syntagme sujet + verbe correctement élidé.
     */
    function jeForm(person, form) {
        if (person === 'je' && /^[aàâäeéèêëiîïoôöuùûüyœæ]/i.test(form)) return "j'" + form;
        return person + ' ' + form;
    }

    /* ==========================================================================
       1. GÉNÉRATEURS PROCÉDURAUX PAR MATIÈRE (COLLÈGE / LYCÉE / BTS)
       Chaque générateur produit un QCM déterministe à 4 propositions distinctes
       sans collision, indexé par (index, norm, variant, rng).
       ========================================================================== */

    /* --- 1.1 Tronc commun Collège & Lycée --- */

    /**
     * Correspondance explicite « type d'exercice procédural (kind) → chapitre officiel »
     * pour les Mathématiques, par classe. Chaque question générée porte ainsi son
     * `sequenceId` : plus aucune attribution tournante (`index % nbChapitres`).
     * Les identifiants renvoient à `Curriculum.PROGRAMS.maths[classe][].id`.
     */
    const MATH_KIND_CHAPTERS = Object.freeze({
        '6eme': {
            add: 'nombres-decimaux', sub: 'nombres-decimaux', mul: 'nombres-decimaux', div: 'nombres-decimaux',
            fraction_part: 'fractions-partage', perimetre: 'aires-perimetres', aire_rect: 'aires-perimetres',
            conversion_m: 'aires-perimetres',
        },
        '5eme': {
            relatifs_add: 'priorites-relatifs', relatifs_sub: 'priorites-relatifs', priorites: 'priorites-relatifs',
            fraction_same: 'priorites-relatifs', aire_triangle: 'angles-triangles', angle_triangle: 'angles-triangles',
            symetrie: 'angles-triangles',
        },
        '4eme': {
            puissances: 'puissances-fractions', relatifs_mul: 'puissances-fractions', pythagore: 'pythagore',
            distributivite: 'equations-1er', racine_carree: 'pythagore', vitesse: 'vitesse-volumes',
            cosinus: 'thales-cosinus',
        },
        '3eme': {
            equation: 'identites-equations', developpement: 'identites-equations', pourcentage: 'fonctions-lineaires',
            fonction_affine: 'fonctions-lineaires', probabilites: 'probabilites-brevet', thales: 'trigonometrie-thales',
            arithmetique: 'arithmetique-pgcd',
        },
        '2nde': {
            fonction_image: 'fonctions-ref', equation_produit: 'fonctions-ref', evolution_taux: 'statistiques-probas',
            milieu_coord: 'vecteurs-droites', vecteur_coord: 'vecteurs-droites', simplif_racine: 'ensembles-intervalles',
            inequation: 'ensembles-intervalles',
        },
        '1ere': {
            discriminant: 'second-degre', nombre_racines: 'second-degre', derivee_poly: 'derivation',
            suite_arith: 'suites-numeriques', suite_geom: 'suites-numeriques', produit_scalaire: 'probas-conditionnelles',
            cercle_trigo: 'exponentielle-trigo',
        },
        terminale: {
            exponentielle: 'limites-continuite', limite_ref: 'limites-continuite', logarithme: 'logarithme-primitives',
            derivee_exp_ln: 'logarithme-primitives', primitive: 'logarithme-primitives', proba_cond: 'loi-binomiale',
            loi_binomiale: 'loi-binomiale',
        },
        bts1: {
            det_2x2: 'matrices-systemes', complex_mod: 'fonctions-derivation-bts', modulo_arith: 'logique-boole-graphes',
            esperance_bin: 'stats-probas-bts', derivee_poly_bts: 'fonctions-derivation-bts',
            integrale_simple: 'fonctions-derivation-bts', taux_evol_bts: 'stats-probas-bts',
        },
        bts2: {
            det_2x2: 'optimisation-fiabilite', complex_mod: 'fourier-signal', modulo_arith: 'fourier-signal',
            esperance_bin: 'lois-continues', derivee_poly_bts: 'calcul-integral-laplace',
            integrale_simple: 'calcul-integral-laplace', taux_evol_bts: 'optimisation-fiabilite',
        },
    });

    /** Renvoie l'identifiant de chapitre officiel associé à un type d'exercice de maths ('' si inconnu). */
    function mathChapterIdForKind(norm, kind) {
        const map = MATH_KIND_CHAPTERS[norm];
        return (map && kind && map[kind]) ? map[kind] : '';
    }

    /**
     * Générateur procédural complet pour les Mathématiques (matière 100 % procédurale).
     * Adapte strictement le programme aux 7 paliers scolaires :
     * - 6ème : opérations, fractions, périmètre/aire rectangle, conversions
     * - 5ème : relatifs, priorités, fractions même dénominateur, triangle, symétrie
     * - 4ème : puissances, produit de relatifs, Pythagore, distributivité, √, vitesse, cosinus
     * - 3ème : équations, pourcentages, probabilités, identités, Thalès, affine, nombres premiers
     * - 2nde : images f(x), taux d'évolution, équation produit, milieu, racines, vecteurs, inéquations
     * - 1ère : discriminant Δ, dérivées, suites arithmétiques/géométriques, produit scalaire, trigo
     * - Terminale : exp, ln, dérivées composées, primitives, limites, probas conditionnelles, binomiale
     * - BTS 1/2 : déterminants 2×2, module complexe, modulo, espérance binomiale, dérivée/intégrale, finance
     *
     * @param {number} index - Indice du niveau (0-based).
     * @param {string} niveau - Niveau scolaire brut ou normalisé.
     * @param {number} [variant=0] - Numéro de variante (0, 1, 2…).
     * @returns {{ type: 'qcm', title: string, q: string, opts: string[], correct: number, exp: string }} Leçon QCM générée.
     */
    function generateMathLesson(index, niveau, variant = 0) {
        const norm = normalizeNiveau(niveau);
        const rng = seededRng(hashSeed('maths:' + norm + ':' + index + ':v' + variant));
        let q = '', correct = 0, wrongCandidates = [], allowNegative = false, exp = '';
        let mathKind = '';

        if (norm === '6eme') {
            const kinds = ['add', 'sub', 'mul', 'div', 'fraction_part', 'perimetre', 'aire_rect', 'conversion_m'];
            const kind = kinds[(index * 3 + variant) % kinds.length];
            mathKind = kind;
            switch (kind) {
                case 'add': {
                    const a = 12 + Math.floor(rng() * 85), b = 14 + Math.floor(rng() * 85);
                    correct = a + b;
                    q = `Combien font ${a} + ${b} ?`;
                    wrongCandidates = [correct + 10, correct - 10, correct + 1, correct - 1];
                    exp = `${a} + ${b} = ${correct}.`;
                    break;
                }
                case 'sub': {
                    const a = 35 + Math.floor(rng() * 65), b = 10 + Math.floor(rng() * (a - 15));
                    correct = a - b;
                    q = `Combien font ${a} - ${b} ?`;
                    wrongCandidates = [correct + 10, correct - 10, correct + 2, correct - 2];
                    exp = `${a} - ${b} = ${correct}.`;
                    break;
                }
                case 'mul': {
                    const a = 3 + Math.floor(rng() * 8), b = 4 + Math.floor(rng() * 8);
                    correct = a * b;
                    q = `Combien font ${a} × ${b} ?`;
                    wrongCandidates = [correct + a, correct - b, correct + 2, correct + 4];
                    exp = `${a} × ${b} = ${correct}.`;
                    break;
                }
                case 'div': {
                    const b = 3 + Math.floor(rng() * 7);
                    correct = 3 + Math.floor(rng() * 8);
                    const a = b * correct;
                    q = `Combien font ${a} ÷ ${b} ?`;
                    wrongCandidates = [correct + 1, correct - 1, correct + 2, correct - 2];
                    exp = `${a} ÷ ${b} = ${correct}.`;
                    break;
                }
                case 'fraction_part': {
                    const base = (2 + Math.floor(rng() * 10)) * 4;
                    correct = base / 4;
                    q = `Combien vaut le quart de ${base} (1/4 de ${base}) ?`;
                    wrongCandidates = [correct * 2, correct + 2, correct - 1, correct + 4];
                    exp = `Le quart de ${base} est ${base} ÷ 4 = ${correct}.`;
                    break;
                }
                case 'perimetre': {
                    const l = 4 + Math.floor(rng() * 7), L = l + 2 + Math.floor(rng() * 6);
                    correct = 2 * (L + l);
                    q = `Quel est le périmètre d'un rectangle de longueur ${L} cm et de largeur ${l} cm ?`;
                    wrongCandidates = [L * l, L + l, correct + 2, correct - 4];
                    exp = `Périmètre = 2 × (${L} + ${l}) = 2 × ${L + l} = ${correct} cm.`;
                    break;
                }
                case 'aire_rect': {
                    const l = 3 + Math.floor(rng() * 6), L = l + 2 + Math.floor(rng() * 5);
                    correct = L * l;
                    q = `Quelle est l'aire d'un rectangle de longueur ${L} cm et de largeur ${l} cm ?`;
                    wrongCandidates = [2 * (L + l), correct + 4, correct - 3, (L + l)];
                    exp = `Aire = Longueur × largeur = ${L} × ${l} = ${correct} cm².`;
                    break;
                }
                case 'conversion_m': {
                    const m = 2 + Math.floor(rng() * 8);
                    correct = m * 100;
                    q = `Combien de centimètres y a-t-il dans ${m} mètres ?`;
                    wrongCandidates = [m * 10, m * 1000, correct + 50, correct - 50];
                    exp = `1 mètre = 100 centimètres, donc ${m} m = ${correct} cm.`;
                    break;
                }
            }
        } else if (norm === '5eme') {
            const kinds = ['relatifs_add', 'relatifs_sub', 'priorites', 'fraction_same', 'aire_triangle', 'angle_triangle', 'symetrie'];
            const kind = kinds[(index * 3 + variant) % kinds.length];
            mathKind = kind;
            allowNegative = true;
            switch (kind) {
                case 'relatifs_add': {
                    const a = -12 + Math.floor(rng() * 10);
                    const b = 4 + Math.floor(rng() * 14);
                    correct = a + b;
                    q = `Calcule : (${a}) + (${b})`;
                    wrongCandidates = [-(a + b), a - b, correct + 1, correct - 2];
                    exp = `(${a}) + (${b}) = ${correct}.`;
                    break;
                }
                case 'relatifs_sub': {
                    const a = 2 + Math.floor(rng() * 10);
                    const b = 5 + Math.floor(rng() * 12);
                    correct = a - b;
                    q = `Calcule : ${a} - ${b}`;
                    wrongCandidates = [b - a, -(a + b), correct + 1, correct - 1];
                    exp = `${a} - ${b} = ${correct}.`;
                    break;
                }
                case 'priorites': {
                    const a = 3 + Math.floor(rng() * 6), b = 2 + Math.floor(rng() * 5), c = 3 + Math.floor(rng() * 6);
                    correct = a + b * c;
                    q = `Calcule avec les priorités : ${a} + ${b} × ${c}`;
                    wrongCandidates = [(a + b) * c, a + b + c, correct - b, correct + 2];
                    exp = `La multiplication est prioritaire : ${b} × ${c} = ${b * c}, puis ${a} + ${b * c} = ${correct}.`;
                    break;
                }
                case 'fraction_same': {
                    const denom = 7 + Math.floor(rng() * 6);
                    const a = 1 + Math.floor(rng() * 3), b = 2 + Math.floor(rng() * 3);
                    correct = a + b;
                    q = `Calcule le numérateur de : ${a}/${denom} + ${b}/${denom} = ?/${denom}`;
                    wrongCandidates = [a * b, correct + 1, correct - 1, denom];
                    exp = `Même dénominateur : on additionne les numérateurs : ${a} + ${b} = ${correct} (soit ${correct}/${denom}).`;
                    break;
                }
                case 'aire_triangle': {
                    const b = (2 + Math.floor(rng() * 5)) * 2, h = 3 + Math.floor(rng() * 6);
                    correct = (b * h) / 2;
                    q = `Quelle est l'aire d'un triangle de base ${b} cm et de hauteur ${h} cm ?`;
                    wrongCandidates = [b * h, b + h, correct + 4, correct - 2];
                    exp = `Aire du triangle = (base × hauteur) ÷ 2 = (${b} × ${h}) ÷ 2 = ${correct} cm².`;
                    break;
                }
                case 'angle_triangle': {
                    const a1 = 35 + Math.floor(rng() * 35), a2 = 40 + Math.floor(rng() * 35);
                    correct = 180 - a1 - a2;
                    q = `Dans un triangle, deux angles mesurent ${a1}° et ${a2}°. Combien mesure le troisième angle ?`;
                    wrongCandidates = [correct + 10, correct - 10, 90, 180 - a1];
                    exp = `La somme des angles d'un triangle vaut 180° : 180 - ${a1} - ${a2} = ${correct}°.`;
                    break;
                }
                case 'symetrie': {
                    const a = 2 + Math.floor(rng() * 14);
                    const mode = (index + variant) % 3;
                    if (mode === 0) {
                        correct = -a;
                        q = `Sur une droite graduée, quel est le symétrique du nombre ${a} par rapport à l'origine 0 ?`;
                        wrongCandidates = [a, a + 1, -a - 1, 0];
                        exp = `Le symétrique par rapport à 0 est l'opposé : -${a}.`;
                    } else if (mode === 1) {
                        const k = 3 + Math.floor(rng() * 8);
                        correct = k * 2;
                        q = `Si un point A est à ${k} cm du centre de symétrie O, quelle est la distance entre A et son symétrique A' ?`;
                        wrongCandidates = [k, k + 2, k * 3, Math.max(1, k - 1)];
                        exp = `O est le milieu de [AA'], donc AA' = 2 × ${k} = ${correct} cm.`;
                    } else {
                        const xO = 2 + Math.floor(rng() * 8);
                        const xA = xO + 1 + Math.floor(rng() * 6);
                        correct = 2 * xO - xA;
                        q = `Sur une droite graduée, A a pour abscisse ${xA}. Quelle est l'abscisse de son symétrique par rapport au point O(${xO}) ?`;
                        wrongCandidates = [xO + (xA - xO) * 2, -xA, correct + 1, correct - 1];
                        exp = `xA' = 2 × xO - xA = 2 × ${xO} - ${xA} = ${correct}.`;
                    }
                    break;
                }
            }
        } else if (norm === '4eme') {
            const kinds = ['puissances', 'relatifs_mul', 'pythagore', 'distributivite', 'racine_carree', 'vitesse', 'cosinus'];
            const kind = kinds[(index * 3 + variant) % kinds.length];
            mathKind = kind;
            allowNegative = true;
            switch (kind) {
                case 'puissances': {
                    const b = 2 + Math.floor(rng() * 3), expVal = 3 + Math.floor(rng() * 2);
                    correct = Math.pow(b, expVal);
                    q = `Combien font ${b}^${expVal} (${b} puissance ${expVal}) ?`;
                    wrongCandidates = [b * expVal, correct + b, correct - b, Math.pow(expVal, b)];
                    exp = `${b}^${expVal} = ${correct}.`;
                    break;
                }
                case 'relatifs_mul': {
                    const a = -(3 + Math.floor(rng() * 6)), b = -(4 + Math.floor(rng() * 6));
                    correct = a * b;
                    q = `Calcule le produit : (${a}) × (${b})`;
                    wrongCandidates = [-correct, correct + 5, -correct - 5, a + b];
                    exp = `Moins par moins donne plus : (${a}) × (${b}) = ${correct}.`;
                    break;
                }
                case 'pythagore': {
                    const triplets = [[3, 4, 5], [6, 8, 10], [5, 12, 13], [8, 15, 17]];
                    const trip = triplets[Math.floor(rng() * triplets.length)];
                    correct = trip[2];
                    q = `Dans un triangle rectangle dont les côtés de l'angle droit mesurent ${trip[0]} cm et ${trip[1]} cm, que vaut l'hypoténuse ?`;
                    wrongCandidates = [trip[0] + trip[1], correct + 1, correct - 1, correct + 3];
                    exp = `D'après Pythagore : hypoténuse² = ${trip[0]}² + ${trip[1]}² = ${trip[2] * trip[2]}, donc hypoténuse = ${correct} cm.`;
                    break;
                }
                case 'distributivite': {
                    const k = 3 + Math.floor(rng() * 6), b = 2 + Math.floor(rng() * 7);
                    correct = k * b;
                    q = `Développe : ${k}(x + ${b}). Quel est le terme constant (le nombre seul) ?`;
                    wrongCandidates = [b, k + b, correct + k, correct - 1];
                    exp = `${k}(x + ${b}) = ${k}x + ${correct}.`;
                    break;
                }
                case 'racine_carree': {
                    const n = 6 + Math.floor(rng() * 9);
                    correct = n;
                    q = `Quelle est la racine carrée de ${n * n} (√${n * n}) ?`;
                    wrongCandidates = [correct + 1, correct - 1, correct + 2, Math.floor((n * n) / 2)];
                    exp = `√${n * n} = ${correct} car ${correct}² = ${n * n}.`;
                    break;
                }
                case 'vitesse': {
                    const v = (5 + Math.floor(rng() * 6)) * 10, t = 2 + Math.floor(rng() * 3);
                    correct = v * t;
                    q = `Une voiture roule à ${v} km/h pendant ${t} heures. Quelle distance parcourt-elle en km ?`;
                    wrongCandidates = [correct + v, correct - v, v + t, Math.round(v / t)];
                    exp = `Distance = vitesse × temps = ${v} × ${t} = ${correct} km.`;
                    break;
                }
                case 'cosinus': {
                    const hyp = (3 + Math.floor(rng() * 8)) * 2;
                    const mode = (index + variant) % 3;
                    if (mode === 0) {
                        correct = hyp / 2;
                        q = `Dans un triangle rectangle, l'hypoténuse vaut ${hyp} cm et un angle aigu mesure 60° (cos 60° = 0,5). Que mesure le côté adjacent ?`;
                        wrongCandidates = [hyp, hyp / 2 + 2, Math.max(1, hyp / 2 - 2), hyp * 2];
                        exp = `Côté adjacent = hypoténuse × cos(60°) = ${hyp} × 0,5 = ${correct} cm.`;
                    } else if (mode === 1) {
                        const adj = 3 + Math.floor(rng() * 9);
                        correct = adj * 2;
                        q = `Dans un triangle rectangle, le côté adjacent à un angle de 60° mesure ${adj} cm (cos 60° = 0,5). Quelle est la longueur de l'hypoténuse ?`;
                        wrongCandidates = [adj, adj + 3, adj * 3, Math.max(1, adj - 1)];
                        exp = `Hypoténuse = adjacent ÷ cos(60°) = ${adj} ÷ 0,5 = ${correct} cm.`;
                    } else {
                        const angles = [
                            { ang: 60, val: '0,5', wrongs: [30, 45, 90] },
                            { ang: 0, val: '1', wrongs: [30, 45, 60] },
                            { ang: 90, val: '0', wrongs: [30, 45, 60] },
                        ];
                        const pick = angles[Math.floor((index + variant) / 3) % angles.length];
                        correct = pick.ang;
                        q = `Quel angle (en degrés) a pour cosinus exactement ${pick.val} ?`;
                        wrongCandidates = pick.wrongs;
                        exp = `cos(${pick.ang}°) = ${pick.val}.`;
                    }
                    break;
                }
            }
        } else if (norm === '3eme') {
            const kinds = ['equation', 'pourcentage', 'probabilites', 'developpement', 'thales', 'fonction_affine', 'arithmetique'];
            const kind = kinds[(index * 3 + variant) % kinds.length];
            mathKind = kind;
            allowNegative = true;
            switch (kind) {
                case 'equation': {
                    const a = 2 + Math.floor(rng() * 5), sol = 2 + Math.floor(rng() * 9), b = 3 + Math.floor(rng() * 15);
                    const c = a * sol + b;
                    correct = sol;
                    q = `Résous l'équation : ${a}x + ${b} = ${c}. Que vaut x ?`;
                    wrongCandidates = [sol + 1, sol - 1, sol + 2, sol * 2];
                    exp = `${a}x = ${c} - ${b} = ${a * sol}, donc x = ${sol}.`;
                    break;
                }
                case 'pourcentage': {
                    const prix = [40, 60, 80, 100, 120, 140, 160, 180, 200][Math.floor(rng() * 9)];
                    const remisePct = [10, 20, 25, 30, 50][Math.floor(rng() * 5)];
                    const remise = (prix * remisePct) / 100;
                    correct = prix - remise;
                    q = `Un article coûte ${prix} €. Avec une remise de ${remisePct} %, quel est son nouveau prix ?`;
                    wrongCandidates = [prix - remisePct, correct + 10, correct - 10, remise];
                    exp = `Remise de ${remisePct} % = ${remise} €. Prix final = ${prix} - ${remise} = ${correct} €.`;
                    break;
                }
                case 'probabilites': {
                    const cases = [
                        { label: 'obtenir un nombre pair sur un dé à 6 faces', good: 3, detail: '2, 4 et 6 (3 issues)' },
                        { label: 'obtenir un multiple de 3 sur un dé à 6 faces', good: 2, detail: '3 et 6 (2 issues)' },
                        { label: 'obtenir un nombre supérieur ou égal à 3 sur un dé à 6 faces', good: 4, detail: '3, 4, 5 et 6 (4 issues)' },
                        { label: 'obtenir un nombre strictement inférieur à 6 sur un dé à 6 faces', good: 5, detail: '1, 2, 3, 4 et 5 (5 issues)' },
                        { label: 'obtenir un diviseur de 6 sur un dé à 6 faces', good: 4, detail: '1, 2, 3 et 6 (4 issues)' },
                    ];
                    const item = cases[Math.floor(rng() * cases.length)];
                    correct = item.good;
                    q = `On lance un dé équilibré à 6 faces. Combien y a-t-il d'issues favorables pour l'événement « ${item.label} » ?`;
                    wrongCandidates = [1, 2, 3, 4, 5, 6].filter(n => n !== correct);
                    exp = `Issues favorables : ${item.detail} sur 6.`;
                    break;
                }
                case 'developpement': {
                    const a = 2 + Math.floor(rng() * 8);
                    correct = a * a;
                    q = `Dans l'identité remarquable (x + ${a})² = x² + ${2 * a}x + a², quel est le terme constant a² ?`;
                    wrongCandidates = [a * 2, correct + 2, correct - 2, a];
                    exp = `(x + ${a})² = x² + ${2 * a}x + ${correct}.`;
                    break;
                }
                case 'thales': {
                    const k = 2 + Math.floor(rng() * 4);
                    const am = 2 + Math.floor(rng() * 4);
                    const an = 2 + Math.floor(rng() * 5);
                    const ab = am * k;
                    const ac = an * k;
                    correct = an;
                    q = `Thalès : AM/AB = AN/AC. Si AM = ${am}, AB = ${ab} et AC = ${ac}, que vaut AN ?`;
                    wrongCandidates = [an + 1, an - 1, an * 2, Math.max(1, ab - am)];
                    exp = `AN = (AM × AC) ÷ AB = (${am} × ${ac}) ÷ ${ab} = ${correct}.`;
                    break;
                }
                case 'fonction_affine': {
                    const a = 2 + Math.floor(rng() * 5), b = 1 + Math.floor(rng() * 8), xVal = 2 + Math.floor(rng() * 6);
                    correct = a * xVal + b;
                    q = `Soit la fonction f(x) = ${a}x + ${b}. Calcule l'image f(${xVal}).`;
                    wrongCandidates = [correct + a, correct - a, a + b + xVal, correct + 1];
                    exp = `f(${xVal}) = ${a} × ${xVal} + ${b} = ${correct}.`;
                    break;
                }
                case 'arithmetique': {
                    const primes = [11, 13, 17, 19, 23, 29, 31, 37];
                    const composites = [9, 15, 21, 25, 27, 33, 35, 39];
                    const pIdx = Math.floor(rng() * primes.length);
                    correct = primes[pIdx];
                    q = `Parmi les nombres suivants, lequel est un nombre premier ?`;
                    wrongCandidates = [composites[pIdx % composites.length], composites[(pIdx + 2) % composites.length], composites[(pIdx + 4) % composites.length]];
                    exp = `${correct} n'a que deux diviseurs positifs : 1 et lui-même.`;
                    break;
                }
            }
        } else if (norm === '2nde') {
            const kinds = ['fonction_image', 'evolution_taux', 'equation_produit', 'milieu_coord', 'simplif_racine', 'vecteur_coord', 'inequation'];
            const kind = kinds[(index * 3 + variant) % kinds.length];
            mathKind = kind;
            allowNegative = true;
            switch (kind) {
                case 'fonction_image': {
                    const a = 1 + Math.floor(rng() * 4);
                    const xVal = 2 + Math.floor(rng() * 4);
                    const c = 1 + Math.floor(rng() * 9);
                    correct = a * xVal * xVal - c;
                    q = `Soit f(x) = ${a === 1 ? '' : a}x² - ${c}. Quelle est l'image de ${xVal} par f ?`;
                    wrongCandidates = [correct + 2, correct - 2, a * xVal - c, a * xVal * xVal + c];
                    exp = `f(${xVal}) = ${a} × (${xVal})² - ${c} = ${a * xVal * xVal} - ${c} = ${correct}.`;
                    break;
                }
                case 'evolution_taux': {
                    const pct = [10, 15, 20, 25, 30, 40][Math.floor(rng() * 6)];
                    const isDrop = (index + variant) % 2 === 1;
                    correct = isDrop ? (100 - pct) : (100 + pct);
                    q = isDrop
                        ? `Une grandeur diminue de ${pct} %. Quel pourcentage de la valeur initiale représente-t-elle désormais ?`
                        : `Une grandeur augmente de ${pct} %. Quel pourcentage de la valeur initiale représente-t-elle désormais ?`;
                    wrongCandidates = [isDrop ? 100 + pct : 100 - pct, pct, correct + 10, correct - 5];
                    exp = isDrop
                        ? `Une baisse de ${pct} % correspond à 100 % - ${pct} % = ${correct} %.`
                        : `Une hausse de ${pct} % correspond à 100 % + ${pct} % = ${correct} %.`;
                    break;
                }
                case 'equation_produit': {
                    const x1 = 2 + Math.floor(rng() * 8);
                    const k = 2 + Math.floor(rng() * 4);
                    correct = x1;
                    q = `Résous l'équation produit-nul : (x - ${x1})(${k}x + ${k * 3}) = 0. Quelle est la solution positive ?`;
                    wrongCandidates = [-x1, x1 + 1, x1 - 1, x1 * 2];
                    exp = `Un produit est nul si l'un de ses facteurs est nul : x - ${x1} = 0 donne x = ${x1} (l'autre solution est -3).`;
                    break;
                }
                case 'milieu_coord': {
                    const xA = -4 + Math.floor(rng() * 8);
                    const delta = (2 + Math.floor(rng() * 6)) * 2;
                    const xB = xA + delta;
                    correct = (xA + xB) / 2;
                    q = `Si A a pour abscisse ${xA} et B a pour abscisse ${xB}, quelle est l'abscisse du milieu de [AB] ?`;
                    wrongCandidates = [xB - xA, correct + 1, correct - 1, xA + xB];
                    exp = `Milieu = (${xA} + ${xB}) ÷ 2 = ${correct}.`;
                    break;
                }
                case 'simplif_racine': {
                    const a = 2 + Math.floor(rng() * 6);
                    const r = [2, 3, 5][Math.floor(rng() * 3)];
                    const n = a * a * r;
                    correct = a;
                    q = `Simplifie √${n} sous la forme a√${r}. Que vaut l'entier a ?`;
                    wrongCandidates = [r, a * a, a + 1, Math.max(1, a - 1)];
                    exp = `√${n} = √(${a * a} × ${r}) = ${a}√${r}, donc a = ${a}.`;
                    break;
                }
                case 'vecteur_coord': {
                    const xA = -3 + Math.floor(rng() * 8), xB = 4 + Math.floor(rng() * 9);
                    correct = xB - xA;
                    q = `Si A a pour abscisse ${xA} et B pour abscisse ${xB}, quelle est la composante x du vecteur AB (xB - xA) ?`;
                    wrongCandidates = [xA - xB, xA + xB, correct + 1, correct - 1];
                    exp = `xB - xA = ${xB} - (${xA}) = ${correct}.`;
                    break;
                }
                case 'inequation': {
                    const a = 2 + Math.floor(rng() * 4);
                    const bound = 2 + Math.floor(rng() * 6);
                    const b = 1 + Math.floor(rng() * 7);
                    const rhs = a * bound - b;
                    correct = bound + 1; // Strictement supérieur : x > bound → plus petit entier = bound + 1
                    q = `Résous l'inéquation : ${a}x - ${b} > ${rhs}. Quel est le plus petit entier x qui vérifie cette inégalité ?`;
                    wrongCandidates = [bound, bound - 1, bound + 2];
                    exp = `${a}x > ${rhs + b} donne x > ${bound}. Le plus petit entier strictement supérieur à ${bound} est ${correct}.`;
                    break;
                }
            }
        } else if (norm === '1ere') {
            const kinds = ['discriminant', 'nombre_racines', 'derivee_poly', 'suite_arith', 'suite_geom', 'produit_scalaire', 'cercle_trigo'];
            const kind = kinds[(index * 3 + variant) % kinds.length];
            mathKind = kind;
            allowNegative = true;
            switch (kind) {
                case 'discriminant': {
                    const a = 1 + Math.floor(rng() * 2);
                    const b = 4 + Math.floor(rng() * 5);
                    const c = 1 + Math.floor(rng() * 5);
                    correct = b * b - 4 * a * c;
                    q = `Pour le trinôme ${a === 1 ? '' : a}x² + ${b}x + ${c}, calcule le discriminant Δ = b² - 4ac.`;
                    wrongCandidates = [b * b + 4 * a * c, correct + 4, correct - 4, b * b - a * c];
                    exp = `Δ = ${b}² - 4 × ${a} × ${c} = ${b * b} - ${4 * a * c} = ${correct}.`;
                    break;
                }
                case 'nombre_racines': {
                    const cases = [
                        { cond: 'strictement positif (Δ > 0)', ans: 2, exp: 'Si Δ > 0, le trinôme admet 2 racines réelles distinctes.' },
                        { cond: 'nul (Δ = 0)', ans: 1, exp: 'Si Δ = 0, le trinôme admet 1 unique racine double.' },
                        { cond: 'strictement négatif (Δ < 0)', ans: 0, exp: 'Si Δ < 0, le trinôme n\'admet aucune racine réelle (0).' },
                    ];
                    const item = cases[Math.floor(rng() * cases.length)];
                    correct = item.ans;
                    q = `Si le discriminant Δ d'un trinôme du second degré est ${item.cond}, combien admet-il de racines réelles ?`;
                    wrongCandidates = [0, 1, 2, 3].filter(n => n !== correct);
                    exp = item.exp;
                    break;
                }
                case 'derivee_poly': {
                    const a = 2 + Math.floor(rng() * 7);
                    const b = 1 + Math.floor(rng() * 8);
                    correct = 2 * a;
                    q = `Soit f(x) = ${a}x² - ${b}x + 1. Quel est le coefficient de x dans la fonction dérivée f'(x) ?`;
                    wrongCandidates = [a, correct + 2, correct - 1, -b];
                    exp = `(ax²)' = 2ax, donc (${a}x²)' = ${correct}x.`;
                    break;
                }
                case 'suite_arith': {
                    const u0 = 2 + Math.floor(rng() * 8);
                    const r = 2 + Math.floor(rng() * 6);
                    const n = 4 + Math.floor(rng() * 5);
                    correct = u0 + n * r;
                    q = `Suite arithmétique : u₀ = ${u0} et raison r = ${r}. Que vaut u_${n} ?`;
                    wrongCandidates = [correct + r, correct - r, u0 + (n - 1) * r, u0 * r + n];
                    exp = `u_${n} = u₀ + ${n} × r = ${u0} + ${n} × ${r} = ${correct}.`;
                    break;
                }
                case 'suite_geom': {
                    const u0 = 2 + Math.floor(rng() * 4);
                    const qVal = 2 + Math.floor(rng() * 3);
                    const n = 2 + Math.floor(rng() * 2);
                    correct = u0 * Math.pow(qVal, n);
                    q = `Suite géométrique : u₀ = ${u0} et raison q = ${qVal}. Que vaut u_${n} ?`;
                    wrongCandidates = [u0 + n * qVal, correct * qVal, Math.round(correct / qVal), correct + u0];
                    exp = `u_${n} = ${u0} × ${qVal}^${n} = ${u0} × ${Math.pow(qVal, n)} = ${correct}.`;
                    break;
                }
                case 'produit_scalaire': {
                    const x1 = 1 + Math.floor(rng() * 5), y1 = 1 + Math.floor(rng() * 5);
                    const x2 = 1 + Math.floor(rng() * 5), y2 = 1 + Math.floor(rng() * 5);
                    correct = x1 * x2 + y1 * y2;
                    q = `Soit u(${x1}; ${y1}) et v(${x2}; ${y2}). Calcule le produit scalaire u · v = xx' + yy'.`;
                    wrongCandidates = [x1 * y2 + y1 * x2, x1 * x2 - y1 * y2, correct + 2, correct - 2];
                    exp = `u · v = ${x1}×${x2} + ${y1}×${y2} = ${x1 * x2} + ${y1 * y2} = ${correct}.`;
                    break;
                }
                case 'cercle_trigo': {
                    const items = [
                        { label: 'sin(π)', ans: 0, exp: 'sin(π) = 0 et cos(π) = -1.' },
                        { label: 'cos(π)', ans: -1, exp: 'Au point d\'angle π, l\'abscisse (cosinus) vaut -1.' },
                        { label: 'cos(0)', ans: 1, exp: 'Au point d\'angle 0, cos(0) = 1 et sin(0) = 0.' },
                        { label: 'sin(π/2)', ans: 1, exp: 'Au sommet du cercle (π/2), l\'ordonnée (sinus) vaut 1.' },
                        { label: 'cos(π/2)', ans: 0, exp: 'Au sommet du cercle (π/2), l\'abscisse (cosinus) vaut 0.' },
                    ];
                    const item = items[Math.floor(rng() * items.length)];
                    correct = item.ans;
                    q = `Sur le cercle trigonométrique, quelle est la valeur exacte de ${item.label} ?`;
                    wrongCandidates = [-1, 0, 1, 2].filter(n => n !== correct);
                    exp = item.exp;
                    break;
                }
            }
        } else if (norm === 'bts1' || norm === 'bts2') {
            // BTS (Maths appliquées : matrices, nombres complexes, modulo, probas, dérivées, intégrales, finances)
            const kinds = ['det_2x2', 'complex_mod', 'modulo_arith', 'esperance_bin', 'derivee_poly_bts', 'integrale_simple', 'taux_evol_bts'];
            const kind = kinds[(index * 3 + variant) % kinds.length];
            mathKind = kind;
            allowNegative = true;
            switch (kind) {
                case 'det_2x2': {
                    const a = 1 + Math.floor(rng() * 6), b = 1 + Math.floor(rng() * 5);
                    const c = 1 + Math.floor(rng() * 5), d = 1 + Math.floor(rng() * 6);
                    correct = a * d - b * c;
                    q = `Calcule le déterminant de la matrice 2×2 : [[${a}, ${b}], [${c}, ${d}]] (ad − bc).`;
                    wrongCandidates = [a * d + b * c, a * c - b * d, correct + 2, correct - 2];
                    exp = `det = (${a} × ${d}) − (${b} × ${c}) = ${a * d} − ${b * c} = ${correct}.`;
                    break;
                }
                case 'complex_mod': {
                    const trips = [[3, 4, 5], [6, 8, 10], [5, 12, 13], [8, 15, 17], [9, 12, 15]];
                    const t = trips[(index + variant + Math.floor(rng() * trips.length)) % trips.length];
                    correct = t[2];
                    q = `Quel est le module |z| du nombre complexe z = ${t[0]} + ${t[1]}i ?`;
                    wrongCandidates = [t[0] + t[1], correct + 1, correct - 1, t[0] * t[1]];
                    exp = `|z| = √(${t[0]}² + ${t[1]}²) = √(${t[0] * t[0] + t[1] * t[1]}) = ${correct}.`;
                    break;
                }
                case 'modulo_arith': {
                    const m = [5, 7, 8, 9, 11, 12][Math.floor(rng() * 6)];
                    const mult = 3 + Math.floor(rng() * 8);
                    const rem = 1 + Math.floor(rng() * (m - 1));
                    const n = mult * m + rem;
                    correct = rem;
                    q = `En arithmétique modulaire (utile en cryptographie), quel est le reste de ${n} mod ${m} ?`;
                    wrongCandidates = [(rem + 1) % m, (rem + 2) % m, Math.max(0, rem - 1), mult];
                    exp = `${n} = ${mult} × ${m} + ${rem}, donc ${n} ≡ ${rem} [mod ${m}].`;
                    break;
                }
                case 'esperance_bin': {
                    const n = [20, 40, 60, 80, 100][Math.floor(rng() * 5)];
                    const pPct = [10, 20, 25, 40, 50][Math.floor(rng() * 5)];
                    correct = (n * pPct) / 100;
                    const pFr = (pPct / 100).toFixed(2).replace('.', ',');
                    q = `Une variable X suit une loi binomiale B(n = ${n} ; p = ${pFr}). Quelle est son espérance E(X) = n × p ?`;
                    wrongCandidates = [correct + 5, Math.max(1, correct - 5), n - correct, pPct];
                    exp = `E(X) = n × p = ${n} × ${pFr} = ${correct}.`;
                    break;
                }
                case 'derivee_poly_bts': {
                    const a = 2 + Math.floor(rng() * 5), x0 = 1 + Math.floor(rng() * 4);
                    correct = 3 * a * x0 * x0;
                    q = `Soit f(x) = ${a}x³. Calcule le nombre dérivé f'(${x0}).`;
                    wrongCandidates = [a * x0 * x0, 2 * a * x0, correct + a, Math.max(1, correct - a)];
                    exp = `f'(x) = ${3 * a}x², donc f'(${x0}) = ${3 * a} × ${x0}² = ${correct}.`;
                    break;
                }
                case 'integrale_simple': {
                    const b = 2 + Math.floor(rng() * 6);
                    correct = b * b;
                    q = `Calcule l'intégrale définie ∫₀^${b} (2x) dx.`;
                    wrongCandidates = [2 * b, b * b + b, Math.max(1, b * b - b), b];
                    exp = `Une primitive de 2x est x². [x²]₀^${b} = ${b}² − 0 = ${correct}.`;
                    break;
                }
                case 'taux_evol_bts': {
                    const c0 = [1000, 2000, 4000, 5000][Math.floor(rng() * 4)];
                    const t = [5, 10, 20][Math.floor(rng() * 3)];
                    correct = Math.round(c0 * (1 + t / 100));
                    q = `Un capital de ${c0} € est placé à un taux annuel simple de ${t} %. Quelle valeur atteint-il au bout d'un an ?`;
                    wrongCandidates = [c0 + t, correct + 100, c0 - Math.round(c0 * t / 100), Math.round(c0 * t / 100)];
                    exp = `Capital final = ${c0} × (1 + ${t}/100) = ${correct} €.`;
                    break;
                }
            }
        } else {
            // Terminale
            const kinds = ['exponentielle', 'logarithme', 'derivee_exp_ln', 'primitive', 'limite_ref', 'proba_cond', 'loi_binomiale'];
            const kind = kinds[(index * 3 + variant) % kinds.length];
            mathKind = kind;
            allowNegative = true;
            switch (kind) {
                case 'exponentielle': {
                    const k = 2 + Math.floor(rng() * 6);
                    const mode = (index + variant) % 2;
                    if (mode === 0) {
                        correct = k;
                        q = `Quelle est la valeur exacte de ${k} × exp(0) (${k}e⁰) ?`;
                        wrongCandidates = [0, 1, k + 1, -k];
                        exp = `Comme e⁰ = 1, ${k} × e⁰ = ${k}.`;
                    } else {
                        correct = k;
                        q = `Résous dans ℝ : e^(x) = e^(${k}). Que vaut x ?`;
                        wrongCandidates = [0, 1, k + 1, -k];
                        exp = `La fonction exponentielle est strictement croissante : e^x = e^${k} ⇔ x = ${k}.`;
                    }
                    break;
                }
                case 'logarithme': {
                    const k = 1 + Math.floor(rng() * 6);
                    correct = k;
                    q = `Simplifie l'expression : ln(e^${k}). Quelle est sa valeur exacte ?`;
                    wrongCandidates = [0, k + 1, k * 2, -k];
                    exp = `Pour tout réel k, ln(e^k) = k, donc ln(e^${k}) = ${k}.`;
                    break;
                }
                case 'derivee_exp_ln': {
                    const k = 2 + Math.floor(rng() * 7);
                    correct = k;
                    q = `Soit f(x) = e^(${k}x). Dans sa dérivée f'(x) = a·e^(${k}x), que vaut le coefficient a ?`;
                    wrongCandidates = [1, k * 2, k - 1, -k];
                    exp = `(e^(kx))' = k·e^(kx), donc le facteur multiplicatif est ${correct}.`;
                    break;
                }
                case 'primitive': {
                    const n = 2 + Math.floor(rng() * 5);
                    correct = n + 1;
                    q = `Soit f(x) = ${n + 1}x^${n}. Quel est l'exposant de x dans sa primitive F(x) = x^p + C ?`;
                    wrongCandidates = [n, n - 1, n + 2, n * 2];
                    exp = `Une primitive de (n+1)x^n est x^(n+1), donc l'exposant est ${correct}.`;
                    break;
                }
                case 'limite_ref': {
                    const c = 1 + Math.floor(rng() * 8);
                    correct = c;
                    q = `Quelle est la limite de f(x) = ${c} + 1/x lorsque x tend vers +∞ ?`;
                    wrongCandidates = [0, c + 1, c - 1, -c];
                    exp = `Quand x → +∞, 1/x tend vers 0, donc f(x) tend vers ${c}.`;
                    break;
                }
                case 'proba_cond': {
                    const pA = [20, 40, 60, 80][Math.floor(rng() * 4)];
                    const ratioPct = [25, 50, 75][Math.floor(rng() * 3)];
                    const pInter = (pA * ratioPct) / 10000;
                    const pAFr = (pA / 100).toFixed(2).replace('.', ',');
                    const pInterFr = pInter.toFixed(2).replace('.', ',');
                    correct = ratioPct;
                    q = `Si P(A) = ${pAFr} et P(A ∩ B) = ${pInterFr}, que vaut P_A(B) en pourcentage ?`;
                    wrongCandidates = [100 - ratioPct, pA, Math.round(pInter * 100), 10];
                    exp = `P_A(B) = P(A ∩ B) / P(A) = ${pInterFr} / ${pAFr} = ${ratioPct} %.`;
                    break;
                }
                case 'loi_binomiale': {
                    const combos = [
                        { n: 4, k: 2, ans: 6, exp: '4! / (2! × 2!) = 24 / 4 = 6.' },
                        { n: 5, k: 2, ans: 10, exp: '5! / (2! × 3!) = 120 / 12 = 10.' },
                        { n: 5, k: 1, ans: 5, exp: '(1 parmi 5) = 5.' },
                        { n: 6, k: 2, ans: 15, exp: '6! / (2! × 4!) = 30 / 2 = 15.' },
                        { n: 4, k: 3, ans: 4, exp: '(3 parmi 4) = (1 parmi 4) = 4.' },
                    ];
                    const item = combos[Math.floor(rng() * combos.length)];
                    correct = item.ans;
                    q = `Que vaut le coefficient binomial (${item.k} parmi ${item.n}) ?`;
                    wrongCandidates = [item.ans + 2, Math.max(1, item.ans - 2), item.n * item.k, item.n + item.k];
                    exp = item.exp;
                    break;
                }
            }
        }

        const wrongs = uniqueWrongs(correct, wrongCandidates, allowNegative);
        const opts0 = [String(correct), ...wrongs.map(String)];
        const { opts, correct: correctIndex } = shuffleOptions(opts0, 0, rng);

        return {
            type: 'qcm',
            title: 'Niveau ' + (index + 1),
            q,
            opts,
            correct: correctIndex,
            exp: exp || `La bonne réponse est ${correct}.`,
            // Chapitre explicite porté par le générateur (plus d'attribution tournante)
            kind: mathKind,
            sequenceId: mathChapterIdForKind(norm, mathKind),
        };
    }

    /**
     * Générateur procédural de conjugaison pour le Français (présent, imparfait, futur).
     * Utilise `uniqueStringWrongs` pour garantir 4 formes distinctes malgré les formes homophones.
     *
     * @param {number} index - Indice du niveau (0-based).
     * @param {string} norm - Niveau scolaire normalisé.
     * @param {number} variant - Numéro de variante.
     * @param {function(): number} rng - PRNG déterministe.
     * @returns {Object} Leçon QCM de conjugaison française.
     */
    function generateFrenchLesson(index, norm, variant, rng) {
        const verbs = [
            { inf: "chanter", pres: ["chante", "chantes", "chante", "chantons", "chantez", "chantent"], imp: ["chantais", "chantais", "chantait", "chantions", "chantiez", "chantaient"], fut: ["chanterai", "chanteras", "chantera", "chanterons", "chanterez", "chanteront"], ps: ["chantai", "chantas", "chanta", "chantâmes", "chantâtes", "chantèrent"], cond: ["chanterais", "chanterais", "chanterait", "chanterions", "chanteriez", "chanteraient"], subj: ["chante", "chantes", "chante", "chantions", "chantiez", "chantent"] },
            { inf: "finir", pres: ["finis", "finis", "finit", "finissons", "finissez", "finissent"], imp: ["finissais", "finissais", "finissait", "finissions", "finissiez", "finissaient"], fut: ["finirai", "finiras", "finira", "finirons", "finirez", "finiront"], ps: ["finis", "finis", "finit", "finîmes", "finîtes", "finirent"], cond: ["finirais", "finirais", "finirait", "finirions", "finiriez", "finiraient"], subj: ["finisse", "finisses", "finisse", "finissions", "finissiez", "finissent"] },
            { inf: "aller", pres: ["vais", "vas", "va", "allons", "allez", "vont"], imp: ["allais", "allais", "allait", "allions", "alliez", "allaient"], fut: ["irai", "iras", "ira", "irons", "irez", "iront"], ps: ["allai", "allas", "alla", "allâmes", "allâtes", "allèrent"], cond: ["irais", "irais", "irait", "irions", "iriez", "iraient"], subj: ["aille", "ailles", "aille", "allions", "alliez", "aillent"] },
            { inf: "faire", pres: ["fais", "fais", "fait", "faisons", "faites", "font"], imp: ["faisais", "faisais", "faisait", "faisions", "faisiez", "faisaient"], fut: ["ferai", "feras", "fera", "ferons", "ferez", "feront"], ps: ["fis", "fis", "fit", "fîmes", "fîtes", "firent"], cond: ["ferais", "ferais", "ferait", "ferions", "feriez", "feraient"], subj: ["fasse", "fasses", "fasse", "fassions", "fassiez", "fassent"] },
            { inf: "prendre", pres: ["prends", "prends", "prend", "prenons", "prenez", "prennent"], imp: ["prenais", "prenais", "prenait", "prenions", "preniez", "prenaient"], fut: ["prendrai", "prendras", "prendra", "prendrons", "prendrez", "prendront"], ps: ["pris", "pris", "prit", "prîmes", "prîtes", "prirent"], cond: ["prendrais", "prendrais", "prendrait", "prendrions", "prendriez", "prendraient"], subj: ["prenne", "prennes", "prenne", "prenions", "preniez", "prennent"] },
            { inf: "venir", pres: ["viens", "viens", "vient", "venons", "venez", "viennent"], imp: ["venais", "venais", "venait", "venions", "veniez", "venaient"], fut: ["viendrai", "viendras", "viendra", "viendrons", "viendrez", "viendront"], ps: ["vins", "vins", "vint", "vînmes", "vîntes", "vinrent"], cond: ["viendrais", "viendrais", "viendrait", "viendrions", "viendriez", "viendraient"], subj: ["vienne", "viennes", "vienne", "venions", "veniez", "viennent"] },
            { inf: "pouvoir", pres: ["peux", "peux", "peut", "pouvons", "pouvez", "peuvent"], imp: ["pouvais", "pouvais", "pouvait", "pouvions", "pouviez", "pouvaient"], fut: ["pourrai", "pourras", "pourra", "pourrons", "pourrez", "pourront"], ps: ["pus", "pus", "put", "pûmes", "pûtes", "purent"], cond: ["pourrais", "pourrais", "pourrait", "pourrions", "pourriez", "pourraient"], subj: ["puisse", "puisses", "puisse", "puissions", "puissiez", "puissent"] },
            { inf: "être", pres: ["suis", "es", "est", "sommes", "êtes", "sont"], imp: ["étais", "étais", "était", "étions", "étiez", "étaient"], fut: ["serai", "seras", "sera", "serons", "serez", "seront"], ps: ["fus", "fus", "fut", "fûmes", "fûtes", "furent"], cond: ["serais", "serais", "serait", "serions", "seriez", "seraient"], subj: ["sois", "sois", "soit", "soyons", "soyez", "soient"] },
            { inf: "avoir", pres: ["ai", "as", "a", "avons", "avez", "ont"], imp: ["avais", "avais", "avait", "avions", "aviez", "avaient"], fut: ["aurai", "auras", "aura", "aurons", "aurez", "auront"], ps: ["eus", "eus", "eut", "eûmes", "eûtes", "eurent"], cond: ["aurais", "aurais", "aurait", "aurions", "auriez", "auraient"], subj: ["aie", "aies", "ait", "ayons", "ayez", "aient"] },
            { inf: "voir", pres: ["vois", "vois", "voit", "voyons", "voyez", "voient"], imp: ["voyais", "voyais", "voyait", "voyions", "voyiez", "voyaient"], fut: ["verrai", "verras", "verra", "verrons", "verrez", "verront"], ps: ["vis", "vis", "vit", "vîmes", "vîtes", "virent"], cond: ["verrais", "verrais", "verrait", "verrions", "verriez", "verraient"], subj: ["voie", "voies", "voie", "voyions", "voyiez", "voient"] },
            { inf: "savoir", pres: ["sais", "sais", "sait", "savons", "savez", "savent"], imp: ["savais", "savais", "savait", "savions", "saviez", "savaient"], fut: ["saurai", "sauras", "saura", "saurons", "saurez", "sauront"], ps: ["sus", "sus", "sut", "sûmes", "sûtes", "surent"], cond: ["saurais", "saurais", "saurait", "saurions", "sauriez", "sauraient"], subj: ["sache", "saches", "sache", "sachions", "sachiez", "sachent"] },
            { inf: "dire", pres: ["dis", "dis", "dit", "disons", "dites", "disent"], imp: ["disais", "disais", "disait", "disions", "disiez", "disaient"], fut: ["dirai", "diras", "dira", "dirons", "direz", "diront"], ps: ["dis", "dis", "dit", "dîmes", "dîtes", "dirent"], cond: ["dirais", "dirais", "dirait", "dirions", "diriez", "diraient"], subj: ["dise", "dises", "dise", "disions", "disiez", "disent"] },
            { inf: "vouloir", pres: ["veux", "veux", "veut", "voulons", "voulez", "veulent"], imp: ["voulais", "voulais", "voulait", "voulions", "vouliez", "voulaient"], fut: ["voudrai", "voudras", "voudra", "voudrons", "voudrez", "voudront"], ps: ["voulus", "voulus", "voulut", "voulûmes", "voulûtes", "voulurent"], cond: ["voudrais", "voudrais", "voudrait", "voudrions", "voudriez", "voudraient"], subj: ["veuille", "veuilles", "veuille", "voulions", "vouliez", "veuillent"] },
        ];
        const persons = ["je", "tu", "il/elle", "nous", "vous", "ils/elles"];
        const pIndex = Math.floor(rng() * persons.length);
        const vObj = verbs[Math.floor(rng() * verbs.length)];
        let tenses;
        if (norm === '6eme') {
            tenses = ['présent', 'imparfait', 'futur'];
        } else if (norm === '5eme') {
            tenses = ['présent', 'imparfait', 'futur', 'passé simple'];
        } else if (norm === '4eme' || norm === '3eme') {
            tenses = ['imparfait', 'passé simple', 'conditionnel présent', 'subjonctif présent'];
        } else {
            tenses = ['passé simple', 'conditionnel présent', 'subjonctif présent'];
        }
        const tense = tenses[Math.floor(rng() * tenses.length)];

        const tenseMap = {
            'présent': vObj.pres,
            'imparfait': vObj.imp,
            'futur': vObj.fut,
            'passé simple': vObj.ps,
            'conditionnel présent': vObj.cond,
            'subjonctif présent': vObj.subj,
        };
        const forms = tenseMap[tense] || vObj.pres;
        const correct = forms[pIndex];
        const allVerbForms = [...forms, ...vObj.pres, ...vObj.imp, ...vObj.fut, ...vObj.ps, ...vObj.cond, ...vObj.subj];
        const wrongs = uniqueStringWrongs(correct, forms.filter((_, i) => i !== pIndex), allVerbForms);
        const { opts, correct: correctIdx } = shuffleOptions([correct, ...wrongs], 0, rng);
        const promptSubj = tense === 'subjonctif présent'
            ? `« que ${persons[pIndex] === 'il/elle' ? "qu'il/qu'elle" : (persons[pIndex] === 'ils/elles' ? "qu'ils/qu'elles" : persons[pIndex])} »`.replace('« que qu\'', '« qu\'')
            : `avec le pronom « ${persons[pIndex]} »`;

        return {
            type: 'qcm',
            title: 'Niveau ' + (index + 1),
            q: tense === 'subjonctif présent'
                ? `Conjugue le verbe « ${vObj.inf} » au subjonctif présent (ex : il faut que...) avec « ${persons[pIndex]} » :`
                : `Conjugue le verbe « ${vObj.inf} » ${auTemps(tense)} ${promptSubj} :`,
            opts,
            correct: correctIdx,
            exp: `${auTempsCap(tense)}, le verbe « ${vObj.inf} » s'écrit : ${tense === 'subjonctif présent' ? 'que ' : ''}${jeForm(persons[pIndex], correct)}.`
        };
    }

    /* --- 1.2 Langues vivantes (Anglais, Espagnol, Allemand) & Sciences Humaines / Sciences --- */

    /**
     * Générateur procédural pour l'Anglais calibré strictement par classe (programme officiel) :
     * - 6ème : présent simple (`be`, `have`, 3e personne `-s`) et vocabulaire quotidien (sans participe passé)
     * - 5ème : prétérit des verbes irréguliers fondamentaux et présent continu (sans participe passé)
     * - 4ème → BTS : prétérit et participe passé (Present Perfect / voix passive)
     *
     * @param {number} index - Indice du niveau (0-based).
     * @param {string} norm - Niveau scolaire normalisé.
     * @param {number} variant - Numéro de variante.
     * @param {function(): number} rng - PRNG déterministe.
     * @returns {Object} Leçon QCM d'anglais.
     */
    function generateEnglishLesson(index, norm, variant, rng) {
        if (norm === '6eme') {
            if (procIdx(index, variant) % 2 === 0) {
                const presentItems = [
                    { q: "Complete with 'be' in the present simple: 'She ___ ten years old.'", ans: "is", wrongs: ["am", "are", "be"], exp: "With 'she / he / it', the verb 'to be' is conjugated 'is'." },
                    { q: "Complete with 'be' in the present simple: 'We ___ in the classroom.'", ans: "are", wrongs: ["is", "am", "be"], exp: "With 'we / you / they', the verb 'to be' takes the form 'are'." },
                    { q: "Complete in the present simple: 'Tom ___ football every Wednesday.'", ans: "plays", wrongs: ["play", "playing", "is play"], exp: "At the 3rd person singular (he/she/it), present simple verbs take '-s': Tom plays." },
                    { q: "Complete the negative sentence: 'I ___ like spinach.'", ans: "don't", wrongs: ["doesn't", "am not", "no"], exp: "With 'I / you / we / they', we use the auxiliary 'don't' + base verb." },
                    { q: "Complete the negative sentence: 'She ___ have a cat.'", ans: "doesn't", wrongs: ["don't", "isn't", "haven't"], exp: "With 'he / she / it', we use 'doesn't' + base verb (without -s)." },
                    { q: "Complete with 'have got': 'My brother ___ a blue bike.'", ans: "has got", wrongs: ["have got", "is got", "are got"], exp: "At the 3rd person singular (my brother = he), we use 'has got'." },
                    { q: "Complete the question: '___ you speak English?'", ans: "Do", wrongs: ["Does", "Are", "Is"], exp: "In the present simple with 'you', questions start with the auxiliary 'Do'." },
                    { q: "Complete the question: '___ your sister live in Paris?'", ans: "Does", wrongs: ["Do", "Is", "Has"], exp: "At the 3rd person singular ('your sister' = she), present simple questions start with 'Does'." },
                    { q: "Complete in the present simple: 'My mother ___ to work by bus.'", ans: "goes", wrongs: ["go", "going", "gos"], exp: "Verbs ending in '-o' (like 'go') take '-es' at the 3rd person singular: she goes." },
                    { q: "Complete with the possessive adjective: 'This is Paul. ___ dog is very friendly.'", ans: "His", wrongs: ["Her", "Its", "Their"], exp: "For a boy/man (Paul), the possessive adjective is 'his'." },
                ];
                const deck = seededShuffle(presentItems, 'en6-gram:' + variant);
                const item = deck[(Math.floor(index / 2) + variant * 3) % deck.length];
                const wrongs = uniqueStringWrongs(item.ans, item.wrongs);
                const { opts, correct } = shuffleOptions([item.ans, ...wrongs], 0, rng);
                return { type: 'qcm', title: 'Niveau ' + (index + 1), q: item.q, opts, correct, exp: item.exp };
            }
            const vocab6 = [
                { en: "bedroom", fr: "la chambre", wrongs: ["la cuisine", "le jardin", "la salle de bain"] },
                { en: "kitchen", fr: "la cuisine", wrongs: ["le salon", "la chambre", "le grenier"] },
                { en: "Thursday", fr: "jeudi", wrongs: ["mardi", "mercredi", "vendredi"] },
                { en: "Wednesday", fr: "mercredi", wrongs: ["lundi", "jeudi", "samedi"] },
                { en: "breakfast", fr: "le petit-déjeuner", wrongs: ["le dîner", "le déjeuner", "le goûter"] },
                { en: "library", fr: "la bibliothèque", wrongs: ["la librairie", "la cantine", "le gymnase"] },
                { en: "autumn (fall)", fr: "l'automne", wrongs: ["le printemps", "l'hiver", "l'été"] },
                { en: "spring", fr: "le printemps", wrongs: ["l'automne", "l'été", "l'hiver"] },
                { en: "schoolbag", fr: "le cartable", wrongs: ["la trousse", "le cahier", "la règle"] },
                { en: "pencil case", fr: "la trousse", wrongs: ["le crayon", "le classeur", "le tableau"] },
                { en: "cousin", fr: "le cousin / la cousine", wrongs: ["l'oncle", "le neveu", "le voisin"] },
                { en: "weather", fr: "la météo / le temps qu'il fait", wrongs: ["l'heure", "la saison", "la plume"] },
            ];
            const deck = seededShuffle(vocab6, 'en6-vocab:' + variant);
            const item = deck[(Math.floor(index / 2) + variant * 5) % deck.length];
            const wrongs = uniqueStringWrongs(item.fr, item.wrongs);
            const { opts, correct } = shuffleOptions([item.fr, ...wrongs], 0, rng);
            return {
                type: 'qcm',
                title: 'Niveau ' + (index + 1),
                q: `En anglais (6ème), comment traduit-on le mot « ${item.en} » ?`,
                opts,
                correct,
                exp: `En anglais, le mot « ${item.en} » signifie « ${item.fr} ».`
            };
        }

        const irregularsBasic = [
            { inf: "to go", pret: "went", pp: "gone", fr: "aller" },
            { inf: "to see", pret: "saw", pp: "seen", fr: "voir" },
            { inf: "to eat", pret: "ate", pp: "eaten", fr: "manger" },
            { inf: "to drink", pret: "drank", pp: "drunk", fr: "boire" },
            { inf: "to make", pret: "made", pp: "made", fr: "fabriquer / faire" },
            { inf: "to come", pret: "came", pp: "come", fr: "venir" },
            { inf: "to take", pret: "took", pp: "taken", fr: "prendre" },
            { inf: "to give", pret: "gave", pp: "given", fr: "donner" },
            { inf: "to buy", pret: "bought", pp: "bought", fr: "acheter" },
            { inf: "to write", pret: "wrote", pp: "written", fr: "écrire" },
            { inf: "to speak", pret: "spoke", pp: "spoken", fr: "parler" },
            { inf: "to read", pret: "read", pp: "read", fr: "lire" },
        ];
        const irregularsFull = [
            ...irregularsBasic.filter(v => v.inf !== 'to read'),
            { inf: "to know", pret: "knew", pp: "known", fr: "savoir" },
            { inf: "to think", pret: "thought", pp: "thought", fr: "penser" },
            { inf: "to break", pret: "broke", pp: "broken", fr: "casser" },
            { inf: "to choose", pret: "chose", pp: "chosen", fr: "choisir" },
            { inf: "to drive", pret: "drove", pp: "driven", fr: "conduire" },
            { inf: "to fall", pret: "fell", pp: "fallen", fr: "tomber" },
            { inf: "to fly", pret: "flew", pp: "flown", fr: "voler (dans les airs)" },
            { inf: "to forget", pret: "forgot", pp: "forgotten", fr: "oublier" },
            { inf: "to teach", pret: "taught", pp: "taught", fr: "enseigner" }
        ];
        const list = norm === '5eme' ? irregularsBasic.filter(v => v.inf !== 'to read') : irregularsFull;
        const deck = seededShuffle(list, 'en-deck:' + norm + ':v' + variant);
        const slot = Math.floor(index / 2) + variant * 3;
        const item = deck[slot % deck.length];
        // En 5ème, on n'interroge que le prétérit (le Present Perfect / participe passé commence en 4ème)
        const askPastParticiple = norm !== '5eme' && ((Math.floor(slot / deck.length) + procIdx(index, variant)) % 2 === 1);
        const baseVerb = item.inf.replace('to ', '');
        const otherForms = list.filter(x => x.inf !== item.inf);
        const randomOther1 = otherForms[Math.floor(rng() * otherForms.length)];
        const randomOther2 = otherForms[(Math.floor(rng() * otherForms.length) + 1) % otherForms.length];

        if (askPastParticiple) {
            const correct = item.pp;
            const wrongs = uniqueStringWrongs(correct, [
                item.pret !== correct ? item.pret : baseVerb + 'ed',
                baseVerb + 'ed',
                item.pret + 'en',
                randomOther1.pp,
                randomOther2.pret
            ]);
            const { opts, correct: cIdx } = shuffleOptions([correct, ...wrongs], 0, rng);
            return {
                type: 'qcm',
                title: 'Niveau ' + (index + 1),
                q: `What is the past participle of '${item.inf}' (${item.fr})?`,
                opts,
                correct: cIdx,
                exp: `The three forms of this irregular verb are: ${item.inf} – ${item.pret} – ${item.pp}.`
            };
        } else {
            const correct = item.pret;
            const wrongs = uniqueStringWrongs(correct, [
                item.pp !== correct ? item.pp : baseVerb + 'ed',
                baseVerb + 'ed',
                baseVerb + 't',
                randomOther1.pret,
                randomOther2.pp
            ]);
            const { opts, correct: cIdx } = shuffleOptions([correct, ...wrongs], 0, rng);
            return {
                type: 'qcm',
                title: 'Niveau ' + (index + 1),
                q: `What is the simple past (preterite) of '${item.inf}' (${item.fr})?`,
                opts,
                correct: cIdx,
                exp: `The simple past (preterite) of the irregular verb '${item.inf}' is '${item.pret}'.`
            };
        }
    }

    /**
     * Générateur procédural pour la Géographie : grands repères mondiaux (6ème) et
     * capitales mondiales tirées d'un deck déterministe avec distracteurs plausibles.
     *
     * @param {number} index - Indice du niveau (0-based).
     * @param {string} norm - Niveau scolaire normalisé.
     * @param {number} variant - Numéro de variante.
     * @param {function(): number} rng - PRNG déterministe.
     * @returns {Object} Leçon QCM de géographie.
     */
    function generateGeoLesson(index, norm, variant, rng) {
        if (norm === '6eme' && procIdx(index, variant) % 2 === 0) {
            const rep6 = [
                { q: "Quel est le plus vaste océan de la planète Terre ?", ans: "l'océan Pacifique", wrongs: ["l'océan Atlantique", "l'océan Indien", "l'océan Arctique"], exp: "L'océan Pacifique couvre près d'un tiers de la surface de la Terre, entre l'Asie et les Amériques." },
                { q: "Quel océan sépare l'Europe et l'Afrique du continent américain ?", ans: "l'océan Atlantique", wrongs: ["l'océan Pacifique", "l'océan Indien", "l'océan Austral"], exp: "L'océan Atlantique relie les façades européennes/africaines aux côtes américaines." },
                { q: "Sur quel continent se situe le désert du Sahara ?", ans: "l'Afrique", wrongs: ["l'Asie", "l'Amérique du Sud", "l'Océanie"], exp: "Le Sahara est le plus grand désert chaud du monde et s'étend au nord du continent africain." },
                { q: "Quelle grande chaîne de montagnes abrite l'Everest, plus haut sommet du monde ?", ans: "l'Himalaya", wrongs: ["les Alpes", "les Andes", "les Rocheuses"], exp: "L'Himalaya, en Asie, culmine au mont Everest à environ 8 849 mètres d'altitude." },
                { q: "Comment appelle-t-on la ligne imaginaire qui sépare l'hémisphère Nord et l'hémisphère Sud ?", ans: "l'équateur", wrongs: ["le méridien de Greenwich", "le tropique du Cancer", "le cercle polaire"], exp: "L'équateur correspond à la latitude 0° et partage le globe en deux hémisphères." },
                { q: "Quel grand fleuve traverse la forêt tropicale d'Amérique du Sud ?", ans: "l'Amazone", wrongs: ["le Nil", "le Danube", "le Mississippi"], exp: "L'Amazone traverse le Brésil et possède le plus grand débit d'eau douce au monde." },
                { q: "Quel continent glacé entoure le pôle Sud ?", ans: "l'Antarctique", wrongs: ["l'Arctique", "l'Océanie", "l'Asie"], exp: "L'Antarctique est un continent recouvert d'une calotte glaciaire au pôle Sud (alors que l'Arctique est un océan gelé)." },
                { q: "Comment appelle-t-on une grande ville qui concentre population, emplois, services et transports ?", ans: "une métropole", wrongs: ["un hameau", "une oasis", "un désert humain"], exp: "En géographie de 6ème, une métropole est une grande ville qui attire et commande un vaste territoire." },
            ];
            const deck6 = seededShuffle(rep6, 'geo6-rep:' + variant);
            const item = deck6[(Math.floor(index / 2) + variant * 3) % deck6.length];
            const wrongs = uniqueStringWrongs(item.ans, item.wrongs);
            const { opts, correct } = shuffleOptions([item.ans, ...wrongs], 0, rng);
            return { type: 'qcm', title: 'Niveau ' + (index + 1), q: item.q, opts, correct, exp: item.exp };
        }
        const capitals = [
            { country: "l'Italie", cap: "Rome", wrongs: ["Milan", "Venise", "Naples"] },
            { country: "l'Allemagne", cap: "Berlin", wrongs: ["Munich", "Francfort", "Hambourg"] },
            { country: "le Portugal", cap: "Lisbonne", wrongs: ["Porto", "Faro", "Coimbra"] },
            { country: "le Royaume-Uni", cap: "Londres", wrongs: ["Manchester", "Édimbourg", "Liverpool"] },
            { country: "les Pays-Bas", cap: "Amsterdam", wrongs: ["Rotterdam", "La Haye", "Utrecht"] },
            { country: "la Belgique", cap: "Bruxelles", wrongs: ["Anvers", "Gand", "Liège"] },
            { country: "la Grèce", cap: "Athènes", wrongs: ["Thessalonique", "Sparte", "Patras"] },
            { country: "le Canada", cap: "Ottawa", wrongs: ["Montréal", "Toronto", "Vancouver"] },
            { country: "le Japon", cap: "Tokyo", wrongs: ["Kyoto", "Osaka", "Hiroshima"] },
            { country: "l'Australie", cap: "Canberra", wrongs: ["Sydney", "Melbourne", "Brisbane"] },
            { country: "le Brésil", cap: "Brasília", wrongs: ["Rio de Janeiro", "São Paulo", "Salvador"] },
            { country: "l'Égypte", cap: "Le Caire", wrongs: ["Alexandrie", "Louxor", "Gizeh"] },
            { country: "la Suisse", cap: "Berne", wrongs: ["Zurich", "Genève", "Bâle"] },
            { country: "la Turquie", cap: "Ankara", wrongs: ["Istanbul", "Izmir", "Antalya"] },
            { country: "le Maroc", cap: "Rabat", wrongs: ["Casablanca", "Marrakech", "Fès"] },
            { country: "l'Inde", cap: "New Delhi", wrongs: ["Mumbai", "Bangalore", "Calcutta"] },
            { country: "la Pologne", cap: "Varsovie", wrongs: ["Cracovie", "Gdansk", "Wroclaw"] },
            { country: "la Suède", cap: "Stockholm", wrongs: ["Göteborg", "Malmö", "Oslo"] }
        ];
        const deck = seededShuffle(capitals, 'geo-deck:' + norm + ':v' + variant);
        const item = deck[(Math.floor(index / 2) + variant * 5) % deck.length];
        const wrongs = uniqueStringWrongs(item.cap, item.wrongs);
        const { opts, correct } = shuffleOptions([item.cap, ...wrongs], 0, rng);
        return {
            type: 'qcm',
            title: 'Niveau ' + (index + 1),
            q: `Quelle est la capitale ${deNom(item.country)} ?`,
            opts,
            correct,
            exp: `La capitale ${deNom(item.country)} est bien ${item.cap}.`
        };
    }

    /**
     * Générateur procédural pour la Physique strictement calibré par classe (BOEN) :
     * - 6ème : conversions masse/volume/longueur, changements d'état de l'eau, conducteurs/isolants, sources d'énergie
     * - 5ème : vitesse simple, masse volumique, circuits série/dérivation, lumière/ombres
     * - 4ème : loi d'Ohm (U = R·I), cinématique (d = v·t), loi des tensions/nœuds, vitesse du son
     * - 3ème : poids (P = m·g), puissance électrique (P = U·I), énergie (E = P·t), énergie cinétique (Ec = ½mv²)
     * - 2nde / 1ère / Terminale / BTS : fréquence/période (f = 1/T), vergence, travail, ondes, constante RC (τ = RC), rendement.
     *
     * @param {number} index - Indice du niveau (0-based).
     * @param {string} norm - Niveau scolaire normalisé.
     * @param {number} variant - Numéro de variante.
     * @param {function(): number} rng - PRNG déterministe.
     * @returns {Object} Leçon QCM de physique appliquée.
     */
    function generatePhysicsLesson(index, norm, variant, rng) {
        const pIdx = procIdx(index, variant);

        if (norm === '6eme') {
            const kinds6 = ['conv_masse', 'conv_vol', 'conducteur', 'etat_eau'];
            const kind = kinds6[pIdx % kinds6.length];
            if (kind === 'conv_masse') {
                const kg = 1 + Math.floor(rng() * 9);
                const g = kg * 1000;
                const wrongs = uniqueWrongs(g, [kg * 100, kg * 10, g + 500, g + 1000], false).map(n => `${n} g`);
                const { opts, correct } = shuffleOptions([`${g} g`, ...wrongs], 0, rng);
                return {
                    type: 'qcm', title: 'Niveau ' + (index + 1),
                    q: `En physique (6ème), combien de grammes représente une masse de ${kg} kg ?`,
                    opts, correct,
                    exp: `1 kilogramme vaut 1 000 grammes, donc ${kg} kg = ${kg} × 1 000 = ${g} g.`
                };
            }
            if (kind === 'conv_vol') {
                const l = 2 + Math.floor(rng() * 8);
                const ml = l * 1000;
                const wrongs = uniqueWrongs(ml, [l * 100, l * 10, ml + 500, Math.max(100, ml - 500)], false).map(n => `${n} mL`);
                const { opts, correct } = shuffleOptions([`${ml} mL`, ...wrongs], 0, rng);
                return {
                    type: 'qcm', title: 'Niveau ' + (index + 1),
                    q: `Un récipient contient ${l} litres d'eau. Quel volume cela représente-t-il en millilitres (mL) ?`,
                    opts, correct,
                    exp: `1 litre équivaut à 1 000 mL, donc ${l} L = ${l} × 1 000 = ${ml} mL.`
                };
            }
            if (kind === 'conducteur') {
                const mats = [
                    { mat: "le fil de cuivre", type: "conducteur électrique", exp: "Le cuivre est un métal qui laisse facilement circuler le courant électrique : c'est un conducteur." },
                    { mat: "la règle en plastique", type: "isolant électrique", exp: "Le plastique ne laisse pas passer le courant électrique : c'est un isolant qui protège les câbles." },
                    { mat: "le papier d'aluminium", type: "conducteur électrique", exp: "L'aluminium est un métal conducteur qui laisse passer le courant électrique dans un circuit fermé." },
                    { mat: "le bois sec", type: "isolant électrique", exp: "Le bois sec bloque le passage du courant électrique : c'est un matériau isolant." },
                    { mat: "le verre", type: "isolant électrique", exp: "Le verre ne laisse pas circuler le courant électrique : c'est un isolant électrique." },
                    { mat: "le fer", type: "conducteur électrique", exp: "Comme tous les métaux, le fer est un conducteur électrique qui laisse passer le courant." },
                ];
                const item = mats[Math.floor(pIdx / kinds6.length) % mats.length];
                const other = item.type === 'conducteur électrique' ? 'isolant électrique' : 'conducteur électrique';
                const { opts, correct } = shuffleOptions([item.type, other, "source d'énergie", "récepteur lumineux"], 0, rng);
                return {
                    type: 'qcm', title: 'Niveau ' + (index + 1),
                    q: `Dans un circuit électrique simple (6ème), comment classe-t-on ${item.mat} ?`,
                    opts, correct, exp: item.exp
                };
            }
            const temps = [
                { q: "À pression atmosphérique normale, à quelle température la glace fond-elle pour devenir liquide ?", ans: "0 °C", wrongs: ["100 °C", "20 °C", "-10 °C"], exp: "À pression normale, la fusion de la glace (passage solide → liquide) se fait à 0 °C." },
                { q: "À pression atmosphérique normale, à quelle température l'eau pure se met-elle à bouillir ?", ans: "100 °C", wrongs: ["0 °C", "50 °C", "80 °C"], exp: "À pression normale, la vaporisation par ébullition de l'eau pure a lieu à 100 °C." },
                { q: "Quelle source d'énergie renouvelable utilise le vent pour produire de l'électricité ?", ans: "l'énergie éolienne", wrongs: ["le charbon", "le pétrole", "le gaz naturel"], exp: "Le vent fait tourner les pales des éoliennes : c'est une source d'énergie renouvelable." },
                { q: "Comment appelle-t-on un mouvement dont la trajectoire est une ligne droite ?", ans: "un mouvement rectiligne", wrongs: ["un mouvement circulaire", "un mouvement curviligne", "un mouvement aléatoire"], exp: "Lorsque la trajectoire suivie par un objet est une droite, le mouvement est dit rectiligne." },
            ];
            const item = temps[Math.floor(pIdx / kinds6.length) % temps.length];
            const { opts, correct } = shuffleOptions([item.ans, ...item.wrongs], 0, rng);
            return { type: 'qcm', title: 'Niveau ' + (index + 1), q: item.q, opts, correct, exp: item.exp };
        }

        if (norm === '5eme') {
            const kinds5 = ['vitesse_5e', 'masse_vol_5e', 'circuit_5e', 'lumiere_5e'];
            const kind = kinds5[pIdx % kinds5.length];
            if (kind === 'vitesse_5e') {
                const v = (2 + Math.floor(rng() * 8)) * 10;
                const t = 2 + Math.floor(rng() * 4);
                const d = v * t;
                const wrongs = uniqueWrongs(d, [d + v, Math.max(10, d - 20), v + t, d * 2], false).map(n => `${n} km`);
                const { opts, correct } = shuffleOptions([`${d} km`, ...wrongs], 0, rng);
                return {
                    type: 'qcm', title: 'Niveau ' + (index + 1),
                    q: `Un cycliste ou un véhicule roule à une vitesse constante de ${v} km/h pendant ${t} heures. Quelle distance parcourt-il ?`,
                    opts, correct,
                    exp: `À vitesse constante, la distance parcourue vaut d = v × t = ${v} × ${t} = ${d} km.`
                };
            }
            if (kind === 'masse_vol_5e') {
                const vol = [2, 4, 5, 10][Math.floor(rng() * 4)];
                const rho = [1, 2, 3, 8][Math.floor(rng() * 4)];
                const m = vol * rho;
                const wrongs = uniqueWrongs(rho, [rho + 1, rho + 2, m, vol], false).map(n => `${n} g/cm³`);
                const { opts, correct } = shuffleOptions([`${rho} g/cm³`, ...wrongs], 0, rng);
                return {
                    type: 'qcm', title: 'Niveau ' + (index + 1),
                    q: `Un échantillon solide a une masse de ${m} g pour un volume de ${vol} cm³. Quelle est sa masse volumique ρ = m / V ?`,
                    opts, correct,
                    exp: `La masse volumique se calcule par ρ = m / V = ${m} / ${vol} = ${rho} g/cm³.`
                };
            }
            if (kind === 'circuit_5e') {
                const items = [
                    { q: "Dans un circuit en dérivation comprenant deux lampes, si une lampe grille, que fait l'autre lampe ?", ans: "Elle continue de briller", wrongs: ["Elle s'éteint aussitôt", "Elle éclate", "La pile se court-circuite"], exp: "En dérivation, chaque lampe possède sa propre boucle : si l'une grille, l'autre continue de fonctionner." },
                    { q: "Combien de boucles de courant comporte un circuit électrique en série ?", ans: "Une seule boucle", wrongs: ["Au moins deux boucles", "Trois boucles parallèles", "Aucune boucle fermée"], exp: "Dans un circuit en série, tous les dipôles sont branchés les uns à la suite des autres sur une unique boucle." },
                    { q: "Que se passe-t-il si l'on relie directement les deux bornes d'une pile avec un fil conducteur ?", ans: "Un court-circuit dangereux (échauffement)", wrongs: ["La pile se recharge", "La tension devient nulle sans risque", "Les lampes brillent mieux"], exp: "Relier directement les bornes d'un générateur crée un court-circuit pouvant provoquer un fort échauffement et un incendie." },
                    { q: "Dans un schéma normalisé, quel symbole représente un interrupteur ouvert ?", ans: "Un trait interrompu par un segment relevé", wrongs: ["Un cercle avec une croix", "Un cercle avec un M", "Deux traits parallèles de longueurs différentes"], exp: "L'interrupteur ouvert empêche le courant de circuler ; le cercle avec croix est la lampe, le cercle avec M le moteur." },
                ];
                const item = items[Math.floor(pIdx / kinds5.length) % items.length];
                const { opts, correct } = shuffleOptions([item.ans, ...item.wrongs], 0, rng);
                return { type: 'qcm', title: 'Niveau ' + (index + 1), q: item.q, opts, correct, exp: item.exp };
            }
            const lum = [
                { q: "Dans un milieu transparent et homogène comme l'air, comment se propage la lumière ?", ans: "En ligne droite", wrongs: ["En zigzag", "En spirale", "Uniquement vers le bas"], exp: "La lumière se propage toujours en ligne droite dans un milieu transparent et homogène (propagation rectiligne)." },
                { q: "Parmi ces objets, lequel est une source primaire de lumière ?", ans: "Le Soleil", wrongs: ["La Lune", "Un miroir", "Un écran de cinéma éteint"], exp: "Une source primaire produit sa propre lumière (Soleil, lampe allumée) ; la Lune ne fait que diffuser la lumière du Soleil." },
                { q: "Comment appelle-t-on la zone non éclairée qui se forme derrière un objet opaque sur un écran ?", ans: "L'ombre portée", wrongs: ["L'ombre propre", "Le rayon incident", "La source secondaire"], exp: "L'ombre portée apparaît sur l'écran derrière l'objet ; l'ombre propre est la face sombre située sur l'objet lui-même." },
                { q: "Lors d'une éclipse de Soleil, quel astre s'interpose entre le Soleil et la Terre ?", ans: "La Lune", wrongs: ["Mars", "Vénus", "Jupiter"], exp: "La Lune passe exactement entre le Soleil et la Terre et projette son ombre sur une zone de la Terre." },
            ];
            const item = lum[Math.floor(pIdx / kinds5.length) % lum.length];
            const { opts, correct } = shuffleOptions([item.ans, ...item.wrongs], 0, rng);
            return { type: 'qcm', title: 'Niveau ' + (index + 1), q: item.q, opts, correct, exp: item.exp };
        }

        // 4ème : loi d'Ohm, vitesse d=vt, additivité des tensions / loi des nœuds, vitesse du son
        let kinds;
        if (norm === '4eme') {
            kinds = ['ohm', 'cinetique', 'tensions_serie', 'son_dist'];
        } else if (norm === '3eme') {
            kinds = ['poids', 'puissance', 'energie_wh', 'ec_3e'];
        } else if (norm === '2nde') {
            kinds = ['frequence', 'cinetique', 'vergence', 'ohm'];
        } else if (norm === '1ere') {
            kinds = ['puissance', 'ec_3e', 'travail', 'frequence'];
        } else if (norm === 'terminale') {
            kinds = ['rc_tau', 'ec_3e', 'frequence', 'travail'];
        } else {
            // bts1 / bts2
            kinds = ['puissance', 'frequence', 'rc_tau', 'rendement_bts'];
        }
        const kind = kinds[pIdx % kinds.length];

        if (kind === 'ohm') {
            const r = 10 * (1 + Math.floor(rng() * 9));
            const i = 2 + Math.floor(rng() * 5);
            const u = r * i;
            const wrongs = uniqueWrongs(u, [u + 10, Math.round(r / i), u * 2, Math.max(1, u - r)], false).map(n => `${n} V`);
            const { opts, correct } = shuffleOptions([`${u} V`, ...wrongs], 0, rng);
            return {
                type: 'qcm', title: 'Niveau ' + (index + 1),
                q: `D'après la loi d'Ohm (U = R × I), quelle est la tension aux bornes d'une résistance R = ${r} Ω traversée par un courant de ${i} A ?`,
                opts, correct,
                exp: `La loi d'Ohm donne U = R × I = ${r} Ω × ${i} A = ${u} V.`
            };
        }
        if (kind === 'tensions_serie') {
            const u1 = 2 + Math.floor(rng() * 7);
            const u2 = 2 + Math.floor(rng() * 7);
            const uGen = u1 + u2;
            const wrongs = uniqueWrongs(uGen, [Math.abs(u1 - u2) || uGen + 1, u1 * u2, uGen + 2, Math.max(1, uGen - 2)], false).map(n => `${n} V`);
            const { opts, correct } = shuffleOptions([`${uGen} V`, ...wrongs], 0, rng);
            return {
                type: 'qcm', title: 'Niveau ' + (index + 1),
                q: `Dans un circuit en série, deux lampes reçoivent des tensions U₁ = ${u1} V et U₂ = ${u2} V. Quelle est la tension du générateur (loi d'additivité) ?`,
                opts, correct,
                exp: `D'après la loi d'additivité des tensions en série : U_générateur = U₁ + U₂ = ${u1} + ${u2} = ${uGen} V.`
            };
        }
        if (kind === 'son_dist') {
            const sec = 2 + Math.floor(rng() * 6);
            const dist = sec * 340;
            const wrongs = uniqueWrongs(dist, [dist + 340, Math.max(100, dist - 340), sec * 300, dist * 2], false).map(n => `${n} m`);
            const { opts, correct } = shuffleOptions([`${dist} m`, ...wrongs], 0, rng);
            return {
                type: 'qcm', title: 'Niveau ' + (index + 1),
                q: `Le son se propage à environ 340 m/s dans l'air. Quelle distance parcourt-il en ${sec} secondes (orage entendu après l'éclair) ?`,
                opts, correct,
                exp: `Avec d = v × t = 340 m/s × ${sec} s = ${dist} m, l'orage se situe à environ ${dist} mètres.`
            };
        }
        if (kind === 'puissance') {
            const u = [12, 24, 110, 230][Math.floor(rng() * 4)];
            const i = 2 + Math.floor(rng() * 6);
            const p = u * i;
            const wrongs = uniqueWrongs(p, [Math.max(1, p - u), p + u, Math.round(u / i), p * 2], false).map(n => `${n} W`);
            const { opts, correct } = shuffleOptions([`${p} W`, ...wrongs], 0, rng);
            return {
                type: 'qcm', title: 'Niveau ' + (index + 1),
                q: `Sous une tension U = ${u} V, un appareil absorbe un courant d'intensité I = ${i} A. Quelle est sa puissance électrique P = U × I ?`,
                opts, correct,
                exp: `La puissance électrique vaut P = U × I = ${u} V × ${i} A = ${p} W.`
            };
        }
        if (kind === 'energie_wh') {
            const pW = [100, 200, 500, 1000, 2000][Math.floor(rng() * 5)];
            const h = 2 + Math.floor(rng() * 5);
            const e = pW * h;
            const wrongs = uniqueWrongs(e, [pW + h, e + pW, Math.max(50, e - pW), e * 2], false).map(n => `${n} Wh`);
            const { opts, correct } = shuffleOptions([`${e} Wh`, ...wrongs], 0, rng);
            return {
                type: 'qcm', title: 'Niveau ' + (index + 1),
                q: `Un appareil électrique de puissance P = ${pW} W fonctionne pendant t = ${h} h. Quelle énergie électrique E = P × t consomme-t-il ?`,
                opts, correct,
                exp: `L'énergie électrique consommée vaut E = P × t = ${pW} W × ${h} h = ${e} Wh.`
            };
        }
        if (kind === 'ec_3e') {
            const m = [2, 4, 6, 8, 10][Math.floor(rng() * 5)];
            const v = [2, 4, 5, 6, 10][Math.floor(rng() * 5)];
            const ec = Math.round(0.5 * m * v * v);
            const wrongs = uniqueWrongs(ec, [m * v * v, m * v, ec + 10, Math.max(2, ec - 5)], false).map(n => `${n} J`);
            const { opts, correct } = shuffleOptions([`${ec} J`, ...wrongs], 0, rng);
            return {
                type: 'qcm', title: 'Niveau ' + (index + 1),
                q: `Un solide de masse m = ${m} kg se déplace à la vitesse v = ${v} m/s. Quelle est son énergie cinétique Ec = ½ × m × v² ?`,
                opts, correct,
                exp: `Ec = 0,5 × ${m} × ${v}² = 0,5 × ${m} × ${v * v} = ${ec} J.`
            };
        }
        if (kind === 'poids') {
            const m = 2 + Math.floor(rng() * 15);
            const g = 10;
            const p = m * g;
            const wrongs = uniqueWrongs(p, [m + g, p + 10, Math.max(1, p - 10), m * 2], false).map(n => `${n} N`);
            const { opts, correct } = shuffleOptions([`${p} N`, ...wrongs], 0, rng);
            return {
                type: 'qcm', title: 'Niveau ' + (index + 1),
                q: `Sur Terre (g ≈ 10 N/kg), quel est le poids P = m × g d'un objet de masse m = ${m} kg ?`,
                opts, correct,
                exp: `Le poids se calcule par P = m × g = ${m} kg × 10 N/kg = ${p} N.`
            };
        }
        if (kind === 'frequence') {
            const fList = [2, 4, 5, 10, 20, 50, 100];
            const f = fList[Math.floor(rng() * fList.length)];
            const tMs = Math.round(1000 / f);
            const wrongs = uniqueWrongs(f, [f * 2, Math.max(1, Math.round(f / 2)), tMs, f + 10], false).map(n => `${n} Hz`);
            const { opts, correct } = shuffleOptions([`${f} Hz`, ...wrongs], 0, rng);
            return {
                type: 'qcm', title: 'Niveau ' + (index + 1),
                q: `Un signal périodique a une période T = ${tMs} ms (${tMs / 1000} s). Quelle est sa fréquence f = 1 / T ?`,
                opts, correct,
                exp: `La fréquence est l'inverse de la période en secondes : f = 1 / (${tMs / 1000}) = ${f} Hz.`
            };
        }
        if (kind === 'vergence') {
            const c = [2, 4, 5, 10, 20][Math.floor(rng() * 5)];
            const fCm = Math.round(100 / c);
            const wrongs = uniqueWrongs(c, [c * 2, Math.max(1, c - 1), fCm, c + 5], false).map(n => `${n} δ`);
            const { opts, correct } = shuffleOptions([`${c} δ`, ...wrongs], 0, rng);
            return {
                type: 'qcm', title: 'Niveau ' + (index + 1),
                q: `Une lentille mince convergente a une distance focale f' = ${fCm} cm (${fCm / 100} m). Quelle est sa vergence C = 1 / f' ?`,
                opts, correct,
                exp: `La vergence vaut C = 1 / f' (en mètres) = 1 / ${fCm / 100} = ${c} dioptries (δ).`
            };
        }
        if (kind === 'travail') {
            const f = (2 + Math.floor(rng() * 8)) * 10;
            const d = 2 + Math.floor(rng() * 8);
            const w = f * d;
            const wrongs = uniqueWrongs(w, [f + d, w + f, Math.max(10, w - f), w * 2], false).map(n => `${n} J`);
            const { opts, correct } = shuffleOptions([`${w} J`, ...wrongs], 0, rng);
            return {
                type: 'qcm', title: 'Niveau ' + (index + 1),
                q: `Une force constante F = ${f} N s'exerce dans le sens d'un déplacement rectiligne de d = ${d} m. Quel est le travail W = F × d ?`,
                opts, correct,
                exp: `Pour une force colinéaire au déplacement, W = F × d = ${f} N × ${d} m = ${w} J.`
            };
        }
        if (kind === 'rc_tau') {
            const rK = [1, 2, 4, 5, 10][Math.floor(rng() * 5)];
            const cUf = [10, 20, 50, 100][Math.floor(rng() * 4)];
            const tauMs = rK * cUf; // kΩ * µF = ms
            const wrongs = uniqueWrongs(tauMs, [tauMs * 2, Math.max(5, Math.round(tauMs / 2)), rK + cUf, tauMs + 10], false).map(n => `${n} ms`);
            const { opts, correct } = shuffleOptions([`${tauMs} ms`, ...wrongs], 0, rng);
            return {
                type: 'qcm', title: 'Niveau ' + (index + 1),
                q: `Dans un circuit RC série avec R = ${rK} kΩ et C = ${cUf} µF, que vaut la constante de temps τ = R × C ?`,
                opts, correct,
                exp: `τ = R × C = (${rK} × 10³ Ω) × (${cUf} × 10⁻⁶ F) = ${tauMs} × 10⁻³ s = ${tauMs} ms.`
            };
        }
        if (kind === 'rendement_bts') {
            const pa = [200, 400, 500, 1000][Math.floor(rng() * 4)];
            const eta = [60, 75, 80, 85, 90][Math.floor(rng() * 5)];
            const pu = Math.round((pa * eta) / 100);
            const wrongs = uniqueWrongs(eta, [100 - eta, eta + 5, Math.max(10, eta - 10), Math.min(99, eta + 10)], false).map(n => `${n} %`);
            const { opts, correct } = shuffleOptions([`${eta} %`, ...wrongs], 0, rng);
            return {
                type: 'qcm', title: 'Niveau ' + (index + 1),
                q: `Un convertisseur absorbe ${pa} W et délivre ${pu} W de puissance utile. Quel est son rendement énergétique η = Pu / Pa ?`,
                opts, correct,
                exp: `Le rendement vaut η = (${pu} / ${pa}) × 100 = ${eta} %.`
            };
        }
        const v = (2 + Math.floor(rng() * 8)) * 10;
        const t = 2 + Math.floor(rng() * 4);
        const d = v * t;
        const wrongs = uniqueWrongs(d, [d + v, Math.max(1, d - 20), v + t, d * 2], false).map(n => `${n} km`);
        const { opts, correct } = shuffleOptions([`${d} km`, ...wrongs], 0, rng);
        return {
            type: 'qcm', title: 'Niveau ' + (index + 1),
            q: `Un véhicule roule à une vitesse moyenne de ${v} km/h pendant ${t} heures. Quelle distance parcourt-il ?`,
            opts, correct,
            exp: `La distance parcourue vaut d = v × t = ${v} km/h × ${t} h = ${d} km.`
        };
    }

    /**
     * Générateur procédural pour la Chimie strictement calibré par classe (BOEN) :
     * - 6ème / 5ème : mélanges, séparation, conservation de la masse, changements d'état et tests d'identification (ZÉRO atome/Z !)
     * - 4ème : symboles chimiques courants et formules de molécules simples (H₂O, CO₂, CH₄, O₂... — ZÉRO numéro atomique Z !)
     * - 3ème : symboles chimiques, numéro atomique Z (protons), pH et ions courants
     * - 2nde / 1ère / Terminale : symboles, Z, quantité de matière (n = m/M) et concentrations.
     *
     * @param {number} index - Indice du niveau (0-based).
     * @param {string} norm - Niveau scolaire normalisé.
     * @param {number} variant - Numéro de variante.
     * @param {function(): number} rng - PRNG déterministe.
     * @returns {Object} Leçon QCM de chimie.
     */
    function generateChemistryLesson(index, norm, variant, rng) {
        const pIdx = procIdx(index, variant);

        if (norm === '6eme' || norm === '5eme') {
            if (pIdx % 3 === 0) {
                const mEau = (5 + Math.floor(rng() * 15)) * 10;
                const mSel = 5 + Math.floor(rng() * 20);
                const mTot = mEau + mSel;
                const wrongs = uniqueWrongs(mTot, [mEau, mEau - mSel, mTot + 10, mTot - 5], false).map(n => `${n} g`);
                const { opts, correct } = shuffleOptions([`${mTot} g`, ...wrongs], 0, rng);
                return {
                    type: 'qcm', title: 'Niveau ' + (index + 1),
                    q: `On dissout ${mSel} g de sel dans ${mEau} g d'eau. Quelle est la masse totale de l'eau salée obtenue ?`,
                    opts, correct,
                    exp: `Lors d'une dissolution, la masse se conserve : ${mEau} g + ${mSel} g = ${mTot} g.`
                };
            }
            const items65 = norm === '6eme' ? [
                { q: "Quelle technique utilise un filtre pour séparer un solide insoluble (comme du sable) d'un liquide ?", ans: "la filtration", wrongs: ["la fusion", "la solidification", "l'aimantation"], exp: "La filtration retient les particules solides dans le filtre et laisse passer le liquide limpide (le filtrat)." },
                { q: "Comment appelle-t-on un mélange dans lequel on distingue plusieurs constituants à l'œil nu (ex : eau + huile) ?", ans: "un mélange hétérogène", wrongs: ["un mélange homogène", "un corps pur", "une solution saturée"], exp: "Dans un mélange hétérogène (comme l'eau et l'huile ou l'eau boueuse), on voit plusieurs constituants distincts." },
                { q: "Comment appelle-t-on le liquide dans lequel on dissout un solide (comme l'eau qui dissout le sucre) ?", ans: "le solvant", wrongs: ["le soluté", "le filtrat", "le résidu"], exp: "L'eau est le solvant et le sucre dissous est le soluté ; ensemble ils forment une solution." },
                { q: "Quelle méthode consiste à laisser reposer un mélange eau + terre pour que les particules lourdes tombent au fond ?", ans: "la décantation", wrongs: ["la distillation", "la combustion", "la sublimation"], exp: "Lors de la décantation, les particules les plus denses se déposent progressivement au fond du récipient." },
                { q: "Lorsque le sucre ne peut plus se dissoudre dans l'eau et reste au fond du verre, la solution est dite :", ans: "saturée", wrongs: ["homogène", "gazeuse", "pure"], exp: "Au-delà de la limite de solubilité, l'eau ne peut plus dissoudre davantage de soluté : la solution est saturée." },
                { q: "Pour récupérer le sel dissous dans l'eau de mer dans un marais salant, quel phénomène utilise-t-on ?", ans: "l'évaporation", wrongs: ["la filtration", "la décantation", "la solidification"], exp: "Sous l'effet du soleil et du vent, l'eau s'évapore et laisse derrière elle les cristaux de sel." },
            ] : [
                { q: "Si l'on fait fondre 150 g de glace dans un récipient fermé, quelle masse d'eau liquide obtient-on ?", ans: "150 g (la masse se conserve)", wrongs: ["135 g (elle diminue)", "165 g (elle augmente)", "75 g (elle est divisée par deux)"], exp: "Lors d'un changement d'état, le volume peut varier mais la masse se conserve toujours : 150 g de glace donnent 150 g d'eau liquide." },
                { q: "Quel réactif en poudre blanche devient bleu au contact de l'eau ?", ans: "le sulfate de cuivre anhydre", wrongs: ["l'eau de chaux", "le papier pH", "le sel de cuisine"], exp: "Le sulfate de cuivre anhydre est le test caractéristique de reconnaissance de l'eau (blanc → bleu)." },
                { q: "Quel liquide limpide se trouble (devient blanc) en présence de dioxyde de carbone (CO₂) ?", ans: "l'eau de chaux", wrongs: ["l'eau distillée", "le sulfate de cuivre", "le vinaigre blanc"], exp: "L'eau de chaux se trouble au contact du dioxyde de carbone : c'est le test de reconnaissance du CO₂." },
                { q: "Comment appelle-t-on le passage de l'état gazeux (vapeur d'eau) à l'état liquide (buée) ?", ans: "la liquéfaction", wrongs: ["la fusion", "la vaporisation", "la solidification"], exp: "La liquéfaction est le passage de l'état gazeux à l'état liquide (par exemple la formation de buée sur une vitre froide)." },
                { q: "Comment appelle-t-on deux liquides qui forment un mélange homogène (comme l'eau et le sirop) ?", ans: "des liquides miscibles", wrongs: ["des liquides non miscibles", "des solides solubles", "des corps purs"], exp: "Deux liquides qui se mélangent parfaitement en une seule phase homogène sont dits miscibles." },
                { q: "Comment appelle-t-on le passage de l'état liquide à l'état solide ?", ans: "la solidification", wrongs: ["la fusion", "la vaporisation", "la liquéfaction"], exp: "La solidification transforme un liquide en solide (pour l'eau pure, elle se produit à 0 °C)." },
            ];
            const deck = seededShuffle(items65, 'chem65:' + norm + ':v' + variant);
            const item = deck[(Math.floor(index / 2) + variant * 3) % deck.length];
            const wrongs = uniqueStringWrongs(item.ans, item.wrongs);
            const { opts, correct } = shuffleOptions([item.ans, ...wrongs], 0, rng);
            return { type: 'qcm', title: 'Niveau ' + (index + 1), q: item.q, opts, correct, exp: item.exp };
        }

        if (norm === '4eme') {
            if (pIdx % 2 === 0) {
                const elem4 = [
                    { name: "l'Hydrogène", sym: "H" }, { name: "le Carbone", sym: "C" },
                    { name: "l'Azote", sym: "N" }, { name: "l'Oxygène", sym: "O" },
                    { name: "le Fer", sym: "Fe" }, { name: "le Cuivre", sym: "Cu" },
                    { name: "le Chlore", sym: "Cl" }, { name: "le Sodium", sym: "Na" },
                    { name: "l'Or", sym: "Au" }, { name: "l'Argent", sym: "Ag" },
                ];
                const deck = seededShuffle(elem4, 'chem4-sym:v' + variant);
                const el = deck[(Math.floor(index / 2) + variant * 3) % deck.length];
                const others = seededShuffle(elem4.filter(x => x.sym !== el.sym).map(x => x.sym), 'c4w:' + index + ':' + variant);
                const wrongs = uniqueStringWrongs(el.sym, others);
                const { opts, correct } = shuffleOptions([el.sym, ...wrongs], 0, rng);
                return {
                    type: 'qcm', title: 'Niveau ' + (index + 1),
                    q: `En chimie (4ème), quel est le symbole chimique de l'atome ${deNom(el.name)} ?`,
                    opts, correct,
                    exp: `L'atome ${deNom(el.name)} est représenté par le symbole chimique ${el.sym}.`
                };
            }
            const mol4 = [
                { mol: "l'eau", form: "H₂O", comp: "2 atomes d'hydrogène et 1 atome d'oxygène", wrongs: ["CO₂", "O₂", "CH₄"] },
                { mol: "le dioxyde de carbone", form: "CO₂", comp: "1 atome de carbone et 2 atomes d'oxygène", wrongs: ["H₂O", "CO", "O₂"] },
                { mol: "le dioxygène", form: "O₂", comp: "2 atomes d'oxygène", wrongs: ["O₃", "H₂O", "N₂"] },
                { mol: "le diazote (gaz majoritaire de l'air)", form: "N₂", comp: "2 atomes d'azote", wrongs: ["O₂", "CO₂", "NH₃"] },
                { mol: "le méthane (gaz de ville)", form: "CH₄", comp: "1 atome de carbone et 4 atomes d'hydrogène", wrongs: ["CO₂", "H₂O", "C₂H₆"] },
                { mol: "le dihydrogène", form: "H₂", comp: "2 atomes d'hydrogène", wrongs: ["H₂O", "O₂", "He"] },
            ];
            const deck = seededShuffle(mol4, 'chem4-mol:v' + variant);
            const item = deck[(Math.floor(index / 2) + variant * 5) % deck.length];
            const wrongs = uniqueStringWrongs(item.form, item.wrongs);
            const { opts, correct } = shuffleOptions([item.form, ...wrongs], 0, rng);
            return {
                type: 'qcm', title: 'Niveau ' + (index + 1),
                q: `Quelle est la formule chimique de la molécule ${deNom(item.mol)} ?`,
                opts, correct,
                exp: `La molécule ${deNom(item.mol)} a pour formule ${item.form} (${item.comp}).`
            };
        }

        // 3ème et Lycée : symboles, numéro atomique Z, et pour Lycée calculs de masse molaire / concentration
        if ((norm === '2nde' || norm === '1ere' || norm === 'terminale') && pIdx % 3 === 2) {
            if (norm === '2nde') {
                const m = [4, 6, 8, 10, 12, 20][Math.floor(rng() * 6)];
                const v = [2, 4, 5][Math.floor(rng() * 3)];
                const cm = Math.round((m / v) * 10) / 10;
                const cmStr = String(cm).replace('.', ',');
                const wrongs = uniqueStringWrongs(`${cmStr} g/L`, [
                    `${String(m * v).replace('.', ',')} g/L`,
                    `${String(Math.round((cm + 2) * 10) / 10).replace('.', ',')} g/L`,
                    `${String(Math.max(0.5, Math.round((cm * 2) * 10) / 10)).replace('.', ',')} g/L`
                ]);
                const { opts, correct } = shuffleOptions([`${cmStr} g/L`, ...wrongs], 0, rng);
                return {
                    type: 'qcm', title: 'Niveau ' + (index + 1),
                    q: `On dissout une masse m = ${m} g de soluté dans un volume V = ${v} L de solution. Quelle est la concentration en masse C_m = m / V ?`,
                    opts, correct,
                    exp: `La concentration en masse vaut C_m = m / V = ${m} g / ${v} L = ${cmStr} g/L.`
                };
            }
            const M = [12, 16, 18, 40, 44][Math.floor(rng() * 5)];
            const n = 2 + Math.floor(rng() * 5);
            const m = M * n;
            const wrongs = uniqueWrongs(n, [n + 1, Math.max(1, n - 1), n * 2, M], false).map(x => `${x} mol`);
            const { opts, correct } = shuffleOptions([`${n} mol`, ...wrongs], 0, rng);
            return {
                type: 'qcm', title: 'Niveau ' + (index + 1),
                q: `Quelle quantité de matière n = m / M correspond à une masse m = ${m} g d'une espèce de masse molaire M = ${M} g/mol ?`,
                opts, correct,
                exp: `La quantité de matière vaut n = m / M = ${m} / ${M} = ${n} mol.`
            };
        }

        const elements = [
            { name: "l'Hydrogène", sym: "H", z: 1 },
            { name: "l'Hélium", sym: "He", z: 2 },
            { name: "le Lithium", sym: "Li", z: 3 },
            { name: "le Carbone", sym: "C", z: 6 },
            { name: "l'Azote", sym: "N", z: 7 },
            { name: "l'Oxygène", sym: "O", z: 8 },
            { name: "le Fluor", sym: "F", z: 9 },
            { name: "le Néon", sym: "Ne", z: 10 },
            { name: "le Sodium", sym: "Na", z: 11 },
            { name: "le Magnésium", sym: "Mg", z: 12 },
            { name: "l'Aluminium", sym: "Al", z: 13 },
            { name: "le Soufre", sym: "S", z: 16 },
            { name: "le Chlore", sym: "Cl", z: 17 },
            { name: "le Potassium", sym: "K", z: 19 },
            { name: "le Calcium", sym: "Ca", z: 20 },
            { name: "le Fer", sym: "Fe", z: 26 },
            { name: "le Cuivre", sym: "Cu", z: 29 },
            { name: "le Zinc", sym: "Zn", z: 30 },
            { name: "l'Argent", sym: "Ag", z: 47 },
            { name: "l'Or", sym: "Au", z: 79 }
        ];
        const deck = seededShuffle(elements, 'chem-deck:' + norm + ':v' + variant);
        const slot = Math.floor(index / 2) + variant * 5;
        const el = deck[slot % deck.length];
        const askSymbol = (Math.floor(slot / deck.length) + pIdx) % 2 === 0;

        if (askSymbol) {
            const others = seededShuffle(elements.filter(x => x.sym !== el.sym).map(x => x.sym), 'chem:' + index + ':' + variant);
            const wrongs = uniqueStringWrongs(el.sym, others);
            const { opts, correct } = shuffleOptions([el.sym, ...wrongs], 0, rng);
            return {
                type: 'qcm', title: 'Niveau ' + (index + 1),
                q: `Quel est le symbole chimique ${deNom(el.name)} ?`,
                opts, correct,
                exp: `Dans le tableau périodique, le symbole chimique ${deNom(el.name)} est ${el.sym}.`
            };
        }
        const wrongs = uniqueWrongs(el.z, [el.z + 1, el.z + 2, el.z - 1, el.z + 4], false).filter(n => n > 0);
        while (wrongs.length < 3) wrongs.push(el.z + wrongs.length + 3);
        const { opts, correct } = shuffleOptions([`${el.z}`, ...wrongs.slice(0, 3).map(String)], 0, rng);
        return {
            type: 'qcm', title: 'Niveau ' + (index + 1),
            q: `Quel est le numéro atomique Z (nombre de protons) ${deNom(el.name)} ?`,
            opts, correct,
            exp: `Le numéro atomique Z ${deNom(el.name)} est ${el.z} (son noyau contient ${el.z} protons).`
        };
    }

    /**
     * Générateur procédural pour la Technologie (Collège — programme officiel Cycle 3 & Cycle 4 2024) :
     * ZÉRO IP, ZÉRO routeur/switch, ZÉRO binaire 4 bits ou conversion bits/octets.
     * - 6ème : familles de matériaux, fonctions d'usage/estime, sources d'énergie et mouvements
     * - 5ème : contraintes mécaniques, propriétés des matériaux, chaîne d'énergie et blocs Scratch simples
     * - 4ème : chaîne d'information (acquérir/traiter/communiquer), capteurs/actionneurs, échelles de plan, condition Si...Sinon
     * - 3ème : cahier des charges, cycle de vie (ACV), échelles CAO et trace d'algorithme à boucle/variable (Brevet).
     *
     * @param {number} index - Indice du niveau (0-based).
     * @param {string} norm - Niveau scolaire normalisé.
     * @param {number} variant - Numéro de variante.
     * @param {function(): number} rng - PRNG déterministe.
     * @returns {Object} Leçon QCM de technologie du collège.
     */
    function generateTechnoLesson(index, norm, variant, rng) {
        const pIdx = procIdx(index, variant);

        if (norm === '6eme') {
            const items6 = [
                { q: "À quelle grande famille de matériaux appartient le chêne (bois massif) ?", ans: "Les matériaux organiques", wrongs: ["Les métaux", "Les céramiques", "Les matériaux composites"], exp: "Le bois, le papier, le cuir et le coton sont des matériaux organiques issus du vivant (végétal ou animal)." },
                { q: "À quelle famille de matériaux appartiennent l'aluminium, le fer et le cuivre ?", ans: "Les métaux", wrongs: ["Les matières plastiques", "Les céramiques", "Les matériaux organiques"], exp: "L'aluminium, le fer et le cuivre sont des métaux : ils sont brillants, résistants et conducteurs." },
                { q: "À quelle famille de matériaux appartiennent le verre, la porcelaine et la brique ?", ans: "Les céramiques (et verres)", wrongs: ["Les métaux", "Les polymères plastiques", "Les matériaux organiques"], exp: "Le verre, la faïence et la terre cuite appartiennent à la famille des céramiques, d'origine minérale." },
                { q: "Quel mouvement effectue la roue d'un vélo autour de son axe ?", ans: "Un mouvement de rotation", wrongs: ["Un mouvement de translation rectiligne", "Un mouvement immobile", "Un mouvement oscillant"], exp: "La roue tourne autour de son moyeu (axe fixe) : c'est un mouvement de rotation." },
                { q: "Quel mouvement effectue un tiroir que l'on ouvre en ligne droite ?", ans: "Un mouvement de translation", wrongs: ["Un mouvement de rotation", "Un mouvement circulaire", "Un mouvement hélicoïdal"], exp: "Tous les points du tiroir se déplacent parallèlement en ligne droite : c'est une translation." },
                { q: "Quelle est la différence entre la fonction d'usage et la fonction d'estime d'un vélo ?", ans: "L'usage = se déplacer ; l'estime = plaire par son style et sa couleur", wrongs: ["L'usage = le prix ; l'estime = le poids", "L'usage = le recyclage ; l'estime = la fabrication", "Il n'y a aucune différence"], exp: "La fonction d'usage répond à « À quoi sert l'objet ? » tandis que la fonction d'estime dépend des goûts de l'utilisateur." },
                { q: "Quelle source d'énergie fait avancer un vélo classique (sans assistance électrique) ?", ans: "L'énergie musculaire", wrongs: ["L'énergie nucléaire", "L'énergie fossile", "L'énergie géothermique"], exp: "Les jambes du cycliste fournissent une énergie musculaire transmise à la roue arrière par le pédalier et la chaîne." },
                { q: "Pourquoi trie-t-on les bouteilles en plastique et les canettes en aluminium ?", ans: "Pour les recycler et économiser les matières premières", wrongs: ["Pour les enfouir plus vite", "Pour augmenter leur masse", "Pour bloquer le courant électrique"], exp: "Le tri sélectif permet de recycler les matériaux afin de préserver les ressources naturelles et limiter les déchets." },
            ];
            const deck = seededShuffle(items6, 'tech6:v' + variant);
            const item = deck[(Math.floor(index / 2) + variant * 3) % deck.length];
            const wrongs = uniqueStringWrongs(item.ans, item.wrongs);
            const { opts, correct } = shuffleOptions([item.ans, ...wrongs], 0, rng);
            return { type: 'qcm', title: 'Niveau ' + (index + 1), q: item.q, opts, correct, exp: item.exp };
        }

        if (norm === '5eme') {
            const items5 = [
                { q: "Quelle sollicitation mécanique subit le câble tendu d'un pont suspendu qui porte le tablier ?", ans: "La traction", wrongs: ["La compression", "La torsion", "Le cisaillement"], exp: "Le câble est tiré à ses deux extrémités : il travaille en traction." },
                { q: "Quelle sollicitation mécanique subit un pilier en béton qui supporte le poids d'un pont ?", ans: "La compression", wrongs: ["La traction", "La flexion", "La rotation"], exp: "Le pilier est écrasé sous la charge du tablier : il subit un effort de compression." },
                { q: "Quelle sollicitation subit une planche de bois qui se courbe au milieu lorsqu'on marche dessus ?", ans: "La flexion", wrongs: ["La compression pure", "La traction pure", "L'isolation"], exp: "Une poutre ou planche appuyée aux extrémités qui se courbe sous une charge travaille en flexion." },
                { q: "Dans une chaîne d'énergie, quel élément réalise la fonction « Alimenter » d'une trottinette électrique ?", ans: "La batterie", wrongs: ["Le moteur", "Les freins", "Le guidon"], exp: "La batterie stocke et fournit l'énergie électrique au système : elle assure la fonction « Alimenter »." },
                { q: "Dans une chaîne d'énergie, quel composant convertit l'énergie électrique en mouvement de rotation ?", ans: "Le moteur électrique", wrongs: ["La pile", "L'interrupteur", "Le fil conducteur"], exp: "Le moteur électrique assure la fonction « Convertir » en transformant l'énergie électrique en énergie mécanique." },
                { q: "Dans Scratch, quel bloc jaune déclenche le démarrage d'un script au lancement du projet ?", ans: "« Quand le drapeau vert est cliqué »", wrongs: ["« Avancer de 10 pas »", "« Attendre 1 seconde »", "« Répéter 10 fois »"], exp: "Le bloc événementiel « Quand le drapeau vert est cliqué » lance l'exécution du programme." },
                { q: "Pour isoler thermiquement les murs d'une maison et réduire le chauffage, quel matériau choisit-on ?", ans: "La laine de bois ou la laine de verre", wrongs: ["Une plaque d'acier", "Une tôle de cuivre", "Un bloc d'aluminium"], exp: "La laine de bois et la laine de verre emprisonnent l'air et conduisent très mal la chaleur : ce sont d'excellents isolants thermiques." },
                { q: "Dans un objet automatisé, quel élément détecte la présence d'une personne devant une porte automatique ?", ans: "Un capteur de mouvement (ou de présence)", wrongs: ["Un moteur", "Un engrenage", "Une batterie"], exp: "Le capteur acquiert une grandeur physique de l'environnement (ici le mouvement) pour la transmettre au système." },
            ];
            const deck = seededShuffle(items5, 'tech5:v' + variant);
            const item = deck[(Math.floor(index / 2) + variant * 3) % deck.length];
            const wrongs = uniqueStringWrongs(item.ans, item.wrongs);
            const { opts, correct } = shuffleOptions([item.ans, ...wrongs], 0, rng);
            return { type: 'qcm', title: 'Niveau ' + (index + 1), q: item.q, opts, correct, exp: item.exp };
        }

        if (norm === '4eme') {
            const kinds4 = ['echelle', 'cond_algo', 'chaine_4e'];
            const kind = kinds4[pIdx % kinds4.length];
            if (kind === 'echelle') {
                const ech = [10, 20, 50, 100][Math.floor(rng() * 4)];
                const planCm = 2 + Math.floor(rng() * 9);
                const reelCm = planCm * ech;
                const wrongs = uniqueWrongs(reelCm, [reelCm + ech, Math.max(10, reelCm - ech), planCm + ech, reelCm * 2], false).map(n => `${n} cm`);
                const { opts, correct } = shuffleOptions([`${reelCm} cm`, ...wrongs], 0, rng);
                return {
                    type: 'qcm', title: 'Niveau ' + (index + 1),
                    q: `Sur un plan technique (4ème) à l'échelle 1/${ech}, une pièce mesure ${planCm} cm. Quelle est sa longueur réelle ?`,
                    opts, correct,
                    exp: `À l'échelle 1/${ech}, les dimensions réelles sont ${ech} fois plus grandes : ${planCm} × ${ech} = ${reelCm} cm.`
                };
            }
            if (kind === 'cond_algo') {
                const seuil = 18 + Math.floor(rng() * 8);
                const mesure = seuil + (rng() > 0.5 ? (2 + Math.floor(rng() * 5)) : -(2 + Math.floor(rng() * 5)));
                const isHigh = mesure > seuil;
                const correct = isHigh ? "Le ventilateur s'allume" : "Le ventilateur reste éteint";
                const other = isHigh ? "Le ventilateur reste éteint" : "Le ventilateur s'allume";
                const { opts, correct: cIdx } = shuffleOptions([correct, other, "Le capteur s'éteint", "La température devient nulle"], 0, rng);
                return {
                    type: 'qcm', title: 'Niveau ' + (index + 1),
                    q: `Un programme indique : « SI température > ${seuil} °C ALORS allumer ventilateur SINON éteindre ventilateur ». Si le capteur mesure ${mesure} °C, que se passe-t-il ?`,
                    opts, correct: cIdx,
                    exp: `Comme ${mesure} °C est ${isHigh ? 'strictement supérieur' : 'inférieur ou égal'} au seuil de ${seuil} °C, la branche exécutée donne : ${correct.toLowerCase()}.`
                };
            }
            const items4 = [
                { q: "Dans la chaîne d'information d'un système automatisé, quelles sont les 3 fonctions dans l'ordre ?", ans: "Acquérir, Traiter, Communiquer", wrongs: ["Alimenter, Convertir, Transmettre", "Dessiner, Fabriquer, Vendre", "Mesurer, Chauffer, Éclairer"], exp: "La chaîne d'information suit toujours l'ordre : Acquérir (capteur) → Traiter (carte programmable) → Communiquer (ordres/afficheur)." },
                { q: "Dans un robot suiveur de ligne, quel composant assure la fonction « Traiter » de la chaîne d'information ?", ans: "La carte programmable (microcontrôleur)", wrongs: ["La pile 9 V", "Les roues motrices", "Le châssis en plastique"], exp: "La carte programmable exécute le programme qui traite les données des capteurs pour commander les actionneurs." },
                { q: "Quel acronyme désigne la Conception Assistée par Ordinateur permettant de modéliser une pièce en 3D ?", ans: "La CAO", wrongs: ["La TVA", "L'ACV", "Le GPS"], exp: "La CAO (Conception Assistée par Ordinateur) permet de dessiner et d'assembler des pièces en 3D avant fabrication." },
                { q: "Dans un éclairage automatique de couloir, quel composant est l'actionneur ?", ans: "La lampe (LED)", wrongs: ["Le détecteur de présence", "Le capteur de luminosité", "Le programme"], exp: "L'actionneur agit sur l'environnement en convertissant l'énergie : ici la lampe produit de la lumière." },
            ];
            const item = items4[Math.floor(pIdx / kinds4.length) % items4.length];
            const { opts, correct } = shuffleOptions([item.ans, ...item.wrongs], 0, rng);
            return { type: 'qcm', title: 'Niveau ' + (index + 1), q: item.q, opts, correct, exp: item.exp };
        }

        // 3ème (Brevet) : trace d'algorithme boucle+variable, échelles CAO, cahier des charges & ACV
        const kinds3 = ['algo_boucle', 'echelle', 'cdcf_acv'];
        const kind = kinds3[pIdx % kinds3.length];
        if (kind === 'algo_boucle') {
            const init = 2 + Math.floor(rng() * 8);
            const step = 2 + Math.floor(rng() * 6);
            const reps = 3 + Math.floor(rng() * 5);
            const res = init + step * reps;
            const wrongs = uniqueWrongs(res, [init + step, step * reps, res + step, Math.max(1, res - step)], false);
            const { opts, correct } = shuffleOptions([String(res), ...wrongs.map(String)], 0, rng);
            return {
                type: 'qcm', title: 'Niveau ' + (index + 1),
                q: `Dans un algorithme (type Brevet), on met la variable « score » à ${init}, puis on répète ${reps} fois : « ajouter ${step} à score ». Quelle est la valeur finale de « score » ?`,
                opts, correct,
                exp: `La boucle ajoute ${step} exactement ${reps} fois : ${init} + (${reps} × ${step}) = ${init} + ${step * reps} = ${res}.`
            };
        }
        if (kind === 'echelle') {
            const ech = [5, 10, 20, 50][Math.floor(rng() * 4)];
            const reelMm = (2 + Math.floor(rng() * 8)) * ech;
            const planMm = Math.round(reelMm / ech);
            const wrongs = uniqueWrongs(planMm, [planMm + 2, Math.max(1, planMm - 1), reelMm, planMm * 2], false).map(n => `${n} mm`);
            const { opts, correct } = shuffleOptions([`${planMm} mm`, ...wrongs], 0, rng);
            return {
                type: 'qcm', title: 'Niveau ' + (index + 1),
                q: `Une pièce réelle mesure ${reelMm} mm. Sur un dessin technique à l'échelle 1:${ech}, quelle longueur doit-on tracer ?`,
                opts, correct,
                exp: `À l'échelle 1:${ech}, on divise la longueur réelle par ${ech} : ${reelMm} / ${ech} = ${planMm} mm.`
            };
        }
        const items3 = [
            { q: "Dans un cahier des charges fonctionnel (3ème), que précise un « critère d'appréciation » ?", ans: "La grandeur mesurable permettant d'évaluer si la contrainte est respectée", wrongs: ["Le nom du vendeur en magasin", "Uniquement la couleur du logo", "Le numéro de série de l'usine"], exp: "Chaque fonction ou contrainte du cahier des charges est évaluée par des critères mesurables (masse, autonomie, coût) associés à un niveau." },
            { q: "Quelles sont les grandes étapes d'une Analyse du Cycle de Vie (ACV) d'un objet technique ?", ans: "Extraction, fabrication, transport, utilisation et fin de vie", wrongs: ["Achat, publicité et promotion", "Uniquement la fabrication en usine", "Dessin, impression et vente"], exp: "L'ACV évalue les impacts environnementaux d'un produit sur tout son cycle, de l'extraction des matières premières au recyclage ou élimination." },
            { q: "Comment appelle-t-on le procédé d'impression 3D qui dépose la matière couche par couche ?", ans: "La fabrication additive", wrongs: ["L'usinage par enlèvement de matière", "Le moulage par sable", "Le pliage à froid"], exp: "L'impression 3D est un procédé de fabrication additive : elle ajoute du matériau (comme le PLA) couche par couche à partir d'un fichier 3D." },
            { q: "Pour un algorithme de barrière automatique : « SI badge_valide ET capteur_voiture ALORS ouvrir ». Que faut-il pour qu'elle s'ouvre ?", ans: "Les deux conditions doivent être vraies en même temps", wrongs: ["Une seule des deux conditions suffit", "Aucune des deux conditions", "Uniquement que le badge soit refusé"], exp: "L'opérateur logique ET n'est vrai que lorsque les deux conditions sont simultanément vérifiées." },
        ];
        const item = items3[Math.floor(pIdx / kinds3.length) % items3.length];
        const { opts, correct } = shuffleOptions([item.ans, ...item.wrongs], 0, rng);
        return { type: 'qcm', title: 'Niveau ' + (index + 1), q: item.q, opts, correct, exp: item.exp };
    }

    /**
     * Générateur procédural pour l'Histoire strictement filtré par époque et classe (BOEN) :
     * - 6ème : Préhistoire & Antiquité (-3300 à 476)
     * - 5ème : Moyen Âge & Temps modernes (476 à 1715)
     * - 4ème : XVIIIe siècle (Lumières, Révolution, Empire) & XIXe siècle (1789 à 1905)
     * - 3ème : XXe–XXIe siècles (1914 à 1992)
     * - 2nde : Antiquité méditerranéenne → Révolution française (jusqu'à 1799)
     * - 1ère : Europe & France du XIXe siècle à 1918 (1815 à 1918)
     * - Terminale : De la crise de 1929 à nos jours.
     *
     * @param {number} index - Indice du niveau (0-based).
     * @param {string} norm - Niveau scolaire normalisé.
     * @param {number} variant - Numéro de variante.
     * @param {function(): number} rng - PRNG déterministe.
     * @returns {Object} Leçon QCM d'histoire.
     */
    function generateHistoryLesson(index, norm, variant, rng) {
        const eventsByGrade = {
            '6eme': [
                { event: "l'apparition des premiers systèmes d'écriture en Mésopotamie", year: -3300, era: "Orient ancien" },
                { event: "la fondation légendaire de la ville de Rome", year: -753, era: "Rome antique" },
                { event: "l'instauration de la démocratie à Athènes par Clisthène", year: -508, era: "Grèce antique" },
                { event: "la bataille de Marathon (victoire athénienne face aux Perses)", year: -490, era: "Grèce antique" },
                { event: "la conquête de la Gaule et la bataille d'Alésia (César et Vercingétorix)", year: -52, era: "Rome antique" },
                { event: "le début du principat d'Auguste, premier empereur romain", year: -27, era: "Empire romain" },
                { event: "l'édit de Caracalla accordant la citoyenneté romaine aux hommes libres de l'Empire", year: 212, era: "Empire romain" },
                { event: "l'édit de Milan autorisant la liberté de culte pour les chrétiens", year: 313, era: "Empire romain" },
                { event: "la chute de l'Empire romain d'Occident", year: 476, era: "Fin de l'Antiquité" },
            ],
            '5eme': [
                { event: "le début de l'Hégire (calendrier musulman)", year: 622, era: "Monde musulman" },
                { event: "le couronnement de Charlemagne comme empereur à Rome", year: 800, era: "Empire carolingien" },
                { event: "le sacre d'Hugues Capet, roi des Francs", year: 987, era: "Royaume capétien" },
                { event: "la victoire de Philippe Auguste à la bataille de Bouvines", year: 1214, era: "Moyen Âge" },
                { event: "la délivrance d'Orléans par Jeanne d'Arc pendant la guerre de Cent Ans", year: 1429, era: "Fin du Moyen Âge" },
                { event: "la prise de Constantinople par les Ottomans", year: 1453, era: "Fin du Moyen Âge" },
                { event: "l'arrivée de Christophe Colomb aux Caraïbes", year: 1492, era: "Grandes Découvertes" },
                { event: "la bataille de Marignan remportée par François Ier", year: 1515, era: "Renaissance" },
                { event: "la signature de l'Édit de Nantes par Henri IV", year: 1598, era: "Guerres de religion" },
                { event: "le début du règne personnel de Louis XIV", year: 1661, era: "Monarchie absolue" },
            ],
            '4eme': [
                { event: "la publication du premier volume de l'Encyclopédie de Diderot et d'Alembert", year: 1751, era: "Siècle des Lumières" },
                { event: "la prise de la Bastille et la Déclaration des droits de l'homme et du citoyen", year: 1789, era: "Révolution française" },
                { event: "la proclamation de la Ire République française", year: 1792, era: "Révolution française" },
                { event: "l'exécution de Louis XVI sur la guillotine", year: 1793, era: "Révolution française" },
                { event: "le sacre de Napoléon Ier empereur des Français", year: 1804, era: "Premier Empire" },
                { event: "l'abolition définitive de l'esclavage en France par Victor Schœlcher", year: 1848, era: "IIe République" },
                { event: "la proclamation de la IIIe République française", year: 1870, era: "IIIe République" },
                { event: "les lois Jules Ferry rendant l'école primaire gratuite, laïque et obligatoire", year: 1882, era: "IIIe République" },
                { event: "la loi de séparation des Églises et de l'État en France", year: 1905, era: "IIIe République" },
            ],
            '3eme': [
                { event: "le début de la Première Guerre mondiale", year: 1914, era: "Première Guerre mondiale" },
                { event: "la bataille de Verdun", year: 1916, era: "Première Guerre mondiale" },
                { event: "l'armistice mettant fin aux combats de la Première Guerre mondiale", year: 1918, era: "Première Guerre mondiale" },
                { event: "l'arrivée au pouvoir du Front populaire en France (congés payés)", year: 1936, era: "Entre-deux-guerres" },
                { event: "l'appel du 18 juin lancé depuis Londres par le général de Gaulle", year: 1940, era: "Seconde Guerre mondiale" },
                { event: "le débarquement allié en Normandie et le droit de vote des femmes en France", year: 1944, era: "Seconde Guerre mondiale" },
                { event: "la signature du traité de Rome créant la CEE", year: 1957, era: "Construction européenne" },
                { event: "la proclamation de la Ve République française", year: 1958, era: "Ve République" },
                { event: "les accords d'Évian marquant l'indépendance de l'Algérie", year: 1962, era: "Décolonisation" },
                { event: "la chute du mur de Berlin", year: 1989, era: "Fin de la Guerre froide" },
                { event: "la signature du traité de Maastricht fondant l'Union européenne", year: 1992, era: "Construction européenne" },
            ],
            '2nde': [
                { event: "l'instauration de la démocratie athénienne par Clisthène", year: -508, era: "Méditerranée antique" },
                { event: "le début du principat d'Auguste à Rome", year: -27, era: "Méditerranée antique" },
                { event: "la prise de Constantinople par les Ottomans", year: 1453, era: "Ouverture atlantique" },
                { event: "l'arrivée de Christophe Colomb aux Caraïbes", year: 1492, era: "Grandes Découvertes" },
                { event: "la publication des 95 thèses de Martin Luther à Wittenberg", year: 1517, era: "Réforme protestante" },
                { event: "la signature de l'Édit de Nantes par Henri IV", year: 1598, era: "État moderne" },
                { event: "le Bill of Rights limitant le pouvoir royal en Angleterre", year: 1689, era: "Modèle britannique" },
                { event: "la Déclaration d'indépendance des États-Unis", year: 1776, era: "Révolution américaine" },
                { event: "la prise de la Bastille et l'adoption de la DDHC", year: 1789, era: "Révolution française" },
            ],
            '1ere': [
                { event: "le Congrès de Vienne redessinant la carte de l'Europe", year: 1815, era: "Europe du XIXe siècle" },
                { event: "le « Printemps des peuples » et l'abolition de l'esclavage en France", year: 1848, era: "Révolutions de 1848" },
                { event: "le coup d'État de Louis-Napoléon Bonaparte (prélude au Second Empire)", year: 1851, era: "Second Empire" },
                { event: "la Commune de Paris et la proclamation de l'Empire allemand", year: 1871, era: "IIIe République" },
                { event: "les lois Jules Ferry sur l'école laïque et obligatoire", year: 1882, era: "Projet républicain" },
                { event: "la conférence de Berlin sur le partage colonial de l'Afrique", year: 1885, era: "Colonisation" },
                { event: "la publication de « J'accuse… ! » par Émile Zola (affaire Dreyfus)", year: 1898, era: "IIIe République" },
                { event: "la loi de séparation des Églises et de l'État", year: 1905, era: "IIIe République" },
                { event: "le déclenchement de la Première Guerre mondiale", year: 1914, era: "Grande Guerre" },
                { event: "l'armistice de la Première Guerre mondiale", year: 1918, era: "Grande Guerre" },
            ],
            terminale: [
                { event: "le krach boursier de Wall Street déclenchant la Grande Dépression", year: 1929, era: "Crise des années 1930" },
                { event: "la nomination d'Adolf Hitler comme chancelier en Allemagne", year: 1933, era: "Régimes totalitaires" },
                { event: "l'adoption de la Déclaration universelle des droits de l'homme (ONU)", year: 1948, era: "Après-guerre" },
                { event: "la conférence de Bandung réunissant les pays nouvellement indépendants", year: 1955, era: "Décolonisation" },
                { event: "la signature du traité de Rome instituant la CEE", year: 1957, era: "Construction européenne" },
                { event: "la naissance de la Ve République française", year: 1958, era: "France depuis 1945" },
                { event: "la crise des missiles de Cuba et les accords d'Évian", year: 1962, era: "Monde bipolaire" },
                { event: "le premier choc pétrolier mettant fin aux Trente Glorieuses", year: 1973, era: "Tournant des années 1970" },
                { event: "la chute du mur de Berlin", year: 1989, era: "Fin de la Guerre froide" },
                { event: "la dissolution officielle de l'URSS", year: 1991, era: "Fin de la Guerre froide" },
            ],
        };
        const events = eventsByGrade[norm] || eventsByGrade['3eme'];
        const deck = seededShuffle(events, 'hist-deck:' + norm + ':v' + variant);
        const item = deck[(Math.floor(index / 2) + variant * 7) % deck.length];
        const y = item.year;
        const fmtYear = (n) => n < 0 ? `${Math.abs(n)} av. J.-C.` : `${n}`;
        let offsets;
        if (y < -500) offsets = [-300, 300, -600, 600];
        else if (y < 0) offsets = [-25, 20, -50, 35];
        else if (y < 1500) offsets = [-35, 35, -70, 70];
        else if (y < 1900) offsets = [-12, 12, -25, 25];
        else offsets = [-6, 6, -14, -22, 10];

        const rawWrongs = offsets
            .map(d => y + d)
            .filter(n => n !== y && n !== 0 && n <= 2024)
            .map(fmtYear);
        const correctStr = fmtYear(y);
        const wrongs = uniqueStringWrongs(correctStr, rawWrongs, [fmtYear(y - 10), fmtYear(y - 20), fmtYear(y - 30)]);
        const { opts, correct: cIdx } = shuffleOptions([correctStr, ...wrongs], 0, rng);
        return {
            type: 'qcm',
            title: 'Niveau ' + (index + 1),
            q: `En quelle année s'est déroulé cet événement historique : ${item.event} ?`,
            opts,
            correct: cIdx,
            exp: `Cet événement majeur (${item.era}) a eu lieu en ${correctStr}.`
        };
    }

    /**
     * Générateur procédural pour NSI & Numérique (Lycée) : conversions binaire ↔ décimal,
     * hexadécimal → décimal, indexation de listes Python et capacité de codage (2^n).
     *
     * @param {number} index - Indice du niveau (0-based).
     * @param {string} norm - Niveau scolaire normalisé.
     * @param {number} variant - Numéro de variante.
     * @param {function(): number} rng - PRNG déterministe.
     * @returns {Object} Leçon QCM de NSI.
     */
    function generateNsiLesson(index, norm, variant, rng) {
        const kinds = ['bin2dec', 'dec2bin', 'hex2dec', 'python_list', 'bytes'];
        const kind = kinds[(index + variant) % kinds.length];

        if (kind === 'bin2dec') {
            const val = 5 + Math.floor(rng() * 58); // 5..62
            const bin = val.toString(2).padStart(6, '0');
            const wrongs = uniqueWrongs(val, [val + 1, val - 1, val + 2, val ^ 4], false);
            const { opts, correct } = shuffleOptions([String(val), ...wrongs.map(String)], 0, rng);
            return {
                type: 'qcm',
                title: 'Niveau ' + (index + 1),
                q: `Quelle est la représentation décimale du nombre binaire ${bin}₂ ?`,
                opts,
                correct,
                exp: `En base 2, ${bin}₂ = ${val} en base 10.`
            };
        }
        if (kind === 'dec2bin') {
            const val = 6 + Math.floor(rng() * 25); // 6..30
            const bin = val.toString(2);
            const wNums = uniqueWrongs(val, [val + 1, val - 1, val + 2, val ^ 2], false);
            const wrongs = uniqueStringWrongs(bin, wNums.map(n => n.toString(2)));
            const { opts, correct } = shuffleOptions([bin, ...wrongs], 0, rng);
            return {
                type: 'qcm',
                title: 'Niveau ' + (index + 1),
                q: `Comment s'écrit l'entier décimal ${val} en base 2 (binaire) ?`,
                opts,
                correct,
                exp: `${val} en base 10 s'écrit ${bin} en binaire.`
            };
        }
        if (kind === 'hex2dec') {
            const val = 10 + Math.floor(rng() * 50); // 10..59
            const hex = val.toString(16).toUpperCase();
            const wrongs = uniqueWrongs(val, [val + 16, val - 6, val + 1, val - 1], false);
            const { opts, correct } = shuffleOptions([String(val), ...wrongs.map(String)], 0, rng);
            return {
                type: 'qcm',
                title: 'Niveau ' + (index + 1),
                q: `Quelle est la valeur en base 10 du nombre hexadécimal 0x${hex} ?`,
                opts,
                correct,
                exp: `En base 16, 0x${hex} vaut ${val} en décimal.`
            };
        }
        if (kind === 'python_list') {
            const a = 2 + Math.floor(rng() * 5);
            const b = 3 + Math.floor(rng() * 6);
            const c = 4 + Math.floor(rng() * 7);
            const d = 1 + Math.floor(rng() * 8);
            const arr = [a, b, c, d];
            const idx = Math.floor(rng() * arr.length);
            const ans = arr[idx];
            const wrongs = uniqueWrongs(ans, [arr[(idx + 1) % 4], arr[(idx + 2) % 4], ans + 1, idx], false);
            const { opts, correct } = shuffleOptions([String(ans), ...wrongs.map(String)], 0, rng);
            return {
                type: 'qcm',
                title: 'Niveau ' + (index + 1),
                q: `En Python, avec L = [${arr.join(', ')}], que renvoie l'expression L[${idx}] ?`,
                opts,
                correct,
                exp: `En Python, les indices de liste commencent à 0 : L[${idx}] = ${ans}.`
            };
        }
        const bits = [4, 5, 6, 7, 8][Math.floor(rng() * 5)];
        const count = Math.pow(2, bits);
        const wrongs = uniqueWrongs(count, [count / 2, count * 2, bits * 2, count - 1], false);
        const { opts, correct } = shuffleOptions([String(count), ...wrongs.map(String)], 0, rng);
        return {
            type: 'qcm',
            title: 'Niveau ' + (index + 1),
            q: `Combien de valeurs distinctes peut-on coder sur ${bits} bits ?`,
            opts,
            correct,
            exp: `Avec ${bits} bits, on peut coder 2^${bits} = ${count} valeurs distinctes (de 0 à ${count - 1}).`
        };
    }

    /**
     * Générateur procédural pour les SES (Lycée) : chiffre d'affaires, valeur ajoutée,
     * taux de variation et part de marché.
     *
     * @param {number} index - Indice du niveau (0-based).
     * @param {string} norm - Niveau scolaire normalisé.
     * @param {number} variant - Numéro de variante.
     * @param {function(): number} rng - PRNG déterministe.
     * @returns {Object} Leçon QCM de SES.
     */
    function generateSesLesson(index, norm, variant, rng) {
        const kinds = ['ca', 'va', 'taux_var', 'part_marche'];
        const kind = kinds[procIdx(index, variant) % kinds.length];

        if (kind === 'ca') {
            const prix = (2 + Math.floor(rng() * 8)) * 5; // 10..45 €
            const qty = (2 + Math.floor(rng() * 9)) * 10; // 20..100
            const ca = prix * qty;
            const wrongs = uniqueWrongs(ca, [ca + prix * 10, Math.max(10, ca - prix * 10), prix + qty, ca * 2], false).map(n => `${n} €`);
            const { opts, correct } = shuffleOptions([`${ca} €`, ...wrongs], 0, rng);
            return {
                type: 'qcm',
                title: 'Niveau ' + (index + 1),
                q: `Une entreprise vend ${qty} unités d'un produit au prix unitaire de ${prix} €. Quel est son chiffre d'affaires (CA) ?`,
                opts,
                correct,
                exp: `Chiffre d'affaires = Prix × Quantité = ${prix} × ${qty} = ${ca} €.`
            };
        }
        if (kind === 'va') {
            const ca = (5 + Math.floor(rng() * 10)) * 1000;
            const ci = (1 + Math.floor(rng() * 4)) * 1000;
            const va = ca - ci;
            const wrongs = uniqueWrongs(va, [ca + ci, ci, va + 1000, Math.max(500, va - 1000)], false).map(n => `${n} €`);
            const { opts, correct } = shuffleOptions([`${va} €`, ...wrongs], 0, rng);
            return {
                type: 'qcm',
                title: 'Niveau ' + (index + 1),
                q: `Une entreprise réalise ${ca} € de production avec ${ci} € de consommations intermédiaires. Quelle est sa Valeur Ajoutée (VA) ?`,
                opts,
                correct,
                exp: `Valeur Ajoutée = Production − Consommations intermédiaires = ${ca} − ${ci} = ${va} €.`
            };
        }
        if (kind === 'taux_var') {
            const vd = [40, 80, 100, 200, 400][Math.floor(rng() * 5)];
            const pct = [10, 20, 25, 40, 50][Math.floor(rng() * 5)];
            const va = vd + (vd * pct) / 100;
            const wrongs = uniqueWrongs(pct, [pct + 10, Math.max(5, pct - 10), va - vd, pct * 2], false).map(n => `+${n} %`);
            const { opts, correct } = shuffleOptions([`+${pct} %`, ...wrongs], 0, rng);
            return {
                type: 'qcm',
                title: 'Niveau ' + (index + 1),
                q: `Un indicateur économique passe de ${vd} à ${va}. Quel est son taux de variation ?`,
                opts,
                correct,
                exp: `Taux de variation = ((${va} − ${vd}) / ${vd}) × 100 = +${pct} %.`
            };
        }
        const total = [200, 400, 500, 1000][Math.floor(rng() * 4)];
        const pct = [10, 15, 20, 25, 30, 40][Math.floor(rng() * 6)];
        const sales = (total * pct) / 100;
        const wrongs = uniqueWrongs(pct, [pct + 5, Math.max(5, pct - 5), 100 - pct, pct * 2], false).map(n => `${n} %`);
        const { opts, correct } = shuffleOptions([`${pct} %`, ...wrongs], 0, rng);
        return {
            type: 'qcm',
            title: 'Niveau ' + (index + 1),
            q: `Sur un marché total de ${total} millions d'euros, une entreprise réalise ${sales} millions d'euros de ventes. Quelle est sa part de marché ?`,
            opts,
            correct,
            exp: `Part de marché = (${sales} / ${total}) × 100 = ${pct} %.`
        };
    }

    /**
     * Générateur procédural pour les SVT : physiologie humaine (organes, systèmes et rôles)
     * tirée d'un deck déterministe anti-répétition.
     *
     * @param {number} index - Indice du niveau (0-based).
     * @param {string} norm - Niveau scolaire normalisé.
     * @param {number} variant - Numéro de variante.
     * @param {function(): number} rng - PRNG déterministe.
     * @returns {Object} Leçon QCM de SVT.
     */
    function generateSvtLesson(index, norm, variant, rng) {
        if (norm === '6eme') {
            const svt6 = [
                { q: "Quels sont les besoins nutritifs d'une plante verte pour fabriquer sa matière organique ?", ans: "Eau, sels minéraux, dioxyde de carbone (CO₂) et lumière", wrongs: ["Uniquement du sucre et du dioxygène", "De la viande et de l'azote pur", "Uniquement de l'obscurité et du sable"], exp: "Les végétaux chlorophylliens produisent leur matière organique grâce à l'eau, aux sels minéraux, au CO₂ et à la lumière." },
                { q: "Quelle est l'unité de base microscopique qui compose tous les êtres vivants ?", ans: "La cellule", wrongs: ["Le caillou", "La goutte d'eau", "Le nerf"], exp: "Tous les êtres vivants (animaux, végétaux, champignons, bactéries) sont constitués d'une ou plusieurs cellules." },
                { q: "Dans un sol forestier, quel est le rôle des décomposeurs (vers de terre, champignons, bactéries) ?", ans: "Transformer la matière organique morte en matière minérale", wrongs: ["Empêcher les plantes de pousser", "Fabriquer de la lumière solaire", "Produire du plastique naturel"], exp: "Les décomposeurs recyclent les feuilles mortes et débris organiques en matière minérale réutilisable par les végétaux." },
                { q: "Quel attribut partagé caractérise tous les vertébrés dans la classification du vivant ?", ans: "Un squelette interne avec une colonne vertébrale", wrongs: ["Six pattes articulées et des antennes", "Une coquille externe calcaire", "Des feuilles vertes"], exp: "Les vertébrés (poissons, amphibiens, reptiles, oiseaux, mammifères) possèdent tous un squelette interne et une colonne vertébrale." },
                { q: "Dans une chaîne alimentaire (herbe → lapin → renard), comment appelle-t-on le premier maillon végétal ?", ans: "Un producteur primaire", wrongs: ["Un super-prédateur", "Un carnivore", "Un parasite"], exp: "Les végétaux produisent la matière organique à partir de matière minérale : ce sont les producteurs primaires." },
                { q: "Pourquoi la planète Terre permet-elle le développement de la vie ?", ans: "Elle possède de l'eau liquide, une atmosphère et une température adaptée", wrongs: ["Elle est la planète la plus proche du Soleil", "Elle ne possède aucune atmosphère", "Sa surface est entièrement gelée toute l'année"], exp: "La distance Terre-Soleil et l'atmosphère maintiennent une température moyenne d'environ 15 °C permettant l'eau à l'état liquide." },
                { q: "À quoi sert la graine produite par une plante à fleurs ?", ans: "À assurer la dispersion et la naissance d'une nouvelle plante (germination)", wrongs: ["À absorber l'eau des nuages", "À digérer les insectes", "À réchauffer le sol en hiver"], exp: "La graine contient une minuscule plantule et des réserves nutritives qui germent lorsque les conditions sont favorables." },
                { q: "Parmi ces planètes du système solaire, laquelle est une planète rocheuse (tellurique) ?", ans: "Mars", wrongs: ["Jupiter", "Saturne", "Neptune"], exp: "Les quatre planètes rocheuses (telluriques) les plus proches du Soleil sont Mercure, Vénus, la Terre et Mars." },
            ];
            const deck = seededShuffle(svt6, 'svt6-deck:v' + variant);
            const item = deck[(Math.floor(index / 2) + variant * 3) % deck.length];
            const wrongs = uniqueStringWrongs(item.ans, item.wrongs);
            const { opts, correct } = shuffleOptions([item.ans, ...wrongs], 0, rng);
            return { type: 'qcm', title: 'Niveau ' + (index + 1), q: item.q, opts, correct, exp: item.exp };
        }

        const organs5 = [
            { organ: "le cœur", system: "le système cardiovasculaire", role: "propulser le sang dans tout l'organisme", wrongs: ["digérer les aliments", "filtrer l'urine", "fabriquer les nutriments"] },
            { organ: "les poumons", system: "le système respiratoire", role: "assurer les échanges gazeux (O₂ et CO₂)", wrongs: ["broyer les aliments", "stocker l'eau potable", "pomper la bile"] },
            { organ: "l'estomac", system: "le système digestif", role: "brasser et poursuivre la digestion des aliments", wrongs: ["filtrer l'air inspiré", "pomper le sang dans les artères", "produire la sueur"] },
            { organ: "l'intestin grêle", system: "le système digestif", role: "absorber les nutriments vers le sang", wrongs: ["stocker les urines", "ventiler les alvéoles", "oxygéner le sang"] },
            { organ: "les reins", system: "le système urinaire", role: "filtrer le sang pour éliminer les déchets sous forme d'urine", wrongs: ["digérer les glucides", "ventiler la cage thoracique", "transporter le dioxygène"] },
            { organ: "la peau", system: "la barrière protectrice", role: "protéger l'organisme et réguler la température corporelle", wrongs: ["digérer l'amidon", "pomper le sang veineux", "absorber les nutriments"] },
        ];
        const organs4 = [
            ...organs5,
            { organ: "le cerveau", system: "le système nerveux central", role: "intégrer les informations et commander les mouvements", wrongs: ["sécréter l'acide gastrique", "filtrer le plasma sanguin", "stocker les urines"] },
            { organ: "la rétine", system: "le système sensoriel visuel", role: "convertir la lumière en messages nerveux transmis au cerveau", wrongs: ["sécréter les larmes", "protéger le tympan", "filtrer le sang"] },
            { organ: "le microbiote intestinal", system: "la symbiose digestive", role: "aider la digestion et protéger contre les bactéries pathogènes", wrongs: ["pomper le sang oxygéné", "transmettre la lumière au nerf optique", "fabriquer les globules rouges"] },
        ];
        const organsFull = [
            ...organs4,
            { organ: "le pancréas", system: "le système endocrinien et digestif", role: "sécréter l'insuline et des enzymes digestives", wrongs: ["purifier l'air inspiré", "coaguler le sang", "produire les globules rouges"] },
            { organ: "le foie", system: "le système digestif", role: "produire la bile et réguler le stockage du glucose", wrongs: ["ventiler le thorax", "transmettre les ondes sonores", "fabriquer les spermatozoïdes"] },
            { organ: "la moelle osseuse", system: "le système immunitaire et sanguin", role: "produire les cellules sanguines (hématies, leucocytes, plaquettes)", wrongs: ["digérer les lipides", "contrôler l'équilibre auditif", "éliminer le CO₂ expiré"] },
            { organ: "les plaquettes sanguines", system: "le système circulatoire", role: "assurer la coagulation du sang lors d'une blessure", wrongs: ["transporter le dioxygène", "produire des hormones sexuelles", "digérer l'amidon"] }
        ];
        const organs = norm === '5eme' ? organs5 : (norm === '4eme' ? organs4 : organsFull);
        const deck = seededShuffle(organs, 'svt-deck:' + norm + ':v' + variant);
        const item = deck[(Math.floor(index / 2) + variant * 5) % deck.length];
        const wrongs = uniqueStringWrongs(item.role, item.wrongs);
        const { opts, correct } = shuffleOptions([item.role, ...wrongs], 0, rng);
        return {
            type: 'qcm',
            title: 'Niveau ' + (index + 1),
            q: `Dans le corps humain, quel est le rôle principal ${deNom(item.organ)} (${item.system}) ?`,
            opts,
            correct,
            exp: `Le rôle principal ${deNom(item.organ)} est ${deInf(item.role)}.`
        };
    }

    /**
     * Générateur procédural pour l'EMC calibré par cycle :
     * - Collège : numéros d'urgence et lignes citoyennes en France (15, 17, 18, 112, 3018, 119, 114, 115, 3919, 196).
     * - Lycée : institutions de l'État de droit, autorités indépendantes et droits fondamentaux + numéros citoyens.
     *
     * @param {number} index - Indice du niveau (0-based).
     * @param {string} norm - Niveau scolaire normalisé.
     * @param {number} variant - Numéro de variante.
     * @param {function(): number} rng - PRNG déterministe.
     * @returns {Object} Leçon QCM d'EMC.
     */
    function generateEmcLesson(index, norm, variant, rng) {
        if (bandForNiveau(norm) === 'lycee' && procIdx(index, variant) % 2 === 0) {
            const inst = [
                { q: "Quelle institution vérifie la conformité des lois votées avec la Constitution de 1958 ?", ans: "Le Conseil constitutionnel", wrongs: ["La Cour des comptes", "Le Conseil économique, social et environnemental", "La Cour d'assises"], exp: "Le Conseil constitutionnel (9 membres nommés) contrôle la constitutionnalité des lois, notamment via la QPC." },
                { q: "Quelle autorité administrative indépendante veille au respect du RGPD et des données personnelles en France ?", ans: "La CNIL", wrongs: ["L'Arcom", "L'INSEE", "La Banque de France"], exp: "La CNIL (Commission nationale de l'informatique et des libertés) protège les libertés numériques des citoyens." },
                { q: "Quelle autorité constitutionnelle indépendante peut être saisie gratuitement en cas de discrimination ou de litige avec un service public ?", ans: "Le Défenseur des droits", wrongs: ["Le Premier ministre", "Le Préfet de région", "La Cour pénale internationale"], exp: "Créé en 2008, le Défenseur des droits protège les droits des usagers, des enfants et lutte contre les discriminations." },
                { q: "Quelle haute juridiction est au sommet de l'ordre administratif français ?", ans: "Le Conseil d'État", wrongs: ["La Cour de cassation", "Le Tribunal de commerce", "Le Conseil de prud'hommes"], exp: "En France, le Conseil d'État est la juridiction suprême de l'ordre administratif et conseille le Gouvernement." },
                { q: "Quelle haute juridiction est au sommet de l'ordre judiciaire (civil et pénal) en France ?", ans: "La Cour de cassation", wrongs: ["Le Conseil d'État", "Le Sénat", "La Cour des comptes"], exp: "La Cour de cassation vérifie la bonne application de la loi par les tribunaux civils et pénaux." },
                { q: "Où siège la Cour européenne des droits de l'homme (CEDH), liée au Conseil de l'Europe ?", ans: "À Strasbourg", wrongs: ["À Bruxelles", "À La Haye", "À Genève"], exp: "La CEDH siège à Strasbourg et veille au respect de la Convention européenne des droits de l'homme par 46 États." },
                { q: "Quelle autorité indépendante régule la communication audiovisuelle et numérique (télévision, radio, plateformes) en France ?", ans: "L'Arcom", wrongs: ["La CNIL", "L'AMF", "L'ADEME"], exp: "L'Arcom (issue de la fusion du CSA et d'Hadopi en 2022) veille au pluralisme des médias et protège les mineurs." },
                { q: "Quel texte adopté en 2004 possède valeur constitutionnelle en France pour protéger l'environnement ?", ans: "La Charte de l'environnement", wrongs: ["Le Code du travail", "La loi de 1901 sur les associations", "Le traité de Rome"], exp: "Adossée au préambule de la Constitution en 2005, la Charte de l'environnement consacre notamment le principe de précaution." },
            ];
            const deck = seededShuffle(inst, 'emc-lycee:' + norm + ':v' + variant);
            const item = deck[(Math.floor(index / 2) + variant * 3) % deck.length];
            const wrongs = uniqueStringWrongs(item.ans, item.wrongs);
            const { opts, correct } = shuffleOptions([item.ans, ...wrongs], 0, rng);
            return { type: 'qcm', title: 'Niveau ' + (index + 1), q: item.q, opts, correct, exp: item.exp };
        }
        const items = [
            { num: "15", service: "le SAMU (urgences médicales graves)" },
            { num: "17", service: "Police Secours ou la Gendarmerie" },
            { num: "18", service: "les Sapeurs-Pompiers (incendies, secours)" },
            { num: "112", service: "le numéro d'appel d'urgence européen unique" },
            { num: "3018", service: "la ligne d'écoute gratuite contre le cyberharcèlement scolaire" },
            { num: "119", service: "le numéro national de l'Enfance en Danger" },
            { num: "114", service: "le numéro d'urgence accessible par SMS pour les personnes sourdes ou malentendantes" },
            { num: "115", service: "le SAMU social (hébergement d'urgence)" },
            { num: "3919", service: "la ligne d'écoute dédiée aux femmes victimes de violences" },
            { num: "196", service: "les secours maritimes (CROSS)" }
        ];
        const deck = seededShuffle(items, 'emc-deck:' + norm + ':v' + variant);
        const item = deck[(Math.floor(index / 2) + variant * 3) % deck.length];
        const others = seededShuffle(items.filter(x => x.num !== item.num).map(x => x.num), 'emc-w:' + index + ':' + variant);
        const wrongs = uniqueStringWrongs(item.num, others);
        const { opts, correct } = shuffleOptions([item.num, ...wrongs], 0, rng);
        return {
            type: 'qcm',
            title: 'Niveau ' + (index + 1),
            q: `En France, quel est le numéro de téléphone d'urgence à composer pour joindre ${item.service} ?`,
            opts,
            correct,
            exp: `En France, pour joindre ${item.service}, il faut composer le ${item.num}.`
        };
    }

    /**
     * Générateur procédural pour la Philosophie (Terminale) : attribution de citations
     * philosophiques majeures (Socrate à Camus) sur deck déterministe.
     *
     * @param {number} index - Indice du niveau (0-based).
     * @param {string} norm - Niveau scolaire normalisé.
     * @param {number} variant - Numéro de variante.
     * @param {function(): number} rng - PRNG déterministe.
     * @returns {Object} Leçon QCM de philosophie.
     */
    function generatePhiloLesson(index, norm, variant, rng) {
        const quotes = [
            { quote: "« Connais-toi toi-même. »", author: "Socrate", wrongs: ["Aristote", "Épicure", "Nietzsche"] },
            { quote: "« Je pense, donc je suis. » (Cogito, ergo sum)", author: "René Descartes", wrongs: ["Blaise Pascal", "David Hume", "John Locke"] },
            { quote: "« L'homme est un loup pour l'homme. »", author: "Thomas Hobbes", wrongs: ["Jean-Jacques Rousseau", "Emmanuel Kant", "Karl Marx"] },
            { quote: "« L'homme est né libre, et partout il est dans les fers. »", author: "Jean-Jacques Rousseau", wrongs: ["Voltaire", "Montesquieu", "Denis Diderot"] },
            { quote: "« Le cœur a ses raisons que la raison ne connaît point. »", author: "Blaise Pascal", wrongs: ["René Descartes", "Baruch Spinoza", "Michel de Montaigne"] },
            { quote: "« Deviens ce que tu es. »", author: "Friedrich Nietzsche", wrongs: ["Arthur Schopenhauer", "Jean-Paul Sartre", "Gilles Deleuze"] },
            { quote: "« L'existence précède l'essence. »", author: "Jean-Paul Sartre", wrongs: ["Albert Camus", "Michel Foucault", "Simone de Beauvoir"] },
            { quote: "« Mieux vaut être un Socrate insatisfait qu'un porc satisfait. »", author: "John Stuart Mill", wrongs: ["Thomas More", "Nicolas Machiavel", "Hegel"] },
            { quote: "« Sapere aude ! Aie le courage de te servir de ton propre entendement ! »", author: "Emmanuel Kant", wrongs: ["Baruch Spinoza", "Gottfried Leibniz", "Christian Wolff"] },
            { quote: "« L'homme est un animal politique. »", author: "Aristote", wrongs: ["Platon", "Épicure", "Sénèque"] },
            { quote: "« On ne naît pas femme : on le devient. »", author: "Simone de Beauvoir", wrongs: ["Hannah Arendt", "Simone Weil", "Judith Butler"] },
            { quote: "« Science sans conscience n'est que ruine de l'âme. »", author: "François Rabelais", wrongs: ["Michel de Montaigne", "René Descartes", "Francis Bacon"] },
            { quote: "« Le Moi n'est pas maître dans sa propre maison. »", author: "Sigmund Freud", wrongs: ["Carl Jung", "Henri Bergson", "Emmanuel Kant"] },
            { quote: "« Rien de grand ne s'est accompli dans le monde sans passion. »", author: "Georg Wilhelm Friedrich Hegel", wrongs: ["Arthur Schopenhauer", "Baruch Spinoza", "David Hume"] },
            { quote: "« L'obéissance à la loi qu'on s'est prescrite est liberté. »", author: "Jean-Jacques Rousseau", wrongs: ["Thomas Hobbes", "Nicolas Machiavel", "John Locke"] },
            { quote: "« Il faut imaginer Sisyphe heureux. »", author: "Albert Camus", wrongs: ["Jean-Paul Sartre", "Søren Kierkegaard", "Martin Heidegger"] }
        ];
        const deck = seededShuffle(quotes, 'philo-deck:' + norm + ':v' + variant);
        const item = deck[(Math.floor(index / 2) + variant * 5) % deck.length];
        const wrongs = uniqueStringWrongs(item.author, item.wrongs);
        const { opts, correct } = shuffleOptions([item.author, ...wrongs], 0, rng);
        return {
            type: 'qcm',
            title: 'Niveau ' + (index + 1),
            q: `À quel grand philosophe attribue-t-on la célèbre formule suivante : ${item.quote} ?`,
            opts,
            correct,
            exp: `Cette citation est ${deNom(item.author)}.`
        };
    }

    /**
     * Générateur procédural pour l'Espagnol (LV2) : alterne via `procIdx` entre
     * conjugaison au présent de l'indicatif et vocabulaire fondamental.
     *
     * @param {number} index - Indice du niveau (0-based).
     * @param {string} norm - Niveau scolaire normalisé.
     * @param {number} variant - Numéro de variante.
     * @param {function(): number} rng - PRNG déterministe.
     * @returns {Object} Leçon QCM d'espagnol.
     */
    function generateEspagnolLesson(index, norm, variant, rng) {
        if (procIdx(index, variant) % 2 === 0) {
            const verbs = [
                { inf: "hablar", fr: "parler", pres: ["hablo", "hablas", "habla", "hablamos", "habláis", "hablan"] },
                { inf: "comer", fr: "manger", pres: ["como", "comes", "come", "comemos", "coméis", "comen"] },
                { inf: "vivir", fr: "vivre", pres: ["vivo", "vives", "vive", "vivimos", "vivís", "viven"] },
                { inf: "ser", fr: "être (essence)", pres: ["soy", "eres", "es", "somos", "sois", "son"] },
                { inf: "estar", fr: "être (état/lieu)", pres: ["estoy", "estás", "está", "estamos", "estáis", "están"] },
                { inf: "tener", fr: "avoir", pres: ["tengo", "tienes", "tiene", "tenemos", "tenéis", "tienen"] },
                { inf: "ir", fr: "aller", pres: ["voy", "vas", "va", "vamos", "vais", "van"] },
                { inf: "hacer", fr: "faire", pres: ["hago", "haces", "hace", "hacemos", "hacéis", "hacen"] },
                { inf: "poder", fr: "pouvoir", pres: ["puedo", "puedes", "puede", "podemos", "podéis", "pueden"] },
                { inf: "querer", fr: "vouloir/aimer", pres: ["quiero", "quieres", "quiere", "queremos", "queréis", "quieren"] },
            ];
            const pronouns = ["yo", "tú", "él/ella", "nosotros", "vosotros", "ellos/ellas"];
            const v = verbs[(index + variant * 3 + Math.floor(rng() * verbs.length)) % verbs.length];
            const pIdx = Math.floor(rng() * pronouns.length);
            const correct = v.pres[pIdx];
            const wrongs = uniqueStringWrongs(correct, v.pres.filter((_, i) => i !== pIdx));
            const { opts, correct: cIdx } = shuffleOptions([correct, ...wrongs], 0, rng);
            return {
                type: 'qcm',
                title: 'Niveau ' + (index + 1),
                q: `En espagnol, conjugue le verbe « ${v.inf} » (${v.fr}) au présent avec « ${pronouns[pIdx]} » :`,
                opts,
                correct: cIdx,
                exp: `Au présent de l'indicatif : ${pronouns[pIdx]} ${correct}.`
            };
        }
        const vocabCollege = [
            { es: "el libro", fr: "le livre", wrongs: ["la fenêtre", "la chaise", "le crayon"] },
            { es: "la ventana", fr: "la fenêtre", wrongs: ["la porte", "le mur", "le toit"] },
            { es: "el perro", fr: "le chien", wrongs: ["le chat", "le cheval", "l'oiseau"] },
            { es: "la comida", fr: "la nourriture / le repas", wrongs: ["la boisson", "la cuisine", "la rue"] },
            { es: "el tiempo", fr: "le temps", wrongs: ["l'argent", "le vent", "la pluie"] },
            { es: "la ciudad", fr: "la ville", wrongs: ["le village", "la campagne", "la mer"] },
            { es: "el trabajo", fr: "le travail", wrongs: ["le voyage", "les vacances", "le jeu"] },
            { es: "la escuela", fr: "l'école", wrongs: ["la maison", "le magasin", "la place"] },
            { es: "el amigo", fr: "l'ami", wrongs: ["le frère", "le voisin", "le professeur"] },
            { es: "siempre", fr: "toujours", wrongs: ["jamais", "parfois", "demain"] },
            { es: "nunca", fr: "jamais", wrongs: ["toujours", "souvent", "hier"] },
            { es: "mañana", fr: "demain / le matin", wrongs: ["hier", "maintenant", "ce soir"] },
            { es: "ayer", fr: "hier", wrongs: ["demain", "aujourd'hui", "bientôt"] },
        ];
        const vocabLycee = [
            { es: "sin embargo", fr: "cependant / toutefois", wrongs: ["par conséquent", "en plus", "c'est pourquoi"] },
            { es: "por lo tanto", fr: "par conséquent / donc", wrongs: ["malgré tout", "bien que", "pendant que"] },
            { es: "aunque", fr: "bien que / même si", wrongs: ["parce que", "afin que", "depuis que"] },
            { es: "el medio ambiente", fr: "l'environnement", wrongs: ["la frontière", "la mairie", "la moitié"] },
            { es: "la empresa", fr: "l'entreprise", wrongs: ["l'emprise", "la presse", "l'emprunt"] },
            { es: "el presupuesto", fr: "le budget / le devis", wrongs: ["le prêt bancaire", "la facture", "le bénéfice"] },
            { es: "desarrollar", fr: "développer", wrongs: ["détruire", "dérouler", "décourager"] },
            { es: "lograr", fr: "réussir à / parvenir à", wrongs: ["louer", "lutter", "quitter"] },
            { es: "el desafío", fr: "le défi / l'enjeu", wrongs: ["la défaite", "le défaut", "le départ"] },
            { es: "a pesar de", fr: "malgré", wrongs: ["grâce à", "à cause de", "en faveur de"] },
        ];
        const vocab = bandForNiveau(norm) === 'lycee' ? vocabLycee : vocabCollege;
        const deck = seededShuffle(vocab, 'es-vocab:' + norm);
        const item = deck[(Math.floor(index / 2) + variant * 5) % deck.length];
        const wrongs = uniqueStringWrongs(item.fr, item.wrongs);
        const { opts, correct } = shuffleOptions([item.fr, ...wrongs], 0, rng);
        return {
            type: 'qcm',
            title: 'Niveau ' + (index + 1),
            q: `Comment traduit-on « ${item.es} » en français ?`,
            opts,
            correct,
            exp: `En espagnol, « ${item.es} » signifie « ${item.fr} ».`
        };
    }

    /**
     * Générateur procédural pour l'Allemand (LV1 / bilangue / LV2 / BTS).
     * Alterne sur 4 modes via `procIdx(index, variant) % 4` :
     * - mode 0 : conjugaison au présent (réguliers, forts, modaux)
     * - mode 1 : articles nominatifs (6e/5e) ou déclinaisons Accusatif/Datif/Génitif (4e → BTS)
     * - mode 2 : choix de l'auxiliaire du Perfekt (`haben` vs `sein`)
     * - mode 3 : lexique et connecteurs adaptés au cycle (`vocabCollege` vs `vocabLycee`)
     *
     * @param {number} index - Indice du niveau (0-based).
     * @param {string} norm - Niveau scolaire normalisé.
     * @param {number} variant - Numéro de variante.
     * @param {function(): number} rng - PRNG déterministe.
     * @returns {Object} Leçon QCM d'allemand.
     */
    function generateAllemandLesson(index, norm, variant, rng) {
        const mode = procIdx(index, variant) % 4;
        const isLycee = bandForNiveau(norm) === 'lycee';

        if (mode === 0) {
            // Conjugaison allemande au présent (verbes réguliers, irréguliers et modaux)
            const verbs = [
                { inf: "sein", fr: "être", pres: ["bin", "bist", "ist", "sind", "seid", "sind"], extra: ["seine", "war", "bist", "seid"] },
                { inf: "haben", fr: "avoir", pres: ["habe", "hast", "hat", "haben", "habt", "haben"], extra: ["habst", "hatte", "habt", "habe"] },
                { inf: "kommen", fr: "venir", pres: ["komme", "kommst", "kommt", "kommen", "kommt", "kommen"], extra: ["komm", "kam", "kommst", "komme"] },
                { inf: "lernen", fr: "apprendre", pres: ["lerne", "lernst", "lernt", "lernen", "lernt", "lernen"], extra: ["lern", "lernte", "lernst", "lerne"] },
                { inf: "sprechen", fr: "parler", pres: ["spreche", "sprichst", "spricht", "sprechen", "sprecht", "sprechen"], extra: ["sprechst", "sprecht", "spricht", "sprach"] },
                { inf: "fahren", fr: "aller en véhicule / conduire", pres: ["fahre", "fährst", "fährt", "fahren", "fahrt", "fahren"], extra: ["fahrst", "fuhr", "fährt", "fahrt"] },
                { inf: "lesen", fr: "lire", pres: ["lese", "liest", "liest", "lesen", "lest", "lesen"], extra: ["lesst", "las", "lest", "lese"] },
                { inf: "gehen", fr: "aller à pied", pres: ["gehe", "gehst", "geht", "gehen", "geht", "gehen"], extra: ["geh", "ging", "gehst", "gehe"] },
                { inf: "können", fr: "pouvoir / savoir faire", pres: ["kann", "kannst", "kann", "können", "könnt", "können"], extra: ["könne", "konnte", "kannst", "könnt"] },
                { inf: "müssen", fr: "devoir (obligation)", pres: ["muss", "musst", "muss", "müssen", "müsst", "müssen"], extra: ["müsse", "musste", "musst", "müsst"] },
                { inf: "wollen", fr: "vouloir", pres: ["will", "willst", "will", "wollen", "wollt", "wollen"], extra: ["wolle", "wollte", "willst", "wollt"] },
                { inf: "werden", fr: "devenir", pres: ["werde", "wirst", "wird", "werden", "werdet", "werden"], extra: ["werdst", "wurde", "werdet", "wirst"] },
            ];
            const pronouns = ["ich", "du", "er/sie/es", "wir", "ihr", "sie/Sie"];
            const v = verbs[(index + variant * 3 + Math.floor(rng() * verbs.length)) % verbs.length];
            const pIdx = Math.floor(rng() * pronouns.length);
            const correct = v.pres[pIdx];
            const wrongs = uniqueStringWrongs(correct, [...v.pres.filter((_, i) => i !== pIdx), ...v.extra]);
            const { opts, correct: cIdx } = shuffleOptions([correct, ...wrongs], 0, rng);
            return {
                type: 'qcm',
                title: 'Niveau ' + (index + 1),
                q: `En allemand, conjugue le verbe « ${v.inf} » (${v.fr}) au présent avec « ${pronouns[pIdx]} » :`,
                opts,
                correct: cIdx,
                exp: `Au présent de l'indicatif allemand : ${pronouns[pIdx]} ${correct}.`
            };
        }

        if (mode === 1) {
            // Articles définis (Collège 6e/5e) ou Déclinaison Accusatif/Datif en contexte (4e → BTS)
            if (norm === '6eme' || norm === '5eme') {
                const nouns = [
                    { word: "Hund", fr: "le chien", art: "der" },
                    { word: "Katze", fr: "le chat", art: "die" },
                    { word: "Haus", fr: "la maison", art: "das" },
                    { word: "Schule", fr: "l'école", art: "die" },
                    { word: "Buch", fr: "le livre", art: "das" },
                    { word: "Tisch", fr: "la table", art: "der" },
                    { word: "Stadt", fr: "la ville", art: "die" },
                    { word: "Auto", fr: "la voiture", art: "das" },
                    { word: "Bahnhof", fr: "la gare", art: "der" },
                    { word: "Wasser", fr: "l'eau", art: "das" },
                    { word: "Freund", fr: "l'ami", art: "der" },
                    { word: "Freundschaft", fr: "l'amitié", art: "die" },
                ];
                const deck = seededShuffle(nouns, 'de-art:' + norm);
                const item = deck[(Math.floor(index / 4) + variant * 5) % deck.length];
                const wrongs = uniqueStringWrongs(item.art, ["der", "die", "das", "den"]);
                const { opts, correct } = shuffleOptions([item.art, ...wrongs], 0, rng);
                return {
                    type: 'qcm',
                    title: 'Niveau ' + (index + 1),
                    q: `Quel est l'article défini au nominatif singulier devant « ${item.word} » (${item.fr}) en allemand ?`,
                    opts,
                    correct,
                    exp: `En allemand, on dit « ${item.art} ${item.word} » (${item.fr}).`
                };
            }
            const allCases = [
                { phrase: "Ich sehe ___ Hund. (der Hund — COD)", ans: "den", wrongs: ["der", "dem", "das"], exp: "Après « sehen », le COD est à l'accusatif : der → den." },
                { phrase: "Sie kauft ___ neuen Computer. (der Computer — COD)", ans: "den", wrongs: ["der", "dem", "des"], exp: "« Kaufen » appelle l'accusatif : masculin singulier → den." },
                { phrase: "Ich helfe ___ Freund. (der Freund — Datif)", ans: "dem", wrongs: ["den", "der", "das"], exp: "Le verbe « helfen » régit toujours le datif : der → dem." },
                { phrase: "Wir fahren mit ___ Zug. (der Zug — après mit)", ans: "dem", wrongs: ["den", "der", "des"], exp: "La préposition « mit » est toujours suivie du datif : der → dem." },
                { phrase: "Das Buch liegt auf ___ Tisch. (der Tisch — lieu fixe, Wo?)", ans: "dem", wrongs: ["den", "der", "das"], exp: "« Liegen » indique un lieu fixe (Wo ?) → Datif : der → dem." },
                { phrase: "Ich lege das Buch auf ___ Tisch. (der Tisch — mouvement, Wohin?)", ans: "den", wrongs: ["dem", "der", "das"], exp: "« Legen » indique un déplacement (Wohin ?) → Accusatif : der → den." },
                { phrase: "Er spricht mit ___ Lehrerin. (die Lehrerin — après mit)", ans: "der", wrongs: ["die", "dem", "den"], exp: "Au datif féminin singulier, l'article « die » devient « der »." },
                { phrase: "Sie kommt aus ___ Schweiz. (die Schweiz — après aus)", ans: "der", wrongs: ["die", "dem", "das"], exp: "« Aus » régit toujours le datif : féminin die → der." },
                { phrase: "Für ___ Projekt brauchen wir mehr Zeit. (das Projekt — après für)", ans: "das", wrongs: ["dem", "den", "der"], exp: "« Für » régit toujours l'accusatif : neutre das reste das." },
            ];
            const cases = isLycee
                ? [...allCases, { phrase: "Das Auto ___ Vaters steht vor dem Haus. (der Vater — Génitif)", ans: "des", wrongs: ["der", "dem", "den"], exp: "Au génitif masculin singulier, « der » devient « des » (+ -s/-es au nom)." }]
                : allCases;
            const deck = seededShuffle(cases, 'de-cases:' + norm);
            const item = deck[(Math.floor(index / 4) + variant * 3) % deck.length];
            const wrongs = uniqueStringWrongs(item.ans, item.wrongs, ["der", "die", "das", "den", "dem", "des"]);
            const { opts, correct } = shuffleOptions([item.ans, ...wrongs], 0, rng);
            return {
                type: 'qcm',
                title: 'Niveau ' + (index + 1),
                q: `Complète la déclinaison allemande : « ${item.phrase} »`,
                opts,
                correct,
                exp: item.exp
            };
        }

        if (mode === 2) {
            if (norm === '6eme') {
                // En 6ème : bases du quotidien (salutations, nombres, jours, présentations — pas de Perfekt)
                const base6 = [
                    { q: "En allemand (6ème), comment dit-on « Bonsoir » ?", ans: "Guten Abend", wrongs: ["Guten Morgen", "Gute Nacht", "Auf Wiedersehen"], exp: "En allemand, « Guten Abend » signifie « Bonsoir » (et « Guten Morgen » = bonjour le matin)." },
                    { q: "En allemand, quel nombre correspond à « fünfzehn » ?", ans: "15", wrongs: ["5", "50", "14"], exp: "« Fünf » = 5 et « zehn » = 10, donc « fünfzehn » = 15." },
                    { q: "En allemand, quel jour de la semaine est « Mittwoch » ?", ans: "mercredi", wrongs: ["lundi", "mardi", "jeudi"], exp: "« Mittwoch » (milieu de la semaine) signifie « mercredi »." },
                    { q: "Comment répond-on « Je m'appelle Anna » en allemand ?", ans: "Ich heiße Anna", wrongs: ["Ich wohne Anna", "Ich gehe Anna", "Ich habe Anna"], exp: "Pour donner son prénom en allemand, on utilise le verbe « heißen » : Ich heiße Anna." },
                    { q: "Quelle couleur allemande signifie « bleu » ?", ans: "blau", wrongs: ["rot", "grün", "gelb"], exp: "« Blau » = bleu, « rot » = rouge, « grün » = vert, « gelb » = jaune." },
                    { q: "Comment dit-on « Au revoir » de manière formelle en allemand ?", ans: "Auf Wiedersehen", wrongs: ["Guten Tag", "Bitte schön", "Entschuldigung"], exp: "« Auf Wiedersehen » est la formule standard pour dire « Au revoir »." },
                    { q: "Que signifie le mot interrogatif allemand « Wo? » ?", ans: "Où ? (lieu fixe)", wrongs: ["Quand ?", "Qui ?", "Pourquoi ?"], exp: "« Wo? » demande le lieu où l'on se trouve (ex : Wo wohnst du ? = Où habites-tu ?)." },
                    { q: "Quel est le nombre « zwanzig » en allemand ?", ans: "20", wrongs: ["12", "2", "30"], exp: "« Zwanzig » signifie 20 (et « zwölf » signifie 12)." },
                ];
                const deck = seededShuffle(base6, 'de-6e:' + variant);
                const item = deck[(Math.floor(index / 4) + variant * 3) % deck.length];
                const wrongs = uniqueStringWrongs(item.ans, item.wrongs);
                const { opts, correct } = shuffleOptions([item.ans, ...wrongs], 0, rng);
                return { type: 'qcm', title: 'Niveau ' + (index + 1), q: item.q, opts, correct, exp: item.exp };
            }
            // Auxiliaire du Perfekt (haben / sein) — à partir de la 5ème
            const perfektItems = [
                { subj: "Ich", part: "nach Berlin gefahren", aux: "bin", wrongs: ["habe", "ist", "hat"], exp: "« Fahren » exprime un déplacement (changement de lieu) → auxiliaire sein : ich bin gefahren." },
                { subj: "Er", part: "ein interessantes Buch gelesen", aux: "hat", wrongs: ["ist", "habe", "bin"], exp: "« Lesen » est transitif → auxiliaire haben : er hat gelesen." },
                { subj: "Wir", part: "gestern ins Kino gegangen", aux: "sind", wrongs: ["haben", "seid", "hat"], exp: "« Gehen » indique un mouvement → auxiliaire sein : wir sind gegangen." },
                { subj: "Du", part: "die ganze Nacht geschlafen", aux: "hast", wrongs: ["bist", "hat", "habe"], exp: "« Schlafen » se conjugue avec haben au Perfekt : du hast geschlafen." },
                { subj: "Sie (elle)", part: "zu Hause geblieben", aux: "ist", wrongs: ["hat", "sind", "bin"], exp: "« Bleiben » (rester) est une exception majeure qui se conjugue toujours avec sein : sie ist geblieben." },
                { subj: "Ihr", part: "viel Deutsch gesprochen", aux: "habt", wrongs: ["seid", "haben", "sind"], exp: "« Sprechen » se conjugue avec haben : ihr habt gesprochen." },
                { subj: "Ich", part: "um 7 Uhr aufgewacht", aux: "bin", wrongs: ["habe", "ist", "bist"], exp: "« Aufwachen » (se réveiller) marque un changement d'état → auxiliaire sein : ich bin aufgewacht." },
                { subj: "Wir", part: "eine E-Mail geschrieben", aux: "haben", wrongs: ["sind", "habt", "hat"], exp: "« Schreiben » est un verbe transitif → auxiliaire haben : wir haben geschrieben." },
                { subj: "Du", part: "nach München geflogen", aux: "bist", wrongs: ["hast", "ist", "bin"], exp: "« Fliegen » exprime un déplacement → auxiliaire sein : du bist geflogen." },
                { subj: "Das Wetter", part: "schnell besser geworden", aux: "ist", wrongs: ["hat", "wird", "war"], exp: "« Werden » (devenir) exprime un changement d'état → auxiliaire sein : es ist geworden." },
            ];
            const deck = seededShuffle(perfektItems, 'de-perfekt:' + norm);
            const item = deck[(Math.floor(index / 4) + variant * 5) % deck.length];
            const wrongs = uniqueStringWrongs(item.aux, item.wrongs);
            const { opts, correct } = shuffleOptions([item.aux, ...wrongs], 0, rng);
            return {
                type: 'qcm',
                title: 'Niveau ' + (index + 1),
                q: `Choisis l'auxiliaire correct au Perfekt : « ${item.subj} ___ ${item.part}. »`,
                opts,
                correct,
                exp: item.exp
            };
        }

        // Mode 3 : Vocabulaire & connecteurs (adapté Collège vs Lycée/BTS)
        const vocabCollege = [
            { de: "das Haus", fr: "la maison", wrongs: ["l'école", "le jardin", "la rue"] },
            { de: "der Bahnhof", fr: "la gare", wrongs: ["l'aéroport", "le magasin", "le pont"] },
            { de: "das Fenster", fr: "la fenêtre", wrongs: ["la porte", "le mur", "le toit"] },
            { de: "immer", fr: "toujours", wrongs: ["jamais", "parfois", "demain"] },
            { de: "nie", fr: "jamais", wrongs: ["toujours", "souvent", "hier"] },
            { de: "gestern", fr: "hier", wrongs: ["demain", "aujourd'hui", "bientôt"] },
            { de: "morgen", fr: "demain", wrongs: ["hier", "maintenant", "ce soir"] },
            { de: "vielleicht", fr: "peut-être", wrongs: ["certainement", "jamais", "ensemble"] },
            { de: "die Zeit", fr: "le temps", wrongs: ["l'argent", "la pluie", "le vent"] },
            { de: "warum", fr: "pourquoi", wrongs: ["comment", "quand", "où"] },
            { de: "der Apfel", fr: "la pomme", wrongs: ["la poire", "le pain", "le fromage"] },
            { de: "die Ferien", fr: "les vacances", wrongs: ["les devoirs", "les courses", "les nouvelles"] },
        ];
        const vocabLycee = [
            { de: "das Unternehmen", fr: "l'entreprise", wrongs: ["l'entretien", "l'université", "l'équipement"] },
            { de: "die Umwelt", fr: "l'environnement", wrongs: ["l'univers", "la frontière", "la capitale"] },
            { de: "die Zukunft", fr: "l'avenir / le futur", wrongs: ["le passé", "le présent", "l'origine"] },
            { de: "die Erfahrung", fr: "l'expérience", wrongs: ["la peur", "la voiture", "le voyage"] },
            { de: "die Bewerbung", fr: "la candidature (emploi/stage)", wrongs: ["la publicité", "l'évaluation", "la facture"] },
            { de: "der Vertrag", fr: "le contrat", wrongs: ["le discours", "le retard", "le trajet"] },
            { de: "das Praktikum", fr: "le stage en entreprise", wrongs: ["la pratique sportive", "le laboratoire", "le diplôme"] },
            { de: "trotzdem", fr: "malgré tout / pourtant", wrongs: ["par conséquent", "parce que", "en outre"] },
            { de: "deshalb", fr: "c'est pourquoi / donc", wrongs: ["bien que", "cependant", "pendant que"] },
            { de: "obwohl", fr: "bien que", wrongs: ["afin que", "parce que", "depuis que"] },
            { de: "bekommen", fr: "recevoir (faux-ami)", wrongs: ["devenir", "commencer", "comprendre"] },
            { de: "die Nachhaltigkeit", fr: "la durabilité / le développement durable", wrongs: ["la rapidité", "la rentabilité", "la confidentialité"] },
        ];
        const pool = isLycee ? vocabLycee : vocabCollege;
        const deck = seededShuffle(pool, 'de-vocab:' + norm);
        const item = deck[(Math.floor(index / 4) + variant * 5) % deck.length];
        const wrongs = uniqueStringWrongs(item.fr, item.wrongs);
        const { opts, correct } = shuffleOptions([item.fr, ...wrongs], 0, rng);
        return {
            type: 'qcm',
            title: 'Niveau ' + (index + 1),
            q: `Comment traduit-on « ${item.de} » en français ?`,
            opts,
            correct,
            exp: `En allemand, « ${item.de} » signifie « ${item.fr} ».`
        };
    }

    /**
     * Générateur procédural pour Histoire des Arts & Culture : association d'œuvres
     * patrimoniales (peinture, sculpture, musique) à leurs auteurs.
     *
     * @param {number} index - Indice du niveau (0-based).
     * @param {string} norm - Niveau scolaire normalisé.
     * @param {number} variant - Numéro de variante.
     * @param {function(): number} rng - PRNG déterministe.
     * @returns {Object} Leçon QCM d'histoire des arts.
     */
    function generateArtsLesson(index, norm, variant, rng) {
        const works = [
            { work: "La Joconde", artist: "Léonard de Vinci", wrongs: ["Michel-Ange", "Raphaël", "Botticelli"] },
            { work: "Guernica (1937)", artist: "Pablo Picasso", wrongs: ["Salvador Dalí", "Joan Miró", "Henri Matisse"] },
            { work: "La Nuit étoilée", artist: "Vincent van Gogh", wrongs: ["Claude Monet", "Paul Cézanne", "Paul Gauguin"] },
            { work: "Impression, soleil levant", artist: "Claude Monet", wrongs: ["Édouard Manet", "Pierre-Auguste Renoir", "Edgar Degas"] },
            { work: "La Liberté guidant le peuple", artist: "Eugène Delacroix", wrongs: ["Théodore Géricault", "Jacques-Louis David", "Gustave Courbet"] },
            { work: "Le Penseur (sculpture)", artist: "Auguste Rodin", wrongs: ["Camille Claudel", "Donatello", "Alberto Giacometti"] },
            { work: "La Persistance de la mémoire (montres molles)", artist: "Salvador Dalí", wrongs: ["René Magritte", "Max Ernst", "Pablo Picasso"] },
            { work: "Le Cri", artist: "Edvard Munch", wrongs: ["Gustav Klimt", "Egon Schiele", "Wassily Kandinsky"] },
            { work: "La Jeune Fille à la perle", artist: "Johannes Vermeer", wrongs: ["Rembrandt", "Frans Hals", "Pierre Paul Rubens"] },
            { work: "Les Quatre Saisons (concertos)", artist: "Antonio Vivaldi", wrongs: ["Jean-Sébastien Bach", "Wolfgang Amadeus Mozart", "Ludwig van Beethoven"] },
            { work: "La Symphonie n° 9 (Hymne à la joie)", artist: "Ludwig van Beethoven", wrongs: ["Franz Schubert", "Frédéric Chopin", "Hector Berlioz"] },
            { work: "Le Radeau de la Méduse", artist: "Théodore Géricault", wrongs: ["Eugène Delacroix", "Jean-Auguste-Dominique Ingres", "Francisco de Goya"] },
            { work: "La Naissance de Vénus", artist: "Sandro Botticelli", wrongs: ["Léonard de Vinci", "Titien", "Caravage"] },
            { work: "Les Nymphéas", artist: "Claude Monet", wrongs: ["Camille Pissarro", "Alfred Sisley", "Georges Seurat"] },
        ];
        const deck = seededShuffle(works, 'arts-deck:' + norm);
        const item = deck[(Math.floor(index / 2) + variant * 5) % deck.length];
        const wrongs = uniqueStringWrongs(item.artist, item.wrongs);
        const { opts, correct } = shuffleOptions([item.artist, ...wrongs], 0, rng);
        return {
            type: 'qcm',
            title: 'Niveau ' + (index + 1),
            q: `Quel artiste célèbre est l'auteur de l'œuvre « ${item.work} » ?`,
            opts,
            correct,
            exp: `« ${item.work} » est une œuvre majeure ${deNom(item.artist)}.`
        };
    }

    /* --- 1.3 Spécialités Lycée Général & Séries Technologiques (SI, STMG, STI2D, CIEL, STL, ST2S, STD2A, STHR, STAV, S2TMD, HLP, HGGSP, LLCE) --- */

    /**
     * Générateur procédural pour Sciences de l'Ingénieur (SI) : rapport d'engrenages,
     * puissance mécanique en rotation (P = C·ω), rendement et puissance en translation (P = F·v).
     *
     * @param {number} index - Indice du niveau (0-based).
     * @param {string} norm - Niveau scolaire normalisé.
     * @param {number} variant - Numéro de variante.
     * @param {function(): number} rng - PRNG déterministe.
     * @returns {Object} Leçon QCM de sciences de l'ingénieur.
     */
    function generateSiLesson(index, norm, variant, rng) {
        const kinds = ['rapport_engrenage', 'puissance_meca', 'rendement', 'energie_meca'];
        const kind = kinds[procIdx(index, variant) % kinds.length];

        if (kind === 'rapport_engrenage') {
            const z1 = [12, 15, 20, 24, 30][Math.floor(rng() * 5)];
            const k = [2, 3, 4][Math.floor(rng() * 3)];
            const z2 = z1 * k;
            const n1 = [600, 900, 1200, 1800][Math.floor(rng() * 4)];
            const n2 = Math.round(n1 / k);
            const wrongs = uniqueWrongs(n2, [n1 * k, n2 + 100, Math.max(50, n2 - 100), n1], false).map(n => `${n} tr/min`);
            const { opts, correct } = shuffleOptions([`${n2} tr/min`, ...wrongs], 0, rng);
            return {
                type: 'qcm',
                title: 'Niveau ' + (index + 1),
                q: `Un pignon moteur de ${z1} dents tourne à ${n1} tr/min et entraîne une roue de ${z2} dents. Quelle est la vitesse de sortie N₂ ?`,
                opts,
                correct,
                exp: `Rapport de réduction r = Z₁/Z₂ = ${z1}/${z2} = 1/${k}, donc N₂ = ${n1} / ${k} = ${n2} tr/min.`
            };
        }
        if (kind === 'puissance_meca') {
            const c = 2 + Math.floor(rng() * 10); // N·m
            const w = [10, 20, 30, 50, 100][Math.floor(rng() * 5)]; // rad/s
            const p = c * w;
            const wrongs = uniqueWrongs(p, [p + w, Math.max(10, p - w), c + w, p * 2], false).map(n => `${n} W`);
            const { opts, correct } = shuffleOptions([`${p} W`, ...wrongs], 0, rng);
            return {
                type: 'qcm',
                title: 'Niveau ' + (index + 1),
                q: `Un moteur fournit un couple C = ${c} N·m à une vitesse angulaire ω = ${w} rad/s. Quelle est sa puissance mécanique P = C × ω ?`,
                opts,
                correct,
                exp: `P = C × ω = ${c} × ${w} = ${p} W.`
            };
        }
        if (kind === 'rendement') {
            const pAbs = [200, 400, 500, 1000][Math.floor(rng() * 4)];
            const eta = [60, 70, 75, 80, 85, 90][Math.floor(rng() * 6)];
            const pUtile = Math.round((pAbs * eta) / 100);
            const wrongs = uniqueWrongs(eta, [eta + 5, Math.max(10, eta - 10), 100 - eta, Math.min(99, eta + 10)], false).map(n => `${n} %`);
            const { opts, correct } = shuffleOptions([`${eta} %`, ...wrongs], 0, rng);
            return {
                type: 'qcm',
                title: 'Niveau ' + (index + 1),
                q: `Un système absorbe ${pAbs} W et restitue ${pUtile} W de puissance utile. Quel est son rendement η = P_utile / P_absorbée ?`,
                opts,
                correct,
                exp: `η = (${pUtile} / ${pAbs}) × 100 = ${eta} %.`
            };
        }
        const f = (2 + Math.floor(rng() * 9)) * 10; // N
        const v = 2 + Math.floor(rng() * 7); // m/s
        const p = f * v;
        const wrongs = uniqueWrongs(p, [p + f, Math.max(10, p - f), f + v, p * 2], false).map(n => `${n} W`);
        const { opts, correct } = shuffleOptions([`${p} W`, ...wrongs], 0, rng);
        return {
            type: 'qcm',
            title: 'Niveau ' + (index + 1),
            q: `En translation, un vérin exerce une force F = ${f} N à vitesse v = ${v} m/s. Quelle est sa puissance P = F × v ?`,
            opts,
            correct,
            exp: `P = F × v = ${f} × ${v} = ${p} W.`
        };
    }

    /**
     * Générateur procédural partagé pour MSGN et Mercatique / Gestion-Finance (STMG / BTS) :
     * TVA/TTC, marge commerciale, seuil de rentabilité en volume, taux de marque et résultat net.
     *
     * @param {number} index - Indice du niveau (0-based).
     * @param {string} norm - Niveau scolaire normalisé.
     * @param {number} variant - Numéro de variante.
     * @param {function(): number} rng - PRNG déterministe.
     * @param {string} modeTag - Étiquette de matière ('msgn' ou 'mercatique') décalant la rotation.
     * @returns {Object} Leçon QCM de gestion/mercatique.
     */
    function generateStmgCalcLesson(index, norm, variant, rng, modeTag) {
        const kinds = ['tva', 'marge', 'seuil_rentabilite', 'taux_marque', 'resultat_net'];
        const kind = kinds[(index + variant + (modeTag === 'msgn' ? 2 : 0)) % kinds.length];

        if (kind === 'tva') {
            const ht = [50, 100, 150, 200, 250, 400, 500][Math.floor(rng() * 7)];
            const taux = [10, 20][Math.floor(rng() * 2)];
            const ttc = Math.round(ht * (1 + taux / 100));
            const wrongs = uniqueWrongs(ttc, [ht + taux, Math.round(ht * (1 - taux / 100)), ttc + 20, Math.round(ht * taux / 100)], false).map(n => `${n} €`);
            const { opts, correct } = shuffleOptions([`${ttc} €`, ...wrongs], 0, rng);
            return {
                type: 'qcm',
                title: 'Niveau ' + (index + 1),
                q: `Un produit est vendu ${ht} € HT avec une TVA à ${taux} %. Quel est son prix TTC ?`,
                opts,
                correct,
                exp: `Prix TTC = HT × (1 + ${taux}/100) = ${ht} × ${(1 + taux / 100).toFixed(2)} = ${ttc} €.`
            };
        }
        if (kind === 'marge') {
            const pv = [40, 60, 80, 100, 120, 150][Math.floor(rng() * 6)];
            const pa = Math.round(pv * [0.5, 0.6, 0.7][Math.floor(rng() * 3)]);
            const marge = pv - pa;
            const wrongs = uniqueWrongs(marge, [pv + pa, marge + 10, Math.max(5, marge - 10), pa], false).map(n => `${n} €`);
            const { opts, correct } = shuffleOptions([`${marge} €`, ...wrongs], 0, rng);
            return {
                type: 'qcm',
                title: 'Niveau ' + (index + 1),
                q: `Un commerçant achète un article ${pa} € HT et le revend ${pv} € HT. Quelle est sa marge commerciale unitaire ?`,
                opts,
                correct,
                exp: `Marge commerciale = Prix de vente HT − Coût d'achat HT = ${pv} − ${pa} = ${marge} €.`
            };
        }
        if (kind === 'seuil_rentabilite') {
            const cf = [2000, 3000, 4000, 6000, 8000][Math.floor(rng() * 5)];
            const mcv = [20, 25, 40, 50][Math.floor(rng() * 4)];
            const qte = Math.round(cf / mcv);
            const wrongs = uniqueWrongs(qte, [qte + 20, Math.max(10, qte - 20), qte * 2, Math.round(qte / 2)], false).map(n => `${n} unités`);
            const { opts, correct } = shuffleOptions([`${qte} unités`, ...wrongs], 0, rng);
            return {
                type: 'qcm',
                title: 'Niveau ' + (index + 1),
                q: `Les charges fixes sont de ${cf} € et la marge sur coût variable unitaire est de ${mcv} €. Combien d'unités faut-il vendre pour atteindre le seuil de rentabilité en volume ?`,
                opts,
                correct,
                exp: `Seuil de rentabilité en volume = Charges fixes / MCV unitaire = ${cf} / ${mcv} = ${qte} unités (le point mort désigne la date d'atteinte).`
            };
        }
        if (kind === 'taux_marque') {
            const pv = [100, 200, 400][Math.floor(rng() * 3)];
            const pct = [20, 25, 30, 40, 50][Math.floor(rng() * 5)];
            const marge = Math.round((pv * pct) / 100);
            const wrongs = uniqueWrongs(pct, [pct + 10, Math.max(5, pct - 10), 100 - pct, pct * 2], false).map(n => `${n} %`);
            const { opts, correct } = shuffleOptions([`${pct} %`, ...wrongs], 0, rng);
            return {
                type: 'qcm',
                title: 'Niveau ' + (index + 1),
                q: `Pour un prix de vente HT de ${pv} € et une marge commerciale de ${marge} €, quel est le taux de marque (Marge / PV HT) ?`,
                opts,
                correct,
                exp: `Taux de marque = (${marge} / ${pv}) × 100 = ${pct} %.`
            };
        }
        const prod = (8 + Math.floor(rng() * 12)) * 1000;
        const chg = (4 + Math.floor(rng() * 4)) * 1000;
        const res = prod - chg;
        const wrongs = uniqueWrongs(res, [prod + chg, res + 1000, Math.max(500, res - 1000), chg], false).map(n => `${n} €`);
        const { opts, correct } = shuffleOptions([`${res} €`, ...wrongs], 0, rng);
        return {
            type: 'qcm',
            title: 'Niveau ' + (index + 1),
            q: `Au compte de résultat, une PME enregistre ${prod} € de produits et ${chg} € de charges. Quel est son résultat (bénéfice) ?`,
            opts,
            correct,
            exp: `Résultat = Produits − Charges = ${prod} − ${chg} = ${res} €.`
        };
    }

    /**
     * Générateur procédural pour I2D (STI2D) : production électrique en kWh, rendement
     * photovoltaïque, résistance thermique (R = e/λ) et bilan carbone CO₂.
     *
     * @param {number} index - Indice du niveau (0-based).
     * @param {string} norm - Niveau scolaire normalisé.
     * @param {number} variant - Numéro de variante.
     * @param {function(): number} rng - PRNG déterministe.
     * @returns {Object} Leçon QCM d'I2D.
     */
    function generateI2dLesson(index, norm, variant, rng) {
        const kinds = ['energie_kwh', 'rendement_pv', 'r_thermique', 'bilan_co2'];
        const kind = kinds[procIdx(index, variant) % kinds.length];

        if (kind === 'energie_kwh') {
            const pKw = [2, 3, 4, 5, 6][Math.floor(rng() * 5)];
            const h = 2 + Math.floor(rng() * 7);
            const e = pKw * h;
            const wrongs = uniqueWrongs(e, [pKw + h, e + pKw, Math.max(1, e - pKw), e * 2], false).map(n => `${n} kWh`);
            const { opts, correct } = shuffleOptions([`${e} kWh`, ...wrongs], 0, rng);
            return {
                type: 'qcm',
                title: 'Niveau ' + (index + 1),
                q: `Une installation photovoltaïque délivre une puissance moyenne de ${pKw} kW pendant ${h} heures d'ensoleillement. Quelle énergie électrique produit-elle ?`,
                opts,
                correct,
                exp: `E = P × t = ${pKw} kW × ${h} h = ${e} kWh.`
            };
        }
        if (kind === 'rendement_pv') {
            const pRec = [500, 1000, 2000][Math.floor(rng() * 3)];
            const eta = [15, 20, 25][Math.floor(rng() * 3)];
            const pElec = Math.round((pRec * eta) / 100);
            const wrongs = uniqueWrongs(pElec, [pElec + 50, Math.max(50, pElec - 50), pRec - pElec, pElec * 2], false).map(n => `${n} W`);
            const { opts, correct } = shuffleOptions([`${pElec} W`, ...wrongs], 0, rng);
            return {
                type: 'qcm',
                title: 'Niveau ' + (index + 1),
                q: `Un panneau solaire de rendement ${eta} % reçoit une puissance lumineuse de ${pRec} W. Quelle puissance électrique utile fournit-il ?`,
                opts,
                correct,
                exp: `P_utile = P_reçue × η = ${pRec} × ${eta / 100} = ${pElec} W.`
            };
        }
        if (kind === 'r_thermique') {
            const eCm = [10, 12, 16, 20][Math.floor(rng() * 4)]; // cm -> 0.10 .. 0.20 m
            const lam = 0.04; // W/(m·K) laine de verre
            const rVal = Math.round((eCm / 100) / lam * 10) / 10; // 2.5, 3, 4, 5
            const rStr = String(rVal).replace('.', ',');
            const wrongs = uniqueStringWrongs(`${rStr} m²·K/W`, [`${String(rVal * 2).replace('.', ',')} m²·K/W`, `${String(Math.max(0.5, rVal - 1)).replace('.', ',')} m²·K/W`, `${String(rVal + 1.5).replace('.', ',')} m²·K/W`]);
            const { opts, correct } = shuffleOptions([`${rStr} m²·K/W`, ...wrongs], 0, rng);
            return {
                type: 'qcm',
                title: 'Niveau ' + (index + 1),
                q: `Un isolant d'épaisseur e = ${eCm / 100} m a une conductivité thermique λ = 0,04 W/(m·K). Quelle est sa résistance thermique R = e / λ ?`,
                opts,
                correct,
                exp: `R = e / λ = ${eCm / 100} / 0,04 = ${rStr} m²·K/W.`
            };
        }
        const dist = [100, 200, 300, 500][Math.floor(rng() * 4)];
        const gKm = [100, 120, 150][Math.floor(rng() * 3)];
        const kg = Math.round((dist * gKm) / 1000);
        const wrongs = uniqueWrongs(kg, [kg + 5, Math.max(2, kg - 5), kg * 2, Math.round(kg / 2)], false).map(n => `${n} kg CO₂`);
        const { opts, correct } = shuffleOptions([`${kg} kg CO₂`, ...wrongs], 0, rng);
        return {
            type: 'qcm',
            title: 'Niveau ' + (index + 1),
            q: `Un véhicule émet ${gKm} g de CO₂ par km. Quelle masse de CO₂ (en kg) émet-il sur un trajet de ${dist} km ?`,
            opts,
            correct,
            exp: `${dist} × ${gKm} g = ${dist * gKm} g = ${kg} kg de CO₂.`
        };
    }

    /**
     * Générateur procédural pour SIN (STI2D) : résolution CAN (2^N), tension moyenne PWM,
     * temps de transfert réseau (Mo vs Mbit/s) et portes logiques booléennes.
     *
     * @param {number} index - Indice du niveau (0-based).
     * @param {string} norm - Niveau scolaire normalisé.
     * @param {number} variant - Numéro de variante.
     * @param {function(): number} rng - PRNG déterministe.
     * @returns {Object} Leçon QCM de SIN.
     */
    function generateSinLesson(index, norm, variant, rng) {
        const kinds = ['can_niveaux', 'pwm_moy', 'debit_temps', 'porte_logique'];
        const pIdx = procIdx(index, variant);
        const kind = kinds[pIdx % kinds.length];

        if (kind === 'can_niveaux') {
            const bits = [4, 6, 8, 10, 12][Math.floor(rng() * 5)];
            const levels = Math.pow(2, bits);
            const wrongs = uniqueWrongs(levels, [bits * 2, levels / 2, levels * 2, levels - 1], false);
            const { opts, correct } = shuffleOptions([String(levels), ...wrongs.map(String)], 0, rng);
            return {
                type: 'qcm',
                title: 'Niveau ' + (index + 1),
                q: `Combien de valeurs numériques distinctes un Convertisseur Analogique-Numérique (CAN) de résolution ${bits} bits peut-il coder ?`,
                opts,
                correct,
                exp: `Un CAN sur N bits code 2^N valeurs : 2^${bits} = ${levels} niveaux.`
            };
        }
        if (kind === 'pwm_moy') {
            const vcc = [5, 10, 12, 20][Math.floor(rng() * 4)];
            const alpha = [25, 50, 75][Math.floor(rng() * 3)];
            const vmoy = (vcc * alpha) / 100;
            const vStr = String(vmoy).replace('.', ',');
            const wrongs = uniqueStringWrongs(`${vStr} V`, [`${String(vcc - vmoy).replace('.', ',')} V`, `${vcc} V`, `${String(vmoy + 1).replace('.', ',')} V`, `0 V`]);
            const { opts, correct } = shuffleOptions([`${vStr} V`, ...wrongs], 0, rng);
            return {
                type: 'qcm',
                title: 'Niveau ' + (index + 1),
                q: `Un signal MLI (PWM) d'amplitude ${vcc} V possède un rapport cyclique α = ${alpha} %. Quelle est sa tension moyenne V_moy = α × V_max ?`,
                opts,
                correct,
                exp: `V_moy = ${alpha / 100} × ${vcc} = ${vStr} V.`
            };
        }
        if (kind === 'debit_temps') {
            const mo = [10, 20, 40, 50, 100][Math.floor(rng() * 5)];
            const debitMbps = [8, 16, 40, 80][Math.floor(rng() * 4)]; // Mbit/s -> debitMbps/8 Mo/s
            const moPerSec = debitMbps / 8;
            const sec = Math.round(mo / moPerSec);
            const wrongs = uniqueWrongs(sec, [sec * 2, Math.max(1, Math.round(sec / 2)), sec + 5, mo * debitMbps], false).map(n => `${n} s`);
            const { opts, correct } = shuffleOptions([`${sec} s`, ...wrongs], 0, rng);
            return {
                type: 'qcm',
                title: 'Niveau ' + (index + 1),
                q: `Combien de secondes faut-il pour transférer un fichier de ${mo} Mo avec un débit utile de ${debitMbps} Mbit/s (1 octet = 8 bits) ?`,
                opts,
                correct,
                exp: `${debitMbps} Mbit/s = ${moPerSec} Mo/s, donc t = ${mo} / ${moPerSec} = ${sec} s.`
            };
        }
        const gates = [
            { expr: "1 ET 0", res: "0", exp: "La porte ET (AND) ne vaut 1 que si toutes les entrées valent 1." },
            { expr: "1 ET 1", res: "1", exp: "1 AND 1 = 1." },
            { expr: "0 OU 1", res: "1", exp: "La porte OU (OR) vaut 1 dès qu'au moins une entrée vaut 1." },
            { expr: "0 OU 0", res: "0", exp: "0 OR 0 = 0." },
            { expr: "1 XOR 1", res: "0", exp: "Le OU exclusif (XOR) vaut 1 uniquement si les entrées sont différentes : 1 XOR 1 = 0." },
            { expr: "1 XOR 0", res: "1", exp: "Les deux entrées sont différentes, donc 1 XOR 0 = 1." },
            { expr: "NON(1)", res: "0", exp: "L'inverseur (NOT) inverse l'état logique : NON(1) = 0." },
            { expr: "NON(1 ET 1) (porte NAND)", res: "0", exp: "1 ET 1 = 1, puis NON(1) = 0." },
        ];
        const pick = gates[Math.floor(pIdx / kinds.length) % gates.length];
        const shuffled = shuffleOptions([pick.res, pick.res === '1' ? '0' : '1', 'Indéterminé', '2'], 0, rng);
        return {
            type: 'qcm',
            title: 'Niveau ' + (index + 1),
            q: `En logique booléenne, quelle est la sortie de l'opération : ${pick.expr} ?`,
            opts: shuffled.opts,
            correct: shuffled.correct,
            exp: pick.exp
        };
    }

    /**
     * Générateur procédural pour Cybersécurité (CIEL / NSI / BTS) : scénarios d'attaques
     * (SQLi, XSS, phishing, DDoS, ransomware), triade CID, hachage, MFA, RGPD/CNIL/ANSSI.
     *
     * @param {number} index - Indice du niveau (0-based).
     * @param {string} norm - Niveau scolaire normalisé.
     * @param {number} variant - Numéro de variante.
     * @param {function(): number} rng - PRNG déterministe.
     * @returns {Object} Leçon QCM de cybersécurité.
     */
    function generateCyberLesson(index, norm, variant, rng) {
        const scenarios = [
            { q: "Un attaquant injecte `' OR '1'='1` dans un formulaire de connexion pour contourner l'authentification. De quelle attaque s'agit-il ?", ans: "Injection SQL (SQLi)", wrongs: ["Attaque DDoS", "Phishing", "Man-in-the-Middle"], exp: "L'injection SQL exploite une mauvaise validation des entrées utilisateur dans une requête SQL." },
            { q: "Un pirate envoie un e-mail imitant une banque pour dérober les identifiants d'un salarié. Quelle est cette technique ?", ans: "Hameçonnage (Phishing)", wrongs: ["Ransomware", "Injection XSS", "ARP Spoofing"], exp: "Le phishing repose sur l'ingénierie sociale pour tromper la victime." },
            { q: "Un logiciel malveillant chiffre tous les fichiers d'une entreprise et réclame une rançon en cryptomonnaie. Comment l'appelle-t-on ?", ans: "Un rançongiciel (Ransomware)", wrongs: ["Un pare-feu", "Un cheval de Troie bénin", "Un VPN"], exp: "Le ransomware rend les données inaccessibles par chiffrement afin d'extorquer une rançon." },
            { q: "Des milliers de machines infectées (botnet) saturent un serveur web pour le rendre inaccessible. Quel type d'attaque est-ce ?", ans: "Déni de service distribué (DDoS)", wrongs: ["Force brute locale", "Injection XSS", "Écoute passive"], exp: "Le DDoS vise à porter atteinte à la Disponibilité d'un service." },
            { q: "Un attaquant insère du code JavaScript malveillant dans un commentaire affiché sur le navigateur des autres visiteurs. Quelle faille exploite-t-il ?", ans: "Cross-Site Scripting (XSS)", wrongs: ["Buffer Overflow", "DNS Spoofing", "SQL Injection"], exp: "La faille XSS permet d'exécuter du script arbitraire dans le navigateur d'une victime." },
            { q: "Quel pilier de la triade CID (CIA) garantit qu'une donnée n'a pas été modifiée de façon non autorisée ?", ans: "L'Intégrité", wrongs: ["La Confidentialité", "La Disponibilité", "La Portabilité"], exp: "L'intégrité (souvent vérifiée par empreinte SHA-256) assure que la donnée reste intacte." },
            { q: "Quel pilier de la triade CID (CIA) garantit que seules les personnes autorisées peuvent lire une information ?", ans: "La Confidentialité", wrongs: ["La Disponibilité", "La Traçabilité", "L'Intégrité"], exp: "La confidentialité protège contre la divulgation non autorisée (ex : via chiffrement)." },
            { q: "Quel algorithme produit une empreinte à sens unique (hachage cryptographique) sans permettre de retrouver le message d'origine ?", ans: "SHA-256", wrongs: ["AES-256", "RSA", "Base64"], exp: "SHA-256 est une fonction de hachage cryptographique ; Base64 n'est qu'un encodage, AES/RSA sont du chiffrement." },
            { q: "Quelle mesure combine un mot de passe (ce que je sais) et un code temporaire sur téléphone (ce que je possède) ?", ans: "L'authentification multifacteur (MFA / 2FA)", wrongs: ["Le chiffrement symétrique", "La segmentation VLAN", "Le NAT"], exp: "La MFA renforce considérablement la sécurité contre le vol de mot de passe." },
            { q: "Dans le cadre du RGPD, quelle autorité française contrôle la protection des données personnelles ?", ans: "La CNIL", wrongs: ["L'ANSSI", "L'ARCOM", "L'INSEE"], exp: "La CNIL (Commission Nationale de l'Informatique et des Libertés) veille au respect du RGPD." },
            { q: "En France, quelle agence nationale est l'autorité de référence en matière de sécurité des systèmes d'information ?", ans: "L'ANSSI", wrongs: ["La CNIL", "L'ARCEP", "Le CSA"], exp: "L'ANSSI (Agence Nationale de la Sécurité des Systèmes d'Information) conseille et protège l'État et les OIV." },
            { q: "Quelle règle de sauvegarde recommande 3 copies, 2 supports différents et 1 copie hors site ?", ans: "La règle 3-2-1", wrongs: ["La règle OSI", "Le modèle Zero Trust", "Le principe CIA"], exp: "La stratégie 3-2-1 protège les sauvegardes contre les pannes, incendies et ransomwares." },
        ];
        const deck = seededShuffle(scenarios, 'cyber-deck:' + norm);
        const item = deck[(Math.floor(index / 2) + variant * 5) % deck.length];
        const wrongs = uniqueStringWrongs(item.ans, item.wrongs);
        const { opts, correct } = shuffleOptions([item.ans, ...wrongs], 0, rng);
        return {
            type: 'qcm',
            title: 'Niveau ' + (index + 1),
            q: item.q,
            opts,
            correct,
            exp: item.exp
        };
    }

    /**
     * Générateur procédural pour Réseaux & Systèmes (CIEL / NSI / BTS) : ports TCP/UDP
     * standards, calcul d'hôtes et masques CIDR IPv4, couches du modèle OSI et commandes Linux.
     *
     * @param {number} index - Indice du niveau (0-based).
     * @param {string} norm - Niveau scolaire normalisé.
     * @param {number} variant - Numéro de variante.
     * @param {function(): number} rng - PRNG déterministe.
     * @returns {Object} Leçon QCM de réseaux et systèmes.
     */
    function generateReseauxLesson(index, norm, variant, rng) {
        const kinds = ['ports', 'cidr_hosts', 'osi_layers', 'linux_cmd'];
        const pIdx = procIdx(index, variant);
        const subIdx = Math.floor(pIdx / kinds.length);
        const kind = kinds[pIdx % kinds.length];

        if (kind === 'ports') {
            const ports = [
                { proto: "HTTP (web non chiffré)", port: "80" },
                { proto: "HTTPS (web chiffré TLS)", port: "443" },
                { proto: "SSH (administration distante sécurisée)", port: "22" },
                { proto: "DNS (résolution de noms de domaine)", port: "53" },
                { proto: "FTP (contrôle transfert de fichiers)", port: "21" },
                { proto: "SMTP (envoi de courrier électronique)", port: "25" },
                { proto: "DHCP serveur (attribution d'IP)", port: "67" },
                { proto: "RDP (Bureau à distance Windows)", port: "3389" },
                { proto: "IMAP (réception d'e-mails synchronisée)", port: "143" },
                { proto: "SNMP (supervision réseau)", port: "161" },
            ];
            const deck = seededShuffle(ports, 'net-ports:' + norm);
            const item = deck[(Math.floor(index / 2) + variant * 3) % deck.length];
            const others = seededShuffle(ports.filter(p => p.port !== item.port).map(p => p.port), 'net-p-w:' + index + ':' + variant);
            const wrongs = uniqueStringWrongs(item.port, others);
            const { opts, correct } = shuffleOptions([item.port, ...wrongs], 0, rng);
            return {
                type: 'qcm',
                title: 'Niveau ' + (index + 1),
                q: `Quel est le numéro de port TCP/UDP standard utilisé par le protocole ${item.proto} ?`,
                opts,
                correct,
                exp: `Le port standard du protocole ${item.proto} est le port ${item.port}.`
            };
        }
        if (kind === 'cidr_hosts') {
            const masks = [
                { cidr: "/24", mask: "255.255.255.0", hosts: 254 },
                { cidr: "/25", mask: "255.255.255.128", hosts: 126 },
                { cidr: "/26", mask: "255.255.255.192", hosts: 62 },
                { cidr: "/27", mask: "255.255.255.224", hosts: 30 },
                { cidr: "/28", mask: "255.255.255.240", hosts: 14 },
                { cidr: "/29", mask: "255.255.255.248", hosts: 6 },
                { cidr: "/30", mask: "255.255.255.252", hosts: 2 },
            ];
            const item = masks[subIdx % masks.length];
            if (subIdx % 2 === 0) {
                const wrongs = uniqueWrongs(item.hosts, [item.hosts + 2, Math.max(1, item.hosts - 2), item.hosts * 2, Math.max(1, Math.floor(item.hosts / 2))], false);
                const { opts, correct } = shuffleOptions([String(item.hosts), ...wrongs.map(String)], 0, rng);
                return {
                    type: 'qcm',
                    title: 'Niveau ' + (index + 1),
                    q: `Dans un sous-réseau IPv4 en notation CIDR ${item.cidr}, combien d'adresses IP d'hôtes utilisables sont disponibles (2^n − 2) ?`,
                    opts,
                    correct,
                    exp: `En ${item.cidr}, il reste ${32 - parseInt(item.cidr.slice(1), 10)} bits hôtes : 2^${32 - parseInt(item.cidr.slice(1), 10)} − 2 = ${item.hosts} hôtes utilisables.`
                };
            }
            const otherMasks = masks.filter(m => m.mask !== item.mask).map(m => m.mask);
            const wrongs = uniqueStringWrongs(item.mask, otherMasks);
            const { opts, correct } = shuffleOptions([item.mask, ...wrongs], 0, rng);
            return {
                type: 'qcm',
                title: 'Niveau ' + (index + 1),
                q: `Quel masque de sous-réseau décimal pointé correspond au préfixe CIDR ${item.cidr} ?`,
                opts,
                correct,
                exp: `Le préfixe ${item.cidr} correspond au masque ${item.mask}.`
            };
        }
        if (kind === 'osi_layers') {
            const layers = [
                { num: 1, name: "Physique (signaux, câbles, bits)" },
                { num: 2, name: "Liaison de données (trames, MAC, switch)" },
                { num: 3, name: "Réseau (paquets, IP, routage)" },
                { num: 4, name: "Transport (segments, TCP/UDP, ports)" },
                { num: 5, name: "Session (ouverture et maintien de session)" },
                { num: 6, name: "Présentation (encodage, chiffrement, compression)" },
                { num: 7, name: "Application (HTTP, DNS, SMTP, SSH)" },
            ];
            const item = layers[subIdx % layers.length];
            const others = layers.filter(l => l.num !== item.num).map(l => l.name);
            const wrongs = uniqueStringWrongs(item.name, seededShuffle(others, 'osi:' + index + ':' + variant));
            const { opts, correct } = shuffleOptions([item.name, ...wrongs], 0, rng);
            return {
                type: 'qcm',
                title: 'Niveau ' + (index + 1),
                q: `Dans le modèle OSI (7 couches), à quoi correspond la couche n° ${item.num} ?`,
                opts,
                correct,
                exp: `La couche ${item.num} du modèle OSI est la couche ${item.name}.`
            };
        }
        const cmds = [
            { cmd: "ping", desc: "tester la joignabilité d'un hôte via ICMP" },
            { cmd: "chmod", desc: "modifier les permissions (droits rwx) d'un fichier sous Linux" },
            { cmd: "ls -la", desc: "lister tous les fichiers (y compris cachés) avec leurs détails" },
            { cmd: "ip a", desc: "afficher les interfaces réseau et leurs adresses IP sous Linux" },
            { cmd: "traceroute", desc: "afficher la liste des routeurs traversés jusqu'à une destination" },
            { cmd: "grep", desc: "rechercher un motif de texte dans un fichier ou flux" },
            { cmd: "sudo", desc: "exécuter une commande avec les privilèges administrateur (root)" },
            { cmd: "ssh", desc: "ouvrir un terminal distant chiffré sur un serveur" },
        ];
        const pick = cmds[subIdx % cmds.length];
        const otherCmds = cmds.filter(c => c.cmd !== pick.cmd).map(c => c.cmd);
        const wrongs = uniqueStringWrongs(pick.cmd, seededShuffle(otherCmds, 'cmd:' + index + ':' + variant));
        const { opts, correct } = shuffleOptions([pick.cmd, ...wrongs], 0, rng);
        return {
            type: 'qcm',
            title: 'Niveau ' + (index + 1),
            q: `En administration système/réseau Linux, quelle commande permet ${deInf(pick.desc)} ?`,
            opts,
            correct,
            exp: `La commande « ${pick.cmd} » sert à ${pick.desc}.`
        };
    }

    /**
     * Générateur procédural pour Électronique & Systèmes Embarqués (CIEL / STI2D / BTS) :
     * résistances en série et en parallèle, résistance de protection LED et pont diviseur.
     *
     * @param {number} index - Indice du niveau (0-based).
     * @param {string} norm - Niveau scolaire normalisé.
     * @param {number} variant - Numéro de variante.
     * @param {function(): number} rng - PRNG déterministe.
     * @returns {Object} Leçon QCM d'électronique.
     */
    function generateElectroniqueLesson(index, norm, variant, rng) {
        const kinds = ['res_serie', 'res_parallele', 'led_res', 'pont_diviseur'];
        const kind = kinds[procIdx(index, variant) % kinds.length];

        if (kind === 'res_serie') {
            const r1 = [100, 150, 220, 330, 470][Math.floor(rng() * 5)];
            const r2 = [100, 220, 330, 470, 680][Math.floor(rng() * 5)];
            const req = r1 + r2;
            const wrongs = uniqueWrongs(req, [Math.abs(r1 - r2) + 50, Math.round((r1 * r2) / (r1 + r2)), req + 100, Math.max(50, req - 100)], false).map(n => `${n} Ω`);
            const { opts, correct } = shuffleOptions([`${req} Ω`, ...wrongs], 0, rng);
            return {
                type: 'qcm',
                title: 'Niveau ' + (index + 1),
                q: `Deux résistances R₁ = ${r1} Ω et R₂ = ${r2} Ω sont montées en SÉRIE. Quelle est la résistance équivalente R_eq ?`,
                opts,
                correct,
                exp: `En série, les résistances s'additionnent : R_eq = ${r1} + ${r2} = ${req} Ω.`
            };
        }
        if (kind === 'res_parallele') {
            const r = [100, 200, 240, 300, 400, 600, 1000][Math.floor(rng() * 7)];
            const req = r / 2;
            const wrongs = uniqueWrongs(req, [r * 2, r, req + 50, Math.max(10, req - 50)], false).map(n => `${n} Ω`);
            const { opts, correct } = shuffleOptions([`${req} Ω`, ...wrongs], 0, rng);
            return {
                type: 'qcm',
                title: 'Niveau ' + (index + 1),
                q: `Deux résistances identiques de ${r} Ω sont montées en PARALLÈLE (dérivation). Quelle est la résistance équivalente ?`,
                opts,
                correct,
                exp: `Deux résistances identiques en parallèle divisent la valeur par 2 : ${r} / 2 = ${req} Ω.`
            };
        }
        if (kind === 'led_res') {
            const vcc = [5, 9, 12][Math.floor(rng() * 3)];
            const vled = 2; // V
            const iMa = [10, 20][Math.floor(rng() * 2)]; // mA
            const rVal = Math.round(((vcc - vled) * 1000) / iMa);
            const wrongs = uniqueWrongs(rVal, [Math.round((vcc * 1000) / iMa), rVal + 100, Math.max(50, rVal - 100), rVal * 2], false).map(n => `${n} Ω`);
            const { opts, correct } = shuffleOptions([`${rVal} Ω`, ...wrongs], 0, rng);
            return {
                type: 'qcm',
                title: 'Niveau ' + (index + 1),
                q: `On alimente une LED (tension de seuil V_LED = ${vled} V, courant I = ${iMa} mA) sous V_CC = ${vcc} V. Quelle résistance de protection R = (V_CC − V_LED) / I faut-il ?`,
                opts,
                correct,
                exp: `R = (${vcc} − ${vled}) / ${(iMa / 1000)} = ${rVal} Ω.`
            };
        }
        const vin = [6, 10, 12, 16, 20][Math.floor(rng() * 5)];
        const vout = vin / 2;
        const wrongs = uniqueWrongs(vout, [vin, vout + 2, Math.max(1, vout - 2), vin * 2], false).map(n => `${n} V`);
        const { opts, correct } = shuffleOptions([`${vout} V`, ...wrongs], 0, rng);
        return {
            type: 'qcm',
            title: 'Niveau ' + (index + 1),
            q: `Un pont diviseur de tension est composé de deux résistances égales (R₁ = R₂ = 1 kΩ) alimentées par V_in = ${vin} V. Que vaut la tension de sortie V_out ?`,
            opts,
            correct,
            exp: `V_out = V_in × R₂ / (R₁ + R₂) = ${vin} × 1/2 = ${vout} V.`
        };
    }

    /**
     * Générateur procédural pour Biotechnologies & Labo (STL / ASSP) : facteur de dilution,
     * grossissement au microscope optique, amplification PCR (2^n) et concentration massique.
     *
     * @param {number} index - Indice du niveau (0-based).
     * @param {string} norm - Niveau scolaire normalisé.
     * @param {number} variant - Numéro de variante.
     * @param {function(): number} rng - PRNG déterministe.
     * @returns {Object} Leçon QCM de biotechnologies.
     */
    function generateBiotechLesson(index, norm, variant, rng) {
        const kinds = ['dilution', 'microscope', 'pcr_cycles', 'concentration'];
        const kind = kinds[procIdx(index, variant) % kinds.length];

        if (kind === 'dilution') {
            const c1 = [20, 40, 60, 80, 100][Math.floor(rng() * 5)];
            const f = [2, 4, 5, 10][Math.floor(rng() * 4)];
            const c2 = c1 / f;
            const wrongs = uniqueWrongs(c2, [c1 * f, c2 + 5, Math.max(1, c2 - 2), c1 - f], false).map(n => `${n} g/L`);
            const { opts, correct } = shuffleOptions([`${c2} g/L`, ...wrongs], 0, rng);
            return {
                type: 'qcm',
                title: 'Niveau ' + (index + 1),
                q: `On dilue d'un facteur ${f} une solution mère de concentration ${c1} g/L. Quelle est la concentration de la solution fille ?`,
                opts,
                correct,
                exp: `La dilution divise la concentration par le facteur de dilution : ${c1} / ${f} = ${c2} g/L.`
            };
        }
        if (kind === 'microscope') {
            const oc = [10, 15][Math.floor(rng() * 2)];
            const obj = [4, 10, 40, 100][Math.floor(rng() * 4)];
            const gross = oc * obj;
            const wrongs = uniqueWrongs(gross, [oc + obj, gross * 2, Math.max(10, Math.round(gross / 2)), gross + 100], false).map(n => `×${n}`);
            const { opts, correct } = shuffleOptions([`×${gross}`, ...wrongs], 0, rng);
            return {
                type: 'qcm',
                title: 'Niveau ' + (index + 1),
                q: `Au microscope optique, on utilise un oculaire ×${oc} avec un objectif ×${obj}. Quel est le grossissement total ?`,
                opts,
                correct,
                exp: `Grossissement total = Oculaire × Objectif = ${oc} × ${obj} = ×${gross}.`
            };
        }
        if (kind === 'pcr_cycles') {
            const cycles = [3, 4, 5, 6, 7][Math.floor(rng() * 5)];
            const copies = Math.pow(2, cycles);
            const wrongs = uniqueWrongs(copies, [cycles * 2, copies / 2, copies * 2, copies + 4], false).map(n => `${n} copies`);
            const { opts, correct } = shuffleOptions([`${copies} copies`, ...wrongs], 0, rng);
            return {
                type: 'qcm',
                title: 'Niveau ' + (index + 1),
                q: `À partir d'une seule molécule d'ADN double brin, combien obtient-on théoriquement de copies après ${cycles} cycles de PCR (amplification 2ⁿ) ?`,
                opts,
                correct,
                exp: `Chaque cycle de PCR double le nombre de copies : 2^${cycles} = ${copies} copies.`
            };
        }
        const m = [5, 10, 15, 20, 30][Math.floor(rng() * 5)];
        const vMl = [250, 500, 1000][Math.floor(rng() * 3)];
        const cm = (m * 1000) / vMl;
        const wrongs = uniqueWrongs(cm, [cm * 2, Math.max(1, Math.round(cm / 2)), m + vMl, cm + 10], false).map(n => `${n} g/L`);
        const { opts, correct } = shuffleOptions([`${cm} g/L`, ...wrongs], 0, rng);
        return {
            type: 'qcm',
            title: 'Niveau ' + (index + 1),
            q: `On dissout ${m} g de soluté dans ${vMl} mL d'eau distillée. Quelle est la concentration massique C_m = m / V (en g/L) ?`,
            opts,
            correct,
            exp: `${vMl} mL = ${vMl / 1000} L, donc C_m = ${m} / ${vMl / 1000} = ${cm} g/L.`
        };
    }

    /**
     * Générateur procédural pour Design & Arts Appliqués (STD2A) : échelles architecturales,
     * couleurs complémentaires (cercle d'Itten), formats ISO 216 (A1–A5) et résolution DPI.
     *
     * @param {number} index - Indice du niveau (0-based).
     * @param {string} norm - Niveau scolaire normalisé.
     * @param {number} variant - Numéro de variante.
     * @param {function(): number} rng - PRNG déterministe.
     * @returns {Object} Leçon QCM de design.
     */
    function generateDesignLesson(index, norm, variant, rng) {
        const kinds = ['echelle', 'complementaire', 'format_a', 'ergonomie'];
        const pIdx = procIdx(index, variant);
        const subIdx = Math.floor(pIdx / kinds.length);
        const kind = kinds[pIdx % kinds.length];

        if (kind === 'echelle') {
            const realCm = [100, 200, 250, 400, 500][Math.floor(rng() * 5)];
            const denom = [10, 20, 50][Math.floor(rng() * 3)];
            const planCm = realCm / denom;
            const pStr = String(planCm).replace('.', ',');
            const wrongs = uniqueStringWrongs(`${pStr} cm`, [`${realCm} cm`, `${String(planCm * 2).replace('.', ',')} cm`, `${String(planCm + 5).replace('.', ',')} cm`, `${denom} cm`]);
            const { opts, correct } = shuffleOptions([`${pStr} cm`, ...wrongs], 0, rng);
            return {
                type: 'qcm',
                title: 'Niveau ' + (index + 1),
                q: `Sur un plan d'architecture à l'échelle 1:${denom}, quelle longueur représente un mur réel de ${realCm} cm (${realCm / 100} m) ?`,
                opts,
                correct,
                exp: `À l'échelle 1:${denom}, on divise par ${denom} : ${realCm} / ${denom} = ${pStr} cm.`
            };
        }
        if (kind === 'complementaire') {
            const pairs = [
                { a: 'Rouge', b: 'Vert' },
                { a: 'Bleu', b: 'Orange' },
                { a: 'Jaune', b: 'Violet' },
                { a: 'Rouge-orangé', b: 'Bleu-vert' },
                { a: 'Jaune-orangé', b: 'Bleu-violet' },
                { a: 'Rouge-violet', b: 'Jaune-vert' },
            ];
            const item = pairs[subIdx % pairs.length];
            const others = pairs.filter(p => p.a !== item.a).map(p => p.b);
            const wrongs = uniqueStringWrongs(item.b, others);
            const { opts, correct } = shuffleOptions([item.b, ...wrongs], 0, rng);
            return {
                type: 'qcm',
                title: 'Niveau ' + (index + 1),
                q: `Sur le cercle chromatique classique (Itten), quelle est la couleur complémentaire opposée au ${item.a} ?`,
                opts,
                correct,
                exp: `Sur le cercle chromatique, le ${item.a} et le ${item.b} se font face et créent un contraste maximal.`
            };
        }
        if (kind === 'format_a') {
            const formats = [
                { name: 'A4', dim: '210 × 297 mm' },
                { name: 'A3', dim: '297 × 420 mm' },
                { name: 'A5', dim: '148 × 210 mm' },
                { name: 'A2', dim: '420 × 594 mm' },
                { name: 'A1', dim: '594 × 841 mm' },
            ];
            const item = formats[subIdx % formats.length];
            const others = formats.filter(f => f.name !== item.name).map(f => f.dim);
            const wrongs = uniqueStringWrongs(item.dim, others);
            const { opts, correct } = shuffleOptions([item.dim, ...wrongs], 0, rng);
            return {
                type: 'qcm',
                title: 'Niveau ' + (index + 1),
                q: `En design graphique (norme ISO 216), quelles sont les dimensions exactes du format papier ${item.name} ?`,
                opts,
                correct,
                exp: `Le format normalisé ${item.name} mesure ${item.dim} (ratio √2).`
            };
        }
        const dpi = [72, 150, 300][Math.floor(rng() * 3)];
        const inches = [2, 4, 5, 10][Math.floor(rng() * 4)];
        const px = dpi * inches;
        const wrongs = uniqueWrongs(px, [px / 2, px * 2, dpi + inches, px + 100], false).map(n => `${n} px`);
        const { opts, correct } = shuffleOptions([`${px} px`, ...wrongs], 0, rng);
        return {
            type: 'qcm',
            title: 'Niveau ' + (index + 1),
            q: `Une image destinée à l'édition mesure ${inches} pouces de large à une résolution de ${dpi} DPI (pixels par pouce). Quelle est sa largeur en pixels ?`,
            opts,
            correct,
            exp: `Largeur = ${inches} × ${dpi} = ${px} pixels.`
        };
    }

    /**
     * Générateur procédural pour Hôtellerie & Gastronomie (STHR) : taux d'occupation,
     * coefficient multiplicateur, RevPAR et TVA restauration (10 %).
     *
     * @param {number} index - Indice du niveau (0-based).
     * @param {string} norm - Niveau scolaire normalisé.
     * @param {number} variant - Numéro de variante.
     * @param {function(): number} rng - PRNG déterministe.
     * @returns {Object} Leçon QCM d'hôtellerie-restauration.
     */
    function generateHotellerieLesson(index, norm, variant, rng) {
        const kinds = ['taux_occ', 'cout_matiere', 'revpar', 'tva_restau'];
        const kind = kinds[procIdx(index, variant) % kinds.length];

        if (kind === 'taux_occ') {
            const cap = [40, 60, 80, 100, 120][Math.floor(rng() * 5)];
            const pct = [50, 60, 75, 80, 90][Math.floor(rng() * 5)];
            const occ = (cap * pct) / 100;
            const wrongs = uniqueWrongs(pct, [pct + 10, Math.max(10, pct - 10), 100 - pct, Math.min(95, pct + 15)], false).map(n => `${n} %`);
            const { opts, correct } = shuffleOptions([`${pct} %`, ...wrongs], 0, rng);
            return {
                type: 'qcm',
                title: 'Niveau ' + (index + 1),
                q: `Un hôtel dispose de ${cap} chambres et en vend ${occ} ce soir. Quel est son taux d'occupation (TO) ?`,
                opts,
                correct,
                exp: `TO = (Chambres louées / Chambres disponibles) × 100 = (${occ} / ${cap}) × 100 = ${pct} %.`
            };
        }
        if (kind === 'cout_matiere') {
            const cout = [4, 5, 6, 8, 10][Math.floor(rng() * 5)];
            const coeff = [3, 4][Math.floor(rng() * 2)];
            const pv = cout * coeff;
            const wrongs = uniqueWrongs(pv, [cout + coeff, pv + 4, Math.max(4, pv - 4), pv * 2], false).map(n => `${n} €`);
            const { opts, correct } = shuffleOptions([`${pv} €`, ...wrongs], 0, rng);
            return {
                type: 'qcm',
                title: 'Niveau ' + (index + 1),
                q: `En restauration, un plat a un coût matière de ${cout} €. Si on applique un coefficient multiplicateur de ${coeff}, quel est son prix de vente ?`,
                opts,
                correct,
                exp: `Prix de vente = Coût matière × Coefficient = ${cout} × ${coeff} = ${pv} €.`
            };
        }
        if (kind === 'revpar') {
            const ca = [4000, 5000, 6000, 8000, 9000][Math.floor(rng() * 5)];
            const ch = [50, 80, 100][Math.floor(rng() * 3)];
            const revpar = ca / ch;
            const rStr = String(revpar).replace('.', ',');
            const wrongs = uniqueStringWrongs(`${rStr} €`, [`${String(revpar + 20).replace('.', ',')} €`, `${String(Math.max(10, revpar - 15)).replace('.', ',')} €`, `${String(revpar * 2).replace('.', ',')} €`, `${ch} €`]);
            const { opts, correct } = shuffleOptions([`${rStr} €`, ...wrongs], 0, rng);
            return {
                type: 'qcm',
                title: 'Niveau ' + (index + 1),
                q: `Un hôtel de ${ch} chambres réalise un CA hébergement de ${ca} € sur la nuit. Que vaut le RevPAR (CA / chambres disponibles) ?`,
                opts,
                correct,
                exp: `RevPAR = ${ca} / ${ch} = ${rStr} € par chambre disponible.`
            };
        }
        const ht = [20, 30, 40, 50, 80, 100][Math.floor(rng() * 6)];
        const ttc = Math.round(ht * 110) / 100; // TVA 10% restauration sur place (sans erreur flottante IEEE-754)
        const wrongs = uniqueWrongs(ttc, [Math.round(ht * 120) / 100, ht + 5, Math.round(ht * 105) / 100, ttc + 4], false).map(n => `${n} €`);
        const { opts, correct } = shuffleOptions([`${ttc} €`, ...wrongs], 0, rng);
        return {
            type: 'qcm',
            title: 'Niveau ' + (index + 1),
            q: `En France, un repas consommé sur place (hors alcool) est soumis à une TVA intermédiaire de 10 %. Pour un montant HT de ${ht} €, quel est le prix TTC ?`,
            opts,
            correct,
            exp: `Prix TTC = ${ht} × 1,10 = ${ttc} €.`
        };
    }

    /**
     * Générateur procédural pour Agronomie & Écologie (STAV) : rendement agricole (q/ha → t),
     * conversion hectares/m², volume d'eau de pluie (mm → m³/ha) et pH des sols.
     *
     * @param {number} index - Indice du niveau (0-based).
     * @param {string} norm - Niveau scolaire normalisé.
     * @param {number} variant - Numéro de variante.
     * @param {function(): number} rng - PRNG déterministe.
     * @returns {Object} Leçon QCM d'agronomie.
     */
    function generateAgronomieLesson(index, norm, variant, rng) {
        const kinds = ['rendement', 'surface_ha', 'eau_irrigation', 'ph_sol'];
        const pIdx = procIdx(index, variant);
        const kind = kinds[pIdx % kinds.length];

        if (kind === 'rendement') {
            const surf = [4, 6, 8, 10, 12][Math.floor(rng() * 5)];
            const rdt = [60, 70, 75, 80, 90][Math.floor(rng() * 5)]; // q/ha
            const totalQ = surf * rdt;
            const totalT = totalQ / 10; // 1 tonne = 10 quintaux (toujours entier)
            const wrongs = uniqueWrongs(totalT, [totalQ, totalT + 10, Math.max(5, totalT - 10), surf + rdt], false).map(n => `${n} tonnes`);
            const { opts, correct } = shuffleOptions([`${totalT} tonnes`, ...wrongs], 0, rng);
            return {
                type: 'qcm',
                title: 'Niveau ' + (index + 1),
                q: `Une parcelle de blé de ${surf} hectares obtient un rendement de ${rdt} quintaux/ha (1 tonne = 10 quintaux). Quelle masse totale (en tonnes) est récoltée ?`,
                opts,
                correct,
                exp: `${surf} × ${rdt} = ${totalQ} quintaux = ${totalT} tonnes.`
            };
        }
        if (kind === 'surface_ha') {
            const ha = [2, 3, 5, 8, 12][Math.floor(rng() * 5)];
            const m2 = ha * 10000;
            const wrongs = uniqueWrongs(m2, [ha * 1000, ha * 100, ha * 100000, m2 + 5000], false).map(n => `${n.toLocaleString('fr-FR')} m²`);
            const { opts, correct } = shuffleOptions([`${m2.toLocaleString('fr-FR')} m²`, ...wrongs], 0, rng);
            return {
                type: 'qcm',
                title: 'Niveau ' + (index + 1),
                q: `En agronomie, quelle surface en mètres carrés (m²) correspond à une parcelle de ${ha} hectares (1 ha = 10 000 m²) ?`,
                opts,
                correct,
                exp: `1 hectare = 10 000 m², donc ${ha} ha = ${m2.toLocaleString('fr-FR')} m².`
            };
        }
        if (kind === 'eau_irrigation') {
            const mm = [10, 15, 20, 25, 30][Math.floor(rng() * 5)];
            const m3Ha = mm * 10; // 1 mm = 1 L/m² = 10 m³/ha
            const wrongs = uniqueWrongs(m3Ha, [mm, mm * 100, m3Ha + 50, Math.max(10, m3Ha - 50)], false).map(n => `${n} m³/ha`);
            const { opts, correct } = shuffleOptions([`${m3Ha} m³/ha`, ...wrongs], 0, rng);
            return {
                type: 'qcm',
                title: 'Niveau ' + (index + 1),
                q: `En agroclimatologie, une pluie de 1 mm apporte 10 m³ d'eau par hectare. Quel volume d'eau apporte une pluie de ${mm} mm sur 1 hectare ?`,
                opts,
                correct,
                exp: `${mm} mm × 10 m³/ha = ${m3Ha} m³/ha.`
            };
        }
        const cases = [
            { ph: '5,2', type: 'acide', exp: 'Un sol de pH < 6,5 est acide (un chaulage peut corriger l\'acidité).' },
            { ph: '6,8', type: 'neutre', exp: 'Entre 6,5 et 7,2, le sol est proche de la neutralité, favorable à la majorité des cultures.' },
            { ph: '8,1', type: 'basique (calcaire)', exp: 'Un sol de pH > 7,5 est basique / alcalin, souvent riche en calcaire.' },
            { ph: '4,8', type: 'très acide', exp: 'À pH 4,8, le sol est très acide, ce qui bloque l\'assimilation de certains nutriments.' },
        ];
        const pick = cases[Math.floor(pIdx / kinds.length) % cases.length];
        const wrongs = uniqueStringWrongs(pick.type, ['acide', 'neutre', 'basique (calcaire)', 'salin saturé', 'très acide']);
        const { opts, correct } = shuffleOptions([pick.type, ...wrongs], 0, rng);
        return {
            type: 'qcm',
            title: 'Niveau ' + (index + 1),
            q: `L'analyse pédologique d'une parcelle agricole indique un pH de ${pick.ph}. Comment qualifie-t-on ce sol ?`,
            opts,
            correct,
            exp: pick.exp
        };
    }

    /**
     * Générateur procédural pour Arts de la Scène & Culture (S2TMD) : solfège, danse
     * classique/contemporaine et vocabulaire du théâtre sur deck déterministe.
     *
     * @param {number} index - Indice du niveau (0-based).
     * @param {string} norm - Niveau scolaire normalisé.
     * @param {number} variant - Numéro de variante.
     * @param {function(): number} rng - PRNG déterministe.
     * @returns {Object} Leçon QCM d'arts de la scène.
     */
    function generateSpectacleLesson(index, norm, variant, rng) {
        const items = [
            { q: "En musique, combien de doubles-croches équivalent à une noire ?", ans: "4", wrongs: ["2", "8", "3"], exp: "1 noire = 2 croches = 4 doubles-croches." },
            { q: "En théorie musicale, une blanche pointée vaut combien de temps en mesure 4/4 ?", ans: "3 temps", wrongs: ["2 temps", "4 temps", "1,5 temps"], exp: "Le point ajoute la moitié de la valeur : 2 + 1 = 3 temps." },
            { q: "Au théâtre français, quel côté de la scène vu depuis la salle correspond au « côté cour » ?", ans: "la droite (vu du public)", wrongs: ["la gauche (vu du public)", "le fond de scène", "l'avant-scène uniquement"], exp: "Moyen mnémotechnique : Jardin = Gauche (J-G), Cour = Droite (C-D), vus depuis la salle." },
            { q: "En danse classique, que signifie le terme « plié » ?", ans: "une flexion contrôlée des genoux", wrongs: ["un saut périlleux", "un tour sur une jambe", "une sortie de scène"], exp: "Le plié est le mouvement fondamental d'amorti et d'élan en danse classique." },
            { q: "Quel intervalle musical sépare Do et Sol (en montant) ?", ans: "une quinte juste", wrongs: ["une tierce majeure", "une quarte juste", "une octave"], exp: "Do-Ré-Mi-Fa-Sol compte 5 degrés : c'est une quinte juste (3,5 tons)." },
            { q: "Quelle règle du théâtre classique impose une action unique, en un seul lieu et en une seule journée ?", ans: "la règle des trois unités", wrongs: ["la règle de l'aparté", "la catharsis comique", "le quatrième mur brisé"], exp: "Action, lieu, temps : formulée par Boileau dans L'Art poétique (1674)." },
            { q: "En musique, quelle nuance indique de jouer « très doux » ?", ans: "pianissimo (pp)", wrongs: ["fortissimo (ff)", "mezzo-forte (mf)", "crescendo"], exp: "pp = pianissimo (très doux), p = piano (doux), f = forte (fort), ff = fortissimo (très fort)." },
            { q: "En danse contemporaine, qui est considérée comme une pionnière américaine de la danse moderne avec sa technique contraction/release ?", ans: "Martha Graham", wrongs: ["Marius Petipa", "Jean-Baptiste Lully", "Molière"], exp: "Martha Graham a révolutionné la danse du XXe siècle avec le travail du centre du corps." },
            { q: "Quel terme désigne une tirade qu'un personnage de théâtre prononce seul en scène pour livrer ses pensées ?", ans: "un monologue", wrongs: ["une didascalie", "un prologue", "un quiproquo"], exp: "Le monologue exprime l'intériorité ou le dilemme d'un personnage." },
            { q: "En musique, combien de demi-tons compte une octave juste (ex : de Do3 à Do4) ?", ans: "12 demi-tons", wrongs: ["7 demi-tons", "8 demi-tons", "10 demi-tons"], exp: "La gamme chromatique tempérée divise l'octave en 12 demi-tons égaux." },
        ];
        const deck = seededShuffle(items, 'spectacle-proc:' + norm + ':v' + variant);
        const pick = deck[(Math.floor(index / 2) + variant * 3) % deck.length];
        const wrongs = uniqueStringWrongs(pick.ans, pick.wrongs);
        const { opts, correct } = shuffleOptions([pick.ans, ...wrongs], 0, rng);
        return {
            type: 'qcm',
            title: 'Niveau ' + (index + 1),
            q: pick.q,
            opts,
            correct,
            exp: pick.exp
        };
    }

    /**
     * Générateur procédural pour Humanités, Littérature & Philosophie (HLP) : rhétorique
     * d'Aristote, figures de style, humanisme, Lumières et thèmes HLP.
     *
     * @param {number} index - Indice du niveau (0-based).
     * @param {string} norm - Niveau scolaire normalisé.
     * @param {number} variant - Numéro de variante.
     * @param {function(): number} rng - PRNG déterministe.
     * @returns {Object} Leçon QCM de HLP.
     */
    function generateHlpLesson(index, norm, variant, rng) {
        const items = [
            { q: "Dans la rhétorique d'Aristote, quel pilier de la persuasion s'appuie sur la raison et la logique des arguments ?", ans: "le logos", wrongs: ["le pathos", "l'éthos", "l'hybris"], exp: "Aristote distingue l'éthos (crédibilité de l'orateur), le pathos (émotions) et le logos (raisonnement logique)." },
            { q: "Quel pilier rhétorique d'Aristote consiste à susciter des émotions chez l'auditoire ?", ans: "le pathos", wrongs: ["le logos", "l'éthos", "la maïeutique"], exp: "Le pathos mobilise la pitié, l'indignation ou l'enthousiasme du public." },
            { q: "Quel humaniste de la Renaissance a écrit les « Essais » (1580) avec la devise « Que sais-je ? » ?", ans: "Michel de Montaigne", wrongs: ["Jean-Paul Sartre", "Émile Zola", "Gustave Flaubert"], exp: "Montaigne inaugure l'introspection moderne et l'esprit critique humaniste dans les Essais." },
            { q: "Quelle figure de style consiste à répéter le même mot ou groupe de mots en début de plusieurs phrases ou vers successifs ?", ans: "l'anaphore", wrongs: ["l'oxymore", "la litote", "la périphrase"], exp: "Ex : « Moi président... » ou « Rome, l'unique objet de mon ressentiment... »." },
            { q: "Quel genre littéraire consiste à raconter sa propre vie à la première personne avec un pacte de sincérité (Philippe Lejeune) ?", ans: "l'autobiographie", wrongs: ["l'épopée antique", "le roman policier", "la fable animale"], exp: "Rousseau fonde l'autobiographie moderne avec Les Confessions (1782)." },
            { q: "Dans l'Antiquité grecque, comment appelle-t-on les maîtres de l'éloquence payants critiqués par Platon pour leur relativisme ?", ans: "les sophistes", wrongs: ["les stoïciens", "les épicuriens", "les romantiques"], exp: "Gorgias et Protagoras sont les sophistes les plus célèbres face à Socrate." },
            { q: "Quel courant littéraire et philosophique du XVIIIe siècle défend la raison, la tolérance et la diffusion du savoir (Encyclopédie) ?", ans: "les Lumières", wrongs: ["le surréalisme", "le naturalisme", "la Pléiade"], exp: "Voltaire, Diderot, Montesquieu et Rousseau incarnent le siècle des Lumières." },
            { q: "Comment appelle-t-on la méthode de Socrate consistant à « accoucher les esprits » par le dialogue et les questions ?", ans: "la maïeutique", wrongs: ["la catharsis", "l'allégorie", "la syllogistique"], exp: "Par des questions successives, Socrate amène son interlocuteur à découvrir la vérité par lui-même." },
            { q: "Quelle figure de style rapproche deux termes de sens opposés dans une même expression (ex : « cette obscure clarté ») ?", ans: "l'oxymore", wrongs: ["la métonymie", "l'euphémisme", "l'hyperbole"], exp: "L'oxymore crée une alliance de mots paradoxale et saisissante (Corneille, Le Cid)." },
            { q: "Dans le thème HLP « L'homme et l'animal », quelle expression Descartes utilise-t-il pour décrire les animaux dépourvus de raison ?", ans: "les animaux-machines", wrongs: ["les citoyens naturels", "les âmes rationnelles", "les sujets moraux"], exp: "Descartes oppose la pensée humaine aux automatismes corporels de l'« animal-machine », thèse vivement débattue ensuite." },
        ];
        const deck = seededShuffle(items, 'hlp-proc:' + norm + ':v' + variant);
        const pick = deck[(Math.floor(index / 2) + variant * 3) % deck.length];
        const wrongs = uniqueStringWrongs(pick.ans, pick.wrongs);
        const { opts, correct } = shuffleOptions([pick.ans, ...wrongs], 0, rng);
        return {
            type: 'qcm',
            title: 'Niveau ' + (index + 1),
            q: pick.q,
            opts,
            correct,
            exp: pick.exp
        };
    }

    /* --- 1.4 Filières BTS (SIO, MCO, CG) & Bac Pro / Spécialités complémentaires --- */

    /**
     * Générateur procédural pour Développement & BDD (BTS SIO) : clauses SQL,
     * codes de statut HTTP REST, commandes Git et principes POO/MVC.
     *
     * @param {number} index - Indice du niveau (0-based).
     * @param {string} norm - Niveau scolaire normalisé.
     * @param {number} variant - Numéro de variante.
     * @param {function(): number} rng - PRNG déterministe.
     * @returns {Object} Leçon QCM de développement/BDD.
     */
    function generateDevBddLesson(index, norm, variant, rng) {
        const kinds = ['sql_clause', 'http_code', 'git_cmd', 'oop_concept'];
        const pIdx = procIdx(index, variant);
        const subIdx = Math.floor(pIdx / kinds.length);
        const kind = kinds[pIdx % kinds.length];

        if (kind === 'sql_clause') {
            const clauses = [
                { clause: 'WHERE', desc: 'filtrer les lignes selon une condition avant agrégation' },
                { clause: 'GROUP BY', desc: 'regrouper les lignes ayant la même valeur pour calculer des agrégats (COUNT, SUM)' },
                { clause: 'ORDER BY', desc: 'trier les résultats par ordre croissant (ASC) ou décroissant (DESC)' },
                { clause: 'INNER JOIN', desc: 'relier deux tables en ne conservant que les correspondances exactes' },
                { clause: 'DISTINCT', desc: 'éliminer les doublons dans les résultats d\'une requête SELECT' },
                { clause: 'HAVING', desc: 'filtrer des groupes après un GROUP BY (ex : HAVING COUNT(*) > 5)' },
            ];
            const pick = clauses[subIdx % clauses.length];
            const others = clauses.filter(c => c.clause !== pick.clause).map(c => c.clause);
            const wrongs = uniqueStringWrongs(pick.clause, seededShuffle(others, 'sql:' + index + ':' + variant));
            const { opts, correct } = shuffleOptions([pick.clause, ...wrongs], 0, rng);
            return {
                type: 'qcm',
                title: 'Niveau ' + (index + 1),
                q: `En SQL (BTS SIO), quelle clause permet ${deInf(pick.desc)} ?`,
                opts,
                correct,
                exp: `La clause SQL « ${pick.clause} » sert à ${pick.desc}.`
            };
        }
        if (kind === 'http_code') {
            const codes = [
                { code: '200 OK', desc: 'la requête a réussi et le serveur renvoie la ressource demandée' },
                { code: '201 Created', desc: 'une nouvelle ressource a bien été créée (après un POST)' },
                { code: '401 Unauthorized', desc: 'l\'utilisateur doit s\'authentifier pour accéder à la ressource' },
                { code: '403 Forbidden', desc: 'le serveur comprend la requête mais refuse l\'accès (droits insuffisants)' },
                { code: '404 Not Found', desc: 'la ressource demandée est introuvable sur le serveur' },
                { code: '500 Internal Server Error', desc: 'une erreur interne inattendue est survenue côté serveur' },
            ];
            const pick = codes[subIdx % codes.length];
            const others = codes.filter(c => c.code !== pick.code).map(c => c.code);
            const wrongs = uniqueStringWrongs(pick.code, seededShuffle(others, 'http:' + index + ':' + variant));
            const { opts, correct } = shuffleOptions([pick.code, ...wrongs], 0, rng);
            return {
                type: 'qcm',
                title: 'Niveau ' + (index + 1),
                q: `Dans une API Web REST, quel code de statut HTTP indique ${queClause(pick.desc)} ?`,
                opts,
                correct,
                exp: `Le code HTTP ${pick.code} signifie ${queClause(pick.desc)}.`
            };
        }
        if (kind === 'git_cmd') {
            const cmds = [
                { cmd: 'git commit -m "..."', desc: 'enregistrer un instantané validé dans l\'historique local' },
                { cmd: 'git push', desc: 'envoyer les commits locaux vers le dépôt distant' },
                { cmd: 'git pull', desc: 'récupérer et fusionner les modifications du dépôt distant' },
                { cmd: 'git checkout -b', desc: 'créer une nouvelle branche et basculer immédiatement dessus' },
                { cmd: 'git merge', desc: 'fusionner l\'historique d\'une branche dans la branche courante' },
                { cmd: 'git status', desc: 'afficher l\'état des fichiers modifiés, indexés ou non suivis' },
            ];
            const pick = cmds[subIdx % cmds.length];
            const others = cmds.filter(c => c.cmd !== pick.cmd).map(c => c.cmd);
            const wrongs = uniqueStringWrongs(pick.cmd, seededShuffle(others, 'git:' + index + ':' + variant));
            const { opts, correct } = shuffleOptions([pick.cmd, ...wrongs], 0, rng);
            return {
                type: 'qcm',
                title: 'Niveau ' + (index + 1),
                q: `Avec Git, quelle commande permet ${deInf(pick.desc)} ?`,
                opts,
                correct,
                exp: `« ${pick.cmd} » sert à ${pick.desc}.`
            };
        }
        const concepts = [
            { name: "l'encapsulation", desc: "protéger les attributs internes d'un objet (private) et n'exposer que des méthodes contrôlées" },
            { name: "l'héritage", desc: "créer une sous-classe qui réutilise et spécialise les attributs et méthodes d'une classe parente" },
            { name: "le polymorphisme", desc: "permettre à une même méthode d'avoir des comportements différents selon la classe de l'objet" },
            { name: "le motif MVC", desc: "séparer l'application en Modèle (données), Vue (affichage) et Contrôleur (logique)" },
        ];
        const pick = concepts[subIdx % concepts.length];
        const others = concepts.filter(c => c.name !== pick.name).map(c => c.name);
        const wrongs = uniqueStringWrongs(pick.name, others);
        const { opts, correct } = shuffleOptions([pick.name, ...wrongs], 0, rng);
        return {
            type: 'qcm',
            title: 'Niveau ' + (index + 1),
            q: `En programmation orientée objet / architecture logicielle, quel principe consiste à ${pick.desc} ?`,
            opts,
            correct,
            exp: `C'est le principe ${deNom(pick.name)}.`
        };
    }

    /**
     * Générateur procédural pour Relation Client & Commerce (BTS MCO) : panier moyen,
     * taux de transformation, marge commerciale unitaire et indice de vente.
     *
     * @param {number} index - Indice du niveau (0-based).
     * @param {string} norm - Niveau scolaire normalisé.
     * @param {number} variant - Numéro de variante.
     * @param {function(): number} rng - PRNG déterministe.
     * @returns {Object} Leçon QCM de commerce.
     */
    function generateCommerceLesson(index, norm, variant, rng) {
        const kinds = ['panier_moyen', 'taux_transfo', 'marge_comm', 'indice_vente'];
        const kind = kinds[procIdx(index, variant) % kinds.length];

        if (kind === 'panier_moyen') {
            const clients = [20, 40, 50, 100][Math.floor(rng() * 4)];
            const pm = [15, 25, 30, 45, 60][Math.floor(rng() * 5)];
            const ca = clients * pm;
            const wrongs = uniqueWrongs(pm, [pm + 10, Math.max(5, pm - 10), pm * 2, clients], false).map(n => `${n} €`);
            const { opts, correct } = shuffleOptions([`${pm} €`, ...wrongs], 0, rng);
            return {
                type: 'qcm',
                title: 'Niveau ' + (index + 1),
                q: `Un magasin réalise un CA journalier de ${ca} € pour ${clients} passages en caisse. Quel est le panier moyen ?`,
                opts,
                correct,
                exp: `Panier moyen = CA / Nombre de clients = ${ca} / ${clients} = ${pm} €.`
            };
        }
        if (kind === 'taux_transfo') {
            const visiteurs = [100, 200, 400, 500][Math.floor(rng() * 4)];
            const taux = [15, 20, 25, 30, 40][Math.floor(rng() * 5)];
            const acheteurs = (visiteurs * taux) / 100;
            const wrongs = uniqueWrongs(taux, [taux + 5, Math.max(5, taux - 5), 100 - taux, taux * 2], false).map(n => `${n} %`);
            const { opts, correct } = shuffleOptions([`${taux} %`, ...wrongs], 0, rng);
            return {
                type: 'qcm',
                title: 'Niveau ' + (index + 1),
                q: `Sur ${visiteurs} visiteurs entrés dans une boutique, ${acheteurs} effectuent un achat. Quel est le taux de transformation ?`,
                opts,
                correct,
                exp: `Taux de transformation = (${acheteurs} / ${visiteurs}) × 100 = ${taux} %.`
            };
        }
        if (kind === 'marge_comm') {
            const pa = [20, 30, 40, 50, 60][Math.floor(rng() * 5)];
            const pv = pa + [10, 15, 20, 30, 40][Math.floor(rng() * 5)];
            const marge = pv - pa;
            const wrongs = uniqueWrongs(marge, [pv + pa, marge + 5, Math.max(5, marge - 5), pa], false).map(n => `${n} €`);
            const { opts, correct } = shuffleOptions([`${marge} €`, ...wrongs], 0, rng);
            return {
                type: 'qcm',
                title: 'Niveau ' + (index + 1),
                q: `Un article acheté ${pa} € HT au fournisseur est revendu ${pv} € HT en rayon. Quelle est la marge commerciale unitaire ?`,
                opts,
                correct,
                exp: `Marge commerciale = Prix de vente HT − Prix d'achat HT = ${pv} − ${pa} = ${marge} €.`
            };
        }
        const tickets = [50, 100, 200][Math.floor(rng() * 3)];
        const iv = [2, 3, 4][Math.floor(rng() * 3)];
        const articles = tickets * iv;
        const wrongs = uniqueWrongs(iv, [iv + 1, Math.max(1, iv - 1), iv + 2, tickets], false).map(n => `${n} articles/client`);
        const { opts, correct } = shuffleOptions([`${iv} articles/client`, ...wrongs], 0, rng);
        return {
            type: 'qcm',
            title: 'Niveau ' + (index + 1),
            q: `Une unité commerciale vend ${articles} articles pour ${tickets} tickets de caisse. Quel est son indice de vente ?`,
            opts,
            correct,
            exp: `Indice de vente = Articles vendus / Nombre de tickets = ${articles} / ${tickets} = ${iv} articles par client.`
        };
    }

    /**
     * Générateur procédural pour Comptabilité & Finance (BTS CG) : calcul TTC (TVA 20 %),
     * TVA à décaisser, annuité d'amortissement linéaire et résultat net (produits − charges).
     *
     * @param {number} index - Indice du niveau (0-based).
     * @param {string} norm - Niveau scolaire normalisé.
     * @param {number} variant - Numéro de variante.
     * @param {function(): number} rng - PRNG déterministe.
     * @returns {Object} Leçon QCM de comptabilité.
     */
    function generateComptabiliteLesson(index, norm, variant, rng) {
        const kinds = ['tva_20', 'tva_due', 'amortissement', 'resultat_net'];
        const kind = kinds[procIdx(index, variant) % kinds.length];

        if (kind === 'tva_20') {
            const ht = [50, 100, 150, 200, 300, 500][Math.floor(rng() * 6)];
            const ttc = Math.round(ht * 1.2);
            const wrongs = uniqueWrongs(ttc, [ht + 10, Math.round(ht * 1.1), ttc + 20, ht - 20], false).map(n => `${n} €`);
            const { opts, correct } = shuffleOptions([`${ttc} €`, ...wrongs], 0, rng);
            return {
                type: 'qcm',
                title: 'Niveau ' + (index + 1),
                q: `Une facture de vente s'élève à ${ht} € HT avec un taux normal de TVA à 20 %. Quel est le montant TTC ?`,
                opts,
                correct,
                exp: `TTC = HT × 1,20 = ${ht} × 1,20 = ${ttc} € (TVA = ${ttc - ht} €).`
            };
        }
        if (kind === 'tva_due') {
            const collectee = [3000, 4500, 6000, 8000][Math.floor(rng() * 4)];
            const deductible = [1000, 1500, 2000, 2500][Math.floor(rng() * 4)];
            const due = collectee - deductible;
            const wrongs = uniqueWrongs(due, [collectee + deductible, due + 500, Math.max(200, due - 500), deductible], false).map(n => `${n} €`);
            const { opts, correct } = shuffleOptions([`${due} €`, ...wrongs], 0, rng);
            return {
                type: 'qcm',
                title: 'Niveau ' + (index + 1),
                q: `Sur le mois, une entreprise a enregistré ${collectee} € de TVA collectée et ${deductible} € de TVA déductible. Quelle est la TVA à décaisser (à payer à l'État) ?`,
                opts,
                correct,
                exp: `TVA à décaisser = TVA collectée − TVA déductible = ${collectee} − ${deductible} = ${due} €.`
            };
        }
        if (kind === 'amortissement') {
            const val = [4000, 6000, 8000, 10000, 12000][Math.floor(rng() * 5)];
            const duree = [4, 5][Math.floor(rng() * 2)];
            const annuite = val / duree;
            const wrongs = uniqueWrongs(annuite, [annuite * 2, Math.round(annuite / 2), annuite + 500, val - duree], false).map(n => `${n} €/an`);
            const { opts, correct } = shuffleOptions([`${annuite} €/an`, ...wrongs], 0, rng);
            return {
                type: 'qcm',
                title: 'Niveau ' + (index + 1),
                q: `Un matériel informatique acquis ${val} € HT est amorti en mode linéaire sur ${duree} ans. Quel est le montant de l'annuité d'amortissement ?`,
                opts,
                correct,
                exp: `Annuité linéaire = Base amortissable / Durée = ${val} / ${duree} = ${annuite} € par an.`
            };
        }
        const produits = [50000, 80000, 120000, 150000][Math.floor(rng() * 4)];
        const charges = [35000, 60000, 95000, 110000][Math.floor(rng() * 4)];
        const res = produits - charges;
        const label = res >= 0 ? `Bénéfice de ${res} €` : `Perte de ${Math.abs(res)} €`;
        const altLabel = res >= 0 ? `Perte de ${res} €` : `Bénéfice de ${Math.abs(res)} €`;
        const wrongs = uniqueStringWrongs(label, [altLabel, `Bénéfice de ${produits + charges} €`, `Bénéfice de ${Math.abs(res) + 10000} €`, `Résultat nul (0 €)`]);
        const { opts, correct } = shuffleOptions([label, ...wrongs], 0, rng);
        return {
            type: 'qcm',
            title: 'Niveau ' + (index + 1),
            q: `Au compte de résultat, le total des produits (classe 7) est de ${produits} € et le total des charges (classe 6) de ${charges} €. Quel est le résultat net ?`,
            opts,
            correct,
            exp: `Résultat net = Produits − Charges = ${produits} − ${charges} = ${res} € (${label}).`
        };
    }

    /**
     * Générateur procédural pour Électrotechnique & Énergie (Bac Pro MELEC) : puissance active
     * monophasée, intensité circuit 230 V, énergie en kWh et habilitations NF C 18-510.
     *
     * @param {number} index - Indice du niveau (0-based).
     * @param {string} norm - Niveau scolaire normalisé.
     * @param {number} variant - Numéro de variante.
     * @param {function(): number} rng - PRNG déterministe.
     * @returns {Object} Leçon QCM d'électrotechnique.
     */
    function generateElectrotechLesson(index, norm, variant, rng) {
        const kinds = ['puissance_mono', 'courant_disj', 'energie_kwh', 'triphase_u'];
        const pIdx = procIdx(index, variant);
        const kind = kinds[pIdx % kinds.length];

        if (kind === 'puissance_mono') {
            const i = [4, 5, 8, 10, 16][Math.floor(rng() * 5)];
            const u = 230;
            const p = u * i;
            const wrongs = uniqueWrongs(p, [p + 230, Math.max(100, p - 230), u + i, p * 2], false).map(n => `${n} W`);
            const { opts, correct } = shuffleOptions([`${p} W`, ...wrongs], 0, rng);
            return {
                type: 'qcm',
                title: 'Niveau ' + (index + 1),
                q: `Un appareil purement résistif (cos φ = 1) alimenté en monophasé 230 V absorbe un courant de ${i} A. Quelle puissance active P = U × I consomme-t-il ?`,
                opts,
                correct,
                exp: `P = U × I = 230 × ${i} = ${p} W.`
            };
        }
        if (kind === 'courant_disj') {
            const p = [1150, 2300, 3450, 4600][Math.floor(rng() * 4)];
            const i = Math.round(p / 230);
            const wrongs = uniqueWrongs(i, [i * 2, Math.max(1, i - 3), i + 5, i + 10], false).map(n => `${n} A`);
            const { opts, correct } = shuffleOptions([`${i} A`, ...wrongs], 0, rng);
            return {
                type: 'qcm',
                title: 'Niveau ' + (index + 1),
                q: `Un radiateur électrique de ${p} W est alimenté sous 230 V monophasé (cos φ = 1). Quelle intensité I = P / U circule dans le circuit ?`,
                opts,
                correct,
                exp: `I = P / U = ${p} / 230 = ${i} A.`
            };
        }
        if (kind === 'energie_kwh') {
            const pKw = [1.5, 2, 3, 4][Math.floor(rng() * 4)];
            const h = [2, 4, 6, 8][Math.floor(rng() * 4)];
            const kwh = pKw * h;
            const wrongs = uniqueWrongs(kwh, [kwh + 2, Math.max(1, kwh - 2), pKw + h, kwh * 2], false).map(n => `${n} kWh`);
            const { opts, correct } = shuffleOptions([`${kwh} kWh`, ...wrongs], 0, rng);
            return {
                type: 'qcm',
                title: 'Niveau ' + (index + 1),
                q: `Un moteur électrique consomme une puissance constante de ${String(pKw).replace('.', ',')} kW pendant ${h} heures. Quelle énergie électrique a-t-il consommée ?`,
                opts,
                correct,
                exp: `E = P × t = ${String(pKw).replace('.', ',')} × ${h} = ${kwh} kWh.`
            };
        }
        const habilitations = [
            { code: 'B0', desc: 'personnel non électricien travaillant dans un voisinage électrique basse tension' },
            { code: 'B1V', desc: 'exécutant électricien habilité aux travaux au voisinage en basse tension' },
            { code: 'BR', desc: 'chargé d\'interventions générales d\'entretien et dépannage en basse tension' },
            { code: 'BC', desc: 'chargé de consignation en basse tension (mise hors tension et VAT)' },
            { code: 'BS', desc: 'chargé d\'interventions élémentaires (remplacement de prise, lampe, fusible)' },
        ];
        const pick = habilitations[Math.floor(pIdx / kinds.length) % habilitations.length];
        const others = habilitations.filter(h => h.code !== pick.code).map(h => h.code);
        const wrongs = uniqueStringWrongs(pick.code, seededShuffle(others, 'hab:' + index + ':' + variant));
        const { opts, correct } = shuffleOptions([pick.code, ...wrongs], 0, rng);
        return {
            type: 'qcm',
            title: 'Niveau ' + (index + 1),
            q: `Selon la norme NF C 18-510 d'habilitation électrique (MELEC), quel symbole désigne un ${pick.desc} ?`,
            opts,
            correct,
            exp: `L'habilitation ${pick.code} correspond ${auNom(pick.desc)}.`
        };
    }

    /**
     * Générateur procédural pour HGGSP (Géopolitique & Sciences Politiques) : droit maritime,
     * ONU, hard/soft power, Guerre froide, Bandung, Rome, Nuremberg et conquête spatiale.
     *
     * @param {number} index - Indice du niveau (0-based).
     * @param {string} norm - Niveau scolaire normalisé.
     * @param {number} variant - Numéro de variante.
     * @param {function(): number} rng - PRNG déterministe.
     * @returns {Object} Leçon QCM de HGGSP.
     */
    function generateHggspLesson(index, norm, variant, rng) {
        const items1ere = [
            { q: "En quelle année l'Organisation des Nations Unies (ONU) a-t-elle été fondée par la Charte de San Francisco ?", ans: "1945", wrongs: ["1919", "1948", "1957"], exp: "L'ONU succède à la SDN en 1945 pour organiser le multilatéralisme et la paix internationale." },
            { q: "Quel politologue américain a théorisé l'opposition entre « hard power » et « soft power » ?", ans: "Joseph Nye", wrongs: ["Samuel Huntington", "Francis Fukuyama", "Zbigniew Brzezinski"], exp: "Joseph Nye définit le soft power comme la capacité d'attraction culturelle, diplomatique et idéologique." },
            { q: "En quelle année la chute du mur de Berlin a-t-elle mis fin à cette frontière emblématique de l'Europe ?", ans: "1989", wrongs: ["1961", "1979", "1995"], exp: "Érigé en août 1961, le mur de Berlin tombe le 9 novembre 1989, ouvrant la voie à la réunification." },
            { q: "Quel traité signé en 1957 institue la Communauté Économique Européenne (CEE) entre six États ?", ans: "le traité de Rome", wrongs: ["le traité de Lisbonne", "le traité de Versailles", "le traité d'Amsterdam"], exp: "Les six États fondateurs signent le traité de Rome le 25 mars 1957 pour construire un marché commun." },
            { q: "Dans la démocratie athénienne du Ve siècle av. J.-C., quelle assemblée réunit les citoyens pour voter les lois ?", ans: "l'Ecclésia", wrongs: ["le Sénat romain", "les États généraux", "le Conseil de sécurité"], exp: "À Athènes, les citoyens exercent une démocratie directe en débattant et votant à l'Ecclésia." },
            { q: "Quelle zone européenne supprime les contrôles systématiques aux frontières intérieures entre États membres ?", ans: "l'espace Schengen", wrongs: ["le Commonwealth", "l'OTAN", "l'ALENA"], exp: "Entré en vigueur en 1995, l'espace Schengen organise la libre circulation tout en contrôlant les frontières extérieures." },
            { q: "Quelle loi fondamentale adoptée en 1881 garantit en France la liberté de la presse sans censure préalable ?", ans: "la loi du 29 juillet 1881", wrongs: ["la loi de 1905", "l'édit de Nantes", "le traité de Westphalie"], exp: "La loi de 1881 fonde la liberté d'expression de la presse écrite dans le cadre démocratique." },
            { q: "Quel traité de 1905 instaure en France la séparation des Églises et de l'État ?", ans: "la loi du 9 décembre 1905", wrongs: ["le Concordat de 1801", "le traité de Maastricht", "la loi Jules Ferry"], exp: "La loi de 1905 assure la liberté de conscience et la neutralité confessionnelle de la République." },
        ];
        const itemsTerminale = [
            { q: "En droit maritime international (Montego Bay, 1982), quelle est la largeur maximale des eaux territoriales d'un État côtier ?", ans: "12 milles marins", wrongs: ["200 milles marins", "50 milles marins", "350 milles marins"], exp: "La souveraineté complète s'exerce sur la mer territoriale (12 milles), suivie de la ZEE jusqu'à 200 milles." },
            { q: "Quelle conférence internationale de 1955 en Indonésie marque l'émergence politique du Tiers-Monde ?", ans: "la conférence de Bandung", wrongs: ["la conférence de Yalta", "la conférence de Berlin", "les accords de Bretton Woods"], exp: "29 pays d'Asie et d'Afrique y affirment leur anticolonialisme et le non-alignement." },
            { q: "Comment appelle-t-on la doctrine géopolitique américaine de 1947 visant à endiguer l'expansion du communisme ?", ans: "le containment (endiguement — doctrine Truman)", wrongs: ["l'isolationnisme de Monroe", "la Détente", "la Perestroïka"], exp: "La doctrine Truman et le plan Marshall mettent en œuvre l'endiguement dès 1947." },
            { q: "Quelle juridiction pénale internationale créée en 1945 a jugé les principaux dirigeants nazis ?", ans: "le tribunal militaire international de Nuremberg", wrongs: ["la Cour de justice de l'UE", "le tribunal de Tokyo", "la Cour permanente d'arbitrage"], exp: "Le procès de Nuremberg (1945-1946) définit juridiquement le crime contre l'humanité." },
            { q: "Quel premier satellite artificiel de l'Histoire a été placé en orbite par l'URSS le 4 octobre 1957 ?", ans: "Spoutnik 1", wrongs: ["Apollo 11", "Vostok 1", "Explorer 1"], exp: "Spoutnik 1 inaugure l'ère spatiale et la course à l'espace de la Guerre froide." },
            { q: "Quel astronaute américain est devenu le premier être humain à marcher sur la Lune le 21 juillet 1969 ?", ans: "Neil Armstrong (Apollo 11)", wrongs: ["Youri Gagarine", "Buzz Aldrin", "John Glenn"], exp: "Youri Gagarine fut le premier homme dans l'espace (1961) et Neil Armstrong le premier sur la Lune (1969)." },
            { q: "Quel théoricien prussien du XIXe siècle définit la guerre comme « la continuation de la politique par d'autres moyens » ?", ans: "Carl von Clausewitz", wrongs: ["Joseph Nye", "Montesquieu", "Thomas Hobbes"], exp: "Dans De la guerre (1832), Clausewitz analyse le lien étroit entre conflit armé et objectifs politiques." },
            { q: "Quel accord international signé en 2015 (COP21) vise à contenir le réchauffement climatique nettement sous 2 °C ?", ans: "l'Accord de Paris", wrongs: ["le traité de Rome", "le protocole de Montréal", "les accords d'Évian"], exp: "L'Accord de Paris engage les États signataires via des contributions déterminées au niveau national." },
        ];
        const items = norm === '1ere' ? items1ere : itemsTerminale;
        const deck = seededShuffle(items, 'hggsp-proc:' + norm + ':v' + variant);
        const pick = deck[(Math.floor(index / 2) + variant * 3) % deck.length];
        const wrongs = uniqueStringWrongs(pick.ans, pick.wrongs);
        const { opts, correct } = shuffleOptions([pick.ans, ...wrongs], 0, rng);
        return {
            type: 'qcm',
            title: 'Niveau ' + (index + 1),
            q: pick.q,
            opts,
            correct,
            exp: pick.exp
        };
    }

    /**
     * Générateur procédural pour Droit & Économie (STMG / CIEL / BTS CEJM) : taux de chômage,
     * pouvoir d'achat (revenu nominal − inflation), compétences juridictionnelles et notions CEJM.
     *
     * @param {number} index - Indice du niveau (0-based).
     * @param {string} norm - Niveau scolaire normalisé.
     * @param {number} variant - Numéro de variante.
     * @param {function(): number} rng - PRNG déterministe.
     * @returns {Object} Leçon QCM de droit-économie.
     */
    function generateDroitEcoLesson(index, norm, variant, rng) {
        const kinds = ['taux_chomage', 'pouvoir_achat', 'juridiction', 'contrat_clause'];
        const pIdx = procIdx(index, variant);
        const subIdx = Math.floor(pIdx / kinds.length);
        const kind = kinds[pIdx % kinds.length];

        if (kind === 'taux_chomage') {
            const actifs = [20, 25, 30][Math.floor(rng() * 3)]; // millions
            const taux = [6, 8, 10][Math.floor(rng() * 3)]; // %
            const chomeurs = (actifs * taux) / 100;
            const cStr = String(chomeurs).replace('.', ',');
            const wrongs = uniqueWrongs(taux, [taux + 2, Math.max(2, taux - 2), taux * 2, actifs], false).map(n => `${n} %`);
            const { opts, correct } = shuffleOptions([`${taux} %`, ...wrongs], 0, rng);
            return {
                type: 'qcm',
                title: 'Niveau ' + (index + 1),
                q: `En économie, un pays compte ${actifs} millions d'actifs (occupés + chômeurs) dont ${cStr} millions de chômeurs au sens du BIT. Quel est le taux de chômage ?`,
                opts,
                correct,
                exp: `Taux de chômage = (Chômeurs / Population active) × 100 = (${cStr} / ${actifs}) × 100 = ${taux} %.`
            };
        }
        if (kind === 'pouvoir_achat') {
            const hausseRevenu = [3, 4, 5, 6][Math.floor(rng() * 4)];
            const inflation = [1, 2, 3][Math.floor(rng() * 3)];
            const gain = hausseRevenu - inflation;
            const wrongs = uniqueWrongs(gain, [hausseRevenu + inflation, gain + 2, gain - 1, inflation], true).map(n => `${n >= 0 ? '+' : ''}${n} %`);
            const { opts, correct } = shuffleOptions([`${gain >= 0 ? '+' : ''}${gain} %`, ...wrongs], 0, rng);
            return {
                type: 'qcm',
                title: 'Niveau ' + (index + 1),
                q: `Le revenu disponible d'un ménage augmente de +${hausseRevenu} % sur l'année tandis que l'inflation est de +${inflation} %. Quelle est l'évolution approximative de son pouvoir d'achat ?`,
                opts,
                correct,
                exp: `Évolution du pouvoir d'achat ≈ Évolution du revenu nominal − Inflation = ${hausseRevenu} − ${inflation} = +${gain} %.`
            };
        }
        if (kind === 'juridiction') {
            const cas = [
                { litige: "un litige lié à la rupture d'un contrat de travail entre un salarié et son employeur", jur: "le Conseil de prud'hommes" },
                { litige: "un litige commercial entre deux sociétés (ex : inexécution d'un contrat de fourniture)", jur: "le Tribunal de commerce" },
                { litige: "un recours visant à annuler un arrêté municipal ou une décision de l'administration", jur: "le Tribunal administratif" },
                { litige: "un pourvoi vérifiant la bonne application des règles de droit par une cour d'appel civile", jur: "la Cour de cassation" },
            ];
            const pick = cas[subIdx % cas.length];
            const others = cas.filter(c => c.jur !== pick.jur).map(c => c.jur).concat(["la Cour d'assises"]);
            const wrongs = uniqueStringWrongs(pick.jur, others);
            const { opts, correct } = shuffleOptions([pick.jur, ...wrongs], 0, rng);
            return {
                type: 'qcm',
                title: 'Niveau ' + (index + 1),
                q: `En droit français, quelle juridiction est compétente pour trancher ${pick.litige} ?`,
                opts,
                correct,
                exp: `Ce type de contentieux relève de la compétence ${deNom(pick.jur)}.`
            };
        }
        const notions = [
            { terme: "la politique budgétaire de relance", def: "augmenter les dépenses publiques ou réduire les impôts pour soutenir la demande et l'emploi" },
            { terme: "la politique monétaire restrictive", def: "relever les taux d'intérêt directeurs de la banque centrale pour freiner le crédit et l'inflation" },
            { terme: "la responsabilité civile contractuelle", def: "réparer le préjudice causé à son cocontractant par l'inexécution ou le retard d'un contrat" },
            { terme: "le RGPD (Règlement Général sur la Protection des Données)", def: "encadrer la collecte des données personnelles et garantir le consentement et le droit à l'effacement" },
        ];
        const pick = notions[subIdx % notions.length];
        const others = notions.filter(n => n.terme !== pick.terme).map(n => n.terme);
        const wrongs = uniqueStringWrongs(pick.terme, others);
        const { opts, correct } = shuffleOptions([pick.terme, ...wrongs], 0, rng);
        return {
            type: 'qcm',
            title: 'Niveau ' + (index + 1),
            q: `En Droit & Économie (CEJM), quelle notion consiste à ${pick.def} ?`,
            opts,
            correct,
            exp: `Il s'agit ${deNom(pick.terme)}.`
        };
    }

    /**
     * Générateur procédural pour STSS (ST2S / ASSP) : prévalence, incidence épidémiologique,
     * prévention OMS (primaire/secondaire/tertiaire) et branches de la Sécurité sociale.
     *
     * @param {number} index - Indice du niveau (0-based).
     * @param {string} norm - Niveau scolaire normalisé.
     * @param {number} variant - Numéro de variante.
     * @param {function(): number} rng - PRNG déterministe.
     * @returns {Object} Leçon QCM de STSS.
     */
    function generateStssLesson(index, norm, variant, rng) {
        const kinds = ['prevalence', 'incidence', 'prevention_type', 'risque_social'];
        const pIdx = procIdx(index, variant);
        const subIdx = Math.floor(pIdx / kinds.length);
        const kind = kinds[pIdx % kinds.length];

        if (kind === 'prevalence') {
            const pop = [10000, 20000, 50000][Math.floor(rng() * 3)];
            const tauxPourMille = [5, 10, 20, 25][Math.floor(rng() * 4)];
            const cas = (pop * tauxPourMille) / 1000;
            const wrongs = uniqueWrongs(cas, [cas * 2, Math.max(10, Math.round(cas / 2)), cas + 50, pop / 10], false).map(n => `${n} cas`);
            const { opts, correct } = shuffleOptions([`${cas} cas`, ...wrongs], 0, rng);
            return {
                type: 'qcm',
                title: 'Niveau ' + (index + 1),
                q: `En épidémiologie (STSS), dans une ville de ${pop.toLocaleString('fr-FR')} habitants, la prévalence d'une pathologie chronique est de ${tauxPourMille} cas pour 1 000 habitants. Combien de cas sont recensés au total ?`,
                opts,
                correct,
                exp: `Nombre de cas = (${pop.toLocaleString('fr-FR')} / 1 000) × ${tauxPourMille} = ${cas} cas.`
            };
        }
        if (kind === 'incidence') {
            const anciens = [120, 200, 350][Math.floor(rng() * 3)];
            const nouveaux = [30, 50, 80][Math.floor(rng() * 3)];
            const total = anciens + nouveaux;
            const wrongs = uniqueWrongs(nouveaux, [anciens, total, nouveaux * 2, anciens - nouveaux], false).map(n => `${n} nouveaux cas`);
            const { opts, correct } = shuffleOptions([`${nouveaux} nouveaux cas`, ...wrongs], 0, rng);
            return {
                type: 'qcm',
                title: 'Niveau ' + (index + 1),
                q: `Une région comptait ${anciens} patients atteints d'une maladie au 1er janvier et enregistre ${nouveaux} nouveaux diagnostics durant l'année (total = ${total}). Que vaut l'INCIDENCE annuelle ?`,
                opts,
                correct,
                exp: `L'incidence ne compte que les NOUVEAUX cas apparus sur la période (${nouveaux}), tandis que la prévalence compte le total (${total}).`
            };
        }
        if (kind === 'prevention_type') {
            const actions = [
                { act: "une campagne de vaccination et d'éducation à l'hygiène des mains avant toute maladie", niv: "Prévention primaire (éviter l'apparition de la maladie)" },
                { act: "un dépistage organisé précoce (ex : mammographie, test colorectal) pour traiter au plus tôt", niv: "Prévention secondaire (dépister au stade précoce)" },
                { act: "l'éducation thérapeutique et la rééducation fonctionnelle d'un patient chronique pour éviter les rechutes", niv: "Prévention tertiaire (limiter les complications et handicaps)" },
            ];
            const pick = actions[subIdx % actions.length];
            const others = actions.filter(a => a.niv !== pick.niv).map(a => a.niv).concat(["Urgence chirurgicale uniquement"]);
            const wrongs = uniqueStringWrongs(pick.niv, others);
            const { opts, correct } = shuffleOptions([pick.niv, ...wrongs], 0, rng);
            return {
                type: 'qcm',
                title: 'Niveau ' + (index + 1),
                q: `Selon la classification de l'OMS en santé publique (STSS), à quel niveau correspond ${pick.act} ?`,
                opts,
                correct,
                exp: `Cette démarche relève de la ${pick.niv}.`
            };
        }
        const branches = [
            { br: "la branche Maladie (CNAM / CPAM)", role: "rembourser les frais médicaux et verser les indemnités journalières en cas d'arrêt maladie" },
            { br: "la branche Famille (CNAF / CAF)", role: "verser les prestations familiales, aides au logement et soutenir la petite enfance" },
            { br: "la branche Vieillesse (CNAV / CARSAT)", role: "gérer et verser les pensions de retraite par répartition" },
            { br: "la branche Autonomie (CNSA)", role: "accompagner la perte d'autonomie des personnes âgées (APA) et des personnes en situation de handicap" },
        ];
        const pick = branches[subIdx % branches.length];
        const others = branches.filter(b => b.br !== pick.br).map(b => b.br);
        const wrongs = uniqueStringWrongs(pick.br, others);
        const { opts, correct } = shuffleOptions([pick.br, ...wrongs], 0, rng);
        return {
            type: 'qcm',
            title: 'Niveau ' + (index + 1),
            q: `Dans l'organisation de la Sécurité sociale française, quelle branche a pour mission ${deInf(pick.role)} ?`,
            opts,
            correct,
            exp: `Cette mission est assurée par ${pick.br}.`
        };
    }

    /**
     * Générateur procédural pour Biologie & Physiopathologie Humaines (BPH — ST2S / ASSP / STL) :
     * débit cardiaque (FC × VES), débit de perfusion (mL/h), terminologie médicale et imagerie.
     *
     * @param {number} index - Indice du niveau (0-based).
     * @param {string} norm - Niveau scolaire normalisé.
     * @param {number} variant - Numéro de variante.
     * @param {function(): number} rng - PRNG déterministe.
     * @returns {Object} Leçon QCM de BPH.
     */
    function generateBiopathologieLesson(index, norm, variant, rng) {
        const kinds = ['debit_cardiaque', 'debit_perfusion', 'terme_medical', 'imagerie_med'];
        const pIdx = procIdx(index, variant);
        const subIdx = Math.floor(pIdx / kinds.length);
        const kind = kinds[pIdx % kinds.length];

        if (kind === 'debit_cardiaque') {
            const fc = [60, 70, 75, 80][Math.floor(rng() * 4)]; // bpm
            const ves = [70, 80, 90, 100][Math.floor(rng() * 4)]; // mL
            const qMl = fc * ves;
            const qL = Math.round((qMl / 1000) * 100) / 100;
            const qStr = String(qL).replace('.', ',');
            const wrongs = uniqueStringWrongs(`${qStr} L/min`, [
                `${String(Math.round(((fc + ves) / 100) * 100) / 100).replace('.', ',')} L/min`,
                `${String(Math.round((qL + 1.5) * 100) / 100).replace('.', ',')} L/min`,
                `${String(Math.max(1.5, Math.round((qL - 1.2) * 100) / 100)).replace('.', ',')} L/min`,
                `${fc} L/min`
            ]);
            const { opts, correct } = shuffleOptions([`${qStr} L/min`, ...wrongs], 0, rng);
            return {
                type: 'qcm',
                title: 'Niveau ' + (index + 1),
                q: `En physiologie cardiovasculaire (BPH), un patient a une fréquence cardiaque FC = ${fc} battements/min et un volume d'éjection systolique VES = ${ves} mL. Quel est son débit cardiaque Q = FC × VES (en L/min) ?`,
                opts,
                correct,
                exp: `Q = ${fc} × ${ves} = ${qMl} mL/min = ${qStr} L/min.`
            };
        }
        if (kind === 'debit_perfusion') {
            const volMl = [500, 1000][Math.floor(rng() * 2)];
            const heures = [5, 10][Math.floor(rng() * 2)];
            const mlHeure = volMl / heures;
            const wrongs = uniqueWrongs(mlHeure, [mlHeure * 2, Math.max(10, Math.round(mlHeure / 2)), mlHeure + 25, volMl], false).map(n => `${n} mL/h`);
            const { opts, correct } = shuffleOptions([`${mlHeure} mL/h`, ...wrongs], 0, rng);
            return {
                type: 'qcm',
                title: 'Niveau ' + (index + 1),
                q: `En soins infirmiers / ASSP, une poche de perfusion de ${volMl} mL doit être administrée de façon régulière en ${heures} heures. Quel est le débit horaire en mL/h ?`,
                opts,
                correct,
                exp: `Débit = Volume / Durée = ${volMl} mL / ${heures} h = ${mlHeure} mL/h.`
            };
        }
        if (kind === 'terme_medical') {
            const termes = [
                { mot: "tachycardie", sens: "une accélération anormale du rythme cardiaque (> 100 bpm au repos)" },
                { mot: "bradycardie", sens: "un ralentissement du rythme cardiaque (< 60 bpm au repos)" },
                { mot: "hyperglycémie", sens: "un taux de glucose dans le sang supérieur à la valeur normale (> 1,26 g/L à jeun)" },
                { mot: "hypoxie", sens: "une diminution de l'apport de dioxygène aux tissus de l'organisme" },
                { mot: "dyspnée", sens: "une difficulté respiratoire accompagnée d'une sensation d'essoufflement" },
                { mot: "antalgique", sens: "un médicament destiné à diminuer ou supprimer la douleur" },
            ];
            const pick = termes[subIdx % termes.length];
            const others = termes.filter(t => t.mot !== pick.mot).map(t => t.mot);
            const wrongs = uniqueStringWrongs(pick.mot, seededShuffle(others, 'bph:' + index + ':' + variant));
            const { opts, correct } = shuffleOptions([pick.mot, ...wrongs], 0, rng);
            return {
                type: 'qcm',
                title: 'Niveau ' + (index + 1),
                q: `En terminologie médicale (ST2S / ASSP), quel terme désigne ${pick.sens} ?`,
                opts,
                correct,
                exp: `Le terme médical « ${pick.mot} » désigne ${pick.sens}.`
            };
        }
        const techniques = [
            { tech: "l'échographie", principe: "la réflexion d'ultrasons sur les organes (totalement non irradiante)" },
            { tech: "la radiographie standard / le scanner (TDM)", principe: "l'atténuation différentielle des rayons X selon la densité des tissus (os vs tissus mous)" },
            { tech: "l'IRM (Imagerie par Résonance Magnétique)", principe: "l'excitation des atomes d'hydrogène de l'eau par un fort champ magnétique et des ondes radio" },
            { tech: "la scintigraphie", principe: "l'administration d'un traceur faiblement radioactif dont on capte le rayonnement gamma" },
        ];
        const pick = techniques[subIdx % techniques.length];
        const others = techniques.filter(t => t.tech !== pick.tech).map(t => t.tech);
        const wrongs = uniqueStringWrongs(pick.tech, others);
        const { opts, correct } = shuffleOptions([pick.tech, ...wrongs], 0, rng);
        return {
            type: 'qcm',
            title: 'Niveau ' + (index + 1),
            q: `En imagerie médicale (BPH), quelle technique repose sur ${pick.principe} ?`,
            opts,
            correct,
            exp: `C'est le principe physique utilisé par ${pick.tech}.`
        };
    }

    /**
     * Générateur procédural pour Sciences Physiques et Chimiques en Laboratoire (SPCL — STL) :
     * titrage à l'équivalence, rapport frontal CCM (R_f), grandissement optique et Beer-Lambert.
     *
     * @param {number} index - Indice du niveau (0-based).
     * @param {string} norm - Niveau scolaire normalisé.
     * @param {number} variant - Numéro de variante.
     * @param {function(): number} rng - PRNG déterministe.
     * @returns {Object} Leçon QCM de SPCL.
     */
    function generateSpclLesson(index, norm, variant, rng) {
        const kinds = ['titrage_eq', 'ccm_rf', 'grandissement', 'beer_lambert'];
        const pIdx = procIdx(index, variant);
        const kind = kinds[pIdx % kinds.length];

        if (kind === 'titrage_eq') {
            const cb = [1, 2, 5][Math.floor(rng() * 3)] / 10; // 0.1, 0.2, 0.5 mol/L
            const ve = [10, 15, 20][Math.floor(rng() * 3)]; // mL
            const va = 10; // mL
            const ca = Math.round((cb * ve / va) * 100) / 100;
            const caStr = String(ca).replace('.', ',');
            const cbStr = String(cb).replace('.', ',');
            const wrongs = uniqueStringWrongs(`${caStr} mol/L`, [
                `${String(Math.round((ca * 2) * 100) / 100).replace('.', ',')} mol/L`,
                `${String(Math.round((ca / 2) * 100) / 100).replace('.', ',')} mol/L`,
                `${String(Math.round((ca + 0.15) * 100) / 100).replace('.', ',')} mol/L`,
                `${ve} mol/L`
            ]);
            const { opts, correct } = shuffleOptions([`${caStr} mol/L`, ...wrongs], 0, rng);
            return {
                type: 'qcm',
                title: 'Niveau ' + (index + 1),
                q: `En chimie analytique (SPCL / STL), on titre V_A = ${va} mL d'acide par une base de concentration C_B = ${cbStr} mol/L (réaction 1:1). L'équivalence est atteinte pour V_E = ${ve} mL. Que vaut C_A = (C_B × V_E) / V_A ?`,
                opts,
                correct,
                exp: `À l'équivalence C_A × V_A = C_B × V_E, donc C_A = (${cbStr} × ${ve}) / ${va} = ${caStr} mol/L.`
            };
        }
        if (kind === 'ccm_rf') {
            const D = 10; // cm (front du solvant)
            const d = [2, 4, 5, 6, 8][Math.floor(rng() * 5)]; // cm
            const rf = Math.round((d / D) * 100) / 100;
            const rfStr = String(rf).replace('.', ',');
            const wrongs = uniqueStringWrongs(rfStr, [
                String(Math.round((D / d) * 100) / 100).replace('.', ','),
                String(Math.min(0.95, Math.round((rf + 0.15) * 100) / 100)).replace('.', ','),
                String(Math.max(0.05, Math.round((rf - 0.15) * 100) / 100)).replace('.', ','),
                '1,5'
            ]);
            const { opts, correct } = shuffleOptions([rfStr, ...wrongs], 0, rng);
            return {
                type: 'qcm',
                title: 'Niveau ' + (index + 1),
                q: `Lors d'une chromatographie sur couche mince (CCM), une espèce chimique parcourt d = ${d} cm tandis que le front de l'éluant parcourt D = ${D} cm. Quel est son rapport frontal R_f = d / D ?`,
                opts,
                correct,
                exp: `R_f = d / D = ${d} / ${D} = ${rfStr} (toujours compris entre 0 et 1).`
            };
        }
        if (kind === 'grandissement') {
            const ab = [2, 4, 5][Math.floor(rng() * 3)]; // cm
            const a1b1 = ab * [2, 3, 4][Math.floor(rng() * 3)]; // cm
            const gamma = a1b1 / ab;
            const wrongs = uniqueWrongs(gamma, [a1b1 + ab, a1b1 - ab, gamma + 2, gamma * 2], false).map(n => `×${n}`);
            const { opts, correct } = shuffleOptions([`×${gamma}`, ...wrongs], 0, rng);
            return {
                type: 'qcm',
                title: 'Niveau ' + (index + 1),
                q: `En optique de laboratoire (SPCL), un objet de taille AB = ${ab} cm donne à travers une lentille convergente une image de taille A'B' = ${a1b1} cm. Que vaut la valeur absolue du grandissement |γ| = A'B' / AB ?`,
                opts,
                correct,
                exp: `|γ| = A'B' / AB = ${a1b1} / ${ab} = ×${gamma}.`
            };
        }
        const cMmol = [2, 4, 5, 8][Math.floor(rng() * 4)];
        const k = 0.15;
        const abs = Math.round(k * cMmol * 100) / 100;
        const absStr = String(abs).replace('.', ',');
        const wrongs = uniqueStringWrongs(absStr, [
            String(Math.round((abs * 2) * 100) / 100).replace('.', ','),
            String(Math.round((abs + 0.25) * 100) / 100).replace('.', ','),
            String(cMmol),
            '0,05'
        ]);
        const { opts, correct } = shuffleOptions([absStr, ...wrongs], 0, rng);
        return {
            type: 'qcm',
            title: 'Niveau ' + (index + 1),
            q: `En spectrophotométrie (loi de Beer-Lambert : A = k × C avec k = 0,15 L/mmol), quelle est l'absorbance A d'une solution de concentration C = ${cMmol} mmol/L ?`,
            opts,
            correct,
            exp: `A = 0,15 × ${cMmol} = ${absStr} (sans unité).`
        };
    }

    /**
     * Générateur procédural pour Ressources Humaines & Communication (STMG / BTS MCO / CG / STHR) :
     * turn-over, absentéisme, coût global employeur et concepts/instances RH (Herzberg, Rogers, GEPP, CSE).
     *
     * @param {number} index - Indice du niveau (0-based).
     * @param {string} norm - Niveau scolaire normalisé.
     * @param {number} variant - Numéro de variante.
     * @param {function(): number} rng - PRNG déterministe.
     * @returns {Object} Leçon QCM de RH et communication.
     */
    function generateRhCommLesson(index, norm, variant, rng) {
        const kinds = ['turnover', 'absenteisme', 'cout_salaire', 'motivation'];
        const pIdx = procIdx(index, variant);
        const subIdx = Math.floor(pIdx / kinds.length);
        const kind = kinds[pIdx % kinds.length];

        if (kind === 'turnover') {
            const eff = [50, 100, 200][Math.floor(rng() * 3)];
            const taux = [6, 8, 10, 12][Math.floor(rng() * 4)];
            const mouvements = (eff * taux) / 100; // (départs + arrivées)/2
            const wrongs = uniqueWrongs(taux, [taux * 2, Math.max(2, taux - 3), taux + 5, eff], false).map(n => `${n} %`);
            const { opts, correct } = shuffleOptions([`${taux} %`, ...wrongs], 0, rng);
            return {
                type: 'qcm',
                title: 'Niveau ' + (index + 1),
                q: `En gestion des ressources humaines (RHC), une entreprise de ${eff} salariés enregistre une moyenne de ${mouvements} mouvements [(départs + embauches) / 2] sur l'année. Quel est son taux de rotation du personnel (turn-over) ?`,
                opts,
                correct,
                exp: `Turn-over = (Mouvements moyens / Effectif moyen) × 100 = (${mouvements} / ${eff}) × 100 = ${taux} %.`
            };
        }
        if (kind === 'absenteisme') {
            const joursTheo = [1000, 2000][Math.floor(rng() * 2)];
            const taux = [3, 4, 5, 6][Math.floor(rng() * 4)];
            const joursAbs = (joursTheo * taux) / 100;
            const wrongs = uniqueWrongs(taux, [taux + 3, Math.max(1, taux - 2), taux * 2, 100 - taux], false).map(n => `${n} %`);
            const { opts, correct } = shuffleOptions([`${taux} %`, ...wrongs], 0, rng);
            return {
                type: 'qcm',
                title: 'Niveau ' + (index + 1),
                q: `Sur un mois représentant ${joursTheo} jours théoriques travaillés, le tableau de bord social recense ${joursAbs} jours d'absence. Quel est le taux d'absentéisme ?`,
                opts,
                correct,
                exp: `Taux d'absentéisme = (${joursAbs} / ${joursTheo}) × 100 = ${taux} %.`
            };
        }
        if (kind === 'cout_salaire') {
            const brut = [2000, 2500, 3000][Math.floor(rng() * 3)];
            const cotPat = Math.round(brut * 0.4);
            const coutTotal = brut + cotPat;
            const wrongs = uniqueWrongs(coutTotal, [brut - cotPat, brut, coutTotal + 400, cotPat], false).map(n => `${n} €`);
            const { opts, correct } = shuffleOptions([`${coutTotal} €`, ...wrongs], 0, rng);
            return {
                type: 'qcm',
                title: 'Niveau ' + (index + 1),
                q: `Un salarié perçoit un salaire brut de ${brut} € et les cotisations sociales patronales s'élèvent à ${cotPat} €. Quel est le coût global du salarié pour l'employeur ?`,
                opts,
                correct,
                exp: `Coût global employeur = Salaire brut + Cotisations patronales = ${brut} + ${cotPat} = ${coutTotal} €.`
            };
        }
        const concepts = [
            { nom: "la théorie bi-factorielle de Frederick Herzberg", desc: "distinguer les facteurs d'hygiène (salaire, conditions) et les facteurs moteurs de motivation (reconnaissance, autonomie)" },
            { nom: "l'écoute active de Carl Rogers", desc: "pratiquer la reformulation, l'empathie et le questionnement ouvert lors d'un entretien professionnel" },
            { nom: "la GEPP (ex-GPEC)", desc: "anticiper l'évolution des métiers et adapter les compétences des salariés par la formation et la mobilité" },
            { nom: "le CSE (Comité Social et Économique)", desc: "représenter les salariés et veiller à la santé, la sécurité et aux conditions de travail dans l'entreprise" },
        ];
        const pick = concepts[subIdx % concepts.length];
        const others = concepts.filter(c => c.nom !== pick.nom).map(c => c.nom);
        const wrongs = uniqueStringWrongs(pick.nom, others);
        const { opts, correct } = shuffleOptions([pick.nom, ...wrongs], 0, rng);
        return {
            type: 'qcm',
            title: 'Niveau ' + (index + 1),
            q: `En Ressources Humaines & Communication (STMG / MCO / CG), quel concept ou instance a pour objet ${deInf(pick.desc)} ?`,
            opts,
            correct,
            exp: `Il s'agit ${deNom(pick.nom)}.`
        };
    }

    /**
     * Générateur procédural pour Architecture & Habitat Durable (AC — STI2D / STD2A / MELEC) :
     * résistance thermique (R = e/λ), flux thermique déperditif, charge sur dalle et normes bâtiment (BIM, RE2020).
     *
     * @param {number} index - Indice du niveau (0-based).
     * @param {string} norm - Niveau scolaire normalisé.
     * @param {number} variant - Numéro de variante.
     * @param {function(): number} rng - PRNG déterministe.
     * @returns {Object} Leçon QCM d'architecture et habitat.
     */
    function generateArchitectureHabitatLesson(index, norm, variant, rng) {
        const kinds = ['res_thermique', 'flux_thermique', 'charge_dalle', 'norme_bat'];
        const pIdx = procIdx(index, variant);
        const subIdx = Math.floor(pIdx / kinds.length);
        const kind = kinds[pIdx % kinds.length];

        if (kind === 'res_thermique') {
            const eMm = [120, 160, 200, 240][Math.floor(rng() * 4)]; // mm -> 0.12 to 0.24 m
            const eM = eMm / 1000;
            const lambda = 0.04; // W/(m·K) laine isolante
            const R = Math.round((eM / lambda) * 10) / 10;
            const rStr = String(R).replace('.', ',');
            const wrongs = uniqueStringWrongs(`${rStr} m²·K/W`, [
                `${String(Math.round((R * 2) * 10) / 10).replace('.', ',')} m²·K/W`,
                `${String(Math.round((R / 2) * 10) / 10).replace('.', ',')} m²·K/W`,
                `${String(Math.round((R + 1.5) * 10) / 10).replace('.', ',')} m²·K/W`,
                `0,04 m²·K/W`
            ]);
            const { opts, correct } = shuffleOptions([`${rStr} m²·K/W`, ...wrongs], 0, rng);
            return {
                type: 'qcm',
                title: 'Niveau ' + (index + 1),
                q: `En thermique de l'habitat (AC / STI2D), on pose une couche d'isolant d'épaisseur e = ${eMm} mm (${String(eM).replace('.', ',')} m) et de conductivité λ = 0,04 W/(m·K). Quelle est sa résistance thermique R = e / λ ?`,
                opts,
                correct,
                exp: `R = e / λ = ${String(eM).replace('.', ',')} / 0,04 = ${rStr} m²·K/W.`
            };
        }
        if (kind === 'flux_thermique') {
            const S = [10, 20, 30][Math.floor(rng() * 3)]; // m²
            const dT = [15, 20][Math.floor(rng() * 2)]; // K
            const R = [2, 4, 5][Math.floor(rng() * 3)]; // m²·K/W
            const phi = (S * dT) / R;
            const wrongs = uniqueWrongs(phi, [phi * 2, S * dT * R, phi + 40, Math.max(10, phi - 25)], false).map(n => `${n} W`);
            const { opts, correct } = shuffleOptions([`${phi} W`, ...wrongs], 0, rng);
            return {
                type: 'qcm',
                title: 'Niveau ' + (index + 1),
                q: `Une paroi de surface S = ${S} m² et de résistance thermique R = ${R} m²·K/W sépare un intérieur et un extérieur avec un écart de température ΔT = ${dT} °C. Quel est le flux thermique déperditif Φ = (S × ΔT) / R ?`,
                opts,
                correct,
                exp: `Φ = (${S} × ${dT}) / ${R} = ${phi} W.`
            };
        }
        if (kind === 'charge_dalle') {
            const surf = [20, 30, 40, 50][Math.floor(rng() * 4)]; // m²
            const qKn = [2, 3, 4][Math.floor(rng() * 3)]; // kN/m²
            const force = surf * qKn;
            const wrongs = uniqueWrongs(force, [surf + qKn, force * 2, Math.round(force / 2), force + 30], false).map(n => `${n} kN`);
            const { opts, correct } = shuffleOptions([`${force} kN`, ...wrongs], 0, rng);
            return {
                type: 'qcm',
                title: 'Niveau ' + (index + 1),
                q: `En structure du bâtiment, un plancher de ${surf} m² supporte une charge d'exploitation uniforme de ${qKn} kN/m². Quelle est la charge totale F = q × S reprise par le plancher ?`,
                opts,
                correct,
                exp: `F = ${qKn} kN/m² × ${surf} m² = ${force} kN.`
            };
        }
        const notions = [
            { nom: "le BIM (Building Information Modeling)", def: "la maquette numérique 3D collaborative centralisant toutes les données techniques d'un ouvrage" },
            { nom: "la réglementation environnementale RE2020", def: "la norme française exigeant la sobriété énergétique, le confort d'été et la réduction de l'empreinte carbone ACV des bâtiments neufs" },
            { nom: "un pont thermique", def: "une zone de discontinuité d'isolation (jonction dalle-façade) provoquant d'importantes pertes de chaleur et de la condensation" },
            { nom: "la conception bioclimatique", def: "orienter le bâtiment (vitrages au sud, espaces tampons au nord, protections solaires) pour tirer parti du climat naturel" },
        ];
        const pick = notions[subIdx % notions.length];
        const others = notions.filter(n => n.nom !== pick.nom).map(n => n.nom);
        const wrongs = uniqueStringWrongs(pick.nom, others);
        const { opts, correct } = shuffleOptions([pick.nom, ...wrongs], 0, rng);
        return {
            type: 'qcm',
            title: 'Niveau ' + (index + 1),
            q: `En Architecture & Habitat Durable (STI2D AC / STD2A / MELEC), que désigne ${pick.def} ?`,
            opts,
            correct,
            exp: `Cette définition correspond ${auNom(pick.nom)}.`
        };
    }

    /**
     * Générateur procédural pour Langues, Littératures & Cultures Étrangères (LLCE) :
     * repères littéraires et civilisationnels anglophones et hispanophones sur deck déterministe.
     *
     * @param {number} index - Indice du niveau (0-based).
     * @param {string} norm - Niveau scolaire normalisé.
     * @param {number} variant - Numéro de variante.
     * @param {function(): number} rng - PRNG déterministe.
     * @returns {Object} Leçon QCM de LLCE.
     */
    function generateLlceLesson(index, norm, variant, rng) {
        const items = [
            { q: "En littérature anglophone (LLCE), quel dramaturge élisabéthain est l'auteur de « Hamlet », « Macbeth » et « Romeo and Juliet » ?", ans: "William Shakespeare", wrongs: ["Charles Dickens", "Oscar Wilde", "John Steinbeck"], exp: "William Shakespeare (1564-1616) est la figure tutélaire du théâtre anglais au Globe Theatre." },
            { q: "Quel roman dystopique de George Orwell (1949) met en scène Big Brother, la Police de la Pensée et le Newspeak (novlangue) ?", ans: "1984 (Nineteen Eighty-Four)", wrongs: ["Brave New World", "Fahrenheit 451", "The Great Gatsby"], exp: "Dans 1984, George Orwell dénonce les dérives totalitaires et la manipulation du langage." },
            { q: "Quelle romancière britannique de l'époque géorgienne a publié « Pride and Prejudice » (Orgueil et Préjugés) en 1813 ?", ans: "Jane Austen", wrongs: ["Mary Shelley", "Virginia Woolf", "Charlotte Brontë"], exp: "Jane Austen peint avec ironie la gentry anglaise et la condition féminine au tournant du XIXe siècle." },
            { q: "En culture hispanique (LLCE Espagnol), quel écrivain colombien, prix Nobel 1982, incarne le « réalisme magique » avec « Cien años de soledad » ?", ans: "Gabriel García Márquez", wrongs: ["Miguel de Cervantes", "Mario Vargas Llosa", "Carlos Ruiz Zafón"], exp: "Cent ans de solitude (1967) raconte l'épopée mythique de la famille Buendía à Macondo." },
            { q: "Quelle artiste peintre mexicaine engagée est célèbre pour ses autoportraits explorant l'identité, la douleur et la culture précolombienne ?", ans: "Frida Kahlo", wrongs: ["Tamara de Lempicka", "Georgia O'Keeffe", "Camille Claudel"], exp: "Frida Kahlo (1907-1954), installée à la Casa Azul de Coyoacán, est une icône majeure de l'art mexicain." },
            { q: "En histoire américaine (LLCE), quel pasteur baptiste a prononcé le discours « I Have a Dream » à Washington le 28 août 1963 pour les droits civiques ?", ans: "Martin Luther King Jr.", wrongs: ["Abraham Lincoln", "Franklin D. Roosevelt", "John F. Kennedy"], exp: "Son combat non-violent a conduit au Civil Rights Act de 1964 et au Voting Rights Act de 1965." },
            { q: "Quel poète et dramaturge espagnol de la « Génération de 27 » a écrit « La casa de Bernarda Alba » et « Romancero gitano » ?", ans: "Federico García Lorca", wrongs: ["Antonio Machado", "Pedro Calderón de la Barca", "Lope de Vega"], exp: "Federico García Lorca (1898-1936) allie tradition andalouse et avant-garde poétique." },
            { q: "Quel terme désigne l'organisation intergouvernementale regroupant 56 États majoritairement issus de l'ancien Empire britannique ?", ans: "le Commonwealth of Nations", wrongs: ["l'Union européenne", "l'ALENA / ACEUM", "le Mercosur"], exp: "Le Commonwealth rassemble plus de 2,5 milliards de citoyens autour de liens historiques et linguistiques." },
            { q: "En littérature gothique anglaise (1818), quelle autrice a créé le personnage de Victor Frankenstein et de sa créature ?", ans: "Mary Shelley", wrongs: ["Emily Brontë", "Agatha Christie", "Doris Lessing"], exp: "Frankenstein; or, The Modern Prometheus interroge la démesure scientifique (hubris)." },
            { q: "En civilisation espagnole, comment appelle-t-on le retour pacifique à la démocratie après la mort de Franco en 1975 et la Constitution de 1978 ?", ans: "la Transición española (Transition démocratique)", wrongs: ["la Reconquista", "la Movida seule", "le Siècle d'Or"], exp: "La Transition démocratique (1975-1982) rétablit les libertés publiques et une monarchie parlementaire." },
        ];
        const deck = seededShuffle(items, 'llce-proc:' + norm + ':v' + variant);
        const pick = deck[(Math.floor(index / 2) + variant * 3) % deck.length];
        const wrongs = uniqueStringWrongs(pick.ans, pick.wrongs);
        const { opts, correct } = shuffleOptions([pick.ans, ...wrongs], 0, rng);
        return {
            type: 'qcm',
            title: 'Niveau ' + (index + 1),
            q: pick.q,
            opts,
            correct,
            exp: pick.exp
        };
    }

    /**
     * Générateur procédural pour Prévention, Santé & Environnement (PSE — Bac Pro / STHR / STAV / CIEL) :
     * acoustique (+3 dB par doublement), étapes SST (Protéger→Secourir), hiérarchie L4121-2 et gestion de l'eau.
     *
     * @param {number} index - Indice du niveau (0-based).
     * @param {string} norm - Niveau scolaire normalisé.
     * @param {number} variant - Numéro de variante.
     * @param {function(): number} rng - PRNG déterministe.
     * @returns {Object} Leçon QCM de PSE.
     */
    function generatePseLesson(index, norm, variant, rng) {
        const kinds = ['bruit_db', 'sst_etape', 'risque_pro', 'eau_conso'];
        const pIdx = procIdx(index, variant);
        const subIdx = Math.floor(pIdx / kinds.length);
        const kind = kinds[pIdx % kinds.length];

        if (kind === 'bruit_db') {
            const baseDb = [80, 83, 85, 90][Math.floor(rng() * 4)];
            const totalDb = baseDb + 3; // Doubler la source sonore ajoute +3 dB
            const wrongs = uniqueWrongs(totalDb, [baseDb * 2, baseDb + 10, baseDb, baseDb + 6], false).map(n => `${n} dB(A)`);
            const { opts, correct } = shuffleOptions([`${totalDb} dB(A)`, ...wrongs], 0, rng);
            return {
                type: 'qcm',
                title: 'Niveau ' + (index + 1),
                q: `En acoustique et prévention du bruit (PSE), une machine d'atelier émet ${baseDb} dB(A). Sachant que doubler l'intensité sonore ajoute +3 dB(A) (échelle logarithmique), quel est le niveau sonore de deux machines identiques côte à côte ?`,
                opts,
                correct,
                exp: `Les décibels ne s'additionnent pas arithmétiquement : doubler la source sonore ajoute +3 dB, soit ${baseDb} + 3 = ${totalDb} dB(A).`
            };
        }
        if (kind === 'sst_etape') {
            const etapes = [
                { rang: "1ère action (Protéger)", action: "analyser les dangers persistants et supprimer ou isoler le risque sans s'exposer soi-même" },
                { rang: "2ème action (Examiner)", action: "observer la victime (saignement abondant, étouffement, conscience, respiration) pour repérer les signes vitaux" },
                { rang: "3ème action (Faire alerter / Alerter)", action: "transmettre aux secours (15 SAMU, 18 Pompiers, 112) un message précis (lieu, nature de l'accident, état de la victime)" },
                { rang: "4ème action (Secourir)", action: "pratiquer les gestes de premiers secours adaptés (compression directe, PLS, RCP + défibrillateur DAE)" },
            ];
            const pick = etapes[subIdx % etapes.length];
            const others = etapes.filter(e => e.rang !== pick.rang).map(e => e.rang);
            const wrongs = uniqueStringWrongs(pick.rang, others);
            const { opts, correct } = shuffleOptions([pick.rang, ...wrongs], 0, rng);
            return {
                type: 'qcm',
                title: 'Niveau ' + (index + 1),
                q: `En secourisme au travail (SST / PSE), à quelle étape de l'intervention correspond le fait ${deInf(pick.action)} ?`,
                opts,
                correct,
                exp: `L'ordre impératif SST est : 1. Protéger → 2. Examiner → 3. Faire alerter → 4. Secourir (${pick.rang}).`
            };
        }
        if (kind === 'risque_pro') {
            const principes = [
                { mesure: "remplacer un solvant toxique par un produit à base d'eau non dangereux", type: "la suppression ou substitution du risque à la source (prévention intrinsèque)" },
                { mesure: "installer une hotte d'aspiration ou un carter de sécurité sur une machine pour protéger tous les opérateurs", type: "la protection collective (prioritaire sur l'EPI)" },
                { mesure: "porter des gants isolants, des chaussures de sécurité S3 et des bouchons d'oreilles moulés", type: "la protection individuelle (EPI)" },
                { mesure: "afficher les consignes de sécurité et former les salariés aux gestes et postures (PRAP)", type: "l'information et la formation des opérateurs" },
            ];
            const pick = principes[subIdx % principes.length];
            const others = principes.filter(p => p.type !== pick.type).map(p => p.type);
            const wrongs = uniqueStringWrongs(pick.type, others);
            const { opts, correct } = shuffleOptions([pick.type, ...wrongs], 0, rng);
            return {
                type: 'qcm',
                title: 'Niveau ' + (index + 1),
                q: `En prévention des risques professionnels (Code du travail, article L4121-2), à quel niveau de prévention correspond le fait de ${pick.mesure} ?`,
                opts,
                correct,
                exp: `Cette mesure relève de ${pick.type}.`
            };
        }
        const debitLMin = [6, 8, 10, 12][Math.floor(rng() * 4)];
        const min = [5, 10][Math.floor(rng() * 2)];
        const totalL = debitLMin * min;
        const wrongs = uniqueWrongs(totalL, [debitLMin + min, totalL * 2, Math.round(totalL / 2), totalL + 25], false).map(n => `${n} L`);
        const { opts, correct } = shuffleOptions([`${totalL} L`, ...wrongs], 0, rng);
        return {
            type: 'qcm',
            title: 'Niveau ' + (index + 1),
            q: `En gestion durable de la ressource en eau (PSE), une douche équipée d'un mousseur économe a un débit de ${debitLMin} L/min. Quel volume d'eau potable consomme une douche de ${min} minutes ?`,
            opts,
            correct,
            exp: `Volume = Débit × Durée = ${debitLMin} L/min × ${min} min = ${totalL} L.`
        };
    }

    /* ==========================================================================
       2. BANQUES DE FAITS CIBLÉES PAR CLASSE (FACT_BANKS)
       Regroupe 42 matières factuelles (Maths étant 100 % procédural).
       Schéma d'entrée :
       - `q`       : énoncé de la question
       - `type`    : 'qcm' (défaut) | 'vrai_faux' | 'reponse_courte'
       - `correct` : bonne réponse (string ou boolean pour vrai_faux)
       - `wrongs`  : distracteurs QCM (3+)
       - `accepted`: variantes acceptées pour 'reponse_courte'
       - `levels`  : classes autorisées (ex. ['6eme','5eme'] ou ['1ere','terminale'])
       - `exp`     : explication pédagogique affichée après validation
       ========================================================================== */

    const FACT_BANKS = {
        francais: [
            // 6ème
            { q: "Quelle est la classe grammaticale du mot « gentiment » ?", correct: "adverbe", wrongs: ["adjectif", "nom", "verbe"], levels: ['6eme', '5eme'], exp: "Les mots terminés en -ment sont très généralement des adverbes de manière." },
            { q: "Quel est le pluriel du mot « cheval » ?", correct: "chevaux", wrongs: ["chevals", "chevaus", "chevales"], levels: ['6eme'], exp: "La plupart des noms en -al font leur pluriel en -aux." },
            { q: "Dans « Le chat noir dort », quelle est la fonction du mot « noir » ?", correct: "épithète", wrongs: ["attribut", "sujet", "complément d'objet"], levels: ['6eme', '5eme'], exp: "« Noir » est directement rattaché au nom qu'il qualifie, c'est une épithète." },
            { q: "Quel est l'antonyme de « généreux » ?", correct: "avare", wrongs: ["joyeux", "courageux", "loyal"], levels: ['6eme'], exp: "Un avare refuse de dépenser ou de partager." },
            { q: "Conjugue « chanter » à la 1ère personne du pluriel au présent de l'indicatif.", correct: "nous chantons", wrongs: ["nous chantions", "nous chanterons", "nous chantez"], levels: ['6eme'], exp: "La terminaison du présent avec 'nous' pour le 1er groupe est -ons." },
            { q: "Quel mot est un déterminant possessif ?", correct: "notre", wrongs: ["nous", "le", "cet"], levels: ['6eme', '5eme'], exp: "« Notre » indique l'appartenance devant un nom." },
            { q: "Quel est le synonyme du mot « périlleux » ?", correct: "dangereux", wrongs: ["agréable", "rapide", "calme"], levels: ['6eme', '5eme'], exp: "Périlleux et dangereux expriment tous deux la présence d'un danger." },
            { type: 'vrai_faux', q: "Le verbe 'courir' appartient au troisième groupe de conjugaison.", correct: true, levels: ['6eme', '5eme'], exp: "Vrai : courir a un participe présent en -ant (courant) sans -issant, il est du 3e groupe." },
            // 5ème
            { q: "Dans « Le chevalier brandit son épée », que représente « son épée » ?", correct: "le COD", wrongs: ["le sujet", "le COI", "un complément de lieu"], levels: ['5eme'], exp: "Il brandit quoi ? son épée (Complément d'Objet Direct)." },
            { q: "À quel temps est conjugué le verbe dans « Il courut vers le château » ?", correct: "au passé simple", wrongs: ["à l'imparfait", "au présent", "au plus-que-parfait"], levels: ['5eme', '4eme'], exp: "« Courut » est la 3e personne du passé simple du verbe courir." },
            { q: "Comment accorde-t-on : « Les fillettes sont ___ » ?", correct: "parties", wrongs: ["parti", "partie", "partis"], levels: ['5eme', '6eme'], exp: "Avec l'auxiliaire être, accord en genre et en nombre avec le sujet féminin pluriel." },
            { q: "Quel mot désigne le compagnon d'armes d'un chevalier au Moyen Âge ?", correct: "un écuyer", wrongs: ["un troubadour", "un serf", "un bailli"], levels: ['5eme'], exp: "L'écuyer portait le bouclier (écu) et assistait le chevalier." },
            { q: "Quelle proposition contient un homophone correctement orthographié ?", correct: "Où vas-tu ?", wrongs: ["Ou vas-tu ?", "Tu prends du café où du thé ?", "La ville ou je vis."], levels: ['5eme', '6eme'], exp: "« Où » avec accent indique le lieu ; « ou » sans accent exprime le choix." },
            { type: 'vrai_faux', q: "Dans un conte médiéval, un troubadour est un poète et musicien itinérant.", correct: true, levels: ['5eme'], exp: "Vrai : les troubadours composaient des chansons d'amour courtois." },
            // 4ème
            { q: "Dans « La femme qui porte un manteau », quel mot est le pronom relatif ?", correct: "qui", wrongs: ["la", "porte", "un"], levels: ['4eme', '3eme'], exp: "« Qui » introduit la proposition subordonnée relative." },
            { q: "Quelle figure de style compare sans outil de comparaison dans « Cet homme est un lion » ?", correct: "la métaphore", wrongs: ["la comparaison", "la litote", "l'hyperbole"], levels: ['4eme', '3eme'], exp: "Sans 'comme' ou 'tel', l'assimilation directe est une métaphore." },
            { q: "Quel auteur du XIXe siècle est célèbre pour ses nouvelles fantastiques comme « Le Horla » ?", correct: "Guy de Maupassant", wrongs: ["Victor Hugo", "Molière", "Rabelais"], levels: ['4eme'], exp: "Maupassant excelle dans le fantastique psychologique." },
            { q: "À la voix passive, quelle est la phrase correcte pour « Le chat mange la souris » ?", correct: "La souris est mangée par le chat.", wrongs: ["La souris mange le chat.", "Le chat est mangé par la souris.", "La souris a mangé le chat."], levels: ['4eme'], exp: "Le COD devient sujet et le sujet devient complément d'agent." },
            { q: "Quel mode exprime une action incertaine ou soumise à condition ?", correct: "le conditionnel", wrongs: ["l'indicatif", "l'impératif", "l'infinitif"], levels: ['4eme', '3eme'], exp: "Le conditionnel traduit le potentiel, l'irréel ou l'hypothèse." },
            // 3ème (Brevet)
            { q: "Dans le discours indirect au passé, que devient « Je viens » ?", correct: "qu'il venait", wrongs: ["qu'il vient", "qu'il viendra", "qu'il vînt"], levels: ['3eme'], exp: "Concordance des temps : le présent devient de l'imparfait." },
            { q: "Quelle figure de style consiste à répéter un mot en début de vers ou de phrase ?", correct: "l'anaphore", wrongs: ["l'oxymore", "le chiasme", "la métonymie"], levels: ['3eme', '2nde'], exp: "L'anaphore crée un effet de rythme et d'insistance." },
            { q: "Quel connecteur logique introduit une conséquence ?", correct: "donc", wrongs: ["parce que", "mais", "bien que"], levels: ['3eme'], exp: "« Donc » marque la conséquence d'une prémisse." },
            { q: "Quel genre littéraire correspond au récit de la vie d'un auteur écrit par lui-même ?", correct: "l'autobiographie", wrongs: ["la biographie", "l'épopée", "le conte"], levels: ['3eme', '2nde'], exp: "Auto (soi-même) + bio (vie) + graphie (écriture)." },
            { q: "Quelle figure de style oppose deux termes contradictoires dans une même expression (ex: « Une obscure clarté ») ?", correct: "un oxymore", wrongs: ["une hyperbole", "un euphémisme", "une prétérition"], levels: ['3eme', '2nde'], exp: "L'oxymore réunit deux mots de sens opposé côte à côte." },
            // 2nde
            { q: "En versification, comment appelle-t-on un vers de 12 syllabes ?", correct: "un alexandrin", wrongs: ["un décasyllabe", "un octosyllabe", "un hémistiche"], levels: ['2nde', '1ere'], exp: "L'alexandrin est le vers noble de la poésie classique française." },
            { q: "Quel registre cherche à susciter la pitié et l'attendrissement du lecteur ?", correct: "le registre pathétique", wrongs: ["le registre tragique", "le registre polémique", "le registre comique"], levels: ['2nde'], exp: "Du grec pathos (souffrance, émotion forte)." },
            { q: "Quelle figure de style atténue une réalité choquante (ex: « Il nous a quittés » pour « Il est mort ») ?", correct: "un euphémisme", wrongs: ["une litote", "une anaphore", "une prétérition"], levels: ['2nde', '1ere'], exp: "L'euphémisme adoucit l'expression d'une idée pénible." },
            { q: "Dans une pièce de théâtre, comment appelle-t-on les indications scéniques données par l'auteur ?", correct: "les didascalies", wrongs: ["les répliques", "les tirades", "les apartés"], levels: ['2nde', '1ere'], exp: "Les didascalies guident la mise en scène, le ton et les mouvements." },
            // 1ère (Bac de Français)
            { q: "Quel poète est l'auteur du recueil « Les Fleurs du Mal » (1857) ?", correct: "Charles Baudelaire", wrongs: ["Arthur Rimbaud", "Paul Verlaine", "Stéphane Mallarmé"], levels: ['1ere', 'terminale'], exp: "Baudelaire y explore la tension entre Spleen et Idéal." },
            { q: "Quelle figure de style dit le moins pour faire entendre le plus (ex: « Va, je ne te hais point ») ?", correct: "la litote", wrongs: ["l'hyperbole", "la métonymie", "le chiasme"], levels: ['1ere', '2nde'], exp: "La litote renforce le propos en feignant de l'atténuer." },
            { q: "Quel mouvement littéraire du XVIe siècle place l'être humain et le savoir au centre des préoccupations ?", correct: "l'humanisme", wrongs: ["les Lumières", "le romantisme", "le symbolisme"], levels: ['1ere'], exp: "Rabelais et Montaigne sont des figures majeures de l'humanisme." },
            // Terminale
            { q: "Quel écrivain et philosophe a rédigé « L'Étranger » et « Le Mythe de Sisyphe » ?", correct: "Albert Camus", wrongs: ["Jean-Paul Sartre", "André Gide", "Marcel Proust"], levels: ['terminale'], exp: "Camus y développe sa philosophie de l'Absurde." },
            { q: "À quel courant théâtral du XXe siècle associe-t-on Samuel Beckett et Eugène Ionesco ?", correct: "le théâtre de l'absurde", wrongs: ["le drame romantique", "la tragédie classique", "le vaudeville"], levels: ['terminale'], exp: "Ce théâtre dénonce l'incohérence et la vacuité du langage humain." },
            { q: "Quel concept désigne la perte de sens et le dégoût existentiel chez Sartre ?", correct: "la Nausée", wrongs: ["le Spleen", "l'Angoisse pure", "le Mal du siècle"], levels: ['terminale'], exp: "Dans le roman 'La Nausée' (1938), Roquentin ressent l'existence brute des choses." },
            // Enrichissements multi-niveaux (programme officiel Collège / Lycée / BTS)
            { q: "Quel écrivain a composé les « Fables » célèbres comme « Le Corbeau et le Renard » ?", correct: "Jean de La Fontaine", wrongs: ["Charles Perrault", "Molière", "Voltaire"], levels: ['6eme', '5eme'], exp: "Jean de La Fontaine publie ses Fables au XVIIe siècle sous Louis XIV." },
            { q: "Dans « Il mange une pomme », quelle est la nature du mot « une » ?", correct: "article indéfini", wrongs: ["article défini", "pronom personnel", "adverbe"], levels: ['6eme'], exp: "Un, une, des sont des articles indéfinis." },
            { q: "Quel dramaturge du XVIIe siècle a écrit « L'Avare » et « Le Malade imaginaire » ?", correct: "Molière", wrongs: ["Jean Racine", "Pierre Corneille", "Beaumarchais"], levels: ['5eme', '4eme', '2nde'], exp: "Molière (Jean-Baptiste Poquelin) est le maître de la comédie classique." },
            { q: "Dans un texte narratif, quel point de vue connaît les pensées de tous les personnages ?", correct: "le point de vue omniscient", wrongs: ["le point de vue interne", "le point de vue externe", "le point de vue neutre"], levels: ['4eme', '3eme', '2nde'], exp: "Le narrateur omniscient sait tout sur tous les personnages et l'intrigue." },
            { q: "Quel romancier du XIXe siècle a écrit « Les Misérables » et « Notre-Dame de Paris » ?", correct: "Victor Hugo", wrongs: ["Émile Zola", "Honoré de Balzac", "Gustave Flaubert"], levels: ['4eme', '3eme'], exp: "Victor Hugo est une figure majeure du romantisme et de l'engagement social." },
            { q: "Quel courant littéraire du XIXe siècle, incarné par Émile Zola, étudie scientifiquement la société et l'hérédité ?", correct: "le naturalisme", wrongs: ["le classicisme", "le surréalisme", "le baroque"], levels: ['2nde', '1ere'], exp: "Zola développe le roman expérimental dans le cycle des Rougon-Macquart." },
            { q: "Quelle figure de style exagère volontairement une réalité (ex : « Mourir de rire ») ?", correct: "l'hyperbole", wrongs: ["la litote", "l'euphémisme", "la métonymie"], levels: ['3eme', '2nde', '1ere'], exp: "L'hyperbole amplifie l'expression pour frapper le lecteur." },
            { q: "Quel poète a composé « Le Dormeur du val » et « Le Bateau ivre » à l'adolescence ?", correct: "Arthur Rimbaud", wrongs: ["Paul Verlaine", "Charles Baudelaire", "Guillaume Apollinaire"], levels: ['1ere', 'terminale'], exp: "Rimbaud renouvelle profondément la poésie moderne dès l'âge de 16 ans." },
            { q: "En rhétorique et culture générale (BTS/Lycée), qu'est-ce qu'une thèse dans un texte argumentatif ?", correct: "l'idée principale défendue par l'auteur", wrongs: ["un exemple illustrant un fait", "le résumé de la conclusion", "une figure d'opposition"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "La thèse est soutenue par des arguments illustrés par des exemples." },
            { q: "Dans une synthèse de documents (BTS / Lycée), quel principe méthodologique est impératif ?", correct: "confronter objectivement les documents sans donner son avis personnel", wrongs: ["recopier chaque texte séparément", "ne citer qu'un seul document", "ajouter de longues anecdotes personnelles"], levels: ['terminale', 'bts1', 'bts2'], exp: "La synthèse croise les idées des documents de façon structurée et objective." },
            // Enrichissement BTS Culture Générale et Expression (CGE)
            { q: "En BTS (épreuve de Culture Générale et Expression), quelle est la principale différence entre la synthèse de documents et l'écriture personnelle ?", correct: "la synthèse reste strictement objective à partir du corpus ; l'écriture personnelle expose un avis argumenté et illustré", wrongs: ["l'écriture personnelle interdit tout exemple personnel", "la synthèse doit exprimer l'opinion du candidat à la 1re personne", "les deux exercices sont strictement identiques"], levels: ['bts1', 'bts2'], exp: "En CGE, la synthèse compare fidèlement les sources sans 'je', tandis que l'écriture personnelle défend une prise de position structurée." },
            { q: "Dans un essai argumentatif de BTS, quel connecteur logique introduit une concession suivie d'une réfutation ?", correct: "certes ... cependant", wrongs: ["d'abord ... ensuite", "car ... donc", "par exemple ... ainsi"], levels: ['terminale', 'bts1', 'bts2'], exp: "La structure « Certes [concession], cependant / mais [réfutation] » nuance et renforce une argumentation." },
            { q: "En méthodologie de la synthèse de documents (BTS), pourquoi faut-il absolument éviter la paraphrase et les citations longues ?", correct: "parce que la synthèse exige de reformuler les idées avec ses propres mots pour croiser efficacement les documents", wrongs: ["parce que les auteurs ne doivent jamais être mentionnés", "parce qu'un seul document suffit pour répondre", "parce que la grammaire n'est pas évaluée"], levels: ['bts1', 'bts2'], exp: "Une bonne synthèse reformule de façon concise les convergences et divergences du corpus." },
            { q: "Qu'est-ce qu'une problématique pertinente dans une introduction de synthèse ou d'écriture personnelle en BTS ?", correct: "une question centrale ouverte à laquelle le développement répond progressivement à travers un plan structuré", wrongs: ["une simple question fermée appelant uniquement oui ou non", "la recopie intégrale du titre du premier document", "une anecdote sans lien avec le thème annuel"], levels: ['terminale', 'bts1', 'bts2'], exp: "La problématique met en tension les enjeux du dossier et guide l'ensemble du plan." },
            { q: "En analyse de presse et d'images (BTS CGE), quelle est la différence entre la dénotation et la connotation d'une image ?", correct: "la dénotation décrit ce qui est objectivement visible ; la connotation analyse les sens implicites, symboliques ou culturels", wrongs: ["la dénotation invente une histoire imaginaire", "la connotation liste uniquement les dimensions en pixels", "les deux notions sont interdites en analyse de corpus"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Analyser une publicité ou une photographie de presse suppose de passer du dénoté (objectif) au connoté (interprétatif)." },
            { q: "Dans un texte argumentatif, quel procédé consiste à faire semblant d'approuver une idée pour mieux la ridiculiser par l'antiphrase ?", correct: "l'ironie", wrongs: ["la tautologie", "le pléonasme", "la périphrase neutre"], levels: ['2nde', '1ere', 'terminale', 'bts1', 'bts2'], exp: "L'ironie repose souvent sur l'antiphrase (dire le contraire de ce que l'on pense) pour exercer un regard critique." },
            { q: "En communication écrite professionnelle (BTS), quel registre de langue est attendu dans un compte rendu, un rapport ou un courrier formel ?", correct: "le registre courant soigné ou soutenu, clair, précis et objectif", wrongs: ["le registre familier avec abréviations SMS", "le registre argotique", "des phrases sans ponctuation"], levels: ['bts1', 'bts2'], exp: "La clarté syntaxique, la précision lexicale et la neutralité sont essentielles en communication professionnelle." },
            { q: "Dans une synthèse de documents (BTS), comment doit-on organiser les paragraphes du développement ?", correct: "par idées thématiques croisant plusieurs documents dans chaque sous-partie, jamais document par document", wrongs: ["un paragraphe par document dans l'ordre du dossier", "en classant uniquement par nombre de pages", "en résumant uniquement le dernier texte"], levels: ['bts1', 'bts2'], exp: "La confrontation permanente des documents (convergences, nuances, oppositions) est le cœur de l'exercice de synthèse." },
            { q: "Dans un conte merveilleux (6ème), comment appelle-t-on le personnage qui aide le héros à réussir sa quête ?", correct: "un adjuvant", wrongs: ["un opposant", "un narrateur externe", "un dramaturge"], levels: ['6eme'], exp: "Dans le schéma actantiel du conte, l'adjuvant aide le héros tandis que l'opposant lui fait obstacle." },
            { q: "Dans la phrase « Les élèves ont terminé leurs exercices », comment s'accorde le participe passé avec l'auxiliaire avoir ?", correct: "il reste invariable (terminé) car le COD est placé après le verbe", wrongs: ["il prend un -s avec le sujet", "il prend -es avec le COD", "il se met toujours au féminin"], levels: ['5eme', '4eme', '3eme'], exp: "Avec l'auxiliaire avoir, le participe passé ne s'accorde jamais avec le sujet, mais uniquement avec le COD placé avant." },
            { q: "Dans une pièce de théâtre classique (2nde/1ère), quelle règle impose un seul lieu, une seule journée et une seule intrigue ?", correct: "la règle des trois unités", wrongs: ["la règle de la césure", "la règle de l'enjambement", "la règle du monologue"], levels: ['2nde', '1ere'], exp: "Le théâtre classique du XVIIe siècle suit les trois unités : unité de lieu, de temps (24 h) et d'action." }
        ],

        histoire: [
            // 6ème
            { q: "En quelle année l'écriture apparaît-elle en Mésopotamie (environ) ?", correct: "3300 av. J.-C.", wrongs: ["1000 av. J.-C.", "an 0", "10000 av. J.-C."], levels: ['6eme'], exp: "L'écriture cunéiforme naît en Mésopotamie vers 3300 avant notre ère." },
            { q: "Dans la Grèce antique, quelle cité est considérée comme le berceau de la démocratie ?", correct: "Athènes", wrongs: ["Sparte", "Mycènes", "Troie"], levels: ['6eme'], exp: "Athènes a instauré l'Ecclésia et l'isonomie au Ve siècle av. J.-C." },
            { q: "Quel homme politique athénien a dirigé la cité lors de son apogée au Ve siècle av. J.-C. ?", correct: "Périclès", wrongs: ["Alexandre le Grand", "Homère", "Solon"], levels: ['6eme'], exp: "Le 'siècle de Périclès' correspond à l'apogée démocratique et artistique d'Athènes." },
            { q: "Qui fut le premier empereur romain ?", correct: "Auguste", wrongs: ["Jules César", "Néron", "Marc Aurèle"], levels: ['6eme'], exp: "Octave prend le titre d'Auguste en 27 avant J.-C." },
            { q: "Quel fleuve traverse l'Égypte antique et permettait l'agriculture grâce à ses crues fertilisantes ?", correct: "le Nil", wrongs: ["l'Euphrate", "le Tigre", "le Jourdain"], levels: ['6eme'], exp: "Hérodote disait que 'l'Égypte est un don du Nil'." },
            // 5ème
            { q: "Qui a été sacré empereur à Rome le jour de Noël en l'an 800 ?", correct: "Charlemagne", wrongs: ["Clovis", "Hugues Capet", "Saint Louis"], levels: ['5eme'], exp: "Le pape Léon III a couronné Charlemagne empereur d'Occident." },
            { q: "Quelle ville était la prestigieuse capitale de l'Empire byzantin ?", correct: "Constantinople", wrongs: ["Rome", "Alexandrie", "Antioche"], levels: ['5eme'], exp: "Anciennement Byzance, conquise par les Ottomans en 1453, elle est officiellement rebaptisée Istanbul en 1930." },
            { q: "Quel roi de France a remporté la bataille de Bouvines en 1214 ?", correct: "Philippe Auguste", wrongs: ["Louis XIV", "François Ier", "Henri IV"], levels: ['5eme'], exp: "Cette victoire a puissamment consolidé l'autorité royale capétienne." },
            { q: "Quelle héroïne a délivré Orléans en 1429 pendant la guerre de Cent Ans ?", correct: "Jeanne d'Arc", wrongs: ["Aliénor d'Aquitaine", "Catherine de Médicis", "Blanche de Castille"], levels: ['5eme'], exp: "Jeanne d'Arc a conduit le dauphin Charles VII à être sacré à Reims." },
            // 4ème
            { q: "En quelle année la Bastille a-t-elle été prise par le peuple parisien ?", correct: "1789", wrongs: ["1799", "1804", "1792"], levels: ['4eme', '2nde'], exp: "Le 14 juillet 1789 marque l'entrée du peuple dans la Révolution française." },
            { q: "Quel roi de France a été exécuté sur la guillotine en janvier 1793 ?", correct: "Louis XVI", wrongs: ["Louis XIV", "Louis XV", "Charles X"], levels: ['4eme', '2nde'], exp: "Condamné par la Convention nationale, Louis XVI est exécuté place de la Révolution." },
            { q: "Quel philosophe des Lumières a dirigé l'Encyclopédie avec d'Alembert ?", correct: "Denis Diderot", wrongs: ["Voltaire", "Rousseau", "Montesquieu"], levels: ['4eme', '2nde'], exp: "L'Encyclopédie visait à rassembler et diffuser tous les savoirs de l'époque." },
            { q: "En quelle année Napoléon Bonaparte se fait-il sacrer empereur des Français ?", correct: "1804", wrongs: ["1799", "1815", "1792"], levels: ['4eme', '1ere'], exp: "Le sacre a eu lieu à Notre-Dame de Paris le 2 décembre 1804." },
            { q: "En quelle année la France abolit-elle définitivement l'esclavage grâce à Victor Schœlcher ?", correct: "1848", wrongs: ["1789", "1804", "1871"], levels: ['4eme', '1ere'], exp: "Le décret du gouvernement provisoire de la IIe République date d'avril 1848." },
            // 3ème (Brevet)
            { q: "En quelle année la Première Guerre mondiale a-t-elle débuté ?", correct: "1914", wrongs: ["1916", "1918", "1912"], levels: ['3eme', '1ere'], exp: "L'attentat de Sarajevo en juin 1914 déclenche l'engrenage des alliances." },
            { q: "Quelle célèbre bataille de 1916 dans la Meuse a symbolisé la résistance française dans l'enfer des tranchées ?", correct: "la bataille de Verdun", wrongs: ["la bataille de la Marne (1914)", "la bataille de Valmy", "la bataille d'Austerlitz"], levels: ['3eme', '1ere'], exp: "Verdun (février-décembre 1916) a fait plus de 300 000 morts et disparus en 10 mois." },
            { q: "Quel général a lancé l'appel à la résistance depuis Londres le 18 juin 1940 ?", correct: "Charles de Gaulle", wrongs: ["Philippe Pétain", "Jean Moulin", "Gaston Doumergue"], levels: ['3eme', 'terminale'], exp: "Cet appel radio fonde la France libre contre l'armistice de Pétain." },
            { q: "En quelle année le mur de Berlin est-il tombé, annonçant la fin de la guerre froide ?", correct: "1989", wrongs: ["1991", "1975", "1985"], levels: ['3eme', 'terminale'], exp: "Le mur s'ouvre dans la nuit du 9 novembre 1989." },
            { q: "En quelle année la Ve République française a-t-elle été instaurée par le général de Gaulle ?", correct: "1958", wrongs: ["1944", "1968", "1946"], levels: ['3eme', 'terminale'], exp: "La Constitution de 1958 renforce considérablement le pouvoir exécutif." },
            // 2nde
            { q: "Quel navigateur a atteint les îles des Caraïbes en octobre 1492 ?", correct: "Christophe Colomb", wrongs: ["Vasco de Gama", "Fernand de Magellan", "Jacques Cartier"], levels: ['2nde'], exp: "Financé par les rois catholiques d'Espagne, il cherchait la route des Indes." },
            { q: "Quel réformateur allemand a placardé ses 95 thèses à Wittenberg en 1517 ?", correct: "Martin Luther", wrongs: ["Jean Calvin", "Érasme", "Thomas More"], levels: ['2nde'], exp: "Cet événement marque la naissance de la Réforme protestante." },
            { q: "Quel roi français a signé l'Édit de Nantes en 1598 pour clore les guerres de religion ?", correct: "Henri IV", wrongs: ["François Ier", "Louis XIV", "Charles IX"], levels: ['2nde'], exp: "L'édit reconnaissait la liberté de culte aux protestants." },
            // 1ère
            { q: "Quelle loi fondamentale de la IIIe République institue la séparation des Églises et de l'État en France ?", correct: "la loi de 1905", wrongs: ["le décret d'Allarde", "la loi Jules Ferry", "la constitution de 1875"], levels: ['1ere'], exp: "La loi du 9 décembre 1905 assure la liberté de conscience et ne salarie aucun culte." },
            { q: "Quel événement révolutionnaire parisien de 1871 s'est achevé lors de la 'Semaine sanglante' ?", correct: "la Commune de Paris", wrongs: ["la Fronde", "les Trois Glorieuses", "la Terreur"], levels: ['1ere'], exp: "L'insurrection a été violemment réprimée par le gouvernement de Thiers." },
            { q: "Quel officier juif français a été victime d'une célèbre erreur judiciaire antisémite en 1894 ?", correct: "Alfred Dreyfus", wrongs: ["Jean Jaurès", "Georges Clemenceau", "Émile Zola"], levels: ['1ere'], exp: "Zola a publié 'J'accuse... !' en 1898 pour dénoncer sa condamnation." },
            // Terminale
            { q: "En quelle année les accords d'Évian ont-ils scellé la fin de la guerre d'Algérie ?", correct: "1962", wrongs: ["1954", "1958", "1968"], levels: ['terminale'], exp: "Signés en mars 1962, ils conduisent à l'indépendance de l'Algérie." },
            { q: "Quelle crise majeure d'octobre 1962 a frôlé la guerre nucléaire entre les USA et l'URSS ?", correct: "la crise des missiles de Cuba", wrongs: ["la crise du canal de Suez", "le blocus de Berlin", "la guerre de Corée"], levels: ['terminale'], exp: "Kennedy et Khrouchtchev ont négocié le retrait des missiles soviétiques." },
            { q: "En quelle année l'URSS a-t-elle été officiellement dissoute ?", correct: "1991", wrongs: ["1989", "1985", "1995"], levels: ['terminale'], exp: "Gorbatchev démissionne le 25 décembre 1991, scellant la fin de l'Union soviétique." },
            // Enrichissements Histoire
            { q: "Dans l'Antiquité, quel grand chef gaulois a mené la coalition contre Jules César à Alésia (-52) ?", correct: "Vercingétorix", wrongs: ["Ambiorix", "Clovis", "Hannibal"], levels: ['6eme'], exp: "Vercingétorix s'est rendu à César après le siège d'Alésia en 52 av. J.-C." },
            { q: "Quel roi de France a fait construire le château de Versailles au XVIIe siècle ?", correct: "Louis XIV", wrongs: ["Louis XVI", "François Ier", "Henri IV"], levels: ['5eme', '2nde'], exp: "Le Roi-Soleil a fait de Versailles le centre de la monarchie absolue." },
            { q: "Quelle pandémie meurtrière du XIVe siècle a décimé environ un tiers de la population européenne ?", correct: "la Peste noire", wrongs: ["le choléra", "la grippe espagnole", "la variole"], levels: ['5eme'], exp: "Arrivée en Europe en 1347, la Peste noire a profondément bouleversé le Moyen Âge." },
            { q: "Quel texte fondateur adopté le 26 août 1789 proclame que « les hommes naissent et demeurent libres et égaux en droits » ?", correct: "la Déclaration des droits de l'homme et du citoyen (DDHC)", wrongs: ["le Code civil", "l'Édit de Nantes", "la Constitution de 1958"], levels: ['4eme', '2nde'], exp: "La DDHC est le socle juridique des libertés fondamentales en France." },
            { q: "En quelle année les femmes obtiennent-elles le droit de vote en France ?", correct: "1944", wrongs: ["1918", "1958", "1936"], levels: ['3eme', 'terminale'], exp: "L'ordonnance du 21 avril 1944 (CFLN d'Alger) accorde le droit de vote aux femmes." },
            { q: "Quelle loi de 1881-1882 rend l'école primaire gratuite, laïque et obligatoire en France ?", correct: "les lois Jules Ferry", wrongs: ["les accords de Matignon", "la loi Veil", "le décret Crémieux"], levels: ['4eme', '1ere'], exp: "Jules Ferry instaure l'école républicaine gratuite, laïque et obligatoire." },
            { q: "En quelle année le traité de Maastricht, fondateur de l'Union européenne, a-t-il été signé ?", correct: "1992", wrongs: ["1957", "1979", "2002"], levels: ['3eme', 'terminale'], exp: "Signé en février 1992 (entré en vigueur en novembre 1993), le traité de Maastricht fonde l'UE et prépare l'euro." },
            { q: "Quel événement d'octobre 1929 à New York a déclenché la Grande Dépression mondiale ?", correct: "le krach boursier de Wall Street", wrongs: ["la révolution russe", "la crise de Suez", "le choc pétrolier"], levels: ['3eme', 'terminale'], exp: "Le « Jeudi noir » (24 octobre 1929) précipite une crise économique mondiale." },
            // Compléments ciblés par classe (étanchéité 6e / 5e / 4e / 3e / 2nde / 1ère / Terminale)
            { q: "À la Préhistoire, comment appelle-t-on le passage progressif des humains à l'agriculture, l'élevage et la sédentarisation ?", correct: "la révolution néolithique", wrongs: ["le Paléolithique supérieur", "l'âge du fer", "la romanisation"], levels: ['6eme'], difficulty: 1, exp: "La révolution néolithique débute vers 10 000 av. J.-C. dans le Croissant fertile." },
            { q: "Dans la Rome antique, quel bâtiment monumental accueillait les combats de gladiateurs à Rome ?", correct: "le Colisée", wrongs: ["le Parthénon", "le Forum de Trajan", "l'Acropole"], levels: ['6eme'], difficulty: 1, exp: "Inauguré en 80 ap. J.-C., le Colisée (amphithéâtre Flavien) pouvait accueillir environ 50 000 spectateurs." },
            { q: "Dans la Grèce antique, quel poète est traditionnellement considéré comme l'auteur de l'Iliade et de l'Odyssée ?", correct: "Homère", wrongs: ["Hérodote", "Sophocle", "Virgile"], levels: ['6eme'], difficulty: 1, exp: "L'Iliade et l'Odyssée sont deux épopées fondatrices de la culture grecque commune." },
            { q: "Dans la société féodale du Moyen Âge, comment appelle-t-on le seigneur qui reçoit un fief en échange de sa fidélité militaire ?", correct: "un vassal", wrongs: ["un serf", "un consul", "un intendant"], levels: ['5eme'], difficulty: 1, exp: "Lors de la cérémonie de l'hommage, le vassal promet fidélité et service armé à son suzerain." },
            { q: "Quel courant intellectuel de la Renaissance (XVe-XVIe siècles), illustré par Érasme, place l'être humain et les textes antiques au centre ?", correct: "l'humanisme", wrongs: ["la scolastique", "le romantisme", "le mercantilisme"], levels: ['5eme', '2nde'], difficulty: 2, exp: "L'humanisme diffuse ses idées en Europe grâce à l'imprimerie inventée par Gutenberg vers 1450." },
            { q: "Quel système économique et maritime des XVIIe-XVIIIe siècles reliait l'Europe, l'Afrique et les Amériques par la traite esclavagiste ?", correct: "le commerce triangulaire", wrongs: ["la route de la soie", "la Hanse", "le libre-échange"], levels: ['4eme', '2nde'], difficulty: 2, exp: "Les navires européens échangeaient des marchandises en Afrique contre des captifs déportés vers les plantations américaines." },
            { q: "Quelle invention perfectionnée par James Watt au XVIIIe siècle est le moteur de la première révolution industrielle ?", correct: "la machine à vapeur", wrongs: ["le moteur à explosion", "la turbine nucléaire", "le télégraphe sans fil"], levels: ['4eme', '1ere'], difficulty: 1, exp: "Alimentée au charbon, la machine à vapeur mécanise les usines textiles, les locomotives et les navires." },
            { q: "Quel traité signé le 28 juin 1919 met officiellement fin à la Première Guerre mondiale avec l'Allemagne ?", correct: "le traité de Versailles", wrongs: ["le traité de Westphalie", "le traité de Rome", "le traité de Tordesillas"], levels: ['3eme', '1ere'], difficulty: 2, exp: "Le traité de Versailles impose à l'Allemagne des pertes territoriales, un désarmement et des réparations financières." },
            { q: "Quel régime autoritaire et collaborationniste, dirigé par le maréchal Pétain, remplace la IIIe République en juillet 1940 ?", correct: "le régime de Vichy", wrongs: ["la Commune de Paris", "le Directoire", "le Consulat"], levels: ['3eme', 'terminale'], difficulty: 2, exp: "Installé à Vichy (1940-1944), l'État français abolit la République et collabore avec l'Allemagne nazie." },
            { q: "Quel texte fondamental signé en 1957 par six pays européens crée la Communauté économique européenne (CEE) ?", correct: "le traité de Rome", wrongs: ["le traité de Maastricht", "le traité de Lisbonne", "les accords de Schengen"], levels: ['3eme', 'terminale'], difficulty: 2, exp: "Signé le 25 mars 1957 par la France, la RFA, l'Italie et le Benelux, il instaure le Marché commun." },
            { q: "En 1689, quel texte anglais limite les pouvoirs du roi et affirme les droits du Parlement (monarchie parlementaire) ?", correct: "le Bill of Rights", wrongs: ["la Magna Carta", "l'Édit de Nantes", "le Code noir"], levels: ['2nde'], difficulty: 2, exp: "Adopté après la Glorieuse Révolution (1688), le Bill of Rights fonde la monarchie parlementaire britannique." },
            { q: "Quelle conférence internationale de 1884-1885 fixe les règles du partage colonial de l'Afrique entre puissances européennes ?", correct: "la conférence de Berlin", wrongs: ["le congrès de Vienne", "la conférence de Yalta", "la conférence de Bandung"], levels: ['1ere'], difficulty: 2, exp: "Réunie à l'initiative de Bismarck, la conférence de Berlin accélère la colonisation de l'Afrique." },
            { q: "Quelle conférence de 1955 en Indonésie réunit les pays nouvellement indépendants d'Asie et d'Afrique autour du non-alignement ?", correct: "la conférence de Bandung", wrongs: ["la conférence de Potsdam", "la conférence de Yalta", "la conférence de San Francisco"], levels: ['terminale'], difficulty: 2, exp: "Bandung (avril 1955) marque l'émergence diplomatique du Tiers-Monde face aux deux blocs de la guerre froide." }
        ],

        geo: [
            // 6ème
            { q: "Combien d'océans principaux compte la planète Terre ?", correct: "5", wrongs: ["3", "7", "4"], levels: ['6eme'], exp: "Pacifique, Atlantique, Indien, Arctique et Austral." },
            { q: "Quelle est la capitale de l'Espagne ?", correct: "Madrid", wrongs: ["Barcelone", "Séville", "Valence"], levels: ['6eme'], exp: "Madrid est la capitale et la plus grande ville d'Espagne." },
            { q: "Quel est le plus grand continent par la superficie et la population ?", correct: "l'Asie", wrongs: ["l'Afrique", "l'Amérique", "l'Europe"], levels: ['6eme'], exp: "L'Asie abrite plus de 4,5 milliards d'habitants." },
            { q: "Quelle chaîne de montagnes abrite le Mont Blanc ?", correct: "les Alpes", wrongs: ["les Pyrénées", "les Vosges", "le Massif central"], levels: ['6eme', '5eme'], exp: "Le Mont Blanc culmine à 4 805,59 m (mesure IGN 2023) dans les Alpes." },
            { q: "Quel est le plus grand désert chaud de la planète ?", correct: "le Sahara", wrongs: ["le désert de Gobi", "le désert d'Atacama", "le Kalahari"], levels: ['6eme'], exp: "Le Sahara s'étend sur plus de 9 millions de km² en Afrique du Nord." },
            // 5ème
            { q: "Comment appelle-t-on la baisse de la fécondité accompagnée d'une baisse de la mortalité ?", correct: "la transition démographique", wrongs: ["l'exode rural", "la métropolisation", "l'étalement urbain"], levels: ['5eme', '2nde'], exp: "Elle fait passer une population d'un régime démographique traditionnel à moderne." },
            { q: "Quelle ressource vitale est souvent qualifiée d'« or bleu » ?", correct: "l'eau douce", wrongs: ["le pétrole", "le gaz", "le blé"], levels: ['5eme'], exp: "L'eau douce ne représente qu'environ 2,5% de toute l'eau sur Terre." },
            { q: "Quel pays est actuellement le plus peuplé du monde ?", correct: "l'Inde", wrongs: ["la Chine", "les États-Unis", "l'Indonésie"], levels: ['5eme', '2nde'], exp: "L'Inde a dépassé la Chine en 2023 avec plus de 1,4 milliard d'habitants." },
            // 4ème
            { q: "Par quel canal artificiel relie-t-on la Méditerranée à la mer Rouge ?", correct: "le canal de Suez", wrongs: ["le canal de Panama", "le détroit de Gibraltar", "le détroit du Bosphore"], levels: ['4eme', 'terminale'], exp: "Inauguré en 1869, le canal de Suez évite de contourner l'Afrique." },
            { q: "Quel terme désigne la concentration croissante des activités sur les littoraux ?", correct: "la littoralisation", wrongs: ["la désertification", "la continentalisation", "la déforestation"], levels: ['4eme', 'terminale'], exp: "Elle est stimulée par le commerce maritime mondial et le tourisme." },
            { q: "Comment qualifie-t-on une ville géante de plus de 10 millions d'habitants ?", correct: "une mégapole", wrongs: ["une mégalopolis", "un technopôle", "une banlieue"], levels: ['4eme', '1ere'], exp: "Exemples : Tokyo, Delhi, Shanghai, São Paulo, Le Caire." },
            // 3ème (Brevet)
            { q: "Quel est le plus long fleuve de France métropolitaine ?", correct: "la Loire", wrongs: ["la Seine", "le Rhône", "la Garonne"], levels: ['3eme', '6eme'], exp: "La Loire mesure 1 006 km de sa source au mont Gerbier-de-Jonc jusqu'à l'Atlantique." },
            { q: "Quelle île de l'océan Indien est un département et région d'outre-mer (DROM) français ?", correct: "La Réunion", wrongs: ["Madagascar", "Maurice", "Tahiti"], levels: ['3eme'], exp: "La Réunion et Mayotte sont les deux DROM français de l'océan Indien." },
            { q: "Quelle institution européenne siège principalement à Strasbourg ?", correct: "le Parlement européen", wrongs: ["la Commission européenne", "la Cour de justice", "la BCE"], levels: ['3eme'], exp: "Les députés européens s'y réunissent pour les sessions plénières." },
            // 2nde
            { q: "Que mesure l'Indicateur de Développement Humain (IDH) créé par le PNUD ?", correct: "le niveau de santé, d'éducation et de revenu", wrongs: ["uniquement la richesse économique brute", "la superficie forestière", "le taux de chômage seul"], levels: ['2nde'], exp: "L'IDH combine espérance de vie, scolarisation et RNB par habitant." },
            { q: "Quelle énergie n'émet pas directement de CO₂ pendant sa production ?", correct: "l'énergie solaire", wrongs: ["le charbon", "le gaz naturel", "le fioul"], levels: ['2nde'], exp: "Le photovoltaïque transforme directement le rayonnement solaire en électricité." },
            // 1ère
            { q: "Quel grand quartier d'affaires francilien concentre sièges sociaux et gratte-ciels ?", correct: "La Défense", wrongs: ["Montparnasse", "Bercy", "Châtelet"], levels: ['1ere'], exp: "La Défense est le premier quartier d'affaires d'Europe par son parc de bureaux." },
            { q: "Comment appelle-t-on l'arrivée de populations aisées dans des quartiers populaires rénovés ?", correct: "la gentrification", wrongs: ["la périurbanisation", "la ghettoïsation", "l'exode rural"], levels: ['1ere'], exp: "La gentrification modifie la composition sociologique d'un quartier." },
            // Terminale
            { q: "Que signifie le sigle ZEE en droit maritime international ?", correct: "Zone Économique Exclusive", wrongs: ["Zone d'Exploitation Européenne", "Zone Écologique Équilibrée", "Zone d'Échange Exceptionnel"], levels: ['terminale'], exp: "Elle s'étend jusqu'à 200 milles nautiques des côtes." },
            { q: "Par quel détroit stratégique transite un tiers du pétrole maritime mondial ?", correct: "le détroit d'Ormuz", wrongs: ["le détroit de Malacca", "le détroit de Béring", "le détroit de Magellan"], levels: ['terminale'], exp: "Il contrôle l'accès au golfe Persique entre l'Iran et Oman." },
            { q: "Quel canal transocéanique traverse l'Amérique centrale ?", correct: "le canal de Panama", wrongs: ["le canal de Suez", "le canal de Corinthe", "le canal du Midi"], levels: ['terminale'], exp: "Il relie l'océan Atlantique et l'océan Pacifique depuis 1914." },
            // Enrichissements Géographie
            { q: "Quelle ligne imaginaire divise la Terre en hémisphère Nord et hémisphère Sud ?", correct: "l'équateur", wrongs: ["le méridien de Greenwich", "le tropique du Cancer", "le cercle polaire"], levels: ['6eme', '5eme'], exp: "L'équateur correspond à la latitude 0°." },
            { q: "Comment nomme-t-on le déplacement durable de populations des campagnes vers les villes ?", correct: "l'exode rural", wrongs: ["la périurbanisation", "la littoralisation", "la gentrification"], levels: ['5eme', '4eme', '1ere'], exp: "L'exode rural accompagne l'industrialisation et la croissance urbaine." },
            { q: "Quel type d'espace associe des emplois de haute technologie, des universités et des laboratoires ?", correct: "un technopôle", wrongs: ["une friche industrielle", "un bocage", "une ZEE"], levels: ['4eme', '3eme', '1ere'], exp: "Exemples en France : Sophia Antipolis ou Paris-Saclay." },
            { q: "Quelle façade maritime mondiale relie les ports de Rotterdam, Anvers et Hambourg ?", correct: "la Northern Range", wrongs: ["la Sun Belt", "la Mégalopolis japonaise", "le détroit de Malacca"], levels: ['4eme', 'terminale'], exp: "La Northern Range est la première façade portuaire d'Europe." },
            { q: "Comment appelle-t-on une grande boîte métallique standardisée utilisée pour le transport intermodal maritime et ferroviaire ?", correct: "un conteneur", wrongs: ["un pétrolier", "une barge", "un silo"], levels: ['4eme', 'terminale'], exp: "La conteneurisation a fortement réduit les coûts du commerce mondial." },
            { q: "Combien de régions compte la France métropolitaine depuis la réforme de 2016 ?", correct: "13 régions", wrongs: ["22 régions", "18 régions", "10 régions"], levels: ['3eme', '1ere'], exp: "La France compte 13 régions métropolitaines et 5 régions d'outre-mer (18 au total)." },
            { q: "Quel phénomène désigne l'extension spatiale des banlieues et communes rurales autour d'une métropole ?", correct: "la périurbanisation", wrongs: ["la désertification", "l'insularité", "la délocalisation"], levels: ['3eme', '1ere', '2nde'], exp: "Elle s'accompagne de migrations pendulaires domicile-travail." },
            { q: "En géographie (6ème), comment appelle-t-on un espace où vivent peu d'habitants par km² (désert, haute montagne, forêt dense) ?", correct: "un espace de faible densité", wrongs: ["une mégalopole", "un quartier d'affaires", "un port à conteneurs"], levels: ['6eme'], exp: "Les déserts chauds, régions polaires et hautes montagnes sont des espaces à fortes contraintes de faible densité." },
            { q: "En 6ème, comment appelle-t-on un quartier d'habitations précaires construit sans autorisation en périphérie de certaines métropoles du Sud ?", correct: "un bidonville (ex : favela, slum)", wrongs: ["un centre historique", "un technopôle", "une zone franche"], levels: ['6eme', '4eme'], exp: "Dans les métropoles à très forte croissance démographique, les bidonvilles manquent souvent d'eau courante et d'équipements." },
            { q: "En 3ème, quels territoires ruraux de faible densité s'étendent du nord-est au sud-ouest de la France métropolitaine ?", correct: "les espaces de faible densité (diagonale des faibles densités)", wrongs: ["la mégalopole européenne", "la Northern Range", "le bassin parisien central"], levels: ['3eme'], exp: "Ces territoires ruraux connaissent des dynamiques contrastées entre déprise agricole et tourisme vert." },
            { q: "En 2nde, quel pays d'Afrique australe est la puissance économique majeure de la région (Johannesburg, Le Cap) ?", correct: "l'Afrique du Sud", wrongs: ["le Maroc", "l'Égypte", "le Sénégal"], levels: ['2nde'], exp: "L'Afrique du Sud est le pôle industriel, minier et financier majeur de l'Afrique australe." },
            { q: "En 1ère, sur quelle partie du territoire chinois se concentrent la majorité de la population et des métropoles (Shanghai, Pékin, Shenzhen) ?", correct: "la Chine littorale (façade est)", wrongs: ["le plateau tibétain (ouest)", "le désert du Taklamakan", "la Mongolie intérieure"], levels: ['1ere'], exp: "La façade littorale orientale concentre les Zones Économiques Spéciales, les grands ports et la richesse du pays." }
        ],

        svt: [
            // 6ème
            { q: "Quel organite cellulaire vert permet la photosynthèse chez les végétaux ?", correct: "le chloroplaste", wrongs: ["le ribosome", "la vacuole", "le noyau"], levels: ['5eme', '2nde'], exp: "Le chloroplaste contient la chlorophylle qui capte l'énergie lumineuse." },
            { q: "Quel gaz les feuilles absorbent-elles principalement pour synthétiser leur matière organique ?", correct: "le dioxyde de carbone (CO₂)", wrongs: ["le dioxygène (O₂)", "l'azote", "l'argon"], levels: ['6eme', '5eme'], exp: "Le CO₂ est combiné à l'eau grâce à la lumière pour fabriquer la matière organique végétale." },
            { q: "Quelle partie de la fleur contient les grains de pollen ?", correct: "l'étamine", wrongs: ["le pistil", "le pétale", "le sépale"], levels: ['6eme'], exp: "L'étamine est l'organe reproducteur mâle de la fleur." },
            { q: "Quel est le premier maillon d'une chaîne alimentaire terrestre ?", correct: "un producteur primaire végétal", wrongs: ["un carnivore", "un décomposeur", "un herbivore"], levels: ['6eme', '5eme'], exp: "Les végétaux chlorophylliens fabriquent leur matière sans consommer d'autres êtres vivants." },
            { q: "Quelle enveloppe fine délimite toute cellule vivante et contrôle les échanges avec l'extérieur ?", correct: "la membrane plasmique", wrongs: ["le squelette osseux", "la cuticule minérale", "le tronc"], levels: ['6eme', '2nde'], exp: "Toute cellule (animale ou végétale) est entourée d'une membrane plasmique renfermant le cytoplasme." },
            { q: "Comment appelle-t-on le passage de la graine à une jeune plantule lorsque l'eau et la température sont favorables ?", correct: "la germination", wrongs: ["la pollinisation", "la fossilisation", "la respiration"], levels: ['6eme'], exp: "Lors de la germination, la graine développe d'abord une radicule puis une tige et des feuilles." },
            // 5ème
            { q: "Quel organe permet aux poissons d'extraire le dioxygène dissous dans l'eau ?", correct: "les branchies", wrongs: ["les poumons", "les trachées", "les opercules"], levels: ['5eme'], exp: "Les lamelles branchiales très vascularisées permettent les échanges gazeux dans l'eau." },
            { q: "Où s'effectue principalement l'absorption des nutriments vers le sang chez l'humain ?", correct: "dans l'intestin grêle", wrongs: ["dans l'estomac", "dans le côlon", "dans le foie"], levels: ['5eme'], exp: "Les villosités de l'intestin grêle offrent une surface d'échange gigantesque." },
            { q: "Quel type de volcanisme émet des coulées de lave fluide sans explosion dévastatrice ?", correct: "le volcanisme effusif", wrongs: ["le volcanisme explosif", "le volcanisme phréatique", "le volcanisme péléen"], levels: ['4eme'], exp: "Les volcans rouges (comme à Hawaï ou au Piton de la Fournaise) sont effusifs." },
            // 4ème
            { q: "Quelle cellule spécialisée conduit l'influx nerveux dans l'organisme ?", correct: "le neurone", wrongs: ["l'hématie", "l'adipocyte", "le lymphocyte"], levels: ['4eme'], exp: "Le neurone transmet des signaux électriques le long de son axone." },
            { q: "Comment nomme-t-on la zone de jonction chimique entre deux neurones ?", correct: "la synapse", wrongs: ["l'axone", "la dendrite", "la gaine de myéline"], levels: ['4eme', 'terminale'], exp: "Les neurotransmetteurs franchissent la fente synaptique." },
            { q: "Quelle hormone mâle est sécrétée par les testicules dès la puberté ?", correct: "la testostérone", wrongs: ["l'œstrogène", "la progestérone", "l'insuline"], levels: ['4eme'], exp: "Elle stimule le développement des caractères sexuels secondaires masculins." },
            // 3ème (Brevet)
            { q: "Combien de chromosomes comporte une cellule humaine non reproductrice saine ?", correct: "46 chromosomes", wrongs: ["23 chromosomes", "48 chromosomes", "44 chromosomes"], levels: ['3eme'], exp: "46 chromosomes répartis en 23 paires." },
            { q: "Quelle macromolécule en forme de double hélice porte le code génétique ?", correct: "l'ADN", wrongs: ["l'ARN", "l'ATP", "le glycogène"], levels: ['3eme', '2nde'], exp: "L'acide désoxyribonucléique porte les gènes." },
            { q: "Comment qualifie-t-on un allèle qui s'exprime même s'il n'est présent qu'en un seul exemplaire ?", correct: "dominant", wrongs: ["récessif", "codominant", "muet"], levels: ['3eme', '2nde'], exp: "Un allèle récessif doit être présent sur les deux chromosomes pour s'exprimer." },
            { q: "Quel globule blanc détruit les corps étrangers par phagocytose ?", correct: "le phagocyte (macrophage)", wrongs: ["la plaquette", "l'hématie", "le neurone"], levels: ['3eme'], exp: "La phagocytose est la première ligne de défense immunitaire non spécifique." },
            // 2nde
            { q: "Quel organite cellulaire produit l'ATP par la respiration cellulaire ?", correct: "la mitochondrie", wrongs: ["le lysosome", "l'appareil de Golgi", "le centrosome"], levels: ['2nde', '1ere'], exp: "La mitochondrie est la 'centrale énergétique' de la cellule aérobie." },
            { q: "Quelles bases azotées s'associent dans l'ADN par complémentarité ?", correct: "A avec T, et C avec G", wrongs: ["A avec C, et T avec G", "A avec U, et C avec T", "A avec G, et T avec C"], levels: ['2nde'], exp: "Adénine-Thymine (2 liaisons H) et Cytosine-Guanine (3 liaisons H)." },
            // 1ère
            { q: "Quelle phase de la mitose sépare les chromatides sœurs vers les pôles opposés ?", correct: "l'anaphase", wrongs: ["la prophase", "la métaphase", "la télophase"], levels: ['1ere'], exp: "Les fuseaux mitotiques tractent les chromatides séparées lors de l'anaphase." },
            { q: "Quel type de lymphocytes sécrète des anticorps spécifiques circulants ?", correct: "les lymphocytes B (plasmocytes)", wrongs: ["les lymphocytes T cytotoxiques", "les macrophages", "les hématies"], levels: ['1ere', 'terminale'], exp: "Les plasmocytes sont issus de la différenciation des lymphocytes B activés." },
            // Terminale
            { q: "Quel mécanisme d'échange de fragments entre chromatides survient en prophase I de méiose ?", correct: "le crossing-over", wrongs: ["la mutation ponctuelle", "la dérive génétique", "l'épissage alternatif"], levels: ['terminale'], exp: "Le brassage intrachromosomique multiplie la diversité génétique des gamètes." },
            { q: "Quel réflexe involontaire contracte un muscle en réponse à son propre étirement ?", correct: "le réflexe myotatique", wrongs: ["le réflexe conditionné", "le réflexe cornéen", "le réflexe nociceptif"], levels: ['terminale'], exp: "Le réflexe rotulien en est l'exemple clinique classique." },
            // Enrichissements SVT
            { q: "Quel être vivant transforme la matière organique morte du sol en matière minérale ?", correct: "un décomposeur (champignon, bactérie, ver)", wrongs: ["un producteur primaire", "un carnivore apex", "un pollinisateur"], levels: ['6eme', '5eme'], exp: "Les décomposeurs recyclent la matière organique dans l'écosystème." },
            { q: "Quel vaisseau sanguin transporte le sang du cœur vers les organes ?", correct: "une artère", wrongs: ["une veine", "une bronche", "un nerf"], levels: ['5eme', '4eme'], exp: "Les artères partent du cœur ; les veines y ramènent le sang." },
            { q: "Comment nomme-t-on l'enveloppe rigide externe de la Terre fragmentée en plaques tectoniques ?", correct: "la lithosphère", wrongs: ["l'asthénosphère", "le noyau interne", "la troposphère"], levels: ['4eme', '1ere'], exp: "La lithosphère (croûte + manteau supérieur rigide) repose sur l'asthénosphère ductile." },
            { q: "Quelle hormone sécrétée par le pancréas fait baisser le taux de glucose dans le sang (glycémie) ?", correct: "l'insuline", wrongs: ["le glucagon", "l'adrénaline", "la testostérone"], levels: ['2nde', '1ere', 'terminale'], exp: "L'insuline est une hormone hypoglycémiante ; le glucagon est hyperglycémiant." },
            { q: "Quelle technique médicale stimule la mémoire immunitaire pour prévenir une infection grave ?", correct: "la vaccination", wrongs: ["l'antibiothérapie", "la transfusion", "l'anesthésie"], levels: ['3eme', '1ere', 'terminale'], exp: "Le vaccin induit la formation de lymphocytes mémoires spécifiques." },
            { q: "Quel gaz à effet de serre est majoritairement rejeté par la combustion des énergies fossiles ?", correct: "le dioxyde de carbone (CO₂)", wrongs: ["le diazote (N₂)", "le dioxygène (O₂)", "l'hélium (He)"], levels: ['5eme', '2nde', 'terminale'], exp: "L'augmentation du CO₂ atmosphérique renforce l'effet de serre additionnel." },
            { q: "Quelle unité microscopique commune constitue tous les êtres vivants (animaux, végétaux, bactéries) ?", correct: "la cellule", wrongs: ["le cristal", "l'atome d'azote", "le tissu osseux"], levels: ['6eme'], difficulty: 1, exp: "La cellule (délimitée par une membrane contenant un cytoplasme) est l'unité structurale de tout être vivant." },
            { q: "Chez les animaux vertébrés, comment nomme-t-on le groupe qui possède des mamelles et des poils ?", correct: "les mammifères", wrongs: ["les amphibiens", "les reptiles", "les arthropodes"], levels: ['6eme'], difficulty: 1, exp: "La classification phylogénétique regroupe les espèces selon les attributs partagés comme les poils et mamelles." },
            { q: "Quel appareil du corps humain assure l'approvisionnement du sang en dioxygène (O₂) au niveau des alvéoles ?", correct: "l'appareil respiratoire", wrongs: ["l'appareil digestif", "l'appareil urinaire", "l'appareil locomoteur"], levels: ['5eme'], difficulty: 1, exp: "Dans les poumons, le dioxygène passe des alvéoles pulmonaires vers le sang, tandis que le CO₂ est rejeté." },
            { q: "Quelle échelle permet de quantifier la magnitude (énergie libérée) d'un séisme ?", correct: "l'échelle de Richter", wrongs: ["l'échelle de Beaufort", "l'échelle de Mohs", "l'échelle de Celsius"], levels: ['4eme'], difficulty: 1, exp: "La magnitude mesure l'énergie libérée au foyer d'un séisme ; elle se distingue de l'intensité ressentie en surface." },
            { q: "Comment s'appelle le phénomène au cours duquel un spermatozoïde et un ovule fusionnent pour former une cellule-œuf ?", correct: "la fécondation", wrongs: ["la mitose", "la germination", "la pollinisation croisée"], levels: ['4eme', '3eme'], difficulty: 1, exp: "La fécondation réunit les patrimoines génétiques paternel et maternel pour former une nouvelle cellule-œuf." },
            { q: "Quelle étape de l'expression génétique synthétise un ARN messager à partir d'un brin d'ADN dans le noyau ?", correct: "la transcription", wrongs: ["la traduction", "la réplication", "la mitose"], levels: ['1ere', 'terminale'], exp: "L'ARN polymérase transcrit l'ADN en pré-ARNm, puis la traduction produit la protéine." },
            { q: "Lors de la traduction génétique dans le cytoplasme, quel triplet de nucléotides de l'ARNm code un acide aminé ?", correct: "un codon", wrongs: ["un intron", "un centromère", "un télomère"], levels: ['1ere', 'terminale'], exp: "Le ribosome lit l'ARNm codon par codon (3 nucléotides = 1 acide aminé)." },
            { q: "En géologie (SVT Lycée), comment appelle-t-on l'enfoncement d'une plaque lithosphérique océanique dense sous une autre plaque ?", correct: "la subduction", wrongs: ["l'accrétion océanique", "l'érosion karstique", "la sédimentation"], levels: ['1ere', 'terminale'], exp: "La subduction est associée aux fosses océaniques, séismes profonds et volcanisme explosif." },
            { q: "Quelle molécule énergétique universelle est hydrolysée par les cellules musculaires lors de la contraction ?", correct: "l'ATP (Adénosine Triphosphate)", wrongs: ["la cellulose", "le cholestérol", "la kératine"], levels: ['terminale'], exp: "L'hydrolyse de l'ATP en ADP + Pi fournit l'énergie nécessaire au pivotement des têtes de myosine." },
            { q: "Quel mécanisme évolutif théorisé par Charles Darwin favorise la survie et la reproduction des individus les mieux adaptés ?", correct: "la sélection naturelle", wrongs: ["la génération spontanée", "le fixisme", "la dérive génétique aléatoire"], levels: ['3eme', '2nde', 'terminale'], exp: "La sélection naturelle trie les phénotypes avantageux dans un environnement donné." }
        ],

        physique: [
            // 6ème
            { q: "Dans quel état la matière s'adapte au récipient tout en conservant un volume fixe ?", correct: "liquide", wrongs: ["solide", "gazeux", "plasma"], levels: ['6eme'], exp: "Un liquide a un volume propre mais pas de forme propre." },
            { q: "Quel instrument mesure une masse ?", correct: "une balance", wrongs: ["une éprouvette", "un thermomètre", "un dynamomètre"], levels: ['6eme'], exp: "La balance mesure la masse (en g ou kg) ; le dynamomètre mesure une force." },
            { q: "Quel composant délivre la tension dans un circuit électrique autonome ?", correct: "la pile (générateur)", wrongs: ["la lampe", "l'interrupteur", "le fil"], levels: ['6eme'], exp: "Le générateur met en mouvement les charges électriques." },
            { q: "Dans un circuit électrique simple, quel matériau est un conducteur qui laisse passer le courant ?", correct: "le cuivre", wrongs: ["le plastique", "le bois sec", "le verre"], levels: ['6eme', '5eme'], exp: "Les métaux (cuivre, aluminium, fer) sont des conducteurs électriques ; plastique et verre sont des isolants." },
            { q: "Pour qu'une lampe s'allume dans un circuit simple avec une pile, l'interrupteur doit être :", correct: "fermé (circuit fermé)", wrongs: ["ouvert (circuit ouvert)", "retiré du circuit", "remplacé par du plastique"], levels: ['6eme', '5eme'], exp: "Le courant électrique ne circule que dans une boucle fermée ininterrompue." },
            { q: "Comment qualifie-t-on le mouvement d'un vélo dont la vitesse reste parfaitement constante en ligne droite ?", correct: "un mouvement rectiligne uniforme", wrongs: ["un mouvement accéléré", "un mouvement circulaire ralenti", "un mouvement immobile"], levels: ['6eme', '5eme'], exp: "Rectiligne = trajectoire en ligne droite ; uniforme = vitesse constante." },
            // 5ème
            { q: "À quelle température l'eau pure gèle-t-elle à pression atmosphérique normale ?", correct: "0 °C", wrongs: ["100 °C", "-10 °C", "4 °C"], levels: ['5eme'], exp: "0 °C est la température de solidification de l'eau pure à 1 atm." },
            { q: "Comment nomme-t-on un mélange où l'on ne distingue aucun constituant distinct à l'œil nu ?", correct: "un mélange homogène", wrongs: ["un mélange hétérogène", "un corps pur", "une émulsion"], levels: ['5eme'], exp: "L'eau et le sel dissous forment un mélange homogène." },
            { q: "Si une ampoule est dévissée dans un circuit en série, que se passe-t-il ?", correct: "le circuit est ouvert, tout s'éteint", wrongs: ["les autres brillent deux fois plus", "rien ne change", "les fils chauffent"], levels: ['5eme'], exp: "En série, le courant ne dispose que d'une seule boucle." },
            // 4ème
            { q: "Quelle est la vitesse approximative de la lumière dans le vide ?", correct: "300 000 km/s", wrongs: ["150 000 km/s", "3 000 000 km/s", "30 000 km/s"], levels: ['4eme', '3eme'], exp: "Exactement 299 792 458 m/s, soit environ 300 000 km/s." },
            { q: "Quelle formule donne la masse volumique ρ ?", correct: "ρ = m / V", wrongs: ["ρ = m × V", "ρ = V / m", "ρ = m + V"], levels: ['5eme', '4eme'], exp: "La masse volumique est la masse par unité de volume (ex: kg/m³ ou g/cm³)." },
            // 3ème (Brevet)
            { q: "Quelle loi électrique relie la tension U, la résistance R et l'intensité I ?", correct: "la loi d'Ohm (U = R × I)", wrongs: ["la loi de Newton", "la loi de Joule", "la loi de Coulomb"], levels: ['4eme', '3eme'], exp: "Découverte par Georg Ohm en 1827, elle relie U (V), R (Ω) et I (A)." },
            { q: "Quelle unité du Système International mesure la puissance électrique ?", correct: "le watt (W)", wrongs: ["le joule (J)", "le volt (V)", "l'ampère (A)"], levels: ['3eme'], exp: "Le watt honore l'ingénieur écossais James Watt." },
            { q: "Quelle formule donne l'énergie cinétique d'un solide de masse m se déplaçant à vitesse v ?", correct: "Ec = 1/2 m v²", wrongs: ["Ec = m × g × h", "Ec = m × v", "Ec = 1/2 m² v"], levels: ['3eme', '1ere'], exp: "L'énergie cinétique dépend du carré de la vitesse." },
            { q: "Quel instrument mesure l'intensité d'une force en newtons ?", correct: "un dynamomètre", wrongs: ["une balance", "un voltmètre", "un baromètre"], levels: ['3eme'], exp: "Le dynamomètre utilise l'allongement d'un ressort calibré." },
            // 2nde
            { q: "Quelle loi régit la réfraction de la lumière entre deux milieux d'indices n₁ et n₂ ?", correct: "la loi de Snell-Descartes", wrongs: ["la loi de Kepler", "la loi d'Ohm", "la loi de Beer-Lambert"], levels: ['2nde'], exp: "n₁ × sin(i₁) = n₂ × sin(i₂)." },
            { q: "D'après le principe d'inertie, quel est l'état d'un objet si les forces appliquées se compensent ?", correct: "immobile ou en mouvement rectiligne uniforme", wrongs: ["en accélération constante", "sur une orbite circulaire", "au repos absolu sans mouvement possible"], levels: ['2nde', '1ere'], exp: "Première loi de Newton : la vitesse vectorielle reste constante." },
            // 1ère
            { q: "Quelle relation relie longueur d'onde λ, célérité v et fréquence f ?", correct: "λ = v / f", wrongs: ["λ = v × f", "λ = f / v", "λ = v × f²"], levels: ['1ere'], exp: "Puisque T = 1/f, λ = v × T = v / f." },
            { q: "Comment s'exprime l'énergie mécanique totale sans forces de frottement ?", correct: "Em = Ec + Ep", wrongs: ["Em = Ec - Ep", "Em = Ec × Ep", "Em = Ec / Ep"], levels: ['1ere'], exp: "En l'absence de dissipation, Em reste constante au cours du mouvement." },
            // Terminale
            { q: "Quelle formule résume la 2e loi de Newton pour un point matériel de masse constante ?", correct: "ΣF = m × a", wrongs: ["ΣF = m × v", "ΣF = 1/2 m v²", "ΣF = m × g"], levels: ['terminale'], exp: "La résultante des forces extérieures est égale au produit de la masse par l'accélération." },
            { q: "Quel phénomène modifie la fréquence perçue d'une onde lorsque l'émetteur est en mouvement ?", correct: "l'effet Doppler", wrongs: ["l'effet Joule", "l'effet photoélectrique", "l'effet Hall"], levels: ['terminale'], exp: "Le son devient plus aigu à l'approche et plus grave lors de l'éloignement." },
            // Enrichissements Physique
            { q: "Quel appareil de mesure se branche en DÉRIVATION pour mesurer une tension électrique ?", correct: "le voltmètre", wrongs: ["l'ampèremètre", "l'ohmmètre", "le wattmètre"], levels: ['4eme', '3eme'], exp: "Le voltmètre se branche en dérivation (parallèle) ; l'ampèremètre en série." },
            { q: "Quel appareil se branche en SÉRIE dans un circuit pour mesurer l'intensité du courant ?", correct: "l'ampèremètre", wrongs: ["le voltmètre", "le thermomètre", "le luxmètre"], levels: ['4eme', '3eme'], exp: "L'intensité (en ampères, A) traverse l'ampèremètre monté en série." },
            { q: "Quelle est la vitesse approximative du son dans l'air à 20 °C ?", correct: "340 m/s", wrongs: ["300 000 km/s", "34 m/s", "1 500 m/s"], levels: ['4eme', '3eme', '2nde'], exp: "Le son se propage à environ 340 m/s dans l'air (et ~1 500 m/s dans l'eau)." },
            { q: "Dans quel milieu le son ne peut-il PAS se propager ?", correct: "le vide spatial", wrongs: ["l'eau liquide", "l'acier solide", "l'air sec"], levels: ['4eme', '3eme', '2nde'], exp: "Le son est une onde mécanique qui nécessite un milieu matériel pour se propager." },
            { q: "Quelle unité mesure la fréquence d'un signal périodique (nombre de cycles par seconde) ?", correct: "le hertz (Hz)", wrongs: ["le joule (J)", "le pascal (Pa)", "le tesla (T)"], levels: ['2nde', '1ere', 'terminale', 'bts1', 'bts2'], exp: "f = 1 / T, exprimée en hertz (Hz = s⁻¹)." },
            { q: "Quelle grandeur physique exprimée en joules (J) mesure le transfert thermique ou le travail d'une force ?", correct: "l'énergie", wrongs: ["la puissance", "la pression", "l'intensité"], levels: ['3eme', '1ere', 'terminale', 'bts1', 'bts2'], exp: "Le joule (J) est l'unité SI d'énergie ; le watt (W = J/s) est l'unité de puissance." },
            { q: "Quel phénomène physique décompose la lumière blanche en spectre arc-en-ciel à travers un prisme ?", correct: "la dispersion de la lumière", wrongs: ["la fusion nucléaire", "la conduction thermique", "la diffraction sonore"], levels: ['2nde', '1ere', 'bts1'], exp: "L'indice de réfraction du verre dépend de la longueur d'onde, ce qui sépare les couleurs." },
            { q: "En 6ème, quel appareil gradue le volume d'un liquide en millilitres (mL) ?", correct: "l'éprouvette graduée", wrongs: ["la balance électronique", "le chronomètre", "le thermomètre"], levels: ['6eme', '5eme'], exp: "L'éprouvette graduée permet de lire le volume d'un liquide au bas du ménisque." },
            { q: "Dans un circuit en dérivation (5ème), comment sont reliés les dipôles ?", correct: "sur plusieurs boucles indépendantes", wrongs: ["à la suite sur une seule boucle", "sans générateur", "uniquement avec des isolants"], levels: ['5eme'], exp: "Dans un circuit en dérivation, chaque branche possède sa propre boucle reliée au générateur." },
            { q: "Quelle est la relation reliant le poids P d'un corps, sa masse m et l'intensité de la pesanteur g ?", correct: "P = m × g", wrongs: ["P = m / g", "P = m + g", "P = g / m"], levels: ['3eme', '2nde', '1ere'], exp: "Le poids P est en newtons (N), la masse m en kilogrammes (kg) et g en N/kg." },
            { q: "Dans un circuit RC série soumis à un échelon de tension, comment s'exprime la constante de temps τ ?", correct: "τ = R × C", wrongs: ["τ = R / C", "τ = R + C", "τ = 1 / (R × C)"], levels: ['terminale', 'bts1', 'bts2'], exp: "La constante de temps τ = R × C (en secondes) caractérise la durée de charge du condensateur." },
            { q: "Selon la relation de Planck-Einstein, comment s'exprime l'énergie E d'un photon de fréquence ν ?", correct: "E = h × ν", wrongs: ["E = m × v", "E = R × I²", "E = h / ν"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Avec h ≈ 6,63 × 10⁻³⁴ J·s la constante de Planck." },
            { q: "En thermodynamique (Lycée / BTS), quel mode de transfert thermique s'effectue sans déplacement macroscopique de matière à travers une paroi solide ?", correct: "la conduction thermique", wrongs: ["la convection forcée", "la vaporisation", "la sublimation"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Les trois modes de transfert thermique sont la conduction, la convection et le rayonnement." },
            { q: "Quelle est l'unité du Système International du champ magnétique B ?", correct: "le tesla (T)", wrongs: ["le volt (V)", "le farad (F)", "le lumen (lm)"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Le tesla (T) mesure l'intensité du champ magnétique." },
            { q: "En optique géométrique, quelle est la relation entre la vergence C (en dioptries δ) et la distance focale f' (en mètres) d'une lentille ?", correct: "C = 1 / f'", wrongs: ["C = f'²", "C = 2 × f'", "C = f' + 1"], levels: ['2nde', '1ere', 'bts1', 'bts2'], exp: "La vergence est l'inverse de la distance focale exprimée en mètres (en dioptries δ)." }
        ],

        chimie: [
            // 6ème & 5ème (mélanges, séparation, changements d'état, tests simples — pas de formules chimiques en 6e)
            { q: "Quelle est la formule chimique de la molécule d'eau ?", correct: "H₂O", wrongs: ["CO₂", "O₂", "NaCl"], levels: ['4eme', '3eme'], exp: "La molécule d'eau est constituée de deux atomes d'hydrogène et d'un atome d'oxygène." },
            { q: "Quel composé blanc bleuit en présence d'eau ?", correct: "le sulfate de cuivre anhydre", wrongs: ["l'eau de chaux", "le papier pH", "le sel fin"], levels: ['5eme'], exp: "Le sulfate de cuivre anhydre est le test chimique caractéristique de présence d'eau." },
            { q: "Lorsqu'on mélange du sel dans de l'eau et qu'il disparaît complètement, comment appelle-t-on ce phénomène ?", correct: "une dissolution (le sel est soluble)", wrongs: ["une fusion", "une combustion", "une solidification"], levels: ['6eme', '5eme'], exp: "Le sel (soluté) se dissout dans l'eau (solvant) pour former un mélange homogène : une solution." },
            { q: "Comment appelle-t-on le passage de la glace (solide) à l'eau liquide à 0 °C ?", correct: "la fusion", wrongs: ["la solidification", "la vaporisation", "la liquéfaction"], levels: ['6eme', '5eme'], exp: "La fusion est le changement d'état de l'état solide vers l'état liquide." },
            { q: "Quelle technique simple consiste à laisser reposer un mélange eau + boue pour que les particules lourdes tombent au fond ?", correct: "la décantation", wrongs: ["l'évaporation", "la distillation", "la sublimation"], levels: ['6eme', '5eme'], exp: "La décantation sépare par gravité les constituants d'un mélange hétérogène." },
            { q: "Lorsque deux liquides comme l'eau et l'huile ne peuvent pas se mélanger et forment deux couches séparées, on dit qu'ils sont :", correct: "non miscibles", wrongs: ["miscibles", "solubles", "identiques"], levels: ['6eme', '5eme'], exp: "L'eau et l'huile forment un mélange hétérogène de deux liquides non miscibles." },
            { q: "Dans un mélange d'eau sucrée, comment appelle-t-on le sucre qui se dissout dans l'eau ?", correct: "le soluté", wrongs: ["le solvant", "le filtrat", "le résidu"], levels: ['6eme', '5eme'], exp: "Le soluté est l'espèce dissoute (le sucre) et le solvant est le liquide majoritaire (l'eau)." },
            // 5ème
            { q: "Quel gaz trouble l'eau de chaux incolore ?", correct: "le dioxyde de carbone (CO₂)", wrongs: ["le dioxygène", "le diazote", "le méthane"], levels: ['5eme', '4eme'], exp: "Le CO₂ réagit avec l'eau de chaux pour former un précipité blanc trouble." },
            { q: "Quel pourcentage volumique de diazote (N₂) l'air contient-il environ ?", correct: "environ 78 %", wrongs: ["environ 21 %", "environ 50 %", "environ 1 %"], levels: ['4eme'], exp: "L'air est composé d'environ 78 % de diazote (N₂), 21 % de dioxygène (O₂) et 1 % d'autres gaz." },
            // 4ème
            { q: "Combien d'atomes d'hydrogène y a-t-il dans une molécule de méthane (CH₄) ?", correct: "4", wrongs: ["1", "2", "5"], levels: ['4eme'], exp: "1 atome de carbone central lié à 4 atomes d'hydrogène." },
            { q: "Lors de la combustion complète du carbone dans le dioxygène, quel gaz est formé ?", correct: "le dioxyde de carbone (CO₂)", wrongs: ["le monoxyde de carbone (CO)", "le dihydrogène (H₂)", "l'ozone (O₃)"], levels: ['4eme'], exp: "C + O₂ → CO₂." },
            // 3ème (Brevet)
            { q: "Quel est le pH d'une solution neutre à 25 °C ?", correct: "7", wrongs: ["0", "14", "1"], levels: ['3eme'], exp: "À 25 °C : pH < 7 acide, pH = 7 neutre, pH > 7 basique." },
            { q: "Un atome neutre qui capte un électron devient :", correct: "un anion (ion négatif)", wrongs: ["un cation (ion positif)", "un isotope", "un neutron"], levels: ['3eme'], exp: "Les électrons étant négatifs, leur gain produit une charge globale négative." },
            { q: "Quel ion est responsable de l'acidité d'une solution aqueuse ?", correct: "l'ion hydrogène H⁺ (ou H₃O⁺)", wrongs: ["l'ion hydroxyde HO⁻", "l'ion chlorure Cl⁻", "l'ion sodium Na⁺"], levels: ['3eme'], exp: "Plus la concentration en ions H⁺ est haute, plus le pH est faible." },
            // 2nde
            { q: "Quelle unité fondamentale mesure la quantité de matière en chimie ?", correct: "la mole (mol)", wrongs: ["le gramme (g)", "le litre (L)", "le joule (J)"], levels: ['2nde'], exp: "Une mole contient N_A entités (environ 6,02 × 10²³)." },
            { q: "Quelle est la valeur de la constante d'Avogadro N_A ?", correct: "6,02 × 10²³ mol⁻¹", wrongs: ["6,02 × 10²⁶ mol⁻¹", "1,60 × 10⁻¹⁹ C", "3,00 × 10⁸ m/s"], levels: ['2nde', '1ere'], exp: "Elle relie le monde microscopique atomique au monde macroscopique." },
            { q: "Dans une réaction, comment nomme-t-on le réactif qui s'épuise en premier ?", correct: "le réactif limitant", wrongs: ["le réactif en excès", "le produit final", "le catalyseur"], levels: ['2nde'], exp: "Son épuisement stoppe l'avancement de la réaction." },
            // 1ère
            { q: "Dans une réaction d'oxydoréduction, qu'est-ce qu'un réducteur ?", correct: "une espèce capable de céder un ou plusieurs électrons", wrongs: ["une espèce qui capte des électrons", "une espèce qui libère un proton", "un acide fort"], levels: ['1ere'], exp: "Oxydant = capteur d'électrons ; Réducteur = donneur d'électrons." },
            { q: "Quelle loi relie l'absorbance A d'une solution colorée à sa concentration C ?", correct: "la loi de Beer-Lambert (A = k × C)", wrongs: ["la loi d'Ohm", "la loi de Boyle-Mariotte", "la loi de Lavoisier"], levels: ['1ere'], exp: "À longueur d'onde fixée, l'absorbance est proportionnelle à la concentration." },
            // Terminale
            { q: "Comment est définie la constante d'acidité Ka d'un couple AH / A⁻ ?", correct: "Ka = ([A⁻] × [H₃O⁺]) / [AH]", wrongs: ["Ka = [AH] / [A⁻]", "Ka = [H₃O⁺] × [HO⁻]", "Ka = pH × [A⁻]"], levels: ['terminale'], exp: "Elle quantifie la force de dissociation de l'acide dans l'eau." },
            { q: "Quelle substance accélère une réaction chimique sans apparaître dans son équation bilan ?", correct: "un catalyseur", wrongs: ["un inhibiteur", "un réactif limitant", "un solvant inerte"], levels: ['terminale'], exp: "Le catalyseur abaisse l'énergie d'activation sans être consommé." },
            // Enrichissements Chimie
            { q: "Quel est le principe fondamental formulé par Lavoisier lors d'une transformation chimique ?", correct: "la conservation de la masse et des atomes", wrongs: ["la disparition des réactifs", "la création spontanée d'atomes", "l'augmentation systématique du pH"], levels: ['4eme', '3eme', '2nde'], exp: "« Rien ne se perd, rien ne se crée, tout se transforme » : les atomes se conservent." },
            { q: "Quelle technique sépare les constituants d'un mélange hétérogène solide-liquide grâce à un papier poreux ?", correct: "la filtration", wrongs: ["la distillation", "la sublimation", "la fusion"], levels: ['6eme', '5eme'], exp: "Le filtre retient le résidu solide et laisse passer le filtrat liquide." },
            { q: "Quel gaz, représentant environ 21 % de l'air, est indispensable à la respiration et aux combustions ?", correct: "le dioxygène (O₂)", wrongs: ["le diazote (N₂)", "le dioxyde de carbone (CO₂)", "l'argon (Ar)"], levels: ['5eme', '4eme'], exp: "Le dioxygène est le comburant naturel présent dans l'atmosphère." },
            { q: "Quel est le nom de la liaison chimique formée par la mise en commun d'une paire d'électrons entre deux atomes ?", correct: "une liaison covalente", wrongs: ["une liaison gravitationnelle", "une liaison nucléaire", "une liaison thermique"], levels: ['2nde', '1ere', 'terminale'], exp: "Les atomes partagent des électrons de valence pour atteindre une configuration stable." },
            { q: "Quelle famille organique possède le groupe caractéristique hydroxyle (-OH) ?", correct: "les alcools", wrongs: ["les alcanes", "les aldéhydes", "les cétones"], levels: ['1ere', 'terminale'], exp: "Exemples : méthanol (CH₃OH), éthanol (CH₃CH₂OH)." },
            { q: "Comment appelle-t-on le passage de l'eau de l'état liquide à l'état gazeux (vapeur) ?", correct: "la vaporisation (ébullition / évaporation)", wrongs: ["la fusion", "la solidification", "la liquéfaction"], levels: ['6eme', '5eme'], exp: "La vaporisation se fait par évaporation ou par ébullition (à 100 °C pour l'eau pure)." },
            { q: "Quel réactif chimique donne un précipité blanc qui noircit à la lumière en présence d'ions chlorure Cl⁻ ?", correct: "le nitrate d'argent", wrongs: ["la soude", "l'eau de chaux", "le sulfate de cuivre"], levels: ['3eme'], exp: "Ag⁺ + Cl⁻ → AgCl(s) (précipité blanc de chlorure d'argent qui noircit à la lumière)." },
            { q: "Quel réactif permet d'identifier les ions cuivre II (Cu²⁺) en formant un précipité bleu ?", correct: "la soude (hydroxyde de sodium)", wrongs: ["l'acide chlorhydrique", "l'eau distillée", "le diazote"], levels: ['3eme'], exp: "Les ions Cu²⁺ forment avec HO⁻ un précipité bleu d'hydroxyde de cuivre II." },
            { q: "Comment appelle-t-on des atomes ayant le même numéro atomique Z (même nombre de protons) mais un nombre de neutrons différent ?", correct: "des isotopes", wrongs: ["des isomères", "des polymères", "des allotropes"], levels: ['3eme', '2nde', '1ere'], exp: "Exemples : le carbone 12 et le carbone 14 sont deux isotopes de l'élément carbone (Z = 6)." },
            { q: "Quelle est la relation reliant la quantité de matière n (en mol), la masse m (en g) et la masse molaire M (en g/mol) ?", correct: "n = m / M", wrongs: ["n = m × M", "n = m − M", "n = m + M"], levels: ['2nde', '1ere', 'terminale'], exp: "n (mol) = m (g) / M (g·mol⁻¹)." },
            { q: "En chimie des solutions, quelle relation définit le pH à partir de la concentration en ions oxonium [H₃O⁺] ?", correct: "pH = −log([H₃O⁺])", wrongs: ["pH = [H₃O⁺]²", "pH = 14 + [H₃O⁺]", "pH = 1 / [H₃O⁺]"], levels: ['terminale', 'bts1', 'bts2'], exp: "Inversement, [H₃O⁺] = 10^(−pH) mol/L." },
            { q: "En chimie organique, comment appelle-t-on des molécules ayant la même formule brute mais des formules semi-développées différentes ?", correct: "des isomères", wrongs: ["des isotopes", "des ions", "des radicaux"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Les isomères diffèrent par l'enchaînement des atomes ou leur disposition spatiale." },
            { q: "Lors d'une réaction d'estérification, quels réactifs réagissent ensemble pour former un ester et de l'eau ?", correct: "un acide carboxylique et un alcool", wrongs: ["un alcane et du dioxygène", "deux métaux alcalins", "un sel et un gaz rare"], levels: ['terminale', 'bts1', 'bts2'], exp: "Acide carboxylique + Alcool ⇌ Ester + Eau (réaction équilibrée, catalysée par H⁺)." },
            { q: "Dans une pile électrochimique en fonctionnement, à quelle électrode se produit l'oxydation (perte d'électrons) ?", correct: "à l'anode (pôle négatif de la pile)", wrongs: ["à la cathode (pôle positif)", "dans le pont salin", "dans le voltmètre"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Anode = Oxydation (voyelles A-O) ; Cathode = Réduction (consonnes C-R)." },
            { q: "En synthèse chimique au laboratoire, quel montage permet de chauffer un mélange réactionnel sans perte de matière par évaporation ?", correct: "le chauffage à reflux", wrongs: ["la filtration simple", "la décantation ouverte", "le bain de glace"], levels: ['2nde', '1ere', 'terminale', 'bts1'], exp: "Le réfrigérant à boules condense les vapeurs qui retombent dans le ballon." },
            { q: "Quelle verrerie de précision, munie d'un trait de jauge unique, utilise-t-on pour préparer une solution par dissolution ou dilution ?", correct: "une fiole jaugée", wrongs: ["un bécher", "un erlenmeyer", "un verre à pied"], levels: ['2nde', '1ere', 'bts1'], exp: "La fiole jaugée garantit un volume final très précis (ex : 100,0 mL)." },
            { q: "Lorsqu'on dilue une solution acide avec de l'eau pure, comment évolue son pH ?", correct: "son pH augmente et se rapproche de 7", wrongs: ["son pH diminue vers 0", "son pH dépasse 14", "son pH reste toujours nul"], levels: ['3eme', '2nde'], exp: "La dilution diminue la concentration en ions H⁺, donc le pH remonte vers la neutralité (7)." }
        ],

        techno: [
            // 6ème (Cycle 3 — objets techniques, matériaux, énergie, mouvements, recyclage)
            { q: "À quelle famille de matériaux appartiennent le chêne, le pin et le carton ?", correct: "les matériaux organiques (d'origine végétale)", wrongs: ["les métaux", "les céramiques", "les plastiques"], levels: ['6eme'], exp: "Le bois et le papier proviennent d'organismes vivants : ce sont des matériaux organiques." },
            { q: "Sur un vélo, quel sous-ensemble transmet l'effort musculaire des pédales à la roue arrière ?", correct: "le pédalier, la chaîne et les pignons", wrongs: ["les étriers de frein", "le guidon", "la potence"], levels: ['6eme'], exp: "Le pédalier, la chaîne et le pignon forment la chaîne de transmission mécanique du vélo." },
            { q: "Quelle fonction décrit le besoin principal auquel répond un objet technique (« À quoi sert-il ? ») ?", correct: "la fonction d'usage", wrongs: ["la fonction d'estime", "la fonction de recyclage", "la fiche de stock"], levels: ['6eme', '5eme'], exp: "La fonction d'usage répond à la question « À quoi sert l'objet ? », tandis que la fonction d'estime concerne son apparence et le goût de l'utilisateur." },
            { q: "Quel métal léger est très utilisé pour fabriquer des cadres de vélo ou des carrosseries grâce à sa résistance à la rouille ?", correct: "l'aluminium", wrongs: ["la fonte", "le granit", "le verre"], levels: ['6eme', '5eme'], exp: "L'aluminium est un métal léger qui ne rouille pas et se recycle très bien." },
            { q: "Pourquoi utilise-t-on le cuivre à l'intérieur des câbles électriques et du plastique autour ?", correct: "le cuivre est conducteur électrique et le plastique est isolant", wrongs: ["le plastique conduit mieux le courant que le cuivre", "le cuivre est un isolant thermique", "c'est uniquement décoratif"], levels: ['6eme', '5eme'], exp: "Les métaux conduisent le courant électrique ; les plastiques isolent et protègent l'utilisateur." },
            { q: "Quel élément permet de ralentir puis d'arrêter un vélo en créant des frottements sur la jante ou le disque ?", correct: "le système de freinage", wrongs: ["le dérailleur", "la selle", "le porte-bagages"], levels: ['6eme'], exp: "Les patins ou plaquettes de frein transforment l'énergie de mouvement en chaleur par frottement." },
            { q: "Quelle est la différence entre un objet naturel (un galet) et un objet technique (une montre) ?", correct: "l'objet technique a été conçu et fabriqué par l'humain pour répondre à un besoin", wrongs: ["l'objet technique pousse dans la nature", "l'objet naturel fonctionne toujours à l'électricité", "il n'y a aucune différence"], levels: ['6eme'], exp: "Un objet technique est imaginé et fabriqué par les humains pour satisfaire un besoin précis." },
            { q: "Quelle famille de matériaux regroupe le verre, la terre cuite et la porcelaine ?", correct: "les céramiques", wrongs: ["les métaux", "les polymères (plastiques)", "les matériaux organiques"], levels: ['6eme'], exp: "Les céramiques et les verres sont issus de matières minérales (argile, sable) façonnées et cuites." },
            // 5ème (Cycle 4 — structures, ouvrages, contraintes mécaniques, énergie, premiers algorithmes)
            { q: "Quel type de pont suspend sa chaussée à de hauts pylônes au moyen de câbles tendus obliques ?", correct: "un pont à haubans", wrongs: ["un pont en arc", "un pont à poutres", "un pont levant"], levels: ['5eme'], exp: "Le viaduc de Millau et le pont de Normandie sont de célèbres ponts à haubans." },
            { q: "Quelle source d'énergie renouvelable fait tourner les pales d'une éolienne ?", correct: "l'énergie du vent (énergie éolienne)", wrongs: ["l'énergie thermique du charbon", "l'énergie solaire directe", "l'énergie nucléaire"], levels: ['5eme'], exp: "Les pales captent le mouvement du vent et entraînent un alternateur qui produit de l'électricité." },
            { q: "Quelle contrainte mécanique subit un pilier en béton qui supporte le poids d'un immeuble ?", correct: "la compression", wrongs: ["la traction", "la torsion", "l'isolation"], levels: ['5eme'], exp: "La compression correspond à un effort qui tend à écraser ou raccourcir un élément de structure." },
            { q: "Pourquoi ajoute-t-on des triangles métalliques (triangulation) dans la charpente d'une grue ou de la tour Eiffel ?", correct: "car le triangle est une forme géométrique indéformable qui rigidifie la structure", wrongs: ["uniquement pour la décoration", "pour rendre la structure plus lourde", "pour conduire la chaleur"], levels: ['5eme'], exp: "Contrairement au carré qui peut se déformer en parallélogramme, un triangle est naturellement rigide." },
            { q: "Dans une maison bioclimatique (5ème), pourquoi installe-t-on de grandes baies vitrées orientées au sud ?", correct: "pour profiter de la chaleur et de la lumière naturelles du soleil en hiver", wrongs: ["pour bloquer totalement la lumière du jour", "pour augmenter la consommation de chauffage", "pour refroidir la maison en hiver"], levels: ['5eme'], exp: "L'orientation plein sud optimise les apports solaires gratuits et réduit les besoins en chauffage." },
            { q: "Dans un logiciel de programmation par blocs (Scratch), quelle structure permet de répéter une série d'instructions ?", correct: "une boucle", wrongs: ["un commentaire", "un capteur ultrason", "une image de fond"], levels: ['6eme', '5eme', '4eme', '3eme'], exp: "Les boucles (Répéter N fois, Répéter indéfiniment) évitent de recopier les mêmes instructions." },
            { q: "Dans un objet technique automatisé (ex : portail automatique), quel organe exécute l'ordre pour agir sur le monde réel ?", correct: "un actionneur (moteur, vérin, voyant)", wrongs: ["un capteur de lumière", "un bouton poussoir", "une batterie déchargée"], levels: ['5eme', '4eme', '3eme'], exp: "Le capteur acquiert l'information, la carte programmable la traite, et l'actionneur réalise l'action." },
            // 4ème (Cycle 4 — chaîne d'information, capteurs, CAO, programmation conditionnelle)
            { q: "Dans un système automatisé, quel organe prélève une grandeur physique de l'environnement (température, distance, lumière) ?", correct: "un capteur", wrongs: ["un actionneur", "un moteur", "un vérin"], levels: ['5eme', '4eme', '3eme'], exp: "Le capteur transforme une grandeur physique (température, lumière, présence) en signal électrique." },
            { q: "Quel bioplastique issu d'amidon végétal est le plus utilisé au collège en impression 3D ?", correct: "le PLA", wrongs: ["le PVC rigide", "le plomb", "le granit"], levels: ['4eme', '3eme'], exp: "Le PLA (acide polylactique) fond facilement à basse température et est adapté aux imprimantes 3D scolaires." },
            { q: "Dans une chaîne d'énergie, quel bloc transforme l'énergie électrique en mouvement mécanique ?", correct: "la fonction « Convertir » (ex : moteur électrique)", wrongs: ["la fonction « Acquérir »", "l'interface utilisateur", "le capteur de présence"], levels: ['4eme', '3eme'], exp: "La chaîne d'énergie comprend : Alimenter → Distribuer → Convertir (moteur) → Transmettre." },
            { q: "Quel logiciel de CAO (Conception Assistée par Ordinateur) permet de modéliser une pièce en 3 dimensions avant impression 3D ?", correct: "un modeleur 3D (ex : Tinkercad, FreeCAD, SolidWorks)", wrongs: ["un tableur comptable", "un lecteur audio", "un traitement de texte"], levels: ['4eme', '3eme'], exp: "Le modèle 3D conçu en CAO est ensuite exporté (ex : format STL) pour être imprimé en 3D." },
            { q: "Dans un algorithme d'éclairage automatique, à quoi sert une instruction conditionnelle « SI ... ALORS ... SINON » ?", correct: "à choisir une action différente selon qu'une condition est vraie ou fausse", wrongs: ["à arrêter définitivement l'ordinateur", "à effacer le programme", "à dessiner une pièce en 3D"], levels: ['4eme', '3eme'], exp: "La structure conditionnelle permet au système de prendre une décision logique selon les mesures des capteurs." },
            { q: "Dans la chaîne d'information d'un robot, quel est le rôle de la carte programmable (microcontrôleur) ?", correct: "traiter les signaux des capteurs grâce au programme et envoyer des ordres", wrongs: ["alimenter le secteur 230 V", "remplacer mécaniquement les roues", "mesurer directement la masse"], levels: ['4eme', '3eme'], exp: "La carte programmable assure la fonction « Traiter » au cœur de la chaîne d'information." },
            { q: "À quoi sert un organigramme (ou algorigramme) en technologie de collège ?", correct: "à représenter graphiquement les étapes, tests et boucles d'un fonctionnement automatisé", wrongs: ["à calculer la facture d'électricité", "à peser les matériaux", "à trier les déchets"], levels: ['4eme', '3eme'], exp: "L'algorigramme utilise des losanges pour les conditions (tests) et des rectangles pour les actions." },
            // 3ème (Brevet — cahier des charges, ACV, prototypage, systèmes pilotés, algorithmique Brevet)
            { q: "Quel document décrit l'ensemble des fonctions, contraintes et critères à respecter pour concevoir un produit ?", correct: "le cahier des charges fonctionnel", wrongs: ["la notice de montage", "la facture d'achat", "le ticket de caisse"], levels: ['4eme', '3eme'], exp: "Le cahier des charges formalise les besoins de l'utilisateur ainsi que les critères et niveaux mesurables." },
            { q: "Quelle suite finie et ordonnée d'instructions permet de résoudre un problème pas à pas ?", correct: "un algorithme", wrongs: ["un actionneur", "une maquette en carton", "un panneau solaire"], levels: ['4eme', '3eme'], exp: "L'algorithme décrit la logique du traitement avant d'être codé dans un programme (ex : Scratch)." },
            { q: "Quelle étape de conception consiste à fabriquer un premier exemplaire fonctionnel pour tester et valider un objet ?", correct: "le prototypage", wrongs: ["le recyclage final", "la commercialisation", "l'archivage"], levels: ['3eme', '4eme'], exp: "Le prototype permet de vérifier que l'objet respecte bien le cahier des charges avant la production." },
            { q: "En 3ème, que signifie le sigle ACV utilisé pour évaluer l'impact écologique d'un objet technique ?", correct: "Analyse du Cycle de Vie", wrongs: ["Atelier de Conception Visuelle", "Alimentation en Courant Variable", "Association des Constructeurs de Véhicules"], levels: ['3eme'], exp: "L'ACV mesure les impacts environnementaux de l'extraction des matériaux jusqu'à la fin de vie et au recyclage." },
            { q: "En programmation (Brevet 3ème), à quoi sert une « variable » dans un programme Scratch ?", correct: "à stocker une valeur (nombre ou texte) qui peut évoluer pendant l'exécution", wrongs: ["à alimenter le moteur en électricité", "à découper le plastique en 3D", "à fixer définitivement la couleur de l'écran"], levels: ['3eme'], exp: "Une variable (ex : score, compteur, température) mémorise une donnée modifiable à chaque étape du programme." },
            { q: "Qu'est-ce que l'écoconception d'un objet technique ?", correct: "intégrer la réduction des impacts environnementaux dès la conception de l'objet", wrongs: ["vendre un objet le plus cher possible", "utiliser uniquement des matériaux non recyclables", "empêcher toute réparation du produit"], levels: ['3eme'], exp: "L'écoconception privilégie la réparabilité, la sobriété énergétique et le recyclage des matériaux." },
            { q: "Dans une chaîne d'énergie, quel organe assure la fonction « Distribuer » en laissant ou non passer l'énergie vers le moteur ?", correct: "un pré-actionneur (relais, interrupteur commandé ou transistor)", wrongs: ["un capteur de température", "un pignon d'engrenage", "un écran LCD"], levels: ['3eme'], exp: "Le pré-actionneur reçoit l'ordre de la chaîne d'information et distribue l'énergie vers le convertisseur." },
            { q: "Quelle solution technique de transmission de mouvement permet de réduire la vitesse et d'augmenter la force (le couple) entre deux axes ?", correct: "un réducteur à engrenages (pignon petit entraînant une grande roue dentée)", wrongs: ["un fil électrique isolé", "un capteur infrarouge", "une résistance chauffante"], levels: ['3eme'], exp: "Quand un petit pignon entraîne une grande roue dentée, la vitesse de rotation diminue et l'effort transmis augmente." }
        ],

        anglais: [
            // 6ème
            { q: "What is the English word for « chien » ?", correct: "dog", wrongs: ["cat", "bird", "fish"], levels: ['6eme'], exp: "Dog = chien ; Cat = chat ; Bird = oiseau." },
            { q: "Complete : 'She ___ my best friend.'", correct: "is", wrongs: ["are", "am", "be"], levels: ['6eme'], exp: "With third person singular (she), use 'is'." },
            { q: "What is the opposite of 'big' ?", correct: "small", wrongs: ["fast", "loud", "heavy"], levels: ['6eme'], exp: "Big ≠ small ; tall ≠ short." },
            { q: "What day comes right after Tuesday ?", correct: "Wednesday", wrongs: ["Thursday", "Monday", "Friday"], levels: ['6eme'], exp: "Monday, Tuesday, Wednesday, Thursday..." },
            // 5ème
            { q: "Choose the correct present continuous : 'Listen, they ___ right now.'", correct: "are singing", wrongs: ["sing", "is singing", "sings"], levels: ['5eme'], exp: "Subject 'they' + are + verb-ing." },
            { q: "What is the irregular plural of 'child' ?", correct: "children", wrongs: ["childs", "childes", "childrens"], levels: ['5eme'], exp: "One child, two children." },
            { q: "How do you translate « Il est midi » in English ?", correct: "It's midday (or 12 o'clock)", wrongs: ["It's midnight", "It's twelve minutes", "It's noon past"], levels: ['5eme'], exp: "Midday ou noon désigne le milieu du jour (12:00)." },
            // 4ème
            { q: "What is the simple past of the irregular verb 'to see' ?", correct: "saw", wrongs: ["seed", "seen", "seeing"], levels: ['4eme'], exp: "See - saw - seen." },
            { q: "Choose the comparative : 'A plane is ___ than a train.'", correct: "faster", wrongs: ["more fast", "fastest", "as fast"], levels: ['4eme'], exp: "Short adjective (fast) takes -er." },
            { q: "What does the phrasal verb 'to look for' mean in French ?", correct: "chercher", wrongs: ["ressembler à", "surveiller", "regarder devant soi"], levels: ['4eme'], exp: "Look for = chercher ; look after = s'occuper de." },
            // 3ème (Brevet)
            { q: "Complete with present perfect : 'I ___ here for three years.'", correct: "have lived", wrongs: ["lived", "had lived", "am living"], levels: ['3eme'], exp: "For an action started in the past and continuing now with 'for'." },
            { q: "Which modal verb expresses strict prohibition ?", correct: "mustn't", wrongs: ["should", "might", "can"], levels: ['3eme'], exp: "Mustn't = il est interdit de." },
            { q: "What does 'it's raining cats and dogs' mean ?", correct: "il pleut des cordes", wrongs: ["des animaux tombent", "il fait grand soleil", "il y a un orage de grêle"], levels: ['3eme'], exp: "Idiomatic expression meaning heavy rain." },
            // 2nde
            { q: "Complete : 'If it rains tomorrow, we ___ stay inside.'", correct: "will", wrongs: ["would", "were", "did"], levels: ['2nde'], exp: "First conditional : If + present, will + infinitive." },
            { q: "What does the false friend 'actually' mean in French ?", correct: "en réalité / en fait", wrongs: ["actuellement", "en action", "efficacement"], levels: ['2nde'], exp: "'Currently' means actuellement ; 'actually' means en fait." },
            // 1ère
            { q: "Which modal expresses logical certainty : 'He worked 14 hours, he ___ be exhausted.'", correct: "must", wrongs: ["might", "should", "could"], levels: ['1ere'], exp: "'Must' expresses high deduction/probability." },
            { q: "What does the linker 'nevertheless' mean ?", correct: "néanmoins / toutefois", wrongs: ["en conséquence", "de plus", "par conséquent"], levels: ['1ere'], exp: "It introduces a contrast or concession." },
            // Terminale
            { q: "Complete third conditional : 'If you had revised, you ___ passed.'", correct: "would have", wrongs: ["will have", "would", "had"], levels: ['terminale'], exp: "Third conditional : If + had + past participle, would have + past participle." },
            { q: "What does the formal verb 'to jeopardize' mean ?", correct: "mettre en péril / compromettre", wrongs: ["justifier", "juger équitablement", "accélérer"], levels: ['terminale'], exp: "To endanger or put at risk." },
            // Enrichissements Anglais (Collège / Lycée / BTS)
            { q: "Choose the right question word : '___ do you live?'", correct: "Where", wrongs: ["Who", "When", "Why"], levels: ['6eme', '5eme'], exp: "'Where' asks about a place (où)." },
            { q: "Translate « J'ai 12 ans » into natural English :", correct: "I am 12 years old", wrongs: ["I have 12 years", "I make 12 years", "I got 12 age"], levels: ['6eme', '5eme'], exp: "In English, age uses the verb 'to be' (I am...)." },
            { q: "Choose the right form : 'They ___ football every Saturday.'", correct: "play", wrongs: ["plays", "playing", "is playing"], levels: ['6eme', '5eme'], exp: "Present simple with 'they' uses the base verb without -s." },
            { q: "Choose the superlative : 'Mount Everest is the ___ mountain in the world.'", correct: "highest", wrongs: ["higher", "most high", "more high"], levels: ['4eme', '3eme'], exp: "Short adjective + -est for the superlative." },
            { q: "Complete with 'since' or 'for' : 'She has worked here ___ 2021.'", correct: "since", wrongs: ["for", "during", "ago"], levels: ['3eme', '2nde'], exp: "'Since' introduces a starting point; 'for' introduces a duration." },
            { q: "What does the expression 'to give up' mean ?", correct: "abandonner", wrongs: ["donner un cadeau", "se lever tôt", "grandir"], levels: ['4eme', '3eme', '2nde'], exp: "Never give up = n'abandonne jamais !" },
            { q: "Choose the passive voice : 'The email ___ sent yesterday.'", correct: "was", wrongs: ["is", "were", "has"], levels: ['2nde', '1ere', 'bts1'], exp: "Past simple passive singular: was + past participle." },
            { q: "In business/technical English, what does 'deadline' mean ?", correct: "date limite / échéance", wrongs: ["ligne électrique coupée", "titre d'un article", "fichier supprimé"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "To meet a deadline = respecter une échéance." },
            { q: "In IT & technical English (BTS/NSI/CIEL), what does 'troubleshooting' mean ?", correct: "dépannage / résolution de panne", wrongs: ["mise à jour matérielle", "création de sauvegarde", "chiffrement de disque"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Troubleshooting is the systematic process of locating and fixing technical issues." },
            { q: "Choose the second conditional : 'If I ___ rich, I would travel around the world.'", correct: "were", wrongs: ["am", "will be", "have been"], levels: ['2nde', '1ere', 'terminale'], exp: "Second conditional (unreal present): If + past simple (were), would + base verb." },
            { q: "In professional English, what does the false friend 'to attend (a meeting)' mean ?", correct: "assister à (une réunion)", wrongs: ["attendre quelqu'un", "annuler une réunion", "entendre un bruit"], levels: ['2nde', '1ere', 'terminale', 'bts1', 'bts2'], exp: "To attend = assister à ; attendre = to wait for." },
            { q: "What does the linking word 'although' express in an argumentative essay ?", correct: "la concession (bien que)", wrongs: ["la cause (parce que)", "le but (afin de)", "la condition (à moins que)"], levels: ['2nde', '1ere', 'terminale', 'bts1', 'bts2'], exp: "Although / even though = bien que." },
            { q: "In business English (STMG / BTS MCO / CG), what does 'turnover' (or 'revenue') refer to ?", correct: "le chiffre d'affaires (ou la rotation du personnel)", wrongs: ["la faillite bancaire", "le remboursement d'impôt", "le congé maternité"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Annual turnover = chiffre d'affaires annuel ; staff turnover = rotation du personnel." },
            { q: "Complete the reported speech : 'She said she ___ call me the next day.'", correct: "would", wrongs: ["will", "can", "shall"], levels: ['2nde', '1ere', 'terminale', 'bts1'], exp: "In reported speech after a past reporting verb, 'will' shifts to 'would'." },
            { q: "What does the adjective 'sustainable' mean in 'sustainable development' ?", correct: "durable / respectueux de l'environnement", wrongs: ["temporaire", "excessivement coûteux", "automatisé"], levels: ['2nde', '1ere', 'terminale', 'bts1', 'bts2'], exp: "Sustainable development = développement durable." },
            { q: "Choose the correct structure : 'I look forward to ___ from you soon.'", correct: "hearing", wrongs: ["hear", "heard", "hears"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "In 'to look forward to', 'to' is a preposition followed by V-ing (gerund)." }
        ],

        emc: [
            // 6ème
            { q: "Quel document officiel régit la vie commune, les droits et les devoirs dans un collège ?", correct: "le règlement intérieur", wrongs: ["le carnet de notes", "le code de la route", "le manuel scolaire"], levels: ['6eme'], exp: "Il s'applique à tous les élèves et personnels de l'établissement." },
            { q: "Quel numéro gratuit d'urgence permet de signaler le harcèlement scolaire en France ?", correct: "le 3018", wrongs: ["le 15", "le 18", "le 112"], levels: ['6eme', '5eme'], exp: "Le 3018 est la ligne nationale dédiée aux jeunes victimes ou témoins." },
            { q: "Qui les élèves élisent-ils au premier trimestre pour siéger au conseil de classe ?", correct: "les délégués de classe", wrongs: ["le proviseur", "les surveillants", "le maire"], levels: ['6eme'], exp: "Deux délégués titulaires représentent la classe toute l'année." },
            // 5ème
            { q: "Quel principe garantit les mêmes droits et opportunités sans distinction de sexe ?", correct: "l'égalité filles-garçons", wrongs: ["le suffrage censitaire", "la coutume", "l'immunité"], levels: ['5eme'], exp: "C'est une valeur fondamentale de la République et de l'École." },
            { q: "Quelle action consiste à apporter bénévolement son aide aux personnes fragiles ?", correct: "la solidarité associative", wrongs: ["la rivalité économique", "le travail forcé", "la taxe"], levels: ['5eme'], exp: "La solidarité renforce la cohésion sociale." },
            // 4ème
            { q: "Quel document officiel affiché dans les établissements garantit la neutralité religieuse de l'État ?", correct: "la Charte de la laïcité à l'école", wrongs: ["le Code civil", "le traité de Rome", "la Déclaration de 1789"], levels: ['4eme'], exp: "Elle rappelle que la laïcité protège la liberté de croire ou de ne pas croire." },
            { q: "Quelle limite légale stricte encadre la liberté d'expression ?", correct: "l'interdiction de l'injure, de la diffamation et de la haine", wrongs: ["l'interdiction de critiquer un texte de loi", "l'obligation de voter", "aucune règle"], levels: ['4eme'], exp: "La liberté des uns s'arrête là où commencent les droits d'autrui." },
            // 3ème (Brevet)
            { q: "À quel âge s'acquiert le droit de vote et la majorité civile en France ?", correct: "18 ans", wrongs: ["16 ans", "21 ans", "20 ans"], levels: ['3eme'], exp: "La majorité a été abaissée de 21 à 18 ans en 1974 par Valéry Giscard d'Estaing." },
            { q: "Quelle est la devise officielle de la République française ?", correct: "Liberté, Égalité, Fraternité", wrongs: ["Travail, Famille, Patrie", "Ordre et Progrès", "Force et Honneur"], levels: ['3eme'], exp: "Elle est inscrite à l'article 2 de la Constitution de 1958." },
            { q: "Quelles deux assemblées votent la loi au Parlement français ?", correct: "l'Assemblée nationale et le Sénat", wrongs: ["le Conseil d'État et le Sénat", "les Députés et les Ministres", "la Cour de cassation et la Mairie"], levels: ['3eme'], exp: "Le système parlementaire français est bicaméral." },
            // 2nde
            { q: "Quel principe de justice dispose que nul ne peut être condamné sans texte de loi clair ?", correct: "la légalité des délits et des peines", wrongs: ["la présomption de culpabilité", "le secret d'État", "l'immunité absolue"], levels: ['2nde'], exp: "Principe énoncé dès 1789 dans la Déclaration des Droits de l'Homme." },
            { q: "En quelle année l'Assemblée générale de l'ONU a-t-elle adopté la DUDH ?", correct: "1948", wrongs: ["1789", "1918", "1968"], levels: ['2nde', '1ere'], exp: "Proclamée à Paris le 10 décembre 1948." },
            // 1ère
            { q: "Comment nomme-t-on un citoyen qui révèle de bonne foi des infractions graves dans l'intérêt public ?", correct: "un lanceur d'alerte", wrongs: ["un espion", "un juge d'instruction", "un délateur vénal"], levels: ['1ere'], exp: "La loi protège les lanceurs d'alerte contre les représailles." },
            { q: "Quelle autorité indépendante régule les médias audiovisuels et numériques en France ?", correct: "l'Arcom (ex-CSA)", wrongs: ["la CNIL", "le Défenseur des droits", "l'Insee"], levels: ['1ere'], exp: "L'Arcom veille au pluralisme des courants d'expression sociopolitiques." },
            // Terminale
            { q: "Quelle haute cour veille à la conformité des lois avec la Constitution ?", correct: "le Conseil constitutionnel", wrongs: ["la Cour de cassation", "le Conseil d'État", "la Cour des comptes"], levels: ['terminale'], exp: "Il traite notamment les Questions Prioritaires de Constitutionnalité (QPC)." },
            { q: "Où siège la Cour Pénale Internationale (CPI) ?", correct: "à La Haye (Pays-Bas)", wrongs: ["à Genève (Suisse)", "à New York (USA)", "à Bruxelles (Belgique)"], levels: ['terminale'], exp: "Elle juge les génocides, crimes contre l'humanité et crimes de guerre." },
            // Enrichissements EMC
            { q: "Quel symbole féminin coiffé d'un bonnet phrygien incarne la République française dans les mairies ?", correct: "Marianne", wrongs: ["Jeanne d'Arc", "Athéna", "Olympe"], levels: ['6eme', '5eme', '3eme'], exp: "Marianne symbolise la liberté et les valeurs républicaines." },
            { q: "Quel est l'hymne national officiel de la France ?", correct: "La Marseillaise", wrongs: ["L'Ode à la joie", "Le Chant du Départ", "Le Temps des cerises"], levels: ['6eme', '5eme', '3eme'], exp: "Composée par Rouget de Lisle en 1792, La Marseillaise est inscrite dans la Constitution." },
            { q: "Qui préside le conseil municipal et administre une commune en France ?", correct: "le maire", wrongs: ["le préfet", "le député", "le procureur"], levels: ['6eme', '5eme', '4eme'], exp: "Le maire est élu par le conseil municipal issu du suffrage universel direct." },
            { q: "Comment appelle-t-on le texte fondamental qui organise les pouvoirs publics en France ?", correct: "la Constitution", wrongs: ["le règlement intérieur", "le décret préfectoral", "le code de commerce"], levels: ['4eme', '3eme', '2nde'], exp: "La France vit sous la Constitution de la Ve République (4 octobre 1958)." },
            { q: "Quel principe de la justice signifie qu'une personne accusée est présumée non coupable jusqu'au jugement définitif ?", correct: "la présomption d'innocence", wrongs: ["le double degré de juridiction", "le secret bancaire", "la grâce présidentielle"], levels: ['4eme', '3eme', '2nde', '1ere'], exp: "Inscrit à l'article 9 de la DDHC de 1789." },
            { q: "Quelle autorité protège les données personnelles des citoyens en France ?", correct: "la CNIL", wrongs: ["l'INSEE", "la Banque de France", "l'ADEME"], levels: ['2nde', '1ere', 'terminale'], exp: "La CNIL veille à l'application de la loi Informatique et Libertés et du RGPD." },
            { q: "Quelles sont les trois couleurs du drapeau national de la République française ?", correct: "bleu, blanc, rouge", wrongs: ["bleu, jaune, rouge", "vert, blanc, rouge", "noir, jaune, rouge"], levels: ['6eme', '5eme'], exp: "Le drapeau tricolore bleu, blanc, rouge est l'emblème national (article 2 de la Constitution)." },
            { q: "En France, quel numéro d'appel d'urgence unique fonctionne gratuitement dans toute l'Union européenne ?", correct: "le 112", wrongs: ["le 911", "le 3615", "le 118"], levels: ['6eme', '5eme', '4eme'], exp: "Le 112 est le numéro d'urgence européen, aux côtés du 15 (SAMU), 17 (Police) et 18 (Pompiers)." },
            { q: "Quel parcours citoyen obligatoire pour les jeunes Français comprend le recensement à 16 ans puis la JDC ?", correct: "le parcours de citoyenneté (Recensement et Journée Défense et Citoyenneté)", wrongs: ["le service militaire de 3 ans", "le concours de la magistrature", "l'inscription au registre du commerce"], levels: ['3eme', '2nde', '1ere'], exp: "L'attestation de recensement (16 ans) et le certificat JDC sont requis pour passer le bac ou le permis." },
            { q: "Selon l'article 1er de la Constitution de 1958, comment est définie la République française ?", correct: "indivisible, laïque, démocratique et sociale", wrongs: ["fédérale, confessionnelle et monarchique", "censitaire et corporatiste", "autocratique et héréditaire"], levels: ['3eme', '2nde', '1ere', 'terminale'], exp: "Article 1er : « La France est une République indivisible, laïque, démocratique et sociale. »" },
            { q: "Quelle autorité constitutionnelle indépendante peut être saisie gratuitement par tout citoyen victime de discrimination ?", correct: "le Défenseur des droits", wrongs: ["la Cour des comptes", "le Conseil économique", "la Banque centrale"], levels: ['2nde', '1ere', 'terminale'], exp: "Le Défenseur des droits protège les droits des usagers, des enfants et lutte contre les discriminations." },
            { q: "Qu'est-ce que la « QPC » (Question Prioritaire de Constitutionnalité) instaurée en 2008 ?", correct: "le droit pour tout justiciable de contester devant un juge une loi portant atteinte aux droits constitutionnels", wrongs: ["un référendum municipal annuel", "une taxe sur les sociétés", "un vote de confiance du Sénat"], levels: ['2nde', '1ere', 'terminale'], exp: "La QPC permet aux citoyens de faire contrôler a posteriori une loi par le Conseil constitutionnel." },
            { q: "En démocratie représentative et délibérative, qu'est-ce qu'un référendum ?", correct: "un vote direct par lequel les citoyens répondent par « oui » ou par « non » à un projet de texte", wrongs: ["la nomination d'un préfet par décret", "une décision de justice pénale", "un sondage d'opinion privé"], levels: ['3eme', '2nde', '1ere', 'terminale'], exp: "Prévu aux articles 3 et 11 de la Constitution : la souveraineté nationale s'exerce par les représentants et par référendum." },
            { q: "Quel texte de 2004 à valeur constitutionnelle consacre le principe de précaution et le droit de vivre dans un environnement équilibré ?", correct: "la Charte de l'environnement", wrongs: ["le Code de la route", "l'ordonnance de Villers-Cotterêts", "le traité de Verdun"], levels: ['2nde', '1ere', 'terminale'], exp: "La Charte de l'environnement de 2004 fait partie intégrante du bloc de constitutionnalité." },
            { q: "En éthique et bioéthique (EMC Terminale), quel principe médical fondamental exige d'informer le patient avant tout acte ?", correct: "le consentement libre et éclairé", wrongs: ["l'obligation de soin secret", "la commercialisation des organes", "le brevetage du génome humain"], levels: ['1ere', 'terminale'], exp: "Les lois de bioéthique garantissent la dignité humaine, la gratuité du don et le consentement libre et éclairé." },
            { q: "Que désigne le « pluralisme des médias » dans un État de droit démocratique ?", correct: "la diversité et l'indépendance des sources d'information permettant aux citoyens de se forger une opinion libre", wrongs: ["l'existence d'une seule chaîne officielle d'État", "l'interdiction de tout débat contradictoire", "la censure préalable des journaux"], levels: ['2nde', '1ere', 'terminale'], exp: "Le pluralisme de la presse et de l'audiovisuel est une condition essentielle de la démocratie." }
        ],

        philo: [
            // Terminale uniquement (programme du Baccalauréat)
            { q: "Quel philosophe grec antique affirmait : « Tout ce que je sais, c'est que je ne sais rien » ?", correct: "Socrate", wrongs: ["Aristote", "Épicure", "Héraclite"], levels: ['terminale'], exp: "Socrate utilisait la maïeutique et l'ironie pour inciter chacun à examiner ses préjugés." },
            { q: "Dans le mythe de Platon (La République), que permet l'anneau trouvé par le berger Gygès ?", correct: "de devenir invisible à volonté", wrongs: ["de voler dans les airs", "de lire dans les pensées", "de transformer le plomb en or"], levels: ['terminale'], exp: "Ce mythe interroge si l'on resterait juste si l'on était certain de l'impunité." },
            { q: "Quelle célèbre allégorie de Platon montre des prisonniers enchaînés prenant des ombres pour la réalité ?", correct: "l'allégorie de la caverne", wrongs: ["le mythe de Sisyphe", "le tonneau des Danaïdes", "le fil d'Ariane"], levels: ['terminale'], exp: "Elle illustre le passage difficile de l'opinion sensible vers la connaissance intelligible." },
            { q: "Selon Aristote, par quelle disposition d'esprit débute toute quête philosophique ?", correct: "l'étonnement", wrongs: ["la peur", "l'ambition", "le dégoût"], levels: ['terminale'], exp: "S'étonner pousse l'esprit à rechercher les causes premières." },
            { q: "Quel concept désigne la capacité humaine de faire des choix sans détermination extérieure absolue ?", correct: "le libre arbitre", wrongs: ["le fatalisme", "le déterminisme absolu", "l'instinct"], levels: ['terminale'], exp: "Le libre arbitre fonde la responsabilité morale de nos actes." },
            { q: "Qui a formulé la certitude inaugurale : « Je pense, donc je suis » (Cogito, ergo sum) ?", correct: "René Descartes", wrongs: ["Jean-Jacques Rousseau", "Blaise Pascal", "David Hume"], levels: ['terminale'], exp: "Dans le 'Discours de la méthode' (1637), après l'épreuve du doute méthodique." },
            { q: "Quelle doctrine antique d'Épictète invite à distinguer ce qui dépend de nous de ce qui n'en dépend pas ?", correct: "le stoïcisme", wrongs: ["l'épicurisme", "le scepticisme", "le cynisme"], levels: ['terminale'], exp: "Le stoïcisme recherche l'ataraxie (tranquillité de l'âme) par la maîtrise de ses jugements." },
            { q: "Pour Jean-Jacques Rousseau, dans quel état hypothétique vivait l'homme avant les lois et la société civile ?", correct: "l'état de nature", wrongs: ["l'état de guerre permanente", "le siècle d'or industriel", "la féodalité"], levels: ['terminale'], exp: "Pour Rousseau, l'état de nature est une fiction théorique permettant de penser le contrat social." },
            { q: "Pour Sigmund Freud, quelle instance psychique abrite les désirs et pulsions refoulés ?", correct: "le Ça (l'Inconscient)", wrongs: ["le Surmoi", "le Moi conscient", "la raison pure"], levels: ['terminale'], exp: "Le Ça obéit au principe de plaisir, tandis que le Surmoi représente les interdits intériorisés." },
            { q: "Quel impératif moral kantien exige que la maxime de notre action puisse être universalisée ?", correct: "l'impératif catégorique", wrongs: ["l'impératif hypothétique", "la loi du talion", "l'utilitarisme"], levels: ['terminale'], exp: "Agis de telle sorte que la maxime de ta volonté puisse toujours valoir comme loi universelle." },
            { q: "Quel philosophe existentialiste a écrit : « L'existence précède l'essence » et « L'homme est condamné à être libre » ?", correct: "Jean-Paul Sartre", wrongs: ["Albert Camus", "Michel Foucault", "Arthur Schopenhauer"], levels: ['terminale'], exp: "Pour Sartre, l'humain n'a pas de nature prédéfinie ; il se définit par ses choix et ses actes." },
            { q: "Pour Karl Marx, quel phénomène dépossède le prolétaire du fruit et du sens de son travail ?", correct: "l'aliénation", wrongs: ["la sublimation", "l'émancipation", "l'ataraxie"], levels: ['terminale'], exp: "L'ouvrier devient étranger au produit qu'il fabrique et à sa propre activité créatrice." },
            { q: "Dans « Le Prince », quel penseur florentin analyse le pouvoir politique de manière réaliste et stratégique ?", correct: "Nicolas Machiavel", wrongs: ["Thomas More", "Montesquieu", "Alexis de Tocqueville"], levels: ['terminale'], exp: "Machiavel dissocie l'efficacité politique pragmatique de la morale traditionnelle." },
            { q: "Chez Baruch Spinoza, comment appelle-t-on l'effort par lequel chaque chose tend à persévérer dans son être ?", correct: "le conatus", wrongs: ["le logos", "le noumène", "le cogito"], levels: ['terminale'], exp: "Dans l'Éthique, le conatus est l'essence même de chaque être singulier." },
            { q: "Pour Karl Popper, quel critère distingue une théorie scientifique d'une croyance irréfutable ?", correct: "la réfutabilité (falsifiabilité)", wrongs: ["la popularité", "la certitude absolue", "l'autorité traditionnelle"], levels: ['terminale'], exp: "Une théorie est scientifique si une expérience peut potentiellement la mettre en défaut." },
            { q: "Dans la philosophie d'Épicure, quel est le souverain bien recherché par le sage ?", correct: "l'ataraxie (absence de trouble de l'âme)", wrongs: ["la richesse matérielle", "la gloire politique", "la souffrance ascétique"], levels: ['terminale'], exp: "L'épicurisme prône une vie sobre visant l'absence de douleur corporelle et de trouble psychique." },
            { q: "Selon Hannah Arendt, quelle notion désigne le fait que des crimes extrêmes puissent être commis par des fonctionnaires dépourvus de pensée critique ?", correct: "la banalité du mal", wrongs: ["la volonté de puissance", "la mauvaise foi", "le contrat social"], levels: ['terminale'], exp: "Formulée lors du procès Eichmann (1961), elle souligne le danger de l'absence de jugement." },
            { q: "Chez Jean-Paul Sartre, comment nomme-t-on le mensonge à soi-même par lequel un individu nie sa propre liberté ?", correct: "la mauvaise foi", wrongs: ["l'aliénation", "le refoulement", "le doute hyperbolique"], levels: ['terminale'], exp: "La mauvaise foi consiste à fuir l'angoisse de la liberté derrière des excuses ou un rôle." }
        ],
        nsi: [
            // Lycée uniquement (2nde SNT, 1ere NSI, Terminale NSI)
            { q: "Combien de bits contient exactement un octet (byte) ?", correct: "8 bits", wrongs: ["4 bits", "16 bits", "10 bits"], levels: ['2nde', '1ere', 'terminale'], exp: "Un octet est toujours composé de 8 bits (valeurs 0 ou 1)." },
            { q: "Quel langage est utilisé pour structurer le contenu sémantique d'une page Web ?", correct: "HTML", wrongs: ["CSS", "Python", "SQL"], levels: ['2nde', '1ere'], exp: "HTML (HyperText Markup Language) définit la structure et les balises de la page." },
            { q: "Quelle mémoire volatile rapide perd ses données lorsque l'ordinateur s'éteint ?", correct: "la mémoire vive (RAM)", wrongs: ["la mémoire morte (ROM)", "le disque SSD", "la clé USB"], levels: ['2nde', '1ere'], exp: "La RAM stocke temporairement les programmes et données en cours d'exécution." },
            { q: "En Python, quel type de variable contient une collection ordonnée et modifiable d'éléments entre crochets ?", correct: "une liste (list)", wrongs: ["un tuple", "un dictionnaire", "un entier (int)"], levels: ['2nde', '1ere', 'terminale', 'bts1'], exp: "Une liste s'écrit [1, 2, 3] et est mutable." },
            { q: "En Python, quel type associe des clés uniques à des valeurs entre accolades ?", correct: "un dictionnaire (dict)", wrongs: ["une liste (list)", "un tuple", "un booléen"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Exemple : {'nom': 'Ada', 'note': 19}." },
            { q: "Quelle requête SQL permet d'extraire des données d'une table sans les modifier ?", correct: "SELECT", wrongs: ["INSERT", "UPDATE", "DELETE"], levels: ['2nde', '1ere', 'terminale', 'bts1', 'bts2'], exp: "SELECT permet d'interroger la base de données relationnelle." },
            { q: "Quelle est la valeur binaire du nombre décimal 13 ?", correct: "1101", wrongs: ["1011", "1110", "1001"], levels: ['1ere', 'terminale', 'bts1'], exp: "13 = 8 + 4 + 0 + 1, soit 1101 en base 2." },
            { q: "Quel protocole sécurise les échanges Web en chiffrant les communications avec TLS ?", correct: "HTTPS", wrongs: ["HTTP", "FTP", "DNS"], levels: ['2nde', '1ere', 'terminale', 'bts1', 'bts2'], exp: "Le 'S' de HTTPS signifie Secure (port standard 443)." },
            { q: "Dans le modèle Von Neumann, quelle unité décode et orchestre l'exécution des instructions ?", correct: "l'unité de contrôle", wrongs: ["l'unité arithmétique et logique", "la mémoire de masse", "le bus de données"], levels: ['1ere', 'terminale', 'bts1'], exp: "L'unité de contrôle (séquenceur) pilote le cycle instruction (fetch, decode, execute)." },
            { q: "Quelle est la complexité temporelle du tri fusion (merge sort) dans le pire des cas ?", correct: "O(N log N)", wrongs: ["O(N²)", "O(N)", "O(log N)"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Le tri fusion applique 'diviser pour régner' en O(N log N)." },
            { q: "Quelle est la complexité temporelle d'une recherche dichotomique dans un tableau trié de taille N ?", correct: "O(log N)", wrongs: ["O(N)", "O(N²)", "O(1)"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "La zone de recherche est divisée par 2 à chaque comparaison." },
            { q: "En programmation, comment appelle-t-on une fonction qui s'appelle elle-même avec un cas de base ?", correct: "une fonction récursive", wrongs: ["une fonction itérative", "une fonction anonyme", "un générateur"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "La récursivité décompose un problème en sous-problèmes identiques jusqu'au cas de base." },
            { q: "Dans un arbre binaire de recherche (ABR), pour chaque nœud, les valeurs du sous-arbre gauche sont :", correct: "strictement inférieures à la valeur du nœud", wrongs: ["strictement supérieures", "aléatoires", "toujours nulles"], levels: ['terminale', 'bts1', 'bts2'], exp: "C'est l'invariant structurel d'un arbre binaire de recherche." },
            { q: "Quel protocole réseau traduit un nom de domaine (ex: eduquest.fr) en adresse IP ?", correct: "le DNS (Domain Name System)", wrongs: ["le DHCP", "l'ARP", "le TCP"], levels: ['2nde', '1ere', 'terminale', 'bts1', 'bts2'], exp: "Le DNS est l'annuaire distribué traduisant les noms de domaine en adresses IP." },
            { q: "Quelle structure de données linéaire suit le principe LIFO (Last In, First Out) ?", correct: "une pile (stack)", wrongs: ["une file (queue)", "un graphe", "une table de hachage"], levels: ['terminale', 'bts1', 'bts2'], exp: "Dans une pile, le dernier élément empilé est le premier dépilé." },
            { q: "Quelle structure de données linéaire suit le principe FIFO (First In, First Out) ?", correct: "une file (queue)", wrongs: ["une pile (stack)", "un arbre binaire", "un dictionnaire"], levels: ['terminale', 'bts1', 'bts2'], exp: "Dans une file, le premier élément arrivé est le premier sorti." },
            { q: "Quel modèle de cryptographie utilise une clé publique pour chiffrer et une clé privée pour déchiffrer ?", correct: "le chiffrement asymétrique (ex: RSA)", wrongs: ["le chiffrement symétrique (AES)", "le code de César", "le hachage SHA-256"], levels: ['terminale', 'bts1', 'bts2'], exp: "La clé publique peut être partagée librement sans compromettre le déchiffrement." },
            { q: "Quel protocole de routage cherche le plus court chemin dans un graphe pondéré grâce à l'algorithme de Dijkstra ?", correct: "OSPF", wrongs: ["RIP (comptage de sauts)", "DNS", "HTTP"], levels: ['terminale', 'bts1', 'bts2'], exp: "OSPF utilise le coût des liaisons (bande passante) avec l'algorithme de Dijkstra." },
            { q: "En programmation orientée objet (NSI Terminale / BTS SIO-CIEL), quel principe consiste à regrouper données et méthodes en protégeant l'état interne d'un objet ?", correct: "l'encapsulation", wrongs: ["la fragmentation", "la compilation croisée", "la réplication DNS"], levels: ['terminale', 'bts1', 'bts2'], exp: "L'encapsulation masque les attributs internes (privés) et expose une interface contrôlée (méthodes publiques)." },
            { q: "Dans un système d'exploitation (Linux / Windows), quel est le rôle principal de l'ordonnanceur (scheduler) ?", correct: "répartir le temps processeur entre les différents processus et threads actifs", wrongs: ["augmenter la taille physique du disque dur", "générer les certificats TLS", "formater les pages HTML"], levels: ['terminale', 'bts1', 'bts2'], exp: "L'ordonnanceur partage le CPU en commutant rapidement entre les processus prêts à s'exécuter." },
            { q: "En bases de données relationnelles (Terminale / BTS), quelle clause SQL filtre les lignes AVANT le regroupement GROUP BY ?", correct: "WHERE", wrongs: ["HAVING", "ORDER BY", "LIMIT"], levels: ['terminale', 'bts1', 'bts2'], exp: "WHERE filtre les enregistrements individuels ; HAVING filtre les groupes agrégés après GROUP BY." },
            { q: "En gestion de versions (BTS SIO / CIEL), quelle commande Git crée une copie complète d'un dépôt distant en local ?", correct: "git clone", wrongs: ["git status", "git log", "git diff"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "git clone télécharge l'historique complet et configure le dépôt distant 'origin'." }
        ],
        ses: [
            // Lycée uniquement (2nde, 1ere, Terminale)
            { q: "Quelle formule permet de calculer le Chiffre d'Affaires (CA) d'une entreprise ?", correct: "Prix de vente × Quantité vendue", wrongs: ["Prix de vente − Coûts de production", "Bénéfice ÷ Capital", "Recettes + Impôts"], levels: ['2nde', '1ere', 'terminale'], exp: "Le CA représente le montant total des ventes (quantité × prix unitaire)." },
            { q: "Comment appelle-t-on la richesse réelle créée par une entreprise (Production − Consommations intermédiaires) ?", correct: "la Valeur Ajoutée (VA)", wrongs: ["le Bénéfice net", "le Dividende", "le Capital social"], levels: ['2nde', '1ere', 'terminale'], exp: "La VA mesure la valeur économique créée par l'activité propre de l'entreprise." },
            { q: "Selon le modèle de marché concurrentiel, lorsque le prix d'un bien augmente, en règle générale :", correct: "la demande diminue et l'offre augmente", wrongs: ["la demande augmente et l'offre diminue", "l'offre et la demande s'annulent", "la demande devient infinie"], levels: ['2nde', '1ere', 'terminale'], exp: "Loi de l'offre (croissante avec le prix) et de la demande (décroissante avec le prix)." },
            { q: "Comment appelle-t-on l'apprentissage des règles, valeurs et normes sociales dès l'enfance ?", correct: "la socialisation primaire", wrongs: ["la socialisation secondaire", "l'acculturation forcée", "l'émancipation légale"], levels: ['2nde', '1ere', 'terminale'], exp: "La socialisation primaire est transmise dès l'enfance par la famille et l'école." },
            { q: "Que mesure le Produit Intérieur Brut (PIB) d'un pays sur une année ?", correct: "la somme des valeurs ajoutées créées sur le territoire", wrongs: ["le montant total de la dette publique", "le nombre d'entreprises créées", "l'épargne totale des ménages"], levels: ['2nde', '1ere', 'terminale'], exp: "Le PIB agrège les richesses (valeurs ajoutées) produites sur le territoire national." },
            { q: "Comment nomme-t-on un marché sur lequel une seule entreprise fait face à une multitude d'acheteurs ?", correct: "un monopole", wrongs: ["un oligopole", "la concurrence pure et parfaite", "un monopsone"], levels: ['2nde', '1ere'], exp: "En situation de monopole, l'entreprise dispose d'un fort pouvoir de marché (faiseur de prix)." },
            // 1ère
            { q: "Dans un marché de concurrence pure et parfaite (CPP), que signifie l'hypothèse d'atomicité ?", correct: "un grand nombre d'acheteurs et de vendeurs sans pouvoir de marché individuel", wrongs: ["un monopole d'État", "des produits tous différents", "des barrières strictes à l'entrée"], levels: ['1ere', 'terminale'], exp: "Aucun acteur ne peut influencer seul le prix : ils sont 'preneurs de prix' (price takers)." },
            { q: "Comment qualifie-t-on la conséquence involontaire de l'action d'un agent sur un tiers, sans compensation financière (ex: la pollution) ?", correct: "une externalité (négative)", wrongs: ["une asymétrie d'information", "un bien collectif", "un monopole naturel"], levels: ['1ere', 'terminale'], exp: "La pollution est l'exemple type d'externalité négative non prise en compte par le marché." },
            { q: "Quelle institution est en charge de la politique monétaire et de la stabilité des prix dans la zone euro ?", correct: "la Banque Centrale Européenne (BCE)", wrongs: ["le FMI", "la Commission Européenne", "la Banque Mondiale"], levels: ['1ere', 'terminale'], exp: "La BCE pilote les taux directeurs pour maintenir l'inflation autour de 2%." },
            { q: "Quelle notion désigne la situation où un acheteur ou vendeur dispose de plus d'informations que l'autre lors d'une transaction ?", correct: "l'asymétrie d'information", wrongs: ["l'atomicité de marché", "la concurrence parfaite", "la rationalité absolue"], levels: ['1ere', 'terminale'], exp: "Théorisée par Akerlof (marché des voitures d'occasion)." },
            { q: "Comment appelle-t-on un bien non rival et non excluable (ex : l'éclairage public ou la défense nationale) ?", correct: "un bien collectif", wrongs: ["un bien commun", "un bien privatif", "un bien de club"], levels: ['1ere', 'terminale'], exp: "Un bien collectif est financé par l'État en raison du phénomène du passager clandestin." },
            // Terminale
            { q: "Pour Joseph Schumpeter, quel processus révolutionne sans cesse les structures économiques en détruisant les anciennes activités au profit des nouvelles ?", correct: "la destruction créatrice", wrongs: ["la main invisible", "la division internationale du travail", "la théorie du ruissellement"], levels: ['terminale'], exp: "L'entrepreneur innovateur est le moteur de la destruction créatrice." },
            { q: "Selon David Ricardo, quel principe explique l'intérêt pour chaque pays de se spécialiser là où sa productivité relative est la meilleure ?", correct: "la théorie des avantages comparatifs", wrongs: ["le mercantilisme", "le protectionnisme éducateur", "la théorie des débouchés"], levels: ['terminale'], exp: "Ricardo démontre que le commerce international peut bénéficier à tous via les avantages comparatifs." },
            { q: "Quel coefficient compris entre 0 (égalité parfaite) et 1 (inégalité totale) mesure les inégalités de revenus d'une population ?", correct: "le coefficient de Gini", wrongs: ["l'indice de Herfindahl", "le PIB par habitant", "le ratio de Sharpe"], levels: ['terminale'], exp: "L'indice de Gini synthétise la courbe de Lorenz des revenus ou patrimoines." },
            { q: "Pour Karl Marx, sur quelle contradiction fondamentale repose le système capitaliste ?", correct: "la lutte des classes entre bourgeois (possesseurs du capital) et prolétaires", wrongs: ["l'absence de libre-échange", "la surabondance des monnaies", "le manque de formation ouvrière"], levels: ['terminale'], exp: "Pour Marx, l'histoire humaine est structurée par la lutte des classes." },
            { q: "Comment appelle-t-on le paradoxe selon lequel l'amélioration de l'efficacité énergétique peut accroître la consommation totale de ressources ?", correct: "l'effet rebond (paradoxe de Jevons)", wrongs: ["l'effet Veblen", "la tragédie des biens communs", "l'aléa moral"], levels: ['terminale'], exp: "Les gains d'efficacité abaissent le coût d'usage, incitant à consommer davantage." },
            { q: "En sociologie (Pierre Bourdieu), quelles sont les trois grandes formes de capital détenues par les individus ?", correct: "le capital économique, le capital culturel et le capital social", wrongs: ["le capital fixe, le capital solaire et le capital minier", "le capital bancaire, le capital fiscal et le capital postal", "le capital primaire, secondaire et tertiaire"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Bourdieu ajoute également le capital symbolique (prestige, reconnaissance)." },
            { q: "En économie, que mesure l'élasticité-prix de la demande d'un bien ?", correct: "la sensibilité (variation en %) de la quantité demandée suite à une variation de 1 % de son prix", wrongs: ["la durée de vie physique du produit", "le poids du produit en kilogrammes", "le taux d'imposition de l'entreprise"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Pour un bien normal, l'élasticité-prix de la demande est généralement négative." },
            { q: "Comment appelle-t-on un marché dominé par un petit nombre de grandes entreprises (ex : téléphonie mobile, aéronautique) ?", correct: "un oligopole", wrongs: ["un monopole pur", "une concurrence atomistique", "un monopsone"], levels: ['2nde', '1ere', 'terminale', 'bts1', 'bts2'], exp: "En oligopole, quelques offreurs font face à une multitude de demandeurs." },
            { q: "En sociologie, comment appelle-t-on le changement de position sociale d'un individu par rapport à celle de ses parents ?", correct: "la mobilité sociale intergénérationnelle", wrongs: ["la socialisation primaire", "la déviance anomique", "l'intégration monétaire"], levels: ['terminale', 'bts1'], exp: "On l'étudie à l'aide des tables de mobilité (destinée et recrutement) basées sur les PCS." }
        ],

        allemand: [
            // 6ème → BTS 2 (Allemand LV1 / Bilangue / LV2 / Professionnel BTS — programme officiel)
            // 6ème
            { q: "En allemand, comment dit-on « Bonjour » le matin ?", correct: "Guten Morgen", wrongs: ["Gute Nacht", "Auf Wiedersehen", "Guten Abend"], levels: ['6eme', '5eme'], exp: "Guten Morgen (matin), Guten Tag (journée), Guten Abend (soir), Gute Nacht (bonne nuit)." },
            { q: "Comment dit-on « Je m'appelle Lukas » en allemand ?", correct: "Ich heiße Lukas", wrongs: ["Ich habe Lukas", "Ich gehe Lukas", "Ich wohne Lukas"], levels: ['6eme', '5eme'], exp: "Le verbe « heißen » signifie s'appeler : ich heiße, du heißt, er/sie heißt." },
            { q: "Quelle règle d'orthographe s'applique à TOUS les noms communs (substantifs) en allemand ?", correct: "Ils commencent toujours par une majuscule (ex : der Tisch, das Buch)", wrongs: ["Ils s'écrivent toujours en minuscules", "Ils finissent toujours par -e", "Ils ne prennent jamais d'article"], levels: ['6eme', '5eme'], exp: "En allemand, chaque nom commun (der Hund, die Schule, das Haus) porte obligatoirement une majuscule." },
            { q: "Quel est l'article défini neutre singulier (nominatif) en allemand ?", correct: "das", wrongs: ["der", "die", "den"], levels: ['6eme', '5eme'], exp: "Les trois genres au nominatif singulier sont : der (masculin), die (féminin) et das (neutre)." },
            { q: "Comment dit-on « J'ai douze ans » en allemand ?", correct: "Ich bin zwölf Jahre alt", wrongs: ["Ich habe zwölf Jahre", "Ich bin zwanzig Jahre alt", "Ich heiße zwölf Jahre"], levels: ['6eme', '5eme'], exp: "En allemand, on utilise le verbe « sein » (être) pour donner son âge : Ich bin 12 Jahre alt." },
            { q: "Quelle est la capitale de l'Allemagne ?", correct: "Berlin", wrongs: ["München (Munich)", "Hamburg (Hambourg)", "Frankfurt (Francfort)"], levels: ['6eme', '5eme'], exp: "Berlin est la capitale de la République fédérale d'Allemagne (Bundesrepublik Deutschland)." },
            { q: "Comment dit-on « Merci beaucoup » en allemand ?", correct: "Vielen Dank (ou Danke schön)", wrongs: ["Bitte sehr", "Entschuldigung", "Bis bald"], levels: ['6eme', '5eme'], exp: "Vielen Dank / Danke schön = Merci beaucoup ; Bitte sehr = Je vous en prie." },
            // 5ème
            { q: "Quels sont les trois principaux pays germanophones désignés par l'acronyme « D-A-CH » ?", correct: "L'Allemagne (Deutschland), l'Autriche (Österreich) et la Suisse (die Schweiz)", wrongs: ["Le Danemark, l'Autriche et la Belgique", "L'Allemagne, les Pays-Bas et la Pologne", "L'Autriche, la Suède et la Norvège"], levels: ['5eme', '4eme', '3eme'], exp: "D = Deutschland, A = Austria (Österreich), CH = Confoederatio Helvetica (die Schweiz)." },
            { q: "Dans la phrase « Ich ___ um 7 Uhr ___ » (aufstehen = se lever, verbe à particule séparable), quelle forme est correcte ?", correct: "stehe ... auf", wrongs: ["aufstehe ... —", "stehe auf ... —", "auf ... stehe"], levels: ['5eme', '4eme', '3eme'], exp: "Au présent en proposition principale, la particule séparable (auf) se rejette en fin de phrase : Ich stehe um 7 Uhr auf." },
            { q: "Comment forme-t-on la négation devant un nom sans article ou avec « ein » (« Je n'ai pas de frère ») ?", correct: "Ich habe keinen Bruder", wrongs: ["Ich habe nicht einen Bruder", "Ich habe kein Bruder", "Ich bin keinen Bruder"], levels: ['5eme', '4eme'], exp: "Devant un nom indéfini, on emploie « kein » décliné : Bruder est masculin à l'accusatif → keinen Bruder." },
            { q: "Complète : « Er ___ (fahren) jeden Tag mit dem Fahrrad zur Schule. »", correct: "fährt", wrongs: ["fahrt", "fähren", "fährst"], levels: ['5eme', '4eme'], exp: "Le verbe fort « fahren » prend un Umlaut (a → ä) à la 2e et 3e personne du singulier : du fährst, er fährt." },
            { q: "Comment dit-on « Il y a un parc dans ma ville » en allemand ?", correct: "Es gibt einen Park in meiner Stadt", wrongs: ["Es hat ein Park in meiner Stadt", "Es ist einen Park in meiner Stadt", "Er gibt ein Park in meiner Stadt"], levels: ['5eme', '4eme', '3eme'], exp: "« Es gibt » (il y a) est toujours suivi de l'accusatif : der Park → einen Park." },
            // 4ème
            { q: "En allemand, quelle est la place obligatoire du verbe conjugué dans une phrase déclarative simple ?", correct: "En deuxième position (V2), même si un complément de temps commence la phrase", wrongs: ["Toujours en première position", "Toujours à la toute fin", "Uniquement après trois mots"], levels: ['4eme', '3eme', '2nde'], exp: "Ex : « Heute gehe ich ins Kino » (Heute = pos. 1, gehe = pos. 2, ich = pos. 3)." },
            { q: "Quel est l'article défini masculin singulier à l'ACCUSATIF (ex : « Ich kaufe ___ Tisch ») ?", correct: "den", wrongs: ["der", "dem", "des"], levels: ['4eme', '3eme'], exp: "À l'accusatif, seul le masculin singulier change : der → den (die et das restent inchangés)." },
            { q: "Quelle série de prépositions allemandes est TOUJOURS suivie du DATIF ?", correct: "aus, bei, mit, nach, seit, von, zu", wrongs: ["durch, für, gegen, ohne, um", "weil, dass, obwohl, wenn", "und, aber, oder, denn"], levels: ['4eme', '3eme', '2nde'], exp: "Moyen mnémotechnique classique : aus, bei, mit, nach, seit, von, zu → toujours le Datif !" },
            { q: "Avec une préposition mixte (in, auf, an, unter...), quand utilise-t-on le DATIF plutôt que l'ACCUSATIF ?", correct: "Pour indiquer un lieu fixe sans changement de lieu (question Wo ?)", wrongs: ["Pour indiquer un déplacement vers un lieu (question Wohin ?)", "Pour indiquer la cause", "Uniquement au futur"], levels: ['4eme', '3eme', '2nde'], exp: "Wo ? (position fixe) → Datif ; Wohin ? (direction / mouvement) → Accusatif." },
            { q: "Complète avec le verbe de modalité « dürfen » (avoir la permission) : « Hier ___ man nicht rauchen. »", correct: "darf", wrongs: ["darft", "dürft", "dürfen"], levels: ['4eme', '3eme'], exp: "« Man » (on) se conjugue comme la 3e personne du singulier : man darf (sans -t pour les modaux)." },
            // 3ème
            { q: "Dans une proposition subordonnée introduite par « weil » (parce que), où se place le verbe conjugué ?", correct: "À la toute fin de la proposition subordonnée", wrongs: ["Juste après « weil »", "En deuxième position", "Avant la virgule"], levels: ['3eme', '2nde', '1ere'], exp: "Ex : « Ich bleibe zu Hause, weil ich krank bin. » (Le verbe conjugué « bin » est rejeté en fin de subordonnée)." },
            { q: "Quelle est la forme correcte du verbe « sein » au Präteritum (prétérit) à la 1re et 3e personne du singulier ?", correct: "ich war / er war", wrongs: ["ich bin / er ist", "ich werde / er wird", "ich hatte / er hatte"], levels: ['3eme', '2nde'], exp: "Au prétérit : sein → war (ich war, du warst, er war, wir waren) ; haben → hatte." },
            { q: "Comment forme-t-on le comparatif et le superlatif irréguliers de « gut » (bon/bien) en allemand ?", correct: "besser / am besten", wrongs: ["guter / am gutesten", "mehr gut / am meisten gut", "lieber / am liebsten"], levels: ['3eme', '2nde'], exp: "gut → besser → am besten (et gern → lieber → am liebsten ; viel → mehr → am meisten)." },
            { q: "Que signifie le célèbre faux-ami allemand « bekommen » ?", correct: "recevoir / obtenir (et NON « devenir »)", wrongs: ["devenir", "commencer", "revenir"], levels: ['3eme', '2nde', '1ere'], exp: "« Bekommen » = recevoir (« devenir » se dit « werden »)." },
            { q: "Quel événement historique allemand est commémoré pour la nuit du 9 novembre 1989 (« der Mauerfall ») ?", correct: "La chute du mur de Berlin", wrongs: ["La signature du traité de Rome", "La création de l'euro", "La fondation de l'Empire romain"], levels: ['3eme', '2nde', 'terminale'], exp: "L'ouverture du mur de Berlin (9 novembre 1989) ouvre la voie à la réunification allemande (3 octobre 1990)." },
            { q: "Quel auxiliaire sert à former le futur I en allemand (ex : « Morgen ___ ich nach Köln fahren ») ?", correct: "werde (verbe werden + infinitif à la fin)", wrongs: ["habe (haben + infinitif)", "bin (sein + infinitif)", "gehe (gehen + infinitif)"], levels: ['3eme', '2nde', '1ere'], exp: "Futur I : werden conjugué en position 2 + infinitif en fin de phrase." },
            // 2nde
            { q: "Quel traité signé le 22 janvier 1963 par Charles de Gaulle et Konrad Adenauer scelle la réconciliation franco-allemande ?", correct: "Le traité de l'Élysée (Élysée-Vertrag)", wrongs: ["Le traité de Westphalie", "Le traité de Versailles", "Le traité de Schengen"], levels: ['2nde', '1ere', 'terminale'], exp: "Il institue notamment l'OFAJ (Office franco-allemand pour la jeunesse) et la journée franco-allemande du 22 janvier." },
            { q: "Comment exprime-t-on le but avec même sujet (« Je travaille dur pour réussir l'examen ») en allemand ?", correct: "um ... zu + infinitif (um die Prüfung zu bestehen)", wrongs: ["für ... zu + infinitif", "weil ... zu + infinitif", "damit ... zu + infinitif"], levels: ['2nde', '1ere', 'terminale'], exp: "Même sujet → um ... zu + infinitif ; sujets différents → subordonnée avec « damit »." },
            { q: "Quelle conjonction emploie-t-on pour traduire « quand » devant un événement UNIQUE du passé (« Quand j'étais enfant... ») ?", correct: "als (« Als ich ein Kind war... »)", wrongs: ["wenn", "wann", "weil"], levels: ['2nde', '1ere', 'terminale'], exp: "« Als » = fait unique au passé ; « wenn » = présent, futur ou action répétée au passé ; « wann » = interrogation." },
            { q: "Quelle conjonction de subordination signifie « bien que » et rejette le verbe conjugué à la fin ?", correct: "obwohl", wrongs: ["deshalb", "trotzdem", "denn"], levels: ['2nde', '1ere', 'terminale', 'bts1'], exp: "Ex : « Obwohl es regnet, gehen wir spazieren. » (À la différence de « trotzdem », adverbe suivi d'inversion)." },
            { q: "Quel écrivain allemand majeur du mouvement « Sturm und Drang » puis du classicisme de Weimar est l'auteur de « Faust » ?", correct: "Johann Wolfgang von Goethe", wrongs: ["Franz Kafka", "Bertolt Brecht", "Heinrich Böll"], levels: ['2nde', '1ere', 'terminale'], exp: "Goethe (1749-1832) est une figure centrale de la littérature allemande, avec Friedrich Schiller." },
            // 1ère & Terminale
            { q: "Comment forme-t-on le passif d'action (Vorgangspassiv) au présent en allemand (« La maison est construite ») ?", correct: "werden conjugué + Participe II (« Das Haus wird gebaut »)", wrongs: ["sein + infinitif", "haben + Participe II", "machen + Participe II"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Passif d'action : werden + Participe II (Das Haus wird gebaut ; au prétérit : wurde gebaut)." },
            { q: "À quoi sert le Konjunktiv II (« ich hätte, ich wäre, ich würde machen ») en allemand ?", correct: "Exprimer l'irréel, le souhait, l'hypothèse ou une demande polie (équivalent du conditionnel)", wrongs: ["Exprimer un ordre brutal", "Raconter un fait historique avéré au passé simple", "Remplacer le pluriel des noms"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Ex : « Wenn ich Zeit hätte, würde ich nach Wien reisen. » / « Könnten Sie mir bitte helfen? »" },
            { q: "Combien de Länder (États fédérés) composent la République fédérale d'Allemagne (Bundesrepublik Deutschland) ?", correct: "16 Bundesländer (dont 3 villes-États : Berlin, Hambourg et Brême)", wrongs: ["10 Bundesländer", "27 Bundesländer", "8 Bundesländer"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "L'Allemagne est un État fédéral de 16 Länder, chacun doté de son parlement et de sa politique éducative." },
            { q: "Quelle date correspond à la fête nationale allemande (« Tag der Deutschen Einheit », Réunification) ?", correct: "Le 3 octobre (3. Oktober 1990)", wrongs: ["Le 14 juillet", "Le 9 novembre", "Le 1er mai"], levels: ['1ere', 'terminale', 'bts1'], exp: "La réunification officielle de la RFA et de la RDA est entrée en vigueur le 3 octobre 1990." },
            { q: "Complète au génitif après la préposition « wegen » (à cause de) : « Wegen ___ schlechten Wetters bleiben wir hier. » (das Wetter)", correct: "des", wrongs: ["dem", "den", "das"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "« Wegen » régit le génitif en langue soutenue : das Wetter → des Wetters." },
            { q: "Quelle tournure corrélative allemande signifie « d'une part ... d'autre part » dans une argumentation ?", correct: "einerseits ... andererseits", wrongs: ["weder ... noch", "entweder ... oder", "sowohl ... als auch"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Indispensable pour structurer un essai ou un commentaire en lycée et BTS." },
            // BTS 1 & BTS 2 (Allemand professionnel, économique & technique)
            { q: "Dans un e-mail professionnel formel en allemand (BTS), quelle formule d'appel et de clôture standard utilise-t-on sans connaître le nom du destinataire ?", correct: "« Sehr geehrte Damen und Herren, » ... « Mit freundlichen Grüßen »", wrongs: ["« Hallo zusammen! » ... « Tschüss! »", "« Liebe Freunde, » ... « Bis morgen »", "« Guten Morgen, » ... « Danke sehr »"], levels: ['terminale', 'bts1', 'bts2'], exp: "C'est le protocole épistolaire standard des échanges commerciaux et administratifs en Allemagne." },
            { q: "En allemand professionnel (BTS MCO / CG / SIO / CIEL), que signifient « die Rechnung » et « der Kostenvoranschlag » ?", correct: "la facture et le devis", wrongs: ["le salaire et la banque", "la livraison et le camion", "le client et le magasin"], levels: ['bts1', 'bts2'], exp: "die Rechnung = la facture ; der Kostenvoranschlag (ou das Angebot) = le devis / l'offre commerciale." },
            { q: "Que désigne le système allemand « die duale Ausbildung » très réputé en Europe ?", correct: "La formation professionnelle en alternance (école professionnelle Berufsschule + entreprise)", wrongs: ["Les études uniquement en distanciel", "L'obligation de parler deux dialectes", "Un double impôt sur les sociétés"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Le système dual combine apprentissage pratique en entreprise et cours théoriques en Berufsschule." },
            { q: "En informatique et droit numérique européen (BTS SIO / CIEL), que désigne le sigle allemand « DSGVO » ?", correct: "Le RGPD (Datenschutz-Grundverordnung — règlement général sur la protection des données)", wrongs: ["Un langage de programmation", "La fédération allemande de football", "Un câble réseau fibre optique"], levels: ['bts1', 'bts2'], exp: "DSGVO = Datenschutz-Grundverordnung, équivalent allemand exact du RGPD européen." },
            { q: "En gestion de projet et ingénierie (BTS CIEL / SIO / MCO), que signifie « das Lastenheft » ?", correct: "le cahier des charges (expression des besoins du client)", wrongs: ["le bulletin de paie", "le carnet de vacances", "le registre des employés"], levels: ['bts1', 'bts2'], exp: "« Das Lastenheft » formalise les exigences du commanditaire ; « das Pflichtenheft » détaille la réponse technique." },
            { q: "Dans un dossier de candidature en Allemagne (« die Bewerbung »), que désigne « der Lebenslauf » ?", correct: "le curriculum vitae (CV)", wrongs: ["la lettre de démission", "le contrat de location", "la fiche d'impôts"], levels: ['terminale', 'bts1', 'bts2'], exp: "Une candidature allemande comprend « das Anschreiben » (lettre de motivation) et « der Lebenslauf » (CV)." }
        ],

        espagnol: [
            // 5ème → BTS 2 (LV2 programme officiel)
            { q: "En espagnol, comment dit-on « Bonjour » le matin ?", correct: "Buenos días", wrongs: ["Buenas noches", "Hasta luego", "Buenas tardes"], levels: ['5eme', '4eme'], exp: "Buenos días (matin), Buenas tardes (après-midi), Buenas noches (soir/nuit)." },
            { q: "Quel verbe utilise-t-on en espagnol pour indiquer une localisation géographique (ex : Madrid ___ en España) ?", correct: "está (verbe estar)", wrongs: ["es (verbe ser)", "tiene (verbe tener)", "hace (verbe hacer)"], levels: ['5eme', '4eme', '3eme'], exp: "Pour situer un lieu dans l'espace, on emploie toujours ESTAR." },
            { q: "Quel verbe utilise-t-on pour indiquer la nationalité ou la profession (ex : Ella ___ médica) ?", correct: "es (verbe ser)", wrongs: ["está (verbe estar)", "hay (verbe haber)", "va (verbe ir)"], levels: ['5eme', '4eme', '3eme'], exp: "SER exprime une caractéristique essentielle (identité, origine, métier)." },
            { q: "Comment traduit-on « J'aime la musique » en espagnol ?", correct: "Me gusta la música", wrongs: ["Yo gusto la música", "Me gustan la música", "Te gusta la música"], levels: ['5eme', '4eme'], exp: "Gustar s'accorde avec ce qui plaît (singulier → gusta ; pluriel → gustan)." },
            { q: "Comment dit-on « Il y a » en espagnol ?", correct: "Hay", wrongs: ["Está", "Son", "Tiene"], levels: ['5eme', '4eme'], exp: "Hay est la forme impersonnelle invariable du verbe haber." },
            { q: "Quel est l'article défini féminin pluriel en espagnol ?", correct: "las", wrongs: ["los", "la", "el"], levels: ['5eme', '4eme'], exp: "el / la / los / las." },
            { q: "Quelle est la traduction de « Les livres » en espagnol ?", correct: "los libros", wrongs: ["las libros", "el libros", "los libro"], levels: ['5eme', '4eme'], exp: "Libro est masculin, au pluriel : los libros." },
            { q: "Comment forme-t-on le futur proche (« je vais étudier ») en espagnol ?", correct: "Voy a estudiar", wrongs: ["Voy estudiar", "Fui a estudiar", "Estudio a ir"], levels: ['4eme', '3eme'], exp: "IR au présent + préposition A + infinitif." },
            { q: "Comment dit-on « J'ai quinze ans » en espagnol ?", correct: "Tengo quince años", wrongs: ["Soy quince años", "Estoy quince años", "Hago quince años"], levels: ['5eme', '4eme', '3eme'], exp: "L'âge se dit avec le verbe TENER (avoir)." },
            { q: "Quel temps emploie-t-on pour une action passée révolue et datée (ex : Ayer ___ al cine) ?", correct: "le passé simple (fui)", wrongs: ["l'imparfait (iba)", "le présent (voy)", "le futur (iré)"], levels: ['3eme', '2nde'], exp: "Ayer (hier) appelle le prétérit indéfini (passé simple) : fui." },
            { q: "Complète : « Quiero que tú ___ (venir) conmigo. » (subjonctif présent)", correct: "vengas", wrongs: ["vienes", "viniste", "vendrás"], levels: ['3eme', '2nde', '1ere'], exp: "Après querer que (volonté), on emploie le subjonctif présent : vengas." },
            { q: "Quel connecteur espagnol signifie « cependant / néanmoins » ?", correct: "sin embargo", wrongs: ["por eso", "además", "porque"], levels: ['2nde', '1ere', 'terminale'], exp: "Sin embargo / no obstante introduisent une opposition." },
            { q: "Quelle est la capitale du Mexique, premier pays hispanophone par la population ?", correct: "Ciudad de México (Mexico)", wrongs: ["Guadalajara", "Buenos Aires", "Bogotá"], levels: ['4eme', '3eme', '2nde'], exp: "Le Mexique compte plus de 125 millions d'habitants hispanophones." },
            { q: "Quel écrivain espagnol du Siècle d'Or est l'auteur de « Don Quichotte » ?", correct: "Miguel de Cervantes", wrongs: ["Federico García Lorca", "Gabriel García Márquez", "Pablo Neruda"], levels: ['2nde', '1ere', 'terminale'], exp: "Publié en 1605 et 1615, Don Quichotte est le roman fondateur de la littérature moderne." },
            { q: "Quel poète et diplomate chilien a reçu le prix Nobel de littérature en 1971 ?", correct: "Pablo Neruda", wrongs: ["Jorge Luis Borges", "Octavio Paz", "Lope de Vega"], levels: ['1ere', 'terminale'], exp: "Pablo Neruda est célèbre pour ses poèmes engagés et lyriques (Canto General)." },
            { q: "Quelle préposition emploie-t-on pour exprimer un but (« pour réussir » : ___ aprobar) ?", correct: "para", wrongs: ["por", "desde", "hacia"], levels: ['3eme', '2nde', '1ere', 'terminale'], exp: "PARA indique le but ou la destination ; POR indique la cause ou le moyen." },
            { q: "Comment exprime-t-on une action en train de se dérouler (« Je suis en train de parler ») en espagnol ?", correct: "Estoy hablando (estar + gérondif)", wrongs: ["Soy hablando", "He hablado", "Voy hablar"], levels: ['5eme', '4eme', '3eme'], exp: "La périphrase progressive se construit avec ESTAR + gérondif (-ando / -iendo)." },
            { q: "Comment traduit-on « Nous devons travailler » (obligation personnelle avec tener que) ?", correct: "Tenemos que trabajar", wrongs: ["Hay que trabajar", "Somos que trabajar", "Estamos trabajar"], levels: ['5eme', '4eme', '3eme'], exp: "Tener que + infinitif exprime l'obligation personnelle ; Hay que + infinitif exprime l'obligation impersonnelle." },
            { q: "Quel verbe à diphtongue (e → ie) signifie « penser » au présent : « Yo ___ (pensar) » ?", correct: "pienso", wrongs: ["penso", "piensa", "pensamos"], levels: ['5eme', '4eme', '3eme'], exp: "Pensar diphtongue aux personnes du singulier et à la 3e du pluriel : pienso, piensas, piensa, pensamos, pensáis, piensan." },
            { q: "En espagnol, comment dit-on « tous les jours » ?", correct: "todos los días", wrongs: ["todas las días", "todo el día", "cada noches"], levels: ['5eme', '4eme'], exp: "El día est un nom masculin en espagnol : todos los días." },
            { q: "Quelle est la traduction du faux-ami espagnol « embarazada » ?", correct: "enceinte", wrongs: ["embarrassée", "fatiguée", "en retard"], levels: ['4eme', '3eme', '2nde'], exp: "Attention au faux-ami : « embarazada » signifie enceinte (« embarrassée » se dit avergonzada)." },
            { q: "Comment forme-t-on l'hypothèse au présent/irréel : « Si tuviera dinero, ___ (viajar) por el mundo » ?", correct: "viajaría (conditionnel)", wrongs: ["viajo", "viajé", "viajaré"], levels: ['2nde', '1ere', 'terminale', 'bts1', 'bts2'], exp: "Concordance : Si + subjonctif imparfait (tuviera), conditionnel simple (viajaría)." },
            { q: "En espagnol professionnel et commercial (BTS / STMG / STHR), que signifie « la empresa » et « el presupuesto » ?", correct: "l'entreprise et le budget (ou devis)", wrongs: ["l'imprimante et le salaire", "la presse et l'impôt", "l'emprunt et la facture"], levels: ['2nde', '1ere', 'terminale', 'bts1', 'bts2'], exp: "La empresa = l'entreprise ; el presupuesto = le budget / le devis." },
            { q: "Quel connecteur logique espagnol signifie « par conséquent / c'est pourquoi » ?", correct: "por lo tanto (ou por consiguiente)", wrongs: ["aunque", "a pesar de", "mientras que"], levels: ['2nde', '1ere', 'terminale', 'bts1', 'bts2'], exp: "Por lo tanto / por eso introduisent la conséquence logique." },
            { q: "Quelle tournure espagnole traduit la continuité d'une action (« Il continue de travailler ») ?", correct: "Sigue trabajando (seguir + gérondif)", wrongs: ["Para de trabajar", "Acaba de trabajar", "Vuelve a trabajar"], levels: ['2nde', '1ere', 'terminale', 'bts1', 'bts2'], exp: "Seguir / continuar + gérondif = continuer de ; acabar de + inf = venir de ; volver a + inf = recommencer à." },
            { q: "En civilisation hispanique, combien de pays dans le monde ont l'espagnol comme langue officielle ?", correct: "21 pays (Espagne, 19 pays d'Amérique latine et la Guinée équatoriale)", wrongs: ["5 pays uniquement", "uniquement l'Espagne et le Mexique", "50 pays"], levels: ['2nde', '1ere', 'terminale', 'bts1', 'bts2'], exp: "L'espagnol est parlé par plus de 500 millions de locuteurs natifs sur 3 continents." },
            { q: "Complète au subjonctif après « cuando » à valeur future : « Te llamaré cuando ___ (llegar, yo) » :", correct: "llegue", wrongs: ["llego", "llegaré", "llegaba"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "En espagnol, « cuando » renvoyant au futur est obligatoirement suivi du subjonctif présent (cuando llegue)." }
        ],

        arts: [
            // Collège (6e-3e) & Lycée / STD2A / S2TMD / HLP
            { q: "Quelles sont les trois couleurs primaires en peinture (synthèse soustractive) ?", correct: "magenta (rouge), cyan (bleu) et jaune", wrongs: ["vert, orange et violet", "noir, blanc et gris", "rouge, vert et marron"], levels: ['6eme', '5eme'], exp: "Le mélange de ces primaires permet d'obtenir les couleurs secondaires." },
            { q: "Quelle technique de la Renaissance donne l'illusion de la profondeur grâce à un point de fuite ?", correct: "la perspective linéaire (conique)", wrongs: ["le pointillisme", "le collage", "le clair-obscur seul"], levels: ['5eme', '4eme'], exp: "Théorisée à Florence par Brunelleschi et Alberti au XVe siècle." },
            { q: "Quel courant architectural du Moyen Âge se caractérise par l'arc brisé, la croisée d'ogives et les grands vitraux ?", correct: "l'art gothique", wrongs: ["l'art roman", "le néoclassicisme", "le brutalisme"], levels: ['5eme', '6eme'], exp: "Notre-Dame de Paris et la cathédrale de Chartres sont des chefs-d'œuvre gothiques." },
            { q: "Quel style architectural antérieur au gothique se reconnaît à ses murs épais et ses arcs en plein cintre ?", correct: "l'art roman", wrongs: ["le rococo", "l'Art nouveau", "le cubisme"], levels: ['5eme'], exp: "L'architecture romane domine en Europe aux XIe et XIIe siècles." },
            { q: "En musique, combien de lignes comporte une portée standard ?", correct: "5 lignes", wrongs: ["4 lignes", "6 lignes", "7 lignes"], levels: ['6eme', '5eme'], exp: "Une portée musicale comporte 5 lignes horizontales et 4 interlignes." },
            { q: "Quel mouvement pictural de la fin du XIXe siècle cherche à capter la lumière fugitive en plein air (Monet, Renoir) ?", correct: "l'impressionnisme", wrongs: ["le cubisme", "le surréalisme", "le réalisme socialiste"], levels: ['4eme', '3eme'], exp: "Le nom vient du tableau 'Impression, soleil levant' de Claude Monet (1872)." },
            { q: "Quel mouvement artistique du début du XXe siècle (Picasso, Braque) géométrise les formes et multiplie les points de vue ?", correct: "le cubisme", wrongs: ["le baroque", "le romantisme", "le fauvisme"], levels: ['3eme', '2nde'], exp: "Les Demoiselles d'Avignon (1907) de Picasso annoncent le cubisme." },
            { q: "Quelle toile monumentale de Pablo Picasso (1937) dénonce le bombardement d'une ville basque ?", correct: "Guernica", wrongs: ["Le Déjeuner sur l'herbe", "Les Ménines", "La Danse"], levels: ['3eme', '1ere', 'terminale'], exp: "Exposée au pavillon espagnol de 1937 à Paris, Guernica est un manifeste contre la guerre." },
            { q: "Quel mouvement artistique inspiré des rêves et de l'inconscient a été illustré par Salvador Dalí et René Magritte ?", correct: "le surréalisme", wrongs: ["le classicisme", "le pointillisme", "l'impressionnisme"], levels: ['3eme', '2nde', '1ere'], exp: "André Breton publie le Manifeste du surréalisme en 1924." },
            { q: "Quel réalisateur pionnier a réalisé « Le Voyage dans la Lune » en 1902 ?", correct: "Georges Méliès", wrongs: ["Charlie Chaplin", "Alfred Hitchcock", "Jean-Luc Godard"], levels: ['4eme', '3eme', '2nde'], exp: "Méliès est l'inventeur des premiers effets spéciaux cinématographiques." },
            { q: "Quel architecte moderne a conçu la Villa Savoye et la Cité radieuse de Marseille ?", correct: "Le Corbusier", wrongs: ["Gustave Eiffel", "Baron Haussmann", "Antoni Gaudí"], levels: ['3eme', '2nde', 'terminale'], exp: "Le Corbusier énonce les cinq points de l'architecture moderne (pilotis, toit-terrasse...)." },
            { q: "En photographie et cinéma, quel plan cadre de très près le visage d'un personnage pour souligner l'émotion ?", correct: "le gros plan", wrongs: ["le plan d'ensemble", "le plan général", "le plan américain"], levels: ['4eme', '3eme', '2nde'], exp: "Le gros plan isole le visage ou un détail pour intensifier l'expressivité." },
            { q: "Quel compositeur baroque allemand a écrit les « Concertos brandebourgeois » et la « Toccata et fugue en ré mineur » ?", correct: "Jean-Sébastien Bach", wrongs: ["Wolfgang Amadeus Mozart", "Claude Debussy", "Igor Stravinsky"], levels: ['5eme', '4eme', '1ere'], exp: "Bach (1685-1750) est un maître absolu du contrepoint et de la musique baroque." },
            { q: "Quelle célèbre pyramide de verre inaugurée en 1989 sert d'entrée au musée du Louvre ?", correct: "la Pyramide du Louvre (Ieoh Ming Pei)", wrongs: ["la Pyramide de Khéops", "la Nef du Grand Palais", "le Centre Pompidou"], levels: ['6eme', '3eme', 'terminale'], exp: "Conçue par l'architecte sino-américain I. M. Pei." },
            { q: "En peinture de la Renaissance, quelle technique inventée par Léonard de Vinci adoucit les contours par un léger voile vaporeux (ex : La Joconde) ?", correct: "le sfumato", wrongs: ["le dripping", "la gravure sur bois", "la mosaïque"], levels: ['5eme', '4eme', '2nde', '1ere'], exp: "Du mot italien fumo (fumée), le sfumato supprime les lignes de contour rigides." },
            { q: "Quel effet pictural baroque (Caravage, Georges de La Tour, Rembrandt) oppose violemment les zones d'ombre profonde et une lumière vive ?", correct: "le clair-obscur (tenebrisme)", wrongs: ["l'aplat monochrome", "le pastel sec", "l'aquarelle"], levels: ['5eme', '4eme', '2nde', '1ere'], exp: "Le clair-obscur dramatise la scène et sculpte les volumes par la lumière." },
            { q: "En art contemporain (1917), comment Marcel Duchamp appelle-t-il un objet manufacturé ordinaire élevé au rang d'œuvre d'art (ex : Fontaine) ?", correct: "un ready-made", wrongs: ["un triptyque gothique", "une fresque antique", "un bas-relief"], levels: ['3eme', '2nde', '1ere', 'terminale', 'bts1', 'bts2'], exp: "Le ready-made déplace la valeur artistique de l'habileté manuelle vers le choix conceptuel de l'artiste." },
            { q: "Quel mouvement artistique américain des années 1960 (Andy Warhol, Roy Lichtenstein) détourne la publicité, les comics et la société de consommation ?", correct: "le Pop Art", wrongs: ["l'Art roman", "le Romantisme", "le Néo-classicisme"], levels: ['3eme', '2nde', '1ere', 'terminale', 'bts1', 'bts2'], exp: "Andy Warhol utilise la sérigraphie en série (Marilyn, soupes Campbell) pour interroger la culture de masse." },
            { q: "Quel peintre russe est considéré comme le pionnier de l'art abstrait au début du XXe siècle et l'auteur de « Du spirituel dans l'art » ?", correct: "Vassily Kandinsky", wrongs: ["Eugène Delacroix", "Gustave Courbet", "Jacques-Louis David"], levels: ['3eme', '2nde', '1ere', 'terminale', 'bts1'], exp: "Kandinsky, Mondrian et Malevitch libèrent la peinture de la figuration mimétique." },
            { q: "En musique classique et romantique, quel compositeur allemand devenu sourd a composé 9 symphonies dont l'« Ode à la joie » ?", correct: "Ludwig van Beethoven", wrongs: ["Antonio Vivaldi", "Frédéric Chopin", "Maurice Ravel"], levels: ['6eme', '5eme', '4eme', '2nde', '1ere'], exp: "Le final de la 9e Symphonie de Beethoven est devenu l'hymne de l'Union européenne." },
            { q: "En photographie et cinéma, comment appelle-t-on une prise de vue réalisée d'en haut vers le bas (qui écrase le sujet) ?", correct: "la plongée", wrongs: ["la contre-plongée", "le travelling", "le panoramique"], levels: ['6eme', '5eme', '4eme', '2nde'], exp: "Plongée = vue de haut en bas ; Contre-plongée = vue de bas en haut (magnifie ou rend dominant le sujet)." },
            { q: "Quel sculpteur français de la fin du XIXe siècle a créé « Le Penseur », « Le Baiser » et « Les Bourgeois de Calais » ?", correct: "Auguste Rodin", wrongs: ["Constantin Brâncuși", "Alberto Giacometti", "Alexandre Calder"], levels: ['4eme', '3eme', '2nde', '1ere', 'terminale'], exp: "Rodin inaugure la sculpture moderne par l'expressivité des surfaces et du mouvement." },
            { q: "En architecture et urbanisme de la fin du XIXe siècle, quel style décoratif aux lignes courbes végétales a illustré Hector Guimard (entrées du métro parisien) ?", correct: "l'Art nouveau", wrongs: ["le Brutalisme", "le Bauhaus", "le Classicisme"], levels: ['2nde', '1ere', 'terminale', 'bts1', 'bts2'], exp: "L'Art nouveau (1890-1910) valorise la fonte, le verre et les formes organiques inspirées de la nature." },
            { q: "Quelle peintre impressionniste française du XIXe siècle, membre fondatrice du mouvement, a peint « Le Berceau » (1872) ?", correct: "Berthe Morisot", wrongs: ["Sonia Delaunay", "Niki de Saint Phalle", "Louise Bourgeois"], levels: ['4eme', '3eme', '2nde', '1ere', 'terminale'], exp: "Berthe Morisot a exposé dès la première exposition impressionniste de 1874 aux côtés de Monet et Degas." }
        ],

        hggsp: [
            // 1ère & Terminale Générale (Spécialité HGGSP)
            { q: "En géopolitique, quel concept théorisé par Joseph Nye désigne la capacité d'influence culturelle, diplomatique et médiatique d'un État ?", correct: "le soft power", wrongs: ["le hard power", "le protectionnisme", "l'autarcie"], levels: ['1ere', 'terminale'], exp: "Le soft power séduit et convainc sans recourir à la contrainte militaire ou économique (hard power)." },
            { q: "Que désigne le « smart power » en relations internationales ?", correct: "la combinaison stratégique du hard power et du soft power", wrongs: ["la puissance exclusivement numérique", "le désarmement nucléaire total", "la diplomatie uniquement commerciale"], levels: ['1ere', 'terminale'], exp: "Les grandes puissances associent moyens coercitifs (hard) et influence culturelle (soft)." },
            { q: "Quels sont les cinq membres permanents du Conseil de sécurité de l'ONU disposant du droit de veto ?", correct: "États-Unis, Russie, Chine, France et Royaume-Uni", wrongs: ["États-Unis, Allemagne, Japon, France et Inde", "États-Unis, Chine, Brésil, Russie et Inde", "France, Allemagne, Italie, Espagne et Royaume-Uni"], levels: ['1ere', 'terminale'], exp: "Héritage des vainqueurs de 1945 (P5), seuls détenteurs du veto." },
            { q: "Dans la démocratie athénienne antique, comment s'appelait l'assemblée souveraine de tous les citoyens ?", correct: "l'Ecclésia", wrongs: ["le Sénat", "la Boulè seule", "l'Aréopage"], levels: ['1ere'], exp: "L'Ecclésia votait les lois, la guerre et la paix sur la colline de la Pnyx." },
            { q: "Quel philosophe des Lumières a théorisé la séparation des pouvoirs (législatif, exécutif, judiciaire) dans « De l'esprit des lois » ?", correct: "Montesquieu", wrongs: ["Thomas Hobbes", "Nicolas Machiavel", "Auguste Comte"], levels: ['1ere'], exp: "Pour éviter la tyrannie, « il faut que par la disposition des choses, le pouvoir arrête le pouvoir »." },
            { q: "Quelle frontière historique a séparé l'Europe de l'Ouest et le bloc soviétique durant la Guerre froide ?", correct: "le Rideau de fer", wrongs: ["la ligne Maginot", "le mur d'Hadrien", "la ligne Durand"], levels: ['1ere', 'terminale'], exp: "Expression popularisée par Winston Churchill dans son discours de Fulton en 1946." },
            { q: "Quel accord européen de 1985 a instauré la libre circulation des personnes en supprimant les contrôles aux frontières intérieures ?", correct: "les accords de Schengen", wrongs: ["le traité de Versailles", "la charte de San Francisco", "les accords de Bretton Woods"], levels: ['1ere'], exp: "L'espace Schengen renforce les frontières extérieures (agence Frontex) tout en ouvrant l'intérieur." },
            { q: "Quel traité international de 1967 interdit l'appropriation nationale de la Lune et des corps célestes ?", correct: "le traité de l'Espace", wrongs: ["la convention de Montego Bay", "le protocole de Kyoto", "le traité de l'Antarctique"], levels: ['terminale'], exp: "Il pose le principe d'une utilisation pacifique de l'espace extra-atmosphérique." },
            { q: "Quelle convention internationale de 1982 fixe le droit de la mer (mer territoriale à 12 milles, ZEE à 200 milles) ?", correct: "la convention de Montego Bay", wrongs: ["le traité de Westphalie", "les accords de Paris", "la convention de Genève"], levels: ['terminale'], exp: "Adoptée sous l'égide de l'ONU, elle encadre les droits souverains maritimes et la haute mer." },
            { q: "Dans la théorie de Carl von Clausewitz, quelle formule célèbre définit la nature politique de la guerre ?", correct: "« La guerre est la continuation de la politique par d'autres moyens »", wrongs: ["« La guerre est un état naturel perpétuel sans but »", "« Seul le commerce met fin aux conflits »", "« Les traités abolissent toute rivalité »"], levels: ['terminale'], exp: "Clausewitz analyse la guerre comme un instrument au service d'objectifs politiques." },
            { q: "Quels traités de 1648 mettent fin à la guerre de Trente Ans et fondent le principe de souveraineté des États ?", correct: "les traités de Westphalie", wrongs: ["les traités de Rome", "les accords d'Oslo", "le congrès de Vienne"], levels: ['terminale'], exp: "L'ordre westphalien reconnaît l'égalité souveraine et la non-ingérence entre États." },
            { q: "Quel organisme de l'ONU établit depuis 1972 la liste du patrimoine mondial culturel et naturel de l'humanité ?", correct: "l'UNESCO", wrongs: ["l'OMS", "l'OMC", "le FMI"], levels: ['terminale'], exp: "L'UNESCO protège et valorise les biens reconnus de valeur universelle exceptionnelle." },
            { q: "Quel concept désigne l'époque proposée par certains scientifiques pour marquer l'impact majeur des activités humaines sur le climat et la biosphère ?", correct: "l'Anthropocène", wrongs: ["le Jurassique", "le Paléolithique", "la Glaciation"], levels: ['terminale'], exp: "Popularisée par Paul Crutzen, cette notion souligne la transformation humaine du système Terre." },
            { q: "En quelle année l'Accord de Paris sur le climat (COP21) a-t-il été adopté pour limiter le réchauffement bien en dessous de 2 °C ?", correct: "2015", wrongs: ["1997", "2005", "2020"], levels: ['terminale'], exp: "Adopté par 196 parties lors de la COP21 à Paris en décembre 2015." },
            { q: "Quelle est la spécificité de la « guerre asymétrique » contemporaine ?", correct: "elle oppose une armée étatique régulière à des acteurs non étatiques (guérilla, terrorisme)", wrongs: ["elle se déroule uniquement sur mer", "elle engage deux armées de puissance strictement égale", "elle exclut tout usage de l'information"], levels: ['terminale'], exp: "Les conflits asymétriques échappent au cadre classique clausewitzien de guerre interétatique." },
            { q: "Quel espace numérique immatériel constitue aujourd'hui un cinquième domaine de conflictualité (cyberattaques, désinformation) ?", correct: "le cyberespace", wrongs: ["la stratosphère", "la haute mer", "l'espace Schengen"], levels: ['1ere', 'terminale'], exp: "Le cyberespace est un enjeu majeur de souveraineté, de défense et d'information." },
            { q: "Quel texte adopté par l'Assemblée générale de l'ONU en 1948 affirme les droits fondamentaux de tout être humain ?", correct: "la Déclaration universelle des droits de l'homme (DUDH)", wrongs: ["le traité de Maastricht", "la charte de l'OTAN", "le pacte de Varsovie"], levels: ['1ere', 'terminale'], exp: "Adoptée à Paris le 10 décembre 1948 au palais de Chaillot." },
            { q: "Quel traité de 1959 fait de l'Antarctique un continent démilitarisé consacré exclusivement à la recherche scientifique ?", correct: "le traité de l'Antarctique", wrongs: ["le traité de Rome", "le protocole de Montréal", "les accords de Yalta"], levels: ['terminale'], exp: "Signé à Washington par 12 pays, il gèle toute revendication territoriale sur l'Antarctique." },
            { q: "Quelle route maritime stratégique relie l'océan Indien à la mer de Chine méridionale et concentre près d'un tiers du trafic mondial ?", correct: "le détroit de Malacca", wrongs: ["le détroit de Béring", "le canal de Panama", "le détroit de Magellan"], levels: ['1ere', 'terminale'], exp: "Point de passage clé pour l'approvisionnement énergétique de la Chine et du Japon." },
            { q: "Quel tribunal pénal permanent, créé par le Statut de Rome (1998), juge les individus auteurs de génocide et crimes contre l'humanité ?", correct: "la Cour pénale internationale (CPI)", wrongs: ["le Tribunal de commerce", "la Cour des comptes", "le Conseil constitutionnel"], levels: ['terminale'], exp: "La CPI siège à La Haye (Pays-Bas) et fonctionne depuis 2002." },
            { q: "En géopolitique, que désigne la « liberté de la presse » mesurée chaque année par Reporters sans frontières (RSF) ?", correct: "l'indépendance des journalistes vis-à-vis des pouvoirs politiques et économiques", wrongs: ["la gratuité obligatoire de tous les journaux", "l'interdiction de la presse numérique", "le contrôle étatique des médias"], levels: ['1ere', 'terminale'], exp: "Une presse libre et pluraliste est considérée comme un pilier essentiel de la démocratie." },
            { q: "Quel grand projet chinois d'infrastructures terrestres et maritimes vise à relier la Chine à l'Europe et à l'Afrique depuis 2013 ?", correct: "les Nouvelles Routes de la soie (Belt and Road Initiative)", wrongs: ["le Plan Marshall", "l'espace Schengen", "l'Alliance atlantique"], levels: ['1ere', 'terminale'], exp: "Lancé par Xi Jinping, ce projet combine ports, voies ferrées et influence diplomatique." },
            { q: "Qu'appelle-t-on le « patrimoine immatériel » reconnu par l'UNESCO depuis 2003 ?", correct: "les traditions orales, savoir-faire artisanaux, rituels, musiques et gastronomies", wrongs: ["les immeubles en ruine uniquement", "les réserves d'or des banques centrales", "les satellites en orbite"], levels: ['terminale'], exp: "Exemples en France : le repas gastronomique des Français, les savoir-faire de la baguette." },
            { q: "Quelle loi française de la IIIe République établit la séparation des Églises et de l'État et garantit la liberté de conscience ?", correct: "la loi de 1905 sur la laïcité", wrongs: ["l'édit de Nantes", "le Concordat de 1801", "le Code civil de 1804"], levels: ['1ere', 'terminale'], exp: "La République assure la liberté de conscience et ne reconnaît, ne salarie ni ne subventionne aucun culte." }
        ],

        si: [
            // 2nde, 1ère, Terminale (Sciences de l'Ingénieur)
            { q: "Dans la modélisation SysML d'un système, quel diagramme recense les exigences (performances, contraintes) du cahier des charges ?", correct: "le diagramme d'exigences (req)", wrongs: ["le diagramme de séquence", "le schéma électrique", "le diagramme de Gantt"], levels: ['2nde', '1ere', 'terminale'], exp: "Le diagramme d'exigences (Requirements Diagram) formalise ce que le système doit satisfaire." },
            { q: "Dans une chaîne d'information, quelle est la séquence logique des trois fonctions principales ?", correct: "Acquérir → Traiter → Communiquer", wrongs: ["Alimenter → Distribuer → Convertir", "Convertir → Transmettre → Stocker", "Mesurer → Freiner → Éclairer"], levels: ['2nde', '1ere', 'terminale'], exp: "La chaîne d'information acquiert (capteurs), traite (microcontrôleur) et communique (ordres/IHM)." },
            { q: "Dans une chaîne d'énergie, quelle est la suite logique des quatre blocs fonctionnels ?", correct: "Alimenter → Distribuer → Convertir → Transmettre", wrongs: ["Acquérir → Traiter → Communiquer → Stocker", "Coder → Décoder → Filtrer → Amplifier", "Concevoir → Produire → Vendre → Recycler"], levels: ['2nde', '1ere', 'terminale'], exp: "Alimenter (batterie), Distribuer (relais/hacheur), Convertir (moteur), Transmettre (réducteur)." },
            { q: "Quel composant de distribution d'énergie permet de faire varier la vitesse d'un moteur à courant continu par découpage ?", correct: "un hacheur (pont en H / PWM)", wrongs: ["une résistance fixe", "un transformateur statique seul", "un interrupteur thermique"], levels: ['1ere', 'terminale'], exp: "Un hacheur module la tension moyenne grâce au rapport cyclique PWM." },
            { q: "Quelle liaison mécanique autorise uniquement une rotation autour d'un axe sans aucune translation ?", correct: "une liaison pivot", wrongs: ["une liaison glissière", "une liaison rotule", "une liaison encastrement"], levels: ['2nde', '1ere', 'terminale'], exp: "La liaison pivot possède 1 degré de liberté (1 rotation)." },
            { q: "Quelle liaison mécanique autorise uniquement une translation le long d'un axe ?", correct: "une liaison glissière", wrongs: ["une liaison pivot", "une liaison hélicoïdale", "une liaison appui plan"], levels: ['2nde', '1ere', 'terminale'], exp: "La liaison glissière possède 1 degré de liberté en translation." },
            { q: "Combien de degrés de liberté possède une liaison encastrement (liaison complète) ?", correct: "0 degré de liberté", wrongs: ["1 degré de liberté", "3 degrés de liberté", "6 degrés de liberté"], levels: ['2nde', '1ere'], exp: "Deux solides encastrés ne peuvent avoir aucun mouvement relatif." },
            { q: "Quel capteur permet de mesurer la vitesse angulaire ou la position d'un arbre moteur ?", correct: "un codeur incrémental (ou potentiomètre)", wrongs: ["une thermistance CTN", "un capteur de CO₂", "un microphone"], levels: ['1ere', 'terminale'], exp: "Le codeur optique génère des impulsions proportionnelles à la rotation." },
            { q: "Que stipule le Principe Fondamental de la Statique (PFS) pour un solide en équilibre ?", correct: "la somme des forces et la somme des moments sont nulles", wrongs: ["la vitesse augmente linéairement", "la masse est égale à la force", "le rendement vaut toujours 1"], levels: ['1ere', 'terminale'], exp: "ΣF = 0 et ΣM = 0 traduisent l'équilibre statique d'un solide." },
            { q: "Dans un système asservi en boucle fermée, quel rôle joue la chaîne de retour (capteur) ?", correct: "mesurer la grandeur réelle pour la comparer à la consigne (erreur)", wrongs: ["couper l'alimentation principale", "remplacer le moteur par une batterie", "supprimer la consigne utilisateur"], levels: ['1ere', 'terminale'], exp: "La boucle fermée corrige automatiquement les perturbations grâce au comparateur et au correcteur." },
            { q: "Quelle grandeur caractérise l'efficacité énergétique d'une chaîne de puissance (toujours comprise entre 0 et 1) ?", correct: "le rendement η = P_sortie / P_entrée", wrongs: ["le couple moteur", "la raideur du ressort", "le module d'Young"], levels: ['2nde', '1ere', 'terminale'], exp: "Les pertes (frottements, effet Joule) font que η < 1 (ou < 100 %)." },
            { q: "Lorsque deux systèmes de rendements η₁ et η₂ sont placés en série, que vaut le rendement global η ?", correct: "η = η₁ × η₂", wrongs: ["η = η₁ + η₂", "η = (η₁ + η₂) / 2", "η = η₁ / η₂"], levels: ['1ere', 'terminale'], exp: "Les rendements en série se multiplient." },
            { q: "En mécanique, quelle grandeur (en N·m) traduit l'action de rotation d'un moteur sur un arbre ?", correct: "le couple moteur (C = P / ω)", wrongs: ["la masse volumique", "la résistance électrique", "la fréquence d'horloge"], levels: ['1ere', 'terminale'], exp: "Puissance mécanique en rotation : P (W) = C (N·m) × ω (rad/s)." },
            { q: "Dans un réducteur à engrenages de rapport r = ω_sortie / ω_entrée < 1, quel est l'effet sur la vitesse et le couple en sortie ?", correct: "la vitesse diminue et le couple augmente (aux pertes près)", wrongs: ["la vitesse et le couple diminuent tous les deux", "la vitesse augmente et le couple augmente", "rien ne change"], levels: ['2nde', '1ere', 'terminale'], exp: "Un réducteur diminue la vitesse angulaire pour multiplier le couple disponible." },
            { q: "En modélisation SysML, quel diagramme représente la structure matérielle interne d'un système et ses flux (énergie, matière, information) ?", correct: "le diagramme de blocs internes (ibd)", wrongs: ["le diagramme de cas d'utilisation (uc)", "le diagramme de Gantt", "le tableau d'amortissement"], levels: ['1ere', 'terminale'], exp: "L'IBD (Internal Block Diagram) détaille les connexions et flux entre les sous-ensembles." },
            { q: "Quel type de capteur fournit une information binaire « tout ou rien » (0 ou 1) comme un interrupteur de fin de course ?", correct: "un capteur logique (TOR)", wrongs: ["un capteur analogique continu", "un thermocouple linéaire", "un spectromètre"], levels: ['2nde', '1ere', 'terminale'], exp: "Un capteur TOR (Tout Ou Rien) ne renvoie que deux états logiques (présence/absence)." },
            { q: "Quelle est l'unité SI de la vitesse angulaire ω utilisée en mécanique des systèmes ?", correct: "le radian par seconde (rad/s)", wrongs: ["le newton par mètre", "le volt par seconde", "le watt par heure"], levels: ['1ere', 'terminale'], exp: "ω = 2π × N / 60 lorsque N est exprimé en tours par minute (tr/min)." },
            { q: "Dans une régulation PID (Proportionnel, Intégral, Dérivé), à quoi sert principalement le terme Intégral (I) ?", correct: "annuler l'erreur statique permanente en régime établi", wrongs: ["couper l'alimentation du capteur", "augmenter volontairement le bruit", "supprimer la boucle de retour"], levels: ['terminale'], exp: "L'action intégrale cumule l'erreur résiduelle jusqu'à atteindre exactement la consigne." }
        ],

        msgn: [
            // STMG & BTS : Management, Sciences de Gestion et Numérique
            { q: "Quelles sont les trois grandes catégories d'organisations étudiées en management STMG ?", correct: "entreprises privées, organisations publiques et organisations de la société civile (associations)", wrongs: ["usines, banques et écoles uniquement", "syndicats, tribunaux et ministères", "start-up, PME et multinationales uniquement"], levels: ['2nde', '1ere', 'terminale', 'bts1', 'bts2'], exp: "On distingue les organisations à but lucratif (entreprises) et non lucratif (publiques / associations)." },
            { q: "Que signifie l'acronyme PESTEL dans le diagnostic stratégique externe d'une organisation ?", correct: "Politique, Économique, Socioculturel, Technologique, Écologique, Légal", wrongs: ["Produit, Export, Salaire, Travail, Épargne, Logistique", "Prix, Emploi, Stock, Taxe, Emprunt, Loi", "Performance, Éthique, Stratégie, Temps, Équipe, Leader"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "PESTEL analyse les 6 dimensions du macro-environnement de l'organisation." },
            { q: "Que regroupe la matrice SWOT (ou FFOM) lors d'un diagnostic stratégique ?", correct: "Forces, Faiblesses (interne) et Opportunités, Menaces (externe)", wrongs: ["Salaires, Ventes, Offres et Taxes", "Fournisseurs, Clients, Banques et État", "Finances, Flux, Objectifs et Marchés"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "SWOT = Strengths, Weaknesses (diagnostic interne) + Opportunities, Threats (diagnostic externe)." },
            { q: "Quelle est la finalité principale d'une entreprise privée classique ?", correct: "réaliser des profits pour assurer sa pérennité", wrongs: ["rendre un service public gratuit", "voter des lois fiscales", "distribuer des subventions d'État"], levels: ['2nde', '1ere'], exp: "Sa finalité est lucrative, bien qu'elle intègre de plus en plus des objectifs RSE." },
            { q: "Que signifie le sigle RSE en management des organisations ?", correct: "Responsabilité Sociétale des Entreprises", wrongs: ["Revenu Social d'Entreprise", "Régime Spécial d'Épargne", "Réseau Stratégique Européen"], levels: ['2nde', '1ere', 'terminale', 'bts1', 'bts2'], exp: "La RSE intègre les enjeux sociaux, environnementaux et éthiques dans la stratégie." },
            { q: "Selon Michael Porter, quelle stratégie consiste à proposer une offre unique perçue comme supérieure pour justifier un prix plus élevé ?", correct: "la stratégie de différenciation", wrongs: ["la domination par les coûts", "l'externalisation pure", "le recentrage comptable"], levels: ['terminale', 'bts1', 'bts2'], exp: "Porter distingue la domination par les coûts, la différenciation et la focalisation (niche)." },
            { q: "Quelle est la différence entre le management stratégique et le management opérationnel ?", correct: "le stratégique engage le long terme (direction), l'opérationnel gère le quotidien à court terme", wrongs: ["le stratégique concerne uniquement la comptabilité", "l'opérationnel fixe les lois nationales", "il n'existe aucune différence"], levels: ['1ere', 'terminale'], exp: "Stratégique = long terme, difficilement réversible ; Opérationnel = court terme, pilotage courant." },
            { q: "En gestion des ressources humaines, qu'est-ce que la GPEC (ou GEPP) ?", correct: "la Gestion Prévisionnelle des Emplois et des Compétences", wrongs: ["la Gestion des Prêts et Épargnes Commerciales", "le Groupement Patronal d'Entreprises Civiles", "la Garantie Publique d'Emploi Permanent"], levels: ['1ere', 'terminale', 'bts1'], exp: "Elle anticipe les besoins futurs en emplois et compétences (formation, recrutement)." },
            { q: "Que désigne un PGI (ERP en anglais) dans le système d'information d'une entreprise ?", correct: "un Progiciel de Gestion Intégré unifiant les données (compta, stocks, RH, ventes)", wrongs: ["un Programme de Garantie Individuelle", "un Protocole de Géolocalisation Internet", "un Plan Général d'Investissement"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Un PGI (ex : SAP, Odoo) partage une base de données unique entre tous les services." },
            { q: "Selon Rensis Likert, quel style de direction associe activement les salariés aux décisions et favorise la coopération ?", correct: "le style participatif", wrongs: ["le style autoritaire exploiteur", "le style paternaliste strict", "le style autocratique"], levels: ['1ere', 'terminale'], exp: "Likert distingue 4 styles : autoritaire, paternaliste, consultatif et participatif." },
            { q: "Qu'appelle-t-on les « parties prenantes » (stakeholders) d'une organisation ?", correct: "tous les acteurs internes et externes concernés par ses décisions (salariés, clients, fournisseurs, État, riverains)", wrongs: ["uniquement les actionnaires majoritaires", "uniquement les concurrents directs", "uniquement les clients VIP"], levels: ['1ere', 'terminale', 'bts1'], exp: "Théorisé par Freeman : l'organisation interagit avec un écosystème d'acteurs aux intérêts parfois divergents." },
            { q: "Dans la transformation numérique, quel modèle consiste à accéder à des serveurs et logiciels à distance via Internet ?", correct: "le Cloud Computing (informatique en nuage)", wrongs: ["le télégramme numérique", "le stockage papier", "le réseau isolé hors-ligne"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Le Cloud (SaaS, PaaS, IaaS) apporte flexibilité, mobilité et scalabilité." },
            { q: "En management, quelle est la différence entre l'efficacité et l'efficience d'une organisation ?", correct: "l'efficacité mesure l'atteinte des objectifs ; l'efficience mesure le rapport entre résultats obtenus et moyens utilisés", wrongs: ["les deux notions sont strictement identiques", "l'efficience ignore totalement les coûts", "l'efficacité concerne uniquement le service informatique"], levels: ['2nde', '1ere', 'terminale', 'bts1', 'bts2'], exp: "Une organisation est efficiente lorsqu'elle atteint ses objectifs en optimisant ses ressources." },
            { q: "Que signifie la « valeur ajoutée » (VA) créée par une entreprise ?", correct: "la richesse réellement créée : Chiffre d'affaires − Consommations intermédiaires", wrongs: ["le total des dettes bancaires", "la somme des salaires uniquement", "le prix d'achat des matières premières"], levels: ['2nde', '1ere', 'terminale', 'bts1', 'bts2'], exp: "La VA est ensuite répartie entre salariés, État, prêteurs, actionnaires et entreprise (autofinancement)." },
            { q: "Qu'est-ce qu'une stratégie d'« externalisation » (outsourcing) en management ?", correct: "confier une activité non stratégique (ex : paie, logistique, nettoyage) à un prestataire externe spécialisé", wrongs: ["acheter tous ses fournisseurs", "fermer l'entreprise à l'international", "embaucher exclusivement des stagiaires"], levels: ['terminale', 'bts1', 'bts2'], exp: "L'externalisation permet de recentrer les ressources sur le cœur de métier et de variabiliser les coûts." },
            { q: "Dans un système d'information, à quoi sert un outil de CRM (GRC en français) ?", correct: "gérer et fidéliser la relation client (historique d'achats, contacts, campagnes ciblées)", wrongs: ["calculer uniquement les bulletins de paie", "configurer les routeurs réseau", "dessiner des plans d'architecture"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "CRM = Customer Relationship Management (Gestion de la Relation Client)." },
            { q: "Que désigne la « flexibilité » d'une production en flux tendus (Juste-à-Temps / Toyotisme) ?", correct: "produire à la commande pour limiter au maximum les stocks et les coûts de stockage", wrongs: ["stocker 5 ans de marchandises d'avance", "produire sans jamais consulter la demande", "arrêter toute automatisation"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Le flux tendu (flux tiré par la demande) réduit le BFR et le risque d'invendus." },
            { q: "Selon la pyramide des besoins d'Abraham Maslow, quel besoin se situe à la base avant les besoins de sécurité et d'appartenance ?", correct: "les besoins physiologiques (manger, dormir, se loger)", wrongs: ["le besoin d'accomplissement personnel", "le besoin d'estime sociale", "le besoin de loisirs numériques"], levels: ['2nde', '1ere', 'terminale', 'bts1'], exp: "Maslow hiérarchise 5 niveaux : physiologiques, sécurité, appartenance, estime, accomplissement." }
        ],

        droit_eco: [
            // STMG, CIEL (Éco-Gestion) & BTS
            { q: "En droit français, quelle est la norme juridique la plus élevée dans la hiérarchie des normes (pyramide de Kelsen) ?", correct: "la Constitution (bloc de constitutionnalité)", wrongs: ["le règlement intérieur", "le décret ministériel", "la circulaire administrative"], levels: ['2nde', '1ere', 'terminale', 'bts1', 'bts2'], exp: "Toutes les lois et règlements doivent respecter la Constitution de 1958." },
            { q: "Quelle juridiction française juge les litiges individuels entre un employeur et un salarié (contrat de travail) ?", correct: "le Conseil de prud'hommes", wrongs: ["le tribunal de commerce", "la cour d'assises", "le tribunal administratif"], levels: ['2nde', '1ere', 'terminale', 'bts1', 'bts2'], exp: "Le Conseil de prud'hommes est une juridiction paritaire composée de représentants salariés et employeurs." },
            { q: "Quelles sont les trois conditions cumulatives pour qu'un contrat soit légalement valable (Code civil) ?", correct: "consentement libre et éclairé, capacité de contracter et contenu licite et certain", wrongs: ["signature devant notaire, paiement en espèces et présence de témoins", "accord oral uniquement, majorité fiscale et prix libre", "enregistrement en mairie, timbre fiscal et délai d'un mois"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Article 1128 du Code civil : consentement, capacité, contenu licite et certain." },
            { q: "Qu'est-ce que le « lien de subordination juridique » qui caractérise un contrat de travail ?", correct: "le pouvoir de l'employeur de donner des ordres, contrôler l'exécution et sanctionner", wrongs: ["l'obligation d'acheter des actions de l'entreprise", "le lien familial entre associés", "le simple paiement d'une facture prestataire"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "C'est le critère distinctif entre un salarié et un travailleur indépendant." },
            { q: "Quels sont les trois vices du consentement pouvant entraîner la nullité d'un contrat ?", correct: "l'erreur, le dol (tromperie) et la violence", wrongs: ["la négligence, le retard et l'oubli", "la concurrence, la hausse des prix et la pénurie", "la grève, la maladie et la démission"], levels: ['1ere', 'terminale', 'bts1'], exp: "Un consentement vicié par erreur, dol ou violence rend le contrat annulable." },
            { q: "En responsabilité civile, quels trois éléments la victime doit-elle prouver pour obtenir réparation ?", correct: "un fait générateur (faute), un dommage et un lien de causalité", wrongs: ["un casier judiciaire, un contrat écrit et un témoin", "un préjudice fiscal uniquement", "une plainte au tribunal administratif"], levels: ['1ere', 'terminale', 'bts1'], exp: "Fait générateur + Dommage (certain, direct, légitime) + Lien de causalité." },
            { q: "En économie, comment appelle-t-on la hausse générale, durable et auto-entretenue du niveau des prix ?", correct: "l'inflation", wrongs: ["la déflation", "la récession pure", "la dévaluation monétaire"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "L'inflation réduit le pouvoir d'achat de la monnaie (mesurée par l'IPC de l'INSEE)." },
            { q: "Quelle est la différence entre un CDI et un CDD en droit du travail français ?", correct: "le CDI est la forme normale sans date de fin, le CDD est exceptionnel et limité dans le temps", wrongs: ["le CDD offre toujours un salaire double", "le CDI ne peut jamais être rompu", "le CDD est réservé aux fonctionnaires"], levels: ['2nde', '1ere', 'terminale', 'bts1'], exp: "Le CDD ne peut être conclu que pour des motifs précis (remplacement, accroissement temporaire d'activité...)." },
            { q: "En droit numérique (CIEL / STMG), quelle durée légale maximale a un consommateur pour se rétracter après un achat en ligne ?", correct: "14 jours calendaires", wrongs: ["24 heures", "3 jours ouvrés", "60 jours"], levels: ['2nde', '1ere', 'terminale', 'bts1', 'bts2'], exp: "Le Code de la consommation accorde un délai de rétractation de 14 jours pour la vente à distance." },
            { q: "En économie, comment finance-t-on principalement la protection sociale en France (Sécurité sociale) ?", correct: "par les cotisations sociales et des impôts affectés (CSG)", wrongs: ["uniquement par des dons privés", "uniquement par les droits de douane", "par la création de billets"], levels: ['terminale', 'bts1', 'bts2'], exp: "Système mixte combinant cotisations salariales/patronales et CSG." },
            { q: "Quel est le rôle principal de l'Autorité de la concurrence en France ?", correct: "sanctionner les ententes illicites et les abus de position dominante", wrongs: ["fixer le prix de chaque baguette de pain", "gérer les retraites des salariés", "imprimer la monnaie européenne"], levels: ['1ere', 'terminale', 'bts1'], exp: "Elle veille au fonctionnement libre et loyal des marchés au profit des consommateurs." },
            { q: "En droit des affaires, quelle forme juridique protège le patrimoine personnel de l'entrepreneur en limitant sa responsabilité aux apports ?", correct: "une société à responsabilité limitée (SARL / SAS / EURL)", wrongs: ["une association de fait", "une société en nom collectif (SNC)", "un contrat verbal"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "La personnalité morale de la SARL/SAS crée un patrimoine social distinct." },
            { q: "Quelle politique économique consiste pour l'État à agir sur les dépenses publiques et les impôts ?", correct: "la politique budgétaire", wrongs: ["la politique monétaire", "la politique douanière", "la politique démographique"], levels: ['terminale', 'bts1', 'bts2'], exp: "L'État gère la politique budgétaire ; la BCE gère la politique monétaire dans la zone euro." },
            { q: "Dans le RGPD, quel droit permet à une personne d'obtenir la suppression de ses données personnelles ?", correct: "le droit à l'effacement (droit à l'oubli)", wrongs: ["le droit de rétention", "le droit de préemption", "le droit d'asile"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Le RGPD garantit les droits d'accès, de rectification, d'effacement et de portabilité." },
            { q: "Quel est le rôle d'un brevet déposé auprès de l'INPI en droit de la propriété industrielle ?", correct: "protéger une invention technique pendant 20 ans maximum en accordant un monopole d'exploitation", wrongs: ["protéger uniquement le nom d'une marque", "dispenser l'entreprise de payer ses impôts", "garantir la rentabilité commerciale automatique"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Le brevet protège une innovation technique (nouvelle, inventive, applicable industriellement) pour 20 ans." },
            { q: "En droit du travail, que garantit le SMIC en France ?", correct: "le salaire horaire minimum légal en dessous duquel aucun salarié ne peut être rémunéré", wrongs: ["un salaire maximum pour les dirigeants", "une prime facultative d'ancienneté", "le montant des allocations chômage"], levels: ['2nde', '1ere', 'terminale', 'bts1', 'bts2'], exp: "SMIC = Salaire Minimum Interprofessionnel de Croissance, revalorisé chaque année." },
            { q: "En droit, quelle est la différence entre une personne physique et une personne morale ?", correct: "la personne physique est un individu humain ; la personne morale est un groupement doté de la personnalité juridique (société, association, État)", wrongs: ["la personne morale n'a jamais le droit de signer de contrat", "la personne physique désigne uniquement les sportifs", "il n'existe aucune distinction juridique"], levels: ['2nde', '1ere', 'terminale', 'bts1'], exp: "Une société immatriculée au RCS acquiert la personnalité morale, avec son propre patrimoine." },
            { q: "En économie, comment définit-on le chômage au sens du Bureau International du Travail (BIT) ?", correct: "être sans emploi, disponible pour travailler et rechercher activement un emploi", wrongs: ["ne pas travailler pour quelque raison que ce soit (étudiants, retraités)", "travailler à temps partiel choisi", "être inscrit à la mairie"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Les 3 critères cumulatifs du BIT : sans emploi, disponible sous 15 jours, en recherche active." },
            { q: "Quel est l'objectif principal de la Banque Centrale Européenne (BCE) dans la zone euro ?", correct: "maintenir la stabilité des prix (inflation proche de 2 % à moyen terme)", wrongs: ["fixer le budget de chaque lycée européen", "collecter la TVA des commerçants", "embaucher les fonctionnaires nationaux"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "La BCE agit via ses taux directeurs pour maîtriser l'inflation." },
            { q: "En droit des contrats, quelle clause interdit à un ancien salarié d'exercer une activité concurrente après son départ (moyennant contrepartie financière) ?", correct: "la clause de non-concurrence", wrongs: ["la clause de mobilité géographique", "la clause d'essai", "la clause de garantie décennale"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Pour être valable, elle doit être limitée dans le temps, l'espace, et assortie d'une indemnité financière." },
            { q: "En économie, que mesure la balance commerciale d'un pays ?", correct: "la différence entre la valeur de ses exportations et celle de ses importations de biens", wrongs: ["le budget de l'État uniquement", "le taux d'épargne des banques", "le nombre de magasins ouverts"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Si Exportations > Importations : excédent commercial ; sinon : déficit commercial." },
            { q: "En droit civil, que signifie la « force obligatoire du contrat » (article 1103 du Code civil) ?", correct: "les contrats légalement formés tiennent lieu de loi à ceux qui les ont faits", wrongs: ["un contrat peut être modifié librement par une seule partie", "seuls les contrats signés par l'État sont obligatoires", "un contrat expire automatiquement après 7 jours"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Chaque partie doit exécuter ses engagements de bonne foi." }
        ],

        mercatique: [
            // STMG & BTS : Mercatique (Marketing) & Gestion-Finance
            { q: "Que désignent les « 4P » du marketing-mix (plan de marchéage) ?", correct: "Produit, Prix, Place (Distribution) et Promotion (Communication)", wrongs: ["Profit, Personnel, Patrimoine et Public", "Plan, Prospection, Prêt et Paiement", "Partenariat, Partage, Pouvoir et Presse"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Les 4P structurent la stratégie opérationnelle de mise sur le marché d'une offre." },
            { q: "Quelle stratégie de fixation de prix consiste à lancer un produit innovant à un prix élevé pour viser d'abord les clients peu sensibles au prix ?", correct: "la stratégie d'écrémage", wrongs: ["la stratégie de pénétration", "la stratégie d'alignement", "le dumping illégal"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "À l'inverse, la stratégie de pénétration fixe un prix bas pour conquérir vite de grosses parts de marché." },
            { q: "Quelles sont les quatre grandes phases classiques du cycle de vie d'un produit ?", correct: "Lancement, Croissance, Maturité, Déclin", wrongs: ["Achat, Stockage, Livraison, Retour", "Idée, Brevet, Impôt, Faillite", "Création, Fusion, Cotation, Liquidation"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Chaque phase appelle des décisions différentes sur le prix, la promo et la distribution." },
            { q: "En comptabilité / gestion-finance, que représente l'ACTIF du bilan d'une entreprise ?", correct: "ce que l'entreprise possède (immobilisations, stocks, créances, trésorerie)", wrongs: ["ce que l'entreprise doit aux banques uniquement", "les salaires versés sur l'année", "le montant total de la TVA collectée"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "L'Actif recense les emplois (biens et créances) ; le Passif recense les ressources (capitaux propres et dettes)." },
            { q: "En gestion-finance, quelle est la formule du Fonds de Roulement Net Global (FRNG) ?", correct: "Ressources stables − Emplois stables", wrongs: ["Actif circulant − Trésorerie", "Chiffre d'affaires − Achats", "Capital social + Dettes fournisseurs"], levels: ['terminale', 'bts1', 'bts2'], exp: "Un FRNG positif signifie que les ressources durables financent intégralement les immobilisations." },
            { q: "Qu'est-ce que le BFR (Besoin en Fonds de Roulement) ?", correct: "le décalage de trésorerie entre encaissements clients et décaissements fournisseurs/stocks", wrongs: ["le bénéfice distribué aux actionnaires", "le budget de publicité annuel", "la valeur des bâtiments"], levels: ['terminale', 'bts1', 'bts2'], exp: "BFR = Stocks + Créances clients − Dettes fournisseurs." },
            { q: "Quelle est la relation fondamentale entre Trésorerie Nette (TN), FRNG et BFR ?", correct: "TN = FRNG − BFR", wrongs: ["TN = FRNG + BFR", "TN = FRNG × BFR", "TN = BFR − FRNG"], levels: ['terminale', 'bts1', 'bts2'], exp: "La trésorerie est positive si le FRNG couvre entièrement le BFR." },
            { q: "En mercatique, que signifie la « segmentation » d'un marché ?", correct: "découper un marché hétérogène en groupes homogènes de consommateurs (segments)", wrongs: ["vendre un produit dans un seul magasin", "supprimer toute publicité télévisée", "baisser les prix de 50 %"], levels: ['1ere', 'terminale', 'bts1'], exp: "La segmentation permet ensuite le ciblage et le positionnement de l'offre." },
            { q: "Qu'appelle-t-on la « distribution omnicanale » ?", correct: "l'intégration fluide de tous les canaux de vente (magasin physique, site web, appli mobile, click & collect)", wrongs: ["la vente exclusivement par catalogue papier", "la vente uniquement en gros aux usines", "un réseau d'un seul point de vente"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Le client vit une expérience unifiée entre en ligne et point de vente physique." },
            { q: "Quel est le rôle du « positionnement » marketing d'une marque ?", correct: "la place distinctive et claire qu'elle cherche à occuper dans l'esprit des consommateurs face aux concurrents", wrongs: ["l'adresse GPS de son entrepôt", "son classement comptable au greffe", "la hauteur des rayons en magasin"], levels: ['1ere', 'terminale', 'bts1'], exp: "Le positionnement repose sur une promesse différenciante et crédible." },
            { q: "En analyse financière, comment calcule-t-on le taux de rentabilité économique ou financière ?", correct: "en rapportant un résultat (bénéfice ou EBE) aux capitaux engagés", wrongs: ["en additionnant toutes les factures impayées", "en divisant le nombre de salariés par le prix unitaire", "en soustrayant la TVA du loyer"], levels: ['terminale', 'bts1', 'bts2'], exp: "La rentabilité mesure la capacité des capitaux investis à générer un profit." },
            { q: "Qu'est-ce que l'« amortissement comptable » d'une immobilisation (ex : machine, ordinateur) ?", correct: "la constatation comptable de la perte de valeur irréversible liée à l'usage ou au temps", wrongs: ["le remboursement immédiat d'un client mécontent", "une prime de fin d'année", "le montant d'une amende fiscale"], levels: ['terminale', 'bts1', 'bts2'], exp: "L'amortissement étale le coût d'un bien durable sur sa durée d'utilisation." },
            { q: "En marketing digital, que signifie l'acronyme SEO (Search Engine Optimization) ?", correct: "le référencement naturel d'un site web pour apparaître en tête des résultats de recherche sans payer d'annonces", wrongs: ["l'achat obligatoire d'encarts publicitaires papier", "la suppression des réseaux sociaux", "un logiciel de paie"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Le SEO optimise le contenu, la technique et la popularité (backlinks) ; le SEA désigne les annonces payantes." },
            { q: "En gestion-finance, qu'est-ce que le « seuil de rentabilité » d'une entreprise ?", correct: "le chiffre d'affaires à partir duquel les recettes couvrent exactement toutes les charges (résultat = 0)", wrongs: ["le montant maximum du capital social", "la limite de découvert autorisé par la banque", "le prix de vente le plus élevé du marché"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Au-delà du seuil de rentabilité (Charges fixes / Taux de marge sur coût variable), l'entreprise dégage un bénéfice ; la date d'atteinte est appelée point mort." },
            { q: "En mercatique, que mesure le « taux de conversion » d'un site e-commerce ?", correct: "le pourcentage de visiteurs qui réalisent l'action attendue (achat, inscription, devis)", wrongs: ["le taux de change entre l'euro et le dollar", "la vitesse de chargement du serveur", "le nombre d'articles retournés par la poste"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Taux de conversion = (Nombre de commandes / Nombre de visiteurs) × 100." },
            { q: "En comptabilité, quel document de synthèse récapitule les produits et les charges d'un exercice pour déterminer le bénéfice ou la perte ?", correct: "le compte de résultat", wrongs: ["la fiche de paie", "le bon de livraison", "l'organigramme RH"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Résultat net = Total des produits − Total des charges de l'exercice." },
            { q: "Quelle est la différence entre une stratégie « Push » et une stratégie « Pull » en mercatique ?", correct: "Push pousse le produit vers le distributeur (promotions, force de vente) ; Pull attire le client final par la publicité et la marque", wrongs: ["Push est réservée au web et Pull aux magasins", "Pull consiste à arrêter toute publicité", "les deux stratégies interdisent les remises"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Push = pression commerciale sur le réseau de distribution ; Pull = attraction de la demande finale." },
            { q: "En comptabilité, comment appelle-t-on la taxe sur la consommation collectée par les entreprises pour le compte de l'État ?", correct: "la TVA (Taxe sur la Valeur Ajoutée)", wrongs: ["l'impôt sur le revenu", "la cotisation retraite", "la taxe foncière"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "L'entreprise reverse à l'État : TVA collectée sur ventes − TVA déductible sur achats." }
        ],

        i2d: [
            // STI2D : Innovation Technologique & Ingénierie-Développement Durable
            { q: "Que signifie le sigle ACV dans une démarche d'éco-conception industrielle (STI2D) ?", correct: "Analyse du Cycle de Vie", wrongs: ["Association des Constructeurs de Véhicules", "Alimentation en Courant Variable", "Aide au Calcul Vectoriel"], levels: ['2nde', '1ere', 'terminale', 'bts1', 'bts2'], exp: "L'ACV évalue les impacts environnementaux d'un produit de l'extraction des matières jusqu'à sa fin de vie." },
            { q: "Quels sont les trois piliers du Développement Durable ?", correct: "Économique, Social et Environnemental", wrongs: ["Thermique, Mécanique et Numérique", "Local, National et Spatial", "Public, Privé et Associatif"], levels: ['2nde', '1ere', 'terminale'], exp: "Un projet durable doit être économiquement viable, socialement équitable et écologiquement vivable." },
            { q: "En construction durable (AC / I2D), que mesure la conductivité thermique λ (lambda) d'un isolant ?", correct: "sa capacité à conduire la chaleur (plus λ est faible, meilleur est l'isolant)", wrongs: ["sa résistance à la traction mécanique", "sa densité acoustique", "son prix au mètre carré"], levels: ['1ere', 'terminale', 'bts1'], exp: "Un bon isolant thermique (laine de bois, ouate de cellulose) a un λ très bas (≈ 0,035–0,04 W/(m·K))." },
            { q: "En mécanique des structures (ITEC / I2D), quelle sollicitation subit un câble tendu soutenant une charge ?", correct: "la traction", wrongs: ["la compression", "la torsion", "le flambement"], levels: ['1ere', 'terminale', 'bts1'], exp: "La traction tend à allonger le solide sous l'effet de deux forces opposées." },
            { q: "Quelle sollicitation subit un poteau vertical supportant le poids d'un plancher ?", correct: "la compression", wrongs: ["la traction pure", "le cisaillement seul", "l'induction"], levels: ['1ere', 'terminale'], exp: "La compression tend à raccourcir le solide." },
            { q: "Qu'est-ce que l'« économie circulaire » en éco-conception ?", correct: "un modèle limitant les déchets via réemploi, réparation, reconditionnement et recyclage", wrongs: ["un modèle linéaire : extraire, fabriquer, jeter", "la vente uniquement en magasin rond", "l'augmentation volontaire de l'obsolescence"], levels: ['2nde', '1ere', 'terminale', 'bts1'], exp: "L'économie circulaire s'oppose au modèle linéaire 'extraire-produire-jeter'." },
            { q: "Quel procédé de fabrication additive construit une pièce 3D couche par couche à partir d'un fichier CAO ?", correct: "l'impression 3D (FDM, SLA, frittage laser)", wrongs: ["le tournage par enlèvement de copeaux", "l'emboutissage de tôle", "le pliage hydraulique"], levels: ['2nde', '1ere', 'terminale'], exp: "La fabrication additive limite les chutes de matière par rapport à l'usinage soustractif." },
            { q: "Quelle norme thermique et environnementale encadre aujourd'hui les bâtiments neufs en France ?", correct: "la RE2020 (Réglementation Environnementale 2020)", wrongs: ["la loi d'Ohm 1905", "le protocole HTTP/2", "la norme ISO-8859"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "La RE2020 vise la sobriété énergétique, le confort d'été et la baisse de l'empreinte carbone." },
            { q: "Quelle source d'énergie est dite « pilotable » (disponible à la demande) contrairement à l'éolien ou au solaire ?", correct: "l'hydroélectricité de barrage (ou le nucléaire)", wrongs: ["le solaire photovoltaïque sans batterie", "l'éolien offshore sans stockage", "l'énergie des vagues"], levels: ['1ere', 'terminale', 'bts1'], exp: "Un barrage hydraulique peut être ouvert en quelques minutes pour répondre aux pics de consommation." },
            { q: "Dans la caractérisation des matériaux (diagramme d'Ashby), quel paramètre mesure la rigidité élastique d'un matériau ?", correct: "le module d'Young (E, en GPa)", wrongs: ["la masse volumique seule", "la température de fusion", "la résistivité électrique"], levels: ['1ere', 'terminale', 'bts1'], exp: "Plus le module d'Young E est élevé, moins le matériau se déforme sous une contrainte donnée." },
            { q: "Que désigne l'« énergie grise » d'un produit ou matériau de construction ?", correct: "l'énergie totale consommée sur tout son cycle de vie (extraction, fabrication, transport, fin de vie)", wrongs: ["l'électricité produite la nuit uniquement", "l'énergie perdue par un écran en veille", "le gaz naturel liquéfié"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Les matériaux biosourcés (bois, chanvre) présentent généralement une faible énergie grise." },
            { q: "Quel est l'objectif d'une pompe à chaleur (PAC) avec un COP (Coefficient de Performance) de 4 ?", correct: "restituer 4 kWh de chaleur pour 1 kWh d'électricité consommé", wrongs: ["consommer 4 fois plus qu'un radiateur électrique", "produire de l'électricité à partir de la pluie", "refroidir un moteur à −40 °C"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "La PAC prélève des calories gratuites dans l'air, l'eau ou le sol." },
            { q: "En énergétique du bâtiment (EE / I2D), que représente la résistance thermique R d'une paroi d'épaisseur e et de conductivité λ ?", correct: "R = e / λ (en m²·K/W — plus R est grand, meilleure est l'isolation)", wrongs: ["R = e × λ", "R = λ / e", "R = e + λ"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Les résistances thermiques de plusieurs couches successives en série s'additionnent." },
            { q: "Qu'est-ce qu'un matériau composite (ex : fibre de carbone + résine époxy) en ITEC / STI2D ?", correct: "l'association d'au moins deux composants (matrice + renfort) offrant des propriétés supérieures à chacun pris séparément", wrongs: ["un métal pur non allié", "un déchet plastique fondu sans renfort", "un bois brut non traité"], levels: ['1ere', 'terminale', 'bts1'], exp: "La matrice protège et transmet les efforts, les fibres (verre, carbone, lin) assurent la résistance mécanique." },
            { q: "Que désigne un « pont thermique » dans l'enveloppe d'un bâtiment ?", correct: "une zone ponctuelle ou linéaire où l'isolation est interrompue, provoquant des déperditions de chaleur et de la condensation", wrongs: ["une passerelle piétonne chauffée", "un panneau solaire thermique sur le toit", "un radiateur placé sous une fenêtre"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "L'isolation thermique par l'extérieur (ITE) réduit fortement les ponts thermiques aux jonctions plancher/façade." },
            { q: "Quelle est la fonction d'un onduleur dans une installation solaire photovoltaïque raccordée au réseau ?", correct: "convertir le courant continu (DC) des panneaux en courant alternatif (AC) synchronisé avec le réseau", wrongs: ["stocker l'eau chaude sanitaire", "mesurer la vitesse du vent", "orienter mécaniquement les tuiles"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Les cellules photovoltaïques délivrent une tension continue ; l'onduleur produit du 230 V / 50 Hz alternatif." },
            { q: "Dans la démarche d'éco-conception, qu'est-ce que l'« indice de réparabilité » affiché sur les équipements électriques ?", correct: "une note sur 10 informant le consommateur sur la facilité à démonter, réparer et trouver des pièces détachées", wrongs: ["le prix moyen d'une réparation en euros", "la durée de la garantie constructeur en mois", "la puissance électrique en watts"], levels: ['2nde', '1ere', 'terminale', 'bts1'], exp: "Instauré par la loi AGEC en France pour lutter contre l'obsolescence programmée." },
            { q: "En énergie renouvelable, que signifie l'acronyme STEP dans le stockage d'électricité à grande échelle ?", correct: "Station de Transfert d'Énergie par Pompage (barrage hydraulique réversible)", wrongs: ["Système Thermique d'Énergie Photovoltaïque", "Station de Transport Électrique Portable", "Secteur Technique d'Éoliennes Privées"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Les STEP pompent l'eau vers un bassin supérieur en heures creuses et la turbinent lors des pics de demande." }
        ],

        sin: [
            // STI2D : Systèmes d'Information & Numérique (et Énergie)
            { q: "Dans une chaîne d'acquisition numérique, quel composant convertit une tension analogique continue en nombre binaire ?", correct: "un CAN (Convertisseur Analogique-Numérique / ADC)", wrongs: ["un CNA (DAC)", "un redresseur à diodes", "un fusible thermique"], levels: ['2nde', '1ere', 'terminale', 'bts1'], exp: "Le CAN échantillonne et quantifie le signal analogique sur N bits." },
            { q: "Selon le théorème de Shannon-Nyquist, à quelle fréquence minimale f_e doit-on échantillonner un signal de fréquence max f_max ?", correct: "f_e ≥ 2 × f_max", wrongs: ["f_e = f_max / 2", "f_e = f_max", "f_e = 10 Hz fixe"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "En dessous de 2 × f_max, il apparaît un repliement de spectre (aliasing)." },
            { q: "Que signifie la modulation MLI (PWM en anglais) très utilisée sur Arduino et microcontrôleurs ?", correct: "Modulation de Largeur d'Impulsion", wrongs: ["Mémoire Locale Intégrée", "Mesure Linéaire d'Intensité", "Moteur à Liaison Induite"], levels: ['2nde', '1ere', 'terminale', 'bts1'], exp: "En faisant varier le rapport cyclique, la PWM pilote finement la luminosité d'une LED ou la vitesse d'un moteur." },
            { q: "Dans un système IoT (Internet des Objets), quel protocole léger à publication/abonnement (Publish/Subscribe) est le plus répandu ?", correct: "MQTT", wrongs: ["FTP", "POP3", "Telnet"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "MQTT utilise un broker central et consomme très peu de bande passante et d'énergie." },
            { q: "Quelle technologie radio longue portée et très basse consommation (LPWAN) est utilisée pour les capteurs IoT de villes intelligentes ?", correct: "LoRa / LoRaWAN", wrongs: ["Bluetooth audio classique", "HDMI", "Ethernet 10G"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "LoRa atteint plusieurs kilomètres de portée avec plusieurs années d'autonomie sur pile." },
            { q: "Quelle est la taille en bits d'une adresse MAC (couche liaison Ethernet / Wi-Fi) ?", correct: "48 bits (6 octets en hexadécimal)", wrongs: ["32 bits", "128 bits", "16 bits"], levels: ['1ere', 'terminale', 'bts1'], exp: "Exemple d'adresse MAC : 00:1A:2B:3C:4D:5E (6 octets = 48 bits)." },
            { q: "En logique combinatoire, quel théorème permet de simplifier NON(A ET B) en (NON A) OU (NON B) ?", correct: "le théorème de De Morgan", wrongs: ["le théorème de Thalès", "la loi de Kirchhoff", "le théorème de Pythagore"], levels: ['1ere', 'terminale', 'bts1'], exp: "Lois de De Morgan : !(A·B) = !A + !B et !(A+B) = !A · !B." },
            { q: "Sur un microcontrôleur (ex : Arduino / ESP32), quelle fonction s'exécute UNE seule fois au démarrage pour configurer les broches ?", correct: "setup()", wrongs: ["loop()", "delay()", "analogRead()"], levels: ['2nde', '1ere', 'terminale'], exp: "setup() initialise les entrées/sorties et communications ; loop() tourne en boucle infinie." },
            { q: "Quel bus de communication série à 2 fils (SDA et SCL) permet de relier plusieurs capteurs à un microcontrôleur ?", correct: "le bus I2C", wrongs: ["le câble VGA", "le bus PCIe x16", "le port Jack 3,5 mm"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "I2C utilise une ligne de données (SDA) et une ligne d'horloge (SCL) avec adressage de chaque esclave." },
            { q: "Comment s'appelle le temps nécessaire à un signal numérique pour passer d'un échantillon au suivant (T_e = 1 / f_e) ?", correct: "la période d'échantillonnage", wrongs: ["la bande passante", "l'impédance caractéristique", "le quantum"], levels: ['1ere', 'terminale', 'bts1'], exp: "T_e est l'inverse de la fréquence d'échantillonnage f_e." },
            { q: "Qu'est-ce que le « quantum » q d'un CAN de pleine échelle V_ref sur N bits ?", correct: "le plus petit écart de tension mesurable : q = V_ref / 2^N", wrongs: ["la tension d'alimentation du secteur", "la consommation en watts du capteur", "la vitesse de transmission Ethernet"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Plus N est grand, plus le quantum q est petit et meilleure est la précision." },
            { q: "Quel langage de balisage léger est majoritairement utilisé pour échanger des données structurées entre capteurs IoT et API Web ?", correct: "JSON", wrongs: ["Assembleur x86", "CSS", "BMP"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "JSON (JavaScript Object Notation) est léger, lisible et natif dans tous les langages modernes." },
            { q: "Quel bus série synchrone rapide à 4 fils (MOSI, MISO, SCK, CS/SS) est utilisé pour les écrans OLED ou cartes SD sur microcontrôleur ?", correct: "le bus SPI", wrongs: ["le bus VGA", "le protocole SMTP", "le port PS/2"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "SPI (Serial Peripheral Interface) fonctionne en full-duplex avec une sélection par broche CS (Chip Select)." },
            { q: "Quel bus différentiel robuste très répandu dans l'automobile permet aux calculateurs (ABS, moteur, tableau de bord) de communiquer ?", correct: "le bus CAN (Controller Area Network)", wrongs: ["le bus HDMI", "le protocole POP3", "le câble optique TOSLINK"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Le bus CAN résiste très bien aux perturbations électromagnétiques grâce à sa paire différentielle CAN_H / CAN_L." },
            { q: "En codage numérique d'une image RVB (RGB) en 24 bits par pixel, combien de bits codent chaque composante (Rouge, Vert, Bleu) ?", correct: "8 bits par composante (valeurs de 0 à 255)", wrongs: ["24 bits par composante", "2 bits par composante", "16 bits par composante"], levels: ['2nde', '1ere', 'terminale', 'bts1'], exp: "3 canaux × 8 bits = 24 bits/pixel, soit 256³ ≈ 16,7 millions de couleurs possibles." },
            { q: "Quelle est la principale différence entre un format d'image/audio « sans perte » (PNG, FLAC) et « avec perte » (JPEG, MP3) ?", correct: "sans perte restitue exactement les données d'origine ; avec perte supprime des détails peu perceptibles pour réduire fortement la taille", wrongs: ["avec perte double toujours la taille du fichier", "sans perte ne fonctionne que sur téléphone", "il n'existe aucune différence de compression"], levels: ['2nde', '1ere', 'terminale', 'bts1'], exp: "La compression avec perte (JPEG/MP3) sacrifie une fraction d'information imperceptible pour gagner de l'espace." },
            { q: "Dans une architecture Web REST, quelle méthode HTTP sert conventionnellement à créer une nouvelle ressource sur le serveur ?", correct: "POST", wrongs: ["GET", "DELETE", "HEAD"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "CRUD en REST : GET (lire), POST (créer), PUT/PATCH (modifier), DELETE (supprimer)." },
            { q: "En logique séquentielle, à quoi sert un graphe d'états (diagramme d'états-transitions / GRAFCET) ?", correct: "décrire les états successifs d'un système automatisé et les conditions (transitions) pour passer d'un état à l'autre", wrongs: ["calculer la masse d'une poutre", "dessiner le logo d'une application", "chiffrer une base de données"], levels: ['1ere', 'terminale', 'bts1'], exp: "Il formalise de façon rigoureuse le comportement séquentiel d'un automate ou microcontrôleur." }
        ],

        cybersecurite: [
            // Bac Pro CIEL, BTS CIEL, Spé NSI
            { q: "Que signifie l'acronyme OWASP en sécurité applicative Web ?", correct: "Open Worldwide Application Security Project (référentiel des failles Web critiques)", wrongs: ["Official Windows Antivirus Security Patch", "Online Wi-Fi Access Standard Protocol", "Open Wireless Architecture System Plan"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "L'OWASP publie notamment le célèbre classement 'OWASP Top 10' des vulnérabilités Web." },
            { q: "Quelle est la meilleure défense côté code contre les injections SQL ?", correct: "utiliser des requêtes préparées (paramétrées)", wrongs: ["cacher le nom des tables dans le HTML", "désactiver le pare-feu", "stocker les mots de passe en clair"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Les requêtes préparées séparent strictement le code SQL des données saisies." },
            { q: "Comment doit-on stocker les mots de passe des utilisateurs dans une base de données sécurisée ?", correct: "hachés avec un sel unique (salt) via un algorithme lent adapté (Argon2, bcrypt)", wrongs: ["en texte clair dans un fichier CSV", "encodés simplement en Base64", "chiffrés avec le code de César"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Un hachage salé (Argon2id/bcrypt) empêche les attaques par tables arc-en-ciel et ralentit la force brute." },
            { q: "Quel équipement réseau filtre le trafic entrant et sortant selon des règles (IP, ports, protocoles) ?", correct: "un pare-feu (firewall)", wrongs: ["un répéteur Wi-Fi", "un câble croisé", "un disque dur NAS"], levels: ['2nde', '1ere', 'terminale', 'bts1'], exp: "Le pare-feu applique une politique de filtrage (liste blanche ou liste noire)." },
            { q: "Que désigne le principe du « moindre privilège » en cybersécurité ?", correct: "n'accorder à chaque utilisateur ou programme que les droits strictement nécessaires à sa tâche", wrongs: ["donner les droits administrateur à tous les employés", "supprimer tous les comptes utilisateurs", "n'utiliser aucun mot de passe"], levels: ['2nde', '1ere', 'terminale', 'bts1', 'bts2'], exp: "Il limite considérablement l'impact en cas de compromission d'un compte." },
            { q: "Qu'est-ce qu'une vulnérabilité « Zero-Day » ?", correct: "une faille de sécurité inconnue de l'éditeur et ne disposant pas encore de correctif", wrongs: ["une faille âgée de plus de 10 ans", "un virus qui s'efface à minuit", "une mise à jour officielle Windows"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "L'éditeur a eu 'zéro jour' pour corriger la faille avant son exploitation." },
            { q: "Que permet un VPN (Virtual Private Network) lors d'une connexion à distance ?", correct: "créer un tunnel chiffré sécurisé à travers un réseau public (Internet)", wrongs: ["augmenter la vitesse physique de la fibre", "remplacer le processeur du PC", "supprimer l'usage d'un système d'exploitation"], levels: ['2nde', '1ere', 'terminale', 'bts1', 'bts2'], exp: "Un VPN assure la confidentialité et l'authenticité des échanges sur un réseau non fiable." },
            { q: "Dans une architecture réseau sécurisée, à quoi sert une DMZ (Zone Démilitarisée) ?", correct: "isoler les serveurs exposés à Internet (Web, Mail) du réseau interne (LAN)", wrongs: ["connecter toutes les imprimantes directement à Internet", "désactiver le chiffrement TLS", "partager les mots de passe Wi-Fi"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Si un serveur en DMZ est compromis, le réseau local interne reste protégé par un pare-feu." },
            { q: "Quel est le rôle d'un certificat numérique X.509 délivré par une Autorité de Certification (CA) en HTTPS ?", correct: "authentifier l'identité du serveur et transmettre sa clé publique de façon fiable", wrongs: ["augmenter le stockage du navigateur", "compresser les images PNG", "remplacer le protocole DNS"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "La PKI (Infrastructure à Clés Publiques) protège contre les attaques Man-in-the-Middle." },
            { q: "Que signifie l'approche de sécurité « Zero Trust » ?", correct: "ne jamais accorder de confiance implicite, vérifier systématiquement chaque accès même en interne", wrongs: ["faire totalement confiance au réseau local d'entreprise", "ne plus utiliser de certificats", "couper totalement l'accès Internet"], levels: ['terminale', 'bts1', 'bts2'], exp: "« Never trust, always verify » : authentification, micro-segmentation et contrôle continu." },
            { q: "Quelle est la différence entre chiffrement symétrique (AES) et asymétrique (RSA) ?", correct: "symétrique = 1 même clé secrète partagée ; asymétrique = paire clé publique / clé privée", wrongs: ["symétrique est impossible sur ordinateur", "asymétrique n'utilise aucune clé", "symétrique sert uniquement à compresser des vidéos"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "En pratique (TLS), on utilise l'asymétrique pour échanger la clé de session, puis AES pour la vitesse." },
            { q: "Qu'est-ce qu'une attaque de l'homme du milieu (MITM — Man-in-the-Middle) ?", correct: "un attaquant s'intercale secrètement entre deux communicants pour écouter ou modifier les échanges", wrongs: ["une panne électrique du routeur", "un téléchargement trop lent", "une sauvegarde sur disque externe"], levels: ['2nde', '1ere', 'terminale', 'bts1', 'bts2'], exp: "L'usage de HTTPS/TLS et de SSH empêche l'écoute ou la falsification par un MITM." },
            { q: "Quelle est la différence entre un IDS (Système de Détection d'Intrusion) et un IPS (Système de Prévention d'Intrusion) ?", correct: "l'IDS détecte et alerte passivement ; l'IPS est placé en coupure et peut bloquer automatiquement le trafic malveillant", wrongs: ["l'IDS bloque physiquement les câbles", "l'IPS ne fonctionne que sans réseau", "les deux sont uniquement des antivirus locaux"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "IDS = Intrusion Detection System (sonde) ; IPS = Intrusion Prevention System (blocage actif)." },
            { q: "En sécurité Web (OWASP), que protège un jeton anti-CSRF (Cross-Site Request Forgery) ?", correct: "il empêche un site malveillant de déclencher des actions à l'insu d'un utilisateur déjà authentifié", wrongs: ["il accélère l'affichage des vidéos 4K", "il compresse les feuilles CSS", "il remplace le protocole DNS"], levels: ['terminale', 'bts1', 'bts2'], exp: "Le token CSRF prouve que la requête provient bien du formulaire légitime de l'application." },
            { q: "Que signifie l'acronyme SIEM dans un centre opérationnel de cybersécurité (SOC) ?", correct: "Security Information and Event Management (collecte et corrélation centralisée des journaux/logs de sécurité)", wrongs: ["System Internet Email Manager", "Simple Interface Ethernet Module", "Server Image Encryption Mode"], levels: ['terminale', 'bts1', 'bts2'], exp: "Un SIEM agrège les logs des serveurs, pare-feux et postes pour repérer des attaques corrélées." },
            { q: "Pourquoi la norme Wi-Fi WPA3 est-elle nettement plus sûre que l'ancien WEP ?", correct: "WPA3 utilise un échange de clés moderne (SAE) et un chiffrement fort résistant aux attaques hors-ligne par dictionnaire", wrongs: ["WPA3 ne demande aucun mot de passe", "WEP n'a jamais existé en Wi-Fi", "WPA3 désactive le chiffrement pour être plus rapide"], levels: ['2nde', '1ere', 'terminale', 'bts1', 'bts2'], exp: "WEP est cassable en quelques minutes ; WPA3 (SAE + AES-GCMP) corrige aussi les faiblesses de WPA2-PSK." },
            { q: "Quel est l'objectif d'un test d'intrusion (pentest) réalisé avec l'autorisation écrite d'une entreprise ?", correct: "simuler une cyberattaque encadrée pour découvrir et corriger les vulnérabilités avant des attaquants réels", wrongs: ["détruire définitivement la base de données", "vendre les identifiants sur Internet", "remplacer totalement la sauvegarde 3-2-1"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Le pentest (boîte noire, grise ou blanche) aboutit à un rapport de remédiation priorisé." },
            { q: "En sécurité des comptes, qu'est-ce qu'une attaque par « Credential Stuffing » ?", correct: "réutiliser automatiquement des couples e-mail/mot de passe volés sur un site compromis pour tenter de se connecter sur d'autres services", wrongs: ["envoyer un virus par clé USB", "couper la fibre optique d'un datacenter", "chiffrer un disque dur avec BitLocker"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "D'où l'importance absolue d'un mot de passe unique par service (via un gestionnaire) + MFA." }
        ],

        reseaux: [
            // Bac Pro CIEL, BTS CIEL, Spé NSI
            { q: "À quoi sert le protocole DHCP dans un réseau local ?", correct: "attribuer automatiquement une configuration IP (adresse IP, masque, passerelle, DNS) aux hôtes", wrongs: ["chiffrer les pages web", "envoyer des courriels", "traduire un nom de domaine en IP"], levels: ['2nde', '1ere', 'terminale', 'bts1', 'bts2'], exp: "Le cycle DORA (Discover, Offer, Request, Acknowledge) configure automatiquement les machines." },
            { q: "Quelle est la différence majeure entre les protocoles de transport TCP et UDP ?", correct: "TCP est connecté et fiable (accusés de réception), UDP est non connecté et plus rapide", wrongs: ["UDP est plus lent et plus fiable que TCP", "TCP fonctionne uniquement en Wi-Fi", "UDP ne possède pas de numéros de ports"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "TCP garantit l'ordre et la livraison (Web, SSH) ; UDP privilégie la faible latence (DNS, VoIP, streaming)." },
            { q: "À quoi sert un VLAN (Virtual Local Area Network) sur un switch administrable ?", correct: "segmenter logiquement un réseau local en plusieurs domaines de diffusion isolés", wrongs: ["augmenter la tension électrique des câbles", "remplacer le système d'exploitation Windows", "convertir du Wi-Fi en Bluetooth"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Les VLAN (norme IEEE 802.1Q) améliorent la sécurité et limitent le broadcast." },
            { q: "Quelle est la taille d'une adresse IPv4 et d'une adresse IPv6 respectivement ?", correct: "32 bits pour IPv4 et 128 bits pour IPv6", wrongs: ["16 bits pour IPv4 et 32 bits pour IPv6", "64 bits pour IPv4 et 64 bits pour IPv6", "8 bits pour IPv4 et 48 bits pour IPv6"], levels: ['2nde', '1ere', 'terminale', 'bts1', 'bts2'], exp: "IPv6 (128 bits) résout la pénurie d'adresses IPv4 (~4,3 milliards d'adresses)." },
            { q: "Parmi ces adresses IPv4, laquelle appartient à une plage privée (RFC 1918, non routable sur Internet) ?", correct: "192.168.1.25", wrongs: ["8.8.8.8", "1.1.1.1", "172.32.0.1"], levels: ['2nde', '1ere', 'terminale', 'bts1'], exp: "Plages privées RFC 1918 : 10.0.0.0/8, 172.16.0.0/12 (172.16..31) et 192.168.0.0/16." },
            { q: "À quoi sert le mécanisme NAT (Network Address Translation) sur une box ou un routeur ?", correct: "traduire des adresses IP privées internes en une adresse IP publique pour accéder à Internet", wrongs: ["détecter les virus sur un disque dur", "sauvegarder les fichiers sur le Cloud", "attribuer des adresses MAC aléatoires"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Le NAT/PAT permet à plusieurs appareils d'un LAN de partager une même IP publique." },
            { q: "Quel protocole permet de découvrir l'adresse MAC correspondant à une adresse IPv4 sur un même réseau local ?", correct: "ARP (Address Resolution Protocol)", wrongs: ["ICMP", "SMTP", "NTP"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "ARP maintient une table de correspondance IP ↔ MAC sur le segment local." },
            { q: "Quelle est la fonction principale d'un routeur (couche 3 du modèle OSI) ?", correct: "interconnecter des réseaux différents et acheminer les paquets IP grâce à sa table de routage", wrongs: ["amplifier uniquement un signal analogique", "remplacer le processeur du serveur", "stocker les bases de données SQL"], levels: ['2nde', '1ere', 'terminale', 'bts1'], exp: "Le switch commute des trames (couche 2) dans un LAN ; le routeur route des paquets (couche 3) entre réseaux." },
            { q: "Quelle est l'adresse de boucle locale (loopback) standard en IPv4 pour tester sa propre pile réseau ?", correct: "127.0.0.1", wrongs: ["192.168.0.1", "255.255.255.255", "0.0.0.0"], levels: ['2nde', '1ere', 'terminale', 'bts1'], exp: "127.0.0.1 (localhost) renvoie les paquets vers la machine elle-même." },
            { q: "En administration Linux, dans quel répertoire se trouvent les fichiers de configuration système (ex : réseau, SSH, passwd) ?", correct: "/etc", wrongs: ["/tmp", "/home", "/bin"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "/etc contient la configuration globale du système Linux." },
            { q: "En virtualisation / conteneurisation (BTS CIEL), quelle est la principale différence entre un conteneur (Docker) et une VM ?", correct: "le conteneur partage le noyau de l'OS hôte et est donc bien plus léger et rapide qu'une VM", wrongs: ["une VM ne peut exécuter aucun système d'exploitation", "un conteneur nécessite un serveur physique dédié par appli", "il n'y a aucune différence technique"], levels: ['terminale', 'bts1', 'bts2'], exp: "Docker isole les processus dans l'espace utilisateur en partageant le noyau Linux." },
            { q: "Que signifie l'établissement de connexion TCP appelé « Three-Way Handshake » ?", correct: "l'échange en 3 étapes : SYN → SYN-ACK → ACK", wrongs: ["l'envoi de 3 mots de passe successifs", "la connexion simultanée à 3 routeurs", "un téléchargement en 3 fichiers"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Cette poignée de main synchronise les numéros de séquence avant le transfert des données." },
            { q: "Quel protocole de couche 2 empêche les boucles de commutation (tempêtes de broadcast) entre plusieurs switches reliés de façon redondante ?", correct: "STP (Spanning Tree Protocol)", wrongs: ["DNS", "HTTP", "DHCP"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "STP (IEEE 802.1D / RSTP) place automatiquement les liens redondants en blocage tout en assurant la bascule en cas de panne." },
            { q: "En administration Linux, quel outil système (`systemctl`) permet de démarrer, arrêter ou vérifier l'état d'un service (ex : ssh, nginx) ?", correct: "systemd (via la commande systemctl)", wrongs: ["fdisk", "ping", "tar"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Exemple : `systemctl status ssh` ou `sudo systemctl restart nginx`." },
            { q: "Dans le protocole DNS, quel type d'enregistrement associe un nom de domaine à une adresse IPv4 ?", correct: "un enregistrement A (et AAAA pour IPv6)", wrongs: ["un enregistrement MX", "un enregistrement TXT", "un enregistrement PTR uniquement"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "A = IPv4, AAAA = IPv6, CNAME = alias, MX = serveur mail." },
            { q: "À quoi sert un lien « Trunk » (norme 802.1Q) entre deux switches ou entre un switch et un routeur ?", correct: "transporter simultanément le trafic étiqueté (taggé) de plusieurs VLAN sur un seul câble physique", wrongs: ["fournir uniquement du courant 230 V", "bloquer tous les paquets IP", "convertir une adresse IP en nom DNS"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Le port Access appartient à 1 VLAN ; le port Trunk véhicule plusieurs VLAN avec balises 802.1Q." },
            { q: "Quel protocole de routage dynamique à état de liens (IGP) utilise l'algorithme de Dijkstra pour calculer le plus court chemin dans un réseau d'entreprise ?", correct: "OSPF", wrongs: ["ARP", "SMTP", "POP3"], levels: ['terminale', 'bts1', 'bts2'], exp: "OSPF (Open Shortest Path First) est largement déployé dans les réseaux d'entreprise ; BGP gère le routage inter-domaines sur Internet." },
            { q: "En stockage serveur, quel niveau RAID réalise une mise en miroir complète (duplication) des données sur deux disques pour la tolérance aux pannes ?", correct: "RAID 1 (mirroring)", wrongs: ["RAID 0 (striping sans redondance)", "FAT32", "VLAN 1"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "En RAID 1, si un disque tombe en panne, les données restent intactes sur le second (attention : le RAID ne remplace pas une sauvegarde)." }
        ],

        electronique: [
            // Bac Pro CIEL, BTS CIEL, STI2D
            { q: "Quel composant électronique ne laisse passer le courant électrique que dans un seul sens (de l'anode vers la cathode) ?", correct: "une diode", wrongs: ["une résistance", "un fil de cuivre", "un condensateur parfait"], levels: ['2nde', '1ere', 'terminale', 'bts1'], exp: "Une diode polarisée en direct conduit au-delà de sa tension de seuil (~0,7 V pour le silicium)." },
            { q: "Quelle est la fonction principale d'un condensateur dans un circuit électronique ?", correct: "emmagasiner de l'énergie électrostatique (filtrage, découplage, temporisation)", wrongs: ["transformer un courant continu en lumière", "mesurer une distance par laser", "remplacer un microcontrôleur"], levels: ['2nde', '1ere', 'terminale', 'bts1', 'bts2'], exp: "Sa capacité C s'exprime en farads (F) : i = C · du/dt." },
            { q: "Dans un circuit, quel rôle peut jouer un transistor (bipolaire ou MOSFET) ?", correct: "interrupteur commandé (commutation) ou amplificateur de signal", wrongs: ["uniquement stocker des fichiers PDF", "mesurer la pression atmosphérique", "remplacer une batterie lithium"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Le transistor est la brique fondamentale de toute l'électronique numérique et de puissance." },
            { q: "Que stipule la loi des nœuds (1ère loi de Kirchhoff) ?", correct: "la somme des intensités qui arrivent à un nœud est égale à la somme des intensités qui en repartent", wrongs: ["la tension est toujours nulle dans un circuit", "les résistances en parallèle s'additionnent", "le courant circule sans générateur"], levels: ['2nde', '1ere', 'terminale', 'bts1'], exp: "Conservation de la charge électrique : ΣI_entrants = ΣI_sortants." },
            { q: "Que stipule la loi des mailles (2ème loi de Kirchhoff) ?", correct: "la somme algébrique des tensions le long d'une boucle fermée est nulle", wrongs: ["toutes les résistances d'une maille sont égales", "la puissance est toujours égale à 1 W", "le courant est nul dans une maille"], levels: ['2nde', '1ere', 'terminale', 'bts1'], exp: "En parcourant une maille fermée, la somme des tensions orientées vaut 0 V." },
            { q: "Quel appareil de mesure permet de visualiser l'évolution d'une tension électrique au cours du temps u(t) ?", correct: "un oscilloscope", wrongs: ["un ohmmètre", "un luxmètre", "une pince coupante"], levels: ['2nde', '1ere', 'terminale', 'bts1', 'bts2'], exp: "L'oscilloscope affiche amplitude, période, fréquence et forme d'onde (sinus, carré, PWM)." },
            { q: "Quelle est l'unité de mesure de l'inductance L d'une bobine ?", correct: "le henry (H)", wrongs: ["le farad (F)", "l'ohm (Ω)", "le siemens (S)"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Résistance → Ω, Capacité → F, Inductance → H." },
            { q: "Dans un circuit imprimé (PCB), que désigne le sigle CMS (SMD en anglais) ?", correct: "Composant Monté en Surface (soudé directement sur les pastilles sans perçage)", wrongs: ["Courant Moyen Sinus", "Carte Mémoire Statique", "Câble Modulaire blindé"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Les CMS permettent la miniaturisation et l'assemblage automatisé des cartes électroniques." },
            { q: "Quel bus série asynchrone (TX / RX + GND) est très utilisé pour le débogage sur microcontrôleurs (Arduino, STM32, Raspberry Pi) ?", correct: "UART (liaison série RS232 / TTL)", wrongs: ["VGA", "DisplayPort", "SATA"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "TX (Transmit) d'un appareil se relie au RX (Receive) de l'autre, avec masse commune." },
            { q: "Quelle est la fonction d'une résistance de « pull-up » (tirage au haut) sur une entrée numérique d'un microcontrôleur ?", correct: "fixer un niveau logique défini (HIGH / 1) lorsque le bouton-poussoir est ouvert afin d'éviter un état flottant", wrongs: ["augmenter la tension au-delà de 230 V", "court-circuiter la batterie", "amplifier un signal radio FM"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Sans pull-up ou pull-down, une broche non reliée capte les parasites électromagnétiques." },
            { q: "Que réalise un pont de diodes (pont de Graetz) dans une alimentation électrique ?", correct: "le redressement double alternance d'une tension alternative en tension unidirectionnelle", wrongs: ["la transformation d'un signal continu en audio", "la mesure de la température du transformateur", "le filtrage des adresses IP"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Le pont de Graetz redresse le courant alternatif avant le lissage par condensateur et la régulation." },
            { q: "Quelle est la relation entre la fréquence f (en Hz) et la période T (en secondes) d'un signal périodique ?", correct: "f = 1 / T", wrongs: ["f = T²", "f = 2 × T", "f = T + 1"], levels: ['2nde', '1ere', 'terminale', 'bts1'], exp: "Par exemple, le secteur européen à 50 Hz a une période T = 1/50 = 0,02 s (20 ms)." },
            { q: "À quoi sert une diode de « roue libre » placée en antiparallèle aux bornes d'une bobine ou d'un relais commandé par un transistor ?", correct: "protéger le transistor contre les surtensions de rupture créées par la bobine à l'ouverture", wrongs: ["inverser le sens de rotation d'une LED", "augmenter la résistance du câble", "mesurer la fréquence du secteur"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Lors de l'ouverture du circuit, la bobine tend à maintenir le courant : la diode offre un chemin sûr de décharge." },
            { q: "Dans un filtre passe-bas RC du premier ordre, quelle est la formule de la fréquence de coupure f_c à −3 dB ?", correct: "f_c = 1 / (2π · R · C)", wrongs: ["f_c = R × C", "f_c = 2π · R · C", "f_c = R / C"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Avec τ = R·C la constante de temps, la pulsation de coupure vaut ω_c = 1/τ donc f_c = 1/(2πRC)." },
            { q: "À quoi sert un amplificateur opérationnel (AOP) monté en « suiveur de tension » (V_s = V_e) ?", correct: "adapter les impédances entre un capteur et la suite du circuit sans prélever de courant", wrongs: ["multiplier la tension par 1000", "redresser une tension alternative", "stocker un programme en mémoire Flash"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Le montage suiveur a une impédance d'entrée très grande et une impédance de sortie très faible." },
            { q: "Quelle est la différence principale entre un régulateur de tension linéaire (ex : 7805) et un convertisseur à découpage (Buck / DC-DC) ?", correct: "le convertisseur à découpage (Buck) a un bien meilleur rendement (≈ 85–95 %) et chauffe beaucoup moins qu'un régulateur linéaire", wrongs: ["le régulateur linéaire ne peut pas abaisser une tension", "le convertisseur Buck ne fonctionne qu'en 230 V AC", "le régulateur linéaire a un rendement de 100 %"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Un régulateur linéaire dissipe l'excédent de tension en chaleur : P = (V_in − V_out) × I." },
            { q: "Que permet un optocoupleur (photocoupleur) entre une carte microcontrôleur et un circuit de puissance ?", correct: "assurer une isolation galvanique en transmettant le signal par lumière (LED + phototransistor)", wrongs: ["augmenter la fréquence du processeur", "connecter un câble Ethernet fibre", "stocker l'heure système sans pile"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "L'isolation galvanique protège l'électronique de commande basse tension contre les parasites et surtensions." },
            { q: "À quoi sert un condensateur de « découplage » (souvent 100 nF) placé au plus près des broches d'alimentation d'un circuit intégré ?", correct: "absorber les appels de courant rapides et filtrer les parasites haute fréquence sur l'alimentation", wrongs: ["bloquer totalement la tension continue 5 V", "servir d'antenne Wi-Fi principale", "remplacer le quartz d'horloge"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "C'est une règle d'or du routage PCB pour garantir la stabilité d'un microcontrôleur." }
        ],

        stss: [
            // ST2S : Sciences et Techniques Sanitaires et Sociales
            { q: "Comment l'Organisation Mondiale de la Santé (OMS) définit-elle la santé depuis 1946 ?", correct: "un état complet de bien-être physique, mental et social (et pas seulement l'absence de maladie)", wrongs: ["uniquement l'absence de fièvre ou d'infection", "la capacité à courir un marathon", "le fait de ne jamais consulter un médecin"], levels: ['2nde', '1ere', 'terminale', 'bts1'], exp: "La définition de l'OMS est globale : physique, psychique et sociale." },
            { q: "Qu'appelle-t-on un « déterminant de santé » en STSS ?", correct: "un facteur individuel, comportemental, environnemental ou social qui influence l'état de santé", wrongs: ["un médicament remboursé à 100 %", "un diplôme de médecin", "une salle d'opération"], levels: ['1ere', 'terminale', 'bts1'], exp: "Exemples : alimentation, tabac, logement, niveau de revenu, accès aux soins, pollution." },
            { q: "En épidémiologie, quelle est la différence entre prévalence et incidence d'une maladie ?", correct: "prévalence = total des cas existants à un moment ; incidence = nouveaux cas sur une période donnée", wrongs: ["incidence = nombre de médecins ; prévalence = coût des soins", "les deux termes sont strictement synonymes", "prévalence concerne uniquement les maladies rares"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "L'incidence mesure la vitesse d'apparition ; la prévalence mesure l'ampleur totale dans la population." },
            { q: "En quelle année la Sécurité sociale française a-t-elle été créée par les ordonnances d'après-guerre ?", correct: "1945", wrongs: ["1905", "1958", "1981"], levels: ['2nde', '1ere', 'terminale', 'bts1'], exp: "Créée en octobre 1945 sur le principe de solidarité nationale (programme du CNR)." },
            { q: "Quels sont les grands risques couverts par les branches de la Sécurité sociale en France ?", correct: "Maladie, Accidents du travail/Maladies pro, Famille, Vieillesse (retraite) et Autonomie", wrongs: ["Uniquement les accidents de voiture", "Uniquement les frais scolaires", "Uniquement l'assurance habitation"], levels: ['2nde', '1ere', 'terminale', 'bts1', 'bts2'], exp: "Une 5ème branche dédiée à l'Autonomie (dépendance, handicap) a été créée en 2020." },
            { q: "Quelle est la différence entre prévention primaire, secondaire et tertiaire ?", correct: "primaire = éviter l'apparition ; secondaire = dépister tôt ; tertiaire = limiter les complications et rechutes", wrongs: ["primaire = à l'école primaire uniquement", "secondaire = réservée aux hôpitaux privés", "tertiaire = vaccination infantile"], levels: ['2nde', '1ere', 'terminale', 'bts1', 'bts2'], exp: "Vaccination = primaire ; dépistage cancer = secondaire ; rééducation post-AVC = tertiaire." },
            { q: "Quel organisme public pilote et organise la politique de santé publique au niveau régional en France ?", correct: "l'ARS (Agence Régionale de Santé)", wrongs: ["la BCE", "l'ARCOM", "l'INSEE"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Les ARS coordonnent l'offre de soins (hôpitaux, médecine de ville) et la prévention en région." },
            { q: "Que signifie la notion de « démocratie sanitaire » consacrée par la loi Kouchner du 4 mars 2002 ?", correct: "l'association des usagers et patients aux décisions de santé et la reconnaissance de leurs droits", wrongs: ["l'élection des médecins au suffrage universel", "la suppression des dossiers médicaux", "le vote annuel du tarif des médicaments par les citoyens"], levels: ['terminale', 'bts1', 'bts2'], exp: "Elle affirme le consentement libre et éclairé, l'accès au dossier médical et la représentation des usagers." },
            { q: "Qu'est-ce qu'une « inégalité sociale de santé » ?", correct: "un écart systématique d'état de santé ou d'espérance de vie lié à la catégorie socioprofessionnelle ou aux revenus", wrongs: ["une différence génétique rare isolée", "un écart lié uniquement au climat", "le prix différent des lunettes de marque"], levels: ['1ere', 'terminale', 'bts1'], exp: "Les cadres ont en moyenne une espérance de vie supérieure à celle des ouvriers en raison des conditions de travail et d'accès aux soins." },
            { q: "Quel dispositif de solidarité nationale assure un revenu minimum aux personnes sans ressources (ou très faibles) en France ?", correct: "le RSA (Revenu de Solidarité Active)", wrongs: ["la TVA", "le PIB", "l'ISF"], levels: ['1ere', 'terminale', 'bts1'], exp: "Le RSA relève de l'aide sociale (logique d'assistance / solidarité nationale)." },
            { q: "En méthodologie STSS, quelle est la différence entre une enquête quantitative et une enquête qualitative ?", correct: "quantitative = données chiffrées sur un grand échantillon ; qualitative = entretiens approfondis pour comprendre les comportements", wrongs: ["quantitative utilise uniquement des dessins", "qualitative interdit toute question orale", "elles donnent toujours exactement les mêmes tableaux"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Questionnaire fermé (quantitatif) vs entretien semi-directif / observation (qualitatif)." },
            { q: "Quel établissement médico-social accueille des personnes âgées dépendantes nécessitant un accompagnement médicalisé ?", correct: "un EHPAD", wrongs: ["une PMI", "un CCAS", "une CAF"], levels: ['1ere', 'terminale', 'bts1'], exp: "EHPAD = Établissement d'Hébergement pour Personnes Âgées Dépendantes." },
            { q: "Quel service départemental assure le suivi médical gratuit des femmes enceintes et des enfants de moins de 6 ans ?", correct: "la PMI (Protection Maternelle et Infantile)", wrongs: ["la CPAM seule", "la Haute Autorité de Santé", "l'EHPAD"], levels: ['2nde', '1ere', 'terminale', 'bts1'], exp: "La PMI réalise consultations prénatales, bilans en école maternelle et agrément des assistantes maternelles." },
            { q: "Quel organisme communal accompagne les habitants en difficulté sociale (aides d'urgence, domiciliation, soutien aux seniors) ?", correct: "le CCAS (Centre Communal d'Action Sociale)", wrongs: ["l'OMS", "la Cour de cassation", "l'ANSSI"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Présidé par le maire, le CCAS est l'acteur de proximité de l'action sociale communale." },
            { q: "Quelle est la mission principale de la Haute Autorité de Santé (HAS) en France ?", correct: "évaluer scientifiquement les médicaments/actes médicaux, certifier les hôpitaux et publier des recommandations de bonnes pratiques", wrongs: ["verser les allocations familiales", "construire les autoroutes", "recruter les enseignants du lycée"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "La HAS est une autorité publique indépendante garante de la qualité des soins." },
            { q: "Qu'appelle-t-on le « ticket modérateur » pour un assuré social lors d'une consultation médicale au tarif conventionné ?", correct: "la part du tarif de base non remboursée par l'Assurance maladie obligatoire (souvent couverte par la mutuelle)", wrongs: ["le salaire mensuel du médecin", "le coût d'une ambulance privée uniquement", "une amende en cas d'oubli de carte Vitale"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Le ticket modérateur (hors dépassements d'honoraires et franchises) est pris en charge en tout ou partie par la complémentaire santé (mutuelle) ou la C2S." },
            { q: "Quelle agence nationale assure la veille sanitaire, la surveillance épidémiologique et les campagnes de prévention (tabac, alcool) ?", correct: "Santé publique France", wrongs: ["la Banque de France", "l'ARCOM", "l'ADEME"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Santé publique France pilote la surveillance des épidémies et la promotion de la santé." },
            { q: "Que signifie la « veille sanitaire » dans la gestion d'une crise épidémique ?", correct: "le recueil continu et l'analyse de signaux pour détecter précocement toute menace pour la santé de la population", wrongs: ["la fermeture nocturne des pharmacies", "le nettoyage des salles d'attente", "le stockage des dossiers papier"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "La veille sanitaire permet d'alerter et de déclencher rapidement des mesures de protection." },
            { q: "Quel guichet unique départemental évalue les besoins et attribue les droits (AAH, PCH, RQTH) aux personnes en situation de handicap ?", correct: "la MDPH (Maison Départementale des Personnes Handicapées)", wrongs: ["la CAF seule", "la CNIL", "le Conseil d'État"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Créée par la loi handicap du 11 février 2005, la MDPH accompagne les personnes handicapées et leurs familles." },
            { q: "Que signifie le « principe de précaution » inscrit dans la Charte de l'environnement et appliqué en santé environnementale ?", correct: "agir préventivement face à un risque grave et irréversible même en l'absence de certitude scientifique absolue", wrongs: ["attendre que la catastrophe arrive avant de réagir", "interdire toute recherche médicale", "ne jamais informer le public d'un risque"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Il guide la gestion des risques sanitaires et environnementaux émergents." },
            { q: "Quelle est la différence entre la logique d'assurance sociale et la logique d'assistance sociale ?", correct: "l'assurance repose sur des cotisations préalables ; l'assistance repose sur la solidarité nationale sous conditions de ressources (ex : RSA)", wrongs: ["l'assurance est toujours gratuite et sans cotisation", "l'assistance est réservée aux salariés cadres", "les deux financements sont identiques"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "La protection sociale française articule assurance (modèle bismarckien) et assistance/universalité (modèle beveridgien)." },
            { q: "En méthodologie de projet sanitaire et social, quelle est la première étape avant de définir des objectifs et des actions ?", correct: "le diagnostic (identification des besoins et des problèmes du public cible)", wrongs: ["l'évaluation finale immédiate", "la clôture budgétaire", "la publication de l'affiche publicitaire"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Un projet suit le cycle : Diagnostic → Conception/Objectifs → Mise en œuvre → Évaluation." }
        ],

        biotech: [
            // STL (Biotechnologies & SPCL) & Bac Pro ASSP
            { q: "En microbiologie, à quoi sert la coloration de Gram sur une lame de bactéries ?", correct: "distinguer les bactéries Gram+ (violettes) des Gram− (roses) selon la structure de leur paroi", wrongs: ["mesurer la température de l'étuve", "stériliser une boîte de Pétri", "doser le glucose sanguin"], levels: ['2nde', '1ere', 'terminale', 'bts1', 'bts2'], exp: "Les Gram+ retiennent le violet de gentiane grâce à leur épaisse couche de peptidoglycane." },
            { q: "Quelle technique de biologie moléculaire permet d'amplifier rapidement un fragment précis d'ADN en millions de copies ?", correct: "la PCR (Polymerase Chain Reaction)", wrongs: ["la décantation simple", "la distillation fractionnée", "la centrifugation lente"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "La PCR alterne dénaturation, hybridation d'amorces et élongation grâce à la Taq polymérase." },
            { q: "En biochimie, quelle loi relie l'absorbance A d'une solution colorée à sa concentration C (A = ε · l · C) ?", correct: "la loi de Beer-Lambert", wrongs: ["la loi d'Ohm", "la loi de gravitation", "la loi de Boyle-Mariotte"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "La spectrophotométrie utilise la loi de Beer-Lambert pour réaliser des dosages par étalonnage." },
            { q: "Quel appareil de laboratoire stérilise le matériel et les milieux de culture par vapeur d'eau sous pression (121 °C, 15-20 min) ?", correct: "un autoclave", wrongs: ["un spectrophotomètre", "un pH-mètre", "un vortex"], levels: ['2nde', '1ere', 'terminale', 'bts1', 'bts2'], exp: "L'autoclave détruit tous les micro-organismes, y compris les spores bactériennes." },
            { q: "Quelle technique sépare des fragments d'ADN ou des protéines selon leur taille sous l'effet d'un champ électrique ?", correct: "l'électrophorèse sur gel", wrongs: ["la filtration sur papier", "la sublimation", "la titration pH-métrique"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Les fragments les plus petits migrent plus vite à travers les mailles du gel d'agarose." },
            { q: "À quoi sert un poste de sécurité microbiologique (PSM) ou un bec Bunsen en laboratoire STL ?", correct: "travailler en zone stérile (asepsie) pour éviter la contamination des cultures et protéger le manipulateur", wrongs: ["chauffer le déjeuner du laboratoire", "mesurer la masse molaire", "refroidir les échantillons à −80 °C"], levels: ['2nde', '1ere', 'terminale', 'bts1'], exp: "L'asepsie garantit la pureté des souches microbiennes et la sécurité biologique." },
            { q: "Quelle est la fonction d'une enzyme biologique dans une réaction biochimique ?", correct: "catalyser (accélérer) spécifiquement une réaction sans être consommée", wrongs: ["détruire définitivement l'ADN cellulaire", "bloquer toute réaction métabolique", "servir uniquement de colorant"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Une enzyme abaisse l'énergie d'activation en se liant à son substrat via son site actif." },
            { q: "Quel réactif met classiquement en évidence la présence d'amidon (glucide complexe) par une coloration bleu-noir ?", correct: "le lugol (eau iodée)", wrongs: ["la soude diluée", "le bleu de méthylène seul", "l'éthanol pur"], levels: ['2nde', '1ere', 'terminale', 'bts1'], exp: "L'iode s'insère dans l'hélice d'amylose de l'amidon, produisant une teinte bleu-violacé caractéristique." },
            { q: "Que signifie un milieu de culture « sélectif » en microbiologie ?", correct: "il contient des inhibiteurs empêchant la croissance de certains germes pour favoriser les bactéries recherchées", wrongs: ["il ne contient aucun nutriment", "il tue toutes les bactéries sans exception", "il s'utilise uniquement à −20 °C"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Exemples : gélose Chapman (haute salinité pour Staphylococcus) ou MacConkey (Gram−)." },
            { q: "En immunologie / diagnostic, quel test utilise des anticorps couplés à une enzyme pour doser un antigène ?", correct: "le test ELISA", wrongs: ["le test de flamme", "le test de Mohr", "le test d'inertie"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "ELISA = Enzyme-Linked Immunosorbent Assay, très utilisé en biologie médicale." },
            { q: "Quel instrument de précision permet de prélever de très petits volumes liquides (de 1 µL à 1000 µL) ?", correct: "une micropipette à piston", wrongs: ["un bécher gradué de 500 mL", "un mortier en porcelaine", "une pissette d'eau"], levels: ['2nde', '1ere', 'terminale', 'bts1'], exp: "La micropipette équipée de cônes stériles jetables est l'outil de base en biotechnologies." },
            { q: "En hygiène et ASSP, quelle est la différence entre un antiseptique et un désinfectant ?", correct: "l'antiseptique s'applique sur les tissus vivants (peau) ; le désinfectant sur les surfaces inertes", wrongs: ["le désinfectant se boit en sirop", "l'antiseptique ne s'utilise que sur les sols", "les deux termes sont totalement interdits en hôpital"], levels: ['2nde', '1ere', 'terminale', 'bts1'], exp: "On désinfecte un plan de travail (surface inerte) et on réalise une antisepsie sur la peau." },
            { q: "Qu'est-ce qu'une « colonie bactérienne » visible à l'œil nu sur une gélose en boîte de Pétri ?", correct: "un amas de millions de bactéries identiques issues par division d'une seule cellule initiale (clone)", wrongs: ["une seule bactérie géante", "une bulle d'air dans l'agar", "un cristal de sel pur"], levels: ['2nde', '1ere', 'terminale', 'bts1'], exp: "L'isolement par stries permet d'obtenir des colonies pures isolées (UFC)." },
            { q: "Quel est l'objectif de la centrifugation différentielle en laboratoire de biologie ?", correct: "séparer les constituants d'un mélange (cellules, organites, surnageant) selon leur densité et taille", wrongs: ["stériliser une solution par UV", "mesurer la conductivité électrique", "synthétiser des lipides"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Les éléments les plus denses sédimentent au fond du tube pour former le culot." },
            { q: "En génie génétique, qu'est-ce qu'un plasmide bactérien ?", correct: "une petite molécule d'ADN circulaire extrachromosomique utilisée comme vecteur de clonage", wrongs: ["un ribosome géant", "une paroi de cellulose", "un lipide membranaire"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Les plasmides peuvent recevoir un gène d'intérêt (ex : insuline) puis être insérés dans E. coli." },
            { q: "Quelle est la température optimale habituelle d'incubation d'une bactérie mésophile humaine comme E. coli ?", correct: "37 °C", wrongs: ["4 °C", "95 °C", "−18 °C"], levels: ['2nde', '1ere', 'terminale', 'bts1'], exp: "Les bactéries commensales ou pathogènes humaines se développent de façon optimale à la température corporelle (37 °C)." },
            { q: "En sécurité de laboratoire (STL / ASSP), que signifie le pictogramme SGH représentant un crâne et deux tibias croisés ?", correct: "Toxicité aiguë (produit mortel ou très toxique par ingestion, inhalation ou contact cutané)", wrongs: ["Produit simplement odorant", "Produit biodégradable", "Matière magnétique"], levels: ['2nde', '1ere', 'terminale', 'bts1'], exp: "La maîtrise des pictogrammes SGH/CLP et des EPI (blouse, gants, lunettes) est obligatoire au laboratoire." },
            { q: "Que mesure l'unité UFC/mL en contrôle microbiologique des aliments ou de l'eau ?", correct: "le nombre d'Unités Formant Colonie par millilitre d'échantillon", wrongs: ["la concentration en sucre", "le degré d'acidité", "la viscosité du liquide"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Le dénombrement en UFC/mL évalue la charge microbienne viable d'un produit." }
        ],

        design: [
            // STD2A : Design & Arts Appliqués
            { q: "Quelle célèbre école allemande fondée en 1919 par Walter Gropius a uni art, artisanat et industrie pour fonder le design moderne ?", correct: "le Bauhaus", wrongs: ["l'Académie de Florence", "l'École de Barbizon", "le Salon des Refusés"], levels: ['2nde', '1ere', 'terminale', 'bts1'], exp: "Le Bauhaus prônait la simplicité géométrique et le principe « la forme suit la fonction »." },
            { q: "En design produit, que désigne l'« ergonomie » d'un objet (ex : fauteuil, manette, outil) ?", correct: "l'adaptation de l'objet au corps humain, au confort, à la sécurité et à la facilité d'usage", wrongs: ["uniquement son prix de vente en magasin", "sa brillance sous éclairage LED", "le nombre de couleurs de son emballage"], levels: ['2nde', '1ere', 'terminale', 'bts1', 'bts2'], exp: "L'ergonomie s'appuie sur l'anthropométrie et l'analyse de l'usage réel." },
            { q: "En typographie (design graphique), quelle est la différence entre une police « Serif » et « Sans-Serif » ?", correct: "Serif possède des empattements aux extrémités des lettres (ex : Garamond) ; Sans-Serif n'en a pas (ex : Helvetica)", wrongs: ["Serif s'écrit toujours en rouge", "Sans-Serif ne comporte jamais de majuscules", "il n'existe aucune différence visuelle"], levels: ['2nde', '1ere', 'terminale', 'bts1'], exp: "Les polices sans empattement (linéales) sont très prisées sur écran pour leur lisibilité." },
            { q: "Quels sont les quatre grands pôles historiques du design étudiés en STD2A ?", correct: "Design de produit, Design d'espace, Design graphique et Design de mode/textile", wrongs: ["Design agricole, militaire, minier et ferroviaire", "Peinture à l'huile, gravure, chant et danse", "Chimie, comptabilité, droit et sport"], levels: ['2nde', '1ere', 'terminale'], exp: "La filière STD2A explore ces quatre domaines complémentaires et leurs démarches de projet." },
            { q: "En imprimerie professionnelle, quel mode colorimétrique à 4 encres utilise-t-on à la place du RVB des écrans ?", correct: "CMJN (Cyan, Magenta, Jaune, Noir)", wrongs: ["HSL", "Hexadécimal seul", "Infrarouge"], levels: ['2nde', '1ere', 'terminale', 'bts1', 'bts2'], exp: "RVB = synthèse additive (lumière/écran) ; CMJN = synthèse soustractive (encres d'impression)." },
            { q: "Quelle est la principale différence entre une image vectorielle (SVG, AI) et une image matricielle/bitmap (JPEG, PNG) ?", correct: "le vectoriel repose sur des courbes mathématiques redimensionnables à l'infini sans perte de netteté", wrongs: ["le vectoriel pixellise dès qu'on zoome", "le bitmap ne gère aucune couleur", "le vectoriel est réservé uniquement aux photographies"], levels: ['2nde', '1ere', 'terminale', 'bts1'], exp: "Les logos et icônes sont conçus en vectoriel (courbes de Bézier) pour rester nets à toute échelle." },
            { q: "En design d'espace / architecture, quel type de représentation montre un objet en 3D avec des arêtes parallèles sans point de fuite ?", correct: "l'axonométrie (ou perspective isométrique/cavalière)", wrongs: ["la perspective atmosphérique", "la coupe géologique seule", "le croquis d'ambiance flou"], levels: ['1ere', 'terminale', 'bts1'], exp: "L'axonométrie conserve le parallélisme et permet des mesures directes sur les axes." },
            { q: "Que signifie la démarche d'« éco-design » (design soutenable) ?", correct: "concevoir des objets durables, réparables, sobres en matériaux et pensés pour le recyclage", wrongs: ["peindre tous les objets en vert", "utiliser uniquement des matériaux jetables", "doubler le volume des emballages plastiques"], levels: ['2nde', '1ere', 'terminale', 'bts1'], exp: "L'éco-design intègre l'environnement dès l'esquisse (matériaux biosourcés, démontabilité)." },
            { q: "Quel designer français célèbre a signé le presse-agrumes « Juicy Salif » (1990) et de nombreux objets iconiques ?", correct: "Philippe Starck", wrongs: ["Gustave Eiffel", "Auguste Rodin", "Claude Monet"], levels: ['1ere', 'terminale', 'bts1'], exp: "Philippe Starck est l'une des figures majeures du design industriel contemporain." },
            { q: "En design d'interface (UI/UX), que signifie l'acronyme UX ?", correct: "User Experience (l'expérience globale vécue par l'utilisateur lors de son parcours)", wrongs: ["Ultra X-Ray", "Uniform XML", "Universal Export"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "L'UX design veille à l'utilité, la fluidité et la satisfaction ; l'UI design soigne l'esthétique visuelle." },
            { q: "Quel mouvement artistique des années 1900 (Hector Guimard, entrées de métro parisien) s'inspire des courbes végétales et organiques ?", correct: "l'Art Nouveau", wrongs: ["le Brutalisme", "le Pop Art", "le Cubisme"], levels: ['1ere', 'terminale', 'bts1'], exp: "L'Art Nouveau privilégie les lignes sinueuses, le fer forgé et les motifs floraux." },
            { q: "Dans la méthode de projet STD2A, à quoi sert une « planche tendances » (moodboard) ?", correct: "rassembler images, couleurs, textures et références pour définir l'univers esthétique du projet", wrongs: ["calculer la TVA de l'atelier", "remplacer totalement le prototype final", "mesurer la résistance d'un mur porteur"], levels: ['2nde', '1ere', 'terminale'], exp: "Le moodboard synthétise la direction artistique et sert d'appui pour dialoguer avec le commanditaire." },
            { q: "Quel architecte franco-suisse a formulé les « cinq points de l'architecture moderne » (pilotis, toit-terrasse, plan libre…) et le Modulor ?", correct: "Le Corbusier", wrongs: ["Baron Haussmann", "Antoine Watteau", "Eugène Delacroix"], levels: ['1ere', 'terminale', 'bts1'], exp: "La Villa Savoye (1931) de Le Corbusier incarne les cinq points de l'architecture moderne." },
            { q: "En design graphique, que désigne la « charte graphique » d'une marque ou institution ?", correct: "le document de référence fixant règles d'usage du logo, palettes de couleurs, typographies et mises en page", wrongs: ["le contrat de bail du bureau", "la liste des clients de la boutique", "le planning des congés"], levels: ['2nde', '1ere', 'terminale', 'bts1', 'bts2'], exp: "La charte graphique assure la cohérence de l'identité visuelle sur tous les supports." },
            { q: "En design produit, quelle étape consiste à réaliser une version physique à l'échelle (carton, mousse, impression 3D) pour tester volumes et prise en main ?", correct: "le maquettage / prototypage", wrongs: ["la facturation finale", "la mise en rayon", "la destruction du cahier des charges"], levels: ['2nde', '1ere', 'terminale', 'bts1'], exp: "La maquette permet d'itérer rapidement sur les proportions et l'ergonomie avant industrialisation." },
            { q: "Quel célèbre couple de designers américains a créé la Lounge Chair (1956) en contreplaqué moulé et cuir ?", correct: "Charles et Ray Eames", wrongs: ["Vincent et Théo van Gogh", "Pierre et Marie Curie", "Frères Lumière"], levels: ['1ere', 'terminale', 'bts1'], exp: "Les Eames ont révolutionné le mobilier moderne par le travail du bois cintré et de la fibre de verre." },
            { q: "En design textile / mode, quelle fibre naturelle d'origine végétale est réputée en France pour son faible impact écologique et sa thermorégulation ?", correct: "le lin", wrongs: ["le polyester issu du pétrole", "le nylon synthétique", "l'acrylique"], levels: ['2nde', '1ere', 'terminale', 'bts1'], exp: "La France est le premier producteur mondial de lin textile, cultivé sans irrigation artificielle." },
            { q: "Que signifie la notion de « biomimétisme » en design contemporain ?", correct: "s'inspirer des formes, structures ou stratégies du vivant (nature) pour concevoir des solutions innovantes", wrongs: ["copier les créations d'un concurrent", "n'utiliser que du verre transparent", "imprimer des photos d'animaux sur des affiches"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Exemple célèbre : le Velcro inspiré des crochets du fruit de la bardane, ou les façades inspirées des termitières." }
        ],

        hotellerie: [
            // STHR : Hôtellerie & Restauration
            { q: "En hygiène alimentaire (STHR), que signifie la méthode préventive internationale HACCP ?", correct: "Hazard Analysis Critical Control Point (Analyse des dangers et points critiques pour leur maîtrise)", wrongs: ["Hôtel Accueil Cuisine Conseil Professionnel", "Haute Alimentation Certifiée par le Chef Principal", "Hygiène Automatique des Chambres et Couverts"], levels: ['2nde', '1ere', 'terminale', 'bts1', 'bts2'], exp: "La démarche HACCP identifie et maîtrise les dangers biologiques, chimiques et physiques en cuisine." },
            { q: "Selon la réglementation française, à quelle température maximale doit-on conserver les plats cuisinés froids et viandes hachées réfrigérées ?", correct: "+3 °C (voire +2 °C pour la viande hachée fraîche)", wrongs: ["+12 °C", "+18 °C", "+25 °C"], levels: ['2nde', '1ere', 'terminale', 'bts1'], exp: "Le strict respect de la chaîne du froid bloque la prolifération des bactéries pathogènes." },
            { q: "En liaison chaude en restauration collective, à quelle température minimale un plat chaud doit-il être maintenu jusqu'au service ?", correct: "+63 °C minimum", wrongs: ["+35 °C", "+42 °C", "+20 °C"], levels: ['2nde', '1ere', 'terminale', 'bts1', 'bts2'], exp: "Entre +10 °C et +63 °C se situe la zone de danger où les bactéries se multiplient très vite." },
            { q: "Que signifie le principe fondamental de la « marche en avant » dans l'agencement d'une cuisine professionnelle ?", correct: "les produits propres ne croisent jamais les circuits sales (déchets, plonge) de la réception jusqu'au service", wrongs: ["les cuisiniers n'ont jamais le droit de reculer", "les clients entrent par la réserve froide", "on sert toujours le dessert avant l'entrée"], levels: ['2nde', '1ere', 'terminale', 'bts1'], exp: "La marche en avant dans l'espace (ou dans le temps) évite toute contamination croisée." },
            { q: "En sciences culinaires, quelle réaction chimique brunit la croûte du pain et la surface d'une viande saisie à haute température en créant des arômes ?", correct: "la réaction de Maillard", wrongs: ["la photosynthèse", "l'électrolyse", "la sublimation"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "La réaction de Maillard intervient entre sucres réducteurs et acides aminés dès ~140 °C." },
            { q: "En service de salle, de quel côté sert-on traditionnellement une assiette dressée (service à l'assiette) ?", correct: "par la droite du client", wrongs: ["par la gauche systématiquement", "au-dessus de la tête du client", "toujours par le bout de la table"], levels: ['2nde', '1ere', 'terminale', 'bts1'], exp: "Service à l'assiette et boissons : par la droite ; service au plat (à l'anglaise/française) et pain : par la gauche." },
            { q: "En hébergement hôtelier, que signifie l'indicateur « RevPAR » ?", correct: "Revenue Per Available Room (chiffre d'affaires hébergement par chambre disponible)", wrongs: ["Revenu Par Assiette de Restaurant", "Réservation Validée Par Agent Régional", "Retour Énergétique des Villas et Palaces"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "RevPAR = CA Hébergement / Nombre de chambres disponibles (ou Prix Moyen × Taux d'occupation)." },
            { q: "Quel grand chef français du début du XXe siècle a codifié la brigade de cuisine moderne et écrit « Le Guide Culinaire » ?", correct: "Auguste Escoffier", wrongs: ["Antoine Lavoisier", "Victor Hugo", "Gustave Eiffel"], levels: ['2nde', '1ere', 'terminale', 'bts1'], exp: "Escoffier (1846-1935) a structuré l'organisation par parties (saucier, garde-manger, pâtissier…)." },
            { q: "En cuisine, comment s'appelle l'émulsion stable obtenue en dispersant de l'huile dans du jaune d'œuf et de la moutarde ?", correct: "une mayonnaise (émulsion huile dans eau)", wrongs: ["une caramélisation", "une fermentation alcoolique", "une décantation"], levels: ['2nde', '1ere', 'terminale', 'bts1'], exp: "La lécithine du jaune d'œuf joue le rôle de molécule tensioactive (émulsifiant)." },
            { q: "En hôtellerie, quelle pratique consiste à ajuster dynamiquement le prix des chambres selon la demande, la saison et l'anticipation ?", correct: "le Yield Management (Revenue Management)", wrongs: ["le dumping comptable", "la tarification fixe annuelle", "le troc hôtelier"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Le Yield Management maximise le RevPAR en vendant la bonne chambre au bon client au bon moment." },
            { q: "En France, combien d'étoiles compte le classement hôtelier officiel d'Atout France (hors distinction Palace) ?", correct: "de 1 à 5 étoiles", wrongs: ["de 1 à 3 étoiles", "de 1 à 7 étoiles", "de 1 à 10 étoiles"], levels: ['2nde', '1ere', 'terminale', 'bts1'], exp: "Les hôtels sont classés de 1 à 5 étoiles ; les établissements d'exception 5* peuvent obtenir la distinction « Palace »." },
            { q: "En cuisine, quelle opération rapide consiste à abaisser la température d'un plat cuisiné de +63 °C à moins de +10 °C en moins de 2 heures ?", correct: "le refroidissement rapide (en cellule de refroidissement)", wrongs: ["le flambage", "le braisage", "la décongélation ambiante"], levels: ['2nde', '1ere', 'terminale', 'bts1', 'bts2'], exp: "Un refroidissement rapide limite le temps passé dans la zone critique de prolifération microbienne." },
            { q: "Quel terme hôtelier désigne une clientèle qui réserve une chambre sans se présenter ni annuler ?", correct: "un no-show (dédit)", wrongs: ["un walk-in", "un check-out tardif", "un surclassement"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "À l'inverse, un « walk-in » est un client arrivant directement à la réception sans réservation." },
            { q: "En gastronomie et œnologie, que garantit le label européen AOP (Appellation d'Origine Protégée) ?", correct: "toutes les étapes de production, transformation et élaboration ont lieu dans une aire géographique délimitée selon un savoir-faire reconnu", wrongs: ["uniquement un prix inférieur à 5 €", "une fabrication industrielle hors Europe", "un emballage en plastique vert"], levels: ['2nde', '1ere', 'terminale', 'bts1'], exp: "Exemples célèbres : Comté AOP, Champagne AOC/AOP, Roquefort AOP." },
            { q: "Quel est le rôle du « garde-manger » au sein d'une brigade de cuisine ?", correct: "préparer les entrées froides, salades, terrines et découpes préliminaires de viandes et poissons", wrongs: ["encaisser l'addition en salle", "nettoyer les chambres de l'hôtel", "assurer uniquement le service des vins"], levels: ['2nde', '1ere', 'terminale'], exp: "Chaque chef de partie (saucier, rôtisseur, entremetier, garde-manger, pâtissier) a une spécialité précise." },
            { q: "Combien d'allergènes alimentaires majeurs à déclaration obligatoire la réglementation européenne INCO impose-t-elle d'indiquer aux clients ?", correct: "14 allergènes majeurs", wrongs: ["3 allergènes", "6 allergènes", "40 allergènes"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Gluten, crustacés, œufs, poissons, arachides, soja, lait, fruits à coque, céleri, moutarde, sésame, sulfites, lupin, mollusques." },
            { q: "En technologie culinaire, quelle cuisson « par concentration » consiste à plonger un aliment dans un liquide déjà bouillant ou à le saisir vivement ?", correct: "une cuisson visant à retenir les sucs à l'intérieur (ex : poêler, griller, rôtir)", wrongs: ["une cuisson démarrant à l'eau froide pour faire un bouillon", "une congélation lente", "une marinade à froid"], levels: ['2nde', '1ere', 'terminale', 'bts1'], exp: "On distingue cuisson par concentration (saisir/rôtir), par expansion (bouillon/pot-au-feu) et mixte (braiser)." },
            { q: "En hôtellerie, que désigne la formule « demi-pension » (Half Board) ?", correct: "l'hébergement incluant le petit-déjeuner et un repas principal (déjeuner ou dîner)", wrongs: ["l'hébergement sans aucun repas", "un séjour de seulement 12 heures", "la nuitée plus les 3 repas complets"], levels: ['2nde', '1ere', 'terminale', 'bts1'], exp: "BB = nuit + petit-déjeuner ; Demi-pension = +1 repas ; Pension complète = +2 repas." }
        ],

        agronomie: [
            // STAV : Agronomie, Territoires & Vivant
            { q: "En agronomie, quelle pratique consiste à alterner différentes espèces cultivées sur une même parcelle d'une année sur l'autre ?", correct: "la rotation des cultures", wrongs: ["la monoculture intensive perpétuelle", "le bétonnage agricole", "la déforestation totale"], levels: ['2nde', '1ere', 'terminale', 'bts1'], exp: "La rotation limite l'épuisement du sol, casse les cycles des ravageurs et améliore la fertilité." },
            { q: "Quelle famille de plantes (trèfle, luzerne, pois, soja) enrichit naturellement le sol en azote grâce à une symbiose racinaire (Rhizobium) ?", correct: "les légumineuses (Fabacées)", wrongs: ["les conifères", "les cactus désertiques", "les mousses aquatiques"], levels: ['2nde', '1ere', 'terminale', 'bts1', 'bts2'], exp: "Les nodosités des légumineuses fixent l'azote atmosphérique N₂, réduisant le besoin d'engrais azotés." },
            { q: "Que désigne le « complexe argilo-humique » (CAH) en science du sol (pédologie) ?", correct: "l'association d'argile et d'humus capable de retenir l'eau et les éléments minéraux (cations) pour les plantes", wrongs: ["un bâtiment de stockage de tracteurs", "une maladie fongique du blé", "une couche de plastique imperméable"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Chargé négativement, le CAH fixe les cations (Ca²⁺, K⁺, Mg²⁺, NH₄⁺) et évite leur lessivage." },
            { q: "Que signifie la « lutte biologique » en agroécologie ?", correct: "utiliser des organismes auxiliaires vivants (ex : coccinelles contre pucerons) pour réguler les ravageurs", wrongs: ["multiplier par dix les pesticides chimiques", "brûler systématiquement les haies", "irriguer à l'eau salée"], levels: ['2nde', '1ere', 'terminale', 'bts1'], exp: "La lutte biologique préserve la biodiversité et réduit l'usage de produits phytosanitaires." },
            { q: "Quels sont les trois éléments minéraux majeurs (NPK) essentiels à la nutrition des cultures ?", correct: "Azote (N), Phosphore (P) et Potassium (K)", wrongs: ["Nickel, Plomb et Krypton", "Néon, Platine et Calcium seul", "Mercure, Or et Argent"], levels: ['2nde', '1ere', 'terminale', 'bts1', 'bts2'], exp: "N favorise la croissance foliaire, P l'enracinement/floraison, K la résistance et qualité des fruits." },
            { q: "Quel est l'un des rôles écologiques majeurs des haies bocagères autour des parcelles agricoles ?", correct: "abriter des auxiliaires de culture, freiner le vent (brise-vent) et limiter l'érosion des sols", wrongs: ["assécher complètement les nappes phréatiques", "empêcher totalement la pollinisation", "augmenter le ruissellement de boue"], levels: ['2nde', '1ere', 'terminale', 'bts1'], exp: "Les haies constituent des corridors écologiques essentiels (trame verte)." },
            { q: "Que désigne l'« eutrophisation » d'un cours d'eau ou d'un littoral (ex : algues vertes) ?", correct: "l'enrichissement excessif en nutriments (nitrates, phosphates) provoquant une prolifération d'algues et un manque d'oxygène", wrongs: ["le gel naturel en hiver", "la filtration par les roseaux", "la disparition totale du sel marin"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Le lessivage excessif d'azote et de phosphore perturbe gravement les écosystèmes aquatiques." },
            { q: "Quel cahier des charges interdit les pesticides et engrais chimiques de synthèse ainsi que les OGM en agriculture ?", correct: "l'Agriculture Biologique (label AB / Eurofeuille)", wrongs: ["l'agriculture hors-sol chimique", "le label industriel standard", "la culture hydrocarbure"], levels: ['2nde', '1ere', 'terminale', 'bts1'], exp: "L'agriculture biologique mise sur les équilibres naturels, le compostage et les rotations longues." },
            { q: "En agronomie, qu'est-ce que l'« agroforesterie » ?", correct: "associer des arbres (haies ou alignements) et des cultures ou de l'élevage sur une même parcelle", wrongs: ["couper toutes les forêts pour planter du maïs", "cultiver uniquement sous serre chauffée", "remplacer la terre par du béton"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Les arbres apportent ombre, stockage de carbone, matière organique et revenus bois complémentaires." },
            { q: "Quel rôle jouent les vers de terre (lombrics) dans la fertilité d'un sol agricole ?", correct: "ils aèrent le sol par leurs galeries, mélangent matière organique et minérale et favorisent l'infiltration de l'eau", wrongs: ["ils dévorent les racines vivantes des arbres", "ils rendent la terre imperméable", "ils détruisent totalement l'humus"], levels: ['2nde', '1ere', 'terminale', 'bts1'], exp: "Les vers de terre anéciques sont de véritables « ingénieurs du sol »." },
            { q: "En gestion de l'eau, quelle technique d'irrigation localisée permet d'économiser le plus d'eau en la délivrant au pied des plantes ?", correct: "le goutte-à-goutte", wrongs: ["l'inondation par submersion totale en plein midi", "le canon enrouleur par grand vent", "l'arrosage sur routes"], levels: ['2nde', '1ere', 'terminale', 'bts1'], exp: "Le goutte-à-goutte limite drastiquement l'évaporation et le ruissellement." },
            { q: "Qu'est-ce qu'un « couvert végétal d'interculture » (CIPAN) semé entre deux cultures principales ?", correct: "une plante couvrant le sol nu en hiver pour piéger les nitrates, protéger contre l'érosion et apporter de la matière organique", wrongs: ["une bâche en PVC jetable", "un hangar agricole métallique", "un herbicide total"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "CIPAN = Culture Intermédiaire Piège à Nitrates (ex : moutarde, phacélie, vesce)." },
            { q: "En écologie des territoires, que désigne la « Trame Verte et Bleue » (TVB) ?", correct: "un réseau de corridors terrestres (vert) et aquatiques (bleu) permettant aux espèces de se déplacer et se reproduire", wrongs: ["une peinture écologique pour tracteurs", "un itinéraire autoroutier", "une taxe sur les engrais"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "La TVB lutte contre la fragmentation des habitats naturels." },
            { q: "En élevage, qu'appelle-t-on le « pâturage tournant dynamique » ?", correct: "déplacer régulièrement le troupeau sur de petites parcelles pour laisser l'herbe repousser au stade optimal", wrongs: ["laisser les animaux enfermés toute l'année", "tondre les prairies à ras chaque matin", "ne jamais changer de pré"], levels: ['1ere', 'terminale', 'bts1'], exp: "Il améliore la valeur nutritive de l'herbe, le bien-être animal et le stockage de carbone dans le sol." },
            { q: "Que signifie la « PAC » dans le contexte de l'agriculture européenne ?", correct: "la Politique Agricole Commune de l'Union européenne", wrongs: ["le Plan d'Arrosage Communal", "la Production Alimentaire Chimique", "le Programme d'Achat de Céréales"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Instaurée en 1962, la PAC soutient les agriculteurs et intègre des écorégimes environnementaux." },
            { q: "Quel est l'intérêt agronomique du « semis direct sous couvert » (agriculture de conservation) ?", correct: "ne plus labourer pour préserver la structure vivante du sol, limiter l'érosion et réduire le carburant consommé", wrongs: ["retourner la terre sur 1 mètre de profondeur", "supprimer toute vie microbienne", "augmenter le tassement des sols"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Les 3 piliers : perturbation minimale du sol, couverture permanente, diversité des rotations." },
            { q: "Quel gaz à effet de serre puissant est principalement émis par la fermentation entérique des ruminants et les rizières ?", correct: "le méthane (CH₄)", wrongs: ["le dioxygène (O₂)", "l'hélium (He)", "l'argon (Ar)"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Réduire les émissions de CH₄ et de N₂O est un enjeu majeur de la transition agroécologique." },
            { q: "Que désigne la « biodiversité fonctionnelle » dans un agrosystème ?", correct: "l'ensemble des espèces (pollinisateurs, décomposeurs, prédateurs de ravageurs) rendant des services utiles à la culture", wrongs: ["le nombre de marques de machines agricoles", "une seule variété clonée sur 1000 ha", "le catalogue des engrais de synthèse"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Abeilles, syrphes, carabes, champignons mycorhiziens assurent pollinisation, fertilité et régulation naturelle." }
        ],

        spectacle: [
            // S2TMD : Théâtre, Musique & Danse
            { q: "Au théâtre antique grec, quelle fonction morale Aristote attribue-t-il à la tragédie (purgation des passions par la terreur et la pitié) ?", correct: "la catharsis", wrongs: ["la parodie", "la pantomime", "l'allégorie burlesque"], levels: ['2nde', '1ere', 'terminale'], exp: "Dans la Poétique, Aristote définit la catharsis comme l'épuration émotionnelle vécue par le spectateur." },
            { q: "Dans un texte théâtral, comment appelle-t-on les indications scéniques écrites par l'auteur (gestes, tons, décors, entrées) ?", correct: "les didascalies", wrongs: ["les tirades", "les stichomythies", "les alexandrins"], levels: ['2nde', '1ere', 'terminale'], exp: "Les didascalies (souvent en italique) ne sont pas prononcées mais guident la mise en scène." },
            { q: "Quel grand dramaturge français du XVIIe siècle a écrit « Le Tartuffe », « L'Avare » et « Le Malade imaginaire » ?", correct: "Molière", wrongs: ["Jean Racine", "Pierre Corneille", "Alfred de Musset"], levels: ['2nde', '1ere', 'terminale'], exp: "Molière (1622-1673) a renouvelé la comédie française en mêlant satire sociale et farce." },
            { q: "En musique classique, comment appelle-t-on la forme musicale en trois grandes sections : Exposition, Développement, Réexposition ?", correct: "la forme sonate", wrongs: ["la fugue stricte", "le canon simple", "le choral grégorien"], levels: ['1ere', 'terminale'], exp: "La forme sonate structure classiquement le premier mouvement des symphonies et sonates de Haydn, Mozart et Beethoven." },
            { q: "Quelle grande chorégraphe allemande du XXe siècle est célèbre pour le « Tanztheater » (théâtre dansé), comme « Café Müller » ?", correct: "Pina Bausch", wrongs: ["Marie Taglioni", "Clara Schumann", "George Sand"], levels: ['1ere', 'terminale'], exp: "Pina Bausch mêle danse contemporaine, parole, scénographie expressive et émotions humaines brutes." },
            { q: "En théorie musicale, quel signe placé devant une note l'élève d'un demi-ton ?", correct: "le dièse (♯)", wrongs: ["le bémol (♭)", "le point d'orgue", "le soupir"], levels: ['2nde', '1ere', 'terminale'], exp: "Le dièse (♯) hausse d'un demi-ton, le bémol (♭) abaisse d'un demi-ton, le bécarre (♮) annule." },
            { q: "En théâtre, que désigne la notion de « quatrième mur » théorisée au XVIIIe siècle (Diderot) puis au XIXe siècle ?", correct: "la paroi imaginaire séparant la scène du public, que les acteurs feignent d'ignorer", wrongs: ["le mur du fond où sont accrochés les projecteurs", "un décor en brique obligatoire", "la loge du souffleur"], levels: ['2nde', '1ere', 'terminale'], exp: "« Briser le quatrième mur » consiste pour un acteur à s'adresser directement au public (ex : Brecht, aparté)." },
            { q: "Quel compositeur russe a créé la musique scandaleuse et révolutionnaire du ballet « Le Sacre du printemps » (1913, chorégraphie Nijinski) ?", correct: "Igor Stravinsky", wrongs: ["Antonio Vivaldi", "Jean-Sébastien Bach", "Frédéric Chopin"], levels: ['1ere', 'terminale'], exp: "Créé au Théâtre des Champs-Élysées par les Ballets russes, il marque un tournant du XXe siècle." },
            { q: "En mise en scène théâtrale du XXe siècle, quel dramaturge allemand a théorisé l'« effet de distanciation » (théâtre épique) ?", correct: "Bertolt Brecht", wrongs: ["Sophocle", "William Shakespeare", "Marivaux"], levels: ['1ere', 'terminale'], exp: "Brecht cherche à maintenir l'esprit critique du spectateur plutôt que l'illusion émotionnelle totale." },
            { q: "En danse, qui a fondé l'Académie royale de danse en France en 1661, posant les bases du vocabulaire du ballet classique ?", correct: "Louis XIV", wrongs: ["Napoléon III", "Charlemagne", "François Ier"], levels: ['2nde', '1ere', 'terminale'], exp: "D'où le fait que les termes de danse classique (plié, arabesque, entrechat, pas de deux) soient en français partout dans le monde." },
            { q: "En musique, que signifie le terme italien « polyphonie » ?", correct: "la superposition simultanée de plusieurs voix ou lignes mélodiques indépendantes", wrongs: ["un solo joué par un seul instrument sans accompagnement", "un silence prolongé de 4 mesures", "l'accordage d'un piano"], levels: ['2nde', '1ere', 'terminale'], exp: "Par opposition à la monodie (une seule ligne mélodique), la polyphonie atteint un sommet à la Renaissance et chez Bach." },
            { q: "En analyse dramaturgique, que désigne la « stichomythie » ?", correct: "un échange rapide de répliques très courtes (un vers chacun) traduisant une tension dramatique", wrongs: ["un long monologue lyrique de 80 vers", "la musique d'ouverture", "le salut final des comédiens"], levels: ['1ere', 'terminale'], exp: "Très présente chez Corneille et Racine lors des affrontements verbaux intenses." },
            { q: "En acoustique / musique, quelle caractéristique physique d'une onde sonore détermine la HAUTEUR d'une note (grave ou aiguë) ?", correct: "sa fréquence (en Hertz)", wrongs: ["son amplitude seule", "la couleur de l'instrument", "la vitesse de la lumière"], levels: ['2nde', '1ere', 'terminale'], exp: "Plus la fréquence est élevée, plus la note est aiguë (le La3 de référence = 440 Hz)." },
            { q: "Quel dramaturge du théâtre de l'absurde a écrit « En attendant Godot » (1952) ?", correct: "Samuel Beckett", wrongs: ["Edmond Rostand", "Pierre de Beaumarchais", "Jean Anouilh"], levels: ['1ere', 'terminale'], exp: "Beckett et Ionesco remettent en cause l'intrigue logique et le langage dans le théâtre de l'absurde." },
            { q: "En danse, qu'appelle-t-on la « cinétographie Laban » (Labanotation) ?", correct: "un système graphique de notation permettant d'écrire et conserver les mouvements d'une chorégraphie", wrongs: ["un type de chaussons de pointes", "un projecteur de poursuite", "une danse folklorique médiévale"], levels: ['1ere', 'terminale'], exp: "Créée par Rudolf Laban, elle joue pour la danse un rôle comparable à la partition en musique." },
            { q: "À quel courant musical associe-t-on Claude Debussy et Maurice Ravel au tournant du XXe siècle ?", correct: "l'impressionnisme / symbolisme musical français", wrongs: ["le baroque italien du XVIIe siècle", "le grunge rock", "le dodécaphonisme strict"], levels: ['1ere', 'terminale'], exp: "Debussy explore les timbres, les gammes par tons et les harmonies colorées (Prélude à l'après-midi d'un faune)." },
            { q: "En scénographie, que désigne le « cintre » dans une cage de scène à l'italienne ?", correct: "la partie haute au-dessus de la scène permettant de monter et descendre décors et rideaux grâce aux perches", wrongs: ["le premier rang du balcon", "la billetterie d'entrée", "la fosse d'orchestre"], levels: ['2nde', '1ere', 'terminale'], exp: "Les décors suspendus sont « envoyés aux cintres » pour effectuer des changements rapides." },
            { q: "Quel genre théâtral populaire italien né au XVIe siècle repose sur des personnages masqués types (Arlequin, Pantalon, Colombine) et l'improvisation ?", correct: "la commedia dell'arte", wrongs: ["la tragédie lyrique", "le drame bourgeois", "le vaudeville"], levels: ['2nde', '1ere', 'terminale'], exp: "La commedia dell'arte a profondément influencé Molière et Marivaux." }
        ],

        hlp: [
            // HLP : Humanités, Littérature & Philosophie (1ère & Terminale)
            { q: "Dans le programme de 1ère HLP (« Les pouvoirs de la parole »), quel art antique codifie les techniques pour bien parler et persuader ?", correct: "la rhétorique", wrongs: ["la balistique", "la thermodynamique", "la botanique"], levels: ['1ere', 'terminale'], exp: "Née en Sicile et à Athènes au Ve siècle av. J.-C., la rhétorique est au cœur de la vie démocratique antique." },
            { q: "Dans le dialogue « Gorgias » de Platon, quelle critique principale Socrate adresse-t-il à la rhétorique des sophistes ?", correct: "elle vise la flatterie et la persuasion sans souci de la vérité ni de la justice", wrongs: ["elle est trop silencieuse", "elle utilise trop de mathématiques", "elle interdit les métaphores"], levels: ['1ere', 'terminale'], exp: "Platon oppose la philosophie (recherche du vrai et du bien) à la rhétorique sophistique (simple apparence)." },
            { q: "Dans « Les Essais » (chapitre « Des Cannibales »), quelle critique majeure Michel de Montaigne formule-t-il face à la découverte du Nouveau Monde ?", correct: "il dénonce l'ethnocentrisme européen : « chacun appelle barbarie ce qui n'est pas de son usage »", wrongs: ["il réclame l'esclavage immédiat", "il nie l'existence de l'Amérique", "il affirme la supériorité absolue des guerres de religion"], levels: ['1ere', 'terminale'], exp: "Montaigne adopte un regard critique et relativiste qui fonde l'humanisme moderne." },
            { q: "Quel ouvrage majeur de Jean-Jacques Rousseau (1782) inaugure l'autobiographie moderne avec le projet de « montrer un homme dans toute la vérité de la nature » ?", correct: "Les Confessions", wrongs: ["Candide", "Les Fleurs du mal", "Gargantua"], levels: ['1ere', 'terminale'], exp: "Rousseau y explore la mémoire, la sensibilité et la construction du moi (thème Terminale : La recherche de soi)." },
            { q: "En HLP Terminale (« L'Humanité en question »), quelle notion Hannah Arendt développe-t-elle lors du procès d'Adolf Eichmann (1961) ?", correct: "la banalité du mal (l'absence de pensée critique face aux ordres bureaucratiques)", wrongs: ["la souveraineté divine", "le progrès illimité", "le contrat commercial"], levels: ['terminale'], exp: "Arendt montre comment un fonctionnaire ordinaire peut participer à des crimes de masse en renonçant à penser." },
            { q: "Quel écrivain italien rescapé d'Auschwitz a écrit « Si c'est un homme » (1947) pour témoigner de la déshumanisation concentrationnaire ?", correct: "Primo Levi", wrongs: ["Dante Alighieri", "Nicolas Machiavel", "Italo Calvino"], levels: ['terminale'], exp: "Œuvre centrale du thème HLP « Création, continuités et ruptures » et « Histoire et violence »." },
            { q: "Dans « Les Lettres persanes » (1721), quel procédé Montesquieu utilise-t-il pour critiquer la société française du XVIIIe siècle ?", correct: "le regard étranger naïf (deux voyageurs persans, Usbek et Rica, s'étonnent des coutumes parisiennes)", wrongs: ["le traité de géométrie", "la tragédie en alexandrins", "le dictionnaire médical"], levels: ['1ere', 'terminale'], exp: "Ce décentrement ironique contourne la censure et dévoile l'absurdité de certains préjugés." },
            { q: "En philosophie esthétique (HLP Terminale), selon Emmanuel Kant dans la « Critique de la faculté de juger », le jugement de goût (« ceci est beau ») est :", correct: "désintéressé et prétend à une universalité subjective sans concept", wrongs: ["uniquement lié au prix de l'œuvre", "identique au calcul mathématique", "strictement utile pour manger ou dormir"], levels: ['terminale'], exp: "« Est beau ce qui plaît universellement sans concept », indépendamment de l'intérêt matériel." },
            { q: "Qui a écrit « Le Discours de la servitude volontaire » (vers 1548), s'interrogeant sur la façon dont un peuple entier obéit à un seul tyran ?", correct: "Étienne de La Boétie", wrongs: ["Honoré de Balzac", "Charles Baudelaire", "Albert Camus"], levels: ['1ere', 'terminale'], exp: "L'ami de Montaigne montre que la tyrannie ne tient que par le consentement et l'habitude des sujets." },
            { q: "En littérature et philosophie, que désigne la « sensibilité romantique » au XIXe siècle (Chateaubriand, Musset, Hugo) ?", correct: "l'exaltation du moi, des passions, de la nature miroir de l'âme et de la mélancolie (« mal du siècle »)", wrongs: ["le refus absolu de toute émotion personnelle", "la copie mécanique des règles classiques", "l'apologie de l'industrie lourde"], levels: ['1ere', 'terminale'], exp: "Le romantisme place l'individu, l'imagination et la liberté créatrice au premier plan." },
            { q: "Quel roman dystopique de George Orwell (1949) illustre la manipulation du langage (« novlangue ») par un régime totalitaire ?", correct: "1984", wrongs: ["Le Petit Prince", "Madame Bovary", "Les Misérables"], levels: ['1ere', 'terminale'], exp: "En réduisant le vocabulaire, la « novlangue » vise à rendre la pensée critique littéralement impossible." },
            { q: "Dans le thème HLP « L'humain et ses limites », que désigne le « transhumanisme » ?", correct: "un courant promouvant l'usage des sciences et technologies (IA, génétique, implants) pour augmenter les capacités humaines", wrongs: ["le retour strict à la vie paléolithique", "l'interdiction des bibliothèques", "un mouvement pictural du XVIe siècle"], levels: ['terminale'], exp: "Il soulève d'importants débats éthiques sur la nature humaine, les inégalités et la finitude." },
            { q: "Quelle femme de lettres des Lumières a rédigé en 1791 la « Déclaration des droits de la femme et de la citoyenne » ?", correct: "Olympe de Gouges", wrongs: ["Madame de La Fayette", "Colette", "Marguerite Duras"], levels: ['1ere', 'terminale'], exp: "Elle affirme l'égalité politique et civile des femmes face à la Déclaration de 1789." },
            { q: "Selon Sigmund Freud (HLP Terminale — « Les métamorphoses du moi »), quelle blessure narcissique la psychanalyse inflige-t-elle à l'humanité ?", correct: "« le Moi n'est pas maître dans sa propre maison » (existence de l'inconscient)", wrongs: ["la Terre est plate", "l'homme descend des minéraux", "le langage n'existe pas"], levels: ['terminale'], exp: "Après Copernic (astronomie) et Darwin (biologie), Freud évoque la 3e blessure narcissique (psychologie)." },
            { q: "Dans l'Antiquité, quelle école philosophique (Épictète, Marc Aurèle, Sénèque) enseigne de distinguer ce qui dépend de nous de ce qui n'en dépend pas ?", correct: "le stoïcisme", wrongs: ["le nihilisme", "le positivisme", "le mercantilisme"], levels: ['1ere', 'terminale'], exp: "Le stoïcisme recherche la sérénité (ataraxie) par la maîtrise de ses jugements et l'accord avec la raison." },
            { q: "Dans « Pantagruel » (1532), quelle vision humaniste de l'éducation François Rabelais promeut-il face à la scolastique figée ?", correct: "une éducation complète formant le corps, l'esprit critique, les langues et les sciences (« Science sans conscience n'est que ruine de l'âme »)", wrongs: ["l'apprentissage par cœur sans jamais comprendre", "l'interdiction de lire des auteurs grecs", "l'éducation réservée uniquement à l'escrime"], levels: ['1ere', 'terminale'], exp: "Dans la lettre de Gargantua à son fils Pantagruel, Rabelais célèbre la soif de savoir humaniste associée à la responsabilité morale." },
            { q: "Quel poète français du XIXe siècle a inauguré la modernité poétique avec « Les Fleurs du mal » (1857), tirant la beauté du « spleen » et de la ville ?", correct: "Charles Baudelaire", wrongs: ["Jean de La Fontaine", "Pierre de Ronsard", "Joachim du Bellay"], levels: ['1ere', 'terminale'], exp: "Baudelaire explore les correspondances sensibles et la tension entre Spleen et Idéal." },
            { q: "Quelle œuvre d'Aimé Césaire (1939) est un texte fondateur du mouvement de la « négritude » et de la critique anticoloniale ?", correct: "Cahier d'un retour au pays natal", wrongs: ["Le Rouge et le Noir", "Bel-Ami", "L'Assommoir"], levels: ['1ere', 'terminale'], exp: "Césaire y fait de la parole poétique un outil de dignité, de mémoire et d'émancipation." }
        ],

        dev_bdd: [
            // BTS SIO (SLAM & SISR) & Spé NSI
            { q: "En conception de base de données (méthode Merise), que représente le MCD ?", correct: "le Modèle Conceptuel de Données (entités, associations et cardinalités)", wrongs: ["le Module de Calcul Distribué", "la Mémoire Centrale Directe", "le Mode de Chiffrement de Disque"], levels: ['2nde', '1ere', 'terminale', 'bts1', 'bts2'], exp: "Le MCD se traduit ensuite en MLD (Modèle Logique de Données) puis en MPD (tables SQL)." },
            { q: "Dans une base relationnelle SQL, quel est le rôle d'une clé étrangère (FOREIGN KEY) ?", correct: "référencer la clé primaire d'une autre table et garantir l'intégrité référentielle", wrongs: ["chiffrer les mots de passe", "compresser les images JPEG", "accélérer la carte graphique"], levels: ['2nde', '1ere', 'terminale', 'bts1', 'bts2'], exp: "Une clé étrangère interdit de relier une ligne à un identifiant parent inexistant." },
            { q: "En SQL, quelle commande du LDD (Langage de Définition de Données) permet de créer une nouvelle table ?", correct: "CREATE TABLE", wrongs: ["INSERT INTO", "SELECT FROM", "UPDATE SET"], levels: ['2nde', '1ere', 'terminale', 'bts1', 'bts2'], exp: "LDD : CREATE, ALTER, DROP ; LMD : SELECT, INSERT, UPDATE, DELETE." },
            { q: "Que signifie la propriété ACID d'une transaction en base de données relationnelle ?", correct: "Atomicité, Cohérence, Isolation, Durabilité", wrongs: ["Accès, Cloud, Index, Disque", "Algorithme, Code, Interface, Donnée", "Authentification, Cryptage, IP, DNS"], levels: ['bts1', 'bts2', 'terminale'], exp: "Une transaction s'exécute intégralement (COMMIT) ou pas du tout (ROLLBACK) pour garantir la fiabilité des données." },
            { q: "En modélisation UML, quel diagramme représente les classes, leurs attributs, leurs méthodes et les relations d'héritage/association ?", correct: "le diagramme de classes", wrongs: ["le diagramme de Gantt", "le diagramme de réseau physique", "le diagramme thermique"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Le diagramme de classes est la vue statique centrale d'un projet orienté objet." },
            { q: "Dans une architecture MVC (Modèle-Vue-Contrôleur), quel composant gère l'accès aux données et la logique métier ?", correct: "le Modèle (Model)", wrongs: ["la Vue (View)", "le fichier CSS seul", "le serveur DNS"], levels: ['2nde', '1ere', 'terminale', 'bts1', 'bts2'], exp: "Modèle = données/métier ; Vue = interface utilisateur ; Contrôleur = orchestration des requêtes." },
            { q: "Quel est l'objectif principal des « tests unitaires » automatisés dans un projet logiciel BTS SIO ?", correct: "vérifier isolément le bon fonctionnement de chaque fonction ou méthode et prévenir les régressions", wrongs: ["remplacer le serveur de production", "dessiner la maquette graphique", "supprimer la base de données"], levels: ['2nde', '1ere', 'terminale', 'bts1', 'bts2'], exp: "Des tests unitaires rapides garantissent qu'une modification ne casse pas un comportement existant." },
            { q: "En développement Web / API, quelle est la différence entre une base SQL (PostgreSQL, MySQL) et une base NoSQL orientée documents (MongoDB) ?", correct: "SQL utilise un schéma relationnel strict en tables ; NoSQL document stocke des objets JSON/BSON à schéma flexible", wrongs: ["NoSQL ne peut stocker que des nombres entiers", "SQL ne fonctionne jamais sur Internet", "NoSQL interdit toute recherche"], levels: ['terminale', 'bts1', 'bts2'], exp: "Le choix dépend de la structure des données, du besoin transactionnel ACID et de la montée en charge." },
            { q: "En gestion de projet agile (Scrum), comment appelle-t-on une itération courte (1 à 4 semaines) produisant un incrément logiciel fonctionnel ?", correct: "un Sprint", wrongs: ["un Firewall", "un Driver", "un Compiler"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Scrum organise le travail en Sprints rythmés par le Product Backlog, le Daily Scrum et la rétrospective." },
            { q: "En SQL, à quoi sert un INDEX sur une colonne très recherchée (ex : email) ?", correct: "accélérer considérablement les requêtes de recherche (SELECT ... WHERE) grâce à une structure de recherche rapide (B-Tree)", wrongs: ["supprimer automatiquement les anciennes lignes", "chiffrer la base en AES-256", "convertir la table en PDF"], levels: ['terminale', 'bts1', 'bts2'], exp: "L'index accélère les lectures au prix d'un léger surcoût en stockage et en écriture." },
            { q: "En JavaScript / développement moderne, à quoi sert le mot-clé « async / await » ?", correct: "écrire du code asynchrone (Promesses, appels fetch) de manière lisible et séquentielle sans bloquer l'interface", wrongs: ["arrêter définitivement le navigateur", "compiler du code C++", "supprimer les variables locales"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "await suspend l'exécution de la fonction async jusqu'à la résolution de la Promise." },
            { q: "En sécurité applicative Web (BTS SIO SLAM), quelle faille consiste à injecter du code JavaScript malveillant qui s'exécute dans le navigateur d'une victime ?", correct: "XSS (Cross-Site Scripting)", wrongs: ["RAID 5", "DHCP Spoofing", "Fragmentation IP"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "On prévient les failles XSS en échappant systématiquement toute donnée utilisateur insérée dans le HTML." },
            { q: "Dans une requête SQL, quelle est la différence entre INNER JOIN et LEFT JOIN ?", correct: "INNER JOIN ne renvoie que les lignes ayant une correspondance dans les 2 tables ; LEFT JOIN garde toutes les lignes de la table de gauche", wrongs: ["LEFT JOIN supprime la table de droite", "INNER JOIN ne fonctionne qu'avec 1 table", "les deux renvoient toujours le même résultat"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Avec LEFT JOIN, les colonnes sans correspondance à droite prennent la valeur NULL." },
            { q: "En POO, à quoi sert le « constructeur » d'une classe (ex : __init__ en Python, constructor en JS/PHP) ?", correct: "initialiser les attributs d'un nouvel objet au moment de son instanciation", wrongs: ["détruire toute la base SQL", "envoyer un e-mail automatique", "trier les fichiers sur le disque"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Le constructeur est appelé automatiquement lors de la création d'une instance (new MaClasse())." },
            { q: "En DevOps / CI-CD (BTS SIO), que signifie l'acronyme CI ?", correct: "Continuous Integration (Intégration Continue : compilation et exécution automatique des tests à chaque commit)", wrongs: ["Code Interdit", "Circuit Imprimé", "Copie Manuelle"], levels: ['terminale', 'bts1', 'bts2'], exp: "La CI détecte très tôt les bugs et régressions avant la mise en production (CD)." },
            { q: "À quoi sert un ORM (Object-Relational Mapping, ex : Doctrine, Prisma, Hibernate) ?", correct: "faire correspondre automatiquement les objets du code et les tables de la base de données relationnelle", wrongs: ["remplacer le câble Ethernet", "compresser les vidéos MP4", "gérer les imprimantes réseau"], levels: ['bts1', 'bts2'], exp: "L'ORM simplifie le CRUD et utilise des requêtes paramétrées qui protègent contre les injections SQL." },
            { q: "En normalisation relationnelle (1FN, 2FN, 3FN), quel est le but principal des formes normales ?", correct: "éviter la redondance des données et les anomalies de mise à jour, d'insertion ou de suppression", wrongs: ["dupliquer chaque adresse dans 10 tables", "supprimer toutes les clés primaires", "stocker toute la base dans une seule cellule texte"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Une base bien normalisée (3FN) garantit cohérence, intégrité et maintenabilité." },
            { q: "Que permet la conteneurisation avec Docker dans le déploiement d'applications BTS SIO ?", correct: "empaqueter une application et toutes ses dépendances dans un conteneur portable et reproductible sur n'importe quel serveur", wrongs: ["remplacer le langage HTML", "augmenter la tension du secteur", "supprimer l'authentification des utilisateurs"], levels: ['terminale', 'bts1', 'bts2'], exp: "Docker garantit un environnement identique entre le poste de développement et le serveur de production." }
        ],

        commerce: [
            // BTS MCO : Relation Client, Merchandising & Management d'Unité Commerciale
            { q: "En BTS MCO, que désigne la « zone de chalandise » d'un point de vente ?", correct: "l'aire géographique d'où provient l'essentiel des clients actuels et potentiels du magasin", wrongs: ["l'entrepôt de stockage en arrière-boutique", "le rayon des promotions uniquement", "la salle de pause des vendeurs"], levels: ['2nde', '1ere', 'terminale', 'bts1', 'bts2'], exp: "Elle se découpe en zones primaire, secondaire et tertiaire à l'aide de courbes isochrones (temps de trajet)." },
            { q: "En merchandising (marchandisage), quel niveau de présentation en rayon est le plus vendeur pour les produits à forte marge ?", correct: "le niveau des yeux (et des mains)", wrongs: ["le niveau du sol uniquement", "tout en haut hors d'atteinte", "dans la réserve fermée"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Les clients repèrent d'abord les produits placés à hauteur des yeux et saisissent facilement ceux à hauteur des mains." },
            { q: "Quelle méthode classique structure un entretien de vente conseil en magasin ?", correct: "la méthode des 4C / SBAM + Découverte (SONCAS) + Argumentation (CAP) + Traitement des objections + Conclusion", wrongs: ["forcer l'achat sans écouter le client", "donner le prix puis quitter le rayon", "ignorer toutes les questions du client"], levels: ['2nde', '1ere', 'terminale', 'bts1', 'bts2'], exp: "SBAM = Sourire, Bonjour, Au revoir, Merci ; découverte des besoins puis argumentation ciblée." },
            { q: "Dans la typologie commerciale SONCAS (ou SONCASE), quelles motivations d'achat sont regroupées ?", correct: "Sécurité, Orgueil, Nouveauté, Confort, Argent, Sympathie (+ Écologie)", wrongs: ["Stock, Ordre, Numéro, Caisse, Achat, Sortie", "Salaire, Objectif, Norme, Contrat, Annexe, Stage", "Soleil, Océan, Neige, Climat, Air, Saison"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Identifier le mobile d'achat dominant du client permet de personnaliser l'argumentaire CAP." },
            { q: "Que signifie la méthode d'argumentation commerciale « CAP » ?", correct: "Caractéristique, Avantage, Preuve", wrongs: ["Coût, Achat, Profit", "Client, Accueil, Paiement", "Catalogue, Affiche, Prix"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "On présente une caractéristique technique, l'avantage concret pour le client et une preuve (démonstration, label, avis)." },
            { q: "En gestion d'unité commerciale, qu'est-ce que la « démarque inconnue » ?", correct: "la perte de stock non expliquée (vols internes/externes, erreurs administratives ou de caisse)", wrongs: ["les articles volontairement soldés à −50 %", "les produits périmés enregistrés et jetés", "les échantillons offerts aux clients"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "À distinguer de la démarque connue (casse, péremption, dons enregistrés)." },
            { q: "Que mesure le « NPS » (Net Promoter Score) en relation client ?", correct: "la propension des clients à recommander la marque ou le magasin à leur entourage", wrongs: ["le nombre de palettes livrées par camion", "le salaire brut des conseillers", "le taux de TVA réduit"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "NPS = % Promoteurs (notes 9-10) − % Détracteurs (notes 0-6)." },
            { q: "En merchandising, comment appelle-t-on une extrémité de rayon très visible utilisée pour mettre en avant des promotions ?", correct: "une tête de gondole (TG)", wrongs: ["un fond de réserve", "un quai de déchargement", "un linéaire mort"], levels: ['2nde', '1ere', 'terminale', 'bts1'], exp: "La tête de gondole booste fortement les achats d'impulsion et les mises en avant saisonnières." },
            { q: "Quelle est la différence entre le « cross-selling » (vente croisée) et l'« up-selling » (montée en gamme) ?", correct: "cross-selling = proposer un produit complémentaire ; up-selling = proposer un modèle supérieur plus performant", wrongs: ["cross-selling consiste à refuser la vente", "up-selling baisse toujours le panier moyen", "les deux techniques sont illégales"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Exemples : coque avec un smartphone (cross-selling) ; modèle 256 Go au lieu de 128 Go (up-selling)." },
            { q: "En retail omnicanal, que désigne le comportement « ROPO » (Research Online, Purchase Offline) ?", correct: "le client se renseigne sur Internet puis vient acheter le produit en magasin physique", wrongs: ["le client achète uniquement par courrier postal", "le magasin refuse tout site web", "le produit est livré sans paiement"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Le ROPO (ou web-to-store) souligne l'importance d'un site web bien renseigné pour générer du trafic en boutique." },
            { q: "Dans la gestion de l'assortiment d'un magasin, que désigne la « largeur » de l'assortiment ?", correct: "le nombre de familles de produits (besoins différents) proposées par le point de vente", wrongs: ["la largeur physique en mètres des allées", "le nombre de références au sein d'une seule famille", "le poids des cartons en stock"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Largeur = nombre de familles ; Profondeur = nombre de choix (tailles, marques, modèles) par famille." },
            { q: "Quel indicateur mesure la rapidité avec laquelle un stock est renouvelé sur une période donnée ?", correct: "le coefficient de rotation des stocks", wrongs: ["le taux de transformation", "le panier moyen", "le taux d'absentéisme"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Une forte rotation évite l'immobilisation de trésorerie et le risque d'invendus ou d'obsolescence." },
            { q: "En management d'équipe commerciale (BTS MCO), que signifie un objectif « SMART » ?", correct: "Spécifique, Mesurable, Atteignable, Réaliste, Temporellement défini", wrongs: ["Simple, Manuel, Automatique, Rapide, Total", "Secret, Minimal, Aléatoire, Rare, Tardif", "Saisonnier, Mensuel, Annuel, Régional, Technique"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Fixer des objectifs SMART clarifie les attentes et motive efficacement l'équipe de vente." },
            { q: "Que désigne le « facing » (frontale) en gestion de linéaire ?", correct: "le nombre d'exemplaires d'un même produit visibles directement en façade sur la première rangée d'une étagère", wrongs: ["la vitrine extérieure donnant sur la rue", "le badge nominatif du vendeur", "la caméra de vidéosurveillance"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Un minimum de 2 à 3 facings (environ 30-50 cm) est souvent nécessaire pour être bien perçu par le client." },
            { q: "En relation client, quelle est la différence entre prospection et fidélisation ?", correct: "la prospection vise à conquérir de nouveaux clients ; la fidélisation vise à retenir et développer les clients existants", wrongs: ["la fidélisation consiste à augmenter les prix pour les anciens clients", "la prospection s'adresse uniquement aux fournisseurs", "il est toujours moins cher de conquérir que de fidéliser"], levels: ['2nde', '1ere', 'terminale', 'bts1'], exp: "Fidéliser un client existant coûte généralement 5 à 7 fois moins cher que d'en acquérir un nouveau." },
            { q: "En mercatique, qu'est-ce que le « prix psychologique » (ou prix d'acceptabilité) ?", correct: "le prix jugé acceptable par le plus grand nombre de consommateurs (ni trop cher, ni trop bas pour la qualité perçue)", wrongs: ["un prix fixé arbitrairement par l'État", "le prix minimum égal à zéro", "un prix qui change toutes les secondes"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Il s'estime par enquête auprès d'un échantillon de clients (seuil de qualité minimale et seuil de prix maximal)." },
            { q: "En droit commercial (BTS MCO), qu'est-ce que la garantie légale de conformité dont bénéficie le consommateur sur un bien neuf ?", correct: "une garantie obligatoire de 2 ans permettant réparation, remplacement ou remboursement si le produit présente un défaut", wrongs: ["une assurance payante facultative de 3 mois", "une remise de 10 % sur le prochain achat", "uniquement valable pour les entreprises B2B"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "La garantie légale de conformité (Code de la consommation) protège gratuitement le consommateur pendant 2 ans." },
            { q: "Que signifie le modèle commercial « Click & Collect » ?", correct: "le client commande et paie en ligne puis retire rapidement son achat en point de vente", wrongs: ["le client paie uniquement par chèque postal", "le magasin livre uniquement par avion", "le vendeur démarche en porte-à-porte"], levels: ['2nde', '1ere', 'terminale', 'bts1'], exp: "Le Click & Collect génère du trafic additionnel en magasin et évite les frais de livraison." }
        ],

        comptabilite: [
            // BTS CG : Comptabilité, Fiscalité & Contrôle de Gestion
            { q: "En comptabilité générale française (PCG), quel est le principe fondamental de la « partie double » ?", correct: "toute écriture comptable implique au moins un compte débité et un compte crédité pour un montant total strictement égal", wrongs: ["on enregistre chaque facture deux fois pour doubler le bénéfice", "seules les dépenses en espèces sont comptabilisées", "le débit doit toujours être supérieur au crédit"], levels: ['2nde', '1ere', 'terminale', 'bts1', 'bts2'], exp: "Pour chaque opération : Total Débit = Total Crédit, garantissant l'équilibre permanent de la balance et du bilan." },
            { q: "Dans le Plan Comptable Général (PCG), à quoi correspondent les comptes de classe 6 et de classe 7 ?", correct: "Classe 6 = Charges (dépenses/achats) ; Classe 7 = Produits (ventes/recettes)", wrongs: ["Classe 6 = Immobilisations ; Classe 7 = Capital social", "Classe 6 = Clients ; Classe 7 = Banques", "Classe 6 = Impôts uniquement ; Classe 7 = Salaires"], levels: ['2nde', '1ere', 'terminale', 'bts1', 'bts2'], exp: "Classes 1 à 5 = comptes de bilan ; Classes 6 et 7 = comptes de gestion (compte de résultat)." },
            { q: "Dans le bilan comptable, quelle est la relation d'équilibre permanente entre l'Actif et le Passif ?", correct: "Total Actif = Total Passif", wrongs: ["Total Actif = 2 × Total Passif", "Total Actif − Total Passif = Chiffre d'affaires", "Total Passif est toujours égal à zéro"], levels: ['2nde', '1ere', 'terminale', 'bts1', 'bts2'], exp: "L'Actif (emplois) est financé intégralement par le Passif (ressources : capitaux propres + dettes)." },
            { q: "Dans le Plan Comptable Général, quels numéros identifient respectivement le compte « Clients » et le compte « Fournisseurs » ?", correct: "411 (Clients) et 401 (Fournisseurs)", wrongs: ["512 et 530", "101 et 164", "707 et 607"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Classe 4 = comptes de tiers : 401 Fournisseurs, 411 Clients, 445 État TVA." },
            { q: "Quel est le numéro de compte du PCG utilisé pour enregistrer les opérations sur le compte bancaire de l'entreprise ?", correct: "512 (Banques)", wrongs: ["401 (Fournisseurs)", "607 (Achats de marchandises)", "218 (Matériel)"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Classe 5 = comptes financiers : 512 Banques, 530 Caisse." },
            { q: "En comptabilité française, que désigne la « classe 2 » du Plan Comptable Général ?", correct: "les comptes d'immobilisations (biens durables destinés à rester dans l'entreprise plus d'un an)", wrongs: ["les ventes de marchandises", "les dettes sociales", "les stocks de matières premières"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Classe 2 : immobilisations incorporelles (20), corporelles (21 : terrains, matériel) et financières (26-27)." },
            { q: "En analyse financière (BTS CG), que représente l'EBE (Excédent Brut d'Exploitation) dans les Soldes Intermédiaires de Gestion ?", correct: "la performance économique pure de l'exploitation avant dotations aux amortissements, charges financières et impôts", wrongs: ["le montant de la caisse en pièces", "le total des emprunts bancaires", "le montant total de la TVA déductible"], levels: ['terminale', 'bts1', 'bts2'], exp: "EBE = Valeur Ajoutée + Subventions d'exploitation − Impôts & taxes − Charges de personnel." },
            { q: "En fiscalité française, quel est le taux normal de TVA applicable par défaut à la majorité des biens et services ?", correct: "20 %", wrongs: ["5,5 %", "10 %", "33 %"], levels: ['2nde', '1ere', 'terminale', 'bts1', 'bts2'], exp: "En France métropolitaine : taux normal 20 %, intermédiaire 10 %, réduit 5,5 %, particulier 2,1 %." },
            { q: "Qu'est-ce qu'une « provision pour risques et charges » ou une « dépréciation » en travaux d'inventaire (principe de prudence) ?", correct: "la constatation comptable d'une perte probable ou d'une baisse de valeur non définitive (ex : créance douteuse)", wrongs: ["un bonus de chiffre d'affaires garanti", "une vente payée en avance", "un remboursement d'emprunt"], levels: ['terminale', 'bts1', 'bts2'], exp: "Le principe de prudence impose d'enregistrer les pertes probables dès qu'elles sont connues, mais jamais les gains latents." },
            { q: "En contrôle de gestion (méthode des coûts complets), quelle est la différence entre charges directes et charges indirectes ?", correct: "les charges directes s'affectent sans ambiguïté à un produit ; les charges indirectes nécessitent une clé de répartition (centres d'analyse)", wrongs: ["les charges indirectes ne sont jamais payées", "les charges directes concernent uniquement l'électricité générale", "les deux sont exclues du coût de revient"], levels: ['terminale', 'bts1', 'bts2'], exp: "Matières premières = directes ; loyer de l'usine ou administration = indirectes." },
            { q: "Que permet de vérifier l'état de « rapprochement bancaire » ?", correct: "la concordance entre le compte 512 (Banque) tenu par l'entreprise et le relevé envoyé par la banque", wrongs: ["le niveau de stock de l'entrepôt", "la conformité RGPD du site web", "le nombre de congés payés"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Il explique les décalages de dates (chèques non encore encaissés, frais bancaires non comptabilisés)." },
            { q: "Qu'est-ce que la CAF (Capacité d'Autofinancement) d'une entreprise ?", correct: "le flux potentiel de trésorerie dégagé par l'activité qui permet d'investir, rembourser les dettes ou verser des dividendes", wrongs: ["uniquement la Caisse d'Allocations Familiales", "le total des factures clients impayées", "le coût d'achat des fournitures de bureau"], levels: ['terminale', 'bts1', 'bts2'], exp: "La CAF se calcule soit à partir de l'EBE (méthode soustractive), soit du Résultat net (méthode additive)." },
            { q: "Sur une facture commerciale, dans quel ordre calcule-t-on successivement les réductions commerciales (remise, rabais) et l'escompte financier ?", correct: "d'abord les réductions commerciales (Net commercial), puis l'escompte (Net financier), puis la TVA", wrongs: ["d'abord la TVA puis les remises", "on additionne simplement tous les pourcentages", "l'escompte s'applique après le TTC"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Les réductions s'appliquent en cascade : Brut → Net commercial → Net financier → + TVA = Net à payer TTC." },
            { q: "Quel document comptable obligatoire enregistre chronologiquement, jour par jour, toutes les opérations de l'entreprise ?", correct: "le livre-journal", wrongs: ["la brochure marketing", "le cahier de présence", "le catalogue fournisseurs"], levels: ['2nde', '1ere', 'terminale', 'bts1', 'bts2'], exp: "Le livre-journal et le grand-livre (classement par compte) sont les piliers de la tenue comptable." },
            { q: "En comptabilité analytique, comment calcule-t-on la « marge sur coût variable » (MCV) ?", correct: "MCV = Chiffre d'affaires − Coûts variables", wrongs: ["MCV = Chiffre d'affaires − Coûts fixes", "MCV = Coûts fixes + Coûts variables", "MCV = TVA collectée − TVA déductible"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "La MCV doit couvrir les charges fixes ; si MCV > Charges fixes, l'entreprise est rentable." },
            { q: "En gestion de la paie (BTS CG), quelle est la différence entre le salaire brut et le salaire net à payer avant impôt ?", correct: "Salaire net = Salaire brut − Cotisations sociales salariales", wrongs: ["Salaire net = Salaire brut + Cotisations patronales", "Salaire brut est toujours inférieur au salaire net", "Salaire net = Salaire brut × 1,20"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Les cotisations salariales (retraite, CSG/CRDS, prévoyance) sont précomptées sur le brut." },
            { q: "Quelle est la principale différence entre un « avoir » (facture d'avoir) et une facture de « doit » ?", correct: "la facture de doit constate la créance du vendeur ; la facture d'avoir constate une somme due au client (retour, rabais après coup)", wrongs: ["l'avoir double le prix initial", "la facture de doit n'est jamais comptabilisée", "l'avoir est interdit en France"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "L'avoir vient en diminution de la facture initiale (retour de marchandise, erreur de prix, RRR accordé)." },
            { q: "En comptabilité de clôture, quel principe exige de rattacher à un exercice uniquement les charges et produits qui le concernent ?", correct: "le principe d'indépendance des exercices", wrongs: ["le principe d'opacité financière", "le principe de libre estimation", "le principe de double facturation"], levels: ['terminale', 'bts1', 'bts2'], exp: "On utilise pour cela les comptes de régularisation (CCA, PCA, FNP, FAE) en fin d'exercice." }
        ],

        electrotech: [
            // Bac Pro MELEC : Électrotechnique, Installations & Énergie
            { q: "En France, quelle norme régit la conception, la réalisation et la sécurité des installations électriques basse tension dans les bâtiments ?", correct: "la norme NF C 15-100", wrongs: ["la norme ISO 9001", "le protocole IEEE 802.11", "la norme NF C 10-000"], levels: ['2nde', '1ere', 'terminale', 'bts1', 'bts2'], exp: "La NF C 15-100 fixe les calibres des disjoncteurs, sections de câbles, protections différentielles et volumes de salle de bain." },
            { q: "Quel est le rôle vital d'un interrupteur différentiel haute sensibilité 30 mA dans un tableau électrique domestique ?", correct: "protéger les personnes contre les risques d'électrocution en coupant le courant dès qu'une fuite à la terre dépasse 30 mA", wrongs: ["augmenter la tension du réseau à 400 V", "mesurer la consommation en kWh", "remplacer la prise de terre"], levels: ['2nde', '1ere', 'terminale', 'bts1', 'bts2'], exp: "Il compare le courant entrant (phase) et sortant (neutre) et déclenche instantanément en cas de défaut d'isolement." },
            { q: "Selon le code couleur normalisé des conducteurs électriques (NF C 15-100), quelles couleurs sont STRICTEMENT réservées au Neutre et à la Terre (PE) ?", correct: "Bleu clair pour le Neutre et Vert/Jaune pour la Terre (PE)", wrongs: ["Rouge pour la Terre et Noir pour le Neutre", "Marron pour le Neutre et Bleu pour la Phase", "Blanc pour la Terre et Gris pour le Neutre"], levels: ['2nde', '1ere', 'terminale', 'bts1'], exp: "Bleu = Neutre, Vert/Jaune = conducteur de protection (Terre), Rouge/Marron/Noir = Phase." },
            { q: "En sécurité électrique (MELEC), quelles sont les étapes clés d'une « consignation électrique » avant travaux hors tension ?", correct: "Séparation, Condamnation (cadenas), Identification, Vérification d'Absence de Tension (VAT), Mise à la terre/court-circuit si requis", wrongs: ["Couper la lumière et toucher les fils à mains nues", "Mettre des gants en laine sans couper le disjoncteur", "Débrancher uniquement le téléviseur"], levels: ['2nde', '1ere', 'terminale', 'bts1', 'bts2'], exp: "La VAT (Vérification d'Absence de Tension) se fait avec un vérificateur normé testé juste avant et juste après." },
            { q: "Sur un réseau triphasé européen standard 230 V / 400 V, quelle est la relation entre tension composée U (entre phases) et tension simple V (phase-neutre) ?", correct: "U = V × √3 (soit 230 × 1,732 ≈ 400 V)", wrongs: ["U = V × 3", "U = V / 2", "U = V + 100"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "En triphasé équilibré 50 Hz : tension simple V = 230 V, tension composée U = 400 V." },
            { q: "En installation domestique (NF C 15-100), quelle section de câble cuivre et quel calibre max de disjoncteur protègent un circuit d'éclairage standard ?", correct: "1,5 mm² protégé par un disjoncteur de 16 A maximum (souvent 10 A)", wrongs: ["6 mm² avec 40 A", "0,5 mm² avec 32 A", "10 mm² avec 63 A"], levels: ['2nde', '1ere', 'terminale', 'bts1'], exp: "Éclairage : 1,5 mm² (max 16 A) ; prises courantes : 1,5 mm² (16 A) ou 2,5 mm² (20 A) ; plaques cuisson : 6 mm² (32 A)." },
            { q: "Quel est le rôle d'un disjoncteur magnétothermique sur un départ électrique ?", correct: "protéger la ligne et les câbles contre les surcharges (thermique) et les courts-circuits (magnétique)", wrongs: ["transformer du courant continu en alternatif", "produire de la chaleur en hiver", "mesurer la vitesse d'un moteur"], levels: ['2nde', '1ere', 'terminale', 'bts1', 'bts2'], exp: "Le bilame thermique déclenche sur surcharge prolongée ; la bobine magnétique déclenche instantanément sur court-circuit." },
            { q: "Dans un moteur asynchrone triphasé, comment inverse-t-on simplement le sens de rotation ?", correct: "en inversant deux des trois phases d'alimentation (ex : L1 et L2)", wrongs: ["en inversant les trois phases simultanément", "en débranchant le fil de terre", "en doublant la section du câble"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Permuter deux phases inverse le sens du champ magnétique tournant dans le stator." },
            { q: "En électrotechnique, que signifie le facteur de puissance cos φ d'une installation en courant alternatif ?", correct: "le rapport entre la puissance active P (en W) et la puissance apparente S (en VA) : cos φ = P / S", wrongs: ["la température du transformateur", "le prix du kilowattheure", "la longueur du câble en mètres"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Un cos φ proche de 1 (grâce à des batteries de condensateurs) évite le surdimensionnement des câbles et pénalités réactives." },
            { q: "Quelles sont les deux configurations possibles de couplage des enroulements d'un moteur triphasé sur sa plaque à bornes ?", correct: "le couplage Étoile (Y) et le couplage Triangle (Δ)", wrongs: ["le couplage Carré et le couplage Ovale", "le couplage Série-LED et Parallel-USB", "le couplage Vertical et Oblique"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Le choix Étoile ou Triangle dépend de la tension du réseau et des tensions indiquées sur la plaque signalétique du moteur." },
            { q: "À quoi sert un « contacteur de puissance » associé à un relais thermique dans une armoire industrielle ?", correct: "commander à distance la mise en marche/arrêt d'un moteur (via une bobine basse tension) tout en le protégeant des surcharges", wrongs: ["remplacer le câble d'alimentation", "mesurer le pH de l'eau", "connecter un écran HDMI"], levels: ['2nde', '1ere', 'terminale', 'bts1'], exp: "Le circuit de commande (ex : 24 V) actionne la bobine du contacteur qui ferme les contacts de puissance (400 V)." },
            { q: "Dans la distribution publique en France (logements), quel régime de neutre (schéma de liaison à la terre) est utilisé ?", correct: "le régime TT (Neutre du transformateur à la Terre, Masses de l'installation à la Terre)", wrongs: ["le régime IT médical", "le régime sans terre", "le régime haute fréquence"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "En régime TT, le dispositif différentiel (DDR) est obligatoire pour couper dès le premier défaut d'isolement." },
            { q: "Que signifie l'indice de protection « IP65 » inscrit sur un boîtier électrique étanche ?", correct: "6 = totalement étanche aux poussières ; 5 = protégé contre les jets d'eau de toutes directions", wrongs: ["supporte 65 volts maximum", "pèse exactement 65 grammes", "garanti 65 ans"], levels: ['2nde', '1ere', 'terminale', 'bts1'], exp: "1er chiffre (0-6) = protection contre corps solides/poussières ; 2e chiffre (0-9) = protection contre liquides/eau." },
            { q: "En domotique et gestion technique du bâtiment (MELEC), quel bus filaire standard européen pilote éclairage, chauffage et volets ?", correct: "KNX", wrongs: ["VGA", "PS/2", "POP3"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "KNX est le standard ouvert international de l'automatisation des bâtiments (GTB/GTC)." },
            { q: "Quel est le rôle d'un « variateur de vitesse » (variateur de fréquence) sur un moteur asynchrone triphasé ?", correct: "faire varier la fréquence et la tension d'alimentation pour piloter finement la vitesse de rotation et économiser l'énergie", wrongs: ["bloquer le rotor mécaniquement", "augmenter la résistance de la terre", "remplacer le disjoncteur général"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "La vitesse de synchronisme vaut n_s = f / p : moduler la fréquence f adapte précisément la vitesse du moteur." },
            { q: "À quoi sert un « parafoudre » installé dans un tableau électrique (TGBT) ?", correct: "écouler vers la terre les surtensions transitoires dues à la foudre ou aux manœuvres réseau pour protéger les appareils", wrongs: ["attirer la foudre sur la maison", "produire de l'électricité solaire", "couper le chauffage la nuit"], levels: ['2nde', '1ere', 'terminale', 'bts1'], exp: "Le parafoudre est obligatoire dans certaines zones à fort niveau kéraunique (orages fréquents)." },
            { q: "Quelle est la formule de la puissance active P en régime triphasé équilibré ?", correct: "P = √3 × U × I × cos φ", wrongs: ["P = U + I", "P = U / (I × √3)", "P = 3 × R × U"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Avec U la tension composée entre phases (400 V), I le courant de ligne et cos φ le facteur de puissance." },
            { q: "En sécurité électrique domestique (salle d'eau, NF C 15-100), que désigne le « volume 0 » ?", correct: "l'intérieur même de la baignoire ou du receveur de douche (aucun appareil 230 V autorisé)", wrongs: ["le couloir devant la porte", "le grenier au-dessus de la salle de bain", "la zone située à 3 mètres de la douche"], levels: ['2nde', '1ere', 'terminale', 'bts1'], exp: "Dans le volume 0, seuls des équipements TBTS 12 V max IPX7 conçus pour immersion sont admis." }
        ],

        biopathologie: [
            // ST2S, Bac Pro ASSP, STL & Spé Sciences : Biologie & Physiopathologie Humaines (BPH) et Soins
            { q: "En anatomie cardiovasculaire (BPH), quelle cavité du cœur éjecte le sang oxygéné dans l'artère aorte vers tout l'organisme ?", correct: "le ventricule gauche", wrongs: ["l'oreillette droite", "le ventricule droit", "la veine cave inférieure"], levels: ['2nde', '1ere', 'terminale', 'bts1', 'bts2'], exp: "Le ventricule gauche, à la paroi myocardique épaisse, propulse le sang oxygéné dans la grande circulation." },
            { q: "En imagerie médicale, quelle technique utilise un champ magnétique puissant et des ondes radio sans aucun rayonnement ionisant (rayons X) ?", correct: "l'IRM (Imagerie par Résonance Magnétique)", wrongs: ["la tomodensitométrie (scanner)", "la radiographie pulmonaire", "la scintigraphie osseuse"], levels: ['2nde', '1ere', 'terminale', 'bts1', 'bts2'], exp: "L'IRM et l'échographie sont non irradiantes, contrairement à la radiographie et au scanner (rayons X)." },
            { q: "En terminologie médicale, que signifie le suffixe « -ite » (ex : bronchite, gastrite, appendicite) ?", correct: "une inflammation de l'organe ou du tissu", wrongs: ["une ablation chirurgicale", "un examen endoscopique", "une baisse de la tension"], levels: ['2nde', '1ere', 'terminale', 'bts1', 'bts2'], exp: "-ite = inflammation ; -ectomie = ablation ; -scopie = examen visuel ; -algie = douleur." },
            { q: "Où s'effectuent les échanges gazeux respiratoires (passage d'O₂ vers le sang et de CO₂ vers l'air) dans les poumons ?", correct: "au niveau des alvéoles pulmonaires", wrongs: ["dans la trachée uniquement", "dans le larynx", "dans le diaphragme"], levels: ['2nde', '1ere', 'terminale', 'bts1', 'bts2'], exp: "La paroi alvéolo-capillaire très fine et vaste (~100 m²) favorise la diffusion passive des gaz." },
            { q: "Quelle pathologie endocrinienne se caractérise par une hyperglycémie chronique due à une résistance des cellules à l'insuline ?", correct: "le diabète de type 2", wrongs: ["le diabète de type 1 auto-immun", "l'hypothyroïdie", "l'anémie ferriprive"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Le diabète de type 2 associe insulinorésistance et déficit progressif de sécrétion d'insuline." },
            { q: "Quel examen d'exploration fonctionnelle enregistre l'activité électrique du cœur à l'aide d'électrodes cutanées ?", correct: "l'électrocardiogramme (ECG)", wrongs: ["l'électroencéphalogramme (EEG)", "la fibroscopie", "la spirométrie"], levels: ['2nde', '1ere', 'terminale', 'bts1', 'bts2'], exp: "L'ECG trace l'onde P (dépolarisation auriculaire), le complexe QRS (ventriculaire) et l'onde T." },
            { q: "En physiopathologie vasculaire, qu'est-ce que l'« athérosclérose » ?", correct: "le dépôt d'une plaque lipidique (athérome) dans la paroi des artères pouvant provoquer une sténose ou une thrombose", wrongs: ["une dilatation normale des bronches", "une infection virale de la peau", "une carence en calcium osseux"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "La rupture d'une plaque d'athérome dans une artère coronaire provoque l'infarctus du myocarde." },
            { q: "Dans le tube digestif, quel est le rôle des enzymes digestives (amylase, pepsine, lipase) ?", correct: "catalyser l'hydrolyse des macromolécules alimentaires en nutriments simples absorbables", wrongs: ["transporter l'oxygène dans les artères", "contracter les muscles squelettiques", "filtrer l'urine dans la vessie"], levels: ['2nde', '1ere', 'terminale', 'bts1'], exp: "Glucides → glucose ; protéines → acides aminés ; lipides → acides gras et glycérol." },
            { q: "Dans le rein, quelle est l'unité fonctionnelle microscopique qui filtre le sang pour former l'urine primitive ?", correct: "le néphron (glomérule + tubule rénal)", wrongs: ["le neurone", "le lobule hépatique", "le sarcomère"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Chaque rein humain contient environ un million de néphrons assurant filtration et réabsorption." },
            { q: "En soins et accompagnement (ASSP / ST2S), qu'est-ce qu'une « escarre » chez un patient alité ?", correct: "une lésion cutanée d'origine ischémique liée à une compression prolongée des tissus mous contre un plan osseux", wrongs: ["une allergie saisonnière au pollen", "une entorse de la cheville", "une fracture ouverte"], levels: ['2nde', '1ere', 'terminale', 'bts1', 'bts2'], exp: "On prévient les escarres par les changements de position toutes les 2-3 h, un matelas anti-escarre et l'effleurage." },
            { q: "En immunologie (BPH Terminale), quelles cellules immunitaires sont la cible principale du virus du VIH ?", correct: "les lymphocytes T4 (CD4+)", wrongs: ["les globules rouges (hématies)", "les plaquettes sanguines", "les ostéoblastes"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Les LT4 sont le pivot de la réponse immunitaire adaptative ; leur chute entraîne le stade SIDA." },
            { q: "En terminologie médicale, que désigne une « hémiplégie » ?", correct: "une paralysie complète ou partielle d'une moitié (droite ou gauche) du corps, souvent après un AVC", wrongs: ["une paralysie uniquement des deux jambes", "une douleur à l'estomac", "une perte de l'audition"], levels: ['2nde', '1ere', 'terminale', 'bts1'], exp: "Hémi = moitié, -plégie = paralysie (à distinguer de la paraplégie : membres inférieurs)." },
            { q: "Quelle protéine contenue dans les hématies (globules rouges) fixe et transporte le dioxygène dans le sang ?", correct: "l'hémoglobine", wrongs: ["la kératine", "le collagène", "la fibrine"], levels: ['2nde', '1ere', 'terminale', 'bts1'], exp: "Chaque molécule d'hémoglobine contient 4 atomes de fer (Fe²⁺) capables de fixer 4 molécules d'O₂." },
            { q: "Comment définit-on une « infection nosocomiale » (infection associée aux soins) ?", correct: "une infection contractée dans un établissement de santé, absente à l'admission (apparaissant après ≥ 48 h)", wrongs: ["une maladie héréditaire présente dès la naissance", "un rhume attrapé à domicile", "une fracture sportive"], levels: ['2nde', '1ere', 'terminale', 'bts1', 'bts2'], exp: "L'hygiène des mains par friction hydro-alcoolique (SHA) est la mesure clé de prévention." },
            { q: "Quelle est la formule de l'Indice de Masse Corporelle (IMC) utilisé en nutrition clinique ?", correct: "IMC = Masse (en kg) / Taille² (en m²)", wrongs: ["IMC = Taille (en cm) − Masse (en kg)", "IMC = Masse × Taille", "IMC = Masse² / Taille"], levels: ['2nde', '1ere', 'terminale', 'bts1', 'bts2'], exp: "Chez l'adulte, une corpulence normale correspond à un IMC compris entre 18,5 et 25 kg/m²." },
            { q: "En ergonomie des soins (ASSP), quelle règle posturale protège la colonne vertébrale lors de la manutention d'une personne ?", correct: "garder le dos droit, fléchir les genoux, se placer au plus près et utiliser la poussée des cuisses", wrongs: ["garder les jambes raides et courber le dos en torsion", "soulever à bout de bras loin du corps", "tirer brusquement par les poignets"], levels: ['2nde', '1ere', 'terminale', 'bts1'], exp: "La méthode PRAP2S préserve les disques intervertébraux et sollicite l'autonomie résiduelle du patient." },
            { q: "Quel organe produit la bile (stockée ensuite dans la vésicule biliaire) pour émulsionner les lipides ?", correct: "le foie", wrongs: ["la rate", "l'appendice", "le poumon"], levels: ['2nde', '1ere', 'terminale', 'bts1'], exp: "Le foie assure aussi la régulation de la glycémie (glycogénogenèse) et la détoxification." },
            { q: "En génétique médicale, comment appelle-t-on une maladie liée à la présence de 3 exemplaires du chromosome 21 ?", correct: "la trisomie 21 (syndrome de Down)", wrongs: ["la mucoviscidose", "la drépanocytose", "l'hémophilie A"], levels: ['2nde', '1ere', 'terminale', 'bts1'], exp: "Il s'agit d'une anomalie chromosomique de nombre (47 chromosomes au caryotype au lieu de 46)." }
        ],

        spcl: [
            // STL, Spé Sciences, ST2S, STAV & STI2D : Sciences Physiques et Chimiques en Laboratoire (SPCL)
            { q: "En chimie analytique (SPCL), comment repère-t-on le volume à l'équivalence V_E lors d'un titrage pH-métrique ?", correct: "au point d'inflexion du saut de pH (maximum de la courbe dérivée dpH/dV)", wrongs: ["au tout premier millilitre versé", "lorsque le pH vaut toujours 0", "quand la température atteint 100 °C"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "La méthode des tangentes parallèles ou le pic de la dérivée dpH/dV donne précisément V_E." },
            { q: "À quoi sert une « chromatographie sur couche mince » (CCM) au laboratoire de chimie ?", correct: "séparer et identifier les espèces chimiques d'un mélange par comparaison avec des témoins", wrongs: ["mesurer la tension électrique d'une pile", "peser un solide au milligramme près", "chauffer un liquide à 200 °C"], levels: ['2nde', '1ere', 'terminale', 'bts1', 'bts2'], exp: "Les espèces migrent par capillarité selon leur affinité entre la phase fixe (silice) et l'éluant." },
            { q: "Lors d'une extraction liquide-liquide dans une ampoule à décanter, où se place la phase la moins dense ?", correct: "au-dessus (phase supérieure)", wrongs: ["en dessous (phase inférieure)", "au milieu sous forme solide", "dans le bouchon"], levels: ['2nde', '1ere', 'terminale', 'bts1', 'bts2'], exp: "Le liquide de plus faible densité flotte toujours au-dessus du liquide le plus dense." },
            { q: "En optique géométrique (SPCL), où se forme l'image d'un objet situé à l'infini à travers une lentille convergente ?", correct: "dans le plan focal image (à la distance focale f' du centre optique)", wrongs: ["exactement sur la lentille", "à une distance infinie", "devant l'objet"], levels: ['2nde', '1ere', 'terminale', 'bts1', 'bts2'], exp: "Les rayons incidents parallèles à l'axe optique convergent au foyer principal image F'." },
            { q: "En spectrophotométrie UV-Visible, à quelle longueur d'onde règle-t-on l'appareil pour doser une espèce colorée avec un maximum de sensibilité ?", correct: "à la longueur d'onde du maximum d'absorption λ_max", wrongs: ["à la longueur d'onde où l'absorbance est nulle", "toujours à 1000 nm", "à la couleur de la solution elle-même"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "À λ_max (couleur complémentaire de la couleur perçue), la sensibilité du dosage Beer-Lambert est maximale." },
            { q: "En synthèse organique (SPCL), quel dispositif accélère considérablement la filtration d'un solide sous pression réduite ?", correct: "la filtration sous vide sur entonnoir Büchner", wrongs: ["la décantation à l'air libre", "l'évaporation lente", "le bain-marie"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "La trompe à eau ou pompe à vide aspire le filtrat dans la fiole à vide pour isoler et sécher les cristaux." },
            { q: "Comment calcule-t-on le rendement η d'une synthèse chimique au laboratoire ?", correct: "η = (quantité de produit réellement obtenue / quantité maximale théorique) × 100", wrongs: ["η = masse des réactifs × 100", "η = volume de solvant / température", "η = pH × concentration"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Le rendement η est compris entre 0 % et 100 % (pertes lors des transferts, réactions incomplètes)." },
            { q: "En métrologie de laboratoire (SPCL), quelle est la différence entre la « fidélité » et la « justesse » d'un instrument de mesure ?", correct: "la fidélité traduit la faible dispersion des mesures répétées ; la justesse traduit la proximité de la moyenne avec la valeur vraie", wrongs: ["les deux termes désignent le prix de l'appareil", "la justesse mesure uniquement la température", "la fidélité ne s'applique qu'aux chronomètres"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Fidélité + Justesse = Exactitude de la mesure." },
            { q: "Quel appareil optique de laboratoire permet de déterminer la pureté ou la concentration en sucre (degré Brix) d'une solution en mesurant son indice de réfraction ?", correct: "un réfractomètre", wrongs: ["un manomètre", "un baromètre", "un ohmmètre"], levels: ['2nde', '1ere', 'terminale', 'bts1', 'bts2'], exp: "Le réfractomètre d'Abbe exploite l'angle limite de réfraction (loi de Snell-Descartes)." },
            { q: "Lors d'un titrage conductimétrique, pourquoi trace-t-on la conductivité σ en fonction du volume de titrant versé ?", correct: "la rupture de pente entre deux segments de droite indique le volume à l'équivalence V_E", wrongs: ["la conductivité reste toujours nulle", "la courbe forme un cercle parfait", "pour mesurer la masse du bécher"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Le remplacement d'ions très conducteurs (H₃O⁺ ou HO⁻) modifie brusquement la pente à l'équivalence." },
            { q: "Quelle technique de purification permet de séparer deux liquides miscibles ayant des températures d'ébullition différentes ?", correct: "la distillation fractionnée", wrongs: ["la filtration sur papier", "la centrifugation simple", "la pesée directe"], levels: ['2nde', '1ere', 'terminale', 'bts1', 'bts2'], exp: "Le composé le plus volatil (température d'ébullition la plus basse) passe en tête de colonne de Vigreux." },
            { q: "En sécurité chimique au laboratoire (règlement CLP/SGH), que signifie le pictogramme représentant une flamme au-dessus d'un cercle ?", correct: "produit comburant (qui peut provoquer ou aggraver un incendie)", wrongs: ["produit radioactif", "produit écologique biodégradable", "produit sous haute pression froide"], levels: ['2nde', '1ere', 'terminale', 'bts1', 'bts2'], exp: "Flamme simple = inflammable ; flamme sur un cercle = comburant (oxydant puissant)." },
            { q: "Pourquoi ajoute-t-on quelques grains de pierre ponce au fond du ballon lors d'un chauffage à reflux ou d'une distillation ?", correct: "pour régulariser l'ébullition et éviter les soubresauts brusques du liquide", wrongs: ["pour colorer la solution en bleu", "pour abaisser le pH à 1", "pour dissoudre le verre"], levels: ['2nde', '1ere', 'terminale', 'bts1'], exp: "Les pores de la pierre ponce servent de sites de nucléation pour les bulles de vapeur." },
            { q: "En spectroscopie infrarouge (IR) d'une molécule organique, que permet d'identifier la position des bandes d'absorption (en cm⁻¹) ?", correct: "les groupes caractéristiques (liaisons O-H, C=O, C-H...) présents dans la molécule", wrongs: ["la masse totale de l'échantillon", "la couleur visible à l'œil nu", "la pression atmosphérique"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Exemples : bande fine intense vers 1700 cm⁻¹ pour C=O ; bande large vers 3200-3600 cm⁻¹ pour O-H lié." },
            { q: "Quelle verrerie de laboratoire utilise-t-on pour prélever avec une grande précision un volume fixe (ex : 10,0 mL) d'une solution mère ?", correct: "une pipette jaugée munie d'une propipette", wrongs: ["un bécher gradué", "un erlenmeyer", "un tube à essai"], levels: ['2nde', '1ere', 'terminale', 'bts1', 'bts2'], exp: "Pipette jaugée pour prélever ; fiole jaugée pour ajuster le volume final ; burette graduée pour titrer." },
            { q: "En physique des ondes (SPCL), quel phénomène prouve le caractère ondulatoire de la lumière lorsqu'un faisceau laser traverse une fente très fine ?", correct: "la diffraction de la lumière", wrongs: ["la réflexion totale", "la convection thermique", "l'électrolyse"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "L'écart angulaire de diffraction vaut θ = λ / a (d'autant plus grand que la fente a est étroite)." },
            { q: "Lors de la préparation d'une solution d'acide fort concentré, quelle règle de sécurité fondamentale faut-il toujours respecter ?", correct: "verser lentement l'acide dans l'eau (« jamais d'eau dans l'acide ») pour éviter les projections exothermiques", wrongs: ["verser l'eau d'un coup dans l'acide pur", "chauffer l'acide au bec Bunsen fermé", "pipeter à la bouche sans gants"], levels: ['2nde', '1ere', 'terminale', 'bts1', 'bts2'], exp: "La dilution d'un acide concentré étant très exothermique, on verse toujours l'acide dans un grand volume d'eau." },
            { q: "Comment détermine-t-on la température de fusion d'un solide organique purifié au laboratoire pour contrôler sa pureté ?", correct: "à l'aide d'un banc Kofler (ou appareil à point de fusion)", wrongs: ["avec un pH-mètre", "avec un luxmètre", "avec une ampoule à décanter"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Un solide pur fond à une température nette qui correspond à la valeur tabulée." }
        ],

        rh_comm: [
            // STMG (Spécialité RHC), BTS MCO, BTS CG, STHR & BTS SIO : Ressources Humaines & Communication
            { q: "En gestion des ressources humaines (RHC), quelle est la différence entre le recrutement interne et le recrutement externe ?", correct: "l'interne promeut ou mute un salarié déjà présent ; l'externe embauche un nouveau candidat sur le marché du travail", wrongs: ["l'interne est interdit par le Code du travail", "l'externe ne nécessite aucun contrat", "les deux sont réservés aux stagiaires"], levels: ['2nde', '1ere', 'terminale', 'bts1', 'bts2'], exp: "Le recrutement interne réduit les coûts d'intégration et valorise la carrière des salariés." },
            { q: "Selon la théorie bi-factorielle de Frederick Herzberg, quels facteurs génèrent réellement de la motivation durable au travail ?", correct: "les facteurs moteurs intrinsèques (intérêt du travail, autonomie, responsabilités, reconnaissance)", wrongs: ["uniquement la surveillance stricte", "la suppression des pauses", "l'isolement des salariés"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Herzberg distingue les facteurs d'hygiène (qui évitent l'insatisfaction) et les facteurs moteurs (qui motivent)." },
            { q: "En droit social français, quel entretien obligatoire a lieu tous les 2 ans pour examiner les perspectives d'évolution professionnelle et de formation du salarié ?", correct: "l'entretien professionnel", wrongs: ["l'entretien d'embauche initial", "la visite médicale d'urgence", "l'audit comptable"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Distinct de l'entretien annuel d'évaluation des performances, l'entretien professionnel porte sur le parcours et la GEPP." },
            { q: "Que signifie l'acronyme QVCT en management des ressources humaines ?", correct: "Qualité de Vie et des Conditions de Travail", wrongs: ["Quantité de Ventes et Chiffre Total", "Questionnaire de Validation Comptable Trimestriel", "Quotas de Ventes Commerciales"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "La QVCT articule bien-être des salariés, prévention des RPS, équilibre des temps de vie et performance." },
            { q: "En communication des organisations, comment appelle-t-on l'ensemble des processus permettant d'accueillir et d'intégrer efficacement un nouveau collaborateur ?", correct: "le parcours d'intégration (onboarding)", wrongs: ["l'externalisation (outsourcing)", "le licenciement économique", "le bilan de liquidation"], levels: ['2nde', '1ere', 'terminale', 'bts1', 'bts2'], exp: "Un onboarding réussi (livret d'accueil, tutorat, formation sécurité) fidélise le salarié dès son arrivée." },
            { q: "Quels sont les éléments qui composent la « rémunération globale » (package de rémunération) d'un salarié ?", correct: "le salaire fixe, la part variable (primes), les périphériques légaux (intéressement, participation) et avantages en nature", wrongs: ["uniquement les remboursements d'impôts", "uniquement les pourboires en espèces", "le chiffre d'affaires total du magasin"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "La rémunération globale combine reconnaissance individuelle et partage collectif de la performance." },
            { q: "En gestion des conflits dans un groupe de travail, quelle modalité consiste à faire appel à un tiers neutre qui aide les parties à trouver elles-mêmes un accord ?", correct: "la médiation (ou conciliation)", wrongs: ["l'arbitrage imposé sans écoute", "l'évitement définitif", "la sanction disciplinaire immédiate"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Dans la médiation, le médiateur facilite le dialogue sans imposer la solution, contrairement à l'arbitre." },
            { q: "Qu'appelle-t-on les « RPS » que l'employeur a l'obligation légale de prévenir en entreprise ?", correct: "les Risques Psychosociaux (stress chronique, burn-out, harcèlement, violences au travail)", wrongs: ["les Réseaux Privés Sécurisés", "les Remises Promotionnelles Saisonnières", "les Règlements de Paie Simplifiés"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Les RPS portent atteinte à la santé mentale et physique des travailleurs." },
            { q: "Quelle instance représentative unique du personnel fusionne depuis 2017 les délégués du personnel, le CE et le CHSCT dans les entreprises d'au moins 11 salariés ?", correct: "le CSE (Comité Social et Économique)", wrongs: ["le Conseil de prud'hommes", "l'URSSAF", "le Tribunal de commerce"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Le CSE porte les réclamations des salariés et est consulté sur la marche générale et la sécurité de l'entreprise." },
            { q: "En communication interpersonnelle, qu'est-ce que la « communication non verbale » (kinésique et proxémique) ?", correct: "les gestes, postures, expressions du visage, regard et distance physique entre interlocuteurs", wrongs: ["les courriers recommandés écrits", "les e-mails professionnels", "les rapports financiers"], levels: ['2nde', '1ere', 'terminale', 'bts1', 'bts2'], exp: "Le non-verbal et le paraverbal (ton, débit de voix) jouent un rôle majeur dans la perception du message." },
            { q: "Dans la dynamique d'un groupe restreint (Kurt Lewin), quel style de leadership favorise à la fois la cohésion durable et l'implication des membres ?", correct: "le leadership démocratique", wrongs: ["le leadership autoritaire", "le laisser-faire total", "l'isolement hiérarchique"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Les expériences de Lewin montrent que le style démocratique produit une meilleure qualité de travail et d'autonomie." },
            { q: "Quel document annuel obligatoire dans les entreprises d'au moins 50 salariés regroupe les indicateurs clés sur l'emploi, les rémunérations, la santé-sécurité et la formation ?", correct: "la BDESE (Base de Données Économiques, Sociales et Environnementales, ex-Bilan social)", wrongs: ["le catalogue commercial", "le livre-journal comptable", "le plan d'évacuation incendie"], levels: ['terminale', 'bts1', 'bts2'], exp: "La BDESE sert de support au dialogue social avec le CSE." },
            { q: "En recrutement, quelle obligation légale absolue s'impose à l'employeur lors de la rédaction d'une offre d'emploi et de la sélection des candidats ?", correct: "le principe de non-discrimination (interdiction d'écarter un candidat selon son sexe, âge, origine, handicap, opinion...)", wrongs: ["l'obligation d'embaucher le candidat le plus âgé", "l'interdiction de demander les diplômes", "l'obligation de publier le salaire de tous les clients"], levels: ['2nde', '1ere', 'terminale', 'bts1', 'bts2'], exp: "Le Code du travail et le Code pénal sanctionnent sévèrement plus de 25 critères de discrimination prohibés." },
            { q: "Qu'est-ce que la « marque employeur » en communication RH ?", correct: "l'image et la réputation d'une organisation auprès de ses salariés et des candidats potentiels pour attirer et fidéliser les talents", wrongs: ["le logo imprimé sur les cartons d'emballage", "le brevet industriel d'une machine", "le taux de TVA de l'entreprise"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "La marque employeur combine communication interne (fidélisation) et communication externe de recrutement." },
            { q: "Quelle est la différence entre l'« intéressement » et la « participation » en épargne salariale ?", correct: "l'intéressement est facultatif et lié à des objectifs de performance ; la participation est obligatoire dès 50 salariés pour redistribuer une part des bénéfices", wrongs: ["les deux sont interdits en France", "la participation est une amende payée par le salarié", "l'intéressement remplace le SMIC"], levels: ['terminale', 'bts1', 'bts2'], exp: "Ces deux dispositifs collectifs associent financièrement les salariés à la réussite de l'entreprise." },
            { q: "En communication numérique interne, quel est l'intérêt d'un Réseau Social d'Entreprise (RSE) ou d'une plateforme collaborative (Teams, Slack, Intranet) ?", correct: "fluidifier le partage d'informations, la coopération transversale et la gestion documentaire des projets", wrongs: ["supprimer tous les contrats de travail", "remplacer la comptabilité légale", "bloquer la communication entre services"], levels: ['2nde', '1ere', 'terminale', 'bts1', 'bts2'], exp: "Les outils collaboratifs favorisent l'intelligence collective et le travail hybride/télétravail." },
            { q: "Que désigne la distinction entre « compétence technique » (hard skill) et « compétence comportementale » (soft skill) ?", correct: "hard skill = savoir-faire métier mesurable ; soft skill = savoir-être relationnel (écoute, adaptabilité, esprit d'équipe)", wrongs: ["hard skill = travail physique uniquement", "soft skill = maîtrise des logiciels lourds", "les soft skills ne sont jamais utiles au travail"], levels: ['2nde', '1ere', 'terminale', 'bts1', 'bts2'], exp: "Les recruteurs évaluent conjointement les savoirs techniques et les compétences humaines et relationnelles." },
            { q: "Qu'est-ce que le « télétravail » au sens du Code du travail ?", correct: "toute forme d'organisation dans laquelle un travail qui aurait pu être exécuté dans les locaux est effectué hors de ces locaux grâce aux TIC", wrongs: ["un travail consistant à réparer des téléviseurs", "un congé sans solde", "une formation universitaire initiale"], levels: ['2nde', '1ere', 'terminale', 'bts1', 'bts2'], exp: "Il est mis en place par accord collectif, charte ou accord individuel, avec maintien des droits (droit à la déconnexion)." }
        ],

        architecture_habitat: [
            // STI2D (Spé AC), STD2A (Design d'espace), Bac Pro MELEC & STAV : Architecture, Habitat Durable & Construction
            { q: "En construction durable (STI2D AC), quel est l'objectif principal de la réglementation environnementale RE2020 en France ?", correct: "réduire l'empreinte carbone sur tout le cycle de vie du bâtiment, garantir la sobriété énergétique et le confort d'été", wrongs: ["obliger à chauffer les bâtiments au charbon", "interdire l'usage du bois de construction", "supprimer toute isolation thermique"], levels: ['2nde', '1ere', 'terminale', 'bts1', 'bts2'], exp: "La RE2020 succède à la RT2012 en intégrant l'Analyse du Cycle de Vie (ACV) carbone et les matériaux biosourcés." },
            { q: "En architecture bioclimatique (dans l'hémisphère Nord), quelle orientation privilégie-t-on pour les grandes baies vitrées des pièces de vie ?", correct: "l'orientation Sud (apports solaires gratuits en hiver, faciles à protéger par une casquette solaire en été)", wrongs: ["l'orientation plein Nord sans soleil", "sous terre sans fenêtre", "uniquement face aux vents dominants froids"], levels: ['2nde', '1ere', 'terminale', 'bts1', 'bts2'], exp: "Au Sud, le soleil bas d'hiver chauffe la pièce tandis qu'un brise-soleil bloque le soleil haut d'été." },
            { q: "En thermique du bâtiment, quel est l'avantage d'une « isolation thermique par l'extérieur » (ITE) par rapport à une isolation par l'intérieur (ITI) ?", correct: "elle traite efficacement les ponts thermiques des dalles/refends et conserve l'inertie thermique des murs à l'intérieur", wrongs: ["elle augmente volontairement les fuites de chaleur", "elle réduit de moitié la surface habitable intérieure", "elle supprime la portance des fondations"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "L'ITE enveloppe le bâti d'un manteau continu sans pont thermique aux jonctions plancher/façade." },
            { q: "En ingénierie de la construction, que signifie l'acronyme BIM (Building Information Modeling) ?", correct: "la modélisation des informations du bâtiment autour d'une maquette numérique 3D partagée par tous les corps d'état", wrongs: ["Béton Industriel Moulé", "Basse Intensité Magnétique", "Bureau International des Matériaux"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Le BIM permet de détecter les collisions entre réseaux (électricité, plomberie, structure) avant le chantier." },
            { q: "Pourquoi associe-t-on des armatures en acier au béton pour réaliser des poutres en « béton armé » ?", correct: "le béton résiste très bien à la compression mais mal à la traction, tandis que l'acier reprend efficacement les efforts de traction", wrongs: ["l'acier sert uniquement à alléger le béton", "le béton est un isolant électrique parfait", "l'acier empêche le béton de durcir"], levels: ['2nde', '1ere', 'terminale', 'bts1', 'bts2'], exp: "Dans une poutre fléchie en béton armé, les aciers longitudinaux sont placés dans la zone tendue (en partie basse à mi-travée)." },
            { q: "En design d'espace et architecture (STD2A / AC), que garantissent les normes d'accessibilité « PMR » dans les Établissements Recevant du Public (ERP) ?", correct: "l'accès et l'usage autonome des locaux par les Personnes à Mobilité Réduite (rampes ≤ 5 %, portes ≥ 90 cm, ascenseurs, contrastes)", wrongs: ["l'interdiction d'entrer aux visiteurs", "la suppression des éclairages de sécurité", "l'augmentation de la hauteur des marches à 40 cm"], levels: ['2nde', '1ere', 'terminale', 'bts1', 'bts2'], exp: "La loi de 2005 impose la continuité de la chaîne du déplacement pour tous les handicaps (moteur, visuel, auditif, cognitif)." },
            { q: "En équipement technique de l'habitat (MELEC / AC), quel est le principe d'une VMC (Ventilation Mécanique Contrôlée) double flux ?", correct: "renouveler l'air intérieur en récupérant via un échangeur thermique les calories de l'air vicié extrait pour préchauffer l'air neuf entrant", wrongs: ["bloquer toute entrée d'air frais dans le logement", "rejeter toute la chaleur dehors sans échangeur", "remplacer le disjoncteur électrique"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Une VMC double flux récupère 75 % à 90 % de l'énergie thermique de l'air extrait." },
            { q: "Qu'appelle-t-on un « matériau biosourcé » dans l'éco-construction ?", correct: "un matériau issu de la biomasse renouvelable végétale ou animale (bois, chanvre, paille, ouate de cellulose, liège)", wrongs: ["un matériau dérivé du pétrole brut (polystyrène)", "un alliage de plomb et de mercure", "un béton de ciment pur"], levels: ['2nde', '1ere', 'terminale', 'bts1', 'bts2'], exp: "Les matériaux biosourcés stockent du carbone biogénique pendant toute la durée de vie de l'ouvrage." },
            { q: "En acoustique du bâtiment, quelle est la différence entre la « correction acoustique » d'une salle et l'« isolation acoustique » ?", correct: "la correction acoustique réduit la réverbération (écho) à l'intérieur du local ; l'isolation acoustique empêche la transmission du bruit vers les locaux voisins", wrongs: ["les deux termes signifient amplifier le son avec des haut-parleurs", "l'isolation acoustique augmente le temps de réverbération", "la correction acoustique dépend uniquement de l'épaisseur des fondations"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "On utilise des matériaux poreux absorbants pour la correction (temps de réverbération Tr) et le principe masse-ressort-masse pour l'isolation." },
            { q: "Dans la structure d'un bâtiment, quel est le rôle des « fondations » (semelles filantes, radier, pieux) ?", correct: "transmettre et répartir en sécurité toutes les charges du bâtiment vers le sol porteur sans tassement excessif", wrongs: ["capter l'énergie solaire sur le toit", "ventiler les combles", "éclairer les pièces de vie"], levels: ['2nde', '1ere', 'terminale', 'bts1', 'bts2'], exp: "Le choix entre fondations superficielles et profondes dépend de l'étude géotechnique du sol." },
            { q: "Quel système de chauffage thermodynamique capte les calories gratuites de l'air extérieur ou du sol pour restituer 3 à 4 fois plus d'énergie thermique qu'il ne consomme d'électricité (COP = 3 à 4) ?", correct: "une pompe à chaleur (PAC)", wrongs: ["un convecteur électrique à effet Joule (COP = 1)", "une chaudière au fioul lourd", "un groupe électrogène diesel"], levels: ['2nde', '1ere', 'terminale', 'bts1', 'bts2'], exp: "Le Coefficient de Performance (COP = P_chauffage / P_élec) d'une PAC dépasse généralement 3." },
            { q: "En topographie et implantation sur chantier, quel instrument optique ou laser permet de mesurer des différences de hauteur (dénivelées) par rapport à un plan horizontal ?", correct: "un niveau de chantier (ou théodolite / station totale)", wrongs: ["un multimètre numérique", "un anémomètre", "un hygromètre"], levels: ['2nde', '1ere', 'terminale', 'bts1'], exp: "Le nivellement géométrique détermine les altitudes à partir de lectures sur une mire graduée." },
            { q: "En gestion des eaux pluviales urbaines (AC / STAV), pourquoi privilégie-t-on les revêtements perméables et les noues végétalisées ?", correct: "favoriser l'infiltration naturelle des eaux de pluie à la parcelle et limiter le risque d'inondation par ruissellement", wrongs: ["imperméabiliser 100 % des sols", "rejeter les eaux de pluie dans les circuits électriques", "assécher les nappes phréatiques"], levels: ['2nde', '1ere', 'terminale', 'bts1', 'bts2'], exp: "La désimperméabilisation lutte aussi contre les îlots de chaleur urbains." },
            { q: "En dessin technique d'architecture, comment appelle-t-on la vue obtenue en coupant verticalement un bâtiment pour montrer les hauteurs sous plafond, dalles et escaliers ?", correct: "une coupe verticale", wrongs: ["un plan de masse", "une vue de dessus uniquement", "un schéma unifilaire"], levels: ['2nde', '1ere', 'terminale', 'bts1', 'bts2'], exp: "Plan = coupe horizontale à 1 m du sol ; Coupe = section verticale ; Façade = vue extérieure en élévation." },
            { q: "En éclairage architectural et tertiaire (MELEC / STD2A), quelle grandeur exprimée en « lux » (lx = lm/m²) mesure l'éclairement reçu par un plan de travail ?", correct: "l'éclairement lumineux (en lux)", wrongs: ["la puissance électrique (en watts)", "la résistance thermique", "la pression acoustique"], levels: ['2nde', '1ere', 'terminale', 'bts1', 'bts2'], exp: "Un bureau ou une salle de classe nécessite réglementairement un éclairement moyen d'au moins 300 à 500 lux." },
            { q: "Qu'est-ce qu'un bâtiment « BEPOS » (Bâtiment à Énergie Positive) ?", correct: "un bâtiment très sobre qui produit sur l'année plus d'énergie renouvelable (ex : photovoltaïque) qu'il n'en consomme", wrongs: ["un bâtiment sans aucune fenêtre ni isolation", "un bâtiment consommant deux fois plus de gaz", "un entrepôt non raccordé à la terre"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Le BEPOS combine enveloppe passive, équipements à haut rendement et production solaire locale." },
            { q: "Dans un mur porteur, comment appelle-t-on la poutre horizontale placée au-dessus d'une ouverture (porte ou fenêtre) pour soutenir la maçonnerie supérieure ?", correct: "un linteau", wrongs: ["une plinthe", "un soubassement", "un liteau de toiture"], levels: ['2nde', '1ere', 'terminale', 'bts1'], exp: "Le linteau reporte les charges situées au-dessus de la baie vers les jambages latéraux." },
            { q: "Que mesure le coefficient d'étanchéité à l'air d'une enveloppe de bâtiment lors du test de la « porte soufflante » (Blower Door Test) ?", correct: "les fuites d'air parasites de l'enveloppe afin d'éviter les déperditions thermiques non maîtrisées", wrongs: ["la résistance mécanique du béton à la compression", "la dureté de l'eau potable", "la puissance du réseau Wi-Fi"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Une bonne étanchéité à l'air (membrane pare-vapeur continue) est indispensable pour la performance RE2020." }
        ],

        llce: [
            // HLP/LLCE, Voie Générale, S2TMD, STD2A, STHR & BTS MCO : Langues, Littératures & Cultures Étrangères
            { q: "En littérature britannique (LLCE Anglais), dans quelle tragédie de Shakespeare le prince du Danemark prononce-t-il le célèbre monologue « To be, or not to be, that is the question » ?", correct: "Hamlet", wrongs: ["Othello", "The Tempest", "A Midsummer Night's Dream"], levels: ['2nde', '1ere', 'terminale', 'bts1', 'bts2'], exp: "Dans l'acte III scène 1 d'Hamlet (~1600), le héros médite sur l'existence, l'action et la mort." },
            { q: "Quel roman satirique de George Orwell (1945) utilise la révolte des animaux d'une ferme pour critiquer la dérive stalinienne de la révolution russe ?", correct: "Animal Farm (La Ferme des animaux)", wrongs: ["Oliver Twist", "Robinson Crusoe", "Lord of the Flies"], exp: "« All animals are equal, but some animals are more equal than others » résume la trahison de l'idéal révolutionnaire.", levels: ['2nde', '1ere', 'terminale', 'bts1', 'bts2'] },
            { q: "En civilisation américaine (LLCE), quel document fondateur rédigé principalement par Thomas Jefferson et adopté le 4 juillet 1776 proclame le droit à « la Vie, la Liberté et la recherche du Bonheur » ?", correct: "the United States Declaration of Independence", wrongs: ["the Magna Carta (1215)", "the Treaty of Versailles", "the Monroe Doctrine"], levels: ['2nde', '1ere', 'terminale', 'bts1', 'bts2'], exp: "Le 4 juillet (Independence Day) commémore l'adoption de la Déclaration d'indépendance des 13 colonies." },
            { q: "En littérature hispanique (LLCE Espagnol), comment s'appellent le chevalier idéaliste et son fidèle écuyer pragmatique créés par Miguel de Cervantes en 1605 ?", correct: "Don Quijote de la Mancha et Sancho Panza", wrongs: ["Lazarillo de Tormes et Don Juan", "El Cid et Segismundo", "Aureliano Buendía et Pedro Páramo"], levels: ['2nde', '1ere', 'terminale', 'bts1', 'bts2'], exp: "Le duo incarne le dialogue universel entre l'idéal chevaleresque et le bon sens populaire." },
            { q: "Quel mouvement culturel et artistique afro-américain des années 1920 à New York (Langston Hughes, Zora Neale Hurston, Duke Ellington) a affirmé la fierté et la créativité noires ?", correct: "the Harlem Renaissance", wrongs: ["the Beat Generation", "the British Invasion", "the Victorian Era"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "La Harlem Renaissance a fait rayonner la poésie, le jazz, le blues et la littérature afro-américaine." },
            { q: "En littérature gothique victorienne (1886), quel écrivain écossais explore la dualité du bien et du mal dans « Strange Case of Dr Jekyll and Mr Hyde » ?", correct: "Robert Louis Stevenson", wrongs: ["Arthur Conan Doyle", "H. G. Wells", "Bram Stoker"], levels: ['2nde', '1ere', 'terminale', 'bts1'], exp: "Le récit met en scène le dédoublement moral derrière la respectabilité victorienne." },
            { q: "En culture et histoire de l'Espagne, comment appelle-t-on les XVIe et XVIIe siècles, période d'apogée artistique et littéraire (Cervantes, Velázquez, Lope de Vega, Calderón) ?", correct: "el Siglo de Oro (le Siècle d'Or espagnol)", wrongs: ["la Belle Époque", "el Quattrocento", "la Ilustración seule"], levels: ['2nde', '1ere', 'terminale', 'bts1', 'bts2'], exp: "Le Siècle d'Or couvre la Renaissance espagnole et l'âge baroque." },
            { q: "Quelle militante afro-américaine a refusé de céder son siège dans un bus ségrégué à Montgomery (Alabama) en décembre 1955, déclenchant le boycott des bus ?", correct: "Rosa Parks", wrongs: ["Harriet Tubman", "Emmeline Pankhurst", "Eleanor Roosevelt"], levels: ['2nde', '1ere', 'terminale', 'bts1'], exp: "Son geste courageux a catalysé le mouvement des droits civiques aux États-Unis." },
            { q: "Quel réalisateur espagnol contemporain est célèbre pour ses films « Todo sobre mi madre », « Volver » et « Mujeres al borde de un ataque de nervios » ?", correct: "Pedro Almodóvar", wrongs: ["Luis Buñuel", "Guillermo del Toro", "Alfonso Cuarón"], levels: ['2nde', '1ere', 'terminale', 'bts1', 'bts2'], exp: "Figure phare de la Movida madrilène post-franquiste, Almodóvar renouvelle le cinéma européen." },
            { q: "En littérature américaine des années 1920 (Jazz Age), quel roman de F. Scott Fitzgerald interroge l'illusion du Rêve américain à travers un mystérieux millionnaire ?", correct: "The Great Gatsby (Gatsby le Magnifique)", wrongs: ["Moby-Dick", "Of Mice and Men", "The Grapes of Wrath"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Publié en 1925, The Great Gatsby dévoile le revers désenchanté des Roaring Twenties." },
            { q: "Comment appelait-on les militantes britanniques (menées par Emmeline Pankhurst au début du XXe siècle) qui luttaient pour le droit de vote des femmes au Royaume-Uni ?", correct: "the Suffragettes", wrongs: ["the Puritans", "the Cavaliers", "the Chartists"], levels: ['2nde', '1ere', 'terminale', 'bts1'], exp: "Leur devise était « Deeds, not words » ; les femmes britanniques obtiennent le droit de vote en 1918 (30 ans) puis 1928 (21 ans)." },
            { q: "En littérature latino-américaine, quel écrivain argentin est célèbre pour ses nouvelles labyrinthiques et philosophiques réunies dans « Ficciones » (1944) ?", correct: "Jorge Luis Borges", wrongs: ["Julio Cortázar", "Pablo Neruda", "Rubén Darío"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Borges explore l'infini, les bibliothèques universelles, les miroirs et le temps." },
            { q: "En analyse littéraire anglophone (LLCE), qu'est-ce qu'un « unreliable narrator » (narrateur non fiable) ?", correct: "un narrateur à la 1ère personne dont la crédibilité est biaisée, trompeuse ou subjective, obligeant le lecteur à lire entre les lignes", wrongs: ["un narrateur omniscient objectif", "un auteur anonyme", "un personnage secondaire muet"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "Procédé fréquent chez Edgar Allan Poe, Kazuo Ishiguro ou F. Scott Fitzgerald." },
            { q: "Quel grand peintre espagnol des XVIIIe-XIXe siècles a peint « El tres de mayo de 1808 » dénonçant les exécutions de civils madrilènes ?", correct: "Francisco de Goya", wrongs: ["Diego Velázquez", "El Greco", "Joan Miró"], levels: ['2nde', '1ere', 'terminale', 'bts1', 'bts2'], exp: "El tres de mayo (1814) de Goya a directement inspiré Guernica de Picasso." },
            { q: "Quelles sont les quatre nations constitutives qui forment aujourd'hui le Royaume-Uni (United Kingdom) ?", correct: "England, Scotland, Wales and Northern Ireland", wrongs: ["England, Ireland, Canada and Australia", "England, Scotland, Cornwall and Dublin", "Great Britain, USA, Wales and Gibraltar"], levels: ['2nde', '1ere', 'terminale', 'bts1', 'bts2'], exp: "Great Britain regroupe Angleterre, Écosse et Pays de Galles ; le Royaume-Uni y associe l'Irlande du Nord." },
            { q: "En littérature anglophone contemporaine, quelle romancière canadienne a écrit la dystopie féministe « The Handmaid's Tale » (La Servante écarlate, 1985) ?", correct: "Margaret Atwood", wrongs: ["Toni Morrison", "J. K. Rowling", "Chimamanda Ngozi Adichie"], levels: ['1ere', 'terminale', 'bts1', 'bts2'], exp: "The Handmaid's Tale décrit la république théocratique de Gilead où les droits des femmes sont confisqués." },
            { q: "En civilisation latino-américaine, quelle fête traditionnelle mexicaine des 1er et 2 novembre, classée à l'UNESCO, honore joyeusement la mémoire des défunts avec des autels (ofrendas) et des fleurs de cempasúchil ?", correct: "el Día de Muertos", wrongs: ["la Tomatina", "las Fallas de Valencia", "el Carnaval de Cádiz"], levels: ['2nde', '1ere', 'terminale', 'bts1', 'bts2'], exp: "El Día de Muertos mêle traditions préhispaniques et héritage hispanique dans une célébration mémorielle et familiale." },
            { q: "Quel dramaturge irlandais, maître du paradoxe et du dandysme, a écrit le roman « The Picture of Dorian Gray » (1890) et la pièce « The Importance of Being Earnest » ?", correct: "Oscar Wilde", wrongs: ["George Bernard Shaw", "Samuel Beckett", "James Joyce"], levels: ['2nde', '1ere', 'terminale', 'bts1', 'bts2'], exp: "Le Portrait de Dorian Gray interroge l'esthétisme (« l'art pour l'art »), la jeunesse éternelle et la conscience morale." }
        ],

        pse: [
            // Bac Pro (MELEC, ASSP, CIEL) : Prévention, Santé & Environnement (PSE) — distracteurs pédagogiques réalistes
            { q: "En prévention des risques professionnels (PSE), comment s'appelle le document obligatoire dans lequel tout employeur répertorie et évalue les risques de chaque unité de travail ?", correct: "le DUERP (Document Unique d'Évaluation des Risques Professionnels)", wrongs: ["le règlement intérieur d'atelier", "la fiche de données de sécurité (FDS)", "le registre unique du personnel"], levels: ['2nde', '1ere', 'terminale'], difficulty: 1, exp: "Le DUERP est mis à jour au moins chaque année et sert de base au plan d'actions de prévention de l'entreprise." },
            { q: "En secourisme au travail (SST), quelles sont les 4 étapes ordonnées de l'intervention d'un sauveteur face à un accident ?", correct: "1. Protéger → 2. Examiner → 3. Faire alerter (ou Alerter) → 4. Secourir", wrongs: ["1. Examiner → 2. Secourir → 3. Protéger → 4. Alerter", "1. Alerter → 2. Protéger → 3. Secourir → 4. Examiner", "1. Secourir → 2. Examiner → 3. Alerter → 4. Protéger"], levels: ['2nde', '1ere', 'terminale'], difficulty: 1, exp: "Protéger d'abord évite le sur-accident ; Examiner permet d'adapter le message d'alerte puis le geste de secours." },
            { q: "En secourisme (SST), quel geste effectue-t-on sur une victime qui ne répond pas mais qui RESPIRE normalement ?", correct: "la placer en Position Latérale de Sécurité (PLS) et faire alerter les secours", wrongs: ["pratiquer immédiatement un massage cardiaque (RCP)", "lui relever uniquement les membres inférieurs en décubitus dorsal", "lui poser un garrot préventif et attendre les secours"], levels: ['2nde', '1ere', 'terminale'], difficulty: 1, exp: "La PLS maintient les voies aériennes libres et évite l'étouffement par chute de la langue ou régurgitation." },
            { q: "Quel geste d'urgence réalise-t-on sur une victime inconsciente qui NE RESPIRE PLUS (ou présente des gasps) ?", correct: "alerter le 15/112, débuter immédiatement la réanimation cardio-pulmonaire (compressions thoraciques) et poser un DAE", wrongs: ["la placer en Position Latérale de Sécurité (PLS) sous surveillance", "pratiquer 5 claques vigoureuses dans le dos puis la méthode de Heimlich", "la maintenir assise en attendant l'arrivée du SAMU"], levels: ['2nde', '1ere', 'terminale'], difficulty: 1, exp: "Chaque minute sans massage cardiaque ni défibrillateur (DAE) réduit d'environ 10 % les chances de survie." },
            { q: "En analyse d'un accident du travail (approche par le risque), quelle est la différence entre un « danger » et un « risque » ?", correct: "le danger est la propriété intrinsèque d'un équipement ou produit pouvant causer un dommage ; le risque est l'exposition d'un opérateur à ce danger", wrongs: ["le danger correspond au dommage subi, tandis que le risque désigne la réparation financière", "le danger concerne uniquement les produits chimiques, et le risque uniquement les machines", "le danger survient après l'accident, alors que le risque est l'événement déclencheur"], levels: ['2nde', '1ere', 'terminale'], difficulty: 2, exp: "Danger (ex : courant 230 V) + Situation exposante (opérateur) + Événement déclencheur → Dommage." },
            { q: "Dans la hiérarchie des mesures de prévention, pourquoi la « protection collective » (EPC) est-elle toujours prioritaire sur la « protection individuelle » (EPI) ?", correct: "l'EPC protège simultanément tous les opérateurs à la source sans dépendre du comportement individuel", wrongs: ["les EPI ne sont obligatoires que pour les intérimaires et stagiaires", "l'EPC remplace intégralement toute formation à la sécurité", "les EPI protègent uniquement contre les risques chimiques et jamais mécaniques"], levels: ['2nde', '1ere', 'terminale'], difficulty: 2, exp: "Hiérarchie : 1. Supprimer/substituer le risque → 2. EPC (carter, captage) → 3. EPI (gants, casque) → 4. Consignes." },
            { q: "En prévention du risque bruit au travail, à partir de quel seuil d'exposition quotidienne (8 h) le port de protecteurs individuels contre le bruit (PICB) devient-il obligatoire ?", correct: "85 dB(A) (mise à disposition dès 80 dB(A))", wrongs: ["65 dB(A) (mise à disposition dès 60 dB(A))", "95 dB(A) (mise à disposition dès 90 dB(A))", "105 dB(A) (mise à disposition dès 100 dB(A))"], levels: ['2nde', '1ere', 'terminale'], difficulty: 2, exp: "Une exposition prolongée au-delà de 85 dB(A) détruit irréversiblement les cellules ciliées de l'oreille interne (surdité)." },
            { q: "Qu'appelle-t-on les « TMS » qui représentent la première cause de maladies professionnelles reconnues en France (> 85 %) ?", correct: "les Troubles Musculo-Squelettiques (affections des articulations, tendons, muscles et nerfs liées aux gestes répétitifs et postures)", wrongs: ["les Traumatismes Métaboliques Sévères liés au travail de nuit", "les Troubles de la Mémoire Sensorielle liés au bruit continu", "les Tensions Mentales Systémiques liées à la charge cognitive"], levels: ['2nde', '1ere', 'terminale'], difficulty: 1, exp: "Tendinites, syndrome du canal carpien et lombalgies sont prévenus par l'ergonomie du poste et la formation PRAP." },
            { q: "En physiologie du sommeil (PSE), quel est le rôle du « sommeil lent profond » et quelle hormone synchronise notre horloge biologique avec l'obscurité ?", correct: "le sommeil lent profond assure la récupération physique ; la mélatonine favorise l'endormissement à l'obscurité", wrongs: ["le sommeil lent profond assure uniquement les rêves ; le cortisol favorise l'endormissement", "le sommeil paradoxal assure la récupération musculaire ; l'adrénaline synchronise le cycle nocturne", "le sommeil lent léger répare les tissus ; l'insuline régule l'horloge biologique"], levels: ['2nde', '1ere', 'terminale'], difficulty: 2, exp: "La lumière bleue des écrans le soir bloque la sécrétion de mélatonine et retarde l'endormissement." },
            { q: "Quelle est la différence juridique entre un « accident du travail » (AT) et un « accident de trajet » ?", correct: "l'AT survient par le fait ou à l'occasion du travail sur le lieu d'activité ; l'accident de trajet survient sur l'itinéraire normal domicile ↔ travail", wrongs: ["l'accident de trajet relève de l'assurance habitation et n'est pas indemnisé par la Sécurité sociale", "l'AT ne s'applique qu'aux CDI, tandis que l'accident de trajet concerne les déplacements professionnels", "l'accident de trajet entraîne automatiquement une suspension du contrat de travail sans indemnités"], levels: ['1ere', 'terminale'], difficulty: 2, exp: "Tous deux ouvrent droit à la prise en charge à 100 % des soins et à des indemnités journalières majorées." },
            { q: "Face à un saignement abondant (hémorragie externe sans corps étranger), quel est le premier geste de secours immédiat (SST) ?", correct: "appuyer fermement et directement sur la plaie qui saigne (compression manuelle directe protégée) et allonger la victime", wrongs: ["rincer abondamment la plaie à l'eau froide pendant 15 minutes avant toute compression", "poser systématiquement un garrot artériel avant même d'essayer une compression directe", "maintenir la victime debout pour limiter l'afflux sanguin vers la plaie"], levels: ['2nde', '1ere', 'terminale'], difficulty: 1, exp: "La compression directe arrête immédiatement la perte de sang en attendant le relais par un pansement compressif." },
            { q: "Face à un adulte conscient victime d'un étouffement total (obstruction complète des voies aériennes : ne peut ni parler, ni tousser, ni respirer), quels gestes effectue-t-on ?", correct: "donner de 1 à 5 claques vigoureuses dans le dos entre les omoplates, puis en cas d'échec 1 à 5 compressions abdominales (méthode de Heimlich)", wrongs: ["l'allonger immédiatement en Position Latérale de Sécurité et l'encourager à tousser", "pratiquer directement 30 compressions thoraciques puis 2 insufflations", "lui faire boire de l'eau à petites gorgées tout en maintenant la tête penchée en arrière"], levels: ['2nde', '1ere', 'terminale'], difficulty: 1, exp: "On alterne 1 à 5 claques dans le dos et 1 à 5 compressions abdominales jusqu'à désobstruction." },
            { q: "En environnement et gestion des déchets (PSE), quel est l'ordre de priorité de la hiérarchie européenne de traitement des déchets ?", correct: "1. Prévention (réduction à la source) → 2. Réemploi → 3. Recyclage → 4. Valorisation énergétique → 5. Élimination (enfouissement)", wrongs: ["1. Recyclage → 2. Valorisation énergétique → 3. Prévention → 4. Réemploi → 5. Élimination", "1. Valorisation énergétique → 2. Recyclage → 3. Élimination → 4. Prévention", "1. Tri sélectif → 2. Incinération sans récupération → 3. Réemploi → 4. Prévention"], levels: ['2nde', '1ere', 'terminale'], difficulty: 2, exp: "Le meilleur déchet est celui qu'on ne produit pas : priorité à l'écoconception et à la réduction à la source." },
            { q: "En sécurité incendie sur le lieu de travail, quel type d'extincteur est adapté et sûr pour éteindre un début de feu d'origine électrique (armoire électrique, serveur) ?", correct: "un extincteur au dioxyde de carbone (CO₂)", wrongs: ["un extincteur à eau pulvérisée sans additif en jet bâton", "un extincteur à mousse aqueuse basse pression", "un robinet d'incendie armé (RIA) raccordé au réseau d'eau"], levels: ['2nde', '1ere', 'terminale'], difficulty: 1, exp: "Le CO₂ étouffe le feu sans conduire l'électricité ni endommager les composants électroniques." },
            { q: "Que désigne l'« empreinte carbone » d'un individu, d'un produit ou d'une entreprise ?", correct: "la quantité totale de gaz à effet de serre (exprimée en équivalent CO₂) émise directement et indirectement", wrongs: ["la surface forestière nécessaire uniquement pour absorber le dioxygène consommé", "le volume total de déchets non recyclables incinérés sur une année civile", "la quantité d'électricité consommée exprimée exclusivement en kilowattheures"], levels: ['2nde', '1ere', 'terminale'], difficulty: 1, exp: "Réduire l'empreinte carbone passe par la sobriété énergétique, les mobilités douces et une alimentation durable." },
            { q: "En nutrition et santé au travail (PSE), pourquoi le travail posté ou de nuit (3×8) nécessite-t-il une vigilance particulière ?", correct: "il perturbe les rythmes circadiens (horloge biologique), augmentant la fatigue, les troubles du sommeil et le risque d'accident", wrongs: ["il supprime totalement la phase de sommeil paradoxal pendant la journée", "il réduit uniquement la capacité pulmonaire sans effet sur la vigilance", "il rend inutile toute surveillance médicale renforcée par la médecine du travail"], levels: ['1ere', 'terminale'], difficulty: 2, exp: "Un suivi médical renforcé, des pauses adaptées et une hygiène alimentaire structurée limitent ces effets." },
            { q: "En droit du travail (PSE), dans quelle situation un salarié peut-il légitimement exercer son « droit de retrait » ?", correct: "lorsqu'il a un motif raisonnable de penser que sa situation de travail présente un danger grave et imminent pour sa vie ou sa santé", wrongs: ["dès qu'il estime que sa charge de travail dépasse l'horaire collectif habituel", "uniquement après avoir obtenu l'autorisation écrite préalable de l'inspection du travail", "en cas de désaccord salarial ou de conflit hiérarchique sans risque physique"], levels: ['1ere', 'terminale'], difficulty: 2, exp: "Le salarié alerte immédiatement l'employeur et se retire sans pouvoir être sanctionné ni subir de retenue de salaire." },
            { q: "Quels sont les trois éléments du « triangle du feu » nécessaires simultanément pour qu'une combustion se déclenche ?", correct: "un combustible (matière qui brûle), un comburant (dioxygène O₂) et une énergie d'activation (chaleur, étincelle)", wrongs: ["un combustible, un gaz inerte (diazote N₂) et une pression atmosphérique élevée", "un matériau conducteur, un arc électrique et un taux d'humidité supérieur à 50 %", "un comburant, du dioxyde de carbone (CO₂) et une température ambiante"], levels: ['2nde', '1ere', 'terminale'], difficulty: 1, exp: "Supprimer l'un des trois côtés du triangle du feu (refroidir, étouffer ou isoler le combustible) éteint l'incendie." }
        ],

        /* ------------------------------------------------------------------
           Enseignements officiels ajoutés le 17/12/2026 (v3.3.0) :
           SNT (2nde GT), Enseignement scientifique (1re/Tle générale),
           EPS (6e → Tle) et LCA latin-grec (5e → Tle).
           ------------------------------------------------------------------ */
        snt: [
            { q: "En SNT, quel protocole d'Internet découpe les données en paquets numérotés et vérifie qu'ils arrivent tous à destination ?", correct: "TCP", wrongs: ["HTML", "NMEA", "EXIF"], levels: ['2nde'], difficulty: 1, exp: "TCP (Transmission Control Protocol) numérote les paquets, demande le renvoi des paquets perdus et les remet dans l'ordre ; IP se charge de les acheminer." },
            { q: "À quoi sert le DNS (Domain Name System) sur Internet ?", correct: "à traduire un nom de domaine (ex. education.gouv.fr) en adresse IP", wrongs: ["à chiffrer les mots de passe des sites Web", "à mettre en forme les pages Web", "à mesurer le débit de la connexion"], levels: ['2nde'], difficulty: 1, exp: "Les machines communiquent avec des adresses IP ; le DNS est l'« annuaire » qui associe chaque nom de domaine à une adresse IP." },
            { q: "Quelle adresse est une adresse IPv4 valide ?", correct: "192.168.1.25", wrongs: ["192.168.1.256", "192.168.1", "www.192.168.fr"], levels: ['2nde'], difficulty: 1, exp: "Une adresse IPv4 est formée de 4 nombres de 0 à 255 séparés par des points (4 octets, soit 32 bits)." },
            { q: "Dans une page Web, quel est le rôle respectif du HTML et du CSS ?", correct: "le HTML structure le contenu, le CSS définit la mise en forme (couleurs, polices, disposition)", wrongs: ["le HTML gère la base de données, le CSS sécurise la connexion", "le HTML met en forme la page, le CSS stocke les images", "le HTML et le CSS sont deux noms du même langage"], levels: ['2nde'], difficulty: 1, exp: "Séparer le fond (HTML) et la forme (CSS) permet de changer l'apparence d'un site sans toucher à son contenu." },
            { q: "Quel protocole permet au navigateur de demander une page Web à un serveur, de façon chiffrée ?", correct: "HTTPS", wrongs: ["FTP", "SMTP", "GPS"], levels: ['2nde'], difficulty: 1, exp: "HTTP est le protocole du Web ; HTTPS ajoute le chiffrement TLS (cadenas dans la barre d'adresse)." },
            { q: "Que désigne une URL comme https://www.onisep.fr/metiers ?", correct: "l'adresse unique d'une ressource sur le Web (protocole, nom de domaine, chemin)", wrongs: ["l'adresse IP de l'ordinateur de l'utilisateur", "le nom du fournisseur d'accès à Internet", "un fichier de mise en forme CSS"], levels: ['2nde'], difficulty: 1, exp: "Une URL (Uniform Resource Locator) indique le protocole (https), le domaine (www.onisep.fr) et le chemin de la ressource (/metiers)." },
            { q: "Comment modélise-t-on un réseau social en SNT ?", correct: "par un graphe : les sommets sont les personnes, les arêtes leurs relations", wrongs: ["par un tableau de pixels", "par une trame NMEA", "par une suite de paquets TCP"], levels: ['2nde'], difficulty: 2, exp: "Le graphe permet de calculer des distances (nombre de liens entre deux personnes), le diamètre ou le centre du réseau." },
            { q: "Quelle expérience des années 1960 a popularisé l'idée de « petit monde » (environ six intermédiaires entre deux personnes) ?", correct: "l'expérience de Stanley Milgram", wrongs: ["l'expérience d'Ératosthène", "le test de Turing", "l'expérience de Pasteur"], levels: ['2nde'], difficulty: 2, exp: "Milgram a fait circuler des lettres entre inconnus aux États-Unis : il fallait en moyenne environ six intermédiaires." },
            { q: "Quel format texte enregistre un tableau de données dont les valeurs sont séparées par des virgules ou des points-virgules ?", correct: "CSV", wrongs: ["JPEG", "MP3", "HTML"], levels: ['2nde'], difficulty: 1, exp: "Un fichier CSV (Comma-Separated Values) se lit avec un tableur ou un programme Python ; chaque ligne est un enregistrement." },
            { q: "Que contiennent les métadonnées EXIF d'une photo numérique ?", correct: "des informations sur la prise de vue : date, appareil, réglages et parfois coordonnées GPS", wrongs: ["uniquement les couleurs de chaque pixel", "le mot de passe du compte de l'utilisateur", "la liste des personnes visibles sur la photo"], levels: ['2nde'], difficulty: 2, exp: "Avant de publier une photo, mieux vaut supprimer les données EXIF : elles peuvent révéler où elle a été prise." },
            { q: "Combien de satellites un récepteur GPS doit-il capter au minimum pour calculer sa position en 3 dimensions ?", correct: "4", wrongs: ["1", "2", "24"], levels: ['2nde'], difficulty: 2, exp: "Trois satellites suffiraient en théorie par trilatération ; le quatrième corrige le décalage de l'horloge du récepteur." },
            { q: "Comment s'appelle le format texte normalisé dans lequel un récepteur GPS transmet sa position (trames $GPGGA…) ?", correct: "NMEA 0183", wrongs: ["HTTP", "UTF-8", "CSV"], levels: ['2nde'], difficulty: 3, exp: "Une trame NMEA contient l'heure, la latitude, la longitude, l'altitude et le nombre de satellites utilisés." },
            { q: "Une photo a une définition de 4 000 × 3 000 pixels. Combien de pixels contient-elle ?", correct: "12 millions de pixels (12 Mpx)", wrongs: ["7 000 pixels", "1,2 million de pixels", "120 millions de pixels"], levels: ['2nde'], difficulty: 1, exp: "4 000 × 3 000 = 12 000 000 pixels. La définition est le nombre total de pixels de l'image." },
            { q: "En codage RVB sur 8 bits par couleur, combien de couleurs différentes peut-on représenter ?", correct: "256 × 256 × 256, soit environ 16,7 millions", wrongs: ["256", "3 × 256 = 768", "1 024"], levels: ['2nde'], difficulty: 2, exp: "Chaque composante (rouge, vert, bleu) prend 256 valeurs (0 à 255) : 256³ = 16 777 216 couleurs." },
            { q: "Dans un objet connecté, quelle est la différence entre un capteur et un actionneur ?", correct: "le capteur mesure une grandeur physique, l'actionneur agit sur l'environnement (moteur, LED, haut-parleur)", wrongs: ["le capteur affiche les résultats, l'actionneur stocke les données", "le capteur alimente le circuit, l'actionneur le protège", "il n'y a aucune différence entre les deux"], levels: ['2nde'], difficulty: 1, exp: "Un thermostat connecté mesure la température (capteur) puis commande le chauffage (actionneur) via un programme." },
            { q: "Comment un moteur de recherche trouve-t-il les pages Web avant de les classer ?", correct: "des robots (crawlers) parcourent le Web de lien en lien et indexent le contenu des pages", wrongs: ["chaque site envoie chaque jour ses pages par courrier électronique", "il lit les métadonnées EXIF des photos", "il interroge directement les adresses IP au hasard"], levels: ['2nde'], difficulty: 2, exp: "L'index construit par les robots est ensuite trié par des algorithmes (comme PageRank, qui tient compte des liens entrants)." },
            { q: "Quel règlement européen, appliqué depuis mai 2018, protège les données personnelles des internautes ?", correct: "le RGPD", wrongs: ["le DNS", "le protocole IP", "la norme NMEA"], levels: ['2nde'], difficulty: 1, exp: "Le Règlement général sur la protection des données donne notamment un droit d'accès, de rectification et d'effacement de ses données." },
            { q: "En Python, que vaut l'expression 7 // 2 ?", correct: "3", wrongs: ["3.5", "1", "14"], levels: ['2nde'], difficulty: 2, exp: "L'opérateur // donne le quotient de la division entière : 7 = 2 × 3 + 1, donc 7 // 2 = 3 (et 7 % 2 = 1)." },
        ],

        ens_sci: [
            { q: "Quelle réaction produit l'énergie rayonnée par le Soleil ?", correct: "la fusion de noyaux d'hydrogène en noyaux d'hélium", wrongs: ["la combustion du charbon solaire", "la fission de noyaux d'uranium", "la photosynthèse des gaz solaires"], levels: ['1ere'], difficulty: 1, exp: "Au cœur du Soleil (environ 15 millions de °C), la fusion transforme une petite partie de la masse en énergie (E = mc²)." },
            { q: "D'après la loi de Wien, comment évolue la longueur d'onde du maximum d'émission d'un corps quand sa température augmente ?", correct: "elle diminue (λmax × T = constante)", wrongs: ["elle augmente proportionnellement", "elle ne dépend pas de la température", "elle devient nulle au-delà de 1 000 K"], levels: ['1ere'], difficulty: 2, exp: "λmax × T ≈ 2,9 × 10⁻³ m·K : une étoile bleue est plus chaude qu'une étoile rouge." },
            { q: "Comment Ératosthène a-t-il estimé la circonférence de la Terre vers 240 av. J.-C. ?", correct: "en comparant l'angle des ombres du Soleil à Syène et à Alexandrie le même jour", wrongs: ["en faisant le tour de la Méditerranée à pied", "en observant une éclipse de Lune avec une lunette", "en mesurant la hauteur des pyramides"], levels: ['1ere'], difficulty: 2, exp: "L'écart d'angle (environ 7,2°, soit 1/50 de tour) et la distance entre les deux villes lui ont donné environ 40 000 km." },
            { q: "Quel est l'âge de la Terre estimé par la datation radiométrique ?", correct: "environ 4,55 milliards d'années", wrongs: ["environ 6 000 ans", "environ 100 millions d'années", "environ 13,8 milliards d'années"], levels: ['1ere'], difficulty: 1, exp: "La désintégration radioactive (plomb-plomb sur des météorites) date la Terre ; 13,8 milliards d'années est l'âge de l'Univers." },
            { q: "Que désigne l'albédo de la Terre ?", correct: "la fraction du rayonnement solaire reçu qui est réfléchie vers l'espace (environ 30 %)", wrongs: ["la quantité de CO₂ dans l'atmosphère", "la température moyenne du noyau terrestre", "la vitesse de rotation de la Terre"], levels: ['1ere', 'terminale'], difficulty: 2, exp: "La glace et les nuages ont un fort albédo ; la fonte des glaces diminue l'albédo et accentue le réchauffement." },
            { q: "Que se passe-t-il pour la fréquence d'une note quand on monte d'une octave ?", correct: "elle est multipliée par 2", wrongs: ["elle est divisée par 2", "elle augmente de 12 Hz", "elle ne change pas, seul le volume augmente"], levels: ['1ere'], difficulty: 2, exp: "Le la3 vaut 440 Hz, le la4 880 Hz. La gamme tempérée divise l'octave en 12 demi-tons de rapport 2^(1/12)." },
            { q: "Qu'appelle-t-on la demi-vie (période radioactive) d'un isotope ?", correct: "la durée au bout de laquelle la moitié des noyaux initialement présents s'est désintégrée", wrongs: ["la moitié de la durée de vie d'un être vivant", "la durée nécessaire pour qu'un noyau se divise en deux", "la durée pendant laquelle l'isotope reste stable"], levels: ['1ere'], difficulty: 2, exp: "Le carbone 14 a une demi-vie d'environ 5 700 ans : il sert à dater les restes organiques jusqu'à environ 50 000 ans." },
            { q: "Que permet la photosynthèse réalisée par les végétaux chlorophylliens ?", correct: "convertir l'énergie lumineuse en énergie chimique (glucose) à partir de CO₂ et d'eau, en libérant du dioxygène", wrongs: ["produire du CO₂ à partir du dioxygène de l'air", "transformer la chaleur du sol en électricité", "absorber uniquement la lumière verte"], levels: ['1ere'], difficulty: 1, exp: "6 CO₂ + 6 H₂O → C₆H₁₂O₆ + 6 O₂. Seule une petite part de l'énergie solaire reçue est ainsi stockée." },
            { q: "Mathématiques (épreuve anticipée de 1re) : un prix augmente de 20 % puis baisse de 20 %. Quelle est l'évolution globale ?", correct: "une baisse de 4 %", wrongs: ["aucune évolution (0 %)", "une hausse de 4 %", "une baisse de 20 %"], levels: ['1ere'], difficulty: 2, exp: "Les coefficients se multiplient : 1,20 × 0,80 = 0,96, soit −4 %." },
            { q: "Mathématiques (automatismes) : combien vaut 15 % de 80 ?", correct: "12", wrongs: ["8", "15", "65"], levels: ['1ere'], difficulty: 1, exp: "15 % de 80 = 0,15 × 80 = 12." },
            { q: "Mathématiques (automatismes) : un effectif passe de 50 à 60. Quel est le taux d'évolution ?", correct: "+20 %", wrongs: ["+10 %", "+16,7 %", "+60 %"], levels: ['1ere'], difficulty: 1, exp: "Taux = (60 − 50) / 50 = 0,20, soit +20 %." },
            { q: "Mathématiques (automatismes) : quelle est la solution de l'équation 3x − 5 = 10 ?", correct: "x = 5", wrongs: ["x = 15", "x = 5/3", "x = −5"], levels: ['1ere'], difficulty: 1, exp: "3x = 15 donc x = 5." },
            { q: "Quel est le principal gaz à effet de serre émis par les activités humaines ?", correct: "le dioxyde de carbone (CO₂)", wrongs: ["le dioxygène (O₂)", "le diazote (N₂)", "l'argon (Ar)"], levels: ['terminale'], difficulty: 1, exp: "Le CO₂ issu des combustibles fossiles est le premier contributeur au réchauffement d'origine humaine, devant le méthane." },
            { q: "Quel organisme international rédige des rapports de synthèse sur l'état des connaissances sur le climat ?", correct: "le GIEC (IPCC)", wrongs: ["l'OMS", "l'UNESCO", "l'OTAN"], levels: ['terminale'], difficulty: 1, exp: "Le Groupe d'experts intergouvernemental sur l'évolution du climat synthétise la recherche scientifique publiée." },
            { q: "Comment calcule-t-on le rendement d'un convertisseur d'énergie (panneau, moteur, centrale) ?", correct: "énergie utile ÷ énergie reçue", wrongs: ["énergie reçue ÷ énergie utile", "énergie utile − énergie perdue", "puissance × temps de fonctionnement"], levels: ['terminale'], difficulty: 2, exp: "Le rendement est toujours inférieur à 1 (100 %) : une partie de l'énergie est dissipée, souvent sous forme de chaleur." },
            { q: "Quelle source d'électricité est renouvelable ?", correct: "l'énergie éolienne", wrongs: ["le gaz naturel", "le charbon", "le pétrole"], levels: ['terminale'], difficulty: 1, exp: "Le vent se renouvelle à l'échelle humaine ; les combustibles fossiles se sont formés en millions d'années." },
            { q: "Quelle méthode permet d'estimer la taille d'une population animale sans compter tous les individus ?", correct: "la capture-marquage-recapture", wrongs: ["la datation au carbone 14", "la loi de Wien", "le calcul de l'albédo"], levels: ['terminale'], difficulty: 2, exp: "Si 50 animaux marqués sont relâchés et que 10 % d'une seconde capture sont marqués, la population est estimée à 500." },
            { q: "Selon le modèle de Hardy-Weinberg, quand les fréquences des allèles d'une population restent-elles stables ?", correct: "en l'absence de mutation, de sélection, de migration et de dérive (grande population, unions au hasard)", wrongs: ["quand la population est très petite", "quand la sélection naturelle est forte", "uniquement chez les bactéries"], levels: ['terminale'], difficulty: 3, exp: "Tout écart à l'équilibre de Hardy-Weinberg signale une force évolutive à l'œuvre." },
            { q: "En intelligence artificielle, sur quoi repose l'apprentissage automatique (machine learning) ?", correct: "sur l'entraînement d'un modèle à partir d'un grand nombre de données d'exemple", wrongs: ["sur une liste de règles écrites à la main pour chaque cas", "sur la mémorisation d'une seule réponse", "sur l'utilisation exclusive du GPS"], levels: ['terminale'], difficulty: 2, exp: "Un modèle entraîné sur des données biaisées reproduit ces biais : la qualité des données est essentielle." },
        ],

        eps: [
            { q: "En EPS, à quoi sert l'échauffement avant une activité physique ?", correct: "à préparer progressivement le cœur, les muscles et les articulations à l'effort et limiter les blessures", wrongs: ["à se fatiguer avant de commencer", "à remplacer l'hydratation", "à éliminer les courbatures du lendemain"], levels: ['6eme', '5eme', '4eme', '3eme', '2nde', '1ere', 'terminale'], difficulty: 1, exp: "Un bon échauffement augmente la température du corps et la fréquence cardiaque de manière progressive." },
            { q: "Combien de joueurs chaque équipe a-t-elle sur le terrain au handball (gardien compris) ?", correct: "7", wrongs: ["5", "6", "11"], levels: ['6eme', '5eme', '4eme', '3eme', '2nde'], difficulty: 1, exp: "Au handball : 6 joueurs de champ et 1 gardien, qui seul peut entrer dans sa zone." },
            { q: "Au basket-ball, combien de points vaut un panier marqué derrière la ligne à 3 points ?", correct: "3 points", wrongs: ["2 points", "1 point", "4 points"], levels: ['6eme', '5eme', '4eme', '3eme', '2nde'], difficulty: 1, exp: "Un panier en jeu vaut 2 points, ou 3 derrière la ligne ; un lancer franc vaut 1 point." },
            { q: "Au volley-ball, combien de touches de balle une équipe peut-elle faire au maximum avant de renvoyer le ballon ?", correct: "3", wrongs: ["1", "2", "5"], levels: ['6eme', '5eme', '4eme', '3eme', '2nde', '1ere', 'terminale'], difficulty: 1, exp: "Classiquement : réception (manchette), passe, attaque. Un même joueur ne peut pas toucher deux fois de suite (hors contre)." },
            { q: "En badminton, en combien de points se joue un set (sauf prolongation) ?", correct: "21 points", wrongs: ["11 points", "15 points", "25 points"], levels: ['5eme', '4eme', '3eme', '2nde', '1ere', 'terminale'], difficulty: 2, exp: "Un set se gagne à 21 avec 2 points d'écart (plafond à 30). En tennis de table, c'est 11 points." },
            { q: "En tennis de table, en combien de points se joue une manche ?", correct: "11 points", wrongs: ["15 points", "21 points", "7 points"], levels: ['5eme', '4eme', '3eme', '2nde', '1ere', 'terminale'], difficulty: 2, exp: "Une manche se gagne à 11 avec 2 points d'écart ; le service change tous les 2 points." },
            { q: "Quelle formule simple donne une estimation de la fréquence cardiaque maximale ?", correct: "220 − âge (en battements par minute)", wrongs: ["100 + âge", "60 × âge", "180 − poids"], levels: ['4eme', '3eme', '2nde', '1ere', 'terminale'], difficulty: 2, exp: "À 15 ans, la FC max est d'environ 205 bpm. Ce n'est qu'une estimation : elle varie selon les personnes." },
            { q: "Que signifie le sigle VMA, utilisé pour construire un entraînement de course ?", correct: "Vitesse maximale aérobie", wrongs: ["Volume musculaire actif", "Vitesse moyenne autorisée", "Valeur maximale d'adrénaline"], levels: ['3eme', '2nde', '1ere', 'terminale'], difficulty: 2, exp: "La VMA est la vitesse à laquelle on consomme le maximum d'oxygène ; on s'entraîne souvent à un pourcentage de sa VMA." },
            { q: "Comment bien s'hydrater pendant un effort prolongé ?", correct: "boire régulièrement de petites quantités d'eau, avant d'avoir soif", wrongs: ["boire un litre d'un coup à la fin", "ne rien boire pour ne pas être gêné", "boire uniquement des sodas sucrés"], levels: ['6eme', '5eme', '4eme', '3eme', '2nde', '1ere', 'terminale'], difficulty: 1, exp: "La soif est un signal tardif : une perte d'eau de 2 % du poids du corps réduit déjà les performances." },
            { q: "Quelle attestation, préparée à l'école et au collège, certifie qu'un élève sait se déplacer dans l'eau en sécurité ?", correct: "l'attestation du savoir-nager en sécurité (ASSN)", wrongs: ["le brevet de secourisme PSC1", "le diplôme national du brevet", "le permis bateau"], levels: ['6eme', '5eme'], difficulty: 2, exp: "L'ASSN valide notamment l'entrée dans l'eau, le déplacement, l'immersion et le maintien sur place." },
            { q: "En course d'orientation, quels outils utilise-t-on pour trouver les balises ?", correct: "une carte et une boussole", wrongs: ["un chronomètre et un sifflet", "un plot et un témoin", "une raquette et un volant"], levels: ['6eme', '5eme', '4eme', '3eme', '2nde'], difficulty: 1, exp: "On oriente la carte vers le nord grâce à la boussole, puis on choisit un itinéraire vers chaque balise." },
            { q: "En athlétisme, quel objet les coureurs d'un relais se transmettent-ils ?", correct: "un témoin", wrongs: ["un dossard", "un plot", "un volant"], levels: ['6eme', '5eme', '4eme', '3eme'], difficulty: 1, exp: "Le témoin doit être transmis dans la zone de transmission, sinon l'équipe est disqualifiée." },
            { q: "Qui a rénové les Jeux olympiques modernes, dont la première édition a eu lieu à Athènes en 1896 ?", correct: "Pierre de Coubertin", wrongs: ["Jules Ferry", "Louis Pasteur", "Jean Jaurès"], levels: ['4eme', '3eme', '2nde', '1ere', 'terminale'], difficulty: 1, exp: "Pierre de Coubertin a fondé le Comité international olympique (CIO) en 1894." },
            { q: "Que représentent les cinq anneaux entrelacés du drapeau olympique ?", correct: "l'union des cinq continents", wrongs: ["les cinq sports olympiques d'origine", "les cinq premières villes hôtes", "les cinq valeurs du sport"], levels: ['6eme', '5eme', '4eme', '3eme', '2nde', '1ere', 'terminale'], difficulty: 1, exp: "Les couleurs des anneaux et le fond blanc permettaient de composer les drapeaux de toutes les nations de l'époque." },
            { q: "Quel est le rôle du retour au calme à la fin d'une séance ?", correct: "faire redescendre progressivement la fréquence cardiaque et favoriser la récupération", wrongs: ["augmenter la vitesse maximale", "remplacer l'échauffement de la séance suivante", "provoquer des courbatures utiles"], levels: ['4eme', '3eme', '2nde', '1ere', 'terminale'], difficulty: 1, exp: "Marche, footing lent, respiration et étirements doux aident l'organisme à récupérer." },
            { q: "Quelle filière énergétique est surtout sollicitée lors d'une course longue à allure modérée (plus de 3 minutes) ?", correct: "la filière aérobie, qui utilise le dioxygène", wrongs: ["la filière anaérobie alactique", "aucune, le corps n'utilise pas d'énergie", "uniquement l'énergie des os"], levels: ['2nde', '1ere', 'terminale'], difficulty: 3, exp: "Un sprint de quelques secondes sollicite la filière anaérobie alactique ; l'endurance repose sur l'aérobie." },
            { q: "Pourquoi le dopage est-il interdit dans le sport ?", correct: "il met en danger la santé du sportif et fausse l'équité de la compétition", wrongs: ["parce qu'il est trop cher", "parce qu'il ralentit les sportifs", "il n'est interdit qu'aux Jeux olympiques"], levels: ['3eme', '2nde', '1ere', 'terminale'], difficulty: 1, exp: "En France, l'Agence française de lutte contre le dopage (AFLD) organise les contrôles." },
            { q: "Combien de joueurs une équipe de rugby à XV aligne-t-elle sur le terrain ?", correct: "15", wrongs: ["11", "13", "7"], levels: ['6eme', '5eme', '4eme', '3eme', '2nde'], difficulty: 1, exp: "Le rugby à XV compte 15 joueurs, le rugby à XIII 13 et le rugby à 7 (olympique) 7." },
        ],

        lca: [
            { q: "Dans la mythologie grecque, qui est le roi des dieux, que les Romains appellent Jupiter ?", correct: "Zeus", wrongs: ["Hadès", "Arès", "Hermès"], levels: ['5eme', '4eme', '3eme'], difficulty: 1, exp: "Zeus règne sur l'Olympe et manie la foudre ; Hadès règne sur les Enfers." },
            { q: "Quelle déesse grecque de la sagesse et de la guerre stratégique correspond à Minerve chez les Romains ?", correct: "Athéna", wrongs: ["Aphrodite", "Héra", "Artémis"], levels: ['5eme', '4eme', '3eme'], difficulty: 1, exp: "Athéna, née tout armée de la tête de Zeus, protège la ville d'Athènes ; sa chouette est son symbole." },
            { q: "Quel héros, roi d'Ithaque, met dix ans à rentrer chez lui après la guerre de Troie ?", correct: "Ulysse", wrongs: ["Achille", "Hector", "Persée"], levels: ['5eme', '4eme', '3eme', '2nde'], difficulty: 1, exp: "Son voyage est raconté dans l'Odyssée, attribuée à Homère." },
            { q: "Quelle épopée latine de Virgile raconte le voyage d'Énée, Troyen dont les descendants fonderont Rome ?", correct: "l'Énéide", wrongs: ["l'Iliade", "les Métamorphoses", "la Guerre des Gaules"], levels: ['4eme', '3eme', '2nde', '1ere', 'terminale'], difficulty: 2, exp: "Virgile l'écrit sous Auguste : l'Énéide donne à Rome une origine troyenne et glorieuse." },
            { q: "Selon la légende, en quelle année Romulus a-t-il fondé Rome ?", correct: "753 av. J.-C.", wrongs: ["476 apr. J.-C.", "44 av. J.-C.", "1453"], levels: ['5eme', '4eme', '3eme'], difficulty: 1, exp: "Romulus et Rémus, jumeaux allaités par une louve, sont les fondateurs légendaires de Rome." },
            { q: "Le mot « hippodrome » vient du grec : que signifie la racine « hippos » ?", correct: "cheval", wrongs: ["course", "fleuve", "grand"], levels: ['5eme', '4eme', '3eme'], difficulty: 1, exp: "Hippos (cheval) + dromos (course) : on retrouve hippos dans hippopotame (« cheval du fleuve »)." },
            { q: "Quel est le sens du mot latin « aqua », que l'on retrouve dans aquarium ou aqueduc ?", correct: "l'eau", wrongs: ["le feu", "la terre", "l'air"], levels: ['5eme', '4eme', '3eme'], difficulty: 1, exp: "Un aqueduc (aqua + ducere, « conduire ») amenait l'eau jusqu'aux villes romaines." },
            { q: "La racine grecque « khronos », présente dans « chronologie » et « chronomètre », signifie :", correct: "le temps", wrongs: ["la mesure", "l'ordre", "la parole"], levels: ['5eme', '4eme', '3eme', '2nde'], difficulty: 1, exp: "Khronos (temps) + logos (discours, étude) : la chronologie étudie l'ordre des événements dans le temps." },
            { q: "D'où vient le mot « alphabet » ?", correct: "des deux premières lettres grecques : alpha et bêta", wrongs: ["du nom d'un roi phénicien", "du latin « alba », blanc", "des deux dernières lettres grecques : psi et oméga"], levels: ['5eme', '4eme', '3eme'], difficulty: 1, exp: "L'alphabet grec, inspiré de l'alphabet phénicien, a lui-même inspiré l'alphabet latin." },
            { q: "En latin, quel cas exprime la fonction sujet du verbe ?", correct: "le nominatif", wrongs: ["l'accusatif", "le génitif", "l'ablatif"], levels: ['4eme', '3eme', '2nde'], difficulty: 2, exp: "Rosa (nominatif) est sujet ; rosam (accusatif) est COD ; rosae (génitif) est complément du nom." },
            { q: "En latin, quel cas marque le plus souvent le complément d'objet direct ?", correct: "l'accusatif", wrongs: ["le nominatif", "le datif", "le vocatif"], levels: ['4eme', '3eme', '2nde', '1ere'], difficulty: 2, exp: "Puella rosam amat : « la jeune fille aime la rose » ; rosam est à l'accusatif." },
            { q: "Que signifie le sigle romain SPQR ?", correct: "Senatus Populusque Romanus, « le Sénat et le peuple romain »", wrongs: ["Sa Puissance Quintus Romulus", "Sub Pace Quies Romae", "Senatus Pro Quaestore Romano"], levels: ['5eme', '4eme', '3eme', '2nde'], difficulty: 2, exp: "Le sigle figurait sur les enseignes des légions et les monuments publics." },
            { q: "Quelle éruption a enseveli Pompéi en 79 apr. J.-C. ?", correct: "celle du Vésuve", wrongs: ["celle de l'Etna", "celle du Stromboli", "celle de l'Olympe"], levels: ['5eme', '4eme', '3eme'], difficulty: 1, exp: "Pline le Jeune en a laissé un récit ; les fouilles révèlent la vie quotidienne d'une ville romaine." },
            { q: "Qu'appelle-t-on le « cursus honorum » à Rome ?", correct: "l'ordre des magistratures qu'un citoyen exerce au cours de sa carrière politique (questeur, préteur, consul…)", wrongs: ["le parcours des chars au Circus Maximus", "la liste des dieux honorés au Capitole", "l'entraînement des gladiateurs"], levels: ['2nde', '1ere', 'terminale'], difficulty: 2, exp: "Les deux consuls, élus pour un an, sont au sommet du cursus honorum sous la République." },
            { q: "Quel poète latin a écrit « Carpe diem » (« cueille le jour ») ?", correct: "Horace", wrongs: ["Ovide", "César", "Cicéron"], levels: ['2nde', '1ere', 'terminale'], difficulty: 2, exp: "Le vers des Odes invite à profiter du moment présent sans compter sur le lendemain." },
            { q: "Quel orateur romain a prononcé les Catilinaires (« Quousque tandem… ») contre une conjuration en 63 av. J.-C. ?", correct: "Cicéron", wrongs: ["Sénèque", "Virgile", "Auguste"], levels: ['2nde', '1ere', 'terminale'], difficulty: 2, exp: "Consul en 63 av. J.-C., Cicéron dénonce Catilina devant le Sénat : c'est un modèle de rhétorique." },
            { q: "Quels philosophes sont associés au stoïcisme ?", correct: "Sénèque, Épictète et Marc Aurèle", wrongs: ["Épicure et Lucrèce", "Platon et Aristote", "Homère et Hésiode"], levels: ['1ere', 'terminale'], difficulty: 2, exp: "Le stoïcisme distingue ce qui dépend de nous de ce qui n'en dépend pas ; Épicure et Lucrèce sont épicuriens." },
            { q: "Quel dramaturge grec a écrit la tragédie Œdipe roi ?", correct: "Sophocle", wrongs: ["Aristophane", "Plaute", "Térence"], levels: ['2nde', '1ere', 'terminale'], difficulty: 2, exp: "Sophocle, Eschyle et Euripide sont les grands tragiques ; Aristophane est l'auteur comique d'Athènes." },
            { q: "À Athènes, comment s'appelle l'assemblée des citoyens qui vote les lois ?", correct: "l'Ecclésia", wrongs: ["le Sénat", "le Forum", "la Curie"], levels: ['5eme', '4eme', '3eme', '2nde', '1ere'], difficulty: 2, exp: "Elle se réunit sur la colline de la Pnyx ; seuls les citoyens (hommes libres nés de parents athéniens) y votent." },
        ]
    };

    /* ==========================================================================
       3. FILTRAGE PAR CLASSE, MULTI-FORMATS (6 TYPES), DIFFICULTÉ & VARIANTES LAZY
       ========================================================================== */

    const _Curriculum = (() => {
        if (typeof globalThis !== 'undefined' && globalThis.Curriculum) return globalThis.Curriculum;
        if (typeof window !== 'undefined' && window.Curriculum) return window.Curriculum;
        if (typeof require === 'function') {
            try { return require('./core/curriculum.js'); } catch { return null; }
        }
        return null;
    })();

    const _Expander = (() => {
        if (typeof globalThis !== 'undefined' && globalThis.QuestionExpander) return globalThis.QuestionExpander;
        if (typeof window !== 'undefined' && window.QuestionExpander) return window.QuestionExpander;
        if (typeof require === 'function') {
            try { return require('./core/question-expander.js'); } catch { return null; }
        }
        return null;
    })();

    /** Ensembles disjoints des niveaux par cycle (invariants d'étanchéité Collège ↔ Lycée/BTS). */
    const COLLEGE_LEVEL_SET = new Set(['6eme', '5eme', '4eme', '3eme']);
    const LYCEE_LEVEL_SET = new Set(['2nde', '1ere', 'terminale', 'bts1', 'bts2']);

    /**
     * Voisins pédagogiques immédiats autorisés uniquement si une classe exacte
     * dispose de moins de 10 entrées dédiées dans FACT_BANKS.
     * Empêche toute fuite entre classes éloignées (jamais 6e↔3e ni 2nde↔BTS2).
     */
    const GRADE_NEIGHBORS = Object.freeze({
        '6eme': ['5eme'],
        '5eme': ['6eme', '4eme'],
        '4eme': ['5eme', '3eme'],
        '3eme': ['4eme'],
        '2nde': ['1ere'],
        '1ere': ['2nde', 'terminale'],
        terminale: ['1ere'],
        bts1: ['bts2', 'terminale'],
        bts2: ['bts1'],
    });

    /** Matières disposant d'un générateur procédural alternant avec `FACT_BANKS`. */
    const HAS_PROCEDURAL_SET = new Set([
        'francais', 'anglais', 'allemand', 'espagnol', 'arts', 'histoire', 'geo', 'svt',
        'physique', 'chimie', 'techno', 'emc', 'philo', 'nsi', 'ses', 'hggsp',
        'si', 'msgn', 'droit_eco', 'mercatique', 'i2d', 'sin', 'cybersecurite',
        'reseaux', 'electronique', 'stss', 'biotech', 'design', 'hotellerie',
        'agronomie', 'spectacle', 'hlp', 'dev_bdd', 'commerce', 'comptabilite',
        'electrotech', 'biopathologie', 'spcl', 'rh_comm', 'architecture_habitat',
        'llce', 'pse',
    ]);

    /** Caches mémoire internes : viviers filtrés par (matière, niveau) et decks mélangés (plafonnés à 500 clés). */
    const _niveauBankCache = new Map();
    const _shuffledDeckCache = new Map();

    /**
     * Normalise les alias historiques d'identifiants de matière vers leur clé
     * canonique interne (`technologie` → `techno`, `deutsch` → `allemand`).
     *
     * @param {string} subjectId - Identifiant brut de la matière.
     * @returns {string} Clé canonique dans `FACT_BANKS` et `HAS_PROCEDURAL_SET`.
     */
    function canonicalSubjectId(subjectId) {
        const s = String(subjectId || '');
        if (s === 'technologie') return 'techno';
        if (s === 'deutsch') return 'allemand';
        return s;
    }

    /**
     * Filtre la banque factuelle (`FACT_BANKS`) pour une classe exacte avec mise en cache.
     * Priorise strictement la classe demandée (seuil >= 10), complète au besoin uniquement
     * par les classes immédiatement voisines (`GRADE_NEIGHBORS`) sans jamais mélanger
     * Collège ↔ Lycée ni classes éloignées (6e ↔ 3e, 2nde ↔ BTS2).
     *
     * @param {string} subjectId - Identifiant ou alias de la matière.
     * @param {string} niveau - Niveau scolaire cible (brut ou normalisé).
     * @returns {Array<Object>} Liste des entrées factuelles éligibles pour ce niveau.
     */
    function getQuestionsForNiveau(subjectId, niveau) {
        const canonId = canonicalSubjectId(subjectId);
        const norm = normalizeNiveau(niveau);
        const cacheKey = canonId + '::' + norm;
        const cached = _niveauBankCache.get(cacheKey);
        if (cached) return cached;

        const fullBank = FACT_BANKS[canonId] || [];
        const band = bandForNiveau(norm);
        const sameCycleSet = band === 'lycee' ? LYCEE_LEVEL_SET : COLLEGE_LEVEL_SET;
        const neighbors = new Set(GRADE_NEIGHBORS[norm] || []);

        const hasLevel = (q, target) => Array.isArray(q.levels) ? q.levels.includes(target) : q.level === target;
        const inNeighbors = (q) => {
            if (Array.isArray(q.levels)) return q.levels.some(l => neighbors.has(l));
            return neighbors.has(q.level);
        };
        const inSameCycle = (q) => {
            if (Array.isArray(q.levels)) {
                return q.levels.some(l => l === band || sameCycleSet.has(l));
            }
            return q.level === band || sameCycleSet.has(q.level);
        };

        // 1. Questions correspondant exactement à la classe (étanchéité stricte dès >= 4 questions ;
        //    QuestionExpander assure la diversité combinatoire sur 300+ niveaux par classe)
        const exact = fullBank.filter(q => hasLevel(q, norm));
        let res;
        if (exact.length >= 4) {
            res = exact;
        } else {
            // 2. Compléter uniquement par les classes immédiatement voisines dans le même cycle
            const neighborExtras = fullBank.filter(q => !hasLevel(q, norm) && inNeighbors(q));
            const combined = exact.concat(neighborExtras);
            if (combined.length >= 8) {
                res = combined;
            } else {
                // 3. Repli cycle identique uniquement si la matière est très spécifique
                const sameCycleExtras = fullBank.filter(q => !combined.includes(q) && inSameCycle(q));
                const cycleCombined = combined.concat(sameCycleExtras);
                res = cycleCombined.length > 0 ? cycleCombined : fullBank;
            }
        }
        _niveauBankCache.set(cacheKey, res);
        return res;
    }

    /**
     * Calcule une signature textuelle normalisée (minuscules, sans accents ni ponctuation)
     * permettant d'identifier de manière fiable deux questions équivalentes pour l'anti-répétition.
     * Inclut `items` pour distinguer les exercices d'association (`drag_and_drop`).
     *
     * @param {Object} lesson - Objet leçon (`type`, `q`, `textWithBlanks`, `items`).
     * @returns {string} Signature normalisée, ou chaîne vide si entrée invalide.
     */
    function questionSignature(lesson) {
        if (!lesson || typeof lesson !== 'object') return '';
        const raw = [
            lesson.type || 'qcm',
            lesson.q || '',
            lesson.textWithBlanks || '',
            Array.isArray(lesson.items) ? lesson.items.join(',') : '',
        ].join('|');
        return raw
            .toLowerCase()
            .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
            .replace(/[^a-z0-9|]+/g, ' ')
            .trim();
    }

    /* --- Helpers de qualité pédagogique : chapitres, difficulté & explications --- */

    function _normTokens(str) {
        return String(str || '')
            .toLowerCase()
            .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
            .replace(/[^a-z0-9]+/g, ' ')
            .trim()
            .split(/\s+/)
            .filter(w => w.length >= 4);
    }

    /**
     * Racine simplifiée d'un mot français (pluriels et suffixes courants) pour que
     * « équations », « équation » et « équationnel » se rejoignent. Volontairement
     * grossière : elle ne sert qu'à rapprocher un énoncé d'un intitulé de chapitre.
     */
    function _stemFr(word) {
        const w = String(word || '');
        const cut = w.replace(/(ements|ement|ations|ation|iques|ique|ites|ite|eurs|euse|eur|aux|ales|ale|es|s|e)$/, '');
        return (cut.length >= 4 ? cut : w).slice(0, 7);
    }

    /** Mots trop génériques pour départager deux chapitres. */
    const CHAPTER_STOPWORDS = new Set(['dans', 'avec', 'pour', 'leurs', 'entre', 'quel', 'quelle', 'quels', 'quelles',
        'niveau', 'cette', 'sont', 'comment', 'appelle', 'reponse', 'bonne', 'vrai', 'faux', 'affirmation', 'parmi',
        'suivant', 'suivante', 'notion', 'notions', 'theme', 'exact', 'exacte', 'proposee', 'introduction', 'base', 'bases']);

    /**
     * Mots-clés supplémentaires par identifiant de chapitre (`Curriculum.PROGRAMS`),
     * pour les chapitres dont l'intitulé officiel ne contient pas le vocabulaire des
     * énoncés (ex. « Résous l'équation » → chapitre « Développement, factorisation et équations »).
     */
    const CHAPTER_HINTS = Object.freeze({
        'nombres-decimaux': ['combien font', 'addition', 'soustraction', 'multiplication', 'division', 'decimal', 'arrondi'],
        'fractions-partage': ['fraction', 'quart', 'moitie', 'tiers', 'numerateur', 'denominateur'],
        'aires-perimetres': ['perimetre', 'aire', 'volume', 'centimetre', 'metre', 'conversion'],
        'priorites-relatifs': ['relatif', 'priorite', 'calcule', 'oppose'],
        'angles-triangles': ['triangle', 'angle', 'symetrique', 'symetrie'],
        'puissances-fractions': ['puissance', 'produit', 'notation scientifique'],
        'pythagore': ['hypotenuse', 'pythagore', 'racine carree', 'rectangle'],
        'equations-1er': ['developpe', 'distributivite', 'equation', 'litteral'],
        'thales-cosinus': ['cosinus', 'thales', 'semblable'],
        'vitesse-volumes': ['vitesse', 'km/h', 'debit', 'volume'],
        'identites-equations': ['equation', 'resous', 'developpe', 'factorise', 'identite remarquable', 'solution'],
        'fonctions-lineaires': ['fonction', 'affine', 'lineaire', 'image', 'pourcentage', 'remise', 'coefficient directeur'],
        'trigonometrie-thales': ['thales', 'cosinus', 'sinus', 'tangente', 'trigonometrie'],
        'arithmetique-pgcd': ['premier', 'diviseur', 'pgcd', 'multiple', 'divisible', 'decomposition'],
        'probabilites-brevet': ['probabilite', 'statistique', 'moyenne', 'mediane', 'tirage', 'urne', 'sphere', 'pyramide'],
        'fonctions-ref': ['fonction', 'image', 'carre', 'inverse', 'variation', 'produit nul'],
        'statistiques-probas': ['evolution', 'taux', 'probabilite', 'echantillon', 'frequence'],
        'vecteurs-droites': ['vecteur', 'milieu', 'coordonnee', 'droite', 'colineaire'],
        'ensembles-intervalles': ['intervalle', 'inequation', 'racine', 'valeur absolue', 'reel', '√'],
        'second-degre': ['discriminant', 'trinome', 'second degre', 'racines'],
        'derivation': ['derivee', 'tangente', 'derivation', 'nombre derive'],
        'suites-numeriques': ['suite', 'raison', 'terme'],
        'exponentielle-trigo': ['cercle trigonometrique', 'exponentielle', 'cosinus', 'sinus', 'radian'],
        'probas-conditionnelles': ['conditionnelle', 'produit scalaire', 'arbre'],
        'limites-continuite': ['limite', 'continuite', 'exponentielle', 'asymptote'],
        'logarithme-primitives': ['logarithme', 'primitive', 'integrale', 'ln(', 'e^(', 'derivee'],
        'loi-binomiale': ['binomiale', 'p_a(b)', 'p(a ∩', 'coefficient binomial', 'parmi', 'conditionnelle', 'combinaison'],
        'matrices-systemes': ['matrice', 'determinant', 'systeme'],
        'stats-probas-bts': ['esperance', 'capital', 'valeur acquise', 'binomiale', 'taux', 'evolution', 'statistique'],
        'logique-boole-graphes': ['modulo', 'booleen', 'graphe', 'congru'],
        'fonctions-derivation-bts': ['derivee', 'integrale', 'complexe', 'module'],
        'fourier-signal': ['modulo', 'complexe', 'module |z|', 'frequence', 'signal'],
        'optimisation-fiabilite': ['capital', 'taux', 'fiabilite', 'determinant', 'matrice'],
        'lois-continues': ['esperance', 'binomiale', 'loi normale', 'intervalle de confiance'],
        'calcul-integral-laplace': ['integrale', 'primitive', 'derivee', 'differentielle'],
    });

    /** Ensemble des racines d'un texte, sans mots vides. */
    function _stemSet(str) {
        const out = new Set();
        for (const t of _normTokens(str)) {
            if (!CHAPTER_STOPWORDS.has(t)) out.add(_stemFr(t));
        }
        return out;
    }

    /** Libellé de la séquence de repli pour les questions qu'aucun chapitre ne reconnaît. */
    const REVISION_MIXTE = Object.freeze({ id: 'revision-mixte', label: 'Révision mixte' });

    /** Retire le suffixe de numérotation « · n/m » hérité des anciens imports. */
    function stripChapterNumbering(label) {
        return String(label || '').replace(/\s*·\s*\d+\s*\/\s*\d+\s*$/, '').trim();
    }

    /**
     * Classe une leçon/question dans un chapitre officiel de la classe.
     *
     * Ordre : `sequenceId` explicite → intitulé de chapitre exact → mots-clés (racines
     * françaises + `CHAPTER_HINTS`). Sans aucun indice, renvoie `null` plutôt
     * qu'un chapitre au hasard.
     *
     * @param {string} subjectId - Matière.
     * @param {string} niveau - Classe.
     * @param {Object} lesson - Leçon (`q`, `exp`, `title`, `opts`, `items`, `sequenceId`, `chapter`).
     * @param {{ ignoreChapter?: boolean }} [options] - `ignoreChapter` : ne pas faire confiance au chapitre déjà présent (recalcul).
     * @returns {{ id: string, label: string, score: number, method: string }|null}
     */
    function classifyChapter(subjectId, niveau, lesson, options = null) {
        if (!_Curriculum || typeof _Curriculum.getProgramChapters !== 'function') return null;
        const chapters = _Curriculum.getProgramChapters(canonicalSubjectId(subjectId), normalizeNiveau(niveau));
        if (!Array.isArray(chapters) || chapters.length === 0 || !lesson) return null;
        const ignoreChapter = Boolean(options && options.ignoreChapter);

        if (lesson.sequenceId) {
            const sid = String(lesson.sequenceId).toLowerCase();
            const hit = chapters.find(ch => String(ch.id).toLowerCase() === sid);
            if (hit) return { id: hit.id, label: hit.label, score: 100, method: 'sequenceId' };
        }
        if (!ignoreChapter && typeof lesson.chapter === 'string' && lesson.chapter.trim()) {
            const key = stripChapterNumbering(lesson.chapter).toLowerCase();
            const hit = chapters.find(ch => String(ch.label).toLowerCase().trim() === key);
            if (hit) return { id: hit.id, label: hit.label, score: 100, method: 'label' };
        }

        const parts = [lesson.title && !/^Niveau \d+$/i.test(lesson.title) ? stripChapterNumbering(lesson.title) : '', lesson.q, lesson.exp];
        if (Array.isArray(lesson.opts)) parts.push(lesson.opts.join(' '));
        if (Array.isArray(lesson.items)) parts.push(lesson.items.join(' '));
        const raw = parts.join(' ');
        const textStems = _stemSet(raw);
        const flat = ' ' + raw.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9/√()∩_]+/g, ' ') + ' ';

        let best = null;
        let bestScore = 0;
        for (const ch of chapters) {
            let score = 0;
            for (const st of _stemSet(ch.label + ' ' + String(ch.id).replace(/-/g, ' '))) {
                if (textStems.has(st)) score += 2;
            }
            const hints = CHAPTER_HINTS[ch.id];
            if (hints) {
                for (const h of hints) {
                    if (flat.includes(' ' + h)) score += 3;
                }
            }
            if (score > bestScore) {
                bestScore = score;
                best = ch;
            }
        }
        return best ? { id: best.id, label: best.label, score: bestScore, method: 'keywords' } : null;
    }

    /** Associe une leçon au chapitre officiel le plus pertinent, ou à « Révision mixte » à défaut. */
    function resolveChapterForLesson(subjectId, niveau, lesson) {
        if (lesson && typeof lesson.chapter === 'string' && lesson.chapter.trim() && !lesson.sequenceId) {
            return stripChapterNumbering(lesson.chapter);
        }
        if (!_Curriculum || typeof _Curriculum.getProgramChapters !== 'function') return '';
        const chapters = _Curriculum.getProgramChapters(subjectId, niveau);
        if (!Array.isArray(chapters) || chapters.length === 0) return '';
        const found = classifyChapter(subjectId, niveau, lesson);
        return found ? found.label : REVISION_MIXTE.label;
    }

    /** Calibre la difficulté (1 = Fondamentaux, 2 = Application, 3 = Approfondissement). */
    function computeLessonDifficulty(lesson, index, targetDifficulty) {
        if (targetDifficulty && targetDifficulty >= 1 && targetDifficulty <= 3) {
            return Math.round(targetDifficulty);
        }
        if (lesson && Number.isInteger(lesson.difficulty) && lesson.difficulty >= 1 && lesson.difficulty <= 3) {
            // Sur les niveaux avancés (>= 45), rehausser progressivement au palier 3 si adapté
            if (index >= 45 && lesson.difficulty === 2) return 3;
            return lesson.difficulty;
        }
        const t = (lesson && lesson.type) || 'qcm';
        let base = index < 20 ? 1 : (index < 45 ? 2 : 3);
        if (index >= 15 && index % 15 === 14) base = 3; // Défi palier tous les 15 niveaux
        if (t === 'reponse_courte' || t === 'texte_a_trous' || t === 'drag_and_drop') {
            base = Math.min(3, Math.max(2, base));
        }
        return base;
    }

    /** Garantit une correction pédagogique claire et non triviale (>= 32 caractères). */
    function ensurePedagogicalExp(lesson) {
        const raw = String((lesson && lesson.exp) || '').trim();
        if (raw.length >= 32) return raw;
        const type = (lesson && lesson.type) || 'qcm';
        let answerSummary = '';
        if (type === 'qcm' && Array.isArray(lesson.opts) && Number.isInteger(lesson.correct) && lesson.opts[lesson.correct] !== undefined) {
            answerSummary = `La bonne réponse est « ${lesson.opts[lesson.correct]} ».`;
        } else if (type === 'vrai_faux') {
            answerSummary = lesson.correct ? 'Cette affirmation est exacte.' : 'Cette affirmation est fausse.';
        } else if (type === 'reponse_courte' && Array.isArray(lesson.accepted) && lesson.accepted[0]) {
            answerSummary = `La réponse attendue est « ${lesson.accepted[0]} ».`;
        } else if ((type === 'texte_a_trous' || type === 'texte_a_choix') && Array.isArray(lesson.blanks)) {
            const expected = lesson.blanks.map(b => Array.isArray(b) ? b[0] : b).filter(Boolean).join(', ');
            answerSummary = expected ? `Réponse attendue : ${expected}.` : '';
        }
        if (raw && answerSummary) {
            const sep = /[.!?]$/.test(raw) ? ' ' : '. ';
            const combined = raw + sep + answerSummary;
            return combined.length >= 32 ? combined : combined + ' Retiens bien cette règle de cours.';
        }
        if (raw) {
            return raw + (/\.$/ .test(raw) ? '' : '.') + ' Retiens bien cette règle et sa méthode d\'application.';
        }
        return (answerSummary || 'Réponse vérifiée.') + ' Pense à revoir ce point du programme pour l\'ancrer durablement.';
    }

    /** Attache métadonnées `difficulty`, `chapter` et garantie d'explication pédagogique. */
    function enrichLesson(lesson, subjectId, niveau, index, targetDifficulty) {
        if (!lesson || typeof lesson !== 'object') return lesson;
        const out = { ...lesson };
        out.difficulty = computeLessonDifficulty(out, index, targetDifficulty);
        out.chapter = resolveChapterForLesson(subjectId, niveau, out);
        if (!out.title || /^Niveau \d+$/.test(out.title)) {
            out.title = out.chapter ? `${out.chapter}` : ('Niveau ' + (index + 1));
        }
        out.exp = ensurePedagogicalExp(out);
        return out;
    }

    /* --- Builders multi-formats (QCM, Vrai/Faux, Réponse courte, Trous, Choix, Association) --- */

    const LEADING_ARTICLE_RE = /^(le|la|les|l'|un|une|des|du|de la|de l'|the|a|an|der|die|das|el|los|las)\s+/i;

    function _escapeRegex(s) {
        return String(s || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }

    function _stripArticle(s) {
        return String(s || '').trim().replace(LEADING_ARTICLE_RE, '').trim();
    }

    function _stripParens(s) {
        return String(s || '').replace(/\s*\([^)]*\)\s*/g, ' ').replace(/\s+/g, ' ').trim();
    }

    function _shortAnswerCandidates(correctStr) {
        const raw = String(correctStr || '').trim();
        if (!raw || raw.length < 1 || raw.length > 28) return null;
        if (/[→;\/]/.test(raw)) return null;
        const noParen = _stripParens(raw);
        const words = noParen.split(/\s+/).filter(Boolean);
        if (words.length === 0 || words.length > 3) return null;
        const set = new Set();
        const add = (v) => {
            const c = String(v || '').trim();
            if (c && c.length >= 1) set.add(c);
        };
        add(raw);
        add(noParen);
        add(_stripArticle(raw));
        add(_stripArticle(noParen));
        return Array.from(set);
    }

    function _shortPromptLabel(q) {
        let s = String(q || '').trim()
            .replace(/\?+$/, '')
            .replace(/^(En [a-zà-ÿ'’\s-]+,\s*)/i, '');
        if (s.length <= 68) return s;
        const cut = s.slice(0, 65);
        const sp = cut.lastIndexOf(' ');
        return (sp > 30 ? cut.slice(0, sp) : cut) + '…';
    }

    function buildVraiFauxFromFact(fact, index, rng, forceMode) {
        const cleanWrongs = uniqueStringWrongs(fact.correct, fact.wrongs || []);
        const isTrue = forceMode === 'true' ? true : (forceMode === 'false' ? false : rng() < 0.5);
        const proposed = isTrue ? fact.correct : cleanWrongs[0];
        const expBase = String(fact.exp || '').trim();
        const exp = isTrue
            ? `Vrai : « ${fact.correct} » est bien la bonne réponse. ${expBase}`
            : `Faux : la bonne réponse est « ${fact.correct} » (et non « ${proposed} »). ${expBase}`;
        return {
            type: 'vrai_faux',
            title: 'Niveau ' + (index + 1),
            q: `Vrai ou Faux ? ${fact.q} → Réponse proposée : « ${proposed} ».`,
            correct: isTrue,
            difficulty: fact.difficulty || 1,
            hint: fact.hint || 'Lis attentivement la proposition et vérifie si elle correspond exactement au cours.',
            exp: exp.trim(),
        };
    }

    function buildShortAnswerFromFact(fact, index) {
        const accepted = _shortAnswerCandidates(fact.correct);
        if (!accepted || accepted.length === 0) return null;
        const main = _stripArticle(_stripParens(fact.correct));
        const firstChar = main ? main[0].toUpperCase() : '';
        const wordCount = main ? main.split(/\s+/).length : 1;
        return {
            type: 'reponse_courte',
            title: 'Niveau ' + (index + 1),
            q: fact.q,
            accepted,
            difficulty: Math.max(2, fact.difficulty || 2),
            hint: fact.hint || (firstChar ? `Indice : ${wordCount} mot(s), commence par « ${firstChar} ».` : ''),
            exp: fact.exp || `La réponse attendue était : ${fact.correct}.`,
        };
    }

    function buildClozeFromFact(fact, index, rng, mode) {
        const cleanWrongs = uniqueStringWrongs(fact.correct, fact.wrongs || []);
        const exp = String(fact.exp || '').trim();
        const rawCorrect = String(fact.correct || '').trim();
        const core = _stripParens(rawCorrect);
        const coreNoArt = _stripArticle(core);

        // 1. Essayer de bâtir une phrase naturelle à partir de l'explication si la réponse y figure verbatim
        let textWithBlanks = '';
        let blankTarget = '';
        const candidates = [rawCorrect, core, coreNoArt].filter(c => c.length >= 2 && c.length <= 32);
        for (const cand of candidates) {
            const re = new RegExp(`(^|[\\s«"'(\\[])(${_escapeRegex(cand)})(?=$|[\\s»"')\\].,;:!?])`, 'i');
            if (exp && re.test(exp)) {
                textWithBlanks = exp.replace(re, '$1___');
                blankTarget = (exp.match(re) || [])[2] || cand;
                break;
            }
        }

        if (mode === 'texte_a_trous') {
            const blankMatches = textWithBlanks ? (textWithBlanks.match(/_{3,}|\[_{3,}\]/g) || []) : [];
            if (!textWithBlanks || blankMatches.length !== 1 || !blankTarget || blankTarget.length > 24 || blankTarget.split(/\s+/).length > 2) {
                return null;
            }
            const accepted = _shortAnswerCandidates(blankTarget) || [blankTarget];
            return {
                type: 'texte_a_trous',
                title: 'Niveau ' + (index + 1),
                q: `Complète la notion de cours : ${fact.q}`,
                textWithBlanks,
                blanks: [accepted],
                distractors: cleanWrongs.map(w => _stripParens(w)).filter(Boolean).slice(0, 3),
                difficulty: Math.max(2, fact.difficulty || 2),
                hint: fact.hint || `Indice : le terme manquant commence par « ${blankTarget[0].toUpperCase()} ».`,
                exp: fact.exp || `Le terme attendu était : ${blankTarget}.`,
            };
        }

        // Mode texte_a_choix (menu déroulant contextualisé) — invariants stricts :
        // 1) exactement 1 trou ___
        // 2) toutes les propositions doivent être courtes (<= 40 car.) pour ne jamais faire déborder le <select>
        // 3) jamais de répétition de l'énoncé entre `q` et `textWithBlanks`
        const qBlanks = (String(fact.q || '').match(/_{3,}|\[_{3,}\]/g) || []).length;
        const expBlanks = textWithBlanks ? (textWithBlanks.match(/_{3,}|\[_{3,}\]/g) || []).length : 0;
        let target = rawCorrect;
        let promptSentence = '';
        let headerQ = '';
        if (expBlanks === 1 && blankTarget) {
            headerQ = String(fact.q || '').replace(/_{3,}|\[_{3,}\]/g, '(…)').trim();
            promptSentence = textWithBlanks;
            target = blankTarget;
        } else if (qBlanks === 1) {
            headerQ = 'Complète la phrase en choisissant la bonne réponse :';
            promptSentence = String(fact.q).trim();
            target = rawCorrect;
        } else {
            headerQ = String(fact.q || '').replace(/_{3,}|\[_{3,}\]/g, '(…)').trim();
            promptSentence = 'Réponse attendue : ___.';
            target = rawCorrect;
        }
        if ((promptSentence.match(/_{3,}|\[_{3,}\]/g) || []).length !== 1) return null;
        const wrongChoices = cleanWrongs.map(w => (target === coreNoArt && blankTarget) ? _stripArticle(_stripParens(w)) || w : w);
        const uniqueChoices = uniqueStringWrongs(target, wrongChoices);
        const allChoices = [target, ...uniqueChoices];
        // Les réponses longues (phrases complètes > 40 car.) doivent rester en QCM multi-lignes, jamais en <select>
        if (allChoices.some(c => String(c || '').length > 40)) return null;
        const { opts } = shuffleOptions(allChoices, 0, rng);
        return {
            type: 'texte_a_choix',
            title: 'Niveau ' + (index + 1),
            q: headerQ,
            textWithBlanks: promptSentence,
            choices: [opts],
            blanks: [[target]],
            difficulty: fact.difficulty || 1,
            hint: fact.hint || '',
            exp: fact.exp || `La bonne réponse était : ${target}.`,
        };
    }

    function buildAssociationFromBank(bank, startSlot, index, rng) {
        if (!Array.isArray(bank) || bank.length < 3) return null;
        const chosen = [];
        const seenItems = new Set();
        const seenTargets = new Set();
        const len = bank.length;
        const pickWithLimit = (maxTargetLen) => {
            for (let step = 0; step < len && chosen.length < 3; step++) {
                const f = bank[(startSlot + step * 3) % len];
                if (!f || !f.q || !f.correct) continue;
                let target = String(f.correct).trim();
                if (!target) continue;
                if (target.length > maxTargetLen) {
                    const stripped = _stripParens(target);
                    if (stripped.length <= maxTargetLen) target = stripped;
                    else continue;
                }
                const item = _shortPromptLabel(f.q);
                const itemKey = item.toLowerCase();
                const targetKey = target.toLowerCase();
                if (!item || seenItems.has(itemKey) || seenTargets.has(targetKey)) continue;
                seenItems.add(itemKey);
                seenTargets.add(targetKey);
                chosen.push({ item, target });
            }
        };
        pickWithLimit(64);
        if (chosen.length < 3) pickWithLimit(120);
        if (chosen.length < 3) return null;
        const items = chosen.map(c => c.item);
        const targetsOrdered = chosen.map(c => c.target);
        const pairs = {};
        chosen.forEach(c => { pairs[c.item] = c.target; });
        const { opts: shuffledTargets } = shuffleOptions(targetsOrdered, 0, rng);
        const summary = chosen.map(c => `• ${c.item} → ${c.target}`).join(' | ');
        return {
            type: 'drag_and_drop',
            title: 'Niveau ' + (index + 1),
            q: `Associe chaque repère à sa réponse (${_shortPromptLabel(chosen[0].target)} / ${_shortPromptLabel(chosen[1].target)}).`,
            items,
            targets: shuffledTargets,
            pairs,
            difficulty: 2,
            hint: 'Commence par associer la notion dont tu es le plus sûr pour procéder par élimination.',
            exp: `Associations exactes : ${summary}.`,
        };
    }

    /**
     * Transforme occasionnellement un exercice de Mathématiques procédural en
     * Vrai/Faux, Réponse courte, Texte à choix ou Association afin d'offrir
     * une véritable diversité pédagogique sur les 6 formats en Mathématiques.
     */
    function formatMathMultiType(baseLesson, index, norm, variant, targetDifficulty) {
        if (!baseLesson || baseLesson.type !== 'qcm' || !Array.isArray(baseLesson.opts)) {
            return enrichLesson(baseLesson, 'maths', norm, index, targetDifficulty);
        }
        const rng = seededRng(hashSeed(`maths:fmt:${norm}:${index}:v${variant}`));
        const slot = (index + variant * 3) % 10;
        const correctStr = String(baseLesson.opts[baseLesson.correct] ?? '').trim();
        const wrongs = baseLesson.opts.filter((_, idx) => idx !== baseLesson.correct);

        // Si difficulté 1 demandée (remédiation), privilégier QCM / Vrai-Faux / Texte à choix
        let chosen = baseLesson;
        if (slot === 2 || slot === 7) {
            const isTrue = rng() < 0.5;
            const proposed = isTrue ? correctStr : (wrongs[0] || correctStr);
            chosen = {
                type: 'vrai_faux',
                title: baseLesson.title,
                q: `Vrai ou Faux ? ${baseLesson.q} → Résultat proposé : ${proposed}.`,
                correct: isTrue,
                difficulty: targetDifficulty || 1,
                hint: 'Effectue le calcul étape par étape avant de valider.',
                exp: (isTrue
                    ? `Vrai : le résultat exact est bien ${correctStr}. `
                    : `Faux : le résultat exact est ${correctStr} (et non ${proposed}). `) + (baseLesson.exp || ''),
            };
        } else if ((slot === 4 || slot === 9) && targetDifficulty !== 1 && correctStr.length <= 14 && /^[−\-+0-9,./π√a-zA-Z²³\s%]+$/.test(correctStr)) {
            const accepted = [correctStr];
            if (correctStr.includes(',')) accepted.push(correctStr.replace(',', '.'));
            if (correctStr.includes('.')) accepted.push(correctStr.replace('.', ','));
            chosen = {
                type: 'reponse_courte',
                title: baseLesson.title,
                q: baseLesson.q,
                accepted: Array.from(new Set(accepted)),
                difficulty: Math.max(2, targetDifficulty || 2),
                hint: 'Saisis directement la valeur exacte (sans espace superflu).',
                exp: baseLesson.exp || `Le résultat exact est ${correctStr}.`,
            };
        } else if (slot === 6 && baseLesson.opts.every(o => String(o || '').length <= 36)) {
            const { opts } = shuffleOptions(baseLesson.opts, baseLesson.correct, rng);
            chosen = {
                type: 'texte_a_choix',
                title: baseLesson.title,
                q: baseLesson.q,
                textWithBlanks: 'Résultat exact : ___.',
                choices: [opts],
                blanks: [[correctStr]],
                difficulty: targetDifficulty || 1,
                exp: baseLesson.exp || `Le résultat exact est ${correctStr}.`,
            };
        } else if (slot === 8 && targetDifficulty !== 1) {
            // Association de 3 calculs mathématiques distincts
            const c1 = baseLesson;
            const c2 = generateMathLesson(index + 17, norm, variant + 1);
            const c3 = generateMathLesson(index + 31, norm, variant + 2);
            const triples = [c1, c2, c3].map(c => ({
                item: _shortPromptLabel(c.q),
                target: String((c.opts && c.opts[c.correct]) ?? '').trim(),
            }));
            const uniqueItems = new Set(triples.map(t => t.item.toLowerCase()));
            const uniqueTargets = new Set(triples.map(t => t.target.toLowerCase()));
            if (uniqueItems.size === 3 && uniqueTargets.size === 3 && triples.every(t => t.item && t.target)) {
                const pairs = {};
                triples.forEach(t => { pairs[t.item] = t.target; });
                const { opts: shuffledTargets } = shuffleOptions(triples.map(t => t.target), 0, rng);
                chosen = {
                    type: 'drag_and_drop',
                    title: baseLesson.title,
                    q: `Associe chaque calcul à son résultat (${triples[0].target} / ${triples[1].target} / ${triples[2].target}).`,
                    items: triples.map(t => t.item),
                    targets: shuffledTargets,
                    pairs,
                    difficulty: 2,
                    hint: 'Commence par le calcul le plus rapide pour réduire les choix.',
                    exp: `Résultats vérifiés : ${triples.map(t => `${t.item} = ${t.target}`).join(' ; ')}.`,
                };
            }
        }
        // Conserve le chapitre explicite du générateur quel que soit le format final
        if (chosen !== baseLesson && baseLesson.sequenceId && !chosen.sequenceId) {
            chosen = { ...chosen, kind: baseLesson.kind, sequenceId: baseLesson.sequenceId };
        }
        return enrichLesson(chosen, 'maths', norm, index, targetDifficulty);
    }

    /**
     * Génère une leçon pour toute matière hors Mathématiques en alternant de manière
     * déterministe entre générateur procédural (`(safeIndex + safeVariant) % 2 === 1`)
     * et deck factuel multi-formats (`qcm`, `vrai_faux`, `reponse_courte`, `texte_a_trous`,
     * `texte_a_choix`, `drag_and_drop`) enrichi en difficulté et chapitre officiel.
     *
     * @param {string} subjectId - Identifiant de la matière.
     * @param {number} index - Indice du niveau (0-based).
     * @param {string} niveau - Niveau scolaire brut ou normalisé.
     * @param {number} [variant=0] - Numéro de variante.
     * @param {Object|null} [options=null] - Options adaptatives (`{ targetDifficulty }`).
     * @returns {Object} Leçon prête pour le moteur de quiz.
     */
    function generateBankLesson(subjectId, index, niveau, variant = 0, options = null) {
        const canonId = canonicalSubjectId(subjectId);
        const norm = normalizeNiveau(niveau);
        const safeIndex = Math.max(0, Number(index) || 0);
        const safeVariant = Math.max(0, Number(variant) || 0);
        const targetDifficulty = (options && Number.isInteger(options.targetDifficulty)) ? options.targetDifficulty : null;
        const rng = seededRng(hashSeed(canonId + ':' + norm + ':' + safeIndex + ':v' + safeVariant));

        // Pour les matières qui ont un générateur procédural, on alterne entre :
        // - générateur procédural natif (index impair sur les 24 premiers niveaux)
        // - FACT_BANKS multi-formats (index pair sur la passe 0)
        // - QuestionExpander haute capacité (> 600 questions uniques/couple) dès que le vivier tourne ou en alternance
        const hasProcedural = HAS_PROCEDURAL_SET.has(canonId);
        const hasExpander = Boolean(_Expander && typeof _Expander.generateExpandedLesson === 'function' && _Expander.hasDomain(canonId));
        const expanderSlot = safeIndex * 11 + safeVariant * 137 + 1;

        // Intercalage harmonieux de QuestionExpander (1 niveau sur 3 dès le début, et majoritaire au-delà du niveau 30 / variantes >= 2)
        if (hasExpander && ((safeIndex >= 28 && (safeIndex + safeVariant) % 2 === 0) || (safeVariant >= 2 && (safeIndex + safeVariant) % 2 === 1) || ((safeIndex + safeVariant) % 5 === 4))) {
            const expanded = _Expander.generateExpandedLesson(canonId, norm, expanderSlot, targetDifficulty);
            if (expanded) {
                return enrichLesson(expanded, canonId, norm, safeIndex, targetDifficulty);
            }
        }

        const useProcedural = hasProcedural && ((safeIndex + safeVariant) % 2 === 1);

        if (useProcedural) {
            let proc = null;
            if (canonId === 'francais') proc = generateFrenchLesson(safeIndex, norm, safeVariant, rng);
            else if (canonId === 'anglais') proc = generateEnglishLesson(safeIndex, norm, safeVariant, rng);
            else if (canonId === 'allemand') proc = generateAllemandLesson(safeIndex, norm, safeVariant, rng);
            else if (canonId === 'espagnol') proc = generateEspagnolLesson(safeIndex, norm, safeVariant, rng);
            else if (canonId === 'arts') proc = generateArtsLesson(safeIndex, norm, safeVariant, rng);
            else if (canonId === 'histoire') proc = generateHistoryLesson(safeIndex, norm, safeVariant, rng);
            else if (canonId === 'geo') proc = generateGeoLesson(safeIndex, norm, safeVariant, rng);
            else if (canonId === 'svt') proc = generateSvtLesson(safeIndex, norm, safeVariant, rng);
            else if (canonId === 'physique') proc = generatePhysicsLesson(safeIndex, norm, safeVariant, rng);
            else if (canonId === 'chimie') proc = generateChemistryLesson(safeIndex, norm, safeVariant, rng);
            else if (canonId === 'techno') proc = generateTechnoLesson(safeIndex, norm, safeVariant, rng);
            else if (canonId === 'emc') proc = generateEmcLesson(safeIndex, norm, safeVariant, rng);
            else if (canonId === 'philo') proc = generatePhiloLesson(safeIndex, norm, safeVariant, rng);
            else if (canonId === 'nsi') proc = generateNsiLesson(safeIndex, norm, safeVariant, rng);
            else if (canonId === 'ses') proc = generateSesLesson(safeIndex, norm, safeVariant, rng);
            else if (canonId === 'si') proc = generateSiLesson(safeIndex, norm, safeVariant, rng);
            else if (canonId === 'msgn') proc = generateStmgCalcLesson(safeIndex, norm, safeVariant, rng, 'msgn');
            else if (canonId === 'mercatique') proc = generateStmgCalcLesson(safeIndex, norm, safeVariant, rng, 'mercatique');
            else if (canonId === 'i2d') proc = generateI2dLesson(safeIndex, norm, safeVariant, rng);
            else if (canonId === 'sin') proc = generateSinLesson(safeIndex, norm, safeVariant, rng);
            else if (canonId === 'cybersecurite') proc = generateCyberLesson(safeIndex, norm, safeVariant, rng);
            else if (canonId === 'reseaux') proc = generateReseauxLesson(safeIndex, norm, safeVariant, rng);
            else if (canonId === 'electronique') proc = generateElectroniqueLesson(safeIndex, norm, safeVariant, rng);
            else if (canonId === 'biotech') proc = generateBiotechLesson(safeIndex, norm, safeVariant, rng);
            else if (canonId === 'design') proc = generateDesignLesson(safeIndex, norm, safeVariant, rng);
            else if (canonId === 'hotellerie') proc = generateHotellerieLesson(safeIndex, norm, safeVariant, rng);
            else if (canonId === 'agronomie') proc = generateAgronomieLesson(safeIndex, norm, safeVariant, rng);
            else if (canonId === 'spectacle') proc = generateSpectacleLesson(safeIndex, norm, safeVariant, rng);
            else if (canonId === 'hlp') proc = generateHlpLesson(safeIndex, norm, safeVariant, rng);
            else if (canonId === 'dev_bdd') proc = generateDevBddLesson(safeIndex, norm, safeVariant, rng);
            else if (canonId === 'commerce') proc = generateCommerceLesson(safeIndex, norm, safeVariant, rng);
            else if (canonId === 'comptabilite') proc = generateComptabiliteLesson(safeIndex, norm, safeVariant, rng);
            else if (canonId === 'electrotech') proc = generateElectrotechLesson(safeIndex, norm, safeVariant, rng);
            else if (canonId === 'hggsp') proc = generateHggspLesson(safeIndex, norm, safeVariant, rng);
            else if (canonId === 'droit_eco') proc = generateDroitEcoLesson(safeIndex, norm, safeVariant, rng);
            else if (canonId === 'stss') proc = generateStssLesson(safeIndex, norm, safeVariant, rng);
            else if (canonId === 'biopathologie') proc = generateBiopathologieLesson(safeIndex, norm, safeVariant, rng);
            else if (canonId === 'spcl') proc = generateSpclLesson(safeIndex, norm, safeVariant, rng);
            else if (canonId === 'rh_comm') proc = generateRhCommLesson(safeIndex, norm, safeVariant, rng);
            else if (canonId === 'architecture_habitat') proc = generateArchitectureHabitatLesson(safeIndex, norm, safeVariant, rng);
            else if (canonId === 'llce') proc = generateLlceLesson(safeIndex, norm, safeVariant, rng);
            else if (canonId === 'pse') proc = generatePseLesson(safeIndex, norm, safeVariant, rng);

            if (proc) {
                // Diversifier aussi les passes avancées des générateurs procéduraux en Vrai/Faux ou Texte à choix
                const procStep = procIdx(safeIndex, safeVariant);
                if (proc.type === 'qcm' && Array.isArray(proc.opts) && proc.opts.length >= 2 && procStep >= 10) {
                    const correctStr = String(proc.opts[proc.correct] ?? '').trim();
                    const wrongs = proc.opts.filter((_, idx) => idx !== proc.correct);
                    const pseudoFact = { q: proc.q, correct: correctStr, wrongs, exp: proc.exp || '', difficulty: proc.difficulty || 2 };
                    if (procStep % 3 === 1) {
                        proc = buildVraiFauxFromFact(pseudoFact, safeIndex, rng, procStep % 2 === 0 ? 'true' : 'false') || proc;
                    } else if (procStep % 3 === 2) {
                        proc = buildClozeFromFact(pseudoFact, safeIndex, rng, 'texte_a_choix') || proc;
                    }
                }
                return enrichLesson(proc, canonId, norm, safeIndex, targetDifficulty);
            }
        }

        const bank = getQuestionsForNiveau(canonId, norm);

        if (!bank || bank.length === 0) {
            return enrichLesson({
                type: 'qcm',
                title: 'Niveau ' + (safeIndex + 1),
                q: 'Question de révision générale',
                opts: ['A', 'B', 'C', 'D'],
                correct: 0,
                exp: '',
            }, canonId, norm, safeIndex, targetDifficulty);
        }

        // Deck déterministe stable par passe : parcourt TOUTE la banque avant toute répétition.
        // Si une difficulté cible est demandée, privilégie d'abord les entrées correspondantes.
        const filteredByDiff = targetDifficulty
            ? bank.filter(f => (f.difficulty || 1) === targetDifficulty)
            : [];
        const activeBank = filteredByDiff.length >= 4 ? filteredByDiff : bank;

        const stride = activeBank.length > 5 ? 5 : 1;
        const baseSlot = hasProcedural ? Math.floor(safeIndex / 2) : safeIndex;
        const slot = baseSlot + safeVariant * stride;
        const pass = Math.floor(slot / activeBank.length);
        const deckSeed = `${canonId}:${norm}:bankdeck:${pass}:${targetDifficulty || 0}`;
        let deck = _shuffledDeckCache.get(deckSeed);
        if (!deck) {
            deck = seededShuffle(activeBank, deckSeed);
            if (_shuffledDeckCache.size >= 500) {
                const oldestKey = _shuffledDeckCache.keys().next().value;
                if (oldestKey !== undefined) _shuffledDeckCache.delete(oldestKey);
            }
            _shuffledDeckCache.set(deckSeed, deck);
        }
        const factIdx = slot % deck.length;
        const fact = deck[factIdx];

        // Si la banque impose déjà un type explicite (vrai_faux / reponse_courte), le respecter sur la passe 0
        if (fact.type === 'vrai_faux' && pass === 0) {
            const isTrue = fact.correct === true || String(fact.correct).toLowerCase() === 'vrai';
            return enrichLesson({
                type: 'vrai_faux',
                title: 'Niveau ' + (safeIndex + 1),
                q: fact.q,
                correct: isTrue,
                difficulty: fact.difficulty || 1,
                hint: fact.hint || '',
                exp: fact.exp || (isTrue ? 'C\'est bien vrai !' : 'C\'est faux !'),
            }, canonId, norm, safeIndex, targetDifficulty);
        }

        if (fact.type === 'reponse_courte' && pass === 0) {
            return enrichLesson({
                type: 'reponse_courte',
                title: 'Niveau ' + (safeIndex + 1),
                q: fact.q,
                accepted: fact.accepted || [String(fact.correct).toLowerCase().trim()],
                difficulty: fact.difficulty || 2,
                hint: fact.hint || '',
                exp: fact.exp || `La réponse attendue était : ${fact.correct}.`,
            }, canonId, norm, safeIndex, targetDifficulty);
        }

        // Sélection multi-formats déterministe (couvre les 6 formats supportés par QuizEngine)
        let desiredFormat = 'qcm';
        const mod = (baseSlot + safeVariant * 3) % 10;
        if (pass === 0) {
            if (targetDifficulty === 1) {
                // Consolidation : formats guidés (QCM, Vrai/Faux, Texte à choix)
                if (mod === 2 || mod === 7) desiredFormat = 'vrai_faux';
                else if (mod === 4 || mod === 9) desiredFormat = 'texte_a_choix';
                else desiredFormat = 'qcm';
            } else if (targetDifficulty === 3) {
                // Approfondissement : formats actifs privilégiés
                if (mod === 1 || mod === 6) desiredFormat = 'reponse_courte';
                else if (mod === 2 || mod === 7) desiredFormat = 'texte_a_trous';
                else if (mod === 3 || mod === 8) desiredFormat = 'drag_and_drop';
                else if (mod === 4) desiredFormat = 'vrai_faux';
                else desiredFormat = 'qcm';
            } else {
                // Standard équilibré : ~50% QCM, ~15% Vrai/Faux, ~10% Choix, ~10% Trous, ~8% Courte, ~7% Association
                if (mod === 2 || mod === 8) desiredFormat = 'vrai_faux';
                else if (mod === 3) desiredFormat = 'texte_a_choix';
                else if (mod === 5) desiredFormat = 'reponse_courte';
                else if (mod === 6) desiredFormat = 'texte_a_trous';
                else if (mod === 9) desiredFormat = 'drag_and_drop';
                else desiredFormat = 'qcm';
            }
        } else if (pass === 1) {
            // Passe 1 : bascule vers Vrai/Faux, Texte à choix, Association et Réponse courte (zéro doublon avec passe 0)
            const cycle1 = ['vrai_faux', 'texte_a_choix', 'drag_and_drop', 'reponse_courte', 'texte_a_trous'];
            desiredFormat = cycle1[(factIdx + safeVariant) % cycle1.length];
        } else if (pass === 2) {
            // Passe 2 : formats complémentaires inversés
            const cycle2 = ['drag_and_drop', 'vrai_faux_alt', 'texte_a_choix', 'texte_a_trous', 'reponse_courte'];
            desiredFormat = cycle2[(factIdx + safeVariant) % cycle2.length];
        } else {
            const cycle3 = ['drag_and_drop', 'vrai_faux', 'texte_a_choix', 'qcm'];
            desiredFormat = cycle3[(factIdx + pass + safeVariant) % cycle3.length];
        }

        let built = null;
        if (desiredFormat === 'vrai_faux') {
            built = buildVraiFauxFromFact(fact, safeIndex, rng, pass >= 1 ? 'true' : null);
        } else if (desiredFormat === 'vrai_faux_alt') {
            built = buildVraiFauxFromFact(fact, safeIndex, rng, 'false');
        } else if (desiredFormat === 'reponse_courte') {
            built = buildShortAnswerFromFact(fact, safeIndex) || buildClozeFromFact(fact, safeIndex, rng, 'texte_a_choix');
        } else if (desiredFormat === 'texte_a_trous') {
            built = buildClozeFromFact(fact, safeIndex, rng, 'texte_a_trous') || buildClozeFromFact(fact, safeIndex, rng, 'texte_a_choix');
        } else if (desiredFormat === 'texte_a_choix') {
            built = buildClozeFromFact(fact, safeIndex, rng, 'texte_a_choix');
        } else if (desiredFormat === 'drag_and_drop') {
            built = buildAssociationFromBank(deck, factIdx + pass, safeIndex, rng) || buildVraiFauxFromFact(fact, safeIndex, rng, null);
        }

        if (built) {
            return enrichLesson(built, canonId, norm, safeIndex, targetDifficulty);
        }

        // QCM standard garanti sans doublon
        const cleanWrongs = uniqueStringWrongs(fact.correct, fact.wrongs || []);
        const opts0 = [fact.correct, ...cleanWrongs];
        const { opts, correct } = shuffleOptions(opts0, 0, rng);

        return enrichLesson({
            type: 'qcm',
            title: 'Niveau ' + (safeIndex + 1),
            q: fact.q,
            opts,
            correct,
            difficulty: fact.difficulty || 1,
            hint: fact.hint || '',
            exp: fact.exp || `La réponse correcte est : ${fact.correct}.`,
        }, canonId, norm, safeIndex, targetDifficulty);
    }

    /**
     * Génère une variante dont la signature (`questionSignature`) et l'énoncé (`q`)
     * n'appartiennent pas encore à `forbiddenSet`.
     * Sonde jusqu'à 48 décalages déterministes afin d'éliminer les doublons sur 50+ niveaux.
     *
     * @param {string} subjectId - Identifiant de la matière.
     * @param {number} idx - Indice du niveau (0-based).
     * @param {string} norm - Niveau scolaire normalisé.
     * @param {number} startVar - Indice de variante initial.
     * @param {Set<string>} forbiddenSet - Ensemble des signatures/énoncés déjà utilisés à éviter.
     * @returns {Object} Leçon distincte (ou meilleur candidat si vivier épuisé).
     */
    function generateDistinctVariant(subjectId, idx, norm, startVar, forbiddenSet) {
        const canonId = canonicalSubjectId(subjectId);
        const isTaken = (cand) => {
            if (!forbiddenSet || !cand) return false;
            const sig = questionSignature(cand);
            if (sig && forbiddenSet.has(sig)) return true;
            if (cand.type !== 'texte_a_choix' && cand.type !== 'texte_a_trous' && cand.q && forbiddenSet.has(cand.q)) {
                return true;
            }
            return false;
        };
        let candidate = QuestionBank.generateOne(subjectId, idx, norm, startVar);
        if (!isTaken(candidate)) {
            return candidate;
        }
        // Phase 1 : explorer les décalages de la banque & générateurs natifs
        for (let step = 1; step <= 48; step++) {
            const tryIdx = step <= 16 ? idx : (idx + step);
            const tryVar = startVar + step * 3;
            const next = QuestionBank.generateOne(subjectId, tryIdx, norm, tryVar);
            if (next && next.q && !isTaken(next)) {
                return { ...next, title: next.chapter || ('Niveau ' + (idx + 1)) };
            }
        }
        // Phase 2 : puiser directement dans QuestionExpander (capacité > 800 questions uniques/couple)
        if (_Expander && typeof _Expander.generateExpandedLesson === 'function' && _Expander.hasDomain(canonId)) {
            const diffHint = idx < 20 ? 1 : (idx < 45 ? 2 : 3);
            const baseSlot = idx * 17 + startVar * 251 + 19;
            for (let step = 0; step < 140; step++) {
                const expLesson = _Expander.generateExpandedLesson(canonId, norm, baseSlot + step * 7, step < 60 ? diffHint : null);
                if (expLesson) {
                    const enriched = enrichLesson(expLesson, canonId, norm, idx, null);
                    if (enriched && enriched.q && !isTaken(enriched)) {
                        return { ...enriched, title: enriched.chapter || ('Niveau ' + (idx + 1)) };
                    }
                }
            }
        }
        return candidate;
    }

    /**
     * Attache une propriété `variants` paresseuse (getter/setter mis en cache) sur
     * une leçon. Au premier accès, génère 2 variantes supplémentaires garanties
     * distinctes de la question de base (`[lesson, l1, l2]`), divisant par ~3 le coût
     * CPU de `extend()` au chargement tout en restant 100 % rétrocompatible.
     *
     * @param {Object} lesson - Leçon de base (variante 0).
     * @param {string} subjectId - Identifiant de la matière.
     * @param {number} index - Indice du niveau (0-based).
     * @param {string} norm - Niveau scolaire normalisé.
     * @returns {Object} La leçon enrichie de son getter `variants`.
     */
    function attachLazyVariants(lesson, subjectId, index, norm) {
        if (lesson.variants && lesson.variants.length > 0) return lesson;
        let cachedVariants = null;
        Object.defineProperty(lesson, 'variants', {
            enumerable: false,
            configurable: true,
            get() {
                if (!cachedVariants) {
                    const localSet = new Set();
                    if (lesson && lesson.q) localSet.add(lesson.q);
                    const sig0 = questionSignature(lesson);
                    if (sig0) localSet.add(sig0);
                    const l1 = generateDistinctVariant(subjectId, index, norm, 1, localSet);
                    if (l1 && l1.q) localSet.add(l1.q);
                    const sig1 = questionSignature(l1);
                    if (sig1) localSet.add(sig1);
                    const l2 = generateDistinctVariant(subjectId, index, norm, 2, localSet);
                    cachedVariants = [lesson, l1, l2];
                }
                return cachedVariants;
            },
            set(val) {
                cachedVariants = val;
            }
        });
        return lesson;
    }

    /**
     * Trie et lie un tableau de leçons/questions en séquences pédagogiques ordonnées
     * selon les chapitres officiels de `Curriculum.getProgramChapters(subjectId, niveau)`.
     *
     * Garanties :
     * - Les leçons validées côté serveur (`serverValidated === true`) restent en tête de la Séquence 1.
     * - Toutes les autres leçons sont regroupées dans l'ordre des séquences officielles (1 → K)
     *   puis triées par difficulté progressive (1 → 2 → 3) au sein de chaque séquence.
     * - Chaque leçon reçoit ses liens explicites : `sequenceIndex`, `sequenceId`, `sequenceTitle`,
     *   `chapter`, `lessonOrder`, `sequenceTotal`, `levelNumber`, `prevLevel`, `nextLevel`.
     *
     * @param {string} subjectId - Identifiant de la matière.
     * @param {string} niveau - Classe scolaire cible.
     * @param {Object[]} lessons - Liste de leçons/questions à ordonner.
     * @returns {{lessons: Object[], sequences: Array<Object>}}
     */
    function organizeInSequences(subjectId, niveau, lessons) {
        const canonId = canonicalSubjectId(subjectId);
        const norm = normalizeNiveau(niveau);
        const list = Array.isArray(lessons) ? lessons.filter(l => l && typeof l === 'object') : [];
        const rawChapters = (_Curriculum && typeof _Curriculum.getProgramChapters === 'function')
            ? _Curriculum.getProgramChapters(canonId, norm)
            : [];
        // Séquence finale « Révision mixte » pour les questions qu'aucun chapitre ne reconnaît
        // (retirée plus bas si elle reste vide) : jamais d'attribution au hasard.
        const chapters = (Array.isArray(rawChapters) && rawChapters.length > 0)
            ? rawChapters.concat([REVISION_MIXTE])
            : [{ id: 'seq_1', label: 'Parcours général' }];
        const mixteIdx = chapters.length - 1;

        const chapterById = new Map();
        const chapterByLabel = new Map();
        chapters.forEach((ch, idx) => {
            if (ch && ch.id) chapterById.set(String(ch.id).toLowerCase(), idx);
            if (ch && ch.label) chapterByLabel.set(String(ch.label).toLowerCase().trim(), idx);
        });

        const resolveChapterIndex = (lesson, origIdx) => {
            if (lesson.sequenceId && chapterById.has(String(lesson.sequenceId).toLowerCase())) {
                return chapterById.get(String(lesson.sequenceId).toLowerCase());
            }
            if (Number.isInteger(lesson.sequenceIndex) && lesson.sequenceIndex >= 1 && lesson.sequenceIndex <= chapters.length) {
                return lesson.sequenceIndex - 1;
            }
            if (lesson.chapter) {
                const labelKey = String(lesson.chapter).toLowerCase().trim();
                if (chapterByLabel.has(labelKey)) return chapterByLabel.get(labelKey);
            }
            const resolvedLabel = resolveChapterForLesson(canonId, norm, lesson);
            const rKey = String(resolvedLabel || '').toLowerCase().trim();
            if (chapterByLabel.has(rKey)) return chapterByLabel.get(rKey);
            return mixteIdx;
        };

        const tagged = list.map((lesson, origIdx) => {
            const pinned = Boolean(lesson.serverValidated);
            const chIdx = pinned ? 0 : resolveChapterIndex(lesson, origIdx);
            const diff = (Number.isInteger(lesson.difficulty) && lesson.difficulty >= 1 && lesson.difficulty <= 3)
                ? lesson.difficulty
                : 2;
            return { lesson, origIdx, pinned, chIdx, diff };
        });

        tagged.sort((a, b) => {
            if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
            if (a.pinned && b.pinned) return a.origIdx - b.origIdx;
            if (a.chIdx !== b.chIdx) return a.chIdx - b.chIdx;
            if (a.diff !== b.diff) return a.diff - b.diff;
            return a.origIdx - b.origIdx;
        });

        // Compte le nombre de leçons dans chaque séquence
        const seqCounts = new Array(chapters.length).fill(0);
        for (const item of tagged) seqCounts[item.chIdx]++;

        const seqCursor = new Array(chapters.length).fill(0);
        const seqBuckets = chapters.map((ch, idx) => ({
            index: idx + 1,
            id: ch.id,
            title: ch.label,
            startLevel: null,
            endLevel: null,
            count: 0,
            lessonIndices: [],
        }));

        const total = tagged.length;
        const orderedLessons = tagged.map((item, finalIdx) => {
            const ch = chapters[item.chIdx];
            const stepInSeq = ++seqCursor[item.chIdx];
            const seqTotal = seqCounts[item.chIdx];
            const levelNumber = finalIdx + 1;

            const bucket = seqBuckets[item.chIdx];
            if (bucket.startLevel === null) bucket.startLevel = levelNumber;
            bucket.endLevel = levelNumber;
            bucket.count = stepInSeq;
            bucket.lessonIndices.push(finalIdx);

            const rawTitle = String(item.lesson.title || '').trim();
            const isGenericTitle = !rawTitle || rawTitle === ch.label || /^Niveau \d+$/i.test(rawTitle);
            const title = isGenericTitle
                ? `${ch.label} · ${stepInSeq}/${seqTotal}`
                : rawTitle;

            return {
                ...item.lesson,
                title,
                chapter: ch.label,
                sequenceIndex: item.chIdx + 1,
                sequenceId: ch.id,
                sequenceTitle: ch.label,
                lessonOrder: stepInSeq,
                sequenceTotal: seqTotal,
                levelNumber,
                prevLevel: finalIdx > 0 ? finalIdx : null,
                nextLevel: finalIdx + 1 < total ? finalIdx + 2 : null,
            };
        });

        const sequences = seqBuckets.filter(s => s.count > 0);
        return { lessons: orderedLessons, sequences };
    }

    /* ==========================================================================
       4. API PUBLIQUE & EXPORTS UNIVERSELS
       ========================================================================== */

    return {
        normalizeNiveau,
        bandForNiveau,
        getQuestionsForNiveau,
        questionSignature,
        organizeInSequences,
        classifyChapter,
        stripChapterNumbering,
        mathChapterIdForKind,
        MATH_KIND_CHAPTERS,
        REVISION_MIXTE,

        /**
         * Retourne le découpage en séquences officielles (avec leurs leçons/questions
         * triées et liées) pour une matière et une classe données.
         *
         * @param {Object|string} subjectOrId - Objet matière ou identifiant.
         * @param {string} niveau - Classe scolaire cible.
         * @param {number} [totalCount=100] - Nombre total de niveaux à organiser.
         * @returns {Array<Object>} Liste des séquences avec leurs leçons liées.
         */
        getSequences(subjectOrId, niveau, totalCount = 100) {
            const subObj = (subjectOrId && typeof subjectOrId === 'object')
                ? subjectOrId
                : { id: String(subjectOrId || 'maths'), lessons: [] };
            const extended = QuestionBank.extend(subObj, totalCount, niveau);
            return (extended.sequences || []).map(seq => ({
                ...seq,
                lessons: seq.lessonIndices.map(i => extended.lessons[i]),
            }));
        },

        /**
         * Génère UNE seule leçon déterministe pour une matière, un numéro de niveau,
         * une classe, un indice de variante et des options adaptatives optionnelles
         * (`{ targetDifficulty: 1|2|3 }`).
         *
         * @param {string} subjectId - Identifiant de la matière.
         * @param {number} index - Indice du niveau (0-based).
         * @param {string} niveau - Niveau scolaire brut ou normalisé.
         * @param {number} [variant=0] - Indice de variante.
         * @param {Object|null} [options=null] - Options adaptatives (`{ targetDifficulty }`).
         * @returns {Object} Leçon générée (6 formats supportés, difficulté & chapitre).
         */
        generateOne(subjectId, index, niveau, variant = 0, options = null) {
            const norm = normalizeNiveau(niveau);
            const safeIndex = Math.max(0, Number(index) || 0);
            const safeVariant = Math.max(0, Number(variant) || 0);
            const targetDifficulty = (options && Number.isInteger(options.targetDifficulty)) ? options.targetDifficulty : null;
            if (subjectId === 'maths') {
                const useExpMath = Boolean(_Expander && typeof _Expander.generateExpandedLesson === 'function')
                    && (safeIndex >= 40 || safeVariant >= 2 || (safeIndex + safeVariant) % 3 === 2);
                const rawMath = useExpMath
                    ? _Expander.generateExpandedLesson('maths', norm, safeIndex * 13 + safeVariant * 101 + 3, targetDifficulty)
                    : generateMathLesson(safeIndex, norm, safeVariant);
                return formatMathMultiType(rawMath, safeIndex, norm, safeVariant, targetDifficulty);
            }
            return generateBankLesson(subjectId, safeIndex, norm, safeVariant, options);
        },

        /**
         * Étend une définition de matière (`DASH_SUBJECTS`) jusqu'à `totalCount` niveaux
         * (typiquement 100) adaptés à la classe `niveau`, en filtrant les leçons de vitrine
         * par classe (`lesson.levels`), en évitant toute répétition d'un niveau à l'autre,
         * en triant et liant les leçons en séquences officielles ordonnées, et en attachant
         * des variantes paresseuses (`lazy`).
         *
         * @param {Object} subject - Objet matière source (`id`, `lessons`, métadonnées).
         * @param {number} totalCount - Nombre total de niveaux souhaités.
         * @param {string} niveau - Niveau scolaire cible.
         * @returns {Object} Clone de `subject` dont `lessons` contient `totalCount` entrées séquencées et `sequences` le plan des séquences.
         */
        extend(subject, totalCount, niveau) {
            const norm = normalizeNiveau(niveau);
            const usedLevelQuestions = new Set();

            const rawLessons = Array.isArray(subject.lessons) ? subject.lessons : [];
            const eligibleHandWritten = rawLessons.filter(lesson => {
                if (!lesson || typeof lesson !== 'object') return false;
                if (Array.isArray(lesson.levels) && lesson.levels.length > 0) {
                    return lesson.levels.includes(norm);
                }
                return true; // Leçons manuelles admin ou banque serveur déjà filtrées
            });

            const handWritten = eligibleHandWritten.map((lesson, i) => {
                const l0 = enrichLesson(reshuffleHandWritten(lesson, subject.id, i), subject.id, norm, i, null);
                if (l0 && l0.q) usedLevelQuestions.add(l0.q);
                const sig = questionSignature(l0);
                if (sig) usedLevelQuestions.add(sig);
                return l0;
            });

            const rawExtended = handWritten.slice();
            for (let i = rawExtended.length; i < totalCount; i++) {
                const l0 = generateDistinctVariant(subject.id, i, norm, 0, usedLevelQuestions);
                if (l0 && l0.q) usedLevelQuestions.add(l0.q);
                const sig = questionSignature(l0);
                if (sig) usedLevelQuestions.add(sig);
                rawExtended.push(l0);
            }

            const sequenced = organizeInSequences(subject.id, norm, rawExtended);
            const lessons = sequenced.lessons.map((lesson, finalIdx) => attachLazyVariants(lesson, subject.id, finalIdx, norm));
            return { ...subject, lessons, sequences: sequenced.sequences };
        },

        /**
         * Récupère une leçon ou l'une de ses variantes pour un niveau donné.
         * Si `variant >= lesson.variants.length`, génère dynamiquement à la volée une
         * variante supplémentaire via `generateOne` (utile en cas de tentatives multiples).
         *
         * @param {Object|string} subjectOrId - Objet matière déjà étendu ou identifiant brut.
         * @param {number} index - Indice du niveau (0-based).
         * @param {string} niveau - Niveau scolaire cible.
         * @param {number} [variant=0] - Numéro de variante demandée.
         * @returns {Object} Leçon sélectionnée ou générée.
         */
        getLesson(subjectOrId, index, niveau, variant = 0) {
            const norm = normalizeNiveau(niveau);
            const safeIndex = Math.max(0, Number(index) || 0);
            const safeVariant = Math.max(0, Number(variant) || 0);
            const subjectId = (typeof subjectOrId === 'string') ? subjectOrId : (subjectOrId ? subjectOrId.id : '');
            const subjectObj = (typeof subjectOrId === 'object' && subjectOrId !== null) ? subjectOrId : null;

            if (subjectObj && subjectObj.lessons && subjectObj.lessons[safeIndex]) {
                const lesson = subjectObj.lessons[safeIndex];
                if (lesson.variants && Array.isArray(lesson.variants) && lesson.variants.length > 0 && safeVariant >= 0 && safeVariant < lesson.variants.length) {
                    return lesson.variants[safeVariant];
                }
                if (safeVariant === 0) return lesson;
            }

            return QuestionBank.generateOne(subjectId, safeIndex, norm, safeVariant);
        },
    };
})();

/* Exposition universelle : navigateur (`window` / `globalThis`) et Node.js (`module.exports`) */
if (typeof window !== 'undefined') window.QuestionBank = QuestionBank;
if (typeof globalThis !== 'undefined') globalThis.QuestionBank = QuestionBank;
if (typeof module !== 'undefined' && module.exports) module.exports = QuestionBank;

