/*!
 * RedisQueue watcher tests.
 *
 * Covers what a queue asks the broker about the watcher: a queue started
 * without one never asks who is connected, and the queues of a process
 * sharing a writer that ask at the same moment share one answer.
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
import '../mocks/index.js';
import assert from 'node:assert/strict';
import { randomUUID as uuid } from 'node:crypto';
import { afterEach, describe, it, mock } from 'node:test';
import { RedisQueue } from '../../src/index.js';
import { logger, RedisClientMock } from '../mocks/index.js';

const listsAsked = (client: any): number =>
    client.mock.calls.filter(
        (call: any) => String(call.arguments[0]).toUpperCase() === 'LIST',
    ).length;

describe('RedisQueue watcher', () => {
    const started: any[] = [];

    afterEach(async () => {
        mock.restoreAll();

        await Promise.all(
            started
                .splice(0)
                .map(rq => rq.destroy(true).catch(() => undefined)),
        );
    });

    const queue = (options: any = {}): any => {
        const rq: any = new RedisQueue(uuid(), { logger, ...options });

        started.push(rq);

        return rq;
    };

    describe('watcher: false', () => {
        it('never asks the broker who is connected, hosts no watcher and runs no check', async () => {
            const client = mock.method(
                (RedisClientMock as any).prototype,
                'client',
            );
            const rq = queue({ watcher: false, watcherCheckDelay: 5000 });

            await rq.start();

            assert.equal(listsAsked(client), 0);
            assert.equal(rq.watchOwner, false);
            assert.equal(rq.watcherCheckInterval, undefined);

            await rq.initWatcher();

            assert.equal(listsAsked(client), 0);
        });

        it('leaves a queue that keeps the watcher asking as before', async () => {
            const client = mock.method(
                (RedisClientMock as any).prototype,
                'client',
            );
            const rq = queue({ watcherCheckDelay: 5000 });

            await rq.start();

            assert.ok(listsAsked(client) >= 1);
            assert.notEqual(rq.watcherCheckInterval, undefined);
        });
    });

    describe('queues sharing a writer', () => {
        it('share one CLIENT LIST when they ask at the same moment', async () => {
            const queues = [1, 2, 3, 4, 5].map(() => queue());

            await Promise.all(queues.map(rq => rq.start()));

            const writer = queues[0].writer;

            assert.ok(queues.every(rq => rq.writer === writer));

            const client = mock.method(writer, 'client');
            const counts = await Promise.all(
                queues.map(rq => rq.watcherCount()),
            );

            assert.equal(listsAsked(client), 1);
            assert.ok(counts.every(count => count === counts[0]));
        });

        it('ask again once the shared answer is in', async () => {
            const rq = queue();

            await rq.start();

            const client = mock.method(rq.writer, 'client');

            await rq.watcherCount();
            await rq.watcherCount();

            assert.equal(listsAsked(client), 2);
        });

        it('all hear a failed read, and the next ask reads again', async () => {
            const queues = [1, 2, 3].map(() => queue());

            await Promise.all(queues.map(rq => rq.start()));

            const writer = queues[0].writer;
            const failing = mock.method(writer, 'client', async () => {
                throw new Error('OOM command not allowed');
            });
            const asked = await Promise.allSettled(
                queues.map(rq => rq.watcherCount()),
            );

            assert.equal(listsAsked(failing), 1);
            assert.ok(asked.every(one => one.status === 'rejected'));

            failing.mock.restore();

            const client = mock.method(writer, 'client');

            await queues[0].watcherCount();

            assert.equal(listsAsked(client), 1);
        });
    });
});
