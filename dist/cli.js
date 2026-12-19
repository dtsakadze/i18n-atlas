#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { ConfigError, loadConfig } from './config.js';
import { Scanner } from './scan.js';
import { startServer } from './server.js';
const HELP = `i18n-atlas              start the dashboard and re-scan on every change
i18n-atlas scan         print the scan as JSON

--port <n>   dashboard port (default: "port" in the config, else 4400)`;
try {
    const { values, positionals } = parseArgs({
        allowPositionals: true,
        options: { port: { type: 'string' }, help: { type: 'boolean', short: 'h' } },
    });
    const root = process.cwd();
    if (values.help)
        console.log(HELP);
    else if (positionals[0] === 'scan')
        process.stdout.write(`${JSON.stringify(new Scanner(root).scan(), null, 2)}\n`);
    else if (positionals.length)
        throw new ConfigError(`Unknown command "${positionals[0]}"\n\n${HELP}`);
    else {
        const port = Number(values.port ?? loadConfig(root).port ?? 4400);
        const { server } = startServer(root, port, (line) => console.log(line));
        server.on('listening', () => console.log(`i18n-atlas: http://localhost:${port}`));
        server.on('error', (e) => {
            console.error(e.code === 'EADDRINUSE' ? `Port ${port} is taken. Pass --port <n>.` : e.message);
            process.exit(1);
        });
    }
}
catch (e) {
    console.error(e.message);
    process.exit(1);
}
