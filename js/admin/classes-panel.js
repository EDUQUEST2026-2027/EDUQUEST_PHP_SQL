/* =============================================================================
   JS/ADMIN/CLASSES-PANEL.JS — EDUQUEST v3.1.0
   Onglet « Classes & Groupes » (Admin & Enseignants) :
   - Création de classes réelles (ex. 2nde B, BTS CIEL 1) avec code d'invitation
   - Consultation des élèves membres, régénération de code, retrait d'un élève
   - Passage d'année en 1 clic pour toute une classe (`api/members.php promote_batch`)
   ============================================================================= */

(function () {
    'use strict';

    const state = {
        loaded: false,
        loading: false,
        error: '',
        items: [],
        selectedId: 0,
        members: [],
    };

    function getApi() { return window.EduAdminApi; }

    function render() {
        const root = document.getElementById('admClassesRoot');
        if (!root) return;
        const api = getApi();
        if (!api.isSqlMode()) {
            root.innerHTML = `<div class="adm-card">
                <h2 style="margin-top:0;">🏫 Classes &amp; Groupes réels</h2>
                <div class="adm-note warn">La gestion des classes avec codes d'invitation nécessite le mode <b>🟢 SQL Prioritaire</b>.</div>
            </div>`;
            return;
        }
        const levels = (typeof AdminStore !== 'undefined' && AdminStore.getLevels) ? AdminStore.getLevels() : [];
        const filieres = (typeof AdminStore !== 'undefined' && AdminStore.getFilieres) ? AdminStore.getFilieres() : [];
        const selected = state.items.find(c => Number(c.id) === Number(state.selectedId)) || null;

        root.innerHTML = `
            <div class="adm-card">
                <div class="adm-toolbar">
                    <h2 style="margin:0;">🏫 Classes &amp; Groupes réels (${state.items.length})</h2>
                    <button type="button" class="adm-btn adm-btn-ghost adm-right" data-cls-act="refresh" ${state.loading ? 'disabled' : ''}>↻ Actualiser</button>
                </div>
                <p class="adm-hint">
                    Créez une classe réelle (ex. <b>2nde B</b>, <b>BTS CIEL 1</b>) et partagez son <b>code d'invitation</b> aux élèves pour suivre leur progression ensemble et les promouvoir en fin d'année.
                </p>
                ${state.error ? `<div class="adm-note warn" style="margin-top:8px;">⚠️ ${api.esc(state.error)}</div>` : ''}

                <div class="adm-grid-3" style="margin-top:12px;">
                    <input class="adm-input" id="admClsNom" placeholder="Nom de la classe (ex. 2nde B, BTS CIEL 1)">
                    <select class="adm-select" id="admClsNiv">
                        <option value="">Niveau par défaut (optionnel)</option>
                        ${levels.map(l => `<option value="${api.esc(l.id)}">${api.esc(l.label || l.id)}</option>`).join('')}
                    </select>
                    <select class="adm-select" id="admClsFil">
                        <option value="">Filière par défaut (optionnelle)</option>
                        ${filieres.map(f => `<option value="${api.esc(f.id)}">${api.esc(f.shortLabel || f.label || f.id)}</option>`).join('')}
                    </select>
                </div>
                <div style="margin-top:10px;">
                    <button type="button" class="adm-btn adm-btn-ok" data-cls-act="create">+ Créer la classe</button>
                </div>
            </div>

            <div class="adm-card" style="margin-top:16px;">
                <h3 style="margin-top:0;">Liste des classes</h3>
                ${state.items.length === 0
                    ? '<div class="adm-note">Aucune classe créée pour le moment.</div>'
                    : `<div class="adm-table-wrap"><table class="adm-table">
                        <thead><tr><th>Classe</th><th>Code d'invitation</th><th>Niveau / Filière</th><th>Élèves</th><th>Actions</th></tr></thead>
                        <tbody>
                            ${state.items.map(c => `<tr>
                                <td><b>${api.esc(c.nom)}</b>${c.prof_nom ? `<br><small class="adm-hint">Resp. ${api.esc(c.prof_nom)}</small>` : ''}</td>
                                <td><code style="font-size:1rem; color:#ffd166;">${api.esc(c.code_invitation)}</code></td>
                                <td>${api.esc(c.niveau_defaut || '—')}${c.filiere_defaut ? ' · ' + api.esc(c.filiere_defaut) : ''}</td>
                                <td><b>${api.esc(c.nb_eleves || 0)}</b></td>
                                <td style="white-space:nowrap;">
                                    <button type="button" class="adm-ico-btn" data-cls-open="${api.esc(c.id)}" title="Voir les élèves">👥</button>
                                    <button type="button" class="adm-ico-btn" data-cls-regen="${api.esc(c.id)}" title="Régénérer le code">🔑</button>
                                    <button type="button" class="adm-ico-btn danger" data-cls-del="${api.esc(c.id)}" title="Supprimer">🗑</button>
                                </td>
                            </tr>`).join('')}
                        </tbody>
                    </table></div>`}
            </div>

            ${selected ? `
                <div class="adm-card" style="margin-top:16px;">
                    <div class="adm-toolbar">
                        <h3 style="margin:0;">👥 Élèves de « ${api.esc(selected.nom)} » (${state.members.length})</h3>
                        <div style="display:flex; gap:8px; margin-left:auto; flex-wrap:wrap; align-items:center;">
                            <select class="adm-select" id="admClsPromoteTo" style="min-width:160px;">
                                ${levels.map(l => `<option value="${api.esc(l.id)}"${selected.niveau_defaut === l.id ? ' selected' : ''}>Promouvoir vers : ${api.esc(l.label || l.id)}</option>`).join('')}
                            </select>
                            <button type="button" class="adm-btn adm-btn-ok" data-cls-act="promote">🎓 Promouvoir la classe</button>
                        </div>
                    </div>
                    ${state.members.length === 0
                        ? `<div class="adm-note" style="margin-top:10px;">Aucun élève n'a encore rejoint avec le code <code>${api.esc(selected.code_invitation)}</code>.</div>`
                        : `<div class="adm-table-wrap" style="margin-top:10px;"><table class="adm-table">
                            <thead><tr><th>Élève</th><th>Classe / Filière</th><th>XP</th><th>Dernière cnx</th><th>Action</th></tr></thead>
                            <tbody>
                                ${state.members.map(m => `<tr>
                                    <td><b>${api.esc(m.username)}</b><br><small>${api.esc(m.email)}</small></td>
                                    <td>${api.esc(m.niveau || '—')}${m.filiere ? ' · ' + api.esc(m.filiere) : ''}</td>
                                    <td>${api.esc(m.xp || 0)} XP</td>
                                    <td><small>${api.esc(api.fmtDate(m.derniere_cnx))}</small></td>
                                    <td><button type="button" class="adm-ico-btn danger" data-cls-rm="${api.esc(m.id)}" title="Retirer de la classe">✕</button></td>
                                </tr>`).join('')}
                            </tbody>
                        </table></div>`}
                </div>
            ` : ''}
        `;

        root.querySelectorAll('[data-cls-act]').forEach(b => b.addEventListener('click', () => handleAction(b.getAttribute('data-cls-act'))));
        root.querySelectorAll('[data-cls-open]').forEach(b => b.addEventListener('click', () => openMembers(parseInt(b.getAttribute('data-cls-open'), 10))));
        root.querySelectorAll('[data-cls-regen]').forEach(b => b.addEventListener('click', () => regenCode(parseInt(b.getAttribute('data-cls-regen'), 10))));
        root.querySelectorAll('[data-cls-del]').forEach(b => b.addEventListener('click', () => deleteClass(parseInt(b.getAttribute('data-cls-del'), 10))));
        root.querySelectorAll('[data-cls-rm]').forEach(b => b.addEventListener('click', () => removeMember(parseInt(b.getAttribute('data-cls-rm'), 10))));
    }

    async function loadList() {
        const api = getApi();
        if (!api.isSqlMode()) { render(); return; }
        state.loading = true;
        state.error = '';
        render();
        try {
            const res = await api.post('classes.php', { action: 'list' });
            state.items = Array.isArray(res.items) ? res.items : [];
            state.loaded = true;
        } catch (err) {
            state.error = (err && err.message) || 'Impossible de charger les classes.';
        } finally {
            state.loading = false;
            render();
        }
    }

    async function openMembers(id) {
        const api = getApi();
        state.selectedId = id;
        try {
            const res = await api.post('classes.php', { action: 'members', classeId: id });
            state.members = Array.isArray(res.members) ? res.members : [];
        } catch (err) {
            api.toast((err && err.message) || 'Impossible de charger les élèves.', 'err');
            state.members = [];
        }
        render();
    }

    async function regenCode(id) {
        const api = getApi();
        if (!confirm('Régénérer le code d\'invitation ? L\'ancien code ne fonctionnera plus pour de nouveaux élèves.')) return;
        try {
            const res = await api.post('classes.php', { action: 'regen_code', id });
            api.toast('Nouveau code : ' + res.code, 'ok');
            await loadList();
        } catch (err) {
            api.toast((err && err.message) || 'Erreur régénération code.', 'err');
        }
    }

    async function deleteClass(id) {
        const api = getApi();
        if (!confirm('Supprimer cette classe ? (Les comptes élèves et leur progression sont conservés.)')) return;
        try {
            await api.post('classes.php', { action: 'delete', id });
            if (state.selectedId === id) { state.selectedId = 0; state.members = []; }
            api.toast('Classe supprimée ✔', 'ok');
            await loadList();
        } catch (err) {
            api.toast((err && err.message) || 'Suppression impossible.', 'err');
        }
    }

    async function removeMember(joueurId) {
        const api = getApi();
        if (!state.selectedId) return;
        try {
            await api.post('classes.php', { action: 'remove_member', classeId: state.selectedId, joueurId });
            api.toast('Élève retiré de la classe ✔', 'ok');
            await openMembers(state.selectedId);
            await loadList();
        } catch (err) {
            api.toast((err && err.message) || 'Action impossible.', 'err');
        }
    }

    async function handleAction(act) {
        const api = getApi();
        if (act === 'refresh') { await loadList(); return; }
        if (act === 'create') {
            const nom = String((document.getElementById('admClsNom') || {}).value || '').trim();
            const niveauDefaut = (document.getElementById('admClsNiv') || {}).value || '';
            const filiereDefaut = (document.getElementById('admClsFil') || {}).value || '';
            if (!nom) { api.toast('Donnez un nom à la classe.', 'err'); return; }
            try {
                const res = await api.post('classes.php', { action: 'create', nom, niveauDefaut, filiereDefaut });
                api.toast(`Classe créée — Code : ${res.code} ✔`, 'ok');
                await loadList();
            } catch (err) {
                api.toast((err && err.message) || 'Création impossible.', 'err');
            }
            return;
        }
        if (act === 'promote' && state.selectedId) {
            const toNiveau = (document.getElementById('admClsPromoteTo') || {}).value || '';
            if (!toNiveau) return;
            if (!confirm(`Passer tous les élèves de cette classe au niveau « ${toNiveau} » ?`)) return;
            try {
                const res = await api.post('members.php', { action: 'promote_batch', classeId: state.selectedId, toNiveau });
                api.toast(`${res.promoted || 0} élève(s) promu(s) vers ${toNiveau} ✔`, 'ok');
                await openMembers(state.selectedId);
                await loadList();
            } catch (err) {
                api.toast((err && err.message) || 'Promotion impossible.', 'err');
            }
        }
    }

    window.EduAdminClassesPanel = {
        renderShell() {
            return '<div id="admClassesRoot"><div class="adm-card"><div class="adm-note">Chargement des classes…</div></div></div>';
        },
        mount(forceRefresh) {
            render();
            if (!state.loaded || forceRefresh) loadList();
        },
    };
})();
