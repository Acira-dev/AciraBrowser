// WP-A fixture: a dedicated worker that holds a WebSocket open (same-site, or cross-site with cross=1). Sockets inside workers are invisible to the page's own heap.
const q = new URLSearchParams(self.location.search), R = q.get('r') || 'x';
self.__ws = new WebSocket((q.get('cross') === '1' ? '{{WS_E}}' : '{{WS_S}}') + '/ws?n=' + R + '-wworker');
