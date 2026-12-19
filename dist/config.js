import fs from 'node:fs';
import path from 'node:path';
export const CONFIG_FILE = 'i18n-atlas.config.json';
export class ConfigError extends Error {
}
export function loadConfig(root) {
    const file = path.join(root, CONFIG_FILE);
    if (!fs.existsSync(file))
        throw new ConfigError(`No ${CONFIG_FILE} in ${root}`);
    let config;
    try {
        config = JSON.parse(fs.readFileSync(file, 'utf8'));
    }
    catch (e) {
        throw new ConfigError(`${CONFIG_FILE} is not valid JSON: ${e.message}`);
    }
    const { messages, routes, sourceLocale } = config;
    if (messages?.type !== 'typescript' && messages?.type !== 'json')
        throw new ConfigError('messages.type must be "typescript" or "json"');
    if (routes?.type !== 'tanstack' && routes?.type !== 'manual')
        throw new ConfigError('routes.type must be "tanstack" or "manual"');
    if (!messages.locales)
        throw new ConfigError('messages.locales is required');
    const locales = localesOf(config);
    if (!locales.includes(sourceLocale))
        throw new ConfigError(`sourceLocale must be one of: ${locales.join(', ')}`);
    if (config.preview) {
        const url = URL.parse(config.preview.url);
        // The preview passes on the browser's localhost cookies; they must not leave this machine.
        if (url?.protocol !== 'http:' || !/^(localhost|.+\.localhost|127\.0\.0\.1|\[::1\])$/.test(url.hostname))
            throw new ConfigError('preview.url must be a local address, e.g. http://localhost:3000');
        if (config.preview.path && !config.preview.path.includes('{path}'))
            throw new ConfigError('preview.path must contain {path}');
    }
    return config;
}
/** Source language first, the rest in config order. */
export function localesOf(config) {
    const { locales } = config.messages;
    const all = Array.isArray(locales) ? locales : Object.keys(locales);
    return [...all.filter((l) => l === config.sourceLocale), ...all.filter((l) => l !== config.sourceLocale)];
}
