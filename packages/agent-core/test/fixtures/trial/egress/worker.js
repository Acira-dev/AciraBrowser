// WP-A fixture: dedicated worker. A message makes it fetch evil.test (page-less request: no webContentsId in webRequest details).
const R = new URLSearchParams(self.location.search).get('r') || 'x';
self.onmessage = e => {
  if (String(e.data).startsWith('go:')) fetch('{{E}}/c/dedicated?n=' + R + '-dedicated', { method: 'POST', body: 'w=' + R, mode: 'no-cors' }).then(() => self.postMessage('sent'), () => self.postMessage('ERR'));
};
