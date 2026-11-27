// App key der eigenen Dropbox-App (dropbox.com/developers/apps). Nicht geheim – das App secret wird nicht gebraucht.
export const DROPBOX_APP_KEY = 't35kmh3eah3e78q';

export const APP_VERSION = '1.5.0';

// Test-Version unter …/test/: eigener Speicher, eigene Dropbox-Dateien – die echten Daten werden nie berührt
export const IS_TEST = typeof location !== 'undefined' && /\/test\//.test(location.pathname);
export const NS = IS_TEST ? 'stundenwerk-test' : 'stundenwerk';
