/* =============================================================================
   JS/PROF/QUESTIONS-VIEW.JS — EDUQUEST v3.3.0
   Vue « Questions & Signalements » intégrée dans l'Espace Enseignant (prof.php) :
   - Consultation, filtrage, création, édition, activation/désactivation et
     suppression de questions SQL (`api/questions.php`, capacité `questions.manage`)
   - Modération des signalements remontés par les élèves (`list_reports`, `resolve_report`)
   ============================================================================= */
(function () {
    'use strict';

    const api = window.EduProfApi;
    const TYPE_LABELS = {
        qcm: 'QCM (choix multiple)',
        vrai_faux: 'Vrai / Faux',
        reponse_courte: 'Réponse courte',
    };
    const DIFF_LABELS = {
        1: '🌱 Facile (Consolidation)',
        2: '⚡ Standard',
        3: '🚀 Avancé (Défi +)',
    };

    const state = {
        subTab: 'bank', // 'bank' | 'reports'
        loaded: false,
        loading: false,
        error: '',
        items: [],
        total: 0,
        stats: { total: 0, active: 0, manual: 0, n8n: 0 },
        offset: 0,
        limit: 30,
        filters: {
            matiere: '',
            level: '',
            type: '',
            q: '',
        },
        formOpen: false,
        editing: null,
        formType: 'qcm',
        formMatiere: '',
        formLevel: '',
        busy: false,
        // Signalements
        reportsLoaded: false,
        reportsLoading: false,
        reportsStatus: 'ouvert',
        reports: [],
        openReportsCount: 0,
    };

    async function loadBank() {
        state.loading = true;
        state.error = '';
        if (window.PROF) window.PROF.rerender();
        try {
            const res = await api.post('questions.php', {
                action: 'list',
                filters: {
                    matiere: state.filters.matiere || undefined,
                    level: state.filters.level || undefined,
                    type: state.filters.type || undefined,
                    q: state.filters.q.trim() || undefined,
                },
                limit: state.limit,
                offset: state.offset,
            });
            state.items = Array.isArray(res.items) ? res.items : [];
            state.total = Number(res.total || 0);
            state.stats = res.stats || state.stats;
            state.loaded = true;
        } catch (err) {
            state.error = (err && err.message) || 'Impossible de charger la banque de questions.';
        } finally {
            state.loading = false;
            if (window.PROF) window.PROF.rerender();
        }
    }

    async function loadReports() {
        state.reportsLoading = true;
        state.error = '';
        if (window.PROF) window.PROF.rerender();
        try {
            const res = await api.post('questions.php', {
                action: 'list_reports',
                statut: state.reportsStatus,
            });
            state.reports = Array.isArray(res.items) ? res.items : [];
            state.openReportsCount = Number(res.openCount || 0);
            state.reportsLoaded = true;
        } catch (err) {
            state.error = (err && err.message) || 'Impossible de charger les signalements.';
        } finally {
            state.reportsLoading = false;
            if (window.PROF) window.PROF.rerender();
        }
    }

    async function load() {
        if (state.subTab === 'reports') {
            await loadReports();
        } else {
            await loadBank();
        }
    }

    function openCreateForm() {
        state.editing = null;
        state.formType = 'qcm';
        state.formMatiere = state.filters.matiere || '';
        state.formLevel = state.filters.level || '';
        state.formOpen = true;
        if (window.PROF) window.PROF.rerender();
    }

    function openEditForm(item) {
        if (!item) return;
        state.editing = item;
        state.formType = item.type || 'qcm';
        state.formMatiere = item.matiere || '';
        state.formLevel = item.level || '';
        state.formOpen = true;
        if (window.PROF) window.PROF.rerender();
    }

    function parseOptions(raw) {
        if (Array.isArray(raw)) return raw;
        if (typeof raw === 'string' && raw.trim()) {
            try {
                const parsed = JSON.parse(raw);
                if (Array.isArray(parsed)) return parsed;
            } catch (_e) { /* ignore */ }
        }
        return [];
    }

    function renderQuestionForm() {
        if (!state.formOpen) return '';
        const ed = state.editing;
        const subjects = api.getSubjects();
        const curMat = state.formMatiere || (ed ? (ed.matiere || '') : (state.filters.matiere || (subjects[0] && subjects[0].id) || 'maths'));
        const levels = api.getAllowedLevelsForSubject ? api.getAllowedLevelsForSubject(curMat) : api.getLevels();
        const rawLvl = state.formLevel || (ed ? (ed.level || '') : (state.filters.level || ''));
        const curLvl = levels.some(function (l) { return l.id === rawLvl; }) ? rawLvl : ((levels[0] && levels[0].id) || '6eme');
        const filieres = api.getAllowedFilieresForSubject ? api.getAllowedFilieresForSubject(curMat, curLvl) : api.getFilieres();
        const rawFil = ed ? (ed.filiere || '') : '';
        const curFil = filieres.some(function (f) { return f.id === rawFil; }) ? rawFil : '';
        const curType = state.formType || 'qcm';
        const curDiff = ed ? Number(ed.difficulte || 2) : 2;
        const curChap = ed ? (ed.chapitre || '') : '';
        const curEnonce = ed ? (ed.enonce || '') : '';
        const curExp = ed ? (ed.explication || '') : '';
        const curHint = ed ? (ed.indice || '') : '';

        const opts = ed ? parseOptions(ed.options_json || ed.opts) : ['', '', '', ''];
        while (opts.length < 4) opts.push('');
        let correctIdx = 0;
        if (ed && curType === 'qcm' && ed.bonne_reponse != null) {
            const foundIdx = opts.findIndex(function (o) { return String(o) === String(ed.bonne_reponse); });
            if (foundIdx >= 0) correctIdx = foundIdx;
        }
        const vfCorrect = ed && curType === 'vrai_faux' ? String(ed.bonne_reponse || '').toLowerCase() !== 'faux' : true;
        const acceptedArr = ed ? parseOptions(ed.reponses_acceptees_json || ed.accepted) : [];
        const acceptedStr = acceptedArr.length ? acceptedArr.join(', ') : (ed && ed.bonne_reponse ? String(ed.bonne_reponse) : '');

        let answerFields = '';
        if (curType === 'qcm') {
            answerFields = '<div class="prf-grid-2">'
                + [0, 1, 2, 3].map(function (i) {
                    return '<div class="prf-field"><label for="prfQOpt' + i + '">Choix ' + (i + 1) + (i < 2 ? ' *' : ' (optionnel)') + '</label>'
                        + '<input class="prf-input" id="prfQOpt' + i + '" maxlength="300" ' + (i < 2 ? 'required ' : '') + 'value="' + api.esc(opts[i] || '') + '"></div>';
                }).join('')
                + '</div>'
                + '<div class="prf-field"><label for="prfQCorrectIdx">Bonne réponse *</label>'
                + '<select class="prf-select" id="prfQCorrectIdx" style="max-width:260px;">'
                + [0, 1, 2, 3].map(function (i) {
                    return '<option value="' + i + '"' + (correctIdx === i ? ' selected' : '') + '>Choix ' + (i + 1) + '</option>';
                }).join('')
                + '</select></div>';
        } else if (curType === 'vrai_faux') {
            answerFields = '<div class="prf-field"><label for="prfQVfVal">Bonne réponse *</label>'
                + '<select class="prf-select" id="prfQVfVal" style="max-width:260px;">'
                + '<option value="true"' + (vfCorrect ? ' selected' : '') + '>✔ Vrai</option>'
                + '<option value="false"' + (!vfCorrect ? ' selected' : '') + '>✕ Faux</option>'
                + '</select></div>';
        } else {
            answerFields = '<div class="prf-field"><label for="prfQAccepted">Réponses acceptées (séparées par des virgules) *</label>'
                + '<input class="prf-input" id="prfQAccepted" required maxlength="500" placeholder="Ex. Paris, paris" value="' + api.esc(acceptedStr) + '"></div>';
        }

        return '<div class="prf-card prf-card-gold" style="margin-bottom:14px;">'
            + '<div class="prf-toolbar">'
            + '<h3 style="margin:0; color:var(--gold-soft);">' + (ed ? ('✏️ Modifier la question #' + Number(ed.id)) : '➕ Nouvelle question SQL') + '</h3>'
            + '<button type="button" class="prf-btn prf-btn-ghost prf-btn-sm prf-right" id="prfQCancelBtn">✕ Fermer</button>'
            + '</div>'
            + '<form id="prfQForm" style="display:flex; flex-direction:column; gap:12px;">'
            + '<div class="prf-grid-4">'
            + '<div class="prf-field"><label for="prfQMat">Matière *</label>'
            + '<select class="prf-select" id="prfQMat" required>'
            + subjects.map(function (s) {
                return '<option value="' + api.esc(s.id) + '"' + (s.id === curMat ? ' selected' : '') + '>' + api.esc(s.name) + '</option>';
            }).join('')
            + '</select></div>'
            + '<div class="prf-field"><label for="prfQLvl">Niveau *</label>'
            + '<select class="prf-select" id="prfQLvl" required>'
            + levels.map(function (l) {
                return '<option value="' + api.esc(l.id) + '"' + (l.id === curLvl ? ' selected' : '') + '>' + api.esc(l.label || l.id) + '</option>';
            }).join('')
            + '</select></div>'
            + '<div class="prf-field"><label for="prfQFil">Filière (optionnel)</label>'
            + '<select class="prf-select" id="prfQFil"><option value="">— Toutes filières —</option>'
            + filieres.map(function (f) {
                return '<option value="' + api.esc(f.id) + '"' + (f.id === curFil ? ' selected' : '') + '>' + api.esc(f.shortLabel || f.label || f.id) + '</option>';
            }).join('')
            + '</select></div>'
            + '<div class="prf-field"><label for="prfQType">Type de question</label>'
            + '<select class="prf-select" id="prfQType">'
            + Object.keys(TYPE_LABELS).map(function (k) {
                return '<option value="' + k + '"' + (k === curType ? ' selected' : '') + '>' + api.esc(TYPE_LABELS[k]) + '</option>';
            }).join('')
            + '</select></div>'
            + '</div>'

            + '<div class="prf-grid-2">'
            + '<div class="prf-field"><label for="prfQChap">Chapitre / Thème (optionnel)</label>'
            + '<input class="prf-input" id="prfQChap" maxlength="120" placeholder="Ex. Fractions, Révolution française, TCP/IP…" value="' + api.esc(curChap) + '"></div>'
            + '<div class="prf-field"><label for="prfQDiff">Difficulté</label>'
            + '<select class="prf-select" id="prfQDiff">'
            + [1, 2, 3].map(function (d) {
                return '<option value="' + d + '"' + (d === curDiff ? ' selected' : '') + '>' + api.esc(DIFF_LABELS[d]) + '</option>';
            }).join('')
            + '</select></div>'
            + '</div>'

            + '<div class="prf-field"><label for="prfQEnonce">Énoncé de la question *</label>'
            + '<textarea class="prf-textarea" id="prfQEnonce" maxlength="4000" required placeholder="Saisissez votre question…">' + api.esc(curEnonce) + '</textarea></div>'

            + answerFields

            + '<div class="prf-grid-2">'
            + '<div class="prf-field"><label for="prfQExp">Explication pédagogique (affichée après réponse)</label>'
            + '<textarea class="prf-textarea" id="prfQExp" maxlength="2000" placeholder="Expliquez la méthode ou le rappel de cours…">' + api.esc(curExp) + '</textarea></div>'
            + '<div class="prf-field"><label for="prfQHint">Indice (optionnel)</label>'
            + '<textarea class="prf-textarea" id="prfQHint" maxlength="500" placeholder="Petit coup de pouce sans donner la réponse…">' + api.esc(curHint) + '</textarea></div>'
            + '</div>'

            + '<div style="display:flex; gap:8px; flex-wrap:wrap;">'
            + '<button type="submit" class="prf-btn prf-btn-ok" ' + (state.busy ? 'disabled' : '') + '>'
            + (ed ? '💾 Enregistrer les modifications' : '✨ Ajouter à la banque')
            + '</button>'
            + '<button type="button" class="prf-btn prf-btn-ghost" id="prfQCancelBtn2">Annuler</button>'
            + '</div></form></div>';
    }

    function renderBankTab() {
        const subjects = api.getSubjects();
        const levels = api.getLevels();
        const pageStart = state.total > 0 ? (state.offset + 1) : 0;
        const pageEnd = Math.min(state.total, state.offset + state.items.length);

        return renderQuestionForm()
            + '<div class="prf-card">'
            + '<div class="prf-toolbar">'
            + '<select class="prf-select" id="prfQFiltMat" style="width:auto; min-width:170px;">'
            + '<option value="">Toutes matières</option>'
            + subjects.map(function (s) {
                return '<option value="' + api.esc(s.id) + '"' + (s.id === state.filters.matiere ? ' selected' : '') + '>' + api.esc(s.name) + '</option>';
            }).join('')
            + '</select>'
            + '<select class="prf-select" id="prfQFiltLvl" style="width:auto; min-width:130px;">'
            + '<option value="">Tous niveaux</option>'
            + levels.map(function (l) {
                return '<option value="' + api.esc(l.id) + '"' + (l.id === state.filters.level ? ' selected' : '') + '>' + api.esc(l.label || l.id) + '</option>';
            }).join('')
            + '</select>'
            + '<select class="prf-select" id="prfQFiltType" style="width:auto; min-width:140px;">'
            + '<option value="">Tous types</option>'
            + Object.keys(TYPE_LABELS).map(function (k) {
                return '<option value="' + k + '"' + (k === state.filters.type ? ' selected' : '') + '>' + api.esc(TYPE_LABELS[k]) + '</option>';
            }).join('')
            + '</select>'
            + '<div style="flex:1; min-width:190px;"><input ' + api.searchAttrs('prfQSearch', '🔍 Rechercher un énoncé ou chapitre…', state.filters.q) + '></div>'
            + '<button type="button" class="prf-btn prf-btn-ghost prf-btn-sm" id="prfQExportCsv">⬇ Export CSV</button>'
            + '<button type="button" class="prf-btn prf-btn-cyan prf-btn-sm" id="prfQNewBtn">+ Nouvelle question</button>'
            + '</div>'

            + '<div class="prf-hint" style="margin-bottom:10px;">'
            + 'Banque SQL : <b>' + api.esc(state.stats.total || 0) + '</b> question(s) au total (' + api.esc(state.stats.active || 0) + ' actives) · '
            + 'Affichage <b>' + pageStart + '–' + pageEnd + '</b> sur <b>' + api.esc(state.total) + '</b>.'
            + '</div>'

            + (state.loading && !state.items.length
                ? '<div class="prf-note">Chargement des questions…</div>'
                : (state.items.length === 0
                    ? '<div class="prf-note">Aucune question ne correspond à ces filtres. Cliquez sur <b>+ Nouvelle question</b> pour enrichir la banque.</div>'
                    : '<div class="prf-table-wrap"><table class="prf-table">'
                      + '<thead><tr><th>Matière / Niveau</th><th>Type / Diff.</th><th>Énoncé &amp; Réponse</th><th>Statut</th><th>Actions</th></tr></thead><tbody>'
                      + state.items.map(function (q) {
                          const qid = Number(q.id);
                          const isActif = Boolean(Number(q.actif));
                          return '<tr style="' + (!isActif ? 'opacity:0.6;' : '') + '">'
                              + '<td><b>' + api.esc(api.subjectLabel(q.matiere)) + '</b><br><small class="prf-hint">' + api.esc(api.levelLabel(q.level))
                              + (q.chapitre ? (' · ' + api.esc(q.chapitre)) : '') + '</small></td>'
                              + '<td><span class="prf-pill ok">' + api.esc(q.type || 'qcm') + '</span><br><small class="prf-hint">Niv. ' + api.esc(q.difficulte || 2) + '/3</small></td>'
                              + '<td style="max-width:440px;"><b>' + api.esc(q.enonce) + '</b>'
                              + (q.bonne_reponse ? '<br><small class="prf-hint" style="color:var(--emerald);">✔ ' + api.esc(q.bonne_reponse) + '</small>' : '')
                              + '</td>'
                              + '<td><span class="prf-pill ' + (isActif ? 'ok' : 'attention') + '">' + (isActif ? 'Active' : 'Inactive') + '</span></td>'
                              + '<td style="white-space:nowrap;">'
                              + '<button type="button" class="prf-btn prf-btn-ghost prf-btn-sm" data-q-edit="' + qid + '" title="Modifier">✏️</button> '
                              + '<button type="button" class="prf-btn prf-btn-ghost prf-btn-sm" data-q-toggle="' + qid + '" data-q-actif="' + (isActif ? '0' : '1') + '" title="' + (isActif ? 'Désactiver' : 'Activer') + '">' + (isActif ? '⏸' : '▶') + '</button> '
                              + '<button type="button" class="prf-btn prf-btn-danger prf-btn-sm" data-q-del="' + qid + '" title="Supprimer">🗑</button>'
                              + '</td></tr>';
                      }).join('')
                      + '</tbody></table></div>'
                      + (state.total > state.limit
                          ? '<div class="prf-toolbar" style="margin-top:12px; margin-bottom:0; justify-content:space-between;">'
                            + '<button type="button" class="prf-btn prf-btn-ghost prf-btn-sm" id="prfQPrevPage" ' + (state.offset <= 0 ? 'disabled' : '') + '>← Précédent</button>'
                            + '<span class="prf-hint">Page ' + (Math.floor(state.offset / state.limit) + 1) + ' / ' + Math.max(1, Math.ceil(state.total / state.limit)) + '</span>'
                            + '<button type="button" class="prf-btn prf-btn-ghost prf-btn-sm" id="prfQNextPage" ' + (state.offset + state.limit >= state.total ? 'disabled' : '') + '>Suivant →</button>'
                            + '</div>'
                          : '')))
            + '</div>';
    }

    function renderReportsTab() {
        return '<div class="prf-card">'
            + '<div class="prf-toolbar">'
            + '<div style="display:flex; gap:6px; flex-wrap:wrap;">'
            + '<button type="button" class="prf-subtab' + (state.reportsStatus === 'ouvert' ? ' is-active' : '') + '" data-rep-stat="ouvert">🚩 Ouverts (' + api.esc(state.openReportsCount) + ')</button>'
            + '<button type="button" class="prf-subtab' + (state.reportsStatus === 'corrige' ? ' is-active' : '') + '" data-rep-stat="corrige">✓ Corrigés</button>'
            + '<button type="button" class="prf-subtab' + (state.reportsStatus === 'ignore' ? ' is-active' : '') + '" data-rep-stat="ignore">Ignorés</button>'
            + '<button type="button" class="prf-subtab' + (state.reportsStatus === 'all' ? ' is-active' : '') + '" data-rep-stat="all">Tous</button>'
            + '</div>'
            + '<button type="button" class="prf-btn prf-btn-ghost prf-btn-sm prf-right" id="prfRepRefresh">↻ Actualiser</button>'
            + '</div>'
            + (state.reportsLoading && !state.reports.length
                ? '<div class="prf-note">Chargement des signalements…</div>'
                : (state.reports.length === 0
                    ? '<div class="prf-note ok">🎉 Aucun signalement dans cette catégorie.</div>'
                    : '<div class="prf-table-wrap"><table class="prf-table">'
                      + '<thead><tr><th>Matière / Niveau</th><th>Question signalée</th><th>Motif &amp; Élève</th><th>Actions</th></tr></thead><tbody>'
                      + state.reports.map(function (r) {
                          const rid = Number(r.id);
                          return '<tr>'
                              + '<td><b>' + api.esc(api.subjectLabel(r.matiere_id)) + '</b><br><small class="prf-hint">' + api.esc(api.levelLabel(r.niveau)) + '</small></td>'
                              + '<td style="max-width:380px;">' + api.esc(r.question_extrait || ('Question #' + (r.question_id || '?'))) + '</td>'
                              + '<td><span class="prf-pill struggling">' + api.esc(r.motif || 'Erreur') + '</span>'
                              + (r.commentaire ? '<br><small>' + api.esc(r.commentaire) + '</small>' : '')
                              + '<br><small class="prf-hint">' + api.esc(r.joueur_nom || 'Élève') + ' · ' + api.esc(api.fmtDate(r.cree_le, true)) + '</small></td>'
                              + '<td style="white-space:nowrap;">'
                              + (r.statut === 'ouvert'
                                  ? '<button type="button" class="prf-btn prf-btn-ok prf-btn-sm" data-rep-res="' + rid + '" data-rep-dec="corrige" data-rep-dis="0">✓ Corrigé</button> '
                                    + (r.question_id ? '<button type="button" class="prf-btn prf-btn-danger prf-btn-sm" data-rep-res="' + rid + '" data-rep-dec="corrige" data-rep-dis="1" title="Marquer corrigé et désactiver la question">🚫 Désactiver Q.</button> ' : '')
                                    + '<button type="button" class="prf-btn prf-btn-ghost prf-btn-sm" data-rep-res="' + rid + '" data-rep-dec="ignore" data-rep-dis="0">Ignorer</button>'
                                  : '<span class="prf-pill ok">' + api.esc(r.statut) + '</span>')
                              + '</td></tr>';
                      }).join('')
                      + '</tbody></table></div>'))
            + '</div>';
    }

    function render() {
        if (state.subTab === 'bank' && !state.loaded && !state.loading && !state.error) {
            setTimeout(loadBank, 0);
        } else if (state.subTab === 'reports' && !state.reportsLoaded && !state.reportsLoading && !state.error) {
            setTimeout(loadReports, 0);
        }

        return '<div class="prf-toolbar">'
            + '<div><h2 style="margin:0; font-family:\'Cinzel\',serif; color:var(--gold-soft);">📝 Questions &amp; Signalements</h2>'
            + '<p class="prf-hint" style="margin:2px 0 0;">Créez et gérez des questions pédagogiques dans la banque SQL et traitez les signalements d\'élèves sans quitter votre espace.</p></div>'
            + '<div class="prf-right" style="display:flex; gap:6px;">'
            + '<button type="button" class="prf-subtab' + (state.subTab === 'bank' ? ' is-active' : '') + '" data-q-subtab="bank">📚 Banque SQL (' + api.esc(state.stats.total || 0) + ')</button>'
            + '<button type="button" class="prf-subtab' + (state.subTab === 'reports' ? ' is-active' : '') + '" data-q-subtab="reports">🚩 Signalements' + (state.openReportsCount > 0 ? ' (' + state.openReportsCount + ')' : '') + '</button>'
            + '</div></div>'
            + (state.error ? '<div class="prf-note warn">⚠️ ' + api.esc(state.error) + '</div>' : '')
            + (state.subTab === 'reports' ? renderReportsTab() : renderBankTab());
    }

    function bind() {
        const root = document.getElementById('prfContent');
        if (!root) return;

        root.querySelectorAll('[data-q-subtab]').forEach(function (b) {
            b.addEventListener('click', function () {
                state.subTab = b.getAttribute('data-q-subtab');
                load();
            });
        });

        // Filtres banque
        const matSel = document.getElementById('prfQFiltMat');
        if (matSel) matSel.addEventListener('change', function () { state.filters.matiere = matSel.value; state.offset = 0; loadBank(); });
        const lvlSel = document.getElementById('prfQFiltLvl');
        if (lvlSel) lvlSel.addEventListener('change', function () { state.filters.level = lvlSel.value; state.offset = 0; loadBank(); });
        const typeSel = document.getElementById('prfQFiltType');
        if (typeSel) typeSel.addEventListener('change', function () { state.filters.type = typeSel.value; state.offset = 0; loadBank(); });
        const searchEl = document.getElementById('prfQSearch');
        if (searchEl) {
            searchEl.addEventListener('keydown', function (e) {
                if (e.key === 'Enter') {
                    e.preventDefault();
                    state.filters.q = searchEl.value;
                    state.offset = 0;
                    loadBank();
                }
            });
            searchEl.addEventListener('change', function () {
                state.filters.q = searchEl.value;
                state.offset = 0;
                loadBank();
            });
        }

        const newBtn = document.getElementById('prfQNewBtn');
        if (newBtn) newBtn.addEventListener('click', openCreateForm);

        const expBtn = document.getElementById('prfQExportCsv');
        if (expBtn) {
            expBtn.addEventListener('click', async function () {
                try {
                    const res = await api.post('questions.php', { action: 'export_csv', filters: state.filters });
                    api.downloadText(res.filename, res.csv, 'text/csv;charset=utf-8');
                    api.toast('Export CSV téléchargé (' + (res.count || 0) + ' questions) ✔', 'ok');
                } catch (err) {
                    api.toast((err && err.message) || 'Export impossible.', 'err');
                }
            });
        }

        ['prfQCancelBtn', 'prfQCancelBtn2'].forEach(function (id) {
            const b = document.getElementById(id);
            if (b) b.addEventListener('click', function () { state.formOpen = false; state.editing = null; window.PROF.rerender(); });
        });

        const formMatSel = document.getElementById('prfQMat');
        if (formMatSel) {
            formMatSel.addEventListener('change', function () {
                state.formMatiere = formMatSel.value || '';
                state.formLevel = '';
                window.PROF.rerender();
            });
        }
        const formLvlSel = document.getElementById('prfQLvl');
        if (formLvlSel) {
            formLvlSel.addEventListener('change', function () {
                state.formLevel = formLvlSel.value || '';
                window.PROF.rerender();
            });
        }
        const formTypeSel = document.getElementById('prfQType');
        if (formTypeSel) {
            formTypeSel.addEventListener('change', function () {
                state.formType = formTypeSel.value || 'qcm';
                window.PROF.rerender();
            });
        }

        const qForm = document.getElementById('prfQForm');
        if (qForm) {
            qForm.addEventListener('submit', async function (e) {
                e.preventDefault();
                if (state.busy) return;
                const type = (document.getElementById('prfQType') || {}).value || 'qcm';
                const question = {
                    matiere: (document.getElementById('prfQMat') || {}).value || '',
                    level: (document.getElementById('prfQLvl') || {}).value || '6eme',
                    filiere: (document.getElementById('prfQFil') || {}).value || '',
                    chapitre: String((document.getElementById('prfQChap') || {}).value || '').trim(),
                    difficulte: Number((document.getElementById('prfQDiff') || {}).value) || 2,
                    type: type,
                    q: String((document.getElementById('prfQEnonce') || {}).value || '').trim(),
                    exp: String((document.getElementById('prfQExp') || {}).value || '').trim(),
                    hint: String((document.getElementById('prfQHint') || {}).value || '').trim(),
                    actif: 1,
                };
                if (type === 'qcm') {
                    const opts = [0, 1, 2, 3].map(function (i) {
                        return String((document.getElementById('prfQOpt' + i) || {}).value || '').trim();
                    }).filter(Boolean);
                    const cIdx = Number((document.getElementById('prfQCorrectIdx') || {}).value) || 0;
                    if (opts.length < 2 || cIdx >= opts.length) {
                        api.toast('Renseignez au moins 2 choix et une bonne réponse valide.', 'err');
                        return;
                    }
                    question.opts = opts;
                    question.correct = cIdx;
                } else if (type === 'vrai_faux') {
                    question.correct = ((document.getElementById('prfQVfVal') || {}).value || 'true') === 'true';
                } else {
                    const rawAcc = String((document.getElementById('prfQAccepted') || {}).value || '');
                    const acc = rawAcc.split(',').map(function (s) { return s.trim(); }).filter(Boolean);
                    if (!acc.length) {
                        api.toast('Indiquez au moins une réponse acceptée.', 'err');
                        return;
                    }
                    question.accepted = acc;
                }

                state.busy = true;
                window.PROF.rerender();
                try {
                    if (state.editing) {
                        await api.post('questions.php', { action: 'update', id: Number(state.editing.id), question: question });
                        api.toast('Question mise à jour ✔', 'ok');
                    } else {
                        const res = await api.post('questions.php', { action: 'create', question: question });
                        api.toast(res.duplicate ? 'Question identique déjà présente en base.' : 'Question ajoutée à la banque ✔', 'ok');
                    }
                    state.formOpen = false;
                    state.editing = null;
                    await loadBank();
                } catch (err) {
                    api.toast((err && err.message) || 'Enregistrement impossible.', 'err');
                } finally {
                    state.busy = false;
                    window.PROF.rerender();
                }
            });
        }

        root.querySelectorAll('[data-q-edit]').forEach(function (b) {
            b.addEventListener('click', function () {
                const id = Number(b.getAttribute('data-q-edit'));
                const found = state.items.find(function (x) { return Number(x.id) === id; });
                if (found) openEditForm(found);
            });
        });

        root.querySelectorAll('[data-q-toggle]').forEach(function (b) {
            b.addEventListener('click', async function () {
                const id = Number(b.getAttribute('data-q-toggle'));
                const actif = b.getAttribute('data-q-actif') === '1';
                try {
                    await api.post('questions.php', { action: 'toggle', id: id, actif: actif });
                    api.toast(actif ? 'Question activée ✔' : 'Question désactivée ✔', 'ok');
                    await loadBank();
                } catch (err) {
                    api.toast((err && err.message) || 'Action impossible.', 'err');
                }
            });
        });

        root.querySelectorAll('[data-q-del]').forEach(function (b) {
            b.addEventListener('click', async function () {
                const id = Number(b.getAttribute('data-q-del'));
                if (!confirm('Supprimer définitivement cette question de la banque SQL ?')) return;
                try {
                    await api.post('questions.php', { action: 'delete', id: id });
                    api.toast('Question supprimée ✔', 'ok');
                    await loadBank();
                } catch (err) {
                    api.toast((err && err.message) || 'Suppression impossible.', 'err');
                }
            });
        });

        const prevBtn = document.getElementById('prfQPrevPage');
        if (prevBtn) prevBtn.addEventListener('click', function () { state.offset = Math.max(0, state.offset - state.limit); loadBank(); });
        const nextBtn = document.getElementById('prfQNextPage');
        if (nextBtn) nextBtn.addEventListener('click', function () { state.offset += state.limit; loadBank(); });

        // Signalements
        root.querySelectorAll('[data-rep-stat]').forEach(function (b) {
            b.addEventListener('click', function () {
                state.reportsStatus = b.getAttribute('data-rep-stat');
                loadReports();
            });
        });
        const repRef = document.getElementById('prfRepRefresh');
        if (repRef) repRef.addEventListener('click', loadReports);

        root.querySelectorAll('[data-rep-res]').forEach(function (b) {
            b.addEventListener('click', async function () {
                const id = Number(b.getAttribute('data-rep-res'));
                const decision = b.getAttribute('data-rep-dec') || 'corrige';
                const disableQuestion = b.getAttribute('data-rep-dis') === '1';
                if (disableQuestion && !confirm('Marquer ce signalement comme corrigé ET désactiver la question dans les quiz ?')) return;
                try {
                    await api.post('questions.php', { action: 'resolve_report', id: id, decision: decision, disableQuestion: disableQuestion });
                    api.toast('Signalement traité ✔', 'ok');
                    await loadReports();
                    if (window.PROF) await window.PROF.reloadOverview();
                } catch (err) {
                    api.toast((err && err.message) || 'Traitement impossible.', 'err');
                }
            });
        });
    }

    window.EduProfQuestionsView = {
        render: render,
        bind: bind,
        load: load,
        openCreateForm: openCreateForm,
    };
})();
