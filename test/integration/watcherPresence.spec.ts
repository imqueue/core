/*!
 * IMQ integration tests: what a removed server already delivered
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
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID as uuid } from 'node:crypto';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { Redis } from 'ioredis';
import { RedisQueue } from '../../src/index.js';

const HOST = process.env.REDIS_HOST || '127.0.0.1';
const PORT = +(process.env.REDIS_PORT || 6379);
const quiet = { log() {}, info() {}, warn() {}, error() {} };

const brokerReason = async (): Promise<string | undefined> => {
    const probe = new Redis({
        host: HOST,
        port: PORT,
        lazyConnect: true,
        connectTimeout: 1000,
        retryStrategy: null,
    });

    probe.on('error', () => undefined);

    try {
        await probe.connect();
        await probe.ping();

        return undefined;
    } catch (err) {
        return `redis at ${HOST}:${PORT} is not reachable: ${String(err)}`;
    } finally {
        probe.disconnect();
    }
};

const skip = await brokerReason();
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/** One fleet process and what it has said so far */
interface Copy {
    mode: string;
    child: ChildProcess;
    lines: string[];
    owner: () => boolean;
}

const spawnCopy = (
    mode: string,
    prefix: string,
    hang = false,
    name = '',
): Copy => {
    const child = spawn(
        process.execPath,
        [
            join(import.meta.dirname, 'presenceCopy.js'),
            mode,
            prefix,
            String(PORT),
            hang ? 'hang' : '',
            name,
        ],
        { stdio: ['ignore', 'pipe', 'inherit'] },
    );
    const lines: string[] = [];
    let rest = '';

    child.stdout!.on('data', chunk => {
        const all = (rest + chunk).split('\n');

        rest = all.pop() || '';
        lines.push(...all);
    });

    return {
        mode,
        child,
        lines,
        owner: () =>
            lines.filter(line => /^(NOT_)?OWNER$/.test(line)).at(-1) ===
            'OWNER',
    };
};

const until = async (what: () => boolean, ms: number): Promise<number> => {
    const from = Date.now();

    while (!what()) {
        if (Date.now() - from > ms) {
            throw new Error(`not within ${ms} ms`);
        }

        await wait(50);
    }

    return Date.now() - from;
};

