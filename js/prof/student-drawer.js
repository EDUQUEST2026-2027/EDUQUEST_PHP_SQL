/* =============================================================================
   JS/PROF/STUDENT-DRAWER.JS — EDUQUEST v3.4.0
   Tiroir latéral « Fiche Élève » pour l'accompagnement individuel :
   - Onglet 1 : Progression par matière & quêtes du jour
   - Onglet 2 : Difficultés (questions SQL récemment ratées)
   - Onglet 3 : Coups de pouce (palier adaptatif, déblocage niveau, verrou 3★, bonus)
   - Onglet 4 : Carnet pédagogique privé (notes invisibles pour l'élève)
   - Onglet 5 : Aide compte (génération sécurisée d'un mot de passe temporaire)
   ============================================================================= */
(function () {
    'use strict';

    const api = window.EduProfApi;
    const state = {
        open: false,
        joueurId: 0,
        classeId: null,
        tab: 'progress', // 'progress' | 'errors' | 'help' | 'notes' | 'account'
        inspectNiveau: '',
        loading: false,
        error: '',
        data: null,
        editingNoteId: 0,
        noteDraft: '',
        issuedTempPassword: '',
    };

    const TIER_LABELS = {
        remediation: '🌱 Consolidation',
        standard: '⚡ Standard',
        approfondissement: '🚀 Défi +',
    };

    function close() {
        state.open = false;
        state.data = null;
        state.issuedTempPassword = '';
        const host = document.getElementById('prfDrawerHost');
        if (host) host.innerHTML = '';
    }

    async function open(joueurId, initialTab, classeId) {
        state.open = true;
        state.joueurId = Number(joueurId) || 0;
        state.classeId = classeId || null;
        state.tab = initialTab || 'progress';
        state.inspectNiveau = '';
        state.editingNoteId = 0;
        state.noteDraft = '';
        state.issuedTempPassword = '';
        await reload();
    }

    async function reload() {
        if (!state.open || !state.joueurId) return;
        state.loading = true;
        state.error = '';
        render();
        try {
            state.data = await api.post('teacher.php', {
                action: 'student_detail',
                joueurId: state.joueurId,
                inspectNiveau: state.inspectNiveau || undefined,
            });
            state.inspectNiveau = state.data.inspectNiveau || '';
        } catch (err) {
            state.error = (err && err.message) || 'Impossible de charger la fiche élève.';
        } finally {
            state.loading = false;
            render();
        }
    }

    function renderProgressTab(d) {
        const list = Array.isArray(d.progressBySubject) ? d.progressBySubject : [];
        const buckets = d.adaptiveBuckets || {};
        const niv = d.inspectNiveau || (d.student && d.student.niveau) || '6eme';
        const levels = api.getLevels();
        const dq = d.dailyQuests;

        return '<div class="prf-toolbar">'
            + '<label class="prf-hint" for="prfDrwNiv">Niveau inspecté :</label>'
            + '<select class="prf-select" id="prfDrwNiv" style="width:auto; min-width:160px;">'
            + levels.map(function (l) {
                return '<option value="' + api.esc(l.id) + '"' + (niv === l.id ? ' selected' : '') + '>' + api.esc(l.label || l.id) + '</option>';
            }).join('')
            + '</select>'
            + '</div>'
            + (list.length === 0
                ? '<div class="prf-note">Aucune progression enregistrée sur le niveau <b>' + api.esc(api.levelLabel(niv)) + '</b>.</div>'
                : '<div class="prf-table-wrap"><table class="prf-table">'
                  + '<thead><tr><th>Matière</th><th>Validés</th><th>Moy. ★</th><th>3★</th><th>Palier adaptatif</th></tr></thead><tbody>'
                  + list.map(function (p) {
                      const bKey = p.matiere + '::' + niv;
                      const b = buckets[bKey];
                      const tier = (b && b.tier) || 'standard';
                      return '<tr>'
                          + '<td><b>' + api.esc(api.subjectLabel(p.matiere)) + '</b></td>'
                          + '<td><b>' + api.esc(p.completed) + '</b> / 100<br><small class="prf-hint">Débloqué : niv. ' + api.esc(p.maxUnlocked) + '</small></td>'
                          + '<td><b>' + api.esc(p.avgStars) + ' ★</b></td>'
                          + '<td>' + api.esc(p.perfectCount) + '</td>'
                          + '<td><span class="prf-pill ' + (tier === 'remediation' ? 'attention' : 'ok') + '">' + api.esc(TIER_LABELS[tier] || tier) + '</span>'
                          + (b && b.recentAccuracy != null ? '<br><small class="prf-hint">Réussite récente : ' + api.esc(b.recentAccuracy) + '%</small>' : '')
                          + '</td></tr>';
                  }).join('')
                  + '</tbody></table></div>')

            + '<div class="prf-card" style="padding:13px 15px; margin-top:12px;">'
            + '<h4 style="margin-bottom:6px; color:var(--gold-soft);">🎯 Missions quotidiennes ' + (dq ? ('(' + api.esc(dq.date) + ')') : '') + '</h4>'
            + (dq && Array.isArray(dq.quests) && dq.quests.length
                ? '<div style="display:flex; flex-direction:column; gap:5px;">'
                  + dq.quests.map(function (q) {
                      const prog = Number(q.progress) || 0;
                      const targ = Number(q.target) || 1;
                      const done = Boolean(q.claimed || prog >= targ);
                      return '<div style="display:flex; justify-content:space-between; font-size:0.9rem;">'
                          + '<span>' + api.esc(q.icon || '🎯') + ' ' + api.esc(q.title || q.type) + '</span>'
                          + '<span class="prf-pill ' + (done ? 'ok' : 'attention') + '">' + prog + ' / ' + targ + '</span></div>';
                  }).join('')
                  + '</div>'
                : '<p class="prf-hint">Aucune mission quotidienne active aujourd\'hui.</p>')
            + '</div>';
    }

    function renderErrorsTab(d) {
        const errs = Array.isArray(d.failedQuestions) ? d.failedQuestions : [];
        if (!errs.length) {
            return '<div class="prf-note ok">Aucune erreur récente enregistrée sur les questions de la banque SQL pour cet élève.</div>';
        }
        return '<p class="prf-hint" style="margin-bottom:10px;">Dernières questions de la banque SQL ratées par l\'élève — utile pour revoir une notion précise avec lui.</p>'
            + '<div class="prf-table-wrap"><table class="prf-table">'
            + '<thead><tr><th>Matière / Chapitre</th><th>Question</th><th>Échecs</th></tr></thead><tbody>'
            + errs.map(function (q) {
                return '<tr>'
                    + '<td><b>' + api.esc(api.subjectLabel(q.matiere)) + '</b><br><small class="prf-hint">' + api.esc(api.levelLabel(q.level)) + (q.chapitre ? ' · ' + api.esc(q.chapitre) : '') + '</small></td>'
                    + '<td>' + api.esc(q.enonce) + '<br><small class="prf-hint">' + api.esc(api.fmtDate(q.dernier_echec, true)) + '</small></td>'
                    + '<td><span class="prf-pill struggling">×' + api.esc(q.echecs) + '</span></td>'
                    + '</tr>';
            }).join('')
            + '</tbody></table></div>';
    }

    function renderHelpTab(d) {
        const s = d.student || {};
        const niv = d.inspectNiveau || s.niveau || '6eme';
        // Ne propose que les matières enseignées au niveau (et dans la filière) de l'élève ;
        // liste complète en secours si le filtre ne laisse rien.
        const fil = String(s.filiere || '');
        const allSubjects = api.getSubjects();
        const fitting = allSubjects.filter(function (sub) {
            if (sub.enabled === false) return false;
            const nivs = Array.isArray(sub.allowedNiveaux) ? sub.allowedNiveaux : [];
            if (nivs.length && nivs.indexOf(niv) === -1) return false;
            const fils = Array.isArray(sub.allowedFilieres) ? sub.allowedFilieres : ['all'];
            return !fil || fils.indexOf('all') !== -1 || fils.indexOf(fil) !== -1;
        });
        const subjects = fitting.length ? fitting : allSubjects;

        return '<div style="display:flex; flex-direction:column; gap:12px;">'
            + '<div class="prf-card" style="padding:14px;">'
            + '<h4 style="color:var(--cyan); margin-bottom:6px;">🌱 Ajuster la difficulté adaptative</h4>'
            + '<p class="prf-hint" style="margin-bottom:10px;">Placez un élève en <b>Consolidation</b> sur une matière où il bloque pour lui proposer en priorité des questions fondamentales, ou en <b>Défi +</b> s\'il s\'ennuie.</p>'
            + '<form id="prfHelpTierForm" class="prf-grid-3">'
            + '<select class="prf-select" id="prfHelpTierMat">'
            + subjects.map(function (sub) { return '<option value="' + api.esc(sub.id) + '">' + api.esc(sub.name) + '</option>'; }).join('')
            + '</select>'
            + '<select class="prf-select" id="prfHelpTierVal">'
            + '<option value="remediation">🌱 Consolidation (plus accessible)</option>'
            + '<option value="standard">⚡ Standard</option>'
            + '<option value="approfondissement">🚀 Défi + (approfondissement)</option>'
            + '</select>'
            + '<button type="submit" class="prf-btn prf-btn-cyan">Appliquer le palier</button>'
            + '</form></div>'

            + '<div class="prf-card" style="padding:14px;">'
            + '<h4 style="color:var(--gold-soft); margin-bottom:6px;">🔓 Débloquer des niveaux / Lever un blocage</h4>'
            + '<form id="prfHelpUnlockForm" class="prf-toolbar" style="margin-bottom:10px;">'
            + '<select class="prf-select" id="prfHelpUnlMat" style="max-width:210px;">'
            + subjects.map(function (sub) { return '<option value="' + api.esc(sub.id) + '">' + api.esc(sub.name) + '</option>'; }).join('')
            + '</select>'
            + '<input class="prf-input" type="number" id="prfHelpUnlNum" min="1" max="100" value="5" style="max-width:105px;" title="Niveau à débloquer (1–100)">'
            + '<button type="submit" class="prf-btn prf-btn-ghost prf-btn-sm">🔓 Débloquer jusqu\'à ce niveau (' + api.esc(api.levelLabel(niv)) + ')</button>'
            + '</form>'
            + '<div style="display:flex; gap:8px; flex-wrap:wrap;">'
            + '<button type="button" class="prf-btn prf-btn-ghost prf-btn-sm" id="prfHelpClearAttempts">🛡️ Lever les pénalités 3★ (' + api.esc(d.attemptsCount || 0) + ' verrou(s))</button>'
            + '<button type="button" class="prf-btn prf-btn-ghost prf-btn-sm" id="prfHelpResetAdaptive">🧠 Réinitialiser la mémoire adaptative</button>'
            + '</div></div>'

            + '<div class="prf-card" style="padding:14px;">'
            + '<h4 style="color:var(--emerald); margin-bottom:6px;">🎁 Bonus d\'encouragement</h4>'
            + '<p class="prf-hint" style="margin-bottom:10px;">Récompensez un effort ou une progression en classe (plafonné à +200 XP / +100 pièces, max 3 fois / 24 h).</p>'
            + '<form id="prfHelpBonusForm" class="prf-grid-3">'
            + '<div class="prf-field"><label for="prfHelpXp">Bonus XP (0–200)</label><input class="prf-input" type="number" id="prfHelpXp" min="0" max="200" value="50"></div>'
            + '<div class="prf-field"><label for="prfHelpCoins">Bonus Pièces (0–100)</label><input class="prf-input" type="number" id="prfHelpCoins" min="0" max="100" value="20"></div>'
            + '<div class="prf-field"><label for="prfHelpMotif">Motif</label><input class="prf-input" id="prfHelpMotif" maxlength="140" value="Bel effort en séance !"></div>'
            + '<div style="grid-column: 1 / -1;"><button type="submit" class="prf-btn prf-btn-ok">🎁 Accorder le bonus</button></div>'
            + '</form></div>'

            + '<div class="prf-card" style="padding:14px;">'
            + '<div class="prf-toolbar" style="margin-bottom:6px;">'
            + '<h4 style="color:var(--cyan); margin:0;">💬 Envoyer un conseil ou encouragement direct</h4>'
            + '<button type="button" class="prf-btn prf-btn-ghost prf-btn-sm prf-right" id="prfQuickAssignBtn">🎯 Assigner une mission ciblée →</button>'
            + '</div>'
            + '<p class="prf-hint" style="margin-bottom:10px;">Ce message s\'affichera personnellement sur le tableau de bord de <b>' + api.esc(s.username) + '</b>.</p>'
            + '<form id="prfQuickMsgForm" style="display:flex; flex-direction:column; gap:8px;">'
            + '<div class="prf-grid-2">'
            + '<select class="prf-select" id="prfQuickMsgCat">'
            + '<option value="conseil">💡 Conseil pédagogique</option>'
            + '<option value="encouragement">🌟 Encouragement</option>'
            + '</select>'
            + '<input class="prf-input" id="prfQuickMsgTitre" maxlength="140" required placeholder="Titre (ex. Bravo pour tes progrès en Maths !)">'
            + '</div>'
            + '<textarea class="prf-textarea" id="prfQuickMsgBody" maxlength="2000" required placeholder="Écrivez votre conseil méthodologique ou mot d\'encouragement pour ' + api.esc(s.username) + '…"></textarea>'
            + '<div><button type="submit" class="prf-btn prf-btn-cyan prf-btn-sm">📨 Envoyer à l\'élève</button></div>'
            + '</form></div>'
            + '</div>';
    }

    function renderNotesTab(d) {
        const notes = Array.isArray(d.notes) ? d.notes : [];
        return '<div class="prf-card" style="padding:14px;">'
            + '<h4 style="color:var(--gold-soft); margin-bottom:4px;">📓 Carnet de suivi pédagogique (strictement privé)</h4>'
            + '<p class="prf-hint" style="margin-bottom:10px;">Ces notes ne sont visibles <b>que par vous</b> (jamais par l\'élève ni ses camarades).</p>'
            + '<form id="prfNoteForm" style="display:flex; flex-direction:column; gap:8px;">'
            + '<textarea class="prf-textarea" id="prfNoteText" maxlength="2000" placeholder="Ex. Difficultés sur les fractions / TCP-IP, séance de remédiation prévue jeudi…">' + api.esc(state.noteDraft) + '</textarea>'
            + '<div style="display:flex; gap:8px;">'
            + '<button type="submit" class="prf-btn prf-btn-ok prf-btn-sm">' + (state.editingNoteId ? '💾 Mettre à jour la note' : '+ Ajouter la note') + '</button>'
            + (state.editingNoteId ? '<button type="button" class="prf-btn prf-btn-ghost prf-btn-sm" id="prfNoteCancelEdit">Annuler</button>' : '')
            + '</div></form></div>'

            + '<div style="display:flex; flex-direction:column; gap:8px; margin-top:10px;">'
            + (notes.length === 0
                ? '<div class="prf-note">Aucune note enregistrée pour cet élève.</div>'
                : notes.map(function (n) {
                    return '<div class="prf-note-item">'
                        + '<div class="prf-note-meta"><span>📅 ' + api.esc(api.fmtDate(n.modifie_le || n.cree_le, true)) + '</span>'
                        + '<span style="display:flex; gap:6px;">'
                        + '<button type="button" class="prf-btn prf-btn-ghost prf-btn-sm" data-note-edit="' + Number(n.id) + '">✏️</button>'
                        + '<button type="button" class="prf-btn prf-btn-danger prf-btn-sm" data-note-del="' + Number(n.id) + '">🗑</button>'
                        + '</span></div>'
                        + '<div style="white-space:pre-wrap; font-size:0.95rem;">' + api.esc(n.contenu) + '</div>'
                        + '</div>';
                }).join(''))
            + '</div>';
    }

    function renderAccountTab(d) {
        const s = d.student || {};
        const levels = api.getLevels();
        const filieres = api.getFilieres();
        return '<div style="display:flex; flex-direction:column; gap:12px;">'
            + '<div class="prf-card" style="padding:15px;">'
            + '<h4 style="color:var(--cyan); margin-bottom:6px;">🎓 Ajuster le niveau et la filière</h4>'
            + '<p class="prf-hint" style="margin-bottom:10px;">Corrigez directement la classe ou la filière de <b>' + api.esc(s.username) + '</b> sans passer par un administrateur.</p>'
            + '<form id="prfStuLevelForm" class="prf-grid-3">'
            + '<select class="prf-select" id="prfStuNewLevel">'
            + levels.map(function (l) {
                return '<option value="' + api.esc(l.id) + '"' + (s.niveau === l.id ? ' selected' : '') + '>' + api.esc(l.label || l.id) + '</option>';
            }).join('')
            + '</select>'
            + '<select class="prf-select" id="prfStuNewFiliere">'
            + '<option value="generale"' + (!s.filiere || s.filiere === 'generale' ? ' selected' : '') + '>Tronc commun / Générale</option>'
            + filieres.map(function (f) {
                return '<option value="' + api.esc(f.id) + '"' + (s.filiere === f.id ? ' selected' : '') + '>' + api.esc(f.shortLabel || f.label || f.id) + '</option>';
            }).join('')
            + '</select>'
            + '<button type="submit" class="prf-btn prf-btn-cyan">💾 Enregistrer</button>'
            + '</form></div>'

            + '<div class="prf-card" style="padding:15px;">'
            + '<h4 style="color:var(--gold-soft); margin-bottom:6px;">🔑 Dépannage mot de passe oublié</h4>'
            + '<p class="prf-hint" style="margin-bottom:12px;">Si <b>' + api.esc(s.username) + '</b> a oublié son mot de passe en classe, générez un mot de passe temporaire à usage immédiat. L\'élève devra obligatoirement choisir un nouveau mot de passe personnel dès sa connexion.</p>'
            + (s.mustChangePassword ? '<div class="prf-note warn" style="margin-bottom:10px;">Un changement de mot de passe obligatoire est déjà actif sur ce compte.</div>' : '')
            + (state.issuedTempPassword
                ? '<div class="prf-note ok" style="margin-bottom:12px;">'
                  + '<div>Mot de passe temporaire généré (affiché une seule fois) :</div>'
                  + '<div class="prf-project-code" style="font-size:1.6rem; margin:8px 0;">' + api.esc(state.issuedTempPassword) + '</div>'
                  + '<button type="button" class="prf-btn prf-btn-sm" id="prfCopyTempPw">📋 Copier le mot de passe</button>'
                  + '</div>'
                : '')
            + (s.canResetPassword === false
                ? '<div class="prf-note warn">Cet élève a été ajouté à votre classe par son e-mail. Pour protéger son compte, seul un administrateur peut lui générer un mot de passe temporaire (ou l\'élève peut rejoindre la classe avec son code).</div>'
                : '<button type="button" class="prf-btn" id="prfResetPwBtn">🔑 Générer un mot de passe temporaire</button>')
            + '</div></div>';
    }

    function render() {
        const host = document.getElementById('prfDrawerHost');
        if (!host) return;
        if (!state.open) {
            host.innerHTML = '';
            return;
        }

        let inner = '';
        if (state.loading && !state.data) {
            inner = '<div class="prf-note">Chargement de la fiche élève…</div>';
        } else if (state.error) {
            inner = '<div class="prf-note warn">⚠️ ' + api.esc(state.error) + '</div>';
        } else if (state.data && state.data.student) {
            const d = state.data;
            const s = d.student;
            const clsNames = (d.classes || []).map(function (c) { return c.nom; }).join(', ') || '—';

            let tabHtml = '';
            if (state.tab === 'errors') tabHtml = renderErrorsTab(d);
            else if (state.tab === 'help') tabHtml = renderHelpTab(d);
            else if (state.tab === 'notes') tabHtml = renderNotesTab(d);
            else if (state.tab === 'account') tabHtml = renderAccountTab(d);
            else tabHtml = renderProgressTab(d);

            inner = '<div>'
                + '<div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap; margin-bottom:4px;">'
                + '<h2 style="font-family:\'Cinzel\',serif; color:var(--gold-soft); margin:0;">' + api.esc(s.username) + '</h2>'
                + api.statusBadgeHtml(s.status, s.reasons)
                + '</div>'
                + '<div class="prf-hint">' + api.esc(s.email) + ' · <b>' + api.esc(api.levelLabel(s.niveau)) + '</b>'
                + (s.filiere ? ' (' + api.esc(api.filiereLabel(s.filiere)) + ')' : '')
                + ' · Classe(s) : <b>' + api.esc(clsNames) + '</b></div>'
                + (s.reasons && s.reasons.length ? '<div class="prf-hint" style="color:var(--amber); margin-top:3px;">Diagnostic : ' + api.esc(s.reasons.join(' · ')) + '</div>' : '')
                + '</div>'

                + '<div class="prf-kpis">'
                + '<div class="prf-kpi"><b>' + api.esc(s.xp) + '</b><span>XP</span></div>'
                + '<div class="prf-kpi"><b>' + api.esc(s.totalCompleted) + '</b><span>Niveaux réussis</span></div>'
                + '<div class="prf-kpi"><b>' + (s.totalCompleted > 0 ? (api.esc(s.avgStars) + ' ★') : '—') + '</b><span>Moyenne ★</span></div>'
                + '<div class="prf-kpi"><b>🔥 ' + api.esc(s.streak) + ' j</b><span>Série (max ' + api.esc(s.maxStreak) + ')</span></div>'
                + '</div>'

                + '<div class="prf-subtabs" style="margin-bottom:4px;">'
                + '<button type="button" class="prf-subtab' + (state.tab === 'progress' ? ' is-active' : '') + '" data-drw-tab="progress">📊 Progression</button>'
                + '<button type="button" class="prf-subtab' + (state.tab === 'errors' ? ' is-active' : '') + '" data-drw-tab="errors">🔥 Erreurs (' + ((d.failedQuestions || []).length) + ')</button>'
                + '<button type="button" class="prf-subtab' + (state.tab === 'help' ? ' is-active' : '') + '" data-drw-tab="help">🤝 Coups de pouce</button>'
                + '<button type="button" class="prf-subtab' + (state.tab === 'notes' ? ' is-active' : '') + '" data-drw-tab="notes">📓 Carnet (' + ((d.notes || []).length) + ')</button>'
                + '<button type="button" class="prf-subtab' + (state.tab === 'account' ? ' is-active' : '') + '" data-drw-tab="account">🔑 Compte</button>'
                + '</div>'
                + '<div>' + tabHtml + '</div>';
        }

        host.innerHTML = '<div class="prf-backdrop" id="prfDrawerBackdrop">'
            + '<aside class="prf-drawer" role="dialog" aria-modal="true" aria-label="Fiche élève">'
            + '<div style="display:flex; justify-content:space-between; align-items:center;">'
            + '<span class="prf-hint">👤 Fiche individuelle de suivi</span>'
            + '<button type="button" class="prf-btn prf-btn-ghost prf-btn-sm" id="prfDrawerClose">✕ Fermer</button>'
            + '</div>'
            + inner
            + '</aside></div>';

        bindDrawer();
    }

    async function refreshParentViews() {
        if (window.PROF) await window.PROF.reloadOverview();
        if (window.EduProfClassDetailView) await window.EduProfClassDetailView.reloadCurrent();
    }

    function bindDrawer() {
        const bd = document.getElementById('prfDrawerBackdrop');
        if (bd) bd.addEventListener('click', function (e) { if (e.target === bd) close(); });
        const cl = document.getElementById('prfDrawerClose');
        if (cl) cl.addEventListener('click', close);

        const host = document.getElementById('prfDrawerHost');
        if (!host) return;

        host.querySelectorAll('[data-drw-tab]').forEach(function (b) {
            b.addEventListener('click', function () {
                state.tab = b.getAttribute('data-drw-tab');
                render();
            });
        });

        const nivSel = document.getElementById('prfDrwNiv');
        if (nivSel) {
            nivSel.addEventListener('change', function () {
                state.inspectNiveau = nivSel.value;
                reload();
            });
        }

        // Coups de pouce
        const tierForm = document.getElementById('prfHelpTierForm');
        if (tierForm) {
            tierForm.addEventListener('submit', async function (e) {
                e.preventDefault();
                const matiere = (document.getElementById('prfHelpTierMat') || {}).value || '';
                const tier = (document.getElementById('prfHelpTierVal') || {}).value || 'standard';
                const niveau = (state.data && state.data.inspectNiveau) || (state.data && state.data.student && state.data.student.niveau) || '6eme';
                try {
                    await api.post('teacher.php', {
                        action: 'student_help',
                        joueurId: state.joueurId,
                        helpType: 'set_adaptive_tier',
                        matiere: matiere,
                        niveau: niveau,
                        tier: tier,
                    });
                    api.toast('Palier adaptatif mis à jour (' + (TIER_LABELS[tier] || tier) + ') ✔', 'ok');
                    await reload();
                } catch (err) {
                    api.toast((err && err.message) || 'Mise à jour impossible.', 'err');
                }
            });
        }

        const unlockForm = document.getElementById('prfHelpUnlockForm');
        if (unlockForm) {
            unlockForm.addEventListener('submit', async function (e) {
                e.preventDefault();
                const matiere = (document.getElementById('prfHelpUnlMat') || {}).value || '';
                const niveauNum = Number((document.getElementById('prfHelpUnlNum') || {}).value) || 1;
                const niveau = (state.data && state.data.inspectNiveau) || (state.data && state.data.student && state.data.student.niveau) || '6eme';
                try {
                    await api.post('teacher.php', {
                        action: 'student_help',
                        joueurId: state.joueurId,
                        helpType: 'unlock_level',
                        matiere: matiere,
                        niveau: niveau,
                        niveauNum: niveauNum,
                    });
                    api.toast('Niveaux 1 à ' + niveauNum + ' débloqués en ' + api.subjectLabel(matiere) + ' ✔', 'ok');
                    await reload();
                } catch (err) {
                    api.toast((err && err.message) || 'Déblocage impossible.', 'err');
                }
            });
        }

        const clearAttBtn = document.getElementById('prfHelpClearAttempts');
        if (clearAttBtn) {
            clearAttBtn.addEventListener('click', async function () {
                try {
                    await api.post('teacher.php', {
                        action: 'student_help',
                        joueurId: state.joueurId,
                        helpType: 'clear_attempts',
                    });
                    api.toast('Verrous 3★ levés ✔', 'ok');
                    await reload();
                } catch (err) {
                    api.toast((err && err.message) || 'Action impossible.', 'err');
                }
            });
        }

        const rstAdBtn = document.getElementById('prfHelpResetAdaptive');
        if (rstAdBtn) {
            rstAdBtn.addEventListener('click', async function () {
                if (!confirm('Réinitialiser l\'historique adaptatif de cet élève ?')) return;
                try {
                    await api.post('teacher.php', {
                        action: 'student_help',
                        joueurId: state.joueurId,
                        helpType: 'reset_adaptive',
                    });
                    api.toast('Historique adaptatif réinitialisé ✔', 'ok');
                    await reload();
                } catch (err) {
                    api.toast((err && err.message) || 'Action impossible.', 'err');
                }
            });
        }

        const bonusForm = document.getElementById('prfHelpBonusForm');
        if (bonusForm) {
            bonusForm.addEventListener('submit', async function (e) {
                e.preventDefault();
                const xpBonus = Number((document.getElementById('prfHelpXp') || {}).value) || 0;
                const coinsBonus = Number((document.getElementById('prfHelpCoins') || {}).value) || 0;
                const motif = String((document.getElementById('prfHelpMotif') || {}).value || '').trim();
                try {
                    await api.post('teacher.php', {
                        action: 'student_help',
                        joueurId: state.joueurId,
                        helpType: 'encourage_bonus',
                        xpBonus: xpBonus,
                        coinsBonus: coinsBonus,
                        motif: motif,
                    });
                    api.toast('Bonus d\'encouragement accordé ✔', 'ok');
                    await reload();
                    await refreshParentViews();
                } catch (err) {
                    api.toast((err && err.message) || 'Bonus impossible.', 'err');
                }
            });
        }

        const quickMsgForm = document.getElementById('prfQuickMsgForm');
        if (quickMsgForm) {
            quickMsgForm.addEventListener('submit', async function (e) {
                e.preventDefault();
                const dClasses = (state.data && Array.isArray(state.data.classes)) ? state.data.classes : [];
                const resolvedCid = state.classeId || (dClasses[0] ? Number(dClasses[0].id) : 0);
                const categorie = (document.getElementById('prfQuickMsgCat') || {}).value || 'conseil';
                const titre = String((document.getElementById('prfQuickMsgTitre') || {}).value || '').trim();
                const contenu = String((document.getElementById('prfQuickMsgBody') || {}).value || '').trim();
                try {
                    await api.post('teacher-messages.php', {
                        action: 'send',
                        classeId: resolvedCid,
                        joueurId: state.joueurId,
                        categorie: categorie,
                        titre: titre,
                        contenu: contenu,
                    });
                    api.toast('Message envoyé sur le tableau de bord de l\'élève ✔', 'ok');
                    quickMsgForm.reset();
                    await refreshParentViews();
                } catch (err) {
                    api.toast((err && err.message) || 'Envoi impossible.', 'err');
                }
            });
        }

        const quickAssignBtn = document.getElementById('prfQuickAssignBtn');
        if (quickAssignBtn) {
            quickAssignBtn.addEventListener('click', function () {
                const dClasses = (state.data && Array.isArray(state.data.classes)) ? state.data.classes : [];
                const resolvedCid = state.classeId || (dClasses[0] ? Number(dClasses[0].id) : 0);
                const jid = state.joueurId;
                close();
                if (window.PROF) {
                    window.PROF.go('assignments', { openCreate: true, classeId: resolvedCid, joueurId: jid });
                }
            });
        }

        // Carnet privé
        const noteForm = document.getElementById('prfNoteForm');
        if (noteForm) {
            noteForm.addEventListener('submit', async function (e) {
                e.preventDefault();
                const contenu = String((document.getElementById('prfNoteText') || {}).value || '').trim();
                if (!contenu) {
                    api.toast('Écrivez une note avant d\'enregistrer.', 'err');
                    return;
                }
                try {
                    await api.post('teacher.php', {
                        action: 'note_save',
                        joueurId: state.joueurId,
                        noteId: state.editingNoteId || 0,
                        classeId: state.classeId || undefined,
                        contenu: contenu,
                    });
                    state.editingNoteId = 0;
                    state.noteDraft = '';
                    api.toast('Note privée enregistrée ✔', 'ok');
                    await reload();
                } catch (err) {
                    api.toast((err && err.message) || 'Enregistrement impossible.', 'err');
                }
            });
        }

        const cancelNoteBtn = document.getElementById('prfNoteCancelEdit');
        if (cancelNoteBtn) {
            cancelNoteBtn.addEventListener('click', function () {
                state.editingNoteId = 0;
                state.noteDraft = '';
                render();
            });
        }

        host.querySelectorAll('[data-note-edit]').forEach(function (b) {
            b.addEventListener('click', function () {
                const nid = Number(b.getAttribute('data-note-edit'));
                const notes = (state.data && state.data.notes) || [];
                const found = notes.find(function (n) { return Number(n.id) === nid; });
                if (found) {
                    state.editingNoteId = nid;
                    state.noteDraft = String(found.contenu || '');
                    render();
                }
            });
        });

        host.querySelectorAll('[data-note-del]').forEach(function (b) {
            b.addEventListener('click', async function () {
                const nid = Number(b.getAttribute('data-note-del'));
                if (!confirm('Supprimer cette note privée ?')) return;
                try {
                    await api.post('teacher.php', { action: 'note_delete', noteId: nid });
                    api.toast('Note supprimée ✔', 'ok');
                    await reload();
                } catch (err) {
                    api.toast((err && err.message) || 'Suppression impossible.', 'err');
                }
            });
        });

        // Aide compte
        const levelForm = document.getElementById('prfStuLevelForm');
        if (levelForm) {
            levelForm.addEventListener('submit', async function (e) {
                e.preventDefault();
                const niveau = (document.getElementById('prfStuNewLevel') || {}).value || '';
                const filiere = (document.getElementById('prfStuNewFiliere') || {}).value || '';
                if (!niveau) return;
                try {
                    await api.post('teacher.php', {
                        action: 'student_update_level',
                        joueurId: state.joueurId,
                        niveau: niveau,
                        filiere: filiere,
                    });
                    api.toast('Niveau et filière de l\'élève mis à jour ✔', 'ok');
                    await reload();
                    await refreshParentViews();
                } catch (err) {
                    api.toast((err && err.message) || 'Mise à jour impossible.', 'err');
                }
            });
        }

        const rstPwBtn = document.getElementById('prfResetPwBtn');
        if (rstPwBtn) {
            rstPwBtn.addEventListener('click', async function () {
                const uname = (state.data && state.data.student && state.data.student.username) || 'cet élève';
                if (!confirm('Générer un mot de passe temporaire pour ' + uname + ' ? Son ancien mot de passe sera remplacé et il devra en choisir un nouveau dès sa connexion.')) return;
                try {
                    const res = await api.post('teacher.php', {
                        action: 'student_reset_temp_password',
                        joueurId: state.joueurId,
                    });
                    state.issuedTempPassword = String(res.tempPassword || '');
                    api.toast('Mot de passe temporaire généré ✔', 'ok');
                    render();
                } catch (err) {
                    api.toast((err && err.message) || 'Réinitialisation impossible.', 'err');
                }
            });
        }

        const copyPwBtn = document.getElementById('prfCopyTempPw');
        if (copyPwBtn) {
            copyPwBtn.addEventListener('click', function () {
                api.copyText(state.issuedTempPassword, 'Mot de passe temporaire copié ✔');
            });
        }
    }

    document.addEventListener('keydown', function (e) {
        if (e.key === 'Escape' && state.open) close();
    });

    window.EduProfStudentDrawer = {
        open: open,
        close: close,
    };
})();
