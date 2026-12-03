/* =============================================================================
   AI-PROVIDER.JS — EDUQUEST v3.0.0
   Orchestrateur Multi-IA (n8n + LLM via proxy serveur api/ai.php) & Mode Secours.

   CAPACITÉS :
   1. Pool Multi-IA : accepte des workflows n8n (`n8n_webhook`, avec en-tête
      secret configurable côté serveur) ainsi que des API OpenAI-compatibles
      (OpenAI, Mistral, Groq, Ollama) et Google Gemini configurés en admin.php.
   2. Auto-persistance SQL : les questions générées par n8n/IA via `api/ai.php`
      sont enregistrées dans `questions_bank` et corrigées côté serveur (`bankId`).
   3. Sélection aléatoire pondérée (ou round-robin) avec bascule en cascade.
   4. Mode secours 100 % hors-ligne : délègue à AdaptiveEngine + QuestionBank
      uniquement lorsque SQL / n8n est indisponible (sauf si `sqlOnlyQuestions`).
   ============================================================================= */

(function (root, factory) {
    const api = factory(root);
    if (typeof module === 'object' && module.exports) module.exports = api;
    if (root) root.AiProvider = api;
    if (typeof window !== 'undefined') window.AiProvider = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
    'use strict';

    const GENERATE_WEBHOOK_URL = '';
    const VALIDATE_WEBHOOK_URL = '';
    const FETCH_TIMEOUT_MS = 8000;

    /**
     * Lot par défaut de personas IA pédagogiques locales (surchargé par AdminStore.getAiConfig().localPersonas).
     */
    const AI_POOL = Object.freeze([
        { id: 'ai-athena', name: 'IA Athéna', role: 'Analytique & Académique', icon: '🧠', color: '#4cc9f0', variantOffset: 0, hintPrefix: 'Analyse méthodique (Athéna) : ', enabled: true },
        { id: 'ai-socrate', name: 'IA Socrate', role: 'Maïeutique & Guidée', icon: '🏛️', color: '#ffd166', variantOffset: 1, hintPrefix: 'Piste de réflexion (Socrate) : ', enabled: true },
        { id: 'ai-chronos', name: 'IA Chronos', role: 'Défi & Réflexes', icon: '⚡', color: '#ff9f43', variantOffset: 2, hintPrefix: 'Astuce rapide (Chronos) : ', enabled: true },
        { id: 'ai-davinci', name: 'IA Da Vinci', role: 'Créative & Contextuelle', icon: '🎨', color: '#b388ff', variantOffset: 3, hintPrefix: 'Intuition visuelle (Da Vinci) : ', enabled: true },
        { id: 'ai-turing', name: 'IA Turing', role: 'Algorithmique & Adaptative', icon: '💻', color: '#3ddc97', variantOffset: 4, hintPrefix: 'Décomposition logique (Turing) : ', enabled: true },
    ]);

    let roundRobinCursor = 0;
    let lastSelectedAiId = null;
    const levelResetCounters = {};
    const validationEndpointsByQuestionId = new Map();

    function getAdminStore() {
        if (typeof AdminStore !== 'undefined') return AdminStore;
        if (root && root.AdminStore) return root.AdminStore;
        return null;
    }

    function getQuestionBank() {
        if (typeof QuestionBank !== 'undefined') return QuestionBank;
        if (root && root.QuestionBank) return root.QuestionBank;
        return null;
    }

    function normalizeNiveauSafe(val) {
        const qb = getQuestionBank();
        if (qb && typeof qb.normalizeNiveau === 'function') return qb.normalizeNiveau(val);
        if (typeof Curriculum !== 'undefined' && typeof Curriculum.normalizeNiveau === 'function') {
            return Curriculum.normalizeNiveau(val);
        }
        return String(val || '6eme').toLowerCase().trim() || '6eme';
    }

    function bandForNiveauSafe(val) {
        const qb = getQuestionBank();
        if (qb && typeof qb.bandForNiveau === 'function') return qb.bandForNiveau(val);
        if (typeof Curriculum !== 'undefined' && typeof Curriculum.bandForNiveau === 'function') {
            return Curriculum.bandForNiveau(val);
        }
        const n = normalizeNiveauSafe(val);
        return ['2nde', 'seconde', '1ere', 'premiere', 'terminale', 'bts1', 'bts2'].includes(n) ? 'lycee' : 'college';
    }

    /**
     * Charge paresseusement la banque JS de secours (`question-expander.js` + `question-bank.js`)
     * uniquement lorsque le repli local est requis (évite ~1,17 Mo au démarrage en mode SQL).
     *
     * @returns {Promise<Object|null>}
     */
    async function ensureFallbackBank() {
        const existing = getQuestionBank();
        if (existing) return existing;
        if (typeof window !== 'undefined' && typeof window.ensureFallbackQuestionBank === 'function') {
            return window.ensureFallbackQuestionBank();
        }
        if (typeof document === 'undefined') return null;
        if (ensureFallbackBank._promise) return ensureFallbackBank._promise;
        const load = (src) => new Promise((resolve, reject) => {
            const s = document.createElement('script');
            s.src = src;
            s.async = false;
            s.onload = () => resolve();
            s.onerror = () => reject(new Error('Load failed: ' + src));
            (document.body || document.head).appendChild(s);
        });
        ensureFallbackBank._promise = (async () => {
            try {
                if (typeof window.QuestionExpander === 'undefined') await load('js/core/question-expander.js');
                if (typeof window.QuestionBank === 'undefined') await load('js/question-bank.js');
                return getQuestionBank();
            } catch (_) {
                ensureFallbackBank._promise = null;
                return null;
            }
        })();
        return ensureFallbackBank._promise;
    }

    function getAdaptiveEngine() {
        if (typeof AdaptiveEngine !== 'undefined') return AdaptiveEngine;
        if (root && root.AdaptiveEngine) return root.AdaptiveEngine;
        return null;
    }

    function getQuizEngine() {
        if (typeof QuizEngine !== 'undefined') return QuizEngine;
        if (root && root.QuizEngine) return root.QuizEngine;
        return null;
    }

    /**
     * Charge la configuration IA / n8n effective depuis AdminStore (priorité SQL).
     *
     * @returns {Object} Configuration normalisée
     */
    function getConfig() {
        const store = getAdminStore();
        if (store && typeof store.getAiConfig === 'function') {
            const conf = store.getAiConfig();
            if (conf) {
                return {
                    generateWebhookUrl: conf.generateWebhookUrl || GENERATE_WEBHOOK_URL,
                    validateWebhookUrl: conf.validateWebhookUrl || VALIDATE_WEBHOOK_URL,
                    n8nAuthHeader: conf.n8nAuthHeader || 'X-N8N-Token',
                    n8nAuthToken: conf.n8nAuthToken || '',
                    autoSaveGeneratedToSql: conf.autoSaveGeneratedToSql !== false,
                    sqlOnlyQuestions: Boolean(conf.sqlOnlyQuestions),
                    providers: Array.isArray(conf.providers) ? conf.providers : [],
                    adaptiveMode: conf.adaptiveMode !== false,
                    selectionStrategy: conf.selectionStrategy === 'round_robin' ? 'round_robin' : 'random',
                    timeout: conf.fetchTimeoutMs || conf.timeoutMs || FETCH_TIMEOUT_MS,
                    fallbackToOffline: conf.fallbackToOffline !== false,
                    enableLocalPersonas: conf.enableLocalPersonas !== false,
                    showAiBadgeInQuiz: conf.showAiBadgeInQuiz !== false,
                    localPersonas: Array.isArray(conf.localPersonas) && conf.localPersonas.length > 0
                        ? conf.localPersonas
                        : AI_POOL.slice(),
                };
            }
        }
        return {
            generateWebhookUrl: GENERATE_WEBHOOK_URL,
            validateWebhookUrl: VALIDATE_WEBHOOK_URL,
            n8nAuthHeader: 'X-N8N-Token',
            n8nAuthToken: '',
            autoSaveGeneratedToSql: true,
            sqlOnlyQuestions: false,
            providers: [],
            adaptiveMode: true,
            selectionStrategy: 'random',
            timeout: FETCH_TIMEOUT_MS,
            fallbackToOffline: true,
            enableLocalPersonas: true,
            showAiBadgeInQuiz: true,
            localPersonas: AI_POOL.slice(),
        };
    }

    /** Retourne les personas IA locales actives (pilotables depuis admin.php). */
    function getAiPool() {
        const conf = getConfig();
        const raw = Array.isArray(conf.localPersonas) && conf.localPersonas.length > 0 ? conf.localPersonas : AI_POOL;
        const active = raw.filter(p => p && p.enabled !== false);
        return active.length > 0 ? active.map(p => ({ ...p })) : [];
    }

    /** Sélectionne aléatoirement une persona IA locale en évitant de répéter `excludeId` sur un retry. */
    function pickRandomAi(excludeId) {
        const pool = getAiPool();
        if (pool.length === 0) return null;
        const candidates = excludeId ? pool.filter(a => a.id !== excludeId) : pool;
        const list = candidates.length > 0 ? candidates : pool;
        const chosen = list[Math.floor(Math.random() * list.length)];
        lastSelectedAiId = chosen.id;
        return chosen;
    }

    /** Réinitialise le tirage d'un niveau suite à un échec et sélectionne une autre persona du lot. */
    function resetLevelQuestions(subjectId, index, niveau) {
        const qb = getQuestionBank();
        const norm = (qb && qb.normalizeNiveau) ? qb.normalizeNiveau(niveau) : String(niveau || '6eme').toLowerCase();
        const lvlKey = `${String(subjectId || 'general').toLowerCase()}::${norm}::lvl_${Number(index || 0)}`;
        levelResetCounters[lvlKey] = (levelResetCounters[lvlKey] || 0) + 1;
        const nextAi = pickRandomAi(lastSelectedAiId);
        return {
            resetCount: levelResetCounters[lvlKey],
            aiAgent: nextAi,
        };
    }

    /** Enrichit une leçon locale avec la persona IA active (sans modifier la question d'origine). */
    function enrichLessonWithAi(lesson, aiAgent, isResetAfterFailure) {
        if (!lesson || !aiAgent) return lesson;
        const copy = Object.assign({}, lesson);
        copy.aiAgent = {
            id: aiAgent.id,
            name: aiAgent.name,
            role: aiAgent.role,
            icon: aiAgent.icon,
            color: aiAgent.color,
            hintPrefix: aiAgent.hintPrefix || '',
            adaptedAfterFailure: Boolean(isResetAfterFailure),
        };
        if (copy.hint && aiAgent.hintPrefix && !copy.hint.startsWith(aiAgent.hintPrefix)) {
            copy.hint = aiAgent.hintPrefix + copy.hint;
        }
        return copy;
    }

    /**
     * Retourne la liste des fournisseurs IA / n8n actifs (convertit silencieusement
     * d'éventuelles anciennes entrées `make_webhook` vers `n8n_webhook`).
     *
     * @returns {Array<Object>}
     */
    function getActiveProviders() {
        const conf = getConfig();
        const active = [];
        const seenEndpoints = new Set();

        for (const raw of conf.providers) {
            if (!raw || raw.enabled === false) continue;
            const p = raw.type === 'make_webhook' ? { ...raw, type: 'n8n_webhook' } : { ...raw };
            if (p.type === 'gemini') {
                const ep = p.endpoint || `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(p.model || 'gemini-2.0-flash')}:generateContent`;
                if (!p.apiKey && !p.endpoint) continue;
                active.push({ ...p, endpoint: ep });
                seenEndpoints.add(ep);
            } else if (p.endpoint) {
                active.push(p);
                seenEndpoints.add(p.endpoint);
            }
        }

        // Webhook n8n principal défini via generateWebhookUrl
        if (conf.generateWebhookUrl && !seenEndpoints.has(conf.generateWebhookUrl)) {
            active.push({
                id: 'n8n-default',
                name: 'Workflow IA n8n',
                type: 'n8n_webhook',
                endpoint: conf.generateWebhookUrl,
                validateEndpoint: conf.validateWebhookUrl || '',
                authHeader: conf.n8nAuthHeader || 'X-N8N-Token',
                authToken: conf.n8nAuthToken || '',
                enabled: true,
                weight: 1,
            });
        }
        return active;
    }

    function getServerConfig() {
        const w = (typeof window !== 'undefined') ? window : root;
        const srv = w && w.EDUQUEST_SERVER;
        return (srv && srv.dbMode !== 'fallback' && typeof srv.apiBase === 'string' && srv.apiBase) ? srv : null;
    }

    function getServerCsrf(srv) {
        const w = (typeof window !== 'undefined') ? window : root;
        if (w && w.EduSync && w.EduSync.csrf) return w.EduSync.csrf;
        return (srv && srv.csrf) ? srv.csrf : '';
    }

    async function postServerApi(file, body, timeoutMs = FETCH_TIMEOUT_MS) {
        const srv = getServerConfig();
        if (!srv) throw new Error('Serveur PHP indisponible');
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        try {
            const csrf = getServerCsrf(srv);
            const res = await fetch(srv.apiBase + file, {
                method: 'POST',
                credentials: 'same-origin',
                headers: {
                    'Content-Type': 'application/json',
                    'X-CSRF-Token': csrf,
                },
                body: JSON.stringify(Object.assign({ csrf }, body || {})),
                signal: controller.signal,
            });
            let data = null;
            try { data = await res.json(); } catch (_) { data = null; }
            if (!res.ok) throw new Error((data && data.error) || ('HTTP ' + res.status));
            return data;
        } finally {
            clearTimeout(timer);
        }
    }

    function isConfigured() {
        const srv = getServerConfig();
        if (srv && srv.hasServerAi) return true;
        return getActiveProviders().length > 0;
    }

    /**
     * Ordonne les fournisseurs actifs selon la stratégie ('random' pondéré ou 'round_robin'),
     * en plaçant `excludeProviderId` en fin de file pour encourager la diversité sur un retry.
     */
    function selectProvidersOrder(providers, strategy = 'random', excludeProviderId = null, rng = Math.random) {
        if (!Array.isArray(providers) || providers.length === 0) return [];
        if (providers.length === 1) return providers.slice();

        const preferred = excludeProviderId
            ? providers.filter(p => p.id !== excludeProviderId)
            : providers.slice();
        const deferred = excludeProviderId
            ? providers.filter(p => p.id === excludeProviderId)
            : [];

        const orderPool = (pool) => {
            if (strategy === 'round_robin') {
                const start = roundRobinCursor % pool.length;
                roundRobinCursor = (roundRobinCursor + 1) % pool.length;
                return pool.slice(start).concat(pool.slice(0, start));
            }
            const remaining = pool.slice();
            const picked = [];
            while (remaining.length > 0) {
                const totalWeight = remaining.reduce((acc, p) => acc + Math.max(1, Number(p.weight) || 1), 0);
                let r = rng() * totalWeight;
                let chosenIdx = 0;
                for (let i = 0; i < remaining.length; i++) {
                    r -= Math.max(1, Number(remaining[i].weight) || 1);
                    if (r <= 0) {
                        chosenIdx = i;
                        break;
                    }
                }
                picked.push(remaining.splice(chosenIdx, 1)[0]);
            }
            return picked;
        };

        return orderPool(preferred).concat(deferred);
    }

    async function postJSON(url, body, timeoutMs = FETCH_TIMEOUT_MS, extraHeaders = {}) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        try {
            const res = await fetch(url, {
                method: 'POST',
                headers: Object.assign({ 'Content-Type': 'application/json' }, extraHeaders),
                body: JSON.stringify(body),
                signal: controller.signal,
            });
            if (!res.ok) throw new Error('HTTP ' + res.status);
            return await res.json();
        } finally {
            clearTimeout(timer);
        }
    }

    function extractJsonObject(rawText) {
        if (!rawText) return null;
        if (typeof rawText === 'object') return rawText;
        const txt = String(rawText).trim();
        const fenced = txt.match(/```(?:json)?\s*([\s\S]*?)```/i);
        const candidate = fenced ? fenced[1].trim() : txt;
        try {
            return JSON.parse(candidate);
        } catch (_) {
            const first = candidate.indexOf('{');
            const last = candidate.lastIndexOf('}');
            if (first !== -1 && last > first) {
                try { return JSON.parse(candidate.slice(first, last + 1)); } catch (_) { return null; }
            }
            return null;
        }
    }

    function buildPromptPayload(ctx) {
        const tierLabels = {
            remediation: 'Consolidation (question accessible, notions fondamentales)',
            standard: 'Standard (niveau attendu du programme officiel)',
            approfondissement: 'Approfondissement (question stimulante de défi)',
        };
        const avoidBlock = (ctx.avoidQuestions && ctx.avoidQuestions.length > 0)
            ? `\nQuestions déjà posées à NE PAS répéter ni reformuler :\n- ${ctx.avoidQuestions.slice(-10).join('\n- ')}`
            : '';

        const system = [
            'Tu es un enseignant français expert pour le jeu éducatif EDUQUEST.',
            'Génère UNE question pédagogique rigoureuse, exacte et adaptée au programme scolaire français.',
            'Réponds UNIQUEMENT par un objet JSON valide sans aucun texte autour.',
            'Format QCM attendu : {"type":"qcm","q":"...","opts":["A","B","C","D"],"correct":0,"exp":"Explication claire en 1-2 phrases."}',
            'Les 4 options doivent être toutes distinctes et plausibles, et "correct" est l’indice entier (0..3) de l’unique bonne réponse.',
        ].join(' ');

        const user = [
            `Matière : ${ctx.subjectName || ctx.subjectId}`,
            `Classe : ${ctx.niveau} (${ctx.niveauBand})`,
            `Niveau de jeu : ${ctx.index + 1}`,
            `Difficulté adaptative : ${tierLabels[ctx.difficultyTier] || tierLabels.standard}`,
            avoidBlock,
        ].filter(Boolean).join('\n');

        return { system, user };
    }

    function validateReturnedLesson(lesson, levelIndex, allowServerValidation = false) {
        if (!lesson || typeof lesson !== 'object') return null;
        const rawType = String(lesson.type || 'qcm').trim() || 'qcm';
        const isServerValidatedQcm = Boolean(
            allowServerValidation &&
            rawType === 'qcm' &&
            lesson.correct == null &&
            Array.isArray(lesson.opts) &&
            lesson.opts.length >= 2 &&
            lesson.q
        );

        if (rawType === 'qcm' && !isServerValidatedQcm) {
            if (lesson.correct == null || lesson.correct === '' || typeof lesson.correct === 'boolean') return null;
            const rawCorrect = Number(lesson.correct);
            if (!Number.isInteger(rawCorrect) || !Array.isArray(lesson.opts) || rawCorrect < 0 || rawCorrect >= lesson.opts.length) {
                return null;
            }
        }

        const store = getAdminStore();
        const normalized = (store && typeof store.normalizeLesson === 'function')
            ? store.normalizeLesson({ ...lesson, title: lesson.title || ('Niveau ' + (levelIndex + 1)) })
            : { ...lesson, type: rawType, title: lesson.title || ('Niveau ' + (levelIndex + 1)) };

        // Cas webhook n8n sécurisé où la bonne réponse reste côté workflow
        if (isServerValidatedQcm) {
            normalized.correct = null;
            return normalized;
        }

        if (store && typeof store.validateLesson === 'function') {
            const err = store.validateLesson(normalized);
            if (err) return null;
            return normalized;
        }

        if (normalized.type === 'qcm') {
            if (!normalized.q || !Array.isArray(normalized.opts) || normalized.opts.length < 2) return null;
            if (new Set(normalized.opts.map(o => String(o).trim())).size !== normalized.opts.length) return null;
            const c = Number(normalized.correct);
            if (!Number.isInteger(c) || c < 0 || c >= normalized.opts.length) return null;
            return normalized;
        }
        return normalized.q || normalized.textWithBlanks ? normalized : null;
    }

    /**
     * Appelle directement un fournisseur IA (mode hors serveur PHP uniquement).
     * En production PHP/AlwaysData, tous les appels transitent par `api/ai.php`.
     */
    async function invokeSingleProvider(provider, ctx, timeoutMs) {
        const type = provider.type === 'make_webhook' ? 'n8n_webhook' : (provider.type || 'n8n_webhook');

        if (type === 'n8n_webhook') {
            const conf = getConfig();
            const headers = {};
            const authHeader = String(provider.authHeader || conf.n8nAuthHeader || 'X-N8N-Token').trim();
            const authToken = String(provider.authToken || conf.n8nAuthToken || '').trim();
            if (authHeader && authToken && authToken !== '__SERVER_SECRET__') {
                headers[authHeader] = authToken;
            }
            const data = await postJSON(provider.endpoint, {
                source: 'eduquest',
                mode: 'single',
                count: 1,
                subjectId: ctx.subjectId,
                subjectName: ctx.subjectName,
                index: ctx.index,
                niveau: ctx.niveau,
                niveauBand: ctx.niveauBand,
                filiere: ctx.filiere || '',
                chapitre: ctx.chapitre || '',
                difficultyTier: ctx.difficultyTier,
                avoidQuestions: ctx.avoidQuestions,
                salt: ctx.salt,
            }, timeoutMs, headers);
            const rawLesson = (data && data.lesson)
                ? data.lesson
                : (data && Array.isArray(data.questions) && data.questions[0] ? data.questions[0] : data);
            const questionId = (data && data.questionId) ? String(data.questionId) : null;
            const hasServerValidation = Boolean(questionId && (provider.validateEndpoint || conf.validateWebhookUrl));
            const lesson = validateReturnedLesson(rawLesson, ctx.index, hasServerValidation);
            if (!lesson) throw new Error('Leçon n8n invalide');
            if (questionId && provider.validateEndpoint) {
                if (validationEndpointsByQuestionId.size >= 200) {
                    const oldestKey = validationEndpointsByQuestionId.keys().next().value;
                    if (oldestKey !== undefined) validationEndpointsByQuestionId.delete(oldestKey);
                }
                validationEndpointsByQuestionId.set(questionId, provider.validateEndpoint);
            }
            return { lesson, questionId };
        }

        if (type === 'openai_compatible') {
            const { system, user } = buildPromptPayload(ctx);
            const headers = {};
            if (provider.apiKey && provider.apiKey !== '__SERVER_SECRET__') {
                headers.Authorization = 'Bearer ' + provider.apiKey;
            }
            const data = await postJSON(provider.endpoint, {
                model: provider.model || 'gpt-4o-mini',
                temperature: 0.75,
                response_format: { type: 'json_object' },
                messages: [
                    { role: 'system', content: system },
                    { role: 'user', content: user },
                ],
            }, timeoutMs, headers);
            const content = data?.choices?.[0]?.message?.content;
            const parsed = extractJsonObject(content);
            const lesson = validateReturnedLesson(parsed && parsed.lesson ? parsed.lesson : parsed, ctx.index);
            if (!lesson) throw new Error('Réponse OpenAI-compatible invalide');
            return { lesson, questionId: null };
        }

        if (type === 'gemini') {
            const { system, user } = buildPromptPayload(ctx);
            const headers = {};
            if (provider.apiKey && provider.apiKey !== '__SERVER_SECRET__') {
                headers['x-goog-api-key'] = provider.apiKey;
            }
            const data = await postJSON(provider.endpoint, {
                system_instruction: { parts: [{ text: system }] },
                contents: [{ role: 'user', parts: [{ text: user }] }],
                generationConfig: {
                    temperature: 0.75,
                    responseMimeType: 'application/json',
                },
            }, timeoutMs, headers);
            const content = data?.candidates?.[0]?.content?.parts?.[0]?.text;
            const parsed = extractJsonObject(content);
            const lesson = validateReturnedLesson(parsed && parsed.lesson ? parsed.lesson : parsed, ctx.index);
            if (!lesson) throw new Error('Réponse Gemini invalide');
            return { lesson, questionId: null };
        }

        throw new Error('Type de fournisseur IA inconnu : ' + type);
    }

    /**
     * Récupère une question pour ce niveau :
     * 1. Si un workflow n8n / fournisseur IA serveur est configuré : interroge `api/ai.php`
     *    (avec auto-persistance optionnelle dans `questions_bank`).
     * 2. Sinon (ou en cas d'indisponibilité) : utilise la leçon SQL déjà priorisée ou
     *    le moteur de secours local (AdaptiveEngine + QuestionBank).
     */
    async function fetchQuestion(subjectId, index, niveauOrBand, opts = {}) {
        const qb = getQuestionBank();
        const ae = getAdaptiveEngine();
        const conf = getConfig();

        const norm = normalizeNiveauSafe(niveauOrBand);
        const niveauBand = bandForNiveauSafe(norm);
        const salt = Math.max(0, Number(opts.salt != null ? opts.salt : opts.variant) || 0);
        const excludeSignatures = Array.isArray(opts.excludeSignatures) ? opts.excludeSignatures.filter(Boolean) : [];
        const excludedSet = new Set(excludeSignatures);
        const realLocalLesson = (opts.localLesson && !opts.localLesson._lazyPlaceholder && opts.localLesson.q)
            ? opts.localLesson
            : null;

        const tierInfo = (ae && typeof ae.getTierInfo === 'function')
            ? ae.getTierInfo(subjectId, norm)
            : { id: 'standard', label: 'Standard', shortLabel: 'Standard', icon: '⚡' };
        const avoidQuestions = (ae && typeof ae.getAvoidQuestions === 'function')
            ? ae.getAvoidQuestions(subjectId, norm, 12)
            : [];

        const srv = getServerConfig();
        const activeProviders = getActiveProviders();
        if (srv && (srv.hasServerAi || activeProviders.length > 0) && opts.forceLocal !== true) {
            const difficultyTier = conf.adaptiveMode ? tierInfo.id : 'standard';
            try {
                const data = await postServerApi('ai.php', {
                    action: 'fetch',
                    subjectId,
                    subjectName: opts.subjectName || (opts.subject && opts.subject.name) || subjectId,
                    index,
                    niveau: norm,
                    niveauBand,
                    filiere: opts.filiere || '',
                    chapitre: opts.chapitre || '',
                    difficultyTier,
                    avoidQuestions,
                    excludeProviderId: opts.excludeProviderId || null,
                    salt,
                }, conf.timeout);
                if (data && data.ok && data.lesson) {
                    const sig = (ae && typeof ae.signatureOf === 'function')
                        ? ae.signatureOf(data.lesson)
                        : ((qb && qb.questionSignature) ? qb.questionSignature(data.lesson) : '');
                    if (!sig || !excludedSet.has(sig)) {
                        if (ae && typeof ae.markSeen === 'function') {
                            ae.markSeen(subjectId, norm, data.lesson);
                        }
                        return {
                            lesson: data.lesson,
                            questionId: data.questionId || data.lesson.aiQuestionId || null,
                            bankId: data.bankId || data.lesson.bankId || null,
                            savedToSql: Boolean(data.savedToSql),
                            source: 'ai',
                            providerId: data.providerId || 'n8n-default',
                            providerName: data.providerName || 'Workflow IA n8n',
                            difficultyTier,
                            tierInfo,
                            signature: sig,
                        };
                    }
                }
            } catch (err) {
                console.warn('[AiProvider] Proxy IA / n8n serveur indisponible, repli adaptatif local.', err);
            }
        } else if (!srv && activeProviders.length > 0 && opts.forceLocal !== true) {
            const ordered = selectProvidersOrder(activeProviders, conf.selectionStrategy, opts.excludeProviderId || null);
            const ctx = {
                subjectId,
                subjectName: opts.subjectName || (opts.subject && opts.subject.name) || subjectId,
                index,
                niveau: norm,
                niveauBand,
                filiere: opts.filiere || '',
                chapitre: opts.chapitre || '',
                difficultyTier: conf.adaptiveMode ? tierInfo.id : 'standard',
                avoidQuestions,
                salt,
            };

            for (const provider of ordered) {
                try {
                    const result = await invokeSingleProvider(provider, ctx, conf.timeout);
                    const sig = (ae && typeof ae.signatureOf === 'function')
                        ? ae.signatureOf(result.lesson)
                        : ((qb && qb.questionSignature) ? qb.questionSignature(result.lesson) : '');
                    if (sig && excludedSet.has(sig)) {
                        throw new Error('Question IA déjà exclue (doublon évité)');
                    }
                    if (ae && typeof ae.markSeen === 'function') {
                        ae.markSeen(subjectId, norm, result.lesson);
                    }
                    return {
                        lesson: result.lesson,
                        questionId: result.questionId,
                        bankId: null,
                        savedToSql: false,
                        source: 'ai',
                        providerId: provider.id,
                        providerName: provider.name || 'Workflow IA n8n',
                        difficultyTier: ctx.difficultyTier,
                        tierInfo,
                        signature: sig,
                    };
                } catch (err) {
                    console.warn(`[AiProvider] Fournisseur "${provider.name || provider.id}" indisponible, bascule suivante.`, err);
                }
            }
        }

        // Repli local adaptatif & non-répétitif (respecte la leçon SQL prioritaire si fournie)
        const isAfterFailure = Boolean(opts && (opts.afterFailure || opts.resetOnFailure || salt > 0 || excludeSignatures.length > 0));
        const chosenPersona = conf.enableLocalPersonas
            ? ((opts && opts.aiAgent) ? opts.aiAgent : pickRandomAi(isAfterFailure ? (opts.excludePersonaId || lastSelectedAiId) : null))
            : null;
        const lvlKey = `${String(subjectId || 'general').toLowerCase()}::${norm}::lvl_${Number(index || 0)}`;
        const resetOffset = levelResetCounters[lvlKey] || 0;
        const effectiveSalt = (salt > 0 || isAfterFailure)
            ? (salt + (chosenPersona ? (chosenPersona.variantOffset || 0) : 0) + resetOffset * 3)
            : 0;

        if (ae && typeof ae.pickLocalQuestion === 'function') {
            if (realLocalLesson && salt === 0 && !isAfterFailure) {
                const localSig = ae.signatureOf(realLocalLesson);
                if (localSig && !excludedSet.has(localSig) && !ae.getSeenSignatures(subjectId, norm).includes(localSig)) {
                    ae.markSeen(subjectId, norm, realLocalLesson);
                    const enrichedLocal = enrichLessonWithAi(realLocalLesson, chosenPersona, false);
                    return {
                        lesson: enrichedLocal,
                        questionId: null,
                        bankId: realLocalLesson.bankId || null,
                        source: realLocalLesson.bankId ? 'sql' : 'local',
                        providerId: chosenPersona ? chosenPersona.id : (realLocalLesson.bankId ? 'sql-bank' : 'local-adaptive'),
                        providerName: chosenPersona
                            ? `${chosenPersona.name} · ${tierInfo.shortLabel}`
                            : (realLocalLesson.bankId ? 'Banque SQL' : (conf.adaptiveMode ? `Moteur adaptatif (${tierInfo.shortLabel})` : 'Banque locale')),
                        difficultyTier: conf.adaptiveMode ? tierInfo.id : 'standard',
                        tierInfo,
                        signature: localSig,
                        aiAgent: chosenPersona,
                    };
                }
            }
            // Charge la banque JS de secours à la demande si on a besoin de générer/étendre localement
            const sqlOnly = Boolean(srv && srv.dbMode === 'sql' && conf.sqlOnlyQuestions === true);
            if (!sqlOnly && !getQuestionBank()) {
                await ensureFallbackBank();
            }
            const cleanLessons = (opts.subject && Array.isArray(opts.subject.lessons))
                ? opts.subject.lessons.filter(l => l && !l._lazyPlaceholder && l.q)
                : null;
            const subjectForAdaptive = opts.subject
                ? Object.assign({}, opts.subject, cleanLessons ? { lessons: cleanLessons } : {})
                : (realLocalLesson ? { id: subjectId, lessons: { [index]: realLocalLesson } } : null);
            const picked = ae.pickLocalQuestion({
                subject: subjectForAdaptive,
                subjectId,
                levelIndex: index,
                niveau: norm,
                salt: effectiveSalt,
                excludeSignatures,
                adaptiveMode: conf.adaptiveMode,
            });
            const enrichedPicked = enrichLessonWithAi(picked.lesson, chosenPersona, isAfterFailure);
            return {
                lesson: enrichedPicked,
                questionId: null,
                bankId: (picked.lesson && picked.lesson.bankId) || null,
                source: (picked.lesson && picked.lesson.bankId) ? 'sql' : 'local',
                providerId: chosenPersona ? chosenPersona.id : picked.providerId,
                providerName: chosenPersona
                    ? `${chosenPersona.name} · ${picked.tierInfo ? picked.tierInfo.shortLabel : tierInfo.shortLabel}`
                    : picked.providerName,
                difficultyTier: picked.difficultyTier,
                tierInfo: picked.tierInfo,
                signature: picked.signature,
                aiAgent: chosenPersona,
            };
        }

        const variant = effectiveSalt;
        const rawLesson = (opts && opts.localLesson && variant === 0)
            ? opts.localLesson
            : (qb ? qb.getLesson(opts.subject || subjectId, index, norm, variant) : null);
        const lesson = enrichLessonWithAi(rawLesson, chosenPersona, isAfterFailure);
        const sig = (qb && qb.questionSignature && lesson) ? qb.questionSignature(lesson) : '';
        return {
            lesson,
            questionId: null,
            bankId: (lesson && lesson.bankId) || null,
            source: (lesson && lesson.bankId) ? 'sql' : 'local',
            providerId: chosenPersona ? chosenPersona.id : 'local-bank',
            providerName: chosenPersona ? chosenPersona.name : 'Banque locale',
            difficultyTier: 'standard',
            tierInfo,
            signature: sig,
            aiAgent: chosenPersona,
        };
    }

    /**
     * Soumet une réponse et retourne le résultat de correction (priorité serveur SQL / n8n).
     */
    async function submitAnswer(questionId, lesson, rawAnswer) {
        const conf = getConfig();
        const srv = getServerConfig();

        // Validation côté serveur pour les questions de la banque SQL (questions_bank)
        if (srv && lesson && lesson.serverValidated && lesson.bankId) {
            try {
                const data = await postServerApi('quiz.php', {
                    action: 'check',
                    bankId: lesson.bankId,
                    answer: rawAnswer,
                }, conf.timeout);
                if (data && typeof data.isCorrect === 'boolean') {
                    return {
                        isCorrect: data.isCorrect,
                        explanation: data.explanation || '',
                        answerKey: data.answerKey || {},
                    };
                }
            } catch (err) {
                console.warn('[AiProvider] Vérification serveur (quiz.php) indisponible.', err);
            }
            return {
                isCorrect: false,
                explanation: 'Vérification serveur indisponible. Réessaie dans un instant.',
                answerKey: {},
            };
        }

        // Validation côté serveur pour les questions générées via le proxy IA / n8n (api/ai.php)
        const aiQid = (lesson && lesson.aiQuestionId) || (questionId && String(questionId).startsWith('ai_') ? String(questionId) : '');
        if (srv && aiQid && (lesson && lesson.serverValidated)) {
            try {
                const data = await postServerApi('ai.php', {
                    action: 'validate',
                    questionId: aiQid,
                    answer: rawAnswer,
                }, conf.timeout);
                if (data && typeof data.isCorrect === 'boolean') {
                    return {
                        isCorrect: data.isCorrect,
                        explanation: data.explanation || '',
                        answerKey: data.answerKey || {},
                    };
                }
            } catch (err) {
                console.warn('[AiProvider] Vérification IA / n8n serveur (ai.php) indisponible.', err);
            }
            return {
                isCorrect: false,
                explanation: 'Vérification IA serveur indisponible. Réessaie dans un instant.',
                answerKey: {},
            };
        }

        const validateUrl = (questionId && validationEndpointsByQuestionId.get(questionId)) || conf.validateWebhookUrl;
        if (!srv && questionId && validateUrl) {
            try {
                const headers = {};
                if (conf.n8nAuthHeader && conf.n8nAuthToken && conf.n8nAuthToken !== '__SERVER_SECRET__') {
                    headers[conf.n8nAuthHeader] = conf.n8nAuthToken;
                }
                const data = await postJSON(validateUrl, { questionId, answer: rawAnswer }, conf.timeout, headers);
                if (data && typeof data.isCorrect === 'boolean') {
                    validationEndpointsByQuestionId.delete(questionId);
                    return { isCorrect: data.isCorrect, explanation: data.explanation || '', answerKey: data.answerKey || {} };
                }
            } catch (err) {
                console.warn('[AiProvider] Validation n8n injoignable, correction locale de secours.', err);
            }
        }
        const qe = getQuizEngine();
        const isCorrect = qe ? qe.grade(lesson, rawAnswer) : false;
        return { isCorrect, explanation: (lesson && lesson.exp) || '', answerKey: lesson || {} };
    }

    /** Teste un workflow n8n ou fournisseur IA précis depuis admin.php. */
    async function testProvider(provider, sampleCtx = {}) {
        const conf = getConfig();
        const srv = getServerConfig();
        const started = Date.now();
        if (srv && provider && provider.id) {
            try {
                const data = await postServerApi('ai.php', {
                    action: 'test',
                    providerId: provider.id,
                }, conf.timeout);
                if (data && data.ok) {
                    return { ok: true, latencyMs: data.latencyMs || (Date.now() - started), lesson: data.lesson || { q: 'OK' } };
                }
                return {
                    ok: false,
                    latencyMs: (data && data.latencyMs) || (Date.now() - started),
                    error: (data && data.error) || 'Échec du test serveur.',
                };
            } catch (err) {
                return { ok: false, latencyMs: Date.now() - started, error: err && err.message ? err.message : String(err) };
            }
        }
        const ctx = {
            subjectId: sampleCtx.subjectId || 'maths',
            subjectName: sampleCtx.subjectName || 'Mathématiques',
            index: 0,
            niveau: sampleCtx.niveau || '6eme',
            niveauBand: 'college',
            difficultyTier: 'standard',
            avoidQuestions: [],
            salt: Date.now() % 1000,
        };
        try {
            const res = await invokeSingleProvider(provider, ctx, conf.timeout);
            return { ok: true, latencyMs: Date.now() - started, lesson: res.lesson };
        } catch (err) {
            return { ok: false, latencyMs: Date.now() - started, error: err && err.message ? err.message : String(err) };
        }
    }

    return {
        AI_POOL,
        getAiPool,
        pickRandomAi,
        resetLevelQuestions,
        isConfigured,
        getActiveProviders,
        selectProvidersOrder,
        fetchQuestion,
        submitAnswer,
        testProvider,
    };
});
