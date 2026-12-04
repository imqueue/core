/*!
 * RedisQueue batch read tests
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
import { describe, it, mock } from 'node:test';
import { ClusteredRedisQueue, RedisQueue } from '../../src/index.js';
import { logger, RedisClientMock } from '../mocks/index.js';

const QS = (): any => (RedisClientMock as any).__queues__;

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
let named = 0;
const name = (what: string) => `ReadBatch${what}${Date.now()}${named++}`;

/** A started queue whose listeners collect what it reads. */
const reading = async (options: object, what: string) => {
    const rq: any = new RedisQueue(name(what), { logger, ...options });
    const got: unknown[] = [];

    rq.on('message', (message: any) => got.push(message.n));
    await rq.start();

    return { rq, got };
};

describe('RedisQueue readBatchSize', () => {
    it('reads with BRPOP alone when unset', async () => {
        const { rq, got } = await reading({}, 'Unset');
        const many = mock.method(rq.reader, 'blmpop');

        for (let n = 0; n < 5; n++) {
            await rq.send(rq.name, { n });
        }

        await wait(300);
        assert.deepEqual(got, [0, 1, 2, 3, 4]);
        assert.equal(many.mock.callCount(), 0);
        await rq.destroy();
    });

    for (const value of [1, 0, -3, 2.5, Number.NaN]) {
        it(`reads with BRPOP alone at ${value}`, async () => {
            const { rq } = await reading({ readBatchSize: value }, 'Odd');
            const many = mock.method(rq.reader, 'blmpop');

            await rq.send(rq.name, { n: 0 });
            await wait(150);
            assert.equal(many.mock.callCount(), 0);
            await rq.destroy();
        });
    }

    it('takes up to n waiting messages in one read, oldest first', async () => {
        const rq: any = new RedisQueue(name('Many'), {
            logger,
            readBatchSize: 4,
        });
        const got: unknown[] = [];

        rq.on('message', (message: any) => got.push(message.n));

        for (let n = 0; n < 6; n++) {
            await rq.send(rq.name, { n });
        }

        await rq.start();

        const many = mock.method(rq.reader, 'blmpop');
        const one = mock.method(rq.reader, 'brpop');

        await wait(300);

        assert.deepEqual(got, [0, 1, 2, 3, 4, 5]);
        assert.equal(one.mock.callCount(), 0);
        assert.ok(many.mock.callCount() >= 1);
        assert.deepEqual(many.mock.calls[0].arguments.slice(1), [
            1,
            `imq:${rq.name}`,
            'RIGHT',
            'COUNT',
            4,
        ]);
        await rq.destroy();
    });

    it('loses nothing it took when stopped at once', async () => {
        for (let round = 0; round < 20; round++) {
            const rq: any = new RedisQueue(name('Stop'), {
                logger,
                readBatchSize: 8,
            });
            const got: number[] = [];

            rq.on('message', (message: any) => got.push(message.n));

            for (let n = 0; n < 5; n++) {
                await rq.send(rq.name, { n });
            }

            await rq.start();
            await wait(round % 4);
            await rq.stop();

            const left = (QS()[`imq:${rq.name}`] || []).length;

            assert.equal(got.length + left, 5, `round ${round}`);
            assert.deepEqual(got, [0, 1, 2, 3, 4].slice(0, got.length));
            await rq.destroy();
        }
    });

    it('falls back to BRPOP, once and loudly, where BLMPOP is unknown', async () => {
        const lines: string[] = [];
        const said = {
            ...logger,
            warn: (line: string) => lines.push(String(line)),
        };
        const rq: any = new RedisQueue(name('Old'), {
            logger: said,
            readBatchSize: 4,
            host: 'old-broker',
        });
        const got: unknown[] = [];

        rq.on('message', (message: any) => got.push(message.n));
        await rq.start();

        const refused = mock.method(rq.reader, 'blmpop', async () => {
            throw new Error(
                "ERR unknown command 'blmpop', with args beginning with:",
            );
        });

        for (let n = 0; n < 3; n++) {
            await rq.send(rq.name, { n });
        }

        await wait(400);

        assert.deepEqual(got, [0, 1, 2]);
        assert.ok(refused.mock.callCount() <= 1);
        assert.equal(
            lines.filter(line => line.includes('BLMPOP')).length,
            1,
            lines.join('\n'),
        );
        await rq.destroy();
    });

    it('passes the option to every server of a clustered queue', async () => {
        const queue: any = new ClusteredRedisQueue(name('Cluster'), {
            logger,
            readBatchSize: 6,
            cluster: [
                { host: '127.0.0.1', port: 7001 },
                { host: '127.0.0.1', port: 7002 },
            ],
        });

        assert.equal(queue.imqs.length, 2);

        for (const imq of queue.imqs) {
            assert.equal(imq.options.readBatchSize, 6);
        }

        await queue.destroy();
    });
});
