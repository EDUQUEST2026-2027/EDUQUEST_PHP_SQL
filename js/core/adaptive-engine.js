/* =============================================================================
   ADAPTIVE-ENGINE.JS — EDUQUEST v2.1.2
   Moteur d'apprentissage adaptatif & anti-répétition (UMD).

   RÔLE ARCHITECTURAL :
   - Compartimente par élève, matière et classe (`subjectId::niveau`) l'historique
     glissant des questions déjà posées (signatures + énoncés) afin d'éliminer
     les doublons intra-session et inter-sessions.
   - Garantit la sélection d'une NOUVELLE question après un échec ou un retry
     (algorithme en 3 passes : inédit optimal → FIFO hors récentes → dernier recours).
   - Ajuste dynamiquement le palier pédagogique (`remediation` / `standard` /
     `approfondissement`) selon les résultats récents et les séries de l'élève.
   - Fournit `getAvoidQuestions()` au pool Multi-IA / proxy serveur (`ai.php`).

   DÉPENDANCES : QuestionBank (optionnel, chargé via `require` en Node),
                 DB (optionnel : persistance `getAdaptiveState`/`saveAdaptiveState`)
   EXPORTS UMD : window.AdaptiveEngine, globalThis.AdaptiveEngine, module.exports

   SOMMAIRE :
   1. Constantes, métadonnées des paliers & accesseurs aux collaborateurs
   2. Normalisation, empreintes & persistance des compartiments (buckets)
   3. Calcul de palier, marquage & enregistrement des résultats
   4. Sélection adaptative locale en 3 passes (`pickLocalQuestion`) & reset
   ============================================================================= */
