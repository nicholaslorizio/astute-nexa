/* Shared editor chrome: title, autosave with conflict checks, sharing, versions, export, presence. */
'use strict';
(function () {
  const { h, $, clear, icon, api, toast, fail, modal, menu, avatar, timeAgo, download, confirmBox, promptBox } = Nexa;

  // Opens a file and builds the header. `getContent` returns the current content; `onRemote` reloads.
  async function openEditor({ id, appId, exportFormats, build }) {
    const view = Nexa.shell(appId);
    view.className = 'view';
    let data;
    try { data = await api.get('/api/files/' + id); } catch (e) { view.append(h('div', { class: 'empty' }, e.message, h('br'), h('a', { href: '#/vault' }, 'Back to Vault'))); return null; }
    const file = data.file;
    const canEdit = ['owner', 'edit'].includes(file.perm);
    let version = file.version, dirty = false, saving = false, getContent = () => null, conflict = false;
    const state = h('span', { class: 'save-state' }, canEdit ? 'Saved' : 'View only');
    const presence = h('div', { class: 'presence' });
    const banner = h('div', { class: 'banner hidden' });
    const title = h('input', { class: 'ed-title', value: file.title, 'aria-label': 'Title', readOnly: !canEdit });
    title.addEventListener('change', async () => { try { await api.patch('/api/files/' + id, { title: title.value }); file.title = title.value; document.title = title.value + ' · Nexa'; } catch (e) { fail(e); } });
    title.addEventListener('keydown', (e) => { if (e.key === 'Enter') title.blur(); });

    async function save() {
      if (!canEdit || !dirty || saving || conflict) return;
      saving = true; dirty = false; state.textContent = 'Saving…';
      try {
        const r = await api.put('/api/files/' + id, { content: getContent(), baseVersion: version });
        version = r.version; state.textContent = 'Saved ' + Nexa.fmtTime(Date.now());
      } catch (e) {
        if (e.status === 409) {
          conflict = true; state.textContent = 'Not saved';
          showBanner(e.message, [{ label: 'Load their version', kind: 'primary', onClick: () => location.reload() },
            { label: 'Keep mine and overwrite', onClick: async () => { conflict = false; version = e.data.version; dirty = true; hideBanner(); await save(); } }]);
        } else if (e.status === 423) {
          // locked: checked out by someone else, or on hold; retrying won't help until that changes
          conflict = true; dirty = true; state.textContent = 'Not saved';
          showBanner(e.message, [{ label: 'Try again', kind: 'primary', onClick: () => { conflict = false; hideBanner(); save(); } }]);
        } else { dirty = true; state.textContent = 'Offline, will retry'; setTimeout(save, 4000); }
      } finally { saving = false; if (dirty && !conflict) queue(); }
    }
    const queue = Nexa.debounce(save, 900);
    const changed = () => { if (!canEdit) return; dirty = true; state.textContent = 'Editing…'; queue(); };
    function showBanner(msg, acts = []) { clear(banner).classList.remove('hidden'); banner.append(icon('bell', 16), h('span', { class: 'grow' }, msg), acts.map((a) => h('button', { class: 'btn sm ' + (a.kind || ''), onclick: a.onClick }, a.label))); }
    const hideBanner = () => banner.classList.add('hidden');

    const offSaved = Nexa.rt.on('file.saved', (m) => {
      if (m.id !== id || m.by === Nexa.state.user.id || m.version <= version) return;
      if (!dirty) showBanner(`${m.byName} saved changes.`, [{ label: 'Show them', kind: 'primary', onClick: () => Nexa.router.resolve() }]);
      else showBanner(`${m.byName} saved changes while you were editing. Your next save will ask what to keep.`);
    });
    const offPres = Nexa.rt.on('file.presence', (m) => {
      if (m.id !== id) return;
      clear(presence);
      for (const p of m.people.filter((p) => p.id !== Nexa.state.user.id)) presence.append(avatar(p, 'sm'));
    });
    Nexa.rt.watch(id);

    // Suggested changes (from an AI assistant, server/mcp.js) wait here for a person who can edit, plus comments.
    const reviewB = h('button', { class: 'btn ghost sm', title: 'Suggested changes and comments', onclick: () => review() }, icon('sparkle', 16), h('span', {}, 'Review'));
    async function refreshReview() {
      let r;
      try { r = await api.get(`/api/files/${id}/review`); } catch { return null; }
      const n = r.suggestions.length, c = r.comments.filter((x) => !x.resolved).length;
      reviewB.lastChild.textContent = n + c ? `Review (${n + c})` : 'Review';
      if (n && r.can_decide && banner.classList.contains('hidden')) showBanner(`An AI assistant suggested ${n === 1 ? 'a change' : n + ' changes'} to this file. Nothing changes until you accept.`, [{ label: 'Review', kind: 'primary', onClick: () => review() }]);
      return r;
    }
    const offReview = Nexa.rt.on('file.review', (m) => { if (m.id === id) refreshReview(); });
    async function review() {
      const r = await refreshReview();
      if (!r) return fail(new Error('Could not load suggestions.'));
      const decide = (s, what, close) => async () => {
        if (what === 'accept') await save();
        try {
          await api.post(`/api/files/${id}/suggestions/${s.id}/${what}`, {});
          close(); hideBanner();
          toast(what === 'accept' ? 'Change accepted' : 'Suggestion rejected');
          if (what === 'accept') Nexa.router.resolve(); else refreshReview();
        } catch (e) { fail(e); }
      };
      const box = h('div', { class: 'review' });
      const m = modal({ title: 'Review', wide: true, body: box, actions: [{ label: 'Close' }] });
      box.append(h('h4', {}, 'Suggested changes'));
      if (!r.suggestions.length) box.append(h('p', { class: 'muted small' }, 'No suggestions are waiting. When an AI assistant suggests a change to this file, it shows here for someone who can edit to accept or reject.'));
      for (const s of r.suggestions) {
        box.append(h('div', { class: 'card review-item' },
          h('div', { class: 'row', style: { gap: '8px', flexWrap: 'wrap' } }, h('b', { class: 'grow' }, s.summary),
            s.agent ? Nexa.avatar({ ...s.agent, agent: true }, 'sm') : null,
            h('span', { class: 'muted small' }, `${s.agent ? s.agent.name : (s.by || 'Someone') + (s.via ? ' via ' + (s.via === 'claude' ? 'Claude' : s.via) : '')} · ${timeAgo(s.created_at)}`)),
          s.changes.slice(0, 50).map((c) => h('div', { class: 'review-change' }, h('div', { class: 'muted small' }, c.what),
            c.before ? h('div', { class: 'del' }, c.before) : null, c.after ? h('div', { class: 'ins' }, c.after) : null)),
          s.changes.length > 50 ? h('p', { class: 'muted small' }, `And ${s.changes.length - 50} more changes.`) : null,
          r.can_decide ? h('div', { class: 'row', style: { gap: '8px', marginTop: '8px' } },
            h('button', { class: 'btn primary sm', onclick: decide(s, 'accept', m.close) }, icon('check', 16), 'Accept'),
            h('button', { class: 'btn sm', onclick: decide(s, 'reject', m.close) }, 'Reject'))
            : h('p', { class: 'muted small' }, 'Someone who can edit this file accepts or rejects it.')));
      }
      box.append(h('h4', {}, 'Comments'));
      const open = r.comments.filter((c) => !c.resolved);
      if (!open.length) box.append(h('p', { class: 'muted small' }, 'No open comments.'));
      for (const c of open) {
        box.append(h('div', { class: 'card review-item' },
          h('div', { class: 'row', style: { gap: '8px' } }, c.agent ? Nexa.avatar({ ...c.agent, agent: true }, 'sm') : null,
            h('b', { class: 'grow' }, c.agent ? c.agent.name : c.by, !c.agent && c.via ? ` via ${c.via}` : ''), h('span', { class: 'muted small' }, timeAgo(c.created_at))),
          c.quote ? h('div', { class: 'muted small review-quote' }, '“' + c.quote + '”') : null,
          h('div', {}, c.body),
          (c.user_id === Nexa.state.user.id || canEdit) ? h('button', { class: 'btn ghost sm', onclick: async () => {
            try { await api.patch(`/api/files/${id}/comments/${c.id}`, { resolved: true }); m.close(); refreshReview(); } catch (e) { fail(e); }
          } }, icon('check', 16), 'Resolve') : null));
      }
      const text = h('textarea', { class: 'input', rows: 2, placeholder: 'Add a comment', 'aria-label': 'Add a comment' });
      box.append(h('div', { class: 'row', style: { gap: '8px', alignItems: 'flex-end', marginTop: '8px' } }, h('div', { class: 'grow' }, text),
        h('button', { class: 'btn sm', onclick: async () => {
          if (!text.value.trim()) return;
          try { await api.post(`/api/files/${id}/comments`, { body: text.value }); m.close(); toast('Comment added'); refreshReview(); } catch (e) { fail(e); }
        } }, 'Comment')));
    }

    // an add-on's tools for this file, like filing it to a project or checking it out (server/addon.js)
    const tools = h('span', { class: 'row', style: { gap: '6px', alignItems: 'center' } });
    const head = h('div', { class: 'ed-head' },
      h('a', { class: 'btn ghost icon', href: file.parent_id ? '#/vault/' + file.parent_id : '#/vault?kind=' + file.kind, 'aria-label': 'Back' }, icon('chevL')),
      Nexa.appIcon(appId, true), title,
      h('button', { class: 'btn ghost icon sm', title: file.starred ? 'Starred' : 'Star', disabled: file.perm !== 'owner', onclick: async (e) => {
        file.starred = !file.starred; e.currentTarget.style.color = file.starred ? 'var(--warn)' : ''; await api.patch('/api/files/' + id, { starred: file.starred }).catch(fail);
      }, style: { color: file.starred ? 'var(--warn)' : '' } }, icon('star', 16)),
      state, h('span', { class: 'grow' }), tools, presence,
      reviewB,
      h('button', { class: 'btn ghost sm', onclick: () => versions() }, icon('history', 16), 'History'),
      h('button', { class: 'btn ghost sm', onclick: (e) => menu(e.currentTarget, [
        { label: 'Download as', header: true },
        ...exportFormats.map((f) => ({ label: f.label, icon: 'download', onClick: async () => { await save(); download(`/api/files/${id}/export?format=${f.fmt}`); } })),
        { label: 'Nexa backup (.json)', icon: 'download', onClick: () => download(`/api/files/${id}/export?format=json`) },
        '-', { label: 'Print or save PDF', icon: 'print', onClick: () => print() },
      ]) }, icon('download', 16), 'Export'),
      file.perm === 'owner' ? h('button', { class: 'btn primary sm', onclick: () => shareDialog(file) }, icon('share', 16), 'Share') : h('span', { class: 'pill' }, file.perm === 'edit' ? 'Can edit' : 'View only'));

    async function versions() {
      const r = await api.get(`/api/files/${id}/versions`);
      const closeAll = () => $$('.scrim').forEach((s) => s.remove());
      const named = (v) => async () => {
        const label = await promptBox(v ? 'Name this version' : 'Name the current version', 'Name (leave it empty to clear it)', (v && v.label) || '', 'Save');
        if (label === null || label === undefined) return;
        try {
          if (!v) await save();
          await api.post(`/api/files/${id}/versions/name`, { version: v ? v.version : undefined, label });
          closeAll(); toast(label ? 'Version named. Named versions are kept until you clear the name.' : 'Name cleared'); versions();
        } catch (e) { fail(e); }
      };
      const top = canEdit && r.can_name ? h('button', { class: 'btn', type: 'button', style: { marginBottom: '10px' }, onclick: named(null) }, icon('star', 16), 'Name the current version')
        : (canEdit && !Nexa.pro.isPro() ? h('p', { class: 'muted small', style: { marginTop: 0 } }, 'Naming versions, so they are kept for good, is part of Pro.') : null);
      modal({ title: 'Version history', body: [top, ...(r.versions.length ? r.versions.map((v) => h('div', { class: 'person' },
        h('div', { class: 'grow' }, h('b', {}, v.label || 'Version ' + v.version), v.label ? h('span', { class: 'pill brand', style: { marginLeft: '6px' } }, 'Named') : null,
          h('div', { class: 'muted small' }, `${v.label ? 'Version ' + v.version + ' · ' : ''}${new Date(v.created_at).toLocaleString()} · ${v.by || 'Someone'}`)),
        canEdit && r.can_name ? h('button', { class: 'btn ghost sm', type: 'button', title: 'Name this version', 'aria-label': 'Name this version', onclick: named(v) }, icon('edit', 14)) : null,
        canEdit ? h('button', { class: 'btn sm', type: 'button', onclick: async () => {
          if (!(await confirmBox('Restore this version?', 'The current version stays in history, so you can come back to it.', 'Restore'))) return;
          await save(); await api.post(`/api/files/${id}/versions/${v.version}/restore`); $$('.scrim').forEach((s) => s.remove()); Nexa.router.resolve(); toast('Version restored');
        } }, 'Restore') : null)) : [h('p', { class: 'muted' }, 'Older versions appear here as you edit.')])], actions: [{ label: 'Close' }] });
    }
    const $$ = Nexa.$$;

    const body = h('div', { class: 'editor' }, head, banner);
    view.append(body);
    document.title = file.title + ' · Nexa';
    const api2 = await build({ body, file, content: data.content, canEdit, changed, showBanner, hideBanner });
    getContent = api2.getContent;
    refreshReview();
    if (Nexa.pro.editorTools) {
      Promise.resolve(Nexa.pro.editorTools({ file, appId, canEdit, save: () => save(), insert: api2.insert, showBanner, reload: () => Nexa.router.resolve() }))
        .then((n) => { if (n) tools.append(n); }).catch(() => {});
    }
    return {
      dirty: () => dirty || saving,
      leave: async () => { if (dirty) await save(); Nexa.rt.unwatch(id); offSaved(); offPres(); offReview(); api2.destroy && api2.destroy(); },
    };
  }

  async function shareDialog(file) {
    const r = await api.get(`/api/files/${file.id}/shares`);
    if (!Nexa.state.users.length) Nexa.state.users = (await api.get('/api/users')).users;
    let shares = r.shares.map((s) => ({ user_id: s.user_id, perm: s.perm }));
    const ws = h('select', { class: 'select' }, h('option', { value: 'none' }, 'Only people added below'), h('option', { value: 'view' }, 'Everyone in the workspace can view'), h('option', { value: 'edit' }, 'Everyone in the workspace can edit'));
    ws.value = r.workspace_perm || 'none';
    const list = h('div', {});
    const pick = h('select', { class: 'select grow' }, h('option', { value: '' }, 'Add a person…'));
    const draw = () => {
      clear(list); clear(pick).append(h('option', { value: '' }, 'Add a person…'));
      for (const u of Nexa.state.users) if (u.id !== file.owner_id && !shares.find((s) => s.user_id === u.id)) pick.append(h('option', { value: u.id }, `${u.name} (${u.email})`));
      if (!shares.length) list.append(h('div', { class: 'muted small' }, 'No one added yet.'));
      for (const s of shares) {
        const u = Nexa.userById(s.user_id) || { id: s.user_id, name: 'Unknown' };
        const sel = h('select', { class: 'select', style: { width: '110px' } }, h('option', { value: 'view' }, 'Can view'), h('option', { value: 'edit' }, 'Can edit'));
        sel.value = s.perm; sel.addEventListener('change', () => { s.perm = sel.value; });
        list.append(h('div', { class: 'person' }, avatar(u, 'sm'), h('div', { class: 'grow' }, u.name, h('div', { class: 'muted small' }, u.email)), sel,
          h('button', { class: 'btn ghost icon sm', type: 'button', 'aria-label': 'Remove', onclick: () => { shares = shares.filter((x) => x !== s); draw(); } }, icon('close', 14))));
      }
    };
    pick.addEventListener('change', () => { if (pick.value) { shares.push({ user_id: pick.value, perm: 'edit' }); draw(); } });
    draw();
    modal({ title: `Share “${file.title}”`, body: [h('label', { class: 'field' }, 'Workspace access', ws), h('div', { class: 'row' }, pick), list,
      h('p', { class: 'muted small', style: { margin: 0 } }, 'Guests never get workspace-wide access, only what you add here.')],
    actions: [{ label: 'Cancel' }, { label: 'Save sharing', kind: 'primary', onClick: async () => {
      try { await api.patch('/api/files/' + file.id, { workspace_perm: ws.value }); await api.put(`/api/files/${file.id}/shares`, { shares }); toast('Sharing saved'); } catch (e) { fail(e); return false; }
    } }] });
  }

  Nexa.openEditor = openEditor;
  Nexa.shareDialog = shareDialog;
})();