describe('a fleet of mixed watcher presence modes', { skip }, () => {
    for (const [victim, others] of [
        ['clients', ['clients', 'key', 'key', 'old']],
        ['key', ['key', 'clients', 'clients', 'old']],
        ['old', ['key', 'key', 'clients']],
        ['key', ['key', 'key']],
        ['clients', ['clients', 'clients', 'clients']],
        ['old', ['clients', 'clients']],
        ['clients', ['old', 'clients']],
        ['clients', ['old']],
    ] as const) {
        const pure = [victim, ...others].every(mode => mode === 'key');

        it(`survives its ${victim} owner dying with a message in hand, beside ${others.join(', ')}${
            pure ? ', reading no client list' : ''
        }`, async () => {
            const prefix = `test-${uuid()}`;
            const copies: Copy[] = [];
            const sender = new RedisQueue(`Sender${uuid()}`, {
                logger: quiet,
                prefix,
                host: HOST,
                port: PORT,
                watcher: false,
            });

            const probe = new Redis({ host: HOST, port: PORT });

            try {
                await probe.config('RESETSTAT');

                const dying = spawnCopy(victim, prefix, true);

                copies.push(dying);
                await until(() => dying.owner(), 10000);
                await sender.start();
                await sender.send('PresenceFleet', { n: 1 });
                await until(() => dying.lines.includes('GOT 1'), 5000);

                const rest = others.map(mode => spawnCopy(mode, prefix));

                copies.push(...rest);
                await until(
                    () => rest.every(copy => copy.lines.includes('READY')),
                    10000,
                );
                await wait(1500);
                assert.deepEqual(
                    rest.filter(copy => copy.owner()),
                    [],
                    'nobody takes the watcher from a live owner',
                );

                dying.child.kill('SIGKILL');

                const back = await until(
                    () => rest.some(copy => copy.lines.includes('GOT 1')),
                    40000,
                );

                await wait(2000);

                const owners = rest.filter(copy => copy.owner());
                const got = rest.flatMap(copy =>
                    copy.lines.filter(line => line === 'GOT 1'),
                );

                assert.equal(owners.length, 1, 'exactly one new owner');
                assert.equal(got.length, 1, 'the message comes back once');

                if (pure) {
                    const stats = String(await probe.info('commandstats'));

                    assert.doesNotMatch(stats, /cmdstat_client\|list:/);
                }

                console.info(
                    `${victim} owner killed: new owner ${owners[0].mode}, ` +
                        `message back after ${(back / 1000).toFixed(1)} s`,
                );
            } finally {
                for (const copy of copies) {
                    copy.child.kill('SIGKILL');
                }

                await sender.destroy();
                probe.disconnect();
            }
        });
    }

    for (const others of [['clients'], ['clients', 'old']]) {
        it(`heals when only the clients owner's watcher connection is killed, beside ${others.join(', ')}`, async () => {
            const prefix = `test-${uuid()}`;
            const sender = new RedisQueue(`Sender${uuid()}`, {
                logger: quiet,
                prefix,
                host: HOST,
                port: PORT,
                watcher: false,
            });
            const probe = new Redis({ host: HOST, port: PORT });
            const owner = spawnCopy('clients', prefix);
            const copies = [owner];
            const watchers = async (): Promise<string[]> =>
                String(await probe.client('LIST'))
                    .split('\n')
                    .filter(line =>
                        line.includes(` name=${prefix}:PresenceFleet:watcher:`),
                    );

            try {
                await until(() => owner.owner(), 10000);

                const rest = others.map(mode => spawnCopy(mode, prefix));

                copies.push(...rest);
                await until(
                    () => rest.every(copy => copy.lines.includes('READY')),
                    10000,
                );
                await wait(1500);

                const before = await watchers();

                assert.equal(before.length, 1, 'one watcher before');
                await probe.client(
                    'KILL',
                    'ID',
                    /\bid=(\d+)/.exec(before[0])![1],
                );

                const from = Date.now();
                let listed = 0;

                while (!listed) {
                    assert.ok(Date.now() - from < 20000, 'a watcher is back');
                    await wait(50);
                    listed = (await watchers()).length;
                }

                const back = Date.now() - from;

                await sender.start();
                await sender.send('PresenceFleet', { n: 2 }, 500);
                await until(
                    () => copies.some(copy => copy.lines.includes('GOT 2')),
                    10000,
                );
                await wait(2000);

                assert.equal(
                    copies.filter(copy => copy.owner()).length,
                    1,
                    'exactly one owner',
                );
                assert.equal((await watchers()).length, 1, 'one watcher');
                console.info(
                    `clients owner's watcher killed beside ${others.join(', ')}: ` +
                        `watcher back after ${(back / 1000).toFixed(1)} s, ` +
                        `owner now ${owner.owner() ? 'the same' : 'another copy'}`,
                );
            } finally {
                for (const copy of copies) {
                    copy.child.kill('SIGKILL');
                }

                await sender.destroy();
                probe.disconnect();
            }
        });
    }

    for (const mode of ['clients', 'key']) {
        it(`brings back a ${mode} worker's message when it dies and the owner lives`, async () => {
            const prefix = `test-${uuid()}`;
            const sender = new RedisQueue(`Sender${uuid()}`, {
                logger: quiet,
                prefix,
                host: HOST,
                port: PORT,
                watcher: false,
            });
            const owner = spawnCopy(mode, prefix, false, 'Elsewhere');
            const copies = [owner];

            try {
                await until(() => owner.owner(), 10000);

                const dying = spawnCopy(mode, prefix, true);

                copies.push(dying);
                await until(() => dying.lines.includes('READY'), 10000);
                await sender.start();
                await sender.send('PresenceFleet', { n: 1 });
                await until(() => dying.lines.includes('GOT 1'), 5000);

                // started only now, so the message is surely the dying copy's
                const other = spawnCopy(mode, prefix);

                copies.push(other);
                await until(() => other.lines.includes('READY'), 10000);
                dying.child.kill('SIGKILL');

                const back = await until(
                    () => other.lines.includes('GOT 1'),
                    40000,
                );

                assert.ok(owner.owner(), 'the owner stays');
                console.info(
                    `${mode} worker killed: message back after ${(back / 1000).toFixed(1)} s`,
                );
            } finally {
                for (const copy of copies) {
                    copy.child.kill('SIGKILL');
                }

                await sender.destroy();
            }
        });
    }
});