(function (root, factory) {
    if (typeof module === 'object' && module.exports) {
        let QB = null;
        try { QB = require('../question-bank.js'); } catch (_) { /* optional */ }
        module.exports = factory(QB);
    } else {
        root.AdaptiveEngine = factory(root.QuestionBank || null);
    }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (NodeQuestionBank) {
    'use strict';

    /* ================= 1. CONSTANTES & MÉTADONNÉES DES PALIERS ================= */

    /** Taille maximale des fenêtres glissantes persistées par compartiment (supporte 300+ niveaux sans répétition). */
    const MAX_SEEN_SIGNATURES = 600;
    const MAX_RECENT_QUESTIONS = 60;
    const MAX_RECENT_RESULTS = 8;

    /** Métadonnées d'affichage des trois paliers de difficulté adaptative. */
    const TIER_META = Object.freeze({
        remediation: Object.freeze({
            id: 'remediation',
            label: 'Consolidation',
            shortLabel: 'Consolidation',
            icon: '🌱',
            description: 'Questions de renforcement pour bien ancrer les bases.',
        }),
        standard: Object.freeze({
            id: 'standard',
            label: 'Standard',
            shortLabel: 'Standard',
            icon: '⚡',
            description: 'Progression équilibrée adaptée à ta classe.',
        }),
        approfondissement: Object.freeze({
            id: 'approfondissement',
            label: 'Approfondissement',
            shortLabel: 'Défi +',
            icon: '🚀',
            description: 'Défis renforcés grâce à ta belle série de réussites !',
        }),
    });

    /** Stockage mémoire de secours utilisé en tests ou si `DB` n'est pas disponible. */
    let memoryFallbackState = {};

    /**
     * Résout dynamiquement `QuestionBank` (global navigateur/tests ou module Node).
     *
     * @returns {object|null} Instance `QuestionBank` ou null.
     */
    function getQB() {
        if (typeof globalThis !== 'undefined' && globalThis.QuestionBank) return globalThis.QuestionBank;
        if (typeof window !== 'undefined' && window.QuestionBank) return window.QuestionBank;
        return NodeQuestionBank;
    }

    /**
     * Résout dynamiquement la couche de persistance `DB`.
     *
     * @returns {object|null} Instance `DB` ou null.
     */
    function getDB() {
        if (typeof globalThis !== 'undefined' && globalThis.DB) return globalThis.DB;
        if (typeof window !== 'undefined' && window.DB) return window.DB;
        return null;
    }

    /* ================= 2. NORMALISATION, EMPREINTES & BUCKETS ================= */

    /**
     * Normalise un libellé de classe scolaire (`6eme`..`terminale`, `bts1`, `bts2`).
     * Délègue en priorité à `QuestionBank.normalizeNiveau` pour une cohérence totale.
     *
     * @param {string} niveau - Niveau brut saisi ou stocké.
     * @returns {string} Clé de niveau normalisée.
     */
    function normalizeNiveau(niveau) {
        const qb = getQB();
        if (qb && typeof qb.normalizeNiveau === 'function') return qb.normalizeNiveau(niveau);
        const s = String(niveau || '6eme').toLowerCase()
            .normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim();
        if (s === 'bts2' || (s.includes('bts') && s.includes('2'))) return 'bts2';
        if (s === 'bts1' || s.includes('bts')) return 'bts1';
        if (s.includes('term')) return 'terminale';
        if (s.includes('1')) return '1ere';
        if (s.includes('2') || s.includes('sec')) return '2nde';
        if (s.includes('3')) return '3eme';
        if (s.includes('4')) return '4eme';
        if (s.includes('5')) return '5eme';
        return '6eme';
    }

    /**
     * Calcule l'empreinte textuelle normalisée d'une question (sans accents ni
     * ponctuation superflue) afin de détecter les doublons entre banque locale et IA.
     *
     * @param {object} lesson - Objet question / leçon.
     * @returns {string} Signature canonique, ou chaîne vide si l'entrée est invalide.
     */
    function signatureOf(lesson) {
        if (!lesson || typeof lesson !== 'object') return '';
        const qb = getQB();
        if (qb && typeof qb.questionSignature === 'function') {
            return qb.questionSignature(lesson);
        }
        return [
            lesson.type || 'qcm',
            lesson.q || '',
            lesson.textWithBlanks || '',
            Array.isArray(lesson.items) ? lesson.items.join(',') : '',
        ]
            .join('|')
            .toLowerCase()
            .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
            .replace(/[^a-z0-9|]+/g, ' ')
            .trim();
    }

    /**
     * Charge l'intégralité de la map d'état adaptatif depuis `DB` (ou fallback mémoire).
     *
     * @returns {Record<string, object>} Dictionnaire indexé par `bucketKey`.
     */
    function loadAllState() {
        const db = getDB();
        if (db && typeof db.getAdaptiveState === 'function') {
            try {
                const raw = db.getAdaptiveState();
                return (raw && typeof raw === 'object') ? raw : {};
            } catch (_) { /* fallback below */ }
        }
        return memoryFallbackState;
    }

    /**
     * Persiste la map d'état adaptatif via `DB` (ou dans `memoryFallbackState`).
     *
     * @param {Record<string, object>} state - Dictionnaire complet des compartiments.
     */
    function saveAllState(state) {
        const db = getDB();
        if (db && typeof db.saveAdaptiveState === 'function') {
            try {
                db.saveAdaptiveState(state);
                return;
            } catch (_) { /* fallback below */ }
        }
        memoryFallbackState = state;
    }

    /**
     * Construit la clé canonique d'un compartiment adaptatif (`<matiere>::<niveau>`).
     *
     * @param {string} subjectId - Identifiant de matière.
     * @param {string} niveau - Classe scolaire.
     * @returns {string} Clé unique du compartiment.
     */
    function bucketKey(subjectId, niveau) {
        return `${String(subjectId || 'general').toLowerCase()}::${normalizeNiveau(niveau)}`;
    }

    /**
     * Lit et normalise (avec bornage des historiques) le compartiment d'un couple
     * matière/classe depuis `state`.
     *
     * @param {Record<string, object>} state - État adaptatif global.
     * @param {string} subjectId - Identifiant de matière.
     * @param {string} niveau - Classe scolaire.
     * @returns {{key:string, seenSignatures:string[], recentQuestions:string[], recentResults:Array<object>, consecutiveWins:number, consecutiveFails:number, tier:string}}
     */
    function ensureBucket(state, subjectId, niveau) {
        const key = bucketKey(subjectId, niveau);
        const raw = state[key];
        const b = (raw && typeof raw === 'object') ? raw : {};
        return {
            key,
            seenSignatures: Array.isArray(b.seenSignatures) ? b.seenSignatures.slice(-MAX_SEEN_SIGNATURES) : [],
            recentQuestions: Array.isArray(b.recentQuestions) ? b.recentQuestions.slice(-MAX_RECENT_QUESTIONS) : [],
            recentResults: Array.isArray(b.recentResults) ? b.recentResults.slice(-MAX_RECENT_RESULTS) : [],
            consecutiveWins: Number(b.consecutiveWins) || 0,
            consecutiveFails: Number(b.consecutiveFails) || 0,
            tier: TIER_META[b.tier] ? b.tier : 'standard',
        };
    }

    /* ================= 3. CALCUL DE PALIER & ENREGISTREMENT ================= */

    /**
     * Évalue le palier de difficulté à partir des séries et de la fenêtre glissante
     * des 8 derniers résultats :
     * - `remediation` : >= 2 échecs consécutifs OU taux de réussite < 50 % (sur >= 4 réponses).
     * - `approfondissement` : >= 3 succès consécutifs OU >= 85 % de réussites du 1er coup.
     * - `standard` : dans tous les autres cas.
     *
     * @param {object} bucket - Compartiment adaptatif normalisé.
     * @returns {'remediation'|'standard'|'approfondissement'} Identifiant du palier.
     */
    function computeTier(bucket) {
        const recent = bucket.recentResults || [];
        if (bucket.consecutiveFails >= 2) return 'remediation';
        if (recent.length >= 4) {
            const wins = recent.filter(r => r && r.ok).length;
            const rate = wins / recent.length;
            if (rate < 0.5) return 'remediation';
            const firstTryWins = recent.filter(r => r && r.ok && r.firstTry).length;
            if (bucket.consecutiveWins >= 3 || (firstTryWins / recent.length) >= 0.85) {
                return 'approfondissement';
            }
        }
        if (bucket.consecutiveWins >= 3) return 'approfondissement';
        return 'standard';
    }

    /**
     * Retourne les métadonnées du palier courant et les compteurs de série d'une matière.
     *
     * @param {string} subjectId - Identifiant de matière.
     * @param {string} niveau - Classe scolaire.
     * @returns {object} Métadonnées `TIER_META` enrichies de `consecutiveWins` et `consecutiveFails`.
     */
    function getTierInfo(subjectId, niveau) {
        const state = loadAllState();
        const bucket = ensureBucket(state, subjectId, niveau);
        const tier = computeTier(bucket);
        return { ...TIER_META[tier], consecutiveWins: bucket.consecutiveWins, consecutiveFails: bucket.consecutiveFails };
    }

    /**
     * Met à jour les historiques FIFO (`seenSignatures` et `recentQuestions`) sur
     * un état déjà chargé en mémoire et persiste immédiatement la modification.
     * Déplace une signature déjà vue en fin de file (LRU/FIFO) pour préserver l'ordre d'ancienneté.
     *
     * @param {Record<string, object>} state - État adaptatif complet.
     * @param {object} bucket - Compartiment courant.
     * @param {object} lesson - Leçon venant d'être présentée à l'élève.
     * @param {string} [precomputedSig] - Empreinte déjà calculée pour éviter un recalcul.
     * @returns {string} Empreinte enregistrée, ou chaîne vide si invalide.
     */
    function _markSeenOnState(state, bucket, lesson, precomputedSig) {
        if (!lesson) return '';
        const sig = precomputedSig || signatureOf(lesson);
        if (!sig) return '';

        bucket.seenSignatures = bucket.seenSignatures.filter(s => s !== sig);
        bucket.seenSignatures.push(sig);
        if (bucket.seenSignatures.length > MAX_SEEN_SIGNATURES) {
            bucket.seenSignatures = bucket.seenSignatures.slice(-MAX_SEEN_SIGNATURES);
        }

        const promptText = String(lesson.q || lesson.textWithBlanks || '').trim();
        if (promptText) {
            bucket.recentQuestions = bucket.recentQuestions.filter(q => q !== promptText);
            bucket.recentQuestions.push(promptText);
            if (bucket.recentQuestions.length > MAX_RECENT_QUESTIONS) {
                bucket.recentQuestions = bucket.recentQuestions.slice(-MAX_RECENT_QUESTIONS);
            }
        }

        state[bucket.key] = {
            seenSignatures: bucket.seenSignatures,
            recentQuestions: bucket.recentQuestions,
            recentResults: bucket.recentResults,
            consecutiveWins: bucket.consecutiveWins,
            consecutiveFails: bucket.consecutiveFails,
            tier: bucket.tier,
        };
        saveAllState(state);
        return sig;
    }

    /**
     * Enregistre une question comme vue dans le compartiment `(subjectId, niveau)`.
     *
     * @param {string} subjectId - Identifiant de matière.
     * @param {string} niveau - Classe scolaire.
     * @param {object} lesson - Question présentée à l'élève.
     * @returns {string} Signature enregistrée.
     */
    function markSeen(subjectId, niveau, lesson) {
        if (!lesson) return '';
        const sig = signatureOf(lesson);
        if (!sig) return '';
        const state = loadAllState();
        const bucket = ensureBucket(state, subjectId, niveau);
        return _markSeenOnState(state, bucket, lesson, sig);
    }

    /**
     * Enregistre le résultat d'une tentative, met à jour les compteurs de série
     * et recalcule le palier adaptatif pour les prochaines questions.
     *
     * @param {string} subjectId - Identifiant de matière.
     * @param {string} niveau - Classe scolaire.
     * @param {{isCorrect?:boolean, firstTry?:boolean}} [outcome] - Résultat de la tentative.
     * @returns {object} Nouveau `tierInfo` après recalcul.
     */
    function recordOutcome(subjectId, niveau, { isCorrect = false, firstTry = false } = {}) {
        const state = loadAllState();
        const bucket = ensureBucket(state, subjectId, niveau);

        bucket.recentResults.push({ ok: !!isCorrect, firstTry: !!firstTry, at: Date.now() });
        if (bucket.recentResults.length > MAX_RECENT_RESULTS) {
            bucket.recentResults = bucket.recentResults.slice(-MAX_RECENT_RESULTS);
        }

        if (isCorrect) {
            bucket.consecutiveWins += 1;
            bucket.consecutiveFails = 0;
        } else {
            bucket.consecutiveFails += 1;
            bucket.consecutiveWins = 0;
        }
        bucket.tier = computeTier(bucket);

        state[bucket.key] = {
            seenSignatures: bucket.seenSignatures,
            recentQuestions: bucket.recentQuestions,
            recentResults: bucket.recentResults,
            consecutiveWins: bucket.consecutiveWins,
            consecutiveFails: bucket.consecutiveFails,
            tier: bucket.tier,
        };
        saveAllState(state);
        return { ...TIER_META[bucket.tier], consecutiveWins: bucket.consecutiveWins, consecutiveFails: bucket.consecutiveFails };
    }

    /**
     * Retourne les `limit` derniers énoncés posés afin de nourrir la consigne
     * anti-répétition (`avoidQuestions`) des fournisseurs IA distants.
     *
     * @param {string} subjectId - Identifiant de matière.
     * @param {string} niveau - Classe scolaire.
     * @param {number} [limit=12] - Nombre maximal d'énoncés à renvoyer.
     * @returns {string[]} Liste des énoncés récents à éviter.
     */
    function getAvoidQuestions(subjectId, niveau, limit = 12) {
        const state = loadAllState();
        const bucket = ensureBucket(state, subjectId, niveau);
        return bucket.recentQuestions.slice(-Math.max(1, limit));
    }

    /**
     * Retourne une copie des signatures déjà vues pour un compartiment donné.
     *
     * @param {string} subjectId - Identifiant de matière.
     * @param {string} niveau - Classe scolaire.
     * @returns {string[]} Tableau ordonné du plus ancien au plus récent.
     */
    function getSeenSignatures(subjectId, niveau) {
        const state = loadAllState();
        const bucket = ensureBucket(state, subjectId, niveau);
        return bucket.seenSignatures.slice();
    }

    /* ================= 4. SÉLECTION ADAPTATIVE LOCALE (3 PASSES) ================= */

    /**
     * Sélectionne une question locale adaptative et non répétitive en 3 passes :
     * - Passe 1 (sortie rapide) : première question inédite hors `excludeSignatures`
     *   (en palier Consolidation, privilégie d'abord les formats guidés QCM / Vrai-Faux).
     * - Passe 2 (FIFO) : si tout le vivier a déjà été vu, choisit la question vue le
     *   plus anciennement en excluant `excludeSignatures` et les 6 dernières questions.
     * - Passe 3 (dernier recours) : la plus ancienne simplement hors `excludeSignatures`.
     *
     * @param {object} [params] - Paramètres de tirage local.
     * @param {object|null} [params.subject=null] - Définition complète de la matière (avec `lessons`).
     * @param {string} [params.subjectId=''] - Identifiant de matière.
     * @param {number} [params.levelIndex=0] - Indice du niveau (0..99).
     * @param {string} [params.niveau='6eme'] - Classe scolaire.
     * @param {number} [params.salt=0] - Sel d'itération (> 0 après échec/retry).
     * @param {string[]} [params.excludeSignatures=[]] - Signatures strictement interdites.
     * @param {boolean} [params.adaptiveMode=true] - Active le décalage d'indice selon le palier.
     * @returns {{lesson:object, signature:string, difficultyTier:string, tierInfo:object, source:string, providerId:string, providerName:string}}
     */
    function pickLocalQuestion({
        subject = null,
        subjectId = '',
        levelIndex = 0,
        niveau = '6eme',
        salt = 0,
        excludeSignatures = [],
        adaptiveMode = true,
    } = {}) {
        const qb = getQB();
        const sid = String(subjectId || (subject && subject.id) || 'maths').toLowerCase();
        const norm = normalizeNiveau(niveau);
        const state = loadAllState();
        const bucket = ensureBucket(state, sid, norm);
        const tier = adaptiveMode ? computeTier(bucket) : 'standard';
        const tierInfo = { ...TIER_META[tier], consecutiveWins: bucket.consecutiveWins, consecutiveFails: bucket.consecutiveFails };

        const hardExcluded = new Set((excludeSignatures || []).filter(Boolean));
        const seenSet = new Set(bucket.seenSignatures || []);
        const veryRecentSet = new Set((bucket.seenSignatures || []).slice(-6));

        const baseIdx = Math.max(0, Number(levelIndex) || 0);
        const cleanSalt = Math.max(0, Number(salt) || 0);

        const baseLessonMeta = (subject && Array.isArray(subject.lessons) && subject.lessons[baseIdx])
            ? subject.lessons[baseIdx]
            : null;

        const wrapLesson = (lesson, precomputedSig) => {
            const sig = _markSeenOnState(state, bucket, lesson, precomputedSig);
            const seqAttach = (baseLessonMeta && baseLessonMeta.sequenceId && !lesson.sequenceId) ? {
                sequenceIndex: baseLessonMeta.sequenceIndex,
                sequenceId: baseLessonMeta.sequenceId,
                sequenceTitle: baseLessonMeta.sequenceTitle,
                lessonOrder: baseLessonMeta.lessonOrder,
                sequenceTotal: baseLessonMeta.sequenceTotal,
                chapter: lesson.chapter || baseLessonMeta.sequenceTitle,
            } : {};
            return {
                lesson: { ...seqAttach, ...lesson, title: lesson.title || (baseLessonMeta && baseLessonMeta.title) || ('Niveau ' + (baseIdx + 1)) },
                signature: sig,
                difficultyTier: tier,
                tierInfo,
                source: 'local',
                providerId: 'local-adaptive',
                providerName: adaptiveMode ? `Moteur adaptatif (${tierInfo.shortLabel})` : 'Banque locale',
            };
        };

        // 1. Premier essai (salt === 0) : si une leçon artisanale/admin existe et n'est ni exclue ni déjà vue, on la privilégie
        if (cleanSalt === 0 && subject && Array.isArray(subject.lessons) && subject.lessons[baseIdx]) {
            const hand = subject.lessons[baseIdx];
            const handSig = signatureOf(hand);
            if (handSig && !hardExcluded.has(handSig) && !seenSet.has(handSig)) {
                return wrapLesson(hand, handSig);
            }
        }

        // Décalage d'indice et difficulté cible selon le palier adaptatif
        let tierIndexShift = 0;
        let targetDifficulty = null;
        if (adaptiveMode) {
            if (tier === 'remediation') {
                tierIndexShift = baseIdx > 0 ? -1 : 0;
                targetDifficulty = 1;
            } else if (tier === 'approfondissement') {
                tierIndexShift = 3;
                targetDifficulty = 3;
            }
        }

        // Construit le vivier à la volée avec sortie rapide dès qu'un candidat inédit optimal est trouvé (Passe 1 intégrée)
        const candidates = []; // { lesson, sig }
        let fallbackUnseen = null;

        const considerCandidate = (cand, preSig) => {
            const sig = preSig || signatureOf(cand);
            if (!sig) return null;
            candidates.push({ lesson: cand, sig });
            if (hardExcluded.has(sig) || seenSet.has(sig)) return null;
            if (tier === 'remediation') {
                const isGuided = cand.type === 'qcm' || cand.type === 'vrai_faux' || cand.type === 'texte_a_choix';
                const diffOk = !cand.difficulty || cand.difficulty <= 1;
                if (isGuided && diffOk) {
                    return wrapLesson(cand, sig);
                }
                if (!fallbackUnseen) fallbackUnseen = { lesson: cand, sig };
                return null;
            }
            if (tier === 'approfondissement') {
                const diffOk = !cand.difficulty || cand.difficulty >= 2;
                if (diffOk) {
                    return wrapLesson(cand, sig);
                }
                if (!fallbackUnseen) fallbackUnseen = { lesson: cand, sig };
                return null;
            }
            return wrapLesson(cand, sig);
        };

        if (qb && typeof qb.generateOne === 'function') {
            // Inclure les variantes déjà attachées à la leçon si présentes, puis les leçons de la MÊME séquence
            if (subject && Array.isArray(subject.lessons) && subject.lessons[baseIdx]) {
                const baseLesson = subject.lessons[baseIdx];
                if (Array.isArray(baseLesson.variants)) {
                    for (const v of baseLesson.variants) {
                        if (v) {
                            const hit = considerCandidate(v);
                            if (hit) return hit;
                        }
                    }
                }
                // Privilégier les autres leçons inédites appartenant à la même séquence pédagogique
                if (baseLesson.sequenceId) {
                    const sameSeq = subject.lessons.filter((l, i) => i !== baseIdx && l && l.sequenceId === baseLesson.sequenceId);
                    const startPos = sameSeq.length > 0 ? (cleanSalt % sameSeq.length) : 0;
                    for (let k = 0; k < sameSeq.length; k++) {
                        const peer = sameSeq[(startPos + k) % sameSeq.length];
                        const hit = considerCandidate(peer);
                        if (hit) return hit;
                    }
                }
            }

            // Explorer jusqu'à 160 candidats distincts (s'arrête dès le premier inédit optimal)
            const candidateSigs = new Set(candidates.map(c => c.sig));
            const genOpts = targetDifficulty ? { targetDifficulty } : null;
            for (let attempt = 0; attempt < 160; attempt++) {
                const variant = cleanSalt + (attempt % 13) + (tier === 'approfondissement' ? 2 : 0) + Math.floor(attempt / 24) * 5;
                const idxOffset = attempt < 8 ? attempt : (attempt * 3 + Math.floor(attempt / 4));
                const targetIdx = Math.max(0, baseIdx + tierIndexShift + idxOffset);
                const generated = qb.generateOne(sid, targetIdx, norm, variant, genOpts);
                if (generated) {
                    const gSig = signatureOf(generated);
                    if (gSig && !candidateSigs.has(gSig)) {
                        candidateSigs.add(gSig);
                        const cand = {
                            ...generated,
                            title: generated.title || generated.chapter || ('Niveau ' + (baseIdx + 1)),
                        };
                        const hit = considerCandidate(cand, gSig);
                        if (hit) return hit;
                    }
                }
            }
        } else if (subject && Array.isArray(subject.lessons) && subject.lessons[baseIdx]) {
            return wrapLesson(subject.lessons[baseIdx]);
        }

        if (fallbackUnseen) return wrapLesson(fallbackUnseen.lesson, fallbackUnseen.sig);

        // Index O(1) des signatures déjà vues pour les passes 2 et 3
        const seenPosMap = new Map();
        for (let i = 0; i < bucket.seenSignatures.length; i++) {
            seenPosMap.set(bucket.seenSignatures[i], i);
        }

        // Passe 2 : si tout le vivier a déjà été vu, choisir la question vue le PLUS ANCIENNEMENT (FIFO)
        // en évitant strictement hardExcluded et les plus récentes.
        let oldestCand = null;
        let oldestPos = Infinity;
        for (const item of candidates) {
            if (hardExcluded.has(item.sig) || veryRecentSet.has(item.sig)) continue;
            const pos = seenPosMap.has(item.sig) ? seenPosMap.get(item.sig) : -1;
            if (pos < oldestPos) {
                oldestPos = pos;
                oldestCand = item;
            }
        }
        if (oldestCand) return wrapLesson(oldestCand.lesson, oldestCand.sig);

        // Passe 3 : dernier recours — la plus ancienne différente de hardExcluded
        let fallbackOldest = null;
        let fallbackPos = Infinity;
        for (const item of candidates) {
            if (!hardExcluded.has(item.sig)) {
                const pos = seenPosMap.has(item.sig) ? seenPosMap.get(item.sig) : -1;
                if (pos < fallbackPos) {
                    fallbackPos = pos;
                    fallbackOldest = item;
                }
            }
        }
        if (fallbackOldest) return wrapLesson(fallbackOldest.lesson, fallbackOldest.sig);

        // Ultime repli
        const finalLesson = (candidates[0] && candidates[0].lesson) || {
            type: 'qcm',
            title: 'Niveau ' + (baseIdx + 1),
            q: 'Question de révision',
            opts: ['A', 'B', 'C', 'D'],
            correct: 0,
            exp: '',
        };
        return wrapLesson(finalLesson);
    }

    /**
     * Efface l'historique adaptatif d'un seul couple `(subjectId, niveau)`.
     *
     * @param {string} subjectId - Identifiant de matière.
     * @param {string} niveau - Classe scolaire.
     */
    function resetBucket(subjectId, niveau) {
        const state = loadAllState();
        delete state[bucketKey(subjectId, niveau)];
        saveAllState(state);
    }

    /**
     * Réinitialise l'intégralité de l'état adaptatif (toutes matières et classes).
     */
    function resetAll() {
        memoryFallbackState = {};
        saveAllState({});
    }

    return {
        TIER_META,
        signatureOf,
        getTierInfo,
        markSeen,
        recordOutcome,
        getAvoidQuestions,
        getSeenSignatures,
        pickLocalQuestion,
        resetBucket,
        resetAll,
    };
});
