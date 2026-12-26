'use strict';
// chrome.i18n in extension pages and service workers (14.9): getMessage and getUILanguage in the language chosen in Acira's Settings › Languages, as Chromium's follow the
// browser's interface language. The engine loads an extension's messages in its own fixed language and takes no setting for it (desktop/browser-services/extension-locale.cjs
// has the measurements), so the context asks the main process once for the messages of the chosen language (a page: a synchronous answer; a service worker, which has no synchronous question
// to ask: an asynchronous one at start, the engine's own answers until it arrives) and answers from them, the same for every later call; a name the folders do not have, or an argument Chromium rejects, goes to the engine's own getMessage (its answer, its error). English (the engine's
// own language) leaves getMessage alone and only getUILanguage follows the choice. Nothing here touches what a website reads (navigator.language, Accept-Language).
module.exports = {
  namespaces: ['i18n'],
  renderer(acira) {
    return {
      i18n: {
        factory: base => {
          if (!base || typeof base !== 'object') return base;
          acira.locale();   // a service worker's question starts here, so its answer is there by the first event
          const own = Object.prototype.hasOwnProperty;
          const overrides = {};
          if (typeof base.getUILanguage === 'function') overrides.getUILanguage = function getUILanguage(...args) {
            const answer = acira.locale();
            return answer && typeof answer.ui === 'string' && !args.length ? answer.ui : base.getUILanguage(...args);
          };
          if (typeof base.getMessage === 'function') overrides.getMessage = function getMessage(messageName, substitutions, options) {
            const answer = acira.locale(), messages = answer && answer.messages && typeof answer.messages === 'object' ? answer.messages : null, fixed = answer && answer.predefined && typeof answer.predefined === 'object' ? answer.predefined : {};
            if (!messages) return base.getMessage.apply(base, arguments);
            const bad = typeof messageName !== 'string' || arguments.length > 3
              || (substitutions !== undefined && typeof substitutions !== 'string' && !Array.isArray(substitutions))
              || (Array.isArray(substitutions) && (substitutions.length > 9 || substitutions.some(item => typeof item !== 'string')))
              || (options !== undefined && (typeof options !== 'object' || options === null));
            if (bad) return base.getMessage.apply(base, arguments);
            const key = messageName.toLowerCase();
            if (key.startsWith('@@')) return own.call(fixed, key) ? fixed[key] : base.getMessage.apply(base, arguments);
            if (!own.call(messages, key)) return base.getMessage.apply(base, arguments);
            const entry = messages[key], list = substitutions === undefined ? [] : Array.isArray(substitutions) ? substitutions : [substitutions];
            let text = String(entry.message).replace(/\$\$|\$([A-Za-z0-9_@]+)\$/g, (whole, name) => {
              if (whole === '$$') return '$';
              const content = entry.placeholders && own.call(entry.placeholders, name.toLowerCase()) ? entry.placeholders[name.toLowerCase()] : undefined;
              return typeof content === 'string' ? content : whole;
            });
            text = text.replace(/\$([1-9])/g, (whole, digit) => (list[Number(digit) - 1] === undefined ? '' : list[Number(digit) - 1]));
            return options && options.escapeLt ? text.replace(/</g, '&lt;') : text;
          };
          return acira.extend(base, overrides);
        }
      }
    };
  }
};
