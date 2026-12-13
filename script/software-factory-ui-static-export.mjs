import { collectStaticBundle } from './software-factory-ui-static.mjs';

if (process.argv[2] !== 'export' || process.argv[3] !== '/build-output') {
    throw Error('UI_STATIC_COMMAND_INVALID');
}

process.stdout.write(JSON.stringify(await collectStaticBundle('/build-output')));
