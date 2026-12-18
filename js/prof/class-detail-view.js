/* =============================================================================
   JS/PROF/CLASS-DETAIL-VIEW.JS — EDUQUEST v3.4.0
   Tableau de bord détaillé d'une classe :
   - KPIs, actions rapides (+ Mission, + Annonce, Modifier, Projeter, Export CSV)
   - Onglet 1 : Liste des élèves, sélection multiple, actions groupées (déblocage,
     palier adaptatif, bonus collectif, transfert/copie), ajout simple & par lot
   - Onglet 2 : Matrice visuelle Élèves × Matières (code couleur de maîtrise)
   - Onglet 3 : Questions SQL les plus ratées par la classe
   - Onglet 4 : Classement interne & Missions actives de la classe
   ============================================================================= */
(function () {
    'use strict';

    const api = window.EduProfApi;
    const state = {
        classeId: 0,
        loading: false,
        error: '',
        data: null,
        classAssignments: [],
        subTab: 'students', // 'students' | 'matrix' | 'hard_questions' | 'activity'
        search: '',
        statusFilter: 'all', // 'all' | 'struggling' | 'attention'
        selectedIds: {},     // { [joueurId]: true }
        bulkOpen: false,
        bulkAction: 'unlock_level', // 'unlock_level' | 'set_adaptive_tier' | 'encourage_bonus' | 'transfer'
        batchOpen: false,
        batchResult: null,
        createStuOpen: false,
        createdCreds: null, // { username, email, tempPassword }
    };

    function selectedIdList() {
        return Object.keys(state.selectedIds)
            .filter(function (k) { return state.selectedIds[k]; })
            .map(function (k) { return Number(k); })
            .filter(function (n) { return n > 0; });
    }

    async function load(classeId) {
        const nextId = Number(classeId) || 0;
        if (!nextId) return;
        if (nextId !== state.classeId) {
            state.selectedIds = {};
            state.batchResult = null;
            state.createdCreds = null;
        }
        state.classeId = nextId;
        state.loading = true;
        state.error = '';
        if (window.PROF) window.PROF.rerender();
        try {
            const results = await Promise.all([
                api.post('teacher.php', { action: 'class_dashboard', classeId: state.classeId }),
                api.post('assignments.php', { action: 'list', classeId: state.classeId, includeInactive: 0 }).catch(function () { return null; }),
            ]);
            state.data = results[0];
            state.classAssignments = (results[1] && Array.isArray(results[1].assignments)) ? results[1].assignments : [];
        } catch (err) {
            // Repli résilient via classes.php (permet toujours de voir/ajouter/retirer les élèves)
            try {
                const cachedCls = (window.PROF ? window.PROF.getClasses() : []).find(function (c) {
                    return Number(c.id) === state.classeId;
                });
                const memRes = await api.post('classes.php', { action: 'members', classeId: state.classeId });
                if (cachedCls && memRes && Array.isArray(memRes.members)) {
                    const fallbackMembers = memRes.members.map(function (m) {
                        return {
                            id: Number(m.id),
                            username: String(m.username || ''),
                            email: String(m.email || ''),
                            role: 'eleve',
                            isStudent: true,
                            niveau: String(m.niveau || ''),
                            filiere: String(m.filiere || ''),
                            xp: Number(m.xp || 0),
                            coins: Number(m.coins || 0),
                            streak: 0,
                            maxStreak: 0,
                            lastLogin: m.derniere_cnx || null,
                            joinedAt: m.rejoint_le || null,
                            totalStars: 0,
                            completedLevels: 0,
                            perfectLevels: 0,
                            avgStars: 0,
                            status: 'ok',
                            reasons: [],
                        };
                    });
                    state.data = {
                        ok: true,
                        classe: cachedCls,
                        kpis: { totalStudents: fallbackMembers.length, active7d: 0, avgXp: 0, totalCompleted: 0, avgStars: 0, strugglingCount: 0, inactiveCount: 0 },
                        members: fallbackMembers,
                        invitations: Array.isArray(memRes.invitations) ? memRes.invitations : [],
                        subjects: [],
                        matrix: {},
                        hardQuestions: [],
                    };
                    state.classAssignments = [];
                } else {
                    state.error = (err && err.message) || 'Impossible de charger cette classe.';
                    state.data = null;
                }
            } catch (_fallbackErr) {
                state.error = (err && err.message) || 'Impossible de charger cette classe.';
                state.data = null;
                state.classAssignments = [];
            }
        } finally {
            state.loading = false;
            if (window.PROF) window.PROF.rerender();
        }
    }

    function renderBulkPanel(cls, members) {
        if (!state.bulkOpen || !members.length) return '';
        const sel = selectedIdList();
        const scopeLabel = sel.length > 0
            ? (sel.length + ' élève(s) sélectionné(s)')
            : ('toute la classe (' + members.length + ' élève(s))');
        const subjects = api.getSubjects();
        const defaultMat = cls.matiere_principale || (subjects[0] && subjects[0].id) || 'maths';
        const otherClasses = (window.PROF ? window.PROF.getClasses() : []).filter(function (c) {
            return Number(c.id) !== Number(cls.id) && !c.archivee;
        });

        let fieldsHtml = '';
        if (state.bulkAction === 'unlock_level') {
            fieldsHtml = '<div class="prf-grid-3">'
                + '<div class="prf-field"><label for="prfBulkMat">Matière</label>'
                + '<select class="prf-select" id="prfBulkMat">'
                + subjects.map(function (s) {
                    return '<option value="' + api.esc(s.id) + '"' + (s.id === defaultMat ? ' selected' : '') + '>' + api.esc(s.name) + '</option>';
                }).join('')
                + '</select></div>'
                + '<div class="prf-field"><label for="prfBulkLevelNum">Débloquer jusqu\'au niveau (1–100)</label>'
                + '<input class="prf-input" type="number" id="prfBulkLevelNum" min="1" max="100" value="5"></div>'
                + '<div class="prf-field" style="justify-content:flex-end;">'
                + '<button type="submit" class="prf-btn prf-btn-cyan">🔓 Débloquer pour ' + api.esc(scopeLabel) + '</button></div>'
                + '</div>';
        } else if (state.bulkAction === 'set_adaptive_tier') {
            fieldsHtml = '<div class="prf-grid-3">'
                + '<div class="prf-field"><label for="prfBulkMat">Matière</label>'
                + '<select class="prf-select" id="prfBulkMat">'
                + subjects.map(function (s) {
                    return '<option value="' + api.esc(s.id) + '"' + (s.id === defaultMat ? ' selected' : '') + '>' + api.esc(s.name) + '</option>';
                }).join('')
                + '</select></div>'
                + '<div class="prf-field"><label for="prfBulkTier">Palier adaptatif</label>'
                + '<select class="prf-select" id="prfBulkTier">'
                + '<option value="remediation">🌱 Consolidation</option>'
                + '<option value="standard" selected>⚡ Standard</option>'
                + '<option value="approfondissement">🚀 Défi +</option>'
                + '</select></div>'
                + '<div class="prf-field" style="justify-content:flex-end;">'
                + '<button type="submit" class="prf-btn prf-btn-cyan">Appliquer à ' + api.esc(scopeLabel) + '</button></div>'
                + '</div>';
        } else if (state.bulkAction === 'encourage_bonus') {
            fieldsHtml = '<div class="prf-grid-4">'
                + '<div class="prf-field"><label for="prfBulkXp">Bonus XP (0–150)</label>'
                + '<input class="prf-input" type="number" id="prfBulkXp" min="0" max="150" value="40"></div>'
                + '<div class="prf-field"><label for="prfBulkCoins">Bonus Pièces (0–75)</label>'
                + '<input class="prf-input" type="number" id="prfBulkCoins" min="0" max="75" value="15"></div>'
                + '<div class="prf-field"><label for="prfBulkMotif">Motif</label>'
                + '<input class="prf-input" id="prfBulkMotif" maxlength="140" value="Bravo pour votre travail en séance !"></div>'
                + '<div class="prf-field" style="justify-content:flex-end;">'
                + '<button type="submit" class="prf-btn prf-btn-ok">🎁 Accorder à ' + api.esc(scopeLabel) + '</button></div>'
                + '</div>';
        } else if (state.bulkAction === 'transfer') {
            fieldsHtml = otherClasses.length === 0
                ? '<div class="prf-note">Créez au moins une autre classe active pour déplacer ou copier des élèves vers un autre groupe.</div>'
                : '<div class="prf-grid-3">'
                  + '<div class="prf-field"><label for="prfBulkTargetCls">Classe de destination</label>'
                  + '<select class="prf-select" id="prfBulkTargetCls">'
                  + otherClasses.map(function (c) {
                      return '<option value="' + Number(c.id) + '">' + api.esc(c.nom) + ' (' + api.esc(api.levelLabel(c.niveau_defaut)) + ')</option>';
                  }).join('')
                  + '</select></div>'
                  + '<div class="prf-field"><label for="prfBulkTransferMode">Opération</label>'
                  + '<select class="prf-select" id="prfBulkTransferMode">'
                  + '<option value="move">↪ Déplacer (retirer de cette classe)</option>'
                  + '<option value="copy">📑 Copier (garder dans les deux classes)</option>'
                  + '</select></div>'
                  + '<div class="prf-field" style="justify-content:flex-end;">'
                  + '<button type="submit" class="prf-btn prf-btn-cyan" ' + (sel.length === 0 ? 'disabled title="Cochez au moins un élève"' : '') + '>Appliquer (' + sel.length + ' élève(s))</button></div>'
                  + '</div>';
        }

        return '<div class="prf-card prf-card-gold" style="margin-bottom:14px; padding:14px 16px;">'
            + '<div class="prf-toolbar" style="margin-bottom:10px;">'
            + '<strong style="color:var(--gold-soft);">⚡ Actions groupées — ' + api.esc(scopeLabel) + '</strong>'
            + '<div style="display:flex; gap:6px; flex-wrap:wrap; margin-left:auto;">'
            + '<button type="button" class="prf-subtab' + (state.bulkAction === 'unlock_level' ? ' is-active' : '') + '" data-bulk-act="unlock_level">🔓 Débloquer niveaux</button>'
            + '<button type="button" class="prf-subtab' + (state.bulkAction === 'set_adaptive_tier' ? ' is-active' : '') + '" data-bulk-act="set_adaptive_tier">🌱 Palier adaptatif</button>'
            + '<button type="button" class="prf-subtab' + (state.bulkAction === 'encourage_bonus' ? ' is-active' : '') + '" data-bulk-act="encourage_bonus">🎁 Bonus collectif</button>'
            + '<button type="button" class="prf-subtab' + (state.bulkAction === 'transfer' ? ' is-active' : '') + '" data-bulk-act="transfer">↪ Transférer / Copier</button>'
            + '<button type="button" class="prf-btn prf-btn-ghost prf-btn-sm" id="prfBulkClose">✕</button>'
            + '</div></div>'
            + '<form id="prfBulkForm">' + fieldsHtml + '</form>'
            + '</div>';
    }

    /** V-04 : invitations par e-mail en attente — pseudo et statut uniquement, aucune donnée de l'élève. */
    function renderInvitations(d) {
        const invitations = Array.isArray(d.invitations) ? d.invitations : [];
        if (!invitations.length) return '';
        return '<div class="prf-note" style="margin-top:12px;">'
            + '<b>✉️ Invitations envoyées, en attente d\'acceptation (' + invitations.length + ') :</b> '
            + invitations.map(function (inv) {
                return '<span style="display:inline-flex; align-items:center; gap:4px; margin:2px 8px 2px 0;">'
                    + api.esc(inv.username) + ' <small class="prf-hint">(invitation envoyée)</small>'
                    + '<button type="button" class="prf-btn prf-btn-ghost prf-btn-sm" data-cd-inv-cancel="' + Number(inv.id) + '" title="Annuler l\'invitation">✕</button>'
                    + '</span>';
            }).join('')
            + '<br><small class="prf-hint">L\'élève accepte ou refuse depuis son tableau de bord. Avant son accord, vous n\'avez accès à aucune de ses données.</small>'
            + '</div>';
    }

    function renderStudentsTab(d, cls) {
        const members = Array.isArray(d.members) ? d.members : [];
        const q = state.search.trim().toLowerCase();
        const filtered = members.filter(function (m) {
            if (state.statusFilter === 'struggling' && m.status !== 'struggling') return false;
            if (state.statusFilter === 'attention' && m.status === 'ok') return false;
            if (!q) return true;
            return (m.username + ' ' + m.email + ' ' + (m.niveau || '')).toLowerCase().includes(q);
        });
        const selCount = selectedIdList().length;

        return '<div class="prf-toolbar">'
            + '<div style="display:flex; gap:6px; flex-wrap:wrap; align-items:center;">'
            + '<button type="button" class="prf-subtab' + (state.statusFilter === 'all' ? ' is-active' : '') + '" data-cd-filt="all">Tous (' + members.length + ')</button>'
            + '<button type="button" class="prf-subtab' + (state.statusFilter === 'attention' ? ' is-active' : '') + '" data-cd-filt="attention">À suivre / aider</button>'
            + '<button type="button" class="prf-subtab' + (state.statusFilter === 'struggling' ? ' is-active' : '') + '" data-cd-filt="struggling">En difficulté</button>'
            + (members.length > 0
                ? '<button type="button" class="prf-btn prf-btn-sm ' + (state.bulkOpen ? '' : 'prf-btn-ghost') + '" id="prfToggleBulkBtn">⚡ Actions groupées' + (selCount > 0 ? ' (' + selCount + ')' : '') + '</button>'
                : '')
            + '</div>'
            + '<div class="prf-right" style="min-width:230px;">'
            + '<input ' + api.searchAttrs('prfCdSearch', '🔍 Rechercher un élève…', state.search) + '>'
            + '</div></div>'

            + renderBulkPanel(cls, members)

            + (members.length === 0
                ? '<div class="prf-note">Aucun élève inscrit pour le moment. Partagez le code <b>' + api.esc(cls.code_invitation) + '</b> ou ajoutez des élèves ci-dessous.</div>'
                : (filtered.length === 0
                    ? '<div class="prf-note">Aucun élève ne correspond à ce filtre.</div>'
                    : '<div style="display:flex; gap:8px; align-items:center; flex-wrap:wrap; margin-bottom:8px; font-size:0.84rem;" class="prf-hint">'
                      + '<span>Sélection : <b>' + selCount + '</b></span>'
                      + '<button type="button" class="prf-btn prf-btn-ghost prf-btn-sm" id="prfSelAllBtn">Tout cocher</button>'
                      + '<button type="button" class="prf-btn prf-btn-ghost prf-btn-sm" id="prfSelStrugglingBtn">En difficulté</button>'
                      + (selCount > 0 ? '<button type="button" class="prf-btn prf-btn-ghost prf-btn-sm" id="prfSelClearBtn">Effacer</button>' : '')
                      + '</div>'
                      + '<div class="prf-table-wrap"><table class="prf-table">'
                      + '<thead><tr><th style="width:32px;"></th><th>Élève</th><th>Niveau / Filière</th><th>Progression</th><th>Moy. ★</th><th>XP / Série</th><th>Dernière cnx</th><th>Suivi</th><th>Actions</th></tr></thead><tbody>'
                      + filtered.map(function (m) {
                          const mid = Number(m.id);
                          const isChecked = Boolean(state.selectedIds[mid]);
                          const isEleve = m.isStudent !== false;
                          return '<tr class="' + (isEleve ? 'prf-row-click' : '') + '"' + (isEleve ? (' data-cd-student="' + mid + '"') : '') + '>'
                              + '<td data-cd-no-open><input type="checkbox" class="prf-stu-chk" data-chk-stu="' + mid + '"' + (isChecked ? ' checked' : '') + ' aria-label="Sélectionner ' + api.esc(m.username) + '"></td>'
                              + '<td><b>' + api.esc(m.username) + '</b>' + (!isEleve ? ' <span class="prf-pill attention">🧪 ' + api.esc(m.role || 'staff') + '</span>' : '') + '<br><small class="prf-hint">' + api.esc(m.email) + '</small></td>'
                              + '<td>' + api.esc(api.levelLabel(m.niveau)) + (m.filiere ? '<br><small class="prf-hint">' + api.esc(api.filiereLabel(m.filiere)) + '</small>' : '') + '</td>'
                              + '<td><b>' + api.esc(m.completedLevels) + '</b> niv.<br><small class="prf-hint">' + api.esc(m.perfectLevels) + ' parfait(s) 3★</small></td>'
                              + '<td><b>' + (m.completedLevels > 0 ? (api.esc(m.avgStars) + ' ★') : '—') + '</b></td>'
                              + '<td>' + api.esc(m.xp) + ' XP' + (m.streak > 0 ? '<br><small class="prf-hint">🔥 ' + api.esc(m.streak) + ' j</small>' : '') + '</td>'
                              + '<td><small>' + api.esc(api.fmtDate(m.lastLogin)) + '</small></td>'
                              + '<td>' + api.statusBadgeHtml(m.status, m.reasons) + '</td>'
                              + '<td style="white-space:nowrap;">'
                              + (isEleve
                                  ? '<button type="button" class="prf-btn prf-btn-cyan prf-btn-sm" data-cd-open-stu="' + mid + '" title="Voir la progression détaillée de l\'élève">📊 Progression</button> '
                                    + '<button type="button" class="prf-btn prf-btn-sm" data-cd-help-stu="' + mid + '" title="Aider cet élève">🤝</button> '
                                  : '')
                              + '<button type="button" class="prf-btn prf-btn-danger prf-btn-sm" data-cd-rm-stu="' + mid + '" title="Retirer de la classe">✕ Retirer</button>'
                              + '</td></tr>';
                      }).join('')
                      + '</tbody></table></div>'))

            + renderInvitations(d)

            + '<form id="prfAddStudentForm" class="prf-toolbar" style="margin-top:14px; padding-top:12px; border-top:1px solid var(--border);">'
            + '<strong style="font-size:0.92rem;" title="L\'élève reçoit une invitation qu\'il doit accepter">➕ Inviter un élève existant (par e-mail) :</strong>'
            + '<input class="prf-input" type="email" id="prfAddStuEmail" placeholder="email.eleve@exemple.fr" style="max-width:250px;" required>'
            + '<label class="prf-hint" style="display:inline-flex; align-items:center; gap:5px; cursor:pointer;" title="Optionnel : laisse intact le niveau personnel de l\'élève si décoché">'
            + '<input type="checkbox" id="prfAddStuAlign"> Aligner niveau/filière</label>'
            + '<button type="submit" class="prf-btn prf-btn-ok prf-btn-sm">+ Ajouter</button>'
            + '<div class="prf-right" style="display:flex; gap:6px; flex-wrap:wrap;">'
            + '<button type="button" class="prf-btn prf-btn-cyan prf-btn-sm" id="prfToggleCreateStuBtn">' + (state.createStuOpen ? '✕ Fermer création' : '👤 + Créer un compte élève') + '</button>'
            + '<button type="button" class="prf-btn prf-btn-ghost prf-btn-sm" id="prfToggleBatchBtn">' + (state.batchOpen ? '✕ Fermer import lot' : '📥 Import par lot') + '</button>'
            + '</div>'
            + '</form>'

            + (state.createStuOpen
                ? '<form id="prfCreateStudentForm" class="prf-card prf-card-gold" style="margin-top:10px; padding:14px;">'
                  + '<h4 style="color:var(--gold-soft); margin-bottom:4px;">👤 Créer un compte élève directement dans « ' + api.esc(cls.nom) + ' »</h4>'
                  + '<p class="prf-hint" style="margin-bottom:10px;">Sans passer par un administrateur : créez un compte élève prêt à l\'emploi avec un mot de passe temporaire (l\'élève devra le changer à sa première connexion). Laissez l\'e-mail vide pour générer un identifiant de connexion : vous n\'avez pas besoin de l\'adresse personnelle de l\'élève.</p>'
                  + '<div class="prf-grid-3">'
                  + '<div class="prf-field"><label for="prfNewStuName">Prénom / Pseudo *</label>'
                  + '<input class="prf-input" id="prfNewStuName" maxlength="100" required placeholder="Ex. Lucas Martin"></div>'
                  + '<div class="prf-field"><label for="prfNewStuEmail">Adresse e-mail (facultatif)</label>'
                  + '<input class="prf-input" type="email" id="prfNewStuEmail" maxlength="191" placeholder="Vide = identifiant généré"></div>'
                  + '<div class="prf-field" style="justify-content:flex-end;">'
                  + '<button type="submit" class="prf-btn prf-btn-ok">✨ Créer et inscrire</button></div>'
                  + '</div>'
                  + (state.createdCreds
                      ? '<div class="prf-note ok" style="margin-top:10px;">'
                        + '<div><b>Compte créé et inscrit dans la classe ✔</b> (affiché une seule fois) :</div>'
                        + '<div style="margin:6px 0; font-family:ui-monospace,Consolas,monospace;">'
                        + 'Élève : <b>' + api.esc(state.createdCreds.username) + '</b> · '
                        + 'Identifiant (e-mail) : <b>' + api.esc(state.createdCreds.email) + '</b> · '
                        + 'Mot de passe temporaire : <b style="color:var(--gold-soft); font-size:1.1rem;">' + api.esc(state.createdCreds.tempPassword) + '</b>'
                        + '</div>'
                        + '<button type="button" class="prf-btn prf-btn-sm" id="prfCopyCreatedCreds">📋 Copier les identifiants</button>'
                        + '</div>'
                      : '')
                  + '</form>'
                : '')

            + (state.batchOpen
                ? '<form id="prfBatchAddForm" class="prf-card" style="margin-top:10px; padding:14px; background:rgba(8,13,32,0.75);">'
                  + '<h4 style="color:var(--cyan); margin-bottom:4px;">📥 Ajouter plusieurs élèves en une fois</h4>'
                  + '<p class="prf-hint" style="margin-bottom:8px;">Collez une liste d\'adresses e-mail (une par ligne, ou séparées par virgules / points-virgules, max 60). Chaque élève existant reçoit une invitation à accepter depuis son tableau de bord (selon le réglage de l\'administrateur) ; vous ne voyez ses données qu\'après son accord.</p>'
                  + '<textarea class="prf-textarea" id="prfBatchEmails" placeholder="eleve1@ecole.fr\neleve2@ecole.fr\neleve3@ecole.fr"></textarea>'
                  + '<div class="prf-toolbar" style="margin-top:8px; margin-bottom:0;">'
                  + '<label class="prf-hint" style="display:inline-flex; align-items:center; gap:5px; cursor:pointer;">'
                  + '<input type="checkbox" id="prfBatchAlign"> Aligner leur niveau/filière sur la classe</label>'
                  + '<button type="submit" class="prf-btn prf-btn-ok prf-btn-sm prf-right">📥 Lancer l\'import</button>'
                  + '</div>'
                  + (state.batchResult
                      ? '<div class="prf-note ' + (state.batchResult.notFound.length ? 'warn' : 'ok') + '" style="margin-top:10px;">'
                        + '<b>Résultat :</b> ' + api.esc(state.batchResult.addedCount) + ' ajouté(s), '
                        + (state.batchResult.invitedCount ? api.esc(state.batchResult.invitedCount) + ' invitation(s) envoyée(s), ' : '')
                        + api.esc(state.batchResult.already.length) + ' déjà inscrit(s)'
                        + (state.batchResult.notFound.length
                            ? ', ' + api.esc(state.batchResult.notFound.length) + ' introuvable(s) (' + api.esc(state.batchResult.notFound.slice(0, 8).join(', ')) + (state.batchResult.notFound.length > 8 ? '…' : '') + ')'
                            : '')
                        + '</div>'
                      : '')
                  + '</form>'
                : '');
    }

    function renderMatrixTab(d) {
        const members = Array.isArray(d.members) ? d.members : [];
        const subjects = Array.isArray(d.subjects) ? d.subjects : [];
        const matrix = (d.matrix && typeof d.matrix === 'object') ? d.matrix : {};

        if (!members.length) {
            return '<div class="prf-note">Ajoutez d\'abord des élèves à la classe pour visualiser la matrice de maîtrise.</div>';
        }
        if (!subjects.length) {
            return '<div class="prf-note">Aucun niveau n\'a encore été complété par les élèves de cette classe.</div>';
        }

        return '<p class="prf-hint" style="margin-bottom:10px;">Chaque case indique le <b>nombre de niveaux validés</b> et la <b>moyenne d\'étoiles</b> : <span class="prf-pill ok">≥ 2,4 ★ Maîtrisé</span> <span class="prf-pill attention">1,8 – 2,3 ★ En cours</span> <span class="prf-pill struggling">&lt; 1,8 ★ À consolider</span>. Cliquez sur une ligne pour ouvrir la fiche élève.</p>'
            + '<div class="prf-table-wrap"><table class="prf-table">'
            + '<thead><tr><th>Élève</th>'
            + subjects.map(function (s) {
                return '<th style="text-align:center;">' + (s.isMain ? '⭐ ' : '') + api.esc(api.subjectLabel(s.matiere))
                    + '<br><small style="font-weight:400; text-transform:none; color:var(--muted);">' + api.esc(s.avgStars || '—') + ' ★</small></th>';
            }).join('')
            + '</tr></thead><tbody>'
            + members.map(function (m) {
                const row = matrix[m.id] || {};
                return '<tr class="prf-row-click" data-cd-student="' + Number(m.id) + '">'
                    + '<td><b>' + api.esc(m.username) + '</b></td>'
                    + subjects.map(function (s) {
                        const cell = row[s.matiere];
                        if (!cell || !cell.completed) {
                            return '<td style="text-align:center;"><span class="prf-mcell is-empty">—</span></td>';
                        }
                        const avg = Number(cell.avgStars || 0);
                        const tone = avg >= 2.4 ? 'is-high' : (avg >= 1.8 ? 'is-mid' : 'is-low');
                        return '<td style="text-align:center;"><span class="prf-mcell ' + tone + '">'
                            + '<b>' + api.esc(cell.completed) + ' niv.</b>'
                            + '<span>' + api.esc(avg) + ' ★</span>'
                            + '</span></td>';
                    }).join('')
                    + '</tr>';
            }).join('')
            + '</tbody></table></div>';
    }

    function renderHardQuestionsTab(d) {
        const list = Array.isArray(d.hardQuestions) ? d.hardQuestions : [];
        if (!list.length) {
            return '<div class="prf-note">Pas encore assez de réponses enregistrées pour identifier des questions bloquantes (minimum 2 tentatives sur une même question de la banque SQL).</div>';
        }
        return '<p class="prf-hint" style="margin-bottom:10px;">Questions de la banque SQL ayant le plus faible taux de réussite parmi les élèves de cette classe — idéal pour cibler un rappel en début de cours.</p>'
            + '<div class="prf-table-wrap"><table class="prf-table">'
            + '<thead><tr><th>Matière / Chapitre</th><th>Énoncé</th><th>Tentatives</th><th>Taux réussite</th></tr></thead><tbody>'
            + list.map(function (q) {
                const rate = Number(q.taux_reussite || 0);
                const pillTone = rate < 45 ? 'struggling' : (rate < 70 ? 'attention' : 'ok');
                return '<tr>'
                    + '<td><b>' + api.esc(api.subjectLabel(q.matiere)) + '</b><br><small class="prf-hint">' + api.esc(api.levelLabel(q.level)) + (q.chapitre ? ' · ' + api.esc(q.chapitre) : '') + '</small></td>'
                    + '<td style="max-width:440px;">' + api.esc(q.enonce) + '</td>'
                    + '<td>' + api.esc(q.tentatives) + '</td>'
                    + '<td><span class="prf-pill ' + pillTone + '">' + api.esc(rate) + ' %</span></td>'
                    + '</tr>';
            }).join('')
            + '</tbody></table></div>';
    }

    function renderActivityTab(d, cls) {
        const members = Array.isArray(d.members) ? d.members : [];
        const asgns = Array.isArray(state.classAssignments) ? state.classAssignments : [];
        const topXp = members.slice().sort(function (a, b) { return (b.xp || 0) - (a.xp || 0); }).slice(0, 5);
        const topStars = members.slice().sort(function (a, b) { return (b.totalStars || 0) - (a.totalStars || 0); }).slice(0, 5);
        const medals = ['🥇', '🥈', '🥉', '4.', '5.'];

        return '<div class="prf-grid-2">'
            + '<div class="prf-card" style="padding:14px;">'
            + '<h4 style="color:var(--gold-soft); margin-bottom:10px;">🏆 Dynamique de classe (Top XP &amp; Étoiles)</h4>'
            + (members.length === 0
                ? '<div class="prf-note">Aucun élève inscrit pour le moment.</div>'
                : '<div class="prf-grid-2" style="gap:10px;">'
                  + '<div><div class="prf-hint" style="margin-bottom:6px;"><b>Top XP</b></div>'
                  + topXp.map(function (m, i) {
                      return '<div style="display:flex; justify-content:space-between; padding:5px 0; border-bottom:1px solid var(--border); font-size:0.92rem; cursor:pointer;" data-cd-student="' + Number(m.id) + '">'
                          + '<span>' + medals[i] + ' <b>' + api.esc(m.username) + '</b></span>'
                          + '<span style="color:var(--gold-soft);">' + api.esc(m.xp) + ' XP</span></div>';
                  }).join('')
                  + '</div>'
                  + '<div><div class="prf-hint" style="margin-bottom:6px;"><b>Top Étoiles ★</b></div>'
                  + topStars.map(function (m, i) {
                      return '<div style="display:flex; justify-content:space-between; padding:5px 0; border-bottom:1px solid var(--border); font-size:0.92rem; cursor:pointer;" data-cd-student="' + Number(m.id) + '">'
                          + '<span>' + medals[i] + ' <b>' + api.esc(m.username) + '</b></span>'
                          + '<span style="color:var(--cyan);">' + api.esc(m.totalStars) + ' ★</span></div>';
                  }).join('')
                  + '</div></div>')
            + '</div>'

            + '<div class="prf-card" style="padding:14px;">'
            + '<div class="prf-toolbar" style="margin-bottom:8px;">'
            + '<h4 style="color:var(--cyan); margin:0;">🎯 Missions actives (' + asgns.length + ')</h4>'
            + '<button type="button" class="prf-btn prf-btn-cyan prf-btn-sm prf-right" id="prfCdNewAsgnBtn">+ Nouvelle mission</button>'
            + '</div>'
            + (asgns.length === 0
                ? '<div class="prf-note">Aucune mission active pour cette classe. Créez-en une pour guider vos élèves !</div>'
                : '<div style="display:flex; flex-direction:column; gap:9px;">'
                  + asgns.slice(0, 6).map(function (a) {
                      const st = a.stats || {};
                      const pct = Number(st.completionPct || 0);
                      return '<div style="padding:10px; border-radius:10px; background:rgba(8,13,32,0.7); border:1px solid var(--border);">'
                          + '<div style="display:flex; justify-content:space-between; gap:8px; margin-bottom:4px;">'
                          + '<strong>' + api.esc(a.titre) + '</strong>'
                          + '<span class="prf-pill ' + (pct >= 80 ? 'ok' : 'attention') + '">' + api.esc(st.completedCount || 0) + '/' + api.esc(st.totalTargets || 0) + '</span>'
                          + '</div>'
                          + '<div class="prf-hint" style="font-size:0.82rem; margin-bottom:5px;">📚 ' + api.esc(a.matiereNom)
                          + (a.dateEcheance ? (' · ⏰ ' + api.esc(api.fmtDate(a.dateEcheance))) : '') + '</div>'
                          + '<div class="prf-prog-track"><div class="prf-prog-fill" style="width:' + pct + '%"></div></div>'
                          + '</div>';
                  }).join('')
                  + '</div>')
            + '</div></div>';
    }

    function render() {
        if (state.loading && !state.data) {
            return '<div class="prf-card"><div class="prf-note">Chargement du suivi de la classe…</div></div>';
        }
        if (state.error) {
            return '<div class="prf-card">'
                + '<button type="button" class="prf-btn prf-btn-ghost prf-btn-sm" data-on-click="PROF.go(\'classes\')">← Retour aux classes</button>'
                + '<div class="prf-note warn" style="margin-top:12px;">⚠️ ' + api.esc(state.error) + '</div></div>';
        }
        if (!state.data || !state.data.classe) {
            return '<div class="prf-card"><div class="prf-note">Sélectionnez une classe.</div></div>';
        }

        const d = state.data;
        const cls = d.classe;
        const k = d.kpis || {};
        const levels = api.getLevels();

        let subBody = '';
        if (state.subTab === 'matrix') subBody = renderMatrixTab(d);
        else if (state.subTab === 'hard_questions') subBody = renderHardQuestionsTab(d);
        else if (state.subTab === 'activity') subBody = renderActivityTab(d, cls);
        else subBody = renderStudentsTab(d, cls);

        return '<div class="prf-card">'
            + '<div class="prf-toolbar">'
            + '<button type="button" class="prf-btn prf-btn-ghost prf-btn-sm" data-on-click="PROF.go(\'classes\')">← Mes classes</button>'
            + '<div><h2 style="margin:0;">🏫 ' + api.esc(cls.nom) + '</h2>'
            + '<div class="prf-hint">' + api.esc(api.levelLabel(cls.niveau_defaut))
            + (cls.filiere_defaut ? ' · ' + api.esc(api.filiereLabel(cls.filiere_defaut)) : '')
            + (cls.matiere_principale ? ' · <b>' + api.esc(api.subjectLabel(cls.matiere_principale)) + '</b>' : '')
            + (cls.annee_scolaire ? ' · ' + api.esc(cls.annee_scolaire) : '')
            + '</div></div>'
            + '<div class="prf-right" style="display:flex; gap:6px; flex-wrap:wrap; align-items:center;">'
            + '<span class="prf-code-box">' + api.esc(cls.code_invitation) + '</span>'
            + (!cls.archivee ? '<button type="button" class="prf-btn prf-btn-cyan prf-btn-sm" id="prfCdProjectBtn">📽 Projeter</button>' : '')
            + (!cls.archivee ? '<button type="button" class="prf-btn prf-btn-sm" id="prfCdQuickMissionBtn">🎯 + Mission</button>' : '')
            + (!cls.archivee ? '<button type="button" class="prf-btn prf-btn-ghost prf-btn-sm" id="prfCdQuickMsgBtn">💬 + Annonce</button>' : '')
            + '<button type="button" class="prf-btn prf-btn-ghost prf-btn-sm" id="prfCdEditBtn" title="Modifier la classe">✏️</button>'
            + '<button type="button" class="prf-btn prf-btn-ghost prf-btn-sm" id="prfCdCsvBtn">⬇ CSV</button>'
            + '<button type="button" class="prf-btn prf-btn-ghost prf-btn-sm" id="prfCdRefreshBtn" title="Actualiser">↻</button>'
            + '</div></div>'

            + '<div class="prf-kpis" style="margin-top:10px;">'
            + '<div class="prf-kpi"><b>' + api.esc(k.totalStudents ?? 0) + '</b><span>Élèves inscrits</span></div>'
            + '<div class="prf-kpi is-ok"><b>' + api.esc(k.active7d ?? 0) + '</b><span>Actifs (7 jours)</span></div>'
            + '<div class="prf-kpi"><b>' + api.esc(k.avgXp ?? 0) + '</b><span>XP moyen</span></div>'
            + '<div class="prf-kpi"><b>' + api.esc(k.totalCompleted ?? 0) + '</b><span>Niveaux réussis</span></div>'
            + '<div class="prf-kpi"><b>' + (k.avgStars ? (api.esc(k.avgStars) + ' ★') : '—') + '</b><span>Moyenne ★</span></div>'
            + '<div class="prf-kpi ' + ((k.strugglingCount || 0) > 0 ? 'is-alert' : '') + '"><b>' + api.esc(k.strugglingCount ?? 0) + '</b><span>En difficulté</span></div>'
            + '</div>'

            + '<div class="prf-toolbar" style="margin-top:14px; padding-top:12px; border-top:1px solid var(--border);">'
            + '<span class="prf-hint">🎓 Fin d\'année scolaire :</span>'
            + '<select class="prf-select" id="prfCdPromoteTo" style="width:auto; min-width:190px;">'
            + levels.map(function (l) {
                return '<option value="' + api.esc(l.id) + '"' + (cls.niveau_defaut === l.id ? ' selected' : '') + '>Promouvoir vers : ' + api.esc(l.label || l.id) + '</option>';
            }).join('')
            + '</select>'
            + '<button type="button" class="prf-btn prf-btn-ghost prf-btn-sm" id="prfCdPromoteBtn">Promouvoir toute la classe</button>'
            + '</div>'
            + '</div>'

            + '<div class="prf-card">'
            + '<div class="prf-subtabs">'
            + '<button type="button" class="prf-subtab' + (state.subTab === 'students' ? ' is-active' : '') + '" data-cd-tab="students">👥 Élèves &amp; Alertes (' + (d.members ? d.members.length : 0) + ')</button>'
            + '<button type="button" class="prf-subtab' + (state.subTab === 'matrix' ? ' is-active' : '') + '" data-cd-tab="matrix">🧩 Matrice Élèves × Matières</button>'
            + '<button type="button" class="prf-subtab' + (state.subTab === 'hard_questions' ? ' is-active' : '') + '" data-cd-tab="hard_questions">🔥 Questions ratées (' + (d.hardQuestions ? d.hardQuestions.length : 0) + ')</button>'
            + '<button type="button" class="prf-subtab' + (state.subTab === 'activity' ? ' is-active' : '') + '" data-cd-tab="activity">🏆 Classement &amp; Missions (' + state.classAssignments.length + ')</button>'
            + '</div>'
            + subBody
            + '</div>';
    }

    function bind() {
        const root = document.getElementById('prfContent');
        if (!root || !state.data) return;

        const projBtn = document.getElementById('prfCdProjectBtn');
        if (projBtn && window.EduProfClassesView) {
            projBtn.addEventListener('click', function () {
                window.EduProfClassesView.showProjectionModal(state.data.classe);
            });
        }

        const quickMissionBtn = document.getElementById('prfCdQuickMissionBtn');
        if (quickMissionBtn) {
            quickMissionBtn.addEventListener('click', function () {
                if (window.PROF) window.PROF.go('assignments', { openCreate: true, classeId: state.classeId });
            });
        }

        const newAsgnBtn = document.getElementById('prfCdNewAsgnBtn');
        if (newAsgnBtn) {
            newAsgnBtn.addEventListener('click', function () {
                if (window.PROF) window.PROF.go('assignments', { openCreate: true, classeId: state.classeId });
            });
        }

        const quickMsgBtn = document.getElementById('prfCdQuickMsgBtn');
        if (quickMsgBtn) {
            quickMsgBtn.addEventListener('click', function () {
                if (window.PROF) window.PROF.go('messages', { openCompose: true, classeId: state.classeId });
            });
        }

        const editBtn = document.getElementById('prfCdEditBtn');
        if (editBtn && window.EduProfClassesView) {
            editBtn.addEventListener('click', function () {
                const cls = state.data && state.data.classe;
                if (cls && window.PROF) {
                    window.PROF.go('classes');
                    window.EduProfClassesView.openForm(cls);
                }
            });
        }

        const refBtn = document.getElementById('prfCdRefreshBtn');
        if (refBtn) refBtn.addEventListener('click', function () { load(state.classeId); });

        const csvBtn = document.getElementById('prfCdCsvBtn');
        if (csvBtn) {
            csvBtn.addEventListener('click', async function () {
                try {
                    const res = await api.post('teacher.php', { action: 'export_class_csv', classeId: state.classeId });
                    api.downloadText(res.filename, res.csv, 'text/csv;charset=utf-8');
                    api.toast('Export CSV téléchargé (' + (res.count || 0) + ' élèves) ✔', 'ok');
                } catch (err) {
                    api.toast((err && err.message) || 'Export CSV impossible.', 'err');
                }
            });
        }

        const promBtn = document.getElementById('prfCdPromoteBtn');
        if (promBtn) {
            promBtn.addEventListener('click', async function () {
                const toNiveau = (document.getElementById('prfCdPromoteTo') || {}).value || '';
                if (!toNiveau) return;
                if (!confirm('Passer tous les élèves de cette classe au niveau « ' + api.levelLabel(toNiveau) + ' » ?')) return;
                try {
                    const res = await api.post('members.php', { action: 'promote_batch', classeId: state.classeId, toNiveau: toNiveau });
                    api.toast((res.promoted || 0) + ' élève(s) promu(s) vers ' + api.levelLabel(toNiveau) + ' ✔', 'ok');
                    await load(state.classeId);
                } catch (err) {
                    api.toast((err && err.message) || 'Promotion impossible.', 'err');
                }
            });
        }

        root.querySelectorAll('[data-cd-tab]').forEach(function (b) {
            b.addEventListener('click', function () {
                state.subTab = b.getAttribute('data-cd-tab');
                window.PROF.rerender();
            });
        });

        root.querySelectorAll('[data-cd-filt]').forEach(function (b) {
            b.addEventListener('click', function () {
                state.statusFilter = b.getAttribute('data-cd-filt');
                window.PROF.rerender();
            });
        });

        const searchEl = document.getElementById('prfCdSearch');
        if (searchEl) {
            searchEl.addEventListener('input', function () {
                state.search = searchEl.value;
                window.PROF.rerender();
                const again = document.getElementById('prfCdSearch');
                if (again) {
                    again.focus();
                    again.setSelectionRange(again.value.length, again.value.length);
                }
            });
        }

        // Sélection multiple & actions groupées
        const toggleBulkBtn = document.getElementById('prfToggleBulkBtn');
        if (toggleBulkBtn) {
            toggleBulkBtn.addEventListener('click', function () {
                state.bulkOpen = !state.bulkOpen;
                window.PROF.rerender();
            });
        }
        const bulkClose = document.getElementById('prfBulkClose');
        if (bulkClose) {
            bulkClose.addEventListener('click', function () {
                state.bulkOpen = false;
                window.PROF.rerender();
            });
        }
        root.querySelectorAll('[data-bulk-act]').forEach(function (b) {
            b.addEventListener('click', function () {
                state.bulkAction = b.getAttribute('data-bulk-act');
                window.PROF.rerender();
            });
        });
        root.querySelectorAll('[data-chk-stu]').forEach(function (chk) {
            chk.addEventListener('change', function () {
                const sid = Number(chk.getAttribute('data-chk-stu'));
                if (chk.checked) state.selectedIds[sid] = true;
                else delete state.selectedIds[sid];
                window.PROF.rerender();
            });
        });
        const selAllBtn = document.getElementById('prfSelAllBtn');
        if (selAllBtn) {
            selAllBtn.addEventListener('click', function () {
                ((state.data && state.data.members) || []).forEach(function (m) {
                    state.selectedIds[Number(m.id)] = true;
                });
                window.PROF.rerender();
            });
        }
        const selStrBtn = document.getElementById('prfSelStrugglingBtn');
        if (selStrBtn) {
            selStrBtn.addEventListener('click', function () {
                state.selectedIds = {};
                ((state.data && state.data.members) || []).forEach(function (m) {
                    if (m.status === 'struggling' || m.status === 'attention') {
                        state.selectedIds[Number(m.id)] = true;
                    }
                });
                window.PROF.rerender();
            });
        }
        const selClrBtn = document.getElementById('prfSelClearBtn');
        if (selClrBtn) {
            selClrBtn.addEventListener('click', function () {
                state.selectedIds = {};
                window.PROF.rerender();
            });
        }

        const bulkForm = document.getElementById('prfBulkForm');
        if (bulkForm) {
            bulkForm.addEventListener('submit', async function (e) {
                e.preventDefault();
                const sel = selectedIdList();
                try {
                    if (state.bulkAction === 'transfer') {
                        if (!sel.length) {
                            api.toast('Cochez au moins un élève à transférer.', 'err');
                            return;
                        }
                        const toClasseId = Number((document.getElementById('prfBulkTargetCls') || {}).value) || 0;
                        const mode = (document.getElementById('prfBulkTransferMode') || {}).value || 'move';
                        const res = await api.post('classes.php', {
                            action: 'transfer_member',
                            fromClasseId: state.classeId,
                            toClasseId: toClasseId,
                            joueurIds: sel,
                            mode: mode,
                        });
                        state.selectedIds = {};
                        api.toast((res.processed || 0) + ' élève(s) ' + (mode === 'move' ? 'déplacé(s)' : 'copié(s)') + ' ✔', 'ok');
                        await load(state.classeId);
                        await window.PROF.reloadOverview();
                        return;
                    }
                    const payload = {
                        action: 'class_bulk_help',
                        classeId: state.classeId,
                        helpType: state.bulkAction,
                        joueurIds: sel,
                    };
                    if (state.bulkAction === 'unlock_level') {
                        payload.matiere = (document.getElementById('prfBulkMat') || {}).value || '';
                        payload.niveauNum = Number((document.getElementById('prfBulkLevelNum') || {}).value) || 1;
                    } else if (state.bulkAction === 'set_adaptive_tier') {
                        payload.matiere = (document.getElementById('prfBulkMat') || {}).value || '';
                        payload.tier = (document.getElementById('prfBulkTier') || {}).value || 'standard';
                    } else if (state.bulkAction === 'encourage_bonus') {
                        payload.xpBonus = Number((document.getElementById('prfBulkXp') || {}).value) || 0;
                        payload.coinsBonus = Number((document.getElementById('prfBulkCoins') || {}).value) || 0;
                        payload.motif = String((document.getElementById('prfBulkMotif') || {}).value || '').trim();
                    }
                    const res = await api.post('teacher.php', payload);
                    api.toast('Action appliquée à ' + (res.affected || 0) + ' élève(s) ✔', 'ok');
                    await load(state.classeId);
                    await window.PROF.reloadOverview();
                } catch (err) {
                    api.toast((err && err.message) || 'Action groupée impossible.', 'err');
                }
            });
        }

        root.querySelectorAll('[data-cd-student]').forEach(function (row) {
            row.addEventListener('click', function (e) {
                // La case à cocher de sélection groupée n'ouvre pas la fiche élève
                if (e.target && e.target.closest && e.target.closest('[data-cd-no-open]')) return;
                window.PROF.openStudent(Number(row.getAttribute('data-cd-student')), 'progress', state.classeId);
            });
        });

        root.querySelectorAll('[data-cd-open-stu]').forEach(function (b) {
            b.addEventListener('click', function (e) {
                e.stopPropagation();
                window.PROF.openStudent(Number(b.getAttribute('data-cd-open-stu')), 'progress', state.classeId);
            });
        });

        root.querySelectorAll('[data-cd-help-stu]').forEach(function (b) {
            b.addEventListener('click', function (e) {
                e.stopPropagation();
                window.PROF.openStudent(Number(b.getAttribute('data-cd-help-stu')), 'help', state.classeId);
            });
        });

        root.querySelectorAll('[data-cd-rm-stu]').forEach(function (b) {
            b.addEventListener('click', async function (e) {
                e.stopPropagation();
                const jid = Number(b.getAttribute('data-cd-rm-stu'));
                if (!confirm('Retirer cet élève de la classe ? (Son compte et sa progression sont conservés.)')) return;
                try {
                    await api.post('classes.php', { action: 'remove_member', classeId: state.classeId, joueurId: jid });
                    delete state.selectedIds[jid];
                    api.toast('Élève retiré de la classe ✔', 'ok');
                    await load(state.classeId);
                    await window.PROF.reloadOverview();
                } catch (err) {
                    api.toast((err && err.message) || 'Retrait impossible.', 'err');
                }
            });
        });

        root.querySelectorAll('[data-cd-inv-cancel]').forEach(function (b) {
            b.addEventListener('click', async function (e) {
                e.stopPropagation();
                try {
                    await api.post('classes.php', { action: 'cancel_invitation', classeId: state.classeId, invitationId: Number(b.getAttribute('data-cd-inv-cancel')) });
                    api.toast('Invitation annulée ✔', 'ok');
                    await load(state.classeId);
                } catch (err) {
                    api.toast((err && err.message) || 'Annulation impossible.', 'err');
                }
            });
        });

        const addForm = document.getElementById('prfAddStudentForm');
        if (addForm) {
            addForm.addEventListener('submit', async function (e) {
                e.preventDefault();
                const email = String((document.getElementById('prfAddStuEmail') || {}).value || '').trim();
                const alignLevel = Boolean((document.getElementById('prfAddStuAlign') || {}).checked);
                if (!email) return;
                try {
                    const res = await api.post('classes.php', {
                        action: 'add_member',
                        classeId: state.classeId,
                        email: email,
                        alignLevel: alignLevel,
                    });
                    if (res.invited) {
                        api.toast('Invitation envoyée à ' + ((res.invitation && res.invitation.username) || email) + ' : l\'élève doit l\'accepter depuis son tableau de bord ✉️', 'ok');
                    } else {
                        api.toast((res.already ? 'Déjà inscrit : ' : 'Élève ajouté : ') + ((res.member && res.member.username) || email) + ' ✔', 'ok');
                    }
                    await load(state.classeId);
                    await window.PROF.reloadOverview();
                } catch (err) {
                    api.toast((err && err.message) || 'Ajout impossible.', 'err');
                }
            });
        }

        const toggleCreateStuBtn = document.getElementById('prfToggleCreateStuBtn');
        if (toggleCreateStuBtn) {
            toggleCreateStuBtn.addEventListener('click', function () {
                state.createStuOpen = !state.createStuOpen;
                window.PROF.rerender();
            });
        }

        const createStuForm = document.getElementById('prfCreateStudentForm');
        if (createStuForm) {
            createStuForm.addEventListener('submit', async function (e) {
                e.preventDefault();
                const username = String((document.getElementById('prfNewStuName') || {}).value || '').trim();
                const email = String((document.getElementById('prfNewStuEmail') || {}).value || '').trim();
                if (!username) return;
                try {
                    const res = await api.post('teacher.php', {
                        action: 'create_student',
                        classeId: state.classeId,
                        username: username,
                        email: email,
                    });
                    state.createdCreds = {
                        username: (res.student && res.student.username) || username,
                        email: (res.student && res.student.email) || email,
                        tempPassword: String(res.tempPassword || ''),
                    };
                    api.toast('Compte élève créé et inscrit ✔', 'ok');
                    await load(state.classeId);
                    await window.PROF.reloadOverview();
                } catch (err) {
                    api.toast((err && err.message) || 'Création impossible.', 'err');
                }
            });
        }

        const copyCredsBtn = document.getElementById('prfCopyCreatedCreds');
        if (copyCredsBtn && state.createdCreds) {
            copyCredsBtn.addEventListener('click', function () {
                const txt = 'EduQuest — ' + state.createdCreds.username
                    + ' | Email : ' + state.createdCreds.email
                    + ' | Mot de passe temporaire : ' + state.createdCreds.tempPassword;
                api.copyText(txt, 'Identifiants copiés ✔');
            });
        }

        const toggleBatchBtn = document.getElementById('prfToggleBatchBtn');
        if (toggleBatchBtn) {
            toggleBatchBtn.addEventListener('click', function () {
                state.batchOpen = !state.batchOpen;
                window.PROF.rerender();
            });
        }

        const batchForm = document.getElementById('prfBatchAddForm');
        if (batchForm) {
            batchForm.addEventListener('submit', async function (e) {
                e.preventDefault();
                const emails = String((document.getElementById('prfBatchEmails') || {}).value || '').trim();
                const alignLevel = Boolean((document.getElementById('prfBatchAlign') || {}).checked);
                if (!emails) {
                    api.toast('Collez au moins une adresse e-mail.', 'err');
                    return;
                }
                try {
                    const res = await api.post('classes.php', {
                        action: 'add_members_batch',
                        classeId: state.classeId,
                        emails: emails,
                        alignLevel: alignLevel,
                    });
                    state.batchResult = {
                        addedCount: Number(res.addedCount || 0),
                        invitedCount: Number(res.invitedCount || 0),
                        already: Array.isArray(res.already) ? res.already : [],
                        notFound: Array.isArray(res.notFound) ? res.notFound : [],
                    };
                    api.toast(Number(res.invitedCount || 0) > 0
                        ? (res.invitedCount + ' invitation(s) envoyée(s), ' + (res.addedCount || 0) + ' élève(s) ajouté(s) ✔')
                        : ((res.addedCount || 0) + ' élève(s) ajouté(s) à la classe ✔'), 'ok');
                    await load(state.classeId);
                    await window.PROF.reloadOverview();
                } catch (err) {
                    api.toast((err && err.message) || 'Import par lot impossible.', 'err');
                }
            });
        }
    }

    window.EduProfClassDetailView = {
        load: load,
        render: render,
        bind: bind,
        reloadCurrent: function () {
            if (state.classeId) return load(state.classeId);
        },
    };
})();
