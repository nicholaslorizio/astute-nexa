/* Connect an AI assistant: people bring their own Claude, ChatGPT or other MCP app to Nexa (server/mcp.js), and find their call notes
   (server/callnotes.js). */
'use strict';
(function () {
  const { h, clear, icon, api, toast, fail, confirmBox, timeAgo, modal } = Nexa;

  const copyRow = (value, label) => {
    const input = h('input', { class: 'input', readonly: true, value, 'aria-label': label, onfocus: (e) => e.target.select() });
    return h('div', { class: 'claude-url' }, input, h('button', { class: 'btn', onclick: async () => {
      try { await navigator.clipboard.writeText(value); toast('Copied'); } catch { input.select(); toast('Press Ctrl+C or Cmd+C to copy'); }
    } }, icon('copy', 16), 'Copy'));
  };

  async function page() {
    const view = Nexa.shell(null);
    document.title = 'Connect an AI assistant · Astute Nexa';
    const wrap = h('div', { class: 'people' });
    view.append(wrap);
    const notesFirst = /[?&]notes/.test(location.hash);
    let info = null;
    if (Nexa.state.user.role !== 'guest') { try { info = await api.get('/api/claude'); } catch (e) { fail(e); } }
    let notes = null;
    try { notes = await api.get('/api/calls/notes'); } catch (e) { fail(e); }
    const parts = [info ? connectCard(info) : null, info ? connectionsCard(info) : null, notes ? notesCard(notes) : null].filter(Boolean);
    if (notesFirst) parts.reverse();
    wrap.append(h('div', { class: 'hello' }, h('h1', {}, notesFirst ? 'Call notes' : 'Connect an AI assistant')), ...parts);
  }

  function connectCard(info) {
    const box = h('section', { class: 'card', style: { marginBottom: '18px' } }, h('h3', {}, icon('sparkle', 16), 'Use your own AI assistant in Nexa'));
    if (!info.allowed) {
      box.append(h('p', { class: 'muted' }, info.on ? 'Your role in this workspace is not allowed to connect an AI assistant. An owner can change that in the admin console.' : 'An owner of this workspace has turned AI assistant connections off.'));
      return box;
    }
    box.append(
      h('p', { class: 'muted small', style: { marginTop: 0 } }, 'Your assistant reads what you can open, makes new documents, sheets and decks, saves mail drafts, and turns call notes into a document. It suggests changes to existing files, and someone who can edit the file accepts or rejects each one in the Review panel. It can\'t send mail, post in chat, delete anything or change sharing. Nexa adds no AI charges: you use your own assistant\'s plan.'),
      h('h4', {}, 'Your Nexa address'), copyRow(info.url, 'Nexa address for your AI assistant'),
      h('p', { class: 'muted small' }, 'Claude, ChatGPT and any other assistant that takes a remote MCP server use this same address.'),
      h('h4', {}, 'Claude: claude.ai or the Claude desktop app'),
      h('ol', { class: 'steps small' },
        h('li', {}, 'Open Settings, then Connectors.'),
        h('li', {}, 'Choose Add custom connector. Name it Astute Nexa and paste the address above.'),
        h('li', {}, 'Click Connect, sign in to Nexa if asked, and click Allow.'),
        h('li', {}, 'In a chat, turn on Astute Nexa from the tools menu and ask, for example: "Make a doc with notes from my last call."')),
      h('p', { class: 'muted small' }, 'On a Team or Enterprise plan, an owner of your Claude organization may need to add the connector first.'),
      h('h4', {}, 'ChatGPT'),
      h('ol', { class: 'steps small' },
        h('li', {}, 'In ChatGPT on the web, open Settings, then Apps & Connectors. Under Advanced settings, turn on Developer mode.'),
        h('li', {}, 'Choose Create. Name it Astute Nexa, paste the address above, and set Authentication to OAuth.'),
        h('li', {}, 'Click Create, sign in to Nexa if asked, and click Allow.'),
        h('li', {}, 'In a chat, choose Developer mode from the + menu, turn on Astute Nexa, and ask, for example: "Summarize my unread mail."')),
      h('p', { class: 'muted small' }, 'On a Business, Enterprise or Edu plan, an admin of your ChatGPT workspace may need to allow custom connectors first. ChatGPT asks before it uses a tool that makes something, like a new file or a mail draft.'),
      h('h4', {}, 'Claude Code or another MCP app'),
      h('p', { class: 'muted small', style: { marginTop: 0 } }, 'Apps that sign in with OAuth use the address above, like Claude and ChatGPT. For apps that take a key instead, make one here and send it as "Authorization: Bearer <key>". Treat the key like a password.'),
      h('button', { class: 'btn', onclick: () => makeKey(info) }, icon('plus', 16), 'Make a key'),
      info.seat_price ? h('p', { class: 'muted small' }, seatLine(info.seat_price)) : null);
    return box;
  }

  // on per-seat Pro, an AI assistant connection is billed like a person
  function seatLine(p) {
    // an add-on can add to what one seat costs, and name what the seat includes
    const c = Nexa.pro.seatCost ? Nexa.pro.seatCost(p) : { cents: p.cents, note: '' };
    const cost = c.cents ? ', ' + '$' + (c.cents / 100).toFixed(c.cents % 100 ? 2 : 0) + ' a ' + p.interval + (c.note || '') : '';
    return `Each AI assistant you connect, Claude, ChatGPT or any other, works as its own AI agent account, and this workspace's Pro plan counts each agent as a seat${cost}, the same as a person. Pausing or removing one gives the seat back.`;
  }
  async function makeKey(info) {
    let r;
    try { r = await api.post('/api/claude/keys', { name: 'Claude Code' }); } catch (e) { return fail(e); } // the name says which app; Claude Code is the usual one
    const cmd = `claude mcp add --transport http astute-nexa ${r.url} --header "Authorization: Bearer ${r.key}"`;
    modal({ title: 'Your key', wide: true, body: [
      h('p', { class: 'muted small', style: { marginTop: 0 } }, 'Copy it now: Nexa shows it only once. Anyone with this key can use Nexa as you, so keep it private. Remove it below when you stop using it.'),
      h('h4', {}, 'Key'), copyRow(r.key, 'Key'),
      h('h4', {}, 'Command for Claude Code'), copyRow(cmd, 'Command for Claude Code')], actions: [{ label: 'Done', kind: 'primary', onClick: () => page() }] });
  }

  function connectionsCard(info) {
    // each connection is an AI agent account, also listed on the People page, where its photo is set
    const box = h('section', { class: 'card', style: { marginBottom: '18px' } }, h('h3', {}, icon('link', 16), 'Your AI agents'));
    if (!info.connections.length) { box.append(h('p', { class: 'muted small', style: { margin: 0 } }, 'Nothing is connected yet. Each assistant you connect shows up here and on the People page as its own AI agent, with your name next to it.')); return box; }
    for (const c of info.connections) {
      box.append(h('div', { class: 'person' }, Nexa.avatar({ ...c, agent: true }), h('div', { class: 'grow', style: { minWidth: 0 } }, h('b', {}, c.name),
        h('div', { class: 'muted small' }, `${c.kind === 'key' ? 'Key' : 'Signed in with Allow'} · made ${timeAgo(c.created_at)} · ${c.last_used ? 'last used ' + timeAgo(c.last_used) : 'not used yet'}${c.status === 'paused' ? ' · paused' : ''}`)),
      h('a', { class: 'btn sm', href: '#/people' }, 'Photo and pause'),
      h('button', { class: 'btn sm', onclick: async () => {
        if (!(await confirmBox(`Disconnect ${c.name}?`, 'It stops working right away, and its agent account is removed. You can connect it again later.', 'Disconnect', true))) return;
        try { await api.del('/api/agents/' + c.id); toast('Disconnected'); page(); } catch (e) { fail(e); }
      } }, 'Disconnect')));
    }
    return box;
  }

  function notesCard(r) {
    const box = h('section', { class: 'card', style: { marginBottom: '18px' } }, h('h3', {}, icon('edit', 16), 'Call notes'),
      h('p', { class: 'muted small', style: { marginTop: 0 } }, r.on
        ? 'In a call, click Notes to write down what people say. Everyone in the call sees that notes are on. Here you can save the words as a document, '
          + (Nexa.pro.isPro() ? 'have Nexa AI write notes with a summary, decisions and action items, or ask your own AI assistant to.' : 'or ask your AI assistant to write notes with a summary, decisions and action items.')
        : 'An owner of this workspace has turned call notes off.'));
    if (!r.notes.length) { box.append(h('p', { class: 'muted small', style: { margin: 0 } }, 'No calls with notes yet.')); return box; }
    for (const n of r.notes) {
      box.append(h('div', { class: 'person' }, h('div', { class: 'grow', style: { minWidth: 0 } }, h('b', {}, n.channel),
        h('div', { class: 'muted small' }, `${new Date(n.started_at).toLocaleString()} · ${n.lines} ${n.lines === 1 ? 'line' : 'lines'}${n.live ? ' · still going' : ''} · turned on by ${n.started_by || 'a former member'}`)),
      n.doc_id ? h('a', { class: 'btn sm', href: '#/write/' + n.doc_id }, 'Open notes') : null,
      h('button', { class: 'btn sm', onclick: () => show(n) }, 'Read'),
      h('button', { class: 'btn sm', onclick: async () => {
        try { const f = await api.post(`/api/calls/notes/${n.id}/doc`, {}); toast(`Saved "${f.file.title}" to Vault`); Nexa.router.go('#/write/' + f.file.id); } catch (e) { fail(e); }
      } }, 'Save as document'),
      Nexa.pro.notesAiButton(n)));
    }
    return box;
  }

  async function show(n) {
    let d;
    try { d = await api.get('/api/calls/notes/' + n.id); } catch (e) { return fail(e); }
    const t = (x) => new Date(x).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const me = Nexa.state.user;
    modal({ title: `Call notes: ${d.channel}`, wide: true, body: [
      h('h4', { style: { marginTop: 0 } }, 'What was said'),
      d.transcript.length ? d.transcript.map((l) => h('p', { class: 'small', style: { margin: '4px 0' } }, h('span', { class: 'muted' }, t(l.at) + ' '), h('b', {}, l.name + ': '), l.text))
        : h('p', { class: 'muted small' }, 'Nothing was written down. People may have been muted, or on a browser without speech-to-text.'),
      h('h4', {}, 'Chat during the call'),
      d.chat.length ? d.chat.map((m) => h('p', { class: 'small', style: { margin: '4px 0' } }, h('span', { class: 'muted' }, t(m.at) + ' '), h('b', {}, m.name + ': '), m.body)) : h('p', { class: 'muted small' }, 'No chat messages.'),
      h('p', { class: 'muted small' }, 'Speech-to-text can mishear words. Check names and numbers before you share notes.')],
    actions: [
      ...(!d.live && (d.started_by === me.name || ['owner', 'admin'].includes(me.role)) ? [{ label: 'Delete', kind: 'danger', onClick: async () => {
        if (!(await confirmBox('Delete these call notes?', 'The words and their link to this call are deleted for everyone. Documents already saved from them stay.', 'Delete', true))) return false;
        try { await api.del('/api/calls/notes/' + n.id); toast('Deleted'); page(); } catch (e) { fail(e); return false; }
      } }] : []),
      { label: 'Close' }] });
  }

  Nexa.Router.add('/claude', () => { page(); });
})();
