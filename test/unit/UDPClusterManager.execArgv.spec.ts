/*!
 * UDPClusterManager worker execArgv tests
 *
 * I'm Queue Software Project
 * Copyright (C) 2025  imqueue.com <support@imqueue.com>
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program.  If not, see <https://www.gnu.org/licenses/>.
 *
 * If you want to use this code in a closed source (commercial) project, you can
 * purchase a proprietary commercial license. Please contact us at
 * <support@imqueue.com> to get commercial licensing options.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const index = pathToFileURL(join(import.meta.dirname, '../../index.js')).href;
const preload =
    'data:text/javascript,' +
    encodeURIComponent(
        "import { isMainThread } from 'node:worker_threads';" +
            "process.stderr.write(isMainThread ? 'PRELOAD:main\\n' : 'PRELOAD:worker\\n');",
    );

/**
 * Starts a manager in a fresh process started with a preload, waits for its
 * worker thread to come up, and returns which threads ran the preload.
 */
function preloadedThreads(options: string): string[] {
    const script =
        `const { UDPClusterManager } = await import(${JSON.stringify(index)});` +
        `const manager = new UDPClusterManager({ handleSignals: false, port: 0, ${options} });` +
        'await new Promise(resolve => setTimeout(resolve, 300));' +
        'await manager.destroy();' +
        'process.exit(0);';
    const run = spawnSync(
        process.execPath,
        ['--import', preload, '--input-type=module', '-e', script],
        { encoding: 'utf8', timeout: 10000 },
    );

    assert.equal(run.status, 0, run.stderr);

    return run.stderr.split('\n').filter(line => line.startsWith('PRELOAD:'));
}

describe('UDPClusterManager workerExecArgv', () => {
    it('lets the worker inherit the parent options when unset', () => {
        assert.deepEqual(preloadedThreads('').sort(), [
            'PRELOAD:main',
            'PRELOAD:worker',
        ]);
    });

    it('starts the worker without the parent options when given []', () => {
        assert.deepEqual(preloadedThreads('workerExecArgv: []'), [
            'PRELOAD:main',
        ]);
    });

    it('keeps managers asking for different options on separate workers', () => {
        const keyOf = (UDPClusterManagerClass: any, extra: object) =>
            UDPClusterManagerClass.workerKeyFor({
                address: '255.255.255.255',
                port: 63000,
                aliveTimeoutCorrection: 5000,
                useAliveCheck: true,
                ...extra,
            });

        return import(index).then(({ UDPClusterManager }) => {
            const inherit = keyOf(UDPClusterManager, {});
            const none = keyOf(UDPClusterManager, { workerExecArgv: [] });
            const flags = keyOf(UDPClusterManager, {
                workerExecArgv: ['--no-warnings'],
            });

            assert.notEqual(inherit, none);
            assert.notEqual(none, flags);
            assert.equal(
                inherit,
                keyOf(UDPClusterManager, { workerExecArgv: undefined }),
            );
        });
    });
});
