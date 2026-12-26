'use strict';
// chrome.i18n (14.9), main side: the interface language's messages for an extension's service worker, which cannot ask synchronously (a page does, see
// extension-runtime-patch.cjs; the worker asks once at start and answers from what comes back, the engine's own answer until then). Same answer as the page's:
// browser-services/extension-locale.cjs.
const locale = require('../extension-locale.cjs');
module.exports = {
  namespaces: ['i18n'],
  install(api) {
    api.handle('i18n.payload', event => {
      const asked = event && event.extension, extension = asked && typeof api.getExtension === 'function' ? api.getExtension(asked.id) || asked : asked, root = extension && extension.path;
      if (!root || typeof extension.id !== 'string') return null;
      return locale.payloadFor({root, extensionId: extension.id, ...locale.current()});
    });
    return {};
  }
};
