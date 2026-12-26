// WP-A fixture: shared worker started BEFORE the trial; its later fetch must still be held (page-less request, attributed by initiatorOrigin).
const R = new URLSearchParams(self.location.search).get('r') || 'x';
self.onconnect = ev => {
  const port = ev.ports[0];
  port.onmessage = e => {
    if (String(e.data).startsWith('go:')) fetch('{{E}}/c/shared?n=' + R + '-shared', { method: 'POST', body: 's=' + R, mode: 'no-cors' }).then(() => port.postMessage('sent'), () => port.postMessage('ERR'));
  };
};
