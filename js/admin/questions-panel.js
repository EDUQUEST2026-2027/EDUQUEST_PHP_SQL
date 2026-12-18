/* =============================================================================
   JS/ADMIN/QUESTIONS-PANEL.JS — EDUQUEST v3.3.0
   Onglet « Banque SQL & n8n » du panneau d'administration :
   - CRUD complet sur la table SQL `questions_bank` (6 types de quiz)
   - Générateur de lots via webhook n8n → persistance SQL avec déduplication
   - Importation en lot depuis la banque JS de secours → SQL
   - Lazy-loading : aucun appel réseau tant que l'onglet n'est pas ouvert
   ============================================================================= */

(function () {
    'use strict';

    const TYPES = [
        { id: 'qcm', label: 'QCM (4 choix)' },
        { id: 'vrai_faux', label: 'Vrai / Faux' },
        { id: 'reponse_courte', label: 'Réponse courte' },
        { id: 'drag_and_drop', label: 'Association (paires)' },
        { id: 'texte_a_trous', label: 'Texte à trous' },
        { id: 'texte_a_choix', label: 'Texte à choix' },
    ];

    const SOURCES = [
        { id: '', label: 'Toutes sources' },
        { id: 'manual', label: 'Manuelle' },
        { id: 'n8n', label: 'n8n' },
        { id: 'ai', label: 'IA externe' },
        { id: 'import_js', label: 'Import secours JS' },
        { id: 'import_file', label: 'Import fichier' },
    ];

    const state = {
        loaded: false,
        loading: false,
        busy: '',
        error: '',
        items: [],
        total: 0,
        stats: { total: 0, active: 0, n8n: 0, manual: 0 },
        limit: 25,
        offset: 0,
        filters: { matiere: '', level: '', type: '', source: '', actif: '', q: '' },
        editor: null, // null | { mode: 'create'|'edit', id: number|null, draft: Object }
        gen: { matiere: '', level: '', filiere: '' },
        genResult: null,
        importResult: null,
        importProgress: '',
        reports: [],
        reportsOpenCount: 0,
        reportsFilter: 'ouvert',
        fileImportResult: null,
    };

    /** Vrai pour un administrateur (les cartes de contrôle de la banque sont réservées aux admins). */
    function isFullAdminUi() {
        const me = (typeof DB !== 'undefined' && DB.getCurrentUser) ? DB.getCurrentUser() : null;
        return Boolean(me && me.role === 'admin');
    }

    function getApi() {
        return window.EduAdminApi;
    }

    function getSubjectsList() {
        if (typeof AdminStore !== 'undefined' && typeof AdminStore.listEditable === 'function' && typeof AdminStore.getDefaultSubjects === 'function') {
            return AdminStore.listEditable(AdminStore.getDefaultSubjects());
        }
        return [];
    }

    function getLevelsList() {
        if (typeof AdminStore !== 'undefined' && typeof AdminStore.getLevels === 'function') {
            return AdminStore.getLevels();
        }
        return [{ id: '6eme', label: '6e' }, { id: '3eme', label: '3e' }, { id: 'terminale', label: 'Terminale' }];
    }

    function getFilieresList() {
        if (typeof AdminStore !== 'undefined' && typeof AdminStore.getFilieres === 'function') {
            return AdminStore.getFilieres();
        }
        return [];
    }

    function getAllowedLevelsForSubject(matId) {
        const all = getLevelsList();
        const sub = getSubjectsList().find(s => s && s.id === matId);
        if (!sub) return all;
        const allowed = (typeof AdminStore !== 'undefined' && typeof AdminStore.defaultAllowedNiveauxForSubject === 'function')
            ? AdminStore.defaultAllowedNiveauxForSubject(sub)
            : (Array.isArray(sub.allowedNiveaux) && sub.allowedNiveaux.length ? sub.allowedNiveaux : null);
        if (!Array.isArray(allowed) || !allowed.length) return all;
        const filtered = all.filter(l => allowed.includes(l.id));
        return filtered.length ? filtered : all;
    }

    function getAllowedFilieresForSubject(matId, levelId) {
        const all = getFilieresList();
        const sub = getSubjectsList().find(s => s && s.id === matId);
        const subFils = (sub && Array.isArray(sub.allowedFilieres) && sub.allowedFilieres.length) ? sub.allowedFilieres : ['all'];
        return all.filter(fi => {
            if (!fi || !fi.id) return false;
            if (!subFils.includes('all') && !subFils.includes(fi.id)) return false;
            if (levelId && Array.isArray(fi.allowedNiveaux) && fi.allowedNiveaux.length && !fi.allowedNiveaux.includes(levelId)) {
                return false;
            }
            return true;
        });
    }

    function getAiProvidersList() {
        if (typeof AdminStore !== 'undefined' && typeof AdminStore.getAiConfig === 'function') {
            const cfg = AdminStore.getAiConfig();
            return Array.isArray(cfg.providers) ? cfg.providers.filter(p => p && p.enabled !== false) : [];
        }
        return [];
    }

    /**
     * Convertit une ligne `questions_bank` en brouillon plat pour le formulaire d'édition.
     * @param {Object|null} row
     * @returns {Object}
     */
    function rowToDraft(row) {
        if (!row) {
            const subs = getSubjectsList();
            const lvls = getLevelsList();
            return {
                matiere: subs[0] ? subs[0].id : 'maths',
                level: lvls[0] ? lvls[0].id : '6eme',
                filiere: '',
                chapitre: '',
                difficulte: 1,
                type: 'qcm',
                enonce: '',
                optionsText: 'Option A\nOption B\nOption C\nOption D',
                correctIndex: 0,
                vfAnswer: '0',
                shortAnswer: '',
                acceptedText: '',
                pairsText: 'Élément 1 => Correspondance 1\nÉlément 2 => Correspondance 2',
                orderText: 'Étape 1\nÉtape 2\nÉtape 3',
                blanksText: 'Réponse 1',
                indice: '',
                explication: '',
                actif: true,
            };
        }
        const lesson = row.lesson || {};
        const type = row.type || lesson.type || 'qcm';
        const draft = {
            matiere: row.matiere || 'maths',
            level: row.level || '6eme',
            filiere: row.filiere || '',
            chapitre: row.chapitre || lesson.title || '',
            difficulte: Number(row.difficulte || 1),
            type,
            enonce: row.enonce || lesson.q || '',
            optionsText: '',
            correctIndex: 0,
            vfAnswer: '0',
            shortAnswer: '',
            acceptedText: '',
            pairsText: '',
            orderText: '',
            blanksText: '',
            indice: row.indice || lesson.hint || '',
            explication: row.explication || lesson.exp || lesson.explain || '',
            actif: row.actif !== false,
        };

        if (type === 'qcm') {
            const opts = Array.isArray(lesson.opts) ? lesson.opts : (Array.isArray(lesson.options) ? lesson.options : []);
            draft.optionsText = opts.join('\n');
            draft.correctIndex = Number.isInteger(lesson.correct) ? lesson.correct : 0;
        } else if (type === 'vrai_faux') {
            const isFalse = lesson.correct === false || lesson.correct === 0 || String(row.bonne_reponse || '').toLowerCase() === 'faux';
            draft.vfAnswer = isFalse ? '1' : '0';
        } else if (type === 'reponse_courte') {
            const acc = Array.isArray(lesson.accepted) ? lesson.accepted : [];
            draft.shortAnswer = String(row.bonne_reponse || acc[0] || '');
            draft.acceptedText = acc.join('\n');
        } else if (type === 'drag_and_drop' || type === 'association') {
            draft.type = 'drag_and_drop';
            const pairs = lesson.pairs;
            if (Array.isArray(pairs)) {
                draft.pairsText = pairs.map(p => `${p[0] || ''} => ${p[1] || ''}`).join('\n');
            } else if (pairs && typeof pairs === 'object') {
                draft.pairsText = Object.entries(pairs).map(([k, v]) => `${k} => ${v}`).join('\n');
            }
        } else if (type === 'texte_a_choix') {
            const blanks = Array.isArray(lesson.blanks) ? lesson.blanks : [];
            draft.blanksText = blanks.map(b => Array.isArray(b) ? b[0] : b).join('\n');
            const choices = Array.isArray(lesson.choices) ? lesson.choices : [];
            draft.orderText = choices.map(c => Array.isArray(c) ? c.join(' | ') : String(c)).join('\n');
        } else if (type === 'texte_a_trous' || type === 'texte_trous') {
            draft.type = 'texte_a_trous';
            const blanks = Array.isArray(lesson.blanks) ? lesson.blanks : [];
            draft.blanksText = blanks.map(b => Array.isArray(b) ? b[0] : b).join('\n');
        }
        return draft;
    }

    /**
     * Collecte le formulaire d'édition et construit le payload attendu par `api/questions.php`.
     * @returns {{ok: boolean, payload?: Object, error?: string}}
     */
    function collectEditorPayload() {
        const val = id => {
            const el = document.getElementById(id);
            return el ? el.value : '';
        };
        const type = val('admQType') || 'qcm';
        const matiere = val('admQMatiere').trim();
        const level = val('admQLevel').trim() || '6eme';
        const filiere = val('admQFiliere').trim();
        const chapitre = val('admQChapitre').trim();
        const difficulte = Math.max(1, Math.min(3, parseInt(val('admQDiff'), 10) || 1));
        const q = val('admQEnonce').trim();
        const hint = val('admQIndice').trim();
        const explain = val('admQExplication').trim();
        const actifEl = document.getElementById('admQActif');
        const actif = actifEl ? Boolean(actifEl.checked) : true;

        if (!matiere) return { ok: false, error: 'Sélectionnez une matière.' };
        if (q.length < 3) return { ok: false, error: 'L\'énoncé de la question est trop court.' };

        const payload = {
            matiere,
            level,
            filiere: filiere || null,
            chapitre: chapitre || null,
            title: chapitre || null,
            difficulte,
            type,
            q,
            hint,
            indice: hint,
            exp: explain,
            explication: explain,
            actif,
        };

        if (type === 'qcm') {
            const options = val('admQOptions').split(/\r?\n/).map(s => s.trim()).filter(Boolean);
            if (options.length < 2) return { ok: false, error: 'Saisissez au moins 2 choix (un par ligne).' };
            const correct = Math.max(0, Math.min(options.length - 1, parseInt(val('admQCorrectIdx'), 10) || 0));
            payload.opts = options;
            payload.options = options;
            payload.correct = correct;
        } else if (type === 'vrai_faux') {
            payload.correct = val('admQVf') !== '1';
        } else if (type === 'reponse_courte') {
            const mainAns = val('admQShortAns').trim();
            const extra = val('admQAccepted').split(/\r?\n/).map(s => s.trim()).filter(Boolean);
            const accepted = Array.from(new Set([mainAns].concat(extra).filter(Boolean)));
            if (!accepted.length) return { ok: false, error: 'Indiquez au moins une réponse attendue.' };
            payload.answer = accepted[0];
            payload.accepted = accepted;
        } else if (type === 'drag_and_drop' || type === 'association') {
            payload.type = 'drag_and_drop';
            const pairsObj = {};
            val('admQPairs').split(/\r?\n/)
                .map(line => line.split(/=>|->|=/).map(s => s.trim()))
                .filter(parts => parts.length >= 2 && parts[0] && parts[1])
                .forEach(parts => { pairsObj[parts[0]] = parts.slice(1).join(' = '); });
            if (Object.keys(pairsObj).length < 2) return { ok: false, error: 'Saisissez au moins 2 paires au format « Gauche => Droite ».' };
            payload.pairs = pairsObj;
        } else if (type === 'texte_a_choix') {
            const blanks = val('admQBlanks').split(/\r?\n/).map(s => s.trim()).filter(Boolean);
            const choices = val('admQOrder').split(/\r?\n/)
                .map(line => line.split('|').map(s => s.trim()).filter(Boolean))
                .filter(arr => arr.length >= 2);
            if (!blanks.length || choices.length !== blanks.length) {
                return { ok: false, error: 'Saisissez autant de lignes de choix (« opt1 | opt2 ») que de réponses de trous.' };
            }
            payload.textWithBlanks = q;
            payload.blanks = blanks;
            payload.choices = choices;
        } else if (type === 'texte_a_trous' || type === 'texte_trous') {
            payload.type = 'texte_a_trous';
            const blanks = val('admQBlanks').split(/\r?\n/).map(s => s.trim()).filter(Boolean);
            if (!blanks.length) return { ok: false, error: 'Saisissez au moins une réponse de trou (une par ligne).' };
            payload.textWithBlanks = q;
            payload.blanks = blanks;
        }

        return { ok: true, payload };
    }

    /**
     * Récupère les questions de la banque JS de secours pour une matière et un niveau.
     * @param {string} matiere
     * @param {string} level
     * @returns {Array<Object>}
     */
    function extractFallbackLessons(matiere, level, maxCount) {
        const out = [];
        const limit = Math.max(1, Math.min(100, Number(maxCount) || 50));
        try {
            let list = null;
            if (typeof QuestionBank !== 'undefined') {
                if (typeof QuestionBank.extend === 'function') {
                    const ext = QuestionBank.extend({ id: matiere, name: matiere, lessons: [] }, limit, level);
                    list = ext && Array.isArray(ext.lessons) ? ext.lessons : null;
                } else if (typeof QuestionBank.getQuestionsForNiveau === 'function') {
                    list = QuestionBank.getQuestionsForNiveau(matiere, level);
                }
            }
            if (Array.isArray(list)) {
                list.forEach((item, idx) => {
                    if (item && typeof item === 'object' && (item.q || item.textWithBlanks) && !item._lazyPlaceholder) {
                        out.push(Object.assign({ matiere, level, ordre: idx + 1 }, item));
                    }
                });
            }
        } catch { /* fallback */ }

        if (out.length === 0 && typeof RAW_DASH_SUBJECTS !== 'undefined' && Array.isArray(RAW_DASH_SUBJECTS)) {
            const sub = RAW_DASH_SUBJECTS.find(s => s && s.id === matiere);
            if (sub && Array.isArray(sub.lessons)) {
                sub.lessons.forEach((item, idx) => {
                    if (item && typeof item === 'object' && item.q) {
                        out.push(Object.assign({ matiere, level, ordre: idx + 1 }, item));
                    }
                });
            }
        }
        return out;
    }

    function renderTypeSpecificFields(draft) {
        const api = getApi();
        const t = draft.type || 'qcm';
        if (t === 'qcm') {
            return `
                <div class="adm-grid-2">
                    <div class="adm-field">
                        <label>Options QCM (une par ligne, 2 à 6 choix)</label>
                        <textarea class="adm-textarea" id="admQOptions" rows="4">${api.esc(draft.optionsText)}</textarea>
                    </div>
                    <div class="adm-field">
                        <label>Index de la bonne réponse (0 = 1re ligne, 1 = 2e…)</label>
                        <input class="adm-input" type="number" id="admQCorrectIdx" min="0" max="5" value="${api.esc(draft.correctIndex)}">
                    </div>
                </div>`;
        }
        if (t === 'vrai_faux') {
            return `
                <div class="adm-field">
                    <label>Bonne réponse</label>
                    <select class="adm-select" id="admQVf">
                        <option value="0"${draft.vfAnswer === '0' ? ' selected' : ''}>Vrai</option>
                        <option value="1"${draft.vfAnswer === '1' ? ' selected' : ''}>Faux</option>
                    </select>
                </div>`;
        }
        if (t === 'reponse_courte') {
            return `
                <div class="adm-grid-2">
                    <div class="adm-field">
                        <label>Réponse principale attendue</label>
                        <input class="adm-input" id="admQShortAns" value="${api.esc(draft.shortAnswer)}" placeholder="Ex: 1789">
                    </div>
                    <div class="adm-field">
                        <label>Variantes acceptées (une par ligne, optionnel)</label>
                        <textarea class="adm-textarea" id="admQAccepted" rows="3">${api.esc(draft.acceptedText)}</textarea>
                    </div>
                </div>`;
        }
        if (t === 'drag_and_drop' || t === 'association') {
            return `
                <div class="adm-field">
                    <label>Paires à associer (format « Gauche =&gt; Droite », une par ligne)</label>
                    <textarea class="adm-textarea" id="admQPairs" rows="4">${api.esc(draft.pairsText)}</textarea>
                </div>`;
        }
        if (t === 'texte_a_choix') {
            return `
                <div class="adm-grid-2">
                    <div class="adm-field">
                        <label>Bonnes réponses des trous <code>___</code> (une par ligne)</label>
                        <textarea class="adm-textarea" id="admQBlanks" rows="3">${api.esc(draft.blanksText)}</textarea>
                    </div>
                    <div class="adm-field">
                        <label>Choix par trou (une ligne par trou : <code>option A | option B | option C</code>)</label>
                        <textarea class="adm-textarea" id="admQOrder" rows="3">${api.esc(draft.orderText)}</textarea>
                    </div>
                </div>`;
        }
        return `
            <div class="adm-field">
                <label>Réponses des trous <code>___</code> dans l'énoncé (une par ligne, dans l'ordre)</label>
                <textarea class="adm-textarea" id="admQBlanks" rows="3">${api.esc(draft.blanksText)}</textarea>
            </div>`;
    }

    function renderEditor() {
        if (!state.editor) return '';
        const api = getApi();
        const d = state.editor.draft;
        const subjects = getSubjectsList();
        const edMat = d.matiere || (subjects[0] ? subjects[0].id : '');
        const levels = getAllowedLevelsForSubject(edMat);
        const edLvl = levels.some(l => l.id === d.level) ? d.level : (levels[0] ? levels[0].id : d.level);
        d.matiere = edMat;
        d.level = edLvl;
        const filieres = getAllowedFilieresForSubject(edMat, edLvl);
        if (d.filiere && !filieres.some(f => f.id === d.filiere)) d.filiere = '';
        const isEdit = state.editor.mode === 'edit';

        return `
            <div class="adm-card" style="border-color:rgba(95,212,230,0.45);">
                <div class="adm-toolbar">
                    <h2 style="margin:0;">${isEdit ? ('✏️ Modifier la question SQL #' + api.esc(state.editor.id)) : '➕ Nouvelle question SQL'}</h2>
                    <button type="button" class="adm-btn adm-btn-ghost" data-q-act="cancel_edit">✕ Fermer</button>
                </div>
                <div class="adm-form" style="margin-top:10px;">
                    <div class="adm-grid-3">
                        <div class="adm-field">
                            <label>Matière</label>
                            <select class="adm-select" id="admQMatiere">
                                ${subjects.map(s => `<option value="${api.esc(s.id)}"${s.id === d.matiere ? ' selected' : ''}>${api.esc(s.name || s.id)}</option>`).join('')}
                            </select>
                        </div>
                        <div class="adm-field">
                            <label>Niveau</label>
                            <select class="adm-select" id="admQLevel">
                                ${levels.map(l => `<option value="${api.esc(l.id)}"${l.id === d.level ? ' selected' : ''}>${api.esc(l.label || l.id)}</option>`).join('')}
                            </select>
                        </div>
                        <div class="adm-field">
                            <label>Filière (optionnel)</label>
                            <select class="adm-select" id="admQFiliere">
                                <option value="">Toutes filières</option>
                                ${filieres.map(f => `<option value="${api.esc(f.id)}"${f.id === d.filiere ? ' selected' : ''}>${api.esc(f.label || f.name || f.id)}</option>`).join('')}
                            </select>
                        </div>
                    </div>
                    <div class="adm-grid-3">
                        <div class="adm-field">
                            <label>Type de quiz</label>
                            <select class="adm-select" id="admQType">
                                ${TYPES.map(t => `<option value="${api.esc(t.id)}"${t.id === d.type ? ' selected' : ''}>${api.esc(t.label)}</option>`).join('')}
                            </select>
                        </div>
                        <div class="adm-field">
                            <label>Chapitre / Thème</label>
                            <input class="adm-input" id="admQChapitre" value="${api.esc(d.chapitre)}" placeholder="Ex: Théorème de Pythagore">
                        </div>
                        <div class="adm-field">
                            <label>Difficulté (1 = Facile, 2 = Standard, 3 = Défi)</label>
                            <select class="adm-select" id="admQDiff">
                                <option value="1"${Number(d.difficulte) === 1 ? ' selected' : ''}>1 — Consolidation</option>
                                <option value="2"${Number(d.difficulte) === 2 ? ' selected' : ''}>2 — Standard</option>
                                <option value="3"${Number(d.difficulte) === 3 ? ' selected' : ''}>3 — Défi +</option>
                            </select>
                        </div>
                    </div>
                    <div class="adm-field">
                        <label>Énoncé de la question ${(d.type === 'texte_a_trous' || d.type === 'texte_a_choix') ? '(utilisez ___ pour chaque trou)' : ''}</label>
                        <textarea class="adm-textarea" id="admQEnonce" rows="3" placeholder="Écrivez la question…">${api.esc(d.enonce)}</textarea>
                    </div>
                    <div id="admQTypeFields">${renderTypeSpecificFields(d)}</div>
                    <div class="adm-grid-2">
                        <div class="adm-field">
                            <label>Indice pédagogique (optionnel)</label>
                            <input class="adm-input" id="admQIndice" value="${api.esc(d.indice)}" placeholder="Un indice sans dévoiler la réponse">
                        </div>
                        <div class="adm-field">
                            <label>Explication affichée après correction</label>
                            <input class="adm-input" id="admQExplication" value="${api.esc(d.explication)}" placeholder="Pourquoi c'est la bonne réponse…">
                        </div>
                    </div>
                    <div class="adm-toolbar" style="margin-top:8px;">
                        <label class="adm-feature-toggle"><input type="checkbox" id="admQActif"${d.actif !== false ? ' checked' : ''}> Question active dans le jeu</label>
                        <button type="button" class="adm-btn adm-btn-ok adm-right" data-q-act="save_edit" ${state.busy ? 'disabled' : ''}>
                            💾 ${state.busy === 'save' ? 'Enregistrement…' : (isEdit ? 'Enregistrer les modifications' : 'Ajouter à la base SQL')}
                        </button>
                    </div>
                </div>
            </div>`;
    }

    function render() {
        const root = document.getElementById('admQuestionsRoot');
        if (!root) return;
        const api = getApi();
        const subjects = getSubjectsList();
        const levels = getLevelsList();
        const filieres = getFilieresList();
        if (!state.gen.matiere || !subjects.some(s => s.id === state.gen.matiere)) {
            state.gen.matiere = subjects[0] ? subjects[0].id : '';
        }
        const genLevels = getAllowedLevelsForSubject(state.gen.matiere);
        if (!state.gen.level || !genLevels.some(l => l.id === state.gen.level)) {
            state.gen.level = genLevels[0] ? genLevels[0].id : '';
        }
        const genFilieres = getAllowedFilieresForSubject(state.gen.matiere, state.gen.level);
        if (state.gen.filiere && !genFilieres.some(fi => fi.id === state.gen.filiere)) {
            state.gen.filiere = '';
        }
        const providers = getAiProvidersList();
        const f = state.filters;
        const st = state.stats || { total: 0, active: 0, n8n: 0, manual: 0 };

        if (!api.isSqlMode()) {
            root.innerHTML = `
                <div class="adm-card">
                    <h2>📚 Banque de questions SQL &amp; Générateur n8n</h2>
                    <div class="adm-note warn">
                        🟠 <b>Mode Secours JS actif :</b> la base de données MySQL n'est pas connectée. La gestion directe de la table <code>questions_bank</code> et l'enregistrement des lots n8n nécessitent le serveur PHP / MySQL.
                    </div>
                </div>`;
            return;
        }

        const page = Math.floor(state.offset / state.limit) + 1;
        const totalPages = Math.max(1, Math.ceil(state.total / state.limit));

        root.innerHTML = `
            <div class="adm-stats">
                <div class="adm-stat"><b>${api.esc(st.total)}</b><span>Questions SQL</span></div>
                <div class="adm-stat"><b>${api.esc(st.active)}</b><span>Actives</span></div>
                <div class="adm-stat"><b>${api.esc(st.n8n)}</b><span>Générées n8n / IA</span></div>
                <div class="adm-stat"><b>${api.esc(st.manual)}</b><span>Manuelles</span></div>
            </div>

            ${state.error ? `<div class="adm-note warn" style="margin:10px 0;">⚠️ ${api.esc(state.error)}</div>` : ''}

            <!-- Générateur n8n → SQL -->
            <div class="adm-card">
                <h2>🤖 Générer un lot de questions via n8n → Base SQL</h2>
                <p class="adm-hint">
                    Interroge votre workflow <b>n8n</b> (ou un fournisseur du pool IA) et insère automatiquement les nouvelles questions dédupliquées dans <code>questions_bank</code>.
                </p>
                <div class="adm-grid-3" style="margin-top:10px;">
                    <div class="adm-field">
                        <label>Matière</label>
                        <select class="adm-select" id="admGenMatiere">
                            ${subjects.map(s => `<option value="${api.esc(s.id)}"${s.id === state.gen.matiere ? ' selected' : ''}>${api.esc(s.name || s.id)}</option>`).join('')}
                        </select>
                    </div>
                    <div class="adm-field">
                        <label>Niveau (${genLevels.length} desservi${genLevels.length > 1 ? 's' : ''})</label>
                        <select class="adm-select" id="admGenLevel">
                            ${genLevels.map(l => `<option value="${api.esc(l.id)}"${l.id === state.gen.level ? ' selected' : ''}>${api.esc(l.label || l.id)}</option>`).join('')}
                        </select>
                    </div>
                    <div class="adm-field">
                        <label>Filière (optionnel)</label>
                        <select class="adm-select" id="admGenFiliere">
                            <option value="">Tronc commun / Toutes</option>
                            ${genFilieres.map(fi => `<option value="${api.esc(fi.id)}"${fi.id === state.gen.filiere ? ' selected' : ''}>${api.esc(fi.label || fi.name || fi.id)}</option>`).join('')}
                        </select>
                    </div>
                </div>
                <div class="adm-grid-3" style="margin-top:8px;">
                    <div class="adm-field">
                        <label>Chapitre / Thème ciblé (optionnel)</label>
                        <input class="adm-input" id="admGenChapitre" placeholder="Ex: Fractions, Seconde Guerre mondiale…">
                    </div>
                    <div class="adm-field">
                        <label>Difficulté &amp; Quantité (1 à 20)</label>
                        <div style="display:flex; gap:6px;">
                            <select class="adm-select" id="admGenTier">
                                <option value="remediation">Remédiation (Consolidation)</option>
                                <option value="standard" selected>Standard</option>
                                <option value="approfondissement">Approfondissement (Défi +)</option>
                            </select>
                            <input class="adm-input" type="number" id="admGenCount" min="1" max="20" value="5" style="width:82px;">
                        </div>
                    </div>
                    <div class="adm-field">
                        <label>Connecteur n8n / IA</label>
                        <select class="adm-select" id="admGenProvider">
                            <option value="">Automatique (n8n principal / pool)</option>
                            ${providers.map(p => `<option value="${api.esc(p.id)}">${api.esc(p.name)} (${api.esc(p.type)})</option>`).join('')}
                        </select>
                    </div>
                </div>
                <div class="adm-toolbar" style="margin-top:10px; flex-wrap:wrap; gap:8px;">
                    <button type="button" class="adm-btn adm-btn-ok" data-q-act="generate_n8n" ${state.busy ? 'disabled' : ''}>
                        ⚡ ${state.busy === 'generate' ? 'Génération n8n en cours…' : 'Générer et enregistrer en SQL'}
                    </button>
                    <button type="button" class="adm-btn adm-btn-ghost" data-q-act="import_js" ${state.busy ? 'disabled' : ''}>
                        📥 ${state.busy === 'import' ? 'Importation…' : 'Importer cette matière/niveau → SQL'}
                    </button>
                    <button type="button" class="adm-btn" data-q-act="import_all_js" ${state.busy ? 'disabled' : ''}>
                        🚀 ${state.busy === 'import_all' ? 'Import complet en cours…' : 'Importer TOUTE la banque JS → SQL (toutes matières & niveaux)'}
                    </button>
                </div>
                ${state.importProgress ? `
                    <div class="adm-note" style="margin-top:10px;">
                        ⏳ ${api.esc(state.importProgress)}
                    </div>` : ''}
                ${state.genResult ? `
                    <div class="adm-note ok" style="margin-top:10px;">
                        <b>✓ Lot ${api.esc(state.genResult.providerName || 'n8n')} enregistré :</b>
                        ${api.esc(state.genResult.inserted)} ajoutée(s), ${api.esc(state.genResult.duplicates)} doublon(s) ignoré(s), ${api.esc(state.genResult.rejected)} rejetée(s).
                    </div>` : ''}
                ${state.importResult ? `
                    <div class="adm-note ok" style="margin-top:10px;">
                        <b>✓ Import secours JS → SQL :</b>
                        ${api.esc(state.importResult.inserted)} ajoutée(s), ${api.esc(state.importResult.duplicates)} doublon(s), ${api.esc(state.importResult.rejected)} ignorée(s).
                    </div>` : ''}
            </div>

            ${renderEditor()}

            ${isFullAdminUi() && window.EduAdminBankHealth ? window.EduAdminBankHealth.renderCard() : ''}

            ${isFullAdminUi() && window.EduAdminChaptersRecalc ? window.EduAdminChaptersRecalc.renderCard() : ''}

            <!-- Liste filtrable & CRUD -->
            <div class="adm-card">
                <div class="adm-toolbar">
                    <h2 style="margin:0;">🗄️ Questions enregistrées en SQL <small>(${api.esc(state.total)} résultat(s))</small></h2>
                    <button type="button" class="adm-btn adm-btn-ok" data-q-act="open_create">➕ Nouvelle question SQL</button>
                </div>

                <div class="adm-grid-3" style="margin-top:10px;">
                    <select class="adm-select" id="admQFiltMatiere">
                        <option value="">Toutes matières</option>
                        ${subjects.map(s => `<option value="${api.esc(s.id)}"${f.matiere === s.id ? ' selected' : ''}>${api.esc(s.name || s.id)}</option>`).join('')}
                    </select>
                    <select class="adm-select" id="admQFiltLevel">
                        <option value="">Tous niveaux</option>
                        ${levels.map(l => `<option value="${api.esc(l.id)}"${f.level === l.id ? ' selected' : ''}>${api.esc(l.label || l.id)}</option>`).join('')}
                    </select>
                    <select class="adm-select" id="admQFiltType">
                        <option value="">Tous types</option>
                        ${TYPES.map(t => `<option value="${api.esc(t.id)}"${f.type === t.id ? ' selected' : ''}>${api.esc(t.label)}</option>`).join('')}
                    </select>
                </div>
                <div class="adm-grid-3" style="margin-top:8px;">
                    <select class="adm-select" id="admQFiltSource">
                        ${SOURCES.map(s => `<option value="${api.esc(s.id)}"${f.source === s.id ? ' selected' : ''}>${api.esc(s.label)}</option>`).join('')}
                    </select>
                    <select class="adm-select" id="admQFiltActif">
                        <option value=""${f.actif === '' ? ' selected' : ''}>Actives &amp; inactives</option>
                        <option value="1"${f.actif === '1' ? ' selected' : ''}>Actives uniquement</option>
                        <option value="0"${f.actif === '0' ? ' selected' : ''}>Désactivées uniquement</option>
                    </select>
                    <div style="display:flex; gap:6px;">
                        <input type="search" class="adm-input" id="admQFiltSearch" name="edu_q_filter" value="${api.esc(f.q)}" placeholder="Rechercher énoncé / chapitre…" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" inputmode="search" data-lpignore="true" data-1p-ignore="true" data-bwignore="true" data-protonpass-ignore="true" data-form-type="other" readonly onfocus="this.removeAttribute('readonly')" onpointerdown="this.removeAttribute('readonly')">
                        <button type="button" class="adm-btn" data-q-act="apply_filters">🔎</button>
                    </div>
                </div>

                <div class="adm-table-wrap" style="margin-top:12px;">
                    ${state.loading
                        ? '<div class="adm-note">Chargement des questions SQL…</div>'
                        : state.items.length === 0
                            ? '<div class="adm-note">Aucune question SQL ne correspond à ces critères. Créez-en une, générez via n8n ou importez la banque secours JS.</div>'
                            : `<table class="adm-table">
                                <thead>
                                    <tr>
                                        <th>#</th>
                                        <th>Matière / Niveau</th>
                                        <th>Type &amp; Source</th>
                                        <th>Énoncé</th>
                                        <th>État</th>
                                        <th>Actions</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    ${state.items.map(row => `
                                        <tr>
                                            <td class="num">${api.esc(row.id)}</td>
                                            <td>
                                                <b>${api.esc(row.matiere)}</b><br>
                                                <small>${api.esc(row.level)}${row.filiere ? ' · ' + api.esc(row.filiere) : ''}</small>
                                            </td>
                                            <td>
                                                <span class="adm-badge adm-badge-type">${api.esc(row.type)}</span><br>
                                                <small>${api.esc(row.source || 'manual')} · D${api.esc(row.difficulte || 1)}</small>
                                            </td>
                                            <td style="max-width:340px;">
                                                <div>${api.esc(String(row.enonce || '').slice(0, 140))}${String(row.enonce || '').length > 140 ? '…' : ''}</div>
                                                ${row.chapitre ? `<small class="adm-hint">${api.esc(row.chapitre)}</small>` : ''}
                                            </td>
                                            <td>
                                                <button type="button" class="adm-btn adm-btn-ghost" style="padding:3px 8px; font-size:0.78rem;" data-q-toggle="${api.esc(row.id)}" data-q-actif="${row.actif ? '0' : '1'}">
                                                    ${row.actif ? '🟢 Active' : '⏸ Inactive'}
                                                </button>
                                            </td>
                                            <td>
                                                <div class="adm-row-actions">
                                                    <button type="button" class="adm-ico-btn" title="Modifier" data-q-edit="${api.esc(row.id)}">✏️</button>
                                                    <button type="button" class="adm-ico-btn danger" title="Supprimer" data-q-del="${api.esc(row.id)}">🗑</button>
                                                </div>
                                            </td>
                                        </tr>`).join('')}
                                </tbody>
                            </table>`}
                </div>

                <div class="adm-toolbar" style="margin-top:10px;">
                    <span class="adm-hint">Page ${page} / ${totalPages} (${api.esc(state.total)} question(s))</span>
                    <div style="display:flex; gap:6px; margin-left:auto;">
                        <button type="button" class="adm-btn adm-btn-ghost" data-q-act="prev_page" ${state.offset <= 0 ? 'disabled' : ''}>← Précédent</button>
                        <button type="button" class="adm-btn adm-btn-ghost" data-q-act="next_page" ${(state.offset + state.limit) >= state.total ? 'disabled' : ''}>Suivant →</button>
                    </div>
                </div>
            </div>

            <div class="adm-card" style="margin-top:16px;">
                <div class="adm-toolbar">
                    <h3 style="margin:0;">📂 Import / Export Tableur (CSV &amp; JSON)</h3>
                    <div style="display:flex; gap:8px; flex-wrap:wrap; margin-left:auto;">
                        <button type="button" class="adm-btn adm-btn-ghost" data-q-act="export_csv" ${state.busy ? 'disabled' : ''}>⬇ Exporter CSV</button>
                        <button type="button" class="adm-btn adm-btn-ghost" data-q-act="export_json" ${state.busy ? 'disabled' : ''}>⬇ Exporter JSON</button>
                        <button type="button" class="adm-btn adm-btn-ghost" data-q-act="export_sample" title="15 questions actives tirées au hasard par matière (filtres matière / niveau respectés), avec colonnes avis et commentaire pour les profs" ${state.busy ? 'disabled' : ''}>🎲 Échantillon relecture</button>
                        <label class="adm-btn adm-btn-ok" style="cursor:pointer;">
                            ⬆ Importer CSV / JSON
                            <input type="file" id="admQImportFile" accept=".csv,.json,text/csv,application/json" style="display:none;">
                        </label>
                    </div>
                </div>
                <p class="adm-hint">
                    Format CSV accepté (séparateur <code>;</code>) : <code>matiere;level;filiere;type;enonce;options;reponse;explication;indice;chapitre;difficulte</code> (séparez les options QCM par <code> | </code>). Déduplication SHA-1 automatique.
                </p>
                ${state.fileImportResult ? `<div class="adm-note ${state.fileImportResult.ok ? 'ok' : 'warn'}" style="margin-top:8px;">${api.esc(state.fileImportResult.message)}</div>` : ''}
            </div>

            <div class="adm-card" style="margin-top:16px;">
                <div class="adm-toolbar">
                    <h3 style="margin:0;">🚩 Signalements élèves ${state.reportsOpenCount > 0 ? `<span class="adm-badge" style="background:rgba(239,68,68,0.22); color:#fca5a5; border:1px solid rgba(239,68,68,0.5);">${state.reportsOpenCount} ouvert(s)</span>` : ''}</h3>
                    <div style="display:flex; gap:6px; margin-left:auto; flex-wrap:wrap;">
                        <button type="button" class="adm-btn ${state.reportsFilter === 'ouvert' ? '' : 'adm-btn-ghost'}" data-q-act="reports_open">Ouverts</button>
                        <button type="button" class="adm-btn ${state.reportsFilter === 'all' ? '' : 'adm-btn-ghost'}" data-q-act="reports_all">Tous</button>
                        <button type="button" class="adm-btn adm-btn-ghost" data-q-act="reports_refresh">↻</button>
                    </div>
                </div>
                ${state.reports.length === 0
                    ? '<div class="adm-note ok" style="margin-top:8px;">Aucun signalement pour ce filtre.</div>'
                    : `<div class="adm-table-wrap" style="margin-top:10px;">
                        <table class="adm-table">
                            <thead><tr><th>Date</th><th>Matière / Niv.</th><th>Motif &amp; Extrait</th><th>Élève</th><th>Statut</th><th>Actions</th></tr></thead>
                            <tbody>
                                ${state.reports.map(r => `<tr>
                                    <td><small>${api.esc(api.fmtDate(r.cree_le))}</small></td>
                                    <td><b>${api.esc(r.matiere_id)}</b><br><small>${api.esc(r.niveau || '—')}${r.question_id ? ' · #' + api.esc(r.question_id) : ''}</small></td>
                                    <td style="max-width:300px;">
                                        <span class="adm-badge">${api.esc(r.motif)}</span>
                                        <div style="margin-top:4px;">${api.esc(String(r.question_extrait || '').slice(0, 140))}</div>
                                        ${r.commentaire ? `<small class="adm-hint">« ${api.esc(r.commentaire)} »</small>` : ''}
                                    </td>
                                    <td><small>${api.esc(r.joueur_nom || 'Invité')}</small></td>
                                    <td><span class="adm-badge">${api.esc(r.statut)}</span></td>
                                    <td style="white-space:nowrap;">
                                        ${r.statut === 'ouvert' ? `
                                            <button type="button" class="adm-ico-btn" data-rep-res="${api.esc(r.id)}|corrige|0" title="Marquer corrigé">✓</button>
                                            ${r.question_id ? `<button type="button" class="adm-ico-btn danger" data-rep-res="${api.esc(r.id)}|corrige|1" title="Désactiver la question SQL et clore">⏸</button>` : ''}
                                            <button type="button" class="adm-ico-btn" data-rep-res="${api.esc(r.id)}|ignore|0" title="Ignorer">✕</button>
                                        ` : '<small class="adm-hint">Traité</small>'}
                                    </td>
                                </tr>`).join('')}
                            </tbody>
                        </table>
                    </div>`}
            </div>
        `;

        bindEvents(root);
    }

    function bindEvents(root) {
        if (window.EduAdminChaptersRecalc) window.EduAdminChaptersRecalc.bind();
        if (window.EduAdminBankHealth) window.EduAdminBankHealth.bind();
        root.querySelectorAll('[data-q-act]').forEach(btn => {
            btn.addEventListener('click', () => handleAction(btn.getAttribute('data-q-act')));
        });
        root.querySelectorAll('[data-q-toggle]').forEach(btn => {
            btn.addEventListener('click', () => toggleQuestion(
                parseInt(btn.getAttribute('data-q-toggle'), 10),
                btn.getAttribute('data-q-actif') === '1'
            ));
        });
        root.querySelectorAll('[data-q-edit]').forEach(btn => {
            btn.addEventListener('click', () => {
                const id = parseInt(btn.getAttribute('data-q-edit'), 10);
                const row = state.items.find(it => it.id === id);
                if (row) {
                    state.editor = { mode: 'edit', id: row.id, draft: rowToDraft(row) };
                    render();
                }
            });
        });
        root.querySelectorAll('[data-q-del]').forEach(btn => {
            btn.addEventListener('click', () => deleteQuestion(parseInt(btn.getAttribute('data-q-del'), 10)));
        });

        const genMatSel = document.getElementById('admGenMatiere');
        if (genMatSel) {
            genMatSel.addEventListener('change', () => {
                state.gen.matiere = genMatSel.value;
                state.gen.level = '';
                state.gen.filiere = '';
                render();
            });
        }
        const genLvlSel = document.getElementById('admGenLevel');
        if (genLvlSel) {
            genLvlSel.addEventListener('change', () => {
                state.gen.level = genLvlSel.value;
                state.gen.filiere = '';
                render();
            });
        }
        const genFilSel = document.getElementById('admGenFiliere');
        if (genFilSel) {
            genFilSel.addEventListener('change', () => {
                state.gen.filiere = genFilSel.value;
            });
        }

        const edMatSel = document.getElementById('admQMatiere');
        const edLvlSel = document.getElementById('admQLevel');
        if (edMatSel && state.editor) {
            edMatSel.addEventListener('change', () => {
                state.editor.draft.matiere = edMatSel.value;
                state.editor.draft.enonce = (document.getElementById('admQEnonce') || {}).value || state.editor.draft.enonce;
                state.editor.draft.chapitre = (document.getElementById('admQChapitre') || {}).value || state.editor.draft.chapitre;
                state.editor.draft.indice = (document.getElementById('admQIndice') || {}).value || state.editor.draft.indice;
                state.editor.draft.explication = (document.getElementById('admQExplication') || {}).value || state.editor.draft.explication;
                render();
            });
        }
        if (edLvlSel && state.editor) {
            edLvlSel.addEventListener('change', () => {
                state.editor.draft.level = edLvlSel.value;
                state.editor.draft.enonce = (document.getElementById('admQEnonce') || {}).value || state.editor.draft.enonce;
                state.editor.draft.chapitre = (document.getElementById('admQChapitre') || {}).value || state.editor.draft.chapitre;
                state.editor.draft.indice = (document.getElementById('admQIndice') || {}).value || state.editor.draft.indice;
                state.editor.draft.explication = (document.getElementById('admQExplication') || {}).value || state.editor.draft.explication;
                render();
            });
        }

        const typeSel = document.getElementById('admQType');
        if (typeSel && state.editor) {
            typeSel.addEventListener('change', () => {
                state.editor.draft.type = typeSel.value;
                state.editor.draft.matiere = (document.getElementById('admQMatiere') || {}).value || state.editor.draft.matiere;
                state.editor.draft.level = (document.getElementById('admQLevel') || {}).value || state.editor.draft.level;
                state.editor.draft.filiere = (document.getElementById('admQFiliere') || {}).value || '';
                state.editor.draft.chapitre = (document.getElementById('admQChapitre') || {}).value || '';
                state.editor.draft.enonce = (document.getElementById('admQEnonce') || {}).value || '';
                state.editor.draft.indice = (document.getElementById('admQIndice') || {}).value || '';
                state.editor.draft.explication = (document.getElementById('admQExplication') || {}).value || '';
                const fields = document.getElementById('admQTypeFields');
                if (fields) fields.innerHTML = renderTypeSpecificFields(state.editor.draft);
            });
        }

        const searchInput = document.getElementById('admQFiltSearch');
        if (searchInput) {
            searchInput.addEventListener('keydown', ev => {
                if (ev.key === 'Enter') handleAction('apply_filters');
            });
        }

        root.querySelectorAll('[data-rep-res]').forEach(btn => {
            btn.addEventListener('click', () => {
                const [idStr, decision, disableFlag] = String(btn.getAttribute('data-rep-res') || '').split('|');
                resolveReport(parseInt(idStr, 10), decision, disableFlag === '1');
            });
        });

        const impFile = document.getElementById('admQImportFile');
        if (impFile) {
            impFile.addEventListener('change', () => {
                const file = impFile.files && impFile.files[0];
                if (!file) return;
                const reader = new FileReader();
                reader.onload = () => handleFileImport(file.name, String(reader.result || ''));
                reader.readAsText(file, 'utf-8');
            });
        }
    }

    function parseCsvLine(line, sep) {
        const out = [];
        let cur = '';
        let inQ = false;
        for (let i = 0; i < line.length; i++) {
            const ch = line[i];
            if (ch === '"') {
                if (inQ && line[i + 1] === '"') { cur += '"'; i++; }
                else inQ = !inQ;
            } else if (ch === sep && !inQ) {
                out.push(cur.trim());
                cur = '';
            } else {
                cur += ch;
            }
        }
        out.push(cur.trim());
        return out;
    }

    async function handleFileImport(filename, rawText) {
        const api = getApi();
        let items = [];
        try {
            const trimmed = rawText.replace(/^\uFEFF/, '').trim();
            if (filename.toLowerCase().endsWith('.json') || trimmed.startsWith('[') || trimmed.startsWith('{')) {
                const parsed = JSON.parse(trimmed);
                items = Array.isArray(parsed) ? parsed : (Array.isArray(parsed.items) ? parsed.items : []);
            } else {
                const lines = trimmed.split(/\r?\n/).filter(l => l.trim() !== '');
                if (lines.length < 2) throw new Error('Le fichier CSV doit contenir un en-tête et au moins une ligne.');
                const sep = lines[0].includes(';') ? ';' : ',';
                const headers = parseCsvLine(lines[0], sep).map(h => h.toLowerCase());
                for (let i = 1; i < lines.length; i++) {
                    const cols = parseCsvLine(lines[i], sep);
                    const obj = {};
                    headers.forEach((h, idx) => { obj[h] = cols[idx] !== undefined ? cols[idx] : ''; });
                    const type = obj.type || 'qcm';
                    const opts = obj.options ? obj.options.split('|').map(s => s.trim()).filter(Boolean) : [];
                    const repRaw = obj.reponse || obj.correct || '';
                    const item = {
                        matiere: obj.matiere || state.filters.matiere || '',
                        level: obj.level || obj.niveau || state.filters.level || '6eme',
                        filiere: obj.filiere || '',
                        type,
                        q: obj.enonce || obj.q || '',
                        exp: obj.explication || obj.exp || '',
                        hint: obj.indice || obj.hint || '',
                        chapitre: obj.chapitre || '',
                        difficulte: Number(obj.difficulte || 1) || 1,
                    };
                    if (type === 'qcm') {
                        item.opts = opts;
                        const idx = opts.findIndex(o => o.toLowerCase() === repRaw.toLowerCase());
                        item.correct = idx >= 0 ? idx : (Number.isFinite(Number(repRaw)) ? Number(repRaw) : 0);
                    } else if (type === 'vrai_faux') {
                        item.correct = (repRaw.toLowerCase() === 'vrai' || repRaw === '1' || repRaw.toLowerCase() === 'true') ? 1 : 0;
                    } else {
                        item.answer = repRaw;
                        item.accepted = repRaw ? [repRaw] : [];
                    }
                    if (item.q) items.push(item);
                }
            }
            if (!items.length) throw new Error('Aucune question exploitable détectée dans ce fichier.');
            if (!confirm(`Importer ${items.length} question(s) depuis « ${filename} » vers MySQL (déduplication SHA-1 active) ?`)) return;
            state.busy = 'import_file';
            render();
            const res = await api.post('questions.php', {
                action: 'import_file',
                items: items.slice(0, 300),
                matiere: state.filters.matiere || '',
                level: state.filters.level || '6eme',
            });
            state.fileImportResult = {
                ok: true,
                message: `✓ Import « ${filename} » : ${res.inserted || 0} ajoutée(s), ${res.duplicates || 0} doublon(s), ${res.rejected || 0} rejetée(s).`,
            };
            api.toast(state.fileImportResult.message, 'ok');
            await loadList();
            notifyGameBankRefresh();
        } catch (err) {
            state.fileImportResult = { ok: false, message: '⚠️ ' + ((err && err.message) || 'Import fichier impossible.') };
            api.toast(state.fileImportResult.message, 'err');
        } finally {
            state.busy = '';
            render();
        }
    }

    async function loadReports() {
        const api = getApi();
        if (!api.isSqlMode()) return;
        try {
            const res = await api.post('questions.php', { action: 'list_reports', statut: state.reportsFilter });
            state.reports = Array.isArray(res.items) ? res.items : [];
            state.reportsOpenCount = Number(res.openCount || 0);
        } catch (_) {
            state.reports = [];
        }
    }

    async function resolveReport(id, decision, disableQuestion) {
        const api = getApi();
        if (!id) return;
        if (disableQuestion && !confirm('Désactiver cette question dans questions_bank et clore le signalement ?')) return;
        try {
            await api.post('questions.php', { action: 'resolve_report', id, decision, disableQuestion });
            api.toast(disableQuestion ? 'Question désactivée et signalement clos ✔' : 'Signalement mis à jour ✔', 'ok');
            await loadReports();
            if (disableQuestion) await loadList();
            render();
        } catch (err) {
            api.toast((err && err.message) || 'Action impossible.', 'err');
        }
    }

    async function loadList() {
        const api = getApi();
        if (!api.isSqlMode()) {
            render();
            return;
        }
        state.loading = true;
        state.error = '';
        render();
        try {
            const filters = {};
            Object.keys(state.filters).forEach(k => {
                if (state.filters[k] !== '') filters[k] = state.filters[k];
            });
            const data = await api.post('questions.php', {
                action: 'list',
                filters,
                limit: state.limit,
                offset: state.offset,
            });
            state.items = Array.isArray(data.items) ? data.items : [];
            state.total = Number(data.total || 0);
            if (data.stats) state.stats = data.stats;
            state.loaded = true;
        } catch (err) {
            state.error = (err && err.message) ? err.message : 'Erreur lors du chargement des questions SQL.';
        } finally {
            state.loading = false;
            render();
        }
    }

    async function notifyGameBankRefresh() {
        if (typeof window.EduQuestRefreshBank === 'function') {
            try { await window.EduQuestRefreshBank(null, null, null, true); } catch { /* optionnel */ }
        }
    }

    async function toggleQuestion(id, actif) {
        const api = getApi();
        try {
            await api.post('questions.php', { action: 'toggle', id, actif });
            api.toast(actif ? `Question #${id} activée ✔` : `Question #${id} désactivée`, 'ok');
            await loadList();
            notifyGameBankRefresh();
        } catch (err) {
            api.toast((err && err.message) || 'Impossible de modifier le statut.', 'err');
        }
    }

    async function deleteQuestion(id) {
        if (!confirm(`Supprimer définitivement la question SQL #${id} ?`)) return;
        const api = getApi();
        try {
            await api.post('questions.php', { action: 'delete', id });
            api.toast(`Question #${id} supprimée ✔`, 'ok');
            if (state.editor && state.editor.id === id) state.editor = null;
            await loadList();
            notifyGameBankRefresh();
        } catch (err) {
            api.toast((err && err.message) || 'Suppression impossible.', 'err');
        }
    }

    async function handleAction(act) {
        const api = getApi();
        if (act === 'open_create') {
            state.editor = { mode: 'create', id: null, draft: rowToDraft(null) };
            render();
            return;
        }
        if (act === 'cancel_edit') {
            state.editor = null;
            render();
            return;
        }
        if (act === 'apply_filters') {
            state.filters.matiere = (document.getElementById('admQFiltMatiere') || {}).value || '';
            state.filters.level = (document.getElementById('admQFiltLevel') || {}).value || '';
            state.filters.type = (document.getElementById('admQFiltType') || {}).value || '';
            state.filters.source = (document.getElementById('admQFiltSource') || {}).value || '';
            state.filters.actif = (document.getElementById('admQFiltActif') || {}).value || '';
            state.filters.q = ((document.getElementById('admQFiltSearch') || {}).value || '').trim();
            state.offset = 0;
            await loadList();
            return;
        }
        if (act === 'prev_page') {
            state.offset = Math.max(0, state.offset - state.limit);
            await loadList();
            return;
        }
        if (act === 'next_page') {
            if (state.offset + state.limit < state.total) {
                state.offset += state.limit;
                await loadList();
            }
            return;
        }
        if (act === 'save_edit') {
            const collected = collectEditorPayload();
            if (!collected.ok) {
                api.toast(collected.error || 'Champs invalides.', 'err');
                return;
            }
            state.busy = 'save';
            render();
            try {
                if (state.editor && state.editor.mode === 'edit' && state.editor.id) {
                    await api.post('questions.php', {
                        action: 'update',
                        id: state.editor.id,
                        question: collected.payload,
                    });
                    api.toast(`Question #${state.editor.id} mise à jour en SQL ✔`, 'ok');
                } else {
                    const res = await api.post('questions.php', {
                        action: 'create',
                        question: collected.payload,
                    });
                    api.toast(res.duplicate ? `Doublon existant (#${res.id})` : `Question #${res.id} ajoutée en SQL ✔`, 'ok');
                }
                state.editor = null;
                await loadList();
                notifyGameBankRefresh();
            } catch (err) {
                api.toast((err && err.message) || 'Erreur lors de la sauvegarde SQL.', 'err');
            } finally {
                state.busy = '';
                render();
            }
            return;
        }
        if (act === 'generate_n8n') {
            const matiere = (document.getElementById('admGenMatiere') || {}).value || '';
            const level = (document.getElementById('admGenLevel') || {}).value || '6eme';
            const filiere = (document.getElementById('admGenFiliere') || {}).value || '';
            const chapitre = ((document.getElementById('admGenChapitre') || {}).value || '').trim();
            const difficultyTier = (document.getElementById('admGenTier') || {}).value || 'standard';
            const count = Math.max(1, Math.min(20, parseInt((document.getElementById('admGenCount') || {}).value, 10) || 5));
            const providerId = (document.getElementById('admGenProvider') || {}).value || '';
            const sub = getSubjectsList().find(s => s.id === matiere);
            const lvl = getLevelsList().find(l => l.id === level);

            state.busy = 'generate';
            state.genResult = null;
            render();
            try {
                const res = await api.post('questions.php', {
                    action: 'generate_n8n',
                    matiere,
                    subjectName: sub ? (sub.name || matiere) : matiere,
                    level,
                    niveauBand: lvl ? (lvl.band || 'college') : 'college',
                    filiere,
                    chapitre,
                    difficultyTier,
                    count,
                    providerId: providerId || undefined,
                });
                state.genResult = res;
                api.toast(`${res.inserted} question(s) générée(s) et enregistrée(s) en SQL ✔`, 'ok');
                await loadList();
                notifyGameBankRefresh();
            } catch (err) {
                api.toast((err && err.message) || 'Échec de la génération n8n.', 'err');
            } finally {
                state.busy = '';
                render();
            }
            return;
        }
        if (act === 'import_js') {
            const matiere = (document.getElementById('admGenMatiere') || {}).value || '';
            const level = (document.getElementById('admGenLevel') || {}).value || '6eme';
            const filiere = (document.getElementById('admGenFiliere') || {}).value || '';
            if (typeof QuestionBank === 'undefined' && typeof window.ensureFallbackQuestionBank === 'function') {
                api.toast('Chargement de la banque JS de secours…', 'info');
                await window.ensureFallbackQuestionBank();
            }
            const lessons = extractFallbackLessons(matiere, level, 50);
            if (!lessons.length) {
                api.toast('Aucune question secours JS trouvée pour cette matière et ce niveau.', 'err');
                return;
            }
            if (!confirm(`Importer ${lessons.length} question(s) secours JS (${matiere} / ${level}) dans la table SQL questions_bank ? Les doublons seront ignorés.`)) {
                return;
            }
            state.busy = 'import';
            state.importResult = null;
            render();
            try {
                const res = await api.post('questions.php', {
                    action: 'import_batch',
                    matiere,
                    level,
                    filiere,
                    items: lessons.slice(0, 250),
                });
                state.importResult = res;
                api.toast(`Import terminé : ${res.inserted} ajoutée(s), ${res.duplicates} doublon(s) ✔`, 'ok');
                await loadList();
                notifyGameBankRefresh();
            } catch (err) {
                api.toast((err && err.message) || 'Erreur lors de l\'import secours JS.', 'err');
            } finally {
                state.busy = '';
                render();
            }
            return;
        }
        if (act === 'export_csv' || act === 'export_json' || act === 'export_sample') {
            state.busy = act;
            render();
            try {
                const res = await api.post('questions.php', act === 'export_sample'
                    ? { action: 'export_csv', filters: state.filters, sample_per_subject: 15 }
                    : { action: act, filters: state.filters });
                if (act !== 'export_json') {
                    api.downloadText(res.filename || 'eduquest-questions.csv', res.csv || '', 'text/csv;charset=utf-8');
                } else {
                    api.downloadText(res.filename || 'eduquest-questions.json', JSON.stringify(res.items || [], null, 2), 'application/json;charset=utf-8');
                }
                api.toast(`Export terminé (${res.count || 0} question(s)) ✔`, 'ok');
            } catch (err) {
                api.toast((err && err.message) || 'Export impossible.', 'err');
            } finally {
                state.busy = '';
                render();
            }
            return;
        }
        if (act === 'reports_open' || act === 'reports_all' || act === 'reports_refresh') {
            if (act === 'reports_open') state.reportsFilter = 'ouvert';
            if (act === 'reports_all') state.reportsFilter = 'all';
            await loadReports();
            render();
            return;
        }
        if (act === 'import_all_js') {
            if (typeof QuestionBank === 'undefined' && typeof window.ensureFallbackQuestionBank === 'function') {
                api.toast('Chargement de la banque JS de secours…', 'info');
                await window.ensureFallbackQuestionBank();
            }
            if (typeof QuestionBank === 'undefined') {
                api.toast('Impossible de charger js/question-bank.js.', 'err');
                return;
            }
            const subjects = getSubjectsList().filter(s => s && !s.isCustom);
            const allLevels = getLevelsList().map(l => l.id);
            const pairs = [];
            subjects.forEach(s => {
                const allowed = (typeof AdminStore !== 'undefined' && typeof AdminStore.defaultAllowedNiveauxForSubject === 'function')
                    ? AdminStore.defaultAllowedNiveauxForSubject(s)
                    : (Array.isArray(s.allowedNiveaux) && s.allowedNiveaux.length ? s.allowedNiveaux : allLevels);
                allowed.forEach(lvl => {
                    if (lvl) pairs.push({ matiere: s.id, level: lvl });
                });
            });
            const PER_PAIR = 30;
            if (!pairs.length) {
                api.toast('Aucun couple matière/niveau à importer.', 'err');
                return;
            }
            if (!confirm(`Importer la banque JS complète dans MySQL (${pairs.length} couples matière × niveau, jusqu'à ${PER_PAIR} questions chacun) ? Les doublons existants seront ignorés automatiquement.`)) {
                return;
            }
            state.busy = 'import_all';
            state.importResult = null;
            state.importProgress = `Préparation de ${pairs.length} couples matière × niveau…`;
            render();
            let totalInserted = 0;
            let totalDuplicates = 0;
            let totalRejected = 0;
            let buffer = [];
            const flushBuffer = async () => {
                if (!buffer.length) return;
                const chunk = buffer;
                buffer = [];
                const res = await api.post('questions.php', {
                    action: 'import_batch',
                    items: chunk,
                });
                totalInserted += Number(res.inserted || 0);
                totalDuplicates += Number(res.duplicates || 0);
                totalRejected += Number(res.rejected || 0);
            };
            try {
                for (let i = 0; i < pairs.length; i++) {
                    const p = pairs[i];
                    const items = extractFallbackLessons(p.matiere, p.level, PER_PAIR);
                    for (let j = 0; j < items.length; j++) {
                        buffer.push(items[j]);
                        if (buffer.length >= 120) {
                            state.importProgress = `Couple ${i + 1} / ${pairs.length} (${p.matiere} / ${p.level}) — ${totalInserted} ajoutée(s), ${totalDuplicates} doublon(s)…`;
                            render();
                            await flushBuffer();
                        }
                    }
                }
                if (buffer.length) {
                    state.importProgress = `Finalisation du dernier lot — ${totalInserted} ajoutée(s)…`;
                    render();
                    await flushBuffer();
                }
                state.importResult = { inserted: totalInserted, duplicates: totalDuplicates, rejected: totalRejected };
                api.toast(`Import complet terminé : ${totalInserted} ajoutée(s), ${totalDuplicates} doublon(s) ✔`, 'ok');
                await loadList();
                notifyGameBankRefresh();
            } catch (err) {
                state.importResult = { inserted: totalInserted, duplicates: totalDuplicates, rejected: totalRejected };
                api.toast((err && err.message) || 'Import interrompu (les questions déjà envoyées sont conservées en SQL).', 'err');
            } finally {
                state.busy = '';
                state.importProgress = '';
                render();
            }
        }
    }

    window.EduAdminQuestionsPanel = {
        renderShell() {
            return '<div id="admQuestionsRoot"><div class="adm-card"><div class="adm-note">Chargement de la banque SQL…</div></div></div>';
        },
        mount(forceRefresh) {
            render();
            if (!state.loaded || forceRefresh) {
                loadList().then(() => loadReports()).then(() => render());
            }
        },
    };
})();
