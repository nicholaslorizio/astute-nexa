'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { htmlText } = require('../server/sanitize');
const { startServer, setupOwner, addUser } = require('./helpers');

test('htmlText turns stored HTML into readable text', () => {
  assert.equal(htmlText('<p>AI &amp; Cyber</p><p>Strategy&nbsp;&lt;NE&gt;</p>'), 'AI & Cyber Strategy <NE>');
  assert.equal(htmlText('It&#39;s &quot;fine&quot; &#x2014; &#8364;5'), 'It\'s "fine" — €5');
  assert.equal(htmlText('<style>p{}</style><script>x()</script>Hi'), 'Hi');
  assert.equal(htmlText('&amp;lt; stays one step'), '&lt; stays one step');
  assert.equal(htmlText('&bogus; &#0; &#xFFFFFFF;'), '&bogus; &#0; &#xFFFFFFF;');
  assert.equal(htmlText(null), '');
});

test('Relay previews and search read the text, not the HTML', async (t) => {
  const srv = await startServer();
  t.after(() => srv.stop());
  const owner = await setupOwner(srv, { sampleContent: false });
  const max = await addUser(srv, owner, 'max@test.example');
  await owner.post('/api/mail', { to: 'max@test.example', subject: 'Brief', body_html: '<p>AI &amp; Cyber Strategy</p>' });
  const th = (await max.get('/api/mail?folder=inbox')).body.threads[0];
  assert.equal(th.preview, 'AI & Cyber Strategy');
  const found = (await max.get('/api/mail?folder=inbox&q=' + encodeURIComponent('ai & cyber'))).body.threads;
  assert.equal(found.length, 1, 'a search with "&" finds the message');
});
