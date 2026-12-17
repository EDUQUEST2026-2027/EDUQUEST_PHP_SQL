/* =============================================================================
   JS/ADMIN/SYSTEM-TOOLS-PANEL.JS — EDUQUEST v3.3.0
   Cartes ajoutées à l'onglet « Système & SQL » :
   - Format des tables : tables présentes en base mais absentes de sql/schema.sql
     (anciennes tables n8n, essais…), tables manquantes, colonnes manquantes ou en trop ;
   - Sauvegardes SQL complètes : liste de storage/backups/, sauvegarde à la demande et
     téléchargement (mot de passe redemandé, chaque action est tracée dans le journal d'audit) ;
   - Journal des erreurs PHP : dernières lignes, e-mails et adresses IP masqués.
   Données : api/admin-tools.php. Admin uniquement.
   ============================================================================= */

(function () {
    'use strict';

    const state = {
        busy: '',
        schema: null,
        backups: null,
        errorLog: null,
    };

    function api() {
        return window.EduAdminApi;
    }

    function rerender() {
        const host = document.getElementById('admSysToolsRoot');
        if (host) host.outerHTML = renderCard();
        bind();
    }

    function fmtBytes(n) {
        const v = Number(n) || 0;
        if (v >= 1048576) return (v / 1048576).toFixed(1) + ' Mo';
        if (v >= 1024) return (v / 1024).toFixed(1) + ' Ko';
        return v + ' o';
    }

    async function run(kind, payload) {
        state.busy = kind;
        rerender();
        try {
            const res = await api().post('admin-tools.php', payload);
            if (kind === 'schema') state.schema = res;
            if (kind === 'backups') state.backups = res.backups || [];
            if (kind === 'errors') state.errorLog = res;
            return res;
        } catch (err) {
            api().toast((err && err.message) || 'Action impossible.', 'err');
            return null;
        } finally {
            state.busy = '';
            rerender();
        }
    }

    /** Lit (puis efface) le mot de passe saisi dans le champ masqué de la carte Sauvegardes. */
    function askPassword(label) {
        const field = document.getElementById('admStPw');
        const pw = field ? String(field.value || '') : '';
        if (field) field.value = '';
        if (!pw) {
            api().toast('Saisissez votre mot de passe administrateur dans le champ de la carte Sauvegardes.', 'warn');
            return '';
        }
        return confirm(label) ? pw : '';
    }

    async function createBackup() {
        const pw = askPassword('Lancer une sauvegarde complète de la base (peut prendre jusqu\'à une minute).');
        if (!pw) return;
        const res = await run('backup_create', { action: 'backup_create', confirmPassword: pw });
        if (res) {
            api().toast(`Sauvegarde ${res.name} créée (${res.tables} tables, ${res.rows} lignes) ✔`, 'ok');
            await run('backups', { action: 'backups_list' });
        }
    }

    /** Télécharge une sauvegarde : la réponse est un flux binaire, pas du JSON. */
    async function downloadBackup(name) {
        const pw = askPassword(`Télécharger « ${name} ». Ce fichier contient des données personnelles d'élèves : gardez-le en lieu sûr.`);
        if (!pw) return;
        const apiBase = (window.EduSync && window.EduSync.apiBase) || (window.EDUQUEST_SERVER && window.EDUQUEST_SERVER.apiBase) || 'api/';
        const csrf = (window.EduSync && window.EduSync.csrf) || (window.EDUQUEST_SERVER && window.EDUQUEST_SERVER.csrf) || '';
        state.busy = 'download';
        rerender();
        try {
            const res = await fetch(apiBase + 'admin-tools.php', {
                method: 'POST',
                credentials: 'same-origin',
                headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': String(csrf) },
                body: JSON.stringify({ action: 'backup_download', name, confirmPassword: pw, csrf }),
            });
            const type = res.headers.get('Content-Type') || '';
            if (!res.ok || type.includes('application/json')) {
                const data = await res.json().catch(() => null);
                throw new Error((data && data.error) || ('Erreur HTTP ' + res.status));
            }
            const blob = await res.blob();
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = name;
            document.body.appendChild(a);
            a.click();
            a.remove();
            setTimeout(() => URL.revokeObjectURL(url), 2000);
        } catch (err) {
            api().toast((err && err.message) || 'Téléchargement impossible.', 'err');
        } finally {
            state.busy = '';
            rerender();
        }
    }

    function renderSchema(esc) {
        const s = state.schema;
        if (!s) return '';
        const unknown = s.unknownTables || [];
        const diffs = s.columnDiffs || [];
        const ok = !unknown.length && !diffs.length && !(s.missingTables || []).length;
        return `
            <div class="adm-note ${ok ? 'ok' : 'warn'}" style="margin-top:10px;">
                ${esc(s.presentTables)} table(s) en base pour ${esc(s.expectedTables)} attendue(s) par <code>sql/schema.sql</code>.
                ${ok ? 'La base correspond exactement au schéma ✔' : ''}
            </div>
            ${(s.missingTables || []).length ? `<p class="adm-hint"><b>Tables manquantes :</b> ${s.missingTables.map(t => `<code>${esc(t)}</code>`).join(', ')} (lancez « Migrer le schéma »).</p>` : ''}
            ${unknown.length ? `
                <p class="adm-hint"><b>Tables hors schéma</b> (inconnues du code : anciennes tables n8n, essais… à vérifier avant toute suppression, qui se fait hors du panneau) :</p>
                <ul>${unknown.map(t => `<li><code>${esc(t.table)}</code> — ${t.rows === null ? '?' : esc(t.rows)} ligne(s) · colonnes : ${t.columns.map(c => esc(c)).join(', ')}</li>`).join('')}</ul>` : ''}
            ${diffs.length ? `
                <p class="adm-hint"><b>Colonnes différentes du schéma :</b></p>
                <ul>${diffs.map(d => `<li><code>${esc(d.table)}</code>
                    ${d.missingColumns.length ? ` manquantes : ${d.missingColumns.map(c => `<code>${esc(c)}</code>`).join(', ')}` : ''}
                    ${d.extraColumns.length ? ` en trop : ${d.extraColumns.map(c => `<code>${esc(c)}</code>`).join(', ')}` : ''}</li>`).join('')}</ul>` : ''}`;
    }

    function renderBackups(esc) {
        const list = state.backups;
        if (!list) return '';
        if (!list.length) return '<div class="adm-note" style="margin-top:10px;">Aucune sauvegarde dans <code>storage/backups/</code> pour l\'instant.</div>';
        return `
            <div class="adm-table-wrap" style="margin-top:10px;">
                <table class="adm-table">
                    <thead><tr><th>Fichier</th><th>Date</th><th>Taille</th><th></th></tr></thead>
                    <tbody>${list.map(b => `<tr>
                        <td><code>${esc(b.name)}</code></td>
                        <td>${esc(new Date(b.date).toLocaleString('fr-FR'))}</td>
                        <td>${esc(fmtBytes(b.bytes))}</td>
                        <td><button type="button" class="adm-btn adm-btn-ghost" data-st-dl="${esc(b.name)}" ${state.busy ? 'disabled' : ''}>⬇ Télécharger</button></td>
                    </tr>`).join('')}</tbody>
                </table>
            </div>`;
    }

    function renderErrors(esc) {
        const e = state.errorLog;
        if (!e) return '';
        if (!e.available) return '<div class="adm-note" style="margin-top:10px;">Aucun journal d\'erreurs PHP lisible par le site (rien n\'a encore été écrit, ou l\'hébergeur le range ailleurs).</div>';
        return `
            <p class="adm-hint" style="margin-top:10px;">Fichier <code>${esc(e.file)}</code> (${esc(fmtBytes(e.sizeBytes))}) — ${esc(e.lines.length)} dernière(s) ligne(s), e-mails et IP masqués.</p>
            <pre style="max-height:420px; overflow:auto; white-space:pre-wrap; font-size:12px;">${e.lines.length ? e.lines.map(l => esc(l)).join('\n') : 'Journal vide ✔'}</pre>`;
    }

    function renderCard() {
        const esc = api().esc;
        return `
        <div id="admSysToolsRoot">
            <div class="adm-card" style="margin-top:16px;">
                <div class="adm-toolbar">
                    <h3 style="margin:0;">🧱 Format des tables</h3>
                    <button type="button" class="adm-btn adm-right" data-st-act="schema" ${state.busy ? 'disabled' : ''}>${state.busy === 'schema' ? 'Analyse…' : 'Comparer la base au schéma'}</button>
                </div>
                <p class="adm-hint">Liste les tables que le code ne connaît pas et les colonnes manquantes ou en trop. Lecture seule.</p>
                ${renderSchema(esc)}
            </div>
            <div class="adm-card" style="margin-top:16px;">
                <div class="adm-toolbar">
                    <h3 style="margin:0;">🗄 Sauvegardes SQL complètes</h3>
                    <button type="button" class="adm-btn adm-btn-ghost adm-right" data-st-act="backups" ${state.busy ? 'disabled' : ''}>Afficher</button>
                    <button type="button" class="adm-btn adm-btn-ok" data-st-act="backup_create" ${state.busy ? 'disabled' : ''}>${state.busy === 'backup_create' ? 'Sauvegarde…' : '💾 Sauvegarder maintenant'}</button>
                </div>
                <div class="adm-toolbar" style="margin-top:8px;">
                    <input type="password" id="admStPw" autocomplete="current-password" placeholder="Mot de passe admin (requis pour sauvegarder ou télécharger)" style="min-width:320px;">
                </div>
                <p class="adm-hint">Une sauvegarde est faite automatiquement avant chaque déploiement ; les 10 plus récentes sont gardées. Le mot de passe est redemandé et chaque action est tracée dans le journal d'audit.</p>
                ${renderBackups(esc)}
            </div>
            <div class="adm-card" style="margin-top:16px;">
                <div class="adm-toolbar">
                    <h3 style="margin:0;">🐞 Journal des erreurs PHP</h3>
                    <button type="button" class="adm-btn adm-right" data-st-act="errors" ${state.busy ? 'disabled' : ''}>${state.busy === 'errors' ? 'Lecture…' : 'Afficher les dernières erreurs'}</button>
                </div>
                ${renderErrors(esc)}
            </div>
        </div>`;
    }

    function bind() {
        const root = document.getElementById('admSysToolsRoot');
        if (!root || root.dataset.bound === '1') return;
        root.dataset.bound = '1';
        root.addEventListener('click', (e) => {
            const btn = e.target.closest('button');
            if (!btn || btn.disabled) return;
            const act = btn.getAttribute('data-st-act');
            if (act === 'schema') run('schema', { action: 'schema_report' });
            else if (act === 'backups') run('backups', { action: 'backups_list' });
            else if (act === 'backup_create') createBackup();
            else if (act === 'errors') run('errors', { action: 'error_log', lines: 200 });
            const dl = btn.getAttribute('data-st-dl');
            if (dl) downloadBackup(dl);
        });
    }

    window.EduAdminSystemTools = { renderCard, bind };
})();
