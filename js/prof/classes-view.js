/* =============================================================================
   JS/PROF/CLASSES-VIEW.JS — EDUQUEST v3.3.0
   Gestion complète des classes de l'enseignant :
   - Cartes de classes actives & archivées avec recherche rapide
   - Création & édition (nom, niveau, filière, matière principale, année, note)
   - Modale de projection au tableau (code géant + QR Code SVG local + lien)
   - Régénération de code, archivage/réactivation et suppression
   ============================================================================= */
(function () {
    'use strict';

    const api = window.EduProfApi;
    const state = {
        showArchived: false,
        search: '',
        formOpen: false,
        editing: null, // null = création, objet classe = édition
        busy: false,
    };

    function closeModal() {
        const host = document.getElementById('prfModalHost');
        if (host) host.innerHTML = '';
    }

    function showProjectionModal(cls) {
        const host = document.getElementById('prfModalHost');
        if (!host || !cls) return;
        const joinUrl = api.buildJoinUrl(cls.code_invitation);
        const qrSvg = (window.EduQrSvg && window.EduQrSvg.toSvg) ? window.EduQrSvg.toSvg(joinUrl, 2) : '';

        host.innerHTML = '<div class="prf-modal-center" id="prfProjBackdrop">'
            + '<div class="prf-modal-card" style="text-align:center;">'
            + '<div style="display:flex; align-items:center; justify-content:space-between; margin-bottom:8px;">'
            + '<span class="prf-pill ok">🏫 Rejoindre la classe</span>'
            + '<button type="button" class="prf-btn prf-btn-ghost prf-btn-sm" id="prfProjClose">✕ Fermer</button>'
            + '</div>'
            + '<h2 style="font-family:\'Cinzel\',serif; color:var(--gold-soft); font-size:1.6rem;">' + api.esc(cls.nom) + '</h2>'
            + '<p class="prf-hint">'
            + api.esc(api.levelLabel(cls.niveau_defaut))
            + (cls.filiere_defaut ? ' · ' + api.esc(api.filiereLabel(cls.filiere_defaut)) : '')
            + (cls.matiere_principale ? ' · ' + api.esc(api.subjectLabel(cls.matiere_principale)) : '')
            + '</p>'
            + '<div class="prf-project-code">' + api.esc(cls.code_invitation) + '</div>'
            + (qrSvg ? '<div class="prf-qr-wrap"><div class="prf-qr-box">' + qrSvg + '</div></div>' : '')
            + '<p class="prf-hint" style="margin-bottom:12px;">Scannez le QR Code ou saisissez ce code dans votre compte EduQuest.<br>'
            + '<code style="color:var(--cyan); word-break:break-all;">' + api.esc(joinUrl) + '</code></p>'
            + '<div style="display:flex; justify-content:center; gap:8px; flex-wrap:wrap;" class="prf-no-print">'
            + '<button type="button" class="prf-btn" id="prfProjCopyCode">📋 Copier le code</button>'
            + '<button type="button" class="prf-btn prf-btn-cyan" id="prfProjCopyUrl">🔗 Copier le lien direct</button>'
            + '<button type="button" class="prf-btn prf-btn-ghost" id="prfProjPrint">🖨 Imprimer</button>'
            + '</div>'
            + '</div></div>';

        const bd = document.getElementById('prfProjBackdrop');
        if (bd) bd.addEventListener('click', function (e) { if (e.target === bd) closeModal(); });
        const cl = document.getElementById('prfProjClose');
        if (cl) cl.addEventListener('click', closeModal);
        const cc = document.getElementById('prfProjCopyCode');
        if (cc) cc.addEventListener('click', function () { api.copyText(cls.code_invitation, 'Code ' + cls.code_invitation + ' copié ✔'); });
        const cu = document.getElementById('prfProjCopyUrl');
        if (cu) cu.addEventListener('click', function () { api.copyText(joinUrl, 'Lien d\'invitation copié ✔'); });
        const pr = document.getElementById('prfProjPrint');
        if (pr) pr.addEventListener('click', function () { window.print(); });
    }

    function showDuplicateModal(cls) {
        const host = document.getElementById('prfModalHost');
        if (!host || !cls) return;
        const suggestedName = String(cls.nom || 'Classe') + ' (Groupe 2)';
        host.innerHTML = '<div class="prf-modal-center" id="prfDupBackdrop">'
            + '<div class="prf-modal-card">'
            + '<div class="prf-toolbar" style="margin-bottom:8px;">'
            + '<h3 style="margin:0; font-family:\'Cinzel\',serif; color:var(--gold-soft);">📋 Dupliquer la classe</h3>'
            + '<button type="button" class="prf-btn prf-btn-ghost prf-btn-sm prf-right" id="prfDupClose">✕ Fermer</button>'
            + '</div>'
            + '<p class="prf-hint" style="margin-bottom:12px;">Crée une nouvelle classe avec un nouveau code d\'invitation en reprenant les réglages de <b>' + api.esc(cls.nom) + '</b> (niveau, filière, matière, année).</p>'
            + '<form id="prfDupForm" style="display:flex; flex-direction:column; gap:12px;">'
            + '<div class="prf-field"><label for="prfDupNom">Nom de la nouvelle classe *</label>'
            + '<input class="prf-input" id="prfDupNom" maxlength="100" required value="' + api.esc(suggestedName) + '"></div>'
            + '<label style="display:inline-flex; align-items:center; gap:8px; cursor:pointer; font-size:0.93rem;">'
            + '<input type="checkbox" id="prfDupMembers"> Copier aussi les ' + api.esc(cls.nb_eleves || 0) + ' élève(s) déjà inscrits</label>'
            + '<div style="display:flex; gap:8px; flex-wrap:wrap;">'
            + '<button type="submit" class="prf-btn prf-btn-ok" id="prfDupSubmit">✨ Créer la copie</button>'
            + '<button type="button" class="prf-btn prf-btn-ghost" id="prfDupCancel">Annuler</button>'
            + '</div></form></div></div>';

        const bd = document.getElementById('prfDupBackdrop');
        if (bd) bd.addEventListener('click', function (e) { if (e.target === bd) closeModal(); });
        const cl = document.getElementById('prfDupClose');
        if (cl) cl.addEventListener('click', closeModal);
        const ca = document.getElementById('prfDupCancel');
        if (ca) ca.addEventListener('click', closeModal);
        const fm = document.getElementById('prfDupForm');
        if (fm) {
            fm.addEventListener('submit', async function (e) {
                e.preventDefault();
                const nom = String((document.getElementById('prfDupNom') || {}).value || '').trim();
                const copyMembers = Boolean((document.getElementById('prfDupMembers') || {}).checked);
                if (!nom) return;
                const btn = document.getElementById('prfDupSubmit');
                if (btn) btn.disabled = true;
                try {
                    const res = await api.post('classes.php', {
                        action: 'duplicate',
                        id: Number(cls.id),
                        nom: nom,
                        copyMembers: copyMembers,
                    });
                    closeModal();
                    api.toast('Classe dupliquée — Nouveau code : ' + res.code + ' ✔', 'ok');
                    await window.PROF.reloadOverview();
                } catch (err) {
                    api.toast((err && err.message) || 'Duplication impossible.', 'err');
                } finally {
                    if (btn) btn.disabled = false;
                }
            });
        }
    }

    function openForm(cls) {
        state.formOpen = true;
        state.editing = cls ? Object.assign({}, cls) : null;
        if (window.PROF) window.PROF.rerender();
    }

    function renderFormCard() {
        if (!state.formOpen) return '';
        const ed = state.editing;
        const levels = api.getLevels();
        const filieres = api.getFilieres();
        const subjects = api.getSubjects();
        const defaultYear = (function () {
            const now = new Date();
            const y = now.getMonth() >= 7 ? now.getFullYear() : (now.getFullYear() - 1);
            return y + '-' + (y + 1);
        })();

        return '<div class="prf-card prf-card-gold">'
            + '<div class="prf-toolbar">'
            + '<h3 style="margin:0;">' + (ed ? ('✏️ Modifier « ' + api.esc(ed.nom) + ' »') : '➕ Créer une nouvelle classe') + '</h3>'
            + '<button type="button" class="prf-btn prf-btn-ghost prf-btn-sm prf-right" data-cls-form="cancel">Fermer</button>'
            + '</div>'
            + '<form id="prfClassForm" style="display:flex; flex-direction:column; gap:12px;">'
            + '<div class="prf-grid-3">'
            + '<div class="prf-field"><label for="prfClsNom">Nom de la classe *</label>'
            + '<input class="prf-input" id="prfClsNom" maxlength="100" required placeholder="Ex. 2nde B, BTS CIEL 1, Groupe Maths" value="' + api.esc(ed ? ed.nom : '') + '"></div>'
            + '<div class="prf-field"><label for="prfClsNiv">Niveau scolaire par défaut</label>'
            + '<select class="prf-select" id="prfClsNiv"><option value="">— Au choix de l\'élève —</option>'
            + levels.map(function (l) {
                const sel = (ed && ed.niveau_defaut === l.id) ? ' selected' : '';
                return '<option value="' + api.esc(l.id) + '"' + sel + '>' + api.esc(l.label || l.id) + '</option>';
            }).join('')
            + '</select></div>'
            + '<div class="prf-field"><label for="prfClsFil">Filière par défaut (Lycée / BTS)</label>'
            + '<select class="prf-select" id="prfClsFil"><option value="">— Tronc commun / Aucune —</option>'
            + filieres.map(function (f) {
                const sel = (ed && ed.filiere_defaut === f.id) ? ' selected' : '';
                return '<option value="' + api.esc(f.id) + '"' + sel + '>' + api.esc(f.shortLabel || f.label || f.id) + '</option>';
            }).join('')
            + '</select></div>'
            + '</div>'
            + '<div class="prf-grid-3">'
            + '<div class="prf-field"><label for="prfClsMat">Matière principale enseignée</label>'
            + '<select class="prf-select" id="prfClsMat"><option value="">— Toutes matières —</option>'
            + subjects.map(function (s) {
                const sel = (ed && ed.matiere_principale === s.id) ? ' selected' : '';
                return '<option value="' + api.esc(s.id) + '"' + sel + '>' + api.esc(s.name || s.id) + '</option>';
            }).join('')
            + '</select></div>'
            + '<div class="prf-field"><label for="prfClsAnnee">Année scolaire</label>'
            + '<input class="prf-input" id="prfClsAnnee" maxlength="20" placeholder="2026-2027" value="' + api.esc(ed ? (ed.annee_scolaire || '') : defaultYear) + '"></div>'
            + '<div class="prf-field"><label for="prfClsDesc">Note / Groupe / Salle (optionnel)</label>'
            + '<input class="prf-input" id="prfClsDesc" maxlength="255" placeholder="Ex. Demi-groupe jeudi matin" value="' + api.esc(ed ? (ed.description || '') : '') + '"></div>'
            + '</div>'
            + '<div style="display:flex; gap:8px; flex-wrap:wrap;">'
            + '<button type="submit" class="prf-btn prf-btn-ok" ' + (state.busy ? 'disabled' : '') + '>'
            + (ed ? '💾 Enregistrer les modifications' : '✨ Créer la classe et générer le code')
            + '</button>'
            + '<button type="button" class="prf-btn prf-btn-ghost" data-cls-form="cancel">Annuler</button>'
            + '</div></form></div>';
    }

    function render(overviewData) {
        const all = (overviewData && Array.isArray(overviewData.classes)) ? overviewData.classes : [];
        const activeCount = all.filter(function (c) { return !c.archivee; }).length;
        const archivedCount = all.filter(function (c) { return Boolean(c.archivee); }).length;
        const q = state.search.trim().toLowerCase();

        const filtered = all.filter(function (c) {
            if (Boolean(c.archivee) !== state.showArchived) return false;
            if (!q) return true;
            const hay = [c.nom, c.code_invitation, c.niveau_defaut, c.filiere_defaut, c.matiere_principale, c.description, c.annee_scolaire].join(' ').toLowerCase();
            return hay.includes(q);
        });

        return renderFormCard()
            + '<div class="prf-card">'
            + '<div class="prf-toolbar">'
            + '<h2 style="margin:0;">🏫 Mes classes</h2>'
            + '<div style="display:flex; gap:6px;">'
            + '<button type="button" class="prf-subtab' + (!state.showArchived ? ' is-active' : '') + '" data-cls-filter="active">Actives (' + activeCount + ')</button>'
            + '<button type="button" class="prf-subtab' + (state.showArchived ? ' is-active' : '') + '" data-cls-filter="archived">Archivées (' + archivedCount + ')</button>'
            + '</div>'
            + '<div class="prf-right" style="display:flex; gap:8px; flex-wrap:wrap; align-items:center;">'
            + '<div style="min-width:210px;"><input ' + api.searchAttrs('prfClassSearch', '🔍 Chercher une classe…', state.search) + '></div>'
            + '<button type="button" class="prf-btn prf-btn-cyan" data-cls-form="new">+ Nouvelle classe</button>'
            + '</div></div>'

            + (filtered.length === 0
                ? '<div class="prf-note">' + (state.showArchived ? 'Aucune classe archivée.' : 'Aucune classe active. Créez votre première classe pour inviter vos élèves.') + '</div>'
                : '<div class="prf-class-grid">'
                  + filtered.map(function (c) {
                      const cid = Number(c.id);
                      return '<div class="prf-class-card' + (c.archivee ? ' is-archived' : '') + '">'
                          + '<div class="prf-class-head">'
                          + '<div>'
                          + '<div class="prf-class-title" style="cursor:pointer;" data-on-click="PROF.openClass(' + cid + ')">' + api.esc(c.nom)
                          + (c.annee_scolaire ? ' <small class="prf-hint">(' + api.esc(c.annee_scolaire) + ')</small>' : '')
                          + '</div>'
                          + '<div class="prf-hint">'
                          + api.esc(api.levelLabel(c.niveau_defaut))
                          + (c.filiere_defaut ? ' · ' + api.esc(api.filiereLabel(c.filiere_defaut)) : '')
                          + (c.matiere_principale ? ' · <b>' + api.esc(api.subjectLabel(c.matiere_principale)) + '</b>' : '')
                          + '</div>'
                          + (c.description ? '<div class="prf-hint" style="margin-top:2px;">' + api.esc(c.description) + '</div>' : '')
                          + '</div>'
                          + '<span class="prf-pill ' + (c.archivee ? 'attention' : 'ok') + '">' + (c.archivee ? 'Archivée' : (api.esc(c.nb_eleves || 0) + ' élève(s)')) + '</span>'
                          + '</div>'

                          + '<div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">'
                          + '<span class="prf-code-box" title="Code d\'invitation">' + api.esc(c.code_invitation) + '</span>'
                          + '<button type="button" class="prf-btn prf-btn-ghost prf-btn-sm" data-cls-copy="' + api.esc(c.code_invitation) + '" title="Copier le code">📋</button>'
                          + '<button type="button" class="prf-btn prf-btn-ghost prf-btn-sm" data-cls-link="' + api.esc(c.code_invitation) + '" title="Copier le lien direct">🔗</button>'
                          + (!c.archivee ? '<button type="button" class="prf-btn prf-btn-ghost prf-btn-sm" data-cls-proj="' + cid + '" title="Projeter code + QR Code">📽 Projeter</button>' : '')
                          + '</div>'

                          + '<div style="display:flex; gap:6px; flex-wrap:wrap; margin-top:auto; padding-top:6px; border-top:1px solid var(--border);">'
                          + '<button type="button" class="prf-btn prf-btn-cyan prf-btn-sm" data-on-click="PROF.openClass(' + cid + ')">👥 Gérer la classe &amp; élèves</button>'
                          + '<button type="button" class="prf-btn prf-btn-ghost prf-btn-sm" data-cls-edit="' + cid + '" title="Modifier">✏️</button>'
                          + '<button type="button" class="prf-btn prf-btn-ghost prf-btn-sm" data-cls-dup="' + cid + '" title="Dupliquer la classe">📑</button>'
                          + (!c.archivee ? '<button type="button" class="prf-btn prf-btn-ghost prf-btn-sm" data-cls-regen="' + cid + '" title="Nouveau code">🔑</button>' : '')
                          + '<button type="button" class="prf-btn prf-btn-ghost prf-btn-sm" data-cls-arch="' + cid + '" data-arch-val="' + (c.archivee ? '0' : '1') + '" title="' + (c.archivee ? 'Réactiver' : 'Archiver') + '">' + (c.archivee ? '♻️' : '📦') + '</button>'
                          + '<button type="button" class="prf-btn prf-btn-danger prf-btn-sm prf-right" data-cls-del="' + cid + '" title="Supprimer la classe">🗑</button>'
                          + '</div></div>';
                  }).join('')
                  + '</div>')
            + '</div>';
    }

    function bind() {
        const root = document.getElementById('prfContent');
        if (!root) return;

        const searchEl = document.getElementById('prfClassSearch');
        if (searchEl) {
            searchEl.addEventListener('input', function () {
                state.search = searchEl.value;
                window.PROF.rerender();
                const again = document.getElementById('prfClassSearch');
                if (again) {
                    again.focus();
                    again.setSelectionRange(again.value.length, again.value.length);
                }
            });
        }

        root.querySelectorAll('[data-cls-filter]').forEach(function (b) {
            b.addEventListener('click', function () {
                state.showArchived = b.getAttribute('data-cls-filter') === 'archived';
                window.PROF.rerender();
            });
        });

        root.querySelectorAll('[data-cls-form]').forEach(function (b) {
            b.addEventListener('click', function () {
                const act = b.getAttribute('data-cls-form');
                if (act === 'new') openForm(null);
                else { state.formOpen = false; state.editing = null; window.PROF.rerender(); }
            });
        });

        root.querySelectorAll('[data-cls-copy]').forEach(function (b) {
            b.addEventListener('click', function () {
                const code = b.getAttribute('data-cls-copy');
                api.copyText(code, 'Code ' + code + ' copié ✔');
            });
        });

        root.querySelectorAll('[data-cls-link]').forEach(function (b) {
            b.addEventListener('click', function () {
                const url = api.buildJoinUrl(b.getAttribute('data-cls-link'));
                api.copyText(url, 'Lien d\'invitation copié ✔');
            });
        });

        root.querySelectorAll('[data-cls-proj]').forEach(function (b) {
            b.addEventListener('click', function () {
                window.PROF.projectClass(Number(b.getAttribute('data-cls-proj')));
            });
        });

        root.querySelectorAll('[data-cls-edit]').forEach(function (b) {
            b.addEventListener('click', function () {
                const id = Number(b.getAttribute('data-cls-edit'));
                const cls = window.PROF.getClasses().find(function (c) { return Number(c.id) === id; });
                if (cls) openForm(cls);
            });
        });

        root.querySelectorAll('[data-cls-dup]').forEach(function (b) {
            b.addEventListener('click', function () {
                const id = Number(b.getAttribute('data-cls-dup'));
                const cls = window.PROF.getClasses().find(function (c) { return Number(c.id) === id; });
                if (cls) showDuplicateModal(cls);
            });
        });

        root.querySelectorAll('[data-cls-regen]').forEach(function (b) {
            b.addEventListener('click', async function () {
                const id = Number(b.getAttribute('data-cls-regen'));
                if (!confirm('Générer un nouveau code d\'invitation ? L\'ancien code ne permettra plus de nouvelles inscriptions.')) return;
                try {
                    const res = await api.post('classes.php', { action: 'regen_code', id: id });
                    api.toast('Nouveau code : ' + res.code + ' ✔', 'ok');
                    await window.PROF.reloadOverview();
                } catch (err) {
                    api.toast((err && err.message) || 'Régénération impossible.', 'err');
                }
            });
        });

        root.querySelectorAll('[data-cls-arch]').forEach(function (b) {
            b.addEventListener('click', async function () {
                const id = Number(b.getAttribute('data-cls-arch'));
                const archivee = b.getAttribute('data-arch-val') === '1';
                const msg = archivee
                    ? 'Archiver cette classe ? Les nouvelles inscriptions par code seront fermées, mais tout l\'historique est conservé.'
                    : 'Réactiver cette classe et rouvrir son code d\'invitation ?';
                if (!confirm(msg)) return;
                try {
                    await api.post('classes.php', { action: 'archive', id: id, archivee: archivee });
                    api.toast(archivee ? 'Classe archivée ✔' : 'Classe réactivée ✔', 'ok');
                    await window.PROF.reloadOverview();
                } catch (err) {
                    api.toast((err && err.message) || 'Opération impossible.', 'err');
                }
            });
        });

        root.querySelectorAll('[data-cls-del]').forEach(function (b) {
            b.addEventListener('click', async function () {
                const id = Number(b.getAttribute('data-cls-del'));
                if (!confirm('Supprimer définitivement cette classe ? (Les comptes élèves et leur progression individuelle sont conservés.)')) return;
                try {
                    await api.post('classes.php', { action: 'delete', id: id });
                    api.toast('Classe supprimée ✔', 'ok');
                    await window.PROF.reloadOverview();
                } catch (err) {
                    api.toast((err && err.message) || 'Suppression impossible.', 'err');
                }
            });
        });

        const form = document.getElementById('prfClassForm');
        if (form) {
            form.addEventListener('submit', async function (e) {
                e.preventDefault();
                if (state.busy) return;
                const payload = {
                    action: state.editing ? 'update' : 'create',
                    nom: String((document.getElementById('prfClsNom') || {}).value || '').trim(),
                    niveauDefaut: (document.getElementById('prfClsNiv') || {}).value || '',
                    filiereDefaut: (document.getElementById('prfClsFil') || {}).value || '',
                    matierePrincipale: (document.getElementById('prfClsMat') || {}).value || '',
                    anneeScolaire: String((document.getElementById('prfClsAnnee') || {}).value || '').trim(),
                    description: String((document.getElementById('prfClsDesc') || {}).value || '').trim(),
                };
                if (state.editing) payload.id = Number(state.editing.id);
                if (!payload.nom) {
                    api.toast('Indiquez un nom de classe.', 'err');
                    return;
                }
                state.busy = true;
                window.PROF.rerender();
                try {
                    const res = await api.post('classes.php', payload);
                    state.formOpen = false;
                    const wasCreate = !state.editing;
                    state.editing = null;
                    api.toast(wasCreate ? ('Classe créée — Code : ' + res.code + ' ✔') : 'Classe mise à jour ✔', 'ok');
                    await window.PROF.reloadOverview();
                } catch (err) {
                    api.toast((err && err.message) || 'Enregistrement impossible.', 'err');
                } finally {
                    state.busy = false;
                    window.PROF.rerender();
                }
            });
        }
    }

    window.EduProfClassesView = {
        render: render,
        bind: bind,
        openForm: openForm,
        showProjectionModal: showProjectionModal,
    };
})();
