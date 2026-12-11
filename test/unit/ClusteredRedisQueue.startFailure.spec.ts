/*!
 * ClusteredRedisQueue Unit Tests: a server that cannot be started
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
import { logger } from '../mocks/index.js';
import { describe, it, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { ClusteredRedisQueue, RedisQueue } from '../../src/index.js';
import { ClusterManager } from '../../src/ClusterManager.js';

const unreachable = { host: '127.0.0.1', port: 7777 };
const reachable = { host: '127.0.0.1', port: 8888 };

// the retries run on mocked setTimeout; promise callbacks and setImmediate
// are left real, so this lets an attempt the tick started settle
const flush = async (): Promise<void> => {
    for (let i = 0; i < 5; i++) {
        await new Promise(resolve => setImmediate(resolve));
    }
};

// what ioredis rejects with when a connect timed out and the socket closed
const closed = (): Error =>
    Object.assign(new Error('Connection is closed.'), {
        code: 'CONNECTION_CLOSED',
    });

/**
 * Makes every queue of the given servers refuse to start until it is let
 * through, and counts each server's attempts.
 */
const refusing = (refused: Set<number>) => {
    const attempts = new Map<number, number>();

    mock.method(
        RedisQueue.prototype,
        'start',
        async function (this: any): Promise<any> {
            const port = this.options.port as number;

            attempts.set(port, (attempts.get(port) ?? 0) + 1);

            if (refused.has(port)) {
                throw closed();
            }

            return this;
        },
    );

    return attempts;
};

const clusterOf = (name: string): any =>
    new ClusteredRedisQueue(name, {
        logger,
        clusterManagers: [new (ClusterManager as any)()],
    });

describe('ClusteredRedisQueue - a server that cannot be started', () => {
    afterEach(() => {
        mock.restoreAll();
    });

    it('starts on the servers it can reach when one cannot be reached', async t => {
        t.mock.timers.enable({ apis: ['setTimeout'] });
        refusing(new Set([unreachable.port]));

        const cq = clusterOf('TestStartOneUnreachable');

        cq.addServer(unreachable);
        cq.addServer(reachable);

        // a broker scaled out onto a node whose network is not up yet: a
        // service booting then must come up on the brokers it can reach
        await cq.start();

        t.mock.timers.reset();
        await cq.destroy();
    });

    it('rejects when no server can be started', async t => {
        t.mock.timers.enable({ apis: ['setTimeout'] });
        refusing(new Set([unreachable.port, reachable.port]));

        const cq = clusterOf('TestStartNoneReachable');

        cq.addServer(unreachable);
        cq.addServer(reachable);

        await assert.rejects(cq.start(), /Connection is closed/);

        t.mock.timers.reset();
        await cq.destroy();
    });

    it('retries a server that failed to start until it starts', async t => {
        t.mock.timers.enable({ apis: ['setTimeout'] });

        const refused = new Set([unreachable.port]);
        const attempts = refusing(refused);
        const cq = clusterOf('TestStartRetried');

        cq.addServer(unreachable);
        cq.addServer(reachable);
        await cq.start();
        assert.equal(attempts.get(unreachable.port), 1);

        t.mock.timers.tick(1000);
        await flush();
        assert.equal(attempts.get(unreachable.port), 2, 'it was not retried');

        refused.delete(unreachable.port);
        t.mock.timers.tick(2000);
        await flush();
        assert.equal(attempts.get(unreachable.port), 3);

        t.mock.timers.tick(60000);
        await flush();
        assert.equal(
            attempts.get(unreachable.port),
            3,
            'a server that started was retried again',
        );
        assert.equal(attempts.get(reachable.port), 1);

        t.mock.timers.reset();
        await cq.destroy();
    });

    it('stops retrying a server that left the cluster', async t => {
        t.mock.timers.enable({ apis: ['setTimeout'] });

        const attempts = refusing(new Set([unreachable.port]));
        const cq = clusterOf('TestStartRetryRemoved');

        cq.addServer(unreachable);
        cq.addServer(reachable);
        await cq.start();

        mock.method(cq.imqs[0], 'drain', async () => undefined);
        mock.method(cq.imqs[0], 'destroy', async () => undefined);
        cq.removeServer(unreachable);

        t.mock.timers.tick(60000);
        await flush();
        assert.equal(attempts.get(unreachable.port), 1);

        t.mock.timers.reset();
        await cq.destroy();
    });

    it('stops retrying once the cluster is destroyed', async t => {
        t.mock.timers.enable({ apis: ['setTimeout'] });

        const attempts = refusing(new Set([unreachable.port]));
        const cq = clusterOf('TestStartRetryDestroyed');

        cq.addServer(unreachable);
        cq.addServer(reachable);
        await cq.start();
        await cq.destroy();

        t.mock.timers.tick(60000);
        await flush();
        assert.equal(attempts.get(unreachable.port), 1);

        t.mock.timers.reset();
    });

    it('announces a joining server that only starts on a retry', async t => {
        t.mock.timers.enable({ apis: ['setTimeout'] });

        const refused = new Set([unreachable.port]);
        const attempts = refusing(refused);
        const cq = clusterOf('TestJoinStartRetried');
        const announced: string[] = [];

        cq.addServer(reachable);
        await cq.start();
        cq.clusterEmitter.on('initialized', ({ imq }: any) =>
            announced.push(imq.redisKey),
        );

        cq.addServer(unreachable);
        await flush();
        assert.equal(attempts.get(unreachable.port), 1);
        assert.deepEqual(announced, [], 'announced before it started');

        refused.delete(unreachable.port);
        t.mock.timers.tick(1000);
        await flush();

        assert.equal(attempts.get(unreachable.port), 2, 'it was not retried');
        assert.deepEqual(announced, ['127.0.0.1:7777']);

        t.mock.timers.reset();
        await cq.destroy();
    });
});
